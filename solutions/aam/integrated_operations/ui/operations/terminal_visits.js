// The camera never owns an operating clock. Use the exact clocks used by the watch,
// plan player and scenario console. A change of day invalidates all pending floor projections.
import {watchSchedule} from '../integrated_operations/watch_projection.js';
import {FLIGHT_SPEEDS} from '../../../../../platform/web/flight_readouts.js';
import * as parts from '../../../../../platform/web/design_system/parts.js';

const finite=Number.isFinite;
const CLOCK_STEP=900;
const EMPTY=Object.freeze({people:[],queue:0,occupied:0,visiting:0,waiting:0,screening:0,boarding:0,
  congested:false,pressure:0,longest:0,waitingByGate:{}});
const statusOf=r=>r?.state==='playing' ? r.speed : 0;

export function singleSchedule(plan,id) {
  const out=plan.departure?.vertiport===id;
  if(!out&&plan.arrival?.vertiport!==id)return {vertiport_id:id,movements:[]};
  const other=out?plan.arrival:plan.departure;
  const ground=plan.legs?.find(leg=>leg.stage==='charge')?.start_s??plan.totals?.duration_s;
  const release=plan.boarding?.release_s??[];
  const atd=plan.boarding?.duration_s??release.at(-1)??0;
  return {vertiport_id:id,relative:true,movements:[{
    flight_id:plan.flight_id??plan.vehicle?.id??plan.plan_id,aircraft_id:plan.vehicle?.id,
    direction:out?'departure':'arrival',gate:(out?plan.departure:plan.arrival)?.gate,
    counterpart_name:other?.name,counterpart:other?.vertiport,passengers:plan.vehicle?.passengers,
    seats:plan.vehicle?.capacity,time_s:out?atd:ground,atd_s:atd,ata_s:ground,status:'scheduled',boarding_s:0,
    descent_s:out?undefined:leavingDeck(plan.alighting,ground??0),
    unloaded_s:(ground??0)+(plan.alighting?.duration_s??0)+(plan.alighting?.lounge?.duration_s??0)}]};
}

export function visitWindow(schedule,time) {
  const bucket=Math.floor(time/CLOCK_STEP)*CLOCK_STEP, rows=[];
  let estimate=false;
  for(const m of schedule?.movements??[]){
    if(!m?.flight_id||!finite(m.time_s)||m.status==='cancelled')continue;
    const out=m.direction==='departure';
    const actual=out?m.atd_s:m.ata_s;
    // Keep the arrival tail and the earliest possible check-in on both sides of a seek.
    if(!out&&!finite(actual))continue;
    // A delay can outlive the history window. Keep a party waiting for a stand
    // until it has an actual departure or the day cancels it.
    const waiting=out&&!finite(actual)&&!schedule.watch&&!m.gate;
    if(!waiting&&Math.max(m.time_s,actual??0,m.gather_s??0)<bucket-2700)continue;
    if(Math.min(m.time_s,actual??Infinity)>bucket+CLOCK_STEP+5700)continue;
    const count=m.passengers??(schedule.watch?m.seats:null);
    if(!Number.isInteger(count)||count<=0)continue;
    estimate ||= m.passengers==null;
    rows.push({flight_id:m.flight_id,direction:m.direction,time_s:m.time_s,passengers:count,gate:m.gate??'',
      atd_s:out&&finite(actual)?actual:undefined,ata_s:!out&&finite(actual)?actual:undefined,
      gather_s:out?m.gather_s:undefined,boarding_s:out?m.boarding_s:undefined,
      unloaded_s:out?undefined:m.unloaded_s,descent_s:out?undefined:m.descent_s,
      asset:m.asset,pose:m.pose});
  }
  return {rows,estimate};
}

// An invisible person has no pose. When scrubbing across two keyframes use the simulated interval,
// never the time it took the browser to paint them.
export function visitAt(person,actions,time) {
  const a=person.track,n=a.length/5;
  if(!n||time<a[0]||time>=a[a.length-5])return null;
  let left=0,right=n-1;
  while(left<right){
    const mid=(left+right+1)>>1;
    if(a[mid*5]<=time)left=mid;else right=mid-1;
  }
  const i=left*5,action=actions[a[i+3]];
  if(action==='gone')return null;
  const f=action==='walk'?(time-a[i])/Math.max(.001,a[i+5]-a[i]):0;
  return {key:person.key,flight:person.flight,gate:person.gate,number:person.number,inbound:person.inbound,
    action,at:[a[i+1]+f*(a[i+6]-a[i+1]),a[i+2]+f*(a[i+7]-a[i+2])],heading:a[i+4],
    elapsed:time-a[i],start:a[i],end:a[i+5],speed:person.speed};
}

export function occupants(result,time) {
  if(!result?.tracks?.length||!finite(time))return EMPTY;
  const people=[],waitingByGate={};
  let queue=0,visiting=0,waiting=0,screening=0,boarding=0,longest=0;
  for(const person of result.tracks) {
    const pose=visitAt(person,result.actions,time);
    if(!pose)continue;
    people.push(pose);
    switch(pose.action) {
      case 'queue':queue++;longest=Math.max(longest,pose.elapsed);break;
      case 'shop':case 'food':case 'restroom':case 'kiosk':visiting++;break;
      case 'id':case 'screen':screening++;break;
      case 'sit':case 'wait':waiting++;waitingByGate[pose.gate]=(waitingByGate[pose.gate]??0)+1;break;
      case 'lift':case 'gate':if(!pose.inbound)boarding++;break;
    }
  }
  // A current screening indication, not the studio's day-averaged capacity report.
  const [a,b,c]=result.weights,lanes=Math.max(1,result.lanes),period=result.id_s+result.screen_s;
  const pressure=a*Math.min(1,(queue+screening)/(lanes*3))
    +b*Math.min(1,longest/period)+c*Math.min(1,queue/(lanes*3));
  return {people,queue,occupied:people.length,waiting,visiting,screening,boarding,waitingByGate,
    pressure,congested:pressure>=result.threshold,longest};
}

export function displayedRows(rows,time) {
  const visible=[];
  for(const row of rows??[]){
    const out=row.direction==='departure',due=row.time_s;
    if(!finite(due))continue;
    const observed=out?row.atd_s:row.ata_s;
    const done=finite(observed)&&observed<=time;
    const cancelled=row.status==='cancelled';
    if(done&&observed<time-180||cancelled&&due<time-180)continue;
    const late=Math.max((done?observed:time)-due,row.late_s??0);
    const delayed=!cancelled&&(late>=180||row.status==='late');
    const phase=row.actual_touchdown_s<=time&&finite(row.actual_touchdown_s)?'landed':
      row.actual_takeoff_s<=time&&finite(row.actual_takeoff_s)?'enroute':null;
    const status=cancelled?'cancelled':done?(out?'departed':'arrived'):
      delayed?'late':(!out&&phase)||row.status&&row.status!=='scheduled'&&row.status||
      (out&&time>=due-720?'boarding':'scheduled');
    // A stand allocated on landing is not known on the departures side of a recording.
    const gate=row.recorded&&!out&&!done&&phase!=='landed'?null:row.gate;
    visible.push({...row,gate,status,delay:delayed?Math.max(1,Math.round(late/60)):0,actual:done?observed:null});
  }
  return visible.sort((a,b)=>Number(a.actual!=null)-Number(b.actual!=null)||a.time_s-b.time_s);
}

export function watchDay(day,id) {
  // For drawing a recorded walk only. The board filters observed times through the display clock.
  const schedule=watchSchedule(day,id,Number.MAX_SAFE_INTEGER);
  const index=new Map(schedule.movements.map(row=>[row.flight_id,row]));
  const parked=new Map();
  for(const flight of [...day.flights].sort((a,b)=>a.departure-b.departure)){
    const row=index.get(flight.id),before=parked.get(flight.aircraft);
    if(row){
      const out=row.direction==='departure';
      const from=flight.first_pose??(before?.destination===id&&before.stand===flight.departure_stand?before.stand_pose:null);
      const pose=out?from:flight.stand_pose;
      if(Array.isArray(pose)&&pose.length>=3&&pose.slice(0,3).every(finite))row.pose=pose.slice(0,3);
      if(out){
        row.gather_s=flight.gather_s;
        row.boarding_s=flight.boarding_s;
      }
      row.asset=flight.asset;
      row.recorded=true;
      row.status=flight.cancelled?'cancelled':'scheduled';
    }
    parked.set(flight.aircraft,flight);
  }
  schedule.watch=true;
  // At 05:55 passengers for the first 06:30 flight already use today's terminal.
  // The shared watch clock wraps at the first departure, not at midnight.
  if(finite(day.playback_seconds)&&day.playback_seconds>=86400&&finite(day.start)){
    schedule.end=day.start+day.playback_seconds;
    schedule.next=schedule.movements.map(m=>{
      const copy={...m,nextService:true};
      for(const k of ['time_s','gather_s','boarding_s','atd_s','ata_s','actual_takeoff_s','actual_touchdown_s']){
        if(finite(m[k]))copy[k]+=day.playback_seconds;
      }
      return copy;
    });
  }
  return schedule;
}

function withEarlyCheckIn(schedule,time){
  if(!schedule.next||time<schedule.end-7200)return schedule;
  return {...schedule,movements:[...schedule.movements,...schedule.next]};
}

function leavingDeck(walk,start){
  if(!walk?.alighting||walk.walk_visible===false||!walk.release_s||!(walk.walk_mps>0))return;
  const lounge=walk.lounge;
  const hold=Math.max(0,walk.crew?.hold_s??0);
  return walk.release_s.map((release,i)=>{
    const ride=lounge?.down?.[i]==='lift'&&lounge.lift_path;
    const path=ride||lounge;
    return start+hold+release+(walk.passenger_routes?.[i]?.walk_s??walk.walk_s)
      +(path?.distances_m?.at(-1)??0)/walk.walk_mps+(ride?lounge.lift?.close_s??0:0);
  });
}

function indexTracks(result) {
  const firstVisits=new Map();
  for(const p of result?.tracks??[]) {
    if(!p.inbound&&finite(p.track[0])){
      firstVisits.set(p.flight,Math.min(firstVisits.get(p.flight)??Infinity,p.track[0]));
    }
    p.key=p.flight+'/'+Number(p.inbound)+'/'+p.number;
    const a=p.track;
    p.speed=1;
    for(let i=0;i+5<a.length;i+=5){
      if(result.actions[a[i+3]]!=='walk'||a[i+5]-a[i]<.5)continue;
      p.speed=Math.hypot(a[i+6]-a[i+1],a[i+7]-a[i+2])/(a[i+5]-a[i]);
      break;
    }
  }
  return firstVisits;
}

// Only the clocks and actual walks already displayed are read. The projected tracks
// are presentation data and can never make a flight depart, consume a gate or alter a booking.
export class TerminalVisits {
  constructor({id,watch=()=>null,scenario=()=>null,single=()=>null,readSchedule,project,deck=null}) {
    Object.assign(this,{id,watch,scenario,single,readSchedule,project,deck});
    this.serial=0;
    this.nextRead=-Infinity;
    this.state='loading';
    this.boardingTimes=new Map();
  }
  clock() {
    const w=this.watch(),s=this.single(),c=this.scenario();
    if(w)return {kind:'watch',owner:w.day,time:w.time,rate:w.clock?.speed??0,
      speeds:w.clock?[1,5,15,30,60,100]:[],live:w.clock?.live};
    if(s?.displayedPlan&&!c?.isOpen)return {kind:'single',owner:s.displayedPlan,time:s.time,
      rate:s.timer==null?0:s.speed,speeds:s.recorded?.length?FLIGHT_SPEEDS:[]};
    const now=c?.isOpen?c.status:null;
    const anchor=c?.clockMillis?.();
    const adjust=finite(anchor)&&finite(now?.epoch_time)?anchor/1000-now.epoch_time:0;
    return {kind:'schedule',owner:now?.scenario_id??null,
      time:finite(now?.time_s)?now.time_s+adjust:this.schedule?.time_s,rate:statusOf(now)??0,
      speeds:now&&!now.manual_aircraft&&['playing','paused','ready'].includes(now.state)?c.playableSpeeds():[]};
  }
  async transport(speed) {
    const {kind,speeds}=this.clock();
    if(!speeds.length||speed!==0&&!speeds.includes(speed))return;
    if(kind==='watch')this.watch()?.move(0,speed);
    else if(kind==='single'){
      const single=this.single();
      if(!speed)single.pause();
      else {single.setSpeed(speed);if(single.timer==null)single.play();}
    }else{
      const c=this.scenario();
      if(c.busy)return;
      if(!speed)return c.pause();
      if(c.status.speed!==speed)await c.setSpeed(speed);
      if(c.isOpen&&c.status.state!=='playing')return c.play();
    }
  }
  seek(delta) {
    const w=this.watch();
    if(!w?.clock)return;
    if(delta==='live')w.sync(false);
    else w.move(delta,w.clock.speed);
  }
  tick(now) {
    const clock=this.clock();
    if(this.kind!==clock.kind||this.owner!==clock.owner){
      this.cancel();
      this.clearDeck();
      this.kind=clock.kind;this.owner=clock.owner;
      this.schedule=this.signature=this.result=null;
      this.boardingTimes.clear();
      this.nextRead=-Infinity;this.state='loading';
    }
    this.time=clock.time;
    this.rate=clock.rate;
    this.speeds=clock.speeds;
    this.live=clock.live;
    const bucket=finite(this.time)?Math.floor(this.time/CLOCK_STEP):null;
    if(this.pending&&this.bucket!==bucket&&bucket!==null)this.cancel();
    if(!this.pending&&(now>=this.nextRead||this.bucket!==bucket)) {
      this.bucket=bucket;
      this.nextRead=now+(clock.kind==='schedule'?Math.max(700,2800/Math.max(1,this.rate)):Infinity);
      // Defer the body so that an empty schedule or cache hit cannot leave a resolved promise in pending.
      const serial=++this.serial;
      this.pending=Promise.resolve().then(()=>this.refresh(serial,clock));
    }
    if(clock.kind==='watch'&&finite(this.time))this.watchDeck();
    return this;
  }
  watchDeck() {
    if(!this.deck?.setTerminalWalks||!this.result?.walks?.length){
      this.clearDeck();return;
    }
    if(this.lastDeckTime===this.time&&this.lastDeck===this.result)return;
    this.lastDeckTime=this.time;this.lastDeck=this.result;
    const rows=[],cabins=[];
    for(const m of this.transfers){
      if(m.aircraft_id&&finite(m.atd_s)&&finite(m.ata_s)&&this.time>=m.atd_s&&this.time<m.ata_s){
        cabins.push({aircraft_id:m.aircraft_id,on_board:m.passengers??m.seats});
      }
    }
    for(const leg of this.result.walks){
      const b=leg.walk,from=this.time-leg.start_s;
      const elapsed=leg.inbound||from>=0?from:Math.min(-.5,this.time-(leg.gather_s??leg.start_s));
      const start=leg.inbound?0:b.lounge?.gather?.[0]?.appear_s??0;
      const end=b.duration_s+(leg.inbound?(b.lounge?.duration_s??0)+(b.crew?.hold_s??0):0);
      if(elapsed<start||elapsed>end){
        // The door is closed but the taxi clearance can still be pending.
        if(!leg.inbound&&elapsed>end&&this.time<this.departures.get(leg.flight)){
          cabins.push({aircraft_id:this.aircraft.get(leg.flight),on_board:b.count});
        }
        continue;
      }
      rows.push({aircraft_id:this.aircraft.get(leg.flight),flight_id:leg.flight,vertiport:this.id,
        phase:leg.inbound?'alighting':elapsed<0?'gathering':'boarding',stand:leg.gate,walk:b,
        count:b.count,duration_s:b.duration_s,elapsed_s:elapsed});
    }
    this.deck.setTerminalWalks(rows,this.time,cabins);
    this.onDeck=true;
  }
  clearDeck(){
    if(this.onDeck)this.deck?.setTerminalWalks?.(null);
    this.onDeck=false;this.lastDeck=null;
  }
  observeTransfers(schedule){
    const deck=this.deck;
    if(!finite(deck?.walkTime)||!finite(this.time)||Math.abs(this.time-deck.walkTime)>40)return;
    for(const row of deck.walks??[]){
      if(row.vertiport!==this.id||!finite(row.elapsed_s))continue;
      const start=Math.round((deck.walkTime-row.elapsed_s)*10)/10;
      const key=row.flight_id,prev=this.boardingTimes.get(key);
      if(row.phase==='alighting'){
        this.boardingTimes.set(key,{unloaded_s:start+row.duration_s+(row.walk?.lounge?.duration_s??0),
          descent_s:leavingDeck(row.walk,start),gate:row.stand});
      }else if(row.phase==='gathering'&&(!prev||prev.gate!==row.stand)){
        // An overdue gathering count freezes at −0.5. Do not move the whole party on each poll.
        const scheduled=schedule.movements.find(m=>m.flight_id===key)?.time_s;
        const gather_s=row.elapsed_s>=-.5&&finite(scheduled)?scheduled:start;
        this.boardingTimes.set(key,{gather_s,gate:row.stand});
      }else if(row.phase==='boarding'){
        const due=schedule.movements.find(m=>m.flight_id===key)?.time_s;
        this.boardingTimes.set(key,{gather_s:prev?.gather_s??due??start,boarding_s:start,gate:row.stand});
      }
    }
    return {...schedule,movements:schedule.movements.map(m=>{
      const transfer=this.boardingTimes.get(m.flight_id);
      return transfer?{...m,...transfer,gate:transfer.gate||m.gate}:m;
    })};
  }
  async refresh(serial,clock) {
    if(serial!==this.serial)return;
    try {
      const controller=this.controller=new AbortController();
      let schedule=clock.kind==='watch'?(clock.owner&&(this.schedule??watchDay(clock.owner,this.id))):
        clock.kind==='single'?singleSchedule(clock.owner,this.id):await this.readSchedule(this.id,controller.signal);
      if(serial!==this.serial)return;
      if(!schedule||schedule.available===false||!Array.isArray(schedule.movements)){
        this.state='empty';this.result=this.schedule=null;this.signature=null;
        if(clock.kind==='watch')this.nextRead=performance.now()+1000;
        return;
      }
      if(schedule.vertiport_id!==this.id)throw new Error('Different terminal');
      if(clock.kind==='schedule')schedule=this.observeTransfers(schedule)??schedule;
      this.schedule=schedule;
      if(!finite(this.time))this.time=schedule.time_s;
      if(!finite(this.time)){this.state='loading';this.nextRead=-Infinity;return;}
      this.bucket=Math.floor(this.time/CLOCK_STEP);
      const window=withEarlyCheckIn(schedule,this.time);
      const {rows,estimate}=visitWindow(window,this.time);
      this.estimate=estimate;
      const signature=JSON.stringify(rows);
      if(this.signature!==signature) {
        if(this.result&&Math.abs(this.time-this.projectedAt)>CLOCK_STEP*2){
          this.result=this.signature=null;this.state='loading';this.clearDeck();
        }
        const result=rows.length?await this.project(this.id,rows,controller.signal):null;
        if(serial!==this.serial)return;
        this.firstVisits=indexTracks(result);
        const ids=new Set(rows.map(m=>m.flight_id));
        this.transfers=window.movements.filter(m=>ids.has(m.flight_id)&&Math.abs(m.time_s-this.time)<43200);
        this.aircraft=new Map(this.transfers.map(m=>[m.flight_id,m.aircraft_id]));
        this.departures=new Map(this.transfers.map(m=>[m.flight_id,m.atd_s]));
        this.result=result;this.signature=signature;
        this.projectedAt=this.time;
      }
      this.state='ready';
    } catch(error) {
      if(serial!==this.serial)return;
      this.state='error';this.nextRead=performance.now()+5000;
      this.result=this.signature=null;this.clearDeck();
    } finally {
      if(serial===this.serial)this.pending=this.controller=null;
    }
  }
  snapshot() {
    return occupants(this.result,this.time);
  }
  journey(id,reading,nextService=false) {
    if(!id||this.state!=='ready')return null;
    const departure=m=>m.flight_id===id&&m.direction==='departure';
    let row=this.schedule?.movements.find(departure);
    // A watched flight ID is reused when the service clock wraps at the first departure.
    // While it still points to yesterday's completed trip, follow the selected upcoming one.
    const following=this.transfers?.some(m=>m.flight_id===id&&m.nextService);
    if((nextService||following)&&this.schedule?.next&&this.time>(row?.atd_s??row?.time_s)+180){
      row=this.schedule.next.find(departure);
    }
    if(!row||row.status==='cancelled')return null;
    const count=row.passengers??(this.schedule.watch?row.seats:null);
    if(!Number.isInteger(count)||count<=0)return null;
    let indoor=0,waiting=0;
    for(const p of reading?.people??[])if(p.flight===id&&!p.inbound){
      indoor++;
      if(p.action==='sit'||p.action==='wait')waiting++;
    }
    const deck=this.deck;
    const single=this.kind==='single'?this.owner?.boarding:null;
    const walk=single?{walk:single,phase:'boarding'}:
      deck?.walks?.find(w=>w.flight_id===id&&w.vertiport===this.id&&w.phase!=='alighting');
    const done=finite(row.atd_s)&&this.time>=row.atd_s;
    const late=Math.max((done?row.atd_s:this.time)-row.time_s,row.late_s??0);
    const cabin=deck?.cabins?.find(c=>c.aircraft_id===row.aircraft_id);
    const aboard=done?count:walk?(deck.aboardAt?.(walk,single?this.time:undefined)??walk.on_board??0):
      this.time>=(row.boarding_s??row.time_s)?Math.min(count,cabin?.on_board??0):0;
    return {flight:id,gate:row.gate,count,indoor,waiting,aboard,done,deck:walk?.phase,
      firstVisit:this.kind==='watch'&&this.result?this.firstVisits?.get(id):undefined,
      upcoming:!done&&!walk&&!indoor&&!aboard&&this.time<row.time_s,
      delay:late>=180?Math.round(late/60):0};
  }
  board() {
    if(!finite(this.time))return [];
    const rows=displayedRows(this.schedule?.movements,this.time);
    for(const walk of this.deck?.walks??[]){
      if(walk.vertiport!==this.id||walk.phase!=='boarding')continue;
      const row=rows.find(r=>r.flight_id===walk.flight_id);
      if(row&&row.actual===null&&row.status!=='cancelled')row.status='boarding';
    }
    if(this.schedule?.next&&!rows.some(r=>r.direction==='departure'&&r.actual==null)){
      rows.push(...displayedRows(this.schedule.next,this.time));
    }
    return rows;
  }
  cancel() {
    this.serial++;
    this.controller?.abort();
    this.pending=this.controller=null;
  }
  destroy(){this.cancel();this.clearDeck();this.result=this.schedule=null;}
}

/** Wire a visit to the same globe, selection and controls that opened the port card. */
export async function visitOperatingTerminal({globe,id,translate,watch,scenario,single,readSchedule,request,signal}) {
  const {openTerminal}=await import('/visualization/terminal_walk/visit.js');
  if(signal.aborted||globe.terminalWalk?.active)return null;
  const flat=globe.is2D();
  if(flat)await globe.setSceneMode('3d');
  let entered=false;
  const restore=()=>{
    if(globe.viewer.isDestroyed())return;
    if(entered){
      entered=false;
      globe.terminalWalk=null;
      globe.setUamDisplay({});
    }
    if(flat&&!signal.aborted)void globe.setSceneMode('2d');
  };
  try {
    const visitor=await openTerminal({C:globe.C,viewer:globe.viewer,layer:globe.vertiportLayer,id,parts,translate,signal,
      createFeed:floor=>new TerminalVisits({id,watch,scenario,single,readSchedule,deck:globe.scenarioPassengers,
        project:(port,movements,signal)=>request('/api/operations/context/vertiports/'+encodeURIComponent(port)+'/terminal',
          {method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({movements,fittings:floor.fittings})})}),
      onClose:restore});
    if(!visitor?.active){restore();return null;}
    globe.terminalWalk=visitor;
    entered=true;
    globe.setUamDisplay({});
    return visitor;
  }catch(error){restore();throw error;}
}
