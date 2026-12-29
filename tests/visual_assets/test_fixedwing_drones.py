"""The fixed-wing drones and the parcel quadcopter: builds that repeat, budgets, propellers that pull the right way."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tools/visual_assets')]

import build_fixedwing_drones as builder  # noqa: E402
from drone_fixedwing_spec import SPECS  # noqa: E402
from glb_scene import accessor, read_glb  # noqa: E402

CIVIL = ROOT / 'models/visual_assets/aircraft/civilian'
FILES = {name: CIVIL / (f'drone_{name}/model.glb' if name != 'amvlab' else 'amvlab_drone/refined_model.glb') for name in SPECS}


@pytest.mark.parametrize('name', SPECS)
def test_the_pinned_parts_give_the_published_bytes(name):
    home = FILES[name].parent
    assert builder.assemble(name, home / 'source/parts.glb') == FILES[name].read_bytes()
    if name == 'amvlab':
        assert builder.assemble(name, home / 'source/parts_far.glb', far=True) == (home / 'model.glb').read_bytes()


@pytest.mark.parametrize('name', SPECS)
def test_budget(name):
    size = builder.shared.count(FILES[name])
    # one draw for each part that turns: the lift and pusher aircraft has ten panels and rods beside five propellers
    draws = 17 + len(SPECS[name].get('movers', ()))
    assert size['triangles'] <= 90_000 and size['draws'] <= max(20, draws) and size['bytes'] < 3_100_000


@pytest.mark.parametrize('name', SPECS)
def test_blades_are_pitched_to_push_along_their_shaft(name):
    doc, blob = read_glb(FILES[name])
    for node, _, turn, _, axis, radius in SPECS[name]['rotors']:
        a = 'xyz'.index(axis)
        u, v = (a + 1) % 3, (a + 2) % 3
        mesh = doc['meshes'][next(n for n in doc['nodes'] if n['name'] == node)['mesh']]
        p = np.vstack([accessor(doc, blob, q['attributes']['POSITION']) for q in mesh['primitives']
                       if doc['materials'][q['material']]['name'] == 'Propeller'])
        r = np.hypot(p[:, u], p[:, v])
        assert r.max() == pytest.approx(radius, abs=1e-4)
        mid = (r > .45 * radius) & (r < .6 * radius)
        angle = np.arctan2(p[mid, v], p[mid, u])
        middle = np.angle(np.mean(np.exp(2j * angle))) / 2
        lead = np.angle(np.exp(2j * (angle - middle))) / 2
        assert np.polyfit(lead, p[mid, a], 1)[0] * turn > 0, node


FLOWN = [name for name in SPECS if 'movers' in SPECS[name]]


class Panels:
    """The published model with its panels turned, as the display turns them: each node about its recorded axis."""

    def __init__(self, name):
        self.doc, self.blob = read_glb(FILES[name])
        self.record = json.loads((FILES[name].parent / 'asset.json').read_text(encoding='utf-8'))['moving_parts']
        self.parts = {part['name']: part for part in self.record['control_surfaces']['nodes']}
        self.nodes = {node['name']: node for node in self.doc['nodes']}
        self.parent = {self.doc['nodes'][child]['name']: node['name'] for node in self.doc['nodes'] for child in node.get('children', ())}

    def matrix(self, name, angles):
        out = np.eye(4)
        out[:3, 3] = self.nodes[name].get('translation', (0, 0, 0))
        if name in self.parts:
            angle = np.radians(angles.get(self.parts[name]['channel'], 0))
            x, y, z = np.array(self.parts[name]['axis']) / np.linalg.norm(self.parts[name]['axis'])
            K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
            out[:3, :3] = np.eye(3) + np.sin(angle) * K + (1 - np.cos(angle)) * K @ K
        return self.matrix(self.parent[name], angles) @ out if name in self.parent else out

    def points(self, name, angles=None):
        prims = self.doc['meshes'][self.nodes[name]['mesh']]['primitives']
        assert len(prims) == 1 and self.doc['materials'][prims[0]['material']]['name'] == 'Drone atlas', name
        p = accessor(self.doc, self.blob, prims[0]['attributes']['POSITION'])
        m = self.matrix(name, angles or {})
        return p @ m[:3, :3].T + m[:3, 3]


@pytest.mark.parametrize('name', FLOWN)
def test_every_part_that_turns_is_a_node_on_its_hinge(name):
    model = Panels(name)
    assert list(model.parts) == [part[0] for part in SPECS[name]['movers']]
    assert {part.split('_')[1] for part in model.parts} >= {'AILERON', 'ELEVATOR', 'RUDDER'}
    pivots = {part: np.array(at, float) for part, _, at, *_ in SPECS[name]['movers']}
    for part, parent, at, axis, channel in SPECS[name]['movers']:
        assert model.parent[part] == (parent or model.doc['nodes'][0]['name'])
        assert model.matrix(part, {})[:3, 3] == pytest.approx(at, abs=2e-5), part
        assert model.parts[part]['axis'] == list(axis) and model.parts[part]['channel'] == channel
        assert np.linalg.norm(axis) == pytest.approx(1, abs=2e-6)
        if channel == 'wheels' or part.endswith(('_ROD', '_STEER')):
            continue
        # The hinge line runs inside the panel's rounded nose, over its whole span: at both ends it is as far from the foremost skin.
        p = model.points(part) - pivots[part]
        along = p @ axis
        ahead = np.array([0, 0, 1]) - axis[2] * np.array(axis)
        chord = p @ (ahead / np.linalg.norm(ahead))
        assert along.min() < -.03 and along.max() > .03, part
        for end in (along < along.min() + .3 * np.ptp(along), along > along.max() - .3 * np.ptp(along)):
            assert 0 < chord[end].max() < .012 and chord[end].min() < -.02, part


@pytest.mark.parametrize('name', FLOWN)
def test_a_positive_angle_puts_the_trailing_edge_down_and_the_rudder_to_starboard(name):
    model = Panels(name)
    for part, _, _, _, channel in SPECS[name]['movers']:
        if part.endswith('_ROD') or channel == 'wheels':
            continue
        rest, moved = model.points(part), model.points(part, {channel: 15})
        back = rest[:, 2] < rest[:, 2].min() + .01 if not part.endswith('_STEER') else rest[:, 2] > rest[:, 2].max() - .01
        shift = (moved - rest)[back].mean(axis=0)
        way = -shift[0] if channel == 'rudder' else -shift[1]
        assert way > .004, part                                        # starboard is -X; the nose wheel's front goes there too


@pytest.mark.parametrize('name', FLOWN)
def test_the_pushrods_stay_in_their_horns_and_only_shift(name):
    model = Panels(name)
    rods = [part for part in SPECS[name]['movers'] if part[0].endswith('_ROD')]
    assert len(rods) == {'vtol_pusher': 5}.get(name, 4)
    for rod, panel, hole, axis, channel in rods:
        for angle in (-20, 20):
            at = np.array([*hole, 1.])
            turn = lambda part: model.matrix(part, {channel: angle}) @ np.linalg.inv(model.matrix(part, {}))
            assert (turn(rod) @ at)[:3] == pytest.approx((turn(panel) @ at)[:3], abs=1e-6), 'the rod end is where the horn is'
            assert turn(rod)[:3, :3] == pytest.approx(np.eye(3), abs=1e-6), 'the rod does not swing'
            assert np.linalg.norm((turn(rod) @ at)[:3] - hole) < .012


def test_the_trainer_rolls_and_steers_on_its_own_wheels():
    model = Panels('high_wing')
    gear = model.record['landing_gear']
    floor = min(model.points(name)[:, 1].min() for name in ('DRONE_WHEELS', 'DRONE_NOSE_WHEEL'))
    assert floor == pytest.approx(-SPECS['high_wing']['clearance'], abs=2e-4)
    assert model.parent['DRONE_NOSE_WHEEL'] == 'DRONE_NOSE_STEER'
    for leg in gear['legs']:
        wheel = leg['wheels'][0]
        p = model.points(wheel['node'])
        centre = model.matrix(wheel['node'], {})[:3, 3]
        assert np.hypot(*(p - centre)[:, 1:].T).max() == pytest.approx(wheel['radius'], abs=4e-4)
        top = centre + [0, wheel['radius'], 0]
        moved = model.matrix(wheel['node'], {'wheels': 10}) @ np.linalg.inv(model.matrix(wheel['node'], {})) @ [*top, 1]
        assert moved[2] > top[2] + .005, 'a positive angle rolls forward'


def test_the_traffic_draws_the_parcel_drone_in_one_call_nose_x():
    home = CIVIL / 'amvlab_drone'
    record = json.loads((home / 'asset.json').read_text(encoding='utf-8'))
    size = builder.shared.count(home / 'model.glb')
    assert size['draws'] == 1 and size['triangles'] < 8_000 and size['bytes'] < 350_000
    assert record['display']['forward_axis'] == '+X' and record['display']['reference_extent_m'] == pytest.approx(.8236, rel=.002)
    for key in ('model', 'library_first'):
        raw = (home / record[key]['path']).read_bytes()
        assert (len(raw), hashlib.sha256(raw).hexdigest()) == (record[key]['bytes'], record[key]['sha256'])
    assert 'CC-BY' not in json.dumps(record) + (home / 'attribution.txt').read_text(encoding='utf-8')
