import {panelField} from './potential_flow.js';
import {sectionIncident,sideIncident} from './surface_sections.js';
import {smokeRakes} from './tracer_paths.js';
import {trailingPair,trailingPaths} from './wing_wake.js';
import {propellerTraces} from './powered_traces.js';

export function integrateTraces(planes,sides,state,barrier,compact,lane=0,count=1){
  const power=state.propulsion;
  const floor=power?.setup.ground?-power.setup.floor+.004:-Infinity;
  const lines=power&&state.speed<=.04?[]:smokeRakes(planes,state,sides,barrier,floor,lane,count);
  const pair=trailingPair(planes,state);
  if(pair)for(const line of trailingPaths(pair,state,barrier,floor,compact,lane,count)){
    line.phase=(.173+.381966*lines.length)%1;
    lines.push(line);
  }
  if(power)lines.push(...propellerTraces(power,planes,barrier,compact,lane,count,pair));
  return lines;
}

// Oblique streams also need the horizontal cabin cut. Send its solved
// strengths exactly as for the middle rake of each upright.
const uprights=['fin','rootLeft','rootRight','left','right'];
export function tracePacket(planes,sides,cache){
  const cuts=planes.slice();
  const keys=[];
  for(const key of sides.oblique?[...uprights,'cabin']:uprights){
    const group=sides[key];
    if(!group?.length)continue;
    keys.push(key);cuts.push(group[Math.floor(group.length*.56)]);
  }
  const changed=cache.cuts?.length!==cuts.length||cuts.some((c,i)=>cache.cuts[i]!==c.surfaces[0].xs);
  let layout;
  if(changed){
    cache.cuts=cuts.map(c=>c.surfaces[0].xs);
    layout={keys,cuts:cuts.map(({z,support,surfaces,field})=>({
      z,support,panels:field.panels,
      surfaces:surfaces.map(({front,back,chord,upper,lower,xs,role,volume})=>
        ({front,back,chord,upper,lower,xs,role,volume}))
    }))};
    cache.strengths=new Float64Array(2*cuts.reduce((n,c)=>n+c.field.panels.length,0));
  }
  // postMessage takes a snapshot for each lane. Reuse the sender's storage.
  const strengths=cache.strengths;
  let n=0;
  for(const cut of cuts)for(const p of cut.field.panels){
    strengths[n++]=p.source;strengths[n++]=p.gamma;
  }
  return {layout,strengths};
}

export function traceFields({cuts,keys},strengths,state){
  const planes=[],sides={};
  let offset=0;
  for(let i=0;i<cuts.length;i++){
    const cut=cuts[i],panels=cut.panels;
    const key=keys[i-(cuts.length-keys.length)];
    for(const p of panels){
      p.source=strengths[offset++];p.gamma=strengths[offset++];
    }
    const incident=key?sideIncident(state,cut.z):sectionIncident(state,cut.z);
    cut.field={...panelField(panels,incident),panels};
    if(key)sides[key]=[cut];
    else planes.push(cut);
  }
  return {planes,sides};
}

// The original phase is the ordinal of a *successful* rake. A blocked
// nozzle can disappear, so determine that ordinal after the workers join.
export function joinTraces(parts){
  const all=parts.flat().sort((a,b)=>Number(a.jet)-Number(b.jet)||a.order-b.order);
  for(let i=0;i<all.length;i++){
    if(!all[i].jet)all[i].phase=(.173+.381966*i)%1;
    delete all[i].order;
  }
  return all;
}

// Layout: xyz, intensity (signed rotation for tips and rotors), speed, disk
// distance and clearance. Transfer as one buffer instead of cloning points.
export function packTraces(lines){
  const samples=new Float64Array(7*lines.reduce((n,line)=>n+line.points.length,0));
  let k=0;
  for(const line of lines){
    const begin=k;
    for(const p of line.points){
      for(let j=0;j<7;j++)samples[k++]=p[j];
    }
    line.samples=samples.subarray(begin,k);
    delete line.points;
  }
  return samples.buffer;
}
