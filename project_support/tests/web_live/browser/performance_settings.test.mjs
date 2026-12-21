import test from 'node:test';
import assert from 'node:assert/strict';
import {performanceProfile,layerBudgets,PERFORMANCE_LIMITS,PERFORMANCE_PRESETS} from '../../../../digital_twin/visualization/web/performance_profile.js';
import {performanceSettings} from '../../../../user_application/web/performance_settings.js';
import {LiveGlobe} from '../../../../digital_twin/visualization/web/globe.js';
import {CameraRenderBudget} from '../../../../digital_twin/visualization/web/render_budget.js';
import {LABEL_FADE_MS} from '../../../../digital_twin/visualization/web/label_fade.js';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
test('untrusted local preferences are bounded and defaults retain nearby terrain detail',()=>{
  assert.equal(performanceProfile(null).terrainError,2);
  assert.equal(performanceProfile({preset:'quality'}).terrainError,1.5);
  assert.equal(performanceProfile({preset:'fleet'}).terrainError,2);
  for(const [key,[min,max]] of Object.entries(PERFORMANCE_LIMITS)){
    assert.equal(performanceProfile({[key]:-1e9})[key],min);
    assert.equal(performanceProfile({[key]:1e9})[key],max);
    for(const bad of ['',' ',null,Infinity,'bad'])assert.equal(performanceProfile({[key]:bad})[key],performanceProfile()[key]);
  }
  assert.equal(layerBudgets({maxModels:160}).entities.maxResidentModels,256);
  assert.equal(performanceProfile().maxDetailedModels,10);
  assert.equal(performanceProfile({preset:'quality'}).maxDetailedModels,10);
  assert.equal(layerBudgets({preset:'fleet'}).entities.maxDetailedModels,10);
  assert.equal(layerBudgets({preset:'quality'}).buildings.builds,1,'downloads never authorize a burst of GPU builds');
  const quality=performanceProfile({preset:'quality'});
  assert.equal(layerBudgets({...quality,preset:'custom',annotationHz:30}).buildings.retainedCells,96);
});
// 2026-12-17, the owner: "시각화 프리셋??? 지워, 그래픽에서 이미 선택했는데 여기 프리셋이 또 있어? 사람이 뭐 선택하게 하지 마,
// 이미 시스템 내부에서 되고 있는 거잖아". There was a preset to pick here, eleven sliders under it and a line of frame
// figures. The layers' budgets now follow the 화질 choice (scene_look.js QUALITY_GRADES) and nothing here is a control.
test('the budgets follow the quality choice: a preset is chosen for the map, not by a person, and nothing is stored',()=>{
  const changes=[],ui=performanceSettings({profile:performanceProfile});
  for(const name of ['row','select','controls','status','report'])assert.equal(ui[name],undefined,`${name} is not offered`);
  ui.choose('quality');assert.deepEqual(changes,[],'chosen before the map exists: applied when it does');
  ui.attach(p=>changes.push(p));
  assert.equal(changes.at(-1).preset,'quality');assert.equal(changes.at(-1).maxModels,96);
  ui.choose('quality');assert.equal(changes.length,1,'the same preset again changes nothing');
  ui.choose('fleet');assert.equal(changes.at(-1).maxModels,24);assert.equal(changes.at(-1).terrainError,2);
  ui.choose('balanced');assert.deepEqual(changes.at(-1),performanceProfile());
  assert.deepEqual(ui.value,performanceProfile());assert.equal(ui.preset,'balanced');
  const source=read('user_application/web/performance_settings.js');
  assert.doesNotMatch(source,/localStorage|getItem|setItem|sliderSetting|el\('select'/,'no control, and what an older browser kept is not read');
});
test('each quality grade names a display mode, a preset and a building detail, and the map applies all three',async()=>{
  const {QUALITY_GRADES,QUALITY_CHOICES,qualityGrade}=await import('../../../../digital_twin/visualization/web/scene_look.js');
  assert.deepEqual(Object.keys(QUALITY_GRADES),Object.keys(QUALITY_CHOICES),'a grade for every choice, in the order shown');
  for(const [id,grade] of Object.entries(QUALITY_GRADES)){
    assert.ok(['auto','sharp','efficient'].includes(grade.display),id);
    assert.ok(Object.hasOwn(PERFORMANCE_PRESETS,grade.preset),id);
    assert.ok(['compact','balanced','wide'].includes(grade.buildings),id);
  }
  assert.deepEqual({...QUALITY_GRADES.high},{display:'sharp',preset:'quality',buildings:'wide'});
  assert.deepEqual({...QUALITY_GRADES.low},{display:'efficient',preset:'fleet',buildings:'compact'});
  assert.deepEqual({...QUALITY_GRADES.auto},{display:'auto',preset:'balanced',buildings:'balanced'});
  assert.deepEqual({...QUALITY_GRADES.medium},{...QUALITY_GRADES.auto},'균형 holds the sky at its middle detail; the rest is as 자동');
  assert.equal(qualityGrade('nonsense'),QUALITY_GRADES.auto);assert.equal(qualityGrade(),QUALITY_GRADES.auto);
  const app=read('user_application/web/app.js');
  assert.match(app,/const grade=qualityGrade\(quality\);\n\s+displayQuality\.setMode\(grade\.display\);\n\s+performanceControls\.choose\(grade\.preset\);/);
  assert.match(app,/if\(operationsWatch\?\.look\)look=operationsWatch\.look;\n\s+applyGrade\(look\.quality\);/,'the replay\'s own choice grades the picture while it is open');
  assert.match(app,/const performanceControls=performanceSettings\(\{profile:performanceProfile\}\);/);
  assert.doesNotMatch(app,/performanceControls\.(row|report|controls)/);
});

test('globe applies budgets to display layers only and getter diagnostics remain readable',()=>{
  const got={},g=Object.create(LiveGlobe.prototype);
  g.viewer={targetFrameRate:0,scene:{globe:{},fog:{},requestRender(){got.render=true}}};
  g.entityScene={setPerformanceOptions:p=>got.entity=p,stats:{models:7}};
  g.vworldBuildings={setStreamingBudget:p=>got.buildings=p,get stats(){return {loading:2}}};
  g.vertiportLayer={setPerformanceOptions:p=>got.port=p};
  g.renderBudget=new CameraRenderBudget();g.detail={};g.timing={summary:()=>({fps:60})};
  // The frame rate is not an option (frame_pace.js paces the widget at 30): a rate handed in changes nothing, and
  // Cesium's own gate, which skips frames that land on it, is never set.
  g.setPerformanceOptions({preset:'fleet',fog:0,targetFps:45});
  assert.equal(g.viewer.targetFrameRate,0,'left as it was');assert.equal(g.performanceOptions.targetFps,30);
  assert.equal(got.entity.maxModels,24);assert.equal(got.entity.maxDetailedModels,10);
  g.setPerformanceOptions({preset:'fleet',fog:0,targetFps:60});
  assert.equal(g.performanceOptions.targetFps,30);assert.equal(g.renderBudget.targetFrameMs,1000/30);
  assert.equal(got.buildings.builds,1);assert.equal(got.port.detailDistance,4000);
  assert.equal(g.detail.base,2);assert.equal(g.viewer.scene.fog.enabled,false);
  assert.deepEqual(g.performanceSummary().buildings,{loading:2});assert.equal(g.performanceSummary().models,7);
});
test('manual sharp motion floor stays crisp, and a 30 FPS cap is not classified as overload',()=>{
  const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0}};
  for(const config of [{minimumScale:1,targetFps:60},{minimumScale:.7,targetFps:30}]){
    const b=new CameraRenderBudget();b.configure(config);
    for(let now=0;now<3000;now+=33){camera.positionWC.x++;b.update(camera,{now,frameMs:33});}
    assert.equal(b.scale,1);
  }
  const b=new CameraRenderBudget();b.configure({minimumScale:.6});
  for(let now=0;now<6000;now+=50){camera.positionWC.x++;b.update(camera,{now,frameMs:50});}
  assert.equal(b.scale,.6,'manual lower floors are reachable under sustained movement load');
});
test('annotation cadence does not throttle aircraft position updates or suppress arrival initialization',()=>{
  const g=Object.create(LiveGlobe.prototype);let updates=0;
  const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:-1}};
  g.viewer={isDestroyed:()=>false,camera};g.C={};g.performanceOptions={annotationHz:30};
  g.routeLayer={owned:[],visible:true};g.infrastructureLabelFade={update(){updates++}};
  g.routeGeometryFade={update(){}};
  // A camera on the move: every pass has distances to re-read.
  for(let now=0;now<1000;now+=1000/60){camera.positionWC.x+=1;g.paintInfrastructureFade(now);}
  assert.ok(updates>=20&&updates<=31);
  const before=updates;g.startArrivalFade(1001);assert.equal(updates,before+1);
});

test('a moving aircraft label does not invalidate a settled route and deck every sample',()=>{
  const g=Object.create(LiveGlobe.prototype);
  g.viewer={camera:{positionWC:{x:2,y:3,z:4}}};g.C={};g.performanceOptions={annotationHz:60};
  const marker={},unpainted={},label={};
  g.flightLayer={vehicle:{marker},visible:true,sample:{time_s:0}};
  g.routeLayer={owned:[],visible:true,revision:1};
  g.vertiportLayer={owned:new Map([[1,[unpainted,label]]]),annotations:new Map([[1,[label]]]),visible:true,revision:1};
  const passes=[];let routes=0;
  g.routeGeometryFade={update(){routes++;},started:0};
  g.infrastructureLabelFade={update(entities){passes.push(...entities);},started:0};
  for(let i=0;i<100;i++){g.flightLayer.sample.time_s=i;g.paintInfrastructureFade(i*20);}
  assert.equal(routes,1);assert.equal(passes.filter(e=>e===marker).length,100);
  assert.deepEqual(passes.filter(e=>e!==marker),[label]);
  g.flightLayer.vehicle=null;g.paintInfrastructureFade(2000);
  assert.equal(g.flightMarkers,null);g.viewer.camera.positionWC.x++;g.paintInfrastructureFade(2020);assert.equal(routes,2);
});

test('a stationary route gets its final opacity even when the next frame misses the entire fade',()=>{
  const g=Object.create(LiveGlobe.prototype),passes=[];
  g.viewer={camera:{positionWC:{x:2,y:3,z:4}}};
  g.routeLayer={owned:[],visible:true,revision:1};
  g.infrastructureLabelFade={update(){},started:0};
  g.routeGeometryFade={started:0,update(layer,v,now){passes.push(now);this.started=1;}};
  g.paintInfrastructureFade(100);
  g.paintInfrastructureFade(100+LABEL_FADE_MS+500);
  g.paintInfrastructureFade(100+LABEL_FADE_MS+1000);
  assert.deepEqual(passes,[100,100+LABEL_FADE_MS+500],'settle once, then return to idle');
});

test('turning a handheld camera in place reprojects labels but keeps settled route distances',()=>{
  const g=Object.create(LiveGlobe.prototype);
  let labels=0,lines=0,ground=50;
  const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:-1}};
  g.viewer={camera};g.C={};g.handheld=true;
  g.routeLayer={owned:[],visible:true,revision:0};
  g.infrastructureLabelFade={update(){labels++},started:0};
  g.routeGeometryFade={ground:{read:()=>ground},update(){lines++},started:0};
  let time=500;
  const turn=()=>{camera.directionWC.x+=.01;g.paintInfrastructureFade(time+=160);};
  turn();turn();turn();
  assert.equal(labels,3);assert.equal(lines,1);
  camera.positionWC.z++;turn();
  g.routeLayer.revision++;turn();
  ground++;turn();
  g.routeLayer.hovered={id:'a'};turn();
  g.annotationActiveUntil=time+300;turn();turn();turn();
  assert.equal(lines,7,'movement, network, terrain, hover and an ongoing fade invalidate');
  assert.equal(labels,10);
});

test('an idle map is not walked: the fade pass rests until the camera, the layers or a fade change',()=>{
  const g=Object.create(LiveGlobe.prototype);let updates=0;
  const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:-1}};
  // A cadence finer than the 16 ms steps below, so every step is a candidate pass.
  g.viewer={isDestroyed:()=>false,camera};g.C={};g.performanceOptions={annotationHz:120};
  g.routeLayer={owned:[],visible:true,revision:0};g.vertiportLayer={owned:new Map(),visible:true,revision:0};
  g.infrastructureLabelFade={update(){updates++},started:0};g.routeGeometryFade={update(){},started:0};
  for(let now=0;now<2000;now+=16)g.paintInfrastructureFade(now);
  assert.equal(updates,1,'one pass settles the picture; nothing changes after it');
  // A redraw of the network: the new entities are faded in, for one fade length.
  g.routeLayer.revision=1;g.infrastructureLabelFade.update=()=>{updates++;g.infrastructureLabelFade.started=1;};
  for(let now=2000;now<2000+LABEL_FADE_MS+500;now+=16)g.paintInfrastructureFade(now);
  const faded=updates;
  assert.ok(faded>=LABEL_FADE_MS/16-3&&faded<=LABEL_FADE_MS/16+4,`the fade ran to its end and stopped: ${faded}`);
  for(let now=4000;now<5000;now+=16)g.paintInfrastructureFade(now);
  assert.equal(updates,faded,'then the map rests again');
  // The camera moves: every tick has distances to re-read, and a label
  // entering its band on the way starts a fade.
  for(let now=5000;now<5500;now+=16){camera.directionWC.x+=.001;if(now===5000)g.infrastructureLabelFade.started=2;g.paintInfrastructureFade(now);}
  assert.ok(updates-faded>=25,'a moving camera is followed at the annotation cadence');
  const moved=updates;
  for(let now=5500;now<5500+LABEL_FADE_MS+200;now+=16)g.paintInfrastructureFade(now);
  const afterMove=updates;
  for(let now=7000;now<8000;now+=16)g.paintInfrastructureFade(now);
  assert.equal(updates,afterMove,'and rests once the camera stops and the last fade is done');
  assert.ok(afterMove>moved,'the fade that the move began finishes first');
  // The layers change with the camera still: a deck was placed.
  g.vertiportLayer.revision=1;g.paintInfrastructureFade(8000);
  assert.equal(updates,afterMove+1);
});

test('hybrid keeps plain fallback active beside photo tiles and provider switches release its mask',()=>{
  const g=Object.create(LiveGlobe.prototype),states={};g.buildingsEnabled=true;
  for(const key of ['buildings','vworldBuildings','vworld3d','hybridBuildings'])g[key]={setEnabled:value=>states[key]=value};
  g.setBuildingsProvider('vworld_hybrid');
  assert.equal(g.buildingProvider,'vworld_hybrid');
  assert.deepEqual(states,{buildings:false,vworldBuildings:true,vworld3d:true,hybridBuildings:true});
  g.setBuildingsEnabled(false);
  assert.ok(Object.values(states).every(value=>value===false));
  g.setBuildingsEnabled(true);g.setBuildingsProvider('vworld_3d');
  assert.deepEqual(states,{buildings:false,vworldBuildings:false,vworld3d:true,hybridBuildings:false});
  g.setBuildingsProvider('vworld');
  assert.deepEqual(states,{buildings:false,vworldBuildings:true,vworld3d:false,hybridBuildings:false});
});

// 2026-12-17 the owner: at most 30 frames a second and no way to choose otherwise (visualization/frame_pace.js).
test('no frame rate is offered: every preset, and a 60 saved by an older version, is paced at 30',()=>{
 const changes=[],ui=performanceSettings({profile:performanceProfile});
 ui.attach(v=>changes.push(v));
 for(const preset of Object.keys(PERFORMANCE_PRESETS)){ui.choose(preset);assert.equal(ui.value.targetFps,30,preset);assert.equal(changes.at(-1).targetFps,30,preset);}
 assert.equal(performanceProfile({preset:'balanced',targetFps:60}).targetFps,30,'a rate kept by an older version is not read');
 assert.equal(Object.hasOwn(PERFORMANCE_LIMITS,'targetFps'),false);
});

test('balanced keeps the same terrain error with fewer idle imagery tiles and honours manual retention',()=>{
  assert.equal(performanceProfile().terrainCache,384);
  assert.equal(performanceProfile().terrainError,2);
  assert.equal(performanceProfile({preset:'quality'}).terrainCache,1536);
  assert.equal(performanceProfile({preset:'custom',terrainCache:768}).terrainCache,768);
});
