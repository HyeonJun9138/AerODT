// One flight on the map: a saved plan is flown (or its pilot seated), a stored record is read, and either is played.
// What is flown is chosen on the page 임무 생성, what is replayed on 비행 기록; the strip is flight_control_bar.js.
// Playback consumes recorded states; it does not command a pilot or grant
// traffic clearance. In particular, player pause must never mean airborne hold.
import {readRun, resolvePlan, sampleRun, totalSeconds} from '../../../../../platform/web/flight_plan.js';
import {FlightControlBar} from '../../../../../platform/web/flight_control_bar.js';
import {FLIGHT_SPEEDS} from '../../../../../platform/web/flight_readouts.js';
export {MODE_LABEL} from '../../../../../platform/web/flight_control_bar.js';

// The player advances on animation frames rather than on a timer: a flight
// stepped ten times a second reads as a stutter however smooth the path is,
// and at ×30 each step would be a jump of half a kilometre. A frame callback
// moves it every frame the map draws instead.
export const SPEEDS = FLIGHT_SPEEDS;
export const DEFAULT_SPEED = 1;
// The one place of the server's flight calculation: how often it is asked for again, how long an answer has to last
// until it is said to be computing, and when the waiting ends.
const PLACE = Object.freeze({again_ms: 600, said_ms: 1500, limit_ms: 180000});
// What the server or the line said, in words a person can act on; a sentence of ours stays as it is.
export function inWords(error, otherwise = '비행 화면 열기 실패') {
  const said = error?.data?.message ?? error?.message ?? '', code = Number(error?.status ?? /^HTTP (\d{3})/.exec(said)?.[1]);
  if (code === 401 || code === 403) return '로그인 필요';
  if (code === 404) return '저장된 기록 없음';
  if (code >= 500 && !error?.data?.message) return '서버 응답 오류, 잠시 후 다시 시도';
  if (error?.name === 'TimeoutError' || /Failed to fetch|NetworkError/.test(said)) return '서버 연결 실패, 연결 확인 후 다시 시도';
  return /[가-힣]/.test(said) ? said : otherwise;
}

export class PlanPanel {
  constructor({api, notify = () => {}, document = globalThis.document, onPlan = () => {},
    onSample = () => {}, onFollow = () => {}, onManual = null, onManualStop = () => {}, onDismiss = null, onRecords = null, twinBusy = () => null, controlHost = null,
    groundHeights = async () => null, groundAt = () => null, deckTop = () => null, demandPanel = null, isReplay = () => false,
    departure = () => ({}), waitForScene = null, requireTerrain = false,
    setTimer = globalThis.requestAnimationFrame?.bind(globalThis),
    clearTimer = globalThis.cancelAnimationFrame?.bind(globalThis),
    later = (run, ms) => globalThis.setTimeout(run, ms),
    now = () => (globalThis.performance?.now?.() ?? Date.now())}) {
    Object.assign(this, {api, notify, later, document, onPlan, onSample, onFollow, onManual, onManualStop, onDismiss, onRecords, twinBusy, groundHeights, groundAt, deckTop,
      demandPanel, departure, waitForScene,requireTerrain,setTimer, clearTimer, now});
    // Whether the camera rides with the aircraft, like tracking a live one.
    this.following = false;
    this.controls = new FlightControlBar({document, host: controlHost, actions: {
      toggle: () => this.toggle(), dismiss: () => (this.onDismiss ? this.onDismiss() : this.clearFlight()), records: () => (this.onRecords ? this.onRecords() : this.clearFlight()),
      scrub: time => this.seek(time), again: () => this.again(), replay: isReplay,
      speeds: SPEEDS, setRate: value => this.setSpeed(value), groundAt: position => this.groundAt(position),
    }});
    this.plan = null; this.purpose = null;
    // Why the last flight or record did not come to the map.
    this.reason = '';
    // What the simulation engine produced and the Data Layer kept: the states
    // this panel plays back. It computes nothing about the flight itself.
    this.run = null; this.recorded = null;
    this.time = 0; this.speed = DEFAULT_SPEED; this.timer = null; this.lastTick = null;
    this.requestEpoch = 0;
    this.replayHidden = false;
  }
  // The setup of a day still hangs on this panel (simulation_panel.js).
  setPurpose(purpose) {
    if (!['single', 'multi', 'example', 'custom'].includes(purpose)) return false;
    this.purpose = purpose;
    if (this.demandPanel) this.demandPanel.viewMode = purpose === 'example' ? 'example' : 'custom';
    return true;
  }
  render(body) {
    body.textContent = '';
    if (this.purpose === 'single') return Promise.resolve();
    this.demandPanel?.render(body);
    return Promise.resolve(this.demandPanel?.ready);
  }
  // Closing an editor is not stopping the flight on the map.
  deactivate() {this.demandPanel?.deactivate();}

  // The pilot's seat in the saved plan's aircraft, at its gate. True once the cockpit is entered, false when it
  // could not be (`reason` says why), nothing when another request took its place meanwhile.
  async seat() {
    this.pause();this.onManualStop();this.manualSample=null;this.building=true;
    const manualEpoch=this.requestEpoch;
    const current=()=>!this.destroyed&&manualEpoch===this.requestEpoch;
    try{
      this.stage?.('terrain');
      const resolved=await resolvePlan(this.prepared.plan,{groundHeights:this.groundHeights,deckTop:this.deckTop});
      if(!current())return;
      if(!this.onManual)throw new Error('직접 조종 연결 없음');
      this.plan=resolved;this.recorded=null;this.controls.destroy();this.onPlan(resolved);
      this.stage?.('scene');
      const result=await this.onManual({plan_id:this.prepared.plan_id,plan:resolved});
      if(!current())return;
      this.run={run_id:result.run_id};
      return true;
    }catch(error){
      if(!current())return;
      this.reason=inWords(error);this.onManualStop();
      return false;
    }finally{if(current())this.building=false;}
  }

  // 계획 비행: the plan is saved, flown (or the pilot seated) and stood on the map in one pass. `onStage`
  // hears how far it is ('plan', 'fly', 'record', 'terrain', 'scene'). Answers once the flight is on the map and
  // throws with the reason when it is not. A cancelled launch throws too, with `cancelled` set.
  async launch(request,{onStage=()=>{}}={}) {
    const stopped=()=>Object.assign(Error('비행 준비 취소'),{cancelled:true});
    if(this.destroyed)throw stopped();
    if(this.preparing||this.building)throw Error('다른 비행 준비 중');
    const busy=this.twinBusy?.();
    if(busy)throw Error(busy);
    this.pause();this.onManualStop();
    // A recording put aside gives its place to this flight. The map is often ready before the plan and would bring it back.
    if(this.replayHidden)this.plan=this.run=this.recorded=null;
    const epoch=++this.requestEpoch;
    const manual=request?.control_mode==='manual';
    this.controlMode=manual?'manual':'autopilot';
    this.retry=null;this.prepared=null;this.reason='';
    this.stage=onStage;
    try{
      onStage('plan');
      this.preparing=true;
      let answer;
      try{answer=await this.api.prepare({...this.departure(),...request,...(manual?{control_mode:'manual'}:{})});}
      catch(failure){
        if(this.destroyed||epoch!==this.requestEpoch)throw stopped();
        throw Error(inWords(failure,'비행 계획 저장 실패'));
      }finally{if(epoch===this.requestEpoch)this.preparing=false;}
      if(this.destroyed||epoch!==this.requestEpoch)throw stopped();
      if(!answer?.plan_id||!answer?.plan)throw Error('비행 계획 응답 오류');
      this.prepared=answer;
      let shown=manual?await this.seat():await this.execute({create:answer.plan_id});
      // The first drawing of an aircraft can outlast the scene's wait. The saved record is stood on the map once
      // more before giving up; nothing is computed again.
      if(shown===false&&!manual&&this.retry?.runId){
        this.reason='';
        shown=await this.execute(this.retry);
      }
      if(shown===undefined)throw stopped();
      if(!shown||(!manual&&this.replayHidden))throw Error(this.reason||'비행 화면 열기 실패');
      return {plan:this.plan,run:this.run};
    }finally{if(this.stage===onStage)this.stage=null;}
  }

  // One saved plan has a unique ID. A lost response is looked up by that ID,
  // never by "latest", which could be a different user's flight.
  async recover(planId,signal) {
    // A disconnected POST keeps running on the server. Only read the exact
    // prepared plan, and stop on navigation, ambiguity or a bounded wait.
    for(let n=0;n<=20;n++){
      signal.throwIfAborted();
      const {runs}=await this.api.runs(signal);
      const matches=runs.filter(r=>r.summary?.execution?.plan_id===planId);
      if(matches.length===1)return matches[0].run_id;
      if(matches.length>1)throw Error('같은 계획의 기록 여러 건, 비행 기록에서 선택');
      if(n<20)await this.waitForRun(signal);
    }
    throw Error('완료된 기록 없음, 잠시 후 비행 기록에서 확인');
  }

  waitForRun(signal){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const stop=()=>{clearTimeout(timer);reject(signal.reason);};
      const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},2000);
      signal.addEventListener('abort',stop,{once:true});
    });
  }

  async readRecord(runId){
    const [data,series]=await Promise.all([this.api.run(runId),this.api.states(runId)]);
    if(data?.run?.run_id!==runId||series?.run_id!==runId)throw Error('요청한 기록과 다른 응답');
    return {...data,states:series.states};
  }

  // 다시 보기 (2026-12-26): a stored record stood on the map under the caller's cover. Answers when it is there and
  // throws with the reason when it is not, as launch() does.
  async replay(runId,{onStage=()=>{}}={}) {
    const stopped=()=>Object.assign(Error('기록 열기 취소'),{cancelled:true});
    if(this.destroyed)throw stopped();
    if(this.preparing||this.building)throw Error('다른 비행 준비 중');
    const busy=this.twinBusy?.();
    if(busy)throw Error(busy);
    this.controlMode='autopilot';this.prepared=null;
    this.stage=onStage;
    try{
      const shown=await this.execute({runId},{archive:true});
      if(shown===undefined)throw stopped();
      if(!shown||this.replayHidden)throw Error(this.reason||'기록 화면 열기 실패');
      return {plan:this.plan,run:this.run};
    }finally{if(this.stage===onStage)this.stage=null;}
  }

  cancelStaged(){
    if(!this.staging)return;
    this.staging=false;this.setFollowing(false);
    this.plan=this.run=this.recorded=null;this.time=0;this.controls.destroy();
    this.onPlan(null);
  }

  get displayedPlan() {
    return this.replayHidden && this.recorded ? null : this.plan;
  }

  // A recording belongs to one task. Leaving the editor for the map is fine,
  // but switching to scheduling or reporting releases the map and the clock.
  async setReplayVisible(visible) {
    if (this.destroyed || this.replayHidden === !visible) return;
    if (visible && this.twinBusy?.()) return;
    this.replayHidden = !visible;
    if (!this.recorded) return;
    if (!visible) {
      this.pause();
      if (this.staging) {
        ++this.requestEpoch;
        this.pendingScene?.abort();
        this.staging = this.building = false;
      }
      if (this.following) this.onFollow(null);
      this.controls.destroy();
      this.onPlan(null);
      return;
    }
    if (this.building) return;
    const epoch=++this.requestEpoch;
    this.building=true;
    this.pendingScene=new AbortController();
    try {
      await this.presentRecording(this.pendingScene.signal);
      if (this.destroyed || epoch !== this.requestEpoch) return;
    } catch (error) {
      if (this.destroyed || epoch !== this.requestEpoch) return;
      this.replayHidden=true;
      this.staging=false;
      this.onFollow(null);
      this.onPlan(null);
      this.reason=inWords(error);
      this.notify('warning',this.reason);
    } finally {
      if (epoch === this.requestEpoch) {
        this.building=false;this.pendingScene=null;
      }
    }
  }

  async presentRecording(signal) {
    this.staging=true;
    this.onPlan(this.plan);
    if (this.waitForScene) {
      const sample=sampleRun(this.recorded,this.time);
      this.onSample(sample);
      if (this.following) this.onFollow(sample,{reset:true});
      await this.waitForScene({signal,onStage:this.stage});
      if (signal.aborted || this.replayHidden || this.destroyed) return;
    }
    this.staging=false;
    this.building=false;
    this.drawMonitor();
  }

  // The server computes one flight at a time. While the calculation of a start that was called off, or of another
  // visitor, still holds the place, this start asks again until it is free. Null when it was called off itself.
  async flown(plan_id,current) {
    const since=this.now();
    for(let refused=false;;refused=true) {
      let asking=true;
      if(refused)this.later(()=>{if(asking&&current())this.stage?.('fly');},PLACE.said_ms);
      else this.stage?.('fly');
      try{return await this.api.fly({plan_id});}
      catch(error){if(error.data?.error!=='run_busy'||this.now()-since>PLACE.limit_ms)throw error;}
      finally{asking=false;}
      if(current())this.stage?.('wait');
      await new Promise(done=>this.later(done,PLACE.again_ms));
      if(!current())return null;
    }
  }
  // A batch run is immutable. Ask for another run of the same prepared plan,
  // preserving all wind choices up to this instant, including after a seek.
  async changeWind(input) {
    const plan_id=this.prepared?.plan_id, plan=this.plan, at=this.time, epoch=this.requestEpoch;
    if(!plan_id||this.controlMode!=='autopilot'||!this.recorded?.length||this.replayHidden||this.destroyed||
       this.building||this.windPending||sampleRun(this.recorded,at)?.done)throw Error('비행 중에만 변경할 수 있습니다.');
    const changes=(plan.execution?.wind_changes??[]).filter(edit=>edit.time_s<at);
    if(changes.length>=64)throw Error('한 비행에서 바람은 64회까지 변경할 수 있습니다.');
    changes.push({time_s:at,...input});
    const playing=this.timer!==null;
    this.pause();
    this.windPending=epoch;
    const current=()=>!this.destroyed&&this.requestEpoch===epoch&&!this.replayHidden;
    try {
      const answer=await this.api.fly({plan_id,wind_changes:changes});
      if(!current()||this.plan!==plan||this.time!==at)throw Error('비행 시점이 바뀌었습니다.');
      const next=answer?.plan, accepted=next?.execution?.wind_changes?.at(-1);
      if(!answer?.run?.run_id||next?.execution?.plan_id!==plan_id||next?.legs?.length!==plan.legs.length||
         !answer.states?.length||!answer.states[0].wind_ned_mps||accepted?.time_s!==at||
         !Object.entries(input).every(([key,value])=>accepted[key]===value))throw Error('바람 변경을 확인하지 못했습니다.');
      // Same route, deck and terrain. Keep the existing model and cockpit camera in place.
      const resolved={...next,rounded:plan.rounded,resolved:plan.resolved,
        legs:next.legs.map((leg,i)=>({...leg,path:plan.legs[i].path}))};
      const recorded=readRun(resolved,answer.states);
      this.plan=resolved;this.run=answer.run;this.recorded=recorded;
      this.onPlan(resolved,{retimed:true});
      this.drawMonitor();
      return accepted;
    } catch(error) {
      throw Error(inWords(error,'바람 변경 실패'));
    } finally {
      if(this.windPending===epoch)this.windPending=null;
      if(current()&&playing)this.play();
    }
  }
  async execute(request,{archive=false}={}) {
    this.onManualStop();this.pause();
    const epoch=++this.requestEpoch;
    const current=()=>!this.destroyed&&epoch===this.requestEpoch;
    this.pendingScene=new AbortController();
    this.building=true;if(!archive)this.retry=null;this.reason='';
    let recovery=request;
    try {
      let answer=request.answer;
      if(request.create){
        try{
          answer=await this.flown(request.create,current);
          if(!current())return;
          if(!answer?.run?.run_id)throw Error('기록 미확인');
        }catch(error){
          if(!current())return;
          if(!this.api.run||error.status>=400&&error.status<500&&error.status!==408){
            recovery=null;throw Error(inWords(error,'비행 계산 실패'));
          }
          recovery={planId:request.create};
        }
      }
      if(!current())return;
      if(!answer?.run?.run_id){
        this.stage?.('record');
        const runId=recovery.runId??await this.recover(recovery.planId,this.pendingScene.signal);
        if(!current())return;
        recovery={runId};
        answer=await this.readRecord(runId);
      }
      if(!current())return;
      recovery={runId:answer.run.run_id};
      const expected=request.create??request.planId;
      const received=answer.run.summary?.execution?.plan_id;
      if(expected&&received&&expected!==received){
        recovery={planId:expected};throw Error('계획 번호 불일치');
      }
      if(!answer.plan?.legs?.length||!answer.states?.length)throw Error('기록에 비행 단계 또는 상태 없음');
      this.stage?.('terrain');
      // A retry reads this exact saved run. Keep the immutable response only
      // for embedded clients with no read endpoint.
      if(!this.api.run)recovery={answer};
      const signal=this.pendingScene.signal;
      const resolved=await resolvePlan(answer.plan,{groundHeights:points=>this.groundHeights(points,{signal}),deckTop:this.deckTop,requireTerrain:this.requireTerrain});
      if(!current())return;
      const recorded=readRun(resolved,answer.states);
      this.stage?.('scene');
      this.controls.destroy();
      this.plan=resolved;this.run=answer.run;this.recorded=recorded;this.time=0;
      this.following=true;
      if(this.replayHidden)return true;
      await this.presentRecording(this.pendingScene.signal);
      if(!current())return;
      return true;
    }catch(error){
      if(!current())return;
      this.cancelStaged();if(!archive)this.retry=recovery;
      // The cover of the flight says it (launch, replay).
      this.reason=error.name==='AbortError'?'비행 화면 전환으로 취소':inWords(error);
      return false;
    }finally{
      if(current()){
        this.building=false;this.pendingScene=null;
      }
    }
  }

  clearFlight() {
    this.onManualStop();this.manualSample=null;
    if (this.destroyed) return;
    ++this.requestEpoch; // Discard every late save/run/terrain response.
    this.pendingScene?.abort();this.staging=false;this.retry=null;
    this.preparing = false; this.building = false;
    this.pause(); this.setFollowing(false);
    this.prepared = null; this.reason = '';
    this.plan = null; this.run = null; this.recorded = null; this.time = 0;
    this.onPlan(null); this.drawMonitor();
  }

  // ---- playing it -------------------------------------------------------
  emit({resetCamera=false}={}) {
    const sample = this.recorded ? sampleRun(this.recorded, this.time) : null;
    if (sample) this.showSample(sample);
    this.onSample(sample);
    if (sample && this.following) this.onFollow(sample,{reset:resetCamera});
    return sample;
  }
  // The camera rides with the aircraft, as it does for a tracked live one.
  acceptManualSample(sample) {
    this.manualSample=sample;
    if(this.controlMode==='manual'&&this.following&&sample)this.onFollow(sample);
  }
  setFollowing(following) {
    this.following = Boolean(following);
    this.showTransport();
    // Letting go hands the camera back rather than leaving it locked.
    if (!this.following) {this.onFollow(null); return;}
    if (this.recorded) this.onFollow(sampleRun(this.recorded, this.time));
    else if(this.controlMode==='manual'&&this.manualSample)this.onFollow(this.manualSample);
  }
  play() {
    if (this.destroyed || this.building || this.windPending===this.requestEpoch || this.replayHidden || !this.recorded?.length || this.timer !== null) return;
    if (sampleRun(this.recorded, this.time)?.done) this.time = 0;
    this.lastTick = this.now();
    this.timer = this.setTimer(at => this.tick(at));
    this.showTransport();
  }
  pause() {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null; this.lastTick = null;
    this.showTransport();
  }
  toggle() {if (this.controls.over) this.again(); else if (this.timer === null) this.play(); else this.pause();}
  // Once more from the beginning.
  again() {this.seek(this.controls.from ?? 0); this.play();}
  // `at`: the time the picture shows that this step is for.
  tick(at) {
    const now = Number.isFinite(at) ? at : this.now();
    // A frame that arrives after a long stall (a tab in the background, a
    // terrain load) would jump the aircraft across the city; a frame's worth
    // of flight is the most any one step may advance.
    const elapsed = Math.min(0.25, Math.max(0, (now - (this.lastTick ?? now)) / 1000));
    this.lastTick = now;
    const total = totalSeconds(this.plan);
    this.time = Math.min(total, this.time + elapsed * this.speed);
    const sample = this.emit();
    // The flight ends where it ends; it does not loop on its own.
    if (sample?.done) {this.time = total; this.pause(); return;}
    if (this.timer !== null) this.timer = this.setTimer(next => this.tick(next));
  }
  seek(seconds) {
    if(this.windPending===this.requestEpoch)return;
    this.time = Math.min(totalSeconds(this.plan), Math.max(0, Number(seconds) || 0));
    this.emit({resetCamera:true});
  }
  setSpeed(multiple) {
    this.speed = SPEEDS.includes(Number(multiple)) ? Number(multiple) : DEFAULT_SPEED;
    this.showTransport();
  }

  // ---- what it shows ----------------------------------------------------
  drawMonitor() {
    this.controls.show(this.plan, this.run, this.recorded);
    this.showTransport();this.emit();
  }
  showSample(sample) {this.sample = sample; this.controls.update(sample);}
  showTransport() {
    this.controls.transport({playing: this.timer !== null, speed: this.speed});
  }
  destroy() {
    this.onManualStop();
    this.destroyed = true;
    this.pendingScene?.abort();
    ++this.requestEpoch;
    this.pause();
    if (this.following) this.setFollowing(false);
    this.controls.destroy();
  }
}
