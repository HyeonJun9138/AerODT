import test from 'node:test';
import assert from 'node:assert/strict';
import {CameraInertialWindow,readInertialWindow} from '../../../../communication/browser/drone_inertial_frame.js';
import {CameraNavigation,forecastVelocity,flightDisplacement} from '../../../../digital_twin/visualization/web/drone_inertial_navigation.js';
import {DroneObservedMap,frameAt,toWorld} from '../../../../digital_twin/visualization/web/drone_observed_map.js';
import {MetricProjection,opticalRay,levelPoint} from '../../../../digital_twin/visualization/web/fisheye_spatial.js';
import {addFacadeStereo,stereoBaseline} from '../../../../digital_twin/visualization/web/camera_facade_stereo.js';
import {CameraPhotoConsistency} from '../../../../digital_twin/visualization/web/camera_photo_consistency.js';
import {observeStreetStructures} from '../../../../digital_twin/visualization/web/camera_street_structures.js';

const course={origin:{latitude:37.5,longitude:127,orthometric_height_m:28}};
const samples=[[1,.003,0,0,0,0,0,-9.81],[2,.006,0,0,0,0,0,-9.81]];
const sensors={gps:{time_s:.006,has_3d_fix:true,latitude_deg:37.5,longitude_deg:127,altitude_m:31,velocity_ned_mps:[0,0,0]},
  magnetometer:{time_s:.003,field_body_ut:[25,0,39]}};
const mount={direction_frd:[0,0,1],image_up_frd:[1,0,0],offset_frd_m:[0,0,0]};

test('three-second flight forecast follows GNSS travel through a turn, hover and a gap',()=>{
  const straight=forecastVelocity(null,0,[4,0,-1]);
  assert.deepEqual(flightDisplacement(straight,3),[0,3,-12]);
  assert.equal(forecastVelocity(straight,0,[4,0,0]),straight);
  let turn=straight;
  for(let i=1;i<=8;i++)turn=forecastVelocity(turn,i*.2,[4*Math.cos(i*.06),4*Math.sin(i*.06),0]);
  const [east,,south]=flightDisplacement(turn,3);
  assert.ok(turn.turn>.23&&east>4*Math.sin(.48)*3&&south<0);
  const hover=forecastVelocity(turn,2,[0,0,0]);
  assert.equal(hover.turn,0);assert.equal(Math.hypot(...flightDisplacement(hover,3)),0);
  const backwards=forecastVelocity(turn,7,[-4,0,0]);
  assert.equal(backwards.turn,0);assert.equal(flightDisplacement(backwards,3)[2],12);
});

test('translated calibrated images recover a textured wall while a single view or blank wall supplies no stereo faces',()=>{
  const rig={hfov_deg:196,mounts:[{...mount,direction_frd:[0,1,0],image_up_frd:[0,0,-1]}]},size=112;
  const pose={east_m:0,north_m:0,height_m:5,heading_deg:0,pitch_deg:0,roll_deg:0,time_s:1,navigation_source:'gnss_imu_compass'};
  const currentPose={...pose,north_m:2.4,heading_deg:3,pitch_deg:2,roll_deg:-1,time_s:1.7};
  const packed=new Uint8Array(16*size**2),ranges=new Uint8Array(packed.length);
  const empty={positions:new Float32Array(),support:new Float32Array(),uv:new Float32Array(),
    indices:new Uint32Array(),materialLabels:new Uint8Array(),matchedTriangles:0};
  function image(p){
    const luma=new Uint8Array(4*size**2),f=frameAt(p);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const ray=opticalRay(rig.mounts[0],196,(x+.5)/size,(y+.5)/size);if(!ray)continue;
      const world=toWorld(levelPoint(ray,p),f),dx=world[0]-p.east_m;
      if(dx<.55)continue;
      const distance=8/dx,z=-p.north_m+distance*(world[2]+p.north_m),h=p.height_m+distance*(world[1]-p.height_m);
      const i=y*2*size+x;
      luma[i]=128+30*Math.sin(2.9*z+.9*h)+35*Math.cos(3*h-1.1*z)+27*Math.sin(1.6*h+1.7*z);
      if(p===currentPose){packed[4*i]=5;packed[4*i+2]=255;ranges[4*i]=73;ranges[4*i+1]=172;}
    }
    return {pose:p,luma};
  }
  const older=image(pose),current=image(currentPose);
  const result=addFacadeStereo(empty,rig,size,packed,ranges,current,older);
  assert.ok(result.facadeStereo.triangles>70,result.facadeStereo.triangles);
  const errors=[...new Set(result.indices)].map(i=>Math.abs(toWorld(result.positions.subarray(3*i,3*i+3),frameAt(currentPose))[0]-8)).sort((a,b)=>a-b);
  assert.ok(errors[Math.floor(.90*errors.length)]<.5);
  assert.equal(addFacadeStereo(empty,rig,size,packed,ranges,current,current),empty);
  assert.equal(stereoBaseline(currentPose,pose),0);
  const projection=new MetricProjection(rig,size);
  const rgba=frame=>Uint8Array.from({length:4*frame.luma.length},(_,i)=>frame.luma[i>>2]);
  const measurements=frame=>projection.facadeHistory.observe(rig,size,rgba(frame),packed,frame.pose);
  assert.equal(measurements(older),null);
  const matcher=measurements(current),lens=projection.lensGeometry(0,currentPose);
  assert.equal(measurements(current),matcher);
  const objects=observeStreetStructures(0,size,packed,ranges,lens,currentPose,null,null,[],matcher);
  const facade=objects.find(o=>o.positionKind==='wall_parallax');
  assert.ok(facade);
  for(const [x,z] of [[facade.wallFace.x,facade.wallFace.z],[facade.wallFace.endX,facade.wallFace.endZ]]){
    assert.ok(Math.abs(toWorld([x,0,z],frameAt(currentPose))[0]-8)<.5);
  }
  assert.equal(measurements(older),null);
  older.luma.fill(128);current.luma.fill(128);
  assert.equal(addFacadeStereo(empty,rig,size,packed,ranges,current,older).facadeStereo.triangles,0);
});

test('an optical exposure carries measured rates and fixes, and ignores injected world pose and actors',()=>{
  const window=new CameraInertialWindow();window.append(samples);window.append(samples);
  const clean=window.exposure({time_s:.006,sensors},course);
  const altered=window.exposure({time_s:.006,sensors,north_m:900,heading_deg:73,urban_actors:[{kind:'car'}]},course);
  assert.deepEqual(clean,altered);assert.deepEqual(Object.keys(clean).sort(),['count','gnss','imu','magnetic','reference']);
  const rows=readInertialWindow(clean,.006);
  assert.deepEqual(rows.map(r=>r[0]),[1,2]);
  assert.throws(()=>readInertialWindow(clean,.004));
  const nav=new CameraNavigation(),pose=nav.estimate(clean,rows,.006);
  assert.equal(pose.height_m,3);assert.equal(pose.heading_deg,0);
  assert.equal(nav.estimate(clean,rows,1),null);
});

test('a banked camera derives its heading rate from the measured body gyro, including rotation about body Y',()=>{
  const gravity=9.80665, roll=Math.PI/4, s=Math.sin(roll), c=Math.cos(roll);
  const nav=new CameraNavigation();
  const reading={reference:[37,127,0],gnss:[0,37,127,0,0,0,0],magnetic:[0,25,39*s,39*c]};
  const pose=nav.estimate(reading,[[1,0,0,.1,.3,0,-gravity*s,-gravity*c]],0);
  assert.ok(Math.abs(pose.heading_rate_dps-(.1*s+.3*c)*180/Math.PI)<1e-8);
});

test('velocity fixes distinguish sustained forward acceleration from camera pitch after an IMU gap',()=>{
  const nav=new CameraNavigation(),gravity=9.80665;
  const fix=t=>({reference:[37.5,127,28],gnss:[t,37.5,127,30,3*t,0,0],magnetic:[t,25,0,39]});
  nav.estimate(fix(0),[[1,0,0,0,0,0,0,-gravity]],0);
  const rows=Array.from({length:61},(_,i)=>[201+i,1+i*.01,0,0,0,3,0,-gravity]);
  nav.estimate(fix(1.2),rows.slice(0,21),1.2);
  const pose=nav.estimate(fix(1.6),rows,1.6);
  assert.equal(pose.imu_gaps,1);
  for(const angle of [pose.roll_deg,pose.pitch_deg,pose.heading_deg])assert.ok(Math.abs(angle)<1e-6,angle);
});

test('repeated viewpoints do not confirm a surface; separated observations reconstruct a metric plane',()=>{
  const map=new DroneObservedMap(),rig={mounts:[mount]};
  const pose={north_m:0,east_m:0,height_m:3,heading_deg:0,time_s:0,roll_deg:0,pitch_deg:0,
    navigation_source:'gnss_imu_compass'};
  function observe(x,t){
    const rays=[];
    for(let i=-8;i<=8;i++)for(let j=-8;j<=8;j++)rays.push({cam:0,point:[i*.2-x,-3,j*.2],rgb:[110,120,135]});
    pose.east_m=x;pose.time_s=t;map.integrate(rays,pose,rig);
  }
  observe(0,0);observe(0,1);
  assert.equal([...map.surfaces()].length,0);
  observe(.8,2);observe(1.2,3);observe(.5,4);
  const surface=[...map.surfaces()];
  assert.ok(surface.length>15);
  assert.ok(surface.every(v=>Math.abs(v.p[1])<.45&&v.mask===1));
  assert.match(map.ply(),new RegExp('element vertex '+surface.length+'\n'));
});

test('photographic triangles have native-atlas UVs and stop at missing depth',()=>{
  const rig={hfov_deg:196,mounts:Array(4).fill(mount)},size=48, pixels=new Uint8ClampedArray((size*2)**2*4);
  for(let i=0;i<pixels.length;i+=4){pixels[i+1]=140;pixels[i+2]=245;}
  const model=new MetricProjection(rig,size),pose={roll_deg:0,pitch_deg:0};
  const full=model.observe(pixels,pixels,pose).photo;
  assert.ok(full.indices.length>0&&full.uv.every(x=>x>=0&&x<=1));
  assert.ok(full.indices.every(i=>i<full.positions.length/3));
  pixels.fill(0);
  assert.equal(model.observe(pixels,pixels,pose).photo.indices.length,0);
});

test('a laterally translated photographic patch supports its matching depth and rejects the false near surface',()=>{
  const forward={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]},sz=96;
  const comparison=new CameraPhotoConsistency({mounts:[forward],hfov_deg:196},sz);
  const pose={east_m:0,north_m:0,height_m:6,time_s:0,heading_deg:0,pitch_deg:0,roll_deg:0,navigation_source:'gnss_imu_compass'};
  function striped(center){
    const img=new Uint8ClampedArray(sz*sz*16);
    for(let y=0;y<sz;y++)for(let x=0;x<sz;x++){
      const i=4*(y*2*sz+x),level=128+8*(x-center);
      img[i]=img[i+1]=img[i+2]=level;
    }
    return img;
  }
  const prior=comparison.project(5,1,0),center=sz/2,pixel=4*(center*2*sz+center);
  assert.equal(comparison.compare(striped(prior.x),pose),null);
  assert.equal(comparison.compare(striped(prior.x),{...pose,time_s:.2,east_m:.1}),null);
  const score=comparison.compare(striped(center),{...pose,time_s:1,east_m:1});
  assert.ok(score([0,0,-5],pixel)>.9);
  assert.equal(score([0,0,-1],pixel),0);
  assert.equal(comparison.compare(striped(center),{...pose,time_s:20}),null);
});

test('campus sky and wide intervals create no measured surfaces; moving cars never enter the static map',()=>{
  const size=48,rig={hfov_deg:196,mounts:Array(4).fill(mount)},model=new MetricProjection(rig,size);
  const pixels=new Uint8ClampedArray((2*size)**2*4),interval=new Uint8ClampedArray(pixels.length);
  const pose={pitch_deg:0,roll_deg:0};
  function observe(label,lo=137,hi=143){
    for(let k=0;k<pixels.length;k+=4){pixels.set([label,140,248,255],k);interval.set([lo,hi,0,255],k);}
    return model.observe(pixels,pixels,pose,interval);
  }
  const road=observe(10);
  assert.ok(road.staticRays.length>0&&road.photo.indices.length>0);assert.equal(road.objects.length,0);
  assert.equal(observe(0).positions.length,0);
  const wide=observe(5,25,220);assert.equal(wide.staticRays.length,0);assert.equal(wide.photo.indices.length,0);
  const car=observe(2);assert.ok(car.objects.length>0&&car.objects.every(o=>o.reliable&&o.interval_m[0]<o.range&&o.range<o.interval_m[1]));
  assert.equal(car.staticRays.length,0);
  const distant=observe(2,25,220);assert.ok(distant.objects.every(o=>!o.reliable));
});
