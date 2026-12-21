import {chamber,diskPose} from './section_geometry.js';

// The analytical flow overlay is separate from the force model. Points are
// stored in room coordinates (one unit = one design envelope), velocities in m/s.
// The free stream belongs to the tunnel. Only the obstruction and rotors rotate.
const {min,max,exp,sqrt,sin,cos,PI,abs,hypot}=Math;
const rad=PI/180;
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const norm=([x,y,z])=>{
  const n=hypot(x,y,z);
  return n>1e-8?[x/n,y/n,z/n]:[1,0,0];
};
const mix3=(a,u,b,v,c,w)=>[a[0]*u+b[0]*v+c[0]*w,a[1]*u+b[1]*v+c[1]*w,a[2]*u+b[2]*v+c[2]*w];
function smooth(t){t=min(1,max(0,t));return t*t*(3-2*t);}

// The mission follows the north axis. The sign convention is velocity of
// the air relative to the aircraft. The gust interval mirrors trials.py.
export function relativeAir(frame,wind=0,gustStart=0){
  if(frame.wind_ned_mps){
    const [north,east,down]=frame.wind_ned_mps;
    return [north-frame.north_mps,-down-frame.climb_mps,east-frame.east_mps];
  }
  const phase=frame.time_s-gustStart;
  const gust=frame.stage==='gust'&&phase>2&&phase<=6.5?7:0;
  return [-(frame.north_mps??frame.speed_mps),-(frame.climb_mps||0),wind+gust-(frame.east_mps||0)];
}

// These are columns of the same YZX matrix as the glTF root, in degrees.
export function aircraftBasis(pitch=0,bank=0,heading=0){
  const c=cos(pitch*rad),s=sin(pitch*rad),u=cos(bank*rad),v=sin(bank*rad);
  const p=cos(heading*rad),q=sin(heading*rad);
  return [[p*c,s,q*c],[-p*s*u-q*v,c*u,-q*s*u+p*v],[p*s*v-q*u,-c*v,q*s*v+p*u]];
}


// Project each actuator disk onto a plane normal to the inflow once per
// state. The component normal to the free stream bends the smoke towards
// the slipstream. A feathered disk contributes neither wake nor deflection.
function actuatorDisks(d,g,flow){
  if(flow.wake<=.05)return [];
  const [X,Y,Z]=flow.basis,b=g.extent_m;
  const peak=flow.rpm?max(1,...flow.rpm):1;
  const disks=[];
  g.motors.forEach((m,k)=>{
    const rate=flow.rpm?flow.rpm[k]/peak:1;
    if(k===flow.failed||rate<.06)return;
    const {x,y,z,s,c}=diskPose(m,flow.tilt);
    disks.push({k,rate,spin:m.spin,radius:d.diameter_m/(2*b),
      axis:mix3(X,s,Y,c,Z,0),across:mix3(X,c,Y,-s,Z,0),
      center:mix3(X,x/b,Y,y/b,Z,z/b)});
  });
  return disks;
}

function transverseWake(flow,inlet,up,side){
  const speed=hypot(...flow.air);
  return flow.disks.map(({center,axis,radius,rate})=>{
    const strength=min(1.4,2*flow.wake*rate/speed)*radius*1.27;
    return {station:dot(inlet,center),y:dot(up,center),z:dot(side,center),
      dy:dot(up,axis)*strength,dz:dot(side,axis)*strength,radius};
  });
}

function freestream(lines,d,stats,flow,compact){
  const {geometry:g,coefficients}=stats;
  const b=g.extent_m,span=d.span_m/b,chord=g.chord_m/b;
  const [X,Y,Z]=flow.basis;
  const inlet=norm(flow.air.map(v=>-v));
  // Orthogonal seed plane. A hover in a crosswind is fed from the side,
  // whereas a static wind-tunnel sweep always starts at the +X screen.
  const lateral=hypot(inlet[0],inlet[2]);
  const side=lateral>.001?[-inlet[2]/lateral,0,inlet[0]/lateral]:[0,0,1];
  const up=[-inlet[1]*side[2],lateral,inlet[1]*side[0]];
  const [fx,fy,fz]=inlet;
  const disks=transverseWake(flow,inlet,up,side);
  const reach=min(chamber.screen,1.05/max(.001,abs(fz)),.61/max(.001,abs(fy)));
  const extent=reach>.97?1:.76;
  const rows=compact?7:9,cols=compact?7:11;
  const induced=g.wing?max(-.16,min(.16,flow.cl/(PI*coefficients.ar*.81))):0;
  const sweep=Math.tan(d.sweep_deg*rad),dihedral=Math.tan((d.dihedral_deg||0)*rad);
  const lengthRadius=.52*d.length_m/b,vertical=.52*g.height_m/b,width=.52*d.width_m/b;
  const a=lengthRadius**2,c=vertical**2,e=width**2;
  const f0=dot(inlet,X),f1=dot(inlet,Y),f2=dot(inlet,Z);
  const reach2=a*f0*f0+c*f1*f1+e*f2*f2;
  // Intersect an oriented ellipsoid with planes normal to the free stream.
  // The centre of each section slides as incidence and sideslip change.
  const shift=mix3(X,a*f0/reach2,Y,c*f1/reach2,Z,e*f2/reach2);
  const count=compact?76:108;
  for(let j=0;j<cols;j++){
    const zi=j/(cols-1)*2-1;
    for(let k=0;k<rows;k++){
      const yi=k/(rows-1)*2-1;
      const z0=zi*.535*extent,y0=(yi*(.175+.15*abs(yi))+.009)*extent;
      if((zi*zi+yi*yi)>1.7)continue;
      // Fix the split direction for the whole streamline. A moving
      // cross-section centre must never swap a trace from the roof to the
      // belly between two samples at high incidence.
      const seed=mix3(up,y0,side,z0,inlet,0);
      const normal=mix3(X,dot(seed,X)/a,Y,dot(seed,Y)/c,Z,dot(seed,Z)/e);
      const radius0=sqrt(max(1.e-10,dot(normal,seed)));
      const outward=seed.map(s=>s/radius0);
      const jets=[];
      for(const disk of disks){
        const q=((y0-disk.y)**2+(z0-disk.z)**2)/(disk.radius**2);
        if(q<3.6)jets.push({disk,gain:exp(-1.04*q)});
      }
      const points=[];
      for(let i=0;i<=count;i++){
        // Finer sample spacing at the body and wing than in the settling ducts.
        const p=1-i*2/count,r=reach*p*(.48+.52*p*p);
        const throat=smooth((abs(r)-.79)/1.22);
        const contraction=1+.09*throat;
        let yo=y0*contraction,zo=z0*contraction;
        for(const {disk,gain} of jets){
          const axial=(disk.station-r)/disk.radius;
          const deflection=smooth((axial+1)/3.7)*gain*(1-throat);
          yo-=disk.dy*deflection;zo-=disk.dz*deflection;
        }
        let x=fx*r+up[0]*yo+side[0]*zo;
        let y=fy*r+up[1]*yo+side[1]*zo;
        let z=fz*r+up[2]*yo+side[2]*zo;
        let lift=0;
        if(g.wing&&abs(f0)>.32){
          const station=abs(x*Z[0]+y*Z[1]+z*Z[2]);
          const wing=g.wing_x_m/b-station*sweep;
          const distance=(wing-x*X[0]-y*X[1]-z*X[2])*Math.sign(f0);
          const height=x*Y[0]+y*Y[1]+z*Y[2]-g.wing_z_m/b-station*dihedral;
          const root=sqrt(max(0,1-(2*station/span)**2));
          const q=distance/max(.018,chord);
          const weight=root*exp(-abs(height)/.145);
          lift=weight*induced*(chord*2.2*exp(-q*q*.68)-max(0,distance)*1.7)*(1-throat);
          x+=Y[0]*lift;y+=Y[1]*lift;z+=Y[2]*lift;
        }
        // Impose clearance last, after wing lift and rotor induction.
        // Correct in the plane normal to the stream, so axial progression
        // and the position on the two screens are unchanged.
        const station=x*fx+y*fy+z*fz;
        const along=station*station/reach2;
        let block=0;
        if(along<4){
          const dx=x-shift[0]*station,dy=y-shift[1]*station,dz=z-shift[2]*station;
          const u=dx*X[0]+dy*X[1]+dz*X[2],v=dx*Y[0]+dy*Y[1]+dz*Y[2],w=dx*Z[0]+dy*Z[1]+dz*Z[2];
          const radius=u*u/a+v*v/c+w*w/e;
          const signed=(normal[0]*dx+normal[1]*dy+normal[2]*dz)/radius0;
          const influence=smooth((4-along)/2.85)*smooth((6-min(radius,radius0*radius0))/4.7);
          block=exp(-.88*along);
          const gap=sqrt(1.26*block)-signed;
          const correction=.5*(gap+sqrt(gap*gap+.25*block))*influence;
          x+=outward[0]*correction;y+=outward[1]*correction;z+=outward[2]*correction;
          block*=exp(-.24*radius);
        }
        // Blend the outer stream tubes back into the round screen. Do not
        // let a cross-flow trace show through the walls of the test section.
        if(abs(x)>chamber.halfLength-.43){
          const t=smooth((abs(x)-chamber.halfLength+.43)/.42);
          const scale=1-t*max(0,1-.59/max(.01,hypot(y,z)));
          y*=scale;z*=scale;
        }
        if(abs(y)>.67||abs(z)>1.1||abs(y)+abs(z)>1.52)continue;
        points.push([x,y,z,min(1,block+abs(lift)*6.2)]);
      }
      if(points.length>2)lines.push({points,jet:false,phase:(k*.618+j*.328+.037*j*k)%1,
        zi,yi,bright:abs(zi)<.05,sparse:abs(zi)>.05&&(j+2*k)%3===1});
    }
  }
}

// Follow air from the inlet through a disk and into its contracting wake.
// March the centreline both ways from the disk in the resultant air
// velocity. The axial component ramps through vi to 2vi. Contract the
// streamtube with increasing through-flow. The near-floor turn and signed
// swirl are display approximations, not resolved blade or wall loads.
function rotorJets(lines,flow,compact){
  const Z=flow.basis[2],count=compact?6:8;
  for(const {k,rate,radius,spin:turn,axis,across,center} of flow.disks){
    const induced=flow.wake*rate;
    const wind=hypot(...flow.air),axialShare=induced/(induced+wind*.52);
    const travel=min(1.16,max(.76,10*radius)),inlet=min(.42,2.7*radius);
    const upstream=18,downstream=46,profile=[];
    const drift=h=>flow.air.map((v,i)=>v-axis[i]*induced*(1+h/hypot(1,h)));
    const diskSpeed=hypot(...drift(0)),farSpeed=max(.05,hypot(...drift(100)));
    for(const sign of [-1,1]){
      const n=sign<0?upstream:downstream,step=sign*(sign<0?inlet:travel)/n;
      let [x,y,z]=center;
      for(let i=0;i<=n;i++){
        const t=step*i,q=i/n,h=t/radius;
        if(i){
          const dir=norm(drift((t-step*.5)/radius));
          x+=step*dir[0];y+=step*dir[1];z+=step*dir[2];
        }
        const velocity=hypot(...drift(h));
        const ratio=sqrt(diskSpeed/max(.02,velocity));
        // Far upstream a static disk draws from a broad reservoir. Do
        // not let that ideal, unbounded inlet extend past adjacent disks.
        const inletRatio=1+.59*Math.tanh((ratio-1)/.59);
        const contraction=sign<0?inletRatio:min(1.6,ratio+.19*q*q*axialShare);
        // Ease in the tangential component through the disk. An abrupt
        // angular-speed jump gives the streamlines a visible corner at the hub.
        const spin=-(turn||1)*axialShare*(h>0?
          2.3*Math.log1p(.56*h)-.297*(1-exp(-4*h)):.1*h);
        profile[upstream+sign*i]={x,y,z,spin,t,r:radius*contraction,
          speed:max(.12,min(2,velocity/farSpeed))};
      }
    }
    for(let j=0;j<count;j++){
      const points=[];
      for(const station of profile){
        const {r,spin,t}=station;
        const angle=j/count*2*PI+.44+spin;
        const tube=r*(j%2?.47:.81);
        const side=tube*cos(angle),out=tube*sin(angle);
        let x=station.x+across[0]*side+Z[0]*out;
        let y=station.y+across[1]*side+Z[1]*out;
        let z=station.z+across[2]*side+Z[2]*out;
        const floor=chamber.deck+.019;
        if(y<floor+.11){
          const dist=floor+.11-y;
          const spread=dist*dist/(dist+.13);
          x+=spread*cos(angle);z+=spread*sin(angle);
          y=floor+.11*exp(-dist/.11);
        }
        if(abs(z)>1.06||abs(y)+abs(z)>1.48||y>.649||abs(x)>1.78){
          if(t<0)continue;
          break;
        }
        points.push([x,y,z,rate,station.speed,t]);
      }
      if(points.length>2)lines.push({points,jet:true,motor:k,rake:'rotor',phase:(j*.318+k*.37)%1,
        bright:false,detail:j%2===1,sparse:j%3===2});
    }
  }
}

export function streamlines(d,stats,{speed=0,air=[-speed,0,0],basis=aircraftBasis(),tilt=0,
    wake=0,cl=0,failed=null,rpm=null,sectionLines=null},compact=false){
  const lines=[],flow={air,basis,cl,tilt,wake,failed,rpm};
  flow.disks=actuatorDisks(d,stats.geometry,flow);
  if(sectionLines)lines.push(...sectionLines);
  else if(hypot(...air)>.04)freestream(lines,d,stats,flow,compact);
  if(wake>.05)rotorJets(lines,flow,compact);
  return lines;
}

// Keep both banks visible in the overview. A focused rake retains the
// secondary stations without rebuilding the underlying panel solution.
export function selectTraces(paths,rake='all',testing=true){
  if(!testing)return paths.filter((line,i)=>line.jet?!line.detail:
    (line.bright||(!line.sparse&&i%5===0)));
  if(rake==='overview'){
    // Preserve each part, both sides, and opposing seeds on every active
    // disk. Use stable identities so a blocked path cannot reorder its neighbours.
    return paths.filter(l=>!l.detail&&!l.secondary);
  }
  if(rake==='all')return paths.filter(l=>!l.detail);
  if(rake==='front')return paths.filter(l=>l.jet&&l.front).map(l=>({...l,focused:true}));
  return paths.filter(l=>l.rake===rake).map(l=>({...l,focused:true}));
}

// Compress the display time scale for readability. Physical force, RPM and
// velocity readouts are not changed. A stopped source has no phase drift.
export function displaySpeed(speed,b){
  return speed>0?2.65*speed/(speed+2.6*b):0;
}


// Preserve the sense of rotation at low refresh rates. The distance between
// consecutive frames must be less than half a blade pitch, even at 8× replay.
export function rotorStep(rpm,blades,dt){
  return min(max(0,rpm)*PI/30*dt,15*dt,PI*.68/blades);
}

// Tiling density field for backlit tracer smoke. Generate it once per
// renderer. Turbulence is advected along each path, never in screen space.
function densityTexture(T){
  let seed=25481;
  const size=256,map=new Uint8Array(size*size);
  const grids=[8,16,32,64,128].map(n=>{
    const grid=Float32Array.from({length:n*n},()=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;
    });
    const at=(x,y)=>grid[(y%n)*n+x%n];
    return (i,j)=>{
      const u=i*n/size,v=j*n/size,x=Math.floor(u),y=Math.floor(v);
      const a=smooth(u-x),b=smooth(v-y);
      return (at(x,y)*(1-a)+at(x+1,y)*a)*(1-b)+(at(x,y+1)*(1-a)+at(x+1,y+1)*a)*b;
    };
  });
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    let d=0;
    for(let k=0;k<grids.length;k++)d+=grids[k](i,j)*(.505/2**k);
    map[j*size+i]=Math.round(d*255);
  }
  const texture=new T.DataTexture(map,size,size,T.RedFormat,T.UnsignedByteType);
  texture.generateMipmaps=true;
  texture.wrapS=texture.wrapT=T.RepeatWrapping;
  texture.minFilter=T.LinearMipmapLinearFilter;texture.magFilter=T.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

export function flowMesh(T){
  // One persistent indexed ribbon buffer. The vertex shader expands the
  // centreline towards the viewing plane, including perspective and occlusion.
  const density=densityTexture(T);
  const material=new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
    blending:T.NormalBlending,toneMapped:false,
    uniforms:{density:{value:density},airOpacity:{value:1},smokeMode:{value:1},front:{value:8},jetFront:{value:8},advection:{value:new T.Vector2()},viewport:{value:800},amount:{value:1}},
    vertexShader:`
      attribute vec4 tangentSide;
      attribute vec4 seed;
      attribute vec4 profile;
      attribute float curl;
      varying float turn;
      varying vec4 tube;
      varying vec4 trace;
      uniform float viewport;
      uniform float smokeMode;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        vec3 t=mat3(modelViewMatrix)*tangentSide.xyz;
        vec3 side=cross(p.xyz,t);
        float pixel=2.*max(.001,-p.z)/(viewport*projectionMatrix[1][1]);
        float jet=step(0.,seed.y);
        float scale=clamp(viewport/830.,1.,1.55);
        float width=smokeMode>.5?max(pixel*1.45,profile.x*(.98+.62*smoothstep(.38,.96,profile.y))):
          pixel*scale*mix(2.45,3.1,jet);
        p.xyz+=side*inversesqrt(max(dot(side,side),1e-13))*width*tangentSide.w;
        gl_Position=projectionMatrix*p;
        // Avoid stacking a dozen smoke sheets across the cabin in a
        // side or plan view. Preserve the central cut through the body.
        vec3 sight=normalize(cameraPosition);
        float sideView=smoothstep(.76,.99,abs(sight.z));
        float planView=smoothstep(.76,.99,abs(sight.y));
        float level=mix(1.,.53,sideView*smoothstep(.01,.2,abs(profile.z)));
        level*=mix(1.,.55,planView*smoothstep(.01,.24,abs(profile.w)));
        // In a side view the two motor banks project onto one another.
        // Soften the far bank without changing any of the sampled paths.
        if(smokeMode>.5&&jet>.5){
          level*=mix(.82,cameraPosition.z*profile.z<0. ? .47 : .79,sideView);
        }
        turn=curl;
        tube=vec4(tangentSide.w,profile.y,seed.y*level,seed.w);
        float viewAngle=length(side)/max(1.e-8,length(t)*length(p.xyz));
        trace=vec4(seed.x,seed.z,width/pixel,viewAngle);
      }
    `,
    fragmentShader:`
      uniform vec2 advection;
      uniform float amount;
      uniform sampler2D density;
      uniform float smokeMode;
      uniform float front;
      uniform float jetFront;
      varying float turn;
      uniform float airOpacity;
      varying vec4 tube;
      varying vec4 trace;
      void main(){
        float along=tube.y;
        float jet=step(0.,tube.z);
        float strength=abs(tube.z)*mix(airOpacity,1.,jet);
        // A negative distance tag identifies a coherent wing/rotor strand.
        float strand=step(tube.w,-.5);
        float rotor=step(1.5,abs(tube.w));
        float packet=mix(.94,.54,jet);
        float travelled=mix(advection.x,advection.y,jet);
        float phase=(trace.x-travelled)/packet+trace.y;
        // The rounded bright end is downstream. Diffuse smoke trails behind it.
        float a=fract(phase);
        float across=abs(tube.x);
        float decorrelate=trace.y;
        // Roll off opacity looking straight down a sheet. More sheets
        // overlap at these angles, even at the same tunnel conditions.
        float weight=smoothstep(.015,.16,trace.w)*.76+.24;
        float distanceToDisk=abs(tube.w)-2.;
        float powered=smoothstep(distanceToDisk-.09,distanceToDisk+.11,jetFront);
        float arrival=mix(smoothstep(trace.x-.27,trace.x+.06,front),powered,jet);
        vec3 spinInk=mix(vec3(.03,.86,1.),vec3(1.,.44,.08),step(0.,turn));
        float spinMix=.92*smoothstep(.02,.145,abs(turn));
        if(smokeMode>.5){
          float x=(trace.x-travelled)/packet;
          vec2 q=vec2(x*.41+decorrelate,tube.x*.132+decorrelate);
          float n=texture2D(density,q).r;
          float ripple=texture2D(density,q*vec2(2.13,3.1)+vec2(-x*.21,n*.086)).r;
          float wave=n*.67+ripple*.33;
          float mixdown=smoothstep(.30,.73,wave);
          float swell=.12+.88*smoothstep(.32,.94,along);
          float twist=sin(7.54*x+24.*decorrelate+wave*1.4)*.43+sin(x*15.1+n*1.4)*.18;
          float side=tube.x+(.5-wave)*(.09+.83*swell)+twist*(.05+swell*.18);
          float spread=exp(-side*side*(10.-5.*mixdown));
          float wisp=exp(-side*side*43.);
          float cloud=(.16+.84*mixdown)*spread;
          float puff=smoothstep(.14,.86,a)*(1.-smoothstep(.80,1.,a));
          float edge=smoothstep(0.,.026,along)*(1.-smoothstep(mix(.925,.77,jet),1.,along));
          float fog=cloud*(.55+.37*puff)+wisp*(.21+.22*puff)*(1.-.78*swell);
          vec3 tint=mix(vec3(.78,.925,.997),vec3(1.,.81,.48),rotor);
          tint=mix(tint,spinInk,spinMix);
          tint=mix(tint,vec3(1.),.53*wisp*wave);
          gl_FragColor=vec4(tint,arrival*weight*strength*amount*edge*fog*(1.-smoothstep(.69,1.,across)));
          return;
        }
        // Keep a continuous anti-aliased path over light and dark Cp bands.
        // A faster bright head indicates direction without moving the path.
        float px=across*trace.z;
        float veil=smoothstep(.27,.89,a)*(1.-smoothstep(.89,1.,a));
        float tip=smoothstep(.84,.923,a)*(1.-smoothstep(.923,.989,a));
        float radius=trace.z*mix(.18,.149,jet)*(.84+.48*veil+.32*tip);
        radius+=.14*strand;
        float aa=clamp(.55*fwidth(px),.48,1.);
        float core=1.-smoothstep(radius-aa,radius+aa,px);
        float rim=1.-smoothstep(radius+.09,radius+.62,px);
        // Long fades suit inflow lines but can erase a short strand on
        // either side of a wing. Keep the dark rim over pale pressure bands.
        float fade=jet*(1.-strand);
        float edge=smoothstep(0.,mix(.062,.29,fade),along)*(1.-smoothstep(mix(.89,.67,fade),1.,along));
        vec3 base=mix(vec3(.34,.86,1.),vec3(1.,.69,.22),rotor);
        base=mix(base,spinInk,spinMix);
        vec3 ink=mix(base,vec3(1.),.54*veil+.42*tip);
        vec3 color=mix(vec3(.028,.126,.185),ink,core);
        float beam=mix(.47,.83,core)*mix(.83,.35,jet)+.66*veil+.43*tip;
        float glow=exp(-4.6*across*across)*veil*mix(.12,.22,jet);
        color=mix(ink,color,rim);
        float opacity=glow+max(beam,strand*(.58+.24*core))*rim;
        gl_FragColor=vec4(color,clamp(arrival*weight*strength*amount*edge*opacity,0.,1.));
      }
    `
  });
  material.addEventListener('dispose',()=>density.dispose());
  const geo=new T.BufferGeometry(),mesh=new T.Mesh(geo,material);
  mesh.frustumCulled=false;mesh.renderOrder=2;
  const capacity=32768;
  function attribute(name,n){
    const a=new T.BufferAttribute(new Float32Array(capacity*n),n).setUsage(T.DynamicDrawUsage);
    geo.setAttribute(name,a);return a;
  }
  const position=attribute('position',3),direction=attribute('tangentSide',4);
  const seed=attribute('seed',4),profile=attribute('profile',4),curl=attribute('curl',1);
  const index=new T.BufferAttribute(new Uint16Array(capacity*3),1).setUsage(T.DynamicDrawUsage);
  geo.setIndex(index);geo.setDrawRange(0,0);
  function set(lines){
    let n=0,k=0;
    for(const {points,samples,jet,curl:hasCurl,filament,tip,phase,bright,sparse,zi=0,yi=0,rake,focused,anchor,reach} of lines){
      const count=samples?samples.length/7:points.length;
      if(n+count*2>capacity)break;
      let along=0;
      const disk=rake==='rotor',primary=bright||rake==='tail';
      const strength=filament?1.34:tip?1.17:focused?1.08:rake?(disk?.95:primary?1:.86):sparse?.27:bright?.84:.57;
      const width=filament?.005:rake?(disk?.009:primary?.007:.0058):sparse?.0034:bright?.009:.006;
      for(let i=0;i<count;i++){
        const a=max(0,i-1),b=min(count-1,i+1);
        const start=samples||points[a],end=samples||points[b],p=samples||points[i];
        const j=samples?7*a:0,l=samples?7*b:0,o=samples?7*i:0;
        const x=p[o],y=p[o+1],z=p[o+2],rate=p[o+4]??1,distance=p[o+5]??0,gap=p[o+6];
        const size=gap==null?width:Math.min(width,Math.max(.00145,.47*gap));
        const opacity=anchor===undefined?strength:strength*(1-smooth((abs(x-anchor)/reach-1.05)/1.36));
        along+=hypot(x-start[j],y-start[j+1],z-start[j+2])/rate;
        for(let side=-1;side<=1;side+=2){
          position.setXYZ(n,x,y,z);
          curl.setX(n,hasCurl?p[o+3]:0);
          direction.setXYZW(n,end[l]-start[j],end[l+1]-start[j+1],end[l+2]-start[j+2],side);
          const tag=disk?2+abs(distance):0;
          seed.setXYZW(n,along,jet?opacity:-opacity,phase,filament?-tag:tip?-1:tag);
          profile.setXYZW(n,size,i/(count-1),focused&&!jet?0:zi,focused?0:yi);
          n++;
        }
        if(i){
          const a=n-4,ix=index.array;
          ix[k++]=a;ix[k++]=a+1;ix[k++]=a+2;
          ix[k++]=a+2;ix[k++]=a+1;ix[k++]=a+3;
        }
      }
    }
    for(const a of [position,direction,seed,profile,curl,index]){
      a.clearUpdateRanges();a.addUpdateRange(0,a===index?k:n*a.itemSize);a.needsUpdate=true;
    }
    geo.setDrawRange(0,k);
  }
  function advance(dt,wind,down,height,amount,smoke,front,airOpacity,jetFront=8){
    const u=material.uniforms,d=u.advection.value;
    d.x=(d.x+wind*dt)%(.94*1024);d.y=(d.y+down*dt)%(.54*1024);
    u.viewport.value=height;u.amount.value=amount;
    u.smokeMode.value=smoke?1:0;u.front.value=front;u.jetFront.value=jetFront;u.airOpacity.value=airOpacity;
  }
  return {mesh,set,advance};
}
