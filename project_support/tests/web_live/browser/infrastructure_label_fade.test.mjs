import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {InfrastructureLabelFade} from '../../../../digital_twin/visualization/web/infrastructure_label_fade.js';
import {RouteGeometryFade} from '../../../../digital_twin/visualization/web/route_geometry_fade.js';
import {ARRIVAL_FADE_MS, LABEL_FADE_MS, labelFadeAlpha, labelDistanceAlpha} from '../../../../digital_twin/visualization/web/label_fade.js';
import {GroundHeight, reachFor} from '../../../../digital_twin/visualization/web/overlay_reach.js';
const C={NearFarScalar:class {constructor(near,nearValue,far,farValue){Object.assign(this,{near,nearValue,far,farValue});}},Cartesian3:{distance:(a,b)=>Math.abs(a.x-b.x)},SceneMode:{SCENE2D:2}};
const viewer={scene:{mode:3},camera:{positionWC:{x:500},positionCartographic:{height:500}}};
test('route and port annotations fade on creation, range entry and visibility restoration',()=>{
 const f=new InfrastructureLabelFade(C),e={position:{x:0},label:{distanceDisplayCondition:{near:0,far:1000},fillColor:'selected'}};
 f.update([e],viewer,0);assert.equal(e.label.translucencyByDistance.nearValue,0);
 f.update([e],viewer,450);assert.equal(e.label.translucencyByDistance.nearValue,.5);
 f.update([e],viewer,900);assert.equal(e.label.translucencyByDistance.nearValue,1);
 const done=e.label.translucencyByDistance;f.update([e],viewer,1000);assert.equal(e.label.translucencyByDistance,done);
 assert.equal(e.label.fillColor,'selected');assert.equal(e.label.show,undefined);
 f.update([e],viewer,1100,false);f.update([e],viewer,1200,true);assert.equal(e.label.translucencyByDistance.nearValue,0);
 viewer.camera.positionWC.x=2000;f.update([e],viewer,1300);viewer.camera.positionWC.x=500;
 f.update([e],viewer,1400);f.update([e],viewer,1850);assert.equal(e.label.translucencyByDistance.nearValue,.5);
});
test('Cesium properties, hidden labels and newly rebuilt entities are respected',()=>{
 const f=new InfrastructureLabelFade(C),e={show:true,position:{getValue:()=>({x:0})},label:{show:{getValue:()=>false}}};
 f.update([e],viewer,0);f.update([e],viewer,1000);assert.equal(e.label.translucencyByDistance.nearValue,0);
 e.label.show={getValue:()=>true};f.update([e],viewer,2000);f.update([e],viewer,2900);assert.equal(e.label.translucencyByDistance.nearValue,1);
 const next={...e,label:{}};f.update([next],viewer,3000);assert.equal(next.label.translucencyByDistance.nearValue,0);
});

test('a refreshed label retains full opacity but fades again after being hidden',()=>{
 const f=new InfrastructureLabelFade(C),e={position:{x:0},aerodtPreserveFade:true,label:{distanceDisplayCondition:{near:0,far:1000}}};
 f.update([e],viewer,1000);
 assert.equal(e.label.translucencyByDistance.nearValue,1);
 f.update([e],viewer,1100,false);
 f.update([e],viewer,1200,true);
 assert.equal(e.label.translucencyByDistance.nearValue,0);
});

test('arrival restart overrides a refreshed label preservation hint',()=>{
 const f=new InfrastructureLabelFade(C),e={position:{x:0},aerodtPreserveFade:true,label:{distanceDisplayCondition:{near:0,far:1000}}};
 f.restart();f.update([e],viewer,2000);
 assert.equal(e.label.translucencyByDistance.nearValue,0);
});

test('port marker points reveal with their text rather than popping in ahead of it',()=>{
 const f=new InfrastructureLabelFade(C),e={position:{x:0},point:{},label:{}};
 f.update([e],viewer,0,true,0,2200,true);
 assert.equal(e.point.translucencyByDistance.nearValue,0);
 f.update([e],viewer,1100,true,0,2200,true);
 assert.equal(e.point.translucencyByDistance.nearValue,.5);
 assert.equal(e.label.translucencyByDistance.nearValue,.5);
});

test('zoom fades towards both distance boundaries without changing display limits',()=>{
 const f=new InfrastructureLabelFade(C),range={near:100,far:1100};
 const e={position:{x:0},label:{distanceDisplayCondition:range}};
 const v={scene:{mode:3},camera:{positionWC:{x:500}}};
 f.update([e],v,0);f.update([e],v,900);assert.equal(e.label.translucencyByDistance.nearValue,1);
 v.camera.positionWC.x=1025;f.update([e],v,1000);assert.equal(e.label.translucencyByDistance.nearValue,.5);
 v.camera.positionWC.x=1100;f.update([e],v,1100);assert.equal(e.label.translucencyByDistance.nearValue,0);
 v.camera.positionWC.x=175;f.update([e],v,1200);assert.equal(e.label.translucencyByDistance.nearValue,.5);
 assert.equal(e.label.distanceDisplayCondition,range);
});

test('planned UAM scale threshold fades before its hard show cutoff',()=>{
 const f=new InfrastructureLabelFade(C),e={label:{scale:.35}};
 f.update([e],viewer,0,true,.2);f.update([e],viewer,900,true,.2);
 assert.ok(e.label.translucencyByDistance.nearValue>.999);
 e.label.scale=.275;f.update([e],viewer,1000,true,.2);assert.ok(Math.abs(e.label.translucencyByDistance.nearValue-.5)<1e-9);
 e.label.scale=.2;f.update([e],viewer,1100,true,.2);assert.equal(e.label.translucencyByDistance.nearValue,0);
});

// ---- the arrival hand-over ---------------------------------------------
// What the opening flight held back becomes visible all at once. If a frame is
// drawn between that and the first fade update, the network is on screen at
// full strength for a frame, gone the next, and only then fades in - which is
// what it looked like: a flash, a blink, then a slow appearance.

test('a fade started on the arrival keeps the arrival length all the way up', () => {
  // The window is only about which length a fade is given when it starts, so a
  // label that began on the slow curve is not jerked onto the fast one.
  assert.ok(ARRIVAL_FADE_MS > LABEL_FADE_MS, 'the arrival is the slower of the two');
  assert.equal(labelFadeAlpha(0, ARRIVAL_FADE_MS), 0);
  assert.equal(labelFadeAlpha(ARRIVAL_FADE_MS, ARRIVAL_FADE_MS), 1);
  assert.equal(labelFadeAlpha(ARRIVAL_FADE_MS * 2, ARRIVAL_FADE_MS), 1, 'clamped');
  // Half way along its own length, whatever that length is.
  assert.equal(labelFadeAlpha(ARRIVAL_FADE_MS / 2, ARRIVAL_FADE_MS), labelFadeAlpha(LABEL_FADE_MS / 2));
  // At the moment the ordinary fade would be finished, the arrival is not.
  assert.ok(labelFadeAlpha(LABEL_FADE_MS, ARRIVAL_FADE_MS) < 1);
  assert.equal(labelFadeAlpha(100, 0), 1, 'a zero length cannot divide by zero');
});

test('the length a fade is given is fixed when it starts, not read again later', () => {
  const fade = new InfrastructureLabelFade(C);
  const entity = {position: {x: 0}, label: {distanceDisplayCondition: {near: 0, far: 1000}}};
  // Starts during the arrival window, so it is given the slow length.
  fade.update([entity], viewer, 0, true, 0, ARRIVAL_FADE_MS);
  assert.equal(entity.label.translucencyByDistance.nearValue, 0, 'nothing is drawn at full strength on the first pass');
  // Later frames pass the ordinary length, because the window has closed. The
  // fade already running must not be jerked onto it.
  fade.update([entity], viewer, LABEL_FADE_MS, true, 0, LABEL_FADE_MS);
  assert.ok(entity.label.translucencyByDistance.nearValue < 1, 'still on the slow curve');
  assert.equal(entity.label.translucencyByDistance.nearValue, labelFadeAlpha(LABEL_FADE_MS, ARRIVAL_FADE_MS));
  fade.update([entity], viewer, ARRIVAL_FADE_MS, true, 0, LABEL_FADE_MS);
  assert.equal(entity.label.translucencyByDistance.nearValue, 1);
});

test('the route geometry fade takes its length the same way', () => {
  const fade = new RouteGeometryFade(C);
  const key = {};
  const range = {near: 0, far: 260000};
  assert.equal(fade.alpha(key, null, range, viewer, 0, true, ARRIVAL_FADE_MS), 0);
  assert.equal(fade.alpha(key, null, range, viewer, LABEL_FADE_MS, true, LABEL_FADE_MS),
    labelFadeAlpha(LABEL_FADE_MS, ARRIVAL_FADE_MS));
  assert.equal(fade.alpha(key, null, range, viewer, ARRIVAL_FADE_MS, true, LABEL_FADE_MS), 1);
});

test('the arrival opens the slow window and keeps asking to be drawn', () => {
  // The hand-over order is checked where it happens, in entry_performance. What
  // is left here is that the window and the per-frame painter are one piece of
  // code - a frame during the arrival cannot use a different length from the
  // pass that put everything at zero - and that a still camera is asked to keep
  // drawing, since a request-render viewer would otherwise stop the fade half
  // way up and leave the network permanently half visible.
  const globe = readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(globe, /startArrivalFade\(now=performance\.now\(\)\) \{\r?\n\s*this\.arrivalFadeUntil=now\+ARRIVAL_FADE_MS;\r?\n\s*this\.lastAnnotation=-Infinity;\r?\n\s*this\.paintInfrastructureFade\(now\);/);
  assert.match(globe, /if\(now<\(this\.arrivalFadeUntil \?\? 0\)\)v\.scene\.requestRender/);
  assert.match(globe, /fadeLength\(now\) \{return now<\(this\.arrivalFadeUntil \?\? 0\)\?ARRIVAL_FADE_MS:LABEL_FADE_MS;\}/);
});

// ---- kept inputs and the camera's travel ------------------------------------
// Cesium raises an entity's `definitionChanged` for every change to what the
// pass reads: a new graphics object or property, a property's own setValue,
// show. The entities here do the same. The pass is compared with the algorithm
// as it was before it kept anything (copied below), along random camera paths.
class Announcing {constructor() {this.listeners = [];} addEventListener(f) {this.listeners.push(f); return () => {};} raiseEvent() {for (const f of this.listeners) f();}}
const constant = value => ({isConstant: true, getValue: () => value && typeof value === 'object' ? {...value} : value});
const C3 = {...C, SceneMode: {SCENE2D: 2, SCENE3D: 3}, Cartesian3: {distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)}};
const camera3 = (x, y, z) => ({clock: {currentTime: 0}, scene: {mode: 3, globe: {getHeight: () => 0, tilesLoaded: true}},
  camera: {positionWC: {x, y, z}, positionCartographic: {longitude: x, latitude: y, height: z}}});
function seeded(seed) {let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);}
function announcedNetwork(seed, count = 160) {
  const r = seeded(seed), entities = [];
  for (let i = 0; i < count; i++) {
    const far = [25000, 18000, 8000, 260000][i % 4], near = i % 4 === 3 ? 8000 : i % 7 === 0 ? 350 : 0;
    const e = {definitionChanged: new Announcing(), show: true, isShowing: true, aerodtReach: i % 4 < 2,
      position: constant({x: (r() - .5) * 120000, y: (r() - .5) * 120000, z: 300}),
      label: {distanceDisplayCondition: constant({near, far}), show: constant(true)}};
    if (i % 5 === 0) e.point = {distanceDisplayCondition: constant({near, far})};
    entities.push(e);
  }
  return entities;
}
// What changes between passes, announced as Cesium announces it.
function change(entity, r) {
  const k = Math.floor(r() * 4);
  if (k === 0) {entity.show = !entity.show; entity.isShowing = entity.show;}
  else if (k === 1) entity.label.show = constant(r() < .5);
  else if (k === 2) entity.label.distanceDisplayCondition = constant({near: r() < .3 ? 500 : 0, far: 2000 + r() * 40000});
  else entity.position = constant({x: (r() - .5) * 120000, y: (r() - .5) * 120000, z: 300});
  entity.definitionChanged.raiseEvent();
}
// The pass before 2026-11-23, verbatim apart from its name.
const valueOf = (property, time) => property?.getValue ? property.getValue(time) : property;
class FullReadingFade {
  constructor(C) {this.C=C;this.states=new WeakMap();this.started=0;this.ignorePreserved=false;this.ground=new GroundHeight(C);}
  restart() {this.states=new WeakMap();this.ignorePreserved=true;}
  update(entities,viewer,now,enabled=true,scaleFloor=0,fadeMs=LABEL_FADE_MS,includePoints=false) {
    const C=this.C,time=viewer.clock?.currentTime,scene=viewer.scene;
    const height=this.ground.read(viewer);
    for(const entity of entities){
      for(let index=0;index<(includePoints?2:1);index++){
        const label=index===0?entity.label:entity.point;
        if(!label)continue;
        const position=valueOf(entity.position,time),range=valueOf(label.distanceDisplayCondition,time);
        let shown=enabled && entity.show!==false && entity.isShowing!==false && valueOf(label.show,time)!==false;
        let distanceAlpha=1;
        if(shown && position && range){
          const distance=scene.mode===C.SceneMode?.SCENE2D
            ? viewer.camera.positionCartographic.height
            : C.Cartesian3.distance(viewer.camera.positionWC,position);
          const far=entity.aerodtReach?reachFor(range.far,height):range.far;
          shown=distance>=range.near && distance<=far;
          distanceAlpha=labelDistanceAlpha(distance,range.near,far);
        }
        let state=this.states.get(label);
        if(!state){state=shown&&entity.aerodtPreserveFade&&!entity.aerodtInfrastructureFadeConsumed&&!this.ignorePreserved?
          {shown:true,start:now-fadeMs,duration:fadeMs,alpha:null}:{shown:false,alpha:null};this.states.set(label,state);}
        if(shown && !state.shown){state.start=now;state.duration=fadeMs;this.started++;}
        state.shown=shown;
        const scale=valueOf(label.scale,time)??1;
        const scaleAlpha=scaleFloor>0?labelFadeAlpha((scale-scaleFloor)/.15*LABEL_FADE_MS):1;
        const alpha=shown ? labelFadeAlpha(now-state.start,state.duration)*distanceAlpha*scaleAlpha : 0;
        if(alpha!==state.alpha){
          label.translucencyByDistance=new C.NearFarScalar(0,alpha,1e12,alpha);
          state.alpha=alpha;
        }
      }
      entity.aerodtInfrastructureFadeConsumed=true;
    }
    this.ignorePreserved=false;
  }
}
const strengths = entities => entities.flatMap(e => [e.label, e.point].filter(Boolean).map(g => g.translucencyByDistance));

test('a pass on kept inputs fades every label exactly as a full reading does, along random camera paths', () => {
  for (const seed of [1, 2, 3, 4]) {
    const kept = announcedNetwork(seed), full = announcedNetwork(seed);
    const fade = new InfrastructureLabelFade(C3), reference = new FullReadingFade(C3), r = seeded(seed * 31);
    let x = 0, y = 0, z = 600, now = 0, enabled = true, flat = false, writes = 0, previous = {kept: [], full: []};
    for (let pass = 0; pass < 500; pass++) {
      const jump = r();
      if (jump < .04) {x = (r() - .5) * 120000; y = (r() - .5) * 120000;} else if (jump < .08) z = 50 + r() * 30000;
      else {x += (r() - .5) * 600; y += (r() - .5) * 600; z = Math.max(50, z * (1 + (r() - .5) * .06));}
      now += r() < .03 ? -r() * 400 : 16 + r() * 40;
      if (r() < .02) enabled = !enabled;
      if (r() < .01) flat = !flat;
      const changes = r() < .3 ? Math.floor(r() * 4) : 0;
      const picks = Array.from({length: changes}, () => [Math.floor(r() * kept.length), r() * 1e9 >>> 0]);
      const restart = r() < .01;
      for (const [entities, f] of [[kept, fade], [full, reference]]) {
        for (const [i, s] of picks) change(entities[i], seeded(s));
        if (restart) f.restart();
        const viewer = camera3(x, y, z); if (flat) viewer.scene.mode = 2;
        f.update(entities.slice(0, 120), viewer, now, enabled, 0, 900);
        f.update(entities.slice(120), viewer, now, enabled, 0, 2200, true);
      }
      const a = strengths(kept), b = strengths(full);
      a.forEach((value, i) => assert.equal(value?.nearValue, b[i]?.nearValue, `seed ${seed} pass ${pass} label ${i}`));
      // and written on the same passes: a write is a new object
      const wrote = (now, before) => now.map((value, i) => value !== before[i]);
      assert.deepEqual(wrote(a, previous.kept), wrote(b, previous.full), `seed ${seed} pass ${pass}: the same labels written`);
      writes += wrote(a, previous.kept).filter(Boolean).length;
      previous = {kept: a, full: b};
      assert.equal(fade.started, reference.started);
    }
    assert.ok(writes > 1000, `${writes} writes`);
  }
});

test('a label out of its range is not read again until the camera has travelled to the edge of that range', () => {
  let reads = 0;
  const far = {definitionChanged: new Announcing(), show: true, isShowing: true,
    position: {isConstant: true, getValue: () => {reads++; return {x: 30000, y: 0, z: 0};}},
    label: {distanceDisplayCondition: constant({near: 0, far: 8000}), show: constant(true)}};
  const fade = new InfrastructureLabelFade(C3);
  fade.update([far], camera3(0, 0, 500), 0);
  assert.equal(reads, 1, 'read once, and kept');
  for (let step = 1; step <= 200; step++) fade.update([far], camera3(step * 100, 0, 500), step * 33);
  assert.equal(reads, 1, '20 km of the 22 km between it and its range: nothing to read');
  assert.equal(far.label.translucencyByDistance.nearValue, 0);
  for (let step = 201; step <= 260; step++) fade.update([far], camera3(step * 100, 0, 500), step * 33);
  assert.equal(far.label.translucencyByDistance.nearValue, 1, 'it came into range and faded in');
  far.position = {isConstant: true, getValue: () => {reads++; return {x: 0, y: 0, z: 0};}};
  far.definitionChanged.raiseEvent();
  const before = reads; fade.update([far], camera3(26000, 0, 500), 9000);
  assert.equal(reads, before + 1, 'a change is read at once');
});

test('a plain object without change events is read in full on every pass', () => {
  let reads = 0;
  const e = {position: {isConstant: true, getValue: () => {reads++; return {x: 30000, y: 0, z: 0};}}, label: {distanceDisplayCondition: {near: 0, far: 8000}}};
  const fade = new InfrastructureLabelFade(C3);
  for (let pass = 0; pass < 5; pass++) fade.update([e], camera3(pass, 0, 500), pass * 33);
  assert.equal(reads, 5);
});

test('a pass spread over slices fades each label as the whole pass at that moment would', () => {
  const sliced = announcedNetwork(9), whole = announcedNetwork(9);
  const fade = new InfrastructureLabelFade(C3), reference = new FullReadingFade(C3);
  for (let pass = 0; pass < 60; pass++) {
    const viewer = camera3(pass * 700 - 20000, 0, 800);
    for (const index of [0, 1, 2]) {
      fade.update(sliced, viewer, pass * 100 + index, true, 0, 900, true, {index, count: 3});
      reference.update(whole.filter((_, i) => i % 3 === index), viewer, pass * 100 + index, true, 0, 900, true);
    }
    const b = strengths(whole);
    strengths(sliced).forEach((value, i) => assert.equal(value?.nearValue, b[i]?.nearValue));
  }
  assert.equal(fade.started, reference.started);
});

test('after a restart a spread pass fades refreshed labels in until every slice has been taken', () => {
  const fade = new InfrastructureLabelFade(C3);
  const labels = Array.from({length: 6}, (_, i) => ({position: {x: i, y: 0, z: 0}, aerodtPreserveFade: true,
    label: {distanceDisplayCondition: {near: 0, far: 1000}}}));
  fade.restart();
  // The cycle need not start at slice 0, and the frame's other layers are given the same slice.
  for (const index of [1, 2, 0]) {
    fade.update(labels, camera3(0, 0, 100), 1000, true, 0, 900, false, {index, count: 3});
    fade.update([], camera3(0, 0, 100), 1000, true, 0, 900, false, {index, count: 3});
  }
  assert.deepEqual(labels.map(e => e.label.translucencyByDistance.nearValue), [0, 0, 0, 0, 0, 0], 'every one fades in from nothing');
  const later = {position: {x: 0, y: 0, z: 0}, aerodtPreserveFade: true, label: {distanceDisplayCondition: {near: 0, far: 1000}}};
  fade.update([later], camera3(0, 0, 100), 1100, true, 0, 900, false, {index: 0, count: 3});
  assert.equal(later.label.translucencyByDistance.nearValue, 1, 'after the cycle a refreshed label keeps its strength again');
});

test('at the same screen position a port outranks a waypoint, and an inspected route takes priority without hiding any point',()=>{
  const scene={mode:3,canvas:{clientWidth:800,clientHeight:450},cartesianToCanvasCoordinates:p=>({x:p.x,y:p.y})};
  const v={...viewer,scene}, f=new InfrastructureLabelFade(C);
  const mark=(id,x)=>({id,position:{x,y:200},label:{text:id,distanceDisplayCondition:{near:0,far:40000}},point:{}});
  const port=mark('vertiport:vp1:marker',410), node=mark('junction',413), link=mark('path',413);
  node.aerodtRoute={kind:'node',id:'junction'};link.aerodtRoute={kind:'link',id:'path'};delete link.point;
  const route={markers:new Map()}, alpha=e=>e.label.translucencyByDistance.nearValue;
  const paint=t=>{
    f.beginLayout(v,route,{},true);
    f.update([node,link],v,t);
    f.update([port],v,t,true,0,900,true);
    f.finishLayout();
  };
  paint(0);paint(1000);
  assert.deepEqual([alpha(port),alpha(node),alpha(link)],[1,0,0]);
  assert.equal(port.point.translucencyByDistance.nearValue,1);
  route.hovered=link.aerodtRoute;paint(1200);
  assert.deepEqual([alpha(port),alpha(node),alpha(link)],[0,0,1]);
  route.hovered=null;node.position.x=140;port.position.x=650;paint(1350);
  assert.deepEqual([alpha(port),alpha(node),alpha(link)],[1,1,1]);
  assert.equal(port.label.show,undefined);
  assert.equal(node.label.text,'junction');
  node.label.show=false;paint(1500);
  assert.equal(alpha(node),0);
});

test('a marker reads across city zoom, and its name stays clear of the outgoing links',()=>{
  const near=8000, far=260000;
  const scene={mode:3,canvas:{clientWidth:900,clientHeight:530},cartesianToCanvasCoordinates:p=>({x:p.x,y:p.y})};
  const v={camera:{positionWC:{x:12400}},scene};
  const f=new InfrastructureLabelFade({...C,Cartesian2:class {constructor(x,y){Object.assign(this,{x,y});}}});
  const port={id:'vertiport:vp1:marker',position:{x:400,y:220},point:{distanceDisplayCondition:{near,far}},
    label:{text:'서울',pixelOffset:{x:0,y:-10},distanceDisplayCondition:{near,far}}};
  const route={network:{links:[{from:'pad',to:'a'}]},markers:new Map([['pad',{position:port.position}],['a',{position:{x:400,y:110}}]])};
  const paint=t=>{f.beginLayout(v,route,{});f.update([port],v,t,true,0,900,true);f.finishLayout();};
  paint(0);paint(950);
  assert.equal(port.point.translucencyByDistance.nearValue,1);
  assert.equal(port.label.translucencyByDistance.nearValue,1);
  assert.ok(port.label.pixelOffset.x !== 0 || port.label.pixelOffset.y>0);
  assert.deepEqual(port.position,{x:400,y:220});
  v.camera.positionWC.x=8400;paint(960);
  assert.equal(port.label.translucencyByDistance.nearValue,0,'at the near boundary the deck takes over');
});

test('a pad caption clears a folded profile that blocks both adjacent rows',()=>{
  const scene={mode:3,canvas:{clientWidth:900,clientHeight:540},cartesianToCanvasCoordinates:p=>p};
  const v={camera:{positionWC:{x:450}},scene};
  const f=new InfrastructureLabelFade({...C,Cartesian2:class {constructor(x,y){Object.assign(this,{x,y});}}});
  const pad={aerodtRoute:{kind:'node',id:'a'},position:{x:450,y:260},label:{text:'F1  이륙',pixelOffset:{x:0,y:-14}}};
  const world=[{x:450,y:260},{x:340,y:260},{x:560,y:260},{x:560,y:286},{x:340,y:286},{x:340,y:233},{x:560,y:233}];
  const route={network:{links:[{from:'a',to:'b',id:'L'}]},placed:new Map([['a',{node:{kind:'fato'}}]]),
    markers:new Map(),lines:new Map([['L',{world}]])};
  for(const t of [0,950]){f.beginLayout(v,route,{});f.update([pad],v,t);f.finishLayout();}
  assert.equal(pad.label.translucencyByDistance.nearValue,1);
  assert.ok(Math.abs(pad.label.pixelOffset.y-11)>38);
});
