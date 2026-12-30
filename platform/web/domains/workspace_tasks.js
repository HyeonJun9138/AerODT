// A presentation of the server catalogue. An entry here can name a screen, never
// install it, unlock it, or register a second route. No domain is started by browsing.
import {partOf} from '../shell/home_domain.js';
import {homeCardText,shellWords} from '../shell/home_language.js';

const groups = {
  step: ['설계 단계','Design steps','plane'],
  flight: ['비행','Flight','plane'],
  design: ['버티포트와 항로 설계','Vertiport and route design','vertiport'],
  network: ['통신과 관제 분석','Radio and traffic rule analysis','antenna'],
  operations: ['운항','Flight operations','plane'],
  // Satellites are operated (운용), not flown on a route (운항).
  space_design: ['운용 설계','Operations design','layers'],
  results: ['시험 및 분석','Testing & analysis','chart'],
  link: ['실시간 연결','Live connections','link'],
  research: ['연구실','Research Lab','lab'],
  library: ['3D 모델','3D models','cube'],
  other: ['기타 도구','Other tools','list'],
};

// Columns are group, Korean and English titles, descriptions, and search-only
// aliases. Earlier task names should still find the same catalogue entry.
const free=['featured','자유 비행','Free flight','기체와 장소를 골라 직접 조종','Pick an aircraft and a place, then fly by hand',
  '조종 연습 Pilot Training DroneSim 단일 비행 기체 한 대 single flight 수직 이착륙 수직 이륙하기 Take off vertically 활주 이륙 활주로에서 이륙하기 Use a runway 에어택시 AAM KP2 Joby AMVLab'];
// The four parts of a table are the parts of the program (shell/home_domain.js partOf). A row is found by
// `solution/item` first, then by the screen the item opens.
const pages = {
  flight_design: {
    'flight_design/shape':['step','형상','Airframe','기체 형상과 부품 배치','Airframe shape and parts',
      '비행체 설계 Aircraft Design 기체 설계 설계 도면 최적화 내 설계 새 설계 my designs'],
    'flight_design/model':['step','비행 모델','Flight model','공력 계수와 6자유도 비행 모델','Aerodynamic coefficients and the flight model',
      '비행체 설계 Aircraft Design 비행 모델 공력 AVL 6DOF 모델 구성 기체 설정 VDT'],
    'flight_design/control':['step','제어기','Controller','제어기 게인 튜닝과 비교','Tune the controller gains and compare',
      '비행체 설계 Aircraft Design 비행체 분석 Aircraft Analysis 정밀 튜닝 자동 튜닝 게인 사용 제어기 PID VDT'],
    'flight_design/check':['step','검증 비행','Verification flight','조건별 시험 비행과 통과 여부','Test flights by condition and their results',
      '비행체 설계 Aircraft Design 비행체 분석 Aircraft Analysis 비행체 성능 시험 비행체 성능 시험 결과 Aircraft performance test 조건별 시험 기체 시험 결과 보기 최근 시험 시험 기록 test results 기체 성능 시험하기 고정밀 비행 시뮬레이션 VDT'],
  },
  drone: {
    vehicle_vdt:[...free.slice(0,5),free[5]+' KP-2A KP2A KP2A-SKID KP-2C 기체 시험 제어기 고정밀 비행하기 고정밀 비행 시뮬레이션 High-fidelity flight VDT VehicleTwin'],
    drone_flight:free,
    drone_conventional:free,
    flight_plan:['way','임무 생성','New flight','출발지와 도착지 사이 자동 비행, 수동 비행','Automatic or manual flight between two vertiports',
      '단일 비행 비행 계획 기체 비행 한 편 한 편 비행하기 기체 한 대 single flight flight plan fly one route 시뮬레이션 시작 Start simulation'],
    flight_records:['way','비행 기록','Flight records','비행 재생 및 기록 간 비교','Flight replay and record comparison',
      '비행 기록 조회 비행 기록 보기 Review flights 비행 기록 비교와 재생 replay'],
    drone_reality_view:['research','드론 리얼리티 뷰','Drone reality view','광각 영상과 3D 도심 재구성 결과 비교','Wide-angle footage and 3D city reconstruction','드론 영상 실사화하기 Reconstruct a drone view'],
  },
  uam: {
    operations_watch:['featured','실시간 모니터링','Live monitoring','현재 시각에 맞춘 수도권 대표 계획의 운항 현황과 분석','A representative day of Seoul flights in step with the current time',
      '실시간 모니터링 현황 실시간 운항 모니터링 Live flight monitor Live operations status'],
    vertiport:['design','버티포트','Vertiports','배치별 이착륙 처리량 비교','Throughput by layout','버티포트 설계하기 Design a vertiport 이착륙장 주기장 pads gates'],
    routes:['design','항로','Routes','경유지 연결 및 노선별 교통량 분석','Waypoint connections and route traffic','항로 설계하기 Design routes'],
    infrastructure:['network','통신 범위','Radio coverage','비행 고도별 통신 가능 구역','Radio coverage by flight altitude','통신 범위 확인하기 Check radio coverage'],
    psu:['network','관제 규칙','Traffic rules','관제 규칙별 운항 영향 분석','Operational impact of traffic rules','관제 규칙 비교하기 Compare traffic rules'],
    landing_assist:['research','착륙 보조','Landing assist','조종석 시야 및 사각지대 확인','Cockpit visibility and blind spots','착륙 영상 분석하기 Analyze landing footage'],
    link_test:['link','실측 연결','Aircraft link','실기체 데이터 수신 확인','Aircraft data reception checks','기체 연결 확인하기 Test a connection'],
    vehicle_monitor:['link','기체 감시','Aircraft monitor','실기체 위치 및 계기 정보','Live aircraft position and instruments','기체 상태 보기 Monitor an aircraft'],
    operational_twin:['link','디지털 트윈','Digital twin','기체별 실시간 위치 및 상태 비교','Live position and status across the fleet','운항 서버 연결하기 Connect a fleet feed'],
    live_sources:['link','수신 자료','Received data','수신 상태, 추정 모델, 센서 보정, 라이브러리','Reception, estimation models, sensor calibration, library','실시간 트윈 센서 보정 실제 기체 라이브러리 Live Twinning Library sensor calibration'],
  },
  // 연구실 opens with its two rows of the wind tunnel; the rows of the other parts marked research follow them.
  flight_lab: {
    'flight_lab/tunnel':['research','가상 풍동','Wind tunnel','공력 시험, 송풍과 추력, 비행과 바람','Aerodynamic tests, fan and thrust, flight and wind',
      '비행체 분석 Aircraft Analysis 풍동 wind tunnel 공력 와류 압력 바람'],
    'flight_lab/thrust':['research','추력 시험','Thrust test','로터와 모터의 추력, 토크, 소비 전력','Thrust, torque and power of a rotor and its motor',
      '비행체 분석 Aircraft Analysis 풍동 wind tunnel 로터 프로펠러 모터 배터리 추력대'],
  },
  satellite: {
    satellite_observation:['featured','위성 모니터링','Satellite monitoring','위성의 현재 위치 및 궤도 확인','Current satellite positions and orbits','위성 추적 위성 추적하기 Satellite tracking Track satellites'],
    orbit_design:['space_design','궤도 설계','Orbit design','접속 시간 및 재방문 주기 분석','Contact and revisit times','궤도 설계하기 Design orbits'],
    odt_scenario:['space_design','운용 시나리오','Operating scenarios','정상 3종, 비정상 8종 단계별 재생','3 nominal and 8 off-nominal cases, step by step','운용 시나리오 정상 비정상 장애 대응 단계 재생 지구 ODT Operating scenarios'],
    sdc_operations:['featured','위성군 모의 운용','Constellation simulation','모의 운용 결과와 요구사항 비교','Simulation results against requirements','위성군 운용하기 Simulate a constellation'],
    sdc_sync:['link','시험 장비 연결','Test equipment connection','실물 장비 상태 및 응답 확인','Hardware status and response checks','시험 장비 연결하기 Connect a test unit'],
    sdc_hybrid:['link','장비 연동 운용','Hardware integration','시험 장비와 가상 위성의 통합 운용','Combined operations with test hardware and simulated satellites','장비와 함께 운용하기 Simulate with hardware'],
    isdc_concept:['research','ISDC 위성 노드','ISDC satellite node','구조, DT, 운용 시나리오','Structure, DT and operating scenarios','ISDC 위성 노드 구조 DT 운용 시나리오 SW 동작 SW 시퀀스 DT 단계 시퀀스 개념 자료 ODT concept'],
  },
};
// Use the same action symbol in the directory, search results and sidebar.
const actionIcons=new Map([
  ['vehicle_vdt','yoke'],['drone_flight','yoke'],['drone_conventional','yoke'],['flight_plan','route'],['flight_records','history'],
  ['routes','route'],['infrastructure','antenna'],['psu','split'],
  ['vehicle_monitor','monitor'],['landing_assist','focus'],['drone_reality_view','image'],
  ['orbit_design','orbit'],['odt_scenario','timeline'],
]);

export function workspaceIcon(solution,item){
  return actionIcons.get(item?.opens??solution?.id)??item?.icon??solution?.icon??'layers';
}

// The constellation run is the satellite simulation at home; the studio keeps its own name in the sidebar.
const simulationLabels=['위성 시뮬레이션','Satellite simulation'];
// One screen can be the way to several tasks: each is a row of its own, named by what the row adds to the address
// or asks the screen to open with (`panel`). A null panel is the screen's own row.
const views = {
  operations:[
    ['multi','featured','다중 운용','Fleet operations','버티포트 선택부터 하루 운항 시뮬레이션까지','From the vertiports to a simulated day of flights','start',
      '통합 운항 AAM 통합 시뮬레이션 AAM simulator Integrated Operations OpsSim 시뮬레이션 시작 시뮬레이션 시작하기 Start simulation 운항 일정 하루 운항 하루 운항 짜기 시간표 스케줄링 여러 기체 다중 비행 plan a day schedule fleet'],
    ['analysis','operations','운항 결과','Operations results','운항 편수 및 지연 원인 분석','Flight totals and causes of delays','chart',
      '운항 결과 보기 Review operations 운항 분석 operations analysis'],
  ],
  vehicle_vdt:[
    [null],
    ['together','way','동시 접속 비행','Shared flight','같은 버티포트에서 여러 사람이 함께 비행','Several people flying from the same vertiport','people',
      '닉네임 여러 사람 멀티 multiplayer nickname KP2A KP2A-SKID'],
  ],
  // The constellation run's 결과 분석 tab, a row of its own under 시험 및 분석: the representative missions.
  sdc_operations:[
    ['verification','results','결과 분석','Results analysis','임무 완주 여부, 소요시간, 복구 시간','Mission completion, duration and recovery time','chart',
      '결과 분석 보기 Review results 대표 임무 완주 복구 검증 시험 결과 verification'],
    [null],
  ],
  // The flight itself has no row: it is reached by starting a planned one, or by a record's 다시 보기.
  operations_flight:[],
};
const gallery=['library','3D 모델','3D models','모델 형상 확인 및 이미지 저장','Model inspection and image export','3D 모델 보기 View 3D models'];
// The fields of home with a list of tasks. 설계 is a page of its own and is opened by its card.
export const taskDomains=Object.freeze(['uam','drone','satellite']);

function pageCopy(solution,item){
  if(solution.domain==='library'&&solution.entry==='studio'&&solution.id!=='cinema')return gallery;
  const table=pages[partOf(solution,item)];
  const copy=table?.[solution.id+'/'+item?.id]??table?.[item?.opens??solution.id];
  return copy?.[0]==='link'?['research',...copy.slice(1),'실시간 연결 Live connections']:copy;
}
const viewCopy=(item,panel)=>{
  const view=panel&&(views[item?.opens]??[]).find(([id])=>id===panel);
  if(!view)return null;
  const [,group,ko,en,hint,detail,icon,alias]=view;
  return {copy:[group,ko,en,hint,detail,alias],icon};
};
// The map opens with the setup for many aircraft; its other face is the day's results.
const ownPanel=item=>item?.opens==='operations'?'multi':null;

// 연구실 itself: the page that lists its rooms, at the address of the solution alone.
export const LAB_LIST=Object.freeze({id:undefined,opens:'research_list',label:'연구실',state:'ready'});
export const researchTask=(solution,item)=>item?.opens==='research_list'||pageCopy(solution,item)?.[0]==='research';

export function workspaceLabel(language,solution,item=null,panel=null){
  if(item?.opens==='operations_flight')return language==='en'?'Planned flight':'계획 비행';
  if(item?.opens==='research_list')return language==='en'?'Test pages':'시험 화면';
  const copy=viewCopy(item,panel??ownPanel(item))?.copy??pageCopy(solution,item);
  return copy?.[language==='en'?2:1]??homeCardText(language,solution,item)[0];
}

// What stands in the bar of a page: its own name, 기체 for the page whose steps stand beside it in the bar, and for the
// KP-2 desk the way it was opened in (`panel`).
export const pageTitle=(language,solution,item,panel=null)=>
  item?.opens==='flight_design'?(language==='en'?'Aircraft':'기체'):
  item?.opens==='research_list'?shellWords[language==='en'?'en':'ko'].domains.flight_lab:
  workspaceLabel(language,solution,item,item?.opens==='vehicle_vdt'?panel:null);

// The way back of an inner page: a flight goes to 임무 생성, a page of 연구실 to its list. Every other page has none, the
// sidebar is the way. A replay says its own (비행 기록), as the page it was opened from is known only to it.
const FLIGHTS=new Set(['drone_flight','drone_conventional','vehicle_vdt','operations_flight']);
export const MISSION='#/uam/flight_map/plan',RESEARCH='#/uam/flight_lab';
export function pageBack(language,solution,item=null){
  const en=language==='en',to=(label,address)=>({label,title:en?'Back to '+label:toward(label)+' 돌아가기',address});
  if(FLIGHTS.has(item?.opens))return to(en?'New flight':'임무 생성',MISSION);
  if(solution&&item&&item.opens!=='research_list'&&researchTask(solution,item))return to(shellWords[en?'en':'ko'].domains.flight_lab,RESEARCH);
  return null;
}

// The rows of the side bar, each an address. A row stands only for what this installation has. `live`: the day that runs
// by the clock carries a green dot.
const aamRows=[
  ['simulation','비행 시뮬레이션','Flight simulation',[
    ['uam/flight_map/plan','임무 생성','New flight','plus','new'],
    ['uam/flight_map/records','비행 기록','Flight records','history']]],
  ['operations','운용','Operations',[
    ['uam/design_analysis/operations_watch','실시간 모니터링','Live monitoring','radar','live'],
    ['uam/design_analysis/operations/multi','다중 운용','Fleet operations','network'],
    ['uam/design_analysis/operations/analysis','운항 결과','Operations results','chart']]],
  ['design','설계','Design',[
    ['uam/flight_design/shape','기체','Aircraft','plane'],
    ['uam/design_analysis/vertiport','버티포트','Vertiports','vertiport'],
    ['uam/design_analysis/routes','항로','Routes','route'],
    ['uam/design_analysis/infrastructure','통신 범위','Radio coverage','antenna'],
    ['uam/design_analysis/psu','관제 규칙','Traffic rules','split']]],
];
const opened=(catalog,[domain,id,itemId])=>{
  const solution=(catalog?.solutions??[]).find(entry=>entry.domain===domain&&entry.id===id&&['ready','needs_link'].includes(entry.state));
  return (solution?.stages??[]).flatMap(stage=>stage.items??[]).some(item=>item.id===itemId&&item.state==='ready');
};
export function sidebarSections(catalog,place,language='ko',{solution=null,item=null,lab=true}={}){
  const en=language==='en';
  // One row for all of 연구실: it leads to the list, and carries the name of the page that is open.
  const inside=solution&&item&&item.opens!=='research_list'&&researchTask(solution,item);
  const room={id:'lab',title:shellWords[en?'en':'ko'].domains.flight_lab,rows:[{key:'lab',icon:'lab',address:RESEARCH,
    label:inside?workspaceLabel(language,solution,item):en?'Test pages':'시험 화면'}]};
  if(place==='aam'){
    const sections=aamRows.map(([id,ko,name,rows])=>({id,title:en?name:ko,rows:rows.filter(([key])=>opened(catalog,key.split('/')))
      .map(([key,label,english,icon,kind])=>({key,label:en?english:label,icon,kind,address:key.endsWith('/shape')?'#/'+key.slice(0,-6):'#/'+key}))}));
    if((lab||inside||item?.opens==='research_list')&&researchTasks(catalog,language).length)sections.push(room);
    return sections.filter(section=>section.rows.length);
  }
  if(place==='satellite')return [...workspaceSections(catalog,place,language).map(({id,title,rows})=>({id,title,rows:rows.map(task=>({key:task.key,label:task.label,icon:task.icon,
    address:'#/'+[task.solution.domain,task.solution.id,task.item?.id].filter(Boolean).join('/')}))})),...(inside?[room]:[])];
  return [];
}
// The row of the page in sight. `as`: the item whose row stands for a page that has none of its own.
export function sidebarPlace(rows,{solution=null,item=null,panel=null,as=null}={}){
  if(!solution)return null;
  const one=as??item,has=key=>rows.some(row=>row.key===key)?key:null;
  if(FLIGHTS.has(one?.opens))return has(MISSION.slice(2));
  if(solution.id==='flight_design')return has('uam/flight_design/shape');
  if(one?.opens==='research_list'||one&&researchTask(solution,one))return has('lab');
  const key=[solution.domain,solution.id,one?.id].filter(Boolean).join('/');
  return has(key+'/'+(panel??ownPanel(one)))??has(key);
}

// 임무 생성으로, 연구실로.
const toward=name=>{
  const last=name.charCodeAt(name.length-1)-0xac00,end=last>=0&&last<11172?last%28:1;
  return name+(end===0||end===8?'로':'으로');
};
export const searchable=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s_\-‑–]/gu,'');
export function matchTask(task,query){
  return String(query??'').trim().split(/\s+/u).every(word=>task.search.includes(searchable(word)));
}

const partFields=Object.freeze([...taskDomains,'flight_design','flight_lab']);
// Every task of one part, in the order of its solutions: what is installed and can be opened, nothing else.
export function workspaceTasks(catalog,part,language='ko'){
  if(!partFields.includes(part))return [];
  const en=language==='en',rows=[];
  const solutions=(catalog?.solutions??[]).map((solution,index)=>({solution,index}))
    .sort((a,b)=>(a.solution.order??99)-(b.solution.order??99)||a.index-b.index).map(entry=>entry.solution);
  for(const solution of solutions){
    const items=(solution.stages??[]).flatMap(stage=>stage.items??[]);
    const available=solution.entry!=='planned'&&['ready','needs_link'].includes(solution.state);
    const modes=solution.entry==='modes';
    const [product]=homeCardText(language,solution);
    for(const item of modes&&items.length?items:[null]){
      if(partOf(solution,item)!==part)continue;
      const open=available&&(modes?item?.state==='ready'&&Boolean(item.opens):
        solution.entry!=='studio'||items.some(entry=>entry.state==='ready'&&entry.opens));
      if(!open)continue;
      const [name,line]=homeCardText(language,solution,item);
      for(const [panel] of views[item?.opens]??[[null]]){
        const {copy=pageCopy(solution,item),icon=null}=viewCopy(item,panel)??{};
        const group=copy?.[0]??'other';
        const label=copy?.[en?2:1]??name,hint=copy?.[en?4:3]??line;
        const key=[solution.domain,solution.id,item?.id,panel].filter(Boolean).join('/');
        const search=searchable([label,hint,product,name,line,solution.label,solution.id,item?.label,
          ...(copy??[]),...homeCardText('en',solution,item)].join(' '));
        rows.push({key,part:group==='research'?'flight_lab':part,solution,item,panel,group,product,label,hint,search,open,
          icon:icon??workspaceIcon(solution,item),state:'ready'});
      }
    }
  }
  return rows;
}

// 연구실: one list behind one number, reached from every field.
export function researchTasks(catalog,language='ko'){
  return ['flight_lab',...taskDomains].flatMap(part=>workspaceTasks(catalog,part,language)).filter(task=>task.group==='research');
}

// The list of a field and, behind the number, 연구실. The field's first action comes first. `flight_lab` is the
// list of 연구실 by itself, as the three cards of AAM open it.
export function directoryTasks(catalog,domain,language='ko'){
  if(domain==='flight_lab')return researchTasks(catalog,language);
  if(!taskDomains.includes(domain))return [];
  const tasks=workspaceTasks(catalog,domain,language).filter(task=>task.group!=='research').map(task=>
    task.item?.opens==='sdc_operations'&&!task.panel?{...task,label:simulationLabels[language==='en'?1:0],lead:true,icon:'start',
      search:task.search+searchable(simulationLabels.join(' '))}:task.panel==='multi'?{...task,lead:true}:task);
  return [...tasks.filter(task=>task.lead),...tasks.filter(task=>!task.lead),...researchTasks(catalog,language)];
}

export function taskGroups(tasks,language='ko'){
  return Object.entries(groups).map(([id,[ko,en,icon]])=>({
    id,icon,title:language==='en'?en:ko,rows:tasks.filter(t=>t.group===id).sort((a,b)=>Number(Boolean(a.panel))-Number(Boolean(b.panel))),
  })).filter(group=>group.rows.length);
}

const satelliteSection=['모니터링과 시뮬레이션','Monitoring & simulation','satellite'];

// The rows of Satellite in the side bar, each workspace once; a panel of a screen is no second entry there.
export function workspaceSections(catalog,domain,language='ko',{research=false}={}){
  const rows=workspaceTasks(catalog,domain,language).filter(t=>!t.panel&&(research||t.group!=='research'));
  const sections=taskGroups(rows,language);
  const primary=rows.filter(t=>t.group==='featured');
  if(!primary.length)return sections;
  const [ko,en,icon]=satelliteSection;
  const first={id:'featured',title:language==='en'?en:ko,icon,rows:primary};
  return [first,...sections.filter(section=>section.id!=='featured')];
}

// An external schedule can arrive while editing. Isolate it from a single
// flight beginning with the form, not only once recording playback starts.
// Archived and live-only reports must not inherit aircraft from a running day.
export const isolateScheduledTraffic=(panel,recorded,recording='current')=>Boolean(
  recorded||panel==='single'||panel==='records'||
  (panel==='analysis'&&recording!=='current'&&recording!=='simulation'));
