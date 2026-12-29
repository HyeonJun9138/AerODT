// The stand cable while an aircraft charges: a real cable, not a line drawn
// on the deck. It leaves the cabinet's cable track (mid-height, right round
// the cabinet body) on the side that looks at the stand, droops to the deck,
// runs along it and rises into the port on the aircraft's side, where a plug
// sits against the fuselage.
//
// Display only. The server says which cabinet feeds which aircraft and where
// the socket is (`charging_connection`), the vertiport layer says where that
// cabinet's body stands and how tall it is, and the aircraft's own package
// says where its port is. Nothing here decides any of it.
import {deckPart} from './vertiport_deck_parts.js';
import {LIGHT_ALPHA, structureFragment} from './vertiport_materials.js';
import {displayOnly} from './display_only.js';

const METRES_PER_DEGREE = 111319.49;
export const CABLE_RADIUS_M = .024;
export const CABLE_SIDES = 8;
// The connector: how long its body is, from the seat in the port to the end
// of its strain relief (tools/visual_assets/blender/facility_deck.py), and
// how far its nose goes into the port.
export const PLUG_LENGTH_M = .245, PLUG_SEAT_M = .01;
// Where a hand holds it: the middle of the handle's bar, behind and above the nose.
export const GRIP_BACK_M = .105, GRIP_UP_M = .098;
// The light over the station's panel while an aircraft is on its cable: green while it charges, white when it is full.
// Its place on the cabinet is the strip modelled there (charging_station.glb), in shares of the cabinet's size.
const STATE_LIGHT = {charging: [.16, .78, .42], complete: [.86, .90, .92]};
const STRIP = {out: .184, half: .303, low: .219, high: .232};
// A cabinet that does not say where its cable leaves it: the half side of a
// body inside its footprint, on the wall that looks at the port. The charging
// station says so (`outlet_m`: that far in front of its middle), and its
// cable comes a short way straight out before it turns.
export const CABINET_BODY_HALF = .19;
const OUTLET_LEAD_M = .35;
const RUBBER = [.03, .032, .035];
const PLUG = {plug_body: [.075, .08, .085], plug_grip: [.16, .18, .19], plug_metal: [.55, .57, .58]};
const KEY_DIGITS = 8;
const BESIDE_M = 60;
const BESIDE_HIP_M = .46;

// The cable's route as [longitude, latitude, altitude] points, with the port
// it ends in and the deck it lies on, or null while there is nothing to draw.
// `lift` is the terrain registration the aircraft is drawn with; `cabinet`
// (optional) is where the cabinet body stands: {longitude, latitude,
// altitude of its cable track, side, heading_deg, outlet_m}.
export function cableGeometry(entity, lift = 0, cabinet = null, handling = null, profile = null) {
  if (entity.source !== 'scenario' || handling?.extension === 0) return null;
  const row = handling?.row;
  const connected = entity.charging_connection;
  // Older crew recordings carry horizontal anchors only, including before the battery connects.
  const c = row?.connection ?? connected ?? (row?.cabinet && row?.port && {
    longitude_deg: row.cabinet[0], latitude_deg: row.cabinet[1], altitude_m: row.deck_m + 1.1,
    port_right_m: 0, port_height_m: 1.25,
  });
  if (!c || (entity.flight_phase !== 'parked' && !row?.port)) return null;
  const values = [entity.longitude_deg, entity.latitude_deg, entity.altitude_m, c.longitude_deg, c.latitude_deg, c.altitude_m, c.port_right_m, c.port_height_m, lift];
  if (!values.every(Number.isFinite)) return null;
  const eastScale = METRES_PER_DEGREE * Math.cos(entity.latitude_deg * Math.PI / 180);
  if (Math.abs(eastScale) < 1) return null;
  const dx = (c.longitude_deg - entity.longitude_deg) * eastScale, dy = (c.latitude_deg - entity.latitude_deg) * METRES_PER_DEGREE;
  if (Math.hypot(dx, dy) > 50 && !(row?.port && entity.flight_phase !== 'parked')) return null;
  const deck = handling?.deck ?? entity.altitude_m + lift;
  // The port is on the side of the aircraft the cabinet is on.
  const inlet = chargingInlet(entity,c,deck,profile,row);
  // The outlet: where the line from the cabinet's centre to the port leaves
  // the cabinet body, at the height of its cable track. Without the cabinet,
  // the server's socket on the footprint face.
  let lead = null;
  let outlet = [c.longitude_deg, c.latitude_deg, row ? deck + (c.altitude_m-row.deck_m) : c.altitude_m + lift];
  if (cabinet && [cabinet.longitude, cabinet.latitude, cabinet.altitude, cabinet.side].every(Number.isFinite) && cabinet.side > 0) {
    const turn = (Number(cabinet.heading_deg) || 0) * Math.PI / 180;
    if (cabinet.outlet_m > 0) {
      const ahead = metres => [cabinet.longitude + Math.sin(turn) * metres / eastScale, cabinet.latitude + Math.cos(turn) * metres / METRES_PER_DEGREE];
      outlet = [...ahead(cabinet.outlet_m), cabinet.altitude];
      lead = ahead(cabinet.outlet_m + OUTLET_LEAD_M);
    } else {
    const east = (inlet[0] - cabinet.longitude) * eastScale, north = (inlet[1] - cabinet.latitude) * METRES_PER_DEGREE;
    // Into the cabinet's own frame (a heading turns the body clockwise from north).
    const bx = east * Math.cos(turn) - north * Math.sin(turn), by = east * Math.sin(turn) + north * Math.cos(turn);
    const half = CABINET_BODY_HALF * cabinet.side, reach = Math.hypot(east, north);
    // On the wall toward the port; a port inside the body (nothing real, but
    // a layout can say so) still leaves the cable a short way to run.
    const t = Math.min(half / Math.max(Math.abs(bx), Math.abs(by), .01), Math.max(0, 1 - .3 / Math.max(reach, .01)));
    outlet = [cabinet.longitude + east * t / eastScale, cabinet.latitude + north * t / METRES_PER_DEGREE, cabinet.altitude];
    }
  }
  // The free end is the very same plug throughout pickup, insertion, removal and stowage.
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  let port = inlet;
  if (handling && handling.insert < 1) {
    if (!handling.hand) return null;
    // A rigged hand already reaches for the port. Seat the last few centimetres as the fingers release.
    const seat = handling.reaching ? Math.max(0,(handling.insert-.90)/.10) : handling.insert;
    port = mix(outlet, mix(handling.hand, inlet, seat), handling.extension);
  }
  const east = (port[0] - outlet[0]) * eastScale, north = (port[1] - outlet[1]) * METRES_PER_DEGREE;
  const horizontal = Math.hypot(east, north);
  const flat = (a, b) => [(b[0]-a[0])*eastScale, (b[1]-a[1])*METRES_PER_DEGREE];
  const track = [outlet];
  for (const p of [...(lead && horizontal > 1 ? [lead] : []), ...(handling?.laid ?? [])]) {
    const xy = handling?.extension < 1 ? mix(outlet.slice(0,2), p, handling.extension) : p;
    if (Math.hypot(...flat(track.at(-1), xy)) < .04 || Math.hypot(...flat(xy, port)) < .04) continue;
    track.push(xy);
  }
  if (!(horizontal > .05)) return null;
  // Which way the connector points: the way the cable comes while it is carried, square to the aircraft's side once
  // it is in the port.
  const turn = Number.isFinite(handling?.heading) ? handling.heading * Math.PI / 180 : null;
  const came = turn !== null && handling.insert < 1 ? [Math.sin(turn), Math.cos(turn)] : flat(track.at(-1), port), far = Math.hypot(...came);
  const seated = !handling || handling.insert >= 1 ? 1 : Math.max(0, handling.insert);
  const square = entity.flight_phase === 'parked' ? squareIn(entity, c) : null;
  let along = [came[0]/far, came[1]/far];
  if (square && horizontal > 1) {
    const turned = [along[0]+(square[0]-along[0])*seated, along[1]+(square[1]-along[1])*seated], size = Math.hypot(...turned);
    if (size > .2) along = [turned[0]/size, turned[1]/size];
  }
  // Held by its handle: the nose is that far in front of the hand and below it.
  if (handling && handling.insert < 1 && handling.hand && horizontal > .5) {
    const held = handling.extension * (1 - (handling.reaching ? Math.max(0,(handling.insert-.90)/.10) : handling.insert));
    port = [port[0]+along[0]*GRIP_BACK_M*held/eastScale, port[1]+along[1]*GRIP_BACK_M*held/METRES_PER_DEGREE, port[2]-GRIP_UP_M*held];
  }
  if (horizontal > 1.2) {
    // Room for the connector and a hand of cable behind it, in the connector's own line.
    const behind = [port[0]-along[0]*.5/eastScale, port[1]-along[1]*.5/METRES_PER_DEGREE];
    const at = handling?.laid?.at(-1);
    while (track.length > 1 && (track.at(-1) === at || Math.hypot(...flat(track.at(-1), port)) < .75)) track.pop();
    if (at) {
      // Whoever holds it stands right behind the connector: the cable comes up beside them, by the hand that holds it.
      const beside = (back, right) => [port[0]+(right*along[1]-back*along[0])/eastScale, port[1]-(right*along[0]+back*along[1])/METRES_PER_DEGREE];
      const from = flat(track.at(-1), port), ahead = from[0]*along[0] + from[1]*along[1];       // less than nothing while it is taken back in
      if (ahead > 1.3) track.push(beside(1.05, BESIDE_HIP_M));
      track.push(beside(.55, BESIDE_HIP_M), beside(PLUG_LENGTH_M + .04, .02));
    } else track.push(behind);
  }
  track.push(port);
  const {line, marks} = laidLine(track, flat, eastScale, handling ? seated : 1);
  const length = marks.at(-1);
  const radius = CABLE_RADIUS_M, low = deck + radius, high = outlet[2];
  // The route in two dimensions: distance along the cable's line, height.
  const route = [[0, high]];
  const stub = Math.min(.12, length * .15);
  route.push([stub, high]);
  const curve = (a, b, c2, d, n) => {
    for (let i = 1; i <= n; i++) {
      const t = i / n, s = 1 - t;
      route.push([s * s * s * a[0] + 3 * s * s * t * b[0] + 3 * s * t * t * c2[0] + t * t * t * d[0],
        s * s * s * a[1] + 3 * s * s * t * b[1] + 3 * s * t * t * c2[1] + t * t * t * d[1]]);
    }
  };
  // The last stretch runs level into the port, inside the connector and a
  // little behind it, so that the connector sits square against the fuselage.
  const entry = Math.min(PLUG_LENGTH_M + .05, length * .1), end = length - entry;
  const reach = Math.min(1.7, length * .4), run = Math.min(1.7, length * .35);
  if (stub + reach + run + .2 >= end) {
    // Too close for a run along the deck: one sag from the outlet to the port.
    const span = end - stub, sag = Math.min(high, port[2], low + .1);
    curve([stub, high], [stub + span * .35, sag], [end - span * .35, sag], [end, port[2]], 14);
  } else {
    curve([stub, high], [stub + reach * .42, high], [stub + reach * .40, low], [stub + reach, low], 14);
    route.push([end - run, low]);
    curve([end - run, low], [end - run * .40, low], [end - run * .42, port[2]], [end, port[2]], 14);
  }
  route.push([length, port[2]]);
  // Sample both the vertical sag and every corner of the worker's path.
  for (const d of marks.slice(1,-1)) {
    const i=route.findIndex(([at])=>at>=d);
    if(i<1 || Math.min(d-route[i-1][0],route[i][0]-d)<.02)continue;
    const [a,h]=route[i-1],[b,k]=route[i];
    route.splice(i,0,[d,h+(k-h)*(d-a)/(b-a)]);
  }
  let leg=1;
  const points=route.map(([d,z])=>{
    while(leg<marks.length-1 && d>marks[leg])leg++;
    const f=(d-marks[leg-1])/(marks[leg]-marks[leg-1]),a=line[leg-1],b=line[leg];
    return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f,z];
  });
  const light = seated >= 1 && cabinet?.outlet_m > 0 && cabinet.height > 0 ? STATE_LIGHT[connected?.state ?? (connected ? 'charging' : '')] : null;
  return {points, port, inlet, along, outlet, deck, radius, ...(light ? {light: {color: light, corners: stripCorners(cabinet, eastScale)}} : {})};
}

// Into the aircraft's side, as [east, north]: the way a seated connector points.
function squareIn(entity, c) {
  const h = (entity.heading_deg ?? 0) * Math.PI / 180, side = sideOf(entity, c);
  return [-side * Math.cos(h), side * Math.sin(h)];
}
function sideOf(entity, c) {
  const h = (entity.heading_deg ?? 0) * Math.PI / 180, eastScale = METRES_PER_DEGREE * Math.cos(entity.latitude_deg * Math.PI / 180);
  const east = (c.longitude_deg - entity.longitude_deg) * eastScale, north = (c.latitude_deg - entity.latitude_deg) * METRES_PER_DEGREE;
  return east * Math.cos(h) - north * Math.sin(h) >= 0 ? 1 : -1;
}

// The line a cable takes on the deck: round every corner in a bend a cable of this thickness can make, and with a
// little slack on a long straight. `slack` 0 to 1: drawn tight while it is being carried.
const BEND_M = .7, SLACK_M = .13;
function laidLine(track, flat, eastScale, slack) {
  const line = [track[0]], move = (p, v, k) => [p[0] + v[0] * k / eastScale, p[1] + v[1] * k / METRES_PER_DEGREE];
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1], b = track[i], into = flat(a, b), l = Math.hypot(...into) || 1, u = [into[0] / l, into[1] / l];
    if (i > 1 || l > 5) {
      // The slack: two easy waves that die out at both ends of the straight.
      const steps = l > 3 ? 12 : 0, wide = SLACK_M * slack * Math.min(1, l / 8);
      for (let k = 1; k < steps; k++) {
        const t = k / steps, off = wide * Math.sin(Math.PI * t) ** 2 * Math.sin(3 * Math.PI * t + .6);
        if (t * l < BEND_M || (1 - t) * l < BEND_M) continue;
        const p = move(a, u, t * l);
        line.push(move(p, [-u[1], u[0]], off));
      }
    }
    if (i === track.length - 1) {line.push(b); break;}
    const out = flat(b, track[i + 1]), m = Math.hypot(...out) || 1, v = [out[0] / m, out[1] / m];
    if (u[0] * v[0] + u[1] * v[1] > .9995) {line.push(b); continue;}
    const r = Math.min(BEND_M, l * .45, m * .45);
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, p = move(b, u, -r * (1 - t) * (1 - t));
      line.push(move(p, v, r * t * t));
    }
  }
  const marks = [0];
  for (let i = 1; i < line.length; i++) marks.push(marks[i - 1] + Math.hypot(...flat(line[i - 1], line[i])));
  return {line, marks};
}

// The strip over the station's panel as four corners, [longitude, latitude, altitude], from its lower left as one faces it.
function stripCorners(cabinet, eastScale) {
  const turn = (Number(cabinet.heading_deg) || 0) * Math.PI / 180, {side, height} = cabinet;
  const at = (right, up) => [
    cabinet.longitude + (Math.sin(turn) * STRIP.out + Math.cos(turn) * right) * side / eastScale,
    cabinet.latitude + (Math.cos(turn) * STRIP.out - Math.sin(turn) * right) * side / METRES_PER_DEGREE, cabinet.altitude + up * height];
  return [at(STRIP.half, STRIP.low), at(-STRIP.half, STRIP.low), at(-STRIP.half, STRIP.high), at(STRIP.half, STRIP.high)];
}

// Where the hand goes to seat the connector or to take it out: the handle of one that sits in the port.
export function chargingGrip(entity, c, deck, profile, row) {
  const inlet = chargingInlet(entity, c, deck, profile, row);
  if (entity.flight_phase !== 'parked') return inlet;
  const [east, north] = squareIn(entity, c), eastScale = METRES_PER_DEGREE * Math.cos(entity.latitude_deg * Math.PI / 180);
  return [inlet[0] - east * GRIP_BACK_M / eastScale, inlet[1] - north * GRIP_BACK_M / METRES_PER_DEGREE, inlet[2] + GRIP_UP_M];
}

export function chargingInlet(entity,c,deck,profile,row) {
  const eastScale=METRES_PER_DEGREE*Math.cos(entity.latitude_deg*Math.PI/180);
  const h=(entity.heading_deg??0)*Math.PI/180;
  const side=sideOf(entity,c);
  const right=side*(profile?.right_m??c.port_right_m),forward=profile?.forward_m??c.port_forward_m??0;
  const current=[entity.longitude_deg+(Math.cos(h)*right+Math.sin(h)*forward)/eastScale,
    entity.latitude_deg+(Math.cos(h)*forward-Math.sin(h)*right)/METRES_PER_DEGREE,deck+(profile?.height_m??c.port_height_m)];
  if(!row?.port)return current;
  if(entity.flight_phase==='parked')return row.connection || (!entity.charging_connection && !profile)?[...row.port,current[2]]:current;
  // A departing aircraft can start taxiing before its worker has finished. Its loose plug stays on the stand.
  const moved=Math.hypot((current[0]-row.port[0])*eastScale,(current[1]-row.port[1])*METRES_PER_DEGREE);
  return [...row.port,current[2]+(deck+CABLE_RADIUS_M-current[2])*Math.min(1,moved)];
}

// Vector helpers on plain {x, y, z} objects, so the mesh is built without
// the engine (and tested without it).
const sub = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
const add = (a, b) => ({x: a.x + b.x, y: a.y + b.y, z: a.z + b.z});
const scale = (a, s) => ({x: a.x * s, y: a.y * s, z: a.z * s});
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => ({x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x});
const norm = a => {const m = Math.hypot(a.x, a.y, a.z); return m > 0 ? scale(a, 1 / m) : {x: 0, y: 0, z: 0};};

class Mesh {
  constructor() {this.positions = []; this.normals = []; this.indices = [];}
  vertex(p, n) {this.positions.push(p.x, p.y, p.z); this.normals.push(n.x, n.y, n.z); return this.positions.length / 3 - 1;}
}

// A tube of `sides` facets along `points`, its rings turned smoothly from
// one segment to the next (a parallel-transported frame, so it never twists).
export function tubeMesh(points, radius, sides, mesh = new Mesh()) {
  const n = points.length;
  if (n < 2) return mesh;
  const segments = [];
  for (let i = 0; i < n - 1; i++) segments.push(norm(sub(points[i + 1], points[i])));
  const tangents = points.map((_, i) => i === 0 ? segments[0] : i === n - 1 ? segments[n - 2] : norm(add(segments[i - 1], segments[i])));
  // The first ring is set against the radial (near enough up on the ground);
  // failing that, against whichever axis the cable runs least along.
  let helper = norm(points[0]);
  if (Math.hypot(helper.x, helper.y, helper.z) < .5 || Math.abs(dot(helper, tangents[0])) > .9) {
    const t = tangents[0], axes = [{x: 1, y: 0, z: 0}, {x: 0, y: 1, z: 0}, {x: 0, y: 0, z: 1}];
    helper = axes[[Math.abs(t.x), Math.abs(t.y), Math.abs(t.z)].indexOf(Math.min(Math.abs(t.x), Math.abs(t.y), Math.abs(t.z)))];
  }
  let u = norm(cross(tangents[0], helper));
  const rings = [];
  for (let i = 0; i < n; i++) {
    const t = tangents[i];
    u = norm(sub(u, scale(t, dot(u, t))));
    const v = cross(t, u);
    const ring = [];
    for (let j = 0; j < sides; j++) {
      const a = 2 * Math.PI * j / sides;
      const normal = add(scale(u, Math.cos(a)), scale(v, Math.sin(a)));
      ring.push(mesh.vertex(add(points[i], scale(normal, radius)), normal));
    }
    rings.push(ring);
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < sides; j++) {
    const k = (j + 1) % sides;
    const a = rings[i][j], b = rings[i][k], c = rings[i + 1][k], d = rings[i + 1][j];
    mesh.indices.push(a, b, c, a, c, d);
  }
  return mesh;
}

// A line through `points` without corners, as a slack cable hangs between them; never lower than `floor`.
export function easyLine(points, floor = -Infinity, steps = 7) {
  const out = [points[0]];
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, tt = t * t, ttt = tt * t;
      const p = p1.map((v, j) => .5 * (2 * v + (p2[j] - p0[j]) * t + (2 * p0[j] - 5 * v + 4 * p2[j] - p3[j]) * tt + (3 * v - p0[j] - 3 * p2[j] + p3[j]) * ttt));
      p[2] = Math.max(floor, p[2]);
      out.push(p);
    }
  }
  return out;
}

function toGeometry(C, mesh) {
  return new C.Geometry({
    attributes: {
      position: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: new Float64Array(mesh.positions)}),
      normal: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: new Float32Array(mesh.normals)}),
    },
    indices: new Uint16Array(mesh.indices),
    primitiveType: C.PrimitiveType.TRIANGLES,
    boundingSphere: C.BoundingSphere.fromVertices(mesh.positions),
  });
}

// Lit as the deck it lies on, but for the station's state light, which gives its own.
export function cableAppearance(C) {
  const fragmentShaderSource = structureFragment({}).replace(/\}\s*$/, `  if (abs(color.a - ${LIGHT_ALPHA}) < .025) out_FragColor = vec4(color.rgb * 1.3, 1.0);
}`);
  return new C.PerInstanceColorAppearance({translucent: false, closed: true, fragmentShaderSource});
}

// The cable and its connector as one primitive: the tube along the route, the
// connector seated in the port, pointing the way the cable arrives.
export function cablePrimitive(C, geometry) {
  const points = geometry.points.map(p => C.Cartesian3.fromDegrees(p[0], p[1], p[2]));
  const tube = tubeMesh(points, geometry.radius, CABLE_SIDES);
  const port = points[points.length - 1];
  // Level, whatever the last sample's slope: square to the fuselage side.
  // A right-handed frame (along x across = up), or every face of the box
  // would wind clockwise and be culled as a back face.
  let up = norm(port), along = norm(sub(port, points[points.length - 2]));
  along = norm(sub(along, scale(up, dot(along, up))));
  const across = norm(cross(up, along));
  up = cross(along, across);
  // The modelled connector, its x axis back along the cable.
  const back = scale(along, -1), side = cross(back, up), nose = add(port, scale(along, PLUG_SEAT_M));
  const connector = Object.keys(PLUG).map(name => {
    const {positions: p, normals: n, indices} = deckPart(name), mesh = new Mesh();
    const at = (v, i) => add(add(scale(back, v[i]), scale(up, v[i + 1])), scale(side, v[i + 2]));
    for (let i = 0; i < p.length; i += 3) mesh.vertex(add(nose, at(p, i)), at(n, i));
    mesh.indices.push(...indices);
    return [name, mesh];
  });
  if (geometry.light) {
    const lamp = new Mesh(), corners = geometry.light.corners.map(p => C.Cartesian3.fromDegrees(...p));
    const out = norm(cross(sub(corners[1], corners[0]), sub(corners[3], corners[0])));
    corners.forEach(p => lamp.vertex(p, out));
    lamp.indices.push(0, 1, 2, 0, 2, 3);
    connector.push(['light', lamp]);
  }
  const colour = (rgb, alpha = 1) => C.ColorGeometryInstanceAttribute.fromColor(new C.Color(rgb[0], rgb[1], rgb[2], alpha));
  return displayOnly(new C.Primitive({
    geometryInstances: [
      new C.GeometryInstance({geometry: toGeometry(C, tube), attributes: {color: colour(RUBBER)}}),
      ...connector.map(([name, mesh]) => new C.GeometryInstance({geometry: toGeometry(C, mesh), attributes: {color: name === 'light' ? colour(geometry.light.color, LIGHT_ALPHA) : colour(PLUG[name])}})),
    ],
    appearance: cableAppearance(C),
    // Never picked: a hit on the cable answers with no id, which the slack
    // pick around a small aircraft would take for 'something else here' and
    // the hover for nothing at all. The warm-up draws this same unpicked
    // program (globe.js, 'cable') so the first cable compiles nothing.
    asynchronous: false, allowPicking: false,
  }));
}

// Where the connector of the airframes without a port of their own goes in (energy.json: connector_right_m, connector_height_m).
const COMMON_PORT = {port_right_m: .9, port_height_m: 1.25};

// The cable of the one aircraft a display turns round itself: the flight room's own and a planned flight. It has no
// entity of the day, but the same station, port, connector and light (ChargingCables draws those of the day).
export class StandCable {
  // `cabinet(connection)` as for ChargingCables.
  constructor(C, scene, cabinet) {this.C = C; this.scene = scene; this.cabinet = cabinet;}
  // `stand`: {vertiport_id, charger_id, state, longitude_deg, latitude_deg, heading_deg, deck_m, profile}, `handling` the
  // worker who has the cable in hand (scenario_passengers.js); nothing: no cable.
  update(stand, handling = null) {
    // An aircraft that stands with its cable in: worked out once, not in every picture.
    const asked = stand && (!handling || handling.action === 'connected') ? [stand.vertiport_id, stand.charger_id, stand.state, stand.longitude_deg, stand.latitude_deg,
      stand.heading_deg, stand.deck_m, handling?.row.owner].join() : null;
    if (asked && asked === this.asked) return true;
    this.asked = null;
    const at = stand && {vertiport_id: stand.vertiport_id, charger_id: stand.charger_id};
    const cabinet = at?.charger_id && this.cabinet?.(at);
    const geometry = cabinet ? cableGeometry({source: 'scenario', flight_phase: 'parked', longitude_deg: stand.longitude_deg,
      latitude_deg: stand.latitude_deg, altitude_m: stand.deck_m, heading_deg: stand.heading_deg,
      charging_connection: {...at, ...COMMON_PORT, state: stand.state, longitude_deg: cabinet.longitude,
        latitude_deg: cabinet.latitude, altitude_m: cabinet.altitude}}, 0, cabinet, handling, stand.profile) : null;
    const key = geometry && keyOf(geometry);
    if (key !== (this.key ?? null)) this.destroy();
    if (geometry) this.asked = asked;
    if (key === (this.key ?? null)) return Boolean(geometry);
    if (geometry) {this.key = key; this.primitive = this.scene.primitives.add(cablePrimitive(this.C, geometry));}
    return Boolean(geometry);
  }
  destroy() {
    if (this.primitive && !this.scene.isDestroyed?.()) this.scene.primitives.remove(this.primitive);
    this.primitive = this.key = this.asked = null;
  }
}

const keyOf = geometry => (geometry.light?.color ?? '') + JSON.stringify(geometry.points.map(p => p.map(v => Number(v.toFixed(KEY_DIGITS)))));

// A connection that only says where: the socket is the station's, the port where every other aircraft has it.
function withSocket(entity, cabinet) {
  const c = entity.charging_connection;
  if (!c || !cabinet || Number.isFinite(c.longitude_deg)) return entity;
  return {...entity, charging_connection: {...COMMON_PORT, ...c, longitude_deg: cabinet.longitude, latitude_deg: cabinet.latitude,
    altitude_m: cabinet.altitude}};
}

export class ChargingCables {
  // `cabinet(connection)` answers where the cabinet body of a connection
  // stands (see VertiportLayer.chargerCabinet), or null.
  constructor(C, viewer, {cabinet = null} = {}) {this.C = C; this.viewer = viewer; this.items = new Map(); this.cabinet = cabinet;}
  retain(entities) {
    const active = new Set([...entities].filter(e => e.source === 'scenario' &&
      (this.items.get(e.entity_id)?.handled || (e.flight_phase === 'parked' && e.charging_connection))).map(e => e.entity_id));
    for (const id of this.items.keys()) if (!active.has(id)) this.remove(id);
  }
  // An aircraft out of the picture is not drawn, but the cable that goes to it from the station one looks at is.
  beside(item, connection) {
    const eye = this.viewer.camera?.positionWC, p = item.position;
    return Boolean(connection && eye && p && item.lod === 'hidden' && item.entity.flight_phase === 'parked' &&
      Math.hypot(eye.x - p.x, eye.y - p.y, eye.z - p.z) < BESIDE_M);
  }
  remove(id) {
    const item = this.items.get(id);
    if (!item) return;
    this.viewer.scene.primitives.remove(item.primitive);
    this.items.delete(id);
  }
  update(items, visible, liftOf, crew, profileOf) {
    const C = this.C;
    if (!C.Primitive || !C.Geometry || !C.GeometryInstance || !C.Cartesian3?.fromDegrees) return;
    const active = new Set();
    for (const item of items) {
      if (!visible(item)) continue;
      const e = item.entity, id = e.entity_id, connection = e.charging_connection;
      let pose = crew?.get(item.passengerKey ?? id.replace(/^scenario:/, ''));
      if (pose && connection && (connection.charger_id !== pose.row.charger_id || connection.vertiport_id !== pose.row.vertiport)) pose = null;
      if (pose && e.flight_phase === 'parked' && e.surface_reference?.vertiport_id && pose.row.vertiport !== e.surface_reference.vertiport_id) pose = null;
      if ((item.lod!=='model' || !item.model?.show) && !(pose?.hand && e.flight_phase!=='parked') && !this.beside(item, connection)) continue;
      if ((!connection && !pose) || pose?.extension === 0) continue;
      const cabinet = this.cabinet?.(pose?.row.connection ?? connection ?? {vertiport_id:pose.row.vertiport, charger_id:pose.row.charger_id});
      const geometry = cableGeometry(withSocket(e, cabinet), liftOf(item), cabinet, pose, profileOf?.(item));
      if (!geometry) continue;
      active.add(id);
      const key = keyOf(geometry);
      const entry = this.items.get(id);
      if (entry && entry.key === key) {entry.handled = Boolean(pose);continue;}
      if (entry) this.viewer.scene.primitives.remove(entry.primitive);
      this.items.set(id, {key, handled:Boolean(pose), primitive: this.viewer.scene.primitives.add(cablePrimitive(C, geometry))});
    }
    for (const id of this.items.keys()) if (!active.has(id)) this.remove(id);
  }
  destroy() {
    for (const item of this.items.values()) this.viewer.scene.primitives.remove(item.primitive);
    this.items.clear();
  }
}
