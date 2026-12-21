"""A vertiport's passenger terminal floor, laid out by hand: what stands where, and how people use it.

The vertiport studio draws a deck (`vertiport_design`). This is the floor the passengers of that deck walk through
on their way to and from it: an entrance, self check-in kiosks, ID check, security lanes, food and drink, shops,
restrooms, a lounge, a boarding gate for each stand and an arrivals exit. It is laid out the way a tycoon game is
built -- every facility placed one by one on the floor -- and run by `simulation.terminal_flow` against the
aircraft schedule the deck can work to.

Coordinates are local metres on the floor, x east and y north, the floor's middle at the origin. A facility stands
at (x, y) turned to `heading_deg` (the compass direction its front -- the customer side -- faces). Its footprint,
where the person it serves stands and the way its queue grows are properties of its kind, not stored per item.

The defaults for how passengers behave are the assumptions of the vertiport operation study this tool grew from
(이현준 외, KSAS 2024 추계, Table 2): 100 % mobile booking, 10 % use a self check-in kiosk, terminal arrival
N(30, 15) minutes before boarding, food and drink N(15, 15) minutes, ID check 23.8 s, security 9.8 s, and the flow
terminal arrival - food and drink - ID check - security - lounge - boarding. Everything else is marked as an
assumption where it is defined.

Pure: no I/O.
"""
from __future__ import annotations

import math

SCHEMA_VERSION = 1
MAX_FACILITIES = 400
FLOOR_LIMIT_M = 300.0
WALK_MPS = 1.15                       # the same walking speed the deck's boarding walks use (passenger_boarding.py)

# kind: label, footprint [width (across the front), depth (front to back)] in metres, height, what it does,
# where the person it serves stands and which way its queue grows (in the facility's own frame: x to the right of
# its front, z out of its front), and its defaults.
#   role 'source' / 'sink': where people come in and leave; 'server': a queue and a service; 'dwell': people stay a
#   while (seats or standing room); 'seats': places to sit, counted into the nearest dwell area; 'gate': boarding
#   and the way down from the deck; 'decor': nothing but what it looks like.
KINDS = {
    "entrance": {"label": "출입구", "size": (4.0, 0.6), "height": 3.0, "role": "source", "service": (0.0, 1.2), "queue": (0.0, 1.0)},
    "exit": {"label": "도착 출구", "size": (3.0, 0.6), "height": 3.0, "role": "sink", "service": (0.0, 1.0), "queue": (0.0, 1.0)},
    "kiosk": {"label": "셀프 체크인", "size": (0.6, 0.55), "height": 1.601, "role": "server", "service": (0.0, 0.6), "queue": (0.0, 1.0),
              "area": "checkin", "service_s": (60.0, 20.0), "staffed": False},
    "id_check": {"label": "신분 확인", "size": (1.605, 0.897), "height": 1.153, "role": "server", "service": (-0.428, 0.747), "queue": (0.0, 1.0),
                 "area": "id_check", "service_s": (23.8, 4.8), "staffed": True, "staff": (-0.428, -0.273)},
    "security_lane": {"label": "보안 검색", "size": (1.535, 4.2), "height": 2.2, "role": "server", "service": (0.353, 0.5), "queue": (0.0, 1.0),
                      "area": "security", "service_s": (9.8, 2.0), "staffed": True, "through": (0.353, -2.7), "staff": (-1.002, -0.25)},
    "cafe_counter": {"label": "카페와 식당", "size": (3.2, 0.94), "height": 2.4, "role": "dwell", "service": (1.3, 0.82), "queue": (0.0, 1.0),
                     "area": "fnb", "service_s": (45.0, 15.0), "staffed": True, "standing": 6, "staff": (1.3, -0.48)},
    "table_set": {"label": "테이블", "size": (1.606, 1.404), "height": 0.802, "role": "seats",
                  "seats_m": ((0.0, 0.481, 180.0), (0.52, -0.419, 300.0), (-0.52, -0.419, 60.0))},
    "shop": {"label": "상점", "size": (4.006, 3.003), "height": 2.6, "role": "dwell", "service": (0.75, 0.598), "queue": (0.0, -1.0),
             "area": "shop", "service_s": (30.0, 10.0), "staffed": True, "standing": 10, "staff": (1.72, 0.598)},
    "restroom": {"label": "화장실", "size": (5.014, 4.017), "height": 2.8, "role": "dwell", "service": (0.0, 2.298), "queue": (0.0, 1.0),
                 "area": "restroom", "staffed": False, "standing": 8, "servers": 6},
    "lounge_seats": {"label": "라운지 좌석", "size": (3.155, 0.66), "height": 0.829, "role": "seats",
                     "seats_m": tuple((x, 0.09, 0.0) for x in (-1.24, -0.62, 0.0, 0.62, 1.24))},
    "sofa": {"label": "소파", "size": (2.2, 0.86), "height": 0.812, "role": "seats", "seats_m": tuple((x, 0.1, 0.0) for x in (-0.6, 0.0, 0.6))},
    "gate": {"label": "탑승구", "size": (3.0, 1.09), "height": 2.8, "role": "gate", "service": (-0.3, 0.605), "queue": (0.0, 1.0),
             "area": "lounge", "service_s": (5.0, 1.0), "staffed": True, "staff": (-1.1, -0.215)},
    "info_board": {"label": "운항 안내판", "size": (2.4, 0.4), "height": 2.2, "role": "decor"},
    "queue_post": {"label": "줄 안내봉", "size": (0.35, 0.35), "height": 1.0, "role": "decor"},
    "plant": {"label": "화분", "size": (0.824, 0.722), "height": 1.294, "role": "decor"},
    "bin": {"label": "분리수거함", "size": (0.5, 0.405), "height": 0.9, "role": "decor"},
}
# The facility models (visual_assets/procedural/terminal_furniture, manifest.json) are made to these sizes and anchor
# points: the floor that is simulated is the floor that is drawn (test_vertiport_terminal.py holds them together).
# The parts of the floor a congestion figure is given for, in the order the departure flow meets them.
AREAS = {"checkin": "체크인", "fnb": "식음", "shop": "상점", "restroom": "화장실", "id_check": "신분 확인",
         "security": "보안 검색", "lounge": "라운지", "arrivals": "도착"}
# Where people stay a while and how much floor each is taken to have for the occupancy figure: the footprint of
# what stands there plus the room round it, unless a floor area is given for it.
AROUND_M = 2.0
SCREENING_ORDERS = {"after_amenities": "식음과 상점 뒤에 보안 검색 (연구의 동선)",
                    "before_amenities": "보안 검색 뒤에 식음과 상점 (공항식)"}

DEFAULT_PASSENGERS = {
    "arrive_before_min": [30.0, 15.0],      # study: N(30, 15) min before boarding
    "kiosk_share": 0.10,                    # study
    "fnb_share": 1.0,                       # study's flow sends everyone through food and drink...
    "fnb_min": [15.0, 15.0],                # ...for N(15, 15) min (a draw at or below zero is a pass-by)
    "shop_share": 0.25, "shop_min": [8.0, 5.0],          # assumption
    "restroom_share": 0.20, "restroom_min": [4.0, 2.0],  # assumption
    "arrival_restroom_share": 0.10,         # assumption: arriving passengers on their way out
    "boarding_call_min": 10.0,              # assumption: the gate calls a flight this long before it boards
    "screening": "after_amenities",
    "walk_mps": WALK_MPS,
    "deck_walk_s": 60.0,                    # assumption: from the gate's lift to the stand, on the deck
}
DEFAULT_ECONOMICS = {                       # all assumptions, in won
    "fnb_spend": 9000.0, "shop_buy_share": 0.6, "shop_spend": 18000.0,
    "staff_per_hour": 25000.0, "kiosk_per_hour": 1500.0,
    "satisfied_wait_min": 3.0,              # a queue shorter than this costs no satisfaction
}
DEFAULT_CONGESTION = {
    "weights": [0.1, 0.5, 0.4],             # study, Fig. 2: users, waiting time, occupancy
    "very_congested": 0.7,                  # study
    "space_per_person_m2": 4.7,             # what the study's Tables 3 and 4 imply (21.3 people at 0.82 of 120 m2)
    "bin_s": 60.0,
}


def _number(raw, field, low, high, default=None):
    value = default if raw is None else raw
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{field}: number expected")
    if not low <= value <= high:
        raise ValueError(f"{field}: from {low} to {high}")
    return float(value)


def _whole(raw, field, low, high, default):
    value = default if raw is None else raw
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f"{field}: whole number from {low} to {high}")
    return value


def _pair(raw, field, low, high, default):
    value = default if raw is None else raw
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError(f"{field}: [mean, deviation] expected")
    return [_number(value[0], f"{field}[0]", low, high), _number(value[1], f"{field}[1]", 0.0, high)]


def frame(item):
    """(cos, sin) of a facility's heading: front = (sin h, cos h), its right = (cos h, -sin h)."""
    h = math.radians(item["heading_deg"])
    return math.cos(h), math.sin(h)


def to_floor(item, local):
    """A point in the facility's own frame (x right of its front, z out of its front) on the floor."""
    c, s = frame(item)
    lx, lz = local
    return (item["x"] + lx * c + lz * s, item["y"] - lx * s + lz * c)


def footprint(item):
    """The four corners of a facility on the floor."""
    w, d = KINDS[item["kind"]]["size"]
    return [to_floor(item, (sx * w / 2, sz * d / 2)) for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


def service_point(item):
    return to_floor(item, KINDS[item["kind"]]["service"])


def queue_slot(item, index, spacing=0.75):
    """Where the index-th person waiting for this facility stands (0 is the one being served next)."""
    kind = KINDS[item["kind"]]
    sx, sz = kind["service"]
    qx, qz = kind["queue"]
    return to_floor(item, (sx + qx * spacing * (index + 1), sz + qz * spacing * (index + 1)))


def _inside(point, ring):
    inside = False
    for i in range(len(ring)):
        a, b = ring[i], ring[i - 1]
        if (a[1] > point[1]) != (b[1] > point[1]) and point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]:
            inside = not inside
    return inside


def _overlap(a, b):
    """Whether two convex quads overlap (separating axis), touching not counted."""
    for ring in (a, b):
        for i in range(len(ring)):
            p, q = ring[i], ring[(i + 1) % len(ring)]
            axis = (q[1] - p[1], p[0] - q[0])
            pa = [axis[0] * x + axis[1] * y for x, y in a]
            pb = [axis[0] * x + axis[1] * y for x, y in b]
            if max(pa) <= min(pb) + 1e-6 or max(pb) <= min(pa) + 1e-6:
                return False
    return True


def validate(raw, stands=None):
    """A normalised terminal, or ValueError('field: reason'). `stands` are the deck's stand ids a gate may serve."""
    if not isinstance(raw, dict):
        raise ValueError("terminal: object expected")
    floor = raw.get("floor") or {}
    if not isinstance(floor, dict):
        raise ValueError("floor: object expected")
    width = _number(floor.get("width_m"), "floor.width_m", 12.0, FLOOR_LIMIT_M, 48.0)
    depth = _number(floor.get("depth_m"), "floor.depth_m", 10.0, FLOOR_LIMIT_M, 30.0)
    items = raw.get("facilities", [])
    if not isinstance(items, list) or len(items) > MAX_FACILITIES:
        raise ValueError(f"facilities: list of at most {MAX_FACILITIES} expected")
    seen, facilities = set(), []
    for index, item in enumerate(items):
        field = f"facilities[{index}]"
        if not isinstance(item, dict):
            raise ValueError(f"{field}: object expected")
        kind = item.get("kind")
        if kind not in KINDS:
            raise ValueError(f"{field}.kind: one of {', '.join(KINDS)}")
        identifier = item.get("id")
        if not isinstance(identifier, str) or not 1 <= len(identifier) <= 24 or identifier in seen:
            raise ValueError(f"{field}.id: a unique name of 1-24 characters")
        seen.add(identifier)
        spec = KINDS[kind]
        out = {"id": identifier, "kind": kind,
               "x": round(_number(item.get("x"), f"{field}.x", -width / 2, width / 2), 2),
               "y": round(_number(item.get("y"), f"{field}.y", -depth / 2, depth / 2), 2),
               "heading_deg": round(_number(item.get("heading_deg"), f"{field}.heading_deg", -360, 360, 0.0) % 360, 1)}
        if spec["role"] in ("server", "dwell", "gate") and "service_s" in spec:
            out["service_s"] = _pair(item.get("service_s"), f"{field}.service_s", 0.5, 3600.0, list(spec["service_s"]))
        if spec["role"] in ("server", "dwell", "gate"):
            out["servers"] = _whole(item.get("servers"), f"{field}.servers", 1, 24, spec.get("servers", 1))
        if spec["role"] == "dwell":
            out["standing"] = _whole(item.get("standing"), f"{field}.standing", 0, 400, spec["standing"])
        if kind == "gate":
            stand = item.get("stand")
            if stand is not None and (not isinstance(stand, str) or (stands is not None and stand not in stands)):
                raise ValueError(f"{field}.stand: one of the deck's stands, or none")
            out["stand"] = stand
        facilities.append(out)
    passengers = raw.get("passengers") or {}
    d = DEFAULT_PASSENGERS
    screening = passengers.get("screening", d["screening"])
    if screening not in SCREENING_ORDERS:
        raise ValueError(f"passengers.screening: one of {', '.join(SCREENING_ORDERS)}")
    people = {
        "arrive_before_min": _pair(passengers.get("arrive_before_min"), "passengers.arrive_before_min", 0, 240, d["arrive_before_min"]),
        "kiosk_share": _number(passengers.get("kiosk_share"), "passengers.kiosk_share", 0, 1, d["kiosk_share"]),
        "fnb_share": _number(passengers.get("fnb_share"), "passengers.fnb_share", 0, 1, d["fnb_share"]),
        "fnb_min": _pair(passengers.get("fnb_min"), "passengers.fnb_min", 0, 180, d["fnb_min"]),
        "shop_share": _number(passengers.get("shop_share"), "passengers.shop_share", 0, 1, d["shop_share"]),
        "shop_min": _pair(passengers.get("shop_min"), "passengers.shop_min", 0, 180, d["shop_min"]),
        "restroom_share": _number(passengers.get("restroom_share"), "passengers.restroom_share", 0, 1, d["restroom_share"]),
        "restroom_min": _pair(passengers.get("restroom_min"), "passengers.restroom_min", 0, 60, d["restroom_min"]),
        "arrival_restroom_share": _number(passengers.get("arrival_restroom_share"), "passengers.arrival_restroom_share", 0, 1,
                                          d["arrival_restroom_share"]),
        "boarding_call_min": _number(passengers.get("boarding_call_min"), "passengers.boarding_call_min", 1, 60, d["boarding_call_min"]),
        "screening": screening,
        "walk_mps": _number(passengers.get("walk_mps"), "passengers.walk_mps", 0.5, 2.5, d["walk_mps"]),
        "deck_walk_s": _number(passengers.get("deck_walk_s"), "passengers.deck_walk_s", 0, 900, d["deck_walk_s"]),
    }
    money = raw.get("economics") or {}
    e = DEFAULT_ECONOMICS
    economics = {key: _number(money.get(key), f"economics.{key}", 0, 1e7 if key != "shop_buy_share" else 1, e[key]) for key in e}
    crowd = raw.get("congestion") or {}
    c = DEFAULT_CONGESTION
    weights = crowd.get("weights", c["weights"])
    if not isinstance(weights, (list, tuple)) or len(weights) != 3:
        raise ValueError("congestion.weights: three numbers expected")
    weights = [_number(w, f"congestion.weights[{k}]", 0, 1) for k, w in enumerate(weights)]
    if sum(weights) <= 0:
        raise ValueError("congestion.weights: at least one above zero")
    congestion = {"weights": [round(w / sum(weights), 4) for w in weights],
                  "very_congested": _number(crowd.get("very_congested"), "congestion.very_congested", 0.05, 1, c["very_congested"]),
                  "space_per_person_m2": _number(crowd.get("space_per_person_m2"), "congestion.space_per_person_m2", 0.5, 30,
                                                 c["space_per_person_m2"]),
                  "bin_s": _number(crowd.get("bin_s"), "congestion.bin_s", 10, 900, c["bin_s"])}
    name = raw.get("name", "터미널")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise ValueError("name: 1-80 characters expected")
    return {"schema_version": SCHEMA_VERSION, "name": name.strip(), "floor": {"width_m": width, "depth_m": depth},
            "facilities": facilities, "passengers": people, "economics": economics, "congestion": congestion}


def check(terminal, stands=()):
    """What a designer should look at: [{'level', 'code', 'message', 'ids'}]."""
    found = []
    kinds = {}
    for item in terminal["facilities"]:
        kinds.setdefault(item["kind"], []).append(item)
    for kind in ("entrance", "id_check", "security_lane", "gate"):
        if not kinds.get(kind):
            found.append({"level": "error", "code": "missing", "message": f"{KINDS[kind]['label']}이(가) 없습니다", "ids": []})
    if not kinds.get("exit"):
        found.append({"level": "warning", "code": "missing", "message": "도착 출구가 없어 도착 여객은 출입구로 나갑니다", "ids": []})
    half_w, half_d = terminal["floor"]["width_m"] / 2, terminal["floor"]["depth_m"] / 2
    floor = [(-half_w, -half_d), (half_w, -half_d), (half_w, half_d), (-half_w, half_d)]
    shapes = [(item, footprint(item)) for item in terminal["facilities"]]
    for item, ring in shapes:
        if not all(_inside(p, floor) or abs(abs(p[0]) - half_w) < 1e-6 or abs(abs(p[1]) - half_d) < 1e-6 for p in ring):
            found.append({"level": "error", "code": "outside", "message": f"{item['id']}이(가) 바닥 밖으로 나갑니다", "ids": [item["id"]]})
    for i in range(len(shapes)):
        for j in range(i + 1, len(shapes)):
            a, b = shapes[i], shapes[j]
            if _overlap(a[1], b[1]):
                found.append({"level": "warning", "code": "overlap", "message": f"{a[0]['id']}와(과) {b[0]['id']}이(가) 겹칩니다",
                              "ids": [a[0]["id"], b[0]["id"]]})
    served = {item.get("stand") for item in kinds.get("gate", []) if item.get("stand")}
    missing = [stand for stand in stands if stand not in served]
    if kinds.get("gate") and missing:
        found.append({"level": "warning", "code": "gate", "message": f"탑승구가 정해지지 않은 주기장({', '.join(missing)})은 가장 가까운 탑승구를 씁니다",
                      "ids": []})
    return found


def _place(kind, ident, x, y, heading=0.0, **extra):
    return {"id": ident, "kind": kind, "x": round(x, 2), "y": round(y, 2), "heading_deg": heading, **extra}


def template(stands=("G1", "G2", "G3", "G4"), name="터미널"):
    """A small, complete terminal for a deck with these stands, laid out along the study's flow from the entrance
    (south-west) through check-in, food and drink, ID check and security to the lounge and gates (east), with the
    arrivals walk back to an exit on the south side."""
    stands = list(stands) or ["G1"]
    gates = len(stands)
    width = max(48.0, 26.0 + 6.5 * gates)
    depth = 30.0
    w, d = width / 2, depth / 2
    items = []
    add = items.append
    # landside: the way in and check-in
    add(_place("entrance", "IN1", -w + 6.0, -d + 0.3, 0.0))
    add(_place("info_board", "FIDS1", -w + 13.0, -d + 4.0, 270.0))
    for k in range(3):
        add(_place("kiosk", f"K{k + 1}", -w + 2.0 + 1.3 * k, -d + 6.5, 0.0))
    add(_place("plant", "P1", -w + 1.2, -d + 1.2))
    # food and drink, and a shop, along the north wall of the landside
    add(_place("cafe_counter", "CAFE1", -w + 4.0, d - 1.2, 180.0))
    for k, (dx, dy) in enumerate(((-w + 2.5, d - 5.5), (-w + 5.5, d - 5.5), (-w + 8.5, d - 5.5), (-w + 2.5, d - 8.5),
                                   (-w + 5.5, d - 8.5), (-w + 8.5, d - 8.5))):
        add(_place("table_set", f"T{k + 1}", dx, dy))
    add(_place("shop", "SHOP1", -w + 13.0, d - 2.0, 180.0))
    add(_place("restroom", "WC1", -w + 19.0, d - 2.5, 180.0))
    add(_place("bin", "BIN1", -w + 10.5, d - 4.0))
    # screening: one ID desk and one security lane, as the study's baseline, with a queue lane in front
    middle = -w + 22.0
    add(_place("id_check", "ID1", middle, -d + 6.0, 270.0))
    add(_place("security_lane", "SEC1", middle + 5.0, -d + 6.0, 270.0))
    for k in range(3):
        add(_place("queue_post", f"Q{k + 1}", middle + 2.4 + 1.4 * k, -d + 4.6))
    add(_place("plant", "P2", middle + 2.5, -d + 11.0))
    # airside: the lounge and a gate for each stand along the east and north walls
    lounge_x = middle + 11.0
    rows = max(2, (gates + 1) // 2 + 1)
    for r in range(rows):
        add(_place("lounge_seats", f"LS{2 * r + 1}", lounge_x + 4.0 * (r % 3), -d + 9.0 + 4.0 * (r // 3), 0.0))
        add(_place("lounge_seats", f"LS{2 * r + 2}", lounge_x + 4.0 * (r % 3), -d + 11.0 + 4.0 * (r // 3), 180.0))
    add(_place("sofa", "SOFA1", lounge_x + 1.0, d - 9.0, 90.0))
    add(_place("info_board", "FIDS2", lounge_x + 6.0, d - 9.5, 180.0))
    span = (w - 2.0) - (lounge_x - 2.0)
    for k, stand in enumerate(stands):
        add(_place("gate", f"GATE{k + 1}", lounge_x - 2.0 + span * (k + 0.5) / gates, d - 0.6, 180.0, stand=stand))
    # arrivals: from the gates down the east side to the exit on the south wall
    add(_place("exit", "OUT1", w - 4.0, -d + 0.3, 0.0))
    add(_place("plant", "P3", w - 1.2, -d + 1.2))
    return validate({"name": name, "floor": {"width_m": width, "depth_m": depth}, "facilities": items}, stands)


# ---- the floor under the deck ----------------------------------------------------------------------------------
# `template` lays out a small floor of its own size. A deck already says what its terminal is: the storey under it
# (`vertiport_layout._terminal`) is the deck's outline set in, with a stair core at every stand, and its fit-out
# (`terminal_plan.plan`) puts the entry hall and screening at the way in, a lounge at each core, shops, food and
# toilets along the walls and benches in the concourse. `fit` turns that fit-out into this floor's facilities, so the
# passengers that are simulated walk the floor the 3D draws under the deck, at its size and in its shape.

GATES_PER_LANE = 4                     # as the map's fit-out: one screening lane per four gates, never fewer than two
STAIR_S = 20.0                         # assumption: the stair or lift from the floor up to the deck
UNIT_FACILITY = {"shop": "shop", "mart": "shop", "toilet": "restroom", "cafe": "cafe_counter", "restaurant": "cafe_counter"}


def _heading(vector):
    """The heading whose front is `vector` (front = (sin h, cos h))."""
    return round(math.degrees(math.atan2(vector[0], vector[1])) % 360, 1)


def _unit_vector(vector):
    length = math.hypot(vector[0], vector[1])
    return (vector[0] / length, vector[1] / length) if length > 1e-9 else (0.0, 1.0)


def fit(storey, stands, name="터미널", stand_points=None):
    """The passenger floor of a deck's terminal storey: {'outline_m', 'cores', 'plan'} in the deck's own metres (as
    `vertiport_layout._terminal` gives it), turned into a validated terminal whose floor is the storey's own rectangle.

    `stands` are the deck's stand ids; every one gets a gate at its own core, so a passenger is called to the stair
    under the aircraft they board. `stand_points` ({stand id: (x, y)} on the deck) sets how long the walk from the
    top of that stair to the aircraft is. Anything the fit-out could not place is left out rather than forced onto
    something else."""
    ring = [tuple(point) for point in storey["outline_m"]]
    xs, ys = [p[0] for p in ring], [p[1] for p in ring]
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    width = min(FLOOR_LIMIT_M, max(12.0, round(max(xs) - min(xs), 2)))
    depth = min(FLOOR_LIMIT_M, max(10.0, round(max(ys) - min(ys), 2)))
    half_w, half_d = width / 2, depth / 2
    plan = storey.get("plan") or {}
    items, shapes, used = [], [], set()

    def local(point):
        return (point[0] - cx, point[1] - cy)

    def fits(candidate):
        ring_ = footprint(candidate)
        if not all(abs(x) <= half_w - 0.05 and abs(y) <= half_d - 0.05 for x, y in ring_):
            return False
        return not any(_overlap(ring_, other) for other in shapes)

    def place(kind, prefix, point, facing, tries=((0.0, 0.0),), **extra):
        """Put one facility at `point` (floor metres) facing `facing`, or at the first nudge that is clear."""
        heading = _heading(facing)
        across = (facing[1], -facing[0])
        for along, ahead in tries:
            x = point[0] + across[0] * along + facing[0] * ahead
            y = point[1] + across[1] * along + facing[1] * ahead
            number = 1
            while f"{prefix}{number}" in used:
                number += 1
            candidate = {"id": f"{prefix}{number}", "kind": kind, "x": round(x, 2), "y": round(y, 2), "heading_deg": heading,
                         **extra}
            if fits(candidate):
                used.add(candidate["id"])
                items.append(candidate)
                shapes.append(footprint(candidate))
                return candidate
        return None

    nudges = tuple((a, b) for b in (0.0, 0.8, -0.8, 1.6, 2.4) for a in (0.0, 1.2, -1.2, 2.4, -2.4, 3.6, -3.6))
    # The way in: the hall at the street core, its doors, check-in, ID and the screening lanes across its inner edge.
    hall = plan.get("entry")
    cores = storey.get("cores") or []
    lanes = max(2, math.ceil(len(stands) / GATES_PER_LANE))
    if hall:
        centre, (hall_w, hall_d) = local(hall["center_m"]), hall["size_m"]
        inward = _unit_vector(hall["facing_m"])
        along = (-inward[1], inward[0])

        def at(u, v):
            return (centre[0] + along[0] * u + inward[0] * v, centre[1] + along[1] * u + inward[1] * v)
        outward = (-inward[0], -inward[1])
        door_v = -hall_d / 2 + 6.7
        place("entrance", "IN", at(-2.4, door_v), inward, nudges)
        place("exit", "OUT", at(2.6, door_v), inward, nudges)
        for k in range(3):
            place("kiosk", "K", at(-hall_w / 2 + 1.6 + 1.3 * k, door_v + 3.2), inward, nudges)
        pitch = 3.4
        for k in range(lanes):
            u = (k - (lanes - 1) / 2) * pitch
            place("security_lane", "SEC", at(u, hall_d / 2 - 2.6), outward, nudges)
            place("id_check", "ID", at(u, hall_d / 2 - 8.2), outward, nudges)
        place("plant", "P", at(-hall_w / 2 + 1.0, -hall_d / 2 + 1.0), inward, nudges)
        place("plant", "P", at(hall_w / 2 - 1.0, -hall_d / 2 + 1.0), inward, nudges)
    board = plan.get("board")
    if board:
        place("info_board", "FIDS", local(board["center_m"]), _unit_vector(board["facing_m"]), nudges)
    # Each stand's gate at its own core, between the stair and the lounge seats that face it.
    lounges = {lounge["core"]: lounge for lounge in plan.get("lounges", [])}
    middle = (0.0, 0.0)
    walks = []
    for core in cores:
        stand = core.get("gate")
        if stand not in stands:
            continue
        here = local(core["center_m"])
        lounge = lounges.get(core["id"])
        toward = _unit_vector((local(lounge["center_m"])[0] - here[0], local(lounge["center_m"])[1] - here[1])) if lounge \
            else _unit_vector((middle[0] - here[0], middle[1] - here[1]))
        reach = math.hypot(*core["size_m"]) / 2 + 0.75
        gate = None
        for turn in (0, 30, -30, 60, -60, 90, -90, 180):
            angle = math.radians(turn)
            facing = (toward[0] * math.cos(angle) - toward[1] * math.sin(angle), toward[0] * math.sin(angle) + toward[1] * math.cos(angle))
            gate = place("gate", "GATE", (here[0] + facing[0] * reach, here[1] + facing[1] * reach), facing,
                         ((0.0, 0.0), (0.0, 0.6), (0.0, 1.2)), stand=stand)
            if gate:
                break
        if lounge:
            for row in lounge["rows"]:
                seats = row["seats_m"]
                point = local((sum(p[0] for p in seats) / len(seats), sum(p[1] for p in seats) / len(seats)))
                place("lounge_seats", "LS", point, _unit_vector(row["facing_m"]), nudges[:6])
        if stand_points and stand in stand_points and core.get("deck_exit_m"):
            walks.append(math.dist(stand_points[stand], core["deck_exit_m"]))
    # Shops, food and drink and the toilets where the fit-out set them against the walls.
    for unit in plan.get("units", []):
        kind = UNIT_FACILITY.get(unit["kind"])
        if not kind:
            continue
        centre, facing = local(unit["center_m"]), _unit_vector(unit["facing_m"])
        front, deep = unit["size_m"]
        if kind == "cafe_counter":
            back = deep / 2 - 1.1
            place(kind, "CAFE", (centre[0] - facing[0] * back, centre[1] - facing[1] * back), facing, nudges)
            tables = 4 if unit["kind"] == "restaurant" else 2
            across = (facing[1], -facing[0])
            for k in range(tables):
                u = (k % 2 - 0.5) * 3.2
                v = 0.6 + (k // 2) * 2.4
                point = (centre[0] + across[0] * u + facing[0] * v, centre[1] + across[1] * u + facing[1] * v)
                place("table_set", "T", point, facing, nudges[:6])
        else:
            prefix = {"shop": "SHOP", "restroom": "WC"}[kind]
            place(kind, prefix, centre, facing, nudges)
    for rest in plan.get("rest", []):
        for row in rest["rows"]:
            seats = row["seats_m"]
            point = local((sum(p[0] for p in seats) / len(seats), sum(p[1] for p in seats) / len(seats)))
            place("lounge_seats", "RS", point, _unit_vector(row["facing_m"]), nudges[:3])
    # A floor whose fit-out left something out still gets what a terminal cannot run without, in its middle.
    kinds = {item["kind"] for item in items}
    for kind, prefix in (("entrance", "IN"), ("id_check", "ID"), ("security_lane", "SEC")):
        if kind not in kinds:
            place(kind, prefix, (0.0, -half_d / 2), (0.0, -1.0) if kind != "entrance" else (0.0, 1.0),
                  tuple((a, b) for b in (0.0, 3.0, -3.0, 6.0) for a in (0.0, 3.0, -3.0, 6.0, -6.0, 9.0, -9.0)))
    served = {item.get("stand") for item in items if item["kind"] == "gate"}
    for stand in stands:
        if stand not in served:
            place("gate", "GATE", (0.0, half_d / 2), (0.0, -1.0),
                  tuple((a, b) for b in (0.6, 2.4, 4.2, 6.0) for a in (0.0, 3.4, -3.4, 6.8, -6.8, 10.2, -10.2, 13.6, -13.6)),
                  stand=stand)
    passengers = {}
    if walks:
        passengers["deck_walk_s"] = round(min(900.0, STAIR_S + sum(walks) / len(walks) / WALK_MPS), 1)
    return validate({"name": name, "floor": {"width_m": width, "depth_m": depth}, "facilities": items,
                     "passengers": passengers}, list(stands))


def describe():
    return {"schema_version": SCHEMA_VERSION,
            "kinds": [{"id": key, "label": spec["label"], "role": spec["role"], "size_m": list(spec["size"]),
                       "height_m": spec["height"], **({"service_s": list(spec["service_s"])} if "service_s" in spec else {}),
                       **({"seats": len(spec["seats_m"]), "seats_m": [list(s) for s in spec["seats_m"]]} if "seats_m" in spec else {}),
                       **({"staff_m": list(spec["staff"])} if "staff" in spec else {}),
                       **({"area": spec["area"]} if "area" in spec else {})} for key, spec in KINDS.items()],
            "areas": [{"id": key, "label": label} for key, label in AREAS.items()],
            "screening": [{"id": key, "label": label} for key, label in SCREENING_ORDERS.items()],
            "passengers": DEFAULT_PASSENGERS, "economics": DEFAULT_ECONOMICS, "congestion": DEFAULT_CONGESTION,
            "walk_mps": WALK_MPS}
