/**
 * Real-browser loading probe for the V-World precise 3D (facility_LOD4) buildings.
 *
 * node project_support/tools/web_visualization/vworld_building_load_check.mjs \
 *   --url http://127.0.0.1:8766/?diagnostics --label before [--root D:/AeroDT] \
 *   [--views jung,jung_turn,jung_back,yeouido] [--viewport 1700x1150] [--settle-ms 90000]
 *
 * Opens the served Live Twin page in a separate Chrome (Playwright), switches the
 * building provider to vworld_3d IN THAT TAB ONLY (no settings are written), and
 * for each camera view measures how long the tileset takes to settle, how many
 * tiles it requested/finished/evicted, where each relay request spent its time
 * (browser queue, server, transfer), how much main-thread time tile processing
 * and texture uploads took, and the frame intervals meanwhile. A screenshot is
 * kept per view. With --root the page's JS/CSS modules come from that source
 * tree, so two trees can be compared against the same server and cache state.
 *
 * Only GET/HEAD reach the server; every write is answered 204 locally.
 */
import {access,readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import os from 'node:os';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const DEFAULT_BROWSER='C:/Program Files/Google/Chrome/Application/chrome.exe';
// Oblique city views like the operator's: ~600 m up, looking 30-35 degrees down.
export const VIEWS={
  jung:{longitude:126.9895,latitude:37.5455,height:620,heading:0,pitch:-32},
  jung_turn:{longitude:126.9895,latitude:37.5455,height:620,heading:90,pitch:-32},
  jung_back:{longitude:126.9895,latitude:37.5455,height:620,heading:0,pitch:-32},
  yeouido:{longitude:126.9170,latitude:37.5160,height:620,heading:40,pitch:-32},
  yeouido_turn:{longitude:126.9170,latitude:37.5160,height:620,heading:130,pitch:-32},
  gangnam:{longitude:127.0280,latitude:37.4905,height:620,heading:20,pitch:-32},
  gangnam_turn:{longitude:127.0280,latitude:37.4905,height:620,heading:110,pitch:-32},
  jongno:{longitude:126.9870,latitude:37.5640,height:620,heading:340,pitch:-32},
  mapo:{longitude:126.9460,latitude:37.5480,height:620,heading:320,pitch:-32},
  euljiro:{longitude:126.9920,latitude:37.5620,height:600,heading:330,pitch:-30},
  euljiro_turn:{longitude:126.9920,latitude:37.5620,height:600,heading:60,pitch:-30},
  euljiro_back:{longitude:126.9920,latitude:37.5620,height:600,heading:330,pitch:-30},
  // Hyochang stadium from the south, the operator's side-by-side with V-World.
  hyochang:{longitude:126.9630,latitude:37.5300,height:950,heading:355,pitch:-32},
  hyochang_north:{longitude:126.9625,latitude:37.5430,height:420,heading:0,pitch:-35},
  cockpit_yongsan:{longitude:126.9700,latitude:37.5350,height:260,heading:0,pitch:-8},
  cockpit_jongno:{longitude:126.9850,latitude:37.5680,height:280,heading:90,pitch:-8},
};

function options(argv){
  const out={url:'http://127.0.0.1:8766/?diagnostics',root:null,label:'live',browser:DEFAULT_BROWSER,headless:true,output:null,
    views:['jung','jung_turn','jung_back','yeouido'],viewport:{width:1700,height:1150},settleMs:90000,quietMs:2000,startupMs:120000,playwright:null};
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(arg==='--headed'){out.headless=false;continue;}
    if(arg==='--help'||arg==='-h'){out.help=true;continue;}
    const key=arg.startsWith('--')?arg.slice(2):'',value=argv[++i];
    if(!key||value===undefined)throw new Error(`Unknown/incomplete option: ${arg}`);
    if(key==='url')out.url=value;
    else if(key==='root')out.root=path.resolve(value);
    else if(key==='label')out.label=value.replace(/[^\w.-]+/g,'_');
    else if(key==='browser')out.browser=value;
    else if(key==='output')out.output=path.resolve(value);
    else if(key==='views')out.views=value.split(',').map(s=>s.trim()).filter(Boolean);
    else if(key==='settle-ms')out.settleMs=Number(value);
    else if(key==='quiet-ms')out.quietMs=Number(value);
    else if(key==='startup-ms')out.startupMs=Number(value);
    else if(key==='playwright')out.playwright=value;
    else if(key==='viewport'){const [w,h]=value.split('x').map(Number);out.viewport={width:w,height:h};}
    // Runtime knobs applied in the tab before measuring, e.g. scheduler=6,budget=10
    else if(key==='cesium-file')out.cesiumFile=path.resolve(value);
    // Serve the page's 3D-tile relay requests from another relay (same path
    // and query), e.g. a stand-alone relay running changed server code.
    else if(key==='relay')out.relay=new URL(value).origin;
    else if(key==='verify-clipping'){out.verifyClipping=value!=='0';}
    // After the views: sway the heading around this view and count how often
    // the hybrid mask hands a near textured tile to the simple models.
    else if(key==='wiggle')out.wiggle=value;
    // After the views: every loaded tile whose region holds this lon,lat, with
    // Cesium's own verdicts (visited, selected, clipped, error, content state).
    else if(key==='inspect')out.inspect=value.split(',').map(Number);
    // After the views: yaw like a pilot turning (segments x degrees over
    // seconds, then a hold), recording every frame and what it spent.
    else if(key==='turn')out.turn=value;
    // A view of one's own: lon,lat,height,heading,pitch (named "custom").
    else if(key==='custom'){const [longitude,latitude,height,heading,pitch]=value.split(',').map(Number);VIEWS.custom={longitude,latitude,height,heading,pitch};}
    // After the views: the cockpit's external camera (SharedViewCamera) drawn
    // N times from a synthetic airframe at the view, timing each lens frame.
    else if(key==='lens')out.lens=Number(value);
    else if(key==='cpu-profile')out.cpuProfile=value.split(',').map(x=>x.trim()).filter(Boolean);
    // A Chrome trace of the turn (main-thread tasks, layout/paint, GC, GPU).
    else if(key==='trace-turn')out.traceTurn=value!=='0';
    // Sampled allocations of the turn, collected garbage included (who feeds the GC).
    else if(key==='heap-turn')out.heapTurn=value!=='0';
    // A script file evaluated in the page after the turn (experiments); its value is printed.
    else if(key==='eval-after')out.evalAfter=value;
    // Extra V8 flags for the page (e.g. --allow-natives-syntax for %GetOptimizationStatus).
    else if(key==='js-flags')out.jsFlags=value;
    // fetch: the probe fetches relay responses itself and hands them to the
    // page as same-origin responses (a worker's re-pointed fetch fails otherwise).
    else if(key==='relay-mode')out.relayMode=value;
    else if(key==='experiment')out.experiment=Object.fromEntries(value.split(',').map(kv=>kv.split('=')).map(([k,v])=>[k.trim(),Number(v)]));
    else throw new Error(`Unknown option: ${arg}`);
  }
  for(const v of out.views)if(!VIEWS[v])throw new Error(`Unknown view ${v}; choose from ${Object.keys(VIEWS).join(',')}`);
  const url=new URL(out.url);url.searchParams.set('diagnostics','');out.url=url.href;
  out.output??=path.join(ROOT,'data/workspace/performance',`vworld_building_load_${out.label}.json`);
  return out;
}
async function playwright(options){
  const modulePath=options.playwright??process.env.PLAYWRIGHT_MODULE_PATH??path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs');
  return import(path.isAbsolute(modulePath)?pathToFileURL(modulePath).href:modulePath);
}
const safeUrl=value=>{try{const u=new URL(value);return `${u.origin}${u.pathname}`;}catch{return String(value).split('?')[0];}};
async function save(output,result){
  await mkdir(path.dirname(output),{recursive:true});
  await writeFile(`${output}.tmp`,JSON.stringify(result,null,1)+'\n','utf8');await rename(`${output}.tmp`,output);
}

// Before any page script: long tasks and the WebGL calls that carry tile cost.
function initScript(){
  globalThis.__vwLongTasks=[];
  try{new PerformanceObserver(list=>{for(const e of list.getEntries())if(globalThis.__vwLongTasks.length<50000)globalThis.__vwLongTasks.push({t:e.startTime,d:e.duration});})
    .observe({type:'longtask',buffered:true});}catch{}
  try{performance.setResourceTimingBufferSize(200000);}catch{}
  const gl=globalThis.__vwGl={stats:{}};
  const WRAP=['texImage2D','texSubImage2D','compressedTexImage2D','compressedTexSubImage2D','texStorage2D','generateMipmap','bufferData','bufferSubData',
    'compileShader','linkProgram','getProgramParameter','readPixels'];
  const wrap=ctx=>{
    if(!ctx||ctx.__vwWrapped)return;ctx.__vwWrapped=true;
    {const link=ctx.linkProgram;ctx.linkProgram=function(program){
      try{const shaders=this.getAttachedShaders(program)??[];const sources=shaders.map(s=>this.getShaderSource(s)??'');
        const defines=sources.map(src=>src.split('\n').filter(l=>/^\s*#define\s/.test(l)).map(l=>l.trim().slice(8,60)).join('|'));
        const size=sources.map(src=>src.length);
        if((gl.links??=[]).length<400)gl.links.push({t:+performance.now().toFixed(1),size,defines,
          head:sources.map(src=>src.replace(/\s+/g,' ').slice(0,0))});}catch{}
      return link.call(this,program);};}
    for(const name of WRAP){
      const original=ctx[name];if(typeof original!=='function')continue;
      ctx[name]=function(...a){const t=performance.now();try{return original.apply(this,a);}finally{
        const ms=performance.now()-t,s=gl.stats[name]??={calls:0,totalMs:0,maxMs:0};s.calls++;s.totalMs+=ms;if(ms>s.maxMs)s.maxMs=ms;
        const f=gl.frame??={};f[name]=(f[name]??0)+ms;
        if(ms>8&&(gl.slow??=[]).length<200)gl.slow.push({t:+t.toFixed(1),name,ms:+ms.toFixed(1),pname:a[1],
          stack:String(new Error().stack).split('\n').slice(2,26).map(x=>x.trim().replace(/\(?https?:\/\/[^/]+\//,'(').slice(0,140))});}};
    }
  };
  // JS-level in-flight 3D tile requests (a slot is held until the load
  // event is handled, not merely until the bytes arrive).
  const xhr=globalThis.__vwXhr={inflight:0,sent:0,done:0,aborted:0};
  const open=XMLHttpRequest.prototype.open,send=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open=function(method,url,...rest){this.__vwTile=String(url).includes('/api/visualization/vworld/3d/');return open.call(this,method,url,...rest);};
  XMLHttpRequest.prototype.send=function(...a){
    if(this.__vwTile){xhr.inflight++;xhr.sent++;const sentAt=performance.now(),request=this;
      this.addEventListener('loadend',()=>{xhr.inflight--;xhr.done++;
        if((xhr.log??=[]).length<5000)xhr.log.push([sentAt,performance.now(),request.status,request.responseURL]);},{once:true});
      this.addEventListener('abort',()=>{xhr.aborted++;},{once:true});}
    return send.apply(this,a);};
  const original=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(type,...args){const ctx=original.call(this,type,...args);
    if(ctx&&(type==='webgl2'||type==='webgl'))wrap(ctx);return ctx;};
}

function rendererStartupReady(){
  const d=globalThis.aerodtDiagnostics,g=d?.globe,loading=globalThis.document?.getElementById('loading');
  return Boolean(d?.client&&g?.entityScene?.assets?.size&&loading?.hidden===true&&loading.dataset.phase==='leaving'
    &&g.entryAbort?.signal&&!g.entryAbort.signal.aborted&&g.entryActive===false&&!g.transitioning&&!globalThis.document.hidden);
}

// In the page. Switches the provider locally and records what the tileset does.
async function installLoadProbe(experiment={}){
  const d=globalThis.aerodtDiagnostics,g=d.globe,v=g.viewer,C=globalThis.Cesium;
  // live=1 keeps the live feed running (entities move, as on the operator's screen).
  if(!experiment.live)d.client?.setPaused?.(true);
  // Knobs first: re-installing the frame budget replaces Cesium3DTile.process,
  // so it must happen before this probe wraps that method.
  const applied={};
  const state={step:null,tiles:null,hooked:false,map4:null};
  const tracked=()=>state.map4??g.vworld3d?.tileset;
  if(Number.isFinite(experiment.scheduler)){
    const key=`${location.hostname}:${location.port||'80'}`;C.RequestScheduler.requestsByServer[key]=experiment.scheduler;applied.scheduler=experiment.scheduler;
  }
  if(Number.isFinite(experiment.range)||Number.isFinite(experiment.sse)){
    // Cap the textured range (rangeOverride, 500..4000 m) and/or pin its SSE.
    const m=await import('/visualization/building_streaming.js?v=20260913-focus-budget');
    const update=m.BuildingTileFocus.prototype.update;
    m.BuildingTileFocus.prototype.update=function(camera,options={}){
      if(!this.textured)return update.call(this,camera,options);
      if(Number.isFinite(experiment.sse)){this.extraError=0;this.slowSince=null;}
      const out=update.call(this,camera,Number.isFinite(experiment.range)?{...options,rangeOverride:experiment.range}:options);
      if(Number.isFinite(experiment.sse)&&this.tileset.maximumScreenSpaceError!==experiment.sse)this.tileset.maximumScreenSpaceError=experiment.sse;
      return out;};
    if(Number.isFinite(experiment.range))applied.range=experiment.range;
    if(Number.isFinite(experiment.sse))applied.sse=experiment.sse;
  }
  if(experiment.nobc){
    // A page without S3TC (or talking to an older relay): the WebP facades.
    Object.defineProperty(v.scene.context,'s3tc',{configurable:true,get:()=>false});applied.nobc=1;
  }
  if(experiment.lodlock){
    // Hold the textured tileset's frame-time LOD escalation at zero (the
    // memory floor and motion relaxation still apply).
    const m=await import('/visualization/building_streaming.js?v=20260913-focus-budget');
    const update=m.BuildingTileFocus.prototype.update;
    m.BuildingTileFocus.prototype.update=function(...a){if(this.textured){this.extraError=0;this.slowSince=null;}return update.apply(this,a);};
    applied.lodlock=1;
  }
  if(Number.isFinite(experiment.budget)){
    C.Cesium3DTile.prototype.aerodtTileBudget?.release();
    const m=await import('/visualization/tile_processing_budget.js');g.tileBudget=m.budgetTileProcessing(C,{budgetMs:experiment.budget});applied.budget=experiment.budget;
  }
  g.setBuildingsEnabled?.(true);g.setBuildingsProvider(experiment.hybrid?'vworld_hybrid':'vworld_3d');
  if(experiment.hybrid)applied.hybrid=1;
  // nooffthread=1: V-World tiles back on Cesium's own main-thread XHR (A/B).
  if(experiment.nooffthread){g.offThreadFetch?.release?.();applied.nooffthread=1;}
  if(experiment.hold){
    const rb=g.renderBudget;if(rb&&typeof rb.update==='function'){const u=rb.update.bind(rb);rb.update=(camera,o={})=>u(camera,{...o,holdResolution:true});}
    // and the operator's 선명도 우선: full resolution, never re-graded.
    g.displayResolution?.setMode?.('sharp');
    applied.hold=1;
  }
  if(experiment.map4){
    const url='https://cdn.vworld.kr/TDServer/services/map4/TG9ENA.json';
    const sse=Number.isFinite(experiment.map4sse)?experiment.map4sse:16;
    state.map4=await C.Cesium3DTileset.fromUrl(url,{maximumScreenSpaceError:sse});
    v.scene.primitives.add(state.map4);
    // Keep the application's own V-World tileset out of the picture.
    v.scene.preRender.addEventListener(()=>{const own=g.vworld3d?.tileset;if(own&&own.show)own.show=false;});
    applied.map4=url;applied.map4sse=sse;
  }
  // envscale=K: the camera environment's building circle K times as wide (range=
  // is the older absolute override, clamped 500-4000 m); sse=N: the V-World base
  // error; cockpitlod=1: no motion penalty, as in the cockpit (globe.js).
  if(Number.isFinite(experiment.envscale)&&g.cameraEnvironment){const env=g.cameraEnvironment,update=env.update.bind(env);
    env.update=(o,now)=>{const r=update(o,now);return {...r,range:Math.ceil(r.range*experiment.envscale/100)*100};};applied.envscale=experiment.envscale;}
  if(Number.isFinite(experiment.sse)||experiment.cockpitlod)v.scene.preRender.addEventListener(()=>{const f=g.vworld3dFocus;if(!f||f.__vwKnobs)return;f.__vwKnobs=1;
    if(Number.isFinite(experiment.sse))f.baseError=()=>experiment.sse;
    if(experiment.cockpitlod){const update=f.update.bind(f);f.update=(camera,o={})=>update(camera,{...o,moving:false});}});
  if(Number.isFinite(experiment.sse))applied.sse=experiment.sse;if(experiment.cockpitlod)applied.cockpitlod=1;
  // tracereset=1: who makes tile models rebuild their draw commands.
  if(experiment.tracereset){const proto=C.Model.prototype,reset=proto.resetDrawCommands;const counts=globalThis.__vwResets={};
    proto.resetDrawCommands=function(...a){if(this._content||this.content){const line=String(new Error().stack).split('\n')[2]?.trim().replace(/\(?https?:\/\/[^/]+\//,'(').slice(0,120)??'?';
      const key=`${this._drawCommandsBuilt?'built':'unbuilt'} ${line}`;counts[key]=(counts[key]??0)+1;}return reset.apply(this,a);};applied.tracereset=1;}
  if(Number.isFinite(experiment.hybridDistance)){g.performanceOptions={...(g.performanceOptions??{}),hybridDistance:experiment.hybridDistance};applied.hybridDistance=experiment.hybridDistance;}
  const proto=C.Cesium3DTile.prototype;
  // Outermost wrappers: time every process() call (including the page's own
  // frame budget wrapper) and see which requests really started.
  const process=proto.process,requestContent=proto.requestContent;
  proto.process=function(...a){const t=performance.now();try{return process.apply(this,a);}finally{
    const s=state.step;if(s&&this.tileset===state.tiles){const ms=performance.now()-t;s.process.calls++;s.process.totalMs+=ms;s.process.maxMs=Math.max(s.process.maxMs,ms);
      const f=s.process.frame;if(f.number!==v.scene.frameState.frameNumber){f.number=v.scene.frameState.frameNumber;f.ms=0;}f.ms+=ms;if(f.ms>s.process.maxFrameMs)s.process.maxFrameMs=f.ms;}}};
  proto.requestContent=function(...a){const before=this._contentState;const out=requestContent.apply(this,a);
    const s=state.step;if(s&&this.tileset===state.tiles&&before!==this._contentState){s.requested++;const url=this._contentResource?.url??this._header?.content?.uri??'';
      const key=url.split('?')[0];if(s.requestedKeys.has(key))s.rerequested++;else s.requestedKeys.add(key);
      if(state.everRequested.has(key))s.requestedAgain++;state.everRequested.add(key);}return out;};
  state.everRequested=new Set();
  const hook=tiles=>{
    if(state.hooked)return;state.hooked=true;state.tiles=tiles;
    if(Number.isFinite(experiment.brightness))g.setBuildingAppearance({...g.buildingAppearance,brightness:experiment.brightness});
    if(Number.isFinite(experiment.lift)){g.setBuildingAppearance({...g.buildingAppearance,vworld_height_offset:experiment.lift});applied.lift=experiment.lift;}
    if(Number.isFinite(experiment.cache)){tiles.cacheBytes=experiment.cache*1024*1024;applied.cache=experiment.cache;}
    // noshape=1: distant tiles judged alike again (no height-aware detail).
    if(experiment.noshape){delete tiles.aerodtDetailShape;applied.noshape=1;}
    // polyall=1: every tile carries the vertiport outline clipping (one program).
    if(experiment.polyall){v.scene.preRender.addEventListener(()=>{const p=tiles.clippingPolygons;if(p&&!p.aerodtAlwaysClip)p.aerodtAlwaysClip=true;});applied.polyall=1;}
    // Cesium loading options, set before the first request of the step.
    if(Number.isFinite(experiment.prog)){tiles.progressiveResolutionHeightFraction=experiment.prog;applied.prog=experiment.prog;}
    if(experiment.immediate){tiles.immediatelyLoadDesiredLevelOfDetail=true;applied.immediate=1;}
    if(Number.isFinite(experiment.skiplevels)){tiles.skipLevels=experiment.skiplevels;applied.skiplevels=experiment.skiplevels;}
    if(experiment.noskip){tiles.skipLevelOfDetail=false;applied.noskip=1;}
    if(experiment.nofoveate){tiles.foveatedScreenSpaceError=false;applied.nofoveate=1;}
    // The look before 2026-09-23: the OSM height ramp multiplied onto the photos.
    if(experiment.ramp)Promise.all([import('/visualization/globe_style.js'),import('/visualization/building_appearance.js')])
      .then(([style,look])=>{tiles.style=style.buildingStyle(C,look.appearanceOf(g.buildingAppearance));});
    tiles.tileLoad.addEventListener(()=>{const s=state.step;if(s){s.loaded++;s.lastLoadAt=performance.now();}});
    tiles.tileUnload.addEventListener(()=>{const s=state.step;if(s)s.unloaded++;});
    tiles.tileFailed.addEventListener(e=>{const s=state.step;if(s){s.failed++;if(s.failures.length<8)s.failures.push(String(e?.message??e).slice(0,160));}});
    tiles.loadProgress.addEventListener((pending,processing)=>{const s=state.step;if(s){s.pending=pending;s.processing=processing;s.maxPending=Math.max(s.maxPending,pending);s.maxProcessing=Math.max(s.maxProcessing,processing);}});
  };
  const frames=[];let last=null;
  v.scene.postRender.addEventListener(()=>{
    const s=state.step,now=performance.now();if(!s){last=null;return;}
    if(last!==null)s.intervals.push(now-last);last=now;s.frames++;
    const tiles=tracked();if(tiles&&!state.hooked)hook(tiles);
    if(!tiles)return;
    if(s.perFrame.length<4000){const x=globalThis.__vwXhr,rs=C.RequestScheduler.statistics;
      s.perFrame.push([Math.round(now-s.start),x.inflight,x.sent,x.done,tiles._requestedTiles?.length??-1,tiles._requestedTilesInFlight?.length??-1,
        tiles._processingQueue?.length??-1,rs.numberOfCancelledRequests,rs.numberOfCancelledActiveRequests,rs.numberOfActiveRequests]);}
    const st=tiles._statistics??tiles.statistics;
    const selected=st?.selected??0;
    if(selected>0&&s.firstSelectedAt===null)s.firstSelectedAt=now;
    s.selectedMax=Math.max(s.selectedMax,selected);
    if(now-s.lastSample>=250){s.lastSample=now;
      s.series.push([Math.round(now-s.start),selected,s.pending,s.processing,s.loaded,s.unloaded,Math.round((tiles.totalMemoryUsageInBytes??0)/1048576),
        Number((tiles.memoryAdjustedScreenSpaceError??0).toFixed(2)),Number((tiles.maximumScreenSpaceError??0).toFixed(2)),tiles.tilesLoaded?1:0]);}
  });
  const cameraAt=({longitude,latitude,height,heading,pitch})=>{
    v.camera.setView({destination:C.Cartesian3.fromDegrees(longitude,latitude,height),orientation:{heading:C.Math.toRadians(heading),pitch:C.Math.toRadians(pitch),roll:0}});
  };
  const glSnap=()=>JSON.parse(JSON.stringify(globalThis.__vwGl?.stats??{}));
  globalThis.vwLoadProbe={
    ready(){const t=tracked();return {tileset:Boolean(t),show:t?.show??null,status:g.vworld3d?.lastStatus??null,provider:g.buildingProvider,
      terrainReady:Boolean(g.terrain?.ready),height:v.camera.positionCartographic.height};},
    camera:cameraAt,
    async lens(view,count=20){
      const m=await import('/visualization/shared_view_camera.js?v=20260922-shared-view');
      const canvas=document.createElement('canvas');canvas.width=480;canvas.height=270;
      const statuses=[];const cam=new m.SharedViewCamera(g,canvas,s=>statuses.push(s),{cockpit:true,cleanFrame:true});
      const at=C.Cartesian3.fromDegrees(view.longitude,view.latitude,view.height);
      const enu=C.Transforms.headingPitchRollToFixedFrame(at,new C.HeadingPitchRoll(C.Math.toRadians(view.heading),0,0));
      const matrix=C.Matrix4.toArray(enu);
      // glTF-style airframe axes in the model frame: forward +x, up +z.
      const frame={matrix:C.Matrix4.fromArray(matrix),profile:{forward:[1,0,0],up:[0,0,1]},radius:8};
      cam.set({enabled:true,mode:'front'});
      const times=[],glBefore=[];
      for(let i=0;i<count;i++){
        const f0=globalThis.__vwGl.frame??{};globalThis.__vwGl.frame={};
        const t=performance.now();cam.renderFrame(frame,t,v.clock.currentTime);const ms=performance.now()-t;
        const f=globalThis.__vwGl.frame??{};times.push({ms,link:(f.linkProgram??0)+(f.getProgramParameter??0)});
        await new Promise(r=>setTimeout(r,120));
      }
      cam.release?.();
      const ms=times.map(x=>x.ms).sort((a,b)=>a-b);
      return {count,p50:Math.round(ms[Math.floor(ms.length/2)]),max:Math.round(ms.at(-1)),first:Math.round(times[0].ms),
        linkTotal:Math.round(times.reduce((a,x)=>a+x.link,0)),stats:cam.stats,lastStatus:statuses.at(-1)};
    },
    async turn(view,{segments=4,degrees=90,seconds=3,holdMs=1500}={}){
      const frames=[];let last=null,angle=0,phase=null;
      const tiles=state.tiles,proc=C.Cesium3DTile.prototype;
      let processed=0,processMs=0;const inner=proc.process;
      proc.process=function(...a){const t=performance.now();try{return inner.apply(this,a);}finally{if(this.tileset===tiles){processed++;processMs+=performance.now()-t;}}};
      // Phase timers, reset every frame.
      const phase_={tileset:0,tileUpdate:0,newTiles:0,models:0,render:0};
      const wrapTime=(target,name,key,filter=()=>true)=>{const original=target[name];if(typeof original!=='function')return ()=>{};
        target[name]=function(...a){if(!filter(this))return original.apply(this,a);const t=performance.now();try{return original.apply(this,a);}finally{phase_[key]+=performance.now()-t;}};
        return ()=>{target[name]=original;};};
      const seenReady=new WeakSet();
      const undo=[
        wrapTime(C.Cesium3DTileset.prototype,'update','tileset',x=>x===tiles),
        wrapTime(C.Model?.prototype??{},'update','models',x=>!x?._content&&!x?.content),
        wrapTime(C.Scene.prototype,'render','render'),
      ];
      // First update after a tile's content becomes ready: where its draw
      // commands and scene graph are built (outside process()).
      const tileUpdate=proto2=>{const original=proto2.update;proto2.update=function(ts,fs,po){
        if(ts!==tiles)return original.call(this,ts,fs,po);
        const fresh=this.contentReady&&!seenReady.has(this);const t=performance.now();
        try{return original.call(this,ts,fs,po);}finally{const ms=performance.now()-t;phase_.tileUpdate+=ms;if(fresh){seenReady.add(this);phase_.newTiles+=ms;}}};
        return ()=>{proto2.update=original;};};
      undo.push(tileUpdate(C.Cesium3DTile.prototype));
      const documents=[];let canvasSize=`${v.canvas.width}x${v.canvas.height}`;const canvasChanges=[{t:0,size:canvasSize}];
      {const proto3=C.Cesium3DTileset.prototype,original=proto3.loadTileset;
        proto3.loadTileset=function(resource,json,parentTile){
          if(this!==tiles)return original.call(this,resource,json,parentTile);
          let count=0;const stack=[json?.root];while(stack.length){const t=stack.pop();if(!t)continue;count++;for(const c of t.children??[])stack.push(c);}
          const t0=performance.now();try{return original.call(this,resource,json,parentTile);}finally{
            documents.push({ms:+(performance.now()-t0).toFixed(1),tiles:count,url:String(resource?.url??'').split('/3d/')[1]?.split('?')[0]});}};
        undo.push(()=>{proto3.loadTileset=original;});}
      const pre=v.scene.preRender.addEventListener(()=>{
        if(!phase)return;const now=performance.now();
        if(phase.turning){const k=Math.min(1,(now-phase.at)/(seconds*1000));angle=phase.from+degrees*k;
          cameraAt({...view,heading:view.heading+angle});}
      });
      const post=v.scene.postRender.addEventListener(()=>{
        const now=performance.now(),f=globalThis.__vwGl.frame??{};globalThis.__vwGl.frame={};
        const size=`${v.canvas.width}x${v.canvas.height}`;if(size!==canvasSize){canvasChanges.push({t:Math.round(now),size});canvasSize=size;}
        if(last!==null&&phase)frames.push({t:Math.round(now),interval:now-last,turning:phase.turning,processMs,processed,
          tilesetMs:phase_.tileset,tileUpdateMs:phase_.tileUpdate,newTilesMs:phase_.newTiles,modelsMs:phase_.models,renderMs:phase_.render,
          link:(f.linkProgram??0)+(f.getProgramParameter??0),compile:f.compileShader??0,tex:(f.compressedTexImage2D??0)+(f.texImage2D??0)+(f.texSubImage2D??0)+(f.compressedTexSubImage2D??0),
          buffer:(f.bufferData??0)+(f.bufferSubData??0)});
        last=now;processMs=0;processed=0;for(const k in phase_)phase_[k]=0;
      });
      cameraAt(view);await new Promise(r=>setTimeout(r,300));
      const __vwMarker=()=>{const t=performance.now();while(performance.now()-t<4){}return t;};
      const markerAt=__vwMarker();performance.mark('vwMarker',{startTime:markerAt});
      for(let i=0;i<segments;i++){
        phase={turning:true,at:performance.now(),from:angle};await new Promise(r=>setTimeout(r,seconds*1000+50));
        phase={turning:false};await new Promise(r=>setTimeout(r,holdMs));
      }
      pre();post();proc.process=inner;for(const u of undo)u();
      const intervals=frames.map(f=>f.interval).sort((a,b)=>a-b),q=p=>intervals[Math.min(intervals.length-1,Math.floor(intervals.length*p))];
      const slow=frames.filter(f=>f.interval>50),sum=(xs,k)=>Math.round(xs.reduce((a,f)=>a+f[k],0));
      const worst=[...frames].sort((a,b)=>b.interval-a.interval).slice(0,14).map(f=>({ms:Math.round(f.interval),turning:f.turning,render:Math.round(f.renderMs),
        tileset:Math.round(f.tilesetMs),tileUpd:Math.round(f.tileUpdateMs),newTiles:Math.round(f.newTilesMs),models:Math.round(f.modelsMs),process:Math.round(f.processMs),tiles:f.processed,
        link:Math.round(f.link),tex:Math.round(f.tex),buffer:Math.round(f.buffer)}));
      const med=k=>{const xs=frames.map(f=>f[k]).sort((a,b)=>a-b);return +(xs[Math.floor(xs.length/2)]??0).toFixed(1);};
      const typical={render:med('renderMs'),tileset:med('tilesetMs'),tileUpdate:med('tileUpdateMs'),models:med('modelsMs'),interval:med('interval')};
      return {frames:frames.length,p50:Math.round(q(.5)),p95:Math.round(q(.95)),max:Math.round(intervals.at(-1)??0),over50:slow.length,over100:frames.filter(f=>f.interval>100).length,
        slowMs:sum(slow,'interval'),slowProcess:sum(slow,'processMs'),slowLink:sum(slow,'link'),slowCompile:sum(slow,'compile'),slowTex:sum(slow,'tex'),slowBuffer:sum(slow,'buffer'),
        turningOver50:slow.filter(f=>f.turning).length,typical,markerAt,canvasChanges,
        slowGl:(globalThis.__vwGl.slow??[]).filter(x=>x.t>=markerAt),
        links:(globalThis.__vwGl.links??[]).filter(x=>x.t>=markerAt),linksBefore:(globalThis.__vwGl.links??[]).filter(x=>x.t<markerAt).length,
        parallelCompile:g.parallelCompile?.stats?.()??null,offThread:g.offThreadFetch?.stats?.()??null,
        documents:{count:documents.length,totalMs:Math.round(documents.reduce((a,d)=>a+d.ms,0)),maxMs:Math.max(0,...documents.map(d=>d.ms)),
          tiles:documents.reduce((a,d)=>a+d.tiles,0),worst:[...documents].sort((a,b)=>b.ms-a.ms).slice(0,6)},
        slowTileset:sum(slow,'tilesetMs'),slowNewTiles:sum(slow,'newTilesMs'),slowModels:sum(slow,'modelsMs'),slowRender:sum(slow,'renderMs'),worst,frames};
    },
    inspect(lon,lat){
      const t=state.tiles,frame=v.scene.frameState.frameNumber,out=[];if(!t?.root)return out;
      const x=lon*Math.PI/180,y=lat*Math.PI/180;
      const walk=(tile,depth)=>{
        const reg=tile._header?.content?.boundingVolume?.region??tile._header?.boundingVolume?.region;
        if(reg&&!(reg[0]<=x&&x<=reg[2]&&reg[1]<=y&&y<=reg[3]))return;
        out.push({depth,url:(tile._contentResource?.url??'').split('/').slice(-2).join('/').split('?')[0],error:tile.geometricError,refine:tile.refine,
          sse:Math.round(tile._screenSpaceError??-1),visited:tile._visitedFrame===frame,selected:tile._selectedFrame===frame,
          clipped:tile._isClipped??null,state:tile._contentState,ready:Boolean(tile.contentReady),hasTileset:Boolean(tile.hasTilesetContent),
          visible:tile._visible??null,inFrustum:tile._inRequestVolume??null,children:tile.children.length});
        for(const c of tile.children)walk(c,depth+1);
      };
      walk(t.root,0);return out;
    },
    async hybridWiggle(view,{steps=40,stepMs=150,amplitude=4}={}){
      const hb=g.hybridBuildings,tiles=state.tiles,ids=new WeakMap();let nextId=1;
      if(!hb||!tiles)return {skipped:'no hybrid coordinator or tileset'};
      const frames=[];let previous=null;
      // Wrap the region registration to see which tile each region belongs to.
      const visible=hb.visibleTile.bind(hb);let covered=new Set(),selected=new Map();
      hb.visibleTile=tile=>{if(!ids.has(tile))ids.set(tile,nextId++);selected.set(ids.get(tile),tile);visible(tile);};
      const remove=v.scene.postRender.addEventListener(()=>{
        const count=hb.values.u_hybridControl.y,slots=Array.from({length:count},(_,i)=>hb.values[`u_hybridRegion${i}`]);
        for(const [id,tile] of selected){const r=hb.cache.get(tile);
          if(r&&r.near<hb.values.u_hybridControl.z&&slots.some(q=>q.x===r.x&&q.y===r.y&&q.z===r.z&&q.w===r.w))covered.add(id);}
        const cam=v.camera.positionCartographic,origin=hb.values.u_hybridOrigin;
        const nadir=C.Cartesian3.fromRadians(cam.longitude,cam.latitude,0),o=new C.Cartesian3(origin.x,origin.y,origin.z);
        const flips=previous?[...previous].filter(id=>!covered.has(id)&&selected.has(id)).length:0;
        frames.push({regions:hb.values.u_hybridControl.y,selected:selected.size,covered:covered.size,flips,
          overflow:hb.frameOverflow,rejected:hb.frameRejected,originFromNadir:Math.round(C.Cartesian3.distance(nadir,o)),radius:hb.distance,
          photoDistance:Math.round(hb.values.u_hybridControl.z??hb.distance)});
        previous=covered;covered=new Set();selected=new Map();
      });
      for(let i=0;i<steps;i++){cameraAt({...view,heading:view.heading+(i%2?amplitude:-amplitude)});await new Promise(r=>setTimeout(r,stepMs));}
      remove();hb.visibleTile=visible;
      const n=frames.length,sum=k=>frames.reduce((a,f)=>a+f[k],0),max=k=>frames.reduce((m,f)=>Math.max(m,f[k]),0),min=k=>frames.reduce((m,f)=>Math.min(m,f[k]),Infinity);
      return {frames:n,regionsMin:min('regions'),regionsMax:max('regions'),selectedMax:max('selected'),framesWithOverflow:frames.filter(f=>f.overflow>0).length,
        overflowMax:max('overflow'),rejectedMax:max('rejected'),flipsTotal:sum('flips'),framesWithFlips:frames.filter(f=>f.flips>0).length,
        originFromNadirMin:min('originFromNadir'),originFromNadirMax:max('originFromNadir'),radius:frames.at(-1)?.radius,
        photoDistanceMin:min('photoDistance'),coveredMin:min('covered'),coveredMax:max('covered'),sample:frames.slice(0,12)};
    },
    // Real-Cesium equivalence of clipping_memo.js: every tile's plane and
    // polygon answer with the memo, then with Cesium's own methods.
    async verifyClipping(){
      const t=state.tiles,memo=C.ClippingPlaneCollection.prototype.aerodtClippingMemo;
      if(!t||!memo)return {skipped:!t?'no tileset':'memo not installed'};
      const tiles=[],stack=[t.root];
      while(stack.length&&tiles.length<20000){const x=stack.pop();tiles.push(x);for(const c of x.children??[])stack.push(c);}
      const planes=t.clippingPlanes,polygons=t.clippingPolygons,origin=t.clippingPlanesOriginMatrix;
      const run=()=>tiles.map(x=>{const v=x.boundingVolume,c=x.contentBoundingVolume;
        return [planes?.computeIntersectionWithBoundingVolume(v,origin),polygons?.computeIntersectionWithBoundingVolume(v),
          c&&planes?planes.computeIntersectionWithBoundingVolume(c,origin):null,c&&polygons?polygons.computeIntersectionWithBoundingVolume(c):null];});
      const t0=performance.now(),memoised=run(),t1=performance.now();
      memo.release();
      const t2=performance.now(),plain=run(),t3=performance.now();
      const m=await import('/visualization/clipping_memo.js');g.clippingMemo=m.installClippingMemos(C);
      let differ=0;for(let i=0;i<tiles.length;i++)for(let k=0;k<4;k++)if(memoised[i][k]!==plain[i][k])differ++;
      return {tiles:tiles.length,planes:planes?.length??0,polygons:polygons?.length??0,frozen:polygons?._polygons?.filter?.(p=>p.aerodtFrozen).length??null,
        differ,memoMs:Math.round(t1-t0),cesiumMs:Math.round(t3-t2),
        outside:plain.filter(r=>r[0]===C.Intersect.OUTSIDE).length,clippedByPolygon:plain.filter(r=>r[1]!==C.Intersect.OUTSIDE&&r[1]!=null).length};
    },
    begin(name,view){
      cameraAt(view);
      const now=performance.now();
      state.step={name,view,start:now,frames:0,intervals:[],series:[],lastSample:0,requested:0,rerequested:0,requestedAgain:0,requestedKeys:new Set(),
        perFrame:[],loaded:0,unloaded:0,failed:0,failures:[],pending:0,processing:0,maxPending:0,maxProcessing:0,firstSelectedAt:null,selectedMax:0,lastLoadAt:null,
        process:{calls:0,totalMs:0,maxMs:0,maxFrameMs:0,frame:{number:-1,ms:0}},gl:glSnap(),longTaskIndex:globalThis.__vwLongTasks.length,
        budget:C.Cesium3DTile.prototype.aerodtTileBudget?.stats?.()??null};
      return {start:now};
    },
    status(){const s=state.step,t=state.tiles;if(!s)return null;
      return {elapsedMs:performance.now()-s.start,pending:s.pending,processing:s.processing,tilesLoaded:t?.tilesLoaded??false,loaded:s.loaded,requested:s.requested,
        selected:(t?._statistics??t?.statistics)?.selected??0,show:t?.show??false};},
    finish(settledAt){
      const s=state.step;state.step=null;const end=performance.now(),t=state.tiles;
      const sorted=[...s.intervals].sort((a,b)=>a-b),q=p=>sorted.length?sorted[Math.min(sorted.length-1,Math.floor(p*sorted.length))]:null;
      const tasks=globalThis.__vwLongTasks.slice(s.longTaskIndex).filter(e=>e.t>=s.start);
      const res=performance.getEntriesByType('resource').filter(r=>r.startTime>=s.start&&r.name.includes('/api/visualization/vworld/3d/'));
      const others=performance.getEntriesByType('resource').filter(r=>r.startTime>=s.start&&!r.name.includes('/api/visualization/vworld/3d/')&&r.name.startsWith(location.origin));
      const req=res.map(r=>({path:r.name.replace(/^https?:\/\/[^/]+\/api\/visualization\/vworld\/3d\//,''),start:r.startTime-s.start,
        queue:Math.max(0,r.requestStart-r.startTime),server:Math.max(0,r.responseStart-r.requestStart),transfer:Math.max(0,r.responseEnd-r.responseStart),total:r.duration,
        bytes:r.transferSize,decoded:r.decodedBodySize,cache:r.transferSize===0&&r.decodedBodySize>0,protocol:r.nextHopProtocol}));
      // Main-thread delay: network responseEnd -> XHR loadend handled in JS.
      const byUrl=new Map();for(const r of res){const list=byUrl.get(r.name)??[];list.push(r);byUrl.set(r.name,list);}
      const jsDelays=[];for(const [sentAt,endAt,status,url] of (globalThis.__vwXhr.log??[])){if(sentAt<s.start||!url)continue;
        const cand=(byUrl.get(url)??[]).find(r=>Math.abs(r.startTime-sentAt)<50);if(cand&&cand.responseEnd>0)jsDelays.push(endAt-cand.responseEnd);}
      jsDelays.sort((a,b)=>a-b);
      const stat=key=>{const xs=req.map(r=>r[key]).sort((a,b)=>a-b);return xs.length?{p50:xs[Math.floor(xs.length*.5)],p90:xs[Math.floor(xs.length*.9)],max:xs.at(-1),sum:xs.reduce((a,b)=>a+b,0)}:null;};
      const gl0=s.gl,gl1=glSnap(),glDelta={};for(const [k,x] of Object.entries(gl1)){const b=gl0[k]??{calls:0,totalMs:0};if(x.calls>b.calls)glDelta[k]={calls:x.calls-b.calls,totalMs:Math.round(x.totalMs-b.totalMs),maxMs:Math.round(x.maxMs)};}
      const st=t?._statistics??t?.statistics;
      // What is on screen: selected tiles, the buildings (features) they carry,
      // and which V-World level (B_n) each came from.
      const shown=(()=>{const list=t?._selectedTiles??[],levels={};let features=0;
        for(const tile of list){features+=tile.content?.featuresLength??0;const m=/B_(\d+)_/.exec(tile.content?.url??tile._contentResource?.url??'');const k=m?`B_${m[1]}`:'other';levels[k]=(levels[k]??0)+1;}
        return {tiles:list.length,features,levels};})();
      const budget=C.Cesium3DTile.prototype.aerodtTileBudget?.stats?.()??null;
      return {name:s.name,view:s.view,codec:t?.aerodtTextureCodec??null,bcTextures:C.KTX2Transcoder?.aerodtBc?.stats?.()??null,settledMs:settledAt==null?null:settledAt,wallMs:end-s.start,
        firstSelectedMs:s.firstSelectedAt===null?null:s.firstSelectedAt-s.start,lastTileLoadMs:s.lastLoadAt===null?null:s.lastLoadAt-s.start,
        shown,
        tiles:{requested:s.requested,rerequestedSameStep:s.rerequested,requestedAgainAcrossSteps:s.requestedAgain,loaded:s.loaded,unloaded:s.unloaded,failed:s.failed,failures:s.failures,
          maxPending:s.maxPending,maxProcessing:s.maxProcessing,selectedMax:s.selectedMax,selectedEnd:st?.selected??null,commandsEnd:st?.numberOfCommands??null,
          memoryMiB:Math.round((t?.totalMemoryUsageInBytes??0)/1048576),geometryMiB:Math.round((st?.geometryByteLength??0)/1048576),texturesMiB:Math.round((st?.texturesByteLength??0)/1048576),
          cacheBytesMiB:Math.round((t?.cacheBytes??0)/1048576),maximumSSE:t?.maximumScreenSpaceError,memoryAdjustedSSE:t?.memoryAdjustedScreenSpaceError},
        jsLoadendDelay:jsDelays.length?{n:jsDelays.length,p50:jsDelays[Math.floor(jsDelays.length*.5)],p90:jsDelays[Math.floor(jsDelays.length*.9)],max:jsDelays.at(-1)}:null,
        requests:{count:req.length,fromBrowserCache:req.filter(r=>r.cache).length,bytes:req.reduce((a,r)=>a+(r.bytes||0),0),decodedBytes:req.reduce((a,r)=>a+(r.decoded||0),0),
          queue:stat('queue'),server:stat('server'),transfer:stat('transfer'),total:stat('total'),protocols:[...new Set(req.map(r=>r.protocol))],
          concurrencyMax:(()=>{const ev=[];for(const r of req){ev.push([r.start,1],[r.start+r.total,-1]);}ev.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);let c=0,m=0;for(const [,d] of ev){c+=d;m=Math.max(m,c);}return m;})(),
          firstStartMs:req.length?Math.min(...req.map(r=>r.start)):null,lastEndMs:req.length?Math.max(...req.map(r=>r.start+r.total)):null,
          slowest:req.slice().sort((a,b)=>b.total-a.total).slice(0,8),
          // Compact timeline: [start, queue, server, transfer, kB] per request.
          timeline:req.map(r=>[Math.round(r.start),Math.round(r.queue),Math.round(r.server),Math.round(r.transfer),Math.round((r.bytes||0)/1024)])},
        otherSameOrigin:{count:others.length,paths:[...new Set(others.map(r=>new URL(r.name).pathname))].slice(0,12)},
        // Every other request of the step (terrain, imagery, API): [start, duration, host].
        otherTimeline:performance.getEntriesByType('resource').filter(r=>r.startTime>=s.start&&!r.name.includes('/api/visualization/vworld/3d/'))
          .map(r=>{let host='';try{host=new URL(r.name).host;}catch{}return [Math.round(r.startTime-s.start),Math.round(r.duration),host];}),
        process:{calls:s.process.calls,totalMs:Math.round(s.process.totalMs),maxMs:Math.round(s.process.maxMs),maxFrameMs:Math.round(s.process.maxFrameMs)},
        budget:budget&&s.budget?{processed:budget.processed-s.budget.processed,deferred:budget.deferred-s.budget.deferred,frames:budget.frames-s.budget.frames}:null,
        gl:glDelta,frames:{count:s.frames,fps:s.frames/((end-s.start)/1000),p50:q(.5),p95:q(.95),max:sorted.at(-1)??null,over100:s.intervals.filter(x=>x>100).length},
        longTasks:{count:tasks.length,totalMs:Math.round(tasks.reduce((a,x)=>a+x.d,0)),maxMs:Math.round(tasks.reduce((m,x)=>Math.max(m,x.d),0))},
        series:{columns:['ms','selected','pending','processing','loaded','unloaded','memoryMiB','memorySSE','maxSSE','tilesLoaded'],rows:s.series},
        perFrame:{columns:['ms','xhrInFlight','xhrSent','xhrDone','requestedTiles','tilesInFlight','processingQueue','cancelled','cancelledActive','activeAllServers'],rows:s.perFrame}};
    },
  };
  let renderer=null;try{const c=v.canvas.getContext('webgl2');const e=c.getExtension('WEBGL_debug_renderer_info');renderer=c.getParameter(e?.UNMASKED_RENDERER_WEBGL??c.RENDERER);}catch{}
  return {renderer,cesium:C.VERSION,experiment:applied,provider:g.buildingProvider,appearance:g.buildingAppearance,profile:g.performanceOptions??null,
    targetFrameRate:v.targetFrameRate,canvas:{width:v.canvas.width,height:v.canvas.height},scheduler:{perServer:C.RequestScheduler.maximumRequestsPerServer,
      max:C.RequestScheduler.maximumRequests,byServer:{...C.RequestScheduler.requestsByServer}},budgetMs:C.Cesium3DTile.prototype.aerodtTileBudget?.budgetMs??null};
}

async function run(options){
  const {chromium}=await playwright(options);
  await access(options.browser,fsConstants.R_OK);
  if(options.root)await access(path.join(options.root,'digital_twin/visualization/web/globe.js'),fsConstants.R_OK);
  const result={schemaVersion:1,createdAt:new Date().toISOString(),label:options.label,server:safeUrl(options.url),sourceRoot:options.root,
    headless:options.headless,viewport:options.viewport,views:options.views,settleMs:options.settleMs,quietMs:options.quietMs,
    scope:'LOCAL Chrome via Playwright against the live relay (GET only). Settle = tileset tilesLoaded with no pending/processing tiles for quietMs. Fresh browser cache per run; the server cache is whatever the relay holds.',
    relay:options.relay??null,host:{platform:os.platform(),cpu:os.cpus()[0]?.model??null,logicalCpus:os.cpus().length},pageErrors:[],blockedWrites:0,steps:[]};
  const browser=await chromium.launch({executablePath:options.browser,headless:options.headless,
    args:['--no-first-run','--no-default-browser-check','--ignore-gpu-blocklist','--disable-background-timer-throttling','--disable-renderer-backgrounding',
      ...(options.jsFlags?[`--js-flags=${options.jsFlags}`]:[])]});
  const bodyCache=new Map();let cesiumBody=null;
  try{
    const context=await browser.newContext({viewport:options.viewport,deviceScaleFactor:1,serviceWorkers:'block'});
    await context.addInitScript(initScript);
    const page=await context.newPage();page.setDefaultTimeout(options.startupMs);
    page.on('pageerror',error=>{if(result.pageErrors.length<20)result.pageErrors.push(String(error.message).split('\n')[0].slice(0,240));});
    const consoleErrors=result.consoleErrors=[];
    page.on('console',m=>{if((m.type()==='error'||m.type()==='warning')&&consoleErrors.length<40)consoleErrors.push(`${m.type()}: ${m.text().slice(0,240)}`);});
    page.on('worker',w=>{consoleErrors.push(`worker: ${w.url().slice(-80)}`);});
    await context.route('**/*',async route=>{
      const request=route.request(),method=request.method(),url=new URL(request.url());
      if(!['GET','HEAD','OPTIONS'].includes(method)){result.blockedWrites++;await route.fulfill({status:204,body:''});return;}
      // Same Cesium release from a local file (e.g. the unminified build, so a
      // CPU profile carries function names). Workers still come from the CDN.
      if(options.cesiumFile&&/\/Build\/Cesium\/Cesium\.js$/.test(url.pathname)){
        cesiumBody??=await readFile(options.cesiumFile);
        await route.fulfill({status:200,contentType:'text/javascript',body:cesiumBody});return;
      }
      if(options.relay&&url.origin===new URL(options.url).origin&&url.pathname.startsWith('/api/visualization/vworld/3d/')){
        if(options.relayMode==='fetch'){
          try{const response=await route.fetch({url:options.relay+url.pathname+url.search});await route.fulfill({response});}
          catch(error){await route.abort('failed').catch(()=>{});}
          return;
        }
        await route.continue({url:options.relay+url.pathname+url.search});return;
      }
      if(options.root&&url.origin===new URL(options.url).origin&&/\.(js|css|mjs)$/.test(url.pathname)){
        for(const [prefix,dir] of [['/visualization/','digital_twin/visualization/web'],['/static/','user_application/web'],['/communication/','communication/browser']]){
          if(!url.pathname.startsWith(prefix))continue;
          const mount=path.join(options.root,dir),file=path.resolve(mount,decodeURIComponent(url.pathname.slice(prefix.length)));
          if(path.relative(mount,file).startsWith('..'))throw new Error('source path escaped its mount');
          let body=bodyCache.get(file);
          if(!body){try{body=await readFile(file);bodyCache.set(file,body);}catch(error){if(error.code!=='ENOENT')throw error;}}
          if(body){await route.fulfill({status:200,contentType:url.pathname.endsWith('.css')?'text/css':'text/javascript',body,headers:{'cache-control':'no-store'}});return;}
          break;
        }
      }
      await route.continue();
    });
    const started=Date.now();
    await page.goto(options.url,{waitUntil:'domcontentloaded',timeout:options.startupMs});
    // The opening screen is a domain chooser; the Seoul entry flight (and the
    // UAM display: buildings, routes) starts only once UAM is chosen.
    await page.waitForFunction(()=>{const w=document.getElementById('welcome');return w?.open&&w.dataset.phase==='ready';},null,{timeout:options.startupMs});
    await page.click('#welcome [data-domain-choice="uam"]');
    try{await page.waitForFunction(rendererStartupReady,null,{timeout:options.startupMs});}
    catch(error){
      const state=await page.evaluate(()=>{const d=globalThis.aerodtDiagnostics,g=d?.globe,l=document.getElementById('loading'),w=document.getElementById('welcome');
        return {client:Boolean(d?.client),assets:g?.entityScene?.assets?.size??null,loadingHidden:l?.hidden,loadingPhase:l?.dataset?.phase,welcomeOpen:w?.open,welcomePhase:w?.dataset?.phase,
          welcomeStatus:w?.querySelector('[data-domain-status]')?.textContent?.slice(0,200),entryAbort:Boolean(g?.entryAbort),aborted:g?.entryAbort?.signal?.aborted,
          entryActive:g?.entryActive,transitioning:g?.transitioning,hidden:document.hidden,height:g?.viewer?.camera?.positionCartographic?.height};}).catch(e=>String(e));
      console.log(JSON.stringify({event:'startup-timeout',state,pageErrors:result.pageErrors}));
      throw error;
    }
    result.startupMs=Date.now()-started;
    result.environment=await page.evaluate(installLoadProbe,options.experiment??{});
    console.log(JSON.stringify({event:'probe',...result.environment,appearance:undefined,profile:undefined}));
    // The tileset is created by the page once the camera is near the ground
    // and terrain is attached; start from the first view and wait for it.
    await page.evaluate(view=>vwLoadProbe.camera(view),VIEWS[options.views[0]]);
    try{await page.waitForFunction(()=>vwLoadProbe.ready().tileset,null,{timeout:60000});}
    catch(error){
      const state=await page.evaluate(()=>{const g=globalThis.aerodtDiagnostics?.globe;return {offThread:g?.offThreadFetch?.stats?.(),timings:g?.offThreadFetch?.timings?.()?.slice(-5)};}).catch(e=>String(e));
      console.log(JSON.stringify({event:'tileset-timeout',state,consoleErrors,pageErrors:result.pageErrors}));
      throw error;
    }
    result.tilesetReadyMs=Date.now()-started;
    const cdp=options.cpuProfile?.length?await context.newCDPSession(page):null;
    if(cdp){await cdp.send('Profiler.enable');await cdp.send('Profiler.setSamplingInterval',{interval:500});}
    for(const name of options.views){
      const profiling=cdp&&options.cpuProfile.includes(name);
      if(profiling)await cdp.send('Profiler.start');
      await page.evaluate(({name,view})=>vwLoadProbe.begin(name,view),{name,view:VIEWS[name]});
      const t0=Date.now();let quietSince=null,settledAt=null;
      while(Date.now()-t0<options.settleMs){
        await page.waitForTimeout(200);
        const s=await page.evaluate(()=>vwLoadProbe.status());
        const quiet=s.show&&s.tilesLoaded&&s.pending===0&&s.processing===0;
        if(quiet){quietSince??=s.elapsedMs;if(s.elapsedMs-quietSince>=options.quietMs){settledAt=quietSince;break;}}else quietSince=null;
      }
      if(profiling){
        const {profile}=await cdp.send('Profiler.stop');
        const file=path.join(path.dirname(options.output),`vworld_building_load_${options.label}_${name}.cpuprofile`);
        await writeFile(file,JSON.stringify(profile));
        console.log(JSON.stringify({event:'profile',name,file}));
      }
      const shot=path.join(path.dirname(options.output),`vworld_building_load_${options.label}_${name}.png`);
      await page.screenshot({path:shot}).catch(()=>{});
      const out=await page.evaluate(settledAt=>vwLoadProbe.finish(settledAt),settledAt);
      out.screenshot=shot;result.steps.push(out);
      console.log(JSON.stringify({event:'step',name,settledMs:out.settledMs===null?null:Math.round(out.settledMs),firstSelectedMs:out.firstSelectedMs&&Math.round(out.firstSelectedMs),
        shown:out.shown,requested:out.tiles.requested,loaded:out.tiles.loaded,unloaded:out.tiles.unloaded,failed:out.tiles.failed,selected:out.tiles.selectedEnd,
        reqQueueP50:out.requests.queue?.p50&&Math.round(out.requests.queue.p50),reqServerP50:out.requests.server?.p50&&Math.round(out.requests.server.p50),
        reqTotalP90:out.requests.total?.p90&&Math.round(out.requests.total.p90),concurrency:out.requests.concurrencyMax,processMs:out.process.totalMs,
        texUploadMs:(out.gl.texImage2D?.totalMs??0)+(out.gl.compressedTexImage2D?.totalMs??0),mipmapMs:out.gl.generateMipmap?.totalMs??0,fps:Number(out.frames.fps.toFixed(1)),
        frameP95:out.frames.p95&&Math.round(out.frames.p95),memoryMiB:out.tiles.memoryMiB}));
      await save(options.output,result);
    }
    if(options.lens){
      result.lens=await page.evaluate(([view,count])=>vwLoadProbe.lens(view,count),[VIEWS[options.views.at(-1)],options.lens]);
      console.log(JSON.stringify({event:'lens',...result.lens}));
      await save(options.output,result);
    }
    if(options.turn){
      // --cpu-profile turn records the main thread through the turn itself.
      const turnCdp=options.cpuProfile?.includes('turn')?await context.newCDPSession(page):null;
      if(turnCdp){await turnCdp.send('Profiler.enable');await turnCdp.send('Profiler.setSamplingInterval',{interval:200});await turnCdp.send('Profiler.start');}
      const traceCdp=options.traceTurn?await context.newCDPSession(page):null;
      if(traceCdp)await traceCdp.send('Tracing.start',{transferMode:'ReturnAsStream',traceConfig:{recordMode:'recordContinuously',
        includedCategories:['devtools.timeline','disabled-by-default-devtools.timeline','disabled-by-default-devtools.timeline.frame',
          'v8.gc','disabled-by-default-v8.gc','blink.user_timing','toplevel','v8','blink','cc','gpu','viz','benchmark','latencyInfo','gpu.angle','disabled-by-default-gpu.angle','gpu.service','disabled-by-default-gpu.service','gpu.decoder','disabled-by-default-gpu.decoder','gpu.device']}});
      const heapCdp=options.heapTurn?await context.newCDPSession(page):null;
      if(heapCdp){await heapCdp.send('HeapProfiler.enable');
        await heapCdp.send('HeapProfiler.startSampling',{samplingInterval:16384,includeObjectsCollectedByMajorGC:true,includeObjectsCollectedByMinorGC:true});}
      result.turn=await page.evaluate(view=>vwLoadProbe.turn(view),VIEWS[options.turn]);
      if(heapCdp){const {profile}=await heapCdp.send('HeapProfiler.stopSampling');
        const file=path.join(path.dirname(options.output),`vworld_building_load_${options.label}_turn.heapprofile`);
        await writeFile(file,JSON.stringify(profile));console.log(JSON.stringify({event:'heap',name:'turn',file}));}
      if(traceCdp){
        const done=new Promise(resolve=>traceCdp.once('Tracing.tracingComplete',resolve));
        await traceCdp.send('Tracing.end');const {stream}=await done;const chunks=[];
        for(;;){const r=await traceCdp.send('IO.read',{handle:stream,size:1<<20});chunks.push(r.base64Encoded?Buffer.from(r.data,'base64').toString('utf8'):r.data);if(r.eof)break;}
        await traceCdp.send('IO.close',{handle:stream});
        const file=path.join(path.dirname(options.output),`vworld_building_load_${options.label}_turn.trace.json`);
        await writeFile(file,chunks.join(''));console.log(JSON.stringify({event:'trace',name:'turn',file}));}
      if(turnCdp){const {profile}=await turnCdp.send('Profiler.stop');
        const file=path.join(path.dirname(options.output),`vworld_building_load_${options.label}_turn.cpuprofile`);
        await writeFile(file,JSON.stringify(profile));console.log(JSON.stringify({event:'profile',name:'turn',file}));}
      console.log(JSON.stringify({event:'turn',...result.turn,worst:undefined,frames:undefined}));
      console.log(JSON.stringify({event:'turn-worst',worst:result.turn.worst}));
      await save(options.output,result);
    }
    if(options.evalAfter){
      const code=await readFile(options.evalAfter,'utf8');
      result.evalAfter=await page.evaluate(code);
      console.log(JSON.stringify({event:'eval-after',value:result.evalAfter}));
      await save(options.output,result);
    }
    if(options.inspect){
      result.inspect=await page.evaluate(([lon,lat])=>vwLoadProbe.inspect(lon,lat),options.inspect);
      for(const row of result.inspect)console.log(JSON.stringify({event:'inspect',...row}));
      await save(options.output,result);
    }
    if(options.wiggle){
      result.wiggle=await page.evaluate(view=>vwLoadProbe.hybridWiggle(view),VIEWS[options.wiggle]);
      console.log(JSON.stringify({event:'wiggle',...result.wiggle,sample:undefined}));
      await save(options.output,result);
    }
    if(options.verifyClipping){
      result.clippingVerification=await page.evaluate(()=>vwLoadProbe.verifyClipping());
      console.log(JSON.stringify({event:'verify-clipping',...result.clippingVerification}));
      await save(options.output,result);
    }
  }finally{await browser.close();}
  await save(options.output,result);
  return result;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const parsed=options(process.argv.slice(2));
  if(parsed.help)console.log('--url URL --label NAME [--root TREE] [--views a,b] [--viewport WxH] [--settle-ms N] [--quiet-ms N] [--headed]');
  else await run(parsed);
}
