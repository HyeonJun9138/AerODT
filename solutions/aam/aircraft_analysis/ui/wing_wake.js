import {wakeAt} from './powered_wake.js';
import {clearStep} from './airframe_clearance.js';
import {chamber} from './section_geometry.js';

const {abs,cos,sin,hypot,max,min,PI}=Math;

// Body coordinates are aft, up, starboard, in units of the rotor/wing
// envelope. Integrating the constant vortex sheet over a closed contour
// gives circulation in units of envelope times reference velocity. Use
// the loaded outer span, not the very last (often capped) cut of a tip.
export function trailingPair(planes,state){
  if(!state.wing||!(state.span>0)||!(state.speed>.04)||(state.inlet?.along??1)<.18)return null;
  const a=cos(state.alpha),s=sin(state.alpha),{span,speed,inlet}=state;
  const axis=[inlet?.u??a,inlet?.v??s,inlet?.w??0];
  const sides=[{side:-1,sum:0,weight:0},{side:1,sum:0,weight:0}];
  for(const {z,surfaces,field,support} of planes){
    const eta=2*abs(z)/span;
    if(support||eta<.56||eta>1.025)continue;
    const tip=sides[Number(z>0)];
    let start=0;
    for(const section of surfaces){
      const n=section.xs.length-1,end=start+2*n;
      if(section.role==='wing'){
        const weight=max(0,1-abs(eta-.82)/.26);
        let gamma=0;
        for(let i=start;i<end;i++){
          const panel=field.panels[i];
          gamma+=panel.gamma*panel.length;
        }
        if(Number.isFinite(gamma)){
          tip.sum+=weight*gamma;tip.weight+=weight;
        }
        if(!tip.root||abs(z)>abs(tip.root[2])){
          const y=(section.upper[n]+section.lower[n])*.5;
          tip.root=[section.back,y,z];
        }
      }
      start=end;
    }
  }
  for(const t of sides){
    // Equal section loading sheds opposite streamwise rotations. Suppress
    // numerical residuals and limit the effect of a singular tip panel.
    const g=t.sum/(t.weight||1);
    t.gamma=t.root&&abs(g)>.0003*span?t.side*max(-.2*span,min(.2*span,g))*speed:0;
  }
  if(!sides.some(t=>t.gamma))return null;
  return {axis,sides,span};
}

// Convected finite-core vortex pair. Base velocities are in m/s. Cores
// broaden downstream, and their influence from upstream tends to zero.
// Also used by the motor tracers, so these are not camera-space helices.
export function addTrailingVelocity(pair,p,v){
  const {axis,sides,span}=pair;
  for(const t of sides){
    if(!t.gamma)continue;
    const x=p[0]-t.root[0],y=p[1]-t.root[1],z=p[2]-t.root[2];
    const d=x*axis[0]+y*axis[1]+z*axis[2];
    if(d<=0)continue;
    const r2=max(0,x*x+y*y+z*z-d*d);
    const core2=span*(.0002*span+.00072*d);
    const k=t.gamma*min(1,d/(span*.034))/(2*PI*(r2+core2)*(1+.36*d/span));
    v[0]+=k*(axis[1]*z-axis[2]*y);
    v[1]+=k*(axis[2]*x-axis[0]*z);
    v[2]+=k*(axis[0]*y-axis[1]*x);
  }
}

export function trailingPaths(pair,state,guard,floor,compact,lane,lanes){
  const {axis,sides,span}=pair,{speed,alpha,propulsion}=state;
  const a=cos(alpha),s=sin(alpha),v=[0,0,0,0],mid=[0,0,0],paths=[];
  const deck=max(chamber.deck,floor)+.004;
  const count=compact?2:4;
  function sample(p){
    if(propulsion?.peak)wakeAt(propulsion,...p,v);
    else v[0]=v[1]=v[2]=0;
    v[0]+=axis[0]*speed;v[1]+=axis[1]*speed;v[2]+=axis[2]*speed;
    addTrailingVelocity(pair,p,v);
    return hypot(v[0],v[1],v[2]);
  }
  for(const t of sides){
    if(!t.gamma)continue;
    const sense=Math.sign(t.gamma);
    for(let j=0;j<count;j++){
      const order=1000+(t.side>0?count:0)+j;
      if(order%lanes!==lane)continue;
      const angle=(j%2)*PI+(j<2?.055:.82)*PI;
      const r=span*(j<2?.028:.047),root=t.root;
      // Start clear of the actual trailing edge. On joined wings the
      // return may still be downstream, so guard every integration step.
      let p=[root[0]+.009*span,root[1]+r*sin(angle),root[2]+t.side*r*cos(angle)];
      const points=[];
      for(let i=0;i<164;i++){
        const length=sample(p);
        if(length<.005)break;
        const x=-a*p[0]-s*p[1],y=a*p[1]-s*p[0];
        if(y<deck||y>.655||abs(p[2])>1.06||abs(p[2])+abs(y)>1.48||abs(x)>1.81)break;
        const width=guard?.clearance?.(p,.016)??.016;
        if(!i&&width<.001)break;
        points.push([x,y,p[2],sense*.17,min(2,max(.15,length/speed)),0,min(width,y-deck)]);
        const step=min(.021,.008*span+.013*abs(p[0]-root[0]));
        for(let k=0;k<3;k++)mid[k]=p[k]+v[k]*step*.5/length;
        const scale=step/max(.005,sample(mid));
        const next=[p[0]+v[0]*scale,p[1]+v[1]*scale,p[2]+v[2]*scale];
        if(!clearStep(guard,p,next,1,state.inlet))break;
        if(hypot(next[0]-p[0],next[1]-p[1],next[2]-p[2])<step*.08)break;
        p=next;
      }
      if(points.length>3)paths.push({points,jet:false,rake:'wing',tip:t.side,curl:true,bright:true,
        zi:2*root[2],yi:root[1]/.2,secondary:j>=2,...(lanes>1?{order}:{})});
    }
  }
  return paths;
}
