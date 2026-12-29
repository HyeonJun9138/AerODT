import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RouteGeometryFade, POINT_REACH} from '../../../visualization/web/route_geometry_fade.js';
import {LABEL_FADE_MS, labelFadeAlpha, labelDistanceAlpha} from '../../../visualization/web/label_fade.js';
import {GroundHeight, reachFor} from '../../../visualization/web/overlay_reach.js';
const C={SceneMode:{SCENE2D:2},Cartesian3:{distance:(a,b)=>Math.abs(a.x-b.x)},Color:{clone:c=>({...c})}};
const color=alpha=>({red:1,green:.5,blue:0,alpha});
const viewer={clock:{currentTime:0},scene:{mode:3},camera:{positionWC:{x:100},positionCartographic:{height:100}}};
test('points, outlines and dashed route colors fade without rebuilding or cumulative alpha loss',()=>{
 const fade=new RouteGeometryFade(C),point={color:color(1),outlineColor:color(.8)},material={color:color(.6),dashLength:16};
 const layer={visible:true,owned:[{position:{x:0},point},{polyline:{positions:[{x:0}],material}}]};
 fade.update(layer,viewer,0);assert.equal(point.color.alpha,0);assert.equal(material.color.alpha,0);
 fade.update(layer,viewer,450);assert.equal(point.color.alpha,.5);assert.equal(point.outlineColor.alpha,.4);assert.equal(material.color.alpha,.3);
 fade.update(layer,viewer,900);assert.equal(point.color.alpha,1);assert.equal(material.color.alpha,.6);
 const stable=material.color;fade.update(layer,viewer,1000);assert.equal(material.color,stable);assert.equal(material.dashLength,16);
 point.color={...color(.7),green:1};fade.update(layer,viewer,1100);assert.equal(point.color.green,1);assert.equal(point.color.alpha,.7);
 layer.visible=false;fade.update(layer,viewer,1200);layer.visible=true;fade.update(layer,viewer,1300);assert.equal(point.color.alpha,0);
});
test('corridor and hub instance bytes fade, respect restyle and zoom limits',()=>{
 const fade=new RouteGeometryFade(C),attributes={color:new Uint8Array([255,128,0,100])};
 const layer={visible:true,owned:[],primitive:{ready:true,getGeometryInstanceAttributes:()=>attributes},fadeMeshes:[{id:'hub',position:{x:0}}]};
 fade.update(layer,viewer,0);fade.update(layer,viewer,450);assert.equal(attributes.color[3],50);
 fade.update(layer,viewer,900);assert.equal(attributes.color[3],100);
 attributes.color=new Uint8Array([255,255,255,150]);fade.update(layer,viewer,1000);assert.equal(attributes.color[3],150);
 const v={...viewer,camera:{positionWC:{x:240500}}};fade.update(layer,v,1100);assert.equal(attributes.color[3],75);
 v.camera.positionWC.x=260000;fade.update(layer,v,1200);assert.equal(attributes.color[3],0);
});

test('replacement route geometry does not restart its fade, but later re-entry still does',()=>{
 const fade=new RouteGeometryFade(C),point={color:color(1)};
 const attributes={color:new Uint8Array([255,128,0,100])};
 const item={id:'hub',position:{x:0},base:[255,128,0,100],applied:[255,128,0,100],preserveFade:true};
 const layer={visible:true,owned:[{position:{x:0},point,aerodtPreserveFade:true}],
  primitive:{ready:true,getGeometryInstanceAttributes:()=>attributes},fadeMeshes:[item]};
 fade.update(layer,viewer,1000);
 assert.equal(point.color.alpha,1);assert.equal(attributes.color[3],100);
 layer.visible=false;fade.update(layer,viewer,1100);
 layer.visible=true;fade.update(layer,viewer,1200);
 assert.equal(point.color.alpha,0);assert.equal(attributes.color[3],0);
});

test('an arrival restart overrides refresh preservation for both annotations and corridor meshes',()=>{
 const fade=new RouteGeometryFade(C),point={color:color(1)},attributes={color:new Uint8Array([255,128,0,100])};
 const item={id:'hub',position:{x:0},base:[255,128,0,100],applied:[255,128,0,100],preserveFade:true};
 const layer={visible:true,owned:[{position:{x:0},point,aerodtPreserveFade:true}],
  primitive:{ready:true,getGeometryInstanceAttributes:()=>attributes},fadeMeshes:[item]};
 fade.restart();fade.update(layer,viewer,2000);
 assert.equal(point.color.alpha,0);assert.equal(attributes.color[3],0);
});

test('a transparent first GPU draw retains original mesh colour after readiness',()=>{
 const fade=new RouteGeometryFade(C),attributes={color:new Uint8Array([255,128,0,0])};
 const layer={visible:true,owned:[],primitive:{ready:false,getGeometryInstanceAttributes:()=>attributes},
  fadeMeshes:[{id:'late',position:{x:0},base:[255,128,0,100],applied:[255,128,0,0]}]};
 fade.update(layer,viewer,0,2200);assert.equal(attributes.color[3],0,'first GPU frame starts transparent');
 layer.primitive.ready=true;fade.update(layer,viewer,20,2200);assert.equal(attributes.color[3],0);
 fade.update(layer,viewer,1120,2200);assert.equal(attributes.color[3],50);
 fade.update(layer,viewer,2220,2200);assert.equal(attributes.color[3],100);
});

test('a second arrival fades the network back in, rather than losing its colour', () => {
  // The fade multiplies each thing's full-strength colour, read once from the
  // layer. A second arrival restarts the clock; if it also forgot the colours,
  // the reading would be taken while everything was faded out and transparent
  // would be recorded as full strength - so the network would come back at
  // nothing and stay there.
  const fade = new RouteGeometryFade(C);
  const viewer = {clock: {currentTime: 0}, scene: {mode: 3}, camera: {positionWC: {x: 0}, positionCartographic: {height: 0}}};
  const line = {show: true, polyline: {positions: [{x: 0}], material: {color: {red: 0, green: 1, blue: 1, alpha: 0.85}},
    distanceDisplayCondition: {near: 0, far: 260000}}};
  const layer = {owned: [line], visible: true};
  const alpha = () => line.polyline.material.color.alpha;

  fade.update(layer, viewer, 0);
  assert.equal(alpha(), 0, 'nothing is drawn at full strength on the first pass');
  fade.update(layer, viewer, LABEL_FADE_MS);
  assert.equal(alpha(), 0.85, 'up to the colour the layer drew it in');

  // A second arrival: hidden, clock restarted, then shown again.
  layer.visible = false;
  fade.update(layer, viewer, LABEL_FADE_MS + 1);
  assert.equal(alpha(), 0, 'held at nothing while it is away');
  fade.restart();
  layer.visible = true;
  fade.update(layer, viewer, 2000);
  assert.equal(alpha(), 0, 'starts from nothing again');
  fade.update(layer, viewer, 2000 + LABEL_FADE_MS);
  assert.equal(alpha(), 0.85, 'and comes all the way back');
});

test('while the map opens the routes come in first and the captions after them, each from nothing', () => {
  const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(globe.slice(globe.indexOf('  paintInfrastructureFade(now) {'), globe.indexOf('  updateEditorPointer(now) {')), /comes:part=>unveiled\(v\.scene,part\)>0/);
  const world = readFileSync(new URL('../../../visualization/web/vertiport_world.js', import.meta.url), 'utf8');
  const paint = world.slice(world.indexOf('export function paintNames('), world.indexOf('export class VertiportWorld'));
  assert.match(paint, /const there = part => enabled && \(!comes \|\| comes\(part\)\)/);
  assert.match(paint, /lines\.update\(route, v, now, fadeMs, there\('routes'\), false\)/);
  assert.match(paint, /names\.update\(route\.owned, v, now, there\('names'\) && route\.visible/);
  assert.match(paint, /endsWith\?\.\(':marker'\) \? 'ports' : 'names'/);
  assert.match(paint, /stamp\.opened !== opened/, 'a map at rest notices that the next part has begun');
  assert.doesNotMatch(paint, /Fade=undefined/, 'replacing one loses the colours it had read');
});

// ---- kept inputs, unchanged colours and steady meshes -------------------------
// Entities announce every change as Cesium does (`definitionChanged`), colours
// included, and a mesh's colour is read from its primitive as a new array each
// time. The pass is compared with the algorithm as it was before it kept
// anything (copied below): colours, every write and its order, casing calls,
// mesh bytes, along random camera paths with restyles, hidden layers and
// rebuilt primitives.
class Announcing {constructor() {this.listeners = [];} addEventListener(f) {this.listeners.push(f); return () => {};} raiseEvent() {for (const f of this.listeners) f();}}
const constant = value => ({isConstant: true, getValue: () => value});
const C3 = {...C, SceneMode: {SCENE2D: 2, SCENE3D: 3}, Cartesian3: {distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)}};
const camera3 = (x, y, z) => ({clock: {currentTime: 0}, scene: {mode: 3, globe: {getHeight: () => 0, tilesLoaded: true}},
  camera: {positionWC: {x, y, z}, positionCartographic: {longitude: x, latitude: y, height: z}}});
function seeded(seed) {let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);}
// Graphics whose colour fields announce a write on their entity, as Cesium's do.
function announced(entity, fields, log, tag) {
  const graphics = {}, values = {...fields};
  for (const key of Object.keys(fields)) Object.defineProperty(graphics, key, {enumerable: true, get: () => values[key],
    set: value => {values[key] = value; log.push(`${tag}.${key}`); entity.definitionChanged.raiseEvent();}});
  return graphics;
}
function network(seed, log, counted) {
  const r = seeded(seed), owned = [], fadeMeshes = [], store = new Map(), casingCalls = [];
  for (let i = 0; i < 120; i++) {
    const e = {definitionChanged: new Announcing(), show: true, aerodtCased: i % 3 === 1 ? `c${i}` : undefined};
    const at = () => ({x: (r() - .5) * 200000, y: (r() - .5) * 200000, z: 300});
    if (i % 3 === 0) {
      e.position = constant(at());
      e.point = announced(e, {color: color(1), outlineColor: color(.8), distanceDisplayCondition: constant({near: 0, far: 260000})}, log, `p${i}`);
    } else {
      e.polyline = announced(e, {positions: constant([at(), at(), at()]), distanceDisplayCondition: i % 2 ? constant({near: 0, far: 260000}) : undefined, material: undefined}, log, `l${i}`);
      e.polyline.material = announced(e, {color: color(.6)}, log, `m${i}`);
    }
    owned.push(e);
  }
  for (let i = 0; i < 60; i++) {
    const id = `mesh${i}`;
    fadeMeshes.push({id, position: {x: (r() - .5) * 500000, y: (r() - .5) * 500000, z: 300}});
    store.set(id, new Uint8Array([255, 128, 0, 100]));
  }
  const attributes = new Map();
  const primitive = {ready: true, getGeometryInstanceAttributes(id) {
    if (!attributes.has(id)) {const o = {}; Object.defineProperty(o, 'color', {get: () => Uint8Array.from(store.get(id)), set: v => {store.get(id).set(v);}}); attributes.set(id, o);}
    return attributes.get(id);
  }};
  return {store, casingCalls, layer: {visible: true, owned, fadeMeshes, primitive, ...(counted ? {revision: 1, fillRevision: 0} : {}),
    casings: {setStrong: (id, strong) => {casingCalls.push(`${id}:${strong}`);}}}};
}
// The pass before 2026-11-23, verbatim apart from its name.
const readValue=(p,t)=>p?.getValue?p.getValue(t):p;
const sameColour=(a,b)=>a&&b&&['red','green','blue','alpha'].every(k=>a[k]===b[k]);
const differs=(a,b)=>a[0]!==b[0]||a[1]!==b[1]||a[2]!==b[2]||a[3]!==b[3];
class FullReadingGeometryFade {
  constructor(C) {this.C=C;this.states=new WeakMap();this.colors=new WeakMap();this.started=0;this.ground=new GroundHeight(C);
    this.ignorePreservedGeometry=false;this.ignorePreservedMeshes=false;}
  restart() {this.states=new WeakMap();this.ignorePreservedGeometry=true;this.ignorePreservedMeshes=true;}
  alpha(key,position,range,viewer,now,visible,fadeMs=LABEL_FADE_MS,preserveFade=false,reach=0) {
    const distance=viewer.scene.mode===this.C.SceneMode.SCENE2D?viewer.camera.positionCartographic.height:
      position?this.C.Cartesian3.distance(viewer.camera.positionWC,position):0;
    if(reach)range={near:range.near,far:reachFor(range.far,this.ground.read(viewer))*reach};
    const inside=visible&&distance>=range.near&&distance<=range.far;
    let state=this.states.get(key);
    if(!state){state=inside&&preserveFade?{visible:true,start:now-fadeMs,duration:fadeMs}:{visible:false};this.states.set(key,state);}
    if(inside&&!state.visible){state.start=now;state.duration=fadeMs;this.started++;}
    state.visible=inside;
    return inside?labelFadeAlpha(now-state.start,state.duration)*labelDistanceAlpha(distance,range.near,range.far):0;
  }
  nearest(positions,viewer) {
    if(!positions?.length)return undefined;
    const eye=viewer.camera?.positionWC,distance=this.C.Cartesian3.distance;
    let best=positions[Math.floor(positions.length/2)];
    if(!eye||positions.length<2)return best;
    let least=distance(eye,best);
    for(const candidate of [positions[0],positions[positions.length-1]]){
      const d=distance(eye,candidate);if(d<least){least=d;best=candidate;}
    }
    return best;
  }
  tint(owner,field,alpha,time) {
    const current=readValue(owner?.[field],time);if(!current||!Number.isFinite(current.alpha))return;
    let fields=this.colors.get(owner);if(!fields){fields=new Map();this.colors.set(owner,fields);}
    let state=fields.get(field);
    if(state&&state.alpha===alpha&&sameColour(current,state.applied))return;
    if(!state||!sameColour(current,state.applied))state={base:this.C.Color.clone(current)};
    const target=this.C.Color.clone(state.base);target.alpha*=alpha;
    if(!sameColour(current,target))owner[field]=target;
    state.applied=target;state.alpha=alpha;fields.set(field,state);
  }
  update(layer,viewer,now,fadeMs=LABEL_FADE_MS,enabled=true,meshes=true) {
    const time=viewer.clock.currentTime;
    for(const e of layer.owned){
      const positions=readValue(e.polyline?.positions,time);
      const position=readValue(e.position,time)??this.nearest(positions,viewer);
      for(const g of [e.point,e.polyline,e.cylinder]){
        if(!g)continue;
        const range=readValue(g.distanceDisplayCondition,time)??{near:0,far:260000};
        const alpha=this.alpha(g,position,range,viewer,now,enabled&&layer.visible&&e.show!==false,fadeMs,
          e.aerodtPreserveFade&&!e.aerodtRouteGeometryFadeConsumed&&!this.ignorePreservedGeometry,g===e.point?POINT_REACH:1);
        this.tint(g,'color',alpha,time);this.tint(g,'outlineColor',alpha,time);
        if(g.material?.color)this.tint(g.material,'color',alpha,time);
        if(g===e.polyline&&e.aerodtCased!==undefined)layer.casings?.setStrong(e.aerodtCased,alpha>=.999);
      }
      e.aerodtRouteGeometryFadeConsumed=true;
    }
    if(meshes)this.updateMeshes(layer,viewer,now,fadeMs,enabled);
    this.ignorePreservedGeometry=false;
  }
  updateMeshes(layer,viewer,now,fadeMs=LABEL_FADE_MS,enabled=true) {
    if(!layer?.primitive?.ready)return;
    for(const item of layer.fadeMeshes??[]){
      const attributes=layer.primitive.getGeometryInstanceAttributes(item.id);
      if(!attributes?.color)continue;
      const current=attributes.color;
      if(!item.base || (item.applied&&differs(current,item.applied)))item.base=Uint8Array.from(current);
      const alpha=this.alpha(item,item.position,{near:0,far:260000},viewer,now,enabled&&layer.visible,fadeMs,
        item.preserveFade&&!this.ignorePreservedMeshes);
      item.preserveFade=false;
      const opacity=Math.round(item.base[3]*alpha);
      if(current[0]!==item.base[0]||current[1]!==item.base[1]||current[2]!==item.base[2]||current[3]!==opacity){
        const next=Uint8Array.from(item.base);next[3]=opacity;
        attributes.color=next;item.applied=next;
      }else if(!item.applied||differs(current,item.applied))item.applied=Uint8Array.from(current);
    }
    this.ignorePreservedMeshes=false;
  }
}
const colours = layer => layer.owned.flatMap(e => [e.point?.color, e.point?.outlineColor, e.polyline?.material?.color].map(c => c ? `${c.red},${c.green},${c.blue},${c.alpha}` : '-'));

test('kept inputs, skipped no-op tints and steady meshes leave every colour exactly as a full reading does', () => {
  // A layer that counts what it writes on its meshes, as RouteLayer does, lets the far ones rest as well.
  for (const [seed, counted] of [[1, false], [2, false], [3, false], [4, true], [5, true], [6, true]]) {
    const logs = {kept: [], full: []}, worlds = {kept: network(seed, logs.kept, counted), full: network(seed, logs.full)};
    const fades = {kept: new RouteGeometryFade(C3), full: new FullReadingGeometryFade(C3)}, r = seeded(seed * 17);
    let x = 0, y = 0, z = 800, now = 0, enabled = true;
    for (let pass = 0; pass < 600; pass++) {
      const jump = r(), drifting = pass % 200 > 120;
      if (drifting) x += 1500; else if (jump < .04) {x = (r() - .5) * 400000; y = (r() - .5) * 400000;}
      else if (jump < .08) z = 100 + r() * 40000; else {x += (r() - .5) * 800; y += (r() - .5) * 800;}
      now += r() < .03 ? -r() * 300 : 16 + r() * 40;
      if (r() < .02) enabled = !enabled;
      const actions = Array.from({length: r() < .3 ? 1 + Math.floor(r() * 3) : 0}, () => [Math.floor(r() * 5), r(), r()]);
      if (r() < .01) actions.push([5, r(), r()]);
      if (r() < .005) actions.push([6, r(), r()]);
      const restart = r() < .005;
      for (const which of ['kept', 'full']) {
        const {layer, store} = worlds[which], fade = fades[which];
        for (const [kind, a, b] of actions) {
          const e = layer.owned[Math.floor(a * layer.owned.length)], mesh = layer.fadeMeshes[Math.floor(a * layer.fadeMeshes.length)];
          if (kind === 0) {e.show = !e.show; e.definitionChanged.raiseEvent();}
          else if (kind === 1 && e.point) e.point.color = {red: 1, green: b, blue: 0, alpha: b};
          else if (kind === 1) e.polyline.material = announced(e, {color: color(b)}, logs[which], 'restyled');
          else if (kind === 2 && e.point) e.point.distanceDisplayCondition = constant({near: b < .3 ? 500 : 0, far: 1000 + b * 100000});
          else if (kind === 3 && e.position) {e.position = constant({x: (b - .5) * 200000, y: 0, z: 300}); e.definitionChanged.raiseEvent();}
          else if (kind === 4) {
            layer.primitive.getGeometryInstanceAttributes(mesh.id).color = new Uint8Array([200, 255 * b, 0, 40 + 100 * b]);
            if (counted && which === 'kept') layer.fillRevision++;
          }
          else if (kind === 5) layer.visible = !layer.visible;
          else if (kind === 6) layer.primitive = {...layer.primitive};
        }
        if (restart) fade.restart();
        const viewer = camera3(x, y, z);
        fade.update(layer, viewer, now, 900, enabled, false);
        fade.updateMeshes(layer, viewer, now, 900);
        store.snapshot = [...store.values()].map(v => v.join(',')).join('|');
      }
      const where = `seed ${seed} pass ${pass}`;
      assert.deepEqual(colours(worlds.kept.layer), colours(worlds.full.layer), where);
      assert.equal(worlds.kept.store.snapshot, worlds.full.store.snapshot, where);
      assert.deepEqual(logs.kept, logs.full, `${where}: the same writes in the same order`);
      assert.deepEqual(worlds.kept.casingCalls, worlds.full.casingCalls, where);
      assert.equal(fades.kept.started, fades.full.started, where);
      logs.kept.length = logs.full.length = worlds.kept.casingCalls.length = worlds.full.casingCalls.length = 0;
    }
  }
});

test('an invisible route is zeroed once per style, without scanning all corridor attributes during a flight',()=>{
  const fade=new RouteGeometryFade(C3),owner={color:new Uint8Array([10,20,30,100])};
  let reads=0;
  const primitive={ready:true,show:false,getGeometryInstanceAttributes(){reads++;return owner;}};
  const layer={visible:false,primitive,fillRevision:0,fadeMeshes:[{id:'route',position:{x:0,y:0,z:0}}]};
  const frame=now=>fade.updateMeshes(layer,camera3(now,0,290),now);
  frame(0);assert.equal(owner.color[3],0);
  for(let t=16;t<=3200;t+=16)frame(t);
  assert.equal(reads,1);
  owner.color=new Uint8Array([40,70,80,178]);layer.fillRevision++;
  frame(3216);frame(3232);
  assert.equal(reads,2);assert.equal(owner.color[3],0);
  layer.primitive={...primitive};
  frame(3250);assert.equal(reads,3);
  layer.visible=layer.primitive.show=true;
  frame(3300);assert.equal(owner.color[3],0);
  frame(4300);assert.deepEqual([...owner.color],[40,70,80,178]);
  layer.visible=layer.primitive.show=false;
  frame(4320);assert.equal(owner.color[3],0);
  const hidden=reads;
  fade.restart();frame(4340);frame(4356);assert.equal(reads,hidden+1);
});

test('an unchanged corridor group skips the per-mesh pass only inside its shortest whole-distance bound',()=>{
  const fade=new RouteGeometryFade(C3),values=[0,1].map(()=>new Uint8Array([22,45,69,200]));
  let visits=0;
  const meshes=[0,1].map(i=>({id:i,position:{x:i*210000,y:0,z:0}}));
  const layer={visible:true,revision:1,fillRevision:1,fadeMeshes:meshes,primitive:{ready:true,
    getGeometryInstanceAttributes:id=>({get color(){return values[id]},set color(value){values[id]=value}})}};
  const list=meshes[Symbol.iterator].bind(meshes);
  meshes[Symbol.iterator]=()=>{visits++;return list();};
  const frame=(now,x=0)=>fade.updateMeshes(layer,camera3(x,0,300),now);
  for(let t=0;t<=2000;t+=100)frame(t);
  const before=visits;
  for(let t=2100;t<2800;t+=16)frame(t,t);
  assert.equal(visits,before);
  layer.fillRevision++;frame(2800);assert.equal(visits,before+1);
  frame(2900,-30000);assert.ok(values[1][3]>0&&values[1][3]<200);
  frame(3000,-60000);assert.equal(values[1][3],0);
  layer.visible=false;frame(3100);assert.equal(values[0][3],0);
  layer.visible=true;frame(3200);assert.equal(values[0][3],0);
  frame(5100);frame(5200);assert.equal(values[0][3],200);
  fade.restart();frame(5300);assert.equal(values[0][3],0);
});

test('a line the layer colours anew keeps the property Cesium holds, at the strength the fade has reached', () => {
  class CallbackProperty {constructor(read, isConstant) {Object.assign(this, {read, isConstant});} getValue(t, result) {return this.read(t, result);}}
  class ColorMaterialProperty {constructor(held) {this.color = held;}}
  const engine = {...C3, CallbackProperty, ColorMaterialProperty, Color: {clone: (c, result = {}) => Object.assign(result, {red: c.red, green: c.green, blue: c.blue, alpha: c.alpha})}};
  const fade = new RouteGeometryFade(engine), material = new ColorMaterialProperty(color(1)), other = {red: 1, green: .3, blue: .2, alpha: .8};
  fade.tint(material, 'color', .25, 0, true);
  const live = material.color;
  assert.equal(live.getValue(0).alpha, .25);
  assert.equal(live.repaint(other), true);
  assert.deepEqual(live.getValue(0), {...other, alpha: .2});
  assert.equal(other.alpha, .8, 'the colour handed in is not kept');
  fade.tint(material, 'color', 1, 0, true);
  assert.equal(material.color, live);
  assert.deepEqual(live.getValue(0), other, 'and the fade goes on from it');
  fade.tint(material, 'color', 0, 0, true); live.repaint(color(1)); assert.equal(live.getValue(0).alpha, 0, 'out of sight it stays there');
});

test('the corridors of a city out of sight do not keep the pass awake, and come back when the camera could see them', () => {
  const values = [0, 400000].map(() => new Uint8Array([22, 45, 69, 200])), attributes = values.map((value, i) =>
    ({get color() {reads[i]++; return Uint8Array.from(value);}, set color(next) {value.set(next);}})), reads = [0, 0];
  const layer = {visible: true, revision: 1, fillRevision: 1, primitive: {ready: true, getGeometryInstanceAttributes: i => attributes[i]},
    fadeMeshes: [0, 400000].map((x, id) => ({id, position: {x, y: 0, z: 0}}))};
  let visits = 0;
  const list = layer.fadeMeshes[Symbol.iterator].bind(layer.fadeMeshes);
  layer.fadeMeshes[Symbol.iterator] = () => {visits++; return list();};
  const fade = new RouteGeometryFade(C3), frame = (now, x = 0) => fade.updateMeshes(layer, camera3(x, 0, 300), now);
  for (let now = 0; now <= 2000; now += 50) frame(now);
  assert.deepEqual([values[0][3], values[1][3]], [200, 0]);
  const settled = [visits, ...reads];
  for (let now = 2050; now <= 12000; now += 50) frame(now, now * 5);
  assert.deepEqual([visits, ...reads], settled, 'sixty kilometres nearer it is still out of sight: not one mesh is looked at');
  // Coloured anew while out of sight: brought to nothing again, and that is the colour it returns in.
  values[1].set([255, 77, 77, 120]); layer.fillRevision++;
  frame(12050, 60000); assert.equal(values[1][3], 0);
  frame(12100, 200000); assert.equal(values[1][3], 0, 'within reach its fade begins');
  for (let now = 12150; now <= 14000; now += 50) frame(now, 200000);
  assert.deepEqual([...values[1]], [255, 77, 77, 120]);
  frame(14050, 0); assert.equal(values[1][3], 0);
});

test('a steady mesh is not read while it stays whole, and a restyle meanwhile is its new full strength', () => {
  let reads = 0;
  const value = new Uint8Array([255, 128, 0, 100]), attributes = {};
  Object.defineProperty(attributes, 'color', {get: () => {reads++; return Uint8Array.from(value);}, set: v => value.set(v)});
  const layer = {visible: true, owned: [], primitive: {ready: true, getGeometryInstanceAttributes: () => attributes},
    fadeMeshes: [{id: 'hub', position: {x: 0, y: 0, z: 0}}]};
  const fade = new RouteGeometryFade(C3);
  for (let now = 0; now <= 1000; now += 100) fade.updateMeshes(layer, camera3(500, 0, 300), now);
  assert.equal(value[3], 100, 'faded in, whole');
  const before = reads;
  for (let now = 1100; now <= 3000; now += 16) fade.updateMeshes(layer, camera3(500 + now, 0, 300), now);
  assert.equal(reads, before, 'nothing read while it can only stay whole');
  value.set([255, 255, 255, 150]);
  for (let now = 3016; now <= 3200; now += 16) fade.updateMeshes(layer, camera3(3500, 0, 300), now);
  assert.equal(value[3], 150, 'a restyle is left as it is');
  layer.visible = false;fade.updateMeshes(layer, camera3(3500, 0, 300), 3300);
  assert.deepEqual([...value], [255, 255, 255, 0], 'and is what the next fade works from');
  layer.visible = true;
  for (let now = 3400; now <= 5000; now += 100) fade.updateMeshes(layer, camera3(3500, 0, 300), now);
  assert.equal(value[3], 150);
});

test('a waypoint out of its reach is not tinted again until the camera could bring it in', () => {
  let reads = 0;
  const e = {definitionChanged: new Announcing(), show: true, position: {isConstant: true, getValue: () => {reads++; return {x: 60000, y: 0, z: 0};}}};
  e.point = announced(e, {color: color(1), outlineColor: color(.8)}, [], 'p');
  const layer = {visible: true, owned: [e]}, fade = new RouteGeometryFade(C3);
  // The first pass brings its colours to nothing; that write is a change, read again once.
  fade.update(layer, camera3(0, 0, 300), 0, 900, true, false);fade.update(layer, camera3(0, 0, 300), 33, 900, true, false);
  assert.equal(e.point.color.alpha, 0);
  const settled = reads;
  for (let step = 1; step <= 100; step++) fade.update(layer, camera3(step * 100, 0, 300), 33 + step * 33, 900, true, false);
  assert.equal(reads, settled, 'nothing read while it stays out of reach');
  for (let step = 101; step <= 600; step++) fade.update(layer, camera3(step * 100, 0, 300), 33 + step * 33, 900, true, false);
  assert.equal(e.point.color.alpha, 1, 'and it comes in when the camera arrives');
});

test('a geometry pass spread over slices tints each entity as the whole pass at that moment would', () => {
  const logs = {kept: [], full: []}, sliced = network(5, logs.kept), whole = network(5, logs.full);
  const fade = new RouteGeometryFade(C3), reference = new FullReadingGeometryFade(C3);
  for (let pass = 0; pass < 80; pass++) {
    const viewer = camera3(pass * 1500 - 60000, 0, 900);
    for (const index of [0, 1]) {
      fade.update(sliced.layer, viewer, pass * 100 + index, 900, true, false, {index, count: 2});
      reference.update({...whole.layer, owned: whole.layer.owned.filter((_, i) => i % 2 === index)}, viewer, pass * 100 + index, 900, true, false);
    }
    assert.deepEqual(colours(sliced.layer), colours(whole.layer));
  }
});
