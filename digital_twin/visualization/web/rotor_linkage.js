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
  const barrelEnd=add(fixed,scale(direction,.145));
  const pistonStart=add(fixed,scale(direction,.125));
  return {fixed,moving,barrelEnd,pistonStart,pistonEnd:moving,length};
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
      barrel.matrix=segmentMatrix(this.C,e.fixed,e.barrelEnd);
      piston.matrix=segmentMatrix(this.C,e.pistonStart,e.pistonEnd);
    }
    return true;
  }
  detach() {this.parts=[];this.lastTilt=NaN;}
}
