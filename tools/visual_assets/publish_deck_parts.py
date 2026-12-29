"""Publish the deck's small equipment (tools/visual_assets/blender/facility_deck.py) as arrays the page repeats.

The pieces are drawn many times over in one primitive (visualization/web/vertiport_deck_kit.js), so the page needs their
triangles rather than a model file: they go into a module it loads with its code, and a deck never waits for its
barrier. Sixteen-bit positions, eight-bit normals and colours; the alpha marks glass and light as the building's own
materials do (vertiport_materials.js). The same text every time, and no Blender.

    python tools/visual_assets/publish_deck_parts.py
"""
import base64
import hashlib
import json
from pathlib import Path

import numpy as np

import facility_atlas as atlas
import publish_deck_facilities as facilities

ROOT = Path(__file__).resolve().parents[2]
SOURCE = facilities.SOURCE / 'deck_parts.glb'
OUT = ROOT / 'visualization/web/vertiport_deck_parts.js'
ALPHA = {'glass': 128, 'signal': 223, 'screen': 223}
# What only the far pieces use, beside the shared finishes: seen from across a deck.
FAR = {'far_glass': ('#5b7680', 'glass'), 'far_pv': ('#1f3044', 'cladding'), 'oak_far': ('#c49a6c', 'timber'), 'night': ('#17303d', 'cladding'),
       'oak': ('#c49a6c', 'timber')}


HEAD = """// Made by tools/visual_assets/publish_deck_parts.py from Blender models. Do not edit.
// The small equipment of a deck: where each piece lies in the data, how many vertices and indices it has, and its scale.
export const DECK_PART_INDEX = INDEX;
const DATA =
  """
READER = """
let bytes = null;
const pieces = new Map();
// One modelled piece: positions in metres (x right, y up, z back), normals, colours, triangles.
export function deckPart(name) {
  const known = pieces.get(name);
  if (known) return known;
  const entry = DECK_PART_INDEX[name];
  if (!entry) return null;
  if (!bytes) {
    const text = atob(DATA);
    bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  }
  const {at, vertices: n, indices: m, scale} = entry, buffer = bytes.buffer;
  const packed = new Int16Array(buffer.slice(at, at + n * 6));
  const part = {
    positions: Float32Array.from(packed, value => value * scale),
    indices: new Uint16Array(buffer.slice(at + n * 6, at + n * 6 + m * 2)),
    normals: Float32Array.from(new Int8Array(buffer.slice(at + n * 6 + m * 2, at + n * 9 + m * 2)), value => value / 127),
    colours: new Uint8Array(buffer.slice(at + n * 9 + m * 2, at + n * 13 + m * 2)),
  };
  pieces.set(name, part);
  return part;
}
"""


def encoded(linear):
    linear = np.clip(linear, 0, 1)
    return np.where(linear <= .0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - .055)


def parts():
    rows = {}
    for name, finish, p, n, _, shade in facilities.read_parts(SOURCE):
        tint, look = FAR[finish] if finish in FAR else atlas.finish_of(finish)[1:]
        rows.setdefault(name, []).append((p, n, np.tile(atlas.linear(tint), (len(p), 1)), np.full((len(p), 1), ALPHA.get(look, 255)), shade))
    for name, groups in rows.items():
        p, n, tint, alpha, shade = (np.concatenate(c) for c in zip(*groups))
        scale = float(np.abs(p).max()) / 32767
        pick, index, mean = facilities.weld([(p / scale, 1), (n, 100), (tint, 4096), (alpha, 1)], shade)
        # The page corrects gamma itself, as for every colour of a building: these are display values.
        colour = np.round(encoded(tint[pick] * mean[:, None]) * 255)
        yield name, scale, np.round(p[pick] / scale).astype('<i2'), np.round(n[pick] * 127).astype('i1'), \
            np.concatenate([colour, alpha[pick]], 1).astype('u1'), index.astype('<u2')


def text():
    head, blob = {}, bytearray()
    for name, scale, p, n, c, i in parts():
        head[name] = {'at': len(blob), 'vertices': len(p), 'indices': len(i), 'scale': float(f'{scale:.9g}')}
        for block in (p, i, n, c):
            blob += block.tobytes()
        blob += b'\0' * (-len(blob) % 4)
    data = base64.b64encode(bytes(blob)).decode()
    lines = [data[k:k + 160] for k in range(0, len(data), 160)]
    return HEAD.replace('= INDEX;', '= ' + json.dumps(head) + ';') + " +\n  ".join(f"'{line}'" for line in lines) + ';\n' + READER, head


if __name__ == '__main__':
    out, head = text()
    OUT.write_text(out, encoding='utf-8', newline='\n')
    facilities.record(deck_parts={'source': {'file': 'source/deck_parts.glb', 'sha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest()},
                                  'module': OUT.relative_to(ROOT).as_posix(), 'triangles': {k: v['indices'] // 3 for k, v in head.items()}})
    print(len(out), {k: v['indices'] // 3 for k, v in head.items()})
