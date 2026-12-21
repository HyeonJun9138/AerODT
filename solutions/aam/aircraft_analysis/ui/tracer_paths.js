import {incidentField} from './potential_flow.js';
import {guideRake} from './airframe_clearance.js';
import {chamber} from './section_geometry.js';
import {obliqueRakes} from './oblique_traces.js';

const {sin,cos,hypot,min,max,abs}=Math;

function skinBounds(s,x){
  if(x<s.front||x>s.back)return null;
  let left=0,right=s.xs.length-1;
  while(right-left>1){
    const m=(left+right)>>1;
    if(s.xs[m]<=x)left=m;else right=m;
  }
  const f=(x-s.xs[left])/(s.xs[right]-s.xs[left]);
  return [s.lower[left]+f*(s.lower[right]-s.lower[left]),
          s.upper[left]+f*(s.upper[right]-s.upper[left])];
}

// A smoke rake is placed on an actual section. March both ways through the
// computed velocity field from a point just outside the skin. Second-order
// midpoint integration in body coordinates keeps the rake continuous when
// the streamline grazing the nose changes sides.
function curve(cut,alpha,surface,offset,across=false,source=null){
  const {z,field,surfaces}=cut;
  const c=cos(alpha),s=sin(alpha);
  const x0=source?.x??surface.front+surface.chord*.38,limits=source?null:skinBounds(surface,x0);
  const y0=source?.y??(offset>=0?limits[1]:limits[0])+offset;
  const vel=[0,0],velocity=field.traceVelocity??field.velocity;
  function slope(){
    return min(2.7,max(-2.7,vel[1]/max(.095,vel[0])));
  }
  function at(x,y){
    velocity(x,y,vel);
    const speed=hypot(vel[0],vel[1]);
    // With a horizontal cut, panel y is starboard and the section level
    // follows the inclination of the incident stream in body coordinates.
    const h=across?z+(x-x0)*s/c:y;
    // In the duct, strong downwash turns along the floor. Join to the
    // straight settling run without a cut or a kink at the wall.
    let height=c*h-s*x;
    const buffer=.14,edge=chamber.halfHeight-.026-buffer;
    if(abs(height)>edge)height=Math.sign(height)*(edge+buffer*(1-Math.exp((edge-abs(height))/buffer)));
    return [-c*x-s*h,height,across?y:z,min(1,abs(speed-1)*1.55),max(.3,min(2.3,speed))];
  }
  function integrate(sign){
    const points=[];
    let x=x0,y=y0;
    const sides=surfaces.map(body=>!source&&body===surface?Math.sign(offset):0);
    velocity(x,y,vel);
    for(let i=0;i<160;i++){
      let close=Infinity;
      for(const t of surfaces)close=min(close,max(0,t.front-x,x-t.back));
      let dx=sign*min(.048,max(.0035,surface.chord/37)+.56*close);
      if(i>125)dx=sign*max(abs(dx),.027);
      // at() carried the endpoint velocity into the next half-step.
      const dy=slope()*dx*.5;
      velocity(x+.5*dx,y+dy,vel);
      const gradient=slope();
      x+=dx;
      const proposed=y+gradient*dx;
      let h=proposed;
      for(let j=0;j<surfaces.length;j++){
        const edge=skinBounds(surfaces[j],x);
        if(!edge)continue;
        if(!sides[j])sides[j]=y>=.5*(edge[0]+edge[1])?1:-1;
        // A finite RK step can cross the first panel near stagnation.
        // Do not let it enter the solid or switch sides mid-chord.
        h=sides[j]>0?max(h,edge[1]+.002):min(h,edge[0]-.002);
      }
      y=h;
      const pt=at(x,y);
      if(abs(pt[1])+abs(pt[2])>1.42)break;
      points.push(pt);
      if(abs(pt[0])>.84)break;
    }
    const tip=points.at(-1);
    // Continue along the settling section outside the useful near field.
    if(tip&&abs(tip[0])>.80){
      const norm=hypot(tip[1],tip[2]);
      const k=norm>.58?.58/norm:1.;
      for(let j=1;j<=13;j++){
        const f=j/13,t=f*f*(3-2*f);
        points.push([tip[0]+(-sign*chamber.screen-tip[0])*f,
          tip[1]*(1+(k-1)*t),tip[2]*(1+(k-1)*t),tip[3]*(1-t),1]);
      }
    }
    return points;
  }
  const backward=integrate(-1),forward=integrate(1);
  return [...backward.reverse(),at(x0,y0),...forward];
}

// Keep the point spacing close to the skin and combine collinear pieces
// in the long empty ducts. Preserve both the shape and the local speed.
function thin(path){
  const out=[path[0]];
  for(let i=1;i<path.length-1;i++){
    const a=out.at(-1),b=path[i],c=path[i+1];
    const t=(a[0]-b[0])/(a[0]-c[0]);
    if(t>0&&t<1&&a[0]-c[0]<.135&&
       abs(a[1]+t*(c[1]-a[1])-b[1])<.00012&&abs(a[2]+t*(c[2]-a[2])-b[2])<.00012&&
       abs(a[4]+t*(c[4]-a[4])-b[4])<.012)continue;
    out.push(b);
  }
  out.push(path.at(-1));
  return out;
}

function nearest(cuts,z,kind,tolerance){
  let best=null;
  for(const cut of cuts){
    const d=abs(cut.z-z);
    if(d>tolerance)continue;
    const surface=cut.surfaces.find(s=>s.role===kind);
    if(!surface)continue;
    if(d===tolerance&&best&&surface.volume<best.surface.volume)continue;
    tolerance=d;best={cut,surface};
  }
  return best;
}

export function smokeRakes(solved,state,sides={},guard=null,floor=-Infinity,lane=0,count=1){
  const lines=[];
  let cursor=0;
  const {span,beam,alpha,wing,inlet}=state;
  const advect=inlet?obliqueRakes(solved,sides,state,guard,floor):null;
  const emit=(cut,surface,offset,kind,extra={},across=false,source=null)=>{
    const order=cursor++;
    if(order%count!==lane)return;
    if(advect){
      // Viewed from the ceiling, an upper/lower pair would otherwise
      // project onto a single nozzle. Spread it along the actual chord.
      const transverse=hypot(inlet.w,inlet.vertical);
      const shift=.24*Math.tanh(offset*65)+.14*Math.tanh(cut.z*5);
      const x=source?.x??surface.front+surface.chord*(.45+transverse*shift);
      const edge=source?null:skinBounds(surface,x);
      const y=source?.y??edge[Number(offset>0)]+offset;
      const p=across?[x,cut.z,y]:[x,y,cut.z];
      const points=advect(...p);
      if(points.length>3)lines.push({points,jet:false,...(count>1?{order}:{}),
        phase:(.173+.381966*lines.length)%1,rake:kind,zi:2*p[2],yi:p[1]/.2,
        bright:kind==='body',...extra,anchor:undefined});
      return;
    }
    // A neighbouring boom may cross the cut between samples. Reseed a
    // little farther out and reintegrate, never bridge a blocked chord.
    let points,anchor;
    for(const shift of [0,.005,.012,.025,.045,.07]){
      const k=shift*Math.sign(offset);
      const nozzle=source&&shift?{x:source.x,y:source.y+k}:source;
      const path=curve(cut,alpha,surface,offset+k,across,nozzle);
      if(path.length<7)continue;
      const trial=thin(path);
      if(guard&&!guideRake(guard,trial,alpha,floor))continue;
      anchor=path[Math.floor(path.length/2)];
      points=trial;
      break;
    }
    if(!points)return;
    const zi=across?2*anchor[2]:2*cut.z;
    lines.push({points,jet:false,...(count>1?{order}:{}),phase:(.173+.381966*lines.length)%1,
      rake:kind,zi,yi:across?cut.z/.2:offset/.2,bright:kind==='body',...extra});
  };
  // The outer nozzles show the undisturbed incoming sheet even when
  // several stations on a straight wing line up in a crosswind.
  if(advect&&hypot(inlet.w,inlet.vertical)>.12){
    const angle=inlet.azimuth*Math.PI/180,e=inlet.elevation*Math.PI/180;
    const c=cos(alpha),s=sin(alpha);
    const half=max(.24,min(.54,.58*max(span,state.length)));
    for(const row of [-1,1])for(let i=-2;i<=2;i++){
      const order=cursor++;
      if(order%count!==lane)continue;
      const b=half*.46*i,h=row*(.083+.086*abs(sin(e))+.015*abs(i));
      const along=b*sin(angle)+h*sin(e)*cos(angle),up=h*cos(e);
      const z=b*cos(angle)-h*sin(e)*sin(angle);
      const points=advect(c*along-s*up,s*along+c*up,z);
      if(points.length>3)lines.push({points,jet:false,...(count>1?{order}:{}),
        phase:(.173+.381966*lines.length)%1,rake:'inlet',zi:2*z,yi:up/.2});
    }
  }
  const used=new Set();
  const pair=(where,kind,gap,options={})=>{
    if(!where||used.has(where.surface))return;
    used.add(where.surface);
    for(const offset of [-gap,gap])emit(where.cut,where.surface,offset,kind,options);
  };
  const nose=nearest(solved,0,'body',.025);
  if(nose){
    pair(nose,'body',.008);
    for(const offset of [-.039,.039,-.085,.085])
      emit(nose.cut,nose.surface,offset,'body',{detail:abs(offset)>.06,secondary:true});
  }
  for(const sign of [-1,1]){
    if(wing){
      for(const z of [.33,.185,.445]){
        const where=nearest(solved,sign*z*span,'wing',.045*span);
        pair(where,'wing',.0065,{detail:z===.445,secondary:z===.185});
        if(z===.33&&where)for(const offset of [-.032,.032])
          emit(where.cut,where.surface,offset,'wing',{detail:true});
      }
      // A conventional tail spans a small fraction of the primary wing.
      // Find its own stations instead of reusing a fixed wing fraction.
      const aft=solved.filter(c=>sign*c.z>0&&c.surfaces.some(s=>s.role==='tail'));
      if(aft.length){
        const inner=min(...aft.map(c=>abs(c.z))),outer=max(...aft.map(c=>abs(c.z)));
        for(const f of [.38,.74]){
          const at=sign*(inner+f*(outer-inner));
          const where=nearest(aft,at,'tail',span*.06);
          pair(where,'tail',.009,{detail:f>.5,bright:true});
          if(f<.5&&where)emit(where.cut,where.surface,.034,'tail',{bright:true,secondary:true});
        }
      }
    }else pair(nearest(solved,sign*.34*beam,'body',.047),'body',.014);
    const booms=solved.filter(c=>sign*c.z>0&&c.surfaces.some(s=>s.role==='boom'));
    if(booms.length){
      const offsets=wing?[...new Set(state.drives)]:[.65*max(...booms.map(c=>abs(c.z)))];
      for(const offset of offsets){
        const where=nearest(booms,sign*offset,'boom',.05);
        pair(where,'boom',.006,{detail:offset!==offsets[0]});
      }
    }
  }
  // A fin and the upright panels of a joined wing split the air sideways.
  for(const key of ['fin','rootLeft','rootRight','left','right']){
    const group=sides[key];
    if(!group?.length)continue;
    const cut=group[Math.floor(group.length*.56)];
    for(const offset of [-.007,.007]){
      emit(cut,cut.surfaces[0],offset,'tail',{detail:key.startsWith('root')||
        (key!=='fin'&&Math.sign(offset)!==Math.sign(cut.surfaces[0].upper[0])),upright:true},true);
    }
  }
  // With power off, sample the incident flow at the rotor span rather than
  // inventing thrust. A powered disk has distinct inlet/wake tubes instead.
  if(state.wake<=.05){
    const cuts=solved.filter(c=>!c.support);
    for(const [motor,rotor] of (state.rotors??[]).entries()){
      for(const sign of [-1,1]){
        const z=rotor.z+sign*.57*rotor.radius;
        const near=cuts.reduce((a,b)=>abs(a.z-z)<abs(b.z-z)?a:b);
        // Outboard disks can extend beyond the last airfoil station.
        // Follow their true span, even if there is no solid in that plane.
        const cut=abs(near.z-z)<.18*rotor.radius?near:
          {z,surfaces:[],field:{velocity:incidentField(state,z)}};
        const x=rotor.x+sign*.52*rotor.radius*rotor.cos;
        const y=rotor.y+sign*rotor.radius*(.105*rotor.cos+.52*rotor.sin);
        const surface=cut.surfaces[0]??{chord:rotor.radius};
        const source={x,y};
        for(const body of cut.surfaces){
          const bounds=skinBounds(body,x);
          if(bounds&&source.y>=bounds[0]-.004&&source.y<=bounds[1]+.004)
            source.y=sign>0?bounds[1]+.005:bounds[0]-.005;
        }
        // At touchdown the air still moves through parked disks. In a
        // flight replay only powered jets should use the gold wake colour.
        const kind=state.propulsion?.setup.flight?'inlet':'rotor';
        emit(cut,surface,sign*.005,kind,{motor,detail:sign<0,anchor:-rotor.x*cos(alpha)-rotor.y*sin(alpha),
          reach:rotor.radius,bright:true},false,source);
      }
    }
  }
  return lines;
}
