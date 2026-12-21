import {MetricProjection, SpatialTracks} from '/visualization/fisheye_spatial.js';
import {assignTrackCosts} from '/visualization/camera_scene_tracks.js';
import {WideTrafficTracks} from '/visualization/camera_traffic_tracks.js';
import {TrafficFusion} from '/visualization/traffic_fusion.js';
import {wallHides} from '/visualization/camera_motion_estimate.js';
import {CameraCanineHistory} from '/visualization/camera_canine_observation.js';
import {CameraAircraftLights} from '/visualization/camera_aircraft_lights.js';
import {CameraStreetLandmarks,streetLandmarkEvidence} from '/visualization/camera_street_landmarks.js';
import {expandTrafficTiles} from '/communication/drone_camera_stream.js';

let projector,tracker,traffic,trafficKind,lights,canines,landmarks,model,geometryTime,trackModel,trackTime,aircraftTime,lastAircraft=[];
// A paused replay's exposure is also taken as these many seconds before it (two camera intervals at 25 Hz).
const STILL_BEFORE_S=[.08,.04];
function surfaceMask(pixels,size){
  const mask=new Uint8Array(128*128),step=2*size/128;
  for(let y=0;y<128;y++)for(let x=0;x<128;x++){
    const i=4*(Math.floor((y+.5)*step)*2*size+Math.floor((x+.5)*step));
    if(pixels[i+2]>=150)mask[y*128+x]=pixels[i];
  }
  return mask;
}
function projection(data) {
  if(model!==data.model||projector?.size!==data.size){
    model=data.model;projector=new MetricProjection(data.pose.rig,data.size);
  }
  return projector;
}
export function measureStreet(data) {
  const {pose,size,rgb,instances,ground,lamp,road,image}=data;
  try {
    const {pixels,intervals}=data.tiles?expandTrafficTiles(data.tiles,2*size):data;
    if(!data.tiles&&(model!==data.model||pose.time_s<=geometryTime||pose.time_s-geometryTime>3)){
      projector=null;lights=null;
    }
    const camera=projection(data);
    geometryTime=pose.time_s;
    const {objects,unusedBusBoxes,busInFront,fitBus}=camera.observe(pixels,rgb,pose,intervals,ground,instances,false,lamp,road,undefined,true,data.native,Boolean(data.tiles),data.terrain);
    let hits=[],aircraft=null;
    if (image){
      lights??=new CameraAircraftLights();
      const frame=lights.readPixels(image);
      if(data.aircraft)aircraft=lights.observations(frame.pixels,frame.side,pose);
      hits=streetLandmarkEvidence(data.sites??[],camera,pose,frame.pixels,frame.side,pixels);
    }
    return {objects,unusedBusBoxes,busInFront,fitBus,pixels,intervals,hits,aircraft,terrainMask:data.captureTerrain?surfaceMask(pixels,size):null,
      canineRGB:data.native||objects.some(o=>o.label===14&&o.groundContact)?rgb:null};
  } finally {
    image?.close();
  }
}
export function commitStreet(data,observation){
  const {pose}=data;
  const wide=observation.wide;
  // The road users of the six lenses are followed by TrafficFusion. `legacyTraffic` keeps the tracker it replaced,
  // for a side by side comparison of the two on one flight.
  const kind=data.legacyTraffic?'legacy':'fusion';
  let fresh=false;
  if(trackModel!==data.model||trafficKind!==kind||pose.time_s<trackTime||pose.time_s-trackTime>(wide?5:3)||!wide&&pose.time_s===trackTime){
    tracker=new SpatialTracks();canines=new CameraCanineHistory();landmarks=new CameraStreetLandmarks();lastAircraft=[];trackModel=data.model;
    trafficKind=kind;
    traffic=kind==='legacy'?new WideTrafficTracks(assignTrackCosts,()=>tracker.next++):new TrafficFusion(()=>tracker.next++,data.trafficCalibration);
    fresh=true;
  }
  trackTime=pose.time_s;
  let tests=observation;
  if(!('busInFront' in tests)){
    const camera=projection(data),lenses=pose.rig.mounts.map((_,cam)=>camera.lensGeometry(cam,pose));
    tests=camera.busEvidence(observation.pixels,observation.intervals,pose,lenses,observation.unusedBusBoxes);
  }
  // A paused replay sent to another moment has that one exposure: a track is shown only after a few agreeing
  // detections, so on a tracker just started it showed nothing (2026-12-12). The exposure is taken as the two before
  // it too, a camera interval apart, and its road users stand where it saw them.
  if(data.still&&fresh){
    for(const back of STILL_BEFORE_S){
      const before={...pose,time_s:pose.time_s-back},copies=observation.objects.map(o=>({...o}));
      tracker.update(wide?copies.filter(o=>o.positionKind!=='wide_rgb'):copies,before,tests.busInFront,tests.fitBus);
      if(wide)traffic.update(copies.filter(o=>o.positionKind==='wide_rgb'),before,data.streets,null,data.trees);
    }
  }
  if(observation.canineRGB&&(canines.seeds.length||observation.objects.some(o=>o.label===14))){
    canines.observe(projection(data),pose,observation.canineRGB,observation.objects);
  }
  const tracks=tracker.update(wide?observation.objects.filter(o=>o.positionKind!=='wide_rgb'):observation.objects,
    pose,tests.busInFront,tests.fitBus);
  if(wide){
    const walls=[...(data.buildings??[]),...tracks.filter(t=>t.label===5).flatMap(t=>t.observedWalls??[])];
    const eye=[pose.east_m,pose.height_m,-pose.north_m];
    const hidden=walls.length?p=>walls.some(w=>wallHides(eye,p,w.start,w.end,w.height)):null;
    tracks.push(...traffic.update(observation.objects.filter(o=>o.positionKind==='wide_rgb'),pose,data.streets,hidden,data.trees));
  }
  if(observation.aircraft){lastAircraft=observation.aircraft;aircraftTime=pose.time_s;}
  if(data.aircraft&&!observation.wide)for(const track of lastAircraft){
    const age=pose.time_s-aircraftTime;
    if(age===0)tracks.push(track);
    else if(age>0&&age<=1.4)tracks.push({...track,age,coasting:true,world:track.world.map((v,i)=>v+age*(track.velocity?.[i]??0))});
  }
  if(wide&&data.wideTrees){
    const known=[...(data.sites??[]).filter(s=>s.label!==4),...data.trees.map(t=>({id:t.key}))];
    const hits=(observation.hits??[]).filter(v=>v.label!==4||v.wideTree);
    return landmarks.merge(tracks,known,hits,pose);
  }
  return landmarks.merge(tracks,data.sites??[],observation.hits,pose);
}
self.onmessage = ({data}) => {
  try {
    const observation=measureStreet(data);
    const mask=observation.terrainMask;
    self.postMessage({sequence:data.sequence,tracks:commitStreet(data,observation),terrainMask:mask},mask?[mask.buffer]:[]);
  }
  catch(error){self.postMessage({sequence:data.sequence,error:error.message});}
};
