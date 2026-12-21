import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {rendererOptions,rendererStartupReady,enterRendererUam,invalidRendererPhase,markRendererFailure,readRendererProfile,startRendererYaw,rendererCaptureMode,createModelTransferRecorder,createFallbackRecorder,createDrawCommandTrace,blockRendererWebSocket,rendererTrackingWorkerPrelude,verifyRendererVideoFile,rendererVideoOffsetMs,rendererShaderCompileStats,recordRendererHttpStatus} from '../../../tools/web_visualization/renderer_performance_check.mjs';
import * as rendererBenchmark from '../../../tools/web_visualization/renderer_performance_check.mjs';

test('isolated distant KP2A catalog injection is explicitly opt-in',()=>{
 assert.equal(rendererOptions(['--variants','modified']).injectDistantKp2a,false);
 assert.equal(rendererOptions(['--variants','modified','--inject-distant-kp2a']).injectDistantKp2a,true);
});

test('model-count frame strata are opt-in and distinguish ready frames from loading frames',()=>{
 const basic=rendererOptions(['--variants','modified']);
 assert.equal(basic.modelCountStrata,false);
 const traced=rendererOptions(['--variants','modified','--model-count-strata']);
 assert.equal(traced.modelCountStrata,true);
 const groups=rendererBenchmark.summarizeRendererModelFrames([
   [40,16,0,0],[50,16,0,0],[60,16,0,0],[100,16,1,0],
   [25,17,0,0],[25,17,0,0],[25,17,0,0],
 ]);
 assert.deepEqual(groups.map(group=>[group.shownModels,group.modelPreparation,group.samples]),
   [[16,'idle',3],[16,'in_progress',1],[17,'idle',3]]);
 assert.equal(groups[0].meanMs,50);
 assert.equal(groups[0].p95Ms,60);
 assert.equal(groups[0].fps,20);
 assert.equal(groups[1].fps,10);
 assert.equal(groups[2].fps,40);
});

test('renderer progress labels peak model count separately from final frame count',()=>{
 assert.deepEqual(rendererBenchmark.rendererModelCountLabels({max:{shownModels:16},last:{shownModels:14}}),
   {peakShownModels:16,endShownModels:14});
});

test('HTTP failures in an isolated renderer trial retain bounded paths without query secrets',()=>{
 const trial={network:{httpErrorResponses:0,httpErrors:[]}};
 const response=(status,url,method='GET')=>({status:()=>status,url:()=>url,request:()=>({method:()=>method})});
 recordRendererHttpStatus(trial,response(200,'http://localhost/okay'));
 recordRendererHttpStatus(trial,response(404,'http://localhost/tiles/42.glb?token=secret'));
 recordRendererHttpStatus(trial,response(404,'http://localhost/tiles/42.glb?token=other'));
 assert.equal(trial.network.httpErrorResponses,2);
 assert.deepEqual(trial.network.httpErrors,[{status:404,method:'GET',url:'http://localhost/tiles/42.glb',count:2}]);
 for(let index=0;index<40;index++)recordRendererHttpStatus(trial,response(404,`http://localhost/tiles/${index}.glb`));
 assert.equal(trial.network.httpErrorResponses,42,'the total still counts responses after the path budget');
 assert.equal(trial.network.httpErrors.length,32,'only a bounded set of distinct paths is retained');
});

test('draw-command trace counts Cesium passes without retaining a global wrapper',()=>{
 class DrawCommand{constructor(pass,owner){this.pass=pass;this.owner=owner;}execute(){return 'drawn';}}
 const original=DrawCommand.prototype.execute;
 const trace=createDrawCommandTrace({DrawCommand,Pass:{OPAQUE:7,CESIUM_3D_TILE:8}});
 assert.ok(trace);
 trace.begin();
 assert.equal(new DrawCommand(7,{id:'renderer-bench-400-1'}).execute(),'drawn');
 new DrawCommand(8,{}).execute();
 const result=trace.finish();
 assert.equal(result.byPass.OPAQUE,1);
 assert.equal(result.byPass.CESIUM_3D_TILE,1);
 assert.equal(result.byOwner['OPAQUE|Object|fixture-uam'],1);
 trace.release();
 assert.equal(DrawCommand.prototype.execute,original);
 assert.equal(rendererCaptureMode(rendererOptions(['--variants','modified','--draw-command-trace'])).performanceComparable,false);
});

test('renderer benchmark records optional parallel shader counters without assuming the extension exists',()=>{
 const stats={started:3,completed:2,deferredDraws:7,longestMs:42};
 assert.deepEqual(rendererShaderCompileStats({parallelCompile:{stats:()=>stats}}),stats);
 assert.equal(rendererShaderCompileStats({parallelCompile:null}),null);
 const browserValue=runInNewContext(`(${rendererShaderCompileStats.toString()})()`,{
   aerodtDiagnostics:{globe:{parallelCompile:{stats:()=>stats}}}});
 assert.deepEqual({...browserValue},stats,'the browser-evaluated function reads the current globe without module imports');
});

const readiness=(loading,globe)=>()=>runInNewContext(`(${rendererStartupReady.toString()})()`,{
  document:{hidden:false,getElementById:()=>loading},aerodtDiagnostics:{client:{},globe}});

test('renderer benchmark waits through the delayed loading-to-entry handoff',()=>{
  const loading={hidden:false,dataset:{phase:'ready'}},globe={entityScene:{assets:new Map([['model',{}]])},entryActive:false};
  const ready=readiness(loading,globe);
  assert.equal(ready(),false,'a client/assets handle does not mean the startup camera is finished');
  globe.entryAbort=new AbortController();globe.entryActive=true;loading.dataset.phase='leaving';
  assert.equal(ready(),false);
  loading.hidden=true;assert.equal(ready(),false,'the veil can be hidden during the entry flight');
  globe.entryActive=false;assert.equal(ready(),true);
  globe.transitioning=true;assert.equal(ready(),false);
});

test('an aborted or never-started entry is not accepted as successful startup',()=>{
  const loading={hidden:true,dataset:{phase:'leaving'}},globe={entityScene:{assets:new Map([['model',{}]])},entryActive:false};
  const ready=readiness(loading,globe);
  assert.equal(ready(),false);
  globe.entryAbort=new AbortController();globe.entryAbort.abort();assert.equal(ready(),false);
});

test('building-provider override is opt-in and constrained to real browser providers',()=>{
  const args=['--variants','modified'];
  assert.equal(rendererOptions(args).buildingProvider,null);
  for(const provider of ['osm','vworld','vworld_3d','vworld_hybrid'])
    assert.equal(rendererOptions([...args,'--building-provider',provider]).buildingProvider,provider);
  assert.throws(()=>rendererOptions([...args,'--building-provider','unknown']),/Unknown building provider/);
});

test('renderer benchmark can explicitly enable buildings in its isolated page',()=>{
  const args=['--variants','modified'];
  assert.equal(rendererOptions(args).buildings,'retain');
  assert.equal(rendererOptions([...args,'--buildings','on']).buildings,'on');
  assert.throws(()=>rendererOptions([...args,'--buildings','all']),/Buildings must be/);
});

test('real Cesium flight-plan switch smoke is opt-in and does not change benchmark defaults',()=>{
  const ordinary=rendererOptions(['--variants','modified']);
  const checked=rendererOptions(['--variants','modified','--flight-switch-smoke']);
  assert.equal(ordinary.flightSwitchSmoke,false);
  assert.equal(checked.flightSwitchSmoke,true);
  assert.deepEqual(checked.variants,['modified']);
  assert.equal(rendererCaptureMode(checked).performanceComparable,false,
    'a model-switch correctness smoke does not collect comparable FPS samples');
});

test('renderer benchmark can request a deterministic list of authored fixture aircraft',()=>{
  const args=['--variants','modified'];
  assert.deepEqual(rendererOptions(args).fixtureAssets,null);
  assert.deepEqual(rendererOptions([...args,'--fixture-assets','joby_s4,kp2a,amvlab_evtol']).fixtureAssets,
    ['joby_s4','kp2a','amvlab_evtol']);
  for(const invalid of ['',',joby_s4','joby_s4,joby_s4','../asset','joby_s4,'])
    assert.throws(()=>rendererOptions([...args,'--fixture-assets',invalid]),/fixture assets|Unknown\/incomplete option/i);
});

test('a local GLB override applies only to the modified benchmark trial',()=>{
 const request='/visual-assets/aircraft/civilian/kp2a/flight_kp2a_refined_model.glb';
 const file=path.resolve('data/workspace/visual_assets/static_batch/kp2a_batched.glb');
 const args=['--variants','original,modified','--baseline-root',path.resolve('data/workspace/visualization_checks/original'),
  '--model-override-request',request,'--model-override-file',file];
 const parsed=rendererOptions(args);
 assert.equal(parsed.modelOverrideRequest,request);
 assert.equal(parsed.modelOverrideFile,file);
 for(const bad of ['https://example.com/model.glb','/visual-assets/../secret.glb','/other/model.glb'])
  assert.throws(()=>rendererOptions([...args.slice(0,-4),'--model-override-request',bad,'--model-override-file',file]),/override/i);
 assert.throws(()=>rendererOptions(['--variants','modified','--model-override-request',request]),/override/i);
});

test('optional close-camera settling is explicit and bounded',()=>{
 const args=['--variants','modified'];
 assert.equal(rendererOptions(args).settleMs,0);
 assert.equal(rendererOptions([...args,'--settle-ms','15000']).settleMs,15000);
 for(const value of ['-1','120001','oops'])
  assert.throws(()=>rendererOptions([...args,'--settle-ms',value]),/settleMs/);
});

function entryPage({appearAfter=0,button=true,disabled=false,ready=false,closeOnClick=true,readyOnClick=true}={}){
 const calls=[];let inspections=0;
 const dialog={open:false,dataset:{phase:'ready'},querySelector:selector=>{
   assert.equal(selector,'[data-domain-choice="uam"]');return button?{disabled}:null;
 }};
 const loading={hidden:ready,dataset:{phase:'leaving'}};
 const globe={entityScene:{assets:new Map([['model',{}]])},entryAbort:new AbortController(),entryActive:false};
 const document={hidden:false,getElementById:id=>id==='welcome'?dialog:id==='loading'?loading:null};
 const run=fn=>runInNewContext(`(${fn.toString()})()`,{document,aerodtDiagnostics:{client:{},globe}});
 return {calls,dialog,page:{
   evaluate:async fn=>{if(!ready&&inspections++>=appearAfter)dialog.open=true;return run(fn);},
   click:async selector=>{assert.equal(selector,'[data-domain-choice="uam"]');calls.push('uam');dialog.open=!closeOnClick;loading.hidden=readyOnClick;ready=readyOnClick;},
   waitForFunction:async fn=>{calls.push('wait');if(!run(fn))throw new Error('Timeout');}
 }};
}

test('renderer benchmark waits for delayed domain choice and selects UAM once',async()=>{
 const {page,calls}=entryPage({appearAfter:3});
 const outcome=await enterRendererUam(page,{timeoutMs:1000});
 assert.equal(outcome.selected,true);assert.equal(outcome.waitMs>=0,true);
 assert.deepEqual(calls,['uam','wait','wait']);
});

test('renderer benchmark rejects an open choice without an enabled UAM button',async()=>{
 for(const settings of [{button:false},{disabled:true}]){
   const {page,calls}=entryPage(settings);
   await assert.rejects(enterRendererUam(page,{timeoutMs:1000}),/domain.choice|UAM/i);
   assert.deepEqual(calls,[]);
 }
});

test('renderer benchmark does not click when an earlier screen is already ready',async()=>{
 const {page,calls}=entryPage({ready:true});
 assert.equal((await enterRendererUam(page,{timeoutMs:1000})).selected,false);
 assert.deepEqual(calls,[]);
});

test('an open choice takes precedence over an otherwise ready renderer',async()=>{
 const {page,dialog,calls}=entryPage({ready:true});dialog.open=true;
 assert.equal((await enterRendererUam(page,{timeoutMs:1000})).selected,true);
 assert.deepEqual(calls,['uam','wait','wait']);
});

test('a stalled UAM setup is an entry failure even while its choice dialog remains open',async()=>{
 const blocked=entryPage({closeOnClick:false});
 await assert.rejects(enterRendererUam(blocked.page,{timeoutMs:1000}),error=>error.stage==='entry');
 const entry=entryPage({readyOnClick:false});
 await assert.rejects(enterRendererUam(entry.page,{timeoutMs:1000}),error=>error.stage==='entry');
});

test('a startup script error is reported as startup failure rather than a missing UAM choice',async()=>{
 const {page}=entryPage({appearAfter:Infinity});
 await assert.rejects(
   enterRendererUam(page,{timeoutMs:120,startupErrors:()=>['SyntaxError: module could not parse']}),
   error=>error.stage==='startup'&&/SyntaxError/.test(error.message));
 await assert.rejects(enterRendererUam(page,{timeoutMs:120}),error=>error.stage==='domain_choice',
   'without browser errors the stalled choice keeps its original diagnosis');
});

test('renderer phase validity reports each reason in a stable order',()=>{
 const valid={frames:5,frame:{samples:4},invalidCameraFrames:0,hiddenFrames:0};
 assert.deepEqual(invalidRendererPhase(valid),[]);
 assert.deepEqual(invalidRendererPhase({...valid,frames:0,frame:{samples:0},invalidCameraFrames:2,hiddenFrames:1}),
   ['no_frames','no_intervals','unstable_camera','hidden_page']);
 assert.deepEqual(invalidRendererPhase({...valid,frames:1,frame:{samples:0}}),['no_intervals']);
 assert.deepEqual(invalidRendererPhase({...valid,hiddenDuringMeasurement:true}),['hidden_page'],
   'a hidden interval without a render callback must not pass');
});

test('unfinished focus transitions remain recorded but cannot be compared as equal camera scenes',()=>{
 const compare=rendererBenchmark.rendererPhaseComparisonReasons;
 const complete={name:'close_a',selectedId:'fixture:UAM1',elapsedMs:7000,
   cameraStart:{approaching:false,tracking:false},cameraEnd:{approaching:false,tracking:true},approachSettledMs:2500};
 assert.deepEqual(compare(complete),[]);
 assert.deepEqual(compare({...complete,approachSettledMs:null,cameraEnd:{approaching:true,tracking:false}}),
   ['camera_transition_incomplete']);
 assert.deepEqual(compare({...complete,elapsedMs:2500,approachSettledMs:2400}),
   ['insufficient_settled_interval']);
 assert.deepEqual(compare({...complete,cameraStart:{approaching:true,tracking:false}}),
   ['started_during_previous_camera_transition']);
 assert.deepEqual(compare({...complete,name:'overview',selectedId:null}),[]);
});

test('renderer failure preserves the stage and invalidates a trial',()=>{
 for(const stage of ['domain_choice','entry']){
   const trial={stage,completed:true};
   markRendererFailure(trial,stage,new Error('cannot enter'));
   assert.equal(trial.completed,false);
   assert.equal(trial.failure.stage,stage);
   assert.equal(trial.failure.message,'cannot enter');
 }
});


test('renderer probe accepts an operator viewport and rejects malformed dimensions',()=>{
 const args=['--variants','modified'];
 assert.deepEqual(rendererOptions(args).viewport,{width:1600,height:900});
 assert.equal(rendererOptions([...args,'--cpu-profile']).cpuProfile,true);
 assert.deepEqual(rendererOptions([...args,'--viewport','3440x1384']).viewport,{width:3440,height:1384});
 for(const size of ['0x900','3440x0','9000x900','3440x1384x2','NaNx900'])
  assert.throws(()=>rendererOptions([...args,'--viewport',size]),/Viewport/);
});

test('explicit operator profile is validated rather than silently replaced by balanced',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'renderer-profile-'));
 try{
   const file=path.join(directory,'operator.json');
   const profile={performance:{preset:'custom',maxModels:48},buildings:{quality:'wide',distance:'metro'}};
   await writeFile(file,JSON.stringify(profile));
   assert.equal(rendererOptions(['--variants','modified','--profile-file',file]).profileFile,file);
   assert.deepEqual(await readRendererProfile(file),profile);
   assert.equal((await readRendererProfile(null)).performance.preset,'balanced');
   // A frame rate is no longer a setting (visualization/frame_pace.js): a profile that names one is refused.
   for(const invalid of ['{',JSON.stringify({...profile,performance:{preset:'custom',maxModels:'48'}}),
     JSON.stringify({...profile,performance:{preset:'custom',targetFps:30}}),
     JSON.stringify({...profile,performance:{preset:'custom',maxModels:48,toString:1}}),
     JSON.stringify({...profile,buildings:{quality:'unknown',distance:'metro'}}),
     JSON.stringify({...profile,buildings:{quality:'wide',distance:'unknown'}})]){
     await writeFile(file,invalid);
     await assert.rejects(readRendererProfile(file));
   }
   await assert.rejects(readRendererProfile(path.join(directory,'missing.json')));
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('city yaw follows elapsed time and releases its render listener',()=>{
 let now=0,listener=null,removed=false,resetCount=0;
 const camera={positionWC:{x:1,y:2,z:3},heading:.2,pitch:-.65,roll:0,
   setView({destination,orientation}){assert.deepEqual([destination.x,destination.y,destination.z],[1,2,3]);Object.assign(this,orientation);}};
 const scene={preRender:{addEventListener(fn){listener=fn;return ()=>{listener=null;removed=true;};}},requestRender(){}};
 const context={performance:{now:()=>now},Cesium:{Cartesian3:{clone:p=>({...p})},Math:{toRadians:n=>n*Math.PI/180}},
   aerodtDiagnostics:{globe:{viewer:{camera,scene}}},rendererBenchmark:{resetOverview(){resetCount++;}}};
 const mode=runInNewContext(`(${startRendererYaw.toString()})()`,context);
 assert.equal(mode.rateDegPerSecond,20);assert.equal(mode.maxDegrees,180);assert.equal(resetCount,1);
 for(const [elapsed,degrees] of [[0,0],[1000,20],[9000,180],[12000,180]]){
   now=elapsed;listener();assert.ok(Math.abs(camera.heading-(.2+degrees*Math.PI/180))<1e-9);
   const pose={positionWC:[1,2,3],heading:camera.heading,pitch:camera.pitch,roll:camera.roll};
   assert.equal(context.rendererBenchmarkYaw.validatePose(pose),true);
   assert.equal(context.rendererBenchmarkYaw.validatePose({...pose,positionWC:[20,2,3]}),false);
   assert.equal(context.rendererBenchmarkYaw.validatePose({...pose,heading:pose.heading-.4}),false);
 }
 context.rendererBenchmarkYaw.stop();assert.equal(removed,true);assert.equal(listener,null);
});

test('visual capture is opt-in and excludes its frame timings from performance comparison',()=>{
 const ordinary=rendererOptions(['--variants','modified']);
 const captured=rendererOptions(['--variants','modified','--visual-capture']);
 assert.equal(ordinary.visualCapture,false);
 assert.equal(captured.visualCapture,true);
 assert.deepEqual(rendererCaptureMode(ordinary),{visualCapture:false,modelTransferTrace:false,fallbackTrace:false,drawCommandTrace:false,performanceComparable:true});
 assert.deepEqual(rendererCaptureMode(captured),{visualCapture:true,modelTransferTrace:false,fallbackTrace:false,drawCommandTrace:false,performanceComparable:false});
});

test('model transfer trace is opt-in and cannot be used for FPS comparison',()=>{
 const ordinary=rendererOptions(['--variants','modified']);
 const traced=rendererOptions(['--variants','modified','--model-transfer-trace']);
 assert.equal(ordinary.modelTransferTrace,false);
 assert.equal(traced.modelTransferTrace,true);
 assert.equal(rendererCaptureMode(ordinary).performanceComparable,true);
 assert.equal(rendererCaptureMode(traced).performanceComparable,false);
});

test('fallback trace is opt-in and cannot be used for FPS comparison',()=>{
 const ordinary=rendererOptions(['--variants','modified']);
 const traced=rendererOptions(['--variants','modified','--fallback-trace']);
 assert.equal(ordinary.fallbackTrace,false);
 assert.equal(traced.fallbackTrace,true);
 assert.equal(rendererCaptureMode(ordinary).performanceComparable,true);
 assert.equal(rendererCaptureMode(traced).performanceComparable,false);
});

test('fallback recorder captures a blank committed item and bounds event count',()=>{
 const item={entity:{entity_id:'UAM1',kind:'uam'},lod:'model',previousLod:'hidden',selected:false,
   model:{ready:true,show:false},modelAttached:false,modelTexturesReady:true,
   billboard:{show:false},point:{show:false},failed:false,pixels:22};
 const scene={items:new Map([['UAM1',item]]),layers:{uam:{visible:true}},frameItems:[item],lodScan:null};
 const recorder=createFallbackRecorder();recorder.begin(100);
 for(let i=0;i<70;i++)recorder.capture(110+i,scene,1);
 const events=recorder.finish();
 assert.equal(events.length,64);
 assert.deepEqual(events[0],{offsetMs:10,count:1,scanActive:false,items:[{
   id:'UAM1',kind:'uam',lod:'model',previousLod:'hidden',selected:false,inFrameItems:true,
   model:true,modelReady:true,modelShown:false,modelAttached:false,modelTexturesReady:true,
   billboard:true,billboardShown:false,pointShown:false,failed:false,pixels:22
 }]});
 assert.equal(recorder.finish(),null);
});

test('model transfer recorder counts only attached state changes in the render window',()=>{
 const recorder=createModelTransferRecorder();
 recorder.begin(1000);
 recorder.transfer(false,false);
 recorder.transfer(false,true);
 recorder.transfer(true,true);
 recorder.frame(1010,null,1);
 recorder.transfer(true,false);
 recorder.frame(1210,1010,0);
 const result=recorder.finish();
 assert.equal(result.promotions,1);
 assert.equal(result.demotions,1);
 assert.deepEqual(result.events,[
   {offsetMs:10,gapMs:null,promotions:1,demotions:0,shownModels:1},
   {offsetMs:210,gapMs:200,promotions:0,demotions:1,shownModels:0}
 ]);
});

test('model transfer recorder bounds events without losing cumulative counts',()=>{
 const recorder=createModelTransferRecorder();
 recorder.begin(0);
 for(let index=0;index<300;index++){
   recorder.transfer(false,true);
   recorder.frame(index*201+1,index===0?null:(index-1)*201+1,5);
 }
 const result=recorder.finish();
 assert.equal(result.promotions,300);
 assert.equal(result.demotions,0);
 assert.equal(result.events.length,256);
});

test('renderer probe closes every browser WebSocket before it can connect to the server',()=>{
 const trial={network:{blockedWebSockets:0}},calls=[];
 blockRendererWebSocket({close(){calls.push('close');},connectToServer(){calls.push('connect');}},trial);
 assert.deepEqual(calls,['close']);assert.equal(trial.network.blockedWebSockets,1);
});

test('tracking worker prelude never instantiates a server WebSocket',async()=>{
 let nativeConnections=0,opened=false;
 const context={WebSocket:class {constructor(){nativeConnections++;}},queueMicrotask};
 runInNewContext(rendererTrackingWorkerPrelude(),context);
 const socket=new context.WebSocket('ws://127.0.0.1/ws/live');socket.onopen=()=>{opened=true;};
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(nativeConnections,0);assert.equal(opened,true);assert.equal(socket.readyState,1);
 socket.close();assert.equal(socket.readyState,3);
});

test('visual capture requires nonempty WebM content and a phase offset',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'renderer-video-'));
 const file=path.join(directory,'trial.webm');
 try{
   await writeFile(file,Buffer.alloc(0));await assert.rejects(verifyRendererVideoFile(file));
   await writeFile(file,Buffer.alloc(2048));await assert.rejects(verifyRendererVideoFile(file));
   await writeFile(file,Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(2044)]));
   assert.equal((await verifyRendererVideoFile(file)).bytes,2048);
   assert.equal(rendererVideoOffsetMs('2026-09-27T00:00:00.000Z','2026-09-27T00:00:03.250Z'),3250);
 }finally{await rm(directory,{recursive:true,force:true});}
});
