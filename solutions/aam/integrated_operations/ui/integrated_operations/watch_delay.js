// Why a flight lands late, told in parts that add up to the minutes shown. Only what the record of the day holds is
// named: when it was to leave and left, the flight its aircraft came from, and the waits its track shows.
import {trackOf} from './watch_tracks.js';

const LATE_S=300,RETRY_MS=5000;
const minutes=seconds=>Math.round(seconds/60);
// When a flight lands: as it was flown where that is known, as planned otherwise.
export const landingAt=flight=>flight.arrival??flight.planned_landing;
// How many minutes late a flight lands, or nought under five.
export const lateMinutes=flight=>{const late=landingAt(flight)-flight.planned_landing;return late>=LATE_S?minutes(late):0;};
const leftLate=flight=>Number.isFinite(flight.departure)&&Number.isFinite(flight.scheduled)?minutes(flight.departure-flight.scheduled):0;
// The minutes lost since it left its stand: only its track can say where.
export const lostUnderWay=flight=>lateMinutes(flight)-leftLate(flight);

// The flight before is why this one left late when it landed late itself and its aircraft then stood no longer than planned.
export function heldByPrevious(flight,previous){
  if(!previous||!(leftLate(flight)>=1)||!(landingAt(previous)-previous.planned_landing>=60))return false;
  return flight.departure-landingAt(previous)<=flight.scheduled-previous.planned_landing+60;
}

// `waits`: {ground, hold, holdFrom} in seconds (WaitReader), or null before the track was read, when what went on
// after the departure is not told yet. The words of the parts.
export function delayParts(flight,previous,waits,time,say=ko=>ko){
  if(!lateMinutes(flight))return [];
  const left=leftLate(flight);
  let rest=lostUnderWay(flight);
  // A wait explains no more than the minutes that were lost: some waiting is part of every plan. Holding never is.
  const take=seconds=>{const n=Math.max(0,Math.min(rest,minutes(seconds??0)));rest-=n;return n;};
  const hold=take(waits?.hold),ground=take(waits?.ground);
  return [left>=1&&say(`출발 ${left}분 늦음`,`left ${left} min late`)+(heldByPrevious(flight,previous)?say(' (앞 편 지연)',' (previous flight late)'):''),
    ground>=1&&say(`이륙 대기 ${ground}분`,`${ground} min waiting to take off`),
    hold>=1&&say(`공중 대기 ${hold}분`,`${hold} min holding`)+(waits.holdFrom>time?say(' 예상',' expected'):''),
    rest>=1&&waits&&say(`출발 뒤 ${rest}분`,`${rest} min since`),
    rest<=-1&&say(`출발 뒤 ${-rest}분 단축`,`${-rest} min made up since`)].filter(Boolean);
}

// How long a flight stood still between its stand and its take-off, and how long it was held in the air. `pieces`: its
// samples of one slice after the other; slices overlap.
export function waitsIn(pieces,{phases,departure}){
  const waits={ground:0,hold:0,holdFrom:null},taxi=phases.indexOf('gate_out'),holding=phases.indexOf('hold');
  let last=null;
  for(const points of pieces){
    const {columns:c,from,length}=trackOf(points);
    for(let at=from;at<from+length;at++){
      const time=c.time[at]/10;
      if(last&&time<=last.time)continue;
      const span=last&&time-last.time<=3?time-last.time:0;
      if(last?.phase===holding){waits.hold+=span;waits.holdFrom??=last.time;}
      if(last?.phase===taxi&&last.time>=departure&&!last.speed)waits.ground+=span;
      last={time,phase:c.phase[at],speed:c.speed[at]};
    }
  }
  return waits;
}

// The waits of the flights that are asked for, read from the slices of the day once and kept. Slices are read one after
// the other, for all flights of a list together, and nothing of them is held.
export class WaitReader{
  // peek(key) -> the rows of a slice; told(): something new is known.
  constructor(day,peek,told=()=>{}){Object.assign(this,{day,peek,told,known:new Map()});}
  // The waits of a flight, null while they are not known. Only a flight that lost time under way is looked up.
  of(flight){return this.known.get(flight.id)??null;}
  want(flights){
    if(Date.now()<this.rests)return;
    const {known}=this,fresh=flights.filter(f=>!known.has(f.id)&&lateMinutes(f)&&lostUnderWay(f)>=1&&Number.isFinite(f.arrival));
    if(!fresh.length)return;
    for(const f of fresh)known.set(f.id,null);
    // Those asked for in one go, a whole list, are read together.
    if(this.asked){this.asked.push(...fresh);return;}
    this.asked=fresh;
    queueMicrotask(()=>{const flights=this.asked;this.asked=null;void this.read(flights).catch(()=>{this.rests=Date.now()+RETRY_MS;for(const f of flights)known.delete(f.id);});});
  }
  async read(flights){
    const {day}=this;
    this.places??=new Map(day.flights.map((f,index)=>[f.id,index]));
    const slice=seconds=>Math.floor((seconds-day.start)/day.step),keys=new Set();
    for(const f of flights)for(let k=slice(f.departure);k<=slice(f.arrival);k++)keys.add(k);
    const pieces=new Map(flights.map(f=>[f.id,[]]));
    for(const key of [...keys].sort((a,b)=>a-b)){
      const rows=await this.peek(key);
      for(const f of flights){
        const points=rows[this.places.get(f.id)];
        // Its own samples only: the columns belong to everybody of the slice.
        if(points){const {columns:c,from,length}=trackOf(points);pieces.get(f.id).push({from:0,length,columns:Object.fromEntries(['time','phase','speed'].map(name=>[name,c[name].slice(from,from+length)]))});}
      }
    }
    for(const f of flights)this.known.set(f.id,waitsIn(pieces.get(f.id),{phases:day.phases,departure:f.departure}));
    this.told();
  }
}
