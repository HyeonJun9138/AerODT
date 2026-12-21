"""The `propulsion_effects` record of an aircraft asset: where its jet nozzles end and the circles its
propellers sweep, measured from the model's own nodes.

The map draws a flame at each nozzle and a faint disc where a propeller turns
(digital_twin/visualization/web/propulsion_effects.js). It must not guess where those are, and a
number typed in the map's code would drift from the model, so the build tool measures them from the
GLB it has just written and records them in asset.json beside `moving_parts`:

    flames: [{node, exit, direction, radius_m, kind}]   exit = centre of the nozzle's aft end (model metres),
                                                         direction = which way the gas leaves (aft: -X),
                                                         radius_m = 90% of the nozzle's outer radius (its exit lip)
    discs:  [{node, center, axis, radius_m}]            centre of the blades, their shaft, the reach of a blade

Axes are the model's (+X nose, +Y up, +Z starboard). A node that is turned or scaled is refused, since
its mesh bounds would then not be the model's. Display only; nothing here is an engine or propeller model.

    python project_support/tools/visual_assets/propulsion_record.py apply     # write the record into asset.json
    python project_support/tools/visual_assets/propulsion_record.py check     # fail if an asset.json differs
"""
from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = ROOT / 'digital_twin/model_library/visual_assets/aircraft/military'
AFT = [-1.0, 0.0, 0.0]
NOTE = ('Measured by project_support/tools/visual_assets/propulsion_record.py from the nozzle and propeller '
        'nodes of model.glb, in model metres. The map draws a flame at each `flames` exit (along `direction`, '
        'as wide as `radius_m`) and a faint disc over each `discs` entry while the run plays '
        '(propulsion_effects.js). Display only: it says where, not how much.')

# Which assets carry which effects. A flame needs nodes named nozzle*, a disc the named propeller nodes.
ASSETS = {
    'kf21_like': {'flames': 'afterburner'},
    'swarm_drone': {'discs': ('propeller',)},
    'ew_uav_like': {'discs': ('ram_air_turbine_starboard', 'ram_air_turbine_port')},
}


def document(raw: bytes) -> dict:
    length = struct.unpack_from('<I', raw, 12)[0]
    return json.loads(raw[20:20 + length])


def bounds(gltf: dict, node: dict):
    """The node's mesh box in model space; refuses a node that is turned or scaled."""
    if node.get('rotation') not in (None, [0, 0, 0, 1]) or node.get('scale') not in (None, [1, 1, 1]):
        raise ValueError(f"node {node.get('name')} is turned or scaled: its bounds are not the model's")
    if 'mesh' not in node:
        raise ValueError(f"node {node.get('name')} has no mesh")
    lo, hi = [1e30] * 3, [-1e30] * 3
    for primitive in gltf['meshes'][node['mesh']]['primitives']:
        accessor = gltf['accessors'][primitive['attributes']['POSITION']]
        lo = [min(a, b) for a, b in zip(lo, accessor['min'])]
        hi = [max(a, b) for a, b in zip(hi, accessor['max'])]
    move = node.get('translation', [0, 0, 0])
    return [a + m for a, m in zip(lo, move)], [a + m for a, m in zip(hi, move)]


def r3(value: float) -> float:
    return round(float(value), 3)


def flames(gltf: dict, kind: str) -> list:
    found = []
    for node in gltf['nodes']:
        if not str(node.get('name', '')).startswith('nozzle'):
            continue
        lo, hi = bounds(gltf, node)
        # The gas leaves aft (-X), so the exit is the node's aft end; its lip is the outer radius less a tenth.
        radius = 0.9 * 0.5 * min(hi[1] - lo[1], hi[2] - lo[2])
        found.append({'node': node['name'], 'exit': [r3(lo[0]), r3((lo[1] + hi[1]) / 2), r3((lo[2] + hi[2]) / 2)],
                      'direction': AFT, 'radius_m': r3(radius), 'kind': kind})
    return sorted(found, key=lambda f: f['node'])


def discs(gltf: dict, names) -> list:
    by_name = {node.get('name'): node for node in gltf['nodes']}
    found = []
    for name in names:
        node = by_name[name]
        lo, hi = bounds(gltf, node)
        moving = node.get('extras', {}).get('aerodt_moving_part', {})
        found.append({'node': name, 'center': [r3((a + b) / 2) for a, b in zip(lo, hi)],
                      'axis': [float(v) for v in moving.get('axis', AFT)],
                      'radius_m': r3(max(hi[1] - lo[1], hi[2] - lo[2]) / 2)})
    return found


def propulsion_effects(raw: bytes, *, flames_kind: str | None = None, discs_of=()) -> dict | None:
    """The asset's record for the GLB `raw`, or None when it has nothing to draw."""
    gltf = document(raw)
    record = {'note': NOTE}
    if flames_kind:
        record['flames'] = flames(gltf, flames_kind)
    if discs_of:
        record['discs'] = discs(gltf, discs_of)
    return record if record.get('flames') or record.get('discs') else None


def for_asset(asset_id: str, raw: bytes) -> dict | None:
    spec = ASSETS.get(asset_id, {})
    return propulsion_effects(raw, flames_kind=spec.get('flames'), discs_of=spec.get('discs', ()))


def main(argv) -> int:
    mode = argv[1] if len(argv) > 1 else 'check'
    bad = 0
    for asset_id in ASSETS:
        folder = LIBRARY / asset_id
        path = folder / 'asset.json'
        data = path.read_bytes()
        newline = '\r\n' if b'\r\n' in data else '\n'
        meta = json.loads(data.decode('utf-8'))
        want = for_asset(asset_id, (folder / 'model.glb').read_bytes())
        if meta.get('propulsion_effects') == want:
            print(f'{asset_id}: ok')
            continue
        if mode == 'apply':
            meta.pop('propulsion_effects', None)
            if want:
                meta['propulsion_effects'] = want
            text = json.dumps(meta, ensure_ascii=False, indent=2) + '\n'
            path.write_bytes(text.replace('\n', newline).encode('utf-8'))
            print(f'{asset_id}: written')
        else:
            bad += 1
            print(f'{asset_id}: asset.json differs from what the model measures (run apply)')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
