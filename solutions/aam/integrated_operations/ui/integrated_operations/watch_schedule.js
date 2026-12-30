// The timetable of the monitored day as lists: which flights a word finds, where the list begins, how a flight stands.
const byDeparture=(a,b)=>a.scheduled-b.scheduled||a.id.localeCompare(b.id);

// A repeated plan is known for the next operating day. None of the
// previous day's actual movements belong to it.
export function matchingFlights(day,{port='',hour='',query=''}={}){
  const q=query.trim().toLowerCase();
  return day.flights.filter(f=>Number.isFinite(f.scheduled)&&
    (hour===''||Math.floor(f.scheduled/3600)%24===Number(hour))&&
    (!port||port===f.origin||port===f.destination)&&
    (!q||[f.id,f.aircraft,f.origin,f.destination,day.ports[f.origin].name,day.ports[f.destination].name,f.ferry?'회송 ferry':'']
      .join(' ').toLowerCase().includes(q))).sort(byDeparture);
}

export function departureBoard(day,now,filters={},list=matchingFlights(day,filters)){
  const full=filters.full;
  const start=list.findIndex(f=>f.scheduled>=now);
  // The final departure can be delayed, airborne or still taxiing in.
  if(!full&&start<0){
    const active=list.filter(f=>f.in_block>now);
    if(active.length)return {nextDay:false,rows:active};
  }
  const nextDay=!full&&start<0&&list.length>0;
  const rows=full||nextDay?list:list.slice(Math.max(0,start));
  return {nextDay,rows};
}

export function flightProgress(f,now,nextDay){
  if(nextDay)return 'planned';
  if(f.in_block!=null&&f.in_block<=now)return 'parked';
  if(f.arrival!=null&&f.arrival<=now)return 'landed';
  if(f.departure!=null&&f.departure<=now)return 'departed';
  return f.scheduled<now?'unconfirmed':'planned';
}

// The next arrivals and departures of a vertiport, soonest first; after the last one of the day, the first of the next.
export function portBoard(day,id,time,{limit=8}={}){
  const pick=(mine,at,done)=>{
    const all=day.flights.filter(f=>f[mine]===id&&Number.isFinite(at(f))).sort((a,b)=>at(a)-at(b)),left=all.filter(f=>!(done(f)<=time));
    return {nextDay:!left.length,rows:(left.length?left:all).slice(0,limit)};
  };
  return {arrivals:pick('destination',f=>f.planned_landing,f=>f.in_block??f.arrival??f.planned_landing),
    departures:pick('origin',f=>f.scheduled,f=>f.takeoff??f.departure??f.scheduled)};
}
