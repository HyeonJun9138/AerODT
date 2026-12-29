"""The landing gear of the NASA reference aircraft and the X-57 as gear_pose.js moves it (trailing_gear.py): on the ground without
load, under the parked weight and at the stop, and the nose wheel steered to both sides."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402

SHELF = ROOT / 'models/visual_assets/aircraft/civilian'
LEGS = ['nasa_lift_cruise', 'nasa_multi_tiltrotor', 'nasa_qsmr', 'nasa_tiltduct_cross', 'nasa_tiltduct_direct', 'nasa_tiltwing', 'x_57']
KEEL, SKIDS = 'nasa_side_by_side', ['nasa_quadrotor_collflap', 'nasa_quadrotor_rpm']


def turn(axis, degrees):
    k = np.array(axis, float) / np.linalg.norm(axis)
    a, m = math.radians(degrees), np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + math.sin(a) * m + (1 - math.cos(a)) * m @ m


class Rig:
    """The near model with its gear posed the way gear_pose.js poses it."""

    def __init__(self, asset):
        self.visual = json.loads((SHELF / asset / 'asset.json').read_text(encoding='utf-8'))['flight_visual']
        self.gear = self.visual['landing_gear']
        self.doc, self.blob = read_glb(SHELF / asset / self.visual['path'])
        self.rest = world_matrices(self.doc)
        self.at = {n.get('name'): i for i, n in enumerate(self.doc['nodes'])}
        self.parent = {c: i for i, n in enumerate(self.doc['nodes']) for c in n.get('children', [])}

    def moving(self):
        for leg in self.gear['legs']:
            yield leg['piston']
            yield from (leg['links'][k] for k in ('upper', 'lower') if 'links' in leg)
            yield from (w['node'] for w in leg['wheels'])
            if 'steer' in leg:
                yield leg['steer']['node']

    def points(self, name):
        (prim,) = self.doc['meshes'][self.doc['nodes'][self.at[name]]['mesh']]['primitives']            # one draw
        return accessor(self.doc, self.blob, prim['attributes']['POSITION']).astype(float)

    def pose(self, stroke, steer=0):
        """({node: world matrix}, how far the body is lowered); stroke(leg) -> compression."""
        moves, drops = {}, []
        for leg in self.gear['legs']:
            c, axis = stroke(leg), np.array(leg['axis'], float) / np.linalg.norm(leg['axis'])
            drops.append(c * axis[1])
            moves[leg['piston']] = np.eye(3), axis * c
            if 'links' in leg:
                table = np.array(leg['links']['table'])
                for column, link in ((1, 'upper'), (2, 'lower')):
                    moves[leg['links'][link]] = turn(leg['links']['axis'], np.interp(c, table[:, 0], table[:, column])), 0
            if 'steer' in leg:
                moves[leg['steer']['node']] = turn(leg['steer']['axis'], steer), 0
        world = {}

        def place(i):
            if i not in world:
                up = self.parent.get(i)
                local = (np.linalg.inv(self.rest[up]) if up is not None else np.eye(4)) @ self.rest[i]
                r, t = moves.get(self.doc['nodes'][i].get('name'), (np.eye(3), 0))
                local[:3, :3], local[:3, 3] = r @ local[:3, :3], local[:3, 3] + t
                world[i] = (place(up) if up is not None else np.eye(4)) @ local
            return world[i]
        return {name: place(self.at[name]) for name in self.moving()}, drops


@pytest.fixture(scope='module', params=LEGS)
def rig(request):
    return Rig(request.param)


def test_three_legs_in_two_entries_and_one_draw_a_part(rig):
    main, nose = rig.gear['legs']
    assert (rig.gear['kind'], main['name'], nose['name']) == ('wheels', 'main', 'nose')
    assert sum('mesh' in rig.doc['nodes'][rig.at[n]] for n in rig.moving()) == (7 if 'links' in nose else 5)      # a leg hidden in the hull shows no links
    names = {'Flight_ground_datum', 'AeroDT_Metric'}
    assert rig.doc['nodes'][rig.parent[rig.at[main['piston']]]]['name'] in names
    for leg in (main, nose):
        assert 0 < leg['static'] < leg['max'] and ('links' not in leg or leg['links']['table'][-1][0] == pytest.approx(leg['max'], abs=2e-5))
    z = rig.points(main['wheels'][0]['node'])[:, 2]
    assert z.min() < -.5 and z.max() > .5 and abs(z.min() + z.max()) < 1e-4                              # a wheel on either side
    assert np.allclose(rig.rest[rig.at[main['piston']]][:3, :3], np.eye(3), atol=1e-6)                    # metres, axes of the aircraft
    hub = [rig.rest[rig.at[leg['wheels'][0]['node']]][0, 3] for leg in (nose, main)]
    assert rig.gear['wheelbase_file'] == pytest.approx(hub[0] - hub[1], abs=1e-3)


@pytest.mark.parametrize('load', ['none', 'static', 'half', 'max'])
@pytest.mark.parametrize('steer', [0, 30, -30])
def test_every_wheel_stays_on_the_deck(rig, load, steer):
    stroke = {'none': lambda leg: 0, 'static': lambda leg: leg['static'], 'half': lambda leg: leg['max'] / 2, 'max': lambda leg: leg['max']}[load]
    most = rig.gear['legs'][1]['steer']['max_deg']
    world, drops = rig.pose(stroke, max(-most, min(most, steer)))
    assert max(drops) - min(drops) < 2e-5                              # the body goes down level
    for leg in rig.gear['legs']:
        (wheel,) = leg['wheels']
        m, p = world[wheel['node']], rig.points(wheel['node'])
        low = (p @ m[:3, :3].T + m[:3, 3])[:, 1].min() - np.mean(drops)
        lean = 0 if leg['name'] == 'main' or not steer else .02     # a raked nose leg leans its wheel as it steers
        assert abs(low) < .0018 + lean, (leg['name'], low)             # the tyre has 36 sides
        assert np.hypot(p[:, 0], p[:, 1]).max() == pytest.approx(wheel['radius'], abs=1e-4)


def test_the_nose_wheel_steers_to_port_for_a_positive_angle(rig):
    nose = rig.gear['legs'][1]
    angle = min(30, nose['steer']['max_deg'])
    world, _ = rig.pose(lambda leg: leg['static'], angle)
    ahead = world[nose['wheels'][0]['node']][:3, :3] @ (1, 0, 0)
    assert nose['steer']['axis'] == nose['axis'] and ahead[2] < -.8 * math.sin(math.radians(angle)) and ahead[0] > .8


def test_the_strut_rod_stays_in_line_with_its_cylinder(rig):
    leg = rig.gear['legs'][0]
    table = np.array(leg['links']['table'])
    assert (np.diff(table[:, 1]) < 0).all()                            # the arm comes up, aft end first
    lean = np.abs(table[:, 1] + table[:, 2])
    assert np.interp(leg['static'], table[:, 0], lean) < 4 and lean.max() < 9


def test_keel_wheels_only_roll():
    rig = Rig(KEEL)
    (leg,) = rig.gear['legs']
    assert (leg['static'], leg['max'], len(leg['wheels'])) == (0, 0, 2) and 'steer' not in leg and 'links' not in leg
    for wheel in leg['wheels']:
        p = rig.points(wheel['node'])
        assert abs(rig.rest[rig.at[wheel['node']]][1, 3] + p[:, 1].min()) < .001
        assert np.hypot(p[:, 0], p[:, 1]).max() == pytest.approx(wheel['radius'], abs=1e-4)


@pytest.mark.parametrize('asset', SKIDS)
def test_skids_have_nothing_to_move(asset):
    assert 'landing_gear' not in json.loads((SHELF / asset / 'asset.json').read_text(encoding='utf-8'))['flight_visual']


@pytest.mark.parametrize('asset', [*LEGS, KEEL])
def test_the_legs_stand_still_in_the_far_and_compact_models(asset):
    v = json.loads((SHELF / asset / 'asset.json').read_text(encoding='utf-8'))['flight_visual']
    for path in (v['distant_path'], v['compact_path']):
        doc, _ = read_glb(SHELF / asset / path)
        assert not any('_gear_' in n.get('name', '') for n in doc['nodes'])
