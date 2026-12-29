"""The airliners and the Global Hawk: published size, the live map's budget, plain glTF, and builds that repeat."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tools/visual_assets')]

import build_airliners as airliners  # noqa: E402
import build_gallery_index as gallery  # noqa: E402
import build_global_hawk as hawk  # noqa: E402
from glb_scene import read_glb  # noqa: E402
from models.visual_catalog import read_visual_catalog  # noqa: E402

# length, span, height over the ground: the types' published figures
PUBLISHED = {'amvlab_a320': (37.57, 35.80, 11.76), 'amvlab_a350': (66.80, 64.75, 17.05), 'amvlab_a380': (72.72, 79.75, 24.09),
             'amvlab_b737': (39.47, 35.79, 12.55), 'amvlab_b787': (56.72, 60.12, 16.92), 'global_hawk': (14.50, 39.90, 4.70)}
FOLDERS = {name: hawk.FOLDER if name == 'global_hawk' else airliners.CIVIL / name for name in PUBLISHED}
FILES = [(name, file) for name in PUBLISHED for file in (airliners.files_of(name) if name != 'global_hawk' else ['model.glb'])]


def record(name):
    return json.loads((FOLDERS[name] / 'asset.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('name, file', FILES)
def test_size_is_the_published_one_with_the_nose_forward(name, file):
    lo, hi = airliners.box_of(FOLDERS[name] / file)
    length, span, height = PUBLISHED[name]
    ground = record(name)['display']['ground_y']
    assert hi[0] - lo[0] == pytest.approx(length, rel=.01)
    assert hi[2] - lo[2] == pytest.approx(span, rel=.01)
    assert hi[1] - ground == pytest.approx(height, rel=.01)
    assert abs(hi[2] + lo[2]) < .02 and ground <= lo[1] + 1e-3
    points = np.concatenate([a['POSITION'] for _, a, _ in airliners.read_parts(FOLDERS[name] / file)])
    assert points[points[:, 1].argmax(), 0] < 0                     # the tail is the highest part and stands behind
    assert abs(points[points[:, 0].argmax(), 2]) < .3               # the nose is the foremost part, on the centre line


@pytest.mark.parametrize('name, file', FILES)
def test_budget_and_plain_gltf(name, file):
    doc, _ = read_glb(FOLDERS[name] / file)
    primitives = [p for m in doc['meshes'] for p in m['primitives']]
    live = (name, file) == ('amvlab_a320', 'model.glb')
    assert len(primitives) == 1 if live else len(primitives) <= 6
    assert airliners.triangles(FOLDERS[name] / file) <= (12_000 if live else 80_000 if name == 'amvlab_a320' else 90_000)
    assert 'extensionsRequired' not in doc and 'extensionsUsed' not in doc
    assert not any(m.get('doubleSided') or m.get('alphaMode', 'OPAQUE') != 'OPAQUE' for m in doc['materials'])
    if live:
        assert (FOLDERS[name] / file).stat().st_size < 500_000


@pytest.mark.parametrize('name', PUBLISHED)
def test_record_tells_what_is_there(name):
    folder, r = FOLDERS[name], record(name)
    pinned = [(r['model']['path'], r['model']), ('thumbnail.jpg', r['thumbnail'])]
    pinned += [(f'source/{k}', v) for k, v in r['conversion']['sources'].items()]
    pinned += [(r['library_first']['path'], r['library_first'])] if 'library_first' in r else []
    for path, said in pinned:
        raw = (folder / path).read_bytes()
        assert (len(raw), hashlib.sha256(raw).hexdigest()) == (said['bytes'], said['sha256']), path
    assert r['validation']['browser_sha256'] == r['model']['sha256']
    lo, hi = airliners.box_of(folder / 'model.glb')
    assert r['display']['reference_extent_m'] == r['display']['browser_measured_extent'] == pytest.approx(float((hi - lo).max()), abs=.001)
    assert r['geometry']['rendered_triangles'] == airliners.triangles(folder / 'model.glb')
    words = (folder / 'attribution.txt').read_text(encoding='utf-8') + json.dumps(r['rights'])
    assert 'own work' in words and 'CC-BY' not in words and 'NASA' not in words


def test_live_traffic_keeps_the_light_file_and_the_library_opens_the_close_one():
    live = next(a for a in read_visual_catalog(ROOT / 'models/visual_assets')['assets'] if a['asset_id'] == 'amvlab_a320')
    assert live['uri'].endswith('/amvlab_a320/model.glb') and 'flight_visual' not in live
    assert live['size_m'] == pytest.approx(37.57, rel=.01)
    entry = gallery.catalogue_entry(FOLDERS['amvlab_a320'], 'aircraft/civilian/amvlab_a320', set())
    assert [(v['id'], v['label']) for v in entry['variants']] == [('refined_model', '정밀 형상'), ('model', '운용 형상')]
    assert entry['forward'] == '+X'


@pytest.mark.parametrize('name, file', [('amvlab_a320', 'model.glb'), ('amvlab_b787', 'model.glb'), ('global_hawk', 'model.glb')])
def test_build_repeats_byte_for_byte(name, file, tmp_path):
    source, out = FOLDERS[name] / 'source', tmp_path / file
    if name == 'global_hawk':
        hawk.assemble(source, out)
    else:
        airliners.assemble(name, airliners.files_of(name)[file], source, out)
    assert out.read_bytes() == (FOLDERS[name] / file).read_bytes()
