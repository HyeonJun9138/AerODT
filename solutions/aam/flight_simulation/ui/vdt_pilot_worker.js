// Cesium can occupy the pilot window for longer than the flight connection's
// 360 ms watchdog. This worker owns that one connection for the flight.
const HEARTBEAT_MS = 80;
const INTENT_LEASE_MS = 3000;
const NEUTRAL = JSON.stringify({type:'input',input:{forward:0,right:0,climb:0,yaw:0}});

export function bindVdtPilotWorker(scope, Socket) {
  let socket, held, expires, timer, finished = false, closing = false;
  const now = () => scope.performance.timeOrigin + scope.performance.now();
  const send = data => {if (socket?.readyState === Socket.OPEN) socket.send(data);};
  function release() {
    scope.clearTimeout(timer);
    timer = undefined;
    if (held) send(NEUTRAL);
    held = undefined;
  }
  function repeat() {
    timer = undefined;
    if (!held) return;
    if (now() >= expires) {release(); return;}
    send(held);
    timer = scope.setTimeout(repeat, Math.min(HEARTBEAT_MS, expires - now()));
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
    const deadline = Math.min(time, message.issuedAt) + INTENT_LEASE_MS;
    if (!Number.isFinite(deadline) || deadline <= time) return;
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
