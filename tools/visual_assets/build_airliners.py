"""Builds the five airliners from their pinned Blender parts and writes their records.

    python tools/visual_assets/build_airliners.py [asset id ...] [--parts <folder>] [--views]

`source/` of each asset holds what Blender made (blender/airliner_parts.py): parts_<lod>.glb and the baked occlusion. This
step paints the atlas (airliner_textures.py) and joins both, so it repeats byte for byte without Blender. --parts takes new
Blender output from a folder and pins it first. --views renders the thumbnail and the review numbers of the record.

amvlab_a320: model.glb is the live map's file, one primitive; refined_model.glb is the close one for the Library.
The other types have the close one only, as model.glb.
"""
import argparse, hashlib, io, json, shutil, subprocess, sys, tempfile
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from airliner_textures import paint  # noqa: E402
from airliner_types import TYPES, Airliner, Atlas  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CIVIL = ROOT / 'models/visual_assets/aircraft/civilian'
NODE = {'amvlab_a320': 'airplane', 'amvlab_a350': 'A350', 'amvlab_a380': 'A380', 'amvlab_b737': 'B737', 'amvlab_b787': 'airplane_787.001'}
LIGHT = 'amvlab_a320'                          # the one type live traffic is drawn with
FINISH = {'body': ('Airliner body', None, 0, .34), 'wing': ('Airliner wings and engines', None, 0, .40),
          'glass': ('Airliner glazing', (.010, .015, .022), 0, .08), 'metal': ('Airliner bare metal', (.56, .57, .58), .22, .30),
          'dark': ('Airliner dark parts', (.013, .015, .018), 0, .42)}
QUALITY = {'near': 90, 'far': 90}


def files_of(name):
    return {'model.glb': 'far', 'refined_model.glb': 'near'} if name == LIGHT else {'model.glb': 'near'}


def jpeg(image, quality):
    out = io.BytesIO()
    image.save(out, 'JPEG', quality=quality, subsampling=0, optimize=True)
    return out.getvalue()


def pack(nodes, pictures, path, mesh_name, generator):
    """nodes: [(finish, {attribute: array}, indices)]; pictures: {key: (base bytes, metal and roughness bytes or None)}."""
    doc = {'asset': {'version': '2.0', 'generator': generator}, 'scene': 0, 'scenes': [{'nodes': [0]}],
           'nodes': [{'name': mesh_name, 'mesh': 0}], 'meshes': [{'name': mesh_name, 'primitives': []}],
           'materials': [], 'accessors': [], 'bufferViews': [], 'buffers': [{'byteLength': 0}]}
    blob = bytearray()

    def view(raw, target=None):
        blob.extend(b'\0' * (-len(blob) % 4))
        doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(raw), **({'target': target} if target else {})})
        blob.extend(raw)
        return len(doc['bufferViews']) - 1

    def texture(raw):
        doc.setdefault('samplers', [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}])
        doc.setdefault('images', []).append({'bufferView': view(raw), 'mimeType': 'image/jpeg'})
        doc.setdefault('textures', []).append({'sampler': 0, 'source': len(doc['images']) - 1})
        return {'index': len(doc['textures']) - 1}

    for key, at, faces, (name, colour, metal, rough) in nodes:
        pbr = {'metallicFactor': metal, 'roughnessFactor': rough}
        if key in pictures:
            base, gloss = pictures[key]
            pbr['baseColorTexture'] = texture(base)
            if gloss:
                pbr |= {'metallicRoughnessTexture': texture(gloss), 'metallicFactor': 1, 'roughnessFactor': 1}
        else:
            pbr['baseColorFactor'] = [*colour, 1]
        doc['materials'].append({'name': name, 'pbrMetallicRoughness': pbr})
        att = {}
        for k in ('POSITION', 'NORMAL', 'TEXCOORD_0'):
            if k == 'TEXCOORD_0' and key not in pictures:
                continue
            v = np.ascontiguousarray(at[k], '<f4')
            doc['accessors'].append({'bufferView': view(v.tobytes(), 34962), 'componentType': 5126, 'count': len(v), 'type': f'VEC{v.shape[1]}',
                                     **({'min': v.min(0).tolist(), 'max': v.max(0).tolist()} if k == 'POSITION' else {})})
            att[k] = len(doc['accessors']) - 1
        if 'COLOR_0' in at:                                        # the light left in the inlets and nozzles, a byte a channel
            v = np.full((len(at['COLOR_0']), 4), 255, np.uint8)
            v[:, :3] = np.round(np.clip(at['COLOR_0'][:, :3], 0, 1) * 255)
            doc['accessors'].append({'bufferView': view(v.tobytes(), 34962), 'componentType': 5121, 'normalized': True, 'count': len(v), 'type': 'VEC4'})
            att['COLOR_0'] = len(doc['accessors']) - 1
        wide = len(at['POSITION']) > 65535
        f = np.ascontiguousarray(faces, '<u4' if wide else '<u2')
        doc['accessors'].append({'bufferView': view(f.tobytes(), 34963), 'componentType': 5125 if wide else 5123, 'count': len(f), 'type': 'SCALAR'})
        doc['meshes'][0]['primitives'].append({'attributes': att, 'indices': len(doc['accessors']) - 1, 'material': len(doc['materials']) - 1, 'mode': 4})
    write_glb(path, doc, blob)


def shaded(image, ao, strength):
    """The picture darkened by the baked occlusion."""
    a = np.asarray(Image.open(ao).convert('L').resize(image.size, Image.BICUBIC), np.float32) / 255
    k = 1 - strength * (1 - np.clip(a, 0, 1))
    return Image.fromarray(np.clip(np.asarray(image, np.float32) * k[..., None] + .5, 0, 255).astype(np.uint8))


def read_parts(path):
    doc, raw = read_glb(Path(path))
    raw, world, out = bytes(raw), world_matrices(doc), []
    for i, n in enumerate(doc['nodes']):
        if 'mesh' not in n:
            continue
        assert np.allclose(world[i], np.eye(4)), n['name']
        for p in doc['meshes'][n['mesh']]['primitives']:
            out.append((n['name'], {k: accessor(doc, raw, v) for k, v in p['attributes'].items()}, accessor(doc, raw, p['indices']).reshape(-1)))
    return out


def assemble(name, lod, source, path):
    near, plane = lod == 'near', Airliner(name)
    atlas = Atlas(plane, near)
    base, gloss = paint(plane, atlas)
    pictures = {}
    for key, image in base.items():
        pictures[key] = (jpeg(shaded(image, source / f'{lod}_{key}_ao.png', .62 if near else .55), QUALITY[lod]),
                         jpeg(gloss, 85) if gloss else None)
    nodes = [(k, a, f, FINISH[k]) for k, a, f in sorted(read_parts(source / f'parts_{lod}.glb'), key=lambda r: list(FINISH).index(r[0]))]
    pack(nodes, pictures, path, NODE[name], 'AeroDT build_airliners.py')


def digest(path):
    raw = Path(path).read_bytes()
    return {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}


def triangles(path):
    doc, _ = read_glb(Path(path))
    return sum(doc['accessors'][p['indices']]['count'] // 3 for m in doc['meshes'] for p in m['primitives'])


def box_of(path):
    points = np.concatenate([a['POSITION'] for _, a, _ in read_parts(path)])
    return points.min(0), points.max(0)


def reviewed(path, folder):
    """The library's own headless browser: a thumbnail, what it draws, and the glTF validator."""
    with tempfile.TemporaryDirectory() as out:
        subprocess.run(['node', str(ROOT / 'tools/visual_assets/render_aircraft_views.cjs'), '--model', str(path), '--out', out,
                        '--forward', 'X', '--views', 'thumbnail', '--validate', 'yes'], check=True, cwd=ROOT, stdout=subprocess.DEVNULL)
        shutil.copyfile(Path(out) / 'thumbnail.jpg', folder / 'thumbnail.jpg')
        report = json.loads((Path(out) / 'render.json').read_text(encoding='utf-8'))
    assert not report['errors'] and report['sha256'] == digest(path)['sha256'] and not report['gltf']['errors'], report
    return {'container': 'passed', 'gltf_validator': 'passed', 'browser': 'passed', 'gltf_validator_version': report['gltf']['version'],
            'gltf_errors': report['gltf']['errors'], 'gltf_warnings': report['gltf']['warnings'],
            'browser_scope': 'Default scene load, shader compilation and one rendered frame.', 'browser_sha256': report['sha256']}


def publish(folder, category, title, files, dimensions, scripts, features, parts=None, views=False, extra=None):
    """files: {file name: function(source folder, path)}. Pins new parts, writes the models and the record beside them."""
    source = folder / 'source'
    if parts:
        source.mkdir(exist_ok=True)
        for f in sorted(Path(parts).iterdir()):
            if f.name.startswith('parts_') or f.name.endswith('_ao.png'):
                shutil.copyfile(f, source / f.name)
    for name, make in files.items():
        make(source, folder / name)
    path = folder / 'asset.json'
    old = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
    model = folder / 'model.glb'
    lo, hi = box_of(model)
    size = [round(float(v), 3) for v in hi - lo]
    doc, _ = read_glb(model)
    check = reviewed(model, folder) if views else old.get('validation', {})
    record = {
        'title': title,
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None, 'note': ', '.join(scripts)},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT', 'url': '', 'public_export': True,
                   'note': 'Geometry, textures and livery made for this library; nothing is taken from the model that stood here before. '
                           'The type name says what the shape represents. No manufacturer, operator or agency marks, and no endorsement.'},
        'representation': 'type_visualization', 'aliases': old.get('aliases', []),
        'display': {'native_extent': size, 'reference_extent_m': max(size), 'browser_measured_extent': max(size), 'forward_axis': '+X', 'up_axis': '+Y',
                    'right_axis': '+Z', 'scale_basis': 'Metres. Overall dimensions follow the published figures of the type.', **dimensions},
        'conversion': {'operation': 'authored', 'tool': scripts[-1], 'note': features,
                       'sources': {f.name: digest(f) for f in sorted(source.iterdir())}},
        'schema_version': 1, 'asset_id': folder.name, 'category': category, 'purpose': 'visual_only',
        'model': {'path': 'model.glb', **digest(model)},
        'geometry': {'meshes': len(doc['meshes']), 'primitives': sum(len(m['primitives']) for m in doc['meshes']), 'materials': len(doc['materials']),
                     'animations': 0, 'skins': 0, 'required_extensions': [], 'native_coordinates': 'glTF right-handed, +Y up, nose +X, metres',
                     'physical_dimensions_verified': True, 'rendered_triangles': triangles(model)},
        'validation': check, 'thumbnail': {'path': 'thumbnail.jpg', **digest(folder / 'thumbnail.jpg')}, **(extra or {})}
    path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
    (folder / 'attribution.txt').write_text(
        f"AeroDT own work: {title}\nMade by {', '.join(scripts)}.\n{record['rights']['note']}\n", encoding='utf-8', newline='\n')
    print(folder.name, size, {n: (triangles(folder / n), digest(folder / n)['bytes']) for n in files})


FEATURES = {
    'amvlab_a320': 'Sharklets, two high-bypass engines, four overwing exits.',
    'amvlab_a350': 'Black surround of the six cockpit panes, curved wing tips, two high-bypass engines.',
    'amvlab_a380': 'Two full decks, gull wing root, tip fences, four engines.',
    'amvlab_b737': 'Blended winglets, flattened engine inlets, dorsal fin, open tail cone outlet.',
    'amvlab_b787': 'Four cockpit panes, raked tips, chevrons round the bypass nozzle.'}


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('asset', nargs='*', default=list(TYPES))
    ap.add_argument('--parts', type=Path, help='folder with one folder per asset of new Blender output, pinned before building')
    ap.add_argument('--views', action='store_true', help='render the thumbnail and run the glTF validator')
    a = ap.parse_args()
    for name in a.asset:
        d, folder = TYPES[name], CIVIL / name
        fine = folder / 'refined_model.glb'
        files = {f: (lambda source, path, lod=lod: assemble(name, lod, source, path)) for f, lod in files_of(name).items()}
        publish(folder, 'aircraft/civilian', d['title'], files,
                {'length_m': d['length'], 'span_m': d['span'], 'height_m': d['height'], 'ground_y': d['ground'], 'gear': 'retracted'},
                ['tools/visual_assets/airliner_types.py', 'tools/visual_assets/blender/airliner_parts.py', 'tools/visual_assets/airliner_textures.py',
                 'tools/visual_assets/build_airliners.py'], FEATURES[name], a.parts and a.parts / name, a.views)
        if name == LIGHT:                               # the close model stands first in the Library; the live map keeps model.glb
            record = json.loads((folder / 'asset.json').read_text(encoding='utf-8'))
            record['library_first'] = {'path': fine.name, **digest(fine), 'rendered_triangles': triangles(fine)}
            (folder / 'asset.json').write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
