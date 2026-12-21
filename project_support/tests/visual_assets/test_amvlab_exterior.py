"""The AMVLab eVTOL's refined exterior (refine_amvlab_exterior.py, 2026-11-24: "some parts stick out; improve the
propellers and the materials") and the seats lifted onto its hull (build_realistic_cabins.settle_seats).

Since 2026-12-16 the display flies the airframe designed again on this cabin rig (build_amvlab_airframe.py,
test_amvlab_airframe.py); the refined exterior lives on in the cabin rig it is built from, which these tests read."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_realistic_cabins as cabins  # noqa: E402
import refine_amvlab_exterior as tool  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402

META = json.loads((tool.ASSET / 'asset.json').read_bytes())
FLIGHT = META['flight_visual']
pytestmark = pytest.mark.skipif('exterior_refine' not in FLIGHT, reason='the AMVLab exterior is not refined')


RIG = FLIGHT['cabin_refit']['written'] if 'airframe' in FLIGHT else {'path': FLIGHT['path'], 'sha256': FLIGHT['sha256'], 'bytes': FLIGHT['bytes']}


@pytest.fixture(scope='module')
def model():
    return read_glb(tool.ASSET / RIG['path'])


def test_the_record_names_the_published_model(model):
    raw = (tool.ASSET / RIG['path']).read_bytes()
    assert RIG['sha256'] == hashlib.sha256(raw).hexdigest() and RIG['bytes'] == len(raw)
    assert FLIGHT['exterior_refine']['version'] == tool.VERSION
    doc, _ = model
    assert {tool.BLADE, tool.TIP} <= {m.get('name') for m in doc['materials']}
    assert 'KHR_materials_clearcoat' in doc['extensionsUsed']


def test_every_rotor_has_twisted_aerofoil_blades_within_the_original_disc(model):
    doc, blob = model
    nodes = {node.get('name'): node for node in doc['nodes']}
    for entry in FLIGHT['rotors']['nodes']:
        mesh = doc['meshes'][nodes[entry['name']]['mesh']]
        assert mesh['name'] == entry['name'] + '_blades'
        p = np.concatenate([accessor(doc, blob, prim['attributes']['POSITION']) for prim in mesh['primitives']])
        radius = FLIGHT['exterior_refine']['rotors'][entry['name']]['radius_units']
        assert np.hypot(p[:, 0], p[:, 2]).max() <= radius + 1e-4
        # pitched sections stand well off the disc plane near the hub (the flat planks were 0.05 thick)
        assert np.ptp(p[:, 1]) > 0.1


def test_the_drawn_size_is_the_original_s(model):
    """measured_extent_m sets how large the aircraft is drawn: the refinement may not change it."""
    doc, blob = model
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    for index, m in world_matrices(doc).items():
        node = doc['nodes'][index]
        if 'mesh' not in node:
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            p = accessor(doc, blob, prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            lo, hi = np.minimum(lo, p.min(axis=0)), np.maximum(hi, p.max(axis=0))
    assert float((hi - lo).max()) == pytest.approx(FLIGHT['measured_extent_m'], abs=2e-3)


def test_every_spinner_tilts_with_its_rotor(model):
    """Each rotor's hinge carries a spinner; none is left in the fuselage mesh, which does not tilt."""
    doc, _ = model
    for entry in FLIGHT['rotors']['tilt']['nodes']:
        hinge = next(node for node in doc['nodes'] if node.get('name') == entry['name'])
        meshes = [doc['meshes'][doc['nodes'][c]['mesh']]['name'] for c in hinge['children'] if 'mesh' in doc['nodes'][c]]
        assert any('spinner' in name for name in meshes), entry['name']
    assert FLIGHT['exterior_refine']['welded_cone_triangles_removed'] > 0


def test_the_glazing_is_tinted(model):
    doc, _ = model
    glass = next(m for m in doc['materials'] if m.get('name') == tool.GLASS)
    assert glass['pbrMetallicRoughness']['baseColorFactor'] == pytest.approx([0.051, 0.111, 0.168, 0.36])


def test_no_seat_stands_out_of_the_hull(model):
    """The kit's rear rows stood on a floor below the belly where it curves up (2026-11-24): they are lifted onto it."""
    pytest.importorskip('open3d')
    doc, blob = model
    scene = cabins.enclosure(doc, bytearray(blob))
    world = world_matrices(doc)
    if 'cabin_refit' in FLIGHT:
        # three rows of two on a floor raised to where the hull holds them (refit_uam_cabins.py, 2026-12-14)
        assert min(FLIGHT['cabin_refit']['clearance_to_skin_m'].values()) >= 0.008
    else:
        lifted = FLIGHT['realistic_cabin']['seats_lifted_onto_hull']
        assert lifted.get('Cabin_passenger_07', 0) > 0 and lifted.get('Cabin_passenger_08', 0) > 0
    for index, node in enumerate(doc['nodes']):
        if not node.get('name', '').endswith('_upholstery') or 'mesh' not in node:
            continue
        m = world[index]
        p = np.concatenate([accessor(doc, blob, prim['attributes']['POSITION']) for prim in doc['meshes'][node['mesh']]['primitives']])
        out = cabins._outside(scene, p[::3] @ m[:3, :3].T + m[:3, 3], beyond=0.006)
        assert not out.any(), node['name']
