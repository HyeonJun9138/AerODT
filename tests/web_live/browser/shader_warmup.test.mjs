import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {warmUpShaders,WARM_UP_FRAMES,MODEL_FRAMES} from '../../../visualization/web/shader_warmup.js';

// Enough of Cesium to build the warm-up primitives: geometry, appearances,
// materials, a primitive collection and a scene with a render event and a pick.
function engine(){
 const C={
  Cartesian3:class{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static clone(v,r={}){return Object.assign(r,{x:v.x,y:v.y,z:v.z});}},
  Cartesian2:class{constructor(x=0,y=0){Object.assign(this,{x,y});}},
  Matrix4:class{static fromTranslation(t,r=new C.Matrix4()){r.t=t;return r;}},
  BoxGeometry:{fromDimensions:options=>({box:true,...options})},
  BoxOutlineGeometry:{fromDimensions:options=>({outline:true,...options})},
  GeometryInstance:class{constructor(options){Object.assign(this,options);}},
  Primitive:class{constructor(options){Object.assign(this,options);this.show=true;}destroy(){this.destroyed=true;}},
  PerInstanceColorAppearance:class{constructor(options){this.options=options;this.flat=options?.flat===true;}},
  MaterialAppearance:class{constructor(options){this.options=options;}},
  Material:{fromType:(type,uniforms)=>({type,uniforms})},
  ColorGeometryInstanceAttribute:{fromColor:color=>({color})},
  Color:{WHITE:{white:true},fromCssColorString:css=>({css})},
 };
 C.PerInstanceColorAppearance.VERTEX_FORMAT='position+normal';
 C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT='position';
 C.MaterialAppearance.MaterialSupport={TEXTURED:{vertexFormat:'position+normal+st'}};
 return C;
}
function sceneStub(){
 const listeners=[],picks=[],added=[];
 const scene={
  primitives:{add(p){added.push(p);return p;},remove(p){const at=added.indexOf(p);if(at>=0)added.splice(at,1);return at>=0;},get length(){return added.length;}},
  postRender:{addEventListener(fn){listeners.push(fn);return ()=>{const at=listeners.indexOf(fn);if(at>=0)listeners.splice(at,1);};}},
  pick(position,w,h){picks.push({position,w,h});return null;},
  camera:{positionWC:{x:0,y:0,z:1000},directionWC:{x:0,y:0,z:-1}},
  canvas:{clientWidth:800,clientHeight:600},
  requestRender(){scene.requested=(scene.requested??0)+1;},
 };
 return {scene,render:()=>{for(const fn of [...listeners])fn();},picks,added,listeners};
}
const canvas=()=>({width:2,height:2,getContext:()=>({fillStyle:'',fillRect(){}})});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const xyz=v=>({x:v.x,y:v.y,z:v.z});

test('the warm-up draws each appearance as its layer draws it, picks once, then takes everything away',async()=>{
 const C=engine(),{scene,render,picks,added,listeners}=sceneStub();
 const attributes=()=>({show:'shown',distanceDisplayCondition:'far'});
 const done=warmUpShaders({C,scene,createCanvas:canvas,appearances:[
  {name:'footprint',allowPicking:false,appearance:()=>new C.PerInstanceColorAppearance({translucent:false,closed:true,fragmentShaderSource:'x'})},
  {name:'corridor',appearance:()=>new C.PerInstanceColorAppearance({flat:true,translucent:true,closed:false})},
  {name:'wall',textured:true,attributes,appearance:()=>new C.MaterialAppearance({material:C.Material.fromType('Image',{image:canvas()})})},
  {name:'outline',outline:true,appearance:()=>new C.PerInstanceColorAppearance({flat:true})},
  {name:'line',geometry:({position,edge})=>({line:true,from:position,edge}),appearance:()=>new C.PerInstanceColorAppearance({})},
 ]});
 assert.equal(added.length,5,'one primitive per appearance');
 assert.ok(added.every(p=>p.asynchronous===false),'built now, not on a worker later: the point is to compile now');
 assert.ok(added.every(p=>p.geometryInstances instanceof C.GeometryInstance));
 assert.equal(added[0].allowPicking,false,'the city is never picked, and a pick colour would be a different program');
 assert.equal(added[1].allowPicking,true);
 assert.deepEqual(added[1].geometryInstances.attributes,{color:{color:C.Color.WHITE}},'a colour per instance, as the corridor has');
 assert.equal(added[1].geometryInstances.geometry.vertexFormat,'position','a flat colour wants positions only, as the corridor is built');
 assert.equal(added[0].geometryInstances.geometry.vertexFormat,'position+normal','a lit colour wants normals');
 assert.equal(added[2].geometryInstances.geometry.vertexFormat,'position+normal+st','a textured material wants texture coordinates');
 assert.deepEqual(added[2].geometryInstances.attributes,{show:'shown',distanceDisplayCondition:'far'},'the batch attributes the Entity API gives a material');
 assert.equal(added[3].geometryInstances.geometry.outline,true,'an outline is lines, not faces');
 assert.equal(added[4].geometryInstances.geometry.line,true,'a layer can hand over its own geometry');
 assert.deepEqual(xyz(added[4].geometryInstances.geometry.from),{x:0,y:0,z:0},'a layer geometry is built around the origin...');
 assert.deepEqual(xyz(added[4].modelMatrix.t),{x:0,y:0,z:800},'...and placed ahead of the camera like the boxes, so the views carry it along');
 assert.deepEqual(xyz(added[0].modelMatrix.t),{x:0,y:0,z:800},'the boxes stand 200 m ahead of the camera');
 assert.ok(added.every(p=>p.geometryInstances.modelMatrix===undefined),'the matrix belongs to the primitive: an instance matrix would be baked into world positions and the views could not carry the box along');
 assert.equal(picks.length,0);
 for(let frame=0;frame<WARM_UP_FRAMES;frame++)render();
 assert.equal(picks.length,0,'the boxes are drawn first');
 for(let frame=0;frame<WARM_UP_FRAMES;frame++)render();
 assert.equal(picks.length,1,'the pick pass compiles its own variants of every program');
 assert.deepEqual([picks[0].position.x,picks[0].position.y],[400,300]);
 assert.deepEqual([picks[0].w,picks[0].h],[800,600],'the whole screen, so every pick variant in view is compiled');
 const result=await done;
 assert.equal(added.length,0,'nothing is left on the map');
 assert.equal(listeners.length,0,'the render hook is gone');
 assert.equal(result.primitives,5);assert.equal(result.picked,true);assert.equal(result.picks,1);assert.ok(result.frames>=2*WARM_UP_FRAMES);
});

test('intermediate pick passes warm the full window without copying its colours, final and public picks still read',async()=>{
 for(const kind of ['pinned','exception','other version','webgl1','sealed','custom']){
  const C=engine(),{scene,render}=sceneStub(),draws=[],reads=[];
  C.VERSION=kind==='other version'?'1.144.0':'1.143.0';
  C.Cartesian3.fromDegrees=(longitude,latitude,height)=>({longitude,latitude,height});
  Object.assign(scene.camera,{upWC:{x:0,y:1,z:0},setView(){}});
  scene.context={webgl2:kind!=='webgl1'};
  const read=()=>{reads.push(draws.length);return ['hit'];};
  const fb=Object.create({end:read});
  if(kind==='sealed')Object.preventExtensions(fb);
  if(kind==='custom')fb.end=read;
  scene.defaultView={pickFramebuffer:fb};
  scene.pick=(_,w,h)=>{
   draws.push([w,h]);
   if(kind==='exception'&&draws.length===1)throw Error('pick interrupted');
   return fb.end()[0];
  };
  const done=warmUpShaders({C,scene,createCanvas:canvas,
    appearances:[{name:'box',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}],
    views:[{longitude:126.98,latitude:37.57,height:60000},{longitude:126.98,latitude:37.57,height:12000}]});
  for(let i=0;i<4*WARM_UP_FRAMES;i++){
   render();
   assert.equal(fb.end,read,kind);assert.equal(Object.hasOwn(fb,'end'),kind==='custom');
  }
  const result=await done;
  assert.deepEqual(draws,[[800,600],[800,600],[800,600]]);
  assert.equal(result.picks,kind==='exception'?2:3);
  assert.equal(scene.pick(null,3,3),'hit');
  assert.deepEqual(reads,kind==='pinned'||kind==='exception'?[3,4]:[1,2,3,4],kind);
 }
});

test('the map reports only completed warm-up passes and a deadline cannot claim the last pass',async()=>{
 for (const expire of [false,true]) {
  const C=engine(),{scene,render}=sceneStub(),steps=[];
  C.Cartesian3.fromDegrees=(longitude,latitude,height)=>({longitude,latitude,height});
  Object.assign(scene.camera,{upWC:{x:0,y:1,z:0},setView(){}});
  let stop;
  const done=warmUpShaders({C,scene,createCanvas:canvas,
   views:[{longitude:126.98,latitude:37.57,height:60000},{longitude:126.98,latitude:37.57,height:12000}],
   appearances:[{name:'a',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}],
   setTimer:fn=>{stop=fn;return 1;},clearTimer:()=>{},onPass:(ready,total)=>steps.push([ready,total])});
  assert.deepEqual(steps,[[0,4]]);
  render(); assert.equal(steps.length,1);
  render(); assert.deepEqual(steps.at(-1),[1,4]);
  if(expire)stop();
  else for(let i=0;i<3*WARM_UP_FRAMES;i++)render();
  await done;
  assert.deepEqual(steps,expire?[[0,4],[1,4]]:[[0,4],[1,4],[2,4],[3,4],[4,4]]);
 }
});

test('the city views are visited with the boxes carried along, each is picked, and the camera is put back',async()=>{
 const C=engine(),{scene,render,picks,added}=sceneStub();
 C.Cartesian3.fromDegrees=(longitude,latitude,height)=>({longitude,latitude,height});
 const views=[];
 Object.assign(scene.camera,{upWC:{x:0,y:1,z:0},setView(view){views.push(view);scene.camera.positionWC={x:views.length*1000,y:0,z:1000};}});
 const done=warmUpShaders({C,scene,createCanvas:canvas,views:[{longitude:126.98,latitude:37.57,height:60000,pitch:-35},{longitude:126.98,latitude:37.57,height:12000,pitch:-50}],
  appearances:[{name:'corridor',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}]});
 const box=added[0];
 assert.equal(views.length,0,'the boxes are drawn where the camera is first');
 render();render();
 assert.equal(views.length,1,'then the first view is set');
 assert.equal(views[0].destination.height,60000);assert.ok(Math.abs(views[0].orientation.pitch+35*Math.PI/180)<1e-9);
 assert.deepEqual(xyz(box.modelMatrix.t),{x:1000,y:0,z:800},'and the box is moved to sit ahead of the camera there');
 render();render();
 assert.equal(picks.length,1,'what stands on the map at that view is picked, so its pick variants compile');
 assert.equal(views.length,2,'the second view follows');
 assert.equal(views[1].destination.height,12000);
 assert.deepEqual(xyz(box.modelMatrix.t),{x:2000,y:0,z:800});
 render();render();
 assert.equal(picks.length,2);
 assert.equal(views.length,3,'then the camera is put back where it was');
 assert.deepEqual(views[2].orientation.direction,{x:0,y:0,z:-1});assert.deepEqual(views[2].destination,{x:0,y:0,z:1000});
 render();render();
 assert.equal(picks.length,3,'and the boxes are picked last');
 const result=await done;
 assert.equal(result.views,2);assert.equal(result.picks,3);assert.equal(added.length,0);
});

test('models are loaded first, carried through the views once they are ready, and released with the boxes',async()=>{
 const C=engine(),{scene,render,picks,added}=sceneStub();
 C.Cartesian3.fromDegrees=(longitude,latitude,height)=>({longitude,latitude,height});
 const views=[];
 Object.assign(scene.camera,{upWC:{x:0,y:1,z:0},setView(view){views.push(view);}});
 const loads=[],ready=[],facilityShader={uniforms:{}};
 C.Model={fromGltfAsync:async options=>{loads.push(options);const model={options,show:true,ready:false,readyEvent:{addEventListener(fn){ready.push(()=>{model.ready=true;fn();});}},destroy(){model.destroyed=true;}};return model;}};
 const done=warmUpShaders({C,scene,createCanvas:canvas,views:[{longitude:126.98,latitude:37.57,height:12000,pitch:-50}],
  appearances:[{name:'corridor',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}],
  models:[{name:'charger',url:'/visual-assets/charger.glb',color:'faded',customShader:facilityShader},{name:'shelter',url:'/visual-assets/shelter.glb'}]});
 await settle();await settle();
 assert.equal(loads.length,2);assert.equal(loads[0].color,'faded');assert.equal(loads[0].show,true);
 assert.equal(loads[0].customShader,facilityShader);
 assert.equal(loads[1].customShader,undefined);
 assert.deepEqual(loads[0].environmentMapOptions,{enabled:false},'the same lighting variant as the facility models: no rendered environment map');
 assert.equal(added.length,3,'the models stand beside the box');
 render();render();render();render();
 assert.equal(views.length,0,'no view is visited until the models have something to draw');
 for(const fire of ready)fire();
 render();
 assert.equal(views.length,1,'ready models: the city view is visited with them');
 assert.ok(added[1].modelMatrix,'the models are carried along');
 render();render();
 assert.equal(picks.length,1);
 assert.equal(views.length,2,'the camera is put back');
 for(let frame=0;frame<MODEL_FRAMES-1;frame++)render();
 assert.equal(picks.length,1,'models are given the frames their environment maps take');
 render();
 assert.equal(picks.length,2);
 const result=await done;
 assert.equal(result.models,2);assert.equal(result.picks,2);assert.equal(added.length,0);
});

test('point and billboard collections are built as the layers keep them, placed like the boxes, and taken away',async()=>{
 const C=engine(),{scene,render,picks,added}=sceneStub();
 C.Cartesian3.fromDegrees=(longitude,latitude,height)=>({longitude,latitude,height});
 Object.assign(scene.camera,{upWC:{x:0,y:1,z:0},setView(){scene.camera.positionWC={x:1000,y:0,z:1000};}});
 const built=[];
 const done=warmUpShaders({C,scene,createCanvas:canvas,views:[{longitude:126.98,latitude:37.57,height:12000,pitch:-50}],
  appearances:[{name:'corridor',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}],
  collections:[{name:'points',collection:({edge})=>{const points={points:true,edge};built.push(points);return points;}},
   {name:'broken',collection:()=>{throw new Error('no such collection');}},
   {name:'empty',collection:()=>null}]});
 assert.equal(added.length,2,'the box and the one collection that could be built');
 assert.equal(built[0].edge,10,'sized like the boxes');
 assert.deepEqual(xyz(built[0].modelMatrix.t),{x:0,y:0,z:800},'placed ahead of the camera like the boxes');
 render();render();
 assert.deepEqual(xyz(built[0].modelMatrix.t),{x:1000,y:0,z:800},'and carried to the city view');
 render();render();render();render();
 const result=await done;
 assert.equal(result.primitives,1);assert.equal(result.collections,1);assert.deepEqual(result.failed,['broken','empty']);
 assert.ok(picks.length>=1);assert.equal(added.length,0,'nothing is left on the map');
});

test('one appearance that cannot be built does not stop the others, and a scene that never renders still settles',async()=>{
 const C=engine(),{scene,added}=sceneStub();
 let timers=[];
 const done=warmUpShaders({C,scene,createCanvas:canvas,timeoutMs:5,setTimer:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimer(){},
  appearances:[{name:'broken',appearance:()=>{throw new Error('no such appearance');}},
   {name:'corridor',appearance:()=>new C.PerInstanceColorAppearance({flat:true})}]});
 assert.equal(added.length,1);
 assert.equal(timers.length,1);assert.equal(timers[0].ms,5);
 timers[0].fn();
 const result=await done;
 assert.equal(result.primitives,1);assert.equal(result.picked,false);assert.deepEqual(result.failed,['broken']);
 assert.equal(added.length,0);
});

test('an engine without the classes, or a scene already destroyed, answers quietly',async()=>{
 const result=await warmUpShaders({C:{},scene:{isDestroyed:()=>true},appearances:[]});
 assert.equal(result.primitives,0);assert.equal(result.picked,false);
});

test('the page warms the map up before it grades the display and before the opening flight',()=>{
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 const warm=app.indexOf('globe.warmUpShaders('),grade=app.indexOf('displayQuality.calibrate('),entry=app.indexOf('loadingScreen.finish(');
 assert.ok(warm>0,'the app asks the globe to warm up');
 assert.ok(warm<grade&&grade<entry,'compiles land inside the loading screen, not in the cadence sample or the flight');
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 assert.match(globe,/warmUpShaders\(onPass\)\s*\{/);
 assert.match(globe,/return warmUpShaders\(\{C,scene:v\.scene,views,onPass,/);
 assert.match(globe,/footprintAppearance\(/,'the same footprint shader the city is drawn with');
 assert.match(globe,/allowPicking:false,appearance:\(\)=>footprintAppearance/,'unpicked, as the city is');
 assert.match(globe,/name:'wall-faded'/,'the faded variants an edit needs');
 assert.match(globe,/name:'pilot-deck'.*allowPicking:false.*pilotAppearance/);
 assert.match(globe,/name:'pilot-signs'.*pilotSignAppearance/);
 assert.match(globe,/name:'cable',allowPicking:false,attributes:\(\)=>\(\{color:white\(\)\}\)/,'the stand cable: unpicked, a colour per instance and nothing else');
 assert.match(globe,/vertiport_facilities\/\$\{kind\}\.glb/,'the cabinet and shelter models');
 assert.match(globe,/line\(C\.PolylineMaterialAppearance\?\.VERTEX_FORMAT\)/,'a dashed line carries the material vertex format');
});

test('flight shader warm-up uses only observed UAM rigs, deduplicated with their real scale',async()=>{
 const {flightShaderModels}=await import('../../../visualization/web/visual_asset_loader.js');
 const assets=new Map([['rig',{uri:'/original.glb',flight_visual:{uri:'/flight.glb'}}],['idle',{uri:'/idle.glb'}]]);
 const item=(source,kind='uam',asset='rig')=>({entity:{source,kind,visual_asset_id:asset}});
 const models=flightShaderModels(assets,[item('scenario'),item('scenario'),item('physical_uam'),item('live','aircraft'),item('scenario','uam','missing')],()=>2);
 assert.deepEqual(models,[{name:'flight:rig',url:'/flight.glb',scale:2,flight:true,rotors:null}]);
 assert.deepEqual(flightShaderModels(assets,[]),[],'an idle map does not load the whole aircraft library');
});

test('an aircraft is warmed with the shader it carries on the map, taken from its own file',async()=>{
 const C=engine(),{scene,render}=sceneStub(),made=[];
 C.CustomShader=class {constructor(options){Object.assign(this,options);}setUniform(){}};C.UniformType={VEC4:'vec4'};C.Cartesian4=class {};
 C.Model={fromGltfAsync:async options=>{
  options.gltfCallback?.({nodes:['r1','r1_blur','r1_blade'].map(name=>({name}))});
  const model={ready:true,url:options.url,destroy(){}};made.push(model);return model;}};
 const rotors={nodes:[{name:'r1',blur_node:'r1_blur',blade_node:'r1_blade',exposure_channel:0}]};
 const run=warmUpShaders({C,scene,models:[{url:'/light.glb',flight:true,rotors},{url:'/plain.glb',flight:true,rotors:null}],createCanvas:canvas});
 for(let i=0;i<12;i++){await settle();render();}
 await run;
 assert.ok(made.find(m=>m.url==='/light.glb').customShader?.uniforms.u_rotorExposure);
 const plain=made.find(m=>m.url==='/plain.glb').customShader,rotating=made.find(m=>m.url==='/light.glb').customShader;
 assert.ok(plain?.uniforms.u_aircraftWeather);
 assert.equal(plain.uniforms.u_rotorExposure,undefined);
 assert.equal(plain.uniforms.u_aircraftWeather.value,rotating.uniforms.u_aircraftWeather.value);
});

test('warm-up spreads synchronous material checks while a real glTF loads and the BRDF program links',async()=>{
  const C=engine(),{scene,render,added,picks}=sceneStub();
  const built=[],sources=[];
  let release=0,ready=false,loaded=0;
  C.Model={fromGltfAsync:async()=>{loaded++;return {ready:true};}};
  C._shadersBrdfLutGeneratorFS='integrateBrdf';
  C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(){return ready;}};
  scene.context={_gl:{getExtension(){return {};}},
    createViewportQuadCommand(source){sources.push(source);return {shaderProgram:{destroy(){release++;}}};}};
  scene.frameState={frameNumber:1};
  const appearances=Array.from({length:7},(_,i)=>({appearance(){
    built.push(i);return new C.PerInstanceColorAppearance({});
  }}));
  const done=warmUpShaders({C,scene,appearances,models:[{url:'/air.glb'}],appearanceBatch:2});
  assert.deepEqual(sources,['integrateBrdf']);assert.equal(added.length,2);
  await settle();assert.equal(loaded,1);assert.equal(added.length,2);
  render();assert.equal(added.length,4);render();assert.equal(added.length,6);
  assert.equal(release,0);assert.equal(picks.length,0);
  ready=true;render();await settle();
  assert.equal(release,1);assert.equal(added.length,8);
  assert.deepEqual(built,[0,1,2,3,4,5,6]);
  for(let i=0;i<WARM_UP_FRAMES+MODEL_FRAMES;i++)render();
  const result=await done;
  assert.equal(picks.length,1);assert.equal(result.primitives,7);
  assert.equal(result.models,1);assert.equal(added.length,0);assert.equal(release,1);
});

test('a stalled prelink or a closing scene releases loaded models outside the primitive collection too',async()=>{
  const C=engine(),{scene,added}=sceneStub();
  let release=0,timeout,destroyed=0;
  C.Model={fromGltfAsync:async()=>({ready:true,destroy(){destroyed++;}})};
  C._shadersBrdfLutGeneratorFS='integrateBrdf';C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(){return false;}};
  scene.context={_gl:{getExtension(){return {};}},
    createViewportQuadCommand(){return {shaderProgram:{destroy(){release++;}}};}};
  scene.frameState={frameNumber:2};
  const done=warmUpShaders({C,scene,models:[{url:'pending'}],setTimer:f=>{timeout=f;}});
  await settle();timeout();await done;await settle();
  assert.equal(destroyed,1);assert.equal(release,1);assert.equal(added.length,0);
});
