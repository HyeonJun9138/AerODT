// MUMT · 임무 수행, what the page makes of a run's status. Pure functions, no DOM. The status is
// the run's snapshot (digital_twin/runtime/mumt/run.py) with DSS_KU's field names: agentStateList
// is what the SIM published as 0401 (유무인기 상태), targetList what it published as 0402 (표적).
export const AIRCRAFT_COLORS=Object.freeze({1:'#ffd166',2:'#f4a261',3:'#e9c46a',4:'#4cc9f0',5:'#7aa2ff',6:'#80ffdb'});
export const AIRCRAFT_NAMES=Object.freeze({1:'지휘기',2:'편대기1',3:'편대기2',4:'UAV#1',5:'UAV#2',6:'UAV#3'});
export const PHASES=Object.freeze({route:'경로',formation:'편대',loiter:'선회',hover:'제자리',track:'추적',attack:'공격',hold:'대기',rtb:'귀환',done:'완료'});
// Type 6 is DSS_KU's '군인'; shown as a guard post so no person is a target (digital_twin/contracts/mumt.py).
export const TARGET_NAMES=Object.freeze({1:'전차',2:'장갑차',3:'방사포',4:'곡사포',5:'고정고사포',6:'경계초소'});
export const RUN_STATES=Object.freeze({empty:'임무 없음',ready:'준비',running:'수행 중',paused:'일시정지',finished:'완료'});
const pad=n=>String(Math.floor(n)).padStart(2,'0');
const finite=value=>Number.isFinite(value)?value:null;
export function clock(seconds){
  const s=Math.max(0,Number(seconds)||0);
  return `${pad(s/3600)}:${pad(s%3600/60)}:${pad(s%60)}`;
}
// Unknown values stay unknown: '—', never a made-up 0.
export const shown=(value,unit='')=>value===null||value===undefined?'—':`${value}${unit}`;

export function agentRows(status){
  return (status?.agentStateList??[]).map(agent=>{
    const id=Number(agent.aircraftID),c=agent.coordinate??{},v=agent.velocity??{};
    const unmanned=Boolean(agent.isUnmanned),speed=finite(v.speed);
    const sensor=agent.unmannedInfo?.sensorInfo??{};
    return {id,name:agent.label??AIRCRAFT_NAMES[id]??`#${id}`,unmanned,color:AIRCRAFT_COLORS[id]??'#e8f0ed',
      phase:agent.phase??null,phaseText:PHASES[agent.phase]??null,
      altitude:finite(c.altitude)===null?null:Math.round(c.altitude),
      speedKmh:speed===null?null:Math.round(speed*3.6),
      heading:finite(v.heading)===null?null:Math.round(((v.heading%360)+360)%360),
      alive:Number(agent.health??1)!==2,
      filming:Boolean(Number(sensor.filming)===1&&Array.isArray(sensor.footprintCornerList)),
      following:agent.unmannedInfo?.targetFollowing?.targetID??null,
      mission:agent.inputMissionID??null};
  });
}
// A target's engagement, as DSS_KU's engagement monitor read it: 미탐지, 발견, 추적, 공격 할당, 파괴.
export const ENGAGEMENTS=Object.freeze({hidden:'미탐지',found:'발견',tracked:'추적',assigned:'공격 할당',destroyed:'파괴'});
export function targetRows(status){
  return (status?.targetList??[]).map(target=>{
    const destroyed=Boolean(Number(target.isDestroyed)),found=destroyed||Boolean(target.detected);
    const state=destroyed?'destroyed':found?'found':'hidden';
    const engagement=destroyed?'destroyed':Object.hasOwn(ENGAGEMENTS,target.engagement)?target.engagement:state;
    const by=engagement==='tracked'?target.trackedBy:engagement==='assigned'?target.assignedTo:(target.watcher?.aircraftID??null);
    return {id:Number(target.targetID),type:Number(target.targetType),name:TARGET_NAMES[target.targetType]??'표적',
      state,engagement,engagementText:ENGAGEMENTS[engagement],by:by??null,inFrame:Boolean(Number(target.targetInFrame)),
      watcher:target.watcher?.aircraftID??null};
  });
}
// What changed worth a word on screen between two statuses: a target engaged or destroyed, an
// aircraft lost. Not a log: one short line each, and only these.
export function notices(before,after){
  if(!before||!after)return [];
  const out=[],was=new Map(targetRows(before).map(row=>[row.id,row])),alive=new Map(agentRows(before).map(row=>[row.id,row.alive]));
  for(const row of targetRows(after)){
    const old=was.get(row.id);
    if(!old||old.engagement===row.engagement)continue;
    if(row.engagement==='destroyed')out.push(`${row.name} 파괴`);
    else if(row.engagement==='assigned'&&row.by)out.push(`${AIRCRAFT_NAMES[row.by]??''} ${row.name} 공격`);
    else if(row.engagement==='found'&&old.engagement==='hidden')out.push(`${row.name} 발견`);
  }
  for(const row of agentRows(after))if(alive.get(row.id)===true&&!row.alive)out.push(`${row.name} 손실`);
  return out;
}
// The particle a word takes: 이/가, 을/를 by whether it ends in a final consonant. A digit is read
// as Korean reads it (UAV#1이, UAV#2가).
const DIGIT_FINAL=Object.freeze({0:true,1:true,2:false,3:true,4:false,5:false,6:true,7:true,8:true,9:false});
export function particle(word,withFinal,withoutFinal){
  const text=String(word??''),last=text.at(-1)??'',code=last.charCodeAt(0)-0xAC00;
  const final=code>=0&&code<=11171?code%28!==0:Object.hasOwn(DIGIT_FINAL,last)?DIGIT_FINAL[last]:false;
  return `${text}${final?withFinal:withoutFinal}`;
}
// The question the run is waiting on, in the words the operator reads.
const EFFECT_WORDS=Object.freeze({survival:['생존율','저하','유지','향상'],time:['소요 시간','증가','유지','단축'],recognition:['촬영 효과','저하','유지','향상']});
export function promptView(status){
  const prompt=status?.run?.prompt;
  if(!prompt)return null;
  if(prompt.kind==='done')return {id:prompt.id,kind:'done',title:'모든 협업기저임무 완료',text:'계획한 임무를 모두 마쳤습니다.',
    actions:[{choice:'ok',label:'확인',primary:true}]};
  if(prompt.kind==='mission')return {id:prompt.id,kind:'mission',title:'협업기저임무 완료',
    text:`임무 ${prompt.index}/${prompt.count}을 마쳤습니다. 다음 협업기저임무를 수행할까요?`,
    actions:[{choice:'next',label:'다음 임무 수행',primary:true},...(status.run.canRepeat?[{choice:'repeat',label:'현재 임무 재수행'}]:[])]};
  const target=TARGET_NAMES[prompt.targetType]??'표적',watcher=AIRCRAFT_NAMES[prompt.trackedBy]??'무인기';
  return {id:prompt.id,kind:'options',title:'임무 옵션 선택',text:`${particle(watcher,'이','가')} ${particle(target,'을','를')} 추적하고 있습니다.`,
    options:(prompt.options??[]).map(option=>({choice:option.id,name:option.name,recommend:Boolean(option.recommend),
      detail:option.shooter?`${AIRCRAFT_NAMES[option.shooter]??''} · ${(option.distanceM/1000).toFixed(1)} km`:null,
      effects:Object.entries(EFFECT_WORDS).map(([key,[label,...words]])=>({label,word:words[(option.effects?.[key]??0)+1],
        tone:(option.effects?.[key]??0)>0?'up':(option.effects?.[key]??0)<0?'down':'same'}))})),
    actions:[{choice:'keep',label:'현재 임무 유지'}]};
}
export function targetCounts(rows){
  return {total:rows.length,found:rows.filter(row=>row.state!=='hidden').length,destroyed:rows.filter(row=>row.state==='destroyed').length};
}
export function runSummary(status){
  const run=status?.run??{},missions=run.inputMissionIDs??[];
  const current=run.currentInputMissionID??null,index=current===null?-1:missions.indexOf(current);
  // A question never stops the run: it says so, and at what speed the run goes meanwhile
  // (an approval holds it to real time, as DSS_KU's SIM did).
  const waiting=Boolean(run.waiting)&&run.state==='running';
  const held=waiting&&Number.isFinite(run.holdSpeed)&&run.holdSpeed<(run.speed??1);
  return {state:run.state??'empty',stateText:waiting?`결정 대기${held?` · ${run.holdSpeed}×`:''}`:RUN_STATES[run.state]??RUN_STATES.empty,
    time:clock(run.simTimeS),speed:run.speed??1,speeds:run.speeds??[1,2,5,10,30],plan:run.planName??null,revision:run.revision??0,
    mission:index>=0?index+1:null,missions:missions.length,playing:run.state==='running',waiting,held,auto:run.mode==='auto'};
}
// What the map draws once per plan: the missions' corridors and areas, each aircraft's routes,
// and the take-over, hand-over and return points.
export function planFeatures(plan){
  const features=[],coord=p=>[p.longitude,p.latitude];
  for(const mission of plan?.missions??[]){
    for(const line of mission.lines??[])if(line.points?.length>=2)features.push({kind:'mission_line',type:'line',points:line.points.map(coord),width:2,color:'#f2d55c'});
    for(const area of mission.areas??[])if(area.points?.length>=3)features.push({kind:'mission_area',type:'polygon',points:area.points.map(coord),
      fill:area.isHole?.04:.1,dashed:area.isHole,width:1.5,color:'#f2d55c'});
  }
  for(const route of plan?.routes??[])if(route.points?.length>=2)features.push({kind:'route',type:'line',points:route.points.map(coord),
    color:AIRCRAFT_COLORS[route.aircraftID]??'#e8f0ed',width:route.unmanned?1.5:2,dashed:route.unmanned});
  const reference=plan?.reference??{};
  for(const point of reference.takeOver??[])features.push({kind:'takeover',type:'point',points:[coord(point)],size:7});
  for(const point of reference.handOver??[])features.push({kind:'handover',type:'point',points:[coord(point)],size:7});
  for(const point of reference.rtb??[])features.push({kind:'rtb',type:'point',points:[coord(point)],size:7});
  return features;
}
// What a mission is about, for the camera: its areas and corridors and the routes flown for it.
export function missionFocus(plan,mission){
  const id=String(mission);
  return [...(plan?.missions??[]).filter(item=>String(item.inputMissionID)===id)
    .flatMap(item=>[...(item.lines??[]),...(item.areas??[])].flatMap(shape=>shape.points??[])),
  ...(plan?.routes??[]).filter(route=>String(route.inputMissionID)===id).flatMap(route=>route.points??[])];
}
// An options question's target and the aircraft tracking it, for the camera.
export function promptFocus(status){
  const prompt=status?.run?.prompt;
  if(prompt?.kind!=='options')return [];
  const target=(status.targetList??[]).find(item=>Number(item.targetID)===Number(prompt.targetID));
  const agent=(status.agentStateList??[]).find(item=>Number(item.aircraftID)===Number(prompt.trackedBy));
  return [target?.coordinate,agent?.coordinate].filter(c=>Number.isFinite(c?.latitude)&&Number.isFinite(c?.longitude))
    .map(c=>({latitude:c.latitude,longitude:c.longitude,altitude:Number(c.altitude)||0}));
}
export function planPoints(plan){
  return [...(plan?.routes??[]).flatMap(route=>route.points??[]),...(plan?.missions??[]).flatMap(mission=>
    [...(mission.lines??[]),...(mission.areas??[])].flatMap(shape=>shape.points??[]))];
}
