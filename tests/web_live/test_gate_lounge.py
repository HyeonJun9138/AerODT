"""The lounge at a stand (vertiport_layout.py, passenger_boarding.py): a room that holds a stand's party, with the
lift and the stair down to the building inside it, a door to the stand, somewhere to queue and somewhere to sit.
People wait in it, walk out of it to the aircraft, and come back through it to go down."""
import hashlib
import json
import math
import struct
from pathlib import Path

import numpy as np
import pytest

from models import flight_plan as fp, passenger_boarding as boarding
from models import vertiport_layout as vl
from models.vertiport_layout import PATTERNS, generate_layout, validate_definition

LATITUDE, LONGITUDE, DEGREE_M = 37.5, 127.0, 111320.0


def layout(pattern, heading=37, gates=3):
    return generate_layout(validate_definition({'name': 'test', 'latitude': LATITUDE, 'longitude': LONGITUDE, 'heading_deg': heading,
                                                'gates': gates, 'platform_height_m': 20, 'pattern': pattern,
                                                'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}))


def local(point):
    """Metres east and north of the layout's frame, of a longitude and latitude."""
    return ((point[0] - LONGITUDE) * DEGREE_M * math.cos(math.radians(LATITUDE)), (point[1] - LATITUDE) * DEGREE_M)


def inside(point, corners, margin=0.0):
    """Whether a point is inside a convex ring, at least `margin` from its edges."""
    signs = []
    for a, b in zip(corners, corners[1:] + corners[:1]):
        edge = math.hypot(b[0] - a[0], b[1] - a[1])
        signs.append(((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])) / edge)
    return all(s >= margin for s in signs) or all(s <= -margin for s in signs)


def to_segment(point, a, b):
    ax, ay, bx, by = *a, *b
    t = max(0.0, min(1.0, ((point[0] - ax) * (bx - ax) + (point[1] - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
    return math.hypot(point[0] - ax - t * (bx - ax), point[1] - ay - t * (by - ay))


def clear_of(centre, corners):
    """How far a point is from a ring's edges (0 inside it)."""
    return 0.0 if inside(centre, corners) else min(to_segment(centre, a, b) for a, b in zip(corners, corners[1:] + corners[:1]))


@pytest.mark.parametrize('pattern', list(PATTERNS))
@pytest.mark.parametrize('heading', [0, 37, 90])
def test_every_stand_has_a_lounge_with_its_core_door_stair_queue_and_seats_inside(pattern, heading):
    made = layout(pattern, heading)
    assert len(made['boarding_points']) == len(made['gates'])
    lounges = []
    for point in made['boarding_points']:
        lounge = point['lounge']
        corners = lounge['corners_m']
        lounges.append(corners)
        length, depth = vl.LOUNGE_SIZE_M
        assert lounge['size_m'] == [length, depth] and lounge['height_m'] == vl.LOUNGE_HEIGHT_M
        sides = [math.dist(a, b) for a, b in zip(corners, corners[1:] + corners[:1])]
        assert sides == pytest.approx([length, depth, length, depth], abs=0.01), 'a room of that size, square at its corners'
        assert math.dist(corners[0], corners[2]) == pytest.approx(math.hypot(length, depth), abs=0.01)
        assert inside(point['center_m'], corners, 0.5), 'the lift and stair core is inside it'
        # a door in the wall that faces the stand, with the deck just outside it
        assert to_segment(lounge['door_m'], corners[0], corners[1]) < 0.01
        assert not inside(lounge['outside_m'], corners) and math.dist(lounge['door_m'], lounge['outside_m']) < 1.0
        gate = next(g for g in made['gates'] if g['id'] == point['gate'])
        assert math.dist(lounge['outside_m'], gate['center_m']) < math.dist(lounge['center_m'], gate['center_m'])
        # the stair goes down inside the room; people queue by the door and sit along the walls
        assert inside(lounge['stair_m']['top'], corners, 0.3) and inside(lounge['stair_m']['bottom'], corners, 0.3)
        assert lounge['stair_m']['drop_m'] == vl.LOUNGE_STAIR_DROP_M > 1.5
        assert len(lounge['queue_m']) == len(vl.LOUNGE_QUEUE_M) >= 6 and all(inside(spot, corners, 0.3) for spot in lounge['queue_m'])
        assert len(lounge['seats_m']) == len(vl.LOUNGE_SEATS_M) >= 12 and all(inside(seat[:2], corners, 0.3) for seat in lounge['seats_m'])
        assert all(inside(spot, corners, 0.3) for spot in lounge['aisle_m'])
        apart = sorted(math.dist(a, b) for i, a in enumerate(lounge['queue_m']) for b in lounge['queue_m'][i + 1:])
        assert apart[0] > 0.7, 'room to stand'
        # on the deck, and clear of where aircraft stand, land and take off
        assert all(inside(corner, made['platform']['corners_m'], 0.5) for corner in corners)
        for stand in made['gates']:
            assert clear_of(stand['center_m'], corners) > stand['radius_m'], (point['id'], stand['id'])
        # Clear of every FATO. Its safety area is another matter: in the flank pattern the last stand's core
        # already stood half a metre inside one before there were lounges, and its lounge stands 0.9 m inside
        # (recorded as an open weakness in the ADR). This holds it there, so that it cannot get worse unseen.
        for fato in made['fatos']:
            gap = clear_of(fato['center_m'], corners)
            assert gap > fato['radius_m'] + 2.0, (point['id'], fato['id'])
            assert gap > fato.get('safety_radius_m', fato['radius_m']) - (0.9 if pattern == 'flank' else 0.0), (point['id'], fato['id'])
    for i, first in enumerate(lounges):                       # and no two lounges share any floor
        for second in lounges[i + 1:]:
            assert not any(inside(corner, second) for corner in first) and not any(inside(corner, first) for corner in second)


@pytest.mark.parametrize('pattern', list(PATTERNS))
def test_a_party_waits_inside_and_walks_out_through_the_door_to_board(pattern):
    made = layout(pattern)
    for gate in made['gates']:
        point = next(p for p in made['boarding_points'] if p['gate'] == gate['id'])
        lounge = point['lounge']
        taxi = fp.taxi_path(made, gate['id'], made['fatos'][0]['id'])
        leg = fp._ground_leg('gate_out', 'test', taxi, 'deck:VP', fp.AIRCRAFT)
        schedule = boarding.prepare(made, gate['id'], 4, leg)
        assert schedule['alighting'] is False
        assert math.dist(local(schedule['path'][0]), lounge['outside_m']) < 0.05, 'the walk across the deck begins outside the door'
        walk = schedule['lounge']
        assert len(walk['queue']) == schedule['count'] == 4 and walk['queue_bearing_deg'] == lounge['queue_bearing_deg']
        for spot, planned in zip(walk['queue'], lounge['queue_m']):
            assert math.dist(local(spot), planned) < 0.05
        # nobody has to set off before the schedule starts to be at the door when released
        for spot, release in zip(walk['queue'], schedule['release_s']):
            assert math.dist(local(spot), lounge['outside_m']) / schedule['walk_mps'] < release + 8


@pytest.mark.parametrize('pattern', list(PATTERNS))
def test_arriving_people_go_in_through_the_door_round_to_the_stair_and_down(pattern):
    made = layout(pattern)
    for gate in made['gates']:
        point = next(p for p in made['boarding_points'] if p['gate'] == gate['id'])
        lounge = point['lounge']
        incoming = fp.taxi_path(made, made['fatos'][1]['id'], gate['id'])
        leg = fp._ground_leg('gate_in', 'test', incoming, 'deck:VP', fp.AIRCRAFT)
        schedule = boarding.prepare(made, gate['id'], 4, leg, alighting=True)
        assert schedule['alighting'] is True
        walk = schedule['lounge']
        path = [local(p) for p in walk['path']]
        assert math.dist(path[0], local(schedule['path'][-1])) < 0.05, 'it carries on from where the walk across the deck ends'
        assert all(inside(p, lounge['corners_m'], 0.2) for p in path[1:]), 'and from there on it is inside the room'
        assert math.dist(path[-2], lounge['stair_m']['top']) < 0.05 and math.dist(path[-1], lounge['stair_m']['bottom']) < 0.05
        assert walk['distances_m'][0] == 0 and all(b > a for a, b in zip(walk['distances_m'], walk['distances_m'][1:]))
        assert walk['distances_m'][-1] == pytest.approx(sum(math.dist(a, b) for a, b in zip(path, path[1:])), abs=0.05)
        assert walk['height_offsets_m'][:-1] == [0.0] * (len(path) - 1) and walk['height_offsets_m'][-1] == -lounge['stair_m']['drop_m']
        # every other one goes down in the lift instead: from the aisle round the stair's head into the car
        lift = walk['lift_path']
        assert walk['down'] == ['stair', 'lift', 'stair', 'lift']
        assert math.dist(local(lift['path'][-1]), lounge['lift_m']['inside']) < 0.05
        assert math.dist(local(lift['path'][-2]), lounge['lift_m']['door']) < 0.05
        assert all(inside(p, lounge['corners_m'], 0.2) for p in (local(q) for q in lift['path'][1:]))
        by_stair = walk['distances_m'][-1] / schedule['walk_mps']
        by_lift = lift['distances_m'][-1] / schedule['walk_mps'] + walk['lift']['close_s']
        assert walk['duration_s'] == pytest.approx(max(by_stair, by_lift), abs=0.01)
        assert 4 < walk['duration_s'] < 18, 'a short walk inside: it does not hold the stand'


@pytest.mark.parametrize('pattern', list(PATTERNS))
def test_a_boarding_party_comes_up_in_the_lift_ten_minutes_before_and_a_hand_sees_them_on(pattern):
    """Nobody appears from nowhere (2026-11-23): the party comes up in the lounge's lift a car-load at a time and walks
    to its places in the queue; somebody comes out of the door to the foot of the stair and stands facing the hatch."""
    made = layout(pattern)
    for gate in made['gates']:
        lounge = next(p for p in made['boarding_points'] if p['gate'] == gate['id'])['lounge']
        taxi = fp.taxi_path(made, gate['id'], made['fatos'][0]['id'])
        leg = fp._ground_leg('gate_out', 'test', taxi, 'deck:VP', fp.AIRCRAFT)
        schedule = boarding.prepare(made, gate['id'], 4, leg)
        walk = schedule['lounge']
        assert math.dist(local(walk['lift']['inside']), lounge['lift_m']['inside']) < 0.05
        appear = [g['appear_s'] for g in walk['gather']]
        assert appear[0] == -600.0 and appear == sorted(appear)
        assert appear[3] - appear[0] >= boarding.GATHER_GAP_S, 'three to a car: the fourth comes up on the next one'
        for gather, spot in zip(walk['gather'], walk['queue']):
            path = [local(q) for q in gather['path']]
            assert math.dist(path[0], lounge['lift_m']['inside']) < 0.05 and math.dist(path[1], lounge['lift_m']['door']) < 0.05
            assert math.dist(gather['path'][-1], spot) < 1e-9, 'it ends at their place in the queue'
            assert all(inside(q, lounge['corners_m'], 0.1) for q in path[1:]), 'and it is all inside the room'
            assert gather['appear_s'] + gather['distances_m'][-1] / schedule['walk_mps'] < 0, 'in their place before the boarding starts'
        crew = schedule['crew']
        assert crew['role'] == 'crew' and crew['walk_mps'] == boarding.CREW_MPS
        # from the stair hand's place inside the lounge, out through the stand side of its door (2026-11-25)
        assert math.dist(local(crew['path'][0]), lounge['crew_m']['spots'][0]) < 0.05, 'from their place in the lounge'
        assert inside(local(crew['path'][0]), lounge['corners_m'], 0.3)
        assert math.dist(local(crew['path'][len(lounge['crew_m']['way'])]), lounge['crew_m']['way'][-1]) < 0.05
        assert not inside(local(crew['path'][len(lounge['crew_m']['way'])]), lounge['corners_m']), 'and out of its door'
        assert crew['wait_m'] == 0 and crew['at_post_s'] == pytest.approx(crew['distances_m'][-1] / boarding.CREW_MPS, abs=0.01)
        post, sill = local(crew['path'][-1]), local(schedule['path'][-1])
        assert 0.8 < math.dist(post, sill) < 4.0, 'by the foot of the stair, not in the way of it'
        assert crew['face'] == schedule['path'][-1], 'facing the hatch'
        # the same party, gathering before there is a boarding schedule, stands in the same places
        early = boarding.gathering(made, gate['id'], 4)
        assert early['gathering'] is True and early['count'] == 4 and early['lounge']['queue'] == walk['queue']
        assert early['lounge']['gather'] == walk['gather'] and min(early['release_s']) > 10 ** 5
        assert 'crew' not in early, 'nobody is out on the deck for a flight not yet dispatched'


def test_the_lounge_only_adds_to_a_stand_the_schedule_and_the_core_are_as_they_were():
    made = layout('row')
    point = made['boarding_points'][0]
    assert set(point) >= {'id', 'gate', 'charger', 'center_m', 'size_m', 'height_m', 'along', 'lounge'}
    assert point['height_m'] == 2.8 and sorted(point['size_m']) == [2.6, 3.6], 'the core a terminal builds its shaft from is unchanged'
    gate = made['gates'][0]
    taxi = fp.taxi_path(made, gate['id'], made['fatos'][0]['id'])
    leg = fp._ground_leg('gate_out', 'test', taxi, 'deck:VP', fp.AIRCRAFT)
    schedule = boarding.prepare(made, gate['id'], 4, leg)
    assert schedule['duration_s'] == pytest.approx(schedule['release_s'][-1] + schedule['walk_s'] + schedule['enter_s'], abs=6)
    assert schedule['walk_mps'] == 1.15


FACILITIES = Path(__file__).resolve().parents[2] / 'models/visual_assets/procedural/vertiport_facilities'


def tagged(name):
    """A published lounge: its positions in metres on the plan (along, up, front to back), the finish and kind of each
    vertex, and its triangles, a primitive at a time."""
    raw = (FACILITIES / name).read_bytes()
    size = struct.unpack('<I', raw[12:16])[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]

    def get(index):
        a = doc['accessors'][index]
        view = doc['bufferViews'][a['bufferView']]
        width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
        kind = np.dtype({5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[a['componentType']])
        start, step = view.get('byteOffset', 0) + a.get('byteOffset', 0), view.get('byteStride', kind.itemsize * width)
        return np.ndarray((a['count'], width), kind, blob, start, (step, kind.itemsize)).astype(float)
    metres = np.array([vl.LOUNGE_SIZE_M[0], vl.LOUNGE_HEIGHT_M, vl.LOUNGE_SIZE_M[1]])
    for primitive in doc['meshes'][0]['primitives']:
        points = (get(primitive['attributes']['POSITION']) + .5) * metres
        yield (points, get(primitive['attributes']['TEXCOORD_1']), get(primitive['indices']).astype(int).reshape(-1, 3),
               doc['materials'][primitive['material']])


@pytest.mark.parametrize('name', ['gate_lounge.glb', 'gate_lounge_party.glb'])
def test_the_lounge_that_is_drawn_is_the_lounge_the_layout_plans(name):
    """The model is made in the plan's own metres and squeezed into the unit envelope every facility is drawn
    from; the page stretches it back over the layout's rectangle. So the two must agree."""
    manifest = json.loads((FACILITIES / 'manifest.json').read_bytes())
    entry = next(item for item in manifest['assets'] if item['file'] == name)
    raw = (FACILITIES / name).read_bytes()
    assert entry['bytes'] == len(raw) and entry['sha256'] == hashlib.sha256(raw).hexdigest()
    assert entry['size_m'] == [*vl.LOUNGE_SIZE_M, vl.LOUNGE_HEIGHT_M]
    assert [tuple(point) for point in entry['stair_m']] == list(vl.LOUNGE_STAIR_M), 'people go down where the stair is drawn'
    assert tuple(entry['door_m']) == vl.LOUNGE_DOOR_M, 'and walk in and out where the door is drawn'
    assert [tuple(seat) for seat in entry['seats_m']] == [(round(a, 3), round(d, 3), faces) for a, d, faces in vl.LOUNGE_SEATS_M]
    assert entry['triangles'] < 30000 and entry['primitives'] <= 3, 'one is drawn at every stand near the eye'
    drawn = list(tagged(name))
    assert [m.get('alphaMode', 'OPAQUE') for *_, m in drawn] == ['OPAQUE', 'BLEND'], 'the people inside are seen from the stand'
    # The lift's two leaves are the only thing the shader slides: kinds 3 and 4, side by side in the lift's wall.
    points, tag, _, _ = drawn[0]
    leaves = [points[tag[:, 1] == kind] for kind in (3, 4)]
    assert all(len(leaf) for leaf in leaves)
    together = np.concatenate(leaves)
    assert .85 < np.ptp(together[:, 0]) < 1.1 and 2.0 < np.ptp(together[:, 1]) < 2.3 and np.ptp(together[:, 2]) < .2
    assert abs(leaves[0][:, 0].mean() - leaves[1][:, 0].mean()) == pytest.approx(np.ptp(leaves[0][:, 0]), abs=.05)


@pytest.mark.parametrize('name', ['gate_lounge.glb', 'gate_lounge_party.glb'])
def test_nothing_that_is_drawn_stands_where_people_walk_or_wait(name):
    """The model against the plan's own places: from knee to chest, no wall, plant or desk within a shoulder of them."""
    plan = generate_layout(validate_definition({'name': 'test', 'latitude': LATITUDE, 'longitude': LONGITUDE, 'heading_deg': 0, 'gates': 1,
                                                'platform_height_m': 20, 'pattern': 'row', 'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}))
    lounge = plan['boarding_points'][0]['lounge']
    origin, along, _, back = (np.array(c) for c in lounge['corners_m'])
    a, d = (along - origin) / vl.LOUNGE_SIZE_M[0], (back - origin) / vl.LOUNGE_SIZE_M[1]
    on_plan = lambda p: np.array([(np.array(p[:2]) - origin) @ a, (np.array(p[:2]) - origin) @ d])
    ways = [[lounge['door_m'], *lounge['aisle_m']], lounge['lift_way_m'], lounge['crew_m']['way'][:-1]]
    spots = [on_plan(p) for p in [*lounge['queue_m'], *lounge['crew_m']['spots']]]
    for way in ways:
        for p, q in zip(way, way[1:]):
            p, q = on_plan(p), on_plan(q)
            spots += [p + (q - p) * t for t in np.linspace(0, 1, 1 + int(np.linalg.norm(q - p) / .1))]
    blocked = []
    for points, tag, triangles, _ in tagged(name):
        solid = triangles[tag[triangles[:, 0], 1] == 2]                       # the lift's leaves open for them
        corners = points[solid]
        body = corners[(corners[:, :, 1].max(1) > .45) & (corners[:, :, 1].min(1) < 1.4)][:, :, [0, 2]]
        # sample the triangles finely enough that a wall's edge cannot pass between two samples
        grid = [(i / 24, j / 24) for i in range(25) for j in range(25 - i)]
        cloud = np.concatenate([body[:, 0] * (1 - u - v) + body[:, 1] * u + body[:, 2] * v for u, v in grid])
        for spot in spots:
            gap = np.sqrt(((cloud - spot) ** 2).sum(1).min())
            if gap < .2:
                blocked.append((np.round(spot, 2).tolist(), round(float(gap), 3)))
    assert not blocked


def test_two_lounges_share_floor_only_where_the_party_wall_gives_it_up():
    """Eight ports, all planned for a 12 m aircraft, have stand pairs whose rooms overlap by 1.74 m. The layout stays;
    each room ends at the shared wall (`party_wall_m`), so what is given up must cover the whole overlap. A split port
    planned for less than 12 m puts its rooms deeper into each other than a wall can settle: that is the layout's."""
    manifest = json.loads((FACILITIES / 'manifest.json').read_bytes())
    wall = next(item for item in manifest['assets'] if item['file'] == 'gate_lounge_party.glb')['party_wall_m']
    shared = 0
    for pattern in PATTERNS:
        for gates in (3, 6, 8, 12):
            for span in (12, 14, 15):
                try:
                    made = generate_layout(validate_definition({
                        'name': 'test', 'latitude': LATITUDE, 'longitude': LONGITUDE, 'heading_deg': 0, 'gates': gates, 'vehicle_d_m': span,
                        'platform_height_m': 20, 'pattern': pattern, 'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}))
                except ValueError:
                    continue
                rooms = [np.array(p['lounge']['corners_m']) for p in made['boarding_points']]
                for i, room in enumerate(rooms):
                    a, d = (room[1] - room[0]) / vl.LOUNGE_SIZE_M[0], (room[3] - room[0]) / vl.LOUNGE_SIZE_M[1]
                    for other in rooms[:i] + rooms[i + 1:]:
                        low = np.min([((c - room[0]) @ a, (c - room[0]) @ d) for c in other], axis=0)
                        high = np.max([((c - room[0]) @ a, (c - room[0]) @ d) for c in other], axis=0)
                        if low[0] > vl.LOUNGE_SIZE_M[0] - .05 or low[1] > vl.LOUNGE_SIZE_M[1] - .05 or high[0] < .05 or high[1] < .05:
                            continue
                        shared += 1
                        # it takes the back corner at the far end, and neither wall passes the middle of it
                        assert low[0] >= wall['from'] - .01, (pattern, gates, span)
                        assert wall['depth'] <= (low[1] + vl.LOUNGE_SIZE_M[1]) / 2 + .01, (pattern, gates, span)
    for points, *_ in tagged('gate_lounge_party.glb'):
        beyond = points[points[:, 0] > wall['from'] + .02]
        assert beyond[:, 2].max() <= wall['depth'] + 1e-3, 'nothing of the room reaches over the shared wall'
    assert shared, 'the ports this is for'


@pytest.mark.parametrize('pattern', list(PATTERNS))
def test_an_arriving_aircrafts_stair_hand_waits_off_the_stand_and_has_the_stair_out_before_anybody_reaches_it(pattern):
    """2026-11-25: the stair hand comes out as the aircraft taxis in and waits off its stand (it is still moving), then
    goes to the stair once it has stopped; the stair folds out when they are beside it, and on the screen nobody steps
    out before it is down (`hold_s`; the schedule's own times do not change)."""
    made = layout(pattern)
    for gate in made['gates']:
        taxi = fp.taxi_path(made, gate['id'], made['fatos'][0]['id'])
        for asset in ('kp2a', 'projectairsim_airtaxi', 'amvlab_evtol'):
            leg = fp._ground_leg('gate_out', 'test', taxi, 'deck:VP', fp.AIRCRAFT)
            schedule = boarding.prepare(made, gate['id'], 4, leg, alighting=True, door=boarding.door_spec(asset))
            crew = schedule['crew']
            path = [local(p) for p in crew['path']]
            wait = boarding._point_along(path, crew['distances_m'], crew['wait_m'])
            assert math.dist(wait, gate['center_m']) >= gate['radius_m'] + boarding.STAND_CLEAR_M - 0.15, 'off the stand'
            assert crew['at_post_s'] == pytest.approx((crew['distances_m'][-1] - crew['wait_m']) / boarding.CREW_MPS, abs=0.01)
            routes = schedule.get('passenger_routes')
            first = schedule['release_s'][0] + (routes[0]['sill_distance_m'] / boarding.WALK_MPS if routes else 0.0) + crew['hold_s']
            assert max(boarding.STAIR_OPEN_S, crew['at_post_s']) + boarding.STAIR_UNFOLD_S <= first + 1e-6
            assert crew['hold_s'] < 8.0, 'a short pause, not a held-up turnaround'
