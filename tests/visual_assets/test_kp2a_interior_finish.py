"""The KP-2A's cabin finish (kp2a_interior_finish.py, kp2a_interior_textures.py): surface maps at the material's real
size, and the daylight that reaches each surface written into its vertices."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import kp2a_interior_finish as finish  # noqa: E402
import kp2a_interior_textures as maps  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402

ASSET = ROOT / 'models/visual_assets/aircraft/civilian/kp2a'
META = json.loads((ASSET / 'asset.json').read_text(encoding='utf-8'))
# The shared cockpit module (cockpit_module.py) stands in the published model where the KP-2A's own cockpit stood when
# the cabin was finished. It brings its own three materials, with the light in eight bits, and the ck_ finishes are gone.
MODULE = {'ck_panel', 'ck_soft', 'ck_screen'}
CABIN = {name for name in finish.FINISHES if not name.startswith('ck_')}


@pytest.fixture(scope='module')
def flight():
    return read_glb(ASSET / META['flight_visual']['path'])


@pytest.fixture(scope='module')
def lit(flight):
    """Per material of the published model: scene positions and vertex colours of everything drawn with it."""
    doc, blob = flight
    out = {}
    for index, matrix in world_matrices(doc).items():
        node = doc['nodes'][index]
        if 'mesh' not in node:
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            name = doc['materials'][prim['material']]['name']
            if 'COLOR_0' not in prim['attributes'] or name not in CABIN | MODULE:
                continue
            position = accessor(doc, blob, prim['attributes']['POSITION']) @ matrix[:3, :3].T + matrix[:3, 3]
            colour = accessor(doc, blob, prim['attributes']['COLOR_0'])[:, :3]
            entry = out.setdefault(name, [[], []])
            entry[0].append(position)
            entry[1].append(colour)
    return {name: (np.concatenate(p), np.concatenate(c)) for name, (p, c) in out.items()}


# ---- the maps -------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('kind', sorted(maps.KINDS))
def test_a_map_tiles_and_its_relief_points_out(kind):
    base, normal, orm = maps.drawn(kind)
    for picture in (base, normal, orm):
        assert picture.shape == (maps.SIZE, maps.SIZE, 3) and picture.dtype == np.uint8
        values = picture.astype(float)
        for axis in (0, 1):                        # the step across the edge is no worse than a step inside
            first, second, last = (np.take(values, i, axis=axis) for i in (0, 1, -1))
            assert np.abs(first - last).mean() <= 2.5 * np.abs(first - second).mean() + 1.0
    n = normal / 255.0 * 2.0 - 1.0
    assert n[:, :, 2].min() > 0.2 and np.abs(np.linalg.norm(n, axis=2) - 1.0).max() < 0.03
    assert orm[:, :, 1].mean() / 255.0 == pytest.approx(maps.ROUGHNESS_MEAN, abs=0.03)
    assert maps.TILE_MM[kind] > 0 and 0.2 < maps.base_mean(kind) <= 1.0


def test_a_map_is_the_same_every_time_it_is_drawn():
    first, second = maps.leather(), maps.leather()
    assert all(np.array_equal(a, b) for a, b in zip(first, second))


# ---- laying maps on by position ---------------------------------------------------------------------------------

def test_maps_are_laid_on_at_their_real_size_whichever_way_a_face_looks():
    corners = np.array([[0, 0, 0], [0.5, 0, 0], [0.5, 0.5, 0], [0, 0.5, 0],          # a wall facing +Z
                        [0, 0, 0], [0.5, 0, 0], [0.5, 0, -0.5], [0, 0, -0.5]], float)     # a floor facing +Y
    normals = np.array([[0, 0, 1.0]] * 4 + [[0, 1.0, 0]] * 4)
    faces = np.array([[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]])
    keep, uv, laid = finish.box_uv(corners, normals, faces, 0.1)
    assert len(keep) == 8 and laid.shape == faces.shape
    for group in (laid[:2], laid[2:]):
        span = np.ptp(uv[np.unique(group)], axis=0)
        assert span == pytest.approx([5.0, 5.0])
    # a vertex shared by faces that look different ways is given once to each
    cube = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], float)
    keep, uv, laid = finish.box_uv(cube, np.array([[1, 1, 1.0]] * 4) / 3 ** 0.5, np.array([[0, 1, 2]]), 0.1)
    assert len(keep) == 3


def test_dividing_keeps_faces_that_only_touch_in_step():
    """Two faces meet along an edge without sharing its vertices (a seam, or two parts): after dividing by length
    alone both have the same points along it, so no crack opens."""
    position = np.array([[0, 0, 0], [1, 0, 0], [0.5, 0.8, 0], [0, 0, 0], [1, 0, 0], [0.5, -0.7, 0]], float)
    faces = np.array([[0, 1, 2], [4, 3, 5]])
    attributes = {'NORMAL': np.tile([0, 0, 1.0], (6, 1))}
    for _ in range(8):
        edge = finish.corners(faces)
        mark = np.linalg.norm(position[edge[..., 0]] - position[edge[..., 1]], axis=2) > 0.2
        if not mark.any():
            break
        position, attributes, faces = finish.split(position, attributes, faces, mark)
    upper = faces[position[faces][:, :, 1].mean(axis=1) > 0]
    lower = faces[position[faces][:, :, 1].mean(axis=1) < 0]
    on_edge = lambda group: sorted(set(np.round(position[np.unique(group)][np.abs(position[np.unique(group)][:, 1]) < 1e-9][:, 0], 6)))
    assert on_edge(upper) == on_edge(lower) and len(on_edge(upper)) >= 6
    area = lambda f: 0.5 * np.linalg.norm(np.cross(position[f[:, 1]] - position[f[:, 0]], position[f[:, 2]] - position[f[:, 0]]), axis=1).sum()
    assert area(faces) == pytest.approx(0.5 * 0.8 + 0.5 * 0.7)


def test_a_lining_is_lit_on_its_cabin_side_and_light_is_written_within_bounds():
    position = np.array([[0.0, 1.0, 0.5], [-0.6, 1.2, 0.0]])
    normal = np.array([[0.0, 0.0, 1.0], [1.0, 0.0, 0.0]])            # the first faces away from the middle line
    turned = finish.cabin_side(position, normal, np.array([True, True]))
    assert turned.tolist() == [[0.0, 0.0, -1.0], [1.0, 0.0, 0.0]]
    assert finish.cabin_side(position, normal, np.array([False, False])) is normal
    written = finish.expose(np.array([0.0, 0.01, 0.05, finish.EXPOSED, 5.0]))
    assert written[0] == finish.FLOOR and written[-1] == 1.0 and written[3] == pytest.approx(1.0)
    assert (np.diff(written) >= 0).all()


# ---- the published model ----------------------------------------------------------------------------------------

def test_the_cabin_wears_the_finishes_and_the_old_materials_are_gone(flight):
    doc, _ = flight
    record = META['flight_visual']['interior_finish']
    assert record['version'] == finish.VERSION and record['materials'] == sorted(finish.FINISHES)
    materials = {m['name']: m for m in doc['materials']}
    assert CABIN <= set(materials) and {name for name in materials if name.startswith('ck_')} == MODULE
    assert not set(materials) & {'KP2A_cabin_headliner', 'KP2A_cabin_stitch', 'Cabin_trim', 'detailed_cabin_20260923_liner',
                                 'detailed_cabin_20260923_carpet', 'detailed_cabin_20260923_metal', 'detailed_cabin_20260923_panel'}
    # Nothing is carried that is never drawn: every mesh belongs to a node of the scene.
    assert all(index in world_matrices(doc) for index, node in enumerate(doc['nodes']) if 'mesh' in node)
    for name in sorted(CABIN):
        spec, material = finish.FINISHES[name], materials[name]
        pbr = material['pbrMetallicRoughness']
        assert pbr['baseColorFactor'][:3] == pytest.approx(spec['colour'])
        assert {'baseColorTexture', 'metallicRoughnessTexture'} <= set(pbr) and 'normalTexture' in material
        assert pbr['roughnessFactor'] * maps.ROUGHNESS_MEAN == pytest.approx(min(spec['rough'], maps.ROUGHNESS_MEAN), abs=1e-3)
    # The display gives a model nothing to mirror but the sun: no cabin metal is left a pure metal.
    assert materials['KP2A_cabin_aluminium']['pbrMetallicRoughness']['metallicFactor'] == finish.INDOOR_METAL
    names = [image.get('name') or '' for image in doc['images']]
    kinds = {finish.FINISHES[name]['map'] for name in CABIN}
    assert sum(name.startswith('KP2A_cabin_') for name in names) == 3 * len(kinds)


def test_cockpit_floodlights_reach_the_instruments_and_lining_but_stop_at_the_glass(flight):
    doc, blob = flight
    lit_materials = set()
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            index = part['attributes'].get('COLOR_1')
            if index is None:
                continue
            name = doc['materials'][part['material']]['name']
            assert name in CABIN | MODULE
            colours = accessor(doc, blob, index)
            if colours[:, :3].min() < .85:
                lit_materials.add(name)
    assert {'ck_panel', 'ck_soft', 'KP2A_cabin_liner', 'KP2A_cabin_lower'} <= lit_materials


def test_every_face_of_a_finish_carries_its_light_and_its_own_coordinates(flight):
    doc, blob = flight
    triangles = 0
    finished = {i for i, m in enumerate(doc['materials']) if m['name'] in CABIN}
    light_only = {i for i, m in enumerate(doc['materials']) if m['name'] in MODULE}
    seen = set()
    for node in doc['nodes']:
        if 'mesh' not in node:
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if prim.get('material') not in finished | light_only:
                continue
            seen.add(prim['material'])
            colour = doc['accessors'][prim['attributes']['COLOR_0']]
            assert (colour['componentType'], colour['type'], colour.get('normalized')) == (5123 if prim['material'] in finished else 5121, 'VEC4', True)
            attrs = prim['attributes']
            triangles += doc['accessors'][prim.get('indices', attrs['POSITION'])]['count']//3
            if prim['material'] in finished:
                assert 'TEXCOORD_0' in attrs
                # After UV generation the close LOD is indexed and MikkTSpace is baked.
                # Reject missing, stale or non-orthogonal frames on normal-mapped surfaces.
                if 'normalTexture' in doc['materials'][prim['material']]:
                    t = accessor(doc, blob, attrs['TANGENT'])
                    n = accessor(doc, blob, attrs['NORMAL'])
                    np.testing.assert_allclose((t[:,:3]*n).sum(axis=1),0,atol=1.e-5)
                    np.testing.assert_allclose(np.linalg.norm(t[:,:3],axis=1),1,atol=1.e-5)
                    assert (np.abs(t[:,3]) == 1).all()
    assert triangles == META['flight_visual']['interior_finish']['light']['triangles']
    assert seen >= finished


def test_the_light_falls_where_daylight_does(lit):
    record = META['flight_visual']['interior_finish']['light']
    assert record['bounces'] == finish.BOUNCES and record['vertices'] == sum(len(p) for p, _ in lit.values())
    for name, (position, colour) in lit.items():
        assert colour.min() >= finish.FLOOR - 1e-3 and colour.max() <= 1.0, name
    grey = lambda name, where: lit[name][1][where(lit[name][0])].mean()
    # The aisle is lighter than the floor under a seat (the floor that shows: older floors lie hidden beneath it).
    shows = lambda p: p[:, 1] > 0.63
    aisle = grey('KP2A_cabin_carpet', lambda p: shows(p) & (p[:, 0] > 0.5) & (p[:, 0] < 1.0) & (np.abs(p[:, 2]) < 0.1))
    under = grey('KP2A_cabin_carpet', lambda p: shows(p) & (p[:, 0] > 0.12) & (p[:, 0] < 0.30) & (np.abs(p[:, 2]) > 0.24) & (np.abs(p[:, 2]) < 0.40))
    assert aisle > 2.0 * under
    # The wall by a window is lighter than the aft bulkhead, which stands behind the baggage and sees little sky.
    wall = grey('KP2A_cabin_liner', lambda p: (p[:, 0] > 0.2) & (p[:, 0] < 1.4) & (np.abs(p[:, 2]) > 0.45) & (p[:, 1] > 0.98) & (p[:, 1] < 1.15))
    bulkhead = grey('KP2A_cabin_liner', lambda p: p[:, 0] < -0.59)
    assert wall > 2.0 * bulkhead
    # A cushion is lighter than the feet of the seats on the floor beneath it.
    cushion = grey('KP2A_cabin_insert', lambda p: p[:, 1] > 0.8)
    feet = grey('KP2A_cabin_trim', lambda p: (p[:, 1] < 0.72) & (p[:, 0] < 1.5))
    assert cushion > 3.0 * feet


def test_the_distant_model_carries_none_of_the_cabin():
    doc, _ = read_glb(ASSET / META['flight_visual']['distant_path'])
    assert not [m['name'] for m in doc['materials'] if m.get('name', '').startswith(('KP2A_cabin_', 'ck_'))]
    assert not [image.get('name') for image in doc.get('images', []) if (image.get('name') or '').startswith('KP2A_cabin_')]
