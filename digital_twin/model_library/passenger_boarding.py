"""Deterministic boarding schedule on the selected stand, not crowd physics."""
import heapq
import math
import json
from pathlib import Path
from functools import lru_cache

@lru_cache(maxsize=32)
def cabin_profile(asset_id):
    if not asset_id or not all(c.isalnum() or c == "_" for c in asset_id):
        return {}
    path = Path(__file__).parent / "visual_assets/aircraft/civilian" / asset_id / "asset.json"
    if not path.is_file(): return {}
    return json.loads(path.read_text(encoding="utf-8")).get("cockpit", {})


def door_spec(asset_id):
    profile = cabin_profile(asset_id)
    return profile.get("ground_door") or ({"walk_visible": False} if profile else {})

def onboard(schedule, elapsed, alighting=False):
    if not schedule: return 0
    releases=schedule.get("release_s", [])
    # Each seat changes hands when its own approach ends or its passenger departs.
    if alighting: return sum(elapsed < t for t in releases)
    routes = schedule.get("passenger_routes")
    return sum(elapsed >= t + (routes[i] if routes else schedule)["walk_s"] + schedule["enter_s"]
               for i, t in enumerate(releases))


WALK_MPS = 1.15
SPACING_S = 2.0
ENTER_S = 1.2


def rotate(point, degrees):
    a = math.radians(degrees)
    x, y = point
    return (x * math.cos(a) + y * math.sin(a), -x * math.sin(a) + y * math.cos(a))


def _outside_open_box(a, b, box):
    """Both ends on or beyond one side means the segment misses the interior."""
    return ((a[0] <= box[0] and b[0] <= box[0]) or (a[0] >= box[2] and b[0] >= box[2])
            or (a[1] <= box[1] and b[1] <= box[1]) or (a[1] >= box[3] and b[1] >= box[3]))


def crosses(a, b, box):
    """Open rectangle intersection; paths along inflated boundaries are allowed."""
    if _outside_open_box(a, b, box):
        return False
    low, high = 0.0, 1.0
    for k in (0, 1):
        d = b[k] - a[k]
        lo, hi = box[k] + 1e-6, box[k + 2] - 1e-6
        if abs(d) < 1e-10:
            if not lo < a[k] < hi:
                return False
        else:
            t, u = sorted(((lo - a[k]) / d, (hi - a[k]) / d))
            low, high = max(low, t), min(high, u)
            if low >= high:
                return False
    return low < high


# The part of the walking graph that belongs to the deck rather than to one
# walk: which obstacle corners can see each other. A deck with sixteen
# shelters and cabinets has some seventy corners and two thousand pairs, each
# tested against every box - tens of thousands of crossing tests - and it is
# the same for every passenger who ever walks that deck. Worked out once per
# deck geometry and kept; a walk then only has to join its own two ends to it.
_GRAPHS = {}
_GRAPH_LIMIT = 64
# Finished walks, by deck geometry, stand and approach: see `prepare`.
_WALKS = {}
_WALK_LIMIT = 512


def _inside(p, bounds):
    return bounds[0] <= p[0] <= bounds[2] and bounds[1] <= p[1] <= bounds[3]


def _corner_graph(obstacles, bounds):
    points = []
    for x, y, X, Y in obstacles:
        points.extend(p for p in ((x, y), (x, Y), (X, y), (X, Y)) if _inside(p, bounds))
    edges = [[] for _ in points]
    for i, a in enumerate(points):
        for j in range(i):
            b = points[j]
            if not any(crosses(a, b, box) for box in obstacles):
                distance = math.dist(a, b)
                edges[i].append((j, distance)); edges[j].append((i, distance))
    return {'points': points, 'edges': edges}


def deck_graph(obstacles, bounds):
    """Obstacle corners inside the deck and the clear lines between them."""
    key = (tuple(tuple(box) for box in obstacles), tuple(bounds))
    graph = _GRAPHS.get(key)
    if graph is not None:
        return graph
    graph = _corner_graph(obstacles, bounds)
    if len(_GRAPHS) >= _GRAPH_LIMIT:
        _GRAPHS.pop(next(iter(_GRAPHS)))
    _GRAPHS[key] = graph
    return graph


class _WalkFootprint(tuple):
    """The same vertices, with edge normals shared by the visibility tests of one walk."""
    def __new__(cls, vertices):
        ring = super().__new__(cls, vertices)
        planes = []
        for p, q in zip(ring, ring[1:]+ring[:1]):
            nx, ny = -(q[1]-p[1]), q[0]-p[0]
            planes.append((p[0], p[1], nx, ny, math.hypot(nx, ny) or 1.0))
        ring.planes = planes
        return ring


def crosses_ring(a, b, ring):
    """Whether the segment a-b passes through the inside of a convex ring (counter-clockwise); along its edge is
    allowed, as with `crosses`."""
    low, high = 0.0, 1.0
    if not isinstance(ring, _WalkFootprint):
        ring = _WalkFootprint(ring)
    dx, dy = b[0] - a[0], b[1] - a[1]
    for x, y, nx, ny, length in ring.planes:
        start = (nx * (a[0] - x) + ny * (a[1] - y)) / length - 1e-6
        rate = (nx * dx + ny * dy) / length
        if abs(rate) < 1e-12:
            if start <= 0:
                return False
            continue
        t = -start / rate
        if rate > 0:
            low = max(low, t)
        else:
            high = min(high, t)
        if low >= high:
            return False
    return low < high


def _inside_ring(p, ring):
    return all((q[0] - o[0]) * (p[1] - o[1]) - (q[1] - o[1]) * (p[0] - o[0]) > 1e-9 for o, q in zip(ring, ring[1:] + ring[:1]))


def route(start, end, obstacles, bounds, rings=()):
    """The shortest walk from start to end round the deck's boxes and, if given, convex rings (a parked aircraft)."""
    if not _inside(start, bounds) or not _inside(end, bounds):
        raise ValueError('boarding: 탑승 동선이 데크를 벗어납니다.')
    rings = tuple(rings or ())
    if len(rings) >= 8 or len(obstacles) >= 6:
        path = _short_deck_walk(start, end, obstacles, bounds, rings)
        if path is not None:
            return path
    return _visibility_route(start, end, obstacles, bounds, rings, deck_graph(obstacles, bounds))


def _visibility_route(start, end, obstacles, bounds, rings, graph):
    ring_boxes = []
    for ring in rings:
        if not ring:
            raise ValueError('boarding: 시설을 피하는 탑승 동선을 만들 수 없습니다.')
        xs, ys = zip(*ring)
        ring_boxes.append((_WalkFootprint(ring), (min(xs), min(ys), max(xs), max(ys))))

    def cuts_ring(a, b):
        return any(not _outside_open_box(a, b, box) and crosses_ring(a, b, ring) for ring, box in ring_boxes)
    # This walk's two ends in front of the deck's corners, whose lines between
    # each other are already known; only the lines to and from the ends are new.
    # The corners of the rings are this walk's alone, and so is whatever a ring cuts of the deck's own lines.
    extra = [p for ring in rings for p in ring
             if _inside(p, bounds) and not any(_inside_ring(p, other) for other in rings)
             and not any(box[0] < p[0] < box[2] and box[1] < p[1] < box[3] for box in obstacles)]
    points = [start, end, *graph['points'], *extra]
    base = len(graph['points']) + 2

    def visible(a, b):
        return not any(crosses(a, b, box) for box in obstacles) and (not rings or not cuts_ring(a, b))

    # An end obstructed by a parked aircraft may have no way out. The same
    # visibility tests establish that before building the rest of the graph.
    end_links = []
    direct = False
    for i in (0, 1):
        count = len(end_links)
        for j in range(i + 1, len(points)):
            if visible(points[i], points[j]):
                end_links.append((i, j, math.dist(points[i], points[j])))
                if j == 1:
                    direct = True
        if count == len(end_links) and not direct:
            raise ValueError('boarding: 시설을 피하는 탑승 동선을 만들 수 없습니다.')

    edges = [[], [], *([(j + 2, d) for j, d in row if not rings or not cuts_ring(graph['points'][k], graph['points'][j])]
                       for k, row in enumerate(graph['edges'])), *([] for _ in extra)]
    for i, j, distance in end_links:
        edges[i].append((j, distance))
        edges[j].append((i, distance))
    for i in range(base, len(points)):
        for j in range(2, i):
            if visible(points[i], points[j]):
                distance = math.dist(points[i], points[j])
                edges[i].append((j, distance))
                edges[j].append((i, distance))
    queue, best, parents = [(0, 0)], {0: 0}, {}
    while queue:
        cost, i = heapq.heappop(queue)
        if cost > best[i]: continue
        if i == 1:
            ids = [1]
            while ids[-1] != 0: ids.append(parents[ids[-1]])
            return [points[k] for k in reversed(ids)]
        for j, step in edges[i]:
            if cost + step < best.get(j, math.inf):
                best[j], parents[j] = cost + step, i
                heapq.heappush(queue, (cost + step, j))
    raise ValueError('boarding: 시설을 피하는 탑승 동선을 만들 수 없습니다.')


AIRCRAFT_MARGIN_M = 0.35      # how close a walk passes the aircraft's pieces


def aircraft_rings(door, gate, forward, right, margin=AIRCRAFT_MARGIN_M, *, crew_clearance=False):
    """The aircraft's footprint pieces on the deck (local metres), counter-clockwise, each grown by `margin`."""
    rings = []
    footprint = (door or {}).get('ground_footprint', {})
    for piece in footprint.get('pieces', []):
        ring = [(gate[0] + forward[0] * f + right[0] * r, gate[1] + forward[1] * f + right[1] * r) for f, r in piece]
        if len(ring) < 3:
            continue
        if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) < 0:
            ring.reverse()
        if crew_clearance and margin:
            # Offset each edge by the walking radius. Moving vertices away from the
            # centroid leaves less than a shoulder's width beside a long duct edge.
            normals = []
            for a, b in zip(ring, ring[1:] + ring[:1]):
                length = math.dist(a,b) or 1.0
                normals.append(((b[1]-a[1])/length, (a[0]-b[0])/length))
            grown = []
            for i, (x,y) in enumerate(ring):
                a, b = normals[i-1], normals[i]
                factor = margin / max(.01, 1 + a[0]*b[0] + a[1]*b[1])
                grown.append((x + (a[0]+b[0])*factor, y + (a[1]+b[1])*factor))
            rings.append(tuple(grown))
            continue
        cx, cy = sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
        grown = []
        for x, y in ring:
            d = math.hypot(x - cx, y - cy) or 1.0
            grown.append((round(x + (x - cx) / d * margin, 4), round(y + (y - cy) / d * margin, 4)))
        rings.append(tuple(grown))
    # A long, thin skid needs clearance across its whole length, including its ends.
    for f, r, F, R in footprint.get('skids_m', ()):
        corners = ((f-margin, r-margin), (F+margin, r-margin), (F+margin, R+margin), (f-margin, R+margin))
        ring = tuple((gate[0]+forward[0]*x+right[0]*y, gate[1]+forward[1]*x+right[1]*y) for x,y in corners)
        rings.append(ring if forward[0]*right[1]-forward[1]*right[0] > 0 else ring[::-1])
    return tuple(rings)


def _seat_routes(profile, schedule, gate, forward, right, ahead, alighting, position):
    """Follow the threshold, cross aisle and seat approach in aircraft coordinates."""
    approaches = profile.get('seat_approaches_m', [])
    if len(approaches) < schedule['count']:
        return  # An explicitly configured fleet can use a smaller stand-in visual.
    floor = profile['floor_height_m']
    door_side = schedule['door_side']
    entry = [(x, door_side*outboard, h) for x, outboard, h in profile.get('entry_waypoints_m', [])]
    aisle_x = entry[-1][0] if entry else ahead
    routes, releases = [], []
    last_clear = 0.
    for index, (seat_x, seat_right) in enumerate(approaches[:schedule['count']]):
        sill_index = 0 if alighting else -1
        points = [schedule['path'][sill_index]]
        heights = [schedule['door_height_m']]
        distances = [0.]
        waypoints = [*entry, (aisle_x, 0., floor), (seat_x, 0., floor), (seat_x, seat_right, floor)]
        for x, y, height in waypoints:
            p = position(tuple(gate[k] + forward[k]*x + right[k]*y for k in (0, 1)))
            previous = points[-1]
            dx = (p[0]-previous[0])*111320*math.cos(math.radians(p[1]))
            dy = (p[1]-previous[1])*111320
            segment = math.hypot(dx, dy, height-heights[-1])
            if segment < 1e-6:
                continue
            points.append(p)
            heights.append(height)
            distances.append(distances[-1]+segment)
        cabin_m = distances[-1]
        if alighting:
            path = points[::-1] + schedule['path'][1:]
            offsets = heights[::-1] + schedule['path_height_offsets_m'][1:]
            marks = [cabin_m-d for d in reversed(distances)] + [cabin_m+d for d in schedule['distances_m'][1:]]
            sill_m = cabin_m
        else:
            sill_m = schedule['distances_m'][-1]
            path = schedule['path'][:-1] + points
            offsets = schedule['path_height_offsets_m'][:-1] + heights
            marks = schedule['distances_m'][:-1] + [sill_m+d for d in distances]
        walk = marks[-1]/WALK_MPS
        # The next person may approach outside while the previous one finds a seat.
        enters = 0. if alighting else sill_m/WALK_MPS
        release = max(2. if not releases else releases[-1]+SPACING_S, last_clear-enters)
        last_clear = release + (sill_m/WALK_MPS if alighting else walk+ENTER_S) + .5
        releases.append(release)
        routes.append(dict(seat_index=index, path=path, distances_m=marks, path_height_offsets_m=offsets,
                           sill_distance_m=sill_m, walk_s=walk))
    schedule.update(passenger_routes=routes, release_s=releases, alighting=alighting)
    if alighting:
        schedule['door_clear_s'] = max(start + (r['sill_distance_m']+1.3)/WALK_MPS
                                       for start, r in zip(releases, routes))
    for field in ('walk_height_m', 'walk_width_m'):
        if field in profile:
            schedule[field] = profile[field]


def _time_boarding(motion, schedule, gate, forward, right, delta, position):
    """Own the whole movement, including the stairs and the transition to/from each seat.

    Markers are seconds after release just as distances are metres after release.
    On arrival release is the first movement on the seat. The first distance
    interval is therefore a timed hold at zero, before leaving the seat approach.
    """
    routes, out = schedule["passenger_routes"], schedule["alighting"]
    heading = math.degrees(math.atan2(*delta)) % 360
    crew = schedule.get("crew") or {}
    ready = max(STAIR_OPEN_S, crew.get("at_post_s", 0.)) + STAIR_UNFOLD_S + .25
    seat_s = motion["seat_s"]
    schedule["enter_s"] = seat_s
    schedule["boarding_motion"] = dict(version=1, heading_deg=heading, run_m=motion["run_m"],
                                       treads=motion["treads"], seat_top_m=motion["seat_top_m"],
                                       stair_open_s=ready-STAIR_UNFOLD_S-.25)
    releases = []
    for i, (route, seat) in enumerate(zip(routes, motion["seats"])):
        seat_xy = tuple(gate[k] + forward[k]*seat["forward_m"] + right[k]*seat["right_m"] for k in (0,1))
        route["seat"] = dict(figure=seat["figure"], at=position(seat_xy),
                             heading_deg=(heading+seat["facing_deg"]) % 360)
        marks = route["distances_m"]
        sill = marks.index(route["sill_distance_m"])
        foot = sill + (1 if out else -1)
        # Small pace differences by seat are deterministic, with a fixed stair cadence.
        pace = (1., .966, 1.045, .987)[i % 4]
        ts = [0.]
        for j, (a, b) in enumerate(zip(marks, marks[1:])):
            if j == min(foot, sill):
                seconds = motion["treads"] * motion["step_s"] / pace
            elif (j < sill if out else j >= sill):
                seconds = max(.225, (b-a) / (motion["aisle_mps"] * pace))
            else:
                seconds = (b-a) / (WALK_MPS * pace)
                if j in (foot, foot-1):
                    seconds += .35  # leave room to settle the feet at the change of grade
            if out and j == 0:
                seconds += seat_s
            ts.append(ts[-1]+seconds)
        route.update(times_s=ts, walk_s=ts[-1], sill_s=ts[sill], foot_s=ts[foot])
        # Do not put two people in the narrow passage. A following traveller can
        # already be walking from the lounge before the previous one sits down.
        start = max(ready if out else ready-ts[foot], releases[-1]+SPACING_S if releases else 2.)
        releases.append(start)
        ready = start + (ts[foot] if out else ts[-1]+seat_s) + .35
    schedule["release_s"] = releases
    schedule["walk_s"] = routes[0]["foot_s" if out else "sill_s"]
    if out:
        crew["hold_s"] = 0.   # included in the schedule, not added a second time by replay
        schedule["door_clear_s"] = ready+.5


# Passengers come up in the stand's lift ten minutes before their flight boards, a lift-load at a time, and stand in
# the queue by the door; after an arrival, every other one goes down in the lift and the rest by the stair (2026-11-23,
# user: "비행 전 몇 분 전에는 승객들이 엘베든 어디든 타고 올라오고, 또 타고 내리고"). Display only: no time in the
# schedule depends on it. The day's display shows the gathering before the boarding starts (negative elapsed time).
GATHER_S = 600.0              # the first lift-load arrives this long before the boarding schedule starts
GATHER_GAP_S = 45.0           # and the next ones this far apart
LIFT_LOAD = 3
LIFT_CLOSE_S = 4.0            # in the car, the doors close and they are gone
CREW_MPS = 1.4                # a member of the ground crew walks briskly


def _marks(points):
    out = [0.0]
    for a, b in zip(points, points[1:]):
        out.append(out[-1] + math.dist(a, b))
    return [round(m, 3) for m in out]


def _lounge_walk(lounge, joint, local, position, count, alighting=False):
    """What happens inside a stand's lounge, for the display alone (no time in the schedule depends on it).

    Arriving people carry on from where their walk ends (`joint`, just inside the door) round to the stair and down
    it out of sight. A boarding party stands in a queue by the door until each one's release, and walks out from
    there. Returns the way in (path, distances, heights) and the queue's places."""
    stair = lounge['stair_m']
    way = [tuple(joint), *(local(p) for p in lounge['aisle_m']), local(stair['top']), local(stair['bottom'])]
    marks = [0.0]
    for a, b in zip(way, way[1:]):
        marks.append(marks[-1] + math.dist(a, b))
    heights = [0.0] * (len(way) - 1) + [-float(stair['drop_m'])]
    queue = lounge['queue_m']
    out = {'path': [position(p) for p in way], 'distances_m': [round(m, 3) for m in marks], 'height_offsets_m': heights,
           'queue': [position(local(queue[i % len(queue)])) for i in range(count)],
           'queue_bearing_deg': lounge['queue_bearing_deg'], 'duration_s': round(marks[-1] / WALK_MPS, 2)}
    lift = lounge.get('lift_m')
    if not lift:
        return out
    inside, door, way_up = local(lift['inside']), local(lift['door']), [local(p) for p in lounge['lift_way_m']]
    out['lift'] = {'inside': position(inside), 'door': position(door), 'close_s': LIFT_CLOSE_S}
    if alighting:
        # Every other one turns from the aisle to the lift instead of the stair.
        down = [tuple(joint), local(lounge['aisle_m'][0]), *reversed(way_up[1:]), door, inside]
        out['lift_path'] = {'path': [position(p) for p in down], 'distances_m': _marks(down)}
        out['down'] = ['lift' if i % 2 else 'stair' for i in range(count)]
        out['duration_s'] = round(max(out['duration_s'], _marks(down)[-1] / WALK_MPS + LIFT_CLOSE_S), 2)
        return out
    gather = []
    for i in range(count):
        spot = local(queue[i % len(queue)])
        points = [inside, door, *way_up[1:], spot]
        gather.append({'path': [position(p) for p in points], 'distances_m': _marks(points),
                       'appear_s': round(-GATHER_S + (i // LIFT_LOAD) * GATHER_GAP_S + (i % LIFT_LOAD) * 0.9, 1)})
    out['gather'] = gather
    return out


# The stand's ground crew (2026-11-25, user: "계단 설치 요원 없음, 충전 요원 -> 비행기 뚫고 들어감, 사람들이 갑자기 생겨남,
# 시설 내부 외부에 대기하고있다가 걸어가서 하게끔"). Each stand with a lounge has three: the stair hand, who sets the
# aircraft's stair and sees people on and off; the marshaller; and the charging hand. They wait inside the lounge, in the
# layout's `crew_m` spots, and walk out through its door. Every walk goes round the deck's rooms, shelters and cabinets
# and round the parked aircraft's own footprint. Display only: no time in any schedule depends on a member of the crew.
CREW_ROLES = ('stair', 'marshaller', 'charger')
STAIR_WAIT_BACK_M = 3.0      # an arriving aircraft's stair hand waits this far (along the walk) short of the stair...
STAND_CLEAR_M = 0.5          # ...or, when that is on the stand, just outside the stand's circle (it is taxiing in)
CREW_CLEAR_M = 0.45          # where somebody stands is this far outside the aircraft's grown footprint
STAIR_OPEN_S = 1.2           # the hatch is open this far into a schedule (passenger_boarding.js stairTimes)
STAIR_UNFOLD_S = 1.6         # and the stair takes this long to fold out, once the stair hand is beside it


def deck_axes(layout):
    """(local, position, from_position): layout metres to the deck's own axes, deck axes to [lon, lat], and back."""
    frame = layout['frame']
    heading = frame.get('heading_deg', 0)
    latitude, longitude = frame['latitude'], frame['longitude']
    lon_scale = 111320 * math.cos(math.radians(latitude))

    def local(p):
        return rotate(p, -heading)

    def position(p):
        east, north = rotate(p, heading)
        return [longitude + east / lon_scale, latitude + north / 111320]

    def from_position(q):
        return local(((q[0] - longitude) * lon_scale, (q[1] - latitude) * 111320))
    return local, position, from_position


def _lounge_box(lounge, local):
    corners = [local(p) for p in lounge['corners_m']]
    return (min(p[0] for p in corners)-.35, min(p[1] for p in corners)-.35,
            max(p[0] for p in corners)+.35, max(p[1] for p in corners)+.35)


def deck_obstacles(layout, local, skip=None):
    """The deck's boxes in its own axes (rooms, shelters, cabinets, grown for passing) and the walkable bounds."""
    obstacles = []
    for item in layout.get('boarding_points', []):
        if item is skip:
            continue
        if item.get('lounge'):
            obstacles.append(_lounge_box(item['lounge'], local))
            continue
        x, y = local(item['center_m']); w, h = item['size_m']
        obstacles.append((x-w/2-.35, y-h/2-.35, x+w/2+.35, y+h/2+.35))
    for item in layout.get('chargers', []):
        x, y = local(item['center_m']); r = item['radius_m'] + .4
        obstacles.append((x-r, y-r, x+r, y+r))
    corners = [local(p) for p in layout['platform']['corners_m']]
    bounds = (min(p[0] for p in corners)+.4, min(p[1] for p in corners)+.4,
              max(p[0] for p in corners)-.4, max(p[1] for p in corners)-.4)
    return obstacles, bounds


def crew_station(layout, gate_id, role):
    """Where this stand's member of the crew waits and their way out of the lounge, in the deck's axes (or None)."""
    point = next((p for p in layout.get('boarding_points', []) if p.get('gate') == gate_id), None)
    crew = ((point or {}).get('lounge') or {}).get('crew_m')
    if not crew or role not in CREW_ROLES:
        return None
    local = deck_axes(layout)[0]
    way = [local(p) for p in crew['way']]
    # A diagonal lounge's routing rectangle reaches past its real doorway. Continue
    # straight out through that doorway until the outdoor walking graph can start.
    box = _lounge_box(point['lounge'], local)
    if len(way) >= 2 and blocked(way[-1], [box]):
        a, z = way[-2:]
        distance = math.dist(a, z)
        if distance > .001:
            normal = tuple((z[i]-a[i])/distance for i in (0, 1))
            run = min((box[i+2 if d > 0 else i]-z[i])/d for i,d in enumerate(normal) if abs(d) > 1e-6) + .02
            exit_point = tuple(z[i]+normal[i]*run for i in (0, 1))
            others, bounds = deck_obstacles(layout, local, skip=point)
            if _inside(exit_point, bounds) and not any(crosses(z, exit_point, other) for other in others):
                way.append(exit_point)
    return {'spot': local(crew['spots'][CREW_ROLES.index(role) % len(crew['spots'])]),
            'way': way, 'bearing_deg': crew['bearing_deg']}


def blocked(p, obstacles, rings=()):
    return any(box[0] < p[0] < box[2] and box[1] < p[1] < box[3] for box in obstacles) \
        or any(_inside_ring(p, ring) for ring in rings)


def _short_deck_walk(start, end, obstacles, bounds, rings):
    """Try a short walk on a crowded deck. Any equally short walk fits in this window."""
    limit = math.dist(start, end) + 12.0
    radius = limit * .5 + 1e-6
    x, y = (start[0] + end[0]) * .5, (start[1] + end[1]) * .5
    window = (max(bounds[0], x - radius), max(bounds[1], y - radius),
              min(bounds[2], x + radius), min(bounds[3], y + radius))
    if window == tuple(bounds):
        return None

    def overlaps(box):
        return box[0] <= window[2] and box[2] >= window[0] and box[1] <= window[3] and box[3] >= window[1]

    local_rings = []
    for ring in rings:
        if not ring:
            return None
        xs, ys = zip(*ring)
        if overlaps((min(xs), min(ys), max(xs), max(ys))):
            local_rings.append(ring)
    # The room behind the departure door is different at every stand. Building
    # the entire deck first would redo even the links between distant rooms.
    # Include every box intersecting the window, even if all its corners are
    # outside. Only a full-deck fallback belongs in the shared graph cache.
    boxes = [box for box in obstacles if overlaps(box)]
    if len(boxes) * 4 > len(obstacles) * 3 and len(local_rings) == len(rings):
        return None
    graph = _corner_graph(boxes, window)
    try:
        path = _visibility_route(start, end, boxes, window, local_rings, graph)
    except ValueError:
        return None
    # For each axis, twice a vertex's distance from the midpoint is at most
    # its distance to start plus its distance to end. Keep the original order
    # of the corners and edges so equal-length alternatives break ties identically.
    if sum(math.dist(a, b) for a, b in zip(path, path[1:])) <= limit:
        return path
    return None


def crew_walk(start, end, obstacles, bounds, rings=()):
    """A walk clear of both facilities and parked aircraft. An inaccessible post has no walk."""
    start, end = tuple(start), tuple(end)
    rings = tuple(rings or ())
    try:
        return route(start, end, obstacles, bounds, rings)
    except ValueError:
        return []


def clear_of(point, away, obstacles, rings, limit=4.0, clearance=CREW_CLEAR_M):
    """`point` moved along `away` (a unit vector) until it and a body's half-width beyond it are clear of every box and
    ring: where a person stands to reach something on the aircraft or the cabinet."""
    for k in range(int(limit / 0.05) + 1):
        candidate = (point[0] + away[0] * k * 0.05, point[1] + away[1] * k * 0.05)
        reach = (candidate[0] - away[0] * clearance, candidate[1] - away[1] * clearance)
        if not blocked(candidate, obstacles, rings) and not any(_inside_ring(reach, ring) for ring in rings):
            return candidate
    return (point[0] + away[0] * limit, point[1] + away[1] * limit)


def parked_rings(layout, asset_id, longitude, latitude, heading_deg, margin=AIRCRAFT_MARGIN_M):
    """A standing aircraft's footprint pieces in the deck's axes (asset.json ground_door.ground_footprint), grown."""
    local, _, from_position = deck_axes(layout)
    centre = from_position((longitude, latitude))
    angle = math.radians(heading_deg or 0.0)
    forward = local((math.sin(angle), math.cos(angle)))
    right = (forward[1], -forward[0])
    return aircraft_rings(door_spec(asset_id), centre, forward, right, margin, crew_clearance=True)


def crew_way(station, target, obstacles, bounds, rings=()):
    """From a member of the crew's spot in the lounge, out of its door and round to `target` (deck axes)."""
    rings = tuple(rings or ())
    inside = [tuple(station['spot']), *(tuple(p) for p in station['way'])]
    if any(crosses_ring(a, b, ring) for a, b in zip(inside, inside[1:]) for ring in rings):
        return []
    outside = crew_walk(inside[-1], target, obstacles, bounds, rings)
    return inside + outside[1:] if outside else []


@lru_cache(maxsize=_WALK_LIMIT)
def _crew_walk(spot, way, step, forward, right, sign, obstacles, bounds, rings, alighting, stand=None):
    """The stair hand's walk in the deck's axes, kept: another flight parking on the same stand the same way walks it
    again. Returns (points, distances, wait_m) or None."""
    post = None
    for along in (1.3, -1.3, 2.2, -2.2):                 # ahead of the stair first, clear of the line people walk
        candidate = tuple(step[k] + forward[k] * along + right[k] * sign * 0.5 for k in (0, 1))
        if _inside(candidate, bounds) and not blocked(candidate, obstacles, rings):
            post = candidate
            break
    if post is None:
        return None
    station = {'spot': spot, 'way': list(way)}
    points = tuple(crew_way(station, post, obstacles, bounds, rings))
    if not points:
        return None
    distances = tuple(_marks(points))
    inside = _marks([spot, *way])[-1]
    wait = 0.0
    if alighting:
        wait = distances[-1] - STAIR_WAIT_BACK_M
        if stand is not None:
            # back along the walk until off the stand: nobody waits where an aircraft is taxiing in
            (cx, cy), radius = stand
            at = distances[-1]
            while at > inside:
                p = _point_along(points, distances, at)
                if math.hypot(p[0] - cx, p[1] - cy) >= radius + STAND_CLEAR_M:
                    break
                at -= 0.1
            wait = min(wait, at)
        wait = max(inside, wait)
    return points, distances, wait


def _point_along(points, distances, at):
    for i in range(1, len(distances)):
        if distances[i] >= at or i == len(distances) - 1:
            span = distances[i] - distances[i - 1]
            f = (at - distances[i - 1]) / span if span > 0 else 0.0
            a, b = points[i - 1], points[i]
            return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)
    return points[-1]


def _crew(station, step, door, forward, right, sign, obstacles, bounds, rings, position, alighting=False, stand=None):
    """The stair hand's walk: out of the lounge to beside the foot of the stair (ahead of it, clear of the line people
    walk). Getting off, they are already waiting a few metres short of it when the aircraft stops (`wait_m`); the stair
    comes out when they reach it (`at_post_s` into the schedule)."""
    walk = _crew_walk(tuple(station['spot']), tuple(tuple(p) for p in station['way']), tuple(step), tuple(forward),
                      tuple(right), sign, tuple(tuple(b) for b in obstacles), tuple(bounds), rings, bool(alighting),
                      stand)
    if walk is None:
        return None
    points, distances, wait = walk
    return {'path': [position(p) for p in points], 'distances_m': list(distances), 'walk_mps': CREW_MPS,
            'face': position(door), 'role': 'crew', 'crew_role': 'stair', 'wait_m': round(wait, 3),
            'at_post_s': round((distances[-1] - wait) / CREW_MPS, 2), 'bearing_deg': station.get('bearing_deg', 0.0)}


def prepare(layout, gate_id, count, taxi_leg, *, alighting=False, door=None, stand_position=None, parked_heading=None):
    if count == 0:
        return None
    shelter = next((p for p in layout.get('boarding_points', []) if p['gate'] == gate_id), None)
    if not shelter:
        # Legacy layouts retain their old plan behavior rather than inventing a building.
        return None
    heading = layout['frame'].get('heading_deg', 0)
    local = lambda p: rotate(p, -heading)
    gate = local(next(g['center_m'] for g in layout['gates'] if g['id'] == gate_id))
    frame = layout['frame']; latitude = frame['latitude']; longitude = frame['longitude']
    lon_scale = 111320 * math.cos(math.radians(latitude))
    if stand_position is not None:
        gate = local(((stand_position[0]-longitude)*lon_scale, (stand_position[1]-latitude)*111320))
    centre = local(shelter['center_m'])
    size = shelter['size_m']
    toward = (gate[0] - centre[0], gate[1] - centre[1])
    axis = max((0, 1), key=lambda k: abs(toward[k]) / size[k])
    start = list(centre)
    start[axis] += math.copysign(size[axis] / 2 + .5, toward[axis])
    # A stand with a lounge: people come and go by its door, not by the face of the core inside it.
    lounge = shelter.get('lounge')
    if lounge:
        start = list(local(lounge['outside_m']))
    path = taxi_leg['path']
    a, z = (path[-2], path[-1]) if alighting else (path[0], path[1])
    delta = ((z[0] - a[0]) * math.cos(math.radians(a[1])), z[1] - a[1])
    if parked_heading is not None:
        angle = math.radians(parked_heading)
        delta = (math.sin(angle), math.cos(angle))
    forward = local(delta); length = math.hypot(*forward) or 1
    forward = (forward[0] / length, forward[1] / length)
    right = (forward[1], -forward[0])
    sign = 1 if sum((centre[k] - gate[k]) * right[k] for k in (0, 1)) >= 0 else -1
    spec=door or {}
    width=float(spec.get('right_m',1.1)); ahead=float(spec.get('forward_m',.3))
    sill=float(spec.get('height_m',0))
    door = tuple(gate[k] + right[k] * sign * width + forward[k] * ahead for k in (0, 1))
    motion = (spec.get('cabin_path') or {}).get('boarding')
    if motion and (motion.get('version') != 1 or len(motion['seats']) < count):
        motion = None
    run = motion['run_m'] if motion else 1.3
    step = tuple(door[k] + right[k]*sign*run for k in (0,1))
    approach = tuple(gate[k] + right[k] * sign * (width+run) + forward[k] * max(4.5,ahead+2) for k in (0, 1))
    obstacles = []
    for item in layout.get('boarding_points', []):
        if item.get('lounge'):
            # The whole room is in the way (its box, when a radial deck has turned it off the axes). A stand's own
            # lounge is behind the door its walk starts at, so it is never between that door and the aircraft.
            if item is shelter:
                continue
            corners = [local(p) for p in item['lounge']['corners_m']]
            obstacles.append((min(p[0] for p in corners)-.35, min(p[1] for p in corners)-.35,
                              max(p[0] for p in corners)+.35, max(p[1] for p in corners)+.35))
            continue
        x, y = local(item['center_m']); w, h = item['size_m']
        obstacles.append((x-w/2-.35, y-h/2-.35, x+w/2+.35, y+h/2+.35))
    for item in layout.get('chargers', []):
        x, y = local(item['center_m']); r = item['radius_m'] + .4
        obstacles.append((x-r, y-r, x+r, y+r))
    corners = [local(p) for p in layout['platform']['corners_m']]
    bounds = (min(p[0] for p in corners)+.4, min(p[1] for p in corners)+.4,
              max(p[0] for p in corners)-.4, max(p[1] for p in corners)-.4)
    # The walk itself depends on the deck, the stand and which way the aircraft
    # sits on it - not on which flight, nor how many are boarding. A day of a
    # few hundred flights between eighteen decks asks for the same few dozen
    # walks over and over; each is worked out once.
    # The aircraft itself is in the way too (2026-11-23: walks went through the AirTaxi's front duct): its pieces at
    # walking height (asset.json ground_door.ground_footprint, aircraft_ground_footprint.py), set on this stand,
    # turned with the aircraft and given a margin. A piece the door's own step stands in is the door's own structure
    # (a wing the door opens over), and is left to the last few metres as before.
    rings = aircraft_rings(spec, gate, forward, right, crew_clearance=bool(motion))
    rings = tuple(ring for ring in rings if not _inside_ring(step, ring) and not _inside_ring(tuple(start), ring))
    walk_key = (tuple(tuple(box) for box in obstacles), bounds, gate_id, bool(alighting),
                tuple(start), approach, step, door, rings)
    cached = _WALKS.get(walk_key)
    if cached is None:
        points = None
        if rings:
            try:                                   # round the aircraft to the step outside its door, then in
                # Approach the stair squarely with space to plant the trailing foot.
                lead = tuple(step[k] + right[k]*sign*.92 for k in (0,1))
                if (motion and _inside(lead, bounds) and not blocked(lead, obstacles, rings)
                        and not any(crosses_ring(lead,step,ring) for ring in rings)
                        and not any(crosses(lead,step,box) for box in obstacles)):
                    points = route(tuple(start), lead, obstacles, bounds, rings) + [step, door]
                else:
                    points = route(tuple(start), step, obstacles, bounds, rings) + [door]
            except ValueError:
                points = None                      # boxed in: the walk as it was before the aircraft was an obstacle
        if points is None:
            points = route(tuple(start), approach, obstacles, bounds)
            points += route(approach, step, obstacles, bounds)[1:]
            points += route(step, door, obstacles, bounds)[1:]
        if alighting:
            points.reverse()
            # Cross the doorway only at the destination, then disappear inside.
            interior = list(start)
            interior[axis] -= math.copysign(.9, toward[axis])
            if lounge:
                exit_point = local(lounge['door_m'])
                interior = [2*exit_point[0]-start[0], 2*exit_point[1]-start[1]]       # as far inside the door as the walk began outside it
            points.append(tuple(interior))
        marks = [0.0]
        for a, b in zip(points, points[1:]): marks.append(marks[-1] + math.dist(a, b))
        if len(_WALKS) >= _WALK_LIMIT:
            _WALKS.pop(next(iter(_WALKS)))
        cached = _WALKS[walk_key] = (tuple(points), tuple(marks))
    points, marks = list(cached[0]), list(cached[1])
    def position(p):
        east, north = rotate(p, heading)
        return [longitude + east/lon_scale, latitude + north/111320]

    positions = [position(p) for p in points]
    walk = marks[-1] / WALK_MPS
    schedule = {'schema_version': 1, 'source': 'planned-passenger-visualization', 'gate': gate_id,
                'start_stage': 'charge' if alighting else 'gate_out',
                'facility': shelter['id'], 'count': count, 'path': positions, 'distances_m': marks,
                'walk_mps': WALK_MPS, 'walk_s': walk, 'enter_s': ENTER_S,
                'release_s': [2 + i * SPACING_S for i in range(count)],
                'door_side': sign, 'door_height_m': sill,
                'path_height_offsets_m': [sill if i == (0 if alighting else len(positions)-1) else 0 for i in range(len(positions))],
                'asset_id': 'kenney_blocky_person_a', 'height_m': 1.75, 'datum': z[3]}
    if lounge:
        schedule['alighting'] = bool(alighting)
        schedule['lounge'] = _lounge_walk(lounge, points[-1] if alighting else points[0], local, position, count, alighting)
    if spec.get('walk_visible') is False:
        schedule['walk_visible'] = False
    else:
        station = crew_station(layout, gate_id, 'stair')
        if station is None:                       # a lounge without the crew's places (or a shelter): from its door
            station = {'spot': tuple(start), 'way': [], 'bearing_deg': 0.0}
        # the stand's own room is in the crew's way too: they leave it by its door, not through its wall
        crew_obstacles = deck_obstacles(layout, local)[0] if lounge else obstacles
        radius = float(next((g.get('radius_m') for g in layout['gates'] if g['id'] == gate_id), None) or 0.0)
        schedule['crew'] = _crew(station, step, door, forward, right, sign, crew_obstacles, bounds, rings, position,
                                 alighting, (tuple(gate), radius) if radius > 0 else None)
    if spec.get('boarding_access') == 'exterior_only':
        schedule.update(alighting=alighting, exterior_limit_m=marks[1] if alighting else marks[-2])
    if spec.get('cabin_path'):
        _seat_routes(spec['cabin_path'], schedule, gate, forward, right, ahead, alighting, position)
    routes = schedule.get('passenger_routes')
    if motion and routes:
        _time_boarding(motion, schedule, gate, forward, right, delta, position)
    # Reserve enough time to retract the steps before shutting the hatch.
    stow = STAIR_UNFOLD_S + 2.1 if motion and routes else 2.
    duration = round(max(t + (routes[i]['walk_s'] if routes else walk) + schedule['enter_s'] + stow
                         for i,t in enumerate(schedule['release_s'])), 3)
    schedule['duration_s'] = duration
    crew = schedule.get('crew')
    if crew and alighting and 'boarding_motion' not in schedule:
        # Nobody steps out before the stair is down: on the screen the getting off starts this much later than the
        # schedule says (the aircraft is held for the schedule's own duration, which does not change).
        first = schedule['release_s'][0] + (routes[0]['sill_distance_m'] / WALK_MPS if routes else 0.0)
        ready = max(STAIR_OPEN_S, crew['at_post_s']) + STAIR_UNFOLD_S + 0.2
        crew['hold_s'] = round(max(0.0, ready - first), 2)
    if not alighting:
        profile = taxi_leg.get('ground_motion')
        if not profile:
            raise ValueError('boarding: 탑승 완료를 기다리는 지상 이동 시간표가 없습니다.')
        extra = max(0, duration - profile['times_s'][0])
        profile['times_s'] = [t + extra for t in profile['times_s']]
        taxi_leg['duration_s'] = round(taxi_leg['duration_s'] + extra, 1)
    return schedule


def gathering(layout, gate_id, count):
    """A stand's next boarding party coming up in the lounge's lift and standing in its queue, before their flight's
    boarding schedule exists (that is made when the aircraft is dispatched). Read at negative elapsed times only, as
    the boarding schedule's own lounge would be; from 0 on the boarding schedule takes over at the same places."""
    shelter = next((p for p in layout.get('boarding_points', []) if p['gate'] == gate_id), None)
    lounge = (shelter or {}).get('lounge')
    if not count or not lounge or not lounge.get('lift_m'):
        return None
    heading = layout['frame'].get('heading_deg', 0)
    frame = layout['frame']; latitude = frame['latitude']; longitude = frame['longitude']
    lon_scale = 111320 * math.cos(math.radians(latitude))
    local = lambda p: rotate(p, -heading)

    def position(p):
        east, north = rotate(p, heading)
        return [longitude + east / lon_scale, latitude + north / 111320]
    start = local(lounge['outside_m'])
    walk = _lounge_walk(lounge, start, local, position, count)
    far = 10 ** 6                                            # nobody is released: they wait where they stand
    return {'schema_version': 1, 'source': 'planned-passenger-visualization', 'gate': gate_id, 'gathering': True,
            'facility': shelter['id'], 'count': count, 'path': [position(start), position(start)], 'distances_m': [0.0, 0.0],
            'walk_mps': WALK_MPS, 'walk_s': 0.0, 'enter_s': ENTER_S, 'release_s': [far] * count, 'duration_s': 0.0,
            'alighting': False, 'path_height_offsets_m': [0, 0], 'asset_id': 'kenney_blocky_person_a', 'height_m': 1.75,
            'lounge': walk}
