import test from 'node:test';
import assert from 'node:assert/strict';
import {CITY_ARRIVAL,CityArrival,PlaceDocuments,metresBetween,photoFadeMs,standInOf,viewedPlace} from '../../../visualization/web/city_arrival.js';
import {GroundLead} from '../../../visualization/web/camera_motion.js';
import {beginBuildingArrivals} from '../../../visualization/web/building_arrival.js';

const UNLOADED=0,LOADING=1,READY=3,FAILED=5,BASE=.8;
// As much of Cesium 1.143's skip-level traversal as the arrival leans on: blocks of photo tiles under one stand-in,
// the mark a missing tile puts on the nearest mesh above it, or the finer ones drawn for it where there is none, the
// order things are ranked and drawn in, and the uniform map of each draw.
function city({blocks=6,photos=3,version='1.143.0',metres=1500}={}){
  let now=0,frame=0;const before=[],visible=[],unloaded=[];
  const shared={u_buildingAltitudeFade:()=>BASE};
  const tileset={aerodtFarError:60,aerodtPhotoCircle:{},customShader:{uniformMap:shared},_requestedTiles:[],_selectedTiles:[],
    _updatedVisibilityFrame:0,totalMemoryUsageInBytes:0,cacheBytes:100,_statistics:{numberOfTilesWithContentReady:0,decrementLoadCounts(){}},
    tileUnload:{raiseEvent:tile=>unloaded.push(tile)},tileVisible:{addEventListener(f){visible.push(f);return ()=>{};}},
    _cache:{unloadTile(set,tile,done){tile.cacheNode=undefined;done(set,tile);}}};
  const make=(parent,far,d,url)=>{const tile=raw(parent,far,d,url);parent.children.push(tile);return tile;};
  const raw=(parent,far,d,url)=>({parent,children:[],_visible:true,_header:{extras:far?{aerodtFar:true}:undefined},_contentResource:{url},_distanceToCamera:d,_foveatedFactor:.1,
    _contentState:UNLOADED,_requestedFrame:0,_touchedFrame:0,_shouldSelect:false,cacheNode:undefined,content:null,hasRenderableContent:true,
    get contentReady(){return this._contentState===READY;},get contentAvailable(){return this._contentState===READY;},
    get contentUnloaded(){return this._contentState===UNLOADED;},get hasUnloadedRenderableContent(){return this._contentState===UNLOADED;},
    get contentFailed(){return this._contentState===FAILED;},unloadContent(){this._contentState=UNLOADED;this.content=null;}});
  const ready=tile=>{
    const map={...shared};
    tile._contentState=READY;tile.cacheNode={};tile.map=map;tileset._statistics.numberOfTilesWithContentReady++;
    tile.content={_model:{sceneGraph:{_runtimeNodes:[{runtimePrimitives:[{drawCommand:{command:{uniformMap:map}}}]}]}}};
  };
  const root={parent:null,children:[],_header:{},_contentResource:{url:'root.json'}};
  const list=Array.from({length:blocks},(_,i)=>{
    const far=make(root,true,metres+i*50,`B_${i}.b3dm?texture=far`),mesh=make(far,false,metres+i*50,`B_${i}.b3dm`);
    return {far,mesh,wanted:Array.from({length:photos},(_,k)=>make(mesh,false,metres+i*50+k,`B_${i}_${k}.b3dm`)),inView:true,refined:true};
  });
  const scene={context:{stencilBuffer:true},preUpdate:{addEventListener(f){before.push(f);return ()=>{};}}};
  const C={VERSION:version,CustomShaderTranslucencyMode:{TRANSLUCENT:2},Cesium3DTilePass:{RENDER:0,PICK:1}};
  const arrival=new CityArrival(C,scene,tileset,{clock:()=>now});
  beginBuildingArrivals(C,tileset,()=>true,()=>now);
  const shown=tile=>tileset._selectedTiles.includes(tile)?tile.map.u_buildingAltitudeFade()/BASE:0;
  // `sees`: a look at the same scene in between, of only these photos: the cockpit's external camera, which draws with
  // the scene's events taken out, or the question what lies under the pointer.
  const own=scene.preUpdate,pass=(ms=33,sees=null,kind=C.Cesium3DTilePass.RENDER)=>{
    if(!sees)now+=ms;frame++;tileset._updatedVisibilityFrame++;tileset._pass=kind;
    if(!sees)for(const f of before)f();else if(kind===C.Cesium3DTilePass.RENDER)scene.preUpdate={};
    const asked=tileset._requestedTiles=[],selected=tileset._selectedTiles=[];
    for(const {far,mesh,wanted:photos,inView,refined,coarse} of list){
      const wanted=photos.filter(tile=>tile._visible&&(!sees||sees(tile)));
      if(!inView||sees&&!wanted.length)continue;
      far._shouldSelect=mesh._shouldSelect=false;far._touchedFrame=frame;
      for(const tile of [far,mesh,...photos])tile._updatedVisibilityFrame=tileset._updatedVisibilityFrame;
      far._refines=refined;mesh._refines=refined&&!coarse;
      if(!refined){if(far.contentAvailable){far._shouldSelect=true;selected.push(far);}else far._requestedFrame=asked.push(far)&&frame;continue;}
      if(tileset.aerodtArrival?.records.size)arrival.keep(mesh);
      mesh._ancestorWithContentAvailable=far.contentAvailable?far:undefined;
      for(const tile of coarse?[mesh]:wanted){
        tile._touchedFrame=frame;
        const above=tile!==mesh&&mesh.contentAvailable?mesh:mesh._ancestorWithContentAvailable;
        if(tile.contentAvailable)selected.push(tile);
        else{
          if(above)above._shouldSelect=true;
          else if(coarse!=='alone')selected.push(...tile.children.filter(finer=>finer._visible&&finer.contentAvailable));
          if(tile.contentUnloaded){tile._requestedFrame=frame;asked.push(tile);}
        }
      }
      if(mesh._shouldSelect)selected.push(mesh);
      if(far._shouldSelect)selected.push(far);
    }
    const ranks=new Map();
    for(let i=0;i<asked.length;i++)ranks.set(asked[i],tileset.aerodtArrival?.ahead(asked[i]));
    if(kind===C.Cesium3DTilePass.RENDER)for(const tile of selected)for(const f of visible)f(tile);
    scene.preUpdate=own;
    return ranks;
  };
  return {arrival,tileset,scene,C,blocks:list,pass,ready,shown,unloaded,at:()=>now};
}

function openingCity(){
  const {arrival,tileset:t,scene,C,pass}=city();
  let options,model,destroyed=0;
  const program={},photo={},prepared=[];
  C.Pass={CESIUM_3D_TILE:5};
  C.DrawCommand=class {static shallowClone(cmd){return {...cmd};}};
  C.Resource=class {constructor(options){this.url=options.url;}};
  C.Cartesian3=class {
    static multiplyByScalar(direction,scale,point){point.x=direction.x*scale;return point;}
    static add(point,origin,result){result.x=point.x+origin.x;return result;}
  };
  C.BoundingSphere=class {constructor(center){this.center=center;}};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,shader){prepared.push(shader);return shader===photo||prepared.length===3;}};
  C.Matrix4={fromTranslation:p=>p};
  C.Model={fromB3dm:async cfg=>{
    options=cfg;
    return model={ready:true,update(frame){
      for(const material of [photo,program])frame.commandList.push({pass:5,material,shaderProgram:{},derivedCommands:{}});
    },destroy:()=>destroyed++,isDestroyed:()=>Boolean(destroyed)};
  }};
  scene.primitives={add:m=>m,remove:m=>m.destroy()};
  scene.updateDerivedCommands=draw=>{draw.derivedCommands.logDepth={command:{shaderProgram:draw.material}};};
  scene.context._gl={getExtension:()=>({})};
  Object.assign(t,{root:{content:{tileset:t}},clippingPlanes:{owner:t},clippingPolygons:{owner:t,extentsCount:7},
    imageBasedLighting:{},boundingSphere:{center:[1,2,3]},show:false});
  const original={};
  const camera={positionWC:{x:41},directionWC:{x:1}};
  const tick=(pick=false,trial=false)=>{
    const frame={camera,passes:{render:true,pick},frameNumber:10,useLogDepth:true,commandList:[original]};
    model.update(frame);
    assert.equal(frame.commandList.length,trial?2:1);
    assert.equal(frame.commandList[0],original);
    if(trial){
      const draw=frame.commandList[1];
      assert.equal(draw.material,photo);
      assert.equal(draw.boundingVolume.center.x,61);
      assert.equal(draw.cull||draw.occlude||draw.castShadows||draw.receiveShadows,false);
      assert.equal(camera.positionWC.x,41);
    }
  };
  return {arrival,t,pass,scene,C,program,photo,prepared,tick,options:()=>options,destroyed:()=>destroyed};
}

test('one in-memory block prepares both live log-depth materials with a single invisible photo draw',async()=>{
  const {t,scene,C,arrival,pass,tick,program,photo,prepared,options,destroyed}=openingCity();
  scene.aerodtCovered=true;
  arrival.prepareBlocks(C,scene);
  arrival.prepareBlocks(C,scene);
  await Promise.resolve();
  const entry=options(),tile=new DataView(entry.arrayBuffer);
  assert.equal(tile.getUint32(0,true),0x6d643362);
  const glb=new Uint8Array(entry.arrayBuffer,28+tile.getUint32(12,true)+tile.getUint32(20,true));
  assert.match(entry.resource.url,/^data:/);
  assert.equal(entry.content,t.root.content);
  assert.equal(entry.customShader,t.customShader);
  assert.equal(entry.clippingPolygons,t.clippingPolygons);
  assert.equal(entry.imageBasedLighting,t.imageBasedLighting);
  const view=new DataView(glb.buffer,glb.byteOffset,glb.byteLength);
  assert.equal(view.getUint32(0,true),0x46546c67);
  assert.ok(glb.length-view.getUint32(8,true)<8&&glb.length>=view.getUint32(8,true));
  const doc=JSON.parse(new TextDecoder().decode(glb.subarray(20,20+view.getUint32(12,true))));
  assert.deepEqual(doc.meshes[0].primitives[1].attributes,{POSITION:1,COLOR_0:2,TEXCOORD_0:3});
  assert.deepEqual(doc.meshes[0].primitives[0].attributes,{POSITION:1,TEXCOORD_0:3,_BATCHID:4});
  assert.match(doc.images[0].uri,/^data:image/);
  assert.deepEqual([...new Uint16Array(glb.buffer,glb.byteOffset+28+view.getUint32(12,true),3)],[0,0,0]);
  assert.ok(doc.accessors[1].extensions.WEB3D_quantized_attributes);
  tick(true);assert.equal(prepared.length,0);
  tick(false,true);assert.ok(arrival.preparingBlocks);
  tick();tick();assert.equal(arrival.preparingBlocks,false);
  assert.equal(prepared.length,3);assert.equal(prepared[0],photo);assert.ok(prepared.slice(1).every(shader=>shader===program));
  pass(20000);assert.equal(destroyed(),0);
  t.show=true;pass();assert.equal(destroyed(),0);
  pass(2300);assert.equal(destroyed(),1);
  arrival.destroy();assert.equal(destroyed(),1);
});

test('an uncovered map or a visible tileset cannot draw the material sample',async()=>{
  for(const covered of [false,true]){
    const {arrival,scene,t,C,tick}=openingCity();
    arrival.prepareBlocks(C,scene);
    await Promise.resolve();
    scene.aerodtCovered=covered;
    t.show=covered;
    tick();tick();
    assert.equal(arrival.preparingBlocks,false);
    arrival.destroy();
  }
});

test('a delayed photo shader cannot trial-draw again behind a later live cut',async()=>{
  for(const after of ['uncover','entered','waiting']){
    const {arrival,scene,t,C,tick,pass}=openingCity();
    scene.aerodtCovered=true;
    let ready=false;
    const budgets=[];
    C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,program,frame,budget){budgets.push(budget);return ready;}};
    arrival.prepareBlocks(C,scene);
    if(after==='waiting')arrival.endBlockTrial();
    await Promise.resolve();
    if(after==='entered'){t.show=true;pass();t.show=false;}
    if(after==='uncover')scene.aerodtCovered=false;
    tick();
    assert.ok(arrival.preparingBlocks);
    scene.aerodtCovered=true;
    ready=true;tick();
    assert.equal(arrival.preparingBlocks,false);
    assert.deepEqual(budgets,[0,0,0,0]);
    arrival.destroy();
  }
});

test('a synchronous optional block failure does not prevent the normal tileset from opening',()=>{
  const {arrival,scene,C,pass,t}=openingCity();
  C.Model.fromB3dm=()=>{throw new Error('unsupported sample');};
  arrival.prepareBlocks(C,scene);pass();
  assert.equal(arrival.preparingBlocks,false);
  assert.equal(arrival.wallSample,null);
  assert.equal(t.clippingPlanes.owner===t,true);
  arrival.destroy();
});

test('a failed, late or obsolete block primer releases only its own model',async()=>{
  for(const action of ['late','new outlines','timeout','driver']){
    const {arrival,t,scene,C,pass,tick,destroyed}=openingCity();
    arrival.prepareBlocks(C,scene);
    if(action==='late')arrival.destroy();
    await Promise.resolve();
    if(action==='new outlines'){t.clippingPolygons.extentsCount++;tick();pass();}
    if(action==='timeout')pass(15010);
    if(action==='driver'){scene.updateDerivedCommands=()=>{throw new Error('unsupported');};tick();pass();}
    assert.equal(destroyed(),1,action);
    assert.ok(t.customShader);assert.equal(t.clippingPlanes.owner===t,true);
    arrival.finishBlocks();assert.equal(destroyed(),1);
  }
});

test('city primer needs the real clipping owner, parallel linking and a distant map',()=>{
  const {arrival,t,scene,C,options}=openingCity(),gl=scene.context._gl;
  scene.context._gl=null;arrival.prepareBlocks(C,scene);
  scene.context._gl=gl;t.show=true;arrival.prepareBlocks(C,scene);
  t.show=false;t.clippingPolygons.owner=undefined;arrival.prepareBlocks(C,scene);
  assert.equal(options(),undefined);
});

test('an empty view asks for its stand-ins first, two at a time and nearest first, ahead of the ground',()=>{
  const {tileset,blocks,pass,ready}=city(),order=[];
  for(let i=0;i<12;i++){
    const ranks=pass(),asked=tileset._requestedTiles.filter(tile=>standInOf(tile)===null&&tile._header.extras);
    assert.ok(asked.length<=CITY_ARRIVAL.atOnce);
    for(const tile of asked){assert.ok(ranks.get(tile)<0);order.push(tile);ready(tile);}
  }
  assert.deepEqual(order,blocks.map(block=>block.far));
  assert.equal(new Set(order).size,blocks.length);
});
test('one on its way fills its place until it is here',()=>{
  const {tileset,blocks,pass}=city();
  pass();
  for(const tile of tileset._requestedTiles)if(tile._header.extras)tile._contentState=LOADING;
  pass();
  assert.equal(tileset._requestedTiles.filter(tile=>tile._header.extras).length,0);
  assert.equal(blocks.filter(({far})=>far._contentState===LOADING).length,CITY_ARRIVAL.atOnce);
});
test('turning over a city that is there asks for none, nor does a picture that fills the memory, a hybrid or a see-through view',()=>{
  const stands=c=>{for(let i=0;i<5;i++)c.pass();return c.arrival.records.size;};
  const there=city();
  for(const {wanted} of there.blocks.slice(0,4))wanted.forEach(there.ready);
  assert.equal(stands(there),0);
  const full=city();full.ready(full.blocks[0].wanted[0]);full.blocks[0].wanted[0].content.texturesByteLength=80;assert.equal(stands(full),0);
  // Places seen before fill the memory until their room is needed: no reason to leave this one empty.
  const later=city();later.tileset.totalMemoryUsageInBytes=100;assert.equal(stands(later),CITY_ARRIVAL.atOnce);
  const hybrid=city();hybrid.tileset.aerodtPhotoCircle=null;assert.equal(stands(hybrid),0);
  const glass=city();glass.tileset.customShader.translucencyMode=2;assert.equal(stands(glass),0);
  assert.equal(city({version:'1.144.0'}).tileset.aerodtArrival,undefined);
});
test('the photos of a block wait for each other and come in together over the stand-in, which leaves after them',()=>{
  const {blocks,pass,ready,shown,unloaded,arrival}=city({blocks:1}),[{far,wanted}]=blocks;
  pass();ready(far);
  for(let i=0;i<30;i++)pass();
  assert.equal(shown(far),1);
  wanted.slice(0,2).forEach(ready);
  for(let i=0;i<10;i++){pass();assert.equal(shown(far),1);assert.ok(wanted.every(tile=>shown(tile)===0));}
  ready(wanted[2]);
  let last=0,frames=0;
  while(shown(wanted[0])<1){
    pass();
    assert.ok(shown(far)===1||shown(wanted[0])===1,'nothing is missing while the photos come in');
    assert.ok(wanted.every(tile=>shown(tile)===shown(wanted[0])));
    assert.ok(shown(wanted[0])>=last&&shown(wanted[0])-last<.2);
    last=shown(wanted[0]);
    assert.ok(++frames<40);
  }
  assert.ok(frames*33>=320&&frames*33<=760);
  last=1;frames=0;
  while(shown(far)>0){pass();assert.ok(shown(far)<=last&&last-shown(far)<.4);last=shown(far);assert.ok(++frames<20);}
  assert.ok(frames*33<=CITY_ARRIVAL.rimMs+99);
  pass();
  assert.deepEqual(unloaded,[far]);
  assert.equal(far.contentReady,false);
  assert.equal(arrival.records.size,0);
  pass();
  assert.ok(wanted.every(tile=>shown(tile)===1));
});
test('a photo never waits longer than the limit, and the stand-in stays until the last of them is in',()=>{
  const {blocks,pass,ready,shown,at}=city({blocks:1}),[{far,wanted}]=blocks;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  ready(wanted[0]);
  const from=at();
  while(shown(wanted[0])<1){pass();assert.equal(shown(far),1);assert.ok(at()-from<CITY_ARRIVAL.holdMs+850);}
  ready(wanted[1]);pass();pass();
  assert.ok(shown(wanted[1])>0&&shown(wanted[1])<1&&shown(far)===1);
  for(let i=0;i<30;i++)pass();
  assert.equal(shown(far),1);
  ready(wanted[2]);
  for(let i=0;i<50;i++)pass();
  assert.equal(shown(far),0);
  assert.ok(wanted.every(tile=>shown(tile)===1));
});
test('drawing back to a coarser photo that is not here yet leaves the photos in the picture',()=>{
  // From the first frame a photo is shown in until the stand-in has gone, whether one of them is still missing or not.
  for(const here of [2,3])for(let since=1;since<70;since++){
    const {blocks,pass,ready,shown,tileset,arrival}=city({blocks:1}),[block]=blocks,{far,mesh,wanted}=block;
    pass();ready(far);for(let i=0;i<30;i++)pass();
    wanted.slice(0,here).forEach(ready);
    for(let i=0;i<since;i++)pass();
    const before=shown(wanted[0]);
    block.coarse=true;
    let last=before;
    for(let i=0;i<60;i++){
      pass();assert.ok(shown(wanted[0])>=last,`${here} here, ${since} frames on: ${last} to ${shown(wanted[0])}`);last=shown(wanted[0]);
      // Those in the picture and the stand-in under them are kept apart by the stencil.
      if(before>0&&shown(far)>0)assert.equal(tileset.hasMixedContent,true);
    }
    ready(mesh);
    for(let i=0;i<60;i++){pass();assert.ok(shown(mesh)>=last,'the coarser one comes in as far as they were');last=shown(mesh);}
    assert.ok(last===1&&shown(far)===0&&arrival.records.size===0);
    assert.equal(Object.getOwnPropertyDescriptor(mesh,'_ancestorWithContentAvailable')?.get,undefined);
  }
});
test('where nothing can fill in for the coarser photo the stand-in stays, or comes back to full strength',()=>{
  for(let since=1;since<30;since++){
    const {blocks,pass,ready,shown}=city({blocks:1}),[block]=blocks,{far,mesh,wanted}=block;
    pass();ready(far);for(let i=0;i<30;i++)pass();
    wanted.forEach(ready);
    for(let i=0;i<since&&(i<3||shown(far)>0);i++)pass();
    if(!shown(far))continue;
    block.coarse='alone';
    for(let i=0;i<60;i++){pass();assert.equal(shown(far),1,`${since} frames on`);}
    ready(mesh);for(let i=0;i<60;i++)pass();
    assert.ok(shown(mesh)===1&&shown(far)===0);
  }
});
test('a part of the block that comes into view while its photos come in keeps the stand-in until it is here',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[{far,wanted}]=blocks;
  wanted[2]._visible=false;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  wanted.slice(0,2).forEach(ready);for(let i=0;i<8;i++)pass();
  assert.ok(shown(wanted[0])>0&&shown(wanted[0])<1&&shown(far)===1);
  wanted[2]._visible=true;
  for(let i=0;i<60;i++){pass();assert.equal(shown(far),1);}
  ready(wanted[2]);for(let i=0;i<60;i++)pass();
  assert.ok(shown(far)===0&&wanted.every(tile=>shown(tile)===1));
});
test('coming closer over a stand-in the finer photo takes the place of the coarser one without a blink of grey',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[block]=blocks,{far,mesh,wanted}=block;
  block.coarse=true;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  ready(mesh);for(let i=0;i<14;i++)pass();
  const before=shown(mesh);assert.ok(before>.5&&shown(far)===1);
  block.coarse=false;wanted.forEach(ready);pass();
  assert.ok(wanted.every(tile=>shown(tile)>=before));
});
test('the time a block spends out of the picture does not count for its patience',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[block]=blocks,{far,wanted}=block;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  ready(wanted[0]);ready(wanted[1]);wanted[2]._contentState=LOADING;
  for(let i=0;i<60;i++)pass();
  block.inView=false;for(let ms=0;ms<CITY_ARRIVAL.longestMs+1000;ms+=33)pass();
  block.inView=true;for(let i=0;i<60;i++){pass();assert.equal(shown(far),1);}
});
test('what the external camera of the cockpit sees in between decides nothing about the view',()=>{
  const {blocks,pass,ready,shown,arrival}=city({blocks:1}),[{far,wanted}]=blocks;
  let pictures=0;
  const picture=()=>{if(++pictures%3===0)pass(0,tile=>tile!==wanted[2]);pass();};
  picture();ready(far);for(let i=0;i<30;i++)picture();
  ready(wanted[0]);ready(wanted[1]);
  for(let i=0;i<90;i++){picture();assert.equal(shown(far),1,'the third photo is not there yet, whatever the other eye sees');}
  ready(wanted[2]);let last=1;
  for(let i=0;i<50;i++){picture();assert.ok(last-shown(far)<.4);last=shown(far);}
  assert.equal(last,0);assert.ok(wanted.every(tile=>shown(tile)===1));
  assert.equal(arrival.records.size,0);
});
test('a question about one empty block under the pointer makes no arrival of a view that is there',()=>{
  const {blocks,pass,ready,arrival,tileset}=city({blocks:6});
  for(const {wanted} of blocks.slice(1))wanted.forEach(ready);
  pass();assert.equal(arrival.arriving,false);
  for(let i=0;i<5;i++){pass(0,tile=>blocks[0].wanted.includes(tile),1);pass();}
  assert.equal(arrival.arriving,false);assert.equal(arrival.records.size,0);
  assert.ok(!tileset._requestedTiles.includes(blocks[0].far));
});
test('a photo that never comes does not leave its block in grey for good',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[{far,wanted}]=blocks;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  ready(wanted[0]);ready(wanted[1]);wanted[2]._contentState=FAILED;
  let last=1;
  for(let ms=0;ms<CITY_ARRIVAL.patienceMs+1200;ms+=33){pass();assert.ok(last-shown(far)<.4);last=shown(far);}
  assert.equal(last,0);assert.equal(far.contentReady,false);
  assert.ok(shown(wanted[0])===1&&shown(wanted[1])===1);
});
test('on a slow line the stand-in stays as long as a photo is on its way, and not for ever',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[{far,wanted}]=blocks;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  ready(wanted[0]);ready(wanted[1]);wanted[2]._contentState=LOADING;
  for(let ms=0;ms<30000;ms+=33){pass();assert.equal(shown(far),1);}
  ready(wanted[2]);
  for(let i=0;i<50;i++)pass();
  assert.ok(shown(far)===0&&wanted.every(tile=>shown(tile)===1));
  const never=city({blocks:1}),[block]=never.blocks;
  never.pass();never.ready(block.far);for(let i=0;i<30;i++)never.pass();
  never.ready(block.wanted[0]);block.wanted[1]._contentState=block.wanted[2]._contentState=LOADING;
  for(let ms=0;ms<CITY_ARRIVAL.longestMs+1200;ms+=33)never.pass();
  assert.equal(never.shown(block.far),0);
  // One out of the picture is not waited for, and what a document says there is nothing of no longer than one that failed.
  for(const [hide,atMost] of [[tile=>{tile._contentState=LOADING;tile._visible=false;},0],
      [tile=>{tile._contentState=READY;Object.defineProperty(tile,'contentAvailable',{value:false});},CITY_ARRIVAL.patienceMs]]){
    const side=city({blocks:1}),[turned]=side.blocks;
    side.pass();side.ready(turned.far);for(let i=0;i<30;i++)side.pass();
    side.ready(turned.wanted[0]);side.ready(turned.wanted[1]);hide(turned.wanted[2]);
    for(let ms=0;ms<atMost-1000;ms+=33){side.pass();assert.equal(side.shown(turned.far),1);}
    for(let ms=0;ms<2200;ms+=33)side.pass();
    assert.equal(side.shown(turned.far),0);
  }
});
test('a stand-in that comes after the first photo is never drawn',()=>{
  const {blocks,pass,ready,shown,unloaded}=city({blocks:1}),[{far,wanted}]=blocks;
  pass();far._contentState=LOADING;pass();
  ready(wanted[0]);for(let i=0;i<30;i++)pass();
  assert.equal(shown(wanted[0]),1);
  ready(far);
  for(let i=0;i<3;i++){pass();assert.ok(shown(far)<.05);assert.equal(shown(wanted[0]),1);}
  assert.deepEqual(unloaded,[far]);
});
test('the ring\'s own stand-in gives way to its photos in the same way and stays loaded',()=>{
  const {blocks,pass,ready,shown,unloaded}=city({blocks:1}),[block]=blocks,{far,wanted}=block;
  block.refined=false;ready(far);for(let i=0;i<30;i++)pass();
  assert.equal(shown(far),1);
  block.refined=true;pass();assert.equal(shown(far),1);
  wanted.forEach(ready);
  pass();assert.equal(shown(far),1);assert.ok(shown(wanted[0])<.1);
  for(let i=0;i<40;i++)pass();
  assert.equal(shown(far),0);assert.equal(shown(wanted[0]),1);
  assert.deepEqual(unloaded,[]);
  // The camera draws back: at full strength at once, for there is nothing else to see.
  block.refined=false;pass();
  assert.equal(shown(far),1);
});
test('the camera drawing back in the middle of it leaves no block empty and no photo waiting for ever',()=>{
  const {blocks,pass,ready,shown}=city({blocks:1}),[block]=blocks,{far,wanted}=block;
  pass();ready(far);for(let i=0;i<30;i++)pass();
  wanted.slice(0,2).forEach(ready);pass();pass();
  block.refined=false;pass();
  assert.equal(shown(far),1);
  block.refined=true;ready(wanted[2]);
  for(let i=0;i<60;i++){pass();assert.ok(shown(far)===1||wanted.every(tile=>shown(tile)>0));}
  assert.ok(wanted.every(tile=>shown(tile)===1));
});
test('a stand-in the relay cannot give is not asked for again',()=>{
  const {tileset,blocks,pass}=city({blocks:1}),[{far}]=blocks;
  pass();assert.ok(tileset._requestedTiles.includes(far));
  far._contentState=FAILED;pass();far._contentState=UNLOADED;
  for(let i=0;i<5;i++){pass();assert.ok(!tileset._requestedTiles.includes(far));}
});
test('documents go ahead of the ground only near the eye and only while nothing is shown',()=>{
  const {arrival,tileset}=city();
  const document=metres=>({_header:{},parent:null,_contentResource:{url:'a/b.json?v=7'},_distanceToCamera:metres});
  const many=[900,1000,1100,1200].map(document),far=document(20000);
  tileset._updatedVisibilityFrame++;tileset._requestedTiles=[...many,far];
  assert.deepEqual(many.map(tile=>arrival.ahead(tile)<0),[true,true,true,false]);
  assert.equal(arrival.ahead(far),undefined);
});
test('what goes first is started at once like the ground, everything else keeps its place in the queue',()=>{
  const sent=[];
  class Tile{constructor(more){Object.assign(this,more);}
    requestContent(){return C.RequestScheduler.request({throttle:true,throttleByServer:true,tile:this});}}
  const C={VERSION:'1.143.0',Cesium3DTile:Tile,RequestScheduler:{request(request){sent.push([request.tile.name,request.throttle]);return 'asked';}}};
  const tileset={aerodtFarError:60,aerodtPhotoCircle:{},customShader:{},_requestedTiles:[],_selectedTiles:[],_updatedVisibilityFrame:1,
    totalMemoryUsageInBytes:0,cacheBytes:100,_statistics:{decrementLoadCounts(){}},_cache:{unloadTile(){}}};
  const scene={context:{stencilBuffer:true},preUpdate:{addEventListener:()=>()=>{}}};
  const arrival=new CityArrival(C,scene,tileset,{clock:()=>0});new CityArrival(C,scene,{...tileset,aerodtArrival:undefined},{clock:()=>0});
  const make=(name,url,metres,parent=null,far=false)=>new Tile({name,_tileset:tileset,parent,_header:{extras:far?{aerodtFar:true}:undefined},_contentResource:{url},
    _distanceToCamera:metres,_contentState:0,_touchedFrame:1,_requestedFrame:0,hasUnloadedRenderableContent:true});
  const papers=[1,2,3,4,5].map(i=>make('paper '+i,i+'.json',900)),block=make('block','B.b3dm',900,null,true),photo=make('photo','B_1.b3dm',900,block);
  photo._requestedFrame=1;tileset._requestedTiles=[photo,...papers];
  const pass=()=>{tileset._updatedVisibilityFrame++;for(const tile of tileset._requestedTiles)arrival.ahead(tile);};
  pass();
  assert.ok(tileset._requestedTiles.includes(block));
  for(const tile of tileset._requestedTiles)assert.equal(tile.requestContent(),'asked');
  assert.deepEqual(sent.filter(([,queued])=>!queued).map(([name])=>name).sort(),['block','paper 1','paper 2','paper 3']);
  assert.deepEqual(sent.filter(([,queued])=>queued).map(([name])=>name),['photo','paper 4','paper 5']);
  // Three on their way are all there may be, however many traversals look on.
  for(const tile of papers.slice(0,3))tile._contentState=1;
  sent.length=0;tileset._requestedTiles=[photo,...papers.slice(3)];pass();
  for(const tile of papers.slice(3))tile.requestContent();
  assert.deepEqual(sent.map(([,queued])=>queued),[true,true]);
  papers[0]._contentState=3;
  sent.length=0;pass();papers[3].requestContent();assert.deepEqual(sent,[['paper 4',false]]);
  // With two stand-ins on their way there is room for two documents: the ground keeps a third of the connections.
  for(const tile of papers)tile._contentState=0;
  const other=make('other block','C.b3dm',950,null,true),its=make('its photo','C_1.b3dm',950,other);its._requestedFrame=1;block._requestedFrame=0;
  sent.length=0;tileset._requestedTiles=[photo,its,...papers];pass();
  for(const tile of tileset._requestedTiles)tile.requestContent();
  assert.deepEqual(sent.filter(([,queued])=>!queued).map(([name])=>name).sort(),['block','other block','paper 1','paper 2']);
  // Another provider's tile, and one of a view without an arrival.
  sent.length=0;new Tile({name:'other',_tileset:{}}).requestContent();assert.deepEqual(sent,[['other',true]]);
});
test('a flight asks for the documents of the place it goes to, once, and a cut for those of the place it shows',()=>{
  const R=6378137,rad=Math.PI/180;
  const point=(longitude,latitude,height)=>{const c=Math.cos(latitude*rad)*(R+height);return {x:c*Math.cos(longitude*rad),y:c*Math.sin(longitude*rad),z:Math.sin(latitude*rad)*(R+height)};};
  const C={Cartesian3:function(x=0,y=0,z=0){Object.assign(this,{x,y,z});},Math:{toDegrees:v=>v/rad},
    Ellipsoid:{WGS84:{geodeticSurfaceNormal(p){const l=Math.hypot(p.x,p.y,p.z);return {x:p.x/l,y:p.y/l,z:p.z/l};}}},
    Cartographic:{fromCartesian(p){const l=Math.hypot(p.x,p.y,p.z);return {longitude:Math.atan2(p.y,p.x),latitude:Math.asin(p.z/l),height:l-R};}}};
  const over=(longitude,latitude,height)=>{const p=point(longitude,latitude,height),l=Math.hypot(p.x,p.y,p.z);return {positionWC:p,directionWC:{x:-p.x/l,y:-p.y/l,z:-p.z/l}};};
  let now=0,flying=false;const asked=[];
  const scene={camera:{...over(127,37.5,120000),canPreloadFlight:()=>flying},preloadFlightCamera:over(126.977,37.572,900)};
  const documents=new PlaceDocuments(C,scene,(longitude,latitude)=>{asked.push([longitude.toFixed(3),latitude.toFixed(3)]);},{clock:()=>now});
  const run=ms=>{for(const end=now+ms;now<end;now+=33)documents.update();};
  run(2000);assert.deepEqual(asked,[],'the whole city from high up names no place');
  flying=true;scene.preloadFlightCullingVolume={};
  run(1600);assert.deepEqual(asked,[['126.977','37.572']]);
  flying=false;scene.preloadFlightCullingVolume=undefined;Object.assign(scene.camera,over(126.978,37.573,900));
  run(3000);assert.equal(asked.length,1);
  Object.assign(scene.camera,over(127.0735,37.5131,600));
  run(33);assert.deepEqual(asked.at(-1),['127.074','37.513'],'in the frame of the cut');
  run(3000);assert.equal(asked.length,2);
  // Drawn along by hand it is asked for at most once a second, however far it goes.
  for(let i=1;i<=60;i++){Object.assign(scene.camera,over(127.0735+i*.002,37.5131,600));run(33);}
  assert.ok(asked.length>=3&&asked.length<=5,String(asked.length));
  // Looking ahead, not down: the middle of the picture, never more than 2.5 km away.
  const level={...over(127,37.5,300)};level.directionWC={x:-Math.sin(127*rad),y:Math.cos(127*rad),z:0};
  assert.ok(Math.abs(metresBetween(viewedPlace(C,level),{longitude:127,latitude:37.5})-2500)<30);
});
test('only a sustained pan predicts a bounded place, resetting on a reversal, cut, pause or missed pick',()=>{
  const lead=new GroundLead(),at=(x,ms)=>lead.next({longitude:127+x,latitude:37.5},ms);
  assert.equal(at(0,0),null);
  assert.equal(at(.002,220),null);
  const point=at(.004,440);
  assert.ok(point.longitude>127.007&&point.longitude<127.009);
  assert.equal(point.latitude,37.5);
  assert.equal(at(.003,660),null);
  assert.equal(at(-.065,880),null);
  assert.equal(at(-.066,1100),null);
  assert.equal(at(-.068,2100),null);
  assert.equal(lead.next(null,2320),null);
  assert.equal(at(.01,2540),null);
  assert.equal(at(.02,2760),null);
  assert.ok(metresBetween(at(.03,2980),{longitude:127.03,latitude:37.5})<=1000.01);
  assert.equal(at(.03,3200),null,'still');
});

test('a named aircraft wins over a pan and two clicks in its neighbourhood share the index',()=>{
  const places=[],docs=new PlaceDocuments({},{},(x,y)=>places.push([x,y]));
  docs.prepare(127,37.5,100);
  docs.prepare(127.001,37.5,125);
  docs.prepare(NaN,37.5,130);
  docs.prepare(127.05,37.6,150);
  assert.deepEqual(places,[[127,37.5],[127.05,37.6]]);
});

test('the cross-fade keeps the lengths of the arrival it takes the place of',()=>{
  assert.deepEqual([100,340,1500,5000].map(photoFadeMs),[320,320,476.4,680]);
});
