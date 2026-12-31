// One record of what a person chose, for the operations map and the flight rooms (platform/web/view_settings.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BUILDING_OPACITY,LOOK_KEY,VIEW_KEY,VIEW_START,ViewSettings,formerChoices,viewSettingsOf} from '../../../platform/web/view_settings.js';

const storage=(entries={})=>{const map=new Map(Object.entries(entries).map(([key,value])=>[key,typeof value==='string'?value:JSON.stringify(value)]));
  return {map,getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};};
const kept=box=>JSON.parse(box.map.get(VIEW_KEY)??'null');
const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

test('whoever asks with one storage has one record, and hears at once what another page chose',()=>{
  const box=storage(),map=viewSettingsOf({},box),room=viewSettingsOf({},box);
  assert.equal(map,room);
  const heard=[],stop=room.watch((value,changed)=>heard.push([changed,value.buildings.shown]));
  map.set({buildings:{shown:false},wind:{speed:6}});
  assert.deepEqual(heard,[[['buildings','wind'],false]],'told once, inside the call');
  map.set({buildings:{shown:false}});
  assert.equal(heard.length,1,'the same choice again is no change');
  stop();map.set({buildings:{shown:true}});
  assert.equal(heard.length,1);
  assert.notEqual(viewSettingsOf({},storage()),map);
});

test('nobody chose: every page starts the same, and nothing is written',()=>{
  const box=storage(),view=new ViewSettings({storage:box});
  assert.deepEqual(view.value,{look:{},...VIEW_START});
  assert.equal(view.value.wind.speed,null,'the wind is then the one of what flies');
  assert.equal(view.value.names.percent,null,'the size of names is then the display\'s');
  assert.equal(box.map.size,0);
});

test('only what is a choice of a field that exists is kept, and it survives the page',()=>{
  const box=storage(),view=new ViewSettings({storage:box});
  view.set({buildings:{opacity:.1,shown:'no'},wind:{speed:40,from:90,kind:'storm'},marks:{wings:false},hats:{shown:true}});
  assert.deepEqual(kept(box),{wind:{from:90}},'under 35 % the photographed city is not drawn, so a fainter one is no choice');
  view.set({buildings:{opacity:.5},names:{percent:120}});
  assert.deepEqual(new ViewSettings({storage:box}).value.buildings,{shown:true,opacity:.5});
  view.set({names:{percent:null}});
  assert.equal(view.value.names.percent,null,'given back to whoever draws it');
  assert.equal(Object.hasOwn(kept(box).names??{},'percent'),false);
});

test('what the pages kept before there was one record is read once, and the look keeps its old name',()=>{
  const former={'aerodt.map-display.v1':{sources:{buildings:{enabled:false,opacity:.2}},toggles:{'place-names':false}},
    'aerodt.uam-display.v1':{ports:false,labels:false},'aerodt.airspace':'1','aerodt.label-scale':'137',
    'aerodt.single.plan.v1':{wind_mps:4,wind_from:200},[LOOK_KEY]:{style:'classic',time:'night',station:'107',schema_version:2}};
  const box=storage(former),view=new ViewSettings({storage:box});
  assert.deepEqual(view.value.buildings,{shown:false,opacity:BUILDING_OPACITY.min});
  assert.deepEqual([view.value.marks.places,view.value.marks.airspace,view.value.marks.ports,view.value.marks.routes],[false,true,false,true]);
  assert.deepEqual([view.value.marks.labels,view.value.marks.portLabels,view.value.marks.routeLabels],[false,false,false],'one switch for all names, before there were three');
  assert.equal(view.value.names.percent,140);
  assert.deepEqual([view.value.wind.speed,view.value.wind.from],[4,200]);
  assert.deepEqual(view.value.look,{time:'night'},'the station belongs to the monitoring, the former choice of a style is no longer one');
  // From now on the old names say nothing.
  view.set({buildings:{shown:true}});
  assert.equal(new ViewSettings({storage:box}).value.buildings.shown,true);
  assert.deepEqual(formerChoices(storage()),{});
  assert.deepEqual(formerChoices(storage({'aerodt.map-display.v1':'{broken','aerodt.single.plan.v1':{wind_mps:0,wind_from:200}})),{},'still air was the start, not a choice');
});

test('the monitoring has the air it observed to itself, and everything else is the one record',()=>{
  const box=storage(),view=new ViewSettings({storage:box}),mine=view.own(['time','weather']);
  view.set({look:{time:'night',quality:'balanced'}});
  mine.hold({time:'dawn',weather:'rain'});
  assert.deepEqual(mine.value.look,{quality:'balanced',time:'dawn',weather:'rain'});
  assert.deepEqual(view.value.look,{time:'night',quality:'balanced'});
  const there=[],here=[];
  view.watch((_value,changed)=>there.push(changed));mine.watch((value,changed)=>here.push([changed,value.look.time]));
  mine.set({look:{time:'noon'}});
  assert.deepEqual(there,[],'its own air is told to nobody else');assert.deepEqual(here,[[['look'],'noon']]);
  mine.set({look:{quality:'light',season:'summer'},buildings:{shown:false}});
  assert.deepEqual(view.value.look,{time:'night',quality:'light',season:'summer'},'what is not the air is chosen for every page');
  assert.equal(view.value.buildings.shown,false);
  assert.equal(here.at(-1)[1],'noon');
});

test('one listener\'s trouble is not the others\', and a storage that refuses loses nothing in this tab',()=>{
  const view=new ViewSettings({storage:{getItem(){throw new Error('no');},setItem(){throw new Error('no');}}}),heard=[];
  const report=globalThis.reportError;globalThis.reportError=()=>{};
  view.watch(()=>{throw new Error('listener');});view.watch(value=>heard.push(value.wind.speed));
  view.set({wind:{speed:3}});globalThis.reportError=report;
  assert.deepEqual(heard,[3]);assert.equal(view.value.wind.speed,3);
});

// The fault the owner saw: each page read and kept such a choice by itself.
test('nobody but the record reads or writes the old names',()=>{
  const files=['platform/web/app.js','platform/web/browser_display_settings.js','platform/web/label_size.js','platform/web/scene_look_settings.js',
    'solutions/aam/flight_simulation/ui/drone_studio.js','solutions/aam/flight_simulation/ui/drone_scene.js','solutions/aam/flight_simulation/ui/site_vertiports.js',
    'solutions/aam/integrated_operations/ui/planning/uam_display_menu.js','solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js',
    'solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js'];
  for(const file of files)assert.doesNotMatch(read(file),/aerodt\.(?:scene-look|drone\.look|label-scale|airspace|uam-display)/,file);
});

test('a random departure keeps the resolved direction across reloads until a bearing or calm is chosen',()=>{
  const box=storage(),view=new ViewSettings({storage:box});
  view.set({wind:{speed:6,randomFrom:true}});
  view.set({wind:{from:49,randomFrom:true}});
  const reopened=new ViewSettings({storage:box});
  assert.equal(reopened.value.wind.from,49);
  reopened.set({wind:{speed:9}});
  assert.equal(reopened.value.wind.randomFrom,true);
  reopened.set({wind:{from:90}});
  assert.equal(reopened.value.wind.randomFrom,false);
  reopened.set({wind:{randomFrom:true}});
  reopened.set({wind:{speed:0}});
  assert.equal(new ViewSettings({storage:box}).value.wind.randomFrom,false);
});
