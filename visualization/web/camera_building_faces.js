// Join visible facade strips that meet along a supported plane or corner.
// Only measured endpoints enter the envelope. No hidden rear wall is added.
function supportedJunction(a,b,masks){
  if(!masks)return false;
  const span=f=>Math.hypot(f.endX-f.x,f.endZ-f.z);
  const al=span(a),bl=span(b),limit=Math.min(5,.45*Math.min(al,bl));
  if(limit<1)return false;
  const dx=b.x-a.x,dz=b.z-a.z,cross=a.s*b.c-a.c*b.s;
  let ax,bx;
  if(Math.abs(cross)<.34){
    if(Math.max(Math.abs(dx*a.c-dz*a.s),Math.abs((b.endX-a.x)*a.c-(b.endZ-a.z)*a.s))>1.2)return false;
    bx=Math.max(0,Math.min(bl,((a.x+a.endX)/2-b.x)*b.s+((a.z+a.endZ)/2-b.z)*b.c));
    ax=Math.max(0,Math.min(al,(dx+bx*b.s)*a.s+(dz+bx*b.c)*a.c));
  }else{
    ax=(dx*b.c-dz*b.s)/cross;
    bx=(dx*a.c-dz*a.s)/cross;
    if(Math.min(Math.abs(ax),Math.abs(ax-al))>limit||Math.min(Math.abs(bx),Math.abs(bx-bl))>limit)return false;
    ax=Math.max(0,Math.min(al,ax));bx=Math.max(0,Math.min(bl,bx));
  }
  const start=[a.x+ax*a.s,a.z+ax*a.c],end=[b.x+bx*b.s,b.z+bx*b.c];
  if(Math.hypot(start[0]-end[0],start[1]-end[1])>limit)return false;
  const bottom=Math.max(a.base,b.base),height=Math.min(a.top,b.top)-bottom;
  // A narrow gap in the line fit may still be visible in the original connected
  // mask. Require an unbroken image path at two heights with compatible depths.
  return [a,b].some(f=>masks[f.cam]&&[.25,.6].every(v=>[0,.25,.5,.75,1].every(t=>
    masks[f.cam](f.seed,[start[0]+t*(end[0]-start[0]),bottom+v*height,start[1]+t*(end[1]-start[1])]))));
}

function touches(a,b,masks){
  if(a.cam===b.cam&&a.seed!==b.seed)return false;
  const ha=a.top-a.base,hb=b.top-b.base;
  if(Math.min(a.top,b.top)-Math.max(a.base,b.base)<.45*Math.min(ha,hb))return false;
  const ax=b.x-a.x,az=b.z-a.z,bx=b.endX-a.x,bz=b.endZ-a.z;
  const span=Math.hypot(a.endX-a.x,a.endZ-a.z),dot=Math.abs(a.s*b.s+a.c*b.c);
  const close=.65+.018*Math.min(Math.hypot(a.x,a.z),Math.hypot(b.x,b.z));
  if(dot>.94){
    const u=ax*a.s+az*a.c,v=bx*a.s+bz*a.c;
    return (Math.min(u,v)<=span+close&&Math.max(u,v)>=-close&&
      Math.max(Math.abs(ax*a.c-az*a.s),Math.abs(bx*a.c-bz*a.s))<close)||supportedJunction(a,b,masks);
  }
  // Closely spaced parallel buildings cannot be joined as a corner. Distinct
  // orientations must share an endpoint, or cross there within the same mask.
  const ends=[[a.x,a.z],[a.endX,a.endZ]],other=[[b.x,b.z],[b.endX,b.endZ]];
  const gap=Math.min(...ends.flatMap(([x,z])=>other.map(([u,v])=>Math.hypot(x-u,z-v))));
  if(gap<=close*1.7)return true;
  if(a.cam!==b.cam||dot>.78)return supportedJunction(a,b,masks);
  const cross=a.c*b.s-a.s*b.c;
  const u=(ax*b.c-az*b.s)/-cross,v=(ax*a.c-az*a.s)/-cross;
  const bl=Math.hypot(b.endX-b.x,b.endZ-b.z);
  return (u>=-close&&u<=span+close&&v>=-close&&v<=bl+close&&
    Math.min(Math.abs(u),Math.abs(span-u),Math.abs(v),Math.abs(bl-v))<2*close)||supportedJunction(a,b,masks);
}

export function groupBuildingFaces(objects,masks){
  const walls=objects.filter(o=>o.wallFace),rest=objects.filter(o=>!o.wallFace);
  const groups=[];
  for(const o of walls){
    const matches=groups.filter(g=>g.some(f=>touches(f.wallFace,o.wallFace,masks))&&
      g.every(f=>f.cam!==o.cam||f.wallFace.seed===o.wallFace.seed));
    if(!matches.length){groups.push([o]);continue;}
    const primary=matches[0];primary.push(o);
    for(const group of matches.slice(1)){
      if(group.some(a=>primary.some(b=>a.cam===b.cam&&a.wallFace.seed!==b.wallFace.seed)))continue;
      primary.push(...group);groups.splice(groups.indexOf(group),1);
    }
  }
  for(const group of groups){
    group.sort((a,b)=>b.measurement.dimensions.length-a.measurement.dimensions.length);
    const o=group[0];
    const wallFaces=group.map(v=>v.wallFace);
    if(group.length===1){rest.push({...o,wallFaces});continue;}
    const lead=o.wallFace,points=group.flatMap(({wallFace:f})=>[[f.x,f.z],[f.endX,f.endZ]]);
    const longitudinal=points.map(([x,z])=>x*lead.s+z*lead.c),lateral=points.map(([x,z])=>x*lead.c-z*lead.s);
    const bounds=v=>[Math.min(...v),Math.max(...v)];
    const [lo,hi]=bounds(longitudinal),[left,right]=bounds(lateral);
    const low=Math.min(...group.map(o=>o.wallFace.base)),high=Math.max(...group.map(o=>o.wallFace.top));
    const u=(lo+hi)/2,v=(left+right)/2,center=[lead.s*u+lead.c*v,(low+high)/2,lead.c*u-lead.s*v];
    const corner=group.some(({wallFace:f})=>Math.abs(f.s*lead.s+f.c*lead.c)<.90);
    const wallKind=group.some(v=>v.positionKind==='wall_ground')?'wall_ground':
      group.some(v=>v.positionKind==='wall_parallax')?'wall_parallax':'wall_depth';
    rest.push({...o,wallFaces,p:center,range:Math.hypot(...center),area:group.reduce((n,v)=>n+v.area,0),
      positionKind:corner?'building_corner':wallKind,
      cameras:group.map(v=>v.cam),
      measurement:{...o.measurement,center,dimensions:{length:hi-lo,width:corner?right-left:0,height:high-low}}});
  }
  return rest;
}

