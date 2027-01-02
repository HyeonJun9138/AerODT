// What flies over the 3D map of 임무 생성 (mission_scene.js): the corridors of the network, the marks on the ground, the way
// of the flight that is being chosen with the light that runs along it, and the chosen aircraft itself.
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {raw} from './mission_land.js';
import {aircraftFinish} from '/visualization/aircraft_finish.js';

const LINE = `attribute vec3 prior, next; attribute float side, along; uniform vec2 half_; uniform float wide;
varying float across, way; varying float far;
void main(){
  vec4 p=projectionMatrix*viewMatrix*vec4(position,1.), a=projectionMatrix*viewMatrix*vec4(prior,1.), b=projectionMatrix*viewMatrix*vec4(next,1.);
  vec2 q=p.xy/p.w*half_, before=a.w>0.?a.xy/a.w*half_:q, after=b.w>0.?b.xy/b.w*half_:q, d=after-before;
  d=dot(d,d)>1e-6?normalize(d):vec2(1.,0.);
  p.xy+=vec2(-d.y,d.x)*side*(wide+1.)/half_*p.w;
  across=side*(wide+1.); way=along; far=p.w; gl_Position=p;
}`;
// `now` is where the aircraft is, as a share of the way; what lies behind it is lit.
const WAY = `varying float across, way; varying float far; uniform float wide, now, time, long_, share, flow, soft; uniform vec3 colour, light;
void main(){
  float edge=soft>0.?exp(-pow(across/wide*1.9,2.)):1.-smoothstep(wide-.6,wide+.6,abs(across));
  float gone=smoothstep(now+.004,now-.004,way), run=fract(way*long_/7.-time*.42), spark=flow*pow(run,9.)*smoothstep(1.,.955,run)*(1.-gone*.55);
  float head=flow*exp(-pow(max(0.,now-way)*long_/1.1,2.))*gone;
  gl_FragColor=vec4(mix(colour,light,clamp(spark+head*.8,0.,1.)),edge*share*(mix(.62,1.,gone)+spark*.5+head*.4));
}`;
const CURTAIN = {
  vertex: 'attribute vec2 along; varying vec2 way; void main(){way=along;gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}',
  fragment: `varying vec2 way; uniform vec3 colour; uniform float now, share, time, long_;
void main(){float gone=smoothstep(now+.01,now-.01,way.x), run=fract(way.x*long_/7.-time*.42);
  gl_FragColor=vec4(colour,share*pow(way.y,1.6)*(mix(.5,1.,gone)+.5*pow(run,9.)*smoothstep(1.,.955,run)));}`,
};
const PAD = {
  vertex: `attribute vec4 look; varying vec2 at; varying vec4 mark; uniform float unit;
void main(){at=position.xz*2.;mark=look;vec4 p=instanceMatrix*vec4(0.,0.,0.,1.);p.xyz+=position*unit*look.x;gl_Position=projectionMatrix*viewMatrix*p;}`,
  fragment: `varying vec2 at; varying vec4 mark; uniform float time; uniform vec3 colour, goal;
void main(){
  float r=length(at), end=mark.y; vec3 c=mark.y>1.5?goal:colour;
  float ring=smoothstep(.07,.0,abs(r-(end>.5?.34:.5))-.03), fill=(1.-smoothstep(.0,end>.5?.34:.5,r))*.42;
  float wave=0.; if(end>.5)for(int i=0;i<2;i++){float t=fract(time*.33+float(i)*.5);wave+=smoothstep(.055,0.,abs(r-mix(.34,.96,t)))*(1.-t)*.8;}
  float a=max(max(ring*.95,fill),wave)*mark.z;
  if(a<.004)discard; gl_FragColor=vec4(c,a);
}`};
// Behind the aircraft, so that a white one stands out from a light map and a dark one from a dark map.
const HALO = {vertex: 'uniform float size;varying vec2 at;void main(){at=position.xz;vec4 v=modelViewMatrix*vec4(0.,0.,0.,1.);v.xy+=position.xz*size;gl_Position=projectionMatrix*v;}',
  fragment: 'varying vec2 at;uniform vec3 colour;uniform float share;void main(){gl_FragColor=vec4(colour,share*smoothstep(.5,0.,length(at))*smoothstep(.5,0.,length(at)));}'};
const SHADOW = {vertex: 'varying vec2 at;void main(){at=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragment: 'varying vec2 at;uniform float share;void main(){gl_FragColor=vec4(0.,0.,0.,share*exp(-dot(at,at)*22.));}'};

// Lines of an even width on the screen. ways: [[x, y, z] …] lists; `along` runs from 0 to 1 on each.
export function lineOf(ways) {
  const place = [], prior = [], next = [], side = [], along = [], index = [];
  for (const way of ways) {
    const start = place.length / 3, marks = [0];
    for (let i = 1; i < way.length; i++) marks.push(marks[i - 1] + Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1], way[i][2] - way[i - 1][2]));
    way.forEach((point, i) => {
      for (const edge of [-1, 1]) {place.push(...point); prior.push(...way[Math.max(0, i - 1)]); next.push(...way[Math.min(way.length - 1, i + 1)]); side.push(edge); along.push(marks[i] / (marks.at(-1) || 1));}
      if (i) {const k = start + i * 2; index.push(k - 2, k - 1, k, k, k - 1, k + 1);}
    });
  }
  const line = new T.BufferGeometry();
  for (const [name, values, size] of [['position', place, 3], ['prior', prior, 3], ['next', next, 3], ['side', side, 1], ['along', along, 1]]) line.setAttribute(name, new T.Float32BufferAttribute(values, size));
  line.setIndex(index);
  return line;
}

export class MissionFlight {
  constructor() {
    this.root = new T.Group(); this.over = new T.Scene(); this.lanes = new T.Group(); this.way = new T.Group(); this.root.add(this.lanes, this.way);
    this.shared = {half_: {value: new T.Vector2(1, 1)}, time: {value: 0}, now: {value: 0}, long_: {value: 10}, unit: {value: .01}};
    this.colour = {value: raw('#4fb6e8')}; this.light = {value: raw('#ffffff')}; this.goal = {value: raw('#9d8bff')};
    this.shadowShare = {value: .35}; this.laneLooks = [];
    // The aircraft, its shadow on the ground, and the light it is seen in.
    this.craft = new T.Group(); this.craft.visible = false; this.over.add(this.craft);
    const flat = new T.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
    this.shadow = new T.Mesh(flat, new T.ShaderMaterial({uniforms: {share: {value: .5}}, vertexShader: SHADOW.vertex, fragmentShader: SHADOW.fragment, transparent: true, depthWrite: false}));
    this.shadow.renderOrder = 2; this.shadow.visible = false; this.root.add(this.shadow);
    this.halo = new T.Mesh(flat, new T.ShaderMaterial({uniforms: {size: {value: 1}, share: {value: .3}, colour: {value: raw('#ffffff')}}, vertexShader: HALO.vertex, fragmentShader: HALO.fragment, transparent: true, depthWrite: false, side: T.DoubleSide}));
    this.halo.frustumCulled = false; this.over.add(this.halo);
    this.sky = new T.HemisphereLight(0xe8f3ff, 0x8a98a5, 1.5); this.sunlight = new T.DirectionalLight(0xffffff, 2.4); this.over.add(this.sky, this.sunlight, this.sunlight.target);
    this.loads = new Map(); this.rig = null; this.wanted = null;
  }
  // What painted metal and glass reflect: a pale sky over darker ground.
  reflect(renderer) {
    const {over: scene} = this, room = new T.Scene(), maker = new T.PMREMGenerator(renderer), ball = new T.SphereGeometry(5, 24, 16), place = ball.attributes.position, tint = [];
    for (let i = 0; i < place.count; i++) {const up = place.getY(i) / 5, v = up > 0 ? .55 + .55 * up : .2 + .1 * up; tint.push(v * .95, v, v * 1.06);}
    ball.setAttribute('color', new T.Float32BufferAttribute(tint, 3));
    room.add(new T.Mesh(ball, new T.MeshBasicMaterial({vertexColors: true, side: T.BackSide})));
    this.environment = maker.fromScene(room, .04); scene.environment = this.environment.texture; scene.environmentIntensity = .7;
    ball.dispose(); room.children[0].material.dispose(); maker.dispose();
    // The programs of what is to be shown are made beside the picture, not in it.
    this.programs = (object, camera = new T.PerspectiveCamera(), among = scene) => renderer.compileAsync?.(object, camera, among) ?? Promise.resolve();
  }
  line(ways, {wide, share, flow = 0, soft = 0, colour = this.colour, order = 4, add = false, depth = true}) {
    const mesh = new T.Mesh(lineOf(ways), new T.ShaderMaterial({uniforms: {...this.shared, wide: {value: wide}, share: {value: share}, flow: {value: flow}, soft: {value: soft}, colour, light: this.light},
      vertexShader: LINE, fragmentShader: WAY, transparent: true, depthWrite: false, depthTest: depth, side: T.DoubleSide, blending: add ? T.AdditiveBlending : T.NormalBlending}));
    mesh.frustumCulled = false; mesh.renderOrder = order;
    return mesh;
  }
  empty(group) {for (const node of [...group.children]) {node.removeFromParent(); node.geometry.dispose(); node.material.dispose();}}
  // groups: [{ways, wide, share}], where the lanes are not all alike.
  setLanes(ways, groups = [{ways, wide: 1.1, share: .5}]) {
    this.empty(this.lanes); this.laneLooks = []; const still = {value: 2};
    for (const {ways: some, wide, share} of groups) {
      if (!some.length) continue;
      const lanes = this.line(some, {wide, share, order: 3}), glow = this.line(some, {wide: wide * 4.5, share: share * .32, soft: 1, order: 3}); lanes.material.uniforms.now = glow.material.uniforms.now = still;
      this.lanes.add(glow, lanes); this.laneLooks.push([lanes.material.uniforms.share, share, share * .4], [glow.material.uniforms.share, share * .32, share * .1]);
    }
  }
  // marks: [{x, y, z, size, kind: 0 a vertiport, 1 the start, 2 the destination, share}]
  setMarks(marks) {
    if (!this.pads || this.pads.count !== marks.length) {
      this.pads?.removeFromParent(); this.pads?.geometry.dispose(); this.pads?.material.dispose(); this.pads?.dispose();
      const flat = new T.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
      flat.setAttribute('look', new T.InstancedBufferAttribute(new Float32Array(marks.length * 4), 4));
      this.pads = new T.InstancedMesh(flat, new T.ShaderMaterial({uniforms: {time: this.shared.time, unit: this.shared.unit, colour: this.colour, goal: this.goal}, vertexShader: PAD.vertex, fragmentShader: PAD.fragment, transparent: true, depthWrite: false, depthTest: false}), marks.length);
      this.pads.frustumCulled = false; this.pads.renderOrder = 3; this.root.add(this.pads);
    }
    const look = this.pads.geometry.attributes.look, matrix = new T.Matrix4();
    marks.forEach(({x, y, z, size, kind, share}, i) => {this.pads.setMatrixAt(i, matrix.makeTranslation(x, y, z)); look.setXYZW(i, size, kind, share, 0);});
    look.needsUpdate = true; this.pads.instanceMatrix.needsUpdate = true;
  }
  // way: [{x, y, z, t}] in the time of the flight, t from 0 to 1; ground(x, z): the drawn height there.
  setWay(way, ground, theme) {
    this.empty(this.way); this.path = way;
    if (!way) return;
    const points = way.map(({x, y, z}) => [x, y, z]).filter((point, i, all) => !i || Math.hypot(point[0] - all[i - 1][0], point[1] - all[i - 1][1], point[2] - all[i - 1][2]) > 1e-4);
    const marks = [0]; for (let i = 1; i < points.length; i++) marks.push(marks[i - 1] + Math.hypot(...points[i].map((value, k) => value - points[i - 1][k])));
    this.shared.long_.value = marks.at(-1);
    // How far along the way the aircraft is at each step of its time.
    let far = 0; way.forEach((point, i) => {if (i) far += Math.hypot(point.x - way[i - 1].x, point.y - way[i - 1].y, point.z - way[i - 1].z); point.along = far / marks.at(-1);});
    const wall = [], ways = [], index = [];
    points.forEach(([x, y, z], i) => {const low = Math.min(y, ground(x, z)); wall.push(x, y, z, x, low, z); ways.push(marks[i] / marks.at(-1), 1, marks[i] / marks.at(-1), 0); if (i) {const k = i * 2; index.push(k - 2, k - 1, k, k, k - 1, k + 1);}});
    const curtain = new T.BufferGeometry(); curtain.setAttribute('position', new T.Float32BufferAttribute(wall, 3)); curtain.setAttribute('along', new T.Float32BufferAttribute(ways, 2)); curtain.setIndex(index);
    const {now, time, long_} = this.shared, veil = new T.Mesh(curtain, new T.ShaderMaterial({uniforms: {now, time, long_, colour: this.colour, share: {value: theme === 'dark' ? .42 : .34}}, vertexShader: CURTAIN.vertex, fragmentShader: CURTAIN.fragment, transparent: true, depthWrite: false, side: T.DoubleSide}));
    veil.frustumCulled = false; veil.renderOrder = 4;
    const below = points.map(([x, , z]) => [x, ground(x, z) + .03, z]);
    this.way.add(this.line([below], {wide: 2.2, share: .3, colour: {value: raw(theme === 'dark' ? '#000000' : '#2b4a63')}, order: 2, depth: false}), veil,
      this.line([points], {wide: 15, share: theme === 'dark' ? .34 : .24, soft: 1, flow: .6, order: 5, add: theme === 'dark', depth: false}), this.line([points], {wide: 2.6, share: .95, flow: 1, order: 6, depth: false}));
  }

  // --- the aircraft ------------------------------------------------------------------------------------------------
  // folder: where its models lie; model: its own file where there is no folder with a light one.
  async setCraft({key, folder = null, model = null}) {
    if (this.wanted === key) return;
    this.wanted = key;
    let rig = null;
    try {rig = await (this.loads.get(key) ?? this.loads.set(key, this.read(folder, model, key)).get(key));} catch {this.loads.delete(key);}
    if (rig && this.wanted === key && rig !== this.rig) try {await this.programs?.(rig.root);} catch {}
    if (this.wanted !== key || rig === this.rig) return;
    this.rig?.root.removeFromParent(); this.rig = rig; this.came = 0;
    if (rig) this.craft.add(rig.root);
  }
  async read(folder, model, key) {
    let look = null, address = model;
    if (folder) {
      const answer = await fetch(folder + 'asset.json'); look = answer.ok ? (await answer.json()).flight_visual : null;
      const file = look?.compact_path ?? look?.distant_path ?? null;
      if (file) address = folder + file; else if (!address) address = folder + (look?.path ?? 'model.glb');
    }
    if (!address) return null;
    const {scene} = await new GLTFLoader().loadAsync(address), box = new T.Box3().setFromObject(scene), size = box.getSize(new T.Vector3()), middle = box.getCenter(new T.Vector3());
    const root = new T.Group(), scale = 1 / Math.max(size.x, size.z), find = name => scene.getObjectByName(T.PropertyBinding.sanitizeNodeName(name));
    scene.position.set(-middle.x, -box.min.y, -middle.z); root.add(scene); root.scale.setScalar(scale);
    const {rotors = {}} = look ?? {}, axis = name => new T.Vector3(name === 'x' ? 1 : 0, name === 'y' ? 1 : 0, name === 'z' ? 1 : 0);
    const spins = (rotors.nodes ?? []).map(({name, turn = 1, axis: own, blade_node: blade, blur_node: blur}) => {
      const whole = find(name), node = (blade && find(blade)) ?? whole, sweep = blur && find(blur);
      if (sweep) sweep.visible = true;
      return node && {node, turn, axis: axis(own ?? rotors.axis ?? 'y'), rest: node.quaternion.clone()};
    }).filter(Boolean);
    // A hinge is told by its name alone or with an axis, a sense and a rest of its own (visualization/web/rotor_spin.js).
    const {tilt} = rotors, tilts = (tilt?.nodes ?? []).map(one => {
      const {name, axis: own = tilt.axis ?? 'z', sign = tilt.sign ?? 1, offset_deg: offset = 0} = typeof one === 'string' ? {name: one} : one, node = find(name);
      return node && {node, rest: node.quaternion.clone(), axis: axis(own), sign: Number(sign) < 0 ? -1 : 1, offset: offset * Math.PI / 180};
    }).filter(Boolean);
    return {root, finish: aircraftFinish(scene, key), high: size.y * scale, spins, tilts, parent: (tilt?.frame ?? 'parent') === 'parent'};
  }
  // pose: {x, y, z, heading, bank, pitch, tilt 0..1, floor}; size: how large it is drawn, in units.
  stand(pose, size, seconds, passed) {
    const {rig, craft, shadow, halo} = this;
    // The other corridors step back while a way is shown.
    for (const [share, loud, quiet] of this.laneLooks) share.value += ((this.path ? quiet : loud) - share.value) * (1 - Math.exp(-passed / 260));
    craft.visible = Boolean(rig && pose); shadow.visible = halo.visible = craft.visible;
    if (!craft.visible) return;
    // It comes up softly.
    this.came = Math.min(1, (this.came ?? 0) + passed / 420);
    const grown = 1 - (1 - this.came) ** 3, drawn = size * (.6 + .4 * grown);
    craft.position.set(pose.x, pose.y, pose.z); craft.rotation.set(pose.bank, Math.PI / 2 - pose.heading, pose.pitch, 'YZX'); craft.scale.setScalar(drawn);
    shadow.position.set(pose.x, pose.floor + .05, pose.z); shadow.scale.setScalar(drawn * 1.5); shadow.material.uniforms.share.value = this.shadowShare.value * grown * Math.max(.35, 1 - (pose.y - pose.floor) / 3);
    halo.position.set(pose.x, pose.y + rig.high * drawn * .4, pose.z); halo.material.uniforms.size.value = drawn * 1.9;
    const turn = new T.Quaternion();
    for (const {node, turn: way, axis, rest} of rig.spins) node.quaternion.copy(rest).multiply(turn.setFromAxisAngle(axis, way * seconds * 19));
    for (const {node, rest, axis, sign, offset} of rig.tilts) {
      turn.setFromAxisAngle(axis, sign * pose.tilt * Math.PI / 2 + offset);
      if (rig.parent) node.quaternion.copy(turn).multiply(rest); else node.quaternion.copy(rest).multiply(turn);
    }
  }
  dispose() {
    this.empty(this.lanes); this.empty(this.way); this.environment?.dispose();
    this.pads?.geometry.dispose(); this.pads?.material.dispose(); this.pads?.dispose(); this.shadow.geometry.dispose(); this.shadow.material.dispose(); this.halo.material.dispose();
    for (const load of this.loads.values()) void load.then(rig => rig?.root.traverse(node => {
      node.geometry?.dispose();
      for (const material of [node.material].flat().filter(Boolean)) {for (const value of Object.values(material)) if (value?.isTexture) {value.source?.data?.close?.(); value.dispose();} material.dispose();}
    })).catch(() => {});
    this.root.removeFromParent();
  }
}
