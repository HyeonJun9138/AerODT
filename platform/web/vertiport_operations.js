// Display-only resource and weather projections.
// The screen calls a gate a 주기장 (stand); the data keeps its gate keys (design_system/DESIGN.md, 글).
export const RESOURCE_NAMES = {gate:'주기장',fato:'FATO',charger:'충전',taxiway:'유도로'};
export const STATUS = {free:'가용',occupied:'점유',reserved:'예정',closed:'폐쇄',conflict:'조정 필요',unknown:'미연결'};
export const MINUTE = 60000;
const HANDLING = {parked:'가용',approach:'기체 접근',engage:'스키드 체결',secured:'승객 탑승',
  lift:'인양 중',loaded:'기체 이송',lower:'기체 내림',release:'스키드 분리',clear:'장비 복귀'};

// The same server snapshot drives the map popup and the PSU deck view.
export function carrierCard(e, record, live, control=null) {
  const gates=record?.layout?.gates?.length??record?.gates??0;
  const capacity=record?.carrier_count??record?.layout?.carrier_count??(gates<=3?1:gates<=6?2:gates<=12?3:4);
  const fleet=!live?.stale && live?.carriers;
  const units=fleet?.units,requests=fleet?.queue??[];
  const available=units?.filter(u=>u.phase==='parked').length;
  const card=e('section',{class:'vp-carriers','aria-label':'KADA 지상 이동장비'},
    e('div',{class:'vp-carrier-head'},e('strong',{text:'KADA 지상 이동장비'}),
      e('span',{text:'가용'}),e('b',{text:units?`${available} / ${units.length}`:`— / ${capacity}`}),
      e('span',{text:'배차 대기'}),e('b',{'data-wait':String(requests.length>0),text:units?String(requests.length):'—'})));
  if(!units)return card;
  const duration=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
  const line=(r,index)=>{
    const waiting=index!=null, state=waiting?'waiting':r.phase;
    const activity=r.reason?.includes('유도로 연결')?'경로 단절':r.reason?.includes('통과')?'통로 대기':
      waiting?'배차 대기':r.reason?'통로 대기':HANDLING[r.phase]??'—';
    const elapsed=waiting?r.wait_s:r.busy_s;
    const canFollow=Boolean(!waiting&&control&&r.position_m),selected=control?.selected===r.equipment&&!waiting;
    const name=waiting?'#'+(index+1):r.equipment.split('-').at(-1);
    const action=selected?'추적 중':'추적';
    const pad=r.fato??'FATO',start=r.inbound?pad:r.gate,end=r.inbound?r.gate:pad;
    const journey=r.phase==='approach'?'→ '+start:r.phase==='clear'?'→ 주기 위치':r.gate?start+' → '+end:'—';
    return e(canFollow?'button':'div',{class:'vp-carrier-row','data-phase':state,
      ...(canFollow?{type:'button','data-equipment':r.equipment,'aria-pressed':String(selected),
        title:name+' '+action,onclick:event=>control.pick(r,event)}:{})},
      e('strong',{text:name,title:r.equipment??''}),
      e('span',{text:activity,title:r.reason??activity}),
      e('span',{text:r.flight_id??'—',title:r.aircraft_id??''}),
      e('span',{text:journey}),
      e('time',{text:Number.isFinite(elapsed)?duration(elapsed):'—',title:waiting?'배차 대기 시간':'장비 사용 시간'}),
      canFollow?e('span',{class:'vp-track-action',text:action}):null);
  };
  card.append(e('div',{class:'vp-carrier-list'},...units.map(u=>line(u,null)),...requests.map(line)));
  return card;
}
export const timeLabel = ms => new Date(ms).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false});
export function resourcesOf(record) {
  const l=record?.layout??{};
  return [['fato',l.fatos],['gate',l.gates],['charger',l.chargers],['taxiway',l.edges]].flatMap(([kind,items]) =>
    (items??[]).map(item=>({...item,kind,key:`${kind}:${item.id}`})));
}
// Split server ledgers are authoritative: an assigned/planned stand in another
// row cannot move or release the aircraft that is still physically on it.
export function observedStandState(id,stands={},reservations={}) {
  const occupant=stands?.[id],reservation=reservations?.[id];
  if(typeof occupant==='string'&&occupant.trim())return {state:'occupied',occupants:[occupant]};
  if(typeof reservation==='string'&&reservation.trim())return {state:'reserved',occupants:[reservation]};
  return {state:'free',occupants:[]};
}

// The operator owns pad occupancy and facility availability. A charger also
// has a physical plug: the aircraft reports the cabinet it is connected to.
export function reportedResourceStates(deck, resources, now, lookAheadS) {
  const result = new Map();
  if (!deck || !Object.hasOwn(deck, 'resource_report')) return result;
  const report = deck.resource_report;
  const fresh = report && report.vertiport_id === deck.vertiport_id && !deck.stale
    && Number.isFinite(report.observed_s) && Number.isFinite(report.valid_until_s)
    && report.observed_s <= now && now <= report.valid_until_s;
  const observations = new Map((fresh && Array.isArray(report.resources) ? report.resources : [])
    .map(row => [`${row.resource_type}:${row.resource_id}`, row]));
  for (const resource of resources) {
    if (!['fato', 'charger'].includes(resource.kind)) continue;
    const row = observations.get(resource.key);
    if (!row || !['available', 'maintenance', 'closed'].includes(row.operational_state)) {
      result.set(resource.key, {state: 'unknown', occupants: []});
      continue;
    }
    const occupants = new Set(row.occupant_id ? [row.occupant_id] : []);
    let activity;
    if (resource.kind === 'charger') {
      for (const aircraft of deck.standing ?? []) {
        const plug = aircraft.charging_connection;
        if (plug?.charger_id !== resource.id || plug.vertiport_id !== deck.vertiport_id) continue;
        if (!occupants.has(aircraft.flight_id) && aircraft.aircraft_id) occupants.add(aircraft.aircraft_id);
        if (plug.state === 'charging') {
          const power = aircraft.energy?.charge_power_kw;
          activity = Number.isFinite(power) ? `충전 중 ${power.toFixed(1)} kW` : '충전 중';
        } else if (plug.state === 'complete') activity = '충전 완료, 연결 유지';
      }
    }
    if (row.operational_state !== 'available') {
      result.set(resource.key, {state: occupants.size ? 'conflict' : 'closed', occupants: [...occupants],
        reason: row.operational_state === 'maintenance' ? '정비 중' : '운영 중지'});
    } else if (occupants.size) {
      result.set(resource.key, {state: occupants.size > 1 ? 'conflict' : 'occupied', occupants: [...occupants],
        ...(activity && occupants.size === 1 ? {activity} : {})});
    } else {
      // A running booking can outlast the aircraft. It remains a reservation
      // after the operator has reported the physical pad clear.
      const reservations = new Set(row.reservation_id ? [row.reservation_id] : []);
      if (resource.kind === 'fato') {
        for (const slot of deck.pads?.[resource.id] ?? [])
          if (slot.to_s > now && slot.from_s <= now + lookAheadS && slot.flight_id) reservations.add(slot.flight_id);
      }
      result.set(resource.key, {state: reservations.size ? 'reserved' : 'free', occupants: [...reservations]});
    }
  }
  return result;
}
// The taxiway runs a vehicle crosses going from one deck node to another, in
// order. The deck's own topology decides it, so closing or colouring a taxiway
// follows the layout rather than guessing at unrelated ones.
export function taxiRuns(resources,fromId,toId) {
  if(!fromId||!toId||fromId===toId)return [];
  const edges=resources.filter(x=>x.kind==='taxiway');
  const queue=[[fromId,[]]],seen=new Set([fromId]);
  while(queue.length){
    const [id,path]=queue.shift();
    if(id===toId)return path;
    for(const edge of edges){
      const next=edge.from===id?edge.to:edge.to===id?edge.from:null;
      if(next&&!seen.has(next)){seen.add(next);queue.push([next,[...path,edge]]);}
    }
  }
  return [];
}
export function resourceState(resource,flights,closures,now,demo=true) {
  const active=flights.flatMap(f=>f.bookings.filter(b=>b.key===resource.key&&b.start<=now&&b.end>now).map(()=>f.callsign));
  const closed=Boolean(closures[resource.key]);
  const state=closed?(active.length?'conflict':'closed'):!demo?'unknown':active.length>1?'conflict':active.length?'occupied':
    flights.some(f=>f.bookings.some(b=>b.key===resource.key&&b.start>now&&b.start<now+5*MINUTE))?'reserved':'free';
  return {state,occupants:active,reason:closures[resource.key]?.reason};
}
export function nearestWeather(record,weather,now) {
  const frame=record?.layout?.frame??record??{},rad=Math.PI/180;
  if(!Number.isFinite(frame.latitude)||!Number.isFinite(frame.longitude))return null;
  const points=(weather?.points??[]).filter(p=>Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)).map(p=>{
    const a=Math.sin((p.latitude-frame.latitude)*rad/2)**2+Math.cos(p.latitude*rad)*Math.cos(frame.latitude*rad)*Math.sin((p.longitude-frame.longitude)*rad/2)**2;
    return {...p,distance_km:6371*2*Math.asin(Math.sqrt(Math.min(1,a)))};
  }).sort((a,b)=>a.distance_km-b.distance_km);
  const p=points[0];if(!p)return null;
  const raw=p.observed_time,observed=typeof raw==='string'?Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(raw)?raw:raw+'Z'):NaN;
  const received=Number.isFinite(weather.received_time)?weather.received_time*1000:NaN;
  return {...p,observed_ms:observed,stale:!Number.isFinite(observed)||now-observed>60*MINUTE||!Number.isFinite(received)||now-received>60*MINUTE};
}
export function weatherSymbol(point) {
  const c=point?.weather_code;
  if([95,96,99].includes(c))return ['storm','뇌우'];
  if([71,73,75,77,85,86].includes(c))return ['snow','눈'];
  if([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(c))return ['rain','비'];
  if([45,48].includes(c))return ['fog','안개'];
  if(c===0)return ['sun','맑음'];if(c===1)return ['partly','구름 조금'];if(c===2)return ['broken','구름 많음'];if(c===3)return ['cloud','흐림'];
  if(Number.isFinite(point?.cloud_cover_percent))return point.cloud_cover_percent<15?['sun','맑음 추정']:point.cloud_cover_percent<55?['partly','구름 조금 추정']:point.cloud_cover_percent<88?['broken','구름 많음 추정']:['cloud','흐림 추정'];
  return ['unknown','정보 없음'];
}
