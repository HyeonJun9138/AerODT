// The day that is running: its clock is driven and read from here. Play, pause, end and the speed are asked of the
// server, and every number is the server's answer. Nothing here works out where an aircraft is, and pausing the day is no
// hold for anybody: it stops the clock. What is seen of it is the strip at the foot of the map (running_strip.js).
import {workspaceResting} from '../../../../../platform/web/shell/map_rest.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

export const SPEEDS = [1, 2, 4, 6, 8, 10];
// How often it is asked what the day is doing. The map is redrawn from the live wire many times a second.
export const POLL_MS = 1000;
// Behind another page: enough for the word beside its row and to keep the control of the day.
export const REST_POLL_MS = 4000;
// How far the display clock may run past the status before it is not the same
// clock at all. A poll is a second or two; anything beyond a few minutes is two
// different days being read as one.
export const MAX_CLOCK_DRIFT_S = 300;
const STATUS_STALE_MS = 3000;

export function clockText(seconds) {
  if (!Number.isFinite(seconds)) return '--:--:--';
  const whole = Math.max(0, Math.round(seconds));
  return [whole / 3600, whole % 3600 / 60, whole % 60]
    .map(part => String(Math.floor(part)).padStart(2, '0')).join(':');
}
// A recording's length as the operator reads it back: minutes and seconds
// while it is short, hours once it is not.
export function elapsedText(milliseconds) {
  const whole = Math.max(0, Math.floor((Number(milliseconds) || 0) / 1000));
  const parts = [Math.floor(whole / 60) % 60, whole % 60].map(part => String(part).padStart(2, '0'));
  return whole >= 3600 ? [Math.floor(whole / 3600), ...parts].join(':') : parts.join(':');
}
export function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0초';
  const tenths = Math.round(seconds * 10) / 10;
  if (tenths < 60) return `${tenths}초`;
  const whole = Math.round(seconds);
  if (whole < 3600) {
    const minutes = Math.floor(whole / 60), rest = whole % 60;
    return rest ? `${minutes}분 ${rest}초` : `${minutes}분`;
  }
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}
const count = value => Number(value ?? 0).toLocaleString('ko-KR');

// The generated name already contains the flight count. Identify the day
// once in every entry and exit prompt, preserving user-supplied plan names.
function generatedDay(status) {
  if (!/^생성된 비행계획(?:,| \u00b7) [\d,]+편$/.test(status?.name) || !Number.isFinite(status.flights)) return '';
  return [status.date, `${count(status.flights)}편`].filter(Boolean).join(', ');
}

// What of a status is heard when it appears (shell/sound): the day over, the next day not
// planned, a flight failed, rows the disk refused, a speed this computer does not keep. A limit is of one day at one
// asked speed: lifted and laid again a minute later, it is the same one.
const writeErrors = status => status?.recording?.write_errors ?? 0;
export function statusMarks(status) {
  return {finished: status?.state === 'finished', error: Boolean(status?.next_day_error),
    failed: Boolean(status?.pilot_failures), unwritten: writeErrors(status) > 0,
    limit: status?.speed_limited ? `${status.scenario_id}|${status.requested_speed}` : null};
}

export class ScenarioControl {
  // stage(): where the strip stands. strip: makes what is seen of the day, {root, paint(status), clock(text), destroy()}.
  // onRecovery(what): a day that runs without its controls, or one that could not be put away: {id, label, name, press} or null.
  constructor({api, document = globalThis.document, mount = null, notify = () => {}, strip = null, onPaint = () => {}, onRecovery = () => {},
    onCapture = null, onRecord = null, fileName = () => '', onOpen = () => {}, onClose = () => {}, displayClock = () => null,
    onStatus = () => {}, departure = () => ({}), monotonicNow = () => globalThis.performance.now()}) {
    Object.assign(this, {api, document, mount, notify, strip, onPaint, onRecovery, onCapture, onRecord, fileName, onOpen, onClose, onStatus, departure});
    this.status = null; this.root = null; this.timer = null; this.busy = false; this.recovery = null;
    this.recording = false; this.recordingFrom = null; this.minimised = false;
    this.displayClock = displayClock; this.revision = 0; this.refreshing = false; this.monotonicNow = monotonicNow;
    this.lastCheckAt = null; this.checkFailed = false;
    // What of the day has been heard, so a state that stays for an hour is said once (announce).
    this.heard = null;
  }

  // ---- opening and closing ------------------------------------------------
  open(expected) {
    if(this.closePending)return this.closePending.then(()=>this.open(expected));
    if(this.openPending)return expected
      ? this.openPending.then(status=>status?.scenario_id===expected?status:null) : this.openPending;
    if(this.isOpen){
      if(expected && expected!==this.status?.scenario_id)return Promise.resolve(null);
      this.setMinimised(false);return Promise.resolve(this.status);
    }
    const pending=this.openOnce(expected);
    this.openPending=pending;
    const clear=()=>{if(this.openPending===pending)this.openPending=null;};
    pending.then(clear,clear);
    return pending;
  }
  async openOnce(expected) {
    this.closing=false;
    const revision=++this.revision;
    // The twin is handed to the day before the console is drawn, so the map has
    // already switched by the time the operator sees the controls.
    this.notify('ok', '운항 준비 중');
    try {
      const status=await this.api.control({action: 'open_control'}, expected);
      if(this.revision!==revision)return null;
      if(expected && status?.scenario_id!==expected)throw new Error('운항 계획 변경됨, 시간표 다시 생성 필요');
      this.status=status;
      this.nextRenewal=this.monotonicNow()+10000;
      this.removeRecovery();
      this.minimised=false;
    } catch (error) {
      this.notify('error', error?.message ?? '운항 제어 연결 실패');
      return null;
    }
    this.announce(this.status, 'open');
    this.draw();
    this.start();
    this.onOpen(this.status);
    const name = generatedDay(this.status) || `${this.status.name ?? '비행계획'} ${count(this.status.flights)}편`;
    this.notify('ok', `${name} 운항 준비 완료`);
    return this.status;
  }
  removeRecovery() {
    this.recovery = null; this.unloadId = null; this.onRecovery(null);
  }
  offerRecovery(id, label, press, name = '') {
    this.recovery = {id, label, name, press}; this.onRecovery(this.recovery);
  }
  async offerResume(allowed = () => true) {
    if (this.root || this.openPending || this.unloadId) return;
    const revision = this.revision;
    let current;
    try {current = await this.api.status();} catch {return;}
    if (revision !== this.revision || this.root || this.unloadId || !allowed()) return;
    if (!current?.control_open) {this.removeRecovery(); return;}
    this.offerRecovery('resume', '운항 이어 보기', () => allowed() ? this.open(current.scenario_id) : null, generatedDay(current) || current.name || '다중 운용');
  }
  close() {
    if(this.closePending)return this.closePending;
    const pending=this.closeOnce();
    this.closePending=pending;
    const clear=()=>{if(this.closePending===pending)this.closePending=null;};
    pending.then(clear,clear);
    return pending;
  }
  async closeOnce() {
    this.closing=true;
    const target=this.status?.scenario_id;
    this.revision++;
    this.notify('ok','운항 종료, 기록 저장 중');
    try {
      await this.openPending;
      await this.pending;
      this.status = await this.api.control({action: 'close_control'},target);
    } catch (error) {
      let latest;
      try{latest=await this.api.status();}catch{}
      if(!latest||latest.scenario_id!==target||latest.control_open!==false){
        this.closing=false;
        this.notify('error', error?.message ?? '운항 종료 확인 실패, 연결 확인 필요');
        return null;
      }
      this.status=latest;
    }
    this.stop();
    this.stopRecording();
    this.undraw();
    if (typeof this.api.unload === 'function') {
      try {
        this.status = await this.api.unload(target);
      } catch {
        this.notify('warning', '운항 종료, 계획 정리 실패');
        this.offerRecovery('unload', '남은 계획 정리', () => this.retryUnload());
        this.unloadId=target;
      }
    }
    this.onClose(this.status);
    return this.status;
  }
  async retryUnload() {
    if(!this.unloadId||this.retrying)return;
    this.retrying=true;
    const id=this.unloadId;
    try{
      const current=await this.api.status();
      if(this.unloadId!==id)return;
      if(current?.scenario_id===id&&current.control_open===false)await this.api.unload(id);
      else if(current?.loaded!==false)this.notify('warning','계획 변경 또는 사용 중, 그대로 유지');
      if(this.unloadId===id)this.removeRecovery();
    }catch{this.notify('warning','계획 확인 실패, 다시 시도 필요');}
    finally{this.retrying=false;}
  }
  start() {
    if (this.timer) return;
    // While another page covers the map the day runs on in the server and is asked for less often.
    let rested = 0;
    this.timer = globalThis.setInterval(() => {
      if (workspaceResting(this.document) && (rested += POLL_MS) < REST_POLL_MS) return;
      rested = 0; void this.refresh();
    }, POLL_MS);
    this.timer?.unref?.();
    this.clockTimer=globalThis.setInterval(()=>{if(!workspaceResting(this.document))this.paintClock();},100);
    this.clockTimer?.unref?.();
  }
  stop() {
    if (this.timer) globalThis.clearInterval(this.timer);
    this.timer = null;
    globalThis.clearInterval(this.clockTimer);this.clockTimer=null;
  }
  get isOpen() {return Boolean(this.root);}

  // Another page has the map: the lease, the polling and the day go on, its strip is not seen.
  setAside(away) {
    if (!this.root || Boolean(this.root.hidden) === away) return false;
    this.root.hidden = away;
    return true;
  }
  // The instant the twin is actually at, in milliseconds, while a day is being
  // replayed. Null when the twin is on the live clock, so a caller that shows
  // the time can simply fall back to now.
  clockMillis() {
    const epoch = this.status?.epoch_time;
    if (!this.isOpen || this.root.hidden || !Number.isFinite(epoch)) return null;
    // A newly generated day can replace one anchored weeks earlier. During
    // that hand-off both clocks must fall back to the same server timestamp.
    const shown=this.displayClock(),anchor=epoch*1000;
    return Number.isFinite(shown) && Math.abs(shown-anchor)<=MAX_CLOCK_DRIFT_S*1000 ? shown : anchor;
  }

  paintClock() {
    if(!this.root || !this.status)return;
    // Advance the plan's local second by the same interpolation as the map.
    const shown=this.clockMillis();
    const seconds=this.status.time_s+(shown==null?0:shown/1000-this.status.epoch_time);
    const text=Number.isFinite(seconds)?clockText(seconds):(this.status.clock ?? '--:--:--');
    this.view?.clock(text);
    const stale=this.stale;
    if(stale!==this.toldStale){this.toldStale=stale;this.view?.paint(this.status);this.onPaint(this.status);}
  }
  // The server has not answered for a while, or refused.
  get stale() {return this.checkFailed || this.lastCheckAt !== null && this.monotonicNow() - this.lastCheckAt > STATUS_STALE_MS;}

  async refresh() {
    if(this.closing || this.refreshing || this.busy || !this.root || this.document.hidden)return;
    this.refreshing=true;const revision=this.revision;
    try {
      const renew=this.api.renew&&this.monotonicNow()>=this.nextRenewal;
      const status=await (renew?this.api.renew():this.api.status());
      if(revision!==this.revision || !this.root || this.document.hidden)return;
      if(renew)this.nextRenewal=this.monotonicNow()+10000;
      if(this.api.renew && status?.control_open===false){
        this.destroy();this.onClose(status);return;
      }
      this.status=status;
      this.announce(status);
      this.lastCheckAt = this.monotonicNow(); this.checkFailed = false;
    } catch (error) {
      if(revision===this.revision && this.root && !this.document.hidden){
        if(error?.status===409){
          this.destroy();this.onClose(null);
          this.notify('warning','다른 창에서 운항 제어 중');
          void this.offerResume();
          return;
        }
        this.checkFailed=true;this.paint();
      }
      return; // A missed poll is not worth a message; the next one is a second away.
    } finally {
      this.refreshing=false;
    }
    this.paint();
  }

  // ---- what the day does by itself ----------------------------------------
  // The poll is where the day is seen to change on its own, and each change is heard once, as
  // it appears: the day ending, the next day failing to plan, a flight failing, a speed this
  // computer cannot keep. One poll makes one sound, the gravest. The notices of this console
  // are silent (app.js), so this is the only place these are heard.
  //
  // The status the console opens on is only remembered: a day already over is not announced.
  // So is one that answers the operator's own press, whose sound the press has had: the end
  // that stop asks for is taken as heard, and anything else an answer newly reports is left
  // for the next poll to say. An answer without a limit forgets the limit that was told, so
  // one that returns after the operator changed the speed is told again.
  announce(status, from = 'poll') {
    if (!status) return null;
    this.onStatus(status);
    const was = this.heard, now = statusMarks(status);
    if (from === 'open' || !was) {this.heard = now; return null;}
    if (from === 'answer') {
      this.heard = {finished: now.finished, error: now.error && was.error, failed: now.failed && was.failed,
        unwritten: now.unwritten && was.unwritten, limit: now.limit === null ? null : was.limit};
      return null;
    }
    const kind = now.error && !was.error ? 'ntf.error'
      : (now.failed && !was.failed) || (now.unwritten && !was.unwritten) || (now.limit !== null && now.limit !== was.limit) ? 'ntf.caution'
      : now.finished && !was.finished ? 'ntf.end' : null;
    if (now.unwritten && !was.unwritten) this.notify('warning', '비행 기록 저장 실패, 저장 공간 확인');
    this.heard = {...now, limit: now.limit ?? was.limit};
    if (kind) soundCue(kind, {}, this.document);
    return kind;
  }

  // ---- the controls -------------------------------------------------------
  // Requests are done one at a time and in the order they were asked for.
  // Dropping the second of two quick presses — a speed and then play — loses a
  // command the operator watched themselves give, which reads as a dead button;
  // sending both at once would let the answers arrive out of order and leave the
  // console showing a state the server has already left.
  async send(body, message) {
    if(this.closing)return null;
    this.revision++; // A late pre-command status response must never undo the command.
    const run = async () => {
      if(this.closing)return null;
      this.busy = true;
      try {
        const was = this.status?.state;
        const command=body.action==='play'&&was==='ready'?{...body,...this.departure()}:body;
        this.status = await this.api.control(command,this.status?.scenario_id);
        // The day is heard starting when the server says it has started, not when the button
        // is pressed: a start that is refused (a vertiport changed, a flight failed) must not
        // sound like one. Pause, stop and reset are heard as the press, marked on their buttons.
        if (body.action === 'play' && was !== 'playing' && this.status?.state === 'playing')
          soundCue('ntf.start', {}, this.document);
        this.announce(this.status, 'answer');
        if (message) this.notify('ok', message);
        this.paint();
        return this.status;
      } catch (error) {
        this.notify('error', error?.message ?? '요청 실패');
        return null;
      } finally {
        this.busy = false;
      }
    };
    this.pending = (this.pending ?? Promise.resolve()).then(run, run);
    return this.pending;
  }
  play() {return this.send({action: 'play'}, '재생');}
  pause() {return this.send({action: 'pause'}, '일시정지');}
  async reset() {
    this.stopRecording();
    return this.send({action: 'reset'}, '처음 상태로 초기화');
  }
  // From the first flight again, and on at the speed the day had.
  async restart() {
    const speed = this.requestedSpeed ?? this.status?.requested_speed ?? this.status?.speed;
    if (!await this.reset()) return null;
    if (speed > 1) await this.setSpeed(speed);
    return this.play();
  }
  // Seated in an aircraft of the day: the strip of the seat takes the place of this one.
  setMinimised(minimised) {
    this.minimised = Boolean(minimised);
    if (this.root) this.root.dataset.stowed = String(this.minimised);
    this.paint();
    return this.minimised;
  }
  stepSpeed() {
    const current = this.requestedSpeed ?? this.status?.speed ?? SPEEDS[0];
    const choices = this.playableSpeeds();
    const next = choices.find(speed => speed > current) ?? choices[0];
    this.stepCue(next);
    return this.setSpeed(next);
  }
  // The speeds are one ladder, and each is heard as its place on it (shell/sound).
  stepCue(speed) {
    const current = this.requestedSpeed ?? this.status?.speed;
    if (speed !== current && !this.status?.manual_aircraft)
      soundCue('ui.step', {index: SPEEDS.indexOf(speed)}, this.document);
  }
  // The speeds this computer keeps up with the day as it is now: up to the
  // server's max_speed, every one while it has not measured that yet (or an
  // older server does not say).
  playableSpeeds() {
    const limit = this.status?.max_speed;
    return Number.isFinite(limit) ? SPEEDS.filter(speed => speed <= limit) : SPEEDS;
  }
  async setSpeed(speed) {
    if(this.status?.manual_aircraft){this.notify('warning','직접 조종 중 ×1 유지');return this.status;}
    this.requestedSpeed=speed;this.paint();
    const result=await this.send({speed}, `배속 ×${speed}`);
    if(this.requestedSpeed===speed)this.requestedSpeed=null;
    this.paint();return result;
  }

  // ---- the screen ---------------------------------------------------------
  capture() {
    if (typeof this.onCapture !== 'function') return this.notify('error', '사진 저장 불가');
    const saved = this.onCapture(this.fileStem() + '.png');
    // The shutter is the picture being taken: it is not heard for one that was not.
    if (saved !== false) soundCue('ui.shutter', {}, this.document);
    this.notify(saved === false ? 'error' : 'ok',
      saved === false ? '사진 저장 실패' : '사진 저장 완료');
  }
  toggleRecording() {
    if (typeof this.onRecord !== 'function') return this.notify('error', '녹화 시작 불가');
    if (this.recording) return this.stopRecording();
    const started = this.onRecord('start', this.fileStem() + '.webm');
    if (started === false) return this.notify('error', '녹화 시작 실패');
    this.recording = true; this.recordingFrom = Date.now(); this.paint();
    this.notify('ok', '녹화 시작, 다시 누르면 저장');
  }
  stopRecording() {
    if (!this.recording) return;
    const kept = Number.isFinite(this.recordingFrom) ? elapsedText(Date.now() - this.recordingFrom) : '';
    this.recording = false; this.recordingFrom = null;
    if (typeof this.onRecord === 'function') this.onRecord('stop', this.fileStem() + '.webm');
    this.paint();
    this.notify('ok', kept ? `녹화 저장 완료 (${kept})` : '녹화 저장 완료');
  }
  // How long the map has been recorded, or nothing.
  get filmed() {return this.recording && Number.isFinite(this.recordingFrom) ? elapsedText(Date.now() - this.recordingFrom) : '';}
  // What the space bar does.
  togglePlay() {
    const {state} = this.status ?? {};
    if (!this.root || state !== 'playing' && !this.playable) return false;
    void (state === 'playing' ? this.pause() : this.play());
    return true;
  }
  get playable() {return Boolean(this.status) && this.status.state !== 'finished' && !this.status.pilot_failures;}
  fileStem() {
    const own = this.fileName();
    if (own) return own;
    const clock = (this.status?.clock ?? '').replace(/:/g, '');
    return `aerodt_${this.status?.date ?? 'scenario'}_${clock || 'run'}`;
  }

  // The aircraft that is asked for by hand is taken with the beat of the day (manual_assignment_panel.js).
  setManualPanel(panel){this.manualPanel=panel;}

  // ---- what is seen --------------------------------------------------------
  draw() {
    this.undraw();
    const host = (typeof this.mount === 'function' ? this.mount() : this.mount) ?? this.document.body;
    this.view = this.strip?.(this, host) ?? null;
    this.root = this.view?.root ?? this.document.createElement('div');
    this.root.dataset.stowed = String(this.minimised);
    this.paint();
    return this.root;
  }
  undraw() {this.view?.destroy(); this.root?.remove(); this.view = this.root = null;}
  paint() {
    // An aircraft of the day that was asked for by hand is taken here too.
    this.manualPanel?.tick(this.status);
    if (!this.root || !this.status) return;
    this.paintClock();
    this.view?.paint(this.status);
    this.onPaint(this.status);
  }
  destroy() {
    this.removeRecovery();
    this.closing = true;
    this.revision++;
    this.stop();
    this.stopRecording();
    this.undraw();
  }
}

// How the day stands, in one or two words: {text, tone}. The deck work after the last flight is still the day.
export function dayState(status, stale = false) {
  if (!status) return {text: '', tone: 'idle'};
  if (stale) return {text: '연결 지연', tone: 'danger'};
  if (status.next_day_error) return {text: '다음 날 계획 실패', tone: 'danger'};
  if (status.pilot_failures) return {text: `비행 오류 ${count(status.pilot_failures)}대`, tone: 'danger'};
  if (writeErrors(status)) return {text: '기록 저장 실패', tone: 'danger'};
  if (status.next_day_planning) return {text: '다음 날 계획 중', tone: 'info'};
  const settled = status.flights > 0 && status.active === 0 && status.flights_completed + (status.cancelled ?? 0) === status.flights;
  if (settled && status.state === 'playing') return status.charging_aircraft > 0 ? {text: `충전 중 ${count(status.charging_aircraft)}대`, tone: 'info'} : {text: '운항 마무리', tone: 'info'};
  return {ready: {text: '준비 완료', tone: 'idle'}, playing: {text: '운항 중', tone: 'ok'}, paused: {text: '일시정지', tone: 'caution'},
    finished: {text: '운항 종료', tone: 'idle'}}[status.state] ?? {text: '', tone: 'idle'};
}
