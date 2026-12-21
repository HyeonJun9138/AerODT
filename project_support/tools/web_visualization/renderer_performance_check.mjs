/**
 * Read-only, isolated-browser comparison of the served renderer and staged JS.
 *
 * node project_support/tools/web_visualization/renderer_performance_check.mjs --baseline-root ORIGINAL_COPY --dry-run
 * node project_support/tools/web_visualization/renderer_performance_check.mjs \
 *   --url http://127.0.0.1:18766/?diagnostics --baseline-root ORIGINAL_COPY --output path/to/result.json
 *
 * Only GET/HEAD/OPTIONS can reach the server. The actual scenario is never
 * started, paused, edited, or replaced: synthetic display samples live in this
 * disposable browser page. Do not run beside other GPU measurements.
 * This measures the LOCAL headless Edge renderer, not the remote desktop FPS.
 */
import {access,readFile,writeFile,mkdir,rename,open,stat} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import os from 'node:os';
import {PERFORMANCE_LIMITS,PERFORMANCE_PRESETS,performanceProfile} from '../../../digital_twin/visualization/web/performance_profile.js';
import {BUILDING_PROFILES,BUILDING_DISTANCES} from '../../../digital_twin/visualization/web/building_streaming.js';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const DEFAULT_BROWSER='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SAFE_METHODS=new Set(['GET','HEAD','OPTIONS']);

function options(argv){
  const out={url:'http://127.0.0.1:18766/?diagnostics',root:ROOT,baselineRoot:null,browser:DEFAULT_BROWSER,
    output:path.join(ROOT,'data/workspace/visualization_checks/renderer_performance.json'),
    counts:[100,400],variants:['original','modified'],warmupMs:12000,sampleMs:7000,settleMs:0,
    startupMs:60000,buildings:'retain',buildingProvider:null,profileFile:null,headless:true,dryRun:false,uiSmoke:false,cpuProfile:false,
    visualCapture:false,modelTransferTrace:false,fallbackTrace:false,flightSwitchSmoke:false,drawCommandTrace:false,modelCountStrata:false,injectDistantKp2a:false,
    fixtureAssets:null,viewport:{width:1600,height:900},
    modelOverrideRequest:null,modelOverrideFile:null};
  const values=new Set(['url','root','baseline-root','browser','output','counts','variants','buildings','building-provider','warmup-ms','sample-ms','settle-ms','startup-ms','playwright','viewport','profile-file','fixture-assets','model-override-request','model-override-file']);
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(arg==='--dry-run'){out.dryRun=true;continue;}
    if(arg==='--ui-smoke'){out.uiSmoke=true;continue;}
    if(arg==='--cpu-profile'){out.cpuProfile=true;continue;}
    if(arg==='--visual-capture'){out.visualCapture=true;continue;}
    if(arg==='--inject-distant-kp2a'){out.injectDistantKp2a=true;continue;}
    if(arg==='--model-transfer-trace'){out.modelTransferTrace=true;continue;}
    if(arg==='--fallback-trace'){out.fallbackTrace=true;continue;}
    if(arg==='--flight-switch-smoke'){out.flightSwitchSmoke=true;continue;}
    if(arg==='--draw-command-trace'){out.drawCommandTrace=true;continue;}
    if(arg==='--model-count-strata'){out.modelCountStrata=true;continue;}
    if(arg==='--headed'){out.headless=false;continue;}
    if(arg==='--help'||arg==='-h'){out.help=true;continue;}
    const key=arg.startsWith('--')?arg.slice(2):'';
    if(!values.has(key)||!argv[i+1]||argv[i+1].startsWith('--'))throw new Error(`Unknown/incomplete option: ${arg}`);
    const value=argv[++i];
    if(key==='counts')out.counts=value.split(',').map(Number);
    else if(key==='variants')out.variants=value.split(',');
    else if(key==='fixture-assets'){
      const ids=value.split(',');
      if(ids.some(id=>!/^[-a-zA-Z0-9_]+$/.test(id))||new Set(ids).size!==ids.length)
        throw new Error('Invalid fixture assets');
      out.fixtureAssets=ids;
    }
    else if(key==='baseline-root')out.baselineRoot=value;
    else if(key==='model-override-request')out.modelOverrideRequest=value;
    else if(key==='model-override-file')out.modelOverrideFile=value;
    else if(key==='building-provider')out.buildingProvider=value;
    else if(key==='profile-file')out.profileFile=value;
    else if(key==='viewport'){
      if(!/^\d+x\d+$/.test(value))throw new Error('Viewport must be WIDTHxHEIGHT');
      const [width,height]=value.split('x').map(Number);
      if(width<320||height<240||width>8192||height>8192)throw new Error('Viewport dimensions are out of range');
      out.viewport={width,height};
    }
    else if(key.endsWith('-ms'))out[key.replace(/-m/,'M')]=Number(value);
    else out[key]=value;
  }
  if(out.help)return out;
  const url=new URL(out.url);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Use an HTTP(S) URL without embedded credentials');
  url.searchParams.set('diagnostics','');out.url=url.href;
  if(!out.counts.length||out.counts.some(n=>!Number.isInteger(n)||n<1||n>1000))throw new Error('Counts must be integers from 1 through 1,000');
  if(out.variants.some(v=>!['original','modified'].includes(v)))throw new Error('Variants must be original and/or modified');
  if(out.variants.includes('original')&&!out.baselineRoot)throw new Error('Pass --baseline-root with the captured original source tree; the live server is not an immutable baseline');
  if(!['retain','off','on'].includes(out.buildings))throw new Error('Buildings must be retain, off, or on');
  if(out.buildingProvider!==null&&!['osm','vworld','vworld_3d','vworld_hybrid'].includes(out.buildingProvider))throw new Error('Unknown building provider');
  for(const key of ['warmupMs','sampleMs','startupMs'])if(!Number.isFinite(out[key])||out[key]<1000||out[key]>120000)throw new Error(`${key} must be between 1,000 and 120,000`);
  if(!Number.isFinite(out.settleMs)||out.settleMs<0||out.settleMs>120000)throw new Error('settleMs must be between 0 and 120,000');
  for(const key of ['root','output','browser'])out[key]=path.resolve(out[key]);
  if(out.baselineRoot)out.baselineRoot=path.resolve(out.baselineRoot);
  if(out.profileFile){if(!path.isAbsolute(out.profileFile))throw new Error('Profile file must be an absolute path');out.profileFile=path.resolve(out.profileFile);}
  if(out.baselineRoot===out.root)throw new Error('The original and modified source roots must be different');
  if(Boolean(out.modelOverrideRequest)!==Boolean(out.modelOverrideFile))throw new Error('Both model override request and file are required');
  if(out.modelOverrideRequest&&!/^\/visual-assets\/[a-zA-Z0-9_/-]+\.glb$/.test(out.modelOverrideRequest))
    throw new Error('Model override request must be a safe /visual-assets/*.glb path');
  if(out.modelOverrideFile){
    if(!path.isAbsolute(out.modelOverrideFile)||path.extname(out.modelOverrideFile).toLowerCase()!=='.glb')
      throw new Error('Model override file must be an absolute GLB path');
    out.modelOverrideFile=path.resolve(out.modelOverrideFile);
  }
  return out;
}

function rendererCaptureMode(options){
  return {visualCapture:Boolean(options.visualCapture),modelTransferTrace:Boolean(options.modelTransferTrace),fallbackTrace:Boolean(options.fallbackTrace),
    drawCommandTrace:Boolean(options.drawCommandTrace),
    performanceComparable:!options.flightSwitchSmoke&&!options.drawCommandTrace&&!options.visualCapture&&!options.modelTransferTrace&&!options.fallbackTrace};
}

// Diagnostic only: classify Cesium DrawCommand.execute invocations, without touching the
// source geometry or using private frame-state collections. A trace adds
// per-command CPU work, so its frame timings are not an FPS comparison. The
// parallel shader linker may defer some invocations before a GPU draw.
function createDrawCommandTrace(C){
  const proto=C?.DrawCommand?.prototype;
  if(typeof proto?.execute!=='function')return null;
  const passNames=Object.fromEntries(Object.entries(C.Pass??{}).map(([name,value])=>[value,name]));
  const original=proto.execute;
  let active=null;
  const replacement=function(...args){
    if(active){
      const pass=passNames[this.pass]??String(this.pass),owner=this.owner,id=owner?.id;
      const type=owner?.constructor?.name??'none';
      const category=typeof id==='string'&&id.startsWith('renderer-bench-')?'fixture-uam':typeof id;
      const key=`${pass}|${type}|${category}`;
      active.byPass[pass]=(active.byPass[pass]??0)+1;
      active.byOwner[key]=(active.byOwner[key]??0)+1;
    }
    return original.apply(this,args);
  };
  proto.execute=replacement;
  return {begin(){active={byPass:{},byOwner:{}};},finish(){const result=active;active=null;return result;},
    release(){active=null;if(proto.execute===replacement)proto.execute=original;}};
}
// Serialized as an init script for the isolated browser. No application source
// depends on this recorder; it only observes completed attachment transitions.
function createModelTransferRecorder(){
  let phase=null;
  return {
    begin(start){phase={start,promotions:0,demotions:0,pendingPromotions:0,pendingDemotions:0,events:[]};},
    transfer(before,after){
      if(!phase||before===after)return;
      if(after){phase.promotions++;phase.pendingPromotions++;}
      else{phase.demotions++;phase.pendingDemotions++;}
    },
    frame(now,previous,shownModels){
      if(!phase)return;
      const gapMs=previous===null?null:now-previous;
      const promotions=phase.pendingPromotions,demotions=phase.pendingDemotions;
      if((promotions||demotions||(gapMs!==null&&gapMs>=200))&&phase.events.length<256)
        phase.events.push({offsetMs:now-phase.start,gapMs,promotions,demotions,shownModels});
      phase.pendingPromotions=0;phase.pendingDemotions=0;
    },
    finish(){
      if(!phase)return null;
      const result={promotions:phase.promotions,demotions:phase.demotions,events:phase.events};phase=null;
      return result;
    }
  };
}
// Kept separate from FPS probes: a bounded snapshot of the rare blank state
// is enough to distinguish committed display loss from an unfinished scan.
function createFallbackRecorder(){
  let phase=null;
  return {
    begin(start){phase={start,events:[]};},
    capture(now,scene,count){
      if(!phase||phase.events.length>=64)return;
      const items=[];
      for(const item of scene.items.values()){
        const visible=item.lod!=='hidden'&&scene.layers[item.entity.kind]?.visible;
        const shown=Boolean(item.model&&item.model.ready!==false&&item.model.show&&item.modelAttached!==false);
        if(!visible||item.lod!=='model'||shown||item.billboard?.show||item.point?.show)continue;
        items.push({id:item.entity.entity_id,kind:item.entity.kind,lod:item.lod,previousLod:item.previousLod??null,
          selected:item.selected===true,inFrameItems:scene.frameItems.includes(item),
          model:!!item.model,modelReady:item.model?.ready??null,modelShown:item.model?.show??null,
          modelAttached:item.modelAttached,modelTexturesReady:item.modelTexturesReady??null,
          billboard:!!item.billboard,billboardShown:item.billboard?.show??null,pointShown:item.point?.show??null,
          failed:item.failed===true,pixels:item.pixels??null});
        if(items.length>=8)break;
      }
      phase.events.push({offsetMs:now-phase.start,count,scanActive:Boolean(scene.lodScan),items});
    },
    finish(){if(!phase)return null;const events=phase.events;phase=null;return events;}
  };
}
function blockRendererWebSocket(route,trial){
  if(trial)trial.network.blockedWebSockets++;
  route.close();
}
function rendererTrackingWorkerPrelude(){
  // A worker's sockets bypass Playwright page/context routeWebSocket. Keep the
  // tracking worker alive without opening its otherwise read-only live stream.
  return `globalThis.WebSocket=class RendererBenchmarkSocket {
    constructor(){this.readyState=0;queueMicrotask(()=>{if(this.readyState===0){this.readyState=1;this.onopen?.();}});}
    close(){if(this.readyState===3)return;this.readyState=3;this.onclose?.();}
  };\n`;
}
function rendererVideoOffsetMs(startedAt,phaseStartedAt){
  const offset=Date.parse(phaseStartedAt)-Date.parse(startedAt);
  if(!Number.isFinite(offset)||offset<0)throw new Error('Invalid video phase timestamp');
  return offset;
}
async function verifyRendererVideoFile(file){
  const info=await stat(file);
  if(!info.isFile()||info.size<1024)throw new Error('Visual capture file is empty or truncated');
  const handle=await open(file,'r');
  try{
    const header=Buffer.alloc(4);await handle.read(header,0,4,0);
    if(!header.equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))throw new Error('Visual capture is not a WebM container');
  }finally{await handle.close();}
  return {bytes:info.size};
}

async function readRendererProfile(filePath){
  if(!filePath)return {performance:{preset:'balanced'},buildings:null};
  if(!path.isAbsolute(filePath))throw new Error('Profile file must be an absolute path');
  let input;
  try{input=JSON.parse(await readFile(filePath,'utf8'));}
  catch(error){throw new Error(`Cannot read renderer profile: ${error.message}`);}
  if(!input||typeof input!=='object'||Array.isArray(input)||!input.performance||!input.buildings)
    throw new Error('Renderer profile must have performance and buildings objects');
  const {performance,buildings}=input;
  if(!performance||typeof performance!=='object'||Array.isArray(performance)||
    !['custom',...Object.keys(PERFORMANCE_PRESETS)].includes(performance.preset))throw new Error('Invalid performance preset');
  for(const [key,value] of Object.entries(performance)){
    if(key==='preset')continue;
    const limit=PERFORMANCE_LIMITS[key];
    if(!Object.hasOwn(PERFORMANCE_LIMITS,key)||typeof value!=='number'||!Number.isFinite(value)||value<limit[0]||value>limit[1]||
      Math.abs((value-limit[0])/limit[2]-Math.round((value-limit[0])/limit[2]))>1e-6)
      throw new Error(`Invalid performance value: ${key}`);
  }
  if(!buildings||typeof buildings!=='object'||Array.isArray(buildings)||
    !Object.hasOwn(BUILDING_PROFILES,buildings.quality)||
    !(buildings.distance==='auto'||Object.hasOwn(BUILDING_DISTANCES,buildings.distance))||
    Object.keys(buildings).some(key=>!['quality','distance'].includes(key)))throw new Error('Invalid building quality or distance');
  if(Object.keys(input).some(key=>!['performance','buildings'].includes(key)))throw new Error('Unknown renderer profile field');
  return {performance,buildings};
}

async function playwright(options){
  const modulePath=options.playwright??process.env.PLAYWRIGHT_MODULE_PATH??
    path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs');
  const specifier=path.isAbsolute(modulePath)?pathToFileURL(modulePath).href:modulePath;
  const imported=await import(specifier);
  if(!imported.chromium)throw new Error('The specified Playwright module does not export chromium');
  return imported;
}

function safeUrl(value){
  try{const u=new URL(value);return `${u.origin}${u.pathname}`;}catch{return String(value).split('?')[0];}
}
function recordRendererHttpStatus(trial,response){
  if(!trial)return;
  const status=response.status();
  if(status<400)return;
  const network=trial.network;
  network.httpErrorResponses=(network.httpErrorResponses??0)+1;
  const method=response.request().method(),url=safeUrl(response.url());
  const errors=network.httpErrors??(network.httpErrors=[]);
  const existing=errors.find(item=>item.status===status&&item.method===method&&item.url===url);
  if(existing)existing.count++;
  else if(errors.length<32)errors.push({status,method,url,count:1});
}
function safeMessage(message){
  return String(message).replace(/https?:\/\/[^\s'"<>]+/g,safeUrl).split('\n')[0].slice(0,280);
}

function rendererShaderCompileStats(globe=globalThis.aerodtDiagnostics?.globe){
  const stats=globe?.parallelCompile?.stats?.();
  return stats&&typeof stats==='object'?{...stats}:null;
}
function summarizeRendererModelFrames(samples=[]){
  const groups=new Map();
  for(const row of samples){
    if(!Array.isArray(row)||row.length!==4)continue;
    const [intervalMs,shownModels,pendingModels,preparingModels]=row;
    if(!Number.isFinite(intervalMs)||intervalMs<=0||!Number.isInteger(shownModels)||shownModels<0||
      !Number.isInteger(pendingModels)||pendingModels<0||!Number.isInteger(preparingModels)||preparingModels<0)continue;
    const modelPreparation=pendingModels+preparingModels?'in_progress':'idle';
    const key=`${shownModels}:${modelPreparation}`;
    if(!groups.has(key))groups.set(key,{shownModels,modelPreparation,intervals:[]});
    groups.get(key).intervals.push(intervalMs);
  }
  return [...groups.values()].sort((a,b)=>a.shownModels-b.shownModels||a.modelPreparation.localeCompare(b.modelPreparation))
    .map(({shownModels,modelPreparation,intervals})=>{
      const sorted=intervals.sort((a,b)=>a-b),samples=sorted.length;
      const meanMs=sorted.reduce((sum,ms)=>sum+ms,0)/samples;
      return {shownModels,modelPreparation,samples,meanMs,p95Ms:sorted[Math.ceil(samples*.95)-1],
        maxMs:sorted.at(-1),fps:1000/meanMs};
    });
}
function rendererModelCountLabels(phase){
  return {peakShownModels:phase.max?.shownModels??null,endShownModels:phase.last?.shownModels??null};
}
function invalidRendererPhase(phase){
  const reasons=[];
  if(!phase.frames)reasons.push('no_frames');
  if(!phase.frame?.samples)reasons.push('no_intervals');
  if(phase.invalidCameraFrames>0)reasons.push('unstable_camera');
  if(phase.hiddenFrames>0||phase.hiddenDuringMeasurement)reasons.push('hidden_page');
  return reasons;
}

// A focus animation can be stretched by the very frame stalls being measured.
// Keep those stalls in the raw trial, but do not compare its FPS with a trial
// that spent the interval at the target camera distance and model count.
function rendererPhaseComparisonReasons(phase){
  if(!phase?.selectedId)return [];
  const reasons=[];
  if(phase.cameraStart?.approaching && !phase.cameraStart?.tracking)
    reasons.push('started_during_previous_camera_transition');
  if(phase.approachSettledMs==null || phase.cameraEnd?.approaching || !phase.cameraEnd?.tracking)
    reasons.push('camera_transition_incomplete');
  else if(phase.elapsedMs-phase.approachSettledMs<Math.min(500,phase.elapsedMs*.2))
    reasons.push('insufficient_settled_interval');
  return reasons;
}
function markRendererFailure(trial,stage,error){
  trial.stage=stage;
  trial.completed=false;
  trial.failure={stage,name:error.name??'Error',message:safeMessage(error.message??error)};
}
async function save(output,result){
  await mkdir(path.dirname(output),{recursive:true});
  const temporary=`${output}.tmp`;
  await writeFile(temporary,JSON.stringify(result,null,2)+'\n','utf8');
  await rename(temporary,output);
}

// A diagnostics handle exists before the loading veil hands off to ENTRY.fly.
// Only a hidden veil and a finished, non-aborted entry establish a stable camera.
function rendererStartupReady(){
  const d=globalThis.aerodtDiagnostics,g=d?.globe,loading=globalThis.document?.getElementById('loading');
  return Boolean(d?.client&&g?.entityScene?.assets?.size&&loading?.hidden===true
    &&loading.dataset.phase==='leaving'&&g.entryAbort?.signal&&!g.entryAbort.signal.aborted
    &&g.entryActive===false&&!g.transitioning&&!globalThis.document.hidden);
}

async function enterRendererUam(page,{timeoutMs=60000,startupErrors=()=>[]}={}){
  const started=Date.now(),deadline=started+timeoutMs;
  const fail=(stage,message)=>Object.assign(new Error(`${stage}: ${message}`),{stage});
  while(Date.now()<deadline){
    const choice=await page.evaluate(()=>{
      const dialog=document.getElementById('welcome');
      if(!dialog?.open)return {open:false};
      const button=dialog.querySelector('[data-domain-choice="uam"]');
      return {open:true,phase:dialog.dataset.phase,buttonPresent:Boolean(button),buttonDisabled:Boolean(button?.disabled)};
    });
    if(choice.open){
      if(!choice.buttonPresent||choice.buttonDisabled)throw fail('domain_choice','UAM button is missing or disabled');
      if(choice.phase==='ready'){
        try{await page.click('[data-domain-choice="uam"]');}
        catch(error){throw fail('domain_choice',`UAM button could not be selected: ${error.message}`);}
        try{
          await page.waitForFunction(()=>!document.getElementById('welcome')?.open,null,{timeout:Math.max(1,deadline-Date.now())});
          await page.waitForFunction(rendererStartupReady,null,{timeout:Math.max(1,deadline-Date.now())});
        }
        catch(error){throw fail('entry',`UAM entry did not complete: ${error.message}`);}
        return {selected:true,waitMs:Date.now()-started};
      }
    }
    else if(await page.evaluate(rendererStartupReady))return {selected:false,waitMs:Date.now()-started};
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const errors=startupErrors();
  if(errors.length)throw fail('startup',`UAM choice did not appear after a browser error: ${errors[0]}`);
  throw fail('domain_choice','timed out waiting for UAM choice or completed entry');
}

async function settingsSmoke(page,output){
  const startedAt=new Date().toISOString(),observations={startedAt};
  await page.locator('#settings').click();
  // SettingsWindows presents a cloned window; the original ID controls are a
  // hidden template. Operate the visible copy, which forwards normal events.
  const panel=page.locator('[data-settings-source-id="settings-panel"]:visible');
  await panel.locator('.performance-settings .performance-detail > summary').click();
  observations.sliders=await panel.locator('.performance-settings input[type="range"]').evaluateAll(inputs=>
    inputs.map(input=>({id:input.id,enabled:!input.disabled,value:input.value})));
  const preset=panel.locator('[data-settings-source-id="performance-preset"]');
  await preset.selectOption('fleet');
  await page.waitForFunction(()=>{
    const g=aerodtDiagnostics.globe;
    return g.performanceOptions.preset==='fleet'&&g.performanceOptions.hybridDistance===1000&&g.entityScene.performance.maxModels===24;
  });
  observations.fleet=await page.evaluate(()=>({profile:aerodtDiagnostics.globe.performanceOptions,
    entityMaxModels:aerodtDiagnostics.globe.entityScene.performance.maxModels,storage:JSON.parse(localStorage.getItem('aerodt.performance.v1'))}));
  const radius=panel.locator('[data-settings-source-id="performance-hybridDistance"]');
  await radius.scrollIntoViewIfNeeded();await radius.press('Home');
  for(let i=0;i<6;i++)await radius.press('ArrowRight');
  await page.waitForFunction(()=>{
    const g=aerodtDiagnostics.globe,s=JSON.parse(localStorage.getItem('aerodt.performance.v1'));
    return g.performanceOptions.preset==='custom'&&g.performanceOptions.hybridDistance===2000&&s.preset==='custom'&&s.hybridDistance===2000;
  });
  observations.custom=await page.evaluate(()=>({profile:aerodtDiagnostics.globe.performanceOptions,
    entityMaxModels:aerodtDiagnostics.globe.entityScene.performance.maxModels,storage:JSON.parse(localStorage.getItem('aerodt.performance.v1')),
    selectedPreset:document.getElementById('performance-preset').value,sliderValue:document.getElementById('performance-hybridDistance').value}));
  const quality=panel.locator('[data-settings-source-id="display-quality"]');
  await quality.selectOption('sharp');
  observations.sharp=await page.evaluate(()=>{
    const g=aerodtDiagnostics.globe,r=g.displayResolution;
    r.applyMotion(.7);
    return {mode:r.mode,base:r.profile.pixelRatio,applied:g.viewer.resolutionScale};
  });
  await quality.selectOption('auto');
  await preset.scrollIntoViewIfNeeded();
  observations.layout=await panel.evaluate(panel=>{
    const r=panel.getBoundingClientRect();
    return {bounds:{x:r.x,y:r.y,width:r.width,height:r.height},viewport:{width:innerWidth,height:innerHeight},
      panelWithinViewport:r.x>=-1&&r.y>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,
      horizontalOverflow:panel.scrollWidth>panel.clientWidth+1||document.documentElement.scrollWidth>innerWidth+1};
  });
  observations.screenshot=path.join(path.dirname(output),'renderer_settings_ui_smoke.png');
  await page.screenshot({path:observations.screenshot});
  observations.passed=observations.sliders.length===10&&observations.sliders.every(slider=>slider.enabled)
    &&observations.sharp.mode==='sharp'&&Math.abs(observations.sharp.base-observations.sharp.applied)<1e-6
    &&observations.layout.panelWithinViewport&&!observations.layout.horizontalOverflow;
  observations.backendWritesSent=0;observations.finishedAt=new Date().toISOString();
  await save(path.join(path.dirname(output),'renderer_settings_ui_smoke.json'),observations);
  if(!observations.passed)throw new Error('Performance settings UI smoke failed');
  return observations;
}

// Run against real Cesium models in the disposable page. Only display state is
// changed; the request router below blocks all backend writes and WebSockets.
async function flightSwitchSmoke(page){
  const observation=await page.evaluate(async()=>{
    const C=globalThis.Cesium,g=globalThis.aerodtDiagnostics?.globe;
    if(!C?.Model?.fromGltfAsync||!g?.flightLayer)throw new Error('Cesium flight layer unavailable');
    const ids=['joby_s4','kp2a'];
    if(ids.some(id=>!g.flightLayer.assets(id)?.flight_visual?.uri))
      throw new Error('Expected authored flight models are missing');
    const sample={position:{longitude:126.96,latitude:37.52,altitude_m:350},
      heading_deg:0,pitch_deg:0,roll_deg:0,time_s:0,stage:'cruise',color:'#7fe0a3'};
    const plan=(id,name)=>({aircraft:{asset_id:id},vehicle:{id:name},legs:[]});
    const original=C.Model.fromGltfAsync;
    let releaseOld,oldModel=null;
    const oldGate=new Promise(resolve=>{releaseOld=resolve;});
    const requests=[];
    C.Model.fromGltfAsync=function(options){
      const name=options.id?.aerodtFlight?.plan;
      if(name==='FLIGHT-SWITCH-A'||name==='FLIGHT-SWITCH-B')requests.push(name);
      const pending=original.call(this,options);
      if(name!=='FLIGHT-SWITCH-A')return pending;
      return Promise.resolve(pending).then(async model=>{oldModel=model;await oldGate;return model;});
    };
    const waitFor=async(predicate,timeoutMs)=>{
      const end=Date.now()+timeoutMs;
      while(Date.now()<end){if(predicate())return true;await new Promise(resolve=>setTimeout(resolve,50));}
      return Boolean(predicate());
    };
    const observed={requests,firstStarted:false,secondStarted:false,secondReady:false,oldDestroyed:false};
    try{
      g.showFlightPlan(plan(ids[0],'FLIGHT-SWITCH-A'));g.moveFlight(sample);
      observed.firstStarted=g.flightLayer.modelLoading&&requests.includes('FLIGHT-SWITCH-A');
      g.showFlightPlan(plan(ids[1],'FLIGHT-SWITCH-B'));g.moveFlight(sample);
      observed.secondStarted=g.flightLayer.modelLoading&&requests.includes('FLIGHT-SWITCH-B');
      if(!observed.secondStarted)return {...observed,passed:false,error:'Second model did not start before the first settled'};
      observed.secondReady=await waitFor(()=>g.flightLayer.model?.id?.aerodtFlight?.plan==='FLIGHT-SWITCH-B'
        &&g.flightLayer.model.ready,18000);
      releaseOld();
      observed.oldDestroyed=await waitFor(()=>oldModel?.isDestroyed?.(),18000);
      observed.passed=observed.firstStarted&&observed.secondReady&&observed.oldDestroyed
        &&g.flightLayer.model?.id?.aerodtFlight?.plan==='FLIGHT-SWITCH-B'&&!g.flightLayer.modelFailed;
      return observed;
    }finally{
      releaseOld();C.Model.fromGltfAsync=original;g.showFlightPlan(null);
    }
  });
  return observation;
}

// Serialized into the inspected page by Playwright. No network calls belong in
// this function: only application display methods and Cesium's local renderer.
function installBrowserProbe({count,fixture,fixtureAssets,buildings,buildingProvider,profile,modelTransferTrace,fallbackTrace,drawCommandTrace,modelCountStrata}){
  const diagnostics=globalThis.aerodtDiagnostics,C=globalThis.Cesium,g=diagnostics.globe;
  const scene=g.entityScene,v=g.viewer;
  diagnostics.client.setPaused(true);
  if(globalThis.rendererBenchmark)globalThis.rendererBenchmark.dispose();
  const available=[...scene.items.values()].filter(item=>item.entity.kind==='uam'&&item.entity.source==='scenario'&&scene.assets.has(item.entity.visual_asset_id));
  let templates=fixture?.templates??(fixtureAssets?.map(id=>{
    const asset=scene.assets.get(id);
    if(!asset?.flight_visual?.uri)throw new Error(`Fixture asset has no flight model: ${id}`);
    return {kind:'uam',source:'scenario',provenance:'fixture',quality:'valid',visual_asset_id:asset.asset_id};
  })??available.slice(0,100).map(item=>structuredClone(item.entity)));
  let fixtureKind=fixture?.fixtureKind??(fixtureAssets?'catalog-explicit-synthetic-uam':'captured-existing-scenario');
  if(!templates.length&&!fixtureAssets){
    // An idle server must stay idle. If no scenario is displayed, reuse real
    // authored UAM flight-model catalog entries without preparing a backend day.
    let assets=['projectairsim_airtaxi','joby_s4','kp2a','evtol','x_57'].map(id=>scene.assets.get(id)).filter(asset=>asset?.flight_visual?.uri);
    if(!assets.length)assets=[...scene.assets.values()].filter(asset=>asset.flight_visual?.uri).slice(0,5);
    templates=assets.map(asset=>({kind:'uam',source:'scenario',provenance:'fixture',quality:'valid',visual_asset_id:asset.asset_id}));
    fixtureKind='catalog-seeded-synthetic-uam';
  }
  if(!templates.length)throw new Error('No authored UAM flight-model catalog entry is available for the visual fixture');
  for(const template of templates)if(!scene.assets.has(template.visual_asset_id))throw new Error('A baseline fixture asset is missing from this page catalog');
  const centre=fixture?.centre??{longitude:126.978,latitude:37.5665,height:350};
  const currentEpoch=Number(scene.samples.epoch);
  const epoch=(Number.isFinite(currentEpoch)?currentEpoch:0)+1;
  scene.ownSource?.('scenario');
  g.stopTracking();g.motion.cancel();v.camera.cancelFlight();
  const buildingSettings=fixture?.buildingSettings??{enabled:g.buildingsEnabled,provider:g.buildingProvider,appearance:structuredClone(g.buildingAppearance)};
  g.setBuildingsProvider(buildingProvider??buildingSettings.provider);
  g.setBuildingAppearance({...buildingSettings.appearance,...profile.buildings});
  g.setBuildingsEnabled(buildings==='off'?false:buildings==='on'?true:buildingSettings.enabled);
  g.setEntityDisplay('uam',{all:true,models:true,labels:true});
  // Terrain, imagery, routes and vertiports remain. Building settings are copied
  // from the first original page unless an explicit isolated run disables them.
  g.viewer.camera.cancelFlight();
  const profileApplied=Boolean(g.setPerformanceOptions);
  if(profileApplied)g.setPerformanceOptions(profile.performance);
  const started=performance.now();let sequence=0,phase=null,disposed=false;
  const modelTransfers=modelTransferTrace?globalThis.rendererModelTransferRecorder?.():null;
  if(modelTransferTrace&&!modelTransfers)throw new Error('Model transfer recorder was not installed');
  const fallbackRecorder=fallbackTrace?globalThis.rendererFallbackRecorder?.():null;
  if(fallbackTrace&&!fallbackRecorder)throw new Error('Fallback recorder was not installed');
  const drawCommands=drawCommandTrace?globalThis.rendererDrawCommandTrace?.(C):null;
  if(drawCommandTrace&&!drawCommands)throw new Error('Cesium DrawCommand is unavailable');
  const onVisibility=()=>{if(phase&&document.hidden)phase.hiddenDuringMeasurement=true;};
  document.addEventListener('visibilitychange',onVisibility);
  const columns=Math.ceil(Math.sqrt(count)),spacing=55;
  const identities=Array.from({length:count},(_,i)=>`renderer-bench-${count}-${i}`);
  function entitiesAt(t){
    return identities.map((id,i)=>{
      const angle=t*.12+i*2.399963229728653;
      const east=((i%columns)-(columns-1)/2)*spacing+100*Math.cos(angle);
      const north=(Math.floor(i/columns)-(Math.ceil(count/columns)-1)/2)*spacing+100*Math.sin(angle);
      const longitude=centre.longitude+east/(111320*Math.cos(centre.latitude*Math.PI/180));
      const latitude=centre.latitude+north/111320,altitude=centre.height+20*Math.sin(angle*.4);
      const p=C.Cartesian3.fromDegrees(longitude,latitude,altitude);
      const dt=.01,next=angle+dt*.12;
      const pn=C.Cartesian3.fromDegrees(centre.longitude+(((i%columns)-(columns-1)/2)*spacing+100*Math.cos(next))/(111320*Math.cos(centre.latitude*Math.PI/180)),
        centre.latitude+(Math.floor(i/columns)-(Math.ceil(count/columns)-1)/2)*spacing/111320+100*Math.sin(next)/111320,
        centre.height+20*Math.sin(next*.4));
      return {...templates[i%templates.length],entity_id:id,name:`Renderer Bench ${i+1}`,kind:'uam',source:'scenario',provenance:'fixture',quality:'valid',
        continuity_id:1,discontinuity:false,surface_reference:null,longitude_deg:longitude,latitude_deg:latitude,altitude_m:altitude,
        position_ecef_m:[p.x,p.y,p.z],velocity_ecef_mps:[(pn.x-p.x)/dt,(pn.y-p.y)/dt,(pn.z-p.z)/dt],
        orientation_source:'attitude',heading_deg:((90-angle*180/Math.PI)%360+360)%360,pitch_deg:0,roll_deg:0,tilt_deg:85,rotor_radps:100};
    });
  }
  function inject(){
    if(disposed)return;
    const t=(performance.now()-started)/1000;
    scene.replace({epoch,sequence:++sequence,state_time:1000+t,clock_rate:1,entities:entitiesAt(t)});
  }
  const restores=[];
  function wrap(owner,key,label){
    if(!owner||typeof owner[key]!=='function')return;
    const original=owner[key];
    const replacement=function(...args){
      const measuring=phase,start=performance.now();
      try{return original.apply(this,args);}finally{
        if(measuring&&phase===measuring){
          const elapsed=performance.now()-start,bucket=measuring.cpu[label]??={calls:0,totalMs:0,maxMs:0,samplesMs:[]};
          bucket.calls++;bucket.totalMs+=elapsed;bucket.maxMs=Math.max(bucket.maxMs,elapsed);
          if(bucket.samplesMs.length<8192)bucket.samplesMs.push(elapsed);
        }
      }
    };
    owner[key]=replacement;restores.push(()=>{if(owner[key]===replacement)owner[key]=original;});
  }
  wrap(g,'frame','globe.frame');wrap(g,'paintInfrastructureFade','annotations');wrap(g,'select','selection');
  wrap(scene,'updatePositions','entities.positions');wrap(scene,'updateLod','entities.lod');wrap(scene,'replace','fixture.ingestion');
  wrap(scene.labelOcclusion,'update','labels.occlusion');wrap(v.scene,'pickPosition','scene.pickPosition');
  wrap(g.vertiportLayer,'tickLights','vertiports.lights');wrap(g.vertiportLayer,'show','vertiports.presentation');
  wrap(g.routeGeometryFade,'updateMeshes','routes.meshAppearance');wrap(g.scenarioPassengers,'update','passengers');
  wrap(g.vworldBuildings,'update','buildings.selection');
  if(modelTransfers){
    const original=scene.attachModelForFrame;
    const replacement=function(item,active){
      const before=Boolean(item?.model&&item.modelAttached!==false);
      try{return original.call(this,item,active);}finally{
        const after=Boolean(item?.model&&item.modelAttached!==false);
        modelTransfers.transfer(before,after);
      }
    };
    scene.attachModelForFrame=replacement;
    restores.push(()=>{if(scene.attachModelForFrame===replacement)scene.attachModelForFrame=original;});
  }
  inject();const injectionTimer=setInterval(inject,100);
  const summarize=values=>{
    if(!values.length)return {samples:0,meanMs:null,p50Ms:null,p95Ms:null,p99Ms:null,maxMs:null};
    const sorted=[...values].sort((a,b)=>a-b);
    return {samples:sorted.length,meanMs:sorted.reduce((sum,n)=>sum+n,0)/sorted.length,
      p50Ms:sorted[Math.floor(sorted.length*.5)],p95Ms:sorted[Math.ceil(sorted.length*.95)-1],
      p99Ms:sorted[Math.ceil(sorted.length*.99)-1],maxMs:sorted.at(-1)};
  };
  function counts(){
    const out={items:scene.items.size,visible:0,requestedModels:0,residentModels:0,readyModels:0,shownModels:0,pendingModels:0,preparingModels:0,
      invalidFallbacks:0,invalidPositions:0};
    for(const item of scene.items.values()){
      const visible=item.lod!=='hidden'&&scene.layers[item.entity.kind]?.visible;
      const shown=Boolean(item.model&&item.model.ready!==false&&item.model.show&&item.modelAttached!==false);
      if(visible)out.visible++;
      if(item.lod==='model')out.requestedModels++;
      if(item.model){out.residentModels++;if(item.model.ready===true)out.readyModels++;else out.preparingModels++;}
      if(shown)out.shownModels++;
      if(item.loading)out.pendingModels++;
      if(visible&&item.lod==='model'&&!shown&&!item.billboard?.show&&!item.point?.show)out.invalidFallbacks++;
      if(![item.position?.x,item.position?.y,item.position?.z].every(Number.isFinite))out.invalidPositions++;
    }
    return out;
  }
  const overviewCentre=C.Cartesian3.fromDegrees(centre.longitude,centre.latitude,centre.height);
  let overviewPosition,overviewDirection;
  const vector=value=>[value.x,value.y,value.z];
  function cameraPose(){
    const camera=v.camera,p=camera.positionCartographic,selected=scene.items.get(g.selected);
    return {longitudeDeg:C.Math.toDegrees(p.longitude),latitudeDeg:C.Math.toDegrees(p.latitude),heightM:p.height,
      positionWC:vector(camera.positionWC),directionWC:vector(camera.directionWC),upWC:vector(camera.upWC),
      heading:camera.heading,pitch:camera.pitch,roll:camera.roll,
      centreDistanceM:C.Cartesian3.distance(camera.positionWC,overviewCentre),
      selectedDistanceM:selected?C.Cartesian3.distance(camera.positionWC,selected.position):null,
      entryActive:Boolean(g.entryActive),motionActive:Boolean(g.motion.active),approaching:Boolean(g.approach),tracking:Boolean(g.tracking),
      loadingHidden:document.getElementById('loading')?.hidden===true};
  }
  function overviewDrift(){
    return {positionM:C.Cartesian3.distance(v.camera.positionWC,overviewPosition),
      directionError:1-C.Cartesian3.dot(v.camera.directionWC,overviewDirection)};
  }
  function setOverview(){
    g.stopTracking();g.motion.cancel();v.camera.cancelFlight();
    v.camera.lookAt(overviewCentre,new C.HeadingPitchRange(0,-.65,1400));
    v.camera.lookAtTransform(C.Matrix4.IDENTITY);
    overviewPosition=C.Cartesian3.clone(v.camera.positionWC);overviewDirection=C.Cartesian3.clone(v.camera.directionWC);
    g.lastLod=0;v.scene.requestRender();
  }
  function assertOverview(){
    const pose=cameraPose(),drift=overviewDrift();
    if(pose.entryActive||!pose.loadingHidden||pose.motionActive||pose.approaching||pose.tracking
      ||pose.centreDistanceM<1000||pose.centreDistanceM>2000||drift.positionM>5||drift.directionError>1e-5)
      throw new Error(`Overview camera was overwritten or is unstable: ${JSON.stringify({pose,drift})}`);
    return pose;
  }
  function renderingQuality(){
    const tileInfo=tiles=>tiles?{shown:Boolean(tiles.show),tilesLoaded:tiles.tilesLoaded??null,
      maximumScreenSpaceError:tiles.maximumScreenSpaceError??null,memoryAdjustedScreenSpaceError:tiles.memoryAdjustedScreenSpaceError??null,
      cacheBytes:tiles.cacheBytes??null,totalMemoryUsageInBytes:tiles.totalMemoryUsageInBytes??null}:null;
    const footprints=g.vworldBuildings?.stats;
    return {canvas:{width:v.canvas.width,height:v.canvas.height,resolutionScale:v.resolutionScale},
      scenePrimitiveCollections:v.scene.primitives.length,viewerEntities:v.entities.values.length,
      modelCollectionPrimitives:Object.fromEntries(Object.entries(scene.layers).map(([kind,layer])=>[kind,layer.models.length])),
      buildingProvider:g.buildingProvider,buildingsEnabled:g.buildingsEnabled,footprintCells:typeof footprints==='function'?footprints.call(g.vworldBuildings):footprints??null,
      nativeBuildings:{osm:tileInfo(g.buildings?.tileset),vworld:tileInfo(g.vworld3d?.tileset)},
      terrain:{tileCacheSize:v.scene.globe.tileCacheSize,maximumScreenSpaceError:v.scene.globe.maximumScreenSpaceError,
        tilesLoaded:v.scene.globe.tilesLoaded,pendingTiles:g.pendingTiles??null},
      infrastructure:{vertiports:g.vertiportLayer?.owned?.size??null,
        vertiportEntities:g.vertiportLayer?.owned?[...g.vertiportLayer.owned.values()].reduce((sum,items)=>sum+items.length,0):null,
        routeEntities:g.routeLayer?.owned?.length??null}};
  }
  const removePostRender=v.scene.postRender.addEventListener(()=>{
    if(!phase)return;
    const began=performance.now(),now=began;
    const previous=phase.previous;
    if(previous!==null)phase.intervals.push(now-previous);
    phase.previous=now;phase.frames++;
    if(document.hidden)phase.hiddenFrames++;
    const sample=counts();phase.last=sample;
    if(previous!==null&&modelCountStrata)phase.modelFrameSamples.push([now-previous,sample.shownModels,sample.pendingModels,sample.preparingModels]);
    modelTransfers?.frame(now,previous,sample.shownModels);
    for(const [key,value] of Object.entries(sample))phase.max[key]=Math.max(phase.max[key]??0,value);
    if(sample.invalidFallbacks){
      phase.framesWithInvalidFallback++;
      fallbackRecorder?.capture(now,scene,sample.invalidFallbacks);
    }
    if(sample.invalidPositions)phase.framesWithInvalidPositions++;
    phase.scales.add(v.resolutionScale);
    if(g.renderBudget?.moving)phase.movingFrames++;
    if(phase.selectedId){
      const item=scene.items.get(phase.selectedId);
      if(item?.model?.ready===true&&item.model.show&&phase.firstSelectedReadyMs===null)phase.firstSelectedReadyMs=now-phase.start;
      if(!g.approach&&g.tracking&&phase.approachSettledMs===null)phase.approachSettledMs=now-phase.start;
    }
    const pose=cameraPose();phase.cameraEnd=pose;
    if(phase.name==='yaw_city'){
      const yaw=globalThis.rendererBenchmarkYaw;
      if(!yaw?.validatePose(pose))phase.invalidCameraFrames++;
      phase.yawExpectedDeg=yaw?.lastAppliedDegrees??null;
      phase.yawActualDeg=yaw?Math.atan2(Math.sin(pose.heading-yaw.heading),Math.cos(pose.heading-yaw.heading))*180/Math.PI:null;
    }
    phase.cameraRange.minHeightM=Math.min(phase.cameraRange.minHeightM,pose.heightM);
    phase.cameraRange.maxHeightM=Math.max(phase.cameraRange.maxHeightM,pose.heightM);
    phase.cameraRange.minCentreDistanceM=Math.min(phase.cameraRange.minCentreDistanceM,pose.centreDistanceM);
    phase.cameraRange.maxCentreDistanceM=Math.max(phase.cameraRange.maxCentreDistanceM,pose.centreDistanceM);
    if(pose.entryActive||!pose.loadingHidden)phase.invalidCameraFrames++;
    if(phase.name==='overview'){
      const drift=overviewDrift();phase.cameraRange.maxOverviewDriftM=Math.max(phase.cameraRange.maxOverviewDriftM,drift.positionM);
      if(pose.centreDistanceM<1000||pose.centreDistanceM>2000||drift.positionM>5||drift.directionError>1e-5)phase.invalidCameraFrames++;
    }
    if(phase.frames%30===0&&phase.observations.length<32)phase.observations.push({elapsedMs:now-phase.start,...sample,camera:pose});
    phase.probeCpuMs+=performance.now()-began;
  });
  setOverview();
  let renderer=null,vendor=null;
  try{
    const gl=v.canvas.getContext('webgl2')??v.canvas.getContext('webgl');
    const extension=gl?.getExtension('WEBGL_debug_renderer_info');
    renderer=gl?.getParameter(extension?.UNMASKED_RENDERER_WEBGL??gl.RENDERER)??null;
    vendor=gl?.getParameter(extension?.UNMASKED_VENDOR_WEBGL??gl.VENDOR)??null;
  }catch{}
  const api={
    fixture:{templates,centre,buildingSettings,fixtureKind},
    info:{count,fixtureKind,sourceTemplateCount:templates.length,sourceAssets:[...new Set(templates.map(e=>e.visual_asset_id))],
      fixtureEpoch:epoch,centre,profileApplied,profile:g.performanceOptions??null,cesiumVersion:C.VERSION,
      viewport:{width:v.canvas.clientWidth,height:v.canvas.clientHeight},viewerTargetFrameRate:v.targetFrameRate??null,
      renderer,vendor,
      buildingsEnabled:g.buildingsEnabled,buildingProvider:g.buildingProvider,buildingAppearance:g.buildingAppearance,
      terrainSource:g.activeTerrainSource??null,visibility:document.visibilityState,initialCamera:cameraPose()},
    counts,cameraPose,assertOverview,resetOverview:setOverview,
    prime(index){
      const id=identities[index%count];
      g.select(id,{focus:true});
      return id;
    },
    begin(name,index=null,{skipFocus=false}={}){
      if(phase)throw new Error('Finish the previous measurement phase first');
      if(name==='overview'){assertOverview();setOverview();}
      phase={name,start:performance.now(),previous:null,frames:0,intervals:[],cpu:{},max:{},last:null,observations:[],
        modelFrameSamples:modelCountStrata?[]:null,
        scales:new Set(),probeCpuMs:0,movingFrames:0,hiddenFrames:0,hiddenDuringMeasurement:document.hidden,
        framesWithInvalidFallback:0,framesWithInvalidPositions:0,
        cameraStart:cameraPose(),cameraEnd:null,invalidCameraFrames:0,
        cameraRange:{minHeightM:Infinity,maxHeightM:-Infinity,minCentreDistanceM:Infinity,maxCentreDistanceM:-Infinity,maxOverviewDriftM:0},
        selectedId:index===null?null:identities[index%count],firstSelectedReadyMs:null,approachSettledMs:null};
      modelTransfers?.begin(phase.start);
      fallbackRecorder?.begin(phase.start);
      drawCommands?.begin();
      if(phase.selectedId){
        if(skipFocus){
          if(g.selected!==phase.selectedId)throw new Error('Settled selection changed before measurement');
        }else g.select(phase.selectedId,{focus:true});
      }
      return {name,selectedId:phase.selectedId};
    },
    finish(){
      if(!phase)return null;
      const value=phase;value.hiddenDuringMeasurement||=document.hidden;phase=null;const elapsedMs=performance.now()-value.start;
      const transferResult=modelTransfers?.finish();
      const fallbackEvents=fallbackRecorder?.finish();
      const drawCommandResult=drawCommands?.finish();
      const frame=summarize(value.intervals),cpu={};
      for(const [key,bucket] of Object.entries(value.cpu))cpu[key]={...summarize(bucket.samplesMs),calls:bucket.calls,totalMs:bucket.totalMs,
        maxMs:bucket.maxMs,msPerRenderedFrame:bucket.totalMs/Math.max(1,value.frames),msPerWallSecond:bucket.totalMs/(elapsedMs/1000)};
      return {name:value.name,elapsedMs,frames:value.frames,frame:{...frame,fps:frame.meanMs?1000/frame.meanMs:0,
        over50Ms:value.intervals.filter(n=>n>50).length,over100Ms:value.intervals.filter(n=>n>100).length,
        schedulingGapsOver250Ms:value.intervals.filter(n=>n>=250).length},cpu,max:value.max,last:value.last,
        selectedId:value.selectedId,firstSelectedReadyMs:value.firstSelectedReadyMs,approachSettledMs:value.approachSettledMs,
        cameraStart:value.cameraStart,cameraEnd:value.cameraEnd,cameraRange:value.cameraRange,invalidCameraFrames:value.invalidCameraFrames,
        yawExpectedDeg:value.yawExpectedDeg??null,yawActualDeg:value.yawActualDeg??null,
        hiddenFrames:value.hiddenFrames,hiddenDuringMeasurement:value.hiddenDuringMeasurement,
        framesWithInvalidFallback:value.framesWithInvalidFallback,framesWithInvalidPositions:value.framesWithInvalidPositions,
        movingFrames:value.movingFrames,resolutionScales:[...value.scales],probeCpuMs:value.probeCpuMs,observations:value.observations,
        renderingQuality:renderingQuality(),...(modelCountStrata?{modelFrameSamples:value.modelFrameSamples}:{}),
        ...(modelTransfers?{modelTransfers:transferResult}:{}),
        ...(fallbackTrace?{fallbackEvents}:{}),...(drawCommandTrace?{drawCommands:drawCommandResult}:{})};
    },
    dispose(){globalThis.rendererBenchmarkYaw?.stop();disposed=true;clearInterval(injectionTimer);removePostRender();document.removeEventListener('visibilitychange',onVisibility);drawCommands?.release();for(const restore of restores.reverse())restore();phase=null;}
  };
  globalThis.rendererBenchmark=api;
  return {fixture:api.fixture,info:api.info};
}

function startRendererYaw({rateDegPerSecond=20,maxDegrees=180}={}){
  const g=globalThis.aerodtDiagnostics.globe,C=globalThis.Cesium,v=g.viewer;
  globalThis.rendererBenchmarkYaw?.stop();
  globalThis.rendererBenchmark.resetOverview();
  const camera=v.camera,position=C.Cartesian3.clone(camera.positionWC);
  const heading=camera.heading,pitch=camera.pitch,roll=camera.roll,started=performance.now();
  const state={heading,lastAppliedDegrees:0,validatePose(pose){
    const [x,y,z]=pose.positionWC;
    const positionError=Math.hypot(x-position.x,y-position.y,z-position.z);
    const expected=heading+C.Math.toRadians(this.lastAppliedDegrees);
    const headingError=Math.atan2(Math.sin(pose.heading-expected),Math.cos(pose.heading-expected));
    return positionError<=5&&Math.abs(headingError)<=C.Math.toRadians(2)&&
      Math.abs(pose.pitch-pitch)<=.001&&Math.abs(pose.roll-roll)<=.001;
  }};
  const remove=v.scene.preRender.addEventListener(()=>{
    const degrees=Math.min(maxDegrees,Math.max(0,(performance.now()-started)/1000*rateDegPerSecond));
    state.lastAppliedDegrees=degrees;
    camera.setView({destination:position,orientation:{heading:heading+C.Math.toRadians(degrees),pitch,roll}});
  });
  state.stop=function(){remove();if(globalThis.rendererBenchmarkYaw===this)delete globalThis.rendererBenchmarkYaw;};
  globalThis.rendererBenchmarkYaw=state;
  return {rateDegPerSecond,maxDegrees};
}

async function run(options){
  const requestedProfile=await readRendererProfile(options.profileFile);
  const {chromium}=await playwright(options);
  await access(options.browser,fsConstants.R_OK);
  await access(path.join(options.root,'digital_twin/visualization/web/globe.js'),fsConstants.R_OK);
  if(options.variants.includes('original'))await access(path.join(options.baselineRoot,'digital_twin/visualization/web/globe.js'),fsConstants.R_OK);
  const modelOverride=options.modelOverrideFile?await readFile(options.modelOverrideFile):null;
  const modelOverrideSha256=modelOverride?createHash('sha256').update(modelOverride).digest('hex'):null;
  if(options.dryRun){
    console.log(JSON.stringify({dryRun:true,browserExists:true,playwrightImported:true,stagedSourceExists:true,baselineSourceExists:options.variants.includes('original'),
      variants:options.variants,counts:options.counts,endpoint:safeUrl(options.url),headless:options.headless,
      modelOverride:options.modelOverrideRequest?{request:options.modelOverrideRequest,sha256:modelOverrideSha256,bytes:modelOverride.length}:null,
      viewport:options.viewport,buildings:options.buildings,buildingProvider:options.buildingProvider,profile:requestedProfile,
      ...rendererCaptureMode(options),
      estimatedSamplingSeconds:options.flightSwitchSmoke?null:
        options.counts.length*options.variants.length*(options.warmupMs+options.sampleMs*5+options.settleMs*3)/1000}));
    return;
  }
  const result={schemaVersion:2,createdAt:new Date().toISOString(),scope:options.flightSwitchSmoke
    ? 'LOCAL isolated Edge Cesium model-switch correctness smoke; NOT remote desktop FPS or authoritative flight validation'
    : 'LOCAL isolated Edge renderer with browser-only synthetic display trajectories; NOT remote desktop FPS or authoritative flight validation',
    ...rendererCaptureMode(options),
    server:safeUrl(options.url),headless:options.headless,viewport:options.viewport,counts:options.counts,variants:options.variants,
    modelCountStrata:options.modelCountStrata,
    warmupMs:options.warmupMs,sampleMs:options.sampleMs,settleMs:options.settleMs,buildings:options.buildings,buildingProvider:options.buildingProvider,
    modelOverride:options.modelOverrideRequest?{request:options.modelOverrideRequest,sha256:modelOverrideSha256,bytes:modelOverride.length,scope:'modified-only'}:null,
    injectDistantKp2a:options.injectDistantKp2a,
    requestedProfile,
    startupGate:'Loading veil hidden in leaving phase, ENTRY.fly started and finished without abort, and no scene transition before fixture installation; overview pose checked after warmup and on every sampled frame.',
    sourceMethod:options.flightSwitchSmoke
      ? 'Two authored flight rigs selected in a browser-only plan; first Cesium model completion held until the second is ready'
      : 'Existing scenario entities when available, otherwise authored UAM flight-model catalog entries; explicitly synthetic local ECEF trajectories injected at 10 Hz with a new display epoch',
    backendWritesSent:0,host:{platform:os.platform(),arch:os.arch(),cpu:os.cpus()[0]?.model??null,logicalCpus:os.cpus().length},
    sourceBinding:'Both original and modified /visualization/*.js and /static/*.js/css are fulfilled from separate local source roots; the tracking worker receives a socket-blocking test prelude; other modules come from the server.',
    limitations:['One local browser/page runs sequentially; browser/driver caches may favor later trials despite identical bounded warmup.',
      'Playwright request routing disables browser HTTP cache. Asset network timings are cold-cache measurements through the local relay, not ordinary browser cache performance.',
      options.buildings==='off'?'Building layers are explicitly disabled in both variants; terrain, imagery, routes and vertiports remain.':
        options.buildings==='on'?'Building layers are explicitly enabled in both isolated variants; terrain, imagery, routes and vertiports remain.':
          'Building settings are retained from the initial original page; terrain, imagery, routes and vertiports remain.',
      'CPU timings are synchronous inclusive method-entry timings; nested methods must not be summed and asynchronous preparation is reflected in readiness and render intervals.',
      'Synthetic paths are visual fixtures, not simulated flights. Timings include local read-only relay latency and browser scheduling.',
      'Model and terrain budgets are counts, not an exact GPU byte limit. No other GPU workload should run alongside this benchmark.',
      'A phase comparisonEligible flag only checks capture mode and camera completion; source hashes, model counts, tile readiness, network timing and GPU cache state still need matching before claiming a performance gain.'],trials:[]};
  const browser=await chromium.launch({executablePath:options.browser,headless:options.headless,args:['--no-first-run','--no-default-browser-check']});
  let fixture=null,current=null,variant='original',video=null;
  const bodyCache=new Map();
  try{
    if(options.visualCapture)await mkdir(path.dirname(options.output),{recursive:true});
    const context=await browser.newContext({viewport:options.viewport,deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block',
      ...(options.visualCapture?{recordVideo:{dir:path.dirname(options.output),size:options.viewport}}:{})});
    await context.addInitScript(()=>{try{localStorage.removeItem('aerodt.performance.v1');}catch{}});
    if(options.modelTransferTrace)await context.addInitScript({content:`globalThis.rendererModelTransferRecorder=${createModelTransferRecorder.toString()};`});
    if(options.fallbackTrace)await context.addInitScript({content:`globalThis.rendererFallbackRecorder=${createFallbackRecorder.toString()};`});
    if(options.drawCommandTrace)await context.addInitScript({content:`globalThis.rendererDrawCommandTrace=${createDrawCommandTrace.toString()};`});
    await context.routeWebSocket('**/*',route=>blockRendererWebSocket(route,current));
    const page=await context.newPage();video=options.visualCapture?page.video():null;page.setDefaultTimeout(options.startupMs);
    if(options.visualCapture)result.videoStartedAt=new Date().toISOString();
    const profiler=options.cpuProfile?await context.newCDPSession(page):null;
    if(profiler){await profiler.send('Profiler.enable');await profiler.send('Profiler.setSamplingInterval',{interval:1000});}
    page.on('pageerror',error=>{if(current&&current.pageErrors.length<20)current.pageErrors.push({name:error.name,message:safeMessage(error.message),
      stack:String(error.stack??'').split('\n').slice(0,12).map(safeMessage)});});
    page.on('console',message=>{if(current&&message.type()==='error'&&current.consoleErrors.length<20)
      current.consoleErrors.push(safeMessage(message.text()));});
    page.on('requestfailed',request=>{if(current){current.network.failed++;if(current.network.failurePaths.length<12)current.network.failurePaths.push(safeUrl(request.url()));}});
    page.on('response',response=>recordRendererHttpStatus(current,response));
    await context.route('**/*',async route=>{
      const request=route.request(),method=request.method(),url=new URL(request.url());
      if(!SAFE_METHODS.has(method)){
        if(current){current.network.blockedWrites++;const key=`${method} ${url.pathname}`;if(!current.network.blockedWritePaths.includes(key))current.network.blockedWritePaths.push(key);}
        await route.fulfill({status:204,body:''});return;
      }
      if(current)current.network.readRequests++;
      if(variant==='modified'&&options.injectDistantKp2a&&url.origin===new URL(options.url).origin&&url.pathname==='/api/visual-assets'){
        const response=await route.fetch(),catalog=await response.json();
        const kp2a=catalog.assets?.find(asset=>asset.asset_id==='kp2a');
        if(!kp2a?.flight_visual)throw Error('KP2A flight visual missing from benchmark catalog');
        kp2a.flight_visual.distant_uri='/visual-assets/aircraft/civilian/kp2a/flight_kp2a_exterior_lod_model.glb';
        if(current)current.network.injectedDistantCatalog=true;
        await route.fulfill({response,body:JSON.stringify(catalog),headers:{...response.headers(),'cache-control':'no-store'}});return;
      }
      if(variant==='modified'&&modelOverride&&url.origin===new URL(options.url).origin&&url.pathname===options.modelOverrideRequest){
        if(current)current.network.overriddenModelRequests=(current.network.overriddenModelRequests??0)+1;
        await route.fulfill({status:200,contentType:'model/gltf-binary',body:modelOverride,headers:{'cache-control':'no-store'}});return;
      }
      if(url.origin===new URL(options.url).origin&&url.pathname==='/communication/tracking_worker.js'){
        const response=await route.fetch(),body=await response.text();
        if(current)current.network.shimmedTrackingWorkers++;
        await route.fulfill({response,body:rendererTrackingWorkerPrelude()+body,headers:{...response.headers(),'cache-control':'no-store'}});
        return;
      }
      if(url.origin===new URL(options.url).origin&&/\.(js|css)$/.test(url.pathname)){
        const sourceRoot=variant==='modified'?options.root:options.baselineRoot;
        let mount=null,relative=null;
        if(url.pathname.startsWith('/visualization/')){mount=path.join(sourceRoot,'digital_twin/visualization/web');relative=url.pathname.slice('/visualization/'.length);}
        else if(url.pathname.startsWith('/static/')){mount=path.join(sourceRoot,'user_application/web');relative=url.pathname.slice('/static/'.length);}
        if(mount){
          const file=path.resolve(mount,decodeURIComponent(relative)),within=path.relative(mount,file);
          if(within.startsWith('..')||path.isAbsolute(within))throw new Error('Staged source path escaped its mount');
          let cached=bodyCache.get(file);
          if(!cached){try{const body=await readFile(file);cached={body,sha256:createHash('sha256').update(body).digest('hex')};bodyCache.set(file,cached);}catch(error){if(error.code!=='ENOENT')throw error;}}
          if(cached){
            if(current)current.sourceModules[url.pathname]=cached.sha256;
            await route.fulfill({status:200,contentType:url.pathname.endsWith('.css')?'text/css':'text/javascript',body:cached.body,headers:{'cache-control':'no-store'}});return;
          }
          // Falling through here would silently compare a mixed live/local
          // module graph after deployment. Fail closed if the capture is incomplete.
          if(current)current.missingSourceModules.push(url.pathname);
          await route.fulfill({status:404,contentType:'text/plain',body:'Captured benchmark source is missing'});return;
        }
      }
      await route.continue();
    });
    for(const count of options.counts)for(variant of options.variants){
      await page.goto('about:blank');
      current={variant,count,stage:'navigation',startedAt:new Date().toISOString(),pageErrors:[],consoleErrors:[],network:{readRequests:0,failed:0,failurePaths:[],httpErrorResponses:0,httpErrors:[],blockedWrites:0,blockedWritePaths:[],blockedWebSockets:0,shimmedTrackingWorkers:0},sourceModules:{},missingSourceModules:[],phases:[]};
      result.trials.push(current);console.log(JSON.stringify({event:'start',variant,count}));
      try{
        await page.goto(options.url,{waitUntil:'domcontentloaded',timeout:options.startupMs});
        current.stage='domain_choice';
        current.domainChoice=await enterRendererUam(page,{timeoutMs:options.startupMs,startupErrors:()=>[
          ...current.pageErrors.map(error=>error.message),...current.consoleErrors,...current.missingSourceModules.map(path=>`Missing source module ${path}`)]});
        current.stage='entry';
        current.startup=await page.evaluate(()=>{
          const g=aerodtDiagnostics.globe,loading=document.getElementById('loading');
          return {loadingHidden:loading.hidden,loadingPhase:loading.dataset.phase,entryStarted:Boolean(g.entryAbort),
            entryActive:g.entryActive,entryAborted:g.entryAbort.signal.aborted,cameraHeightM:g.viewer.camera.positionCartographic.height};
        });
        await page.evaluate(()=>globalThis.aerodtDiagnostics.client.setPaused(true));
        // Let already-posted worker messages drain before the local epoch is installed.
        await page.waitForTimeout(250);
        if(options.flightSwitchSmoke){
          current.stage='flight_switch';
          current.flightSwitch=await flightSwitchSmoke(page);
          if(!current.flightSwitch.passed)
            throw new Error(`Real Cesium flight switch failed: ${JSON.stringify(current.flightSwitch)}`);
          current.stage='completed';current.completed=true;
          await save(options.output,result);
          continue;
        }
        const installed=await page.evaluate(installBrowserProbe,{count,fixture,fixtureAssets:options.fixtureAssets,buildings:options.buildings,
          buildingProvider:options.buildingProvider,profile:requestedProfile,modelTransferTrace:options.modelTransferTrace,
          fallbackTrace:options.fallbackTrace,drawCommandTrace:options.drawCommandTrace,modelCountStrata:options.modelCountStrata});
        fixture??=installed.fixture;current.environment={...installed.info,requestedProfile,
          appliedProfile:{performance:installed.info.profile,buildings:{quality:installed.info.buildingAppearance.quality,
            distance:installed.info.buildingAppearance.distance},targetFrameRate:installed.info.viewerTargetFrameRate}};
        const expected=performanceProfile(requestedProfile.performance);
        if(!installed.info.profileApplied||Object.keys(expected).some(key=>installed.info.profile?.[key]!==expected[key])||
          (requestedProfile.buildings&&Object.entries(requestedProfile.buildings).some(([key,value])=>installed.info.buildingAppearance?.[key]!==value)))
          throw new Error('Requested renderer profile was not applied');
        current.stage='warmup';
        console.log(JSON.stringify({event:'warmup',variant,count,milliseconds:options.warmupMs}));
        await page.waitForTimeout(options.warmupMs);
        current.afterWarmup=await page.evaluate(()=>rendererBenchmark.counts());
        current.afterWarmupShaderCompile=await page.evaluate(rendererShaderCompileStats);
        current.cameraAfterWarmup=await page.evaluate(()=>rendererBenchmark.assertOverview());
        const phases=[['overview',null],['close_a',0],['switch_b',Math.floor(count*.6)],['revisit_a',0],['yaw_city',null]];
        current.stage='measurement';
        for(const [name,index] of phases){
          if(name==='yaw_city')await page.evaluate(startRendererYaw);
          let settleCounts=null;
          if(index!==null&&options.settleMs){
            await page.evaluate(index=>rendererBenchmark.prime(index),index);
            await page.waitForTimeout(options.settleMs);
            settleCounts=await page.evaluate(()=>rendererBenchmark.counts());
            console.log(JSON.stringify({event:'settle',variant,count,name,milliseconds:options.settleMs,
              shownModels:settleCounts.shownModels,pendingModels:settleCounts.pendingModels,preparingModels:settleCounts.preparingModels}));
          }
          const phaseStartedAt=new Date().toISOString();
          await page.evaluate(({name,index,skipFocus})=>rendererBenchmark.begin(name,index,{skipFocus}),
            {name,index,skipFocus:index!==null&&options.settleMs>0});
          if(profiler)await profiler.send('Profiler.start');
          await page.waitForTimeout(options.sampleMs);
          const phase=await page.evaluate(()=>rendererBenchmark.finish());phase.startedAt=phaseStartedAt;
          if(options.injectDistantKp2a)phase.flightVisuals=await page.evaluate(()=>{
            const globe=aerodtDiagnostics.globe,items=[...globe.entityScene.items.values()];
            return {distant:items.filter(item=>item.modelVariant==='distant').length,
              full:items.filter(item=>item.modelVariant==='full').length,
              selected:globe.entityScene.items.get(globe.selected)?.modelVariant??null,
              upgrades:items.filter(item=>item.upgrade).length};
          });
          if(options.modelCountStrata){phase.modelFrameStrata=summarizeRendererModelFrames(phase.modelFrameSamples);delete phase.modelFrameSamples;}
          phase.settleCounts=settleCounts;
          phase.shaderCompile=await page.evaluate(rendererShaderCompileStats);
          phase.comparisonReasons=rendererPhaseComparisonReasons(phase);
          phase.comparisonEligible=result.performanceComparable&&phase.comparisonReasons.length===0;
          if(options.visualCapture)phase.videoOffsetMs=rendererVideoOffsetMs(result.videoStartedAt,phaseStartedAt);
          current.phases.push(phase);
          if(profiler){
            const {profile}=await profiler.send('Profiler.stop');
            phase.cpuProfile=path.join(path.dirname(options.output),`${path.basename(options.output,'.json')}-${variant}-${count}-${name}.cpuprofile`);
            await save(phase.cpuProfile,profile);
          }
          phase.screenshot=path.join(path.dirname(options.output),`${path.basename(options.output,'.json')}-${variant}-${count}-${name}.png`);
          await page.screenshot({path:phase.screenshot});
          console.log(JSON.stringify({event:'phase',variant,count,name,fps:phase.frame.fps,p95Ms:phase.frame.p95Ms,
            ...rendererModelCountLabels(phase),invalidFallbackFrames:phase.framesWithInvalidFallback,
            cameraHeightM:phase.cameraEnd?.heightM,cameraCentreDistanceM:phase.cameraEnd?.centreDistanceM,
            comparisonEligible:phase.comparisonEligible,comparisonReasons:phase.comparisonReasons,
            invalidCameraFrames:phase.invalidCameraFrames}));
          await save(options.output,result);
          phase.invalidReasons=invalidRendererPhase(phase);
          if(phase.invalidReasons.length)throw new Error(`Invalid renderer phase ${name}: ${phase.invalidReasons.join(', ')}`);
          if(name==='yaw_city')await page.evaluate(()=>{rendererBenchmarkYaw.stop();rendererBenchmark.resetOverview();});
        }
        current.stage='completed';current.completed=true;
        await page.evaluate(()=>rendererBenchmark.dispose());
        // Settings persist in this context. Do not change the baseline's
        // preferences before the modified renderer has been measured.
        if(options.uiSmoke&&variant==='modified')current.uiSmoke=await settingsSmoke(page,options.output);
      }catch(error){
        try{await page.evaluate(()=>{globalThis.rendererBenchmarkYaw?.stop();globalThis.rendererBenchmark?.resetOverview();});}catch{}
        markRendererFailure(current,error.stage??current.stage,error);
        console.log(JSON.stringify({event:'trial-failed',variant,count,...current.failure}));
      }
      await save(options.output,result);
    }
    await context.close();
  }finally{
    await browser.close();
    if(options.visualCapture){
      try{
        if(!video)throw new Error('No browser video was created');
        const candidate=await video.path(),verified=await verifyRendererVideoFile(candidate);
        result.visualCaptureVideo=candidate;result.visualCaptureBytes=verified.bytes;
      }catch(error){
        delete result.visualCaptureVideo;
        result.visualCaptureFailure=safeMessage(error.message);
        for(const trial of result.trials)if(trial.completed)markRendererFailure(trial,'measurement',new Error(`Visual capture unavailable: ${error.message}`));
      }
    }
    result.finishedAt=new Date().toISOString();await save(options.output,result);
  }
  console.log(JSON.stringify({event:'complete',trials:result.trials.length,passedTrials:result.trials.filter(t=>t.completed).length,output:options.output}));
  if(result.trials.some(t=>!t.completed))process.exitCode=1;
}

export {options as rendererOptions,rendererStartupReady,enterRendererUam,invalidRendererPhase,rendererPhaseComparisonReasons,markRendererFailure,readRendererProfile,startRendererYaw,rendererCaptureMode,createModelTransferRecorder,createFallbackRecorder,createDrawCommandTrace,blockRendererWebSocket,rendererTrackingWorkerPrelude,verifyRendererVideoFile,rendererVideoOffsetMs,rendererShaderCompileStats,recordRendererHttpStatus,summarizeRendererModelFrames,rendererModelCountLabels};

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{
  const parsed=options(process.argv.slice(2));
  if(parsed.help)console.log('Renderer comparison: --url URL --root STAGED_ROOT --baseline-root ORIGINAL_COPY --output JSON --counts 100,400 --viewport 3440x1384 --variants original,modified --fixture-assets joby_s4,projectairsim_airtaxi,kp2a,amvlab_evtol --buildings retain|off|on --building-provider osm|vworld|vworld_3d|vworld_hybrid --profile-file ABSOLUTE_JSON --model-override-request /visual-assets/...glb --model-override-file ABSOLUTE_GLB --warmup-ms 12000 --sample-ms 7000 --settle-ms 15000 --startup-ms 60000 --browser EDGE_EXE --playwright INDEX_MJS --headed --dry-run --ui-smoke --flight-switch-smoke --draw-command-trace --model-count-strata --cpu-profile --visual-capture --model-transfer-trace');
  else await run(parsed);
}catch(error){console.error(`${error.name}: ${safeMessage(error.message)}`);process.exitCode=1;}
