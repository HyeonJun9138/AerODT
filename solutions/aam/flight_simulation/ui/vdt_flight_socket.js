export function openVdtFlightSocket(window, endpoint, options) {
  if (window.Worker) {
    try {return new VdtFlightSocket(window, endpoint, options);}
    catch { /* A browser policy or an older engine may block module workers. */ }
  }
  return new window.WebSocket(endpoint);
}

export class VdtFlightSocket {
  constructor(window, endpoint, {repeatKeys=true}={}) {
    this.window = window;
    this.readyState = window.WebSocket.CONNECTING;
    this.worker = new window.Worker(new URL('./vdt_pilot_worker.js', import.meta.url), {type:'module',name:'vdt-pilot'});
    this.worker.onmessage = ({data:event}) => {
      if (event.type === 'close') {this.finish(); return;}
      if (this.readyState >= window.WebSocket.CLOSING) return;
      if (event.type === 'open') this.readyState = window.WebSocket.OPEN;
      this['on' + event.type]?.(event);
    };
    this.worker.onerror = event => {this.onerror?.(event); this.finish();};
    this.worker.postMessage({type:'connect',url:endpoint.href,repeatKeys});
  }
  send(data, touch) {
    if (this.readyState !== this.window.WebSocket.OPEN) return;
    const clock = this.window.performance;
    this.worker.postMessage({type:'send',data,touch,issuedAt:clock.timeOrigin + clock.now()});
  }
  close() {
    if (this.readyState >= this.window.WebSocket.CLOSING) return;
    this.readyState = this.window.WebSocket.CLOSING;
    this.worker.postMessage({type:'close'});
    this.closeTimer = this.window.setTimeout(() => this.finish(), 1000);
  }
  finish() {
    if (this.readyState === this.window.WebSocket.CLOSED) return;
    this.readyState = this.window.WebSocket.CLOSED;
    this.window.clearTimeout(this.closeTimer);
    this.worker.terminate();
    this.onclose?.();
  }
}
