// A place the visitor comes to for the first time: roughly first, in detail later.
//
// The photo city comes tile by tile, 140 to 400 KB each and behind the ground's own tiles: over Gwanghwamun the streets
// stood empty for 5.3 s with an empty browser cache (2026-12-28). The relay also has a stand-in for every block (its
// buildings as plain prisms, 35 to 120 KB for 750 by 900 metres; communication/external/vworld_far.py), which the map
// draws beyond the photo circle (far_building_ring.js). On arrival those go first near the eye too:
//
//   asked     a block in view with neither a photo nor a stand-in, two at a time and ahead of the ground, and only
//             while most of the view is empty: turning over a city that is there asks for none;
//   standing  drawn the way Cesium draws a coarser level while a finer one is missing. The block's photos that arrive
//             meanwhile wait unseen: one alone would stand in the grey rim of its own prism, whose outline is a convex
//             hull (a metre or three outside the walls, more in a courtyard);
//   leaving   every photo the view wants of the block is here. They come in together over the stand-in by the usual
//             screen door (building_arrival.js; the stencil keeps the stand-in out of every pixel a photo has drawn),
//             then what still shows of the stand-in goes the same way, and its memory is given back. With a stand-in
//             left loaded above them, finer photos would give way to it whenever the camera draws back.
//
// The photos of one block are asked for together, so none waits long; after holdMs they come in as they arrive.
// The price is some 20 more requests and 1.5 to 2.8 MB for a new place, whose photos are about 70 and 25 to 28 MB. On a
// line of 20 Mbit/s half of the view is covered 1.4 to 2.4 s sooner for it; the photos come in up to 1.6 s later at
// first and are level after some ten seconds.
// Display only. It leans on names inside Cesium 1.143 and is not installed where one of them is missing.
import {RING_KIND,ringKind} from './far_building_ring.js';
import {GroundLead} from './camera_motion.js';
import {blockSample} from './far_block_faces.js';

export const CITY_ARRIVAL=Object.freeze({
  atOnce:2,          // stand-ins on their way at a time, of the relay's six connections
  documents:3,       // documents of an empty view that may go ahead of the ground, on their way at a time
  together:4,        // and no more than this of both: two of the six connections stay the ground's
  nearMetres:3500,   // and no farther from the eye than this: from high up the ground is what there is to see
  holdMs:1200,       // the longest a photo waits for the rest of its block
  patienceMs:8000,   // after this a stand-in goes though a photo is missing that the relay could not give,
  longestMs:60000,   // and after this though one is still on its way
  rimMs:240,         // what is left of a stand-in goes in this time once its photos are in
  quietMs:500,       // no empty block for this long: arrived
  memoryShare:.75,   // of the tiles' budget, taken by the picture itself: above it no stand-in is asked for
  placeMetres:1500,  // a view this far from the last place asks for the documents there (the relay sends 2 km around)
  askMs:1000,        // at most this often while the camera is moved by hand
  height:9000,       // above it the photo city is not on the map
});
const LOADING=1;     // Cesium3DTileContentState
const ASKED=0,STANDING=1,LEAVING=2,GONE=3;
const AWAY_MS=3000;  // a block not drawn for this long was out of the picture
// Where a photo is missing Cesium draws the nearest mesh above it and leaves out all that is loaded below. With the
// stand-in for that mesh, photos already in the picture went back to grey for two seconds when the camera drew back.
// A tile with this link does not find the stand-in, and Cesium fills in with the finer photos, as it does without one.
const LINK='_ancestorWithContentAvailable',NOTHING_ABOVE={configurable:true,enumerable:true,get(){return undefined;},set(){}};
const EARTH=6378137;

// The stand-in above a photo tile, or null. It never changes, so it is looked for once.
export function standInOf(tile){
  let block=tile.aerodtStandIn;
  if(block===undefined){
    const parent=tile.parent;
    block=tile.aerodtStandIn=!parent?null:ringKind(parent)===RING_KIND.far?parent:standInOf(parent);
  }
  return block;
}
// Cesium starts a request of the ground the moment it is made, and keeps those of the photo city in a queue until the
// end of the frame, when the ground has taken every connection that came free: whatever its priority, the city got none
// for the first 2 to 3.6 s on a line of 20 Mbit/s. The few that go first are therefore started like the ground's.
function startAtOnce(C){
  const proto=C.Cesium3DTile?.prototype,scheduler=C.RequestScheduler;
  if(typeof proto?.requestContent!=='function'||typeof scheduler?.request!=='function'||proto.aerodtStartAtOnce)return;
  const ask=proto.requestContent,send=scheduler.request;
  let first=false;
  proto.aerodtStartAtOnce=true;
  proto.requestContent=function(...args){
    first=this._tileset?.aerodtArrival?.first(this)===true;
    try{return ask.apply(this,args);}finally{first=false;}
  };
  scheduler.request=function(request){
    if(first&&request?.throttleByServer)request.throttle=false;
    return send.call(this,request);
  };
}
export const photoFadeMs=metres=>Math.min(680,Math.max(320,140+(metres-340)*.29));

export class CityArrival{
  constructor(C,scene,tileset,{clock=()=>performance.now()}={}){
    this.tileset=tileset;this.clock=clock;
    this.records=new Map();this.there=new Set();this.empty=new Set();this.refused=new WeakSet();this.papers=new Set();
    this.arriving=false;this.emptyAt=-Infinity;this.pass=undefined;this.documents=0;this.out=0;
    this.translucent=C.CustomShaderTranslucencyMode?.TRANSLUCENT;this.pick=C.Cesium3DTilePass?.PICK;
    this.usable=/^1\.143(?:\.0)?$/.test(C.VERSION)&&tileset.aerodtFarError>0&&Boolean(scene.context?.stencilBuffer)&&
      Array.isArray(tileset._requestedTiles)&&Array.isArray(tileset._selectedTiles)&&Number.isFinite(tileset._updatedVisibilityFrame)&&
      typeof tileset._cache?.unloadTile==='function'&&typeof tileset._statistics?.decrementLoadCounts==='function'&&
      typeof scene.preUpdate?.addEventListener==='function';
    if(!this.usable)return;
    tileset.aerodtArrival=this;
    // The cockpit's external camera draws the same scene from another eye in between, with the scene's own events taken
    // out (shared_view_camera.js). What is there or missing in that view says nothing about this one.
    const own=scene.preUpdate;this.elsewhere=()=>scene.preUpdate!==own;
    startAtOnce(C);
    this.stop=scene.preUpdate.addEventListener(()=>{
      if(tileset.isDestroyed?.())this.destroy();
      else this.settle();
    });
  }
  destroy(){
    this.finishBlocks();
    this.stop?.();this.stop=null;
    if(this.tileset.aerodtArrival===this)this.tileset.aerodtArrival=null;
    this.records.clear();this.there.clear();this.empty.clear();this.papers.clear();
  }
  // The overview shows no walls. The first street view on D3D11 could have a
  // mesh in milliseconds and still wait six seconds for its material. Derive
  // both materials with this city's lights, depth mode and actual deck boundaries.
  // No traversal, camera move, network fetch or picking.
  prepareBlocks(C,scene){
    const t=this.tileset,content=t.root?.content,planes=t.clippingPlanes,cuts=t.clippingPolygons;
    const gl=scene.context?._gl,compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
    if(!this.usable||this.wallSample||t.show||content?.tileset!==t||!t.customShader||
        planes?.owner!==t||cuts?.owner!==t||!cuts.extentsCount||!C.Model?.fromB3dm||!C.Resource||!C.DrawCommand?.shallowClone||
        !compiler?.warm||!gl?.getExtension?.('KHR_parallel_shader_compile'))return;
    const sample=this.wallSample={scene,until:this.clock()+15000,opening:true};
    const shader=t.customShader,regions=cuts.extentsCount;
    const current=()=>this.wallSample===sample&&!t.isDestroyed?.()&&planes===t.clippingPlanes&&
      cuts===t.clippingPolygons&&regions===cuts.extentsCount&&shader===t.customShader;
    const fail=()=>{sample.failed=true;};
    const install=model=>{
      if(!current()){model.destroy();fail();return;}
      const update=model.update;
      const arrival=this;
      model.update=function(frame){
        if(sample.ready||sample.failed||!frame.passes.render||frame.passes.pick||arrival.elsewhere())return;
        if(!current()){fail();return;}
        const list=frame.commandList,start=list.length;
        try{
          if(!sample.probes){
            try{
              update.call(model,frame);
              if(!model.ready)return;
              sample.probes=[];
              for(let i=start;i<list.length;i++){
                const draw=list[i];
                if(draw.pass!==C.Pass.CESIUM_3D_TILE||!draw.shaderProgram)continue;
                scene.updateDerivedCommands(draw);
                const active=frame.useLogDepth?draw.derivedCommands?.logDepth?.command:draw;
                if(active?.shaderProgram)sample.probes.push({draw,program:active.shaderProgram});
              }
              if(!sample.probes.length){fail();return;}
            }finally{list.length=start;}
          }
          // The same cover flag also hides quick live camera cuts. Once
          // the first cover is gone, only ordinary background polls remain.
          if(!scene.aerodtCovered||t.show)sample.opening=false;
          for(const probe of sample.probes){
            if(probe.ready||!compiler.warm(gl,probe.program,frame.frameNumber,sample.opening?2:0))continue;
            probe.ready=true;
            // ANGLE can spend a further frame on the first indexed draw of a
            // texture. Exercise it once behind the loading screen and never
            // on a camera that has already approached the city.
            if(sample.opening&&probe===sample.probes[0]){
              const trial=C.DrawCommand.shallowClone(probe.draw);
              const {positionWC,directionWC}=frame.camera;
              const centre=C.Cartesian3.multiplyByScalar(directionWC,20,new C.Cartesian3());
              C.Cartesian3.add(centre,positionWC,centre);
              trial.boundingVolume=new C.BoundingSphere(centre,1);
              trial.cull=trial.occlude=trial.castShadows=trial.receiveShadows=false;
              list.push(trial);
            }
          }
          sample.ready=sample.probes.every(probe=>probe.ready);
        }catch{list.length=start;fail();}
      };
      model.errorEvent?.addEventListener(fail);
      try{sample.model=scene.primitives.add(model);}catch{model.destroy();fail();}
    };
    try{
      C.Model.fromB3dm({arrayBuffer:blockSample(),resource:new C.Resource({url:'data:application/octet-stream,'}),
        byteOffset:0,incrementallyLoadTextures:false,content,cull:false,opaquePass:C.Pass.CESIUM_3D_TILE,
        modelMatrix:C.Matrix4.fromTranslation(t.boundingSphere.center),releaseGltfJson:true,
        clippingPlanes:planes,clippingPolygons:cuts,customShader:shader,shadows:t.shadows,
        imageBasedLighting:t.imageBasedLighting}).then(install).catch(fail);
    }catch{fail();}
  }
  endBlockTrial(){
    if(this.wallSample)this.wallSample.opening=false;
  }
  get preparingBlocks(){
    const sample=this.wallSample;
    return Boolean(sample&&!sample.failed&&!sample.ready);
  }
  finishBlocks(){
    const sample=this.wallSample;
    this.wallSample=null;
    if(sample?.model&&!sample.model.isDestroyed())sample.scene.primitives.remove(sample.model);
  }
  // Only where the photo city is drawn solid and by the ring's rules, and never into the last quarter of the memory.
  // `bytes`: what the picture holds. The whole of it is no measure: places seen before stay loaded until their room
  // is needed, so from the third place on it is always full.
  allowed(bytes){
    const set=this.tileset;
    return Boolean(set.aerodtPhotoCircle)&&(this.translucent===undefined||set.customShader?.translucencyMode!==this.translucent)&&
      !(bytes>set.cacheBytes*CITY_ARRIVAL.memoryShare);
  }
  record(tile,phase,keep){
    const record={tile,phase,keep,family:{start:Infinity,duration:photoFadeMs(tile._distanceToCamera)},heldSince:0,tired:false,
      until:0,shown:false,stood:false,pass:undefined,below:this.pass,at:-Infinity,linked:null};
    this.records.set(tile,record);
    return record;
  }
  // Cesium ranks the tiles it is about to ask for at the end of a traversal (far_building_ring.js), when what will be
  // drawn is already settled. The first of them looks at the whole view once.
  plan(){
    const set=this.tileset,pass=set._updatedVisibilityFrame;
    if(pass===this.pass||this.elsewhere())return;
    this.pass=pass;this.documents=0;
    for(const tile of this.papers)if(tile._contentState===LOADING)this.documents++;else this.papers.delete(tile);
    const {records,there,empty}=this,asked=set._requestedTiles,frame=asked[0]?._requestedFrame;
    there.clear();empty.clear();
    let bytes=0;
    for(const tile of set._selectedTiles){
      bytes+=(tile.content?.geometryByteLength||0)+(tile.content?.texturesByteLength||0);
      if(ringKind(tile)!==RING_KIND.under)continue;
      const block=standInOf(tile),record=records.get(block);
      if(!record||record.shown)there.add(block);
    }
    const allowed=this.allowed(bytes);
    for(let i=0;i<asked.length;i++){
      const block=ringKind(asked[i])===RING_KIND.under?standInOf(asked[i]):null;
      if(!block||there.has(block))continue;
      if(!block.contentAvailable)empty.add(block);
      // The ring's own stand-in, seen from afar until now: its photos come in over it in the same way.
      else if(allowed&&!records.has(block))this.record(block,STANDING,true);
    }
    if(empty.size)this.emptyAt=this.clock();
    this.arriving=empty.size>0&&(this.arriving||empty.size>there.size);
    let out=0;
    for(const record of records.values())if(record.tile._contentState===LOADING)out++;
    this.out=out;
    if(!this.arriving||!allowed||out>=CITY_ARRIVAL.atOnce)return;
    const next=[];
    for(const block of empty)if(block.hasUnloadedRenderableContent&&block._touchedFrame===frame&&block._requestedFrame!==frame&&!this.refused.has(block))next.push(block);
    next.sort((a,b)=>a._distanceToCamera-b._distanceToCamera);
    for(const block of next.slice(0,CITY_ARRIVAL.atOnce-out)){
      if(!records.has(block))this.record(block,ASKED,false);
      block._requestedFrame=frame;asked.push(block);this.out++;
    }
  }
  // The place among the city's requests of a stand-in or of a document that names the tiles of an empty view: before
  // every photo. Undefined for everything else.
  ahead(tile){
    // Asking what lies under the pointer looks at a few pixels: an empty block there is no empty view.
    if(this.pick!==undefined&&this.tileset._pass===this.pick)return undefined;
    this.plan();
    if(this.records.get(tile)?.phase===ASKED)return -1.95+tile._distanceToCamera*1e-9;
    if((this.arriving||!this.there.size)&&this.documents<Math.min(CITY_ARRIVAL.documents,CITY_ARRIVAL.together-this.out)&&tile._distanceToCamera<CITY_ARRIVAL.nearMetres&&
       ringKind(tile)===RING_KIND.none&&tile._contentResource?.url?.includes('.json')){
      this.documents++;this.papers.add(tile);
      return -2+tile._distanceToCamera*1e-9;
    }
    return undefined;
  }
  first(tile){return this.records.get(tile)?.phase===ASKED||this.papers.has(tile);}
  // The block a photo tile is asked for with while nothing of it is shown: its photos come together, not a few of each.
  blockOf(tile){
    if(!this.empty.size&&!this.records.size)return null;
    const block=standInOf(tile),record=this.records.get(block);
    return record?!record.shown?block:null:this.arriving&&this.empty.has(block)?block:null;
  }
  // A stand-in on duty stays in the picture under its photos. Called for each tile of a traversal, after its parent
  // was judged (Cesium3DTilesetTraversal.updateTile clears the mark).
  keep(tile){
    const record=this.records.get(tile.parent);
    if(!record)return;
    record.below=this.tileset._updatedVisibilityFrame;
    if(record.phase===ASKED&&record.tile.contentAvailable&&!record.shown)record.phase=STANDING;
    if(record.phase!==STANDING&&record.phase!==LEAVING||!record.tile.contentAvailable)return;
    record.tile._shouldSelect=true;
    if(!record.shown)return;
    if(record.linked!==tile){record.linked=tile;Object.defineProperty(tile,LINK,NOTHING_ABOVE);}
    this.tileset.hasMixedContent=true;     // the stencil is wanted for those finer photos too
  }
  // While a photo of the block is drawn: are they all here? Decided once a traversal. `seen`: this one has already
  // been shown, so a stand-in that was never drawn comes too late.
  judge(record,now,seen){
    if(this.elsewhere())return;
    if(seen&&!record.shown){
      record.shown=true;
      if(!record.stood&&record.phase!==ASKED)this.release(record,GONE,now);
    }
    const pass=this.tileset._updatedVisibilityFrame;
    if(record.pass===pass)return;
    record.pass=pass;
    if(record.phase===ASKED&&record.tile.contentAvailable)record.phase=record.shown?GONE:STANDING;
    // The time it spent out of the picture does not count.
    if(!(now-record.at<AWAY_MS))record.heldSince=now;
    record.at=now;
    if(record.phase!==STANDING&&record.phase!==LEAVING)return;
    const missing=this.missing(record.tile);
    if(record.phase===LEAVING){
      // More of the block has come into view, and the stand-in has not begun to go: it stays for that as well.
      if(!missing||record.tired||now>=record.until)return;
      record.phase=STANDING;record.heldSince=now;
    }
    const held=now-record.heldSince;
    record.tired=missing&&(held>CITY_ARRIVAL.longestMs||held>CITY_ARRIVAL.patienceMs&&!this.coming(record.tile));
    if(record.tired||!missing)this.release(record,LEAVING,now);
    else if(record.shown||held>CITY_ARRIVAL.holdMs)this.release(record,STANDING,now);
  }
  // Does the view want a photo of this block that is not here, with no coarser one of the block in its place?
  missing(tile){
    for(const child of tile.children??[]){
      if(child._updatedVisibilityFrame!==this.tileset._updatedVisibilityFrame||!child._visible||child.contentAvailable)continue;
      if(!child._refines||this.missing(child))return true;
    }
    return false;
  }
  // Is a photo that the view wants of this block, or the document that names it, still on its way? On a slow line that
  // takes its time (8.5 s for one block at 6 Mbit/s), and without the stand-in the place would be empty until then.
  coming(tile){
    for(const child of tile.children??[]){
      if(child._updatedVisibilityFrame!==this.tileset._updatedVisibilityFrame||!child._visible)continue;
      if(child._refines?this.coming(child):!child.contentAvailable&&!child.contentReady&&!child.contentFailed)return true;
    }
    return false;
  }
  // The photos that waited begin to come in now.
  release(record,phase,now){
    record.phase=phase;record.shown=true;
    if(record.family.start===Infinity)record.family.start=now;
    record.until=Math.max(record.until,record.family.start+record.family.duration,now);
  }
  // A photo about to be drawn for the first time: the fade it takes part in, undefined where nothing stands under it.
  begin(tile,now){
    const record=this.records.get(standInOf(tile));
    if(!record)return undefined;
    this.judge(record,now,false);
    if(record.phase===ASKED||record.phase===GONE){record.shown=true;return undefined;}
    if(!record.shown||record.family.start===now)return record.family;
    const family={start:now,duration:photoFadeMs(tile._distanceToCamera)};
    record.until=Math.max(record.until,now+family.duration);
    return family;
  }
  // Any later frame of a photo tile.
  drawn(tile,now,seen){
    const record=this.records.get(standInOf(tile));
    if(record)this.judge(record,now,seen);
  }
  // How much of a stand-in is still to be seen, 1 to 0, once its photos are in. Undefined while it simply stands.
  leaving(tile,now){
    const record=this.records.get(tile);
    if(!record)return undefined;
    const elsewhere=this.elsewhere();
    // Not looked under: the camera has drawn back and wants the stand-in for itself.
    if(record.below!==this.tileset._updatedVisibilityFrame){if(!elsewhere)this.forget(record,now);return undefined;}
    if(record.phase===GONE)return 0;
    if(!elsewhere)record.stood=true;
    // None of its photos is in the picture any more, they gave way to a coarser one that is still missing: it stays.
    if(record.phase===LEAVING&&!elsewhere&&!record.tired&&record.pass!==this.tileset._updatedVisibilityFrame)record.phase=STANDING;
    if(record.phase!==LEAVING)return undefined;
    const t=(now-record.until)/CITY_ARRIVAL.rimMs;
    if(t<=0)return undefined;
    if(t>=1){if(!elsewhere)record.phase=GONE;return 0;}
    return 1-t*t*(3-2*t);
  }
  // Before each frame, when no traversal is under way.
  settle(){
    const now=this.clock();
    const sample=this.wallSample;
    if(sample){
      // Keep the cache reference through the first real draw. No resource
      // survives leaving the watch, even if the model is still being built.
      if(this.tileset.show){sample.entered??=now;sample.opening=false;}
      if(sample.failed||(!sample.ready&&now>=sample.until)||
        (sample.ready&&sample.entered!==undefined&&now-sample.entered>2200))this.finishBlocks();
    }
    if(this.arriving&&now-this.emptyAt>CITY_ARRIVAL.quietMs)this.arriving=false;
    // A hybrid view draws the meshes alone.
    if(this.records.size&&!this.tileset.aerodtPhotoCircle)for(const record of this.records.values())this.forget(record,now);
    for(const [tile,record] of this.records){
      if(record.phase===ASKED){
        if(tile.contentAvailable){if(record.shown)record.phase=GONE;}
        else if(tile.contentFailed){this.refused.add(tile);this.records.delete(tile);}
        else if(!this.arriving&&tile.contentUnloaded)this.records.delete(tile);
      }else if(!tile.contentAvailable)this.forget(record,now);     // the cache let it go
      if(record.phase===GONE){this.forget(record,now);if(!record.keep)this.unload(tile);}
    }
  }
  forget(record,now){
    this.records.delete(record.tile);
    if(record.linked)for(const child of record.tile.children)delete child[LINK];
    this.release(record,GONE,now);
  }
  unload(tile){
    if(!tile.contentReady||!tile.cacheNode)return;
    // Cesium's own way of letting a tile go (Cesium3DTilesetCache.unloadTile), ahead of a full cache.
    const set=this.tileset;
    set._cache.unloadTile(set,tile,()=>{
      set.tileUnload.raiseEvent(tile);
      set._statistics.decrementLoadCounts(tile.content);
      --set._statistics.numberOfTilesWithContentReady;
      tile.unloadContent();
    });
  }
}

// The documents that name a place's photo tiles lie up to six deep, a round trip each before the first mesh can be
// asked for. The relay sends those around a place in one answer (tile_fetch_worker.js). It is asked for as a flight
// sets out, for the place it goes to, and for any place the view opens on or is taken to.
export class PlaceDocuments{
  constructor(C,scene,ask,{clock=()=>performance.now()}={}){
    Object.assign(this,{C,scene,ask,clock});this.place=null;this.eye=null;this.askedAt=-Infinity;this.lookedAt=-Infinity;
    this.lead=new GroundLead();
    this.stop=scene.preUpdate?.addEventListener(()=>this.update());
  }
  prepare(longitude,latitude,now=this.clock()){
    if(!Number.isFinite(longitude)||!Number.isFinite(latitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return;
    const place={longitude,latitude};
    if(this.place&&metresBetween(place,this.place)<CITY_ARRIVAL.placeMetres)return;
    if(this.ask(longitude,latitude)===false)return;
    this.place=place;this.askedAt=now;
  }
  update(now=this.clock()){
    const {C,scene}=this,{camera}=scene;
    if(C.SceneMode&&scene.mode!==C.SceneMode.SCENE3D)return;
    const flight=Boolean(scene.preloadFlightCullingVolume&&camera?.canPreloadFlight?.());
    // A cut is noticed in the frame it is made.
    const at=camera?.positionWC,eye=this.eye,cut=Boolean(at&&eye)&&Math.hypot(at.x-eye.x,at.y-eye.y,at.z-eye.z)>CITY_ARRIVAL.placeMetres;
    if(at)this.eye={x:at.x,y:at.y,z:at.z};
    if(!cut&&now-this.lookedAt<(flight?60:200))return;
    this.lookedAt=now;
    const place=viewedPlace(C,flight?scene.preloadFlightCamera:camera);
    const ahead=this.lead.next(cut||flight?null:place,now);
    if(!place||!cut&&!flight&&now-this.askedAt<CITY_ARRIVAL.askMs)return;
    const target=ahead??place;
    this.prepare(target.longitude,target.latitude,now);
  }
  destroy(){this.stop?.();}
}
export function metresBetween(a,b){
  const east=(a.longitude-b.longitude)*Math.cos((a.latitude+b.latitude)*Math.PI/360),north=a.latitude-b.latitude;
  return Math.hypot(east,north)*Math.PI/180*EARTH;
}
// The ground in the middle of the picture in degrees, at most 2.5 km ahead; null from too high above it.
export function viewedPlace(C,camera){
  const eye=camera?.positionWC,look=camera?.directionWC;
  if(!eye||!look||!Number.isFinite(eye.x+look.x))return null;
  const up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(eye,new C.Cartesian3()),at=C.Cartographic.fromCartesian(eye);
  if(!up||!at||!(at.height<CITY_ARRIVAL.height))return null;
  const down=-(look.x*up.x+look.y*up.y+look.z*up.z),flat=Math.sqrt(Math.max(0,1-down*down));
  const ahead=Math.min(2500,down>.02?Math.max(0,at.height)*flat/down:2500)/Math.max(flat,1e-6);
  const point=new C.Cartesian3(eye.x+(look.x+down*up.x)*ahead,eye.y+(look.y+down*up.y)*ahead,eye.z+(look.z+down*up.z)*ahead);
  const ground=C.Cartographic.fromCartesian(point);
  return ground?{longitude:C.Math.toDegrees(ground.longitude),latitude:C.Math.toDegrees(ground.latitude)}:null;
}
