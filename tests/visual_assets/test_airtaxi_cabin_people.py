"""The people aboard the AirTaxi (cabin_people.py via build_airtaxi_entry_cabin.py): its four passengers and its pilot
are figures of the cast, under the nodes the page shows and hides, not ellipsoids (2026-11-23: "when they board they
turn back into that?")."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import build_airtaxi_entry_cabin as tool  # noqa: E402
import build_people as people  # noqa: E402
import glb_scene  # noqa: E402

ASSET = ROOT / 'models/visual_assets/aircraft/civilian/projectairsim_airtaxi'


def loaded():
    record = json.loads((ASSET / 'asset.json').read_bytes())
    path = ASSET / record['flight_visual']['path']
    doc, blob = glb_scene.read_glb(path)
    return record, path, doc, blob


def test_the_model_is_the_one_its_record_names():
    record, path, _, _ = loaded()
    raw = path.read_bytes()
    assert record['flight_visual']['sha256'] == hashlib.sha256(raw).hexdigest() and record['flight_visual']['bytes'] == len(raw)


def test_charging_plug_seats_on_both_sides_of_the_rendered_airtaxi():
    record, _, doc, blob = loaded()
    visual, port = record['flight_visual'], record['cockpit']['charging_port']
    scale = visual['display_extent_m'] / visual['measured_extent_m']
    hull = glb_scene.triangles(doc, blob, lambda node, material: node.startswith('AeroDTExport_00')) * scale
    for side in (-1, 1):
        ray = glb_scene.cast(hull, [port['forward_m'], port['height_m'], side*8], [0, 0, -side])
        assert 8-ray == pytest.approx(port['right_m'], abs=.005)


def test_charging_worker_can_reach_the_port_from_behind_both_landing_skids():
    record, _, doc, blob = loaded()
    visual, port = record['flight_visual'], record['cockpit']['charging_port']
    points = glb_scene.triangles(doc, blob, lambda n, m: n.startswith('AeroDTExport_00')).reshape(-1, 3)
    points *= visual['display_extent_m'] / visual['measured_extent_m']
    feet = points[points[:, 1] <= points[:, 1].min() + .35][:, [0, 2]] * [1., -1.]
    skids = record['cockpit']['ground_door']['ground_footprint']['skids_m']
    for side, (f,r,F,R) in zip((-1,1), skids, strict=True):
        skid = feet[side * feet[:,1] > 0]
        assert [f,r,F,R] == pytest.approx([*skid.min(axis=0), *skid.max(axis=0)], abs=.001)
        assert port['forward_m'] + port['worker_forward_m'] < f - .35


def test_every_seat_holds_a_figure_of_the_cast_and_no_ellipsoid():
    record, _, doc, blob = loaded()
    cockpit, people_record = record['cockpit'], record['flight_visual']['cabin_people']
    names = {node.get('name'): node for node in doc['nodes']}
    assert set(people_record['passengers']) == set(cockpit['occupant_nodes'])
    for name in cockpit['occupant_nodes']:
        node = names[name]
        assert len(node['children']) == 1, 'the ellipsoid parts are gone'
        child = doc['nodes'][node['children'][0]]
        assert child['name'] == name + '_figure' and 'mesh' in child
        figure = people_record['passengers'][name]['figure']
        assert figure in people.CAST and people_record['passengers'][name]['triangles'] > 3500
    assert cockpit['pilot_node'] == 'Cabin_occupant_pilot' and 'Cabin_occupant_pilot' in names
    assert people_record['pilot']['figure'] == tool.PILOT


def test_a_seated_passenger_sits_on_the_cushion_with_the_head_below_the_cabin_roof():
    record, _, doc, blob = loaded()
    scale = record['flight_visual']['display_extent_m'] / record['flight_visual']['measured_extent_m']
    world = glb_scene.world_matrices(doc)
    index = {node.get('name'): k for k, node in enumerate(doc['nodes'])}
    occupant = index['Cabin_occupant_01']                 # the forward row: the aft row was taken out on 2026-12-14
    figure = doc['nodes'][occupant]['children'][0]
    tris = np.asarray(glb_scene.triangles(doc, blob, keep=lambda node, material: node == 'Cabin_occupant_01_figure'))
    # drawn at the node's hidden scale; shown, the page multiplies by 1 / occupant_default_scale
    hidden = record['cockpit']['occupant_default_scale']
    floor = world[occupant][1, 3]
    height = (tris[:, :, 1].max() - floor) / hidden * scale
    lowest = (tris[:, :, 1].min() - floor) / hidden * scale
    assert 1.1 < height < 1.45, 'a seated head, metres above the cabin floor'
    assert -0.05 < lowest < 0.1, 'feet on the floor'
    assert world[figure] is not None


AFT_ROW = (('Cabin_passenger_03', 'Cabin_occupant_03'), ('Cabin_passenger_04', 'Cabin_occupant_04'))


@pytest.mark.parametrize('variant', ['entry', 'flight'])
def test_aft_bulkhead_clears_both_occupied_seats(variant):
    """The entry cabin seats four, its aft row against the bulkhead; the flown cabin seats two since 2026-12-14
    (refit_uam_cabins.py takes the aft row out), and its bulkhead and access panel stay where they were."""
    record, _, doc, blob = loaded()
    if variant == 'entry':
        doc, blob = glb_scene.read_glb(ASSET / record['flight_visual']['realistic_cabin']['source'])
    cockpit, flight = record['cockpit'], record['flight_visual']
    metres = flight['display_extent_m'] / flight['measured_extent_m']
    nodes = {node.get('name'): node for node in doc['nodes']}
    aft_row = AFT_ROW if variant == 'entry' else ()
    if variant == 'flight':
        assert not {name for pair in AFT_ROW for name in pair} & set(nodes), 'the aft row is taken out'
        assert cockpit['seat_nodes'] == ['Cabin_passenger_01', 'Cabin_passenger_02']
    floor = glb_scene.triangles(doc, blob, lambda name, mat: name == 'Cabin_floor')
    aft_edge = floor[:, :, 0].min()
    trim = glb_scene.triangles(doc, blob, lambda name, mat: name == 'detailed_cabin_20260923')
    for seat, occupant in aft_row:
        # Expand the passenger exactly as showCabin does after boarding.
        nodes[occupant]['scale'] = (np.array(nodes[occupant]['scale']) / cockpit['occupant_default_scale']).tolist()
        body = glb_scene.triangles(doc, blob, lambda name, mat: name == occupant + '_figure')
        chair = glb_scene.triangles(doc, blob, lambda name, mat: name == seat + '_upholstery')
        _, floor_y, z = nodes[seat]['translation']
        for y in (floor_y + .45 / metres, body[:, :, 1].max() - .06 / metres):
            # From the aisle, measure the rendered wall at the seat back and head.
            wall_x = -glb_scene.cast(trim, [0, y, z], [-1, 0, 0])
            assert (min(body[:, :, 0].min(), chair[:, :, 0].min()) - wall_x) * metres > .01, seat
            assert abs(wall_x - aft_edge) * metres < .03, 'the wall meets the aft end of the floor'

    if variant == 'flight':
        # The lining's own bulkhead (cabin_liner.py, 2026-12-29) closes the cabin at the aft end of the floor.
        wall = glb_scene.triangles(doc, blob, lambda name, mat: name == 'Cabin_liner_cabin')
        floor_y = nodes['Cabin_passenger_01']['translation'][1]
        for y in (.2, .6, 1.0, 1.4):
            for z in (-.25, 0, .25):
                face_x = -glb_scene.cast(wall, [0, floor_y + y / metres, z / metres], [-1, 0, 0])
                assert abs(face_x - aft_edge) * metres < .03, (y, z)
        return
    # The centre access panel and its handle stay on the forward face of the wall.
    for name, material in [('Premium_rear_access_panel', 'shell'), ('Premium_rear_panel_grip', 'metal')]:
        _, y, z = nodes[name]['translation']
        faces = glb_scene.triangles(doc, blob, lambda node, mat:
                                    node == 'detailed_cabin_20260923' and mat == 'detailed_cabin_20260923_' + material)
        face_x = -glb_scene.cast(faces, [0, y, z], [-1, 0, 0])
        assert 0 < (face_x - aft_edge) * metres < .06, name


# The other aircraft with a cabin (2026-11-23: "Joby, AMVLAB, X-57은 객실을 만드는 도구가 각각 달라서 아직 타원체"): each
# was built by its own tool, so cabin_people.seat_aircraft seats the cast in their finished flight models in place.
import cabin_people  # noqa: E402

AIRCRAFT = ROOT / 'models/visual_assets/aircraft/civilian'


@pytest.mark.parametrize('asset_id', sorted(set(cabin_people.CAST_ABOARD) - {'projectairsim_airtaxi'}))
def test_the_other_cabins_hold_figures_of_the_cast_and_no_ellipsoid(asset_id):
    record = json.loads((AIRCRAFT / asset_id / 'asset.json').read_bytes())
    flight, cockpit = record['flight_visual'], record['cockpit']
    raw = (AIRCRAFT / asset_id / flight['path']).read_bytes()
    assert flight['sha256'] == hashlib.sha256(raw).hexdigest() and flight['bytes'] == len(raw), 'the record names the model'
    doc, _ = glb_scene.read_glb(AIRCRAFT / asset_id / flight['path'])
    names = {node.get('name'): node for node in doc['nodes']}
    seated = flight['cabin_people']
    assert set(seated['passengers']) == set(cockpit['occupant_nodes']) and cockpit['occupant_nodes']
    if 'cabin_refit' in flight:
        # seated at full size since 2026-12-14 (refit_uam_cabins.py): as many as the cabin holds
        assert seated.get('figure_scale', 1.0) == 1.0
    else:
        assert 0.3 <= seated['figure_scale'] <= 1.0, 'a small cabin seats smaller figures, not giants through the roof'
    for name in cockpit['occupant_nodes']:
        children = names[name]['children']
        assert len(children) == 1 and doc['nodes'][children[0]]['name'] == name + '_figure', 'the ellipsoid parts are gone'
        assert seated['passengers'][name]['figure'] in people.CAST and seated['passengers'][name]['triangles'] > 3500


@pytest.mark.parametrize('asset_id', ['projectairsim_airtaxi', 'joby_s4', 'amvlab_evtol'])
def test_people_on_the_kp2a_seats_sit_in_them_as_they_do_in_the_kp2a(asset_id):
    """These cabins had the KP-2A seats put in under their people (build_realistic_cabins.py). Where the hips rest is
    0.62 of the cabin's seat unit, as in the KP-2A; the highest point of the upholstery is the thigh roll at its front,
    and people sat on that floated 3 to 6 cm (2026-11-23, the session that moved the seats)."""
    from build_uam_cabins import LAYOUTS
    record = json.loads((AIRCRAFT / asset_id / 'asset.json').read_bytes())
    flight = record['flight_visual']
    doc, _ = glb_scene.read_glb(AIRCRAFT / asset_id / flight['path'])
    assert any(node.get('name') == cabin_people.TRANSPLANT_NODE for node in doc['nodes'])
    scale = float(flight['display_extent_m']) / float(flight['measured_extent_m'])
    # the Joby's and the AMVLab's seats are drawn at the KP-2A's own size since 2026-12-14 (refit_uam_cabins.py)
    unit = flight.get('cabin_refit', {}).get('seat_unit', LAYOUTS[asset_id]['seat'])
    assert flight['cabin_people']['seat_m'] == pytest.approx(0.62 * unit * scale, abs=0.002)
