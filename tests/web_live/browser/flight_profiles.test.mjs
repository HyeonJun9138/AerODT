import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument,FakeElement} from './fake_dom.mjs';
import {profileSamples,profilePath,profileValueAt} from '../../../solutions/aam/integrated_operations/ui/planning/flight_profiles.js';
import {mountFlightRecords} from '../../../solutions/aam/integrated_operations/ui/planning/flight_records.js';

const series=(id='one')=>({run_id:id,states:[0,1,2,3,4].map(t=>({t,speed_mps:t*2,battery_pct:100-t,distance_done_m:t*750}))});

test('stored samples share elapsed time without extending a shorter flight, gaps or null values',()=>{
  const samples=profileSamples('one',series());
  assert.equal(profileValueAt(samples,'speed_mps',1.1),2);
  assert.equal(profileValueAt(samples,'battery_pct',4),96);
  assert.equal(profileValueAt(samples,'distance_done_m',0),0);
  assert.equal(profileValueAt(samples,'battery_pct',4.1),null);
  const gapped=series();
  gapped.states[1].speed_mps=null;
  gapped.states[4].t=620;
  const partial=profileSamples('one',gapped);
  assert.equal(profileValueAt(partial,'speed_mps',1),null);
  assert.equal(profileValueAt(partial,'speed_mps',440),null);
  const path=profilePath(partial,'speed_mps',620,8);
  assert.equal(path.match(/M/g).length,3);
  assert.doesNotMatch(path,/NaN|Infinity/);
  assert.throws(()=>profileSamples('two',series()));
  assert.throws(()=>profileSamples('one',{run_id:'one',states:[]}));
  assert.throws(()=>profileSamples('one',{run_id:'one',states:[{t:2},{t:1}]}));
});

test('a long series produces a bounded plot retaining the first, last and a one-sample peak',()=>{
  const states=Array.from({length:40001},(_,i)=>({t:i/10,speed_mps:i===17117?99:i===40000?50:0}));
  const samples=profileSamples('long',{run_id:'long',states});
  const path=profilePath(samples,'speed_mps',4000,100);
  assert.ok(path.match(/[LM]/g).length<=1300);
  assert.match(path,/^M0,100/);
  assert.match(path,/,1L/);
  assert.match(path,/320,50$/);
  assert.equal(profileValueAt(samples,'speed_mps',1711.7),99);
});

async function records(read){
  const host=new FakeElement('div'),opens=[];
  const runs=['one','two','three.with.dot'].map(run_id=>({run_id,summary:{execution:{mode:'batch_precleared'}}}));
  await mountFlightRecords({document:fakeDocument,host,list:async()=>({runs}),readSeries:read,
    onOpen:id=>opens.push(id),current:()=>true});
  return {get:s=>host.querySelector(s),opens};
}
test('explicit plot loads selected series once and remains separate from the timeline and filters',async()=>{
  const calls=[];
  const {get,opens}=await records(async id=>{calls.push(id);return series(id);});
  get('#record-compare-one').click();
  get('#record-compare-two').click();
  assert.deepEqual(calls,[]);
  await get('#record-show-profiles').onclick();
  assert.deepEqual(calls,['one','two']);
  const cursor=get('#record-profile-time');
  cursor.value='2';cursor.oninput();
  assert.match(get('.record-profile-values').textContent,/4\.0/);
  get('#record-profile-battery_pct').click();
  assert.match(get('.record-profile-values').textContent,/98\.0/);
  const search=get('#record-search');
  search.value='none';search.oninput();assert.equal(get('#record-profile-time'),cursor);
  assert.deepEqual(opens,[]);
  assert.deepEqual(calls,['one','two']);
  get('.record-reference').querySelector('button').click();
  assert.equal(get('#record-profile-time'),null);
  await get('#record-show-profiles').onclick();
  assert.deepEqual(calls,['one','two']);
});

test('a stale plot cannot reappear under a new selection and a mismatched recording is retryable',async()=>{
  const first=Promise.withResolvers();let count=0;
  const {get}=await records(id=>++count===1?first.promise:Promise.resolve(series(count===2?'other':id)));
  get('#record-compare-one').click();
  const loading=get('#record-show-profiles').onclick();
  get('#record-compare-one').click();get('#record-compare-two').click();
  first.resolve(series());await loading;
  assert.equal(get('#record-profile-time'),null);
  await get('#record-show-profiles').onclick();
  assert.equal(get('#record-profile-time'),null);
  assert.match(get('.record-profile-status').textContent,/다시/);
  await get('#record-show-profiles').onclick();
  assert.ok(get('#record-profile-time'));
});

test('height charts keep each recorded reference, leave breaks and include negative observations', async()=>{
  const data=id=>({run_id:id,states:[
    {t:0,altitude_m:0,datum:'deck:VP1'},{t:1,altitude_m:20,datum:'deck:VP1'},
    {t:2,altitude_m:40,datum:'agl'},{t:3,altitude_m:80,datum:'agl'},
    {t:4,altitude_m:-4,datum:'msl'},{t:5,altitude_m:8,datum:'msl'},
    {t:6,altitude_m:9000},{t:7,altitude_m:1000,datum:'unspecified'},
  ]});
  const samples=profileSamples('one',data('one'));
  const path=profilePath(samples,'altitude_m',7,100,-100);
  assert.equal(path.match(/M/g).length,3);
  assert.match(path,/,52L/);
  assert.equal(profileValueAt(samples,'altitude_m',6),null);
  assert.equal(profileValueAt(samples,'altitude_m',7),null);
  const {get}=await records(async id=>data(id));
  get('#record-compare-one').click();await get('#record-show-profiles').onclick();
  const time=get('#record-profile-time');
  for(const [t,reference] of [[1,'이착륙장'],[3,'지면'],[4,'해수면'],[7,'—']]){
    time.value=String(t);time.oninput();
    assert.ok(get('.record-profile-values').textContent.includes(reference));
    assert.ok(time.getAttribute('aria-valuetext').includes(reference));
  }
});

test('records without a known height reference never offer an empty or guessed altitude plot',async()=>{
  const {get}=await records(async id=>series(id));
  get('#record-compare-one').click();await get('#record-show-profiles').onclick();
  assert.equal(get('#record-profile-altitude_m'),null);
  assert.ok(get('#record-profile-speed_mps'));
});
