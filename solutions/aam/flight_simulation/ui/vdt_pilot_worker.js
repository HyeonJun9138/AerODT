// Cesium can occupy the pilot window for longer than the flight connection's
// 360 ms watchdog. This worker owns that one connection for the flight.
const HEARTBEAT_MS = 80;
const INTENT_LEASE_MS = 3000;
// A stationary thumb is confirmed every 70 ms. A stalled renderer cannot
// report a finger lifting. Stop after two missed confirmations and allow
// only a fresh movement or a verified capture to re-arm that stick.
const TOUCH_LEASE_MS = 180;
const TOUCH_RETRY_MS = 16;
const NEUTRAL = JSON.stringify({type:'input',input:{forward:0,right:0,climb:0,yaw:0}});

export function bindVdtPilotWorker(scope, Socket) {
  let socket, held, expires, timer, finished = false, closing = false;
  let lastTouch = 0, endedTouch = 0, repeatKeys = true;
  const now = () => scope.performance.timeOrigin + scope.performance.now();
  const send = data => {if (socket?.readyState === Socket.OPEN) socket.send(data);};
  function release(neutral=true) {
    scope.clearTimeout(timer);
    timer = undefined;
    if (held && neutral) send(NEUTRAL);
    endedTouch = Math.max(endedTouch, lastTouch);
    lastTouch = 0;
    held = undefined;
  }
  function repeat() {
    timer = undefined;
    if (!held) return;
    if (now() >= expires) {release(); return;}
    // Only one changing stick vector should wait to leave the browser.
    // The next move overwrites held. Neutral and flight actions bypass
    // this check and cancel the retry when the gesture ends.
    const blocked = lastTouch && socket.bufferedAmount > 0;
    if (!blocked) send(held);
    timer = scope.setTimeout(repeat, Math.min(blocked ? TOUCH_RETRY_MS : HEARTBEAT_MS, Math.ceil(expires - now())));
  }
  function finish() {
    if (finished) return;
    finished = true;
    release();
    scope.postMessage({type:'close'});
    scope.close();
  }
  scope.onmessage = ({data:message}) => {
    if (finished || closing) return;
    if (message.type === 'connect' && !socket) {
      repeatKeys = message.repeatKeys !== false;
      socket = new Socket(message.url);
      socket.onopen = () => scope.postMessage({type:'open'});
      socket.onmessage = ({data}) => scope.postMessage({type:'message',data});
      socket.onerror = () => {
        closing = true;
        release();
        scope.postMessage({type:'error'});
        socket.close();
      };
      socket.onclose = finish;
      return;
    }
    if (message.type === 'close') {
      closing = true;
      release();
      if (socket) socket.close(); else finish();
      return;
    }
    if (message.type !== 'send' || socket?.readyState !== Socket.OPEN) return;
    const packet = JSON.parse(message.data);
    if (packet.type !== 'input') {
      if (packet.type === 'action' && ['pause','land','return'].includes(packet.action)) release();
      send(message.data);
      return;
    }
    if (!Object.values(packet.input).some(Boolean)) {
      if (held) release(); else send(message.data);
      return;
    }
    const time = now();
    if (held && time >= expires) release();
    const touch = message.touch || 0;
    if (!touch && !repeatKeys) {
      release(false);
      send(message.data);
      return;
    }
    if (touch && touch <= endedTouch) return;
    const deadline = Math.min(time, message.issuedAt) + (touch ? TOUCH_LEASE_MS : INTENT_LEASE_MS);
    if (!Number.isFinite(deadline) || deadline <= time) {
      endedTouch = Math.max(endedTouch, touch);
      return;
    }
    lastTouch = touch;
    expires = deadline;
    if (held === message.data) return;
    scope.clearTimeout(timer);
    held = message.data;
    repeat();
  };
}

if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  bindVdtPilotWorker(globalThis, WebSocket);
}
