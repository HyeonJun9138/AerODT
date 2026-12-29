"""The X-57 as it is drawn: the published files are what the builder makes, and the shape stands on the recorded rig."""
from __future__ import annotations

import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import glb_scene  # noqa: E402

FOLDER = ROOT / 'models/visual_assets/aircraft/civilian/x_57'
RECORD = json.loads((FOLDER / 'asset.json').read_text(encoding='utf-8'))
VISUAL = RECORD['flight_visual']
FILES = {'near': 'path', 'far': 'distant_path', 'compact': 'compact_path'}


class Model:
    def __init__(self, key):
        self.doc, self.blob = glb_scene.read_glb(FOLDER / VISUAL[FILES[key]])
        self.world = glb_scene.world_matrices(self.doc)
        self.nodes = self.doc['nodes']
        self.index = {n.get('name'): i for i, n in enumerate(self.nodes)}
        self.parent = {c: i for i, n in enumerate(self.nodes) for c in n.get('children', [])}

    def line(self, i):
        while i is not None:
            yield self.nodes[i].get('name', '')
            i = self.parent.get(i)

    def points(self, i):
        out = []
        for p in self.doc['meshes'][self.nodes[i]['mesh']]['primitives']:
            v = np.asarray(glb_scene.accessor(self.doc, self.blob, p['attributes']['POSITION']), float)
            out.append((np.c_[v, np.ones(len(v))] @ self.world[i].T)[:, :3])
        return np.concatenate(out)

    def cloud(self, keep):
        return np.concatenate([self.points(i) for i, n in enumerate(self.nodes) if 'mesh' in n and keep(set(self.line(i)))])


@pytest.fixture(scope='module')
def models():
    return {key: Model(key) for key in FILES}


def test_the_library_holds_what_the_builder_makes():
    result = subprocess.run([sys.executable, str(ROOT / 'tools/visual_assets/build_x57_airframe.py'), '--check'], capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr


def test_the_source_data_and_the_first_flight_model_are_untouched():
    sha = lambda name: hashlib.sha256((FOLDER / name).read_bytes()).hexdigest()
    assert sha('model.glb') == RECORD['model']['sha256'] == 'f7e36ef23425ab2aae808a2f19883b8d52a5c8b46fb7d92deb3449431f04333a'
    assert sha('flight_model.glb') == 'be318580d49605c1ce00925c9e2678d2e42a7f4e3264c08bdcfa468efab45f81'


@pytest.mark.parametrize('key,megabytes,draws,triangles', [('near', 6.0, 75, 220_000), ('far', .45, 19, 25_000), ('compact', .2, 17, 6_000)])
def test_each_level_stays_within_its_budget(models, key, megabytes, draws, triangles):
    doc = models[key].doc
    drawn = [p for n in doc['nodes'] if 'mesh' in n for p in doc['meshes'][n['mesh']]['primitives']]
    assert (FOLDER / VISUAL[FILES[key]]).stat().st_size < megabytes * 1e6
    assert len(drawn) <= draws
    assert sum(doc['accessors'][p['indices']]['count'] // 3 for p in drawn) <= triangles
    assert not doc.get('extensionsRequired')


@pytest.mark.parametrize('key', FILES)
def test_size_ground_line_and_pivots_are_the_recorded_ones(models, key):
    m = models[key]
    cloud = m.cloud(lambda line: 'AeroDT_Cabin' not in line)
    span = np.ptp(cloud[:, 2])
    if key == 'near':
        assert [*cloud.min(0), *cloud.max(0)] == pytest.approx([-4.350027, 0, -5.493871, 4.350027, 2.34, 5.493871], abs=2e-5)
    else:                                       # the light levels carry the sweep's outer polygon in the blade mesh
        assert VISUAL['measured_extent_m'] - 2e-3 < span < VISUAL['measured_extent_m'] + .2
    assert abs(cloud[:, 1].min()) < (4e-3 if key == 'compact' else 2e-3)
    assert np.ptp(cloud[:, 0]) < 8.75 and cloud[:, 1].max() < 2.35
    for i, z in ((1, -4.8191), (2, 4.8191)):
        assert m.world[m.index[f'X57_tip_hinge_{i}']][:3, 3] == pytest.approx([.8199, 1.2328, z], abs=2e-4)
        assert m.world[m.index[f'X57_tip_rotor_{i}']][:3, 3] == pytest.approx([1.4219, 1.2328, z], abs=2e-4)
    for part in VISUAL['rotors']['nodes']:
        assert {part['name'], part['blade_node'], part['blur_node']} <= set(m.index)


def test_leading_edges_meet_the_air(models):
    """Seen along the shaft, a blade's front edge is the one that leads in the recorded turn; the shaft is local -x."""
    m = models['near']
    for part in VISUAL['rotors']['nodes']:
        at = m.world[m.index[part['name']]][:3, 3]
        v = m.points(m.index[part['blade_node']]) - at
        angle = np.arctan2(v[:, 2], v[:, 1])
        radius = np.hypot(v[:, 1], v[:, 2])
        blades = 3 if '_tip_' in part['name'] else 5
        ring = np.abs(radius / radius.max() - .7) < .12
        phase = np.angle(np.exp(1j * blades * angle[ring])) / blades
        phase = np.angle(np.exp(1j * blades * (phase - np.angle(np.exp(1j * blades * phase).mean()) / blades))) / blades
        ahead = np.polyfit(phase, v[ring, 0], 1)[0]            # which way round the forward (+x) edge lies
        # recorded turn +1 is world rotation -1 about +x, and a rotation of +1 about +x carries +y towards +z
        assert np.sign(ahead) == -part['turn'], part['name']


def test_the_tip_nacelle_clears_the_wing_at_every_tilt(models):
    m = models['near']
    for i in (1, 2):
        name = f'X57_tip_hinge_{i}'
        hinge = m.world[m.index[name]][:3, 3]
        side = math.copysign(1, hinge[2])
        nacelle = m.cloud(lambda line: name in line and f'X57_tip_rotor_{i}' not in line) - hinge
        wing = m.cloud(lambda line: name not in line and 'AeroDT_Cabin' not in line)
        wing = wing[wing[:, 2] * side > 4.3] - hinge
        radius = np.hypot(nacelle[:, 1], nacelle[:, 2])
        outer = nacelle[:, 2] * side > 0                       # the half without the trunnion boss
        stations = np.arange(-.9, .56, .02)
        profile = [radius[outer & (abs(nacelle[:, 0] - x) < .03)].max(initial=0) for x in stations]
        for tilt in range(0, 91, 5):
            c, s = math.cos(math.radians(90 - tilt)), math.sin(math.radians(90 - tilt))
            x, y = wing[:, 0] * c + wing[:, 1] * s, wing[:, 1] * c - wing[:, 0] * s
            gap = np.hypot(y, wing[:, 2]) - np.interp(x, stations, profile, left=0, right=0)
            assert gap[(x > -.9) & (x < .54)].min(initial=1) > .02, (name, tilt)


def open_view(eye, target, tris):
    ray = target - eye
    a, e1, e2 = tris[:, 0], tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    h = np.cross(ray, e2)
    det = (e1 * h).sum(1)
    ok = abs(det) > 1e-12
    inv = 1 / np.where(ok, det, 1)
    s = eye - a
    q = np.cross(s, e1)
    u, v, t = (s * h).sum(1) * inv, (q * ray).sum(1) * inv, (e2 * q).sum(1) * inv
    return not (ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > .02) & (t < .985)).any()


def test_the_pilot_sees_all_of_every_recorded_display(models):
    m = models['near']
    inside = [i for i, n in enumerate(m.nodes) if 'mesh' in n and 'AeroDT_Cabin' in set(m.line(i))]
    tris = []
    for i in inside:
        if any('occupant' in name.lower() for name in m.line(i)):
            continue
        for p in m.doc['meshes'][m.nodes[i]['mesh']]['primitives']:
            v = np.asarray(glb_scene.accessor(m.doc, m.blob, p['attributes']['POSITION']), float)
            v = (np.c_[v, np.ones(len(v))] @ m.world[i].T)[:, :3]
            tris.append(v[np.asarray(glb_scene.accessor(m.doc, m.blob, p['indices'])).astype(int).reshape(-1, 3)])
    tris = np.concatenate(tris)
    eye = np.array(RECORD['cockpit']['eye'])
    assert len(RECORD['cockpit']['screens']) == 3
    for display in RECORD['cockpit']['screens']:
        target = np.array(display['center'])
        half = np.array(display['right']) * display['width'] * .48, np.array(display['up']) * display['height'] * .48
        for across, along in ((0, 0), (-1, -1), (1, -1), (1, 1), (-1, 1)):
            assert open_view(eye, target + across * half[0] + along * half[1], tris), (display['id'], across, along)
