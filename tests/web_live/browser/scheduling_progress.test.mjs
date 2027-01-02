import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument} from './fake_dom.mjs';
import {SchedulingProgress, progressCover, readPercent, runScheduleJob}
  from '../../../solutions/aam/integrated_operations/ui/planning/scheduling_progress.js';

test('the share is a whole number between nothing and all', () => {
  assert.deepEqual([140, NaN, 41.6, -42].map(readPercent), [100, 0, 42, 0]);
});

test('a job never goes backwards, keeps the last hundredth for its answer and tells of each move', () => {
  let moves = 0;
  const progress = new SchedulingProgress({onChange: () => moves++});
  assert.equal(progress.state, 'idle');
  progress.open('시간표 준비 중'); progress.set({percent: 70, message: '항로 계산 중'}); progress.set({percent: 12});
  assert.deepEqual([progress.state, progress.percent, progress.message], ['running', 70, '항로 계산 중']);
  progress.set({percent: 100}); assert.equal(progress.percent, 99);
  progress.done(); assert.deepEqual([progress.state, progress.percent], ['done', 100]);
  progress.set({percent: 20}); assert.equal(progress.percent, 100, 'a finished job takes nothing more');
  assert.equal(moves, 6);
  progress.open(); progress.fail('연결된 버티포트 쌍 없음'); assert.deepEqual([progress.state, progress.message], ['error', '연결된 버티포트 쌍 없음']);
  progress.close(); assert.equal(progress.state, 'idle');
});

test('the cover says what is being done and how far it is', () => {
  const cover = progressCover(fakeDocument, '시간표 생성'), meter = [...cover.root.walk()].find(node => node.getAttribute?.('role') === 'progressbar');
  cover.paint({percent: 42, message: '항로 계산 중'});
  assert.equal(meter.getAttribute('aria-valuenow'), '42'); assert.match(cover.root.textContent, /시간표 생성.*항로 계산 중, 42%/);
});

test('generation checks server review support before posting a preview and pins status to its own job', async () => {
  const events=[],progress=new Proxy({},{get:()=>()=>{}});
  const rpc=caps=>request=>runScheduleJob({request,progress,base:'/api/simulation/plans/multi',wait:async()=>{},
    getJSON:async url=>{
      events.push(['GET',url]);
      return url.includes('?')?{state:'done',review_id:'R1'}:caps;
    },
    sendJSON:async(method,url,body)=>{events.push([method,url,body]);return {job_id:'job 1'};}
  });
  await assert.rejects(rpc({})({demand:1}),/시간표 생성/);
  assert.equal(events.length,1);
  events.length=0;
  assert.equal((await rpc({review_supported:true})({demand:1})).review_id,'R1');
  assert.deepEqual(events,[['GET','/api/simulation/plans/multi/status'],
    ['POST','/api/simulation/plans/multi',{demand:1,review_only:true}],
    ['GET','/api/simulation/plans/multi/status?job_id=job%201']]);
});

test('applying a schedule whose day is already built never shows a progress, and a refusal is thrown to the caller', async () => {
  const run=(answer,states=[])=>{
    const events=[],progress={open:()=>events.push('open'),close:()=>events.push('close'),fail:()=>events.push('fail'),
      set:()=>{},setStages:()=>{}};
    const job=runScheduleJob({reviewId:'R 1',progress,base:'/multi',wait:async()=>{},
      getJSON:async url=>{events.push(url);return states.shift();},
      sendJSON:async(method,url)=>{events.push(`${method} ${url}`);if(answer instanceof Error)throw answer;return answer;}});
    return {job,events};
  };
  const ready=run({job_id:'J',state:'done',applied:{scenario_id:'S1'}});
  assert.deepEqual((await ready.job).applied,{scenario_id:'S1'});
  assert.deepEqual(ready.events,['POST /multi/review/R%201/apply'],'no status poll and nothing shown');

  const refused=run({job_id:'J',state:'error',error:'공유 시뮬레이션이 운항 중입니다'});
  await assert.rejects(refused.job,/운항 중/);
  assert.deepEqual(refused.events,['POST /multi/review/R%201/apply']);

  const busy=run(Object.assign(new Error('다른 비행계획 작업이 진행 중입니다'),{status:409}));
  await assert.rejects(busy.job,/진행 중/);
  assert.deepEqual(busy.events,['POST /multi/review/R%201/apply']);

  // A day that still has to be built is waited for with its progress shown.
  const slow=run({job_id:'J',state:'running',percent:70},[{state:'running',percent:80,stages:[]},{state:'done',applied:{scenario_id:'S2'},stages:[]}]);
  assert.deepEqual((await slow.job).applied,{scenario_id:'S2'});
  assert.deepEqual(slow.events,['POST /multi/review/R%201/apply','open','/multi/status?job_id=J','/multi/status?job_id=J','close']);

  const failed=run({job_id:'J',state:'running'},[{state:'error',error:'비행계획을 적용하지 못했습니다: 항로 변경'}]);
  await assert.rejects(failed.job,/항로 변경/);
  assert.deepEqual(failed.events.slice(-2),['/multi/status?job_id=J','close'],'the reason goes to the window, not a second screen');
});
