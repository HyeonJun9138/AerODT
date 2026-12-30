import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {fetchTilesOffThread, VWORLD_TILE_PATH} from '../../../visualization/web/offthread_tile_fetch.js';

// Cesium's side of the contract: Resource._Implementations.loadWithXhr(url,
// responseType, method, data, headers, deferred, overrideMimeType) settles the
// deferred and returns something with abort(); RequestErrorEvent carries the
// status, response and header text of a failed request.
function cesium() {
  const xhr = [];
  class RequestErrorEvent {constructor(statusCode, response, responseHeaders) {Object.assign(this, {statusCode, response, responseHeaders});}}
  const _Implementations = {
    loadWithXhr(url, responseType, method, data, headers, deferred) {
      const request = {url, responseType, deferred, aborted: false, abort() {this.aborted = true;}};
      xhr.push(request);
      return request;
    },
  };
  return {C: {Resource: {_Implementations}, RequestErrorEvent}, xhr};
}
// A worker stand-in: records what it is sent and answers when told to.
function fakeWorker() {
  const worker = {sent: [], postMessage(message) {this.sent.push(message);}};
  worker.reply = data => worker.onmessage({data});
  return worker;
}
const deferred = () => {
  const d = {settled: null};
  d.resolve = value => {d.settled ??= {value};};
  d.reject = error => {d.settled ??= {error};};
  return d;
};
const TILE = `${VWORLD_TILE_PATH}Seoul/Jung-gu/tileset.json?v=8&codec=bc`;

test('only the chosen aircraft reports its native XHR progress, with no new request or retained listener',()=>{
  const {C,xhr}=cesium(),worker=fakeWorker(),transport=C.Resource._Implementations;
  const send=transport.loadWithXhr;
  transport.loadWithXhr=(...args)=>Object.assign(new EventTarget(),send(...args));
  const handle=fetchTilesOffThread(C,{createWorker:()=>worker,base:'http://map.test/app'});
  const reports=[],url='/visual-assets/kp2a.glb?v=99';
  const unwatch=handle.watchBytes(url,v=>reports.push(v));
  const load=path=>transport.loadWithXhr(path,'arraybuffer','GET',undefined,{},deferred());
  const other=load('/visual-assets/kp2a.glb?v=98'),model=load('http://map.test'+url);
  const sendProgress=(target,known)=>target.dispatchEvent(Object.assign(new Event('progress'),{loaded:700,total:900,lengthComputable:known}));
  sendProgress(other,true);sendProgress(model,false);sendProgress(model,true);
  unwatch();sendProgress(model,true);
  assert.deepEqual(reports,[{loaded:700,total:0},{loaded:700,total:900}]);
  assert.equal(xhr.length,2);
  assert.equal(worker.sent.length,0);
  handle.release();
});

test('V-World tile GETs go to the worker and settle as XHR would; everything else keeps XHR', () => {
  const {C, xhr} = cesium(), worker = fakeWorker();
  const handle = fetchTilesOffThread(C, {createWorker: () => worker, base: 'http://map.test/app'});
  assert.ok(handle); assert.equal(fetchTilesOffThread(C, {createWorker: () => {throw new Error('twice');}}), handle, 'installed once');
  const load = C.Resource._Implementations.loadWithXhr;
  const body = new ArrayBuffer(8), a = deferred(), b = deferred(), c = deferred(), d = deferred(), e = deferred();
  load(TILE, 'text', 'GET', undefined, {Accept: 'application/json'}, a);
  load(`${VWORLD_TILE_PATH}Seoul/Jung-gu/x.b3dm`, 'arraybuffer', undefined, undefined, undefined, b);
  load(`${VWORLD_TILE_PATH}a.b3dm`, 'arraybuffer', 'GET', undefined, undefined, c);
  load(`${VWORLD_TILE_PATH}b.b3dm`, 'arraybuffer', 'GET', undefined, undefined, d);
  load('/imagery/1/2/3.jpg', 'blob', 'GET', undefined, undefined, e);         // not a V-World 3D path
  load(`${VWORLD_TILE_PATH}c.json`, 'json', 'GET', undefined, undefined, deferred()); // a response type left to XHR
  load(`${VWORLD_TILE_PATH}d.json`, 'text', 'POST', '{}', undefined, deferred());      // not a plain GET
  assert.equal(worker.sent.length, 4);
  assert.equal(xhr.length, 3);
  assert.deepEqual(worker.sent[0], {id: 1, url: `http://map.test${TILE}`, responseType: 'text', headers: {Accept: 'application/json'}});
  worker.reply({id: 1, status: 200, body: '{"root":{}}', timing: {name: `http://map.test${TILE}`, duration: 12}});
  worker.reply({id: 2, status: 200, body});
  worker.reply({id: 3, status: 404, error: true, body: new ArrayBuffer(0), headers: 'content-type: text/plain\r\n'});
  worker.reply({id: 4, error: true, network: true});
  assert.deepEqual(a.settled, {value: '{"root":{}}'});
  assert.equal(b.settled.value, body, 'the transferred body itself');
  assert.equal(c.settled.error.statusCode, 404);
  assert.equal(c.settled.error.responseHeaders, 'content-type: text/plain\r\n');
  assert.ok(d.settled.error instanceof C.RequestErrorEvent && d.settled.error.statusCode === undefined, 'a network failure, as XHR onerror reports it');
  assert.equal(e.settled, null, 'the XHR request is untouched');
  assert.deepEqual(handle.timings().map(t => t.duration), [12]);
  assert.equal(handle.stats().done, 4);
});

test('the same building is fetched under one address across local height datums', () => {
  const {C, xhr} = cesium(), worker = fakeWorker();
  fetchTilesOffThread(C, {createWorker: () => worker, base: 'http://map.test/app'});
  const load = C.Resource._Implementations.loadWithXhr;
  const mesh = VWORLD_TILE_PATH + 'Seoul/Yongsan-gu/B_1_64_72.b3dm?v=6&codec=bc&texture=overview';
  for (const lift of ['25.8','25.9']) load(mesh + '&lift=' + lift, 'arraybuffer', 'GET', undefined, undefined, deferred());
  load(TILE + '&lift=32', 'text', 'GET', undefined, undefined, deferred());
  load('https://other.test' + mesh + '&lift=30', 'arraybuffer', 'GET', undefined, undefined, deferred());
  assert.deepEqual(worker.sent.map(m => m.url), [
    'http://map.test' + mesh, 'http://map.test' + mesh, 'http://map.test' + TILE, 'https://other.test' + mesh + '&lift=30',
  ]);
  worker.onerror(new Error('interrupted'));
  assert.equal(xhr[0].url, worker.sent[0].url);
});

test('a cancelled request stops in the worker and its late answer is ignored', () => {
  const {C} = cesium(), worker = fakeWorker();
  fetchTilesOffThread(C, {createWorker: () => worker, base: 'http://map.test/'});
  const a = deferred();
  const request = C.Resource._Implementations.loadWithXhr(`${VWORLD_TILE_PATH}x.b3dm`, 'arraybuffer', 'GET', undefined, undefined, a);
  request.abort();
  assert.deepEqual(worker.sent.at(-1), {id: 1, abort: true});
  worker.reply({id: 1, status: 200, body: new ArrayBuffer(4)});
  assert.equal(a.settled, null, 'the scheduler, not the transport, settles a cancelled request');
});

test('a failed worker hands waiting and later requests to XHR', () => {
  const {C, xhr} = cesium(), worker = fakeWorker();
  const handle = fetchTilesOffThread(C, {createWorker: () => worker, base: 'http://map.test/'});
  const a = deferred(), b = deferred();
  const first = C.Resource._Implementations.loadWithXhr(`${VWORLD_TILE_PATH}x.b3dm`, 'arraybuffer', 'GET', undefined, undefined, a);
  worker.onerror(new Error('worker died'));
  assert.equal(xhr.length, 1, 'the waiting request went to XHR');
  xhr[0].deferred.resolve('from xhr');
  assert.deepEqual(a.settled, {value: 'from xhr'});
  C.Resource._Implementations.loadWithXhr(`${VWORLD_TILE_PATH}y.b3dm`, 'arraybuffer', 'GET', undefined, undefined, b);
  assert.equal(xhr.length, 2, 'later requests use XHR');
  assert.equal(handle.stats().pending, 0);
  first.abort();
  assert.equal(xhr[0].aborted, false, 'a settled request is not aborted');
});

test('release returns loadWithXhr to Cesium', () => {
  const {C} = cesium(), original = C.Resource._Implementations.loadWithXhr;
  const handle = fetchTilesOffThread(C, {createWorker: () => fakeWorker(), base: 'http://map.test/'});
  handle.release();
  assert.equal(C.Resource._Implementations.loadWithXhr, original);
  assert.equal(C.Resource._Implementations.aerodtOffThreadFetch, undefined);
});

test('fresh clients get nearby metadata together, never another codec, mesh or origin',async()=>{
  const {C}=cesium(),worker=fakeWorker();
  const handle=fetchTilesOffThread(C,{createWorker:()=>worker,base:'https://map.test/'});
  handle.prepareIndex(126.978,37.5656,'bc');
  handle.prepareIndex(NaN,0,'bc');
  assert.deepEqual(worker.sent,[{index:'/api/visualization/vworld/3d-index/12698/3757.json?v=9&codec=bc'}]);
  handle.prepareIndex(126.978,37.5656,'astc');
  assert.deepEqual(worker.sent[1],{index:'/api/visualization/vworld/3d-index/12698/3757.json?v=10&codec=astc'});
  const output=[],network=[],origin='https://map.test';
  const self={location:{origin},postMessage:value=>output.push(value)};
  const doc=TILE.replace('v=8','v=9'), text='{"root":{}}';
  const fetch=async path=>{
    network.push(path);
    if(path===worker.sent[0].index)return new Response(JSON.stringify({[doc]:text}));
    return new Response('ordinary');
  };
  const source=readFileSync(new URL('../../../visualization/web/tile_fetch_worker.js',import.meta.url),'utf8');
  let now=100;
  runInNewContext(source,{self,fetch,performance:{now:()=>now},AbortController,URL,TextEncoder,ArrayBuffer});
  const send=data=>self.onmessage({data});
  await send(worker.sent[0]);await send(worker.sent[0]);
  await send({id:1,url:origin+doc,responseType:'text'});
  await send({id:2,url:origin+doc,responseType:'arraybuffer'});
  assert.equal(network.length,1);
  assert.equal(output[0].body,text);assert.equal(output[0].indexHit,true);
  assert.equal(new TextDecoder().decode(output[1].body),text);
  for(const url of [origin+TILE,origin+doc.replace('&codec=bc',''),origin+doc.replace('.json','.b3dm'),'https://other.test'+doc]){
    await send({id:3,url,responseType:'text'});assert.equal(output.at(-1).body,'ordinary');
  }
  now+=3600000;
  await send({id:4,url:origin+doc,responseType:'text'});assert.equal(output.at(-1).body,'ordinary');
});
