// 동시 접속 비행: the other pilots' aircraft in this flight room (2026-12-17).
//
// Each pilot flies their own flight; the room passes on where each drawn aircraft is (together_link.js). Here those
// poses are drawn in this screen's own scene, so under this screen's own light, time of day, weather look and quality:
// nothing of the other screens' settings arrives. Each aircraft is drawn as this one is, by the same parts: its model
// and exterior, rotors (DroneScene.propellersFor), tilt, gear, lamps and wiper (gear_pose.js), its shadow and the shade
// under it, and on the deck its people, doors, charging lead and KADA carrier (GateScene). Beside them a one-line
// nameplate (entity_nameplates.js) with the pilot's nickname and what they are doing. A pose is drawn a little behind
// the newest report, between two known ones, never guessed ahead.
import {shedSnow} from '/visualization/snow_spray.js';
import {showSnow} from '/visualization/aircraft_snow.js';
import {dropPlates, plateLayer, plateOptions, plateRise} from './flight_names.js';
import {linkOffsets} from '/visualization/rotor_linkage.js';
import {GearPose, gearInput} from '/visualization/gear_pose.js';
import {handheld} from '/visualization/memory_class.js';
import {AircraftShadow, castOnGround, contactGain, contactOnGround, contactShade, softness} from '/visualization/drone_shadow.js';
import {RotorWash, drawnWash, windNed} from '/visualization/rotor_wash.js';
import {GateScene} from './vdt_gate_scene.js';

export const DELAY_MS = 200;
const KEEP_MS = 2000;
// The phases whose approach light is on in the air (DroneScene.updateGear); the dark lights it in any (OverheadLights).
const LIT_PHASES = new Set(['takeoff', 'landing', 'return_descend']);
const THRUST_BELOW_M = 20;
const THRUST_ORDER = [2, 0, 1, 3];   // the flight's drives in the order of its rotors_rpm and of the drawn propellers
const NEAR_M = 150;                  // the reach of the lamps' glow (AirframeLamps)

const GROUND_WORDS = {
  gate: '지상 대기', boarding: '탑승 중', boarded: '탑승 완료', taxi_out: '출발 지상이동', departure: '이륙 준비',
  taxi_in: '도착 지상이동', unload: '지상 대기', alighting: '하차 중', service: '지상 지원', charging: '충전 중',
  requested: '충전 중', charged: '충전 완료', settling: '착륙', arrival: '착륙', away: '착륙',
};
const CARRIER_WORDS = {
  approach: 'KADA 장비 접근', engage: '스키드 결합', secured: '스키드 체결', lift: '기체 인양', loaded: 'KADA 지상 이송',
  lower: '기체 내림', release: '스키드 분리', clear: '장비 복귀',
};

// What a pilot is doing, in the words the operations map uses for an aircraft.
export function peerStatus(pose) {
  if (!pose) return '';
  if (pose.stage === 'carrier' && pose.carrier && CARRIER_WORDS[pose.carrier.phase]) return CARRIER_WORDS[pose.carrier.phase];
  if (pose.stage && pose.stage !== 'air' && GROUND_WORDS[pose.stage]) return GROUND_WORDS[pose.stage];
  return pose.grounded ? '지상 대기' : '비행 중';
}

// The overhead switches the pilot has set by hand, [nav, strobe, landing, taxi], or nothing while all are automatic:
// then each screen lights the lamps by its own time of day. An automatic lamp is null.
export function switchesOf(lamps) {
  if (!lamps) return null;
  const [nav, strobe, landing, taxi] = lamps.values;
  if (nav && strobe && !lamps.lockLanding && !lamps.lockTaxi) return null;
  return [nav, strobe, lamps.lockLanding ? landing : null, lamps.lockTaxi ? taxi : null];
}

export function setSwitches(lamps, set) {
  if (!lamps) return;
  lamps.values[0] = set?.[0] ?? true;
  lamps.values[1] = set?.[1] ?? true;
  for (const [index, lock] of [[2, 'lockLanding'], [3, 'lockTaxi']]) {
    lamps[lock] = typeof set?.[index] === 'boolean';
    if (lamps[lock]) lamps.values[index] = set[index];
  }
}

// What the other pilots draw of this aircraft (together_link.js), out of the flight room that has just placed it: where
// it is over the ground there, how it sits, its moving parts, who is aboard and its carrier. Each of them stands it on
// their own ground, under their own light.
export function sharedPose(view, state, time) {
  const ground = state.ground_service, motion = state.vdt ?? state.nacelles, elapsed = state.time_s - ground?.start_s;
  const hands = view.propellers?.shader?.uniforms?.u_kp2Hands?.value;
  const near = state.grounded || state.altitude_m < THRUST_BELOW_M;
  return {t: time, north_m: state.north_m, east_m: state.east_m, altitude_m: state.altitude_m,
    body_m: (view.vdt ? view.wheelHeight(state) : state.altitude_m) + view.model.clearance_m - view.gearDrop
      + (ground?.carrier?.lift_m ?? 0),
    heading_deg: state.heading_deg, pitch_deg: state.pitch_deg, roll_deg: state.roll_deg, grounded: Boolean(state.grounded),
    stage: ground?.stage ?? null, phase: state.phase ?? null,
    tilt: motion?.tilt_from_vertical_deg ?? [], rpm: state.rotors_rpm ?? [], surfaces: state.vdt?.surface_deg ?? [],
    // What the rotors blow at the deck, only while there is a deck to blow at.
    thrust: near ? THRUST_ORDER.map(i => Math.round(state.vdt?.drives?.[i]?.thrust_n ?? 0)) : [],
    lamps: switchesOf(view.gear?.lamps),
    hands: hands && (hands.x || hands.y || hands.z || hands.w) ? [hands.x, hands.y, hands.z, hands.w].map(v => Math.round(v * 100) / 100) : [],
    service: Number.isFinite(elapsed) ? {on_board: ground.on_board ?? 0, passengers: ground.passengers ?? 0, elapsed_s: elapsed,
      ...(state.grounded ? {vertiport: ground.vertiport, gate: ground.gate, charger: ground.charger} : {}),
      ...(ground.plugged === false ? {plugged: false} : {})} : null,
    carrier: ground?.carrier ?? null};
}

// How much of its parked weight each leg carries, from how far the pilot's own struts let the body down.
export function legShare(spec, scale, stroke_m) {
  const rest = spec.legs.reduce((sum, leg) => sum + leg.static * Math.abs(leg.axis?.[1] ?? 1), 0) / spec.legs.length * scale;
  return rest > 0 && Number.isFinite(stroke_m) ? Math.max(0, stroke_m / rest) : 1;
}

const lerp = (a, b, f) => a + (b - a) * f;
const turn = (a, b, f) => a + ((((b - a) % 360) + 540) % 360 - 180) * f;
const NUMBERS = ['north_m', 'east_m', 'altitude_m', 'body_m'];
const ANGLES = ['heading_deg', 'pitch_deg', 'roll_deg'];

// The pose a fraction `f` of the way from `a` to `b`: positions straight, angles the short way round.
export function blendPose(a, b, f) {
  if (f <= 0) return a;
  if (f >= 1) return b;
  const pose = {...(f < .5 ? a : b)};
  for (const key of NUMBERS) pose[key] = lerp(a[key], b[key], f);
  for (const key of ANGLES) pose[key] = turn(a[key], b[key], f);
  for (const key of ['tilt', 'rpm', 'surfaces', 'thrust', 'hands']) {
    const from = a[key] ?? [], to = b[key] ?? [];
    pose[key] = to.map((value, i) => Number.isFinite(from[i]) ? lerp(from[i], value, f) : value);
  }
  if (a.service && b.service && a.stage === b.stage)
    pose.service = {...pose.service, elapsed_s: lerp(a.service.elapsed_s, b.service.elapsed_s, f)};
  if (a.carrier && b.carrier && a.carrier.equipment === b.carrier.equipment && a.carrier.phase === b.carrier.phase) {
    pose.carrier = {...b.carrier};
    for (const key of ['north_m', 'east_m', 'lift_m', 'grip', 'travel_m']) pose.carrier[key] = lerp(a.carrier[key], b.carrier[key], f);
    pose.carrier.heading_deg = turn(a.carrier.heading_deg, b.carrier.heading_deg, f);
  }
  return pose;
}

// One pilot's reports in their own clock (`t`, milliseconds), drawn by this page's clock DELAY_MS behind.
export class PoseTrack {
  constructor() {this.samples = [];}
  push(pose, now) {
    const last = this.samples.at(-1);
    if (last && pose.t <= last.pose.t) {
      // A pilot who left and came back on the same seat is not one; a clock that went back starts the track again.
      if (pose.t < last.pose.t - KEEP_MS) this.samples = [];
      else return;
    }
    this.samples.push({pose, at: now});
    while (this.samples.length > 2 && this.samples[0].pose.t < pose.t - KEEP_MS) this.samples.shift();
    // How far this page's clock is ahead of theirs on the quickest report kept: the others only arrived later.
    this.offset = Math.min(...this.samples.map(sample => sample.at - sample.pose.t));
  }
  at(now) {
    const samples = this.samples;
    if (!samples.length) return null;
    const want = now - DELAY_MS - this.offset;
    if (want <= samples[0].pose.t) return samples[0].pose;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1].pose, b = samples[i].pose;
      if (want <= b.t) return blendPose(a, b, (want - a.t) / Math.max(1e-6, b.t - a.t));
    }
    return samples.at(-1).pose;
  }
}

export class PeerAircraft {
  // `view` is the flight room's DroneScene; `modelFor(id, exterior)` the aircraft as the catalogue draws it; `viewer`
  // the picture they are drawn in, the main one or the onboard camera's (`onboard`, without nameplates).
  constructor(view, modelFor, {document = globalThis.document, viewer = view.map, plates = true} = {}) {
    const C = this.C = view.C;
    Object.assign(this, {view, modelFor, document, viewer});
    this.peers = new Map();
    this.plates = plates ? plateLayer(view, document) : null;
    this.carriersOut = new Set();
    this.body = new C.Matrix3();
    this.local = C.Matrix4.clone(C.Matrix4.IDENTITY);
    this.renderedAt = null;
  }

  get count() {return this.peers.size;}

  // The room's latest word ({peers}): who is here, and for each a pose when it has moved since the last one.
  update({peers = []} = {}, now = performance.now()) {
    const here = new Set();
    for (const row of peers) {
      here.add(row.id);
      let peer = this.peers.get(row.id);
      if (peer && (peer.row.model !== row.model || (peer.row.exterior ?? null) !== (row.exterior ?? null))) {
        // Another exterior was chosen at the gate: a new airframe where the old one stood.
        const {track, walks} = peer;
        this.remove(row.id);
        peer = this.add(row);
        if (peer) Object.assign(peer, {track, walks});
      }
      peer ??= this.add(row);
      if (!peer) continue;
      // The way their passengers walk, sent once as they set off.
      if (row.walk) (peer.walks[row.walk.vertiport] ??= {})[row.walk.stage] = row.walk.schedule;
      if (row.pose) peer.track.push(row.pose, now);
    }
    for (const id of [...this.peers.keys()]) if (!here.has(id)) this.remove(id);
    this.onboard?.update({peers}, now);
  }

  // The same aircraft in the onboard camera's own scene, made when that camera is first drawn. The small monitor of a
  // handheld page goes without: it keeps the memory for the one picture it shows.
  renderOnboard(time, seconds, now) {
    if (!this.onboard) {
      if (!this.peers.size || (handheld() && this.view.view !== 'fpv')) return;
      this.onboard = new PeerAircraft(this.view, this.modelFor, {document: this.document, viewer: this.view.feed, plates: false});
      for (const {row, track, walks} of this.peers.values()) Object.assign(this.onboard.add(row) ?? {}, {track, walks});
    }
    this.onboard.render(time, seconds, now);
  }

  add(row) {
    const model = this.modelFor(row.model, row.exterior);
    if (!model?.model_url) return null;
    const {C, view} = this;
    const peer = {id: row.id, row, model, track: new PoseTrack(), walks: {}, pose: null, lift: 0, body_m: 0, motion: {},
      position: new C.Cartesian3(), orientation: new C.Quaternion(), shadowMatrix: new C.Matrix4(), contactMatrix: new C.Matrix4(),
      frame: new C.Matrix4(), body: new C.Matrix3()};
    peer.propellers = view.propellersFor(model, () => this.modelOf(peer), this.viewer.scene);
    const transforms = {...peer.propellers.transforms};
    if (model.tilt) {
      const axis = new C.Cartesian3(...model.tilt.axis);
      const hinge = index => {
        const fromVertical = peer.pose?.tilt?.[index];
        return Number.isFinite(fromVertical) ? 90 - fromVertical : (model.front_tilt_default_deg ?? 0);
      };
      for (const [index, node] of model.tilt.nodes.entries()) {
        transforms[node] = {rotation: new C.CallbackProperty(() =>
          C.Quaternion.fromAxisAngle(axis, C.Math.toRadians(hinge(index))), false)};
      }
      for (const link of model.tilt.links ?? []) {
        const index = model.tilt.nodes.findIndex(node => node.endsWith('_' + (link.side ?? link.id[0])));
        if (index < 0 || !linkOffsets(link, 0)) continue;
        let tilt = NaN, offsets = null;
        const at = () => {
          const now = (90 - hinge(index)) * Math.PI / 180;
          if (now !== tilt) {tilt = now; offsets = linkOffsets(link, Math.min(Math.PI / 2, Math.max(0, now)));}
          return offsets;
        };
        for (const [node, part] of [[link.barrel_node, 'barrel'], [link.piston_node, 'piston']]) {
          transforms[node] = {
            translation: new C.CallbackProperty(() => C.Cartesian3.fromArray(at()[part].translation), false),
            rotation: new C.CallbackProperty(() => C.Quaternion.unpack(at()[part].rotation), false)};
        }
      }
    }
    for (const part of model.control_surfaces ?? []) {
      const axis = new C.Cartesian3(...part.axis);
      transforms[part.node] = {rotation: new C.CallbackProperty(() => C.Quaternion.fromAxisAngle(axis,
        C.Math.toRadians((peer.pose?.surfaces?.[part.channel] ?? 0) * part.sign)), false)};
    }
    peer.mount = model.model_yaw_offset_deg ? C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Z,
      C.Math.toRadians(model.model_yaw_offset_deg)) : null;
    peer.entity = this.viewer.entities.add({
      show: false,
      position: new C.CallbackProperty(() => peer.position, false),
      orientation: new C.CallbackProperty(() => peer.orientation, false),
      model: {uri: model.model_url, scale: model.visual_scale ?? 1, nodeTransformations: transforms,
        // The fill is another one after every change of the time of day or the weather (DroneScene.lightModels).
        imageBasedLightingFactor: new C.CallbackProperty(() => view.aircraftFill, false),
        customShader: peer.propellers.shader,
        minimumPixelSize: new C.CallbackProperty(() => model.minimum_pixel_size ?? (view.view === 'ground' ? 0 : 11), false),
        maximumScale: Math.max(3.5, model.visual_scale ?? 1), runAnimations: false, shadows: C.ShadowMode.DISABLED},
    });
    peer.plate = this.plates?.add(plateOptions(C, 'peer:' + row.id, row.nickname));
    peer.shadow = new AircraftShadow(C, this.viewer, {document: this.document});
    view.shadowMaskFor(model).then(mask => {
      if (!mask || peer.gone) return;
      peer.mask = mask;
      peer.shadow.setMask(mask);
      if (!mask.contact) return;
      peer.contact = new AircraftShadow(C, this.viewer, {document: this.document});
      peer.contact.setMask(mask.contact);
    });
    // The rotor sweeps, the gear and the cabin, as this aircraft's own rig (DroneScene.loadAirframeRig, selectPilotEye).
    peer.request = new AbortController();
    fetch(new URL('asset.json', new URL(model.model_url, this.document.baseURI)), {signal: peer.request.signal})
      .then(response => response.ok ? response.json() : null).then(asset => {
        if (peer.gone) return;
        peer.sweeps = asset?.flight_visual?.rotors?.nodes?.filter(part => part.blur_node) ?? null;
        const gear = asset?.flight_visual?.landing_gear;
        if (gear?.kind === 'wheels' || gear?.kind === 'skid') peer.gearSpec = gear;
        peer.cabin = asset?.cockpit ?? null;
        peer.gate = new GateScene(this.gateView(peer), peer.walks, [], {peer: true});
      }).catch(() => { /* solid blades, still struts and an empty cabin until the rig arrives */ });
    this.peers.set(row.id, peer);
    return peer;
  }

  // The flight room as the deck scene of this aircraft sees it: this screen's decks, that pilot's aircraft and cabin.
  gateView(peer) {
    const {C, view, viewer} = this;
    return {C, map: viewer, view: 'chase', site: view.site, model: peer.model, gearSpec: peer.gearSpec, gateProfile: peer.cabin,
      dronePosition: peer.position, vertiports: view.vertiports, droneModel: () => this.modelOf(peer),
      toWorld: (north, east, up) => view.toWorld(north, east, up),
      get decks() {return view.decks ?? [];}, get frameHeight() {return view.frameHeight;}};
  }

  modelOf(peer) {
    const known = peer.primitive;
    if (known && !known.isDestroyed?.() && known.id === peer.entity && known.ready) return known;
    const primitives = this.viewer.scene.primitives;
    for (let index = 0; index < primitives.length; index++) {
      const primitive = primitives.get(index);
      if (primitive.id === peer.entity) return (peer.primitive = primitive).ready ? primitive : null;
    }
    return null;
  }

  // The struts, wheels, steering, lamps and wiper of this frame, by the rig that moves this pilot's own (gear_pose.js).
  // Returns how high the body stands over the surface: on the ground on the struts as drawn here, so the wheels touch it.
  settle(peer, pose, dt) {
    const {model, gearSpec: spec} = peer, primitive = spec && this.modelOf(peer), scale = model.visual_scale ?? 1;
    if (!primitive) return pose.body_m;
    if (peer.gearModel !== primitive) {
      peer.gearModel = primitive;
      const rig = new GearPose(this.C, spec, scale);
      peer.rig = rig.attach(primitive) ? rig : null;
      peer.motion = {};
    }
    if (!peer.rig) return pose.body_m;
    const stands = model.clearance_m + (pose.carrier?.lift_m ?? 0);
    const input = gearInput(peer.motion, {dt, airborne: !pose.grounded, height_m: 0, x: pose.north_m, y: pose.east_m, z: 0,
      heading_rad: pose.heading_deg * Math.PI / 180});
    const share = legShare(spec, scale, stands - pose.body_m);
    setSwitches(peer.rig.lamps, pose.lamps);
    // The touchdown is already in how far that pilot's struts gave way.
    const drop = peer.rig.update(dt, {...input, touchdown: false, light: input.wow ? Math.abs(input.speed_mps) > .4 : LIT_PHASES.has(pose.phase),
      loads: Object.fromEntries(spec.legs.map(leg => [leg.name, share]))});
    return pose.grounded ? stands - drop * scale : pose.body_m;
  }

  // Each frame of the picture they are drawn in, once its camera is set.
  render(time, seconds = 0, now = performance.now()) {
    const dt = this.renderedAt === null ? 0 : Math.min(.25, Math.max(0, (time - this.renderedAt) / 1000));
    this.renderedAt = time;
    const {C, view} = this;
    this.carriersOut.clear();
    let near = null, reach = NEAR_M;
    for (const peer of this.peers.values()) {
      const pose = peer.track.at(now);
      if (!pose) continue;
      peer.pose = pose;
      peer.lift = view.decks ? view.aircraftLiftAt(pose) : view.liftAt(pose.north_m, pose.east_m);
      peer.body_m = this.settle(peer, pose, dt);
      C.Cartesian3.clone(view.flatWorld(pose.north_m, pose.east_m, peer.body_m + peer.lift), peer.position);
      const angles = view.bodyAngles(pose);
      C.Transforms.headingPitchRollQuaternion(peer.position, angles, undefined, undefined, peer.orientation);
      C.Matrix4.fromRotationTranslation(C.Matrix3.fromQuaternion(peer.orientation, peer.body), peer.position, peer.frame);
      if (peer.mount) C.Quaternion.multiply(peer.orientation, peer.mount, peer.orientation);
      peer.entity.show = true;
      if (peer.sweeps?.length) {
        const primitive = this.modelOf(peer);
        if (primitive && primitive !== peer.sweepModel) {
          peer.propellers.attachSweeps(primitive, peer.sweeps, C.Matrix4.IDENTITY);
          peer.sweepModel = primitive;
        }
      }
      peer.propellers.advance(pose.rpm, dt, false, 1, pose);
      const coating=showSnow(peer.propellers,peer.propellers.shader,pose.t/1000,
        this.viewer.scene?.aerodtAtmosphere?.shown??this.view.sky?.parameters,pose,undefined,peer.model.id);
      if(coating?.visible)shedSnow(C,this.viewer.scene,this.modelOf(peer),coating,peer.model.id);
      const hands = peer.propellers.shader?.uniforms?.u_kp2Hands?.value;
      if (hands) [hands.x, hands.y, hands.z, hands.w] = pose.hands?.length === 4 ? pose.hands : [0, 0, 0, 0];
      if (peer.plate) {
        const status = peerStatus(pose);
        peer.plate.text = status ? peer.row.nickname + '\n' + status : peer.row.nickname;
        peer.plate.position = view.flatWorld(pose.north_m, pose.east_m,
          peer.body_m + peer.lift + plateRise(peer.model.span_m));
        peer.plate.show = this.names !== false;
      }
      this.castShadow(peer, angles);
      this.showDeck(peer, pose, seconds);
      const away = C.Cartesian3.distance(this.viewer.camera.positionWC, peer.position);
      if (away < reach) {near = peer; reach = away;}
    }
    this.nearest = near;
    this.blowDown(near);
  }

  // The glow of the lamps and the lit pool on the deck, for the nearest: the picture's light pass has one place beside
  // this pilot's own aircraft. A handheld page does without a second.
  light(air, now) {
    const peer = this.nearest, model = peer && this.modelOf(peer), lit = model && air.active && !handheld();
    // The pass reads the nose off the first column: the flight's own frame, not the entity's, turned onto its mount.
    if (lit) {
      const drawn = peer.lamps ??= {model: {modelMatrix: peer.frame, ready: true}};
      drawn.gear = peer.rig;
      drawn.gearSpec = peer.gearSpec; // may arrive after the model
      Object.assign(drawn.model, {show: model.show, scale: model.scale, customShader: model.customShader});
    }
    const weather = air.shown ?? air.parameters;
    air.peerLamps?.update(lit ? peer.lamps : null, air.scene.camera, weather?.tones?.daylight ?? 1, now, weather?.precipitation);
  }

  // The air under the rotors (rotor_wash.js), for the nearest of them that is close over the deck, and as this pilot's own
  // not from the seat, in the camera's picture or where motion is kept low.
  blowDown(peer) {
    const {C, view} = this, pose = peer?.pose, model = peer && this.modelOf(peer);
    const shown = model && this.plates && peer.sweeps?.length && pose.thrust?.some(v => v > 0) &&
      !view.reducedMotion && !view.preparing && view.view !== 'fpv' && view.view !== 'pilot';
    if (!shown) {this.wash?.update(null); return;}
    const wash = this.wash ??= new RotorWash(C, this.viewer.scene), f = view.frame, seconds = pose.t / 1000;
    const [east, north, up] = [0, 4, 8].map(k => ({x: f[k], y: f[k + 1], z: f[k + 2]}));
    const names = peer.model.propellers.map(part => part.node);
    wash.update(drawnWash(C, {model, rotors: peer.rotors ??= {spinning: peer.sweeps}, position: peer.position, east, north, up,
      height: peer.body_m, carried: name => pose.thrust[names.indexOf(name)], wind: windNed(view.pose?.vdt?.wind ?? view.wind),
      travel: wash.travel(model, peer.position, north, east, seconds)}), seconds,
    (n, e, z) => view.flatWorld(pose.north_m + n, pose.east_m + e, peer.lift + z));
  }

  // The aircraft's outline carried along this screen's light onto this screen's ground (DroneScene.castShadow).
  castShadow(peer, angles) {
    const {C, view} = this, mask = peer.mask, light = view.shadowLight, pose = peer.pose;
    if (!mask || !light) {peer.shadow.hide(); peer.contact?.hide(); return;}
    const body = C.Matrix3.fromHeadingPitchRoll(angles, this.body);
    if (mask.mountDeg) C.Matrix3.multiply(body, C.Matrix3.fromRotationZ(C.Math.toRadians(mask.mountDeg)), body);
    const forward = [body[0], body[1], body[2]], left = [body[3], body[4], body[5]];
    const shade = peer.contact ? contactGain(pose.grounded ? 0 : pose.body_m - peer.model.clearance_m) * contactShade(light) : 0;
    if (shade > 0) {
      contactOnGround(mask.contact, {forward, left, east: pose.east_m, north: pose.north_m,
        up: peer.lift + view.shadowLiftAt(pose.north_m, pose.east_m)}, this.local);
      peer.contact.place(C.Matrix4.multiplyTransformation(view.frame, this.local, peer.contactMatrix), .8, shade);
    } else peer.contact?.hide();
    const [ahead, aside] = mask.centreM, above = mask.heightM;
    const figure = {forward, left, at: [
      pose.east_m + forward[0] * ahead + left[0] * aside + body[6] * above,
      pose.north_m + forward[1] * ahead + left[1] * aside + body[7] * above,
      peer.body_m + peer.lift + forward[2] * ahead + left[2] * aside + body[8] * above]};
    const ground = (east, north) => {
      const z = view.decks ? view.surfaceOffset(north, east, false) : 0;
      if (Number.isFinite(z)) peer.groundZ = z;
      return peer.groundZ ?? 0;
    };
    let cast = castOnGround(figure, light.vector, {point: [figure.at[0], figure.at[1], ground(figure.at[0], figure.at[1])], normal: [0, 0, 1]});
    if (cast) cast = castOnGround(figure, light.vector, {point: [cast.centre[0], cast.centre[1], ground(cast.centre[0], cast.centre[1])], normal: [0, 0, 1]});
    if (!cast) {peer.shadow.hide(); return;}
    const {forward: along, left: across, centre} = cast;
    const area = Math.hypot(along[1] * across[2] - along[2] * across[1], along[2] * across[0] - along[0] * across[2],
      along[0] * across[1] - along[1] * across[0]);
    if (!(area > 1e-3)) {peer.shadow.hide(); return;}
    const m = this.local, side = mask.extentM, lift = view.shadowLiftAt(centre[1], centre[0]);
    m[0] = along[0] * side; m[1] = along[1] * side; m[2] = along[2] * side;
    m[4] = across[0] * side; m[5] = across[1] * side; m[6] = across[2] * side;
    m[8] = 0; m[9] = 0; m[10] = 1;
    m[12] = centre[0]; m[13] = centre[1]; m[14] = centre[2] + lift;
    C.Matrix4.multiplyTransformation(view.frame, m, peer.shadowMatrix);
    const {level, gain} = softness(cast.distance, mask, light);
    peer.shadow.place(peer.shadowMatrix, level, light.darkness * gain);
  }

  // Who gets on and off, the doors, the charging lead and the carrier, by the scene that shows this pilot's own. A
  // carrier out of its bay goes under that pilot's aircraft; this screen's own unit in that bay steps aside.
  showDeck(peer, pose, seconds) {
    const unit = pose.carrier && pose.carrier.phase !== 'parked' ? pose.carrier : null;
    if (unit) this.carriersOut.add(unit.equipment);
    if (!peer.gate) return;
    if (!peer.gate.people && Object.keys(peer.walks).length) peer.gate.loadPeople();
    peer.gate.update({north_m: pose.north_m, east_m: pose.east_m, heading_deg: pose.heading_deg, time_s: seconds,
      ground_service: {...pose.service, stage: pose.stage, start_s: seconds - (pose.service?.elapsed_s ?? 0),
        carrier: unit && {...unit, equipment: 'peer:' + peer.id + ':' + unit.equipment}}});
  }

  remove(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.gone = true;
    if (this.nearest === peer) this.nearest = null;
    peer.request.abort();
    peer.gate?.destroy();
    this.viewer.entities.remove(peer.entity);
    if (peer.plate) this.plates.remove(peer.plate);
    peer.shadow.destroy();
    peer.contact?.destroy();
    peer.propellers.destroy();
    this.peers.delete(id);
  }

  destroy() {
    this.onboard?.destroy();
    this.onboard = null;
    for (const id of [...this.peers.keys()]) this.remove(id);
    this.wash?.destroy();
    if (this.plates) dropPlates(this.view, this.plates);
    this.carriersOut.clear();
  }
}
