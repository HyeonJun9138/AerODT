import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {VertiportWorld} from '../../../visualization/web/vertiport_world.js';

test('a dormant first view remembers the place-name preference without contacting the provider',async()=>{
  const calls=[];
  const globe={resting:true,placeLabels:{setEnabled:value=>calls.push(value)}};
  LiveGlobe.prototype.setPlaceNamesEnabled.call(globe,true);
  LiveGlobe.prototype.setPlaceNamesEnabled.call(globe,false);
  assert.deepEqual(calls,[]);
  globe.resting=false;
  // With no remote provider available the imagery fallback must still respect this preference.
  await LiveGlobe.prototype.imagery.call(Object.assign(globe,{C:{},onWarning:()=>{}}));
  assert.deepEqual(calls,[false]);
});

test('a studio with its own drawing or Cesium scene keeps the live map asleep until it is selected',async()=>{
 const {parseRoute,requiresSharedGlobe}=await import('../../../platform/web/shell/route.js');
 for(const name of ['uam/design_analysis/vertiport','uam/design_analysis/routes','uam/design_analysis/psu',
     'satellite/orbit_sim/orbit','satellite/orbit_sim/scenario','satellite/orbit_sim/operations','satellite/orbit_sim/isdc_concept',
     'satellite/satellite_twin/sync','satellite/satellite_twin/hybrid','satellite/satellite/viewer'])
   assert.equal(requiresSharedGlobe(parseRoute('#/'+name)),false,name);
 for(const name of ['uam','uam/design_analysis','uam/design_analysis/operations','satellite','satellite/satellite_observation',
     'satellite/satellite_observation/live','satellite/satellite_observation/analysis'])
   assert.equal(requiresSharedGlobe(parseRoute('#/'+name)),true,name);
});

test('operations links prepare a single camera with the fleet, satellite skips preloading AAM facilities',async()=>{
 const {parseRoute,opensOperationsMap}=await import('../../../platform/web/shell/route.js');
 for(const name of ['operations','operations/multi','operations/analysis','operations_watch'])
   assert.equal(opensOperationsMap(parseRoute('#/uam/design_analysis/'+name)),true,name);
 for(const name of ['home','uam/flight_map/plan','satellite/satellite_observation','uam/design_analysis/vertiport'])
   assert.equal(opensOperationsMap(parseRoute('#/'+name)),false,name);
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 assert.match(app,/const deferGlobe=!requiresSharedGlobe\(startRoute\)\|\|opensOperationsMap\(startRoute\)/);
 assert.match(app,/if\(!handheld\(\).*startRoute\.domain!=='satellite'.*globe\.warmUpShaders/);
 assert.ok(app.indexOf('await home.load();')<app.indexOf('bootFinished=true;',app.indexOf('const ensureSharedMap=')));
});

test('the first watch overview does not visit the close-up deck, but still grades the display and checks the ground',()=>{
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 const boot=app.slice(app.indexOf('const ensureSharedMap='),app.indexOf('const mapRest=new MapRest('));
 assert.match(app,/const watchBoot=operationsBoot&&firstMap\.item==='operations_watch';/);
 assert.match(boot,/!watchBoot\)await globe\.warmUpShaders\(mapPass\);/);
 assert.match(app,/if\(mapOpening\)hearMap\('preview',\{pending:'drawing',ready,total\}\)/);
 assert.match(boot,/await displayQuality\.calibrate[\s\S]*globe\.waitForDeckTerrain\(\)/);
});

test('satellite monitoring opens above Earth before any local imagery or shaders are prepared',()=>{
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 const first=app.indexOf('if(spaceBoot)earthView(globe);');
 assert.ok(first>app.indexOf('const globe=new LiveGlobe(')&&first<app.indexOf('sceneLookControl.attach('));
 assert.ok(first<app.indexOf('await prepareImagery();'));
 assert.ok(app.includes("const spaceBoot=firstMap.domain==='satellite'&&requiresSharedGlobe(firstMap);"));
 assert.ok(app.includes('(!activeDomain&&spaceBoot)'));
});

test('home and independent studios defer the hidden map, but the first map is prepared under cover',()=>{
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 assert.ok(app.includes('const deferGlobe=!requiresSharedGlobe(startRoute)')&&app.includes('const startRoute=parseRoute(location.hash);'));
 const boot=app.slice(app.indexOf('const ensureSharedMap='),app.indexOf('const mapRest=new MapRest('));
 assert.ok(boot.includes('if(!deferGlobe)await ensureSharedMap()'));
 assert.match(boot,/if\(deferGlobe&&operationsMap\.active\)\{[\s\S]*?return globe\.waitForDeckTerrain\(\);/);
 const activate=app.slice(app.indexOf('const activateDomain=async'),app.indexOf('let entered=false'));
 assert.match(activate,/mapRest\.hold\(\)[\s\S]*coverDomain\(\)[\s\S]*await ensureSharedMap\(\)[\s\S]*activeDomain=id/);
 assert.ok(activate.includes('hideDomainReveal();throw error'));
 assert.match(app,/await activateDomain\(domain\)[\s\S]*?await globe\.waitForInitialView\(\{[^}]*includeFleet:true/);
});

globalThis.requestAnimationFrame??=callback=>setTimeout(()=>callback(performance.now()),0);
// A map opened from the home page: what it asks of the globe, in which order.
function opening(over={}){
 const asked=[];
 const g=Object.assign(Object.create(LiveGlobe.prototype),{onWarning(){asked.push('warned');},
  reset(immediate){asked.push(`reset ${immediate}`);},waitForInitialView:async options=>{asked.push(`waited ${options.timeoutMs}`);},
  is2D:()=>false,groundDrawn:()=>true,opening:{stage(){asked.push('staged');},play(){asked.push('played');}}},over);
 return {g,asked};
}
test('the map from the home page is whole and staged before the page over it goes, and plays only then',async()=>{
 let release;const gate=new Promise(r=>release=r),{g,asked}=opening();
 const entered=LiveGlobe.prototype.entry.call(g,{beforeReveal:()=>{asked.push('ready');return gate;}});
 for(let k=0;k<50&&!asked.includes('ready');k++)await new Promise(r=>setTimeout(r,10));
 assert.deepEqual(asked,['reset true','waited 12000','reset true','staged','waited 2500','ready']);
 release();await entered;assert.equal(asked.at(-1),'played');
 const calm=opening();await LiveGlobe.prototype.entry.call(calm.g,{reducedMotion:true});
 assert.ok(!calm.asked.includes('staged'),'reduced motion: the finished picture only');
});
test('slow tiles let the map open with a word about it, but a rendering failure stops it',async()=>{
 const late=Object.assign(new Error('초기 지도 준비 시간 초과'),{name:'TimeoutError'});
 const slow=opening({waitForInitialView:()=>Promise.reject(late)});
 await LiveGlobe.prototype.entry.call(slow.g);assert.ok(slow.asked.includes('warned')&&slow.asked.includes('played'));
 const limits=[],bare=opening({groundDrawn:()=>false,waitForInitialView:({timeoutMs})=>{limits.push(timeoutMs);return Promise.reject(late);}});
 await LiveGlobe.prototype.entry.call(bare.g);assert.deepEqual(limits,[12000,2500,8000],'missing ground is waited for longer than detail');
 const broken=opening({waitForInitialView:()=>Promise.reject(new Error('지구 렌더링에 실패했습니다.'))});
 await assert.rejects(LiveGlobe.prototype.entry.call(broken.g),/렌더링/);assert.ok(!broken.asked.includes('played'));
});
test('the camera coming to rest is no hand: the drawing buffer keeps its size and no trial is judged by it',()=>{
 const source=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8'),frame=source.slice(source.indexOf('\n  frame() {'));
 assert.match(frame,/enabled:!this\.transitioning&&!this\.recorder&&!this\.entryActive&&!this\.opening\?\.settling\}\)/);
 assert.match(frame,/scripted:Boolean\(this\.travelling\|\|this\.entryActive\|\|this\.opening\?\.settling\|\|/);
});

test('fade hook is registered before Cesium installs its entity visualizer tick',()=>{
 const source=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 assert.ok(source.indexOf('this.removeAnnotationTick=clock.onTick.addEventListener')<source.indexOf('this.viewer = new C.Viewer'));
 assert.match(source,/clockViewModel:this\.annotationClock/);
 assert.match(source,/this\.removeAnnotationTick\?\.\(\);this\.annotationClock\?\.destroy\(\)/);
});

const portsWith=routes=>Object.assign(Object.create(VertiportWorld.prototype),{routes,scene:{},scaleRoutes(){}});
test('initial network waits for port heights and superseded networks never draw',async()=>{
 let ready;const calls=[];
 const g={portsReady:new Promise(r=>ready=r),vertiports:portsWith({async show(network){calls.push(network);}}),
  viewer:{scene:{requestRender(){}},isDestroyed:()=>false},updateGroundScale(){}};
 const first=LiveGlobe.prototype.showRoutes.call(g,'old');
 const second=LiveGlobe.prototype.showRoutes.call(g,'new');
 await Promise.resolve();assert.deepEqual(calls,[]);
 ready();await Promise.all([first,second]);assert.deepEqual(calls,['new']);
});
test('setting a catalogue only configures live assets; it does not preload intro GLBs',()=>{
 let received;
 const g={entityScene:{setAssets(catalog){received=catalog;}}},catalog={schema_version:1,assets:[]};
 LiveGlobe.prototype.setAssets.call(g,catalog);assert.equal(received,catalog);
 assert.deepEqual(Object.keys(g),['entityScene']);
});
test('the app no longer blocks startup on intro models or exposes an intro-model badge',()=>{
 const read=name=>readFileSync(new URL(`../../../${name}`,import.meta.url),'utf8');
 const app=read('platform/web/app.js'),globe=read('visualization/web/globe.js');
 const html=read('platform/web/index.html');
 assert.doesNotMatch(app+globe,/entryFlyby|EntryFlyby|entry_flyby|onWarmup|도입부 3D 모델|prepareEntry|entryGroundHeight/);
 assert.doesNotMatch(html,/entry-cinematic|연출용 모델/);
 const assetsBranch=app.slice(app.indexOf("if(results[0].status"),app.indexOf("if(results[1].status"));
 assert.doesNotMatch(assetsBranch,/throw new Error/);
 assert.match(assetsBranch,/report\('assets'/);assert.match(assetsBranch,/warning\(/);
});

test('a route survey is discarded if the terrain provider changes before decks settle',async()=>{
 const used=[],network={nodes:[]},routes={measureHeights:async()=>[18],show:async(n,s,opts)=>used.push(opts?.heights)};
 const g={portsReady:Promise.resolve(),routeLayer:routes,vertiports:portsWith(routes),
  viewer:{terrainProvider:{},scene:{requestRender(){}},isDestroyed:()=>false},updateGroundScale(){}};
 const prepared=LiveGlobe.prototype.prepareRouteHeights.call(g,network);
 await LiveGlobe.prototype.showRoutes.call(g,network,null,prepared);
 g.viewer.terrainProvider={};
 await LiveGlobe.prototype.showRoutes.call(g,network,null,prepared);
 assert.deepEqual(used,[[18],undefined]);
});
