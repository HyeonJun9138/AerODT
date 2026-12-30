// Takeoff and landing as bodies, in numbers only: over every pad an upright tube as far as the hover point, and out of its top
// one round tube for each climb or approach, up to where the corridor begins and a little way on inside it, where it thins out
// to nothing while the corridor comes out of nothing: no end of either shows. Answers longitude/latitude/height triples and
// the way each corner faces, like corridor_tubes.js.
//
// What stands over a pad is one body. All its tubes are as thick there as the upright one, which has a round top, so that they
// go into each other as the pieces of a bent pipe do: every tube begins where it comes out of the upright one and out of the
// tubes beside it, half way between two of them, and the upright one ends below those that leave it. Nothing lies inside.
//
// A drawing aid: how thick they are is never used for clearance, route planning or obstacle tests.
import {heightProfile, localVector, toDegrees} from './route_geometry.js';

export const PAD_TUBE_M = 7.5, CLIMB_TUBE_M = 11;   // how thick a tube is over the pad and where its climb ends: from its middle
const AROUND = 12, UPRIGHT = 24, DOME = 3, MELT_ROWS = 4;   // corners around a climb and around the upright tube, rows of its round top and of the end of a climb
const HEIGHT_ERROR_M = .6;
const TAU = 2 * Math.PI;
const wrap = angle => ((angle % TAU) + TAU) % TAU;

// The tubes over one pad. `pad` is {longitude, latitude, base, height}, `ways` are {id, height (of the hover point it is flown
// from or to), top (the point where the climb ends), melt (metres it goes on level from there while it thins out)}. Answers
// {upright, ways: Map(id -> mesh)}, a mesh being {positions, normals, strength, indices} and for a way also `path`, the line
// down its middle.
export function terminalTubes(pad, ways) {
  const flown = ways.map(way => {
    const {east, north} = localVector(pad, way.top);
    return {...way, length: Math.hypot(east, north), angle: Math.atan2(north, east)};
  }).filter(({length}) => length > 2 * PAD_TUBE_M);
  return {upright: upright(pad, flown.filter(({height}) => height === pad.height)),
    ways: new Map(flown.map(way => [way.id, climb(pad, way, flown.filter(other => other !== way && other.height === way.height))]))};
}

function climb(pad, {length, angle, height, top, melt}, beside) {
  const ux = Math.cos(angle), uy = Math.sin(angle), rise = top.height - height, level = height !== pad.height;
  const rows = 2 * Math.ceil(Math.max(8, Math.sqrt(.75 * Math.abs(rise) / HEIGHT_ERROR_M)) / 2);   // even: a row half way along
  const mesh = {positions: [], normals: [], strength: [], indices: [], path: []};
  // The angles to the tubes beside it, in half: a neighbour takes over half way.
  const halves = beside.map(other => (wrap(other.angle - angle + Math.PI) - Math.PI) / 2).filter(half => Math.abs(half) > 1e-6);
  const starts = Array.from({length: AROUND}, (_, k) => {
    const y = PAD_TUBE_M * Math.sin(TAU * k / AROUND), z = PAD_TUBE_M * Math.cos(TAU * k / AROUND);
    // One that leaves the upright tube below its top begins at its side.
    return Math.min(length, Math.max(0, level ? Math.abs(z) : -z, ...halves.map(half => (y * half > 0 ? y / Math.tan(half) : 0))));
  });
  for (let row = 0; row <= rows + (melt > 0 ? MELT_ROWS : 0); row++) {
    const along = row > rows ? length + melt * (row - rows) / MELT_ROWS : length * row / rows;
    for (let k = 0; k < AROUND; k++) {
      const x = Math.max(starts[k], along), u = Math.min(1, x / length), slope = rise * 6 * u * (1 - u) / length, tilt = Math.hypot(1, slope);
      const thick = PAD_TUBE_M + (CLIMB_TUBE_M - PAD_TUBE_M) * u, side = Math.sin(TAU * k / AROUND), up = Math.cos(TAU * k / AROUND);
      const on = x - thick * up * slope / tilt, beyond = thick * side;
      mesh.positions.push(toDegrees(pad, ux * on - uy * beyond, uy * on + ux * beyond, height + rise * heightProfile(u) + thick * up / tilt));
      const ahead = -up * slope / tilt;
      mesh.normals.push([ux * ahead - uy * side, uy * ahead + ux * side, up / tilt]);
      mesh.strength.push(x > length ? 1 - heightProfile((x - length) / melt) : 1);
      if (row) {
        const next = (k + 1) % AROUND, now = row * AROUND, then = now - AROUND;
        mesh.indices.push(then + k, now + k, then + next, then + next, now + k, now + next);
      }
    }
    if (row <= rows) mesh.path.push(row ? toDegrees(pad, ux * along, uy * along, height + rise * heightProfile(row / rows)) : [pad.longitude, pad.latitude, height]);
  }
  return mesh;
}

function upright(pad, ways) {
  const mesh = {positions: [], normals: [], strength: [], indices: []}, tall = pad.height - pad.base;
  if (!(tall > 0)) return mesh;
  // Corners where the tubes that leave it begin and end, besides those spread evenly.
  const angles = [...new Set([...Array.from({length: UPRIGHT}, (_, k) => TAU * k / UPRIGHT), ...ways.flatMap(({angle}) => [0, TAU / 4, -TAU / 4].map(turn => wrap(angle + turn)))]
    .map(angle => Number(angle.toFixed(6))))].sort((a, b) => a - b);
  const put = (out, angle, z, up) => {
    const x = Math.cos(angle), y = Math.sin(angle), level = Math.sqrt(1 - up * up);
    mesh.positions.push(toDegrees(pad, out * x, out * y, z)); mesh.normals.push([level * x, level * y, up]); mesh.strength.push(1);
    return mesh.positions.length - 1;
  };
  const columns = angles.map(angle => {
    const toward = Math.max(0, ...ways.map(way => Math.cos(angle - way.angle))), free = toward < 1e-5;
    const column = [put(PAD_TUBE_M, angle, pad.base, 0), put(PAD_TUBE_M, angle, Math.max(pad.base, pad.height - PAD_TUBE_M * toward), 0)];
    if (free) for (let k = 1; k <= DOME; k++) {
      const up = Math.PI / 2 * k / DOME;
      column.push(put(PAD_TUBE_M * Math.cos(up), angle, pad.height + PAD_TUBE_M * Math.sin(up), Math.sin(up)));
    }
    return column;
  });
  columns.forEach((column, k) => {
    const next = columns[(k + 1) % columns.length], rows = Math.min(column.length, next.length);
    for (let j = 1; j < rows; j++) mesh.indices.push(column[j - 1], next[j - 1], column[j], column[j], next[j - 1], next[j]);
  });
  return mesh;
}
