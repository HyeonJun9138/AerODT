"""Build mapped pedestrian crossings on the capital RL01 road network.

Offline only, with osmium and the same OSM PBF as build_road_pavement.py.
The shared OSM road node anchors each marking, never a proximity match
between two paths that might pass over one another. No routing or timing.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass, replace
import hashlib
import json
import math
from pathlib import Path

from build_road_pavement import PAVED_CLASSES, pavement
from build_street_lights import CELL, DEST, REGIONS, SOURCE, Grid, Road
import jamsil_roads


@dataclass(frozen=True)
class Arm:
    """The local direction of an intersecting way in the pavement frame."""
    direction: tuple[float, float]
    through: bool
    tags: dict
    reach: float = 0.  # smaller distance to a neighbouring node along the walk


@dataclass(frozen=True)
class Stripe:
    node: int
    centre: tuple[float, float]
    walk: tuple[float, float]
    forward: tuple[float, float]
    span: float
    width: int  # quarter metres
    road: Road
    backward: int  # share of carriageway in sixteenths
    signals: bool
    traced: bool
    stops: int = 0


def accessible(tags):
    return (tags.get("access") not in ("no", "private", "permit", "military", "emergency", "customers")
            and tags.get("foot") not in ("no", "private", "use_sidepath")
            and tags.get("location") not in ("underground", "overground", "indoor", "roof")
            and tags.get("layer", "0") == "0" and tags.get("level", "0") == "0"
            and all(tags.get(k, "no") in ("no", "false", "0")
                    for k in ("tunnel", "bridge", "covered", "indoor", "area", "construction", "ford"))
            and tags.get("surface") in (None, "paved", "asphalt", "concrete", "concrete:lanes",
                                         "concrete:plates", "paving_stones"))


def marking(tags):
    """Positive evidence, explicit veto or no information. A signal alone
    says nothing about paint. Avoid drawing zebra over other line styles."""
    crossing = set(tags.get("crossing", "").split(";"))
    paint = set(tags.get("crossing:markings", "").split(";")) - {""}
    if (not accessible(tags) or crossing & {"unmarked", "no", "informal"}
            or paint - {"yes", "zebra", "zebra:double", "zebra:double:paired"}):
        return -1
    return int(bool(paint or crossing & {"marked", "zebra"} or tags.get("crossing_ref") == "zebra"))


def pedestrian(tags):
    highway = tags.get("highway")
    return (highway in ("footway", "path", "pedestrian", "crossing") or
            (highway == "cycleway" and tags.get("foot") in ("yes", "designated")))


def signal(tags):
    return (tags.get("highway") == "traffic_signals" or tags.get("crossing:signals") == "yes"
            or bool(set(tags.get("crossing", "").split(";")) & {"traffic_signals", "pedestrian_signals"}))


def band_width(node, way, road):
    for value in (node.get("crossing:width"), way.get("width"), node.get("width")):
        if value:
            try:
                metres = float(value.strip().removesuffix("m"))
            except ValueError:
                continue
            if 1.5 <= metres <= 12:
                return round(metres*4)
    return (10, 12, 16, 16)[road.rank]


def tangent(points, i):
    """Bisect the local bend, without weighting one long segment more."""
    x, y = points[i]
    tx = ty = 0.
    for j, sign in ((i-1, -1), (i+1, 1)):
        if 0 <= j < len(points):
            u, v = points[j][0]-x, points[j][1]-y
            length = math.hypot(u, v)
            if length > .05:
                tx += sign*u/length
                ty += sign*v/length
    length = math.hypot(tx, ty)
    if length > .5:
        return tx/length, ty/length
    return None


def carriageway(tags):
    if not accessible(tags) or tags.get("highway") in ("motorway", "motorway_link"):
        return None
    profile = pavement(tags)
    return profile if profile and not profile[0].bridge else None


def backward_share(tags, road):
    """Which part of the crossing is approached from the other direction?
    A one-way street was already oriented with traffic (including -1)."""
    if road.one_way:
        return 0
    try:
        forward, backward = (int(tags.get(k, "0")) for k in ("lanes:forward", "lanes:backward"))
    except ValueError:
        return 8
    if tags.get("lanes") == str(road.lanes):
        if "lanes:forward" not in tags:
            forward = road.lanes-backward
        elif "lanes:backward" not in tags:
            backward = road.lanes-forward
    if forward <= 0 or backward <= 0 or forward+backward != road.lanes:
        return 8
    return round(16*backward/road.lanes)


def resolve(node, centre, tags, paths, streets):
    """One stripe per shared node, even when a way is split at the crossing."""
    paint = marking(tags)
    if paint < 0 or tags.get("highway") == "cycleway":
        return None
    walks = [p for p in paths if pedestrian(p.tags)]
    if paths and not walks:
        return None
    if any(marking(p.tags) < 0 for p in walks):
        return None
    if not paint and not any(marking(p.tags) and (p.through or len(walks) > 1) for p in walks):
        return None
    # Without a surveyed walk, a junction of unrelated streets is ambiguous.
    if not walks and streets:
        x, y = streets[0].direction
        if any(abs(x*v-y*u) > .45 for u, v in (s.direction for s in streets[1:])):
            return None
    matches = []
    for street in streets:
        profile = carriageway(street.tags)
        if profile is None:
            continue
        road, width = profile
        rx, ry = street.direction
        if road.reverse:
            rx, ry = -rx, -ry
        for path in walks or [None]:
            dx, dy = path.direction if path else (ry, -rx)
            sine = dx*ry-dy*rx
            if abs(sine) < .75:
                continue
            if sine < 0:
                dx, dy = -dx, -dy
            meta = path.tags if path else {}
            controlled = (signal(tags) or signal(meta)) and "no" not in (
                tags.get("crossing:signals"), meta.get("crossing:signals"))
            stripe = Stripe(node, centre, (dx, dy), (rx, ry), width*.25/abs(sine),
                            band_width(tags, meta, road), road, backward_share(street.tags, road),
                            controlled, bool(path))
            score = (street.through, bool(path and path.through), marking(meta), abs(sine), width)
            matches.append((score, stripe))
    return max(matches, key=lambda pair: pair[0])[1] if matches else None


def diagonal_pair(node, centre, tags, paths, streets):
    """Two painted footways can cross at one junction (e.g. Seo-i School).
    Keep both directions but no central stop bars. Approach crossings carry
    those independently. Never infer diagonal walks from a junction alone."""
    walks = [p for p in paths if p.through and pedestrian(p.tags) and marking(p.tags) > 0]
    if (len(walks) != 2 or marking(tags) < 0 or
            any(marking(p.tags) < 0 for p in paths if pedestrian(p.tags))):
        return []
    (x, y), (u, v) = (p.direction for p in walks)
    if abs(x*v-y*u) < .7:
        return []
    arms = [(s, carriageway(s.tags)) for s in streets]
    arms = [(s, profile) for s, profile in arms if profile]
    if not arms:
        return []
    x, y = arms[0][0].direction
    if not any(abs(x*s.direction[1]-y*s.direction[0]) > .7 for s, _ in arms[1:]):
        return []
    result = []
    for path in walks:
        dx, dy = path.direction
        approaches = []
        for street, (road, size) in arms:
            rx, ry = street.direction
            if road.reverse:
                rx, ry = -rx, -ry
            sine = dx*ry-dy*rx
            if abs(sine) < .3:  # one of the paths follows a road instead
                return []
            width = min(12, band_width(tags, path.tags, road))
            # Project both outer corners of the stripe onto the road
            # normal. Leave a kerb gap even after quarter-metre rounding.
            reach = (size*.125 - width*.125*abs(dx*rx+dy*ry) - .25)/abs(sine)
            approaches.append((reach, Stripe(node, centre, (dx, dy) if sine > 0 else (-dx, -dy),
                                             (rx, ry), 2*min(reach, path.reach), width, road,
                                             backward_share(street.tags, road), False, True)))
        stripe = max(approaches, key=lambda a: a[0])[1]
        if not 4 <= stripe.span <= 50:
            return []
        result.append(stripe)
    return result


def unique(stripes):
    """Different OSM nodes occasionally describe the very same painted band.
    Retain parallel markings on separately mapped carriageways and islands."""
    bins = defaultdict(list)
    for stripe in sorted(stripes, key=lambda p: (not p.traced, not p.signals, p.node)):
        x, y = stripe.centre
        i, j = math.floor(x/4), math.floor(y/4)
        dx, dy = stripe.walk

        def overlap(other):
            a, b = x-other.centre[0], y-other.centre[1]
            u, v = other.walk
            return (abs(dx*u+dy*v) > .88 and abs(a*dx+b*dy) < 1.8
                    and abs(a*dy-b*dx) < min(3., .19*min(stripe.width, other.width)))

        if any(overlap(p) for k in range(i-1, i+2) for m in range(j-1, j+2) for p in bins.get((k, m), ())):
            continue
        bins[i, j].append(stripe)
        yield stripe


def stop_approaches(stripe, links, xy):
    """Follow the two connected pavement chains for one block. Stop on
    entry to a junction, never on exit. A verified isolated mid-block
    signal can stop both sides. Omit uncertain forks and missing links."""
    if not stripe.signals or len(links.get(stripe.node, ())) != 2:
        return 0
    rx, ry = stripe.forward

    def distance(start):
        previous, here, travelled = stripe.node, start, 0.
        while True:
            x, y = xy[previous]
            u, v = xy[here]
            length = math.hypot(u-x, v-y)
            if length <= .05:
                return None
            travelled += length
            if travelled > 38:
                return math.inf
            onward = links[here] - {previous}
            if len(onward) != 1:
                for ref in onward:
                    a, b = xy[ref]
                    # Ignore a shallow merge or a slip road parallel to us.
                    if abs((a-u)*ry-(b-v)*rx) > .5*math.hypot(a-u, b-v):
                        return travelled
                return None
            previous, here = here, next(iter(onward))

    sides = {}
    for ref in links[stripe.node]:
        x, y = xy[ref]
        dx, dy = x-stripe.centre[0], y-stripe.centre[1]
        along = dx*rx + dy*ry
        if abs(along) > .7*math.hypot(dx, dy):
            sides[along > 0] = distance(ref)
    forward, backward = sides.get(True), sides.get(False)
    if forward is None or backward is None:
        return 0
    if min(forward, backward) == math.inf:
        return 64 if stripe.road.one_way else 192
    if forward < .7*backward:
        return 64
    if backward < .7*forward and not stripe.road.one_way:
        return 128
    return 0


def pack(grid, stripe):
    x, y = stripe.centre
    dx, dy = (component*stripe.span/2 for component in stripe.walk)
    rx, ry = stripe.forward
    road = stripe.road
    code = (stripe.backward | (16 if stripe.signals else 0) | (32 if road.one_way else 0)
            | stripe.stops | (stripe.width << 8))
    # Grid.add_line quantizes its fifth argument in 1/256 units.
    turn = math.atan2(ry, rx)/math.tau
    grid.add_line(x-dx, y-dy, x+dx, y+dy, turn*256, code)


def collect(pbf, grid):
    import osmium as osm

    nodes, centres = {}, {}
    paths, streets = defaultdict(list), defaultdict(list)
    links = defaultdict(set)

    def local(loc):
        if not loc.valid() or abs(loc.lon-grid.lon) > .58 or abs(loc.lat-grid.lat) > .29:
            return None
        x, y = grid.frame.local(loc.lon, loc.lat)
        if -grid.cols*CELL/2 <= x < grid.cols*CELL/2 and -grid.rows*CELL/2 <= y < grid.rows*CELL/2:
            return x, y
        return None

    def add(way, accepted, table):
        tags = dict(way.tags)
        points = [grid.frame.local(n.lon, n.lat) for n in way.nodes]
        for i, ref in accepted:
            direction = tangent(points, i)
            if direction:
                centres[ref] = points[i]
                through = 0 < i < len(points)-1
                reach = min(math.dist(points[j], points[i]) for j in (i-1, i+1)) if through else 0.
                table[ref].append(Arm(direction, through, tags, reach))

    # First find crossing evidence. Include unmapped and negative tags on
    # connected paths to prevent a positive tag on just one element winning.
    stream = (osm.FileProcessor(str(pbf)).with_locations()
              .with_filter(osm.filter.TagFilter(("highway", "crossing"), ("highway", "traffic_signals"),
                                                ("footway", "crossing"), ("path", "crossing"),
                                                ("cycleway", "crossing"), ("crossing", "marked"),
                                                ("crossing", "unmarked"), ("crossing", "zebra"),
                                                ("crossing:markings", "yes"), ("crossing:markings", "zebra"),
                                                ("crossing:markings", "no"))))
    for obj in stream:
        if obj.is_node():
            if local(obj.location) is not None:
                nodes[obj.id] = dict(obj.tags)
        elif obj.is_way() and len(obj.nodes) >= 2 and obj.tags.get("highway") in (
                "footway", "pedestrian", "path", "cycleway", "crossing"):
            if all(n.location.valid() for n in obj.nodes):
                accepted = [(i, n.ref) for i, n in enumerate(obj.nodes) if local(n.location) is not None]
                if accepted:
                    add(obj, accepted, paths)

    # Second pass is by OSM node identity, so opposite islands, parallel
    # roads, bridges and grade-separated paths cannot be joined by distance.
    targets = set(paths) | {ref for ref, tags in nodes.items() if marking(tags) > 0}
    stream = (osm.FileProcessor(str(pbf)).with_locations()
              .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
              .with_filter(osm.filter.TagFilter(*[("highway", v) for v in sorted(PAVED_CLASSES)])))
    for way in stream:
        if len(way.nodes) < 2 or not way.nodes[0].location.valid():
            continue
        if abs(way.nodes[0].lon-grid.lon) > .58 or abs(way.nodes[0].lat-grid.lat) > .29:
            continue
        accepted = [(i, n.ref) for i, n in enumerate(way.nodes) if n.ref in targets]
        if not all(n.location.valid() for n in way.nodes):
            continue
        if accepted:
            add(way, accepted, streets)
        if way.tags.get("highway") != "service" and carriageway(dict(way.tags)):
            previous = None
            for n in way.nodes:
                if n.ref not in centres:
                    centres[n.ref] = grid.frame.local(n.lon, n.lat)
                if previous is not None and previous != n.ref:
                    links[previous].add(n.ref)
                    links[n.ref].add(previous)
                previous = n.ref

    for ref, arms in streets.items():
        args = (ref, centres[ref], nodes.get(ref, {}), paths.get(ref, []), arms)
        if len(args[3]) > 1:
            diagonals = diagonal_pair(*args)
            if diagonals:
                yield from diagonals
                continue
        crossing = resolve(*args)
        if crossing:
            yield replace(crossing, stops=stop_approaches(crossing, links, centres))


def with_jamsil(stripes, frame):
    for stripe in stripes:
        if stripe.node == jamsil_roads.SOUTH_WALK:
            stripe = replace(stripe, span=jamsil_roads.APPROACH_WIDTH, width=16)
        yield stripe
    for i, (centre, direction, span, band, one) in enumerate(jamsil_roads.CROSSINGS, 1):
        here = jamsil_roads.local(frame, centre)
        next_point = jamsil_roads.local(frame, tuple(a+b for a, b in zip(centre, direction)))
        d = math.dist(here, next_point)
        u, v = ((a-b)/d for a, b in zip(next_point, here))
        yield Stripe(-i, here, (v, -u), (u, v), span, round(band*4),
                     Road(1, False, 2 if span <= 8 else 4, one, False), 0 if one else 8, False, False)


def build(pbf: Path, dest=DEST):
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    pavement_meta = json.loads((dest / "pavement_sources.json").read_bytes())
    if digest != pavement_meta["input_sha256"]:
        raise ValueError("Use the same OSM extract as capital_pavement.bin")
    grid = Grid(*REGIONS["capital"])
    stripes = list(unique(with_jamsil(collect(pbf, grid), grid.frame)))
    for stripe in stripes:
        pack(grid, stripe)
    stats = grid.write_lines(dest / "capital_crossings.bin")
    stats.update(traced=sum(s.traced for s in stripes), signals=sum(s.signals for s in stripes))
    stats.update(forward_stops=sum(bool(s.stops & 64) for s in stripes),
                 backward_stops=sum(bool(s.stops & 128) for s in stripes))
    meta = {k: pavement_meta[k] for k in ("attribution", "license", "copyright")}
    meta.update(input=SOURCE+pbf.name, input_sha256=digest, pavement_sha256=pavement_meta["capital"]["sha256"],
                description="Painted pedestrian crossings on shared OSM road nodes. Direction follows the "
                            "marked footway where mapped, otherwise perpendicular. Band widths and stop "
                            "bar placement are illustrative where exact markings are not surveyed. "
                            "Includes estimated bands on the stadium approaches in Jamsil.",
                format="RL01, crossing endpoints in quarter metres. Road angle CCW from east in 1/65536 turn. "
                       "Flags 0-3 backward share in sixteenths, 4 signal, 5 one-way, 6 forward stop, 7 backward stop, "
                       "8-15 band width in quarter metres.",
                capital=stats)
    (dest / "crossing_sources.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2)+"\n", encoding="utf8")
    return meta


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    print(build(**vars(cli.parse_args()))["capital"])
