// Visual-only KP-2A linkage. Both endpoints are recomputed from the measured
// tilt each frame; no flight state is stored or sent back to the simulator.
const add=(a,b)=>a.map((v,i)=>v+b[i]);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const scale=(a,s)=>a.map(v=>v*s);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const magnitude=a=>Math.hypot(...a);
const unit=a=>scale(a,1/Math.max(1e-12,magnitude(a)));

export function linkEndpoints(spec,tiltRadians) {
  const fixed=spec.fixed.map(Number),pivot=spec.pivot.map(Number);
  const rest=sub(spec.moving_at_cruise.map(Number),pivot);
  const angle=(Math.PI/2-Math.min(Math.PI/2,Math.max(0,tiltRadians)))*(Number(spec.tilt_sign)<0?-1:1);
  const c=Math.cos(angle),s=Math.sin(angle);
  const moving=add(pivot,[rest[0]*c-rest[1]*s,rest[0]*s+rest[1]*c,rest[2]]);
  const delta=sub(moving,fixed),length=magnitude(delta),direction=unit(delta);
  // The 'ema' style: two rigid parts, the actuator body on the fixed trunnion and the rod with its eye on
  // the moving pin, rod_length back along the line inside the body's screw tube (telescoping, not stretched).
  if(spec.style==='ema')return {fixed,moving,direction,length,rodInner:length-Number(spec.rod_length)};
  const barrelEnd=add(fixed,scale(direction,.145));
  const pistonStart=add(fixed,scale(direction,.125));
  return {fixed,moving,barrelEnd,pistonStart,pistonEnd:moving,length};
}

// The frame segmentMatrix and rigidMatrix give a part (local +Y along `direction`), as three unit columns.
function frameAxes(direction) {
  const y=unit(direction),trial=Math.abs(y[2])<.92?[0,0,1]:[1,0,0];
  const x=unit(cross(y,trial));
  return [x,y,cross(x,y)];
}

function quaternionOf([x,y,z]) {
  // columns x, y, z of a rotation; [qx, qy, qz, qw]
  const m00=x[0],m11=y[1],m22=z[2],trace=m00+m11+m22;
  if(trace>0){const s=Math.sqrt(trace+1)*2;return [(y[2]-z[1])/s,(z[0]-x[2])/s,(x[1]-y[0])/s,s/4];}
  if(m00>m11&&m00>m22){const s=Math.sqrt(1+m00-m11-m22)*2;return [s/4,(y[0]+x[1])/s,(z[0]+x[2])/s,(y[2]-z[1])/s];}
  if(m11>m22){const s=Math.sqrt(1+m11-m00-m22)*2;return [(y[0]+x[1])/s,s/4,(z[1]+y[2])/s,(z[0]-x[2])/s];}
  const s=Math.sqrt(1+m22-m00-m11)*2;return [(z[0]+x[2])/s,(z[1]+y[2])/s,s/4,(x[1]-y[0])/s];
}

// How far each part of an 'ema' link has moved from the pose its file carries it in (the actuators are authored at
// cruise), as a translation and a quaternion [x, y, z, w] in the part's own frame: what an entity's
// nodeTransformations takes, since Cesium puts those after the authored matrix. Null for other styles.
export function linkOffsets(spec,tiltRadians,authoredTilt=Math.PI/2) {
  if(spec.style!=='ema')return null;
  const now=linkEndpoints(spec,tiltRadians),then=linkEndpoints(spec,authoredTilt);
  const part=(origin,direction,from,fromDirection)=>{
    const a=frameAxes(fromDirection),d=frameAxes(direction),dot=(u,v)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
    // relative = authored⁻¹ · now: rotation aᵀ·d, translation aᵀ·(origin - from)
    const columns=d.map(column=>a.map(axis=>dot(axis,column)));
    return {translation:a.map(axis=>dot(axis,sub(origin,from))),rotation:quaternionOf(columns)};
  };
  return {barrel:part(now.fixed,now.direction,then.fixed,then.direction),
    piston:part(now.moving,scale(now.direction,-1),then.moving,scale(then.direction,-1))};
}

function segmentMatrix(C,start,end) {
  const delta=sub(end,start),y=unit(delta);
  const trial=Math.abs(y[2])<.92?[0,0,1]:[1,0,0];
  const x=unit(cross(y,trial)),z=cross(x,y);
  const out=new C.Matrix4();
  for(let row=0;row<3;row++) {
    out[row]=x[row];out[4+row]=delta[row];out[8+row]=z[row];out[12+row]=start[row];
  }
  out[3]=0;out[7]=0;out[11]=0;out[15]=1;
  return out;
}
// Unit axes, local +Y along `direction` with no stretch; the same side axes as segmentMatrix.
const rigidMatrix=(C,origin,direction)=>segmentMatrix(C,origin,add(origin,unit(direction)));

export class RotorLinkage {
  constructor(C,links=[]) {this.C=C;this.links=links;this.parts=[];this.lastTilt=NaN;}
  attach(model) {
    this.parts=[];this.lastTilt=NaN;
    if(!model||typeof model.getNode!=='function')return 0;
    for(const spec of this.links) {
      const barrel=model.getNode(spec.barrel_node),piston=model.getNode(spec.piston_node);
      if(barrel&&piston)this.parts.push({spec,barrel,piston});
    }
    this.pose(0);
    return this.parts.length;
  }
  pose(tiltRadians) {
    if(!this.parts.length||this.lastTilt===tiltRadians)return false;
    this.lastTilt=tiltRadians;
    for(const {spec,barrel,piston} of this.parts) {
      const e=linkEndpoints(spec,tiltRadians);
      if(spec.style==='ema') {
        barrel.matrix=rigidMatrix(this.C,e.fixed,e.direction);
        piston.matrix=rigidMatrix(this.C,e.moving,scale(e.direction,-1));
        continue;
      }
      barrel.matrix=segmentMatrix(this.C,e.fixed,e.barrelEnd);
      piston.matrix=segmentMatrix(this.C,e.pistonStart,e.pistonEnd);
    }
    return true;
  }
  detach() {this.parts=[];this.lastTilt=NaN;}
}
