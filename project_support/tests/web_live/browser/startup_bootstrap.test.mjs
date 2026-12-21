import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../../../../user_application/web/index.html',import.meta.url),'utf8');
const source=html.match(/<script type="module" id="app-bootstrap">([\s\S]*?)<\/script>/)[1];

test('the dashboard preloads the exact module it will import, only in the globe branch',()=>{
  const entry=source.match(/: '(\/static\/app\.js[^']*)'/)[1];
  const hint=`<link rel="modulepreload" href="${entry}">`;
  const group=html.match(/<template id="globe-preloads">([\s\S]*?)<\/template>/)[1];
  assert.ok(group.includes(hint));
  assert.equal(html.split(hint).length,2);
  const code=html.match(/<\/template>\s*<script>([^<]*?globe-preloads[\s\S]*?)<\/script>/)[1];
  for(const [hash,studio] of [['',undefined],['#/aircraft',undefined],['#/uam/design_analysis/infrastructure','comm'],
      ['#/uam/flight_lab','flight_lab'],['#/uam/flight_lab/tunnel','flight_lab'],['#/flight_lab','flight_lab']]){
    const dataset={},hints=[];
    const document={documentElement:{dataset},head:{append:e=>hints.push(e)},getElementById:id=>({content:id})};
    new Function('document','location',code)(document,{hash});
    assert.equal(dataset.startStudio,studio,hash);
    assert.deepEqual(hints,studio?[]:['globe-preloads'],hash);
  }
});

// Each URL is a separate ES module instance, including its query string.
// Follow just static same-origin imports of the page. Workers have their own module map.
test('each shared module in the initial dashboard graph has a single browser URL',()=>{
  const root=new URL('../../../../',import.meta.url);
  const folders={'/static/':'user_application/web/','/visualization/':'digital_twin/visualization/web/'};
  const imports=new Map(),queue=[new URL('https://example.invalid/static/app.js')];
  for(const url of queue){
    const prefix=Object.keys(folders).find(key=>url.pathname.startsWith(key));
    if(!prefix||url.origin!==queue[0].origin||/\/(?:vendor|mumt[^/]*|air_teaming)\//.test(url.pathname))continue;
    const previous=imports.get(url.pathname);
    if(previous){
      assert.equal(url.href,previous,'different URLs would fetch and evaluate '+url.pathname+' twice');
      continue;
    }
    imports.set(url.pathname,url.href);
    const file=new URL(folders[prefix]+url.pathname.slice(prefix.length),root);
    const code=readFileSync(file,'utf8');
    for(const [,ref] of code.matchAll(/^(?:import|export)\s+(?!\()(?:(?:[^;'"()]*?\s+from)\s*)?['"]([./][^'"]+\.js(?:\?[^'"]*)?)['"]/gm)){
      queue.push(new URL(ref,url));
    }
  }
  assert.ok(imports.has('/visualization/globe.js'));
  assert.ok(imports.has('/visualization/vertiport_layer.js'));
});

function setup(){
  let timeout,success,failure,cleared=0,reloads=0;
  const elements={loading:{hidden:false,dataset:{phase:'loading'},setAttribute(){}},
    'loading-progress':{value:0,getAttribute(){return String(this.value);}},'loading-step':{},retry:{hidden:true}};
  new Function('load','document','location','console','setTimeout','clearTimeout',source.replace('import(','load('))(
    ()=>new Promise((resolve,reject)=>{success=resolve;failure=reject;}),{getElementById:id=>elements[id]},
    {reload(){reloads++;}},{error(){}},fn=>{timeout=fn;return 1;},()=>{cleared++;});
  return {elements,delay:()=>timeout(),success,failure,state:()=>({cleared,reloads})};
}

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
