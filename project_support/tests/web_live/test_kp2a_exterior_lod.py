"""The light exterior must be reproducible without modifying the pilot model."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np


ROOT = Path(__file__).resolve().parents[3]
KP2A = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"
SOURCE = KP2A / "flight_kp2a_batched_model.glb"
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
from build_ground_doors import matrix
from split_rotor_nodes import read_glb


def moving_worlds(document, rig, tilt, phase):
    hinges = {p['name'] for p in rig['tilt']['nodes']}
    shafts = {p['name']: p['turn'] for p in rig['nodes']}
    transforms = {}

    def visit(index, parent):
        node = document['nodes'][index]
        name = node.get('name')
        local = matrix(node)
        if name in hinges:
            c, s = np.cos(np.pi / 2 - tilt), np.sin(np.pi / 2 - tilt)
            local[:3, :3] = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]]) @ local[:3, :3]
        if name in shafts:
            c, s = np.cos(phase * shafts[name]), np.sin(phase * shafts[name])
            local[:3, :3] = local[:3, :3] @ np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
        world = parent @ local
        if name in hinges or name in shafts:
            transforms[name] = world
        for child in node.get('children', []):
            visit(child, world)

    for root in document['scenes'][document.get('scene', 0)]['nodes']:
        visit(root, np.eye(4))
    return transforms


def test_exterior_lod_builder_preserves_source_and_reduces_draws(tmp_path):
    before = hashlib.sha256(SOURCE.read_bytes()).hexdigest()
    output = tmp_path / "exterior.glb"
    result = subprocess.run([
        "node", str(ROOT / "project_support/tools/visual_assets/build_kp2a_exterior_lod.cjs"),
        str(SOURCE), str(output), before,
    ], cwd=ROOT, text=True, capture_output=True, check=True)
    report = json.loads(result.stdout)
    assert report["distant_articulated"] is True
    assert report["primitives"] <= 50
    assert report["triangles"] < 200_000
    assert output.stat().st_size < SOURCE.stat().st_size
    assert hashlib.sha256(SOURCE.read_bytes()).hexdigest() == before
    assert output.read_bytes()[:4] == b"glTF"
    full, _ = read_glb(SOURCE)
    exterior, _ = read_glb(output)
    rig = json.loads((KP2A / 'asset.json').read_bytes())['flight_visual']['rotors']
    for tilt in (0, np.pi / 4, np.pi / 2):
        expected = moving_worlds(full, rig, tilt, .82)
        actual = moving_worlds(exterior, rig, tilt, .82)
        assert len(actual) == 6 and actual.keys() == expected.keys()
        for name in expected:
            np.testing.assert_allclose(actual[name], expected[name], atol=1e-6)
    materials = {m['name'] for m in exterior['materials']}
    assert {'KADA_Logo_restored', 'VIBUM_Logo_restored', 'KP2A_blade_tip_safety_amber'} <= materials
    assert 'KP2A_rotor_motion_blur' in materials
    names = {n.get('name'):n for n in exterior['nodes']}
    for node in rig['nodes']:
        assert node['blade_node'] in names and node['blur_node'] in names
    for mesh in exterior['meshes']:
        for primitive in mesh['primitives']:
            if exterior['materials'][primitive['material']]['name'] in (
                    'KP2A_rotor_motion_blur', 'KP2A_satin_carbon_blade', 'KP2A_blade_tip_safety_amber'):
                assert 'TEXCOORD_1' in primitive['attributes']
    again = tmp_path / "again.glb"
    subprocess.run(["node", str(ROOT / "project_support/tools/visual_assets/build_kp2a_exterior_lod.cjs"),
                    str(SOURCE), str(again), before], cwd=ROOT, check=True, capture_output=True)
    assert hashlib.sha256(again.read_bytes()).hexdigest() == report["sha256"]
