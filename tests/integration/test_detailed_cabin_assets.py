"""Render asset contracts: original rig and cockpit apertures survive refinement."""
import copy
import hashlib
import shutil
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
from split_rotor_nodes import read_glb, read_accessor
from fit_cabin_floor import drawn, NOT_BODY
from mesh_inside import Shell
import build_detailed_cabins as builder
import build_kp2a_cockpit as cockpit_module


@pytest.fixture(scope='module', params=list(builder.SOURCES))
def cabin(request):
    asset = request.param
    folder = builder.LIB / asset
    meta = json.loads((folder / 'asset.json').read_text(encoding='utf-8'))
    doc, blob = read_glb(folder / builder.SOURCES[asset])
    result, binary = builder.refine(copy.deepcopy(doc), bytearray(blob), meta, asset)
    return asset, meta, doc, blob, result, binary


def test_refinement_is_additive_and_preserves_rig_and_screen_contract(cabin):
    asset, meta, old, blob, doc, binary = cabin
    assert any(n.get('name') == builder.VERSION for n in doc['nodes'])
    assert binary[:len(blob)] == blob
    for key in ('meshes', 'materials', 'accessors', 'bufferViews'):
        assert doc[key][:len(old[key])] == old[key]
    for i, node in enumerate(old['nodes']):
        updated = copy.deepcopy(doc['nodes'][i])
        expected = copy.deepcopy(node)
        # Visual geometry may change, but transforms, names and animation targets cannot.
        for key in ('mesh', 'children'):
            updated.pop(key, None)
            expected.pop(key, None)
        assert updated == expected, (asset, node.get('name'))
    assert doc.get('animations') == old.get('animations')
    assert doc.get('skins') == old.get('skins')
    # The existing floor was fitted to the actual shell, not a rectangular replacement.
    floor = next(i for i, n in enumerate(old['nodes']) if n.get('name') == 'Cabin_floor')
    before = old['meshes'][old['nodes'][floor]['mesh']]['primitives']
    after = doc['meshes'][doc['nodes'][floor]['mesh']]['primitives']
    assert [p['attributes']['POSITION'] for p in after] == [p['attributes']['POSITION'] for p in before]


def test_material_maps_geometry_and_batched_draw_budget(cabin):
    asset, meta, old, blob, doc, binary = cabin
    materials = doc['materials'][len(old['materials']):]
    assert sum('normalTexture' in m for m in materials) >= 4
    assert sum('baseColorTexture' in m.get('pbrMetallicRoughness', {}) for m in materials) >= 4
    assert all(m.get('alphaMode', 'OPAQUE') == 'OPAQUE' for m in materials)
    drawn_old = sum(len(old['meshes'][old['nodes'][i]['mesh']]['primitives']) for i, _ in drawn(old))
    drawn_new = sum(len(doc['meshes'][doc['nodes'][i]['mesh']]['primitives']) for i, _ in drawn(doc))
    assert drawn_new < drawn_old, (asset, drawn_old, drawn_new)
    for mesh in doc['meshes'][len(old['meshes']):]:
        for p in mesh['primitives']:
            a = p['attributes']
            assert {'POSITION', 'NORMAL', 'TEXCOORD_0', 'TANGENT'} <= a.keys()
            v = np.array(read_accessor(doc, binary, a['POSITION']))
            n = np.array(read_accessor(doc, binary, a['NORMAL']))
            uv = np.array(read_accessor(doc, binary, a['TEXCOORD_0']))
            indices = np.array(read_accessor(doc, binary, p['indices'])).ravel()
            assert np.isfinite(v).all() and np.isfinite(uv).all()
            assert len(uv) == len(v) == len(n)
            assert np.allclose(np.linalg.norm(n, axis=1), 1, atol=1e-4)
            tangent = np.array(read_accessor(doc, binary, a['TANGENT']))
            assert np.allclose(np.linalg.norm(tangent[:, :3], axis=1), 1, atol=1e-4)
            assert np.allclose((n*tangent[:, :3]).sum(axis=1), 0, atol=1e-4)
            assert set(tangent[:, 3]) <= {-1, 1}
            assert min(indices) >= 0 and max(indices) < len(v)
            tri = indices.reshape(-1, 3)
            geometric = np.cross(v[tri[:, 1]]-v[tri[:, 0]],v[tri[:, 2]]-v[tri[:, 0]])
            orientation = (geometric*n[tri].mean(axis=1)).sum(axis=1)
            assert np.all(orientation >= -1e-10), (asset,mesh.get('name'),sum(orientation < -1e-10))
    assert len(binary) - len(blob) < 6_000_000


def test_instrument_housing_does_not_extend_forward_of_existing_rack(cabin):
    asset, meta, old, blob, _, _ = cabin
    limits = []
    for i, world in drawn(old):
        node = old['nodes'][i]
        if node.get('name') not in ('Cabin_dashboard', 'Cabin_dashboard_pedestal'):
            continue
        for p in old['meshes'][node['mesh']]['primitives']:
            points = np.array(read_accessor(old, blob, p['attributes']['POSITION']))
            limits.extend((points@world[:3, :3].T+world[:3, 3])[:, 0])
    assert limits
    parts = builder.Furniture()
    materials = {name: i for i, name in enumerate(('panel', 'stitch', 'rubber', 'metal', 'shell'))}
    layout = builder.LAYOUTS[asset]
    builder.dashboard(parts, materials, meta, layout['seat'], layout['floor'])
    maximum = max(np.array(part[0])[:, 0].max() for part in parts.parts.values())
    assert maximum <= max(limits)+1e-6, (asset, maximum, max(limits))


def test_new_static_geometry_does_not_cover_instrument_apertures(cabin):
    asset, meta, old, blob, doc, binary = cabin
    # Cast from the pilot eye at each corner and centre, against new *static* furniture.
    # Seats and moving doors stay separately owned by their existing scene roots.
    eye = np.array(meta['cockpit']['eye'])
    meshes = [m for m in doc['meshes'][len(old['meshes']):] if m.get('name') == builder.VERSION + '_static']
    assert meshes
    for screen in meta['cockpit']['screens']:
        for right, up in ((0, 0), (-.49, -.49), (-.49, .49), (.49, -.49), (.49, .49)):
            point = np.array(screen['center']) + np.array(screen['right']) * screen['width'] * right + np.array(screen['up']) * screen['height'] * up
            direction = point - eye
            for mesh in meshes:
                for p in mesh['primitives']:
                    v = np.array(read_accessor(doc, binary, p['attributes']['POSITION']))
                    indices = np.array(read_accessor(doc, binary, p['indices'])).ravel()
                    tri = v[indices].reshape(-1, 3, 3)
                    if meta['cockpit'].get('cockpit_module'):
                        # A cockpit module (build_kp2a_cockpit.py, or the same module transplanted by
                        # build_realistic_cabins.py) takes this panel out of the flight visual and fits its
                        # own; test_kp2a_cockpit.py and test_realistic_cabins.py check its apertures.
                        box = meta['cockpit']['cockpit_module'].get('transplant', {}).get('old_dash_box') or cockpit_module.OLD_DASH_BOX
                        lo, hi = (np.array(b) for b in box)
                        centre = tri.mean(axis=1)
                        tri = tri[~np.all((centre >= lo) & (centre <= hi), axis=1)]
                    e1, e2 = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
                    h = np.cross(np.broadcast_to(direction, e2.shape), e2)
                    det = (e1 * h).sum(axis=1)
                    good = abs(det) > 1e-10
                    inv = np.divide(1, det, out=np.zeros_like(det), where=good)
                    s = eye - tri[:, 0]
                    u = inv * (s * h).sum(axis=1)
                    q = np.cross(s, e1)
                    vcoord = inv * (q * direction).sum(axis=1)
                    distance = inv * (e2 * q).sum(axis=1)
                    assert not np.any(good & (u >= 0) & (vcoord >= 0) & (u + vcoord <= 1) & (distance > 0) & (distance < .999)), (asset, screen['id'])


def test_lower_instrument_supports_remain_above_actual_nose_skin(cabin):
    asset, meta, old, blob, doc, binary = cabin
    nav = next(p for p in builder.kit_screens(meta) if p['id'] == 'nav')      # the kit's own panel, not the module's
    x, y, _ = nav['center']
    cutoff = y-nav['height']*.65
    skin = []
    for i, world in drawn(old):
        node = old['nodes'][i]
        name = node.get('name', '')
        if name.startswith(('Cabin_', 'Premium_')) or any(t in name.lower() for t in NOT_BODY):
            continue
        for p in old['meshes'][node['mesh']]['primitives']:
            v = np.array(read_accessor(old, blob, p['attributes']['POSITION']))
            v = v@world[:3, :3].T+world[:3, 3]
            ids = np.array(read_accessor(old, blob, p['indices'])).ravel() if 'indices' in p else np.arange(len(v))
            faces = v[ids[:len(ids)//3*3]].reshape(-1, 3, 3)
            skin.append(faces[faces.max(axis=1)[:, 0] > x-nav['height']*.8])
    shell = Shell(skin)
    misses = []
    for mesh in doc['meshes'][len(old['meshes']):]:
        if mesh.get('name') != builder.VERSION+'_static':
            continue
        for p in mesh['primitives']:
            v = np.array(read_accessor(doc, binary, p['attributes']['POSITION']))
            tri = v[np.array(read_accessor(doc, binary, p['indices'])).ravel()].reshape(-1, 3, 3)
            points = np.vstack([v, tri.mean(axis=1)])
            points = points[(points[:, 0] > x-nav['height']*.8) & (points[:, 1] < cutoff)]
            for point in np.unique(np.round(points, 6), axis=0):
                hits = shell.reach(point, 1)
                below = [] if hits is None else hits[hits < cutoff]
                if len(below) and point[1] < max(below)+.001:
                    misses.append((point.tolist(), float(max(below))))
    assert not misses, (asset, len(misses), misses[:3])


def test_rebuild_is_deterministic_and_rejects_unsupported_assets(cabin):
    asset, meta, old, blob, doc, binary = cabin
    repeat, repeat_binary = builder.refine(copy.deepcopy(old), bytearray(blob), meta, asset)
    assert repeat == doc and repeat_binary == binary
    with pytest.raises(ValueError):
        builder.refine(copy.deepcopy(old), bytearray(blob), meta, 'unrelated_asset')


def test_publish_preserves_source_metadata_and_can_be_repeated(tmp_path):
    asset = 'joby_s4'
    source = builder.LIB/asset
    folder = tmp_path/asset
    folder.mkdir()
    for name in ('asset.json',builder.SOURCES[asset]):
        shutil.copy2(source/name,folder/name)
    meta = json.loads((folder/'asset.json').read_text(encoding='utf-8'))
    source_digest = hashlib.sha256((folder/builder.SOURCES[asset]).read_bytes()).hexdigest()
    builder.build(asset,library=tmp_path)
    current = json.loads((folder/'asset.json').read_text(encoding='utf-8'))
    target = folder/current['flight_visual']['path']
    first = target.read_bytes()
    assert current['flight_visual']['bytes'] == len(first)
    assert current['flight_visual']['sha256'] == hashlib.sha256(first).hexdigest()
    for key in ('model','display','rotor_animation','rig','door_animation'):
        assert current.get(key) == meta.get(key)
    for key in ('eye','screens','viewpoints','ground_door','occupant_nodes','seat_nodes'):
        assert current['cockpit'].get(key) == meta['cockpit'].get(key)
    builder.build(asset,library=tmp_path)
    assert target.read_bytes() == first
    assert hashlib.sha256((folder/builder.SOURCES[asset]).read_bytes()).hexdigest() == source_digest
    assert not list(folder.glob('*.tmp'))
