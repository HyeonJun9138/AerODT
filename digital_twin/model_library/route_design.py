"""A route network drawn in the route studio: vertiports, waypoints and links.

Nodes and links keep the stored route-network shape (`route_network`): a node is
a named waypoint with an altitude, a link is C (leaves a FATO), F (cruise
corridor, flown both ways) or G (arrives at a FATO), and a FATO end is written
`fato:<vertiport>:<fato>`. A study adds the vertiports themselves, reduced to
what a network needs: a position, how many stands and FATOs, and the bearings
arrivals come from and departures leave on. So a network made here can be
handed to the existing planner, and the stored network can be opened here.

Pure: no I/O. Distances are great-circle metres.
"""
from __future__ import annotations

import heapq
import math

from digital_twin.model_library import route_network, vertiport_layout

SCHEMA_VERSION = 1
MAX_VERTIPORTS = 60
MAX_NODES = 800
MAX_LINKS = 2000
MAX_STANDS = 40
MAX_FATOS = vertiport_layout.MAX_FATOS
SEGMENTS = ("C", "F", "G")
FIX_ROLES = ("exit", "entry")
DEFAULT_ALTITUDE_M = 304.8
DEFAULT_WIDTH_M = 300.0
EARTH_RADIUS_M = 6371008.8


def distance_m(a, b):
    """Great-circle metres between two {'latitude', 'longitude'} points."""
    lat1, lat2 = math.radians(a["latitude"]), math.radians(b["latitude"])
    dlat, dlon = lat2 - lat1, math.radians(b["longitude"] - a["longitude"])
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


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


def _text(raw, field, limit, default=None):
    if raw is None and default is not None:
        return default
    if not isinstance(raw, str) or not 1 <= len(raw.strip()) <= limit:
        raise ValueError(f"{field}: 1-{limit} characters expected")
    return raw.strip()


def _identifier(raw, field, seen):
    if not isinstance(raw, str) or not 1 <= len(raw) <= 40 or ":" in raw or raw != raw.strip():
        raise ValueError(f"{field}: 1-40 characters without ':' expected")
    if raw in seen:
        raise ValueError(f"{field}: '{raw}' is used twice")
    seen.add(raw)
    return raw


def _items(raw, field, limit):
    if raw is None:
        raw = []
    if not isinstance(raw, list) or not all(isinstance(item, dict) for item in raw):
        raise ValueError(f"{field}: list of objects expected")
    if len(raw) > limit:
        raise ValueError(f"{field}: at most {limit} items")
    return raw


def _source(item):
    source = item.get("source")
    if source is None:
        return {}
    if not isinstance(source, dict):
        raise ValueError("source: catalog reference expected")
    return {"source": {"catalog": _text(source.get("catalog"), "source.catalog", 180),
                       "id": _text(source.get("id"), "source.id", 40)}}


def deck_outline(layout):
    """The north-up, metre-based geometry needed to draw a saved or compiled deck."""
    def points(seq, limit):
        if not isinstance(seq, list) or not 1 <= len(seq) <= limit:
            raise ValueError("deck: invalid point list")
        def point(p):
            if not isinstance(p, (tuple, list)) or len(p) != 2:
                raise ValueError("deck: east and north expected")
            return [_number(n, "deck.coordinate", -10000, 10000) for n in p]
        return [point(p) for p in seq]

    if not isinstance(layout, dict) or not isinstance(layout.get("platform"), dict):
        raise ValueError("deck: platform expected")
    platform = layout["platform"]
    outline = points(platform.get("outline_m") or platform.get("corners_m"), 512)
    if len(outline) < 3:
        raise ValueError("deck: invalid outline")
    deck = {"platform": {"corners_m": outline}}
    for key, limit in (("fatos", MAX_FATOS), ("gates", MAX_STANDS)):
        deck[key] = [{"id": _text(pad.get("id"), "deck.pad.id", 40),
                      "center_m": points([pad.get("center_m")], 1)[0],
                      "radius_m": _number(pad.get("radius_m"), "deck.pad.radius_m", .01, 1000)}
                     for pad in _items(layout.get(key), "deck." + key, limit)]
    nodes, node_ids = {}, set()
    for n in _items(layout.get("nodes"), "deck.nodes", 1000):
        ident = _identifier(n.get("id"), "deck.node.id", node_ids)
        if n.get("kind") not in ("gate", "fato", "junction"):
            raise ValueError("deck.node.kind: gate, fato or junction expected")
        nodes[ident] = {"id": ident, "kind": n["kind"], "position_m": points([n.get("position_m")], 1)[0]}
    for key, kind in (("fatos","fato"), ("gates","gate")):
        for pad in deck[key]:
            nodes.setdefault(pad["id"], {"id": pad["id"], "kind": kind, "position_m": pad["center_m"]})
    # Old previews kept only the polylines. Rejoin their endpoints at the
    # compiler's millimetre precision; crossings midway along a line stay apart.
    def coordinate(p):
        return tuple(round(n, 3) for n in p)
    at = {}
    for n in nodes.values():
        at.setdefault(coordinate(n["position_m"]), set()).add(n["id"])
    raw_edges = _items(layout.get("edges"), "deck.edges", 500)
    reserved = {r[k] for r in raw_edges for k in ("from","to") if isinstance(r.get(k), str)} | set(nodes)
    sequence = 0
    def endpoint(ident, point):
        nonlocal sequence
        coord = coordinate(point)
        if ident is None:
            choices = at.get(coord, set())
            if len(choices) > 1:
                raise ValueError("deck.edge: ambiguous endpoint without a node ID")
            if choices:
                return next(iter(choices))
            while True:
                sequence += 1
                ident = f"J{sequence}"
                if ident not in reserved:
                    break
        ident = _text(ident, "deck.edge.endpoint", 40)
        if ident not in nodes:
            nodes[ident] = {"id":ident,"kind":"junction","position_m":point}
            reserved.add(ident)
            at.setdefault(coord,set()).add(ident)
        return ident
    deck["edges"] = []
    edge_ids = {e["id"] for e in raw_edges if isinstance(e.get("id"), str)}
    seen = set()
    for index, edge in enumerate(raw_edges, 1):
        line = points(edge.get("points_m"), 256)
        direction = edge.get("direction", "both")
        if len(line) < 2 or direction not in ("both","forward"):
            raise ValueError("deck.edge: a polyline and a valid direction expected")
        ident = edge.get("id")
        if ident is None:
            while f"E{index}" in edge_ids or f"E{index}" in seen:
                index += 1
            ident = f"E{index}"
        ident = _identifier(ident, "deck.edge.id", seen)
        start, end = endpoint(edge.get("from"), line[0]), endpoint(edge.get("to"), line[-1])
        length = sum(math.dist(a,b) for a,b in zip(line,line[1:]))
        deck["edges"].append({"id":ident, "from":start, "to":end, "direction":direction, "points_m":line,
                              "length_m":_number(edge.get("length_m"), "deck.edge.length_m", 0, 100000, length),
                              "width_m":_number(edge.get("width_m"), "deck.edge.width_m", .01, 1000)})
    deck["nodes"] = list(nodes.values())
    return deck


def _map_definition(port):
    original = port.get("definition", {})
    original_fatos = {f["id"]: f for f in original.get("fatos", [])}
    return vertiport_layout.validate_definition({
        **original, "id": port["id"], "name": port["name"], "latitude": port["latitude"],
        "longitude": port["longitude"], "heading_deg": original.get("heading_deg", port["departure_deg"]),
        "gates": min(port["stands"], vertiport_layout.MAX_GATES), "pattern": port["pattern"],
        "fatos": [{**original_fatos.get(f["id"], {}), **f} for f in port["fatos"]]})


def facility_deck(port):
    if port.get("deck"):
        return port["deck"]
    if port["stands"] > vertiport_layout.MAX_GATES:
        raise ValueError(f"stands: 자동 배치는 주기장 {vertiport_layout.MAX_GATES}개까지 지원합니다")
    return deck_outline(vertiport_layout.generate_layout(_map_definition(port)))


def validate(raw):
    """A normalised network, or ValueError('field: reason')."""
    if not isinstance(raw, dict):
        raise ValueError("network: object expected")
    vertiports, vertiport_ids, roles = [], set(), {}
    for index, item in enumerate(_items(raw.get("vertiports"), "vertiports", MAX_VERTIPORTS)):
        field = f"vertiports[{index}]"
        identifier = _identifier(item.get("id"), f"{field}.id", vertiport_ids)
        stands = item.get("stands", 4)
        if isinstance(stands, bool) or not isinstance(stands, int) or not 1 <= stands <= MAX_STANDS:
            raise ValueError(f"{field}.stands: whole number from 1 to {MAX_STANDS}")
        pattern = item.get("pattern", "row")
        if pattern not in vertiport_layout.PATTERNS:
            raise ValueError(f"{field}.pattern: one of {', '.join(vertiport_layout.PATTERNS)}")
        fatos_raw = item.get("fatos") or [{"id": "F1", "role": "both"}]
        if not isinstance(fatos_raw, list) or not 1 <= len(fatos_raw) <= MAX_FATOS:
            raise ValueError(f"{field}.fatos: 1 to {MAX_FATOS} expected")
        fatos, fato_ids = [], set()
        for f_index, fato in enumerate(fatos_raw):
            f_field = f"{field}.fatos[{f_index}]"
            if not isinstance(fato, dict):
                raise ValueError(f"{f_field}: object expected")
            role = fato.get("role", "both")
            if role not in vertiport_layout.FATO_ROLES:
                raise ValueError(f"{f_field}.role: one of {', '.join(vertiport_layout.FATO_ROLES)}")
            fato_id = _identifier(fato.get("id", f"F{f_index + 1}"), f"{f_field}.id", fato_ids)
            fatos.append({"id": fato_id, "role": role})
            roles[route_network.fato_id(identifier, fato_id)] = role
        port = {
            "id": identifier, "name": _text(item.get("name"), f"{field}.name", 80, identifier),
            "latitude": round(_number(item.get("latitude"), f"{field}.latitude", -90, 90), 7),
            "longitude": round(_number(item.get("longitude"), f"{field}.longitude", -180, 180), 7),
            "stands": stands, "pattern": pattern, "fatos": fatos,
            "approach_deg": round(_number(item.get("approach_deg"), f"{field}.approach_deg", -360, 360, 180.0) % 360, 1),
            "departure_deg": round(_number(item.get("departure_deg"), f"{field}.departure_deg", -360, 360, 0.0) % 360, 1),
        }
        port.update(_source(item))
        if "definition" in item:
            if not isinstance(item["definition"], dict):
                raise ValueError("definition: 시설 정의가 필요합니다")
            port["definition"] = vertiport_layout.validate_definition(item["definition"])
        if "deck" in item:
            port["deck"] = deck_outline(item["deck"])
            port["deck_kind"] = item.get("deck_kind") if item.get("deck_kind") in ("saved","generated") else "generated"
        vertiports.append(port)
    nodes, node_ids = [], set()
    for index, item in enumerate(_items(raw.get("nodes"), "nodes", MAX_NODES)):
        field = f"nodes[{index}]"
        reference = item.get("altitude_reference", "agl")
        if reference not in ("agl", "msl"):
            raise ValueError(f"{field}.altitude_reference: agl or msl")
        identifier = _identifier(item.get("id"), f"{field}.id", node_ids)
        node = {"id": identifier, "name": _text(item.get("name"), f"{field}.name", 80, identifier),
                "latitude": round(_number(item.get("latitude"), f"{field}.latitude", -90, 90), 7),
                "longitude": round(_number(item.get("longitude"), f"{field}.longitude", -180, 180), 7),
                "altitude_m": _number(item.get("altitude_m"), f"{field}.altitude_m", 0, 10000, DEFAULT_ALTITUDE_M),
                "altitude_reference": reference}
        fix = item.get("fix")
        if fix is not None:
            # An arrival or departure point the studio keeps on its vertiport's bearing.
            if not isinstance(fix, dict) or fix.get("vertiport") not in vertiport_ids or fix.get("role") not in FIX_ROLES:
                raise ValueError(f"{field}.fix: a vertiport of this network and exit or entry expected")
            node["fix"] = {"vertiport": fix["vertiport"], "role": fix["role"]}
        nodes.append({**node, **_source(item)})
    links, link_ids, pairs = [], set(), set()
    for index, item in enumerate(_items(raw.get("links"), "links", MAX_LINKS)):
        field = f"links[{index}]"
        start, end = item.get("from"), item.get("to")
        for name, value in (("from", start), ("to", end)):
            if value not in node_ids and value not in roles:
                raise ValueError(f"{field}.{name}: a waypoint or FATO of this network expected")
        if start == end:
            raise ValueError(f"{field}: a link joins two different points")
        from_fato, to_fato = start in roles, end in roles
        if from_fato and to_fato:
            raise ValueError(f"{field}: a link cannot join two FATOs")
        segment = "C" if from_fato else "G" if to_fato else item.get("segment", "F")
        segment = route_network.MERGED_SEGMENTS.get(segment, segment)
        if segment not in SEGMENTS:
            raise ValueError(f"{field}.segment: one of {', '.join(SEGMENTS)}")
        if from_fato and roles[start] == "landing":
            raise ValueError(f"{field}.from: {start} is a landing FATO")
        if to_fato and roles[end] == "takeoff":
            raise ValueError(f"{field}.to: {end} is a takeoff FATO")
        key = (start, end) if from_fato or to_fato else tuple(sorted((start, end)))
        if key in pairs:
            raise ValueError(f"{field}: {start} and {end} are already linked")
        pairs.add(key)
        width = _number(item.get("width_m"), f"{field}.width_m", 20, 5000, DEFAULT_WIDTH_M) if segment == "F" else None
        links.append({"id": _identifier(item.get("id"), f"{field}.id", link_ids), "name": str(item.get("name") or "")[:80],
                      "from": start, "to": end, "segment": segment, "width_m": width, **_source(item)})
    network = {"schema_version": SCHEMA_VERSION, "name": _text(raw.get("name"), "name", 80, "새 항로망"),
               "vertiports": vertiports, "nodes": nodes, "links": links}
    for key in ("id", "created_at", "updated_at"):
        if isinstance(raw.get(key), str):
            network[key] = raw[key]
    return network


def endpoints(network):
    """Waypoint and pad positions. Legacy schematic ports use their centre."""
    records = [{**v, "layout": v["deck"]} for v in network["vertiports"] if "deck" in v]
    actual = {p["id"]: p for p in route_network.fato_endpoints(records)}
    found = {node["id"]: {"id": node["id"], "kind": "node", "latitude": node["latitude"], "longitude": node["longitude"]}
             for node in network["nodes"]}
    for vertiport in network["vertiports"]:
        for fato in vertiport["fatos"]:
            identifier = route_network.fato_id(vertiport["id"], fato["id"])
            point = actual.get(identifier, vertiport)
            found[identifier] = {"id": identifier, "kind": "fato", "vertiport": vertiport["id"], "fato": fato["id"],
                                 "role": fato["role"], "latitude": point["latitude"], "longitude": point["longitude"]}
    return found


def graph(network, located=None):
    """{end id: [(next id, link id, length_m, segment)]}: C and G one way, F both ways."""
    located = located or endpoints(network)
    out = {identifier: [] for identifier in located}
    for link in network["links"]:
        length = distance_m(located[link["from"]], located[link["to"]])
        out[link["from"]].append((link["to"], link["id"], length, link["segment"]))
        if link["segment"] == "F":
            out[link["to"]].append((link["from"], link["id"], length, link["segment"]))
    return out


def paths_from(network, origin, speeds=None, located=None, network_graph=None, *, all_arrival_fatos=False):
    """The quickest way from each takeoff FATO of `origin` to every other vertiport.

    Returns {destination vertiport id: [path, ...]}, one path a takeoff FATO that
    reaches it, quickest first. A path is {'nodes', 'legs': [(link id, from, to,
    length_m, segment)], 'distance_m', 'time_s'}. `speeds` is metres a second by
    segment; without it the shortest distance is taken.
    """
    located = located or endpoints(network)
    network_graph = network_graph or graph(network, located)
    speeds = speeds or {"C": 1.0, "F": 1.0, "G": 1.0}
    vertiport = next((item for item in network["vertiports"] if item["id"] == origin), None)
    if vertiport is None:
        return {}
    found = {}
    for fato in vertiport["fatos"]:
        if fato["role"] == "landing":
            continue
        start = route_network.fato_id(origin, fato["id"])
        best, previous, queue = {start: 0.0}, {}, [(0.0, start)]
        while queue:
            cost, here = heapq.heappop(queue)
            if cost > best.get(here, math.inf):
                continue
            if here != start and located[here]["kind"] == "fato":
                continue   # a FATO is an end, never a way through
            for neighbour, link_id, length, segment in network_graph[here]:
                candidate = cost + length / speeds[segment]
                if candidate < best.get(neighbour, math.inf) - 1e-9:
                    best[neighbour] = candidate
                    previous[neighbour] = (here, link_id, length, segment)
                    heapq.heappush(queue, (candidate, neighbour))
        ends = {}
        for identifier, cost in best.items():
            end = located[identifier]
            if end["kind"] == "fato" and end["vertiport"] != origin and identifier in previous:
                key = identifier if all_arrival_fatos else end["vertiport"]
                if cost < ends.get(key, (math.inf, None))[0]:
                    ends[key] = (cost, identifier)
        for cost, goal in ends.values():
            destination = located[goal]["vertiport"]
            legs, here = [], goal
            while here != start:
                before, link_id, length, segment = previous[here]
                legs.append((link_id, before, here, length, segment))
                here = before
            legs.reverse()
            found.setdefault(destination, []).append({
                "nodes": [start] + [leg[2] for leg in legs], "legs": legs,
                "distance_m": sum(leg[3] for leg in legs), "time_s": cost})
    for options in found.values():
        options.sort(key=lambda path: path["time_s"])
    return found


def check(network):
    """What to look at before running traffic: [{'level', 'code', 'message', 'ids'}]."""
    found = []

    def add(level, code, message, *ids):
        found.append({"level": level, "code": code, "message": message, "ids": list(ids)})

    vertiports = network["vertiports"]
    if len(vertiports) < 2:
        add("error", "too_few_vertiports", "버티포트가 둘 이상 있어야 합니다")
        return found
    located = endpoints(network)
    network_graph = graph(network, located)
    leaving = {link["from"] for link in network["links"] if link["segment"] == "C"}
    arriving = {link["to"] for link in network["links"] if link["segment"] == "G"}
    for vertiport in vertiports:
        ids = [route_network.fato_id(vertiport["id"], fato["id"]) for fato in vertiport["fatos"]]
        if not any(fato["role"] != "landing" for fato in vertiport["fatos"]):
            add("warning", "no_takeoff_fato", f"{vertiport['name']}에 이륙할 수 있는 FATO가 없습니다", vertiport["id"])
        elif not leaving & set(ids):
            add("warning", "no_departure_link", f"{vertiport['name']}에서 나가는 출항 경로가 없습니다", vertiport["id"])
        if not any(fato["role"] != "takeoff" for fato in vertiport["fatos"]):
            add("warning", "no_landing_fato", f"{vertiport['name']}에 착륙할 수 있는 FATO가 없습니다", vertiport["id"])
        elif not arriving & set(ids):
            add("warning", "no_arrival_link", f"{vertiport['name']}으로 들어오는 입항 경로가 없습니다", vertiport["id"])
    used = {link["from"] for link in network["links"]} | {link["to"] for link in network["links"]}
    for node in network["nodes"]:
        if node["id"] not in used:
            add("warning", "loose_waypoint", f"{node['name']}이(가) 어느 항로에도 이어져 있지 않습니다", node["id"])
    reachable, missing = 0, []
    for origin in vertiports:
        reached = paths_from(network, origin["id"], located=located, network_graph=network_graph)
        for destination in vertiports:
            if destination["id"] == origin["id"]:
                continue
            if destination["id"] in reached:
                reachable += 1
            else:
                missing.append((origin, destination))
    for origin, destination in missing[:12]:
        add("warning", "no_route", f"{origin['name']} → {destination['name']} 항로가 없습니다", origin["id"], destination["id"])
    if len(missing) > 12:
        add("warning", "no_route_more", f"그 밖에 이어지지 않은 구간 {len(missing) - 12}개")
    if not reachable:
        add("error", "nothing_connected", "항로로 이어진 버티포트 쌍이 하나도 없습니다")
    return found


def _bearing(a, b):
    lat1, lat2 = math.radians(a["latitude"]), math.radians(b["latitude"])
    dlon = math.radians(b["longitude"] - a["longitude"])
    y = math.sin(dlon) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return math.degrees(math.atan2(y, x)) % 360


def from_existing(vertiports, routes, name="기존 항로망"):
    """The stored map vertiports and route network as a study network."""
    nodes = {node["id"]: node for node in routes.get("nodes", [])}
    wanted = []
    for record in vertiports:
        position = {"latitude": record["latitude"], "longitude": record["longitude"]}
        own = {route_network.fato_id(record["id"], fato["id"]) for fato in record.get("fatos", [])}
        out = [nodes[link["to"]] for link in routes.get("links", []) if link["from"] in own and link["to"] in nodes]
        into = [nodes[link["from"]] for link in routes.get("links", []) if link["to"] in own and link["from"] in nodes]
        heading = float(record.get("heading_deg", 0.0))
        wanted.append({
            "id": record["id"], "name": record.get("name", record["id"]), "latitude": record["latitude"],
            "longitude": record["longitude"], "stands": max(1, min(MAX_STANDS, int(record.get("gates", 4)))),
            "pattern": record.get("pattern", "row") if record.get("pattern") in vertiport_layout.PATTERNS else "row",
            "fatos": [{"id": fato["id"], "role": fato.get("role", "both")} for fato in record.get("fatos", [])]
            or [{"id": "F1", "role": "both"}],
            "departure_deg": _bearing(position, out[0]) if out else heading,
            "approach_deg": _bearing(position, into[0]) if into else (heading + 180) % 360})
    fato_ids = {route_network.fato_id(v["id"], f["id"]) for v in wanted for f in v["fatos"]}
    links = [{"id": link["id"], "name": link.get("name", ""), "from": link["from"], "to": link["to"],
              "segment": link.get("segment", "F"), "width_m": link.get("width_m")}
             for link in routes.get("links", [])
             if not link.get("problem") and all(end in nodes or end in fato_ids for end in (link["from"], link["to"]))]
    kept = [{key: node[key] for key in ("id", "name", "latitude", "longitude", "altitude_m", "altitude_reference") if key in node}
            for node in nodes.values()]
    return validate({"name": name, "vertiports": wanted, "nodes": kept, "links": links})


def catalog_subset(network, selected):
    """Keep complete independent regional components, otherwise paths among selected terminals."""
    ports = [p for p in network["vertiports"] if p["id"] in selected]
    if len(ports) == len(network["vertiports"]):
        return network
    located = endpoints(network)
    directed = graph(network, located)
    adjacent = {key: set() for key in located}
    for link in network["links"]:
        a, b = link["from"], link["to"]
        adjacent[a].add(b)
        adjacent[b].add(a)
    complete, unseen = set(), set(located)
    while unseen:
        stack = [unseen.pop()]
        component = set(stack)
        while stack:
            more = adjacent[stack.pop()] & unseen
            unseen.difference_update(more)
            component.update(more)
            stack.extend(more)
        owners = {located[key]["vertiport"] for key in component if located[key]["kind"] == "fato"}
        if owners and owners <= selected:
            complete.update(component)
    wanted = {l["id"] for l in network["links"] if l["from"] in complete or
              any(located[end].get("vertiport") in selected for end in (l["from"], l["to"]))}
    for port in ports:
        options = paths_from(network, port["id"], located=located, network_graph=directed, all_arrival_fatos=True)
        for target in selected & options.keys():
            wanted.update(leg[0] for path in options[target] for leg in path["legs"])
    links = [link for link in network["links"] if link["id"] in wanted]
    ends = {end for link in links for end in (link["from"], link["to"])}
    return {**network, "vertiports": ports, "nodes": [n for n in network["nodes"] if n["id"] in ends], "links": links}


def import_catalog(current, source, records, routes, selected, name, saved_layout=False):
    """Append copies using source-qualified IDs. Existing edits win over re-imports."""
    network = from_existing(records, routes, name)
    by_id = {r["id"]: r for r in records}
    if not isinstance(selected, list) or not selected or any(not isinstance(i, str) or i not in by_id for i in selected):
        raise ValueError("ids: 이 자료에 있는 시설을 한 곳 이상 선택하세요")
    target = validate(current) if current is not None else validate({"name": name})
    for port in network["vertiports"]:
        record = by_id[port["id"]]
        port["definition"] = vertiport_layout.validate_definition(record)
        layout = record.get("layout") or vertiport_layout.generate_layout(port["definition"])
        port["deck"] = deck_outline(layout)
        port["deck_kind"] = "saved" if saved_layout and record.get("layout") else "generated"
    previous = {p["source"]["id"] for p in target["vertiports"] if p.get("source", {}).get("catalog") == source}
    subset = catalog_subset(network, previous.intersection(by_id) | set(selected))
    used = {obj["id"] for group in ("vertiports", "nodes", "links") for obj in target[group]}
    rename = {}
    def end(key):
        if key.startswith("fato:"):
            _, port, fato = key.split(":")
            return route_network.fato_id(rename["vertiports", port], fato)
        return rename["nodes", key]
    for group, prefix in (("vertiports", "VP"), ("nodes", "WP"), ("links", "RL")):
        old = {obj["source"]["id"]: obj for obj in target[group] if obj.get("source", {}).get("catalog") == source}
        seq = 0
        for item in subset[group]:
            key = item["id"]
            if key in old:
                rename[group, key] = old[key]["id"]
                continue
            identifier = key
            while identifier in used:
                seq += 1
                identifier = f"{prefix}{seq:04d}"
            used.add(identifier)
            rename[group, key] = identifier
            copy = {**item, "id": identifier, "source": {"catalog": source, "id": key}}
            if group == "links":
                copy.update({"from": end(item["from"]), "to": end(item["to"])})
            target[group].append(copy)
    return validate(target)


def to_existing(network):
    """The network in the stored shapes: vertiport definitions and a routes document."""
    definitions = [_map_definition(port) for port in network["vertiports"]]
    nodes = [{key: value for key, value in node.items() if key not in ("fix", "source")} for node in network["nodes"]]
    return {"vertiports": definitions,
            "routes": {"schema_version": 1, "nodes": nodes, "links": [{k:v for k,v in link.items() if k != "source"} for link in network["links"]]}}


def describe():
    return {"schema_version": SCHEMA_VERSION, "segments": list(SEGMENTS), "fato_roles": list(vertiport_layout.FATO_ROLES),
            "patterns": vertiport_layout.describe_options()["patterns"],
            "defaults": {"altitude_m": DEFAULT_ALTITUDE_M, "width_m": DEFAULT_WIDTH_M},
            "limits": {"vertiports": MAX_VERTIPORTS, "nodes": MAX_NODES, "links": MAX_LINKS, "stands": MAX_STANDS,
                       "fatos": MAX_FATOS}}
