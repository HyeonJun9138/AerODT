"""Put the shared cockpit module (cockpit_module.py) into the KP-2A and its skid variant.

    python fit_kp2a_cockpit.py --source <fleet folder> --output <other folder>

Stages kp2a and kp2a_skid from their published flight models: the panel, consoles, pedals and overhead panel of
2026-11-21 (node Cockpit_KP2A_static, 21 draws, 28 pictures) give way to the module's three draws at the same NAV
display, at true size, with the console walls brought to this airframe's skin. Then run build_kp2_finish.py on the
staged folder: it sees the module and leaves out the trim that was drawn round the old panel. Seat, eye, pilot and the
two control anchors stay as they are, so nobody aboard moves. Running it on its own output changes nothing.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

import cockpit_layout as L
import cockpit_module as module
from split_rotor_nodes import read_glb, write_glb

TOOL = 'tools/visual_assets/fit_kp2a_cockpit.py'
ORIGIN = np.array([2.300, 1.087, 0.0])               # the NAV display, file units
DESIGN_EYE = [1.87597, 1.35316, 0.0]                 # as recorded since 2026-12-14; the pilot's own eye is cockpit.eye
LAYOUT_EYE = [1.80, 1.14, 0.0]
ANCHORS = {'stick': [1.905, .813, .305], 'throttle': [1.905, .815, -.305]}     # as posed in the pilot's figure
NODE, ROOT = 'Cockpit_KP2A_static', 'Cockpit_KP2A'
CLEAR = .016                                         # console wall to skin, file units


def fitted(doc):
    """Whether this model carries the shared module."""
    return any(m.get('name') == module.MATERIAL['hard'] and 'aerodt_cockpit' in m.get('extras', {}) for m in doc['materials'])


def record():
    """(screens, controls, cockpit_module) as asset.json has them."""
    r = lambda v: [round(float(x), 6) for x in v]
    k = L.M
    glass = L.BEZEL - L.GLASS_DROP
    at = lambda a, b: r(ORIGIN + np.array(L.face(a, b, glass)) / k)
    show = dict(right=[0.0, 0.0, 1.0], up=r(L.UP), overlay_offset=.00022)
    screens = [{'id': n, 'center': at(0, b), 'width': round(L.SCREEN[0] / k, 6), 'height': round(L.SCREEN[1] / k, 6), **show} for n, b in L.SCREEN_B.items()]
    half = lambda s: dict(width=round(2 * s['half'][0] / k, 6), height=round(2 * s['half'][1] / k, 6), **show)
    controls = {n: {'anchor': list(a), 'right': [0, 0, 1], 'up': [0, 1, 0]} for n, a in ANCHORS.items()}
    pinned = json.loads((module.HOME / 'module.json').read_text(encoding='utf-8'))
    info = {'version': L.VERSION, 'tool': TOOL, 'design_eye': list(DESIGN_EYE), 'layout_eye': list(LAYOUT_EYE), 'scale_m_per_unit': round(k, 6),
            'metres_per_unit': round(k, 6), 'panel_origin': r(ORIGIN), 'overhead_shift': [.13, .105, 0.0],
            'lower_display': {'id': 'console', 'center': at(L.MISSION['a'], L.MISSION['b']), **half(L.MISSION)},
            'standby_display': {'id': 'standby', 'center': at(L.STANDBY['a'], L.STANDBY['b']), **half(L.STANDBY)},
            'module_sha256': pinned['sha256'],
            'note': ('Single-pilot eVTOL cockpit, one module at its true size in every aircraft: displays lean back 12 degrees; master warning '
                     'and caution beside the primary display; right side-stick and left thrust lever at the armrest ends; pedals ahead of the '
                     'seat; overhead power, propulsion, lights, environment and parachute. Illustrative layout fitted to this airframe, not a '
                     'certified cockpit.')}
    return screens, controls, info


def columns(half):
    """The module in file units, its console walls `half(x, y)` from the middle."""
    groups, images, _ = module.load()
    cols = module.join([groups['core'], groups['overhead']])
    for kind, c in cols.items():
        p = c['POSITION'].astype(float)
        side = (np.abs(p[:, 2]) > L.CONSOLE_FIXED) & (p[:, 0] < L.CONSOLE_X[1] + .02) & (p[:, 1] < L.CONSOLE_TOP + .03)
        for i in np.flatnonzero(side):
            x, y, z = p[i]
            top = half(x / L.M + ORIGIN[0], max(y, L.CONSOLE_TOP - .02) / L.M + ORIGIN[1]) - CLEAR
            here = half(x / L.M + ORIGIN[0], y / L.M + ORIGIN[1]) - CLEAR
            p[i, 2] = np.sign(z) * max(min(abs(z) + top * L.M - L.CONSOLE_Z[1], here * L.M), L.CONSOLE_Z[0] + .004)
        # The skin closes in toward the belly: where a console's foot has no room it stops higher, behind the heel deck.
        foot = (np.abs(p[:, 2]) > L.CONSOLE_Z[0] - .010) & (p[:, 0] < L.CONSOLE_X[1] + .02) & (p[:, 1] < -.55)
        for i in np.flatnonzero(foot):
            x, y, z = p[i] / L.M + ORIGIN
            while half(x, y) - .5 * CLEAR < abs(z) and y < .68: y += .005
            p[i, 1] = (y - ORIGIN[1]) * L.M
        c['POSITION'] = (p / L.M + ORIGIN).astype(np.float32)
    return cols, images


def install(doc, blob):
    """Swap the old cockpit for the module. Returns the new buffer, compacted; the same one when it is already there."""
    from build_kp2a_cockpit import REFINED, Envelope
    from fit_cockpit_module import compact, index
    if fitted(doc): return blob
    envelope = Envelope(*read_glb(REFINED))
    known = {}
    def half(x, y):
        key = (round(x, 3), round(y, 3))
        if key not in known: known[key] = envelope.half(*key)
        return known[key] if np.isfinite(known[key]) else .30
    cols, images = columns(half)
    mats = module.add_materials(doc, blob, images)
    static, root = doc['nodes'][index(doc, NODE)], doc['nodes'][index(doc, ROOT)]
    if any(key in n for n in (static, root) for key in ('matrix', 'translation', 'rotation', 'scale')): raise ValueError('the cockpit is expected in file coordinates')
    doc['meshes'].append({'name': NODE, 'primitives': module.add(doc, blob, cols, mats)})
    static['mesh'] = len(doc['meshes']) - 1
    root['extras'] = {**root.get('extras', {}), 'aerodt_cockpit': L.VERSION}
    footwell(doc, blob)
    return compact(doc, blob)


def footwell(doc, blob):
    """The trim under the panel drawn again round the module, on the node it had."""
    from bake_cockpit_footwell import NAME, bake
    from fit_cockpit_module import index
    screens, controls, info = record()
    at, cabin = index(doc, NAME), doc['nodes'][index(doc, 'AeroDT_Cabin')]
    old = doc['nodes'][at]
    old['name'] = NAME + '_before'; cabin['children'].remove(at)
    bake(doc, blob, 'kp2a', {'eye': DESIGN_EYE, 'screens': screens, 'controls': controls, 'cockpit_module': info})
    new = doc['nodes'].pop(); cabin['children'].pop(); cabin['children'].append(at)
    old.update(new)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--source', type=Path, required=True); ap.add_argument('--output', type=Path, required=True)
    a = ap.parse_args()
    if a.source.resolve() == a.output.resolve(): raise SystemExit('the output must be another folder')
    for name in ('kp2a', 'kp2a_skid'):
        raw = (a.source / name / 'asset.json').read_bytes(); meta = json.loads(raw); flight = meta['flight_visual']
        data = (a.source / name / flight['path']).read_bytes()
        if hashlib.sha256(data).hexdigest() != flight['sha256']: raise SystemExit(f'{name}: the model is not the one its record names')
        doc, blob = read_glb(a.source / name / flight['path'])
        blob = install(doc, bytearray(blob))
        folder = a.output / name; folder.mkdir(parents=True, exist_ok=True)
        write_glb(folder / flight['path'], doc, blob)
        new = (folder / flight['path']).read_bytes()
        old = meta['cockpit']['cockpit_module']
        screens, controls, info = record()
        if 'kit_screens' in old: info['kit_screens'] = old['kit_screens']
        meta['cockpit'].update(screens=screens, controls=controls, cockpit_module=info)
        flight.update(sha256=hashlib.sha256(new).hexdigest(), bytes=len(new))
        text = json.dumps(meta, ensure_ascii=b'\\u' in raw, indent=2) + '\n'
        (folder / 'asset.json').write_bytes(text.encode('utf-8').replace(b'\n', b'\r\n' if b'\r\n' in raw else b'\n'))
        print(name, len(data), '->', len(new), flight['sha256'][:12])


if __name__ == '__main__':
    main()
