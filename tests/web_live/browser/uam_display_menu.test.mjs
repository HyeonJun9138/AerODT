import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {UamDisplayMenu,readMapDisplay} from '../../../solutions/aam/integrated_operations/ui/planning/uam_display_menu.js';
import {MAP_MARKS,markRows} from '../../../platform/web/map_marks.js';
import {VIEW_KEY,VIEW_START,ViewSettings,viewSettingsOf} from '../../../platform/web/view_settings.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {FlightLayer} from '../../../visualization/web/flight_layer.js';
import {RouteLayer} from '../../../visualization/web/route_layer.js';
import {VertiportLayer} from '../../../visualization/web/vertiport_layer.js';
import {EntityScene} from '../../../visualization/web/entity_scene.js';
import {VertiportWorld} from '../../../visualization/web/vertiport_world.js';

// The vertiports of a map over the layers a test looks at.
const portsOf=(layer,routes)=>Object.assign(Object.create(VertiportWorld.prototype),{layer,routes,marks:true,scene:{}});

test('operational status has its own persistent switch, including old saved settings',()=>{
  const stored=new Map([['aerodt.uam-display.v1',JSON.stringify({labels:false})]]),changes=[];
  const storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v)};
  const document={...fakeDocument,addEventListener(){},removeEventListener(){}};
  const menu=new UamDisplayMenu({button:new FakeElement('button'),mount:new FakeElement('div'),document,storage,onChange:s=>changes.push(s)});
  assert.ok(menu.rows.has('status'));assert.equal(menu.state.status,true);assert.equal(menu.state.labels,false);
  menu.rows.get('status').click();assert.equal(changes.at(-1).status,false);assert.equal(menu.state.labels,false);
  menu.master.click();menu.master.click();assert.equal(menu.state.status,false);
  assert.equal(JSON.parse(stored.get(VIEW_KEY)).marks.status,false);menu.destroy();
  assert.equal(new ViewSettings({storage}).value.marks.status,false,'the next visit finds it');
});

test('what the map marks and what a flight room marks are one list and one set of switches',()=>{
  const stored=new Map(),storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v)},changes=[];
  const document={...fakeDocument,addEventListener(){},removeEventListener(){}};
  const menu=new UamDisplayMenu({button:new FakeElement('button'),mount:new FakeElement('div'),document,storage,onChange:s=>changes.push(s)});
  const keys=['portLabels','lights','labels','paths'],view=viewSettingsOf(document,storage),room=markRows({document,view,keys});
  assert.deepEqual(room.rows.map(row=>row.getAttribute('aria-label')),keys.map(key=>menu.rows.get(key).getAttribute('aria-label')),'the same words');
  room.rows[0].click();
  assert.equal(menu.rows.get('portLabels').getAttribute('aria-checked'),'false','switched off in a room, off on the map');
  assert.equal(changes.at(-1).portLabels,false,'and the map draws it so');
  menu.rows.get('lights').click();
  assert.equal(room.rows[1].getAttribute('aria-checked'),'false');
  const kept=changes.length;menu.destroy();room.rows[0].click();
  assert.equal(changes.length,kept,'a menu that is gone no longer follows');room.release();
  assert.deepEqual(MAP_MARKS.map(([key])=>key).filter(key=>!Object.hasOwn(VIEW_START.marks,key)),[],'each mark is one the record keeps');
});

test('UAM menu reaches streamed fleet aircraft as well as single-flight replay',()=>{
  const calls=[];const noop=()=>{};
  const globe={entityScene:{setLayerVisible:(...x)=>calls.push(['visible',...x]),setDisplayOptions:(...x)=>calls.push(['options',...x])},
    vertiports:portsOf({setVisible:noop,setLabelsVisible:noop,setLightsEnabled:noop},{setVisible:noop,setLabelsVisible:noop}),
    flightLayer:{setDisplayOptions:s=>calls.push(['replay',s])},viewer:{scene:{requestRender:noop}}};
  LiveGlobe.prototype.setUamDisplay.call(globe,{labels:false,status:true});
  assert.ok(calls.some(x=>x[0]==='options'&&x[1]==='uam'&&x[2].labels===false&&x[2].status===true));
  assert.ok(calls.some(x=>x[0]==='replay'&&x[1].status===true));
  LiveGlobe.prototype.setUamDisplay.call(globe,{all:false});
  assert.deepEqual(calls.filter(x=>x[0]==='visible').at(-1),['visible','uam',false]);
});

test('chip opens without hiding, individual choices survive master off/on and storage failure',()=>{
  const events={},changes=[];let saved;
  const document={...fakeDocument,addEventListener:(k,f)=>events[k]=f,removeEventListener:k=>delete events[k]};
  const button=new FakeElement('button');button.focus=()=>button.focused=true;
  const menu=new UamDisplayMenu({button,mount:new FakeElement('div'),document,
    storage:{getItem:()=>null,setItem:(k,v)=>{saved=v;}},onChange:s=>changes.push(s)});
  button.click();assert.equal(menu.isOpen,true);assert.equal(changes.length,0);
  menu.rows.get('routes').click();assert.equal(changes.at(-1).routes,false);
  menu.master.click();assert.equal(menu.state.all,false);assert.equal(menu.rows.get('routes').disabled,true);
  menu.master.click();assert.equal(menu.state.all,true);assert.equal(menu.state.routes,false);
  assert.equal(JSON.parse(saved).marks.routes,false);
  events.keydown({key:'Escape',stopPropagation(){}});assert.equal(menu.isOpen,false);assert.equal(button.focused,true);
  assert.equal(new ViewSettings({storage:{getItem(){throw Error();}}}).value.marks.all,true);
  menu.destroy();assert.equal(Object.keys(events).length,0);
});

test('aircraft and satellite menus retain separate choices and counts without toggling on open',()=>{
  const stored=new Map(),changes=[],menus=[];
  const document={...fakeDocument,addEventListener(){},removeEventListener(){}};
  const storage={getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)};
  for(const id of ['aircraft','satellite'])menus.push(new UamDisplayMenu({id,title:id,document,storage,
    button:new FakeElement('button'),mount:new FakeElement('div'),defaults:{all:true,labels:true,models:true},
    items:[['labels','이름표'],['models','3D 모델']],onChange:s=>changes.push(s),
    onOpen:current=>menus.forEach(m=>{if(m!==current)m.open(false);})}));
  menus[0].button.click();assert.equal(changes.length,0);assert.equal(menus[0].state.all,true);
  menus[0].setCount('수신 항공기 12대');assert.equal(menus[0].count.textContent,'수신 항공기 12대');
  menus[0].rows.get('labels').click();menus[0].master.click();menus[0].master.click();
  assert.equal(menus[0].state.labels,false);assert.equal(menus[1].state.labels,true);
  menus[1].button.click();assert.equal(menus[0].isOpen,false);assert.equal(menus[1].isOpen,true);
  assert.equal(readMapDisplay(storage,{all:true,labels:true,models:true},'aerodt.aircraft-display.v1').labels,false);
  assert.equal(readMapDisplay(storage,{all:true,labels:true,models:true},'aerodt.satellite-display.v1').labels,true);
  menus[0].set('__proto__',false);assert.equal(Object.hasOwn(menus[0].state,'__proto__'),false);
});

test('entity display switches preserve point fallback and survive master toggles',()=>{
  const scene=Object.create(EntityScene.prototype),item={entity:{kind:'aircraft'},lod:'model',point:{},model:{},pixels:8};
  const layer={visible:true,points:{},labels:{},models:{}};
  Object.assign(scene,{layers:{aircraft:layer},items:new Map([['a',item]]),frameItems:[item],
    C:{Color:{WHITE:{}}},billboardFor:()=>null,releaseModel:i=>{i.model=null;},releaseBillboard(){}});
  scene.setDisplayOptions('aircraft',{labels:false,models:false});
  assert.equal(layer.labels.show,false);assert.equal(layer.models.show,false);
  assert.equal(item.model,null,'explicit 3D disable releases GPU resources and preserves the marker');
  assert.equal(item.point.show,true);assert.equal(item.lod,'billboard');
  scene.setLayerVisible('aircraft',false);scene.setLayerVisible('aircraft',true);
  assert.equal(layer.labels.show,false);assert.equal(layer.models.show,false);
  scene.setDisplayOptions('aircraft',{labels:true,models:true});
  assert.equal(layer.labels.show,true);assert.equal(layer.models.show,true);assert.equal(scene.needsLod,true);
});

test('master and category gates remain independent, with no route rebuild',()=>{
  const calls={};const target={setVisible:v=>calls.ports=v,setLabelsVisible:v=>calls.portLabels=v,setLightsEnabled:v=>calls.lights=v};
  const globe={vertiports:portsOf(target,{setVisible:v=>calls.routes=v,setLabelsVisible:v=>calls.routeLabels=v}),
    flightLayer:{setDisplayOptions:v=>calls.flight=v},viewer:{scene:{requestRender(){}}}};
  LiveGlobe.prototype.setUamDisplay.call(globe,{routes:false,labels:false,passengers:false});
  assert.equal(calls.ports,true);assert.equal(calls.routes,false);assert.equal(calls.flight.aircraft,true);
  LiveGlobe.prototype.setUamDisplay.call(globe,{all:false});assert.equal(calls.ports,false);
  LiveGlobe.prototype.setUamDisplay.call(globe,{all:true});assert.equal(calls.routes,false);assert.equal(calls.portLabels,true);
});

test('labels stay hidden after async route/port creation and master cycling',()=>{
  const route=new RouteLayer({},{entities:{add:x=>x},scene:{}});
  route.setLabelsVisible(false);const a=route.add({label:{},point:{}});assert.equal(a.label.show,false);assert.equal(a.show,true);
  route.setVisible(false);route.setVisible(true);assert.equal(a.label.show,false);
  const port=Object.create(VertiportLayer.prototype);Object.assign(port,{owned:new Map(),annotations:new Map(),entities:{add:x=>x},visible:true});
  port.setLabelsVisible(false);port.add('VP',[{label:{},point:{}},{polygon:{}},{point:{}}]);assert.equal(port.owned.get('VP')[0].label.show,false);
  assert.deepEqual(port.annotations.get('VP'),[port.owned.get('VP')[0],port.owned.get('VP')[2]]);
});

test('planned aircraft, path and passengers toggle independently and restore',()=>{
  let passengers;const marker={},label={},path={polyline:{}};
  const layer=Object.create(FlightLayer.prototype);Object.assign(layer,{owned:[marker,path],model:{},vehicle:{marker},flightName:{label},sample:{time_s:7},passengers:{update:(t,v)=>passengers=v}});
  layer.setDisplayOptions({all:true,aircraft:false,paths:true,passengers:true,labels:false});
  assert.equal(marker.show,false);assert.equal(path.show,true);assert.equal(layer.model.show,false);assert.equal(passengers,true);
  layer.setDisplayOptions({all:false});assert.equal(path.show,false);assert.equal(passengers,false);
  layer.setDisplayOptions({all:true});assert.equal(marker.show,false);assert.equal(path.show,true);assert.equal(label.show,false);
});

test('UAM, vertiport and route labels are independent and legacy choices migrate',()=>{
 const before=marks=>new ViewSettings({storage:{getItem:key=>key==='aerodt.uam-display.v1'?JSON.stringify(marks):null,setItem(){}}}).value.marks;
 const old=before({labels:false});
 assert.equal(old.labels,false);assert.equal(old.portLabels,false);assert.equal(old.routeLabels,false);
 const calls={};
 const globe={vertiports:portsOf({setVisible(){},setLightsEnabled(){},setLabelsVisible:v=>calls.port=v},
 {setVisible(){},setLabelsVisible:v=>calls.route=v}),
 flightLayer:{setDisplayOptions:v=>calls.flight=v.labels},
 entityScene:{setDisplayOptions:(_k,v)=>calls.uam=v.labels,setLayerVisible(){}},
 viewer:{scene:{requestRender(){}}}};
 LiveGlobe.prototype.setUamDisplay.call(globe,{labels:false,portLabels:true,routeLabels:false});
 assert.deepEqual(calls,{port:true,route:false,flight:false,uam:false});
 LiveGlobe.prototype.setUamDisplay.call(globe,{labels:true});
 assert.deepEqual(calls,{port:true,route:false,flight:true,uam:true});
 LiveGlobe.prototype.setUamDisplay.call(globe,{all:false});
 LiveGlobe.prototype.setUamDisplay.call(globe,{all:true});
 assert.deepEqual(calls,{port:true,route:false,flight:true,uam:true});
 const saved=before({labels:true,portLabels:false,routeLabels:true});
 assert.equal(saved.portLabels,false);assert.equal(saved.routeLabels,true);
});
