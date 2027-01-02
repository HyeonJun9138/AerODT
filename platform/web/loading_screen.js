import {loadingWord, turnWord} from './loading.js';
// A completed launch hands over immediately. Only a degraded launch has
// a warning to read before the next screen appears.
const WARNING_HOLD_MS = 900;
const REDUCED_MOTION_WARNING_MS = 2000;
const HAND_OVER_MS = 240;
const REDUCED_MOTION_HAND_OVER_MS = 80;
// How long a finished screen waits for the one that follows before it leaves regardless.
const NEXT_SCREEN_PATIENCE_MS = 10000;
const bounded=value=>Number.isFinite(value)?Math.max(0,Math.min(100,value)):0;

export class LoadingScreen {
  constructor({root,progress,status,retry,requestFrame=fn=>requestAnimationFrame(fn),
    cancelFrame=id=>cancelAnimationFrame(id),now=()=>performance.now(),isVisible=()=>!document.hidden}) {
    Object.assign(this,{root,progress,status,retry,requestFrame,cancelFrame,now,isVisible});
    this.generation=0;this.frame=null;this.disposed=false;this.shown=0;
    root.dataset.phase='loading';retry.hidden=true;this.paint(0,0);
  }
  paint(shown,actual) {
    if(this.disposed || this.root.dataset.phase!=='loading')return;
    const value=Math.min(bounded(shown),bounded(actual));
    this.draw(value);
  }
  draw(value) {
    this.shown=value;
    // Do not repaint the path for invisible sub-pixel progress or
    // write its accessible value on every animation frame.
    const painted=Math.floor(value*100)/100;
    if(painted!==this.painted){
      this.progress.style.setProperty('--loading-progress',`${painted}%`);this.painted=painted;
    }
    const readable=String(Math.floor(value));
    if(readable!==this.readable){
      this.progress.setAttribute('aria-valuenow',readable);
      this.progress.setAttribute('data-percent',readable);this.readable=readable;
    }
  }
  setStatus(words) {
    const message=loadingWord(words);
    if(!this.disposed && this.root.dataset.phase==='loading')turnWord(this.status,message);
  }
  // A slow workspace can open after the fade. The hidden cover still says
  // 'leaving', so neither visibility nor phase alone identifies the first visit.
  takeShare() {
    if(this.disposed || this.transferred || this.root.dataset.phase!=='leaving')return 0;
    this.transferred=true;
    return this.shown/100;
  }
  cancel() {
    this.generation++;
    if(this.frame!==null)this.cancelFrame(this.frame);
    this.frame=null;
  }
  // `holdMs` replaces how long the finished screen is held before the hand-over: an arrival
  // for a change of domain (shell/home_transitions.js) has nothing on it to be read.
  // `until` settles once the screen that follows can be drawn. Leaving sooner uncovers what
  // lies under both, the bare map with its first-generation menu.
  finish(percent,message,{reducedMotion=false,holdMs,until,onLeave=()=>{}}={}) {
    // Late completion reports must not restart the entry flight or its fade.
    if(this.disposed || this.root.dataset.phase!=='loading')return;
    this.cancel();
    const target=bounded(percent),from=Math.min(this.shown,target);
    const warning=target<100?(reducedMotion?REDUCED_MOTION_WARNING_MS:WARNING_HOLD_MS):0;
    const hold=Number.isFinite(holdMs)&&holdMs>=0?holdMs:warning;
    const duration=Math.min(240,Math.max(80,(target-from)*2.4));
    const animate=!reducedMotion && target>from;
    this.draw(animate?from:target);this.root.hidden=false;
    this.status.textContent=message;this.root.setAttribute('aria-busy','false');
    this.root.dataset.phase=animate?'settling':'ready';this.retry.hidden=true;
    const generation=this.generation;
    let handedOver=false,arrived=until===undefined;
    if(!arrived)Promise.resolve(until).catch(()=>{}).then(()=>{arrived=true;});
    const entryFailed=()=>{
      if(this.disposed || generation!==this.generation)return;
      this.fail('지도 열기 실패, 다시 시도 필요',this.shown);
    };
    const handOver=()=>{
      if(handedOver)return;handedOver=true;
      try {
        // The map owns its animation. Observe failure without holding the veil
        // over that animation or allowing a rejected entry to become unhandled.
        const entry=onLeave();
        if(entry && typeof entry.then==='function')Promise.resolve(entry).catch(entryFailed);
      } catch {entryFailed();}
    };
    let elapsed=0,last=this.now();
    const tick=timestamp=>{
      if(this.disposed || generation!==this.generation)return;
      const dt=Math.min(50,Math.max(0,timestamp-last));last=timestamp;
      if(this.isVisible()){
        elapsed+=dt;
        if(this.root.dataset.phase==='settling'){
          const t=Math.min(1,elapsed/duration);
          this.draw(from+(target-from)*(1-(1-t)**2));
          if(t===1){this.draw(target);this.root.dataset.phase='ready';elapsed=0;}
        }else if(this.root.dataset.phase==='ready' && elapsed>=hold && (arrived || elapsed>=hold+NEXT_SCREEN_PATIENCE_MS)){
          // The map starts moving as the veil starts lifting, so it is already
          // arriving by the time it can be seen.
          this.root.dataset.phase='leaving';elapsed=0;handOver();
          if(this.disposed || generation!==this.generation)return;
        }else if(this.root.dataset.phase==='leaving' && elapsed>=(reducedMotion?REDUCED_MOTION_HAND_OVER_MS:HAND_OVER_MS)){
          // On its way into a card of home it goes when it has arrived there (shell/scenes/scene.js landScene).
          if(this.root.dataset.landing===undefined)this.root.hidden=true;
          this.frame=null;return;
        }
      }
      this.frame=this.requestFrame(tick);
    };
    this.frame=this.requestFrame(tick);
  }
  fail(message,percent) {
    if(this.disposed)return;
    this.cancel();this.root.hidden=false;this.root.dataset.phase='loading';this.paint(percent,percent);
    this.root.dataset.phase='error';this.root.setAttribute('aria-busy','false');
    this.status.textContent=message;this.retry.hidden=false;
  }
  destroy(){this.cancel();this.disposed=true;}
}
