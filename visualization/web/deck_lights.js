// A vertiport lit the way an aerodrome is lit.
//
// The model library says what is lit and in what colour — the touchdown area's
// own perimeter in green, the taxi routes green down the middle and blue along
// their edges, one flashing beacon over the site — and at what spacing. This
// places a lamp every so many metres along the shapes that are already drawn,
// and gives each one its brightness for the moment being drawn.
//
// The shimmer is a display choice and is written as one. Aerodrome lighting is
// mostly steady; what makes a field read as lit rather than as a row of dots is
// that the lamps do not all sit at exactly the same brightness at exactly the
// same instant. So each lamp carries a phase of its own and breathes a little
// around full brightness. The beacon is the one that really flashes, because a
// heliport beacon really does.

import {screenRuns,MAST_EVERY,MAST_M} from './vertiport_massing.js';
import {taxiDisplay} from './taxi_display.js';
import {hazeAmount} from './scene_look.js';
import {keepUsage} from './map_label_buffers.js';
import {atOnce} from './in_turns.js';
import {displayOnly} from './display_only.js';

export const LIGHT_COLOUR = {
  // Aerodrome colours: green marks where you may touch down and where the
  // centre of a taxi route is; blue marks its edges.
  green: '#4dff9b', blue: '#4aa3ff', white: '#ffffff',
};
export const LIGHT_PIXELS = {fato: 5.5, centreline: 4, edge: 4, beacon: 8};
// FATO and taxiway lamps are inset fittings: only a tiny display clearance is
// needed to keep their point sprites from depth-fighting with the deck paint.
// The site beacon is the one elevated fitting in this layer.
export const INSET_LIGHT_CLEARANCE_M = 0.015;
export const BEACON_STAND_METRES = 0.32;
export const elevationOf = kind => kind === 'beacon' ? BEACON_STAND_METRES : INSET_LIGHT_CLEARANCE_M;
// How far out a lamp is still worth drawing. Beyond this a deck is a shape, not
// a lit surface, and thousands of points would be thousands of pixels of noise.
export const LIGHT_FAR_METRES = 6000;
// How deep the shimmer goes and how long one breath takes. Small and slow: a
// lamp that pulses hard reads as a warning light, which most of these are not.
export const SHIMMER = 0.16;
export const SHIMMER_PERIOD_S = 2.9;
// Brightness is written in these steps. A lamp whose step did not move is not
// touched, so the collection's colour buffer is rewritten a few times a second
// for the lamps that changed instead of twenty-two times a second for all of
// them; thirty-two steps over a sixteen percent breath is far below what the
// eye separates.
export const LIGHT_ALPHA_STEPS = 32;
// Decks farther than this from the camera are not recoloured at all: every
// lamp on them is already faded out by LIGHT_FAR_METRES.
const LIGHT_TICK_METRES = LIGHT_FAR_METRES * 1.25;

const TAU = Math.PI * 2;

// Walk a polyline, dropping a point every `spacing` metres. The ends are always
// lit, because an unlit end is where a taxiway looks like it stops short.
export function alongPolyline(points, spacing) {
  const placed = [];
  if (!points?.length || !(spacing > 0)) return placed;
  let carry = 0;
  placed.push([points[0][0], points[0][1]]);
  for (let index = 1; index < points.length; index++) {
    const [x0, y0] = points[index - 1], [x1, y1] = points[index];
    const run = Math.hypot(x1 - x0, y1 - y0);
    if (run <= 1e-6) continue;
    let along = spacing - carry;
    while (along < run) {
      placed.push([x0 + (x1 - x0) * (along / run), y0 + (y1 - y0) * (along / run)]);
      along += spacing;
    }
    carry = (carry + run) % spacing;
  }
  const last = points[points.length - 1];
  if (Math.hypot(last[0] - placed[placed.length - 1][0], last[1] - placed[placed.length - 1][1]) > spacing * 0.35) {
    placed.push([last[0], last[1]]);
  }
  return placed;
}

// The same polyline offset to one side, for the lamps that mark a taxi route's
// edges rather than its middle.
export function offsetPolyline(points, metres) {
  const out = [];
  for (let index = 0; index < points.length; index++) {
    const before = points[Math.max(0, index - 1)], after = points[Math.min(points.length - 1, index + 1)];
    const dx = after[0] - before[0], dy = after[1] - before[1];
    const length = Math.hypot(dx, dy);
    if (length <= 1e-6) {out.push([points[index][0], points[index][1]]); continue;}
    out.push([points[index][0] + (dy / length) * metres, points[index][1] - (dx / length) * metres]);
  }
  return out;
}

// The lamps of a layout as it stands: its deck kit, its lamps, their places and the light on the deck all ask in the
// frames a vertiport opens in, and it is counted out once.
const counted = new WeakMap();
export function lampsOf(layout) {
  if (!layout) return [];
  if (!counted.has(layout)) counted.set(layout, lampsFor(layout));
  return counted.get(layout);
}

// Every lamp a layout carries, in its own local metres. A layout with no
// lighting design gets none, rather than a pattern invented here.
export function lampsFor(layout) {
  const design = layout?.lighting;
  if (!design) return [];
  const lamps = [];
  const add = (point, kind) => lamps.push({point, kind,
    // A phase from where the lamp is, so the shimmer is fixed to the place and
    // a rebuild does not reshuffle the whole field.
    phase: ((point[0] * 0.7 + point[1] * 1.3) % TAU + TAU) % TAU});

  const ring = design.fato_perimeter;
  if (ring?.spacing_m > 0) {
    for (const fato of layout.fatos ?? []) {
      const radius = Number(fato.radius_m) || 0;
      if (!(radius > 0)) continue;
      const count = Math.max(Number(ring.minimum) || 8, Math.round((TAU * radius) / ring.spacing_m));
      for (let step = 0; step < count; step++) {
        const angle = (step / count) * TAU;
        add([fato.center_m[0] + Math.cos(angle) * radius, fato.center_m[1] + Math.sin(angle) * radius], 'fato');
      }
      // The touchdown circle inside it, lit on its white ring: what a pilot puts the aircraft down on in the dark.
      const inner = Number(fato.tlof_radius_m) || 0;
      const lit = inner > 0 && inner < radius - 1 ? Math.max(8, Math.round((TAU * inner) / ring.spacing_m)) : 0;
      for (let step = 0; step < lit; step++) {
        const angle = ((step + .5) / lit) * TAU;
        add([fato.center_m[0] + Math.cos(angle) * inner, fato.center_m[1] + Math.sin(angle) * inner], 'fato');
      }
    }
  }
  const centre = design.taxiway_centreline;
  const edge = design.taxiway_edge;
  const taxi = taxiDisplay(layout);
  for (const lane of [...taxi.lines, ...taxi.turns.filter(turn=>!turn.branch)]) {
    const points = lane.points_m ?? [];
    if (points.length < 2) continue;
    if (centre?.spacing_m > 0) for (const point of alongPolyline(points, centre.spacing_m)) add(point, 'centreline');
    if (edge?.spacing_m > 0) {
      const half = (Number(lane.width_m) || 0) / 2;
      if (half > 0) {
        for (const side of [half, -half]) {
          for (const point of alongPolyline(offsetPolyline(points, side), edge.spacing_m)) add(point, 'edge');
        }
      }
    }
  }
  if (design.beacon?.center_m) add([design.beacon.center_m[0], design.beacon.center_m[1]], 'beacon');
  return lamps;
}

export function colourOf(kind, design) {
  const named = kind === 'fato' ? design?.fato_perimeter?.colour
    : kind === 'centreline' ? design?.taxiway_centreline?.colour
      : kind === 'edge' ? design?.taxiway_edge?.colour : design?.beacon?.colour;
  return LIGHT_COLOUR[named] ?? LIGHT_COLOUR.white;
}

// How bright a lamp is at this instant, 0 to 1. Steady lamps breathe around
// full; the beacon is dark between flashes, which is what a beacon is.
export function brightness(kind, seconds, phase, beacon = {}) {
  if (kind === 'beacon') {
    const period = Number(beacon.period_s) || 2;
    const flash = Math.min(period * 0.6, Number(beacon.flash_s) || 0.35);
    return (seconds % period) < flash ? 1 : 0.12;
  }
  return 1 - SHIMMER * 0.5 * (1 - Math.cos(seconds * TAU / SHIMMER_PERIOD_S + phase));
}

// Point sprites otherwise cover the same number of pixels at the stand
// and kilometres away. Match their footprint to the current lens. Work in
// drawing-buffer pixels and leave the last 300 m of the approach unchanged.
const APPROACH_METRES = 300;
function lightFocalLength(scene) {
  const fovy = scene?.camera?.frustum?.fovy;
  const height = scene?.drawingBufferHeight;
  return height > 0 && fovy > 0 && fovy < Math.PI ? 0.5 * height / Math.tan(0.5 * fovy) : 1500;
}

function paintLamp(lamp, seconds, gain, shimmer, scratch) {
  let value;
  if (lamp.kind === 'beacon' || shimmer === 1) {
    value = brightness(lamp.kind, seconds, lamp.phase, lamp.beacon);
  } else {
    const mean = 1 - SHIMMER * 0.5;
    value = shimmer === 0 ? mean : mean + shimmer * (brightness(lamp.kind, seconds, lamp.phase) - mean);
  }
  const level = gain * (Math.round(value * LIGHT_ALPHA_STEPS) / LIGHT_ALPHA_STEPS);
  if (level === lamp.level) return false;
  lamp.level = level;
  lamp.point.color = lamp.colour.withAlpha(level, scratch);
  return true;
}

// Distant fixtures share one soft sprite and a single batch across the network.
// The apron and the smaller inset lights are already present during the handoff.
const GLOW_END=15500;
function smooth(a,b,x){
  const t=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return t*t*(3-2*t);
}
export function approachGlow(distance,air,eyeHeight,targetHeight){
  const daylight=air?.tones?.daylight??1;
  if(daylight>=.9||distance<=360||distance>=GLOW_END)return 0;
  const transmission=1-hazeAmount({distance,eyeHeight,targetHeight,
    extinction:air.haze?.extinction,scaleHeight:air.haze?.scaleHeight});
  return (1-smooth(.04,.9,daylight))*smooth(360,1570,distance)
    *(1-smooth(5200,GLOW_END,distance))*transmission;
}
function glowImage(){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
  const ctx=canvas.getContext('2d'),g=ctx.createRadialGradient(32,32,0,32,32,32);
  for(const [at,alpha] of [[0,1],[.07,.98],[.18,.55],[.35,.23],[.65,.065],[1,0]]){
    g.addColorStop(at,'rgba(255,255,255,'+alpha+')');
  }
  ctx.fillStyle=g;ctx.fillRect(0,0,64,64);return canvas;
}
function eachMast({layout,outline},place){
  for(const run of screenRuns(layout,outline)){
    run.forEach(({point:[x,y],normal:[dx,dy]},i)=>{
      if(i%MAST_EVERY===0 || i===run.length-1)place(x,y,dx,dy);
    });
  }
}
function makeGlows(layer,field){
  const {C,scene}=layer;
  if(!C.BillboardCollection||!C.Matrix4?.multiplyByPoint||typeof document==='undefined')return [];
  if(!layer.glows){
    // A collection said to be all translucent writes its depth, and each glow became a dark disc before the lit city.
    layer.glows=scene.primitives.add(displayOnly(new C.BillboardCollection({scene,blendOption:C.BlendOption?.OPAQUE_AND_TRANSLUCENT})));
    keepUsage(C,layer.glows);
  }
  const batch=layer.glows;
  const image=layer.glowImage??=glowImage(),lights=[];
  function add(x,y,z,hex,width){
    const position=C.Matrix4.multiplyByPoint(field.matrix,new C.Cartesian3(x,y,z),new C.Cartesian3());
    const color=C.Color.fromCssColorString(hex);
    const mark=batch.add({position,color,show:false,disableDepthTestDistance:0});
    mark.setImage('aerodt-apron-glow',image);
    lights.push({mark,color,width});
  }
  eachMast(field,(x,y,dx,dy)=>add(x-dx*.6,y-dy*.6,MAST_M+.17,'#fff3cf',1.16));
  // Keep the landing area recognisable at shallow elevation without
  // turning the centre of the pad into a floating symbol.
  for(const {center_m:[x,y],radius_m:r} of field.layout.fatos??[]){
    if(!(r>0))continue;
    for(let i=0;i<6;i++)add(x+r*Math.cos(i*TAU/6),y+r*Math.sin(i*TAU/6),.14,'#69ffd2',.79);
  }
  for(const b of field.layout.boarding_points??[]){
    const p=b.lounge?.door_m;
    if(p)add(p[0],p[1],2.45,'#ffcc8a',.92);
  }
  return lights;
}
function paintGlows(layer,field,eye,focal,eyeHeight){
  const m=field.matrix;
  const d=Math.hypot(m[12]-eye.x,m[13]-eye.y,m[14]-eye.z);
  const gain=Math.round(approachGlow(d,layer.atmosphere,eyeHeight,field.height)*128)/128;
  if(!gain&&!field.glows)return false;
  const width=gain?Math.round(4*Math.min(26,7+focal*12/Math.max(360,d)))/4:0;
  if(field.gain===gain&&field.width===width)return false;
  field.glows??=makeGlows(layer,field);
  for(const {mark,color,width:factor} of field.glows){
    mark.show=gain>0;
    if(!gain)continue;
    if(field.width!==width)mark.scale=width*factor/64;
    if(field.gain!==gain)mark.color=color.withAlpha(gain,layer.scratchColour);
  }
  field.gain=gain;field.width=width;
  return true;
}

// The lamps of every placed vertiport in one primitive collection. Points, not
// entities: a field of them is thousands, and thousands of entities is a
// different order of cost from thousands of points.
export class DeckLights {
  constructor(C, scene) {
    this.C = C;
    // A point's colour setter copies what it is given, so one scratch colour
    // serves every lamp: thousands of lamps stepped every 45 ms allocated a
    // colour each before.
    this.scratchColour = typeof C?.Color === 'function' ? new C.Color() : undefined;
    this.scene = scene;
    this.points = scene.primitives.add(displayOnly(new C.PointPrimitiveCollection()));
    // A lamp's colour is stepped every second frame. Left to itself the engine
    // changes its mind about the buffers each time, and rewrote the 6,462 lamps
    // of all the decks in one frame of four, by day and with the camera still.
    keepUsage(C, this.points, ['COLOR_INDEX']);
    this.byId = new Map();
    this.visible = true;
    this.enabled = true;
  }
  // The lamps of one vertiport, at the height its deck came out at. Replaces
  // whatever that vertiport had before, so a moved or re-designed deck relights.
  set(id, layout, positions, surface, outline) {
    this.clear(id);
    if (!layout?.lighting || !positions?.length) return 0;
    const C = this.C;
    const design = layout.lighting;
    const lamps = lampsOf(layout);
    const held = [];
    lamps.forEach((lamp, index) => {
      const position = positions[index];
      if (!position) return;
      const colour = C.Color.fromCssColorString(colourOf(lamp.kind, design));
      held.push({kind: lamp.kind, phase: lamp.phase, colour, beacon: design.beacon,
        point: this.points.add({position, color: colour, pixelSize: LIGHT_PIXELS[lamp.kind] ?? 4,
          // Depth-tested like everything else: a lamp on a deck is behind the
          // building when you are under it, which is what tells you the deck is
          // above you. It sits a few centimetres proud of the paint so the two
          // never fight for the same pixels.
          disableDepthTestDistance: 0,
          translucencyByDistance: new C.NearFarScalar(0, 1, LIGHT_FAR_METRES, 0),
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, LIGHT_FAR_METRES),
          show: this.visible && this.enabled})});
    });
    // Where the deck is, for the distance test in tick(): its first lamp.
    held.origin = held.length ? positions[lamps.findIndex((_, index) => positions[index])] ?? null : null;
    held.beacon = held.find(lamp => lamp.kind === 'beacon');
    if(Number.isFinite(surface) && outline?.length>=3 && C.Transforms?.eastNorthUpToFixedFrame){
      const {longitude,latitude}=layout.frame;
      const matrix=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(longitude,latitude,surface));
      held.field={matrix,layout,outline,height:surface,radius:2+Math.max(...outline.map(([x,y])=>Math.max(Math.abs(x),Math.abs(y))))};
    }
    held.size = 1;
    this.byId.set(id, held);
    // A streamed deck can arrive between two ticks. Start at its current
    // apparent size instead of flashing a full-size field for one frame.
    if (this.atmosphere && this.enabled && this.visible) this.paint([held]);
    return held.length;
  }
  clear(id) {
    const lamps=this.byId.get(id);
    for (const glow of lamps?.field?.glows??[])this.glows.remove(glow.mark);
    for (const lamp of lamps??[])this.points.remove(lamp.point);
    this.byId.delete(id);
  }
  clearAll() {for (const id of [...this.byId.keys()]) this.clear(id);}
  setVisible(visible) {
    if (this.visible === Boolean(visible)) return;
    this.visible = Boolean(visible);
    this.apply();
  }
  setEnabled(enabled) {
    if (this.enabled === Boolean(enabled)) return false;
    this.enabled = Boolean(enabled);
    this.apply();
    return true;
  }
  apply() {
    const show = this.visible && this.enabled;
    if(this.glows)this.glows.show=show;
    if (show && this.seconds !== undefined) this.paint(this.byId.values());
    for (const lamps of this.byId.values()) for (const lamp of lamps) lamp.point.show = show;
  }
  tick(seconds, atmosphere) {
    this.seconds = seconds;
    this.atmosphere = atmosphere?.look?.style === 'realistic' ? atmosphere : undefined;
    if (!this.visible || !this.enabled) return false;
    return this.paint(this.byId.values());
  }
  // One projected footprint and optical path per deck, including the
  // difference between a low approach and a view down through the haze.
  paint(fields) {
    const {seconds, atmosphere} = this;
    const eye = this.scene?.camera?.positionWC ?? null;
    const haze = atmosphere?.haze;
    const focal = haze ? lightFocalLength(this.scene) : 0;
    const eyeHeight = this.scene?.camera?.positionCartographic?.height ?? 0;
    const daylight = atmosphere?.tones?.daylight ?? 1;
    let touched = false;
    for (const lamps of fields) {
      if(eye&&lamps.field&&paintGlows(this,lamps.field,eye,focal,eyeHeight))touched=true;
      const origin = lamps.origin;
      const distance = eye && origin ? Math.hypot(origin.x - eye.x, origin.y - eye.y, origin.z - eye.z) : 0;
      if (distance > LIGHT_TICK_METRES) continue;
      let size = 1, gain = 1;
      if (haze && distance > APPROACH_METRES) {
        const path = distance - APPROACH_METRES;
        const ratio = path / (0.43 * focal);
        // Clamp to a subpixel footprint. Quantisation avoids rewriting
        // thousands of points for subpixel changes of camera position.
        size = Math.round(64 * Math.max(0.22, 1 / Math.sqrt(1 + ratio * ratio))) / 64;
        const through = 1 - hazeAmount({distance:path, eyeHeight,
          extinction:haze.extinction, scaleHeight:haze.scaleHeight});
        gain = Math.round(255 * through * (1 - 0.6 * daylight * (1 - size))) / 255;
      }
      const shimmer = Math.max(0, Math.min(1, (size - 0.375) * 3));
      // In the distance regular fixtures resolve to their time average.
      // Only the independently timed beacon needs another colour write.
      const resized = lamps.size !== size;
      if (!resized && lamps.gain === gain && (shimmer === 0 || gain === 0)) {
        if (gain && lamps.beacon && paintLamp(lamps.beacon, seconds, gain, 1, this.scratchColour)) touched = true;
        continue;
      }
      lamps.size = size;
      lamps.gain = gain;
      for (const lamp of lamps) {
        if (resized) {
          const scale = lamp.kind === 'beacon' ? 0.5 + size * 0.5 : size;
          lamp.point.pixelSize = (LIGHT_PIXELS[lamp.kind] ?? 4) * scale;
        }
        if (paintLamp(lamp, seconds, gain, shimmer, this.scratchColour)) touched = true;
      }
    }
    return touched;
  }
  destroy() {
    this.clearAll();
    if(this.glows&&!this.glows.isDestroyed?.())this.scene.primitives.remove(this.glows);
    if (this.scene?.primitives && !this.points.isDestroyed?.()) this.scene.primitives.remove(this.points);
  }
}

// Each nearby apron uses a 512² irradiance map, baked when its layout
// changes. Local metre coordinates match the geometry, including rotated
// and circular decks. Red is overhead light, green is warm shelter spill,
// blue is the small pool around each inset fitting. Inverse alpha marks
// only the high mast heads, so taxi lamps never light a rotor overhead.
// One gradient a lamp, some 250 for a deck: it may be left between two of them.
function* apronMap({layout,outline,radius}){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=512;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#000';ctx.fillRect(0,0,512,512);
  const k=256/radius;
  ctx.setTransform(k,0,0,k,256,256);
  ctx.beginPath();
  for(const [x,y] of outline)ctx.lineTo(x,y);
  ctx.closePath();ctx.clip();
  ctx.globalCompositeOperation='lighter';
  function pool(x,y,r,colour,gain){
    const grad=ctx.createRadialGradient(x,y,0,x,y,r);
    grad.addColorStop(0,colour);grad.addColorStop(.36,colour+'ae');
    grad.addColorStop(.72,colour+'2b');grad.addColorStop(1,colour+'00');
    ctx.fillStyle=grad;ctx.globalAlpha=gain;ctx.fillRect(x-r,y-r,2*r,2*r);
  }
  for(const g of layout.gates??[])pool(...g.center_m,Math.max(14,g.radius_m*2.55),'#ff0000',.72);
  for(const f of layout.fatos??[])pool(...f.center_m,f.radius_m*1.65,'#ff0000',.38);
  for(const b of layout.boarding_points??[]){
    const door=b.lounge?.door_m??b.center_m;
    if(door)pool(...door,6,'#00ff00',.58);
  }
  yield;
  let count=0;
  for(const lamp of lampsOf(layout)){
    if(lamp.kind!=='beacon')pool(...lamp.point,lamp.kind==='fato'?2.1:1.38,'#0000ff',.86);
    if(++count%12===0)yield;
  }
  const masts=[];
  eachMast({layout,outline},(...mast)=>masts.push(mast));
  for(const [x,y,dx,dy] of masts){
    pool(x-dx*9,y-dy*9,25,'#ff0000',.75);
    ctx.globalCompositeOperation='destination-out';
    pool(x-dx*.5,y-dy*.5,2,'#000000',.94);
    ctx.globalCompositeOperation='lighter';
  }
  // The roof intercepts the floodlights. Let the indoor finish light the
  // room and keep the warm patch on the pavement outside its actual door.
  ctx.globalCompositeOperation='source-over';
  ctx.globalAlpha=.93;ctx.fillStyle='#000';
  for(const point of layout.boarding_points??[]){
    const ring=point.lounge?.corners_m;
    if(!ring?.length)continue;
    ctx.beginPath();
    for(const [x,y] of ring)ctx.lineTo(x,y);
    ctx.closePath();ctx.fill();
  }
  return canvas;
}

// Two fixed slots share one sampler. Swapping the order by distance never
// uploads either map again. The wider, cheaper lights cover all other sites.
const SPILL_END=2150;
// The picture of a deck is painted before its light reaches the eye: from this
// far out, for at most this long in a frame. The last few are kept (1 MB each),
// so that passing to and fro between decks paints nothing.
const PAINT_END=3100,PAINT_MS=1.5,PICTURES=5;
// How many floodlight heads of one deck the pass is told of, for their image
// on wet paving. The installed decks carry 8 to 20 (measured 2026-12-17).
export const APRON_MASTS=24;
// Where the floodlight heads of a deck stand, in its own metres. The lamp
// bar hangs just inside the mast (vertiport_massing.js windScreens).
export function mastHeads(field){
  const heads=[];
  if(field?.outline?.length>=3)eachMast(field,(x,y,dx,dy)=>heads.push([x-dx*.45,y-dy*.45]));
  return heads;
}
export class ApronLighting {
  constructor(C,scene){
    this.C=C;this.scene=scene;
    const slot=()=>({eye:new C.Cartesian4(),east:new C.Cartesian4(),north:new C.Cartesian3()});
    const a=slot(),b=slot();
    this.slots=[a,b];this.eye=a.eye;
    this.pictures=new Map();
    a.eye.w=b.eye.w=0;
    // One list for both slots: x and y on the deck, the height of the lamp,
    // and 1 for a lamp that is there. A slot's lamps come first in its half.
    this.masts=Array.from({length:2*APRON_MASTS},()=>{
      const head=new C.Cartesian4();
      head.x=head.y=head.z=head.w=0;
      return head;
    });
    this.uniforms={u_apronEye:()=>a.eye,u_apronEast:()=>a.east,u_apronNorth:()=>a.north,
      u_apronEyeB:()=>b.eye,u_apronEastB:()=>b.east,u_apronNorthB:()=>b.north,
      u_apronMasts:()=>this.masts,
      u_apronMap:()=>this.texture??scene.context.defaultTexture};
  }
  // A custom deck with more masts than the list holds keeps every n-th one.
  listMasts(index,field){
    const heads=mastHeads(field),stride=Math.max(1,Math.ceil(heads.length/APRON_MASTS));
    for(let i=0;i<APRON_MASTS;i++){
      const head=heads[i*stride],entry=this.masts[index*APRON_MASTS+i];
      entry.x=head?head[0]:0;entry.y=head?head[1]:0;entry.z=MAST_M;entry.w=head?1:0;
    }
  }
  build(field){
    const texture=new this.C.Texture({context:this.scene.context,width:512,height:1024,flipY:false,preMultiplyAlpha:false});
    try{texture.copyFrom({source:this.picture(field)});return texture;}
    catch(e){texture.destroy();throw e;}
  }
  upload(field,index){this.texture.copyFrom({source:this.picture(field),yOffset:index*512});}
  // The finished picture of a deck, brought to its end here if it was only begun.
  picture(field){
    const entry=this.entry(field);
    entry.canvas??=atOnce(entry.steps??=apronMap(field));
    entry.steps=null;
    return entry.canvas;
  }
  entry(field){
    const entry=this.pictures.get(field)??{canvas:null,steps:apronMap(field)};
    this.pictures.delete(field);this.pictures.set(field,entry);
    if(this.pictures.size>PICTURES)this.pictures.delete(this.pictures.keys().next().value);
    return entry;
  }
  // A part of a picture not wanted yet. One that cannot be painted is left for `place` to say so.
  paintAhead(field){
    const entry=this.entry(field);
    try{
      const until=performance.now()+PAINT_MS;
      do{
        const step=entry.steps.next();
        if(step.done){entry.canvas=step.value;entry.steps=null;return;}
      }while(performance.now()<until);
    }catch{entry.steps=null;}
  }
  clear(){
    for(const slot of this.slots){slot.eye.w=0;slot.share=0;slot.field=null;}
    for(const head of this.masts)head.w=0;
    this.pictures.clear();
    this.texture?.destroy();this.texture=null;
  }
  update(lamps,position,day){
    const [a,b]=this.slots;
    a.eye.w=b.eye.w=0;a.share=b.share=0;
    if(!lamps?.enabled||!lamps.visible||!position||!(day<.9))return;
    let first,second,next,d1=Infinity,d2=Infinity,d3=Infinity;
    for(const {field:f} of lamps.byId.values()){
      if(!f)continue;
      const m=f.matrix;
      const d=Math.hypot(position.x-m[12],position.y-m[13],position.z-m[14]);
      if(d<d1){d3=d2;d2=d1;next=second;second=first;d1=d;first=f;}
      else if(d<d2){d3=d2;d2=d;next=second;second=f;}
      else if(d<d3){d3=d;next=f;}
    }
    this.placed=false;
    if(d1<SPILL_END){
      const swap=b.field===first||(a.field===second&&second!==undefined);
      this.place(swap?1:0,first,position,day,d1,d3);
      if(d2<SPILL_END)this.place(swap?0:1,second,position,day,d2,d3);
    }
    if(this.placed)return;
    const coming=[[first,d1],[second,d2],[next,d3]].find(([field,distance])=>{
      const entry=field&&this.pictures.get(field);
      return field&&distance<PAINT_END&&(!entry||entry.steps);
    });
    if(coming)this.paintAhead(coming[0]);
  }
  place(index,field,position,day,distance,third){
    const slot=this.slots[index],{east,north}=slot,m=field.matrix;
    // Even a custom layout with three very close ports keeps a continuous
    // edge as the last detailed slot changes hands.
    const share=smooth(0,180,third-distance);
    if((1-smooth(630,SPILL_END,distance))*share<=0)return;
    if(slot.field!==field){
      // One deck a frame is painted and sent to the GPU; a second one lights up with the next.
      if(this.placed)return;
      this.placed=true;
      slot.field=field;slot.valid=false;
      try{
        if(!this.texture)this.texture=this.build(field);
        else this.upload(field,index);
        this.listMasts(index,field);
        slot.valid=true;
      }catch(error){console.warn('Apron illumination unavailable',error);return;}
      east.x=m[0];east.y=m[1];east.z=m[2];east.w=.5/field.radius;
      north.x=m[4];north.y=m[5];north.z=m[6];
    }
    if(!slot.valid)return;
    slot.share=share;
    this.aim(slot,position,day,distance);
  }
  // Where an eye is over a slot's deck, and how much of the deck's light
  // an eye that far off is given.
  aim(slot,position,day,distance){
    const eye=slot.eye,m=slot.field.matrix;
    const x=position.x-m[12],y=position.y-m[13],z=position.z-m[14];
    eye.x=x*m[0]+y*m[1]+z*m[2];eye.y=x*m[4]+y*m[5]+z*m[6];
    eye.z=x*m[8]+y*m[9]+z*m[10];
    eye.w=(1-smooth(630,SPILL_END,distance))*slot.share*(1-day/.9);
  }
  // The decks the last update lit, placed for another eye: no deck is
  // chosen and no map uploaded. A second picture of the same scene (the
  // cockpit's camera view, shared_view_camera.js) asks for this before it
  // is drawn and again once the camera is back. Drawn with the first eye's
  // place, every pool of light lay off its lamp by the distance between
  // the two eyes, or off the deck altogether.
  bind(position,day){
    if(!position)return;
    for(const slot of this.slots){
      slot.eye.w=0;
      if(!(slot.share>0)||!slot.field||!slot.valid||!(day<.9))continue;
      const m=slot.field.matrix;
      this.aim(slot,position,day,Math.hypot(position.x-m[12],position.y-m[13],position.z-m[14]));
    }
  }
}

export const APRON_LIGHT_GLSL=`
uniform vec4 u_apronEye;
uniform vec4 u_apronEast;
uniform vec3 u_apronNorth;
uniform vec4 u_apronEyeB;
uniform vec4 u_apronEastB;
uniform vec3 u_apronNorthB;
uniform sampler2D u_apronMap;
uniform vec4 u_apronMasts[${2*APRON_MASTS}];
// The pool of light round the inset fittings at a place on a deck's map.
float apronPool(vec2 uv,float slot){
  if(any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.))))return 0.;
  return textureLod(u_apronMap,vec2(uv.x,.5*(slot+clamp(uv.y,.001,.999))),0.).b;
}
// What a wet deck shows of its own lamps, worked from where the lamps
// stand and not from the picture: the light stays with its lamp while the
// camera turns or travels, begins at no fixed distance from the eye, and a
// lamp outside the frame still shines on the paving. The film is rough, so
// an image is drawn out along the look and hardly across it.
vec3 apronSheen(vec3 p,float wet,vec4 observer,vec4 axis,float slot){
  vec2 away=p.xy-observer.xy;
  float span=max(length(away),.5),drop=max(observer.z-p.z,.3);
  vec2 look=away/span;
  // The deck film's own law (vertiport_pilot_detail.js): little looked
  // down on, more looked along.
  float edge=pow(1.-drop/sqrt(span*span+drop*drop),3.);
  // Broken by the grain of the film, as its average where a pixel covers
  // more deck along the look than a grain.
  float reach=(span*span+drop*drop)/(drop*max(1.,.5*czm_viewport.w*czm_projection[1][1]));
  float grain=mix(noise(p.xy*1.46),.5,smoothstep(.25,.9,reach));
  float film=wet*(.3+.7*grain);
  // An inset fitting lies in the film: a tail towards the eye.
  vec2 tail=look*(.7+3.3*edge);
  float pools=.6*apronPool((p.xy+tail)*axis.w+.5,slot)+.32*apronPool((p.xy+tail*2.5)*axis.w+.5,slot);
  vec3 sheen=vec3(.048,.19,.23)*pools*edge*1.5;
  // A floodlight head is mirrored where the look, turned up by the deck,
  // passes over it at the lamp's own height.
  float glare=0.;
  int first=int(slot)*${APRON_MASTS};
  for(int i=0;i<${APRON_MASTS};i++){
    vec4 lamp=u_apronMasts[first+i];
    if(lamp.w<=0.)break;
    vec2 to=lamp.xy-p.xy;
    float along=dot(to,look);
    if(along<=0.)continue;
    float side=to.x*look.y-to.y*look.x;
    // The 1.9 m lamp bar as wide as it looks from here, and a little spread:
    // a core and a faint skirt three times as wide.
    float width=.95*span/(along+span)+.02*span+.03;
    float across=side*side/(width*width);
    float stretch=log(max(drop*along,.001)/(span*max(lamp.z-p.z,.5)));
    glare+=(.72*exp(-across)+.28*exp(-across*.11))*exp(-.9*stretch*stretch);
  }
  sheen+=vec3(1.,.94,.81)*min(glare,1.5)*(.12+.88*edge)*.85;
  return sheen*film;
}
vec3 apronLighting(vec3 color,vec3 rayM,float wet,vec4 observer,vec4 axis,vec3 north,float slot){
  vec3 east=axis.xyz;
  vec3 p=observer.xyz+vec3(dot(rayM,east),dot(rayM,north),dot(rayM,cross(east,north)));
  vec2 uv=p.xy*axis.w+.5;
  if(p.z<-.38 || p.z>11. || any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.))))return color;
  uv.y=.5*(slot+clamp(uv.y,.001,.999));
  vec4 map=textureLod(u_apronMap,uv,0.);
  float receive=smoothstep(-.38,-.08,p.z)*(1.-smoothstep(5.8,10.5,p.z));
  float floorLight=1.-smoothstep(.07,.55,p.z);
  vec3 white=vec3(1.,.96,.89)*map.r;
  vec3 amber=vec3(1.,.66,.32)*map.g;
  // Keep taxi paint and contact shadows visible. Spill follows the first
  // surface under the ray and dies away above the aircraft.
  vec3 lit=(white+amber)*(color*1.18+vec3(.041));
  lit+=amber*(.09+.13*smoothstep(.08,.45,p.z))*(1.-smoothstep(2.65,3.45,p.z));
  lit+=vec3(.048,.19,.23)*map.b*floorLight*(.68+.48*wet);
  if(wet>0.&&floorLight>0.)lit+=floorLight*apronSheen(p,wet,observer,axis,slot);
  float mast=1.-smoothstep(.10,.48,abs(p.z-${MAST_M.toFixed(1)}));
  vec3 lens=vec3(1.,.94,.81)*(1.-map.a)*mast*1.64;
  return color+(1.-color)*(min(vec3(.78),receive*lit)+lens)*observer.w;
}
`;
