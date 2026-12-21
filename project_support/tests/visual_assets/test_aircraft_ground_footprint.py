"""People walking to a parked aircraft go round it, not through it (2026-11-23: on the AirTaxi every boarding walk
turned inside the front duct). The aircraft's pieces at walking height are in its asset record
(aircraft_ground_footprint.py) and the deck's walk planner (passenger_boarding.py) keeps a margin round them."""
from __future__ import annotations

import copy
import hashlib
import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from digital_twin.model_library import flight_plan as fp, passenger_boarding as boarding  # noqa: E402
from digital_twin.model_library.vertiport_layout import PATTERNS, generate_layout, validate_definition  # noqa: E402

FLEET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian'
DOORED = ['amvlab_evtol', 'joby_s4', 'kp2a', 'kp2a_skid', 'projectairsim_airtaxi', 'x_57']


def meta(asset_id):
    return json.loads((FLEET / asset_id / 'asset.json').read_bytes())


@pytest.mark.parametrize('asset_id', DOORED)
def test_every_aircraft_with_a_door_has_its_footprint_from_the_model_drawn_today(asset_id):
    record = meta(asset_id)
    footprint = record['cockpit']['ground_door']['ground_footprint']
    model = FLEET / asset_id / record['flight_visual']['path']
    assert footprint['source_sha256'] == hashlib.sha256(model.read_bytes()).hexdigest(), 'rerun aircraft_ground_footprint.py'
    assert footprint['pieces']
    half = record['flight_visual']['display_extent_m'] / 2 + 0.5
    for ring in footprint['pieces']:
        assert 3 <= len(ring) <= 12
        assert all(abs(f) <= half and abs(r) <= half for f, r in ring)
        twice = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))
        assert twice > 0, 'counter-clockwise'
        for a, b, c in zip(ring, ring[1:] + ring[:1], ring[2:] + ring[:2]):
            assert (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -1e-6, 'convex'


def test_the_airtaxi_is_its_body_and_its_two_front_ducts_at_walking_height():
    pieces = meta('projectairsim_airtaxi')['cockpit']['ground_door']['ground_footprint']['pieces']
    area = lambda ring: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) / 2
    centres = [(sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)) for ring in pieces if area(ring) > 1.0]
    ducts = [c for c in centres if c[0] > 1.5 and abs(c[1]) > 2.5]
    assert len(ducts) == 2 and {math.copysign(1, c[1]) for c in ducts} == {1.0, -1.0}, 'one each side, ahead of the door'


def _walks(asset_id):
    spec = boarding.door_spec(asset_id)
    for pattern in PATTERNS:
        for heading in (0, 37):
            d = validate_definition({'name': 't', 'latitude': 37.5, 'longitude': 127, 'heading_deg': heading, 'gates': 3,
                                     'platform_height_m': 20, 'pattern': pattern, 'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]})
            layout = generate_layout(d)
            for gate in layout['gates']:
                for alighting in (False, True):
                    taxi = (fp.taxi_path(layout, layout['fatos'][1]['id'], gate['id']) if alighting
                            else fp.taxi_path(layout, gate['id'], layout['fatos'][0]['id']))
                    leg = fp._ground_leg('gate_in' if alighting else 'gate_out', 't', taxi, 'deck:VP', fp.AIRCRAFT)
                    yield layout, gate, leg, alighting, spec


def _local(layout, schedule):
    lat, lon = layout['frame']['latitude'], layout['frame']['longitude']
    k = 111320 * math.cos(math.radians(lat))
    h = layout['frame'].get('heading_deg', 0)
    return [boarding.rotate(((p[0] - lon) * k, (p[1] - lat) * 111320), -h) for p in schedule['path']]


def _rings(layout, gate, leg, alighting, spec):
    h = layout['frame'].get('heading_deg', 0)
    centre = boarding.rotate(gate['center_m'], -h)
    a, z = (leg['path'][-2], leg['path'][-1]) if alighting else (leg['path'][0], leg['path'][1])
    forward = boarding.rotate(((z[0] - a[0]) * math.cos(math.radians(a[1])), z[1] - a[1]), -h)
    n = math.hypot(*forward)
    forward = (forward[0] / n, forward[1] / n)
    return boarding.aircraft_rings(spec, centre, forward, (forward[1], -forward[0]), margin=0.0)


def test_airtaxi_walks_go_round_the_aircraft_on_every_deck_and_stand():
    crossed_before = crossed_now = 0
    for layout, gate, leg, alighting, spec in _walks('projectairsim_airtaxi'):
        rings = _rings(layout, gate, leg, alighting, spec)
        bare = {k: v for k, v in spec.items() if k != 'ground_footprint'}
        for door, count in ((spec, 'now'), (bare, 'before')):
            schedule = boarding.prepare(layout, gate['id'], 4, copy.deepcopy(leg), alighting=alighting, door=door)
            points = _local(layout, schedule)
            legs = list(zip(points, points[1:]))
            legs = legs[1:] if alighting else legs[:-1]          # the step through the door itself is its own
            crossed = any(boarding.crosses_ring(p, q, ring) for p, q in legs for ring in rings)
            if count == 'now':
                crossed_now += crossed
                assert schedule['walk_s'] < 90
            else:
                crossed_before += crossed
    assert crossed_before > 0, 'the case the footprint is for'
    assert crossed_now == 0


def test_a_ring_is_crossed_through_its_inside_and_not_along_its_edge():
    ring = ((0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0))
    assert boarding.crosses_ring((-1, 1), (3, 1), ring)
    assert not boarding.crosses_ring((-1, 0), (3, 0), ring), 'along an edge'
    assert not boarding.crosses_ring((-1, 3), (3, 3), ring)
    assert boarding.route((-1, 1), (3, 1), [], (-5, -5, 5, 5), (ring,)) != [(-1, 1), (3, 1)], 'goes round'


def test_a_walk_boxed_in_by_the_aircraft_keeps_the_walk_it_had(monkeypatch):
    """A deck too tight to walk round the aircraft is not refused: the walk is the one it was before."""
    layout, gate, leg, alighting, spec = next(_walks('projectairsim_airtaxi'))
    plain = boarding.route

    def boxed_in(start, end, obstacles, bounds, rings=()):
        if rings:
            raise ValueError('boxed in')
        return plain(start, end, obstacles, bounds)
    monkeypatch.setattr(boarding, 'route', boxed_in)
    boarding._WALKS.clear()
    schedule = boarding.prepare(layout, gate['id'], 4, copy.deepcopy(leg), alighting=alighting, door=spec)
    bare = boarding.prepare(layout, gate['id'], 4, copy.deepcopy(leg), alighting=alighting,
                            door={k: v for k, v in spec.items() if k != 'ground_footprint'})
    assert schedule['path'] == bare['path']
    boarding._WALKS.clear()                               # the boxed-in walk is not left for anyone else

def test_walker_slab_intersects_long_sloping_triangles_without_including_their_high_endpoints():
    sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
    import aircraft_ground_footprint as g
    import numpy as np
    tris = np.array([[[0,-.2,0],[0,-.2,1.],[6,5.8,0]], [[1,2.5,2],[2,4,2],[6,5,8]]])
    points = g._walking_band(tris, 0.)
    assert points[:,0].min() == pytest.approx(.25)
    assert points[:,0].max() == pytest.approx(2.2)
    assert points[:,1].max() == 0.
    assert points[:,1].min() == pytest.approx(-1+.25/6)


# The main wheels and the skids reach this far out, metres at the true size (10.0 m span since 2026-12-14).
@pytest.mark.parametrize('name, half_width', [('kp2a',1.595*10/13.2),('kp2a_skid',1.30*10/13.2)])
def test_kp2_walking_hull_keeps_all_gear_and_starts_in_park_not_cruise(name, half_width):
    sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
    import aircraft_ground_footprint as g
    import numpy as np
    record = meta(name)
    visual = record['flight_visual']
    doc, blob = g.glb_scene.read_glb(FLEET/name/visual['path'])
    scale = visual['display_extent_m'] / visual['measured_extent_m']
    original = copy.deepcopy(doc['nodes'])
    triangles = g._kp2_parked(doc,blob,visual)*scale
    assert doc['nodes']==original
    points = g._walking_band(triangles,triangles[:,:,1].min())
    assert np.max(abs(points[:,1])) < 1.9
    assert np.max(points[:,1])>half_width and np.min(points[:,1]) < -half_width
    ring = g._support_ring(points)
    assert 6 <= len(ring) <= 12
    assert max(abs(p[1]) for p in ring)<1.9
    for a,b in zip(ring,ring[1:]+ring[:1]):
        assert np.min((b[0]-a[0])*(points[:,1]-a[1])-(b[1]-a[1])*(points[:,0]-a[0]))>=0
    assert ring == g._support_ring(points[::-1])


@pytest.mark.parametrize('asset_id',['kp2a','kp2a_skid'])
def test_kp2_passengers_clear_the_gear_on_every_stand(asset_id):
    for layout, gate, leg, alighting, spec in _walks(asset_id):
        rings = _rings(layout,gate,leg,alighting,spec)
        assert rings
        schedule = boarding.prepare(layout, gate['id'], 4, copy.deepcopy(leg), alighting=alighting, door=spec)
        points = _local(layout,schedule)
        paths = list(zip(points,points[1:]))
        paths = paths[1:] if alighting else paths[:-1]
        assert not any(boarding.crosses_ring(p,q,ring) for p,q in paths for ring in rings)
        assert 0 < schedule['walk_s'] < 90
