"""The luggage passengers carry on the deck (build_luggage.py): what the manifest promises about each file, the sizes
of the items as sold, the grip lying on the handle that the hand holds, the wheels of a pulled case on the floor,
the triangle and byte budgets, and that building again gives the same bytes."""
from __future__ import annotations

import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_luggage as luggage  # noqa: E402

FOLDER = luggage.OUT
MANIFEST = json.loads((FOLDER / 'manifest.json').read_bytes())
ITEMS = sorted(MANIFEST['items'])
COMPONENT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
# what was asked for: [width, depth, height] of the item as sold (m), and how it is carried
NOMINAL = {'carrier_cabin': ((0.40, 0.23, 0.55), 'pull'), 'carrier_large': ((0.46, 0.28, 0.68), 'pull'),
           'duffel': ((0.50, 0.26, 0.28), 'hand'), 'briefcase': ((0.42, 0.11, 0.31), 'hand'),
           'shopping_bag': ((0.32, 0.12, 0.38), 'hand')}
VARIANTS = {'carrier_cabin': {'graphite', 'silver', 'navy', 'coral'}, 'carrier_large': 2, 'duffel': 2, 'shopping_bag': 2}
SIZE_TOLERANCE_M = 0.02
GRIP_NEAR_M = 0.03


def kind_of(name):
    return next(k for k in sorted(NOMINAL, key=len, reverse=True) if name == k or name.startswith(k + '_'))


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


def geometry(name):
    doc, blob = read_glb(FOLDER / MANIFEST['items'][name]['file'])
    positions, faces = [], []
    for primitive in doc['meshes'][0]['primitives']:
        positions.append(values(doc, blob, primitive['attributes']['POSITION']).astype(float))
        faces.append(values(doc, blob, primitive['indices']).reshape(-1, 3).astype(int))
    return doc, np.vstack(positions), np.vstack(faces)


def test_manifest_lists_every_item_with_its_file():
    assert MANIFEST['schema_version'] == 1
    assert set(ITEMS) == set(luggage.ITEMS)
    on_disk = {p.name for p in FOLDER.glob('*.glb')}
    assert on_disk == {MANIFEST['items'][n]['file'] for n in ITEMS}
    for name in ITEMS:
        entry = MANIFEST['items'][name]
        raw = (FOLDER / entry['file']).read_bytes()
        assert entry['file'] == f'{name}.glb'
        assert entry['bytes'] == len(raw)
        assert entry['sha256'] == hashlib.sha256(raw).hexdigest()
        _, _, faces = geometry(name)
        assert entry['triangles'] == len(faces)
        assert entry['carry'] in ('pull', 'hand', 'shoulder')
        assert entry['carry'] == NOMINAL[kind_of(name)][1]
        for key in ('size_m', 'body_m', 'grip_m'):
            assert len(entry[key]) == 3, (name, key)
        if entry['carry'] == 'pull':
            assert len(entry['wheel_contact_m']) == 3


def test_every_kind_and_its_colours_are_there():
    for kind, want in VARIANTS.items():
        colours = {n[len(kind) + 1:] for n in ITEMS if kind_of(n) == kind}
        if isinstance(want, set):
            assert want <= colours, kind
        else:
            assert len(colours) >= want, kind
        hexes = {MANIFEST['items'][f'{kind}_{c}']['colour'] for c in colours}
        assert len(hexes) == len(colours), f'{kind}: two variants share a colour'
    assert 'briefcase' in ITEMS


@pytest.mark.parametrize('name', ITEMS)
def test_size_matches_the_model_and_the_item_as_sold(name):
    entry = MANIFEST['items'][name]
    doc, positions, _ = geometry(name)
    lo, hi = positions.min(axis=0), positions.max(axis=0)
    accessor = doc['accessors'][doc['meshes'][0]['primitives'][0]['attributes']['POSITION']]
    assert np.allclose(accessor['min'], lo, atol=1e-6) and np.allclose(accessor['max'], hi, atol=1e-6)
    # size_m is the model as built: [x, z, y]
    assert np.allclose(entry['size_m'], [hi[0] - lo[0], hi[2] - lo[2], hi[1] - lo[1]], atol=0.002)
    width, depth, height = NOMINAL[kind_of(name)][0]
    assert np.allclose(entry['body_m'], (width, depth, height), atol=SIZE_TOLERANCE_M)
    if entry['carry'] == 'pull':
        # upright on the floor, centred on its footprint; width along x, depth along z
        assert abs(lo[1]) < 1e-3
        assert abs(hi[0] - lo[0] - width) <= 0.035 and abs(hi[2] - lo[2] - depth) <= SIZE_TOLERANCE_M   # x: + side handle
        assert abs(lo[2] + hi[2]) < 0.01
        # the case itself (wheels and shell, out beyond the handle tubes and grip): floor to top of shell
        body = positions[np.abs(positions[:, 0]) > 0.7 * width / 2]
        assert abs(body[:, 1].max() - height) <= SIZE_TOLERANCE_M
        shell = positions[(positions[:, 1] > 0.3 * height) & (positions[:, 1] < 0.9 * height)]
        assert abs(np.percentile(shell[:, 0], 99.5) - np.percentile(shell[:, 0], 0.5) - width) <= SIZE_TOLERANCE_M + 0.01
    else:
        # hangs below the grip at the origin; its long side along z, broad faces to +/-x
        assert hi[1] < 0.05 and lo[1] < -height
        assert abs(hi[2] - lo[2] - width) <= SIZE_TOLERANCE_M
        assert abs(hi[0] - lo[0] - depth) <= 0.03                          # rope loops / handles stand off a little
        ends = positions[np.abs(positions[:, 2]) > 0.6 * width / 2]        # past the handles: the bag alone
        assert abs(ends[:, 1].max() - ends[:, 1].min() - height) <= SIZE_TOLERANCE_M
        assert abs(entry['hang_m'] + lo[1]) < 0.002


@pytest.mark.parametrize('name', ITEMS)
def test_grip_is_on_the_handle(name):
    entry = MANIFEST['items'][name]
    _, positions, _ = geometry(name)
    grip = np.array(entry['grip_m'])
    assert np.linalg.norm(positions - grip, axis=1).min() <= GRIP_NEAR_M
    if entry['carry'] == 'hand':
        assert np.allclose(grip, 0.0)
        # nothing of the bag above the hand but the handle itself
        assert positions[:, 1].max() < 0.03
    else:
        # the grip is the top of the model, above the middle of the footprint
        assert abs(grip[0]) < 1e-6 and positions[:, 1].max() - grip[1] < 0.03
        near = positions[np.linalg.norm(positions - grip, axis=1) < 0.05]
        assert len(near) >= 8, 'the grip bar has geometry where the hand closes'


@pytest.mark.parametrize('name', [n for n in ITEMS if MANIFEST['items'][n]['carry'] == 'pull'])
def test_pulled_case_rolls_on_its_wheels(name):
    entry = MANIFEST['items'][name]
    _, positions, _ = geometry(name)
    contact = np.array(entry['wheel_contact_m'])
    assert contact[1] == 0.0 and contact[2] > 0                         # on the floor, on the handle (+Z) side
    bottom = positions[positions[:, 1] < 0.004]
    assert len(bottom) and np.abs(bottom[:, 2] - contact[2]).min() < GRIP_NEAR_M
    # leaning it toward the walker by tilt_deg about the wheels brings the grip to the height the manifest says,
    # within reach of a walking hand (0.75-1.0 m), and nothing else goes through the floor
    r = luggage.furniture.rot(pitch=entry['tilt_deg'])
    tilted = (positions - contact) @ r.T + contact
    grip = r @ (np.array(entry['grip_m']) - contact) + contact
    assert abs(grip[1] - entry['grip_height_at_tilt_m']) < 0.002
    assert 0.75 <= grip[1] <= 1.0
    assert grip[2] > contact[2]                                          # the grip comes forward, to the walker
    assert tilted[:, 1].min() > -0.012                                   # only the edge of the rear tyres dips
    assert abs(entry['grip_from_wheels_m'] - np.linalg.norm(np.array(entry['grip_m']) - contact)) < 0.002


@pytest.mark.parametrize('name', ITEMS)
def test_budgets_and_one_material(name):
    entry = MANIFEST['items'][name]
    doc, positions, faces = geometry(name)
    assert entry['triangles'] <= 2500
    assert entry['bytes'] <= 150 * 1024
    assert len(doc['materials']) == 1 and len(doc['meshes']) == 1
    assert faces.max() < len(positions)
    assert not doc.get('extensionsRequired') and not doc.get('animations')


def test_building_again_gives_the_same_bytes(tmp_path):
    luggage.build(tmp_path / 'a')
    for name in ITEMS:
        entry = MANIFEST['items'][name]
        assert (tmp_path / 'a' / entry['file']).read_bytes() == (FOLDER / entry['file']).read_bytes(), name
    assert (tmp_path / 'a' / 'manifest.json').read_bytes() == (FOLDER / 'manifest.json').read_bytes()
