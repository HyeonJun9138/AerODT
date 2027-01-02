import test from 'node:test';
import assert from 'node:assert/strict';
import {overviewShare} from '../../../visualization/web/overview_share.js';
import {EntityScene, MODEL_LABEL_DEPTH_M, UAM_LABEL_DEPTH_M, UAM_LABEL_FAR_M, uamLabelRange} from '../../../visualization/web/entity_scene.js';
import {loadImageryProvider,loadVisualModel,retryTile,visualModelChoice} from '../../../visualization/web/visual_asset_loader.js';
class Collection {
 values=[]; add(item){this.values.push(item);return item;} remove(item){this.values=this.values.filter(value=>value!==item);}
}
const color={withAlpha:()=>color};
const C={PointPrimitiveCollection:Collection,LabelCollection:Collection,PrimitiveCollection:Collection,BillboardCollection:Collection,Cartesian2:class {constructor(x=0,y=0){Object.assign(this,{x,y});}},
 Cartesian3:{fromArray:(value,_offset,result={})=>Object.assign(result,{x:value[0],y:value[1],z:value[2]})},
 Color:{CYAN:color,BLACK:color,WHITE:color,GRAY:{gray:true},fromCssColorString:value=>value}};
const entity={entity_id:'a',name:'A',kind:'aircraft',quality:'valid',position_ecef_m:[1,2,3],visual_asset_id:'plane'};

test('distant flight visual shares full-rig scale but never replaces a selected craft',()=>{
 const asset={uri:'/base.glb',flight_visual:{uri:'/full.glb',distant_uri:'/light.glb',size_m:13.2,measured_m:7.35}};
 assert.deepEqual(visualModelChoice(asset,{flight:true,distant:true}),{uri:'/light.glb',scale:13.2/7.35,flight:true,distant:true});
 assert.equal(visualModelChoice(asset,{flight:true,distant:false}).uri,'/full.glb');
 assert.equal(visualModelChoice(asset,{flight:false,distant:true}).uri,'/base.glb');
});

test('on a lean page a rig nobody is with any more stands until its exterior can take its place',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>{
   loads.push(option.url.split('/').pop());
   return {url:option.url,ready:true,show:false,destroy(){this.destroyed=true;},errorEvent:{addEventListener(){return()=>{}}}};
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',
   flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',compact_uri:'/visual-assets/fleet.glb',rotors:{nodes:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 Object.assign(scene.performance,{fullRigPixels:1e6,watchedRigPixels:200});
 const item=scene.items.get('a');Object.assign(item,{lod:'model',pixels:300,selected:true});
 await scene.loadModel(item,true);await scene.requestDetailedModel(item);scene.promoteDetailedModels();
 const rig=item.model;assert.equal(item.modelVariant,'full');assert.equal(rig.show,true);
 // Another aircraft is picked: the one left behind is drawn in every frame of the exchange.
 item.selected=false;item.modelHeldUntil=0;loads.length=0;
 scene.trimModels(performance.now());scene.trimModels(performance.now());
 assert.equal(item.model,rig);assert.equal(rig.show,true);
 // Picked again before the exterior has come, it keeps its rig.
 item.selected=true;await new Promise(resolve=>setImmediate(resolve));scene.promoteDetailedModels();
 assert.equal(item.model,rig);assert.equal(item.upgrade,null);assert.equal(rig.show,true);
 for(const [pixels,file,compact] of [[300,'light.glb',false],[90,'fleet.glb',true]]){
   Object.assign(item,{selected:false,pixels,modelVariant:'full'});loads.length=0;const before=item.model;
   scene.trimModels(performance.now());await new Promise(resolve=>setImmediate(resolve));
   assert.equal(item.model,before);scene.promoteDetailedModels();
   assert.notEqual(item.model,before);assert.equal(item.model.show,true);assert.equal(item.modelVariant,'distant');
   assert.deepEqual(loads,[file]);assert.equal(item.compact,compact);
 }
 // A compact model that will not come is not asked for again: the exterior is next.
 Object.assign(item,{modelVariant:'full',pixels:90});item.model.url='/visual-assets/full.glb';loads.length=0;
 scene.trimModels(performance.now());await new Promise(resolve=>setImmediate(resolve));
 item.upgrade.error=true;scene.promoteDetailedModels();assert.equal(item.model.show,true);assert.equal(item.upgrade,null);
 item.upgradeRetryAt=0;scene.trimModels(performance.now());await new Promise(resolve=>setImmediate(resolve));scene.promoteDetailedModels();
 assert.deepEqual(loads,['fleet.glb','light.glb']);assert.equal(item.compact,false);assert.equal(item.model.show,true);
 // One whose only model is its full rig keeps it: there is nothing to go back to.
 const light=scene.visualOf;scene.visualOf=(target,options)=>({...light.call(scene,target,options),distant:false});
 item.modelVariant='full';loads.length=0;const only=item.model;
 scene.trimModels(performance.now());assert.equal(item.model,only);assert.equal(item.upgrade,null);assert.deepEqual(loads,[]);
 scene.visualOf=light;
 // Out of the view there is nothing to keep up.
 item.lod='hidden';scene.trimModels(performance.now());assert.equal(item.model,null);
 scene.destroy();
});

test('detailed rig budget stays independent of the lightweight 3D fleet budget',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>{
   loads.push(option.url);
   return {url:option.url,ready:true,show:false,destroy(){},
     errorEvent:{addEventListener(){return()=>{}}}};
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',
   flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',rotors:{nodes:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:['a','b','c'].map(id=>({...entity,entity_id:id,kind:'uam',source:'scenario'}))});
 scene.setPerformanceOptions({maxModels:3,maxDetailedModels:1,modelLoads:3});
 const [a,b,c]=['a','b','c'].map(id=>scene.items.get(id));
 for(const item of [a,b,c]){item.lod='model';item.pixels=80;await scene.loadModel(item);}
 assert.equal(a.rotorSpec,null,'static legacy exterior has no rig');
 assert.deepEqual(loads,['/visual-assets/light.glb','/visual-assets/light.glb','/visual-assets/light.glb']);
 await scene.requestDetailedModel(a);scene.promoteDetailedModels();
 assert.equal(a.modelVariant,'full');assert.equal(scene.modelStats().detailedModels,1);
 assert.equal(await scene.requestDetailedModel(b),false,'a second nonpriority full rig must not start');
 assert.equal(b.modelVariant,'distant');
 a.lod='hidden';assert.equal(await scene.requestDetailedModel(b),true,'an offscreen full rig yields its slot');
 scene.promoteDetailedModels();
 assert.equal(b.modelVariant,'full');assert.equal(a.model,null);
 c.selected=true;assert.equal(await scene.requestDetailedModel(c),true,'selection must not be trapped behind the fleet cap');
 scene.promoteDetailedModels();assert.equal(c.modelVariant,'full');
 assert.equal(b.model,null,'selection reclaims the least important previous full rig');
 assert.ok(b.billboard?.show||b.point.show,'and leaves its mark in the same frame');
 assert.equal(scene.modelStats().detailedResidentModels,1,'selection churn must not grow full-rig residency');
 scene.destroy();
});

test('a newly picked cabin beside a busy ground pass yields without hiding its current exterior',async()=>{
 const budgets=[],draws=Array.from({length:24},(_,i)=>({pass:1,shaderProgram:'p'+i}));
 const engine={...C,DrawCommand:class {},Pass:{OPAQUE:1,TRANSLUCENT:2},Axis:{X:0,Y:1},
   Model:{fromGltfAsync:async option=>({url:option.url,ready:true,show:false,destroy(){},
     errorEvent:{addEventListener(){return()=>{};}},update(frame){frame.commandList.push(...draws);}})}};
 const globe={primitives:new Collection(),requestRender(){},aerodtCovered:true,context:{_gl:{getExtension:()=>({})}},updateDerivedCommands(){}};
 const scene=new EntityScene(engine,{scene:globe});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{
  uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb'}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 const item=scene.items.get('a');item.lod='model';item.pixels=80;
 await scene.loadModel(item);
 assert.equal(item.modelVariant,'distant');
 const outside=item.model;
 engine.DrawCommand.prototype.aerodtParallelCompile={warm(_,program,frame,ms){budgets.push(ms);return true;}};
 let busy=true;
 scene.busySelection=()=>busy;
 item.selected=true;
 await scene.requestDetailedModel(item);
 const step=frameNumber=>{
   budgets.length=0;
   const frame={frameNumber,passes:{render:true},commandList:[],afterRender:[]};
   item.upgrade.model.update(frame);
   assert.equal(frame.commandList.length,0);
 };
 step(1);
 assert.equal(budgets.length,8);assert.ok(budgets.every(ms=>ms===2));
 scene.promoteDetailedModels();
 assert.equal(item.model===outside,true);assert.equal(item.modelVariant,'distant');
 busy=false;step(2);assert.equal(budgets.length,24);
 scene.promoteDetailedModels();
 assert.equal(item.modelVariant,'full');assert.equal(item.model.show,true);
});

test('a selected exterior can defer relighting only while a replacement is on its way behind a busy cut',async()=>{
 const programs=[],draw={pass:1,shaderProgram:'body',receiveShadows:true,
  derivedCommands:{shadows:{receiveCommand:{shaderProgram:'sun'}}}};
 const engine={...C,VERSION:'1.143.0',DrawCommand:class {},Pass:{OPAQUE:1,TRANSLUCENT:2},Axis:{X:0,Y:1},
   Model:{fromGltfAsync:async option=>({url:option.url,ready:true,show:false,destroy(){},
     errorEvent:{addEventListener(){return()=>{};}},update(frame){frame.commandList.push(draw);}})}};
 engine.DrawCommand.prototype.aerodtParallelCompile={warm(_,program){programs.push(program);return true;}};
 const globe={primitives:new Collection(),requestRender(){},aerodtCovered:true,context:{_gl:{getExtension:()=>({})}},updateDerivedCommands(){}};
 const scene=new EntityScene(engine,{scene:globe});
 scene.matrix=()=>({});scene.warmAsset=()=>{};scene.busySelection=()=>true;
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{
  uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb'}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 const item=scene.items.get('a');item.lod='model';item.pixels=240;item.selected=true;
 await scene.loadModel(item,true);
 assert.equal(item.modelVariant,'distant');
 const step=frameNumber=>{
   const frame={frameNumber,shadowState:{lightShadowsEnabled:true},passes:{render:true},commandList:[],afterRender:[]};
   item.model.update(frame);
   assert.equal(frame.commandList.length,1);
   for(const restore of frame.afterRender)restore();
 };
 step(1);
 assert.equal(item.modelPartsPending,false);
 await scene.requestDetailedModel(item);
 step(2);assert.deepEqual(programs,['body']);
 scene.discardDetailedUpgrade(item,true);
 step(3);assert.deepEqual(programs,['body','sun']);
 assert.equal(item.modelVariant,'distant');
});

test('an articulated exterior uses only its shaft and nacelle rig until promotion',async()=>{
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>({url:option.url,ready:true,show:false,
   destroy(){},errorEvent:{addEventListener(){return()=>{}}}})}};
 const light={nodes:[{name:'shaft'}],tilt:{nodes:[{name:'nacelle'}]}};
 const full={nodes:[{name:'shaft',blur_node:'blur'}],control_surfaces:{nodes:[{name:'flap'}]}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{
   uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',rotors:full,distant_rotors:light}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'physical_uam'}]});
 const item=scene.items.get('a');item.lod='model';item.pixels=80;
 await scene.loadModel(item);assert.equal(item.rotorSpec,light);assert.equal(item.controlSurfaceSpec,undefined);
 await scene.requestDetailedModel(item);scene.promoteDetailedModels();
 assert.equal(item.rotorSpec,full);assert.equal(item.controlSurfaceSpec,full.control_surfaces);
 scene.destroy();
});

test('in-flight full loads reserve a detailed slot while another airframe falls back to exterior',async()=>{
 const loads=[];let finishFull;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:option=>{
   loads.push(option.url);
   const model=()=>({url:option.url,ready:true,show:false,destroy(){},errorEvent:{addEventListener(){return()=>{}}}});
   return option.url.endsWith('/full.glb')?new Promise(resolve=>{finishFull=()=>resolve(model());}):Promise.resolve(model());
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',
   flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb'}}]});
 scene.replace({sequence:1,state_time:1,entities:['a','b'].map(id=>({...entity,entity_id:id,kind:'uam',source:'scenario'}))});
 scene.setPerformanceOptions({maxModels:2,maxDetailedModels:1,modelLoads:3});
 const a=scene.items.get('a'),b=scene.items.get('b');
 for(const item of [a,b]){item.lod='model';item.pixels=200;item.seatWantedUntil=Infinity;}   // both seats asked for: the cabin itself, by the shortest way
 const first=scene.loadModel(a);await scene.loadModel(b);
 assert.deepEqual(loads,['/visual-assets/full.glb','/visual-assets/light.glb']);
 assert.equal(b.modelVariant,'distant');
 finishFull();await first;assert.equal(a.modelVariant,'full');
 assert.equal(scene.modelStats().detailedResidentModels,1);scene.destroy();
});

test('a picked aircraft without a model gets its exterior at once and the cabin rig after it, unless one is at hand',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>{
   loads.push(option.url.split('/').pop());
   return {url:option.url,ready:true,show:false,destroy(){},errorEvent:{addEventListener(){return()=>{}}}};
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',
   flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',compact_uri:'/visual-assets/fleet.glb'}},
   {asset_id:'single',uri:'/visual-assets/single.glb',flight_visual:{uri:'/visual-assets/only.glb'}}]});
 scene.replace({sequence:1,state_time:1,entities:[...['a','b','c','e'].map(id=>({...entity,entity_id:id,kind:'uam',source:'scenario'})),
   {...entity,entity_id:'d',kind:'uam',source:'scenario',visual_asset_id:'single'}]});
 const [a,b,c,d,e]=['a','b','c','d','e'].map(id=>scene.items.get(id));
 for(const item of [a,b,c,d]){item.lod='model';item.pixels=200;item.selected=true;}
 e.lod='model';a.pixels=e.pixels=40;
 await scene.loadModel(e);assert.deepEqual(loads.splice(0),['fleet.glb'],'one of the many, far away');scene.releaseModel(e);
 await scene.loadModel(a,true);
 assert.deepEqual(loads,['light.glb'],'the glyph gives way to a small file, not to 40 MB, and to one that bears a closer look');
 await scene.upgradeForSize(a);assert.equal(a.model.url,'/visual-assets/light.glb','drawn until the rig can be');
 scene.promoteDetailedModels();assert.equal(a.model.url,'/visual-assets/full.glb');
 await scene.loadModel(b,true);assert.equal(loads.pop(),'full.glb','the rig on the map has its file and materials resident');
 scene.releaseModel(a);scene.releaseModel(b);loads.length=0;
 await scene.prepareFocus(c,performance.now(),true);await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(loads,['full.glb'],'someone taking the seat waits for the cabin itself');
 await scene.loadModel(d,true);assert.equal(loads.pop(),'only.glb','a type without an exterior has one file');
 scene.destroy();
});

test('selected KP2A keeps its existing exterior visible until detailed GPU model is ready',async()=>{
 const models=[],destroyed=[];
 class OwnedCollection extends Collection {remove(item){super.remove(item);item.destroy?.();}}
 const engine={...C,PrimitiveCollection:OwnedCollection,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>{
   const model={url:option.url,ready:option.url==='/visual-assets/light.glb',show:false,
     destroy(){destroyed.push(this.url);},
     readyEvent:{addEventListener(fn){this.fire=fn;return()=>{};}},
     texturesReadyEvent:{addEventListener(fn){this.fire=fn;return()=>{};}},
     errorEvent:{addEventListener(){return()=>{};}}};
   models.push(model);return model;
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){} }});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',size_m:8,rotors:{nodes:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);
 assert.equal(item.model.url,'/visual-assets/light.glb');assert.equal(item.modelVariant,'distant');
 item.selected=true;await scene.requestDetailedModel(item);
 assert.equal(item.model.url,'/visual-assets/light.glb');assert.equal(item.model.show,true,'old model stays visible while new textures prepare');
 models[1].ready=true;models[1].texturesReadyEvent.fire();scene.promoteDetailedModels();
 assert.equal(item.model.url,'/visual-assets/full.glb');assert.equal(item.modelVariant,'full');
 assert.deepEqual(destroyed,['/visual-assets/light.glb']);scene.destroy();
});

test('detailed upgrade failure and teardown never remove the visible exterior',async()=>{
 const destroyed=[];
 class OwnedCollection extends Collection {remove(model){super.remove(model);model.destroy?.();}}
 const models=[];
 const engine={...C,PrimitiveCollection:OwnedCollection,Axis:{X:0,Y:1},Model:{fromGltfAsync:async options=>{
   const model={url:options.url,ready:options.url.endsWith('light.glb'),show:false,
     destroy(){destroyed.push(options.url);},errorEvent:{addEventListener(fn){model.fail=fn;return()=>{};}},
     texturesReadyEvent:{addEventListener(){return()=>{};}}};models.push(model);return model;
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',rotors:{nodes:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);
 await scene.requestDetailedModel(item);models[1].fail();scene.promoteDetailedModels();
 assert.equal(item.model,models[0]);assert.equal(item.model.show,true);assert.equal(item.failed,false);
 assert.deepEqual(destroyed,['/visual-assets/full.glb']);
 item.upgradeRetryAt=0;await scene.requestDetailedModel(item);scene.releaseModel(item);
 assert.deepEqual(destroyed,['/visual-assets/full.glb','/visual-assets/full.glb','/visual-assets/light.glb']);
 assert.equal(item.model,null);scene.destroy();
});

test('following a flight retains parked exteriors until inspection, boarding, or selection',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async option=>{
   loads.push(option.url);
   return {url:option.url,ready:true,show:false,destroy(){},errorEvent:{addEventListener(){return()=>{}}}};
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',
   flight_visual:{uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb'}}]});
 scene.replace({sequence:1,state_time:1,entities:['a','b','c','d'].map(id=>({...entity,entity_id:id,
   kind:'uam',source:'scenario',flight_phase:'parked'}))});
 scene.setPerformanceOptions({maxModels:4,maxDetailedModels:4,modelLoads:4});
 const [a,b,c,d]=['a','b','c','d'].map(id=>scene.items.get(id));
 scene.parkedDetailPixels=320;
 for(const item of [a,b,c,d]){item.lod='model';item.pixels=220;await scene.loadModel(item);}
 assert.deepEqual(loads,Array(4).fill('/visual-assets/light.glb'));
 await scene.upgradeForSize(a);
 assert.equal(loads.length,4,'no second model just because a neighbour is in the picture');
 a.selected=true;
 b.entity={...b.entity,flight_phase:'boarding'};
 c.pixels=321;
 scene.manualDisplay={id:d.entity.entity_id};
 for(const item of [a,b,c,d]) {
   await scene.upgradeForSize(item);scene.promoteDetailedModels();
   assert.equal(item.modelVariant,'full');
 }
 scene.destroy();
});

test('handheld tracking hides small parked interiors only and restores authored visibility on selection',()=>{
 const scene=Object.create(EntityScene.prototype);
 scene.trimParkedCabins=true;scene.pilotOwned=()=>false;
 const cabin={show:true},panel={show:false},exterior={show:true};
 const item={entity:{kind:'uam',source:'scenario',flight_phase:'parked'},pixels:130,modelVariant:'full',
   model:{ready:true,getNode:n=>n==='AeroDT_Cabin'?cabin:n==='Cockpit_KP2A_transplant'?panel:exterior}};
 scene.fitParkedCabin(item,false);
 assert.equal(cabin.show,false);assert.equal(exterior.show,true);
 item.pixels=220;scene.fitParkedCabin(item,false);assert.equal(cabin.show,false);
 scene.fitParkedCabin(item,true);assert.equal(cabin.show,true);assert.equal(panel.show,false);
 item.pixels=120;scene.fitParkedCabin(item,false);
 item.entity.flight_phase='boarding';scene.fitParkedCabin(item,false);assert.equal(cabin.show,true);
 item.entity.flight_phase='parked';scene.trimParkedCabins=false;
 scene.fitParkedCabin(item,false);assert.equal(cabin.show,true);
});

test('camera movement with zero model preparation slots defers nonselected detailed upgrades',async()=>{
 const scene=Object.create(EntityScene.prototype);
 const item={modelVariant:'distant',model:{},loading:false,selected:false,
   entity:{entity_id:'a',kind:'uam',source:'scenario'},assetId:'plane'};
 scene.performance={modelLoads:2,movingModelLoads:0};scene.modelsMoving=true;
 scene.pendingModels=0;scene.residentModels=new Set([item]);scene.disposed=false;
 scene.assets=new Map([['plane',{flight_visual:{uri:'/visual-assets/full.glb'}}]]);
 scene.scales=new Map();let requested=0;scene.visualOf=()=>{requested++;return {uri:'/visual-assets/full.glb'};};
 assert.equal(await scene.requestDetailedModel(item),false);
 assert.equal(requested,0);
});

test('a detailed model awaiting textures still occupies its GPU preparation slot',()=>{
 const scene=Object.create(EntityScene.prototype),item={model:{ready:true},failed:false,
   upgrade:{model:{ready:true},texturesReady:false}};
 scene.pendingModels=0;scene.residentModels=new Set([item]);
 assert.equal(scene.preparingModels(),1);
});

test('normal frames with no detailed upgrade do not rescan resident aircraft',()=>{
 const scene=Object.create(EntityScene.prototype);
 scene.residentModels={[Symbol.iterator](){throw Error('per-frame full fleet scan');}};
 assert.doesNotThrow(()=>scene.promoteDetailedModels(1000));
});

test('scenario aircraft use the single-flight rig at authored scale, not seat spans',async()=>{
 let options;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async value=>{options=value;return {destroy(){},errorEvent:{addEventListener(){}}};}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/original.glb',size_m:1.4,
   flight_visual:{uri:'/visual-assets/flight_model.glb',size_m:8.123,rotors:{nodes:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam',source:'scenario'}]});
 const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);
 assert.equal(options.url,'/visual-assets/flight_model.glb');assert.equal(options.scale,1);
 assert.equal(scene.sizeOf('plane',true),8.123);assert.equal(scene.sizeOf('plane'),1.4);
 scene.setModelSpans({plane:15});scene.setModelSpans({});assert.equal(item.model,null);
 scene.destroy();
});

test('Physical UAM uses the articulated flight model and rotor rig; unrelated live aircraft stays static',async()=>{
 for(const [kind,source,animated] of [['uam','physical_uam',true],['aircraft','opensky',false]]){
  let options;const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async value=>{options=value;return {destroy(){},errorEvent:{addEventListener(){}}};}}};
  const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
  scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/original.glb',size_m:1.4,flight_visual:{uri:'/visual-assets/flight_model.glb',size_m:8,rotors:{nodes:[]}}}]});
  scene.replace({sequence:1,state_time:1,entities:[{...entity,kind,source}]});const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);
  assert.equal(options.url,animated?'/visual-assets/flight_model.glb':'/visual-assets/original.glb');assert.equal(Boolean(item.rotorSpec),animated);scene.destroy();
 }
});

test('Physical rotors keep measured spin through stale navigation but do not invent missing telemetry',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}}),calls=[];
 const item={entity:{entity_id:'physical:a',source:'physical_uam',kind:'uam',quality:'valid',flight_phase:'cruise',rotor_radps:240,tilt_deg:90},rotorSpec:{},model:{ready:true},rotorsChecked:true,
   rotors:{tilt:1,advance(...args){calls.push(args);}},selected:true,spunAt:1000,spinStateTime:1};
 let time=2;scene.samples.renderTime=()=>time++;scene.samples.telemetryAt=()=>({rotor_radps:220,tilt_deg:80});
 scene.spinRotors(item,1016);assert.equal(calls[0][1],220);assert.equal(calls[0][2],80*Math.PI/180);assert.ok(calls[0][0]>0);
 item.entity.quality='stale';scene.samples.renderTime=()=>2;scene.spinRotors(item,1032);
 assert.equal(calls.length,2);assert.equal(calls[1][0],.016);assert.equal(calls[1][1],220);assert.equal(calls[1][2],80*Math.PI/180);
 item.entity.quality='valid';item.entity.rotor_radps=null;item.entity.tilt_deg=null;scene.spinRotors(item,1048);
 assert.equal(calls.at(-1)[1],0);assert.equal(calls.at(-1)[2],1);scene.destroy();
});

for(const quality of ['valid','stale'])test(`a silent ${quality} Physical stream holds navigation while blades keep turning; a received zero RPM stops them`,()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}}),calls=[];
 const sample={...entity,source:'physical_uam',kind:'uam',quality,flight_phase:'cruise',rotor_radps:240,tilt_deg:75};
 const received=performance.now();scene.replace({sequence:1,state_time:10,entities:[sample]});
 const item=scene.items.get('a');Object.assign(item,{rotorSpec:{},model:{ready:true},rotorsChecked:true,selected:true,
   rotors:{tilt:75*Math.PI/180,advance(...args){calls.push(args);}}});
 const position=[];
 for(let frame=0;frame<300;frame++){
   const now=received+1000+frame*16;scene.samples.position('a',now,position);scene.spinRotors(item,now);
   assert.deepEqual(position,sample.position_ecef_m);assert.equal(scene.samples.renderTime('a'),10);
   assert.equal(calls.at(-1)[1],240);assert.equal(calls.at(-1)[2],75*Math.PI/180);
   if(frame)assert.ok(Math.abs(calls.at(-1)[0]-.016)<1e-9);
 }
 assert.equal(item.entity.quality,quality);assert.equal(scene.samples.entries.get('a').count,1);
 scene.replace({sequence:2,state_time:15,entities:[{...sample,flight_phase:'parked',rotor_radps:0}]});
 scene.samples.position('a',received+10000,position);scene.spinRotors(item,received+10000);
 assert.equal(calls.at(-1)[1],0);assert.equal(calls.at(-1)[3],false);
 item.model=null;scene.destroy();
});

test('Physical missing tilt remains unknown inside the real sample buffer on recovery',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}}),calls=[];
 for(const [time,tilt] of [[1,90],[2,null],[3,90]])scene.replace({sequence:time,state_time:time,entities:[{...entity,kind:'uam',source:'physical_uam',tilt_deg:tilt,rotor_radps:tilt===null?null:240}]});
 const item=scene.items.get('a');Object.assign(item,{rotorSpec:{},model:{ready:true,destroy(){}},rotorsChecked:true,rotors:{tilt:Math.PI/2,advance(...args){calls.push(args);}},selected:true});
 for(const time of [2,2.5]){scene.samples.renderTime=()=>time;scene.spinRotors(item,1000+time*16);assert.equal(calls.at(-1)[2],Math.PI/2);assert.equal(calls.at(-1)[1],0);}
 scene.samples.renderTime=()=>3;scene.spinRotors(item,1100);assert.equal(calls.at(-1)[2],Math.PI/2);assert.equal(calls.at(-1)[1],240);item.model=null;scene.destroy();
});

test('hover outlines only its visible point and clearing hover preserves selected emphasis',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'b'}]});
 const a=scene.items.get('a'),b=scene.items.get('b');a.lod=b.lod='point';
 assert.equal(typeof scene.setHovered,'function');
 scene.setHovered('a');assert.ok(a.point.outlineWidth>0);assert.equal(b.point.outlineWidth,0);
 a.selected=true;scene.setHovered('b');assert.equal(a.point.pixelSize,6);assert.ok(a.point.outlineWidth>0);assert.ok(b.point.outlineWidth>0);
 scene.setHovered(null);assert.equal(b.point.pixelSize,3);assert.equal(b.point.outlineWidth,0);
 scene.setLayerVisible('aircraft',false);scene.setHovered('a');assert.equal(a.point.show,false);
});
test('snapshot replacement keeps primitives, frame positions do not recreate entities, removal clears them',()=>{
 const primitives=new Collection();const scene=new EntityScene(C,{scene:{primitives}},()=>{});
 scene.replace({sequence:1,state_time:10,entities:[entity]});
 const first=scene.items.get('a');const point=first.point;
 assert.equal(scene.layers.aircraft.labels.values.length,0,'far entities do not allocate labels before LOD requests them');
 scene.replace({sequence:2,state_time:11,entities:[{...entity,position_ecef_m:[2,3,4]}]});
 for(let i=0;i<120;i++)scene.updatePositions(performance.now()+i*16);
 assert.equal(scene.items.get('a'),first);assert.equal(first.point,point);assert.equal(scene.layers.aircraft.points.values.length,1);
 scene.replace({sequence:3,state_time:12,entities:[]});assert.equal(scene.items.size,0);assert.equal(scene.layers.aircraft.points.values.length,0);assert.equal(scene.layers.aircraft.labels.values.length,0);
});

test('stable category colors and equal point sizes survive stale updates',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'s',kind:'satellite'}]});
 const aircraft=scene.items.get('a'),satellite=scene.items.get('s');
 assert.equal(aircraft.point.pixelSize,3);assert.equal(satellite.point.pixelSize,3);
 const before=aircraft.point.color;
 scene.replace({sequence:2,state_time:2,entities:[{...entity,quality:'stale'},{...entity,entity_id:'s',kind:'satellite'}]});
 assert.equal(aircraft.point.color,before);assert.notEqual(aircraft.point.color,satellite.point.color);
 assert.equal(aircraft.point.outlineWidth,0);
});

test('category visibility is independent and does not erase received states',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'s',kind:'satellite'}]});
 scene.setLayerVisible('aircraft',false);
 assert.equal(scene.layers.aircraft.points.show,false);
 assert.equal(scene.layers.satellite.points.show,true);
 assert.equal(scene.items.size,2);assert.equal(scene.samples.entries.size,2);
 scene.setLayerVisible('aircraft',true);assert.equal(scene.layers.aircraft.points.show,true);
 assert.throws(()=>scene.setLayerVisible('unknown',false));
});

test('model replaces its point; failures restore point; selection alone enlarges it',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity]});const item=scene.items.get('a');
 item.lod='model';item.model={show:false};scene.applyVisibility(item,true);
 assert.equal(item.model.show,true);assert.equal(item.point.show,false);assert.equal(item.point.pixelSize,6);
 item.failed=true;scene.applyVisibility(item,false);
 assert.equal(item.model.show,false);assert.equal(item.point.show,true);assert.equal(item.point.pixelSize,3);
});
test('warm nonselected models reattach two per frame while glyphs cover the delay',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:Array.from({length:5},(_,i)=>({...entity,entity_id:String(i)}))});
 scene.billboardFor=item=>item.billboard;
 const items=[...scene.items.values()];
 for(const item of items){
   item.lod='model';item.model={ready:true,show:false};item.modelAttached=false;item.billboard={show:false};
   scene.applyVisibility(item,false);
   assert.equal(item.modelAttached,false);
   assert.equal(item.billboard.show,true);
   assert.equal(item.point.show,false);
 }
 scene.drainModelPromotions();
 assert.equal(items.filter(item=>item.modelAttached).length,2);
 // A mark whose model has come in thins out over it (2026-12-17); the three still waiting are whole.
 assert.equal(items.filter(item=>item.billboard.show&&item.glyphFade===undefined).length,3);
 assert.equal(items.filter(item=>item.billboard.show&&item.glyphFade!==undefined).length,2);
 scene.drainModelPromotions();
 assert.equal(items.filter(item=>item.modelAttached).length,4);
 scene.drainModelPromotions();
 assert.equal(items.filter(item=>item.modelAttached).length,5);
 // Once the dissolve has run its time no mark is left.
 for(const item of items)item.glyphFade-=1000;
 scene.updateLabelFades(performance.now());
 assert.equal(items.filter(item=>item.billboard.show).length,0);
 assert.equal(items.filter(item=>item.glyphFade!==undefined).length,0);
});

test('selected warm model attaches immediately and stale queued objects never reattach',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'b'}]});
 scene.billboardFor=item=>item.billboard;
 const a=scene.items.get('a'),b=scene.items.get('b');
 for(const item of [a,b]){item.lod='model';item.model={ready:true,show:false};item.modelAttached=false;item.billboard={show:false};}
 scene.applyVisibility(a,false);
 scene.applyVisibility(b,true);
 assert.equal(b.modelAttached,true);
 assert.equal(b.billboard.show,false);
 a.lod='hidden';scene.drainModelPromotions();
 assert.equal(a.modelAttached,false);
 assert.equal(scene.layers.aircraft.models.values.includes(a.model),false);
});

test('the manually piloted aircraft retains immediate 3D priority without map selection',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='model';item.model={ready:true,show:false};item.modelAttached=false;
 scene.manualDisplay={id:'a'};
 scene.applyVisibility(item,false);
 assert.equal(item.modelAttached,true);
 assert.equal(scene.layers.aircraft.models.values.includes(item.model),true);
});

test('unfinished textures keep their model attached for GPU preparation even while offscreen',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');
 item.lod='hidden';item.model={ready:true,show:false};item.modelAttached=false;item.modelTexturesReady=false;
 scene.applyVisibility(item,false);
 assert.equal(item.modelAttached,true);
 assert.equal(scene.layers.aircraft.models.values.includes(item.model),true);
});

test('releasing a queued warm model removes its deferred promotion immediately',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');
 item.lod='model';item.model={ready:true,show:false,destroy(){}};item.modelAttached=false;
 scene.applyVisibility(item,false);
 assert.equal(scene.modelPromotionQueue.size,1);
 scene.releaseModel(item);
 assert.equal(scene.modelPromotionQueue.size,0);
});

test('camera turn discards a queued model that is no longer in the current view',()=>{
 const {scene,camera}=lodHarness([{...entity,position_ecef_m:[0,0,500]}],500);
 const item=scene.items.get('a');
 item.lod='model';item.model={ready:true,show:false};item.modelAttached=false;item.billboard={show:false};
 scene.billboardFor=()=>item.billboard;
 scene.applyVisibility(item,false);
 assert.equal(scene.modelPromotionQueue.size,1);
 camera.directionWC={x:0,y:0,z:-1};
 scene.drainModelPromotions();
 assert.equal(item.modelAttached,false);
 assert.equal(scene.modelPromotionQueue.size,0);
});

test('overlapping queued model glyphs share a screen cell instead of stacking',()=>{
 const aircraft=[0,1].map(i=>({...entity,entity_id:String(i),kind:'uam',source:'scenario',position_ecef_m:[i*10,0,500]}));
 const {scene}=lodHarness(aircraft,500);scene.sizeOf=()=>40;
 scene.billboardFor=item=>item.billboard;
 for(const item of scene.items.values()){
   item.model={ready:true,show:false};item.modelAttached=false;item.billboard={show:false};
 }
 scene.updateLod(null);
 assert.equal(scene.frameItems.length,1);
 assert.equal([...scene.items.values()].filter(item=>item.billboard.show).length,1);
});
test('failed photographic imagery uses declared fallback, both failures reject',async()=>{
 const failure=()=>Promise.reject(new Error('offline'));
 const result=await loadImageryProvider(failure,()=>Promise.resolve('natural-earth'));
 assert.deepEqual(result,{provider:'natural-earth',fallback:true});
 await assert.rejects(loadImageryProvider(failure,failure),/offline/);
});
test('GLB loader explicitly honors AeroDT forward X, up Y metre convention',async()=>{
 const C={Axis:{X:0,Y:1},Model:{fromGltfAsync:options=>options}};
 const options=await loadVisualModel(C,{uri:'/visual-assets/plane.glb'},'a',{});
 assert.deepEqual(options.environmentMapOptions,{enabled:false},'no dynamic environment map per aircraft: its convolution program and per-model cube renders are not worth a reflection this size');
 assert.equal(options.forwardAxis,C.Axis.X);assert.equal(options.upAxis,C.Axis.Y);assert.equal(options.scale,1);
});
test('late model completion cannot attach to a removed and recreated entity',async()=>{
 let resolveModel;let destroyed=false;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>{resolveModel=resolve;})}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}},()=>{});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:[entity]});const old=scene.items.get('a');const pending=scene.loadModel(old);
 scene.replace({sequence:2,state_time:2,entities:[]});scene.replace({sequence:3,state_time:3,entities:[entity]});
 resolveModel({destroy(){destroyed=true;},errorEvent:{addEventListener(){}}});await pending;
 assert.equal(destroyed,true);assert.equal(scene.items.get('a').model,null);
});

test('late GLB completion after viewer destruction releases the resource without touching the dead scene',async()=>{
 let finish,disposed=false,destroyed=0;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>finish=resolve)}};
 const visualScene={primitives:new Collection()},viewer={get scene(){assert.equal(disposed,false,'destroyed viewer must not be accessed');return visualScene;}};
 const scene=new EntityScene(engine,viewer);scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const pending=scene.loadModel(scene.items.get('a'));scene.destroy();disposed=true;
 finish({destroy(){destroyed++;}});await pending;assert.equal(destroyed,1);assert.equal(scene.pendingModels,0);
});

test('disabling selected 3D releases the model and stale ready/error callbacks cannot restore it',async()=>{
 let onReady,onError,unsubscribed=0,destroyed=0,warnings=0;
 class OwnedCollection extends Collection {destroyPrimitives=true;remove(item){super.remove(item);if(this.destroyPrimitives)item.destroy();}}
 const model={ready:false,destroy(){destroyed++;},
   readyEvent:{addEventListener(fn){onReady=fn;return ()=>unsubscribed++;}},
   errorEvent:{addEventListener(fn){onError=fn;return ()=>unsubscribed++;}}};
 const engine={...C,PrimitiveCollection:OwnedCollection,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>model}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}},()=>warnings++);scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.selected=true;item.lod='model';await scene.loadModel(item,true);
 scene.setDisplayOptions('aircraft',{models:false});assert.equal(item.model,null);assert.equal(destroyed,1);assert.equal(unsubscribed,2);
 onReady();onError();assert.equal(item.model,null);assert.equal(warnings,0);assert.equal(item.point.show,true);
 scene.destroy();assert.equal(destroyed,1);
});

test('hidden entities never enter per-frame point updates',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity]});const item=scene.items.get('a');
 let writes=0;Object.defineProperty(item.point,'position',{set(){writes++;}});
 item.lod='hidden';scene.frameItems=[];scene.updatePositions(5000);assert.equal(writes,0);
});
test('concurrent model loads are bounded even when many nearby objects request them',async()=>{
 const resolves=[];let calls=0;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>{calls++;return new Promise(resolve=>resolves.push(resolve));}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}},()=>{});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:Array.from({length:30},(_,i)=>({...entity,entity_id:String(i)}))});
 for(const item of scene.items.values()){item.lod='model';scene.loadModel(item);}
 assert.ok(calls<=2,'no unbounded burst of model creation');
 scene.destroy();for(const resolve of resolves)resolve({destroy(){},errorEvent:{addEventListener(){}}});
 await new Promise(r=>setImmediate(r));assert.equal(scene.pendingModels,0);
});
test('focus reserves one model slot beyond background loads and respects model visibility',async()=>{
 const resolves=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>resolves.push(resolve))}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:Array.from({length:5},(_,i)=>({...entity,entity_id:String(i)}))});
 const items=[...scene.items.values()];scene.loadModel(items[0]);scene.loadModel(items[1]);
 assert.equal(scene.prepareFocus(items[2],10),true);assert.equal(resolves.length,3);
 assert.equal(scene.prepareFocus(items[3],20),false);assert.equal(resolves.length,3,'never exceeds the reserved third slot');
 scene.layers.aircraft.showModels=false;assert.equal(scene.prepareFocus(items[4],30),false);
 scene.destroy();for(const resolve of resolves)resolve({destroy(){},errorEvent:{addEventListener(){}}});
 await new Promise(r=>setImmediate(r));assert.equal(scene.pendingModels,0);
});
test('a selected model prepared before the close-up LOD is retained, not downloaded twice',async()=>{
 let resolve;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(r=>resolve=r)}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.selected=true;item.lod='point';scene.prepareFocus(item,0);
 const model={destroy(){this.destroyed=true;},errorEvent:{addEventListener(){}}};resolve(model);
 await new Promise(r=>setImmediate(r));assert.equal(item.model,model);assert.equal(model.destroyed,undefined);
 assert.equal(model.show,false,'prepared offscreen without forcing the wrong LOD');scene.destroy();
});

test('model load timeout releases the slot and destroys a late resource',{timeout:100},async()=>{
 let finish,destroyed=false;
 const engine={Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>finish=resolve)}};
 await assert.rejects(loadVisualModel(engine,{uri:'/visual-assets/plane.glb'},'a',{},5),/timeout/);
 finish({destroy(){destroyed=true;}});await new Promise(r=>setImmediate(r));assert.equal(destroyed,true);
});

function lodHarness(entities,height=500000){
 const engine={...C,Ellipsoid:{WGS84:{}},EllipsoidalOccluder:class {isPointVisible(){return true;}}};
 const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:1},rightWC:{x:1,y:0,z:0},upWC:{x:0,y:1,z:0},positionCartographic:{height},frustum:{fovy:Math.PI/2}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()},camera,canvas:{clientWidth:1000,clientHeight:1000}});
 scene.replace({sequence:1,state_time:1,entities});scene.loadModel=()=>{};
 // How names are laid out is looked at from any height here; who is named in the map seen whole has tests of its own.
 scene.overviewFor=()=>0;
 return {scene,camera};
}
test('zoomed view culls rear and offscreen objects, then re-enters with fresh positions',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]},{...entity,entity_id:'b',position_ecef_m:[0,0,-1000]}]);
 scene.updateLod(null);assert.deepEqual(scene.frameItems.map(x=>x.entity.entity_id),['a']);
 scene.replace({sequence:2,state_time:2,entities:[{...entity,entity_id:'b',position_ecef_m:[100,0,1000],discontinuity:true}]});
 scene.updateLod(null);assert.deepEqual(scene.frameItems.map(x=>x.entity.entity_id),['b']);
});
test('dense point budgets preserve independent categories and selected priority',()=>{
 const entities=Array.from({length:200},(_,i)=>({...entity,entity_id:String(i),kind:i%2?'aircraft':'satellite',position_ecef_m:[0,0,100000]}));
 const {scene}=lodHarness(entities);scene.updateLod('199');
 assert.ok(scene.frameItems.length<=3);assert.ok(scene.frameItems.some(x=>x.entity.entity_id==='199'));
 assert.ok(scene.frameItems.some(x=>x.entity.kind==='satellite'));assert.equal(scene.items.size,200);
 scene.setLayerVisible('aircraft',false);scene.updateLod(null);
 assert.ok(scene.frameItems.every(x=>x.entity.kind==='satellite'));assert.equal(scene.samples.entries.size,200);
});


test('incremental LOD scans are bounded per frame and do not resurrect removed entities',()=>{
 const entities=Array.from({length:12000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[0,0,100000]}));
 const {scene}=lodHarness(entities);let scanned=0;const refresh=scene.refreshPosition.bind(scene);scene.refreshPosition=(...args)=>{scanned++;refresh(...args);};
 scene.updateLod(null,performance.now(),{incremental:true});assert.ok(scanned<=4000);assert.ok(scene.lodScan);
 scene.replace({sequence:2,state_time:2,entities:[]});
 for(let i=0;i<5 && scene.lodScan;i++)scene.updateLod(null,performance.now(),{incremental:true});
 assert.equal(scene.lodScan,null);assert.equal(scene.frameItems.length,0);assert.equal(scene.items.size,0);
});

test('an incomplete LOD scan does not advertise a model before its display is committed',()=>{
 const entities=Array.from({length:5000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[i*50,0,500]}));
 const {scene}=lodHarness(entities,500);
 const item=scene.items.get('0');
 assert.equal(item.lod,'hidden');
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.ok(scene.lodScan,'the first scan chunk has not committed');
 assert.equal(item.lod,'hidden','unfinished candidate work must not change the displayed LOD');
 assert.equal(item.point.show,false);
 while(scene.lodScan)scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.notEqual(item.lod,'hidden');
 assert.ok(item.point.show||item.billboard?.show||item.model?.show);
});

test('an incomplete LOD scan retains the old glyph until the new model choice commits',()=>{
 const entities=Array.from({length:5000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[i*50,0,500]}));
 const {scene}=lodHarness(entities,500);
 const item=scene.items.get('0');
 scene.billboardFor=value=>value.billboard??={show:false};
 item.lod='billboard';scene.applyVisibility(item);
 assert.equal(item.billboard.show,true);
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.ok(scene.lodScan);
 assert.equal(item.lod,'billboard');
 assert.equal(item.billboard.show,true);
 while(scene.lodScan)scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.equal(item.lod,'model');
 assert.ok(item.billboard.show||item.point.show||item.model?.show);
});

test('selected subpixel model keeps a readable selection point without inflating geometry',()=>{
 const {scene}=lodHarness([entity]);const item=scene.items.get('a');item.model={};item.lod='model';item.pixels=.5;
 scene.applyVisibility(item,true);assert.equal(item.model.show,true);assert.equal(item.point.show,true);assert.equal(item.point.pixelSize,6);
 item.pixels=20;scene.applyVisibility(item,true);assert.equal(item.point.show,false);
});

test('near, selected and model items refresh every frame while far points keep the slower cadence',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'far'},{...entity,entity_id:'sel'}]});
 const near=scene.items.get('a'),far=scene.items.get('far'),sel=scene.items.get('sel');
 for(const item of [near,far,sel]){item.lod='point';item.point.show=true;}
 near.pixels=2;far.pixels=0;sel.pixels=0;sel.selected=true;scene.frameItems=[near,far,sel];
 const writes={a:0,far:0,sel:0};
 for(const item of [near,far,sel])Object.defineProperty(item.point,'position',{set(){writes[item.entity.entity_id]++;}});
 scene.updatePositions(1000);for(let i=1;i<=10;i++)scene.updatePositions(1000+i*16);
 assert.equal(writes.a,11);assert.equal(writes.sel,11);assert.ok(writes.far>=2 && writes.far<=4);
});
test('accelerated background rigs are staggered while every pose and focused rig follows the frame',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}});
 const ids=['bg0','bg1','focus','close','physical','cockpit','manual'];
 scene.replace({sequence:1,state_time:1,entities:ids.map(id=>({...entity,entity_id:id,kind:'uam',source:id==='physical'?'physical_uam':'scenario'}))});
 const items=ids.map(id=>scene.items.get(id));scene.frameItems=items;
 const poses={},rigs={};
 scene.promoteDetailedModels=scene.drainModelPromotions=scene.settleWarmAssets=()=>{};
 scene.lastCableUpdate=1000;
 for(const item of items){item.model={ready:true};item.modelWasReady=true;item.lod='model';item.pixels=10;}
 items[2].selected=true;items[3].pixels=100;scene.manualSample=item=>item===items[6]?{}:null;
 scene.refreshPosition=(item,now)=>(poses[item.entity.entity_id]??=[]).push(now);
 scene.matrix=()=>({});scene.updateGear=scene.updateControlSurfaces=()=>{};
 scene.spinRotors=(item,now)=>(rigs[item.entity.entity_id]??=[]).push(now);
 for(let ms=1000;ms<=1192;ms+=16)scene.updatePositions(ms,100,items[5].model);
 for(const id of ids)assert.equal(poses[id].length,13,id);
 for(const id of ids.slice(2))assert.equal(rigs[id].length,13,id);
 for(const id of ids.slice(0,2))assert.ok(rigs[id].length<=4);
 assert.notDeepEqual(rigs.bg0,rigs.bg1);
 scene.updatePositions(1200,0);assert.equal(rigs.bg0.at(-1),1200);
});
test('model orientation uses the interpolated ground track, not the newest sample alone',()=>{
 const engine={...C,HeadingPitchRoll:class {},Ellipsoid:{WGS84:{}},Transforms:{headingPitchRollToFixedFrame:(_p,hpr)=>({heading:hpr.heading})}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}},()=>{});
 const track=(t,heading)=>({...entity,position_ecef_m:[100*t,0,0],heading_deg:heading,orientation_source:'ground_track'});
 scene.replace({sequence:1,state_time:0,entities:[track(0,350)]});scene.replace({sequence:2,state_time:2.5,entities:[track(2.5,10)]});
 const item=scene.items.get('a');
 assert.ok(Math.abs(scene.matrix(item,1.25).heading-(-Math.PI/2))<1e-9,'midway heading is north (0 deg) in display convention');
 assert.ok(Math.abs(scene.matrix(item,2.5).heading-((10-90)*Math.PI/180))<1e-9);
});

// Points render at 3 px. Zoomed in, a name is the only way to tell one from
// another, so nearby points get a small label; distant views keep the map clean.
const spread=()=>Array.from({length:7},(_,i)=>({...entity,entity_id:String(i),name:`F${i}`,position_ecef_m:[i*8000-24000,0,36000]}));

test('UAM status survives name-only toggle and updates the same label on new snapshots',()=>{
 const e={...entity,entity_id:'scenario:UAM45',source:'scenario',kind:'uam',flight_phase:'hold',position_ecef_m:[0,0,36000]};
 const {scene}=lodHarness([e],20000);scene.updateLod(e.entity_id);
 const item=scene.items.get(e.entity_id),label=item.label;
 assert.equal(label.text,'UAM45\n공중 대기');
 scene.setDisplayOptions('uam',{labels:false,status:true});scene.updateLod(e.entity_id);
 assert.equal(item.label,label);assert.equal(label.text,'공중 대기');assert.equal(scene.layers.uam.labels.show,true);
 scene.replace({sequence:2,state_time:11,entities:[{...e,flight_phase:'cruise'}]});scene.updateLod(e.entity_id);
 assert.equal(item.label,label);assert.equal(label.text,'순항');
 scene.setDisplayOptions('uam',{labels:true,status:false});scene.updateLod(e.entity_id);
 assert.equal(label.text,'UAM45');
 scene.setDisplayOptions('uam',{labels:false,status:false});scene.updateLod(e.entity_id);assert.equal(item.label,null);
 scene.setLayerVisible('uam',false);scene.setLayerVisible('uam',true);scene.updateLod(e.entity_id);assert.equal(item.label,null);
 scene.setDisplayOptions('uam',{labels:false,status:true});scene.updateLod(e.entity_id);assert.equal(item.label.text,'순항');
});

// Twelve aircraft on one deck, seen from close enough that each is a model. The scan orders
// models by their size on screen, which here is their distance from the camera, so stepping the
// camera across the deck reverses that order. The names must not notice.
test('names on a crowded deck keep their places while the camera moves across it',()=>{
 const objects=Array.from({length:12},(_,i)=>({...entity,kind:'uam',source:'scenario',entity_id:`scenario:U${String(i).padStart(2,'0')}`,
  flight_phase:'parked',position_ecef_m:[(i%4-1.5)*12,(Math.floor(i/4)-1)*10,150]}));
 const {scene,camera}=lodHarness(objects,300);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:13}]});
 camera.positionWC.x=-12;scene.updateLod(null,0);
 assert.ok([...scene.items.values()].every(item=>item.lod==='model'&&item.pixels>32),'close enough that every aircraft is drawn as a model');
 const first=new Map([...scene.items.values()].filter(item=>item.label).map(item=>[item.entity.entity_id,{label:item.label,slot:item.labelSlot}]));
 assert.ok(first.size>=4&&first.size<12,`the deck is crowded: ${first.size} of 12 names fit`);
 for(const [x,now] of [[12,1000],[-12,2000],[6,3000],[-6,4000],[0,5000]]){
  camera.positionWC.x=x;scene.updateLod(null,now);
  for(const [id,was] of first){
   const item=scene.items.get(id);
   assert.equal(item.label,was.label,`${id} keeps its nameplate with the camera at ${x}`);
   assert.equal(item.labelSlot,was.slot,`${id} keeps its place with the camera at ${x}`);
  }
 }
});

// Eight aircraft parked 40 m apart, seen from far enough that they are marks a few pixels apart, off the
// middle of the screen so that zooming slides them across it. A fixed grid of cells hid a different one
// on every scan as they crossed cell edges, and each took its nameplate with it (2026-12-09: 1,578
// nameplates made or removed in 20 s of zooming over Seoul). Zooming in, a name may only ever appear;
// zooming back out, it may only ever go.
test('zooming over a parked fleet never takes a nameplate away and gives it back',()=>{
 const objects=Array.from({length:8},(_,i)=>({...entity,kind:'uam',source:'scenario',entity_id:`scenario:P${i}`,
  flight_phase:'parked',position_ecef_m:[7000+(i%4)*40,3000+Math.floor(i/4)*40,60000]}));
 const {scene,camera}=lodHarness(objects,30000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:13}]});
 const made=new Map(),gone=new Map(),held=new Map();
 const watch=phase=>{
  for(const item of scene.items.values()){
   const id=item.entity.entity_id,was=held.get(id)??null;
   if(item.label!==was){
    if(was)gone.set(id,(gone.get(id)??0)+1);
    if(item.label)made.set(id,(made.get(id)??0)+1);
    held.set(id,item.label);
   }
   assert.ok((made.get(id)??0)<=1,`${id} is named once, not again and again (${phase})`);
  }
 };
 const steps=300,distance=k=>60000*Math.pow(9000/60000,k/steps);
 let now=0;
 for(let k=0;k<=steps;k++){camera.positionWC.z=60000-distance(k);scene.updateLod(null,now+=100);watch('zooming in');}
 assert.equal([...gone.values()].reduce((a,b)=>a+b,0),0,'zooming in only ever adds names');
 assert.ok(made.size>=2&&made.size<8,`some of the fleet is named, not all of it: ${made.size} of 8`);
 for(let k=steps;k>=0;k--){camera.positionWC.z=60000-distance(k);scene.updateLod(null,now+=100);watch('zooming out');}
 assert.ok([...gone.values()].every(count=>count<=1),'zooming out takes a name away once');
 assert.ok([...scene.items.values()].filter(item=>item.label).length>=1,'the fleet keeps a name from far away');
});

test('two-line UAM labels reserve their full height when neighboring aircraft stack on screen',()=>{
 const objects=[0,1].map(i=>({...entity,kind:'uam',source:'scenario',entity_id:`scenario:U${i}`,
  flight_phase:'cruise',position_ecef_m:[0,i*1450,36000]}));
 const {scene}=lodHarness(objects,20000);scene.updateLod(null);
 assert.equal(scene.stats.labels,2,'two-line labels move into separate slots');
 const [a,b]=scene.labelBounds;
 assert.ok(a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top,'full two-line bounds remain separate');
 scene.setDisplayOptions('uam',{status:false});scene.updateLod(null);
 assert.equal(scene.stats.labels,2,'single-line names can both fit in the same gap');
});
test('a zoomed-in view names nearby points in the small font',()=>{
 const {scene}=lodHarness(spread(),20000);
 scene.updateLod(null);
 const labels=scene.layers.aircraft.labels.values;
 assert.equal(labels.length,7,'every nearby point on screen is named');
 assert.ok(labels.every(label=>label.font==='10px sans-serif'));
 assert.deepEqual(labels.map(label=>label.text).sort(),['F0','F1','F2','F3','F4','F5','F6']);
 assert.equal(scene.stats.nearLabels,7);
});
test('motion retains existing names, defers new neighbors and always names the selection',()=>{
 const {scene}=lodHarness(spread(),20000);
 scene.updateLod('3',0,{moving:true});assert.equal(scene.stats.labels,1);assert.equal(scene.frameItems.length,7);
 scene.updateLod('3',250);assert.equal(scene.stats.labels,7);
 const labels=[...scene.layers.aircraft.labels.values];
 scene.updateLod('3',300,{moving:true});assert.deepEqual(scene.layers.aircraft.labels.values,labels);
});
test('motion keeps cold models eligible while prioritizing the selection and preserving warm models',()=>{
 const items=Array.from({length:3},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[i*100,0,1000]}));
 const {scene}=lodHarness(items,1000);scene.setAssets({assets:[{asset_id:'plane',size_m:100}]});
 scene.items.get('0').model={show:false};const loads=[];scene.loadModel=item=>loads.push(item.entity.entity_id);
 scene.updateLod('1',0,{moving:true});assert.equal(scene.items.get('0').lod,'model');
 assert.equal(scene.items.get('1').lod,'model');assert.equal(scene.items.get('2').lod,'model');assert.deepEqual(loads,['1','2']);
});

test('the configured model budget preserves full-detail selection and steps neighbors down to glyphs',()=>{
 const items=Array.from({length:80},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[i*4-160,0,1000]}));
 const {scene}=lodHarness(items,1000);scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 scene.setPerformanceOptions({maxModels:8,maxResidentModels:12});scene.updateLod('79',0);
 assert.equal(scene.stats.models,8);assert.equal(scene.items.get('79').lod,'model');
 assert.ok([...scene.items.values()].some(item=>item.lod==='billboard'));
 assert.equal(scene.samples.entries.size,80,'the display budget does not remove simulated aircraft');
 scene.setPerformanceOptions({maxModels:32});scene.updateLod('79',250);assert.equal(scene.stats.models,32);
 assert.ok(scene.performance.maxResidentModels>scene.performance.maxModels);
});

test('a nearby glyph starts preparing its model before the model LOD threshold',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:8}]});
 const loads=[];scene.loadModel=item=>loads.push(item.entity.entity_id);scene.updateLod(null,0);
 assert.equal(scene.items.get('a').lod,'billboard');assert.deepEqual(loads,['a']);
 scene.setDisplayOptions('aircraft',{models:false});loads.length=0;scene.updateLod(null,250);
 assert.deepEqual(loads,[],'explicitly disabling 3D disables prefetch too');
});

test('UAM model LOD waits for 32 px while the manually piloted aircraft keeps 3D priority',()=>{
 const {scene}=lodHarness([{...entity,kind:'uam',source:'scenario',position_ecef_m:[0,0,1000]}],1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:50,
   flight_visual:{uri:'/visual-assets/flight.glb',size_m:50}}]});
 scene.updateLod(null,0);
 assert.equal(scene.items.get('a').lod,'billboard','a 25 px unselected UAM does not spend a full 3D draw');
 const loads=[];scene.loadModel=(item,priority)=>loads.push({id:item.entity.entity_id,priority});
 scene.manualDisplay={id:'a'};scene.pilotColour=color;scene.performance.maxModels=0;
 scene.updateLod(null,250);
 assert.equal(scene.items.get('a').lod,'model','manual flight retains 3D even below the fleet threshold');
 assert.deepEqual(loads,[{id:'a',priority:true}],'manual model loading must bypass the moving camera budget');
});

test('larger UAM heading glyphs do not overlap at their actual displayed size',()=>{
 const aircraft=[0,42,80].map((x,i)=>({...entity,entity_id:String(i),kind:'uam',source:'scenario',position_ecef_m:[x,0,1000]}));
 const {scene}=lodHarness(aircraft,1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:50,
   flight_visual:{uri:'/visual-assets/flight.glb',size_m:50}}]});
 scene.updateLod(null,0);
 assert.deepEqual(scene.frameItems.map(item=>item.entity.entity_id),['0','2'],
   'two 25px glyphs only 21px apart must not stack, but the next at 40px remains visible');
});

test('a tiny UAM glyph does not preload a hidden model, but a 25 px glyph does',()=>{
 const {scene}=lodHarness([{...entity,kind:'uam',source:'scenario',position_ecef_m:[0,0,1000]}],1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:8,
   flight_visual:{uri:'/visual-assets/flight.glb',size_m:8}}]});
 const loads=[];scene.loadModel=item=>loads.push(item.entity.entity_id);
 scene.updateLod(null,0);assert.equal(scene.items.get('a').lod,'billboard');assert.deepEqual(loads,[]);
 scene.setModelSpans({plane:50});scene.updateLod(null,250);
 assert.equal(scene.items.get('a').lod,'billboard');assert.deepEqual(loads,['a']);
});

test('an approaching UAM glyph grows toward the model size without enlarging distant marks',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,kind:'uam'}]});
 const item=scene.items.get('a');item.billboard={show:false};item.lod='billboard';
 item.pixels=4;scene.applyVisibility(item);assert.equal(item.billboard.width,18);
 item.pixels=25;scene.applyVisibility(item);assert.equal(item.billboard.width,25);
 item.pixels=40;scene.applyVisibility(item);assert.equal(item.billboard.width,28);
});

test('transient model failure retries after cooldown without repeated retries every frame',async()=>{
 let calls=0;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>{calls++;throw new Error('network timeout');}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='model';
 await scene.loadModel(item,true);assert.equal(item.failed,true);
 for(let i=0;i<100;i++)await scene.loadModel(item,true);
 assert.equal(calls,1);
 item.modelRetryAt=0;await scene.loadModel(item,true);assert.equal(calls,2);
 item.modelRetryAt=0;await scene.loadModel(item,true);assert.equal(calls,3);
 item.modelRetryAt=0;await scene.loadModel(item,true);assert.equal(calls,3,'broken assets remain bounded');
 scene.destroy();
});

test('close glyph prefetch is ordered by screen size rather than snapshot insertion order',()=>{
 const {scene}=lodHarness([{...entity,entity_id:'far',position_ecef_m:[0,0,1300]},
   {...entity,entity_id:'near',position_ecef_m:[120,0,850]}],1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:8}]});
 const loads=[];scene.loadModel=item=>loads.push(item.entity.entity_id);scene.updateLod(null,0);
 assert.equal(scene.items.get('near').lod,'billboard');assert.deepEqual(loads,['near','far']);
});

test('GPU preparation retains the glyph, consumes the load budget, and switches immediately on readiness',async()=>{
 const resolvers=[],models=[];let renders=0;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>resolvers.push(resolve))}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){renders++;}}});scene.matrix=()=>({});scene.icon=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:Array.from({length:5},(_,i)=>({...entity,entity_id:String(i)}))});
 const items=[...scene.items.values()];for(const item of items)item.lod='model';
 const load=scene.loadModel(items[0]);let onReady;
 const model={ready:false,destroy(){},readyEvent:{addEventListener(fn){onReady=fn;return ()=>{onReady=null;};}},errorEvent:{addEventListener(){}}};
 resolvers.shift()(model);await load;models.push(model);
 assert.equal(items[0].billboard.show,true,'CPU parse must not erase the visible fallback');
 assert.equal(model.show,true,'GPU preparation can progress');assert.equal(scene.pendingModels,0);assert.equal(scene.preparingModels(),1);
 scene.modelsMoving=true;await scene.loadModel(items[1]);assert.equal(resolvers.length,0,'one unready model fills the moving budget');
 model.ready=true;const prior=renders;onReady();assert.ok(renders>prior);
 // The switch is made at once; the mark is not cut away but thins out over the model for a third of a second.
 assert.ok(items[0].glyphFade!==undefined&&items[0].billboard.show,'the mark dissolves over the model that has come in');
 items[0].glyphFade-=1000;scene.updateLabelFades(performance.now());assert.equal(items[0].billboard.show,false);
 assert.equal(scene.preparingModels(),0);scene.destroy();assert.equal(onReady,null,'readiness listener removed with model');
});

test('moving loads stay bounded and a camera turn retains the late model for the next approach',async()=>{
 const resolves=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>resolves.push(resolve))}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:Array.from({length:20},(_,i)=>({...entity,entity_id:String(i)}))});
 scene.modelsMoving=true;for(const item of scene.items.values()){item.lod='model';scene.loadModel(item);}
 assert.equal(resolves.length,1);const item=scene.items.get('0');item.lod='hidden';
 const model={ready:true,destroy(){this.destroyed=true;},errorEvent:{addEventListener(){}}};resolves[0](model);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(item.model,model);assert.equal(model.show,false);assert.equal(model.destroyed,undefined);
 item.lod='model';scene.applyVisibility(item);assert.equal(model.show,true);assert.equal(resolves.length,1,'no second GLB load');scene.destroy();
});

test('warm residency evicts oldest unused models before selected or visible models',()=>{
 const {scene}=lodHarness(Array.from({length:4},(_,i)=>({...entity,entity_id:String(i)})));
 scene.setPerformanceOptions({maxModels:1,maxResidentModels:3,modelCacheSeconds:20});
 const items=[...scene.items.values()];items.forEach((item,i)=>{item.model={ready:true,destroy(){}};item.lastModelUse=i*1000;item.lod='hidden';scene.residentModels.add(item);});
 items[0].selected=true;scene.trimModels(6000);
 assert.ok(items[0].model);assert.equal(items[1].model,null,'oldest unselected entry evicted first');
 assert.ok(items[2].model);assert.ok(items[3].model);
 scene.trimModels(25000);assert.ok(items[0].model);assert.equal(scene.residentModels.size,1,'unused entries expire without evicting selection');scene.destroy();
});

test('warm ready models leave the render collection without destruction and return without a new load',async()=>{
 class OwnedCollection extends Collection {destroyPrimitives=true;remove(item){super.remove(item);if(this.destroyPrimitives)item.destroy();}}
 let loads=0,destroys=0;
 const model={ready:true,destroy(){destroys++;},errorEvent:{addEventListener(){}}};
 const engine={...C,PrimitiveCollection:OwnedCollection,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>{loads++;return model;}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);
 const collection=scene.layers.aircraft.models;assert.equal(collection.values.length,1);
  assert.deepEqual(scene.modelStats(),{residentModels:1,pendingModels:0,preparingModels:0,attachedModels:1,readyModels:1,warmModels:0,detailedModels:1,detailedResidentModels:1});
 for(let i=0;i<20;i++){
   item.lod='hidden';scene.applyVisibility(item);assert.equal(collection.values.length,0,'offscreen warm cache performs no Cesium model updates');
    assert.deepEqual(scene.modelStats(),{residentModels:1,pendingModels:0,preparingModels:0,attachedModels:0,readyModels:0,warmModels:1,detailedModels:0,detailedResidentModels:1});
   item.lod='model';scene.applyVisibility(item);assert.equal(collection.values.length,0,'warm model waits for the next promotion budget');
   scene.drainModelPromotions();assert.equal(collection.values.length,1);assert.equal(collection.values[0],model);
 }
 assert.equal(loads,1);assert.equal(destroys,0);assert.equal(collection.destroyPrimitives,true);
 item.lod='hidden';scene.applyVisibility(item);scene.destroy();assert.equal(destroys,1,'detached resources are still destroyed exactly once');
});

test('warm prefetch completes texture streaming before detaching and never mutates traversal from its event',async()=>{
 let ready,textures;
 const model={ready:false,destroy(){},errorEvent:{addEventListener(){}},
   readyEvent:{addEventListener(fn){ready=fn;}},texturesReadyEvent:{addEventListener(fn){textures=fn;}}};
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>model}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='billboard';await scene.loadModel(item);
 const collection=scene.layers.aircraft.models;model.ready=true;ready();
 assert.equal(model.show,false);assert.equal(collection.values.length,1,'warm geometry keeps processing its unfinished textures');
 textures();assert.equal(collection.values.length,1,'texture callback cannot splice Cesium traversal');
 scene.applyVisibility(item);assert.equal(collection.values.length,0);assert.equal(scene.modelStats().warmModels,1);
 scene.destroy();
});

test('a render-time model error exposes the fallback without removing a primitive during traversal',async()=>{
 let fail;
 const model={ready:false,destroy(){},errorEvent:{addEventListener(fn){fail=fn;}}};
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>model}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='model';await scene.loadModel(item);fail();
 assert.equal(item.point.show,true);assert.equal(model.show,false);assert.equal(scene.layers.aircraft.models.values.length,1);
 scene.applyVisibility(item);assert.equal(scene.layers.aircraft.models.values.length,0);scene.destroy();
});

test('a scale change invalidates an in-flight resource and cannot attach the old scale',async()=>{
 let finish;
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>new Promise(resolve=>finish=resolve)}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:10}]});scene.replace({sequence:1,state_time:1,entities:[entity]});
 const item=scene.items.get('a');item.lod='model';const pending=scene.loadModel(item);scene.setModelSpans({plane:20});
 const model={destroy(){this.destroyed=true;}};finish(model);await pending;
 assert.equal(model.destroyed,true);assert.equal(item.model,null);assert.equal(item.failed,false);assert.equal(scene.pendingModels,0);scene.destroy();
});

test('a manual turn flies on between two reports with its shafts turning, while pause and loss still hold',async()=>{
 const {ManualFlightDisplay}=await import('../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_display.js');
 const d=new ManualFlightDisplay(),scene=new EntityScene(C,{scene:{primitives:new Collection()}});
 const calls=[],item={entity:{entity_id:'a',flight_phase:'cruise'},rotorSpec:{},model:{ready:true},rotorsChecked:true,
   rotors:{advance(...args){calls.push(args);}},pixels:100,spunAt:980,spinStateTime:0};
 const point=t=>({time_s:t,heading_deg:t*60,roll_deg:30,pitch_deg:0,airborne:true,rotor_radps:150,
   position:{longitude:127,latitude:37,altitude_m:50}});
 d.reset(point(0),950);d.push(point(.05),1000);
 const draw=(now,active=true)=>{
   const sample=d.sample(now,active);
   scene.setManualSample('a',sample);scene.spinRotors(item,now);
   return [sample.time_s,calls.at(-1)[0]];
 };
 const [when]=draw(1140),[later,turned]=draw(1170);
 assert.ok(later>when);assert.equal(turned,.03);
 item.pixels=4;assert.equal(draw(1190)[1],.02);
 assert.equal(draw(1500)[1],0);
 d.push(point(.55),1510);assert.ok(draw(1520)[1]>0);
 assert.equal(draw(1530,false)[1],0);
 scene.destroy();
});

test('subpixel rotor animation stops node work while measured tilt and selected detail remain live',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}});const calls=[];
 const item={entity:{entity_id:'a',flight_phase:'cruise'},rotorSpec:{},model:{ready:true},rotorsChecked:true,
   rotors:{advance(...args){calls.push(args);}},pixels:8,spunAt:1000,spinStateTime:1};
 let time=2;scene.samples.renderTime=()=>time;scene.samples.telemetryAt=()=>({rotor_radps:300,tilt_deg:45});
 scene.spinRotors(item,1016);assert.equal(calls[0][0],0);assert.equal(calls[0][2],Math.PI/4);
 item.selected=true;time=3;scene.spinRotors(item,1032);assert.equal(calls[1][0],.016);
 item.selected=false;item.pixels=40;time=4;scene.spinRotors(item,1048);assert.equal(calls[2][0],.016);
 time=4;scene.spinRotors(item,1064);assert.equal(calls[3][0],0,'paused simulation does not animate rotors');
 Object.assign(item.entity,{source:'physical_uam',quality:'stale',rotor_radps:300,tilt_deg:45});
 item.pixels=8;scene.spinRotors(item,1080);assert.equal(calls[4][0],0,'stale distant Physical blades still avoid node work');
 item.selected=true;scene.spinRotors(item,1096);assert.equal(calls[5][0],.016,'selected Physical blades use frame time');scene.destroy();
});
test('incremental scanning yields to the render-time budget before the item cap',()=>{
 const items=Array.from({length:5000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[0,0,36000]}));
 const {scene}=lodHarness(items,20000);let refreshed=0;
 scene.refreshPosition=()=>{refreshed++;};
 scene.updateLod(null,0,{incremental:true,budgetMs:0});
 assert.ok(scene.lodScan);assert.ok(refreshed>0&&refreshed<=128,`bounded chunk, got ${refreshed}`);
 scene.updateLod(null,0,{incremental:false});assert.equal(scene.lodScan,null);
});
test('the same objects stay unlabelled from altitude and lose their labels on zoom out',()=>{
 const {scene,camera}=lodHarness(spread(),20000);
 scene.updateLod(null);assert.ok(scene.layers.aircraft.labels.values.length>0);
 camera.positionCartographic.height=500000;scene.updateLod(null);
 assert.equal(scene.layers.aircraft.labels.values.length,0,'names must not cover the map from far away');
 assert.equal(scene.stats.nearLabels,0);
});
test('objects beyond the near range are not labelled even when the camera is low',()=>{
 const far=[{...entity,entity_id:'far',name:'FAR',position_ecef_m:[0,0,120000]}];
 const {scene}=lodHarness(far,20000);scene.updateLod(null);
 assert.equal(scene.layers.aircraft.labels.values.length,0);
});
test('promoting a near label to the selection restyles the same object',()=>{
 const {scene}=lodHarness(spread(),20000);
 scene.updateLod(null);
 const before=scene.layers.aircraft.labels.values.find(value=>value.text==='F3');
 assert.equal(before.font,'10px sans-serif');
 scene.updateLod('3');
 const after=scene.layers.aircraft.labels.values.find(value=>value.text==='F3');
 assert.equal(after,before,'the label object is restyled, not leaked and recreated');
 assert.equal(after.font,'12px sans-serif');
 assert.equal(scene.layers.aircraft.labels.values.length,7);
 assert.equal(scene.stats.nearLabels,6);
});
test('the near-label budget bounds a dense field and never starves model labels',()=>{
 const dense=Array.from({length:400},(_,i)=>({...entity,entity_id:String(i),name:`D${i}`,
  position_ecef_m:[(i%20)*2000-20000,Math.floor(i/20)*2000-20000,36000]}));
 const {scene}=lodHarness(dense,20000);scene.updateLod(null);
 assert.ok(scene.stats.nearLabels<=50,`near labels capped, got ${scene.stats.nearLabels}`);
 assert.ok(scene.stats.nearLabels>0);
});

test('only the current band receives automatic labels, satellites none, and a visible selection survives the far view',()=>{
 const {scene,camera}=lodHarness([
  {...entity,position_ecef_m:[-8000,0,36000]},
  {...entity,entity_id:'s',kind:'satellite',name:'SAT',position_ecef_m:[8000,0,36000]}
 ],20000);
 scene.updateLod(null);
 assert.equal(scene.layers.aircraft.labels.values.length,1);
 assert.equal(scene.layers.satellite.labels.values.length,0);
 camera.positionCartographic.height=600000;scene.updateLod(null);
 assert.equal(scene.layers.aircraft.labels.values.length,0);
 // Satellites carry no standing names (2026-11-20): the pointer names the one it is on.
 assert.equal(scene.layers.satellite.labels.values.length,0);
 camera.positionCartographic.height=12000000;scene.updateLod('s');
 assert.equal(scene.layers.satellite.labels.values.length,1);
 scene.updateLod(null);assert.equal(scene.stats.labels,0);
});

test('labels reject overscan and globe-occluded targets even when selected',()=>{
 const {scene}=lodHarness([
  {...entity,entity_id:'edge',position_ecef_m:[37000,0,36000]},
  {...entity,entity_id:'hidden',position_ecef_m:[0,0,36000]},
  {...entity,entity_id:'visible',position_ecef_m:[-8000,0,36000]}
 ],20000);
 scene.updateLod(null);
 scene.occluder.isPointVisible=p=>p.x!==0;
 scene.updateLod('edge');
 assert.deepEqual(scene.layers.aircraft.labels.values.map(x=>x.id),['visible']);
});

test('long adjacent names do not overlap and automatic labels share the 50-label cap; a satellite sky has none',()=>{
 const sky=Array.from({length:100},(_,i)=>({...entity,entity_id:String(i),kind:'satellite',
  name:'STARLINK-LONG-NAME-'+i,position_ecef_m:[(i%10)*6000-27000,Math.floor(i/10)*6000-27000,36000]}));
 const satellites=lodHarness(sky,600000).scene;satellites.updateLod(null);
 assert.equal(satellites.stats.labels,0,'satellites are named by the pointer, not by standing labels');
 const entities=sky.map(item=>({...item,kind:'aircraft',name:'LONG-AIRCRAFT-NAME-'+item.entity_id}));
 const {scene}=lodHarness(entities,20000);scene.updateLod(null);
 const labelled=[...scene.items.values()].filter(x=>x.label);
 assert.ok(labelled.length>0 && labelled.length<=50);
 const boxes=labelled.map(x=>({x:x.projection.x+8,y:x.projection.y-8-18,width:x.entity.name.length*10+16,height:18}));
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
  const a=boxes[i],b=boxes[j];
  assert.ok(a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y,'label rectangles overlap');
 }
 scene.setLayerVisible('aircraft',false);scene.updateLod(null);assert.equal(scene.layers.aircraft.labels.values.length,0);
 assert.equal(scene.items.size,100);
});

test('scene retains label bands across small zoom changes and selected labels do not bypass globe occlusion',()=>{
 const {scene,camera}=lodHarness([{...entity,entity_id:'s',kind:'satellite',position_ecef_m:[0,0,36000]}],600000);
 scene.updateLod(null);assert.equal(scene.stats.labelBand,'satellite');
 camera.positionCartographic.height=325000;scene.updateLod(null);assert.equal(scene.stats.labelBand,'satellite');
 camera.positionCartographic.height=320000;scene.updateLod(null);assert.equal(scene.stats.labelBand,'aircraft');
 assert.equal(scene.stats.labels,0);
 camera.positionCartographic.height=350000;scene.updateLod(null);assert.equal(scene.stats.labelBand,'aircraft');
 camera.positionCartographic.height=355000;scene.updateLod(null);assert.equal(scene.stats.labelBand,'satellite');
 scene.updateLod('s');assert.equal(scene.stats.labels,1);
 scene.occluder.isPointVisible=()=>false;scene.updateLod('s');assert.equal(scene.stats.labels,0);
});

test('automatic model labels cannot bypass the category band or the far-view cutoff',()=>{
 const {scene,camera}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],600000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 scene.updateLod(null);assert.equal(scene.items.get('a').lod,'model');assert.equal(scene.stats.labels,0);
 camera.positionCartographic.height=20000000;scene.updateLod(null);assert.equal(scene.stats.labels,0);
 scene.updateLod('a');assert.equal(scene.stats.labels,1);
});

test('the operations map sizes the UAM label budget to the actual viewport without removing aircraft',()=>{
 const records=Array.from({length:96},(_,i)=>({...entity,entity_id:String(i),kind:'uam',source:'scenario',
   name:'UAM'+String(1000+i),flight_phase:'cruise',position_ecef_m:[(i%6-2.5)*6000,(Math.floor(i/6)-7.5)*2200,20000]}));
 const {scene}=lodHarness(records,16000);
 scene.layers.uam.labels.measure=()=>({width:128,height:22});
 scene.updateLod('95',1000);
 const original=scene.stats.labels,visible=scene.stats.visible;
 assert.ok(original>65);
 scene.operationsView=true;
 scene.updateLod('95',1250);
 assert.ok(scene.stats.labels>10 && scene.stats.labels<=Math.ceil(1000*1000*.18/(128*22)));
 assert.equal(scene.stats.visible,visible);
 assert.ok(scene.items.get('95').label);
 const narrow=scene.stats.labels;
 scene.layers.uam.labels.measure=()=>({width:74,height:22});
 scene.updateLod('95',1500);
 assert.ok(scene.stats.labels>narrow);
 scene.operationsView=false;
 scene.layers.uam.labels.measure=()=>({width:128,height:22});
 scene.updateLod('95',2500);
 assert.equal(scene.stats.labels,original);
 scene.operationsView=true;
 scene.viewer.canvas.clientWidth=1192;
 scene.viewer.canvas.clientHeight=848;
 scene.updateLod('95',3000);
 assert.ok(scene.stats.labels>10 && scene.stats.labels<=Math.ceil(1192*848*.18/(128*22)));
 assert.equal(scene.stats.visible,visible);
 assert.ok(scene.items.get('95').label);
 scene.viewer.canvas.clientWidth=2560;
 scene.viewer.canvas.clientHeight=1440;
 scene.updateLod('95',3500);
 assert.equal(scene.stats.labels,original);
 assert.equal(scene.stats.visible,visible);
});

test('UAM nameplates near the map controls use the left slot, even on selection',()=>{
 const {scene}=lodHarness([{...entity,kind:'uam',entity_id:'far-side',name:'UAM0098',source:'scenario',
   flight_phase:'cruise',position_ecef_m:[14000,0,20000]}],16000);
 scene.operationsView=true;
 scene.layers.uam.labels.measure=()=>({width:128,height:22});
 for(const selected of [null,'far-side']){
   scene.updateLod(selected);
   assert.ok(scene.items.get('far-side').label);
   assert.ok(scene.labelBounds[0].right<=1000-64);
   assert.ok(scene.labelBounds[0].left>=0);
 }
});

test('the 50-label screen budget includes the selected label and gives it first priority',()=>{
 const entities=Array.from({length:64},(_,i)=>({...entity,entity_id:String(i),kind:'aircraft',name:'S'+i,
  position_ecef_m:[(i%8)*8000-28000,Math.floor(i/8)*8000-28000,36000]}));
 const {scene}=lodHarness(entities,20000);scene.updateLod('63');
 assert.equal(scene.stats.labels,50);
 assert.equal(scene.stats.automaticLabels,49);
 assert.ok(scene.items.get('63').label);
 // A selected satellite keeps its name though its neighbours have none.
 const sky=lodHarness(entities.map(item=>({...item,kind:'satellite'})),600000).scene;sky.updateLod('63');
 assert.equal(sky.stats.labels,1);assert.equal(sky.stats.automaticLabels,0);assert.ok(sky.items.get('63').label);
});

test('aircraft names remain visible through two extra zoom-out steps',()=>{
 const {scene,camera}=lodHarness(spread(),150000);
 for(const height of [150000,225000,337500]){
  camera.positionCartographic.height=height;scene.updateLod(null);
  assert.equal(scene.layers.aircraft.labels.values.length,7);
 }
 camera.positionCartographic.height=360000;scene.updateLod(null);
 assert.equal(scene.layers.aircraft.labels.values.length,0);
});
test('tracking hides only surrounding names and releasing tracking restores the current band',()=>{
 const {scene}=lodHarness(spread(),20000);scene.updateLod('3');
 assert.equal(scene.stats.labels,7);const stateCount=scene.items.size;
 scene.updateLod('3',performance.now(),{tracking:true});
 assert.deepEqual(scene.layers.aircraft.labels.values.map(x=>x.id),['3']);
 assert.equal(scene.stats.automaticLabels,0);assert.equal(scene.frameItems.length,7);assert.equal(scene.items.size,stateCount);
 scene.updateLod('3',performance.now(),{tracking:false});assert.equal(scene.stats.labels,7);
});

test('changing tracking mode invalidates an in-progress LOD scan',()=>{
 const many=Array.from({length:5000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[0,0,36000]}));
 const {scene}=lodHarness(many,20000);scene.updateLod('0',performance.now(),{incremental:true,tracking:false});
 assert.ok(scene.lodScan);const old=scene.lodScan;
 scene.updateLod('0',performance.now(),{incremental:true,tracking:true});assert.ok(scene.lodScan);assert.notEqual(scene.lodScan,old);assert.equal(scene.lodScan.tracking,true);
 while(scene.lodScan)scene.updateLod('0',performance.now(),{incremental:true,tracking:true});
 assert.equal(scene.stats.labels,1);assert.equal(scene.stats.automaticLabels,0);
});

test('a tracked satellite keeps its own name and its neighbours their points, before, during and after tracking',()=>{
 const objects=spread().map(x=>({...x,kind:'satellite'}));
 const {scene,camera}=lodHarness(objects,600000);scene.updateLod('3');assert.equal(scene.stats.labels,1);
 scene.updateLod('3',performance.now(),{tracking:true});assert.equal(scene.stats.labels,1);assert.equal(scene.frameItems.length,7);
 scene.updateLod('3',performance.now(),{tracking:false});assert.equal(scene.stats.labels,1);assert.equal(scene.frameItems.length,7);
 camera.positionCartographic.height=12000000;scene.updateLod('3',performance.now(),{tracking:false});
 assert.equal(scene.stats.labels,1,'release respects the far-view cutoff rather than showing all names');
});

// A pursuit moves the camera every frame while a scan takes several frames.
test('the selection is never culled by a scan, even when its view no longer contains it',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,-1000]},{...entity,entity_id:'b',position_ecef_m:[0,0,-1000]}]);
 scene.updateLod('a');
 const a=scene.items.get('a'),b=scene.items.get('b');
 assert.notEqual(a.lod,'hidden','the pursued object must not blink out behind a stale view');
 assert.equal(b.lod,'hidden','an unselected object behind the camera is still culled');
 assert.ok(Number.isFinite(a.projection.x) && Number.isFinite(a.projection.y),'an unprojectable selection still has a screen anchor');
 scene.updateLod(null);
 assert.equal(a.lod,'hidden','once released it is culled like any other');
});
test('each incremental scan chunk re-reads the camera pose',()=>{
 const entities=Array.from({length:9000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[0,0,100000]}));
 const {scene,camera}=lodHarness(entities);
 scene.updateLod(null,performance.now(),{incremental:true});assert.ok(scene.lodScan);
 camera.positionWC={x:0,y:0,z:5};
 scene.updateLod(null,performance.now(),{incremental:true});
 assert.equal(scene.view.z,5,'later chunks judge objects against where the camera is now');
});

test('a large zoom change restarts an incomplete LOD scan instead of committing mixed scales',()=>{
 const entities=Array.from({length:9000},(_,i)=>({...entity,entity_id:String(i),kind:'uam',position_ecef_m:[0,0,1000]}));
 const {scene,camera}=lodHarness(entities,20000);
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 const oldScan=scene.lodScan;
 assert.ok(oldScan,'first chunk is unfinished');
 camera.positionCartographic.height=500000;
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.notEqual(scene.lodScan,oldScan,'the unfinished old-scale candidates must be discarded');
 assert.equal(scene.lodScan.cameraHeight,500000);
 while(scene.lodScan)scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 const incremental=scene.frameItems.map(item=>item.entity.entity_id);
 scene.updateLod(null,performance.now(),{incremental:false});
 assert.deepEqual(incremental,scene.frameItems.map(item=>item.entity.entity_id),'incremental result matches a one-frame scan at the final zoom');
 scene.destroy();
});

test('small camera changes retain scan progress, but a large FOV change does not',()=>{
 const entities=Array.from({length:5000},(_,i)=>({...entity,entity_id:String(i),position_ecef_m:[0,0,1000]}));
 const {scene,camera}=lodHarness(entities,20000);
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 const first=scene.lodScan;
 camera.positionCartographic.height=21000;
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.equal(scene.lodScan,first,'small zoom changes do not starve an incremental scan');
 camera.frustum.fovy=Math.PI/4;
 scene.updateLod(null,performance.now(),{incremental:true,budgetMs:0});
 assert.notEqual(scene.lodScan,first,'a changed projection cannot reuse old pixel-size candidates');
 scene.destroy();
});

// Near labels must remain readable when the selected model fills the screen.
test('selected model labels stay close, update on zoom and reset after model failure',()=>{
 const {scene,camera}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],20000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 const item=scene.items.get('a');item.model={ready:true,boundingSphere:{radius:70,center:{x:0,y:0,z:1000}}};
 scene.updateLod('a');const label=item.label;
 assert.equal(label.disableDepthTestDistance,Infinity);
 assert.ok(label.pixelOffset.y<=-24 && label.pixelOffset.y>=-48,'model labels stay 24 to 48 pixels from the anchor');
 const previous=label.pixelOffset.y;camera.positionWC.z=700;scene.updateLod('a');
 assert.equal(item.label,label,'zoom repositions the same label');assert.ok(label.pixelOffset.y<previous);
 item.failed=true;scene.updateLod('a');assert.equal(item.label.disableDepthTestDistance,0);
 assert.equal(item.label.pixelOffset.y,-10);
});

test('a close selected model label remains inside the viewport but never reveals a globe-hidden target',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],20000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:3000}]});
 const item=scene.items.get('a');item.model={ready:true,boundingSphere:{radius:1500,center:{x:0,y:0,z:1000}}};
 scene.updateLod('a');
 assert.ok(Number.isFinite(item.label.pixelOffset.y));assert.ok(item.label.pixelOffset.y>=-48,'large wings must not push the name far away');
 assert.ok(item.projection.y+item.label.pixelOffset.y-16>=0,'label cannot disappear above screen');
 scene.occluder.isPointVisible=()=>false;scene.updateLod('a');
 assert.equal(item.label,null,'overlay labels still respect globe occlusion');
 assert.notEqual(item.lod,'hidden','the existing selected-model retention is unchanged');
});

test('an unready model uses catalog size without reading its unavailable bounding sphere',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],20000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 const item=scene.items.get('a');item.model={ready:false,get boundingSphere(){throw new Error('not ready');}};
 scene.updateLod('a');assert.ok(item.label.pixelOffset.y < -10);
 assert.equal(item.label.disableDepthTestDistance,Infinity);
});

// The name of a parked aircraft was being drawn inside the aircraft: only the
// selected one ignored depth, so every other name sank into its own model.
test('a model never buries its own name, and a distant name still obeys what is in front of it',()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],20000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 const item=scene.items.get('a');item.model={ready:true,boundingSphere:{radius:70,center:{x:0,y:0,z:1000}}};
 // Not selected: the name still sits on top of the body it names.
 scene.updateLod(null);
 assert.equal(item.lod,'model');
 assert.equal(item.label.disableDepthTestDistance,MODEL_LABEL_DEPTH_M);
 assert.ok(MODEL_LABEL_DEPTH_M>0 && Number.isFinite(MODEL_LABEL_DEPTH_M),
   'bounded, so a name never floats over a building for something behind it');
 // Selected: the override the operator asked for, at any range.
 scene.updateLod('a');
 assert.equal(item.label.disableDepthTestDistance,Infinity);
 // Anything that is not a model obeys scene depth, as every other name on this
 // map does. A model whose file failed is one of those: it is drawn as a dot.
 item.failed=true;scene.updateLod(null);
 assert.equal(item.label.disableDepthTestDistance,0);
});

// Cesium 2D: objects are placed by map coordinates around the view centre.
function mapHarness(entities){
 const engine={...C,SceneMode:{SCENE2D:2,SCENE3D:3},Ellipsoid:{WGS84:{cartesianToCartographic:(p,r)=>{r.longitude=p.x/1e6;r.latitude=p.y/1e6;r.height=p.z;return r;}}},
  EllipsoidalOccluder:class {isPointVisible(){throw new Error('the occluder has no meaning on a map');}}};
 const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:1},rightWC:{x:1,y:0,z:0},upWC:{x:0,y:1,z:0},
  positionCartographic:{longitude:.5,latitude:.25,height:99},frustum:{left:-1000,right:1000,bottom:-500,top:500}};
 const scene={primitives:new Collection(),mode:2,mapProjection:{project:(c,r)=>{r.x=c.longitude*1e6;r.y=c.latitude*1e6;r.z=0;return r;}}};
 const sceneObject=new EntityScene(engine,{scene,camera,canvas:{clientWidth:1000,clientHeight:500}});
 sceneObject.replace({sequence:1,state_time:1,entities});sceneObject.loadModel=()=>{};
 return {scene:sceneObject,camera};
}
test('on the map objects are culled by map coordinates and every object shares the view scale',()=>{
 const centre={...entity,entity_id:'c',name:'C',position_ecef_m:[500000,250000,0]};
 const east={...entity,entity_id:'e',name:'E',position_ecef_m:[500500,250000,0]};
 const far={...entity,entity_id:'f',name:'F',position_ecef_m:[600000,250000,0]};
 const {scene}=mapHarness([centre,east,far]);
 scene.updateLod(null);
 const c=scene.items.get('c'),e=scene.items.get('e'),f=scene.items.get('f');
 assert.notEqual(c.lod,'hidden');assert.equal(c.projection.x,500);assert.equal(c.projection.y,250);
 assert.notEqual(e.lod,'hidden');assert.ok(Math.abs(e.projection.x-750)<1e-6,'500 m east on a 2 km wide map is a quarter screen right');
 assert.equal(f.lod,'hidden','100 km east is off the map');
 assert.equal(c.distance,2000);assert.equal(e.distance,2000,'the map has one scale');
 assert.equal(scene.lodScan,null);
});
test('on the map the apparent size comes from the map height and the selection is never culled',()=>{
 const shown={...entity,entity_id:'m',name:'M',position_ecef_m:[500000,250000,0],visual_asset_id:'plane'};
 const away={...entity,entity_id:'x',name:'X',position_ecef_m:[900000,250000,0],visual_asset_id:'plane'};
 const {scene}=mapHarness([shown,away]);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:50}]});
 scene.updateLod('x');
 const m=scene.items.get('m'),x=scene.items.get('x');
 assert.equal(m.pixels,25,'50 m over a 1 km tall map of 500 px is 25 px');
 assert.equal(m.lod,'model');
 assert.notEqual(x.lod,'hidden','the selection stays even off the map');
 assert.equal(x.projection.x,500);assert.equal(x.projection.y,250);
});

test('transient tile failures are retried a couple of times; missing tiles are not',()=>{
 const network={timesRetried:0,error:{}};
 assert.equal(retryTile(network),true);assert.equal(network.retry,true);
 assert.equal(retryTile({timesRetried:1,error:{statusCode:503}}),true);
 assert.equal(retryTile({timesRetried:0,error:{statusCode:429}}),true);
 const missing={timesRetried:0,error:{statusCode:404}};
 assert.equal(retryTile(missing),false);assert.equal(missing.retry,undefined,'a tile that does not exist stays failed and the ancestor is drawn');
 assert.equal(retryTile({timesRetried:2,error:{}}),false,'retries are bounded');
 assert.equal(retryTile({message:'not a Cesium tile error'}),false);
 assert.equal(retryTile(undefined),false);
});

// Reported altitude below the rendered ground is drawn on the surface.
test('a low aircraft reported under the terrain is drawn on the surface while the state keeps the report',()=>{
 let lookups=0;
 const scene=new EntityScene(C,{scene:{primitives:new Collection(),globe:{getHeight(carto){lookups++;return carto.longitude>0?30:undefined;}}}},()=>{});
 const parked={...entity,entity_id:'p',latitude_deg:37.5,longitude_deg:126.4,altitude_m:-42,position_ecef_m:[3000000,4000000,0]};
 const unknown={...entity,entity_id:'u',latitude_deg:37.5,longitude_deg:-100,altitude_m:-42,position_ecef_m:[3000000,4000000,0]};
 const flying={...entity,entity_id:'f',latitude_deg:37.5,longitude_deg:126.4,altitude_m:1500,position_ecef_m:[3000000,4000000,0]};
 const satellite={...entity,entity_id:'s',kind:'satellite',latitude_deg:37.5,longitude_deg:126.4,altitude_m:-42,position_ecef_m:[3000000,4000000,0]};
 scene.replace({sequence:1,state_time:1,entities:[parked,unknown,flying,satellite]});
 for(const id of ['p','u','f','s'])scene.items.get(id).lod='point';
 scene.refreshPosition(scene.items.get('p'),1000);
 const p=scene.items.get('p').position;
 assert.ok(Math.abs(Math.hypot(p.x,p.y,p.z)-5000075)<1e-6,'lifted by ground 30 m plus 3 m clearance minus the -42 m report');
 assert.equal(scene.items.get('p').entity.altitude_m,-42,'the reported altitude is untouched');
 scene.refreshPosition(scene.items.get('u'),1000);
 const u=scene.items.get('u').position;assert.equal(Math.hypot(u.x,u.y,u.z),5000000,'no terrain loaded there: no lift');
 scene.refreshPosition(scene.items.get('f'),1000);
 const f=scene.items.get('f').position;assert.equal(Math.hypot(f.x,f.y,f.z),5000000,'an airborne aircraft above the ground is not moved');
 scene.refreshPosition(scene.items.get('s'),1000);
 const s=scene.items.get('s').position;assert.equal(Math.hypot(s.x,s.y,s.z),5000000,'satellites are never lifted');
 const before=lookups;scene.refreshPosition(scene.items.get('p'),1200);scene.refreshPosition(scene.items.get('p'),1400);
 assert.equal(lookups,before,'the terrain is sampled at most twice a second per aircraft');
 scene.refreshPosition(scene.items.get('p'),1600);assert.equal(lookups,before+1);
 scene.items.get('p').lod='hidden';scene.items.get('p').selected=false;
 scene.refreshPosition(scene.items.get('p'),2200);assert.equal(lookups,before+1,'hidden aircraft are not sampled');
});

// ---- the glyph tier ------------------------------------------------------
// A glTF model is its own draw call and only a couple of dozen are affordable.
// A whole collection of glyphs is one draw call whatever the count, so what
// used to fall off the model cliff straight to a three-pixel dot now lands on
// a glyph that still says which way it is going.
test('the middle tier is a batched glyph, made only when something reaches it', () => {
  const primitives = new Collection();
  const scene = new EntityScene(C, {scene: {primitives}}, () => {});
  scene.createCanvas = (width, height) => ({width, height, getContext: () => ({
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}})});
  scene.replace({sequence: 1, state_time: 1, entities: [{...entity, kind: 'uam', source: 'scenario'}]});
  const item = scene.items.get('a');
  const layer = scene.layers.uam;

  // Nothing has needed one yet.
  assert.equal(layer.billboards.values.length, 0);
  assert.equal(item.billboard, undefined);

  item.lod = 'billboard';
  scene.applyVisibility(item);
  assert.equal(layer.billboards.values.length, 1, 'one billboard, in the shared collection');
  assert.equal(item.billboard.show, true);
  assert.equal(item.point.show, false, 'the glyph replaces the dot rather than sitting on it');

  // Back to a dot: the glyph is hidden, not rebuilt on the way up again.
  item.lod = 'point';
  scene.applyVisibility(item);
  assert.equal(item.billboard.show, false);
  assert.equal(item.point.show, true);
  assert.equal(layer.billboards.values.length, 1, 'kept, because the tier is crossed constantly');

  // And it goes when the entity does.
  scene.dropSource('scenario');
  assert.equal(layer.billboards.values.length, 0);
});

test('a model still arriving shows its glyph; one that failed shows the dot it was promised', () => {
  const scene = new EntityScene(C, {scene: {primitives: new Collection()}}, () => {});
  scene.createCanvas = (width, height) => ({width, height, getContext: () => ({
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}})});
  scene.replace({sequence: 1, state_time: 1, entities: [{...entity, kind: 'uam'}]});
  const item = scene.items.get('a');

  // Promoted to a model, file not here yet: a glyph, not a three-pixel dot.
  item.lod = 'model';
  scene.applyVisibility(item);
  assert.equal(item.billboard.show, true);
  assert.equal(item.point.show, false);

  // The model arrives and takes over.
  item.model = {show: false};
  scene.applyVisibility(item);
  assert.equal(item.model.show, true);
  assert.equal(item.billboard.show,true,'glyph persists until the warm model joins the render collection');
  scene.drainModelPromotions();
  // The mark thins out over the model rather than being cut away, and is gone when its dissolve has run.
  assert.ok(item.glyphFade !== undefined && item.billboard.show);
  item.glyphFade -= 1000; scene.updateLabelFades(performance.now());
  assert.equal(item.billboard.show, false);
  assert.equal(item.glyphFade, undefined);
  assert.equal(item.point.show, false);

  // It failed. The warning tells the operator it will be shown as a point, so
  // it is shown as a point: a broken asset should look broken.
  item.failed = true;
  scene.applyVisibility(item);
  assert.equal(item.model.show, false);
  assert.equal(item.billboard.show, false);
  assert.equal(item.point.show, true);
});

test('hovering shows on whatever the object is drawn as, not only on its dot',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 // An object near enough to be a model, with a glyph and a dot behind it: the
 // three ways one is drawn. Only the dot used to change, and the dot is hidden
 // while a model is showing -- so hovering an aircraft you could actually see
 // told you nothing.
 const item=()=>({entity,lod:'model',hovered:false,pixels:9,
  model:{silhouetteColor:null,silhouetteSize:-1},
  billboard:{scale:1,color:null},
  point:{show:true,pixelSize:0,outlineWidth:0,outlineColor:null}});

 const idle=item();scene.emphasise(idle,false);
 assert.equal(idle.model.silhouetteSize,0,'nothing marked, nothing outlined');
 assert.equal(idle.billboard.scale,1);

 const hovered=item();hovered.hovered=true;scene.emphasise(hovered,false);
 assert.ok(hovered.model.silhouetteSize>0,'the model gets an outline');
 assert.equal(hovered.model.silhouetteColor,'#9bdde8','in the accent the rest of the app uses');
 assert.ok(hovered.billboard.scale>1,'and the glyph grows');
 assert.equal(hovered.billboard.color,'#9bdde8');

 // A selection is marked too, but less loudly: the open card already says which
 // one it is, while a hover is answering "this is the one I am about to click".
 const selected=item();scene.emphasise(selected,true);
 assert.ok(selected.model.silhouetteSize>0);
 assert.ok(selected.model.silhouetteSize<hovered.model.silhouetteSize);
 assert.ok(selected.billboard.scale<hovered.billboard.scale);
 assert.notEqual(selected.model.silhouetteColor,hovered.model.silhouetteColor);

 // An object with no model or glyph yet is left alone rather than throwing.
 const bare={entity,lod:'point',hovered:true,pixels:1,point:{show:true,pixelSize:0,outlineWidth:0,outlineColor:null}};
 assert.doesNotThrow(()=>scene.emphasise(bare,false));
});

test('marking an articulated operations aircraft keeps its geometry assembled and highlights its fallback glyph',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});scene.operationsView=true;
 const item={entity:{kind:'uam',source:'scenario'},model:{},billboard:{}};
 scene.emphasise(item,true);assert.equal(item.model.silhouetteSize,0);assert.ok(item.billboard.scale>1);
 item.hovered=true;scene.emphasise(item,true);assert.equal(item.model.silhouetteSize,0);
});

test('applyVisibility marks the object it is showing',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}},()=>{});
 const item={entity,lod:'model',hovered:true,pixels:9,failed:false,
  model:{show:false,silhouetteColor:null,silhouetteSize:-1},
  billboard:null,point:{show:false,pixelSize:0,outlineWidth:0,outlineColor:null}};
 scene.applyVisibility(item,false);
 assert.ok(item.model.silhouetteSize>0,'the emphasis travels with the visibility pass');
 assert.equal(item.point.outlineColor,'#9bdde8','and the dot uses the same colour as the rest');
});

test('destination priority keeps the configured moving GPU budget and blocks unrelated loads',async()=>{
 let count=0;const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>{count++;return {ready:false,destroy(){},errorEvent:{addEventListener(){}}};}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/a.glb'}]});
 scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'b'}]});
 const a=scene.items.get('a'),b=scene.items.get('b');scene.destinationItems=new Set([b]);scene.modelsMoving=true;
 await scene.loadModel(a);assert.equal(count,0,'off-destination must not consume the preparation slot');
 await scene.loadModel(b,'destination');assert.equal(count,1);await scene.loadModel(a,'destination');assert.equal(count,1,'GPU ready=false occupies moving budget');
 scene.destroy();
});

test('actual vertiport entry respects moving model budgets zero and one before the first render',async()=>{
 const {DestinationPreparation}=await import('../../../visualization/web/destination_preparation.js');
 const {LiveGlobe}=await import('../../../visualization/web/globe.js');
 for(const budget of [0,1]){
  let loads=0;const engine={...C,Cartesian3:{...C.Cartesian3,fromDegrees:(x,y,z)=>({x,y,z})},BoundingSphere:class{},HeadingPitchRange:class{},Math:{toRadians:v=>v},Axis:{X:0,Y:1},Model:{fromGltfAsync:async()=>{loads++;return {ready:false,destroy(){},errorEvent:{addEventListener(){}}};}}};
  const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});scene.performance.movingModelLoads=budget;
  scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/a.glb'}]});scene.replace({sequence:1,state_time:1,entities:[entity,{...entity,entity_id:'b'}]});
  const prep=new DestinationPreparation(scene),host={ridesWith(){},cutsTo(){return false;},sendsAhead(){return false;},C:engine,entityScene:scene,destinationPreparation:prep,motion:{cancel(){}},stopTracking(){},select(){},viewer:{camera:{flyToBoundingSphere(){}}}};
  LiveGlobe.prototype.flyToVertiport.call(host,{longitude:1,latitude:2,altitude_m:3});assert.equal(loads,budget);
  prep.cancel();await new Promise(resolve=>setImmediate(resolve));scene.destroy();
 }
});

test('UAM names and status remain legible while tracking and moving at city scale',()=>{
 const objects=spread().map(x=>({...x,kind:'uam',flight_phase:'cruise'}));
 const {scene,camera}=lodHarness(objects,20000);
 scene.updateLod('3',performance.now(),{tracking:true,moving:true});
 assert.equal(scene.stats.labels,7);
 for(const item of scene.items.values()){
  assert.equal(item.label.size.height,22,'a UAM carries a one-line nameplate, not a two-line text box');
  assert.ok(item.label.text.includes('\n'));
 }
 camera.positionCartographic.height=380000;
 scene.updateLod('3',performance.now(),{tracking:true});
 assert.equal(scene.stats.labels,7);
 scene.setDisplayOptions('uam',{labels:false,status:false});
 scene.updateLod('3');
 assert.equal(scene.stats.labels,0);
});

test('nearby UAM labels use alternative slots instead of dropping the second name',()=>{
 const objects=[0,1].map(i=>({...entity,entity_id:String(i),kind:'uam',name:'UAM000'+i,flight_phase:'cruise',position_ecef_m:[i*1000,0,36000]}));
 const {scene}=lodHarness(objects,20000);
 scene.updateLod(null);
 assert.equal(scene.stats.labels,2);
 assert.ok(scene.items.get('1').labelSlot>0);
});
test('an existing UAM name survives small zoom reversals at the overview boundary',()=>{
 const uam={...entity,entity_id:'u1',kind:'uam',name:'UAM0001',flight_phase:'cruise',position_ecef_m:[0,0,36000]};
 const {scene,camera}=lodHarness([uam],390000);
 scene.updateLod(null,1000);const first=scene.items.get('u1').label;
 assert.ok(first);
 camera.positionCartographic.height=410000;scene.updateLod(null,1100);
 assert.equal(scene.items.get('u1').label,first,'the exit band retains the same Cesium label');
 camera.positionCartographic.height=390000;scene.updateLod(null,1200);
 assert.equal(scene.items.get('u1').label,first);
 camera.positionCartographic.height=430000;scene.updateLod(null,1300);
 assert.equal(scene.items.get('u1').label,null,'a real zoom-out still releases the name');
 camera.positionCartographic.height=410000;scene.updateLod(null,1400);
 assert.equal(scene.items.get('u1').label,null,'re-entry waits for the closer threshold');
 camera.positionCartographic.height=390000;scene.updateLod(null,1500);
 assert.ok(scene.items.get('u1').label);
});

test('LOD automatically retries a retained GPU-failed model without a layer toggle',async()=>{
 const {scene}=lodHarness([{...entity,position_ecef_m:[0,0,1000]}],1000);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:100}]});
 let calls=0,fail;
 scene.C.Axis={X:0,Y:1};scene.C.Model={fromGltfAsync:async()=>{
  calls++;return {ready:true,destroy(){},errorEvent:{addEventListener(fn){fail=fn;return ()=>{};}}};
 }};
 scene.matrix=()=>({});scene.loadModel=EntityScene.prototype.loadModel.bind(scene);
 scene.updateLod(null,0);await new Promise(resolve=>setTimeout(resolve,0));
 const item=scene.items.get('a');assert.equal(calls,1);fail();assert.equal(item.failed,true);
 item.modelRetryAt=0;scene.updateLod(null,1000);await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(calls,2,'normal LOD must reach cooldown retry even when a failed model object exists');
 assert.equal(item.failed,false);assert.equal(item.model.show,true);scene.destroy();
});

test('an opening overview gives priority to visible aircraft and terrain, then warms only types still in the day',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}});
 const warmed=[];
 scene.deferAnchors=()=>true;
 scene.warmAsset=id=>warmed.push(id);
 scene.setAssets({assets:['joby_s4','kp2a'].map(asset_id=>({asset_id,uri:'/visual-assets/'+asset_id+'.glb',size_m:8}))});
 const fleet=['joby_s4','kp2a'].map((id,i)=>({...entity,entity_id:'uam-'+i,kind:'uam',source:'scenario',visual_asset_id:id}));
 scene.replace({sequence:1,state_time:1,entities:fleet});
 assert.equal(scene.items.size,2,'the live fleet is published without waiting for the background warm-up');
 scene.settleWarmAssets(1);
 assert.deepEqual(warmed,[]);
 scene.replace({sequence:2,state_time:2,entities:[fleet[0]]});
 scene.deferAnchors=()=>false;
 scene.settleWarmAssets(2);
 scene.settleWarmAssets(3);
 assert.deepEqual(warmed,['joby_s4']);
 scene.destroy();
});

test('a scenario airframe is prepared once when the day first shows it, drawn out of sight and then kept',async()=>{
 const loads=[],models=[];
 const engine={...C,Axis:{X:0,Y:1},Matrix4:{fromTranslation:t=>({t})},Cartographic:{fromCartesian:()=>({longitude:1,latitude:2,height:0}),toCartesian:c=>({...c})},
  Model:{fromGltfAsync:async value=>{loads.push(value);const model={destroy(){},show:true,ready:true,errorEvent:{addEventListener(){}}};models.push(model);return model;}}};
 const uam=new Collection();
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),camera:{positionWC:{x:0,y:0,z:7e6},directionWC:{x:0,y:0,z:-1},positionCartographic:{height:120000}},globe:{getHeight:()=>40}}});
 scene.layers.uam.models=uam;
 scene.setAssets({assets:[{asset_id:'joby_s4',uri:'/visual-assets/joby.glb',size_m:8,flight_visual:{uri:'/visual-assets/joby_flight.glb',size_m:8,rotors:{nodes:[]}}},
  {asset_id:'a320',uri:'/visual-assets/a320.glb',size_m:38}]});
 const fleet=Array.from({length:6},(_,i)=>({...entity,entity_id:`uam-${i}`,kind:'uam',source:'scenario',visual_asset_id:'joby_s4',flight_phase:'parked'}));
 scene.replace({sequence:1,state_time:1,entities:[...fleet,{...entity,entity_id:'live-1',kind:'aircraft',source:'opensky',visual_asset_id:'a320'}]});
 for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(loads.length,1,'one anchor for six parked aircraft of the same airframe, none for live traffic');
 assert.equal(loads[0].url,'/visual-assets/joby_flight.glb','the articulated flight model, the one they will fly as');
 assert.equal(loads[0].id,'warm:joby_s4');
 assert.equal(loads[0].modelMatrix.t.height,40-200,'drawn under the ground, where the terrain hides it');
 const anchor=models[0];anchor.destroy=()=>{anchor.destroyed=true;};
 assert.equal(uam.values.includes(anchor),true);assert.equal(anchor.show,true,'drawn for a moment so its programs compile');
 scene.updatePositions(performance.now()+1000);
 assert.equal(anchor.show,false,'then hidden, but kept: buffers, textures and programs stay resident');
 assert.equal(uam.values.includes(anchor),false,'outside the rendered collection, where it costs no frame anything');
 scene.replace({sequence:2,state_time:2,entities:fleet});
 scene.trimModels(performance.now()+60000);
 assert.equal(scene.warmed.get('joby_s4').model,anchor);
 assert.ok(!anchor.destroyed,'a trim of unused aircraft models leaves the anchor alone');
 assert.equal(loads.length,1,'the next snapshot does not ask again');
 scene.destroy();assert.equal(anchor.destroyed,true);
});

test('an anchor whose file fails inside a frame is taken away before the next frame, never within its own update',async()=>{
 // The engine reports the failure in the middle of the update and then goes on with what the model owns.
 const model={ready:false,show:true,destroy(){this.destroyed=true;},errorEvent:{addEventListener(fn){model.fail=fn;return()=>{model.fail=null;};}},
  update(){this.fail?.();if(this.destroyed)throw new TypeError('the map is not drawn again');}};
 const engine={...C,Axis:{X:0,Y:1},Matrix4:{fromTranslation:t=>({t})},Model:{fromGltfAsync:async()=>model}};
 const uam=new class extends Collection {remove(item){super.remove(item);item.destroy();}}();
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),camera:{positionWC:{x:0,y:0,z:7e6},directionWC:{x:0,y:0,z:-1}}}});
 scene.layers.uam.models=uam;
 scene.setAssets({assets:[{asset_id:'joby_s4',uri:'/visual-assets/joby.glb',size_m:8}]});
 scene.replace({sequence:1,state_time:1,entities:[{...entity,entity_id:'uam-1',kind:'uam',source:'scenario',visual_asset_id:'joby_s4',flight_phase:'parked'}]});
 for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));
 const entry=scene.warmed.get('joby_s4');assert.equal(entry.model,model);
 assert.doesNotThrow(()=>model.update());
 assert.ok(!model.destroyed);assert.deepEqual(uam.values,[model]);
 scene.rigs=new Map([['joby_s4',{...entry,uri:'/rig.glb',scale:1}]]);
 assert.equal(scene.takeWarmAsset('joby_s4',{uri:'/rig.glb',scale:1}),null,'nor does the aircraft picked in that moment inherit it');
 scene.rigs=null;scene.updatePositions(performance.now());
 assert.equal(model.destroyed,true);assert.deepEqual(uam.values,[]);assert.equal(entry.model,null);assert.equal(entry.pending,false);
 scene.destroy();
});


// A UAM name floated over the buildings in front of it and was drawn at any
// range; the operator asked for the city to hide it and for a distance limit.
test('a UAM name is hidden by what is in front of it and past a few kilometres, unless selected',()=>{
 const near={...entity,entity_id:'u1',kind:'uam',name:'UAM1',position_ecef_m:[0,0,1000]};
 const far={...entity,entity_id:'u2',kind:'uam',name:'UAM2',position_ecef_m:[0,300,UAM_LABEL_FAR_M+500]};
 const {scene}=lodHarness([near,far],300);
 assert.equal(uamLabelRange(300),UAM_LABEL_FAR_M,'a street-level view names a few kilometres');
 assert.equal(uamLabelRange(20000),60000,'a view from twenty kilometres up names the city');
 scene.updateLod(null);
 const one=scene.items.get('u1'),two=scene.items.get('u2');
 assert.equal(one.label.disableDepthTestDistance,Infinity,'whole-label occlusion replaces partial glyph clipping');
 assert.ok(UAM_LABEL_DEPTH_M>0 && UAM_LABEL_DEPTH_M<1000,'only close up does the name sit on top of everything');
 assert.equal(two.label,null,'no name past the label range');
 scene.updateLod('u2');
 assert.equal(two.label.disableDepthTestDistance,Infinity,'the selected one keeps its name at any range, over anything');
 assert.equal(one.label.disableDepthTestDistance,Infinity);
});

// The operator saw every cabin class drawn at the same size on a deck. The
// scheduled day draws one shared flight rig, and all four airframes declared
// the same 8.123 m extent for it, so an eight-seater was the size of a
// two-seater and narrower than a four-seater. The rig is now scaled to the
// size each airframe's metadata gives its class.
test('the shared flight rig is scaled to its cabin class; an acquired model is drawn as authored',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async value=>{loads.push(value);return {destroy(){},errorEvent:{addEventListener(){}}};}}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection()}});scene.matrix=()=>({});
 scene.setAssets({assets:[
   {asset_id:'small',uri:'/visual-assets/small.glb',size_m:10.7,
    flight_visual:{uri:'/visual-assets/small_rig.glb',size_m:7,measured_m:7.352,rotors:{nodes:[]}}},
   {asset_id:'large',uri:'/visual-assets/large.glb',size_m:1.42,
    flight_visual:{uri:'/visual-assets/large_rig.glb',size_m:11.2,measured_m:7.352,rotors:{nodes:[]}}},
   {asset_id:'unmeasured',uri:'/visual-assets/other.glb',size_m:9,
    flight_visual:{uri:'/visual-assets/other_rig.glb',size_m:9,rotors:{nodes:[]}}}]});
 // A two-seat rig is drawn a little under the file, an eight-seat rig half as
 // big again: what the operator judges an aircraft by is its size on the deck.
 assert.ok(Math.abs(scene.scaleOf('small',true)-7/7.352)<1e-9);
 assert.ok(Math.abs(scene.scaleOf('large',true)-11.2/7.352)<1e-9);
 assert.ok(scene.scaleOf('large',true)>scene.scaleOf('small',true)*1.5,'the bigger cabin is visibly the bigger aircraft');
 assert.equal(scene.scaleOf('unmeasured',true),1,'a rig that never said what it measures is not guessed at');
 assert.equal(scene.scaleOf('small'),1,'the acquired library model keeps its documented size');
 assert.equal(scene.scaleOf('large'),1);
 // And the size the scene reasons about matches what it draws.
 assert.equal(scene.sizeOf('large',true),11.2);assert.equal(scene.sizeOf('large'),1.42);
 scene.replace({sequence:1,state_time:1,entities:[{...entity,entity_id:'b',kind:'uam',source:'scenario',visual_asset_id:'large'}]});
 const item=scene.items.get('b');item.lod='model';await scene.loadModel(item);
 const drawn=loads.at(-1);
 assert.equal(drawn.url,'/visual-assets/large_rig.glb');
 assert.ok(Math.abs(drawn.scale-11.2/7.352)<1e-9,'the model is loaded at the class scale, not at 1');
 assert.equal(drawn.scale,drawn.maximumScale);
 scene.destroy();
});

test('an explicit span still overrides the authored class size, and clearing it restores the class',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/a.glb',size_m:1.42,
   flight_visual:{uri:'/visual-assets/rig.glb',size_m:11.2,measured_m:7.352,rotors:{nodes:[]}}}]});
 scene.setModelSpans({plane:14.704});
 assert.equal(scene.scaleOf('plane',true),2,'a pushed span is measured against the rig it is drawn from');
 assert.equal(scene.sizeOf('plane',true),14.704);
 scene.setModelSpans({});
 assert.ok(Math.abs(scene.scaleOf('plane',true)-11.2/7.352)<1e-9);
 scene.destroy();
});
test('fleet per-rotor readings bracket display time rather than jumping to the latest packet',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}}),calls=[];
 const readings=[20,140].map(speed=>({airframe:'vtol-front-tiltrotor',rotors:{Prop_FL_actuator:{speed_radps:speed,tilt_actual_rad:0}}}));
 readings.forEach((r,i)=>scene.replace({sequence:i+1,state_time:i+1,entities:[{...entity,kind:'uam',source:'scenario',actuator_observation:r}]}));
 const item=scene.items.get('a');Object.assign(item,{rotorSpec:{},model:{ready:true},rotorsChecked:true,
   rotors:{advance(...args){calls.push(args);}},selected:true});
 scene.samples.renderTime=()=>1.25;scene.spinRotors(item,1000);
 assert.deepEqual(calls[0].slice(4),[readings[0],readings[1],.25]);
 item.model=null;scene.destroy();
});

test('a physical motor update between navigation fixes reaches the current display sample',()=>{
 const scene=new EntityScene(C,{scene:{primitives:new Collection()}});
 const fix={time:10,observation_time:10,clock:'physical',context:'vehicle',position_ecef_m:[1,2,3]};
 const readings=[20,60].map(speed=>({rotors:{Prop_FL_actuator:{speed_radps:speed}}}));
 readings.forEach((observation,i)=>scene.replace({sequence:i+1,state_time:i+1,entities:[{...entity,kind:'uam',source:'physical_uam',
   display_observation:fix,actuator_observation:observation}]}));
 assert.equal(scene.samples.entries.get('a').count,1);
 assert.equal(scene.samples.telemetryAt('a',10,{}).actuator_observation,readings[1]);
 scene.destroy();
});

// The map tells the scene when its camera follows an aircraft; the name
// occlusion check slows down then, except for a name that has just appeared.
test('the follow flag reaches the name occlusion check, and every new name is announced to it',()=>{
 const e={...entity,entity_id:'scenario:UAM45',source:'scenario',kind:'uam',flight_phase:'hold',position_ecef_m:[0,0,36000]};
 const {scene}=lodHarness([e],20000);
 assert.equal(scene.cameraFollowing,false);
 scene.cameraFollowing=true;assert.equal(scene.labelOcclusion.following,true);assert.equal(scene.cameraFollowing,true);
 scene.updateLod(e.entity_id);
 const label=scene.items.get(e.entity_id).label;assert.ok(label);
 assert.equal(scene.labelOcclusion.added,1,'a new name');
 scene.updateLod(e.entity_id);assert.equal(scene.items.get(e.entity_id).label,label);
 assert.equal(scene.labelOcclusion.added,1,'the same name kept');
 scene.setDisplayOptions('uam',{labels:false,status:false});scene.updateLod(e.entity_id);
 scene.setDisplayOptions('uam',{labels:true,status:true});scene.updateLod(e.entity_id);
 assert.equal(scene.labelOcclusion.added,2,'a name made again is new again');
 scene.cameraFollowing=false;assert.equal(scene.labelOcclusion.following,false);
 const bare=Object.create(EntityScene.prototype);bare.cameraFollowing=true;assert.equal(bare.cameraFollowing,false,'a scene without the check ignores the flag');
});

test('resident KP2A crosses 48px and 160px without a blank, repeated downloads or losing its pose',async()=>{
 const loads=[];
 const engine={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async({url})=>{
   loads.push(url);
   if(url.endsWith('fleet.glb')&&loads.length>3)throw Error('bad fleet asset');
   return {url,ready:url.endsWith('fleet.glb')||loads.length>3,show:false,destroy(){},
     readyEvent:{addEventListener(fn){this.fire=fn;return()=>{};}},
     texturesReadyEvent:{addEventListener(fn){this.fire=fn;return()=>{};}},
     errorEvent:{addEventListener(){return()=>{};}}};
 }}};
 const scene=new EntityScene(engine,{scene:{primitives:new Collection(),requestRender(){}}});
 scene.matrix=()=>({});scene.warmAsset=()=>{};
 const outside={nodes:[]},full={nodes:[]};
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/base.glb',flight_visual:{
   uri:'/visual-assets/full.glb',distant_uri:'/visual-assets/light.glb',compact_uri:'/visual-assets/fleet.glb',
   distant_rotors:outside,rotors:full,landing_gear:{legs:[]}}}]});
 scene.replace({sequence:1,state_time:1,entities:['a','b','c'].map(id=>({...entity,entity_id:id,kind:'uam',source:'scenario'}))});
 const [a,b,c]=['a','b','c'].map(id=>scene.items.get(id));
 for(const item of [a,b,c]){item.lod='model';item.pixels=47;}
 await scene.loadModel(a);
 assert.equal(a.model.url,'/visual-assets/fleet.glb');
 assert.equal(a.rotorSpec,outside);
 const angles={angle:2.4};a.rotors={displayAngles:()=>angles,detach(){}};a.spunAt=81;
 const staged=[];
 scene.attachRotors=target=>{assert.ok(target.model.ready);staged.push(target.rotorSpec);};
 for(const boundary of [48,160]){
   const before=a.model;
   for(let i=0;i<24;i++){
     a.pixels=boundary-(i%2);
     await scene.upgradeForSize(a);
     if(i===4){
       assert.ok(a.upgrade);assert.equal(scene.detailedSlotCount(),boundary===48?0:1);
       a.upgrade.model.ready=true;a.upgrade.model.readyEvent.fire();scene.promoteDetailedModels();
       assert.deepEqual(staged,boundary===48?[outside]:[outside,full],'prepare exposure before revealing the model');
       assert.equal(a.model,before);assert.equal(a.model.show,true);
       a.upgrade.model.texturesReadyEvent.fire();
     }
     scene.promoteDetailedModels();
     assert.equal(a.model.show,true);
     if(i<4)assert.equal(a.model,before);
     else assert.notEqual(a.model,before);
   }
   assert.equal(a.rotorSpec,boundary===48?outside:full);
   assert.equal(Boolean(a.gearSpec),boundary===160);
   assert.equal(a.rotorAngles,angles);assert.equal(a.spunAt,81);
 }
 assert.deepEqual(loads.map(url=>url.split('/').pop()),['fleet.glb','light.glb','full.glb']);
 await scene.loadModel(b);assert.equal(b.failed,true);
 await scene.loadModel(b);assert.equal(b.model.url,'/visual-assets/light.glb');
 c.selected=true;await scene.loadModel(c);assert.equal(c.model.url,'/visual-assets/full.glb','the rig of the first is on the map');
 scene.destroy();
});

test('following a close UAM leaves its airframe clear, with nameplates restored on pullback, release and model failure',()=>{
 const {scene,camera}=lodHarness([{...entity,kind:'uam',flight_phase:'takeoff',position_ecef_m:[0,0,20]}],100);
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:12}]});
 const item=scene.items.get('a');
 item.model={ready:true,boundingSphere:{radius:6,center:{x:0,y:0,z:20}}};
 const look=tracking=>scene.updateLod('a',performance.now(),{tracking});
 look(false);assert.ok(item.label,'the chosen vehicle is identifiable before tracking');
 look(true);assert.equal(item.lod,'model');assert.ok(!item.label,'the dashboard already identifies it');
 camera.positionWC.z=-180;look(true);assert.ok(item.label,'identify at city scale');
 camera.positionWC.z=0;look(true);assert.ok(!item.label);
 look(false);assert.ok(item.label);
 item.failed=true;look(true);assert.ok(item.label,'keep the fallback symbol legible');
});

test('a tracked fleet aircraft on a short display keeps the plate off the cabin until pullback',()=>{
 const {scene,camera}=lodHarness([{...entity,kind:'uam',source:'scenario',flight_phase:'gate_out',position_ecef_m:[0,0,15]}],100);
 scene.operationsView=true;
 Object.assign(scene.viewer.canvas,{clientWidth:568,clientHeight:268});
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:12}]});
 const item=scene.items.get('a');
 item.model={ready:true,boundingSphere:{radius:6,center:{x:0,y:0,z:15}}};
 scene.updateLod('a',0);assert.ok(item.label);
 scene.updateLod('a',100,{tracking:true});
 assert.ok(item.pixels>100 && item.pixels<120);
 assert.ok(!item.label);
 camera.positionWC.z=-24;
 scene.updateLod('a',200,{tracking:true});assert.ok(item.label);
});

test('an operations deck reuses a prepared rig below the normal 32px threshold, without adding model requests',()=>{
 const {scene,camera}=lodHarness([{...entity,kind:'uam',source:'scenario',flight_phase:'parked',position_ecef_m:[0,0,500]}],500);
 scene.operationsView=true;
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:20}]});
 const loads=[];scene.loadModel=item=>loads.push(item);
 scene.updateLod(null,0);
 const item=scene.items.get('a');
 assert.equal(item.lod,'billboard');
 item.model={ready:true,show:false};item.modelAttached=false;
 scene.updateLod(null,100);
 assert.equal(item.lod,'model');
 scene.drainModelPromotions();
 assert.equal(item.model.show,true);
 assert.equal(item.point.show,false);
 assert.deepEqual(loads,[]);
 camera.positionWC.z=-500;
 scene.updateLod(null,250);
 assert.equal(item.lod,'billboard','a small ready rig returns to the batched layer');
});
test('a distant stand clears the route while moving, selected and pilot aircraft stay pickable',()=>{
 const distant={...entity,kind:'uam',source:'scenario',flight_phase:'parked',position_ecef_m:[0,0,10000]};
 const {scene}=lodHarness([distant,{...distant,entity_id:'b',flight_phase:'cruise',position_ecef_m:[1000,0,10000]}],10000);
 scene.operationsView=true;
 scene.setAssets({assets:[{asset_id:'plane',uri:'/visual-assets/plane.glb',size_m:20}]});
 scene.createCanvas=()=>({getContext:()=>({clearRect(){},beginPath(){},moveTo(){},lineTo(){},closePath(){},fill(){},stroke(){}})});
 scene.updateLod(null,100);
 const a=scene.items.get('a'),b=scene.items.get('b');
 assert.equal(a.lod,'hidden');
 assert.equal(a.point.show,false);
 assert.equal(b.billboard.show,true);
 assert.equal(b.point.show,false);
 assert.equal(b.billboard.image,scene.icon('scheduled'));
 scene.updateLod('a',200);
 assert.equal(a.lod,'model');
 a.model={ready:true};scene.applyVisibility(a,true);
 assert.equal(a.billboard.show,true);
 assert.equal(a.point.show,false);
 scene.manualDisplay={id:'a'};scene.pilotColour=color;
 scene.updateLod(null,300);
 assert.equal(a.lod,'model');
});

// The map seen whole (overview_share.js).
const overMap=(objects,height)=>{
 const made=lodHarness(objects,height);made.scene.overviewFor=overviewShare;made.scene.operationsView=true;return made;
};
const taxi=(entity_id,x,y=0,flight_phase='cruise')=>({...entity,entity_id,name:entity_id,kind:'uam',source:'scenario',flight_phase,position_ecef_m:[x,y,14000]});
const namesIn=scene=>[...scene.items.values()].filter(item=>item.label).map(item=>item.entity.entity_id).sort();

test('from the overview only the aircraft that is followed, looked up or pointed at says its name',()=>{
 const {scene,camera}=overMap([taxi('one',-5000),taxi('two',0),taxi('three',5000)],14000);
 scene.updateLod(null,1000);assert.deepEqual(namesIn(scene),[]);
 scene.updateLod('two',1300);assert.deepEqual(namesIn(scene),['two']);
 scene.setHovered('three');assert.equal(scene.needsLod,true,'at once, not with the next round');
 scene.updateLod('two',1600);assert.deepEqual(namesIn(scene),['three','two']);
 scene.updateLabelFades(1890);scene.setHovered(null);scene.updateLod(null,1900);scene.updateLabelFades(1910);
 assert.ok(namesIn(scene).length>0,'they go as softly as they came');
 scene.updateLabelFades(5000);assert.deepEqual(namesIn(scene),[]);
 camera.positionCartographic.height=2400;for(const item of scene.items.values()){item.position.x*=.3;item.position.z=4000;}
 scene.refreshPosition=()=>{};
 scene.updateLod(null,6000);assert.deepEqual(namesIn(scene),['one','three','two'],'near the city every one in the air is named');
});

test('a name that is wanted again while it goes comes back from where it was',()=>{
 const {scene}=overMap([taxi('one',0)],14000);
 scene.updateLod('one',1000);scene.updateLabelFades(3000);
 const item=scene.items.get('one'),label=item.label;
 scene.updateLod(null,3000);scene.updateLabelFades(3080);
 const left=item.labelAlpha;assert.ok(left>0&&left<1);
 scene.updateLod('one',3090);scene.updateLabelFades(3090);
 assert.equal(item.label,label);assert.ok(Math.abs(item.labelAlpha-left)<.25);
 scene.updateLabelFades(4000);assert.equal(item.labelAlpha,1);
});

test('what stands on a deck adds no point to the light of its vertiport from the overview',()=>{
 const {scene,camera}=overMap([taxi('parked',-3000,0,'parked'),taxi('taxiing',0,0,'taxi_out'),taxi('flying',3000,0,'cruise'),taxi('landing',5000,0,'landing')],14000);
 const seen=()=>[...scene.items.values()].filter(item=>item.lod!=='hidden').map(item=>item.entity.entity_id).sort();
 scene.updateLod(null,1000);assert.deepEqual(seen(),['flying','landing']);
 scene.updateLod('parked',1300);assert.deepEqual(seen(),['flying','landing','parked'],'but the one that is looked for');
 camera.positionCartographic.height=2400;scene.updateLod(null,1600);
 assert.deepEqual(seen(),['flying','landing','parked','taxiing']);
});

test('no aircraft writes its name over that of a vertiport',()=>{
 const {scene}=overMap([taxi('one',0)],3000);
 scene.layers.uam.labels.measure=()=>({width:120,height:22});
 scene.updateLod(null,1000);const free={...scene.labelBounds[0]};
 scene.namesTaken=()=>[{x:(free.left+free.right)/2,y:(free.top+free.bottom)/2,w:140,h:30}];
 scene.updateLod(null,1400);
 const [port,plate]=scene.labelBounds;
 if(plate)assert.ok(plate.right<=port.left||plate.left>=port.right||plate.bottom<=port.top||plate.top>=port.bottom,'beside it');
 else assert.deepEqual(namesIn(scene),[],'or not at all');
});

test('the drop an air taxi is from high up tells what it does',()=>{
 const {scene}=overMap([],14000),tint=flight_phase=>scene.farTint({entity:{kind:'uam',source:'scenario',flight_phase}});
 const [rising,flying,settling]=['climb','cruise','landing'].map(tint);
 assert.equal(new Set([rising,flying,settling]).size,3);
 assert.equal(tint('takeoff'),rising);assert.equal(tint('descent'),settling);assert.equal(tint('hold'),flying);
});
