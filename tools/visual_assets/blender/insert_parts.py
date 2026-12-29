"""insert_parts.py BASE.glb PARTS.glb OUT.glb [--drop NODE ...]
Puts Blender-made parts into a rig file without sending the rig file through Blender. Every byte of BASE's geometry,
its nodes, materials, UV1 tags and order stay; parts are appended. A part node named "<rig node>__<name>" hangs under
<rig node>, its points taken from file coordinates into that node's frame. A material of a name BASE already has is
BASE's own; a new one is copied (with its pictures). --drop NODE takes the mesh off a node (the node itself stays);
--drop "NODE|MATERIAL" takes only that material's primitives. Under a mirrored rig node the faces are turned round.
Deterministic: same input bytes, same output bytes. Follow with static_mesh_batch.batch_glb."""
import argparse, copy, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from glb_scene import read_glb, accessor, world_matrices
from split_rotor_nodes import write_glb

KIND = {1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4'}


def add(doc, blob, values, target, bounds=False):
    values = np.ascontiguousarray(values)
    code = {'float32': 5126, 'uint16': 5123, 'uint32': 5125, 'uint8': 5121}[values.dtype.name]
    blob.extend(b'\0' * (-len(blob) % 4))
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': values.nbytes, 'target': target})
    blob.extend(values.tobytes())
    rows = values.reshape(len(values), -1)
    record = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': code, 'count': len(rows), 'type': KIND[rows.shape[1]]}
    if bounds:
        record |= {'min': [float(v) for v in rows.min(0)], 'max': [float(v) for v in rows.max(0)]}
    doc['accessors'].append(record)
    return len(doc['accessors']) - 1


def textures(material):
    """Every texture reference inside a material."""
    found = []
    def walk(v, key=''):
        if isinstance(v, dict):
            if key.lower().endswith('texture') and 'index' in v: found.append(v)
            for k, x in v.items(): walk(x, k)
    walk(material)
    return found


def insert(base, parts, output, drop=()):
    doc, raw = read_glb(Path(base)); blob = bytearray(raw)
    new, data = read_glb(Path(parts)); data = bytes(data)
    names = {}
    for i, n in enumerate(doc['nodes']):
        names.setdefault(n.get('name'), []).append(i)
    here, there = world_matrices(doc), world_matrices(new)
    for entry in drop:
        name, _, only = entry.partition('|')
        for i in names[name]:
            if not only:
                doc['nodes'][i].pop('mesh', None)
                continue
            mesh = copy.deepcopy(doc['meshes'][doc['nodes'][i]['mesh']])       # another node may share the original
            left = [p for p in mesh['primitives'] if doc['materials'][p['material']].get('name') != only]
            if len(left) == len(mesh['primitives']): raise SystemExit(f'{entry}: no such material on that node')
            if not left:
                doc['nodes'][i].pop('mesh')
                continue
            mesh['primitives'] = left
            doc['meshes'].append(mesh); doc['nodes'][i]['mesh'] = len(doc['meshes']) - 1
    known = {m.get('name'): i for i, m in enumerate(doc['materials'])}

    def material(index):
        m = copy.deepcopy(new['materials'][index])
        if m['name'] in known: return known[m['name']]
        for t in textures(m):
            tex = copy.deepcopy(new['textures'][t['index']])
            image = copy.deepcopy(new['images'][tex['source']]); view = new['bufferViews'][image['bufferView']]
            at = view.get('byteOffset', 0); blob.extend(b'\0' * (-len(blob) % 4))
            doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': view['byteLength']})
            blob.extend(data[at:at + view['byteLength']])
            image['bufferView'] = len(doc['bufferViews']) - 1
            doc.setdefault('images', []).append(image); tex['source'] = len(doc['images']) - 1
            if 'sampler' in tex:
                doc.setdefault('samplers', []).append(new['samplers'][tex['sampler']]); tex['sampler'] = len(doc['samplers']) - 1
            doc.setdefault('textures', []).append(tex); t['index'] = len(doc['textures']) - 1
        used = set(doc.get('extensionsUsed', [])) | set(m.get('extensions', {}))
        if used: doc['extensionsUsed'] = sorted(used)
        doc['materials'].append(m); known[m['name']] = len(doc['materials']) - 1
        return known[m['name']]

    count = 0
    for i in sorted((i for i, n in enumerate(new['nodes']) if 'mesh' in n), key=lambda i: new['nodes'][i]['name']):
        name = new['nodes'][i]['name']; rig = name.split('__')[0]
        if '__' not in name or len(names.get(rig, [])) != 1: raise SystemExit(f'{name}: no single rig node {rig}')
        if name in names: raise SystemExit(f'{name}: already in the file')
        m = np.linalg.solve(here[names[rig][0]], there[i])
        if np.linalg.det(there[i][:3, :3]) <= 0: raise SystemExit(f'{name}: mirrored; apply the scale in Blender')
        turned = np.linalg.det(m[:3, :3]) < 0                 # the rig node's own frame is a mirror image
        prims = []
        for p in new['meshes'][new['nodes'][i]['mesh']]['primitives']:
            at = {k: accessor(new, data, v) for k, v in p['attributes'].items()}
            pos = (at['POSITION'] @ m[:3, :3].T + m[:3, 3]).astype(np.float32)
            nor = at['NORMAL'] @ np.linalg.inv(m[:3, :3]); nor = (nor / np.linalg.norm(nor, axis=1, keepdims=True)).astype(np.float32)
            a = {'POSITION': add(doc, blob, pos, 34962, True), 'NORMAL': add(doc, blob, nor, 34962)}
            if 'TANGENT' in at:
                t = at['TANGENT'].copy(); t[:, :3] = t[:, :3] @ m[:3, :3].T; t[:, :3] /= np.linalg.norm(t[:, :3], axis=1, keepdims=True)
                if turned: t[:, 3] *= -1
                a['TANGENT'] = add(doc, blob, t.astype(np.float32), 34962)
            for k in sorted(set(at) - set(a)): a[k] = add(doc, blob, at[k].astype(np.float32), 34962)
            f = accessor(new, data, p['indices']).reshape(-1)
            if turned: f = f.reshape(-1, 3)[:, ::-1].reshape(-1)
            prims.append({'attributes': a, 'indices': add(doc, blob, f.astype(np.uint16 if len(pos) < 65536 else np.uint32), 34963),
                          'material': material(p['material']), 'mode': 4})
        doc['meshes'].append({'name': name, 'primitives': prims})
        doc['nodes'].append({'name': name, 'mesh': len(doc['meshes']) - 1})
        doc['nodes'][names[rig][0]].setdefault('children', []).append(len(doc['nodes']) - 1)
        count += 1
    write_glb(output, doc, blob)
    return count


if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('base'); a.add_argument('parts'); a.add_argument('out'); a.add_argument('--drop', nargs='*', default=[])
    a = a.parse_args(); print('parts inserted', insert(a.base, a.parts, a.out, a.drop))
