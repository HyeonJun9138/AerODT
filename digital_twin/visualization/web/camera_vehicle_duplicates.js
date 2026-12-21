import {vehicleShapes} from './camera_vehicle_fit.js';

function independentOutlines(a,b) {
  if(!a.instance||!b.instance||a.age||b.age)return false;
  const x=a.imageRegion,y=b.imageRegion;
  if(!x?.box||!y?.box||x.cam!==y.cam)return false;
  const [l,t,r,d]=x.box,[u,v,s,h]=y.box;
  const overlap=Math.max(0,Math.min(r,s)-Math.max(l,u))*Math.max(0,Math.min(d,h)-Math.max(t,v));
  return overlap < .28*Math.min((r-l)*(d-t),(s-u)*(h-v));
}

function sameBody(a,b){
  if(independentOutlines(a,b))return false;
  const p=a.bodyWorld??a.world,q=b.bodyWorld??b.world;
  if(!p||!q||Math.abs(p[1]-q[1])>2.2)return false;
  const sameClass=a.label===b.label;
  // Different confirmed classes on the same street retain separate identities
  // unless the camera rectangle itself contains the competing detection.
  if(!sameClass && a.instance && b.instance){
    const u=a.imageRegion,v=b.imageRegion;
    if(!u?.box||!v?.box||u.cam!==v.cam)return false;
    const [l,t,r,d]=u.box,[x,y,s,h]=v.box;
    const shared=Math.max(0,Math.min(r,s)-Math.max(l,x))*Math.max(0,Math.min(d,h)-Math.max(t,y));
    if(shared<.70*Math.min((r-l)*(d-t),(s-x)*(h-y)))return false;
  }
  const dx=p[0]-q[0],dz=p[2]-q[2];
  const near=Math.hypot(dx,dz);
  const smaller=vehicleShapes.get(a.label).length<vehicleShapes.get(b.label).length?a:b;
  const shape=vehicleShapes.get(smaller.label);
  if(near>shape.length*.78)return false;
  if(!sameClass&&near>shape.width*.9)return false;
  const axes=[a,b].map(v=>v.viewAxisDeg??v.viewHeadingDeg??v.axisDeg??v.bodyHeadingDeg).filter(Number.isFinite);
  if(!axes.length)return near<shape.width*.62;
  if(axes.length===2&&Math.abs(Math.cos((axes[0]-axes[1])*Math.PI/180))<.68)return near<shape.width*.56;
  return axes.every(heading=>{
    const h=heading*Math.PI/180,s=Math.sin(h),c=Math.cos(h);
    return Math.abs(dx*c+dz*s)<shape.width*.68 && Math.abs(dx*s-dz*c)<shape.length*.76;
  });
}

// A fitted body and a fragment have already been placed in the same metric
// frame here. Preserve independently resolved image boxes, including adjacent lanes.
export function uniqueVehicleBodies(tracks) {
  const candidates=tracks.filter(t=>vehicleShapes.has(t.label));
  if(candidates.length<2)return tracks;
  const score=t=>(t.age?0:100)+(t.instance?12:0)+(t.bodyWorld?6:0)+(t.groundContact?3:0)+
    Math.min(8,t.hits??0)+(t.q??0);
  candidates.sort((a,b)=>score(b)-score(a)||a.id-b.id);
  const kept=[];
  for(const t of candidates)if(!kept.some(other=>sameBody(t,other)))kept.push(t);
  const ids=new Set(kept.map(t=>t.id));
  return tracks.filter(t=>!vehicleShapes.has(t.label)||ids.has(t.id));
}
