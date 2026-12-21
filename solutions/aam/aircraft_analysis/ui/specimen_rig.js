import * as T from 'three';
import {heatMaterial} from './surface_analysis.js';
import {makeSpecimen,specimenSolution,specimenPaths} from './tunnel_specimens.js';

// Build the skin from the same downstream-positive contour used in the
// panel method. A tetrahedron tapers to a different apex on either side.
function sectionMesh(body){
  if(body.kind==='sphere')return new T.SphereGeometry(.5,96,64);
  const {loop,span}=body,n=loop.length-1,xyz=[],indices=[],refs=[];
  const tetra=body.kind==='tetra';
  const a=Math.sqrt(2/3)/4,b=-Math.sqrt(3)/6;
  const stations=tetra?[-1,0,1]:[-1,1];
  for(const [k,f] of stations.entries()){
    for(let i=0;i<n;i++){
      const [x,y]=loop[i];
      xyz.push(tetra&&f?-a:-x,tetra&&f?b:y,f*span/2);
      refs.push(tetra&&f?-1:i);
      if(!k)continue;
      const p=(k-1)*n+i,q=(k-1)*n+(i+1)%n;
      if(!tetra||f===1)indices.push(p,p+n,q);
      if(!tetra||f===0)indices.push(p+n,q+n,q);
    }
  }
  if(!tetra){
    const shape=loop.slice(0,n).map(([x,y])=>new T.Vector2(-x,y));
    const tris=T.ShapeUtils.triangulateShape(shape,[]);
    for(const side of [-1,1]){
      const start=refs.length;
      for(const {x,y} of shape){xyz.push(x,y,side*span/2);refs.push(-1);}
      for(const [i,j,k] of tris)indices.push(start+i,start+(side>0?j:k),start+(side>0?k:j));
    }
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  geo.setIndex(indices);geo.computeVertexNormals();geo.userData.refs=refs;
  return geo;
}
export class SpecimenRig{
  constructor(scene,kind,code){
    this.body=makeSpecimen(kind,code);
    const geo=sectionMesh(this.body);
    const n=geo.attributes.position.count;
    geo.setAttribute('surfaceCp',new T.BufferAttribute(new Float32Array(2*n),2));
    this.bare=new T.MeshStandardMaterial({color:0xb3cbd9,metalness:.36,roughness:.33,side:T.DoubleSide,
      flatShading:['tetra','triangle','cube'].includes(kind)});
    this.heat=heatMaterial();
    this.mesh=new T.Mesh(geo,this.bare);
    this.mesh.castShadow=this.mesh.receiveShadow=true;
    this.mesh.scale.setScalar(this.body.length);
    scene.add(this.mesh);
  }
  adjust(angle,pressure,traces){
    if(!this.solution||this.angle!==angle){
      this.angle=angle;
      const {cp,alpha}=this.solution=specimenSolution(this.body,angle);
      this.paths=null;
      this.mesh.rotation.z=alpha;
      const {attributes:{surfaceCp,position},userData:{refs}}=this.mesh.geometry;
      for(let i=0;i<position.count;i++){
        if(!refs){
          const xx=-position.getX(i)*Math.cos(alpha)+position.getY(i)*Math.sin(alpha);
          surfaceCp.setXY(i,1-2.25*(1-4*xx*xx),1);
        }else{
          const j=refs[i];
          surfaceCp.setXY(i,j<0?0:cp[j],j<0?0:1);
        }
      }
      surfaceCp.needsUpdate=true;
    }
    this.mesh.material=pressure?this.heat:this.bare;
    if(traces&&!this.paths)this.paths=specimenPaths(this.solution);
  }
  probe(canvas,x,y,camera){
    if(this.mesh.material!==this.heat)return null;
    const box=canvas.getBoundingClientRect(),ray=new T.Raycaster();
    x-=box.left;y-=box.top;
    ray.setFromCamera({x:2*x/box.width-1,y:1-2*y/box.height},camera);
    const hit=ray.intersectObject(this.mesh)[0];
    if(!hit)return null;
    const {position,surfaceCp}=this.mesh.geometry.attributes;
    const indices=[hit.face.a,hit.face.b,hit.face.c];
    const verts=indices.map(i=>new T.Vector3().fromBufferAttribute(position,i));
    const weights=T.Triangle.getBarycoord(this.mesh.worldToLocal(hit.point),...verts,new T.Vector3())?.toArray();
    if(!weights)return null;
    const sum=fn=>indices.reduce((a,j,i)=>a+fn(j)*weights[i],0);
    const n=sum(i=>surfaceCp.getY(i));
    return n>.5?{x,y,cp:sum(i=>surfaceCp.getX(i))/n}:null;
  }
  destroy(){
    this.mesh.removeFromParent();this.mesh.geometry.dispose();
    this.bare.dispose();this.heat.dispose();
  }
}
