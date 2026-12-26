// The page 비행 기록: its list, two records beside each other, and what it says when the list or a record does not come.
import test from 'node:test';
import assert from 'node:assert/strict';
import {RecordsPage} from '../../../solutions/aam/integrated_operations/ui/planning/records_page.js';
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
  const host=new FakeElement('main'),played=[];
  const records=new RecordsPage({document:fakeDocument,window:{AbortController},host,
    service:{states:async id=>({run_id:id,states}),options:async()=>null,...service},onReplay:async run=>{played.push(run.run_id);},...more});
  records.start();
  return {records,host,played,rows:()=>host.querySelectorAll('.rec-row'),press:name=>host.querySelectorAll('button').find(button=>button.textContent===name).click()};
}

test('a list that does not come, an empty one and a late answer after leaving each say what they are',async()=>{
  const late=Promise.withResolvers();let asked=0,planned=0;
  const h=page({runs:async()=>{asked++;if(asked===1)throw Error('offline');return asked===2?{runs:[]}:late.promise;}},{onPlan:()=>{planned++;}});
  await settled();
  assert.match(h.records.empty.textContent,/비행 기록 불러오기 실패/);
  h.press('다시 시도');await settled();
  assert.match(h.records.empty.textContent,/저장된 비행 기록 없음/);
  h.press('계획 비행');assert.equal(planned,1);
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
  assert.match(h.records.table.textContent,/\+8\.5 m\/s/);
  h.rows()[2].click();await settled();
  assert.match(h.records.table.textContent,/\+15\.0 m\/s/,'the next one pressed becomes B');
  // Flights of two kinds of calculation are not the same evidence: the table names both.
  runs[0].summary.engine='native-fastphysics-simpleflight';runs[2].summary.engine='kinematic-plan-integrator';h.records.paintTable();
  assert.match(h.records.table.textContent,/6자유도 \(FastPhysics\)경로 계산/);
  h.records.search.value='상암';h.records.search.oninput();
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
  assert.match(h.records.note.textContent,/다수 비행 진행 중/);
  h.press('다수 비행으로 돌아가기');assert.equal(back,1);
  h.records.destroy();
});
