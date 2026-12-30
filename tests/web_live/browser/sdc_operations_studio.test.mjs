// The SDC operations console (통합 운용 시뮬레이션 / 하이브리드 운용): what it works out from
// the server's one answer, what it asks of the server, and that it shows nothing it was not told.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {BINDING_STATES,FAULT_KINDS,FREE_RUN,JUDGEMENTS,LOG_VERDICTS,MISSION_COUNTS,MISSION_VERDICTS,MODEL_SEATS,OPERATING_FUNCTIONS,RUN_STATES,SOURCES,STORY_STATES,
  bindingRows,bindingView,clock,configurationView,elapsed,errorMessage,eventRows,faultRequest,faultRows,faultTargets,legend,missionView,missionsView,planRows,runStrip,
  satelliteDetail,satelliteRows,scenarioChoices,sceneFrame,storyView,targetRequest,utcText,verificationView} from '../../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_model.js';
import {SdcOperationsStudio} from '../../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_studio.js';

const read=name=>readFileSync(new URL(`../../../solutions/satellite/verification/ui/sdc/operations/${name}`,import.meta.url),'utf8');
const source=read('sdc_operations_studio.js'),model=read('sdc_operations_model.js'),css=read('sdc_operations.css');

// ---- an answer of GET /api/sdc, small but with every part
const satellite=(id,patch={})=>({id,plane:0,slot:Number(id.slice(-2))-1,source:'sim',alive:true,latitude_deg:36.5,longitude_deg:127.8,altitude_km:550,
  position_ecef_m:[1,2,3],sunlit:true,battery_pct:80,generation_w:120,load_w:35,computing:false,compute_share:0,storage_used_mb:0,storage_capacity_mb:4000,
  raw:0,kept:0,held:0,...patch});
const link=(a,b,patch={})=>({id:`${a}|${b}`,a,b,kind:b.startsWith('GS-')?'ground':'isl',available:true,range_km:4281.8,delay_ms:14.28,loss:.002,
  capacity_mbps:200,active:false,...patch});
const requirement=(id,name,compare,threshold,unit,status,value=null,samples=0)=>({id,name,kpi:id.toLowerCase(),compare,threshold,unit,status,value,samples});
const binding=(id,patch={})=>({satellite_id:id,kind:'em',host:'192.168.0.21',port:47001,state:'connected',error:null,name:'EM-1',software:'ops-sw 0.3',
  functions:['observation_analysis'],sent:120,received:118,missing:2,late:0,waiting:0,latency_ms:{last:12.04,p95:18},clock_offset_ms:3.2,
  status:{cpu_load:.4,memory_mb:512,temperature_c:41,clock_unix_ms:1},status_age_s:1.2,last_input:null,last_result:null,last_injected:null,...patch});
function status(patch={}){
  const base={
    run:{id:'SDC-20261119T103012Z-61e1ee',sim_time_s:750,utc:'2026-11-20T00:12:30Z',step_s:5,duration_s:21600,sequence:150,finished:false,
      scenario:{id:'SDC-BASELINE',name:'기준 시나리오',epoch_utc:'2026-11-20T00:00:00Z',duration_s:21600,step_s:5,seed:20261119},
      models:{satellite:'standin',communication:'standin',mission_execution:'standin',resource:'standin',observation:'standin'},
      state:'running',speed:300,realtime:false,speeds:[1,10,60,300,1200]},
    constellation:{altitude_km:550,inclination_deg:53,planes:1,per_plane:3,phasing:1,raan_spread_deg:360,raan_offset_deg:160},
    satellites:[satellite('SAT-01'),satellite('SAT-02',{sunlit:false,battery_pct:9.4,generation_w:0,load_w:80,computing:true,compute_share:.42,
      storage_used_mb:1350.4,raw:2,kept:5,held:7,latitude_deg:-12.25,longitude_deg:-45.5}),satellite('SAT-03')],
    links:[link('SAT-01','SAT-02'),link('SAT-02','SAT-03',{available:false,loss:1,capacity_mbps:0,delay_ms:41.31}),
      link('SAT-02','GS-DAEJEON',{delay_ms:3.83,loss:.0368,active:true})],
    stations:[{id:'GS-DAEJEON',name:'대전',latitude_deg:36.37,longitude_deg:127.36,min_elevation_deg:10}],
    targets:[{id:'TG-KOREA',name:'한반도',latitude_deg:36.5,longitude_deg:127.8,radius_km:450}],
    rings:[{plane:0,points:[[1,2,3],[4,5,6]]}],
    mission:{captured:12,analysed:9,kept:6,rejected:3,delivered:4,lost:1,waiting:3,in_transit:2,rejected_commands:5,
      functions:{mission_composition:7,observation_analysis:9,storage_placement:4,transmission_control:6}},
    data:[{id:'D-00012',origin:'SAT-02',target_id:'TG-KOREA',state:'raw',holders:['SAT-02'],station:null},
      {id:'D-00011',origin:'SAT-01',target_id:'TG-KOREA',state:'delivered',holders:[],station:'GS-DAEJEON'},
      {id:'D-00010',origin:'SAT-03',target_id:'TG-KOREA',state:'kept',holders:['SAT-03','SAT-01'],station:null},
      {id:'D-00009',origin:'SAT-03',target_id:'TG-KOREA',state:'lost',holders:[],station:null}],
    transfers:[{data_id:'D-00010',from:'SAT-03',to:'SAT-01',kind:'copy',remaining_mb:42.5,active:true},
      {data_id:'D-00008',from:'SAT-02',to:'GS-DAEJEON',kind:'move',remaining_mb:150,active:false}],
    faults:[],
    events:[{seq:1234,time_s:745,type:'data.delivered',data:'D-00011',station:'GS-DAEJEON',satellite:'SAT-01',latency_s:750},
      {seq:1233,time_s:740,type:'command.rejected',satellite:'SAT-02',source:'em',reason:'no_link',command:'send'},
      {seq:1232,time_s:735,type:'data.analysed',satellite:'SAT-02',data:'D-00010',keep:true,source:'sim'},
      {seq:1231,time_s:700,type:'fault.injected',fault:'F-001',kind:'node',target:'SAT-03',duration_s:600},
      {seq:1230,time_s:650,type:'future.kind',note:'x',depth:2}],
    event_total:1234,bindings:[],
    verification:{verdict:'FAIL',
      figures:[{id:'delivery_ratio',name:'선별 데이터 지상 전달률',unit:'%',samples:8,value:87.5},{id:'isl_availability_pct',name:'위성 간 링크 가용률',unit:'%',samples:0,value:null}],
      requirements:[requirement('REQ-01','선별 데이터 지상 전달률','>=',90,'%','FAIL',87.5,8),requirement('REQ-02','전달 지연 중앙값','<=',30,'min','PASS',12.5,4),
        requirement('REQ-03','분석 대기 중앙값','<=',10,'min','INVALID'),requirement('REQ-06','실행 대상 응답 지연 p95','<=',2000,'ms','NA')],
      evidence:{run_id:'SDC-20261119T103012Z-61e1ee',sim_time_s:750,events:1234,models:{satellite:'standin',communication:'standin'},deadline_s:1800}},
    notes:[]};
  return {...base,...patch,run:{...base.run,...patch.run}};
}
const ready=()=>status({run:{state:'ready',sim_time_s:0,sequence:0,utc:'2026-11-20T00:00:00Z'},events:[],event_total:0});

// ---- an answer of GET /api/sdc/missions: the three representative missions on the close cluster
const check=(name,passed,value,target=null)=>({name,passed,value,target});
const mission=(id,no,name,kind,checks,patch={})=>({id,no,name,kind,passed:checks.every(item=>item.passed===true),start_s:120,duration_s:41,
  recovery_s:kind==='abnormal'?7:null,stored_mb:612.5,sent_mb:1234.2,checks,events:57,digest:'ab12cd34ef56'.padEnd(64,'0'),same_log:true,...patch});
const missionsAnswer=()=>({schema_version:1,model:'기준 모사: 원 궤도, 구형 지구, 4기 군집 규칙',epoch_utc:'2027-04-05T02:00:00Z',
  satellites:['A','B','C','D'].map(letter=>({id:`SAT-${letter}`,name:`위성 ${letter}`})),
  missions:[
    mission('n2','정상 2','긴급 이벤트 우선','normal',[check('경보가 일반 데이터보다 먼저 도착',true,'경보 1번째, 일반 2~4번째'),check('영상 원본은 궤도에 보관',true,'위성 A 보관')]),
    mission('a1','비정상 1','위성 간 링크 단절','abnormal',[check('원본 손실 없음',true,'손실 0건'),check('우회 전송 30 s 이내 (목표)',true,'7 s','30 s 이내'),
      check('해시 일치',true,'일치')],{duration_s:95.5}),
    mission('a3','비정상 3','노드 장애','abnormal',[check('사본 2개 회복',true,'사본 2개'),check('장애에서 재구성까지 60 s 이내 (목표)',false,'72 s','60 s 이내'),
      check('작업 중단 없음',true,'유실 0건')],{recovery_s:72})]});

// ---- what GET /api/sdc adds for 위성 시뮬레이션's scenarios: those offered, and the one being told
const SCENARIOS=[{id:'n1',no:'정상 1',name:'기본 흐름',kind:'normal'},{id:'n2',no:'정상 2',name:'긴급 이벤트 우선',kind:'normal'},
  {id:'a1',no:'비정상 1',name:'위성 간 링크 단절',kind:'abnormal'},{id:'a3',no:'비정상 3',name:'노드 장애',kind:'abnormal'}];
const told=(name,passed,value,status,target=null)=>({name,passed,value,target,status});
const storyRun=(patch={})=>({id:'a1',no:'비정상 1',name:'위성 간 링크 단절',kind:'abnormal',situation:'위성 A가 B로 데이터를 보내는 중',state:'running',
  start_s:0,horizon_s:120,told_s:null,plan:[{at_s:3,kind:'link',target:'SAT-A|SAT-B',duration_s:300,done:false}],
  checks:[told('원본 손실 없음',true,'원본 위성 A 보관, 손실 0건','pass'),told('우회 전송 30 s 이내 (목표)',false,'미도착','waiting','30 s 이내'),
    told('해시 일치',false,'지상 미전달','waiting')],
  duration_s:null,recovery_s:null,stored_mb:150,sent_mb:0,...patch});
const scenarioStatus=(patch={},run={})=>status({scenarios:SCENARIOS,scenario_run:storyRun(patch),
  run:{scenario:{id:'ISDC-A1',name:'위성 간 링크 단절',epoch_utc:'2027-04-05T02:00:00Z',duration_s:120,step_s:1},...run}});

// ---- what the page is told (the model)
test('time is told as T+ and as UTC, and an unknown time is not a zero',()=>{
  assert.deepEqual([clock(750),clock(21600),elapsed(0),elapsed(750),elapsed(360000)],['00:12:30','06:00:00','T+00:00:00','T+00:12:30','T+100:00:00']);
  assert.deepEqual([clock(null),clock(-1),elapsed(undefined),elapsed(NaN)],['—','—','—','—']);
  assert.equal(utcText('2026-11-20T00:12:30Z'),'2026-11-20 00:12:30 UTC');
  assert.deepEqual([utcText(undefined),utcText('soon')],['—','—']);
});

test('the run strip says where the run stands and what may be asked of it',()=>{
  assert.deepEqual(RUN_STATES,{ready:'준비',running:'실행 중',paused:'일시정지',finished:'종료'});
  const running=runStrip(status());
  assert.deepEqual([running.state,running.label,running.time,running.utc,running.progress,running.duration],
    ['running','실행 중','T+00:12:30','2026-11-20 00:12:30 UTC','3.5 %','06:00:00']);
  assert.ok(Math.abs(running.share-750/21600)<1e-12);
  assert.deepEqual(running.toggle,{action:'pause',label:'일시정지',disabled:false,reason:''});
  assert.equal(running.step.disabled,true,'a step is taken from a run that stands still');assert.match(running.step.reason,/일시정지/);
  assert.deepEqual(running.reset,{disabled:false,confirm:true});
  assert.deepEqual([running.realtime,running.speed,running.speeds.map(speed=>speed.label)],[false,300,['1×','10×','60×','300×','1200×']]);
  const waiting=runStrip(ready());
  assert.deepEqual([waiting.label,waiting.toggle.action,waiting.toggle.label,waiting.step.disabled,waiting.reset.confirm],['준비','start','시작',false,false]);
  assert.equal(runStrip(status({run:{state:'paused'}})).toggle.label,'시작');
  const finished=runStrip(status({run:{state:'finished',sim_time_s:21600}}));
  assert.deepEqual([finished.label,finished.progress,finished.toggle.disabled,finished.step.disabled],['종료','100.0 %',true,true]);
  assert.match(finished.toggle.reason,/초기화/);
  assert.equal(runStrip(status({run:{realtime:true,speed:1}})).realtime,true);
  assert.ok(Object.values(runStrip(status(),{pending:true})).filter(part=>part&&typeof part==='object'&&'disabled' in part).every(part=>part.disabled));
});

test('a server that stopped answering, or has not answered yet, is said so and nothing is made up',()=>{
  const lost=runStrip(status(),{failed:true});
  assert.deepEqual([lost.state,lost.label,lost.time],['error','서버 응답 없음','T+00:12:30'],'the last reading stays, marked');
  const none=runStrip(null);
  assert.deepEqual([none.state,none.label,none.time,none.utc,none.progress,none.duration,none.share,none.speed],['unknown','확인 중','—','—','—','—',null,null]);
  assert.deepEqual([none.toggle.disabled,none.step.disabled,none.reset.disabled,none.speeds],[true,true,true,[]]);
  assert.equal(runStrip(status({run:{state:'warming'}})).label,'확인 중','a state this page does not know is not guessed');
});

test('the configuration names the scenario, the constellation in one line and each model seat as a stand-in',()=>{
  const view=configurationView(status());
  assert.deepEqual(view.scenario,{name:'기준 시나리오',id:'SDC-BASELINE',detail:'시작 2026-11-20 00:00:00 UTC, 길이 06:00:00, 간격 5 s, 시드 20261119',
    situation:'',plan:null},'a server older than the scenarios names its configuration\'s own');
  assert.equal(view.constellation,'3기, 1면 × 3, 550 km, 53°');
  assert.equal(view.places,'지상국 대전\n관측 대상 한반도');
  assert.deepEqual(MODEL_SEATS.map(([,label])=>label),['위성','통신','임무 수행','자원','관측']);
  assert.deepEqual(view.models.map(seat=>[seat.label,seat.mark,seat.standin]),MODEL_SEATS.map(([,label])=>[label,'기준 모사',true]));
  assert.equal(view.mapping,'모사 3, EM 0, SW 0');
  const mixed=configurationView(status({run:{models:{satellite:'kari_orbit_v2',communication:'standin'}},
    satellites:[satellite('SAT-01',{source:'em'}),satellite('SAT-02',{source:'sw'}),satellite('SAT-03'),satellite('SAT-04',{source:'hil'})]}));
  assert.deepEqual(mixed.models.map(seat=>[seat.mark,seat.standin]),[['kari_orbit_v2',false],['기준 모사',true],['—',false],['—',false],['—',false]],
    'a supplied model is named as it is; a seat nothing is known about is not called a stand-in');
  assert.equal(mixed.mapping,'모사 1, EM 1, SW 1, 기타 1');
  const empty=configurationView(null);
  assert.deepEqual([empty.scenario.name,empty.scenario.id,empty.constellation,empty.mapping],['—','—','—','—']);
  // Orbits given one by one (the four satellite cluster) are told as they are, not as the Walker pattern left beside them.
  const orbit=(id,plane,altitude_km=500,inclination_deg=97.401808)=>({id,name:id,plane,altitude_km,inclination_deg,raan_deg:354.6,phase_deg:33.7});
  const cluster=status({constellation:{altitude_km:550,inclination_deg:53,planes:3,per_plane:10,layout:'orbits',
    orbits:[orbit('SAT-A',1),orbit('SAT-B',1),orbit('SAT-C',2),orbit('SAT-D',2)]}});
  assert.equal(configurationView(cluster).constellation,'4기, 2면 × 2, 500 km, 97.4°');
  const uneven=status({constellation:{layout:'orbits',orbits:[orbit('X-1',1,480,97.4),orbit('X-2',1,520,97.6),orbit('X-3',2,500,53)]}});
  assert.equal(configurationView(uneven).constellation,'3기, 2면, 480~520 km, 53~97.6°');
});

test('시나리오: 자유 운용 and the scenarios the server offers, and a scenario\'s story as the run tells it',()=>{
  assert.deepEqual(scenarioChoices(status()),[],'a server older than the scenarios offers none');
  const free=status({scenarios:SCENARIOS,scenario_run:null});
  assert.deepEqual(scenarioChoices(free),[{value:'',label:FREE_RUN},{value:'n1',label:'정상 1 기본 흐름'},{value:'n2',label:'정상 2 긴급 이벤트 우선'},
    {value:'a1',label:'비정상 1 위성 간 링크 단절'},{value:'a3',label:'비정상 3 노드 장애'}]);
  assert.equal(FREE_RUN,'자유 운용');
  assert.deepEqual([configurationView(free).scenario.name,configurationView(free).scenario.situation,configurationView(free).scenario.plan],['자유 운용','',null]);
  assert.equal(storyView(free),null,'자유 운용 tells no story');
  assert.deepEqual(STORY_STATES,{ready:'시작 전',running:'진행 중',passed:'완주',failed:'미완주'});
  const going=storyView(scenarioStatus({},{state:'running',sim_time_s:2}));
  assert.deepEqual([going.id,going.no,going.name,going.status,going.label,going.situation],['a1','비정상 1','위성 간 링크 단절','WAIT','진행 중','위성 A가 B로 데이터를 보내는 중']);
  assert.deepEqual(going.figures,[['소요','—'],['복구','—'],['저장량','150 MB'],['전송량','0 MB']],'what is not known yet is not a zero');
  assert.deepEqual(going.checks.map(item=>[item.name,item.value,item.status,item.label]),[['원본 손실 없음','원본 위성 A 보관, 손실 0건','PASS','PASS'],
    ['우회 전송 30 s 이내 (목표)','미도착','WAIT','대기'],['해시 일치','지상 미전달','WAIT','대기']],'a check not yet come true waits');
  assert.deepEqual(going.plan,[{id:'0',time:'T+00:00:03',kind:'링크 단절',target:'SAT-A ↔ SAT-B',detail:'300 s',done:false,state:'예정'}]);
  assert.equal(storyView(scenarioStatus({},{state:'ready',sim_time_s:0,sequence:0})).label,'시작 전');
  const passed=storyView(scenarioStatus({state:'passed',told_s:29,duration_s:26,recovery_s:14,sent_mb:300,
    plan:[{at_s:3,kind:'link',target:'SAT-A|SAT-B',duration_s:300,done:true}],
    checks:[told('원본 손실 없음',true,'원본 위성 A 보관, 손실 0건','pass'),told('우회 전송 30 s 이내 (목표)',true,'14 s','pass','30 s 이내'),
      told('해시 일치',true,'sha256 1a2b3c4d 일치','pass')]},{state:'finished'}));
  assert.deepEqual([passed.status,passed.label,passed.figures[0],passed.figures[1],passed.plan[0].state,passed.checks.map(item=>item.label).join()],
    ['PASS','완주',['소요','26 s'],['복구','14 s'],'완료','PASS,PASS,PASS']);
  const failed=storyView(scenarioStatus({state:'failed',checks:[told('원본 손실 없음',true,'원본 위성 A 보관, 손실 0건','pass'),
    told('우회 전송 30 s 이내 (목표)',false,'미도착','fail','30 s 이내')]},{state:'finished'}));
  assert.deepEqual([failed.status,failed.label,failed.checks.map(item=>item.label).join()],['FAIL','미완주','PASS,FAIL'],'once it is over, what has not come true has failed');
  assert.deepEqual(planRows({plan:[{at_s:0,kind:'node',target:'SAT-B',duration_s:3600,done:true},{at_s:10,kind:'restart',target:'SAT-B',recovered:false,done:false}]}),
    [{id:'0',time:'T+00:00:00',kind:'위성 장애',target:'SAT-B',detail:'3,600 s',done:true,state:'완료'},
      {id:'1',time:'T+00:00:10',kind:'재시작',target:'SAT-B',detail:'복구 안 됨',done:false,state:'예정'}]);
  const normal=storyView(scenarioStatus({id:'n2',no:'정상 2',name:'긴급 이벤트 우선',kind:'normal',plan:[]}));
  assert.deepEqual([normal.plan,normal.figures.map(([label])=>label)],[[],['소요','저장량','전송량']],'a normal story has nothing to recover from');
  const view=configurationView(scenarioStatus());
  assert.deepEqual([view.scenario.name,view.scenario.id,view.scenario.situation,view.scenario.plan.map(row=>row.kind)],
    ['비정상 1 위성 간 링크 단절','ISDC-A1','위성 A가 B로 데이터를 보내는 중',['링크 단절']]);
  for(const nothing of [null,{},{scenario_run:'x'}])assert.equal(storyView(nothing),null);
  assert.deepEqual(planRows(null),[]);
  assert.equal(JSON.stringify([scenarioChoices(free),going,view]).includes(String.fromCharCode(0xB7)),false,'lists are written with commas');
});

test('each satellite is one compact row: who runs it, battery, storage, computing, scenes',()=>{
  assert.deepEqual(SOURCES,{sim:'모사',em:'EM',sw:'SW'});
  const rows=satelliteRows(status({satellites:[satellite('SAT-01',{source:'em'}),
    satellite('SAT-02',{battery_pct:9.4,computing:true,storage_used_mb:1350.4,raw:2,kept:5}),satellite('SAT-03',{source:'sw',alive:false,computing:true}),
    satellite('SAT-04',{source:'hil',battery_pct:null,storage_used_mb:undefined,computing:undefined,raw:undefined})]}));
  assert.deepEqual(rows.map(row=>[row.id,row.look,row.who,row.battery,row.low,row.storage,row.computing,row.scenes]),[
    ['SAT-01','em','EM','80%',false,'0/4000','대기','0/0'],
    ['SAT-02','sim','모사','9%',true,'1350/4000','분석','2/5'],
    ['SAT-03','dead','장애','80%',false,'0/4000','정지','0/0'],
    ['SAT-04','unknown','hil','—',false,'—','—','—/0']]);
  assert.equal(rows[2].alive,false);assert.match(rows[2].spoken,/^SAT-03, 장애, SW 실행/);
  assert.match(rows[0].spoken,/^SAT-01, EM 실행, 배터리 80%, 저장 0\/4000 MB, 연산 대기, 장면 대기 0 선별 0$/);
  assert.deepEqual(satelliteRows(null),[]);
});

test('the chosen satellite is told in full, with its links as they are',()=>{
  const detail=satelliteDetail(status(),'SAT-02');
  assert.deepEqual([detail.id,detail.look,detail.who,detail.alive,detail.place],['SAT-02','sim','모사',true,'궤도면 1, 2번']);
  assert.deepEqual(detail.facts,[['실행 주체','모사'],['상태','정상'],['위치','12.25°S 45.50°W, 550 km'],['일조','음영'],['배터리','9.4 %'],
    ['발전 / 부하','0 W / 80 W'],['저장','1,350 / 4,000 MB'],['연산','분석 중, 최근 점유 42 %'],['장면','분석 대기 2, 선별 5, 보유 7']]);
  assert.deepEqual(detail.links.map(item=>[item.to,item.kind,item.state,item.stateLabel,item.delay,item.loss]),[
    ['SAT-01','위성 간','up','연결','14.3 ms','0.2 %'],
    ['SAT-03','위성 간','down','끊김','—','—'],
    ['대전','지상','active','전송 중','3.8 ms','3.7 %']],'a link that is down has no delay to show');
  assert.equal(detail.binding,null);
  const cut=satelliteDetail(status({links:[link('SAT-01','SAT-02',{available:false,fault:true,loss:1})]}),'SAT-01');
  assert.deepEqual(cut.links.map(item=>[item.state,item.stateLabel,item.delay]),[['fault','장애','—']]);
  const dead=satelliteDetail(status({satellites:[satellite('SAT-01',{alive:false,source:'em',computing:true,sunlit:undefined,battery_pct:null})]}),'SAT-01');
  assert.deepEqual([dead.look,dead.who,dead.facts[1],dead.facts[3],dead.facts[4],dead.facts[7]],['dead','EM',['상태','장애'],['일조','—'],['배터리','—'],['연산','정지']]);
  assert.equal(satelliteDetail(status(),'SAT-99'),null);assert.equal(satelliteDetail(null,'SAT-01'),null);
});

test('a binding is one line of state: name, latency, clock, counts and the device',()=>{
  assert.deepEqual(BINDING_STATES,{connected:'연결됨',connecting:'연결 중',error:'연결 실패',closed:'닫힘'});
  const view=bindingView(binding('SAT-02'));
  assert.deepEqual(view.facts,[['상태','연결됨'],['이름','EM-1, ops-sw 0.3'],['주소','EM 192.168.0.21:47001'],['응답 지연','최근 12.0 ms, p95 18.0 ms'],
    ['시계 차','+3.2 ms'],['송신 / 수신 / 누락','120 / 118 / 2'],['장비','CPU 40 %, 메모리 512 MB, 41.0 °C'],['장비 보고','1.2 s 전']]);
  const failing=bindingView(binding('SAT-03',{kind:'sw',state:'error',error:'ConnectionRefusedError: refused',name:null,software:null,latency_ms:{last:null,p95:null},
    clock_offset_ms:null,status:{},status_age_s:null,sent:0,received:0,missing:0}));
  assert.deepEqual(failing.facts.map(([,value])=>value),['연결 실패, ConnectionRefusedError: refused','—','SW 192.168.0.21:47001','최근 —, p95 —','—','0 / 0 / 0','—','—'],
    'nothing measured is not a zero');
  assert.equal(bindingView(binding('SAT-01',{clock_offset_ms:-12.34})).facts[4][1],'-12.3 ms');
  assert.equal(bindingView(undefined),null);
  assert.deepEqual(bindingRows(status({bindings:[binding('SAT-02'),binding('SAT-03',{kind:'sw',state:'connecting',name:null,software:null})]}))
    .map(row=>[row.id,row.look,row.kind,row.address,row.state,row.stateLabel,row.detail]),[
    ['SAT-02','em','EM','192.168.0.21:47001','connected','연결됨','EM-1, ops-sw 0.3'],['SAT-03','sw','SW','192.168.0.21:47001','connecting','연결 중','']]);
  assert.equal(satelliteDetail(status({bindings:[binding('SAT-02')]}),'SAT-02').binding.stateLabel,'연결됨');
});

test('the mission is counted, attributed to the four operating functions and listed newest first',()=>{
  assert.deepEqual(MISSION_COUNTS.map(([,label])=>label),['촬영','분석','선별','제외','지상 전달','유실','분석 대기','전송 중','거절된 명령']);
  assert.deepEqual(OPERATING_FUNCTIONS.map(([,label])=>label),['임무 편성','관측 분석','저장 배치','전송 제어']);
  const view=missionView(status());
  assert.deepEqual(view.counts.map(item=>item.value),['12','9','6','3','4','1','3','2','5']);
  assert.deepEqual(view.functions.map(item=>[item.label,item.value]),[['임무 편성','7'],['관측 분석','9'],['저장 배치','4'],['전송 제어','6']]);
  assert.deepEqual(view.data.map(item=>[item.id,item.origin,item.stateLabel,item.holders]),[['D-00012','SAT-02','분석 대기','SAT-02'],
    ['D-00011','SAT-01','지상 전달','GS-DAEJEON'],['D-00010','SAT-03','선별','SAT-03, SAT-01'],['D-00009','SAT-03','유실','없음']]);
  assert.deepEqual(view.transfers.map(item=>[item.data,item.path,item.kind,item.remaining,item.state]),
    [['D-00010','SAT-03 → SAT-01','복제','42.5 MB','전송 중'],['D-00008','SAT-02 → GS-DAEJEON','이동','150.0 MB','대기']]);
  assert.equal(missionView(status(),2).data.length,2);
  assert.ok(missionView(null).counts.every(item=>item.value==='—'),'no answer is not nine zeroes');
});

test('a requirement that could not be judged is said so, and is never a pass',()=>{
  assert.deepEqual(JUDGEMENTS,{PASS:'PASS',FAIL:'FAIL',INVALID:'판정 불가',NA:'해당 없음'});
  const view=verificationView(status());
  assert.deepEqual(view.verdict,{status:'FAIL',label:'FAIL'});
  assert.deepEqual(view.requirements.map(item=>[item.name,item.value,item.threshold,item.samples,item.status,item.label]),[
    ['선별 데이터 지상 전달률','87.5 %','≥ 90 %','8','FAIL','FAIL'],['전달 지연 중앙값','12.5 min','≤ 30 min','4','PASS','PASS'],
    ['분석 대기 중앙값','—','≤ 10 min','0','INVALID','판정 불가'],['실행 대상 응답 지연 p95','—','≤ 2,000 ms','0','NA','해당 없음']]);
  assert.deepEqual(view.figures.map(item=>[item.name,item.value,item.samples]),[['선별 데이터 지상 전달률','87.5 %','8'],['위성 간 링크 가용률','—','0']]);
  assert.deepEqual(view.evidence,[['실행 ID','SDC-20261119T103012Z-61e1ee'],['모사 시각','T+00:12:30'],['이벤트','1,234건'],['전달 기한','30분'],['모델','2개 모두 기준 모사']]);
  const unjudged=verificationView(status({verification:{verdict:'INVALID',figures:[],requirements:[requirement('REQ-09','새 요구','>=',1,'%','PENDING')],evidence:null}}));
  assert.deepEqual(unjudged.verdict,{status:'INVALID',label:'판정 불가'});
  assert.deepEqual([unjudged.requirements[0].status,unjudged.requirements[0].label],['UNKNOWN','PENDING'],'a verdict this page does not know is shown as it came');
  assert.deepEqual(unjudged.evidence,[]);
  assert.deepEqual(verificationView(null).verdict,{status:'UNKNOWN',label:'—'});
  for(const view of [verificationView(null),unjudged])assert.notEqual(view.verdict.status,'PASS');
});

test('a fault is aimed at something that exists, for a time the server will take',()=>{
  assert.deepEqual(FAULT_KINDS,[['node','위성'],['link','링크'],['station','지상국']]);
  assert.deepEqual(faultTargets(status(),'node').map(option=>option.value),['SAT-01','SAT-02','SAT-03']);
  assert.deepEqual(faultTargets(status(),'link'),[{value:'SAT-01|SAT-02',label:'SAT-01 ↔ SAT-02'},{value:'SAT-02|SAT-03',label:'SAT-02 ↔ SAT-03'},
    {value:'SAT-02|GS-DAEJEON',label:'SAT-02 ↔ 대전'}]);
  assert.deepEqual(faultTargets(status(),'station'),[{value:'GS-DAEJEON',label:'대전 (GS-DAEJEON)'}]);
  assert.deepEqual([faultTargets(status(),'weather'),faultTargets(null,'node')],[[],[]]);
  assert.deepEqual(faultRequest('node','SAT-02','600'),{body:{kind:'node',target:'SAT-02',duration_s:600}});
  assert.deepEqual(faultRequest('link','SAT-01|SAT-02',1.5),{body:{kind:'link',target:'SAT-01|SAT-02',duration_s:1.5}});
  for(const duration of ['','0','86401','abc',null,-5])assert.match(faultRequest('node','SAT-02',duration).error,/1~86400초/);
  assert.match(faultRequest('node','',600).error,/대상/);assert.match(faultRequest('weather','SAT-02',600).error,/대상/);
  const rows=faultRows(status({faults:[{id:'F-001',kind:'node',target:'SAT-03',from_s:700,until_s:1300},{id:'F-002',kind:'station',target:'GS-DAEJEON',from_s:740,until_s:745}]}));
  assert.deepEqual(rows,[{id:'F-001',kind:'위성',target:'SAT-03',remaining:'00:09:10'},{id:'F-002',kind:'지상국',target:'GS-DAEJEON',remaining:'00:00:00'}]);
});

test('the event log is newest first, each with its time, its kind and the one line that matters',()=>{
  const rows=eventRows(status());
  assert.deepEqual(rows.map(row=>[row.time,row.label,row.detail]),[
    ['T+00:12:25','지상 전달','D-00011, SAT-01 → GS-DAEJEON, 12.5 min'],
    ['T+00:12:20','명령 거절','SAT-02, send, no_link, EM'],
    ['T+00:12:15','분석','SAT-02, D-00010, 선별, 모사'],
    ['T+00:11:40','장애 주입','F-001, 위성 SAT-03, 600 s'],
    ['T+00:10:50','future.kind','note x, depth 2']],'an event of a kind not known here is shown as it came');
  const more=eventRows({events:[{seq:5,time_s:5,type:'storage.overflow',satellite:'SAT-01',data:'D-1',reason:'capture'},
    {seq:4,time_s:5,type:'transfer.aborted',data:'D-1',source:'SAT-01',target:'SAT-02',reason:'link'},
    {seq:3,time_s:5,type:'power.low',satellite:'SAT-01',battery_pct:9.84},{seq:2,time_s:5,type:'data.captured',satellite:'SAT-01',data:'D-1',target:'TG-KOREA'},
    {seq:1,time_s:0,type:'fault.cleared',fault:'F-001',kind:'link',target:'SAT-01|SAT-02'}]});
  assert.deepEqual(more.map(row=>[row.label,row.detail]),[['저장 초과','SAT-01, D-1, 촬영 시'],['전송 중단','D-1, SAT-01 → SAT-02, 링크 끊김'],
    ['배터리 부족','SAT-01, 배터리 9.8 %'],['촬영','SAT-01, D-1, TG-KOREA'],['장애 해제','F-001, 링크 SAT-01|SAT-02']]);
  assert.equal(eventRows(status(),2).length,2);assert.deepEqual(eventRows(null),[]);
});

test('an execution target is an IPv4 address of this PC, the laboratory network or a VPN, and a port',()=>{
  for(const [host,port] of [['127.0.0.1',47001],[' 10.0.0.5 ','1024'],['172.16.4.9',65535],['172.31.255.1',47001],['192.168.0.21',47001],['100.64.3.2',47001]])
    assert.deepEqual(targetRequest('em',host,port),{body:{kind:'em',host:String(host).trim(),port:Number(port)}});
  assert.deepEqual(targetRequest('sw','192.168.0.21','47002').body,{kind:'sw',host:'192.168.0.21',port:47002});
  for(const host of ['em.lab','192.168.0','192.168.0.300','01.2.3.4','',null,'http://192.168.0.21'])assert.match(targetRequest('em',host,47001).error,/IPv4/);
  for(const host of ['8.8.8.8','172.32.0.1','169.254.169.254','100.128.0.1','0.0.0.0'])assert.match(targetRequest('em',host,47001).error,/내부망/);
  for(const port of [80,1023,65536,'','47001.5','abc'])assert.match(targetRequest('em','192.168.0.21',port).error,/1024~65535/);
  assert.match(targetRequest('hil','192.168.0.21',47001).error,/종류/);
});

test('a refusal is told in the server\'s words, and its codes in ours',()=>{
  assert.equal(errorMessage({error:'local_only'},403),'이 PC에서만 설정 가능');
  assert.equal(errorMessage({error:'장애 지속 시간: 1~86400초여야 합니다.'},400),'장애 지속 시간: 1~86400초여야 합니다.');
  assert.match(errorMessage({error:'same_origin_required'},403),/이 화면/);
  assert.equal(errorMessage(null,502),'요청 처리 실패 (502)');assert.equal(errorMessage({},undefined),'요청 처리 실패');
});

test('the scene is handed the server\'s own values, and the legend its own colours',()=>{
  const answer=status(),frame=sceneFrame(answer);
  assert.deepEqual(Object.keys(frame),['utc','satellites','links','stations','targets','rings']);
  assert.equal(frame.utc,'2026-11-20T00:12:30Z');
  for(const key of ['satellites','links','stations','targets','rings'])assert.equal(frame[key],answer[key],`${key} is not copied`);
  assert.deepEqual(legend({sim:'#111',em:'#222',sw:'#333',dead:'#444'}),[{id:'sim',label:'모사',colour:'#111'},{id:'em',label:'EM',colour:'#222'},
    {id:'sw',label:'SW',colour:'#333'},{id:'dead',label:'장애',colour:'#444'}]);
  assert.deepEqual(legend(null).map(item=>[item.label,item.colour]),[['모사',null],['EM',null],['SW',null],['장애',null]]);
  assert.doesNotMatch(model,/document|window|fetch\(|setTimeout|import /,'the model touches nothing');
});

// ---- the page
class FakeScene{
  static made=[];
  constructor(C,container,options){Object.assign(this,{C,container,options,frames:[],rests:[],selected:undefined,closed:0,homes:0,shown:0});FakeScene.made.push(this);}
  setRest(view){this.rests.push(view??null);}
  async show(){this.shown++;this.options.onStatus('loading');this.options.onStatus('ready');}
  setFrame(frame){this.frames.push(frame);}
  select(id){this.selected=id;}
  home(){this.homes++;}
  close(){this.closed++;}
}
const COLOURS={sim:'#5cc8f5',em:'#f3b65c',sw:'#b29af5',dead:'#e0705f'};
function page({answers={},hybrid=false,cesium=true}={}){
  const host=new FakeElement('div'),asked=[],timers=[],loads=[];
  const fetch=async(path,options={})=>{
    const request={path,method:options.method??'GET',body:options.body?JSON.parse(options.body):undefined};asked.push(request);
    const answer=answers[`${request.method} ${path}`]??answers[path];
    const value=await (typeof answer==='function'?answer(request):answer);
    if(value instanceof Error)throw value;
    // `http` is the answer's status code; everything else is its body.
    const {http=200,...body}=value??{};
    return {ok:http<400,status:http,json:async()=>body};
  };
  const s=new SdcOperationsStudio({document:fakeDocument,window:cesium?{Cesium:{}}:{},host,hybrid,fetch,style:async()=>{},
    loadScene:async()=>{loads.push(1);return {OrbitScene:FakeScene,SATELLITE_COLOURS:COLOURS};},
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const run=async()=>{const timer=timers.shift();await timer.fn();await settle();return timer;};
  return {s,host,asked,timers,loads,run,settle};
}
const texts=node=>[...node.walk()].filter(n=>!n.children.length&&n.textContent).map(n=>n.textContent);
const satelliteButtons=s=>s.live.fleet.children;
const writes=asked=>asked.filter(request=>request.method!=='GET').map(request=>[request.method,request.path,request.body]);

test('importing and constructing do nothing; the page reads once a second while it is up and stops when it is left',async()=>{
  const {s,host,asked,timers,loads,run,settle}=page({answers:{'/api/sdc':status()}});
  await settle();
  assert.deepEqual([asked.length,timers.length,loads.length,host.children.length],[0,0,0,0]);
  assert.equal(await s.start(),s);
  assert.equal(typeof s.firstView?.then,'function','keep the globe covered while its scene opens');
  assert.equal(host.children.length,1);assert.equal(s.root.className,'vs-root so-root');
  assert.deepEqual([timers.length,timers[0].ms],[1,0]);
  await run();
  assert.deepEqual(asked.map(request=>[request.method,request.path]),[['GET','/api/sdc']]);
  assert.deepEqual([timers.length,timers[0].ms],[1,1000]);
  await run();assert.equal(asked.length,2);
  s.deactivate();s.deactivate();
  assert.equal(timers.length,0);await settle();assert.equal(asked.length,2,'left, it asks nothing');
  s.activate();assert.deepEqual([timers.length,timers[0].ms],[1,0],'coming back reads again');
  s.activate();assert.equal(timers.length,1,'a theme toggle calls it again and nothing doubles');
  s.destroy();assert.deepEqual([host.children.length,timers.length,s.root],[0,0,null]);
});

test('a hidden page asks nothing until it is seen again',async()=>{
  const listeners={},document={...fakeDocument,hidden:false,addEventListener:(name,fn)=>{listeners[name]=fn;},removeEventListener:name=>{delete listeners[name];}};
  const {s,asked,timers,run}=page({answers:{'/api/sdc':status()}});
  s.document=document;
  await s.start();await run();
  document.hidden=true;await run();
  assert.deepEqual([asked.length,timers.length],[1,0],'hidden, the next reading is not made and none is planned');
  document.hidden=false;listeners.visibilitychange();
  assert.equal(timers[0].ms,0);
  s.deactivate();assert.equal(listeners.visibilitychange,undefined);
});

test('the sections carry the names of the reference diagrams',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status()},hybrid:true});
  await s.start();await run();
  // The floating panels' own titles (H2, shell/scene_panels.js) name the sections; inside them H3 and H4.
  const headings=[...s.root.walk()].filter(node=>['H2','H3','H4'].includes(node.tagName)).map(node=>node._text);
  for(const name of ['시뮬레이션 실행','실행 구성','실행 대상 연결','통합 상태','장애 주입','이벤트 기록','시나리오 진행','고장 계획','임무 현황','대표 임무','현재 실행 판정',
    '요구사항 판정','성능 산출','시험 기록'])
    assert.ok(headings.includes(name),name);
  const labels=[s.root,...s.root.walk()].map(node=>node.getAttribute('aria-label')).filter(Boolean);
  for(const name of ['하이브리드 운용','운용 시각화','출처 구분','시간 제어','모사 시각','상태 연동','결과 분석','통합 상태','실행 구성'])assert.ok(labels.includes(name),name);
  const facts=[...s.root.walk()].filter(node=>node.tagName==='DT').slice(0,6);
  assert.deepEqual(facts.map(node=>node.textContent),['시나리오','상황','고장 계획','위성군 구성','모델 연결','입출력 매핑']);
  assert.deepEqual(facts.map(node=>node.parent.hidden===true),[false,true,true,false,false,false],'a situation and a fault plan only for a scenario');
  assert.equal(page().s.hybrid,false);
  const plain=page({answers:{'/api/sdc':status()}});await plain.s.start();
  assert.equal(plain.s.root.getAttribute('aria-label'),'통합 운용 시뮬레이션');
  s.destroy();plain.s.destroy();
});

test('the run strip shows the state, the simulated time and how far the run has come',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status()}});
  await s.start();
  assert.equal(s.live.runState.textContent,'확인 중');assert.equal(s.live.time.textContent,'—');assert.equal(s.live.toggle.disabled,true);
  await run();
  const live=s.live;
  assert.equal(s.root.dataset.run,'running');
  assert.deepEqual([live.runState.textContent,live.time.textContent,live.utc.textContent,live.progress.textContent],
    ['실행 중','T+00:12:30','2026-11-20 00:12:30 UTC','3.5 %, 전체 06:00:00']);
  assert.equal(live.barFill.style.transform,'scaleX(0.0347)');assert.equal(live.bar.getAttribute('aria-valuenow'),'3.5');
  assert.deepEqual([live.toggle.textContent,live.toggle.disabled,live.step.disabled,live.reset.textContent],['일시정지',false,true,'초기화']);
  assert.deepEqual(live.speed.children.map(option=>[option.value,option.textContent]),[['1','1×'],['10','10×'],['60','60×'],['300','300×'],['1200','1200×']]);
  assert.equal(live.speed.value,'300');assert.equal(live.speedBox.hidden,false);assert.equal(live.realtime.hidden,true);
  const record=s.root.querySelector('a');
  assert.deepEqual([record.textContent,record.getAttribute('href'),record.getAttribute('download')],['시험 기록 내려받기','/api/sdc/record','']);
  s.destroy();
});

test('with a target bound the run keeps real time: the speed choice gives way to saying so',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status({run:{realtime:true,speed:1},bindings:[binding('SAT-02')]})},hybrid:true});
  await s.start();await run();
  assert.equal(s.live.speedBox.hidden,true);assert.equal(s.live.realtime.hidden,false);assert.equal(s.live.realtime.textContent,'실시간 동기화 1×');
  s.destroy();
});

test('start, pause, one step and the speed are asked of the server and shown from its answer',async()=>{
  let current=ready();
  const answers={'/api/sdc':()=>current,
    'POST /api/sdc/run/start':()=>(current=status({run:{state:'running',sim_time_s:0,sequence:0}})),
    'POST /api/sdc/run/pause':()=>(current=status({run:{state:'paused'}})),
    'POST /api/sdc/run/step':()=>(current=status({run:{state:'paused',sim_time_s:755,sequence:151}})),
    'POST /api/sdc/run/speed':request=>(current={...current,run:{...current.run,speed:request.body.value}})};
  const {s,asked,timers,run}=page({answers});
  await s.start();await run();
  assert.equal(s.live.toggle.textContent,'시작');
  await s.live.toggle.onclick();
  assert.equal(s.live.runState.textContent,'실행 중');assert.equal(s.live.toggle.textContent,'일시정지');
  assert.equal(timers[0].ms,250,'and it reads again soon after');
  await s.live.toggle.onclick();
  assert.equal(s.live.runState.textContent,'일시정지');assert.equal(s.live.step.disabled,false);
  await s.live.step.onclick();
  assert.equal(s.live.time.textContent,'T+00:12:35');
  s.live.speed.value='1200';await s.live.speed.onchange();
  assert.equal(s.live.speed.value,'1200');
  assert.deepEqual(writes(asked),[['POST','/api/sdc/run/start',undefined],['POST','/api/sdc/run/pause',undefined],['POST','/api/sdc/run/step',{value:1}],
    ['POST','/api/sdc/run/speed',{value:1200}]]);
  s.destroy();
});

test('while a request is out the buttons wait, and they come back whether it worked or not',async()=>{
  let release;
  const {s,asked,run,settle}=page({answers:{'/api/sdc':status({run:{state:'paused'}}),'POST /api/sdc/run/start':()=>new Promise(resolve=>{release=resolve;})}});
  await s.start();await run();
  const controls=[s.live.toggle,s.live.step,s.live.reset,s.live.speed,s.faultButton];
  assert.ok(controls.every(control=>!control.disabled));
  const asking=s.live.toggle.onclick();await settle();
  assert.ok(controls.every(control=>control.disabled),'all of them wait');
  await s.live.step.onclick();
  assert.equal(writes(asked).length,1,'and a second request is not sent on top of the first');
  release({http:400,error:'끝난 실행입니다. 초기화한 뒤 시작하세요.'});await asking;
  assert.ok(controls.every(control=>!control.disabled),'back after a refusal');
  assert.equal(s.live.notice.textContent,'끝난 실행입니다. 초기화한 뒤 시작하세요.','in the server\'s words');
  assert.equal(s.live.runState.textContent,'일시정지','and nothing is shown that the server did not say');
  s.destroy();
  const down=page({answers:{'/api/sdc':status({run:{state:'paused'}}),'POST /api/sdc/run/start':new Error('offline')}});
  await down.s.start();await down.run();
  await down.s.live.toggle.onclick();
  assert.equal(down.s.live.notice.textContent,'서버 응답 없음');assert.equal(down.s.live.toggle.disabled,false);
  await down.s.live.step.onclick();
  assert.equal(writes(down.asked).at(-1)[1],'/api/sdc/run/step');
  down.s.destroy();
});

test('a speed the server refused is not left showing',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status(),'POST /api/sdc/run/speed':{http:400,error:'배속: (1, 10, 60, 300, 1200) 가운데 하나여야 합니다.'}}});
  await s.start();await run();
  s.live.speed.value='1200';await s.live.speed.onchange();
  assert.equal(s.live.speed.value,'300');assert.match(s.live.notice.textContent,/배속/);
  s.destroy();
});

test('starting over a run that has moved is asked twice; one that has not moved goes at once',async()=>{
  let current=status({run:{state:'paused'}});
  const {s,asked,run}=page({answers:{'/api/sdc':()=>current,'POST /api/sdc/run/reset':()=>(current=ready())}});
  await s.start();await run();
  await s.live.reset.onclick();
  assert.equal(writes(asked).length,0);assert.equal(s.live.reset.textContent,'다시 눌러 초기화');assert.equal(s.live.reset.dataset.armed,'true');
  for(let reading=0;reading<4;reading++)await run();
  assert.equal(s.live.reset.textContent,'초기화','left alone, it stands down');
  await s.live.reset.onclick();await s.live.reset.onclick();
  assert.deepEqual(writes(asked),[['POST','/api/sdc/run/reset',undefined]]);
  assert.equal(s.live.runState.textContent,'준비');assert.equal(s.live.reset.textContent,'초기화');
  await s.live.reset.onclick();
  assert.equal(writes(asked).length,2,'nothing to lose, nothing to confirm');
  s.destroy();
});

test('the left panel tells the configuration and lists every satellite in rows that stay put',async()=>{
  let current=status();
  const {s,run}=page({answers:{'/api/sdc':()=>current}});
  await s.start();await run();
  const live=s.live;
  assert.deepEqual([live.scenarioName.textContent,live.scenarioId.textContent,live.constellation.textContent,live.mapping.textContent],
    ['기준 시나리오','SDC-BASELINE','3기, 1면 × 3, 550 km, 53°','모사 3, EM 0, SW 0']);
  assert.deepEqual(live.seats.children.map(seat=>[seat.textContent,seat.dataset.standin]),
    [['위성기준 모사','true'],['통신기준 모사','true'],['임무 수행기준 모사','true'],['자원기준 모사','true'],['관측기준 모사','true']]);
  assert.equal(live.fleetCount.textContent,'3기');
  const rows=satelliteButtons(s);
  assert.deepEqual(rows.map(row=>texts(row)),[['SAT-01','모사','80%','0/4000','대기','0/0'],['SAT-02','모사','9%','1350/4000','분석','2/5'],['SAT-03','모사','80%','0/4000','대기','0/0']]);
  assert.ok(rows.every(row=>row.tagName==='BUTTON'&&row.getAttribute('aria-label')),'the whole row is the control and says what it is');
  assert.equal(rows[1].querySelector('.so-dot').dataset.look,'sim');
  // A new reading changes the figures in place: the row a person is on is not taken away.
  current=status({satellites:[satellite('SAT-01',{battery_pct:79.2,alive:false}),satellite('SAT-02',{source:'em'}),satellite('SAT-03')]});
  await run();
  assert.equal(satelliteButtons(s)[0],rows[0]);
  assert.deepEqual(texts(rows[0]).slice(0,3),['SAT-01','장애','79%']);assert.equal(rows[0].dataset.alive,'false');
  assert.deepEqual([texts(rows[1])[1],rows[1].querySelector('.so-dot').dataset.look],['EM','em']);
  current=status({satellites:[satellite('SAT-01')]});await run();
  assert.equal(satelliteButtons(s).length,1);
  s.destroy();
});

test('a satellite is chosen from the list or on the globe, and the scene is told',async()=>{
  FakeScene.made.length=0;
  const {s,loads,run,settle}=page({answers:{'/api/sdc':status()}});
  await s.start();await settle();
  assert.equal(loads.length,1);
  const scene=FakeScene.made[0];
  assert.equal(scene.container,s.sceneBox);assert.equal(scene.options.creditContainer,s.creditBox);assert.equal(scene.shown,1);
  await run();
  assert.equal(scene.frames.length,1);
  assert.deepEqual(Object.keys(scene.frames[0]),['utc','satellites','links','stations','targets','rings']);
  assert.equal(scene.frames[0].utc,'2026-11-20T00:12:30Z');assert.equal(scene.frames[0].satellites.length,3);
  await run();assert.equal(scene.frames.length,2,'every reading is drawn');
  assert.equal(s.live.detailEmpty.hidden,false);assert.equal(s.live.detailBody.hidden,true);
  satelliteButtons(s)[1].click();
  assert.deepEqual([s.selected,scene.selected],['SAT-02','SAT-02']);
  assert.deepEqual(satelliteButtons(s).map(row=>row.getAttribute('aria-pressed')),['false','true','false']);
  assert.equal(s.live.detailBody.hidden,false);assert.equal(s.live.detailName.textContent,'SAT-02');
  const brought=[];satelliteButtons(s)[2].scrollIntoView=how=>brought.push(how);
  scene.options.onPick('SAT-03');
  assert.deepEqual([s.selected,scene.selected,s.live.detailName.textContent],['SAT-03','SAT-03','SAT-03']);
  assert.deepEqual(brought,[{block:'nearest'}],'its row is brought into sight, and the list moved no further than that');
  for(const miss of [null,'GS-DAEJEON','TG-KOREA','SAT-99']){scene.options.onPick(miss);assert.equal(s.selected,'SAT-03',String(miss));}
  satelliteButtons(s)[2].click();
  assert.deepEqual([s.selected,scene.selected,s.live.detailEmpty.hidden],[null,null,false],'pressed again, it is let go');
  s.homeButton.click();assert.equal(scene.homes,1);
  s.destroy();
});

test('the legend names who runs a satellite, in the scene\'s own colours',async()=>{
  let release;const {s,settle}=page({answers:{'/api/sdc':status()}});
  s.loadScene=()=>new Promise(resolve=>{release=resolve;});
  await s.start();
  assert.deepEqual(s.live.legend.children.map(item=>item.textContent),['모사','EM','SW','장애']);
  assert.equal(s.root.style['--so-em'],undefined,'before the scene is loaded no colour is claimed');
  release({OrbitScene:FakeScene,SATELLITE_COLOURS:COLOURS});await settle();
  assert.deepEqual(['sim','em','sw','dead'].map(id=>s.root.style[`--so-${id}`]),Object.values(COLOURS));
  assert.deepEqual(s.live.legend.children.map(item=>item.children[0].dataset.look),['sim','em','sw','dead']);
  for(const id of ['sim','em','sw','dead'])assert.match(css,new RegExp(`\\.so-dot\\[data-look=${id}\\]\\{background:var\\(--so-${id},`));
  s.destroy();
});

test('the scene is opened only while the page is up, and given back when it is left',async()=>{
  FakeScene.made.length=0;
  const {s,loads,run,settle}=page({answers:{'/api/sdc':status()}});
  await s.start();await settle();await run();
  const first=FakeScene.made[0];
  assert.equal(s.live.sceneState.textContent,'');assert.equal(s.homeButton.hidden,false);
  s.deactivate();
  assert.deepEqual([first.closed,s.scene],[1,null]);
  s.activate();await settle();
  assert.equal(FakeScene.made.length,2,'coming back opens a new one');assert.equal(loads.length,2);
  assert.equal(FakeScene.made[1].frames.length,1,'and it is drawn at once from the last reading');
  s.destroy();assert.equal(FakeScene.made[1].closed,1);
  // Left while the scene's code was still loading: nothing is opened afterwards.
  let release;const late=page({answers:{'/api/sdc':status()}});
  late.s.loadScene=()=>new Promise(resolve=>{release=resolve;});
  await late.s.start();late.s.deactivate();
  release({OrbitScene:FakeScene,SATELLITE_COLOURS:COLOURS});await late.settle();
  assert.equal(FakeScene.made.length,2);assert.equal(late.s.scene,null);
  // Without the engine the console still works and says what is missing.
  const bare=page({answers:{'/api/sdc':status()},cesium:false});
  await bare.s.start();await bare.run();
  assert.equal(bare.loads.length,0);assert.match(bare.s.live.sceneState.textContent,/지도 엔진/);assert.equal(bare.s.homeButton.hidden,true);
  assert.equal(await bare.s.firstView,false);
  assert.equal(bare.s.live.runState.textContent,'실행 중');
  bare.s.destroy();
  const broken=page({answers:{'/api/sdc':status()}});
  broken.s.loadScene=async()=>{throw new Error('404');};
  await broken.s.start();await broken.settle();
  assert.match(broken.s.live.sceneState.textContent,/열기 실패/);
  assert.equal(await broken.s.firstView,false);
  broken.s.destroy();
});

test('상태: the chosen satellite in detail, its links, and the line to its target when it has one',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status({satellites:[satellite('SAT-01'),satellite('SAT-02',{source:'em',sunlit:false,battery_pct:9.4,computing:true,compute_share:.42}),
    satellite('SAT-03')],bindings:[binding('SAT-02')]})}});
  await s.start();await run();
  assert.deepEqual(s.live.tabs.children.map(tab=>[tab.textContent,tab.getAttribute('role'),tab.getAttribute('aria-selected')]),
    [['상태','tab','true'],['임무','tab','false'],['결과 분석','tab','false']]);
  satelliteButtons(s)[1].click();
  const facts=s.live.detailFacts.children.map(node=>node.textContent);
  assert.deepEqual(facts.slice(0,10),['실행 주체','EM','상태','정상','위치','36.50°N 127.80°E, 550 km','일조','음영','배터리','9.4 %']);
  assert.ok(facts.includes('분석 중, 최근 점유 42 %'));
  assert.deepEqual(s.live.detailLinks.children.map(row=>row.children.map(cell=>cell.textContent)),[['SAT-01','위성 간','연결','14.3 ms','0.2 %'],
    ['SAT-03','위성 간','끊김','—','—'],['대전','지상','전송 중','3.8 ms','3.7 %']]);
  assert.deepEqual(s.live.detailLinks.querySelectorAll('.so-link-state').map(node=>node.dataset.state),['up','down','active']);
  assert.equal(s.live.detailBindingBox.hidden,false);
  const line=s.live.detailBinding.children.map(node=>node.textContent);
  for(const text of ['연결됨','EM-1, ops-sw 0.3','최근 12.0 ms, p95 18.0 ms','+3.2 ms','120 / 118 / 2','CPU 40 %, 메모리 512 MB, 41.0 °C','1.2 s 전'])assert.ok(line.includes(text),text);
  satelliteButtons(s)[0].click();
  assert.equal(s.live.detailBindingBox.hidden,true,'a simulated satellite has no such line');
  s.destroy();
});

test('임무: the counts, the commands of each operating function, the data and the transfers, and no design controls',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status()}});
  await s.start();await run();
  s.live.tabs.children[1].click();
  assert.deepEqual(Object.entries(s.live.panels).map(([id,panel])=>[id,panel.hidden]),[['state',true],['mission',false],['verification',true]]);
  assert.deepEqual(s.live.counts.children.map(tile=>tile.children.map(node=>node.textContent)),[['촬영','12'],['분석','9'],['선별','6'],['제외','3'],['지상 전달','4'],
    ['유실','1'],['분석 대기','3'],['전송 중','2'],['거절된 명령','5']]);
  assert.deepEqual(s.live.functions.children.map(tile=>tile.textContent),['임무 편성7','관측 분석9','저장 배치4','전송 제어6']);
  assert.deepEqual(s.live.data.children[1].children.map(cell=>cell.textContent),['D-00011','SAT-01','지상 전달','GS-DAEJEON']);
  assert.deepEqual(s.live.transfers.children.map(row=>row.children.map(cell=>cell.textContent)),[['D-00010','SAT-03 → SAT-01','복제','42.5 MB','전송 중'],
    ['D-00008','SAT-02 → GS-DAEJEON','이동','150.0 MB','대기']]);
  const panel=s.live.panels.mission;
  assert.deepEqual(texts(panel).filter(text=>text.includes('준비 중')),[],'nothing in it is said to be still to come');
  assert.equal(s.live.story.hidden,true,'자유 운용 tells no story');
  assert.deepEqual([...panel.walk()].filter(node=>['BUTTON','INPUT','SELECT','TEXTAREA','A'].includes(node.tagName)),[],'the mission is watched here, not designed');
  s.destroy();
  const empty=page({answers:{'/api/sdc':ready({})}});
  await empty.s.start();empty.s.state=status({data:[],transfers:[]});empty.s.showTab('mission');
  assert.deepEqual([empty.s.live.data.children[0].textContent,empty.s.live.transfers.children[0].textContent],['데이터 없음','전송 없음']);
  empty.s.destroy();
});

test('검증: the verdict, each requirement with its figure, threshold and samples, and the thresholds called examples once',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status()}});
  await s.start();await run();
  s.live.tabs.children[2].click();
  assert.deepEqual([s.live.verdict.textContent,s.live.verdict.dataset.status],['FAIL','FAIL']);
  assert.deepEqual(s.live.requirements.children.map(item=>[item.dataset.status,...texts(item)]),[
    ['FAIL','선별 데이터 지상 전달률','FAIL','87.5 %','기준 ≥ 90 %','표본 8'],['PASS','전달 지연 중앙값','PASS','12.5 min','기준 ≤ 30 min','표본 4'],
    ['INVALID','분석 대기 중앙값','판정 불가','—','기준 ≤ 10 min','표본 0'],['NA','실행 대상 응답 지연 p95','해당 없음','—','기준 ≤ 2,000 ms','표본 0']]);
  assert.deepEqual(s.live.requirements.querySelectorAll('.so-judged').map(node=>[node.dataset.status,node.getAttribute('title')]),
    [['FAIL','FAIL'],['PASS','PASS'],['INVALID','INVALID'],['NA','NA']]);
  assert.deepEqual(s.live.figures.children.map(row=>row.children.map(cell=>cell.textContent)),[['선별 데이터 지상 전달률','87.5 %','8'],['위성 간 링크 가용률','—','0']]);
  assert.deepEqual(s.live.evidence.children.map(node=>node.textContent).slice(0,8),['실행 ID','SDC-20261119T103012Z-61e1ee','모사 시각','T+00:12:30','이벤트','1,234건','전달 기한','30분']);
  assert.equal(texts(s.root).filter(text=>text.includes('예시')).join(),'기준값 예시');
  // Only a pass is drawn as one: the mark of a verdict is filled for PASS and FAIL alone.
  assert.match(css,/\.so-judged\[data-status=PASS\]\{color:var\(--adt-color-status-ok\)\}/);
  assert.doesNotMatch(css,/\.so-judged\[data-status=(INVALID|NA)\][^{]*\{[^}]*status-ok/);
  s.destroy();
  const unjudged=page({answers:{'/api/sdc':ready()}});
  await unjudged.s.start();unjudged.s.state=status({verification:{verdict:'INVALID',figures:[],requirements:[],evidence:null}});unjudged.s.showTab('verification');
  assert.deepEqual([unjudged.s.live.verdict.textContent,unjudged.s.live.verdict.dataset.status],['판정 불가','INVALID']);
  unjudged.s.destroy();
});

test('결과 분석: a representative mission is 완주 only when every check passed, with what it took, and the same input gives the same log',()=>{
  assert.deepEqual(MISSION_VERDICTS,{PASS:'완주',FAIL:'미완주',UNKNOWN:'판정 불가'});assert.deepEqual(LOG_VERDICTS,{PASS:'일치',FAIL:'불일치',UNKNOWN:'판정 불가'});
  const view=missionsView(missionsAnswer());
  assert.equal(view.model,'기준 모사: 원 궤도, 구형 지구, 4기 군집 규칙');
  assert.deepEqual(view.rows.map(row=>[row.id,row.no,row.name,row.status,row.label]),[['n2','정상 2','긴급 이벤트 우선','PASS','완주'],
    ['a1','비정상 1','위성 간 링크 단절','PASS','완주'],['a3','비정상 3','노드 장애','FAIL','미완주']]);
  assert.deepEqual(view.rows.map(row=>row.figures),[
    [['소요','41 s'],['저장량','612.5 MB'],['전송량','1,234.2 MB']],
    [['소요','95.5 s'],['복구','7 s'],['저장량','612.5 MB'],['전송량','1,234.2 MB']],
    [['소요','41 s'],['복구','72 s'],['저장량','612.5 MB'],['전송량','1,234.2 MB']]],'a recovery time only where there was something to recover from');
  assert.deepEqual(view.rows[2].checks.map(item=>[item.name,item.value,item.status,item.label]),[['사본 2개 회복','사본 2개','PASS','PASS'],
    ['장애에서 재구성까지 60 s 이내 (목표)','72 s','FAIL','FAIL'],['작업 중단 없음','유실 0건','PASS','PASS']]);
  assert.equal(view.rows[0].record,'기록 해시 ab12cd34ef56');
  assert.deepEqual(view.log,{status:'PASS',label:'일치',count:'3/3종',detail:'2회 실행, 이벤트 기록 해시 대조'});
  const differs=missionsAnswer();differs.missions[1].same_log=false;
  assert.deepEqual(Object.values(missionsView(differs).log).slice(0,3),['FAIL','불일치','2/3종']);
  // What the server did not judge is never shown as a pass.
  const unsaid=missionsAnswer();delete unsaid.missions[0].passed;delete unsaid.missions[0].checks[0].passed;delete unsaid.missions[2].same_log;
  const told=missionsView(unsaid);
  assert.deepEqual([told.rows[0].status,told.rows[0].label,told.rows[0].checks[0].label,told.log.status],['UNKNOWN','판정 불가','판정 불가','UNKNOWN']);
  const blank=missionsAnswer();blank.missions[0].duration_s=undefined;blank.missions[1].recovery_s=null;
  assert.deepEqual([missionsView(blank).rows[0].figures[0],missionsView(blank).rows[1].figures[1]],[['소요','—'],['복구','—']],'not known is not 0');
  for(const nothing of [null,{},{missions:'x'}])assert.deepEqual([missionsView(nothing).rows,missionsView(nothing).log.status,missionsView(nothing).log.count],[[],'UNKNOWN','—']);
});

test('결과 분석: the missions are asked for once the tab is seen, kept, and asked again only after an answer that did not come',async()=>{
  let release;
  const {s,asked,run,settle}=page({answers:{'/api/sdc':status(),'/api/sdc/missions':()=>new Promise(resolve=>{release=resolve;})}});
  const missionCalls=list=>list.filter(request=>request.path==='/api/sdc/missions').length;
  await s.start();await run();
  assert.equal(missionCalls(asked),0,'not before the tab is seen');
  s.live.tabs.children[2].click();await settle();
  assert.equal(missionCalls(asked),1);
  assert.equal(s.live.missionsNote.textContent,'대표 임무 계산 중');assert.equal(s.live.missions.children.length,0);
  s.live.tabs.children[0].click();s.live.tabs.children[2].click();await settle();
  assert.equal(missionCalls(asked),1,'one question at a time');
  release(missionsAnswer());await settle();
  assert.equal(s.live.missionsNote.hidden,true);
  const items=s.live.missions.children;
  assert.equal(items.length,4);
  assert.deepEqual(texts(items[0]).slice(0,12),['정상 2','긴급 이벤트 우선','완주','소요','41 s','저장량','612.5 MB','전송량','1,234.2 MB',
    '경보가 일반 데이터보다 먼저 도착','경보 1번째, 일반 2~4번째','PASS']);
  assert.deepEqual(items.map(item=>item.dataset.status),['PASS','PASS','FAIL','PASS']);
  assert.deepEqual(texts(items[3]),['같은 입력 같은 로그','일치','3/3종','2회 실행, 이벤트 기록 해시 대조']);
  assert.deepEqual(items[2].querySelectorAll('.so-check').map(item=>item.dataset.status),['PASS','FAIL','PASS']);
  assert.equal(items[0].getAttribute('title'),'기록 해시 ab12cd34ef56');
  assert.equal(s.live.missionsTag.getAttribute('title'),'기준 모사: 원 궤도, 구형 지구, 4기 군집 규칙');
  assert.equal(texts(s.live.panels.verification).filter(text=>text==='모사값').length,1,'said once, beside the heading');
  await run();assert.equal(s.live.missions.children[0],items[0],'a reading of the run does not redraw them');
  s.deactivate();s.activate();await settle();
  assert.equal(missionCalls(asked),1,'kept: they are the same for every run');
  s.destroy();
  // A server older than this page has no such answer; a failure is told and asked again when the tab is seen again.
  const old=page({answers:{'/api/sdc':status(),'/api/sdc/missions':{http:404,detail:'Not Found'}}});
  await old.s.start();await old.run();
  old.s.showTab('verification');await old.settle();
  assert.equal(old.s.live.missionsNote.textContent,'서버 재시작 필요');assert.equal(old.s.live.missions.children.length,0);
  old.s.showTab('state');old.s.showTab('verification');await old.settle();
  assert.equal(missionCalls(old.asked),2);
  old.s.destroy();
  const down=page({answers:{'/api/sdc':status(),'/api/sdc/missions':new Error('offline')}});
  await down.s.start();await down.run();down.s.showTab('verification');await down.settle();
  assert.equal(down.s.live.missionsNote.textContent,'서버 응답 없음');
  down.s.destroy();
  const none=page({answers:{'/api/sdc':status(),'/api/sdc/missions':{missions:[]}}});
  await none.s.start();await none.run();none.s.showTab('verification');await none.settle();
  assert.equal(none.s.live.missionsNote.textContent,'대표 임무 없음');
  none.s.destroy();
});

test('결과 분석 at the satellite home opens the panel that holds it, on that tab',async()=>{
  const {s,asked,run,settle}=page({answers:{'/api/sdc':status(),'/api/sdc/missions':missionsAnswer()}});
  await s.start();await run();
  s.panels.set('satellite',false);
  s.showResults();await settle();
  assert.deepEqual([s.panels.isOpen('satellite'),s.tab,s.live.panels.verification.hidden],[true,'verification',false]);
  assert.equal(asked.filter(request=>request.path==='/api/sdc/missions').length,1);
  assert.equal(s.live.missions.children.length,4);
  s.destroy();
});

test('시나리오: the run keeps its one line in the bar; the panels\' names, then the scenario\'s name give way first',()=>{
  // 2026-12-20: from 1280 to 1680 px the panels' names took 320 px the line did not have, and the bar folded into its menu.
  const names=css.match(/@container studio-bar \(max-width:(\d+)px\)\{\s*\.studio-shell__bar>\.studio-shell__tools>\.studio-shell__slot:has\(>\.so-run__end\) \.adt-float-toggle__label\{display:none\}/);
  assert.ok(names,'the names hide in the run\'s own slot, not in the menu a folded bar opens');
  assert.ok(Number(names[1])>=1500,'wide enough for the longest line with the names');
  assert.match(css,/\.so-run__pick\{[^}]*flex:0 999 auto;min-width:72px\}/,'the name gives way before the progress words');
  // The longest progress words, "100.0 %, total 06:00:00", are 110 px.
  const narrow=css.match(/@container studio-bar \(max-width:1180px\)\{[^}]*\}\.so-run__progress\{width:(\d+)px\}\}/);
  assert.ok(narrow&&Number(narrow[1])>=112,'the progress words are not cut on a narrower bar');
});

test('시나리오: chosen beside the title and started over from at once; its story is told under 임무, its cluster brought into view',async()=>{
  const free=status({scenarios:SCENARIOS,scenario_run:null});
  const chosen=scenarioStatus({},{state:'ready',sim_time_s:0,sequence:0});
  let current=free,release=null;
  const {s,asked,run,settle}=page({answers:{'/api/sdc':()=>current,
    'PUT /api/sdc/scenario':request=>new Promise(resolve=>{release=()=>resolve(current=request.body.id?chosen:free);})}});
  await s.start();await run();
  const pick=s.live.scenarioPick,scene=FakeScene.made.at(-1);
  assert.equal(s.live.scenarioBox.hidden,false);
  assert.deepEqual(pick.children.map(option=>[option.value,option.textContent]),[['','자유 운용'],['n1','정상 1 기본 흐름'],['n2','정상 2 긴급 이벤트 우선'],
    ['a1','비정상 1 위성 간 링크 단절'],['a3','비정상 3 노드 장애']]);
  assert.deepEqual([pick.value,s.live.story.hidden,s.live.scenarioName.textContent],['',true,'자유 운용']);
  assert.deepEqual([scene.rests,scene.homes],[[],0],'자유 운용 opens on the whole Earth as it always has');
  pick.value='a1';const asking=s.choose(pick.value);await settle();
  assert.deepEqual(writes(asked),[['PUT','/api/sdc/scenario',{id:'a1'}]]);
  assert.equal(pick.disabled,true,'one request at a time');
  release();await asking;await settle();
  assert.deepEqual([pick.value,pick.disabled],['a1',false]);
  assert.deepEqual([s.panels.isOpen('satellite'),s.tab,s.live.panels.mission.hidden,s.live.story.hidden],[true,'mission',false,false],'its story is shown at once');
  const row=s.live.storyRow.children[0];
  assert.deepEqual(texts(row),['비정상 1','위성 간 링크 단절','시작 전','소요','—','복구','—','저장량','150 MB','전송량','0 MB',
    '원본 손실 없음','원본 위성 A 보관, 손실 0건','PASS','우회 전송 30 s 이내 (목표)','미도착','대기','해시 일치','지상 미전달','대기']);
  assert.deepEqual(row.querySelectorAll('.so-check').map(item=>item.dataset.status),['PASS','WAIT','WAIT']);
  assert.deepEqual(s.live.storyFacts.children.map(node=>node.textContent),['상황','위성 A가 B로 데이터를 보내는 중']);
  assert.deepEqual(s.live.storyPlan.children.map(item=>item.children.map(cell=>cell.children.length?texts(cell):cell.textContent)),[['T+00:00:03',['링크 단절','SAT-A ↔ SAT-B','300 s'],'예정']]);
  assert.deepEqual([s.live.scenarioName.textContent,s.live.scenarioId.textContent,s.live.situationFact.hidden,s.live.planFact.hidden,texts(s.live.plan)],
    ['비정상 1 위성 간 링크 단절','ISDC-A1',false,false,['T+00:00:03','링크 단절','SAT-A ↔ SAT-B','300 s']]);
  assert.equal(scene.rests.length,1);assert.ok(Number.isFinite(scene.rests[0]?.height),'the cluster, from the satellites where they are');
  assert.equal(scene.homes,1,'brought into view at once, not flown to');
  await run();
  assert.deepEqual([scene.rests.length,scene.homes],[1,1],'another reading of the same scenario leaves the camera where it is');
  current=scenarioStatus({state:'passed',told_s:29,duration_s:26,recovery_s:14,plan:[{at_s:3,kind:'link',target:'SAT-A|SAT-B',duration_s:300,done:true}],
    checks:[told('원본 손실 없음',true,'원본 위성 A 보관, 손실 0건','pass')]},{state:'finished',sim_time_s:29,duration_s:29});
  await run();
  assert.deepEqual([s.live.storyRow.children[0].dataset.status,texts(s.live.storyRow.children[0])[2],texts(s.live.storyPlan)[texts(s.live.storyPlan).length-1]],
    ['PASS','완주','완료']);
  pick.value='';const back=s.choose('');await settle();release();await back;await settle();
  assert.deepEqual(writes(asked).at(-1),['PUT','/api/sdc/scenario',{id:null}]);
  assert.deepEqual([scene.rests.at(-1),scene.homes,s.live.story.hidden,s.live.scenarioName.textContent],[null,2,true,'자유 운용'],'the whole Earth again');
  s.destroy();
  // A server older than the scenarios offers none, and the bar holds no choice.
  const old=page({answers:{'/api/sdc':status()}});
  await old.s.start();await old.run();
  assert.deepEqual([old.s.live.scenarioBox.hidden,old.s.live.story.hidden,old.s.live.scenarioName.textContent],[true,true,'기준 시나리오']);
  old.s.destroy();
});

test('the tabs answer the arrow keys',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status()}});
  await s.start();await run();
  const [first,second,third]=s.live.tabs.children;
  first.onkeydown({key:'ArrowRight'});assert.equal(s.tab,'mission');assert.deepEqual([first.tabIndex,second.tabIndex],[-1,0]);
  second.onkeydown({key:'ArrowRight'});third.onkeydown({key:'ArrowRight'});assert.equal(s.tab,'state');
  first.onkeydown({key:'ArrowLeft'});assert.equal(s.tab,'verification');
  third.onkeydown({key:'a'});assert.equal(s.tab,'verification');
  s.destroy();
});

test('a fault is injected at what was chosen, and an active one can be cleared',async()=>{
  let current=status();
  const answers={'/api/sdc':()=>current,
    'POST /api/sdc/faults':request=>(current=status({faults:[{id:'F-001',kind:request.body.kind,target:request.body.target,from_s:750,until_s:750+request.body.duration_s}]})),
    'DELETE /api/sdc/faults/F-001':()=>(current=status())};
  const {s,asked,run}=page({answers});
  await s.start();await run();
  assert.deepEqual(s.faultKinds.children.map(button=>[button.textContent,button.getAttribute('aria-pressed')]),[['위성','true'],['링크','false'],['지상국','false']]);
  assert.deepEqual(s.faultTarget.children.map(option=>option.value),['SAT-01','SAT-02','SAT-03']);assert.equal(s.faultTarget.value,'SAT-01');
  satelliteButtons(s)[2].click();
  assert.equal(s.faultTarget.value,'SAT-03','the chosen satellite is offered first');
  s.faultKinds.children[1].click();
  assert.deepEqual(s.faultTarget.children.map(option=>option.textContent),['SAT-01 ↔ SAT-02','SAT-02 ↔ SAT-03','SAT-02 ↔ 대전']);
  s.faultTarget.value='SAT-02|GS-DAEJEON';s.faultTarget.onchange();
  await run();assert.equal(s.faultTarget.value,'SAT-02|GS-DAEJEON','a reading does not undo the choice');
  s.faultKinds.children[2].click();
  assert.deepEqual(s.faultTarget.children.map(option=>[option.value,option.textContent]),[['GS-DAEJEON','대전 (GS-DAEJEON)']]);
  s.faultKinds.children[0].click();assert.equal(s.faultTarget.value,'SAT-03');
  // A time the server would refuse is said here and not sent.
  s.faultDuration.value='0';await s.faultButton.onclick();
  assert.equal(writes(asked).length,0);assert.match(s.live.faultNotice.textContent,/1~86400초/);
  s.faultDuration.value='600';await s.faultButton.onclick();
  assert.deepEqual(writes(asked),[['POST','/api/sdc/faults',{kind:'node',target:'SAT-03',duration_s:600}]]);
  assert.equal(s.live.faultNotice.textContent,'');
  const chips=s.live.faults.children;
  assert.deepEqual(chips.map(chip=>texts(chip)),[['F-001, 위성 SAT-03, 남은 00:10:00','해제']]);
  await chips[0].children[1].onclick();
  assert.deepEqual(writes(asked).at(-1),['DELETE','/api/sdc/faults/F-001',undefined]);assert.equal(s.live.faults.children.length,0);
  s.destroy();
});

test('a fault the server refuses is told in its words, beside the fault controls',async()=>{
  const {s,run}=page({answers:{'/api/sdc':status(),'POST /api/sdc/faults':{http:400,error:'장애 대상이나 종류가 올바르지 않습니다.'},
    'DELETE /api/sdc/faults/F-009':{http:404,error:'그런 장애가 없습니다.'}}});
  await s.start();await run();
  await s.faultButton.onclick();
  assert.equal(s.live.faultNotice.textContent,'장애 대상이나 종류가 올바르지 않습니다.');assert.equal(s.live.notice.textContent,'');assert.equal(s.faultButton.disabled,false);
  await s.clearFault('F-009');
  assert.equal(s.live.faultNotice.textContent,'그런 장애가 없습니다.');
  s.destroy();
});

test('the event log is newest first, with the total the run has recorded',async()=>{
  let current=status();
  const {s,run}=page({answers:{'/api/sdc':()=>current}});
  await s.start();
  assert.deepEqual(s.live.events.children.map(row=>row.textContent),['이벤트 없음']);
  await run();
  assert.equal(s.live.eventTotal.textContent,'전체 1,234건');
  assert.deepEqual(s.live.events.children.slice(0,2).map(row=>row.children.map(cell=>cell.textContent)),[['T+00:12:25','지상 전달','D-00011, SAT-01 → GS-DAEJEON, 12.5 min'],
    ['T+00:12:20','명령 거절','SAT-02, send, no_link, EM']]);
  assert.equal(s.live.events.children[3].dataset.type,'fault.injected');
  const drawn=s.live.events.children[0];
  await run();assert.equal(s.live.events.children[0],drawn,'the same events are not drawn again');
  current=status({events:[{seq:1235,time_s:750,type:'data.lost',satellite:'SAT-01',data:'D-00013'},...status().events],event_total:1235});
  await run();
  assert.deepEqual(s.live.events.children[0].children.map(cell=>cell.textContent),['T+00:12:30','유실','SAT-01, D-00013']);
  s.destroy();
});

test('하이브리드: the chosen satellite is bound to an EM or a verification PC and let go, on this PC only',async()=>{
  let current=status();
  const bound=request=>(current=status({run:{realtime:true,speed:1},satellites:[satellite('SAT-01'),satellite('SAT-02',{source:request.body.kind}),satellite('SAT-03')],
    bindings:[binding('SAT-02',{...request.body,state:'connecting',name:null,software:null})]}));
  const {s,asked,run}=page({hybrid:true,answers:{'/api/sdc':()=>current,'PUT /api/sdc/targets/SAT-02':bound,'DELETE /api/sdc/targets/SAT-02':()=>(current=status())}});
  await s.start();await run();
  assert.equal(s.bindingBox.hidden,false);assert.equal(s.live.bindingFor.textContent,'위성 미선택');
  assert.deepEqual([s.bindButton.disabled,s.unbindButton.disabled,s.live.bindingsEmpty.hidden],[true,true,false]);
  assert.deepEqual(s.kindSeg.children.map(button=>[button.textContent,button.getAttribute('aria-pressed')]),[['EM','true'],['SW','false']]);
  assert.equal(s.portInput.value,'47001');
  await s.bind();
  assert.equal(s.live.bindingNotice.textContent,'위성 미선택');assert.equal(writes(asked).length,0);
  satelliteButtons(s)[1].click();
  assert.equal(s.live.bindingFor.textContent,'SAT-02');assert.deepEqual([s.bindButton.disabled,s.unbindButton.disabled],[false,true]);
  s.hostInput.value='8.8.8.8';await s.bindButton.onclick();
  assert.match(s.live.bindingNotice.textContent,/내부망/);assert.equal(writes(asked).length,0,'an address the server would refuse is not sent');
  s.kindSeg.children[1].click();s.hostInput.value='192.168.0.31';s.portInput.value='47002';
  await s.bindButton.onclick();
  assert.deepEqual(writes(asked),[['PUT','/api/sdc/targets/SAT-02',{kind:'sw',host:'192.168.0.31',port:47002}]]);
  assert.deepEqual(s.live.bindings.children.map(row=>texts(row)),[['SAT-02','SW','192.168.0.31:47002','연결 중']]);
  assert.equal(s.live.bindings.children[0].querySelector('.so-link-state').dataset.state,'connecting');
  assert.deepEqual([s.live.bindingsEmpty.hidden,s.unbindButton.disabled,s.live.realtime.hidden,texts(satelliteButtons(s)[1])[1]],[true,false,false,'SW']);
  // Choosing a satellite that has a target shows that target's address.
  satelliteButtons(s)[0].click();s.hostInput.value='10.0.0.9';
  s.live.bindings.children[0].click();
  assert.deepEqual([s.selected,s.hostInput.value,s.portInput.value,s.target.kind],['SAT-02','192.168.0.31','47002','sw']);
  await s.unbindButton.onclick();
  assert.deepEqual(writes(asked).at(-1),['DELETE','/api/sdc/targets/SAT-02',undefined]);
  assert.deepEqual([s.live.bindings.children.length,s.live.bindingsEmpty.hidden,s.live.realtime.hidden],[0,false,true]);
  s.destroy();
});

test('하이브리드: from another PC the server refuses, and the page says where it can be done',async()=>{
  const {s,run}=page({hybrid:true,answers:{'/api/sdc':status({bindings:[binding('SAT-02')]}),'PUT /api/sdc/targets/SAT-01':{http:403,error:'local_only'},
    'DELETE /api/sdc/targets/SAT-02':{http:403,error:'local_only'}}});
  await s.start();await run();
  satelliteButtons(s)[0].click();s.hostInput.value='192.168.0.21';
  await s.bindButton.onclick();
  assert.equal(s.live.bindingNotice.textContent,'이 PC에서만 설정 가능');assert.equal(s.bindButton.disabled,false);
  assert.equal(s.live.notice.textContent,'','it is said beside the binding, not as a fault of the run');
  satelliteButtons(s)[1].click();
  assert.equal(s.live.bindingNotice.textContent,'','and it does not follow the operator to the next satellite');
  await s.unbindButton.onclick();
  assert.equal(s.live.bindingNotice.textContent,'이 PC에서만 설정 가능');
  s.destroy();
});

test('without hybrid there are no binding controls; bindings that exist anyway are shown, read-only',async()=>{
  let current=status();
  const {s,asked,run}=page({answers:{'/api/sdc':()=>current}});
  await s.start();await run();
  assert.equal(s.bindingBox.hidden,true,'none: nothing is shown');
  assert.deepEqual([s.hostInput,s.portInput,s.bindButton,s.unbindButton,s.kindSeg],[undefined,undefined,undefined,undefined,undefined]);
  assert.deepEqual([...s.bindingBox.walk()].filter(node=>['INPUT','SELECT'].includes(node.tagName)),[]);
  current=status({run:{realtime:true,speed:1},satellites:[satellite('SAT-01'),satellite('SAT-02',{source:'em'}),satellite('SAT-03')],bindings:[binding('SAT-02')]});
  await run();
  assert.equal(s.bindingBox.hidden,false,'the state is not hidden');
  assert.deepEqual(s.live.bindings.children.map(row=>texts(row)),[['SAT-02','EM','192.168.0.21:47001','연결됨']]);
  assert.equal(s.live.bindingFor.textContent,'1개');assert.equal(s.live.realtime.hidden,false);
  s.live.bindings.children[0].click();
  assert.equal(s.selected,'SAT-02','its row still leads to the satellite');assert.equal(s.live.detailBindingBox.hidden,false);
  await s.bind();await s.unbind();
  assert.equal(writes(asked).length,0,'and nothing here can change it');
  s.destroy();
});

test('a server that stops answering is said so and the last reading stays; one that comes back is believed again',async()=>{
  let current=status();
  const {s,run}=page({answers:{'/api/sdc':()=>current}});
  await s.start();await run();
  current=new Error('down');await run();
  assert.deepEqual([s.root.dataset.run,s.live.runState.textContent,s.live.time.textContent],['error','서버 응답 없음','T+00:12:30']);
  assert.equal(satelliteButtons(s).length,3,'what was last known is still there');
  current={http:500,error:'boom'};await run();assert.equal(s.root.dataset.run,'error');
  current={unexpected:true};await run();assert.equal(s.root.dataset.run,'error','an answer that is not a status is not drawn');
  current=status({run:{state:'paused'}});await run();
  assert.deepEqual([s.root.dataset.run,s.live.runState.textContent],['paused','일시정지']);
  s.destroy();
});

test('an answer that comes late is dropped: after leaving, or behind a newer one',async()=>{
  let release;const late=page({answers:{'/api/sdc':()=>new Promise(resolve=>{release=resolve;})}});
  await late.s.start();
  const reading=late.timers.shift().fn();await late.settle();
  late.s.deactivate();release(status());await reading;
  assert.equal(late.s.state,null,'nothing is taken from it');assert.equal(late.timers.length,0,'and no further reading is planned');
  // A reading asked before an action answered is older than the action's answer.
  let slow;const order=page({answers:{'/api/sdc':()=>new Promise(resolve=>{slow=resolve;}),'POST /api/sdc/run/pause':status({run:{state:'paused',sim_time_s:900}})}});
  await order.s.start();
  order.s.state=status();order.s.paint();
  const stale=order.timers.shift().fn();await order.settle();
  await order.s.live.toggle.onclick();
  assert.equal(order.s.live.runState.textContent,'일시정지');
  slow(status({run:{state:'running',sim_time_s:880}}));await stale;
  assert.deepEqual([order.s.live.runState.textContent,order.s.live.time.textContent],['일시정지','T+00:15:00'],'the older reading does not undo it');
  // An action answered after leaving changes nothing and leaves no button waiting.
  let answer;const gone=page({answers:{'/api/sdc':status({run:{state:'paused'}}),'POST /api/sdc/run/start':()=>new Promise(resolve=>{answer=resolve;})}});
  await gone.s.start();await gone.run();
  const asking=gone.s.live.toggle.onclick();await gone.settle();
  gone.s.deactivate();answer(status());await asking;
  assert.equal(gone.s.state.run.state,'paused');assert.equal(gone.s.pending,false);assert.equal(gone.timers.length,0);
  gone.s.activate();assert.equal(gone.s.live.toggle.disabled,false);
  gone.s.destroy();
});

test('the page never rebuilds the run or injects a state: those belong to other pages',()=>{
  assert.doesNotMatch(source,/api\/sdc\/configuration|\/inject|orbit-design/);
  assert.deepEqual([...new Set([...source.matchAll(/method:'([A-Z]+)'/g)].map(match=>match[1]))].sort(),['DELETE','POST','PUT']);
  assert.match(source,/import\('\/visualization\/orbit_scene\.js'\)/,'the scene is loaded when wanted, not with the page');
  assert.doesNotMatch(source,/from '[^']*\/uam\//,'nothing of another domain is imported');
  assert.doesNotMatch(source,/localStorage|sessionStorage|setInterval/);
});

test('the stylesheet is the design system\'s tokens, with no motion of its own',()=>{
  assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i,'no colour of its own');
  assert.doesNotMatch(css,/animation|@keyframes|text-shadow|background-clip:text/);
  assert.doesNotMatch(css,/linear-gradient|radial-gradient/);
  const eased=css.indexOf('@media(prefers-reduced-motion:no-preference){'),end=css.indexOf('}\n}',eased);
  assert.ok(eased>0&&end>eased);
  assert.equal(css.slice(0,eased).includes('transition'),false);assert.equal(css.slice(end).includes('transition'),false,'it eases only where motion is wanted');
  for(const token of ['--adt-color-surface-float','--adt-radius-panel','--adt-radius-control','--adt-color-focus','--adt-blur'])assert.ok(css.includes(`var(${token})`),token);
  assert.match(css,/font-variant-numeric:tabular-nums/);
  assert.match(css,/\.so-sat:not\(|:is\(\.so-sat,\.so-bound\):not\(\.so-sat--head\):hover/,'a row answers the pointer');
  const used=new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match=>match[1]));
  const tokens=readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8');
  assert.deepEqual([...used].filter(token=>!tokens.includes(`${token}:`)),[],'every token it names exists');
});
