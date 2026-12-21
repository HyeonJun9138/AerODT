import * as T from 'three';
import {clone} from 'three/addons/utils/SkeletonUtils.js';

const phases=12, cellSize=80;
const names=['ethan','mei','priya'];
const radians=Math.PI/180;

// Bake the source rig's actual walk in model space. Instances blend adjacent poses on the GPU.
function walkingMeshes(figure, indexSet){
  const rig=clone(figure),mixer=new T.AnimationMixer(rig);
  const clip=T.AnimationClip.findByName(figure.animations,'walk');
  mixer.clipAction(clip).play();
  const parts=[];
  rig.traverse(mesh=>{
    if(!mesh.isSkinnedMesh)return;
    const geometry=mesh.geometry.clone();
    geometry.deleteAttribute('skinIndex');geometry.deleteAttribute('skinWeight');
    parts.push({mesh,geometry,positions:[],normals:[]});
  });
  const vertex=new T.Vector3();
  for(let phase=0;phase<phases;phase++){
    mixer.setTime(clip.duration*phase/phases);rig.updateMatrixWorld(true);
    for(const {mesh,geometry,positions,normals} of parts){
      const xyz=new T.Float32BufferAttribute(new Float32Array(mesh.geometry.attributes.position.count*3),3);
      for(let i=0;i<xyz.count;i++){
        mesh.getVertexPosition(i,vertex).applyMatrix4(mesh.matrixWorld);
        xyz.setXYZ(i,vertex.x,vertex.y,vertex.z);
      }
      geometry.setAttribute('position',xyz);geometry.computeVertexNormals();
      positions.push(xyz);normals.push(geometry.attributes.normal.clone());
    }
  }
  mixer.stopAllAction();mixer.uncacheRoot(rig);
  return parts.map(({mesh,geometry,positions,normals})=>{
    geometry.setAttribute('position',positions[0]);geometry.setAttribute('normal',normals[0]);
    geometry.morphAttributes.position=positions;geometry.morphAttributes.normal=normals;
    geometry.computeBoundingSphere();
    const near=geometry, spec=indexSet?.[mesh.name];
    let far=near;
    if(spec&&spec.vertices===positions[0].count){
      // Both LODs use the same UVs, material, animation and skin deformation.
      const bytes=Uint8Array.from(atob(spec.indices),c=>c.charCodeAt(0));
      far=new T.BufferGeometry();
      for(const [name,attr] of Object.entries(near.attributes))far.setAttribute(name,attr);
      far.morphAttributes=near.morphAttributes;far.setIndex(new T.Uint16BufferAttribute(new Uint16Array(bytes.buffer),1));
      far.boundingSphere=near.boundingSphere.clone();
    }
    return {near,far,material:mesh.material};
  });
}

class WalkingBatch {
  constructor(scene,parts,lod,capacity){
    this.capacity=capacity;
    this.bounds=new T.Box3();this.point=new T.Vector3();
    this.meshes=parts.map(part=>{
      const mesh=new T.InstancedMesh(part[lod],part.material,capacity);
      mesh.castShadow=!part.material.transparent||part.material.alphaTest>0;mesh.receiveShadow=true;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);scene.add(mesh);
      return mesh;
    });
    const first=this.meshes[0];
    first.setMorphAt(0,{morphTargetInfluences:new Float32Array(phases)});
    for(const mesh of this.meshes){
      mesh.instanceMatrix=first.instanceMatrix;mesh.morphTexture=first.morphTexture;
      mesh.boundingSphere=new T.Sphere();mesh.count=0;
    }
  }
  reset(){this.count=0;this.bounds.makeEmpty();}
  add(matrix,weights){
    const first=this.meshes[0];first.setMatrixAt(this.count,matrix);first.setMorphAt(this.count,weights);this.count++;
    this.bounds.expandByPoint(this.point.setFromMatrixPosition(matrix));
  }
  finish(){
    if(this.count){this.bounds.getBoundingSphere(this.meshes[0].boundingSphere);this.meshes[0].boundingSphere.radius+=3;}
    for(const mesh of this.meshes){
      mesh.visible=this.count>0;mesh.count=this.count;mesh.boundingSphere.copy(this.meshes[0].boundingSphere);
    }
    if(this.count){this.meshes[0].instanceMatrix.needsUpdate=true;this.meshes[0].morphTexture.needsUpdate=true;}
  }
  dispose(){
    for(const [i,mesh] of this.meshes.entries()){
      mesh.removeFromParent();if(i)mesh.morphTexture=null;
      mesh.dispose();
    }
  }
}

export class CampusPedestrianInstances {
  constructor(scene,figures,indices){
    this.scene=scene;this.figures=figures;this.indices=indices;this.templates=new Map();this.batches=new Map();
    this.groups=new Map();this.variants=new Map();this.transform=new T.Object3D();
    this.weights={morphTargetInfluences:new Float32Array(phases)};
  }
  update(actors,state,photos){
    for(const list of this.groups.values())list.length=0;
    for(const a of actors){
      if(a.kind!=='person')continue;
      let variant=this.variants.get(a.id);
      if(variant===undefined){
        variant=(Array.from(a.id).reduce((sum,c)=>sum+c.charCodeAt(0),0)%4)%this.figures.length;
        this.variants.set(a.id,variant);
      }
      const lod=Math.hypot(a.east_m-state.east_m,a.north_m-state.north_m,state.altitude_m)>(this.nearDistance??38)?'far':'near';
      const key=variant+'/'+lod+'/'+Math.floor(a.east_m/cellSize)+'/'+Math.floor(a.north_m/cellSize);
      let group=this.groups.get(key);
      if(!group){group=[];group.variant=variant;group.lod=lod;this.groups.set(key,group);}
      group.push(a);
    }
    for(const [key,group] of this.groups){
      let batch=this.batches.get(key);
      if(group.length&&(!batch||batch.capacity<group.length)){
        batch?.dispose();
        const index=group.variant;
        if(!this.templates.has(index))this.templates.set(index,walkingMeshes(this.figures[index],this.indices?.[names[index]]));
        batch=new WalkingBatch(this.scene,this.templates.get(index),group.lod,Math.max(4,2**Math.ceil(Math.log2(group.length))));
        this.batches.set(key,batch);
      }
      if(!batch)continue;
      batch.reset();
      for(const a of group){
        const p=this.transform;
        p.position.set(a.east_m,(photos?.groundHeight(a.north_m,a.east_m)??0)+a.height_m,-a.north_m);
        p.rotation.y=Math.PI-a.heading_deg*radians;p.updateMatrix();
        const phase=((a.travel_m/this.figures[group.variant].userData.walk_stride_m%1+1)%1)*phases;
        const i=Math.floor(phase)%phases,w=this.weights.morphTargetInfluences;w.fill(0);
        w[i]=1-(phase-Math.floor(phase));w[(i+1)%phases]=1-w[i];
        batch.add(p.matrix,this.weights);
      }
      batch.finish();
    }
  }
  dispose(){
    for(const b of this.batches.values())b.dispose();
    for(const parts of this.templates.values())for(const {near,far} of parts){near.dispose();if(far!==near)far.dispose();}
    this.batches.clear();this.groups.clear();this.variants.clear();this.templates.clear();
  }
}
