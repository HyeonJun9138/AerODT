import test from 'node:test';
import assert from 'node:assert/strict';
import {MapRest,MAP_REST_DELAY_MS,firstMapView} from '../../../platform/web/shell/map_rest.js';

test('loss while piloting pauses commands and defers retry while a separate studio covers the map',async()=>{
  const {mapGraphicsLoss}=await import('../../../platform/web/shell/map_rest.js');
  const seen=[];
  let covered=true;
  const loss=mapGraphicsLoss({covered:()=>covered,pause:()=>seen.push('pause'),show:message=>seen.push(message)});
  loss.expose();
  assert.deepEqual(seen,[]);
  loss.stop('reload');
  loss.stop('duplicate');
  loss.expose();
  assert.deepEqual(seen,['pause']);
  covered=false;
  loss.expose();loss.expose();
  assert.deepEqual(seen,['pause','reload']);
});

test('failure to send a pause over a closing transport still offers a map retry',async()=>{
  const {mapGraphicsLoss}=await import('../../../platform/web/shell/map_rest.js');
  const seen=[];
  const loss=mapGraphicsLoss({covered:()=>false,pause:()=>{throw Error('closed');},show:s=>seen.push(s)});
  loss.stop('lost');
  assert.deepEqual(seen,['lost']);
});

test('the shared view waits for demand, joins parallel entries and can retry an interrupted preparation',async()=>{
  let calls=0;
  const prepare=firstMapView(async()=>{
    if(++calls===1)throw Error('interrupted');
    return 'ready';
  });
  await Promise.resolve();
  assert.equal(calls,0);
  const attempt=prepare();
  assert.equal(attempt,prepare());
  await assert.rejects(attempt,/interrupted/);
  assert.equal(await prepare(),'ready');
  assert.equal(await prepare(),'ready');
  assert.equal(calls,2);
});

function clock(){
  let now=0,id=0;const timers=new Map();
  return {setTimer:(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},clearTimer:key=>timers.delete(key),
    advance(ms){now+=ms;for(const [key,timer] of [...timers])if(timer.at<=now){timers.delete(key);timer.fn();}},pending:()=>timers.size};
}

test('a studio starting over an unused globe keeps it idle until the first request for the map',()=>{
  const time=clock(),calls=[];
  const rest=new MapRest({initiallyCovered:true,apply:value=>calls.push(value),...time});
  rest.setCovered(true);
  assert.deepEqual(calls,[true]);
  assert.equal(time.pending(),0);
  const done=rest.hold();
  assert.deepEqual(calls,[true,false]);
  rest.setCovered(false);done();
  time.advance(MAP_REST_DELAY_MS*2);
  assert.deepEqual(calls,[true,false]);
  rest.setCovered(true);
  time.advance(MAP_REST_DELAY_MS);
  assert.deepEqual(calls,[true,false,true]);
});

test('a covered map rests after a short delay and wakes at once',()=>{
  const time=clock(),calls=[];
  const rest=new MapRest({apply:value=>calls.push(value),...time});
  rest.setCovered(true);
  assert.deepEqual(calls,[],'not straight away: a quick look at the cards keeps it drawn');
  time.advance(MAP_REST_DELAY_MS-1);assert.deepEqual(calls,[]);
  time.advance(1);assert.deepEqual(calls,[true]);
  rest.setCovered(true);time.advance(MAP_REST_DELAY_MS*2);assert.deepEqual(calls,[true],'said once');
  rest.setCovered(false);assert.deepEqual(calls,[true,false],'uncovered is immediate');
});

test('a quick cover and uncover never pauses the map',()=>{
  const time=clock(),calls=[];
  const rest=new MapRest({apply:value=>calls.push(value),...time});
  rest.setCovered(true);time.advance(400);rest.setCovered(false);time.advance(MAP_REST_DELAY_MS*3);
  assert.deepEqual(calls,[]);assert.equal(time.pending(),0);
});

test('work prepared behind the cover keeps the map drawn until it is released',()=>{
  const time=clock(),calls=[];
  const rest=new MapRest({apply:value=>calls.push(value),...time});
  rest.setCovered(true);time.advance(MAP_REST_DELAY_MS);assert.deepEqual(calls,[true]);
  const release=rest.hold();assert.deepEqual(calls,[true,false],'a domain entry behind the home wakes it');
  time.advance(MAP_REST_DELAY_MS*3);assert.deepEqual(calls,[true,false],'held');
  const second=rest.hold();release();release();
  time.advance(MAP_REST_DELAY_MS*3);assert.deepEqual(calls,[true,false],'one release each, still held by the second');
  second();time.advance(MAP_REST_DELAY_MS);assert.deepEqual(calls,[true,false,true]);
});

test('destroying at page hide tells the page nothing more',()=>{
  // The map is destroyed by its own pagehide handler, possibly first: waking it then threw.
  const time=clock(),calls=[];
  const rest=new MapRest({apply:value=>calls.push(value),...time});
  rest.setCovered(true);time.advance(MAP_REST_DELAY_MS);rest.destroy();
  assert.deepEqual(calls,[true]);
  rest.setCovered(false);rest.setCovered(true);time.advance(MAP_REST_DELAY_MS*2);rest.hold()();
  assert.deepEqual(calls,[true]);assert.equal(time.pending(),0);
});

test('the page marks a resting workspace for the windows that poll',async()=>{
  const {workspaceResting,markWorkspace}=await import('../../../platform/web/shell/map_rest.js');
  const document={documentElement:{dataset:{}}};
  assert.equal(workspaceResting(document),false);
  markWorkspace(document,true);assert.equal(document.documentElement.dataset.mapRest,'true');assert.equal(workspaceResting(document),true);
  markWorkspace(document,false);assert.equal('mapRest' in document.documentElement.dataset,false);assert.equal(workspaceResting(document),false);
  assert.equal(workspaceResting({}),false,'a page without a root is never resting');
});
