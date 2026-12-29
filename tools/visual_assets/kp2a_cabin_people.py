"""The people aboard the KP-2A: its four seated passengers and its pilot, as figures of the cast (2026-11-23).

A seated passenger was fifteen ellipsoids (build_uam_cabins.py); the pilot's seat was empty. Each is now one of
the figures the deck's walkers are (build_people.py), posed sitting on this aircraft's own seat (lower than a
bench, legs further out) and written into the flight model as a plain mesh under the node the page already shows
and hides (Cabin_occupant_NN). The pilot is one more such node, Cabin_occupant_pilot, named in the cockpit record
as `pilot_node`: the page shows it except to whoever is sitting in that seat (cabin_passengers.js).

Nothing here decides who is aboard: the schedule does, and the page shows the nodes it names.

2026-12-14: the KP-2A is drawn at its true size (kp2a_scale.py, 10.0 m span), so the people are written at
kp2a_scale.UNIT and are full size. The cabin is 1.20 m high under the wing (the wing's lower skin is the roof over
the front row), so the seats are low, car-like: the cushion 0.27 m above the floor. The front row, under the wing,
seats the two people who sit lowest (sitting height 0.86 and 0.90 m); the aft row, which has 1.27 m, the taller two.
"""
from __future__ import annotations

from functools import lru_cache
import math

import numpy as np

import build_people as people
from kp2a_scale import GROWTH, LAYOUT_METRES_PER_UNIT, UNIT

VERSION = 'kp2a_cabin_people_20261214'
HIP_FORWARD = 0.03                        # the hip joint ahead of the seat's origin, metres
REACH = 0.42                              # a passenger's ankles ahead of the hips (facing rows 1.41 m apart)
PILOT_REACH = 0.42                        # the pilot's: the feet under the pedals
# Front row (Cabin_occupant_01, 02) first, then the aft row (03, 04).
PASSENGERS = ('aerodt_person_02', 'aerodt_person_05', 'aerodt_person_01', 'aerodt_person_07')
PILOT = 'aerodt_pilot_01'
PILOT_NODE = 'Cabin_occupant_pilot'
EYE_BELOW_CROWN = 0.115                   # metres for a 1.75 m person, scaled with stature
EYE_BEHIND_FACE = 0.025


def seat_top():
    """The cushion's top above the floor the seat stands on, metres: 0.62 of the kit's seat unit
    (kp2a_cabin_finish.PAN, the seat mesh keeps it in file units). Asked of the kit when it is needed, so that this
    file reads without the kit. The pilot's seat is the same seat on the cockpit floor."""
    from kp2a_cabin_finish import S
    return 0.62 * S / UNIT


def layout_seat_top():
    """The cushion as it was drawn at the earlier 13.2 m display, metres (what the pilot's kit was fitted to)."""
    from kp2a_cabin_finish import S
    return 0.62 * S * LAYOUT_METRES_PER_UNIT


def _torso_pose(*, layout=False):
    # The seated pelvis is at -9 degrees. Keep the legs and gaze fixed as the
    # chest goes from the equipment's original +21 degrees to a supported -3.
    pose = people.sit_pose(.2, seat=seat_top(), reach=PILOT_REACH, recline=0.)
    # Retain a small forward neck angle to clear the headrest and keep the
    # upper seat setting's sight lines inside the wiper sweep.
    angles = (18., 12., -9., -10.) if layout else (4., 2., 14., -9.)
    for joint, angle in zip(('spine', 'chest', 'neck', 'head'), angles):
        pose[joint] = people.rot('x', angle)
    return pose


@lru_cache(maxsize=1)
def _equipment_joints():
    # Only the centreline joints are used here, independent of shoulder width.
    skeleton = people.skeleton(0.)
    scale = people.CAST[PILOT]['height'] / people.REFERENCE_M
    bind, fitted = [people.world_matrices(skeleton, _torso_pose(layout=layout), scale)
                    for layout in (True, False)]
    result = {}
    for bone in ('spine', 'chest', 'head'):
        def centre(joints):
            return (joints[bone][:3, 3] + [0, 0, HIP_FORWARD]) @ SEATED.T * UNIT
        rotation = SEATED @ fitted[bone][:3, :3] @ bind[bone][:3, :3].T @ SEATED.T
        result[bone] = centre(bind), centre(fitted), rotation
    return result


def from_layout(points, seat, normals=None):
    """Refit the webbing and rigid headset from the original kit to the seated skeleton."""
    points = np.asarray(points, float)
    seat = np.asarray(seat, float)
    lift = UNIT * (seat_top() - layout_seat_top())
    local = GROWTH * (points - seat) + [0., lift, 0.]
    # Blend from the fixed lap belt to the shoulders. Keep the rear anchors
    # on the seat, and move both ear cups and microphone rigidly with the head.
    x, y = points[:, 0], points[:, 1]
    strap = np.clip((y - .868) / .067, 0, 1) * np.clip((x - 1.57) / .117, 0, 1)
    chest = np.clip((y - .94) / .08, 0, 1)
    headset = y > 1.12
    strap[headset] = 0.
    weights = (strap * (1 - chest), strap * chest, headset)
    position = local.copy()
    if normals is not None:
        direction = normals.copy()
    for (before, after, rotation), weight in zip(_equipment_joints().values(), weights):
        position += weight[:, None] * ((local - before) @ rotation.T + after - local)
        if normals is not None:
            direction += weight[:, None] * (normals @ rotation.T - normals)
    if normals is not None:
        normals[:] = direction / np.linalg.norm(direction, axis=1, keepdims=True)
    return seat + position


CABIN_SHADE = 0.66                        # a figure indoors is drawn this much darker than one in the open


# +Z of the cast becomes forward (+X), +X (the actor's left) becomes -Z.
SEATED = np.array([[0.,0.,1.],[0.,1.,0.],[-1.,0.,0.]])


def _basis(axis, across):
    forward = axis / np.linalg.norm(axis)
    up = np.cross(forward, across)
    up /= np.linalg.norm(up)
    return np.stack([forward, np.cross(up,forward), up], axis=1)


def pilot_pose(body, seat, grips, *, pose=None, unit=UNIT, hip_forward=HIP_FORWARD):
    """Inverse kinematics in the actor's frame. No length scaling or runtime IK. Another aircraft (cabin_people.held)
    gives its own seated `pose`, file `unit`s to a metre and hip place."""
    pose = pose or _torso_pose()
    scale, joints = body['scale'], body['joints']
    world = people.world_matrices(joints, pose, scale)
    for side,sign,part in (('r',1,'stick'),('l',-1,'throttle')):
        upper,lower,palm = [name+'_'+side for name in ('shoulder','elbow','wrist')]
        rest = [np.array(joints[name][1]) for name in (upper,lower,palm)]
        arm, forearm = np.diff(rest,axis=0)
        # Thumb up on the right grip, left palm down on top of the throttle.
        heading = np.array([.70,.035,.713]) if sign>0 else np.array([.98,.016,-.19])
        heading /= np.linalg.norm(heading)
        breadth = np.array([0,1,0]) if sign>0 else np.array([0,0,1.])
        hand = _basis(heading,breadth)
        along, inward = people.GRIP_IN_PALM[side]
        wrist = grips[part] - scale*unit*(along*heading - sign*inward*hand[:,2])
        goal = (wrist-seat) @ SEATED / unit - [0.,0.,hip_forward]
        start = world[upper][:3,3]
        a,b = np.linalg.norm(arm)*scale, np.linalg.norm(forearm)*scale
        d = np.linalg.norm(goal-start)
        if not abs(a-b) < d < a+b:
            raise ValueError(f'Pilot cannot reach {part}, elbow chain {a+b:.3f} m vs {d:.3f} m')
        # Choose the elbow on the aft/down side of the solution circle.
        to_wrist, bend, _ = _basis(goal-start, SEATED.T@[-1.,-.75,sign*.22]).T
        t = (a*a-b*b+d*d)/(2*d)
        elbow = start + t*to_wrist + math.sqrt(a*a-t*t)*bend
        plane = np.cross(elbow-start,goal-elbow)
        bind_plane = np.cross(arm,forearm)
        humerus = _basis(elbow-start,plane) @ _basis(arm,bind_plane).T
        # Distribute pronation over the forearm and the wrist.
        twist = SEATED.T@hand[:,1]
        radius = _basis(goal-elbow,twist) @ _basis(forearm,[0,0,1.]).T
        pose[upper] = world['chest'][:3,:3].T @ humerus
        pose[lower] = humerus.T @ radius
        pose[palm] = radius.T @ SEATED.T @ hand @ _basis(forearm,[0,0,1.]).T
    return pose


def inceptor_weights(weights):
    """Pack each adjacent pair of arm weights into the finish tag's second component.

    2..5 is the right stick, 6..9 the left throttle. Each unit interval
    blends between adjacent bones, from chest to shoulder to elbow to hand.
    Leave the uniform, head and belt on the original occupant finish.
    """
    codes = np.full(len(weights), .85, dtype=np.float32)
    for side, base in [('r', 2.), ('l', 6.)]:
        names = tuple(part+'_'+side for part in ('shoulder', 'elbow', 'wrist'))
        for index, row in enumerate(weights):
            blend = sum(row.get(key, 0.)*joint for joint, key in enumerate(names, 1))
            if blend > 0:
                influences = [0 if key == 'chest' else names.index(key)+1 for key, value in row.items() if value > 0]
                if max(influences)-min(influences) > 1:
                    raise ValueError('Non-adjacent pilot skin weights')
                codes[index] = base+blend
    return codes


def seated(asset_id, *, hands=None, controls=None, seat=None):
    """A figure of the cast sitting on this aircraft's seat: positions (metres, hips over the origin, facing +Z),
    normals, colours, UVs, faces, and its texture."""
    spec = dict(people.CAST[asset_id], extras=tuple(e for e in people.CAST[asset_id].get('extras', ()) if e in ('ear_defenders', 'cap')))
    if controls is not None:
        spec['holds_controls'] = True
    body = people.assemble(spec)
    pilot = asset_id == PILOT
    pose = people.sit_pose(0.2, seat=seat_top(), reach=PILOT_REACH if pilot else REACH, recline=9.0, hands=hands)
    if controls is not None:
        from kp2_cabin_trim import grip_centres
        pose = pilot_pose(body,np.asarray(seat),grip_centres(controls))
    positions = people.skinned(body['positions'], body['weights'], body['joints'], pose, body['scale'])
    # The normals the figure is given where it walks, turned as the pose turns them: a face is lit as the smooth
    # form it is here too (build_people.assemble), and not by the small shapes of its nose and brow.
    normal = people.skinned_normals(body['normals'], body['weights'], body['joints'], pose)
    head = positions[np.array([row.get('head', 0.) > .9 for row in body['weights']])]
    eye = np.array([0.0, head[:, 1].max() - EYE_BELOW_CROWN * spec['height'] / 1.75, head[:, 2].max() - EYE_BEHIND_FACE])
    return dict(positions=positions, normals=normal, colours=body['colours'] * CABIN_SHADE, uv=body['uv'], faces=body['faces'],
                texture=people.face_texture(spec), height=spec['height'], eye=eye, crown=float(head[:, 1].max()),
                neck_weights=np.array([row.get("head", 0.)+.46*row.get("neck", 0.) for row in body["weights"]],
                                      dtype=np.float32),
                inceptor_weights=inceptor_weights(body['weights']) if controls is not None else None)


def seat_eye(origin, facing, figure):
    """Where a seated figure's eyes are, aircraft file units, for a seat whose origin is `origin` and which faces
    +X (`facing` 1) or -X (-1): the camera of that seat's view."""
    ahead = (float(figure['eye'][2]) + HIP_FORWARD) * UNIT
    return [round(float(origin[0]) + facing * ahead, 6), round(float(origin[1]) + float(figure['eye'][1]) * UNIT, 6),
            round(float(origin[2]), 6)]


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


def _mesh(doc, blob, name, figure):
    """The figure as a mesh of the document, in the seat's own frame: file units, +X the way the seat faces."""
    turn = np.array([[0, 0, 1.0], [0, 1.0, 0], [-1.0, 0, 0]])                # the figure's +Z to the seat's +X
    positions = (figure['positions'] + [0, 0, HIP_FORWARD]) @ turn.T * UNIT
    normals = figure['normals'] @ turn.T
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


def seat_people(doc, blob, profile):
    """Put the figures on the seats of the unbatched KP-2A (doc and its bytearray, changed in place) and name the
    pilot in the cockpit record. Returns the record for asset.json."""
    nodes = {node.get('name'): (index, node) for index, node in enumerate(doc['nodes'])}
    hidden = float(profile['occupant_default_scale'])
    record = {'version': VERSION, 'tool': 'tools/visual_assets/kp2a_cabin_people.py', 'seat_top_m': round(seat_top(), 3),
              'reach_m': REACH, 'pilot_reach_m': PILOT_REACH, 'figure_scale': 1.0,
              'passengers': {}, 'pilot': {'node': PILOT_NODE, 'figure': PILOT}}
    views = {view.get('occupant_node'): view for view in profile.get('viewpoints', [])}

    def figure_node(name, asset_id, undo, **pose):
        figure = seated(asset_id, **pose)
        doc['nodes'].append({'name': name + '_figure', 'mesh': _mesh(doc, blob, name.replace('Cabin_', 'KP2A_'), figure),
                             'scale': [float(v) for v in undo]})
        return len(doc['nodes']) - 1, len(figure['faces']), figure

    for name, asset_id in zip(profile['occupant_nodes'], PASSENGERS):
        index, node = nodes[name]
        scale = np.array(node.get('scale', [hidden] * 3), float) / hidden      # the seat's own proportions, which a body does not share
        child, triangles, figure = figure_node(name, asset_id, 1.0 / scale)
        node['children'] = [child]                                              # the ellipsoids are let go
        record['passengers'][name] = {'figure': asset_id, 'triangles': triangles, 'crown_m': round(figure['crown'], 3)}
        if name in views:
            views[name]['eye'] = seat_eye(node['translation'], views[name]['forward'][0], figure)
    seat_index, seat = nodes['Cabin_pilot']
    cabin = next(node for node in doc['nodes'] if seat_index in node.get('children', []))
    # The pilot's hands are on the inceptors at the ends of the armrests rather than in the lap.
    child, triangles, figure = figure_node(PILOT_NODE, PILOT, [1.0, 1.0, 1.0], hands=(-12.0, 58.0))
    doc['nodes'].append({'name': PILOT_NODE, 'translation': list(seat['translation']), 'scale': [hidden] * 3, 'children': [child],
                         **({'rotation': seat['rotation']} if 'rotation' in seat else {}), 'extras': {'illustration_only': True}})
    cabin['children'].append(len(doc['nodes']) - 1)
    profile['pilot_node'] = PILOT_NODE
    profile['eye'] = seat_eye(seat['translation'], 1, figure)
    record['pilot']['triangles'] = triangles
    doc['buffers'] = [{'byteLength': len(blob)}]
    return record
