"""Fit the shared cockpit module, a lining of its own shape and new seats into the AMVLab, Joby S4 and AirTaxi cabins.

    python fit_cockpit_module.py [asset id ...]           # the cabin rig and asset.json of each, in place
    python fit_cockpit_module.py --model rig.glb --output out.glb <asset id>   # one file, no record written

The cabin rigs used to carry the KP-2A's 2026-11-21 panel stretched to each cabin, with displays out of reach and the
pilot's hands in the air. This puts the module of cockpit_module.py in at its true size: only moved, never scaled
(metres over the aircraft's metres per file unit), with the NAV display where the KP-2A pilot has it from the eye.
It then hangs a lining cut from the aircraft's own skin (cabin_liner.py), the seats of cabin_seats.py, and closes the
pilot's hands on the two grips. Exterior, glazing, doors, rig nodes, seat places and eyes are not touched.

The Joby and the AMVLab are flown from what publish_joby_airframe.py and publish_amvlab_airframe.py draw round these
rigs: run those afterwards. The AirTaxi's rig is the file that is flown. Running this again writes the same bytes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

import cabin_liner
import cabin_seats
import cockpit_layout as L
import cockpit_module as module
from glb_scene import world_matrices
from split_rotor_nodes import read_glb, write_glb

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / 'models/visual_assets/aircraft/civilian'
TOOL = 'tools/visual_assets/fit_cockpit_module.py'
VERSION = 'cabin_fit_20261229'
TRANSPLANT, STATIC, LINER = 'Cockpit_KP2A_transplant', 'Cockpit_KP2A_static', 'Cabin_liner'
EYE = (-0.7127, 0.3751, 0.0)                         # the KP-2A design eye from its NAV display, metres
FIREWALL = .046                                      # the lining's firewall ahead of the NAV display (cabin_liner: shroud x), metres
GRAIN = .12                                          # metres the leather's picture covers
GRIP = {'stick': (.0055, .0620, 0.0), 'throttle': (0.0, .0620, 0.0)}   # middle of each grip from its anchor, metres
# What each aircraft decides: how far the module moves off the KP-2A's eye line, the pilot's floor (file units), and
# the lining's numbers (cabin_liner.fit). `skin_gap`: nothing of the consoles or the lining's ends nearer the skin, metres.
PLACE = {
    'amvlab_evtol': dict(
        shift=(0, 0, 0), skin='amvlab', reach=.29,
        liner=dict(inset=.024, skin_gap=.005, apart=True, trim='light', floor=.35, aft=.165, front=2.30, roof_front=1.54, middle=.80, carpet=.20, step=.095, rows=16, fine=(.012, .0009),
                   ledge=((.1, .612), (1.46, .612), (1.75, .598), (2.00, .584), (2.20, .576), (2.34, .580)),
                   ledge_depth=((.1, .075), (1.45, .075), (1.62, .030), (2.3, .010)),
                   wing_box=(dict(drop=.036, x=(.06, .22, .70, .86), z=(-1, 0, .165, .250), smooth=True),),
                   shroud=dict(x=.045, half=.500, y=.115, fall=((.12, .108), (.26, .060), (.42, -.030), (.60, -.150), (.78, -.265), (.95, -.290))))),
    'joby_s4': dict(
        shift=(-.05, -.05, 0), skin='joby', reach=.29,
        liner=dict(inset=.0105, floor=.37, aft=-.535, front=1.14, roof_front=.37, middle=.75, carpet=.20,
                   ledge=((-.6, .620), (-.52, .600), (-.34, .585), (0., .566), (.40, .551), (.70, .534), (1.00, .511), (1.2, .494)), step=.040,
                   ledge_depth=((-.6, .006), (-.10, .006), (.10, .012), (.9, .012), (1.2, .006)),
                   rows=28, square=True, foot=.195, wing_box=(dict(drop=.128, x=(-.43, -.06, .14, .345), z=(.190, .228, .250, .350)), dict(drop=.030, x=(-.42, -.26, .38, .46), z=(.25, .345, .40, .5)),
                                      dict(drop=.030, x=(-.50, -.42, .32, .40), z=(.090, .125, .190, .230))),
                   shroud=dict(x=.045, half=.470, hug=True, y=.115, fall=((.12, .108), (.24, .050), (.36, -.060), (.50, -.200), (.68, -.330), (.82, -.390))))),
    'projectairsim_airtaxi': dict(
        shift=(0, -.10, 0), skin='airtaxi', reach=.42, console=(9., .600),
        liner=dict(inset=.068, floor=.72, aft=-.94, front=2.58, roof_front=.96, middle=1.40, carpet=.60, lap=.020, chin=True, trim='light',
                   ledge=((-1., 1.365), (.90, 1.365), (1.05, 1.262), (1.40, 1.238), (1.78, 1.203), (2.20, 1.160), (2.40, 1.115), (2.60, 1.060)),
                   ledge_depth=((-1., .050), (.90, .050), (1.10, .025), (2.60, .010)), rows=72,
                   shroud=dict(x=.045, half=.500, y=.115, fall=((.12, .108), (.28, .040), (.45, -.080), (.62, -.210), (.80, -.320), (.95, -.395))))),
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def reached(doc):
    seen, stack = set(), list(doc['scenes'][doc.get('scene', 0)]['nodes'])
    while stack:
        i = stack.pop()
        if i not in seen: seen.add(i); stack += doc['nodes'][i].get('children', [])
    return seen


def compact(doc, blob):
    """Drop every node nothing reaches and every mesh, material, picture and byte nothing uses. Order is kept."""
    keep = sorted(reached(doc)); at = {old: new for new, old in enumerate(keep)}
    doc['nodes'] = [doc['nodes'][i] for i in keep]
    for node in doc['nodes']:
        if 'children' in node: node['children'] = [at[c] for c in node['children']]
        if not node.get('children', True): del node['children']
    doc['scenes'] = [{**doc['scenes'][doc.get('scene', 0)], 'nodes': [at[i] for i in doc['scenes'][doc.get('scene', 0)]['nodes']]}]
    doc['scene'] = 0
    if doc.get('animations') or doc.get('skins'): raise ValueError('a rig with animations or skins is not one of these')

    def shrink(key, users):
        used = sorted({v for _, _, v in users()}); where = {old: new for new, old in enumerate(used)}
        for owner, k, v in list(users()): owner[k] = where[v]
        if key in doc: doc[key] = [doc[key][i] for i in used]

    def infos(value):
        if isinstance(value, dict):
            for k, v in value.items():
                if k.endswith('Texture') and isinstance(v, dict) and 'index' in v: yield v, 'index', v['index']
                yield from infos(v)
        elif isinstance(value, list):
            for v in value: yield from infos(v)
    shrink('meshes', lambda: [(n, 'mesh', n['mesh']) for n in doc['nodes'] if 'mesh' in n])
    prims = lambda: [p for m in doc['meshes'] for p in m['primitives']]
    shrink('materials', lambda: [(p, 'material', p['material']) for p in prims() if 'material' in p])
    shrink('textures', lambda: list(infos(doc['materials'])))
    shrink('images', lambda: [(t, 'source', t['source']) for t in doc.get('textures', []) if 'source' in t])
    shrink('samplers', lambda: [(t, 'sampler', t['sampler']) for t in doc.get('textures', []) if 'sampler' in t])
    shrink('accessors', lambda: [(p['attributes'], k, v) for p in prims() for k, v in p['attributes'].items()]
           + [(p, 'indices', p['indices']) for p in prims() if 'indices' in p])
    shrink('bufferViews', lambda: [(a, 'bufferView', a['bufferView']) for a in doc['accessors'] if 'bufferView' in a]
           + [(i, 'bufferView', i['bufferView']) for i in doc.get('images', []) if 'bufferView' in i])
    out = bytearray()
    for view in doc['bufferViews']:
        start = view.get('byteOffset', 0)
        out.extend(b'\0' * (-len(out) % 4)); view['byteOffset'] = len(out)
        out.extend(blob[start:start + view['byteLength']])
    out.extend(b'\0' * (-len(out) % 4))
    doc['buffers'] = [{'byteLength': len(out)}]
    return out


KIT = ('Cabin_trim', 'Premium_liner', 'Premium_metal', 'detailed_cabin_20260923_', 'Cabin_cushion', 'Cabin_metal', 'Cabin_liner', 'Cabin_light')


def clear(doc):
    """Take out the old panel, the cabin kit's trim and lining, and what an earlier run of this put in."""
    names = lambda n: n.get('name') or ''
    gone = set()
    for i, node in enumerate(doc['nodes']):
        name = names(node)
        if (name.startswith(('Cockpit_KP2A', 'detailed_cabin_20260923', 'Cabin_sill_', 'Cabin_partition_', 'Cabin_side_liner_', 'Cabin_liner',
                             'Cabin_floor_runner', 'Cabin_fittings', 'AeroDT_CockpitFootwell', 'Cabin_occupant_pilot_controls')) or name in ('AirTaxi_boarding_sills',)):
            gone.add(i)
        elif name.startswith('Ground_door_') and 'mesh' in node:
            mesh = doc['meshes'][node['mesh']]
            keep = [p for p in mesh['primitives'] if not doc['materials'][p['material']]['name'].startswith(KIT)]
            if keep: mesh['primitives'] = keep
            else: del node['mesh']
    for node in doc['nodes']:
        if 'children' in node: node['children'] = [c for c in node['children'] if c not in gone]
    for scene in doc['scenes']: scene['nodes'] = [i for i in scene['nodes'] if i not in gone]


def index(doc, name):
    at = [i for i in reached(doc) if doc['nodes'][i].get('name') == name]
    if len(at) != 1: raise ValueError(f'{name}: {len(at)} nodes')
    return at[0]


def hang(doc, parent, node):
    doc['nodes'].append(node)
    if parent is None: doc['scenes'][0]['nodes'].append(len(doc['nodes']) - 1)
    else: doc['nodes'][parent].setdefault('children', []).append(len(doc['nodes']) - 1)
    return len(doc['nodes']) - 1


def frame(asset_id, meta):
    """Metres per file unit, and where the module's origin (the NAV display) stands in file units."""
    flight = meta['flight_visual']
    k = float(flight['display_extent_m']) / float(flight['measured_extent_m'])
    return k, np.array(meta['cockpit']['eye'], float) + (np.array(PLACE[asset_id]['shift'], float) - EYE) / k


def cockpit_columns(asset_id, k, origin, skin):
    """The module's metres in this aircraft: consoles brought out to its side walls, feet down to its floor."""
    groups, images, record = module.load()
    spec = PLACE[asset_id]
    foot = (spec['liner']['floor'] - origin[1]) * k
    parts = [groups[g] for g in ('core', 'pedal_mount', 'pedestal', 'deck')]
    cols = module.join(parts)
    lining = spec['liner']['inset']
    for kind, c in cols.items():
        p = c['POSITION'].astype(float)
        side = np.abs(p[:, 2]) > L.CONSOLE_FIXED
        side &= (p[:, 0] < L.CONSOLE_X[1] + .02) & (p[:, 1] < L.CONSOLE_TOP + .03)
        if side.any():
            x, y = p[side, 0] / k + origin[0], np.maximum(p[side, 1], L.CONSOLE_TOP - .02) / k + origin[1]
            wall = np.asarray(skin.skin_z(x, y)) * k - lining + .004 - np.sign(p[side, 2]) * origin[2] * k
            limit = spec.get('console', (9., 9.))
            wall = np.minimum(wall, np.where(p[side, 2] > 0, limit[1], limit[0]))
            low = np.asarray(skin.skin_z(x, np.maximum(p[side, 1], foot + .03) / k + origin[1])) * k - lining + .004 - np.sign(p[side, 2]) * origin[2] * k
            p[side, 2] = np.sign(p[side, 2]) * np.minimum(np.abs(p[side, 2]) + wall - L.CONSOLE_Z[1], low)
        # the consoles run on under the panel to the firewall, closing the well beside the pedals
        nose = (np.abs(p[:, 2]) > .340) & (p[:, 1] < L.CONSOLE_TOP + .002) & (p[:, 0] > L.CONSOLE_X[1] - .010) & (p[:, 0] < L.CONSOLE_X[1] + .010)
        p[nose, 0] += FIREWALL - L.CONSOLE_X[1]
        feet = p[:, 1] < L.CONSOLE_FOOT + .005
        p[feet, 1] = np.where(p[feet, 1] < -.735, foot, np.where(np.abs(p[feet, 1] - L.CONSOLE_FOOT) < .004, foot, p[feet, 1]))
        gap = spec['liner'].get('skin_gap')
        if gap and side.any():                           # where they stand now the skin may be nearer than where they were widened
            x, y = p[side, 0] / k + origin[0], p[side, 1] / k + origin[1]
            p[side, 2] = np.sign(p[side, 2]) * np.minimum(np.abs(p[side, 2]), np.asarray(skin.skin_z(x, y)) * k - gap - np.sign(p[side, 2]) * origin[2] * k)
        c['POSITION'] = p.astype(np.float32)
        if kind == 'soft':                               # one grain on what was stretched
            grown = (np.abs(p[:, 2]) > .340) & (p[:, 1] < L.CONSOLE_TOP + .002) & (np.round(c['TEXCOORD_1'][:, 0]) == -26)
            n = np.abs(c['NORMAL'])
            flat = np.where((n.argmax(1) == 0)[:, None], p[:, [2, 1]], np.where((n.argmax(1) == 1)[:, None], p[:, [0, 2]], p[:, [0, 1]]))
            c['TEXCOORD_0'][grown] = (flat[grown] / GRAIN).astype(np.float32)
    return cols, images, record


def records(asset_id, meta, k, origin):
    """cockpit.screens, .controls and .cockpit_module of the module where it now stands."""
    r = lambda v: [round(float(x), 6) for x in v]
    at = lambda a, b, d: r(origin + np.array(L.face(a, b, d)) / k)
    glass = L.BEZEL - L.GLASS_DROP
    show = dict(right=[0.0, 0.0, 1.0], up=r(L.UP), overlay_offset=round(.0003 / k, 6))
    screens = [{'id': n, 'center': at(0, b, glass), 'width': round(L.SCREEN[0] / k, 6), 'height': round(L.SCREEN[1] / k, 6), **show}
               for n, b in L.SCREEN_B.items()]
    half = lambda s: dict(width=round(2 * s['half'][0] / k, 6), height=round(2 * s['half'][1] / k, 6), **show)
    controls = {n: {'anchor': r(origin + np.array(a) / k), 'right': [0, 0, 1], 'up': [0, 1, 0]} for n, a in (('stick', L.STICK), ('throttle', L.THROTTLE))}
    old = meta['cockpit']['cockpit_module']
    scale = L.M / k
    keep = {key: old['transplant'][key] for key in ('old_dash_box', 'kit_screens') if key in old['transplant']}
    pinned = json.loads((module.HOME / 'module.json').read_text(encoding='utf-8'))
    info = {
        'version': L.VERSION, 'tool': TOOL, 'scale_m_per_unit': round(k, 6), 'metres_per_unit': round(k, 6), 'panel_origin': r(origin),
        'lower_display': {'id': 'console', 'center': at(L.MISSION['a'], L.MISSION['b'], glass), **half(L.MISSION)},
        'standby_display': {'id': 'standby', 'center': at(L.STANDBY['a'], L.STANDBY['b'], glass), **half(L.STANDBY)},
        'note': ('Single-pilot eVTOL cockpit, one module at its true size in every aircraft: displays lean back 12 degrees, 0.8 m from '
                 'the design eye; right side-stick and left thrust lever at the armrest ends; pedals ahead of the seat. Illustrative '
                 'layout, not a certified cockpit.'),
        'transplant': {'version': VERSION, 'tool': TOOL, 'scale': [round(scale, 6)] * 3,
                       'translation': r(origin - np.array([2.300, 1.087, 0.0]) * scale), 'from_eye': meta['cockpit']['eye'], **keep},
        'module_sha256': pinned['sha256']}
    return screens, controls, info


def posed(asset_id, figure, seat_m, reach_m, grips, hip_m):
    """The pilot's figure with its hands closed on `grips`. Posing needs open3d (the workspace's python_venv), so each
    figure is kept beside the module and only posed again when what it was posed for changes."""
    key = json.dumps([figure, round(seat_m, 4), round(reach_m, 4), {n: np.round(g, 4).tolist() for n, g in sorted(grips.items())}, round(hip_m, 4)])
    path = module.HOME / f'pilot_{asset_id}.npz'
    if path.exists():
        with np.load(path) as kept:
            if str(kept['key']) == key: return {n: kept[n] for n in ('positions', 'normals', 'colours', 'uv', 'faces')} | {'texture': kept['texture'].tobytes()}
    import cabin_people as crew
    made = crew.seated(figure, seat_m, reach_m, grips=grips, hip_forward_m=hip_m)
    np.savez_compressed(path, key=np.array(key), positions=made['positions'].astype(np.float32), normals=made['normals'].astype(np.float32),
                        colours=made['colours'].astype(np.float32), uv=made['uv'].astype(np.float32), faces=made['faces'].astype(np.uint32),
                        texture=np.frombuffer(made['texture'], np.uint8))
    return posed(asset_id, figure, seat_m, reach_m, grips, hip_m)


def hold(doc, blob, asset_id, meta, k):
    """The pilot's figure posed again with both hands closed on the grips, its feet at the pedals."""
    import cabin_people as crew
    record = meta['flight_visual']['cabin_people']
    pilot = record.get('pilot')
    if not pilot: return None
    node = doc['nodes'][index(doc, pilot['node'])]
    seat = np.array(node['translation'], float)
    grips = {n: (np.array(c['anchor'], float) - seat) * k + GRIP[n] for n, c in meta['cockpit']['controls'].items()}
    shrink = float(record.get('figure_scale', 1.0)); hip = float(record.get('hip_forward_m', 0.0))
    figure = posed(asset_id, pilot['figure'], record['seat_m'] / shrink, PLACE[asset_id]['reach'] / shrink,
                   {n: g / shrink for n, g in grips.items()}, hip / shrink)
    child = doc['nodes'][node['children'][0]]
    name = doc['meshes'][child['mesh']]['name']
    child['mesh'] = crew._mesh(doc, blob, name, figure, 1.0 / k, hip, shrink)
    pilot['triangles'] = len(figure['faces'])
    # What the hands hold, for whoever looks at the pilot. The page draws the working pair to the one in the seat, from
    # whom this whole node is hidden.
    parts = module.parts(module.HOME / 'parts.glb')
    hard = next(i for i, m in enumerate(doc['materials']) if m.get('name') == module.MATERIAL['hard'])
    placed = []
    for name in module.INCEPTORS:
        c = dict(parts[name]['hard'])
        c['POSITION'] = (c['POSITION'] + np.array(grips[name.split('_')[0]] - GRIP[name.split('_')[0]], np.float32)) * np.float32(1 / k)
        placed.append({'hard': c})
    doc['meshes'].append({'name': 'Cabin_occupant_pilot_controls', 'primitives': module.add(doc, blob, module.join(placed), {'hard': hard}, tags=False)})
    doc['nodes'].append({'name': 'Cabin_occupant_pilot_controls', 'mesh': len(doc['meshes']) - 1})
    node['children'] = [node['children'][0], len(doc['nodes']) - 1]
    return {n: np.round(g, 4).tolist() for n, g in grips.items()}


def fit(doc, blob, asset_id, meta):
    """Change the document in place and `meta['cockpit']` with it. Returns (blob, what was done)."""
    spec = PLACE[asset_id]
    k, origin = frame(asset_id, meta)
    skin = getattr(cabin_liner, spec['skin'])(*((doc, blob) if spec['skin'] == 'airtaxi' else ()))
    clear(doc)
    blob = compact(doc, blob)
    cabin = index(doc, 'AeroDT_Cabin')
    screens, controls, info = records(asset_id, meta, k, origin)
    meta['cockpit'].update(screens=screens, controls=controls, cockpit_module=info)
    # the module
    cols, images, _ = cockpit_columns(asset_id, k, origin, skin)
    mats = module.add_materials(doc, blob, images)
    doc['meshes'].append({'name': STATIC, 'primitives': module.add(doc, blob, cols, mats, tags=False)})
    static = hang(doc, None, {'name': STATIC, 'mesh': len(doc['meshes']) - 1})
    doc['scenes'][0]['nodes'].pop()
    hang(doc, None, {'name': TRANSPLANT, 'translation': [float(v) for v in origin], 'scale': [1 / k] * 3, 'children': [static],
                     'extras': {'aerodt_cockpit': L.VERSION, 'tool': TOOL}})
    # the lining
    pieces = cabin_liner.fit(skin, {**spec['liner'], 'origin': origin}, k)
    grain = doc['materials'][mats['soft']]['normalTexture']['index']
    doc['materials'] += [{'name': 'Cabin_liner', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': .86},
                          'normalTexture': {'index': grain, 'scale': .16}},
                         {'name': 'Cabin_light', 'pbrMetallicRoughness': {'baseColorFactor': [.9, .88, .82, 1], 'metallicFactor': 0.0, 'roughnessFactor': .6},
                          'emissiveFactor': [.80, .77, .70]}]
    liner = len(doc['materials']) - 2
    doc['materials'].append({'name': 'Cabin_carpet', 'pbrMetallicRoughness': {'baseColorFactor': [*cabin_liner.linear(cabin_liner.TONE['carpet']).round(4).tolist(), 1],
                                                                             'metallicFactor': 0.0, 'roughnessFactor': .96}})
    world = world_matrices(doc)
    done = {}
    ground = index(doc, 'Cabin_floor')                       # the kit's floor stopped short of both ends of the cabin
    c = cabin_liner.columns(pieces['floor']['liner'], k, matrix=world[ground])
    doc['meshes'].append({'name': 'Cabin_floor', 'primitives': [{
        'attributes': {n: module.put(doc, blob, c[n], 34962, False, n == 'POSITION') for n in ('POSITION', 'NORMAL', 'TEXCOORD_0')},
        'indices': module.put(doc, blob, c['faces'].reshape(-1).astype(np.uint16), 34963), 'material': len(doc['materials']) - 1, 'mode': 4}]})
    doc['nodes'][ground]['mesh'] = len(doc['meshes']) - 1; done['floor'] = len(c['faces'])
    for key, parent in (('cabin', cabin), ('right', index(doc, 'Ground_door_left')), ('left', index(doc, 'Ground_door_right'))):
        prims = []
        for kind, part in pieces[key].items():
            c = cabin_liner.columns(part, k, matrix=world[parent])
            at = {n: module.put(doc, blob, c[n], 34962, n == 'COLOR_0', n == 'POSITION') for n in ('POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'COLOR_0')}
            f = c['faces'].reshape(-1)
            prims.append({'attributes': at, 'indices': module.put(doc, blob, f.astype(np.uint16 if len(c['POSITION']) < 65536 else np.uint32), 34963),
                          'material': liner + (kind == 'light'), 'mode': 4})
            done[f'{key}_{kind}'] = len(c['faces'])
        if prims:
            doc['meshes'].append({'name': 'Cabin_liner_' + key, 'primitives': prims})
            hang(doc, parent, {'name': 'Cabin_liner_' + key, 'mesh': len(doc['meshes']) - 1})
    seats = ['Cabin_pilot', *meta['cockpit']['seat_nodes']]
    unit = float(meta['flight_visual']['realistic_cabin']['seat_top_units']) / .62            # the size its seat mesh was made at
    done['seat'] = cabin_seats.install(doc, blob, seats, unit, grain)
    from bake_cockpit_footwell import bake
    bake(doc, blob, asset_id, meta['cockpit'])
    grips = hold(doc, blob, asset_id, meta, k)
    blob = compact(doc, blob)
    return blob, {'version': VERSION, 'tool': TOOL, 'liner_triangles': done, 'pilot_grips_m': grips,
                  'nav_from_eye_m': np.round((origin - np.array(meta['cockpit']['eye'])) * k, 4).tolist()}


def rig_of(asset_id, meta):
    flight = meta['flight_visual']
    return flight.get('airframe', {}).get('source', flight['path'])


def write_meta(path, meta, like):
    text = json.dumps(meta, ensure_ascii=b'\\u' in like, indent=2) + '\n'
    path.write_bytes(text.encode('utf-8').replace(b'\n', b'\r\n' if b'\r\n' in like else b'\n'))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('assets', nargs='*', default=list(PLACE)); ap.add_argument('--model', type=Path); ap.add_argument('--output', type=Path)
    ap.add_argument('--record', type=Path, help='with --output: where the asset record as it would be goes')
    args = ap.parse_args()
    for asset_id in args.assets:
        folder = LIB / asset_id
        raw = (folder / 'asset.json').read_bytes(); meta = json.loads(raw)
        rig = folder / rig_of(asset_id, meta)
        doc, blob = read_glb(args.model or rig)
        blob, done = fit(doc, bytearray(blob), asset_id, meta)
        out = args.output or rig
        write_glb(out, doc, blob)
        data = out.read_bytes()
        if not args.output:                            # the exterior's own publish may have written the record meanwhile
            raw = (folder / 'asset.json').read_bytes(); fresh = json.loads(raw)
            fresh['cockpit'].update({key: meta['cockpit'][key] for key in ('screens', 'controls', 'cockpit_module')})
            meta = fresh
        flight = meta['flight_visual']
        flight['cabin_fit'] = {**done, 'rig': rig.name, 'rig_sha256': sha(data), 'rig_bytes': len(data)}
        if rig.name == flight['path']: flight.update(sha256=sha(data), bytes=len(data))
        written = flight.get('cabin_refit', {}).get('written', {})
        if written.get('path') == rig.name: written.update(sha256=sha(data), bytes=len(data))
        if not args.output: write_meta(folder / 'asset.json', meta, raw)
        elif args.record: write_meta(args.record, meta, raw)
        print(asset_id, len(data), sha(data)[:12], json.dumps(done))


if __name__ == '__main__':
    main()
