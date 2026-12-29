"""Compile local driving paths for the web scene, in the pavement's ENU grid.

Run python tools/visual_assets/build_street_traffic.py path/to/south-korea-261211.osm.pbf
after building pavement and crossings. Only the offline build uses osmium.
Connections come from shared map nodes, never from intersecting pixels.
"""
import argparse
from collections import Counter
from dataclasses import dataclass, replace
import hashlib
import json
import math
from pathlib import Path
import struct

from build_road_crossings import signal
from build_road_lanes import Profile, profile, turn_lanes
from build_road_pavement import PAVED_CLASSES, pavement
from build_street_lights import CELL, DEST, REGIONS, Frame, Road, road_segments

CROSSING, SIGNAL, JUNCTION, STOP = 1, 2, 4, 8
# The two raised road_bridges decks and the four adjoining ways. Elevations
# in ellipsoid metres measured on the upper, drivable faces of bridges.glb.
DECKS = ((59054156, 59054160, 59054157, 51.43), (59054158, 59054163, 59054159, 51.50))
STRUCTURE = {way: 1 + direction + 2 * part
             for direction, group in enumerate(DECKS) for part, way in enumerate(group[:3])}
RECORD = struct.Struct("<hhhhIIHBBBBBB")
TURN_BYTES = 256 * 5
HEADER_BYTES = 32 + 201 * 4 + TURN_BYTES + 2 * 20


def driving(tags, way=0):
    """Retain an unmarked single-lane connector when it links public roads.
    No private yards, pedestrian areas, tunnels or absent elevated geometry.
    """
    if (tags.get("access") in ("customers", "destination", "delivery")
            or tags.get("motor_vehicle") in ("delivery", "customers")
            or tags.get("service") in ("parking_aisle", "driveway", "alley")
            or tags.get("highway") == "service"):
        return None
    paved = pavement(tags)
    if not paved:
        return None
    road, width = paved
    if road.bridge:
        if STRUCTURE.get(way) not in (1, 2):
            return None
        road = replace(road, bridge=False)
    lanes = profile(tags, (road, width))
    if not lanes and road.one_way and road.rank and road.lanes == 1 and 10 <= width <= 22:
        lanes = Profile(1, 0, width, road.rank, 0)
    if not lanes:
        return None
    value = tags.get("maxspeed", "").strip().removesuffix(" km/h")
    speed = int(value) if value.isascii() and value.isdigit() and len(value) <= 3 else 0
    if not 10 <= speed <= 120:
        speed = (25, 35, 50, 80)[road.rank]
        if tags["highway"].endswith("_link"):
            speed = min(40, speed)
    return road, lanes, speed


def marked_nodes(data):
    """Recover the shared road-node positions stored at the centres of
    the rendered crosswalks. Both quarter-metre endpoints can round.
    """
    magic, cols, rows, _, lon, lat = struct.unpack_from("<4sIIIdd", data)
    if magic != b"RL01" or (lon, lat, cols, rows) != REGIONS["capital"]:
        raise ValueError("Unexpected crossing extent")
    offsets = struct.unpack_from(f"<{cols*rows+1}I", data, 32)
    start = 32 + 4 * len(offsets)
    nodes = {}
    for cell, (first, last) in enumerate(zip(offsets, offsets[1:])):
        east, north = (cell % cols - cols//2)*CELL, (cell//cols - rows//2)*CELL
        for x, y, ex, ey, _, flags in struct.iter_unpack("<hhhhHH", data[start+12*first:start+12*last]):
            key = (8*east+x+ex, 8*north+y+ey)
            nodes[key] = nodes.get(key, 0) | CROSSING | (SIGNAL if flags & 16 else 0)
    return nodes


@dataclass
class Way:
    osm: int
    nodes: list
    road: Road
    lanes: Profile
    speed: int
    turns: tuple


def collect(pbf, marks):
    import osmium as osm

    lon, lat, *_ = REGIONS["capital"]
    frame = Frame(lon, lat)
    flags, xy, ways = {}, {}, []
    degree = Counter()
    tags = [("highway", t) for t in sorted(PAVED_CLASSES)]
    tags.extend([("highway", "traffic_signals"), ("crossing:signals", "yes"), ("highway", "stop"),
                 ("crossing", "traffic_signals"), ("crossing", "pedestrian_signals")])
    stream = osm.FileProcessor(str(pbf)).with_locations().with_filter(osm.filter.TagFilter(*tags))
    for item in stream:
        if item.is_node():
            if item.location.valid() and abs(item.lon-lon) < .58 and abs(item.lat-lat) < .29:
                if signal(item.tags):
                    flags[item.id] = SIGNAL
                elif item.tags.get("highway") == "stop":
                    flags[item.id] = STOP
            continue
        if not item.is_way() or len(item.nodes) < 2 or not item.nodes[0].location.valid():
            continue
        if abs(item.nodes[0].lon-lon) > .58 or abs(item.nodes[0].lat-lat) > .29:
            continue
        tags = dict(item.tags)
        spec = driving(tags, item.id)
        if not spec or any(not n.location.valid() for n in item.nodes):
            continue
        road, lanes, speed = spec
        ids = []
        for n in item.nodes:
            ref = n.ref
            if ids and ids[-1] == ref:
                continue
            if ref not in xy:
                x, y = xy[ref] = frame.local(n.lon, n.lat)
                a, b = round(x*8), round(y*8)
                found = 0
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        found |= marks.get((a+dx, b+dy), 0)
                if found:
                    flags[ref] = flags.get(ref, 0) | found
            if ids:
                degree[ids[-1]] += 1
                degree[ref] += 1
            ids.append(ref)
        if len(ids) >= 2:
            if road.reverse:
                ids.reverse()
                road = replace(road, reverse=False)
            ways.append(Way(item.id, ids, road, lanes, speed, turn_lanes(tags, lanes, spec[0].reverse)))
    for ref, number in degree.items():
        if number > 2:
            flags[ref] = flags.get(ref, 0) | JUNCTION
    merge_controls(ways, xy, flags)
    return ways, xy, flags


def merge_controls(ways, xy, flags):
    """A signal and the crossing it serves can be successive nodes only
    centimetres apart. Fuse those two controls at the junction for routing.
    Only follow an actual edge. A nearby parallel carriageway is unrelated.
    """
    alias = {}

    def resolve(ref):
        while ref in alias:
            ref = alias[ref]
        return ref

    for way in ways:
        for start, end in zip(way.nodes, way.nodes[1:]):
            if not (flags.get(start) or flags.get(end)):
                continue
            a, b = resolve(start), resolve(end)
            if a == b or math.dist(xy[a], xy[b]) >= 1.2:
                continue
            if flags.get(b, 0) & JUNCTION:
                a, b = b, a
            alias[b] = a
            flags[a] = flags.get(a, 0) | flags.get(b, 0)
    if alias:
        for way in ways:
            ids = []
            for ref in way.nodes:
                node = resolve(ref)
                if not ids or ids[-1] != node:
                    ids.append(node)
            way.nodes = ids


def path(way, xy, flags):
    """Simplify with the pavement tolerances, pinning control points. A
    bend or a 256 m split has no shared ID, even at a geometric crossing.
    """
    ids = way.nodes
    first = 0
    yield ids[0], xy[ids[0]]
    for last in range(1, len(ids)):
        if last < len(ids)-1 and not flags.get(ids[last]):
            continue
        line = [xy[ref] for ref in ids[first:last+1]]
        parts = list(road_segments(line, way.road))
        for _, _, x, y, *_ in parts[:-1]:
            yield None, (x, y)
        yield ids[last], line[-1]
        first = last


def make_grid(ways, xy, flags):
    _, _, cols, rows = REGIONS["capital"]
    cells = [[] for _ in range(cols*rows)]
    names, table, decks = {}, {(): 0}, {}
    serial = 0
    for way in ways:
        if STRUCTURE.get(way.osm) in (1, 2):
            decks[way.osm] = (*xy[way.nodes[0]], *xy[way.nodes[-1]])
        profile_word = way.lanes.words(0)[1]
        turns = tuple(table.setdefault(row, len(table)) for row in way.turns)
        code = way.lanes.rank | (way.lanes.bus << 2)
        prev = None
        for ref, (x, y) in path(way, xy, flags):
            node = names.get(ref)
            if node is None:
                serial += 1
                node = serial
                if ref is not None:
                    names[ref] = node
            point = round(x*4), round(y*4), node, flags.get(ref, 0)
            if prev:
                a, b, start, control = prev
                ex, ey = point[:2]
                col = (a+ex)//(8*CELL) + cols//2
                row = (b+ey)//(8*CELL) + rows//2
                if 0 <= col < cols and 0 <= row < rows and (a, b) != (ex, ey):
                    west, south = (col-cols//2)*4*CELL, (row-rows//2)*4*CELL
                    record = RECORD.pack(a-west, b-south, ex-west, ey-south, start, node, profile_word,
                                         code, way.speed, control | (STRUCTURE.get(way.osm, 0) << 4),
                                         point[3], *turns)
                    cells[row*cols+col].append(record)
            prev = point
    return cells, table, decks


def serialize(cells, table, decks):
    lon, lat, cols, rows = REGIONS["capital"]
    offsets = [0]
    for cell in cells:
        offsets.append(offsets[-1] + len(cell))
    masks = bytearray(TURN_BYTES)
    for lanes, index in table.items():
        if index >= 256 or len(lanes) > 10:
            raise ValueError("Expand ST01 turn vocabulary")
        for i, value in enumerate(lanes):
            masks[5*index + i//2] |= value << (4*(i%2))
    data = bytearray(struct.pack("<4sIIIdd", b"ST01", cols, rows, offsets[-1], lon, lat))
    data.extend(struct.pack(f"<{len(offsets)}I", *offsets))
    data.extend(masks)
    for bridge, _, _, height in DECKS:
        data.extend(struct.pack("<5f", *decks[bridge], height))
    assert len(data) == HEADER_BYTES
    counts = Counter()
    live = {}
    for cell in cells:
        for record in sorted(cell):
            data.extend(record)
            _, _, _, _, a, b, word, code, _, fa, fb, forward, backward = RECORD.unpack(record)
            live[a], live[b] = fa & 15, fb
            counts["directions"] += 1 + bool(word & 240)
            counts["turn_profiles"] += bool(forward) + bool(backward)
            counts["bus_segments"] += bool(code & 60)
    counts.update(nodes=len(live), segments=offsets[-1], signals=sum(bool(v & SIGNAL) for v in live.values()),
                  crossings=sum(bool(v & CROSSING) for v in live.values()),
                  junctions=sum(bool(v & JUNCTION) for v in live.values()))
    return data, dict(counts)


def build(pbf: Path, dest=DEST):
    source = json.loads((dest / "pavement_sources.json").read_bytes())
    with pbf.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != source["input_sha256"]:
            raise ValueError("Use the same OSM extract as the roads")
    walks = (dest / "capital_crossings.bin").read_bytes()
    data, stats = serialize(*make_grid(*collect(pbf, marked_nodes(walks))))
    stats["sha256"] = hashlib.sha256(data).hexdigest()
    meta = {k: source[k] for k in ("attribution", "copyright", "license", "input", "input_sha256")}
    meta.update(capital=stats, crossings_sha256=hashlib.sha256(walks).hexdigest(),
                pavement_sha256=source["capital"]["sha256"],
                description="Simulated street traffic on mapped public roads, including the two modelled Gyeongbu "
                            "decks. Lane counts and speeds estimated by class where absent. Turn masks from turn:lanes.",
                format="ST01, 4096 m cells. One 24-byte record per physical segment, both travel directions. "
                       "Quarter-metre endpoints and shared node IDs. Signal and crossing flags indicate locations only.")
    (dest / "capital_traffic.bin").write_bytes(data)
    (dest / "traffic_sources.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return stats


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    print(build(**vars(cli.parse_args())))
