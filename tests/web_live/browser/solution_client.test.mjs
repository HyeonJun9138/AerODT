import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSolutions} from '../../../platform/web/shell/solution_client.js';

const catalog={schema_version:1,solutions:[]};
const failure=status=>Object.assign(new Error(status?`HTTP ${status}`:'signal is aborted without reason'),status?{status}:{});

test('the list of the home is asked for again after a late, lost or overloaded answer, with growing pauses',async()=>{
  const pauses=[],answers=[failure(),failure(503),failure(429),catalog];
  const get=async()=>{const next=answers.shift();if(next instanceof Error)throw next;return next;};
  assert.equal(await loadSolutions(get,{wait:async ms=>{pauses.push(ms);}}),catalog);
  assert.deepEqual(pauses,[1000,2000,4000]);
});

test('the last failure goes to the page, which offers its button',async()=>{
  let asked=0;const pauses=[];
  await assert.rejects(loadSolutions(async()=>{asked++;throw failure(503);},{wait:async ms=>{pauses.push(ms);}}),/HTTP 503/);
  assert.equal(asked,5);assert.deepEqual(pauses,[1000,2000,4000,8000]);
});

test('a refusal, a strange answer and a page that leaves are not asked again',async()=>{
  const never=async()=>assert.fail('asked again');
  await assert.rejects(loadSolutions(async()=>{throw failure(401);},{wait:never}),/HTTP 401/);
  await assert.rejects(loadSolutions(async()=>({schema_version:2}),{wait:never}),/알 수 없는/);
  const leaving=new AbortController();leaving.abort();
  await assert.rejects(loadSolutions(async()=>{throw failure();},{signal:leaving.signal,wait:never}));
  const page=new AbortController(),pending=loadSolutions(async()=>{throw failure(503);},{signal:page.signal});
  setImmediate(()=>page.abort(new Error('left')));
  await assert.rejects(pending,/left/);
});
