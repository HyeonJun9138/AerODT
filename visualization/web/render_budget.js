import {SteadyFrames} from './frame_timing.js';
import {CARD_SHARE} from './graphics_time.js';
// Display-only budget: never cut viewing distance or alter source geometry.
// DOM text is independent of this buffer (map labels are briefly resampled).
// Adapt to sustained navigation load where fewer pixels are shown to help, and
// restore native resolution at rest. Ignore long scheduling gaps.
//
// A still view is deliberately never softened here, however slow it is: that is
// what `display_resolution` grades the display for. If a held view cannot carry
// its resolution, the base resolution is what is wrong, not this buffer.
//
// But coming back up is a step, not a snap. Handing the full buffer back the
// instant the camera settled, whatever the frames were doing, put the whole cost
// straight back on; the next touch of the camera took it off again 180 ms later,
// and with a nudge every couple of seconds the buffer swung 1.00 - 0.85 - 1.00
// without ever reaching the floor it was heading for. Simulated against this
// class: ten direction changes in twelve seconds, and a mean of 12.5 fps against
// the 15.9 fps the same scene held when the camera never stopped and the buffer
// simply stayed down. The operator sees that as the image surging and stalling.
const RESTORE_STEP_MS=400,RESTORE_STEP=.05;
// Wall-clock intervals for secondary animation during a scheduled UAM day.
const ordinary=Object.freeze({passengerMs:0,lampMs:45,actuatorMs:0});
const fast=Object.freeze({passengerMs:90,lampMs:100,actuatorMs:80});
const faster=Object.freeze({passengerMs:175,lampMs:160,actuatorMs:140});
const fastest=Object.freeze({passengerMs:250,lampMs:200,actuatorMs:180});
export function scenarioAnimationBudget(samples,streamingSlowly=false){
  if(!samples?.scenarioStream)return ordinary;
  const speed=samples.clockRate;
  return speed>=8?fastest:speed>=6?faster:speed>=4||(speed>0&&streamingSlowly)?fast:ordinary;
}
// When the caller knows the display's refresh period (`displayMs`), "slow" is
// measured against what the display can show, not a fixed 26 ms. On a 32 Hz
// remote display every frame took 31 ms, every moving frame counted as slow,
// and the buffer went to 70% on the first touch and never came back (baseline
// 2026-11-23: resolutionScale 0.7 for the whole play). On a 60 Hz display the
// ladder spent eight reallocations per touch of the camera: two cuts and six
// +0.05 steps back, each one rebuilding every framebuffer. With the period
// known there is one cut, straight to the floor, and one restore, straight to
// full, once the view has rested. A frame whose main-thread work (`cpuMs`)
// fills most of its interval is not cut at all: fewer pixels do not make the
// CPU faster, and the resize itself is a hitch.
const PACED_SLOW=1.35,PACED_AFFORD=1.12,PACED_REST_MS=1200,PACED_CPU_SHARE=.6;
// And fewer pixels only help a display whose frames wait for its pixels. A phone drew twenty frames a second at two
// million pixels and 13 to 28 at a fifteenth of them (2026-12-17), its frames being the main thread's, and as a display
// that stays slow never meets the condition for getting its pixels back, it kept a soft picture for the whole session
// for nothing. So the first cut at a view size
// is a trial: the frames of the turning view are measured before it and, for a second or more, after it, and unless
// they became this much shorter the pixels are given back and the buffer is left alone at this size. Where the cut
// helps, the rules above hold as they are.
//
// Neither measure counts a frame in which something arrived, nor the next, which draws it for the first time: they are
// as long as that work whatever the size of the picture. `arrivals` are the map's counters of it (ground, city tiles
// and the documents that name them, vertiport parts), and one that changed is an arrival; one that merely waits for
// the network costs a frame nothing. A first turn over a new place is mostly such frames, so its verdict comes from
// the turns after it. An approach is not cut for by itself for the same reason: what it is slow with is what it
// brings in.
const TRIAL_GAIN=.92,TRIAL_FRAMES=20,TRIAL_MS=1000;
// Frames after a change of size that still carry the change (44-68 ms for the framebuffers), and how many cuts may
// end before there were frames enough to judge by: each costs two such changes, so then there is a pause.
const TRIAL_SETTLE=4,TRIAL_CUTS=3,TRIAL_PAUSE_MS=60000;
// Intervals come in whole refreshes, and that hid the very gain the trial looks for: on a 32 Hz display 60 ms of
// drawing with all the pixels and 36 with half of them are 62 ms and, every other frame, 62 again. Where the graphics
// card tells its own time (graphics_time.js: `timed`, and a reading in `graphics`) the trial goes by that. It is steady
// enough that a few frames on each side of the cut decide, a turn that brings in tiles can be cut for like any other
// (the clock does not see the main thread's work), and nothing has to be drawn both ways at rest. It also says at once
// when a slow frame is not the card's doing, because the card is done within CARD_SHARE of the time a frame has or
// before the main thread is: then nothing is cut. And it says how much is wanted. About half of a map's time on the
// card goes with its pixels, so a card a little behind is given GENTLE_CUT of the width, which nobody sees in a turning
// view, and the floor only if that was not enough. A cut that brought nothing is tried again after a pause, for the
// next view may have fewer triangles and more to gain.
//
// A few frames are also few. A quick card that something else holds up for four pictures is not behind, so every one
// of the frames before a cut has to be late. And a turn from the river into the city makes the picture heavier while it
// is tried smaller: 40 ms whole, 45 with the cut, 60 whole again. So a cut that seems to bring nothing is weighed once
// more, against the whole picture from before it and from after it (AGAIN_FRAMES), before the pause begins.
//
// With the clock the smaller picture is for a view in motion only. At rest the pixels always come back, and what a view
// at rest cannot carry is the display's to judge (display_resolution.js); on the way the same view is measured small
// and whole, which confirms the cut or takes it back. A view that never rests (one that follows an aircraft, a cockpit)
// gets them back as soon as the whole picture would be in time, by what the smaller one takes and what the cut has
// been shown to save (`fits`): not sooner than BACK_MS after it, and each time in the same motion after twice as long.
// And pixels are the last thing to go. While the display can still give up what the eye misses less (`spare`: the
// second sample, the decoration), a card that is only a little behind is waited for, SPARE_MS at most.
const TIMED_FRAMES=8,TIMED_MS=250,TIMED_LATE=1.05,GENTLE_CUT=.85,GENTLE_SHARE=.86,AGAIN_FRAMES=5;
const BACK_MS=2000,BACK_SHARE=.95,SPARE_MS=3000,SPARE_LATE=1.35;
// Ignore translation of the aircraft, not its rotation: a yaw exposes new
// city geometry even when the pilot never moves their head. Use the rendered
// camera basis so body attitude and head movement share the same budget.
export function cockpitBudgetPose(camera){
  const d=camera.directionWC,u=camera.upWC;
  return d&&u?[0,0,camera.frustum?.fov??0,d.x,d.y,d.z,u.x,u.y,u.z]:null;
}
export class CameraRenderBudget {
  constructor(){
    this.pose=new Float64Array(9);
    // What the cut has been shown to be worth from this many pixels: null before a trial, 'none', 'moving' (it
    // shortened the frames of a turning view) or 'still' (and those of one view at rest).
    this.worth=null;this.pixels=this.judged=undefined;this.fixed=false;this.pausedUntil=-Infinity;
    this.full=new SteadyFrames();this.cut=new SteadyFrames();this.still=new SteadyFrames();
    // Readings of the card's clock come frames late: those from before the lists were last emptied are not counted.
    // `cardMs` is what the card takes at the size in hand, `size` its readings at that size, `rested` those of one view
    // at rest, small and whole. `share`: how much of its time goes with the pixels, once a cut has shown it.
    this.epoch=0;this.timed=false;this.cardMs=this.share=undefined;
    this.size=new SteadyFrames();this.rested={small:new SteadyFrames(),whole:new SteadyFrames()};
    this.snap();
  }
  // A programmatic cut is not input motion. Forget the old camera, but
  // keep the display cap and minimum resolution the operator selected,
  // and what is known of the display.
  snap(){
    this.scale=1;this.initial=false;this.moving=false;this.drawn=0;
    this.counters=null;this.arriving=this.arrived=false;
    this.lastMove=this.lastGlide=this.lastChange=-Infinity;
    this.slowSince=this.heldSince=null;
    this.recentCpuMs=undefined;this.backAfter=BACK_MS;
    this.size.clear();this.dropTrial();
  }
  get helps(){return this.worth==='moving'||this.worth==='still';}
  dropTrial(){this.trial=this.check=this.doubt=null;this.full.clear();this.cut.clear();this.still.clear();this.epoch++;}
  // What the frame about to be drawn is, for the reading of it that comes a few frames later.
  get mark(){return {epoch:this.epoch,scale:this.scale,settled:this.drawn>=TRIAL_SETTLE,moving:this.moving,arrived:this.arrived};}
  read(graphics,now){
    const mark=graphics?.mark?.budget,rested=this.rested;
    if(!mark?.settled||mark.epoch!==this.epoch)return;
    const {ms}=graphics,whole=mark.scale===1;
    if(mark.scale===this.scale){this.cardMs=this.cardMs===undefined?ms:this.cardMs*.7+ms*.3;this.size.add(ms);}
    if(mark.moving)(whole?this.full:this.cut).add(ms);
    if(mark.moving||mark.arrived){rested.small.clear();rested.whole.clear();}
    else{
      if(!whole)rested.scale=mark.scale;
      (whole?rested.whole:rested.small).add(ms);
      if(rested.small.count>=TIMED_FRAMES&&rested.whole.count>=TIMED_FRAMES){
        const small=rested.small.middle(),all=rested.whole.middle();rested.small.clear();
        if(small<=all*TRIAL_GAIN){this.saved(all,small,rested.scale);this.judge('still');}
        else{this.worth=null;this.dropTrial();this.pausedUntil=now+TRIAL_PAUSE_MS;}
        return;
      }
    }
    if(this.doubt&&whole&&this.scale===1){
      const {before,cut,scale,after}=this.doubt;after.add(ms);
      if(after.count<AGAIN_FRAMES)return;
      this.doubt=null;
      const all=(before+after.middle())/2;
      if(cut<=all*TRIAL_GAIN){this.saved(all,cut,scale);this.judge('still');}
    }
  }
  saved(whole,small,scale){this.share=Math.min(1,(1-small/whole)/(1-scale**2));}
  // What the card would take for the whole picture, reckoned from the smaller one it draws.
  whole(share){return this.size.middle()/(1-share*(1-this.scale**2));}
  // The same for the display's judgement: undefined while the picture is whole, or nothing is known of the share.
  get wholeMs(){return this.scale<1&&this.share!==undefined&&this.size.count>=TIMED_FRAMES?this.whole(this.share):undefined;}
  // Where nothing is known, as if all of the time went with the pixels.
  fits(interval){return this.size.count>=TRIAL_FRAMES&&this.whole(this.share??1)<=interval*CARD_SHARE*BACK_SHARE;}
  judge(worth){this.worth=worth;this.judged=this.pixels;this.dropTrial();}
  resize(scale,now){this.scale=scale;this.lastChange=now;this.drawn=0;this.cardMs=undefined;this.size.clear();}
  // The pixels of the full buffer; none where it does not follow the motion (display_resolution.js motionPixels).
  // What was learnt holds where it must: a cut that brought nothing brings nothing from fewer pixels, and one that
  // helped helps from more. Any other new size is tried again.
  sized(pixels){
    this.fixed=pixels===0;
    if(!(pixels>0)||pixels===this.pixels)return;
    this.pixels=pixels;this.drawn=0;this.cardMs=undefined;this.size.clear();this.dropTrial();
    if(this.worth==='none'?pixels>this.judged*1.05:pixels<this.judged*.95)this.worth=null;
  }
  configure({minimumScale=.7,targetFps=60}={}) {
    this.minimumScale=Math.min(1,Math.max(.6,Number(minimumScale)||.7));
    this.slowFrameMs=Math.max(26,1000/(Number(targetFps)||60)*1.4);
    this.targetFrameMs=1000/(Number(targetFps)||60);
    this.scale=Math.max(this.minimumScale,this.scale);this.slowSince=null;
  }
  // The interval a frame is judged against: the display's refresh period, or
  // the operator's frame cap when that is the longer of the two. Null when the
  // caller did not say, and the fixed ladder below applies unchanged.
  // With the card's clock it is how far apart this display shows its frames (`paceMs`, frame_pace.js), and that need
  // not be known: right after a hidden tab it is not, and the ladder would take pixels from a card that is quick.
  pacedInterval(displayMs,paceMs){
    const target=this.targetFrameMs??1000/60;
    if(this.timed)return Math.max(target,paceMs>0?paceMs:0);
    return Number.isFinite(displayMs)&&displayMs>0?Math.max(displayMs,target):null;
  }
  update(camera,{now,frameMs,enabled=true,relative=false,approaching=false,gliding=false,viewPose=null,holdResolution=false,changingSeat=false,displayMs,cpuMs,lastMs=frameMs,arrivals=null,pixels,samples,graphics=null,timed=false,paceMs,spare=false}={}){
    // An anchored camera follows a moving vehicle even when nobody is orbiting.
    // Its local pose is what determines interaction load, not world translation.
    const p=relative?(camera.position??camera.positionWC):camera.positionWC;
    const d=relative?(camera.direction??camera.directionWC):camera.directionWC;
    const u=relative?(camera.up??camera.upWC):camera.upWC;
    if(!p||!d||!u)return this.scale;
    const values=viewPose??[p.x,p.y,p.z,d.x,d.y,d.z,u.x,u.y,u.z];
    // Lens zoom (cockpit) and orthographic zoom (map) need not translate the
    // camera at all. Track projection separately at angular precision.
    const f=camera.frustum??{},projection=[f.fov,f.width,f.left,f.right,f.top,f.bottom];
    const zoomed=this.projection&&projection.some((value,i)=>Number.isFinite(value)&&Number.isFinite(this.projection[i])&&Math.abs(value-this.projection[i])>1e-6);
    const moved=this.initial&&this.relative===relative&&(zoomed||values.some((value,i)=>Math.abs(value-this.pose[i])>(i<3?.05:1e-6)));
    this.projection=projection;
    this.relative=relative;
    this.pose.set(values);this.initial=true;
    const arriving=Boolean(this.counters&&arrivals?.some((count,i)=>count!==this.counters[i]));
    const arrived=this.arrived=arriving||this.arriving;this.arriving=arriving;this.counters=arrivals;
    this.drawn++;this.sized(pixels);
    // Fewer samples a pixel is another picture, and so is a measure of another kind another measure.
    if(timed!==this.timed||samples!==this.samples){
      if(timed!==this.timed)this.worth=null;
      this.timed=timed;this.samples=samples;this.cardMs=undefined;this.drawn=0;this.size.clear();this.dropTrial();
    }
    this.read(graphics,now);
    // Scripted entry/morph frames establish the pose but are not user motion.
    // Keeping their lastMove makes the first resting frames shrink the buffer
    // after the arrival, then enlarge it again 700 ms later.
    if(!enabled){this.lastMove=-Infinity;this.lastGlide=-Infinity;}
    else{
      if(moved||approaching)this.lastMove=now;
      if(gliding)this.lastGlide=now;
    }
    this.moving=enabled&&(gliding||now-this.lastMove<300);
    // The input target can be still while the displayed camera catches up.
    // Hold buffer recovery without extending the terrain's motion cooldown.
    const lastBufferMotion=Math.max(this.lastMove,this.lastGlide);
    // Display-relative thresholds when the period is known (PACED_SLOW above).
    const interval=this.pacedInterval(displayMs,paceMs);
    if(interval!==null&&Number.isFinite(cpuMs)&&cpuMs>=0&&cpuMs<1000)
      this.recentCpuMs=this.recentCpuMs===undefined?cpuMs:this.recentCpuMs*.75+cpuMs*.25;
    // A view that holds its resolution -- the cockpit -- still reports its
    // motion, for the streaming budgets that do help while the view changes,
    // but the buffer is never stepped. That display is main-thread bound
    // (measured 2026-09-19 on a 3080: nearly every frame a long task), so the
    // cut returned nothing, and every step of the ladder reallocated every
    // framebuffer: a hitch on the way down and six on the way back up, after
    // each turn. Keep the inherited buffer through the seat change: expanding
    // it on the first cabin frame rebuilds the transparency framebuffers.
    // A cut that has not shown its worth is not kept for frames that
    // cannot pay: they are not shorter for it.
    if(holdResolution){
      this.slowSince=null;if(this.heldSince==null)this.dropTrial();
      if(changingSeat||this.heldSince==null)this.heldSince=now;
      if(this.scale<1&&(this.timed?now-this.heldSince>=2000&&this.fits(interval):
        now-Math.max(this.heldSince,lastBufferMotion)>=2000&&(interval!==null&&!this.helps||
        Number.isFinite(frameMs)&&frameMs<=(interval!==null?interval*PACED_AFFORD:(this.slowFrameMs??26)))))this.resize(1,now);
      return this.scale;
    }
    if(this.heldSince!=null){this.heldSince=null;this.dropTrial();}
    // A scripted entry or morph owns the frame and is given the whole buffer at
    // once; nobody is interacting and the shot is short.
    if(!enabled||this.fixed){
      this.slowSince=null;this.dropTrial();
      if(this.scale!==1)this.resize(1,now);
      return this.scale;
    }
    if(interval!==null)return this.pacedUpdate(now,frameMs,interval,lastBufferMotion,lastMs,arrived,spare);
    if(now-lastBufferMotion>700){
      this.slowSince=null;
      // Climb back only while the frames can pay for it. A display that could
      // not hold the full buffer a moment ago cannot hold it because the camera
      // stopped, and giving it back anyway is what made the buffer oscillate.
      if(this.scale<1&&now-this.lastChange>=RESTORE_STEP_MS
        &&(!Number.isFinite(frameMs)||frameMs<=(this.slowFrameMs??26))){
        this.resize(Math.min(1,this.scale+RESTORE_STEP),now);
      }
      return this.scale;
    }
    if(arrived||this.worth==='none')return this.scale;
    // The upper bound is a scheduling gap, not a slow frame. It used to be
    // 200 ms, inside the range a struggling display delivers, so the very frames
    // that most needed the buffer cut were the ones excluded from cutting it.
    if(now-lastBufferMotion<250&&frameMs>(this.slowFrameMs??26)&&frameMs<1000){
      this.slowSince??=now;
      if(now-this.slowSince>=180&&now-this.lastChange>=650){
        this.resize(Math.max(this.minimumScale??.7,this.scale===1?.85:this.scale-.15),now);this.slowSince=now;
      }
    }else this.slowSince=null;
    return this.scale;
  }
  // The same budget with the display period known: one cut to the floor while
  // the camera moves and frames are slow for that display, one restore to full
  // after the view has rested. `lastMs` is the last frame alone, for the trial.
  pacedUpdate(now,frameMs,interval,lastBufferMotion,lastMs,arrived,spare){
    const steady=!arrived&&this.drawn>=TRIAL_SETTLE;
    if(now-lastBufferMotion>=PACED_REST_MS){
      this.slowSince=null;
      return this.rest(now,lastMs,steady,!Number.isFinite(frameMs)||frameMs<=interval*PACED_AFFORD);
    }
    this.check=null;this.still.clear();
    const moving=now-lastBufferMotion<250,floor=this.minimumScale??.7;
    if(moving&&steady&&!this.timed)(this.scale===1?this.full:this.cut).add(lastMs);
    if(this.trial&&this.scale<1&&(this.timed?this.cut.count>=TIMED_FRAMES&&now-this.trial.at>=TIMED_MS:
      this.cut.count>=TRIAL_FRAMES&&now-this.trial.at>=TRIAL_MS)){
      const newest=this.timed?TIMED_FRAMES:undefined,before=this.full.middle(newest),cut=this.cut.middle(newest),gained=cut<=before*TRIAL_GAIN;
      if(this.timed&&!gained){this.dropTrial();this.doubt={before,cut,scale:this.scale,after:new SteadyFrames()};this.pausedUntil=now+TRIAL_PAUSE_MS;}
      else{if(this.timed)this.saved(before,cut,this.scale);this.judge(gained?this.timed?'still':'moving':'none');}
      if(!this.helps)this.resize(1,now);
    }
    if(this.timed&&this.scale<1&&!this.trial&&now-this.lastChange>=this.backAfter&&this.fits(interval)){
      this.backAfter=Math.min(TRIAL_PAUSE_MS,this.backAfter*2);this.slowSince=null;this.resize(1,now);
      return 1;
    }
    // An arrival speaks neither for a cut nor against one, unless pixels are known to matter here.
    if(arrived&&!this.helps&&!this.timed)return this.scale;
    const cpuBound=Number.isFinite(this.recentCpuMs)&&(this.timed?this.recentCpuMs>this.cardMs:
      this.recentCpuMs>=PACED_CPU_SHARE*Math.max(Number.isFinite(frameMs)?frameMs:0,interval));
    if(moving&&frameMs>interval*(this.timed?TIMED_LATE:PACED_SLOW)&&frameMs<1000&&!cpuBound){
      this.slowSince??=now;
      const patience=this.timed&&spare&&this.cardMs<interval*CARD_SHARE*SPARE_LATE?SPARE_MS:180;
      if(now-this.slowSince>=patience&&now-this.lastChange>=650&&this.scale>floor&&this.mayCut(now,interval)){
        if(!this.worth){this.trial??={at:now,cuts:0};this.trial.cuts++;}
        const gentle=this.timed&&this.scale===1&&interval*CARD_SHARE/this.cardMs>GENTLE_SHARE;
        this.resize(gentle?Math.max(floor,GENTLE_CUT):floor,now);this.slowSince=now;
      }
    }else this.slowSince=null;
    return this.scale;
  }
  mayCut(now,interval){
    if(this.timed&&!(this.cardMs>interval*CARD_SHARE))return false;
    if(this.worth)return this.helps;
    // The gentle cut is weighed before another one follows it: every change of size costs a frame of its own.
    if(now<this.pausedUntil||this.timed&&this.trial&&this.scale<1)return false;
    return Boolean(this.trial)||(this.timed?this.full.count>=TIMED_FRAMES&&this.full.least(TIMED_FRAMES)>interval*CARD_SHARE:
      this.full.count>=TRIAL_FRAMES&&this.full.middle()>interval*PACED_SLOW);
  }
  // Without the card's clock, at rest the pixels come back at once where the cut has not shown its worth, and where it has, when the frames can
  // pay for them. A display that never can would stay soft on the word of a turning view, whose frames before and after
  // the cut showed different places. So its first view at rest is drawn both ways, the one comparison in which nothing
  // else changes, and only what that confirms is kept.
  rest(now,lastMs,steady,affordable){
    if(this.trial?.cuts>=TRIAL_CUTS){this.dropTrial();this.pausedUntil=now+TRIAL_PAUSE_MS;}
    if(this.timed){
      this.backAfter=BACK_MS;
      if(this.scale<1)this.resize(1,now);
      return 1;
    }
    if(this.scale===1){
      if(this.check===null)return 1;
      if(steady)this.still.add(lastMs);
      if(this.still.count>=TRIAL_FRAMES)this.judge(this.check<=this.still.middle()*TRIAL_GAIN?'still':'none');
      return 1;
    }
    if(affordable||!this.helps)this.resize(1,now);
    else if(this.worth==='moving'){
      if(steady)this.still.add(lastMs);
      if(this.still.count>=TRIAL_FRAMES){this.check=this.still.middle();this.still.clear();this.resize(1,now);}
    }
    return this.scale;
  }
}
