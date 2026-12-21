"""The terminal's furniture (build_terminal_furniture.py): what the manifest promises about each model's file, size
and points, the conventions every model keeps (+Y up, front to +Z, standing on y = 0, centred on its footprint),
the triangle budget, and that building again gives the same bytes."""
from __future__ import annotations

import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_terminal_furniture as furniture  # noqa: E402

FOLDER = furniture.OUT
MANIFEST = json.loads((FOLDER / 'manifest.json').read_bytes())
KINDS = sorted(MANIFEST['kinds'])
COMPONENT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
TOLERANCE_M = 0.03
NEAR_M = 1.0            # how far outside its footprint a point may lie (a queue head, a staff place behind a desk)


def read_glb(path):
    raw = Path(path).read_bytes()
    assert raw[:4] == b'glTF' and struct.unpack('<I', raw[4:8])[0] == 2
    size = struct.unpack('<I', raw[12:16])[0]
    return json.loads(raw[20:20 + size]), raw[20 + size + 8:]


def values(doc, blob, index):
    accessor = doc['accessors'][index]
    view = doc['bufferViews'][accessor['bufferView']]
    dtype, width = COMPONENT[accessor['componentType']], WIDTH[accessor['type']]
    data = np.frombuffer(blob, dtype, accessor['count'] * width, view.get('byteOffset', 0) + accessor.get('byteOffset', 0))
    data = data.reshape(accessor['count'], width) if width > 1 else data
    return data.astype(float) / np.iinfo(dtype).max if accessor.get('normalized') else data


def model(kind):
    doc, blob = read_glb(FOLDER / MANIFEST['kinds'][kind]['file'])
    parts = []
    for primitive in doc['meshes'][0]['primitives']:
        a = primitive['attributes']
        parts.append(dict(material=doc['materials'][primitive['material']], positions=values(doc, blob, a['POSITION']),
                          normals=values(doc, blob, a['NORMAL']), uv=values(doc, blob, a['TEXCOORD_0']) if 'TEXCOORD_0' in a else None,
                          faces=values(doc, blob, primitive['indices']).reshape(-1, 3).astype(int)))
    return doc, parts


def test_manifest_lists_every_kind_with_its_file():
    assert MANIFEST['schema_version'] == 1
    assert set(KINDS) == set(furniture.KINDS)
    for kind in KINDS:
        entry = MANIFEST['kinds'][kind]
        raw = (FOLDER / entry['file']).read_bytes()
        assert entry['file'] == f'{kind}.glb'
        assert entry['bytes'] == len(raw)
        assert entry['sha256'] == hashlib.sha256(raw).hexdigest()
        _, parts = model(kind)
        assert entry['triangles'] == sum(len(p['faces']) for p in parts)
        for key in ('footprint_m', 'height_m', 'service_m', 'queue_dir', 'seats_m', 'staff_m'):
            assert key in entry, (kind, key)
    assert (FOLDER / 'README.md').exists()


@pytest.mark.parametrize('kind', KINDS)
def test_bounds_match_footprint_height_and_stand_on_the_floor(kind):
    entry = MANIFEST['kinds'][kind]
    doc, parts = model(kind)
    positions = np.vstack([p['positions'] for p in parts])
    lo, hi = positions.min(axis=0), positions.max(axis=0)
    # the accessors' own bounds say the same as the vertices
    declared_lo = np.min([doc['accessors'][pr['attributes']['POSITION']]['min'] for pr in doc['meshes'][0]['primitives']], axis=0)
    declared_hi = np.max([doc['accessors'][pr['attributes']['POSITION']]['max'] for pr in doc['meshes'][0]['primitives']], axis=0)
    assert np.allclose(declared_lo, lo, atol=1e-5) and np.allclose(declared_hi, hi, atol=1e-5)
    width, depth = entry['footprint_m']
    assert abs((hi[0] - lo[0]) - width) <= TOLERANCE_M
    assert abs((hi[2] - lo[2]) - depth) <= TOLERANCE_M
    assert abs((hi[1] - lo[1]) - entry['height_m']) <= TOLERANCE_M
    assert abs(lo[1]) <= 0.002, 'feet on y = 0'
    assert abs(lo[0] + hi[0]) / 2 <= TOLERANCE_M and abs(lo[2] + hi[2]) / 2 <= TOLERANCE_M, 'origin at the middle of the footprint'
    # what each kind was asked to be, roughly (the manifest is what is built; this keeps it near the request)
    nominal = furniture.NOMINAL[kind]
    assert abs(width - nominal[0]) <= 0.25 and abs(depth - nominal[1]) <= 0.3 and abs(entry['height_m'] - nominal[2]) <= 0.15


@pytest.mark.parametrize('kind', KINDS)
def test_triangle_budget_and_materials(kind):
    doc, parts = model(kind)
    assert MANIFEST['kinds'][kind]['triangles'] <= 4000
    assert len(doc['meshes']) == 1 and len(doc['materials']) <= 2 and len(parts) <= 2
    solid = doc['materials'][0]
    pbr = solid['pbrMetallicRoughness']
    assert solid.get('alphaMode', 'OPAQUE') == 'OPAQUE'
    assert 0 <= pbr['metallicFactor'] <= 0.6
    assert max(solid.get('emissiveFactor', [0, 0, 0])) <= 0.6
    assert 'COLOR_0' in doc['meshes'][0]['primitives'][0]['attributes']
    for part in parts[1:]:
        assert part['material']['alphaMode'] == 'BLEND' and part['material']['doubleSided'] is True


@pytest.mark.parametrize('kind', KINDS)
def test_faces_turn_the_way_their_normals_say(kind):
    """Cesium culls back faces: every opaque triangle's winding must agree with its vertex normals."""
    _, parts = model(kind)
    for part in parts:
        p, n, f = part['positions'], part['normals'], part['faces']
        geometric = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
        declared = n[f].sum(axis=1)
        assert np.all((geometric * declared).sum(axis=1) > 0)
        assert np.allclose(np.linalg.norm(n, axis=1), 1.0, atol=1e-3)


def lit_normals(kind):
    """Mean normal of the vertices whose finish is lit (screens and signs)."""
    _, parts = model(kind)
    solid = parts[0]
    cell = np.floor(solid['uv'][:, 0] * 8).astype(int) + 8 * np.floor(solid['uv'][:, 1] * 2).astype(int)
    lit = np.isin(cell, list(furniture.GLOWING))
    assert lit.any()
    return solid['normals'][lit].mean(axis=0)


@pytest.mark.parametrize('kind', ['kiosk', 'info_board', 'gate', 'restroom', 'shop'])
def test_front_faces_plus_z(kind):
    """Screens and signs look at the customer: +Z (some lights also face up, none face back or sideways on balance)."""
    n = lit_normals(kind)
    assert n[2] > 0.2 and n[2] > abs(n[0])


def inside(point, entry, margin=NEAR_M):
    w, d = entry['footprint_m']
    return abs(point[0]) <= w / 2 + margin and abs(point[1]) <= d / 2 + margin


@pytest.mark.parametrize('kind', KINDS)
def test_points_lie_in_or_near_the_footprint(kind):
    entry = MANIFEST['kinds'][kind]
    for key in ('service_m', 'staff_m', 'portal_m', 'lane_m', 'belt_end_m'):
        if entry.get(key) is not None:
            assert len(entry[key]) == 2 and inside(entry[key], entry), (key, entry[key])
    for door in entry.get('doors_m', []):
        assert inside(door, entry)
    if entry['queue_dir'] is not None:
        assert entry['service_m'] is not None
        assert math.isclose(math.hypot(*entry['queue_dir']), 1.0, abs_tol=1e-6)
    for x, z, heading in entry['seats_m']:
        assert inside((x, z), entry, 0.0) and 0 <= heading < 360


def test_the_points_each_kind_needs():
    kinds = MANIFEST['kinds']
    for kind in ('kiosk', 'id_check', 'security_lane', 'cafe_counter', 'shop', 'gate', 'restroom', 'entrance', 'exit', 'info_board', 'bin'):
        assert kinds[kind]['service_m'] is not None and kinds[kind]['queue_dir'] is not None, kind
    for kind in ('id_check', 'security_lane', 'cafe_counter', 'shop', 'gate'):
        assert kinds[kind]['staff_m'] is not None, kind
    assert [len(kinds[k]['seats_m']) for k in ('table_set', 'lounge_seats', 'sofa')] == [3, 5, 3]
    assert len(kinds['restroom']['doors_m']) == 2
    # customer in front, staff behind
    assert kinds['kiosk']['service_m'][1] > kinds['kiosk']['footprint_m'][1] / 2 and kinds['kiosk']['queue_dir'] == [0.0, 1.0]
    for kind in ('id_check', 'cafe_counter', 'gate'):
        assert kinds[kind]['staff_m'][1] < 0 < kinds[kind]['service_m'][1], kind
    # beam seats and sofa face +Z; café chairs face the table (the middle of the three)
    assert all(h == 0 for _, _, h in kinds['lounge_seats']['seats_m'] + kinds['sofa']['seats_m'])
    seats = np.array(kinds['table_set']['seats_m'])
    centre = seats[:, :2].mean(axis=0)
    for x, z, heading in seats:
        towards = math.degrees(math.atan2(centre[0] - x, centre[1] - z)) % 360
        assert min(abs(towards - heading), 360 - abs(towards - heading)) < 5


def test_building_again_gives_the_same_bytes(tmp_path):
    furniture.build(tmp_path / 'a')
    furniture.build(tmp_path / 'b')
    names = sorted(p.name for p in (tmp_path / 'a').iterdir())
    assert names == sorted(p.name for p in (tmp_path / 'b').iterdir())
    for name in names:
        assert (tmp_path / 'a' / name).read_bytes() == (tmp_path / 'b' / name).read_bytes(), name
    # and what is in the library is what the tool builds now
    for name in names:
        assert (tmp_path / 'a' / name).read_bytes() == (FOLDER / name).read_bytes(), name


def test_every_finish_is_sampled_inside_its_own_cell():
    """With nearest filtering a texture coordinate on the line between two finishes flickers between them pixel by
    pixel in the display (2026-11-23: the sofa and the seat beams were speckled in VertiSim's terminal). Just either
    side of every coordinate used, both textures must read the same."""
    import io
    import struct
    import json as _json
    import numpy as _np
    from PIL import Image
    folder = Path(__file__).resolve().parents[3] / 'digital_twin/model_library/visual_assets/procedural/terminal_furniture'
    for glb in sorted(folder.glob('*.glb')):
        raw = glb.read_bytes()
        n = struct.unpack('<I', raw[12:16])[0]
        doc, blob = _json.loads(raw[20:20 + n]), raw[20 + n + 8:]
        pictures = []
        for image in doc.get('images', []):
            view = doc['bufferViews'][image['bufferView']]
            pictures.append(_np.asarray(Image.open(io.BytesIO(blob[view['byteOffset']:view['byteOffset'] + view['byteLength']])).convert('RGB')))
        for primitive in doc['meshes'][0]['primitives']:
            if 'TEXCOORD_0' not in primitive['attributes']:
                continue
            accessor = doc['accessors'][primitive['attributes']['TEXCOORD_0']]
            view = doc['bufferViews'][accessor['bufferView']]
            uv = _np.frombuffer(blob, _np.float32, accessor['count'] * 2, view.get('byteOffset', 0) + accessor.get('byteOffset', 0)).reshape(-1, 2)
            for picture in pictures:
                h, w = picture.shape[:2]
                for u, v in _np.unique(_np.round(uv, 5), axis=0):
                    texels = {tuple(picture[min(h - 1, max(0, int(v * h + dv))), min(w - 1, max(0, int(u * w + du)))])
                              for du in (-0.02, 0.02) for dv in (-0.02, 0.02)}
                    assert len(texels) == 1, (glb.name, u, v)
