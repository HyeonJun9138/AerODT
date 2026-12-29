import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {OPENING_CHOICES,SYSTEM_FIELDS,browserDisplaySettings} from '../../../platform/web/browser_display_settings.js';
import {LibraryPanel,describeState} from '../../../platform/web/library_panel.js';
import {VIEW_START,viewSettingsOf} from '../../../platform/web/view_settings.js';
import {fakeDocument} from './fake_dom.mjs';

const fixture = JSON.parse(readFileSync(new URL('browser_display_fixture.json', import.meta.url)));
const storage = () => {const values = new Map();return {getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};};
function server() {
  let value = structuredClone(fixture);
  const sent = [];
  return {sent, get value(){return value;}, api: {
    describe:async()=>structuredClone(value),
    apply:async patch=>{sent.push(patch);for(const [id,fields] of Object.entries(patch.sources))Object.assign(value.values[id],fields);return structuredClone(value);},
  }};
}

test('two computers retain independent choices after server changes, refreshes and reopening',async()=>{
  const s=server(),aStore=storage(),bStore=storage(),held=structuredClone(s.value.values);
  const a=browserDisplaySettings({api:s.api,storage:aStore}),b=browserDisplaySettings({api:s.api,storage:bStore});
  const original=await a.api.describe();await b.api.describe();
  await a.api.apply({sources:{buildings:{opacity:.4,enabled:false},imagery:{provider:'vworld_midnight'}}});
  await b.api.apply({sources:{buildings:{opacity:.85},imagery:{provider:'world_imagery'}}});
  assert.equal(s.sent.length,0,'display edits never write the server');
  assert.deepEqual(s.value.values,held,'source settings preserved');
  // A choice this browser never touched was taken from the server once and does not follow it afterwards.
  s.value.values.buildings.enabled=!original.values.buildings.enabled;
  assert.equal((await b.api.describe()).values.buildings.enabled,original.values.buildings.enabled,'untouched choices seeded only once');
  // What the system decides is the server's value on every computer, whatever a browser kept of it before.
  s.value.values.buildings.brightness=.4;
  const after=await a.api.describe();
  assert.equal(after.values.buildings.brightness,.4);
  assert.equal((await b.api.describe()).values.buildings.brightness,.4);
  assert.equal(after.values.buildings.opacity,.4);
  assert.equal((await b.api.describe()).values.buildings.opacity,.85);
  const reopened=browserDisplaySettings({api:s.api,storage:aStore});
  const again=await reopened.api.describe();
  assert.equal(again.values.buildings.opacity,.4,'other choices are remembered');
  assert.equal(again.values.imagery.provider,'vworld_satellite','the map data choice starts afresh at every opening');
});

test('every opening starts from bare-earth ground, V-World imagery and the textured V-World city',async()=>{
  assert.deepEqual(JSON.parse(JSON.stringify(OPENING_CHOICES)),{terrain:{provider:'bare_earth_dem'},imagery:{provider:'vworld_satellite'},buildings:{provider:'vworld_3d'}});
  const s=server(),store=storage();
  const first=await browserDisplaySettings({api:s.api,storage:store}).api.describe();
  assert.deepEqual([first.values.terrain.provider,first.values.imagery.provider,first.values.buildings.provider],['bare_earth_dem','vworld_satellite','vworld_3d'],
    'a first visit, whatever the server holds');
  assert.match(first.sources.find(source=>source.id==='terrain').provider,/맨땅/);
  // Changed during the visit: it holds for the visit.
  const p=browserDisplaySettings({api:s.api,storage:store});await p.api.describe();
  const changed=await p.api.apply({sources:{terrain:{provider:'world_terrain'},imagery:{provider:'vworld_midnight'},buildings:{provider:'osm',opacity:.4,enabled:false}}});
  assert.deepEqual([changed.values.terrain.provider,changed.values.imagery.provider,changed.values.buildings.provider],['world_terrain','vworld_midnight','osm']);
  assert.equal((await p.api.describe()).values.imagery.provider,'vworld_midnight');
  // Opened again: the three start afresh, the rest is as it was left.
  const next=await browserDisplaySettings({api:s.api,storage:store}).api.describe();
  assert.deepEqual([next.values.terrain.provider,next.values.imagery.provider,next.values.buildings.provider],['bare_earth_dem','vworld_satellite','vworld_3d']);
  assert.deepEqual([next.values.buildings.opacity,next.values.buildings.enabled],[.4,false]);
  assert.equal(s.sent.length,0,'none of it is written to the server');
  // A server that does not offer a choice falls back to its own value.
  const bare=server();
  bare.value.sources.find(source=>source.id==='terrain').fields.find(field=>field.name==='provider').choices=[{id:'world_terrain',label:'Cesium World Terrain'}];
  assert.equal((await browserDisplaySettings({api:bare.api,storage:storage()}).api.describe()).values.terrain.provider,bare.value.values.terrain.provider);
});

test('all personal fields stay local while acquisition, UAM and estimation still reach server',async()=>{
  const s=server(),p=browserDisplaySettings({api:s.api,storage:storage()});await p.api.describe();
  const patch={sources:{terrain:{enabled:false,provider:'local_dem'},buildings:{enabled:false,provider:'vworld_hybrid',quality:'compact',distance:'near',opacity:.25,tint:'teal',brightness:1.2},imagery:{provider:'vworld_base'},uam:{enabled:false},aircraft:{poll_seconds:120},state_estimation:{enabled:false},uam_prediction:{seconds:45}}};
  const result=await p.api.apply(patch);
  assert.deepEqual(s.sent,[{sources:{uam:{enabled:false},aircraft:{poll_seconds:120},state_estimation:{enabled:false},uam_prediction:{seconds:45}}}]);
  for(const id of ['terrain','imagery'])assert.deepEqual(result.values[id],patch.sources[id]);
  // The buildings keep their kind, whether they are shown and how strongly: the rest is the system's (2026-12-17,
  // the owner: "종류만 선택하게, 밝기, 높이 보정도 공개할 값은 아니잖아"), neither kept here nor sent to the server.
  assert.deepEqual(result.values.buildings,{...s.value.values.buildings,enabled:false,provider:'vworld_hybrid',opacity:.35},'a photographed city fainter than that is not drawn at all');
  assert.deepEqual(result.sources.find(s=>s.id==='buildings').fields.map(field=>field.name),['enabled','provider','opacity'],'no form is given the others to draw');
  assert.deepEqual([...SYSTEM_FIELDS.buildings],['quality','distance','tint','brightness','vworld_height_offset']);
  assert.match(result.sources.find(s=>s.id==='buildings').provider,/혼합/);
  assert.match(result.state.find(s=>s.id==='buildings').message,/브라우저에서 숨김/);
});

test('a shown display layer reads as its one state word on the Library card, a hidden one adds why',async()=>{
  const s=server(),p=browserDisplaySettings({api:s.api,storage:storage()});
  const shown=await p.api.describe();
  for(const id of ['terrain','buildings','imagery']){
    const state=shown.state.find(row=>row.id===id);
    assert.equal(state.status,'configured');
    assert.equal(describeState(state),'화면 설정 켜짐',`${id}: no sentence after the word`);
  }
  const hidden=await p.api.apply({sources:{buildings:{enabled:false}}});
  assert.equal(describeState(hidden.state.find(row=>row.id==='buildings')),'비활성: 이 브라우저에서 숨김');
});

test('in-flight stale descriptions cannot overwrite a local choice',async()=>{
  const s=server(),p=browserDisplaySettings({api:s.api,storage:storage()});await p.api.describe();
  let resolve;const old=structuredClone(s.value);s.api.describe=()=>new Promise(r=>resolve=r);
  const pending=p.api.describe();
  await p.api.apply({sources:{buildings:{opacity:.45}}});resolve(old);
  assert.equal((await pending).values.buildings.opacity,.45);
});

test('invalid local values are recovered and invalid edits cannot bypass source limits',async()=>{
  const s=server(),store=storage();store.setItem('aerodt.map-display.v1',JSON.stringify({sources:{buildings:{quality:'bogus',opacity:99},uam:{enabled:false}}}));
  const p=browserDisplaySettings({api:s.api,storage:store});
  const expected=structuredClone(s.value.values);
  for(const [id,fields] of Object.entries(OPENING_CHOICES))Object.assign(expected[id],fields);
  // Whether the city stands and how strongly start the same on every page, whatever the server holds.
  Object.assign(expected.buildings,{enabled:VIEW_START.buildings.shown,opacity:VIEW_START.buildings.opacity});
  assert.deepEqual((await p.api.describe()).values,expected,'the server values, under the opening map data');
  for(const fields of [{opacity:9},{enabled:'false'}])await assert.rejects(p.api.apply({sources:{buildings:fields}}));
  // What the system decides cannot be set from the page at all: asked for, it changes nothing here or on the server.
  const untouched=await p.api.apply({sources:{buildings:{quality:'compact',brightness:1.5,vworld_height_offset:40}}});
  assert.deepEqual(untouched.values.buildings,expected.buildings);
  assert.equal(s.sent.length,0);
});

test('unavailable storage stays local in memory and reports its persistence limitation once',async()=>{
  const s=server();let warnings=0;
  const p=browserDisplaySettings({api:s.api,storage:{getItem(){throw Error('blocked');},setItem(){throw Error('quota');}},onStorageError:()=>warnings++});
  await p.api.describe();await p.api.apply({sources:{buildings:{opacity:.35}}});
  assert.equal((await p.api.describe()).values.buildings.opacity,.35);
  assert.equal(warnings,1);assert.equal(s.sent.length,0);
});

test('the sunlight survives reopening independently of another computer, and the place names are the record of every page',()=>{
  const s=server(),store=storage(),a=browserDisplaySettings({api:s.api,storage:store});
  a.setToggle('sunlight',true);
  assert.equal(a.setToggle('place-names',false),false);
  assert.equal(a.setToggle('uam',false),false);
  const again=browserDisplaySettings({api:s.api,storage:store}),b=browserDisplaySettings({api:s.api,storage:storage()});
  assert.equal(again.toggle('sunlight',false),true);
  assert.equal(b.toggle('sunlight',false),false);
  const old=storage();old.setItem('aerodt.map-display.v1',JSON.stringify({toggles:{'place-names':false}}));
  assert.equal(viewSettingsOf(null,old).value.marks.places,false,'hidden before there was one record: hidden still');
});

test('the city hidden or weakened in a flight room is so on the map, and the other way round',async()=>{
  const s=server(),store=storage(),map=browserDisplaySettings({api:s.api,storage:store}),room=viewSettingsOf(null,store);
  await map.api.describe();
  room.set({buildings:{shown:false,opacity:.5}});
  const values=(await map.api.describe()).values.buildings;
  assert.deepEqual([values.enabled,values.opacity],[false,.5]);
  await map.api.apply({sources:{buildings:{enabled:true}}});
  assert.deepEqual(room.value.buildings,{shown:true,opacity:.5});
  assert.equal(browserDisplaySettings({api:s.api,storage:store}).opening.buildingsEnabled,true);
  assert.equal(s.sent.length,0);
});

test('failed mixed shared edits keep personal preferences at the last accepted values',async()=>{
  const s=server(),p=browserDisplaySettings({api:s.api,storage:storage()});const before=await p.api.describe();
  s.api.apply=async()=>{throw Error('server validation');};
  await assert.rejects(p.api.apply({sources:{buildings:{opacity:.3},aircraft:{poll_seconds:0}}}));
  assert.equal((await p.api.describe()).values.buildings.opacity,before.values.buildings.opacity);
});

test('Library form and external settings rows apply the effective local values',async()=>{
  const s=server(),prefs=browserDisplaySettings({api:s.api,storage:storage()}),applied=[];
  const panel=new LibraryPanel({document:fakeDocument,api:prefs.api,onDisplay:(id,values)=>applied.push([id,values])});
  await panel.sync();await panel.setField('buildings','opacity',.4);
  panel.render(fakeDocument.createElement('div'));await panel.ready;
  assert.equal(Number(panel.body.querySelector('[name=buildings__opacity]').value),.4);
  for(const name of SYSTEM_FIELDS.buildings)assert.equal(panel.body.querySelector(`[name=buildings__${name}]`),null,`${name} is not offered`);
  panel.body.querySelector('[name=buildings__opacity]').value='.45';await panel.save();
  assert.equal(applied.findLast(([id])=>id==='buildings')[1].opacity,.45);
  assert.equal(s.sent.length,0);
});

test('the map is told what to open on before the server has described anything',()=>{
  // 2026-11-25: the map used to start on World Terrain and OSM and change when the description arrived.
  const fresh=browserDisplaySettings({api:server().api,storage:storage()});
  assert.deepEqual(fresh.opening,{terrain:OPENING_CHOICES.terrain.provider,buildings:OPENING_CHOICES.buildings.provider,buildingsEnabled:true});
  const kept=storage();
  kept.setItem('aerodt.map-display.v1',JSON.stringify({sources:{terrain:{enabled:false,provider:'world_terrain'},buildings:{enabled:false,provider:'osm'}}}));
  const off=browserDisplaySettings({api:server().api,storage:kept});
  assert.deepEqual(off.opening,{terrain:null,buildings:OPENING_CHOICES.buildings.provider,buildingsEnabled:false},
    'a ground switched off opens flat as before; a city switched off is not fetched');
});
