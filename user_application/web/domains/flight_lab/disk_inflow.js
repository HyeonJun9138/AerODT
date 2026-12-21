import {wakeAt} from './powered_wake.js';

// Common polar coordinates for the worker samples and the display mesh.
// The receiver's own induced velocity is excluded from both measurements.
const sectors=24,bands=5;
const uv=[[0,0]],indices=[];
for(let k=1;k<=bands;k++)for(let i=0;i<sectors;i++){
  const phi=2*Math.PI*i/sectors;
  uv.push([k*Math.cos(phi)/bands,k*Math.sin(phi)/bands]);
  const a=1+(k-1)*sectors+i,b=1+(k-1)*sectors+(i+1)%sectors;
  if(k===1)indices.push(0,a,b);
  else indices.push(a-sectors,a,b,b,b-sectors,a-sectors);
}

export function inflowChange(field,reference,disk){
  const values=new Float32Array(uv.length),a=[0,0,0,0],b=[0,0,0,0];
  for(let i=0;i<uv.length;i++){
    const [u,v]=uv[i];
    const x=disk.x+u*disk.radius*disk.cos,y=disk.y+u*disk.radius*disk.sin,z=disk.z+v*disk.radius;
    wakeAt(field,x,y,z,a,disk.i);
    wakeAt(reference,x,y,z,b,disk.i);
    values[i]=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  }
  return values;
}

// The scale stays fixed across the entire tilt pass, including weak wakes.
export const inflowScale=field=>Math.max(1,Math.ceil(field.setup.reference));
export const inflowColours=['#443175','#ba78ff','#ffe7ff'];

export function receiverDisks(T,count){
  const geometry=new T.BufferGeometry(),n=count*uv.length;
  const pos=new T.BufferAttribute(new Float32Array(n*3),3).setUsage(T.DynamicDrawUsage);
  const colour=new T.BufferAttribute(new Float32Array(n*4),4).setUsage(T.DynamicDrawUsage);
  geometry.setAttribute('position',pos);geometry.setAttribute('color',colour);
  const ix=[];
  for(let i=0;i<count;i++)for(const k of indices)ix.push(i*uv.length+k);
  geometry.setIndex(ix);
  const material=new T.MeshBasicMaterial({vertexColors:true,transparent:true,depthWrite:false,
    side:T.DoubleSide,forceSinglePass:true,toneMapped:false});
  const mesh=new T.Mesh(geometry,material);
  mesh.frustumCulled=false;mesh.visible=false;mesh.renderOrder=1;
  const rgb=new T.Color(),palette=inflowColours.map(c=>new T.Color(c));
  let last;
  function update(data,show){
    const receivers=data?.impact?.rear;
    mesh.visible=!!(show&&receivers?.some(r=>r.inflow));
    if(!mesh.visible||data===last)return;
    last=data;
    const field=data.propulsion,limit=inflowScale(field),scale=field.setup.b;
    let vertex=0;
    for(const {index,inflow} of receivers){
      if(!inflow)continue;
      const d=field.disks[index];
      for(let i=0;i<uv.length;i++){
        const [u,v]=uv[i],f=Math.min(1,inflow[i]/limit);
        pos.setXYZ(vertex,-(d.x+d.cos*d.radius*u)*scale,(d.y+d.sin*d.radius*u)*scale,(d.z+d.radius*v)*scale);
        const j=f<.5?0:1;
        rgb.lerpColors(palette[j],palette[j+1],2*f-j);
        colour.setXYZW(vertex++,rgb.r,rgb.g,rgb.b,.14+.68*Math.sqrt(f));
      }
    }
    geometry.setDrawRange(0,vertex/uv.length*indices.length);
    pos.needsUpdate=colour.needsUpdate=true;
  }
  return {mesh,update};
}
