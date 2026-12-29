"""Publish the terminal kit: the building parts of every vertiport, from the parts Blender made.

  python tools/visual_assets/build_terminal_kit.py [--check]

Reads (no Blender needed)
  models/visual_assets/procedural/terminal_kit/source/parts.glb   blender/terminal_kit_parts.py
  models/visual_assets/procedural/terminal_furniture/*.glb        build_terminal_furniture.py
Writes, the same bytes every time
  models/visual_assets/procedural/terminal_kit/terminal_kit.glb   the rooms under the deck (terminal_interior.js)
  models/visual_assets/procedural/terminal_kit/manifest.json
  visualization/web/vertiport_kit_data.js                         the parts on the building outside (vertiport_kit.js)
  visualization/web/vertiport_street_data.js                      the parts that stand round it (vertiport_forecourt.js)

The rooms are one buffer because the page joins every part that stands on a floor into one drawing. A vertex there is
its place (three floats), its normal and occlusion (four signed bytes), its colour and finish (four bytes: sRGB and a
number of terminal_kit_finishes.FINISH) and its place on a sign (two shorts).
"""
import argparse, base64, hashlib, json, struct
from pathlib import Path
import numpy as np
from terminal_kit_finishes import FINISH, INSIDE, OUTSIDE, STREET, rgb8

ROOT = Path(__file__).resolve().parents[2]
HOME = ROOT / 'models/visual_assets/procedural/terminal_kit'
FURNITURE = ROOT / 'models/visual_assets/procedural/terminal_furniture'
SCRIPT = ROOT / 'visualization/web/vertiport_kit_data.js'
STREET_SCRIPT = ROOT / 'visualization/web/vertiport_street_data.js'
VERSION = 'terminal_kit_20261229'
# The furniture that stands in the rooms. Its lit cells (8 to 15 of the finish texture) carry their own colour.
USED = ('security_lane', 'cafe_counter', 'table_set', 'shop', 'restroom', 'lounge_seats', 'sofa', 'kiosk', 'plant', 'bin', 'info_board')
CELLS = ('paint', 'matte', 'steel', 'chrome', 'wood', 'stone', 'fabric', 'rubber', 'gloss')
LIT = {9: (255, 255, 255), 10: (255, 182, 64), 11: (96, 160, 255), 12: (70, 225, 130), 13: (255, 84, 72), 14: (255, 226, 176), 15: (92, 104, 122)}
TYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
VERTEX = np.dtype([('p', '<f4', 3), ('n', 'i1', 4), ('c', 'u1', 4), ('t', '<u2', 2)])


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    """(name, material name, attributes, indices) of every primitive."""
    raw = path.read_bytes()
    size = struct.unpack('<I', raw[12:16])[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]

    def array(index):
        a = doc['accessors'][index]
        view, kind, n = doc['bufferViews'][a['bufferView']], TYPES[a['componentType']], WIDTH[a['type']]
        assert view.get('byteStride', np.dtype(kind).itemsize * n) == np.dtype(kind).itemsize * n
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0)
        out = np.frombuffer(blob, kind, a['count'] * n, start).reshape(-1, n)
        return out / np.iinfo(kind).max if a.get('normalized') else out
    for mesh in doc['meshes']:
        for p in mesh['primitives']:
            yield (mesh['name'], doc['materials'][p['material']]['name'],
                   {k: array(v) for k, v in p['attributes'].items()}, array(p['indices']).ravel())


def srgb(linear):
    linear = np.clip(linear, 0, 1)
    return np.where(linear <= .0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - .055)


def welded(rows, faces):
    """The same corners once each, in the order they are first used."""
    _, first, back = np.unique(rows, return_index=True, return_inverse=True, axis=0 if rows.dtype.names is None else None)
    order = np.argsort(first, kind='stable')
    rank = np.empty(len(order), int)
    rank[order] = np.arange(len(order))
    faces = rank[back.ravel()][faces]
    tri = faces.reshape(-1, 3)
    keep = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])
    return rows[first[order]], tri[keep].ravel()


def rows(position, normal, shade, colour, finish, uv):
    out = np.zeros(len(position), VERTEX)
    out['p'] = np.round(position, 4)
    length = np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    out['n'][:, :3] = np.rint(normal / length * 127)
    out['n'][:, 3] = np.rint(np.clip(shade, 0, 1) * 127)
    out['c'][:, :3] = colour
    out['c'][:, 3] = finish
    out['t'] = np.rint(np.clip(uv, 0, 1) * 65535)
    return out


def rooms():
    """name -> {'solid': (rows, faces), 'clear': (rows, faces)} for the parts that stand inside."""
    kit, outside = {}, {}
    for name, material, a, faces in read(HOME / 'source/parts.glb'):
        shade = a['COLOR_0'][:, 0]
        if material in OUTSIDE:
            outside.setdefault(name, {})[material] = (a['POSITION'], a['NORMAL'], shade, faces)
            continue
        finish, css, _ = INSIDE[material]
        part = 'clear' if finish in ('glass', 'frost') else 'solid'
        flat = a['TEXCOORD_0'] if finish == 'sign' else np.zeros((len(shade), 2))
        kit.setdefault(name, {}).setdefault(part, []).append(
            (rows(a['POSITION'], a['NORMAL'], shade, rgb8(css), FINISH[finish], flat), faces))
    for name in USED:
        for _, material, a, faces in read(FURNITURE / f'{name}.glb'):
            n = len(a['POSITION'])
            if name == 'shop':
                # The coloured panel on each flank stands 2 mm off it, which a map-scale depth buffer cannot tell apart.
                a['POSITION'] = a['POSITION'].copy()
                x = a['POSITION'][:, 0]
                x[np.abs(x) > 2.001] = np.sign(x[np.abs(x) > 2.001]) * 2.015
                # So do the ends of the lit header, which lie in the flanks' own plane.
                y, z = a['POSITION'][:, 1], a['POSITION'][:, 2]
                head = (np.abs(np.abs(x) - 2) < .0015) & (y > 2.26) & (y < 2.595) & (z > 1.38)
                x[head] = np.sign(x[head]) * 2.008
                z[(y > 2.26) & (y < 2.595) & (z > 1.497)] += .014
            if name == 'restroom':
                # Its walls stop just under the band over the shopfronts instead of in it.
                a['POSITION'] = a['POSITION'].copy()
                y = a['POSITION'][:, 1]
                y[y > 2.795] = 2.715
            colour = np.rint(srgb(a['COLOR_0'][:, :3]) * 255).astype(int)
            if material == 'glass':
                part, finish = 'clear', np.full(n, FINISH['glass'])
            else:
                part = 'solid'
                cell = np.floor(a['TEXCOORD_0'][:, 0] * 8).astype(int) + 8 * np.floor(a['TEXCOORD_0'][:, 1] * 2).astype(int)
                finish = np.array([FINISH[CELLS[c]] if c < 9 else FINISH['glow'] for c in cell])
                for k, light in LIT.items():
                    colour[cell == k] = light
            kit.setdefault(name, {}).setdefault(part, []).append(
                (rows(a['POSITION'], a['NORMAL'], np.ones(n), colour, finish, np.zeros((n, 2))), faces))
    joined = {}
    for name in sorted(kit):
        joined[name] = {}
        for part, pieces in kit[name].items():
            start, corners, faces = 0, [], []
            for r, f in pieces:
                corners.append(r)
                faces.append(f + start)
                start += len(r)
            joined[name][part] = welded(np.concatenate(corners), np.concatenate(faces))
    return joined, outside


def glb(kit):
    corners, faces, meshes, accessors, modules = [], [], [], [], {}
    at = first = 0
    total = sum(len(r) for m in kit.values() for r, _ in m.values())
    for name, parts in kit.items():
        primitives, modules[name] = [], {}
        for part in ('solid', 'clear'):
            if part not in parts:
                continue
            r, f = parts[part]
            k, base = len(accessors), at * VERTEX.itemsize
            accessors += [
                {'bufferView': 0, 'byteOffset': base, 'componentType': 5126, 'count': len(r), 'type': 'VEC3',
                 'min': [float(v) for v in r['p'].min(0)], 'max': [float(v) for v in r['p'].max(0)]},
                {'bufferView': 0, 'byteOffset': base + 12, 'componentType': 5120, 'normalized': True, 'count': len(r), 'type': 'VEC3'},
                {'bufferView': 0, 'byteOffset': base + 16, 'componentType': 5121, 'normalized': True, 'count': len(r), 'type': 'VEC4'},
                {'bufferView': 0, 'byteOffset': base + 20, 'componentType': 5123, 'normalized': True, 'count': len(r), 'type': 'VEC2'},
                {'bufferView': 1, 'byteOffset': first * 2, 'componentType': 5123, 'count': len(f), 'type': 'SCALAR'}]
            primitives.append({'attributes': {'POSITION': k, 'NORMAL': k + 1, '_PAINT': k + 2, 'TEXCOORD_0': k + 3},
                               'indices': k + 4, 'material': int(part == 'clear')})
            modules[name][part] = [at, len(r), first, len(f)]
            assert len(r) < 65536, name
            corners.append(r)
            faces.append(f.astype('<u2'))
            at += len(r)
            first += len(f)
        modules[name]['low'] = [round(float(min(p[0]['p'][:, i].min() for p in parts.values())), 3) for i in range(3)]
        modules[name]['high'] = [round(float(max(p[0]['p'][:, i].max() for p in parts.values())), 3) for i in range(3)]
        meshes.append({'name': name, 'primitives': primitives})
    assert at == total
    vertex, index = np.concatenate(corners).tobytes(), np.concatenate(faces).tobytes()
    index += b'\0' * (-len(index) % 4)
    doc = {'asset': {'version': '2.0', 'generator': f'build_terminal_kit.py {VERSION}'},
           'extensionsUsed': ['KHR_mesh_quantization'], 'extensionsRequired': ['KHR_mesh_quantization'],
           'scene': 0, 'scenes': [{'nodes': list(range(len(meshes)))}],
           'nodes': [{'name': m['name'], 'mesh': i} for i, m in enumerate(meshes)], 'meshes': meshes,
           'materials': [{'name': 'solid', 'pbrMetallicRoughness': {'metallicFactor': 0, 'roughnessFactor': .6}},
                         {'name': 'clear', 'alphaMode': 'BLEND', 'doubleSided': True,
                          'pbrMetallicRoughness': {'baseColorFactor': [.85, .92, .93, .25], 'metallicFactor': 0, 'roughnessFactor': .1}}],
           'accessors': accessors,
           'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(vertex), 'byteStride': VERTEX.itemsize, 'target': 34962},
                           {'buffer': 0, 'byteOffset': len(vertex), 'byteLength': len(index), 'target': 34963}],
           'buffers': [{'byteLength': len(vertex) + len(index)}], 'extras': {'modules': modules}}
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    body = vertex + index
    return (struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(body)) + struct.pack('<I4s', len(text), b'JSON') + text
            + struct.pack('<I4s', len(body), b'BIN\0') + body), modules


def script(outside, kit='KIT'):
    """The outside parts as a page module: places in millimetres, normals whose length is the occlusion."""
    lines, count = [], {}
    for name in sorted(outside):
        groups = []
        for material in sorted(outside[name]):
            p, n, shade, f = outside[name][material]
            mm = np.rint(p * 1000)
            assert np.abs(mm).max() < 32767
            unit = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
            shade = np.rint(np.clip(shade, .25, 1) * 16)[:, None] / 16      # sixteen steps are finer than the eye here
            table, faces = welded(np.concatenate([mm, np.rint(unit * shade * 127)], 1).astype('<i2'), f)
            data = table[:, :3].astype('<i2').tobytes() + table[:, 3:].astype('i1').tobytes()
            data += b'\0' * (len(data) % 2) + faces.astype('<u2').tobytes()
            groups.append(f"['{material}',{len(table)},{len(faces)},'{base64.b64encode(data).decode()}']")
            count[name] = count.get(name, 0) + len(faces) // 3
        lines.append(f"  {name}: [{','.join(groups)}],")
    text = ('// Written by tools/visual_assets/build_terminal_kit.py from the parts blender/terminal_kit_parts.py models.\n'
            '// Do not edit. A part is a list of [what it is made of, corners, indices, data]; vertiport_kit.js reads it.\n'
            f"export const {kit}_VERSION = '{VERSION}';\nexport const {kit} = {{\n" + '\n'.join(lines) + '\n};\n')
    return text.encode(), count


def publish():
    kit, outside = rooms()
    room, modules = glb(kit)
    page, count = script({n: v for n, v in outside.items() if n not in STREET})
    street, stands = script({n: outside[n] for n in STREET}, 'STREET')
    record = {
        'schema_version': 1, 'generator': f'tools/visual_assets/build_terminal_kit.py ({VERSION})', 'purpose': 'visual_only',
        'source': {'file': 'source/parts.glb', 'sha256': sha(HOME / 'source/parts.glb'),
                   'model': 'tools/visual_assets/blender/terminal_kit_parts.py'},
        'furniture': {f'{n}.glb': sha(FURNITURE / f'{n}.glb') for n in USED},
        'finishes': FINISH,
        'rooms': {'file': 'terminal_kit.glb', 'bytes': len(room), 'sha256': hashlib.sha256(room).hexdigest(),
                  'triangles': {n: sum(m[p][3] for p in ('solid', 'clear') if p in m) // 3 for n, m in modules.items()}},
        'outside': {'file': 'visualization/web/vertiport_kit_data.js', 'bytes': len(page),
                    'sha256': hashlib.sha256(page).hexdigest(), 'triangles': count},
        'street': {'file': 'visualization/web/vertiport_street_data.js', 'bytes': len(street),
                   'sha256': hashlib.sha256(street).hexdigest(), 'triangles': stands}}
    return {HOME / 'terminal_kit.glb': room, SCRIPT: page, STREET_SCRIPT: street,
            HOME / 'manifest.json': (json.dumps(record, indent=2, ensure_ascii=False) + '\n').encode()}


def main():
    ask = argparse.ArgumentParser()
    ask.add_argument('--check', action='store_true', help='compare with what is published, write nothing')
    check = ask.parse_args().check
    stale = []
    for path, data in publish().items():
        if check:
            if not path.exists() or path.read_bytes() != data:
                stale.append(path.name)
        else:
            path.write_bytes(data)
            print(path.relative_to(ROOT).as_posix(), len(data))
    if stale:
        raise SystemExit('not as built: ' + ', '.join(stale))


if __name__ == '__main__':
    main()
