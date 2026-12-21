// Offline pixel supervision. This module is served only inside the capture browser.
import * as T from 'three';
import {CampusOpticalScene} from '/visualization/campus_optical_scene.js';
import {UrbanCamera} from '/visualization/drone_urban_world.js';
import {streetLampSites} from '/visualization/campus_street_landmarks.js';

const actorClass={person:1,car:2,bird:3,tree:4,bicycle:9,scooter:10,van:11,bus:12,drone:13,dog:14,child:15};
let world,sensor,model,site,course,downsample,truthCache,actorIds,birdCanvas,isolatedTarget,treeProxy,lampPoints;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function measurement(original,label,id,parked,batchedBuilding,wide=false,instanceTag=null) {
  let variants=truthCache.get(original);
  if(!variants){variants=new Map();truthCache.set(original,variants);}
  const key=[label,id,parked,batchedBuilding,wide,instanceTag].join('/');
  if(variants.has(key))return variants.get(key);
  const m=original.clone();
  if(original.isShaderMaterial)m.uniforms=original.uniforms;
  m.toneMapped=false;m.blending=T.NoBlending;
  m.onBeforeCompile=(shader,renderer)=>{
    original.onBeforeCompile.call(original,shader,renderer);
    shader.uniforms.truthTag={value:new T.Vector2(label,id)};
    shader.uniforms.faceWidth={value:sensor.target.width};
    if(parked||batchedBuilding){
      const attribute=parked?'surveyIndex':'captureFeature';
      shader.vertexShader='attribute float '+attribute+'; varying float parkedOrdinal;\n'+shader.vertexShader.replace(
        '#include <begin_vertex>','#include <begin_vertex>\nparkedOrdinal='+attribute+';');
      shader.fragmentShader='varying float parkedOrdinal;\n'+shader.fragmentShader;
    }
    if(instanceTag){
      shader.vertexShader=`attribute float ${instanceTag}; varying float instanceOrdinal;\n`+shader.vertexShader.replace(
        /void main\s*\(\s*\)\s*\{/, '$&\ninstanceOrdinal='+instanceTag+';');
      shader.fragmentShader='varying float instanceOrdinal;\n'+shader.fragmentShader;
    }
    const tail=shader.fragmentShader.lastIndexOf('}');
    if(wide){
      shader.fragmentShader='uniform vec2 truthTag;\n'+shader.fragmentShader.slice(0,tail)+`
        float id=truthTag.y${instanceTag?'+instanceOrdinal':parked?'+parkedOrdinal':''};
        gl_FragColor=vec4(floor(id/256.),truthTag.x,mod(id,256.),255.)/255.;
      }`;
      return;
    }
    shader.fragmentShader='uniform vec2 truthTag;uniform float faceWidth;\n'+shader.fragmentShader.slice(0,tail)+`
      vec2 face=gl_FragCoord.xy*(2./faceWidth)-1.;
      float radial=length(vec3(face,1.))/gl_FragCoord.w;
      float code=floor(clamp(log2(1.+radial)/log2(129.),0.,1.)*4094.+.5);
      gl_FragColor=vec4(floor(code/16.),mod(code,16.)*16.+truthTag.x,truthTag.y${parked||batchedBuilding?'+parkedOrdinal':''},255.)/255.;
    }`;
  };
  m.customProgramCacheKey=()=>original.customProgramCacheKey()+(wide?(instanceTag?'-'+instanceTag+'-id16':parked?'-parked-id16':'-wide-id16'):
    batchedBuilding?'-campus-building-range12':parked?'-campus-parked-range12':'-campus-range12');
  variants.set(key,m);return m;
}

function nativeBirdPixels(){
  const src=sensor.renderer.domElement,side=src.width/2;
  birdCanvas??=document.createElement('canvas');
  if(birdCanvas.width!==src.width||birdCanvas.height!==src.height){
    birdCanvas.width=src.width;birdCanvas.height=src.height;
  }
  const ctx=birdCanvas.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.drawImage(src,0,0);
  const lenses=[];
  for(let cam=0;cam<4;cam++){
    const data=ctx.getImageData((cam%2)*side,Math.floor(cam/2)*side,side,side).data;
    const pixels=[];
    for(let k=0;k<data.length;k+=4){
      if((data[k+1]&15)!==actorClass.bird||!data[k+2])continue;
      const code=data[k]*16+(data[k+1]>>4);
      if(code>0&&code<4094)pixels.push(k/4,data[k+2],code);
    }
    lenses.push(pixels);
  }
  return {side,lenses};
}

function captureTruth(state,keepBirdPixels,keepBuildings,lens=null,wideIds=false,parkedStart=0) {
  const swapped=[],hidden=[],used=new Set();
  const features=new Map();
  const feature=k=>{
    if(!k)return 0;
    if(!features.has(k)&&features.size<255)features.set(k,features.size+1);
    return features.get(k)??0;
  };
  const visit=(root,label,id=0,riderMeshes,riderId,instanceTag=null)=>root.traverse(node=>{
    if(!node.isMesh)return;
    const original=node.material;
    if(original===world.shadowMaterial){hidden.push([node,node.visible]);node.visible=false;return;}
    const rider=riderMeshes?.has(node);
    const parked=id!==0&&node.isInstancedMesh&&Boolean(node.geometry.getAttribute('surveyIndex'));
    const category=rider?actorClass.person:(node.userData.campusLabel??label);
    const keys=keepBuildings&&category===5&&root.userData.captureBuildingKeys;
    const batch=keys?.length>1&&node.geometry.getAttribute('buildingId');
    if(batch){
      const labels=keys.map(feature);
      const attribute=node.geometry.getAttribute('captureFeature')??new T.BufferAttribute(new Uint8Array(batch.count),1);
      for(let i=0;i<batch.count;i++)attribute.array[i]=labels[batch.getX(i)]??0;
      attribute.needsUpdate=true;node.geometry.setAttribute('captureFeature',attribute);
    }
    const tag=keys?.length===1?feature(keys[0]):rider?riderId:id;
    const convert=m=>{used.add(m);return measurement(m,category,tag,parked,Boolean(batch),wideIds,instanceTag);};
    swapped.push([node,original]);node.material=Array.isArray(original)?original.map(convert):convert(original);
  });
  const background=world.scene.background,fog=world.scene.fog,shadowVisible=world.groundShadow.visible;
  try{
    world.groundShadow.visible=false;
    for(const [url,group] of world.photos.loaded)visit(group,url.includes('/3d/')?5:6);
    if(world.photos.monument)visit(world.photos.monument,5);
    if(world.parking.points.length)visit(world.parking.group,actorClass.car,
      wideIds?parkedStart:actorIds.get('parked:'+world.parking.points[0].key)??0);
    if(wideIds){
      const start=state.urban_actors.length+1;
      const foliage=world.foliage;
      const views=foliage.views.geometry;
      let treeTag=views.getAttribute('treeTag');
      if(!treeTag||treeTag.getX(0)!==start){
        treeTag=new T.InstancedBufferAttribute(Float32Array.from(foliage.trees,(_,i)=>start+i),1);
        views.setAttribute('treeTag',treeTag);
      }
      visit(foliage.views,4,0,undefined,undefined,'treeTag');
      const selected=foliage.selection??[];
      for(const {mesh} of foliage.parts){
        const tag=mesh.geometry.getAttribute('treeTag')??new T.InstancedBufferAttribute(new Float32Array(foliage.limit),1);
        selected.forEach((index,i)=>tag.setX(i,start+index));tag.needsUpdate=true;
        mesh.geometry.setAttribute('treeTag',tag);
        visit(mesh,4,0,undefined,undefined,'treeTag');
      }
    }else visit(world.foliage.group,4);
    visit(world.water.group,7);
    const lampStart=parkedStart+world.parking.points.length;
    for(const lamp of world.lamps)visit(lamp,8,wideIds?lampStart:0,undefined,undefined,wideIds?'lampTag':null);
    for(const sample of state.urban_actors){
      const actor=world.actors.get(sample.id);if(!actor)continue;
      const {node,rider}=actor;
      const riderMeshes=!wideIds&&rider?new Set(rider.getObjectsByProperty('isMesh',true)):null;
      visit(node,actorClass[sample.kind],actorIds.get(sample.id),riderMeshes,actorIds.get('rider:'+sample.id));
    }
    world.scene.background=wideIds?new T.Color(0,0,0):new T.Color(1,240/255,0);world.scene.fog=null;world.packed=true;
    if(lens!==null)sensor.lens(lens,state,0);
    else for(let i=0;i<4;i++)sensor.lens(i,state,i);
    return {truth:snapshot('image/png',false),birds:keepBirdPixels?nativeBirdPixels():null,
      buildingFeatures:keepBuildings?Object.fromEntries([...features].map(([k,v])=>[v,k])):null};
  }finally{
    world.packed=false;world.scene.background=background;world.scene.fog=fog;world.groundShadow.visible=shadowVisible;
    for(const [node,m] of swapped)node.material=m;
    for(const [node,visible] of hidden)node.visible=visible;
    for(const [original,variants] of truthCache)if(!used.has(original)){
      variants.forEach(m=>m.dispose());truthCache.delete(original);
    }
  }
}

function snapshot(type,smooth) {
  const ctx=downsample.getContext('2d',{alpha:false});
  ctx.imageSmoothingEnabled=smooth;ctx.imageSmoothingQuality='high';
  ctx.drawImage(sensor.renderer.domElement,0,0,downsample.width,downsample.height);
  return downsample.toDataURL(type,.96).split(',')[1];
}

window.openCampusCapture=async ({condition,size,rig,ids,captureBuildingIds=false,wideTraffic=false,liveModels=false,courseId='campus_loop'})=>{
  if(world){truthCache.forEach(v=>v.forEach(m=>m.dispose()));world.dispose();sensor.dispose();}
  isolatedTarget?.dispose();isolatedTarget=null;
  treeProxy?.geometry.dispose();treeProxy=null;
  model=rig;actorIds=new Map(ids);truthCache=new Map();
  const config=await (await fetch('/api/v1/drone/urban/campus')).json();
  site=config.site;course=config.courses.find(c=>c.id===courseId);
  world=await CampusOpticalScene.create(site,course,condition,{captureBuildingIds,captureLampIds:wideTraffic,liveTraffic:liveModels});
  lampPoints=streetLampSites(site.paths).map(({n,e,yaw},i)=>({key:'lamp-'+i,
    x:e-course.launch_ne_m[1],z:course.launch_ne_m[0]-n,yaw}));
  world.labelledPeople=wideTraffic;
  sensor=new UrbanCamera(world,model.reality_cameras,model.reality_cameras.width_px,model.body_clearance_m,wideTraffic?1:2,false,wideTraffic);
  downsample=document.createElement('canvas');downsample.width=downsample.height=(wideTraffic?1:2)*size;
};

const sampleBox=new T.Box3(),samplePoint=new T.Vector3();
const projectionView=new T.Matrix4(),visibilityFrustum=new T.Frustum();
const auditScene=new T.Scene();
auditScene.background=new T.Color(0,0,0);
const auditKind=Object.fromEntries(Object.entries(actorClass).map(([kind,label])=>[label,kind]));

function rectInLens(box,camera,side){
  if(!visibilityFrustum.intersectsBox(box))return null;
  let l=side,t=side,r=0,b=0;
  for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
    samplePoint.set(x,y,z).project(camera);
    if(samplePoint.z>1)return [0,0,side,side];
    const u=(.5+.5*samplePoint.x)*side,v=(.5-.5*samplePoint.y)*side;
    l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
  }
  const rect=[Math.max(0,Math.floor(l)-1),Math.max(0,Math.floor(t)-1),
    Math.min(side,Math.ceil(r)+1),Math.min(side,Math.ceil(b)+1)];
  return rect[2]>rect[0]&&rect[3]>rect[1]?rect:null;
}

function isolationTree(tree,index){
  const foliage=world.foliage;
  if(foliage.selection.includes(index)){
    const root=new T.Group();
    for(const part of foliage.parts){
      const mesh=new T.Mesh(part.mesh.geometry,part.mesh.material);
      mesh.matrix.multiplyMatrices(tree.matrix,part.original);mesh.matrixAutoUpdate=false;
      root.add(mesh);
    }
    return root;
  }
  if(!treeProxy){
    treeProxy=foliage.views.clone();
    treeProxy.geometry=foliage.views.geometry.clone();
    for(const key of ['center','span','yaw','hasMesh']){
      const source=treeProxy.geometry.getAttribute(key);
      treeProxy.geometry.setAttribute(key,new T.InstancedBufferAttribute(new Float32Array(source.itemSize),source.itemSize));
    }
    treeProxy.geometry.instanceCount=1;
  }
  for(const key of ['center','span','yaw']){
    const a=foliage.views.geometry.getAttribute(key),b=treeProxy.geometry.getAttribute(key);
    for(let j=0;j<a.itemSize;j++)b.array[j]=a.array[index*a.itemSize+j];
    b.needsUpdate=true;
  }
  return treeProxy;
}

function isolatedPixels(node,camera,rect,side,packed,id){
  const previous=node.parent,changed=[],hidden=[];
  node.traverse(part=>{
    if(!part.isMesh)return;
    if(part.material===world.shadowMaterial){hidden.push([part,part.visible]);part.visible=false;return;}
    const material=part.material,tag=m=>measurement(m,1,0,false,false,true);
    changed.push([part,material]);
    part.material=Array.isArray(material)?material.map(tag):tag(material);
  });
  const {renderer}=sensor,active=renderer.getRenderTarget();
  isolatedTarget??=new T.WebGLRenderTarget(side,side);
  const [l,t,r,b]=rect,w=r-l,h=b-t;
  isolatedTarget.scissor.set(l,side-b,w,h);isolatedTarget.scissorTest=true;
  const pixels=new Uint8Array(w*h*4);
  try{
    auditScene.add(node);
    renderer.setRenderTarget(isolatedTarget);
    renderer.clear();renderer.render(auditScene,camera);
    renderer.readRenderTargetPixels(isolatedTarget,l,side-b,w,h,pixels);
  }finally{
    renderer.setRenderTarget(active);
    if(previous)previous.add(node);else auditScene.remove(node);
    for(const [part,m] of changed)part.material=m;
    for(const [part,visible] of hidden)part.visible=visible;
  }
  let count=0;
  const cover={};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(pixels[4*(w*y+x)+1]!==1)continue;
    count++;
    const k=4*((b-y-1)*side+l+x);
    if((packed[k]<<8|packed[k+2])===id)continue;
    const obstruction=auditKind[packed[k+1]]??({5:'building',6:'terrain',7:'water',8:'lamp'})[packed[k+1]]??'background';
    cover[obstruction]=(cover[obstruction]??0)+1;
  }
  return {pixels:count,obstructions:cover};
}

function isolationParked(point){
  const bucket=world.parking.buckets.find(b=>b.level==='far'&&b.points.includes(point));
  const node=new T.Group();
  for(const {mesh,local} of bucket.parts){
    if(mesh.material===world.shadowMaterial)continue;
    const part=new T.Mesh(mesh.geometry,mesh.material);
    part.matrix.multiplyMatrices(point.pose,local);part.matrixAutoUpdate=false;
    node.add(part);
  }
  node.updateMatrixWorld(true);
  return node;
}

function visibilityAudit(state,camera,targets,parkedStart){
  const side=downsample.width;
  const packed=downsample.getContext('2d').getImageData(0,0,side,side).data;
  const all=state.urban_actors.map((a,i)=>({id:i+1,key:a.id,label:actorClass[a.kind],
    node:world.actors.get(a.id)?.node}));
  for(const [i,tree] of world.foliage.trees.entries())all.push({
    id:state.urban_actors.length+1+i,key:'tree-'+i,label:4,tree,index:i,
  });
  for(const point of world.parking.points)all.push({id:parkedStart+point.ordinal,key:'parked:'+point.key,label:2,point});
  const lampStart=parkedStart+world.parking.points.length;
  for(const [i,lamp] of lampPoints.entries())all.push({id:lampStart+i,key:lamp.key,label:8,lamp});
  const seen=new Uint32Array(all.length+1);
  for(let i=0;i<packed.length;i+=4){
    const id=packed[i]*256+packed[i+2];
    if(id>0&&id<seen.length&&packed[i+1]===all[id-1].label)seen[id]++;
  }
  visibilityFrustum.setFromProjectionMatrix(projectionView.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse),camera.coordinateSystem);
  const byId=new Map(targets.map(v=>[v.id,v]));
  return all.map(({id,key,label,node,tree,index,point,lamp})=>{
    const visible=seen[id];
    if(point&&world.photos.visibleParking.has(point.key))node=isolationParked(point);
    if(lamp){
      if(Math.hypot(lamp.x-camera.position.x,lamp.z-camera.position.z)>55)return {id,key,label,status:'outside_detector_range',visible};
      sampleBox.min.set(lamp.x-.43,.06,lamp.z-.43);sampleBox.max.set(lamp.x+.43,3.95,lamp.z+.43);
      if(!visible&&!visibilityFrustum.intersectsBox(sampleBox))return {id,key,label,status:'out_of_view',visible};
      node=world.lamp.clone(true);node.position.set(lamp.x,.06,lamp.z);node.rotation.y=lamp.yaw;node.updateMatrixWorld(true);
    }
    if(!tree&&!node?.visible)return {id,key,label,status:'outside_render_range',visible};
    if(tree){
      const span=world.foliage.views.geometry.getAttribute('span').getX(index);
      sampleBox.min.set(tree.x-.75*span,tree.y-.75*span,tree.z-.75*span);
      sampleBox.max.set(tree.x+.75*span,tree.y+.75*span,tree.z+.75*span);
    }else sampleBox.setFromObject(node);
    const rect=rectInLens(sampleBox,camera,side),target=byId.get(id);
    if(!rect&&!visible)return {id,key,label,status:'out_of_view',visible};
    const range=target?.range??camera.position.distanceTo(sampleBox.getCenter(samplePoint));
    const limit=label===4?106:70;
    if(range>limit)return {id,key,label,range,status:'outside_detector_range',visible};
    const isolated=isolatedPixels(tree?isolationTree(tree,index):node,camera,rect??[0,0,side,side],side,packed,id);
    const expected=Math.max(isolated.pixels,visible),fraction=expected?visible/expected:0;
    const status=expected===0?'out_of_view':visible===0&&expected>=5?'occluded':visible<7?'below_pixel_floor':
      fraction<.74?'partial':'visible';
    return {id,key,label,range,status,visible,expected,fraction,obstructions:isolated.obstructions};
  });
}


// Pixel labels and metric centres are exported only by the offline training page.
window.captureWideTraffic=async ({state,lens,audit=false})=>{
  actorIds=new Map(state.urban_actors.map((a,i)=>[a.id,i+1]));
  world.update(state.time_s,state);
  const begin=performance.now();
  while(world.photos.pending.size||world.photos.queue.length){
    if(performance.now()-begin>45000)throw Error('Campus capture tiles did not settle');
    await pause(25);
  }
  world.water.prepare(sensor.renderer,world.scene,state.north_m,state.east_m,state.time_s);
  sensor.lens(lens,state,0);
  const rgb=snapshot('image/jpeg',true),camera=sensor.axialCamera;
  const targets=[],heights={person:1.70,child:1.15,bicycle:1.66,scooter:1.72,car:1.42,bus:3.10,van:2.65,bird:0,drone:0};
  for(const a of state.urban_actors){
    const actor=world.actors.get(a.id);
    if(!actor?.node.visible||!(a.kind in heights))continue;
    const p=actor.node.position.clone();p.y+=heights[a.kind]/2;
    const range=p.distanceTo(camera.position),v=p.clone().project(camera);
    if(!audit&&(v.z<0||v.z>1))continue;
    targets.push({id:actorIds.get(a.id),key:a.id,label:actorClass[a.kind],uv:[.5+.5*v.x,.5-.5*v.y],
      range,projection_valid:v.z>=-1&&v.z<=1,heading:(a.heading_deg-state.heading_deg)*Math.PI/180});
  }
  if(audit)for(const [i,tree] of world.foliage.trees.entries()){
    const p=new T.Vector3(tree.x,tree.y,tree.z),range=p.distanceTo(camera.position),v=p.project(camera);
    targets.push({id:state.urban_actors.length+1+i,key:'tree-'+i,label:4,uv:[.5+.5*v.x,.5-.5*v.y],
      range,projection_valid:v.z>=-1&&v.z<=1,heading:0});
  }
  const parkedStart=state.urban_actors.length+1+world.foliage.trees.length;
  if(audit)for(const point of world.parking.points){
    if(!world.photos.visibleParking.has(point.key))continue;
    const p=new T.Vector3(point.east,point.height/2,-point.north),range=p.distanceTo(camera.position),v=p.project(camera);
    targets.push({id:parkedStart+point.ordinal,key:'parked:'+point.key,label:actorClass.car,parked:true,
      uv:[.5+.5*v.x,.5-.5*v.y],range,projection_valid:v.z>=-1&&v.z<=1,heading:point.heading-state.heading_deg*Math.PI/180});
  }
  if(audit===true||audit==='lamps')for(const [i,lamp] of lampPoints.entries()){
    const p=new T.Vector3(lamp.x,1.995,lamp.z),range=p.distanceTo(camera.position),v=p.project(camera);
    targets.push({id:parkedStart+world.parking.points.length+i,key:lamp.key,label:8,uv:[.5+.5*v.x,.5-.5*v.y],
      range,projection_valid:v.z>=-1&&v.z<=1,heading:lamp.yaw-state.heading_deg*Math.PI/180});
  }
  const {truth}=captureTruth(state,false,false,lens,audit,parkedStart);
  return {rgb,truth,targets,...(audit===true?{visibility:visibilityAudit(state,camera,targets,parkedStart)}:{})};
};

window.campusParkingPoints=()=>world.parking.points.map(({key,group,north,east,heading,ordinal})=>({key,group,north,east,heading,ordinal}));

window.captureCampus=async ({state,keepNative,keepBirdPixels,keepBuildings,encounterPerson})=>{
  world.update(state.time_s,state);
  const begin=performance.now();
  while(world.photos.pending.size||world.photos.queue.length){
    if(performance.now()-begin>45000)throw Error('Campus capture tiles did not settle');
    await pause(35);
  }
  const counts=world.photos.counts();
  if(!counts.aerial||!counts.buildings)throw Error('Missing optical scene');
  world.water.prepare(sensor.renderer,world.scene,state.north_m,state.east_m,state.time_s);
  for(let i=0;i<4;i++)sensor.lens(i,state,i);
  const rgb=snapshot('image/jpeg',true);
  const native=keepNative?sensor.renderer.domElement.toDataURL('image/jpeg',.96).split(',')[1]:null;
  const labelled=captureTruth(state,keepBirdPixels,keepBuildings);
  const encounterHeights=encounterPerson?{
    camera_m:state.altitude_m+model.body_clearance_m+(world.photos?.launchElevation??0),
    feet_m:world.actors.get(encounterPerson).node.position.y
  }:null;
  return {rgb,...labelled,native,counts,encounterHeights};
};
