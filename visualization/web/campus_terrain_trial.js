import * as T from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

// Synthetic additions in the simulator's launch frame. The receiver has no trial geometry.
export function trialGround(x,z){
  const r=((x+29)/7.5)**2+((z-3.5)/4.7)**2;
  const mound=r<1?1.55*(1-r)**2:0;
  const longitudinal=Math.max(0,Math.min(1,(-x-40)/12,(60+x)/4));
  const shoulder=Math.max(0,Math.min(1,(z-.4)/1.5,(9.4-z)/1.5));
  return mound+1.8*longitudinal*shoulder;
}

export class CampusTerrainTrial {
  constructor(world){
    const group=this.group=new T.Group();
    group.position.y=world.photos?.launchElevation??0;
    const material=(color,map=null)=>new T.MeshStandardMaterial({color,map,roughness:.94,side:T.DoubleSide});
    const land=(xmin,xmax,zmin,zmax,map,tint)=>{
      const positions=[],uv=[],indices=[],step=.4,cols=Math.ceil((xmax-xmin)/step)+1,rows=Math.ceil((zmax-zmin)/step)+1;
      for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
        const x=xmin+i*(xmax-xmin)/(cols-1),z=zmin+j*(zmax-zmin)/(rows-1);
        positions.push(x,trialGround(x,z)+.045,z);uv.push(x*.19,z*.19);
        const a=j*cols+i;
        if(i&&j&&trialGround(x-(xmax-xmin)/(cols-1)*.5,z-(zmax-zmin)/(rows-1)*.5)>.003)
          indices.push(a-1-cols,a-1,a,a-1-cols,a,a-cols);
      }
      const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
      geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geo.setIndex(indices);geo.computeVertexNormals();
      const mesh=new T.Mesh(geo,material(tint,map));mesh.receiveShadow=true;group.add(mesh);
    };
    land(-37,-21,-1.3,8.3,world.detail.soil,0xa3a480);
    land(-60,-40,.4,9.4,world.detail.road,0xc6c0b5);
    const pieces=[];
    const solid=(x,y,z,w,h,d,tint)=>{
      const g=new T.BoxGeometry(w,h,d).translate(x,y,z),color=new T.Color(tint);
      const colors=new Float32Array(g.attributes.position.count*3);
      for(let i=0;i<colors.length;i+=3)color.toArray(colors,i);
      g.setAttribute('color',new T.BufferAttribute(colors,3));pieces.push(g);
    };
    // A temporary masonry workshop occupies an open forecourt outside the map footprint.
    solid(-69,3.1,4.8,12,6.2,7.2,0xc9b9a7);
    solid(-69,6.28,4.8,12.3,.16,7.5,0x67726f);
    for(let i=0;i<5;i++)for(let j=0;j<2;j++)
      solid(-74+i*2.45,1.65+j*2.55,1.16,1.45,1.35,.09,0x526770);
    for(let i=0;i<2;i++)solid(-62.97,3.0,3.2+i*3.1,.09,2.3,1.65,0x586c70);
    const wall=material(0xffffff,world.detail.paving);wall.vertexColors=true;
    const workshop=new T.Mesh(mergeGeometries(pieces),wall);
    workshop.castShadow=workshop.receiveShadow=true;group.add(workshop);pieces.forEach(g=>g.dispose());
    world.scene.add(group);
  }
  dispose(){
    this.group.removeFromParent();
    this.group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  }
}
