"""A hand-drawn vertiport deck: pads placed one by one and joined by taxi links.

`vertiport_layout` generates a deck from a pattern and a few counts. A design is
the same deck drawn by hand in the vertiport studio: every FATO, stand and
junction has its own position, and the links between them are the taxi network.
Coordinates are local metres, x east and y north, with no heading applied.
Pad sizes are never stored; they follow the design aircraft's D-value through
`vertiport_layout.dimensions_for`, exactly as a generated deck's do.

Pure: no I/O. A generated layout becomes a design through `from_layout`, which
is how the studio offers the existing patterns as starting templates.
"""
from __future__ import annotations

import heapq
import math

from digital_twin.model_library import vertiport_layout

SCHEMA_VERSION = 1
MAX_FATOS = 8
MAX_STANDS = 40
MAX_NODES = 200
MAX_LINKS = 400
EXTENT_M = 2000.0
FATO_ROLES = vertiport_layout.FATO_ROLES
LINK_DIRECTIONS = ("both", "forward")
# How the 3D view dresses the deck. It changes nothing in the analysis.
STYLES = {"ground": "지상형", "elevated": "고가형", "rooftop": "옥상형"}
DEFAULT_STYLE = "ground"
DECK_HEIGHT = {"ground": 1.0, "elevated": 12.0, "rooftop": 40.0}
# Half-width of the corridor an arrival or departure is taken to fly, and how
# far out from the pad another pad is treated as lying under it.
FLIGHT_SECTOR_DEG = 15.0
FLIGHT_SECTOR_REACH_D = 6.0


def _number(raw, field, low, high, default=None):
    if raw is None:
        if default is None:
            raise ValueError(f"{field}: required")
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        raise ValueError(f"{field}: number expected")
    if not low <= raw <= high:
        raise ValueError(f"{field}: must be between {low:g} and {high:g}")
    return float(raw)


def _identifier(raw, field, seen):
    if not isinstance(raw, str) or not 1 <= len(raw) <= 12 or not raw.replace("_", "").isalnum():
        raise ValueError(f"{field}: 1-12 letters or digits expected")
    if raw in seen:
        raise ValueError(f"{field}: '{raw}' is used twice")
    seen.add(raw)
    return raw


def _items(raw, field, limit, minimum=0):
    if raw is None:
        raw = []
    if not isinstance(raw, list) or not all(isinstance(item, dict) for item in raw):
        raise ValueError(f"{field}: list of objects expected")
    if not minimum <= len(raw) <= limit:
        raise ValueError(f"{field}: {minimum} to {limit} items expected")
    return raw


def validate(raw):
    """A normalised design, or ValueError('field: reason')."""
    if not isinstance(raw, dict):
        raise ValueError("design: object expected")
    name = raw.get("name", "새 버티포트")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise ValueError("name: 1-80 characters expected")
    style = raw.get("style", DEFAULT_STYLE)
    if style not in STYLES:
        raise ValueError(f"style: one of {', '.join(STYLES)}")
    seen = set()
    fatos = []
    for index, item in enumerate(_items(raw.get("fatos"), "fatos", MAX_FATOS)):
        field = f"fatos[{index}]"
        role = item.get("role", "both")
        if role not in FATO_ROLES:
            raise ValueError(f"{field}.role: one of {', '.join(FATO_ROLES)}")
        fatos.append({
            "id": _identifier(item.get("id"), f"{field}.id", seen),
            "x": round(_number(item.get("x"), f"{field}.x", -EXTENT_M, EXTENT_M), 2),
            "y": round(_number(item.get("y"), f"{field}.y", -EXTENT_M, EXTENT_M), 2),
            "role": role,
            # Compass bearings seen from the pad: where arrivals come from, where departures go.
            "approach_deg": round(_number(item.get("approach_deg"), f"{field}.approach_deg", -360, 360, 0.0) % 360, 1),
            "departure_deg": round(_number(item.get("departure_deg"), f"{field}.departure_deg", -360, 360, 0.0) % 360, 1),
        })
    stands = []
    for index, item in enumerate(_items(raw.get("stands"), "stands", MAX_STANDS)):
        field = f"stands[{index}]"
        charger = item.get("charger", True)
        if not isinstance(charger, bool):
            raise ValueError(f"{field}.charger: true or false expected")
        stands.append({
            "id": _identifier(item.get("id"), f"{field}.id", seen),
            "x": round(_number(item.get("x"), f"{field}.x", -EXTENT_M, EXTENT_M), 2),
            "y": round(_number(item.get("y"), f"{field}.y", -EXTENT_M, EXTENT_M), 2),
            "charger": charger,
        })
    nodes = []
    for index, item in enumerate(_items(raw.get("nodes"), "nodes", MAX_NODES)):
        field = f"nodes[{index}]"
        nodes.append({
            "id": _identifier(item.get("id"), f"{field}.id", seen),
            "x": round(_number(item.get("x"), f"{field}.x", -EXTENT_M, EXTENT_M), 2),
            "y": round(_number(item.get("y"), f"{field}.y", -EXTENT_M, EXTENT_M), 2),
        })
    links, link_ids, pairs = [], set(), set()
    for index, item in enumerate(_items(raw.get("links"), "links", MAX_LINKS)):
        field = f"links[{index}]"
        start, end = item.get("from"), item.get("to")
        if start not in seen or end not in seen:
            raise ValueError(f"{field}: from and to must name a FATO, stand or node")
        if start == end:
            raise ValueError(f"{field}: a link joins two different points")
        if frozenset((start, end)) in pairs:
            raise ValueError(f"{field}: {start} and {end} are already linked")
        pairs.add(frozenset((start, end)))
        direction = item.get("direction", "both")
        if direction not in LINK_DIRECTIONS:
            raise ValueError(f"{field}.direction: one of {', '.join(LINK_DIRECTIONS)}")
        links.append({"id": _identifier(item.get("id"), f"{field}.id", link_ids),
                      "from": start, "to": end, "direction": direction})
    design = {
        "schema_version": SCHEMA_VERSION,
        "name": name.strip(),
        "style": style,
        "vehicle_d_m": _number(raw.get("vehicle_d_m"), "vehicle_d_m", *vertiport_layout.VEHICLE_D_RANGE, 12.0),
        "deck_height_m": _number(raw.get("deck_height_m"), "deck_height_m",
                                 *vertiport_layout.PLATFORM_HEIGHT_RANGE, DECK_HEIGHT[style]),
        "fatos": fatos, "stands": stands, "nodes": nodes, "links": links,
    }
    if raw.get("carrier_count") is not None:
        design["carrier_count"] = vertiport_layout.carrier_count(len(stands), raw["carrier_count"])
    for key in ("id", "created_at", "updated_at"):
        if isinstance(raw.get(key), str):
            design[key] = raw[key]
    return design


def dimensions(design):
    return vertiport_layout.dimensions_for(design["vehicle_d_m"])


def points(design):
    """Every linkable point by id: {'id', 'kind', 'x', 'y'}."""
    found = {}
    for kind, key in (("fato", "fatos"), ("stand", "stands"), ("node", "nodes")):
        for item in design[key]:
            found[item["id"]] = {"id": item["id"], "kind": kind, "x": item["x"], "y": item["y"]}
    return found


def link_length(design, link, located=None):
    located = located or points(design)
    a, b = located[link["from"]], located[link["to"]]
    return math.hypot(b["x"] - a["x"], b["y"] - a["y"])


def graph(design):
    """{point id: [(neighbour id, link id, length_m)]}, one-way links one way only."""
    located = points(design)
    out = {identifier: [] for identifier in located}
    for link in design["links"]:
        length = link_length(design, link, located)
        out[link["from"]].append((link["to"], link["id"], length))
        if link["direction"] == "both":
            out[link["to"]].append((link["from"], link["id"], length))
    return out


def taxi_path(design, start, goal, network=None):
    """Shortest taxi path as [(link id, from id, to id, length_m)], or None.

    A path never taxies through another pad: FATOs and stands are ends only.
    """
    network = network or graph(design)
    ends = {item["id"] for item in design["fatos"]} | {item["id"] for item in design["stands"]}
    best, queue, previous = {start: 0.0}, [(0.0, start)], {}
    while queue:
        distance, here = heapq.heappop(queue)
        if here == goal:
            break
        if distance > best.get(here, math.inf) or (here != start and here in ends):
            continue
        for neighbour, link_id, length in network[here]:
            candidate = distance + length
            if candidate < best.get(neighbour, math.inf) - 1e-9:
                best[neighbour] = candidate
                previous[neighbour] = (here, link_id, length)
                heapq.heappush(queue, (candidate, neighbour))
    if goal not in previous:
        return None
    path, here = [], goal
    while here != start:
        origin, link_id, length = previous[here]
        path.append((link_id, origin, here, length))
        here = origin
    return path[::-1]


def bounds(design, margin_m=None):
    """The deck rectangle [min x, min y, max x, max y]: the pads plus the platform margin."""
    size = dimensions(design)
    margin = size["platform_margin_m"] if margin_m is None else margin_m
    boxes = [(item["x"], item["y"], size["safety_margin_m"] + size["fato_radius_m"]) for item in design["fatos"]]
    boxes += [(item["x"], item["y"], size["gate_radius_m"]) for item in design["stands"]]
    boxes += [(item["x"], item["y"], size["taxiway_width_m"] / 2) for item in design["nodes"]]
    if not boxes:
        return [-30.0, -30.0, 30.0, 30.0]
    return [round(min(x - r for x, _, r in boxes) - margin, 2), round(min(y - r for _, y, r in boxes) - margin, 2),
            round(max(x + r for x, _, r in boxes) + margin, 2), round(max(y + r for _, y, r in boxes) + margin, 2)]


def _bearing(a, b):
    return math.degrees(math.atan2(b["x"] - a["x"], b["y"] - a["y"])) % 360


def _angle_between(a, b):
    return abs((a - b + 180) % 360 - 180)


def check(design):
    """What a designer should look at: [{'level': 'error'|'warning', 'code', 'message', 'ids'}].

    An error means the deck cannot be operated as drawn, so the analysis refuses it.
    """
    size = dimensions(design)
    found = []

    def add(level, code, message, *ids):
        found.append({"level": level, "code": code, "message": message, "ids": list(ids)})

    fatos, stands = design["fatos"], design["stands"]
    if not any(f["role"] in ("landing", "both") for f in fatos):
        add("error", "no_landing_fato", "착륙할 수 있는 FATO가 없습니다")
    if not any(f["role"] in ("takeoff", "both") for f in fatos):
        add("error", "no_takeoff_fato", "이륙할 수 있는 FATO가 없습니다")
    if not stands:
        add("error", "no_stand", "주기장이 없습니다")
    pads = [(f, size["fato_radius_m"]) for f in fatos] + [(s, size["gate_radius_m"]) for s in stands]
    for index, (first, r1) in enumerate(pads):
        for second, r2 in pads[index + 1:]:
            gap = math.hypot(first["x"] - second["x"], first["y"] - second["y"]) - r1 - r2
            if gap < -0.01:
                add("warning", "pads_overlap", f"{first['id']}와 {second['id']}가 {-gap:.1f} m 겹칩니다",
                    first["id"], second["id"])
    network = graph(design)
    for fato in fatos:
        if fato["role"] in ("landing", "both"):
            for stand in stands:
                if taxi_path(design, fato["id"], stand["id"], network) is None:
                    add("warning", "no_taxi_in", f"{fato['id']}에서 {stand['id']}로 가는 길이 없습니다",
                        fato["id"], stand["id"])
        if fato["role"] in ("takeoff", "both"):
            for stand in stands:
                if taxi_path(design, stand["id"], fato["id"], network) is None:
                    add("warning", "no_taxi_out", f"{stand['id']}에서 {fato['id']}로 가는 길이 없습니다",
                        stand["id"], fato["id"])
    reach = FLIGHT_SECTOR_REACH_D * design["vehicle_d_m"]
    for fato in fatos:
        legs = []
        if fato["role"] in ("landing", "both"):
            legs.append(("진입", fato["approach_deg"]))
        if fato["role"] in ("takeoff", "both"):
            legs.append(("출발", fato["departure_deg"]))
        for label, bearing in legs:
            for other, _ in pads:
                if other is fato:
                    continue
                distance = math.hypot(other["x"] - fato["x"], other["y"] - fato["y"])
                if distance <= reach and _angle_between(_bearing(fato, other), bearing) <= FLIGHT_SECTOR_DEG:
                    add("warning", "flight_path_over_pad", f"{fato['id']} {label} 경로가 {other['id']} 위를 지납니다",
                        fato["id"], other["id"])
    if stands and fatos:
        usable_in = any(taxi_path(design, f["id"], s["id"], network) for f in fatos if f["role"] != "takeoff" for s in stands)
        usable_out = any(taxi_path(design, s["id"], f["id"], network) for f in fatos if f["role"] != "landing" for s in stands)
        if not usable_in or not usable_out:
            add("error", "deck_not_connected", "FATO와 주기장을 오가는 길이 없습니다. 링크로 이어 주세요")
    return found


def from_layout(layout, name="새 버티포트"):
    """A design with the pads and taxi network of a generated layout, heading removed."""
    heading = float(layout.get("frame", {}).get("heading_deg", 0.0))

    def local(point):
        x, y = vertiport_layout.rotate(point, -heading) if heading else point
        return round(x, 2), round(y, 2)

    centre_x = sum(local(f["center_m"])[0] for f in layout["gates"]) / max(1, len(layout["gates"]))
    centre_y = sum(local(f["center_m"])[1] for f in layout["gates"]) / max(1, len(layout["gates"]))
    fatos = []
    for fato in layout["fatos"]:
        x, y = local(fato["center_m"])
        # Arrivals and departures default to the side facing away from the stands.
        outward = round(math.degrees(math.atan2(x - centre_x, y - centre_y)) % 360, 1)
        fatos.append({"id": fato["id"], "x": x, "y": y, "role": fato["role"],
                      "approach_deg": outward, "departure_deg": outward})
    chargers = {charger["gate"] for charger in layout.get("chargers", [])}
    stands = [{"id": gate["id"], "x": local(gate["center_m"])[0], "y": local(gate["center_m"])[1],
               "charger": gate["id"] in chargers} for gate in layout["gates"]]
    nodes = [{"id": node["id"], "x": local(node["position_m"])[0], "y": local(node["position_m"])[1]}
             for node in layout["nodes"] if node["kind"] == "junction"]
    links = [{"id": edge["id"], "from": edge["from"], "to": edge["to"], "direction": "both"} for edge in layout["edges"]]
    height = float(layout.get("platform", {}).get("height_m", DECK_HEIGHT[DEFAULT_STYLE]))
    style = "rooftop" if height >= 25 else "elevated" if height >= 5 else "ground"
    return validate({"name": name, "style": style, "deck_height_m": height,
                     "carrier_count": layout.get("carrier_count"),
                     "vehicle_d_m": layout["dimensions"]["vehicle_d_m"],
                     "fatos": fatos, "stands": stands, "nodes": nodes, "links": links})


def clear_bearings(design):
    """The design with each FATO's arrival and departure turned, by the least angle in 5 degree steps, off any other pad
    that would lie under it (the `flight_path_over_pad` check). `from_layout` points them away from the stands' middle,
    which for a deck with its FATOs in the middle (원형 배치, 중정 사각) crosses the stands around them; a bearing with no
    clear way out is left as it was."""
    design = validate(design)
    reach = FLIGHT_SECTOR_REACH_D * design["vehicle_d_m"]
    pads = design["fatos"] + design["stands"]

    def clear(fato, bearing):
        return not any(other is not fato and math.hypot(other["x"] - fato["x"], other["y"] - fato["y"]) <= reach
                       and _angle_between(_bearing(fato, other), bearing) <= FLIGHT_SECTOR_DEG for other in pads)
    fatos = []
    for fato in design["fatos"]:
        turned = dict(fato)
        for key in ("approach_deg", "departure_deg"):
            if clear(fato, fato[key]):
                continue
            found = next((bearing % 360 for step in range(5, 181, 5) for bearing in (fato[key] + step, fato[key] - step)
                          if clear(fato, bearing % 360)), None)
            if found is not None:
                turned[key] = round(found, 1)
        fatos.append(turned)
    return validate({**design, "fatos": fatos})


def template(pattern="row", stands=4, fatos=1, vehicle_d_m=12.0, name="새 버티포트"):
    """A starting design from one of the generated patterns."""
    if isinstance(fatos, bool) or not isinstance(fatos, int):
        raise ValueError("fatos: whole number expected")
    definition = vertiport_layout.validate_definition({
        "name": name, "latitude": 0.0, "longitude": 0.0, "heading_deg": 0.0, "pattern": pattern,
        "gates": stands, "vehicle_d_m": vehicle_d_m, "fatos": [{"role": "both"} for _ in range(fatos)]})
    return from_layout(vertiport_layout.generate_layout(definition), name)


def describe():
    options = vertiport_layout.describe_options()
    return {
        "schema_version": SCHEMA_VERSION,
        "styles": [{"id": key, "label": label, "deck_height_m": DECK_HEIGHT[key]} for key, label in STYLES.items()],
        "fato_roles": list(FATO_ROLES), "link_directions": list(LINK_DIRECTIONS),
        "patterns": options["patterns"], "vehicle_classes": options["vehicle_classes"],
        "limits": {"fatos": MAX_FATOS, "stands": MAX_STANDS, "nodes": MAX_NODES, "links": MAX_LINKS,
                   "template_stands": vertiport_layout.MAX_GATES, "vehicle_d_m": list(vertiport_layout.VEHICLE_D_RANGE),
                   "deck_height_m": list(vertiport_layout.PLATFORM_HEIGHT_RANGE)},
        "flight_sector_deg": FLIGHT_SECTOR_DEG,
    }


# ---- the deck as the map draws a vertiport ---------------------------------------------------------------------
# A design holds only what the analysis needs. The map's vertiports are generated layouts (`vertiport_layout`)
# that also carry what stands on the deck for people: a charging cabinet and a boarding lounge at every stand,
# edge protection, lighting, the painted name and, for a raised deck, the storey under it. `layout` gives a
# design the same, by the generator's own rules, so the studio's 3D is the vertiport the map would draw.

def _segment_distance(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dy * dy
    t = 0.0 if length <= 1e-12 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def _inside(p, ring):
    inside = False
    for i in range(len(ring)):
        a, b = ring[i], ring[i - 1]
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]:
            inside = not inside
    return inside


def _segments_cross(a, b, c, d):
    def turn(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    return turn(a, b, c) * turn(a, b, d) < 0 and turn(c, d, a) * turn(c, d, b) < 0


def _ring_reaches(ring, a, b, clearance):
    """Whether the polygon comes within `clearance` of the segment a-b (a point when a is b)."""
    if _inside(a, ring) or _inside(b, ring):
        return True
    edges = list(zip(ring, ring[1:] + ring[:1]))
    if any(_segments_cross(a, b, p, q) for p, q in edges):
        return True
    near = min(min(_segment_distance(p, a, b) for p in ring),
               min(_segment_distance(a, p, q) for p, q in edges), min(_segment_distance(b, p, q) for p, q in edges))
    return near < clearance


def layout(design):
    """The design as a vertiport layout (`vertiport_layout` schema 3), in the design's own frame (x east, y north,
    no heading, not re-centred), so that it lies exactly under what the studio draws.

    Per stand, as the generator does: the charging cabinet opposite the way the stand is taxied into (a stand
    without a charger keeps the place but no cabinet), and beside it the boarding lounge. A lounge that would stand
    on a pad, a taxi link or another stand's service is left as the small boarding shelter. The deck is the drawn
    one grown to hold all of that, with the painted name along its far side. Display only: nothing in the analysis
    reads it."""
    design = validate(design)
    dims = dimensions(design)
    generator = vertiport_layout
    located = points(design)
    stands, fatos = design["stands"], design["fatos"]
    neighbours = {stand["id"]: [] for stand in stands}
    for link in design["links"]:
        for here, there in ((link["from"], link["to"]), (link["to"], link["from"])):
            if here in neighbours:
                neighbours[here].append(located[there])
    service = []
    for stand in stands:
        away = [0.0, 0.0]
        for other in neighbours[stand["id"]]:
            dx, dy = stand["x"] - other["x"], stand["y"] - other["y"]
            length = math.hypot(dx, dy)
            if length > 1e-9:
                away[0] += dx / length
                away[1] += dy / length
        length = math.hypot(*away)
        away = (away[0] / length, away[1] / length) if length > 1e-6 else (0.0, -1.0)
        service.append((stand["x"] + away[0] * dims["charger_offset_m"], stand["y"] + away[1] * dims["charger_offset_m"]))
    gates = [{"id": stand["id"], "design_m": (stand["x"], stand["y"])} for stand in stands]
    cabinets = [{"id": f"C{index}", "gate": stand["id"], "design_m": point}
                for index, (stand, point) in enumerate(zip(stands, service), start=1)]
    boarding = generator._boarding_points(type("Stands", (), {"gates": gates})(), cabinets, dims)
    has_charger = {stand["id"]: stand["charger"] for stand in stands}
    for item in boarding:
        if not has_charger[item["gate"]]:
            item["charger"] = None

    # What a lounge may not stand on.
    half = dims["taxiway_width_m"] / 2
    circles = [((f["x"], f["y"]), dims["fato_radius_m"] + dims["safety_margin_m"]) for f in fatos]
    circles += [((s["x"], s["y"]), dims["gate_radius_m"]) for s in stands]
    corridors = [((located[link["from"]]["x"], located[link["from"]]["y"]),
                  (located[link["to"]]["x"], located[link["to"]]["y"])) for link in design["links"]]
    kept = []
    for index, item in enumerate(boarding):
        ring = [tuple(p) for p in item["lounge_design"]["corners"]]
        others = [cabinets[k]["design_m"] for k in range(len(cabinets)) if k != index]
        blocked = (any(_ring_reaches(ring, c, c, r) for c, r in circles)
                   or any(_ring_reaches(ring, a, b, half) for a, b in corridors)
                   or any(_ring_reaches(ring, c, c, dims["charger_radius_m"]) for c in others)
                   or any(_ring_reaches(other, p, p, 0.3) for other in kept for p in ring)
                   or any(_inside(p, ring) for other in kept for p in other))
        if blocked:
            item.pop("lounge_design")
        else:
            kept.append(ring)

    # The deck: as drawn, grown for the cabinets, shelters and lounges, with the name strip along the far side.
    min_x, min_y, max_x, max_y = bounds(design)
    margin = dims["platform_margin_m"]
    extents = [(item["design_m"], dims["charger_radius_m"]) for item in cabinets if has_charger[item["gate"]]]
    extents += [(item["design_m"], item["radius_m"]) for item in boarding]
    extents += [(corner, 0.6) for item in boarding if item.get("lounge_design") for corner in item["lounge_design"]["corners"]]
    middle = (min_x + max_x) / 2
    for (x, y), r in extents:
        min_x, max_x = min(min_x, x - r - margin), max(max_x, x + r + margin)
        min_y, max_y = min(min_y, y - r - margin), max(max_y, y + r + margin)
    # grown evenly about the drawn deck's middle, as the generator grows its decks, so the name stays centred
    reach = max(max_x - middle, middle - min_x)
    min_x, max_x = middle - reach, middle + reach
    name_height = max(4.0, round(0.4 * dims["vehicle_d_m"], 2))
    strip = name_height + 2 * 1.5
    name_centre = ((min_x + max_x) / 2, max_y + strip / 2)
    max_y += strip

    def place(point):
        return [round(float(point[0]), 3), round(float(point[1]), 3)]
    corners = [place(p) for p in ((min_x, min_y), (max_x, min_y), (max_x, max_y), (min_x, max_y))]
    barrier = generator._barrier(min_x, max_x, min_y, max_y, [{"design_m": (f["x"], f["y"])} for f in fatos], dims)
    kinds = {"fato": "fato", "stand": "gate", "node": "junction"}

    def edge_kind(link):
        ends = (located[link["from"]]["kind"], located[link["to"]]["kind"])
        return "stand" if "stand" in ends else "fato" if "fato" in ends else "spine"
    boarding_out = [{"id": item["id"], "gate": item["gate"], "charger": item["charger"],
                     "center_m": place(item["design_m"]), "size_m": item["size_m"], "height_m": item["height_m"],
                     "along": item["along"],
                     **({"lounge": generator._lounge(item, place, 0.0)} if item.get("lounge_design") else {})}
                    for item in boarding]
    result = {
        "schema_version": 3,
        "pattern": "studio",
        **({"carrier_count": design["carrier_count"]} if "carrier_count" in design else {}),
        "pattern_label": "직접 그린 배치",
        "frame": {"latitude": 0.0, "longitude": 0.0, "altitude_m": None, "heading_deg": 0.0},
        "dimensions": dims,
        "platform": {"corners_m": corners, "height_m": float(design["deck_height_m"]),
                     "size_m": [round(max_x - min_x, 3), round(max_y - min_y, 3)]},
        "name_area": {"center_m": place(name_centre), "along": "x", "length_m": round(max_x - min_x - 2 * margin, 3),
                      "height_m": round(name_height, 3), "strip_m": round(strip, 3)},
        "fatos": [{"id": f["id"], "role": f["role"], "marking": "F", "center_m": place((f["x"], f["y"])), "side": "center",
                   "radius_m": dims["fato_radius_m"], "tlof_radius_m": dims["tlof_radius_m"],
                   "safety_radius_m": round(dims["fato_radius_m"] + dims["safety_margin_m"], 2)} for f in fatos],
        "gates": [{"id": s["id"], "marking": s["id"], "center_m": place((s["x"], s["y"])), "radius_m": dims["gate_radius_m"]}
                  for s in stands],
        "chargers": [{"id": item["id"], "gate": item["gate"], "center_m": place(item["design_m"]),
                      "radius_m": round(dims["charger_radius_m"], 2)} for item in cabinets if has_charger[item["gate"]]],
        "nodes": [{"id": p["id"], "kind": kinds[p["kind"]], "position_m": place((p["x"], p["y"]))} for p in located.values()],
        "edges": [{"id": link["id"], "from": link["from"], "to": link["to"], "kind": edge_kind(link),
                   "length_m": round(link_length(design, link, located), 3), "width_m": dims["taxiway_width_m"],
                   "points_m": [place((located[link["from"]]["x"], located[link["from"]]["y"])),
                                place((located[link["to"]]["x"], located[link["to"]]["y"]))]} for link in design["links"]],
        "barrier": {**{key: barrier[key] for key in ("height_m", "inset_m", "post_pitch_m")},
                    "runs_m": [[place(point) for point in run] for run in barrier["runs"]]},
        "lighting": {**generator.LIGHTING, "beacon": {**generator.LIGHTING["beacon"], "center_m": place(name_centre)}},
        "boarding_points": boarding_out,
        "bounds_m": {"min": place((min_x, min_y)), "max": place((max_x, max_y))},
        "note": "Drawn in the vertiport studio; service, edge and lighting placed by the generator's rules. Display only.",
    }
    terminal = generator._terminal(corners, boarding_out, result["platform"]["height_m"], 0.0)
    if terminal:
        result["terminal"] = terminal
    return result


def terminal_storey(design, drawn=None):
    """The passenger floor's storey for `terminal_design.fit`: the one under the deck, or, for a deck on the ground
    (which has no storey under it), the same floor at the deck's own size beside it, laid out by the same rules."""
    drawn = drawn or layout(design)
    if drawn.get("terminal"):
        return drawn["terminal"]
    return vertiport_layout._terminal(drawn["platform"]["corners_m"], drawn["boarding_points"],
                                      vertiport_layout.TERMINAL_STOREY_M + 1.0, 0.0)
