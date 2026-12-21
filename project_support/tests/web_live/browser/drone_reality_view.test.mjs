import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {StreetPanel} from '../../../../user_application/web/domains/drone/reality_view/street_panel.js';
import {FakeElement} from './fake_dom.mjs';
import {CameraStream, expandOpticalPlanes, expandTrafficTiles, packCameraFrame, packCameraAvcFrame, packWideTrafficRgb, postStreetExposure, readCameraFrame, socketUrl, unpackWideTrafficRgb} from '../../../../communication/browser/drone_camera_stream.js';
import {CAMERA_ORDER, DroneCameraRig} from '../../../../digital_twin/visualization/web/drone_camera_rig.js';
import {FISHEYE_QUADRANTS, SUBVIEW_FOV} from '../../../../digital_twin/visualization/web/drone_fisheye.js';
import {MetricProjection,opticalRay} from '../../../../digital_twin/visualization/web/fisheye_spatial.js';
import {locateAxialInstances} from '../../../../digital_twin/visualization/web/camera_instance_geometry.js';
import {nativeCameraTile,sidePixel} from '../../../../user_application/web/domains/drone/reality_view/lateral_camera_projection.js';
import {lensFaceBounds} from '../../../../digital_twin/visualization/web/fisheye_cube_bounds.js';
import {joinCameraBands} from '../../../../user_application/web/domains/drone/reality_view/jpeg_camera_bands.js';
import {libraryPanoramaLook} from '../../../../digital_twin/visualization/web/sanghuh_envelope.js';
import {artsCoordinates,artsRoof,artsTrees,coversArtsRecess,artsPanoramaLook} from '../../../../digital_twin/visualization/web/konkuk_arts.js';
import {recessedPaneMask} from '../../../../digital_twin/visualization/web/surveyed_facade.js';

test('terrain disabled skips camera pixels, bitmap creation and model dispatch',()=>{
  const panel=Object.create(StreetPanel.prototype);
  panel.terrainEnabled=false;
  const unopened={get length(){throw Error('disabled terrain must not read the mask');}};
  panel.observeTerrain({},null,unopened);
  assert.equal(panel.terrainWorker,undefined);
});
import {StreetRegistration} from '../../../../digital_twin/visualization/web/drone_street_registration.js';

const repo = new URL('../../../../', import.meta.url);

test('auto camera holds its lens through a passing detection or a tie, and follows a sustained lead',()=>{
  const panel=Object.create(StreetPanel.prototype),available=[4,5,2,3,0,1];
  const pick=(front,rear,time)=>panel.chooseCamera(available,[0,0,0,0,front,rear],time);
  assert.equal(pick(5,3,0),4);
  assert.equal(pick(2,5,.1),4);
  assert.equal(pick(5,5,.55),4);
  assert.equal(pick(3,6,.8),4);
  assert.equal(pick(3,6,1.4),4);
  assert.equal(pick(3,6,1.5),5);
  assert.equal(pick(5,5,2),5);
  assert.equal(pick(5,0,.1),4);
});

test('a closed object list does not repaint rows while the paired camera clock advances',()=>{
  const frames=[1,2,3].map(time_s=>({time_s,pose:{time_s},tracks:[{id:11}]}));
  const displayed=[],listed=[];
  const panel=Object.assign(Object.create(StreetPanel.prototype),{
    active:true,exposures:frames,inspector:{open:false},
    bracket:(rows,time)=>({a:rows[time-1],b:rows[time-1],f:0}),
    scene:{present(a){displayed.push(a.time_s);}},presentTerrain(){},instruments(){},
    showObjects(tracks,pose){listed.push(pose.time_s);},
  });
  panel.present(1);panel.present(2);
  assert.deepEqual(displayed,[1,2]);assert.deepEqual(listed,[]);
  panel.listOpen=true;panel.present(3);
  assert.deepEqual(listed,[3]);
});

test('the landing guide shows the high approach and carries the confirmed ground centre through cropped final frames',()=>{
  const pose={time_s:10,north_m:110,east_m:154,height_m:32,heading_deg:41};
  const landing={pose,threats:[],target:null,armed:false};
  const exposure={time_s:10,pose,landing,tracks:[]};
  const displayed=[];
  const panel=Object.assign(Object.create(StreetPanel.prototype),{
    active:true,exposures:[exposure],inspector:{open:false},
    bracket:()=>({a:exposure,b:exposure,f:0}),
    landingCourse:{cruise_height_m:38,landing:{
      area:{north_m:121,east_m:162,radius_m:6.5},
      visual_hold:{north_m:122,east_m:158,altitude_m:8.5},approach_height_m:8.5,
    }},
    landingOverlay:{present(report){displayed.push(report);}},
    scene:{present(){}},presentTerrain(){},instruments(){},
  });
  panel.present(10,{phase:'holding',route_phase:'cruise',target:null});
  assert.equal(panel.scene.landingGuideVisible,false);
  panel.present(10,{phase:'holding',route_phase:'approach_high',target:null});
  assert.equal(displayed[0].guide,null);
  assert.deepEqual(displayed[1].guide,{north_m:122,east_m:158,hover_height_m:8.5,verified:false});
  assert.equal(displayed[1].can_arm,false);
  assert.equal(panel.scene.landingGuideVisible,true);
  const target={north_m:118,east_m:162,source:'H'};
  panel.present(10,{phase:'descending',target});
  assert.deepEqual(displayed[2].guide,{...target,verified:true});
  assert.equal(displayed[2].target,null);
  panel.present(10,{phase:'landed',target});
  assert.equal(displayed[3].guide.verified,true);
  assert.equal(displayed[3].selectable,false);
  assert.equal(panel.scene.landingGuideVisible,false);
  panel.present(10,{phase:'aborted',target});
  assert.equal(displayed[4].guide,null);
});

test('a failed optical frame keeps the last completed exposure and track identities through recovery',()=>{
  const first={time_s:10},exposures=[first],notice=[],row={};
  const panel=Object.assign(Object.create(StreetPanel.prototype),{
    active:true,paired:true,host:{dataset:{frame:'32'}},observedPose:{time_s:10},displayed:first,exposures,
    text:ko=>ko,el:()=>row,notice:(message,error)=>notice.push([message,error]),showObjects(){},
    filter:{clear(){assert.fail('an optical error erased live tracks');}},
  });
  panel.inferenceError('503');
  assert.equal(panel.exposures[0],first);
  assert.equal(panel.host.dataset.frame,'32');
  assert.match(notice.at(-1)[0],/503/);
  assert.equal(notice.at(-1)[1],true);
  panel.setObjects([],{time_s:10.4});
  assert.equal(notice.at(-1)[0],'');
});

test('the standalone live receiver places tracks and aircraft at the same completed exposure as the photograph',()=>{
  const old={time_s:2},capture={time_s:2.4},incoming={time_s:2.8},placed=[],poses=[];
  const person={id:41,label:1,world:[2,.85,-5]};
  const panel=Object.assign(Object.create(StreetPanel.prototype),{
    active:true,paired:false,pose:incoming,observedPose:old,anchor:[2,3],registration:{update:()=>[],offset:()=>null},
    position(p,c,paint){poses.push([p.time_s,paint]);},filter:{observe:tracks=>tracks},showObjects(){},
    scene:{present(a,b,f,time){placed.push(a);assert.equal(a,b);assert.equal(time,capture.time_s);},
      objects(){assert.fail('standalone live bypassed pose stabilization');}},
  });
  panel.setObjects([person],capture);
  assert.deepEqual(poses,[[2.4,false]]);
  assert.equal(placed[0].pose,capture);assert.equal(placed[0].byKey.get(41),person);
});

test('toggling object names on a paused map keeps the aircraft label and reuses the same observations',()=>{
  const layer=new FakeElement('div');
  layer.clientWidth=450;layer.clientHeight=320;
  layer.ownerDocument={createElement(tag){
    const node=new FakeElement(tag);
    Object.assign(node,{offsetWidth:48,offsetHeight:18,classList:{toggle(){}}});
    return node;
  }};
  const panel=Object.assign(Object.create(StreetPanel.prototype),{
    layer,tags:new Map(),compass:{style:{}},text:ko=>ko,labels:{2:'승용차'},showTrackLabels:false,
  });
  const car=Object.freeze({id:17,label:2});
  const points=[{key:'ego',x:100,y:100,priority:0},{key:17,x:200,y:200,track:car,priority:1}];
  panel.placeLabels(points,0);
  assert.deepEqual(layer.children.map(node=>node.textContent),['내 드론']);
  panel.showTrackLabels=true;
  panel.placeLabels(points,0);
  assert.deepEqual(layer.children.map(node=>node.textContent),['내 드론','승용차 17']);
  panel.showTrackLabels=false;
  panel.placeLabels(points,0);
  assert.deepEqual(layer.children.map(node=>node.textContent),['내 드론']);
  assert.equal(points[1].track,car);
});

test('wide RGB transport packs each lens in raster order and discards only alpha',async()=>{
  const side=2,atlas=new Uint8Array(6*side*side*4);
  const expected=[];
  for(let lens=0;lens<6;lens++){
    for(let y=0;y<side;y++)for(let x=0;x<side;x++){
      const pixel=4*((Math.floor(lens/2)*side+y)*2*side+(lens%2)*side+x);
      const rgb=[30*lens+x,20*y+x,95-lens-y];
      atlas.set([...rgb,13+pixel%240],pixel);
      expected.push(...rgb);
    }
  }
  const body=packWideTrafficRgb(atlas,side);
  assert.equal(body.type,'application/vnd.aerodt.wide-traffic-rgb-tiles.v1');
  assert.deepEqual([...new Uint8Array(await body.arrayBuffer())],expected);
  assert.throws(()=>packWideTrafficRgb(atlas.subarray(0,-1),side),/atlas size/);
});

test('bottom-up GPU rows preserve all six lens colours in aligned and unaligned RGB uploads',async()=>{
  const side=4,stride=8*side,height=3*side;
  const upright=Uint8Array.from({length:stride*height},(_,i)=>(i*43+Math.floor(i/stride)*61)%251);
  const reference=new Uint8Array(upright.length+1).subarray(1);
  reference.set(upright);
  const expected=await packWideTrafficRgb(reference,side).arrayBuffer();
  assert.deepEqual(await packWideTrafficRgb(upright,side).arrayBuffer(),expected);
  for(const offset of [0,1]){
    const flipped=new Uint8Array(upright.length+offset).subarray(offset);
    for(let y=0;y<height;y++)flipped.set(upright.subarray(y*stride,(y+1)*stride),(height-1-y)*stride);
    const before=flipped.slice();
    assert.deepEqual(await packWideTrafficRgb(flipped,side,true).arrayBuffer(),expected);
    assert.deepEqual(flipped,before);
  }
});

test('an RGB readback restores the same preview atlas for aligned and unaligned views',async()=>{
  for(const side of [3,4]){
    const atlas=Uint8Array.from({length:6*side*side*4},(_,index)=>
      index%4===3?255:((13*index)^(index>>>7))&255);
    const tiles=new Uint8Array(await packWideTrafficRgb(atlas,side).arrayBuffer());
    const unaligned=new Uint8Array(tiles.length+1).subarray(1);
    unaligned.set(tiles);
    for(const payload of [tiles,unaligned]){
      const preview=unpackWideTrafficRgb(payload,side);
      assert.deepEqual(new Uint8Array(preview.buffer),atlas);
    }
    assert.throws(()=>unpackWideTrafficRgb(tiles.subarray(1),side),/RGB size/);
  }
});
const profile = JSON.parse(readFileSync(new URL('digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json', repo))).models.camera;

test('traffic tiles keep lens coordinates and clear absent measurements between exposures',()=>{
  const side=32,tile=16*16,raw=new Uint8Array(1+5*tile);
  raw[0]=8;
  for(const [plane,value] of [12,120,240,17,28].entries())raw.fill(value,1+plane*tile,1+(plane+1)*tile);
  const {pixels,intervals}=expandTrafficTiles(raw.buffer,side),k=4*(16*side+16);
  assert.deepEqual(Array.from(pixels.slice(k,k+4)),[12,120,240,255]);
  assert.deepEqual(Array.from(intervals.slice(k,k+4)),[103,148,0,255]);
  assert.equal(pixels[k-4],0);
  assert.equal(expandTrafficTiles(Uint8Array.of(0).buffer,side).pixels[k+2],0);
  assert.throws(()=>expandTrafficTiles(Uint8Array.of(8).buffer,side));
  raw[0]=0;assert.throws(()=>expandTrafficTiles(raw.buffer,side));
});

test('optical byte planes restore every lens, including both saturated depth limits',()=>{
  const planes=Uint8Array.of(1,2,8,12, 0,80,212,255, 210,255,120,88, 0,75,112,255, 255,40,43,0);
  const expected=[1,0,210,255,2,80,255,255,8,212,120,255,12,255,88,255,
    0,255,0,255,5,120,0,255,100,255,0,255,0,255,0,255];
  assert.deepEqual([...new Uint8Array(expandOpticalPlanes(planes.buffer,2))],expected);
  assert.throws(()=>expandOpticalPlanes(planes.buffer.slice(1),2),/optical planes/);
});

test('camera backpressure retries the identical exposure, stops after three attempts and preserves other errors',async t=>{
  const url='/api/v1/drone/urban/mask?frame=7',image=new Blob(['one exposure']),format='application/vnd.aerodt.traffic-tiles.v1';
  const attempts=[],statuses=[429,200,429,429,429,409];
  t.mock.method(globalThis,'fetch',async (path,request)=>{
    assert.equal(path,url);assert.equal(request.body,image);assert.equal(request.headers.Accept,format);
    attempts.push(request.signal);
    return new Response(null,{status:statuses.shift()});
  });
  const next=()=>postStreetExposure(url,image,format);
  const accepted=await next();assert.equal(accepted.response.status,200);assert.equal(accepted.retried,true);
  const busy=await next();assert.equal(busy.response.status,429);assert.equal(busy.retried,true);
  const invalid=await next();assert.equal(invalid.response.status,409);assert.equal(invalid.retried,false);
  assert.deepEqual(statuses,[]);assert.equal(attempts[0],attempts[1]);
  assert.equal(attempts[2],attempts[4]);assert.notEqual(attempts[1],attempts[2]);
});

test('the wide worker keeps camera order through failures and a pending landmark survey',async t=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    if(id.startsWith('/communication/'))return next(new URL('communication/browser/'+id.slice(15),repo).href,context);
    if(id==='./lateral_camera_projection.js'&&context.parentURL?.endsWith('/live_street_worker.js')){
      return next('data:text/javascript,export const metricAndPhysicalCameras=(...args)=>globalThis.testSurveyProjection(...args);',context);
    }
    return next(id,context);
  }});
  const messages=[],uploads=new Map(),bodies=new Map(),contentTypes=new Map(),started=[],buffers=[],surveyFrames=[],bitmaps=[];
  const rejectedBlobs=[];
  let resolveProjection,surveyError;
  const projection=new Promise(resolve=>{resolveProjection=resolve;});
  const worker={postMessage(data,transfers=[]){
    if(data.pixelBuffer){
      assert.ok(transfers.includes(data.pixelBuffer));
      data={...data,pixelBuffer:structuredClone(data.pixelBuffer,{transfer:[data.pixelBuffer]})};
    }
    if(data.packedPreview instanceof Uint8Array){
      assert.ok(transfers.includes(data.packedPreview.buffer));
      data={...data,packedPreview:structuredClone(data.packedPreview,{transfer:[data.packedPreview.buffer]})};
    }
    messages.push(data);
  }};
  const mocks={self:worker,testSurveyProjection:()=>projection,Worker:class{
    postMessage(data){
      if(data.model)return;
      surveyFrames.push(data);
      queueMicrotask(()=>this.onmessage({data:{sequence:data.sequence,contextTracks:[],error:surveyError}}));
    }
  },OffscreenCanvas:class{
    constructor(width,height){Object.assign(this,{width,height});}
  },ImageData:class{constructor(data,width,height){Object.assign(this,{data,width,height});}},
  createImageBitmap:async source=>{bitmaps.push(source);return {close(){}};}};
  const saved=Object.keys(mocks).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  for(const [key,value] of Object.entries(mocks))Object.defineProperty(globalThis,key,{value,configurable:true});
  const yieldTasks=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.method(globalThis,'fetch',(url,request)=>new Promise((resolve,reject)=>{
    const frame=Number(new URL(url,'http://localhost').searchParams.get('frame'));
    started.push(frame);
    bodies.set(frame,request.body);
    contentTypes.set(frame,new Headers(request.headers).get('content-type'));
    if(frame===8&&request.body instanceof Blob){
      rejectedBlobs.push(frame);
      reject(new TypeError('Chromium rejected the upload Blob'));return;
    }
    const abort=fail=>request.signal.addEventListener('abort',()=>fail(request.signal.reason),{once:true});
    if(frame===81){abort(reject);return;}
    if(frame===83){
      resolve({status:200,ok:true,json:()=>new Promise((_,fail)=>abort(fail))});return;
    }
    uploads.set(frame,status=>resolve(new Response(JSON.stringify({frame,sha256:'fixture-model',rows:[]}),{status})));
  }));
  try{
    await import('../../../../user_application/web/domains/drone/reality_view/live_street_worker.js');
    const rig=profile.reality_cameras;
    worker.onmessage({data:{model:{size:2,run_id:'fixture',wide:{side:2,rgb_tiles:true,sha256:'fixture-model',labels:[2],thresholds:[.4]}}}});
    for(let frame=1;frame<=6;frame++){
      const pixels=new Uint8Array(6*2*2*4).fill(frame);
      buffers.push(pixels.buffer);
      worker.onmessage({data:{sequence:frame,native:true,wide:true,
        pose:{rig,time_s:frame*.05,height_m:7,east_m:0,north_m:0,heading_deg:0,pitch_deg:0,roll_deg:0},pixels}});
    }
    assert.deepEqual(started,[1,2,3]);
    uploads.get(3)(200);uploads.get(2)(409);
    await yieldTasks();
    assert.deepEqual(started,[1,2,3,4,5]);
    assert.equal(messages.length,0);
    uploads.get(4)(503);
    await yieldTasks();
    assert.deepEqual(started,[1,2,3,4,5,6]);
    uploads.get(5)(200);uploads.get(6)(200);uploads.get(1)(200);
    for(let tries=0;messages.length<6&&tries<8;tries++)await yieldTasks();
    assert.deepEqual(messages.map(data=>data.sequence),[1,2,3,4,5,6]);
    assert.match(messages[1].error,/409/);
    assert.equal(messages[3].busy,true,'temporary inference loss must leave the ordered worker and tracker alive');
    assert.match(messages[3].notice,/503/);
    assert.ok(messages.filter(data=>!data.error&&!data.busy).every(data=>Array.isArray(data.tracks)));
    assert.deepEqual(messages.map(data=>new Uint8Array(data.pixelBuffer)[0]),[1,2,3,4,5,6]);
    assert.ok(buffers.every(buffer=>buffer.byteLength===0));

    worker.onmessage({data:{sequence:7,native:false,wide:true,
      pose:{rig,time_s:.35,height_m:7,east_m:0,north_m:0,heading_deg:0,pitch_deg:0,roll_deg:0},
      bitmap:{width:4,height:6,close(){}},pixels:new Uint8Array(6*2*2*4)}});
    uploads.get(7)(200);
    await yieldTasks();
    assert.equal(messages.at(-1).sequence,7);
    assert.ok(Array.isArray(messages.at(-1).tracks));
    assert.deepEqual(surveyFrames,[]);
    resolveProjection({width:4,height:8,close(){}});
    await yieldTasks();
    assert.deepEqual(surveyFrames.map(frame=>[frame.sequence,frame.contextOnly]),[[7,true]]);
    surveyError='Camera inference response 503';
    for(const sequence of [71,72]){
      worker.onmessage({data:{sequence,native:false,wide:true,
        pose:{rig,time_s:sequence*.05,height_m:7,east_m:0,north_m:0,heading_deg:0,pitch_deg:0,roll_deg:0},
        bitmap:{width:4,height:6,close(){}},pixels:new Uint8Array(6*2*2*4)}});
      uploads.get(sequence)(200);await yieldTasks();
      assert.ok(Array.isArray(messages.at(-1).tracks));
    }
    assert.deepEqual(surveyFrames.map(frame=>frame.sequence),[7,71],'back off the unavailable auxiliary checkpoint');
    const side=448,plane=3*side*side,made=bitmaps.length,pixels=new Uint8Array(6*plane);
    for(let lens=0;lens<6;lens++){pixels.fill(16+lens*32,lens*plane,(lens+1)*plane);pixels[(lens+1)*plane-1]=255;}
    worker.onmessage({data:{model:{size:side,run_id:'fixture',wide:{side,rgb_tiles:true,sha256:'fixture-model',labels:[2],thresholds:[.4]}}}});
    const original=pixels.slice();
    worker.onmessage({data:{sequence:8,native:true,wide:true,deferPreview:true,
      pose:{rig,time_s:.4,height_m:7,east_m:0,north_m:0,heading_deg:0,pitch_deg:0,roll_deg:0},pixels}});
    await yieldTasks();
    assert.deepEqual(rejectedBlobs,[8],'the temporary upload can fail independently of camera capture');
    assert.ok(bodies.get(8) instanceof Uint8Array,'retry the same pixels without the browser Blob store');
    assert.equal(contentTypes.get(8),'application/vnd.aerodt.wide-traffic-rgb-tiles.v1');
    assert.deepEqual(bodies.get(8),original);
    uploads.get(8)(200);await yieldTasks();
    const stored=messages.at(-1);
    assert.equal(stored.sequence,8);
    assert.equal(bitmaps.length,made,'a closed camera inspection must not expand the six-lens RGB preview');
    assert.ok(stored.packedPreview instanceof Uint8Array,'retaining a preview must also bypass the Blob store');
    assert.deepEqual(stored.packedPreview,original);
    assert.equal(bodies.get(8).byteLength,0,'the raw camera must be free to recycle the upload buffer');
    assert.deepEqual(new Uint8Array(stored.pixelBuffer),original);
    worker.onmessage({data:{inspectPacked:stored.packedPreview,side}});
    for(let tries=0;messages.at(-1)===stored&&tries<100;tries++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(messages.at(-1).type,'camera-inspection');
    assert.equal(bitmaps.length,made+1);
    assert.deepEqual(bitmaps.at(-1).data,unpackWideTrafficRgb(original,side));
    assert.deepEqual([bitmaps.at(-1).width,bitmaps.at(-1).height],[896,1344]);

    for(const [late,fresh] of [[81,82],[83,84]]){
      for(const sequence of [late,fresh]){
        const bytes=new Uint8Array(6*plane).fill(sequence);
        worker.onmessage({data:{sequence,native:true,wide:true,deferPreview:true,
          pose:{rig,time_s:sequence*.05,height_m:15,east_m:0,north_m:0,heading_deg:0,pitch_deg:0,roll_deg:0},pixels:bytes}});
      }
      assert.ok(bodies.get(fresh) instanceof Uint8Array,'keep sending raw pixels while the Blob store recovers');
      uploads.get(fresh)(200);
      const stop=performance.now()+700;
      while(messages.at(-1)?.sequence!==fresh&&performance.now()<stop)await new Promise(resolve=>setTimeout(resolve,10));
      assert.deepEqual(messages.slice(-2).map(item=>item.sequence),[late,fresh],
        'an unanswered upload cannot leave newer camera results waiting in the ordered queue');
      assert.equal(messages.at(-2).busy,true);
      assert.equal(new Uint8Array(messages.at(-2).pixelBuffer)[0],late);
      assert.ok(Array.isArray(messages.at(-1).tracks));
    }
  }finally{
    for(const [key,descriptor] of saved){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
    }
    hooks.deregister();
  }
});

test('a held native camera opens on demand and superseded async photos cannot replace a newer lens selection',async()=>{
  const panel=Object.create(StreetPanel.prototype),reads=[],painted=[],closed=[];
  const imageElement={style:{}},status={};
  Object.assign(panel,{inspector:{open:false},exposures:[],text:ko=>ko,
    el:id=>id==='[data-inspected]'?imageElement:status,
    inspectPicture(image,detail){painted.push([image.id,detail,this.selected]);}});
  const deferred=id=>({readBitmap:()=>new Promise(resolve=>{reads.push([id,()=>resolve({id,close:()=>closed.push(id)})]);})});
  const first=deferred(10),second=deferred(11),unused=deferred(12);
  panel.displayed={preview:first,detail:'boxes-10'};panel.selected='front';
  panel.showInspection();assert.equal(reads.length,0);
  panel.inspector.open=true;panel.showInspection();panel.showInspection();
  assert.equal(reads.length,1);
  assert.equal(imageElement.style.visibility,'hidden','an older photo must not show behind a new pending inspection');
  panel.displayed={preview:second,detail:'boxes-11'};panel.selected='rear';panel.showInspection();
  assert.equal(reads.length,1,'only one source exposure is decoded at a time');
  reads[0][1]();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(closed,[10]);assert.deepEqual(reads.map(([id])=>id),[10,11]);
  panel.inspector.open=false;reads[1][1]();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(painted,[]);
  panel.inspector.open=true;panel.showInspection();
  assert.deepEqual(painted,[[11,'boxes-11','rear']]);
  assert.equal(imageElement.style.visibility,'');
  panel.retirePicture({preview:unused});assert.equal(panel.recycledPreview,undefined);
  panel.releasePictures();
  assert.deepEqual(closed,[10,11]);
});

test('an open live camera keeps its completed picture and boxes visible while the next exposure decodes',async()=>{
  const panel=Object.create(StreetPanel.prototype),canvas={style:{}},status={},frames=[];
  let finish;
  Object.assign(panel,{inspector:{open:true},el:s=>s==='[data-inspected]'?canvas:status,
    text:s=>s,inspectPicture:(_image,detail)=>frames.push(detail)});
  panel.displayed={preview:{},detail:40};await panel.showInspection();
  panel.displayed={preview:{readBitmap:()=>new Promise(resolve=>{finish=resolve;})},detail:41};
  const pending=panel.showInspection();
  assert.equal(canvas.style.visibility,'');assert.deepEqual(frames,[40]);
  finish({close(){}});await pending;
  assert.equal(canvas.style.visibility,'');assert.deepEqual(frames,[40,41]);
  panel.displayed={preview:{readBitmap:()=>new Promise(resolve=>{finish=resolve;})},detail:42};
  const lensSwitch=panel.showInspection(true);
  assert.equal(canvas.style.visibility,'hidden');
  finish({close(){}});await lensSwitch;assert.deepEqual(frames,[40,41,42]);
});

test('closing the optical worker cancels its single outstanding inspection',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    if(id.startsWith('/communication/'))return next(new URL('communication/browser/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {UrbanPerceptionPanel}=await import('../../../../user_application/web/domains/drone/reality_view/urban_perception.js');
    const panel=Object.create(UrbanPerceptionPanel.prototype),messages=[];
    panel.liveWorker={postMessage:msg=>messages.push(msg),terminate:()=>messages.push('closed')};
    const blob=new Blob(['camera']);
    const photo=panel.readPackedPreview(blob,448);
    await assert.rejects(panel.readPackedPreview(blob,448),/busy/);
    panel.closeLiveWorker();
    await assert.rejects(photo,/closed/);
    assert.deepEqual(messages,[{inspectPacked:blob,side:448},'closed']);
    assert.equal(panel.pendingInspection,null);
  }finally{hooks.deregister();}
});

test('opaque optical surfaces share live material values while retaining separate screen and transmission programs',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/build/three.module.js',repo);
  const hooks=registerHooks({resolve(id,context,next){return next(id==='three'?three.href:id,context);}});
  try{
    const T=await import(three.href);
    const {separateOpticalPasses}=await import('../../../../digital_twin/visualization/web/optical_material_passes.js');
    let target=null;
    const draw=(_camera,_scene,_geometry,material)=>material;
    const renderer={getRenderTarget:()=>target,renderBufferDirect:draw};
    const release=separateOpticalPasses(renderer);
    const material=new T.MeshStandardMaterial();
    const paint=(m,object={})=>renderer.renderBufferDirect(null,null,null,m,object,null);
    assert.equal(paint(material),material);
    target={};
    const glassPass=paint(material);
    assert.notEqual(glassPass.id,material.id);
    assert.equal(paint(material),glassPass);
    material.roughness=.37;material.color.setHex(0x234566);material.needsUpdate=true;
    assert.equal(glassPass.color,material.color);assert.equal(glassPass.roughness,.37);
    assert.equal(glassPass.version,material.version);
    assert.notEqual(paint(material,{isInstancedMesh:true}),glassPass);
    let disposed=0;glassPass.addEventListener('dispose',()=>disposed++);
    material.dispose();assert.equal(disposed,1);
    const custom=new T.ShaderMaterial();assert.equal(paint(custom),custom);
    release();assert.equal(renderer.renderBufferDirect,draw);assert.equal(disposed,1);
  }finally{hooks.deregister();}
});

test('the flight strip reports navigation and pause state without consulting surrounding traffic',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const fields=new Map(['progress','[data-distance]','[data-time]','[data-phase]','[data-height]','[data-groundspeed]','[data-heading]'].map(name=>[name,{}]));
    const view=Object.assign(Object.create(BlockComparison.prototype),{
      studio:{text:ko=>ko,get urban(){throw Error('Navigation display must not request scene actors');}},
      el:name=>fields.get(name),
    });
    const state={
      phase:'flying',time_s:73.8,altitude_m:7,heading_deg:-20,north_mps:3,east_mps:-4,climb_mps:5,
      urban_course:{planned_m:490,progress_m:120.5},
    };
    view.instruments(state);
    assert.equal(fields.get('[data-time]').textContent,'1:13');
    assert.equal(fields.get('[data-height]').textContent,'7.0');
    assert.equal(fields.get('[data-groundspeed]').textContent,'18');
    assert.equal(fields.get('[data-heading]').textContent,'340°');
    assert.deepEqual(fields.get('progress'),{max:490,value:120.5});
    assert.equal(fields.get('[data-phase]').textContent,'비행 중');
    view.instruments({...state,paused:true});
    assert.equal(fields.get('[data-phase]').textContent,'일시정지');
    view.instruments({...state,north_mps:0,east_mps:18.54/3.6});
    assert.equal(fields.get('[data-groundspeed]').textContent,'18');
    view.instruments({...state,north_mps:0,east_mps:20/3.6});
    assert.equal(fields.get('[data-groundspeed]').textContent,'20');
    view.instruments({...state,east_mps:undefined});
    assert.equal(fields.get('[data-groundspeed]').textContent,'—');
  }finally{hooks.deregister();}
});

test('the paired camera transfers credits only through the current receiver and session',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const source={},origin='http://localhost',sequence=[],credits=[],returned=[];
    const port=()=>({postMessage:m=>sequence.push(m),close:()=>sequence.push('closed')});
    const first=port(),last=port(),link=Object.create(BlockComparison.prototype);
    link.frame={contentWindow:source};link.localCameras=true;link.lakeside=true;
    link.studio={session:'active',win:{location:{origin}},cameraCredit:(...args)=>credits.push(args),
      urban:{sensor:{recycleImagePixels:buffer=>returned.push(buffer)}}};
    const event={origin,source,ports:[first],data:{session:'active',type:'aerodt.block.camera'}};
    for(const invalid of [{source:{}},{origin:'https://example.org'},{data:{...event.data,session:'previous'}},{ports:[]}]){
      link.receive({...event,...invalid});
    }
    assert.deepEqual(sequence,[]);
    link.receive(event);first.onmessage({data:'next'});
    link.receive({...event,ports:[last]});first.onmessage({data:'next'});last.onmessage({data:'next'});
    const memory=new ArrayBuffer(96);
    first.onmessage({data:{type:'recycle-street-rgba',buffer:memory}});
    last.onmessage({data:{type:'recycle-street-rgba',buffer:memory}});
    last.onmessage({data:'next-street-rgba'});last.onmessage({data:'next-street'});
    link.frames=new Map();link.cameraTimes=[];
    const flight={frame:11,state:{time_s:1}};
    link.remember(flight,'detail');
    for(let i=12;i<=75;i++)link.remember({frame:i,state:{time_s:i/10}},'traffic');
    last.onmessage({data:{type:'retain-exposure',sequence:11}});
    assert.equal(link.processingFrames?.get(11),flight.state,'a delayed survey lost its original flight snapshot');
    last.onmessage({data:{type:'retain-exposure',sequence:73}});
    for(let i=76;i<=145;i++)link.remember({frame:i,state:{time_s:i/10}},'traffic');
    assert.equal(link.processingFrames.get(73).time_s,7.3);
    last.onmessage({data:'close'});last.onmessage({data:'next'});
    assert.deepEqual(sequence,['online','closed','online','closed']);
    assert.deepEqual(credits,[[first,1,'bitmap'],[last,1,'bitmap'],[last,5,'street-rgba'],[last,3,'street']]);
    assert.equal(link.cameraPort,null);
    assert.deepEqual(returned,[memory]);
  }finally{hooks.deregister();}
});

test('landing departure retries only while a clear camera report and a grounded acknowledgement are current',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const sent=[];
    const block=Object.assign(Object.create(BlockComparison.prototype),{
      landing:true,waitingTakeoff:true,groundCameraReady:true,
      studio:{send(command){sent.push(command.action);}},
    });
    function publish(time,trafficHold=false,phase='ready'){
      block.departureClearAt=time-.1;
      block.startWhenAligned({time_s:time,phase,visual_landing:{traffic_hold:trafficHold}});
    }
    publish(10);
    publish(10.4);
    publish(11.1,true);
    assert.deepEqual(sent,['takeoff']);
    publish(11.2);
    assert.deepEqual(sent,['takeoff','takeoff']);
    publish(11.3,false,'takeoff');
    publish(13);
    assert.deepEqual(sent,['takeoff','takeoff']);
    assert.equal(block.waitingTakeoff,false);
  }finally{hooks.deregister();}
});

test('a late optical result holds the map while the flight advances and both clocks rejoin without rewinding',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const {ExposureClock}=await import('../../../../digital_twin/visualization/web/drone_street_motion.js');
    const flight=[],map=[],hud=[],fields=new Map(),clock=new ExposureClock();
    const state=time_s=>({time_s,phase:'flying',north_m:time_s,east_m:0,altitude_m:7,heading_deg:0,
      pitch_deg:0,roll_deg:0,rotors_rpm:[],urban_actors:[],urban_course:{progress_m:time_s,planned_m:492,lap:1}});
    const first=state(1),studio={latest:{state:first},urban:{render(s){flight.push(s.time_s);}},session:'session',text:ko=>ko};
    const view=Object.assign(Object.create(BlockComparison.prototype),{studio,clock,shown:first,exposures:[first],
      frame:{contentDocument:{dispatchEvent(e){map.push(e.detail.time);}}},instruments(s){hud.push(s.time_s);},
      el(name){if(!fields.has(name))fields.set(name,{});return fields.get(name);},
      dialog:{dataset:{},toggleAttribute(key,on){this.dataset[key]=on;}},draws:[],arrivals:[0],cameraTimes:[]});
    clock.receive(1,0);
    for(let i=0;i<=12;i++){studio.latest.state=state(1+i/10);view.present(100*i);}
    assert.equal(flight.at(-1),2.2,'an inference stall froze the external flight');
    assert.ok(map.at(-1)<=1.28&&hud.at(-1)>2);
    assert.equal(view.el('[data-observation-delay]').hidden,false);
    for(let i=13;i<30;i++){
      const now=i*100,s=state(1+i/10);
      studio.latest.state=s;view.shown=s;view.exposures.push(s);clock.receive(s.time_s,now);view.present(now);
    }
    const mapSteps=map.slice(1).map((t,i)=>t-map[i]);
    assert.ok(Math.max(...mapSteps)<.171,'catch-up jumped '+Math.max(...mapSteps)+' simulation seconds in a 100 ms paint');
    const afterStall=flight.slice(flight.indexOf(2.2)+1);
    assert.ok(afterStall.length>=15,'flight inset froze while the map caught up');
    assert.equal(view.el('[data-observation-delay]').hidden,true);
    assert.equal(flight.at(-1),map.at(-1));
    assert.ok(map.every((time,i)=>i===0||time>=map[i-1]));
    assert.ok(flight.every((time,i)=>i===0||time>=flight[i-1]));
    const recent=state(4);
    view.shown=recent;view.exposures.push(recent);clock.receive(4,3000);
    studio.latest.state=state(4.67);view.present(3030);
    assert.equal(flight.at(-1),map.at(-1),'a newly completed observation must not flash a delay or jump the preview');
    view.paused=true;view.held=view.shown;view.present(3100);
    const held=flight.at(-1);studio.latest.state=state(5);view.present(4000);
    assert.equal(flight.at(-1),held);
  }finally{hooks.deregister();}
});

test('an aligned ground exposure starts the live flight before inference and survives a pause at startup',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const origin='https://aerodt.test',source={},state={phase:'ready',time_s:.12,paused:false},sent=[],field={};
    const studio={latest:{state},win:{location:{origin}},session:'one',send:m=>sent.push(m),text:ko=>ko};
    const view=Object.assign(Object.create(BlockComparison.prototype),{studio,frame:{contentWindow:source},waitingTakeoff:true,
      frames:new Map([[3,state]]),el:()=>field,instruments(){},paused:false,run:{}});
    const event={source,origin,data:{type:'aerodt.block.camera.ready',session:'one',sequence:3,time:.12}};
    view.receive({...event,data:{...event.data,time:.15}});
    assert.deepEqual(sent,[]);
    studio.latest.state={...state,paused:true};
    view.receive(event);assert.deepEqual(sent,[]);
    studio.latest.state=state;view.flightState(state);
    view.receive(event);assert.deepEqual(sent,[{type:'action',action:'takeoff'}]);
    assert.equal(view.shown,undefined,'a camera navigation fix is not an inference result');
  }finally{hooks.deregister();}
});

test('flight transport consumes every wire state while a renderer holds delivery, then publishes the latest pose and intervening IMU',async()=>{
  const entry='../../../../communication/browser/drone_camera_flight.js';
  const {bindCameraFlight,openCameraFlight}=await import(entry).catch(error=>error.code==='ERR_MODULE_NOT_FOUND'?{}:Promise.reject(error));
  assert.ok(bindCameraFlight&&openCameraFlight,'the flight socket needs independent receipt during a camera draw');
  const messages=[],sent=[];let wire;
  class Socket{
    constructor(){wire=this;}
    send(data){sent.push(data);}
    close(){this.onclose?.();}
  }
  const scope={postMessage:m=>messages.push(m),close(){}};
  bindCameraFlight(scope,Socket);
  scope.onmessage({data:{type:'connect',url:'ws://localhost/flight'}});
  wire.onopen();
  const receive=(frame,type='state')=>wire.onmessage({data:JSON.stringify({type,frame,state:{time_s:frame/25,
    camera_imu:[[frame,frame/25,0,0,0,0,0,-9.8]],urban_actors:[{id:'civil',east_m:frame}]}})});
  const delivered=()=>messages.filter(m=>m.type==='message').map(m=>m.data);
  receive(0,'ready');scope.onmessage({data:{type:'ack',frame:0}});
  for(let frame=1;frame<=32;frame++)receive(frame);
  assert.deepEqual(delivered().map(m=>m.frame),[0,1]);
  scope.onmessage({data:{type:'send',data:'{"type":"action","action":"pause"}'}});
  assert.deepEqual(sent,['{"type":"action","action":"pause"}']);
  scope.onmessage({data:{type:'ack',frame:0}});assert.equal(delivered().length,2);
  scope.onmessage({data:{type:'ack',frame:1}});
  const latest=delivered().at(-1);
  assert.equal(latest.frame,32);
  assert.deepEqual(latest.state.urban_actors,[{id:'civil',east_m:32}]);
  assert.deepEqual(latest.state.camera_imu.map(row=>row[0]),Array.from({length:31},(_,i)=>i+2));
  assert.equal(messages.at(-1).received,33);
  scope.onmessage({data:{type:'close'}});receive(33);assert.equal(delivered().length,3);
  class BlockedWorker{constructor(){throw Error('worker blocked');}}
  assert.ok(openCameraFlight({Worker:BlockedWorker,WebSocket:Socket},new URL('ws://localhost/flight')) instanceof Socket);
  let worker;
  class Relay{constructor(){worker=this;}postMessage(m){this.last=m;}terminate(){}}
  const c=openCameraFlight({Worker:Relay,WebSocket:{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3},clearTimeout,setTimeout},new URL('ws://localhost/flight'));
  worker.onmessage({data:{type:'open'}});
  c.onmessage=()=>assert.deepEqual(worker.last,{type:'ack',frame:71},'the socket can receive the next pose during synchronous six-lens submission');
  worker.onmessage({data:{type:'message',data:{frame:71},received:72,arrivals:[100]}});
  worker.onmessage({data:{type:'close'}});
});

test('a busy optical consumer keeps one survey and the newest six-lens exposure, with navigation from every arrival',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    if(id.startsWith('/communication/'))return next(new URL('communication/browser/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const path='../../../../user_application/web/domains/drone/reality_view/street_camera_receipt_worker.js';
    const {StreetCameraReceipt}=await import(path).catch(error=>error.code==='ERR_MODULE_NOT_FOUND'?{}:Promise.reject(error));
    assert.ok(StreetCameraReceipt,'the camera needs an independent, bounded receiver');
    const {CameraInertialWindow}=await import('../../../../communication/browser/drone_inertial_frame.js');
    const photo=[],credits=[],recycled=[],closed=[];
    const retained=[];
    const source={postMessage(m){
      if(typeof m==='string')credits.push(m);
      else if(m.type==='retain-exposure')retained.push(m.sequence);
      else recycled.push(m.buffer);
    },close(){closed.push('camera');}};
    const view={postMessage(m){photo.push(m);},close(){closed.push('view');}};
    new StreetCameraReceipt(source,view);
    const origin={latitude:37,longitude:127,orthometric_height_m:10};
    const receive=(frame,pass)=>{
      const time=frame*.02,imu=new CameraInertialWindow();
      imu.append([[frame,time,0,0,0,0,0,-9.8]]);
      const sensors=imu.exposure({time_s:time,sensors:{gps:{has_3d_fix:true,time_s:time,latitude_deg:37,
        longitude_deg:127,altitude_m:10,velocity_ned_mps:[0,0,0]},magnetometer:{time_s:time,field_body_ut:[25,0,45]}}},{origin});
      const pixels=new Uint8Array(6);
      source.onmessage({data:{pass,sequence:frame,time,pixels,width:2,height:3,
        observation:{version:2,model_id:'camera',rig:{order:['up','down','left','right','front','rear']},scene:'urban_day',sensors}}});
    };
    view.onmessage({data:'next-street-rgb'});
    assert.equal(credits.length,5,'an empty receipt queue fills all five available rig slots');
    receive(1,'traffic');
    assert.equal(credits.length-1,5,'submitting a consumed exposure keeps optical readbacks overlapping');
    for(let frame=2;frame<=30;frame++)receive(frame,frame===6||frame===18?'detail':'traffic');
    assert.deepEqual(photo.map(x=>x.sequence),[1]);
    assert.equal(credits.length-30,2,'a waiting consumer needs only two overlapping optical readbacks');
    assert.equal(recycled.length,27);
    view.onmessage({data:'next-street-rgb'});view.onmessage({data:'next-street-rgb'});
    assert.deepEqual(photo.map(x=>[x.sequence,x.observation.imu_sequence,x.observation.imu_gaps]),[[1,1,0],[18,18,0],[30,30,0]]);
    assert.deepEqual(retained,[1,18,30]);
    assert.ok(photo.every(x=>x.observation.time_s===x.time&&x.observation.rig.order.length===6));
    view.onmessage({data:{type:'camera-active',active:false}});
    const before=credits.length;
    receive(31,'traffic');receive(32,'traffic');
    assert.equal(credits.length,before);assert.equal(photo.length,3);
    view.onmessage({data:{type:'camera-active',active:true}});
    view.onmessage({data:'next-street-rgb'});receive(33,'traffic');
    assert.equal(photo.at(-1).observation.imu_sequence,33);
    view.onmessage({data:'close'});assert.deepEqual(closed,['camera','view']);assert.equal(credits.at(-1),'close');
  }finally{hooks.deregister();}
});

test('yielding between lenses preserves exposure poses, atlas ownership and a single scenery revision',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin'+id.replace('/visualization/','/visualization/web/'),repo).href,context);
    if(id.startsWith('/communication/'))return next(new URL('communication/browser/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {UrbanFlight}=await import('../../../../user_application/web/domains/drone/reality_view/urban_flight.js');
    const flight=Object.create(UrbanFlight.prototype),writes=[],encoded=[],photos={revision:0};
    let worldTime,paints=0,changeTiles=false,now=0,paintMs=16;
    const win={setTimeout,clearTimeout,cancelAnimationFrame:clearImmediate,performance:{now:()=>now},
      requestAnimationFrame(cb){return setImmediate(()=>{assert.ok(flight.craft.visible);worldTime=999;
        paints++;now+=paintMs;if(changeTiles){photos.revision++;changeTiles=false;}cb();});}};
    Object.assign(flight,{host:{ownerDocument:{hidden:false,defaultView:win}},craft:{visible:true},
      world:{photos,update(time){worldTime=time;}},sensor:{mounts:[0,1,2,3],renderer:{domElement:{}},
        captureMounts(state,first,end){assert.equal(flight.craft.visible,false);assert.equal(worldTime,state.time_s);
          for(let i=first;i<end;i++)writes[i]=[state.time_s,photos.revision,i];}}});
    const encoder={encode(){encoded.push(writes.map(v=>v.slice()));return Promise.resolve({avc:true});}};
    await Promise.all([flight.capture({time_s:2},100,encoder,true),flight.capture({time_s:3},100,encoder,true)]);
    assert.equal(paints,6);
    assert.deepEqual(encoded, [2,3].map(t=>[0,1,2,3].map(i=>[t,0,i])));
    changeTiles=true;await flight.capture({time_s:4},100,encoder,true);
    assert.deepEqual(encoded.at(-1),[0,1,2,3].map(i=>[4,1,i]));
    assert.equal(paints,7);
    paintMs=85;await flight.capture({time_s:5},100,encoder,true);
    assert.equal(paints,9);
    assert.deepEqual(encoded.at(-1),[0,1,2,3].map(i=>[5,1,i]));
  }finally{hooks.deregister();}
});

test('a returned camera buffer is filled again and rejected after the raster size changes',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const {UrbanCamera}=await import('../../../../digital_twin/visualization/web/drone_urban_world.js');
    let frame=0,storage=0;
    const gl={createBuffer:()=>({}),bufferData:()=>storage++,readPixels(){},bindBuffer(){},
      fenceSync:()=>({}),flush(){},clientWaitSync:()=>1,ALREADY_SIGNALED:1,
      getBufferSubData:(_binding,_offset,pixels)=>pixels.fill(++frame),deleteSync(){},deleteBuffer(){}};
    const camera=Object.assign(Object.create(UrbanCamera.prototype),{
      size:2,columns:2,rows:3,renderer:{getContext:()=>gl,setSize(){}},target:{setSize(){}},
    });
    const first=await camera.readImagePixels();
    const returned=structuredClone(first.pixels.buffer,{transfer:[first.pixels.buffer]});
    assert.equal(first.pixels.byteLength,0);
    camera.recycleImagePixels(returned);
    const second=await camera.readImagePixels();
    assert.equal(second.pixels.buffer,returned);
    assert.ok(second.pixels.every(value=>value===2));
    assert.equal(storage,1);
    camera.setRasterSize(3);
    camera.recycleImagePixels(returned);
    const third=await camera.readImagePixels();
    assert.equal(third.pixels.byteLength,3*3*6*4);
    assert.equal(storage,2);
  }finally{hooks.deregister();}
});

test('RGB tiles read fewer bytes and restore the framebuffer before using the RGBA fallback',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const {UrbanCamera}=await import('../../../../digital_twin/visualization/web/drone_urban_world.js');
    const rgb={width:6};
    let target=null;
    const reads=[];
    const gl={createBuffer:()=>({}),bufferData(){},readPixels(_x,_y,w,h){reads.push([target,w,h]);},bindBuffer(){},
      fenceSync:()=>({}),flush(){},clientWaitSync:()=>1,ALREADY_SIGNALED:1,
      getBufferSubData:(_binding,_offset,pixels)=>pixels.fill(127),deleteSync(){},deleteBuffer(){}};
    const renderer={getContext:()=>gl,getRenderTarget:()=>target,setRenderTarget:value=>{target=value;},
      domElement:{width:8,height:12}};
    const camera=Object.assign(Object.create(UrbanCamera.prototype),{
      size:4,columns:2,rows:3,renderer,packCameraPixels:()=>rgb,
    });
    const result=await camera.readImagePixels(true);
    assert.deepEqual([result.width,result.height,result.pixels.length],[8,12,288]);
    assert.equal(target,null);
    camera.recycleImagePixels(result.pixels.buffer);
    assert.equal((await camera.readImagePixels(true)).pixels.buffer,result.pixels.buffer);

    camera.packCameraPixels=()=>{throw Error('RGB texture unavailable');};
    const fallback=await camera.readImagePixels(true);
    assert.equal(fallback.pixels.length,384);
    assert.equal(camera.rgbPackFailed,true);
    assert.deepEqual(reads,[[rgb,6,12],[rgb,6,12],[null,8,12]]);
  }finally{hooks.deregister();}
});

test('six live lenses reuse the same animated bone texture and the next world pose uploads its own matrices',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const T=await import('three');
    const {CampusOpticalScene}=await import('../../../../digital_twin/visualization/web/campus_optical_scene.js');
    const geometry=new T.BoxGeometry(),count=geometry.attributes.position.count;
    geometry.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Uint16Array(count*4),4));
    geometry.setAttribute('skinWeight',new T.Float32BufferAttribute(Array.from({length:count*4},(_,i)=>i%4===0?1:0),4));
    const source=new T.SkinnedMesh(geometry,new T.MeshBasicMaterial()),root=new T.Bone(),figure=new T.Group();
    source.name='body';source.add(root);source.bind(new T.Skeleton([root]));figure.add(source);
    figure.animations=[new T.AnimationClip('walk',1,[])];
    const world=Object.assign(Object.create(CampusOpticalScene.prototype),{scene:new T.Scene(),actors:new Map(),
      children:[figure],rigidTraffic:{},lakeside:true,actorFrame:7,liveCameraRenderer:{},
      shadowShape:new T.PlaneGeometry(),shadowMaterial:new T.MeshBasicMaterial()});
    const {node}=world.makeActor({id:'child',kind:'child'});
    const skeleton=node.getObjectByName('body').skeleton,bone=skeleton.bones[0];
    skeleton.computeBoneTexture();
    const original=skeleton.boneTexture.version;
    for(const position of [1,4]){
      world.actorFrame++;
      bone.position.x=position;node.updateMatrixWorld(true);
      const expected=new Float32Array(new T.Matrix4().multiplyMatrices(bone.matrixWorld,skeleton.boneInverses[0]).elements);
      for(let lens=0;lens<6;lens++){
        skeleton.update();
        assert.deepEqual(skeleton.boneMatrices.slice(0,16),expected);
      }
      assert.equal(skeleton.boneTexture.version-original,world.actorFrame-7);
    }
    world.liveCameraRenderer=null;
    skeleton.update();skeleton.update();
    world.liveCameraRenderer={};skeleton.update();
    assert.equal(skeleton.boneTexture.version-original,5);
  }finally{hooks.deregister();}
});

test('fisheye face culling keeps every shadow caster and restores off-camera groups after each face',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const T=await import('three');
    const {CampusOpticalScene}=await import('../../../../digital_twin/visualization/web/campus_optical_scene.js');
    const world=Object.create(CampusOpticalScene.prototype),seen=[];
    world.scene=new T.Scene();
    const near=new T.Group(),away=new T.Group(),actor=new T.Group();
    actor.position.set(0,0,8);world.scene.add(near,away,actor);world.scene.updateMatrixWorld();
    const bounds=z=>new T.Box3(new T.Vector3(-1,-1,z-1),new T.Vector3(1,1,z+1));
    world.photos={cameraBounds:new Map([[near,bounds(-8)],[away,bounds(8)]])};
    world.actors=new Map([[1,{node:actor,bounds:new T.Sphere(new T.Vector3(),1)}]]);
    let cached=false;
    world.hasCameraShadow=()=>cached;
    const camera=new T.PerspectiveCamera(70,1,.05,100);
    camera.updateMatrixWorld();
    const renderer={coordinateSystem:T.WebGLCoordinateSystem,render:()=>seen.push([near.visible,away.visible,actor.visible])};
    world.renderCameraFace(renderer,camera);
    cached=true;world.renderCameraFace(renderer,camera);
    camera.rotation.y=Math.PI;camera.updateMatrixWorld();
    world.renderCameraFace(renderer,camera);
    assert.deepEqual(seen,[[true,true,true],[true,false,false],[false,true,true]]);
    assert.ok(near.visible&&away.visible&&actor.visible);
  }finally{hooks.deregister();}
});

test('live lenses skip a traffic batch only when every instance misses the frustum',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const T=await import('three');
    const {CampusOpticalScene}=await import('../../../../digital_twin/visualization/web/campus_optical_scene.js');
    const geometry=new T.BoxGeometry(),material=new T.MeshPhysicalMaterial({transmission:1});
    const mesh=new T.InstancedMesh(geometry,material,2),matrix=new T.Matrix4();
    const place=(index,x)=>{
      mesh.setMatrixAt(index,matrix.makeTranslation(x,0,-8));
      mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingSphere();
    };
    place(0,-24);place(1,24);
    const camera=new T.PerspectiveCamera(60,1,.05,100);
    camera.updateMatrixWorld();
    const seen=[],renderer={coordinateSystem:T.WebGLCoordinateSystem,render(){seen.push(mesh.visible);}};
    const world=Object.assign(Object.create(CampusOpticalScene.prototype),{
      scene:new T.Scene(),photos:{cameraBounds:new Map()},actors:new Map(),rigidTraffic:{groups:new Map([['glass',{mesh}]])},
      hasCameraShadow:()=>false,liveCameraRenderer:renderer,
    });
    world.scene.add(mesh);world.scene.updateMatrixWorld();
    const frustum=new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
    assert.ok(frustum.intersectsObject(mesh));
    world.renderCameraFace(renderer,camera);
    assert.deepEqual(seen,[false]);assert.ok(mesh.visible);
    camera.lookAt(24,0,-8);camera.updateMatrixWorld();
    world.renderCameraFace(renderer,camera);
    camera.lookAt(0,0,-8);camera.updateMatrixWorld();
    place(1,0);world.renderCameraFace(renderer,camera);
    place(1,24);mesh.position.x=-24;world.scene.updateMatrixWorld();
    world.renderCameraFace(renderer,camera);
    assert.deepEqual(seen,[false,true,true,true]);
    mesh.position.x=0;world.scene.updateMatrixWorld();mesh.visible=false;
    world.renderCameraFace(renderer,camera);assert.equal(mesh.visible,false);
    mesh.visible=true;world.liveCameraRenderer=null;
    world.renderCameraFace(renderer,camera);assert.equal(seen.at(-1),true);
    world.liveObserverRenderer=renderer;
    renderer.render=()=>{assert.equal(mesh.visible,false);throw Error('draw interrupted');};
    assert.throws(()=>world.renderCameraFace(renderer,camera),/draw interrupted/);
    assert.ok(mesh.visible);
  }finally{hooks.deregister();}
});

test('camera/map translation requires two distinct wall normals and repeated exposures in launch coordinates',()=>{
  const site={buildings:[{id:'hall',footprint:[[100,200],[100,220],[120,220],[120,200]]}]};
  const anchor=[100,200],fix=new StreetRegistration(site);
  const h=Math.PI/6,c=Math.cos(h),s=Math.sin(h);
  const local=(e,n)=>[c*(e-4)+s*(4-n),-1,-s*(e-4)+c*(4-n)];
  const wall=(a,b)=>({start:local(...a),end:local(...b),height:4});
  const faces=[wall([2,0],[8,0]),wall([0,2],[0,8])];
  const update=(time_s,wallFaces)=>fix.update({time_s,north_m:3,east_m:5,heading_deg:30},
    [{id:1,label:5,age:0,wallFaces}],anchor);
  assert.equal(update(1,faces).length,2);
  assert.equal(fix.offset(1),null);
  update(1.3,faces);
  assert.ok(Math.abs(fix.offset(1.3).e+1)<1e-7);
  assert.ok(Math.abs(fix.offset(1.3).n-1)<1e-7);
  assert.equal(fix.offset(4),null);
  fix.reset();
  update(6,[faces[0],faces[0]]);update(6.2,[faces[0],faces[0]]);
  assert.equal(fix.offset(6.2),null);
  update(7,faces);update(7,faces);
  assert.equal(fix.offset(7),null);
});

test('AVC exposures round-trip calibration and require both parameter sets and an IDR on every seek', () => {
  const picture=Uint8Array.of(0,0,0,1,9,240,0,0,1,103,100,0,0,3,1,0,0,1,104,7,0,0,0,1,101,22);
  const observation={version:2, rig:profile.reality_cameras, sensors:{reference:'건국대'}};
  const packet=packCameraAvcFrame(39,2.45,picture,observation);
  const result=readCameraFrame(packet.buffer);
  assert.deepEqual([result.format,result.sequence,result.time,result.video,result.observation],['avc',39,2.45,picture,observation]);
  for (const at of [9,18,24]) {
    const delta=picture.slice();delta[at]=1;
    assert.throws(()=>packCameraAvcFrame(39,2.45,delta,observation));
  }
  new DataView(packet.buffer).setUint32(16,50000,true);
  assert.throws(()=>readCameraFrame(packet.buffer));
});

test('the art school retains its survey roof and opens the sky garden toward the actual camera course',()=>{
  const [x,y,z]=artsCoordinates(artsRoof.east[0],46.1,artsRoof.east[1]);
  assert.ok(Math.abs(x-55.28)<.04 && Math.abs(z)<1e-8 && y===46.1);
  assert.ok(coversArtsRecess([[47,38.7,.8],[8.5,38.7,1],[22,7.3,.9]]));
  assert.equal(coversArtsRecess([[0,47,0],[13.3,47,0],[13.3,47,-1]]),false);
  assert.equal(coversArtsRecess([[22,8,-17],[24,22,-17],[26,8,-17]]),false);
  assert.ok(coversArtsRecess([[-8.09,2.67,-.64],[.02,5.33,-.63],[-.04,5.36,-13.09]]));
  assert.equal(coversArtsRecess([[-8.09,2.67,-.64],[.02,5.33,-.63],[-.04,11.2,-13.09]]),false);
  const elevated=artsTrees.find(t=>t[3]>0);
  assert.ok(artsCoordinates(elevated[0],elevated[3],elevated[1]).every((v,i)=>Math.abs(v-[19.5,16.68,-2.8][i])<1e-6));
  const launch=[176.99,-515.11],pose={north_m:0,east_m:0,height_m:15,heading_deg:0};
  const [az,el]=artsPanoramaLook(pose,launch);
  assert.ok(az<0&&az>-90&&el>0);
  assert.ok(Math.abs(artsPanoramaLook({...pose,heading_deg:90},launch)[0]-az+90)<1e-8);
  const entrance=artsPanoramaLook(pose,launch,'entrance');
  assert.ok(entrance[1]<el && entrance[2]<75);
  assert.equal(artsPanoramaLook({...pose,height_m:null},launch),null);
});

test('a restarted JPEG keeps scan bytes and rejects a different encoding or incomplete band', async () => {
  const header=[255,216,255,192,0,17,8,0,16,0,32,3,1,34,0,2,17,1,3,17,1,
    255,218,0,12,3,1,0,2,17,3,17,0,63,0];
  const strip=end=>Uint8Array.from([...header,0xff,0,end,255,217]);
  const bands=[strip(1),strip(2)];
  const bytes=new Uint8Array(await joinCameraBands(bands,32,32).arrayBuffer());
  assert.deepEqual(joinCameraBands(bands,32,32,true),bytes);
  assert.equal(bytes[8],32);
  assert.deepEqual([...bytes.slice(21,27)],[255,221,0,4,0,2]);
  assert.deepEqual([...bytes.slice(-10)],[255,0,1,255,208,255,0,2,255,217]);
  assert.throws(()=>joinCameraBands(bands,32,31),/dimensions/);
  const changed=strip(3);changed[17]=2;
  assert.throws(()=>joinCameraBands([bands[0],changed],32,32),/encoding/);
  assert.throws(()=>joinCameraBands([bands[0],changed.slice(0,-1)],32,32),/encoding/);
});

test('cubemap bounds include every visible fisheye ray on all six OpenGL faces', () => {
  const size=1024, directions=[[1,0,0],[0,-1,0],[0,0,1],[-.36,.48,-.8],[1/Math.sqrt(3),1/Math.sqrt(3),1/Math.sqrt(3)]];
  for(const axis of directions)for(const deg of [66,90,98,110])for(let face=0;face<6;face++){
    const half=deg*Math.PI/180,b= lensFaceBounds(face,axis,half,size);
    for(let iy=0;iy<33;iy++)for(let ix=0;ix<33;ix++){
      const u=2*ix/32-1,v=2*iy/32-1;
      const ray=[[1,-v,-u],[-1,-v,u],[u,1,v],[u,-1,-v],[u,-v,1],[-u,-v,-1]][face];
      if(ray.reduce((s,a,i)=>s+a*axis[i],0)<Math.cos(half)*Math.hypot(...ray))continue;
      const x=(u+1)*size/2,y=(v+1)*size/2;
      assert.ok(b && x>=b[0] && y>=b[1] && x<=b[0]+b[2] && y<=b[1]+b[3]);
    }
  }
  assert.equal(lensFaceBounds(1,[1,0,0],98*Math.PI/180,size),null);
});

test('survey aim follows received position and heading, and the glazing mask selects only recessed panes', () => {
  const pose={north_m:0,east_m:0,heading_deg:0,height_m:16},launch=[77.4,-503.22];
  const first=libraryPanoramaLook(pose,launch);
  assert.ok(first[0]>0 && first[0]<90);assert.deepEqual(first.slice(1),[0,61]);
  assert.ok(Math.abs(libraryPanoramaLook({...pose,heading_deg:90},launch)[0]-first[0]+90)<1e-7);
  assert.equal(libraryPanoramaLook({...pose,height_m:undefined},launch),null);
  const square=libraryPanoramaLook(pose,launch,'monument');
  assert.ok(square[0]<-90 && square[0]>-135 && square[1]<-35);
  assert.equal(square[2],52);
  const attr=rows=>({count:rows.length,getX:i=>rows[i][0],getY:i=>rows[i][1],getZ:i=>rows[i][2]});
  const normals=attr([[0,0,1],[0,0,1],[0,0,1]]);
  assert.deepEqual([...recessedPaneMask(attr([[5,10,-3.8],[4,12,-4.08],[2,11,-4.08]]),normals)],[0,1,1]);
  assert.equal(recessedPaneMask(attr([[0,1,0],[2,2,0],[3,1,0]]),normals),null);
});

test('four calibrated optical axes are body-relative and each image has a perpendicular vertical', () => {
  const {mounts, width_px, height_px, hfov_deg} = profile.reality_cameras;
  assert.deepEqual(mounts.map(m => m.id), CAMERA_ORDER);
  assert.deepEqual(mounts.map(m => m.direction_frd), [[0,0,-1], [0,0,1], [0,-1,0], [0,1,0]]);
  for (const {offset_frd_m, direction_frd, image_up_frd} of mounts) {
    assert.equal(Math.hypot(...image_up_frd), 1);
    assert.equal(direction_frd.reduce((sum, v, i) => sum + v * image_up_frd[i], 0), 0);
    assert.ok(offset_frd_m[2] < profile.body_clearance_m);
  }
  assert.equal(width_px, height_px);
  assert.equal(width_px, 2048);
  assert.equal(profile.reality_cameras.projection, 'equidistant');
  assert.equal(hfov_deg, 196);
});

const dot = (a,b) => a.reduce((s,v,i) => s + v * b[i], 0);
test('six calibrated lenses cover the sphere and invert pinhole rays at the corners for either direction',()=>{
  const rig=profile.reality_cameras,size=640,projector=new MetricProjection(rig,size);
  const pose={height_m:5.5,pitch_deg:9,roll_deg:-7};
  const mounts=[...rig.mounts,...rig.axial_mounts,...rig.lateral_mounts],lenses=mounts.map((_,i)=>projector.lensGeometry(i,pose));
  assert.deepEqual(mounts.slice(4).map(m=>[m.id,m.projection,m.hfov_deg]),['front','rear','left','right'].map(id=>[id,'rectilinear',100]));
  const mounted=[0,1,4,5,6,7].map(i=>lenses[i]);
  for(let bearing=0;bearing<360;bearing+=2)for(let elev=-90;elev<=90;elev+=3){
    const az=bearing*Math.PI/180,el=elev*Math.PI/180;
    const world=[100*Math.sin(az)*Math.cos(el),100*Math.sin(el),-100*Math.cos(az)*Math.cos(el)];
    assert.ok(mounted.some(lens=>lens.pixel(world)),'uncovered direction '+[bearing,elev]);
  }
  for(const i of [4,5,6,7]){
    const lens=lenses[i];
    for(const [u,v] of [[.05,.06],[.95,.94],[.5,.5],[.12,.82]]){
      assert.ok(opticalRay(mounts[i],196,u,v));
      const ray=lens.directionAt(u*size,v*size),p=lens.pixel(ray.map((x,k)=>lens.origin[k]+x*32));
      assert.ok(Math.hypot(p[0]+.5-u*size,p[1]+.5-v*size)<1e-5);
    }
  }
});

test('virtual side views and the raw rectilinear side image use the same physical rays',()=>{
  const rig=profile.reality_cameras,pose={height_m:5.5,pitch_deg:0,roll_deg:0};
  const projection=new MetricProjection(rig,128);
  assert.deepEqual(Array.from({length:6},(_,i)=>nativeCameraTile({width:256,height:512},i)),[0,1,6,7,4,5]);
  for(const i of [0,1]){
    const native=projection.lensGeometry(6+i,pose),virtual=projection.lensGeometry(2+i,pose);
    assert.equal(virtual.directionAt(4,64),null);
    for(const [u,v] of [[.5,.5],[.33,.45],[.58,.6]]){
      const uv=sidePixel(u,v,196,100),r=virtual.directionAt(u*128,v*128);
      const pixel=native.pixel(r.map((x,k)=>native.origin[k]+4*x));
      assert.ok(Math.hypot(...uv.map((x,k)=>x*128-.5-pixel[k]))<1e-5);
    }
  }
  assert.equal(sidePixel(0,0,196,100),null);
});

test('front and rear person outlines recover different ground positions and reject clipped feet',()=>{
  const size=640,rig=profile.reality_cameras,projector=new MetricProjection(rig,size);
  const pose={height_m:5.5,pitch_deg:0,roll_deg:0};
  for(const cam of [4,5]){
    const lens=projector.lensGeometry(cam,pose),z=cam===4?-30:30;
    const foot=lens.pixel([0,-5.5,z]),head=lens.pixel([0,-3.8,z]);
    const box=[315,head[1]+.5,325,foot[1]+.5],observed=[],unresolved=[];
    const crop={cam,label:1,q:.92,area:50,box};
    locateAxialInstances([crop,{...crop,box:[315,box[1],325,640]}],lens,size,pose,observed,unresolved);
    assert.equal(observed.length,1);assert.equal(unresolved.length,1);
    const obj=observed[0];assert.equal(obj.positionKind,'perspective_foot');
    assert.ok(Math.abs(obj.p[2]-z)<.01&&Math.abs(obj.measurement.dimensions.height-1.7)<.01);
  }
});

test('a forward bus with the lower bumper outside the frame can be placed from its roof and full width',()=>{
  const rig=profile.reality_cameras,size=640,pose={height_m:6.7,pitch_deg:0,roll_deg:0};
  const lens=new MetricProjection(rig,size).lensGeometry(4,pose);
  const pixels=[];
  for(const x of [-1.445,1.445])for(const y of [-6.7,-3.6])for(const z of [-14.2,-1.8]){
    const [u,v]=lens.pixel([x,y,z],true);pixels.push([u+.5,v+.5]);
  }
  const box=[Math.min(...pixels.map(p=>p[0])),Math.min(...pixels.map(p=>p[1])),Math.max(...pixels.map(p=>p[0])),size];
  const observed=[],bearing=[],crop={cam:4,label:12,q:.91,box,area:500};
  locateAxialInstances([crop,{...crop,box:[0,box[1],box[2],size]}],lens,size,pose,observed,bearing);
  assert.equal(observed.length,1);assert.equal(bearing.length,1);
  assert.ok(Math.hypot(observed[0].p[0],observed[0].p[2]+8)<2);
});

test('every ray on the 196 degree equidistant disk fits its true perspective subview, including rays behind the lens plane', () => {
  const limit = Math.tan(SUBVIEW_FOV * Math.PI / 360);
  for (let degrees = 0; degrees < 360; degrees += 2) {
    const phi = degrees * Math.PI / 180;
    const x = Math.cos(phi), y = Math.sin(phi);
    const q = FISHEYE_QUADRANTS.find(q => q.x === +(x >= 0) && q.y === +(y >= 0));
    for (let radius = 0; radius <= 100; radius += 2) {
      const theta = radius / 100 * profile.reality_cameras.hfov_deg * Math.PI / 360;
      const ray = [Math.sin(theta)*x,Math.sin(theta)*y,Math.cos(theta)];
      const depth = dot(ray, q.direction);
      assert.ok(depth > 0 && Math.abs(dot(ray,q.right) / depth) < limit && Math.abs(dot(ray,q.up) / depth) < limit);
      const projected = [dot(ray,q.right), dot(ray,q.up), depth];
      const back = ray.map((v,i) => q.right[i]*projected[0] + q.up[i]*projected[1] + q.direction[i]*depth);
      assert.ok(dot(ray,back) > 1 - 1e-10);
    }
  }
});

test('both nose and tail are covered despite four vertical and lateral mounts', () => {
  const cosLimit = Math.cos(profile.reality_cameras.hfov_deg * Math.PI / 360);
  for (let pitch = -90; pitch <= 90; pitch += 3) for (let yaw = 0; yaw < 360; yaw += 3) {
    const p = pitch * Math.PI / 180, y = yaw * Math.PI / 180;
    const ray = [Math.cos(p)*Math.cos(y),Math.cos(p)*Math.sin(y),Math.sin(p)];
    assert.ok(profile.reality_cameras.mounts.some(m => dot(ray,m.direction_frd) > cosLimit));
  }
  for (const ray of [[1,0,0],[-1,0,0]]) assert.ok(profile.reality_cameras.mounts.every(m => dot(ray,m.direction_frd) > cosLimit));
});

test('JPEG bytes, native frame number and simulation time round trip in one message', async () => {
  const rgb = Uint8Array.of(255, 216, 10, 20, 30, 255, 217);
  const packet = await packCameraFrame(9132, 365.28, new Blob([rgb])).arrayBuffer();
  const {sequence, time, jpeg} = readCameraFrame(packet);
  assert.equal(sequence, 9132);
  assert.equal(time, 365.28);
  assert.deepEqual(new Uint8Array(await jpeg.arrayBuffer()), rgb);
  assert.throws(() => readCameraFrame(packet.slice(0, 16)));
  new DataView(packet).setFloat64(8, NaN, true);
  assert.throws(() => readCameraFrame(packet));
});

test('pose and lens calibration travel inside one JPEG APP15, with legacy JPEG readers retaining their image', async () => {
  const original = Uint8Array.of(255,216,255,224,0,2,255,217);
  const observation = {version:1, model_id:'camera', rig:profile.reality_cameras, height_m:3.15, pitch_deg:7, roll_deg:-11};
  const bytes = await packCameraFrame(42,.8,new Blob([original]),observation).arrayBuffer();
  assert.deepEqual(packCameraFrame(42,.8,original,observation),new Uint8Array(bytes));
  const {sequence,time,jpeg,observation:received} = readCameraFrame(bytes);
  assert.deepEqual([sequence,time,received],[42,.8,observation]);
  const image = new DataView(await jpeg.arrayBuffer());
  assert.equal(image.getUint16(0),0xffd8);
  assert.equal(image.getUint16(2),0xffef);
  assert.deepEqual(new Uint8Array(image.buffer,4+image.getUint16(4)),original.slice(2));
  new DataView(bytes).setUint16(20,65535);
  assert.throws(()=>readCameraFrame(bytes),/Invalid camera observation/);
  assert.throws(()=>packCameraFrame(0,0,new Blob([original]),{junk:'a'.repeat(9000)}),/too large/);
  const window = {version:2,sensors:{imu:'a'.repeat(25000)}};
  const encoded = await packCameraFrame(4,1,new Blob([original]),window).arrayBuffer();
  assert.deepEqual(readCameraFrame(encoded).observation,window);
  assert.throws(()=>packCameraFrame(0,0,new Blob([original]),{version:2,sensors:{imu:'a'.repeat(49152)}}),/too large/);
});

test('older pinhole packages still render each tile through its own mount using one body transform', async () => {
  const poses = [], tiles = [], frame = {};
  const point = (matrix, v) => {assert.equal(matrix, frame); return [v.x + 10, v.y + 20, v.z + 30];};
  const vector = (matrix, v) => {assert.equal(matrix, frame); return [v.x, v.y || 0, v.z || 0];};
  const C = {Cartesian3: class {constructor(x, y, z) {Object.assign(this, {x,y,z});}},
    Matrix4:{multiplyByPoint:point, multiplyByPointAsVector:vector}, Math:{toRadians:d => d * Math.PI / 180}};
  const viewer = {scene:{screenSpaceCameraController:{}}, canvas:{}, camera:{frustum:{}, setView(pose){poses.push(pose);}},
    resize(){}, render(){this.canvas.eye = poses.length;}};
  const canvas = {getContext:() => ({drawImage(image, ...rect){tiles.push([image.eye, ...rect]);}}),
    toBlob(done, type){done(new Blob([], {type}));}};
  const rig = new DroneCameraRig(C, viewer, {...profile.reality_cameras, projection:'pinhole', hfov_deg:90, width_px:480, height_px:270}, canvas);
  assert.equal((await rig.capture(frame, () => {})).type, 'image/jpeg');
  assert.deepEqual(poses.map(p=>p.orientation.direction), [[0,0,1],[0,0,-1],[0,1,0],[0,-1,0],[1,0,0],[-1,0,0]]);
  assert.deepEqual(poses.map(p=>p.destination), [[10,20,30.05],[10,20,29.95],[10,20.08,30],[10,19.92,30],[10.1,20,30],[9.9,20,30]]);
  assert.deepEqual(tiles, [[1,0,0,480,270],[2,480,0,480,270],[3,0,270,480,270],[4,480,270,480,270],
    [5,0,540,480,270],[6,480,540,480,270]]);
});

test('a camera link connects on activation and a closed link never schedules another connection', () => {
  const sockets = [], timers = new Set(), status = [], messages = [];
  const scope = {location: {href: 'https://localhost:9876/'},
    WebSocket: class {constructor(url) {this.url = url; sockets.push(this);} close() {this.onclose();}},
    setTimeout(fn) {timers.add(fn); return fn;}, clearTimeout(fn) {timers.delete(fn);}};
  const link = new CameraStream(scope, 'a'.repeat(32), 'receiver', data => messages.push(data), value => status.push(value));
  assert.equal(sockets.length, 0);
  link.connect();
  assert.equal(sockets[0].url.protocol, 'wss:');
  assert.equal(socketUrl('/flight', {href: 'http://localhost/'}).protocol, 'ws:');
  sockets[0].onopen();
  sockets[0].onmessage({data:'online'});
  sockets[0].onclose();
  assert.deepEqual(status, ['connecting', 'open', 'disconnected']);
  assert.equal(timers.size, 1);
  link.close();
  sockets[0].onmessage({data:'late'});
  assert.deepEqual(messages, ['online']);
  assert.equal(timers.size, 0);
});

test('a detailed JPEG exceeding the wire budget is re-encoded from the same full-resolution exposure', async () => {
  const qualities = [];
  const atlas = {width:4096, height:4096, toBlob(done, type, quality) {
    assert.deepEqual([this.width, this.height, type], [4096,4096,'image/jpeg']);
    qualities.push(quality);
    done({size:quality === .97 ? 1200 : 900});
  }};
  const fixture = {C:{Math:{toRadians: v => v*Math.PI/180}}, viewer:{resize(){},camera:{frustum:{}}},
    spec:profile.reality_cameras, fisheye:true, mounts:[], canvas:atlas};
  assert.equal((await DroneCameraRig.prototype.capture.call(fixture, {}, () => {}, 1000)).size, 900);
  assert.deepEqual(qualities, [.97,.94]);
  await assert.rejects(DroneCameraRig.prototype.capture.call(fixture, {}, () => {}, 800), /capacity/);
});

function pairedView(BlockComparison,ExposureClock,manual=false,layout){
  const flight=[],map=[],fields=new Map(),clock=new ExposureClock();
  const state=time_s=>({time_s,phase:'flying',north_m:2*time_s,east_m:0,altitude_m:7,heading_deg:0,north_mps:2,east_mps:0,climb_mps:0,
    pitch_deg:0,roll_deg:0,rotors_rpm:[],urban_actors:[],urban_course:{progress_m:time_s,planned_m:492,lap:1,manual}});
  const first=state(1),studio={latest:{state:first},urban:{render(s){flight.push(s);}},session:'session',text:ko=>ko};
  const view=Object.assign(Object.create(BlockComparison.prototype),{studio,clock,shown:first,exposures:[first],
    frame:{contentDocument:{dispatchEvent(e){map.push(e.detail);}}},instruments(){},
    el(name){if(!fields.has(name))fields.set(name,{});return fields.get(name);},
    dialog:{dataset:layout?{layout}:{},toggleAttribute(key,on){this.dataset[key]=on;}},draws:[],arrivals:[0],cameraTimes:[],
    liveMotion:{north:2,east:0,up:0,turn:0,course:0}});
  clock.receive(1,0);
  // Exposures and flight reports 40 ms apart, each exposure shown 200 ms after it was taken.
  const fly=(from,to,step=40)=>{
    for(let now=from;now<=to;now+=step){
      const head=state(1+now/1000),shown=state(1+Math.max(0,now-200)/1000);
      studio.latest.state=head;view.timeline.push(head,now);
      if(shown.time_s>view.shown.time_s){view.shown=shown;view.exposures.push(shown);clock.receive(shown.time_s,now);}
      view.present(now);
    }
  };
  return {view,flight,map,fly,state,studio};
}

test('beside the map the flight thumbnail is redrawn about ten times a second, the map with every paint',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const {ExposureClock}=await import('../../../../digital_twin/visualization/web/drone_street_motion.js');
    const inset=pairedView(BlockComparison,ExposureClock);
    inset.fly(0,2000);
    assert.equal(inset.map.length,51,'the map is drawn with every paint');
    assert.ok(inset.flight.length>=17&&inset.flight.length<=22,'thumbnail drawn '+inset.flight.length+' times in 2 s');
    assert.ok(inset.flight.every((s,i)=>i===0||s.time_s>=inset.flight[i-1].time_s));
    // Held, it is drawn at once: both pictures stop on the same moment.
    const drawn=inset.flight.length;
    inset.view.paused=true;inset.view.held=inset.view.shown;inset.view.present(2010);
    assert.equal(inset.flight.length,drawn+1);
    assert.equal(inset.flight.at(-1).time_s,inset.map.at(-1).time);
    // Side by side the two pictures are the same size, and the flight is drawn with every paint as the map is.
    const split=pairedView(BlockComparison,ExposureClock,false,'split');
    split.fly(0,2000);
    assert.equal(split.flight.length,split.map.length);
  }finally{hooks.deregister();}
});

test('flown by hand the pilot sees the aircraft where its reports have it, ahead of the street the cameras saw',async()=>{
  const hooks=registerHooks({resolve(id,context,next){
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin/visualization/web/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {BlockComparison}=await import('../../../../user_application/web/domains/drone/reality_view/block_comparison.js');
    const {ExposureClock}=await import('../../../../digital_twin/visualization/web/drone_street_motion.js');
    const {view,flight,map,fly,state,studio}=pairedView(BlockComparison,ExposureClock,true);
    fly(0,3000);
    const last=map.at(-1),head=studio.latest.state;
    assert.equal(last.manual,true);
    // The street is drawn for a moment some tenths of a second back; the aircraft is led on from it to now.
    assert.ok(head.time_s-last.time>.15,'the street trails the flight by '+(head.time_s-last.time).toFixed(2)+' s');
    assert.ok(Math.abs(last.time+last.lead.time_s-head.time_s)<.12,'the aircraft is drawn within a report or two of now');
    assert.ok(Math.abs(last.lead.north_m-2*last.lead.time_s)<.05&&Math.abs(last.lead.east_m)<1e-6&&Math.abs(last.lead.heading_deg)<1e-6);
    assert.equal(last.lead.motion.north,2);
    assert.ok(map.every(detail=>detail.lead),'every paint leads the aircraft');
    // The thumbnail shows the same present moment, and being ahead of the street is not reported as a delay.
    assert.ok(Math.abs(flight.at(-1).time_s-head.time_s)<.2);
    assert.notEqual(view.el('[data-observation-delay]').hidden,false);
    // The cameras fall silent: the street stops, the aircraft goes on answering.
    const before=map.at(-1);
    for(let now=3040;now<=3600;now+=40){
      const report=state(1+now/1000);studio.latest.state=report;view.timeline.push(report,now);view.present(now);
    }
    const after=map.at(-1);
    assert.ok(after.time-before.time<.35,'the street ran on '+(after.time-before.time).toFixed(2)+' s past its last exposure');
    assert.ok(after.time+after.lead.time_s-(before.time+before.lead.time_s)>.45,'the aircraft kept moving');
    // Following its course nothing is led: both pictures share the street's moment, as before.
    const auto=pairedView(BlockComparison,ExposureClock,false);
    auto.fly(0,1000);
    assert.ok(auto.map.every(detail=>!detail.lead&&detail.manual===false));
  }finally{hooks.deregister();}
});

test('everything a flight can meet is made ready before it is shown, and a tile that comes in later before it is',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    if(id.startsWith('/visualization/'))return next(new URL('digital_twin'+id.replace('/visualization/','/visualization/web/'),repo).href,context);
    if(id.startsWith('/communication/'))return next(new URL('communication/browser/'+id.slice(15),repo).href,context);
    return next(id,context);
  }});
  try{
    const {UrbanFlight}=await import('../../../../user_application/web/domains/drone/reality_view/urban_flight.js');
    const flight=Object.create(UrbanFlight.prototype),log=[];
    let linked=false,target=null;
    const material={name:'paint',map:{isTexture:true,image:{},version:1}};
    const known=new Map([[material,{programs:new Map([['key',{isReady:()=>linked}]]),
      uniforms:{facade:{value:{isTexture:true,image:{},version:3}},tint:{value:1}}}]]);
    const renderer={shadowMap:{enabled:true},getRenderTarget:()=>target,setRenderTarget(next){target=next;},
      compile(object){
        log.push(['build',object.name,target?'target':'picture',renderer.shadowMap.enabled,world.everything,world.actors.join()]);
        return new Set([material]);
      },
      properties:{get(key){if(!known.has(key))known.set(key,{});return known.get(key);}},
      initTexture(picture){log.push(['picture',picture.version]);known.get(picture).__version=picture.version;}};
    const world={lakeside:true,scene:{name:'scene'},actors:[],everything:false,airframes:new Map(),
      warmSamples:()=>[{id:'warm-car--0',kind:'car',height_m:0},{id:'warm-bird--0',kind:'bird',height_m:0},{id:'crowd-warm',kind:'person',height_m:0}],
      update(time,state){world.actors=state.urban_actors.map(actor=>actor.id);},
      drawEverything(state,draw){world.everything=true;try{draw();}finally{world.everything=false;}}};
    const drawn=[];
    // Beside the lake the flight view draws with the cameras' own renderer.
    Object.assign(flight,{world,view:{},craft:{visible:true},observer:renderer,sensor:{rig:{vertical_mounts:[{}]},mounts:[0,1,2,3,4,5],renderer,
      captureMounts(state,first,end,live){drawn.push({state,span:[first,end],live,everything:world.everything});}}});
    flight.warmUp({time_s:3,north_m:10,east_m:20,altitude_m:0,urban_actors:[]});
    // The programs are asked for first: road users and fliers, then the walking group, each as the live cameras
    // draw (shadows off, to the picture and to a target), with the whole scene and the car park brought in.
    assert.deepEqual(log,[['build','scene','picture',false,true,'warm-car--0,warm-bird--0'],['build','scene','target',false,true,'warm-car--0,warm-bird--0'],
      ['build','scene','picture',false,true,'crowd-warm'],['build','scene','target',false,true,'crowd-warm']]);
    assert.equal(renderer.shadowMap.enabled,true);assert.equal(target,null);
    assert.equal(drawn.length,0,'nothing is drawn while the programs are being built');
    flight.finishWarmUp();
    assert.equal(drawn.length,0);
    linked=true;flight.finishWarmUp();
    assert.equal(flight.finishWarmUp,null);
    assert.deepEqual(drawn.map(row=>[row.state.urban_actors.map(actor=>actor.id).join(),row.span,row.live,row.everything,row.state.altitude_m]),
      [['warm-car--0,warm-bird--0',[0,6],true,true,7],['crowd-warm',[0,6],true,true,7]]);
    const [car,bird]=drawn[0].state.urban_actors;
    for(const actor of [car,bird]){
      const range=Math.hypot(actor.north_m-10,actor.east_m-20);
      assert.ok(range>=6&&range<=15,'placed '+range+' m from the aircraft');
    }
    assert.equal(car.height_m,0);assert.equal(bird.height_m,4.5);
    assert.equal(flight.craft.visible,true);
    // Once for a scene: the next flight in it starts at once.
    log.length=0;flight.warmUp({time_s:9,north_m:0,east_m:0,altitude_m:0,urban_actors:[]});
    assert.equal(log.length,0);assert.equal(flight.finishWarmUp,null);

    // A tile waits for its programs, then its pictures go up one at a time: its own map and the ones its shader was given.
    linked=false;
    let shown=false;
    const waiting=flight.prepareTile({name:'tile'}).then(()=>{shown=true;});
    await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(shown,false);
    assert.deepEqual(log,[['build','tile','picture',false,false,'crowd-warm'],['build','tile','target',false,false,'crowd-warm']]);
    linked=true;await waiting;
    assert.deepEqual(log.slice(2),[['picture',1],['picture',3]]);
    assert.equal(renderer.shadowMap.enabled,true);assert.equal(target,null);
    log.length=0;await flight.prepareTile({name:'next tile'});
    assert.deepEqual(log.filter(row=>row[0]==='picture'),[],'pictures already on the card are not sent again');

    // Away from the lake (the campus loop, 2026-12-12) the flight view has a renderer of its own, which draws with the
    // sun's shadows: a tile and the road users are made ready on both.
    const ownLog=[];let ownTarget=null;
    const own={shadowMap:{enabled:false},getRenderTarget:()=>ownTarget,setRenderTarget(next){ownTarget=next;},
      compile(object){ownLog.push(['build',object.name,ownTarget?'target':'picture',own.shadowMap.enabled]);return new Set([material]);},
      properties:renderer.properties,initTexture(){}};
    world.lakeside=false;world.hasCameraShadow=()=>false;
    const loop=Object.assign(Object.create(UrbanFlight.prototype),{world,view:{},craft:{visible:true},observer:own,sensor:flight.sensor});
    log.length=0;await loop.prepareTile({name:'loop tile'});
    // There the cameras draw with the sun's shadows as well (their shadowless live path is the lakeside's): made ready
    // without them only, a campus loop flight built 90 programs again at its start (2026-12-12 afternoon).
    assert.deepEqual(log.filter(row=>row[0]==='build').map(row=>row.slice(0,4)),[['build','loop tile','picture',false],['build','loop tile','target',false],
      ['build','loop tile','picture',true],['build','loop tile','target',true]]);
    assert.deepEqual(ownLog,[['build','loop tile','picture',true],['build','loop tile','target',true]]);
    assert.equal(own.shadowMap.enabled,false,'the renderer is left as it was');
    ownLog.length=0;loop.warmUp({time_s:3,north_m:0,east_m:0,altitude_m:0,urban_actors:[]});
    assert.equal(ownLog.length,4,'its road users too, away from the lake');
    // A course without traffic (the arts building) loads no road user models: there is nothing to warm up.
    const arts=Object.assign(Object.create(UrbanFlight.prototype),{world:{...world,airframes:undefined},view:{},craft:{visible:true},observer:own,sensor:flight.sensor});
    ownLog.length=0;log.length=0;arts.warmUp({time_s:3,north_m:0,east_m:0,altitude_m:0,urban_actors:[]});
    assert.deepEqual([ownLog.length,log.length,arts.finishWarmUp],[0,0,undefined]);
  }finally{hooks.deregister();}
});

test('the car park stands one car of every model for the warm-up and is laid out afresh afterwards',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const T=await import('three');
    const {CampusParkedCars}=await import('../../../../digital_twin/visualization/web/campus_parked_cars.js');
    const part=paint=>{
      const mesh=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial(),4);
      mesh.count=0;mesh.visible=false;
      return {mesh,local:new T.Matrix4().makeTranslation(0,1,0),paint};
    };
    const far={level:'far',points:[],active:[],sourceIndex:{setX(){},needsUpdate:false},parts:[part(true),part(false)]};
    const near={level:'near',points:[],active:[],sourceIndex:{setX(){},needsUpdate:false},parts:[part(true)]};
    const park=Object.assign(Object.create(CampusParkedCars.prototype),{buckets:[far,near],group:{visible:false},revision:4,north:0,east:0,height:0});
    const restore=park.warm(new T.Matrix4().makeTranslation(30,0,-12));
    const placed=new T.Matrix4();
    for(const {mesh,paint} of [...far.parts,...near.parts]){
      assert.deepEqual([mesh.count,mesh.visible,mesh.frustumCulled],[1,true,false]);
      mesh.getMatrixAt(0,placed);
      assert.deepEqual(new T.Vector3().setFromMatrixPosition(placed).toArray(),[30,1,-12]);
      // A painted panel takes its colour per car: the program built for it must be the coloured one.
      assert.equal(Boolean(mesh.instanceColor),paint);
    }
    assert.equal(park.group.visible,true);
    assert.equal(park.update({parkingRevision:9,visibleParking:new Set()},50,50,7),false,'the car park is left alone while it is drawn');
    restore();
    for(const {mesh} of [...far.parts,...near.parts])assert.deepEqual([mesh.count,mesh.visible,mesh.frustumCulled],[0,false,true]);
    assert.equal(park.group.visible,false);assert.equal(park.revision,undefined);
    // The next update lays the real cars out again.
    const point={key:'bay-1',ordinal:0,north:52,east:50,pose:new T.Matrix4().makeTranslation(50,0,-52),color:new T.Color(0x224466)};
    far.points=[point];near.points=[point];
    assert.equal(park.update({parkingRevision:9,visibleParking:new Set(['bay-1'])},50,50,7),true);
    const shown=[...far.parts,...near.parts].filter(({mesh})=>mesh.visible).map(({mesh})=>mesh.count);
    assert.deepEqual(shown,[1],'the car is drawn once, at the level its distance asks for');
  }finally{hooks.deregister();}
});

test('the warm-up is given one of every model a road user or flier can be drawn with',async()=>{
  const three=new URL('project_support/environment/visual_assets/node_modules/three/',repo);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
    return next(id,context);
  }});
  try{
    const {CampusOpticalScene}=await import('../../../../digital_twin/visualization/web/campus_optical_scene.js');
    const world=Object.assign(Object.create(CampusOpticalScene.prototype),{lakeside:true,people:[{},{},{}],children:[{},{}],gull:{},
      traffic:new Map([['bus',{}],['van',{}],['bicycle',{}],['dog',{}]])});
    const all=world.warmSamples(),rows=all.filter(row=>!row.id.startsWith('crowd-')),models=rows.map(row=>world.actorModel(row));
    assert.equal(new Set(models).size,rows.length,'no model is asked for twice');
    assert.equal(new Set(all.map(row=>row.id)).size,all.length);
    // A walking group's figure follows its id (campus_pedestrian_instances.js) and its detail the range: every figure
    // near and far (2026-12-12: those left out were built at the flight's first frames).
    const crowd=all.filter(row=>row.id.startsWith('crowd-')),figure=row=>Array.from(row.id).reduce((sum,c)=>sum+c.charCodeAt(0),0)%4;
    for(const far of [false,true])
      assert.deepEqual(crowd.filter(row=>row.far===far).map(figure).sort(),[0,1,2,3],far?'far':'near');
    const looks=kind=>models.filter(model=>model.startsWith(kind+'/')&&!model.endsWith('/crowd')).map(model=>model.split('/').at(-1)).sort();
    // The four moving car bodies, each walker and rider there is, both airframes and every kind of bird.
    assert.deepEqual(looks('car'),['hatchback','original','sedan','suv']);
    for(const kind of ['person','scooter','bus','van','bicycle','dog'])assert.deepEqual(looks(kind),['0','1','2'],kind);
    assert.deepEqual(looks('child'),['0','1']);
    assert.equal(models.filter(model=>model.startsWith('drone/')).length,2);
    assert.deepEqual(rows.filter(row=>row.kind==='bird').map(row=>row.species??'sparrow').sort(),['crow','gull','pigeon','sparrow']);
    assert.ok(crowd.every(row=>row.kind==='person'));
    // An actor of the flight with the same look is the same model: nothing more is built for it.
    const seen=new Set(models);
    for(const id of ['car-17','convoy-east-3','lake-4','p-209'])assert.ok(seen.has(world.actorModel({id,kind:'car'})),id);
    assert.ok(rows.every(row=>['id','kind','height_m','heading_deg','travel_m','phase_rad'].every(key=>key in row)));
  }finally{hooks.deregister();}
});
