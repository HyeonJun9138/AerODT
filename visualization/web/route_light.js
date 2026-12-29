// The network from high up: every route a fine path of light, with a thin bright middle, a soft glow and, by day, a deeper
// tone under it that parts it from the bright ground. Paths go into each other along the curves that are flown there, they
// are stronger where more is flown, and in the direction of travel soft waves of light run along them, one for every flight
// of the hour (route_light_paths.js), both ways side by side. Where nobody has said what is flown, or nothing is, a path
// lies calm.
//
// It takes the place of the corridors, their lines and waypoints as the camera rises (overview_share.js), and gives it back
// on the way down. The whole network is one draw with one program. What moves is told by a few numbers a picture: how far
// the waves have run, the light of the hour, the camera's height. Vertices are written again only when the network or the
// traffic changes, and a colour when something is pointed at or warned of.
import {overviewShare, unveiled} from './overview_share.js';
import {handheld} from './memory_class.js';
import {heldBack} from './parallel_shader_compile.js';
import {WAVE_LOOP_M, lightPaths, pathWaves, pathWeight} from './route_light_paths.js';

const STATIC = 11, MOVING = 8;                 // numbers a vertex
const PATH_REACH_M = 260000;                   // no path is drawn from farther away
const PASSING_MS = 260, SWELL_MS = 900;        // coming and going of the whole, and of its waves
const COMING_MS = 8000;                        // how long its first picture may take before the corridors are shown instead
const RISE_M = 420;                            // how long a curve takes to come out of the one it lies on
const HUSHED = .5;                             // left of it while the network steps back for a followed flight
const WAVE_PACE_HZ = 12;                       // how often a page that rests is asked for a picture of the waves
const WAVE_TAIL_PX = 104;
const smooth = (from, to, value) => {const t = Math.max(0, Math.min(1, (value - from) / (to - from))); return t * t * (3 - 2 * t);};

// Metres of the common way the waves run in a second: a calm pace on the screen from every height.
export const wavePace = heightM => Math.max(420, Math.min(4200, 1150 * Math.pow(Math.max(1, heightM) / 24000, .62)));

const VERTEX = `
in vec3 position;    // metres from the middle of the network
in vec3 way;         // where the path goes, a unit long
in vec4 place;       // left (1) or right (-1) edge, beyond the beginning (-1) or the end (1), metres to the nearest deck, how much of it there is
in vec4 wave;        // metres between two waves there and back, and where in their common way this place is
in vec4 look;        // how strong the path is, whether it is flown both ways, what goes down to a deck (1 climbs, 2 approaches, 3 both) and, as its fraction, how far down it is (0 to .49), how strong it was
in vec4 tone;        // a colour of its own and how much of it
in vec4 pick;
uniform vec4 u_view;     // a buffer pixel at one metre (m), or at any distance; 1 where the map is flat; width of a CSS pixel; camera height
uniform vec4 u_air;      // extinction at sea level, scale height, strength of the haze; share of the paths that is there
uniform mat3 u_ways;     // of its last column the second: how far the strength has gone from what it was to what it is
out vec4 v_at;           // across and beyond the end (in halves of the width), metres to the nearest deck, metres a pixel along the path
out vec4 v_size;         // half the width (CSS px), size for the distance, strength, presence
out vec3 v_run;          // where both waves are here, and what goes down to a deck
out float v_left;          // how much of the path is left here: it melts into the light of its deck
flat out vec3 v_wave;    // the two distances, half the space between both ways
out vec4 v_tone;
flat out vec4 v_pick;
void main(){
  vec3 eye=(czm_modelView*vec4(position,1.)).xyz,ahead=(czm_modelView*vec4(way,0.)).xyz;
  bool flatMap=u_view.y>.5;
  vec3 ray=flatMap?vec3(0.,0.,-1.):normalize(eye);
  float away=flatMap?u_view.w:max(1.,length(eye)),px=(flatMap?u_view.x:u_view.x*max(1.,-eye.z))*u_view.z;
  // Smaller towards the horizon, by less than everything else is.
  float size=flatMap?1.:clamp(sqrt(1.75*u_view.w/away),.5,1.);
  // From so high that the whole network is a small thing its paths are finer.
  size*=mix(1.,.72,smoothstep(14000.,34000.,u_view.w));
  float strong=mix(look.w,look.x,u_ways[2].y),own=tone.a;
  float wide=(mix(11.,17.5,strong)+2.5*own)*size+1.5;
  vec3 across=cross(ahead,ray);
  float seen=length(across);                       // how much of its length is seen: 0 looking along it
  across=seen>.0001?across/seen:vec3(1.,0.,0.);
  vec3 onward=ahead-ray*dot(ahead,ray);
  onward/=max(length(onward),.0001);
  vec3 at=eye+(across*place.x+onward*place.y)*wide*px;
  v_at=vec4(place.x,abs(place.y),place.z,px/max(seen,.08));
  float there=place.w*(1.-smoothstep(.62,1.,away/${PATH_REACH_M.toFixed(1)}));
  if(u_air.x>0.&&!flatMap){
    float rise=max(200.,u_view.w-500.),deep=u_air.x*away*u_air.y*(exp(-500./u_air.y)-exp(-(500.+rise)/u_air.y))/rise;
    there*=mix(.42,1.,1.-(1.-exp(-deep))*u_air.z);
  }
  v_size=vec4(wide,size,strong,there*u_air.w);
  v_run=vec3(wave.zw,look.z);v_left=place.w;v_wave=vec3(wave.xy,1.55*look.y*size);
  v_tone=tone;v_pick=pick;
  gl_Position=czm_projection*vec4(at,1.);
  czm_vertexLogDepth();
}`;

const FRAGMENT = `
in vec4 v_at;
in vec4 v_size;
in vec3 v_run;
in float v_left;
flat in vec3 v_wave;
in vec4 v_tone;
flat in vec4 v_pick;
uniform vec4 u_wave;     // how far the waves have run (m), their strength, length of a tail (CSS px), buffer pixels to a CSS pixel
uniform vec4 u_dress;    // daylight, how far from the decks the light has come (m), softness of its front (m), 1 while it comes
uniform mat3 u_ways;     // the colours of a climb and of an approach; how much of them is shown
uniform float u_asked;   // 1 while it is asked what lies under the pointer
uniform float u_layer;   // 0 all of it at once; 1 the ground made ready for it, 2 the light alone
// A drop of light that runs along the path, at a place that many metres behind its head: half its width here (CSS px), how
// bright it is, and the shine round its head.
vec3 dropAt(float behind,float apart,float metresPixel,float head){
  if(apart<=0.)return vec3(1.,0.,0.);
  float back=mod(behind,apart)/metresPixel,room=apart/metresPixel,ahead=room-back,tail=min(u_wave.z,room*.58),near=min(back,ahead);
  // It comes up quickly and goes down slowly, as a wave does: the front within a few pixels, the tail over its whole length.
  float left=max(0.,1.-back/tail),front=max(0.,1.-ahead/(3.2*head)),there=smoothstep(10.,34.,room)*u_wave.y;
  return vec3(max(head*max(pow(left,1.2),sqrt(front)),.8),max(pow(left,2.3),front*front*(3.-2.*front))*there,exp(-near*near/56.)*there);
}
void main(){
  float shown=v_size.w;
  if(u_dress.w>0.)shown*=1.-smoothstep(u_dress.y-u_dress.z,u_dress.y,v_at.z);
  if(shown<.004)discard;
  float y=v_at.x*v_size.x,d=length(vec2(y,v_at.y*v_size.x)),size=v_size.y,strong=v_size.z,own=v_tone.a,day=u_dress.x;
  // The line itself is what one points at, not its shine, and at the deck it is the vertiport.
  if(u_asked>.5&&(d>max(5.,2.4*size+3.)||v_left<.6))discard;
  vec3 tint=v_tone.rgb;
  // What goes up from a deck and what comes down to it are told apart where the network is worked on, side by side where
  // both do, and the colour comes softly.
  float leads=floor(v_run.z+.002);
  if(leads>.5&&own<.01){
    tint=mix(u_ways[1],u_ways[0],leads<1.5?1.:leads<2.5?0.:smoothstep(-1.6,1.6,y));own=u_ways[2].x*clamp((v_run.z-leads)/.49,0.,1.);
  }
  float fine=1./u_wave.w;
  float head=mix(2.2,3.1,strong)*size;
  vec3 there=dropAt(u_wave.x-v_run.x,v_wave.x,v_at.w,head),home=dropAt(u_wave.x-v_run.y,v_wave.y,v_at.w,head);
  // Each way keeps to its right.
  float lane=v_wave.z,yThere=length(vec2(y+lane,v_at.y*v_size.x)),yHome=length(vec2(y-lane,v_at.y*v_size.x));
  float halfCore=max((mix(.50,1.45,strong)+.75*own)*size,.56*fine);
  float core=clamp((halfCore-d)/fine+.5,0.,1.)*mix(.74,1.,max(strong,own));
  float reach=mix(1.9,4.1,strong)*size+1.3*own,far=(4.2+3.2*strong)*size,glow=exp(-d*d/(2.*reach*reach)),veil=exp(-d*d/(2.*far*far));
  // Soft across as along: light, no pill.
  float drop=max(exp(-1.1*pow(yThere/there.x,2.))*there.y,exp(-1.1*pow(yHome/home.x,2.))*home.y);
  float halo=max(max(there.y*.55,there.z)*exp(-yThere*yThere/(24.*size*size)),max(home.y*.55,home.z)*exp(-yHome*yHome/(24.*size*size)));
  // By day a path of light needs a deeper bed than the bright ground gives it; by night the ground is bed enough.
  float bed=pow(max(0.,1.-d/(v_size.x-1.)),1.5)*mix(.36,.52,day)*mix(.70,1.,strong);
  vec3 deep=mix(vec3(.010,.030,.060),vec3(.012,.105,.190),day);
  vec3 light=mix(vec3(.12,.60,1.),vec3(.08,.68,.99),day),bright=mix(vec3(.60,.90,1.),vec3(.74,.97,1.),day);
  light=mix(light,tint,own);bright=mix(bright,mix(tint,vec3(1.),.30),own);
  float sum=bed;vec3 paint=deep*bed;
  float a=min(.95,1.-(1.-glow*mix(.50,.78,strong))*(1.-veil*mix(.20,.11,day))*(1.-halo*.75)+.10*own);
  paint=mix(paint,light,a);sum=a+sum*(1.-a);
  paint=mix(paint,bright,core);sum=core+sum*(1.-core);
  drop*=1.-.45*own;
  paint=mix(paint,mix(bright,vec3(1.),.72),drop);sum=drop+sum*(1.-drop);
  // The front of the light as it runs out from the decks.
  if(u_dress.w>0.){
    float front=exp(-pow((u_dress.y-u_dress.z*.55-v_at.z)/(u_dress.z*.5),2.))*u_dress.w,tip=front*exp(-d*d/(9.*size*size));
    paint=mix(paint,vec3(1.),tip*.85);sum=tip*.85+sum*(1.-tip*.85);
  }
  float alpha=min(1.,sum*shown);
  if(alpha<.006)discard;
  out_FragColor=czm_gammaCorrect(u_layer<.5?vec4(paint/max(sum,.0001),alpha):u_layer<1.5?vec4(mix(deep,light,.34),alpha):vec4(paint*shown,1.));
  czm_writeLogDepth();
}`;
const ATTRIBUTES = ['position', 'way', 'place', 'wave', 'look', 'tone', 'pick'];
// The brighter of what is there and what comes; old graphics add the light instead.
const BRIGHTEST = ({BlendEquation: equation = {}, BlendFunction: by = {}}, {webgl2}) => ({enabled: true, equationRgb: webgl2 ? equation.MAX : equation.ADD, equationAlpha: equation.ADD,
  functionSourceRgb: by.ONE, functionSourceAlpha: by.ZERO, functionDestinationRgb: by.ONE_MINUS_SOURCE_COLOR, functionDestinationAlpha: by.ONE});

const reducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  || globalThis.document?.documentElement?.classList?.contains?.('reduce-motion'));

export class RouteLight {
  static fits(C, scene) {
    return Boolean(scene?.context?.webgl2 && scene.primitives?.add && C.Buffer?.createIndexBuffer && C.DrawCommand && C.ShaderProgram && C.VertexArray && C.Matrix4?.fromTranslation);
  }
  // `height()` is how high the camera of the map stands over the ground (Infinity where it cannot be told).
  constructor(C, scene, {height = () => Infinity, now = () => performance.now(), atmosphere = () => scene.aerodtAtmosphere} = {}) {
    Object.assign(this, {C, scene, height, now, atmosphere});
    this.roads = []; this.net = null; this.flows = null; this.looks = []; this.mode = null;
    this.visible = true; this.hushed = false; this.broken = false; this.closed = false;
    this.presence = 0; this.swell = 0; this.run = 0; this.drawnAt = 0; this.share = 0; this.running = false; this.linked = false; this.sent = false;
    this.view = new C.Cartesian4(); this.air = new C.Cartesian4(); this.wave = new C.Cartesian4(); this.dress = new C.Cartesian4();
    // The colours of climbs and approaches ([red, green, blue] each), and how much of them is asked for and shown.
    this.ways = new C.Matrix3(); this.told = 0; this.toldWanted = 0;
    this.small = handheld();
    // Before everything else: where translucent things are laid over each other in the order they come, the light lies under
    // the aircraft and their trails.
    this.primitive = scene.primitives.add({update: frame => this.update(frame), isDestroyed: () => this.closed, destroy: () => this.release()}, 0);
  }
  // The network: roads as route_layer.js has them, each with the id a click on it answers to.
  show(roads) {
    this.roads = roads; this.net = roads.length ? lightPaths(roads) : null;
    this.looks = roads.map(() => null); this.flows = null; this.waiting = null; this.strengths = null; this.stale = 'all';
    if (!this.linked) this.shownAt = null;
  }
  clear() {this.show([]); this.letGo();}
  // The flights an hour over every road, in the order of the roads, or null where nobody knows. Waves of another spacing
  // come up where the old ones have gone down.
  setFlows(flows) {
    const same = Boolean(flows) === Boolean(this.flows) && (flows ?? []).every((flow, i) => flow.forward === this.flows?.[i]?.forward && flow.back === this.flows?.[i]?.back && flow.usual === this.flows?.[i]?.usual);
    if (same && !this.waiting) return;
    if (!this.flows || !this.command || !(this.swell > 0)) {this.flows = flows; this.waiting = null; this.stale ??= 'waves'; return;}
    this.waiting = {flows};
  }
  // A colour of its own for the road `index` ([red, green, blue] from 0 to 1 and how much of it), or null.
  paint(index, look) {
    const held = this.looks[index];
    if (held === look || held && look && held.every((value, i) => value === look[i])) return;
    this.looks[index] = look; this.stale ??= 'colours';
  }
  // Climbs and approaches in colours of their own, or none of that.
  tellWays(climb, approach) {
    if (climb && approach) for (let i = 0; i < 3; i++) {this.ways[i] = climb[i]; this.ways[3 + i] = approach[i];}
    this.toldWanted = climb && approach ? 1 : 0;
  }
  // Whether it can be drawn at once: its program is linked while nothing of it is seen yet.
  get ready() {return Boolean(this.command) && this.linked && !this.broken && !this.closed;}
  // Whether it is on its way: whoever it takes the place of need not be shown for the moment until it is there.
  get coming() {return this.roads.length > 0 && !this.ready && !this.broken && !this.closed && (this.shownAt == null || this.now() - this.shownAt < COMING_MS);}

  build(frame) {
    const {C, net, roads} = this, {context} = frame, flat = frame.mode !== C.SceneMode.SCENE3D;
    this.letGo();
    if (!net?.paths.length) return;
    const inWorld = (longitude, latitude, height) => {
      if (!flat) return C.Cartesian3.fromDegrees(longitude, latitude, height);
      const at = frame.mapProjection.project(C.Cartographic.fromDegrees(longitude, latitude, height));
      return new C.Cartesian3(frame.mode === C.SceneMode.SCENE2D ? 0 : at.z, at.x, at.y);
    };
    const points = net.paths.map(({rows}) => rows.map(({place}) => inWorld(...place)));
    const bounds = C.BoundingSphere.fromPoints(points.flat()), {center} = bounds;
    // A path that begins or ends at a place without going on along a curve is rounded off there.
    const count = net.paths.reduce((sum, {rows}) => sum + 2 * (rows.length + 2), 0), fixed = new Float32Array(count * STATIC), indices = [];
    const picks = new Uint8Array(4 * count);
    this.pickIds = roads.map(({id}) => context.createPickId?.({primitive: this.primitive, id}) ?? null);
    let vertex = 0;
    // Where one path goes on in another both stand across the way in the same line: no gap between them, nothing twice.
    const unit = ([x, y, z]) => {const n = Math.hypot(x, y, z) || 1; return [x / n, y / n, z / n];}, turned = way => way.map(value => -value);
    const chord = (line, k) => {const a = line[Math.max(0, k - 1)], b = line[Math.min(line.length - 1, k + 1)]; return unit([b.x - a.x, b.y - a.y, b.z - a.z]);};
    const straight = [], down = [], met = new Set(net.joins.flatMap(({from, to}) => [from.join(), to.join()]));
    net.paths.forEach(({road, joint, deck}, index) => {if (deck) down[road] = points[index]; else if (!joint) straight[road] = points[index];});
    const offDeck = road => {const line = straight[road], way = chord(line, line.length - 1), on = chord(down[road], 0); return unit(way.map((value, i) => value + on[i]));};
    // The way on over the end `side` of a road. Curves may leave nothing of the road between them.
    const over = ([road, side]) => {
      const line = straight[road] ?? [roads[road].from, roads[road].to].map(({longitude, latitude, height}) => inWorld(longitude, latitude, height));
      return side ? chord(line, line.length - 1) : turned(chord(line, 0));
    };
    // Of the curves over one end of a road the one that begins where its straight part ends goes on for it. The others lie on
    // it at first, and come up out of it.
    const endsOf = ({joint}) => (joint ? [[joint.from.join(), joint.tangent[0]], [joint.to.join(), joint.tangent[1]]] : []), going = new Set();
    const nearest = new Map(net.paths.flatMap(({road, joint, deck, rows, length}) => (joint || deck ? [] : [[`${road},0`, rows[0].along], [`${road},1`, length - rows.at(-1).along]])));
    for (const [end, tangent] of net.paths.flatMap(endsOf)) nearest.set(end, Math.min(tangent, nearest.get(end) ?? Infinity));
    const rises = net.paths.map(path => endsOf(path).map(([end, tangent]) => {
      if (tangent <= nearest.get(end) + 1 && !going.has(end)) {going.add(end); return 0;}
      return Math.min(.45 * path.length, tangent - nearest.get(end) + RISE_M);
    }));
    this.spans = net.paths.map(({rows, road, joint, deck, length}, index) => {
      const line = points[index], first = vertex, last = line.length - 1;
      const early = joint ? over(joint.from) : deck && straight[road] ? offDeck(road) : null, late = joint ? turned(over(joint.to)) : !deck && down[road] ? offDeck(road) : null;
      const put = (k, side, beyond) => {
        const at = line[k], [dx, dy, dz] = k === 0 && early || k === last && late || chord(line, k), o = vertex * STATIC;
        // Into the light of the vertiport it goes down softly.
        const {along} = rows[k], [rise, fall] = rises[index];
        const there = deck ? 1 - .82 * smooth(.55, 1, k / last) : (rise ? smooth(0, rise, along) : 1) * (fall ? smooth(0, fall, length - along) : 1);
        fixed.set([at.x - center.x, at.y - center.y, at.z - center.z, dx, dy, dz, side, beyond, rows[k].port, there, rows[k].along], o);
        // Half of a curve is the road it leaves, half the one it comes to.
        const colour = this.pickIds[joint && rows[k].along > length / 2 ? joint.to[0] : road]?.color;
        if (colour) picks.set([colour.red, colour.green, colour.blue, colour.alpha].map(value => Math.round(value * 255)), 4 * vertex);
        vertex++;
      };
      const open = side => !joint && (deck ? side === 1 : !met.has(`${road},${side}`) && !(side && down[road]));
      const stations = [...open(0) ? [[0, -1]] : [], ...line.map((_, k) => [k, 0]), ...open(1) ? [[last, 1]] : []];
      for (const [k, beyond] of stations) {put(k, -1, beyond); put(k, 1, beyond);}
      for (let k = first; k < vertex - 2; k += 2) indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
      return {first, count: vertex - first, path: index};
    });
    const wide = vertex > 65535;
    this.fixed = fixed; this.moving = new Float32Array(vertex * MOVING); this.colours = new Uint8Array(vertex * 4);
    const buffers = {
      fixed: C.Buffer.createVertexBuffer({context, typedArray: fixed.subarray(0, vertex * STATIC), usage: C.BufferUsage.STATIC_DRAW}),
      moving: C.Buffer.createVertexBuffer({context, sizeInBytes: this.moving.byteLength, usage: C.BufferUsage.DYNAMIC_DRAW}),
      colours: C.Buffer.createVertexBuffer({context, sizeInBytes: this.colours.byteLength, usage: C.BufferUsage.DYNAMIC_DRAW}),
      picks: C.Buffer.createVertexBuffer({context, typedArray: picks.subarray(0, vertex * 4), usage: C.BufferUsage.STATIC_DRAW}),
    };
    const indexBuffer = C.Buffer.createIndexBuffer({context, typedArray: wide ? new Uint32Array(indices) : new Uint16Array(indices), usage: C.BufferUsage.STATIC_DRAW,
      indexDatatype: wide ? C.IndexDatatype.UNSIGNED_INT : C.IndexDatatype.UNSIGNED_SHORT});
    const {FLOAT, UNSIGNED_BYTE} = C.ComponentDatatype;
    const floats = (vertexBuffer, componentsPerAttribute, offset, stride) => ({vertexBuffer, componentsPerAttribute, componentDatatype: FLOAT, offsetInBytes: 4 * offset, strideInBytes: 4 * stride});
    const bytes = vertexBuffer => ({vertexBuffer, componentsPerAttribute: 4, componentDatatype: UNSIGNED_BYTE, normalize: true, offsetInBytes: 0, strideInBytes: 4});
    const array = new C.VertexArray({context, indexBuffer, attributes: [floats(buffers.fixed, 3, 0, STATIC), floats(buffers.fixed, 3, 3, STATIC), floats(buffers.fixed, 4, 6, STATIC),
      floats(buffers.moving, 4, 0, MOVING), floats(buffers.moving, 4, 4, MOVING), bytes(buffers.colours), bytes(buffers.picks)].map((attribute, index) => ({index, ...attribute}))});
    this.program ??= C.ShaderProgram.fromCache({context, attributeLocations: Object.fromEntries(ATTRIBUTES.map((name, i) => [name, i])),
      vertexShaderSource: new C.ShaderSource({sources: [VERTEX]}), fragmentShaderSource: new C.ShaderSource({sources: [FRAGMENT]})});
    this.buffers = buffers; this.array = array; this.mode = frame.mode;
    const draw = (layer, blending) => new C.DrawCommand({owner: this.primitive, vertexArray: array, shaderProgram: this.program, primitiveType: C.PrimitiveType.TRIANGLES, count: indices.length,
      pass: C.Pass.TRANSLUCENT, boundingVolume: bounds, modelMatrix: C.Matrix4.fromTranslation(center), pickId: 'v_pick',
      renderState: C.RenderState.fromCache({depthTest: {enabled: true, func: C.DepthFunction?.LESS_OR_EQUAL}, depthMask: false, blending}),
      uniformMap: {u_view: () => this.view, u_air: () => this.air, u_wave: () => this.wave, u_dress: () => this.dress, u_ways: () => this.ways, u_asked: () => Number(this.asking), u_layer: () => (this.asking ? 0 : layer)}});
    // Where translucent things are laid over one another as they come (a phone), one path would cover the light of the next.
    // There the ground under all of them is darkened first, and then every place has the brightest light that falls on it:
    // the same in any order, and no brighter where several go the same way.
    const mixed = this.scene.orderIndependentTranslucency && this.scene._environmentState?.useOIT !== false;
    // What they cover is taken off the opacity of the ground, or the water painted into the picture later would cover them.
    this.ground = mixed ? null : draw(1, {...C.BlendingState.ALPHA_BLEND, functionSourceAlpha: C.BlendFunction?.ZERO, functionDestinationAlpha: C.BlendFunction?.ONE_MINUS_SOURCE_ALPHA});
    this.command = mixed ? draw(0, C.BlendingState.ALPHA_BLEND) : draw(2, BRIGHTEST(C, context));
    this.writeWaves(); this.writeColours();
  }
  writeWaves() {
    const {net, spans, moving, fixed} = this, {flows} = this, calm = this.roads.map(() => ({forward: 0, back: 0}));
    const turned = this.ways[7], known = this.strengths?.length === spans.length;
    const waves = pathWaves(net, flows ?? calm);
    this.running = waves.some(({forward, back}) => forward || back);
    // From the strength it is drawn with now to the one it is to have.
    this.strengths = spans.map(({path}, i) => {
      const strong = pathWeight(flows ? waves[path].perHour : null, waves[path].usual), [was, is] = known ? this.strengths[i] : [strong, strong];
      return [was + (is - was) * turned, strong];
    });
    this.ways[7] = known ? 0 : 1;
    // A curve leaves a road as strong as the road is, and comes to its own strength on the way.
    const ofRoad = [];
    spans.forEach(({path}, i) => {if (!net.paths[path].joint) ofRoad[net.paths[path].road] ??= this.strengths[i];});
    for (const [i, {first, count, path}] of spans.entries()) {
      const {forward, back, begin, end, stretch = [1, 1]} = waves[path], mine = this.strengths[i], both = forward && back ? 1 : 0;
      const {joint, length} = net.paths[path], [early, late] = joint ? [ofRoad[joint.from[0]] ?? mine, ofRoad[joint.to[0]] ?? mine] : [mine, mine];
      const down = net.paths[path].deck && this.roads[net.paths[path].road].ways || 0, top = net.paths[path].rows[0].along;
      for (let i = first; i < first + count; i++) {
        const along = fixed[i * STATIC + 10], o = i * MOVING, near = 1 - smooth(0, .42, along / length), far = smooth(.58, 1, along / length);
        const [was, strong] = [0, 1].map(k => mine[k] + (early[k] - mine[k]) * near + (late[k] - mine[k]) * far);
        moving[o] = forward; moving[o + 1] = back; moving[o + 2] = begin + along * stretch[0]; moving[o + 3] = end - along * stretch[1];
        moving[o + 4] = strong; moving[o + 5] = both; moving[o + 6] = down && down + .49 * smooth(0, .5, (along - top) / (length - top)); moving[o + 7] = was;
      }
    }
    this.buffers.moving.copyFromArrayView(moving);
  }
  writeColours() {
    const {net, spans, colours, looks, fixed} = this;
    for (const {first, count, path} of spans) {
      const {road, joint, length} = net.paths[path], one = looks[road], two = joint ? looks[joint.to[0]] : one, look = one ?? two;
      for (let i = first; i < first + count; i++) {
        // The first half of a curve wears the colour of the road it leaves, the second half that of the one it comes to.
        const over = joint ? smooth(.4, .6, fixed[i * STATIC + 10] / length) : 0;
        for (let k = 0; k < 3; k++) colours[4 * i + k] = look ? Math.round(255 * (one && two ? one[k] + (two[k] - one[k]) * over : look[k])) : 0;
        colours[4 * i + 3] = Math.round(255 * ((one?.[3] ?? 0) * (1 - over) + (two?.[3] ?? 0) * over));
      }
    }
    this.buffers.colours.copyFromArrayView(colours);
  }

  // How much of the network's dress belongs to this layer in the picture being drawn. A cockpit's camera screen is drawn
  // with a camera of its own, low over the city: nothing there.
  shareFor(frame) {
    const {C} = this, {camera} = frame;
    if (frame.mode === C.SceneMode.SCENE2D) {this.heightM = camera.frustum.right - camera.frustum.left; return overviewShare(this.heightM);}
    const over = this.height();
    this.heightM = Number.isFinite(over) ? over : camera.positionCartographic?.height ?? 0;
    const lens = Math.abs((camera.positionCartographic?.height ?? 0) - (this.scene.camera?.positionCartographic?.height ?? 0)) > 1;
    return overviewShare(lens ? camera.positionCartographic.height : this.heightM);
  }
  update(frame) {
    if (this.closed || this.broken) return;
    const {C} = this, {passes} = frame;
    this.asking = Boolean(passes.pick && !passes.render);
    if (this.asking) {if (this.command && this.presence > .3 && this.visible && this.share > .3) frame.commandList.push(this.command); return;}
    if (!passes.render || frame.mode === C.SceneMode.MORPHING) return;
    const share = this.share = this.shareFor(frame), now = this.now(), since = Math.max(0, Math.min(100, now - this.drawnAt));
    this.drawnAt = now;
    if (!this.net || share <= 0 && this.linked) return;
    this.shownAt ??= now;
    try {
      if (!this.command || this.mode !== frame.mode || this.stale === 'all') this.build(frame);
      else if (this.stale === 'waves') {this.writeWaves(); this.writeColours();} else if (this.stale === 'colours') this.writeColours();
      this.stale = null;
      if (!this.command) return;
      this.dressFor(frame, share, since);
    } catch (error) {
      this.broken = true; this.letGo(); globalThis.console?.warn?.('route light', error); return;
    }
    // The first pictures of it are drawn with nothing to see in them, until its program is there.
    if (!this.linked && this.sent && !heldBack(C, this.scene, this.primitive)) this.linked = true;
    this.sent = true;
    // And then it comes up softly.
    if (!this.linked) {this.air.w = 0; this.presence = 0;}
    if (this.linked && !(this.presence > .004 && share > 0)) return;
    if (this.ground) frame.commandList.push(this.ground);
    frame.commandList.push(this.command);
  }
  dressFor(frame, share, since) {
    const {C, scene} = this, {camera} = frame, air = this.atmosphere(), sky = air?.active ? air.parameters : null, still = reducedMotion();
    const target = this.visible ? (this.hushed ? HUSHED : 1) : 0, step = still ? 1 : since / PASSING_MS;
    this.presence += Math.max(-step, Math.min(step, target - this.presence));
    const swells = this.running && !this.waiting && !this.hushed && !still ? 1 : 0;
    this.swell = still ? 0 : Math.max(0, Math.min(1, this.swell + Math.sign(swells - this.swell) * Math.min(Math.abs(swells - this.swell), since / SWELL_MS)));
    if (this.waiting && this.swell <= 0) {this.flows = this.waiting.flows; this.waiting = null; this.stale = 'waves';}
    this.told += Math.max(-step, Math.min(step, this.toldWanted - this.told)); this.ways[6] = this.told * .85;
    this.ways[7] = still ? 1 : Math.min(1, this.ways[7] + since / SWELL_MS);
    if (this.swell > 0) this.run = (this.run + wavePace(this.heightM) * since / 1000) % WAVE_LOOP_M;
    const buffer = scene.drawingBufferHeight || 1, css = Math.max(.5, buffer / (scene.canvas?.clientHeight || buffer)), {frustum} = camera;
    const flat = frame.mode === C.SceneMode.SCENE2D || !Number.isFinite(frustum.fovy);
    const pixel = flat ? (Number.isFinite(frustum.right) ? frustum.right - frustum.left : frustum.width) / Math.max(1, scene.drawingBufferWidth) : 2 * Math.tan(frustum.fovy / 2) / buffer;
    C.Cartesian4.fromElements(pixel, flat ? 1 : 0, css, Math.max(1, this.heightM), this.view);
    const haze = sky ? air.values?.haze : null;
    C.Cartesian4.fromElements(haze?.x ?? 0, haze?.y || 1, (haze?.z ?? 0) * (air?.values?.view?.w ?? 1), this.presence * share, this.air);
    C.Cartesian4.fromElements(this.run, smooth(0, 1, this.swell), WAVE_TAIL_PX * (this.small ? .8 : 1), css, this.wave);
    // It runs out from the decks. Most of the network lies near them and a few long ways far out: slowly at first, then faster.
    const come = unveiled(scene, 'routes'), most = this.net.farthest * .16, reach = come ** 1.9 * (this.net.farthest + 1.6 * most), soft = Math.max(1200, Math.min(most, .6 * reach));
    C.Cartesian4.fromElements(sky?.tones?.daylight ?? 1, reach, soft, come < 1 ? 1 - smooth(.86, 1, come) : 0, this.dress);
    if (come <= 0) this.air.w = 0;
    // A map that rests is woken for the waves, and only so often that they still glide.
    if (scene.requestRenderMode && this.swell > 0 && !this.asked && globalThis.document?.visibilityState !== 'hidden') {
      this.asked = setTimeout(() => {this.asked = null; if (!this.closed) scene.requestRender?.();}, 1000 / WAVE_PACE_HZ);
    }
  }
  letGo() {
    this.command = null; this.ground = null;
    this.array?.destroy(); this.array = null;
    for (const buffer of Object.values(this.buffers ?? {})) if (!buffer.isDestroyed()) buffer.destroy();
    this.buffers = null;
    for (const id of this.pickIds ?? []) id?.destroy?.();
    this.pickIds = null;
  }
  release() {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.asked); this.letGo(); this.program?.destroy(); this.program = null;
  }
  destroy() {if (!this.closed) {this.scene.primitives.remove(this.primitive); this.release();}}
}
