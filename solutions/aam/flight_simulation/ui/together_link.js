// 동시 접속 비행: this browser's seat in the server's room (solutions/aam/aircraft_analysis/vehicle_twin/together.py).
//
// The seat lasts as long as this socket. Joining is answered with the gate the flight starts from; after that the
// studio sends its own drawn aircraft about ten times a second (sendPose) and is told the others' (onPeers). Only
// where the aircraft are is carried: this screen's settings (time of day, weather look, quality, camera, sound)
// never leave it, and the others are drawn under them.
import {workspaceUrl} from '../../../../platform/web/shell/simulation_workspace.js';

export const TOGETHER_PATH = '/api/v1/uam/vehicle-twin/vdt/together';
const JOIN_TIMEOUT_MS = 15000;
const POSE_PERIOD_MS = 100;

export class TogetherLink {
  // `onPeers({count, capacity, peers})`, `onLost(message)` once the room is gone after joining.
  constructor(window, {nickname = '', model, exterior = null, onPeers = () => {}, onLost = () => {}} = {}) {
    Object.assign(this, {window, nickname, model, exterior, onPeers, onLost});
    this.seat = this.preview = null;
    this.count = 0;
    this.sentAt = -Infinity;
    this.closed = false;
  }

  get ticket() {return this.seat?.ticket ?? null;}
  get open() {return this.socket?.readyState === this.window.WebSocket.OPEN;}

  // Resolves with {seat, preview, count, capacity}; rejects with the room's own words (no free gate, server older).
  join(signal) {
    const endpoint = new this.window.URL(TOGETHER_PATH, this.window.location.href);
    workspaceUrl(endpoint, this.window);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = this.socket = new this.window.WebSocket(endpoint);
      const fail = message => {
        if (settled) return;
        settled = true;
        this.window.clearTimeout(timer);
        this.close();
        reject(Object.assign(new Error(message), {name: 'TogetherError'}));
      };
      const timer = this.window.setTimeout(() => fail('동시 접속 서버가 응답하지 않습니다. 다시 시도하세요.'), JOIN_TIMEOUT_MS);
      signal?.addEventListener('abort', () => fail('동시 접속을 취소했습니다.'), {once: true});
      socket.onopen = () => socket.send(JSON.stringify({type: 'join', nickname: this.nickname, model: this.model,
        exterior: this.exterior}));
      socket.onmessage = event => {
        let packet;
        try {packet = JSON.parse(event.data);} catch {return;}
        if (packet.type === 'error') {
          if (!settled) fail(packet.message || '동시 접속에 들어갈 수 없습니다.');
          else this.lose(packet.message);
          return;
        }
        if (packet.type === 'seat' && !settled) {
          settled = true;
          this.window.clearTimeout(timer);
          this.seat = packet.seat;
          this.preview = packet.preview;
          this.count = packet.count;
          resolve(packet);
          return;
        }
        if (packet.type === 'peers') {
          this.count = packet.count;
          this.onPeers(packet);
        }
      };
      socket.onclose = () => {
        if (!settled) fail('동시 접속 서버에 연결할 수 없습니다. 서버를 다시 시작했는지 확인하세요.');
        else this.lose();
      };
    });
  }

  lose(message) {
    if (this.closed) return;
    this.close();
    this.onLost(message || '동시 접속 연결 끊김, 혼자 비행 계속');
  }

  // At most ten a second; the studio calls this every frame with what it just drew.
  sendPose(pose, now = this.window.performance.now()) {
    if (!pose || !this.seat || !this.open || now - this.sentAt < POSE_PERIOD_MS) return false;
    this.sentAt = now;
    this.socket.send(JSON.stringify({type: 'pose', pose}));
    return true;
  }

  // Another exterior chosen at the gate, which the others draw from then on.
  sendLook(model, exterior = null) {
    if (model === this.model && exterior === this.exterior) return false;
    Object.assign(this, {model, exterior});
    if (!this.seat || !this.open) return false;
    this.socket.send(JSON.stringify({type: 'look', model, exterior}));
    return true;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    try {
      if (socket.readyState === this.window.WebSocket.OPEN) socket.send(JSON.stringify({type: 'leave'}));
      socket.close();
    } catch { /* already gone */ }
  }
}
