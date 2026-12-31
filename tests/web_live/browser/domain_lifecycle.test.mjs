// What waits and what is let go as the operator moves between home, the studios and the
// domains: the studios of another domain go, the live stream follows the domain on screen,
// and the map's own sound rests with it. The page wiring is read from app.js, which carries
// other work in progress, so only the lines this behaviour depends on are matched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {WorkerTrackingClient} from '../../../communication/browser/worker_tracking_client.js';
import {EntitySoundControls} from '../../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

function element(){
  const node={hidden:true,dataset:{},children:[],removed:false,
    querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},
    append(child){this.children.push(child);},remove(){this.removed=true;},setAttribute(){},replaceChildren(){}};
  return node;
}
function shell(){
  const created=[];
  const document={createElement:()=>element(),documentElement:{dataset:{}},defaultView:null};
  const root=element();root.querySelector=()=>null;root.addEventListener=()=>{};
  const body=element();root.querySelector=selector=>selector==='[data-studio-body]'?body:null;
  const studio=name=>(host,item)=>{const made={name,host,item,destroyed:false,active:true,
    activate(){this.active=true;},deactivate(){this.active=false;},destroy(){this.destroyed=true;}};created.push(made);return made;};
  const studios=new StudioShell({document,root,pages:{vertiport:studio('vertiport'),psu:studio('psu'),orbit_design:studio('orbit'),model_gallery:studio('models')}});
  return {studios,created};
}
const uam={id:'design_analysis',domain:'uam',label:'OpsSim'},satellite={id:'orbit_sim',domain:'satellite',label:'OrbitSim'};

test('a domain\'s studios are kept while the operator stays in it and let go when they move on',async()=>{
  const {studios,created}=shell();
  await studios.open(uam,{id:'vertiport',opens:'vertiport',label:'Vertiport'});
  await studios.open(uam,{id:'psu',opens:'psu',label:'PSU'});
  studios.close();
  studios.releaseOtherDomains('uam');
  assert.deepEqual(studios.kept().map(s=>s.key),['vertiport','psu'],'same domain: unsaved work stays');
  assert.equal(created.every(s=>!s.destroyed),true);
  assert.equal(created.every(s=>!s.active),true,'but nothing of theirs runs while they wait');
  await studios.open(satellite,{id:'orbit',opens:'orbit_design',label:'Orbit'});
  studios.releaseOtherDomains('satellite');
  assert.deepEqual(studios.kept().map(s=>[s.key,s.domain,s.active]),[['orbit_design','satellite',true]]);
  assert.deepEqual(created.filter(s=>s.destroyed).map(s=>s.name),['vertiport','psu']);
  assert.equal(created.filter(s=>s.destroyed).every(s=>s.host.removed),true,'their pages are taken out too');
});

test("one page opened by several domains' Libraries is made for each, and kept by the home domain that opened it",async()=>{
  // ADR 20261203_home_domains: every Library runs in the library domain and is listed under its own card.
  const {studios,created}=shell();
  const library=(home,groups)=>[{id:home,domain:'library',home_domain:home,label:'Library'},{id:'viewer',opens:'model_gallery',label:'3D 모델',groups}];
  const [aam,aamItem]=library('uam',['uam','people']),[space,spaceItem]=library('satellite',['satellite']);
  await studios.open(aam,aamItem);
  assert.deepEqual(created[0].item.groups,['uam','people'],'the page is told which models its Library shows');
  studios.close();
  await studios.open(aam,aamItem);
  assert.equal(created.length,1,'the same Library again: the same page, its work kept');
  studios.close();studios.releaseOtherDomains('uam');
  assert.deepEqual(studios.kept().map(s=>[s.key,s.domain]),[['model_gallery','uam']],'kept by its card, not by the library domain');
  await studios.open(space,spaceItem);
  assert.equal(created.length,2);assert.equal(created[0].destroyed,true);assert.equal(created[0].host.removed,true);
  assert.deepEqual(created[1].item.groups,['satellite']);
  assert.deepEqual(studios.kept().map(s=>[s.key,s.domain,s.active]),[['model_gallery','satellite',true]]);
});

test('a studio still loading when its domain is left is destroyed as soon as it arrives',async()=>{
  const document={createElement:()=>element(),documentElement:{dataset:{}},defaultView:null};
  const root=element(),body=element();root.querySelector=selector=>selector==='[data-studio-body]'?body:null;
  let resolve;const late={destroyed:false,destroy(){this.destroyed=true;},deactivate(){}};
  const studios=new StudioShell({document,root,pages:{vertiport:()=>new Promise(done=>{resolve=done;})}});
  const loading=studios.open(uam,{id:'vertiport',opens:'vertiport',label:'Vertiport'});
  studios.close();studios.releaseOtherDomains('satellite');
  await new Promise(done=>setTimeout(done,0));
  resolve(late);assert.equal(await loading,null);assert.equal(late.destroyed,true);
});

test('the live stream reconnects to the scope of the domain on screen and starts its clock afresh',()=>{
  const workers=[];
  class Worker{constructor(url,options){this.url=url;this.options=options;this.messages=[];workers.push(this);}postMessage(message){this.messages.push(message);}terminate(){this.terminated=true;}}
  const client=new WorkerTrackingClient({url:'ws://local/ws/live?scope=none',WorkerClass:Worker,onSnapshot(){}});
  client.start();client.epoch=3;client.sequence=41;client.stateTime=100;
  client.setUrl('ws://local/ws/live?scope=none');
  assert.equal(workers.length,1,'the same stream is not reopened');
  client.setUrl('ws://local/ws/live?scope=satellite');
  assert.equal(workers[0].terminated,true);assert.equal(workers.length,2);
  const start=workers[1].messages.find(message=>message.type==='start');
  assert.equal(start.url,'ws://local/ws/live?scope=satellite');
  assert.deepEqual([start.epoch,start.sequence,start.state_time],[0,-1,-Infinity],'the sky of now may be earlier than the day that was shown');
  client.stop();client.setUrl('ws://local/ws/live?scope=uam');
  assert.equal(workers.length,2,'a stopped client only remembers the address');
  assert.equal(client.options.url,'ws://local/ws/live?scope=uam','the fallback transport reads it too');
});

test('the map\'s sound rests with the map: quiet and not sampled, interface clicks still work',async()=>{
  const listeners={},nodes={};
  const node=id=>nodes[id]??={id,textContent:'',value:'',setAttribute(){},title:''};
  const document={hidden:false,getElementById:node,addEventListener:(type,fn)=>{listeners[type]=fn;},removeEventListener(){}};
  const updates=[],rests=[];
  const audio={enabled:true,volume:.5,setVolume(){},setMix(){},update(sample){updates.push(sample);},setResting(r){rests.push(r);},
    setHidden:async()=>{},destroy:async()=>{},enable:async()=>{throw Error('a key or pointer must not wake a resting map');}};
  let samples=0;
  const sound=new EntitySoundControls({document,audio,readSample:()=>(samples++,{entity:null,nearby:[]}),storage:{getItem:()=>null,setItem(){}}});
  sound.sync();assert.ok(sound.timer!==null,'sampling while the map is shown');
  sound.setResting(true);
  assert.equal(sound.timer,null,'no sampling while it rests');assert.equal(updates.at(-1),null,'the scene goes quiet');
  sound.sync();assert.equal(sound.timer,null,'a visibility change does not restart it');
  assert.deepEqual(rests,[true],'the audio context is told to sleep');
  assert.equal(await sound.activate(),true,'and a key or pointer meanwhile leaves it asleep');
  sound.setResting(false);assert.ok(sound.timer!==null);assert.deepEqual(rests,[true,false]);
  clearInterval(sound.timer);assert.ok(samples>0);
});

test('the page wires the map rest, the domain scope and the studio release together',()=>{
  const app=read('platform/web/app.js');
  assert.match(app,/import \{MapRest,firstMapView,mapGraphicsLoss,markWorkspace\} from '\.\/shell\/map_rest\.js'/);
  assert.match(app,/mapGraphicsLoss\(\{covered:mapCovered,\s+pause:\(\)=>\{if\(manualFlight\.running\)manualFlight\.pause\(\);/);
  assert.match(app,/if\(!covered\)lostMap\.expose\(\)/);
  assert.match(app,/const liveUrl=domain=>workspaceUrl\(new URL\(`[^`]*\/ws\/live\?scope=\$\{encodeURIComponent\(domain\|\|'none'\)\}`\)\)\.href/,'the private socket starts at scope none');
  const activate=app.slice(app.indexOf('const activateDomain=async id=>{'),app.indexOf('// Home replaces the old domain chooser'));
  assert.match(activate,/const releaseMap=mapRest\.hold\(\)/,'the map is drawn while the domain is prepared behind the cover');
  assert.match(activate,/studioShell\.releaseOtherDomains\(id\)/);
  assert.match(activate,/client\.setUrl\(liveUrl\(id\)\)/);
  assert.match(activate,/\}finally\{releaseMap\(\);\}/);
  assert.match(app,/if\(covered\)mainWorkspace\.finishMapAction\(false\)/,'the home and studio covers disarm area selection immediately');
  assert.match(app,/coverWatch\.observe\(\$\('home'\),\{attributes:true,attributeFilter:\['open','data-phase'\]\}\)/);
  assert.match(app,/coverWatch\.observe\(\$\('studio-shell'\),\{attributes:true,attributeFilter:\['hidden'\]\}\)/);
  assert.match(app,/const pauseTransport=\(\)=>client\.setPaused\(document\.hidden\|\|mapRested\)/);
  assert.match(app,/studioShell\.releaseOtherDomains\(partOf\(place\.solution,place\.item\)\)/,'going to another solution lets the studios go');
  const globe=read('visualization/web/globe.js');
  assert.match(globe,/const draw=!document\.hidden&&!\(this\.resting&&!this\.cockpit\?\.active&&!this\.recorder\)/,'a cockpit or a recording keeps the map drawn');
});

test('a failed load leaves one retry and no broken page behind on return',async()=>{
  const {studios}=shell(),item={id:'routes',opens:'routes',label:'Routes'};
  const error=new Error('private diagnostic');
  let attempts=0,first;
  studios.pages.routes=host=>{
    if(!attempts++){first=host;throw error;}
    return {host};
  };
  assert.equal(await studios.open(uam,item),null);
  assert.equal(studios.opened.has('routes'),false);
  assert.ok(first.removed,'the broken page must not take up the next page’s space');
  assert.ok(studios.failure);
  assert.ok(!studios.failure.hint.includes('private diagnostic'));
  const stale=studios.failure;
  await stale.retry.onclick();
  assert.ok(stale.host.removed);
  assert.equal(studios.failure,null);
  assert.ok(studios.opened.get('routes').studio);
  await stale.retry.onclick();
  assert.equal(attempts,2,'a failed page cannot reopen on top of a newer task');
});
test('when a task fails after leaving, no error covers the next page',async()=>{
  const {studios}=shell();
  let reject,first;
  studios.pages.routes=host=>new Promise((_,fail)=>{first=host;reject=fail;});
  const late=studios.open(uam,{id:'routes',opens:'routes',label:'Routes'});
  await studios.open(uam,{id:'psu',opens:'psu',label:'PSU'});
  reject(new Error('not available'));
  assert.equal(await late,null);
  assert.ok(first.removed);
  assert.ok(!studios.failure);
  assert.equal(studios.current,'psu');
});

test('a studio under an arrival builds once and waits for its page without adding a second loader',async()=>{
  const {studios}=shell();
  const item={id:'tunnel',opens:'flight_lab',label:'Flight Lab'};
  const solution={domain:'uam',id:'flight_lab',home_domain:'flight_lab',label:'Flight Lab'};
  let present,created=0,ready=0,loaders=0;
  const loader=studios.loader.bind(studios);
  studios.loader=item=>{loaders++;return loader(item);};
  studios.pages.flight_lab=()=>{created++;return new Promise(resolve=>{present=resolve;});};
  const enter=()=>studios.open(solution,item,{covered:true,onReady:()=>ready++});
  const opening=enter();
  await Promise.resolve();
  assert.equal(created,1);
  assert.equal(ready,0);
  assert.equal(loaders,0);
  assert.equal(studios.opened.get('flight_lab').host.dataset.loading,undefined);
  const studio={};
  present(studio);
  assert.equal(await opening,studio);
  studios.close();
  assert.equal(await enter(),studio,'a second visit keeps the same page');
  assert.deepEqual([created,ready,loaders],[1,2,0]);
  studios.close();
  await studios.open(uam,{id:'vertiport',opens:'vertiport',label:'Vertiport'});
  assert.equal(loaders,1,'studios without a cover still have their own progress');
});

test('retrying from the error panel after a covered open has its own progress and a single host',async()=>{
  const {studios}=shell();
  const item={id:'tunnel',opens:'flight_lab',label:'Flight Lab'};
  const solution={domain:'uam',id:'flight_lab',home_domain:'flight_lab',label:'Flight Lab'};
  studios.pages.flight_lab=async()=>{throw new Error('catalog unavailable');};
  assert.equal(await studios.open(solution,item,{covered:true}),null);
  assert.equal(studios.opened.size,0);
  const retry=studios.failure.retry;
  let focused=false;retry.focus=()=>{focused=true;};
  studios.focusPage();
  assert.equal(focused,true);
  const studio={};
  studios.pages.flight_lab=async()=>studio;
  const retrying=retry.onclick();
  assert.equal(studios.opened.get('flight_lab').host.dataset.loading,'');
  assert.equal(await retrying,studio);
  assert.equal(studios.failure,null);
  assert.equal(studios.opened.size,1);
});

