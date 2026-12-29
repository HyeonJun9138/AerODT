"""The AirTaxi's exterior, near and far (build_airtaxi_exterior.py, 2026-12-29).

Both are put together from parts modelled in Blender and pinned in the asset's source folder; the cabin rig they go
on is copied as it stands. These tests hold what the display and the ground side rely on: the files are the ones the
record names and can be built again byte for byte, the rig's moving nodes, the aircraft's size, the skids' contact
and the charging port are where they were, the ducts turn through their ninety degrees without touching the
airframe, the blades clear the duct, the turning rotors carry the shutter's tags, and the far model stays light.
"""
import hashlib
import io
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))

from build_ground_doors import matrix  # noqa: E402
import glb_scene  # noqa: E402
from split_rotor_nodes import read_glb  # noqa: E402

ASSETS = ROOT / 'models/visual_assets'
FOLDER = ASSETS / 'aircraft/civilian/projectairsim_airtaxi'
FLIGHT = json.loads((FOLDER / 'asset.json').read_bytes())['flight_visual']
TOOL = ROOT / 'tools/visual_assets/build_airtaxi_exterior.py'
EXTERIOR = ['AirTaxi_Blade', 'AirTaxi_Glass', 'AirTaxi_Paint', 'AirTaxi_Rotor_sweep']
FRAME = 'AeroDTExport_00_Frame'
SCALE = FLIGHT['display_extent_m'] / FLIGHT['measured_extent_m']
MOVING = [node['name'] for node in FLIGHT['rotors']['nodes']] + list(FLIGHT['rotors']['tilt']['nodes'])


def worlds(document):
    found = {}

    def visit(index, parent):
        node = document['nodes'][index]
        world = parent @ matrix(node)
        found[node.get('name')] = world
        for child in node.get('children', []):
            visit(child, world)

    for top in document['scenes'][document.get('scene', 0)]['nodes']:
        visit(top, np.eye(4))
    return found


def test_the_record_names_the_exterior_that_is_on_disk():
    far = FOLDER / FLIGHT['distant_path']
    assert FLIGHT['distant_articulated'] is True
    assert hashlib.sha256(far.read_bytes()).hexdigest() == FLIGHT['distant_sha256']
    assert far.stat().st_size == FLIGHT['distant_bytes']
    assert FLIGHT['exterior_lod']['source_sha256'] == FLIGHT['sha256']
    assert hashlib.sha256((FOLDER / FLIGHT['path']).read_bytes()).hexdigest() == FLIGHT['sha256']
    for kind in ('exterior', 'exterior_lod'):
        assert hashlib.sha256((FOLDER / FLIGHT[kind]['parts']).read_bytes()).hexdigest() == FLIGHT[kind]['parts_sha256']


def test_the_tool_builds_the_same_files_again():
    result = subprocess.run([sys.executable, str(TOOL), '--check'], cwd=ROOT, text=True, capture_output=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert json.loads(result.stdout.strip().splitlines()[-1])['ok'] is True


def test_the_far_model_holds_the_exterior_alone_on_the_rigs_own_moving_nodes():
    rig, _ = read_glb(FOLDER / FLIGHT['path'])
    far, blob = read_glb(FOLDER / FLIGHT['distant_path'])
    assert sorted(material['name'] for material in far['materials']) == EXTERIOR
    draws = sum(len(far['meshes'][node['mesh']]['primitives']) for node in far['nodes'] if 'mesh' in node)
    full = sum(len(rig['meshes'][node['mesh']]['primitives']) for node in rig['nodes'] if 'mesh' in node)
    assert draws <= 20 and full >= 2 * draws      # the near file is batched since the cabin of 2026-12-29
    assert FLIGHT['exterior_lod']['triangles'] <= 40000 and FLIGHT['distant_bytes'] <= 1.5e6
    near, away = worlds(rig), worlds(far)
    for name in MOVING + ['AeroDTExport_00_Frame', 'Ground_door_right', 'Ground_door_left']:
        assert name in away, name
        assert np.allclose(near[name], away[name], atol=1e-9), name
    # The pictures: the palette with the livery at 2048, its surface picture small.
    sides = []
    for image in far['images']:
        view = far['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        sides.append(max(Image.open(io.BytesIO(blob[start:start + view['byteLength']])).size))
    assert max(sides) <= 2048 and sorted(sides)[-2] <= 1024


def test_the_catalogue_offers_it_with_the_moving_parts():
    from models.visual_catalog import read_visual_catalog

    record = next(asset for asset in read_visual_catalog(ASSETS)['assets'] if asset['asset_id'] == 'projectairsim_airtaxi')
    flight = record['flight_visual']
    assert flight['distant_uri'].endswith('/projectairsim_airtaxi/' + FLIGHT['distant_path'])
    assert [node['name'] for node in flight['distant_rotors']['nodes']] == [node['name'] for node in FLIGHT['rotors']['nodes']]
    assert flight['distant_rotors']['tilt']['nodes'] == FLIGHT['rotors']['tilt']['nodes']


# ---------------------------------------------------------------- the shape

def drawn(path, *names):
    """Triangles of the named nodes, in the rig's units."""
    document, blob = glb_scene.read_glb(FOLDER / path)
    return glb_scene.triangles(document, blob, lambda node, material: node in names)


def test_size_skid_contact_and_charging_port_are_where_they_were():
    ducts = drawn(FLIGHT['path'], *[n for n in FLIGHT['rotors']['tilt']['nodes'] if 'Shroud' in n]).reshape(-1, 3)
    assert abs(np.ptp(ducts[:, 2]) - FLIGHT['measured_extent_m']) < 1e-5
    frame = drawn(FLIGHT['path'], FRAME)
    points = frame.reshape(-1, 3)
    assert np.allclose(points.min(0), [-3.172, .0011, -1.5847], atol=1e-3)
    assert np.allclose(points.max(0), [3.039, 2.883, 1.5847], atol=1.5e-3)
    low = points[points[:, 1] < points[:, 1].min() + .35 / SCALE] * SCALE
    assert np.allclose([low[:, 0].min(), low[:, 0].max()], [-2.549, 3.817], atol=2e-3)
    assert np.allclose([np.abs(low[:, 2]).min(), np.abs(low[:, 2]).max()], [2.121, 2.341], atol=1e-3)
    for side in (1, -1):
        away = glb_scene.cast(frame, (-1.6585, .9477, 3. * side), (0, 0, -side))
        assert abs((3 - away) * SCALE - 1.418) < 5e-3


def segments_through(edges, triangles):
    """Whether any of the segments crosses any of the triangles."""
    e1, e2 = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
    for a, b in edges:
        d = b - a
        h = np.cross(d, e2)
        det = np.einsum('ij,ij->i', e1, h)
        ok = np.abs(det) > 1e-14
        f = np.where(ok, 1 / np.where(ok, det, 1), 0)
        s = a - triangles[:, 0]
        u = f * np.einsum('ij,ij->i', s, h)
        q = np.cross(s, e1)
        v, t = f * (q @ d), f * np.einsum('ij,ij->i', e2, q)
        if (ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0) & (t < 1)).any():
            return True
    return False


def test_the_ducts_turn_through_ninety_degrees_clear_of_the_airframe():
    frame = drawn(FLIGHT['path'], FRAME)
    for shroud, hinge in (('AeroDTExport_03_Shroud_FR', (2, .6543)), ('AeroDTExport_07_Shroud_RR', (-1.5, 2.395))):
        duct = drawn(FLIGHT['path'], shroud)
        inner = duct[..., 2].min()                          # the spindle's end, inside the arm's housing
        near_duct = frame[frame[..., 2].max(1) > inner - .01]
        for degrees in (0, 45, 90):
            a = math.radians(-degrees)
            turn = np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])
            at = np.array([*hinge, 0])
            turned = (duct - at) @ turn.T + at
            low, high = near_duct.reshape(-1, 3).min(0), near_duct.reshape(-1, 3).max(0)
            close = turned[((turned.max(1) > low) & (turned.min(1) < high)).all(1)]
            box = close.reshape(-1, 3).min(0), close.reshape(-1, 3).max(0)
            facing = near_duct[((near_duct.max(1) > box[0]) & (near_duct.min(1) < box[1])).all(1)]
            for one, other in ((close, facing), (facing, close)):
                edges = np.concatenate([one[:, [0, 1]], one[:, [1, 2]], one[:, [2, 0]]])
                assert not segments_through(edges, other), f'{shroud} touches the airframe at {degrees} degrees'


def test_the_blades_clear_the_duct_by_about_one_percent():
    hub = np.array([2, .6543, 2.59])
    blades = drawn(FLIGHT['path'], 'AeroDTExport_04_Prop_FR_blades').reshape(-1, 3) - hub
    duct = drawn(FLIGHT['path'], 'AeroDTExport_03_Shroud_FR') - hub
    reach = np.hypot(blades[:, 0], blades[:, 2]).max()
    tip = blades[np.hypot(blades[:, 0], blades[:, 2]) > reach - .004][:, 1]
    # the duct's wall at the tips' height, all the way round (the chords of its 96 sides lie nearest)
    gaps = [glb_scene.cast(duct, (0, y, 0), (math.cos(a), 0, math.sin(a))) - reach
            for y in (tip.min(), tip.max()) for a in np.linspace(.01, 2 * math.pi, 49)]
    assert .005 * reach < min(gaps) and max(gaps) < .02 * reach


def test_blades_and_sweeps_carry_the_shutters_tags():
    assert FLIGHT['distant_rotor_exposure'] is True
    for path in (FLIGHT['path'], FLIGHT['distant_path']):
        document, blob = glb_scene.read_glb(FOLDER / path)
        nodes = {node.get('name'): node for node in document['nodes']}
        parent = {document['nodes'][c]['name']: node['name'] for node in document['nodes'] for c in node.get('children', [])
                  if 'name' in document['nodes'][c]}
        assert sorted(n['exposure_channel'] for n in FLIGHT['rotors']['nodes']) == [0, 1, 2, 3]
        for rotor in FLIGHT['rotors']['nodes']:
            tag = 2 * rotor['exposure_channel'] + 3
            for role in ('blade_node', 'blur_node'):
                assert parent[rotor[role]] == rotor['name']
                primitive, = document['meshes'][nodes[rotor[role]]['mesh']]['primitives']
                assert document['materials'][primitive['material']]['alphaMode'] == 'BLEND'
                uv = glb_scene.accessor(document, blob, primitive['attributes']['TEXCOORD_1'])
                if role == 'blade_node':
                    assert (uv == [tag, -1]).all()
                else:
                    assert np.allclose(np.hypot(uv[:, 0] - tag, uv[:, 1] - 1), .45, atol=1e-5)
                    assert max(nodes[rotor[role]]['scale']) < 1e-3, 'parked until the rotor turns'


def test_the_cabin_lining_ends_inside_the_skin():
    from blender import airtaxi_skin

    document, blob = glb_scene.read_glb(FOLDER / FLIGHT['path'])
    sheets = glb_scene.triangles(document, blob, lambda node, material: node.startswith(('Cabin_liner', 'detailed_cabin_20260923_lining')))
    assert len(sheets) > 1000
    starboard = sheets.reshape(-1, 3) * [1, 1, 1]
    starboard[:, 2] = np.abs(starboard[:, 2])                    # the skin is described on one side
    assert airtaxi_skin.Body().height(starboard).max() < 0
