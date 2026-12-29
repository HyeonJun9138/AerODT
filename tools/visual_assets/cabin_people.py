"""The people aboard an aircraft whose cabin was built with the shared occupant nodes (build_uam_cabins.py): each
seated passenger and the pilot as a figure of the cast (build_people.py), not the fifteen ellipsoids it had.

The KP-2A was given its people first (kp2a_cabin_people.py, 2026-11-23). On every other aircraft the people walked
to the door as figures of the cast and, once aboard, sat as ellipsoids (user, the same day: "when they board they
turn back into that?"). This does for any such cabin what that did for the KP-2A: a figure posed sitting on the
aircraft's own seat, written into the flight model as a plain mesh under the node the page already shows and hides
(`Cabin_occupant_NN`), and a pilot under a new node `Cabin_occupant_pilot` on the pilot's seat (named in the
cockpit record as `pilot_node`, which the page shows except to whoever is sitting in it).

An occupant node of these cabins stands on the cabin floor at the seat, faces its +X, and is hidden by a scale of
`occupant_default_scale`; the file is in its own units (`unit` of them to a metre). Nothing here decides who is
aboard: the schedule does, and the page shows the nodes it names.
"""
from __future__ import annotations

import numpy as np

import build_people as people

VERSION = 'cabin_people_20261123'
CABIN_SHADE = 0.66                        # a figure indoors is drawn this much darker than one in the open (as the KP-2A's)
PILOT_NODE = 'Cabin_occupant_pilot'


def seated(asset_id, seat_m, reach_m, *, hands=None, grips=None, hip_forward_m=0.0):
    """A figure of the cast sitting on a seat `seat_m` high, ankles `reach_m` ahead of the hips: metres, hips over the
    origin, facing +Z, with its texture. `grips` {'stick', 'throttle'}: the middles of the two controls, metres from the
    seat node (x forward, y up, z right), closes a pilot's hands on them."""
    spec = dict(people.CAST[asset_id], extras=tuple(e for e in people.CAST[asset_id].get('extras', ()) if e in ('ear_defenders', 'cap')))
    if grips: spec['holds_controls'] = True
    body = people.assemble(spec)
    pose = people.sit_pose(0.2, seat=seat_m, reach=reach_m, recline=9.0, hands=hands)
    if grips:
        from kp2a_cabin_people import pilot_pose
        pose = pilot_pose(body, np.zeros(3), {k: np.asarray(v, float) for k, v in grips.items()}, pose=pose, unit=1.0, hip_forward=hip_forward_m)
    positions = people.skinned(body['positions'], body['weights'], body['joints'], pose, body['scale'])
    normals = people.skinned_normals(body['normals'], body['weights'], body['joints'], pose)
    return dict(positions=positions, normals=normals, colours=body['colours'] * CABIN_SHADE, uv=body['uv'], faces=body['faces'],
                texture=people.face_texture(spec))


def _append(doc, blob, array, kind, component, target=None, normalized=False, bounds=False):
    array = np.ascontiguousarray(array)
    blob.extend(b'\0' * (-len(blob) % 4))
    view = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': array.nbytes}
    if target:
        view['target'] = target
    blob.extend(array.tobytes())
    doc['bufferViews'].append(view)
    accessor = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
    if normalized:
        accessor['normalized'] = True
    if bounds:
        accessor['min'] = [float(v) for v in array.min(axis=0)]
        accessor['max'] = [float(v) for v in array.max(axis=0)]
    doc['accessors'].append(accessor)
    return len(doc['accessors']) - 1


def _placed(figure, unit, hip_forward_m, figure_scale=1.0):
    """A figure's vertices and normals in the seat's own frame: file units, +X the way the seat faces."""
    turn = np.array([[0, 0, 1.0], [0, 1.0, 0], [-1.0, 0, 0]])                # the figure's +Z to the seat's +X
    return (figure['positions'] * figure_scale + [0, 0, hip_forward_m]) @ turn.T * unit, figure['normals'] @ turn.T


def _mesh(doc, blob, name, figure, unit, hip_forward_m, figure_scale=1.0):
    """The figure as a mesh of the document in the seat's own frame: file units, +X the way the seat faces."""
    positions, normals = _placed(figure, unit, hip_forward_m, figure_scale)
    blob.extend(b'\0' * (-len(blob) % 4))
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(figure['texture'])})
    blob.extend(figure['texture'])
    doc.setdefault('images', []).append({'name': name + '_face', 'bufferView': len(doc['bufferViews']) - 1, 'mimeType': 'image/png'})
    doc.setdefault('samplers', []).append({'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071})
    doc.setdefault('textures', []).append({'source': len(doc['images']) - 1, 'sampler': len(doc['samplers']) - 1})
    doc['materials'].append({'name': name, 'pbrMetallicRoughness': {'baseColorTexture': {'index': len(doc['textures']) - 1},
                                                                    'metallicFactor': 0.0, 'roughnessFactor': 0.82}})
    rgba = np.c_[np.clip(figure['colours'], 0, 1), np.ones(len(positions))]
    primitive = {'attributes': {
        'POSITION': _append(doc, blob, positions.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': _append(doc, blob, normals.astype(np.float32), 'VEC3', 5126, 34962),
        'TEXCOORD_0': _append(doc, blob, figure['uv'].astype(np.float32), 'VEC2', 5126, 34962),
        'COLOR_0': _append(doc, blob, np.uint16(np.rint(rgba * 65535)), 'VEC4', 5123, 34962, normalized=True)},
        'indices': _append(doc, blob, figure['faces'].astype(np.uint32).reshape(-1, 1), 'SCALAR', 5125, 34963),
        'material': len(doc['materials']) - 1, 'mode': 4}
    doc['meshes'].append({'name': name, 'primitives': [primitive]})
    return len(doc['meshes']) - 1


def seat_people(doc, blob, profile, *, unit, seat_m, reach_m, passengers, pilot=None, pilot_seat='Cabin_pilot',
                hip_forward_m=0.0, tag='Cabin', tool='tools/visual_assets/cabin_people.py', figure_scale=1.0):
    """Seat `passengers` (cast ids, one per occupant node in order) and, if given, the `pilot` in the document (changed
    in place; `blob` a bytearray). Sets the cockpit record's `pilot_node`. Returns the record for asset.json.

    `figure_scale` below one draws the people smaller, for a cabin built smaller than a person (the figures are posed
    for the seat at full size and then scaled with it, as the ellipsoids they replace were)."""
    nodes = {node.get('name'): (index, node) for index, node in enumerate(doc['nodes'])}
    hidden = float(profile['occupant_default_scale'])
    record = {'version': VERSION, 'tool': tool, 'seat_m': round(seat_m, 3), 'reach_m': round(reach_m, 3), 'passengers': {},
              **({'figure_scale': round(figure_scale, 3)} if figure_scale != 1.0 else {})}

    def figure_node(name, asset_id, undo, **pose):
        figure = seated(asset_id, seat_m / figure_scale, reach_m / figure_scale, **pose)
        doc['nodes'].append({'name': name + '_figure', 'mesh': _mesh(doc, blob, name.replace('Cabin_', tag + '_'), figure, unit, hip_forward_m,
                                                                      figure_scale),
                             'scale': [float(v) for v in undo]})
        return len(doc['nodes']) - 1, len(figure['faces'])

    for name, asset_id in zip(profile['occupant_nodes'], passengers):
        index, node = nodes[name]
        scale = np.array(node.get('scale', [hidden] * 3), float) / hidden      # a seat's own proportions, which a body does not share
        child, triangles = figure_node(name, asset_id, 1.0 / scale)
        node['children'] = [child]                                              # the ellipsoids are let go
        record['passengers'][name] = {'figure': asset_id, 'triangles': triangles}
    if pilot and pilot_seat in nodes:
        seat_index, seat = nodes[pilot_seat]
        cabin = next(node for node in doc['nodes'] if seat_index in node.get('children', []))
        # the pilot's hands are on the controls at the ends of the armrests rather than in the lap
        child, triangles = figure_node(PILOT_NODE, pilot, [1.0, 1.0, 1.0], hands=(-12.0, 58.0))
        doc['nodes'].append({'name': PILOT_NODE, 'translation': list(seat['translation']), 'scale': [hidden] * 3, 'children': [child],
                             **({'rotation': seat['rotation']} if 'rotation' in seat else {}), 'extras': {'illustration_only': True}})
        cabin['children'].append(len(doc['nodes']) - 1)
        profile['pilot_node'] = PILOT_NODE
        record['pilot'] = {'node': PILOT_NODE, 'figure': pilot, 'triangles': triangles}
    doc['buffers'] = [{'byteLength': len(blob)}]
    return record


# ---- the last step on an aircraft whose cabin pipeline is its own -------------------------------------------------
# Joby S4, AMVLAB and X-57 are drawn from models finished by different tools, each of which writes the whole asset
# record again when re-run (and would drop what later steps added to it). Their people are therefore the last step,
# on the flight model as it is: once, from the model without people, whose hash is kept in the record. To seat them
# again, rebuild that model first.
# The Joby S4 and the AMVLab are seated by refit_uam_cabins.py since 2026-12-14 (full size, as many as each holds: the
# Joby four, the AMVLab six), which takes its passengers from here.
CAST_ABOARD = {
    'joby_s4': {'passengers': ('aerodt_person_02', 'aerodt_person_07', 'aerodt_person_05', 'aerodt_person_01'),
                'pilot': 'aerodt_pilot_01'},
    'amvlab_evtol': {'passengers': ('aerodt_person_01', 'aerodt_person_04', 'aerodt_person_05', 'aerodt_person_06',
                                    'aerodt_person_03', 'aerodt_person_08'),
                     'pilot': 'aerodt_pilot_01'},
    'x_57': {'passengers': ('aerodt_person_06', 'aerodt_person_03', 'aerodt_person_08', 'aerodt_person_05'), 'pilot': None},
}
REACH_M = 0.42
SEAT_M = 0.45                    # a full-size seat's cushion: a cabin whose seats stand lower seats smaller people
# The KP-2A contoured seat that build_realistic_cabins.py puts into a cabin: where the hips rest is this fraction of the
# cabin's seat unit (build_uam_cabins.LAYOUTS[id]['seat']) above the seat node, as kp2a_cabin_people.seat_top has it.
# (The highest point of its upholstery is the thigh roll at its front edge, 3 to 6 cm higher: not where one sits.)
KP2A_CUSHION = 0.62
TRANSPLANT_NODE = 'Cockpit_KP2A_transplant'


def kp2a_seat_units(asset_id):
    """The cushion of the KP-2A seat in this aircraft's cabin, file units above the seat node."""
    from build_uam_cabins import LAYOUTS
    return KP2A_CUSHION * LAYOUTS[asset_id]['seat']


def reseat(asset_id, seat_units, fleet=None):
    """Sit the people already in an aircraft's flight model on a cushion `seat_units` high instead (its seats were
    changed under them): each figure is posed again for that height, at the size and place it had, and written over
    its own vertices. Nothing else in the model changes. Returns a summary."""
    import hashlib
    import json
    from pathlib import Path
    from split_rotor_nodes import read_glb, write_glb
    fleet = Path(fleet) if fleet else Path(__file__).resolve().parents[2] / 'models/visual_assets/aircraft/civilian'
    folder = fleet / asset_id
    raw_meta = (folder / 'asset.json').read_bytes()
    meta = json.loads(raw_meta)
    flight = meta['flight_visual']
    record = flight['cabin_people']
    path = folder / flight['path']
    doc, blob = read_glb(path)
    scale = float(flight['display_extent_m']) / float(flight['measured_extent_m'])
    shrink = float(record.get('figure_scale', 1.0))
    seat_m, reach_m, hip = seat_units * scale, float(record['reach_m']), float(record.get('hip_forward_m', 0.0))
    nodes = {node.get('name'): node for node in doc['nodes']}
    figures = [(name + '_figure', entry['figure'], {}) for name, entry in record['passengers'].items()]
    if record.get('pilot'):
        figures.append((record['pilot']['node'] + '_figure', record['pilot']['figure'], {'hands': (-12.0, 58.0)}))
    for node_name, asset, pose in figures:
        primitive = doc['meshes'][nodes[node_name]['mesh']]['primitives'][0]
        positions, normals = _placed(seated(asset, seat_m / shrink, reach_m / shrink, **pose), 1.0 / scale, hip, shrink)
        for key, values in (('POSITION', positions), ('NORMAL', normals)):
            accessor = doc['accessors'][primitive['attributes'][key]]
            view = doc['bufferViews'][accessor['bufferView']]
            data = np.ascontiguousarray(values, np.float32).tobytes()
            if accessor['count'] != len(values) or view.get('byteStride', 12) != 12 or len(data) > view['byteLength']:
                raise ValueError(f'{asset_id}: {node_name} is not the figure it was')
            start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
            blob[start:start + len(data)] = data
            if key == 'POSITION':
                accessor['min'] = [float(v) for v in values.min(axis=0)]
                accessor['max'] = [float(v) for v in values.max(axis=0)]
    before = record['seat_m']
    record.update(seat_m=round(seat_m, 3), seat_top_units=round(seat_units, 4), seat_rule='kp2a_cushion')
    temporary = path.with_suffix('.glb.tmp')
    write_glb(temporary, doc, blob)
    temporary.replace(path)
    out = path.read_bytes()
    flight.update(sha256=hashlib.sha256(out).hexdigest(), bytes=len(out))
    newline = b'\r\n' if b'\r\n' in raw_meta else b'\n'
    text = json.dumps(meta, ensure_ascii=b'\\u' in raw_meta, indent=2) + '\n'
    (folder / 'asset.json').write_bytes(text.encode('utf-8').replace(b'\n', newline))
    return {'asset': asset_id, 'seat_m': [before, round(seat_m, 3)], 'figures': len(figures)}


def seat_top(doc, blob, seat_name, metres_per_unit):
    """How high the cushion of a seat stands above the seat node, file units: the highest upward-facing surface just
    ahead of the node (where a person's thighs rest), below the armrests."""
    import glb_scene
    world = glb_scene.world_matrices(doc)
    index = next((k for k in world if doc['nodes'][k].get('name') == seat_name), None)
    if index is None:
        return None
    origin, axes = world[index][:3, 3], world[index][:3, :3]
    tris = np.asarray(glb_scene.triangles(doc, blob, keep=lambda node, material: node.startswith(seat_name + '_')), float)
    if not len(tris):
        return None
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12
    local = (tris.mean(axis=1) - origin) @ axes / (np.linalg.norm(axes, axis=0) ** 2)
    unit = 1.0 / metres_per_unit
    ahead = (local[:, 0] > 0.03 * unit) & (local[:, 0] < 0.20 * unit) & (np.abs(local[:, 2]) < 0.10 * unit)
    band = (local[:, 1] > 0.08 * unit) & (local[:, 1] < 0.62 * unit) & (normals @ (axes[:, 1] / np.linalg.norm(axes[:, 1])) > 0.8)
    chosen = local[ahead & band]
    return float(chosen[:, 1].max()) if len(chosen) else None


def seat_aircraft(asset_id, fleet=None):
    """Seat the cast in one aircraft's flight model in place, and say so in its record. Returns a summary."""
    import hashlib
    import json
    from pathlib import Path
    from split_rotor_nodes import read_glb, write_glb
    fleet = Path(fleet) if fleet else Path(__file__).resolve().parents[2] / 'models/visual_assets/aircraft/civilian'
    folder = fleet / asset_id
    raw_meta = (folder / 'asset.json').read_bytes()
    meta = json.loads(raw_meta)
    flight, cockpit = meta['flight_visual'], meta['cockpit']
    path = folder / flight['path']
    data = path.read_bytes()
    if flight.get('cabin_people', {}).get('version') == VERSION and flight.get('sha256') == hashlib.sha256(data).hexdigest():
        return {'asset': asset_id, 'skipped': 'already seated; rebuild the model without people to seat them again'}
    doc, blob = read_glb(path)
    names = {node.get('name') for node in doc['nodes']}
    if any(name and name.endswith('_figure') for name in names):
        raise ValueError(f'{asset_id}: the model already has figures; rebuild it without people first')
    scale = float(flight['display_extent_m']) / float(flight['measured_extent_m'])
    if TRANSPLANT_NODE in names:                       # the KP-2A seats: their cushion, not their thigh roll
        top = kp2a_seat_units(asset_id)
    else:
        seats = [seat_top(doc, blob, name, scale) for name in cockpit.get('seat_nodes', [])]
        seats = [s for s in seats if s]
        if not seats:
            raise ValueError(f'{asset_id}: no seat cushion found')
        top = float(np.median(seats))
    cast = CAST_ABOARD[asset_id]
    shrink = min(1.0, top * scale / SEAT_M)                 # a cabin smaller than a person seats a person to its size
    record = seat_people(doc, blob, cockpit, unit=1.0 / scale, seat_m=top * scale, reach_m=REACH_M * shrink, figure_scale=shrink,
                         passengers=cast['passengers'][:len(cockpit['occupant_nodes'])], pilot=cast['pilot'],
                         tag=asset_id.split('_')[0].upper())
    record.update(seat_top_units=round(top, 4), source=flight['path'], source_sha256=hashlib.sha256(data).hexdigest())
    temporary = path.with_suffix('.glb.tmp')
    write_glb(temporary, doc, blob)
    temporary.replace(path)
    out = path.read_bytes()
    flight.update(sha256=hashlib.sha256(out).hexdigest(), bytes=len(out), cabin_people=record)
    newline = b'\r\n' if b'\r\n' in raw_meta else b'\n'
    text = json.dumps(meta, ensure_ascii=b'\\u' in raw_meta, indent=2) + '\n'
    (folder / 'asset.json').write_bytes(text.encode('utf-8').replace(b'\n', newline))
    return {'asset': asset_id, 'seat_m': round(top * scale, 3), 'figure_scale': round(shrink, 3), 'bytes': [len(data), len(out)],
            'pilot': cast['pilot']}


if __name__ == '__main__':
    import sys
    if sys.argv[1:2] == ['--reseat-kp2a']:          # the people already aboard, onto the KP-2A seats put in under them
        for asset in sys.argv[2:]:
            print(reseat(asset, kp2a_seat_units(asset)))
    else:
        for asset in sys.argv[1:] or list(CAST_ABOARD):
            print(seat_aircraft(asset))
