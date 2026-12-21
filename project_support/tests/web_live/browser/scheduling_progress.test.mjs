import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {SchedulingProgress, readPercent, stageMeta, runScheduleJob}
  from '../../../../user_application/web/domains/uam/planning/scheduling_progress.js';

const web = new URL('../../../../user_application/web/', import.meta.url);
const sheet = readFileSync(new URL('styles.css', web), 'utf8');
const css = readFileSync(new URL('scheduling_progress.css', web), 'utf8');
const app = readFileSync(new URL('app.js', web), 'utf8');

function rule(selector) {
  const found = css.match(new RegExp(`(^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'));
  return found ? found[2] : '';
}
// One page per test: the shared fake document keeps whatever the last test put
// in it, and an overlay that is meant to be the only one on the page cannot be
// counted in a body somebody else has already used.
const page = () => ({createElement: tag => new FakeElement(tag),
  createElementNS: (_namespace, tag) => new FakeElement(tag), body: new FakeElement('body')});

function open(message) {
  const document = page();
  const progress = new SchedulingProgress({document, mount: document.body});
  progress.open(message);
  return {document, progress};
}
const find = (root, selector) => [...root.walk()].find(node => node.matches(selector));

test('the route and progressbar show the exact server percentage even at zero', () => {
  const {progress}=open();
  const meter=find(progress.root,'.sch-meter');
  assert.equal(readPercent(140),100);assert.equal(readPercent(NaN),0);
  assert.equal(readPercent(41.6),42);assert.equal(readPercent(-42),0);
  assert.equal(meter.getAttribute('role'),'progressbar');
  assert.equal(meter.getAttribute('aria-valuenow'),'0');
  progress.set({percent:42,message:'항로를 계산하는 중입니다 · 128/306'});
  assert.equal(meter.style.getPropertyValue('--fill'),'42%');
  assert.equal(meter.getAttribute('aria-valuenow'),'42');
  assert.equal(find(progress.root,'.sch-figure').textContent,'42');
  assert.equal(find(progress.root,'.sch-message').textContent,'항로를 계산하는 중입니다 · 128/306');
  assert.doesNotMatch(progress.root.textContent,/Scheduling/);
});

test('a background run stays live and only opens its review on request',()=>{
  let called=0;
  const {progress}=open();
  const fold=find(progress.root,'button#scheduling-fold');
  fold.click();
  assert.equal(progress.compact,true);
  progress.set({percent:71,message:'기체별 경로 확인 중'});
  assert.equal(progress.shown,71);
  fold.click();
  assert.equal(progress.compact,false);
  fold.click();
  progress.done('시간표 완성');
  progress.presentReview(()=>called++);
  assert.equal(progress.isOpen,true);assert.equal(called,0);
  const review=find(progress.root,'button#scheduling-review');
  review.click();review.click();
  assert.equal(called,1);assert.equal(progress.isOpen,false);
  progress.presentReview(()=>called++);
  assert.equal(called,2);
});

test('the percentage and the sentence are announced once', () => {
  const {progress} = open('비행계획을 준비하는 중입니다');
  assert.equal(progress.shell.tagName,'DIALOG');
  assert.equal(find(progress.root,'.sch-message').getAttribute('role'),'status');
  assert.equal(find(progress.root,'.sch-meter').getAttribute('role'),'progressbar');
  assert.equal(find(progress.root, '.sch-message').textContent, '비행계획을 준비하는 중입니다');
});

test('a status that arrives out of order does not pull the bar backwards', () => {
  const {progress} = open();
  progress.set({percent: 70});
  progress.set({percent: 12});
  assert.equal(find(progress.root, '.sch-figure').textContent, '70');
  assert.equal(progress.shown, 70);
});

test('finishing fills the bar, and a failure stays on screen with the reason', () => {
  const {progress} = open();
  progress.set({percent: 30});
  progress.done('비행계획을 적용했습니다');
  assert.equal(progress.root.getAttribute('data-state'), 'done');
  assert.equal(find(progress.root, '.sch-figure').textContent, '100');
  progress.close();
  const failed = open().progress;
  failed.fail('비행계획을 만들지 못했습니다', '연결된 버티포트 쌍이 없습니다');
  assert.equal(failed.root.getAttribute('data-state'), 'error');
  assert.equal(find(failed.root, '.sch-note').textContent, '연결된 버티포트 쌍이 없습니다');
  const button = find(failed.root, 'button#scheduling-close');
  assert.equal(button.hidden, false, 'a failure can be dismissed; a run in progress cannot');
  button.onclick();
  assert.equal(failed.isOpen, false);
});

test('opening twice leaves one of it, and closing takes it off the page', () => {
  const document = page();
  const progress = new SchedulingProgress({document, mount: document.body});
  progress.open(); progress.open();
  assert.equal([...document.body.walk()].filter(node => node.matches('section#scheduling')).length, 1);
  progress.close();
  assert.equal([...document.body.walk()].filter(node => node.matches('section#scheduling')).length, 0);
  assert.equal(progress.isOpen, false);
});

test('the sheet the page loads pulls the overlay style in with it', () => {
  assert.match(sheet, /@import url\("\.\/scheduling_progress\.css"\);/);
});

test('the timetable uses the app palette, a compact layout, and respects reduced motion',()=>{
  assert.match(rule('.scheduling'),/var\(--adt-color-/);
  assert.match(css,/prefers-reduced-motion/);
  assert.match(css,/data-compact/);
  assert.doesNotMatch(css,/sch-ghost|sch-word/);
});

test('generation checks server review support before posting a preview and pins status to its own job', async () => {
  assert.match(app, /SchedulingProgress/, 'the page owns the overlay');
  const events=[],progress=new Proxy({},{get:()=>()=>{}});
  const rpc=caps=>request=>runScheduleJob({request,progress,base:'/api/simulation/plans/multi',wait:async()=>{},
    getJSON:async url=>{
      events.push(['GET',url]);
      return url.includes('?')?{state:'done',review_id:'R1'}:caps;
    },
    sendJSON:async(method,url,body)=>{events.push([method,url,body]);return {job_id:'job 1'};}
  });
  await assert.rejects(rpc({})({demand:1}),/시간표 검토/);
  assert.equal(events.length,1);
  events.length=0;
  assert.equal((await rpc({review_supported:true})({demand:1})).review_id,'R1');
  assert.deepEqual(events,[['GET','/api/simulation/plans/multi/status'],
    ['POST','/api/simulation/plans/multi',{demand:1,review_only:true}],
    ['GET','/api/simulation/plans/multi/status?job_id=job%201']]);
});

test('applying a schedule whose day is already built never covers the screen, and a refusal is thrown to the caller', async () => {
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
  assert.deepEqual(ready.events,['POST /multi/review/R%201/apply'],'no status poll and no overlay');

  const refused=run({job_id:'J',state:'error',error:'공유 시뮬레이션이 운항 중입니다'});
  await assert.rejects(refused.job,/운항 중/);
  assert.deepEqual(refused.events,['POST /multi/review/R%201/apply']);

  const busy=run(Object.assign(new Error('다른 비행계획 작업이 진행 중입니다'),{status:409}));
  await assert.rejects(busy.job,/진행 중/);
  assert.deepEqual(busy.events,['POST /multi/review/R%201/apply']);

  // A day that still has to be built is waited for behind the overlay, as before.
  const slow=run({job_id:'J',state:'running',percent:70},[{state:'running',percent:80,stages:[]},{state:'done',applied:{scenario_id:'S2'},stages:[]}]);
  assert.deepEqual((await slow.job).applied,{scenario_id:'S2'});
  assert.deepEqual(slow.events,['POST /multi/review/R%201/apply','open','/multi/status?job_id=J','/multi/status?job_id=J','close']);

  const failed=run({job_id:'J',state:'running'},[{state:'error',error:'비행계획을 적용하지 못했습니다: 항로 변경'}]);
  await assert.rejects(failed.job,/항로 변경/);
  assert.deepEqual(failed.events.slice(-2),['/multi/status?job_id=J','close'],'the reason goes to the window, not a second screen');
});

test('a running overlay reserves 100 percent for confirmed completion', () => {
  const {progress} = open();
  progress.set({percent: 100, message: '예측 준비'});
  assert.equal(progress.shown, 99);
  progress.done();
  assert.equal(progress.shown, 100);
});

test('the stages show done ticked with its time, the running one with its count, the rest waiting', () => {
  const document = {...fakeDocument, body: new FakeElement('body')};
  const progress = new SchedulingProgress({document, mount: document.body});
  progress.open('비행계획을 준비하는 중입니다');
  const stages = [
    {id: 'demand', label: '수요 생성', state: 'done', seconds: 0.4},
    {id: 'routes', label: '항로 계산', state: 'running', seconds: 3, count: {done: 24, total: 306}},
    {id: 'dispatch', label: '기체 배정', state: 'pending', seconds: null},
    {id: 'forecast', label: '기체 예측 준비', state: 'pending', seconds: null},
  ];
  progress.setStages(stages);
  const chips = progress.root.querySelectorAll('.sch-stage');
  assert.equal(chips.length, 4);
  assert.deepEqual(chips.map(chip => chip.getAttribute('data-state')), ['done', 'running', 'pending', 'pending']);
  assert.equal(chips[0].querySelector('.sch-stage-meta').textContent, '0.4초');
  assert.equal(chips[1].querySelector('.sch-stage-meta').textContent, '24/306, 3.0초');
  assert.equal(chips[2].querySelector('.sch-stage-meta').textContent, '');
  // The next poll updates the same chips rather than adding new ones.
  progress.setStages([{id: 'demand', label: '수요 생성', state: 'done', seconds: 0.4},
    {id: 'routes', label: '항로 계산', state: 'done', seconds: 12},
    {id: 'dispatch', label: '기체 배정', state: 'running', seconds: 1.2},
    {id: 'forecast', label: '기체 예측 준비', state: 'pending', seconds: null}]);
  const again = progress.root.querySelectorAll('.sch-stage');
  assert.equal(again.length, 4, 'chips keep their identity');
  assert.equal(again[1].getAttribute('data-state'), 'done');
  assert.equal(again[1].querySelector('.sch-stage-meta').textContent, '12초');
  assert.equal(again[2].querySelector('.sch-stage-meta').textContent, '1.2초');
  // A failure is named on the stage it happened in.
  assert.equal(stageMeta({state: 'error'}), '중단');
  assert.equal(stageMeta({state: 'pending', seconds: 5}), '', 'nothing while waiting');
  // Nothing to draw before open, and nothing after close.
  progress.close();
  assert.equal(progress.setStages(stages), undefined);
});

test('the foreground job covers the row download until the result takes focus',async()=>{
  const {progress}=open(),events=[];
  const state=await runScheduleJob({base:'/multi',request:{demand:{mode:'capacity',capacity_pct:50}},
    progress,wait:async()=>{},
    getJSON:async url=>url.includes('?')?{state:'done',review_id:'R'}:{review_supported:true,capacity_supported:true},
    sendJSON:async(method,path,body)=>{events.push(body);return {job_id:'J'};}});
  assert.equal(state.review_id,'R');
  assert.deepEqual(events,[{demand:{mode:'capacity',capacity_pct:50},review_only:true}]);
  assert.equal(progress.shown,100);
  assert.equal(progress.isOpen,true);
  await progress.presentReview(async reveal=>{
    await Promise.resolve();
    assert.equal(progress.isOpen,true);
    assert.equal(reveal(),true);
    assert.equal(progress.isOpen,false);
    assert.equal(reveal(),false);
  });
});

test('a failed result download releases its cover without closing the next job',async()=>{
  const {progress}=open();
  progress.done();
  await assert.rejects(progress.presentReview(async()=>{throw new Error('fetch');}),/fetch/);
  assert.equal(progress.isOpen,false);
  progress.open();progress.done();
  await progress.presentReview(async reveal=>{
    progress.open();
    assert.equal(reveal(),false);
  });
  assert.equal(progress.state,'running');
  progress.close();
});
