import {sliceGeometry,evaluateSections,projectPressure,sideSections,sideSamples,poweredSides} from './surface_sections.js';
import {refineSkin} from './skin_sampling.js';
import {integrateTraces} from './trace_batch.js';
import {airframeBarrier} from './airframe_clearance.js';
import {propellerTraces} from './powered_traces.js';
import {wakeSections} from './wake_sections.js';
import {inflowChange} from './disk_inflow.js';
import {withoutSource} from './powered_wake.js';

export function prepareModel(meshes,state,compact,solids=[]){
  // The pressure calculation is independent of screen width. Reduce only
  // the display tessellation on small screens, never the measuring stations.
  const cuts=sliceGeometry(meshes,state);
  if(!cuts.length)throw Error('No usable exterior contours');
  const patches=meshes.map(({pos,norm,idx})=>norm?
    refineSkin(pos,norm,idx,compact?.017:.0095,compact?13000:44000):null);
  const samples=meshes.map((mesh,i)=>{
    const surface=patches[i];
    if(!surface)return mesh;
    const ny=new Float32Array(surface.pos.length/3);
    for(let j=0;j<ny.length;j++)ny[j]=surface.norm[3*j+1];
    return {pos:surface.pos,ny,norm:surface.norm,role:mesh.role,idx:surface.idx};
  });
  const sides=sideSections(meshes,state);
  const sideMap={},sideCp=sideSamples(samples,sides,state,sideMap);
  // The pressure worker needs its own triangle index only when tracing
  // locally (the stand, a single lane, or recovery after a worker error).
  let index;
  function barrier(pose){
    index??=airframeBarrier(meshes,solids);
    return index(pose);
  }
  return {meshes:samples,patches,cuts,sideCp,sideMap,sides,projection:{},barrier,compact};
}

function solveSkin(model,state,display,startTracing){
  const planes=evaluateSections(model.cuts,state);
  const sides=poweredSides(model.sides,state);
  startTracing?.(planes,sides,state);
  const sideCp=sides===model.sides?model.sideCp:sideSamples(model.meshes,sides,state,model.sideMap);
  // The usual Cp floor of -8 is relative to incident dynamic pressure.
  // Allow for rotor-induced velocity as the blower approaches idle. Do
  // not let sharp-edge singularities dominate the integrated differences.
  const limit=state.propulsion?.peak?8*Math.max(1,(2*state.wake/(state.normalizer||state.speed))**2):0;
  const cp=projectPressure(model.meshes,planes,sideCp,state.alpha,model.projection,display,limit,state.inlet);
  return {planes,sides,cp,limit};
}

// Compare identical chord stations. Use chord and span quadrature, rather
// than counting mesh vertices (gear and glass can be far more tessellated).
function surfaceChange(current,base,q){
  const valid=(s,i,limit)=>{
    const a=s.top[i],b=s.bottom[i];
    return Math.min(a,b)>=-(limit||8)&&Math.max(a,b)<=(limit?Number.MAX_VALUE:1);
  };
  const buckets={wing:[],tail:[]};
  current.planes.forEach((cut,i)=>{
    for(const [k,s] of cut.surfaces.entries()){
      if(!buckets[s.role])continue;
      const ref=base.planes[i]?.surfaces[k];
      if(!ref||s.xs!==ref.xs)continue;
      let integral=0,side=0,usable=0;
      for(let j=1;j<s.xs.length;j++){
        if(!valid(s,j,current.limit)||!valid(s,j-1,current.limit)||
           !valid(ref,j,base.limit)||!valid(ref,j-1,base.limit))continue;
        const width=s.xs[j]-s.xs[j-1];
        usable+=width;
        const u=.5*q*(s.top[j]+s.top[j-1]-ref.top[j]-ref.top[j-1]);
        const l=.5*q*(s.bottom[j]+s.bottom[j-1]-ref.bottom[j]-ref.bottom[j-1]);
        integral+=.5*(abs(u)+abs(l))*width;
        side+=(l-u)*width;
      }
      buckets[s.role].push({z:cut.z,integral,side,usable,chord:s.chord});
    }
  });
  const result={};
  for(const [key,cuts] of Object.entries(buckets)){
    if(!cuts.length)continue;
    let area=0,full=0,delta=0,loading=0;
    for(const [i,c] of cuts.entries()){
      const left=c.z-(cuts[i-1]??c).z,right=(cuts[i+1]??c).z-c.z;
      const span=min(.038,(left+right)*.5)||.001;
      full+=c.chord*span;area+=c.usable*span;delta+=c.integral*span;loading+=c.side*span;
    }
    if(area>0)result[key]={mean:delta/area,loading:loading/area,coverage:area/full};
  }
  return result;
}

const {abs,min,max}=Math;
function compare(model,state,current,display){
  const field=state.propulsion;
  const {front,baseline}=withoutSource(field);
  const reference={...state,propulsion:baseline,disks:[],wake:baseline?.peak??0};
  // The front pivots on a KP-2A, but its front-off reference typically
  // does not. Cache one matched baseline, invalidated by the actual driven
  // geometry and inflows. A full-tilt design must update the reference too.
  const drives=baseline?.peak?baseline.disks.filter(m=>m.vi).map(m=>
    [m.i,m.x,m.y,m.sin,m.cos,m.u,m.v,m.w,m.vi,m.pressure]):null;
  const key=JSON.stringify([state.alpha,state.inlet,state.speed,state.cl,state.normalizer,display,drives,
    drives&&field.setup.ground?field.setup.floor:0,field.setup.rho]);
  let base=model.reference?.key===key?model.reference.data:null;
  if(!base){
    base=solveSkin(model,reference,display);
    model.reference={key,data:base};
  }
  const q=.5*field.setup.rho*(state.normalizer||state.speed)**2;
  const effect=surfaceChange(current,base,q);
  const receivers=field.disks.filter(m=>front&&!m.front);
  let incoming=0,thrust=0;
  const rear=[];
  for(const m of receivers){
    const b=baseline.disks[m.i];
    const velocity=Math.hypot(m.u-b.u,m.v-b.v,m.w-b.w);
    rear.push({index:m.i,incoming:velocity,thrust:m.thrust-b.thrust,
      inflow:field.setup.interact&&field.disks.some(d=>d.front&&d.vi)?inflowChange(field,baseline,m):null});
    incoming+=velocity/receivers.length;
    thrust+=m.thrust-b.thrust;
  }
  const delta=current.cp.map((raw,j)=>{
    const ref=base.cp[j],stride=display?2:1,change=new Float32Array(raw.length/stride);
    for(let k=0,i=0;i<raw.length;i+=stride,k++){
      // Clipped paint is not a pressure measurement on either side.
      if(display?ref[i+1]>0&&raw[i+1]>0:Number.isFinite(raw[i])&&Number.isFinite(ref[i]))
        change[k]=(raw[i]-ref[i])*q;
      else change[k]=NaN;
    }
    return change;
  });
  // Same scale for a full tilt sweep, including 0% power.
  const scale=max(1,Math.round(2*field.setup.rho*field.setup.reference**2));
  return {delta,impact:{...effect,front,incoming,thrust,rear,scale}};
}

export function surfaceSolution(model,state,display=false,dispatch=null){
  const {propulsion,alpha,tilt}=state;
  if(propulsion?.setup.stand){
    return {propulsion,alpha,tilt,still:true,cp:[],profiles:[],
      traces:propellerTraces(propulsion,[],model.barrier(state),model.compact)};
  }
  // At zero wind Cp is undefined. A common nonzero velocity scale for
  // both solves cancels on conversion to pascals. There is no unit wind
  // in the panel right-hand sides or in the streamline integrator.
  const noWind=!!propulsion&&state.speed<=.04;
  if(noWind)state={...state,normalizer:2*propulsion.setup.reference,cl:0,speed:0};
  // Overlap the independent rake integrations with skin projection and
  // the reference solve. Publish the pair only after both are complete.
  let pending;
  const current=solveSkin(model,state,display,dispatch&&((...args)=>{pending=dispatch(...args);}));
  const {planes,sides,cp}=current;
  const solved=planes.filter(s=>!s.support);
  if(!solved.length)throw Error('No valid surface solution');
  const traces=pending??integrateTraces(planes,sides,state,model.barrier(state),model.compact);
  if(propulsion?.setup.flight){
    // Absolute gauge pressure, not a difference between two drive setups.
    // Use one symmetric legend for a complete flight, including hover.
    const {rho,reference}=propulsion.setup;
    const q=.5*rho*(state.normalizer||state.speed)**2;
    for(const raw of cp)for(let i=0;i<raw.length;i+=display?2:1)raw[i]*=q;
    return {cp,traces,propulsion,alpha,tilt,noWind,inlet:state.inlet,
      pressureScale:max(1,Math.round(2*rho*reference**2))};
  }
  const comparison=propulsion?compare(model,state,current,display):{};
  const candidate=state.wing?solved.filter(c=>c.surfaces.some(s=>s.isWing)&&(state.inlet||c.z>0)):[];
  // Register each profile by the actual plane. Do not compare a wing
  // junction with an adjacent slice when an edit obscures the section.
  const profiles=[];
  const add=(cut,s)=>{
    profiles.push({z:cut.z,limit:current.limit,wing:s.isWing,upper:s.top,lower:s.bottom,chord:s.chord,
      x:s.xs.map(x=>(x-s.front)/s.chord)});
  };
  if(candidate.length){
    for(const fraction of state.inlet?[.66,-.66,.37,-.37]:[.66,.37,.89]){
      const target=.5*state.span*fraction;
      const cut=candidate.reduce((a,b)=>Math.abs(a.z-target)<Math.abs(b.z-target)?a:b);
      if(Math.abs(cut.z-target)<.026*state.span&&!profiles.some(p=>p.z===cut.z))
        add(cut,cut.surfaces.find(s=>s.isWing));
    }
  }
  const center=solved.reduce((a,b)=>Math.abs(a.z)<Math.abs(b.z)?a:b);
  if(!profiles.length||Math.abs(center.z)<.01)add(center,center.surfaces[0]);
  const wakeCuts=noWind?null:wakeSections(planes,sides,state);
  const wakeCut=wakeCuts?.wing??wakeCuts?.body??wakeCuts?.tail??wakeCuts?.boom;
  return {cp,traces,propulsion,alpha,tilt,noWind,wakeCut,wakeCuts,inlet:state.inlet,...comparison,profile:profiles[0],profiles,sections:planes.length+model.sides.sections,
    panels:model.sides.panels+planes.reduce((n,k)=>n+k.field.panels.length,0)};
}
