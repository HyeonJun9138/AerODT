// User/Application: the console for a scheduled day.
//
// It drives the clock and reads what the day is doing; it owns neither. Play,
// pause, stop, reset and the speed are asked of the server, and the numbers on
// it are the server's answer. Nothing here works out where an aircraft is, and
// pausing the day is not a hold instruction to anybody: it stops the clock.
//
// The picture and the recording are the exception, because they are of the
// screen rather than of the day: the map hands over its own canvas and this
// asks the browser to save what is on it.
import {buildElement,updateReadout,updateField,updateAttribute} from '../../../../../platform/web/dom_builder.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {workspaceResting} from '../../../../../platform/web/shell/map_rest.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

export const SPEEDS = [1, 2, 4, 6, 8, 10];
// How often the console asks what the day is doing. The map is already redrawn
// from the live wire many times a second; this is only the numbers.
export const POLL_MS = 1000;
const STATE_LABEL = {idle: '없음', ready: '준비됨', playing: '진행 중', paused: '일시정지 중', finished: '종료'};

// How far the display clock may run past the status before it is not the same
// clock at all. A poll is a second or two; anything beyond a few minutes is two
// different days being read as one.
export const MAX_CLOCK_DRIFT_S = 300;
const SPEED_WINDOW_MIN_MS = 6000;
const SPEED_WINDOW_MAX_MS = 10000;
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

// What the dashboard reads out, in the order an operator scans it. Each is a
// name, how to get the number, and what it is worth saying about it.
export const FIGURES = [
  {id: 'active', label: '운항 중인 기체', of: s => count(s.active), note: () => '지상 이동 포함'},
  {id: 'parked', label: '지상 대기', of: s => count(s.parked), note: s => `전체 ${count(s.aircraft)}대`},
  {id: 'holding', label: '공중 대기', of: s => count(s.holding), note: s => `공중 ${count(s.airborne)}대 중`},
  {id: 'completed', label: '운항 완료', of: s => count(s.flights_completed), note: s => s.cancelled > 0
    ? `전체 ${count(s.flights)}편, ${count(s.cancelled)}편 취소` : `전체 ${count(s.flights)}편`},
  {id: 'passengers', label: '탑승객', of: s => count(s.passengers_carried), note: () => '비행 중인 기체'},
  {id: 'hold_mean', label: '평균 관제 대기', of: s => duration(s.psu?.hold_seconds_mean),
    note: s => `${count(s.psu?.held)}건, 최대 ${duration(s.psu?.hold_seconds_max)}`},
];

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
  constructor({api, document = globalThis.document, mount = null, notify = () => {},
    onCapture = null, onRecord = null, fileName = () => '', onOpen = () => {}, onClose = () => {}, displayClock = () => null,
    onStatus = () => {}, onInspectFlight = null, departure = () => ({}), onFocusMode = () => {}, monotonicNow = () => globalThis.performance.now()}) {
    Object.assign(this, {api, document, mount, notify, onCapture, onRecord, fileName, onOpen, onClose, onStatus, onInspectFlight, departure, onFocusMode});
    this.status = null; this.root = null; this.timer = null; this.busy = false;
    this.recording = false; this.figures = new Map();
    // Minimised, the console is one row under the clock: the map is what the
    // operator came to watch, and the dashboard can be asked for again.
    this.minimised = false; this.recordingFrom = null;
    this.displayClock=displayClock;this.revision=0;this.refreshing=false;
    this.monotonicNow=monotonicNow;
    this.speedSamples=[];this.speedKey=null;this.lastCheckAt=null;this.checkFailed=false;
    this.speedHidden=false;
    // What of the day has been heard, so a state that stays for an hour is said once (announce).
    this.heard=null;
    this.onVisibilityChange=()=>this.paintSpeedObservation();
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  button(id, text, onclick, props = {}) {
    const {icon, ...rest} = props;
    const node = this.el('button', {type: 'button', id, class: 'sc-button', text, onclick, ...rest});
    return icon ? iconLabel(this.document, node, icon, text) : node;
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
    this.notify('ok', '저장 비행계획 전환 중');
    try {
      const status=await this.api.control({action: 'open_control'}, expected);
      if(this.revision!==revision)return null;
      if(expected && status?.scenario_id!==expected)throw new Error('운항 계획이 변경되었습니다. 시간표를 다시 확인해 주세요.');
      this.status=status;
      this.nextRenewal=this.monotonicNow()+10000;
      this.removeRecovery();
      this.minimised=false;
    } catch (error) {
      this.notify('error', error?.message ?? '컨트롤 패널 열기 실패');
      return null;
    }
    this.announce(this.status, 'open');
    this.draw();
    this.start();
    this.onOpen(this.status);
    const name = generatedDay(this.status) || `${this.status.name ?? '비행계획'} ${count(this.status.flights)}편`;
    this.notify('ok', `${name} 재생 준비`);
    return this.status;
  }
  removeRecovery() {
    this.recovery?.remove();
    this.recovery=null;
    this.unloadId=null;
  }
  recoveryButton(id,text,action) {
    this.removeRecovery();
    this.recovery=this.button(id,text,action,{class:'sc-button sc-recover',icon:'link'});
    (this.mount??this.document.body).append(this.recovery);
  }
  async offerResume(allowed=()=>true) {
    if(this.root||this.openPending||this.unloadId)return;
    const revision=this.revision;
    let current;
    try{current=await this.api.status();}catch{return;}
    if(revision!==this.revision||this.root||this.unloadId||!allowed())return;
    if(!current?.control_open){this.removeRecovery();return;}
    this.recoveryButton('scenario-resume','',()=>{
      if(allowed())void this.open(current.scenario_id);
    });
    const name=generatedDay(current)||current.name||'다수 비행';
    this.recovery.setAttribute('title',name);
    this.recovery.setAttribute('data-face','both');
    this.recovery.append(this.el('span',{text:'운항 제어 다시 열기'}),this.el('span',{class:'sc-recover-name',text:name}));
  }
  requestEnd(origin) {
    if(this.closing||!this.status)return;
    this.disclose(null);
    this.endOrigin=origin;
    this.endId=this.status.scenario_id;
    this.endLabel.textContent=`${generatedDay(this.status)||this.status.name||this.endId} 운항 기록을 저장하고 계획을 닫습니다.`;
    this.endPrompt.hidden=false;
    this.endCancel.focus?.();
  }
  cancelEnd() {
    this.endPrompt.hidden=true;
    this.endOrigin?.focus?.();
    this.endId=null;
  }
  confirmEnd() {
    if(this.closing||this.endPrompt.hidden)return;
    const same=this.endId===this.status?.scenario_id;
    this.cancelEnd();
    if(same)return this.close();
    this.notify('warning','운항일이 바뀌었습니다. 현재 계획을 다시 확인하세요.');
  }
  endConfirmation() {
    this.endLabel=this.el('span');
    this.endCancel=this.button('scenario-end-cancel','계속 보기',()=>this.cancelEnd());
    this.endPrompt=this.el('div',{class:'sc-end-prompt',id:'scenario-end-prompt',role:'group',
      'aria-label':'운항 종료 확인',onkeydown:event=>{
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();this.cancelEnd();}
      }},this.endLabel,this.endCancel,
      this.button('scenario-end-confirm','저장 후 종료',()=>void this.confirmEnd(),{icon:'power','data-sound':'ui.off'}));
    this.endPrompt.hidden=true;
    return this.endPrompt;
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
    this.notify('ok','시뮬레이션 종료, 운항 기록 저장 중');
    try {
      await this.openPending;
      await this.pending;
      this.status = await this.api.control({action: 'close_control'},target);
    } catch (error) {
      let latest;
      try{latest=await this.api.status();}catch{}
      if(!latest||latest.scenario_id!==target||latest.control_open!==false){
        this.closing=false;
        this.notify('error', error?.message ?? '운항 종료 확인 실패. 연결을 확인하세요.');
        return null;
      }
      this.status=latest;
    }
    this.stop();
    this.stopRecording();
    this.release();
    this.root?.remove(); this.root = null;
    if (typeof this.api.unload === 'function') {
      try {
        this.status = await this.api.unload(target);
      } catch {
        this.notify('warning', '운항 종료 완료. 비행계획 내리기 실패');
        this.recoveryButton('scenario-unload-retry','남은 계획 정리',()=>void this.retryUnload());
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
      else if(current?.loaded!==false)this.notify('warning','계획이 변경됐거나 사용 중이어서 유지했습니다.');
      if(this.unloadId===id)this.removeRecovery();
    }catch{this.notify('warning','계획을 확인하지 못했습니다. 다시 시도하세요.');}
    finally{this.retrying=false;}
  }
  start() {
    if (this.timer) return;
    // While the home screen or a studio covers the map this console waits with it; the
    // day itself runs on in the server and the first beat after shows where it is.
    this.timer = globalThis.setInterval(() => {if(!workspaceResting(this.document))void this.refresh();}, POLL_MS);
    this.timer?.unref?.();
    this.clockTimer=globalThis.setInterval(()=>{if(!workspaceResting(this.document))this.paintClock();},100);
    this.clockTimer?.unref?.();
    this.document.addEventListener?.('visibilitychange',this.onVisibilityChange);
  }
  stop() {
    if (this.timer) globalThis.clearInterval(this.timer);
    this.timer = null;
    globalThis.clearInterval(this.clockTimer);this.clockTimer=null;
    this.document.removeEventListener?.('visibilitychange',this.onVisibilityChange);
    this.resetSpeedObservation();
  }
  get isOpen() {return Boolean(this.root);}

  // A different task owns the map. Keep the lease, polling and simulation
  // intact, including whether the operator had folded the daily controls.
  setAside(away) {
    if (!this.root || Boolean(this.root.hidden) === away) return false;
    if (away) {
      this.disclose(null);
      this.endPrompt.hidden=true;
      this.endId=null;
      this.endOrigin=null;
      this.document.body?.removeAttribute?.('data-scenario-console');
    } else {
      this.document.body?.setAttribute?.('data-scenario-console','true');
    }
    this.root.hidden=away;
    this.measure();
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
    this.setSpeedText(this.clock,text);
    this.setSpeedText(this.miniClock,text);
    this.paintRecording();
    this.paintSpeedObservation();
  }

  resetSpeedObservation() {this.speedSamples=[];}
  setSpeedText(element,value) {if(element)updateReadout(element,value);}
  hideSpeedObservation() {
    if(this.speedHidden)return;
    this.speedHidden=true;
    this.revision++; // A status request begun before hiding must not cross this boundary.
    this.resetSpeedObservation();
    this.setSpeedText(this.speedActual,'—');
    this.setSpeedText(this.miniSpeedActual,'실제 —');
    this.setSpeedText(this.speedFreshness,'화면 숨김');
    this.setSpeedText(this.speedLoad,'판단 보류');
    if(this.speedLoad?.getAttribute('data-status')!=='normal')
      this.speedLoad?.setAttribute('data-status','normal');
  }
  observeSpeedStatus(status) {
    const now=this.monotonicNow();
    this.lastCheckAt=now;this.checkFailed=false;
    const key=[status?.scenario_id,status?.state,status?.speed].join('|');
    if(key!==this.speedKey){this.resetSpeedObservation();this.speedKey=key;}
    if(this.document.hidden || status?.state!=='playing' || !Number.isFinite(status?.time_s)){
      this.resetSpeedObservation();return;
    }
    const previous=this.speedSamples.at(-1);
    if(previous && (now<=previous.at || status.time_s<previous.time_s))this.resetSpeedObservation();
    this.speedSamples.push({at:now,time_s:status.time_s});
    while(this.speedSamples.length>1 && now-this.speedSamples[0].at>SPEED_WINDOW_MAX_MS)
      this.speedSamples.shift();
    if(this.speedSamples.length>16)this.speedSamples.splice(0,this.speedSamples.length-16);
  }
  paintSpeedObservation() {
    if(this.document.hidden){this.hideSpeedObservation();return;}
    this.speedHidden=false;
    if(!this.speedActual)return;
    const now=this.monotonicNow();
    const age=this.lastCheckAt===null?null:Math.max(0,now-this.lastCheckAt);
    const stale=age===null || age>STATUS_STALE_MS || this.checkFailed || this.document.hidden;
    const first=this.speedSamples[0],last=this.speedSamples.at(-1);
    const span=first && last ? last.at-first.at : 0;
    const actual=!stale && this.status?.state==='playing' && span>=SPEED_WINDOW_MIN_MS
      ?Math.max(0,(last.time_s-first.time_s)*1000/span):null;
    const requested=this.requestedSpeed ?? this.status?.requested_speed ?? this.status?.speed;
    // Judged against the speed the day is played at, which is the requested one
    // unless this computer cannot keep up with that (then it says so below).
    const played=this.requestedSpeed ?? this.status?.speed;
    this.setSpeedText(this.speedRequested,Number.isFinite(requested)?`×${requested}`:'—');
    const capacity=this.status?.capacity_x,fastest=SPEEDS.at(-1);
    this.setSpeedText(this.speedMax,!Number.isFinite(capacity)?'—':capacity>=fastest?`×${fastest}+`:`×${capacity.toFixed(1)}`);
    this.setSpeedText(this.speedActual,actual===null?'—':`×${actual.toFixed(1)}`);
    this.setSpeedText(this.miniSpeedActual,actual===null?'실제 —':`실제 ×${actual.toFixed(1)}`);
    const freshness=this.checkFailed?'상태 확인 실패, 연결 확인 필요':
      !this.status?'상태 없음':
      age===null?'상태 확인 전':age>STATUS_STALE_MS?`상태 확인 지연 ${(age/1000).toFixed(1)}초 전`:
        `최근 갱신 ${(age/1000).toFixed(1)}초 전`;
    this.setSpeedText(this.speedFreshness,freshness);
    const limited=Boolean(this.status?.speed_limited) && this.requestedSpeed==null;
    const load=!this.status?'판단 보류':this.status.state!=='playing'?(this.status.state==='paused'?STATE_LABEL.paused:'대기'):
      stale?(this.checkFailed?'서버 연결 확인 필요':'상태 확인 지연'):actual===0?'진행 정체, 원인 확인 필요':
        limited?`처리 한계, ×${this.status.speed}로 재생`:actual===null?'측정 중':
        Number.isFinite(played) && actual<played*.8?'목표 미달, 계산 지연':'속도 유지 중';
    this.setSpeedText(this.speedLoad,load);
    const indicator=stale && this.status?.state==='playing'?'stale':actual===0?'stalled':load.startsWith('목표 미달')?'under':limited?'limited':'normal';
    if(this.speedLoad.getAttribute('data-status')!==indicator)
      this.speedLoad.setAttribute('data-status',indicator);
  }
  // The one thing on the console that is about the screen rather than the day,
  // so it says so plainly: that it is running, and for how long.
  paintRecording() {
    const running=this.recording && Number.isFinite(this.recordingFrom);
    const since=running?elapsedText(Date.now()-this.recordingFrom):'';
    // The badge is the indicator; the button stays a button. Both say the same
    // thing so neither view has to be the one that is trusted.
    if(this.recordBadge){updateField(this.recordBadge, 'hidden', !running);
      updateReadout(this.recordBadge, running?`녹화 중 ${since}`:'');}
    if(this.miniRecordBadge){updateField(this.miniRecordBadge, 'hidden', !running);
      updateReadout(this.miniRecordBadge, running?since:'');}
    if(this.recordButton){updateAttribute(this.recordButton,'aria-pressed',String(this.recording));
      iconLabel(this.document,this.recordButton,this.recording?'stop':'record',this.recording?'녹화 중':'녹화');}
    if(this.miniRecord){updateAttribute(this.miniRecord,'aria-pressed',String(this.recording));
      iconLabel(this.document,this.miniRecord,this.recording?'stop':'record');updateField(this.miniRecord, 'title', this.recording?'녹화 중지':'녹화');}
  }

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
      this.observeSpeedStatus(status);
      if(!status)this.paintSpeedObservation();
    } catch (error) {
      if(revision===this.revision && this.root && !this.document.hidden){
        if(error?.status===409){
          this.destroy();this.onClose(null);
          this.notify('warning','제어권이 변경되었습니다. 현재 운용을 확인하세요.');
          void this.offerResume();
          return;
        }
        this.checkFailed=true;this.resetSpeedObservation();this.paintSpeedObservation();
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
    this.resetSpeedObservation();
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
        this.speedKey=[this.status?.scenario_id,this.status?.state,this.status?.speed].join('|');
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
  play() {return this.send({action: 'play'}, '재생 시작');}
  pause() {return this.send({action: 'pause'}, '일시정지');}
  // Stopping ends the day and writes what it produced, so it says where it went.
  async stopDay() {
    const answer = await this.send({action: 'stop'});
    if (answer) this.notify('ok', `기록 저장 완료, Library 다운로드에서 받기`);
    return answer;
  }
  async reset() {
    this.stopRecording();
    return this.send({action: 'reset'}, '처음 상태로 초기화');
  }
  setMinimised(minimised) {
    if (this.expanded) this.disclose(null);
    this.minimised = Boolean(minimised);
    this.root?.setAttribute('data-minimised', String(this.minimised));
    this.paint();
    this.measure();
    (this.minimised ? this.root?.querySelector('#scenario-restore') : this.collapse)?.focus?.();
    return this.minimised;
  }
  // One button instead of six. A press asks for the next speed up and the
  // fastest wraps to the slowest; the right button is the way back to real time
  // without hunting for it. Only the speeds this computer keeps up are stepped
  // through (playableSpeeds).
  stepSpeed() {
    const current = this.requestedSpeed ?? this.status?.speed ?? SPEEDS[0];
    const choices = this.playableSpeeds();
    const next = choices.find(speed => speed > current) ?? choices[0];
    this.stepCue(next);
    return this.setSpeed(next);
  }
  // The six speed buttons are one ladder, and each is heard as its place on it (shell/sound).
  // The small bar's one button has no place of its own, so it names the step it asks for. A
  // speed already playing, or one a manual flight holds at ×1, is not a step.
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
    if(this.status?.manual_aircraft){this.notify('warning','수동 배정 중 ×1 배속 유지');return this.status;}
    this.requestedSpeed=speed;this.paint();
    const result=await this.send({speed}, `${speed}배속 재생`);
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
  // How long the map has been recorded, or nothing. A single flight on the map has no console: its bar shows this.
  get filmed() {return this.recording && Number.isFinite(this.recordingFrom) ? elapsedText(Date.now() - this.recordingFrom) : '';}
  // What the play or the pause button in sight would do.
  togglePlay() {
    const button = [this.pauseButton, this.playButton].find(node => node && !node.hidden && !node.disabled);
    button?.click?.();
    return Boolean(button);
  }
  fileStem() {
    const own = this.fileName();
    if (own) return own;
    const clock = (this.status?.clock ?? '').replace(/:/g, '');
    return `aerodt_${this.status?.date ?? 'scenario'}_${clock || 'run'}`;
  }

  // The console draws nothing for this. It only has the one thing the watcher
  // needs -- a poll that says whether the day is loaded and running -- so it
  // passes that on, and the assignment happens without anything to press.
  setManualPanel(panel){this.manualPanel=panel;}

  // ---- drawing ------------------------------------------------------------
  draw() {
    this.release();
    this.root?.remove();
    this.figures = new Map();
    this.groups = new Map();
    this.expanded = null;
    this.alertTitle = this.el('strong');
    this.alertFlight = this.el('span', {class:'sc-failed-route'});
    this.alertReason = this.el('span');
    this.alertHelp = this.el('span', {class:'sc-alert-help'});
    this.alertRecord = this.el('strong', {id:'scenario-record-error'});
    const inspect = () => {
      const id = this.status?.pilot_failure?.flight_id;
      if (!id || !this.status.pilot_failures || !this.onInspectFlight) return this.setMinimised(false);
      if (!this.minimised) this.setMinimised(true);
      this.onInspectFlight(id);
    };
    this.alertInspect = this.button('scenario-failed-flight', '비행편 확인', inspect, {icon:'chart'});
    this.miniFailure = this.button('scenario-mini-failure', '비행 오류', inspect, {title:'비행편 확인'});
    this.alert = this.el('div', {id:'scenario-alert', role:'status'},
      this.el('div', {class:'sc-alert-message'}, this.alertTitle, this.alertFlight, this.alertReason, this.alertHelp, this.alertRecord),
      this.alertInspect);
    this.alert.hidden = true;
    const surface = this.el('div', {class: 'sc-surface'},
      this.header(), ...Array.from(this.groups.values(), group => group.panel),
      this.compact(), this.alert, this.endConfirmation());
    this.root = this.el('section', {class:'scenario-console', id:'scenario-console', 'aria-label':'다수 비행 재생',
      onkeydown: event => {
        if (event.key !== 'Escape' || !this.expanded) return;
        event.preventDefault(); event.stopPropagation();
        if (this.playbackInfo.open) {
          this.playbackInfo.open = false;
          this.playbackInfo.querySelector('summary')?.focus?.();
        } else this.disclose(null, true);
      }}, surface);
    this.dismissGroup = event => {
      if (this.expanded && !surface.contains(event.target)) this.disclose(null);
    };
    this.document.addEventListener?.('pointerdown', this.dismissGroup, true);
    this.document.addEventListener?.('focusin', this.dismissGroup, true);
    this.root.setAttribute('data-minimised', String(this.minimised));
    (this.mount ?? this.document.body)?.append(this.root);
    // The console holds the line under the target chips while it is open, so
    // whatever else wants that line is told to step down. Its measured height
    // is published for the same reason.
    this.document.body?.setAttribute?.('data-scenario-console', 'true');
    this.measure();
    const Observer = this.document.defaultView?.ResizeObserver;
    if (Observer) {
      this.observer?.disconnect();
      this.observer = new Observer(() => this.measure());
      this.observer.observe(surface);
      // The top bar folds its KST clock before its mode tag. In that space
      // the day controller has to supply the missing part itself.
      for(const id of ['state-time','clock-mode']){
        const element=this.document.getElementById?.(id);
        if(element)this.observer.observe(element);
      }
    }
    this.paint();
    return this.root;
  }
  measure() {
    if(this.root?.hidden){
      this.document.body?.style?.removeProperty?.('--scenario-console-height');
      return;
    }
    const visible=id=>(this.document.getElementById?.(id)?.getBoundingClientRect?.().width??0)>0;
    this.root?.setAttribute('data-shared-clock',String(visible('state-time')));
    this.root?.setAttribute('data-shared-label',String(visible('clock-mode')));
    const height = this.root?.firstElementChild?.getBoundingClientRect?.().height;
    this.document.body?.style?.setProperty?.('--scenario-console-height', `${Math.round(height ?? 0)}px`);
  }
  // Nothing else may sit on that line once the console has gone.
  release() {
    if (this.dismissGroup) {
      this.document.removeEventListener?.('pointerdown', this.dismissGroup, true);
      this.document.removeEventListener?.('focusin', this.dismissGroup, true);
      this.dismissGroup = null;
    }
    this.observer?.disconnect(); this.observer = null;
    this.document.body?.removeAttribute?.('data-scenario-console');
    this.document.body?.style?.removeProperty?.('--scenario-console-height');
  }
  // The same transport stays in reach while the pilot inspects a single group.
  // Folding a group never starts, pauses or unloads the day.
  disclose(key, restore = false) {
    const previous = this.expanded;
    if (key !== 'details' && this.playbackInfo) this.playbackInfo.open = false;
    this.expanded = key;
    for (const [name, group] of this.groups) {
      group.button.setAttribute('aria-expanded', String(key === name));
      group.panel.hidden = key !== name;
    }
    if (restore && previous) this.groups.get(previous)?.button.focus?.();
    this.measure();
  }
  group(key, id, label, panel, props = {}) {
    const panelId = 'scenario-' + key + '-panel';
    panel.setAttribute('id', panelId);
    panel.hidden = true;
    const button = this.button(id, label, () => {
      const open = this.expanded !== key;
      this.disclose(open ? key : null);
      if (open && key !== 'details') {
        // An adaptive speed (e.g. ×5) can be between the menu's fixed steps.
        const first = key === 'speed' ? this.speedButtons.get(
          this.playableSpeeds().filter(speed => speed <= this.status.speed).at(-1) ?? SPEEDS[0]) : this.captureButton;
        if (first && !first.disabled) first.focus?.();
      }
    }, {class:'sc-button sc-disclosure', 'aria-controls':panelId, 'aria-expanded':'false', ...props});
    this.groups.set(key, {button, panel});
    return button;
  }

  header() {
    this.clock = this.el('strong', {class: 'sc-clock', id: 'scenario-clock', text: '--:--:--'});
    this.stateChip = this.el('span', {class: 'sc-state', id: 'scenario-state'});
    this.progressBar = this.el('i', {class: 'sc-progress-fill'});
    this.progressTrack = this.el('div', {class:'sc-progress', role:'progressbar',
      'aria-label':'운항 시간 진행률', 'aria-valuemin':0, 'aria-valuemax':100}, this.progressBar);
    this.progressValue = this.el('span', {class:'sc-elapsed', 'aria-hidden':'true'});
    this.opens = this.el('span');
    this.closes = this.el('span');
    this.activity = this.el('strong');
    this.completion = this.el('span');
    this.overview = this.el('div', {class:'sc-overview', id:'scenario-overview'}, this.activity, this.completion);
    this.recordBadge = this.el('span', {class: 'sc-rec', id: 'scenario-recording', role: 'status'});
    this.recordBadge.hidden = true;
    this.playButton = this.button('scenario-play', '재생', () => void this.play(), {icon: 'play'});
    this.pauseButton = this.button('scenario-pause', '일시정지', () => void this.pause(), {icon: 'pause', 'data-sound': 'ui.off'});
    this.restart = this.button('scenario-restart', '처음으로', () => void this.reset(), {icon:'to_start', 'data-sound':'ui.tick'});
    this.speedMenu = this.group('speed','scenario-choose-speed','×1',this.speedOptions(), {'aria-label':'재생 속도'});
    this.speedMenu.oncontextmenu = event => {
      event.preventDefault(); this.disclose(null); this.stepCue(SPEEDS[0]); void this.setSpeed(SPEEDS[0]);
    };
    this.dayLabel = this.el('span', {class: 'sc-day'});
    this.engineNote = this.el('p', {class:'sc-engine-note'});
    const details = this.group('details', 'scenario-details', '운항 현황',
      this.el('div', {class:'sc-details'}, this.dayLabel, this.dashboard(), this.speedReadout(), this.engineNote),
      {icon:'chart'});
    const more = this.group('more', 'scenario-more', '더보기', this.transport(), {icon:'sliders'});
    this.collapse = this.button('scenario-close', '', () => this.setMinimised(true),
      {class:'sc-button sc-icon', icon:'minus', 'data-sound':'ui.close', 'aria-label':'제어창 접기', title:'제어창 접기, 운항 유지'});
    return this.el('header', {class:'sc-header'},
      this.el('div', {class:'sc-playback',role:'group','aria-label':'재생 제어'},
        this.playButton, this.pauseButton, this.restart, this.speedMenu),
      this.el('div', {class:'sc-info'},
        this.el('div', {class:'sc-identity'},
          this.el('span', {class:'sc-eyebrow', text:'다수 비행'}), this.clock, this.stateChip),
        this.el('div', {class:'sc-summary'}, this.overview,
          this.el('div', {class:'sc-time-track'}, this.opens, this.progressTrack, this.progressValue, this.closes)),
        this.recordBadge),
      this.el('div', {class:'sc-actions'}, details, more, this.collapse));
  }
  // What is left when the console is minimised: the day's clock, the controls
  // an operator uses while actually watching, and whether it is recording.
  compact() {
    this.miniClock = this.el('strong', {class: 'sc-mini-clock', id: 'scenario-mini-clock', text: '--:--:--'});
    this.miniPlay = this.button('scenario-mini-play', '', () => void this.play(),
      {class: 'sc-button sc-icon', icon: 'start', 'aria-label': '재생', title: '재생'});
    this.miniPause = this.button('scenario-mini-pause', '', () => void this.pause(),
      {class: 'sc-button sc-icon', icon: 'pause', 'data-sound': 'ui.off', 'aria-label': '일시정지', title: '일시정지'});
    this.miniSpeed = this.button('scenario-mini-speed', '×1', () => void this.stepSpeed(),
      {class: 'sc-button sc-mini-speed', title: '누르면 한 단계 빠르게, 오른쪽 버튼은 ×1로'});
    // The right button is the way back to real time. Without swallowing the
    // menu the browser would open one over the map instead.
    this.miniSpeed.oncontextmenu = event => {event?.preventDefault?.(); this.stepCue(SPEEDS[0]); void this.setSpeed(SPEEDS[0]); return false;};
    this.miniSpeedActual=this.el('span',{class:'sc-mini-speed-actual',id:'scenario-mini-speed-actual',text:'실제 —'});
    this.miniRecord = this.button('scenario-mini-record', '', () => this.toggleRecording(),
      {class: 'sc-button sc-icon', icon: 'record', 'aria-label': '녹화', title: '녹화'});
    this.miniRecordBadge = this.el('span', {class: 'sc-rec', id: 'scenario-mini-recording', role: 'status'});
    this.miniRecordBadge.hidden = true;
    return this.el('div', {class: 'sc-mini', id: 'scenario-mini'},
      this.el('span', {class: 'sc-mini-eyebrow', text: '다수 비행'}),
      this.miniClock, this.miniFailure,
      this.miniPlay, this.miniPause, this.miniSpeed, this.miniSpeedActual,
      this.button('scenario-mini-capture', '', () => this.capture(), {class: 'sc-button sc-icon', icon: 'camera', 'aria-label': '사진', title: '사진'}),
      this.button('scenario-mini-focus-mode', '', () => this.onFocusMode(),
        {class: 'sc-button sc-icon', icon: 'focus', 'data-sound': 'ui.tab', 'aria-label': '시야 집중', title: '시야 집중: 지도만 남김'}),
      this.miniRecord, this.miniRecordBadge,
      this.button('scenario-restore', '', () => this.setMinimised(false), {class: 'sc-button sc-icon sc-minimise', icon: 'down', 'aria-label': '펼치기', title: '펼치기'}),
      this.button('scenario-mini-close','운항 끝내기',e=>this.requestEnd(e?.currentTarget),{class:'sc-button sc-close',icon:'power','data-sound':'ui.tab'}));
  }
  dashboard() {
    const list = this.el('div', {class: 'sc-figures', id: 'scenario-figures'});
    for (const figure of FIGURES) {
      const value = this.el('strong', {text: '-'});
      const note = this.el('small', {text: ''});
      list.append(this.el('div', {class: 'sc-figure', 'data-id': figure.id},
        this.el('span', {class: 'sc-figure-label', text: figure.label}), value, note));
      this.figures.set(figure.id, {value, note, figure});
    }
    return list;
  }
  speedOptions() {
    this.speedButtons = new Map();
    this.speedCaption = this.el('span', {text:'재생 속도'});
    const speeds = this.el('div', {class:'sc-speeds', role:'group', 'aria-label':'재생 속도'}, this.speedCaption);
    for (const speed of SPEEDS) {
      const button = this.button(`scenario-speed-${speed}`, `×${speed}`, () => {
        this.disclose(null, true);
        void this.setSpeed(speed);
      }, {class: 'sc-button sc-speed', 'data-sound': 'ui.step'});
      this.speedButtons.set(speed, button);
      speeds.append(button);
    }
    return speeds;
  }
  transport() {
    const run = action => () => {this.disclose(null, true); action();};
    this.recordButton = this.button('scenario-record', '녹화', run(() => this.toggleRecording()), {icon:'record'});
    this.captureButton = this.button('scenario-capture', '사진', run(() => this.capture()), {icon:'camera'});
    this.stopButton = this.button('scenario-stop', '저장 후 정지', run(() => void this.stopDay()),
      {icon:'stop', title:'결과를 저장하고 현재 계획은 열어 두기', 'data-sound':'ui.off'});
    return this.el('div', {class:'sc-transport'},
      this.el('div', {class:'sc-transport-group'}, this.captureButton, this.recordButton,
        this.button('scenario-focus-mode', '지도만 보기', run(() => this.onFocusMode()),
          {icon:'focus', 'data-sound':'ui.tab', title:'다른 창을 숨기고 지도에 집중'})),
      this.el('div', {class:'sc-transport-group'},
        this.button('scenario-reset', '처음으로', run(() => void this.reset()),
          {icon:'rotate_left', title:'시간표를 처음으로 되돌리기', 'data-sound':'ui.tick'}),
        this.stopButton,
        this.button('scenario-end', '운항 끝내기', () => this.requestEnd(this.groups.get('more').button),
          {icon:'power', title:'운항 기록을 저장하고 계획 닫기', 'data-sound':'ui.tab'})));
  }
  speedReadout() {
    this.speedRequested=this.el('strong',{id:'scenario-speed-requested',text:'—'});
    this.speedActual=this.el('strong',{id:'scenario-speed-actual',text:'—'});
    this.speedMax=this.el('strong',{id:'scenario-speed-max',text:'—'});
    this.speedFreshness=this.el('span',{id:'scenario-speed-freshness',text:'상태 확인 전'});
    this.speedLoad=this.el('span',{id:'scenario-speed-load',text:'대기'});
    this.flightModel=this.el('p',{class:'sc-flight-model'});
    const reading=(label,node,title) => this.el('span',{class:'sc-speed-reading',...(title ? {title} : {})},
      this.el('span',{text:label}),node);
    this.playbackInfo=this.el('details',{class:'sc-playback-info',id:'scenario-playback-info',ontoggle:()=>this.measure()},
      this.el('summary',{class:'sc-speed-readout'},
        reading('선택 배속',this.speedRequested),reading('실제 배속',this.speedActual),this.speedLoad,
        this.el('span',{class:'sc-info-toggle',text:'재생 정보'})),
      this.el('div',{class:'sc-playback-notes'},
        reading('예상 한도',this.speedMax,'이 PC가 지금 따라갈 수 있는 가장 빠른 배속'),
        this.speedFreshness,
        this.el('p',{text:'4배속부터는 지상 인원과 조명, 멀리 있는 기체의 움직임을 덜 자주 표시합니다.'}),
        this.flightModel));
    return this.playbackInfo;
  }

  paint() {
    // The day moves under the assignment panel: flights become due, and one
    // taken on another screen is taken here too.
    this.manualPanel?.tick(this.status);
    const status = this.status;
    if (!this.root || !status) return;
    this.paintClock();
    this.setSpeedText(this.dayLabel, generatedDay(status) || [status.date, status.name].filter(Boolean).join(', '));
    const cancelled = status.cancelled ?? 0;
    const settled = status.flights > 0 && status.active === 0
      && status.flights_completed + cancelled === status.flights;
    const closing = (status.state === 'playing' || status.state === 'paused') && settled
      && !status.pilot_failures && !status.next_day_planning && !status.next_day_error;
    const charging = closing && status.charging_aircraft > 0;
    const waitForTime = closing && status.time_s < status.closes_s;
    updateReadout(this.stateChip, status.next_day_planning ? '다음 날 계획 중' :
      closing && status.state === 'playing' ? (charging ? '충전 중' : '운항 마무리') :
      (STATE_LABEL[status.state] ?? status.state ?? ''));
    updateAttribute(this.stateChip,'data-state', status.state ?? 'idle');
    // A fifteen-hour day takes almost five minutes to reach half a percent.
    // Keep the server clock independent of the number of completed flights.
    const percent = Math.min(100,Math.max(0,(status.progress ?? 0) * 100));
    const rounded = Number(percent.toFixed(2));
    const progress = rounded===0 || rounded===100 ? percent : rounded;
    const elapsed = percent>0 && rounded===0 ? '<0.01%' :
      percent<100 && rounded===100 ? '>99.99%' : `${rounded}%`;
    this.progressBar.style.width = `${progress}%`;
    updateAttribute(this.progressTrack,'aria-valuenow',String(progress));
    updateField(this.progressTrack, 'title', `운항 시간 진행률 ${elapsed}`);
    this.setSpeedText(this.progressValue,elapsed);
    for (const [node,seconds] of [[this.opens,status.opens_s],[this.closes,status.closes_s]]) {
      updateField(node, 'hidden', !Number.isFinite(seconds));
      const time = clockText(seconds);
      this.setSpeedText(node,time.endsWith(':00') ? time.slice(0,-3) : time);
    }
    for (const [, held] of this.figures) {
      this.setSpeedText(held.value, held.figure.of(status));
      this.setSpeedText(held.note, held.figure.note(status));
      if (held.figure.id === 'holding') updateAttribute(held.value,'data-empty',String(!status.holding));
    }
    const playing = status.state === 'playing', finished = status.state === 'finished';
    const focused = this.document.activeElement;
    const arrived = count(status.flights_completed);
    const ready = status.state==='ready' && !status.active && !status.flights_completed && !cancelled;
    let summary = ready ? `기체 ${count(status.aircraft)}대` : `운항 중 ${count(status.active)}대`;
    // Active includes gate and taxi phases. Parked aircraft are not on a flight.
    if(status.active>0 && Number.isInteger(status.airborne) && status.airborne>=0 && status.airborne<=status.active){
      summary = `지상 ${count(status.active-status.airborne)}대, 비행 ${count(status.airborne)}대`;
    }
    const completion = ready ? `전체 ${count(status.flights)}편` : `완료 ${arrived} / ${count(status.flights)}편`;
    if (closing || (finished && settled)) {
      const charge = count(status.charging_aircraft);
      if (cancelled === status.flights) summary = `${count(cancelled)}편 모두 취소`;
      else if (cancelled > 0) summary = charging
        ? `${arrived}편 도착, ${count(cancelled)}편 취소, 충전 ${charge}대`
        : `${arrived}편 도착, ${count(cancelled)}편 취소`;
      else summary = charging ? `${arrived}편 도착, 충전 ${charge}대` : `전체 ${arrived}편 도착`;
    }
    this.setSpeedText(this.activity, summary);
    updateField(this.completion, 'hidden', closing || (finished && settled));
    this.setSpeedText(this.completion, this.completion.hidden ? '' : completion);
    updateField(this.playButton, 'hidden', playing || finished);
    updateField(this.pauseButton, 'hidden', !playing);
    updateField(this.restart, 'hidden', !finished);
    updateField(this.stopButton, 'disabled', finished);
    if ([this.playButton,this.pauseButton,this.restart].includes(focused) && focused.hidden) {
      (finished ? this.restart : playing ? this.pauseButton : this.playButton).focus?.();
    }
    updateField(this.playButton, 'disabled', playing || status.state === 'finished' || Boolean(status.pilot_failures));
    this.setSpeedText(this.flightModel, status.flight_engine==='native-fastphysics-simpleflight'
      ? 'FastPhysics + SimpleFlight. 기체마다 항로 중심에서 오른쪽 30 m로 순항합니다. 충돌 회피를 보장하지 않습니다.'
      : '운동학 연습');
    updateReadout(this.engineNote, status.next_day_error?`다음 날 계획 실패: ${status.next_day_error}`:
      status.next_day_planning?'실제 종료 위치와 배터리 잔량으로 다음 날 계획 계산 중':
      status.pilot_failures?`비행 오류 ${status.pilot_failures}대`:
      closing ? [
        charging ? '마지막 비행을 마친 기체가 충전기를 연결하거나 충전하고 있습니다.' : '',
        waitForTime ? `예정 종료 시각은 ${clockText(status.closes_s)}입니다.` : '',
        status.daily_repeat ? '준비가 끝나면 다음 날 운항을 자동으로 편성합니다.' : '준비가 끝나면 운항 기록을 저장하고 종료합니다.',
      ].filter(Boolean).join(' ') : '');
    updateField(this.engineNote, 'hidden', !this.engineNote.textContent);
    updateField(this.overview, 'title', closing ? this.engineNote.textContent : [summary,this.completion.textContent].filter(Boolean).join(', '));
    updateField(this.pauseButton, 'disabled', !playing);
    const alert = status.pilot_failures || status.next_day_error || status.next_day_planning;
    const refused = writeErrors(status);
    updateField(this.alert, 'hidden', !alert && !refused);
    this.setSpeedText(this.alertRecord, refused ? `비행 기록 저장 실패 ${count(refused)}회, 저장 공간 확인` : '');
    const failure = status.pilot_failures ? status.pilot_failure : null;
    const reason = failure?.cause === 'below_altitude' ? '기체가 계획 고도보다 낮게 내려갔습니다.' :
      failure?.cause === 'waypoint_timeout' ? '제한 시간 안에 경유점에 도착하지 못했습니다.' :
      failure ? '기체의 비행 계산을 계속할 수 없습니다.' : '';
    this.setSpeedText(this.alertTitle, alert ? this.engineNote.textContent : '');
    this.setSpeedText(this.alertFlight, failure ?
      `${clockText(failure.time_s)}, ${failure.aircraft_id} (${failure.flight_id}), ${failure.origin} → ${failure.destination}` : '');
    this.setSpeedText(this.alertReason, reason);
    this.setSpeedText(this.alertHelp, status.pilot_failures && !finished ?
      '자동으로 멈췄습니다. 다시 시작하려면 ‘더보기 → 처음으로’를 선택하세요.' : '');
    updateField(this.alertInspect, 'hidden', !failure?.flight_id || typeof this.onInspectFlight !== 'function');
    updateField(this.miniFailure, 'hidden', !status.pilot_failures);
    updateField(this.miniFailure, 'title', failure ? this.alertFlight.textContent : this.alertTitle.textContent);
    updateAttribute(this.root,'data-flight-error', String(Boolean(status.pilot_failures)));
    const playable=new Set(this.playableSpeeds());
    const capacity=Number.isFinite(status.capacity_x)?`×${status.capacity_x.toFixed(1)}`:`×${status.max_speed}`;
    for (const [speed, button] of this.speedButtons) {
      const over=!playable.has(speed);
      updateField(button, 'disabled', Boolean(status.manual_aircraft)||over);
      updateField(button, 'title', status.manual_aircraft?'수동 배정 중 ×1 고정':over?`이 PC 현재 최대 ${capacity}`:'');
      updateAttribute(button,'aria-pressed', String(speed === status.speed));
      // Asked for, and played again once this computer has room for it.
      updateAttribute(button,'data-requested', String(Boolean(status.speed_limited) && speed === status.requested_speed));
      updateAttribute(button,'aria-busy',String(speed===this.requestedSpeed));
      updateReadout(button, `×${speed}${speed===this.requestedSpeed?' …':''}`);
    }
    if (this.miniPlay) {
      updateField(this.miniPlay, 'hidden', playing);
      updateField(this.miniPause, 'hidden', !playing);
      updateField(this.miniPlay, 'disabled', this.playButton.disabled);
      updateField(this.miniPause, 'disabled', this.pauseButton.disabled);
      const speed = this.requestedSpeed ?? status.speed ?? SPEEDS[0];
      const auto = status.speed_limited && !status.manual_aircraft && this.requestedSpeed == null;
      const caption = auto ? `요청 ×${status.requested_speed}, 처리 속도에 맞춰 자동 조절 중` : '재생 속도';
      this.setSpeedText(this.speedCaption, caption);
      this.setSpeedText(this.miniSpeed, auto ? `자동 ×${speed}` : `×${speed}${this.requestedSpeed ? ' …' : ''}`);
      updateField(this.miniSpeed, 'disabled', Boolean(status.manual_aircraft));
      this.setSpeedText(this.speedMenu, this.miniSpeed.textContent);
      updateField(this.speedMenu, 'disabled', this.miniSpeed.disabled);
      updateAttribute(this.speedMenu,'aria-busy', String(Boolean(this.requestedSpeed)));
      updateAttribute(this.speedMenu,'aria-label', auto ? `자동 ×${speed}, 요청 ×${status.requested_speed}` : '재생 속도');
      updateField(this.speedMenu, 'title', status.manual_aircraft ? '수동 배정 중 ×1 고정' :
        auto ? caption : '재생 속도 선택, 오른쪽 클릭으로 ×1');
      if (this.speedMenu.disabled && this.expanded === 'speed') this.disclose(null);
      updateField(this.miniSpeed, 'title', status.manual_aircraft?'수동 배정 중 ×1 고정':auto?caption:'재생 배속 변경');
      updateAttribute(this.miniSpeed,'aria-busy', String(Boolean(this.requestedSpeed)));
    }
    updateAttribute(this.root,'data-state', status.state ?? 'idle');
    updateAttribute(this.root,'data-recording', String(this.recording));
    updateAttribute(this.root,'data-minimised', String(this.minimised));
  }
  destroy() {
    this.removeRecovery();
    this.closing=true;
    this.revision++;
    this.stop();
    this.stopRecording();
    this.release();
    this.root?.remove();
    this.root = null;
  }
}
