// Direct triangle/plane intersections, in units of one aircraft envelope.
// Only the static external skin supplies pressure contours. Rotor inflow
// is sampled separately at the actual actuator locations.
import {diskPose,inletVector} from './section_geometry.js';
import {rotorSetup,solveDrives,wakeAt} from './powered_wake.js';
import {incidentField,prepareContours} from './potential_flow.js';

const {min,max,abs,cos,PI,hypot}=Math;
const RAD=PI/180;
function bracket(a,x){
  let lo=0,hi=a.length;
  while(lo<hi){
    const m=(lo+hi)>>1;
    if(a[m]<x)lo=m+1;else hi=m;
  }
  return lo;
}

export function analysisGeometry(d,g){
  const b=g.extent_m;
  return {span:d.span_m/b,beam:d.width_m/b,length:d.length_m/b,height:g.height_m/b,
    wing:g.wing?{x:-g.wing_x_m/b,y:g.wing_z_m/b,chord:g.chord_m/b,
      sweep:Math.tan(d.sweep_deg*RAD),dihedral:Math.tan(d.dihedral_deg*RAD)}:null,
    drives:g.motors.map(m=>Math.abs(m.y)/b)};
}

// Densify stations around the cabin, spar joints, wingtips and smoke rakes.
// Both sides of the aircraft are cut, even where the source is almost symmetric.
function stations(g){
  const cuts=[0];
  function mirror(z){if(z>.00005)cuts.push(z,-z);}
  const side=g.span*.5;
  const total=18;
  for(let i=1;i<=total;i++)mirror(side*(1-.0003)*i/total);
  for(const f of [.1,.24,.38,.48,.56,.68,.78,.87,.94,.978,.996,1.035])mirror(f*g.beam*.5);
  if(g.wing)for(const f of [.37,.66,.89,.968])mirror(f*side);
  for(const z of g.drives)for(const dz of [-.021,0,.021])mirror(z+dz);
  return [...new Set(cuts)].sort((a,b)=>a-b);
}

function cut(geo,at,horizontal=false){
  const Y=horizontal?2:1,Z=horizontal?1:2;
  const result=at.map(()=>[]);
  for(const {pos:v,idx,role} of geo){
    const n=idx?.length??v.length/3;
    for(let k=0;k<n;k+=3){
      const ia=idx?3*idx[k]:3*k,ib=idx?3*idx[k+1]:ia+3,ic=idx?3*idx[k+2]:ia+6;
      const a=v[ia+Z],b=v[ib+Z],c=v[ic+Z],lo=min(a,b,c),hi=max(a,b,c);
      if(hi-lo<1e-8)continue;
      for(let j=bracket(at,lo);j<at.length&&at[j]<hi;j++){
        const z=at[j];
        // The half-open rule avoids double-counting coplanar edges.
        const A=a>z,B=b>z,C=c>z;
        const u=A===B?ic:A===C?ib:ia, q=u===ia?ib:ia,r=u===ic?ib:ic;
        const s=(z-v[u+Z])/(v[q+Z]-v[u+Z]),t=(z-v[u+Z])/(v[r+Z]-v[u+Z]);
        let x0=-(v[u]+(v[q]-v[u])*s),y0=v[u+Y]+(v[q+Y]-v[u+Y])*s;
        let x1=-(v[u]+(v[r]-v[u])*t),y1=v[u+Y]+(v[r+Y]-v[u+Y])*t;
        if(x0>x1){[x0,x1]=[x1,x0];[y0,y1]=[y1,y0];}
        if(x1-x0>1e-8)result[j].push({x0,y0,x1,y1,role});
      }
    }
  }
  return result;
}

// The model can contain canopy seams, flap gaps and gimbal cut-outs. An
// inviscid contour must have a connected outer skin: span interior seams
// with the convex envelope of the measured section. Preserve the concave
// lower surface of a complete airfoil.
function fairSkin(values,xs,sign){
  const edge=[];
  for(let i=0;i<xs.length;i++){
    while(edge.length>=2){
      const a=edge.at(-2),b=edge.at(-1);
      if(sign*((values[b]-values[a])*(xs[i]-xs[b])-(values[i]-values[b])*(xs[b]-xs[a]))>0)break;
      edge.pop();
    }
    edge.push(i);
  }
  for(let j=1;j<edge.length;j++){
    const a=edge[j-1],b=edge[j];
    for(let i=a+1;i<b;i++)values[i]=values[a]+(values[b]-values[a])*(xs[i]-xs[a])/(xs[b]-xs[a]);
  }
}

function contour(lines,z,shape,number){
  const front=lines[0].x0,back=Math.max(...lines.map(l=>l.x1)),chord=back-front;
  if(chord<.003)return null;
  const divisions=number;
  const upper=[],lower=[],xs=[];
  let ymin=Infinity,ymax=-Infinity;
  for(let j=0;j<=divisions;j++){
    const f=(1-cos(PI*j/divisions))*.5;
    const x=front+f*chord;
    let peak=-Infinity,base=Infinity;
    for(const l of lines){
      if(x<l.x0-1e-7||x>l.x1+1e-7)continue;
      const h=l.y0+(l.y1-l.y0)*max(0,min(1,(x-l.x0)/(l.x1-l.x0)));
      peak=max(peak,h);base=min(base,h);
    }
    if(peak<base)continue;
    if(j===0||j===divisions)peak=base=(peak+base)*.5;
    upper.push(peak);lower.push(base);xs.push(x);
    ymin=min(ymin,base);ymax=max(ymax,peak);
  }
  if(xs.length<8||ymax-ymin<.00008)return null;
  // Reject almost flat decals and open seams. Smooth high frequency seams
  // only; preserve the leading edge, camber, thickness and trailing edge.
  const end=xs.length-1;
  let volume=0;
  for(let j=1;j<=end;j++)volume+=(upper[j]-lower[j])*(xs[j]-xs[j-1]);
  if(volume<chord*chord*.002)return null;
  const joint=abs(z)<shape.beam*.54;
  const main=shape.wing;
  const x25=front+.25*chord;
  const distance=main?abs(main.x+abs(z)*main.sweep-x25):Infinity;
  const identified=lines.some(l=>l.role==='wing');
  // The joined-wing library batches the fore and aft spars in one mesh.
  // Classify the section, not the batch: near a tip the aft plane may be
  // wider than the primary and appear first in the volume ordering.
  const joined=lines.some(l=>l.role==='joined');
  const high=joined&&main&&.5*(ymin+ymax)>main.y+abs(z)*main.dihedral+main.chord*.36;
  const tail=lines.some(l=>l.role==='tail')||high;
  const isWing=!!(main&&!tail&&!lines.some(l=>l.role==='support')&&(identified||(!joint&&distance<main.chord*.74))&&chord<main.chord*1.9);
  const boom=lines.some(l=>l.role==='boom'||l.role==='support')||
    (!main&&abs(z)>shape.beam*.52);
  const role=tail?'tail':boom?'boom':isWing?'wing':'body';
  const lift=!!(main&&!joint&&(isWing||lines.some(l=>l.role==='tail')||
    (front>shape.length*.16&&abs(z)>shape.beam*.20))&&(ymax-ymin)/chord<.42);
  const incomplete=upper.slice(2,-2).some((top,i)=>top-lower[i+2]<chord*.0002);
  if(!lift||incomplete){
    fairSkin(upper,xs,1);fairSkin(lower,xs,-1);
  }
  if(!lift){
    // Fair a blunt cut end over several panels, with a finite nose radius.
    for(const base of [0,end]){
      const direction=base===0?1:-1;
      const j=base+direction*3;
      const m=.5*(upper[j]+lower[j]);
      const depth=.5*(upper[j]-lower[j]);
      if(depth<chord*.008)continue;
      const edge=.5*(upper[base]+lower[base]);
      const center=max(m-.45*depth,min(m+.45*depth,edge));
      for(let k=0;k<3;k++){
        const i=base+direction*k;
        const fraction=(xs[i]-xs[base])/(xs[j]-xs[base]);
        const y=center+(m-center)*fraction;
        const radius=depth*Math.sqrt(fraction*(2-fraction));
        upper[i]=y+radius;
        lower[i]=y-radius;
      }
    }
  }
  for(const [v,other,sign] of [[upper,lower,1],[lower,upper,-1]]){
    const original=v.slice();
    for(let j=1;j<end;j++){
      const a=original[j-1],b=original[j+1];
      const straight=a+(b-a)*(xs[j]-xs[j-1])/(xs[j+1]-xs[j-1]);
      const blend=lift?.12:.34;
      v[j]=v[j]*(1-blend)+straight*blend;
      if((v[j]-other[j])*sign<chord*.00035)v[j]=other[j]+sign*chord*.00035;
    }
  }
  const loop=[];
  for(let j=end;j>=0;j--)loop.push([xs[j],upper[j]]);
  for(let j=1;j<=end;j++)loop.push([xs[j],lower[j]]);
  return {loop,xs,upper,lower,front,back,chord,lift,isWing,volume,role};
}

export function sliceGeometry(geo,g){
  const at=stations(g);
  // Arm hardware is often under a lifting surface and longitudinally
  // overlaps it. Never close the gap between the two into a solid wing.
  const slices=cut(geo.filter(m=>m.role!=='support'),at);
  const mounts=cut(geo.filter(m=>m.role==='support'),at);
  const prepared=[];
  for(let i=0;i<at.length;i++){
    // Long legs and camera mounts in batched library meshes are not
    // external aerodynamic sections. Exclude them before closing the skin.
    const lines=slices[i].filter(l=>{
      if(l.role==='tail'&&abs(at[i])<g.beam*.34)return false;
      if(!g.wing&&max(l.y0,l.y1)<-g.height*.41)return false;
      if(g.wing&&abs(at[i])>g.beam*.501&&max(l.y0,l.y1)<g.wing.y-.127*g.wing.chord&&
        abs(.5*(l.x0+l.x1)-g.wing.x)<g.wing.chord*1.1&&l.role==='body')return false;
      return true;
    }).sort((a,b)=>a.x0-b.x0);
    const groups=[];
    let end=-Infinity;
    for(const l of lines){
      if(l.x0>end+.001)groups.push([]);
      end=max(end,l.x1);
      groups.at(-1).push(l);
    }
    const bodies=groups.map(group=>contour(group,at[i],g,32)).filter(b=>b&&b.chord>.016&&b.volume>3e-5)
      .sort((a,b)=>b.volume-a.volume).slice(0,3);
    const retained=bodies.filter(b=>b.role==='tail'||b.volume>.035*bodies[0].volume);
    // Dedicated arm cuts are used for a rake around each boom, without
    // perturbing the reference airfoil sections used by the pressure graph.
    if(retained.length)prepared.push({z:at[i],bodies:retained});
    const support=mounts[i].sort((a,b)=>a.x0-b.x0);
    if(support.length){
      const arm=contour(support,at[i],g,20);
      if(arm&&arm.chord>.018&&arm.volume>1.e-5)
        prepared.push({z:at[i],bodies:[arm],support:true});
    }
  }
  return prepared;
}

function surfaceValues(body,panels){
  const {start,section:s}=body;
  const n=s.xs.length-1;
  const top=[],bottom=[];
  for(let j=0;j<=n;j++){
    const a=max(0,j-1),b=min(n-1,j);
    top.push(.5*(panels[start+n-a-1].cp+panels[start+n-b-1].cp));
    bottom.push(.5*(panels[start+n+a].cp+panels[start+n+b].cp));
  }
  // A single value at the geometric seam avoids discontinuities at the nose.
  top[0]=bottom[0]=(top[0]+bottom[0])*.5;
  return {...s,top,bottom};
}

export function sectionIncident(state,z){
  const w=state.wing;
  const wing=w?{x:w.x+abs(z)*w.sweep,y:w.y+abs(z)*w.dihedral,chord:w.chord}:null;
  return incidentField({...state,wing},z);
}

export function evaluateSections(cuts,state){
  const solved=[];
  for(const cut of cuts){
    const {z,bodies}=cut;
    const incident=sectionIncident(state,z);
    // The geometric trailing edge is not the outflow in a broadside
    // or reverse stream. Blend towards closed non-lifting contours there.
    const lift=state.inlet?min(1,max(0,state.inlet.along*2)):1;
    const relax=lift<1&&bodies.some(s=>s.lift);
    if(relax)cut.closed??=prepareContours(bodies.map(s=>({...s,lift:false})));
    if(!relax||lift>0)cut.operator??=prepareContours(bodies);
    const field=(!lift&&relax?cut.closed:cut.operator)?.(incident);
    if(field&&relax&&lift>0){
      const closed=cut.closed?.(incident);
      if(closed)for(let i=0;i<field.panels.length;i++){
        const p=field.panels[i],q=closed.panels[i];
        p.source=q.source+lift*(p.source-q.source);
        p.gamma*=lift;
        p.speed=q.speed+lift*(p.speed-q.speed);
        p.cp=1+p.head-p.speed*p.speed;
      }
    }
    if(!field)continue;
    const surfaces=field.bodies.map(b=>surfaceValues(b,field.panels));
    solved.push({z,surfaces,field,support:cut.support});
  }
  return solved;
}

function onSection(section,x,y,ny,weights=null,offset=0){
  let value=null,best=Infinity;
  for(const {xs,front,back,chord,upper,lower,top,bottom,slot} of section.surfaces){
    if(x<front-.065*chord||x>back+.065*chord)continue;
    const j=min(xs.length-1,max(1,bracket(xs,x))),i=j-1;
    const f=min(1,max(0,(x-xs[i])/(xs[j]-xs[i])));
    const hi=upper[i]+f*(upper[j]-upper[i]),lo=lower[i]+f*(lower[j]-lower[i]);
    const dist=min(abs(y-hi),abs(y-lo));
    if(dist>=best||dist>max(.011,min(.038,chord*.18)))continue;
    best=dist;
    // Blend the two branches at rounded ends, without mixing opposite
    // surfaces on a thin lifting section.
    const weight=(abs(ny)>.58?ny>0:y>=(hi+lo)*.5)?1:0;
    const t=abs(ny)>.58||hi-lo<.0001?weight:max(0,min(1,(y-lo)/(hi-lo)));
    if(weights){
      // Zero denotes a vertex with no usable sample on this side.
      weights[offset]=slot+i+1;weights[offset+1]=f;weights[offset+2]=t;
    }else{
      const u=top[i]+f*(top[j]-top[i]),l=bottom[i]+f*(bottom[j]-bottom[i]);
      value=l+(u-l)*t;
    }
  }
  return value;
}

// Cross-sections parallel to the floor resolve the sides of a cabin and the
// upright returns of a joined wing. Retain their geometry and unit-wind
// solutions. Only the right-hand side changes in a powered stream.
function transverseCuts(geo,g,role,sign,inner=false){
  const meshes=geo.filter(m=>m.role===role);
  let low=Infinity,high=-Infinity;
  const tip=g.span*.416,fin=role==='tail';
  const include=(x,y,z)=>fin?y>g.height*.28&&abs(z)<g.beam*.25:
    inner?sign*z>.002&&sign*z<.16*g.span&&x>g.length*.16:!sign||sign*z>tip;
  for(const {pos:v} of meshes)for(let j=0;j<v.length;j+=3){
    if(!include(-v[j],v[j+1],v[j+2]))continue;
    low=min(low,v[j+1]);high=max(high,v[j+1]);
  }
  if(high-low<.001)return [];
  const n=fin||inner?12:sign?16:30;
  const levels=Array.from({length:n},(_,i)=>low+(high-low)*(.002+.996*i/(n-1)));
  const planes=cut(meshes,levels,true);
  const result=[];
  for(const [i,lines] of planes.entries()){
    const span=lines.filter(l=>sign||fin?
      include(l.x0,levels[i],l.y0)&&include(l.x1,levels[i],l.y1):
      max(abs(l.y0),abs(l.y1))<g.beam*.55).sort((a,b)=>a.x0-b.x0);
    if(!span.length)continue;
    const shape=contour(span,0,{wing:null,beam:1,length:g.length},32);
    if(!shape||shape.chord<(sign||fin?.009:g.length*.095))continue;
    const solve=prepareContours([shape]);
    const field=solve?.((x,y,out)=>{out[0]=1;out[1]=0;});
    if(!field)continue;
    result.push({z:levels[i],surfaces:[surfaceValues(field.bodies[0],field.panels)],operator:solve,count:field.panels.length,
      field:sign||fin?field:null});
  }
  return result;
}

export function sideSections(geo,g){
  const cabin=transverseCuts(geo,g,'body',0);
  const left=transverseCuts(geo,g,'joined',-1);
  const right=transverseCuts(geo,g,'joined',1);
  const rootLeft=transverseCuts(geo,g,'joined',-1,true);
  const rootRight=transverseCuts(geo,g,'joined',1,true);
  const fin=transverseCuts(geo,g,'tail',0);
  const all=[...cabin,...left,...right,...rootLeft,...rootRight,...fin];
  return {cabin,left,right,rootLeft,rootRight,fin,sections:all.length,panels:all.reduce((t,s)=>t+s.count,0)};
}

const sideGroups=['cabin','left','right','rootLeft','rootRight','fin'];
export function sideIncident(state,y){
  const field=state.propulsion;
  if(state.inlet){
    const {u,v,w}=state.inlet,air=[0,0,0,0],scale=1/state.speed;
    return (x,z,out)=>{
      if(field)wakeAt(field,x,y,z,air);
      out[0]=u+air[0]*scale;
      out[1]=w+air[2]*scale;
      out[2]=(field?2*air[3]*scale*scale/field.setup.rho:0)-(v+air[1]*scale)**2;
    };
  }
  if(!field?.peak&&!state.normalizer)return (x,z,out)=>{out[0]=1;out[1]=0;};
  const ambient=state.normalizer?0:1;
  const scale=1/((state.normalizer||max(.05,state.speed))*cos(state.alpha)),air=[0,0,0,0];
  const vertical=state.speed*Math.sin(state.alpha);
  return (x,z,out)=>{
    if(field)wakeAt(field,x,y,z,air);
    out[0]=ambient+air[0]*scale;
    out[1]=air[2]*scale;
    const rise=air[1]+vertical;
    out[2]=ambient-1+((field?2*air[3]/field.setup.rho:0)-rise*rise+vertical**2)*scale*scale;
  };
}

export function poweredSides(sides,state){
  if(!state.inlet&&!state.propulsion?.peak&&!state.normalizer)return sides;
  const active={...sides,oblique:!!state.inlet};
  for(const key of sideGroups){
    active[key]=sides[key].map(cut=>{
      const solved=cut.operator(sideIncident(state,cut.z));
      if(!solved)return cut;
      return {...cut,field:solved,surfaces:[surfaceValues(solved.bodies[0],solved.panels)]};
    });
  }
  return active;
}

// Use the same side interpolants in the power-on and power-off fields.
// Repeating the geometric lookup per change is especially costly on glass.
export function sideSamples(samples,cuts,g,cache={}){
  if(cache.meshes!==samples){
    let offset=0;
    for(const key of sideGroups)for(const cut of cuts[key]){
      const s=cut.surfaces[0];
      s.slot=offset;offset+=s.xs.length;
    }
    cache.maps=samples.map(({pos,role,norm})=>{
      if(!norm||!['body','joined','tail'].includes(role))return null;
      const map=new Float32Array(pos.length/3*8);
      for(let i=0,k=0;i<pos.length;i+=3,k+=8){
        const x=-pos[i],y=pos[i+1],z=pos[i+2];
        const inner=abs(z)<.416*g.span;
        if(role==='joined'&&inner&&(abs(z)>.16*g.span||x<.16*g.length))continue;
        const section=role==='body'?cuts.cabin:role==='tail'?cuts.fin:
          inner?(z<0?cuts.rootLeft:cuts.rootRight):(z<0?cuts.left:cuts.right);
        let lo=0,hi=section.length;
        while(lo<hi){
          const m=(lo+hi)>>1;
          if(section[m].z<y)lo=m+1;else hi=m;
        }
        const a=section[lo-1],b=section[lo];
        if(a&&abs(a.z-y)<.032)onSection(a,x,z,norm[i+2],map,k);
        if(b&&abs(b.z-y)<.032)onSection(b,x,z,norm[i+2],map,k+3);
        if(map[k]&&map[k+3])map[k+6]=(y-a.z)/(b.z-a.z);
      }
      return map;
    });
    cache.meshes=samples;
    cache.top=new Float64Array(offset);cache.bottom=new Float64Array(offset);
  }
  const {top,bottom}=cache;
  let start=0;
  for(const key of sideGroups)for(const cut of cuts[key]){
    const s=cut.surfaces[0];
    top.set(s.top,start);bottom.set(s.bottom,start);start+=s.xs.length;
  }
  return cache.maps.map(map=>{
    if(!map)return null;
    const cp=new Float32Array(map.length/8);
    for(let i=0,k=0;i<cp.length;i++,k+=8){
      let value=NaN;
      if(map[k]){
        value=interpolate(map,k,top,bottom);
        if(map[k+3])value+=(interpolate(map,k+3,top,bottom)-value)*map[k+6];
      }else if(map[k+3])value=interpolate(map,k+3,top,bottom);
      cp[i]=value;
    }
    return cp;
  });
}

// One geometry has a fixed mapping from skin vertices to the neighbouring
// panels. Cache just those addresses and interpolation weights. Pressures
// and the side projection are still evaluated for each new flow condition.
function skinMap({pos,ny,norm},planes,side){
  const zcuts=planes.map(s=>s.z);
  const map=new Float32Array(pos.length/3*8);
  for(let i=0,k=0;i<pos.length;i+=3,k+=8){
    const x=-pos[i],y=pos[i+1],z=pos[i+2],n=ny[i/3];
    const up=bracket(zcuts,z),lo=up-1;
    if(lo>=0&&z-zcuts[lo]<.041)onSection(planes[lo],x,y,n,map,k);
    if(up<planes.length&&zcuts[up]-z<.041)onSection(planes[up],x,y,n,map,k+3);
    if(map[k]&&map[k+3])map[k+6]=(z-zcuts[lo])/(zcuts[up]-zcuts[lo]);
    if(side&&Number.isFinite(side[i/3])){
      const nz=norm[i+2];
      map[k+7]=(nz*nz+.006)/(nz*nz+n*n+.012);
    }
  }
  return map;
}

function interpolate(map,k,top,bottom){
  const i=map[k]-1,f=map[k+1],t=map[k+2];
  const u=top[i]+f*(top[i+1]-top[i]),l=bottom[i]+f*(bottom[i+1]-bottom[i]);
  return l+(u-l)*t;
}

// Interleaved display pairs are [pressure, status]. +1 is measurable, 0
// is missing and -1 is finite suction beyond the model's numerical limit.
// Keep the latter on the palette without feeding a clipped value to probes.
export function projectPressure(meshes,planes,other=[],alpha=0,cache={},display=false,limit=0,inlet=null){
  // The oblique side solve already uses the full tunnel speed.
  const q=inlet?1:cos(alpha)**2;
  const floor=-(limit||8);
  const surfaces=planes.flatMap(s=>s.surfaces);
  if(cache.meshes!==meshes||cache.sections.length!==surfaces.length||
      surfaces.some((s,i)=>cache.sections[i]!==s.xs)){
    let count=0;
    for(const s of surfaces){s.slot=count;count+=s.xs.length;}
    const main=planes.filter(s=>!s.support),arms=planes.filter(s=>s.support);
    cache.maps=meshes.map((m,i)=>skinMap(m,m.role==='support'?arms:main,other[i]));
    cache.sections=surfaces.map(s=>s.xs);
    cache.meshes=meshes;
    cache.top=new Float64Array(count);
    cache.bottom=new Float64Array(count);
  }
  const {top,bottom}=cache;
  let index=0;
  for(const s of surfaces){
    top.set(s.top,index);bottom.set(s.bottom,index);index+=s.xs.length;
  }
  return cache.maps.map((map,j)=>{
    const side=other[j];
    const cp=new Float32Array(map.length/(display?4:8));
    for(let k=0,i=0;k<map.length;k+=8,i++){
      let value=NaN;
      if(map[k]){
        value=interpolate(map,k,top,bottom);
        if(map[k+3])value+=(interpolate(map,k+3,top,bottom)-value)*map[k+6];
      }else if(map[k+3])value=interpolate(map,k+3,top,bottom);
      const weight=map[k+7];
      if(weight){
        if(value>=floor&&(limit?Number.isFinite(value):value<=1))value+=(side[i]*q-value)*weight;
        else if(weight>.12)value=side[i]*q;
        else if(!display)value=NaN;
      }
      if(!display)cp[i]=limit&&value<floor?NaN:value;
      else if(Number.isFinite(value)&&(limit||value<=1)){
        cp[2*i]=Math.max(floor,value);
        cp[2*i+1]=value<floor?-1:1;
      }
    }
    return cp;
  });
}

export function solveState(d,stats,tilt=0,wake=0,settings=null){
  const g=stats.geometry,b=g.extent_m,flow=stats.tunnel;
  const disks=g.motors.map(m=>{
    const {x,y,z,s,c}=diskPose(m,tilt);
    return {x:-x/b,y:y/b,z:z/b,sin:s,cos:c,rate:1,radius:d.diameter_m/(2*b)};
  });
  const propulsion=settings?solveDrives(rotorSetup(d,stats,tilt,flow.alpha*RAD,settings)):null;
  if(propulsion)wake=propulsion.peak;
  const inlet=propulsion?propulsion.setup.inlet:inletVector(flow,flow.alpha*RAD);
  return {...analysisGeometry(d,g),alpha:flow.alpha*RAD,speed:flow.speed,cl:flow.cl,tilt,propulsion,inlet,
    ar:stats.coefficients.ar,rotors:disks,disks:wake>.05?disks:[],wake};
}
