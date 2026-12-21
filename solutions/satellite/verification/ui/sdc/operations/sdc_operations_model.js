// What the SDC operations console shows, worked out from the one answer it reads
// (GET /api/sdc), and what it asks of the server when the operator acts. Nothing here
// asks for or changes anything, and nothing here touches the page.
// A value that is not known is '—', never 0. A requirement that could not be judged is
// said so and is never shown as a pass. The models behind the figures are stand-ins and
// are named so.

const DASH='—';
const finite=value=>Number.isFinite(value)?value:null;
const two=value=>String(value).padStart(2,'0');
const count=value=>Number.isFinite(value)?value.toLocaleString('ko-KR'):DASH;
const fixed=(value,digits,unit='')=>Number.isFinite(value)?`${value.toFixed(digits)}${unit?` ${unit}`:''}`:DASH;
const joined=(...items)=>items.filter(item=>item!==undefined&&item!==null&&item!=='').join(', ');

export const RUN_STATES=Object.freeze({ready:'준비',running:'실행 중',paused:'일시정지',finished:'종료'});
// Who runs a satellite's operating functions.
export const SOURCES=Object.freeze({sim:'모사',em:'EM',sw:'SW'});
export const MODEL_SEATS=Object.freeze([['satellite','위성'],['communication','통신'],['mission_execution','임무 수행'],['resource','자원'],['observation','관측']]);
export const STAND_IN='기준 모사';
export const MISSION_COUNTS=Object.freeze([['captured','촬영'],['analysed','분석'],['kept','선별'],['rejected','제외'],['delivered','지상 전달'],
  ['lost','유실'],['waiting','분석 대기'],['in_transit','전송 중'],['rejected_commands','거절된 명령']]);
export const OPERATING_FUNCTIONS=Object.freeze([['mission_composition','임무 편성'],['observation_analysis','관측 분석'],
  ['storage_placement','저장 배치'],['transmission_control','전송 제어']]);
export const FAULT_KINDS=Object.freeze([['node','위성'],['link','링크'],['station','지상국']]);
export const JUDGEMENTS=Object.freeze({PASS:'PASS',FAIL:'FAIL',INVALID:'판정 불가',NA:'해당 없음'});
export const BINDING_STATES=Object.freeze({connected:'연결됨',connecting:'연결 중',error:'연결 실패',closed:'닫힘'});
export const DEFAULT_TARGET_PORT=47001;
export const DEFAULT_FAULT_S=600;
const LOW_BATTERY_PCT=10;
const FAULT_KIND_NAMES=Object.fromEntries(FAULT_KINDS);
const DATA_STATES={raw:'분석 대기',analysing:'분석 중',kept:'선별',rejected:'제외',delivered:'지상 전달',lost:'유실'};
const ERROR_CODES={local_only:'이 PC에서만 설정 가능',same_origin_required:'이 화면에서 보낸 요청만 허용'};

// ---- time
export function clock(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return DASH;
  const whole=Math.floor(seconds);
  return `${two(Math.floor(whole/3600))}:${two(Math.floor(whole/60)%60)}:${two(whole%60)}`;
}
export const elapsed=seconds=>Number.isFinite(seconds)&&seconds>=0?`T+${clock(seconds)}`:DASH;
export function utcText(iso){
  const match=typeof iso==='string'?iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/):null;
  return match?`${match[1]} ${match[2]} UTC`:DASH;
}

// What a refusal says: the server's own words, or what its code means.
export function errorMessage(body,http){
  const error=typeof body?.error==='string'?body.error.trim():'';
  return ERROR_CODES[error]??(error||`요청 처리 실패${Number.isFinite(http)?` (${http})`:''}`);
}

// ---- 시뮬레이션 실행: where the run stands and what may be asked of it
export function runStrip(status,{failed=false,pending=false}={}){
  const run=status?.run,known=run&&RUN_STATES[run.state]?run.state:null;
  const time=finite(run?.sim_time_s),duration=finite(run?.duration_s);
  const share=time===null||duration===null||duration<=0?null:Math.max(0,Math.min(1,time/duration));
  const running=known==='running',finished=known==='finished';
  return {
    state:failed?'error':known??'unknown',label:failed?'서버 응답 없음':known?RUN_STATES[known]:'확인 중',
    time:elapsed(time),utc:utcText(run?.utc),share,progress:share===null?DASH:`${(share*100).toFixed(1)} %`,duration:duration===null?DASH:clock(duration),
    toggle:{action:running?'pause':'start',label:running?'일시정지':'시작',disabled:pending||!known||finished,
      reason:finished?'끝난 실행, 초기화 후 시작':''},
    step:{disabled:pending||!known||finished||running,reason:running?'일시정지 후 한 단계씩 진행':finished?'끝난 실행':''},
    // A run that has moved has a record to lose: starting over is asked twice.
    reset:{disabled:pending||!known,confirm:(finite(run?.sequence)??0)>0},
    realtime:run?.realtime===true,speed:finite(run?.speed),
    speeds:(Array.isArray(run?.speeds)?run.speeds:[]).filter(Number.isFinite).map(value=>({value,label:`${value}×`})),
  };
}

// ---- 실행 구성: the scenario, the constellation, the model seats and who runs what
// Orbits given one by one (a close cluster): how many, in how many planes, their height and their tilt, or the range of each.
const span=(values,unit,digits)=>{
  const known=values.filter(Number.isFinite);
  if(!known.length)return null;
  const low=Math.min(...known),high=Math.max(...known),said=value=>String(Number(value.toFixed(digits)));
  return `${low===high?said(low):`${said(low)}~${said(high)}`}${unit}`;
};
function orbitsLine(orbits){
  const planes=new Map();
  for(const orbit of orbits){const plane=orbit.plane??orbit.id;planes.set(plane,(planes.get(plane)??0)+1);}
  const sizes=[...planes.values()];
  return joined(`${orbits.length}기`,sizes.every(size=>size===sizes[0])?`${planes.size}면 × ${sizes[0]}`:`${planes.size}면`,
    span(orbits.map(orbit=>orbit.altitude_km),' km',0),span(orbits.map(orbit=>orbit.inclination_deg),'°',1));
}
export function configurationView(status){
  const run=status?.run,scenario=run?.scenario,shell=status?.constellation,satellites=status?.satellites??[];
  const story=status?.scenario_run&&typeof status.scenario_run==='object'?status.scenario_run:null;
  const orbits=shell?.layout==='orbits'&&Array.isArray(shell.orbits)?shell.orbits.filter(orbit=>orbit&&typeof orbit==='object'):null;
  const members=satellites.length||(Number.isFinite(shell?.planes)&&Number.isFinite(shell?.per_plane)?shell.planes*shell.per_plane:null);
  const by={sim:0,em:0,sw:0};let other=0;
  for(const satellite of satellites)if(satellite.source in by)by[satellite.source]++;else other++;
  const names=list=>(list??[]).map(item=>item.name??item.id).join(', ')||DASH;
  return {
    // What the run was started from: a scenario's number and name, its situation and its plan, or 자유 운용. A server
    // older than the scenarios names its configuration's own.
    scenario:{name:story?storyTitle(story)||DASH:Array.isArray(status?.scenarios)?FREE_RUN:scenario?.name??DASH,id:scenario?.id??DASH,
      detail:scenario?joined(`시작 ${utcText(scenario.epoch_utc)}`,`길이 ${clock(scenario.duration_s)}`,
        Number.isFinite(scenario.step_s)?`간격 ${scenario.step_s} s`:null,scenario.seed===undefined?null:`시드 ${scenario.seed}`):'',
      situation:story&&typeof story.situation==='string'?story.situation:'',plan:story?planRows(story):null},
    constellation:orbits?.length?orbitsLine(orbits):shell?joined(members===null?null:`${members}기`,`${count(shell.planes)}면 × ${count(shell.per_plane)}`,
      fixed(shell.altitude_km,0,'km'),Number.isFinite(shell.inclination_deg)?`${shell.inclination_deg}°`:null):DASH,
    places:status?`지상국 ${names(status.stations)}\n관측 대상 ${names(status.targets)}`:'',
    models:MODEL_SEATS.map(([seat,label])=>{
      const value=run?.models?.[seat];
      return {seat,label,standin:value==='standin',mark:value==='standin'?STAND_IN:value?String(value):DASH};
    }),
    mapping:satellites.length?joined(`${SOURCES.sim} ${by.sim}`,`${SOURCES.em} ${by.em}`,`${SOURCES.sw} ${by.sw}`,other?`기타 ${other}`:null):DASH,
  };
}

// ---- 통합 상태: one compact row a satellite
const who=source=>SOURCES[source]??(source?String(source):DASH);
const look=satellite=>satellite.alive===false?'dead':SOURCES[satellite.source]?satellite.source:'unknown';
export function satelliteRows(status){
  return (status?.satellites??[]).map(satellite=>{
    const alive=satellite.alive!==false,battery=finite(satellite.battery_pct);
    const used=finite(satellite.storage_used_mb),capacity=finite(satellite.storage_capacity_mb);
    const row={id:satellite.id,look:look(satellite),who:alive?who(satellite.source):'장애',alive,
      battery:battery===null?DASH:`${Math.round(battery)}%`,low:battery!==null&&battery<LOW_BATTERY_PCT,
      storage:used===null||capacity===null?DASH:`${Math.round(used)}/${Math.round(capacity)}`,
      computing:!alive?'정지':satellite.computing===true?'분석':satellite.computing===false?'대기':DASH,
      scenes:`${count(satellite.raw)}/${count(satellite.kept)}`};
    row.spoken=`${row.id}, ${alive?`${row.who} 실행`:`장애, ${who(satellite.source)} 실행`}, 배터리 ${row.battery}, 저장 ${row.storage} MB, 연산 ${row.computing}, `
      +`장면 대기 ${count(satellite.raw)} 선별 ${count(satellite.kept)}`;
    return row;
  });
}

// ---- 실행 대상: the line to whatever runs a satellite outside the twin
export function bindingView(binding){
  if(!binding)return null;
  const status=binding.status??{},device=[];
  if(Number.isFinite(status.cpu_load))device.push(`CPU ${(status.cpu_load*100).toFixed(0)} %`);
  if(Number.isFinite(status.memory_mb))device.push(`메모리 ${count(Math.round(status.memory_mb))} MB`);
  if(Number.isFinite(status.temperature_c))device.push(`${status.temperature_c.toFixed(1)} °C`);
  const offset=finite(binding.clock_offset_ms),state=BINDING_STATES[binding.state]?binding.state:'unknown';
  const view={id:binding.satellite_id,kind:binding.kind,kindLabel:who(binding.kind),address:`${binding.host??DASH}:${binding.port??DASH}`,
    state,stateLabel:BINDING_STATES[binding.state]??(binding.state?String(binding.state):DASH),error:binding.error?String(binding.error):'',
    name:binding.name?String(binding.name):DASH,software:binding.software?String(binding.software):''};
  view.facts=[
    ['상태',joined(view.stateLabel,state==='error'?view.error:null)],
    ['이름',joined(view.name,view.software)],
    ['주소',`${view.kindLabel} ${view.address}`],
    ['응답 지연',`최근 ${fixed(binding.latency_ms?.last,1,'ms')}, p95 ${fixed(binding.latency_ms?.p95,1,'ms')}`],
    ['시계 차',offset===null?DASH:`${offset>0?'+':''}${offset.toFixed(1)} ms`],
    ['송신 / 수신 / 누락',`${count(binding.sent)} / ${count(binding.received)} / ${count(binding.missing)}`],
    ['장비',device.length?joined(...device):DASH],
    ['장비 보고',Number.isFinite(binding.status_age_s)?`${binding.status_age_s.toFixed(1)} s 전`:DASH],
  ];
  return view;
}
export function bindingRows(status){
  return (status?.bindings??[]).map(binding=>{
    const view=bindingView(binding);
    return {id:view.id,look:SOURCES[view.kind]?view.kind:'unknown',kind:view.kindLabel,address:view.address,state:view.state,stateLabel:view.stateLabel,
      detail:joined(view.name===DASH?null:view.name,view.software,view.error),
      spoken:`${view.id}, ${view.kindLabel}, ${view.address}, ${view.stateLabel}`};
  });
}

// ---- 상태: the chosen satellite in full
function position(latitude,longitude){
  if(!Number.isFinite(latitude)||!Number.isFinite(longitude))return DASH;
  return `${Math.abs(latitude).toFixed(2)}°${latitude<0?'S':'N'} ${Math.abs(longitude).toFixed(2)}°${longitude<0?'W':'E'}`;
}
export function satelliteDetail(status,id){
  const satellite=(status?.satellites??[]).find(item=>item.id===id);
  if(!satellite)return null;
  const alive=satellite.alive!==false,stations=new Map((status.stations??[]).map(station=>[station.id,station.name??station.id]));
  const used=finite(satellite.storage_used_mb),capacity=finite(satellite.storage_capacity_mb),share=finite(satellite.compute_share);
  const links=(status.links??[]).filter(link=>link.a===id||link.b===id).map(link=>{
    const other=link.a===id?link.b:link.a,up=link.available===true;
    return {id:link.id,to:stations.get(other)??other,kind:link.kind==='ground'?'지상':link.kind==='isl'?'위성 간':String(link.kind??DASH),
      state:link.fault?'fault':up?link.active?'active':'up':'down',stateLabel:link.fault?'장애':up?link.active?'전송 중':'연결':'끊김',
      // A link that is not up carries nothing: there is no delay or loss to speak of.
      delay:up?fixed(link.delay_ms,1,'ms'):DASH,loss:up&&Number.isFinite(link.loss)?`${(link.loss*100).toFixed(1)} %`:DASH};
  });
  return {id,look:look(satellite),who:who(satellite.source),alive,
    place:joined(Number.isFinite(satellite.plane)?`궤도면 ${satellite.plane+1}`:null,Number.isFinite(satellite.slot)?`${satellite.slot+1}번`:null),
    facts:[
      ['실행 주체',who(satellite.source)],
      ['상태',alive?'정상':'장애'],
      ['위치',joined(position(satellite.latitude_deg,satellite.longitude_deg),fixed(satellite.altitude_km,0,'km'))],
      ['일조',satellite.sunlit===true?'일조':satellite.sunlit===false?'음영':DASH],
      ['배터리',fixed(satellite.battery_pct,1,'%')],
      ['발전 / 부하',`${fixed(satellite.generation_w,0,'W')} / ${fixed(satellite.load_w,0,'W')}`],
      ['저장',used===null||capacity===null?DASH:`${count(Math.round(used))} / ${count(Math.round(capacity))} MB`],
      ['연산',!alive?'정지':satellite.computing===true?joined('분석 중',share===null?null:`최근 점유 ${Math.round(share*100)} %`)
        :satellite.computing===false?joined('대기',share===null?null:`최근 점유 ${Math.round(share*100)} %`):DASH],
      ['장면',`분석 대기 ${count(satellite.raw)}, 선별 ${count(satellite.kept)}, 보유 ${count(satellite.held)}`],
    ],
    links,binding:bindingView((status.bindings??[]).find(binding=>binding.satellite_id===id))};
}

// ---- 임무: what became of the scenes, and who decided
export function missionView(status,limit=20){
  const mission=status?.mission??{};
  return {
    counts:MISSION_COUNTS.map(([key,label])=>({key,label,value:count(mission[key])})),
    functions:OPERATING_FUNCTIONS.map(([key,label])=>({key,label,value:count(mission.functions?.[key])})),
    data:(status?.data??[]).slice(0,limit).map(datum=>({id:datum.id,origin:datum.origin??DASH,state:datum.state,
      stateLabel:DATA_STATES[datum.state]??(datum.state?String(datum.state):DASH),
      holders:datum.holders?.length?datum.holders.join(', '):datum.station??'없음'})),
    transfers:(status?.transfers??[]).map(transfer=>({data:transfer.data_id,path:`${transfer.from} → ${transfer.to}`,
      kind:transfer.kind==='copy'?'복제':transfer.kind==='move'?'이동':String(transfer.kind??DASH),
      remaining:fixed(transfer.remaining_mb,1,'MB'),state:transfer.active?'전송 중':'대기'})),
  };
}

// ---- 검증: the figures, each requirement's verdict and the run's
const figureText=(value,unit)=>Number.isFinite(value)?`${value.toLocaleString('ko-KR',{maximumFractionDigits:2})}${unit?` ${unit}`:''}`:DASH;
// Only the four verdicts the server gives are verdicts; anything else is shown as it came and coloured as none.
const judged=code=>({status:JUDGEMENTS[code]?code:'UNKNOWN',label:JUDGEMENTS[code]??(code?String(code):DASH)});
export function verificationView(status){
  const verification=status?.verification,evidence=verification?.evidence;
  const models=Object.values(evidence?.models??{});
  return {
    verdict:judged(verification?.verdict),
    requirements:(verification?.requirements??[]).map(requirement=>({id:requirement.id,name:requirement.name??requirement.id,
      value:figureText(requirement.value,requirement.unit),
      threshold:`${{'>=':'≥','<=':'≤'}[requirement.compare]??requirement.compare??''} ${figureText(requirement.threshold,requirement.unit)}`.trim(),
      samples:count(requirement.samples),...judged(requirement.status)})),
    figures:(verification?.figures??[]).map(figure=>({id:figure.id,name:figure.name??figure.id,value:figureText(figure.value,figure.unit),samples:count(figure.samples)})),
    evidence:evidence?[
      ['실행 ID',evidence.run_id??DASH],
      ['모사 시각',elapsed(evidence.sim_time_s)],
      ['이벤트',Number.isFinite(evidence.events)?`${count(evidence.events)}건`:DASH],
      ['전달 기한',Number.isFinite(evidence.deadline_s)?`${Math.round(evidence.deadline_s/6)/10}분`:DASH],
      ['모델',!models.length?DASH:models.every(model=>model==='standin')?`${models.length}개 모두 ${STAND_IN}`
        :`${STAND_IN} ${models.filter(model=>model==='standin').length} / ${models.length}`],
    ]:[],
  };
}

// ---- 결과 분석: the representative missions on the close cluster, each run twice (GET /api/sdc/missions)
// A mission is 완주 only when the server says every one of its checks passed; one it did not judge is not a pass.
export const MISSION_VERDICTS=Object.freeze({PASS:'완주',FAIL:'미완주',UNKNOWN:'판정 불가'});
export const LOG_VERDICTS=Object.freeze({PASS:'일치',FAIL:'불일치',UNKNOWN:'판정 불가'});
const said=value=>value===true?'PASS':value===false?'FAIL':'UNKNOWN';
const amount=(value,unit)=>Number.isFinite(value)?`${value.toLocaleString('ko-KR',{maximumFractionDigits:1})} ${unit}`:DASH;
export function missionsView(answer){
  const missions=(Array.isArray(answer?.missions)?answer.missions:[]).filter(mission=>mission&&typeof mission==='object');
  const rows=missions.map(mission=>{
    const status=said(mission.passed);
    return {id:String(mission.id??''),no:mission.no?String(mission.no):DASH,name:mission.name?String(mission.name):String(mission.id??DASH),status,label:MISSION_VERDICTS[status],
      // How long the mission took and, after a fault, how long until it was whole again; what it stored and carried.
      figures:[['소요',amount(mission.duration_s,'s')],...(mission.kind==='abnormal'?[['복구',amount(mission.recovery_s,'s')]]:[]),
        ['저장량',amount(mission.stored_mb,'MB')],['전송량',amount(mission.sent_mb,'MB')]],
      checks:(Array.isArray(mission.checks)?mission.checks:[]).map(check=>{
        const verdict=said(check?.passed);
        return {name:check?.name?String(check.name):DASH,value:check?.value?String(check.value):DASH,status:verdict,label:verdict==='UNKNOWN'?JUDGEMENTS.INVALID:verdict};
      }),
      record:typeof mission.digest==='string'&&mission.digest?`기록 해시 ${mission.digest.slice(0,12)}`:''};
  });
  const same=missions.filter(mission=>mission.same_log===true).length;
  const log=!missions.length?'UNKNOWN':same===missions.length?'PASS':missions.some(mission=>mission.same_log===false)?'FAIL':'UNKNOWN';
  return {rows,model:typeof answer?.model==='string'?answer.model:'',
    log:{status:log,label:LOG_VERDICTS[log],count:missions.length?`${same}/${missions.length}종`:DASH,detail:'2회 실행, 이벤트 기록 해시 대조'}};
}

// ---- 시나리오: what a run is started from, and a scenario's story as the run tells it
export const FREE_RUN='자유 운용';
export const STORY_STATES=Object.freeze({ready:'시작 전',running:'진행 중',passed:'완주',failed:'미완주'});
// What a scenario's plan brings, at its time from the start.
const PLAN_KINDS={link:'링크 단절',node:'위성 장애',station:'지상국 교신 단절',restart:'재시작'};
const CHECK_STATES={pass:'PASS',fail:'FAIL',waiting:'WAIT'};
const storyTitle=story=>[story?.no,story?.name].filter(item=>typeof item==='string'&&item).join(' ');
// 자유 운용 first, then the scenarios in the server's order. A server older than them offers none.
export function scenarioChoices(status){
  if(!Array.isArray(status?.scenarios))return [];
  return [{value:'',label:FREE_RUN},...status.scenarios.filter(item=>typeof item?.id==='string'&&item.id)
    .map(item=>({value:item.id,label:storyTitle(item)||item.id}))];
}
export function planRows(story){
  return (Array.isArray(story?.plan)?story.plan:[]).filter(item=>item&&typeof item==='object').map((item,index)=>({id:String(index),
    time:elapsed(item.at_s),kind:PLAN_KINDS[item.kind]??(item.kind?String(item.kind):DASH),
    target:typeof item.target==='string'?item.target.split('|').join(' ↔ '):'',
    detail:item.kind==='restart'?(item.recovered===true?'복구':'복구 안 됨'):Number.isFinite(item.duration_s)?`${count(item.duration_s)} s`:'',
    done:item.done===true,state:item.done===true?'완료':'예정'}));
}
// A scenario's story, in the row a representative mission has, as the run tells it: a check that has not come true
// waits while the story goes on, and has failed once it is over.
export function storyView(status){
  const story=status?.scenario_run;
  if(!story||typeof story!=='object')return null;
  const state=['passed','failed'].includes(story.state)?story.state:'running';
  const shown=state==='running'&&status?.run?.state==='ready'?'ready':state;
  return {id:String(story.id??''),no:story.no?String(story.no):DASH,name:story.name?String(story.name):String(story.id??DASH),
    status:state==='passed'?'PASS':state==='failed'?'FAIL':'WAIT',label:STORY_STATES[shown],
    situation:typeof story.situation==='string'&&story.situation?story.situation:DASH,
    figures:[['소요',amount(story.duration_s,'s')],...(story.kind==='abnormal'?[['복구',amount(story.recovery_s,'s')]]:[]),
      ['저장량',amount(story.stored_mb,'MB')],['전송량',amount(story.sent_mb,'MB')]],
    checks:(Array.isArray(story.checks)?story.checks:[]).map(check=>{
      const verdict=CHECK_STATES[check?.status]??'WAIT';
      return {name:check?.name?String(check.name):DASH,value:check?.value?String(check.value):DASH,status:verdict,label:verdict==='WAIT'?'대기':verdict};
    }),
    plan:planRows(story)};
}

// ---- 장애 주입
export function faultTargets(status,kind){
  const stations=new Map((status?.stations??[]).map(station=>[station.id,station.name??station.id]));
  if(kind==='node')return (status?.satellites??[]).map(satellite=>({value:satellite.id,label:satellite.id}));
  if(kind==='station')return (status?.stations??[]).map(station=>({value:station.id,label:station.name?`${station.name} (${station.id})`:station.id}));
  if(kind==='link')return (status?.links??[]).map(link=>({value:link.id,label:`${link.a} ↔ ${stations.get(link.b)??link.b}`}));
  return [];
}
export function faultRequest(kind,target,duration){
  if(!FAULT_KIND_NAMES[kind]||!target)return {error:'장애 대상 선택 필요'};
  const text=String(duration??'').trim(),seconds=Number(text);
  if(!text||!Number.isFinite(seconds)||seconds<1||seconds>86400)return {error:'장애 지속 시간: 1~86400초'};
  return {body:{kind,target,duration_s:seconds}};
}
export function faultRows(status){
  const now=finite(status?.run?.sim_time_s);
  return (status?.faults??[]).map(fault=>({id:fault.id,kind:FAULT_KIND_NAMES[fault.kind]??String(fault.kind??DASH),target:fault.target,
    remaining:now===null||!Number.isFinite(fault.until_s)?DASH:clock(Math.max(0,fault.until_s-now))}));
}

// ---- 이벤트 기록: newest first, each with the one line that says what happened
const EVENT_TYPES={'data.captured':'촬영','data.analysed':'분석','data.delivered':'지상 전달','data.duplicate':'중복 전달','data.replicated':'복제',
  'data.forwarded':'이관','data.lost':'유실','storage.overflow':'저장 초과','transfer.aborted':'전송 중단','command.rejected':'명령 거절',
  'power.low':'배터리 부족','fault.injected':'장애 주입','fault.cleared':'장애 해제'};
const way=(from,to)=>from&&to?`${from} → ${to}`:from??to;
function eventDetail(event){
  switch(event.type){
    case 'data.captured':return joined(event.satellite,event.data,event.target);
    case 'data.analysed':return joined(event.satellite,event.data,event.keep===true?'선별':event.keep===false?'제외':null,event.source?who(event.source):null);
    case 'data.delivered':return joined(event.data,way(event.satellite,event.station),Number.isFinite(event.latency_s)?`${(event.latency_s/60).toFixed(1)} min`:null);
    case 'data.duplicate':return joined(event.data,way(event.satellite,event.station));
    case 'data.replicated':case 'data.forwarded':return joined(event.data,way(event.source,event.target));
    case 'data.lost':return joined(event.satellite,event.data);
    case 'storage.overflow':return joined(event.satellite,event.data,{capture:'촬영 시',transfer:'수신 시'}[event.reason]??event.reason);
    case 'transfer.aborted':return joined(event.data,way(event.source,event.target),event.reason==='link'?'링크 끊김':event.reason);
    case 'command.rejected':return joined(event.satellite,event.command,event.reason,event.source?who(event.source):null);
    case 'power.low':return joined(event.satellite,Number.isFinite(event.battery_pct)?`배터리 ${event.battery_pct.toFixed(1)} %`:null);
    case 'fault.injected':return joined(event.fault,`${FAULT_KIND_NAMES[event.kind]??event.kind} ${event.target}`,Number.isFinite(event.duration_s)?`${event.duration_s} s`:null);
    case 'fault.cleared':return joined(event.fault,`${FAULT_KIND_NAMES[event.kind]??event.kind} ${event.target}`);
    default:return joined(...Object.entries(event).filter(([key,value])=>!['seq','time_s','type'].includes(key)&&(typeof value!=='object'||value===null))
      .map(([key,value])=>`${key} ${value}`));
  }
}
export function eventRows(status,limit=60){
  return (status?.events??[]).slice(0,limit).map(event=>({seq:event.seq,time:elapsed(event.time_s),type:event.type,
    label:EVENT_TYPES[event.type]??(event.type?String(event.type):DASH),detail:eventDetail(event)}));
}

// ---- 실행 대상 연결: an address the server will take, in the server's own words when it will not
export function targetRequest(kind,host,port){
  if(kind!=='em'&&kind!=='sw')return {error:'실행 대상 종류: EM 또는 SW'};
  const text=String(host??'').trim(),parts=text.split('.');
  if(parts.length!==4||!parts.every(part=>/^(0|[1-9]\d{0,2})$/.test(part)&&Number(part)<=255))return {error:'실행 대상 주소: IPv4 주소'};
  const [a,b]=parts.map(Number);
  if(!(a===127||a===10||(a===192&&b===168)||(a===172&&b>=16&&b<=31)||(a===100&&b>=64&&b<=127)))
    return {error:'실행 대상 주소: 이 PC, 내부망 또는 VPN 주소'};
  const wanted=String(port??'').trim(),number=Number(wanted);
  if(!/^\d+$/.test(wanted)||number<1024||number>65535)return {error:'실행 대상 포트: 1024~65535'};
  return {body:{kind,host:text,port:number}};
}

// ---- 운용 시각화와 출처 구분
// The frame the scene is handed: the server's own values, not copied and not changed.
export function sceneFrame(status){
  return {utc:status?.run?.utc,satellites:status?.satellites??[],links:status?.links??[],stations:status?.stations??[],
    targets:status?.targets??[],rings:status?.rings??[]};
}
export function legend(colours){
  return [['sim',SOURCES.sim],['em',SOURCES.em],['sw',SOURCES.sw],['dead','장애']].map(([id,label])=>({id,label,colour:colours?.[id]??null}));
}
