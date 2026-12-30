// The page 비행 기록: its list, two records beside each other, and what it says when the list or a record does not come.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GRAPHS,RecordsPage,missionOf,recordPoints,stageLine,statesTable} from '../../../solutions/aam/integrated_operations/ui/planning/records_page.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

// The graph hears the pointer; nobody points here.
FakeElement.prototype.addEventListener??=()=>{};
FakeElement.prototype.getBoundingClientRect??=()=>({left:0,top:0,width:640,height:320});

const record=(id,speed,from='여의도',to='잠실')=>({run_id:id,created_at:'2026-12-12T16:30:23.781Z',vehicle:{id:'kp2a',label:'KP2A'},plan_id:'plan_'+id,
  departure:{name:from,datum:'VP001',deck_height_m:12},arrival:{name:to,datum:'VP002',deck_height_m:20},totals:{flight_duration_s:123},
  summary:{execution:{mode:'batch_precleared',plan_id:'plan_'+id},max_speed_mps:speed,duration_s:123}});
const states=[0,60,123].map(t=>({t,datum:'agl',altitude_m:t?300:0,speed_mps:t?40:0,battery_pct:90-t/10,distance_done_m:t*40}));
const settled=()=>new Promise(resolve=>setTimeout(resolve,0));

function page(service,more={}){
  const host=new FakeElement('main'),played=[],flown=[],bar={set(next){Object.assign(this,next);}};
  host.studioFrame={bar,scene(){}};
  const records=new RecordsPage({document:fakeDocument,window:{AbortController},host,
    service:{states:async id=>({run_id:id,states}),options:async()=>null,...service},onReplay:async run=>{played.push(run.run_id);},onFly:mission=>{flown.push(mission);},...more});
  records.start();
  return {records,host,played,flown,bar,rows:()=>host.querySelectorAll('.rec-row'),press:name=>host.querySelectorAll('button').find(button=>button.textContent===name).click()};
}

test('a list that does not come, an empty one and a late answer after leaving each say what they are',async()=>{
  const late=Promise.withResolvers();let asked=0,planned=0;
  const h=page({runs:async()=>{asked++;if(asked===1)throw Error('offline');return asked===2?{runs:[]}:late.promise;}},{onPlan:()=>{planned++;}});
  await settled();
  assert.match(h.records.empty.textContent,/비행 기록 불러오기 실패/);
  h.press('다시 시도');await settled();
  assert.match(h.records.empty.textContent,/비행 기록 없음/);
  assert.deepEqual([h.bar.tools,h.bar.primary],[[],null],'nothing to press that does nothing');
  h.press('임무 생성');assert.equal(planned,1);
  h.records.activate();h.records.deactivate();
  late.resolve({runs:[record('late',20)]});await settled();
  assert.equal(h.rows().length,0,'an answer after leaving draws nothing');
  h.records.destroy();
});

test('two records stand beside each other with their states, a search narrows the list, and one press replays the first',async()=>{
  const read=[],runs=[record('a',21),record('b',29.5),record('c',36,'상암','잠실')];
  const h=page({runs:async()=>({runs:[...runs,{run_id:'manual',summary:{}}]}),states:async id=>{read.push(id);return {run_id:id,states};}});
  await settled();await settled();
  assert.deepEqual(h.rows().map(row=>row.getAttribute('data-record')),['a','b','c'],'a flight without a plan cannot be played and is not listed');
  assert.deepEqual(read,['a'],'only the record in hand is read');
  h.records.compare(true);await settled();
  assert.deepEqual(read,['a','b']);
  assert.match(h.records.numbers.textContent,/\+30 km\/h/);
  h.rows()[2].click();await settled();
  assert.match(h.records.numbers.textContent,/\+54 km\/h/,'the next one pressed becomes B');
  // Flights of two kinds of calculation are not the same evidence: the table names both.
  runs[0].summary.engine='native-fastphysics-simpleflight';runs[2].summary.engine='kinematic-plan-integrator';h.records.paintTable();
  assert.match(h.records.numbers.textContent,/6자유도경로 계산/);
  h.records.search.input.value='상암';h.records.search.input.oninput();
  assert.deepEqual(h.rows().map(row=>row.getAttribute('data-record')),['c']);
  await h.records.replay();
  assert.deepEqual(h.played,['a']);
  h.records.destroy();
});

test('a record whose states are missing says so and is asked for again; a running day keeps the replay back',async()=>{
  let broken=true,busy=false,back=0;
  const h=page({runs:async()=>({runs:[record('a',21),record('b',29.5)]}),states:async id=>{if(broken)throw Error('gone');return {run_id:id,states};}},
    {busy:()=>busy,onReturn:()=>{back++;}});
  await settled();await settled();
  assert.match(h.records.chartHost.textContent,/기록 상세 불러오기 실패/);
  broken=false;h.press('다시 시도');await settled();await settled();
  assert.doesNotMatch(h.records.chartHost.textContent,/실패/);
  busy=true;await h.records.replay();
  assert.deepEqual(h.played,[]);
  assert.match(h.records.note.textContent,/다중 운용 진행 중/);
  h.press('다중 운용으로 돌아가기');assert.equal(back,1);
  h.records.destroy();
});

test('a flight of a room stands in the same list with its numbers, and every flight can be flown again',async()=>{
  const flight={way:'free',control:'manual',modelId:'kp2a',name:'KP-2A',exterior:'wheels',from:'vertiport_vp002',to:null,passengers:0,seconds:95,metres:1200,battery:97.5,end:'crashed',at:Date.parse('2026-12-20T03:00:00Z'),runId:null};
  const twice={...flight,way:'plan',to:'vertiport_vp001',at:flight.at-1,runId:'a'};
  const h=page({runs:async()=>({runs:[record('a',21)]}),flights:()=>[flight,twice],choices:async()=>({places:{items:[{id:'vertiport_vp002',name:'잠실'}]},groups:[{items:[{modelId:'kp2a',exterior:'wheels',name:'KP-2A',preview:'/a.webp'}]}]})});
  await settled();await settled();
  assert.deepEqual(h.rows().map(row=>row.getAttribute('data-record')),['flight_'+flight.at,'a'],'the newest first, a record of the server once');
  assert.match(h.rows()[0].textContent,/잠실.*KP-2A, 직접/);
  assert.match(h.records.numbers.textContent,/비행 종료충돌.*1:35.*97\.5 %/);
  assert.equal(h.bar.primary.label,'다시 비행','nothing was recorded that could be played');
  h.bar.primary.press();
  assert.deepEqual(h.flown,[{modelId:'kp2a',exterior:'wheels',name:'KP-2A',from:'vertiport_vp002',to:null,control:'manual',passengers:0,start:true}]);
  h.rows()[1].click();await settled();
  assert.equal(h.bar.primary.label,'다시 보기');assert.deepEqual(h.bar.tools.map(tool=>tool.id),['compare','again']);
  h.records.destroy();
});

test('one flight has one time and one way: a record without passengers counts from the take-off to the touchdown, the way on the ground stands in the table',async()=>{
  const summary={execution:{mode:'batch_precleared'},flight_duration_s:480.3,distance_m:15347.4,stage_states:{gate_out:985,takeoff:97,cruise:1295,landing:140,gate_in:612}},totals={flight_duration_s:799.8,air_distance_m:15046.9};
  const pad={...record('pad',21),vehicle:{label:'KP2A',passengers:0},summary,totals},full={...record('full',21),vehicle:{label:'KP2A',passengers:2},summary,totals};
  const way=[[0,'gate_out',0],[196.9,'takeoff',0],[400,'cruise',300],[677.2,'landing',0],[700,'gate_in',0],[799.8,'charge',0]].map(([t,stage,altitude_m])=>({t,stage,altitude_m,datum:'agl'}));
  const h=page({runs:async()=>({runs:[pad,full]}),states:async id=>({run_id:id,states:way})});
  await settled();await settled();
  assert.match(h.rows()[0].textContent,/8:00/);assert.match(h.rows()[1].textContent,/13:20/);
  assert.match(h.records.numbers.textContent,/비행 시간8:00총 시간, 지상 이동 포함13:20비행 거리15\.0 km/);
  const times=run=>recordPoints(run,{run_id:run.run_id,states:way},GRAPHS[0]).map(([t])=>Math.round(t));
  assert.deepEqual(times(pad),[0,203,480]);assert.deepEqual(times(full),[0,197,400,677,700,800]);
  h.rows()[1].click();await settled();
  assert.match(h.records.numbers.textContent,/비행 시간13:20공중 비행 시간8:00비행 거리15\.0 km/);
  assert.ok(stageLine(full).length>stageLine(pad).length,'nothing of the ground in the small line either');
  h.records.destroy();
});

test('the small line of a flight rises and sinks by the time of its stages, and a mission is read out of a record',()=>{
  assert.equal(stageLine({}),'');
  const line=stageLine({summary:{stage_states:{takeoff:1,climb:2,cruise:5,descent:1,landing:1}}});
  assert.match(line,/^M0\.0 22\.0L/);assert.match(line,/100\.0 22\.0$/);assert.doesNotMatch(line,/NaN/);
  assert.deepEqual(missionOf({departure:{vertiport:'VP001'},arrival:{datum:'deck:VP002'},control_mode:'manual'},{id:'kp2a_skid',name:'KP-2A 스키드'}),
    {plan:'kp2a_skid',name:'KP-2A 스키드',from:'vertiport_vp001',to:'vertiport_vp002',control:'manual',start:true});
});

test('a record of the server can be saved as a table, a flight of this browser has only its numbers; both can be deleted',async()=>{
  const flight={way:'free',control:'manual',modelId:'kp2a',name:'KP-2A',from:'vertiport_vp002',to:null,passengers:0,seconds:95,metres:1200,battery:97.5,end:'landed',at:Date.parse('2026-12-20T03:00:00Z')};
  const h=page({runs:async()=>({runs:[record('a',21)]}),flights:()=>[flight]}),off=()=>h.bar.menu.map(row=>Boolean(row.disabled));
  await settled();await settled();
  assert.deepEqual([h.records.picked[0].flight,off()],[flight,[true,false]]);
  h.rows()[1].click();assert.deepEqual(off(),[false,false]);
  assert.equal(statesTable([{t:0,stage:'climb'},{t:1,speed_mps:2.5,stage:'a,"b"',point:[1]}]),'t,stage,speed_mps\r\n0,climb,\r\n1,"a,""b""",2.5');
  h.records.destroy();
});
