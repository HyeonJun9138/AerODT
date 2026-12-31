import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startStartupResources,loadStartupEngine} from '../../../platform/web/startup_resources.js';

test('initial API requests start while the renderer is still downloading',async()=>{
  const calls=[];let ready;
  const controller=new AbortController();
  const resources=startStartupResources({signal:controller.signal,
    loadEngine:({signal})=>{assert.equal(signal,controller.signal);calls.push('engine');return new Promise(r=>ready=r);},
    loadJSON:async(url,{signal})=>{assert.equal(signal,controller.signal);calls.push(url);return url;}});
  const result=await resources.data;
  assert.deepEqual(calls,['engine','/api/visual-assets','/api/live/snapshot?scope=none']);
  assert.ok(result.every(item=>item.status==='fulfilled'));
  ready();await resources.engine;
});

test('an unavailable catalogue does not discard live data or hide an engine failure',async()=>{
  const engineError=new Error('engine offline');
  const resources=startStartupResources({loadEngine:()=>{throw engineError;},
    loadJSON:url=>url.includes('visual-assets')?Promise.reject(new Error('catalogue offline')):{entities:[]}});
  const [catalogue,snapshot]=await resources.data;
  assert.equal(catalogue.status,'rejected');assert.equal(snapshot.status,'fulfilled');
  await assert.rejects(resources.engine,error=>error===engineError);
});

function harness(){
  let timer,cleared=0,appended=0,removed=0;
  const script={remove(){removed++;}},scope={},controller=new AbortController();
  const document={createElement:()=>script,head:{append(){appended++;}}};
  const start=()=>loadStartupEngine({document,scope,signal:controller.signal,
    setTimer:fn=>{timer=fn;return 1;},clearTimer:()=>{cleared++;}});
  return {script,scope,controller,start,timeout:()=>timer(),state:()=>({cleared,appended,removed})};
}

test('Cesium material checks can run without advertising a worker canvas on WebKit',async()=>{
  const h=harness(),pending=h.start();
  h.scope.Cesium={VERSION:'1.143.0'};
  h.script.onload();await pending;
  assert.equal({} instanceof h.scope.OffscreenCanvas,false);
  assert.notEqual(typeof h.scope.OffscreenCanvas,'function');
  assert.equal(Object.keys(h.scope).includes('OffscreenCanvas'),false);
  const native=class Canvas{};
  h.scope.OffscreenCanvas=native;
  await h.start();
  assert.equal(h.scope.OffscreenCanvas,native);
  for(const version of ['1.143.0','1.144.0']){
    const next=harness();
    next.scope.Cesium={VERSION:version};
    await next.start();
    assert.equal(typeof next.scope.OffscreenCanvas,version==='1.143.0'?'object':'undefined');
  }
});

test('engine success cleans its callbacks and timeout before returning',async()=>{
  const h=harness(),pending=h.start();h.scope.Cesium={};h.script.onload();await pending;
  assert.equal(h.script.onload,null);assert.equal(h.script.onerror,null);
  assert.deepEqual(h.state(),{cleared:1,appended:1,removed:0});
  h.controller.abort();assert.equal(h.state().cleared,1);
});

test('timeout, abort and network errors clean up; late success cannot recover a failed load',async()=>{
  for(const reason of ['timeout','abort','network']){
    const h=harness(),pending=h.start(),late=h.script.onload;
    const rejected=assert.rejects(pending,{timeout:/엔진 연결 시간 초과/,abort:/취소/,network:/엔진 수신 실패/}[reason]);
    if(reason==='timeout')h.timeout();else if(reason==='abort')h.controller.abort();else h.script.onerror();
    await rejected;h.scope.Cesium={};late();
    assert.deepEqual(h.state(),{cleared:1,appended:1,removed:1});
    assert.equal(h.script.onload,null);assert.equal(h.script.onerror,null);
  }
});

test('an already aborted page never inserts an engine script',async()=>{
  const h=harness();h.controller.abort();await assert.rejects(h.start(),/취소/);
  assert.equal(h.state().appended,0);
});

test('a downloaded script without the engine global is reported as initialization failure',async()=>{
  const h=harness(),pending=h.start();h.script.onload();await assert.rejects(pending,/초기화/);
});

test('module download failure shows a working retry even before app.js runs',async()=>{
  const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
  const code=html.match(/<script type="module" id="app-bootstrap">([\s\S]*?)<\/script>/)[1];
  const elements={loading:{hidden:true,dataset:{},setAttribute(k,v){this[k]=v;}},'loading-step':{},retry:{hidden:true}};
  let reloads=0;
  new Function('load','document','location','console',code.replace('import(', 'load('))(
    ()=>Promise.reject(new Error('module missing')),{getElementById:id=>elements[id]},
    {reload(){reloads++;}},{error(){}});
  await Promise.resolve();
  assert.equal(elements.loading.hidden,false);assert.equal(elements.loading.dataset.phase,'error');
  assert.equal(elements.retry.hidden,false);elements.retry.onclick();assert.equal(reloads,1);
  assert.match(elements['loading-step'].textContent,/다시 시도/);
});

import {loadStartupStylesheet} from '../../../platform/web/startup_resources.js';

function stylesheetHarness({aborted=false,appendError}={}){
  let timer,cleared=0,appended=0,removed=0,created=0;
  const link={remove(){removed++;}},controller=new AbortController();
  if(aborted)controller.abort();
  const document={createElement(tag){assert.equal(tag,'link');created++;return link;},
    head:{append(value){assert.equal(value,link);if(appendError)throw appendError;appended++;}}};
  const start=()=>loadStartupStylesheet({document,signal:controller.signal,
    setTimer(fn,ms){assert.equal(ms,30000);timer=fn;return 1;},clearTimer:()=>{cleared++;}});
  return {link,controller,start,timeout:()=>timer(),state:()=>({cleared,appended,removed,created})};
}

test('the map reuses the satellite studio widget sheet only when it is already applied',async()=>{
  const url='https://example.org/widgets.css';
  const document={styleSheets:[{href:url,disabled:false}],createElement(){throw new Error('unexpected link');}};
  await loadStartupStylesheet({document,url});
  document.styleSheets[0].disabled=true;
  await assert.rejects(loadStartupStylesheet({document,url}),/unexpected link/);
  document.styleSheets=[{href:url+'?other',disabled:false}];
  await assert.rejects(loadStartupStylesheet({document,url}),/unexpected link/);
});

test('initial engine and widgets use one locally verified release, preserving explicit base overrides',async()=>{
  const base='/static/browser/cesium-1.143.0/',origin='http://localhost:18771',parts=[];
  const scope={};
  const document={baseURI:origin+'/',documentElement:{dataset:{cesiumRoot:base}},
    head:{append(element){parts.push(element);if(element.src)scope.Cesium={};element.onload();}},createElement:()=>({remove(){}})};
  await Promise.all([loadStartupEngine({document,scope}),loadStartupStylesheet({document})]);
  assert.equal(scope.CESIUM_BASE_URL,base);
  assert.equal(parts[0].src,base+'Cesium.js');
  assert.equal(parts[1].href,base+'Widgets/widgets.css');
  document.styleSheets=[{href:origin+parts[1].href,disabled:false}];
  await loadStartupStylesheet({document});
  assert.equal(parts.length,2);
  delete scope.Cesium;
  await loadStartupEngine({document,scope,baseUrl:'/comm-cesium/'});
  assert.equal(parts[2].src,'/comm-cesium/Cesium.js');
  document.documentElement.dataset.cesiumRoot='//elsewhere.test/';
  delete scope.Cesium;
  await loadStartupEngine({document,scope});
  assert.match(parts[3].src,/^https:\/\/cesium\.com\//);
});

test('stylesheet success retains applied CSS and releases callbacks, timeout and abort listener',async()=>{
  const h=stylesheetHarness(),pending=h.start();
  assert.equal(h.link.rel,'stylesheet');
  assert.equal(h.link.href,'https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/Widgets/widgets.css');
  const lateError=h.link.onerror;h.link.onload();await pending;
  assert.equal(h.link.onload,null);assert.equal(h.link.onerror,null);
  h.controller.abort();lateError();h.timeout();
  assert.deepEqual(h.state(),{cleared:1,appended:1,removed:0,created:1});
});

for(const reason of ['network','abort','timeout']){
  test(`stylesheet ${reason} failure removes the link; late onload cannot restore an abandoned boot`,async()=>{
    const h=stylesheetHarness(),pending=h.start(),lateLoad=h.link.onload;
    const expected={network:/스타일 수신 실패/,abort:/취소/,timeout:/스타일 연결 시간 초과/};
    const rejected=assert.rejects(pending,expected[reason]);
    if(reason==='network')h.link.onerror();else if(reason==='abort')h.controller.abort();else h.timeout();
    await rejected;lateLoad();h.controller.abort();h.timeout();
    assert.equal(h.link.onload,null);assert.equal(h.link.onerror,null);
    assert.deepEqual(h.state(),{cleared:1,appended:1,removed:1,created:1});
  });
}

test('an already aborted page creates no stylesheet or timer',async()=>{
  const h=stylesheetHarness({aborted:true});await assert.rejects(h.start(),/취소/);
  assert.deepEqual(h.state(),{cleared:0,appended:0,removed:0,created:0});
});

test('a stylesheet insertion error cleans its timer and leaves no late success path',async()=>{
  const error=new Error('head unavailable'),h=stylesheetHarness({appendError:error});
  await assert.rejects(h.start(),value=>value===error);
  assert.equal(h.link.onload,null);assert.equal(h.link.onerror,null);
  assert.deepEqual(h.state(),{cleared:1,appended:0,removed:1,created:1});
});

// What the page needs before its first line runs: every module app.js reaches by `import ... from`. The parts of AAM were
// not to make it heavier (docs/adr/20261226_aam_frame.md); before them it was 181 modules and 2,366,153 bytes.
// The one frame of 2026-12-30 (docs/adr/20261230_gui_v3.md) has more and smaller modules within the same bytes.
test('the start of the page is not heavier than before AAM had three parts, and the seat of the map comes beside the engine',()=>{
  const root=new URL('../../../',import.meta.url),seen=new Map(),open=['platform/web/app.js'];
  while(open.length){
    const path=open.pop();
    if(seen.has(path))continue;
    const text=readFileSync(new URL(path,root),'utf8');seen.set(path,Buffer.byteLength(text));
    for(const [,to] of text.matchAll(/(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?['"](\.{1,2}\/[^'"]+)['"]/g))
      open.push(new URL(to.split('?')[0],new URL(path,root)).href.slice(root.href.length));
  }
  assert.ok(seen.size>100&&seen.size<=210,seen.size+' modules');
  assert.ok([...seen.values()].reduce((sum,size)=>sum+size,0)<=2366153,'bytes');
  assert.ok(![...seen.keys()].some(path=>path.endsWith('/cockpit_view.js')));
  const app=readFileSync(new URL('platform/web/app.js',root),'utf8');
  assert.ok(app.indexOf("import('../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js')")<app.indexOf('await loadCesium()'));
  assert.ok(app.indexOf('await cockpitSeat')<app.indexOf('new CockpitView('));
});
