"""The KP-2A's seats and cockpit transplanted into the other UAM cabins (build_realistic_cabins.py, 2026-11-23: "only the
KP-2A is realistic; bring what was made real over to the others")."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_realistic_cabins as tool  # noqa: E402
from build_uam_cabins import LAYOUTS  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402


def published():
    out = []
    for asset_id in tool.TARGETS:
        meta = json.loads((tool.LIB / asset_id / 'asset.json').read_bytes())
        if 'realistic_cabin' in meta['flight_visual']:
            out.append(asset_id)
    return out


PUBLISHED = published()


def test_the_x57_and_the_kp2a_are_not_targets():
    """The KP-2A is where the parts come from; the X-57's kit cabin is half the height its seats need (1.5 seat units of
    head room over the pilot against about 3 in the others), so swapping parts would stand them out of the canopy."""
    assert 'kp2a' not in tool.TARGETS and 'x_57' not in tool.TARGETS
    assert set(tool.TARGETS) <= set(LAYOUTS)


@pytest.mark.parametrize('asset_id', PUBLISHED)
def test_a_transplanted_cabin_is_what_its_record_says(asset_id):
    folder = tool.LIB / asset_id
    meta = json.loads((folder / 'asset.json').read_bytes())
    fv = meta['flight_visual']
    raw = (folder / fv['path']).read_bytes()
    assert fv['sha256'] == hashlib.sha256(raw).hexdigest() and fv['bytes'] == len(raw)
    # the Joby's cabin rig is redrawn outside and batched before it is flown (publish_joby_airframe.py, 2026-11-25)
    rig = fv.get('airframe', {}).get('source', fv['path'])
    assert rig == f'flight_{asset_id}_cabin_model.glb'
    if rig != fv['path']:
        assert fv['airframe']['source_sha256'] == hashlib.sha256((folder / rig).read_bytes()).hexdigest()
    record = fv['realistic_cabin']
    assert record['version'] == tool.VERSION
    assert record['seat_top_units'] == pytest.approx(0.62 * LAYOUTS[asset_id]['seat'], abs=1e-4)
    transplant = meta['cockpit']['cockpit_module']['transplant']
    assert len(transplant['kit_screens']) == 3 and transplant['old_dash_box']


@pytest.mark.parametrize('asset_id', PUBLISHED)
def test_the_seats_and_the_cockpit_are_the_kp2a_s_and_the_old_ones_are_gone(asset_id):
    folder = tool.LIB / asset_id
    meta = json.loads((folder / 'asset.json').read_bytes())
    doc, blob = read_glb(folder / meta['flight_visual']['path'])
    nodes = {node.get('name'): node for node in doc['nodes']}
    assert tool.TRANSPLANT in nodes
    for seat in ['Cabin_pilot', *meta['cockpit']['seat_nodes']]:
        upholstery = nodes[seat + '_upholstery']
        assert doc['meshes'][upholstery['mesh']]['name'] == 'Realistic_contoured_seat', seat
    for name in tool.OLD_COCKPIT:
        assert 'mesh' not in nodes.get(name, {}), name
    # nothing of the kit's panel is left in the cabin mesh where the new panel stands
    lo, hi = (np.array(b) for b in meta['cockpit']['cockpit_module']['transplant']['old_dash_box'])
    mats = world_matrices(doc)
    for index, node in enumerate(doc['nodes']):
        if node.get('name') != 'detailed_cabin_20260923' or 'mesh' not in node or index not in mats:
            continue
        m = mats[index]
        for prim in doc['meshes'][node['mesh']]['primitives']:
            p = accessor(doc, blob, prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            tri = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
            centre = p[tri].mean(axis=1)
            assert not np.all((centre >= lo) & (centre <= hi), axis=1).any()


@pytest.mark.parametrize('asset_id', PUBLISHED)
def test_the_pilot_sees_every_display_of_the_new_panel(asset_id):
    """From the design eye, each display's centre is the first thing met: nothing of the cabin or the cockpit module
    stands in front of it (its own glass and bezel lie in its plane)."""
    folder = tool.LIB / asset_id
    meta = json.loads((folder / 'asset.json').read_bytes())
    doc, blob = read_glb(folder / meta['flight_visual']['path'])
    eye = np.array(meta['cockpit']['eye'], float)
    mats = world_matrices(doc)
    tris = []
    for index, m in mats.items():
        node = doc['nodes'][index]
        name = node.get('name', '')
        if 'mesh' not in node or not (name.startswith(('Cockpit_', 'detailed_cabin', 'Cabin_', 'Premium_')) or name == ''):
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if doc['materials'][prim['material']].get('alphaMode') == 'BLEND':
                continue
            p = accessor(doc, blob, prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            tri = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
            tris.append(p[tri])
    tris = np.concatenate(tris)
    for screen in meta['cockpit']['screens']:
        target = np.array(screen['center'], float)
        direction = target - eye
        e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
        h = np.cross(np.broadcast_to(direction, e2.shape), e2)
        det = (e1 * h).sum(axis=1)
        ok = np.abs(det) > 1e-12
        inv = np.divide(1.0, det, out=np.zeros_like(det), where=ok)
        s = eye - tris[:, 0]
        u = inv * (s * h).sum(axis=1)
        q = np.cross(s, e1)
        v = inv * (q * direction).sum(axis=1)
        t = inv * (e2 * q).sum(axis=1)
        hits = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-6) & (t < 0.97)
        assert not hits.any(), (asset_id, screen['id'], float(t[hits].min()))


@pytest.mark.parametrize('asset_id', PUBLISHED)
def test_running_again_does_not_stack_a_second_transplant(asset_id):
    assert tool.build(asset_id) is None
