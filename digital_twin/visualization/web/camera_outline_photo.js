// Recover the part of an instance actually classed in its calibrated source lens.
// A single visible side stays a surface, including holes between limbs and below a bus.
export function addOutlinePhotos(surface,objects,lenses,side,packed){
  const pos=[],uv=[],tri=[],regions=[],faceIds=[];
  for(const obj of objects){
    if(!obj.reliable||!obj.instance||!['silhouette','calibrated_outline','optical_extent'].includes(obj.measurement?.kind))continue;
    if(surface?.regions.some(r=>obj.surfaceIds.includes(r.id)&&r.triangles>=20))continue;
    const crop=obj.detectorCrops.filter(c=>c.cam<4).reduce((best,c)=>!best||c.area>best.area?c:best,null);
    if(!crop)continue;
    const lens=lenses[crop.cam],g=obj.measurement,center=g.center;
    const [x0,y0,x1,y1]=crop.box,ox=(crop.cam%2)*side,oy=Math.floor(crop.cam/2)*side;
    const step=Math.max(1,Math.ceil(Math.sqrt((x1-x0)*(y1-y0)/2400)));
    const left=Math.max(0,Math.ceil(x0)),top=Math.max(0,Math.ceil(y0));
    const cols=1+Math.floor((Math.min(side-1,x1)-left)/step),rows=1+Math.floor((Math.min(side-1,y1)-top)/step);
    if(cols<2||rows<2)continue;
    const dir=[center[0]-lens.origin[0],center[2]-lens.origin[2]],len=Math.hypot(...dir);
    if(len<.5)continue;
    // A measured sill defines the side plane. At an oblique or unknown aspect use the visible cross-section.
    let nx=dir[0]/len,nz=dir[1]/len;
    if(Number.isFinite(g.axisYaw)){
      const cx=Math.cos(g.axisYaw),cz=-Math.sin(g.axisYaw),dot=cx*nx+cz*nz;
      if(Math.abs(dot)>.65){nx=cx*Math.sign(dot);nz=cz*Math.sign(dot);}
    }
    const depth=dir[0]*nx+dir[1]*nz,vertices=new Int32Array(cols*rows).fill(-1);
    const start=tri.length,offset=pos.length/3;
    for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
      const x=left+i*step,y=top+j*step,k=4*((oy+y)*side*2+ox+x);
      if(packed[k]!==obj.label||packed[k+2]<.45*255)continue;
      const ray=lens.direction(y*side+x);if(!ray)continue;
      const facing=nx*ray[0]+nz*ray[2];
      if(facing<.16)continue;
      const p=ray.map((v,k)=>lens.origin[k]+v*depth/facing);
      if(Math.abs(p[1]-center[1])>g.dimensions.height*.70+.10||
          Math.hypot(p[0]-center[0],p[2]-center[2])>g.dimensions.length*.75+.2)continue;
      const index=j*cols+i;vertices[index]=pos.length/3;
      pos.push(...p);uv.push((ox+x+.5)/(2*side),(oy+y+.5)/(2*side));
      if(i&&j){
        const a=vertices[index-cols-1],b=vertices[index-cols],c=vertices[index-1],v=vertices[index];
        if(a>=0&&b>=0)tri.push(a,v,b);
        if(a>=0&&c>=0)tri.push(a,c,v);
      }
    }
    if(tri.length===start){pos.length=3*offset;uv.length=2*offset;continue;}
    const id=8*side*side+regions.length;
    for(let k=start;k<tri.length;k+=3)faceIds.push(id);
    obj.surfaceIds.push(id);
    regions.push({cam:crop.cam,label:obj.label,id,triangles:(tri.length-start)/3,center:center.slice(),
      radius:Math.hypot(g.dimensions.height,g.dimensions.length)/2,dimensions:g.dimensions,
      groundContact:obj.groundContact,calibratedOutline:true});
  }
  if(!regions.length)return surface;
  const previous=surface?.positions.length/3||0;
  const join=(type,a,b)=>{const result=new type((a?.length??0)+b.length);if(a)result.set(a);result.set(b,a?.length??0);return result;};
  return {...surface,positions:join(Float32Array,surface?.positions,pos),uv:join(Float32Array,surface?.uv,uv),
    indices:join(Uint32Array,surface?.indices,tri.map(i=>i+previous)),
    faceIds:join(Uint32Array,surface?.faceIds,faceIds),regions:[...(surface?.regions??[]),...regions]};
}
