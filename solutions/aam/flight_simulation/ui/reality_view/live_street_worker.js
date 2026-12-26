import {commitStreet,measureStreet} from './street_camera_worker.js';
import {expandOpticalPlanes,openWideTrafficPhoto,packWideTrafficPixels,unpackWideTrafficRgb,postStreetExposure,WIDE_RGB_TILES_TYPE} from '/communication/drone_camera_stream.js';
import {wideTrafficLenses,wideTrafficObjects} from '/visualization/camera_wide_traffic.js';
import {trafficBuildingFaces,trafficStreetSegments,trafficTreeSites} from '/visualization/camera_traffic_streets.js';
import {wideLampEvidence,wideTreeEvidence} from '/visualization/camera_street_landmarks.js';
import {LandingOptics,LandingVehicleEvidence} from '/visualization/landing_optics.js';
import {metricAndPhysicalCameras} from './lateral_camera_projection.js';
import {LandingCamera,lensRgbTile} from './landing_camera.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
// The requests below are answered for the window that opened them.
joinWorkspace();

const trafficType='application/vnd.aerodt.traffic-tiles.v1';
const detailType='application/vnd.aerodt.optical-planes.v1';
const wideRgbaType='application/vnd.aerodt.wide-traffic-rgba.v1';
const wideDeadlineMs=400;
let model,detailOnly=false,detailWorker,ordered=Promise.resolve();
let landingCamera,vehicleEvidence,landingSelectionId=0;
let contextPending=false,contextRetryAt=0;
let lastLandmarkRead=-Infinity;
const contextResults=[];
const surveys=new Map();
const canvases=new Map();
// Keep the HTTP admission window below the capture window. GPU readbacks and
// the ordered track commit can overlap requests already on the server.
const wideRequests=[];
let wideInFlight=0;
let blobUploadRetryAt=0;
// What an exposure's six pictures weigh, beside which the recognition result's bytes are set
// (/communication/drone_perception_link.js): as the raw colour handed over here, and as the JPEG a camera link would
// carry at the same size, weighed again about once a second of the flight.
let picture={raw:0,jpeg:0},pictureWeighedAt=-Infinity,pictureWeighing=false,pictureSurface;
const PICTURE_JPEG_QUALITY=.85;
function weighPictures(pixels,side,time){
  picture={...picture,raw:pixels.byteLength};
  if(pictureWeighing||Math.abs(time-pictureWeighedAt)<1)return;
  pictureWeighedAt=time;
  // Weighing never disturbs the exposure it weighs.
  try{
    const canvas=pictureSurface??=new OffscreenCanvas(side*2,side*3);
    if(canvas.width!==side*2||canvas.height!==side*3){canvas.width=side*2;canvas.height=side*3;}
    // Put on a canvas of its own now: the bytes themselves go to the detector and back to the page.
    const rgba=unpackWideTrafficRgb(pixels,side);
    canvas.getContext('2d',{alpha:false}).putImageData(
      new ImageData(new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.byteLength),side*2,side*3),0,0);
    pictureWeighing=true;
    canvas.convertToBlob({type:'image/jpeg',quality:PICTURE_JPEG_QUALITY}).then(blob=>{picture={...picture,jpeg:blob.size};})
      .catch(()=>{}).finally(()=>{pictureWeighing=false;});
  }catch{pictureWeighing=false;}
}
async function postWideExposure(sequence,body,height,contentType){
  // Order observations by exposure, but give the next live image its turn
  // if the upload or the response body of an older one stops progressing.
  const signal=AbortSignal.timeout(wideDeadlineMs);
  if(wideInFlight>=3)await new Promise(resolve=>wideRequests.push(resolve));
  else wideInFlight++;
  try{
    const posted=performance.now();
    const query=new URLSearchParams({frame:sequence});
    if(Number.isFinite(height))query.set('height_m',height);
    const url='/api/v1/drone/urban/wide-traffic?'+query;
    const upload=bytes=>postStreetExposure(url,bytes,'application/json',{signal,contentType});
    let request;
    if(ArrayBuffer.isView(body)&&posted>=blobUploadRetryAt){
      try{request=await upload(new Blob([body],{type:contentType}));}
      catch(error){
        if(!(error instanceof TypeError)||signal.aborted)throw error;
        blobUploadRetryAt=performance.now()+5000;
      }
    }
    const {response,retried}=request??await upload(body);
    const packet=response.ok?await response.json():null;
    return {status:response.status,packet,retried,posted};
  }finally{
    const next=wideRequests.shift();
    if(next)next();else wideInFlight--;
  }
}
function mapFor(roadMap){
  model.streets=trafficStreetSegments(roadMap?.paths??[],roadMap?.anchor);
  model.trees=trafficTreeSites(roadMap?.trees??[],roadMap?.anchor);
  model.buildings=trafficBuildingFaces(roadMap?.buildings??[],roadMap?.anchor);
}
function surface(side,height=side){
  const key=side+'x'+height;
  let canvas=canvases.get(key);
  if(!canvas){canvas=new OffscreenCanvas(side,height);canvases.set(key,canvas);}
  return canvas;
}
function rgbBody(rgba){
  const bytes=new Uint8Array(rgba.length/4*3);
  for(let i=0,j=0;i<rgba.length;i+=4){bytes[j++]=rgba[i];bytes[j++]=rgba[i+1];bytes[j++]=rgba[i+2];}
  return new Blob([bytes],{type:'application/vnd.aerodt.rgb8.v1'});
}

async function measure(frame){
  const {bitmap,pose,native,sequence}=frame,side=model.size*2,start=performance.now();
  const landmarksOnly=frame.contextOnly&&frame.waterfront;
  const aspect=bitmap.height/bitmap.width,axial=aspect===1.5||aspect===2;
  const small=surface(side),ctx=small.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.drawImage(bitmap,0,0,bitmap.width,bitmap.width,0,0,side,side);
  const rgb=ctx.getImageData(0,0,side,side).data;
  let input=small;
  const detectorWidth=2*model.street_detector_lens_px;
  const fullDetector=native&&detectorWidth>side&&bitmap.width>=detectorWidth;
  if(!landmarksOnly&&(!native||fullDetector||axial)){
    const width=fullDetector?detectorWidth:bitmap.width>=3*side?3*side:2*side;
    input=surface(width,width*aspect);
    input.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,width,input.height);
  }
  // convertToBlob takes a snapshot before yielding. Each pending request owns
  // its RGB, preview and pose even while the next exposure uses the canvases.
  const rawFits=rgb.length/4*3<=2*1024*1024;
  const encoded=native&&!fullDetector&&!axial&&rawFits?rgbBody(rgb):input.convertToBlob({type:'image/jpeg',quality:native?.94:.91});
  let preview=bitmap;
  if(native){
    const reduced=axial?surface(side,side*aspect):small;
    if(axial)reduced.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,side,reduced.height);
    preview=reduced.transferToImageBitmap();
  }
  if(native)bitmap.close();
  try {
    let blob=await encoded;
    if(fullDetector&&!axial&&rawFits&&blob.size>2*1024*1024)blob=rgbBody(rgb);
    if((!native||axial)&&blob.size>2*1024*1024){
      const width=native?side:2*side,fallback=surface(width,width*aspect);
      fallback.getContext('2d').drawImage(preview,0,0,width,fallback.height);
      blob=await fallback.convertToBlob({type:'image/jpeg',quality:.84});
    }
    const posted=performance.now(),query=new URLSearchParams({frame:sequence,metric:true,scene:'campus'});
    if(!landmarksOnly){
      query.set('instances','true');
      query.set(native?'native_pass':'pedestrian_views','true');
    }
    if(axial)query.set('axial','true');
    if(aspect===2)query.set('lateral','true');
    for(const key of ['height_m','pitch_deg','roll_deg'])query.set(key,pose[key]);
    if(!native&&!landmarksOnly)query.set('survey',Math.max(0,Math.round(pose.time_s/.72)));
    const format=native?trafficType:detailType;
    const {response:res,retried}=await postStreetExposure('/api/v1/drone/urban/mask?'+query,blob,format);
    if(res.status===429){await res.arrayBuffer();preview.close();return {busy:true};}
    // A server that cannot answer this exposure (its model not loaded, or the machine under load) is asked again
    // with the next one, as the wide-angle detector is: one refused exposure does not end the live observation.
    if(res.status===408||res.status>=500){await res.arrayBuffer();preview.close();return {busy:true,notice:'Camera inference '+res.status};}
    if(!res.ok||Number(res.headers.get('X-Flight-Frame'))!==sequence||res.headers.get('X-Model-Run')!==model.run_id||
       res.headers.get('Content-Type')!==format)throw Error('Camera inference response '+res.status);
    const raw=await res.arrayBuffer();
    const instances={legacy:JSON.parse(res.headers.get('X-AeroDT-Instances')??'[]'),
      street:JSON.parse(res.headers.get('X-AeroDT-Street-Objects')??'null'),
      detail:JSON.parse(res.headers.get('X-AeroDT-Pedestrian-Views')??'null')};
    const result={...frame,bitmap:null,preview,instances,rgb,retried,size:side/2,model:model.run_id,
      ground:model.ground_contact,lamp:model.lamp_observation,road:model.road_user_observation,
      inputMs:posted-start,requestMs:performance.now()-posted,
      serverMs:(res.headers.get('Server-Timing')?.match(/dur=([\d.]+)/g)??[]).map(s=>Number(s.slice(4)))};
    if(native)result.tiles=raw;
    else{
      const buffer=expandOpticalPlanes(raw,side),bytes=4*side*side;
      result.pixels=new Uint8ClampedArray(buffer,0,bytes);
      result.intervals=new Uint8ClampedArray(buffer,bytes,bytes);
      if(frame.aircraft||frame.sites.length)result.image=await createImageBitmap(preview,0,0,preview.width,preview.width);
    }
    return result;
  }catch(error){preview.close();throw error;}
}

async function locate(frame){
  const ready=await measure(frame);
  if(ready.busy)return ready;
  try{
    const start=performance.now(),observation=measureStreet(ready);
    return {observation,preview:ready.preview,retried:ready.retried,detail:{...ready.instances.detail,native:ready.instances.legacy},
      timings:[ready.inputMs,ready.requestMs,performance.now()-start,...ready.serverMs]};
  }catch(error){ready.preview.close();throw error;}
}

function survey(frame){
  if(!detailWorker){
    detailWorker=new Worker(import.meta.url,{type:'module'});
    detailWorker.onmessage=({data})=>{
      const job=surveys.get(data.sequence);if(!job){data.preview?.close();return;}
      surveys.delete(data.sequence);
      if(data.error)job.reject(Error(data.error));else job.resolve(data);
    };
    detailWorker.onerror=event=>{
      for(const job of surveys.values())job.reject(Error(event.message));
      surveys.clear();detailWorker.terminate();detailWorker=null;
    };
    detailWorker.postMessage({model,detailOnly:true});
  }
  return new Promise((resolve,reject)=>{
    surveys.set(frame.sequence,{resolve,reject});detailWorker.postMessage(frame,[frame.bitmap]);
  });
}

async function contextFromWideExposure(frame){
  try{
    // Capture the projection while the wide exposure still owns the bitmap.
    const metric=await metricAndPhysicalCameras(frame.bitmap,frame.pose.rig);
    let square;
    try{square=await createImageBitmap(metric,0,0,metric.width,metric.width);}
    finally{metric.close();}
    const context=await survey({...frame,bitmap:square,wide:false,aircraft:false,contextOnly:true});
    if(context.contextTracks){
      contextResults.push(context);
      if(contextResults.length>4)contextResults.shift();
    }
    // A survey the server refused is not asked for again with every exposure.
    if(context.busy&&context.notice)contextRetryAt=performance.now()+10000;
  }catch{
    // The optional survey may be archived while the wide RGB model is
    // installed. Keep processing traffic and periodically recheck the survey.
    contextRetryAt=performance.now()+10000;
  }finally{contextPending=false;}
}

function addWideTraffic(scene,rows,pose,lenses,birth=model.wideBirthThresholds){
  const objects=wideTrafficObjects(rows,pose,birth,lenses);
  scene.objects=[...(scene.objects??[]).filter(o=>!model.wide.labels.includes(o.label)),...objects];
  const native=rows.filter(([,label,q])=>q>=(birth?.[label]??0))
    .map(([cam,label,q,...bounds])=>[cam,label,Math.round(q*255),...bounds.slice(0,4).map(x=>Math.round(640*x))]);
  return {native,wide:true};
}

function wideLensImage(pixels,preview,side,bottomUp,cam){
  const raw=lensRgbTile(pixels,side,cam,bottomUp);
  if(raw||!preview)return raw;
  const tile=surface(side).getContext('2d',{alpha:false,willReadFrequently:true});
  tile.drawImage(preview,(cam%2)*side,Math.floor(cam/2)*side,side,side,0,0,side,side);
  return {data:tile.getImageData(0,0,side,side).data,width:side,height:side,channels:4};
}

async function wideExposure(frame){
  const {pose,bitmap,sequence,pixels}=frame,start=performance.now(),side=model.wide.side;
  const input=surface(side*2,side*3);
  const resize=bitmap&&(bitmap.width!==input.width||bitmap.height!==input.height);
  if(resize)input.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,input.width,input.height);
  let preview=resize?input.transferToImageBitmap():bitmap;
  // Keep RGB available as bytes for retries and for the independent inspection photo.
  const isPacked=pixels?.byteLength===6*side*side*3&&Boolean(model.wide.rgb_tiles);
  if(isPacked)weighPictures(pixels,side,pose.time_s);
  const bottomUp=Boolean(pixels&&model.wide.rgb_tiles&&!isPacked);
  const deferPreview=isPacked&&frame.native&&frame.deferPreview&&!bitmap;
  let previewPixels=isPacked?null:pixels;
  const pack=data=>model.wide.rgb_tiles?packWideTrafficPixels(data,side,bottomUp):data;
  const submit=async()=>{
    let body,contentType=model.wide.rgb_tiles?WIDE_RGB_TILES_TYPE:wideRgbaType;
    if(isPacked)body=pixels;
    else if(bottomUp)body=pack(pixels);
    else if(pixels){
      const stride=input.width*4,scanline=new Uint8Array(stride);
      for(let row=0;row<input.height/2;row++){
        const start=row*stride,end=(input.height-1-row)*stride;
        scanline.set(pixels.subarray(start,start+stride));
        pixels.copyWithin(start,end,end+stride);pixels.set(scanline,end);
      }
      body=pack(pixels);
    }else if(model.wide.rgba&&typeof VideoFrame==='function'){
      const options={format:'RGBA',colorSpace:'srgb',layout:[{offset:0,stride:input.width*4}]};
      let pixels;
      try{
        pixels=new VideoFrame(preview,{timestamp:0});
        const data=new Uint8Array(pixels.allocationSize(options));
        await pixels.copyTo(data,options);
        body=pack(data);
      }catch{/* Read the same exposure through the 2D canvas if the codec is unavailable. */}
      finally{pixels?.close();}
    }
    if(!body){
      const context=input.getContext('2d',{alpha:false});
      context.drawImage(preview,0,0,input.width,input.height);
      if(model.wide.rgba)body=pack(context.getImageData(0,0,input.width,input.height).data);
      else{
        contentType='image/jpeg';
        body=await input.convertToBlob({type:contentType,quality:.94});
      }
    }
    return postWideExposure(sequence,body,pose.height_m,contentType);
  };
  const pending=submit();pending.catch(()=>{});
  // The lower cadence survey still observes lamps, vegetation and animals on the
  // same exposure. Only the six physical RGB lenses supply the moving traffic head.
  let extra,pendingPreview;
  try{
    if(pixels&&!deferPreview){
      if(isPacked)previewPixels=unpackWideTrafficRgb(pixels,side);
      // The upload already owns these RGB bytes. Prepare this exposure's
      // matching preview while its detections are in flight.
      const view=new Uint8ClampedArray(previewPixels.buffer,previewPixels.byteOffset,previewPixels.byteLength);
      pendingPreview=createImageBitmap(new ImageData(view,input.width,input.height),
        {imageOrientation:bottomUp?'flipY':'from-image'});
      pendingPreview.catch(()=>{});
    }
    if(!frame.native&&frame.captureTerrain){
      const metric=await metricAndPhysicalCameras(bitmap,pose.rig);
      try{
        const square=await createImageBitmap(metric,0,0,metric.width,metric.width);
        extra=survey({...frame,bitmap:square,wide:false,aircraft:false});
        extra.catch(()=>{});
      }finally{metric.close();}
    }else if(!frame.native&&!contextPending&&performance.now()>=contextRetryAt){
      contextPending=true;
      // Only terrain needs the survey at the exact same time. The background
      // landmark view can publish as soon as its own photograph is ready.
      void contextFromWideExposure(frame);
    }
    let request;
    try{
      request=await pending;
    }catch(error){
      if(error instanceof TypeError||error.name==='TimeoutError'||error.name==='AbortError'){
        preview?.close();return {busy:true};
      }
      throw error;
    }
    const {status,packet,retried,posted}=request;
    const aux=extra?await extra:null;
    aux?.preview?.close();
    if(status===408||status>=500){
      preview?.close();return {busy:true,notice:'Wide-angle camera inference '+status};
    }
    if(status===429||status===499){preview?.close();return {busy:true};}
    if(!packet)throw Error('Wide-angle camera inference '+status);
    const high=model.wide.high_altitude_vehicles;
    const highDigest=high?.sha256&&pose.height_m>=high.minimum_height_m&&packet.sha256===high.sha256;
    if(packet.frame!==sequence||(packet.sha256!==model.wide.sha256&&!highDigest))throw Error('Wide-angle exposure mismatch');
    if(pendingPreview){preview=await pendingPreview;pendingPreview=null;}
    const lenses=wideTrafficLenses(pose);
    const scene=aux?.observation??{hits:[],unusedBusBoxes:[],busInFront:null,fitBus:null};
    const needsVerification=vehicleEvidence&&frame.vehicleVerificationArea;
    // Answers of the high-altitude graph are read with that graph's own thresholds when it brings them.
    const detail=needsVerification?null:addWideTraffic(scene,packet.rows,pose,lenses,
      highDigest&&model.wideHighBirthThresholds||model.wideBirthThresholds);
    const trees=model.wide.labels.includes(4)&&model.trees.length;
    const lamps=frame.sites?.filter(site=>site.label===8)??[];
    if((trees||lamps.length)&&pose.time_s-lastLandmarkRead>=.25){
      lastLandmarkRead=pose.time_s;
      let rgb=previewPixels,detailSide=side;
      if(!rgb&&isPacked)rgb=unpackWideTrafficRgb(pixels,side);
      if(!rgb){
        detailSide=lamps.length?side:154;
        const context=surface(detailSide*2,detailSide*3).getContext('2d',{alpha:false,willReadFrequently:true});
        context.drawImage(preview,0,0,2*detailSide,3*detailSide);
        rgb=context.getImageData(0,0,2*detailSide,3*detailSide).data;
      }
      scene.hits=(scene.hits??[]).filter(hit=>!(trees&&hit.label===4)&&!(lamps.length&&hit.label===8));
      if(trees)scene.hits.push(...wideTreeEvidence(model.trees,lenses,pose,rgb,detailSide,packet.rows,bottomUp,model.buildings));
      if(lamps.length)scene.hits.push(...wideLampEvidence(lamps,lenses,pose,rgb,detailSide,packet.rows,model.buildings,bottomUp));
    }
    scene.wide=true;
    const verification=needsVerification?{rows:packet.rows,lenses,readLens:cam=>wideLensImage(pixels,preview,side,bottomUp,cam)}:null;
    // The camera owns the upload buffer again as soon as this frame is returned.
    const packedPreview=deferPreview?pixels.slice():null;
    return {observation:scene,preview,packedPreview,retried,detail,verification,timings:[posted-start,performance.now()-posted,0]};
  }catch(error){preview?.close();throw error;}
  finally{
    if(pendingPreview)void pendingPreview.then(picture=>picture.close(),()=>{});
    if(preview!==bitmap)bitmap?.close();
  }
}

self.onmessage=({data})=>{
  if(data.landingSelection!==undefined){
    landingSelectionId=data.landingSelectionId;
    landingCamera?.select(data.landingSelection);
    return;
  }
  if(data.inspectPacked){
    openWideTrafficPhoto(data.inspectPacked,data.side).then(bitmap=>{
      try{self.postMessage({type:'camera-inspection',bitmap},[bitmap]);}
      finally{bitmap.close();}
    }).catch(error=>self.postMessage({type:'camera-inspection',error:error.message}));
    return;
  }
  if(data.model){
    model=data.model;detailOnly=Boolean(data.detailOnly);
    const landing=model.landing&&!detailOnly;
    landingCamera=landing?new LandingCamera(new LandingOptics()):null;
    vehicleEvidence=landing?new LandingVehicleEvidence():null;
    lastLandmarkRead=-Infinity;contextRetryAt=0;
    mapFor(data.roadMap);
    if(model.wide?.thresholds){
      model.wideBirthThresholds=Object.fromEntries(model.wide.labels.map((label,i)=>[label,model.wide.thresholds[i]]));
      const high=model.wide.high_altitude_vehicles;
      if(high?.thresholds)model.wideHighBirthThresholds=Object.fromEntries(high.labels.map((label,i)=>[label,high.thresholds[i]]));
    }
    return;
  }
  if(data.roadMap){mapFor(data.roadMap);return;}
  if(detailOnly){
    locate(data).then(ready=>{
      if(ready.busy){self.postMessage({sequence:data.sequence,busy:true,notice:ready.notice});return;}
      const {observation:o,preview}=ready;
      if(data.contextOnly){
        try{
          o.objects=o.objects.filter(obj=>!model.wide.labels.includes(obj.label));
          const tracks=commitStreet({...data,model:model.run_id,size:model.size,legacyTraffic:model.traffic_tracker==='legacy',
            trafficCalibration:model.wide?.tracking},o);
          self.postMessage({sequence:data.sequence,contextTime:data.pose.time_s,contextTracks:tracks});
        }finally{preview.close();}
        return;
      }
      delete o.fitBus;delete o.busInFront;
      try{self.postMessage({sequence:data.sequence,...ready},[...new Set([o.pixels.buffer,o.intervals.buffer,...(o.canineRGB?[o.canineRGB.buffer]:[]),preview])]);}
      finally{preview.close();}
    }).catch(error=>self.postMessage({sequence:data.sequence,error:error.message}));
    return;
  }
  // A request can complete its geometry while a previous camera is in flight.
  // A single ordered commit owns track IDs, landmark confirmations and visibility.
  let landing;
  if(data.wide&&landingCamera){
    try{
      landing=landingCamera.observe(data,model.wide.side);
      if(landing)landing.selectionId=landingSelectionId;
    }
    catch{/* Keep the wide detector available while the landing view waits for a valid image. */}
  }
  const pending=data.wide?wideExposure(data):data.native?locate(data):survey(data);
  pending.catch(()=>{});
  const respond=(message,transfers=[])=>{
    const pixelBuffer=data.pixels?.byteLength?data.pixels.buffer:undefined;
    if(pixelBuffer)transfers.push(pixelBuffer);
    self.postMessage({sequence:data.sequence,...message,pixelBuffer},transfers);
  };
  ordered=ordered.then(async()=>{
    const ready=await pending;
    // A rejected exposure contributes no measurement. Advancing this ordered
    // queue still allows the next genuine frame to update the same tracker.
    if(ready.busy){respond({busy:true,notice:ready.notice});return;}
    try{
      const start=performance.now();
      if(ready.verification){
        const {rows,lenses,readLens}=ready.verification;
        const verified=vehicleEvidence.filter(rows,data.pose,lenses,data.vehicleVerificationArea,readLens);
        ready.detail=addWideTraffic(ready.observation,verified,data.pose,lenses);
      }
      const tracks=commitStreet({...data,model:model.run_id,size:model.size,legacyTraffic:model.traffic_tracker==='legacy',
        trafficCalibration:model.wide?.tracking,streets:model.streets,trees:model.trees,buildings:model.buildings,wideTrees:model.wide?.labels.includes(4)},ready.observation);
      if(data.wide&&!data.captureTerrain){
        const time=data.pose.time_s,context=contextResults.findLast(v=>v.contextTime<=time&&time-v.contextTime<=2.5);
        if(context)for(const track of context.contextTracks){
          const age=(track.age??0)+time-context.contextTime;
          const fixed=[4,5,8].includes(track.label);
          if(!fixed&&age>.85)continue;
          const delta=time-context.contextTime,world=track.world.map((x,i)=>x+(fixed?0:(track.velocity?.[i]??0)*delta));
          tracks.push({...track,id:typeof track.id==='number'?-1000000-Math.abs(track.id):track.id,world,
            age,remembered:age>0&&fixed,coasting:age>0&&!fixed});
        }
      }
      ready.timings[2]+=performance.now()-start;
      const terrainMask=ready.observation.terrainMask;
      const transfers=ready.preview?[ready.preview]:[];if(terrainMask)transfers.push(terrainMask.buffer);
      if(ready.packedPreview)transfers.push(ready.packedPreview.buffer);
      if(landing?.bitmap)transfers.push(landing.bitmap);
      respond({tracks,preview:ready.preview,packedPreview:ready.packedPreview,detail:{...ready.detail,terrainMask},retried:ready.retried,
        timings:ready.timings,landing,...(data.wide&&picture.raw?{picture}:{})},transfers);
    }finally{ready.preview?.close();}
  }).catch(error=>respond({error:error.message})).finally(()=>landing?.bitmap?.close());
};
