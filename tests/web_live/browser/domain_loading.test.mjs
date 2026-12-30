// Entering a domain: its loading screen stands at least two seconds and prepares the domain
// meanwhile (shell/domain_loading.js). How the ring and the page use it: domain_loading_wiring.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DOMAIN_LOADING_MS,DOMAIN_LOADING_PATIENCE_MS,DOMAIN_LOADING_WORDS,domainModes,domainTasks,holdDomainLoading} from '../../../platform/web/shell/domain_loading.js';
import {HomeTransitions,arrivalStage} from '../../../platform/web/shell/home_transitions.js';
import {preloadSpaceAssets} from '../../../solutions/satellite/operations/ui/space_preload.js';

const settle=()=>new Promise(resolve=>setImmediate(resolve));

const catalog={solutions:[
  {domain:'uam',id:'design_analysis',state:'ready',stages:[{items:[
    {opens:'vertiport',state:'ready'},{opens:'routes',state:'ready'},{opens:'operations',state:'ready'},{opens:'psu',state:'planned'}]}]},
  {domain:'uam',id:'learning_lab',state:'planned',stages:[{items:[{opens:'training',state:'ready'}]}]},
  {domain:'satellite',id:'orbit_sim',state:'ready',stages:[{items:[{opens:'orbit_design',state:'ready'},{opens:'sdc_operations',state:'ready'}]}]},
  {domain:'satellite',id:'satellite_twin',state:'needs_link',stages:[{items:[{opens:'sdc_sync',state:'ready'},{opens:'orbit_design',state:'ready'}]}]},
  {domain:'satellite',id:'later',state:'not_installed',stages:[{items:[{opens:'never',state:'ready'}]}]},
]};

// A clock and timers the test moves by hand.
function clock(start=1000){
  let time=start;const timers=[];
  return {now:()=>time,timers,
    setTimer:(fn,ms)=>{const timer={fn,at:time+ms};timers.push(timer);return timer;},
    clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);},
    async advance(ms){
      const until=time+ms;
      for(;;){
        await settle();
        timers.sort((a,b)=>a.at-b.at);
        const next=timers[0];
        if(!next||next.at>until)break;
        timers.shift();time=next.at;next.fn();
      }
      time=until;await settle();
    }};
}
function stage(){
  const node=arrivalStage(fakeDocument,{domain:'satellite',label:'위성',art:'/static/shell/branding/domains/satellite.webp',tone:'#7b8cff'});
  return node;
}
const progressOf=node=>Number.parseFloat(node.style.getPropertyValue('--arrival-progress'));

test('one studio can report partial work, never goes back or completes before its first view',async()=>{
  const time=clock(),node=stage();
  node.style.setProperty('--arrival-progress','60%');
  let report,finish;
  const ready=holdDomainLoading({stage:node,tasks:[{label:'Page',run:tell=>new Promise(resolve=>{report=tell;finish=resolve;})}],...time});
  await time.advance(2200);
  report(.5,'Model');await time.advance(100);
  assert.equal(progressOf(node),80);
  const bar=node.querySelector('.domain-arrival__progress');
  assert.equal(bar.getAttribute('role'),'progressbar');
  assert.equal(bar.getAttribute('aria-valuenow'),'80');
  assert.equal(statusOf(node),'Model');
  report(.2);report(NaN);await time.advance(100);assert.equal(progressOf(node),80);
  report(1);await time.advance(100);assert.ok(progressOf(node)<100);
  finish();await time.advance(120);assert.equal((await ready).complete,true);
  assert.equal(bar.getAttribute('aria-valuenow'),'100');
  report(.7,'Late');assert.equal(statusOf(node),DOMAIN_LOADING_WORDS.ko.ready);
});

test('a rejected first view does not announce success and pagehide releases a pending hold',async()=>{
  const time=clock(),node=stage(),events=new Map();
  const ready=holdDomainLoading({stage:node,tasks:[{label:'Model',run:async()=>{throw Error('offline');}}],...time});
  await time.advance(2100);assert.equal((await ready).complete,false);
  assert.ok(progressOf(node)<100);assert.notEqual(statusOf(node),DOMAIN_LOADING_WORDS.ko.ready);
  node.ownerDocument={defaultView:{
    addEventListener(type,fn){events.set(type,fn);},removeEventListener(type){events.delete(type);},
  }};
  let ended;
  const wait=holdDomainLoading({stage:node,tasks:[{label:'Map',run:()=>new Promise(()=>{})}],...time}).then(v=>{ended=v;});
  await time.advance(200);events.get('pagehide')();await settle();
  assert.equal(ended?.complete,false);assert.equal(time.timers.length,0);assert.equal(events.size,0);
  await wait;
});
const statusOf=node=>node.querySelector('.domain-arrival__status').textContent;

test('a domain prepares the pages its ready modes open, and its own data',async()=>{
  assert.deepEqual(domainModes(catalog,'uam'),['vertiport','routes','operations'],'only ready modes of ready solutions');
  assert.deepEqual(domainModes(catalog,'satellite'),['orbit_design','sdc_operations','sdc_sync'],'a solution waiting for its link opens too; each page once');
  assert.deepEqual(domainModes(null,'uam'),[]);
  const loaded=[];
  const modules={vertiport:async()=>loaded.push('vertiport'),routes:async()=>loaded.push('routes'),orbit_design:async()=>loaded.push('orbit')};
  const extras={uam:{map:async()=>loaded.push('cities')},satellite:{space:async()=>loaded.push('space')}};
  const words=DOMAIN_LOADING_WORDS.ko;
  const uam=domainTasks('uam',{catalog,modules,extras,words});
  assert.deepEqual(uam.map(task=>task.label),[words.pages,words.map],'the main map opens without a page of its own');
  await Promise.all(uam.map(task=>task.run()));
  assert.deepEqual(loaded.sort(),['cities','routes','vertiport']);
  assert.deepEqual(domainTasks('satellite',{catalog,modules,extras,words}).map(task=>task.label),[words.pages,words.space]);
  assert.deepEqual(domainTasks('unavailable',{catalog,modules,extras,words}),[],'nothing to prepare: the screen only stands its time');
  assert.equal(DOMAIN_LOADING_WORDS.en.space,'Preparing the Earth and sky');
});

test('the screen stands two seconds even when everything is ready at once, its line filling with the time',async()=>{
  const time=clock(),node=stage();let resolved=null;
  void holdDomainLoading({stage:node,tasks:[{label:'작업 화면 불러오는 중',run:async()=>{}}],...time}).then(value=>{resolved=value;});
  await time.advance(1000);
  assert.equal(resolved,null,'one second in, the screen still stands');
  assert.ok(progressOf(node)>=45&&progressOf(node)<=55,`half the time, half the line (${progressOf(node)})`);
  assert.equal(statusOf(node),'작업 화면 불러오는 중','the work is done, but the words wait for the line');
  await time.advance(1000);
  assert.deepEqual(resolved,{complete:true,elapsed:DOMAIN_LOADING_MS});
  assert.equal(progressOf(node),100);assert.equal(statusOf(node),'준비 완료');
  const empty=stage();void holdDomainLoading({stage:empty,tasks:[],...time});await time.advance(100);
  assert.equal(statusOf(empty),'준비 중','nothing to prepare: the screen says it is getting ready');
});

test('a domain announces its progress and releases the page listener after loading',async()=>{
  const time=clock(),node=stage(),events=new Map();
  node.ownerDocument={defaultView:{
    addEventListener(type,fn){events.set(type,fn);},
    removeEventListener(type,fn){if(events.get(type)===fn)events.delete(type);},
  }};
  const ready=holdDomainLoading({stage:node,...time});
  const status=node.querySelector('.domain-arrival__status');
  assert.equal(node.getAttribute('aria-hidden'),null);
  assert.equal(status.getAttribute('role'),'status');
  assert.equal(status.getAttribute('aria-atomic'),'true');
  assert.ok(events.has('pagehide'));
  await time.advance(DOMAIN_LOADING_MS);await ready;
  assert.equal(events.size,0);
});

test('slow work holds the screen past two seconds, saying what it is doing',async()=>{
  const time=clock(),node=stage();let resolved=null,finish;
  const tasks=[{label:'작업 화면 불러오는 중',run:async()=>{}},{label:'지구와 별 영상 준비 중',run:()=>new Promise(resolve=>{finish=resolve;})}];
  void holdDomainLoading({stage:node,tasks,...time}).then(value=>{resolved=value;});
  await time.advance(3000);
  assert.equal(resolved,null);
  assert.equal(statusOf(node),'지구와 별 영상 준비 중');
  assert.equal(progressOf(node),50,'one of two done: the line waits at half');
  finish();await time.advance(200);
  assert.equal(resolved.complete,true);assert.ok(resolved.elapsed>=3000&&resolved.elapsed<=3200);
});

test('work past the patience does not keep the screen, and a failed task does not stop it',async()=>{
  const time=clock(),node=stage();let resolved=null;
  const tasks=[{label:'a',run:()=>new Promise(()=>{})},{label:'b',run:async()=>{throw new Error('offline');}}];
  void holdDomainLoading({stage:node,tasks,...time}).then(value=>{resolved=value;});
  await time.advance(DOMAIN_LOADING_PATIENCE_MS-100);
  assert.equal(resolved,null);
  await time.advance(200);
  assert.equal(resolved.complete,false,'it gives way and the work carries on behind');
});

test('the line never goes back: after a reload it fills on from where the arrival shows it',async()=>{
  const time=clock(10000),node=stage();node.style.setProperty('--arrival-progress','80%');
  let resolved=null;
  void holdDomainLoading({stage:node,tasks:[{label:'a',run:async()=>{}}],since:9500,...time}).then(value=>{resolved=value;});
  await time.advance(100);
  assert.ok(progressOf(node)>=80,'never below what was shown');
  await time.advance(1500);
  assert.equal(resolved.elapsed,2000,'two seconds counted from the press, not from this page');
});

test('after a change of domain the arrival keeps the press time and stops following the start screen',()=>{
  const root=new FakeElement('div');const arrival=stage();arrival.dataset.arrivalPage='';arrival.dataset.arrivalAt='1700000000000';
  root.append(arrival);
  let disconnected=0;
  const document={querySelector:selector=>selector.includes('data-arrival-page')?arrival:null,getElementById:()=>null};
  const transitions=new HomeTransitions({document,style:async()=>{},Observer:class{observe(){}disconnect(){disconnected++;}}});
  assert.equal(transitions.since,1700000000000);
  assert.equal(transitions.keep(),arrival);assert.equal(disconnected,1);
  assert.equal(transitions.arriving,true,'kept for the arrival move');
});

test('satellite preloads the catalogue and Earth pictures used by the globes',async()=>{
  const asked=[];
  const scene={
    loadStarCatalog:fetch=>fetch('/visualization/bright_star_catalog.json'),
    loadSpaceManifest:async()=>({schema:1,built:'B',sky:{faces:{px:'sky/px.webp',nx:'sky/nx.webp',py:'sky/py.webp',ny:'sky/ny.webp',pz:'sky/pz.webp',nz:'sky/nz.webp'}},
      lights:{image:'earth/lights.png'},clouds:{image:'earth/clouds.png'},
      day:{root:[2,1],levels:5,months:{'11':{tiles:'earth/day/11/{z}/{x}/{y}.webp',water:'earth/water/11.png'}}}}),
    nearestMonth:(available,month)=>available.includes(month)?month:available[0],
    monthOf:()=>'11',
    builtAssetUrl:(manifest,path)=>`/space-assets/${path}?v=${manifest.built}`,
  };
  const count=await preloadSpaceAssets({loadScene:async()=>scene,fetch:async url=>{asked.push(url);return {ok:true,arrayBuffer:async()=>new ArrayBuffer(0)};}});
  assert.equal(count,1+2+1+2+8,'one catalogue, lights, clouds, water, two levels of day tiles');
  assert.ok(asked.includes('/visualization/bright_star_catalog.json'));
  assert.ok(!asked.some(url=>url.includes('/sky/')));
  assert.ok(asked.includes('/space-assets/earth/day/11/1/3/1.webp?v=B'));
  assert.equal(await preloadSpaceAssets({loadScene:async()=>({...scene,loadSpaceManifest:async()=>null}),fetch:async()=>{throw new Error();}}),0);
});
