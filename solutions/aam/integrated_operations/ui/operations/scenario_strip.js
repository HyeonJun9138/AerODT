// A calculated day (다수 비행) at the foot of the map, as the monitored one is (day_strip.js). Its curve comes from the
// timetables of the vertiports, read once when the day is opened; its numbers from the status the console hears every
// second; who is at each vertiport from the decks, every few seconds. The clock of the day is the server's, so the curve
// is read here and not dragged. The strip itself is fetched with the first day that is opened.
// Off the stand it is not in the air yet, and it lands a little before it stands again (s).
const TAXI_OUT=100,TAXI_IN=60,DECKS_MS=2500,AT_ONCE=3,MINUTES=1800;

// The flights of a day from the timetables of its vertiports: every one is in two of them.
export function flightsOf(boards){
  const flights=new Map();
  for(const {vertiport_id,movements=[]} of boards)for(const row of movements){
    let flight=flights.get(row.flight_id);
    if(!flight)flights.set(row.flight_id,flight={id:row.flight_id,origin:null,destination:null,departure:null,arrival:null});
    if(row.direction==='departure'){flight.departure=row.time_s;flight.origin=vertiport_id;flight.destination??=row.counterpart;}
    else{flight.arrival=row.time_s;flight.destination=vertiport_id;flight.origin??=row.counterpart;}
  }
  return [...flights.values()].filter(f=>Number.isFinite(f.departure)&&Number.isFinite(f.arrival)&&f.arrival>f.departure);
}
// How many are in the air in every minute from midnight on.
export function airborneByMinute(flights){
  const change=new Int32Array(MINUTES+1),counts=[];
  for(const {departure,arrival} of flights){
    const up=departure+TAXI_OUT,down=Math.max(up+60,arrival-TAXI_IN);
    change[Math.max(0,Math.min(MINUTES,Math.ceil(up/60)))]++;change[Math.max(0,Math.min(MINUTES,Math.ceil(down/60)))]--;
  }
  let now=0;
  for(let i=0;i<MINUTES;i++)counts.push(now+=change[i]);
  return counts;
}
export function deckPresence(decks){
  return new Map((decks?.vertiports??[]).map(({vertiport_id,standing=0,moving=0,inbound=0,outbound=0})=>
    [vertiport_id,{here:standing+moving,inbound,outbound}]));
}

export class ScenarioStrip{
  // `api`: {decks(), schedule(vertiport id)}. `layer()`: the vertiports on the map, once there is one.
  constructor({document=globalThis.document,api,layer=()=>null,now=()=>performance.now()}={}){
    Object.assign(this,{document,api,layer,now});
    this.strip=null;this.day=null;this.open=false;this.token=0;this.decksAt=-Infinity;this.clock=null;
  }
  setStatus(status){
    const open=Boolean(status?.loaded&&status.control_open);
    if(!open){if(this.open)this.close();return;}
    this.open=true;
    if(status.scenario_id!==this.day){this.day=status.scenario_id;void this.load(status.scenario_id);}
    const time=status.time_s;
    if(this.strip?.ready){
      this.strip.show(true);
      this.strip.update({time,flying:status.airborne,last:status.flights_completed});
    }
    void this.readDecks(time);
  }
  async load(day){
    const token=++this.token;
    this.strip?.show(false);
    try{
      const [{DayStrip},decks]=await Promise.all([import('../integrated_operations/day_strip.js'),this.api.decks()]);
      const ids=deckPresence(decks).keys(),boards=[];
      // A few at a time: the day has only just been opened, and the map is still coming.
      await Promise.all(Array.from({length:AT_ONCE},async()=>{
        for(const id of ids){
          if(token!==this.token)return;
          boards.push(await this.api.schedule(id));
        }
      }));
      if(token!==this.token||!this.open)return;
      const flights=flightsOf(boards);
      if(!this.strip){
        const english=this.document.documentElement.lang==='en';
        this.strip=new DayStrip({document:this.document,english,last:english?'Arrived':'도착'});
        this.strip.node.classList.add('day-strip--scenario');
        this.document.body.append(this.strip.node);
      }
      this.strip.setDay({start:0,counts:airborneByMinute(flights),flights});
    }catch{
      // Asked again with the next status: a day without its curve is still flown.
      if(token===this.token)setTimeout(()=>{if(token===this.token)this.day=null;},5000);
    }
  }
  // After a jump of the day's clock nobody has landed: nothing breathes.
  async readDecks(time){
    const now=this.now();
    if(this.reading||now-this.decksAt<DECKS_MS)return;
    this.reading=true;this.decksAt=now;
    const {day}=this;
    try{
      const decks=await this.api.decks();
      if(!this.open||day!==this.day)return;
      const jump=this.clock===null||time<this.clock-1||time-this.clock>120;
      this.clock=time;
      this.layer()?.setPresence?.(deckPresence(decks),{jump});
    }catch{/* The next status asks again. */}
    finally{this.reading=false;}
  }
  close(){
    this.open=false;this.day=null;this.token++;this.clock=null;this.decksAt=-Infinity;
    this.strip?.show(false);this.layer()?.setPresence?.(null,{jump:true});
  }
  destroy(){this.close();this.strip?.destroy();this.strip=null;}
}
