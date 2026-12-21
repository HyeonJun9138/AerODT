// A presentation of the server catalogue. An entry here can name a screen, never
// install it, unlock it, or register a second route. No domain is started by browsing.
import {homeDomainOf,solutionsOf} from '../shell/home_domain.js';
import {homeCardText,shellWords} from '../shell/home_language.js';

const groups = {
  design: ['운항 설계','Operations design','layers'],
  // The same group for satellites, which are operated (운용), not flown on a route (운항).
  space_design: ['운용 설계','Operations design','layers'],
  results: ['시험 및 분석','Testing & analysis','chart'],
  link: ['실시간 연결','Live connections','link'],
  research: ['연구','Research','lab'],
  library: ['3D 모델','3D models','cube'],
  other: ['기타 도구','Other tools','list'],
};

// Columns are group, Korean and English titles, descriptions, and search-only
// aliases. Earlier task names should still find the same catalogue entry.
const pages = {
  uam: {
    operations:['workspace','AAM 통합 시뮬레이션','AAM simulator','단일 비행 및 다수 비행 설정','Single-flight and multi-flight setup'],
    operations_watch:['featured','실시간 모니터링 현황','Live operations status','현재 시각에 맞춘 수도권 대표 계획의 운항 현황과 분석','Monitor a representative day of Seoul flights in sync with the current time','실시간 운항 모니터링 Live flight monitor'],
    vehicle_vdt:['results','비행체 성능 시험','Aircraft performance test','직접 조종 및 조건별 비행 성능 비교','Manual flight and performance comparisons across conditions',
      '기체 성능 시험하기 Test aircraft performance KP-2A KP2A-SKID KP-2C KP2 기체 시험 제어기 공력 고정밀 비행하기 고정밀 비행 시뮬레이션 High-fidelity flight VDT'],
    landing_assist:['research','착륙 영상 분석','Landing video analysis','조종석 시야 및 사각지대 확인','Cockpit visibility and blind spots','착륙 영상 분석하기 Analyze landing footage'],
    vertiport:['design','버티포트 설계','Vertiport design','배치별 이착륙 처리량 비교','Throughput by layout','버티포트 설계하기 Design a vertiport 이착륙장 주기장 pads gates'],
    routes:['design','항로 설계','Route design','경유지 연결 및 노선별 교통량 분석','Waypoint connections and route traffic','항로 설계하기 Design routes'],
    infrastructure:['design','통신 범위 분석','Radio coverage analysis','비행 고도별 통신 가능 구역','Radio coverage by flight altitude','통신 범위 확인하기 Check radio coverage'],
    psu:['design','관제 규칙 비교','Traffic rule comparison','관제 규칙별 운항 영향 분석','Operational impact of traffic rules','관제 규칙 비교하기 Compare traffic rules'],
    link_test:['link','기체 연결 시험','Aircraft connection test','실기체 데이터 수신 확인','Aircraft data reception checks','기체 연결 확인하기 Test a connection'],
    vehicle_monitor:['link','기체 상태 모니터링','Aircraft monitoring','실기체 위치 및 계기 정보','Live aircraft position and instruments','기체 상태 보기 Monitor an aircraft'],
    operational_twin:['link','운항 서버 연결','Operations server connection','기체별 실시간 위치 및 상태 비교','Live position and status across the fleet','운항 서버 연결하기 Connect a fleet feed'],
  },
  drone: {
    drone_flight:['featured','수직 이착륙','Vertical takeoff and landing','드론과 AAM 비행체의 수직 이착륙 시뮬레이션','Vertical flight with drones and AAM aircraft',
      '수직 이륙하기 Take off vertically 에어택시 AAM KP2 Joby AMVLab'],
    drone_conventional:['featured','활주 이륙','Runway takeoff','고정익 비행체의 활주로 이륙 시뮬레이션','Fixed-wing takeoff from a runway','활주로에서 이륙하기 Use a runway'],
    drone_reality_view:['research','드론 영상 실사화','Drone view reconstruction','광각 영상과 3D 도심 재구성 결과 비교','Wide-angle footage and 3D city reconstruction','드론 영상 실사화하기 Reconstruct a drone view'],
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
  ['vehicle_vdt','yoke'],['routes','route'],['infrastructure','antenna'],['psu','split'],
  ['vehicle_monitor','monitor'],['landing_assist','focus'],['drone_reality_view','image'],
  ['orbit_design','orbit'],['odt_scenario','timeline'],
]);

export function workspaceIcon(solution,item){
  return actionIcons.get(item?.opens??solution?.id)??item?.icon??solution?.icon??'layers';
}

// Both setup tabs belong to the same simulator. Preserve earlier terms for
// deliberate searches without adding a second launch button or a new route.
const startLabels=['시뮬레이션 시작','Start simulation'];
// The constellation run is the satellite simulation at home, as the AAM simulator is there; the studio keeps its
// own name in the sidebar. Orbit design feeds it, as the vertiport and route designs feed the AAM simulator.
const simulationLabels=['위성 시뮬레이션','Satellite simulation'];
const setupTerms={
  single:['비행 계획','기체 비행','한 편','한 편 비행하기','단일 비행','기체 한 대','single flight','flight plan','fly one route'],
  multi:['다수 비행','multiple flights','운항 일정','하루 운항','하루 운항 짜기','시간표','스케줄링','여러 기체','다중 비행','plan a day','schedule','fleet'],
};
export function directoryPanel(task,query){
  if(task.history)return 'tests';
  if(task.group!=='featured'||task.item?.opens!=='operations')return task.panel;
  const text=searchable(query);
  const found=Object.keys(setupTerms).filter(id=>setupTerms[id].some(term=>text.includes(searchable(term))));
  if(!found.length&&task.aircraftSearch&&text&&task.aircraftSearch.includes(text))return 'single';
  return found.length===1?found[0]:null;
}

const shortcuts = [
  ['records','results','비행 기록 조회','Flight records','비행 재생 및 기록 간 비교','Flight replay and record comparison','history','비행 기록 보기 Review flights 비행 기록 비교와 재생 replay'],
  ['analysis','results','운항 결과 조회','Operations results','운항 편수 및 지연 원인 분석','Flight totals and causes of delays','chart','운항 결과 보기 Review operations 운항 분석 operations analysis'],
];
// The constellation run's 결과 분석 tab, a row of its own under 시험 및 분석: the representative missions.
const spaceShortcuts = [
  ['verification','results','결과 분석','Results analysis','임무 완주 여부, 소요시간, 복구 시간','Mission completion, duration and recovery time','chart',
    '결과 분석 보기 Review results 대표 임무 완주 복구 검증 시험 결과 verification'],
];
const gallery=['library','3D 모델','3D models','모델 형상 확인 및 이미지 저장','Model inspection and image export','3D 모델 보기 View 3D models'];
export const taskDomains=Object.freeze(Object.keys(pages));

export const domainPresentation={
  uam:{
    ko:['AAM','AAM 운항 모니터링 및 시뮬레이션'],
    en:['AAM','AAM operations monitoring and simulation'],
  },
  drone:{
    ko:[shellWords.ko.domains.drone,'기체 목록 불러오는 중…'],
    en:[shellWords.en.domains.drone,'Loading aircraft…'],
    choiceStart:{ko:'시작',en:'Start'},
  },
  satellite:{
    ko:['Satellite','위성 궤도 모니터링 및 시뮬레이션'],
    en:['Satellite','Satellite orbit monitoring and simulation'],
  },
};

function pageCopy(solution,item){
  if(solution.domain==='library'&&solution.entry==='studio'&&solution.id!=='cinema')return gallery;
  const copy=pages[homeDomainOf(solution)]?.[item?.opens??solution.id];
  return copy?.[0]==='link'?['research',...copy.slice(1),'실시간 연결 Live connections']:copy;
}

export const researchTask=(solution,item)=>pageCopy(solution,item)?.[0]==='research';

export function workspaceLabel(language,solution,item=null){
  return pageCopy(solution,item)?.[language==='en'?2:1]??homeCardText(language,solution,item)[0];
}

export function taskBack(language,solution,item=null){
  const domain=homeDomainOf(solution);
  if(!taskDomains.includes(domain))return null;
  if(pageCopy(solution,item)?.[0]==='research')return language==='en'
    ?{label:'Research',title:'Back to Research'}:{label:'연구',title:'연구로 돌아가기'};
  const field=shellWords[language].domains[domain];
  return language==='en'?{label:'Tasks',title:'Back to '+field+' tasks'}:{label:'작업 목록',title:field+' 작업 목록으로'};
}

export const searchable=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s_\-‑–]/gu,'');
export function matchTask(task,query){
  return String(query??'').trim().split(/\s+/u).every(word=>task.search.includes(searchable(word)));
}

export function workspaceTasks(catalog,domain,language='ko'){
  if(!taskDomains.includes(domain))return [];
  const en=language==='en',rows=[];
  for(const solution of solutionsOf(catalog,domain)){
    const items=(solution.stages??[]).flatMap(stage=>stage.items??[]);
    const available=solution.entry!=='planned'&&['ready','needs_link'].includes(solution.state);
    const modes=solution.entry==='modes';
    const [product]=homeCardText(language,solution);
    for(const item of modes&&items.length?items:[null]){
      const open=available&&(modes?item?.state==='ready'&&Boolean(item.opens):
        solution.entry!=='studio'||items.some(entry=>entry.state==='ready'&&entry.opens));
      if(!open)continue;
      const [name,line]=homeCardText(language,solution,item);
      const info=pageCopy(solution,item);
      const add=(copy,panel=null,icon=null)=>{
        const group=copy?.[0]??'other';
        const label=copy?.[en?2:1]??name,hint=copy?.[en?4:3]??line;
        const key=[solution.domain,solution.id,item?.id,panel].filter(Boolean).join('/');
        const search=searchable([label,hint,product,name,line,solution.label,solution.id,item?.label,
          ...(copy??[]),...homeCardText('en',solution,item)].join(' '));
        rows.push({key,solution,item,panel,group,product,label,hint,search,open,
          icon:icon??workspaceIcon(solution,item),
          state:'ready'});
      };
      if(domain==='uam'&&item?.opens==='operations'){
        for(const [panel,section,ko,eng,hint,detail,icon,alias] of shortcuts)add([section,ko,eng,hint,detail,alias],panel,icon);
      }
      if(domain==='satellite'&&item?.opens==='sdc_operations'){
        for(const [panel,section,ko,eng,hint,detail,icon,alias] of spaceShortcuts)add([section,ko,eng,hint,detail,alias],panel,icon);
      }
      add(info);
    }
  }
  // When both tools are present, aircraft setup belongs to the simulator.
  // The desk's other job is reviewing saved tests, at home and in the sidebar.
  const simulator=rows.find(row=>row.group==='workspace');
  const desk=rows.find(row=>row.item?.opens==='vehicle_vdt');
  if(simulator&&desk){
    simulator.aircraftSearch=desk.search;
    simulator.search+=desk.search;
    const labels=['비행체 성능 시험 결과','Aircraft test results'];
    const hints=['조건별 시험 결과 및 통과 여부','Test outcomes and pass rates by condition'];
    desk.label=labels[en?1:0];desk.hint=hints[en?1:0];desk.history=true;
    desk.search=searchable([...labels,...hints,desk.product,desk.solution.label,'기체 시험 결과 보기 Review aircraft tests 최근 시험 시험 기록 test results'].join(' '));
  }
  return rows;
}

// One action at home, one workspace in the sidebar. Both use the same
// installed catalogue key, including when the operator returns from the map.
export function directoryTasks(catalog,domain,language='ko'){
  if(!taskDomains.includes(domain))return [];
  const local=workspaceTasks(catalog,domain,language);
  const research=taskDomains.flatMap(field=>field===domain?local:workspaceTasks(catalog,field,language))
    .filter(task=>task.group==='research');
  const tasks=local.filter(task=>task.group!=='research').map(task=>{
    if(task.item?.opens==='operations_watch')return {...task,label:language==='en'?'Live flight monitor':'실시간 운항 모니터링'};
    if(task.item?.opens==='sdc_operations'&&!task.panel)return {...task,label:simulationLabels[language==='en'?1:0],lead:true,icon:'start',
      search:task.search+searchable(simulationLabels.join(' '))};
    if(task.group!=='workspace')return task;
    const label=startLabels[language==='en'?1:0];
    const aliases=[...startLabels,'시뮬레이션 시작하기',...setupTerms.single,...setupTerms.multi].join(' ');
    return {...task,label,group:'featured',icon:'start',search:task.search+searchable(aliases)};
  });
  // Home reads the same in every field: the simulation first, monitoring beside it.
  return [...tasks.filter(task=>task.lead),...tasks.filter(task=>!task.lead),...research];
}

export function taskGroups(tasks,language='ko'){
  return Object.entries(groups).map(([id,[ko,en,icon]])=>({
    id,icon,title:language==='en'?en:ko,rows:tasks.filter(t=>t.group===id).sort((a,b)=>Number(Boolean(a.panel))-Number(Boolean(b.panel))),
  })).filter(group=>group.rows.length);
}

const mainSection={
  uam:['시뮬레이션','Simulation','plane'],
  drone:['비행','Flight','drone'],
  satellite:['모니터링과 시뮬레이션','Monitoring & simulation','satellite'],
};

// Shortcuts that open a panel on the same map belong on the map's toolbar.
// Every workspace itself is reachable once, with the same words used at home.
export function workspaceSections(catalog,domain,language='ko',{research=false}={}){
  const rows=workspaceTasks(catalog,domain,language).filter(t=>!t.panel&&(research||t.group!=='research'));
  const sections=taskGroups(rows,language);
  const primary=rows.filter(t=>t.group==='workspace').concat(rows.filter(t=>t.group==='featured'));
  if(!primary.length)return sections;
  const [ko,en,icon]=mainSection[domain];
  const first={id:'featured',title:language==='en'?en:ko,icon,rows:primary};
  return [first,...sections];
}

// An external schedule can arrive while editing. Isolate it from a single
// flight beginning with the form, not only once recording playback starts.
// Archived and live-only reports must not inherit aircraft from a running day.
export const isolateScheduledTraffic=(panel,recorded,recording='current')=>Boolean(
  recorded||panel==='single'||panel==='records'||
  (panel==='analysis'&&recording!=='current'&&recording!=='simulation'));
