// The city's shadows and the open sky over its streets, for the pass that draws the air (atmosphere_pass.js).
//
// Two square pictures of how high the city stands, seen straight from above, travel with the eye: a fine one round it and
// a coarse one out to several kilometres. From such a picture the height up to which the sun is taken away at every place
// follows in a dozen cheap passes, each looking twice as far towards the sun as the one before:
//
//   S0 = the heights,   S(k+1) at x = the larger of Sk at x and Sk at x + 2^k steps, less what the sun falls on that way.
//
// One reading then says for a pixel of anything (ground, wall, roof, tree, bridge, water) whether it is in the sun, and
// nothing has to be drawn again for it: the engine's own shadow maps would draw the whole city once more in every frame.
// The city stands still, so a picture is made anew only when the eye has moved on, when houses have come or gone, or when
// the sun stands elsewhere; a few calls a frame, beside the picture in use, which then gives way to it.
import {handheld} from './memory_class.js';
import {SCENE_QUALITY} from './scene_look.js';
import {CityHeightDraws, NO_CITY} from './city_height_draws.js';
import {CITY_HEIGHT_GLSL, SKY_STEPS} from './sun_shade_shader.js';
import {HILL_PLANS, HillShade} from './hill_shade.js';

// `near`, `far`: steps across a ring and metres of one. `slots`: where the two pictures of a ring lie in the one texture,
// one of them in use while the other is made; `sky`: the same for the sky's pictures; `hills`: where the hills lie.
export const SHADE_PLANS = Object.freeze({
  high: {width: 2560, height: 3072, near: {span: 1536, metres: 1.25, slots: [[0, 0], [0, 1536]], sky: [[1536, 2048], [2048, 2048]]},
    far: {span: 1024, metres: 7.5, slots: [[1536, 0], [1536, 1024]]}, hills: [1536, 2560], calls: 26},
  medium: {width: 2048, height: 2560, near: {span: 1280, metres: 1.5, slots: [[0, 0], [0, 1280]], sky: [[1280, 1536], [1280, 2048]]},
    far: {span: 768, metres: 10, slots: [[1280, 0], [1280, 768]]}, hills: [1792, 1536], calls: 22},
  low: {width: 1536, height: 2304, near: {span: 1024, metres: 2, slots: [[0, 0], [0, 1024]], sky: [[1024, 1024], [1024, 1536]]},
    far: {span: 512, metres: 13, slots: [[1024, 0], [1024, 512]]}, hills: [0, 2048], calls: 16},
});
const MOVE_SHARE = .2;          // a picture is made anew when its middle is off by this share of half its width
const AHEAD = .3;               // ...and that middle lies so far ahead of the eye, looking level
const WHOLE_STEPS = 32;         // it moves by whole steps only: a shadow's edge would crawl along otherwise
const SETTLED_MS = 900, LONGEST_WAIT_MS = 3500;   // houses that keep coming: made again when none came for a while, or at last
const DISSOLVE_MS = 900, ARRIVE_MS = 1400, LIGHT_MS = 300;
const LOOK_MS = 420;            // how often the loaded houses are looked through
const FRAME_REACH = 9000;       // metres from its origin at which a level frame has bent too far off the ground
const SUN_MOVED = .006;         // radians
const TALLEST = 420;            // metres; no shadow is longer than this one's

// How many passes reach the end of the longest shadow.
export function shadowPasses(span, metres, tangent) {
  const steps = Math.min(span, TALLEST / Math.max(.05, tangent) / metres);
  return Math.max(1, Math.ceil(Math.log2(steps)));
}
// The middle of a ring: ahead of the eye, on whole steps.
export function ringMiddle(eye, ahead, {span, metres}) {
  const unit = WHOLE_STEPS * metres, reach = span * metres / 2 * AHEAD;
  return [Math.round((eye[0] + ahead[0] * reach) / unit) * unit, Math.round((eye[1] + ahead[1] * reach) / unit) * unit];
}
export const ringLeft = (eye, ahead, middle, {span, metres}) => {
  const half = span * metres / 2, reach = half * AHEAD;
  return Math.hypot(eye[0] + ahead[0] * reach - middle[0], eye[1] + ahead[1] * reach - middle[1]) > half * MOVE_SHARE;
};

const FROM = 'precision highp sampler2D;\nuniform sampler2D u_from;\nuniform sampler2D u_with;\nuniform vec4 u_way;\n';
const PASSES = {
  // Two pictures of heights into one, or one pass further along the sun.
  spread: `${FROM}
vec2 heights(ivec2 p){return u_way.w>0.?vec2(texelFetch(u_from,p,0).r,texelFetch(u_with,p,0).r):texelFetch(u_from,p,0).rg;}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),q=p+ivec2(int(u_way.x),0);
  vec2 here=heights(p);
  if(q.x<int(u_way.z))here=max(here,heights(q)-u_way.y);
  out_FragColor=vec4(here,0.,1.);
}`,
  // What stands beyond the edge of the fine ring on the sun's side throws its shadow in as well: the coarse ring knows how
  // high that reaches at the edge, and from there it falls with the sun.
  edge: `${FROM}
uniform vec4 u_rim;   // the coarse ring's steps at the fine one's lower corner on the sun's side, and along that side
uniform vec4 u_rimAt; // where the coarse shadows lie, their span, 1 when there are any
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec2 here=texelFetch(u_from,p,0).rg;
  vec2 rim=u_rim.xy+u_rim.zw*(gl_FragCoord.y/u_way.z);
  if(u_rimAt.w>0.&&all(greaterThanEqual(rim,vec2(0.)))&&all(lessThan(rim,vec2(u_rimAt.z)))){
    vec2 beyond=texelFetch(u_with,ivec2(rim)+ivec2(u_rimAt.xy),0).rg;
    here=max(here,beyond-u_way.y*(u_way.z-gl_FragCoord.x));
  }
  out_FragColor=vec4(here,0.,1.);
}`,
  // How much of a small square the city covers, and the mean of its height there. Crowns count for less: sky shows through.
  shrink: `${FROM}
void main(){
  int n=int(u_way.x);ivec2 p=ivec2(gl_FragCoord.xy)*n;
  vec2 sum=vec2(0.);
  for(int y=0;y<n;y++)for(int x=0;x<n;x++){
    float city=texelFetch(u_from,p+ivec2(x,y),0).r,crown=texelFetch(u_with,p+ivec2(x,y),0).r;
    if(city>${NO_CITY / 2}.)sum+=vec2(city,1.);
    else if(crown>${NO_CITY / 2}.)sum+=vec2(crown,1.)*u_way.y;
  }
  out_FragColor=vec4(sum/float(n*n),0.,1.);
}`,
  // A soft mean along one direction. The first two take x, y (a few metres round); the other two z, w (across a street).
  blur: `${FROM}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),way=ivec2(u_way.xy);
  vec4 own=texelFetch(u_from,p,0);
  bool wide=u_way.w>0.;
  vec3 sum=vec3(0.);
  int reach=int(ceil(u_way.z*2.2)),skip=wide?max(1,reach/9):1;
  for(int i=-reach;i<=reach;i+=skip){
    vec4 v=texelFetch(u_from,clamp(p+way*i,ivec2(0),ivec2(${SKY_STEPS - 1})),0);
    float part=exp(-float(i*i)/(2.*u_way.z*u_way.z));
    sum+=vec3(wide&&u_way.w<1.5?v.xy:wide?v.zw:v.xy,1.)*part;
  }
  sum.xy/=sum.z;
  out_FragColor=wide?vec4(own.xy,sum.xy):vec4(sum.xy,0.,1.);
}`,
  // The hills as they are, into theirs.
  lay: `${FROM}
void main(){out_FragColor=texelFetch(u_from,ivec2(gl_FragCoord.xy-u_way.xy),0);}`,
  // Into its place in the one texture.
  settle: `${FROM}
uniform sampler2D u_and;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy-u_way.xy);
  vec2 beside=u_way.z>0.?texelFetch(u_with,ivec2(vec2(p)*u_way.z),0).zw:vec2(texelFetch(u_with,p,0).r,texelFetch(u_and,p,0).r);
  out_FragColor=vec4(texelFetch(u_from,p,0).rg,beside);
}`,
};

export class SunShade {
  constructor(C, scene, {now = () => performance.now(), reach = FRAME_REACH} = {}) {
    Object.assign(this, {C, scene, now, reach});
    const v4 = () => new C.Cartesian4();
    this.values = {span: v4(), mix: v4(), bias: v4(), sun: v4(), sky: v4(), lowSun: v4(), lowSky: v4()};
    this.blank = new C.Matrix4(); this.up = new C.Cartesian3(); this.toLight = new C.Cartesian3();
    this.rings = null; this.presence = 0; this.failed = false; this.version = 0;
    const field = {u_shadeField: () => this.atlas ?? this.hillTexture ?? scene.context?.defaultTexture,
      u_shadeNear: () => this.placed('near', 'front'), u_shadeSpan: () => this.values.span};
    this.uniforms = {...field,
      u_shadeNearOld: () => this.placed('near', 'back'), u_shadeFar: () => this.placed('far', 'front'), u_shadeFarOld: () => this.placed('far', 'back'),
      u_shadeMix: () => this.values.mix, u_shadeBias: () => this.values.bias, u_shadeSun: () => this.values.sun, u_shadeSky: () => this.values.sky,
      u_shadeHills: () => this.placedHills(), u_lowSun: () => this.values.lowSun, u_lowSky: () => this.values.lowSky};
    this.shared = {uniforms: field, glsl: CITY_HEIGHT_GLSL};
  }
  static able(C, scene) {
    const context = scene?.context;
    return Boolean(context?.webgl2 && context.colorBufferHalfFloat && C.Framebuffer && C.VertexArray && C.PolygonPipeline && C.Cesium3DTileset);
  }

  // Once a frame, before the scene is drawn. `look` is what scene_look.js says of the light and the quality. The sun is taken
  // from there and not from the scene, whose light travels for a moment when the time of day is changed: one new picture is
  // drawn for where it is going, not one for every step of the way.
  update(look, east, north) {
    const plan = handheld() ? null : SHADE_PLANS[Object.keys(SCENE_QUALITY).find(name => SCENE_QUALITY[name] === look.quality)];
    const now = this.now(), step = Math.min(120, Math.max(0, now - (this.seenAt ?? now)));
    this.seenAt = now;
    if (this.failed || !plan || !SunShade.able(this.C, this.scene)) {
      this.close(); this.light(look, step);
      // Without the city's shadows the hills still have theirs: a phone has room for that one small picture.
      if (!this.failed && look.shade.low > 0 && this.scene.context?.webgl2) try { this.alone(look, east, north, step); } catch { this.failed = true; this.close(); }
      return;
    }
    try {
      if (this.plan !== plan) { this.close(); this.open(plan); }
      this.light(look, step);
      if (!this.linked()) return;
      this.aimAt(look, east, north);
      this.dissolve(step);
      this.hillsHere(look, step);
      this.work(plan.calls * (this.scene.aerodtCovered ? 6 : 1));
    } catch (error) {
      // A card that cannot do one of these steps keeps the scene as it is without them.
      this.failed = true; this.close();
      console.warn('sun shade', error);
    }
  }
  aimAt(look, east, north) {
    const up = this.C.Cartesian3.cross(east, north, this.up), [e, n, u] = look.light.vector, {toLight} = this;
    for (const axis of ['x', 'y', 'z']) toLight[axis] = east[axis] * e + north[axis] * n + up[axis] * u;
    this.aim(toLight, up);
  }
  // The shadows of the hills, while the sun is low enough for them (hill_shade.js). True when a new picture has come.
  hillsHere(look, step, plan = HILL_PLANS.desk) {
    const {low} = look.shade, {C} = this, eye = this.scene.camera;
    if (!this.hills && !(low > 0)) return false;
    this.hills ??= new HillShade(C, this.scene, plan, {now: this.now});
    const at = this.local(eye.positionWC), way = eye.directionWC;
    const came = this.hills.update(this.frame, at, [C.Cartesian3.dot(way, this.frame.x), C.Cartesian3.dot(way, this.frame.y)], low, step);
    if (came) this.layHills();
    return came;
  }
  hillPicture() {
    const {C, scene: {context}} = this, {span, front: {texels}} = this.hills, {LINEAR} = C.TextureMagnificationFilter;
    this.hillTexture?.destroy();
    return this.hillTexture = new C.Texture({context, width: span, height: span, pixelFormat: C.PixelFormat.RGBA, pixelDatatype: C.PixelDatatype.HALF_FLOAT, flipY: false,
      source: {width: span, height: span, arrayBufferView: texels}, sampler: new C.Sampler({minificationFilter: C.TextureMinificationFilter.LINEAR, magnificationFilter: LINEAR})});
  }
  layHills() {
    const {span} = this.hills, from = this.hillPicture();
    if (!this.plan) return;
    this.pass('lay', {from}, this.pictures.all, span, this.plan.hills, this.plan.hills);
    // Whoever draws outside the engine's frame leaves nothing bound (sky_dome.js letGo).
    this.scene.context.endFrame?.();
    this.hillTexture.destroy(); this.hillTexture = null;
  }
  alone(look, east, north, step, plan = HILL_PLANS.hand) {
    this.aimAt(look, east, north);
    this.hillsHere(look, step, plan);
  }
  // From kilometres above no shade of a house is seen, only that of the hills over a wide land (overview_air.js).
  above(look, east, north) {
    const now = this.now(), step = Math.min(120, Math.max(0, now - (this.seenAt ?? now)));
    this.seenAt = now;
    this.light(look, step);
    if (!this.failed && look.shade.low > 0 && this.scene.context?.webgl2) try { this.alone(look, east, north, step, HILL_PLANS.above); } catch { this.failed = true; }
  }
  placedHills() {
    const front = this.hills?.front, {presence} = this.hills ?? {};
    if (!front || !(presence > 0) || !(this.atlas || this.hillTexture)) return this.blank;
    front.eyeX = undefined;
    const [left, bottom] = this.plan?.hills ?? [0, 0], {span, metres} = this.hills;
    const m = this.placedIn(front, {span, metres}, left, bottom, span, presence * presence * (3 - 2 * presence));
    return m ?? this.blank;
  }

  open(plan) {
    const {C, scene: {context}} = this;
    this.plan = plan;
    this.scene.aerodtHeightCasters ??= new Set();
    const nearest = new C.Sampler({minificationFilter: C.TextureMinificationFilter.NEAREST, magnificationFilter: C.TextureMagnificationFilter.NEAREST});
    const linear = new C.Sampler({minificationFilter: C.TextureMinificationFilter.LINEAR, magnificationFilter: C.TextureMagnificationFilter.LINEAR});
    // Register each allocation before the next one can fail. The framebuffer
    // assumes ownership of its texture as soon as construction succeeds.
    this.pictures = {};
    const picture = (name, width, height, pixelFormat, sampler = nearest) => {
      const texture = new C.Texture({context, width, height, pixelFormat, pixelDatatype: C.PixelDatatype.HALF_FLOAT, sampler});
      let framebuffer;
      try { framebuffer = new C.Framebuffer({context, colorTextures: [texture], destroyAttachments: true}); }
      catch (error) { texture.destroy(); throw error; }
      this.pictures[name] = {texture, framebuffer};
      const status = framebuffer.status;
      if (status !== undefined && status !== 36053) throw new Error('no picture of heights');
    };
    const {RED, RG, RGBA} = C.PixelFormat, span = plan.near.span;
    picture('all', plan.width, plan.height, RGBA, linear);
    picture('city', span, span, RED); picture('crowns', span, span, RED);
    picture('one', span, span, RG); picture('two', span, span, RG);
    picture('sky', SKY_STEPS, SKY_STEPS, RGBA); picture('soft', SKY_STEPS, SKY_STEPS, RGBA);
    this.atlas = this.pictures.all.texture;
    this.passState = new C.PassState(context);
    this.states = new Map();
    this.way = new C.Cartesian4(); this.rim = new C.Cartesian4(); this.rimAt = new C.Cartesian4();
    this.input = {};
    const uniformMap = {u_from: () => this.input.from, u_with: () => this.input.with ?? this.input.from, u_and: () => this.input.and ?? this.input.from,
      u_way: () => this.way, u_rim: () => this.rim, u_rimAt: () => this.rimAt};
    this.passes = {};
    for (const [name, source] of Object.entries(PASSES)) {
      this.passes[name] = context.createViewportQuadCommand(source, {uniformMap, owner: this});
    }
    this.draws = new CityHeightDraws(C, this.scene);
    const ring = (name, {slots, sky, ...size}) => ({name, ...size, slots, sky, front: null, back: null, mix: 1, key: null, changed: null});
    this.rings = {near: ring('near', plan.near), far: ring('far', plan.far)};
    const {span: spans} = this.values;
    spans.x = plan.near.span; spans.y = plan.near.metres; spans.z = plan.far.span; spans.w = plan.far.metres;
    this.presence = 0; this.job = null; this.frame = null; this.lookedAt = -Infinity;
    this.scene.aerodtShadeField = this.shared;
  }
  // Every program is translated beside the frames, before the first of them is asked for.
  linked() {
    if (this.ready) return true;
    const {C, scene: {context, frameState}} = this, compiler = C.DrawCommand.prototype.aerodtParallelCompile;
    const programs = [...this.draws.links, ...Object.values(this.passes).map(pass => pass.shaderProgram)];
    if (compiler?.warm) {
      let left = 0;
      for (const program of programs) if (!compiler.warm(context._gl, program, frameState?.frameNumber, 0, false, !this.scene.aerodtCovered)) left++;
      if (left) return false;
    }
    this.ready = true;
    return true;
  }
  // A new time of day or weather is passed into, as the sky is.
  light(look, step = Infinity) {
    const {sun, sky, mix, lowSun, lowSky} = this.values, {shade} = look;
    const goal = [...shade.sun, shade.ground, ...shade.sky, shade.wall, shade.strength, ...shade.lowSun, shade.low, ...shade.lowSky, shade.level];
    const part = 1 - Math.exp(-step / LIGHT_MS), now = this.lit = this.lit?.map((v, i) => v + (goal[i] - v) * part) ?? goal;
    [sun.x, sun.y, sun.z, sun.w, sky.x, sky.y, sky.z, sky.w, this.strength,
      lowSun.x, lowSun.y, lowSun.z, lowSun.w, lowSky.x, lowSky.y, lowSky.z, lowSky.w] = now;
    if (now.some((v, i) => Math.abs(v - goal[i]) > .003)) this.scene.requestRender?.();
    const leaves = Math.max(0, Math.min(1, this.scene.aerodtLeafShare ?? 1));
    this.leaves = leaves;
    // Bare crowns throw thin streaks by themselves (groves_shader.js CAP_FRAGMENT); pines and hedges shade as ever.
    mix.w = .52 + .28 * leaves;
  }

  // The level frame the pictures lie in: x towards the sun along the ground, y to its left, and up.
  aim(toLight, up) {
    const {C, scene} = this, c3 = C.Cartesian3, eye = scene.camera.positionWC, old = this.frame;
    const place = scene.camera.positionCartographic;
    if (old && c3.angleBetween(toLight, old.sun) < SUN_MOVED) {
      if (c3.distance(eye, old.origin) < this.reach) return;
      // Reach is distance along the land. A portrait overview can be
      // >50 km above a 24 km frame even when the camera never moves.
      const below = c3.fromRadians(place.longitude, place.latitude, old.height, undefined, this.below ??= new c3());
      if (c3.distance(below, old.origin) < this.reach) return;
    }
    const ground = scene.globe?.getHeight?.(place);
    const height = Number.isFinite(ground) ? Math.round(ground) : 40;
    const origin = c3.fromRadians(place.longitude, place.latitude, height, undefined, new c3());
    const high = c3.clone(up, new c3()), y = c3.normalize(c3.cross(high, toLight, new c3()), new c3()), x = c3.cross(y, high, new c3());
    const rise = c3.dot(toLight, high);
    this.frame = {origin, height, x, y, up: high, sun: c3.clone(toLight, new c3()), tangent: Math.max(.05, rise / Math.sqrt(Math.max(1e-6, 1 - rise * rise)))};
    this.job = null; this.lookedAt = -Infinity;
  }
  // A world place in the frame: metres along x and y, and height.
  local(place, frame = this.frame) {
    const {origin, x, y, up} = frame, a = place.x - origin.x, b = place.y - origin.y, c = place.z - origin.z;
    return [a * x.x + b * x.y + c * x.z, a * y.x + b * y.y + c * y.z, a * up.x + b * up.y + c * up.z];
  }

  dissolve(step) {
    const {near, far} = this.rings, {mix, bias} = this.values;
    for (const ring of [near, far]) if (ring.mix < 1) {
      ring.mix = Math.min(1, ring.mix + step / DISSOLVE_MS);
      this.scene.requestRender?.();
    }
    if (near.front && this.presence < 1) { this.presence = Math.min(1, this.presence + step / ARRIVE_MS); this.scene.requestRender?.(); }
    const ease = t => t * t * (3 - 2 * t);
    mix.x = ease(near.mix); mix.y = ease(far.mix); mix.z = ease(this.presence) * this.strength;
    const {tangent} = this.frame, low = this.values.lowSun.w;
    // The place asked for lies a step and a half nearer to the sun, so that no roof shades itself.
    bias.x = 1.5 * near.metres * tangent + .35; bias.y = .3 + .3 * near.metres * Math.min(1, tangent) + .7 * low;
    bias.z = 1.5 * far.metres * tangent + .8; bias.w = .6 + .3 * far.metres * Math.min(1, tangent) + 2.2 * low;   // long shadows end softly
  }

  // What the air pass needs of one picture for the eye the scene is drawn with, which may be a second one.
  placed(name, side) {
    const ring = this.rings?.[name], field = ring?.[side];
    if (!field) return this.blank;
    const [left, bottom] = ring.slots[field.slot], sky = ring.sky?.[field.slot] ?? [0, 0];
    return this.placedIn(field, ring, left, bottom, sky[0], sky[1]) ?? this.blank;
  }
  // The four numbers in the last row are for the shader to know where to read.
  placedIn(field, {span, metres}, ...last) {
    const eye = this.scene.context?.uniformState?.inverseView;
    if (!eye) return null;
    if (field.eyeX !== eye[12] || field.eyeY !== eye[13] || field.eyeZ !== eye[14]) {
      field.eyeX = eye[12]; field.eyeY = eye[13]; field.eyeZ = eye[14];
      const {frame: {x, y, up}, middle} = field, m = field.matrix;
      const [a, b, h] = this.local({x: eye[12], y: eye[13], z: eye[14]}, field.frame);
      m[0] = x.x / metres; m[4] = x.y / metres; m[8] = x.z / metres; m[12] = (a - middle[0]) / metres + span / 2;
      m[1] = y.x / metres; m[5] = y.y / metres; m[9] = y.z / metres; m[13] = (b - middle[1]) / metres + span / 2;
      m[2] = up.x; m[6] = up.y; m[10] = up.z; m[14] = h;
      [m[3], m[7], m[11], m[15]] = last;
    }
    return field.matrix;
  }

  // One picture at a time, the coarse one first: the fine one takes its far shadows from it.
  work(calls) {
    const now = this.now();
    if (!this.job && now - this.lookedAt >= LOOK_MS) { this.lookedAt = now; this.job = this.next(now); }
    while (this.job && calls > 0) {
      const {done, value} = this.job.next();
      if (done) { this.job = null; this.lookedAt = -Infinity; break; }
      calls -= value;
    }
    if (this.job) this.scene.requestRender?.();
  }
  next(now) {
    const {C, scene, frame, rings} = this, c3 = C.Cartesian3;
    const eye = this.local(scene.camera.positionWC), look = scene.camera.directionWC;
    const ahead = [c3.dot(look, frame.x), c3.dot(look, frame.y)];
    for (const ring of [rings.far, rings.near]) {
      if (ring.mix < 1) continue;   // the picture before is still seen
      const front = ring.front, turned = front?.frame !== frame;
      const moved = turned || ringLeft(eye, ahead, front.middle, ring);
      const middle = moved ? ringMiddle(eye, ahead, ring) : front.middle, half = ring.span * ring.metres / 2;
      const near = (centre, radius) => {
        const [a, b] = this.local(centre);
        return Math.abs(a - middle[0]) < half + radius && Math.abs(b - middle[1]) < half + radius;
      };
      const parts = this.draws.collect(near, this.skip);
      const key = [...parts.tiles, ...parts.fixed, ...parts.cuts, ...parts.stands?.map(one => one.command) ?? [], parts.deck, this.casters(), this.leaves > .5];
      const same = ring.key?.length === key.length && ring.key.every((one, i) => one === key[i]);
      if (!moved) {
        if (same) { ring.changed = null; continue; }
        const {changed} = ring;
        if (!changed || changed.key.length !== key.length || changed.key.some((one, i) => one !== key[i])) ring.changed = {key, since: changed?.since ?? now, at: now};
        if (now - ring.changed.at < SETTLED_MS && now - ring.changed.since < LONGEST_WAIT_MS) continue;
      }
      if (!parts.tiles.length && !parts.fixed.length && !front) continue;
      ring.changed = null; ring.key = key;
      return this.draw(ring, middle, parts);
    }
    return null;
  }
  // The crowns are drawn by others. They change when a grove comes or goes: `version` on the function says so.
  casters() {
    let sum = '';
    for (const caster of this.scene.aerodtHeightCasters ?? []) sum += `${caster.version ?? 0},`;
    return sum;
  }

  state(left, bottom, size, largest = false) {
    const key = `${left},${bottom},${size},${largest}`, {C} = this;
    if (!this.states.has(key)) {
      const viewport = new C.BoundingRectangle(left, bottom, size, size), one = C.BlendFunction.ONE, {MAX} = C.BlendEquation;
      this.states.set(key, C.RenderState.fromCache({viewport, depthTest: {enabled: false}, depthMask: false, cull: {enabled: false},
        ...(largest ? {blending: {enabled: true, equationRgb: MAX, equationAlpha: MAX, functionSourceRgb: one, functionSourceAlpha: one,
          functionDestinationRgb: one, functionDestinationAlpha: one}} : {})}));
    }
    return this.states.get(key);
  }
  pass(name, input, target, size, [x = 0, y = 0, z = 0, w = 0], [left, bottom] = [0, 0]) {
    const command = this.passes[name], {way} = this;
    this.input = input;
    way.x = x; way.y = y; way.z = z; way.w = w;
    command.framebuffer = target.framebuffer; command.renderState = this.state(left, bottom, size);
    this.scene.context.draw(command, this.passState);
    this.input = {};
    return Math.max(1, size * size / 175000);   // counted as calls: a pass over a picture weighs more than a house
  }
  *draw(ring, middle, parts) {
    const {C, scene, frame, pictures: {all, city, crowns, one, two, sky, soft}} = this, {context} = scene;
    const {span, metres} = ring, half = span * metres / 2, {x, y, up, tangent} = frame, c3 = C.Cartesian3;
    const origin = c3.add(frame.origin, c3.add(c3.multiplyByScalar(x, middle[0], new c3()), c3.multiplyByScalar(y, middle[1], new c3()), new c3()), new c3());
    const place = new C.Matrix4(x.x / half, x.y / half, x.z / half, 0, y.x / half, y.y / half, y.z / half, 0, up.x, up.y, up.z, 0, 0, 0, 0, 1);
    const view = {context, origin, east: x, north: y, up, half, size: span, place, passState: this.passState,
      framebuffer: city.framebuffer, renderState: this.state(0, 0, span, true), replaceState: this.state(0, 0, span)};
    for (const {framebuffer} of [city, crowns])
      context.clear(new C.ClearCommand({color: new C.Color(NO_CITY, 0, 0, 1), framebuffer}), this.passState);
    yield 1;
    yield* this.draws.draw(parts, view);
    // Trees are drawn by whoever plants them.
    const compiler = C.DrawCommand.prototype.aerodtParallelCompile, green = {...view, framebuffer: crowns.framebuffer};
    for (const caster of scene.aerodtHeightCasters ?? []) {
      let commands = [];
      try { commands = caster(green) ?? []; } catch { /* its trees stay without a shadow */ }
      for (const command of commands) {
        while (compiler?.warm && command.shaderProgram && !compiler.warm(context._gl, command.shaderProgram, scene.frameState?.frameNumber)) yield Infinity;
        context.draw(command, this.passState); yield 1;
      }
    }
    // Shadows.
    let from = one, to = two, first = 1;
    for (let k = 0, passes = shadowPasses(span, metres, tangent); k < passes; k++) {
      const reach = 2 ** k;
      yield this.pass('spread', first ? {from: city.texture, with: crowns.texture} : {from: from.texture}, to, span, [reach, reach * metres * tangent, span, first]);
      first = 0; [from, to] = [to, from];
    }
    const wide = this.rings.far.front;
    if (ring.name === 'near' && wide?.frame === frame) {
      const {rim, rimAt} = this, far = this.rings.far, scale = metres / far.metres;
      rim.x = (middle[0] + half - wide.middle[0]) / far.metres + far.span / 2; rim.y = (middle[1] - half - wide.middle[1]) / far.metres + far.span / 2;
      rim.z = 0; rim.w = span * scale;
      [rimAt.x, rimAt.y] = far.slots[wide.slot]; rimAt.z = far.span; rimAt.w = 1;
      yield this.pass('edge', {from: from.texture, with: all.texture}, to, span, [0, metres * tangent, span]);
      [from, to] = [to, from];
    }
    // The open sky.
    const step = span * metres / SKY_STEPS, close = Math.max(1, 8 / step), across = Math.max(1.5, 42 / step);
    yield this.pass('shrink', {from: city.texture, with: crowns.texture}, sky, SKY_STEPS, [span / SKY_STEPS, .2 + .3 * this.leaves]);
    yield this.pass('blur', {from: sky.texture}, soft, SKY_STEPS, [1, 0, close, 0]);
    yield this.pass('blur', {from: soft.texture}, sky, SKY_STEPS, [0, 1, close, 0]);
    yield this.pass('blur', {from: sky.texture}, soft, SKY_STEPS, [1, 0, across, 1]);
    const slot = ring.front ? 1 - ring.front.slot : 0;
    if (ring.sky) {
      yield this.pass('blur', {from: soft.texture}, sky, SKY_STEPS, [0, 1, across, 2]);
      const [left, bottom] = ring.sky[slot];
      yield this.pass('settle', {from: sky.texture, with: sky.texture}, all, SKY_STEPS, [left, bottom, 1], [left, bottom]);
      yield this.pass('settle', {from: from.texture, with: city.texture, and: crowns.texture}, all, span, ring.slots[slot], ring.slots[slot]);
    } else {
      yield this.pass('blur', {from: soft.texture}, sky, SKY_STEPS, [0, 1, across, 2]);
      yield this.pass('settle', {from: from.texture, with: sky.texture}, all, span, [...ring.slots[slot], SKY_STEPS / span], ring.slots[slot]);
    }
    if (this.frame !== frame) return;
    ring.back = ring.front;
    ring.front = {frame, middle, slot, matrix: new C.Matrix4()};
    ring.mix = ring.back ? 0 : 1;
    this.version++;
    scene.requestRender?.();
  }

  clear() {
    this.close(); this.hills?.clear(); this.hills = null; this.hillTexture?.destroy(); this.hillTexture = null;
    this.lit = null; this.frame = null; this.values.lowSun.w = 0;
  }
  // The city's pictures alone go: the light goes on.
  close() {
    this.job = null; this.values.mix.z = 0; this.values.span.x = this.values.span.z = 0;
    if (!this.plan && !this.rings) return;
    this.ready = false; this.plan = null; this.frame = null; this.presence = 0;
    this.hills?.clear(); this.hills = null;
    this.rings = null; this.atlas = null;
    if (this.scene.aerodtShadeField === this.shared) this.scene.aerodtShadeField = null;
    for (const {framebuffer} of Object.values(this.pictures ?? {})) if (!framebuffer.isDestroyed?.()) framebuffer.destroy();
    for (const {shaderProgram} of Object.values(this.passes ?? {})) if (!shaderProgram.isDestroyed?.()) shaderProgram.destroy();
    this.draws?.destroy();
    this.pictures = this.passes = this.draws = null;
    this.passState = this.states = this.input = null;
  }
}
