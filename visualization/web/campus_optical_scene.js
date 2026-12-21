import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {CampusPhotoTiles} from './campus_photo_tiles.js';
import {CampusStreetSurvey} from './campus_street_survey.js';
import {CampusGroundDetail} from './campus_ground_detail.js';
import {CampusParkedCars,loadParkedCars,tintMaterial} from './campus_parked_cars.js';
import {CampusFoliage} from './campus_foliage.js';
import {artsTrees} from './konkuk_arts.js';
import {streetLampSites} from './campus_street_landmarks.js';
import {CampusWater} from './campus_water.js';
import {loadEngineeringStreet} from './campus_engineering_frontage.js';
import {flyingSparrow,loadCampusChildren,loadCampusPeople,loadTrafficModels,movingTrafficModel,ridingScooter,walkingPedestrian} from './campus_traffic_models.js';
import {airframeFile,lampColours,lampRadius,lightPair,lowerHeight,upperHeight} from './civil_aircraft_lights.js';
import {CampusPedestrianInstances} from './campus_pedestrian_instances.js';
import {CampusTerrainTrial} from './campus_terrain_trial.js';
import {CampusLandingPads} from './campus_landing_pads.js';

const assets='/visual-assets/environment/urban_photography/';
const movingCarModels=['original','sedan','hatchback','suv'];

// Windows and lamp lenses are drawn as glossy tinted glass, not through three's transmission. A window in sight made
// three draw that picture's whole scene a second time to see through it, and turn every double-sided pane to its back
// and choose its program again twice a picture: in flight on 2026-12-12 that was half of what the cameras cost (8.4 of
// 17.4 s in 30 s), and the page drew 22 pictures a second instead of 32. A window is darkened to what it looked like
// through the old glass: in the lens pictures the bus and van windows were about RGB 33/37/46 and the parked cars'
// 44/48/52 (2026-12-12). Lighter windows cost the detector vans (1.5 to 4 points). `glass=transmission` on the page's
// address keeps the old glass.
export function opaqueGlass(...sources){
  let count=0;
  eachMaterial(sources,material=>{
    if(!(material.transmission>0))return;
    count++;
    material.transmission=0;
    if(material.name==='glass'||material.name==='PaletteMaterial002'){
      material.color.multiplyScalar(material.name==='glass'?.2:.16);material.metalness=.1;material.roughness=.3;
    }else material.roughness=Math.max(material.roughness,.2);
  });
  return count;
}

// three draws a transparent double-sided material back then front, and marks it changed twice to do so at every
// draw, which makes it choose the material's program again each time: the 132 street lamp globes did that in every
// lens (2026-12-12). They are thin glass; drawn in one pass they look the same.
export function singlePassGlass(...sources){
  let count=0;
  eachMaterial(sources,material=>{
    if(!material.transparent||material.side!==T.DoubleSide||material.forceSinglePass)return;
    count++;
    material.forceSinglePass=true;
  });
  return count;
}

// Every material of the scenes given (Object3D, or Maps and arrays of them), each once.
function eachMaterial(sources,visit){
  const seen=new Set();
  const finish=node=>{
    for(const material of [].concat(node.material??[])){
      if(!material||seen.has(material))continue;
      seen.add(material);
      visit(material);
    }
  };
  const walk=value=>{
    if(value?.isObject3D)value.traverse(finish);
    else if(value instanceof Map)for(const item of value.values())walk(item);
    else if(Array.isArray(value))for(const item of value)walk(item);
  };
  for(const source of sources)walk(source);
}
// An actor keeps the look its name gives it.
const actorSeed=id=>Array.from(id).reduce((acc,c)=>(Math.imul(acc,31)+c.charCodeAt(0))>>>0,7);
const movingPaint=[0x982f2b,0xe4e1d8,0x2d3e4c,0xb8bfc2,0x235889,0x2c584a,0x9a6b36,0x262c36];
// How many updates of the scene a model is left alone before another of its look may take it (reuseActor). The
// cameras, the flight picture and the operator's picture each update it, together some 50 times a second.
const IDLE_UPDATES=60;

// Submit each rigid part once for all identical meshes. Hardware instancing also
// combines draws on browsers where WEBGL_multi_draw is unavailable.
class CampusTrafficBatches {
  constructor(scene){this.scene=scene;this.groups=new Map();}
  attach(root){
    const entries=[];
    root.traverse(part=>{
      if(!part.isMesh)return;
      const g=part.geometry,m=part.material;
      const key=[g.id,m.id,part.castShadow,part.receiveShadow,part.renderOrder].join('/');
      let group=this.groups.get(key);
      if(!group){
        group={part,entries:[],mesh:null,capacity:0};
        this.groups.set(key,group);
      }
      const entry={part,visible:false,key};
      group.entries.push(entry);entries.push(entry);
    });
    return entries;
  }
  update(actor,shown){
    if(shown)actor.node.updateMatrixWorld(true);
    for(const entry of actor.batched)entry.visible=shown&&entry.part.visible;
  }
  // An actor drawn again for a new name (reuseActor) takes the last places, as a new one would: its instances are
  // drawn in that order, and the see-through parts (windows) of two vehicles one behind the other blend in it.
  renew(actor){
    for(const entry of actor.batched){
      const entries=this.groups.get(entry.key).entries;
      entries.splice(entries.indexOf(entry),1);entries.push(entry);
    }
  }
  flush(){
    for(const group of this.groups.values()){
      let count=0;
      for(const entry of group.entries)if(entry.visible)count++;
      if(!count){if(group.mesh)group.mesh.visible=false;continue;}
      if(count>group.capacity){
        group.mesh?.removeFromParent();group.mesh?.dispose();
        const part=group.part;
        group.capacity=Math.max(4,2**Math.ceil(Math.log2(count)));
        const mesh=new T.InstancedMesh(part.geometry,part.material,group.capacity);
        mesh.castShadow=part.castShadow;mesh.receiveShadow=part.receiveShadow;mesh.renderOrder=part.renderOrder;
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        this.scene.add(mesh);group.mesh=mesh;
      }
      const mesh=group.mesh;
      let index=0;
      for(const entry of group.entries)if(entry.visible)mesh.setMatrixAt(index++,entry.part.matrixWorld);
      mesh.count=count;mesh.visible=true;
      mesh.computeBoundingSphere();mesh.instanceMatrix.needsUpdate=true;
    }
  }
  dispose(){for(const {mesh} of this.groups.values()){mesh?.removeFromParent();mesh?.dispose();}}
}

// Directions of peak luminance in the three source HDR panoramas in Three's equirectangular frame.
const skyLights={
  day:{direction:[.553042,.743008,.376940],sun:2.05,shadow:.46,color:0xffefd6},
  overcast:{direction:[.756606,.082740,.648615],sun:.48,shadow:.15,color:0xfff2dc},
  dusk:{direction:[.824386,.210112,.525587],sun:.62,shadow:.22,color:0xffc8a9},
};

export class CampusOpticalScene {
  static async create(site,course,condition,{captureBuildingIds=false,captureLampIds=false,liveTraffic=false}={}) {
    const loader=new T.TextureLoader(),gltf=new GLTFLoader();
    const [people,sky,canopy,treeMeta,car,lamp,road,soil,tree,traffic,bird,parkingModels,surveyData,paving,street]=await Promise.all([
      loadCampusPeople(),loader.loadAsync(assets+'sky_'+condition+'.webp'),loader.loadAsync(assets+'tree_views.webp'),
      fetch(assets+'tree_views.json').then(r=>{if(!r.ok)throw Error('Tree asset unavailable');return r.json();}),
      gltf.loadAsync(assets+(liveTraffic?'passenger_car_traffic_lod.glb':'passenger_car.glb')),gltf.loadAsync(assets+'street_lamp.glb'),
      loader.loadAsync(assets+'road_detail.webp'),loader.loadAsync(assets+'soil_detail.webp'),
      gltf.loadAsync(assets+'street_tree.glb'),loadTrafficModels(liveTraffic),gltf.loadAsync(assets+'sparrow.glb'),
      loadParkedCars(gltf,assets),fetch(assets+'campus_street_survey.json').then(r=>{
        if(!r.ok)throw Error('Campus street survey unavailable');return r.json();
      }),loader.loadAsync(assets+'sanghuh_paving.webp'),loadEngineeringStreet().catch(()=>null),
    ]);
    bird.scene.animations=bird.animations;
    const distantLamp=liveTraffic?(await gltf.loadAsync(assets+'street_lamp_traffic_lod.glb')).scene:null;
    const world=new CampusOpticalScene(site,course,condition,people,sky,canopy,treeMeta,car.scene,lamp.scene,tree.scene,traffic,bird.scene,distantLamp,captureLampIds);
    // `ground=photo` on the page's address keeps the ground as the aerial photograph alone, for comparison.
    const ground=new URLSearchParams(globalThis.location?.search??'').get('ground')==='photo'?null
      :await CampusGroundDetail.open(assets,loader).catch(()=>null);
    world.detail={road,soil,paving,sky,street,ground,captureBuildingIds,livePhotography:liveTraffic&&world.lakeside};
    paving.colorSpace=T.SRGBColorSpace;
    paving.wrapS=paving.wrapT=T.MirroredRepeatWrapping;
    paving.anisotropy=8;
    world.parkingModels=parkingModels;
    for(const map of [road,soil]){map.wrapS=map.wrapT=T.RepeatWrapping;map.anisotropy=8;}
    try{
      const survey=new CampusStreetSurvey(surveyData);
      world.photos=await CampusPhotoTiles.open(world.scene,site,course,world.detail,survey);
      if(course.landing?.pads?.length){
        world.landingPads=new CampusLandingPads(course.landing.pads,world.photos.launchElevation??0);
        world.scene.add(world.landingPads.group);
      }
      world.parking=new CampusParkedCars(survey,world.photos.frame,parkingModels,world.shadowShape,world.shadowMaterial);
      world.scene.add(world.parking.group);
      if(course.traffic_profile||course.id==='campus_loop'){
        world.crowdIndices=await fetch(assets+'pedestrian_distance_indices.json').then(r=>r.ok?r.json():null).catch(()=>null);
        const types=[airframeFile(1),airframeFile(2)];
        world.airframes=new Map(await Promise.all(types.map(async file=>[file,
          (await gltf.loadAsync('/visual-assets/aircraft/civilian/'+file+(liveTraffic?'/model_traffic_lod.glb':'/model.glb'))).scene])));
        world.lampSphere=new T.SphereGeometry(lampRadius,14,10);
        world.signalMaterials=lampColours.map(color=>new T.MeshBasicMaterial({color,toneMapped:false}));
        if(world.lakeside){
          const [gull,children]=await Promise.all([gltf.loadAsync('/visual-assets/aircraft/civilian/poly_flying_gull/model.glb'),loadCampusChildren(gltf)]);
          world.gull=gull.scene;world.children=children;
        }
      }
      if(new URLSearchParams(globalThis.location?.search??'').get('glass')!=='transmission'){
        world.glassFinished=opaqueGlass(car.scene,lamp.scene,distantLamp,traffic,parkingModels,world.airframes,world.gull,world.children,world.parking?.group);
      }
      world.singlePassGlass=singlePassGlass(world.scene,car.scene,lamp.scene,distantLamp,traffic,parkingModels,world.airframes);
      return world;
    }
    catch(error){world.dispose();throw error;}
  }

  constructor(site,course,condition,people,sky,canopy,treeMeta,car,lamp,tree,traffic,bird,distantLamp=null,captureLampIds=false) {
    this.lakeside=course.traffic_profile==='lakeside';
    // `shadows=consistent` on the page's address: followShadows.
    this.consistentShadows=new URLSearchParams(globalThis.location?.search??'').get('shadows')==='consistent';
    this.people=people;this.bird=bird;this.actors=new Map();this.carPaints=new Map();
    this.traffic=traffic;
    this.visibilityRangeM=2200;
    this.scene=new T.Scene();this.sky=sky;this.canopy=canopy;this.car=car;this.lamp=lamp;
    sky.mapping=T.EquirectangularReflectionMapping;sky.colorSpace=T.SRGBColorSpace;
    this.scene.background=sky;this.scene.environment=sky;this.scene.environmentIntensity=.67;
    this.scene.fog=new T.FogExp2(condition==='dusk'?0xbba6a3:0xcbd7da,condition==='overcast'?.0017:.0007);
    this.scene.add(new T.HemisphereLight(condition==='dusk'?0xffd6bc:0xfff6e6,0x889780,1.35));
    this.setDaylight(skyLights[condition]??skyLights.day);
    this.tree=tree;
    this.foliage=new CampusFoliage([...site.trees,...(this.lakeside?site.observation_trees??[]:[]),...artsTrees],
      course.launch_ne_m,canopy,treeMeta,tree);this.scene.add(this.foliage.group);
    for(const {mesh} of this.foliage.parts)mesh.castShadow=true;
    const daylight=skyLights[condition]??skyLights.day;
    this.water=new CampusWater(site.water,course.launch_ne_m,sky,
      {direction:daylight.direction,color:daylight.color,strength:daylight.sun/skyLights.day.sun});
    // The lake reflects what stands. Road users, fliers and parked cars are left out of its probe: too small to see
    // in a 256-texel cube, they would stand still in it for 30 m of flight, and a windscreen in any face made three
    // draw that face's scene twice (the transmission pass: 1.5 s of the first frame's 3.1 s on 2026-12-12).
    this.water.leaveOut=()=>[this.parking?.group,
      ...[...(this.rigidTraffic?.groups.values()??[])].map(group=>group.mesh),
      ...[...(this.crowd?.batches.values()??[])].flatMap(batch=>batch.meshes??[]),
      ...[...this.actors.values()].filter(actor=>!actor.batched).map(actor=>actor.node)].filter(Boolean);
    this.scene.add(this.water.group);
    const box=new T.Box3().setFromObject(car,true),size=box.getSize(new T.Vector3()),c=box.getCenter(new T.Vector3());
    this.carScale=4.56/Math.max(size.z,size.x);car.position.set(-c.x,-box.min.y,-c.z);
    this.distantLamp=distantLamp;this.addLamps(site,course.launch_ne_m,captureLampIds);
    const mask=document.createElement('canvas');mask.width=mask.height=64;
    const ctx=mask.getContext('2d'),grad=ctx.createRadialGradient(32,32,0,32,32,32);
    grad.addColorStop(0,'rgba(10,14,15,.72)');grad.addColorStop(.6,'rgba(10,14,15,.37)');grad.addColorStop(1,'rgba(10,14,15,0)');
    ctx.fillStyle=grad;ctx.fillRect(0,0,64,64);
    this.shadowMap=new T.CanvasTexture(mask);this.shadowShape=new T.PlaneGeometry(1,1);this.shadowShape.rotateX(-Math.PI/2);
    this.shadowMaterial=new T.MeshBasicMaterial({map:this.shadowMap,opacity:.42,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1});
  }

  showTerrainTrial(on){
    if(on&&!this.terrainTrial)this.terrainTrial=new CampusTerrainTrial(this);
    if(this.terrainTrial)this.terrainTrial.group.visible=on;
  }
  batchMovingTraffic(){if(this.lakeside)this.rigidTraffic??=new CampusTrafficBatches(this.scene);}
  setDaylight({direction,sun,shadow,color}){
    this.sun=new T.DirectionalLight(color,sun);
    this.sunDirection=new T.Vector3(...direction).normalize();
    this.sun.castShadow=true;
    const shadowSize=this.lakeside?1024:2048;
    this.sun.shadow.mapSize.set(shadowSize,shadowSize);
    const camera=this.sun.shadow.camera;
    Object.assign(camera,{left:-42,right:42,top:42,bottom:-42,near:1,far:200});
    camera.updateProjectionMatrix();this.sun.shadow.bias=-.00012;this.sun.shadow.normalBias=.016;
    this.shadowRight=new T.Vector3(this.sunDirection.z,0,-this.sunDirection.x).normalize();
    this.shadowUp=new T.Vector3().crossVectors(this.sunDirection,this.shadowRight);
    // Only the moving shadows are layered on the photographed ground, which retains its own illumination.
    const receiver=new T.Mesh(new T.PlaneGeometry(146,146),new T.ShadowMaterial({
      color:0x182536,opacity:shadow,depthWrite:false,
    }));
    receiver.rotation.x=-Math.PI/2;receiver.receiveShadow=true;
    this.groundShadow=receiver;
    this.scene.add(this.sun,this.sun.target,receiver);
    const rendered=new WeakMap();
    this.hasCameraShadow=renderer=>{
      const before=rendered.get(renderer);
      if(!before||before.tiles!==this.photos?.revision||before.foliage!==this.foliage?.selection)return false;
      if(this.lakeside)return Math.abs(before.time-this.shadowTime)<.14&&
        Math.hypot(before.north-this.shadowNorth,before.east-this.shadowEast)<.85&&Math.abs(before.height-this.parkingHeight)<.5;
      return before.time===this.shadowTime&&before.north===this.shadowNorth&&before.east===this.shadowEast&&before.height===this.parkingHeight;
    };
    this.scene.onBeforeRender=(renderer,scene,camera,target)=>{
      if(this.distantPass)return;
      if(this.consistentShadows&&!target&&!this.warming)this.followShadows(renderer);
      this.parking?.update(this.photos,this.shadowNorth,this.shadowEast,this.parkingHeight??0);
      if(this.packed||renderer===this.liveCameraRenderer||renderer===this.liveObserverRenderer)return;
      if(this.hasCameraShadow(renderer)){
        // The chase view can change the shared light matrix between two lenses.
        // Restore that matrix while reusing this renderer's own depth texture.
        if(this.lastShadowRenderer!==renderer)this.sun.shadow.matrix.copy(rendered.get(renderer).matrix);
        this.lastShadowRenderer=renderer;
        return;
      }
      renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;
      renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true;
      // The next face or the other WebGL context can reuse the actual light-space transform for this texture.
      this.sun.shadow.updateMatrices(this.sun);
      const matrix=rendered.get(renderer)?.matrix??new T.Matrix4();
      rendered.set(renderer,{time:this.shadowTime,north:this.shadowNorth,east:this.shadowEast,height:this.parkingHeight,
        tiles:this.photos?.revision,foliage:this.foliage?.selection,matrix:matrix.copy(this.sun.shadow.matrix)});
      this.lastShadowRenderer=renderer;
    };
    this.updateSun(0,0,0);
  }

  updateSun(north,east,time){
    if(this.shadowNorth===north&&this.shadowEast===east&&this.shadowTime===time)return;
    this.shadowNorth=north;this.shadowEast=east;this.shadowTime=time;
    const at=this.sun.target.position.set(east,0,-north);
    // Stabilise the sun's projection on whole shadow texels as the drone moves.
    const texel=84/this.sun.shadow.mapSize.x;
    for(const axis of [this.shadowRight,this.shadowUp]){
      const projected=at.dot(axis);
      at.addScaledVector(axis,Math.round(projected/texel)*texel-projected);
    }
    this.sun.position.copy(at).addScaledVector(this.sunDirection,95);
    this.groundShadow.position.set(east,-.018,-north);
  }

  addLamps(site,[n0,e0],captureIds) {
    const tiles=new Map(),temp=new T.Object3D(),span=64;
    for(const [ordinal,{n,e,yaw}] of streetLampSites(site.paths).entries()){
      const x=e-e0,z=n0-n,cx=Math.floor(x/span),cz=Math.floor(z/span),key=cx+'/'+cz;
      if(!tiles.has(key))tiles.set(key,{x:(cx+.5)*span,z:(cz+.5)*span,poses:[],ordinals:[]});
      const tile=tiles.get(key);temp.position.set(x-tile.x,.06,z-tile.z);temp.rotation.y=yaw;
      temp.updateMatrix();tile.poses.push(temp.matrix.clone());
      if(captureIds)tile.ordinals.push(ordinal);
    }
    this.lamps=[];
    this.lampCells=[];
    for(const source of [this.lamp,this.distantLamp])source?.updateMatrixWorld(true);
    for(const tile of tiles.values()){
      const group=new T.LOD();group.position.set(tile.x,0,tile.z);
      for(const source of [this.lamp,this.distantLamp]){
        if(!source)continue;
        const level=new T.Group(),pose=new T.Matrix4();
        source.traverse(part=>{
          if(!part.isMesh)return;
          const geometry=captureIds?part.geometry.clone():part.geometry;
          if(captureIds)geometry.setAttribute('lampTag',new T.InstancedBufferAttribute(Float32Array.from(tile.ordinals),1));
          const batch=new T.InstancedMesh(geometry,part.material,tile.poses.length);
          tile.poses.forEach((matrix,i)=>batch.setMatrixAt(i,pose.multiplyMatrices(matrix,part.matrixWorld)));
          batch.castShadow=true;batch.computeBoundingSphere();level.add(batch);this.lamps.push(batch);
        });
        group.addLevel(level,source===this.lamp?0:82,.12);
      }
      this.scene.add(group);this.lampCells.push(group);
    }
  }

  distantScenery(eye){
    this.fixedBounds??=new WeakMap();
    const visible=new Set();
    const candidates=[...this.photos.loaded.values(),...this.lampCells,this.photos.monument];
    for(const object of candidates){
      if(!object?.visible)continue;
      let bounds=this.fixedBounds.get(object);
      if(!bounds){
        bounds=this.photos.cameraBounds.get(object)??new T.Box3().setFromObject(object);
        this.fixedBounds.set(object,bounds);
      }
      if(bounds.distanceToPoint(eye)>24)visible.add(object);
    }
    return visible;
  }

  reuseExposurePose(skeleton){
    const seen=this.liveSkeletons??=new WeakSet();
    if(seen.has(skeleton))return;
    seen.add(skeleton);
    const update=skeleton.update.bind(skeleton);
    let frame=-1;
    skeleton.update=()=>{
      // Three requests a bone-texture update per render. All six live lenses
      // read the joint transforms set by the same call to this world's update.
      if(this.liveCameraRenderer&&frame===this.actorFrame)return;
      update();
      frame=this.liveCameraRenderer?this.actorFrame:-1;
    };
  }

  // What an actor is drawn with: actors alike in this share their models, materials and shader programs.
  actorModel(sample){
    const seed=actorSeed(sample.id),variant=seed%4,flier=sample.kind==='drone'||sample.kind==='bird';
    const look=sample.id.startsWith('crowd-')?'crowd':flier?'':sample.kind==='child'?seed%this.children.length:
      sample.kind==='car'?(this.lakeside?movingCarModels[variant]:'original'):variant%this.people.length;
    return [sample.kind,sample.species??'',sample.kind==='drone'?airframeFile(sample.marker_id):'',look].join('/');
  }

  // One of every model a road user or flier can be drawn with, to be drawn once before a flight (the reality
  // view's warmUp). Most of them are not in the street yet when a flight begins: the first car turns up half a
  // minute in. The caller places them; they are never in a flight's own list, so they are not seen again.
  warmSamples(){
    const rows=[],seen=new Set();
    const add=(kind,count,extra={})=>{
      for(let i=0,found=0;i<64&&found<count;i++){
        const sample={id:'warm-'+kind+'-'+(extra.species??extra.marker_id??'')+'-'+i,kind,height_m:0,heading_deg:0,travel_m:0,phase_rad:0,...extra};
        const model=this.actorModel(sample);
        if(seen.has(model))continue;
        seen.add(model);rows.push(sample);found++;
      }
    };
    const riders=this.people.length;
    add('person',riders);add('scooter',riders);add('child',this.children?.length??0);
    add('car',this.lakeside?movingCarModels.length:1);
    for(const kind of this.traffic.keys())add(kind,riders);
    for(const marker_id of [1,2])add('drone',1,{marker_id});
    add('bird',1);
    for(const species of ['crow','pigeon',...(this.gull?['gull']:[])])add('bird',1,{species});
    // A walking group's figure follows its id (four kinds) and its detail the range (near or past 38 m): one of each,
    // near and far (`far`, placed beyond that range by the reality view's warm-up).
    for(let i=0;i<8;i++)rows.push({id:'crowd-warm-'+i,kind:'person',height_m:0,heading_deg:0,travel_m:0,phase_rad:0,far:i>=4});
    return rows;
  }

  // Draws through `draw` with everything there is in view: one parked car of every model beside the aircraft, and
  // all that stands in the scene, in the camera's sight or out of it. The reality view's warm-up draws like this
  // once and throws the picture away; the shader programs it took are kept.
  drawEverything(state,draw){
    const restoreParking=this.parking?.warm(new T.Matrix4().makeTranslation(state.east_m+5,0,-state.north_m-5));
    const unculled=[];
    this.scene.traverseVisible(object=>{
      if(object.isMesh&&object.frustumCulled){object.frustumCulled=false;unculled.push(object);}
    });
    this.warming=true;
    try{draw();}
    finally{
      this.warming=false;
      for(const object of unculled)object.frustumCulled=true;
      restoreParking?.();
    }
  }

  makeActor(sample) {
    const seed=actorSeed(sample.id);
    const variant=seed%4;
    let node,mixer,advance,rider;
    if(sample.kind==='person'){
      ({node,mixer,advance}=walkingPedestrian(this.people[variant%this.people.length]));
    }else if(sample.kind==='child'){
      ({node,mixer,advance}=walkingPedestrian(this.children[seed%this.children.length]));
    }else if(sample.kind==='scooter'){
      ({node,mixer,rider,advance}=ridingScooter(this.people[variant%this.people.length]));
    }else if(sample.kind==='car'){
      node=new T.Group();
      const type=this.lakeside?movingCarModels[variant]:'original';
      const body=(type==='original'?this.car:this.parkingModels.get(type+'_far')).clone(true);
      const paint=movingPaint[Math.floor(seed/11)%movingPaint.length];
      if(type==='original'){body.scale.setScalar(this.carScale);body.position.multiplyScalar(this.carScale);}
      body.traverse(part=>{
        if(!part.isMesh||Array.isArray(part.material)||!/^paint(?:$|_| )/i.test(part.material.name))return;
        const key=part.material.id+'/'+paint;
        if(!this.carPaints.has(key)){
          const material=tintMaterial(part.material);material.color.setHex(paint);this.carPaints.set(key,material);
        }
        part.material=this.carPaints.get(key);
      });
      node.add(body);
    }else if(this.traffic.has(sample.kind)){
      ({node,mixer,advance,rider}=movingTrafficModel(sample.kind,this.traffic.get(sample.kind),this.people[variant%this.people.length]));
    }else if(sample.kind==='drone'){
      node=new T.Group();
      const aircraft=this.airframes.get(airframeFile(sample.marker_id)).clone(true);
      aircraft.rotation.y=Math.PI;node.add(aircraft);
      const pair=lightPair(sample.marker_id);
      for(const [i,h] of [upperHeight,lowerHeight].entries()){
        const lamp=new T.Mesh(this.lampSphere,this.signalMaterials[pair[i]]);lamp.position.y=h;node.add(lamp);
      }
      const rotors=[];
      aircraft.traverse(part=>{if(part.name.startsWith('DRONE_ROTOR_'))rotors.push(part);});
      advance=phase=>rotors.forEach((r,i)=>{r.rotation.y=(i%2?-1:1)*phase;});
    }else if(sample.species==='gull'){
      node=new T.Group();
      const gull=this.gull.clone(true);
      gull.rotation.set(.17,Math.PI/2,0,'YXZ');node.add(gull);
    }else if(sample.kind==='bird'){
      ({node,mixer,advance}=flyingSparrow(this.bird));
      if(sample.species==='crow'||sample.species==='pigeon'){
        const crow=sample.species==='crow',tint=crow?0x535661:0xa5a8c5;
        node.scale.set(crow?1.87:1.55,crow?1.64:1.28,crow?1.32:1.44);
        node.traverse(part=>{
          if(!part.isMesh||Array.isArray(part.material))return;
          const key=sample.species+'/'+part.material.id;
          if(!this.carPaints.has(key)){
            const m=part.material.clone();m.color.multiply(new T.Color(tint));this.carPaints.set(key,m);
          }
          part.material=this.carPaints.get(key);
        });
      }
    }else throw Error('Unknown campus actor '+sample.kind);
    node.traverse(part=>{
      if(!part.isMesh)return;
      if(this.rigidTraffic&&part.isSkinnedMesh)this.reuseExposurePose(part.skeleton);
      const materials=[].concat(part.material);
      part.castShadow=materials.some(m=>!m.transparent||m.alphaTest>0||m.opacity>=.98);
      part.receiveShadow=true;
    });
    if(sample.kind!=='bird'&&sample.kind!=='drone'){
      const dims={car:[2.25,4.9],van:[2.45,6.1],bus:[3.05,12.5],person:[.62,.6],child:[.51,.49],
        dog:[.43,.90],bicycle:[.65,1.9],scooter:[.52,1.18]}[sample.kind];
      const shadow=new T.Mesh(this.shadowShape,this.shadowMaterial);
      shadow.scale.set(dims[0],1,dims[1]);shadow.position.y=.004;node.add(shadow);
    }
    const bounds=new T.Box3().setFromObject(node).getBoundingSphere(new T.Sphere());
    bounds.radius=1.35*bounds.radius+1; // cover the full wing, limb and wheel animation
    const actor={node,mixer,advance,rider,bounds,id:sample.id,look:this.actorLook(sample),kind:sample.kind,
      species:sample.species,marker:sample.marker_id};
    this.actors.set(sample.id,actor);
    if(this.rigidTraffic&&(['car','van','bus','drone'].includes(sample.kind)||sample.species==='gull')){
      actor.batched=this.rigidTraffic.attach(node);
    }else this.scene.add(node);
    return actor;
  }

  // Everything makeActor takes from a sample's name and kind to make its model: two samples of one look are drawn
  // alike (their pose and place are set at every picture, `update`). Null for a kind it does not make.
  actorLook(sample){
    const seed=actorSeed(sample.id),variant=seed%4,kind=sample.kind;
    if(kind==='person'||kind==='scooter')return kind+'/'+variant%this.people.length;
    if(kind==='child')return kind+'/'+seed%this.children.length;
    if(kind==='car')return kind+'/'+(this.lakeside?movingCarModels[variant]:'original')+'/'+Math.floor(seed/11)%movingPaint.length;
    if(this.traffic.has(kind))return kind+'/'+(kind==='bicycle'?variant%this.people.length:'');
    if(kind==='drone')return kind+'/'+airframeFile(sample.marker_id)+'/'+lightPair(sample.marker_id).join(',');
    if(sample.species==='gull')return 'gull';
    if(kind==='bird')return kind+'/'+(sample.species??'');
    return null;
  }

  // A sample not seen before is drawn with a model of its look that no picture has drawn for a while (a road user
  // gone from the street, a track the aircraft lost), instead of one made anew. Made anew, the models only gathered:
  // 28 s into the lakeside flight with the photograph on, 328 of them, 282 hidden (2026-12-13), and making one took
  // most of the scene's update for the operator's picture. A model in use by the cameras' world or by the
  // reconstruction is drawn every few updates: `IDLE_UPDATES` keeps it to its own.
  reuseActor(sample){
    const look=this.actorLook(sample);
    if(look===null)return null;
    for(const actor of this.actors.values()){
      if(actor.look!==look||!(this.actorFrame-(actor.frame??-Infinity)>IDLE_UPDATES))continue;
      this.actors.delete(actor.id);actor.id=sample.id;this.actors.set(sample.id,actor);
      Object.assign(actor,{kind:sample.kind,species:sample.species,marker:sample.marker_id});
      if(actor.batched)this.rigidTraffic.renew(actor);
      return actor;
    }
    return null;
  }

  // The model a sample is drawn with: its own; else, a track seen before as another kind (the reconstruction's
  // recognition changes its mind: 3 to 6 of its 75 to 80 road users were drawn as what they were first taken for, a
  // van as a car, a bicycle as a scooter, 2026-12-13), one of its present look, the earlier one left to wait for a
  // sample of its own look; else one not drawn for a while (reuseActor); else a new one.
  actorFor(sample){
    let actor=this.actors.get(sample.id);
    if(actor&&(actor.kind!==sample.kind||actor.species!==sample.species||actor.marker!==sample.marker_id)){
      if(actor.look===this.actorLook(sample))Object.assign(actor,{kind:sample.kind,species:sample.species,marker:sample.marker_id});
      else{
        this.actors.delete(actor.id);actor.id='~'+(this.retired=(this.retired??0)+1);this.actors.set(actor.id,actor);
        actor=null;
      }
    }
    return actor??this.reuseActor(sample)??this.makeActor(sample);
  }

  // three chooses a material's program again only for what it watches (the lights, fog, instancing, skinning), not
  // when a renderer's shadow map is turned off or on. The live cameras, the live flight picture and the operator's
  // picture turn it off for their pictures (drone_urban_world.js captureMounts, urban_flight.js), and a material
  // went on with the program it last chose: in a live lakeside flight 245 to 263 of some 640 materials shown still
  // read the sun's shadow map, last drawn at the flight's start or for a face of the lake's probe, and the same
  // state came out a little differently by what had been drawn before it (2026-12-13, tools/state_probe.py: with
  // every program chosen again for each picture the differences were none).
  // With `shadows=consistent` on the page's address every material chooses again when the cameras go from
  // pictures with the sun's shadows to pictures without, or back: at take-off and at landing. The flight picture
  // and the operator's picture follow the cameras. Not on unless asked for: it changes what the detector is shown
  // (no shadow of the flight's start is left on a wall or a car), and that has not been scored.
  followShadows(renderer){
    const live=renderer===this.liveCameraRenderer;
    if(!live&&renderer===this.liveObserverRenderer)return;
    if(this.programShadows===!live)return;
    this.programShadows=!live;
    this.scene.traverse(object=>{for(const material of [].concat(object.material??[]))material.needsUpdate=true;});
  }

  hideEmptyBatch(mesh,frustum,hidden){
    if(!mesh?.visible||!mesh.count||!mesh.frustumCulled||!frustum.intersectsObject(mesh))return;
    const cache=this.instanceBounds??=new WeakMap();
    let bounds=cache.get(mesh);
    if(!bounds){bounds={world:new T.Matrix4(),spheres:[]};cache.set(mesh,bounds);}
    if(bounds.version!==mesh.instanceMatrix.version||bounds.spheres.length!==mesh.count||!bounds.world.equals(mesh.matrixWorld)){
      const matrix=this.instanceTransform??=new T.Matrix4();
      if(!mesh.geometry.boundingSphere)mesh.geometry.computeBoundingSphere();
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,matrix);matrix.premultiply(mesh.matrixWorld);
        (bounds.spheres[i]??=new T.Sphere()).copy(mesh.geometry.boundingSphere).applyMatrix4(matrix);
      }
      bounds.spheres.length=mesh.count;bounds.version=mesh.instanceMatrix.version;
      bounds.world.copy(mesh.matrixWorld);
    }
    // A car park's combined sphere can cover an empty lens and trigger a full glass transmission pass.
    for(const sphere of bounds.spheres)if(frustum.intersectsSphere(sphere))return;
    mesh.visible=false;hidden.push(mesh);
  }

  renderCameraFace(renderer,camera){
    // The first face builds a complete shadow map, including off-camera casters.
    const live=renderer===this.liveCameraRenderer||renderer===this.liveObserverRenderer;
    if(!live&&!this.hasCameraShadow(renderer)){
      renderer.render(this.scene,camera);return;
    }
    const clip=this.faceMatrix??=new T.Matrix4(),frustum=this.faceFrustum??=new T.Frustum();
    const sphere=this.faceSphere??=new T.Sphere(),hidden=[];
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse),renderer.coordinateSystem);
    try{
      if(live&&!this.distantPass){
        this.parking?.update(this.photos,this.shadowNorth,this.shadowEast,this.parkingHeight??0);
        if(this.parking?.group.visible)for(const mesh of this.parking.batches)this.hideEmptyBatch(mesh,frustum,hidden);
        if(this.rigidTraffic)for(const {mesh} of this.rigidTraffic.groups.values())this.hideEmptyBatch(mesh,frustum,hidden);
        if(this.crowd)for(const {meshes} of this.crowd.batches.values())for(const mesh of meshes)this.hideEmptyBatch(mesh,frustum,hidden);
        if(this.foliage)for(const {mesh} of this.foliage.parts)this.hideEmptyBatch(mesh,frustum,hidden);
      }
      for(const [tile,box] of this.photos.cameraBounds){
        if(!this.warming&&tile.visible&&!frustum.intersectsBox(box)){hidden.push(tile);tile.visible=false;}
      }
      for(const {node,bounds,batched} of this.actors.values()){
        if(batched||this.warming)continue;
        if(node.visible&&!frustum.intersectsSphere(sphere.copy(bounds).applyMatrix4(node.matrixWorld))){
          hidden.push(node);node.visible=false;
        }
      }
      renderer.render(this.scene,camera);
    }finally{for(const node of hidden)node.visible=true;}
  }

  update(t,state) {
    if(state)this.parkingHeight=state.altitude_m;
    if(state)this.updateSun(state.north_m,state.east_m,t);
    if(state&&this.photos)void this.photos.focus(state.north_m,state.east_m);
    if(state)this.foliage.update(state.north_m,state.east_m,state.altitude_m);
    let actors=state?.urban_actors??[];
    if(this.lakeside)actors=actors.filter(a=>{
      const radius=a.kind==='bird'?90:a.kind==='person'||a.kind==='child'?150:240;
      return (a.north_m-state.north_m)**2+(a.east_m-state.east_m)**2<radius*radius;
    });
    const crowded=!this.labelledPeople&&actors.some(a=>a.id.startsWith('crowd-'));
    if(crowded&&!this.crowd){
      this.crowd=new CampusPedestrianInstances(this.scene,this.people,this.crowdIndices);
      if(this.rigidTraffic)this.crowd.nearDistance=20;
    }
    this.crowd?.update(crowded?actors:[],state,this.photos);
    this.actorFrame=(this.actorFrame??0)+1;
    for(const sample of actors){
      if(crowded&&sample.kind==='person')continue;
      const actor=this.actorFor(sample),{node,advance}=actor;
      actor.frame=this.actorFrame;
      const airborne=sample.kind==='bird'||sample.kind==='drone';
      const base=(airborne?this.photos?.launchElevation:this.photos?.groundHeight(sample.north_m,sample.east_m))??0;
      node.position.set(sample.east_m,sample.height_m+base,-sample.north_m);
      // The concept car's headlights point along model +Z. Local north points along Three -Z.
      node.rotation.y=(sample.kind==='car'?Math.PI:0)-sample.heading_deg*Math.PI/180;
      const travel=sample.travel_m??(sample.kind==='person'?t*1.22:0);
      if(advance)advance(airborne?sample.phase_rad:travel);
    }
    for(const actor of this.actors.values()){
      const visible=actor.frame===this.actorFrame;
      if(actor.batched&&(visible||actor.node.visible))this.rigidTraffic.update(actor,visible);
      actor.node.visible=visible;
    }
    this.rigidTraffic?.flush();
  }

  dispose(){
    this.terrainTrial?.dispose();
    this.landingPads?.dispose();
    this.crowd?.dispose();
    this.rigidTraffic?.dispose();
    for(const {node,mixer} of this.actors.values()){
      if(mixer){mixer.stopAllAction();mixer.uncacheRoot(mixer.getRoot());}
      node.traverse(part=>part.skeleton?.dispose());
    }
    this.actors.clear();this.parking?.dispose();this.photos?.dispose();this.detail?.ground?.dispose();
    for(const lamp of this.lamps){if(lamp.geometry.getAttribute('lampTag'))lamp.geometry.dispose();lamp.dispose();}
    this.water.dispose();this.foliage.dispose();this.sky.dispose();this.canopy.dispose();
    this.detail?.road.dispose();this.detail?.soil.dispose();this.detail?.paving.dispose();this.detail?.street?.road.dispose();
    const mats=new Set(),maps=new Set();
    this.lampSphere?.dispose();this.signalMaterials?.forEach(m=>m.dispose());
    for(const root of [this.car,this.lamp,...(this.distantLamp?[this.distantLamp]:[]),this.tree,this.bird,...(this.gull?[this.gull]:[]),...this.traffic.values(),...this.people,...(this.children??[]),...(this.parkingModels?.values()??[]),...(this.airframes?.values()??[])])root.traverse(node=>{
      node.skeleton?.dispose();node.geometry?.dispose();for(const m of [].concat(node.material??[]))mats.add(m);
    });
    for(const m of mats){for(const value of Object.values(m))if(value?.isTexture)maps.add(value);m.dispose();}
    for(const map of maps)map.dispose();
    for(const material of this.carPaints.values())material.dispose();
    this.shadowShape.dispose();this.shadowMaterial.dispose();this.shadowMap.dispose();
    this.sun.shadow.dispose();this.groundShadow.geometry.dispose();this.groundShadow.material.dispose();
  }
}
