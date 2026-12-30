"""Build the capital area's ground lane markings from the pavement source PBF.

Run python tools/visual_assets/build_road_lanes.py path/to/south-korea-261211.osm.pbf
with osmium 4.4 after build_road_pavement.py and build_road_crossings.py. Only the
offline build needs the map. RL01 cells, ENU endpoints and widths follow the
pavement. See lane_sources.json for the two words.
"""
import argparse
import hashlib
import json
import math
import struct
from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path

from build_road_pavement import PAVED_CLASSES, pavement
from build_street_lights import CELL, DEST, REGIONS, Grid, road_segments
import jamsil_roads

# The two modelled Gyeongbu decks include both approaches. Keyed by OSM
# abutment nodes. Phase is 10 m at the first joint, then add the measured span.
ABUTMENTS = {732031081: 10., 732031094: 10., 732031083: 10.96428, 732031096: 10.8868}
OUTER, INNER = 1, 2


def count(value):
    return int(value) if value and value.isascii() and value.isdigit() and len(value) <= 2 else None


def mapped(tags):
    total = count(tags.get("lanes"))
    forward, backward = count(tags.get("lanes:forward")), count(tags.get("lanes:backward"))
    return (total is not None and 1 <= total <= 10) or (
        forward is not None and backward is not None and 1 <= forward + backward <= 10
    )


def bus_lanes(tags, one, reverse):
    """Lane lists read left to right *in travel order*. A conditional lane
    still has paint. Mere permission for buses never marks a dedicated lane.
    """
    if tags["highway"] == "busway":
        return OUTER if one else OUTER | (OUTER << 2)
    bits = 0
    directions = [(":backward" if reverse else ":forward", 0)]
    if not one:
        directions.append((":backward", 2))
    for suffix, shift in directions:
        for vehicle in ("bus", "psv"):
            for condition in ("", ":conditional"):
                key = vehicle + ":lanes"
                value = tags.get(key + suffix + condition) or (tags.get(key + condition) if one else None)
                if value:
                    lanes = value.partition("@")[0].strip().split("|")
                    if lanes[-1] == "designated":
                        bits |= OUTER << shift
                    if len(lanes) > 1 and lanes[0] == "designated":
                        bits |= INNER << shift
    if bits:
        return bits
    for side, flag in (("left", INNER if one else OUTER << 2), ("right", OUTER)):
        if tags.get("busway:" + side) == "lane":
            bits |= (OUTER if flag == INNER else INNER) if reverse else flag
    if bits:
        return bits
    if tags.get("busway") == "lane" or tags.get("busway:both") == "lane":
        return OUTER if one else OUTER | (OUTER << 2)
    for suffix, shift in directions:
        for vehicle in ("bus", "psv"):
            key = "lanes:" + vehicle
            for condition in ("", ":conditional"):
                value = tags.get(key + suffix + condition) or (tags.get(key + condition) if one else None)
                if value and (count(value.partition("@")[0].strip()) or 0) > 0:
                    bits |= OUTER << shift
    return bits


@dataclass(frozen=True)
class Profile:
    lanes: int
    backward: int
    width: int
    rank: int
    bus: int

    def flipped(self):
        if not self.backward:
            return None
        return Profile(self.lanes, self.lanes - self.backward, self.width, self.rank,
                       (self.bus >> 2) | ((self.bus & 3) << 2))

    def words(self, station):
        phase = round(station * 32) % (640 if self.rank == 3 else 256)
        return phase | (self.rank << 10) | (self.bus << 12), self.lanes | (self.backward << 4) | (self.width << 8)


def profile(tags, paved=None):
    paved = paved or pavement(tags)
    if not paved:
        return None
    road, width = paved
    n = road.lanes
    if (road.bridge or tags.get("lane_markings") in ("no", "false", "0")
            or tags.get("junction") in ("roundabout", "circular")
            or tags.get("service") in ("parking_aisle", "driveway", "alley")
            or not road.rank and not mapped(tags)
            or not 2.2 <= width / (4 * n) <= 5.5
            or count(tags.get("lanes:both_ways"))
            or "lanes" in tags and not mapped(tags)):
        return None
    if n == 1 and not (road.one_way and (road.rank >= 2 or tags["highway"] == "busway")):
        return None
    if road.one_way:
        back = 0
    else:
        forward, back = count(tags.get("lanes:forward")), count(tags.get("lanes:backward"))
        if back is None:
            back = n - forward if forward is not None else n // 2
        if not 0 < back < n or (forward is not None and forward + back != n):
            return None
    return Profile(n, back, width, road.rank, bus_lanes(tags, road.one_way, road.reverse))


@dataclass
class Section:
    nodes: list
    points: list
    lanes: Profile
    measured: bool
    turns: tuple = ((), ())


def assemble(sections, neighbours):
    """Continue across a change of way ID, never across an intersection.
    A reversed two-way section must retain the same physical lane split.
    """
    ends = defaultdict(list)
    for i, section in enumerate(sections):
        for node in (section.nodes[0], section.nodes[-1]):
            ends[node].append(i)
    seen = set()
    for i, first in enumerate(sections):
        if i in seen:
            continue
        seen.add(i)
        chain = deque([first])
        for side in (0, -1):
            while True:
                node = chain[side].nodes[side]
                if len(neighbours[node]) != 2 or len(ends[node]) != 2:
                    break
                other = next((j for j in ends[node] if j not in seen), None)
                if other is None:
                    break
                item = sections[other]
                if node == item.nodes[side]:
                    if item.lanes.flipped() != first.lanes:
                        break
                    item = Section(item.nodes[::-1], item.points[::-1], first.lanes, item.measured)
                if item.lanes != first.lanes:
                    break
                seen.add(other)
                if side == 0:
                    chain.appendleft(item)
                else:
                    chain.append(item)
        yield chain


def junction(node, along, neighbours, xy, own):
    """Distance clear of the intersecting pavement, including the outer
    stripe on an oblique approach. A near-parallel merge has a bounded taper.
    """
    x, y = xy[node]
    u, v = along
    gap = 0.
    for adjacent, width in neighbours[node].items():
        a, b = xy[adjacent]
        dx, dy = a - x, b - y
        cross = min(1., abs(dx * v - dy * u) / max(.01, math.hypot(dx, dy)))
        if cross < .22:
            continue
        half = (width + own * math.sqrt(1. - cross * cross)) / 8.
        gap = max(gap, half / max(.55, cross))
    return (gap or own / 8.) + .75


def crossing_gaps(point, tangent, gap, bands):
    """At a junction, extend each side separately to the far edge of
    a nearby pedestrian crossing on this carriageway. Leave a mid-block
    crossing alone. Its own mask handles the paint there.
    """
    x, y = point
    dx, dy = tangent
    left = right = gap
    reach = gap + 20
    for i in range(math.floor((x-reach)/64), math.floor((x+reach)/64)+1):
        for j in range(math.floor((y-reach)/64), math.floor((y+reach)/64)+1):
            for a, b, u, v, limit in bands.get((i, j), ()):
                if abs(dx*u + dy*v) > .55 * math.hypot(u, v):
                    continue
                cx, cy = a + u/2 - x, b + v/2 - y
                along = dx*cx + dy*cy
                if abs(dy*cx - dx*cy) > 1.5 + abs(along)*.10:
                    continue
                # The indexed radius also includes 8 m for an arrow and
                # stop bar. Only crossing width and skew count for the gap.
                half = limit - 8 + abs(dx*u + dy*v)/2
                if abs(along) - half <= gap + 12:
                    left = max(left, half - along + .5)
                    right = max(right, half + along + .5)
    return left, right


def pieces(chain, neighbours, xy, bands=None):
    """Project a junction to the same simplified path as the pavement,
    then remove the gap from the whole chain, even across several short links.
    """
    spans, holes = [], []
    at = 0.
    phase = 0.
    before_deck = None
    for section in chain:
        start = len(spans)
        for a, b in zip(section.points, section.points[1:]):
            length = math.dist(a, b)
            if not length:
                continue
            spans.append((at, at + length, a, ((b[0] - a[0]) / length, (b[1] - a[1]) / length), section.measured))
            at += length
        if len(spans) == start:
            continue
        for node in section.nodes:
            if node in ABUTMENTS:
                if node == section.nodes[0]:
                    here = spans[start][0]
                elif node == section.nodes[-1]:
                    here = at
                    before_deck = here
                else:
                    raise ValueError("Check the Gyeongbu deck against newly mapped approaches")
                phase = ABUTMENTS[node] - here
            if len(neighbours[node]) < 3:
                continue
            x, y = xy[node]
            best = math.inf
            for lo, hi, (a, b), direction, _ in spans[start:]:
                u, v = direction
                t = min(hi - lo, max(0., (x - a) * u + (y - b) * v))
                error = (x - a - t * u) ** 2 + (y - b - t * v) ** 2
                if error < best:
                    best, here, tangent = error, lo + t, direction
            gap = junction(node, tangent, neighbours, xy, section.lanes.width)
            before, after = crossing_gaps(xy[node], tangent, gap, bands) if bands else (gap, gap)
            holes.append((here - before, here + after))
    # Intervals may overlap, for instance between the two halves of a divided street.
    clear = []
    cursor = 0.
    for a, b in sorted(holes) + [(at, at)]:
        # No tiny patch of paint on the short link between central islands.
        if a - cursor >= (7. if cursor and a < at else 4.):
            clear.append((cursor, a))
        cursor = max(cursor, b)
    # A new clipped endpoint can move up to 18 cm when stored. Advance
    # dashes by the length *after* rounding, including at the deck seam.
    j = 0
    for a, b in clear:
        while j < len(spans) and spans[j][1] <= a:
            j += 1
        run, distance = [], 0.
        for i in range(j, len(spans)):
            lo, hi, (x, y), (u, v), measured = spans[i]
            if lo >= b:
                break
            p, q = max(a, lo) - lo, min(b, hi) - lo
            start = (round((x + p * u) * 4) / 4, round((y + p * v) * 4) / 4)
            end = (round((x + q * u) * 4) / 4, round((y + q * v) * 4) / 4)
            if start != end:
                run.append((start, end, distance, measured))
                distance += math.dist(start, end)
        origin = phase + (b - distance if b == before_deck else a)
        for start, end, offset, measured in run:
            yield *start, *end, origin + offset, measured


def turn_lanes(tags, lanes, reverse):
    """Only directions explicitly marked on that lane. Skip a list whose
    length disagrees with the carriageway, and ambiguous two-way lists.
    """
    def decode(value, size):
        masks = {"left": 1, "through": 2, "right": 4, "reverse": 8}
        if not value or len(value.split("|")) != size:
            return ()
        result = []
        for token in value.split("|"):
            bits = 0
            for item in token.split(";"):
                if item not in masks:
                    bits = 0
                    break
                bits |= masks[item]
            result.append(bits)
        return tuple(result) if any(result) else ()

    forward = tags.get("turn:lanes:backward" if reverse else "turn:lanes:forward")
    if not lanes.backward:
        forward = forward or tags.get("turn:lanes")
    return (decode(forward, lanes.lanes - lanes.backward),
            decode(tags.get("turn:lanes:backward"), lanes.backward))


def crossing_bands(data):
    """Index the actual crossing bands by 64 m squares, including space
    for a stop bar, half an arrow and the quantisation of both layers.
    """
    magic, cols, rows, _, lon, lat = struct.unpack_from("<4sIIIdd", data)
    if magic != b"RL01" or (lon, lat, cols, rows) != REGIONS["capital"]:
        raise ValueError("Unexpected crossing grid")
    offsets = struct.unpack_from(f"<{cols*rows+1}I", data, 32)
    start = 32 + 4 * len(offsets)
    bands = defaultdict(list)
    for i, (lo, hi) in enumerate(zip(offsets, offsets[1:])):
        east, north = (i % cols - cols//2)*CELL, (i//cols - rows//2)*CELL
        for x, y, ex, ey, _, flags in struct.iter_unpack("<hhhhHH", data[start+lo*12:start+hi*12]):
            a, b = east + x/4, north + y/4
            u, v = (ex-x)/4, (ey-y)/4
            radius = (flags >> 8)/8 + 8
            for j in range(math.floor((a+min(u, 0)-radius)/64), math.floor((a+max(u, 0)+radius)/64)+1):
                for k in range(math.floor((b+min(v, 0)-radius)/64), math.floor((b+max(v, 0)+radius)/64)+1):
                    bands[j, k].append((a, b, u, v, radius))
    return bands


def near_crossing(x, y, bands):
    for a, b, u, v, limit in bands.get((math.floor(x/64), math.floor(y/64)), ()):
        t = max(0., min(1., ((x-a)*u + (y-b)*v) / max(.01, u*u + v*v)))
        if math.hypot(x-a-t*u, y-b-t*v) < limit:
            return True
    return False


def arrows(section, neighbours, xy, bands):
    """One row per mapped direction, on a straight piece just upstream of
    the turn. Move the whole row back together if there is a stop bar.
    """
    lanes = section.lanes
    length = 6. if lanes.rank == 3 else 5.
    stripes = list(pieces([section], neighbours, xy, bands))
    for reverse, codes in enumerate(section.turns):
        if not codes:
            continue
        other = lanes.lanes - len(codes)
        edge = None
        for x, y, ex, ey, *_ in (stripes if reverse else reversed(stripes)):
            if reverse:
                x, y, ex, ey = ex, ey, x, y
            if edge and edge != (ex, ey):
                break
            edge = (x, y)
            if math.dist((ex, ey), section.points[0 if reverse else -1]) > 45:
                break
            size = math.hypot(ex-x, ey-y)
            u, v = (ex-x)/size, (ey-y)/size
            placed = False
            for setback in (7., 13., 19., 25., 31.):
                if size < setback + length + 1:
                    break
                row = []
                for i, code in enumerate(codes):
                    if not code:
                        continue
                    right = (other + i + .5 - lanes.lanes/2) * lanes.width / (4*lanes.lanes)
                    tx, ty = ex - setback*u + right*v, ey - setback*v - right*u
                    x0, y0 = round((tx-length*u)*4)/4, round((ty-length*v)*4)/4
                    x1, y1 = round(tx*4)/4, round(ty*4)/4
                    if near_crossing((x0+x1)/2, (y0+y1)/2, bands):
                        break
                    row.append((x0, y0, x1, y1, 0, code | (6 << 8)))
                else:
                    yield from row
                    placed = True
                    break
            if placed:
                break


def collect(pbf, frame):
    import osmium as osm

    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.TagFilter(*[("highway", v) for v in sorted(PAVED_CLASSES)])))
    neighbours = defaultdict(dict)
    xy, sections = {}, []
    lon, lat, *_ = REGIONS["capital"]
    for way in ways:
        if len(way.nodes) < 2 or not way.nodes[0].location.valid():
            continue
        if abs(way.nodes[0].lon - lon) > .58 or abs(way.nodes[0].lat - lat) > .29:
            continue
        tags = dict(way.tags)
        paved = pavement(tags)
        if not paved or paved[0].bridge:
            continue
        road, width = paved
        lanes = profile(tags, paved)
        # Connecting public streets break a marking even if they carry
        # no paint themselves. Do not cut an arterial at every driveway.
        if not lanes and tags["highway"] == "service":
            continue
        nodes = [(n.ref, n.lon, n.lat) for n in way.nodes if n.location.valid()]
        if len(nodes) != len(way.nodes):
            continue
        ids = []
        for ref, lng, latitude in nodes:
            if ids and ref == ids[-1]:
                continue
            if ref not in xy:
                xy[ref] = frame.local(lng, latitude)
            if ids:
                neighbours[ids[-1]][ref] = width
                neighbours[ref][ids[-1]] = width
            ids.append(ref)
        if not lanes or len(ids) < 2:
            continue
        # Preserve the exact simplified bends, orientation and 256 m splits
        # used by capital_pavement. Measure dash phase on the quantised path.
        lines = list(road_segments([xy[i] for i in ids], road))
        if lines:
            path = [lines[0][:2]] + [s[2:4] for s in lines]
            points = [(round(x * 4) / 4, round(y * 4) / 4) for x, y in path]
            sections.append(Section(ids[::-1] if road.reverse else ids, points, lanes, mapped(tags),
                                    turn_lanes(tags, lanes, road.reverse)))
    return sections, neighbours, xy


def build(pbf, dest=DEST):
    source = json.loads((dest / "pavement_sources.json").read_bytes())
    with pbf.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != source["input_sha256"]:
            raise ValueError("Rebuild pavement from the same extract first")
    grid = Grid(*REGIONS["capital"])
    estimates = Grid(*REGIONS["capital"])
    turns = Grid(*REGIONS["capital"])
    sections, neighbours, xy = collect(pbf, grid.frame)
    crossings = (dest / "capital_crossings.bin").read_bytes()
    bands = crossing_bands(crossings)
    for section in sections:
        if any(section.turns):
            for arrow in arrows(section, neighbours, xy, bands):
                turns.add_line(*arrow)
    for chain in assemble(sections, neighbours):
        lanes = chain[0].lanes
        for x, y, ex, ey, station, measured in pieces(chain, neighbours, xy, bands):
            at, flags = lanes.words(station)
            # Grid.add_line stores its fifth argument in units of 1/256.
            target = grid if measured else estimates
            target.add_line(x, y, ex, ey, at / 256., flags)
    for street in jamsil_roads.STREETS:
        if not street.lanes:
            continue
        lanes = Profile(street.lanes, 0 if street.one_way else street.lanes//2,
                        round(street.width*4), street.road.rank, 0)
        for x, y, ex, ey, station, _ in street.lines(grid.frame, marking=True):
            at, flags = lanes.words(station)
            estimates.add_line(x, y, ex, ey, at / 256., flags)
    measured = sum(map(len, grid.lines))
    for cell, inferred in zip(grid.lines, estimates.lines):
        cell.update(inferred)
    meta = {k: source[k] for k in ("attribution", "copyright", "license", "input", "input_sha256")}
    meta.update(
        pavement_sha256=source["capital"]["sha256"],
        description="Ground lane boundaries inferred from mapped lane counts or arterial defaults. "
                    "Direction split estimated where omitted. Bus lane paint includes conditional designations. "
                    "Bus lane defaults to the outside where only its count is given.",
        layout="RL01. Word 4 low 10 bits: phase in 1/32 m modulo 20 m for rank 3, 8 m otherwise. "
               "Bits 10-11: rank. Bits 12-15: forward outer, forward inner, backward outer, backward inner bus. "
               "Word 5: lane count, backward count in 4-bit fields, then full width in quarter metres.",
        capital=grid.write_lines(dest / "capital_lanes.bin"),
    )
    meta["capital"]["bus_segments"] = sum(1 for cell in grid.lines for line in cell if line[4] >> 12)
    meta["capital"]["lane_counts"] = {"mapped": measured, "estimated": meta["capital"]["count"] - measured}
    meta["arrows"] = turns.write_lines(dest / "capital_arrows.bin")
    meta["arrows"]["crossings_sha256"] = hashlib.sha256(crossings).hexdigest()
    meta["arrows"]["description"] = ("Mapped turn:lanes only. RL01 tail to tip, width in quarter metres in high byte, "
                                     "low nibble left 1, through 2, right 4, U-turn 8. Setbacks are simulated.")
    (dest / "lane_sources.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    return meta


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    print(build(**vars(cli.parse_args()))["capital"])
