"""The AirTaxi's light exterior (build_airtaxi_exterior_lod.cjs, 2026-12-17).

It was the one scheduled aircraft drawn by its whole cabin rig at every distance: 94 primitives and three
4096-pixel pictures where the others have an exterior of 27 to 42 draws. These tests hold what the display relies
on: the exterior is derived from the rig the record describes and can be derived again, it holds only the paint and
the glazing, every moving node is where the rig has it, its pictures are small, and the catalogue offers it with
the reduced motion spec.
"""
import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))

from build_ground_doors import matrix  # noqa: E402
from split_rotor_nodes import read_glb  # noqa: E402

ASSETS = ROOT / 'digital_twin/model_library/visual_assets'
FOLDER = ASSETS / 'aircraft/civilian/projectairsim_airtaxi'
FLIGHT = json.loads((FOLDER / 'asset.json').read_bytes())['flight_visual']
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
    assert hashlib.sha256((FOLDER / FLIGHT['path']).read_bytes()).hexdigest() == FLIGHT['sha256'], 'the rig is untouched'


def test_the_tool_derives_the_same_exterior_again():
    result = subprocess.run(['node', str(ROOT / 'project_support/tools/visual_assets/build_airtaxi_exterior_lod.cjs'), '--check'],
                            cwd=ROOT, text=True, capture_output=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert json.loads(result.stdout.strip().splitlines()[-1])['ok'] is True


def test_only_paint_and_glass_on_the_rigs_own_moving_nodes():
    rig, _ = read_glb(FOLDER / FLIGHT['path'])
    far, blob = read_glb(FOLDER / FLIGHT['distant_path'])
    assert sorted(material['name'] for material in far['materials']) == ['AirTaxi_Glass', 'AirTaxi_Paint']
    draws = sum(len(far['meshes'][node['mesh']]['primitives']) for node in far['nodes'] if 'mesh' in node)
    full = sum(len(rig['meshes'][node['mesh']]['primitives']) for node in rig['nodes'] if 'mesh' in node)
    assert draws <= 20 and full >= 4 * draws
    near, away = worlds(rig), worlds(far)
    for name in MOVING + ['AeroDTExport_00_Frame', 'Ground_door_right', 'Ground_door_left']:
        assert name in away, name
        assert np.allclose(near[name], away[name], atol=1e-9), name
    # The pictures: the livery at 2048, the rest at 1024 (the rig's are 4096).
    sides = []
    for image in far['images']:
        view = far['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        sides.append(max(Image.open(io.BytesIO(blob[start:start + view['byteLength']])).size))
    assert max(sides) <= 2048 and sorted(sides)[-2] <= 1024


def test_the_catalogue_offers_it_with_the_moving_parts():
    from digital_twin.model_library.visual_catalog import read_visual_catalog

    record = next(asset for asset in read_visual_catalog(ASSETS)['assets'] if asset['asset_id'] == 'projectairsim_airtaxi')
    flight = record['flight_visual']
    assert flight['distant_uri'].endswith('/projectairsim_airtaxi/' + FLIGHT['distant_path'])
    assert [node['name'] for node in flight['distant_rotors']['nodes']] == [node['name'] for node in FLIGHT['rotors']['nodes']]
    assert flight['distant_rotors']['tilt']['nodes'] == FLIGHT['rotors']['tilt']['nodes']
