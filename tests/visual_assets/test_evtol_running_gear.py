"""The AMVLab eVTOL's and the Joby S4's landing gear moves (evtol_running_gear.py, posed by gear_pose.js, 2026-12-30).

In the air the files stand as drawn; on the deck every leg is pressed, the body stands lower by the same height and all
three wheels stay on the ground, rolled and steered as they may be. The models drawn far away keep a gear of one piece.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))

import evtol_running_gear as R  # noqa: E402
from build_joby_airframe import node_matrix  # noqa: E402
from split_rotor_nodes import read_accessor, read_glb  # noqa: E402

LIBRARY = ROOT / 'models/visual_assets/aircraft/civilian'
AIRCRAFT = {'amvlab_evtol': R.AMVLAB, 'joby_s4': R.JOBY}


@pytest.fixture(scope='module', params=list(AIRCRAFT))
def aircraft(request):
    folder, spec = LIBRARY / request.param, AIRCRAFT[request.param]
    flight = json.loads((folder / 'asset.json').read_bytes())['flight_visual']
    doc, blob = read_glb(folder / flight['path'])
    points = {}
    for node in doc['nodes']:
        if node.get('name', '').startswith(R.node(spec, '')) and 'mesh' in node:
            points[node['name']] = np.concatenate([np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
                                                   for p in doc['meshes'][node['mesh']]['primitives']])
    metre = flight['display_extent_m'] / flight['measured_extent_m']
    return folder, spec, flight, doc, points, metre


def posed(doc, spec, moves):
    """{gear node: its matrix in the scene} with every move put after its translation, as gear_pose.js does."""
    out = {}

    def visit(index, up):
        node = doc['nodes'][index]
        world = up @ node_matrix(node) @ moves.get(node.get('name'), np.eye(4))
        out[node.get('name')] = world
        for child in node.get('children', []):
            visit(child, world)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']:
        visit(root, np.eye(4))
    return {name: m for name, m in out.items() if str(name).startswith(R.node(spec, ''))}


def test_the_record_names_the_nodes_and_each_stands_on_its_pivot(aircraft):
    _, spec, flight, doc, points, _ = aircraft
    assert flight['landing_gear'] == R.record(spec)
    worlds = posed(doc, spec, {})
    assert set(worlds) == {R.node(spec, key) for key in R.tree(spec)}
    for key, pivot in R.pivots(spec).items():
        world = worlds[R.node(spec, key)]
        assert np.allclose(world[:3, :3], np.eye(3)) and np.allclose(world[:3, 3], pivot, atol=1e-6), key
    assert set(points) == set(worlds) - {R.node(spec, 'nose_steer')}, 'every piece is drawn; the steering collar is round and stays'
    assert sum(len(doc['meshes'][node['mesh']]['primitives']) for node in doc['nodes'] if node.get('name') in points) <= 15


@pytest.mark.parametrize('share,steer,roll', [(0, 0, 0), ('static', 0, 0), ('static', 0, 77), ('static', 20, 30), ('static', -20, 200), (1, 0, 10)])
def test_three_wheels_stand_on_the_ground_however_the_gear_is_pressed(aircraft, share, steer, roll):
    _, spec, flight, doc, points, metre = aircraft
    share = spec['static'] / spec['max'] if share == 'static' else share
    moves, drop = R.moves(flight['landing_gear'], share, steer, roll)
    assert drop == pytest.approx(share * spec['max'], abs=2e-5)
    worlds = posed(doc, spec, moves)
    for key in ('main_R_wheel', 'main_L_wheel', 'nose_wheel'):
        m, p = worlds[R.node(spec, key)], points[R.node(spec, key)]
        low = (p @ m[:3, :3].T + m[:3, 3])[:, 1].min() - drop
        lean = .012 if steer and spec['nose_strut'][1] < .999 and key == 'nose_wheel' else .002      # a raked leg tips its wheel
        assert abs(low) * metre < lean, f'{key} is {low * metre * 1000:.1f} mm off the ground'


def test_what_moves_stays_joined(aircraft):
    _, spec, flight, doc, _, metre = aircraft
    legs = {leg['name']: leg for leg in flight['landing_gear']['legs']}
    upper, lower, elbow = map(np.asarray, spec['links'])
    for share in (0, .4, 1):
        moves, _ = R.moves(flight['landing_gear'], share, steer=30)
        at = posed(doc, spec, moves)
        ends = [(at[R.node(spec, key)] @ [*(elbow - pin), 1])[:3] for key, pin in (('nose_link_upper', upper), ('nose_link_lower', lower))]
        assert np.linalg.norm(ends[0] - ends[1]) * metre < 1e-3, 'the torque links share their elbow'
        if 'leaf' in spec:
            root, foot = map(np.asarray, spec['leaf'])
            rise = (at[R.node(spec, 'main_R_leg')] @ [*(foot - root), 1])[1] - foot[1]
            assert rise == pytest.approx(share * spec['max'], abs=2e-5), 'the leaf follows its wheel'
    # rolling forward, the top of the wheel goes to the nose; steered by a positive angle the leg points to port
    moves, _ = R.moves(flight['landing_gear'], 0, 20, 10)
    assert (moves[legs['nose']['wheels'][0]['node']] @ [0, 1, 0, 1])[0] > .1
    assert (moves[legs['nose']['steer']['node']] @ [1, 0, 0, 1])[2] < -.3


def test_a_rolling_wheel_is_seen_to_roll(aircraft):
    """Its bolts, valve or slip marks stand elsewhere after a part of a turn."""
    _, spec, _, _, points, _ = aircraft
    for key in ('main_R_wheel', 'nose_wheel'):
        p = points[R.node(spec, key)]
        spots = lambda q: {tuple(v) for v in np.round(q, 3)}  # noqa: E731
        assert len(spots(p @ R.turn((0, 0, 1), 20)[:3, :3].T) - spots(p)) > 100


def test_far_models_keep_a_gear_of_one_piece(aircraft):
    folder, spec, flight, _, _, _ = aircraft
    for level in ('distant_path', 'compact_path'):
        if level in flight:
            far, _ = read_glb(folder / flight[level])
            assert not any(node.get('name', '').startswith(R.node(spec, '')) for node in far['nodes'])
