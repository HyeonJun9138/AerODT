import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';

const files={bus:'city_bus',van:'delivery_van',bicycle:'city_bicycle'};
const wheelRadius={bus:.48,van:.352,bicycle:.351};
const assets='/visual-assets/environment/urban_photography/';
export async function loadTrafficModels(live=false){
  const loader=new GLTFLoader();
  const traffic=await Promise.all(Object.entries(files).map(async ([kind,file])=>
    [kind,(await loader.loadAsync(assets+file+(live&&(kind==='bus'||kind==='van')?'_traffic_lod':'')+'.glb')).scene]));
  const dog=await loader.loadAsync('/visual-assets/people/civilian/aerodt_dog_01/model.glb');
  dog.scene.animations=dog.animations;
  return new Map([...traffic,['dog',dog.scene]]);
}

export async function loadCampusPeople(){
  const loader=new GLTFLoader();
  return Promise.all(['ethan','mei','priya'].map(async name=>{
    const {scene,animations}=await loader.loadAsync(assets+'pedestrian_'+name+'.glb');
    scene.animations=animations;
    return scene;
  }));
}

export async function loadCampusChildren(loader){
  return Promise.all(['01','02','03'].map(async id=>{
    const {scene,animations}=await loader.loadAsync('/visual-assets/people/civilian/aerodt_child_'+id+'/model.glb');
    scene.animations=animations;
    return scene;
  }));
}

function figureMotion(figure,name,metresPerCycle){
  const node=cloneRig(figure),mixer=new T.AnimationMixer(node);
  const clip=T.AnimationClip.findByName(figure.animations,name);
  mixer.clipAction(clip).play();
  let last;
  return {node,mixer,advance(travel){
    if(travel!==last){mixer.setTime((travel/metresPerCycle%1)*clip.duration);last=travel;}
  }};
}

export function walkingPedestrian(figure){
  const motion=figureMotion(figure,'walk',figure.userData.walk_stride_m??.82);
  const node=new T.Group();motion.node.rotation.y=Math.PI;node.add(motion.node);
  return {...motion,node};
}

export function campusScooter(){
  const body=new T.Group();
  const frame=new T.MeshStandardMaterial({color:0x355556,metalness:.36,roughness:.42});
  const deck=new T.MeshStandardMaterial({color:0x23272a,roughness:.88});
  const tyre=new T.MeshStandardMaterial({color:0x272727,roughness:.9});
  const silver=new T.MeshStandardMaterial({color:0x939ea3,metalness:.7,roughness:.35});
  const part=(geometry,material,x,y,z)=>{
    const mesh=new T.Mesh(geometry,material);
    mesh.position.set(x,y,z);body.add(mesh);return mesh;
  };
  part(new T.BoxGeometry(.21,.064,.73),deck,0,.146,0);
  const stem=part(new T.CylinderGeometry(.018,.024,.94,12),frame,0,.62,-.414);
  stem.rotation.x=-.13;
  part(new T.BoxGeometry(.49,.025,.027),silver,0,1.09,-.48);
  for(const x of [-.221,.221])part(new T.BoxGeometry(.089,.037,.037),deck,x,1.09,-.48);
  const wheels=[];
  for(const z of [-.49,.477]){
    const wheel=part(new T.CylinderGeometry(.119,.119,.050,20).rotateZ(Math.PI/2),tyre,0,.118,z);
    const hub=new T.Mesh(new T.CylinderGeometry(.051,.051,.055,14).rotateZ(Math.PI/2),silver);
    wheel.add(hub);wheels.push(wheel);
  }
  return {body,wheels};
}

export function ridingScooter(figure){
  const {body,wheels}=campusScooter();
  const rider=walkingPedestrian(figure);
  rider.advance(.13);
  rider.node.position.set(0,.17,.092);
  body.add(rider.node);
  return {node:body,rider:rider.node,mixer:rider.mixer,
    advance(travel){for(const wheel of wheels)wheel.rotation.x=travel/.119;}};
}

export function flyingSparrow(figure){
  const motion=figureMotion(figure,'wingbeat',2*Math.PI),node=new T.Group();
  motion.node.rotation.set(.37,Math.PI,0,'YXZ');
  motion.node.position.y=-.077;node.add(motion.node);
  return {...motion,node};
}

function mountRider(model,figure){
  const distancePerTurn=2*Math.PI*wheelRadius.bicycle*2.6;
  const rider=figureMotion(figure,'pedal',distancePerTurn);model.add(rider.node);
  const crank=model.getObjectByName('cranks');
  const pedals=['pedal_L','pedal_R'].map(name=>model.getObjectByName(name));
  const kickstand=model.getObjectByName('kickstand');if(kickstand)kickstand.visible=false;
  return {figure:rider.node,mixer:rider.mixer,advance(travel){
    const angle=2*Math.PI*(travel/distancePerTurn%1);crank.rotation.x=angle;
    for(const pedal of pedals)pedal.rotation.x=-angle;
    rider.advance(travel);
  }};
}

export function movingTrafficModel(kind,prototype,figure){
  if(kind==='dog'){
    const motion=figureMotion(prototype,'walk',.46*1.20),node=new T.Group();
    motion.node.scale.setScalar(1.20);motion.node.rotation.y=Math.PI;node.add(motion.node);
    return {...motion,node};
  }
  const node=new T.Group(),model=prototype.clone(true);
  // The imported vehicles face +Z. The campus uses -Z for north.
  model.rotation.y=Math.PI;node.add(model);
  const axleNames=kind==='bicycle'?['wheel_F','wheel_R']:['wheel_FL','wheel_FR','wheel_RL','wheel_RR'];
  const wheels=axleNames.map(name=>{const wheel=model.getObjectByName(name);return [wheel,wheel.rotation.x];});
  const ride=kind==='bicycle'&&figure?mountRider(model,figure):null;
  return {node,mixer:ride?.mixer,rider:ride?.figure,advance(travel){
    for(const [wheel,rest] of wheels)wheel.rotation.x=rest+travel/wheelRadius[kind];
    ride?.advance(travel);
  }};
}
