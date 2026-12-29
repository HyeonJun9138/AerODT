// The parts on the outside of a vertiport that are modelled rather than computed: doors, canopies, mullions, planting,
// the tower's cab, lighting heads. blender/terminal_kit_parts.py makes them, tools/visual_assets/build_terminal_kit.py
// writes them as vertiport_kit_data.js, and this copies one into the colour groups a building's mesh is made of, so a
// part is drawn in the building's own colours and costs no draw command.
//
// The length of a corner's normal says how much of the sky reaches it: 1 in the open, less in a corner. The building's
// shader (vertiport_materials.js) reads it; everything computed in the page has normals of length 1.

import {KIT} from './vertiport_kit_data.js';

// Parts worth drawing only from close by are kept in a group of their own, `<what it is made of>:near`, which the map
// builds and shows as a tier of its own (vertiport_base.js).
export const NEAR = ':near';
export const madeOf = name => name.split(':')[0];

// The parts there are: the building's own, and those another module offers (vertiport_forecourt.js).
const parts = {...KIT};
export const offer = more => {Object.assign(parts, more);};

const read = new Map();
function pieces(name) {
  if (!read.has(name)) {
    const kept = parts[name];
    if (!kept) throw Error(`No vertiport part ${name}`);
    read.set(name, kept.map(([group, corners, count, text]) => {
      const raw = atob(text), bytes = new Uint8Array(raw.length);
      for (let k = 0; k < raw.length; k++) bytes[k] = raw.charCodeAt(k);
      const faces = corners * 9 + corners * 9 % 2;
      return {group, corners, place: new Int16Array(bytes.buffer, 0, corners * 3), normal: new Int8Array(bytes.buffer, corners * 6, corners * 3),
        faces: new Uint16Array(bytes.buffer, faces, count)};
    }));
  }
  return read.get(name);
}

export const kitTriangles = name => pieces(name).reduce((sum, piece) => sum + piece.faces.length / 3, 0);

/** Lengthen a part between two marks and leave its ends as they are: `span` more metres between `from` and `to`. */
export const stretch = (from, to, more) => value => (value <= from ? value : value >= to ? value + more : value + more * (value - from) / (to - from));

/** Copy a part into a mesh.
 *
 * `into(group)` answers the group's {positions, normals, indices}. `at` is where the part's origin stands [east, north,
 * up], `out` the way its front faces on the ground. `scale` is [across, up, out]; `up` and `across` reshape one axis
 * first (see `stretch`); `rename` gives a group another name, or null to leave it out.
 */
export function place(into, name, {at, out, scale = [1, 1, 1], up = null, across = null, rename = null}) {
  const [fx, fy] = out, [sx, sy, sz] = scale;
  for (const {group, corners, place: p, normal: n, faces} of pieces(name)) {
    const called = rename ? rename(group) : group;
    if (!called) continue;
    const mesh = into(called), first = mesh.positions.length / 3;
    for (let k = 0; k < corners * 3; k += 3) {
      const x = (across ? across(p[k] / 1000) : p[k] / 1000) * sx, y = (up ? up(p[k + 1] / 1000) : p[k + 1] / 1000) * sy, z = p[k + 2] / 1000 * sz;
      mesh.positions.push(at[0] - x * fy + z * fx, at[1] + x * fx + z * fy, at[2] + y);
      mesh.normals.push((-n[k] * fy + n[k + 2] * fx) / 127, (n[k] * fx + n[k + 2] * fy) / 127, n[k + 1] / 127);
    }
    for (const corner of faces) mesh.indices.push(first + corner);
  }
}
