import test from 'node:test';
import assert from 'node:assert/strict';
import {bindVdtPilotWorker} from '../../../solutions/aam/flight_simulation/ui/vdt_pilot_worker.js';
import {VdtFlightSocket} from '../../../solutions/aam/flight_simulation/ui/vdt_flight_socket.js';

const origin = 1700000000000;
const neutral = {forward: 0, right: 0, climb: 0, yaw: 0};
const pullUp = {type: 'input', input: {...neutral, climb: 1}};
const release = {type: 'input', input: neutral};

function flightWorker(options={}) {
  let elapsed = 0, timerId = 0, socket;
  const timers = new Map(), wire = [], events = [];
  const scope = {
    performance: {timeOrigin: origin, now: () => elapsed},
    postMessage: event => events.push(event),
    close() {},
    setTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, {at: elapsed + delay, callback});
      return id;
    },
    clearTimeout: id => timers.delete(id),
  };
  class Socket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = 0; }
    send(data) {
      assert.equal(this.readyState, Socket.OPEN);
      wire.push({at: elapsed, packet: JSON.parse(data)});
    }
    addEventListener(type, fn) { this['on' + type] = fn; }
    close() { this.readyState = 3; this.onclose?.({}); }
  }
  bindVdtPilotWorker(scope, Socket);
  const post = data => scope.onmessage({data});
  post({type: 'connect', url: 'ws://localhost/test-flight',...options});
  socket.readyState = Socket.OPEN;
  socket.onopen({});
  function advance(ms) {
    const end = elapsed + ms;
    while (timers.size) {
      const [id, job] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (job.at > end) break;
      timers.delete(id);
      elapsed = job.at;
      job.callback();
    }
    elapsed = end;
  }
  return {advance, wire, events, socket, post, now: () => origin + elapsed,
    send: (packet, issuedAt = origin + elapsed) =>
      post({type: 'send', data: JSON.stringify(packet), issuedAt})};
}

test('touch expires during a busy frame and a late heartbeat cannot restart the old gesture', () => {
  const f=flightWorker();
  const send=(touch,issuedAt=f.now(),packet=pullUp)=>f.post({type:'send',data:JSON.stringify(packet),touch,issuedAt});
  send(1);
  for(let i=0;i<10;i++){f.advance(70);send(1);}
  assert.deepEqual(f.wire.at(-1).packet,pullUp,'a held finger continues while the page answers');
  const mark=f.now();
  f.advance(820);
  assert.deepEqual(f.wire.at(-1).packet,release);
  assert.ok(origin+f.wire.at(-1).at-mark<=200);
  const n=f.wire.length;
  send(1);send(2,mark);
  f.advance(200);
  assert.equal(f.wire.length,n,'old input and an expired movement cannot become live again');
  send(3);
  assert.deepEqual(f.wire.at(-1).packet,pullUp);
  send(undefined,f.now(),release);
  assert.deepEqual(f.wire.at(-1).packet,release);
});

test('a congested uplink keeps only the latest touch vector and never queues it behind release', () => {
  const f=flightWorker();
  const push=(touch,right)=>f.post({type:'send',data:JSON.stringify({type:'input',input:{...neutral,right}}),touch,issuedAt:f.now()});
  push(1,.1);
  f.socket.bufferedAmount=70;
  for (let n=2;n<=9;n++){f.advance(8);push(n,n/10);}
  f.advance(40);
  assert.deepEqual(f.wire.map(row=>row.packet.input.right),[.1]);
  f.socket.bufferedAmount=0;
  f.advance(17);
  assert.deepEqual(f.wire.map(row=>row.packet.input.right),[.1,.9]);
  f.socket.bufferedAmount=60;
  push(10,-1);f.advance(25);
  f.send(release);
  assert.deepEqual(f.wire.at(-1).packet,release);
  f.socket.bufferedAmount=0;f.advance(400);
  assert.deepEqual(f.wire.map(row=>row.packet.input.right),[.1,.9,0]);
});

test('a touch that expires before the socket drains cannot start after it clears',()=>{
  const f=flightWorker();
  f.socket.bufferedAmount=1;
  f.post({type:'send',data:JSON.stringify(pullUp),touch:1,issuedAt:f.now()});
  f.advance(200);
  f.socket.bufferedAmount=0;
  f.advance(200);
  assert.deepEqual(f.wire.map(row=>row.packet),[release]);
});

test('touch-capable drone flights keep the same keyboard sampling while protecting fingers', () => {
  const f=flightWorker({repeatKeys:false});
  f.send(pullUp);f.advance(400);
  assert.equal(f.wire.length,1);
  f.post({type:'send',data:JSON.stringify(pullUp),touch:2,issuedAt:f.now()});
  f.advance(210);
  assert.deepEqual(f.wire.at(-1).packet,release);
  f.post({type:'send',data:JSON.stringify(pullUp),touch:3,issuedAt:f.now()});
  f.send({...pullUp,input:{...neutral,right:1}});
  const count=f.wire.length;
  f.advance(250);
  assert.equal(f.wire.length,count);
  assert.equal(f.wire.at(-1).packet.input.right,1);
});

test('worker holds R through a 2.6 second render stall without repeating adjacent actions', () => {
  const f = flightWorker();
  const start = {type: 'start', family: 'vdt'};
  const normal = {type: 'action', action: 'mode', value: 'normal'};
  f.send(start);
  f.send(normal);
  f.send(pullUp);
  f.advance(2600);
  assert.deepEqual(f.wire.slice(0, 3).map(item => item.packet), [start, normal, pullUp]);
  const held = f.wire.slice(2);
  assert.ok(held.length > 2);
  for (let i = 1; i < held.length; i++) {
    assert.deepEqual(held[i].packet, pullUp);
    assert.ok(held[i].at - held[i - 1].at < 360, 'server deadman must receive the held axes');
  }
  assert.ok(2600 - held.at(-1).at < 360);
});

test('fresh UI input renews the lease, an expired queued input cannot revive it', () => {
  const f = flightWorker();
  const original = f.now();
  f.send(pullUp);
  f.advance(2500);
  f.send(pullUp);
  f.advance(2400);
  assert.deepEqual(f.wire.at(-1).packet, pullUp);
  f.advance(900);
  assert.deepEqual(f.wire.at(-1).packet, release);
  assert.ok(f.wire.filter(item => item.packet.input?.climb).every(item => item.at < 5500));
  const afterExpiry = f.wire.length;
  f.send(pullUp, original);
  f.advance(750);
  assert.ok(f.wire.slice(afterExpiry).every(item => !item.packet.input?.climb));
  f.send(pullUp);
  assert.deepEqual(f.wire.at(-1).packet, pullUp);
});

test('a delayed but valid input only holds for the time left on its original lease', () => {
  const f = flightWorker();
  const issuedAt = f.now();
  f.advance(2550);
  f.send(pullUp, issuedAt);
  assert.deepEqual(f.wire.at(-1).packet, pullUp);
  f.advance(550);
  assert.deepEqual(f.wire.at(-1).packet, release);
  assert.ok(f.wire.filter(item => item.packet.input?.climb).every(item => item.at < 3000));
});

test('key release and assisted flight actions cancel the held input before acting', () => {
  const actions = ['pause', 'land', 'return'].map(action => ({type: 'action', action}));
  for (const stop of [release, ...actions]) {
    const f = flightWorker();
    f.send(pullUp);
    f.advance(200);
    const mark = f.wire.length;
    f.send(stop);
    f.advance(400);
    const after = f.wire.slice(mark).map(item => item.packet);
    assert.deepEqual(after, stop.type === 'action' ? [release, stop] : [release]);
  }
});

test('closing, losing, or replacing a flight socket cannot replay a held command', () => {
  for (const cause of ['close', 'disconnect', 'error']) {
    const old = flightWorker();
    old.send(pullUp);
    old.advance(200);
    const mark = old.wire.length;
    if (cause === 'close') old.post({type: 'close'});
    else if (cause === 'disconnect') old.socket.close();
    else old.socket.onerror({});
    old.advance(500);
    assert.ok(old.wire.slice(mark).every(item => !item.packet.input?.climb), cause);
    if (cause === 'close') assert.deepEqual(old.wire[mark]?.packet, release);
    const next = flightWorker();
    next.advance(500);
    assert.equal(next.wire.length, 0, 'the next flight starts neutral');
    next.send(pullUp);
    assert.deepEqual(next.wire.at(-1).packet, pullUp);
  }
});

test('a late close or state frame from the old worker stays isolated from the replacement flight', () => {
  const workers = [];
  class Worker {
    constructor() { this.sent = []; workers.push(this); }
    postMessage(message) { this.sent.push(message); }
    terminate() { this.terminated = true; }
    deliver(message) { this.onmessage({data: message}); }
  }
  const window = {Worker, WebSocket: {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3},
    performance: {timeOrigin: origin, now: () => 55}, setTimeout: () => 1, clearTimeout() {}};
  const url = new URL('ws://localhost/flight');
  const old = new VdtFlightSocket(window, url);
  const [one] = workers;
  one.deliver({type: 'open'});
  old.send(JSON.stringify(pullUp));
  assert.equal(one.sent.at(-1).issuedAt, origin + 55);
  old.send(JSON.stringify(pullUp),7);
  assert.equal(one.sent.at(-1).touch,7);
  assert.deepEqual(JSON.parse(one.sent.at(-1).data),pullUp,'touch revision stays local to the browser');
  old.close();
  const next = new VdtFlightSocket(window, url);
  const two = workers[1];
  const observed = [];
  old.onmessage = event => observed.push(['old', event.data]);
  next.onmessage = event => observed.push(['new', event.data]);
  two.deliver({type: 'open'});
  assert.deepEqual(two.sent, [{type: 'connect', url: url.href, repeatKeys:true}]);
  one.deliver({type: 'message', data: 'old frame'});
  one.deliver({type: 'close'});
  two.deliver({type: 'message', data: 'new frame'});
  assert.deepEqual(observed, [['new', 'new frame']]);
  assert.equal(one.terminated, true);
  assert.equal(next.readyState, window.WebSocket.OPEN);
  next.send(JSON.stringify(release));
  assert.equal(two.sent.at(-1).data, JSON.stringify(release));
});
