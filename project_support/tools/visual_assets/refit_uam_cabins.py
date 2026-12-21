"""Seat full-size people in the AirTaxi, Joby S4 and AMVLab eVTOL cabins, as many as each aircraft holds (2026-12-14).

User, 2026-12-14: "전체적으로 좀 맞춰주고, 인승도 너가 보고 적절히 최적화해주고 (기존 인승이 파괴될 수 있다는 뜻)". The
aircraft are drawn at their true size now (Joby S4 13.9 m across, a 10.7 m wing and a 6.4 m fuselage; the AirTaxi at the
10.86 m it was always drawn at; the AMVLab at its 15.8 m), and every cabin seats people of the cast at full size
(1.65 to 1.85 m tall). Before, the Joby and the AMVLab cabins were laid out for seats a person did not fit, and their
people were drawn smaller to fit them (cabin_people.figure_scale 0.561 and 0.649).

What each cabin holds is what fits (refit_uam_cabins.PLANS):

  * AirTaxi  -- pilot and two passengers: the club cabin's aft row is taken out; nothing else moves.
  * Joby S4  -- pilot and four passengers in two forward-facing rows of two (the published S4 seating), at a pitch of
                0.80 m, on the cabin floor 0.70 m above the ground. The fuselage's belly is kept low under the second
                row (joby_airframe_geometry._FUS); publish_joby_airframe.py draws the exterior round this cabin rig.
  * AMVLab   -- pilot and six passengers in three forward-facing rows of two, on a floor raised 0.11 m to where the
                hull is wide enough for two seats abreast.

Every seat is the KP-2A contoured seat as the KP-2A carries it (seat unit SEAT_M: a 0.36 m cushion), a little narrower
across where two stand abreast, and every person is a figure of the cast at full size (cabin_people.seat_people). The
cabin kit (the batched furniture, sills, lining) keeps every piece that clears the seats and the people; a piece that
does not is taken out whole (a strip of lining, the triangles). The cabin floor is drawn again at the new height,
fitted to the skin. The KP-2A cockpit module put in by build_realistic_cabins.py is placed again from the pilot's design
eye (the KP-2A's eye over its seat) and made smaller only where the nose does not hold it. The cockpit record, the
passenger eyes and the seat lists in asset.json follow.

It is the last step on the AirTaxi and AMVLab flight models (written in place), and the step before
publish_joby_airframe.py on the Joby's cabin rig (flight_joby_s4_cabin_model.glb). Each input is kept by its hash
under PINNED and named in the record (flight_visual.cabin_refit), so `--rebuild` starts again from it. After it,
aircraft_ground_footprint.py and build_gallery_index.py are run again (publish_joby_airframe.py runs both itself).

Needs open3d (project_support/environment/python_venv): the figures are shaded with it and the skin is ray cast.

    python project_support/tools/visual_assets/refit_uam_cabins.py [--check [--out DIR]] [--rebuild] [aircraft ...]
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import re
import shutil
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_realistic_cabins as rc  # noqa: E402
import cabin_people  # noqa: E402
from build_joby_airframe import prune_materials, remove_nodes  # noqa: E402
from cabin_detail_geometry import Furniture  # noqa: E402
from glb_scene import accessor, node_matrix, read_glb, world_matrices  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402
from static_mesh_batch import _compact  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
LIB = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian'
TOOL = 'project_support/tools/visual_assets/refit_uam_cabins.py'
VERSION = 'fleet_cabins_20261214'
PINNED = ROOT / 'project_support/cockpit_work/fleet_cabins_20261214/originals'

# The KP-2A contoured seat as the KP-2A draws it at its 13.2 m size (kp2a_cabin_finish.S = 0.32 file units at
# 1.79546 m per unit): its cushion stands 0.36 m (kp2a_cabin_people.seat_top) and full-size people sit in it.
SEAT_M = 0.575
CUSHION = cabin_people.KP2A_CUSHION              # the cushion's top over the seat node, in seat units
REACH_M = cabin_people.REACH_M                   # a seated passenger's ankles ahead of the hips
# The cockpit module these cabins carry is the one build_realistic_cabins.py put in on 2026-11-23 (cockpit_sha256
# fc5ffd3d...), laid out from the KP-2A design eye of that day over the KP-2A pilot seat node, in KP-2A file units. The
# KP-2A tools have moved on since (build_kp2a_cockpit.EYE is the KP-2A's own seated eye now); this module has not.
MODULE_EYE = np.array([1.80, 1.14, 0.0])
MODULE_SEAT = np.array([1.70, 0.55, 0.0])
CLEAR_M = 0.015                                  # what the cabin kit keeps away from a seat or a person
SKIN_M = 0.008                                   # what a seat or a person keeps inside the skin

PLANS = {
    # The aft, forward-facing row goes; the forward row (facing aft, its back to the cockpit partition) stays.
    'projectairsim_airtaxi': {
        'passengers': 2, 'refit': False, 'measure': True,
        # flight_visual.measured_extent_m was the September rig's (flight_model.glb, 8.123 units); the cabin model the
        # page draws is 7.352 across, so it was drawn 10.86 m and not the 12 m its record said. The scale it is drawn
        # at stays: the record now says the size it is.
        'scale': 12.0 / 8.123138783,
        'interior': 'Two-place illustrative cabin (the forward club row) fitted to the Project AirSim AirTaxi shell.'},
    'joby_s4': {
        'passengers': 4, 'refit': True, 'display_extent_m': 13.9, 'measured_extent_m': 7.324883,
        'floor': 0.37, 'pilot': 0.50, 'rows': (0.08, -0.335), 'pair_z': 0.155, 'across': 0.85,
        'floor_x': (-0.56, 1.148), 'skin': 'joby',
        'interior': 'Pilot and four passengers in two forward-facing rows, full-size people, fitted to the redrawn '
                    'Joby S4 fuselage. Illustrative, not the manufacturer\'s interior.'},
    'amvlab_evtol': {
        'passengers': 6, 'refit': True,
        'floor': 0.35, 'pilot': 1.69, 'rows': (1.31, 0.935, 0.56), 'pair_z': 0.13, 'across': 0.85,
        'floor_x': (0.17, 2.16), 'skin': 'mesh',
        'interior': 'Pilot and six passengers in three forward-facing rows of two, full-size people, fitted to the '
                    'AMVLab eVTOL shell. Illustrative, not a certified interior.'},
}
PILOT = 'aerodt_pilot_01'
# who sits where: cabin_people.CAST_ABOARD (front row first, port before starboard)


# ---- the skin a cabin has to stay inside ---------------------------------------------------------------------

class MeshSkin:
    """The airframe's own skin and glazing (build_realistic_cabins.enclosure), ray cast."""

    def __init__(self, doc, blob):
        import open3d as o3d
        self.o3d = o3d
        self.scene = rc.enclosure(doc, bytearray(blob))

    def clearance(self, points):
        """How far inside the skin each point is (file units); negative where it is outside."""
        p = np.ascontiguousarray(points, np.float32)
        d = self.scene.compute_distance(self.o3d.core.Tensor(p)).numpy().astype(float)
        out = rc._outside(self.scene, p)
        return np.where(out, -d, d)

    def half_width(self, x, y):
        rays = []
        for side in (1.0, -1.0):
            rays += [[xx, y, 0.0, 0.0, 0.0, side] for xx in x]
        t = self.scene.cast_rays(self.o3d.core.Tensor(np.asarray(rays, np.float32)))['t_hit'].numpy().reshape(2, -1)
        return np.min(t, axis=0)


class JobySkin:
    """The Joby's lofted fuselage (joby_airframe_geometry), which publish_joby_airframe.py draws round the cabin rig;
    the rig itself still carries the acquired exterior."""

    def __init__(self):
        import joby_airframe_geometry as G
        self.G = G

    def clearance(self, points):
        """As fuselage_inside, but also no closer than build_joby_airframe.fit_interior lets a point be (its
        superellipse reach, fuselage_pull_inside): a point this says is inside is not moved when the exterior is drawn."""
        p = np.asarray(points, float)
        inside = self.G.fuselage_inside(p)
        bottom, top, hw, widest, n = self.G.fuselage_section(p[:, 0])
        half = np.where(p[:, 1] >= widest, top - widest, widest - bottom)
        reach = ((np.abs(p[:, 2]) / np.maximum(hw - 0.004, 1e-9)) ** n
                 + (np.abs(p[:, 1] - widest) / np.maximum(half - 0.004, 1e-9)) ** n) ** (1 / n)
        return np.minimum(inside, (1 - reach) * np.minimum(hw, half))

    def half_width(self, x, y, margin=0.004):
        """The skin's half width at height y, less fit_interior's margin as fuselage_pull_inside measures it."""
        x = np.asarray(x, float)
        bottom, top, hw, widest, n = self.G.fuselage_section(x)
        half = np.where(y >= widest, top - widest, widest - bottom) - margin
        v = np.clip(np.abs(y - widest) / np.maximum(half, 1e-9), 0, 1)
        w = (hw - margin) * (1 - v ** n) ** (1 / n)
        return np.where((y > bottom + margin) & (y < top - margin), w, np.nan)


# ---- nodes ----------------------------------------------------------------------------------------------------

def index_of(doc):
    return {node.get('name'): i for i, node in enumerate(doc['nodes'])}


def parent_of(doc):
    return {c: i for i, node in enumerate(doc['nodes']) for c in node.get('children', [])}


def shown_matrices(doc):
    """World matrices with every occupant node shown at full size, as the page shows it (it scales the node from
    occupant_default_scale back to one)."""
    out = {}

    def walk(i, parent):
        node = doc['nodes'][i]
        if node.get('name', '').startswith('Cabin_occupant') and 'scale' in node and max(node['scale']) < 1e-2:
            node = {k: v for k, v in node.items() if k != 'scale'}
        m = parent @ node_matrix(node)
        out[i] = m
        for c in doc['nodes'][i].get('children', []):
            walk(c, m)
    for r in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(r, np.eye(4))
    return out


def mesh_points(doc, blob, index, world):
    node = doc['nodes'][index]
    if 'mesh' not in node:
        return np.zeros((0, 3))
    p = np.concatenate([accessor(doc, blob, prim['attributes']['POSITION']) for prim in doc['meshes'][node['mesh']]['primitives']])
    return p @ world[index][:3, :3].T + world[index][:3, 3]


def subtree_points(doc, blob, root, world):
    stack, out = [root], []
    while stack:
        i = stack.pop()
        stack += doc['nodes'][i].get('children', [])
        out.append(mesh_points(doc, blob, i, world))
    return np.concatenate(out)


def drop_nodes(doc, names):
    at = index_of(doc)
    gone = {at[n] for n in names if n in at}
    if gone:
        remove_nodes(doc, gone)
    return sorted(n for n in names if n in at)


# ---- seats and people -----------------------------------------------------------------------------------------

def contoured_seat(doc):
    """The KP-2A contoured seat build_realistic_cabins.py drew into this cabin (one mesh every seat shares)."""
    meshes = {mesh.get('name'): i for i, mesh in enumerate(doc['meshes'])}
    return meshes['Realistic_contoured_seat']


def layout(plan):
    """[(seat name, occupant name or None, x, z)] for the pilot and the passengers, front row first, port before
    starboard (the order the record and the schedule fill them in)."""
    out = [('Cabin_pilot', None, plan['pilot'], 0.0)]
    k = 0
    for x in plan['rows']:
        for z in (-plan['pair_z'], plan['pair_z']):
            k += 1
            out.append((f'Cabin_passenger_{k:02d}', f'Cabin_occupant_{k:02d}', x, z))
    return out[:1 + plan['passengers']]


def ensure_nodes(doc, plan):
    """Seat and occupant nodes for every place the plan has: a cabin with fewer places gets more, made as the cabin
    kit made its own (build_uam_cabins.add_cabin): a seat node with its upholstery under it, and an occupant node beside
    it, hidden by its scale, under the cabin's root."""
    at = index_of(doc)
    cabin = parent_of(doc)[at['Cabin_pilot']]
    added = []
    for seat, occupant, _, _ in layout(plan)[1:]:
        if seat not in at:
            doc['nodes'].append({'name': seat + '_upholstery'})
            doc['nodes'].append({'name': seat, 'extras': {'cabin_role': 'passenger_seat'}, 'children': [len(doc['nodes']) - 1]})
            doc['nodes'][cabin]['children'].append(len(doc['nodes']) - 1)
            added.append(seat)
        if occupant not in at:
            doc['nodes'].append({'name': occupant, 'scale': [1e-4] * 3, 'extras': {'illustration_only': True}})
            doc['nodes'][cabin]['children'].append(len(doc['nodes']) - 1)
            added.append(occupant)
        at = index_of(doc)
    return added


def place_seats(doc, plan, grow):
    """Every seat where the plan has it, its occupant node with it; the seat is the cabin's own contoured seat drawn
    `grow` times its size (the seat unit it was drawn at to this one), narrower across where two stand abreast."""
    at = index_of(doc)
    mesh = contoured_seat(doc)
    for seat, occupant, x, z in layout(plan):
        for name in (seat, occupant):
            if name is None:
                continue
            node = doc['nodes'][at[name]]
            node['translation'] = [float(x), float(plan['floor']), float(z)]
            node.pop('rotation', None)
        upholstery = doc['nodes'][at[seat + '_upholstery']]
        upholstery['mesh'] = mesh
        upholstery['scale'] = [float(grow), float(grow), float(grow * (plan['across'] if seat != 'Cabin_pilot' else 1.0))]
    return mesh


def seat_cast(doc, blob, profile, scale, seat_unit, cast, tag):
    """Every passenger and the pilot as figures of the cast at full size, on the cushion of these seats."""
    figures = [node.get('name') for node in doc['nodes'] if node.get('name', '').endswith('_figure')]
    drop_nodes(doc, figures + ['Cabin_occupant_pilot'])
    return cabin_people.seat_people(doc, blob, profile, unit=1.0 / scale, seat_m=CUSHION * seat_unit * scale,
                                    reach_m=REACH_M, passengers=cast[:len(profile['occupant_nodes'])], pilot=PILOT, tag=tag,
                                    tool=TOOL)


def eye_of(doc, blob, name, per_m):
    """Where the person on an occupant node looks from: a little ahead of the middle of the head, below its top. The
    eye, and the way the seat faces, in the cabin's frame."""
    node = doc['nodes'][index_of(doc)[name]]
    figure = doc['nodes'][node['children'][0]]
    p = np.concatenate([accessor(doc, blob, prim['attributes']['POSITION']) for prim in doc['meshes'][figure['mesh']]['primitives']])
    top = p[:, 1].max()
    head = p[p[:, 1] > top - 0.22 * per_m]
    local = np.array([head[:, 0].mean() + 0.06 * per_m, top - 0.115 * per_m, 0.0])
    m = node_matrix({k: v for k, v in node.items() if k != 'scale'})
    return m[:3, :3] @ local + m[:3, 3], m[:3, :3] @ [1.0, 0, 0]


def passenger_eyes(doc, blob, profile, per_m):
    views = []
    for k, name in enumerate(profile['occupant_nodes']):
        eye, forward = eye_of(doc, blob, name, per_m)
        views.append({'id': f'seat_{k + 1:02d}', 'label': f'승객석 {k + 1}', 'eye': [round(float(v), 4) for v in eye],
                      'occupant_node': name, 'forward': [int(round(v)) for v in forward]})
    return views


# ---- the floor and the kit ------------------------------------------------------------------------------------

def fitted_floor(doc, blob, skin, plan, carpet, per_m):
    """The cabin floor at the plan's height, its outline the skin's at that height less a hand's breadth."""
    y = plan['floor']
    xs = np.arange(plan['floor_x'][0], plan['floor_x'][1] + 1e-9, 0.02)
    thick = 0.03 * per_m                    # the floor panel, 3 cm
    w = np.minimum(skin.half_width(xs, y + 0.004), skin.half_width(xs, y - thick)) - 0.012 * per_m
    keep = np.isfinite(w) & (w > 0.05 * per_m)
    xs, w = xs[keep], w[keep]
    if len(xs) < 3:
        raise ValueError('no floor fits at this height')
    # where a ray ran out through an opening (a door gap), take its neighbours'
    w = np.minimum(w, np.convolve(np.pad(w, 2, mode='edge'), np.ones(5) / 5, mode='valid') + 0.02 * per_m)
    top = [[x, y, z] for x, half in zip(xs, w) for z in (-half, half)]
    f = Furniture()
    n = len(xs)
    ids = []
    for i in range(n - 1):
        a, b, c, d = 2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2
        ids += [a, b, c, a, c, d]
    tile = 12 / max(plan.get('tile', 0.3), 1e-6)
    f.append(carpet, top, [[0, 1, 0]] * len(top), [[p[0] * tile, p[2] * tile] for p in top], ids)
    for side in (-1, 1):                     # the edge, down to the floor's thickness
        rim = [[x, yy, side * half] for x, half in zip(xs, w) for yy in (y, y - thick)]
        ids = []
        for i in range(n - 1):
            a, b, c, d = 2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2
            ids += [a, b, c, a, c, d] if side > 0 else [a, c, b, a, d, c]
        f.append(carpet, rim, [[0, 0, side]] * len(rim), [[p[0] * tile, p[1] * tile] for p in rim], ids)
    return f.write(doc, blob, VERSION + '_floor'), [float(xs[0]), float(xs[-1])]


KIT_WHOLE = ('detailed_cabin_20260923', 'Cabin_sill_', 'Cabin_side_liner', 'Cabin_partition', 'Cabin_floor_runner', 'Premium_')
KIT_TRIANGLES = ('detailed_cabin_20260923_lining', 'detailed_cabin_20260923_window')


def kit_policy(name):
    if name.startswith(KIT_TRIANGLES):
        return 'triangles'
    if name == 'detailed_cabin_20260923' or name.startswith(KIT_WHOLE[1:]):
        return 'pieces'
    return None


def pieces_of(positions, tri):
    """Label each triangle with the piece it belongs to: triangles touching at a shared position are one piece."""
    key = np.round(positions / 1e-5).astype(np.int64)
    _, weld = np.unique(key, axis=0, return_inverse=True)
    t = weld.ravel()[tri]
    label = np.arange(weld.max() + 1)
    while True:
        low = label[t].min(axis=1)
        before = label.copy()
        for k in range(3):
            np.minimum.at(label, t[:, k], low)
        label = label[label]
        if np.array_equal(label, before):
            break
    return label[t[:, 0]]


def clear_kit(doc, blob, occupied, margin, skin=None, roof_from=None, per_m=1.0, heads=None):
    """Clear the cabin kit away from the seats and the people (`occupied`: points, file units): what comes within
    `margin` of them is taken out, a piece of furniture whole and the lining triangle by triangle. A piece that hangs
    from the roof (all of it above `roof_from`) is raised instead, over every head (`heads`, the highest point of the
    people), a centimetre at a time until it clears the people and still stands inside the skin; only one that cannot
    be is taken out. Returns ({node: triangles taken out}, {node: pieces raised})."""
    import open3d as o3d
    world = world_matrices(doc)
    entries, tris = [], []
    for i, m in world.items():
        node = doc['nodes'][i]
        policy = kit_policy(node.get('name', ''))
        if policy is None or 'mesh' not in node:
            continue
        for k, prim in enumerate(doc['meshes'][node['mesh']]['primitives']):
            p = accessor(doc, blob, prim['attributes']['POSITION'])
            t = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
            if not len(t):
                continue
            entries.append((i, k, policy, p, t))
            tris.append((p @ m[:3, :3].T + m[:3, 3])[t])
    if not tris:
        return {}, {}
    all_tris = np.concatenate(tris).astype(np.float32)
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(all_tris.reshape(-1, 3)), o3d.core.Tensor(np.arange(len(all_tris) * 3, dtype=np.uint32).reshape(-1, 3)))
    people = np.ascontiguousarray(occupied, np.float32)
    hit = scene.compute_closest_points(o3d.core.Tensor(people))
    near = np.linalg.norm(hit['points'].numpy() - people, axis=1) < margin
    marked = np.zeros(len(all_tris), bool)
    marked[np.unique(hit['primitive_ids'].numpy()[near])] = True
    search = o3d.core.nns.NearestNeighborSearch(o3d.core.Tensor(people))
    search.knn_index()

    def clear_of_people(points):
        _, d2 = search.knn_search(o3d.core.Tensor(np.ascontiguousarray(points, np.float32)), 1)
        return float(np.sqrt(d2.numpy().min())) > margin

    taken, raised = {}, {}
    # each primitive is rewritten once: meshes may be shared, so a node gets its own copy
    offset = 0
    for i, k, policy, p, t in entries:
        mine = marked[offset:offset + len(t)]
        offset += len(t)
        if not mine.any():
            continue
        m = world[i]
        moved = p.copy()
        if policy == 'pieces':
            label = pieces_of(p, t)
            mine = np.zeros(len(t), bool)
            for piece in np.unique(label[marked[offset - len(t):offset]]):
                faces = label == piece
                corners = np.unique(t[faces])
                at = p[corners] @ m[:3, :3].T + m[:3, 3]
                lift = None
                if skin is not None and roof_from is not None and at[:, 1].min() > roof_from:
                    least = max(0.01 * per_m, (heads if heads is not None else -np.inf) + 0.02 * per_m - at[:, 1].min())
                    for dy in least + np.arange(0.0, 0.40, 0.01) * per_m:
                        up = at + [0.0, dy, 0.0]
                        if clear_of_people(up) and skin.clearance(up).min() > 0.005 * per_m:
                            lift = dy
                            break
                if lift is None:
                    mine |= faces
                else:
                    moved[corners] = p[corners] + np.linalg.solve(m[:3, :3], [0.0, lift, 0.0])
                    raised[doc['nodes'][i]['name']] = raised.get(doc['nodes'][i]['name'], 0) + 1
        node = doc['nodes'][i]
        mesh = copy.deepcopy(doc['meshes'][node['mesh']])
        prim = mesh['primitives'][k]
        if not np.array_equal(moved, p):
            values = np.ascontiguousarray(moved, np.float32)
            blob.extend(b'\0' * (-len(blob) % 4))
            doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': values.nbytes, 'target': 34962})
            blob.extend(values.tobytes())
            doc['accessors'].append({'bufferView': len(doc['bufferViews']) - 1, 'componentType': 5126, 'count': int(len(values)),
                                     'type': 'VEC3', 'min': [float(v) for v in values.min(axis=0)],
                                     'max': [float(v) for v in values.max(axis=0)]})
            prim['attributes'] = dict(prim['attributes'], POSITION=len(doc['accessors']) - 1)
        keep = t[~mine].astype(np.uint32).ravel()
        blob.extend(b'\0' * (-len(blob) % 4))
        doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': keep.nbytes, 'target': 34963})
        blob.extend(keep.tobytes())
        doc['accessors'].append({'bufferView': len(doc['bufferViews']) - 1, 'componentType': 5125, 'count': int(keep.size), 'type': 'SCALAR'})
        prim['indices'] = len(doc['accessors']) - 1
        doc['meshes'].append(mesh)
        node['mesh'] = len(doc['meshes']) - 1
        if mine.any():
            taken[node['name']] = taken.get(node['name'], 0) + int(mine.sum())
    return taken, raised


# ---- the cockpit ----------------------------------------------------------------------------------------------

def place_cockpit(doc, blob, profile, eye, pilot_seat, skin):
    """The transplanted KP-2A cockpit module placed again from this pilot's eye and floor, as
    build_realistic_cabins.fit_cockpit places it, and made smaller about the pilot's floor where the skin does not hold
    it. The screens and inceptors of the record move with it."""
    at = index_of(doc)
    root = at[rc.TRANSPLANT]
    node = doc['nodes'][root]
    old_scale, old_t = np.array(node['scale'], float), np.array(node['translation'], float)
    local = np.concatenate([accessor(doc, blob, prim['attributes']['POSITION'])
                            for c in node.get('children', []) if 'mesh' in doc['nodes'][c]
                            for prim in doc['meshes'][doc['nodes'][c]['mesh']]['primitives']])[::5]
    k_eye = (eye[1] - pilot_seat[1]) / (MODULE_EYE[1] - MODULE_SEAT[1])
    anchor = np.array([eye[0], pilot_seat[1], eye[2]])
    anchor_kp2a = np.array([MODULE_EYE[0], MODULE_SEAT[1], MODULE_EYE[2]])
    k, tried = k_eye, []
    while True:
        panel = anchor + k * (np.array([(rc.KP2A_PANEL_X[0] + rc.KP2A_PANEL_X[1]) / 2, 0.85, 0.0]) - anchor_kp2a)
        room = float(np.min([skin.half_width(np.array([panel[0]]), panel[1] + dy)[0] for dy in (-0.10, 0.0, 0.10)]))
        across = min(k, 0.92 * room / rc.KP2A_PANEL_HALF) if np.isfinite(room) else k
        scale = np.array([k, k, across])
        translation = anchor - scale * anchor_kp2a
        outside = float((skin.clearance(local * scale + translation) < 0).mean())
        tried.append([round(float(k), 4), round(outside, 4)])
        if outside <= rc.FIT_OUTSIDE or k < 0.45 * k_eye:
            break
        k *= 0.97
    node['scale'] = [float(v) for v in scale]
    node['translation'] = [float(v) for v in translation]
    move = lambda p: [round(float(v), 5) for v in (np.asarray(p, float) - old_t) / old_scale * scale + translation]  # noqa: E731
    for screen in profile['screens']:
        screen['center'] = move(screen['center'])
        screen['width'] = round(screen['width'] * scale[2] / old_scale[2], 5)
        screen['height'] = round(screen['height'] * scale[1] / old_scale[1], 5)
    for control in profile['controls'].values():
        control['anchor'] = move(control['anchor'])
    transplant = profile['cockpit_module']['transplant']
    transplant.update(scale=[round(float(v), 5) for v in scale], translation=[round(float(v), 5) for v in translation],
                      room_across_units=round(room, 4) if np.isfinite(room) else None, scale_by_eye=round(float(k_eye), 5),
                      outside_share=round(outside, 5), fit_tried=tried, from_eye=[round(float(v), 4) for v in eye],
                      placed_again={'version': VERSION, 'tool': TOOL, 'skin': type(skin).__name__})
    return {'scale': transplant['scale'], 'scale_by_eye': transplant['scale_by_eye'], 'outside_share': outside}


# ---- building -------------------------------------------------------------------------------------------------

def pin(asset_id, path, record):
    """Keep the model a refit starts from, and the asset record it was drawn with, by the model's hash: a rebuild
    starts again from both (the record's cockpit, seats and doors are those of that model)."""
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    keep = path if path.parent == PINNED / asset_id else PINNED / asset_id / f'{digest[:16]}_{path.name}'
    if not keep.exists():
        keep.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, keep)
    kept_record = PINNED / asset_id / f'{digest[:16]}_asset.json'
    if not kept_record.exists():
        kept_record.write_bytes(record)
    return keep, digest


def target_of(asset_id, meta):
    """The file this step rewrites: the Joby's cabin rig, the flown model of the others."""
    flight = meta['flight_visual']
    return LIB / asset_id / (flight.get('airframe', {}).get('source') or flight['path'])


def source_of(asset_id, meta, rebuild):
    """The model a refit starts from, and the asset record (bytes) that goes with it."""
    record = meta['flight_visual'].get('cabin_refit')
    if rebuild and record:
        path = PINNED / asset_id / f"{record['source_sha256'][:16]}_{record['source']}"
        if hashlib.sha256(path.read_bytes()).hexdigest() != record['source_sha256']:
            raise SystemExit(f'{asset_id}: {path} is not the model the refit was made from')
        return path, (PINNED / asset_id / f"{record['source_sha256'][:16]}_asset.json").read_bytes()
    if record and not rebuild:
        raise SystemExit(f'{asset_id}: already refitted; --rebuild starts again from the model it was made from')
    return target_of(asset_id, meta), (LIB / asset_id / 'asset.json').read_bytes()


def build(asset_id, rebuild=False):
    plan = PLANS[asset_id]
    current = json.loads((LIB / asset_id / 'asset.json').read_bytes())
    source, record_bytes = source_of(asset_id, current, rebuild)
    pinned, source_sha = pin(asset_id, source, record_bytes)
    meta = json.loads(record_bytes)               # the record of the model the refit starts from
    doc, raw = read_glb(source)
    blob = bytearray(raw)
    flight, profile = meta['flight_visual'], copy.deepcopy(meta['cockpit'])
    before = {'display_extent_m': flight['display_extent_m'], 'measured_extent_m': flight['measured_extent_m'],
              'seats': flight.get('seats'), 'figure_scale': flight.get('cabin_people', {}).get('figure_scale', 1.0)}
    if 'display_extent_m' in plan:
        display, measured = plan['display_extent_m'], plan['measured_extent_m']
    else:
        display, measured = None, None                 # set from the written file below
    scale = display / measured if display else plan.get('scale', flight['display_extent_m'] / flight['measured_extent_m'])
    n = plan['passengers']
    # every place past the plan's leaves the model, whatever the record said (a rebuild reads the refitted record)
    seats = [f'Cabin_passenger_{k:02d}' for k in range(1, n + 1)]
    occupants = [f'Cabin_occupant_{k:02d}' for k in range(1, n + 1)]
    places = [node.get('name', '') for node in doc['nodes'] if re.fullmatch(r'Cabin_(passenger|occupant)_\d\d', node.get('name', ''))]
    dropped = drop_nodes(doc, [name for name in places if name not in seats + occupants])
    keep_views = [v for v in profile['viewpoints'] if v.get('occupant_node') in occupants]
    profile.update(seat_nodes=seats, occupant_nodes=occupants, passenger_seats=n, viewpoints=keep_views, interior=plan['interior'])
    if plan['refit']:
        record_added = ensure_nodes(doc, plan)
        places = layout(plan)[1:]
        profile.update(seat_nodes=[s for s, _, _, _ in places], occupant_nodes=[o for _, o, _, _ in places])
    else:
        record_added = []
    record = {'version': VERSION, 'tool': TOOL, 'nodes_added': record_added, 'source': target_of(asset_id, meta).name,
              'source_sha256': source_sha, 'passengers': n, 'seats_taken_out': dropped, 'before': before}
    people = flight.get('cabin_people')
    if plan['refit']:
        seat_unit = SEAT_M / scale
        skin = JobySkin() if plan['skin'] == 'joby' else MeshSkin(doc, blob)
        drawn_at = flight['realistic_cabin']['seat_top_units'] / CUSHION    # the seat unit build_realistic_cabins.py drew at
        place_seats(doc, plan, seat_unit / drawn_at)
        tag = asset_id.split('_')[0].upper()
        people = seat_cast(doc, blob, profile, scale, seat_unit, cabin_people.CAST_ABOARD[asset_id]['passengers'], tag)
        people.update(seat_top_units=round(CUSHION * seat_unit, 4), seat_rule='kp2a_cushion', source=record['source'],
                      source_sha256=source_sha)
        profile['viewpoints'] = passenger_eyes(doc, blob, profile, 1.0 / scale)
        # the floor, drawn again at the plan's height
        at = index_of(doc)
        floor = doc['nodes'][at['Cabin_floor']]
        carpet = doc['meshes'][floor['mesh']]['primitives'][0]['material']
        mesh, span = fitted_floor(doc, blob, skin, {**plan, 'tile': seat_unit}, carpet, 1.0 / scale)
        floor.update(mesh=mesh)
        for key in ('translation', 'scale', 'rotation'):
            floor.pop(key, None)
        # the pilot's eye and the cockpit module from it
        pilot_seat = np.array(doc['nodes'][at['Cabin_pilot']]['translation'], float)
        eye, _ = eye_of(doc, blob, 'Cabin_occupant_pilot', 1.0 / scale)
        profile['eye'] = [round(float(v), 4) for v in eye]
        cockpit = place_cockpit(doc, blob, profile, eye, pilot_seat, skin)
        # what stands where the seats and the people are now leaves the kit
        shown = shown_matrices(doc)
        at = index_of(doc)
        occupied = np.concatenate([subtree_points(doc, blob, at[name], shown)
                                   for name in ['Cabin_pilot', *profile['seat_nodes'], *profile['occupant_nodes'], 'Cabin_occupant_pilot']])
        # what hangs from the roof is raised over the heads where the skin has room: all of it above a standing
        # passenger's shoulder over the floor (1.0 m)
        heads = max(float(subtree_points(doc, blob, at[name], shown)[:, 1].max())
                    for name in [*profile['occupant_nodes'], 'Cabin_occupant_pilot'])
        taken, raised = clear_kit(doc, blob, occupied, CLEAR_M / scale, skin=skin, roof_from=plan['floor'] + 1.0 / scale,
                                  per_m=1.0 / scale, heads=heads)
        # nothing of a seat or a person stands out of the skin
        worst = {}
        for name in ['Cabin_pilot', *profile['seat_nodes'], *profile['occupant_nodes'], 'Cabin_occupant_pilot']:
            worst[name] = round(float(skin.clearance(subtree_points(doc, blob, at[name], shown)).min() * scale), 4)
        if min(worst.values()) < SKIN_M:
            raise ValueError(f'{asset_id}: through the skin {worst}')
        record.update(seat_unit_m=SEAT_M, seat_unit=round(seat_unit, 5), across=plan['across'], floor=plan['floor'],
                      floor_span=[round(v, 4) for v in span], pilot=plan['pilot'], rows=list(plan['rows']), pair_z=plan['pair_z'],
                      kit_triangles_taken_out=taken, kit_pieces_raised=raised, clearance_to_skin_m=worst, cockpit=cockpit,
                      skin='joby_airframe_geometry (the exterior publish_joby_airframe.py draws)' if plan['skin'] == 'joby'
                      else 'the flight model\'s own skin and glazing')
    else:
        approaches = profile['ground_door'].get('cabin_path', {}).get('seat_approaches_m')
        if approaches:
            profile['ground_door']['cabin_path']['seat_approaches_m'] = approaches[:n]
        if people:
            people = copy.deepcopy(people)
            people['passengers'] = {k: v for k, v in people['passengers'].items() if k in profile['occupant_nodes']}
        # the passengers' eyes from the people in the seats, as the refitted cabins have them (the kit's were a
        # seat unit's rule, behind the head of a person who leans back)
        profile['viewpoints'] = passenger_eyes(doc, blob, profile, 1.0 / scale)
    doc['buffers'] = [{'byteLength': len(blob)}]
    blob = _compact(doc, blob)
    prune_materials(doc)
    blob = _compact(doc, blob)
    # The other refits are intermediate inputs to the final airframe batch.
    if asset_id == 'projectairsim_airtaxi':
        from bake_cockpit_footwell import bake
        bake(doc, blob, asset_id, profile)
    return doc, blob, meta, profile, people, record, scale, display


def size_basis(asset_id, path, scale, display, measured, seats):
    """The record's sentence on the size it is drawn at, from the file: overall, and the airframe without its rotors."""
    import glb_scene
    doc, blob = read_glb(path)
    tris = glb_scene.triangles(doc, blob).reshape(-1, 3)
    size = (tris.max(axis=0) - tris.min(axis=0)) * scale
    body = BODY[asset_id]
    frame = glb_scene.triangles(doc, blob, lambda node, material: node == body).reshape(-1, 3)
    airframe = (frame.max(axis=0) - frame.min(axis=0)) * scale
    what = {'projectairsim_airtaxi': '2인승(조종사 1 + 승객 2) 운항 크기',
            'joby_s4': '4인승(조종사 1 + 승객 4) 운항 크기, 조비 S4 공개 제원(동체 길이 약 6.4 m, 날개 약 10.7 m)에 맞춤',
            'amvlab_evtol': '6인승(조종사 1 + 승객 6) 운항 크기'}[asset_id]
    return (f'{what}: 기체 {airframe[0]:.2f} x {airframe[2]:.2f} m(길이 x 폭, 로터 제외), 전체 길이 {size[0]:.2f} m, '
            f'높이 {size[1]:.2f} m, 전체 폭 {display:.2f} m(로터 원판 포함). '
            f'GLB 실측 최대 변 {measured} m에 균일 배율 {scale:.6f} 적용. 단일/수동/다중/Physical 화면 공통. '
            '제조사 확정 형상이 아닌 표시용 모델이다. 탑승객은 키 1.65~1.85 m의 실물 크기로 앉는다; '
            '카메라 거리에 따라 기체를 확대하지 않는다.')


# the node that draws each airframe's fuselage and wing (its rotors and pods are other nodes)
BODY = {'projectairsim_airtaxi': 'AeroDTExport_00_Frame', 'joby_s4': 'AeroDTExport_joby_s4', 'amvlab_evtol': 'eVTOL'}


def publish(asset_id, doc, blob, meta, profile, people, record, scale, display):
    folder = LIB / asset_id
    target = target_of(asset_id, meta)
    temporary = target.with_suffix('.glb.tmp')
    write_glb(temporary, doc, blob)
    temporary.replace(target)
    data = target.read_bytes()
    path = folder / 'asset.json'
    raw = path.read_bytes()
    current = json.loads(raw)
    flight = current['flight_visual']
    if PLANS[asset_id].get('measure'):                  # the AirTaxi: the size it is drawn at, measured
        import glb_scene
        tris = glb_scene.triangles(*read_glb(target)).reshape(-1, 3)
        measured = round(float((tris.max(axis=0) - tris.min(axis=0)).max()), 6)
        display = round(measured * scale, 5)
    elif display is not None:
        measured = PLANS[asset_id]['measured_extent_m']
    else:
        display, measured = flight['display_extent_m'], flight['measured_extent_m']
    # the doors are recorded at the scale of the record the refit started from
    old_scale = float(meta['flight_visual']['display_extent_m']) / float(meta['flight_visual']['measured_extent_m'])
    flight.update(display_extent_m=display, measured_extent_m=measured, seats=profile['passenger_seats'])
    flight['size_basis'] = size_basis(asset_id, folder / flight['path'], display / measured, display, measured, profile['passenger_seats'])
    if people:
        flight['cabin_people'] = people
    record['written'] = {'path': target.name, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
    flight['cabin_refit'] = record
    if target.name == flight['path']:
        flight.update(sha256=record['written']['sha256'], bytes=len(data))
    door = profile.get('ground_door', {})
    ratio = (display / measured) / old_scale
    if abs(ratio - 1) > 1e-6 and door:
        # the hatch is where it was on the airframe: its drawn place grows with the drawing (build_ground_doors.py
        # stands the crew 0.12 m off the skin, which does not grow)
        door['forward_m'] = door['forward_m'] * ratio
        door['height_m'] = door['height_m'] * ratio
        door['right_m'] = (door['right_m'] - 0.12) * ratio + 0.12
    current['cockpit'] = {**current['cockpit'], **profile}
    newline = b'\r\n' if b'\r\n' in raw else b'\n'
    text = json.dumps(current, ensure_ascii=b'\\u' in raw, indent=2) + '\n'
    path.write_bytes(text.encode('utf-8').replace(b'\n', newline))
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('aircraft', nargs='*', default=list(PLANS))
    parser.add_argument('--check', action='store_true', help='build and report; publish nothing')
    parser.add_argument('--out', type=Path, help='with --check: write each model here, to look at it')
    parser.add_argument('--rebuild', action='store_true', help='start again from the model the last refit was made from')
    args = parser.parse_args()
    report = {}
    for asset_id in args.aircraft:
        doc, blob, meta, profile, people, record, scale, display = build(asset_id, args.rebuild)
        report[asset_id] = {k: record.get(k) for k in ('passengers', 'seats_taken_out', 'kit_triangles_taken_out',
                                                        'clearance_to_skin_m', 'cockpit', 'floor_span')}
        if args.check:
            if args.out:
                args.out.mkdir(parents=True, exist_ok=True)
                write_glb(args.out / f'{asset_id}.glb', doc, blob)
                (args.out / f'{asset_id}.cockpit.json').write_text(json.dumps(profile, ensure_ascii=False, indent=1), encoding='utf-8')
            continue
        report[asset_id]['published'] = str(publish(asset_id, doc, blob, meta, profile, people, record, scale, display).relative_to(ROOT))
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
