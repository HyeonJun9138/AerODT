"""The KP-2A cabin is lined (kp2a_cabin_lining.py): no bare black skin inside it, and no view out of its aft end
into the empty tail."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import kp2a_cabin_lining as lining  # noqa: E402
from glb_scene import cast, read_glb, triangles  # noqa: E402

ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a'
META = json.loads((ASSET / 'asset.json').read_text(encoding='utf-8'))


@pytest.fixture(scope='module')
def flight():
    return read_glb(ASSET / META['flight_visual']['path'])


def material(doc, name):
    return next(m for m in doc['materials'] if m.get('name') == name)


def test_no_bare_plastic_skin_is_left_where_the_cabin_can_see_it():
    """Before the lining, the roof, upper walls, doors and sills were the source's black plastic inner skin. The
    unbatched model keeps the node names, so this looks at the body, doors and sills themselves (the nacelle
    fittings use the same plastic)."""
    doc, blob = read_glb(ASSET / 'flight_kp2a_refined_model.glb')
    bare = triangles(doc, blob, lambda node, name: name == lining.BARE and (
        'KP2A_Parts_KP2A_Body' in node or node.startswith(('KP2A_door_panel', 'KP2A_fixed_sill'))))
    assert len(bare) > 0, 'the tail keeps its original panel'
    assert bare[:, :, 0].max(axis=1).max() <= lining.AFT_LIMIT + 1e-6, 'a bare triangle reaches into the cabin'


def test_the_headliner_matches_the_cabin_liner_and_the_bulkhead_is_recorded():
    """Checked in the model before its cabin finish (kp2a_interior_finish.py), which gives both one cloth."""
    doc, _ = read_glb(ASSET / 'flight_kp2a_refined_model.glb')
    headliner = material(doc, lining.HEADLINER)
    liner = material(doc, 'detailed_cabin_20260923_liner')
    assert headliner['pbrMetallicRoughness']['baseColorFactor'] == pytest.approx(
        liner['pbrMetallicRoughness']['baseColorFactor'], abs=0.02)
    record = META['flight_visual']['cabin_lining']
    assert record['version'] == 'kp2a_cabin_lining_20261122'
    assert record['inner_skin']['triangles'] > 400 and record['aft_bulkhead']['triangles'] >= 60
    names = {n.get('name') for n in doc['nodes']}
    assert 'KP2A_cabin_aft_bulkhead' in names


def test_nothing_of_the_tail_can_be_seen_from_the_cabin(flight):
    """Looking aft and up from the seats, the first thing in the way is inside the cabin (the aft wall or the
    bulkhead behind the last seats), never the wing's root or the tail beyond."""
    doc, blob = flight
    solid = triangles(doc, blob, lambda node, name: not name.startswith(('KP2A_rotor', 'KP2A_satin_carbon')))
    near = (solid[:, :, 0].max(axis=1) > -1.2) & (solid[:, :, 0].min(axis=1) < 1.5) & (np.abs(solid[:, :, 2]).min(axis=1) < 0.7)
    solid = solid[near]
    for eye in ((0.7, 1.15, 0.0), (0.2, 1.1, 0.25), (1.2, 1.1, -0.3)):
        for yaw in range(150, 211, 10):
            for pitch in range(-10, 56, 5):
                a, p = math.radians(yaw), math.radians(pitch)
                direction = np.array([math.cos(a) * math.cos(p), math.sin(p), math.sin(a) * math.cos(p)])
                hit = cast(solid, eye, direction)
                assert np.isfinite(hit), (eye, yaw, pitch)
                assert eye[0] + direction[0] * hit >= lining.BULKHEAD_X - 0.03, (eye, yaw, pitch, hit)


def test_the_distant_model_leaves_the_headliner_out():
    """The headliner is seen only through the glazing: the distant model's draw budget goes to the exterior."""
    doc, _ = read_glb(ASSET / META['flight_visual']['distant_path'])
    assert not [m.get('name') for m in doc['materials'] if (m.get('name') or '').startswith(('KP2A_cabin_', lining.HEADLINER))]
