// What the OperationalTwin page shows, worked out from what the Twin reports about its
// operations source (GET /api/live/uam). Nothing here asks for or changes anything.

export const DEFAULT_PORT=8770;
// This PC, a private network, or a VPN: the same rule the server keeps (physical_uam_routes.py).
const NETWORKS=[[[127,0,0,0],8],[[10,0,0,0],8],[[172,16,0,0],12],[[192,168,0,0],16],[[100,64,0,0],10]];
const asNumber=octets=>octets.reduce((sum,octet)=>sum*256+octet,0);

// The address the operator typed, as the one spelling the server accepts; or why it cannot be used.
export function sourceUrl(host,port){
  const match=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host??'').trim());
  const octets=match?match.slice(1).map(Number):null;
  if(!octets||octets.some(octet=>octet>255))return {error:'IPv4 주소 필요'};
  const wanted=Number(port);
  if(!Number.isInteger(wanted)||wanted<1024||wanted>65535)return {error:'포트 범위 1024~65535'};
  const value=asNumber(octets);
  if(!NETWORKS.some(([base,bits])=>Math.floor(value/2**(32-bits))===Math.floor(asNumber(base)/2**(32-bits))))
    return {error:'이 PC, 내부망, VPN 주소만 가능'};
  return {url:`http://${octets.join('.')}:${wanted}`};
}
export function sourceParts(url){
  const match=/^http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(url??'');
  return match?{host:match[1],port:Number(match[2])}:null;
}

// One word for where the link stands, and how it should be coloured. A word that leaves out why says it as `detail`.
export function linkState(report){
  if(!report)return {level:'unknown',label:'확인 중'};
  if(!report.source_url)return {level:'off',label:'연결 필요'};
  if(!report.enabled)return {level:'paused',label:'수신 꺼짐'};
  if(report.simulation_suspended)return {level:'paused',label:'수신 일시정지',detail:'시뮬레이션 실행 중'};
  if(report.status==='ready')return {level:'receiving',label:'수신 중'};
  if(report.status==='stale')return {level:'stale',label:'관측 지연'};
  if(report.status==='error')return {level:'error',label:'연결 실패'};
  return {level:'connecting',label:'연결 중'};
}
// The tone of the chip that says it: the word says it, the dot repeats it. Amber is kept for caution.
export const LINK_TONES=Object.freeze({receiving:'ok',stale:'caution',paused:'caution',connecting:'info',error:'danger',off:'idle',unknown:'idle'});
// The source's one status line: where the link stands, and that it is being tried again when it is. The server's
// own words (an exception's name among them) are the line's detail, for its tooltip, never the line itself.
export function linkLine(report,state=linkState(report)){
  const message=String(report?.message??'');
  const retrying=state.level==='error'&&/재연결/.test(message);
  return {text:retrying?`${state.label}, 재연결 중`:state.label,detail:state.detail??message};
}

// Reports and plans count as arriving only once the source has actually sent some:
// a source that says it has none is linked all the same.
export function operationsReported(report){
  const operations=report?.operations;
  return operations?.source==='physical'&&(operations.event_count>0||operations.history_complete===true);
}

const count=value=>Number.isFinite(value)?value.toLocaleString('ko-KR'):'—';
// A clock difference in whole milliseconds, signed, and never "-0".
const milliseconds=value=>{const whole=Math.round(value*1000);return `${whole>0?'+':''}${whole} ms`;};
const fixed=(value,digits=1)=>Number.isFinite(value)?value.toFixed(digits):'—';
const FRESH_SECONDS=2;
// The estimator's own names for how a state was arrived at (uam_alignment_panel.js uses the same words).
export const ESTIMATION_MODES={filtered:'보정 중',aligned:'정렬 적용',coasting:'관측 사이 예측',outlier_rejected:'이상치 제외',reacquired:'관측 재확보',frozen:'추정 한도'};

// The Twinning Module's steps, in the order an observation passes through them, each with
// the one figure that says how it is doing. `rate` is accepted packets per second.
export function twinningStages(report,rate=null){
  const live=linkState(report).level,flowing=live==='receiving'||live==='stale';
  const counters=report?.counters??{},alignment=report?.alignment??{},clock=report?.clock??{},aircraft=report?.aircraft??[];
  const sources=new Set(aircraft.map(item=>item.process_id).filter(Boolean)).size;
  const fresh=aircraft.filter(item=>item.measurement_age_s<=FRESH_SECONDS).length;
  const outliers=(alignment.gnss_outliers??0)+(alignment.attitude_outliers??0);
  const modes=Object.entries(alignment.modes??{}).map(([mode,number])=>`${ESTIMATION_MODES[mode]??mode} ${number}`).join(', ');
  const stage=(id,title,value,note,level)=>({id,title,value,note,level:flowing?level:'idle'});
  return [
    stage('p2d','P2D 인터페이스',!flowing?'대기':rate===null?`수락 ${count(counters.accepted)}`:`${fixed(rate,1)} 패킷/초`,
      `수락 ${count(counters.accepted)}, 누락 ${count(counters.missing_packets)}`,live==='receiving'?'ok':'caution'),
    stage('identity','식별 확인',`거부 ${count(counters.rejected)}, 중복 ${count(counters.duplicates)}`,
      sources?`출처 ${sources}곳`:'출처 확인 중',counters.rejected?'caution':'ok'),
    stage('spatial','공간 정렬',`이상치 ${count(outliers)}`,
      `GNSS ${count(alignment.gnss_outliers)}, 자세 ${count(alignment.attitude_outliers)}, 늦은 센서 ${count(counters.late_sensors)}`,outliers?'caution':'ok'),
    stage('time','시간 정렬',Number.isFinite(clock.sampled_at)?milliseconds(clock.offset_s):'측정 전',
      Number.isFinite(clock.sampled_at)?`± ${Math.round(clock.uncertainty_s*1000)} ms, 보정 ${count(clock.corrections)}회`:'시계 차 측정 전',
      Number.isFinite(clock.sampled_at)?'ok':'caution'),
    stage('estimation','상태 추정',`${count(alignment.aircraft)}대`,
      modes||'추정 대기',alignment.aircraft?'ok':'caution'),
    stage('validity','유효성 갱신',`유효 ${count(fresh)}, 지연 ${count(aircraft.length-fresh)}`,
      Number.isFinite(alignment.max_horizontal_sigma_m)&&alignment.aircraft?`최대 수평 σ ${fixed(alignment.max_horizontal_sigma_m)} m`:'관측 대기',
      aircraft.length&&fresh===aircraft.length?'ok':'caution'),
  ];
}

// What the Twin now holds. Only what is actually received is listed.
export function currentState(report){
  const aircraft=report?.aircraft??[],operations=report?.operations;
  const tiles=[
    {id:'aircraft',title:'기체 상태',value:count(aircraft.length),unit:'대'},
    {id:'plans',title:'비행 계획',value:count(aircraft.filter(item=>item.route?.origin&&item.route?.destination).length),unit:'건'},
  ];
  if(operationsReported(report))tiles.push({id:'reports',title:'보고 기록',value:count(operations.event_count??0),unit:'건'});
  return tiles;
}

export function aircraftRows(report){
  return [...(report?.aircraft??[])].sort((a,b)=>String(a.name).localeCompare(String(b.name))).map(item=>({
    id:item.entity_id,name:item.name,
    route:item.route?.origin&&item.route?.destination?`${item.route.origin} → ${item.route.destination}`:'—',
    phase:item.phase??'—',age:`${fixed(item.measurement_age_s)} s`,fresh:item.measurement_age_s<=FRESH_SECONDS,
    mode:item.estimation?ESTIMATION_MODES[item.estimation.mode]??item.estimation.mode:'—',
    sigma:item.estimation?`${fixed(item.estimation.horizontal_sigma_m)} m`:'—',
  }));
}

// Accepted packets per second between two reports, or null when it cannot be said.
export function packetRate(previous,report,seconds){
  const before=previous?.counters?.accepted,now=report?.counters?.accepted;
  if(!Number.isFinite(before)||!Number.isFinite(now)||!(seconds>0)||now<before)return null;
  return (now-before)/seconds;
}

// The architecture's two sides and its blocks, by the names the picture and its detail panel use.
export const DOMAINS=Object.freeze({physical:'운용 현장',twin:'디지털 트윈'});
export const BLOCKS=Object.freeze({source:'운용 감시 서버',p2d:'P2D 인터페이스',twinning:'트위닝 모듈',state:'현재 상태'});
// What each arrow of the architecture carries, and where the sender finds its rules.
export const FLOWS=Object.freeze([
  {id:'sensor',title:'센서 자료',request:'GET /api/v1/telemetry',required:true,every:'약 0.1초마다',
    carries:['GNSS 위치와 속도','AHRS 자세','기압 고도','기체 보고']},
  {id:'reports',title:'보고',request:'GET /api/v1/operations',required:false,every:'변화가 있을 때',
    carries:['운항 사건 기록','버티포트 점유']},
  {id:'plans',title:'계획',request:'GET /api/v1/operations',required:false,every:'변화가 있을 때',
    carries:['운항 계획','항로와 시설 구성']},
]);
// A block's name, whether it is one of the picture's blocks or one of its arrows.
export const blockTitle=id=>BLOCKS[id]??FLOWS.find(flow=>flow.id===id)?.title??'';
// A sensor of the packet by the name the arrow's list gives it (GNSS, AHRS are acronyms; the rest are said in Korean).
export const SENSOR_NAMES=Object.freeze({gnss:'GNSS',ahrs:'AHRS',barometer:'기압',baro:'기압',vehicle:'기체 보고'});
export const sensorName=id=>SENSOR_NAMES[id]??String(id??'').toUpperCase();
export const SENDER_KIT=Object.freeze([
  {id:'spec',label:'송신 규격',file:'p2d_sender_api_v1.md'},
  {id:'example',label:'예시 패킷',file:'sensor_packet_example_v1.json'},
  {id:'sender',label:'참조 송신기',file:'reference_sender.py'},
]);
