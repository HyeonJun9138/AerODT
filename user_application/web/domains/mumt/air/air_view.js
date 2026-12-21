// MUMT · FighterSim, what the page makes of a run's status. Pure functions, no DOM. The status is
// the session's (air_session.py) around the run's snapshot (digital_twin/runtime/mumt_air/run.py).
// The run's own words (digital_twin/contracts/mumt_air.py).
export const ROLE_NAMES=Object.freeze({lead:'편대장기',wingman:'무인 편대기',ew:'전자전 무인기',swarm:'군집 소형 무인기',bandit:'적 항공기'});
export const ROLE_COLORS=Object.freeze({lead:'#ffd166',wingman:'#4cc9f0',ew:'#b392f0',swarm:'#80ffdb',bandit:'#ff6b6b'});
export const THREAT_STATES=Object.freeze({unknown:'미식별',located:'위치 추정',jammed:'재밍 중',suppressed:'무력화',destroyed:'파괴'});
export const TARGET_STATES=Object.freeze({unknown:'미식별',found:'식별',assigned:'할당',destroyed:'파괴'});
export const LINK_STATES=Object.freeze({good:'링크 양호',degraded:'링크 약함',lost:'링크 끊김'});
export const RUN_STATES=Object.freeze({empty:'시나리오 없음',ready:'준비',running:'수행 중',paused:'일시정지',finished:'완료'});
const AIRCRAFT_STATES=Object.freeze({lost:'손실',rtb:'복귀',done:'임무 종료'});
// What an enemy aircraft is: a fighter, or a drone.
export const enemyKind=item=>item?.model==='swarm_drone'?'적 무인기':item?.model==='bandit_fighter'?'적 전투기':ROLE_NAMES.bandit;
const pad=n=>String(Math.floor(n)).padStart(2,'0');
const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
const number=value=>finite(value)?Math.round(Number(value)).toLocaleString('ko-KR'):'—';
const km=metres=>finite(metres)?(Number(metres)/1000).toFixed(1):'—';
export function clock(seconds){
  const s=Math.max(0,Number(seconds)||0);
  return `${pad(s/3600)}:${pad(s%3600/60)}:${pad(s%60)}`;
}
export function summary(status){
  const run=status?.run??{},phase=status?.phase??null,phases=status?.phases??[];
  return {state:run.state??'empty',stateText:RUN_STATES[run.state]??RUN_STATES.empty,time:clock(run.simTimeS),speed:run.speed??1,
    speeds:run.speeds??[1,2,5,10,30],revision:run.revision??0,scenarioID:run.scenarioID??null,title:status?.scenario?.title??null,
    phaseIndex:phase&&finite(phase.index)?Number(phase.index)+1:null,phaseCount:phases.length,phaseName:phase?.name??null,phaseDetail:phase?.detail??null,
    playing:run.state==='running'};
}
// What one aircraft is doing, in the fewest words: lost first, then what the jamming does to it,
// then its task.
export function aircraftWord(item){
  if(AIRCRAFT_STATES[item?.state]&&item.state!=='flying')return {text:AIRCRAFT_STATES[item.state],tone:item.state==='lost'?'danger':'idle'};
  if(item?.link?.state==='lost')return {text:LINK_STATES.lost,tone:'danger'};
  if(item?.gnss?.state==='jammed')return {text:'GPS 재밍',tone:'caution'};
  // An enemy sensor holds it: the radar warning receiver's cue.
  if(item?.side!=='red'&&item?.tracked)return {text:'레이더 경보',tone:'caution'};
  if(item?.link?.state==='degraded')return {text:LINK_STATES.degraded,tone:'caution'};
  return item?.task?{text:item.task,tone:''}:null;
}
export function aircraftRows(status){
  return (status?.aircraft??[]).map(item=>{
    const speed=finite(item.speed)?Number(item.speed):null,alt=finite(item.altitude)?Number(item.altitude):null;
    return {id:item.id,callsign:item.callsign??String(item.id),role:item.role,
      roleText:item.side==='red'?enemyKind(item):ROLE_NAMES[item.role]??'',side:item.side??'blue',
      color:item.side==='red'?ROLE_COLORS.bandit:ROLE_COLORS[item.role]??'#e8f0ed',state:item.state??'flying',alive:item.state!=='lost',
      task:item.task??'',word:aircraftWord(item),
      link:item.link?.state??null,linkText:LINK_STATES[item.link?.state]??null,
      gnss:item.gnss?.state??null,gnssErrorM:finite(item.gnss?.errorM)?Number(item.gnss.errorM):null,
      weapons:Object.entries(item.weapons??{}).filter(([,count])=>finite(count)),
      altitude:alt===null?null:Math.round(alt),speedKmh:speed===null?null:Math.round(speed*3.6)};
  });
}
// The radar's reach now: clear-sky range and, when jamming cuts it somewhere, the shortest.
export function radarReach(threat){
  const radar=threat?.radar;
  if(!radar?.on)return null;
  const clear=finite(radar.rangeM)?Number(radar.rangeM):null;
  const ranges=(radar.coverage??[]).map(pair=>Number(pair?.[1])).filter(Number.isFinite);
  const least=ranges.length?Math.min(...ranges):null;
  return {clearKm:clear===null?null:clear/1000,leastKm:least===null?null:least/1000,
    notched:clear!==null&&least!==null&&least<clear*.9};
}
// The enemy as the operator knows it: radar sites, targets, enemy aircraft. Unknown ones last.
export function enemyRows(status){
  const rows=[];
  // A threat no one knows of yet (a pop-up site) is not listed until it shows itself.
  for(const t of status?.threats??[])if(!t.hidden)rows.push({kind:'threat',id:String(t.id),name:t.name??t.type??'',state:t.state??'unknown',
    stateText:THREAT_STATES[t.state]??'',reach:radarReach(t),order:t.state==='unknown'?2:t.state==='destroyed'?1:0});
  for(const t of status?.targets??[])rows.push({kind:'target',id:String(t.id),name:t.name??t.type??'',state:t.state??'unknown',
    stateText:TARGET_STATES[t.state]??'',assignedTo:t.assignedTo??null,order:t.state==='unknown'?2:t.state==='destroyed'?1:0});
  // An enemy aircraft is known while our sensors hold it.
  for(const a of status?.aircraft??[])if(a.side==='red'){
    const state=a.state==='lost'?'destroyed':a.tracked===false?'unknown':'located';
    rows.push({kind:'aircraft',id:String(a.id),name:a.callsign??String(a.id),state,
      stateText:state==='destroyed'?'격추':state==='unknown'?'미탐지':enemyKind(a),order:state==='unknown'?2:state==='destroyed'?1:0});
  }
  return rows.sort((a,b)=>a.order-b.order);
}
export function enemyCounts(status){
  const rows=enemyRows(status);
  return {total:rows.length,known:rows.filter(row=>row.state!=='unknown').length,destroyed:rows.filter(row=>row.state==='destroyed').length};
}
export function phaseRows(status){
  return (status?.phases??[]).map((phase,index)=>({index:index+1,id:phase.id,name:phase.name,state:phase.state??'pending'}));
}
// The numbers the scenario is about (the deck's four, and the score), only those the run reports.
export function metricRows(status){
  const m=status?.metrics??{},rows=[];
  const span=(pair,unit,digits=0)=>{
    const from=pair?.start??pair?.clear??pair?.straight,to=pair?.now??pair?.jammed??pair?.masked;
    return finite(from)&&finite(to)?`${Number(from).toFixed(digits)} → ${Number(to).toFixed(digits)} ${unit}`:null;
  };
  const geoloc=span(m.geolocErrorM,'m');if(geoloc)rows.push({id:'geoloc',label:'위협 위치 오차',value:geoloc});
  // The radar's range only once the jamming has cut it.
  const cut=finite(m.detectRangeKm?.clear)&&finite(m.detectRangeKm?.jammed)&&Number(m.detectRangeKm.jammed)<Number(m.detectRangeKm.clear);
  const detect=cut?span(m.detectRangeKm,'km',1):null;if(detect)rows.push({id:'detect',label:'적 레이더 탐지거리',value:detect});
  if(finite(m.auctionRounds)&&m.auctionRounds>0)rows.push({id:'auction',label:'임무 할당',value:`입찰 ${m.auctionRounds}회`});
  const exposure=span(m.exposureS,'초');if(exposure)rows.push({id:'exposure',label:'레이더 노출',value:exposure});
  if(finite(m.targetsTotal)&&m.targetsTotal>0)rows.push({id:'targets',label:'표적 파괴',value:`${m.targetsDestroyed??0} / ${m.targetsTotal}`});
  if(finite(m.linkLossS)&&m.linkLossS>0)rows.push({id:'link',label:'링크 끊김',value:`${Math.round(m.linkLossS)}초`});
  return rows;
}
// Approvals being waited on (the deck's 승인, with its delay): what, who approves, how long so far.
export function waitingApprovals(status){
  const tasks=new Map((status?.tasks??[]).map(task=>[String(task.id),task]));
  const callsign=id=>(status?.aircraft??[]).find(item=>String(item.id)===String(id))?.callsign??null;
  const now=Number(status?.run?.simTimeS);
  return (status?.approvals??[]).filter(item=>item?.state==='waiting').map(item=>({id:item.id,task:tasks.get(String(item.task))?.name??'',
    aircraft:callsign(item.aircraft)??'',by:item.approver==='command'?'본부':callsign(item.approver)??'',
    waitS:finite(item.requestedS)&&Number.isFinite(now)?Math.max(0,Math.round(now-Number(item.requestedS))):null}));
}
export function approvalText(status){
  const [first,...rest]=waitingApprovals(status);
  if(!first)return null;
  return ['승인 대기',first.by,first.task,first.waitS===null?null:`${first.waitS}초`,rest.length?`외 ${rest.length}건`:null].filter(Boolean).join(' · ');
}
// What a new phase is about, for the camera: our aircraft whose task the phase changed, and the
// known sites, targets and enemy aircraft near them. Null when the phase changed no one's task.
export function phaseFocus(before,after,{nearM=30000}={}){
  const was=new Map((before?.aircraft??[]).map(item=>[String(item.id),item.task??'']));
  const actors=(after?.aircraft??[]).filter(item=>item.side!=='red'&&item.state!=='lost'&&finite(item.latitude)&&
    was.has(String(item.id))&&was.get(String(item.id))!==(item.task??''));
  if(!actors.length)return null;
  const metres=(a,b)=>Math.hypot((a.latitude-b.latitude)*111320,(a.longitude-b.longitude)*111320*Math.cos(a.latitude*Math.PI/180));
  const near=item=>finite(item.latitude)&&actors.some(actor=>metres(actor,item)<=nearM);
  const around=[...(after?.threats??[]).filter(item=>!item.hidden&&item.state!=='unknown'),
    ...(after?.targets??[]).filter(item=>item.state!=='unknown'),
    ...(after?.aircraft??[]).filter(item=>item.side==='red'&&item.state!=='lost'&&item.tracked)].filter(near);
  return [...actors,...around].map(item=>({latitude:Number(item.latitude),longitude:Number(item.longitude),altitude:Number(item.altitude)||0}));
}
// Events not shown yet, as notices: a word for what happened, never a log.
export function newEvents(before,after){
  const seen=new Set((before?.events??[]).map(event=>`${event.t}|${event.text}`));
  return (after?.events??[]).filter(event=>!seen.has(`${event.t}|${event.text}`)).map(event=>event.text).filter(Boolean);
}
export function scenarioPoints(status){
  const points=[];
  for(const item of [...(status?.aircraft??[]),...(status?.threats??[]),...(status?.targets??[])])
    if(finite(item.latitude)&&finite(item.longitude))points.push({latitude:Number(item.latitude),longitude:Number(item.longitude)});
  return points;
}
// The card for what the pointer is on: [[title, chip, colour], ...lines, hint].
export function hoverLines(status,hit,followed=null){
  if(!hit)return null;
  if(hit.kind==='aircraft'){
    const row=aircraftRows(status).find(item=>String(item.id)===String(hit.id));
    if(!row)return null;
    const lines=[[row.callsign,row.roleText,row.color],[`고도 ${number(row.altitude)} m · ${number(row.speedKmh)} km/h`]];
    if(row.task&&row.alive)lines.push([row.task]);
    const jam=[row.link&&row.link!=='good'?row.linkText:null,row.gnss==='jammed'?`GPS 재밍 · 위치 오차 ${number(row.gnssErrorM)} m`:null].filter(Boolean);
    if(jam.length)lines.push([jam.join(' · ')]);
    if(row.weapons.length)lines.push([row.weapons.map(([name,count])=>`${name} ${count}`).join(' · ')]);
    lines.push([String(followed)===String(row.id)?'누르면 따라가기 해제':'누르면 따라가기']);
    return lines;
  }
  if(hit.kind==='threat'){
    const threat=(status?.threats??[]).find(item=>String(item.id)===String(hit.id));
    if(!threat)return null;
    const lines=[[threat.name??threat.type??'',THREAT_STATES[threat.state]??'',null]];
    const reach=radarReach(threat);
    if(reach?.clearKm!==null&&reach)lines.push([reach.notched?`탐지거리 ${reach.clearKm.toFixed(1)} km · 재밍 방향 ${reach.leastKm.toFixed(1)} km`
      :`탐지거리 ${reach.clearKm.toFixed(1)} km`]);
    if(finite(threat.engagementRangeM))lines.push([`교전 범위 ${km(threat.engagementRangeM)} km`]);
    if(finite(threat.estimate?.errorM))lines.push([`추정 위치 오차 ${number(threat.estimate.errorM)} m`]);
    lines.push(['누르면 가까이 보기']);
    return lines;
  }
  const target=(status?.targets??[]).find(item=>String(item.id)===String(hit.id));
  if(!target)return null;
  const by=target.assignedTo===null||target.assignedTo===undefined?null:
    (status?.aircraft??[]).find(item=>String(item.id)===String(target.assignedTo))?.callsign??null;
  return [[target.name??target.type??'',TARGET_STATES[target.state]??'',null],by&&target.state!=='destroyed'?[`할당 ${by}`]:null,['누르면 가까이 보기']]
    .filter(Boolean);
}
