// The 3D map of 임무 생성: the land in relief with its river, streets and taller buildings (mission_land.js), the corridors over
// it, and the chosen aircraft flying the chosen flight again and again before it is flown (mission_flight.js), in the time of
// day, the weather and the wind that are chosen. The marks, their names and the press on them are those of the flat map.
import * as T from 'three';
import {MissionMap, areaOf} from './mission_map.js';
import {AREAS} from './maps/areas.js';
import {HOURS, MissionLand, PALETTES, UP, frameOf, raw} from './mission_land.js';
import {MissionFlight} from './mission_flight.js';
import {SCENE_WEATHER} from '/visualization/scene_look.js';
const {drawnLinks} = await import('/visualization/route_curves.js');

const FRAME_MS = 31, HAND_MS = 95, FLIGHT_MS = 430, FIELD = 30 * Math.PI / 180;
const NEAREST = 2.4, FARTHEST = 92, NEAR_START_KM = 17, LANE_M = 320, METRES = 111320;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const ease = share => share * share * (3 - 2 * share);
// What each weather puts into the air: how much of the sky is cloud, how thick the air is, how dull the light, what falls,
// how white the ground gets.
const AIRS = {clear: {}, fair: {cover: .15}, broken: {cover: .5}, cloudy: {cover: .85, dull: .07}, haze: {haze: .42}, fog: {haze: .8, dull: .03},
  rain: {cover: .9, haze: .2, dull: .14, rain: 1}, snow: {cover: .6, haze: .26, dull: .1, snow: 1, white: .42}};

// Rain and snow over the whole picture, in three depths. p counts in thousands of points of the page, y upward.
const FALLING = {
  vertex: 'varying vec2 at;void main(){at=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}',
  fragment: `varying vec2 at; uniform vec2 size, slide, snowTravel; uniform float time, rain, snow, slant; uniform vec3 drop, flake;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float streaks(vec2 p,float n,float fast,float k){
  p.x+=p.y*slant; vec2 q=vec2(p.x*n,p.y*n*.06); float c=floor(q.x); q.y+=time*fast+hash(vec2(c,k))*37.;
  float h=hash(vec2(c,floor(q.y))+k); vec2 f=fract(q);
  return step(.5,h)*smoothstep(1.5*n/1000.,0.,abs(f.x-.25-.5*fract(h*17.)))*smoothstep(.36,.02,f.y)*smoothstep(0.,.02,f.y);
}
float flakes(vec2 p,float n,float depth,float k){
  // Neighbouring flakes keep their identities as a gust moves the layer.
  vec2 grid=(p+(slide-snowTravel)*depth)*n, c=floor(grid)+k;
  float h=hash(c), density=snow/(1.+snow);
  float live=smoothstep(h-.075,h+.075,density);
  if(live<.003)return 0.;
  vec2 seed=vec2(hash(c+3.1),hash(c+7.7));
  vec2 q=fract(grid)-.5-(seed-.5)*.60;
  float phase=seed.x*6.283-snowTravel.y*(12.+20.*seed.y);
  q-=vec2(.055*sin(phase),.026*cos(phase*1.5+seed.y));
  if(max(abs(q.x),abs(q.y))>.13)return 0.;
  // Small grains predominate. A few are joined in soft, tumbling clumps.
  float grain=hash(c+17.2), radius=.035+.048*grain*grain+.009*density;
  q/=radius;
  vec2 axis=vec2(cos(phase),sin(phase));
  q=vec2(dot(q,axis),dot(q,vec2(-axis.y,axis.x))*(1.08+.46*seed.x));
  float core=1.-smoothstep(.015,1.,dot(q,q));
  vec2 lobe=q-vec2(.56,.22);
  float clump=smoothstep(.68,.97,grain)*(1.-smoothstep(.0,.45,dot(lobe,lobe)));
  return live*max(core,.68*clump)*(.52+.34*seed.y+.12*sin(phase));
}
void main(){
  vec2 p=at*size/1000.; float wet=0., white=0.;
  if(rain>.004)wet=(streaks(p+slide,40.,4.6,1.)+.75*streaks(p+slide*.8+.37,64.,5.2,5.)+.55*streaks(p+slide*.6+.71,96.,6.,9.))*rain*.36;
  if(snow>.004)white=(flakes(p,17.,1.,2.)+.84*flakes(p,28.,.68,6.)+.62*flakes(p,43.,.43,11.))*min(1.15,sqrt(snow));
  float a=wet+white;
  if(a<.004)discard; gl_FragColor=vec4(mix(drop,flake,white/a),min(a,.95));
}`};
// The wind: soft streaks that go over the map the way it blows, longer and faster in a stronger wind.
const WIND = {
  vertex: `attribute vec3 seed; uniform vec2 drift, middle, dir; uniform float box, high, long_, unit; varying vec2 at; varying float share;
void main(){
  vec2 p=fract(seed.xy+(drift-middle)/box)-.5; share=smoothstep(.5,.36,max(abs(p.x),abs(p.y)))*(.45+.55*seed.z); at=position.xz;
  vec2 q=p*box+middle+dir*position.x*long_*(.55+.9*seed.z)+vec2(-dir.y,dir.x)*position.z*unit*6.;
  gl_Position=projectionMatrix*viewMatrix*vec4(q.x,high*(.5+seed.z),q.y,1.);
}`,
  fragment: `uniform vec3 colour; uniform float strength; varying vec2 at; varying float share;
void main(){float along=at.x+.5; gl_FragColor=vec4(colour,strength*share*smoothstep(0.,.85,along)*smoothstep(1.,.93,along)*smoothstep(.5,.1,abs(at.y)));}`};

export class MissionScene extends MissionMap {
  // onTime(share): where the aircraft is in the time of its flight, thirty times a second. onLost(): the drawing broke off.
  constructor({onTime = () => {}, onLost = () => {}, light = false, ...options}) {
    super(options);
    Object.assign(this, {onTime, light}); this.lands = new Map(); this.flown = null; this.share = 0; this.held = null; this.seconds = 0; this.last = 0; this.even = 33;
    this.still = this.window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.root.classList.add('ms-map--scene');
    this.renderer = new T.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
    this.ratio = Math.min(this.window.devicePixelRatio || 1, 2); this.renderer.setPixelRatio(this.ratio);
    this.canvas = this.renderer.domElement; this.canvas.className = 'ms-scene'; this.root.prepend(this.canvas);
    this.root.append(Object.assign(this.document.createElement('small'), {className: 'ms-credit', textContent: '© OpenStreetMap'}));
    this.canvas.addEventListener('webglcontextlost', event => {event.preventDefault(); this.sleep(); onLost();});
    this.scene = new T.Scene(); this.camera = new T.PerspectiveCamera(FIELD * 180 / Math.PI, 1, .1, 100); this.probe = this.camera.clone();
    this.flight = new MissionFlight(); this.flight.reflect(this.renderer); this.scene.add(this.flight.root);
    this.makeAir();
    this.root.addEventListener('contextmenu', event => event.preventDefault());
    this.themes = new this.window.MutationObserver(() => this.tint()); this.themes.observe(this.document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
    this.seen = () => {if (this.document.hidden) this.pause(); else if (this.awake) this.wake();}; this.document.addEventListener('visibilitychange', this.seen);
    this.sky = {hour: 'noon', weather: 'clear', wind: {speed: 0, from: 270}}; this.mood = null;
  }
  get theme() {return this.document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';}

  // --- the land ----------------------------------------------------------------------------------------------------
  setArea(id) {
    if (!AREAS[id] || this.area === id) return;
    this.area = id; this.frame = frameOf(id); this.view = this.goal = null; this.sides.clear();
    for (const [name, land] of this.lands) land.root.visible = name === id;
    const land = this.land3 = this.lands.get(id) ?? new MissionLand(id, {light: this.light});
    this.drawPins(); this.fit(false);
    if (this.lands.has(id)) {this.raise(land); return;}
    this.lands.set(id, land); this.scene.add(land.root);
    const ready = () => Promise.all([this.flight.programs(this.scene, this.camera, this.scene), this.flight.programs(this.flight.over, this.camera)]).catch(() => {});
    this.opened = land.load().then(ready).then(() => {if (this.area === id) this.raise(land); return land.build();}).then(() => {this.tint(); this.draw(0);});
    this.opened.catch(() => {});
    this.first = new Promise(done => {this.shownFirst = done;});
  }
  // The heights are known: what stands on the ground is put there, and the land comes up.
  raise(land) {
    land.shared.grow.value = this.still ? 1 : 0;
    for (const mark of this.marks.values()) mark.world = null;
    this.drawLanes(); this.markGround(); this.tint(); this.drawFlight(); this.fit(false); this.draw(0); this.shownFirst?.();
  }
  drawn() {return this.first;}
  height(x, z) {return this.land3?.levels ? this.land3.ground(x, z) : 0;}
  tint() {
    const {theme, sky, flight} = this, dark = theme === 'dark', colours = PALETTES[theme], {[theme]: tint} = HOURS[sky.hour] ?? HOURS.noon, air = AIRS[sky.weather] ?? AIRS.clear;
    const dull = 1 - (air.dull ?? 0) - (sky.thunder ? .09 : 0), haze = Math.max(air.haze ?? 0, AIRS[sky.mist]?.haze ?? 0);
    this.land3?.paint(theme, sky.hour);
    // What it goes over to in a moment, not at once.
    this.goalMood = {red: tint[0] * dull, green: tint[1] * dull, blue: tint[2] * (dull + (1 - dull) * .25), haze, cover: sky.cover ?? air.cover ?? 0,
      overcast: SCENE_WEATHER[sky.weather]?.overcast ?? 0, white: (air.white ?? 0) * (dark ? .8 : 1),
      rain: air.rain ? sky.much ?? 1 : 0, snow: air.snow ? sky.much ?? 1 : 0, wind: air.rain || air.snow ? 0 : Math.min(1, (sky.wind.speed || 0) / 4)};
    if (!this.mood || this.themed !== theme) this.mood = {...this.goalMood};
    this.themed = theme;
    this.renderer.setClearColor(new T.Color(colours.air), 1); this.root.style.background = colours.air;
    flight.colour.value.copy(raw(colours.lane)); flight.goal.value.copy(raw(colours.lane)); flight.light.value.copy(raw(dark ? '#f2fbff' : '#063c74'));
    flight.sky.intensity = dark ? 1 : 1.05; flight.sunlight.intensity = (dark ? 2 : 2.3) * (dull < .92 ? .75 : 1); flight.sunlight.color.setRGB(...tint.map(value => clamp(value, .6, 1)));
    flight.over.environmentIntensity = dark ? .6 : .55; flight.shadowShare.value = dark ? .55 : .42;
    flight.halo.material.uniforms.colour.value.copy(raw(dark ? '#5cc0ef' : '#1d3a52')); flight.halo.material.uniforms.share.value = dark ? .3 : .36;
    if (this.still) this.draw(0);
  }

  // --- what is in the air ------------------------------------------------------------------------------------------
  makeAir() {
    const wide = new T.BufferGeometry(); wide.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.snowDrift = 0;
    this.falling = new T.Mesh(wide, new T.ShaderMaterial({uniforms: {size: {value: new T.Vector2(1, 1)}, slide: {value: new T.Vector2()}, snowTravel: {value: new T.Vector2()}, time: this.flight.shared.time, rain: {value: 0}, snow: {value: 0}, slant: {value: 0}, drop: {value: raw('#ffffff')}, flake: {value: raw('#ffffff')}},
      vertexShader: FALLING.vertex, fragmentShader: FALLING.fragment, transparent: true, depthWrite: false, depthTest: false}));
    const count = this.light ? 36 : 72, seeds = new Float32Array(count * 3), flat = new T.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
    for (let i = 0; i < count; i++) seeds.set([i * .7548777 % 1, i * .5698403 % 1, i * .618034 % 1], i * 3);
    const many = new T.InstancedBufferGeometry(); many.index = flat.index; many.setAttribute('position', flat.attributes.position); many.setAttribute('seed', new T.InstancedBufferAttribute(seeds, 3)); many.instanceCount = count;
    this.wind = new T.Mesh(many, new T.ShaderMaterial({uniforms: {drift: {value: new T.Vector2()}, middle: {value: new T.Vector2()}, dir: {value: new T.Vector2(1, 0)}, box: {value: 10}, high: {value: 1}, long_: {value: 1}, unit: this.flight.shared.unit, colour: {value: raw('#ffffff')}, strength: {value: 0}},
      vertexShader: WIND.vertex, fragmentShader: WIND.fragment, transparent: true, depthWrite: false, depthTest: false, side: T.DoubleSide}));
    for (const [mesh, order] of [[this.wind, 8], [this.falling, 20]]) {mesh.frustumCulled = false; mesh.renderOrder = order; mesh.visible = false; this.flight.over.add(mesh);}
  }
  // sky: {hour, weather, cover: 0 to 1 or null, much: how strongly it falls, wind: {speed, from}}
  setSky(sky) {this.sky = {...this.sky, ...sky}; this.tint();}
  blow(passed) {
    const {view, sky, mood, goalMood: goal, land3: {shared}, theme} = this, share = this.still || !passed ? 1 : 1 - Math.exp(-passed / 380), dark = theme === 'dark';
    for (const key of Object.keys(goal)) mood[key] += (goal[key] - mood[key]) * share;
    shared.tint.value.set(mood.red, mood.green, mood.blue); shared.haze.value = mood.haze; shared.cover.value = mood.cover; shared.white.value = mood.white;
    const to = (sky.wind.from + 180) * Math.PI / 180, speed = sky.wind.speed || 0, east = Math.sin(to), south = -Math.cos(to), seconds = passed / 1000;
    // Clouds and streaks pass far faster than in the air, or nobody would see them move on a map of a whole city.
    shared.drift.value.x -= east * (.004 + speed * .0022) * seconds; shared.drift.value.y -= south * (.004 + speed * .0022) * seconds;
    const wind = this.wind.material.uniforms; this.wind.visible = mood.wind > .02 && !this.still;
    if (this.wind.visible) {
      const pace = view.d * (.03 + speed * .009) * seconds;
      wind.drift.value.x += east * pace; wind.drift.value.y += south * pace; wind.middle.value.set(view.x, view.z); wind.dir.value.set(east, south); wind.box.value = view.d * 1.5; wind.high.value = view.d * .05;
      wind.long_.value = view.d * (.04 + speed * .006); wind.strength.value = mood.wind * (dark ? .4 : .75); wind.colour.value.copy(raw(dark ? '#c8e8f7' : '#ffffff'));
    }
    const fall = this.falling.material.uniforms; this.falling.visible = mood.rain + mood.snow > .01 && !this.still;
    if (!this.falling.visible) return;
    // Seen from the side the camera looks from.
    const across = Math.cos(view.yaw) * east + Math.sin(view.yaw) * south;
    fall.size.value.set(this.size.width, this.size.height); fall.rain.value = mood.rain; fall.snow.value = mood.snow; fall.slant.value = clamp(across * speed * .05, -.6, .6);
    // Integrate displacement instead of multiplying a new direction by the age of the page.
    if (mood.snow > .004) {
      this.snowDrift += (across * speed - this.snowDrift) * (1 - Math.exp(-seconds * 3));
      fall.snowTravel.value.x += this.snowDrift * .007 * seconds;
      fall.snowTravel.value.y -= .063 * seconds;
    }
    fall.drop.value.copy(raw(dark ? '#bcdcf0' : '#3f6785')); fall.flake.value.copy(raw(dark ? '#eef5fa' : '#ffffff'));
  }

  // --- the marks ---------------------------------------------------------------------------------------------------
  worldOf(mark) {
    if (!mark.world) {const [x, z] = this.frame.put(mark.place.longitude, mark.place.latitude); mark.world = [x, this.height(x, z) + .02, z];}
    return mark.world;
  }
  project([x, y, z], camera = this.camera) {
    const point = this.point3 ??= new T.Vector3(); point.set(x, y, z).project(camera);
    return [(point.x * .5 + .5) * this.size.width, (.5 - point.y * .5) * this.size.height, point.z < 1];
  }
  // The letter of an end stands under its ring on the ground, where the aircraft over it does not hide it.
  spot(mark) {const [x, y, seen] = this.project(this.worldOf(mark)); return seen ? [x, y + (mark.end ? 30 : 0)] : [-999, -999];}
  lay() {}
  paint(state) {super.paint(state); this.markGround();}
  warm(mark) {super.warm(mark); this.markGround();}
  markGround() {
    const marks = [...this.marks.values()].filter(mark => mark.place.port || mark.end);
    this.flight.setMarks(marks.map(mark => {
      const [x, y, z] = this.worldOf(mark), kind = mark.end === 'a' ? 1 : mark.end === 'b' ? 2 : 0;
      return {x, y, z, kind, size: kind ? 92 : mark === this.hot ? 34 : 24, share: mark.off && mark !== this.hot ? .3 : 1};
    }));
    if (this.still) this.draw(0);
  }
  drawLanes() {
    if (!this.network || !this.land3?.levels) return;
    const {west, east, south, north} = AREAS[this.area], midX = (west + east) / 2, midY = (south + north) / 2, cos = Math.cos(midY * Math.PI / 180), at = new Map(), {wide, high} = this.frame;
    for (const node of [...this.network.nodes ?? [], ...this.network.fatos ?? []]) at.set(node.id, [(node.longitude - midX) * cos * METRES, (node.latitude - midY) * METRES]);
    const inside = id => {const point = at.get(id); return point && Math.abs(point[0]) < wide * 500 && Math.abs(point[1]) < high * 500;};
    // Over the city at one height; from and to a vertiport it climbs and comes down.
    const pads = new Set((this.network.fatos ?? []).map(fato => fato.id)), links = new Map((this.network.links ?? []).filter(link => inside(link.from) && inside(link.to)).map(link => [link.id, link])), lanes = [];
    for (const [id, {straight, arcs}] of drawnLinks([...links.values()], id => at.get(id))) {
      const {from, to} = links.get(id) ?? {}, pad = at.get(pads.has(from) ? from : pads.has(to) ? to : null), end = pad && at.get(pads.has(from) ? to : from), long = pad && Math.hypot(end[0] - pad[0], end[1] - pad[1]) * .92;
      const lift = ([x, y]) => {
        const px = x / 1000, pz = -y / 1000, ground = this.height(px, pz), top = Math.max(LANE_M / 1000 * UP, ground + .12 * UP);
        return [px, pad ? ground + .02 + (top - ground) * ease(clamp(Math.hypot(x - pad[0], y - pad[1]) / long, 0, 1)) : top, pz];
      };
      if (straight) {const [a, b] = straight, steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (pad ? 160 : 900))); lanes.push({id, way: Array.from({length: steps + 1}, (_, i) => lift([a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps]))});}
      for (const {x, y, radius, begin, sweep} of arcs) {const steps = Math.max(2, Math.ceil(Math.abs(sweep) / .12)); lanes.push({id, way: Array.from({length: steps + 1}, (_, i) => lift([x + radius * Math.cos(begin + sweep * i / steps), y + radius * Math.sin(begin + sweep * i / steps)]))});}
    }
    this.lanes = lanes; this.layLanes(lanes);
  }
  layLanes(lanes) {this.flight.setLanes(lanes.map(({way}) => way));}

  // --- the flight --------------------------------------------------------------------------------------------------
  // flight: {seconds, points: [{point: [lon, lat], height, stage, part}]} at even steps of its time.
  setRoute(points, flight = null) {
    const same = Boolean(this.route) === Boolean(points); this.route = points?.length > 1 ? points : null; this.flying = this.route ? flight : null; this.share = 0; this.held = null; this.waited = 0;
    this.drawFlight();
    if (!this.moved || !same || this.route) this.fit(true);
  }
  drawFlight() {
    const {flying, flight} = this; this.flown = null;
    const here = flying && areaOf(...this.route[0]) === this.area && this.land3?.levels;
    if (!here) {flight.setWay(null); return;}
    const last = flying.points.length - 1, way = flying.points.map(({point: [lon, lat], height, stage, part}, i) => {
      const [x, z] = this.frame.put(lon, lat), floor = this.height(x, z);
      return {x, z, floor, y: Math.max(height / 1000 * UP, floor + .012), t: i / last, tilt: stage === 'cruise' ? 1 : stage === 'climb' ? ease(part) : stage === 'descent' ? 1 - ease(part) : 0};
    });
    // Into the climb and out of the descent it goes softly.
    const heights = way.map(({y}) => y);
    way.forEach((pose, i) => {const reach = Math.min(i, last - i, 11); let sum = 0; for (let k = i - reach; k <= i + reach; k++) sum += heights[k]; pose.y = sum / (reach * 2 + 1);});
    // Which way it points: along the way ahead and behind, and in the hover as it left or will arrive.
    const ahead = way.map((_, i) => {const a = way[Math.max(0, i - 3)], b = way[Math.min(last, i + 3)], far = Math.hypot(b.x - a.x, b.z - a.z); return far > .012 ? Math.atan2(b.x - a.x, a.z - b.z) : null;});
    const firstWay = ahead.find(value => value !== null) ?? 0; let before = firstWay;
    way.forEach((pose, i) => {const wanted = ahead[i] ?? before; before += Math.atan2(Math.sin(wanted - before), Math.cos(wanted - before)); pose.heading = before;});
    way.forEach((pose, i) => {
      const a = way[Math.max(0, i - 4)], b = way[Math.min(last, i + 4)], far = Math.hypot(b.x - a.x, b.z - a.z);
      pose.bank = clamp((b.heading - a.heading) * 1.5, -.42, .42) * pose.tilt; pose.pitch = far > .02 ? clamp((b.y - a.y) / UP / far * .8, -.16, .16) : 0;
    });
    this.flown = way; flight.setWay(way, (x, z) => this.height(x, z), this.theme);
  }
  // Held at a moment of the flight while the hand is over the graph; without one it flies on from there.
  show(point, share = null) {this.held = point ? share : null; if (share !== null) this.share = share; if (this.still) this.draw(0);}
  setCraft(craft) {
    const folder = /^\/visual-assets\/aircraft\/civilian\/[^/]+\//.exec(craft?.model ?? '')?.[0] ?? /^\/visual-assets\/aircraft\/civilian\/[^/]+\//.exec(craft?.preview ?? '')?.[0] ?? null;
    void this.flight.setCraft({key: (folder ?? '') + '|' + (craft?.model ?? ''), folder, model: craft?.model ?? null}).then(() => {if (this.still) this.draw(0);});
  }
  pose(passed) {
    if (this.flown) {
      // One flight in fourteen to twenty-four seconds, with a breath at either end.
      const long = clamp(this.flying.seconds / 24, 14, 24) * 1000;
      if (this.held === null && !this.still) {
        if (this.waited > 0) this.waited -= passed; else {this.share += passed / long; if (this.share >= 1) {if (this.landed) {this.share = 0; this.landed = false; this.waited = 700;} else {this.share = 1; this.landed = true; this.waited = 1500;}}}
      } else if (this.still && this.held === null) this.share = .45;
      const at = clamp(this.share, 0, 1) * (this.flown.length - 1), i = Math.min(this.flown.length - 2, Math.floor(at)), part = at - i, a = this.flown[i], b = this.flown[i + 1], pose = {};
      for (const key of ['x', 'y', 'z', 'floor', 'heading', 'bank', 'pitch', 'tilt', 'along']) pose[key] = a[key] + (b[key] - a[key]) * part;
      this.flight.shared.now.value = pose.along; this.onTime(clamp(this.share, 0, 1));
      return pose;
    }
    // Nothing chosen yet: it hovers over its start.
    const start = this.marks.get(this.state.from); this.flight.shared.now.value = 0;
    if (!start || this.route) return null;
    const [x, y, z] = this.worldOf(start);
    return {x, y: y + this.unit * (42 + 3 * Math.sin(this.seconds * 1.3)), z, floor: y - .02, heading: .7 + this.seconds * .12, bank: 0, pitch: 0, tilt: 0};
  }

  // --- the view ----------------------------------------------------------------------------------------------------
  put(camera, {x, z, d, yaw, tilt, ox, oy}) {
    const {width, height} = this.size, flat = Math.cos(tilt) * d;
    camera.aspect = width / height; camera.near = d * .04; camera.far = d * 7 + 60; camera.position.set(x - Math.sin(yaw) * flat, Math.sin(tilt) * d, z + Math.cos(yaw) * flat); camera.lookAt(x, 0, z);
    camera.setViewOffset(width, height, ox, oy, width, height); camera.updateMatrixWorld();
  }
  // The view that shows all of these points between the insets.
  viewOf(points, yaw, tilt, pad, nearest = 7) {
    const {left, right, top, bottom} = this.insets, {width, height} = this.size, wide = Math.max(120, width - left - right - pad * 2), high = Math.max(100, height - top - bottom - pad * 2);
    const xs = points.map(point => point[0]), zs = points.map(point => point[2]), goal = {x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2, d: 30, yaw, tilt, ox: (right - left) / 2, oy: (bottom - top) / 2};
    for (let turn = 0; turn < 16; turn++) {
      this.put(this.probe, goal);
      const seen = points.map(point => this.project(point, this.probe)), x0 = Math.min(...seen.map(p => p[0])), x1 = Math.max(...seen.map(p => p[0])), y0 = Math.min(...seen.map(p => p[1])), y1 = Math.max(...seen.map(p => p[1]));
      const per = 2 * goal.d * Math.tan(FIELD / 2) / height, dx = ((x0 + x1) / 2 - (left + width - right) / 2) * per, dy = ((y0 + y1) / 2 - (top + height - bottom) / 2) * per / Math.sin(tilt);
      goal.x += Math.cos(yaw) * dx - Math.sin(yaw) * dy; goal.z += Math.sin(yaw) * dx + Math.cos(yaw) * dy;
      goal.d = clamp(goal.d * clamp(Math.max((x1 - x0) / wide, (y1 - y0) / high), .5, 2), nearest, FARTHEST);
    }
    return goal;
  }
  fit(soft = true, whole = false) {
    if (!this.area || !this.size?.width) return;
    const route = this.flown, start = this.marks.get(this.state.from), ports = [...this.marks.values()].filter(mark => mark.place.port).map(mark => this.worldOf(mark));
    // On a narrow page it is seen from higher up, or the land would end in the page.
    const narrow = this.size.width < this.size.height * 1.15;
    let goal;
    if (route) {
      // Turned a little so that the flight lies across the page.
      const a = route[0], b = route.at(-1), along = Math.atan2(b.z - a.z, b.x - a.x), flat = Math.atan2(Math.sin(along * 2), Math.cos(along * 2)) / 2;
      goal = this.viewOf(route.filter((_, i) => !(i % 6) || i === route.length - 1).map(({x, y, z}) => [x, y, z]), clamp(flat, -.5, .5), narrow ? 1 : .72, this.size.width < 700 ? 34 : 84, 9);
    } else {
      const from = start && !whole ? this.worldOf(start) : null, near = from ? ports.filter(([x, , z]) => Math.hypot(x - from[0], z - from[2]) < NEAR_START_KM) : ports, points = near.length > 2 ? near : ports.length ? ports : [[0, 0, 0], [10, 0, 10]];
      goal = this.viewOf(points, 0, narrow || !(near.length > 2 && from) ? 1.04 : .86, 26, 10);
    }
    this.aim(goal, soft, FLIGHT_MS); this.tell(false);
  }
  aim(goal, soft = true, pace = HAND_MS) {
    const {wide, high} = this.frame; goal.x = clamp(goal.x, -wide * .44, wide * .44); goal.z = clamp(goal.z, -high * .42, high * .42);
    this.goal = goal; this.pace = pace;
    if (!soft || !this.view || this.still) {this.view = {...goal}; this.look();}
  }
  look() {this.put(this.camera, this.view); this.place(); if (this.still) this.draw(0);}
  follow(passed) {
    const {view, goal} = this; if (!view || !goal) return;
    const {x: x0, z: z0} = view, share = 1 - Math.exp(-Math.min(passed, 120) / this.pace), d = view.d * (goal.d / view.d) ** share, part = Math.abs(goal.d - view.d) > 1e-5 ? (d - view.d) / (goal.d - view.d) : share;
    if (Math.abs(goal.d / view.d - 1) < 1e-4 && Math.hypot(goal.x - view.x, goal.z - view.z) < view.d * 1e-5 && Math.abs(goal.yaw - view.yaw) + Math.abs(goal.tilt - view.tilt) < 1e-4 && Math.hypot(goal.ox - view.ox, goal.oy - view.oy) < .2) return;
    for (const key of ['x', 'z', 'yaw', 'tilt', 'ox', 'oy']) view[key] += (goal[key] - view[key]) * part;
    view.d = d; this.put(this.camera, view); this.place();
    const slide = this.falling.material.uniforms.slide.value, per = 1000 * (this.unit || 1), dx = view.x - x0, dz = view.z - z0;
    slide.x += (Math.cos(view.yaw) * dx + Math.sin(view.yaw) * dz) / per; slide.y -= (Math.cos(view.yaw) * dz - Math.sin(view.yaw) * dx) * Math.sin(view.tilt) / per;
  }
  // The point of the ground under a point of the page, in the view that is being gone to.
  under([x, y]) {
    this.put(this.probe, this.goal);
    const way = new T.Vector3(x / this.size.width * 2 - 1, 1 - y / this.size.height * 2, .5).unproject(this.probe).sub(this.probe.position);
    if (way.y > -1e-4) return null;
    const far = -this.probe.position.y / way.y, reach = this.goal.d * 3;
    return [this.probe.position.x + clamp(way.x * far, -reach, reach), this.probe.position.z + clamp(way.z * far, -reach, reach)];
  }
  zoom(times, at = [this.size.width / 2, this.size.height / 2]) {
    if (!this.goal) return;
    const d = clamp(this.goal.d / times, NEAREST, FARTHEST), rate = d / this.goal.d, point = this.under(at) ?? [this.goal.x, this.goal.z];
    this.aim({...this.goal, d, x: point[0] + (this.goal.x - point[0]) * rate, z: point[1] + (this.goal.z - point[1]) * rate}); this.tell(true);
  }
  setInsets(insets) {
    if (JSON.stringify(insets) === JSON.stringify(this.insets)) return;
    this.insets = insets; if (!this.moved) this.fit(Boolean(this.view) && this.seconds > .5);
  }
  sized() {
    const {clientWidth: width, clientHeight: height} = this.root;
    if (!width || !height || width === this.size?.width && height === this.size?.height) return;
    this.size = {width, height}; this.renderer.setSize(width, height); this.flight.shared.half_.value.set(width / 2, height / 2);
    if (!this.view || !this.moved) this.fit(false); else {this.view = {...this.goal}; this.look();}
    this.draw(0);
  }
  down(event) {
    if (event.button === 2 || event.button === 0 && (event.ctrlKey || event.shiftKey)) {event.preventDefault(); this.root.setPointerCapture?.(event.pointerId); this.turning = {id: event.pointerId, at: this.point(event)}; return;}
    super.down(event);
  }
  move(event) {
    const at = this.point(event);
    if (this.turning?.id === event.pointerId) {
      const [x, y] = this.turning.at; this.turning.at = at;
      this.aim({...this.goal, yaw: this.goal.yaw - (at[0] - x) * .005, tilt: clamp(this.goal.tilt + (at[1] - y) * .004, .34, 1.5)}); this.tell(true); return;
    }
    const before = this.pointers.get(event.pointerId);
    if (!before) {if (event.pointerType === 'mouse') this.warm(this.hit(at, 8)); return;}
    if (this.press?.still && Math.hypot(at[0] - this.press.at[0], at[1] - this.press.at[1]) < 6) return;
    if (this.press) this.press.still = false;
    if (!this.goal) return;
    const pull = (from, to) => {const a = this.under(from), b = this.under(to); if (a && b) {const most = this.goal.d * .5, dx = a[0] - b[0], dz = a[1] - b[1], cut = Math.min(1, most / (Math.hypot(dx, dz) || 1)); this.aim({...this.goal, x: this.goal.x + dx * cut, z: this.goal.z + dz * cut});}};
    if (this.pointers.size === 1) {
      const from = this.press?.last ?? this.press?.at ?? before; if (this.press) this.press.last = at;
      pull(from, at);
    } else {
      const other = [...this.pointers].find(([id]) => id !== event.pointerId)[1], was = Math.hypot(before[0] - other[0], before[1] - other[1]), now = Math.hypot(at[0] - other[0], at[1] - other[1]), middle = [(at[0] + other[0]) / 2, (at[1] + other[1]) / 2];
      pull([(before[0] + other[0]) / 2, (before[1] + other[1]) / 2], middle);
      const turn = Math.atan2(at[1] - other[1], at[0] - other[0]) - Math.atan2(before[1] - other[1], before[0] - other[0]);
      if (Math.abs(turn) < 1) this.aim({...this.goal, yaw: this.goal.yaw - turn});
      if (was > 8) this.zoom(now / was, middle);
    }
    this.pointers.set(event.pointerId, at); this.tell(true); this.root.style.cursor = 'grabbing';
  }
  up(event) {if (this.turning?.id === event.pointerId) {this.turning = null; return;} super.up(event);}

  // --- thirty pictures a second --------------------------------------------------------------------------------------
  wake() {this.awake = true; if (this.timer || this.still || this.document.hidden) {if (this.still) this.draw(0); return;} this.last = 0; this.timer = this.window.requestAnimationFrame(now => this.step(now));}
  pause() {if (this.timer) this.window.cancelAnimationFrame(this.timer); this.timer = null;}
  sleep() {this.awake = false; this.pause();}
  step(now) {
    this.timer = this.window.requestAnimationFrame(next => this.step(next));
    const passed = this.last ? now - this.last : FRAME_MS;
    if (passed < FRAME_MS - 3) return;
    this.last = now; this.draw(Math.min(passed, 120));
    // A machine that cannot keep up draws fewer points, never fewer pictures.
    this.even += (Math.min(passed, 200) - this.even) * .04;
    const least = this.light ? Math.min(1.5, this.ratio) : Math.min(1, this.ratio);
    if (this.even > 45 && this.seconds > 3 && this.ratio > least) {this.ratio = Math.max(least, this.ratio * .8); this.even = 34; this.renderer.setPixelRatio(this.ratio); this.renderer.setSize(this.size.width, this.size.height);}
  }
  // The map's scale is measured at its centre. On a tilted map the aircraft can be much closer.
  craftSize(pose) {
    const point = this.point3 ??= new T.Vector3();
    const depth = -point.copy(pose).applyMatrix4(this.camera.matrixWorldInverse).z;
    if (depth <= this.camera.near) return 0;
    const pixels = clamp(Math.min(this.size.width, this.size.height) * .09, 48, 72);
    return pixels * this.unit * depth / this.view.d;
  }
  draw(passed) {
    if (!this.size?.width || !this.view || !this.land3?.levels) return;
    const {land3: {shared}, flight} = this; this.seconds += passed / 1000;
    this.follow(passed);
    const {d} = this.view; this.unit = 2 * d * Math.tan(FIELD / 2) / this.size.height;
    shared.time.value = flight.shared.time.value = this.seconds % 3600; shared.reach.value = d; shared.fine.value = clamp(1.5 - d / 60, .15, 1); shared.tall.value = clamp(1.7 - d / 70, .5, 1);
    if (this.land3.houses && shared.grow.value < 1) shared.grow.value = Math.min(1, shared.grow.value + passed / 1100);
    flight.shared.unit.value = this.unit;
    const pose = this.pose(passed), size = pose ? this.craftSize(pose) : 0;
    flight.stand(size ? pose : null, size, this.seconds, this.still ? 1000 : passed);
    if (pose) {flight.sunlight.target.position.set(pose.x, pose.y, pose.z); flight.sunlight.position.set(pose.x - 3, pose.y + 6, pose.z + 4);}
    this.blow(passed);
    // This preview uses its compressed route clock. A held pose is a still.
    if (pose && flight.rig?.finish) {
      const airborne = pose.y > pose.floor + .001;
      flight.rig.finish(this.mood, this.held === null ? passed/1000 : 0,
        {airborne, tilt:pose.tilt, rpm:airborne ? .85 : 0});
    }
    // The aircraft and the weather lie over the map, whatever stands in front of them there.
    const {renderer} = this;
    renderer.autoClear = true; renderer.render(this.scene, this.camera); renderer.autoClear = false; renderer.clearDepth(); renderer.render(flight.over, this.camera);
  }
  destroy() {
    this.sleep(); this.themes.disconnect(); this.document.removeEventListener('visibilitychange', this.seen);
    for (const land of this.lands.values()) land.dispose();
    this.flight.dispose(); for (const mesh of [this.wind, this.falling]) {mesh.geometry.dispose(); mesh.material.dispose();}
    this.renderer.dispose(); this.renderer.forceContextLoss();
    super.destroy();
  }
}
