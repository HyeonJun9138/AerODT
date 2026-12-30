// What the aircraft of the operations map that nobody follows put on the deck they stand on or hover over: the dark
// under the airframe, which is part of the deck's own drawing (vertiport_pilot_detail.js), and the outline in the sun
// (drone_shadow.js AircraftShadow, the flight room's), one rectangle each for the nearest few. Two others draw a shade
// here already, and the outline is only what they leave, so that nothing lies in the shade twice: the scene's shadow map
// round a followed aircraft seen from close by (cockpit_environment.js), and from some seventy metres on in sunshine the
// short rays of the picture's city pass (night_street_shader.js contactShade).
import {AircraftShadow, DECK_EDGES, outlineOnGround, prepareFlightShadow, shadowLight} from './drone_shadow.js';
import {rotatePoint, rotationOf} from './vertiport_shell.js';

export const OUTLINES = 6;
const REACH_M = 420, FADE_M = 120;  // nothing further off than this, and coming in over the last stretch of it
const CEILING_M = 60;               // over the deck: above that the edge is wider than the outline
const CONTACT_M = 260;              // the dark under the wheels, on the finely painted decks only
const CHOICE_MS = 250;
const LIFT_M = .06;                 // over the deck's fine paint, which lies .028 over the deck
const NAMED = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};
const clamp = value => Math.max(0, Math.min(1, value));

// The convex outline round the deck's corners, counter-clockwise, at most eight sides.
export function deckSides(corners) {
  const points = corners.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => list.reduce((chain, p) => {
    while (chain.length > 1 && turn(chain.at(-2), chain.at(-1), p) <= 1e-9) chain.pop();
    return [...chain, p];
  }, []).slice(0, -1);
  const ring = [...half(points), ...half([...points].reverse())];
  // More corners than there is room for: the one whose side matters least goes, which lets a little more through.
  while (ring.length > 8) {
    const area = ring.map((p, i) => turn(ring.at(i - 1), p, ring[(i + 1) % ring.length]));
    ring.splice(area.indexOf(Math.min(...area)), 1);
  }
  return ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length], length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return {at: p, inward: [-(q[1] - p[1]) / length, (q[0] - p[0]) / length]};
  });
}

// The sides of the deck in the coordinates of the rectangle `m` puts there, into the shadow's DECK_EDGES.
export function writeEdges(sides, m, uniforms) {
  DECK_EDGES.forEach((key, i) => {
    const into = uniforms[key], side = sides[i];
    into.w = side ? 1 : 0;
    if (!side) return;
    const [x, y] = side.inward;
    into.x = m[0] * x + m[1] * y;
    into.y = m[4] * x + m[5] * y;
    into.z = (m[12] - side.at[0]) * x + (m[13] - side.at[1]) * y;
  });
}

// How much of an aircraft's shade the scene's shadow map draws already, 0 to 1.
export function mapShare(shadowMap, distance, span, direct) {
  if (!shadowMap?.enabled || distance > (shadowMap.maximumDistance ?? 0) + span) return 0;
  return clamp((1 - shadowMap.darkness) / (.32 * Math.max(.05, direct)));
}

// And how much of it is left to the city pass, whose rays come in from 32 to 92 m off and need a sun some way up. They go
// in long steps and lay the shade a few metres off its place, so the two change over within a few metres and a few degrees
// of sun, while the rays are still faint.
const smooth = (from, to, value) => {const t = clamp((value - from) / (to - from)); return t * t * (3 - 2 * t);};
export const rayShare = (air, distance) => clamp(Number(air?.sunDisc) || 0) * smooth(.2, .3, air?.light?.vector?.[2] ?? 0) *
  smooth(42, 56, distance);

const SEEN = .03; // fainter than this nobody sees it, and it would still be a draw

export class FleetShadows {
  // `limit`: how many outlines at most, none on a handheld page, whose frame is counted in draw commands.
  constructor(C, viewer, {limit = OUTLINES, prepare = prepareFlightShadow, make} = {}) {
    Object.assign(this, {C, viewer, limit, prepare});
    this.make = make ?? (() => new AircraftShadow(C, viewer, {deck: true}));
    this.masks = new Map(); this.decks = new Map(); this.near = []; this.pool = []; this.chosenAt = -Infinity;
    this.request = new AbortController();
  }

  // The outline of a type, in the metres of its file, read once in a worker from its light exterior. A tilting rotor is
  // drawn as it stands in the hover (rotor_spin.js: tilt 0 and the offset of its hinge), whichever way the file has it.
  maskOf(assetId, asset, spec) {
    if (this.masks.has(assetId)) return this.masks.get(assetId);
    this.masks.set(assetId, null);
    const url = asset?.flight_visual?.distant_uri ?? asset?.flight_visual?.uri ?? asset?.uri;
    if (url && typeof this.viewer.scene?.primitives?.add === 'function') {
      const axis = rotor => NAMED[rotor.axis ?? spec?.axis] ?? rotor.axis ?? spec?.axis;
      const propellers = (spec?.nodes ?? []).map(rotor => ({node: rotor.name, axis: axis(rotor)})).filter(rotor => Array.isArray(rotor.axis));
      const turns = Object.fromEntries((spec?.tilt?.nodes ?? []).filter(hinge => hinge?.offset_deg).map(hinge =>
        [hinge.name, {axis: NAMED[hinge.axis ?? spec.tilt.axis] ?? NAMED.z, deg: hinge.offset_deg}]));
      Promise.resolve(this.prepare({url, propellers, turns}, this.request.signal)).then(mask => {
        if (mask && !this.request.signal.aborted) {this.masks.set(assetId, mask); this.viewer.scene.requestRender?.();}
      }).catch(() => {});
    }
    return null;
  }

  deckOf(id, {record, top, centre}) {
    const known = this.decks.get(id);
    if (known?.record === record && known.top === top) return known;
    const {C} = this, frame = C.Transforms.eastNorthUpToFixedFrame(centre), heading = rotationOf(Number(record.layout.frame?.heading_deg) || 0);
    const corners = (record.layout.platform?.corners_m ?? []).map(p => rotatePoint(p, heading));
    const deck = {record, top, frame, inverse: C.Matrix4.inverseTransformation(frame, new C.Matrix4()),
      sides: corners.length > 2 ? deckSides(corners) : [], reach: Math.max(0, ...corners.map(p => Math.hypot(...p)))};
    this.decks.set(id, deck);
    return deck;
  }

  // The aircraft near the camera over a deck, nearest first.
  choose(items, planned, records, eye) {
    const {C} = this, found = this.near = [], place = new C.Cartesian3();
    const near = [];
    for (const [id, entry] of records) if (C.Cartesian3.distance(eye, entry.centre) < REACH_M + 200) near.push(this.deckOf(id, entry));
    if (!near.length) return;
    const look = (item, model, assetId, spec, span) => {
      if (!model || model.isDestroyed?.() || !model.show || !model.ready || !(span > 0)) return;
      C.Matrix4.getTranslation(model.modelMatrix, place);
      const distance = C.Cartesian3.distance(eye, place);
      if (distance > REACH_M) return;
      for (const deck of near) {
        const local = C.Matrix4.multiplyByPoint(deck.inverse, place, new C.Cartesian3());
        if (local.z < -1 || local.z > CEILING_M || Math.hypot(local.x, local.y) > deck.reach + 4) continue;
        found.push({item, model, assetId, spec, span, deck, distance}); return;
      }
    };
    for (const item of items) if (item.entity?.kind === 'uam' && item.lod === 'model' && item.modelAttached !== false)
      look(item, item.model, item.assetId, item.rotorSpec, item.shadowSpan);
    if (planned) look(planned, planned.model, planned.assetId, planned.spec, planned.span);
    found.sort((a, b) => a.distance - b.distance);
  }

  // Once a frame, after the aircraft are placed. `air`: the light of the scene (sceneAtmosphere.parameters), or nothing
  // where the map has no sun; `rays` says that the city pass draws. `followed` is the model the deck shades already (VertiportPilotDetail.contact).
  update({items, planned = null, detail, air, followed = null, assets, sizeOf, now, rays = false, shown = true}) {
    const {C} = this, records = detail?.records;
    if (!shown || !records?.size) {this.clear(detail); return;}
    const eye = this.viewer.camera.positionWC;
    if (now - this.chosenAt >= CHOICE_MS || now < this.chosenAt) {
      this.chosenAt = now;
      for (const item of items) if (item.entity?.kind === 'uam') item.shadowSpan = sizeOf(item.assetId);
      this.choose(items, planned, records, eye);
    }
    if (detail.ready?.size) detail.contacts(this.near.filter(one => one.model !== followed && one.distance < CONTACT_M));
    const light = air && this.limit > 0 ? shadowLight(air) : null;
    this.rays = rays ? air : null;
    let n = 0;
    if (light) for (const one of this.near) {
      if (n >= this.limit) break;
      if (one.model.isDestroyed?.() || !one.model.show) continue;
      const mask = this.maskOf(one.assetId, assets(one.assetId), one.spec);
      if (mask && this.cast(one, mask, light, eye, n)) n++;
    }
    for (; n < this.pool.length; n++) this.pool[n].hide();
  }

  // One outline on its deck, with the shadow object at place `n` of the pool or one that holds this type's picture.
  cast(one, mask, light, eye, n) {
    const {C} = this, pose = one.model.modelMatrix, local = C.Matrix4.multiplyTransformation(one.deck.inverse, pose, this.local ??= new C.Matrix4());
    const distance = C.Cartesian3.distance(eye, C.Matrix4.getTranslation(pose, this.place ??= new C.Cartesian3()));
    const strength = clamp((REACH_M - distance) / FADE_M) * (1 - mapShare(this.viewer.scene.shadowMap, distance, one.span, light.direct));
    if (!(strength > .05)) return false;
    // The outline is read off the file's own axes (planformMask: ahead its +Z, aside its +X), and the files of the map
    // have their nose on +X: ahead in the picture is the aircraft's right, aside its nose.
    const size = one.model.scale ?? 1, axes = [[4, -1], [0, 1], [8, 1]].map(([k, way]) => {
      const length = way * Math.hypot(local[k], local[k + 1], local[k + 2]) || 1;
      return [local[k] / length, local[k + 1] / length, local[k + 2] / length];
    });
    const metres = Math.hypot(local[0], local[1], local[2]) * size;
    if (one.metres !== metres) {
      one.metres = metres;
      one.mask = {...mask, extentM: mask.extentM * metres, heightM: mask.heightM * metres,
        centreM: mask.centreM.map(v => v * metres), softerM: mask.softerM.map(v => v * metres)};
    }
    const m = this.unit ??= new C.Matrix4();
    const drawn = outlineOnGround(one.mask, {at: [local[12], local[13], local[14]], axes}, light, LIFT_M, m);
    // The rays go by the ground: a low sun lays the shade of a hovering aircraft well beyond it.
    const world = drawn && C.Matrix4.multiplyTransformation(one.deck.frame, m, this.world ??= new C.Matrix4());
    const dark = drawn ? light.darkness * drawn.gain * strength *
      (1 - rayShare(this.rays, C.Cartesian3.distance(eye, C.Matrix4.getTranslation(world, this.place)))) : 0;
    if (!(dark > SEEN)) return false;
    let from = this.pool.findIndex((shadow, i) => i >= n && shadow.type === one.assetId);
    if (from < 0) {
      if (this.pool.length < this.limit) from = this.pool.push(this.make()) - 1;
      else from = n;
      this.pool[from].type = one.assetId;
      this.pool[from].setMask(mask);
    }
    [this.pool[n], this.pool[from]] = [this.pool[from], this.pool[n]];
    const shadow = this.pool[n];
    if (shadow.material) writeEdges(one.deck.sides, m, shadow.material.uniforms);
    shadow.place(world, drawn.level, dark);
    return true;
  }

  clear(detail) {
    this.near = []; this.chosenAt = -Infinity;
    detail?.contacts?.([]);
    for (const shadow of this.pool) shadow.hide();
  }

  destroy() {
    this.request.abort();
    for (const shadow of this.pool) shadow.destroy();
    this.pool = [];
  }
}

// Called by the map (globe.js) once the camera of the frame is settled.
export function updateFleetShadows(globe, now) {
  const {entityScene, flightLayer: flight, sceneAtmosphere: sky} = globe, selected = globe.items.get(globe.selected);
  const id = flight?.plan?.aircraft?.asset_id, asset = flight?.model && id ? flight.assets?.(id) : null;
  if (asset) Object.assign(globe.plannedShade ??= {}, {model: flight.model, assetId: id, spec: flight.rotorSpec, span: asset.flight_visual?.size_m ?? asset.size_m});
  globe.fleetShadows?.update({items: entityScene.frameItems, planned: asset && globe.plannedShade, detail: globe.vertiportLayer?.pilotDetail,
    air: sky?.active ? sky.shown ?? sky.parameters : null, rays: Boolean(sky?.stage?.enabled && sky.stage.ready && globe.cityLights?.uniforms?.streetField.z > 0), followed: selected?.entity.kind === 'uam' && selected.modelAttached !== false ? selected.model : flight?.model,
    assets: key => entityScene.assets.get(key) ?? flight?.assets?.(key), sizeOf: key => entityScene.sizeOf(key, true), now,
    shown: !globe.is2D() && !globe.spaceScene?.active});
}
