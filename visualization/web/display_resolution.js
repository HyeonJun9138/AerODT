import {SteadyFrames} from './frame_timing.js';
import {CARD_SHARE,hasGraphicsClock} from './graphics_time.js';
// Per-view presentation only. No shared settings, simulation clock or GPU identity.
// Cesium is kept in CSS-pixel mode; our scale includes DPR exactly once. This
// bounds allocation even while a window is moved to a higher-density display.
const PIXELS={balanced:4194304,fast:6291456,constrained:2073600,sharp:8294400};
// A phone can fit a full 2x buffer inside every desktop pixel budget.
// Limit density as well as total pixels. Sharp stays the user's override.
//
// 2026-12-17, the owner on an iPhone: "낮은 해상도 너무 심해 ... 어느정도 선명함 이상을 모든 상황에서 기본으로 ... 고화질
// 기준으로". The grades used to end at 1.125 buffer pixels to a CSS pixel and the floor below halved that: the
// phone's 807x617 map was drawn 453 pixels wide on a screen 2,600 wide. Its own reports say that bought nothing:
// 20 frames a second at 1614x1234 and 13 to 28 at 453x347 with the same draw commands, because its frame is spent
// on the main thread issuing those commands and not on pixels. So a touch display starts from the density of its
// sharpest setting (two to a CSS pixel inside two million pixels, never multisampled at that density), comes down
// to 1.2 million pixels only when its frames prove slow (a phone held upright still has its two to a pixel inside
// that), and is drawn under TOUCH_SHARP in no state at all: not by a grade, the floor, a moving view or a preview
// limit (`sharpnessFloor`).
const TOUCH={
  fast:{ratio:2,pixels:2073600,samples:1},
  balanced:{ratio:2,pixels:2073600,samples:1},
  constrained:{ratio:2,pixels:1228800,samples:1},
};
// Buffer pixels to a CSS pixel a touch display is never drawn under, while that fits in TOUCH_SHARP_PIXELS (a
// 13-inch tablet's 1.4 million CSS pixels are held at 1.3). A display of lower density draws all it has.
export const TOUCH_SHARP=1.5,TOUCH_SHARP_PIXELS=2400000;
// The least this display is drawn at, whatever the mode, the grade or the frames say: 0 where nothing is promised
// (a mouse display keeps its own budgets, a software renderer cannot pay for it).
export function sharpnessFloor({width=1920,height=1080,dpr=1,touch=false,software=false}={}) {
  if(!touch||software)return 0;
  return Math.min(positive(dpr,1),TOUCH_SHARP,Math.sqrt(TOUCH_SHARP_PIXELS/Math.max(1,width*height)));
}
const MODES=new Set(['auto','sharp','efficient']);
export const displayMode=value=>MODES.has(value)?value:'auto';
const positive=(value,fallback)=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):fallback;

export function displayProfile({width=1920,height=1080,dpr=1,touch=false,software=false}={}, {mode='auto',tier='balanced',maxDimension=8192}={}) {
  width=Math.max(1,Math.round(positive(width,1920)));height=Math.max(1,Math.round(positive(height,1080)));
  dpr=Math.min(4,Math.max(.5,positive(dpr,1)));mode=displayMode(mode);
  const policy=touch&&mode==='auto' ? TOUCH[tier]??TOUCH.balanced : null;
  // Routes, nameplates and aircraft share the same depth and drawing buffer.
  // Keep this buffer sharp in efficient mode. A phone can afford its fast
  // pixel budget without MSAA. Allow a tablet one CSS pixel up to 4 MP.
  const cpu=software&&mode!=='sharp';
  let budget=policy?.pixels??PIXELS[tier]??PIXELS.balanced;
  if(mode==='sharp')budget=PIXELS.sharp;
  else if(mode==='efficient'){
    budget=touch?Math.min(PIXELS.balanced,Math.max(TOUCH.fast.pixels,width*height)):PIXELS.sharp;
    if(cpu)budget=Math.min(budget,PIXELS.constrained);
  }else if(cpu)budget=409600;
  const limit=Math.min(8192,positive(maxDimension,8192));
  // What a touch display is owed comes before the budget of the grade in hand; only the device's own largest
  // buffer comes before that.
  const sharpness=Math.min(sharpnessFloor({width,height,dpr,touch,software:cpu}),limit/Math.max(width,height));
  const pixelRatio=Math.max(sharpness,Math.min(dpr,policy?.ratio??2,Math.sqrt(budget/(width*height)),limit/Math.max(width,height)));
  // 경량 had two on a small desktop, for thin wings and lines. The pictures carried on (steady_picture.js) hold those as
  // still with one, and an integrated card draws it in 36 ms where two took 43 to 49 (2026-12-31).
  let msaa=policy?.samples??MODE_MSAA[mode]??TIER_MSAA[tier]??TIER_MSAA.balanced;
  // A phone or tablet asked for its sharpest picture draws two buffer pixels to each CSS pixel already: four
  // samples on top of that are 7 million a frame on an iPhone in landscape, for edges nobody can see at that
  // density. Its reports at this setting were 11 to 15 frames a second with as few as 250 draw commands
  // (2026-12-17). The density stays; the multisampling goes.
  if(touch&&mode==='sharp')msaa=1;
  if(cpu)msaa=1;
  // CSS viewport, not device pixels: do not double-enlarge text already made
  // larger by Windows scaling / browser zoom, or infer physical monitor inches.
  const textScale=width>=2400&&height>=1100?1.2:width>=1800&&height>=900?1.1:1;
  return {mode,tier,width,height,dpr,touch,msaa,pixelRatio,budget,sharpness,
    renderWidth:Math.max(1,Math.floor(width*pixelRatio)),renderHeight:Math.max(1,Math.floor(height*pixelRatio)),
    textScale,labelPercent:Math.round(textScale*100)};
}

export function drawingBufferLimit(canvas) {
  try {
    // Reuse Cesium's context; never create a second canvas or query GPU names.
    const gl=canvas.getContext?.('webgl2')||canvas.getContext?.('webgl');
    if(gl)return Math.min(8192,positive(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),8192),
      positive(gl.getParameter(gl.MAX_TEXTURE_SIZE),8192));
  } catch {} // Context loss is reported by the viewer, not an optional profile.
  return 8192;
}

// The floor (2026-12-17, the owner: "느릿느릿, 버벅이지 않게, 적어도 20fps 이상"). The grades stop at one buffer pixel
// to a CSS pixel and no mode but auto was ever lowered, so a phone asked for its sharpest picture drew 2 million
// pixels at 11 frames a second with 170 draw commands, and an office PC's built-in graphics held 7 at the lowest
// grade. Whatever the mode, a view that stays under twenty frames a second gives up pixels, a fifth of its width at
// a time down to half, until it holds them. Each step is a trial: fewer pixels do nothing for a frame held by the
// main thread, and its timings cannot tell the two apart (a graphics card that is behind stalls the calls that
// feed it), so a step that did not shorten the frame is taken back and no more are tried in that view. It comes
// back with a new view size, a change of mode, or 다시 맞추기; never by itself, which would oscillate.
// A touch display is taken only down to what it is owed (`sharpnessFloor` above): its frames are found elsewhere.
//
// One smoothed reading before a step and one after it are no trial: a view at rest cost 50 ms a frame and, eight
// seconds later at the same size, 33 (measured 2026-12-28 on built-in graphics), and a step kept on such a
// difference is a softer picture for the rest of the session. So where the caller gives every frame (`lastMs`), a
// step is weighed by the middle of the view's own frames at rest, FLOOR_FRAMES of them that only drew. And the first
// step that seems to help at a view size is taken back once and the same view measured again: what stays shorter then
// is the pixels' doing, and the steps after it are believed. A step the view moved away from is judged that way too,
// for it has no frames of its own to be compared with.
export const FLOOR_SLOW_MS=45,FLOOR_AFTER_MS=2500,FLOOR_STEP=.8,FLOOR_MIN=.5,FLOOR_GAIN=.92,FLOOR_TRIES=2;
const FLOOR_FRAMES=20,FLOOR_TRIAL_MS=1000,FLOOR_FRAME_GAIN=.97,SETTLE_FRAMES=4;
// Where the graphics card tells its own time (graphics_time.js) both the grade and the floor go by it. A card that
// needs longer for the picture than a frame has (CARD_PACE_MS, of a thirtieth of a second) cannot hold the pace in any
// view of this kind, and it is known within CARD_AFTER_MS instead of the six to fourteen seconds that intervals take to
// tell. It gives up one thing at a time, for the next reading may already fit, and first what the eye misses least:
// the second sample of a pixel (`oneSample`; FXAA smooths the edges all the same), then the grade, with which the
// layers draw less, and pixels last, by the floor. Built-in graphics at 1118x716, measured 2026-12-29: 36.8 ms with
// two samples and 28.4 with one, so over Jamsil an office laptop holds the pace with every pixel and every layer it had. And a view
// that is slow while its card is done in time is not slow for its pixels: no step of the floor is tried on it.
//
// A moving view that had to give up pixels is a card behind as well: render_budget.js says what the whole picture would
// take (`wholeMs`). So a turn, a chase or a hand that nudges the map every few seconds ends with every pixel and one
// sample, and not the other way round. What was read before a flight of the camera, a recording or a hidden tab says
// nothing of the view after it (STALE_MS). A frame a refresh late now and then is late (LATE_FOR_MS): 33 and 50 ms by
// turns are a card that needs 35.
//
// Frames that come late although the card is done in time wait for the main thread. The layers draw less for it then
// (`busy`) and the picture stays as it is; if that was not enough the display gives up one thing after another, unless
// its card is done in four fifths of its time (`quick`) and nothing would be gained by fewer pixels. And a card that has drawn the whole
// picture in a third of its time (`swift`) and is late now has probably been given something else to do, a film or
// another window. It is waited for as long as the intervals are, so three or five such seconds cost a good PC nothing.
//
// A touch display is left to the rules above. Its pixels are promised, and the clock of a tiled graphics chip does not
// count what it puts off to the end of the frame.
const PACE_MS=1000/30,CARD_AFTER_MS=2000,CARD_FRAMES=10,LATE_SHARE=1.05,LATE_FOR_MS=500,STALE_MS=1000;
const QUICK_SHARE=.8,SWIFT_SHARE=1/3;
// Which grades are cheaper than which, and how long live frames have to
// disagree with the grade in hand before it is lowered.
const TIER_RANK={constrained:0,balanced:1,fast:2};
const REGRADE_AFTER_MS=6000;
// A grade that comes down changes the size of the buffer, its samples, what the layers draw (`lean`) and the look of
// the sky and the water. In one frame that was 75 ms on a PC that draws the view in 33 (measured 2026-12-28), and the
// display it happens to is a slower one. So it waits until the view is at rest, GRADE_PATIENCE_MS at most (one that
// follows an aircraft may never be, and a cockpit is not waited for at all: globe.js frame), and comes in parts: the
// size, its samples with the frame that first has it (one rebuilding of the framebuffers, not two), and then the layers
// and the look, each PART_GAP_MS after the one before. What a person changes themselves comes at once.
//
// Only the layers drawing less for a late main thread (`busy`) is not put off where a moving view is under the floor of
// twenty a second (UNDER_FLOOR_MS): it rebuilds nothing, what goes is small and far, and the stutter is what a person
// sees. An office laptop that follows an aircraft while its view is turned had 16 frames a second for those eight
// seconds and 21 after them (measured 2026-12-29).
const GRADE_PATIENCE_MS=8000,PART_GAP_MS=250,UNDER_FLOOR_MS=50;
// What was given up comes back, and a display with room to spare is drawn as finely as it can show.
//
// A journey to another part of the city brings some hundred tiles, and for a quarter of a minute the main thread is late
// with every frame. On 2026-12-31 that cost a PC its second sample and then half of its pixels, and it drew the rest of the
// evening at thirty pictures a second with two pixels in three of each side: whatever trembled in a moving view was half as
// large again. So frames that come while the city is arriving (LOADING_TILES) are waited out for LOADING_MS before they say
// anything, and a card that would take the whole picture in RISE_SHARE of its time, on frames that keep the pace, gives it
// back after RISE_AFTER_MS (a moment without room takes twice its length off again). What it would take is reckoned from
// what it takes now, by the pixels and by RISE_COST for the samples and the layers that come with them; the layers need
// time of the main thread as well (LAYERS_SHARE). From the middle grade the same clock leads on to the finest: a starting
// sample cannot see it on a display that shows thirty pictures a second. A grade that falls again within RISE_HELD_MS has
// used up one of RISES, so a display whose main thread is the slow part does not swing. One without a clock stays where its
// frames put it.
//
// It comes back one thing after another, the way it went: the steps of the floor, the pixels, the second sample, the layers.
// The first three are the card's alone, whatever the main thread is busy with; the layers and the finest grade are asked of
// the frames as well. Before, all of it had to come at once, on frames that kept the pace, by a card that would have taken
// three and a half times as long: a PC that drew every pixel of 고화질 at thirty pictures a second was left in 자동 with two
// pixels in three of each side and one sample, and everything trembled there (2026-12-31, "버티포트 위 모델부터 주변 다").
// About PIXEL_PART of a map's time on the card goes with its pixels (render_budget.js).
export const LOADING_TILES=24,LOADING_MS=20000,RISE_SHARE=.7,RISE_AFTER_MS=6000,RISE_HELD_MS=60000,RISES=3;
const PIXEL_PART=.6,CARD_RISE_SHARE=.85,RISE_COST={pixels:1.15,sample:1.35,layers:1.25,fast:1.35},LAYERS_SHARE=.75;
// A frame gap past this is a tab that stopped being drawn, not a slow one.
const GAP_CEILING_MS=400;
// How many samples each of those pixels costs. Cesium 1.143 defaults to four,
// so a balanced budget of 4.19 million pixels was being drawn as 16.8 million
// samples in the opaque pass - on displays that were already missing their
// frame target. The airframe camera set this to 1 for its own 576x288 widget
// (airframe_camera.js) and the map, with twenty-five times the pixels, went on
// paying four. FXAA still smooths edges for every tier at a fraction of that,
// so what a slower grade gives up is sub-pixel geometry coverage, not aliased
// edges. A display graded fast keeps all four: it can afford them.
// 고화질 is held to thirty pictures a second as every other choice is (2026-12-30). A view in it that has fallen short for
// EASE_AFTER_MS keeps its pixels, samples, sky and shadows and is `eased` by a step: the ground, the far houses, the trees
// and the far aircraft are drawn as finely as in 자동, and after another EASE_AFTER_MS that still falls short what is far
// off as on a slow display (detail_grades.js EASED). The mean is asked and not the middle, for on a display of 60 Hz a view
// with one picture in four late has the same middle as one with none. A computer that was only busy loading gets a step
// back when its pictures take half the time there is, as often as there are steps and no more, so it never swings.
export const EASE_SHARE=1.07,EASE_AFTER_MS=8000,EASE_BACK_SHARE=.55,EASE_BACK_AFTER_MS=15000,EASE_STEPS=2;
export const TIER_MSAA={constrained:1,balanced:2,fast:4};
export const MODE_MSAA={sharp:4,efficient:1};

// How few frames still settle it. A slow display needs far less evidence than
// a fast one: four frames that each took 80 ms already prove the budget is too
// high, while calling a display fast on four frames would raise its cost on a
// guess. Asking both verdicts for twenty was measured handing the MIDDLE budget
// to the machines least able to pay it - 14 fps was graded cheap, 12 fps was
// graded balanced and drew twice the pixels, and below 8 fps every frame was
// discarded as noise and nothing was graded at all. Too few frames in the
// window is itself the slow signal, not a reason to ignore the window.
export const SLOW_SAMPLES=4,FAST_SAMPLES=20;
export function cadenceTier({status,samples,p50Ms,p75Ms}={}) {
  if(status!=='measured'||!Number.isFinite(p50Ms)||!Number.isFinite(p75Ms))return 'balanced';
  if(samples>=SLOW_SAMPLES&&p50Ms>=38&&p75Ms>=42)return 'constrained';
  if(samples<FAST_SAMPLES)return 'balanced';
  return p50Ms<=22&&p75Ms<=28?'fast':'balanced';
}

// A bounded initial-view cadence check, NOT a GPU benchmark / future FPS promise.
// Ignore warmup frames and background-sized gaps. A throttled tab must not be
// mistaken for a weak GPU, and cannot hold the loading screen indefinitely.
export function sampleRenderCadence(scene,{signal,document=globalThis.document,now=()=>performance.now(),
  setTimer=setTimeout,clearTimer=clearTimeout,timeoutMs=1800}={}) {
  return new Promise(resolve=>{
    const values=[];let previous=null,warmup=6,elapsed=0,done=false,remove,timer;
    const finish=status=>{
      if(done)return;done=true;remove?.();clearTimer(timer);
      signal?.removeEventListener('abort',abort);document?.removeEventListener('visibilitychange',visibility);
      values.sort((a,b)=>a-b);
      resolve({status,samples:values.length,p50Ms:values.length?values[Math.floor((values.length-1)*.5)]:null,
        p75Ms:values.length?values[Math.floor((values.length-1)*.75)]:null});
    };
    const abort=()=>finish('cancelled'),visibility=()=>{if(document?.hidden)finish('hidden');};
    if(signal?.aborted){abort();return;}
    if(document?.hidden){finish('hidden');return;}
    signal?.addEventListener('abort',abort,{once:true});document?.addEventListener('visibilitychange',visibility);
    remove=scene.postRender.addEventListener(()=>{
      if(done)return;
      if(document?.hidden){finish('hidden');return;}
      const time=now(),dt=previous===null?0:time-previous;previous=time;
      // The ceiling separates a slow display from a throttled tab, and it used
      // to be 120 ms - inside the range a struggling display actually delivers,
      // so an 8 fps machine had every one of its frames thrown away and was
      // then graded on nothing. A backgrounded tab is caught by `document.hidden`
      // above and by gaps far longer than this.
      if(warmup-->0||dt<4||dt>GAP_CEILING_MS)return;
      values.push(dt);elapsed+=dt;
      if(values.length>=FAST_SAMPLES&&elapsed>=700)finish('measured');
    });
    // Out of time. What was collected is the answer - a window that produced
    // only a handful of frames is describing a display, not failing to measure
    // one. Below SLOW_SAMPLES there is genuinely nothing to read.
    timer=setTimer(()=>finish(values.length>=SLOW_SAMPLES?'measured':'unavailable'),timeoutMs);
    scene.requestRender();
  });
}

// What a view of this page has found its display to keep up with. The next one starts with that instead of measuring anew:
// the first frames of a flight say less than those of the flight before it, and a grade given up over a city is not
// handed out again to be lost once more. 다시 맞추기 measures, and what it finds is kept in its place.
let found=null;
export class DisplayResolution {
  constructor(viewer,{environment=globalThis,mode='auto',onChange=()=>{},sample=sampleRenderCadence}={}) {
    this.viewer=viewer;this.environment=environment;this.mode=displayMode(mode);this.tier='balanced';
    this.maxDimension=drawingBufferLimit(viewer.canvas);
    // Cesium's pixelated upscaler makes fractional browser zoom and temporary
    // motion resolution look blocky. Let the compositor interpolate instead.
    if(viewer.canvas.style)viewer.canvas.style.imageRendering='auto';
    this.onChange=onChange;this.sample=sample;this.motionScale=1;this.revision=0;this.slowSince=null;
    // The frames of the view at rest at the size in hand, and how many were drawn since that size was set.
    this.still=new SteadyFrames();this.drawn=0;
    // The same two by the card's clock: of the whole picture in any view, and of the view at rest. A reading belongs
    // to the size it was drawn at (`epoch`), for it comes frames later.
    this.card=new SteadyFrames();this.cardStill=new SteadyFrames();this.epoch=0;this.behindSince=null;
    this.lateAt=this.readAt=this.wholeAt=-Infinity;this.paceMs=PACE_MS;this.swift=false;
    this.moving=this.arrived=this.scripted=false;
    this.oneSample=this.busy=false;
    // The grade the layers follow, and what is left of a change that comes in parts.
    this.layersTier=this.tier;this.change=null;this.samplesDue=false;
    this.liftFloor();this.startWhole();
    // How long there has been room for more, how often it may still be taken back, and when it last was.
    this.roomMs=0;this.roomAt=null;this.rises=RISES;this.risenAt=null;this.loadingSince=null;
    this.result={status:'pending',samples:0};
    this.resize=()=>{
      if(this.disposed)return;
      // Re-budget before the next resize can multiply the old ratio by a new
      // 4K viewport. Only the readout / label layout is debounced, not the cap.
      this.refresh({notify:false});
      environment.clearTimeout(this.resizeTimer);
      this.resizeTimer=environment.setTimeout(()=>{if(!this.disposed)this.refresh();},200);
    };
    this.visibility=()=>{this.slowSince=null;if(!environment.document?.hidden)this.resize();};
    this.pointer=environment.matchMedia?.('(pointer: coarse)');
    this.pointer?.addEventListener?.('change',this.resize);
    environment.addEventListener?.('resize',this.resize);
    environment.document?.addEventListener('visibilitychange',this.visibility);
    if(environment.ResizeObserver){this.observer=new environment.ResizeObserver(this.resize);this.observer.observe(viewer.container??viewer.canvas);}
    this.watchDensity();this.refresh();
  }
  watchDensity() {
    this.densityQuery?.removeEventListener?.('change',this.densityChanged);
    this.densityChanged=()=>{this.watchDensity();this.resize();};
    this.densityQuery=this.environment.matchMedia?.(`(resolution: ${this.environment.devicePixelRatio||1}dppx)`);
    this.densityQuery?.addEventListener?.('change',this.densityChanged);
  }
  refresh({notify=true,parts=false}={}) {
    if(this.disposed)return;
    const e=this.environment,c=this.viewer.container??this.viewer.canvas;
    const profile=displayProfile({width:c.clientWidth||e.innerWidth,height:c.clientHeight||e.innerHeight,dpr:e.devicePixelRatio,
      touch:Boolean(this.pointer?.matches),software:e.aerodtSoftware===true},
      {mode:this.mode,tier:this.tier,maxDimension:this.maxDimension});
    // A live preview can have a smaller budget than a photo or recording
    // from the same viewer. Reapply it on every DPR and orientation change.
    this.captureRatio=profile.pixelRatio;
    if(this.previewLimit){
      profile.budget=Math.min(profile.budget,positive(this.previewLimit.pixels,profile.budget));
      profile.pixelRatio=Math.max(profile.sharpness,Math.min(profile.pixelRatio,positive(this.previewLimit.pixelRatio,profile.pixelRatio),
        Math.sqrt(profile.budget/(profile.width*profile.height))));
      profile.renderWidth=Math.max(1,Math.floor(profile.width*profile.pixelRatio));
      profile.renderHeight=Math.max(1,Math.floor(profile.height*profile.pixelRatio));
    }
    // A resize during the brief sample changes the workload. Do not grade the
    // new display with frames collected at the old dimensions.
    if(this.profile&&['width','height','dpr','touch'].some(key=>this.profile[key]!==profile[key])){
      this.slowSince=null;this.liftFloor();
      if(this.calibration){this.revision++;this.calibration.abort();this.result={status:'unavailable',samples:0};}
    }
    // The floor takes pixels from whatever the mode and the grade allowed, and the extra samples with them, down to
    // what the display is owed (`sharpness`) and no further.
    this.baseRatio=profile.pixelRatio;
    if(this.oneSample&&this.mode==='auto')profile.msaa=1;
    if(this.floor.scale<1){
      profile.pixelRatio=Math.max(Math.min(profile.sharpness,profile.pixelRatio),profile.pixelRatio*this.floor.scale);
      profile.msaa=1;profile.floor=this.floor.scale;
      profile.renderWidth=Math.max(1,Math.floor(profile.width*profile.pixelRatio));
      profile.renderHeight=Math.max(1,Math.floor(profile.height*profile.pixelRatio));
    }
    this.profile=profile;
    if(parts)this.samplesDue=true;
    else{this.change=null;this.samplesDue=false;this.layersTier=this.tier;this.applySamples();}
    this.applyMotion(this.motionScale);if(notify&&!parts)this.onChange(this.profile,this.result);
  }
  // A change the frames asked for: the size now, the rest in its turn.
  inParts(now) {this.change={since:now,at:now};this.refresh({parts:true});}
  takePart(now,moving) {
    if(this.samplesDue){this.samplesDue=false;this.applySamples();}
    const change=this.change;
    if(!change||now-change.at<PART_GAP_MS||moving&&now-change.since<GRADE_PATIENCE_MS)return;
    change.at=now;
    const lean=this.lean;this.layersTier=this.tier;
    if(this.lean!==lean)return;
    this.change=null;this.onChange(this.profile,this.result);
  }
  // Samples per pixel for the grade in hand. Assigning this rebuilds the
  // scene's framebuffers, so it is written only when it actually changes.
  applySamples() {
    const scene=this.viewer?.scene;if(!scene||!('msaaSamples' in scene))return;
    const wanted=this.profile.msaa;
    if(scene.msaaSamples!==wanted){scene.msaaSamples=wanted;this.sizeChanged();scene.requestRender?.();}
  }
  // `motion`: only the moving view's budget took pixels or gave them back, and the whole picture is what it was.
  sizeChanged(motion=false) {
    this.drawn=0;this.still.clear();this.cardStill.clear();this.epoch++;
    if(motion)this.floorMoved();else this.forgetCard();
  }
  forgetCard() {this.card.clear();this.behindSince=null;}
  // What the frame about to be drawn is, for the reading of it that comes a few frames later.
  get mark() {return {epoch:this.epoch,whole:this.motionScale===1,still:!this.moving,settled:this.drawn>=SETTLE_FRAMES&&!this.arrived&&!this.scripted};}
  // What the card may take of a frame at the pace this display is on.
  get cardLimit() {return this.paceMs*CARD_SHARE;}
  readCard(graphics,now) {
    if(this.scripted||now-this.readAt>STALE_MS)this.forgetCard();
    if(!graphics)return;
    this.readAt=now;this.recentCard=this.recentCard===undefined?graphics.ms:this.recentCard*.9+graphics.ms*.1;
    const mark=graphics.mark?.display;
    if(!mark||mark.epoch!==this.epoch||!mark.settled)return;
    if(mark.whole){if(now-this.wholeAt>STALE_MS)this.card.clear();this.card.add(graphics.ms);this.wholeAt=now;}
    if(mark.still)this.cardStill.add(graphics.ms);
  }
  // Whether the card has been behind the pace for long enough: the whole picture, and frames that are late with it, or
  // a moving view's smaller one that would be late if it were whole. While neither is known the time runs on.
  cardBehind(now,recentMs,wholeMs) {
    const limit=this.cardLimit,smaller=this.motionScale<1;
    const ms=smaller?wholeMs:this.card.count>=CARD_FRAMES&&now-this.wholeAt<=STALE_MS?this.card.middle():undefined;
    if(smaller?ms>limit:recentMs>this.paceMs*LATE_SHARE)this.lateAt=now;
    if(ms===undefined)return false;
    if(ms<limit*SWIFT_SHARE)this.swift=true;
    if(!(ms>limit&&now-this.lateAt<LATE_FOR_MS)){this.behindSince=null;return false;}
    this.behindSince??=now;
    return now-this.behindSince>=(this.swift?REGRADE_AFTER_MS:CARD_AFTER_MS);
  }
  // Whether the display can still give up what the eye misses less than pixels: the second sample, the decoration.
  get spare() {return this.mode==='auto'&&!this.profile?.touch&&(this.tier!=='constrained'||this.change!==null);}
  liftFloor() {this.floor={scale:1,since:null,trial:null,stuck:false,proven:false};}
  // The pixels of the view at rest, for the budget of a moving one (render_budget.js): 0 where a moving view keeps
  // them (`applyMotion`: the mode or a recording holds the buffer) or has next to none to give (`sharpness`). The
  // floor's steps are left out: what the budget has learnt of this window holds through them.
  get motionPixels() {
    const p=this.profile;
    if(this.mode!=='auto'||this.captureWidth||!p||p.sharpness>p.pixelRatio*.9)return 0;
    return p.width*p.height*this.baseRatio**2;
  }
  // Whether another step of the floor would still take pixels: a touch display already at what it is owed has none
  // to give, and stepping anyway would only rebuild its framebuffers at the same size.
  floorRoom() {
    const p=this.profile;if(!p||!(p.sharpness>0))return true;
    return (this.baseRatio??p.pixelRatio)*this.floor.scale>p.sharpness*1.001;
  }
  // A display that is drawing less than the picture asks for: the operator's own 성능 우선, or one the frames graded
  // down in 자동. Pixels alone did not bring such a display back (2026-12-17: an office PC's graphics following an
  // aircraft, 11 frames a second at two thirds of its pixels with a sun shadow pass and the finest buildings still
  // drawn), so what the scene draws for decoration follows the same word: no sun shadow pass, coarser far ground and
  // buildings, a shorter photo circle. It comes back only with room to spare, and RISES keeps that from flickering.
  get lean() {return this.mode==='efficient'||(this.mode==='auto'&&(this.busy||this.layersTier==='constrained'));}
  // The middle of the view's own frames at rest, NaN until there are enough. A view that moves is another view when it
  // rests again; a step it leaves behind is judged there from both sides, and one being taken back is simply back.
  restingMs(lastMs,moving,arrived) {
    const {still}=this;this.drawn++;
    if(moving){still.clear();this.cardStill.clear();this.floorMoved();}
    else if(!arrived&&this.drawn>=SETTLE_FRAMES)still.add(lastMs);
    return still.count>=FLOOR_FRAMES?still.middle():NaN;
  }
  floorMoved() {
    const {floor}=this;
    if(floor.trial?.small!==undefined)floor.trial=null;
    else if(floor.trial)floor.trial.moved=true;
  }
  // `ms`: a recent frame interval of this view while it is being drawn continuously. `own`: it is restingMs above.
  // `card`: what its graphics took by the card's clock, NaN until there are readings enough, undefined without one.
  // Sizes are weighed by that where it is there, and by the intervals where it is not. Where the main thread (`cpuMs`)
  // takes longer than the card did, the frames have to be shorter as well, or the pixels went for nothing.
  holdFloor(ms,now,own=false,card,cpuMs) {
    const floor=this.floor,trial=floor.trial,weight=card??ms;
    if(trial){
      // Judged once frames at the new size have replaced the old ones in the measure.
      if(own?!Number.isFinite(weight)||!Number.isFinite(ms)||now-trial.at<FLOOR_TRIAL_MS:now-trial.at<Math.min(5000,Math.max(1200,14*trial.ms)))return;
      floor.trial=null;
      if(trial.small!==undefined){
        // The same view at both sizes, one after the other.
        if(trial.small<=weight*FLOOR_GAIN){floor.proven=true;floor.scale=trial.scale;this.inParts(now);}
        else floor.stuck=true;
        return;
      }
      const {from,tries,ms:before,frame}=trial;
      const gained=Number.isFinite(weight)&&weight<=before*FLOOR_GAIN&&!(card!==undefined&&cpuMs>before&&ms>frame*FLOOR_FRAME_GAIN);
      if(own&&(trial.moved||gained&&!floor.proven)){
        floor.trial={at:now,small:weight,scale:floor.scale};
        floor.scale=from;this.inParts(now);return;
      }
      if(!gained){
        // Frames come in whole refreshes of the display: one step can be too small to reach the next shorter
        // frame (three refreshes to two at 60 Hz) where two are enough, so a second is tried before giving up.
        if(tries<FLOOR_TRIES&&floor.scale>FLOOR_MIN&&this.floorRoom()){
          floor.trial={at:now,ms:before,frame,from,tries:tries+1};
          floor.scale=Math.max(FLOOR_MIN,floor.scale*FLOOR_STEP);this.inParts(now);return;
        }
        floor.scale=from;floor.stuck=true;floor.since=null;this.inParts(now);return;
      }
    }
    const slow=Number.isFinite(ms)&&ms>=FLOOR_SLOW_MS&&ms<GAP_CEILING_MS&&(card===undefined||card>this.cardLimit);
    // In auto the grade comes down first (observe); the floor starts where the grades end.
    if(!slow||floor.stuck||floor.scale<=FLOOR_MIN||!this.floorRoom()||(this.mode==='auto'&&this.tier!=='constrained')){floor.since=null;return;}
    floor.since??=now;
    if(now-floor.since<FLOOR_AFTER_MS)return;
    floor.since=null;floor.trial={at:now,ms:weight,frame:ms,from:floor.scale,tries:1};
    floor.scale=Math.max(FLOOR_MIN,floor.scale*FLOOR_STEP);
    this.fallen(now);this.inParts(now);
  }
  startWhole() {this.eased=0;this.easeTurn=0;this.easeSince=null;this.easeBacks=EASE_STEPS;}
  ease({frameMs,p95Ms,samples=0,cpuMs,scripted=false,now}) {
    const pace=this.paceMs,known=samples>=20&&frameMs>0&&!scripted;
    const less=this.eased<EASE_STEPS&&known&&frameMs>pace*EASE_SHARE&&p95Ms>pace*1.2;
    const more=this.eased>0&&this.easeBacks>0&&known&&frameMs<pace*1.03&&cpuMs<pace*EASE_BACK_SHARE;
    const turn=less?1:more?-1:0;
    if(turn!==this.easeTurn){this.easeTurn=turn;this.easeSince=now;}
    if(!turn||now-this.easeSince<(turn>0?EASE_AFTER_MS:EASE_BACK_AFTER_MS))return;
    this.easeTurn=0;this.eased+=turn;if(turn<0)this.easeBacks--;
    this.onChange(this.profile,this.result);
  }
  setMode(value,previewLimit) {
    this.previewLimit=previewLimit;this.liftFloor();this.startWhole();this.oneSample=this.busy=false;
    this.revision++;this.calibration?.abort();this.slowSince=null;this.mode=displayMode(value);
    if(this.result.status==='sampling')this.result={status:'unavailable',samples:0};
    this.refresh();
  }
  // Opening the camera panel triggers immediate and delayed resizes. Keep
  // recording on its own budget through both, then return to the live preview.
  setCapture(minWidth=0,maxScale=4) {
    this.captureWidth=minWidth;
    this.captureMaxScale=maxScale;
    this.applyMotion(this.motionScale);
  }
  applyMotion(value=1) {
    if(this.disposed)return;
    const last=this.motionScale;this.motionScale=Number.isFinite(value)?Math.min(1,Math.max(.5,value)):1;
    // Only auto trades screen pixels for navigation speed. In efficient
    // mode motion still relaxes terrain detail without resizing the canvas.
    const v=this.viewer;
    let scale=(this.profile?.pixelRatio??1)*(this.mode==='auto'?this.motionScale:1);
    // A moving view gives up pixels only down to what the display is owed.
    scale=Math.max(scale,Math.min(this.profile?.sharpness??0,this.profile?.pixelRatio??1));
    if(this.captureWidth){
      const w=v.canvas.clientWidth||this.profile.width,h=v.canvas.clientHeight||this.profile.height;
      scale=Math.min(this.captureMaxScale,this.maxDimension/Math.max(w,h),Math.max(this.captureRatio,this.captureWidth/w));
    }
    // Keep CSS controls / font sizes untouched. Only the WebGL drawing buffer
    // is cheaper during navigation, then returns to this client's sharp base.
    if(v.useBrowserRecommendedResolution!==true)v.useBrowserRecommendedResolution=true;
    if(Math.abs(v.resolutionScale-scale)>1e-6){v.resolutionScale=scale;this.sizeChanged(last!==this.motionScale);v.scene.requestRender();}
  }
  // What the live frames say about the grade the startup sample handed out.
  //
  // That sample runs on the first view: an almost empty globe, before the city,
  // the fleet or a deck exists. A display that looked quick there keeps its
  // budget for the whole session however heavy the scene becomes, which is how
  // an ultrawide ends up drawing every one of its 4.95 million pixels at ten
  // frames a second -- the grade is measured once and the work grows after it.
  //
  // The intervals of live frames only lower the grade. Raising it from a quiet
  // moment would put the cost straight back and oscillate: only the card's own
  // clock can tell that there is room (`rise`). `mode` other than auto is the
  // operator's own choice of budget and is not second-guessed here.
  //
  // A map that is asked on every frame gives the last one alone (`lastMs`), whether the view is `moving` and whether
  // something had `arrived` in it (render_budget.js). `timed`: its card tells its own time, and `graphics` is the newest
  // reading of that, if one came since the last frame. `scripted`: the camera is on a flight of its own over ground that
  // is still arriving, or a recording has the picture: moving, and no picture to be graded by. `cpuMs`: what the main
  // thread takes for a frame, `paceMs`: how far apart this display shows them, `wholeMs`: see cardBehind. `loading`: how
  // many tiles of the ground and the city are on their way.
  observe({p50Ms, p75Ms, p95Ms, frameMs, samples = 0, now = 0, recentMs, lastMs, moving = false, arrived = false, scripted = false, graphics = null, timed = false,
    cpuMs, paceMs, wholeMs, loading = 0} = {}) {
    if(this.disposed||this.result.status==='sampling')return this.tier;
    moving||=scripted;this.paceMs=Math.max(PACE_MS,paceMs>0?paceMs:0);
    this.moving=moving;this.arrived=arrived;this.scripted=scripted;
    const clocked=timed&&!this.profile.touch;
    if(samples>0)this.takePart(now,moving);
    this.readCard(graphics,now);
    if(lastMs===undefined)this.holdFloor(samples>=6?recentMs??p50Ms:NaN,now);
    else{
      const resting=this.restingMs(lastMs,moving,arrived);
      this.holdFloor(resting,now,true,clocked?this.cardStill.count>=CARD_FRAMES?this.cardStill.middle():NaN:undefined,cpuMs);
    }
    if(this.mode==='sharp')this.ease({frameMs,p95Ms,samples,cpuMs,scripted,now});
    if(this.mode!=='auto')return this.tier;
    if(clocked&&this.tier!=='constrained'&&this.cardBehind(now,recentMs,wholeMs))return this.stepDown(now);
    if(clocked&&this.rise({now,samples,p50Ms,p75Ms,cpuMs}))return this.tier;
    if(!(loading>=LOADING_TILES))this.loadingSince=null;
    else if(now-(this.loadingSince??=now)<LOADING_MS&&!this.profile.touch){this.slowSince=null;return this.tier;}
    // A phone can maintain a 30 Hz median while regularly missing a frame
    // during steering. Require the same sustained evidence as a slow median.
    const uneven=this.profile.touch && p50Ms>=28 && p75Ms>=48 && p75Ms<GAP_CEILING_MS;
    // Every scene is paced at about thirty a second (frame_pace.js), so a frame every 33 ms is a display keeping its
    // pace, not a slower grade. A display that misses the pace at its median is constrained, as it always was. One
    // graded fast that keeps the median but is a refresh late a quarter of the time (33 and 50 ms by turns at
    // 60 Hz) gives back its larger buffer and four samples a pixel first.
    const slow=uneven||cadenceTier({status:'measured',samples,p50Ms,p75Ms})==='constrained';
    const uneasy=this.tier==='fast'&&p75Ms>=45&&p75Ms<GAP_CEILING_MS,quick=clocked&&this.recentCard<this.cardLimit*QUICK_SHARE;
    const graded=slow?'constrained':uneasy&&!quick?'balanced':this.tier;
    if(!(samples>=20&&TIER_RANK[graded]<TIER_RANK[this.tier])||quick&&this.busy){this.slowSince=null;return this.tier;}
    // Long enough that a building batch or a shader link cannot re-grade a
    // display; short enough that nobody sits through a minute of it.
    this.slowSince??=now;
    const patient=moving&&(scripted||!clocked||this.busy||!(p50Ms>=UNDER_FLOOR_MS));
    if(now-this.slowSince<REGRADE_AFTER_MS+(patient?GRADE_PATIENCE_MS:0))return this.tier;
    if(!clocked||!slow)return this.lowerTo(graded,now);
    this.slowSince=null;
    if(this.busy)return this.stepDown(now);
    this.fallen(now);
    this.busy=true;this.change={since:now,at:now};
    return this.tier;
  }
  // In 자동 only: false if no view has found anything yet.
  recall() {
    if(this.disposed||this.mode!=='auto'||!found)return false;
    if(this.tier===found.tier&&this.oneSample===found.oneSample)return true;
    this.slowSince=null;Object.assign(this,found);this.result={...found.result};this.refresh();
    return true;
  }
  remember() {found={tier:this.tier,oneSample:this.oneSample,result:this.result};}
  // Whether the display was given more just now: the next of what it had lost, or the finest grade.
  rise({now,samples,p50Ms,p75Ms,cpuMs}) {
    const p=this.profile,passed=Math.min(100,now-(this.roomAt??now)),low=this.tier==='constrained';
    const next=this.floor.scale<1?'floor':low?'pixels':this.oneSample?'sample':this.busy?'layers':this.tier==='fast'||p.msaa>=TIER_MSAA.fast?null:'fast';
    this.roomAt=now;
    if(next!==this.nextRise){this.nextRise=next;this.roomMs=0;}
    if(this.rises<=0||this.change||this.scripted||this.floor.trial||!next){this.roomMs=0;return false;}
    const tier=next==='fast'?'fast':low&&next==='floor'?this.tier:'balanced',late=this.paceMs*1.12;
    const then=next==='floor'?this.baseRatio:displayProfile(p,{mode:'auto',tier,maxDimension:this.maxDimension}).pixelRatio,more=(then/p.pixelRatio)**2;
    const card=this.motionScale===1&&this.card.count>=CARD_FRAMES&&now-this.wholeAt<=STALE_MS?this.card.middle():NaN;
    const paced=p50Ms<=late&&p75Ms<=late*1.1,spare=paced&&cpuMs<=this.paceMs*LAYERS_SHARE,own=next==='layers'||next==='fast';
    const wanted=card*(own?more:1+PIXEL_PART*(more-1))*(RISE_COST[next]??1);
    const room=samples>=20&&(next==='layers'?spare:next==='fast'?paced:true)&&wanted<=this.cardLimit*(own?RISE_SHARE:CARD_RISE_SHARE);
    this.roomMs=Math.max(0,this.roomMs+(room?passed:-2*passed));
    if(this.roomMs<RISE_AFTER_MS)return false;
    this.roomMs=0;this.risenAt=now;this.slowSince=this.behindSince=null;
    if(next==='floor')this.liftFloor();
    else if(next==='pixels'){this.tier=tier;this.oneSample=true;this.busy=!spare;}
    else if(next==='sample')this.oneSample=false;
    else if(next==='layers')this.busy=false;
    else this.tier=tier;
    this.result={...this.result,tier:this.tier,raised:true};this.remember();this.inParts(now);
    return true;
  }
  // Given up again soon after it came back: that was no room. What goes with it a moment later is the same fall.
  fallen(now) {
    if(this.risenAt!==null)this.rises=now-this.risenAt<RISE_HELD_MS?this.rises-1:RISES;
    this.risenAt=null;this.roomMs=0;
  }
  stepDown(now) {
    this.swift=false;
    if(this.tier==='fast')return this.lowerTo('balanced',now);
    if(this.profile.msaa<=1)return this.lowerTo('constrained',now);
    this.fallen(now);
    this.oneSample=true;this.behindSince=null;this.remember();this.inParts(now);
    return this.tier;
  }
  lowerTo(tier,now) {
    this.fallen(now);
    this.slowSince=this.behindSince=null;this.tier=tier;
    this.result={...this.result,tier,regraded:true};this.remember();
    this.inParts(now);
    return tier;
  }
  async calibrate({signal}={}) {
    if(this.disposed||signal?.aborted)return this.profile;
    this.calibration?.abort();const controller=new AbortController();this.calibration=controller;
    const revision=++this.revision,abort=()=>controller.abort();
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    // Sample the same bounded baseline every time, not the previous reduced
    // result (which would oscillate between sharp and efficient on each retry).
    this.slowSince=null;this.liftFloor();this.oneSample=this.busy=false;this.tier='balanced';this.result={status:'sampling',samples:0};this.refresh();
    // The sample reads what the display can do, so the pace (frame_pace.js) is let go while it runs: paced frames
    // would all read a thirtieth of a second and no display could be graded fast.
    // `this.pace` is given by a page that paces its own loop (the drone flight room); a map's widget carries its own.
    const paced=this.pace??(this.viewer.cesiumWidget??this.viewer).aerodtPace?.pace;
    if(paced)paced.free=true;
    try {
      const result=await this.sample(this.viewer.scene,{signal:controller.signal,document:this.environment.document});
      if(this.disposed||revision!==this.revision||controller.signal.aborted)return this.profile;
      // The first second of a map is spent on bringing it in, and frames that are late with that say nothing of the card.
      // One that tells its own time shows within two seconds whether it is behind (cardBehind), with the city there.
      const found=cadenceTier(result),told=found==='constrained'&&!this.profile.touch&&this.environment.aerodtSoftware!==true&&hasGraphicsClock(this.viewer.scene);
      this.result=result;this.tier=told?'balanced':found;this.remember();this.refresh();return this.profile;
    } catch {
      // Optional calibration must not turn a working map into a failed boot.
      if(!this.disposed&&revision===this.revision){
        this.result={status:'unavailable',samples:0};this.tier='balanced';this.refresh();
      }
      return this.profile;
    } finally {
      if(paced&&this.calibration===controller)paced.free=false;
      signal?.removeEventListener('abort',abort);
      if(this.calibration===controller)this.calibration=null;
    }
  }
  destroy() {
    this.disposed=true;this.revision++;this.calibration?.abort();this.observer?.disconnect();
    this.environment.clearTimeout(this.resizeTimer);this.environment.removeEventListener?.('resize',this.resize);
    this.environment.document?.removeEventListener('visibilitychange',this.visibility);
    this.pointer?.removeEventListener?.('change',this.resize);
    this.densityQuery?.removeEventListener?.('change',this.densityChanged);
  }
}
