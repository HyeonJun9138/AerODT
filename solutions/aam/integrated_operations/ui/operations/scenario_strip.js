// What a running day (다중 운용) is as a whole: its flights from the timetables of the vertiports, read once when it is
// opened, and who is at each vertiport from the decks, every few seconds. The strip (running_strip.js) draws the curve
// of it, the panel (running_panel.js) its tables, the map how many are at each vertiport.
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
  // onDay({counts, flights} or null): the day as a whole is known, or gone. onDecks(answer): the decks as they are now.
  constructor({document=globalThis.document,api,layer=()=>null,onDay=()=>{},onDecks=()=>{},now=()=>performance.now()}={}){
    Object.assign(this,{document,api,layer,onDay,onDecks,now});
    this.day=null;this.open=false;this.token=0;this.decksAt=-Infinity;this.clock=null;this.whole=null;this.decks=null;
  }
  setStatus(status){
    const open=Boolean(status?.loaded&&status.control_open);
    if(!open){if(this.open)this.close();return;}
    this.open=true;
    if(status.scenario_id!==this.day){this.day=status.scenario_id;void this.load();}
    void this.readDecks(status.time_s);
  }
  async load(){
    const token=++this.token;
    this.tell(null);
    try{
      const decks=await this.api.decks(),ids=deckPresence(decks).keys(),boards=[];
      // A few at a time: the day has only just been opened, and the map is still coming.
      await Promise.all(Array.from({length:AT_ONCE},async()=>{
        for(const id of ids){
          if(token!==this.token)return;
          boards.push(await this.api.schedule(id));
        }
      }));
      if(token!==this.token||!this.open)return;
      const flights=flightsOf(boards);
      this.tell({flights,counts:airborneByMinute(flights)});
    }catch{
      // Asked again with the next status: a day without its curve is still flown.
      if(token===this.token)setTimeout(()=>{if(token===this.token)this.day=null;},5000);
    }
  }
  tell(whole){this.whole=whole;this.onDay(whole);}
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
      this.clock=time;this.decks=decks;
      this.layer()?.setPresence?.(deckPresence(decks),{jump});
      this.onDecks(decks);
    }catch{/* The next status asks again. */}
    finally{this.reading=false;}
  }
  close(){
    this.open=false;this.day=null;this.token++;this.clock=null;this.decksAt=-Infinity;this.decks=null;
    this.tell(null);this.layer()?.setPresence?.(null,{jump:true});
  }
  destroy(){this.close();}
}
