"""The KP-2A carries four, with a baggage bay behind the second row (kp2a_cabin_finish.py, kp2a_baggage_bay.py)."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import kp2a_baggage_bay as bay  # noqa: E402
import kp2a_cabin_finish as cabin  # noqa: E402
import kp2a_cabin_liner as liner  # noqa: E402
from glb_scene import cast, read_glb, triangles, world_matrices  # noqa: E402

ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a'
META = json.loads((ASSET / 'asset.json').read_text(encoding='utf-8'))
NODE = 'KP2A_cabin_baggage_bay'


@pytest.fixture(scope='module')
def refined():
    return read_glb(ASSET / 'flight_kp2a_refined_model.glb')


def test_the_cabins_record_is_four_seats():
    cockpit = META['cockpit']
    assert cockpit['passenger_seats'] == 4 == len(cabin.SEATS) - 1
    assert [view['id'] for view in cockpit['viewpoints']] == ['seat_01', 'seat_02', 'seat_03', 'seat_04']
    assert cockpit['occupant_nodes'] == [f'Cabin_occupant_{n:02d}' for n in range(1, 5)]
    assert cockpit['seat_nodes'] == [f'Cabin_passenger_{n:02d}' for n in range(1, 5)]
    assert len(cockpit['ground_door']['cabin_path']['seat_approaches_m']) == 4


def test_the_kits_third_row_is_out_of_the_scene(refined):
    doc, _ = refined
    names = [node.get('name', '') for node in doc['nodes']]
    in_scene = set(world_matrices(doc))
    for suffix in cabin.RETIRED_SEATS:
        assert not any(name.startswith((f'Cabin_passenger_{suffix}', f'Cabin_occupant_{suffix}'))
                       for i, name in enumerate(names) if i in in_scene)
    retired = [i for i, node in enumerate(doc['nodes']) if node.get('name', '').startswith('Retired_')]
    assert len(retired) >= 2 * len(cabin.RETIRED_SEATS)
    for index in retired:
        assert index not in in_scene and set(doc['nodes'][index]) == {'name'}, doc['nodes'][index]
    # Every passenger seat and seated figure left in the scene is one the record names.
    kept = {name for i, name in enumerate(names) if i in in_scene
            and name.startswith(('Cabin_passenger_', 'Cabin_occupant_')) and name[-2:].isdigit()}
    assert kept == set(META['cockpit']['seat_nodes']) | set(META['cockpit']['occupant_nodes'])


def test_the_bay_is_behind_the_second_row_and_inside_the_cabin(refined):
    doc, blob = refined
    record = META['flight_visual']['baggage_bay']
    assert record['version'] == bay.VERSION and len(record['luggage']) == len(bay.LUGGAGE)
    index = next(i for i, node in enumerate(doc['nodes']) if node.get('name') == NODE)
    assert index in next(node for node in doc['nodes'] if node.get('name') == liner.CABIN)['children']
    everything = triangles(doc, blob, lambda node, material: node == NODE).reshape(-1, 3)
    seats = triangles(doc, blob, lambda node, material: node in ('Cabin_passenger_03_upholstery', 'Cabin_passenger_04_upholstery'))
    assert everything[:, 0].max() <= bay.DIVIDER_X[1] + 1e-6 < seats[:, :, 0].min(), 'the bay reaches into the second row'
    assert everything[:, 0].min() > liner.AFT, 'the bay reaches through the aft bulkhead'
    assert everything[:, 1].min() > bay.FLOOR_Y - 0.012


def test_the_baggage_stands_on_the_floor_clear_of_the_walls(refined):
    doc, blob = refined
    names = {bay.MATERIALS[key][0] for key in ('case_dark', 'case_light', 'bag')}
    luggage = triangles(doc, blob, lambda node, material: node == NODE and material in names).reshape(-1, 3)
    assert len(luggage) > 500
    assert bay.FLOOR_Y - 1e-6 <= luggage[:, 1].min() < bay.FLOOR_Y + bay.WHEEL + 0.01
    lining = triangles(doc, blob, lambda node, material: node.startswith('KP2A_cabin_liner_') or node == liner.BULKHEAD)
    lining = lining[lining[:, :, 0].min(axis=1) < 0.1]
    rng = np.random.default_rng(3)
    for point in luggage[rng.choice(len(luggage), 200, replace=False)]:
        origin = np.array([point[0], liner.AXIS_Y, 0.0])
        distance = np.linalg.norm(point - origin)
        assert cast(lining, origin, (point - origin) / distance) > distance + 0.005, point


def test_the_divider_runs_from_wall_to_wall(refined):
    doc, blob = refined
    panel = triangles(doc, blob, lambda node, material: node == NODE and material == bay.MATERIALS['panel'][0]).reshape(-1, 3)
    top = panel[panel[:, 1] > bay.FLOOR_Y + bay.DIVIDER_HEIGHT - 1e-4]
    assert top[:, 2].max() - top[:, 2].min() == pytest.approx(META['flight_visual']['baggage_bay']['divider']['width'], abs=1e-3)
    lining = triangles(doc, blob, lambda node, material: node == 'KP2A_cabin_liner_fixed')
    lining = lining[(lining[:, :, 0].min(axis=1) < 0.05) & (lining[:, :, 0].max(axis=1) > -0.06)]
    for sign in (-1.0, 1.0):                         # each end is in the lining, not short of it
        origin = np.array([0.5 * sum(bay.DIVIDER_X), bay.FLOOR_Y + bay.DIVIDER_HEIGHT - 0.02, 0.0])
        wall = cast(lining, origin, np.array([0.0, 0.0, sign]))
        assert np.abs(panel[:, 2] * (panel[:, 2] * sign > 0)).max() >= wall - 0.002
