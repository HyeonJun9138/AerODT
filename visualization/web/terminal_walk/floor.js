// The visitor is a camera, never an aircraft or an entity in the operating day.
// Local east/north metres, the same frame the installed deck and its kit use.
import {concourse, interiorPlacements} from '../terminal_interior.js';

export const EYE = 1.62;
const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
export const offset = (p,f,d) => [p[0]+f[0]*d,p[1]+f[1]*d];
export const delta = (a,b) => [a[0]-b[0],a[1]-b[1]];
const right = f => [f[1],-f[0]];
const reverse = f => [-f[0],-f[1]];
const normal = p => {const d=Math.hypot(...p)||1; return [p[0]/d,p[1]/d];};
export const bearing = f => Math.atan2(f[0],f[1]);
export const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
export const clamp = (x,a,b) => Math.min(b, Math.max(a,x));
export const along = (c,f,x,y) => offset(offset(c,right(f),x),f,y);
export const heading = angle => [Math.sin(angle),Math.cos(angle)];
const between = (a,b,t) => offset(a,delta(b,a),clamp(t,0,1));
export const BODY = .245;
const rectangle = (center,f,w,d) => ({center,f,r:right(f),x:w/2,y:d/2});
const block = ([a,b,c]) => rectangle(between(a,c,.5),normal(delta(c,b)),distance(a,b),distance(b,c));

function boundary(ring) {
  const average = ring.reduce(([x,y],[a,b])=>[x+a/ring.length,y+b/ring.length],[0,0]);
  return ring.map((a,i)=>{
    const n=right(normal(delta(ring[(i+1)%ring.length],a)));
    const inward=dot(n,delta(average,a))>0?n:reverse(n);
    return {n:inward,limit:dot(inward,a)+BODY};
  });
}
function inside(box,p) {
  const x=p[0]-box.center[0],y=p[1]-box.center[1];
  return Math.abs(box.r[0]*x+box.r[1]*y)<box.x+BODY && Math.abs(box.f[0]*x+box.f[1]*y)<box.y+BODY;
}

export function terminalAvailable(port) {
  const t=port?.layout?.terminal;
  return Boolean(t?.plan?.entry?.facing_m && t.plan.security?.lanes?.length && t.outline_m?.length>=3 && t.cores?.length);
}

// The original plan reserves each unit as one solid. In the walk the opening, tables,
// counters and side walls have their own footprint so visitors can step into the shop.
function storeFronts(plan,parts,blocks) {
  const shops=[];
  for(const shop of plan.units??[]) {
    const [w,d]=shop.size_m, f=normal(shop.facing_m), at=(x,y)=>along(shop.center_m,f,x,y);
    const add=(x,y,width,depth)=>blocks.push(rectangle(at(x,y),f,width,depth));
    for(const side of [-1,1])add(side*(w-.2)/2,0,.2,d);
    add(0,(-d+.2)/2,w,.2);
    const bays=Math.max(1,Math.round(w/3)),door=shop.kind==='toilet'?0:bays%2?0:-w/bays/2;
    const width=shop.kind==='toilet'?1.25:Math.min(2,w/bays-.4);
    for(const side of [-1,1]){
      const span=w/2-side*door-width/2;
      if(span>0)add(side*(w-span)/2,d/2-.1,span,.2);
    }
    if(shop.kind==='toilet')add(0,-.65,w,d-1.3);
    shops.push({...shop,front:at(door,d/2+.7),inside:at(door,shop.kind==='toilet'?d/2-.68:0)});
  }
  const sizes={table_set:[1.9,1.85],shop:[4.1,3.18],cafe_counter:[3.24,1.24],back_bar:[3.12,.72],planter:[2.05,.6]};
  for(const item of parts.items){
    const size=sizes[item.part];
    if(size)blocks.push(rectangle(item.at,item.face,...size));
  }
  return shops;
}

export function floorOf(port) {
  const {layout}=port,t=layout.terminal,plan=concourse(t),entry=plan.entry;
  const parts=interiorPlacements(layout);
  const f=normal(entry.facing_m),origin=entry.center_m;
  const hall=(x,y)=>along(origin,f,x,y);
  const local=p=>{const d=delta(p,origin);return [dot(d,right(f)),dot(d,f)];};
  const lanes=plan.security.lanes.map((lane,index)=>{
    const [x,y]=local(lane.center_m);
    // The passport reader is centred; the x-ray belt occupies the left of the second portal.
    return {...lane,index,x,y,check:hall(x,y-4.65),reader:hall(x,y-2.3),
      passage:hall(x,y-1.43),arch:hall(x+.355,y+1),after:hall(x+.355,y+4.35)};
  });
  const line=lanes[0].y,half=entry.size_m[0]/2,back=-entry.size_m[1]/2;
  const units=new Set((plan.units??[]).map(unit=>JSON.stringify(unit.outline_m)));
  const blocks=[...plan.blocks_m.filter(b=>!units.has(JSON.stringify(b))), ...parts.blocks].map(block);
  const shops=storeFronts(plan,parts,blocks);
  for(const side of [-1,1])blocks.push(rectangle(hall(half*side,(back+line)/2),f,.16,line-back));
  blocks.push(rectangle(hall(0,back),f,2*half,.16));
  const kiosks=parts.items.filter(item=>item.part==='kiosk').map(item=>item.at);
  for(const lane of lanes)blocks.push(rectangle(hall(lane.x,line-.32),f,1.7,7.15));
  const deck=layout.platform?.corners_m??t.outline_m;
  const surface=boundary(t.outline_m),upper=boundary(deck);
  const exterior=[];
  for(const charger of layout.chargers??[])exterior.push(rectangle(charger.center_m,f,2.2,1.6));
  for(const bay of layout.boarding_points??[])if(bay.lounge?.corners_m)exterior.push(block(bay.lounge.corners_m));
  const free=(p,level=0)=>{
    if(!Number.isFinite(p[0]+p[1]))return false;
    for(const side of level?upper:surface)if(dot(side.n,p)<side.limit)return false;
    for(const box of level?exterior:blocks)if(inside(box,p))return false;
    return true;
  };
  const lifts=t.cores.map(core=>{
    const dir=normal(delta(core.landing_m,core.center_m));
    const [w,d]=core.size_m;
    blocks.push(rectangle(core.center_m,dir,w,d));
    const door=along(core.center_m,dir,.6,d/2-.185);
    const lounge=layout.boarding_points?.find(b=>b.gate===core.gate)?.lounge;
    const out=lounge?.outside_m?normal(delta(lounge.outside_m,lounge.door_m)):reverse(dir);
    const start=lounge?.outside_m??core.deck_exit_m;
    const exit=[.45,.85,1.3,0].map(m=>offset(start,out,m)).find(p=>free(p,1))??core.deck_exit_m;
    return {...core,door,f:dir,out,exit,threshold:offset(door,dir,.95)};
  });
  // Provide only the additional obstacles of the fitted room to the stateless projection.
  // Passenger assignments, shell, gates and lane count come from the server's installed plan.
  const fittings={blocks_m:parts.blocks,kiosks_m:kiosks};
  return {port,t,plan,f,origin,hall,local,lanes,line,blocks,free,lifts,kiosks,shops,fittings,
    deck,surface,upper,exterior,half,back,spawn:hall(0,-2.63)};
}

function closest(items,at,point,limit) {
  let best=null;
  for(const item of items) {
    const d=distance(point(item),at);
    if(d<limit){best=item;limit=d;}
  }
  return best;
}

export class Inspector {
  constructor(floor) {
    this.floor=floor;
    this.level=0;
    this.at=floor.spawn;
    this.yaw=bearing(floor.f);
    this.pitch=0;
    this.cleared=false;
    this.ticket=false;
    this.ride=null;
    this.walked=0;
  }
  look(dx,dy) {
    if(this.ride)return;
    this.yaw+=dx;
    this.pitch=clamp(this.pitch+dy,-1.25,1.25);
  }
  action() {
    if(this.ride)return null;
    const floor=this.floor;
    if(this.level){
      const lift=closest(floor.lifts,this.at,l=>l.exit,3.4);
      return lift ? {kind:'down',lift} : null;
    }
    if(!this.cleared) {
      if(!this.ticket && closest(floor.kiosks,this.at,p=>p,1.85))return {kind:'kiosk'};
      const lane=closest(floor.lanes,this.at,l=>l.check,2.15);
      return lane ? {kind:'screen',lane} : null;
    }
    const lift=closest(floor.lifts,this.at,l=>l.threshold,1.68);
    if(lift && dot(delta(this.at,lift.door),lift.f)>.23)return {kind:'up',lift};
    return null;
  }
  start() {
    const action=this.action();
    if(!action)return false;
    if(action.kind==='kiosk'){this.ticket=true;return true;}
    this.ride={...action,from:this.at,elapsed:0,progress:0,angle:this.yaw};
    return true;
  }
  animate(dt,reduced) {
    const ride=this.ride;
    ride.elapsed+=dt;
    const screen=ride.kind==='screen',up=ride.kind==='up',l=ride.lift;
    const t=ride.progress=clamp(ride.elapsed/(reduced?.7:screen?6.4:5.8),0,1);
    const aim=screen?this.floor.f:up?reverse(l.f):l.f;
    const turn=bearing(aim)-ride.angle;
    const align=clamp(t*5,0,1);
    this.yaw=ride.angle+Math.atan2(Math.sin(turn),Math.cos(turn))*align;
    this.pitch*=1-align;
    if(screen) {
      const lane=ride.lane;
      if(t<.28)this.at=between(ride.from,lane.check,t/.17);
      else if(t<.49)this.at=between(lane.check,lane.passage,(t-.28)/.21);
      else if(t<.74)this.at=between(lane.passage,lane.arch,(t-.49)/.15);
      else this.at=between(lane.arch,lane.after,(t-.74)/.26);
      if(t===1)this.cleared=true;
    } else {
      // The cab closes before changing floors. No intermediate camera position crosses a slab.
      const cab=offset(l.door,l.f,-1.24);
      if(up) {
        this.at=t<.21?between(ride.from,l.threshold,t/.19):between(l.threshold,cab,(t-.21)/.27);
        if(t>=.84){this.level=1;this.at=l.exit;this.yaw=bearing(l.out);}
      } else if(t>=.31){
        this.level=0;
        this.at=between(cab,l.threshold,(t-.63)/.33);
      }
    }
    if(t===1)this.ride=null;
  }
  canStand(p) {
    const floor=this.floor;
    if(!floor.free(p,this.level))return false;
    if(this.level)return true;
    const [x,y]=floor.local(p);
    const within=Math.abs(x)<floor.half && y>=floor.back && y<=floor.line;
    return this.cleared?!within:within&&y<=floor.line-3.89;
  }
  advance(dt,input={},reduced=false) {
    dt=clamp(dt,0,.2);
    if(this.ride){this.animate(dt,reduced);return;}
    this.look((input.turn||0)*dt*1.7,(input.pitch||0)*dt*1.45);
    const x=input.x||0,y=input.y||0,d=Math.hypot(x,y);
    if(!d)return;
    const travel=dt*(input.run?3.9:1.75)*Math.min(1,d);
    const step=along([0,0],heading(this.yaw),x/d,y/d);
    const count=Math.ceil(travel/.09),axes=[this.floor.f,right(this.floor.f)];
    for(let i=0;i<count;i++) {
      const old=this.at,ds=travel/count;
      const go=offset(old,step,ds);
      if(this.canStand(go))this.at=go;
      else for(const axis of axes){
        const p=offset(this.at,axis,dot(axis,step)*ds);
        if(this.canStand(p))this.at=p;
      }
      this.walked+=distance(old,this.at);
    }
  }
}
