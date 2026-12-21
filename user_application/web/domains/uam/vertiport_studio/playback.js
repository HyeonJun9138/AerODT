// Where every aircraft of an analysed schedule is at one moment, for replaying
// the operating window on the plan and the 3D view. The schedule comes from the
// server (timeline.flights) and positions are read off the drawn links.
import {bearingPoint,pointsOf} from './design_model.js';

const lerp=(a,b,t)=>a+(b-a)*t;
const clamp=t=>Math.max(0,Math.min(1,t));
const smooth=t=>t*t*(3-2*t);
export const APPROACH_D=3.5;
const HOLD_SPACING_D=1.25;
export const VISIBLE_HOLDS=3;
export const HOLD_OFFSET_D=(VISIBLE_HOLDS+1)*HOLD_SPACING_D;

function along(points,nodes,start,speed,t){
  let at=start;
  for(let i=0;i<nodes.length-1;i++){
    const a=points.get(nodes[i]),b=points.get(nodes[i+1]);
    if(!a||!b)return null;
    const length=Math.hypot(b.x-a.x,b.y-a.y),duration=length/speed;
    if(t<at+duration||i===nodes.length-2){
      const f=duration>0?Math.max(0,Math.min(1,(t-at)/duration)):1;
      return {x:lerp(a.x,b.x,f),y:lerp(a.y,b.y,f),heading:(Math.atan2(b.x-a.x,b.y-a.y)*180/Math.PI+360)%360,
        linkFrom:a.id,linkTo:b.id};
    }
    at+=duration;
  }
  return null;
}

// Relative height is zero on the deck. Inbound aircraft join the final approach
// from a holding fix off to one side, leaving the outbound corridor clear.
export function flightPose(fato,d,inbound,height,holdingSlot=0){
  const bearing=inbound?fato.approach_deg:fato.departure_deg;
  const travel=smooth(clamp((height-.32)/.68));
  const [alongX,alongY]=bearingPoint(fato,bearing,APPROACH_D*d*travel);
  const side=inbound?(1+holdingSlot)*HOLD_SPACING_D*d*smooth(clamp((height-.65)/.35)):0;
  const [x,y]=bearingPoint({x:alongX,y:alongY},bearing+90,side);
  return {x,y,height,heading:(bearing+(inbound?180:0))%360,facility:fato.id};
}

const indices=new WeakMap();
function scheduledAt(result,t){
  let index=indices.get(result);
  if(!index){
    const events=[];
    for(const flight of result.timeline?.flights??[]){
      const start=flight.landing_s??flight.at_stand_s;
      if(start!=null){
        events.push({at:start,flight,group:'active',enter:true});
        if(flight.airborne_s!=null){
          const end=Math.max(flight.airborne_s,flight.departure_fato_clear_s??0,flight.arrival_fato_clear_s??0);
          events.push({at:end,flight,group:'active',enter:false});
        }
      }
      if(flight.requested_s!=null&&(flight.landing_s==null||flight.requested_s<flight.landing_s)){
        events.push({at:flight.requested_s,flight,group:'queue',enter:true});
        // It leaves the queue when it lands, or when it gives up waiting and goes elsewhere (최대 공중 대기).
        const leaves=flight.landing_s??flight.diverted_s;
        if(leaves!=null)events.push({at:leaves,flight,group:'queue',enter:false});
      }
    }
    events.sort((a,b)=>a.at-b.at||(a.flight.landing_s??Infinity)-(b.flight.landing_s??Infinity));
    const points=pointsOf(result.design),fatos=new Map(result.design.fatos.map(f=>[f.id,f]));
    index={events,points,fatos,active:new Set(),queue:new Set(),waiting:[],cursor:0,time:-Infinity};
    indices.set(result,index);
  }
  if(t<index.time){
    index.active.clear();index.queue.clear();index.waiting=[];index.cursor=0;
  }
  while(index.cursor<index.events.length&&index.events[index.cursor].at<=t){
    const {flight,group,enter}=index.events[index.cursor++];
    if(enter)index[group].add(flight);else index[group].delete(flight);
    if(group==='queue')index.waiting=null;
  }
  index.time=t;
  index.waiting??=Array.from(index.queue);
  return index;
}

export function replayMoment(result,t){
  const design=result.design,ops=result.operations,aircraft=[],pads=new Map();
  const {active,waiting,points,fatos}=scheduledAt(result,t);
  const joining=new Map();
  for(const f of active){
    const id=f.aircraft;
    if(f.landing_s!=null&&t>=f.landing_s&&t<(f.arrival_fato_clear_s??f.taxi_in_s)){
      const state=t>=f.taxi_in_s?'clearing':t>=f.landing_s+ops.landing_s?'pad':'landing';
      pads.set(f.arrival_fato,{id,state});
    }
    if(f.takeoff_s!=null&&t>=(f.departure_fato_reserved_s??f.takeoff_s)&&t<(f.departure_fato_clear_s??f.airborne_s)){
      const state=t<f.takeoff_s?'outbound':t<f.airborne_s?'takeoff':'clearing';
      pads.set(f.departure_fato,{id,state});
    }
    if(f.landing_s!=null&&t>=f.landing_s&&t<f.taxi_in_s){
      const descent=clamp(1-(t-f.landing_s)/ops.landing_s);
      const pose=flightPose(fatos.get(f.arrival_fato),design.vehicle_d_m,true,descent);
      aircraft.push({id,...pose,state:descent>0?'landing':'pad'});
      joining.set(f.arrival_fato,smooth(clamp((descent-.65)/.35)));
      continue;
    }
    if(f.taxi_in_s!=null&&t>=f.taxi_in_s&&t<f.at_stand_s){
      const p=along(points,f.taxi_in_nodes,f.taxi_in_s,ops.taxi_speed_mps,t);
      if(p)aircraft.push({id,...p,state:'taxi_in',height:0});continue;
    }
    const leaves=f.taxi_out_s??Infinity;
    if(f.at_stand_s!=null&&t>=f.at_stand_s&&t<leaves){
      const p=points.get(f.stand);
      aircraft.push({id,x:p.x,y:p.y,heading:0,state:'stand',height:0,ready:t>=f.ready_s,facility:f.stand});continue;
    }
    if(f.taxi_out_s!=null&&t>=f.taxi_out_s&&t<f.takeoff_s){
      const p=along(points,f.taxi_out_nodes,f.taxi_out_s,ops.taxi_speed_mps,t);
      if(p)aircraft.push({id,...p,state:'taxi_out',height:0});continue;
    }
    if(f.takeoff_s!=null&&t>=f.takeoff_s&&t<f.airborne_s){
      const height=clamp((t-f.takeoff_s)/ops.takeoff_s);
      aircraft.push({id,...flightPose(fatos.get(f.departure_fato),design.vehicle_d_m,false,height),state:'takeoff'});
    }
  }
  const defaultFato=design.fatos.find(f=>f.role!=='takeoff');
  const slots=new Map(joining);
  for(const f of waiting.slice(0,VISIBLE_HOLDS)){
    const spot=fatos.get(f.arrival_fato)??defaultFato;
    if(!spot)continue;
    const slot=slots.get(spot.id)??0;
    aircraft.push({id:f.aircraft,...flightPose(spot,design.vehicle_d_m,true,1,slot),state:'holding'});
    slots.set(spot.id,slot+1);
  }
  return {aircraft,waiting,pads};
}

export const positionsAt=(result,t)=>replayMoment(result,t).aircraft;
export const STATE_LABELS=Object.freeze({holding:'착륙 대기',landing:'착륙',pad:'접지',taxi_in:'주기장으로',stand:'주기',taxi_out:'FATO로',
  takeoff:'이륙',outbound:'출발 진입 예약',clearing:'분리 시간'});
export function clock(seconds){
  const s=Math.max(0,Math.floor(seconds)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=s%60;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}`;
}
