// The land under the 3D map of 임무 생성 (mission_scene.js): the real shape of the ground, its water, woods and streets, and
// the taller buildings as small blocks. Everything is drawn from files of the program itself (maps/, tools/visual_assets/
// build_mission_land.py, and the blocks of models/visual_assets/environment/street_lights); no picture of a provider.
// One unit is a kilometre, x to the east and z to the south; heights are drawn UP times as high as they are.
import * as T from 'three';
import {AREAS} from './maps/areas.js';

export const UP = 2.2;
const KM = 111.32, WIDE = 1200, GAP = 4, TOP_M = 1200, REACH_M = 600;
const BLOCKS = '/visual-assets/environment/street_lights/';
// The city whose blocks stand in an area, and the piece of land its short coordinates are counted over (skyline_sources.json).
const CITY = {seoul: ['capital', [126.75, 37.395, 127.21, 37.67]], ulsan: ['ulsan', [129.15, 35.41, 129.46, 35.674]]};

// Colours as they stand on the screen, for shaders that write them as they are.
export const raw = hex => new T.Color().setHex(parseInt(hex.slice(1), 16), T.LinearSRGBColorSpace);
export const PALETTES = {
  dark: {air: '#0c141d', flat: '#1b2934', wood: '#1c3a35', town: '#2b3b49', sun: '#86a9b0', shade: '#050a0f', water: '#0e3a59', deep: '#0a2238', shore: '#3f93bd',
    wide: '#ffce8c', narrow: '#86a2bd', wall: '#2f4354', roof: '#50697c', window: '#ffd8a0', lane: '#4fb6e8', glint: '#8fd4f7', snow: '#8fa3b2', wideShare: .5, narrowShare: .24},
  light: {air: '#e4ecf1', flat: '#edf0ee', wood: '#b4cfb0', town: '#dde2e5', sun: '#ffffff', shade: '#6d8780', water: '#a5d0ea', deep: '#7fb7dc', shore: '#ffffff',
    wide: '#c79f5a', narrow: '#9aa9b6', wall: '#c9d2da', roof: '#fbfcfd', window: '#86a7bf', lane: '#1677c9', glint: '#ffffff', snow: '#fbfdff', wideShare: .55, narrowShare: .34},
};
// What the time of day does to both: a tint, how much is lit, where the light comes from.
export const HOURS = {
  dawn: {light: [.96, .9, .93], dark: [1.03, .91, .97], lit: .65, sun: [-.91, .22, .26]},
  morning: {light: [1.02, .985, .94], dark: [1.12, 1.06, .98], lit: .12, sun: [-.75, .5, .42]}, noon: {light: [1, 1, 1], dark: [1.26, 1.24, 1.2], lit: 0, sun: [-.2, .9, .4]},
  afternoon: {light: [1.02, .97, .9], dark: [1.16, 1.06, .95], lit: .15, sun: [.7, .55, .45]}, sunset: {light: [1.01, .92, .85], dark: [1.16, .93, .82], lit: .6, sun: [.85, .28, .3]},
  night: {light: [.68, .75, .85], dark: [.84, .9, 1], lit: 1, sun: [-.4, .7, .5]},
};

export const frameOf = id => {
  const {west, east, south, north} = AREAS[id], x = (west + east) / 2, y = (south + north) / 2, cos = Math.cos(y * Math.PI / 180);
  const wide = (east - west) * cos * KM, high = (north - south) * KM;
  return {wide, high, put: (longitude, latitude) => [(longitude - x) * cos * KM, -(latitude - y) * KM], share: (px, pz) => [px / wide + .5, pz / high + .5]};
};

const NOISE = `
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}`;
// The far land goes over into the air, and so does the edge of the map.
const AIR = `
uniform vec3 air; uniform float reach, haze;
float away(float far){float d=max(0.,far/reach-1.05);return clamp(1.-exp(-d*(1.1+haze*4.))+haze*.42,0.,1.);}`;
const GROUND = {
  vertex: `varying vec2 at; varying vec2 spot; varying float far;
void main(){at=uv;spot=position.xz;vec4 v=viewMatrix*vec4(position,1.);far=length(v.xyz);gl_Position=projectionMatrix*v;}`,
  fragment: `varying vec2 at; varying vec2 spot; varying float far;
uniform sampler2D shade, forms; uniform float time, high, day, cover, white; uniform vec2 drift; uniform vec3 snowC, flatC, wood, town, sun, dark, water, deep, shore, glint, tint;
${NOISE}${AIR}
float plane(float n,vec2 p){return texture2D(forms,vec2(p.x,(n*(high+${GAP}.)+clamp(p.y,.001,.999)*high)/(4.*(high+${GAP}.)))).r;}
void main(){
  float light=texture2D(shade,at).r, streets=plane(3.,at), trees=plane(2.,at), d=(plane(1.,at)-.5)*${2 * REACH_M}.;
  vec3 c=mix(mix(flatC,wood,trees*.9),town,streets*.75*(1.-trees));
  c*=.985+.03*noise(spot*9.);
  c=light>.5?mix(c,sun,(light-.5)*1.25):mix(c,dark,(.5-light)*1.7);
  c=mix(c,snowC,white*(.55+.45*noise(spot*2.7))*(1.-.4*trees));
  float soft=max(fwidth(d),6.), wet=smoothstep(-soft,soft,d);
  vec3 w=mix(water,deep,smoothstep(20.,460.,d));
  // Small crests that run along the water; from far away there are none.
  vec2 q=spot*vec2(6.5,19.); float near=1.-smoothstep(.35,1.2,fwidth(q.y));
  float a=noise(q+vec2(time*.3,time*.2)), b=noise(q*1.83-vec2(time*.24,-time*.35));
  w=mix(w,glint,smoothstep(.36,.7,a*b)*mix(.2,.46,day)*near);
  c=mix(c,w,wet);
  c=mix(c,shore,exp(-abs(d)/max(16.,soft*1.4))*.62);
  // The shadows of the clouds go over the land with the wind.
  float veil=noise(spot*.17+drift)*.62+noise(spot*.39+drift*1.7)*.38;
  c*=tint*(1.-smoothstep(.74-.5*cover,1.04-.5*cover,veil)*.36*smoothstep(0.,.1,cover));
  float edge=smoothstep(0.,.07,min(at.x,1.-at.x))*smoothstep(0.,.11,min(at.y,1.-at.y));
  c=mix(air,c,edge*(1.-away(far)));
  gl_FragColor=vec4(c,1.);
}`};
const STREETS = {
  vertex: `attribute vec2 along; varying vec2 way; varying float far;
void main(){way=along;vec4 v=viewMatrix*vec4(position,1.);far=length(v.xyz);gl_Position=projectionMatrix*v;}`,
  fragment: `varying vec2 way; varying float far; uniform vec3 wideC, narrowC; uniform float wideShare, narrowShare, time, night, grow, fine;
${AIR}
void main(){
  bool main=way.y>0.; float phase=abs(way.y);
  float share=(main?wideShare:narrowShare*fine)*(1.-away(far))*grow;
  // Lights that drive along the wide streets.
  float p=fract(way.x*.55+phase*7.-time*(phase>.5?.07:-.07)), go=main?smoothstep(.9,1.,p)*(.35+.65*night)*fine:0.;
  gl_FragColor=vec4(mix(main?wideC:narrowC,vec3(1.,.95,.84),go*.8),clamp(share*(.72+.28*night)+go*.75*(1.-away(far)),0.,1.));
}`};
const HOUSES = {
  vertex: `attribute float home; varying vec3 inside, size, up, face; varying float far, own; uniform float grow, tall;
void main(){
  vec3 p=position; p.y*=clamp(grow*1.6-home*.6,0.,1.)*tall;
  size=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz)); inside=position; own=home;
  up=normalize(mat3(instanceMatrix)*normal); face=abs(normal);
  vec4 v=viewMatrix*instanceMatrix*vec4(p,1.); far=length(v.xyz); gl_Position=projectionMatrix*v;
}`,
  fragment: `varying vec3 inside, size, up, face; varying float far, own; uniform vec3 wall, roof, windowC, snowC, tint, sunAt; uniform float night, white, day;
${NOISE}${AIR}
void main(){
  float top=step(.5,up.y), light=mix(.62,.8,day)+mix(.38,.2,day)*max(dot(up,normalize(sunAt)),0.);
  vec3 c=mix(wall*light*(mix(.72,.84,day)+.3*inside.y),mix(roof*(.86+.14*light),snowC,white),top)*tint;
  float side=face.x*size.z*inside.z+face.z*size.x*inside.x;
  // Windows where one covers a few points of the screen; farther away their mean, or they would flicker.
  vec2 cell=vec2(side*160.,inside.y*size.y*88.), at=fract(cell), wide=fwidth(cell); float fine=1.-smoothstep(.16,.42,max(wide.x,wide.y));
  float lit=step(1.-(.12+.5*night),hash(floor(cell)+own*91.))*step(.2,at.x)*step(at.x,.84)*step(.24,at.y)*step(at.y,.8);
  c=mix(c,windowC,(1.-top)*mix((.12+.5*night)*.36,lit,fine)*(.25+.7*night));
  gl_FragColor=vec4(mix(c,air,away(far)),1.);
}`};

const picture = async src => {const image = new Image(); image.decoding = 'async'; image.src = src; await image.decode(); return image;};
const grey = image => {
  const texture = new T.Texture(image);
  texture.format = T.RedFormat; texture.flipY = false; texture.colorSpace = T.NoColorSpace; texture.needsUpdate = true;
  return texture;
};

export class MissionLand {
  // `light`: a phone, which draws a coarser ground and fewer blocks.
  constructor(id, {light = false} = {}) {
    this.id = id; this.light = light; this.frame = frameOf(id); this.root = new T.Group();
    const shared = this.shared = {time: {value: 0}, night: {value: 0}, grow: {value: 0}, air: {value: raw('#000000')}, reach: {value: 40}, haze: {value: 0}, tint: {value: new T.Vector3(1, 1, 1)},
      fine: {value: 1}, tall: {value: 1}, cover: {value: 0}, white: {value: 0}, day: {value: 0}, drift: {value: new T.Vector2()}, sunAt: {value: new T.Vector3(.3, .8, .4)}};
    for (const name of ['flatC', 'wood', 'town', 'sun', 'dark', 'water', 'deep', 'shore', 'glint', 'wideC', 'narrowC', 'wall', 'roof', 'windowC', 'snowC']) shared[name] = {value: raw('#000000')};
    shared.wideShare = {value: .5}; shared.narrowShare = {value: .3};
  }
  async load() {
    const at = name => new URL(`./maps/${this.id}_${name}`, import.meta.url).pathname;
    const [shade, forms, streets] = await Promise.all([picture(at('shade.webp')), picture(at('forms.webp')), fetch(at('streets.bin')).then(answer => answer.arrayBuffer())]);
    const high = this.high = forms.naturalHeight / 4 - GAP, sheet = Object.assign(document.createElement('canvas'), {width: WIDE, height: high}), pen = sheet.getContext('2d', {willReadFrequently: true});
    pen.drawImage(forms, 0, 0);
    const read = pen.getImageData(0, 0, WIDE, high).data; this.levels = new Uint8Array(WIDE * high);
    for (let i = 0; i < this.levels.length; i++) this.levels[i] = read[i * 4];
    sheet.width = sheet.height = 1;
    this.shade = grey(shade); this.shade.generateMipmaps = true; this.shade.minFilter = T.LinearMipmapLinearFilter; this.shade.anisotropy = 4;
    this.forms = grey(forms); this.forms.generateMipmaps = false; this.forms.minFilter = T.LinearFilter;
    this.makeGround(); this.makeStreets(streets);
    return this;
  }
  // The drawn height of the ground, in units.
  ground(x, z) {
    const [u, v] = this.frame.share(x, z), px = Math.min(WIDE - 1.001, Math.max(0, u * WIDE - .5)), py = Math.min(this.high - 1.001, Math.max(0, v * this.high - .5));
    const i = Math.floor(px), j = Math.floor(py), a = px - i, b = py - j, k = j * WIDE + i, {levels} = this, metres = value => (value / 255) ** 2 * TOP_M;
    return ((metres(levels[k]) * (1 - a) + metres(levels[k + 1]) * a) * (1 - b) + (metres(levels[k + WIDE]) * (1 - a) + metres(levels[k + WIDE + 1]) * a) * b) / 1000 * UP;
  }
  material({vertex, fragment}, more = {}, look = {}) {return new T.ShaderMaterial({uniforms: {...this.shared, ...more}, vertexShader: vertex, fragmentShader: fragment, ...look});}
  makeGround() {
    const {wide, high} = this.frame, columns = this.light ? 260 : 520, rows = Math.round(columns * high / wide), ground = new T.PlaneGeometry(wide, high, columns, rows);
    ground.rotateX(-Math.PI / 2);
    const place = ground.attributes.position, uv = ground.attributes.uv;
    for (let i = 0; i < place.count; i++) {place.setY(i, this.ground(place.getX(i), place.getZ(i))); uv.setY(i, 1 - uv.getY(i));}
    ground.deleteAttribute('normal');
    const mesh = new T.Mesh(ground, this.material(GROUND, {shade: {value: this.shade}, forms: {value: this.forms}, high: {value: this.high}}));
    mesh.frustumCulled = false; this.root.add(mesh);
  }
  makeStreets(data) {
    const head = new DataView(data), wide = head.getUint32(4, true), all = wide + head.getUint32(8, true), ends = new Uint16Array(data, 12), places = [], ways = [], {wide: w, high: h} = this.frame;
    for (let i = 0; i < all; i++) {
      const [x0, z0, x1, z1] = [0, 1, 2, 3].map(k => (ends[i * 4 + k] / 65535 - .5) * (k % 2 ? h : w)), long = Math.hypot(x1 - x0, z1 - z0), steps = Math.max(1, Math.ceil(long / .5)), phase = (i * .618 % 1 + .001) * (i < wide ? 1 : -1);
      // A long piece follows the ground.
      for (let k = 0; k < steps; k++) for (const end of [k, k + 1]) {
        const x = x0 + (x1 - x0) * end / steps, z = z0 + (z1 - z0) * end / steps;
        places.push(x, this.ground(x, z) + .035, z); ways.push(end / steps * long, phase);
      }
    }
    const lines = new T.BufferGeometry();
    lines.setAttribute('position', new T.Float32BufferAttribute(places, 3)); lines.setAttribute('along', new T.Float32BufferAttribute(ways, 2));
    const mesh = new T.LineSegments(lines, this.material(STREETS, {}, {transparent: true, depthWrite: false}));
    mesh.frustumCulled = false; mesh.renderOrder = 1; this.root.add(mesh);
  }
  // The blocks come after the land: 25,000 of them round Seoul.
  async build() {
    const [region, [west, south, east, north]] = CITY[this.id];
    const [data, tall] = await Promise.all([fetch(BLOCKS + region + '_blocks.bin').then(answer => answer.arrayBuffer()), fetch(BLOCKS + region + '_skyline.json').then(answer => answer.json())]);
    const view = new DataView(data), rows = [], every = this.light ? 3 : 1;
    for (let i = 0; i < view.getUint32(4, true); i += every) {
      const at = 8 + i * 8, high = view.getUint8(at + 4);
      rows.push([west + view.getUint16(at, true) / 65535 * (east - west), south + view.getUint16(at + 2, true) / 65535 * (north - south), high & 127, view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7) - 90]);
    }
    for (const [, longitude, latitude, high, wide, deep, angle] of tall.sites) rows.push([longitude, latitude, high, wide, deep, angle]);
    const box = new T.BoxGeometry(1, 1, 1); box.translate(0, .5, 0);
    const mesh = new T.InstancedMesh(box, this.material(HOUSES), rows.length), own = new Float32Array(rows.length), one = new T.Object3D();
    rows.forEach(([longitude, latitude, high, wide, deep, angle], i) => {
      const [x, z] = this.frame.put(longitude, latitude);
      // A little broader than it is, or it would be a needle on a map of a whole city.
      one.position.set(x, this.ground(x, z) - .01, z); one.rotation.set(0, angle * Math.PI / 180, 0); one.scale.set(Math.max(.03, wide * .00135), high / 1000 * UP * 1.15 + .012, Math.max(.024, deep * .00135)); one.updateMatrix();
      mesh.setMatrixAt(i, one.matrix); own[i] = i * .618034 % 1;
    });
    box.setAttribute('home', new T.InstancedBufferAttribute(own, 1));
    mesh.frustumCulled = false; this.root.add(mesh); this.houses = mesh;
  }
  // theme: light or dark; hour: a key of HOURS. The tint, the haze and the clouds come over it softly (mission_scene.js).
  paint(theme, hour) {
    const {shared} = this, colours = PALETTES[theme], {lit, sun} = HOURS[hour] ?? HOURS.noon;
    for (const [name, key] of Object.entries({air: 'air', flatC: 'flat', wood: 'wood', town: 'town', sun: 'sun', dark: 'shade', water: 'water', deep: 'deep', shore: 'shore', glint: 'glint', wideC: 'wide', narrowC: 'narrow', wall: 'wall', roof: 'roof', windowC: 'window', snowC: 'snow'})) shared[name].value.copy(raw(colours[key]));
    shared.wideShare.value = colours.wideShare; shared.narrowShare.value = colours.narrowShare;
    shared.day.value = theme === 'dark' ? 0 : 1; shared.sunAt.value.set(...sun); shared.night.value = theme === 'dark' ? Math.max(.35, lit) : lit;
  }
  dispose() {
    this.root.removeFromParent();
    this.root.traverse(node => {node.geometry?.dispose(); node.material?.dispose(); node.dispose?.();});
    this.shade?.dispose(); this.forms?.dispose();
  }
}
