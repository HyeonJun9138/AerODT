// Run the receiver's actual measurement and association on frozen exposures.
// The evaluation process keeps simulator object IDs and geometry on its side.
import fs from 'node:fs';
import readline from 'node:readline';
import {MetricProjection,SpatialTracks,addBirdObservations} from '../../digital_twin/visualization/web/fisheye_spatial.js';
import {lampObservations} from '../../digital_twin/visualization/web/camera_lamp_observations.js';
import {instanceCrops} from '../../digital_twin/visualization/web/camera_instance_geometry.js';
import {roadUserObservation} from '../../digital_twin/visualization/web/camera_road_user_range.js';

let group,projection,tracker;
const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of input){
  const request=JSON.parse(line);
  if(request.group!==group){
    group=request.group;projection=new MetricProjection(request.rig,request.side);tracker=new SpatialTracks();
  }
  if(request.cameraGap){
    process.stdout.write(JSON.stringify(tracker.update([],request.pose))+'\n');
    continue;
  }
  const packed=fs.readFileSync(request.packed);
  const half=4*(2*request.side)**2;
  if(request.operation==='road_user_features'){
    const features=[];
    for(let cam=0;cam<4;cam++){
      const lens=projection.lensGeometry(cam,request.pose);
      for(const crop of instanceCrops(request.instances,cam,request.side)){
        const observation=roadUserObservation(crop,lens,request.side,packed,request.pose);
        if(observation)features.push(observation);
      }
    }
    process.stdout.write(JSON.stringify(features)+'\n');
    continue;
  }
  if(request.operation==='lamp_features'){
    const features=[];
    for(let cam=0;cam<4;cam++)features.push(...lampObservations(cam,request.side,packed,packed.subarray(half),
      projection.lensGeometry(cam,request.pose),request.pose));
    process.stdout.write(JSON.stringify(features.map(({cam,indices,features,ray,origin})=>({cam,indices,features,ray,origin})))+'\n');
    continue;
  }
  const rgb=fs.readFileSync(request.rgb);
  if(packed.length!==2*half||rgb.length!==half)throw Error('Unexpected optical payload size');
  const cameraPose={...request.pose,navigation_source:request.pose.navigation_source??'calibrated_simulation_pose'};
  const obs=projection.observe(packed.subarray(0,half),rgb,cameraPose,packed.subarray(half),request.contact,request.instances,false,request.lamp,request.road,request.bodyFitLabels);
  if(request.nativeBirds?.length)addBirdObservations(obs.objects,request.nativeBirds,request.rig,request.pose);
  if(request.withoutAppearance)for(const obj of obs.objects){
    for(const crop of obj.detectorCrops??[])crop.appearance=null;
    if(obj.detectorCrop)obj.detectorCrop.appearance=null;
  }
  const tracks=tracker.update(obs.objects,request.pose,obs.busInFront);
  process.stdout.write(JSON.stringify(tracks)+'\n');
}
