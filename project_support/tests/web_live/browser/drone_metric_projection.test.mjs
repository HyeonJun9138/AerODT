import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {projectWidePoint,wideTrafficLenses,wideTrafficObjects} from '../../../../digital_twin/visualization/web/camera_wide_traffic.js';
import {WideTrafficTracks} from '../../../../digital_twin/visualization/web/camera_traffic_tracks.js';
import {advanceVehicleBody,correctTrafficMotion,forecastTrafficMotion,startTrafficMotion,trafficMeasurement,triangulateStoppedVehicle} from '../../../../digital_twin/visualization/web/camera_traffic_dynamics.js';
import {assignTrackCosts} from '../../../../digital_twin/visualization/web/camera_scene_tracks.js';
import {laneCorrectionNormal,laneGuidedForecast,observeTrafficLane,streetTangent,trafficLaneTangent,trafficStreetSegments,trafficTreeSites,vehicleRoadCoordinates} from '../../../../digital_twin/visualization/web/camera_traffic_streets.js';
import {observeRoadTrajectory,roadTrajectoryRow} from '../../../../digital_twin/visualization/web/camera_road_trajectory.js';
import {observeVehicleTravelDirection,roadDisplacement,vehicleTravelForecast} from '../../../../digital_twin/visualization/web/camera_road_kinematics.js';
import {registerHooks} from 'node:module';
import {addBirdObservations,groundIntersection, levelPoint, MetricProjection, opticalRay, SpatialTracks}
  from '../../../../digital_twin/visualization/web/fisheye_spatial.js';
import {sourcePixels} from '../../../../user_application/web/domains/drone/reality_view/surface_photo_inspector.js';
import {fitCameraVehicle,fitOutlineBody,sameVehicleSurface,vehicleShapes} from '../../../../digital_twin/visualization/web/camera_vehicle_fit.js';
import {groundContactRange,pavementOdds} from '../../../../digital_twin/visualization/web/camera_ground_contact.js';
import {observeStreetStructures} from '../../../../digital_twin/visualization/web/camera_street_structures.js';
import {groupBuildingFaces} from '../../../../digital_twin/visualization/web/camera_building_faces.js';

test('stereo elevation keeps unknown gaps open, aligns only observable motion and resets on a new flight',async()=>{
  const three=new URL('../../../environment/visual_assets/node_modules/three/build/three.module.js',import.meta.url);
  const hook=registerHooks({resolve(id,ctx,next){return id==='three'?next(three.href,ctx):next(id,ctx);}});
  try{
    const T=await import(three.href),{StreetElevation}=await import('../../../../digital_twin/visualization/web/street_elevation.js');
    const grid=new StreetElevation(new T.Group());
    const cells=Array.from({length:16},(_,i)=>[i%4,i>>2,.1*(i%4),.12]);
    const wall=[0,0,4,6,4,3];
    const first={position:[0,0],time:1,witnessed:true,cells:[...cells,[8,2,4,.1]],walls:[wall]};
    assert.ok(grid.add(first));assert.equal(grid.area,9);
    assert.equal(grid.add(first),false);
    assert.deepEqual(grid.align({...first,time:2,walls:[[1,.1,4.25,7,4.25,3]]}).slice(0,2),[0,0]);
    const second={time:2,position:[1,0],cells:cells.map(([i,j,h,s])=>[i,j,h+.2,s]),walls:[[1,.1,4.25,7,4.25,3]]};
    const [x,y,z]=grid.align(second);
    assert.equal(x,0);assert.ok(y<-.1&&z<-.15&&z>-.26);
    grid.add(second);assert.ok(grid.cells.get('1,0').h<.17);
    assert.ok(grid.nearby(0,0,2).heights.length>0);
    grid.add({time:80,position:[90,90],cells:[],walls:[]});assert.equal(grid.area,0);
    grid.clear();
    grid.add({...first,witnessed:false,walls:[]});assert.equal(grid.cells.size,0);
    grid.add({...first,witnessed:false,time:2,position:[.1,0],walls:[]});assert.equal(grid.cells.size,0);
    grid.add({...first,witnessed:false,time:3,position:[1,0],walls:[]});assert.equal(grid.area,9);grid.dispose();
  }finally{hook.deregister();}
});
import {rangeLamps} from '../../../../digital_twin/visualization/web/camera_lamp_observations.js';
import {canLocateBus,canLocateVan,instanceCrops,locateInstances,reconcileRoadFragments,sameLensDetection,wheelToBody} from '../../../../digital_twin/visualization/web/camera_instance_geometry.js';
import {roadUserObservation,rangeRoadUser} from '../../../../digital_twin/visualization/web/camera_road_user_range.js';
import {addOutlinePhotos} from '../../../../digital_twin/visualization/web/camera_outline_photo.js';
import {outlineAppearance} from '../../../../digital_twin/visualization/web/camera_object_appearance.js';
import {fuseCameraObjects} from '../../../../digital_twin/visualization/web/camera_object_measurement.js';
import {streetLandmarkEvidence,wideLampEvidence,wideTreeEvidence,CameraStreetLandmarks} from '../../../../digital_twin/visualization/web/camera_street_landmarks.js';
import {StreetLandmarkSurvey,streetLampSites} from '../../../../digital_twin/visualization/web/campus_street_landmarks.js';

const down = {direction_frd: [0, 0, 1], image_up_frd: [1, 0, 0], offset_frd_m: [4, -10, 2]};
const level = {height_m: 12, pitch_deg: 0, roll_deg: 0};

test('a bus mask must contain a large side or have an independently fitted outline to locate the body',()=>{
  const patch=(length,height)=>({label:12,measurement:{kind:'visible',dimensions:{length,width:1,height}}});
  assert.equal(canLocateBus(patch(8.9,1.2)),false);
  assert.equal(canLocateBus(patch(3.8,1.7)),false);
  assert.equal(canLocateBus(patch(11.4,2.7)),true);
  assert.equal(canLocateBus({...patch(3,.5),bodyFit:{center:[0,1,0]}}),true);
  assert.equal(canLocateBus({...patch(3,.5),label:2}),true);
});

test('a van class patch in overlapping cameras needs a detected instance, ground contact or a fitted body',()=>{
  const patch={label:11,q:.99,cameras:new Set([0,2]),measurement:{kind:'visible'}};
  assert.equal(canLocateVan(patch),false);
  for(const evidence of [{instance:true},{groundContact:true},{bodyFit:{center:[0,1,0]}},{measurement:{kind:'vehicle'}}]){
    assert.equal(canLocateVan({...patch,...evidence}),true);
  }
  assert.equal(canLocateVan({...patch,label:2}),true);
});

test('two optical body centres establish reversing speed at a lens handoff, without borrowing the adjacent lane',()=>{
  const tr=new SpatialTracks(),pose={heading_deg:0,east_m:0,north_m:0,height_m:3};
  const obj=(x,z,lens,side)=>({label:2,cam:lens,p:[x+side,-2,z],range:12,reliable:true,instance:true,q:.9,
    measurement:{kind:'vehicle',center:[x+side,-2,z],dimensions:{length:5,width:2,height:1.5},yaw:-Math.PI/2,axisKnown:true,signed:true},
    bodyFit:{center:[x,-2,z],yaw:-Math.PI/2}});
  const [first,other]=tr.update([obj(0,0,0,-1),obj(4,3,1,1)],{...pose,time_s:0});
  const now=tr.update([obj(0,3,2,-1),obj(4,0,3,1)],{...pose,time_s:.8});
  const moving=now.find(v=>v.id===first.id);
  assert.equal(now.length,2);assert.deepEqual(moving.bodyWorld,[4,1,0]);
  assert.ok(Math.abs(moving.speed-5)<1e-8);assert.equal(moving.courseDeg,90);
  assert.equal(moving.bodyHeadingDeg,270);assert.equal(now.find(v=>v.id===other.id).courseDeg,270);
  const tick=(t,x)=>tr.update([obj(x,0,1,0)],{...pose,time_s:t}).find(v=>v.id===first.id);
  tick(1.2,6);tick(1.6,8);tick(2,8);
  const stopped=tick(2.4,8);assert.equal(stopped.motion,'stationary');assert.equal(stopped.speed,0);
});

test('a current bus outline can refine a single established ID, and a box shared by two buses confirms neither',()=>{
  const tr=new SpatialTracks(),pose={heading_deg:0,east_m:0,north_m:0,height_m:4},crop={cam:0};
  const obj=x=>({label:12,cam:0,instance:true,reliable:true,range:14,q:.9,p:[x,-2.5,-12],
    bodyFit:{center:[x,-2.5,-12],yaw:0},detectorCrops:[crop]});
  const fit=p=>({...obj(p[0]),positionKind:'tracked_outline'});
  assert.deepEqual(tr.update([],{...pose,time_s:0},null,fit),[]);
  const [bus]=tr.update([obj(0)],{...pose,time_s:.2});
  const [again]=tr.update([],{...pose,time_s:.6},null,fit);
  assert.equal(again.id,bus.id);assert.equal(again.age,0);assert.equal(again.positionKind,'tracked_outline');
  tr.update([obj(0),obj(4)],{...pose,time_s:1});
  const both=tr.update([],{...pose,time_s:1.4},null,fit);
  assert.equal(both.length,2);assert.ok(both.every(t=>t.age>0));
});

test('two consistent displacements through a corner update the vehicle forecast without rotating a reversing nose',()=>{
  const tracker=new SpatialTracks(),pose={heading_deg:0,height_m:4,east_m:0,north_m:0};
  const tick=(t,x,z,yaw)=>{
    const p=[x,-3,z];
    return tracker.update([{label:2,p,cam:0,instance:true,range:16,q:.95,reliable:true,
      measurement:{kind:'vehicle',center:p,dimensions:{length:4.9,width:2,height:1.5},signed:true,axisKnown:true,yaw}}],
      {...pose,time_s:t}).find(v=>v.age===0);
  };
  const first=tick(0,0,-8,-Math.PI/2);
  for(let i=1;i<=5;i++)tick(i*.4,i*1.6,-8,-Math.PI/2);
  tick(2.4,8,-9.6,0);
  const turn=tick(2.8,8,-11.2,0);
  assert.equal(turn.id,first.id);assert.ok(Math.hypot(turn.velocity[0],turn.velocity[2]+4)<.01);
  assert.equal(turn.bodyHeadingDeg,180);assert.ok(Math.min(turn.courseDeg,360-turn.courseDeg)<.01);
});

test('perspective windows replace a grouped fisheye box and keep two distinct feet in one lens',()=>{
  const rows=[[0,221,200,190,275,380,240,205,240,375],[0,212,274,190,350,380,308,200,308,374],
    [0,200,201,191,276,381,241,206,241,376],[1,255,20,40,50,90,32,42,36,88]];
  const crops=instanceCrops({legacy:[[0,1,230,195,184,355,385],[0,2,180,90,90,120,140]],detail:{people:rows}},0,640);
  assert.deepEqual(crops.map(x=>x.label),[1,1,2]);assert.notDeepEqual(crops[0].foot,crops[1].foot);
  assert.deepEqual(crops[0].perspectiveRows,[0,2]);assert.deepEqual(crops[1].perspectiveRows,[1]);
});

test('upright head and foot rays recover a walking person independently of a merged semantic blob',()=>{
  const w=100,dir=i=>{
    const x=((i%w)-50)/100,y=-Math.floor(i/w)/100,n=Math.hypot(x,y,1);
    return [x/n,y/n,-1/n];
  };
  const lens={origin:[0,0,0],direction:dir,pixel:()=>null},pose={height_m:5},objects=[];
  const rows=[[0,225,275,199,358,323,320,212,320,320],[0,210,364,199,435,323,397,212,397,320]];
  const crops=instanceCrops({detail:{people:rows}},0,w);
  locateInstances(crops,lens,w,new Uint8Array(w*w*16),pose,objects);
  assert.equal(objects.length,2);
  for(const o of objects){
    assert.equal(o.positionKind,'perspective_foot');assert.equal(o.groundContact,true);
    assert.ok(Math.abs(o.measurement.dimensions.height-1.7)<.02);assert.ok(Math.abs(o.p[2]+10)<.02);
  }
  assert.ok(objects[1].p[0]-objects[0].p[0]>1.1);
  const tracker=new SpatialTracks(),nav={...pose,time_s:1,east_m:0,north_m:0,heading_deg:0};
  const first=tracker.update(objects,nav);
  assert.deepEqual(first.map(t=>t.perspectiveRows),[[0],[1]]);
  assert.notEqual(first[0].id,first[1].id);
  assert.ok(tracker.update([],{...nav,time_s:1.3}).every(t=>!t.perspectiveRows));
});

test('distant feet use continuous native rays and a near-horizon bearing stays unlocated',()=>{
  const w=384,pose={height_m:5.5,pitch_deg:3,roll_deg:-2};
  const rig={hfov_deg:196,mounts:[{direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]}]};
  const lens=new MetricProjection(rig,w).lensGeometry(0,pose);
  const at=(x,z,height)=>lens.pixel([x,height-pose.height_m,-z]).map(v=>(v+.5)*640/w);
  const sight=(x,z)=>{
    const head=at(x,z,1.65),foot=at(x,z,0);
    return [0,1,215,Math.min(head[0],foot[0])-1,Math.min(head[1],foot[1]),Math.max(head[0],foot[0])+1,
      Math.max(head[1],foot[1]),...head,...foot,.02];
  };
  const locate=row=>{
    const objects=[],box=instanceCrops({detail:{distant:[row]}},0,w);
    const bearings=locateInstances(box,lens,w,new Uint8Array(w*w*16),pose,objects);
    return {objects,bearings};
  };
  for(const z of [41.8,42.05]){
    const obj=locate(sight(.26,z)).objects[0];
    assert.ok(Math.abs(obj.p[0]-.26)<1e-6&&Math.abs(obj.p[2]+z)<1e-6);
    assert.ok(obj.interval_m[1]-obj.interval_m[0]>1);
  }
  const weak=locate(sight(0,110));
  assert.equal(weak.objects.length,0);assert.equal(weak.bearings.length,1);
});

test('an oblique wheel contact retains the measured foot while placing the van body behind it',()=>{
  const obj=()=>({label:11,positionKind:'ground_silhouette',detectorCrop:{origin:[0,0,0]},
    measurement:{kind:'silhouette',center:[0,-4.2,-19],foot:[0,-5.5,-19],dimensions:{height:2.6,length:4.8}}});
  const van=obj();wheelToBody(van,5.5);
  assert.equal(van.p[2],-19-vehicleShapes.get(11).width/2);
  assert.deepEqual(van.measurement.foot,[0,-5.5,-19]);
  const partial=obj();partial.measurement.dimensions.height=.8;wheelToBody(partial,5.5);
  assert.deepEqual(partial.measurement.center,[0,-4.2,-19]);
  const fitted={...obj(),bodyFit:{center:[0,-4.2,-20]}};
  wheelToBody(fitted,5.5);assert.equal(fitted.measurement.center[2],-19);
});

test('map fixtures require image evidence and expire after occlusion',()=>{
  const size=128,projector={size,lensGeometry:cam=>({pixel:([x,y])=>cam===0?[64+5*x,62-7*y]:null})};
  const pose={height_m:4,east_m:0,north_m:0,heading_deg:0,navigation_source:'gnss_imu_compass'};
  const sites=[{id:'tree-0',number:1,label:4,height:7,world:[0,0,-13]},
    {id:'lamp-0',number:1,label:8,height:3.87,world:[7,.06,-15]}];
  const pixels=new Uint8ClampedArray(4*(2*size)**2).fill(135),blank=pixels.slice();
  for(let y=44;y<75;y++)for(let x=53;x<=75;x++){
    const i=4*(y*2*size+x);pixels.set([45,85+(y%4)*12,44],i);
  }
  for(let y=66;y<=89;y++)for(let x=98;x<=100;x++)pixels.fill(31,4*(y*2*size+x),4*(y*2*size+x)+3);
  const evidence=img=>streetLandmarkEvidence(sites,projector,pose,img,size,null);
  assert.deepEqual(evidence(blank),[]);
  const hits=evidence(pixels);
  assert.deepEqual(hits.map(h=>h.id),['tree-0','lamp-0']);
  const hidden=new Uint8ClampedArray(pixels.length);
  for(let i=0;i<hidden.length;i+=4)hidden.set([5,32,250,255],i);
  assert.deepEqual(streetLandmarkEvidence(sites,projector,pose,pixels,size,hidden),[]);
  const memory=new CameraStreetLandmarks(),update=(time_s,h)=>memory.merge([],sites,h,{...pose,time_s});
  assert.deepEqual(update(0,hits),[]);
  const distant=hits.map(h=>({...h,range:39}));
  const far=new CameraStreetLandmarks();
  for(const time_s of [0,.4])assert.deepEqual(far.merge([],sites,distant,{time_s}),[]);
  assert.deepEqual(far.merge([],sites,distant,{time_s:.4}),[]);
  assert.equal(far.merge([],sites,distant,{time_s:.8}).length,2);
  assert.ok(far.merge([],sites,distant,{time_s:.8}).every(t=>t.hits===3));
  assert.equal(update(.3,hits).length,2);
  assert.equal(update(1,[]).every(t=>t.remembered&&t.age>0),true);
  assert.deepEqual(update(3,[]),[]);
  assert.deepEqual(update(0,hits),[]);
});

test('street furniture follows continuous road chainage and is independent of actor state',()=>{
  const paths=[{kind:'road',width_m:6,points:[[0,0],[5,0],[45,0]]}];
  const lamps=streetLampSites(paths);
  assert.deepEqual(lamps.map(p=>[p.n,p.e]),[[9,3.8],[41,3.8]]);
  const survey=new StreetLandmarkSurvey({paths,trees:[[0,2,6]]});
  const pose={north_m:0,east_m:0,navigation_source:'gnss_imu_compass'};
  assert.deepEqual(survey.nearby(null,pose),[]);
  assert.deepEqual(survey.nearby([0,0],{...pose,navigation_source:null}),[]);
  assert.deepEqual(survey.nearby([0,0],pose).map(t=>t.id),['tree-0','lamp-0']);
});

test('a bird box keeps its angular constraint while wing motion increases slant-range uncertainty',()=>{
  const ray=[.6,-.4,Math.sqrt(.48)],p=ray.map(v=>v*19);
  const bird=trafficMeasurement(p,ray,19,.52,3,false);
  const drone=trafficMeasurement(p,ray,19,.52,13,false);
  const [x,z]=bird.radial;
  const variance=([xx,xz,zz],a,b)=>xx*a*a+2*xz*a*b+zz*b*b;
  assert.ok(variance(bird.r,x,z)>10*variance(drone.r,x,z));
  assert.ok(Math.abs(variance(bird.r,-z,x)-variance(drone.r,-z,x))<1e-10);
  assert.ok(bird.yVariance>drone.yVariance);
  const horizontal=trafficMeasurement([0,0,-19],[0,0,-1],19,.52,3,false);
  const horizontalDrone=trafficMeasurement([0,0,-19],[0,0,-1],19,.52,13,false);
  assert.equal(horizontal.yVariance,horizontalDrone.yVariance);
});

test('native bird patches keep neighbouring birds in one lens and attach the overlapping lens to the same track',()=>{
  const mount={...down,offset_frd_m:[0,0,0]},rig={hfov_deg:196,mounts:[mount,mount]};
  const objs=[{label:3,p:[0,-4.3,0],cam:0,q:.5,measurement:{center:[0,-4.3,0]},cameras:new Set([0])}];
  const peak=(cam,u,q)=>({cam,u,v:.5,q,range:4});
  addBirdObservations(objs,[peak(0,.5,.99),peak(0,.54,.96),peak(1,.5,.94)],rig,level);
  assert.equal(objs.length,2);
  assert.deepEqual([...objs[0].cameras],[0,1]);
  assert.deepEqual(objs[0].measurement.center,[0,-4,-0]);
  assert.deepEqual([...objs[1].cameras],[0]);
});

test('a partial side and the physical bus centre remain distinct across lenses and a drone turn',()=>{
  const front={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[.5,0,0]};
  const rear={...down,offset_frd_m:[-.3,0,.1]};
  const projector=new MetricProjection({hfov_deg:196,mounts:[front,rear]},128);
  const pose={...level,height_m:5,time_s:1,heading_deg:75,east_m:15,north_m:17};
  const lenses=[0,1].map(i=>projector.lensGeometry(i,pose));
  const shape=vehicleShapes.get(12),center=[.8,shape.height/2-5,-11],surface=[.8,-3.6,-8];
  const crops=lenses.map((lens,cam)=>{
    const pixels=[];
    for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,0,.5]){
      const pixel=lens.pixel([center[0]+x*shape.width,center[1]+y*shape.height,center[2]+z*shape.length]);
      if(pixel)pixels.push(pixel);
    }
    const xs=pixels.map(v=>v[0]),ys=pixels.map(v=>v[1]);
    return {cam,detector:'legacy',box:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)]};
  });
  const fit=fitOutlineBody(12,surface,crops,lenses,5,0);
  assert.ok(fit&&Math.hypot(fit.center[0]-center[0],fit.center[2]-center[2])<1);
  const nearer=[center[0],center[1],center[2]+1];
  const accurateRange=fitOutlineBody(12,nearer,crops,lenses,5,0,.6);
  const uncertainRange=fitOutlineBody(12,nearer,crops,lenses,5,0,5);
  assert.ok(Math.abs(accurateRange.center[2]-nearer[2])<Math.abs(uncertainRange.center[2]-nearer[2]));
  assert.equal(accurateRange.center[1],center[1]);
  assert.equal(fitOutlineBody(12,surface,[crops[0],{...crops[1],box:[1,2,11,15]}],lenses,5,0),null);
  const tracker=new SpatialTracks(),obj={label:12,cam:0,p:surface,reliable:true,q:.9,bodyFit:fit};
  const [first]=tracker.update([obj],pose);
  assert.ok(Math.abs(first.bodyCenter[2]-surface[2])>2);
  assert.equal(first.bodyHeadingDeg,null);
  const [coasting]=tracker.update([],{...pose,time_s:1.1,heading_deg:120});
  assert.equal(coasting.id,first.id);assert.deepEqual(coasting.bodyWorld,first.bodyWorld);
  assert.notDeepEqual(coasting.bodyCenter,first.bodyCenter);
});

test('overhead maps vertical structures to a single ground point across zoom and fits measured facade endpoints',async()=>{
  const three=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const resolver=registerHooks({resolve(id,ctx,next){
    if(id==='three')return next(new URL('build/three.module.js',three).href,ctx);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,ctx);
    return next(id,ctx);
  }});
  try{
    const {DroneMetricScene}=await import('../../../../digital_twin/visualization/web/drone_metric_scene.js');
    const scene=Object.create(DroneMetricScene.prototype);
    const canvas=Object.assign(new EventTarget(),{clientWidth:340,clientHeight:500,style:{}});
    canvas.getRootNode=()=>canvas;
    Object.assign(scene,{canvas,sourcePin:{},draw(){this.camera.updateMatrixWorld();}});
    scene.setMode('spatial_top');
    scene.frameObjects([{id:2,p:[-2,3,4],age:0,wallFaces:[{start:[-18,0,0],end:[24,0,1]}]}],2);
    const project=(x,y,z)=>scene.camera.position.clone().set(x,y,z).project(scene.camera);
    const horizontal=(x,y,z)=>{const p=project(x,y,z);return [p.x,p.y];};
    for(const x of [-18,24])assert.ok(Math.abs(project(x,0,1).x)<1);
    const bus={id:3,label:12,age:0,p:[8,1,-6],dimensions:{width:0,height:1,length:2},bodyYaw:Math.PI/2};
    scene.frameObjects([bus],3);
    for(const x of [1.8,14.2])assert.ok(Math.abs(project(x,1,-6).x)<1);
    for(const zoom of [.5,2,5]){
      scene.camera.zoom=zoom;scene.resizeProjection(480,270);
      const a=horizontal(4,-2,-6),b=horizontal(4,22,-6);
      assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-8);
    }
    assert.equal(scene.controls.enableRotate,false);
    scene.setMode('spatial');
    assert.ok(scene.camera.isPerspectiveCamera);
    assert.equal(scene.selectedObject,3);
    assert.notDeepEqual(horizontal(4,-2,-6),horizontal(4,22,-6));
    scene.setMode('spatial_photo');assert.equal(scene.selectedObject,null);
    scene.controls.dispose();
  }finally{resolver.deregister();}
});

test('matching vehicle outlines compare the same physical centre across lenses at the rim',()=>{
  const make=(cam,surface,measured,q)=>{
    const rays=Array.from({length:5},()=>[0,0,-1]);
    const crop={cam,label:11,origin:[0,0,0],rays,box:[10,10,30,30],
      optical:{d:measured,error:1.89,calibrated:true},opticalCenter:[0,0,-measured]};
    return {cam,label:11,reliable:true,q,range:surface,p:[0,0,-surface],detectorCrop:crop,
      instance:true,box:crop.box,measurement:{kind:'silhouette',center:[0,0,-surface]}};
  };
  const side=make(2,12.4,12.33,.8),bottom=make(1,17,15.68,.58);
  const project=()=>[20,20];
  assert.equal(fuseCameraObjects([side,bottom],project).length,1);
  assert.equal(fuseCameraObjects([side,make(1,23,22,.58)],project).length,2);
  assert.equal(fuseCameraObjects([side,make(2,17,15.68,.58)],project).length,2);
});

test('calibrated depth changes allow a short radial shift while preserving lateral separation',()=>{
  const obj=(x,z)=>({p:[x,0,z],range:Math.hypot(x,z),label:11,reliable:true,q:.85,
    interval_m:[Math.hypot(x,z)-1.89,Math.hypot(x,z)+1.89],positionKind:'street_centre',
    detectorCrop:{origin:[0,0,0],optical:{calibrated:true}}});
  const pose={time_s:0,east_m:0,north_m:0,height_m:2,heading_deg:90};
  const run=(x,z,first=obj(0,-12))=>{
    const tracks=new SpatialTracks(),id=tracks.update([first],pose)[0].id;
    const observed=tracks.update([obj(x,z)],{...pose,time_s:.2}).find(t=>t.age===0);
    return id===observed.id;
  };
  assert.ok(run(0,-15.3));assert.equal(run(3.3,-12),false);assert.equal(run(0,-18),false);
  const ground=obj(0,-12);
  ground.positionKind='ground_silhouette';ground.interval_m=undefined;
  ground.detectorCrop={origin:[0,0,0],optical:{calibrated:true,error:1.89},opticalCenter:[0,0,-13]};
  assert.ok(run(0,-15.3,ground));
  ground.detectorCrop.opticalCenter=[0,0,-20];
  assert.equal(run(0,-15.3,ground),false);
});

test('a road-coloured shadow, one partial vehicle and a second complete bus have different identities',()=>{
  const side=100,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]};
  const projector=new MetricProjection({hfov_deg:196,mounts:[mount,mount,mount,mount]},side);
  const pose={height_m:2,pitch_deg:0,roll_deg:0,east_m:0,north_m:0,heading_deg:0,time_s:0};
  const lenses=[0,1,2,3].map(i=>projector.lensGeometry(i,pose));
  const base={label:12,p:[0,-.5,-10],cam:0,range:10,reliable:true,cameras:new Set([0]),q:.9,surfaceIds:[],
    measurement:{kind:'silhouette',center:[0,-.5,-10],dimensions:{length:9,width:0,height:2.8}}};
  const main={...base,instance:true,detectorCrops:[{cam:0,box:[36,44,64,57]}]};
  const fragment=(box,center,height,length)=>({...base,cam:2,cameras:new Set([2]),box,p:center,detectorCrops:[],
    measurement:{kind:'visible',center,dimensions:{height,length,width:.25}}});
  const strip=fragment([46,47,52,52],[0,-.6,-16],.8,3),road=fragment([75,65,80,69],[3,-1.99,-6],.12,1);
  const partial=fragment([70,45,76,55],[7,-1.23,-10],1.1,4);
  const other=fragment([18,41,34,57],[-7,-.4,-10],2.8,8);
  const group=[main,strip,road,partial,other];reconcileRoadFragments(group,lenses,side,2);
  assert.equal(strip.positionKind,'outline_fragment');assert.ok(main.cameras.has(2));
  assert.equal(road.positionKind,'road_surface_fragment');assert.equal(partial.needsConfirmation,true);
  const tracker=new SpatialTracks();
  assert.equal(tracker.update(group,pose).length,2);
  assert.equal(tracker.update(group,pose).length,2);
  assert.equal(tracker.update(group,{...pose,time_s:.2}).length,3);
});

test('the native outline photo excludes the background and keeps the correct lens quadrant',()=>{
  const side=80,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]};
  const projector=new MetricProjection({hfov_deg:196,mounts:[mount,mount,mount,mount]},side);
  const lenses=[0,1,2,3].map(i=>projector.lensGeometry(i,{height_m:2,pitch_deg:0,roll_deg:0}));
  const packed=new Uint8Array(16*side*side);
  for(let y=36;y<=45;y++)for(let x=30;x<=46;x++){
    if(x===40)continue;
    packed.set([12,120,230,255],4*((side+y)*side*2+side+x));
  }
  const object={label:12,instance:true,reliable:true,groundContact:true,surfaceIds:[],
    detectorCrops:[{cam:3,box:[27,31,49,48],area:80}],measurement:{kind:'silhouette',center:[0,-.2,-9],
      dimensions:{height:4,length:10,width:0}}};
  const part=addOutlinePhotos(null,[object],lenses,side,packed);
  assert.equal(part.faceIds.length,part.indices.length/3);
  assert.ok(part.faceIds.every(id=>id===object.surfaceIds[0]));
  assert.ok(part.regions[0].triangles>30);assert.ok(object.surfaceIds.includes(part.regions[0].id));
  for(const v of part.uv)assert.ok(v>.5&&v<1);
  for(let i=0;i<part.indices.length;i+=3){
    const xx=[0,1,2].map(n=>Math.round(part.uv[2*part.indices[i+n]]*2*side-side-.5));
    assert.ok(!(Math.min(...xx)<40&&Math.max(...xx)>40));
  }
  assert.equal(addOutlinePhotos(null,[object],lenses,side,packed.fill(0)),null);
});

test('an RGB van centre and visible width survive a tilted camera without a fabricated body heading',()=>{
  const side=160,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[.08,0,0]};
  const projection=new MetricProjection({hfov_deg:196,mounts:[mount,mount,mount,mount]},side);
  const pose={height_m:3,pitch_deg:-5,roll_deg:7},lens=projection.lensGeometry(0,pose);
  const van=[0,11,222,290,280,390,370,325,320,820,182,375,95,244];
  const bicycle=[0,9,201,100,210,146,273,123,240,0,0,0,0,70];
  const legacy=[[0,9,200,101,209,146,274],[0,9,201,150,210,182,270]];
  const result=instanceCrops({legacy,street:{version:1,rows:[van,bicycle,[1,11,...van.slice(2)]]}},0,side);
  assert.equal(result.length,3);
  const bounds=[],packed=new Uint8Array(16*side*side);
  const bearings=locateInstances(result,lens,side,packed,pose,bounds);
  assert.equal(bearings.length,2);assert.equal(bounds.length,1);
  const obj=bounds[0],g=obj.measurement;
  assert.equal(obj.label,11);assert.equal(obj.positionKind,'street_centre');
  assert.ok(Math.abs(Math.hypot(...g.center.map((v,i)=>v-lens.origin[i]))-8.2)<1e-5);
  assert.deepEqual(g.dimensions,{length:3.75,width:0,height:1.82});
  assert.equal(g.axisKnown,false);assert.equal(g.signed,false);
  assert.equal(instanceCrops({legacy,street:{version:2,rows:[van]}},0,side).length,2);
});

test('pedestrian supplement keeps adjacent people and their separate source camera observations',()=>{
  const rows=[[1,1,205,10,15,50,80],[1,1,208,52,14,91,79],[2,1,210,8,11,41,76],[1,2,201,100,20,180,90]];
  const encoded={legacy:[],street:{version:1,rows:[],person_proposals:rows}};
  assert.deepEqual(instanceCrops(encoded,1,640).map(c=>[c.detector,c.box]),[
    ['person_proposal',[10,15,50,80]],['person_proposal',[52,14,91,79]]]);
  assert.equal(instanceCrops(encoded,2,640).length,1);
});

test('the same pedestrian has a diagonal footprint in the lower lens and an upright one in the side lens',()=>{
  const side=384,rig={hfov_deg:196,mounts:[
    {...down,offset_frd_m:[0,0,.05]},
    {direction_frd:[0,-1,0],image_up_frd:[0,0,-1],offset_frd_m:[0,-.08,0]}]};
  const projection=new MetricProjection(rig,side);
  const lenses=rig.mounts.map((_,i)=>projection.lensGeometry(i,level));
  function outline(cam,box,detector){
    const [l,t,r,b]=box,x=(l+r)/2,y=(t+b)/2,lens=lenses[cam];
    const rays=[[x,y],[x,t],[x,b],[l,y],[r,y]].map(([u,v])=>lens.direction(Math.floor(v)*side+Math.floor(u)));
    return {cam,box,label:1,rays,origin:lens.origin,detector};
  }
  const supplemented=outline(0,[136.2,283.2,150,306.6],'person_proposal');
  const matched=outline(1,[73.2,255,90.6,282.6],'legacy');
  const adjacent=outline(1,[88.2,255,105.6,282.6],'legacy');
  const project=(cam,p)=>lenses[cam].pixel(p);
  assert.ok(sameLensDetection(supplemented,matched,8,project));
  assert.ok(!sameLensDetection(supplemented,adjacent,8,project));
});

test('general bus and street van at row zero keep their own front direction after filtering by lens',()=>{
  const bus=[1,12,226,210,201,390,355],van=[1,11,220,110,155,185,286,150,220,400,180,240,53,220];
  const boxes={legacy:[bus],street:{version:1,rows:[van],facings:[[0,90,.8]],legacy_facings:[[0,270,.7]]}};
  const recovered=instanceCrops({...boxes,street:{...boxes.street,bus_proposals:[
    [1,12,230,420,300,600,450],[1,2,230,40,30,60,45]]}},1,384).filter(c=>c.detector==='bus_proposal');
  assert.equal(recovered.length,1);assert.equal(recovered[0].facing,undefined);
  const found=instanceCrops(boxes,1,384);
  assert.equal(found.length,2);
  assert.ok(Math.abs(found.find(c=>c.label===12).facing.yaw+Math.PI/2)<1e-8);
  assert.ok(Math.abs(found.find(c=>c.label===11).facing.yaw-Math.PI/2)<1e-8);
  const noStreet=instanceCrops({...boxes,street:{...boxes.street,rows:[]}},1,384);
  assert.equal(noStreet[0].detector,'legacy');assert.equal(noStreet[0].facing.weight,.7);
  assert.equal(instanceCrops({...boxes,street:{version:1,rows:[van],facings:[[0,90,.8]]}},1,384).find(c=>c.label===12).facing,undefined);
});

test('different street viewpoints recover a stationary van footprint, camera yaw alone supplies no baseline',()=>{
  const run=move=>{
    const tracker=new SpatialTracks(),rad=Math.PI/180,yaw=26*rad;
    let track;
    for(let i=0;i<=24;i++){
      const angle=(move?i*6:18)*rad,h=i*5*rad;
      const east=9*Math.sin(angle),south=9*Math.cos(angle);
      const p=[Math.cos(h)*east+Math.sin(h)*south,-2.55,-Math.sin(h)*east+Math.cos(h)*south];
      const width=5.7*Math.abs(Math.sin(angle-yaw))+2.15*Math.abs(Math.cos(angle-yaw));
      const object={cam:i<12?2:3,label:11,p,range:9,q:.91,reliable:true,instance:true,
        measurement:{kind:'optical_extent',center:p,dimensions:{length:width,width:0,height:2.3},axisKnown:false}};
      [track]=tracker.update([object],{time_s:i*.12,heading_deg:i*5,east_m:-east,north_m:south,height_m:3.7});
    }
    return track;
  };
  const turning=run(false),translated=run(true);
  assert.equal(turning.axisDeg,null);assert.equal(turning.dimensions.width,0);
  assert.equal(translated.shapeKind,'multiview_vehicle');assert.equal(translated.axisSource,'multiview');
  assert.ok(Math.abs(translated.dimensions.width-2.15)<.03&&Math.abs(translated.dimensions.length-5.7)<.03);
  assert.equal(translated.bodyHeadingDeg,null);assert.equal(translated.courseDeg,null);
  assert.ok(Math.abs(translated.axisDeg-154)<.2);
});

test('a coloured street object regains its ID after a long camera gap only with unique optical support',()=>{
  const side=40,pixels=new Uint8Array(16*side*side),rgb=new Uint8Array(pixels.length);
  const crop={cam:0,label:11,box:[4,5,29,30]};
  const signature=(red,blue)=>{
    for(let y=0;y<side;y++)for(let x=0;x<side;x++){
      const at=4*(y*2*side+x);
      pixels[at]=x<18?11:6;pixels[at+2]=240;
      rgb[at]=x<18?red:150;rgb[at+1]=x<18?30:210;rgb[at+2]=x<18?blue:45;
    }
    return outlineAppearance(crop,side,pixels,rgb);
  };
  const a=signature(185,26),b=signature(22,197);
  const tick=(tracker,time,signatures)=>tracker.update(signatures.map(([appearance,x])=>({
    label:11,p:[x,-1,-8],range:8,q:.94,reliable:true,instance:true,detectorCrop:{...crop,appearance},
    measurement:{kind:'visible',center:[x,-1,-8],dimensions:{height:1.8,width:1.4,length:3.7}}
  })),{time_s:time,heading_deg:0,north_m:0,east_m:0,height_m:2});
  const trial=observations=>{
    const tracker=new SpatialTracks();
    let id;
    for(const t of [0,.3,.6,.9,1.2])id=tick(tracker,t,[[a,0]])[0].id;
    assert.deepEqual(tick(tracker,5.1,[]),[]);
    return [id,tick(tracker,5.5,observations)];
  };
  const [id,found]=trial([[a,.12]]);assert.equal(found[0].id,id);
  const [previous,different]=trial([[b,.12]]);assert.notEqual(previous,different[0].id);
  const [old,ambiguous]=trial([[a,.12],[a,-.12]]);assert.ok(ambiguous.every(t=>t.id!==old));
});

test('a bus covers a predicted sightline only when all viewing lenses measure it in front',()=>{
  const side=40,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]};
  const rig={hfov_deg:196,mounts:Array(4).fill(mount)},projection=new MetricProjection(rig,side);
  const pose={height_m:2,pitch_deg:0,roll_deg:0},point=[0,-1,-10];
  const packed=new Uint8Array(16*side*side),bounds=new Uint8Array(packed.length);
  const code=d=>Math.round(Math.log1p(d)*255/Math.log(129));
  const offsets=rig.mounts.map((_,i)=>{
    const [x,y]=projection.lensGeometry(i,pose).pixel(point).map(Math.round);
    return 4*((Math.floor(i/2)*side+y)*2*side+i%2*side+x);
  });
  for(const offset of offsets){packed.set([12,code(4),250,255],offset);bounds.set([code(2),code(6),0,255],offset);}
  const check=()=>projection.observe(packed,packed,pose,bounds).busInFront(point);
  assert.ok(check());
  bounds[offsets[2]+1]=code(12);assert.equal(check(),false);
  bounds[offsets[2]+1]=code(6);packed[offsets[2]]=1;assert.equal(check(),false);
  packed[offsets[2]]=12;packed[offsets[2]+2]=70;assert.equal(check(),false);
});

test('a pedestrian can return from a measured bus occlusion only with a unique visible observation',()=>{
  function trial(cover,offsets,stillCovered=false){
    const tracker=new SpatialTracks(),pose={north_m:0,east_m:0,height_m:2,heading_deg:0};
    const sample=x=>({p:[x,-1,-8],label:1,q:.9,range:8,reliable:true,instance:true,detectorCrops:[{cam:0},{cam:1}]});
    const tick=(time,objects,blocked)=>tracker.update(objects,{...pose,time_s:time},()=>blocked);
    let previous;
    for(const t of [0,.25,.5,.75,1])previous=tick(t,[sample(t)],false)[0].id;
    for(let i=1;i<=17;i++){
      const tracks=tick(1+i*.2,[],cover);
      assert.ok(tracks.every(v=>v.age>0));
      if(i===3&&cover)assert.ok(tracks[0].busOnPredictedSightline);
    }
    const returned=tick(4.6,offsets.map(dx=>sample(4.6+dx)),stillCovered);
    return returned.some(v=>v.id===previous&&v.age===0&&v.reobservedAfterS>3);
  }
  assert.ok(trial(true,[0]));
  assert.equal(trial(false,[0]),false);
  assert.equal(trial(true,[-.15,.15]),false);
  assert.equal(trial(true,[0],true),false);
});

test('a small oblique road user gets metric visible extent only inside validated optical support',()=>{
  const side=150,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[.08,0,0]};
  const projector=new MetricProjection({hfov_deg:196,mounts:[mount,mount,mount,mount]},side);
  const pose={height_m:2.4,pitch_deg:-6,roll_deg:9},lens=projector.lensGeometry(0,pose);
  const packed=new Uint8Array(16*side*side);
  const boxes=instanceCrops([[0,1,235,354,301,375,343]],0,side);
  const observation=roadUserObservation(boxes[0],lens,side,packed,pose);
  assert.ok(observation.features.every(Number.isFinite));
  const fit={altitude_m:[1,5],range_m:[2,20],threshold:.82,range_error_p90_m:.8,
    quality:[[[0,.8,1,2],[-1,.45],[-1,.94]]],geometry:[[[-1,Math.log(12/observation.base),.85,1.62,.45]]]};
  const model={version:1,classes:{1:fit}};
  const personModel={version:1,classes:{1:{...fit,proposal_calibration:{...fit,proposal_run:'a',range_error_p90_m:1.6}}}};
  assert.equal(rangeRoadUser({...observation,proposalRun:'a'},personModel,2.4).range_error_p90_m,1.6);
  assert.equal(rangeRoadUser({...observation,proposalRun:'b'},personModel,2.4).range_error_p90_m,.8);
  const obs=[];
  assert.equal(locateInstances(boxes,lens,side,packed,pose,obs,null,model).length,0);
  assert.equal(obs.length,1);assert.equal(obs[0].positionKind,'road_user_optical');assert.equal(obs[0].groundContact,false);
  assert.equal(obs[0].measurement.dimensions.width,0);assert.equal(obs[0].measurement.dimensions.height,1.62);
  assert.ok(Math.abs(obs[0].measurement.center[1]-(.85-2.4))<1e-6);
  assert.ok(Math.abs(obs[0].interval_m[1]-12.8)<1e-6);
  assert.equal(rangeRoadUser(observation,model,12),null);
  assert.equal(rangeRoadUser({...observation,label:12},model,2.4),null);
  const busFit={...fit,lateral_center:true,geometry:[[[-1,Math.log(12/observation.base),1.8,3,5,1.25]]]};
  const busModel={version:1,classes:{12:busFit}},busObs={...observation,label:12};
  // Reflected vehicle pixels must produce opposite signed offsets in the horizontal camera frame.
  const full={...boxes[0],cam:0,label:12,box:[40,45,110,110],u:.5,v:77.5/side};
  const level={height_m:3,pitch_deg:0,roll_deg:0},flat=projector.lensGeometry(0,level);
  function halfBus(onRight){
    const map=new Uint8Array(packed.length);
    for(let y=45;y<110;y++)for(let x=40;x<110;x++)if((x>=75)===onRight){
      const i=4*(2*side*y+x);map.set([12,130,230,255],i);
    }
    return roadUserObservation(full,flat,side,map,level).features;
  }
  const a=halfBus(false),b=halfBus(true);
  assert.equal(a.length,37);assert.ok(a[29]*b[29]<0 && Math.abs(a[29]-b[29])>.2);
  assert.equal(rangeRoadUser(busObs,{version:1,classes:{12:{...busFit,feature_count:37}}},2.4),null);
  const extended={...busFit,contour_calibration:{...busFit,range_error_p90_m:1.4}};
  const rangeWith=fit=>rangeRoadUser(busObs,{version:1,classes:{12:fit}},2.4);
  assert.equal(rangeWith(extended).range_error_p90_m,.8);
  assert.equal(rangeWith({...extended,threshold:1}).range_error_p90_m,1.4);
  assert.equal(rangeWith({...extended,threshold:1,contour_calibration:{...busFit,altitude_m:[4,5]}}),null);
  for(const ray of [[0,0,-1],[1,0,0]]){
    const {center}=rangeRoadUser({...busObs,ray},busModel,2.4).measurement;
    assert.ok(Math.abs(center[0]-(observation.origin[0]+12*ray[0]+1.25*ray[2]))<1e-6);
    assert.ok(Math.abs(center[2]-(observation.origin[2]+12*ray[2]-1.25*ray[0]))<1e-6);
  }
  const weak=instanceCrops([[0,1,125,354,301,375,343]],0,side),empty=[];
  assert.equal(locateInstances(weak,lens,side,packed,pose,empty,null,model).length,1);
  assert.equal(empty.length,0);
});

test('a broad depth interval recovers the observed facade from its ground line and leaves the hidden depth open',()=>{
  const side=160,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[0,0,0]};
  const rig={hfov_deg:196,mounts:Array(4).fill(mount)},pose={height_m:3,pitch_deg:0,roll_deg:0};
  const lens=new MetricProjection(rig,side).lensGeometry(0,pose);
  const image=new Uint8Array(16*side*side),interval=new Uint8Array(image.length),ground=[];
  for(let i=0;i<side*side;i++){
    const ray=lens.direction(i);if(!ray)continue;
    const k=4*(Math.floor(i/side)*2*side+i%side),t=-7/ray[2];
    const wall=t>0&&Math.abs(ray[0]*t)<=4.5&&ray[1]*t>=-3&&ray[1]*t<3;
    if(!wall&&ray[1]>=0)continue;
    const d=wall?t:-3/ray[1];if(d>40)continue;
    image.set([wall?5:10,Math.round(255*Math.log1p(d)/Math.log(129)),244,255],k);
    interval.set([15,200,0,255],k);if(!wall)ground.push(k);
  }
  const mesh={positions:[],uv:[],indices:[]};
  const wall=observeStreetStructures(0,side,image,interval,lens,pose,mesh).find(o=>o.positionKind==='wall_ground');
  assert.ok(wall&&mesh.indices.length>10);assert.ok(Math.abs(wall.p[2]+7)<.75,JSON.stringify(wall.p));
  assert.equal(wall.measurement.dimensions.width,0);assert.ok(wall.measurement.dimensions.length>7);
  for(const i of ground)image[i]=0;
  assert.equal(observeStreetStructures(0,side,image,interval,lens,pose,null).length,0);
  for(let i=0;i<image.length;i+=4)if(image[i]===5){
    interval[i]=image[i+1]-2;interval[i+1]=image[i+1]+2;
  }
  const depthOnly=observeStreetStructures(0,side,image,interval,lens,pose,null);
  assert.equal(depthOnly.length,1);assert.equal(depthOnly[0].positionKind,'wall_depth');
  assert.ok(Math.abs(depthOnly[0].p[2]+7)<.25);
});

test('two observed faces can define a building corner while a disconnected building and separate car detections stay distinct',()=>{
  const wall=(cam,seed,x,z,endX,endZ)=>{
    const l=Math.hypot(endX-x,endZ-z),s=(endX-x)/l,c=(endZ-z)/l;
    return {cam,area:50,measurement:{dimensions:{length:l},yaw:Math.atan2(s,c)},
      wallFace:{cam,seed,x,z,endX,endZ,s,c,base:-4,top:2}};
  };
  const walls=groupBuildingFaces([wall(0,2,0,0,6,0),wall(1,3,6,0,6,3),wall(0,4,6,2.8,10,2.8)]);
  assert.equal(walls.length,2);const corner=walls.find(o=>o.positionKind==='building_corner');
  assert.deepEqual(corner.cameras,[0,1]);assert.equal(corner.measurement.dimensions.width,3);
  const incomplete=[wall(0,5,0,0,8,0),wall(1,8,10,2,10,10)];
  assert.equal(groupBuildingFaces(incomplete).length,2);
  assert.equal(groupBuildingFaces(incomplete,[(seed,p)=>seed===5&&p[0]>=8&&p[0]<=10]).length,1);
  assert.equal(groupBuildingFaces(incomplete,[(seed,p)=>p[0]<8.8||p[0]>9.2]).length,2);
  assert.equal(groupBuildingFaces([incomplete[0],wall(1,8,0,2,8,2)],[()=>true]).length,2);
  const neighbours=[wall(0,5,0,12,8,12),wall(1,8,0,13.2,8,13.2)].map(o=>{
    const {x,z,endX,endZ}=o.wallFace,center=[(x+endX)/2,-1,(z+endZ)/2];
    return {...o,label:5,p:center,range:Math.hypot(...center),q:.8,reliable:true,
      measurement:{...o.measurement,center,kind:'visible',axisKnown:true,dimensions:{length:8,width:0,height:6}}};
  });
  const distinct=groupBuildingFaces(neighbours);
  assert.equal(distinct.length,2);
  assert.equal(fuseCameraObjects(distinct,null).length,2);
  const tracker=new SpatialTracks(),pose={east_m:10,north_m:2,height_m:4,heading_deg:0,time_s:1};
  const [first]=tracker.update([{...corner,label:5,reliable:true,q:.9}],pose);
  assert.deepEqual(first.wallFaces.map(f=>f.height),[6,6]);
  const [turned]=tracker.update([],{...pose,time_s:1.5,east_m:12,heading_deg:90});
  for(let i=0;i<2;i++){
    for(const key of ['start','end']){
      const [x,y,z]=first.wallFaces[i][key],point=turned.wallFaces[i][key];
      assert.ok(Math.hypot(point[0]-z,point[1]-y,point[2]-(2-x))<1e-8);
    }
  }
  const obs={cam:0,label:2,p:[0,1,-5],range:5,q:.9,reliable:true,area:20,vehicleGroup:1};
  assert.equal(fuseCameraObjects([{...obs,detectorCrop:{cam:0,label:2}},{...obs,detectorCrop:{cam:0,label:2}}],null).length,2);
});

test('a lamp estimate uses optical range and predicted centre height in the world frame',()=>{
  const model={threshold:.85,purity:[[[.9]]],log_range:[[[Math.log(8)]]],center_agl:[[[2.7]]],visible_height:[[[3.6]]]};
  const optical={cam:1,count:28,features:[0],origin:[0,0,0],ray:[1,0,0],width:.12,box:[0,0,3,9]};
  const [lamp]=rangeLamps([optical],model,5);
  assert.ok(Math.abs(lamp.p[0]-8)<1e-6);assert.ok(Math.abs(lamp.p[1]+2.3)<1e-6);
  assert.equal(lamp.measurement.dimensions.width,0);assert.equal(lamp.measurement.dimensions.height,3.6);
  assert.deepEqual(rangeLamps([optical],{...model,threshold:.92},5),[]);
  const supplement={...model,log_range:[[[Math.log(4)]]]};
  assert.deepEqual(rangeLamps([optical],{...model,supplement},5),[lamp]);
  const rescued=rangeLamps([optical],{...model,threshold:.92,supplement},5);
  assert.equal(rescued.length,1);
  assert.ok(Math.abs(rescued[0].range-4)<1e-6);
  assert.deepEqual(rangeLamps([optical],{...model,threshold:.92,supplement,agreement_m:1},5),[]);
  assert.equal(rangeLamps([optical],{...model,threshold:.92,supplement:model,agreement_m:1},5).length,1);
});

test('a turning camera keeps a facade ID when the visible window moves along the same measured wall',()=>{
  const pose={time_s:0,height_m:4,east_m:0,north_m:0,heading_deg:0};
  const observe=(start,end,z)=>({label:5,cam:0,reliable:true,q:.9,
    p:[(start+end)/2,0,z],range:Math.hypot((start+end)/2,z),
    wallFaces:[{x:start,z,endX:end,endZ:z,base:-4,top:4}]});
  const tracks=new SpatialTracks();
  const initial=tracks.update([observe(0,20,-8)],pose)[0];
  const moved=tracks.update([observe(10,30,-8),observe(10,30,-11)],{...pose,time_s:.2});
  assert.equal(moved.filter(t=>t.age===0).length,2);
  assert.equal(moved.find(t=>t.wallFaces[0].start[2]===-8).id,initial.id);
  assert.notEqual(moved.find(t=>t.wallFaces[0].start[2]===-11).id,initial.id);
});

test('pavement rejection uses locally observed RGB and preserves differently coloured clothing',()=>{
  const w=40,cam=2,packed=new Uint8Array(16*w*w),rgb=new Uint8Array(packed.length),pixels=[];
  for(let y=6;y<34;y++)for(let x=6;x<34;x++){
    const fg=x>=13&&x<=25&&y>=12&&y<=25,k=4*((w+y)*2*w+x);
    packed.set([fg?1:6,100,247,255],k);
    if(fg)pixels.push(y*w+x);
    const paved=!fg||(x===17||x===18)&&y<21;
    rgb.set(paved?[40,65,51,255]:[178,145,108,255],k);
  }
  const odds=pavementOdds(pixels,w,cam,packed,rgb);
  assert.ok(odds);assert.equal(odds.filter(v=>v>=2.5).length,18);
  assert.equal(pavementOdds(pixels,w,cam,new Uint8Array(packed.length),rgb),null);
});

test('ground-contact geometry preserves one native silhouette, its uncertainty and exposure lifetime',()=>{
  const side=128,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[.09,.04,.03]};
  const rig={mounts:[mount,mount,mount,mount],hfov_deg:196};
  const m=new MetricProjection(rig,side),pose={...level,height_m:3,pitch_deg:6,roll_deg:3};
  const raw=new Uint8ClampedArray(16*side*side),bands=new Uint8ClampedArray(raw.length);
  const coefficients={center:Array(14).fill(0),scale:Array(14).fill(1),hidden:[Array(14).fill(0)],
    hidden_bias:[0],output:[[0],[0]],output_bias:[4,0],threshold:.9,fraction:1,interval_factor:.7};
  for(const cam of [0,1]){
    const lens=m.lensGeometry(cam,pose);
    for(let i=0;i<side**2;i++){
      const ray=lens.direction(i);if(!ray||ray[2]>=0)continue;
      const depth=(-6-lens.origin[2])/ray[2],p=lens.point(i,depth);
      if(Math.abs(p[0])>.37||p[1]<-3||p[1]>-1.25)continue;
      const offset=4*(Math.floor(i/side)*2*side+cam*side+i%side);
      raw.set([1,123,248,255],offset);bands.set([15,223,0,255],offset);
    }
  }
  const before=m.observe(raw,raw,pose,bands);
  assert.equal(before.objectPhoto.indices.length,0);assert.equal(before.contactPhoto,null);
  const view=m.observe(raw,raw,pose,bands,{classes:{1:coefficients}});
  assert.equal(view.staticRays.length,0);assert.equal(view.objectPhoto.indices.length,0);
  const [r]=view.contactPhoto.regions;
  assert.equal(view.contactPhoto.regions.length,1);assert.equal(r.sources,2);assert.equal(r.groundContact,true);
  assert.ok(r.triangles>15);assert.ok(Math.abs(r.center[2]+6)<.4);
  assert.ok(r.interval_m[0]<6.5&&r.interval_m[1]>6.5);
  assert.ok(view.contactPhoto.uv.every(x=>x<.5));
  assert.equal(view.objects.filter(o=>o.groundContact).length,1);
  assert.equal(groundContactRange({nominal:15},coefficients),null);
  const lost=m.observe(raw.fill(0),raw,pose,bands,{classes:{1:coefficients}});
  assert.equal(lost.contactPhoto,null);assert.equal(lost.staticRays.length,0);
});

test('a picked surface maps to the same top-origin native lens and model pixel, including at seams',()=>{
  for(const [u,v,cam,x,y,mx,my] of [
    [0,0,0,0,0,0,0],[.5,0,1,0,0,384,0],
    [0,.5,2,0,0,0,384],[.75,.75,3,1024,1024,576,576],
    [1,1,3,2047,2047,767,767],[2047.5/4096,.25,0,2047,1024,383,192],
  ]){
    const p=sourcePixels(u,v,4096,4096,384);
    assert.deepEqual([p.cam,p.x,p.y,p.mx,p.my],[cam,x,y,mx,my]);
    assert.ok(p.left>=0&&p.top>=0&&p.left+p.side<=p.w&&p.top+p.side<=p.h);
    assert.ok(p.x>=p.left&&p.x<p.left+p.side&&p.y>=p.top&&p.y<p.top+p.side);
  }
  assert.equal(sourcePixels(.75,.25,256,256,64).side,128);
});

test('a calibrated wing camera intersects the local ground at its mount offset', () => {
  const center = opticalRay(down, 196, .5, .5);
  assert.deepEqual(center, [0, 0, 1]);
  assert.deepEqual(groundIntersection(down, center, level), [-10, -12, -4]);
  assert.equal(groundIntersection(down, [0, 0, -1], level), null);
  assert.equal(opticalRay(down, 196, 0, 0), null);
  const pitched = levelPoint([2, 0, 0], {roll_deg: 18, pitch_deg: 30});
  assert.ok(Math.abs(pitched[1] - 1) < 1e-9);
  const rolled = levelPoint([0, 2, 0], {roll_deg: 30, pitch_deg: 0});
  assert.ok(Math.abs(rolled[1] + 1) < 1e-9);
});

test('overlapping observations merge once and preserve calibrated range', () => {
  const side = 31, atlas = 2 * side;
  const projection = new MetricProjection({mounts: [down, down, down, down], hfov_deg: 196}, side);
  const image = new Uint8ClampedArray(4 * atlas * atlas);
  const encoded = Math.round(255 * Math.log1p(8) / Math.log(129));
  for (const xOffset of [0, side]) {
    for (const y of [12, 14, 16]) for (const x of [12, 14, 16]) {
      image.set([2, encoded, 251, 255], 4 * (y * atlas + x + xOffset));
    }
  }
  const {objects, positions} = projection.observe(image, image, level);
  assert.equal(objects.length, 1);
  assert.deepEqual([...objects[0].cameras], [0, 1]);
  assert.equal(objects[0].reliable, true);
  assert.ok(Math.abs(objects[0].range - 8) < .1);
  assert.equal(positions.length, 18 * 3);
});

test('world tracking preserves identity through ego translation, heading and a brief occlusion', () => {
  const track = new SpatialTracks();
  const pose = {height_m: 5, north_m: 0, east_m: 0, heading_deg: 0, time_s: 1};
  const obj = {label: 3, p: [0, 2, -10], range: 10, q: .95, reliable: true};
  const first = track.update([obj], pose)[0];
  const nextPose = {...pose, north_m: 2, east_m: 1, height_m: 6, heading_deg: 90, time_s: 1.3};
  const hidden = track.update([], nextPose)[0];
  assert.equal(hidden.id, first.id);
  assert.ok(Math.hypot(...hidden.p.map((v, i) => v - [-8, 1, 1][i])) < 1e-8);
  const seen = track.update([{...obj, p: [-8, 1, 1]}], {...nextPose, time_s: 1.6});
  assert.deepEqual(seen.map(o => [o.id, o.age]), [[first.id, 0]]);
  assert.deepEqual(track.update([], {...nextPose, time_s: 2.8}), []);
});

test('an observed wall preserves a moving pedestrian ID through a corner, and rejects an ambiguous return',()=>{
  const pose=time_s=>({time_s,height_m:5.5,north_m:0,east_m:0,heading_deg:0});
  const walker=(t,offset=0)=>({label:1,p:[t+offset,-4.6,-12],range:12,q:.93,reliable:true,instance:true,cameras:new Set([0,2])});
  const facade={label:5,p:[0,-2.5,-6],q:.95,range:6,reliable:true,cameras:new Set([0,2]),
    wallFaces:[{x:-4,z:-6,endX:4,endZ:-6,base:-5.5,top:.5,source:'wall_ground'}]};
  const hide=()=>{
    const f=new SpatialTracks();let id;
    for(let i=0;i<=8;i++)id=f.update([walker(i*.16)],pose(i*.16))[0].id;
    f.update([facade],pose(1.45));
    for(const t of [1.65,1.85,2.15])f.update([],pose(t));
    const missing=f.update([],pose(2.45)).find(t=>t.id===id);
    assert.ok(missing.wallOnPredictedSightline);assert.ok(missing.age>1);
    return {f,id};
  };
  const a=hide();const seen=a.f.update([walker(2.7)],pose(2.7)).filter(t=>t.label===1&&!t.age);
  assert.deepEqual(seen.map(t=>t.id),[a.id]);
  const b=hide(),group=b.f.update([walker(2.7,-.2),walker(2.7,.2)],pose(2.7));
  assert.ok(group.filter(t=>t.label===1&&!t.age).every(t=>t.id!==b.id));
});

test('a current traffic surface keeps native colour coordinates, depth boundaries and one copy per visible lens overlap',()=>{
  const w=40, rig={mounts:[down,down,down,down],hfov_deg:196};
  const raw=new Uint8ClampedArray(16*w*w),interval=new Uint8ClampedArray(raw.length);
  const model=new MetricProjection(rig,w);
  function paint(cam,x,y,code,label=2){
    const i=4*((Math.floor(cam/2)*w+y)*2*w+(cam%2)*w+x);
    raw.set([label,code,250,255],i); interval.set([code-1,code+1,0,255],i);
  }
  for(const cam of [0,1])for(let y=14;y<=22;y++)for(let x=12;x<=24;x++){
    paint(cam,x,y,x<20?110:155);
  }
  const {objectPhoto:surface,objects,staticRays}=model.observe(raw,raw,level,interval);
  assert.equal(surface.indices.length/3,2*(7+4)*8);
  assert.equal(surface.byLabel[2],176);
  assert.equal(staticRays.length,0);
  assert.deepEqual(surface.regions.map(r=>r.cam),[0,0]);
  assert.equal(objects.length,2);
  for(const o of objects)assert.equal(o.surfaceIds.length,2);
  for(let i=0;i<surface.uv.length;i+=2){
    const x=surface.uv[i]*w*2-.5,y=surface.uv[i+1]*w*2-.5;
    assert.ok(Math.abs(x-Math.round(x))<1e-5&&Math.abs(y-Math.round(y))<1e-5);
    assert.ok(x>=11.99&&x<24.01&&y>=13.99&&y<22.01);
  }
  // An occluder seen by the second lens has a different range and cannot suppress the first.
  for(let y=14;y<=22;y++)for(let x=12;x<=19;x++)paint(1,x,y,135);
  const different=model.observe(raw,raw,level,interval).objectPhoto;
  assert.equal(different.byLabel[2],176+112);
  assert.equal(different.regions.filter(r=>r.cam===1).length,1);
  // A fresh exposure clears dynamic geometry, including when the urban label is lost.
  raw.fill(0);
  const empty=model.observe(raw,raw,level,interval);
  assert.equal(empty.objectPhoto.indices.length,0);
  assert.equal(empty.cameraObjects.length,0);
});

test('a three-corner image silhouette survives; sky and ambiguous ranges remain untextured',()=>{
  const w=36,rig={mounts:[down,down,down,down],hfov_deg:196};
  const model=new MetricProjection(rig,w),raw=new Uint8ClampedArray(16*w*w),interval=new Uint8ClampedArray(raw.length);
  const shape=[];
  for(let y=14;y<=18;y++)for(let x=14;x<=32-y;x++)shape.push([x,y]);
  for(const [x,y] of shape){
    const at=4*((w+y)*2*w+w+x);
    raw.set([1,140,247,255],at);interval.set([139,141,0,0],at);
  }
  const m=model.observe(raw,raw,level,interval);
  assert.equal(m.objectPhoto.byLabel[1],16);assert.equal(m.objectPhoto.regions[0].cam,3);
  assert.ok(m.objectPhoto.uv.every(x=>x>.5));
  for(const [x,y] of shape)interval.set([1,250,0,0],4*((w+y)*2*w+w+x));
  const uncertain=model.observe(raw,raw,level,interval);
  assert.equal(uncertain.objectPhoto.indices.length,0);
  assert.equal(uncertain.cameraObjects.length,1);
  const crop=uncertain.cameraObjects[0];
  assert.deepEqual([crop.cam,crop.label],[3,1]);
  assert.ok(shape.some(([x,y])=>Math.abs(crop.u*w-x-.5)<1e-8&&Math.abs(crop.v*w-y-.5)<1e-8));
});

test('metric vehicle completion requires a compatible outline, optical range and a single vehicle',()=>{
  const side=96,shape=vehicleShapes.get(11),angle=.64,cs=Math.cos(angle),sn=Math.sin(angle);
  const range=new Float32Array(side*side),light=new Float32Array(side*side),pixels=[];
  const point=i=>[(i%side-47.5)*.095,shape.height-10,(Math.floor(i/side)-47.5)*.095];
  for(let i=0;i<range.length;i++){
    const [x,y,z]=point(i),along=sn*x+cs*z,across=cs*x-sn*z;
    if(Math.abs(along)>shape.length/2||Math.abs(across)>shape.width/2)continue;
    pixels.push(i);range[i]=Math.hypot(x,y,z);light[i]=along<-.18*shape.length?.12:.85;
  }
  const frame={origin:[0,0,0],ranges:range,luminance:i=>light[i],direction:i=>{
    const p=point(i),d=Math.hypot(...p);return p.map(v=>v/d);
  }};
  const car={label:11,pixels},fit=fitCameraVehicle(frame,car,side,10);
  assert.ok(fit?.iou>.7);assert.ok(fit.windscreen&&Math.cos(fit.yaw-angle)<-.9);
  assert.ok(Math.hypot(fit.center[0],fit.center[2])<.6);
  assert.ok(sameVehicleSurface(frame,{...car,pixels:pixels.slice(120,300)},fit));
  assert.equal(fitCameraVehicle(frame,{...car,pixels:pixels.slice(0,30)},side,10),null);
  assert.equal(fitCameraVehicle(frame,car,side,2.5),null);
  light.fill(.45);
  assert.equal(fitCameraVehicle(frame,car,side,10).windscreen,false);
  range.fill(27);
  assert.equal(sameVehicleSurface(frame,car,fit),false);
  assert.equal(fitCameraVehicle(frame,car,side,10),null);
});

test('camera silhouette and metric roof height distinguish compact and long cars of the same class',()=>{
  const fitSize=(length,width,height)=>{
    const side=112, ranges=new Float32Array(side*side), pixels=[];
    const target=i=>[(i%side-55.5)*.064,height-9,(Math.floor(i/side)-55.5)*.064];
    for(let i=0;i<ranges.length;i++){
      const [x,y,z]=target(i);
      if(Math.abs(x)<=width/2&&Math.abs(z)<=length/2){pixels.push(i);ranges[i]=Math.hypot(x,y,z);}
    }
    const frame={origin:[0,0,0],ranges,direction:i=>{
      const p=target(i),d=Math.hypot(...p);return p.map(v=>v/d);
    }};
    return fitCameraVehicle(frame,{label:2,pixels:Uint32Array.from(pixels)},side,9);
  };
  const compact=fitSize(3.55,1.62,1.27),long=fitSize(5.42,2.18,1.78);
  assert.ok(compact?.iou>.80&&long?.iou>.80);
  assert.ok(Math.abs(compact.dimensions.length-3.55)<.35&&Math.abs(long.dimensions.length-5.42)<.4);
  assert.ok(Math.abs(compact.dimensions.height-1.27)<.13&&Math.abs(long.dimensions.width-2.18)<.22);
});

test('ego rotation, reversing, lens handoff, a two-second occlusion and crossing pedestrians keep distinct world tracks',()=>{
  const tracker=new SpatialTracks();
  function tick(t,hidden=false){
    const h=t*21*Math.PI/180, c=Math.cos(h),s=Math.sin(h);
    const pose={east_m:t*.4,north_m:t*.6,height_m:7,heading_deg:t*21,time_s:t};
    const objects=[
      [5,8,-8,4,[148,143,135]], [8,4,-5,2.8,[90,88,82]], [2,2,-5,1,[45,48,50]],
      [11,-4+t,-9,1.2,[165,120,80]],[1,-1.8+t*.8,-4,.85,[160,40,45]],[1,1.8-t*.8,-3.55,.85,[42,90,165]]
    ].filter(a=>!(hidden&&a[0]===11));
    const obs=objects.map(([label,east,south,y,colour])=>{
      const x=east-pose.east_m,z=south+pose.north_m,p=[c*x+s*z,y-7,-s*x+c*z];
      return {label,p,reliable:true,q:.96,range:Math.hypot(...p),cam:t<1?1:3,
        measurement:{center:p,kind:label===11?'vehicle':'visible',colour,axisKnown:true,signed:label===11,
          yaw:-Math.PI/2+h,dimensions:{length:label===11?5.5:1.3,width:1,height:2}}};
    });
    return tracker.update(Math.round(t*2)%2?obs.reverse():obs,pose);
  }
  const first=tick(0), van=first.find(t=>t.label===11).id, people=first.filter(t=>t.label===1);
  for(const t of [.5,1,1.5,2,2.5,3,3.5])tick(t,t>=1.5&&t<3.5);
  const last=tick(4),car=last.find(t=>t.id===van);
  assert.equal(last.length,6);assert.equal(car.age,0);assert.deepEqual(car.cameras,[3]);
  assert.ok(Math.abs(car.bodyHeadingDeg-270)<.01&&Math.abs(car.courseDeg-90)<.1);
  assert.ok(Math.abs(car.speed-1)<.05);
  assert.equal(last.find(t=>t.label===8).motion,'static');
  assert.equal(last.find(t=>t.label===2).motion,'stationary');
  assert.ok(last.find(t=>t.id===people[0].id).world[0]>last.find(t=>t.id===people[1].id).world[0]);
  assert.deepEqual(tick(4).map(v=>v.hits),last.map(v=>v.hits));
  assert.deepEqual(tick(0).map(v=>v.id),first.map(v=>v.id));
});

test('RGB front direction follows its detector box through an ego turn and is independent of reverse travel',()=>{
  const tracker=new SpatialTracks();
  function tick(t,aircraft,optical,extra=null){
    const h=aircraft*Math.PI/180,s=Math.sin(h),c=Math.cos(h);
    const row=[0,11,220,250,201,391,373,320,308,500,160,250,70,225];
    const encoded={legacy:[],street:{version:1,rows:[row],facings:optical?[[0,(270-aircraft+360)%360,.88]]:[]}};
    const crops=instanceCrops(encoded,0,384);
    if(extra)crops.push({...crops[0],cam:2,facing:{yaw:crops[0].facing.yaw+Math.PI,weight:.87}});
    return tracker.update([{label:11,p:[c*t+s*(-7),0,-s*t+c*(-7)],range:8,reliable:true,detectorCrops:crops}],
      {time_s:t,heading_deg:aircraft,east_m:0,north_m:0,height_m:4})[0];
  }
  tick(0,0,true);tick(.4,25,true);
  const van=tick(.8,75,true);
  assert.equal(van.bodySource,'rgb');assert.ok(Math.abs(van.bodyHeadingDeg-270)<1e-7);
  assert.ok(Math.abs(van.courseDeg-90)<1e-7);assert.equal(van.imageRegion.detector,'street');
  assert.equal(tick(1.2,90,true,true).bodyHeadingDeg,null);
  assert.equal(tick(1.6,110,true).bodyHeadingDeg,270);
  assert.equal(tick(3,115,false).bodyHeadingDeg,null);
});

test('changing visible height at a lens handoff preserves ground speed and vertical flight has no compass course',()=>{
  const tracker=new SpatialTracks();
  let tracks;
  for(const t of [0,.3,.6,.9,1.2]){
    const observations=[
      {label:1,p:[t,-4+t,-6],cam:t<.6?1:2},
      {label:3,p:[3,-2+t,-8],cam:1},
    ].map(o=>({...o,reliable:true,range:Math.hypot(...o.p)}));
    tracks=tracker.update(observations,{east_m:0,north_m:0,height_m:5,heading_deg:0,time_s:t});
  }
  const person=tracks.find(o=>o.label===1),bird=tracks.find(o=>o.label===3);
  assert.equal(person.id,1);assert.equal(person.motion,'moving');
  assert.ok(Math.abs(person.speed-1)<1e-8);assert.equal(person.courseDeg,90);
  assert.equal(bird.motion,'moving');assert.ok(Math.abs(bird.speed-1)<1e-8);
  assert.equal(bird.courseDeg,null);
});

test('a returned ID reports the observation gap only after an intervening camera frame missed it',()=>{
  const tracker=new SpatialTracks(),pose={east_m:0,north_m:0,height_m:2,heading_deg:0};
  const person={label:1,p:[0,-1,-4],range:4,q:.9,reliable:true};
  const tick=(t,seen)=>tracker.update(seen?[person]:[],{...pose,time_s:t})[0];
  const first=tick(1,true);
  assert.equal(tick(2,true).reobservedAfterS,null);
  tick(2.2,true);
  assert.ok(tick(2.4,false).age>0);
  const returned=tick(3.2,true);
  assert.equal(returned.id,first.id);assert.equal(returned.reobservedAfterS,1);
  assert.equal(tick(4.5,true).reobservedAfterS,null);
});

test('reacquiring a track after its motion samples expire clears the previous speed',()=>{
  const tracker=new SpatialTracks();
  const tick=t=>tracker.update([{label:1,p:[t,0,-8],q:.99,range:8,reliable:true,
    detectorCrop:{appearance:{bins:[1,0,0,0],colour:1,pixels:100}}}],{east_m:0,north_m:0,height_m:0,heading_deg:0,time_s:t})[0];
  for(const t of [0,.3,.6])tick(t);
  const moving=tick(.9);
  assert.equal(moving.motion,'moving');
  const seen=tick(4.7);
  assert.equal(seen.id,moving.id);assert.equal(seen.speed,null);assert.equal(seen.courseDeg,null);
});

const wideProfile=JSON.parse(readFileSync(new URL('../../../../digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json',import.meta.url))).models.camera.reality_cameras;
const wideLenses=[...wideProfile.vertical_mounts,...wideProfile.lateral_mounts,...wideProfile.axial_mounts];
const dot3=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
const cross3=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];

test('the six calibrated rectilinear lenses cover the sphere and overlap across their seams',()=>{
  const slopes=wideLenses.map(lens=>{
    assert.equal(lens.projection,'rectilinear');
    const {direction_frd:axis,image_up_frd:up}=lens,right=cross3(axis,up),tan=Math.tan(lens.hfov_deg*Math.PI/360);
    return dir=>{const w=dot3(axis,dir)*tan;return w>0&&Math.abs(dot3(right,dir))<=w&&Math.abs(dot3(up,dir))<=w;};
  });
  let overlap=0;
  for(let i=0;i<40000;i++){
    const z=1-(i+.5)/20000,r=Math.sqrt(1-z*z),angle=i*Math.PI*(3-Math.sqrt(5));
    const dir=[r*Math.cos(angle),r*Math.sin(angle),z],count=slopes.filter(inside=>inside(dir)).length;
    assert.ok(count>0,'missing direction '+dir);
    if(count>1)overlap++;
  }
  assert.ok(overlap>4000);
});

test('a white delivery van crosses a camera seam and keeps its world position, ID and nose during a drone turn',()=>{
  const rad=Math.PI/180,tracker=new SpatialTracks(),center=[8,vehicleShapes.get(11).height/2,-8],nose=24;
  let id;
  for(const [i,heading] of [0,5,16,28,40,46].entries()){
    const pose={rig:wideProfile,height_m:6,north_m:0,east_m:0,heading_deg:heading,pitch_deg:0,roll_deg:0,time_s:1+.1*i};
    const h=heading*rad,right=center[0]*Math.cos(h)+center[2]*Math.sin(h),forward=center[0]*Math.sin(h)-center[2]*Math.cos(h);
    const rows=[];
    for(const [cam,lens] of wideLenses.entries()){
      const p=[forward,right,pose.height_m-center[1]].map((x,j)=>x-lens.offset_frd_m[j]);
      const along=dot3(p,lens.direction_frd);
      if(along<=0)continue;
      const scale=2*along*Math.tan(lens.hfov_deg*rad/2);
      const u=.5+dot3(p,cross3(lens.direction_frd,lens.image_up_frd))/scale,v=.5-dot3(p,lens.image_up_frd)/scale;
      if(u<0||u>1||v<0||v>1)continue;
      const bearing=(nose-heading-[0,0,-90,90,0,180][cam]+(i===3?180:0))*rad;
      rows.push([cam,11,.93,Math.max(0,u-.08),Math.max(0,v-.06),Math.min(1,u+.08),Math.min(1,v+.06),u,v,Math.hypot(...p),Math.sin(bearing),Math.cos(bearing)]);
    }
    if(!i)assert.ok(rows.length>=2);
    const objects=wideTrafficObjects(rows,pose);
    assert.equal(objects.length,1);
    const [track]=tracker.update(objects,pose);
    if(id==null)id=track.id;
    assert.equal(track.id,id);assert.equal(track.age,0);
    assert.ok(Math.hypot(...track.world.map((x,j)=>x-center[j]))<.02);
    assert.ok(Math.abs(track.bodyHeadingDeg-nose)<1);
  }
});


// These fixtures project metric truth through the production lens intrinsics,
// then introduce detector faults before entering the production association.
function trafficBox(camera,label,position,pose,nose,{q=.89,slantNoise=0,width=.044,height=.042}={}){
  const h=pose.heading_deg*Math.PI/180;
  const x=position[0]-pose.east_m,z=position[2]+pose.north_m;
  const lens=wideLenses[camera],point=[x*Math.sin(h)-z*Math.cos(h),x*Math.cos(h)+z*Math.sin(h),pose.height_m-position[1]];
  const ray=point.map((value,i)=>value-lens.offset_frd_m[i]);
  const scale=2*dot3(ray,lens.direction_frd)*Math.tan(lens.hfov_deg*Math.PI/360);
  if(scale<=0)return [];
  const u=.5+dot3(ray,cross3(lens.direction_frd,lens.image_up_frd))/scale;
  const v=.5-dot3(ray,lens.image_up_frd)/scale;
  if(u>=1||u<=0||v>=1||v<=0)return [];
  const direction=(nose-pose.heading_deg-[0,0,-90,90,0,180][camera])*Math.PI/180;
  return [[camera,label,q,Math.max(0,u-width),Math.max(0,v-height),Math.min(1,u+width),Math.min(1,v+height),
    u,v,Math.hypot(...ray)+slantNoise,Math.sin(direction),Math.cos(direction),Math.sin(2*direction),Math.cos(2*direction)]];
}

test('same-lens silhouette travel can contradict an apparent reversal in the depth estimate',()=>{
  const measure=(time,lens)=>{
    const depth=[0,.725,-18+1.2*time];
    const sight=trafficMeasurement(depth,[0,-.3,-.95],18,.85,2,false);
    return {...sight,lens,opticalPosition:depth,boxCentre:[0,.725,-18-2.2*time+(lens===4?0:3)]};
  };
  let state=startTrafficMotion(measure(0,4),0);
  for(let n=1;n<=30;n++){
    const time=n*.08,lens=n<22?4:5;
    state=correctTrafficMotion(state,forecastTrafficMotion(state,2,time),measure(time,lens),2,'strong',0,true,false);
    if(n===18||n===30)assert.ok(state.wheelFit.vz<-.8,JSON.stringify(state.wheelFit));
  }
});

function trafficPose(time,heading=0){
  return {rig:wideProfile,height_m:7,north_m:0,east_m:0,heading_deg:heading,pitch_deg:0,roll_deg:0,time_s:time};
}

test('an orbit changes the observed vehicle face while retaining the same body heading and ID',()=>{
  let serial=1,identity,car;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[90,0]]}],[0,0]);
  for(let i=0;i<=65;i++){
    const time=i*.10,angle=Math.min(Math.PI,Math.max(0,(i-15)*Math.PI/38));
    const heading=270+Math.atan2(Math.cos(angle),Math.sin(angle))*180/Math.PI;
    const pose={...trafficPose(time,heading),east_m:16*Math.sin(angle),north_m:22-16*Math.cos(angle)};
    const boxes=trafficBox(4,2,[0,.725,-22],pose,Math.abs(angle-Math.PI/2)<.25?180:0,{width:.065,height:.070});
    [car]=tracker.update(wideTrafficObjects(boxes,pose,{2:.40}),pose,road);
    if(i<8)continue;
    assert.ok(car,'the room must contain the photographed vehicle');
    identity??=car.id;
    assert.equal(car.id,identity);
    assert.ok(Number.isFinite(car.bodyHeadingDeg)&&Math.abs((car.bodyHeadingDeg+180)%360-180)<22,JSON.stringify(car));
    if(i===12)assert.equal(car.observedFace,'rear');
    if(i===35)assert.equal(car.observedFace,'side_right');
    if(i===63)assert.equal(car.observedFace,'front');
  }
});

test('a car retains its photographed front as it brakes and starts reversing',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[90,0]]}],[0,0]);
  let i=1,id,car;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>i++);
  for(let k=0;k<=90;k++){
    const time=k*.09;
    const travel=3.4*Math.min(time,2.45)-1.9*Math.max(0,time-4);
    const pose=trafficPose(time);
    const rows=trafficBox(4,2,[1.6,.725,-15-travel],pose,0,{width:.075,height:.077});
    [car]=tracker.update(wideTrafficObjects(rows,pose,{2:.40}),pose,road);
    if(k<11)continue;
    assert.ok(car,'the photographed car is still present');
    id??=car.id;
    assert.equal(car.id,id);
    if(k>=75){
      assert.equal(car.travelDirection,'reverse');
      assert.ok(Math.abs((car.courseDeg-180+540)%360-180)<22,JSON.stringify(car));
      assert.ok(Math.abs((car.bodyHeadingDeg+180)%360-180)<18,JSON.stringify(car));
      assert.ok(roadDisplacement(car.travelForecast,car.travelForecast.horizon)[2]>0);
    }
  }
});

test('a conflicting lens handoff cannot reverse a bus course or extend its forecast',()=>{
  let state;
  const step=(time,vz,fresh,fit)=>state=observeVehicleTravelDirection(state,{label:12,velocity:[0,0,vz],
    time,fresh,known:true,stationary:false,wheels:fit&&{time,vx:0,vz,weight:.9}});
  for(let i=0;i<=6;i++)step(i*.10,-3,true,true);
  assert.equal(state.trusted,true);
  assert.ok(roadDisplacement(vehicleTravelForecast(state,12),.36)[2]<-1);
  step(.70,2.5,true,false);
  step(.80,2.5,true,false);
  assert.ok(Math.cos(state.course)>.98);
  assert.equal(vehicleTravelForecast(state,12),null);
  step(.90,2.5,false,false);
  assert.ok(Math.cos(state.course)>.98);
  assert.equal(vehicleTravelForecast(state,12),null);
  step(1,-3,true,true);
  assert.ok(roadDisplacement(vehicleTravelForecast(state,12),.36)[2]<0);
  for(let i=11;i<=15;i++)step(i*.10,0,true,true);
  assert.equal(vehicleTravelForecast(state,12),null);
  for(let i=16;i<=22;i++)step(i*.10,1.6,true,true);
  assert.ok(roadDisplacement(vehicleTravelForecast(state,12),.36)[2]>.48);
  assert.ok(Math.cos(state.courseBeforeReverse)>.98);
});

test('the campus service aisle remains a drivable way beside a wider pedestrian path',()=>{
  const anchor=[48,-112];
  const map=trafficStreetSegments([{kind:'service',osm:'service',width_m:3.8,points:[[28,-112],[128,-112]]},
    {kind:'walk',osm:'walk',width_m:4.2,points:[[28,-105],[128,-105]]}],anchor);
  assert.equal(streetTangent(map,.5,-12)?.road,'service');
  assert.equal(streetTangent(map,7,-12),null);
});

test('clear calibrated rays place distant walkers and vehicles through a turning lens despite a biased RGB depth',()=>{
  const errors=[];
  for(const [label,height] of [[1,.85],[15,.57],[2,.725],[12,1.55]]){
    for(const heading of [8,35]){
      const pose={...trafficPose(2,heading),east_m:3,north_m:-2};
      const world=[5,height,-34],rows=trafficBox(4,label,world,pose,0,{slantNoise:4});
      const [o]=wideTrafficObjects(rows,pose),h=heading*Math.PI/180;
      const p=o.detectorCrop.contactCentre??o.p;
      const x=pose.east_m+Math.cos(h)*p[0]-Math.sin(h)*p[2];
      const z=-pose.north_m+Math.sin(h)*p[0]+Math.cos(h)*p[2];
      errors.push([label,Math.hypot(x-world[0],z-world[2])]);
    }
  }
  assert.ok(errors.every(([,error])=>error<.72),JSON.stringify(errors));
});

test('a 38 m rear-lens vehicle stays on its calibrated ray beyond 70 m slant range',()=>{
  const pose={...trafficPose(78.399,63.57108),height_m:38.09903,east_m:46.62635,north_m:159.87951,
    pitch_deg:-.96422,roll_deg:-.19703};
  const rows=[[5,2,.322,.3378,.7627,.3681,.7983,.35351,.78075,38.133,.075,.224,.078,.249]];
  const [object]=wideTrafficObjects(rows,pose,{2:.32});
  const h=pose.heading_deg*Math.PI/180,[x,,z]=object.p;
  const east=pose.east_m+x*Math.cos(h)-z*Math.sin(h);
  const south=-pose.north_m+x*Math.sin(h)+z*Math.cos(h);
  assert.ok(Math.hypot(east-3.75822,south+116.86783)<1.35,JSON.stringify({east,south}));
});

test('a 38 m lens handoff keeps the distinctly visible vehicle while a second box is cropped',()=>{
  const pose={...trafficPose(81.678,80.53392),height_m:38.09791,east_m:61.67705,north_m:164.86191,
    pitch_deg:-3.30757,roll_deg:2.30591};
  const rows=[
    [1,2,.489,.7349,.971,.7734,1,.75252,.99927,42.46,.019,-.022,.057,.216],
    [5,2,.326,.2751,.8006,.3049,.8316,.28919,.81592,45.079,.043,.692,.09,.166],
  ];
  const objects=wideTrafficObjects(rows,pose,{2:.32});
  assert.equal(objects.length,1);
  const [object]=objects,h=pose.heading_deg*Math.PI/180,[x,,z]=object.p;
  assert.deepEqual([...object.cameras].sort(),[1,5]);
  const east=pose.east_m+x*Math.cos(h)-z*Math.sin(h);
  const south=-pose.north_m+x*Math.sin(h)+z*Math.cos(h);
  assert.ok(Math.hypot(east-11.41699,south+130.62673)<1.15,JSON.stringify({east,south}));
});

test('a second lens with a fixed centre bias does not steer or accelerate a straight car at 38 m',()=>{
  let serial=1,identity;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  for(let i=0;i<=27;i++){
    const time=i*.085,pose={...trafficPose(time),height_m:38,north_m:4*time};
    const rows=trafficBox(1,2,[1.5,.725,-40-4*time],pose,0,{q:.93,width:.02,height:.022});
    if(i>=12&&i<=22){
      rows.push(...trafficBox(4,2,[3.5,.725,-42-4*time],pose,0,{q:.87,width:.02,height:.022}));
    }
    const [track]=tracker.update(wideTrafficObjects(rows,pose,{2:.32}),pose);
    if(i<11)continue;
    assert.ok(track);
    identity??=track.id;
    assert.equal(track.id,identity);
    assert.ok(Math.abs(track.velocity[0])<.30&&Math.abs(track.velocity[2]+4)<.38,JSON.stringify(track.velocity));
  }
});

test('standing adults and children retain their own ground point through noisy and briefly missing exposures',()=>{
  let serial=0,time=0;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  const cadence=[.041,.119,.067,.16,.05],shifts=[.18,-.27,.17,-.14,.06,-.18,.22];
  const first=new Map(),points=new Map();
  for(let frame=0;time<4.9;frame++){
    time+=cadence[frame%cadence.length];
    const pose={...trafficPose(time,4+2*time),east_m:-1+.28*time};
    const missing=time>3.5&&time<3.91;
    const rows=missing?[]:[[1,-.55,.85],[15,.69,.57]].flatMap(([label,x,y],j)=>{
      const lateral=shifts[(frame+j*3)%shifts.length];
      const depth=shifts[(frame*3+j)%shifts.length]*1.75;
      return trafficBox(4,label,[x+lateral,y,-14+depth],pose,0,{width:.007,height:.037});
    });
    const shown=tracker.update(wideTrafficObjects(rows,pose),pose);
    if(time<1.8)continue;
    assert.equal(shown.length,2);
    for(const row of shown){
      if(!first.has(row.label))first.set(row.label,row.id);
      assert.equal(row.id,first.get(row.label));
      const p=row.world;
      assert.equal(row.motion,'stationary','standing subject at '+time);
      assert.ok(Math.hypot(row.velocity[0],row.velocity[2])<.01);
      if(!points.has(row.id))points.set(row.id,p);
      const here=points.get(row.id);
      assert.ok(Math.hypot(p[0]-here[0],p[2]-here[2])<.025,'drifting through camera noise');
      assert.ok(Math.hypot(p[0]-(row.label===1?-.55:.69),p[2]+14)<.32);
    }
  }
});

test('an irregularly photographed walker can stop, start across the path and keep moving after a depth outlier',()=>{
  for(const [label,y] of [[1,.85],[15,.57]]){
    let time=0,serial=0,id,previous=null,stopped=null;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;time<7.4;i++){
      time+=[.06,.14,.047,.093][i%4];
      const x=-1+1.25*Math.min(time,2.1);
      const z=-13-1.1*Math.max(0,time-4.0);
      const pose={...trafficPose(time,3+1.5*time),east_m:.18*time};
      const bias=time>5.48&&time<5.64?1.0:0;
      const px=x+.08*Math.sin(i*2.4),pz=z+.19*Math.cos(i*1.7)+bias;
      const rows=trafficBox(4,label,[px,y,pz],pose,0,{width:.012,height:.041,q:bias?.49:.93});
      const [shown]=tracker.update(wideTrafficObjects(rows,pose),pose);
      if(time<.65)continue;
      assert.ok(shown);id??=shown.id;assert.equal(shown.id,id);
      if(time>2.48&&time<3.18)
        assert.ok(Math.hypot(shown.world[0]-x,shown.world[2]-z)<.20,'overshot the stopped feet at '+time);
      if(time>3.30&&time<3.99){
        assert.equal(shown.motion,'stationary');
        stopped??=shown.world;
        assert.ok(Math.hypot(shown.world[0]-stopped[0],shown.world[2]-stopped[2])<.025);
      }
      if(time>4.83){
        assert.equal(shown.motion,'moving','departure at '+time);
        assert.ok(Math.hypot(shown.world[0]-x,shown.world[2]-z)<.45,'corner lag at '+time);
      }
      if(time>5.4&&time<5.85&&previous){
        const dt=time-previous.time;
        const residual=Math.hypot(shown.world[0]-previous.x,shown.world[2]-previous.z+1.1*dt);
        assert.ok(residual<.90*dt,'single exposure changed walking by '+residual+' m over '+dt+' s');
      }
      previous={time,x:shown.world[0],z:shown.world[2]};
    }
  }
});

test('repeated close silhouettes resolve a stop and departure when individual detector scores stay modest',()=>{
  let serial=0,time=0,id,stand;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  for(let i=0;time<7;i++){
    time+=[.12,.08,.16,.09][i%4];
    const x=Math.min(1.5,time)*1.1+Math.max(0,time-4.2)*1.25;
    const pose={...trafficPose(time),east_m:.27*time,north_m:-.15*time};
    const rows=trafficBox(4,1,[x+.055*Math.sin(i*1.7),.85,-9+.08*Math.cos(i*1.1)],pose,0,{q:.46,width:.015,height:.06});
    const [row]=tracker.update(wideTrafficObjects(rows,pose,{1:.34}),pose);
    if(time<1.15)continue;
    assert.ok(row);id??=row.id;assert.equal(row.id,id);
    if(time>1.85&&time<2.5)assert.ok(Math.abs(row.world[0]-x)<.15,'overshot a compact sequence of feet at '+time);
    if(time>2.85&&time<4.2){
      assert.equal(row.motion,'stationary');
      assert.ok(Math.hypot(...row.velocity)<.01);
      stand??=row.world;
      assert.ok(Math.hypot(row.world[0]-stand[0],row.world[2]-stand[2])<.02);
    }
    if(time>4.9){
      assert.equal(row.motion,'moving');
      assert.ok(Math.abs(x-row.world[0])<.39);
    }
  }
});

test('separately photographed nearby walkers keep both identities through a crossing',()=>{
  let serial=0,first=[];
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  for(let i=0;i<=82;i++){
    const time=i*.08,pose=trafficPose(time,4);
    const a=[-2.7+.82*time,.85,-13],b=[2.7-.82*time,.85,-14.1];
    const boxes=[a,b].map(p=>trafficBox(4,1,p,pose,0,{width:.006,height:.025})).flat();
    const shown=tracker.update(wideTrafficObjects(i%2?boxes.reverse():boxes,pose),pose);
    if(i<12)continue;
    assert.equal(shown.length,2,'independent silhouettes at '+time);
    if(!first.length)first=[...shown].sort((l,r)=>l.world[0]-r.world[0]).map(o=>o.id);
    for(const [j,p] of [a,b].entries()){
      const row=shown.find(o=>o.id===first[j]);assert.ok(row);
      assert.ok(Math.hypot(row.world[0]-p[0],row.world[2]-p[2])<.30);
    }
  }
});

test('a continuously slow walking child and adult both advance without being planted at a stop',()=>{
  for(const [label,height] of [[1,.85],[15,.57]]){
    let serial=0;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;i<60;i++){
      const t=i*.12,pose=trafficPose(t),x=-1.2+.33*t;
      const box=trafficBox(4,label,[x+.025*Math.sin(1.9*i),height,-11],pose,0,{width:.009,height:.042});
      const [p]=tracker.update(wideTrafficObjects(box,pose),pose);
      if(t<1.5)continue;
      assert.equal(p.motion,'moving');
      assert.ok(Math.abs(p.world[0]-x)<.08);
    }
  }
});

test('rapid biased depth changes cannot make a tracked pedestrian exceed the walking model speed limit',()=>{
  let serial=0,observations=0;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  for(let i=0;i<48;i++){
    const t=.06*i,pose=trafficPose(t);
    const rows=trafficBox(4,1,[0,.85,-11-6*t],pose,0,{width:.012,height:.035});
    const [row]=tracker.update(wideTrafficObjects(rows,pose),pose);
    if(!row||t<.7)continue;
    observations++;
    assert.ok(Math.hypot(...row.velocity)<=5.00001,'apparent size change became a sprint');
  }
  assert.ok(observations>20);
});

test('a brief loss at a drone turn preserves the photographed side of a footpath and a traffic lane',()=>{
  const anchor=[48,-112],paths=[
    {osm:'street',kind:'road',width_m:6,points:[[28,-112],[128,-112]]},
    {osm:'path',kind:'walk',width_m:2.5,points:[[28,-105],[128,-105]]},
  ];
  const roads=trafficStreetSegments(paths,anchor),errors=[];
  for(const [label,east,speed,height] of [[1,7.65,1.4,.85],[2,.72,3,.725],[12,1.8,3,1.55]]){
    let serial=0,shown,id;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;i<=37;i++){
      const time=i*.1,pose={...trafficPose(time,20+time*5),east_m:-4+time*.7};
      const x=east+(time>2&&time<=2.7?(time-2)*.52:0);
      const p=[x,height,-14-speed*time];
      const rows=i<=27?trafficBox(4,label,p,pose,0):[];
      const list=tracker.update(wideTrafficObjects(rows,pose),pose,roads);
      if(list.length){shown=list[0];id??=shown.id;assert.equal(shown.id,id);}
    }
    const p=shown.bodyWorld??shown.world;
    assert.ok(shown.age>=.9&&shown.coasting);
    errors.push([label,Math.abs(p[0]-east)]);
  }
  assert.ok(errors.every(([,error])=>error<.42),JSON.stringify(errors));
});

test('calibrated travel across a road and through an unmapped parking aisle stays free',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:6,points:[[-30,0],[90,0]]},
    {kind:'walk',width_m:2,points:[[-30,4.8],[90,4.8]]}],[0,0]);
  for(const [label,height] of [[1,.85],[12,1.55]]){
    let serial=0,last;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;i<=58;i++){
      const time=i*.1,cross=label===1?Math.max(0,time-1.2):0;
      const east=label===1?4.8-1.4*cross:8.4;
      const north=17+(label===1?Math.min(1.2,time):time)*1.15;
      const p=[east,height,-north],pose={...trafficPose(time,10+2*time),north_m:time*.6};
      const rows=trafficBox(4,label,p,pose,cross>0?270:0);
      const tracks=tracker.update(wideTrafficObjects(rows,pose),pose,roads);
      if(tracks.length)last=tracks[0];
      if(i>31)assert.ok(Math.abs((last.bodyWorld??last.world)[0]-east)<.45,JSON.stringify({label,time,east}));
    }
    assert.ok(last.age===0);
  }
});

test('clear off-centre vehicle observations keep their measured offset on a marked two-way street',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:7.6,points:[[-20,0],[90,0]]}],[0,0]);
  for(const [label,height] of [[2,.725],[12,1.55]]){
    let serial=0,last;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;i<=40;i++){
      const t=i*.08,p=[.65,height,-13-2.8*t],pose={...trafficPose(t),east_m:-2+.7*t};
      const boxes=trafficBox(4,label,p,pose,0,{width:.033,height:.045});
      [last]=tracker.update(wideTrafficObjects(boxes,pose),pose,roads);
    }
    assert.equal(last.laneIntent,'keeping');
    assert.ok(Math.abs(last.bodyWorld[0]-.65)<.33,JSON.stringify({label,x:last.bodyWorld[0]}));
  }
});

test('distant off-road vehicle fragments stay tentative while repeated full silhouettes confirm the actual aisle',()=>{
  const map=trafficStreetSegments([{kind:'road',width_m:6,points:[[-10,0],[100,0]]}],[0,0]);
  for(const label of [2,12])for(const full of [false,true]){
    let serial=0,stable,coast;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial),shape=vehicleShapes.get(label);
    for(let i=0;i<=34;i++){
      const t=i*.1,pose={...trafficPose(t),east_m:t*.7},p=[10,shape.height/2,-29-2*t];
      const rows=i<29?trafficBox(4,label,p,pose,0,{q:full?.85:.43,width:.0035,height:.003}):[];
      if(full&&rows.length){
        const camera=wideTrafficLenses(pose)[4].camera,corners=[];
        for(const dx of [-.5,.5])for(const dy of [-.5,.5])for(const dz of [-.5,.5]){
          corners.push(projectWidePoint(camera,[p[0]+shape.width*dx-pose.east_m,p[1]+shape.height*dy-pose.height_m,p[2]+shape.length*dz]));
        }
        const us=corners.map(o=>o[0]),vs=corners.map(o=>o[1]);
        rows[0].splice(3,4,Math.min(...us),Math.min(...vs),Math.max(...us),Math.max(...vs));
      }
      const [shown]=tracker.update(wideTrafficObjects(rows,pose),pose,map);
      if(i===28)stable=shown;if(i===34)coast=shown;
    }
    assert.ok(stable&&Math.abs(stable.bodyWorld[0]-10)<.55);
    if(full){assert.ok(stable.displayAlpha>.90);assert.equal(coast?.id,stable.id);}
    else{
      assert.ok(stable.displayAlpha<=.6);assert.ok(!coast||coast.displayAlpha<.28);
      const closer={...trafficPose(3.5),east_m:5,north_m:25};
      const [approach]=tracker.update([],closer,map);
      assert.ok(!approach||approach.displayAlpha<=coast.displayAlpha,'approaching a prediction cannot supply fresh pixel support');
    }
  }
});

test('a nearby off-road vehicle seen only at the edge of one lens gains confidence when its whole centre is visible',()=>{
  const map=trafficStreetSegments([{kind:'road',width_m:6,points:[[-10,0],[100,0]]}],[0,0]);
  for(const label of [2,12]){
    let serial=0,fragment,complete;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
    for(let i=0;i<=21;i++){
      const t=i*.1,pose=trafficPose(t),p=[7,vehicleShapes.get(label).height/2,-10-t];
      const rows=trafficBox(4,label,p,pose,0);
      if(i<16)rows[0][5]=1;
      const [seen]=tracker.update(wideTrafficObjects(rows,pose),pose,map);
      if(i===15)fragment=seen;
      if(i===21)complete=seen;
    }
    assert.ok(fragment&&fragment.displayAlpha<.65);
    assert.equal(complete?.id,fragment.id);assert.ok(complete.displayAlpha>.90);
    assert.ok(Math.abs(complete.bodyWorld[0]-7)<.4);
  }
});

test('repeated wide camera outlines register a moving bus without shifting its assigned track',()=>{
  let nextId=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
  const shape=vehicleShapes.get(12);
  let id,rendered,world;
  for(let i=0;i<19;i++){
    const time=i*.08,pose=trafficPose(time),lens=wideTrafficLenses(pose)[4].camera;
    world=[1.5,shape.height/2,-21-2.5*time];
    const pixels=[];
    for(const x of [-shape.width/2,shape.width/2]){
      for(const y of [0,shape.height]){
        for(const z of [-shape.length/2,shape.length/2]){
          pixels.push(projectWidePoint(lens,[world[0]+x,y-pose.height_m,world[2]+z]));
        }
      }
    }
    const [row]=trafficBox(4,12,[world[0],world[1],world[2]-2.4],pose,0,{q:.73});
    const u=pixels.map(point=>point[0]),v=pixels.map(point=>point[1]);
    row.splice(3,4,Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v));
    [rendered]=tracker.update(wideTrafficObjects([row],pose,{12:.35}),pose);
    if(rendered){id??=rendered.id;assert.equal(rendered.id,id);}
  }
  assert.ok(rendered);
  const [track]=tracker.items;
  const opticalError=Math.abs(track.body.world[2]-world[2]);
  assert.ok(opticalError>1.5,JSON.stringify(track.body.world));
  assert.ok(Math.abs(rendered.bodyWorld[2]-world[2])<opticalError-.7,JSON.stringify(rendered.bodyWorld));
  assert.equal(rendered.id,track.id);
  const [coasting]=tracker.update([],trafficPose(1.66),[],()=>true);
  assert.equal(coasting.id,id);
  assert.ok(Math.abs(coasting.bodyWorld[2]-track.body.world[2])>.6);
});

test('a bus absorbs a new range over several exposures without accelerating its body',()=>{
  const velocity=[0,0,-4];
  let body={time:0,world:[0,1.55,0],velocity};
  for(let i=1;i<=5;i++){
    const time=i*.10,world=[0,1.55,-4*time-1];
    body=advanceVehicleBody(body,{time,world,velocity},12,0,true,false,Infinity);
    assert.deepEqual(body.velocity,velocity);
    if(i===1)assert.ok(body.world[2]>-1.16);
    if(i===5)assert.ok(Math.abs(body.world[2]-world[2])<.06);
  }
});

test('a newly fitted bus outline cannot rewind its rolling centre or jump across the lane',()=>{
  let serial=0,prior;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  for(let i=0;i<48;i++){
    const t=i*.08,pose=trafficPose(t);
    // A resolved view supplies a new lengthwise and sideways centre correction.
    // Exercise the handoff from this calibrated cue to the published position.
    const track=tracker.items.find(item=>item.confirmed);
    if(track){
      track.outlineBias={time:t,x:i<24?0:1.2,z:i<24?0:1.6};
      track.outlineSamples=[];
    }
    const boxes=trafficBox(4,12,[0,1.55,-17-3*t],pose,0,{q:.8,width:.035,height:.05});
    const [bus]=tracker.update(wideTrafficObjects(boxes,pose,{12:.32}),pose);
    if(!bus)continue;
    if(i===24){
      assert.equal(bus.id,prior.id);
      assert.ok(bus.bodyWorld[2]<prior.bodyWorld[2],JSON.stringify([prior.bodyWorld,bus.bodyWorld]));
      assert.ok(Math.abs(bus.bodyWorld[0]-prior.bodyWorld[0])<.12);
    }
    if(i===47){
      assert.ok(bus.bodyWorld[0]-track.body.world[0]>.85);
      assert.ok(bus.bodyWorld[2]-track.body.world[2]>1.20);
    }
    prior=bus;
  }
});

test('a newly visible bus already in motion acquires its observed speed',()=>{
  let serial=0,time=0;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  const streets=trafficStreetSegments([{kind:'road',width_m:7,points:[[-6,0],[80,0]]}],[0,0]);
  let body,first;
  for(let i=0;time<1.55;i++){
    time+=[.04,.12,.08][i%3];
    const pose=trafficPose(time),point=[1.75,1.55,-15-4.5*time];
    const boxes=trafficBox(4,12,point,pose,0,{q:.89,width:.075,height:.055});
    [body]=tracker.update(wideTrafficObjects(boxes,pose,{12:.32}),pose,streets);
    if(body){first??=body.id;assert.equal(body.id,first);}
  }
  assert.ok(body.speed>3.9&&body.speed<5.1,'acquired speed '+body.speed);
  assert.ok(Math.abs(body.bodyWorld[2]-(-15-4.5*time))<.65);
});

test('successive complete car outlines correct depth at the moving body without changing its identity',()=>{
  let serial=0,id,last;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  const road=trafficStreetSegments([{kind:'road',width_m:6,points:[[-5,0],[80,0]]}],[0,0]);
  const shape=vehicleShapes.get(2);
  for(let i=0;i<=28;i++){
    const t=i*.08,pose={...trafficPose(t),east_m:.35*t},z=-19-3*t;
    const camera=wideTrafficLenses(pose)[4].camera;
    const [row]=trafficBox(4,2,[1.45,shape.height/2,z-1.6],pose,0);
    const corners=[];
    for(const [level,length,width] of [[.04,.32,.39],[.18,.49,.48],[.58,.47,.46],[1,.25,.38]]){
      for(const end of [-1,1])for(const side of [-1,1])corners.push(projectWidePoint(camera,
        [1.45-pose.east_m+side*width*shape.width,level*shape.height-pose.height_m,z+end*length*shape.length]));
    }
    const u=corners.map(v=>v[0]),v=corners.map(v=>v[1]);
    row.splice(3,4,Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v));
    const [shown]=tracker.update(wideTrafficObjects([row],pose),pose,road);
    if(shown){id??=shown.id;assert.equal(shown.id,id);last={error:Math.abs(shown.bodyWorld[2]-z),speed:shown.speed};}
  }
  assert.ok(last.error<1.18,JSON.stringify(last));
  assert.ok(last.speed>2&&last.speed<4);
});

test('a static vehicle ray fit corrects depth bias and requires a cross-view baseline',()=>{
  const centre=[-4,.72,-18],prior=[-4.3,.72,-19.4];
  const sample=(origin,point=centre)=>{
    const delta=point.map((v,i)=>v-origin[i]),distance=Math.hypot(...delta);
    return {ray:{origin,direction:delta.map(v=>v/distance),weight:.82}};
  };
  const observations=Array.from({length:10},(_,i)=>sample([.45*i,7,i*.14]));
  observations[2]=sample([.9,7,.28],[-.5,.72,-18]);
  const fit=triangulateStoppedVehicle(observations,prior);
  assert.ok(fit&&Math.hypot(fit[0]-centre[0],fit[2]-centre[2])<.2);
  const hovering=observations.map(()=>sample([0,7,0]));
  assert.equal(triangulateStoppedVehicle(hovering,prior),null);
});

test('a parked car stays put during camera motion and occlusion, then drives off with the same ID',()=>{
  let nextId=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
  const street=trafficStreetSegments([{kind:'road',width_m:7,points:[[-10,0],[65,0]]}],[0,0]);
  const shape=vehicleShapes.get(2);
  const ticks=(time,travel,visible=true)=>{
    const pose={...trafficPose(time,time<1.1?8:52),east_m:.25*time,north_m:.7*time};
    const x=-3.9+(time<2.4?.18*Math.sin(time*41):0);
    const boxes=visible?[1,2,3,4,5].flatMap(cam=>
      trafficBox(cam,2,[x,shape.height/2,-13-travel],pose,0,{slantNoise:.14*Math.sin(21*time+cam)})):[];
    return tracker.update(wideTrafficObjects(boxes,pose,{2:.42}),pose,street,visible?null:()=>true);
  };
  let id;
  for(let i=0;i<=15;i++){
    const [car]=ticks(i*.10,0);
    if(i>=11){
      assert.ok(car, i);
      id??=car.id;assert.equal(car.id,id);
      assert.equal(car.motion,'stationary');assert.equal(car.speed,0);
      assert.ok(Math.abs(car.bodyWorld[0]+3.9)<.19);
    }
  }
  const [occluded]=ticks(2.75,0,false);
  assert.ok(occluded.coasting&&occluded.occludedByBuilding);
  assert.equal(occluded.id,id);assert.equal(occluded.speed,0);
  assert.equal(ticks(2.85,0)[0].id,id);
  let moving;
  for(let i=0;i<24;i++)[moving]=ticks(2.95+i*.10,Math.min(.5*i*.1,1)*i*.22);
  assert.equal(moving.id,id);
  assert.ok(moving.speed>2&&moving.bodyWorld[2]<-15);
});

test('a parking proposal needs stationary evidence before it can display a car',()=>{
  let nextId=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
  const height=vehicleShapes.get(2).height/2;
  const exposure=(t,distance)=>{
    const pose={...trafficPose(t),east_m:.3*t,north_m:.4*t};
    const box=trafficBox(4,2,[2,height,-12-distance],pose,0,{q:.33});
    for(const row of box){row[10]=row[11]=0;row.push(true);}
    return tracker.update(wideTrafficObjects(box,pose,{2:.4}),pose);
  };
  for(let step=0;step<11;step++)assert.deepEqual(exposure(step*.11,2.2*step*.11),[]);
  let cars=[];
  for(let step=11;step<30;step++)cars=exposure(step*.11,3);
  assert.equal(cars.length,1);
  assert.equal(cars[0].motion,'stationary');
  assert.equal(cars[0].bodyHeadingDeg,null);
  assert.equal(cars[0].speed,0);
});

test('a confirmed car can accumulate parking evidence on both sides of a short camera miss',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const height=vehicleShapes.get(2).height/2;
  const observe=(t,parking,visible=true)=>{
    const pose={...trafficPose(t),east_m:1.25*t,north_m:.6*t};
    const box=visible?trafficBox(4,2,[2,height,-17],pose,0,{q:.76}):[];
    if(parking)for(const row of box)row.push(true);
    return tracker.update(wideTrafficObjects(box,pose,{2:.4}),pose)[0];
  };
  let car;
  for(const time of [0,.10,.20,.30,.40,.48,.57])car=observe(time,time>=.48);
  assert.ok(car);
  assert.ok(!tracker.items.find(t=>t.id===car.id).stationary);
  const coasting=observe(.85,false,false);
  assert.equal(coasting.id,car.id);
  const returned=observe(1.16,true);
  assert.equal(returned.id,car.id);
  assert.ok(tracker.items.find(t=>t.id===car.id).stationary);
  assert.equal(returned.motion,'stationary');
  assert.ok(Math.hypot(returned.bodyWorld[0]-2,returned.bodyWorld[2]+17)<.12);
});

test('isolated RGB glimpses confirm a parked car only when the body stays in one place',()=>{
  const height=vehicleShapes.get(2).height/2;
  const run=speed=>{
    let id=1;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
    let rows;
    for(const t of [0,.17,.32,.65,.76,.94,1.08]){
      const pose={...trafficPose(t),east_m:1.2*t,north_m:.7*t};
      const boxes=[.32,.65,.76].includes(t)?[]:trafficBox(4,2,[2,height,-15-speed*t],pose,0,{q:.34});
      for(const row of boxes){row[10]=row[11]=0;row.push(true);}
      rows=tracker.update(wideTrafficObjects(boxes,pose,{2:.4}),pose);
      if(t<1.08)assert.deepEqual(rows,[]);
    }
    return rows;
  };
  const [parked]=run(0);
  assert.ok(parked);
  assert.equal(parked.motion,'stationary');
  assert.ok(Math.hypot(parked.bodyWorld[0]-2,parked.bodyWorld[2]+15)<.15);
  assert.deepEqual(run(2.4),[]);
});

test('sparse range-free camera sightings require a fixed centre across an occlusion',()=>{
  const height=vehicleShapes.get(2).height/2;
  const run=(speed,droneSpeed)=>{
    let id=1;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
    let latest;
    for(const t of [0,.48,.96,1.50,2.16]){
      const pose={...trafficPose(t),east_m:droneSpeed*t,north_m:.4*droneSpeed*t};
      const boxes=[0,.48,2.16].includes(t)?trafficBox(4,2,[2,height,-18-speed*t],pose,0,{q:.64}):[];
      for(const box of boxes)box.splice(9,5,0,0,0,0,0,true);
      latest=tracker.update(wideTrafficObjects(boxes,pose,{2:.4}),pose);
      if(t<2.16)assert.deepEqual(latest,[]);
    }
    return latest;
  };
  const [parked]=run(0,1.8);
  assert.equal(parked?.motion,'stationary');
  assert.ok(Math.hypot(parked.bodyWorld[0]-2,parked.bodyWorld[2]+18)<.10);
  assert.deepEqual(run(.90,1.8),[]);
  assert.deepEqual(run(0,.1),[]);
});

test('the calibrated ground ray constrains a far parked car with a biased learned range',()=>{
  const pose=trafficPose(1);
  const centre=[2,vehicleShapes.get(2).height/2,-32];
  const boxes=trafficBox(4,2,centre,pose,0,{q:.34,slantNoise:9});
  for(const row of boxes){row[10]=row[11]=0;row.push(true);}
  const [car]=wideTrafficObjects(boxes,pose,{2:.4});
  const error=Math.hypot(car.p[0]-centre[0],car.p[2]-centre[2]);
  assert.ok(error<1.0,error);
});

test('repeated ground rays recover parking while the outline keeps a moving car from qualifying',()=>{
  const shape=vehicleShapes.get(2);
  const jitter=[-.91,.17,.87,.02,-.83,.92,.03,.89,-.86,-.09,-.81,.94,-.11,.85,-.89,-.06];
  const run=speed=>{
    let nextId=1,first=null,id;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
    for(const [i,offset] of jitter.entries()){
      const time=i*.14,pose={...trafficPose(time),east_m:1.7*time};
      const lens=wideTrafficLenses(pose)[4].camera;
      const truth=[3.5,shape.height/2,-22-speed*time];
      const pixels=[];
      for(const x of [-shape.width/2,shape.width/2]){
        for(const y of [0,shape.height]){
          for(const z of [-shape.length/2,shape.length/2]){
            pixels.push(projectWidePoint(lens,[truth[0]-pose.east_m+x,y-pose.height_m,truth[2]+z]));
          }
        }
      }
      const measured=[truth[0]+.10*offset,truth[1],truth[2]+1.18*offset];
      const [row]=trafficBox(4,2,measured,pose,0,{q:.46,slantNoise:.35*Math.sin(i)});
      const u=pixels.map(p=>p[0]),v=pixels.map(p=>p[1]);
      row.splice(3,4,Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v));
      row[10]=row[11]=0;
      row.push(true);
      const cars=tracker.update(wideTrafficObjects([row],pose,{2:.32}),pose);
      const stopped=cars.find(car=>car.motion==='stationary');
      if(!stopped)continue;
      assert.equal(speed,0,JSON.stringify(stopped.bodyWorld));
      first??=time;
      id??=stopped.id;
      assert.equal(stopped.id,id);
      assert.ok(Math.hypot(stopped.bodyWorld[0]-truth[0],stopped.bodyWorld[2]-truth[2])<.28);
    }
    if(!speed){
      const [hidden]=tracker.update([],trafficPose(2.41),[],()=>true);
      assert.ok(hidden.occludedByBuilding);
      assert.equal(hidden.id,id);
    }
    return first;
  };
  const established=run(0);
  assert.ok(established!=null&&established<1.3,established);
  assert.equal(run(1.8),null);
});

test('consistent camera rays recover a parked car through range drift without stopping a moving car',()=>{
  const height=vehicleShapes.get(2).height/2;
  const create=()=>{
    let id=1;
    return new WideTrafficTracks(assignTrackCosts,()=>id++);
  };
  const expose=(tracker,step,travel,depthBias,hidden=false)=>{
    const t=step*.082;
    const pose={...trafficPose(t,10*Math.sin(2*t)),east_m:-1.3+2.5*t,north_m:.7*t};
    const boxes=hidden?[]:trafficBox(4,2,[2,height,-19-travel],pose,0,{q:.75});
    for(const row of boxes)if(step%3===0)row.push(true);
    const objects=wideTrafficObjects(boxes,pose,{2:.40});
    for(const obj of objects)obj.p[2]+=depthBias;
    return tracker.update(objects,pose,[],hidden?()=>true:null);
  };
  const parked=create(),driving=create();
  let stationary;
  for(let i=0;i<=20;i++){
    const t=i*.082,bias=.60-.90*t;
    [stationary]=expose(parked,i,0,bias);
    assert.ok(expose(driving,i,2.1*t,bias).every(car=>car.motion!=='stationary'));
    if(i>=11){
      assert.equal(stationary.motion,'stationary');
      assert.ok(Math.hypot(stationary.bodyWorld[0]-2,stationary.bodyWorld[2]+19)<.11);
    }
  }
  assert.ok(parked.items.find(track=>track.id===stationary.id).stationary.triangulated);
  for(let i=21;i<=29;i++){
    const [same]=expose(parked,i,0,.76+.078*(i-21));
    assert.equal(same.id,stationary.id);
    assert.equal(same.speed,0);
  }
  for(let i=30;i<=36;i++){
    const [hidden]=expose(parked,i,0,0,true);
    assert.equal(hidden.id,stationary.id);
    assert.ok(hidden.occludedByBuilding&&hidden.coasting);
  }
  assert.equal(expose(parked,37,0,0)[0].id,stationary.id);
  let departed;
  for(let i=38;i<=57;i++)[departed]=expose(parked,i,(i-37)*.19,0);
  assert.equal(departed.id,stationary.id);
  assert.ok(departed.motion==='moving'&&departed.speed>1.25);
});

test('ground rays keep a parked ID when range drifts and the aircraft has too little parallax',()=>{
  const create=()=>{let id=1;return new WideTrafficTracks(assignTrackCosts,()=>id++);};
  const {width,height,length}=vehicleShapes.get(2);
  const expose=(tracker,time,travel,bias,hidden=false)=>{
    const pose={...trafficPose(time),east_m:.09*time,north_m:.24*time};
    const centre=[1.6,height/2,-19-travel];
    const lens=wideTrafficLenses(pose)[4].camera;
    const corners=[];
    for(const x of [-width/2,width/2])for(const y of [-height/2,height/2])for(const z of [-length/2,length/2]){
      corners.push(projectWidePoint(lens,[centre[0]+x-pose.east_m,centre[1]+y-pose.height_m,centre[2]+z+pose.north_m]));
    }
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    const boxes=hidden?[]:trafficBox(4,2,centre,pose,0,{q:.77});
    for(const row of boxes){
      row.splice(3,4,Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys));
      if(Math.round(time/.082)%3===0)row.push(true);
    }
    const objects=wideTrafficObjects(boxes,pose,{2:.4});
    for(const obj of objects)obj.p[2]+=bias;
    return tracker.update(objects,pose,[],hidden?()=>true:null);
  };
  const parked=create(),driving=create();
  let stopped;
  for(let i=0;i<=12;i++){
    const time=i*.082,bias=.43-2.05*time;
    [stopped]=expose(parked,time,0,bias);
    assert.ok(expose(driving,time,1.8*time,bias).every(car=>car.motion!=='stationary'));
  }
  assert.equal(stopped.motion,'stationary');
  assert.equal(stopped.speed,0);
  assert.ok(Math.hypot(stopped.bodyWorld[0]-1.6,stopped.bodyWorld[2]+19)<.15);
  const [hidden]=expose(parked,1.46,0,0,true);
  assert.equal(hidden.id,stopped.id);
  assert.ok(hidden.occludedByBuilding&&hidden.coasting);
  let departing;
  for(let i=0;i<=24;i++)[departing]=expose(parked,1.6+i*.082,i*.155,0);
  assert.equal(departing.id,stopped.id);
  assert.equal(departing.motion,'moving');
  assert.ok(departing.speed>1.15);
});

test('steeper photographs still locate a parked car when other views graze the road',()=>{
  const {width,height,length}=vehicleShapes.get(2);
  const observe=(tracker,speed)=>{
    let visible;
    for(let i=0;i<=11;i++){
      const time=i*.082;
      const pose={...trafficPose(time),height_m:i%4===2?1.8:7,east_m:.08*time,north_m:.24*time};
      const centre=[1.6,height/2,-19-speed*time];
      const lens=wideTrafficLenses(pose)[4].camera;
      const p=[centre[0]-pose.east_m,centre[1]-pose.height_m,centre[2]+pose.north_m];
      const corners=[];
      for(const x of [-width/2,width/2])for(const y of [-height/2,height/2])for(const z of [-length/2,length/2]){
        corners.push(projectWidePoint(lens,[p[0]+x,p[1]+y,p[2]+z]));
      }
      const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
      const boxes=trafficBox(4,2,centre,pose,0,{q:.77});
      for(const box of boxes){
        box.splice(3,4,Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys));
        box.push(true);
      }
      const objects=wideTrafficObjects(boxes,pose,{2:.4});
      assert.equal(objects.length,1);
      objects[0].p[2]+=.42-1.6*time;
      const rows=tracker.update(objects,pose);
      if(speed)assert.ok(rows.every(row=>row.motion!=='stationary'));
      [visible]=rows;
    }
    return visible;
  };
  let id=1;
  const stopped=observe(new WideTrafficTracks(assignTrackCosts,()=>id++),0);
  assert.equal(stopped?.motion,'stationary');
  assert.ok(Math.hypot(stopped.bodyWorld[0]-1.6,stopped.bodyWorld[2]+19)<.15);
  observe(new WideTrafficTracks(assignTrackCosts,()=>id++),1.45);
});

test('repeated lower edges locate a parked car despite biased depth and retain its ID across a gap',()=>{
  const shape=vehicleShapes.get(2);
  const biases=[3.6,4.9,4.1,5,3.8,4.7,4.35,4.05,4.5,3.95,4.2,5,4.2,4.8,3.6];
  for(const speed of [0,2.3]){
    let nextId=1,id,anchor;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
    for(const [i,bias] of biases.entries()){
      const time=i*.14,pose={...trafficPose(time),east_m:-1.8+2.4*time,north_m:time};
      const {camera}=wideTrafficLenses(pose)[4];
      const x=2,z=-24-speed*time,height=shape.height/2;
      const centre=[x-pose.east_m,height-pose.height_m,z+pose.north_m];
      const corners=[];
      for(const [rise,length,width] of [[-.46,.32,.39],[-.32,.49,.49],[.11,.48,.47],[.5,.25,.39]]){
        for(const u of [-width,width])for(const v of [-length,length]){
          corners.push(projectWidePoint(camera,[centre[0]+u*shape.width,centre[1]+rise*shape.height,centre[2]+v*shape.length]));
        }
      }
      const ux=corners.map(p=>p[0]),vy=corners.map(p=>p[1]);
      const {origin}=camera,distance=Math.hypot(centre[0]-origin[0],centre[2]-origin[2]);
      const mistaken=[origin[0]+(centre[0]-origin[0])*(1-bias/distance),centre[1],
        origin[2]+(centre[2]-origin[2])*(1-bias/distance)];
      const photo=projectWidePoint(camera,mistaken);
      const row=[4,2,.35,Math.min(...ux),Math.min(...vy),Math.max(...ux),Math.max(...vy),...photo,
        Math.hypot(...mistaken.map((value,j)=>value-origin[j])),0,0,0,1,true];
      const hidden=!speed&&i>=9&&i<=11;
      const cars=tracker.update(hidden?[]:wideTrafficObjects([row],pose,{2:.32}),pose,[],hidden?()=>true:null);
      if(speed){
        assert.ok(cars.every(car=>car.motion!=='stationary'));
        continue;
      }
      if(i<5)continue;
      const [car]=cars;
      id??=car.id;
      anchor??=car.bodyWorld;
      assert.equal(car.id,id);
      assert.equal(car.motion,'stationary');
      assert.ok(Math.hypot(car.bodyWorld[0]-x,car.bodyWorld[2]-z)<1.6,JSON.stringify(car.bodyWorld));
      assert.ok(Math.hypot(car.bodyWorld[0]-anchor[0],car.bodyWorld[2]-anchor[2])<.24);
      if(hidden)assert.ok(car.occludedByBuilding);
    }
  }
});

test('range-free pictures keep a parked ID eligible for a later weak detection',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const step=(time,kind)=>{
    const pose={...trafficPose(time),east_m:.51*time,north_m:.38*time};
    const boxes=trafficBox(4,2,[1.6,.725,-18],pose,0,{q:kind==='weak'?.38:.82,width:.030,height:.040});
    for(const box of boxes){
      if(kind==='bearing')box.splice(9,5,0,0,1,0,1,true);
      if(kind==='strong')box.push(true);
    }
    return tracker.update(wideTrafficObjects(boxes,pose,{2:.5}),pose);
  };
  for(let i=0;i<18;i++)step(i*.10,'strong');
  const anchor=tracker.items.find(item=>item.stationary);
  assert.ok(anchor);
  const lastRange=anchor.filter.time;
  for(const time of [2.1,2.6,3.1,3.7]){
    const [car]=step(time,'bearing');
    assert.equal(car.id,anchor.id);
    assert.equal(anchor.filter.time,lastRange);
  }
  const row=step(3.8,'weak');
  assert.deepEqual(row.map(car=>car.id),[anchor.id]);
  assert.equal(anchor.seen,3.8);
  assert.equal(anchor.lastStrong,3.7);
  assert.ok(Math.hypot(row[0].world[0]-1.6,row[0].world[2]+18)<.15);
});

test('a visible foreground bus can hold an established parking position during occlusion',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const car=[2,vehicleShapes.get(2).height/2,-17];
  const frame=(t,kind,range)=>{
    const pose=trafficPose(t);
    const point=kind===12?[2*range/17,1.55,-range]:car;
    const boxes=trafficBox(4,kind,point,pose,0,{width:.08,height:.11});
    return tracker.update(wideTrafficObjects(boxes,pose,{2:.42,12:.42}),pose);
  };
  let identified;
  for(let i=0;i<=14;i++)identified=frame(i*.10,2)[0];
  assert.equal(identified.motion,'stationary');
  let parked;
  for(let i=15;i<=22;i++)parked=frame(i*.10,12,13).find(row=>row.id===identified.id);
  assert.ok(parked?.occludedByTraffic);
  assert.equal(parked.speed,0);
  assert.equal(frame(2.3,2).find(row=>row.label===2).id,identified.id);
  for(let i=24;i<=29;i++)parked=frame(i*.10,12,22).find(row=>row.id===identified.id);
  assert.ok(parked&&!parked.occludedByTraffic);
});

test('a repeatedly photographed foreground bus holds a fixed parking ID through a full passage',()=>{
  function passage(covered,returns=false){
    let nextId=1;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
    const step=(t,car,bus)=>{
      const pose=trafficPose(t),rows=[];
      if(car)rows.push(...trafficBox(4,2,[2,vehicleShapes.get(2).height/2,-17],pose,0));
      if(bus)rows.push(...trafficBox(4,12,[1.54,1.55,-13],pose,0,{width:.08,height:.11}));
      return tracker.update(wideTrafficObjects(rows,pose,{2:.42,12:.42}),pose);
    };
    let parked;
    for(let i=0;i<=16;i++)parked=step(i*.10,true,false).find(r=>r.label===2);
    assert.equal(parked.motion,'stationary');
    const id=parked.id;
    for(let i=17;i<=78;i++){
      const held=step(i*.10,false,covered).find(r=>r.id===id);
      if(i<23)continue;
      if(covered){
        assert.ok(held?.coasting&&held.occludedByTraffic,`parked ID missing at ${i/10}s`);
        assert.deepEqual(held.bodyWorld,parked.bodyWorld);
        assert.equal(held.imageRegion,null);
      }else if(i>=70)assert.equal(held,undefined);
    }
    if(returns){
      const back=step(7.9,true,false).find(r=>r.label===2);
      assert.equal(back?.id,id);assert.equal(back.age,0);
    }else if(covered){
      let alpha=1;
      for(let i=79;i<=117;i++){
        const row=step(i*.10,false,i<=88).find(r=>r.id===id);
        assert.ok((row?.displayAlpha??0)<=alpha+.001);
        alpha=row?.displayAlpha??0;
      }
      assert.equal(alpha,0);
    }
  }
  passage(true,true);passage(true);passage(false);
});

test('a foreground bus preserves a moving pedestrian through missing photos and never brightens a stale ID',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const at=(t,person,busDepth)=>{
    const pose=trafficPose(t);
    const boxes=person?trafficBox(4,1,[.6*t,.85,-18],pose,0,{width:.021,height:.054}):[];
    if(busDepth)boxes.push(...trafficBox(4,12,[.9,1.55,-busDepth],pose,0,{width:.14,height:.14}));
    return tracker.update(wideTrafficObjects(boxes,pose,{1:.45,12:.4}),pose);
  };
  let person;
  for(let i=0;i<=12;i++)person=at(i*.10,true,13).find(row=>row.label===1);
  assert.ok(person);
  const held=at(1.39,false,13).find(row=>row.id===person.id);
  assert.ok(held?.coasting&&held.occludedByTraffic);assert.equal(held.imageRegion,null);
  let alpha=1;
  for(let i=15;i<=35;i++){
    const current=at(i*.10,false,i<20||i>25?13:30).find(row=>row.id===person.id);
    assert.ok((current?.displayAlpha??0)<=alpha+.001);alpha=current?.displayAlpha??0;
  }
  const returned=at(3.6,true,13).find(row=>row.label===1);
  assert.equal(returned?.id,person.id);
});

test('a repeated range bias at the same image position cannot make a parked car drive off',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  let original;
  for(let i=0;i<=22;i++){
    const pose=trafficPose(i*.10);
    const boxes=trafficBox(4,2,[0,vehicleShapes.get(2).height/2,-19],pose,0);
    const objects=wideTrafficObjects(boxes,pose,{2:.42});
    if(i>=14)for(const object of objects)object.p[2]-=1.55;
    const [car]=tracker.update(objects,pose);
    if(i===13){original=car;assert.equal(car.motion,'stationary');}
    if(i>=14){
      assert.equal(car.id,original.id);
      assert.equal(car.speed,0);
      assert.ok(Math.abs(car.bodyWorld[2]-original.bodyWorld[2])<.13);
    }
  }
});

test('a parking track rejects returning range drift and releases for real departure',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const ground=vehicleShapes.get(2).height/2;
  const expose=(time,travel=0,bias=0)=>{
    const pose=trafficPose(time);
    const boxes=trafficBox(4,2,[0,ground,-29-travel],pose,0,{q:.61});
    boxes[0].push(true);
    const objects=wideTrafficObjects(boxes,pose,{2:.42});
    objects[0].p[2]-=bias;
    return tracker.update(objects,pose).find(row=>row.label===2);
  };
  let original;
  for(let i=0;i<=12;i++)original=expose(i*.10);
  assert.equal(original.motion,'stationary');
  for(let i=13;i<=19;i++){
    const [coasting]=tracker.update([],trafficPose(i*.10),[],()=>true);
    assert.equal(coasting.id,original.id);
    assert.ok(coasting.occludedByBuilding);
  }
  for(const [i,bias] of [1.34,2.72,1.83,3.32,3.50].entries()){
    const same=expose(2+i*.11,0,bias);
    assert.equal(same.id,original.id);
    assert.equal(same.speed,0);
    assert.ok(Math.abs(same.bodyWorld[2]-original.bodyWorld[2])<.12);
  }
  let leaving;
  for(let i=1;i<=25;i++)leaving=expose(2.44+i*.085,.22*i);
  assert.equal(leaving.id,original.id);
  assert.equal(leaving.motion,'moving');
  assert.ok(leaving.speed>1.2);
});

test('a shallow parking image cannot release the stop on repeated depth changes alone',()=>{
  let serial=0;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>++serial);
  const height=vehicleShapes.get(2).height/2;
  const expose=(time,rangeBias=0,travel=0,cameraHeight=2.4)=>{
    const pose={...trafficPose(time),height_m:cameraHeight};
    const rows=trafficBox(4,2,[0,height,-28-travel],pose,0,{q:.78});
    rows[0].push(true);
    const objects=wideTrafficObjects(rows,pose,{2:.4});
    objects[0].p[2]-=rangeBias;
    return tracker.update(objects,pose)[0];
  };
  let stopped;
  for(let i=0;i<=17;i++)stopped=expose(i*.10);
  assert.equal(stopped.motion,'stationary');
  for(const [i,bias] of [1.8,2.5,3.0,3.6,4.0,4.0].entries()){
    const row=expose(2.2+i*.10,bias);
    assert.equal(row.id,stopped.id);
    assert.equal(row.motion,'stationary','unsupported release at '+bias+' m depth error');
    assert.ok(Math.hypot(row.bodyWorld[0]-stopped.bodyWorld[0],row.bodyWorld[2]-stopped.bodyWorld[2])<.18);
  }
  let leaving;
  for(let i=0;i<35;i++)leaving=expose(2.9+i*.09,0,.0035*i*i,6);
  assert.equal(leaving.id,stopped.id);
  assert.equal(leaving.motion,'moving');
  assert.ok(leaving.speed>1);
});

test('a confirmed parked car requires movement of the photographed body to leave its anchor',()=>{
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>1);
  const height=vehicleShapes.get(2).height/2;
  const expose=(t,travel,depthError)=>{
    const pose={...trafficPose(t),east_m:.4*t};
    const boxes=trafficBox(4,2,[1.1,height,-20-travel],pose,0,{q:.78});
    const objects=wideTrafficObjects(boxes,pose,{2:.42});
    // Depth changes along the viewing ray while the full silhouette stays in its bay.
    objects[0].p[2]-=depthError;
    return tracker.update(objects,pose)[0];
  };
  let parked;
  for(let i=0;i<=16;i++)parked=expose(i*.1,0,0);
  assert.equal(parked.motion,'stationary');
  for(let i=1;i<=12;i++){
    const current=expose(1.6+.1*i,0,Math.min(2.75,1.05+.25*i));
    assert.equal(current.id,parked.id);
    assert.equal(current.motion,'stationary');
    assert.ok(Math.abs(current.bodyWorld[2]-parked.bodyWorld[2])<.22);
  }
  let leaving;
  for(let i=1;i<=24;i++)leaving=expose(2.8+.1*i,.23*i,0);
  assert.equal(leaving.id,parked.id);
  assert.equal(leaving.motion,'moving');
  assert.ok(leaving.speed>1.25);
});

test('ordinary car detections off the mapped road distinguish range drift from actual image translation',()=>{
  const run=speed=>{
    let id=0;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>++id);
    const output=[];
    for(let i=0;i<=22;i++){
      const t=i*.10,pose={...trafficPose(t),east_m:.45*t};
      const boxes=trafficBox(4,2,[1.2+speed*t,.72,-18],pose,90,{q:.75,width:.045,height:.025});
      const detections=wideTrafficObjects(boxes,pose,{2:.4});
      if(!speed)detections[0].p[2]-=1.6*Math.sin(1.9*t);
      const [row]=tracker.update(detections,pose);
      if(row)output.push(row);
    }
    return output;
  };
  const parked=run(0),travelling=run(2.8);
  assert.equal(parked.filter(t=>t.motion==='moving').length,0);
  assert.equal(parked.at(-1).motion,'stationary');
  assert.equal(travelling.at(-1).motion,'moving');assert.ok(travelling.at(-1).speed>1.7);
});

test('an anchored parked car survives a temporary bus classification at the same place',()=>{
  let nextId=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>nextId++);
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-5,0],[45,0]]}],[0,0]);
  const observe=(t,label)=>{
    const pose=trafficPose(t);
    const box=trafficBox(4,label,[1.4,vehicleShapes.get(label).height/2,-18],pose,0);
    return tracker.update(wideTrafficObjects(box,pose,{2:.40,12:.40}),pose,road);
  };
  let rows;
  for(let i=0;i<=14;i++)rows=observe(i*.1,2);
  assert.equal(rows.length,1);
  const [parked]=rows;
  assert.equal(parked.motion,'stationary');
  for(let i=15;i<22;i++){
    rows=observe(i*.1,12);
    assert.deepEqual(rows.map(row=>[row.id,row.label]),[[parked.id,2]]);
  }
  assert.deepEqual(observe(2.2,2).map(row=>[row.id,row.age]),[[parked.id,0]]);
});

test('all six calibrated rectilinear lenses cover the operational sphere through pitch and roll',()=>{
  const rad=Math.PI/180;
  for(const pose of [trafficPose(0),{...trafficPose(0,137),pitch_deg:21,roll_deg:18}]){
    const lenses=wideTrafficLenses(pose);
    const covers=(direction,range)=>lenses.some(lens=>projectWidePoint(lens.camera,
      levelPoint(direction.map(component=>range*component),pose))?.every(uv=>uv>=0&&uv<=1));
    let nearGap=false;
    for(let azimuth=-180;azimuth<180;azimuth+=5)for(let elevation=-90;elevation<=90;elevation+=5){
      const a=azimuth*rad,e=elevation*rad;
      const direction=[Math.cos(e)*Math.cos(a),Math.cos(e)*Math.sin(a),-Math.sin(e)];
      assert.ok(covers(direction,1.1),`${azimuth}°, ${elevation}°`);
      nearGap||=!covers(direction,.5);
    }
    assert.ok(nearGap);
  }
});

test('wide bus tracks retain opposing IDs, reject a swapped front and coast through a merged picture',()=>{
  const tracker=new WideTrafficTracks(assignTrackCosts,(()=>{let id=1;return ()=>id++;})());
  const street=trafficStreetSegments([{kind:'road',width_m:8,points:[[-4,2],[55,2]]}],[0,0]);
  let ids;
  for(let frame=0;frame<=19;frame++){
    const t=.10*frame,pose=trafficPose(t,frame<8?0:17);
    const busA=[1,1.55,-15-2.7*t],busB=[3.9,1.55,-24+2.4*t];
    let boxes=[];
    if(frame<10||frame>14)boxes=[
      ...trafficBox(4,12,busA,pose,frame===7?180:0,{width:.024}),
      ...trafficBox(4,12,busB,pose,180,{width:.024}),
    ];
    else if(frame===12)boxes=trafficBox(4,12,[2.49,1.55,-19],pose,90,{width:.19,q:.35});
    const output=tracker.update(wideTrafficObjects(boxes,pose,{12:.55}),pose,street);
    if(frame===5){
      assert.equal(output.length,2);
      ids=output.sort((a,b)=>a.world[0]-b.world[0]).map(o=>o.id);
    }
    if(frame>=5){
      const buses=output.sort((a,b)=>a.world[0]-b.world[0]);
      assert.deepEqual(buses.map(o=>o.id),ids);
      assert.ok(Math.abs((buses[0].bodyHeadingDeg+180)%360-180)<21,JSON.stringify(buses[0]));
      assert.ok(Math.abs(buses[1].bodyHeadingDeg-180)<21,JSON.stringify(buses[1]));
      if(frame===13)assert.ok(buses.every(o=>o.coasting&&o.world.every(Number.isFinite)));
      if(frame===19)assert.ok(buses.every(o=>!o.coasting));
    }
  }
});

test('a continuous bus silhouette keeps its ID when the estimated body centre shifts sideways',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const observe=(time,depthOffset=0)=>{
    const pose=trafficPose(time);
    const boxes=trafficBox(4,12,[-8,1.55,-16-2.5*time],pose,0,{width:.075});
    const objects=wideTrafficObjects(boxes,pose,{12:.55});
    for(const obj of objects)obj.p[0]+=depthOffset;
    return tracker.update(objects,pose);
  };
  let before;
  for(let i=0;i<20;i++)[before]=observe(i*.07);
  const rows=observe(1.4,2.1);
  assert.equal(rows.length,1);
  const [after]=rows;
  assert.equal(after.id,before.id);
  assert.equal(after.age,0);
  assert.ok(Math.abs(after.bodyWorld[0]-before.bodyWorld[0])<.12,JSON.stringify(after));
});

test('a bus ignores a road heading left by its previous car classification',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const step=time=>{
    const pose=trafficPose(time);
    const boxes=trafficBox(4,12,[1.5,1.55,-18-3*time],pose,0);
    return tracker.update(wideTrafficObjects(boxes,pose,{12:.4}),pose);
  };
  let tracks;
  for(let i=0;i<=12;i++)tracks=step(i*.08);
  const [before]=tracks;
  assert.ok(Number.isFinite(before.bodyHeadingDeg),JSON.stringify(before));
  const item=tracker.items.find(t=>t.id===before.id);
  item.presentationFacing={nose:-item.nose};
  const [after]=step(1.04);
  assert.equal(after.id,before.id);
  assert.equal(after.bodySource,'rgb');
  assert.ok(Math.abs((after.bodyHeadingDeg+180)%360-180)<20,JSON.stringify(after));
});

test('consistent bus photos correct the display before changing the association heading',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const observe=(index,nose)=>{
    const time=index*.09;
    const pose=trafficPose(time);
    const rows=trafficBox(4,12,[1.5,1.55,-18-2.5*time],pose,nose,{width:.065});
    return tracker.update(wideTrafficObjects(rows,pose,{12:.4}),pose);
  };
  let before;
  for(let index=0;index<12;index++)[before]=observe(index,180);
  assert.ok(Math.abs(before.bodyHeadingDeg-180)<15,JSON.stringify(before));
  const established=tracker.items.find(track=>track.id===before.id);
  const associationNose=established.nose;
  for(let index=12;index<15;index++){
    const [interim]=observe(index,0);
    assert.equal(interim.id,before.id);
    assert.ok(Math.abs(interim.bodyHeadingDeg-180)<15);
  }
  const [after]=observe(15,0);
  assert.equal(after.id,before.id);
  assert.ok(Math.abs((after.bodyHeadingDeg+180)%360-180)<15,JSON.stringify(after));
  assert.equal(established.nose,associationNose);
});


test('a bus returning from a full building occlusion reuses its ID on the new lens',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const road=trafficStreetSegments([{kind:'road',width_m:6,points:[[-10,0],[75,0]]}],[0,0]);
  const step=(t,hidden)=>{
    const pose=trafficPose(t,t>=3.4?80:0);
    const first=[1.55,1.55,-19-2.2*t];
    const second=[-1.55,1.55,-31-2.1*t];
    const boxes=[...(!hidden?[2,4].flatMap(cam=>trafficBox(cam,12,first,pose,0,{width:.021})):[]),
      ...[2,4].flatMap(cam=>trafficBox(cam,12,second,pose,0,{width:.021}))];
    return tracker.update(wideTrafficObjects(boxes,pose,{12:.42}),pose,road,point=>hidden&&point[0]>0);
  };
  let before;
  for(let frame=0;frame<=10;frame++)before=step(frame*.10,false);
  const first=before.find(row=>row.world[0]>0);
  const second=before.find(row=>row.world[0]<0);
  assert.ok(first&&second);
  const occluded=step(3.22,true);
  assert.ok(occluded.every(row=>row.id!==first.id||row.coasting));
  let after;
  for(const t of [3.4,3.5,3.60,3.70])after=step(t,false);
  assert.deepEqual(after.map(row=>row.id).sort((a,b)=>a-b),[first.id,second.id].sort((a,b)=>a-b));
  assert.ok(after.every(row=>row.age===0));
});

test('bus roof images use sustained lane travel and preserve an optically verified reversing nose',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:6,points:[[-10,0],[90,0]]}],[0,0]);
  const walk=(reverse)=>{
    let id=1;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
    let first=null,bus;
    for(let i=0;i<=37;i++){
      const time=i*.10,north=18+3*time;
      const perspective=reverse&&i<12;
      const cam=perspective?4:1;
      const pose={...trafficPose(time),height_m:12,north_m:perspective?0:north};
      // The roof supplies the opposite of the true front in both runs.
      const nose=reverse&&!perspective?0:180;
      const boxes=trafficBox(cam,12,[1.55,1.55,-north],pose,nose,{q:.70,width:.06,height:.13});
      bus=tracker.update(wideTrafficObjects(boxes,pose,{12:.295}),pose,road).find(row=>row.age===0);
      if(bus)first??=bus.id;
    }
    assert.ok(Number.isFinite(bus?.bodyHeadingDeg));
    assert.equal(bus.id,first);
    const turn=Math.abs((bus.bodyHeadingDeg-(reverse?180:0)+540)%360-180);
    assert.ok(turn<12,JSON.stringify(bus));
    assert.equal(bus.bodySource,reverse?'rgb':'rgb_road_motion');
  };
  walk(false);
  walk(true);
});

test('an overlapping range estimate cannot replace a recently displayed bus while its track is coasting',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  for(let i=0;i<=27;i++){
    const t=i*.06,pose=trafficPose(t);
    const boxes=[-16,-30].flatMap(z=>trafficBox(4,12,[1.5,1.55,z-1.5*t],pose,0,{width:.022}));
    tracker.update(wideTrafficObjects(boxes,pose,{12:.40}),pose);
  }
  const [bus,other]=tracker.items.filter(t=>t.confirmed).sort((a,b)=>b.body.world[2]-a.body.world[2]);
  assert.ok(bus.strong>=12&&other.strong>=12);
  const time=bus.lastStrong+.92;
  bus.displayedAt=time-.19;
  other.lastStrong=time;
  const correct=other.body;
  const appeared=other.displayedAt;
  other.body={...bus.body,world:[bus.body.world[0],1.55,bus.body.world[2]-.44]};
  const frame={local:p=>p,eye:[0,8,0]};
  assert.deepEqual(tracker.visible(time,frame).map(row=>row.id),[bus.id]);
  assert.equal(other.displayedAt,appeared);
  other.body=correct;
  assert.deepEqual(tracker.visible(time+.25,frame).map(row=>row.id),[bus.id]);
  other.lastStrong=time+.28;
  assert.deepEqual(new Set(tracker.visible(time+.28,frame).map(row=>row.id)),new Set([bus.id,other.id]));
  // An unshown identity must have a current image before it can enter the scene.
  delete other.displayedAt;
  other.lastStrong=time-.22;
  assert.deepEqual(tracker.visible(time+.35,frame).map(row=>row.id),[bus.id]);
});

test('a lone bus rectangle at a lens handoff corrects the displayed lane ID through an overlapping range hypothesis',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const road=trafficStreetSegments([{kind:'road',width_m:6,points:[[-10,0],[75,0]]}],[0,0]);
  for(let i=0;i<=18;i++){
    const t=i*.08,pose=trafficPose(t);
    const rows=[1.55,-1.55].flatMap(x=>trafficBox(4,12,[x,1.55,-16-2*t],pose,0,{width:.022}));
    tracker.update(wideTrafficObjects(rows,pose,{12:.40}),pose,road);
  }
  const [bus,alternate]=tracker.items.filter(t=>t.confirmed).sort((a,b)=>b.forecast.world[0]-a.forecast.world[0]);
  assert.equal(bus.lane.mode,'keeping');
  const time=bus.lastStrong+.25,pose=trafficPose(time,78);
  const [x,,z]=bus.forecast.world, [vx,,vz]=bus.forecast.velocity;
  bus.displayedAt=time-.04;
  alternate.lane=null;
  alternate.filter={...bus.filter,state:[x+.16,z-.11,vx,vz]};
  alternate.axis=bus.axis;
  alternate.observation=bus.observation;
  const cameraRows=trafficBox(2,12,[x+vx*.25,1.55,z+vz*.25],pose,0,{width:.08});
  const observations=wideTrafficObjects(cameraRows,pose,{12:.40});
  assert.equal(observations.length,1);
  const rows=tracker.update(observations,pose,road);
  assert.equal(rows.find(t=>t.id===bus.id)?.age,0);
  assert.ok(Math.hypot(bus.body.world[0]-x,bus.body.world[2]-z)<1.2);
  assert.equal(alternate.lastStrong,time-.25);
});

test('a resurfacing bus ID cannot take over an overlapping bus that is already on screen',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  for(let i=0;i<=28;i++){
    const t=i*.06,pose=trafficPose(t);
    const boxes=[-16,-30].flatMap(z=>trafficBox(4,12,[1.5,1.55,z-1.5*t],pose,0,{width:.022}));
    tracker.update(wideTrafficObjects(boxes,pose,{12:.4}),pose);
  }
  const [returned,shown]=tracker.items.filter(t=>t.confirmed).sort((a,b)=>a.id-b.id);
  const time=shown.lastStrong+.10;
  const frame={local:p=>p,eye:[0,8,0]};
  returned.returnAt=time;
  returned.displayedAt=time-2;
  returned.lastStrong=time;
  returned.body={...shown.body};
  assert.deepEqual(tracker.visible(time,frame).map(row=>row.id),[shown.id]);
});

test('a range overlap does not erase established bus and car bodies separately photographed on the road',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  for(let i=0;i<=22;i++){
    const time=i*.08,pose=trafficPose(time);
    const photos=[...trafficBox(4,12,[-2,1.55,-19-.7*time],pose,0,{width:.024}),
      ...trafficBox(4,2,[2,.72,-19-.7*time],pose,0,{width:.021})];
    tracker.update(wideTrafficObjects(photos,pose,{2:.42,12:.40}),pose);
  }
  const bus=tracker.items.find(t=>t.confirmed&&t.label===12);
  const car=tracker.items.find(t=>t.confirmed&&t.label===2);
  assert.ok(bus&&car);
  const frame={local:p=>p,eye:[0,7,0]},time=bus.lastStrong+.3;
  // A range-only prediction intersects the neighbour. The photographed bodies
  // and their continuous wheel trajectories still occupy distinct lanes.
  car.forecast={...car.forecast,world:bus.forecast.world};
  assert.deepEqual(new Set(tracker.visible(time,frame).map(row=>row.id)),new Set([car.id,bus.id]));
  car.body={...bus.body};
  assert.equal(tracker.visible(time,frame).length,1);
});

test('opposing bus and van remain visible when only their extrapolated footprints overlap',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  for(let i=0;i<=28;i++){
    const t=i*.06,pose=trafficPose(t);
    const boxes=[...trafficBox(4,12,[1.5,1.55,-16-1.5*t],pose,0,{width:.022}),
      ...trafficBox(4,11,[1.5,1.275,-33+1.5*t],pose,180,{width:.022})];
    tracker.update(wideTrafficObjects(boxes,pose,{11:.4,12:.4}),pose);
  }
  const bus=tracker.items.find(t=>t.confirmed&&t.label===12);
  const van=tracker.items.find(t=>t.confirmed&&t.label===11);
  assert.ok(bus&&van);
  const time=van.lastStrong;
  const frame={local:p=>p,eye:[0,8,0]};
  bus.lastStrong=bus.seen=time-.65;
  bus.forecast={...bus.forecast,world:van.forecast.world};
  assert.deepEqual(new Set(tracker.visible(time,frame).map(row=>row.id)),new Set([bus.id,van.id]));
  bus.body={...bus.body,world:van.body.world};
  assert.equal(tracker.visible(time,frame).length,1);
});

test('mutually supported RGB boxes cannot switch a displayed bus to a contrary range fragment',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  for(let i=0;i<=26;i++){
    const time=i*.06,pose=trafficPose(time);
    const boxes=[-16,-30].flatMap(z=>trafficBox(4,12,[1.5,1.55,z-2*time],pose,0,{width:.018}));
    tracker.update(wideTrafficObjects(boxes,pose,{12:.40}),pose);
  }
  const [bus,fragment]=tracker.items.filter(t=>t.confirmed).sort((a,b)=>b.body.world[2]-a.body.world[2]);
  const time=bus.lastStrong+.43,pose=trafficPose(time);
  const x=bus.body.world[0],z=-5.15,y=1.55;
  for(const [t,cam,delta,speed] of [[bus,1,0,-3],[fragment,4,2,2.5]]){
    const world=[x,y,z-delta],velocity=[0,0,speed];
    const boxes=trafficBox(cam,12,[x,y,z-1],pose,0,{width:.12,height:.16});
    const [optical]=wideTrafficObjects(boxes,pose,{12:.40});
    t.axis=0;t.body={...t.body,world,velocity};t.forecast={...t.forecast,world,velocity};
    t.observation={...t.observation,obj:optical,crops:optical.detectorCrops};
    t.displayedAt=time-.04;
  }
  fragment.lastStrong=time;fragment.strong=8;
  bus.lastStrong=time-1.22;
  // The drone can change its position between the camera observation and
  // the render. The earlier camera boxes still use their exposure pose.
  const frame={local:p=>[p[0]-6,p[1]-pose.height_m,p[2]+1],eye:[6,pose.height_m,-1]};
  assert.deepEqual(tracker.visible(time,frame).map(row=>row.id),[bus.id]);
  // A second independently imaged bus in the opposite lane remains visible.
  fragment.body={...fragment.body,world:[x+3.2,y,z-4.4]};
  fragment.forecast={...fragment.forecast,world:fragment.body.world};
  const separate=trafficBox(4,12,fragment.body.world,pose,180,{width:.018});
  fragment.observation={...fragment.observation,crops:wideTrafficObjects(separate,pose,{12:.40})[0].detectorCrops};
  assert.deepEqual(new Set(tracker.visible(time+.03,frame).map(row=>row.id)),new Set([bus.id,fragment.id]));
});

test('a clipped lens handoff checks the visible end of a bus before displaying a second ID',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  for(let i=0;i<=24;i++){
    const time=i*.08,pose=trafficPose(time);
    const boxes=[-16,-30].flatMap(z=>trafficBox(4,12,[0,1.55,z-time],pose,0,{width:.018}));
    tracker.update(wideTrafficObjects(boxes,pose,{12:.40}),pose);
  }
  const [bus,fragment]=tracker.items.filter(t=>t.confirmed).sort((a,b)=>b.body.world[2]-a.body.world[2]);
  const time=bus.lastStrong+.05,pose=trafficPose(time),frame={local:p=>p,eye:[0,7,0]};
  const established=[0,1.55,-17],clipped=[2.12,1.55,-20.3];
  const cropsAt=point=>wideTrafficObjects(trafficBox(4,12,point,pose,0,{width:.018}),pose,{12:.40})[0].detectorCrops;
  for(const [track,world,crops] of [[bus,established,cropsAt(established)],
    [fragment,clipped,cropsAt([0,1.55,-20.3]).map(crop=>({...crop,clipped:true}))]]){
    track.axis=0;track.body={...track.body,world};track.forecast={...track.forecast,world};
    track.observation={...track.observation,crops};
    track.lastStrong=track.seen=time;track.displayedAt=time-.08;
  }
  fragment.clear=0;fragment.strong=6;
  assert.deepEqual(tracker.visible(time,frame).map(row=>row.id),[bus.id]);
  fragment.observation={...fragment.observation,crops:cropsAt(clipped)};
  fragment.clear=2;
  assert.deepEqual(new Set(tracker.visible(time+.02,frame).map(row=>row.id)),new Set([bus.id,fragment.id]));
});

test('alternating RGB body centres stay in the observed lane, then a sustained lane crossing is released',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const road=trafficStreetSegments([{kind:'road',width_m:8,points:[[-10,0],[90,0]]}],[0,0]);
  const crossing=[],divider=[],settled=[],roadHandoffs=[];
  let id;
  for(let i=0;i<=150;i++){
    const t=i*.05,pose=trafficPose(t,t<2.8?0:73);
    const progress=Math.max(0,Math.min(1,(t-3)/2.4));
    const x=-1.8+3.6*progress*progress*(3-2*progress);
    const heading=Math.atan2(3.6*6*progress*(1-progress)/2.4,2.1)*180/Math.PI;
    const noise=t>=.65&&t<2.85?(i%2?.72:-.72):0;
    const boxes=[2,4].flatMap(cam=>trafficBox(cam,2,[x+noise,.725,-13-2.1*t],pose,heading));
    const rows=tracker.update(wideTrafficObjects(boxes,pose,{2:.40}),pose,road);
    if(t<.60)continue;
    assert.equal(rows.length,1);
    const car=rows[0];
    id??=car.id;assert.equal(car.id,id);
    if(t>=1&&t<2.85){
      assert.equal(car.laneIntent,'keeping');
      assert.ok(Math.abs(car.bodyWorld[0]+1.8)<.26,String(car.bodyWorld[0]));
      assert.ok(car.roadMotion&&Math.abs(car.roadMotion.x+1.8)<.28);
    }
    if(t>3&&t<5.5&&!car.roadMotion)roadHandoffs.push(t);
    if(t>3&&t<5.5&&car.laneIntent==='maneuver')crossing.push(t);
    if(car.laneIntent==='crossed')divider.push(t);
    if(t>=6.8)settled.push(car);
  }
  assert.ok(crossing.length>8&&crossing[0]<4.6,JSON.stringify(crossing));
  assert.ok(divider.length>=3&&divider[0]>4.2&&divider[0]<5.4,JSON.stringify(divider));
  assert.ok(settled.every(car=>car.laneIntent==='keeping'&&Math.abs(car.bodyWorld[0]-1.8)<.35));
  assert.ok(roadHandoffs.some(t=>t<4.6));
  assert.ok(settled.some(car=>car.roadMotion&&Math.abs(car.roadMotion.x-1.8)<.28));
});

test('road chainage and its normal remain continuous through a surveyed bend',()=>{
  const roads=trafficStreetSegments([{osm:'curved',kind:'road',width_m:8,points:[[0,0],[25,0],[49,8]]},
    {osm:'crossing',kind:'road',width_m:7,points:[[25,-10],[25,18]]}],[0,0]);
  let prior;
  for(let station=19;station<=31;station+=.05){
    const frame=vehicleRoadCoordinates(roads,'curved',-1.7,-station);
    assert.equal(frame.road,'curved');
    if(prior){
      assert.ok(frame.station>prior.station&&frame.station-prior.station<.10);
      assert.ok(Math.abs(frame.lateral-prior.lateral)<.07);
      assert.ok(Math.abs(frame.bearing-prior.bearing)<.03);
    }
    prior=frame;
  }
  assert.equal(vehicleRoadCoordinates(roads,'curved',14,-25),null);
});

test('repeated clipped views of a moving car still establish its observed strip',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:8,points:[[-10,0],[90,0]]}],[0,0]);
  let serial=1,identity;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  let anchored=0;
  for(let i=0;i<29;i++){
    const time=i*.08,pose=trafficPose(time);
    const x=-1.65+(i===16?.8:i%2?.14:-.14);
    const boxes=trafficBox(4,2,[x,.725,-14-3.6*time],pose,i%2?14:-16,{q:.42});
    boxes[0][6]=1;
    const [car]=tracker.update(wideTrafficObjects(boxes,pose,{2:.34}),pose,road);
    if(!car)continue;
    identity??=car.id;
    assert.equal(car.id,identity);
    assert.ok(car.laneIntent!=='crossed');
    if(time>.8&&car.roadMotion){
      assert.ok(Math.abs(car.roadMotion.x+1.65)<.31,JSON.stringify(car.roadMotion));
      anchored++;
    }
  }
  assert.ok(anchored>=12,`Only ${anchored} exposures had an observed strip`);
});

test('a distant single box across the lane cannot take a car ID during a long gap',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:8,points:[[-10,0],[90,0]]}],[0,0]);
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const observe=(time,x,q)=>{
    const pose=trafficPose(time);
    const rows=trafficBox(4,2,[x,.725,-18-4*time],pose,0,{q,width:.036,height:.037});
    return tracker.update(wideTrafficObjects(rows,pose,{2:.34}),pose,roads);
  };
  let car;
  for(let i=0;i<=15;i++)[car]=observe(i*.08,-1.65,.55);
  assert.ok(car);
  const id=car.id;
  tracker.update([],trafficPose(1.75),roads);

  observe(2.36,1.62,.46);
  assert.notEqual(tracker.items.find(t=>t.id===id)?.seen,2.36);

  observe(2.44,-1.65,.44);
  assert.equal(tracker.items.find(t=>t.id===id)?.seen,2.44);
});

test('one lateral depth bias cannot vote an established track into a different lane',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:8,points:[[0,0],[90,0]]}],[0,0]);
  let state;
  for(let i=0;i<33;i++){
    const t=i*.08;
    const x=i>12&&i<21 ? -.28 : -1.65, z=-14-4*t;
    const road=vehicleRoadCoordinates(roads,0,x,z);
    state=observeRoadTrajectory(state,road,{time:t,sigma:.55,axis:0,outside:false});
    if(i>8)assert.ok(Math.abs(roadTrajectoryRow(state,roads,[x,1,z],t).x+1.65)<.11);
  }
  assert.ok(roadTrajectoryRow(state,roads,[-1.6,1,-27],3.6));
  assert.equal(roadTrajectoryRow(state,roads,[-1.6,1,-35],4.6),null);
});

test('consistent car travel supplies a road tangent despite an erroneous silhouette axis',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const roads=trafficStreetSegments([{kind:'road',width_m:8,points:[[-10,0],[90,0]]}],[0,0]);
  let id,aligned=0,changingLane=false,settled;
  for(let i=0;i<=100;i++){
    const time=i*.075,pose={...trafficPose(time),east_m:-1,north_m:1.7*time};
    const progress=Math.max(0,Math.min(1,(time-3.1)/2));
    const x=-1.65+3.3*progress*progress*(3-2*progress);
    const boxes=trafficBox(4,2,[x,.725,-20-3.4*time],pose,i%2===0?58:47,{q:.43,width:.025,height:.028});
    boxes[0][10]=boxes[0][11]=0;
    const objects=wideTrafficObjects(boxes,pose,{2:.38});
    objects[0].p[0]+=i%3===1?.42:-.21;
    const [car]=tracker.update(objects,pose,roads);
    if(time<1.4)continue;
    id??=car.id;
    assert.equal(car.id,id);
    if(time<3){
      aligned+=Number(car.laneIntent==='keeping'&&car.laneBearingDeg===0);
      assert.ok(Math.abs(car.bodyWorld[0]-x)<.18);
    }
    if(time>=4&&time<=4.5&&car.laneIntent==='unknown')changingLane=true;
    if(i===60)assert.ok(car.bodyWorld[0]>.4);
    settled=car;
  }
  assert.ok(aligned>=19);
  assert.ok(changingLane);
  assert.equal(settled.laneIntent,'keeping');
  assert.ok(Math.abs(settled.bodyWorld[0]-1.65)<.22);
});

test('maps with crossing ways and missing streets leave a measured cross-road motion free',()=>{
  const ways=[{kind:'road',width_m:8,points:[[-20,0],[80,0]]},
    {kind:'road',width_m:8,points:[[20,-30],[20,30]]}];
  for(const roads of [[],trafficStreetSegments(ways,[0,0])]){
    let serial=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
    let last;
    for(let i=0;i<=20;i++){
      const t=i*.10,pose=trafficPose(t);
      const boxes=trafficBox(4,2,[-1.6+t*1.6,.725,-20],pose,90);
      [last]=tracker.update(wideTrafficObjects(boxes,pose,{2:.40}),pose,roads);
      if(i>4)assert.equal(last.laneIntent,'unknown');
    }
    assert.ok(Math.abs(last.bodyWorld[0]-1.6)<.4);
  }
});

test('sustained lane travel helps resolve a weak front/rear cue while distinct reverse travel retains the nose',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[100,0]]}],[0,0]);
  for(const reverse of [false,true]){
    let serial=1,id,last;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
    for(let i=0;i<=130;i++){
      const time=i*.05,pose=trafficPose(time);
      const position=[1.63,.725,reverse?-45+3.25*time:-18-3.25*time];
      const boxes=trafficBox(4,2,position,pose,reverse?0:180);
      if(!reverse)for(const box of boxes){box[10]*=.54;box[11]*=.54;}
      const rows=tracker.update(wideTrafficObjects(boxes,pose,{2:.4}),pose,road);
      if(time<1)continue;
      assert.equal(rows.length,1);
      [last]=rows;id??=last.id;assert.equal(last.id,id);
    }
    assert.equal(last.laneIntent,'keeping');
    assert.ok(Number.isFinite(last.bodyHeadingDeg)&&Math.abs((last.bodyHeadingDeg+180)%360-180)<15,JSON.stringify(last));
    assert.ok(Math.abs((last.courseDeg-(reverse?180:0)+540)%360-180)<15,JSON.stringify(last));
    assert.equal(last.bodySource,reverse?'rgb':'rgb_road_motion');
  }
});

test('car roof views follow corroborated travel and retain an observed reversing nose through a stop',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[100,0]]}],[0,0]);
  for(const reverse of [false,true]){
    let next=1,id,last,running;
    const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
    for(let i=0;i<=55;i++){
      const time=i*.10,perspective=reverse&&i<14;
      const north=18+3.25*Math.min(time,3.7);
      const pose={...trafficPose(time),height_m:10,north_m:perspective?0:north};
      const nose=reverse&&!perspective?0:180;
      const rows=trafficBox(perspective?4:1,2,[1.63,.725,-north],pose,nose,{q:.74});
      [last]=tracker.update(wideTrafficObjects(rows,pose,{2:.4}),pose,road);
      if(!last)continue;
      id??=last.id;
      assert.equal(last.id,id);
      if(i===34)running=last;
    }
    const errorFrom=(angle,target)=>Number.isFinite(angle)?Math.abs((angle-target+540)%360-180):Infinity;
    for(const car of [running,last]){
      const error=errorFrom(car.bodyHeadingDeg,reverse?180:0);
      assert.ok(error<15,JSON.stringify(car));
      assert.equal(car.bodySource,reverse?'rgb':'rgb_road_motion');
    }
    assert.ok(errorFrom(running.courseDeg,0)<15);
    assert.equal(last.motion,'stationary');
  }
});

test('a road guide changes continuously at a mapped bend while preserving a sharp turn',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:6,points:[[0,0],[15,0],[30,3],[30,18]]}],[0,0]);
  const rawBefore=streetTangent(roads,1.5,-14);
  const rawAfter=streetTangent(roads,1.5,-16);
  const before=streetTangent(roads,1.5,-14,false,true);
  const after=streetTangent(roads,1.5,-16,false,true);
  assert.ok(rawAfter.bearing-rawBefore.bearing>.19);
  assert.ok(before.bearing>rawBefore.bearing&&after.bearing<rawAfter.bearing);
  assert.ok(after.bearing-before.bearing<.08);
  for(const point of [[2,-28],[6,-30]]){
    assert.equal(streetTangent(roads,...point,true,true).bearing,streetTangent(roads,...point,true).bearing);
  }
});

test('lane memory can survive a missing tangent without imposing a cross-road correction',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:7,points:[[-10,0],[90,0]]}],[0,0]);
  const street=streetTangent(roads,-1.5,-13);
  const forecast={time:.55,velocity:[0,0,-2.5]};
  let lane=null;
  for(const time of [0,.1,.2,.3,.4])lane=observeTrafficLane(lane,street,0,time,true);
  assert.equal(lane.mode,'keeping');
  const retained=observeTrafficLane(lane,null,0,.55,true);
  assert.equal(retained,lane);
  assert.equal(laneCorrectionNormal(retained,null,forecast),null);
  assert.deepEqual(laneCorrectionNormal(retained,street,forecast),street.normal);
  assert.equal(laneCorrectionNormal({...retained,travel:{sign:1}},street,forecast),null);
  assert.equal(laneCorrectionNormal(retained,{...street,ambiguous:true},forecast),null);
  assert.equal(laneCorrectionNormal(retained,street,{...forecast,time:1}),null);
});

test('a previously observed lane supports a straight vehicle through a junction until the image shows a turn',()=>{
  const roads=trafficStreetSegments([
    {kind:'road',width_m:7,points:[[0,0],[50,0]]},
    {kind:'road',width_m:7,points:[[20,-15],[20,15]]},
  ],[0,0]);
  const approach=streetTangent(roads,1.6,-14);
  let lane;
  for(const time of [0,.10,.20,.30,.40])lane=observeTrafficLane(lane,approach,0,time,true);
  assert.equal(lane.mode,'keeping');
  const forecast={world:[2.15,.73,-20],velocity:[.45,0,-4],time:.73};
  const junction=streetTangent(roads,forecast.world[0],forecast.world[2]);
  assert.notEqual(junction?.road,lane.road);
  const guide=trafficLaneTangent(lane,junction,forecast,0);
  assert.ok(guide.remembered);
  assert.ok(Math.abs(guide.across-forecast.world[0]*guide.normal[0])<.001);
  const corrected=laneGuidedForecast(lane,guide,forecast);
  assert.ok(Math.abs(corrected.world[0]-lane.offset*guide.normal[0])<.19);
  assert.ok(Math.abs(corrected.velocity[0])<.03);
  assert.equal(trafficLaneTangent(lane,junction,forecast,.55),null);
  assert.equal(trafficLaneTangent(lane,junction,{...forecast,time:1.25},0),null);
});

test('lateral box drift with opposite steering does not get the early lane-change allowance',()=>{
  const street={road:1,divided:true,bearing:0,across:-1.8,over:0,half:3.6,normal:[1,0]};
  let lane=null;
  for(let i=0;i<=6;i++)lane=observeTrafficLane(lane,street,0,i*.075,true);
  assert.equal(lane.mode,'keeping');
  let plausible=false;
  for(let i=7;i<=16;i++){
    const offset=-1.8+Math.min(.96,(i-6)*.16);
    lane=observeTrafficLane(lane,{...street,across:offset},.23,i*.075,true);
    if(lane.mode==='maneuver'){
      plausible=true;
      const forecast={world:[offset,.725,-20],velocity:[1.1,0,-3],time:i*.075};
      const guided=laneGuidedForecast(lane,{...street,across:offset},forecast);
      assert.ok(Math.abs(guided.velocity[0])<.10);
      assert.equal(laneGuidedForecast({...lane,steeringConfirmed:true},{...street,across:offset},forecast),forecast);
    }
    assert.ok(!lane.steeringConfirmed);
  }
  assert.ok(plausible);
});

test('the signed travel along a road disambiguates the same unsigned steering axis',()=>{
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-10,0],[75,0]]}],[0,0]);
  const northbound=[0,0,-3],southbound=[0,0,3];
  const cross=(velocity,axis)=>{
    let lane;
    for(let i=0;i<=16;i++){
      const across=-1.8+Math.min(.96,Math.max(0,i-6)*.16);
      const street=streetTangent(road,-across,-18);
      lane=observeTrafficLane(lane,street,i<=6?0:axis,i*.075,true,velocity);
    }
    return lane;
  };
  assert.equal(cross(northbound,-.23).steeringConfirmed,true);
  assert.equal(cross(southbound,.23).steeringConfirmed,true);
  assert.equal(Boolean(cross(northbound,.23).steeringConfirmed),false);
  assert.equal(Boolean(cross(southbound,-.23).steeringConfirmed),false);
});

test('a range shift cannot release a car from a lane that still explains its camera image',()=>{
  const roads=trafficStreetSegments([{kind:'road',width_m:7,points:[[-5,0],[75,0]]}],[0,0]);
  const velocity=[0,0,-4];
  const observe=(lane,x,axis,time,outsideLane)=>observeTrafficLane(lane,streetTangent(roads,x,-18),axis,
    time,true,velocity,{steering:true,outsideLane});
  let lane;
  for(let i=0;i<8;i++)lane=observe(lane,1.65,0,i*.1,true);
  const original=lane.offset;
  for(let i=8;i<31;i++){
    lane=observe(lane,1.65+Math.min(1.6,.2*(i-7)),.21,i*.1,false);
    assert.ok(!lane.steeringConfirmed);
    assert.ok(Math.abs(lane.offset-original)<.16);
  }
  for(let i=31;i<48;i++)lane=observe(lane,1.65,0,i*.1,true);
  assert.equal(lane.mode,'keeping');
  assert.ok(Math.abs(lane.offset-original)<.16);
});

test('a confirmed lane change settles again despite alternating range jitter',()=>{
  const road={road:1,bearing:0,divided:true,across:1.7,normal:[-1,0],half:3.5,over:0};
  const velocity=[0,0,-4],evidence={steering:true,outsideLane:true};
  let lane;
  for(let i=0;i<8;i++)lane=observeTrafficLane(lane,road,0,i*.1,true,velocity,evidence);
  for(let i=8;i<26;i++){
    const across=1.7-.2*(i-7);
    lane=observeTrafficLane(lane,{...road,across},.42,i*.1,true,velocity,evidence);
  }
  assert.equal(lane.steeringConfirmed,true);
  for(let i=26;i<45;i++){
    const across=-1.9+(i%2?.46:-.46);
    lane=observeTrafficLane(lane,{...road,across},0,i*.1,true,velocity,evidence);
  }
  assert.equal(lane.mode,'keeping');
  assert.ok(Math.abs(lane.offset+1.9)<.25);
});


test('an occluded divider and weak boxes cannot confirm a crossing, and a one-way road supplies no divider',()=>{
  const ways=oneway=>trafficStreetSegments([{kind:'road',oneway,width_m:6,points:[[-5,0],[80,0]]}],[0,0]);
  for(const oneway of [false,true]){
    const streets=ways(oneway);
    let lane;
    const observe=(t,x,clear=true)=>{
      const tangent=streetTangent(streets,x,-18);
      assert.equal(tangent.divided,!oneway);
      lane=observeTrafficLane(lane,tangent,0,t,clear);
      assert.equal(lane.crossed,-Infinity);
    };
    for(let i=0;i<12;i++)observe(i*.1,-1.5);
    observe(1.2,0,false);
    for(let i=0;i<16;i++)observe(2.8+i*.1,1.5);
    assert.equal(lane.mode,'keeping');
    assert.ok(Math.abs(lane.offset+1.5)<.22);
  }
});

test('a bus corrects several metres of hidden braking over successive exposures under its existing ID',()=>{
  let serial=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[75,0]]}],[0,0]);
  let bus,before,id,maxCorrection=0;
  for(let i=0;i<=100;i++){
    const t=i*.05,pose=trafficPose(t,t<2?0:75);
    const hidden=t>1.4&&t<2.75;
    const elapsed=Math.max(0,t-1.4);
    const travel=3*Math.min(t,1.4)+3*Math.min(elapsed,1)-1.5*Math.min(elapsed,1)**2;
    const centre=[1.65,1.55,-17-travel];
    const boxes=hidden?[]:[2,4].flatMap(cam=>trafficBox(cam,12,centre,pose,0,{width:.055}));
    [bus]=tracker.update(wideTrafficObjects(boxes,pose,{12:.40}),pose,road,()=>hidden);
    if(t<.6)continue;
    assert.ok(bus);id??=bus.id;assert.equal(bus.id,id);
    if(t>=2.75&&t<3.5){
      const dt=.05;
      maxCorrection=Math.max(maxCorrection,Math.hypot(bus.bodyWorld[0]-before.bodyWorld[0]-dt*before.velocity[0],
        bus.bodyWorld[2]-before.bodyWorld[2]-dt*before.velocity[2]));
      assert.equal(bus.age,0);
    }
    if(i===100)assert.ok(Math.hypot(bus.bodyWorld[0]-centre[0],bus.bodyWorld[2]-centre[2])<.55);
    before=bus;
  }
  assert.ok(maxCorrection<.22,String(maxCorrection));
});

test('an established lane-aligned bus coasts from its measured body after the last view is clipped',()=>{
  let serial=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>serial++);
  const road=trafficStreetSegments([{kind:'road',width_m:7,points:[[-8,0],[75,0]]}],[0,0]);
  const observe=(time,heading=0,clipped=false,hidden=false)=>{
    const pose=trafficPose(time,heading),centre=[1.65,1.55,-17-4*time];
    const rows=hidden?[]:[2,4].flatMap(cam=>trafficBox(cam,12,centre,pose,0,{width:.025}));
    const objects=wideTrafficObjects(rows,pose,{12:.40});
    if(clipped)for(const object of objects){
      object.detectorCrops=object.detectorCrops.map(crop=>({...crop,clipped:true}));
    }
    return tracker.update(objects,pose,road,()=>hidden);
  };
  for(let i=0;i<25;i++)observe(i*.08);
  const [last]=observe(2,0,true);
  const established=tracker.items.find(track=>track.id===last.id);
  assert.ok(established.clippedBusMotion);
  // Inject a distance-over-time error from the partial range observation.
  established.filter.state[3]=-13;
  established.filter.accel=1.7;
  const [occluded]=observe(2.8,75,false,true);
  assert.equal(occluded.id,last.id);
  assert.ok(occluded.coasting);
  assert.ok(last.bodyWorld[2]-occluded.world[2]<4.3,JSON.stringify(occluded.world));
  const rows=observe(2.88,75);
  assert.deepEqual(rows.map(row=>row.id),[last.id]);
  assert.equal(rows[0].age,0);
});

test('wide vehicles reuse an established ID when weak coasting detections resume',()=>{
  let id=1;
  const tracker=new WideTrafficTracks(assignTrackCosts,()=>id++);
  const step=(t,x,q,heading)=>{const pose=trafficPose(t);return tracker.update(wideTrafficObjects(
    q?trafficBox(4,2,[x,.725,-18],pose,heading,{q}):[],pose,{2:.45}),pose);};
  assert.deepEqual(step(.01,.0,.30,90),[]);
  for(let i=1;i<5;i++)step(i*.1,.2*i,.90,90);
  const [car]=step(.5,1,.90,90);
  const [forecast]=step(1,0,0,0);
  assert.equal(forecast.id,car.id);assert.equal(forecast.coasting,true);
  assert.ok(forecast.world[0]>car.world[0]+.15);
  const [recovered]=step(1.1,2.15,.32,270);
  assert.equal(recovered.id,car.id);assert.ok(recovered.age>0);
  assert.ok(Math.abs(recovered.bodyHeadingDeg-90)<20);
  const [confirmed]=step(1.2,2.33,.90,90);
  assert.equal(confirmed.id,car.id);assert.equal(confirmed.age,0);
  assert.deepEqual(step(3.8,0,0,0),[]);
  assert.equal(id,2);
});

test('overlapping drone lenses keep one aged air track and leave a distinct aircraft visible',()=>{
  let next=1;const track=new WideTrafficTracks(assignTrackCosts,()=>next++);
  let ids=[];
  for(let i=0;i<8;i++){
    const pose=trafficPose(.1*i,24);
    const a=[7+i*.18,9,-11],b=[6+i*.18,13,-13];
    const rows=[...(i<5?[0,3,4].flatMap(cam=>trafficBox(cam,13,a,pose,0,{width:.025,height:.025})):[]),
      ...[0,3,4].flatMap(cam=>trafficBox(cam,13,b,pose,0,{width:.026,height:.026}))];
    const output=track.update(wideTrafficObjects(rows,pose),pose);
    if(i===4)ids=output.map(t=>t.id).sort();
    if(i>=4){
      assert.equal(output.length,2);
      assert.deepEqual(output.map(t=>t.id).sort(),ids);
    }
    if(i===7)assert.equal(output.filter(t=>t.age>0).length,1);
  }
});

test('a clipped wide-camera fragment can place its centre just beyond the physical image edge',()=>{
  const pose=trafficPose(0);
  const [object]=wideTrafficObjects([[4,12,.87,.944,.45,1,.62,1.06,.53,24,0,1,0,1]],pose);
  assert.ok(object.p.every(Number.isFinite));
  assert.equal(object.detectorCrop.clipped,true);
  assert.equal(object.detectorCrop.uv[0],1.06);
});

test('a repeatedly observed tree stays pinned through a temporarily hidden crown',()=>{
  let next=1;const track=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const trees=trafficTreeSites([[26,2,8],[26,9,7]],[0,0]);
  let id;
  for(let i=0;i<10;i++){
    const pose=trafficPose(.12*i);
    const rows=i<5?trafficBox(4,4,[2.16,4.6,-25.9],pose,0,{width:.028,height:.036}):[];
    const output=track.update(wideTrafficObjects(rows,pose),pose,[],null,trees);
    if(i>=2){
      assert.equal(output.length,1);
      id??=output[0].id;
      assert.equal(output[0].id,id);
      assert.deepEqual(output[0].world,[2,4,-26]);
      if(i>=5)assert.equal(output[0].remembered,true);
    }
  }
  assert.deepEqual(track.update([],trafficPose(12),[],null,trees),[]);
});

function bottomUpAtlas(image,size){
  const reversed=new Uint8Array(image.length),stride=8*size,height=3*size;
  for(let y=0;y<height;y++)reversed.set(image.subarray(y*stride,(y+1)*stride),(height-1-y)*stride);
  return reversed;
}

test('an unmapped crown keeps its world centre and height when one moving or hovering lens changes its range',()=>{
  let next=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const point=[2,4,-24];
  let established;
  for(let i=0;i<23;i++){
    const pose={...trafficPose(.12*i,i>7?12*Math.sin(i*.4):0),east_m:i>12?.10*(i-12):0};
    const rows=i>=16&&i<20?[]:trafficBox(4,4,point,pose,0,{slantNoise:i<7?0:i%2?1.6:-.9,
      height:i<7?.062:i%2?.042:.078});
    const visible=tracker.update(wideTrafficObjects(rows,pose),pose);
    if(i===5)established=visible[0];
    if(i<6)continue;
    assert.equal(visible.length,1);
    const [tree]=visible;
    assert.equal(tree.id,established.id);
    assert.deepEqual(tree.world,established.world,'a same-bearing range correction moved the tree');
    assert.equal(tree.dimensions.height,established.dimensions.height,'the tree changed scale during a lens handoff');
    assert.deepEqual(tree.velocity,[0,0,0]);
  }
});

test('separate translated bearings settle a biased unmapped crown without a single-frame jump or repeated corrections',()=>{
  let next=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const point=[0,4,-20];let first=null,last=null,path=0,maximum=0,settled=null;
  for(let i=0;i<65;i++){
    const pose={...trafficPose(i*.10),east_m:Math.min(13,Math.max(0,i-7)*.31)};
    const rows=trafficBox(4,4,point,pose,0,{q:.42,slantNoise:1.55,width:.055,height:.065});
    const visible=tracker.update(wideTrafficObjects(rows,pose,{4:.295}),pose);
    if(!visible.length){assert.ok(i<5);continue;}
    assert.equal(visible.length,1);
    const [tree]=visible;
    first??=tree;
    assert.equal(tree.id,first.id);
    if(last){const d=Math.hypot(...tree.world.map((v,j)=>v-last.world[j]));path+=d;maximum=Math.max(maximum,d);}
    if(i===56)settled=tree.world;
    if(i>56)assert.deepEqual(tree.world,settled);
    last=tree;
  }
  assert.ok(Math.hypot(...first.world.map((v,j)=>v-point[j]))>1.2);
  assert.ok(Math.hypot(...last.world.map((v,j)=>v-point[j]))<.35,'translated rays did not correct monocular range');
  assert.ok(maximum<.10,'an independently verified correction jumped in a single exposure');
  assert.ok(path<1.65,'successive camera fixes moved the stem again after registration');
});

test('a fused crown between surveyed neighbours preserves both fixed stems through occlusion and reacquisition',()=>{
  let next=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const sites=trafficTreeSites([[24,-1.15,6],[24,1.15,7]],[0,0]);
  let identities;
  for(let i=0;i<18;i++){
    const pose=trafficPose(i*.14);
    const crops=i<5||i>=13?sites.flatMap(v=>trafficBox(4,4,v.world,pose,0,{width:.015,height:.025})):
      i<9?trafficBox(4,4,[0,3.4,-24],pose,0,{width:.063,height:.032}):[];
    const rows=tracker.update(wideTrafficObjects(crops,pose),pose,[],null,sites);
    if(i<3)continue;
    assert.equal(rows.length,2);
    const byKey=new Map(rows.map(r=>[r.mapKey,r]));
    identities??=sites.map(s=>byKey.get(s.key).id);
    for(const [j,site] of sites.entries()){
      const tree=byKey.get(site.key);
      assert.equal(tree.id,identities[j]);assert.deepEqual(tree.world,site.world);
      assert.deepEqual(tree.siteNE,site.siteNE);
      if(i>=5&&i<13)assert.ok(tree.age>0,'one unresolved crown refreshed a neighbour');
    }
  }
});

test('foliage projected beyond a surveyed wall cannot acquire or refresh a hidden stem',()=>{
  let next=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const sites=trafficTreeSites([[18,1,7]],[0,0]);
  const step=(i,wall)=>{
    const pose=trafficPose(i*.14),rows=trafficBox(4,4,sites[0].world,pose,0);
    return tracker.update(wideTrafficObjects(rows,pose),pose,[],wall?p=>p[2]<-8:null,sites);
  };
  for(let i=0;i<5;i++)assert.deepEqual(step(i,true),[]);
  let fixed;
  for(let i=5;i<11;i++)fixed=step(i,false)[0];
  assert.equal(fixed.mapKey,sites[0].key);
  const [covered]=step(11,true);
  assert.equal(covered.id,fixed.id);assert.ok(covered.age>0);assert.deepEqual(covered.world,fixed.world);
  const [returned]=step(12,false);
  assert.equal(returned.id,fixed.id);assert.equal(returned.age,0);
});

test('one blended outline also leaves independently tracked unmapped neighbours in place',()=>{
  let next=1;const tracker=new WideTrafficTracks(assignTrackCosts,()=>next++);
  const stems=[[-1.25,3.8,-24],[1.25,3.8,-24]];
  let known;
  for(let i=0;i<15;i++){
    const pose=trafficPose(i*.1);
    const fused=i>=6&&i<11;
    const crops=fused?trafficBox(4,4,[0,3.8,-24],pose,0,{width:.070,height:.04}):
      stems.flatMap(p=>trafficBox(4,4,p,pose,0,{width:.014,height:.035}));
    const visible=tracker.update(wideTrafficObjects(crops,pose),pose);
    if(i<4)continue;
    assert.equal(visible.length,2);
    known??=new Map(visible.map(t=>[t.id,t.world]));
    for(const tree of visible){
      assert.deepEqual(tree.world,known.get(tree.id));
      assert.equal(tree.age===0,!fused,'a merged detection reassigned one of the stems');
    }
  }
});

test('catalogue and detector sightings share a surveyed tree identity without suppressing its close neighbour',()=>{
  const memory=new CameraStreetLandmarks();
  const trees=trafficTreeSites([[24,0,7],[24,2.1,6]],[0,0]);
  const raw=trees.map((s,i)=>({id:21+i,mapKey:s.key,label:4,world:s.world,siteNE:s.siteNE}));
  const sites=trees.map(t=>({id:t.key}));
  const [t]=trees,hit={id:t.key,number:1,label:4,range:24,world:[0,0,-24],siteNE:t.siteNE,height:t.height,
    cameras:[4],wideTree:true,score:.88};
  const start=memory.merge(raw,sites,[hit],{time_s:0});
  assert.deepEqual(start.map(x=>x.id),['tree-0','tree-1']);
  const next=memory.merge(raw,sites,[hit],{time_s:.28});
  assert.deepEqual(next.map(x=>x.id).sort(),['tree-0','tree-1']);
  assert.deepEqual(next.find(t=>t.id==='tree-1').world,trees[1].world);
});

test('an obscured crown expires on incomplete sightings and can be reacquired at its original stem',()=>{
  const memory=new CameraStreetLandmarks(),site={id:'tree-6',label:4,height:6,number:7,
    world:[3,0,-27],siteNE:[27,3],range:27,wideTree:true,cameras:[4]};
  const tick=(time_s,sites,hits)=>memory.merge([],sites,hits,{time_s});
  assert.deepEqual(tick(0,[site],[site]),[]);
  const [fixed]=tick(.3,[site],[site]);
  assert.equal(fixed.id,site.id);
  assert.deepEqual(tick(1,[],[]),[]);
  assert.deepEqual(tick(1.3,[site],[]).map(t=>t.id),[fixed.id]);
  for(let t=2;t<=9;t++)tick(t,[site],[{...site,partial:true}]);
  assert.deepEqual(tick(9.1,[site],[{...site,partial:true}]),[]);
  assert.deepEqual(tick(10,[site],[site]),[]);
  const [again]=tick(10.3,[site],[site]);
  assert.equal(again.id,fixed.id);assert.deepEqual(again.world,fixed.world);
});

test('an unmapped detail-camera lamp and tree retain their centres and dimensions as monocular estimates fluctuate',()=>{
  const tracker=new SpatialTracks(), reference=new Map();
  for(let i=0;i<18;i++){
    const pose={...trafficPose(i*.15),east_m:.035*i};
    const objects=[4,8].map((label,j)=>{
      const delta=i<6?0:i%2?.42:-.35;
      const p=[4*j-pose.east_m,2.7-7,-12+delta];
      return {label,p,range:Math.hypot(...p),cam:4,reliable:true,q:.90,instance:true,
        measurement:{center:p,dimensions:{height:label===4?6+delta:3.8+delta*.5}}};
    });
    const rows=tracker.update(objects,pose);
    assert.equal(rows.length,2);
    if(i===5)for(const row of rows)reference.set(row.id,row);
    if(i<=5)continue;
    for(const row of rows){
      const first=reference.get(row.id);
      assert.deepEqual(row.world,first.world);assert.deepEqual(row.dimensions,first.dimensions);
    }
  }
});

test('the bottom-up camera atlas confirms the same tree crown as the upright photograph',()=>{
  const pose=trafficPose(0),lenses=wideTrafficLenses(pose),size=448;
  const sites=trafficTreeSites([[26,2,8]],[0,0]);
  const image=new Uint8Array(6*size*size*4).fill(111),range=Math.hypot(2,26);
  for(const [cam,lens] of lenses.entries())for(const layer of [.47,.60,.73,.86])for(const column of [-.17,0,.17]){
    const d=8*column;
    const pixel=projectWidePoint(lens.camera,[2-26*d/range,layer*8-7,-26-2*d/range]);
    if(!pixel?.every(value=>value>=0&&value<1))continue;
    const x=Math.floor(pixel[0]*size)+(cam%2)*size;
    const y=Math.floor(pixel[1]*size)+Math.floor(cam/2)*size;
    image.set([27,80+100*layer,34,255],4*(y*2*size+x));
  }
  const hits=wideTreeEvidence(sites,lenses,pose,image,size,[]);
  assert.equal(hits.length,1);
  assert.equal(hits[0].partial,false);
  assert.deepEqual(wideTreeEvidence(sites,lenses,pose,bottomUpAtlas(image,size),size,[],true),hits);
  const wall={start:[-9,0,-10],end:[9,0,-10],height:10};
  assert.deepEqual(wideTreeEvidence(sites,lenses,pose,image,size,[],false,[wall]),[],
    'green pixels on a foreground wall confirmed the tree behind it');
  assert.deepEqual(wideTreeEvidence(sites,lenses,pose,image,size,[],false,[{...wall,height:2}]),hits);
});

test('wide RGB confirms a lamp only with a visible shaft and head and keeps the static ID briefly under obstruction',()=>{
  const pose=trafficPose(0),lenses=wideTrafficLenses(pose),size=448;
  const lamp={id:'lamp-2',number:3,label:8,height:3.87,world:[2,.06,-12],siteNE:[12,2]};
  const sites=[lamp],blank=new Uint8Array(6*size*size*4).fill(155);
  const photograph=blank.slice();
  for(const [cam,lens] of lenses.entries())for(let height=.25;height<=3.86;height+=.025){
    const width=height>3.15?.29:.07;
    for(let shift=-width;shift<=width;shift+=.012){
      const p=projectWidePoint(lens.camera,[2+shift,height+.06-7,-12]);
      if(!p?.every(v=>v>=0&&v<1))continue;
      const x=Math.floor(p[0]*size)+(cam%2)*size,y=Math.floor(p[1]*size)+Math.floor(cam/2)*size;
      const at=4*(y*2*size+x);
      photograph.fill(36,at,at+3);
    }
  }
  const evidence=(rgb,buildings=[])=>wideLampEvidence(sites,lenses,pose,rgb,size,[],buildings);
  assert.deepEqual(evidence(blank),[]);
  const hits=evidence(photograph);
  assert.equal(hits.length,1);
  assert.equal(hits[0].partial,false);
  assert.deepEqual(wideLampEvidence(sites,lenses,pose,bottomUpAtlas(photograph,size),size,[],[],true),hits);
  assert.deepEqual(evidence(photograph,[{start:[-3,0,-7],end:[8,0,-7],height:11}]),[]);
  const memory=new CameraStreetLandmarks();
  const merge=(time_s,h)=>memory.merge([],sites,h,{...pose,time_s});
  assert.deepEqual(merge(0,hits),[]);
  const [seen]=merge(.3,hits);
  assert.equal(seen.id,'lamp-2');
  assert.equal(seen.motion,'stationary');
  const [remembered]=merge(1.4,[{...hits[0],partial:true}]);
  assert.equal(remembered.id,seen.id);
  assert.equal(remembered.remembered,true);
  assert.deepEqual(merge(3.6,[{...hits[0],partial:true}]),[]);
});

test('a cached distant photograph excludes live traffic and restores scene visibility even on a failed capture',async()=>{
  const three=new URL('../../../environment/visual_assets/node_modules/three/build/three.module.js',import.meta.url);
  const hook=registerHooks({resolve(id,ctx,next){return id==='three'?next(three.href,ctx):next(id,ctx);}});
  try{
    const T=await import(three.href),{DistantSceneryCamera}=await import('../../../../digital_twin/visualization/web/camera_rig_panorama.js');
    const cache=new DistantSceneryCamera(32,.025,500),scene=new T.Scene(),far=new T.Group(),van=new T.Group(),alreadyHidden=new T.Group();
    alreadyHidden.visible=false;scene.add(far,van,alreadyHidden);
    const renderer={shadowMap:{enabled:true}},world={scene,shadowTime:0,photos:{revision:1},distantScenery:()=>new Set([far])};
    let count=0;
    cache.atlas.capture=()=>{
      count++;assert.ok(far.visible);assert.equal(van.visible,false);assert.equal(world.distantPass,true);
      assert.equal(renderer.shadowMap.enabled,false);
    };
    cache.update(renderer,world,new T.Vector3(0,6,0));world.shadowTime=.1;
    cache.update(renderer,world,new T.Vector3(.1,6,0));assert.equal(count,1);
    assert.ok(van.visible);assert.equal(alreadyHidden.visible,false);assert.ok(renderer.shadowMap.enabled);
    cache.atlas.capture=()=>{throw Error('interrupted photograph');};
    assert.throws(()=>cache.update(renderer,world,new T.Vector3(5,6,0)),/interrupted/);
    assert.equal(world.distantPass,false);assert.ok(van.visible);assert.ok(renderer.shadowMap.enabled);
    cache.dispose();
  }finally{hook.deregister();}
});

test('moving trails reuse GPU positions and reset their visible range after a gap',async()=>{
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,ctx,next){
    if(id==='three')return next(three.href,ctx);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),root).href,ctx);
    return next(id,ctx);
  }});
  try{
    const T=await import(three.href);
    const {DroneStreetScene}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const view={layer:new T.Group()};
    const item={track:{label:12,age:0,motion:'moving'},node:new T.Group(),materials:[],copies:new Map()};
    const sample=(x,time_s)=>{
      item.node.position.set(x,1,2);
      DroneStreetScene.prototype.trail.call(view,item,{time_s});
    };
    sample(2,0);sample(2.2,.1);
    const geometry=item.path.geometry,positions=geometry.getAttribute('position');
    sample(2.4,.2);
    assert.equal(item.path.geometry,geometry);
    assert.equal(geometry.getAttribute('position'),positions);
    assert.equal(geometry.drawRange.count,3);
    assert.ok(Math.abs(positions.getX(2)-2.4)<1e-6);
    assert.ok(geometry.boundingSphere.containsPoint(new T.Vector3(2,1,2)));
    sample(27,2);assert.equal(item.path.visible,false);
    sample(27.2,2.1);
    assert.equal(item.path.geometry,geometry);
    assert.equal(geometry.drawRange.count,2);
    assert.equal(positions.getX(0),27);
    item.path.geometry.dispose();
    item.path.material.dispose();
  }finally{hook.deregister();}
});

test('the map zoom buttons change the projection of a paused orthographic scene',async()=>{
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,ctx,next){
    if(id==='three')return next(three.href,ctx);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),root).href,ctx);
    return next(id,ctx);
  }});
  try{
    const T=await import(three.href);
    const {DroneStreetScene}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const camera=new T.OrthographicCamera(-20,20,15,-15,.1,200);
    const view=Object.assign(Object.create(DroneStreetScene.prototype),{camera,controls:{minZoom:.2,maxZoom:3},draw(){}});
    const left=()=>new T.Vector3(-5,0,-10).project(camera).x;
    const original=left();
    view.zoom(1.25);assert.ok(Math.abs(left()-original*1.25)<1e-9);
    view.zoom(.8);assert.ok(Math.abs(left()-original)<1e-9);
  }finally{hook.deregister();}
});

test('a wide-angle vehicle with a measured axis keeps its class mesh while its nose is unresolved',async()=>{
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,ctx,next){
    if(id==='three')return next(three.href,ctx);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),root).href,ctx);
    return next(id,ctx);
  }});
  try{
    const T=await import(three.href);
    const {DroneStreetScene}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    for(const label of [2,12]){
      const asset={model:new T.Group(),size:new T.Vector3(2,2,5)};
      const view={assets:new Map([[label,asset]]),travelVector:()=>{}};
      const track={id:19,label,kinematic:true,bodyWorld:[1,1,-6],axisDeg:38,bodyHeadingDeg:null,motion:'stationary'};
      const item={track,node:new T.Group(),axis:new T.Group(),front:new T.Group(),materials:[],copies:new Map(),time:1};
      DroneStreetScene.prototype.fit.call(view,item);
      assert.equal(item.model?.visible,true);
      assert.equal(item.axis.visible,false);
      assert.equal(item.front.visible,false);
      assert.equal(track.bodyHeadingDeg,null);
      const model=item.model;
      item.time+=1.2;item.track={...track,coasting:true,age:1.2};
      DroneStreetScene.prototype.fit.call(view,item);
      assert.equal(item.model,model);assert.equal(model.visible,true);
    }
  }finally{hook.deregister();}
});

test('opaque street bodies share a draw while heading, scale and individual fades are preserved',async()=>{
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,ctx,next){
    if(id==='three')return next(three.href,ctx);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),root).href,ctx);
    return next(id,ctx);
  }});
  try{
    const T=await import(three.href);
    const {StreetMeshBatches}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const layer=new T.Group(),batches=new StreetMeshBatches(layer);
    layer.position.set(120,0,-40);
    const camera=new T.OrthographicCamera(-30,30,25,-25,.1,60);
    camera.position.set(120,20,-40);camera.up.set(0,0,-1);camera.lookAt(120,0,-40);
    const source=new T.Mesh(new T.BoxGeometry(),new T.MeshStandardMaterial());
    const bodyOffset=new T.Matrix4().makeTranslation(-.12,.7,.08);
    const item=(x,heading,alpha,visible=true)=>{
      const node=new T.Group(),model=new T.Group(),mesh=source.clone();
      mesh.material=source.material.clone();
      mesh.material.opacity=alpha;
      node.position.set(x,0,3);node.rotation.y=heading;
      model.scale.set(2,1.5,4.4);model.visible=visible;
      mesh.position.setFromMatrixPosition(bodyOffset);
      layer.add(node);node.add(model);model.add(mesh);
      const result={node,model,mesh,alpha};
      batches.part(result,mesh,source,bodyOffset);
      return result;
    };
    const cars=[item(3,Math.PI/2,1),item(7,Math.PI,1),item(11,0,.52),item(13,0,1,false),item(115,0,1)];
    batches.draw(cars,camera,()=>{
      const draw=layer.children.find(node=>node.isInstancedMesh);
      assert.equal(draw.count,2);
      assert.equal(draw.material,source.material);
      const matrix=new T.Matrix4();
      cars.slice(0,2).forEach((car,i)=>{
        assert.equal(car.mesh.visible,false);
        draw.getMatrixAt(i,matrix);
        layer.updateMatrixWorld(true);
        const expected=layer.matrixWorld.clone().invert().multiply(car.mesh.matrixWorld);
        assert.ok(matrix.elements.every((value,k)=>Math.abs(value-expected.elements[k])<1e-6));
      });
      assert.ok(cars[2].mesh.visible);
      assert.equal(cars[2].mesh.material.opacity,.52);
      assert.equal(cars[3].model.visible,false);
    });
    assert.ok(cars[0].mesh.visible&&cars[1].mesh.visible);
    assert.ok(cars[4].mesh.visible);
    cars[1].alpha=.8;
    batches.draw(cars,camera,()=>assert.equal(layer.children.find(node=>node.isInstancedMesh).count,1));
    cars[1].alpha=1;
    assert.throws(()=>batches.draw(cars,camera,()=>{throw Error('interrupted draw');}),/interrupted draw/);
    assert.ok(cars[0].mesh.visible&&cars[1].mesh.visible);
    batches.dispose();
    assert.ok(layer.children.every(node=>!node.isInstancedMesh));
    cars.forEach(car=>car.mesh.material.dispose());
    source.geometry.dispose();source.material.dispose();
  }finally{hook.deregister();}
});

test('archived four-lens calibrated rays reconstruct a mixed street block in the same metric frame after a turn',()=>{
  const file='../../../../digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json';
  const {vertical_mounts,...rig}=JSON.parse(readFileSync(new URL(file,import.meta.url))).models.camera.reality_cameras;
  const side=176,projector=new MetricProjection(rig,side),tracker=new SpatialTracks();
  const street=[
    {label:5,p:[0,4,-15],size:[8,8,3]}, {label:8,p:[-2,2.2,-7.2],size:[.48,4.4,.48]},
    {label:2,p:[-5,.75,-5],size:[1.85,1.5,4.3]}, {label:11,p:[5,1.14,-7],size:[2.1,2.28,5.5]},
    {label:1,p:[1,.86,-4.5],size:[.58,1.72,.48]}
  ];
  function exposure(pose){
    const pixels=new Uint8Array(16*side*side),bands=new Uint8Array(pixels.length),colours=new Uint8Array(pixels.length);
    const h=pose.heading_deg*Math.PI/180,c=Math.cos(h),s=Math.sin(h);
    const rotate=([x,y,z])=>[c*x-s*z,y,s*x+c*z];
    for(let cam=0;cam<4;cam++){
      const lens=projector.lensGeometry(cam,pose),o=rotate(lens.origin);
      const origin=[o[0]+pose.east_m,o[1]+pose.height_m,o[2]-pose.north_m];
      for(let i=0;i<side*side;i++){
        const dir=lens.direction(i);if(!dir)continue;
        const ray=rotate(dir);let nearest=40,hit;
        for(const b of street){
          let lo=0,hi=40;
          for(let k=0;k<3;k++){
            const offset=b.p[k]-origin[k],extent=b.size[k]/2;
            if(Math.abs(ray[k])<1e-7){if(Math.abs(offset)>extent)hi=-1;continue;}
            const a=(offset-extent)/ray[k],z=(offset+extent)/ray[k];
            lo=Math.max(lo,Math.min(a,z));hi=Math.min(hi,Math.max(a,z));
          }
          if(hi>=lo&&lo>0&&lo<nearest){hit=b;nearest=lo;}
        }
        if(!hit)continue;
        const x=(cam%2)*side+i%side,y=Math.floor(cam/2)*side+Math.floor(i/side);
        const k=4*(y*side*2+x),code=Math.round(255*Math.log1p(nearest)/Math.log(129));
        pixels.set([hit.label,code,250,255],k);bands.set([code-1,code+1,0,255],k);
        colours.set([40*hit.label%255,74,143,255],k);
      }
    }
    return tracker.update(projector.observe(pixels,colours,pose,bands).objects,pose).filter(t=>t.age===0);
  }
  const seen=new Map();
  for(const [time_s,east_m,north_m,heading_deg] of [[0,0,0,0],[.6,.25,.2,33],[1.2,.5,.4,63]]){
    const rows=exposure({time_s,east_m,north_m,heading_deg,height_m:5,pitch_deg:0,roll_deg:0});
    for(const truth of street){
      const matches=rows.filter(t=>t.label===truth.label);
      assert.equal(matches.length,1,'one '+truth.label+' at '+time_s+' '+JSON.stringify(matches.map(t=>[t.world,t.cameras,t.shapeKind,t.dimensions])));
      const t=matches[0],gap=Math.hypot(...t.world.map((v,i)=>v-truth.p[i]));
      assert.ok(gap<(truth.label===5?2.5:1.8),'centre '+truth.label+' '+gap);
      if(seen.has(t.label))assert.equal(t.id,seen.get(t.label),'identity after camera turn '+t.label);
      seen.set(t.label,t.id);
    }
  }
});

test('two camera detections split a touching pedestrian mask; poor range remains a bearing observation',()=>{
  const side=80,mount={direction_frd:[1,0,0],image_up_frd:[0,0,-1],offset_frd_m:[.1,0,0]};
  const rig={mounts:Array(4).fill(mount),hfov_deg:196},projector=new MetricProjection(rig,side);
  const packed=new Uint8Array(16*side*side),interval=new Uint8Array(packed.length);
  const pose={height_m:3,pitch_deg:0,roll_deg:0};
  for(let y=33;y<=54;y++)for(let x=26;x<=45;x++){
    const k=4*(2*side*y+x);packed.set([1,95,245,255],k);interval.set([94,96,0,255],k);
  }
  const boxes=[[0,1,237,26*8,33*8,35*8,54*8],[0,1,231,36*8,33*8,46*8,54*8]];
  const count=scene=>scene.objects.filter(o=>o.label===1&&o.reliable).length;
  assert.equal(count(projector.observe(packed,packed,pose,interval)),1);
  const full=projector.observe(packed,packed,pose,interval,null,boxes);
  const street=new MetricProjection(rig,side).observe(packed,packed,pose,interval,null,boxes,false,null,null,undefined,true);
  assert.equal(count(full),2);
  assert.deepEqual(street.objects.filter(o=>o.label===1),full.objects.filter(o=>o.label===1));
  const empty=projector.observe(packed.fill(0),packed,pose,interval,null,boxes);
  assert.equal(count(empty),0);assert.equal(empty.bearingOnly.length,2);
  assert.ok(empty.bearingOnly.every(o=>Number.isFinite(o.bearing_deg)));
});

