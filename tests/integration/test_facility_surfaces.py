"""The deck facilities: inside their envelope, outside out, self-contained, and the same bytes from the pinned Blender exports."""
import hashlib
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import build_vertiport_facilities as pavilion  # noqa: E402
import facility_atlas as atlas  # noqa: E402
import publish_deck_facilities as facilities  # noqa: E402
import publish_deck_parts as deck_parts  # noqa: E402

FOLDER = ROOT / 'models/visual_assets/procedural/vertiport_facilities'
TYPES = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}


def opened(raw):
    magic, version, length = struct.unpack_from('<III', raw)
    assert (magic, version, length) == (0x46546c67, 2, len(raw))
    size = struct.unpack_from('<I', raw, 12)[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]

    def get(index):
        a = doc['accessors'][index]
        view = doc['bufferViews'][a['bufferView']]
        width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
        kind = np.dtype(TYPES[a['componentType']])
        start, step = view.get('byteOffset', 0) + a.get('byteOffset', 0), view.get('byteStride', kind.itemsize * width)
        rows = np.ndarray((a['count'], width), kind, blob, start, (step, kind.itemsize)).astype(float)
        return rows / np.iinfo(kind).max if a.get('normalized') else rows
    return doc, get


def inside_out(p, t):
    """The closed pieces of a mesh that enclose less than nothing: seen from outside they are holes."""
    _, weld = np.unique(np.round(p * 1e5).astype(np.int64), axis=0, return_inverse=True)
    t = weld.ravel()[t]
    points = np.zeros((weld.max() + 1, 3))
    points[weld.ravel()] = p
    label = np.arange(len(points))
    while True:                                        # every corner takes the least number of its piece
        low = label[t].min(1)
        fresh = label.copy()
        np.minimum.at(fresh, t.ravel(), np.repeat(low, 3))
        if (fresh == label).all():
            break
        label = fresh
    piece = label[t[:, 0]]
    edge = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1)
    _, where, count = np.unique(edge, axis=0, return_inverse=True, return_counts=True)
    ragged = set(piece[np.flatnonzero((count[where.ravel()] % 2).reshape(3, -1).any(0))])
    a, b, c = (points[t[:, i]] - points[piece] for i in range(3))
    volume = np.bincount(piece, np.einsum('ij,ij->i', a, np.cross(b, c)) / 6)
    return [k for k in np.unique(piece) if k not in ragged and volume[k] < -1e-9]


class FacilitySurfaceTests(unittest.TestCase):
    def test_every_facility_fits_its_envelope_and_its_budget(self):
        manifest = json.loads((FOLDER / 'manifest.json').read_bytes())
        limit = {'boarding_pavilion.glb': (1000, 8, 800_000), 'charging_station.glb': (16_000, 1, 800_000),
                 'gate_lounge.glb': (30_000, 3, 1_600_000), 'gate_lounge_party.glb': (30_000, 3, 1_600_000)}
        self.assertEqual({item['file'] for item in manifest['assets']}, set(limit))
        for item in manifest['assets']:
            raw = (FOLDER / item['file']).read_bytes()
            self.assertEqual((item['bytes'], item['sha256']), (len(raw), hashlib.sha256(raw).hexdigest()))
            triangles, primitives, size = limit[item['file']]
            self.assertLessEqual(item['triangles'], triangles)
            self.assertLessEqual(item['primitives'], primitives)
            self.assertLessEqual(len(raw), size)
            doc, get = opened(raw)
            self.assertEqual(doc['nodes'][0]['name'], 'Facility')
            self.assertEqual(sum(doc['accessors'][q['indices']]['count'] // 3 for q in doc['meshes'][0]['primitives']), item['triangles'])
            for image in doc['images']:
                self.assertNotIn('uri', image)
                self.assertEqual(image['mimeType'], 'image/png')
            for q in doc['meshes'][0]['primitives']:
                p, n, t = get(q['attributes']['POSITION']), get(q['attributes']['NORMAL']), get(q['indices']).astype(int).reshape(-1, 3)
                self.assertTrue(np.isfinite(p).all() and np.isfinite(n).all())
                low = [-.5, -.5, -.54 if 'lounge' in item['file'] else -.5]      # only the door's mat reaches past the wall
                self.assertTrue((p >= np.array(low) - 1e-4).all() and (p <= .5001).all(), item['file'])
                self.assertTrue(np.allclose(np.linalg.norm(n, axis=1), 1, atol=2e-2))
                # the shader finds its finish and its kind here
                tag = get(q['attributes']['TEXCOORD_1'])
                self.assertTrue(set(np.unique(tag[:, 0])) <= set(map(float, atlas.FINISH.values())))
                self.assertTrue((tag == np.round(tag)).all() and tag[:, 1].max() <= 4)
                face = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
                self.assertLess(((face * n[t].mean(1)).sum(1) < 0).mean(), .001, 'backwards triangles')

    def test_lounge_facades_keep_the_close_pitch_and_a_single_far_face(self):
        # The shader filters the 30 battens at the front of both rooms. The
        # stand-in is already beyond the distance that resolves their gaps.
        for name in ('gate_lounge', 'gate_lounge_party'):
            doc, get = opened((FOLDER / f'{name}.glb').read_bytes())
            attr = doc['meshes'][0]['primitives'][0]['attributes']
            xyz = (get(attr['POSITION']) + .5) * [9.6, 3.6, 5.2]
            oak = xyz[(get(attr['TEXCOORD_1'])[:, 0] == atlas.FINISH['timber']) & (xyz[:, 2] < .084)]
            starts = np.linspace(.165, 3.765, 30)
            for start in starts:
                slat = oak[(oak[:, 0] > start - .001) & (oak[:, 0] < start + .069)]
                np.testing.assert_allclose(slat.min(0), [start, .09, .038], atol=.0001)
                np.testing.assert_allclose(slat.max(0), [start + .068, 2.82, .083], atol=.0001)
        panels = {part: p for part, finish, p, *_ in facilities.read_parts(deck_parts.SOURCE) if finish == 'oak_far'}
        self.assertEqual(set(panels), {'lounge_far', 'lounge_party_far'})
        for name, panel in panels.items():
            self.assertEqual(len(np.unique(panel[:, 0].round(4))), 2, name)
            np.testing.assert_allclose(panel[:, 0].max() - panel[:, 0].min(), 3.668, atol=.001)

    def test_no_closed_piece_is_inside_out(self):
        for name in ('charging_station', 'gate_lounge', 'gate_lounge_party', 'deck_parts'):
            for part, finish, p, *_ in facilities.read_parts(FOLDER / 'source' / f'{name}.glb'):
                self.assertEqual(inside_out(p, np.arange(len(p)).reshape(-1, 3)), [], (name, part, finish))

    def test_the_pinned_exports_make_the_published_bytes_again(self):
        manifest = json.loads((FOLDER / 'manifest.json').read_bytes())
        by_file = {item['file']: item for item in manifest['assets']}
        kept = facilities.OUT
        with tempfile.TemporaryDirectory() as folder:
            try:
                facilities.OUT = Path(folder)
                for name in facilities.FACILITIES:
                    source = FOLDER / 'source' / f'{name}.glb'
                    self.assertEqual(by_file[f'{name}.glb']['source']['sha256'], hashlib.sha256(source.read_bytes()).hexdigest())
                    self.assertEqual(facilities.publish(name)['sha256'], by_file[f'{name}.glb']['sha256'])
            finally:
                facilities.OUT = kept
            made = pavilion.terminal().save(Path(folder) / 'boarding_pavilion.glb')
            self.assertEqual(made['sha256'], by_file['boarding_pavilion.glb']['sha256'])

    def test_the_decks_small_equipment_is_what_the_page_loads(self):
        manifest = json.loads((FOLDER / 'manifest.json').read_bytes())
        self.assertEqual(manifest['deck_parts']['source']['sha256'], hashlib.sha256(deck_parts.SOURCE.read_bytes()).hexdigest())
        out, head = deck_parts.text()
        self.assertEqual(deck_parts.OUT.read_text(encoding='utf-8'), out)
        self.assertEqual(manifest['deck_parts']['triangles'], {name: entry['indices'] // 3 for name, entry in head.items()})
        # drawn by the hundred: a run of barrier and a bay of net stay a handful of triangles
        for name, most in {'barrier_run': 40, 'net_edge': 80, 'barrier_post': 80, 'lamp': 100, 'charger_far': 800, 'lounge_far': 1200}.items():
            self.assertLessEqual(head[name]['indices'] // 3, most, name)


if __name__ == '__main__':
    unittest.main()
