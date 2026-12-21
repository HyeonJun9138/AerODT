import * as T from 'three';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';

const phases = {
  departure: ['이륙 중', 'Taking off'],
  cruise: ['순항 중', 'Cruising'],
  approach: ['접근 중', 'Approach'],
  approach_high: ['고고도 접근', 'High approach'],
  ready: ['착륙 준비', 'Landing ready'],
  holding: ['착륙 보류', 'Landing hold'],
  aligning: ['지점 정렬', 'Aligning'],
  descending: ['하강 중', 'Descending'],
  landed: ['착륙 완료', 'Landed'],
  aborted: ['착륙 중단', 'Landing aborted'],
};
const alerts = {
  person: {warning: ['보행자 접근 위험', 'Pedestrian approach warning'], caution: ['보행자 접근 주의', 'Pedestrian approaching']},
  bird: {warning: ['새 접근 위험', 'Bird approach warning'], caution: ['새 접근 주의', 'Bird approaching']},
  motion: {warning: ['이륙 방향 움직임', 'Movement in departure path']},
};
const severity = {warning: 2, caution: 1, info: 0};
const directions = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
const photoSize = 320;
const padClearance = .14;
const maximumChevrons = 7;
const clampUnit = value => Math.max(0, Math.min(1, value));
const inImage = value => Number.isFinite(value) && value >= 0 && value <= 1;
const point3 = point => point?.length === 3 && [point[0], point[1], point[2]].every(Number.isFinite);
const hasCoordinates = point => Number.isFinite(point?.north_m) && Number.isFinite(point?.east_m);
const terminal = phase => phase === 'landed' || phase === 'aborted';
const metric = value => Number.isFinite(value) ? value : Number.MAX_VALUE;
const distance3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function displayedGuide(report) {
  if (!report || report.stale || report.phase === 'aborted') return null;
  const {guide, target} = report;
  // An explicit null lets the caller keep optical selection available during non-approach phases.
  if (guide !== undefined) return hasCoordinates(guide) ? guide : null;
  return hasCoordinates(target) ? {...target, verified: true} : null;
}

function makeNode(document, tag, className, label) {
  const node = document.createElement(tag);
  node.className = className;
  if (tag === 'button') node.type = 'button';
  if (label) node.textContent = label;
  return node;
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function setStyle(node, name, value) {
  if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
}

function makeTrajectoryGeometry(segments) {
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(new Float32Array(segments * 6));
  geometry.getAttribute('instanceStart').data.setUsage(T.DynamicDrawUsage);
  const distances = new T.InstancedInterleavedBuffer(new Float32Array(segments * 2), 2, 1).setUsage(T.DynamicDrawUsage);
  geometry.setAttribute('instanceDistanceStart', new T.InterleavedBufferAttribute(distances, 1, 0));
  geometry.setAttribute('instanceDistanceEnd', new T.InterleavedBufferAttribute(distances, 1, 1));
  return geometry;
}

function updateTrajectory(line, path) {
  const capacity = path.length - 1;
  if (capacity > line.geometry.getAttribute('instanceStart').count) {
    line.geometry.dispose();
    line.geometry = makeTrajectoryGeometry(capacity);
  }
  const positions = line.geometry.getAttribute('instanceStart').data;
  const distances = line.geometry.getAttribute('instanceDistanceStart').data;
  let length = 0;
  let count = 0;
  for (let i = 0; i < capacity; i++) {
    const start = path[i], end = path[i + 1];
    const segment = distance3(start, end);
    if (segment < .001) continue;
    positions.array.set(start, count * 6);
    positions.array.set(end, count * 6 + 3);
    distances.array[count * 2] = length;
    length += segment;
    distances.array[count * 2 + 1] = length;
    count++;
  }
  line.geometry.instanceCount = count;
  positions.needsUpdate = true;
  distances.needsUpdate = true;
}

function sceneLine(name, geometry, material, order) {
  const line = new LineSegments2(geometry, material);
  line.name = name;
  line.frustumCulled = false;
  line.renderOrder = order;
  line.visible = false;
  return line;
}

function updateChevrons(line, start, end, length) {
  const count = length < 1.5 ? 0 : T.MathUtils.clamp(Math.round(length / 2.7), 1, maximumChevrons);
  line.visible = count > 0;
  if (!count) return;
  const direction = new T.Vector3().fromArray(end).sub(new T.Vector3().fromArray(start)).divideScalar(length);
  const side = new T.Vector3(-direction.z, 0, direction.x);
  if (side.lengthSq() < .06) side.set(direction.y, -direction.x, 0);
  const size = T.MathUtils.clamp(length / (count + 1) * .62, .34, 2.1);
  side.setLength(size * .57);
  const tip = new T.Vector3(), tail = new T.Vector3(), wing = new T.Vector3();
  const positions = line.geometry.getAttribute('instanceStart').data;
  for (let i = 0; i < count; i++) {
    const index = i * 12;
    tip.fromArray(start).addScaledVector(direction, length * (i + 1) / (count + 1));
    tail.copy(tip).addScaledVector(direction, -size);
    wing.copy(tail).add(side).toArray(positions.array, index);
    tip.toArray(positions.array, index + 3);
    tip.toArray(positions.array, index + 6);
    wing.copy(tail).sub(side).toArray(positions.array, index + 9);
  }
  line.geometry.instanceCount = count * 2;
  positions.needsUpdate = true;
}

function sceneGuides(host) {
  const style = host.ownerDocument.defaultView.getComputedStyle(host);
  const ink = token => style.getPropertyValue('--adt-flight-' + token).trim();
  const pathMaterial = (token, linewidth, opacity, dashSize = 0, gapSize = .23) => new LineMaterial({
    color: ink(token), linewidth, opacity, transparent: true, depthWrite: false,
    dashed: dashSize > 0, dashSize, gapSize, toneMapped: false,
  });
  const materials = {
    warning: pathMaterial('danger', 2.8, .98, .48),
    caution: pathMaterial('caution', 2.5, .94, .48),
    info: pathMaterial('text-2', 1.8, .68, .48),
  };

  const world = new T.Group();
  world.name = 'landing-assist';
  const route = makeTrajectoryGeometry(1);
  const outline = sceneLine('landing-approach-outline', route, pathMaterial('ground', 7, .82), 1);
  const approach = sceneLine('landing-approach-line', route, pathMaterial('accent', 3.5, .96), 2);
  const chevrons = sceneLine('landing-approach-chevrons', makeTrajectoryGeometry(maximumChevrons * 2),
    pathMaterial('focus', 3, 1), 3);
  const drop = sceneLine('landing-pad-projection', makeTrajectoryGeometry(1), pathMaterial('focus', 2, .78, .55, .38), 2);

  const target = new T.Group();
  target.name = 'landing-target';
  target.rotation.x = -Math.PI / 2;
  target.visible = false;
  const targetMaterial = (token, opacity) => new T.MeshBasicMaterial({
    color: ink(token), opacity, transparent: true, depthWrite: false, toneMapped: false,
  });
  const targetInk = targetMaterial('focus', 1), backing = targetMaterial('ground', .86);
  const surface = (geometry, material, order) => {
    const mesh = new T.Mesh(geometry, material);
    mesh.renderOrder = order;
    target.add(mesh);
    return mesh;
  };
  surface(new T.RingGeometry(.69, 1.1, 48), backing, 4);
  surface(new T.RingGeometry(.79, 1, 48), targetInk, 5);
  surface(new T.CircleGeometry(.21, 20), backing, 4);
  surface(new T.CircleGeometry(.115, 20), targetInk, 5);
  const tickGeometry = new T.PlaneGeometry(.25, .08);
  for (let side = 0; side < 4; side++) {
    const tick = surface(tickGeometry, targetInk, 5);
    const angle = side * Math.PI / 2;
    tick.position.set(1.11 * Math.cos(angle), 1.11 * Math.sin(angle), 0);
    tick.rotation.z = angle;
  }
  world.add(outline, approach, chevrons, drop, target);
  return {world, target, targetInk, outline, approach, chevrons, drop, materials};
}

export class LandingOverlay {
  constructor(host, text, {onSelectPoint, onSelectMarker, onArm} = {}) {
    this.text = text;
    this.host = host;
    this.sequence = null;
    this.paths = new Map();
    this.localToView = new T.Matrix4();
    this.projection = new T.Vector3();
    const node = (tag, name, label) => makeNode(host.ownerDocument, tag, name, label);
    this.element = node('div', 'street-landing');
    this.edges = Array.from({length: 3}, () => {
      const edge = node('div', 'street-landing-edge');
      edge.setAttribute('aria-hidden', 'true');
      this.element.append(edge);
      return edge;
    });
    this.hazard = node('div', 'street-landing-hazard adt-chip');
    this.hazard.setAttribute('role', 'status');
    this.hazardMessage = node('span', 'street-landing-hazard-message');
    this.hazardDistance = node('span', 'street-landing-hazard-distance');
    this.hazardDistance.setAttribute('aria-hidden', 'true');
    this.hazard.append(this.hazardMessage, this.hazardDistance);

    const label = text('하방 카메라', 'Down camera');
    const camera = node('div', 'street-landing-camera');
    const header = node('div', 'street-landing-camera-head');
    this.cameraLive = node('span', 'street-landing-camera-live');
    header.append(node('span', 'street-landing-camera-name', label), this.cameraLive);

    this.image = node('button', 'street-landing-image');
    this.image.setAttribute('aria-label', text('영상에서 착륙 지점 선택, 방향키로 이동', 'Select a landing point in the image, use arrow keys to move'));
    this.image.title = text('영상에서 착륙 지점 선택', 'Select a landing point in the image');
    this.canvas = node('canvas', 'street-landing-photo');
    this.canvas.width = this.canvas.height = photoSize;
    this.canvas.setAttribute('aria-hidden', 'true');
    this.context = this.canvas.getContext('2d', {alpha: false});
    this.waiting = node('span', 'street-landing-waiting', text('영상 대기', 'Waiting for image'));
    this.waiting.setAttribute('aria-hidden', 'true');
    this.boresight = node('i', 'street-landing-boresight');
    this.boresight.setAttribute('aria-hidden', 'true');
    this.photoLine = node('i', 'street-landing-photo-line');
    this.photoLine.setAttribute('aria-hidden', 'true');
    this.aim = node('i', 'street-landing-aim');
    this.aim.setAttribute('aria-hidden', 'true');
    this.photoTarget = node('i', 'street-landing-photo-target');
    this.photoTarget.setAttribute('aria-hidden', 'true');
    this.image.append(this.canvas, this.boresight, this.photoLine, this.aim, this.photoTarget, this.waiting);
    this.image.onclick = event => {
      if (this.image.disabled) return;
      if (event.detail === 0) {
        onSelectPoint?.({u: this.aimU, v: this.aimV, sequence: this.sequence});
        return;
      }
      const box = this.canvas.getBoundingClientRect();
      const u = (event.clientX - box.left) / box.width;
      const v = (event.clientY - box.top) / box.height;
      if (inImage(u) && inImage(v)) onSelectPoint?.({u, v, sequence: this.sequence});
    };
    this.image.onkeydown = event => {
      const direction = directions[event.key];
      if (!direction || this.image.disabled) return;
      event.preventDefault();
      const step = event.shiftKey ? .01 : .05;
      this.moveAim(this.aimU + direction[0] * step, this.aimV + direction[1] * step);
    };

    const choices = node('div', 'street-landing-markers adt-seg');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', text('착륙 표식 선택', 'Landing marker selection'));
    this.markers = new Map([
      ['H', text('H 표식 선택', 'Select H marker')],
      ['V', text('V 표식 선택', 'Select V marker')],
      ['AUTO', text('착륙 표식 자동 선택', 'Select a landing marker automatically')],
    ].map(([source, description]) => {
      const button = node('button', 'street-landing-marker', source);
      button.title = description;
      button.setAttribute('aria-label', description);
      button.onclick = () => {if (!button.disabled) onSelectMarker?.(source);};
      choices.append(button);
      return [source, button];
    }));
    this.arm = node('button', 'street-landing-arm adt-btn adt-btn--s adt-btn--primary');
    this.arm.onclick = () => {if (!this.arm.disabled) onArm?.(!this.report?.armed);};
    const readout = node('div', 'street-landing-readout');
    this.phase = node('span', 'street-landing-phase');
    this.phase.setAttribute('role', 'status');
    this.guideStatus = node('span', 'street-landing-guide-status');
    this.offset = node('span', 'street-landing-offset');
    this.offset.title = text('유도 지점까지 수평 거리', 'Horizontal distance to the guide point');
    readout.append(this.phase, this.offset, this.guideStatus);
    camera.append(header, this.image, readout, choices, this.arm);
    this.element.append(this.hazard, camera);
    host.append(this.element);
    this.clear();
  }

  moveAim(u, v) {
    this.aimU = clampUnit(u);
    this.aimV = clampUnit(v);
    setStyle(this.aim, '--landing-u', `${this.aimU * 100}%`);
    setStyle(this.aim, '--landing-v', `${this.aimV * 100}%`);
  }

  photo(bitmap, sequence) {
    if (!bitmap) return false;
    try {
      if (this.disposed || !Number.isSafeInteger(sequence) || sequence < 0 ||
          (this.sequence !== null && sequence <= this.sequence) || !bitmap.width || !bitmap.height) return false;
      this.context.drawImage(bitmap, 0, 0, photoSize, photoSize);
      this.sequence = sequence;
      this.refreshPhoto();
      return true;
    } finally {
      bitmap.close?.();
    }
  }

  refreshPhoto() {
    const hasImage = this.sequence !== null;
    const live = hasImage && !!this.report && !this.report.stale && this.report.cameraLive !== false && !terminal(this.report.phase);
    this.cameraLive.hidden = !hasImage;
    this.cameraLive.dataset.state = this.image.dataset.state = live ? 'live' : hasImage ? 'last' : 'waiting';
    setText(this.cameraLive, live ? this.text('실시간', 'Live') : this.text('마지막 영상', 'Last frame'));
    this.image.disabled = !live || !this.selectable;
    this.canvas.hidden = this.boresight.hidden = !hasImage;
    this.aim.hidden = this.image.disabled;
    this.waiting.hidden = hasImage;
    const target = this.report?.target;
    const visible = live && target?.sequence === this.sequence && inImage(target.u) && inImage(target.v);
    this.photoTarget.hidden = this.photoLine.hidden = !visible;
    if (visible) {
      setStyle(this.photoTarget, '--landing-u', `${target.u * 100}%`);
      setStyle(this.photoTarget, '--landing-v', `${target.v * 100}%`);
      const x = target.u - .5, y = target.v - .5;
      setStyle(this.photoLine, '--landing-photo-length', `${Math.hypot(x, y) * 100}%`);
      setStyle(this.photoLine, '--landing-photo-angle', `${Math.atan2(y, x)}rad`);
    }
    const guide = this.guide;
    this.guideStatus.hidden = !guide;
    if (guide) {
      const source = guide.source === 'point' ? this.text('지정 지점', 'Selected point') : guide.source;
      const state = guide.verified ? visible ? this.text('착륙점 포착', 'Target in view') :
        this.text('착륙점 확인', 'Target confirmed') : this.text('접근 유도', 'Approach guide');
      setText(this.guideStatus, source ? `${state}, ${source}` : state);
    }
  }

  present(report, scene) {
    if (this.disposed) return;
    const changed = this.report !== report;
    const fresh = report && !report.stale;
    const threatSource = fresh && report.threats?.length ? report.threats : null;
    const threatsChanged = this.threatSource !== threatSource;
    this.report = report;
    if (changed) {
      this.guide = displayedGuide(report);
      const armed = !!report?.armed;
      this.selectable = !!fresh && !armed && report.selectable !== false && report.phase !== 'landed';
      const selection = report?.selection ?? report?.target?.source ?? 'AUTO';
      for (const [source, button] of this.markers) {
        const pressed = String(selection === source);
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
        button.disabled = !this.selectable;
      }
      this.arm.disabled = !armed && !(fresh && (report.can_arm ??
        (report.target && (!report.phase || report.phase === 'ready' || report.phase === 'holding'))));
      this.arm.dataset.armed = String(armed);
      setText(this.arm, armed ? this.text('자동 착륙 취소', 'Cancel auto land') : this.text('자동 착륙', 'Auto land'));
      const held = report?.phase === 'departure' ? ['이륙 보류', 'Takeoff hold'] : phases.holding;
      const phase = report?.stale ? ['관측 지연', 'Observations delayed'] :
        report?.hold ? held : report?.targetPending && report.phase === 'holding' ?
          ['착륙점 재확인', 'Reacquiring target'] : phases[report?.phase] ?? ['대기', 'Waiting'];
      this.phase.dataset.hold = String(!!(report?.hold || report?.stale || report?.phase === 'holding'));
      setText(this.phase, this.text(...phase));
      this.refreshPhoto();
    }
    if (threatsChanged) {
      this.threatSource = threatSource;
      this.threats = (threatSource ?? []).filter(threat => alerts[threat.kind]);
      this.risks = this.threats.filter(threat => severity[threat.severity] > 0).sort((a, b) =>
        severity[b.severity] - severity[a.severity] || metric(a.eta_s) - metric(b.eta_s) || metric(a.range_m) - metric(b.range_m));
      const risk = this.risks[0];
      this.hazard.hidden = !risk;
      if (risk) {
        this.hazard.dataset.tone = risk.severity === 'warning' ? 'danger' : 'caution';
        const secondary = this.risks.find(row => row.kind !== risk.kind && row.severity === 'warning');
        const primary = this.text(...alerts[risk.kind][risk.severity]);
        setText(this.hazardMessage, secondary ? primary + ', ' + this.text(...alerts[secondary.kind][secondary.severity]) : primary);
        setText(this.hazardDistance, Number.isFinite(risk.range_m) ? `${Math.round(risk.range_m)} m` : '');
      }
    }
    if (changed || threatsChanged || scene !== this.scene) this.updateWorld(scene, threatsChanged);
    this.scene = scene;
    this.project(scene);
  }

  updateWorld(scene, threatsChanged) {
    if (scene?.layer && !this.guides) {
      this.guides = sceneGuides(this.host);
      threatsChanged = true;
    }
    if (!this.guides) return;
    const {world, target, targetInk, outline, approach, chevrons, drop, materials} = this.guides;
    if (world.parent !== scene?.layer) {
      world.removeFromParent();
      scene?.layer?.add(world);
    }
    const guide = this.guide;
    target.visible = !!guide;
    if (guide) {
      const height = Number.isFinite(guide.height_m) ? guide.height_m : 0;
      target.position.set(guide.east_m, height + padClearance, -guide.north_m);
      target.rotation.z = Number.isFinite(guide.heading_deg) ? -T.MathUtils.degToRad(guide.heading_deg) : 0;
    }
    const held = this.report?.hold || this.report?.phase === 'holding' || this.risks[0]?.severity === 'warning';
    approach.material.opacity = held ? .48 : .96;
    outline.material.opacity = held ? .46 : .82;
    chevrons.material.opacity = held ? .58 : 1;
    drop.material.opacity = held ? .42 : .78;
    targetInk.opacity = held ? .74 : 1;
    if (!threatsChanged) return;
    const present = new Set();
    for (const threat of this.threats) {
      const {id, path} = threat;
      if (id == null || !Array.isArray(path) || !path.every(point3) ||
          !path.some((point, i) => i > 0 && distance3(point, path[i - 1]) >= .001)) continue;
      let line = this.paths.get(id);
      const material = materials[threat.severity] ?? materials.info;
      if (!line) {
        line = sceneLine(`landing-path-${id}`, makeTrajectoryGeometry(path.length - 1), material, 6);
        line.visible = true;
        this.paths.set(id, line);
        world.add(line);
      }
      line.material = material;
      line.renderOrder = 6 + (severity[threat.severity] ?? 0);
      updateTrajectory(line, path);
      present.add(id);
    }
    for (const [id, line] of this.paths) {
      if (present.has(id)) continue;
      line.removeFromParent();
      line.geometry.dispose();
      this.paths.delete(id);
    }
  }

  updateApproach(pose) {
    const guide = this.guide, phase = this.report?.phase;
    const hasOffset = !!guide && hasCoordinates(pose);
    this.offset.hidden = !hasOffset;
    if (hasOffset) {
      const metres = Math.hypot(guide.east_m - pose.east_m, guide.north_m - pose.north_m);
      const value = `${metres.toFixed(metres < 1 ? 2 : 1)} m`;
      if (this.offset.textContent !== value) {
        setText(this.offset, value);
        this.offset.setAttribute('aria-label', `${this.text('수평 오차', 'Horizontal offset')} ${value}`);
      }
    }
    const guides = this.guides;
    if (!guides || (guides.pose === pose && guides.goal === guide && guides.phase === phase)) return;
    Object.assign(guides, {pose, goal: guide, phase});
    const {target, outline, approach, chevrons, drop} = guides;
    outline.visible = approach.visible = chevrons.visible = drop.visible = false;
    if (!hasOffset || !Number.isFinite(pose.height_m) || terminal(phase) || phase === 'departure') return;
    const pad = target.position.toArray();
    const start = [pose.east_m, pose.height_m, -pose.north_m];
    const end = pad.slice();
    if (phase !== 'descending' && Number.isFinite(guide.hover_height_m)) end[1] = Math.max(pad[1], guide.hover_height_m);
    if (end[1] - pad[1] > .26) {
      updateTrajectory(drop, [end, pad]);
      drop.visible = true;
    }
    const length = distance3(start, end);
    if (length < .24) return;
    updateTrajectory(approach, [start, end]);
    updateChevrons(chevrons, start, end, length);
    outline.visible = approach.visible = true;
  }

  project(scene = this.scene) {
    const pose = scene?.presentedPose ?? this.report?.pose;
    this.updateApproach(pose);
    const camera = scene?.camera;
    let aircraft = null;
    let project = null;
    if ((this.risks.length || this.guides?.target.visible) && camera && scene.layer) {
      camera.updateMatrixWorld();
      scene.layer.updateWorldMatrix(true, false);
      this.localToView.multiplyMatrices(camera.matrixWorldInverse, scene.layer.matrixWorld);
      const target = this.guides?.target;
      const viewportHeight = scene.canvas?.clientHeight ?? this.host.clientHeight;
      if (target?.visible && viewportHeight > 0) {
        const depth = -this.projection.copy(target.position).applyMatrix4(this.localToView).z;
        if (depth > camera.near) {
          const height = camera.isPerspectiveCamera ? 2 * depth : 2;
          const metresPerPixel = height / (camera.projectionMatrix.elements[5] * viewportHeight);
          target.scale.setScalar(T.MathUtils.clamp(14 * metresPerPixel, .91, 4));
        }
      }
    }
    if (this.risks.length && camera && scene.layer) {
      project = point => {
        if (!point3(point)) return null;
        this.projection.set(point[0], point[1], point[2]).applyMatrix4(this.localToView);
        if (this.projection.z >= -camera.near) return null;
        const {x, y} = this.projection.applyMatrix4(camera.projectionMatrix);
        return Number.isFinite(x) && Number.isFinite(y) ? {x, y} : null;
      };
      const origin = project([pose?.east_m, pose?.height_m, -pose?.north_m]);
      if (origin && Math.max(Math.abs(origin.x), Math.abs(origin.y)) <= 1) aircraft = origin;
    }
    const anchors = [];
    for (const risk of this.risks) {
      const point = project?.(risk.path?.[0]);
      let x = point ? point.x - (aircraft?.x ?? 0) : 0;
      let y = point ? (aircraft?.y ?? 0) - point.y : 0;
      if (Math.hypot(x, y) < .035) {
        const bearing = risk.relative_deg ?? (risk.bearing_deg - (pose?.heading_deg ?? 0));
        if (!Number.isFinite(bearing)) continue;
        x = Math.sin(bearing * Math.PI / 180);
        y = -Math.cos(bearing * Math.PI / 180);
      }
      const scale = Math.max(Math.abs(x), Math.abs(y));
      const anchor = {x: Math.round(50 + x / scale * 50), y: Math.round(50 + y / scale * 50)};
      if (anchors.some(other => Math.hypot(anchor.x - other.x, anchor.y - other.y) < 22)) continue;
      const edge = this.edges[anchors.length];
      setStyle(edge, '--landing-edge-x', `${anchor.x}%`);
      setStyle(edge, '--landing-edge-y', `${anchor.y}%`);
      edge.dataset.edge = Math.abs(x) > Math.abs(y) ? 'side' : 'end';
      edge.dataset.tone = risk.severity;
      anchors.push(anchor);
      if (anchors.length === this.edges.length) break;
    }
    this.edges.forEach((edge, index) => {edge.hidden = index >= anchors.length;});
  }

  clear() {
    this.sequence = null;
    this.context.clearRect(0, 0, photoSize, photoSize);
    this.moveAim(.5, .5);
    this.present(null, null);
    this.refreshPhoto();
  }

  dispose() {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    if (this.guides) {
      const geometries = new Set(), materials = new Set(Object.values(this.guides.materials));
      this.guides.world.traverse(node => {
        if (node.geometry) geometries.add(node.geometry);
        if (node.material) materials.add(node.material);
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
    }
    this.element.remove();
  }
}
