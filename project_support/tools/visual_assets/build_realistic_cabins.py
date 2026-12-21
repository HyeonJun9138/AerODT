"""Give the other UAM aircraft the KP-2A's interior parts: its seats and its cockpit (2026-11-23).

User, 2026-11-23: "Only the KP-2A is realistic, isn't it? For the other aircraft just bring over what was made real
and swap it in (the seats, the instruments and so on)."

Only the KP-2A went through the full interior work (kp2a_cabin_finish.py, build_kp2a_cockpit.py,
kp2a_cabin_people.py). The AirTaxi, Joby S4 and AMVLab eVTOL still carry the shared cabin kit
(build_uam_cabins.py / build_detailed_cabins.py): boxy seats, a block dashboard with three flat screens, and
passengers made of fifteen ellipsoids. This swaps those parts for the KP-2A's, in each aircraft's own cabin:

  * seats   -- the KP-2A's contoured seat (pan and back lofted from sections, bolsters, welts, perforated insert,
               open-frame base, armrests, lap belt), built at this aircraft's seat size: the kit sized every cabin
               by one seat unit S (build_uam_cabins.LAYOUTS), and the KP-2A seat is drawn in those units. The
               seat's materials are the KP-2A's (navy leather, perforated insert, tan welts, satin shell);
  * cockpit -- the KP-2A's cockpit module as it was built (instrument panel with its three displays, glareshield
               and mode panel, lower panel, consoles with inceptors, pedals, overhead panel, compass), placed
               from this aircraft's design eye as the KP-2A's is from its own, scaled by the height of the eye over
               the pilot seat (so the displays are where the eye looks and the pedals on this floor), and made
               smaller about the pilot's floor until the airframe encloses it (no glareshield or console standing
               out of a short or narrow nose). Where the cabin is narrower than the
               panel, the module is narrowed to fit; the old dashboard, screens and side-stick lose their meshes.
               The cockpit record's displays and inceptors are moved with it, so the page draws its screens on
               the new panel. The KP-2A's overhead panel hangs from its roof lining; these cabins are glazed
               overhead, so it is left out.

The people aboard are not this step's: cabin_people.py seats them (its seat top for these seats is 0.62 x the
seat unit, the KP-2A seat's cushion, as kp2a_cabin_people.seat_top has it), and they are kept as they are.

Nothing else is touched: the exterior, glazing, rig, doors and the kit's floor and lining stay as they were. The
KP-2A itself is not rebuilt here. The baked daylight of the KP-2A interior (kp2a_interior_finish.py) is not
carried over: it belongs to the KP-2A's own glazing.

It is the last step on an aircraft's flight model: it reads the model asset.json names, writes the result as a new
file next to it and points asset.json at that. A model that already carries the transplant (node TRANSPLANT) is left
alone, so a rerun does nothing until the aircraft's own cabin tool has rebuilt its model. A copy of each input is
kept under BACKUP by its hash. After it, aircraft_ground_footprint.py is run again (the footprint names the flight
model's hash; the exterior it measures is unchanged).

    python project_support/tools/visual_assets/build_realistic_cabins.py [--check] [aircraft ...]
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import shutil
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_kp2a_cockpit as kp2a_cockpit  # noqa: E402
import kp2a_cabin_finish as kp2a_seat  # noqa: E402
from build_uam_cabins import LAYOUTS  # noqa: E402
from cabin_detail_geometry import Furniture  # noqa: E402
from glb_scene import read_glb, triangles, cast  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
TOOL = 'project_support/tools/visual_assets/build_realistic_cabins.py'
LIB = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian'
BACKUP = ROOT / 'project_support/cockpit_work/realistic_cabins_20261123/originals'
COCKPIT = ROOT / 'data/workspace/visual_assets/kp2a_cockpit/cockpit_only.glb'
TRANSPLANT = 'Cockpit_KP2A_transplant'
VERSION = 'realistic_cabins_20261123'
TARGETS = ('projectairsim_airtaxi', 'joby_s4', 'amvlab_evtol')
# The X-57 is left out: its cabin kit was sized by a seat unit twice what its fuselage holds (1.5 seat units of head
# room over the pilot seat against about 3 in the others), so its kit seats already stand out of the canopy, and
# swapping parts would not fit it. It needs its cabin laid out again first.
KP2A_S = LAYOUTS['kp2a']['seat']
KP2A_PILOT_SEAT = np.array([1.70, 0.55, 0.0])      # Cabin_pilot in the KP-2A model
KP2A_EYE = np.array(kp2a_cockpit.EYE)              # the design eye the KP-2A cockpit module is laid out from
KP2A_PANEL_HALF = 0.40                             # the cockpit module's half width across, consoles included (file units)
KP2A_PANEL_X = (2.05, 2.50)                        # where along the KP-2A its panel stands
OVERHEAD_FROM = 1.30                               # the KP-2A's overhead panel hangs above this height (its roof lining);
                                                   # these cabins are glazed overhead, so it is not carried over
OLD_DASH = ((1.40, 0.15, -1.15), (2.65, 2.45, 1.15))   # the kit's panel, glareshield and screens, from the pilot seat in seat units
OLD_COCKPIT = ('Cabin_dashboard', 'Cabin_dashboard_pedestal', 'Cabin_screen_pfd', 'Cabin_screen_nav', 'Cabin_screen_system',
               'Cabin_sidestic_base', 'Cabin_sidestick')
SEAT_PARTS = ('_base', '_cushion', '_back', '_headrest', '_arm_-1', '_arm_1')
# The KP-2A's seat finish (kp2a_cabin_finish.finish_cabin): colour, roughness.
FINISH = {'leather': ([0.037, 0.083, 0.108], 0.60), 'insert': ([0.087, 0.173, 0.197], 0.86), 'shell': ([0.185, 0.219, 0.224], 0.56),
          'stitch': ([0.55, 0.425, 0.255], 0.80), 'metal': ([0.32, 0.37, 0.39], 0.33), 'panel': ([0.10, 0.11, 0.12], 0.62),
          'belt': ([0.05, 0.055, 0.06], 0.85)}
KIT_PREFIX = 'detailed_cabin_20260923_'
# (the kit's panel triangles live in the cabin's own mesh, node build_kp2a_cockpit.OLD_DASH_NODE)


def flight_path(asset_id):
    meta = json.loads((LIB / asset_id / 'asset.json').read_bytes())
    return LIB / asset_id / meta['flight_visual']['path'], meta


def current(asset_id):
    """The flight model asset.json names now, and the record; a copy of the model is kept by its hash."""
    path, meta = flight_path(asset_id)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    keep = BACKUP / asset_id / f'{digest[:16]}_{path.name}'
    if not keep.exists():
        keep.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, keep)
    return path, meta


# ---- seats ----------------------------------------------------------------------------------------------------

def seat_materials(doc, blob):
    """The KP-2A's seat materials in this document: copies of the kit's own (which carry its textures) where the kit
    has them, plain ones where it does not; the insert gets the KP-2A's perforation."""
    kit = {m['name'][len(KIT_PREFIX):]: i for i, m in enumerate(doc['materials']) if m.get('name', '').startswith(KIT_PREFIX)}
    out = {}
    for name, (colour, rough) in FINISH.items():
        if name in kit:
            mat = copy.deepcopy(doc['materials'][kit[name]])
        else:
            mat = {'pbrMetallicRoughness': {'metallicFactor': 0.35 if name == 'metal' else 0.0}}
        mat['name'] = 'Realistic_cabin_' + name
        mat['pbrMetallicRoughness'].update(baseColorFactor=[*colour, 1], roughnessFactor=rough)
        if name == 'metal':
            mat['pbrMetallicRoughness']['metallicFactor'] = 0.35          # no environment to mirror: pure metal reads black
        mat['emissiveFactor'] = [c * 0.025 for c in colour]
        doc['materials'].append(mat)
        out[name] = len(doc['materials']) - 1
    kp2a_seat._perforations(doc, blob, doc['materials'][out['insert']])
    # the kit's floor and lining take the KP-2A's cabin colours, so the new seats stand in the same room
    for name in ('liner', 'carpet'):
        if name in kit:
            colour, rough = {'liner': ([0.59, 0.58, 0.535], 0.92), 'carpet': ([0.041, 0.064, 0.074], 0.98)}[name]
            mat = doc['materials'][kit[name]]
            mat['pbrMetallicRoughness'].update(baseColorFactor=[*colour, 1], roughnessFactor=rough)
            mat['emissiveFactor'] = [c * 0.025 for c in colour]
    return out


def fit_seats(doc, blob, seat_unit, seat_names):
    """Every seat's furniture becomes the KP-2A seat at this cabin's seat unit."""
    materials = seat_materials(doc, blob)
    saved = kp2a_seat.S
    kp2a_seat.S = seat_unit                        # the KP-2A seat is drawn in seat units: draw it in this cabin's
    try:
        f = Furniture()
        kp2a_seat._seat(f, materials)
        mesh = f.write(doc, blob, 'Realistic_contoured_seat')
    finally:
        kp2a_seat.S = saved
    nodes = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    done = []
    for name in seat_names:
        index = nodes[name]
        seat = doc['nodes'][index]
        upholstery = nodes.get(name + '_upholstery')
        if upholstery is not None and upholstery in seat.get('children', []):
            doc['nodes'][upholstery]['mesh'] = mesh
        else:                                       # the older kit: six boxes under the seat node
            for part in SEAT_PARTS:
                child = nodes.get(name + part)
                if child is not None:
                    doc['nodes'][child].pop('mesh', None)
            doc['nodes'].append({'name': name + '_upholstery', 'mesh': mesh})
            seat.setdefault('children', []).append(len(doc['nodes']) - 1)
        done.append(name)
    return done


# ---- cockpit --------------------------------------------------------------------------------------------------

INTERIOR = ('Cabin_', 'Premium_', 'detailed_cabin', 'AeroDT_Cabin', 'Realistic_', 'KP2A_', 'Cockpit_', 'AirTaxi_entry')


def room_across(doc, blob, at, pilot_z):
    """How far the cabin reaches either side of the pilot at a point ahead of them: the nearer side, file units."""
    skin = triangles(doc, blob, lambda n, m: not n.startswith(INTERIOR))
    lo, hi = skin.min(axis=1), skin.max(axis=1)
    near = (hi[:, 0] > at[0] - 0.6) & (lo[:, 0] < at[0] + 0.6) & (hi[:, 1] > at[1] - 0.6) & (lo[:, 1] < at[1] + 0.6)
    skin = skin[near]
    reach = []
    for dy in (-0.10, 0.0, 0.10):
        origin = (at[0], at[1] + dy, pilot_z)
        reach.append(min(cast(skin, origin, (0, 0, 1)), cast(skin, origin, (0, 0, -1))))
    return float(min(reach))


def without_overhead(module, blob):
    """The cockpit module less its overhead panel: every triangle above OVERHEAD_FROM leaves its primitive."""
    from glb_scene import accessor
    blob = bytearray(blob)
    dropped = 0
    for mesh in module['meshes']:
        for prim in mesh['primitives']:
            p = accessor(module, bytes(blob), prim['attributes']['POSITION'])
            tri = accessor(module, bytes(blob), prim['indices']).astype(np.int64).reshape(-1, 3)
            keep = p[tri][:, :, 1].mean(axis=1) <= OVERHEAD_FROM
            if keep.all():
                continue
            dropped += int((~keep).sum())
            ids = tri[keep].ravel().astype(np.uint32)
            while len(blob) % 4:
                blob.append(0)
            module['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': ids.nbytes, 'target': 34963})
            blob.extend(ids.tobytes())
            module['accessors'].append({'bufferView': len(module['bufferViews']) - 1, 'componentType': 5125,
                                        'count': int(ids.size), 'type': 'SCALAR'})
            prim['indices'] = len(module['accessors']) - 1
    module['buffers'] = [{'byteLength': len(blob)}]
    return module, bytes(blob), dropped


def enclosure(doc, blob):
    """The airframe's skin and glazing as a ray-casting scene: what a cockpit has to stay inside. Interior parts and
    the propellers (which turn) are not in it; the canopy glass is."""
    import open3d as o3d
    from glb_scene import accessor, world_matrices
    tris = []
    for index, m in world_matrices(doc).items():
        node = doc['nodes'][index]
        name = node.get('name', '')
        if 'mesh' not in node or 'rotor' in name.lower() or 'blade' in name.lower():
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if 'indices' not in prim or prim.get('mode', 4) != 4:
                continue
            material = doc['materials'][prim['material']].get('name', '').lower() if 'material' in prim else ''
            glass = 'glaz' in material or 'glass' in material
            if name.startswith(INTERIOR) and not glass:
                continue
            p = accessor(doc, bytes(blob), prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            tri = accessor(doc, bytes(blob), prim['indices']).astype(np.int64).reshape(-1, 3)
            tris.append(p[tri])
    tris = np.concatenate(tris).astype(np.float32)
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(tris.reshape(-1, 3)), o3d.core.Tensor(np.arange(len(tris) * 3, dtype=np.uint32).reshape(-1, 3)))
    return scene


def outside_share(scene, points):
    """The share of the points that are not enclosed. A point inside the airframe meets its skin in all six
    directions along the axes; one direction may find an opening (a wheel well, the gap round a door), so a point is
    outside when two or more find nothing. A point standing out of the skin sees open sky up or to the side and the
    ground below at least."""
    import open3d as o3d
    dirs = np.array([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], np.float32)
    rays = np.concatenate([np.repeat(points.astype(np.float32), len(dirs), axis=0), np.tile(dirs, (len(points), 1))], axis=1)
    hit = np.isfinite(scene.cast_rays(o3d.core.Tensor(rays))['t_hit'].numpy()).reshape(len(points), len(dirs))
    return float(((~hit).sum(axis=1) >= 2).mean())


def module_points(module, blob, every=5):
    """Every `every`-th vertex the cockpit module draws, in its own (KP-2A) frame."""
    from glb_scene import accessor
    out = []
    for mesh in module['meshes']:
        for prim in mesh['primitives']:
            p = accessor(module, blob, prim['attributes']['POSITION'])
            used = np.unique(accessor(module, blob, prim['indices']).astype(np.int64).ravel())
            out.append(p[used[::every]])
    return np.concatenate(out)


FIT_OUTSIDE = 0.002            # the share of the cockpit module's vertices allowed outside the skin (rounding at its edge)


def fit_cockpit(doc, blob, eye, pilot_seat, seat_unit):
    """The KP-2A cockpit module, laid out from this pilot's eye and floor as the KP-2A's is from its pilot's.

    It is drawn at the height of the eye over the seat against the KP-2A's (so that the displays sit where the eye
    looks and the pedals stand on this floor), narrowed where the cabin is narrower than the panel, and made smaller,
    about the pilot's floor below the eye, until it is enclosed by the airframe: a nose narrower or shorter than the
    KP-2A's must not have the glareshield or a console standing out of it (2026-11-24, AMVLab eVTOL)."""
    module, module_blob = read_glb(COCKPIT)
    module, module_blob, overhead = without_overhead(module, module_blob)
    k_eye = (eye[1] - pilot_seat[1]) / (KP2A_EYE[1] - KP2A_PILOT_SEAT[1])
    anchor = np.array([eye[0], pilot_seat[1], eye[2]])
    anchor_kp2a = np.array([KP2A_EYE[0], KP2A_PILOT_SEAT[1], KP2A_EYE[2]])
    points = module_points(module, module_blob)
    scene = enclosure(doc, blob)
    k, tried = k_eye, []
    while True:
        panel = anchor + k * (np.array([(KP2A_PANEL_X[0] + KP2A_PANEL_X[1]) / 2, 0.85, 0.0]) - anchor_kp2a)
        room = room_across(doc, blob, panel, eye[2])
        across = min(k, 0.92 * room / KP2A_PANEL_HALF) if np.isfinite(room) else k
        scale = np.array([k, k, across])
        translation = anchor - scale * anchor_kp2a
        outside = outside_share(scene, points * scale + translation)
        tried.append([round(float(k), 4), round(outside, 4)])
        if outside <= FIT_OUTSIDE or k < 0.45 * k_eye:
            break
        k *= 0.97
    root = module['scenes'][0]['nodes'][0]
    module['nodes'][root]['name'] = TRANSPLANT
    module['nodes'][root]['translation'] = [float(v) for v in translation]
    module['nodes'][root]['scale'] = [float(v) for v in scale]
    # The old cockpit goes the way the KP-2A's went (build_kp2a_cockpit.strip_old_cockpit): its own parts lose
    # their meshes, and the kit panel's triangles leave the cabin mesh they were merged into.
    saved = (kp2a_cockpit.OLD_PARTS, kp2a_cockpit.OLD_DASH_BOX)
    kp2a_cockpit.OLD_PARTS = OLD_COCKPIT
    kp2a_cockpit.OLD_DASH_BOX = tuple(tuple(float(v) for v in pilot_seat + seat_unit * np.array(corner)) for corner in OLD_DASH)
    old_dash_box = [list(corner) for corner in kp2a_cockpit.OLD_DASH_BOX]
    try:
        doc, blob, removed = kp2a_cockpit.strip_old_cockpit(doc, blob)
    finally:
        kp2a_cockpit.OLD_PARTS, kp2a_cockpit.OLD_DASH_BOX = saved
    stripped = removed['parts']
    merged, merged_blob = kp2a_cockpit.merge(doc, blob, module, module_blob)
    place = lambda p: [round(float(v), 5) for v in (np.asarray(p, float) * scale + translation)]
    screens, controls, info = kp2a_cockpit.cockpit_record()
    for screen in screens:
        screen['center'] = place(screen['center'])
        screen['width'] = round(screen['width'] * across, 5)
        screen['height'] = round(screen['height'] * k, 5)
    for control in controls.values():
        control['anchor'] = place(control['anchor'])
    info = {**info, 'transplant': {'version': VERSION, 'tool': TOOL, 'scale': [round(float(v), 5) for v in scale],
                                   'translation': [round(float(v), 5) for v in translation],
                                   'room_across_units': round(room, 4) if np.isfinite(room) else None,
                                   'scale_by_eye': round(float(k_eye), 5), 'outside_share': round(outside, 5),
                                   'fit_tried': tried,
                                   'from_eye': [round(float(v), 4) for v in eye],
                                   'old_dash_box': [[round(v, 5) for v in corner] for corner in old_dash_box]},
            'cockpit_sha256': hashlib.sha256(COCKPIT.read_bytes()).hexdigest(), 'removed_meshes_of': stripped,
            'old_panel_triangles': removed['dash_triangles'], 'overhead_left_out_triangles': overhead}
    info.pop('design_eye', None)
    return merged, merged_blob, screens, controls, info


# ---- fitting the cabin to the airframe -------------------------------------------------------------------------

def _outside(scene, points, beyond=0.0):
    """Which points are not enclosed by the airframe (the six-direction rule of outside_share), and, with `beyond`,
    also stand more than that far from its skin (file units): a part lying on the skin is not standing out of it."""
    import open3d as o3d
    dirs = np.array([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], np.float32)
    pts = np.ascontiguousarray(points, np.float32)
    rays = np.concatenate([np.repeat(pts, 6, axis=0), np.tile(dirs, (len(pts), 1))], axis=1)
    hit = np.isfinite(scene.cast_rays(o3d.core.Tensor(rays))['t_hit'].numpy()).reshape(len(pts), 6)
    out = (~hit).sum(axis=1) >= 2
    if beyond > 0 and out.any():
        out[out] = scene.compute_distance(o3d.core.Tensor(pts[out])).numpy() > beyond
    return out


SEAT_LIFT_MAX = 0.5            # seat units: the most a seat is raised onto a floor that curves up under it
SEAT_STEP = 0.02               # seat units per try


def settle_seats(doc, blob, seat_names, seat_unit, profile):
    """Raise any seat whose frame stands out of the hull's bottom onto the hull (2026-11-24, AMVLab eVTOL).

    The cabin kit laid every row on one flat floor; where a fuselage's belly curves up towards the tail, the rear
    row's base came through the skin under it (AMVLab: 1,178 of the seat's vertices outside at its back row). Such a
    seat is raised in small steps until the airframe encloses it, and the person who sits in it (its occupant node
    and passenger eye) with it. Returns {seat: lift in file units} for the seats that moved."""
    from glb_scene import accessor, world_matrices
    scene = enclosure(doc, blob)
    world = world_matrices(doc)
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    eyes = {entry.get('occupant_node'): entry for entry in profile.get('viewpoints', []) if isinstance(entry, dict)}
    occupants = dict(zip(profile.get('seat_nodes', []), profile.get('occupant_nodes', [])))
    lifted = {}
    for name in seat_names:
        index = names[name]
        child = names.get(name + '_upholstery')
        if child is None or 'mesh' not in doc['nodes'][child]:
            continue
        m = world[child]
        local = np.concatenate([accessor(doc, bytes(blob), prim['attributes']['POSITION'])
                                for prim in doc['meshes'][doc['nodes'][child]['mesh']]['primitives']])
        points = local[::3] @ m[:3, :3].T + m[:3, 3]
        up = np.array([0.0, 1.0, 0.0])
        lift = 0.0
        while _outside(scene, points + lift * up, beyond=0.004).any() and lift < SEAT_LIFT_MAX * seat_unit:
            lift += SEAT_STEP * seat_unit
        if lift == 0.0:
            continue
        parent = next((i for i, node in enumerate(doc['nodes']) if index in node.get('children', [])), None)
        linear = world[parent][:3, :3] if parent is not None else np.eye(3)
        step = np.linalg.solve(linear, lift * up)                # the lift in the seat's parent frame
        for node_name in (name, occupants.get(name)):
            if node_name in names:
                node = doc['nodes'][names[node_name]]
                node['translation'] = [round(float(v), 6) for v in np.asarray(node.get('translation', [0, 0, 0]), float) + step]
        if occupants.get(name) in eyes:
            entry = eyes[occupants[name]]
            entry['eye'] = [round(float(v), 4) for v in np.asarray(entry['eye'], float) + lift * up]
        lifted[name] = round(float(lift), 4)
    return lifted


def trim_outside(doc, blob, beyond=0.008):
    """Drop the cabin kit's triangles that stand out of the airframe by more than `beyond` (file units): the lining
    and window rubbers the kit fitted section by section reach through the skin in places where it turns sharply.
    Only the kit's own floor, lining and window meshes; the seats, the cockpit and the people are not trimmed.
    Returns {node: triangles dropped}."""
    from glb_scene import accessor, world_matrices
    scene = enclosure(doc, blob)
    dropped = {}
    for index, m in world_matrices(doc).items():
        node = doc['nodes'][index]
        if 'mesh' not in node or not node.get('name', '').startswith(KIT_PREFIX.rstrip('_')):
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if 'indices' not in prim or prim.get('mode', 4) != 4:
                continue
            material = doc['materials'][prim['material']].get('name', '').lower() if 'material' in prim else ''
            if 'glaz' in material or 'glass' in material:
                continue
            p = accessor(doc, bytes(blob), prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            tri = accessor(doc, bytes(blob), prim['indices']).astype(np.int64).reshape(-1, 3)
            out = _outside(scene, p[tri].mean(axis=1), beyond)
            if not out.any():
                continue
            kept = tri[~out].astype(np.uint32).ravel()
            blob.extend(b'\0' * (-len(blob) % 4))
            doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': kept.nbytes, 'target': 34963})
            blob.extend(kept.tobytes())
            doc['accessors'].append({'bufferView': len(doc['bufferViews']) - 1, 'componentType': 5125, 'count': int(kept.size),
                                     'type': 'SCALAR'})
            prim['indices'] = len(doc['accessors']) - 1
            dropped[node['name']] = dropped.get(node['name'], 0) + int(out.sum())
    return dropped


# ---- building -------------------------------------------------------------------------------------------------

def build(asset_id, source=None):
    """The aircraft's current flight model (or `source`) with the seats and the cockpit swapped, or None when it
    already has them."""
    if source is None:
        source, meta = current(asset_id)
    else:
        meta = flight_path(asset_id)[1]
    doc, raw = read_glb(source)
    if any(node.get('name') == TRANSPLANT for node in doc['nodes']):
        return None
    blob = bytearray(raw)
    k = LAYOUTS[asset_id]['seat'] / KP2A_S
    profile = copy.deepcopy(meta['cockpit'])
    nodes = {node.get('name'): node for node in doc['nodes']}
    seats = ['Cabin_pilot', *profile['seat_nodes']]
    fitted = fit_seats(doc, blob, LAYOUTS[asset_id]['seat'], seats)
    # a rebuild starts from the seats where the kit put them: the eyes a previous run raised go back down first
    before = meta['flight_visual'].get('realistic_cabin', {}).get('seats_lifted_onto_hull', {})
    occupants = dict(zip(profile.get('seat_nodes', []), profile.get('occupant_nodes', [])))
    for entry in profile.get('viewpoints', []):
        seat = next((s for s, o in occupants.items() if isinstance(entry, dict) and o == entry.get('occupant_node')), None)
        if seat in before:
            entry['eye'][1] = round(entry['eye'][1] - before[seat], 4)
    lifted = settle_seats(doc, blob, seats, LAYOUTS[asset_id]['seat'], profile)
    trimmed = trim_outside(doc, blob)
    pilot_seat = np.array(nodes['Cabin_pilot']['translation'], float)
    doc, blob, screens, controls, module = fit_cockpit(doc, blob, np.array(profile['eye'], float), pilot_seat, LAYOUTS[asset_id]['seat'])
    # The cabin kit builds its dashboard round the cockpit record's screens (build_detailed_cabins.kit_screens): the
    # kit's own are kept, so that rebuilding the kit gives the kit it gave before.
    module['transplant']['kit_screens'] = (profile.get('cockpit_module', {}).get('transplant', {}).get('kit_screens')
                                           or copy.deepcopy(profile['screens']))
    out = kp2a_cockpit.write_glb(doc, blob)
    record = {'version': VERSION, 'tool': TOOL, 'source': source.name, 'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
              'scale_of_kp2a': round(k, 4), 'seats': fitted,
              'seat_top_units': round(0.62 * LAYOUTS[asset_id]['seat'], 4),
              'seats_lifted_onto_hull': lifted, 'kit_triangles_trimmed': trimmed,
              'note': ('KP-2A contoured seats and the KP-2A cockpit module transplanted into the shared '
                       'cabin kit of this airframe; exterior, glazing, rig and the kit floor and lining unchanged. '
                       'Illustrative, not a certified interior.')}
    return out, meta, profile, screens, controls, module, record


def publish(asset_id, out, meta, profile, screens, controls, module, record):
    folder = LIB / asset_id
    target = folder / f'flight_{asset_id}_cabin_model.glb'
    target.write_bytes(out)
    path = folder / 'asset.json'
    text = path.read_bytes().decode('utf-8')
    newline = '\r\n' if '\r\n' in text else '\n'
    current = json.loads(text)
    fv = current['flight_visual']
    fv['path'], fv['sha256'], fv['bytes'] = target.name, hashlib.sha256(out).hexdigest(), len(out)
    fv['realistic_cabin'] = record
    cockpit = current['cockpit']
    cockpit['screens'], cockpit['controls'], cockpit['cockpit_module'] = screens, controls, module
    cockpit['viewpoints'] = profile['viewpoints']                    # eyes raised with any seat lifted onto the hull
    path.write_bytes((json.dumps(current, ensure_ascii=False, indent=2) + '\n').replace('\n', newline).encode('utf-8'))
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('aircraft', nargs='*', default=list(TARGETS))
    parser.add_argument('--check', action='store_true', help='build and report; publish nothing')
    parser.add_argument('--out', type=Path, help='with --check: also write each model here, to look at it')
    parser.add_argument('--rebuild', action='store_true',
                        help='start again from the model the last transplant was made from (its realistic_cabin.source)')
    args = parser.parse_args()
    report = {}
    for asset_id in args.aircraft:
        source = None
        if args.rebuild:
            path, meta = flight_path(asset_id)
            record = meta['flight_visual'].get('realistic_cabin')
            source = LIB / asset_id / record['source'] if record else None
            if source is not None and hashlib.sha256(source.read_bytes()).hexdigest() != record['source_sha256']:
                raise SystemExit(f'{asset_id}: {record["source"]} is not the model the transplant was made from')
        built = build(asset_id, source)
        if built is None:
            report[asset_id] = 'already transplanted: rebuild its cabin first'
            continue
        out, meta, profile, screens, controls, module, record = built
        report[asset_id] = {'bytes': len(out), 'sha256': hashlib.sha256(out).hexdigest(), 'scale_of_kp2a': record['scale_of_kp2a'],
                            'cockpit_scale': module['transplant']['scale'], 'room_across': module['transplant']['room_across_units'],
                            'removed': module['removed_meshes_of'], 'old_panel_triangles': module['old_panel_triangles'],
                            'overhead_left_out': module['overhead_left_out_triangles'],
                            'outside_share': module['transplant']['outside_share'], 'fit_tried': module['transplant']['fit_tried'],
                            'seats_lifted': record['seats_lifted_onto_hull'], 'trimmed': record['kit_triangles_trimmed']}
        if args.check:
            if args.out:
                args.out.mkdir(parents=True, exist_ok=True)
                (args.out / f'{asset_id}.glb').write_bytes(out)
                cockpit = {**profile, 'screens': screens, 'controls': controls, 'cockpit_module': module}
                (args.out / f'{asset_id}.cockpit.json').write_text(json.dumps(cockpit, ensure_ascii=False, indent=1), encoding='utf-8')
            continue
        report[asset_id]['published'] = str(publish(asset_id, out, meta, profile, screens, controls, module, record).relative_to(ROOT))
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
