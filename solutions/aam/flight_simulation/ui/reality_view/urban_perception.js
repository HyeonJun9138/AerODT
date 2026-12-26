import {MetricProjection,SpatialTracks,classColors,addBirdObservations,levelPoint} from '/visualization/fisheye_spatial.js';
import {DroneObservedMap} from '/visualization/drone_observed_map.js';
import {CameraAircraftLights} from '/visualization/camera_aircraft_lights.js';
import {CameraStreetLandmarks,streetLandmarkEvidence} from '/visualization/camera_street_landmarks.js';
import {CameraSurfaceMaterial,CameraTexturePixels} from '/visualization/camera_surface_material.js';
import {addFacadeStereo,stereoBaseline,StereoExposureReader} from '/visualization/camera_facade_stereo.js';
import {sourcePixels,SurfacePhotoInspector} from './surface_photo_inspector.js';
import {expandOpticalPlanes,openWideTrafficPhoto} from '/communication/drone_camera_stream.js';
import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
const api='/api/v1/drone/urban';
const opticalRgba='application/vnd.aerodt.optical-rgba.v1';
const opticalPlanes='application/vnd.aerodt.optical-planes.v1';
const isNumeric=res=>[opticalRgba,opticalPlanes].includes(res.headers.get('Content-Type'));
const campusNames=[['하늘','사람','승용차','새','나무','건물','지표','물','가로등','자전거','도로','승합차','버스'],
  ['Sky','Person','Car','Bird','Tree','Building','Ground','Water','Lamp','Bicycle','Road','Van','Bus']];
const lensNames={up:['상방','Up'],down:['하방','Down'],left:['좌측','Left'],right:['우측','Right'],front:['전방','Front'],rear:['후방','Rear']};
const focusLabels={person:1,car:2,bird:3,bicycle:9,van:11,bus:12};
const overlayPalette=Uint32Array.from(classColors.map(([r,g,b],id)=>
  new Uint32Array(Uint8Array.of(r,g,b,id?255:0).buffer)[0]));
function calibratedFor(model,rig){
  const a=model?.calibration;
  const ids=a?.mounts?.map(m=>m.id);
  return Boolean(a&&rig&&a.hfov_deg===rig.hfov_deg&&a.projection===rig.projection&&a.width_px===rig.width_px&&a.height_px===rig.height_px&&
    ids?.length===4&&rig.mounts?.length===4&&ids.every((id,i)=>{
      const expected=a.mounts[i],observed=rig.mounts[i];
      return id===observed.id&&(!rig.order||rig.order[i]===id)&&['direction_frd','image_up_frd','offset_frd_m'].every(key=>
        observed[key]?.length===3&&expected[key].every((v,j)=>Math.abs(v-observed[key][j])<1e-6));
    }));
}
// A pending camera slot owns its pixels before the decoder releases the native bitmap.
// Only the current and the single next exposure can be queued by the paired receiver.
class StreetCameraJpeg {
  constructor(){this.free=[];this.jobs=new Map();this.serial=0;}
  dispose(){
    this.closed=true;this.worker?.terminate();
    for(const job of this.jobs.values())job.reject(Error('Camera input closed'));
    this.jobs.clear();this.free.length=0;this.next=null;
  }
  prepare(sample,size,native=false,detectorLens=0,axial=false){
    const source=axial&&sample.atlas?sample.atlas:sample.bitmap;
    const fullDetector=native&&2*detectorLens>size&&sample.bitmap.width>=2*detectorLens;
    const width=native?(fullDetector?2*detectorLens:size):sample.bitmap.width>=3*size?3*size:2*size;
    if(this.next?.sample===sample&&this.next.width===width&&this.next.native===native)return this.next.input;
    const fallbackWidth=native?size:2*size;
    const input=typeof Worker==='function'&&typeof OffscreenCanvas==='function'&&!this.failed?
      this.compress(source,width,2*size,fallbackWidth):this.onCanvas(source,width,fallbackWidth).then(blob=>({blob}));
    input.catch(()=>{});
    this.next={sample,width,native,input};return input;
  }
  async compress(source,width,smallWidth,fallbackWidth){
    let bitmap;
    try{
      bitmap=await createImageBitmap(source,{resizeWidth:width,resizeHeight:Math.round(width*source.height/source.width),resizeQuality:'medium'});
      if(this.closed)throw Error('Camera input closed');
      if(!this.worker){
        this.worker=new Worker(new URL('./street_input_worker.js',import.meta.url));
        this.worker.onmessage=({data})=>{
          const job=this.jobs.get(data.id);if(!job)return;
          this.jobs.delete(data.id);
          if(data.error){this.failed=true;job.reject(Error(data.error));}else job.resolve(data);
        };
        this.worker.onerror=()=>{
          this.failed=true;this.worker.terminate();this.worker=null;
          for(const job of this.jobs.values())job.reject(Error('Camera JPEG worker failed'));
          this.jobs.clear();
        };
      }
      const id=++this.serial;
      return await new Promise((resolve,reject)=>{
        this.jobs.set(id,{resolve,reject});
        try{this.worker.postMessage({id,bitmap,width,smallWidth,fallbackWidth},[bitmap]);}
        catch(error){this.jobs.delete(id);reject(error);}
      });
    }catch(error){
      if(this.closed)throw error;
      this.failed=true;
      if(source.width>0)return {blob:await this.onCanvas(source,width,fallbackWidth)};
      throw error;
    }finally{bitmap?.close();}
  }
  onCanvas(source,width,fallbackWidth){
    const canvas=this.free.pop()??(typeof OffscreenCanvas==='function'?new OffscreenCanvas(width,width):document.createElement('canvas'));
    const aspect=source.height/source.width,height=Math.round(width*aspect);
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    canvas.getContext('2d',{alpha:false}).drawImage(source,0,0,width,height);
    const encode=(image,quality)=>image.convertToBlob?image.convertToBlob({type:'image/jpeg',quality}):
      new Promise(resolve=>image.toBlob(resolve,'image/jpeg',quality));
    return encode(canvas,.91).then(blob=>{
      if(blob&&blob.size<=2*1024*1024)return blob;
      const small=document.createElement('canvas');small.width=fallbackWidth;small.height=Math.round(fallbackWidth*aspect);
      small.getContext('2d').drawImage(canvas,0,0,small.width,small.height);
      return encode(small,.86);
    }).finally(()=>{if(this.free.length<2)this.free.push(canvas);});
  }
}
export class UrbanPerceptionPanel {
  constructor(text,isReplayPlaying=()=>false) {
    this.text=text;this.mode='atlas';this.epoch=0;
    this.isReplayPlaying=isReplayPlaying;
    const el=id=>document.getElementById(id);
    this.status=el('urban-status');this.output=el('urban-atlas');this.context=this.output.getContext('2d');
    this.canvas=el('urban-projection');this.input=document.createElement('canvas');this.inputContext=this.input.getContext('2d');
    this.select=el('urban-view');this.select.onchange=()=>{
      const frozen=this.evidence.open;
      this.mode=this.select.value;
      this.displayTimes=[];
      if(this.mode!=='spatial_material')this.nextMaterialLook=null;
      if(frozen)this.setInspection(false);else this.compose();
    };
    this.mode=this.select.value;
    this.legend=el('urban-axes');this.raw=el('urban-original');this.raw.onchange=()=>this.compose();
    this.photoBackground=el('urban-photo-background');this.photoBackground.onchange=()=>this.draw();
    this.materialControls=el('material-controls');this.materialDisplay=el('material-display');
    this.materialDisplay.onchange=()=>this.draw();
    this.trafficFocus=el('traffic-focus');
    this.trafficKind=el('traffic-kind');
    this.trafficKind.onchange=()=>{
      this.focusKind=this.trafficKind.value;
      if(this.spatial.focusedTrack!=null){
        this.spatial.resetCamera();this.spatial.focusTraffic(focusLabels[this.focusKind]);
      }
      this.syncTrafficFocus();this.onFocusChange?.();
    };
    this.trafficFocus.onclick=()=>{this.wantTrafficFocus=false;this.spatial?.focusTraffic(focusLabels[this.focusKind]);this.syncTrafficFocus();};
    this.classLegend=document.querySelector('#urban-panel .urban-legend');
    this.spatialCanvas=el('metric-scene');this.spatialInfo=el('metric-summary');
    this.objectTable=el('scene-objects');this.objectRows=el('scene-object-rows');this.objectCounts=el('object-counts');
    el('frame-all-objects').onclick=()=>this.spatial?.frameObjects(this.tracks??[]);
    this.objectRows.onclick=e=>{
      const image=e.target.closest('button[data-photo-track]');
      if(image){this.setInspection(true,'object',Number(image.dataset.photoTrack));return;}
      const button=e.target.closest('button[data-track]');
      if(button)this.spatial?.frameObjects(this.tracks??[],Number(button.dataset.track));
    };
    this.evidence=new SurfacePhotoInspector(this.spatialCanvas,text,(value,kind)=>this.setInspection(value,kind),(u,v)=>this.inspectPoint(u,v));
    this.evidence.objects.onchange=()=>this.showObjectPhoto();
    this.saveMap=el('export-observed-map');this.saveMap.onclick=()=>{
      if(!this.mapData?.positions.length||!this.map)return;
      const url=URL.createObjectURL(new Blob([this.map.ply()],{type:'application/octet-stream'}));
      const a=document.createElement('a');a.href=url;a.download='aerodt-observed-'+Math.round(this.map.time*1000)+'.ply';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
  }
  setActive(value){
    if(this.active===value)return;
    clearTimeout(this.replayRetry);
    this.active=value;this.epoch++;this.pending=null;
    this.view?.setActive(false);
    if(value){this.retryAt=0;this.frame(this.latest);}
    else{this.controller?.abort();this.projectionController?.abort();this.streetWorker?.terminate();this.streetWorker=null;this.clear(true);}
  }
  clear(keepTracking=false){
    this.closeLiveWorker();this.liveFrames=null;
    this.loadingLive=this.livePosting=null;this.liveFailed=false;
    clearTimeout(this.liveRetry);
    this.liveFailures=0;this.liveRetryAt=0;this.limitedUntil=0;
    delete this.status.dataset.busyFrames;delete this.status.dataset.cameraRetries;delete this.status.dataset.cameraFallback;
    this.lastDetailTime=null;
    this.nextInference?.controller.abort();this.nextInference=null;
    this.streetJpeg?.dispose();this.streetJpeg=null;
    this.displayTimes=[];
    this.objectTable.hidden=true;this.objectRows.replaceChildren();this.tableTracks=null;
    this.saveMap.hidden=true;
    this.materialControls.hidden=true;delete this.spatialInfo.dataset.material;
    this.trafficFocus.hidden=this.trafficKind.hidden=true;delete this.spatialInfo.dataset.traffic;
    if(this.spatial?.focusedTrack!=null)this.spatial.resetCamera();
    this.evidence.setOpen(false);this.evidence.button.hidden=this.evidence.objectsButton.hidden=true;this.photoBackground.disabled=false;this.spatial?.clearPhotoPick();
    delete this.status.dataset.frame;
    delete this.status.dataset.modelScene;
    delete this.spatialInfo.dataset.matches;
    delete this.spatialInfo.dataset.triangles;
    delete this.spatialInfo.dataset.surfaces;
    delete this.status.dataset.latency;
    delete this.status.dataset.spatialHz;
    delete this.status.dataset.nativeBirds;
    delete this.spatialInfo.dataset.objects;
    this.hasImage=false;this.mask?.close();this.mask=null;this.labelPixels=this.intervalPixels=null;this.view?.setActive(false);
    this.output.hidden=this.canvas.hidden=this.legend.hidden=true;
    this.spatialCanvas.hidden=this.spatialInfo.hidden=true;
    if(!keepTracking)this.tracker=null;
    this.metric=null;this.birds=[];this.tracks=[];
    this.status.textContent=this.text('도심 카메라 프레임 대기','Waiting for urban camera frames');
  }
  frame(sample){
    this.latest=sample;
    if(!sample){clearTimeout(this.replayRetry);this.controller?.abort();this.projectionController?.abort();this.streetWorker?.terminate();this.streetWorker=null;this.tracker=null;this.map=null;this.mapData=null;this.materialMap=null;this.projector=null;this.stereoFrame=null;}
    if(!this.active)return;
    if(!sample||!sample.observation?.scene?.startsWith('urban_')){
      this.epoch++;this.controller?.abort();this.clear();
      if(sample)this.status.textContent=this.text('시험 환경에서 도심을 선택하세요.','Select a city flight environment.');
      return;
    }
    if(sample.observation.version===2 && !sample.observation.navigation_source){
      this.epoch++;this.controller?.abort();this.clear();
      this.status.textContent=this.text('GNSS와 관성 자세 정렬 대기','Waiting for GNSS and inertial alignment');
      return;
    }
    // A recording is answered as the flight was, by the six-lens traffic detector: the surface model the older
    // replay asked for (`/mask`) is no longer kept (2026-12-12).
    if((sample.liveStreet||sample.physical)&&this.streetOnly&&!this.liveFailed&&typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
      this.submitLive(sample);return;
    }
    if(this.busy&&!this.evidence.open&&this.onCameraSlot&&this.streetOnly&&!sample.replay&&this.pedestrianViews!==false&&
       sample.observation.model_id==='camera'&&this.activeModel?.size&&sample.sequence!==this.cameraSequence&&this.streetJpeg){
      this.prepareNextInference(sample);
    }
    if(!this.evidence.open&&!this.busy&&Date.now()>=(this.retryAt??0))void this.infer(sample);
  }
  liveFrameLimit(){return this.waterfront&&this.activeModel?.wide_traffic?.rgba?5:4;}
  selectLandingPoint(point){
    this.landingSelectionId=(this.landingSelectionId??0)+1;
    this.liveWorker?.postMessage({landingSelection:point,landingSelectionId:this.landingSelectionId});
  }
  liveCapacity(){
    const now=performance.now();
    return now<(this.liveRetryAt??0)?0:now<(this.limitedUntil??0)?2:this.liveFrameLimit();
  }
  closeLiveWorker(){
    this.liveWorker?.terminate();this.liveWorker=null;
    this.pendingInspection?.reject(Error('Camera inspection closed'));this.pendingInspection=null;
  }
  readPackedPreview(pixels,side){
    if(!this.liveWorker)return openWideTrafficPhoto(pixels,side);
    if(this.pendingInspection)return Promise.reject(Error('Camera inspection is busy'));
    return new Promise((resolve,reject)=>{
      this.pendingInspection={resolve,reject};
      try{this.liveWorker.postMessage({inspectPacked:pixels,side});}
      catch(error){this.pendingInspection=null;reject(error);}
    });
  }
  submitLive(sample){
    if(sample.pixels&&!sample.pixels.byteLength)return;
    const epoch=this.epoch;
    const fail=error=>{
      if(epoch!==this.epoch||this.liveFailed)return;
      this.closeLiveWorker();this.liveFrames=null;this.loadingLive=null;this.liveFailed=true;
      this.status.dataset.cameraFallback=String(error?.message??error);
      if(this.active&&this.latest&&!this.latest.wideOnly)this.frame(this.latest);
      this.onCameraSlot?.();
    };
    if(!this.liveWorker){
      if(this.loadingLive)return;
      this.loadingLive=fetch(api+'/training',{cache:'no-store',signal:AbortSignal.timeout(15000)})
        .then(async response=>{
          if(!response.ok)throw Error('Model registry '+response.status);
          const model=(await response.json()).campus;
          if(epoch!==this.epoch)return;
          if(!calibratedFor(model,sample.observation.rig))throw Error('Camera calibration mismatch');
          const worker=this.liveWorker=new Worker(workspaceUrl(new URL('./live_street_worker.js',import.meta.url)),{type:'module'});
          this.liveFrames=new Map();this.activeModel=model;
          this.liveRoadMap=this.roadMapFor?.(sample.observation)??null;
          const checked=key=>model[key]?.source_sha256===model.sha256?model[key]:null;
          worker.postMessage({model:{run_id:model.run_id,size:model.size,street_detector_lens_px:model.street_detector_lens_px,wide:model.wide_traffic,ground_contact:checked('ground_contact'),
            lamp_observation:checked('lamp_observation'),road_user_observation:checked('road_user_observation'),landing:Boolean(this.landing),
            traffic_tracker:new URLSearchParams(location.search).get('tracker')},
            roadMap:this.liveRoadMap});
          worker.onerror=fail;
          worker.onmessage=({data})=>{
            if(data.type==='camera-inspection'){
              const job=this.pendingInspection;
              if(worker!==this.liveWorker||!job){data.bitmap?.close();return;}
              this.pendingInspection=null;
              if(data.bitmap)job.resolve(data.bitmap);else job.reject(Error(data.error));
              return;
            }
            const row=this.liveFrames?.get(data.sequence);
            if(epoch!==this.epoch||!row){data.preview?.close();data.landing?.bitmap?.close();return;}
            this.liveFrames.delete(data.sequence);
            if(data.pixelBuffer)row.recyclePixels?.(data.pixelBuffer);
            if(data.error){fail(Error(data.error));return;}
            if(data.busy||data.retried){
              this.limitedUntil=performance.now()+1500;
              const key=data.busy?'busyFrames':'cameraRetries';
              this.status.dataset[key]=String(Number(this.status.dataset[key]??0)+1);
            }
            if(data.busy){
              if(data.notice){
                // The worker names the server's refusal by its code: said in the viewer's language here.
                const code=/inference (\d{3})$/.exec(data.notice)?.[1];
                const notice=code?this.text('카메라 인식 서버 응답 '+code,data.notice):data.notice;
                this.status.textContent=notice;this.onStreetError?.(notice);
                this.liveFailures=Math.min(4,(this.liveFailures??0)+1);
                const delay=125*2**(this.liveFailures-1);
                this.liveRetryAt=performance.now()+delay;
                clearTimeout(this.liveRetry);
                this.liveRetry=setTimeout(()=>{if(this.active&&this.epoch===epoch)this.onCameraSlot?.();},delay+1);
              }
              this.onCameraSlot?.();return;
            }
            if(this.liveFailures){this.liveFailures=0;this.liveRetryAt=0;clearTimeout(this.liveRetry);}
            let retained=false;
            try{
              this.renderedFrame=data.sequence;this.renderedModel=model.run_id;this.hasImage=true;
              this.observation=row.observation;this.tracks=data.tracks;
              // What the exposure's six pictures weigh (raw and as JPEG), beside the recognition result's bytes.
              if(data.picture)this.exposurePicture=data.picture;
              Object.assign(this.status.dataset,{frame:String(data.sequence),modelScene:'campus',
                latency:String(Date.now()-row.observation.captured_at_ms),opticalTimes:data.timings.join(','),
                opticalPass:row.native?'traffic':'detail',captureSide:String(row.width)});
              const side=row.width;
              const preview=data.packedPreview?{width:2*side,height:3*side,
                readBitmap:this.readPackedPreview.bind(this,data.packedPreview,side)}:data.preview;
              const result=this.onStreetObjects?.(row.observation,data.tracks,preview,data.sequence,true,data.detail,true,data.landing);
              retained=Boolean(result);
              result?.recycle?.close?.();
              this.status.textContent=this.text('추론 프레임 ','Inference frame ')+data.sequence+', '+row.width+' × '+row.height;
            }finally{if(!retained)data.preview?.close();data.landing?.bitmap?.close();this.onCameraSlot?.();}
          };
          this.loadingLive=null;
          if(this.latest?.liveStreet||this.latest?.physical)this.submitLive(this.latest);
        }).catch(fail);
      return;
    }
    if(this.cameraSequence===sample.sequence||this.liveFrames.size>=this.liveFrameLimit())return;
    const worker=this.liveWorker,pose=sample.observation,time=pose.time_s;
    // The receiver's map loads independently of the first camera frame.
    // Register known roads and trees as soon as the navigation anchor exists.
    if(!this.liveRoadMap){
      this.liveRoadMap=this.roadMapFor?.(pose)??null;
      if(this.liveRoadMap)worker.postMessage({roadMap:this.liveRoadMap});
    }
    const native=sample.pass?sample.pass==='traffic':this.lastDetailTime!=null&&time>this.lastDetailTime&&time-this.lastDetailTime<.72;
    if(!native)this.lastDetailTime=time;
    this.cameraSequence=sample.sequence;
    this.liveFrames.set(sample.sequence,{native,observation:pose,width:sample.width,height:sample.height,recyclePixels:sample.recyclePixels});
    const pixels=sample.pixels;
    const wide=Boolean((pixels||sample.physical)&&this.activeModel.wide_traffic);
    const snapshot=pixels?Promise.resolve(null):
      createImageBitmap(wide?sample.physical:this.activeModel.street_axial_cameras&&sample.atlas?sample.atlas:sample.bitmap);
    snapshot.catch(()=>{});
    this.livePosting=(this.livePosting??Promise.resolve()).then(()=>snapshot).then(bitmap=>{
      if(epoch!==this.epoch||worker!==this.liveWorker){bitmap?.close();return;}
      // still: a paused replay's one exposure, whose road users are shown without the exposures around it.
      worker.postMessage({sequence:sample.sequence,pose,bitmap,pixels,native,wide,still:Boolean(sample.replay&&!this.isReplayPlaying?.()),
        groundScan:sample.groundScan,deferPreview:Boolean(this.deferWidePreview?.()),
        waterfront:this.waterfront,aircraft:Boolean(this.identifyAircraft?.(pose)),
        vehicleVerificationArea:wide?this.landingVehicleArea?.():undefined,
        captureTerrain:Boolean(this.wantsTerrain?.()),terrain:native?null:this.terrainFor?.(pose),sites:this.landmarksFor?.(pose)??[]},
      pixels?[pixels.buffer]:[bitmap]);
      this.onCameraSlot?.();
    }).catch(fail);
  }
  nativePass(sample){
    if(!this.onCameraSlot||!Number.isFinite(sample.observation.time_s))return false;
    const time=sample.observation.time_s;
    if(this.lastDetailTime!=null&&time>this.lastDetailTime&&time-this.lastDetailTime<.48)return true;
    this.lastDetailTime=time;
    return false;
  }
  prepareNextInference(sample){
    if(this.nextInference?.sample===sample)return;
    this.nextInference?.controller.abort();
    const controller=new AbortController(),model=this.activeModel;
    const native=this.nativePass(sample);
    const axial=Boolean(sample.atlas&&model.street_axial_cameras);
    const encoded=this.streetJpeg.prepare(sample,model.size*2,native,model.street_detector_lens_px,axial);
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
    const query=new URLSearchParams({frame:sample.sequence,metric:model.schema_version>=2,scene:'campus',
      instances:true,[native?'native_pass':'pedestrian_views']:true});
    if(axial)query.set('axial','true');
    if(axial&&sample.atlas.height===2*sample.atlas.width)query.set('lateral','true');
    if(!native&&Number.isFinite(sample.observation.time_s))query.set('survey',Math.max(0,Math.round(sample.observation.time_s/.72)));
    for(const field of ['height_m','pitch_deg','roll_deg'])query.set(field,sample.observation[field]);
    const headers=['localhost','127.0.0.1','[::1]'].includes(location.hostname)?{Accept:opticalPlanes}:undefined;
    const result=encoded.then(async({blob,rgb})=>{
      const res=await fetch(api+'/mask?'+query,{method:'POST',body:blob,headers,signal});
      return {res,rgb,raw:res.ok&&isNumeric(res)?await res.arrayBuffer():null};
    });
    result.catch(()=>{});
    this.nextInference={sample,model:model.run_id,native,result,controller};
  }
  async infer(sample){
    this.busy=true;const epoch=this.epoch;
    const controller=this.controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
    let mask,labelPixels,intervalPixels,streetDetail,sites,aircraft,retryExposure=false;
    try {
      if(!this.registry||Date.now()>=(this.refreshAt??0)){
        const res=await fetch(api+'/training',{signal,cache:'no-store'});if(!res.ok)throw Error('HTTP '+res.status);
        this.registry=await res.json();this.detail=this.registry.detail;this.refreshAt=Date.now()+15000;
        sample=this.latest;
      }
      if(epoch!==this.epoch||!sample?.bitmap)return;
      const campus=sample.observation.version===2&&sample.observation.model_id==='camera';
      if(campus&&!calibratedFor(this.registry.campus,sample.observation.rig)){
        this.clear();
        throw Error(this.text('이 렌즈 배치에 맞는 캠퍼스 모델을 기다리는 중','Waiting for a campus model calibrated for these lenses'));
      }
      const selected=campus?this.registry.campus:this.registry.active;
      if(!selected)throw Error(this.text('학습 모델 준비 중, ','Training model, ')+(this.registry.status?.phase??'waiting'));
      if(this.activeModel?.run_id!==selected.run_id){
        this.projector=this.map=this.mapData=this.materialMap=this.tracker=this.stereoFrame=null;this.activeModel=selected;
      }
      this.campus=Boolean(campus);
      const size=this.activeModel.size*2;
      if(this.input.width!==size){this.input.width=this.input.height=size;}
      // Freeze one RGB exposure until its corresponding prediction has returned.
      this.exposure??=document.createElement('canvas');
      const detailed=campus&&this.streetOnly&&(!sample.replay||Boolean(sample.atlas))&&this.pedestrianViews!==false;
      const axial=Boolean(detailed&&sample.atlas&&selected.street_axial_cameras);
      const source=axial?sample.atlas:sample.bitmap;
      const frozenWidth=this.streetOnly?Math.min(1792,source.width):source.width;
      const frozenHeight=Math.round(source.height*frozenWidth/source.width);
      if(this.exposure.width!==frozenWidth||this.exposure.height!==frozenHeight){
        this.exposure.width=frozenWidth;this.exposure.height=frozenHeight;
      }
      this.exposure.getContext('2d').drawImage(source,0,0,frozenWidth,frozenHeight);
      if(!detailed)this.inputContext.drawImage(sample.bitmap,0,0,size,size);
      const pending=detailed&&this.nextInference?.sample===sample&&this.nextInference.model===selected.run_id?this.nextInference:null;
      if(pending){this.nextInference=null;signal.addEventListener('abort',()=>pending.controller.abort(),{once:true});}
      const native=detailed&&(pending?.native??this.nativePass(sample));
      const encoded=pending?null:detailed?(this.streetJpeg??=new StreetCameraJpeg()).prepare(sample,size,native,selected.street_detector_lens_px,axial):
        new Promise(resolve=>this.input.toBlob(resolve,'image/jpeg',.97));
      this.cameraSequence=sample.sequence;
      this.onCameraSlot?.();
      const photograph=await encoded;
      const jpeg=detailed?photograph?.blob:photograph;
      if(epoch!==this.epoch||signal.aborted)return;
      const metric=this.activeModel.schema_version>=2;
      const classifyBirds=Boolean(this.detail&&!campus&&!['spatial_photo','spatial_map','spatial_material'].includes(this.mode));
      const query=new URLSearchParams({frame:sample.sequence,metric});
      if(axial)query.set('axial','true');
      if(axial&&sample.atlas.height===2*sample.atlas.width)query.set('lateral','true');
      if(campus){
        query.set('scene','campus');
        if(detailed){
          query.set(native?'native_pass':'pedestrian_views','true');
          if(!native&&Number.isFinite(sample.observation.time_s))query.set('survey',Math.max(0,Math.round(sample.observation.time_s/.72)));
        }
        if(this.streetOnly||this.mode==='spatial'||this.mode==='spatial_top')query.set('instances','true');
        for(const field of ['height_m','pitch_deg','roll_deg'])query.set(field,sample.observation[field]);
      }
      const local=campus&&['localhost','127.0.0.1','[::1]'].includes(location.hostname);
      const headers=local?{Accept:detailed?opticalPlanes:opticalRgba}:undefined;
      const [{res,raw:downloaded,rgb:prefetchedRgb},birds]=await Promise.all([pending?.result??fetch(api+'/mask?'+query,{method:'POST',body:jpeg,signal,headers}).then(res=>({res})),
        classifyBirds?this.nativeBirds():Promise.resolve([])]);
      if(epoch!==this.epoch)return;
      if(res.status===429){
        this.retryAt=Date.now()+450;
        retryExposure=true;
        if(!this.hasImage)this.status.textContent=this.text('추론 순서 대기','Waiting for inference');
        return;
      }
      if(!res.ok){if(res.status===422||res.status===503)this.registry=null;throw Error('HTTP '+res.status);}
      if(Number(res.headers.get('X-Flight-Frame'))!==sample.sequence)throw Error('Frame mismatch');
      if(res.headers.get('X-Model-Run')!==selected.run_id){this.registry=null;retryExposure=true;return;}
      let raw=downloaded??(campus&&isNumeric(res)?await res.arrayBuffer():null);
      if(raw&&res.headers.get('Content-Type')===opticalPlanes)raw=expandOpticalPlanes(raw,size);
      if(!raw)mask=await createImageBitmap(await res.blob());
      // During continuous playback, inference may outlast the frame interval.
      // The frozen exposure, its pose and its prediction still belong together.
      // A seek changes the epoch and a paused frame must match the selected sample.
      if(epoch!==this.epoch||(sample.replay&&sample!==this.latest&&!this.isReplayPlaying()))return;
      this.birds=birds;
      if(metric){
        const height=campus?2*size:size;
        let pixels;
        if(raw){
          const bytes=4*size*size;
          if(raw.byteLength!==2*bytes)throw Error('Unexpected optical result shape');
          pixels=new ImageData(new Uint8ClampedArray(raw,0,bytes),size,size);
          intervalPixels=new Uint8ClampedArray(raw,bytes,bytes);
        }else{
          if(mask.width!==size||mask.height!==height)throw Error('Unexpected optical result shape');
          this.packed??=document.createElement('canvas');
          if(this.packed.width!==size||this.packed.height!==height){this.packed.width=size;this.packed.height=height;}
          const ctx=this.packed.getContext('2d',{willReadFrequently:true});
          ctx.drawImage(mask,0,0);
          pixels=ctx.getImageData(0,0,size,size);
          if(campus)intervalPixels=ctx.getImageData(0,size,size,size).data;
        }
        let rgb=prefetchedRgb??photograph?.rgb;
        if(!rgb){
          if(detailed)this.inputContext.drawImage(this.exposure,0,0,frozenWidth,frozenWidth,0,0,size,size);
          rgb=this.inputContext.getImageData(0,0,size,size).data;
        }
        const intervals=intervalPixels??null;
        const ground=selected.ground_contact;
        const instances={legacy:JSON.parse(res.headers.get('X-AeroDT-Instances')??'[]'),
          street:JSON.parse(res.headers.get('X-AeroDT-Street-Objects')??'null'),
          detail:JSON.parse(res.headers.get('X-AeroDT-Pedestrian-Views')??'null')};
        this.semanticOnly=query.has('instances')&&!res.headers.has('X-AeroDT-Instance-Model')&&!instances.street;
        streetDetail={...instances.detail,native:instances.legacy};
        if(this.streetOnly&&campus&&!sample.replay){
          sites=this.landmarksFor?.(sample.observation)??[];aircraft=Boolean(this.identifyAircraft?.(sample.observation));
        }
        if(sites&&!this.workerUnavailable&&typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
          const image=aircraft||sites.length?await createImageBitmap(this.exposure,0,0,frozenWidth,frozenWidth):null;
          const inputs={sequence:sample.sequence,model:selected.run_id,pose:sample.observation,size:size/2,
            pixels:pixels.data,intervals,rgb,instances,image,aircraft,sites,native,
            ground:ground?.version===1&&ground.source_sha256===selected.sha256?ground:null,
            lamp:selected.lamp_observation?.source_sha256===selected.sha256?selected.lamp_observation:null,
            road:selected.road_user_observation?.source_sha256===selected.sha256?selected.road_user_observation:null};
          const photo=this.exposure;
          this.exposure=this.spareStreetCanvas??document.createElement('canvas');this.spareStreetCanvas=null;
          await this.queueStreet(inputs,photo,sample,epoch,signal);
          return;
        }
        if(this.projector?.size!==size/2)this.projector=new MetricProjection(sample.observation.rig,size/2);
        const observationMetric=this.projector.observe(pixels.data,rgb,sample.observation,intervals,
          campus&&ground?.version===1&&ground.source_sha256===selected.sha256?ground:null,instances,query.has('instances'),
          selected.lamp_observation?.source_sha256===selected.sha256?selected.lamp_observation:null,
          selected.road_user_observation?.source_sha256===selected.sha256?selected.road_user_observation:null);
        if(campus&&!this.streetOnly&&['spatial_material','spatial_photo'].includes(this.mode)){
          const pose=sample.observation;
          this.stereoReader??=new StereoExposureReader();
          const current=this.stereoReader.read(this.exposure,pose,this.projector.size);
          let previous=this.stereoFrame;
          if(!stereoBaseline(previous?.pose,pose)&&sample.replay&&!this.isReplayPlaying()&&this.replayReference){
            try{previous=await this.replayReference(pose,this.projector.size,signal,this.stereoReader);}
            catch{previous=null;}
            if(epoch!==this.epoch||sample!==this.latest)return;
          }
          observationMetric.photo=addFacadeStereo(observationMetric.photo,pose.rig,this.projector.size,pixels.data,intervals,current,previous);
          if(!this.stereoFrame||stereoBaseline(this.stereoFrame.pose,pose)||pose.time_s-this.stereoFrame.pose.time_s>=4||
            pose.time_s<=this.stereoFrame.pose.time_s)this.stereoFrame=current;
        }
        this.metric=observationMetric;
        if(sample.observation.navigation_source&&!this.streetOnly){
          this.map??=new DroneObservedMap();
          this.map.integrate(this.metric.staticRays,sample.observation,sample.observation.rig);
          this.mapData=null;
        }
        if(birds.length)addBirdObservations(this.metric.objects,birds,sample.observation.rig,sample.observation);
        labelPixels=pixels;mask?.close();mask=null;
      }
      this.labelPixels=labelPixels;this.intervalPixels=intervalPixels;this.overlayReady=false;
      this.mask?.close();this.mask=mask;mask=null;
      [this.base,this.exposure]=[this.exposure,this.base];
      this.observation=sample.observation;this.renderedFrame=sample.sequence;this.renderedModel=selected.run_id;
      this.hasImage=true;this.updateTracks();
      if(this.streetOnly){
        let tracks=this.tracks??[];
        if(sites&&(sites.length||aircraft)){
          this.streetLights??=new CameraAircraftLights();this.streetLandmarks??=new CameraStreetLandmarks();
          const {pixels,side}=this.streetLights.readPixels(this.base),pose=this.observation;
          if(aircraft)tracks=[...tracks,...this.streetLights.observations(pixels,side,pose)];
          const hits=streetLandmarkEvidence(sites,this.projector,pose,pixels,side,labelPixels.data);
          tracks=this.streetLandmarks.merge(tracks,sites,hits,pose);
        }
        this.onStreetObjects?.(this.observation,tracks,this.base,this.renderedFrame,Boolean(sites),streetDetail);
      }
      else this.compose();
      this.status.textContent=this.text('추론 프레임 ','Inference frame ')+sample.sequence+
        ', RGB '+sample.width+' × '+sample.height+', '+this.text('모델 입력 ','Model input ')+
        this.activeModel.size+' × '+this.activeModel.size+', '+res.headers.get('X-Model-Run');
      this.status.dataset.frame=String(sample.sequence);
      this.status.dataset.modelScene=campus?'campus':'synthetic';
      if(campus)this.status.textContent+=this.text(', 실사 거리 모델',', campus distance model');
      this.status.dataset.nativeBirds=String(birds.length);
      if(classifyBirds)this.status.textContent+=', '+(this.detailError?this.text('원본 패치 오류','Native patch error'):this.text('원본 패치 새 ','Native bird patches ')+birds.length);
      if(sample.observation.captured_at_ms&&!sample.replay){
        this.status.dataset.latency=String(Date.now()-sample.observation.captured_at_ms);
        this.status.textContent+=', '+this.text('촬영→표시 ','Capture to display ')+this.status.dataset.latency+' ms';
      }
      if(!sample.replay&&(this.mode==='spatial'||this.mode==='spatial_top')&&this.spatial){
        const now=performance.now();
        this.displayTimes=(this.displayTimes??[]).filter(t=>now-t<=3000);
        this.displayTimes.push(now);
        if(this.displayTimes.length>=2){
          const hz=1000*(this.displayTimes.length-1)/(now-this.displayTimes[0]);
          this.status.dataset.spatialHz=hz.toFixed(1);
          this.status.textContent+=', 3D '+hz.toFixed(1)+' Hz';
        }else delete this.status.dataset.spatialHz;
      }else delete this.status.dataset.spatialHz;
    } catch(error) {
      if(epoch===this.epoch){this.status.textContent=error.message;this.retryAt=Date.now()+2500;
        if(this.streetOnly)this.onStreetError?.(error.message);}
    } finally {
      mask?.close();this.busy=false;
      if(this.active&&this.streetOnly&&!sample?.replay&&!this.evidence.open&&this.latest&&this.latest!==sample&&Date.now()>=(this.retryAt??0))
        queueMicrotask(()=>{if(!this.busy)this.frame(this.latest);});
      else this.onCameraSlot?.();
      // A paused replay has no incoming frame to wake inference after contention or an overlapping seek.
      if(this.active && this.latest?.replay && !this.evidence.open &&
          (retryExposure || sample!==this.latest || epoch!==this.epoch)){
        clearTimeout(this.replayRetry);
        this.replayRetry=setTimeout(()=>this.frame(this.latest),Math.max(0,(this.retryAt??0)-Date.now())+1);
      }
    }
  }
  async queueStreet(inputs,photo,sample,epoch,requestSignal){
    // As soon as this exposure enters geometry processing, the following exposure can use the inference server.
    // Only one response waits for the worker. Its FIFO ordering also owns the optical track history.
    if(this.projection)await this.projection;
    if(epoch!==this.epoch||requestSignal.aborted){inputs.image?.close();return;}
    const controller=this.projectionController=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    let recycle=photo;
    inputs.captureTerrain=Boolean(this.wantsTerrain?.());
    if(!inputs.native)inputs.terrain=this.terrainFor?.(sample.observation);
    this.projection=this.projectStreet(inputs,signal).then(tracks=>{
      if(epoch!==this.epoch||signal.aborted)return;
      this.observation=sample.observation;this.renderedFrame=sample.sequence;this.renderedModel=inputs.model;
      this.hasImage=true;this.metric=null;this.tracks=tracks;
      const displayed=this.onStreetObjects?.(sample.observation,tracks,photo,sample.sequence,true,{...inputs.instances.detail,native:inputs.instances.legacy},true);
      if(displayed)recycle=displayed.recycle;
      this.status.dataset.frame=String(sample.sequence);this.status.dataset.modelScene='campus';
      this.status.dataset.latency=String(Date.now()-sample.observation.captured_at_ms);
      this.status.textContent=this.text('추론 프레임 ','Inference frame ')+sample.sequence+', RGB '+sample.width+' × '+sample.height+
        ', '+this.text('모델 입력 ','Model input ')+inputs.size+' × '+inputs.size+', '+this.status.dataset.latency+' ms';
    }).catch(error=>{
      if(epoch===this.epoch&&!controller.signal.aborted){this.workerUnavailable=true;this.status.textContent=error.message;this.onStreetError?.(error.message);}
    }).finally(()=>{
      if(epoch===this.epoch)this.spareStreetCanvas=recycle;
      if(this.projectionController===controller){this.projection=null;this.projectionController=null;}
    });
  }
  projectStreet(inputs,signal){
    if(signal.aborted){inputs.image?.close();return Promise.reject(signal.reason);}
    return new Promise((resolve,reject)=>{
      const failed=error=>{this.workerUnavailable=true;this.streetWorker?.terminate();this.streetWorker=null;reject(error);};
      const abort=()=>{this.streetWorker?.terminate();this.streetWorker=null;reject(signal.reason);};
      try{
        const worker=this.streetWorker??=new Worker(new URL('./street_camera_worker.js',import.meta.url),{type:'module'});
        worker.onmessage=({data})=>{
          signal.removeEventListener('abort',abort);
          if(data.sequence!==inputs.sequence||data.error)failed(Error(data.error??'Street exposure mismatch'));
          else{
            inputs.instances.detail={...inputs.instances.detail,terrainMask:data.terrainMask};
            resolve(data.tracks);
          }
        };
        worker.onerror=event=>{signal.removeEventListener('abort',abort);failed(Error(event.message));};
        signal.addEventListener('abort',abort,{once:true});
        const buffers=new Set([inputs.pixels.buffer,inputs.rgb.buffer,inputs.intervals.buffer]);
        if(inputs.image)buffers.add(inputs.image);
        worker.postMessage(inputs,[...buffers]);
      }catch(error){signal.removeEventListener('abort',abort);inputs.image?.close();failed(error);}
    });
  }
  objectSources(){
    if(!['spatial','spatial_top'].includes(this.mode))return this.metric?.cameraObjects??[];
    const side=this.projector?.size;
    if(!side)return [];
    return (this.tracks??[]).filter(t=>t.imageRegion&&t.age===0).map(t=>{
      const {cam,box:[l,y,r,b]}=t.imageRegion;
      return {cam,label:t.label,track:t.id,u:(l+r)/(2*side),v:(y+b)/(2*side),width:(r-l)/side,height:(b-y)/side};
    });
  }
  setInspection(value,kind='surface',trackId=null){
    if(value&&kind==='surface'&&(!this.spatial||!this.metric?.photo||this.mode!=='spatial_photo'))return;
    const sources=value&&kind==='object'?this.objectSources():[];
    if(value&&kind==='object'&&!sources.length)return;
    this.inspectedObjects=sources;
    this.epoch++;this.controller?.abort();
    this.evidence.setOpen(value,kind);this.photoBackground.disabled=value;
    this.spatial?.clearPhotoPick();this.compose();
    if(value){
      this.status.textContent=this.text('원본 대조 중, 고정 프레임 ','Inspecting original, frozen frame ')+this.renderedFrame;
      this.evidence.panel.dataset.frame=String(this.renderedFrame);
      if(kind==='object'){
        const labels=this.text(...campusNames),width=this.base.width/2;
        this.evidence.objects.replaceChildren(...sources.map((o,i)=>{
          const lens=this.text(...lensNames[this.observation.rig.mounts[o.cam].id]);
          return new Option((o.track?'#'+o.track+' ':'')+labels[o.label]+', '+lens+', ('+Math.floor(o.u*width)+', '+Math.floor(o.v*width)+') px',String(i));
        }));
        const match=sources.findIndex(o=>o.track===trackId);
        if(match>=0)this.evidence.objects.selectedIndex=match;
        this.showObjectPhoto();return;
      }
      this.evidence.prompt(this.renderedFrame);
      const point=this.spatial.suggestedPhotoPoint();
      if(point)this.inspectPoint(...point);
    }else{
      this.status.textContent=this.text('실시간 추론 재개, 마지막 표시 프레임 ','Live inference resumed, last displayed frame ')+this.renderedFrame;
      this.retryAt=0;this.frame(this.latest);
    }
  }
  showObjectPhoto(){
    if(!this.evidence.open||this.evidence.kind!=='object')return;
    const o=this.inspectedObjects?.[Number(this.evidence.objects.value)];if(!o)return;
    const u=(o.cam%2+o.u)/2,v=(Math.floor(o.cam/2)+o.v)/2;
    const at=sourcePixels(u,v,this.base.width,this.base.height,this.labelPixels.width/2,
      Math.min(768,Math.max(256,Math.ceil(1.25*Math.max(o.width,o.height)*this.base.width/2))));
    const pose=this.observation,lens=this.text(...lensNames[pose.rig.mounts[o.cam].id]);
    const caption=(o.track?'#'+o.track+' ':'')+this.text(...campusNames)[o.label]+', '+lens+', '+this.text('고정 프레임 ','Frozen frame ')+this.renderedFrame+', '+pose.time_s.toFixed(2)+' s';
    const details=this.text('카메라 원본 발췌 ','Source camera crop ')+at.side+' × '+at.side+' px, '+this.text('모델 ','Model ')+this.renderedModel;
    this.evidence.show(at,this.base,caption,details,o.track!=null);
  }
  inspectPoint(u,v){
    if(!this.evidence.open||this.evidence.kind!=='surface')return;
    this.evidence.u=u;this.evidence.v=v;
    const hit=this.spatial.pickPhoto(u,v);
    if(!hit){this.evidence.prompt(this.renderedFrame,false);return;}
    const at=sourcePixels(hit.u,hit.v,this.base.width,this.base.height,this.labelPixels.width/2);
    const pose=this.observation,mount=pose.rig.mounts[at.cam];
    const name=lensNames[mount.id];
    const origin=levelPoint(mount.offset_frd_m,pose);
    const distance=Math.hypot(...hit.point.map((d,i)=>d-origin[i]));
    const index=4*(at.my*this.labelPixels.width+at.mx);
    const label=this.labelPixels.data[index];
    const names=this.campus?this.text(...campusNames):this.text(['배경','사람','물체','새','나무'],['Background','Person','Object','Bird','Tree']);
    const line=[names[label],this.text('렌즈에서 선택 표면까지 ','Selected surface from lens ')+distance.toFixed(2)+' m'];
    if(this.campus&&label!==0){
      const metres=code=>Math.expm1(code/255*Math.log(129)).toFixed(2);
      line.push(this.text('해당 모델 화소의 90% 구간 ','Model pixel 90% interval ')+
        metres(this.intervalPixels[index])+'–'+metres(this.intervalPixels[index+1])+' m');
    }
    const caption=this.text(...name)+', '+this.text('프레임 ','Frame ')+this.renderedFrame+', '+pose.time_s.toFixed(2)+' s, ('+at.x+', '+at.y+') px';
    line.push(this.text('모델 ','Model ')+this.renderedModel);
    this.evidence.show(at,this.base,caption,line.filter(Boolean).join('\n'));
  }
  compose(){
    if(!this.hasImage)return;
    if(this.mode.startsWith('spatial')){this.draw();return;}
    if(this.output.width!==this.base.width)this.output.width=this.output.height=this.base.width;
    this.context.drawImage(this.base,0,0);
    if(!this.raw.checked){
      this.context.globalAlpha=.64;this.context.imageSmoothingEnabled=false;
      this.context.drawImage(this.labelPixels?this.overlay():this.mask,0,0,this.output.width,this.output.height);this.context.globalAlpha=1;
      const side=this.output.width/2;this.context.strokeStyle='#4dacfa';this.context.lineWidth=4;
      for(const b of this.birds??[]){this.context.beginPath();this.context.arc((b.cam%2+b.u)*side,(Math.floor(b.cam/2)+b.v)*side,18,0,Math.PI*2);this.context.stroke();}
    }
    this.draw();
  }
  overlay(){
    if(this.overlayReady)return this.overlayCanvas;
    const image=this.labelPixels;
    this.overlayCanvas??=document.createElement('canvas');
    if(this.overlayCanvas.width!==image.width){
      this.overlayCanvas.width=image.width;this.overlayCanvas.height=image.height;
    }
    const ctx=this.overlayCanvas.getContext('2d');
    const overlay=ctx.createImageData(image.width,image.height);
    const packed=new Uint32Array(overlay.data.buffer);
    for(let i=0;i<packed.length;i++)packed[i]=overlayPalette[image.data[4*i]]??overlayPalette[0];
    ctx.putImageData(overlay,0,0);this.overlayReady=true;
    return this.overlayCanvas;
  }
  async loadMaterial(){
    this.loadingMaterial=true;
    try{
      const response=await fetch('/visual-assets/environment/campus_material_completion.json');
      if(!response.ok)throw Error('HTTP '+response.status);
      const model=await response.json();
      if(model.kind!=='masked_directional_material'||model.reach!==4||
        ![5,6,10].every(label=>model.labels?.[label]?.weights?.length===7&&model.labels[label].weights.every(Number.isFinite)))throw Error('Invalid material model');
      if(this.dead)return;
      this.materialModel=model;this.materialMap?.setModel(model);
    }catch(error){this.materialRetry=Date.now()+15000;this.materialError=error.message;}
    finally{this.loadingMaterial=false;if(!this.dead&&this.mode==='spatial_material')this.draw();}
  }
  drawMaterial(){
    if(!this.materialModel&&!this.loadingMaterial&&Date.now()>=(this.materialRetry??0))void this.loadMaterial();
    this.spatial.setMode(this.mode);
    if(!this.materialMap||this.observation.time_s<this.materialMap.time)this.materialMap=new CameraSurfaceMaterial(this.materialModel);
    if(this.campus&&this.observation.time_s>this.materialMap.time){
      this.materialMap.integrate(this.metric.photo,this.observation,new CameraTexturePixels(this.base));
    }
    const map=this.materialMap,stats=map.stats(),shown=this.materialDisplay.value;
    this.spatial.update({positions:new Float32Array(),colors:new Float32Array(),materialMap:map,materialDisplay:shown,photo:this.metric.photo,
      objectPhoto:this.metric.objectPhoto,contactPhoto:this.metric.contactPhoto},this.observation,this.tracks,this.base,this.photoBackground.checked&&this.campus);
    if(this.nextMaterialLook&&this.campus){
      const {angles,heading}=this.nextMaterialLook;
      const bearing=angles[0]+(Number.isFinite(heading)&&Number.isFinite(this.observation.heading_deg)?heading-this.observation.heading_deg:0);
      this.spatial.pointFromPanorama(bearing,angles[1],angles[2]);
      this.nextMaterialLook=null;
      this.onFocusChange?.();
    }
    this.syncTrafficFocus();
    this.spatialInfo.dataset.material=JSON.stringify(stats);
    if(!this.campus){this.spatialInfo.textContent=this.text('건국대 코스의 카메라 관측이 필요합니다.','Select a campus camera flight.');return;}
    const format=value=>value.toLocaleString();
    this.spatialInfo.textContent=[
      this.text('누적 노출 ','Accumulated exposures ')+format(stats.frames),
      this.text('관측 ','Observed ')+format(stats.observed)+this.text(' 텍셀',' texels'),
      ...(this.metric.photo.facadeStereo?[this.text('두 촬영 시점으로 복원한 외벽 ','Two-view facade ')+
        format(this.metric.photo.facadeStereo.triangles)+this.text('개 면',' triangles')]:[]),
      this.materialModel?this.text('추정색 ','Estimated colour ')+format(stats.generated):
        this.materialError?this.text('보완 모델 읽기 실패 ','Material model unavailable ')+this.materialError:this.text('보완 모델 읽는 중','Loading material model'),
      this.text('재관측으로 교체 ','Replaced by camera ')+format(stats.replaced),
      ...this.trafficSummary(),
      ...(stats.mae===null?[]:[this.text('재관측 RGB 오차 ','Re-observation RGB error ')+stats.mae.toFixed(1)+'/255']),
      ...(this.photoBackground.checked?[this.text('배경은 현재 렌즈 영상 투영','Background projects the current lenses')]:[]),
      ...(shown==='marked'?[this.text('주황색은 보완한 곳','Amber marks estimated colour')]:[])
    ].join(', ');
  }
  trafficSummary(){
    const surface=this.metric?.objectPhoto;
    if(!surface)return [];
    const triangles=surface.indices.length/3;
    const models=this.spatial?.vehicles.instances.size??0;
    const contact=this.spatial?.contactPhoto?.visible?this.metric.contactPhoto:null;
    this.spatialInfo.dataset.traffic=JSON.stringify({triangles,byLabel:surface.byLabel,models,
      sourceObjects:this.metric.cameraObjects.length,groundContact:contact?.regions.length??0});
    const names=this.text(...campusNames);
    const classes=surface.byLabel.flatMap((count,i)=>count?[names[i]]:[]).join(', ');
    const status=triangles?[this.text('현재 촬영 표면 ','Current exposure ')+classes+', '+triangles.toLocaleString()+this.text('개 면',' triangles')]:[];
    if(this.tracks?.some(t=>t.bodyHeadingDeg!=null))status.push(this.text('금색 꺾쇠는 차량 전방, 청록색 선은 1초 이동량',
      'Gold chevron: vehicle front, cyan line: one second of travel'));
    if(this.tracks?.some(t=>[2,11,12].includes(t.label)&&t.bodyHeadingDeg==null))
      status.push(this.text('↔ 차량 모델은 앞뒤 미확정','↔ vehicle model orientation unresolved'));
    if(models)status.push(this.text('차체 모델 보완 ','Fitted vehicle models ')+models+this.text('대',''));
    if(contact?.regions.length){
      const nearest=[...contact.regions].sort((a,b)=>a.interval_m[0]-b.interval_m[0])[0];
      status.push(this.text('지면 접점 추정 ','Ground-contact estimate ')+names[nearest.label]+', '+
        nearest.interval_m.map(x=>x.toFixed(1)).join('–')+' m');
    }
    return status;
  }
  syncTrafficFocus(){
    const regions=this.spatial.frameRegions??[],names=this.text(...campusNames);
    const kinds=Object.keys(focusLabels).filter(k=>regions.some(r=>r.label===focusLabels[k]));
    if(!this.wantTrafficFocus&&!kinds.includes(this.focusKind))this.focusKind='traffic';
    const key=kinds.join(',');
    if(this.kindOptions!==key){
      this.kindOptions=key;
      this.trafficKind.replaceChildren(new Option(this.text('자동 선택','Automatic selection'),'traffic'),
        ...kinds.map(k=>new Option(names[focusLabels[k]],k)));
    }
    this.trafficKind.value=this.focusKind||'traffic';this.trafficKind.hidden=kinds.length<2;
    if(this.wantTrafficFocus&&regions.some(r=>!focusLabels[this.focusKind]||r.label===focusLabels[this.focusKind])){
      this.spatial.focusTraffic(focusLabels[this.focusKind]);this.wantTrafficFocus=false;
    }
    const selected=this.spatial.focusedTrack!=null;
    this.trafficFocus.hidden=!this.spatial.frameRegions?.length;
    const value=String(selected);
    if(this.trafficFocus.getAttribute('aria-pressed')!==value){
      this.trafficFocus.setAttribute('aria-pressed',value);
      this.trafficFocus.textContent=selected?this.text('기체로 돌아가기','Return to aircraft'):this.text('촬영 객체 확대','Focus street object');
      this.onFocusChange?.();
    }
  }
  draw(){
    if(!this.active || !this.hasImage)return;
    const atlas=this.mode==='atlas';
    const spatial=this.mode.startsWith('spatial');
    const mapping=this.mode==='spatial_map';
    const objectView=this.campus&&(this.mode==='spatial'||this.mode==='spatial_top');
    this.objectTable.hidden=!objectView;
    this.materialControls.hidden=this.mode!=='spatial_material';
    this.trafficFocus.hidden=this.trafficKind.hidden=true;delete this.spatialInfo.dataset.traffic;
    this.evidence.objectsButton.hidden=!(objectView||['spatial_photo','spatial_material'].includes(this.mode))||!this.objectSources().length;
    this.evidence.button.hidden=this.mode!=='spatial_photo'||!this.spatial||!(this.metric?.photo?.indices.length||this.metric?.objectPhoto?.indices.length);
    this.photoBackground.parentElement.hidden=!objectView&&!['spatial_photo','spatial_material'].includes(this.mode);
    this.raw.parentElement.hidden=spatial;
    this.classLegend.hidden=spatial;
    if(!spatial && this.classLegend.dataset.scene!==(this.campus?'campus':'synthetic')){
      const names=this.campus?this.text(...campusNames):this.text(['','사람','상자와 콘','새','나무'],['','Person','Crate / cone','Bird','Tree']);
      this.classLegend.replaceChildren(...names.slice(1).map((name,i)=>{
        const span=document.createElement('span');span.style.setProperty('--swatch','rgb('+classColors[i+1].join(',')+')');
        span.textContent=name;return span;
      }));
      this.classLegend.dataset.scene=this.campus?'campus':'synthetic';
    }
    this.saveMap.hidden=!mapping;
    this.saveMap.disabled=!this.mapData?.positions.length;
    this.spatialCanvas.hidden=this.spatialInfo.hidden=!spatial;this.raw.disabled=spatial;
    if(spatial){
      this.output.hidden=this.canvas.hidden=this.legend.hidden=true;this.view?.setActive(false);
      if(!this.metric){this.spatialInfo.textContent=this.text('거리 모델 대기','Waiting for a metric model');return;}
      if(!this.spatial){if(!this.openingSpatial)void this.openSpatial();return;}
      if(this.mode==='spatial_material'){this.drawMaterial();return;}
      if(mapping){
        this.spatial.setMode(this.mode);
        if(this.map?.time===this.observation.time_s)this.mapData??=this.map.localSurface(this.observation);
        const data=this.mapData??{positions:new Float32Array(),colors:new Float32Array()};
        this.saveMap.disabled=!data.positions.length;
        this.spatial.update(data,this.observation,[]);
        this.spatialInfo.dataset.surfaces=String(data.positions.length/3);
        this.spatialInfo.textContent=!this.observation.navigation_source?
          this.text('건국대 코스의 센서 관측이 필요합니다.','This map uses the campus sensor stream.'):
          this.text('누적 표면 ','Observed surfaces ')+data.positions.length/3+', 0.4 m, GNSS / IMU, '+
          (this.map?.frames??0)+this.text('개 노출',' exposures')+(this.map?.full?this.text(', 지도 메모리 한도',', map memory limit'):'');
        return;
      }
      const backgroundVisible=this.photoBackground.checked&&(objectView||!this.evidence.open);
      this.spatial.setMode(this.mode);this.spatial.update(this.metric,this.observation,this.tracks??[],this.base,backgroundVisible);
      if(objectView){
        this.drawObjectList();
        this.spatialInfo.textContent=this.text('격자 2 m, 상자는 관측 범위, 하늘색 선은 1초 이동량',
          '2 m grid, boxes show observed extent, cyan lines show one second of motion');
        return;
      }
      if(this.mode==='spatial_photo'){
        this.syncTrafficFocus();
        const triangles=(this.metric.photo.indices.length+(this.metric.objectPhoto?.indices.length??0))/3;
        this.spatialInfo.dataset.triangles=String(triangles);
        const matches=this.metric.photo.matchedTriangles;
        this.spatialInfo.dataset.matches=String(matches);
        const background=backgroundVisible?this.text('깊이 미확인 영역은 곡면에 투영, ','Surrounding imagery projected on a curved surface, '):'';
        this.spatialInfo.textContent=background+this.text('추정 표면 ','Estimated triangles ')+triangles.toLocaleString()+
          this.text('개, 이전 영상의 색과 명암과 일치 ',', appearance agrees with previous view ')+matches.toLocaleString()+this.text('개','')+
          this.trafficSummary().map(s=>', '+s).join('');
        return;
      }
      const names=this.campus?this.text(...campusNames):this.text(['','사람','물체','새','나무'],['','Person','Object','Bird','Tree']);
      const current=(this.tracks??[]).filter(v=>v.age===0).sort((a,b)=>Math.hypot(...a.p)-Math.hypot(...b.p));
      const nearest=names.slice(1).map((_,i)=>current.find(o=>o.label===i+1)).filter(Boolean);
      this.spatialInfo.textContent=this.text('RGB 추정, 격자 2 m, 기체 기준 거리 / 상대 높이','RGB estimates, 2 m grid, range / relative height')+', '+
        nearest.map(o=>names[o.label]+' '+Math.hypot(...o.p).toFixed(1)+' m / '+o.p[1].toFixed(1)+' m'+
          (o.interval_m?' (90% '+o.interval_m.map(v=>v.toFixed(1)).join('–')+' m)':'')).join(', ');
      const bearings=this.metric.objects.filter(o=>!o.reliable&&Number.isFinite(o.bearing_deg)).slice(0,3);
      if(bearings.length)this.spatialInfo.textContent+=', '+this.text('방향만 확인 ','Bearing only ')+bearings.map(o=>names[o.label]+' '+Math.round(o.bearing_deg)+'°').join(', ');
      this.spatialInfo.dataset.objects=String(current.length);return;
    }
    this.output.hidden=this.legend.hidden=!atlas;this.canvas.hidden=atlas;
    if(atlas){this.view?.setActive(false);return;}
    if(!this.view){
      if(!this.loading)void this.openView();
      return;
    }
    this.view.setMode(this.mode);this.view.update(this.observation,this.output);this.view.setActive(true);
  }
  async openView(){
    this.loading=true;
    try{
      const [mod,cfg]=await Promise.all([import('/visualization/drone_surround_view.js'),fetch('/api/v1/drone/config').then(r=>r.json())]);
      if(this.dead)return;
      const view=this.view=new mod.DroneSurroundView(this.canvas,()=>{});
      await view.loadModel(cfg.models.find(m=>m.id==='camera').model_url);this.draw();
    }catch(e){this.status.textContent=e.message;}finally{this.loading=false;}
  }
  async nativeBirds(){
    const bitmap=await createImageBitmap(this.exposure);
    if(this.dead){bitmap.close();return [];}
    this.worker??=new Worker(workspaceUrl(new URL('./bird_detail_worker.js',import.meta.url)),{type:'module'});
    return new Promise(resolve=>{
      const finish=birds=>{clearTimeout(timer);this.finishWorker=null;resolve(birds);};
      const timer=setTimeout(()=>{this.detailError='Worker timed out';this.worker?.terminate();this.worker=null;finish([]);},12000);
      this.finishWorker=finish;
      this.worker.onmessage=e=>{this.detailError=e.data.error??null;finish(e.data.birds??[]);};
      this.worker.onerror=e=>{this.detailError=e.message;this.worker?.terminate();this.worker=null;finish([]);};
      this.worker.postMessage({bitmap,run:this.detail.run_id},[bitmap]);
    });
  }
  updateTracks(){
    if(!this.metric)return;
    this.tracker??=new SpatialTracks();this.tracks=this.tracker.update(this.metric.objects,this.observation,this.metric.busInFront,this.metric.fitBus);
  }
  trackName(t){
    if(t.label===5&&t.shapeKind==='visible')return t.positionKind==='building_corner'?
      this.text('건물 모서리','building corner'):this.text('건물 관측면','building surface');
    return this.text(...campusNames)[t.label];
  }
  drawObjectList(){
    if(this.tableTracks===this.tracks)return;
    const tracks=this.tracks??[],names=this.text(...campusNames);
    this.tableTracks=this.tracks;
    const current=tracks.filter(t=>t.age===0),counts=new Map();
    for(const t of current){const name=this.trackName(t);counts.set(name,(counts.get(name)??0)+1);}
    const observed=this.text('현재 관측 ','Observed ')+current.length;
    const predicted=this.text('현재 미관측, 위치 예측 ','Unobserved, predicted ')+(tracks.length-current.length);
    this.objectCounts.textContent=[observed,predicted,...[...counts].map(([name,n])=>name+' '+n)].join(', ');
    if(this.semanticOnly)this.objectCounts.textContent+=this.text(', 화소 분류만 사용 중',', semantic detections only');
    this.spatialInfo.dataset.objects=String(current.length);
    const state={moving:this.text('이동','moving'),stationary:this.text('정지','stopped'),static:this.text('고정','fixed'),
      unknown:this.text('관측 중','acquiring'),uncertain:this.text('불확실','uncertain')};
    const lenses=[...this.observation.rig.mounts,...(this.observation.rig.axial_mounts??[]),...(this.observation.rig.lateral_mounts??[])];
    const render=t=>{
      const tr=document.createElement('tr');tr.dataset.track=String(t.id);
      const d=t.dimensions,angle=v=>v==null?'—':Math.round(v)+'°';
      const facingUnknown=[2,11,12].includes(t.label)?this.text('앞뒤 미확정','front unknown'):'—';
      const body=t.bodyHeadingDeg!=null?this.text('차량 전방 ','front ')+angle(t.bodyHeadingDeg):t.axisDeg!=null?
        (t.axisSource==='course'?this.text('이동축 ','travel axis '):this.text('축 ','axis '))+angle(t.axisDeg)+
          ([2,11,12].includes(t.label)?', '+facingUnknown:''):facingUnknown;
      const visible=d&&['optical_extent','calibrated_outline','silhouette'].includes(t.shapeKind);
      const size=visible?this.text('보이는 폭과 높이 ','visible span × height ')+d.length.toFixed(1)+' × '+d.height.toFixed(1):
        d?[d.length,d.width,d.height].map(v=>v>0?v.toFixed(1):'—').join(' × ')+' '+
        (t.shapeKind==='multiview_vehicle'?this.text('다시점','multi-view'):
          ['vehicle','lamp','calibrated_outline'].includes(t.shapeKind)?this.text('적합','fitted'):this.text('관측','visible')):'—';
      const positionBasis={ground_silhouette:this.text(' 접지 기반',' ground-based'),
        wall_ground:this.text(' 벽과 지면 경계',' wall base'),wall_depth:this.text(' 관측 외벽',' observed facade'),
        wall_parallax:this.text(' 시차로 측정한 외벽',' facade from parallax'),
        building_corner:this.text(' 건물 모서리',' building corner'),
        pole_ground:this.text(' 기둥 밑동',' pole base'),lamp_optical:this.text(' 윤곽 거리',' optical range'),
        road_user_optical:this.text(' 윤곽 추정',' fitted outline'),street_centre:this.text(' 영상 중심',' optical centre')};
      const center=t.bodyWorld??t.world;
      const basis=t.bodyWorld?this.text(' 차체 윤곽 적합',' fitted body centre'):(positionBasis[t.positionKind]??'');
      const position=[center[0],-center[2],center[1]].map(v=>v.toFixed(1)).join(' / ')+
        (t.busOnPredictedSightline?this.text(' 위치 예측, 시선 앞 버스',' predicted, bus in line of sight'):
          t.age>0?this.text(' 위치 예측',' predicted position'):basis);
      const seen=t.age?this.text('마지막 ','last ')+t.age.toFixed(1)+this.text('초 전',' s ago'):
        t.reobservedAfterS?this.text('재관측, ','reobserved after ')+t.reobservedAfterS.toFixed(1)+this.text('초 만에 연결',' s'):
        t.seen.toFixed(1)+' s';
      const parts=['#'+t.id+' '+this.trackName(t),position,
        size,body+' / '+angle(t.courseDeg),state[t.motion]+(t.speed==null?'':' '+t.speed.toFixed(1)+' m/s'),
        t.cameras.map(i=>this.text(...lensNames[lenses[i].id])).join(', ')+', '+
          seen];
      for(const [i,value] of parts.entries()){
        const cell=document.createElement('td');
        if(i===0){const button=document.createElement('button');button.type='button';button.dataset.track=String(t.id);
          button.textContent=value;cell.append(button);
          if(t.imageRegion&&t.age===0){
            const source=document.createElement('button');source.type='button';source.dataset.photoTrack=String(t.id);
            source.textContent=this.text('원본','Photo');source.setAttribute('aria-label',value+' '+this.text('카메라 원본','camera photo'));
            cell.append(' ',source);
          }}
        else cell.textContent=value;
        tr.append(cell);
      }
      tr.classList.toggle('out-of-view',t.age>0);
      return tr;
    };
    this.objectRows.replaceChildren(...[...tracks].sort((a,b)=>a.age-b.age||Math.hypot(...a.p)-Math.hypot(...b.p)||a.id-b.id).map(render));
    const rays=this.metric.bearingOnly??[];
    if(rays.length)this.objectCounts.textContent+=this.text(', 거리 미확정 렌즈 관측 ',', lens detections without range ')+
      rays.map(o=>names[o.label]+' '+this.text(...lensNames[lenses[o.cam].id])+' '+Math.round(o.bearing_deg)+'°').join(', ');
  }
  async openSpatial(){
    this.openingSpatial=true;
    try{
      const [mod,cfg]=await Promise.all([import('/visualization/drone_metric_scene.js'),fetch('/api/v1/drone/config').then(r=>r.json())]);
      if(this.dead)return;
      this.spatial=new mod.DroneMetricScene(this.spatialCanvas,{objectName:t=>this.trackName(t)});
      const scale=document.getElementById('overhead-scale');
      this.spatial.onOverheadScale=(metersPerPixel,width)=>{
        document.getElementById('overhead-guide').hidden=!metersPerPixel;
        if(!metersPerPixel)return;
        const limit=Math.min(96,width*.28)*metersPerPixel,power=10**Math.floor(Math.log10(limit));
        const length=(limit>=5*power?5:limit>=2*power?2:1)*power;
        scale.style.width=(length/metersPerPixel)+'px';scale.textContent=Number(length.toPrecision(2))+' m';
      };
      this.spatial.onVehicleReady=()=>this.draw();
      this.spatial.onLookChange=()=>this.onFocusChange?.();
      await this.spatial.loadModel(cfg.models.find(m=>m.id==='camera').model_url);this.draw();
    }catch(e){this.spatialInfo.textContent=e.message;}finally{this.openingSpatial=false;}
  }
  dispose(){this.dead=true;this.setActive(false);this.worker?.terminate();this.finishWorker?.([]);this.view?.dispose();this.spatial?.dispose();}
}

