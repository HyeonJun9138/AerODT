// OrbitSim's orbit design page: what it works out from the run configuration and the
// analysis, what it asks of the server and when, and what it hands the 3D scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ORBITS} from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js';
import {CLUSTER,DEFAULT_HOURS,DESIGN_FIELDS,LAYOUTS,LINK_COLUMNS,LISTED_LINKS,MAX_SATELLITES,ORBIT_FIELDS,STATION_COLUMNS,TARGET_COLUMNS,accessRows,analysisRequest,
  applyRequest,errorText,figure,formValues,layoutOf,linkRows,networkFigures,orbitFigure,orbitFigures,orbitValues,placeRows,placesFrame,readDesign,replacedRun,
  restView,runState,satelliteCount,sceneFrame,STATION_FIELDS,stationValues,timeline}
  from '../../../solutions/satellite/orbit_design/ui/orbit_design_model.js';
import {OrbitDesignStudio} from '../../../solutions/satellite/orbit_design/ui/orbit_design_studio.js';
import {PATTERNS,editSpacing,missionFigures,spacing,template} from '../../../solutions/satellite/orbit_design/ui/constellation_layout.js';
import {MISSIONS,candidates,compare,evaluate,missionPlan,opportunity,planError,savedPlans,storePlans}
  from '../../../solutions/satellite/orbit_design/ui/mission_design.js';

const orbitDesignFiles=new URL('../../../solutions/satellite/orbit_design/ui/',import.meta.url);
const read=name=>readFileSync(new URL(name,orbitDesignFiles),'utf8');
const configuration=(patch={})=>({schema_version:1,scenario:{id:'SDC-BASELINE',name:'기준 시나리오',epoch_utc:'2026-11-20T00:00:00Z',duration_s:21600,step_s:5,seed:20261119},
  constellation:{altitude_km:550,inclination_deg:53,planes:3,per_plane:10,phasing:1,raan_spread_deg:360,raan_offset_deg:160},
  stations:[{id:'GS-DAEJEON',name:'대전',latitude_deg:36.37,longitude_deg:127.36,min_elevation_deg:10},{id:'GS-SVALBARD',name:'스발바르',latitude_deg:78.23,longitude_deg:15.39,min_elevation_deg:10}],
  targets:[{id:'TG-KOREA',name:'한반도',latitude_deg:36.5,longitude_deg:127.8,radius_km:450}],
  models:{satellite:'standin'},parameters:{communication:{isl_max_range_km:5500}},bindings:{},requirements:[{id:'REQ-01',compare:'>=',threshold:90}],...patch});
const result=(patch={})=>({schema_version:1,hours:24,sample_s:30,epoch_utc:'2026-11-20T00:00:00Z',model:'circular two-body with J2 node drift; spherical Earth; cylindrical shadow',
  constellation:{altitude_km:550,inclination_deg:53,planes:3,per_plane:10,phasing:1,raan_spread_deg:360,raan_offset_deg:160,satellites:30},
  orbit:{period_min:95.65,speed_km_s:7.585,revolutions_per_day:15.05,node_drift_deg_per_day:-4.489,shadow_pct:24.6,neighbour_range_km:4281.8},
  network:{isl_pairs:60,isl_availability_pct:50,ground_reach_pct:25,mean_hops_to_ground:2.5},
  stations:[{id:'GS-DAEJEON',name:'대전',latitude_deg:36.37,longitude_deg:127.36,min_elevation_deg:10,count:75,minutes_per_day:728,mean_minutes:9.7,max_gap_minutes:150,covered_pct:50.6,
    intervals:[[0,3960],[3990,4560]]},
  {id:'GS-SVALBARD',name:'스발바르',latitude_deg:78.23,longitude_deg:15.39,min_elevation_deg:10,count:0,minutes_per_day:0,mean_minutes:null,max_gap_minutes:1440,covered_pct:0,intervals:[]}],
  targets:[{id:'TG-KOREA',name:'한반도',latitude_deg:36.5,longitude_deg:127.8,radius_km:450,count:37,minutes_per_day:74,mean_minutes:2,max_gap_minutes:392,covered_pct:5.1,
    daylight_minutes_per_day:34.5,intervals:[[0,90],[570,810]]}],
  satellites:[{id:'SAT-01',plane:0,slot:0,position_ecef_m:[-1318991.4,6801422.2,0],latitude_deg:0,longitude_deg:100.9751},
    {id:'SAT-02',plane:0,slot:1,position_ecef_m:[1,2,3],latitude_deg:1,longitude_deg:2}],
  links:[{a:'SAT-01',b:'SAT-02',kind:'isl',available:true},{a:'SAT-01',b:'GS-DAEJEON',kind:'ground',available:true}],
  rings:[{plane:0,points:[[1,2,3],[4,5,6]]}],ground_track:[[0,100.975]],...patch});

// ---- the model
test('the form holds the limits the server checks, and starts as the run\'s own constellation over a day',()=>{
  assert.deepEqual(DESIGN_FIELDS.map(field=>[field.key,field.label,field.unit,field.min,field.max]),[['altitude_km','고도','km',300,2000],
    ['inclination_deg','경사각','°',0,180],['planes','궤도면 수','',1,60],['per_plane','면당 위성 수','',1,60],['phasing','위상 계수 F','',0,60],
    ['raan_spread_deg','승교점 분포','°',1,360],['raan_offset_deg','첫 궤도면 승교점 적경','°',0,360],['hours','분석 기간','시간',1,72]]);
  // The limits are the server's: each one is in the check every configuration goes through.
  const server=readFileSync(new URL('../../../solutions/satellite/mission_simulation/configuration.py',import.meta.url),'utf8');
  for(const line of ["_number(shell['altitude_km'], 300, 2000,","_number(shell['inclination_deg'], 0, 180,","not 1 <= shell[key] <= 60","_number(shell['phasing'], 0, 60,",
    "_number(shell['raan_spread_deg'], 1, 360,","_number(shell['raan_offset_deg'], 0, 360,",`MAX_SATELLITES = ${MAX_SATELLITES}`])assert.ok(server.includes(line),line);
  assert.match(readFileSync(new URL('../analysis.py',orbitDesignFiles),'utf8'),/not 1 <= hours <= 72/);
  assert.equal(DEFAULT_HOURS,24);
  assert.deepEqual(formValues(configuration()),{altitude_km:'550',inclination_deg:'53',planes:'3',per_plane:'10',phasing:'1',raan_spread_deg:'360',raan_offset_deg:'160',hours:'24'});
  assert.equal(formValues(null).altitude_km,'','nothing read is an empty input, not a zero');
});

test('the inputs become a design, or the first of them that cannot be used is named',()=>{
  const good=readDesign({...formValues(configuration()),inclination_deg:' 97.6 ',planes:'6',per_plane:'8.0',hours:'12'});
  assert.equal(good.valid,true);assert.equal(good.total,48);assert.equal(good.hours,12);assert.equal(good.message,'');
  assert.deepEqual(good.constellation,{altitude_km:550,inclination_deg:97.6,planes:6,per_plane:8,phasing:1,raan_spread_deg:360,raan_offset_deg:160});
  for(const [key,value,message] of [['altitude_km','299',/^고도: 300~2000 사이의 수/],['altitude_km','2001',/고도/],['inclination_deg','180.1',/경사각: 0~180/],
    ['planes','2.5',/궤도면 수: 1~60 사이의 정수/],['per_plane','0',/면당 위성 수/],['phasing','-1',/위상 계수 F/],['raan_spread_deg','0',/승교점 분포: 1~360/],
    ['raan_offset_deg','361',/첫 궤도면 승교점 적경/],['hours','73',/분석 기간: 1~72/],['hours','',/분석 기간/],['altitude_km','abc',/고도/]]){
    const bad=readDesign({...formValues(configuration()),[key]:value});
    assert.equal(bad.valid,false,`${key}=${value}`);assert.match(bad.message,message);assert.ok(bad.errors[key]);
    assert.equal(bad.constellation,null,'a design that cannot be used is not half a design');
  }
  for(const [key,value] of [['altitude_km','300'],['altitude_km','2000'],['inclination_deg','0'],['inclination_deg','180'],['phasing','0'],['hours','72'],['hours','1.5']])
    assert.equal(readDesign({...formValues(configuration()),[key]:value}).valid,true,`${key}=${value}`);
  const many=readDesign({...formValues(configuration()),planes:'11',per_plane:'11'});
  assert.equal(many.total,121);assert.equal(many.valid,false);assert.equal(many.message,'위성 수: 120기 이하');
  assert.equal(readDesign({...formValues(configuration()),planes:'10',per_plane:'12'}).valid,true,'120 is allowed');
  assert.equal(readDesign({...formValues(configuration()),planes:''}).total,null,'an unknown count is not zero');
});

test('the analysis is asked with the run\'s own stations, targets, start and parameters; applying keeps everything but the constellation',()=>{
  const held=configuration(),design=readDesign({...formValues(held),planes:'6',per_plane:'8'});
  const body=analysisRequest(held,design);
  assert.deepEqual(Object.keys(body),['constellation','stations','targets','scenario','parameters','hours']);
  assert.equal(body.constellation.planes,6);assert.equal(body.stations,held.stations);assert.equal(body.scenario.epoch_utc,'2026-11-20T00:00:00Z');assert.equal(body.hours,24);
  assert.equal('parameters' in analysisRequest({...held,parameters:undefined},design),false);
  const sent=applyRequest(configuration({bindings:{'SAT-01':{kind:'em',host:'10.0.0.5',port:9100}}}),design.constellation);
  assert.deepEqual(sent.constellation,design.constellation);
  assert.deepEqual({...sent,constellation:null},{...configuration({bindings:{'SAT-01':{kind:'em',host:'10.0.0.5',port:9100}}}),constellation:null},'nothing else is changed or left out');
  assert.equal(held.constellation.planes,3,'what was read is not written over');
});

test('a refusal is the server\'s own words, and a code is said in Korean',()=>{
  assert.equal(errorText({error:'위성 수는 120기 이하여야 합니다.'},400),'위성 수는 120기 이하여야 합니다.');
  assert.equal(errorText({error:'local_only'},403),'이 PC의 화면에서만 변경 가능');
  assert.equal(errorText({error:'same_origin_required'},403),'이 대시보드 화면에서만 요청 가능');
  assert.equal(errorText(null,500),'요청 처리 실패 (500)');
  assert.match(errorText({error:'모르는 항목: constellation.layout'},400),/서버를 새 버전/);
});

test('a run that has stepped is said to be replaced; one that has not is not',()=>{
  assert.equal(replacedRun({run:{sequence:0,sim_time_s:0,state:'ready'}}),null);
  assert.equal(replacedRun(null),null);
  assert.deepEqual(replacedRun({run:{sequence:1234,sim_time_s:6170,state:'paused'}}),{steps:'1,234',elapsed:'01:42:50',state:'일시정지'});
  assert.equal(replacedRun({run:{sequence:5,sim_time_s:25,state:'running'}}).state,'실행 중');
});

test('where the analysis stands is one word, and an earlier result is said to be earlier',()=>{
  assert.deepEqual(runState({loading:true}),{state:'loading',label:'실행 구성 읽는 중'});
  assert.deepEqual(runState({}),{state:'idle',label:'분석 전'});
  assert.deepEqual(runState({running:true,error:'x',result:{}}),{state:'running',label:'분석 중'});
  assert.deepEqual(runState({result:{}}),{state:'done',label:'분석 완료'});
  assert.deepEqual(runState({error:'x'}),{state:'failed',label:'분석 실패'});
  assert.deepEqual(runState({error:'x',result:{}}),{state:'failed',label:'분석 실패, 이전 결과'});
  assert.deepEqual(runState({invalid:true,result:{}}),{state:'invalid',label:'입력 확인, 이전 결과'});
});

test('figures are written with their units, and one that was not worked out is a dash, never zero',()=>{
  assert.deepEqual([figure(4281.8,1),figure(-4.489,3),figure(0,1),figure(-0.0001,3),figure(1234567),figure(null),figure(undefined,2),figure(NaN)],
    ['4,281.8','-4.489','0.0','0.000','1,234,567','—','—','—']);
  assert.deepEqual(orbitFigures(result()).map(item=>[item.label,item.value,item.unit]),[['주기','95.65','분'],['속도','7.585','km/s'],['하루 공전 수','15.05','회'],
    ['승교점 이동','-4.489','°/일'],['음영 비율','24.6','%'],['면 안 이웃 거리','4,281.8','km']]);
  assert.deepEqual(networkFigures(result()).map(item=>[item.label,item.value,item.unit]),[['위성 간 링크 수','60','개'],['위성 간 링크 가용률','50.0','%'],
    ['지상 도달 비율','25.0','%'],['지상까지 평균 홉','2.50','홉']]);
  // One satellite a plane has no neighbour; no link has no availability.
  const lone=result({orbit:{...result().orbit,neighbour_range_km:null},network:{isl_pairs:0,isl_availability_pct:null,ground_reach_pct:0,mean_hops_to_ground:null}});
  assert.deepEqual(orbitFigures(lone).at(-1),{key:'neighbour',label:'면 안 이웃 거리',value:'—',unit:''});
  assert.deepEqual(networkFigures(lone).map(item=>item.value),['0','—','0.0','—']);
  assert.ok(orbitFigures(null).every(item=>item.value==='—'&&item.unit===''));
});

test('each station and each target is one line of its table',()=>{
  assert.deepEqual(STATION_COLUMNS.map(column=>column.label),['지상국','접속 횟수','하루 접속','평균 접속','최대 공백','가시 비율']);
  assert.deepEqual(STATION_COLUMNS.slice(1).map(column=>column.unit),['회','분','분','분','%']);
  assert.deepEqual(TARGET_COLUMNS.map(column=>column.label),['관측 대상','통과 횟수','하루 통과','최대 재방문 간격','주간 통과']);
  assert.deepEqual(accessRows(result().stations,STATION_COLUMNS),[{id:'GS-DAEJEON',name:'대전',cells:['75','728.0','9.7','150.0','50.6']},
    {id:'GS-SVALBARD',name:'스발바르',cells:['0','0.0','—','1,440.0','0.0']}],'no contact has no mean length; its count is a real zero');
  assert.deepEqual(accessRows(result().targets,TARGET_COLUMNS),[{id:'TG-KOREA',name:'한반도',cells:['37','74.0','392.0','34.5']}]);
  assert.deepEqual(accessRows(undefined,STATION_COLUMNS),[]);
});

test('the places of the design are listed with where they are and their mask or radius',()=>{
  const rows=placeRows(configuration({targets:[{id:'TG-SOUTH',latitude_deg:-33.9,longitude_deg:-70.6,radius_km:1200}]}));
  assert.deepEqual(rows.stations[0],{id:'GS-DAEJEON',name:'대전',position:'36.37°N 127.36°E',extra:'앙각 10°'});
  assert.deepEqual(rows.targets[0],{id:'TG-SOUTH',name:'TG-SOUTH',position:'33.90°S 70.60°W',extra:'반경 1,200 km'});
  assert.deepEqual(placeRows(null),{stations:[],targets:[]});
});

test('the scene is handed the analysed constellation at its start, every satellite a simulated one',()=>{
  const frame=sceneFrame(result());
  assert.equal(frame.utc,'2026-11-20T00:00:00Z');
  assert.deepEqual(frame.satellites,[{id:'SAT-01',position_ecef_m:[-1318991.4,6801422.2,0],source:'sim'},{id:'SAT-02',position_ecef_m:[1,2,3],source:'sim'}]);
  assert.equal(frame.links.length,2);assert.equal(frame.rings.length,1);
  assert.deepEqual(frame.stations[0],{id:'GS-DAEJEON',name:'대전',latitude_deg:36.37,longitude_deg:127.36});
  assert.deepEqual(frame.targets,[{id:'TG-KOREA',name:'한반도',latitude_deg:36.5,longitude_deg:127.8,radius_km:450}]);
  const before=placesFrame(configuration());
  assert.deepEqual([before.utc,before.satellites,before.stations.length,before.targets[0].radius_km],['2026-11-20T00:00:00Z',[],2,450]);
});

test('the timeline is one row a station and a target, with an hour scale that stays readable',()=>{
  const chart=timeline(result());
  assert.equal(chart.span_s,86400);assert.equal(chart.period,'2026-11-20 00:00 UTC부터 24시간');
  assert.deepEqual(chart.ticks.map(tick=>tick.label),['0','2','4','6','8','10','12','14','16','18','20','22','24']);
  assert.deepEqual([chart.ticks[0].share,chart.ticks.at(-1).share,chart.ticks[1].at_s],[0,1,7200]);
  assert.deepEqual(chart.rows.map(row=>[row.id,row.kind,row.bars.length]),[['GS-DAEJEON','station',2],['GS-SVALBARD','station',0],['TG-KOREA','target',2]]);
  assert.deepEqual(chart.rows[0].bars[1],{start:3990,end:4560,brief:false,title:'대전 접속 01:06–01:16, 9.5분'});
  assert.equal(chart.rows[2].title,'한반도 통과 37회');
  // A pass too short to be a pixel wide is marked, so that it can be drawn where it would vanish.
  assert.deepEqual(chart.rows[2].bars.map(bar=>[bar.end-bar.start,bar.brief]),[[90,true],[240,false]]);
  assert.equal(timeline(result({hours:72})).rows[2].bars[1].brief,true,'what is short depends on the period drawn');
  // The server sends the first 200 contacts of a row: a row with more is said to be cut.
  assert.equal(chart.rows[0].truncated,true);assert.equal(chart.rows[1].truncated,false);assert.equal(chart.truncated,true);
  const whole=timeline(result({stations:[{id:'A',name:'A',count:1,intervals:[[0,60]]}],targets:[]}));
  assert.equal(whole.truncated,false);
  for(const [hours,labels] of [[1,2],[6,7],[12,13],[48,13],[72,13],[1.5,2]])assert.equal(timeline(result({hours})).ticks.length,labels,`${hours} h`);
  assert.equal(timeline(result({hours:72})).ticks.at(-1).label,'72');assert.equal(timeline(result({hours:1.5})).period,'2026-11-20 00:00 UTC부터 1.5시간');
  assert.equal(timeline(null),null);
});

test('every template has editable requirements; each blueprint makes a valid analysis request',()=>{
  for(const m of MISSIONS)assert.equal(planError(missionPlan(m,configuration()),configuration()),'');
  assert.deepEqual(PATTERNS.map(p=>p.id),['delta','polar','ring','cluster']);
  for(const {id} of PATTERNS){
    const shell=template(id);
    const design=readDesign(formValues({constellation:shell}),{layout:shell.layout,orbits:shell.orbits});
    assert.ok(design.valid,id);
    assert.equal(design.total,satelliteCount(shell));
    assert.deepEqual(analysisRequest(configuration(),design).constellation,shell);
  }
  assert.equal(template('unknown'),null);
});
test('spacing means the in-plane chord; Walker snaps to a feasible fleet without altering the original',()=>{
  const start=template('polar');
  const next=editSpacing(start,'distance',4200);
  assert.equal(start.per_plane,8);
  assert.equal(next.per_plane,10);
  assert.equal(spacing(next).angle,36);
  assert.equal(figure(spacing(next).distance,1),'4,312.7');
  assert.equal(spacing(next).planeGap,30);
  assert.equal(editSpacing(start,'planeGap',15).raan_spread_deg,90);
  assert.equal(editSpacing(start,'planeGap',100).raan_spread_deg,360);
  assert.equal(editSpacing(start,'count',99).per_plane,20);
  assert.equal(editSpacing(start,'planes',99).planes,15);
  assert.equal(editSpacing(start,'distance',2).per_plane,20);
  assert.equal(editSpacing(start,'distance',99999).per_plane,2);
  const solo=editSpacing(template('ring'),'count',1);
  assert.equal(spacing(solo).distance,null);assert.equal(spacing(solo).planeGap,null);
  assert.equal(spacing(editSpacing(solo,'distance',1)).count,60);
  assert.equal(editSpacing(solo,'tilt',220).inclination_deg,180);
  assert.equal(editSpacing(solo,'height',200).altitude_km,300);
  assert.equal(editSpacing(solo,'height',NaN),solo);
});
test('both pairs move across the angle boundary, preserving their leaders and imported custom orbits',()=>{
  const start=template('cluster');
  assert.equal(figure(spacing(start).distance,1),'528.1');
  const turned=editSpacing(start,'planeGap',15);
  assert.equal(spacing(turned).planeGap,15);
  assert.ok(turned.orbits[2].raan_deg<10);
  const moved=editSpacing(turned,'distance',250);
  assert.ok(Math.abs(spacing(moved).distance-250)<1e-7);
  for(const i of [0,2])assert.equal(moved.orbits[i].phase_deg,start.orbits[i].phase_deg);
  assert.deepEqual(start.orbits,CLUSTER);
  const custom=template('cluster');custom.orbits[1].phase_deg+=1;
  assert.equal(spacing(custom),null);assert.equal(editSpacing(custom,'distance',300),custom);
  assert.deepEqual(template('cluster').orbits,CLUSTER);
});
test('mission readouts use only the requested site and preserve zero, unknown, and missing results',()=>{
  assert.equal(missionFigures('ground',result(),'GS-SVALBARD')[0][1],0);
  assert.equal(missionFigures('observe',result(),'TG-KOREA')[1][1],392);
  assert.equal(missionFigures('relay',result())[1][1],50);
  assert.deepEqual(missionFigures('observe',result(),'GS-SVALBARD'),[]);
  assert.deepEqual(missionFigures('observe',result({targets:[]})),[]);
  assert.deepEqual(missionFigures('ground',null),[]);
  assert.equal(missionFigures('relay',result({network:{ground_reach_pct:null}}))[2][1],null);
});

test('mission ranking uses measured values, the chosen objective and fleet ceiling',()=>{
  const p=missionPlan(MISSIONS[0],configuration());
  p.criteria={revisit:120,passes:10};
  const candidate=(id,total,count,minutes)=>({id,total,result:result({targets:[{id:p.target,count,max_gap_minutes:minutes}]})});
  const rows=[candidate('a',30,10,120),candidate('b',48,48,30),candidate('c',4,0,20)];
  assert.equal(compare(p,rows).recommended.id,'b');
  p.priority='fleet';assert.equal(compare(p,rows).recommended.id,'a');
  p.limit=20;assert.equal(compare(p,rows).recommended,null);
  assert.equal(compare(p,rows).best.id,'c');
  p.limit=120;p.criteria.revisit=5;
  const none=compare(p,[...rows,{id:'failure',total:1,error:'failure'}]);
  assert.equal(none.recommended,null);assert.equal(none.best.id,'b');
  assert.equal(none.best.score.checks[0].deficit,25);
  assert.equal(none.rows[2].score.checks[0].value,null,'zero passes cannot meet a gap requirement');
  assert.equal(none.rows.at(-1).score,null);
});

test('a missing path is never read as a zero-minute wait, and only a matching analysis counts',()=>{
  const p=missionPlan(MISSIONS.find(m=>m.id==='urgent'),configuration());
  p.light='day';
  const matching={...opportunity(p),events:3,count:2,max_gap_minutes:120,unresolved:0,max_wait_minutes:0};
  assert.equal(evaluate(p,result({opportunity:matching}),30).complete,true);
  for(const extra of [null,{...matching,station_id:'other'},{...matching,light:'all'},{...matching,unresolved:1}]){
    const score=evaluate(p,result({opportunity:extra}),30);
    assert.equal(score.complete,false);assert.equal(score.checks[1].value,null);
  }
});

test('the original design remains comparable and the fleet ceiling bounds candidate sizes',()=>{
  const config=configuration(),design=readDesign(formValues(config)),p=missionPlan(MISSIONS[0],config);
  const normal=candidates(config,design,p);assert.equal(normal.length,4);
  assert.deepEqual(normal[0].body,analysisRequest(config,design));
  p.limit=18;p.hours=6;
  const capped=candidates(config,design,p);
  assert.deepEqual(capped.map(c=>c.total),[18,18,8,4,30]);
  assert.ok(capped.every(c=>c.body.hours===6&&c.body.stations===config.stations&&c.body.scenario===config.scenario));
  assert.equal(design.total,30);assert.equal(design.hours,24);
  p.limit=2;assert.deepEqual(candidates(config,design,p).map(c=>c.total),[2,2,2,4,30]);
});

test('invalid inputs, unavailable sites and broken browser storage are reported safely',()=>{
  const config=configuration(),p=missionPlan(MISSIONS.at(-1),config);
  for(const patch of [{hours:0},{limit:2.5},{criteria:{}},{criteria:{unknown:2}},{criteria:{links:101},priority:'links'},
    {target:'not-in-run'},{station:'not-in-run'},{criteria:{passes:1.5},priority:'passes'},{priority:'missing'}]){
    assert.ok(planError({...p,...patch},config));
  }
  assert.deepEqual(savedPlans({getItem(){return '{';}}),[]);
  assert.equal(storePlans({setItem(){throw Error('quota');}},[p]),false);
});

// ---- the page
function studio({answers={},cesium=true,scenes=[],window={}}={}){
  const host=new FakeElement('div'),asked=[],timers=[],loaded=[];
  const fetch=async(path,options={})=>{
    const request={path,method:options.method??'GET',body:options.body?JSON.parse(options.body):undefined};asked.push(request);
    const answer=answers[`${request.method} ${path}`]??answers[path];
    const value=await (typeof answer==='function'?answer(request):answer);
    if(value instanceof Error)throw value;
    const {http=200,...body}=value??{};
    return {ok:http<400,status:http,json:async()=>body};
  };
  class OrbitScene{
    constructor(C,container,options){Object.assign(this,{C,container,options,frames:[],shown:0,homed:0,closed:0,rests:[]});scenes.push(this);}
    setFrame(frame){this.frames.push(frame);}
    setRest(view){this.rests.push(view);}
    async show(){this.shown++;this.options.onStatus('loading');this.options.onStatus('ready');}
    home(){this.homed++;}
    close(){this.closed++;}
  }
  const s=new OrbitDesignStudio({document:fakeDocument,window:cesium?{...window,Cesium:{engine:true}}:window,host,fetch,style:async()=>{loaded.push('style');},
    loadScene:async()=>{loaded.push('scene');return {OrbitScene};},
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const run=async()=>{const timer=timers.shift();await timer.fn();await settle();return timer;};
  const set=(key,value)=>{s.inputs[key].value=String(value);s.inputs[key].oninput();};
  return {s,host,asked,timers,loaded,scenes,run,settle,set};
}
const usual=(patch={})=>({'/api/sdc/configuration':configuration(),'POST /api/sdc/orbit-design':result(),'/api/sdc':{run:{sequence:0,sim_time_s:0,state:'ready'}},...patch});
const figures=box=>box.querySelectorAll('.od-figure').map(node=>[node.querySelector('.od-figure__label').textContent,node.querySelector('strong').textContent,node.querySelector('small')?.textContent??'']);
const cells=box=>box.querySelector('tbody').children.map(row=>row.children.map(cell=>cell.textContent));

test('saving a mixed mission round-trips the rules and never serialises a run or makes a request',async()=>{
  const map=new Map(),storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  const {s,asked,settle}=studio({answers:usual(),window:{localStorage:storage}});
  await s.start();await settle();
  const g=s.guide,p=g.planner;
  g.missionButtons.at(-1).click();p.name.value='Coast';p.name.oninput();
  p.add.value='links';p.add.onchange();p.inputs.links.value='45';p.inputs.links.oninput();
  p.setSite('station','GS-SVALBARD');p.save();
  assert.deepEqual(savedPlans(storage)[0].criteria,{revisit:180,contact:240,links:45});
  assert.doesNotMatch([...map.values()][0],/scenario|bindings|satellites/);
  p.inputs.links.value='80';p.inputs.links.oninput();p.save();
  assert.equal(savedPlans(storage)[0].criteria.links,45,'overwrite requires a second save');
  g.tabs[0].click();p.load.click();
  assert.equal(p.plan.station,'GS-SVALBARD');assert.equal(p.inputs.links.value,'45');
  p.remove.click();assert.equal(savedPlans(storage).length,1);
  p.remove.click();assert.deepEqual(savedPlans(storage),[]);
  assert.equal(asked.length,1);s.destroy();
});

test('editing away the last site goal hides the site picker and requires at least one valid goal',async()=>{
  const {s,run,settle}=studio({answers:usual()});
  await s.start();await settle();await run();
  const g=s.guide,p=g.planner;
  g.missionButtons[0].click();
  p.rows.querySelector('button').click();p.rows.querySelector('button').click();
  assert.ok(p.start.disabled);assert.ok(g.place.hidden);
  p.add.value='links';p.add.onchange();
  assert.equal(p.start.disabled,false);assert.ok(g.place.hidden);
  assert.match(g.metrics.textContent,/링크 가용률/);
  p.add.value='contact';p.add.onchange();
  assert.equal(g.place.hidden,false);assert.equal(g.place.value,p.plan.station);
  s.destroy();
});

test('comparison reuses matching geometry, previews without writing and adopts the exact measured design',async()=>{
  const answers=usual({'POST /api/sdc/orbit-design':({body})=>{
    const shell=body.constellation;
    if(shell.layout==='orbits')return {http:400,error:'모르는 항목: constellation.layout'};
    const count=shell.planes*shell.per_plane;
    return result({constellation:{...shell,satellites:count},targets:[{id:'TG-KOREA',count,max_gap_minutes:count===48?110:300}]});
  }});
  const {s,asked,settle,run}=studio({answers});
  await s.start();await settle();await run();
  const g=s.guide,p=g.planner;
  g.missionButtons[0].click();await p.run();
  assert.equal(asked.filter(q=>q.method==='POST').length,4,'initial answer plus three other geometries');
  assert.equal(p.batch.recommended.id,'polar');assert.equal(p.batch.rows[3].score,null);
  assert.equal(s.design.total,30);assert.equal(s.preview.total,48);
  assert.ok(s.applyButton.disabled);await s.apply();assert.equal(asked.length,5);
  p.inspect(p.batch.rows[2]);assert.equal(s.preview.total,8);assert.equal(s.design.total,30);
  p.use(p.batch.recommended);await run();
  assert.equal(s.preview,null);assert.equal(s.design.total,48);assert.equal(s.result.constellation.satellites,48);
  assert.equal(asked.length,5);assert.equal(s.applyButton.disabled,false);
  assert.equal(g.score.dataset.met,'true');
  g.go(4);s.stationRows[0].inputs.min_elevation_deg.value='18';s.changed();
  assert.equal(p.batch,null,'station changes require a new comparison');
  assert.equal(s.preview,null);
  await p.run();assert.equal(p.batch.rows[0].body.stations[0].min_elevation_deg,18);
  s.destroy();
});

test('leaving comparison cancels the queue and a late answer cannot replace the scene',async()=>{
  let finish;
  const {s,asked,settle,run}=studio({answers:usual()});
  await s.start();await settle();await run();s.guide.missionButtons[0].click();
  s.fetch=async()=>new Promise(resolve=>{finish=resolve;});
  const p=s.guide.planner,work=p.run();
  assert.ok(p.job);s.guide.go(1);assert.equal(p.job,null);
  finish({ok:true,json:async()=>result()});await work;
  assert.equal(p.batch,null);assert.equal(s.preview,null);assert.equal(asked.length,2);s.destroy();
});

test('mission and place choices only change the readout and map label; a layout updates the real form',async()=>{
  const {s,asked,run,settle,scenes,timers,set}=studio({answers:usual()});
  await s.start();await settle();await run();
  const guide=s.guide;
  assert.equal(guide.pages[4].hidden,true);
  assert.equal(guide.missionButtons.length,6);assert.equal(guide.patternButtons.length,4);
  assert.ok(guide.missionButtons.every(b=>b.querySelector('svg')));
  guide.missionButtons[1].click();
  assert.equal(guide.step,1);assert.equal(guide.planner.plan.priority,'contact');
  guide.place.value='GS-SVALBARD';guide.place.onchange();
  assert.equal(guide.planner.plan.station,'GS-SVALBARD');
  assert.equal(guide.planner.batch,null,'suggestions need measurements');
  assert.deepEqual(scenes[0].frames.at(-1).stations.map(p=>p.name),['','스발바르']);
  assert.equal(s.frame.stations[0].name,'대전');
  guide.tabs[0].click();scenes[0].options.onPick('TG-KOREA');
  assert.equal(guide.place.value,'TG-KOREA');assert.equal(guide.mission.id,'observe');
  scenes[0].options.onPick('SAT-01');
  assert.equal(guide.mission.id,'observe');
  guide.tabs[0].click();scenes[0].options.onPick('GS-DAEJEON');
  assert.equal(guide.place.value,'GS-DAEJEON');assert.equal(guide.mission.id,'ground');
  assert.equal(guide.planner.plan.station,'GS-DAEJEON');
  assert.equal(timers.length,0);assert.equal(asked.length,2);
  set('hours',12);
  s.stationRows[0].inputs.min_elevation_deg.value='18';s.changed();
  guide.patternButtons[1].click();
  assert.equal(guide.step,3);assert.equal(guide.metrics.hidden,true);
  assert.equal(s.design.total,48);assert.equal(s.design.hours,12);
  assert.equal(s.design.stations[0].min_elevation_deg,18);
  assert.equal(timers.length,1);await run();assert.equal(guide.metrics.hidden,false);
  assert.deepEqual(asked.at(-1).body.constellation,template('polar'));
  guide.distance.value='4200';guide.distance.onchange();
  assert.match(guide.applied.textContent,/4,312\.7/);
  assert.equal(s.inputs.per_plane.value,'10');assert.equal(s.design.total,60);
  const drawing=guide.diagram.children[0];
  const range=guide.controls.tilt.range;range.value='77';range.oninput();
  assert.equal(s.design.constellation.inclination_deg,77);
  assert.notEqual(guide.diagram.children[0],drawing);
  assert.equal(guide.metrics.hidden,true);assert.equal(timers.length,1);
  await run();assert.equal(asked.at(-1).method,'POST');
  guide.restore.click();assert.deepEqual(s.design.constellation,configuration().constellation);
  assert.equal(s.design.hours,12);assert.equal(s.design.stations[0].min_elevation_deg,18);
  assert.ok(asked.every(q=>q.method!=='PUT'));s.destroy();
});

test('custom orbits stay manual; a chosen pair formation writes exact phases only on apply',async()=>{
  const shell=template('cluster');shell.orbits[0].phase_deg=111.123456;
  const answers=usual({'/api/sdc/configuration':configuration({constellation:shell}),
    'PUT /api/sdc/configuration':{run:{sequence:0,state:'ready'}}});
  const {s,asked,settle,run}=studio({answers});
  await s.start();await settle();await run();
  const g=s.guide;
  g.goCurrent.click();assert.equal(g.step,4);
  g.tabs[3].click();assert.equal(g.editor.hidden,true);
  assert.equal(s.design.constellation.orbits[0].phase_deg,111.123456);
  g.tabs[2].click();g.patternButtons[3].click();
  assert.equal(g.controls.count.row.hidden,true);
  assert.equal(g.controls.planes.row.hidden,true);
  g.distance.value='250';g.distance.onchange();
  assert.equal(g.distance.value,'250');await run();
  assert.equal(asked.some(q=>q.method==='PUT'),false);
  const analysed=asked.at(-1).body.constellation.orbits;
  await s.apply();assert.equal(asked.at(-1).method,'PUT');
  assert.deepEqual(asked.at(-1).body.constellation.orbits,analysed);
  assert.equal(analysed[0].phase_deg,CLUSTER[0].phase_deg);
  s.destroy();
});

test('importing and constructing do nothing; opening reads the run\'s design, analyses it and shows the figures',async()=>{
  const {s,host,asked,timers,loaded,run,settle}=studio({answers:usual()});
  assert.deepEqual([asked.length,timers.length,loaded.length,host.children.length],[0,0,0,0]);
  assert.equal(await s.start(),s);
  assert.equal(typeof s.firstView?.then,'function','keep the scene under the same cover as the designer');
  assert.equal(loaded[0],'style');assert.equal(host.children.length,1);
  assert.equal(s.root.className,'vs-root od-root');assert.equal(s.root.dataset.run,'loading');
  assert.ok(DESIGN_FIELDS.every(field=>s.inputs[field.key].disabled),'nothing to edit until the design is read');
  await settle();
  assert.deepEqual(asked.map(a=>[a.method,a.path]),[['GET','/api/sdc/configuration']]);
  assert.equal(s.inputs.altitude_km.value,'550');assert.equal(s.inputs.hours.value,'24');assert.equal(s.inputs.planes.disabled,false);
  assert.equal(s.live.total.textContent,'위성 30기');
  // The stations are typed in place, as the orbits are; the targets are the run's, listed as they are.
  assert.deepEqual(s.stationRows.map(row=>[row.name,...STATION_FIELDS.map(field=>row.inputs[field.key].value)]),[['대전','36.37','127.36','10'],['스발바르','78.23','15.39','10']]);
  assert.equal(s.live.stationCount.textContent,'2');
  assert.deepEqual(s.live.targets.children.map(row=>row.children.map(cell=>cell.textContent)),[['한반도','36.50°N 127.80°E','반경 450 km']]);
  assert.equal(s.live.targets.querySelector('input'),null,'the targets are read only');
  // The first analysis is not waited for.
  assert.equal(timers[0].ms,0);assert.equal(s.root.dataset.run,'running');assert.equal(s.live.run.textContent,'분석 중');
  assert.ok(figures(s.live.orbit).every(item=>item[1]==='—'),'before an answer nothing is a zero');
  await run();
  assert.deepEqual([asked[1].method,asked[1].path],['POST','/api/sdc/orbit-design']);
  assert.deepEqual(Object.keys(asked[1].body),['constellation','stations','targets','scenario','parameters','hours']);
  assert.deepEqual(asked[1].body.constellation,configuration().constellation);assert.equal(asked[1].body.hours,24);
  assert.deepEqual(asked[1].body.stations,configuration().stations,'the run\'s stations, figure for figure');
  assert.equal(s.root.dataset.run,'done');assert.equal(s.live.run.textContent,'분석 완료');assert.equal(s.live.run.dataset.state,'ready');
  assert.deepEqual(figures(s.live.orbit),[['주기','95.65','분'],['속도','7.585','km/s'],['하루 공전 수','15.05','회'],['승교점 이동','-4.489','°/일'],['음영 비율','24.6','%'],['면 안 이웃 거리','4,281.8','km']]);
  assert.deepEqual(figures(s.live.network).map(item=>item[1]),['60','50.0','25.0','2.50']);
  assert.deepEqual(cells(s.live.stationTable),[['대전','75','728.0','9.7','150.0','50.6'],['스발바르','0','0.0','—','1,440.0','0.0']]);
  assert.deepEqual(cells(s.live.targetTable),[['한반도','37','74.0','392.0','34.5']]);
  assert.equal(s.live.model.textContent,'기준 모사');assert.equal(s.live.model.hidden,false);
  assert.equal(s.live.model.getAttribute('title'),'기준 모사: circular two-body with J2 node drift; spherical Earth; cylindrical shadow');
  assert.equal(timers.length,0,'nothing is polled');
  s.destroy();assert.equal(host.children.length,0);
});

test('the timeline draws every contact of every station and target over the analysed period',async()=>{
  const {s,run,settle}=studio({answers:usual()});
  await s.start();await settle();await run();
  const svg=s.live.timeline.querySelector('svg');
  assert.equal(svg.getAttribute('viewBox'),'0 0 86400 30');assert.equal(svg.getAttribute('preserveAspectRatio'),'none');
  assert.deepEqual(s.live.timeline.querySelectorAll('.od-tl__name').map(node=>[node.textContent,node.dataset.kind]),[['대전','station'],['스발바르','station'],['한반도','target']]);
  const bars=svg.querySelectorAll('.od-tl__bar');
  assert.deepEqual(bars.map(bar=>[bar.getAttribute('data-kind'),bar.getAttribute('x'),bar.getAttribute('y'),bar.getAttribute('width')]),
    [['station','0','2','3960'],['station','3990','2','570'],['target','0','22','90'],['target','570','22','240']]);
  assert.equal(bars[1].querySelector('title').textContent,'대전 접속 01:06–01:16, 9.5분');
  assert.deepEqual(bars.map(bar=>bar.getAttribute('class')),['od-tl__bar','od-tl__bar','od-tl__bar od-tl__bar--brief','od-tl__bar'],'only a pass too short to see is outlined');
  assert.equal(s.live.timeline.textContent.includes('null'),false);
  assert.equal(svg.querySelectorAll('.od-tl__track').length,3);assert.equal(svg.querySelectorAll('.od-tl__grid').length,13);
  const axis=s.live.timeline.querySelector('.od-tl__axis');
  assert.deepEqual(axis.children.map(label=>label.textContent).join(' '),'0 2 4 6 8 10 12 14 16 18 20 22 24');
  assert.deepEqual([axis.children[0].style.left,axis.children[6].style.left,axis.children[12].style.left],['0.000%','50.000%','100.000%']);
  assert.deepEqual([axis.children[0].dataset.edge,axis.children[6].dataset.edge,axis.children[12].dataset.edge],['start',undefined,'end']);
  // The panel head keeps the length; the start is in its tooltip.
  assert.equal(s.live.period.textContent,'24시간');assert.equal(s.live.period.getAttribute('title'),'2026-11-20 00:00 UTC부터 24시간');
  assert.match(s.live.timeline.textContent,/앞의 200회만/,'a row the server cut short is said to be cut');
  s.destroy();
});

test('a changed design is analysed again once the typing has paused, and the count of satellites follows at once',async()=>{
  const changed=result({orbit:{...result().orbit,period_min:96.69},constellation:{...result().constellation,inclination_deg:97.6,planes:6,per_plane:8,satellites:48}});
  const {s,asked,timers,run,settle,set}=studio({answers:usual({'POST /api/sdc/orbit-design':request=>request.body.constellation.planes===6?changed:result()})});
  await s.start();await settle();await run();
  set('inclination_deg','97.6');
  assert.equal(timers.length,1);assert.equal(timers[0].ms,600);assert.equal(s.root.dataset.run,'running','the figures on screen are the earlier design\'s');
  set('planes','6');set('per_plane','8');
  assert.equal(timers.length,1,'each change starts the wait over');assert.equal(timers[0].ms,600);
  assert.equal(s.live.total.textContent,'위성 48기');assert.equal(asked.length,2,'nothing is asked while typing');
  await run();
  assert.equal(asked.length,3);
  assert.deepEqual(asked[2].body.constellation,{altitude_km:550,inclination_deg:97.6,planes:6,per_plane:8,phasing:1,raan_spread_deg:360,raan_offset_deg:160});
  assert.equal(figures(s.live.orbit)[0][1],'96.69');assert.equal(s.root.dataset.run,'done');
  // Changed and changed back within the wait asks nothing: what is shown already answers it.
  set('hours','12');set('hours','24');await run();
  assert.equal(asked.length,3);assert.equal(s.root.dataset.run,'done');
  set('hours','12');await run();
  assert.equal(asked.at(-1).body.hours,12);
  s.destroy();
});

test('an older answer that arrives after a newer request is not shown',async()=>{
  const waiting=[];
  const {s,timers,settle,set}=studio({answers:usual({'POST /api/sdc/orbit-design':request=>new Promise(resolve=>waiting.push({request,resolve}))})});
  await s.start();await settle();
  timers.shift().fn();await settle();
  set('altitude_km','600');
  timers.shift().fn();await settle();
  assert.deepEqual(waiting.map(item=>item.request.body.constellation.altitude_km),[550,600]);
  waiting[1].resolve(result({orbit:{...result().orbit,period_min:96.69}}));await settle();
  assert.equal(figures(s.live.orbit)[0][1],'96.69');
  waiting[0].resolve(result({orbit:{...result().orbit,period_min:1}}));await settle();
  assert.equal(figures(s.live.orbit)[0][1],'96.69','the later request\'s answer stays');assert.equal(s.root.dataset.run,'done');
  // An answer on its way when the design is changed is for a design no longer on the form.
  set('altitude_km','700');
  timers.shift().fn();await settle();
  set('altitude_km','710');
  waiting[2].resolve(result({orbit:{...result().orbit,period_min:2}}));await settle();
  assert.equal(figures(s.live.orbit)[0][1],'96.69');assert.equal(s.root.dataset.run,'running');assert.equal(timers.length,1);
  s.destroy();
});

test('a failed analysis shows the server\'s message and keeps the last good result',async()=>{
  let refuse=false;
  const {s,asked,timers,run,settle,set}=studio({answers:usual({'POST /api/sdc/orbit-design':()=>refuse?{http:400,error:'고도(km): 300~2000 사이의 수여야 합니다.'}:result()})});
  await s.start();await settle();await run();
  refuse=true;set('altitude_km','900');await run();
  assert.equal(s.root.dataset.run,'failed');assert.equal(s.live.run.textContent,'분석 실패, 이전 결과');
  assert.equal(s.live.error.textContent,'고도(km): 300~2000 사이의 수여야 합니다.');
  assert.equal(figures(s.live.orbit)[0][1],'95.65','the earlier figures stay');assert.equal(s.live.retry.hidden,false);
  // Asking again is one press; an answer puts the message away.
  refuse=false;s.live.retry.click();
  assert.equal(timers[0].ms,0);await run();
  assert.equal(asked.at(-1).body.constellation.altitude_km,900);
  assert.equal(s.root.dataset.run,'done');assert.equal(s.live.error.textContent,'');assert.equal(s.live.retry.hidden,true);
  // A server that does not answer at all is said so, not shown as an empty result.
  const down=studio({answers:usual({'POST /api/sdc/orbit-design':new Error('network')})});
  await down.s.start();await down.settle();await down.run();
  assert.equal(down.s.live.run.textContent,'분석 실패');assert.equal(down.s.live.error.textContent,'서버 응답 없음');
  assert.ok(figures(down.s.live.orbit).every(item=>item[1]==='—'));
  s.destroy();down.s.destroy();
});

test('a value out of range is named, nothing is asked, and it cannot be applied',async()=>{
  const {s,asked,timers,run,settle,set}=studio({answers:usual()});
  await s.start();await settle();await run();
  set('planes','13');
  assert.equal(s.live.total.textContent,'위성 130기');assert.equal(s.live.invalid.textContent,'위성 수: 120기 이하');
  assert.deepEqual([s.inputs.planes.getAttribute('aria-invalid'),s.inputs.per_plane.getAttribute('aria-invalid'),s.inputs.altitude_km.getAttribute('aria-invalid')],['true','true','false']);
  assert.equal(timers.length,0);assert.equal(s.root.dataset.run,'invalid');assert.equal(s.live.run.textContent,'입력 확인, 이전 결과');
  assert.equal(s.applyButton.disabled,true);assert.match(s.applyButton.title,/입력 확인/);
  await s.apply();assert.equal(asked.length,2,'neither read nor written');
  set('planes','');
  assert.equal(s.live.total.textContent,'위성 —');assert.match(s.live.invalid.textContent,/궤도면 수: 1~60 사이의 정수/);
  set('planes','3');
  assert.equal(s.live.invalid.textContent,'');assert.equal(s.applyButton.disabled,false);
  await run();assert.equal(asked.length,2,'back to the analysed design: nothing new to ask');assert.equal(s.root.dataset.run,'done');
  s.destroy();
});

test('a run configuration that cannot be read is said so and can be read again',async()=>{
  let down=true;
  const {s,asked,settle,run}=studio({answers:usual({'/api/sdc/configuration':()=>down?new Error('down'):configuration()})});
  await s.start();await settle();
  assert.equal(s.live.invalid.textContent,'실행 구성 수신 실패: 서버 응답 없음');assert.equal(s.live.reload.hidden,false);
  assert.equal(s.inputs.altitude_km.disabled,true);assert.equal(s.inputs.altitude_km.value,'','no made-up design');assert.equal(s.applyButton.disabled,true);
  assert.equal(s.root.dataset.run,'idle');
  down=false;s.live.reload.click();await settle();await run();
  assert.equal(s.live.reload.hidden,true);assert.equal(s.live.invalid.textContent,'');assert.equal(s.root.dataset.run,'done');
  assert.deepEqual(asked.map(a=>a.method),['GET','GET','POST']);
  s.destroy();
});

test('the scene is loaded only when the page is opened and is handed the result; the view button brings it home',async()=>{
  const {s,scenes,loaded,run,settle}=studio({answers:usual()});
  await s.start();await settle();
  assert.deepEqual(loaded,['style','scene']);assert.equal(scenes.length,1);
  const scene=scenes[0];
  assert.deepEqual(scene.C,{engine:true});assert.equal(scene.container,s.sceneBox);assert.equal(scene.options.creditContainer,s.creditBox);assert.equal(scene.shown,1);
  assert.equal(scene.frames.at(-1).stations.length,2,'the ground is there before any analysis');assert.deepEqual(scene.frames.at(-1).satellites,[]);
  await run();
  const frame=scene.frames.at(-1);
  assert.equal(frame.utc,'2026-11-20T00:00:00Z');
  assert.deepEqual(frame.satellites[0],{id:'SAT-01',position_ecef_m:[-1318991.4,6801422.2,0],source:'sim'});
  assert.deepEqual([frame.links.length,frame.rings.length,frame.stations.length,frame.targets.length],[2,1,2,1]);
  assert.equal(s.homeButton.getAttribute('aria-label'),'지구 전체가 보이는 처음 시점으로');assert.equal(s.homeButton.disabled,false);assert.equal(s.live.scene.textContent,'');
  s.homeButton.click();assert.equal(scene.homed,1);
  // A scene that fails says so, and its view button is off.
  scene.options.onStatus('error');
  assert.equal(s.live.scene.textContent,'지도 표시 실패');assert.equal(s.homeButton.disabled,true);
  s.destroy();assert.equal(scene.closed,1);
});

test('in the studio frame the globe fills the page: the bar holds the scenario and the write, the panels float and shut',async()=>{
  const {s,host,settle}=studio({answers:usual()});
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  host.studioFrame={views,tools,key:'orbit_design',scene:()=>{scene++;}};
  await s.start();await settle();
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.deepEqual(views.children.map(node=>node.className),['od-bar__context']);
  assert.equal(s.root.querySelector('.od-bar'),null,'no second bar inside the page');
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>node.title),['설계','분석 결과','접속과 통과 시간표']);
  assert.ok(tools.querySelector('.od-bar__end')?.querySelector('.od-run'),'the analysis state and the write stand at the bar\'s end');
  assert.deepEqual(['design','results','timeline'].map(id=>s.panels.isOpen(id)),[true,false,false]);
  toggles[1].click();assert.equal(s.panels.isOpen('results'),true);
  toggles[2].click();assert.equal(s.panels.isOpen('timeline'),true);
  toggles[2].click();assert.equal(s.panels.isOpen('timeline'),false);assert.equal(s.timelinePanel.hidden,true);
  s.destroy();assert.deepEqual([views.children.length,tools.querySelectorAll('.od-bar__end').length],[0,0]);
});

test('an analysis answered with nothing says so in a word, not as a script error',async()=>{
  const {s,run,settle}=studio({answers:usual()});
  // 204: an answer without a body.
  const fetch=s.fetch;s.fetch=async(path,options={})=>path==='/api/sdc/orbit-design'?{ok:true,status:204,json:async()=>{throw new SyntaxError('no body');}}:fetch(path,options);
  await s.start();await settle();await run();
  assert.equal(s.live.error.textContent,'분석 결과 없음');
  assert.doesNotMatch(s.live.error.textContent,/Cannot read|null/);
  s.destroy();
});

test('without the map engine the page still works, and says the engine is missing',async()=>{
  const {s,scenes,loaded,run,settle}=studio({answers:usual(),cesium:false});
  await s.start();await settle();await run();
  assert.equal(await s.firstView,false,'the missing engine does not count as a ready globe');
  assert.deepEqual(loaded,['style'],'the scene\'s code is not even fetched');assert.equal(scenes.length,0);
  assert.equal(s.live.scene.textContent,'지도 엔진 미준비');
  assert.equal(s.homeButton.disabled,true);assert.equal(s.homeButton.title,'지도 엔진 미준비');
  assert.equal(s.root.dataset.run,'done');assert.equal(figures(s.live.orbit)[0][1],'95.65');
  s.destroy();
});

test('applying writes the run configuration with this constellation and everything else as it stands',async()=>{
  const bound=configuration({bindings:{'SAT-02':{kind:'sw',host:'127.0.0.1',port:9100}},scenario:{...configuration().scenario,duration_s:43200}});
  let reads=0;
  const {s,asked,timers,run,settle,set}=studio({answers:usual({'/api/sdc/configuration':()=>reads++?bound:configuration(),
    'PUT /api/sdc/configuration':request=>({run:{sequence:0},satellites:Array(request.body.constellation.planes*request.body.constellation.per_plane).fill({})})})});
  await s.start();await settle();await run();
  set('inclination_deg','97.6');set('planes','6');set('per_plane','8');await run();
  assert.equal(s.applyButton.textContent,'이 설계로 실행 구성');assert.equal(s.applyButton.disabled,false);
  const before=asked.length;
  s.applyButton.click();await settle();
  assert.deepEqual(asked.slice(before).map(a=>[a.method,a.path]),[['GET','/api/sdc'],['GET','/api/sdc/configuration'],['PUT','/api/sdc/configuration']]);
  const sent=asked.at(-1).body;
  assert.deepEqual(sent.constellation,{altitude_km:550,inclination_deg:97.6,planes:6,per_plane:8,phasing:1,raan_spread_deg:360,raan_offset_deg:160});
  assert.deepEqual(sent.stations,bound.stations);assert.deepEqual(sent.targets,bound.targets);
  assert.deepEqual({...sent,constellation:null},{...bound,constellation:null},'the scenario, the parameters and a target bound meanwhile are sent back as they were read');
  assert.equal(s.live.confirm.hidden,true,'a run that has not stepped is not asked about');
  assert.equal(s.live.notice.textContent,'적용 완료, 위성 48기');assert.equal(s.live.notice.dataset.level,'ok');
  assert.equal(s.applyButton.disabled,false);
  // The scenario read at the write is the run's now: the design is looked at again with it.
  assert.equal(timers.length,1);await run();
  assert.equal(asked.at(-1).body.scenario.duration_s,43200);
  set('altitude_km','560');assert.equal(s.live.notice.textContent,'','the notice was about the design before this change');
  s.destroy();
});

test('a run that has already stepped is replaced only after the page has asked',async()=>{
  const {s,asked,run,settle}=studio({answers:usual({'/api/sdc':{run:{sequence:1234,sim_time_s:6170,state:'paused'}},'PUT /api/sdc/configuration':{run:{sequence:0},satellites:Array(30).fill({})}})});
  await s.start();await settle();await run();
  const writes=()=>asked.filter(a=>a.method==='PUT').length;
  s.applyButton.click();await settle();
  assert.equal(writes(),0);assert.equal(s.live.confirm.hidden,false);assert.equal(s.applyButton.hidden,true);
  assert.match(s.live.confirm.textContent,/진행된 실행을 새 실행으로 대체/);assert.equal(s.live.confirmDetail.textContent,'일시정지, 1,234단계, 모의 경과 01:42:50');
  assert.deepEqual(s.live.confirm.querySelectorAll('button').map(button=>button.textContent),['대체하고 적용','취소']);
  // Cancelled: nothing is written.
  s.live.confirm.querySelectorAll('button')[1].click();await settle();
  assert.equal(writes(),0);assert.equal(s.live.confirm.hidden,true);assert.equal(s.applyButton.hidden,false);
  // Asked again and confirmed: written once.
  s.applyButton.click();await settle();
  s.live.confirmButton.click();await settle();
  assert.equal(writes(),1);assert.equal(s.live.confirm.hidden,true);assert.equal(s.live.notice.textContent,'적용 완료, 위성 30기');
  // A design changed while the question stands is another design: the question is withdrawn.
  s.applyButton.click();await settle();
  assert.equal(s.live.confirm.hidden,false);
  s.inputs.altitude_km.value='600';s.inputs.altitude_km.oninput();
  assert.equal(s.live.confirm.hidden,true);assert.equal(writes(),1);
  s.destroy();
});

test('a refused or unanswered apply is said in the server\'s words and nothing is taken as applied',async()=>{
  const refused=studio({answers:usual({'PUT /api/sdc/configuration':{http:400,error:'실행 대상 연결: 없는 위성 SAT-31'}})});
  await refused.s.start();await refused.settle();await refused.run();
  await refused.s.apply();
  assert.equal(refused.s.live.notice.textContent,'실행 대상 연결: 없는 위성 SAT-31');assert.equal(refused.s.live.notice.dataset.level,'danger');
  assert.equal(refused.s.applyButton.disabled,false,'it can be tried again');
  const remote=studio({answers:usual({'PUT /api/sdc/configuration':{http:403,error:'local_only'}})});
  await remote.s.start();await remote.settle();await remote.run();await remote.s.apply();
  assert.equal(remote.s.live.notice.textContent,'이 PC의 화면에서만 변경 가능');
  // Whether a run would be replaced is not known: nothing is written.
  const blind=studio({answers:usual({'/api/sdc':new Error('down')})});
  await blind.s.start();await blind.settle();await blind.run();await blind.s.apply();
  assert.equal(blind.s.live.notice.textContent,'서버 응답 없음');assert.equal(blind.asked.some(a=>a.method==='PUT'),false);
  refused.s.destroy();remote.s.destroy();blind.s.destroy();
});

test('leaving stops everything: the wait, answers on their way and the scene; coming back keeps the unsaved design and asks again',async()=>{
  const waiting=[];
  const {s,asked,timers,scenes,settle,set}=studio({answers:usual({'POST /api/sdc/orbit-design':()=>new Promise(resolve=>waiting.push(resolve))})});
  await s.start();await settle();
  timers.shift().fn();await settle();
  s.deactivate();
  assert.equal(scenes[0].closed,1);assert.equal(s.scene,null);assert.equal(timers.length,0);
  waiting[0](result());await settle();
  assert.equal(s.result,null,'nothing is taken from an answer that arrives after leaving');
  s.deactivate();assert.equal(scenes[0].closed,1,'leaving twice is safe');
  const before=asked.length;await settle();assert.equal(asked.length,before);
  // A change waiting to be analysed is dropped on leaving too.
  s.activate();await settle();
  assert.equal(scenes.length,2,'the scene is opened again for this visit');assert.equal(timers[0].ms,0,'the analysis that was dropped is asked again');
  assert.equal(asked.filter(a=>a.path==='/api/sdc/configuration').length,1,'the design is not read over the unsaved one');
  timers.shift().fn();await settle();waiting[1](result());await settle();
  assert.equal(s.root.dataset.run,'done');
  set('altitude_km','640');assert.equal(timers.length,1);
  s.deactivate();assert.equal(timers.length,0);
  s.activate();await settle();
  assert.equal(s.inputs.altitude_km.value,'640');assert.equal(timers.length,1);
  // A theme toggle calls activate again: nothing is restarted.
  const opened=scenes.length;s.activate();await settle();
  assert.equal(scenes.length,opened);assert.equal(timers.length,1);
  s.destroy();assert.equal(timers.length,0);
});

// ---- the close cluster: orbits given one by one
const listed=()=>CLUSTER.map(orbit=>({...orbit}));
const clusterResult=(patch={})=>result({constellation:{layout:'orbits',orbits:listed(),satellites:4},
  orbit:{...result().orbit,period_min:94.62,node_drift_deg_per_day:0.986,neighbour_range_km:528.1},
  network:{isl_pairs:4,isl_availability_pct:100,ground_reach_pct:7.4,mean_hops_to_ground:0.24},
  satellites:CLUSTER.map((orbit,index)=>({id:orbit.id,name:orbit.name,plane:orbit.plane-1,slot:index%2,position_ecef_m:[index,0,0]})),
  isl_links:[{a:'SAT-A',b:'SAT-B',available_pct:100,min_range_km:528.1,max_range_km:528.1},{a:'SAT-A',b:'SAT-C',available_pct:100,min_range_km:153.4,max_range_km:334.8},
    {a:'SAT-B',b:'SAT-D',available_pct:100,min_range_km:153.4,max_range_km:334.8},{a:'SAT-C',b:'SAT-D',available_pct:100,min_range_km:528.1,max_range_km:528.1}],...patch});

test('the cluster is the 운용 시나리오\'s own four, and each orbit\'s limits are the server\'s',()=>{
  assert.deepEqual(LAYOUTS.map(([value,label])=>[value,label]),[['walker','Walker 배치'],['orbits','궤도 직접 입력']]);
  assert.deepEqual(CLUSTER.map(orbit=>[orbit.id,orbit.name,orbit.plane]),[['SAT-A','위성 A',1],['SAT-B','위성 B',1],['SAT-C','위성 C',2],['SAT-D','위성 D',2]]);
  for(const orbit of CLUSTER){const {altitude_km,inclination_deg,raan_deg,phase_deg}=orbit;assert.deepEqual({altitude_km,inclination_deg,raan_deg,phase_deg},ORBITS[orbit.id.slice(4)]);}
  const server=readFileSync(new URL('../../../solutions/satellite/mission_simulation/configuration.py',import.meta.url),'utf8');
  for(const field of ORBIT_FIELDS)assert.ok(server.includes(`('${field.key}', ${field.min}, ${field.max},`),field.key);
  assert.match(server,/LAYOUTS = \('walker', 'orbits'\)/);
  // The server keeps the same four (configuration.py ISDC_CLUSTER), for the missions it runs.
  for(const orbit of CLUSTER)assert.ok(server.includes(`{'id': '${orbit.id}', 'name': '${orbit.name}', 'plane': ${orbit.plane}, 'altitude_km': ${orbit.altitude_km}, 'inclination_deg': ${orbit.inclination_deg}, 'raan_deg': ${orbit.raan_deg}, 'phase_deg': ${orbit.phase_deg}}`),orbit.id);
  assert.equal(layoutOf(configuration()),'walker');assert.equal(layoutOf(configuration({constellation:{layout:'orbits',orbits:listed()}})),'orbits');
});

test('the orbit list starts as the run\'s own or the cluster, shown to three places, and the exact figure is kept until typed over',()=>{
  const rows=orbitValues(configuration());
  assert.deepEqual(rows.map(row=>[row.id,row.name,row.plane]),[['SAT-A','위성 A',1],['SAT-B','위성 B',1],['SAT-C','위성 C',2],['SAT-D','위성 D',2]]);
  assert.deepEqual(rows[0].inclination_deg,{shown:'97.402',exact:97.401808});assert.deepEqual(rows[0].altitude_km,{shown:'500',exact:500});
  assert.equal(orbitFigure(rows[0].inclination_deg,' 97.402 '),'97.401808','untouched: the exact figure');
  assert.equal(orbitFigure(rows[0].inclination_deg,'97.5'),'97.5','typed over: what was typed');
  const own=orbitValues(configuration({constellation:{layout:'orbits',orbits:[{id:'S1',name:'하나',plane:3,altitude_km:700,inclination_deg:45,raan_deg:10,phase_deg:20}]}}));
  assert.deepEqual(own.map(row=>[row.id,row.name,row.plane,row.altitude_km.shown]),[['S1','하나',3,'700']]);
  assert.equal(orbitValues(configuration({constellation:{layout:'walker',orbits:[{id:'S1'}]}})).length,4,'a Walker run starts the list as the cluster');
});

test('the orbit list becomes a design with the run\'s own Walker figures kept, or names the satellite and figure that cannot be used',()=>{
  const base=configuration().constellation,orbits=listed();
  const good=readDesign({hours:'24'},{layout:'orbits',orbits,base});
  assert.equal(good.valid,true);assert.equal(good.total,4);assert.equal(good.layout,'orbits');assert.equal(good.hours,24);
  assert.deepEqual(good.constellation,{...base,layout:'orbits',orbits:CLUSTER.map(orbit=>({...orbit}))});
  assert.equal(satelliteCount(good.constellation),4);assert.equal(satelliteCount(base),30);assert.equal(satelliteCount(null),null);
  const bad=readDesign({hours:'24'},{layout:'orbits',orbits:[orbits[0],{...orbits[1],altitude_km:'120'}],base});
  assert.equal(bad.valid,false);assert.equal(bad.message,'위성 B 고도: 300~2000 사이의 수');assert.ok(bad.errors['orbit:1:altitude_km']);assert.equal(bad.constellation,null);
  assert.equal(readDesign({hours:'24'},{layout:'orbits',orbits:[],base}).message,'위성: 한 기 이상');
  assert.match(readDesign({hours:'0'},{layout:'orbits',orbits,base}).message,/분석 기간: 1~72/);
  assert.equal(readDesign({...formValues(configuration())}).layout,'walker','one argument is the Walker form, as before');
});

test('a cluster-sized network has each link listed with its share of time up and how near and far its ends come',()=>{
  assert.deepEqual(LINK_COLUMNS.map(column=>column.label),['링크','가용률','최소 거리','최대 거리']);
  assert.deepEqual(linkRows(clusterResult()).map(row=>[row.name,...row.cells]),[['A–B','100.0','528.1','528.1'],['A–C','100.0','153.4','334.8'],
    ['B–D','100.0','153.4','334.8'],['C–D','100.0','528.1','528.1']]);
  const many=Array.from({length:LISTED_LINKS+1},(_,index)=>({a:`SAT-${index}`,b:`SAT-${index+1}`,available_pct:50,min_range_km:1,max_range_km:2}));
  assert.equal(linkRows(result({isl_links:many})),null,'a larger network is told in its figures');
  assert.equal(linkRows(result()),null);
});

test('the layout switch shows the orbit list, analyses it at once and applies it with the run\'s Walker figures kept',async()=>{
  const {s,asked,timers,run,settle,set}=studio({answers:usual({'POST /api/sdc/orbit-design':request=>request.body.constellation.layout==='orbits'?clusterResult():result(),
    'PUT /api/sdc/configuration':{run:{sequence:0}}})});
  await s.start();await settle();await run();
  assert.equal(s.root.dataset.layout,'walker');assert.equal(s.live.walker.hidden,false);assert.equal(s.live.orbits.hidden,true);
  assert.deepEqual(s.live.layout.children.map(button=>[button.textContent,button.getAttribute('aria-pressed'),button.disabled]),[['Walker 배치','true',false],['궤도 직접 입력','false',false]]);
  assert.equal(s.live.linkTable.hidden,true,'thirty satellites are told in the four figures');
  s.live.layout.children[1].click();
  assert.equal(s.root.dataset.layout,'orbits');assert.equal(s.live.walker.hidden,true);assert.equal(s.live.orbits.hidden,false);
  assert.equal(s.live.total.textContent,'위성 4기');assert.equal(timers[0].ms,0,'nothing is being typed: asked at once');
  assert.deepEqual(s.live.orbits.querySelectorAll('tr').map(row=>row.children[0].textContent),['위성','궤도면 1','위성 A','위성 B','궤도면 2','위성 C','위성 D']);
  assert.deepEqual(s.live.orbits.querySelector('tbody').children[1].children.slice(1).map(cell=>cell.children[0].value),['500','97.402','354.592','33.678']);
  await run();
  const sent=asked.at(-1).body.constellation;
  assert.equal(sent.layout,'orbits');assert.equal(sent.planes,3,'the Walker figures go along as the run has them');
  assert.deepEqual(sent.orbits,CLUSTER.map(orbit=>({...orbit})),'the exact figures, not the ones shown');
  assert.deepEqual(figures(s.live.orbit).at(-1),['면 안 이웃 거리','528.1','km']);
  assert.equal(s.live.linkTable.hidden,false);
  assert.deepEqual(cells(s.live.linkTable),[['A–B','100.0','528.1','528.1'],['A–C','100.0','153.4','334.8'],['B–D','100.0','153.4','334.8'],['C–D','100.0','528.1','528.1']]);
  // A figure typed over is the typed one, after the wait.
  const raan=s.orbitRows[2].inputs.raan_deg;raan.value='358';raan.oninput();
  assert.equal(timers[0].ms,600);await run();
  assert.deepEqual(asked.at(-1).body.constellation.orbits.map(orbit=>orbit.raan_deg),[354.591579,354.591579,358,357.091579]);
  // One that cannot be used is marked, named and neither asked nor applied.
  const height=s.orbitRows[0].inputs.altitude_km;height.value='100';height.oninput();
  assert.equal(height.getAttribute('aria-invalid'),'true');assert.equal(s.live.invalid.textContent,'위성 A 고도: 300~2000 사이의 수');
  assert.equal(timers.length,0);assert.equal(s.applyButton.disabled,true);
  height.value='500';height.oninput();await run();
  s.applyButton.click();await settle();
  const put=asked.filter(a=>a.method==='PUT').at(-1).body;
  assert.equal(put.constellation.layout,'orbits');assert.equal(put.constellation.orbits.length,4);assert.deepEqual(put.stations,configuration().stations);
  assert.equal(s.live.notice.textContent,'적용 완료, 위성 4기');
  // Back to the Walker figures: as they were, and the list as typed is kept while the page is open.
  s.live.layout.children[0].click();await run();
  assert.deepEqual(asked.at(-1).body.constellation,configuration().constellation);assert.equal(s.live.total.textContent,'위성 30기');
  assert.equal(s.orbitRows[2].inputs.raan_deg.value,'358');
  s.destroy();
});

test('the scene rests over a cluster that keeps to one patch of sky, and on the whole Earth for one round it',()=>{
  // Four satellites 500 km up within a few degrees of 36.5°N 127.5°E.
  const at=(latitude,longitude,radius=6878137)=>{const a=latitude*Math.PI/180,b=longitude*Math.PI/180;return [radius*Math.cos(a)*Math.cos(b),radius*Math.cos(a)*Math.sin(b),radius*Math.sin(a)];};
  const over=restView({satellites:[[35,126],[38,126.5],[35.5,128.5],[38.5,129]].map(([a,b],index)=>({id:`S${index}`,position_ecef_m:at(a,b)}))});
  assert.ok(Math.abs(over.latitude-36.75)<.5&&Math.abs(over.longitude-127.5)<.5,JSON.stringify(over));
  assert.ok(over.height>=4e6&&over.height<6e6,'high enough to see them all and the ground under them');
  assert.equal(restView({satellites:[[0,0],[0,90],[0,180]].map(([a,b],index)=>({id:`S${index}`,position_ecef_m:at(a,b)}))}),null);
  assert.equal(restView({satellites:[]}),null);assert.equal(restView(null),null);
  assert.equal(restView({satellites:[{id:'x',position_ecef_m:[0,0,0]}]}),null,'a point with no direction is not a place');
});

test('switching to the cluster takes the camera over it once; typing a figure moves only where home is',async()=>{
  const near=[[1,0,0],[0.999,0.03,0.02],[0.998,0.01,0.05],[0.997,0.05,0.04]].map(point=>point.map(value=>value*6878137));
  const close=clusterResult({satellites:CLUSTER.map((orbit,index)=>({id:orbit.id,name:orbit.name,plane:orbit.plane-1,slot:index%2,position_ecef_m:near[index]}))});
  const {s,scenes,run,settle}=studio({answers:usual({'POST /api/sdc/orbit-design':request=>request.body.constellation.layout==='orbits'?close:result()})});
  await s.start();await settle();await run();
  const scene=scenes[0];
  assert.equal(scene.homed,0);assert.equal(scene.rests.at(-1),null,'thirty satellites round the Earth rest on the whole Earth');
  assert.equal(s.homeButton.getAttribute('aria-label'),'지구 전체가 보이는 처음 시점으로');
  s.live.layout.children[1].click();await run();
  assert.equal(scene.homed,1,'taken over the cluster once');assert.ok(scene.rests.at(-1).height>=4e6);
  assert.equal(s.homeButton.getAttribute('aria-label'),'군집이 보이는 처음 시점으로');assert.equal(s.homeButton.title,'군집이 보이는 처음 시점으로');
  const phase=s.orbitRows[0].inputs.phase_deg;phase.value='34';phase.oninput();await run();
  assert.equal(scene.homed,1,'a figure typed over does not move the view');
  s.live.layout.children[0].click();await run();
  assert.equal(scene.homed,2);assert.equal(scene.rests.at(-1),null);
  s.destroy();
});

test('a ground station is typed as the run has it, moved or given another mask, and a figure out of range is said by name',()=>{
  const held=configuration();
  assert.deepEqual(STATION_FIELDS.map(field=>[field.key,field.label,field.unit,field.min,field.max]),
    [['latitude_deg','위도','°',-90,90],['longitude_deg','경도','°',-180,180],['min_elevation_deg','앙각','°',0,90]]);
  assert.deepEqual(stationValues(held).map(row=>[row.id,row.name,...STATION_FIELDS.map(field=>row[field.key].shown)]),
    [['GS-DAEJEON','대전','36.37','127.36','10'],['GS-SVALBARD','스발바르','78.23','15.39','10']]);
  assert.deepEqual(stationValues(null),[]);
  const typed=held.stations.map(station=>({...station,...Object.fromEntries(STATION_FIELDS.map(field=>[field.key,String(station[field.key])]))}));
  typed[0].latitude_deg='34.43';typed[0].longitude_deg='127.54';typed[1].min_elevation_deg='5';
  const design=readDesign(formValues(held),{stations:typed});
  assert.equal(design.valid,true);
  assert.deepEqual(design.stations,[{...held.stations[0],latitude_deg:34.43,longitude_deg:127.54},{...held.stations[1],min_elevation_deg:5}]);
  assert.deepEqual(analysisRequest(held,design).stations,design.stations,'the analysis looks at the stations as typed');
  assert.deepEqual(applyRequest(held,design.constellation,design.stations).stations,design.stations);
  assert.equal(applyRequest(held,design.constellation).stations,held.stations,'not given, the run\'s stay as they are');
  for(const [key,value,message] of [['latitude_deg','95','대전 위도: -90~90 사이의 수'],['longitude_deg','-181','대전 경도: -180~180 사이의 수'],
    ['min_elevation_deg','','대전 앙각: 0~90 사이의 수']]){
    const wrong=readDesign(formValues(held),{stations:typed.map((station,index)=>index?station:{...station,[key]:value})});
    assert.deepEqual([wrong.valid,wrong.message,wrong.stations,wrong.constellation],[false,message,null,null],key);
    assert.ok(wrong.errors[`station:0:${key}`],key);
  }
  const orbits=readDesign(formValues(held),{layout:'orbits',orbits:CLUSTER.map(orbit=>({...orbit})),stations:typed});
  assert.deepEqual([orbits.valid,orbits.layout,orbits.stations.length],[true,'orbits',2],'the same with the orbit list');
  const server=readFileSync(new URL('../../../solutions/satellite/mission_simulation/configuration.py',import.meta.url),'utf8');
  assert.match(server,/_number\(item\.get\('latitude_deg'\), -90, 90,/);assert.match(server,/_number\(item\.get\('longitude_deg'\), -180, 180,/);
  assert.match(server,/_number\(item\.get\(extra\), 0, 90 if group == 'stations'/,'the limits are the server\'s');
});

test('a station typed over is analysed and written with the design; one nobody typed over stays the run\'s',async()=>{
  const moved=configuration({stations:[{id:'GS-DAEJEON',name:'대전',latitude_deg:36.37,longitude_deg:127.36,min_elevation_deg:10}]});
  let reads=0;
  const {s,asked,run,settle}=studio({answers:usual({'/api/sdc/configuration':()=>reads++?moved:configuration(),
    'PUT /api/sdc/configuration':request=>({run:{sequence:0},satellites:Array(30).fill({}),stations:request.body.stations})})});
  await s.start();await settle();await run();
  const [daejeon]=s.stationRows,type=(row,key,value)=>{row.inputs[key].value=value;row.inputs[key].oninput();};
  type(daejeon,'latitude_deg','95');
  assert.equal(s.live.invalid.textContent,'대전 위도: -90~90 사이의 수');assert.equal(daejeon.inputs.latitude_deg.getAttribute('aria-invalid'),'true');
  assert.equal(s.applyButton.disabled,true);
  type(daejeon,'latitude_deg','34.43');type(daejeon,'longitude_deg','127.54');
  assert.equal(daejeon.inputs.latitude_deg.getAttribute('aria-invalid'),'false');assert.equal(s.live.invalid.textContent,'');
  await run();
  const analysed=asked.at(-1);
  assert.deepEqual([analysed.path,analysed.body.stations[0].latitude_deg,analysed.body.stations[0].longitude_deg,analysed.body.stations[1].name],
    ['/api/sdc/orbit-design',34.43,127.54,'스발바르']);
  s.applyButton.click();await settle();
  const put=asked.find(request=>request.method==='PUT');
  assert.deepEqual(put.body.stations,[{...configuration().stations[0],latitude_deg:34.43,longitude_deg:127.54},configuration().stations[1]],
    'what was typed here is written, the other station with it as it was shown');
  assert.deepEqual(s.stationRows.map(row=>row.inputs.latitude_deg.value),['34.43','78.23'],'the list shows what the run has now');
  // Typed back to where it was before and applied again: that is a change from the run's now, so it is written.
  const [again]=s.stationRows;
  type(again,'latitude_deg','36.37');type(again,'longitude_deg','127.36');
  await run();
  s.applyButton.click();await settle();
  const back=asked.filter(request=>request.method==='PUT').at(-1);
  assert.notEqual(back,put);
  assert.deepEqual([back.body.stations[0].latitude_deg,back.body.stations[0].longitude_deg],[36.37,127.36]);
  s.destroy();
  // Nothing typed over: the run's stations as read just before writing are kept, and the list shows them.
  reads=0;
  const kept=studio({answers:usual({'/api/sdc/configuration':()=>reads++?moved:configuration(),
    'PUT /api/sdc/configuration':()=>({run:{sequence:0},satellites:Array(30).fill({})})})});
  await kept.s.start();await kept.settle();await kept.run();
  kept.s.inputs.planes.value='4';kept.s.inputs.planes.oninput();await kept.run();
  kept.s.applyButton.click();await kept.settle();
  const write=kept.asked.find(request=>request.method==='PUT');
  assert.deepEqual(write.body.stations,moved.stations);
  assert.deepEqual(kept.s.stationRows.map(row=>row.name),['대전'],'the list is the run\'s now');
  assert.equal(kept.s.live.stationCount.textContent,'1');
  await kept.run();
  assert.deepEqual(kept.asked.at(-1).body.stations,moved.stations,'and the design is looked at again with them');
  kept.s.destroy();
});

test('a run whose orbits are listed opens on its list',async()=>{
  const own=configuration({constellation:{...configuration().constellation,layout:'orbits',orbits:listed().slice(0,2)}});
  const {s,asked,run,settle}=studio({answers:usual({'/api/sdc/configuration':own,'POST /api/sdc/orbit-design':clusterResult()})});
  await s.start();await settle();
  assert.equal(s.root.dataset.layout,'orbits');assert.equal(s.live.total.textContent,'위성 2기');
  assert.deepEqual(s.orbitRows.map(row=>row.id),['SAT-A','SAT-B']);
  await run();
  assert.deepEqual(asked.at(-1).body.constellation.orbits.map(orbit=>orbit.id),['SAT-A','SAT-B']);
  s.destroy();
});

// ---- the source
const source=read('orbit_design_studio.js'),css=read('orbit_design.css').replace(/\r\n/g,'\n');

test('the page writes one thing, asks in the page rather than in a browser dialog, and reads the rest',()=>{
  assert.deepEqual([...source.matchAll(/method:'(POST|PUT|DELETE|PATCH)'/g)].map(match=>match[1]).sort(),['POST','PUT']);
  assert.deepEqual([...new Set([...source.matchAll(/this\.call\('([^']+)'/g)].map(match=>match[1]))].sort(),['/api/sdc','/api/sdc/configuration','/api/sdc/orbit-design']);
  assert.doesNotMatch(source,/confirm\(|alert\(|prompt\(/);
  assert.doesNotMatch(source,/setInterval|localStorage|sessionStorage/);
  assert.doesNotMatch(source+read('orbit_design_model.js'),/domains\/uam|\.\.\/\.\.\/uam/,'nothing of the UAM domain is used');
  assert.match(source,/loadScene=\(\)=>import\('\/visualization\/orbit_scene\.js'\)/);
});

test('the stylesheet is built from the design tokens alone and moves only where motion is allowed',()=>{
  assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/,'no colour of its own: both themes come from the tokens');
  assert.doesNotMatch(css,/animation|@keyframes|linear-gradient/);
  const eased=css.indexOf('@media(prefers-reduced-motion:no-preference){');
  assert.ok(eased>0);assert.equal(css.slice(0,eased).includes('transition'),false);
  assert.equal(css.slice(css.indexOf('}\n',css.indexOf('.od-figure,',eased))+2).includes('transition'),false);
  for(const token of [...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match=>match[1]))
    assert.ok(readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8').includes(`${token}:`),token);
  assert.match(css,/font-variant-numeric:tabular-nums/);assert.match(css,/:hover/);assert.match(css,/:focus-visible\{outline:2px solid var\(--adt-color-focus\)/);
});
