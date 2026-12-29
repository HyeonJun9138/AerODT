"""Verify the shipped stop signs without requiring Blender, the PBF or a local DEM."""
import hashlib
import json
import math
from pathlib import Path
import struct

import pytest

ASSETS = Path(__file__).resolve().parents[2] / 'models/visual_assets/environment'
STOPS = ASSETS / 'road_signals'


def contents(site):
    root = STOPS / site
    data = (root / 'structures.glb').read_bytes()
    magic, version, total, size, tag = struct.unpack_from('<4sIII4s', data)
    assert (magic, version, total, tag) == (b'glTF', 2, len(data), b'JSON')
    doc = json.loads(data[20:20+size])
    byte_count, chunk = struct.unpack_from('<I4s', data, 20+size)
    raw = data[28+size:]
    assert chunk == b'BIN\0' and byte_count == len(raw)
    assert doc['buffers'][0]['byteLength'] <= byte_count
    for view in doc['bufferViews']:
        assert 0 < view['byteOffset'] + view['byteLength'] <= len(raw)
    return doc, raw


def floats(doc, raw, acc):
    spec = doc['accessors'][acc]
    view = doc['bufferViews'][spec['bufferView']]
    start = view['byteOffset']
    assert spec['componentType'] == 5126
    n = {'VEC3': 3, 'VEC4': 4}[spec['type']]
    assert view['byteLength'] == 4*n*spec['count']
    return list(struct.iter_unpack(f'<{n}f', raw[start:start+view['byteLength']]))


def ecef(stop):
    lon, lat = math.radians(stop['lon']), math.radians(stop['lat'])
    h = stop['ground_m'] + stop['platform_m']
    e2 = .0066943799901413165
    r = 6378137/math.sqrt(1-e2*math.sin(lat)**2)
    return ((r+h)*math.cos(lat)*math.cos(lon), (r+h)*math.cos(lat)*math.sin(lon),
            (r*(1-e2)+h)*math.sin(lat))


def test_site_ownership_licence_and_cost():
    index = json.loads((STOPS / 'index.json').read_bytes())
    lights = json.loads((ASSETS / 'street_lights/pavement_sources.json').read_bytes())
    for key in ('attribution', 'license', 'input_sha256'):
        assert index[key] == lights[key]
    assert index['pavement_sha256'] == lights['capital']['sha256']
    assert set(index['places']) == {f'vp{i:03d}' for i in range(1, 19)}
    ids = set()
    for site, info in index['places'].items():
        tiles = json.loads((STOPS / site / 'tileset.json').read_bytes())
        root = tiles['root']
        assert tiles['geometricError'] > 0 and root['geometricError'] == 0
        assert root['content']['uri'] == f"structures.glb?v={info['version']}"
        root['content']['uri'] = 'structures.glb'
        model = (STOPS / site / 'structures.glb').read_bytes()
        assert len(model) == info['bytes'] < 1024*1024
        assert hashlib.sha256(json.dumps(tiles).encode('utf8') + model).hexdigest()[:12] == info['version']
        doc, raw = contents(site)
        assert 'OpenStreetMap' in doc['asset']['copyright']
        assert sum(len(mesh['primitives']) for mesh in doc['meshes']) == info['draws'] <= 7
        assert 0 < len(doc['extras']['platforms']) == info['stops'] <= 32
        for stop in doc['extras']['platforms']:
            assert stop['osm'] not in ids and stop['name']
            ids.add(stop['osm'])
            assert 155 <= stop['distance_m'] <= 750
            assert .28 <= stop['clearance_m'] <= 8
            assert stop['shelter'] or not (stop['bench'] or stop['light'])
            assert stop['platform_m'] == (.168 if stop['shelter'] else 0.)
        for image in doc['images']:
            assert image['mimeType'] == 'image/png' and 'uri' not in image
            start = doc['bufferViews'][image['bufferView']]['byteOffset']
            assert raw[start:start+8] == b'\x89PNG\r\n\x1a\n'
            width, height = struct.unpack_from('>II', raw, start+16)
            assert 0 < width <= 2048 and 0 < height <= 2048
    assert len(ids) >= 200


def test_instances_follow_the_mapped_platform_and_ground_despite_y_up_conversion():
    for site, info in json.loads((STOPS / 'index.json').read_bytes())['places'].items():
        doc, raw = contents(site)
        root = json.loads((STOPS / site / 'tileset.json').read_bytes())['root']
        m = root['transform']
        west, south, east, north, low, high = root['boundingVolume']['region']
        platforms = doc['extras']['platforms']
        by_name = {n['name']: n for n in doc['nodes']}
        for part, count, tag in [('pole', 'stops', None), ('shelter', 'shelters', 'shelter'),
                                 ('bench', 'benches', 'bench'), ('light', 'lights', 'light'),
                                 ('glass', 'shelters', 'shelter')]:
            rows = [p for p in platforms if not tag or p[tag]]
            assert len(rows) == info[count]
            if not rows:
                assert part not in by_name
                continue
            attrs = by_name[part]['extensions']['EXT_mesh_gpu_instancing']['attributes']
            positions = floats(doc, raw, attrs['TRANSLATION'])
            rotations = floats(doc, raw, attrs['ROTATION'])
            assert len(positions) == len(rotations) == len(rows)
            for stop, (x, y, z), quaternion in zip(rows, positions, rotations):
                world = [m[12+j] + x*m[j] - z*m[4+j] + y*m[8+j] for j in range(3)]
                assert math.dist(world, ecef(stop)) < .002
                angle = -.5*math.radians(stop['heading_deg'])
                assert quaternion == pytest.approx((0., math.sin(angle), 0., math.cos(angle)), abs=1e-6)
                assert west < math.radians(stop['lon']) < east and south < math.radians(stop['lat']) < north
                assert low <= stop['ground_m']-.4 and high >= stop['ground_m']+3.1
        signs = by_name['Printed stop names']
        primitive = doc['meshes'][signs['mesh']]['primitives'][0]
        vertices = floats(doc, raw, primitive['attributes']['POSITION'])
        # A face on each side plus one horizontal strip on each actual canopy.
        assert len(vertices) == 8*info['stops'] + 4*info['shelters']
        if not info['shelters']:
            assert 'Landing' not in by_name
            continue
        # Each platform follows its canopy orientation. Its front face
        # reaches 0.24 m towards the street from the mapped pole.
        deck = doc['meshes'][by_name['Landing']['mesh']]['primitives'][0]
        material = doc['materials'][deck['material']]
        assert material['name'] == 'paving'
        assert material['normalTexture']['index'] < len(doc['textures'])
        corners = floats(doc, raw, deck['attributes']['POSITION'])
        assert len(corners) == 20*info['shelters']
        attrs = by_name['shelter']['extensions']['EXT_mesh_gpu_instancing']['attributes']
        canopies = floats(doc, raw, attrs['TRANSLATION'])
        for i, stop in enumerate(p for p in platforms if p['shelter']):
            x, y, z = canopies[i]
            angle = math.radians(stop['heading_deg'])
            c, s = math.cos(angle), math.sin(angle)
            for j, (a, b) in enumerate([(-.45, -.24), (4.5, -.24), (4.5, 1.86), (-.45, 1.86)]):
                assert corners[20*i+j] == pytest.approx((x+c*a+s*b, y, z+s*a-c*b), abs=.0001)


def test_yeouido_station_identification_and_finishes():
    doc, _ = contents('vp001')
    exit_three = next(p for p in doc['extras']['platforms'] if p['osm'] == 357906447)
    assert (exit_three['name'], exit_three['ref']) == ('여의도역3번출구', '19290')
    assert (exit_three['lon'], exit_three['lat']) == (126.9231463, 37.5231621)
    assert exit_three['routes'] == ['6630', '6513', '5713', '5623']
    assert exit_three['shelter'] and exit_three['bench'] and exit_three['light']
    materials = {m['name']: m for m in doc['materials']}
    assert materials['glass']['alphaMode'] == 'BLEND'
    assert 0 < materials['glass']['pbrMetallicRoughness']['baseColorFactor'][3] < .5
    assert 0 < max(materials['sign']['emissiveFactor']) < min(materials['light']['emissiveFactor'])
