// 동시 접속 비행: the other pilots' aircraft in this flight room (2026-12-17).
//
// Each pilot flies their own flight; the room passes on where each drawn aircraft is (together_link.js). Here those
// poses are drawn in this screen's own scene, so under this screen's own light, time of day, weather look and quality:
// nothing of the other screens' settings arrives. Each aircraft is drawn as this one is: its model and exterior,
// rotors made the same way (DroneScene.propellersFor), its tilt, its shadow on this screen's ground, a one-line
// nameplate (entity_nameplates.js) with the pilot's nickname and what they are doing, and their KADA carrier while it
// is out of its bay. A pose is drawn a little behind the newest report, between two known ones, never guessed ahead.
import {NameplateCollection} from '/visualization/entity_nameplates.js';
import {SkidCarrier} from '/visualization/skid_carrier.js';
import {linkOffsets} from '/visualization/rotor_linkage.js';
import {AircraftShadow, castOnGround, softness} from '/visualization/drone_shadow.js';

export const DELAY_MS = 200;
const KEEP_MS = 2000;
const PLATE_RISE_M = 1.2;

const GROUND_WORDS = {
  gate: '지상 대기', boarding: '탑승 중', boarded: '탑승 완료', taxi_out: '지상 이동 (출발)', departure: '이륙 준비',
  taxi_in: '지상 이동 (도착)', unload: '지상 대기', alighting: '하차 중', service: '지상 지원', charging: '충전 중',
  requested: '충전 중', charged: '충전 완료', settling: '착륙', arrival: '착륙', away: '착륙',
};
const CARRIER_WORDS = {
  approach: 'KADA 장비 접근', engage: '스키드 결합', secured: '스키드 체결', lift: '기체 인양', loaded: 'KADA 지상 이송',
  lower: '기체 내림', release: '스키드 분리', clear: 'KADA 장비 복귀',
};

// What a pilot is doing, in the words the operations map uses for an aircraft.
export function peerStatus(pose) {
  if (!pose) return '';
  if (pose.stage === 'carrier' && pose.carrier && CARRIER_WORDS[pose.carrier.phase]) return CARRIER_WORDS[pose.carrier.phase];
  if (pose.stage && pose.stage !== 'air' && GROUND_WORDS[pose.stage]) return GROUND_WORDS[pose.stage];
  return pose.grounded ? '지상 대기' : '비행 중';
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
  for (const key of ['tilt', 'rpm']) {
    const from = a[key] ?? [], to = b[key] ?? [];
    pose[key] = to.map((value, i) => Number.isFinite(from[i]) ? lerp(from[i], value, f) : value);
  }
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
  // `view` is the flight room's DroneScene; `modelFor(id, exterior)` the aircraft as the catalogue draws it.
  constructor(view, modelFor, {document = globalThis.document} = {}) {
    const C = this.C = view.C;
    Object.assign(this, {view, modelFor, document});
    this.peers = new Map();
    this.plates = new NameplateCollection(C, {scene: view.map.scene, document});
    view.map.scene.primitives.add(this.plates.billboards);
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
      if (!peer) {
        peer = this.add(row);
        if (!peer) continue;
      }
      if (row.pose) peer.track.push(row.pose, now);
    }
    for (const id of [...this.peers.keys()]) if (!here.has(id)) this.remove(id);
  }

  add(row) {
    const model = this.modelFor(row.model, row.exterior);
    if (!model?.model_url) return null;
    const {C, view} = this;
    const peer = {id: row.id, row, model, track: new PoseTrack(), pose: null, lift: 0,
      position: new C.Cartesian3(), orientation: new C.Quaternion(), shadowMatrix: new C.Matrix4()};
    peer.propellers = view.propellersFor(model, () => this.modelOf(peer));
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
    peer.mount = model.model_yaw_offset_deg ? C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Z,
      C.Math.toRadians(model.model_yaw_offset_deg)) : null;
    peer.entity = view.map.entities.add({
      show: false,
      position: new C.CallbackProperty(() => peer.position, false),
      orientation: new C.CallbackProperty(() => peer.orientation, false),
      model: {uri: model.model_url, scale: model.visual_scale ?? 1, nodeTransformations: transforms,
        imageBasedLightingFactor: view.aircraftFill,
        customShader: model.aam_practice && !model.aam_rotors && !model.rotor_optics ? undefined : peer.propellers.shader,
        minimumPixelSize: new C.CallbackProperty(() => model.minimum_pixel_size ?? (view.view === 'ground' ? 0 : 11), false),
        maximumScale: Math.max(3.5, model.visual_scale ?? 1), runAnimations: false, shadows: C.ShadowMode.DISABLED},
    });
    peer.plate = this.plates.add({id: 'peer:' + row.id, text: row.nickname, show: false,
      pixelOffset: new C.Cartesian2(0, -6), disableDepthTestDistance: Number.POSITIVE_INFINITY});
    peer.shadow = new AircraftShadow(C, view.map, {document: this.document});
    view.shadowMaskFor(model).then(mask => {
      if (mask && !peer.gone) {peer.mask = mask; peer.shadow.setMask(mask);}
    });
    // The rotor sweeps and the gear the carrier fits, as this aircraft's own rig (DroneScene.loadAirframeRig).
    peer.rig = new AbortController();
    fetch(new URL('asset.json', new URL(model.model_url, this.document.baseURI)), {signal: peer.rig.signal})
      .then(response => response.ok ? response.json() : null).then(asset => {
        if (peer.gone) return;
        peer.sweeps = asset?.flight_visual?.rotors?.nodes?.filter(part => part.blur_node) ?? null;
        const gear = asset?.flight_visual?.landing_gear;
        if (gear?.kind === 'wheels' || gear?.kind === 'skid') peer.gear = gear;
      }).catch(() => { /* solid blades and no carrier fit until the rig arrives */ });
    this.peers.set(row.id, peer);
    return peer;
  }

  modelOf(peer) {
    const known = peer.primitive;
    if (known && !known.isDestroyed?.() && known.id === peer.entity && known.ready) return known;
    const primitives = this.view.map.scene.primitives;
    for (let index = 0; index < primitives.length; index++) {
      const primitive = primitives.get(index);
      if (primitive.id === peer.entity) return (peer.primitive = primitive).ready ? primitive : null;
    }
    return null;
  }

  // Each frame of the ground, chase or cockpit picture, once its camera is set.
  render(time, seconds = 0, now = performance.now()) {
    const dt = this.renderedAt === null ? 0 : Math.min(.25, Math.max(0, (time - this.renderedAt) / 1000));
    this.renderedAt = time;
    const {C, view} = this;
    this.carriersOut.clear();
    for (const peer of this.peers.values()) {
      const pose = peer.track.at(now);
      if (!pose) continue;
      peer.pose = pose;
      peer.lift = view.decks ? view.aircraftLiftAt(pose) : view.liftAt(pose.north_m, pose.east_m);
      C.Cartesian3.clone(view.flatWorld(pose.north_m, pose.east_m, pose.body_m + peer.lift), peer.position);
      const angles = view.bodyAngles(pose);
      C.Transforms.headingPitchRollQuaternion(peer.position, angles, undefined, undefined, peer.orientation);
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
      const status = peerStatus(pose);
      peer.plate.text = status ? peer.row.nickname + '\n' + status : peer.row.nickname;
      peer.plate.position = view.flatWorld(pose.north_m, pose.east_m,
        pose.body_m + peer.lift + (peer.model.span_m ?? 8) * .32 + PLATE_RISE_M);
      peer.plate.show = true;
      this.castShadow(peer, angles);
      this.showCarrier(peer, pose, seconds);
    }
  }

  // The aircraft's outline carried along this screen's light onto this screen's ground (DroneScene.castShadow).
  castShadow(peer, angles) {
    const {C, view} = this, mask = peer.mask, light = view.shadowLight, pose = peer.pose;
    if (!mask || !light) {peer.shadow.hide(); return;}
    const body = C.Matrix3.fromHeadingPitchRoll(angles, this.body);
    if (mask.mountDeg) C.Matrix3.multiply(body, C.Matrix3.fromRotationZ(C.Math.toRadians(mask.mountDeg)), body);
    const forward = [body[0], body[1], body[2]], left = [body[3], body[4], body[5]];
    const [ahead, aside] = mask.centreM, above = mask.heightM;
    const figure = {forward, left, at: [
      pose.east_m + forward[0] * ahead + left[0] * aside + body[6] * above,
      pose.north_m + forward[1] * ahead + left[1] * aside + body[7] * above,
      pose.body_m + peer.lift + forward[2] * ahead + left[2] * aside + body[8] * above]};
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

  // A carrier out of its bay goes under the pilot's aircraft; this screen's own unit in that bay steps aside.
  showCarrier(peer, pose, seconds) {
    const unit = pose.carrier;
    if (!unit || unit.phase === 'parked') {peer.carrier?.update(null); return;}
    this.carriersOut.add(unit.equipment);
    peer.carrier ??= new SkidCarrier(this.C, this.view.map.scene);
    const deck = this.view.toWorld(pose.north_m + unit.north_m, pose.east_m + unit.east_m, 0);
    const alignment = Math.max(0, 1 - Math.hypot(unit.north_m, unit.east_m) / 7);
    peer.carrier.update({...unit, equipment: 'peer:' + peer.id + ':' + unit.equipment, north_m: 0, east_m: 0, alignment},
      deck, peer.gear, peer.model.visual_scale, null, 'kp2a_skid', seconds);
  }

  remove(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.gone = true;
    peer.rig.abort();
    this.view.map.entities.remove(peer.entity);
    this.plates.remove(peer.plate);
    peer.shadow.destroy();
    peer.carrier?.destroy();
    peer.propellers.destroy();
    this.peers.delete(id);
  }

  destroy() {
    for (const id of [...this.peers.keys()]) this.remove(id);
    this.plates.destroy();
    if (!this.view.map.scene.isDestroyed?.()) this.view.map.scene.primitives.remove(this.plates.billboards);
    this.carriersOut.clear();
  }
}
