// A phone or tablet browser closes a page that keeps what a desktop page keeps (2026-12-16 user report: "계속
// 모바일로 접속해서 중간에 좀 하다보면 새로고침이 계속", on two current iPhones). visualization/web/
// memory_class.js says which pages those are and what they keep; these are the places that ask it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {memoryClass,handheld,HANDHELD,MEMORY_CLASSES} from '../../../visualization/web/memory_class.js';
import {detailFor} from '../../../visualization/web/detail_grades.js';
import {EntityScene} from '../../../visualization/web/entity_scene.js';
import {fittedCockpit} from '../../../platform/web/flight_instruments.js';
import {HANDHELD_FRAME,layerBudgets,performanceProfile} from '../../../visualization/web/performance_profile.js';
import {buildingCacheBytes,buildingOverflowBytes,buildingRange} from '../../../visualization/web/building_streaming.js';
import {createStarSkyBox} from '../../../visualization/web/globe_style.js';
import {loadGlobeImage} from '../../../visualization/web/space_shading.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');
const MIB=1024*1024;
const view=({coarse=false,touch=0,platform='Win32',search=''}={})=>({
  matchMedia:query=>({matches:query==='(pointer: coarse)'&&coarse}),navigator:{maxTouchPoints:touch,platform},location:{search}});

test('a page whose main pointer is a finger is handheld; a desktop is not, whatever its touch screen',()=>{
  assert.deepEqual([...MEMORY_CLASSES],['desktop','handheld']);
  assert.equal(memoryClass(view({coarse:true,touch:5,platform:'iPhone'})),'handheld');
  assert.equal(memoryClass(view({coarse:true,touch:5,platform:'Linux armv81'})),'handheld','an Android phone or tablet');
  assert.equal(memoryClass(view({coarse:false,touch:10})),'desktop','a laptop with a touch screen and a mouse');
  assert.equal(memoryClass(view()),'desktop');
  // An iPad asking for the desktop site says it is a Mac; a Mac has no touch points.
  assert.equal(memoryClass(view({coarse:false,touch:5,platform:'MacIntel'})),'handheld');
  assert.equal(memoryClass(view({coarse:false,touch:0,platform:'MacIntel'})),'desktop');
  // Nothing to ask (a test, a worker): a desktop, so nothing changes where nobody chose.
  assert.equal(memoryClass({}),'desktop');assert.equal(memoryClass(null),'desktop');assert.equal(handheld({}),false);
  assert.equal(handheld(),false,'this test runs as a desktop');
});

test('the address chooses for one visit, either way, and nothing else is taken for a choice',()=>{
  assert.equal(memoryClass(view({search:'?memory=handheld'})),'handheld');
  assert.equal(memoryClass(view({coarse:true,search:'?diagnostics&memory=desktop'})),'desktop');
  assert.equal(memoryClass(view({coarse:true,search:'?memory=huge'})),'handheld');
  assert.equal(memoryClass(view({search:'?memory='})),'desktop');
});

test('the handheld budget is smaller than the desktop number it replaces, every line of it',()=>{
  assert.ok(Object.isFrozen(HANDHELD));
  assert.ok(HANDHELD.buildingMB<=128&&HANDHELD.buildingOverflowMB<HANDHELD.buildingMB);
  assert.ok(HANDHELD.buildingError>=16&&HANDHELD.buildingRangeShare>0&&HANDHELD.buildingRangeShare<1);
  assert.ok(HANDHELD.terrainTiles<=128&&HANDHELD.terrainError>2);
  assert.ok(HANDHELD.models<=16&&HANDHELD.shadowMap<=1024&&HANDHELD.starFace<=512&&HANDHELD.retainedPrograms===0);
  assert.equal(HANDHELD.keptStudios,1);
  // The two scenes of a flight room.
  const {ground,city}=detailFor('auto',null,{hand:true,scenes:2});
  assert.ok(ground.tiles<=256&&ground.tilesBeside<ground.tiles);
  assert.ok(city.memoryMB<=128&&city.memoryBesideMB<city.memoryMB);
  assert.ok(HANDHELD.paintedPixels<=2048&&HANDHELD.earthPixels<=4096);
});

test('the map hands its layers the operator\'s choices on a desktop and capped ones on a handheld page',()=>{
  const chosen=performanceProfile({preset:'quality'});
  const desktop=layerBudgets(chosen),hand=layerBudgets(chosen,HANDHELD);
  // The desktop: exactly what it was, and the ground's cache and detail as chosen.
  assert.deepEqual(desktop.entities,{maxModels:96,maxDetailedModels:10,maxResidentModels:192,modelCacheSeconds:20,modelLoads:3,movingModelLoads:1,rotorMinPixels:12,fullRigPixels:160,watchedRigPixels:0});
  assert.equal(desktop.frame,null,'a desktop frame is not paced or thinned');
  assert.deepEqual(desktop.buildings,{fetches:6,builds:1,retainedCells:96});
  // A desktop page stops drawing a vertiport's building faces where they are a pixel or two (DESKTOP_FRAME, 2026-12-17).
  assert.deepEqual(desktop.vertiports,{detailDistance:8000,lifeDistance:3000,structureDistance:12000});
  assert.deepEqual(desktop.terrain,{cache:1536,error:1.5});
  assert.deepEqual(layerBudgets(chosen,null),desktop);
  // A handheld page: no more than it can keep, whatever was chosen.
  assert.equal(hand.entities.maxModels,Math.min(HANDHELD.models,HANDHELD_FRAME.models));
  // And no more than a phone can draw in a frame: one full rig (the selected or flown aircraft), deck detail and
  // deck life only close by, an even 30 frames a second.
  assert.equal(hand.frame,HANDHELD_FRAME);assert.equal(HANDHELD_FRAME.targetFps,30);
  assert.equal(hand.entities.maxDetailedModels,1);assert.ok(hand.entities.fullRigPixels>=1e5);
  assert.ok(hand.vertiports.detailDistance<=1500&&hand.vertiports.structureDistance<=4000&&HANDHELD_FRAME.people<=16);
  assert.equal(hand.vertiports.lifeDistance,120,'nearby shelters and chargers remain visible');assert.ok(HANDHELD_FRAME.deckLife<=150);
  assert.ok(hand.entities.maxResidentModels<=HANDHELD.models+4&&hand.entities.modelCacheSeconds<20&&hand.entities.modelLoads===1);
  assert.deepEqual(hand.terrain,{cache:HANDHELD.terrainTiles,error:HANDHELD.terrainError});
  assert.ok(hand.buildings.fetches<=2&&hand.buildings.retainedCells<64&&hand.vertiports.detailDistance<=3000);
  // A choice already below the cap is left alone.
  const modest=layerBudgets({...performanceProfile({preset:'fleet'}),terrainError:4},HANDHELD);
  assert.equal(modest.terrain.error,4);assert.equal(modest.entities.maxModels,Math.min(HANDHELD.models,HANDHELD_FRAME.models));
  const globe=read('visualization/web/globe.js');
  // The third word is a desktop display drawing lean (display_resolution.js): a handheld page's own budget comes first.
  assert.match(globe,/budgets=layerBudgets\(p,this\.handheld\?HANDHELD:null,lean,eased\)/);
  assert.match(globe,/v\.scene\.globe\.tileCacheSize=terrain\.cache;/);
  assert.match(globe,/this\.detail\.base=terrain\.error;this\.detail\.error=terrain\.error;/);
});

test('the map\'s buildings: one small budget on a handheld page, photo or plain, asked for coarser and drawn less far',()=>{
  assert.equal(buildingCacheBytes('balanced',false,null),192*MIB);assert.equal(buildingCacheBytes('balanced',true,null),768*MIB);
  assert.equal(buildingOverflowBytes(false,null),64*MIB);assert.equal(buildingOverflowBytes(true,null),128*MIB);
  for(const quality of ['compact','balanced','wide'])for(const textured of [false,true]){
    assert.equal(buildingCacheBytes(quality,textured,HANDHELD),Math.min(buildingCacheBytes(quality,textured,null),HANDHELD.buildingMB*MIB));
    assert.equal(buildingOverflowBytes(textured,HANDHELD),HANDHELD.buildingOverflowMB*MIB);
  }
  assert.equal(buildingRange('auto',0,null),8000);assert.equal(buildingRange('metro',0,null),40000);
  assert.equal(buildingRange('auto',0,HANDHELD),8000*HANDHELD.buildingRangeShare);
  assert.equal(buildingRange('metro',5000,HANDHELD),40000*HANDHELD.buildingRangeShare);
  // Here, a desktop: the defaults are the desktop's.
  assert.equal(buildingCacheBytes('balanced',true),768*MIB);assert.equal(buildingRange('auto',0),8000);
  const source=read('visualization/web/building_streaming.js');
  assert.match(source,/const HAND=handheld\(\)\?HANDHELD:null;/);
  assert.match(source,/return \(hand\?HAND_DETAIL:DETAIL\)\[lean&&choice==='auto'\?'slow':choice\]\.city;/,'how coarsely is one table, a phone has its own rows');
  assert.match(source,/const overflow=buildingOverflowBytes\(true\)\+this\.visibleBudget-cacheBytes;/);
});

test('a covered map on a handheld page lets its tiles go in one frame looking away, and puts the camera back',()=>{
  const globe=read('visualization/web/globe.js');
  assert.match(globe,/if\(resting&&this\.handheld\)this\.releaseForRest\(\);/);
  const release=globe.slice(globe.indexOf('  releaseForRest() {'),globe.indexOf('  setSunEnabled(enabled)'));
  // Never under a cockpit or a recording, which keep the map drawn; never with nothing to draw into.
  assert.match(release,/if\(!camera\|\|this\.cockpit\?\.active\|\|this\.recorder\|\|!\(v\.canvas\?\.clientWidth>0&&v\.canvas\?\.clientHeight>0\)\)return false;/);
  assert.match(release,/if\(globe\)globe\.tileCacheSize=0;/);
  assert.match(release,/primitives\.get\(i\)\?\.trimLoadedTiles\?\.\(\);/);
  assert.ok(release.indexOf('scene.render();')>release.indexOf('trimLoadedTiles'),'the frame is drawn after everything is told to go');
  assert.match(release,/finally\{\s+for\(const \[key,value\] of kept\)camera\[key\]=value;\s+if\(globe&&cache!==undefined\)globe\.tileCacheSize=cache;\s+this\.releasing=false;/);
  // The frame that does it is none of the map's own work.
  assert.match(globe,/if\(this\.releasing\)return;/);
  // The page: programs are not compiled ahead, a domain's pages are not loaded ahead, one studio stays.
  const app=read('platform/web/app.js');
  assert.match(app,/import \{handheld,HANDHELD\} from '\/visualization\/memory_class\.js';/);
  assert.match(app,/if\(!handheld\(\)(&&[^;]*)?\)await globe\.warmUpShaders\(mapPass\);/);
  assert.match(app,/const ahead=handheld\(\)\|\|domain!=='satellite'\?\{modules:\{\},extras:\{\}\}:\{modules:pageModules,extras:domainExtras\};/);
  assert.match(app,/keep:handheld\(\)\?HANDHELD\.keptStudios:Infinity,/);
});

test('the star sky is the same stars on smaller faces, and an Earth picture wider than the limit is made smaller',async()=>{
  const drawn=[];
  const canvas=()=>({width:0,height:0,getContext:()=>({fillRect(){},beginPath(){},arc(x,y,r){drawn.push([x,y,r]);},fill(){},set fillStyle(_){}})});
  const C={SkyBox:class{constructor({sources}){this.sources=sources;}}};
  const full=createStarSkyBox(C,canvas),stars=drawn.splice(0);
  const small=createStarSkyBox(C,canvas,512),fewer=drawn.splice(0);
  assert.equal(full.sources.positiveX.width,1024);assert.equal(small.sources.positiveX.width,512);assert.equal(small.sources.negativeZ.height,512);
  assert.equal(stars.length,fewer.length);
  assert.ok(Math.abs(fewer[0][0]-stars[0][0]/2)<1e-9&&Math.abs(fewer[7][1]-stars[7][1]/2)<1e-9,'each star at the same place on the sky');
  // An Earth picture: left alone under the limit, resized once above it, the full decode closed.
  const calls=[];let closed=0;
  const decode=async(source,options)=>{calls.push(options);return source.bitmap?{width:options.resizeWidth,height:options.resizeHeight}:{bitmap:true,width:8192,height:4096,close(){closed++;}};};
  const fetchImpl=async()=>({ok:true,blob:async()=>({})});
  const kept=await loadGlobeImage('/lights.webp',{fetchImpl,decode,limit:Infinity});
  assert.equal(kept.width,8192);assert.equal(calls.length,1);assert.equal(closed,0);
  const less=await loadGlobeImage('/lights.webp',{fetchImpl,decode,limit:2048});
  assert.deepEqual([less.width,less.height],[2048,1024]);assert.equal(closed,1);
  assert.equal(calls.at(-1).imageOrientation,undefined,'turned the right way up once, by the first decode');
  assert.equal(calls.at(-2).imageOrientation,'flipY');
});

test('the other scenes ask the same class: flight room, clipping texture, aprons, shadows, the model stage',()=>{
  const scene=read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene,/const HAND = handheld\(\);/);
  assert.match(scene,/get detailRow\(\) \{ return detailFor\(this\.quality, this\.displays\?\.\[0\], \{hand: HAND, /,'and what it keeps comes from the one table');
  assert.match(read('visualization/web/apron_upload.js'),/export const APRON_PIXELS=handheld\(\)\?HANDHELD\.paintedPixels:4096;/);
  assert.match(read('visualization/web/apron_upload.js'),/worker\.postMessage\(\{layout:record\.layout,name:record\.name,maxPixels:APRON_PIXELS\}\);/);
  assert.match(read('visualization/web/apron_worker.js'),/maxPixels:Number\.isInteger\(data\.maxPixels\)&&data\.maxPixels>0\?Math\.min\(data\.maxPixels,4096\):4096/);
  assert.match(read('visualization/web/vertiport_pilot_detail.js'),/\{maxPixels:APRON_PIXELS,maxPixelsPerMetre:48\}/);
  assert.match(read('visualization/web/cockpit_environment.js'),/size:Math\.min\(inside\?1024:2048,SHADOW_LIMIT\)/);
  assert.match(read('visualization/web/landing_reality_view.js'),/viewer\.shadowMap\.size=handheld\(\)\?HANDHELD\.shadowMap:2048;/);
  for(const file of ['deck_scene3d.js','terminal_scene3d.js']){
    const source=read(`solutions/aam/integrated_operations/ui/vertiport_studio/${file}`);
    assert.match(source,/const hand=memory\?\.handheld\?\.\(\)\?memory\.HANDHELD:null;/);
    assert.match(source,/msaaSamples:hand\?1:4/);assert.match(source,/scene\.shadowMap\.size=hand\?hand\.shadowMap:2048;/);
  }
  assert.match(read('visualization/web/geometry_workers.js'),/if\(workers\.length<width&&!workers\.includes\(this\)\)workers\.push\(this\);/);
  // The 3D model stage: its budget by what the page says, the desktop's unchanged.
  const stage=read('solutions/cinema/studio/ui/model_stage.js');
  assert.match(stage,/desktop:Object\.freeze\(\{ratio:2,samples:4,shadow:4096,mirror:2048,mirrorSamples:4,environments:Infinity,texture:Infinity\}\)/);
  assert.match(stage,/const budget=this\.budget=handheld\?STAGE_BUDGET\.handheld:STAGE_BUDGET\.desktop;/);
  assert.match(stage,/const ratio=Math\.min\(this\.window\.devicePixelRatio\|\|1,this\.budget\.ratio\);/);
  assert.match(read('solutions/cinema/studio/ui/model_gallery_studio.js'),/handheld:this\.handheld\}\);/);
});

function element(){
  return {hidden:true,dataset:{},children:[],removed:false,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},
    append(child){this.children.push(child);},remove(){this.removed=true;},setAttribute(){},replaceChildren(){}};
}
function shell(keep){
  const created=[];
  const document={createElement:()=>element(),documentElement:{dataset:{}},defaultView:null};
  const root=element(),body=element();root.querySelector=selector=>selector==='[data-studio-body]'?body:null;
  const studio=name=>host=>{const made={name,host,destroyed:false,active:true,
    activate(){this.active=true;},deactivate(){this.active=false;},destroy(){this.destroyed=true;}};created.push(made);return made;};
  const pages={vertiport:studio('vertiport'),routes:studio('routes'),psu:studio('psu')};
  return {studios:new StudioShell({document,root,pages,...(keep===undefined?{}:{keep})}),created};
}
const uam={id:'design_analysis',domain:'uam',label:'OpsSim'};
const item=opens=>({id:opens,opens,label:opens});

test('a handheld page keeps one studio: the one before goes as the next is opened, never the one in hand',async()=>{
  const {studios,created}=shell(1);
  await studios.open(uam,item('vertiport'));
  await studios.open(uam,item('routes'));
  assert.deepEqual(studios.kept().map(page=>page.key),['routes']);
  assert.equal(created[0].destroyed,true);assert.equal(created[0].host.removed,true,'its page is taken out, not hidden');
  assert.equal(created[1].destroyed,false);
  // Back at the cards and in again: the same page, its work kept.
  studios.close();
  await studios.open(uam,item('routes'));
  assert.equal(created.length,2);assert.equal(created[1].active,true);
  // The first one again is made again.
  await studios.open(uam,item('vertiport'));
  assert.equal(created.length,3);assert.deepEqual(studios.kept().map(page=>page.key),['vertiport']);
  assert.equal(created[1].destroyed,true);
});

test('a desktop keeps every studio of the domain, as before; a count between keeps the newest',async()=>{
  const all=shell();
  for(const name of ['vertiport','routes','psu'])await all.studios.open(uam,item(name));
  assert.deepEqual(all.studios.kept().map(page=>page.key),['vertiport','routes','psu']);
  assert.equal(all.created.some(made=>made.destroyed),false);
  const two=shell(2);
  for(const name of ['vertiport','routes','psu'])await two.studios.open(uam,item(name));
  assert.deepEqual(two.studios.kept().map(page=>page.key),['routes','psu']);
  // Opening a kept one makes it the newest: the other is the one to go next.
  await two.studios.open(uam,item('routes'));
  await two.studios.open(uam,item('vertiport'));
  assert.deepEqual(two.studios.kept().map(page=>page.key),['routes','vertiport']);
  // A nonsense count keeps the page in hand at least.
  assert.equal(shell(0).studios.keep,1);assert.equal(shell(NaN).studios.keep,Infinity);
});

test('on a handheld page only the aircraft the person is with is drawn in full, and the rest are background',()=>{
  const lean=Object.assign(Object.create(EntityScene.prototype),{performance:{fullRigPixels:HANDHELD_FRAME.fullRigPixels,watchedRigPixels:HANDHELD_FRAME.watchedRigPixels},manualDisplay:null,cockpitModel:null});
  const item=(over={})=>({selected:false,pixels:400,entity:{entity_id:'a',flight_phase:'cruise'},model:{},...over});
  assert.equal(lean.leanRigs(),true);
  assert.equal(lean.wantsFullRig(item()),false,'a large aircraft nobody chose keeps its exterior');
  assert.equal(lean.compactBelow(item()),120);
  assert.equal(lean.wantsFullRig(item({selected:true,pixels:280})),false,'the watched aircraft keeps its exterior at following distance');
  assert.equal(lean.wantsFullRig(item({selected:true,pixels:HANDHELD_FRAME.watchedRigPixels})),true,'and earns its full rig seen from close');
  assert.equal(lean.wantsFullRig(item({selected:true,pixels:HANDHELD_FRAME.watchedRigPixels*.85,modelVariant:'full'})),true,'keeping it a little below that');
  assert.equal(lean.wantsFullRig(item({selected:true,pixels:HANDHELD_FRAME.watchedRigPixels*.7,modelVariant:'full'})),false);
  assert.equal(lean.compactBelow(item({selected:true,pixels:500})),48);
  assert.equal(lean.wantsFullRig(item({seatWantedUntil:performance.now()+5000})),true,'so is one whose cockpit is being entered');
  const seated=item();lean.cockpitModel=seated.model;assert.equal(lean.wantsFullRig(seated),true,'and the one whose cockpit is occupied');
  lean.manualDisplay={id:'a'};lean.cockpitModel=null;assert.equal(lean.wantsFullRig(item()),true,'and the one flown by hand');
  const desk=Object.assign(Object.create(EntityScene.prototype),{performance:{},manualDisplay:null,cockpitModel:null});
  assert.equal(desk.leanRigs(),false);
  assert.equal(desk.wantsFullRig(item({pixels:200})),true,'a desktop still gives a close aircraft its full rig');
  assert.equal(desk.wantsFullRig(item({pixels:100})),false);assert.equal(desk.compactBelow(item()),48);
});

test('a transplanted cockpit is fitted once, so the cockpit that compares it every frame keeps its seat',()=>{
  const profile={eye:[0,0,0],screens:[{id:'nav',center:[2.3,.9,0],right:[0,0,1],up:[.2,.98,0],width:.2,height:.15}],
    cockpit_module:{version:'kp2a_v1',transplant:{scale:[1.1,1.1,1.1]}}};
  const first=fittedCockpit(profile);
  assert.notEqual(first,profile);assert.ok(first.cockpit_module.lower_display&&first.cockpit_module.standby_display);
  assert.equal(fittedCockpit(profile),first);
  const plain={eye:[0,0,0],screens:[]};assert.equal(fittedCockpit(plain),plain);assert.equal(fittedCockpit(null),null);
  assert.match(read('solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js'),/fittedCockpit\(g\.entityScene\.assets\.get\(item\.assetId\)\?\.cockpit\)!==this\.profile/);
});

test('a far pick on a handheld page is covered by a still until the new place has arrived',()=>{
  const globe=read('visualization/web/globe.js');
  assert.ok(HANDHELD_FRAME.pickHoldMs[0]>=500&&HANDHELD_FRAME.pickHoldMs[1]<=5000&&HANDHELD_FRAME.annotationHz<=15);
  assert.match(globe,/far=!departure&&this\.cutsTo\(distance\);/);
  assert.match(globe,/covered=cuts&&\(far\|\|this\.heldPicture\?\.watch\)&&this\.prepareWatchStill\(item\);/);
  assert.match(globe,/if\(!this\.holdWatchView\(item,true\)\)/);
  assert.match(globe,/cutsTo\(distance\) \{return distance>\(this\.handheld\?TRAVEL\.handheldMetres:TRAVEL\.metres\);\}/);
  // An aircraft's still waits for its model (needsModel defaults on; only a satellite drawn as a dot skips it).
  assert.match(globe,/holdPicture\(item,\{bounds=HANDHELD_FRAME\.pickHoldMs,fadeMs=240,report=true,maxWidth=1024,needsModel=true,arrived=null,region=false,watch=false,drawn=false\}=\{\}\)/);
  assert.match(globe,/ground=this\.groundStands\(\),near=watch&&this\.nearCityStands\(\),settled=ground&&this\.destinationSettled\(\)/);
  assert.match(globe,/pending=watch\?pendingView\(this\):null,complete=settled&&!pending\|\|near&&ground&&pending==='buildings'[^;]*;\s+const stands=complete\|\|late;/);
  assert.match(globe,/model=!needsModel\|\|!target\|\|aircraftReady\(target\)\|\|target\.failed;/);
  assert.match(globe,/return age>=least&&stands&&model;/);
  assert.match(globe,/if\(reasons\.every\(reason=>now>=reason\.until\|\|reason\.met\(\)\)\)this\.releasePicture\(\);/);
  assert.match(globe,/if\(this\.heldPicture&&this\.heldPicture\.report!==false&&state\?\.phase==='ready'\)return;/,'nothing else calls the place ready while its still is up');
  assert.match(globe,/destroy\(\) \{this\.endWatchView\(\);this\.releasePicture\(true\);/);
});

test('a handheld map never waits on the GPU for a depth read and does not blur its panels over the live map',async()=>{
  const {WholeLabelOcclusion}=await import('../../../visualization/web/whole_label_occlusion.js');
  const items=new Map([['a',{labelOccluded:true,label:{text:'UAM0001',show:false}}]]);
  let fences=0;
  const gl={fenceSync:()=>{fences++;return {};},clientWaitSync:()=>0,deleteSync(){},SYNC_GPU_COMMANDS_COMPLETE:1};
  const viewer={scene:{context:{_gl:gl},pickPositionSupported:true},camera:{positionCartographic:{height:500}}};
  const check=new WholeLabelOcclusion({},viewer,items,()=>({show:true}));
  check.defer=()=>1;
  check.setDepthChecks(false);
  assert.equal(items.get('a').label.show,true,'a name hidden by an earlier check is given back');
  check.schedule();check.schedule();
  assert.equal(fences,0,'and no fence or read is asked for');
  const scene=Object.assign(Object.create(EntityScene.prototype),{performance:{},labelOcclusion:check,residentModels:new Set(),pendingModels:0});
  const globe=read('visualization/web/globe.js');
  assert.match(globe,/if\(budgets\.frame\)v\.scene\.useDepthPicking=false;/);
  assert.match(read('visualization/web/entity_scene.js'),/this\.labelOcclusion\?\.setDepthChecks\?\.\(!this\.leanRigs\(\)\);/);
  assert.match(read('platform/web/design_system/tokens.css'),/@media \(pointer:coarse\)\{\*,\*::before,\*::after\{-webkit-backdrop-filter:none!important;backdrop-filter:none!important\}\}/);
});
