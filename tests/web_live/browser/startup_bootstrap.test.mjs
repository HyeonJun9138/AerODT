import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {browserResourceFile,browserResourceUrl} from './web_resource_paths.mjs';
const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
const source=html.match(/<script type="module" id="app-bootstrap">([\s\S]*?)<\/script>/)[1];

test('the dashboard preloads the exact module it will import, only in the globe branch',()=>{
  const entry=source.match(/: '(\/static\/app\.js[^']*)'/)[1];
  const hint=`<link rel="modulepreload" href="${entry}">`;
  const group=html.match(/<template id="globe-preloads">([\s\S]*?)<\/template>/)[1];
  assert.ok(group.includes(hint));
  assert.equal(html.split(hint).length,2);
  const code=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const [hash,studio] of [['#/aircraft',undefined],['#/aam',undefined],['#/uam/design_analysis/infrastructure','comm'],
      ['#/uam/flight_lab',undefined],['#/uam/flight_lab/tunnel','flight_lab'],['#/uam/flight_lab/thrust','flight_lab']]){
    const dataset={},hints=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',code)(document,{hash});
    assert.equal(dataset.startStudio,studio,hash);
    assert.deepEqual(hints,studio?[]:['globe-preloads'],hash);
  }
});

test('orbit studies own their scene, while live monitoring, equipment and research keep their usual host',()=>{
  const choose=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const name of ['orbit_sim/orbit','orbit_sim/operations','orbit_sim/scenario/','satellite_observation',
    'orbit_sim/isdc_concept','satellite_twin/sync','satellite_twin/hybrid','orbit_sim/operations/extra']){
    const hash='#/satellite/'+name,dataset={},hints=[],requests=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',choose)(document,{hash});
    new Function('load','document','location','setTimeout','clearTimeout',source.replace('import(','load('))(
      async entry=>requests.push(entry),document,{hash},()=>0,()=>{});
    const own=['orbit_sim/orbit','orbit_sim/operations','orbit_sim/scenario/'].includes(name);
    assert.equal(hints.includes('globe-preloads'),!own,hash);
    assert.deepEqual(requests,[own?'/static/shell/studio_entry.js':'/static/app.js']);
    if(own)assert.equal(dataset.startStudio,'orbit');
  }
});

test('a direct AAM drawing starts with the study frame, leaving operations on the full host',()=>{
  const choose=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const name of ['vertiport','routes/','psu','operations','operations_watch']){
    const hash='#/uam/design_analysis/'+name,dataset={},hints=[],requests=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',choose)(document,{hash});
    new Function('load','document','location','setTimeout','clearTimeout',source.replace('import(','load('))(
      async entry=>requests.push(entry),document,{hash},()=>0,()=>{});
    const full=name.startsWith('operations');
    assert.equal(hints.includes('globe-preloads'),full,hash);
    assert.deepEqual(requests,[full?'/static/app.js':'/static/shell/studio_entry.js']);
    if(!full)assert.equal(dataset.startStudio,'studies');
  }
});

test('an AAM mission starts with the planner alone and the map still opens directly for a flight',()=>{
  const code=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const [hash,plan] of [['#/uam/flight_map/plan',true],['#/uam/flight_map/plan/',true],['#/uam/flight_map/flight',false]]){
    const hints=[],dataset={},requests=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',code)(document,{hash});
    new Function('load','document','location','setTimeout','clearTimeout',source.replace('import(','load('))(
      async entry=>requests.push(entry),document,{hash},()=>0,()=>{});
    assert.equal(hints.includes('globe-preloads'),!plan,hash);
    assert.deepEqual(requests,[plan?'/static/shell/studio_entry.js':'/static/app.js']);
  }
});

test('a Cinema bookmark gets the same gallery and picker without launching the map or the flight panels',()=>{
  const code=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const hash of ['#/cinema','#/library/cinema','#/library/cinema/viewer/']){
    const hints=[],dataset={},requests=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',code)(document,{hash});
    new Function('load','document','location','setTimeout','clearTimeout',source.replace('import(','load('))(
      async entry=>requests.push(entry),document,{hash},()=>0,()=>{});
    assert.equal(dataset.startStudio,'cinema');
    assert.ok(!hints.includes('globe-preloads'));
    assert.ok(hints.includes('home-preloads'));
    assert.deepEqual(requests,['/static/shell/home_entry.js']);
  }
});

test('opening the picker never starts the globe or the studios before a choice',async()=>{
  const code=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const hash of ['','#/','#/home','#/home/']){
    const hints=[],dataset={},requests=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',code)(document,{hash});
    new Function('load','document','location','setTimeout','clearTimeout',source.replace('import(','load('))(
      async entry=>requests.push(entry),document,{hash},()=>0,()=>{});
    assert.ok(!hints.includes('globe-preloads'),hash||'initial address');
    assert.deepEqual(requests,['/static/shell/home_entry.js']);
  }
});

// Each URL is a separate ES module instance, including its query string.
// Follow just static same-origin imports of the page. Workers have their own module map.
test('each shared module in the initial dashboard graph has a single browser URL',()=>{
  const imports=new Map(),queue=[new URL('https://example.invalid/static/app.js')];
  for(const url of queue){
    if(url.origin!==queue[0].origin||/\/vendor\//.test(url.pathname))continue;
    const file=browserResourceFile(url.pathname);
    assert.ok(file,'unmounted browser module '+url.pathname);
    const previous=imports.get(url.pathname);
    if(previous){
      assert.equal(url.href,previous,'different URLs would fetch and evaluate '+url.pathname+' twice');
      continue;
    }
    imports.set(url.pathname,url.href);
    const code=readFileSync(file,'utf8');
    for(const [,ref] of code.matchAll(/^(?:import|export)\s+(?!\()(?:(?:[^;'"()]*?\s+from)\s*)?['"]([./][^'"]+\.js(?:\?[^'"]*)?)['"]/gm)){
      queue.push(browserResourceUrl(ref,url));
    }
  }
  assert.ok(imports.has('/visualization/globe.js'));
  assert.ok(imports.has('/visualization/vertiport_layer.js'));
});

function setup(lang='ko',Observer){
  let timeout,success,failure,cleared=0,reloads=0;
  const elements={loading:{hidden:false,dataset:{phase:'loading'},setAttribute(){}},
    'loading-progress':{value:0,getAttribute(){return String(this.value);}},'loading-step':{},retry:{hidden:true}};
  new Function('load','document','location','console','setTimeout','clearTimeout','PerformanceObserver',source.replace('import(','load('))(
    ()=>new Promise((resolve,reject)=>{success=resolve;failure=reject;}),{documentElement:{lang,dataset:{}},getElementById:id=>elements[id]},
    {origin:'https://app.local',reload(){reloads++;}},{error(){}},fn=>{timeout=fn;return 1;},()=>{cleared++;},Observer);
  return {elements,delay:()=>timeout(),success,failure,state:()=>({cleared,reloads})};
}

test('a map opened after the mission editor counts only the new files, and discards its own stall timer',async()=>{
  let watch,receive;
  const buffered=[];
  class Observer {
    constructor(fn){receive=fn;}
    observe(options){buffered.push(options.buffered);}
    disconnect(){}
  }
  const h=setup('ko',Observer);
  h.success({watchWorkspaceStart:fn=>{watch=fn;}});
  await Promise.resolve();
  assert.equal(typeof watch,'function');
  const done=watch();
  receive({getEntries:()=>[{name:'https://app.local/static/flight.js',responseEnd:5000,decodedBodySize:50}]});
  assert.deepEqual(buffered,[true,false]);
  assert.match(h.elements['loading-step'].textContent,/1개/);
  done();assert.equal(h.state().cleared,2);
});

test('early loader counts only completed local scripts and gives up the line when the workspace takes over',async()=>{
  let receive,stopped=0;
  class Observer {
    constructor(tell){receive=tell;}
    observe(options){assert.deepEqual(options,{type:'resource',buffered:true});}
    disconnect(){stopped++;}
  }
  const h=setup('en',Observer);
  const row={name:'https://app.local/static/ui.js?h=abc',responseEnd:1200,decodedBodySize:800};
  const send=(...rows)=>receive({getEntries:()=>rows});
  send(row,{...row,name:'https://app.local/static/b.js'},{...row,name:'https://app.local/static/x.css'},
    {...row,decodedBodySize:0},{...row,responseStatus:404},{...row,name:'https://app.local.example/a.js'});
  assert.match(h.elements['loading-step'].textContent,/2 files/);
  h.delay();assert.equal(h.elements.retry.hidden,true,'new downloads keep the connection active');
  h.delay();assert.equal(h.elements.retry.hidden,false);
  assert.equal(stopped,1);
  h.success();await Promise.resolve();
  assert.equal(stopped,1);
  const other=setup('ko',Observer);
  send(row);assert.match(other.elements['loading-step'].textContent,/1개/);
  other.elements['loading-progress'].value=7;
  send({...row,responseEnd:2500});assert.equal(stopped,2);
  assert.match(other.elements['loading-step'].textContent,/1개/);
});

test('a stalled module request offers retry without rejecting a late successful startup',async()=>{
  const h=setup();h.delay();
  assert.equal(h.elements.retry.hidden,false);assert.equal(h.elements.loading.dataset.phase,'loading');
  assert.match(h.elements['loading-step'].textContent,/연결 지연/);
  h.elements.retry.onclick();assert.equal(h.state().reloads,1);
  h.success();await Promise.resolve();assert.equal(h.state().cleared,1);
  assert.equal(h.elements.loading.dataset.phase,'loading','the live loader retains ownership');
});

test('the module watchdog cannot replace working progress, a handover or a render error',()=>{
  for(const phase of ['ready','leaving','error']){
    const h=setup();h.elements.loading.dataset.phase=phase;h.delay();
    assert.equal(h.elements.retry.hidden,true);assert.equal(h.elements.loading.dataset.phase,phase);
  }
  const h=setup();h.elements['loading-progress'].value=15;h.delay();assert.equal(h.elements.retry.hidden,true);
});

test('a stalled workspace connection can be retried even after the first step completed',()=>{
  const h=setup();h.elements['loading-progress'].value=25;
  h.delay();assert.equal(h.elements.retry.hidden,true);
  h.delay();assert.equal(h.elements.retry.hidden,false);
  h.elements.retry.onclick();assert.equal(h.state().reloads,1);
  const waiting=setup();
  waiting.elements.loading.dataset.awaitingInput='true';
  waiting.delay();assert.equal(waiting.elements.retry.hidden,true);
});

test('the delay notice and a later failure use the selected language and keep retry available',async()=>{
  const h=setup('en');
  h.delay();
  assert.match(h.elements['loading-step'].textContent,/Connection delayed/);
  h.failure(new Error('download failed'));await Promise.resolve();
  assert.match(h.elements['loading-step'].textContent,/Could not load/);
  assert.equal(h.elements.retry.textContent,'Retry');
  h.elements.retry.onclick();assert.equal(h.state().reloads,1);
});

test('a failed module graph cancels the pending watchdog and shows the retry action',async()=>{
  const h=setup();h.failure(new Error('download failed'));await Promise.resolve();
  assert.equal(h.state().cleared,1);assert.equal(h.elements.loading.dataset.phase,'error');
  assert.equal(h.elements.retry.hidden,false);
});

test('the external widget CSS is preloaded without blocking the local loading surface',()=>{
  assert.match(html,/<link rel="preload" as="style" href="https:\/\/cesium.com[^\"]+widgets.css">/);
  assert.doesNotMatch(html,/<link rel="stylesheet"[^>]*href="https:[^>]*widgets.css/);
});

test('every inline startup script is syntactically complete in the delivered HTML',()=>{
  const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(match=>! /\bsrc\s*=/.test(match[1]));
  assert.ok(scripts.length>=2);
  // An import map is data, not a script: it must be whole JSON.
  for(const [,attributes,body] of scripts)assert.doesNotThrow(()=>/type="importmap"/.test(attributes)?JSON.parse(body):new Function(body),`invalid inline script ${attributes}`);
});
