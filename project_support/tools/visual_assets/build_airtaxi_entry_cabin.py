"""Fit a four-place, face-to-face passenger bay inside the existing AirTaxi shell."""
import argparse
import copy
import hashlib
import json
from pathlib import Path

import numpy as np

import cabin_people
from cabin_detail_geometry import Furniture
from mesh_inside import Shell
from split_rotor_nodes import add_accessor, centre_of, islands_of, read_accessor, read_glb, write_glb


SOURCE = 'detailed_cabin_model.glb'
SOURCE_SHA = 'd36b05bfc59e9334827289a159a3e12257efde31b1099bfbb138b23f28debeb1'
OUTPUT = 'entry_cabin_model.glb'
AFT_JAMB, FORWARD_JAMB = -.45, .35  # aft and forward ends of the original side cut
BOARDING_X = -.07
AFT_FLOOR_X = -.935
SEAT_TOP = .62 * .48               # where the hips rest above the occupant node, file units: the KP-2A seat that
                                    # build_realistic_cabins.py puts in after this (0.62 x the cabin's seat unit; the
                                    # kit seat this cabin is drawn with stands 0.34)
REACH_M = .42                       # a seated passenger's ankles ahead of the hips
PASSENGERS = ('aerodt_person_03', 'aerodt_person_04', 'aerodt_person_06', 'aerodt_person_08')
PILOT = 'aerodt_pilot_01'


def seat_layout(cockpit, scale, nodes):
    # The forward row backs onto the cockpit partition at x=.807. The aft
    # rail shoes rest on the extended floor. Neither the pilot nor the rows
    # need to change size to provide a transverse boarding passage.
    approaches = []
    for k, name in enumerate(cockpit['seat_nodes']):
        seat = nodes[name]
        occupied = nodes[cockpit['occupant_nodes'][k]]
        view = cockpit['viewpoints'][k]
        facing = -1 if k < 2 else 1
        centre = .505 if k < 2 else -.645
        for node in (seat, occupied):
            node['translation'][0] = centre
            if facing < 0:
                node['rotation'] = [0, 1, 0, 0]
        # Original eye station, 6% of the pinned seat's .48-unit pitch scale.
        view['eye'][0] = centre + facing * .0288
        view['forward'] = [facing, 0, 0]
        # Approach from the aisle to the space in front of the cushion.
        approaches.append([(centre + facing * .425) * scale, seat['translation'][2] * scale])

    floor = nodes['Cabin_floor']
    floor['translation'][0] = (AFT_FLOOR_X + 2.236) / 2
    floor['scale'][0] = 2.236 - AFT_FLOOR_X
    return approaches


def float_vectors(doc, binary, accessor):
    width = {'VEC3': 3, 'VEC4': 4}[accessor['type']]
    if accessor['componentType'] != 5126:
        raise ValueError('Expected float vectors in the AirTaxi cabin')
    view = doc['bufferViews'][accessor['bufferView']]
    return np.ndarray((accessor['count'], width), dtype='<f4', buffer=binary,
                      offset=view.get('byteOffset', 0) + accessor.get('byteOffset', 0),
                      strides=(view.get('byteStride', width * 4), 4))


def fit_rear_bulkhead(doc, binary, nodes):
    # The detailed kit batched the three fixtures by material. Their named nodes
    # mark the original centres, but moving those empty nodes alone moves no faces.
    offset = AFT_FLOOR_X - nodes['Premium_rear_bulkhead']['translation'][0]
    mesh = doc['meshes'][nodes['detailed_cabin_20260923']['mesh']]
    primitives = {doc['materials'][p['material']]['name']: p for p in mesh['primitives']}
    for name, material in [('Premium_rear_bulkhead', 'liner'), ('Premium_rear_access_panel', 'shell'),
                           ('Premium_rear_panel_grip', 'metal')]:
        centre = nodes[name]['translation']
        prim = primitives['detailed_cabin_20260923_' + material]
        accessor = doc['accessors'][prim['attributes']['POSITION']]
        positions = float_vectors(doc, binary, accessor)
        indices = np.asarray(read_accessor(doc, binary, prim['indices'])).ravel()
        pieces = islands_of(positions, indices)
        matches = [piece for piece in pieces if np.allclose(centre_of(positions, piece), centre, atol=1e-5, rtol=0)]
        if len(matches) != 1:
            raise ValueError(f'Expected one piece of cabin trim at {name}')
        positions[matches[0], 0] += offset
        accessor['min'][0] = float(positions[:, 0].min())
        accessor['max'][0] = float(positions[:, 0].max())
        centre[0] += offset


def clear_fixed_trim(doc, binary, nodes):
    # The side pads are rounded boxes. Retain their rounded ends at each jamb.
    for side in (-1, 1):
        n = nodes[f'Cabin_side_liner_{side}']
        second = copy.deepcopy(n)
        second['name'] += '_forward'
        for part, lo, hi in ((n, -.60, AFT_JAMB), (second, FORWARD_JAMB, .90)):
            part['translation'][0] = (lo + hi) / 2
            part['scale'][0] = (hi - lo) / 1.5
        parent = next(p for p in doc['nodes'] if any(doc['nodes'][i] is n for i in p.get('children', [])))
        parent['children'].append(len(doc['nodes']))
        doc['nodes'].append(second)

    # The detailed cabin source added continuous rubber trim, expansion joints
    # and grab handles *after* the doors were cut. Only the unsupported trim
    # across the opening is removed. Passenger seat fittings are separate meshes.
    mesh = doc['meshes'][nodes['detailed_cabin_20260923']['mesh']]
    for prim in mesh['primitives']:
        material = doc['materials'][prim['material']]['name']
        if material not in ('detailed_cabin_20260923_rubber', 'detailed_cabin_20260923_metal'):
            continue
        points = np.asarray(read_accessor(doc, binary, prim['attributes']['POSITION']))
        ids = np.asarray(read_accessor(doc, binary, prim['indices'])).reshape(-1, 3)
        tri = points[ids]
        remove = ((np.abs(tri[:, :, 2]).min(1) > .69) & (tri[:, :, 1].min(1) > .78)
                  & (tri[:, :, 1].max(1) < 1.10) & (tri[:, :, 0].max(1) > AFT_JAMB)
                  & (tri[:, :, 0].min(1) < FORWARD_JAMB))
        if not remove.any():
            raise ValueError(f'{material}: expected the dimensional trim across the hatch')
        prim['indices'] = add_accessor(doc, binary, ids[~remove].reshape(-1, 1),
                                       kind='SCALAR', component=5125, target=34963)


def fit_entry(doc, binary, nodes):
    roots = doc['scenes'][doc.get('scene', 0)]['nodes']
    surfaces = Furniture()
    trim = next(i for i, m in enumerate(doc['materials']) if m['name'] == 'Cabin_trim')
    widths = []
    for name, side in [('left', 1), ('right', -1)]:
        door = nodes[f'Ground_door_{name}']
        origin = np.asarray(door['translation'])
        mesh = doc['meshes'][door['mesh']]
        mesh['primitives'] = [p for p in mesh['primitives']
                              if doc['materials'][p['material']]['name'] in ('AirTaxi_Paint', 'AirTaxi_Glass')]
        faces = []
        for prim in mesh['primitives']:
            pos = np.asarray(read_accessor(doc, binary, prim['attributes']['POSITION'])) + origin
            ids = np.asarray(read_accessor(doc, binary, prim['indices'])).reshape(-1, 3)
            faces.append(pos[ids])
        shell = Shell(faces)

        def skin(x, y):
            return side * max(side * shell.reach([x, y, 0], 2))

        # Place the vertical pin just outside the foremost moulded edge. Keep
        # every original pane and its fitted inner lining registered when closed.
        edge = np.concatenate([f.reshape(-1, 3) for f in faces])
        pin = origin.copy()
        pin[2] = side * (max(side * edge[np.abs(edge[:, 0] - FORWARD_JAMB) < 1e-6, 2]) + .004)
        child = {'name': f'AirTaxi_entry_panel_{name}', 'mesh': door.pop('mesh'),
                 'translation': (origin - pin).tolist(), 'children': door.pop('children')}
        door['translation'] = pin.tolist()
        door['children'] = [len(doc['nodes'])]
        doc['nodes'].append(child)

        # Bridge the actual gap from the flat floor to the curved sill. Use the
        # measured outer skin at each station; the edge stays under the door.
        xs = np.linspace(AFT_JAMB + .001, FORWARD_JAMB - .001, 33)
        widths.append(abs(skin(BOARDING_X, .731)))
        for x0, x1 in zip(xs[:-1], xs[1:]):
            section = [[x0, .7175, side * .824], [x0, .728, skin(x0, .731) - .004 * side],
                       [x1, .728, skin(x1, .731) - .004 * side], [x1, .7175, side * .824]]
            if side < 0:
                section.reverse()
            p = np.asarray(section)
            normal = np.cross(p[1] - p[0], p[2] - p[0])
            normal /= np.linalg.norm(normal)
            surfaces.append(trim, p, [normal] * 4, p[:, [0, 2]], [0, 1, 2, 0, 2, 3])
    name = 'AirTaxi_boarding_sills'
    roots.append(len(doc['nodes']))
    doc['nodes'].append({'name': name, 'mesh': surfaces.write(doc, binary, name)})
    return sum(widths) / len(widths)


def normalize_clipped_frames(doc, binary):
    """The source door cut linearly interpolated its shading directions."""
    accessors = {idx for mesh in doc['meshes'] for primitive in mesh['primitives']
                 for name, idx in primitive['attributes'].items() if name in ('NORMAL', 'TANGENT')}
    for idx in accessors:
        accessor = doc['accessors'][idx]
        arr = float_vectors(doc, binary, accessor)
        lengths = np.linalg.norm(arr[:, :3], axis=1)
        bad = np.abs(lengths - 1) > 1e-5
        if bad.any():
            if np.min(lengths) < 1e-8:
                raise ValueError('Zero shading vector on AirTaxi source')
            arr[bad, :3] /= lengths[bad, None]
            if 'min' in accessor:
                accessor['min'] = arr.min(0).tolist()
            if 'max' in accessor:
                accessor['max'] = arr.max(0).tolist()


def build(source, output):
    path = source / SOURCE
    if hashlib.sha256(path.read_bytes()).hexdigest() != SOURCE_SHA:
        raise ValueError('Unexpected AirTaxi detailed cabin input')
    meta = json.loads((source / 'asset.json').read_text(encoding='utf-8'))
    doc, binary = read_glb(path)
    nodes = {n['name']: n for n in doc['nodes'] if 'name' in n}
    flight, cockpit = meta['flight_visual'], meta['cockpit']
    scale = flight['display_extent_m'] / flight['measured_extent_m']
    approaches = seat_layout(cockpit, scale, nodes)
    fit_rear_bulkhead(doc, binary, nodes)
    clear_fixed_trim(doc, binary, nodes)
    threshold_z = fit_entry(doc, binary, nodes)
    cockpit['ground_door'].update(forward_m=BOARDING_X * scale, right_m=threshold_z * scale,
                                  height_m=.728 * scale, cabin_path={
                                      'floor_height_m': .735 * scale, 'walk_height_m': 1.60,
                                      'walk_width_m': .43,
                                      'seat_approaches_m': approaches})
    cockpit['interior'] = 'Four-place illustrative club cabin fitted to the Project AirSim AirTaxi shell.'
    # The people aboard, as the figures that walk to the door (cabin_people.py): the cushion stands SEAT_TOP above
    # the occupant node, which stands on the cabin floor.
    flight['cabin_people'] = cabin_people.seat_people(doc, binary, cockpit, unit=1.0 / scale, seat_m=SEAT_TOP * scale,
                                                      reach_m=REACH_M, passengers=PASSENGERS, pilot=PILOT, tag='AirTaxi')
    output.mkdir(parents=True, exist_ok=True)
    derivative = output / OUTPUT
    normalize_clipped_frames(doc, binary)
    write_glb(derivative, doc, binary)
    flight.update(path=OUTPUT, bytes=derivative.stat().st_size,
                  sha256=hashlib.sha256(derivative.read_bytes()).hexdigest())
    (output / 'asset.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return flight['sha256']


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True, help='AirTaxi asset directory')
    parser.add_argument('--output', type=Path, required=True, help='destination asset directory')
    args = parser.parse_args()
    print(build(args.source, args.output))
