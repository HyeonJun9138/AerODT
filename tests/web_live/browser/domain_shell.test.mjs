import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DOMAINS,scopeSnapshot,scopeDescription,scopedLibraryApi} from '../../../platform/web/domains/domain_catalog.js';
import {prepareDomainEntry} from '../../../platform/web/domains/domain_entry.js';
import {earthView} from '../../../solutions/satellite/operations/ui/workspace.js';

const snapshot=Object.freeze({state_time:123,epoch:2,sequence:4,entities:Object.freeze([
  Object.freeze({entity_id:'u',kind:'uam'}),Object.freeze({entity_id:'a',kind:'aircraft'}),Object.freeze({entity_id:'s',kind:'satellite'})]),
  sources:[{id:'opensky'},{id:'celestrak'}]});
test('no selected domain exposes entities or sources',()=>{
  const scoped=scopeSnapshot(snapshot,null);assert.deepEqual(scoped.entities,[]);assert.deepEqual(scoped.sources,[]);
});
test('UAM presentation retains aircraft and UAM but not satellite state',()=>{
  const result=scopeSnapshot(snapshot,'uam');assert.deepEqual(result.entities.map(e=>e.entity_id),['u','a']);
  assert.equal(result.entities[0],snapshot.entities[0]);assert.equal(result.epoch,2);assert.equal(snapshot.entities.length,3);
  assert.deepEqual(result.sources.map(s=>s.id),['opensky']);
});
test('Satellite cannot expose UAM traffic or its collection source',()=>{
  const result=scopeSnapshot(snapshot,'satellite');assert.deepEqual(result.entities.map(e=>e.entity_id),['s']);
  assert.deepEqual(result.sources.map(s=>s.id),['celestrak']);assert.equal(DOMAINS.satellite.sound,false);
});
const description={sources:[{id:'satellite',group:'assets'},{id:'uam',group:'assets'},{id:'terrain',group:'map'},{id:'uam_prediction',group:'ai'}],
  groups:[{id:'assets',kind:'sources'},{id:'map',kind:'sources'},{id:'ai',kind:'sources'}],
  values:{satellite:{enabled:true},uam:{enabled:true},terrain:{enabled:true},uam_prediction:{enabled:true}},
  state:[{id:'satellite'},{id:'uam'}]};
test('Satellite settings contain only its source and shared map settings',()=>{
  const result=scopeDescription(description,'satellite');assert.deepEqual(Object.keys(result.values),['satellite','terrain']);
  assert.deepEqual(result.groups.map(g=>g.id),['assets','map']);assert.deepEqual(result.state,[{id:'satellite'}]);
  assert.ok(description.values.uam);
});
test('scoped API cannot write another domain, and reading never writes collection switches',async()=>{
  let writes=0;const api=scopedLibraryApi({describe:async()=>description,apply:async()=>{writes++;return description;}},()=> 'satellite');
  await api.describe();assert.equal(writes,0);
  await assert.rejects(api.apply({sources:{uam:{enabled:false}}}),/선택한 솔루션에서 사용할 수 없는 설정: uam/);assert.equal(writes,0);
  await api.apply({sources:{terrain:{enabled:false}}});assert.equal(writes,1);
  assert.throws(()=>api.exports(),/UAM/);
});
// Choosing a solution (and so a domain) is home's job: home_screen.test.mjs.
test('satellite Earth framing stops tracking and places the camera above two Earth radii',()=>{
  let view,cancel=0,stop=0,render=0;earthView({motion:{cancel(){cancel++;}},stopTracking(){stop++;},C:{Cartesian3:{fromDegrees:(longitude,latitude,height)=>({longitude,latitude,height})}},viewer:{camera:{setView(v){view=v;}},scene:{requestRender(){render++;}}}});
  assert.ok(view.destination.height>12742000);assert.equal(view.orientation.pitch,-Math.PI/2);assert.deepEqual([cancel,stop,render],[1,1,1]);
});
test('app starts sound, UAM refresh and Seoul entry only in the UAM branch',()=>{
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  const branch=app.slice(app.indexOf('    if(uam){'),app.indexOf('  // Home replaces the old domain chooser'));
  assert.match(branch,/new EntitySoundControls/);assert.match(branch,/simulationPanel\.refresh/);
  assert.match(branch,/prepareDomainEntry\(beforeReveal=>globe\.entry\(\{reducedMotion,prepare:true,beforeReveal\}\)\)/);
  assert.match(branch,/await uamEntry\.ready/);
  assert.match(branch,/else\{[\s\S]*earthView\(globe\)/);
  assert.equal((app.match(/new EntitySoundControls/g)??[]).length,1);
  // ...and also wait while the home screen or a studio covers the resting map (shell/map_rest.js).
  assert.match(app,/activeDomain!=='uam'\|\|document.hidden\|\|mapRested\)changeWatch.stop/);
  assert.match(app,/activeDomain==='uam'&&!document.hidden&&!mapRested\)void operatingEnvironment.refresh/);
  assert.match(app,/const replayPoll=setInterval\(\(\)=>\{if\(activeDomain!=='uam'\|\|document.hidden\|\|mapRested\)return/);
  assert.match(app,/onLeave:\(\)=>void openStart\(\)/);
});

test('prepared domain flight waits for the chooser reveal and forwards preparation failure',async()=>{
 const events=[];
 const entry=prepareDomainEntry(async beforeReveal=>{events.push('prepared');await beforeReveal();events.push('visible');});
 await entry.ready;assert.deepEqual(events,['prepared']);entry.reveal();await entry.flight;
 assert.deepEqual(events,['prepared','visible']);
 const failed=prepareDomainEntry(async()=>{throw new Error('GPU failure');});
 await assert.rejects(failed.ready,/GPU failure/);await assert.rejects(failed.flight,/GPU failure/);
});

test('UAM keeps injected birds and drones for the camera/risk pipeline',()=>{
 const received={...snapshot,entities:[{kind:'bird'},{kind:'drone'},...snapshot.entities]};
 assert.deepEqual(scopeSnapshot(received,'uam').entities.map(e=>e.kind),['bird','drone','uam','aircraft']);
 assert.deepEqual(scopeSnapshot(received,'satellite').entities.map(e=>e.kind),['satellite']);
});

test('domain switch shares the topbar glass style and the operations guide is removed',()=>{
 const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
 const html=read('index.html'),css=read('domains/domain_shell.css');
 assert.doesNotMatch(html,/id="operations"|STATUS &amp; GUIDE|operation-help/);
 assert.match(html,/id="domain-badge" class="glass"/);
 assert.match(html,/id="runtime-status" hidden aria-hidden="true"/);
 for(const id of ['notices','transport-status','snapshot-time','terrain-status','building-status','place-status','sources'])assert.ok(html.includes(`id="${id}"`));
 assert.match(css,/#domain-badge\{[^}]*top:var\(--edge\)/);
 assert.match(css,/#domain-badge\{[^}]*border-radius:var\(--top-bar-radius\)/);
 assert.doesNotMatch(css,/#domain-badge\{[^}]*background:/);
 assert.match(html,/id="domain-reveal" data-phase="idle" hidden aria-hidden="true"/);
 assert.match(css,/#domain-reveal\[data-phase="revealing"\]\{opacity:0;transition:opacity \.95s/);
 assert.doesNotMatch(html,/id="welcome"/,'home replaced the domain chooser');
 assert.match(html,/<dialog id="home" class="adt-ambient"/);
});
