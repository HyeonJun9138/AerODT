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
  // On standard-density desktops cover thin wings and route lines at
  // subpixel positions. Dense buffers already have this spatial detail.
  let msaa=policy?.samples??MODE_MSAA[mode]??TIER_MSAA[tier]??TIER_MSAA.balanced;
  // A phone or tablet asked for its sharpest picture draws two buffer pixels to each CSS pixel already: four
  // samples on top of that are 7 million a frame on an iPhone in landscape, for edges nobody can see at that
  // density. Its reports at this setting were 11 to 15 frames a second with as few as 250 draw commands
  // (2026-12-17). The density stays; the multisampling goes.
  if(touch&&mode==='sharp')msaa=1;
  if(cpu)msaa=1;
  else if(mode==='efficient'&&!touch&&pixelRatio<1.5&&width*height*pixelRatio**2<=PIXELS.constrained)
    msaa=TIER_MSAA.balanced;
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
export const FLOOR_SLOW_MS=45,FLOOR_AFTER_MS=2500,FLOOR_STEP=.8,FLOOR_MIN=.5,FLOOR_GAIN=.92,FLOOR_TRIES=2;
// Which grades are cheaper than which, and how long live frames have to
// disagree with the grade in hand before it is lowered.
const TIER_RANK={constrained:0,balanced:1,fast:2};
const REGRADE_AFTER_MS=6000;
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

export class DisplayResolution {
  constructor(viewer,{environment=globalThis,mode='auto',onChange=()=>{},sample=sampleRenderCadence}={}) {
    this.viewer=viewer;this.environment=environment;this.mode=displayMode(mode);this.tier='balanced';
    this.maxDimension=drawingBufferLimit(viewer.canvas);
    // Cesium's pixelated upscaler makes fractional browser zoom and temporary
    // motion resolution look blocky. Let the compositor interpolate instead.
    if(viewer.canvas.style)viewer.canvas.style.imageRendering='auto';
    this.onChange=onChange;this.sample=sample;this.motionScale=1;this.revision=0;this.slowSince=null;
    this.floor={scale:1,since:null,trial:null,stuck:false};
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
  refresh({notify=true}={}) {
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
    if(this.floor.scale<1){
      profile.pixelRatio=Math.max(Math.min(profile.sharpness,profile.pixelRatio),profile.pixelRatio*this.floor.scale);
      profile.msaa=1;profile.floor=this.floor.scale;
      profile.renderWidth=Math.max(1,Math.floor(profile.width*profile.pixelRatio));
      profile.renderHeight=Math.max(1,Math.floor(profile.height*profile.pixelRatio));
    }
    this.profile=profile;
    this.applySamples();
    this.applyMotion(this.motionScale);if(notify)this.onChange(this.profile,this.result);
  }
  // Samples per pixel for the grade in hand. Assigning this rebuilds the
  // scene's framebuffers, so it is written only when it actually changes.
  applySamples() {
    const scene=this.viewer?.scene;if(!scene||!('msaaSamples' in scene))return;
    const wanted=this.profile.msaa;
    if(scene.msaaSamples!==wanted){scene.msaaSamples=wanted;scene.requestRender?.();}
  }
  liftFloor() {this.floor={scale:1,since:null,trial:null,stuck:false};}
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
  // buildings, a shorter photo circle. A grade only comes down within a session, so this does not flicker.
  get lean() {return this.mode==='efficient'||(this.mode==='auto'&&this.tier==='constrained');}
  // `ms`: a recent frame interval of this view while it is being drawn continuously.
  holdFloor(ms,now) {
    const floor=this.floor;
    if(floor.trial){
      // Judged once frames at the new size have replaced the old ones in the measure.
      if(now-floor.trial.at<Math.min(5000,Math.max(1200,14*floor.trial.ms)))return;
      const gained=Number.isFinite(ms)&&ms<=floor.trial.ms*FLOOR_GAIN;
      const {from,tries,ms:before}=floor.trial;floor.trial=null;
      if(!gained){
        // Frames come in whole refreshes of the display: one step can be too small to reach the next shorter
        // frame (three refreshes to two at 60 Hz) where two are enough, so a second is tried before giving up.
        if(tries<FLOOR_TRIES&&floor.scale>FLOOR_MIN&&this.floorRoom()){
          floor.trial={at:now,ms:before,from,tries:tries+1};
          floor.scale=Math.max(FLOOR_MIN,floor.scale*FLOOR_STEP);this.refresh();return;
        }
        floor.scale=from;floor.stuck=true;floor.since=null;this.refresh();return;
      }
    }
    const slow=Number.isFinite(ms)&&ms>=FLOOR_SLOW_MS&&ms<GAP_CEILING_MS;
    // In auto the grade comes down first (observe); the floor starts where the grades end.
    if(!slow||floor.stuck||floor.scale<=FLOOR_MIN||!this.floorRoom()||(this.mode==='auto'&&this.tier!=='constrained')){floor.since=null;return;}
    floor.since??=now;
    if(now-floor.since<FLOOR_AFTER_MS)return;
    floor.since=null;floor.trial={at:now,ms,from:floor.scale,tries:1};
    floor.scale=Math.max(FLOOR_MIN,floor.scale*FLOOR_STEP);
    this.refresh();
  }
  setMode(value,previewLimit) {
    this.previewLimit=previewLimit;this.liftFloor();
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
    this.motionScale=Number.isFinite(value)?Math.min(1,Math.max(.5,value)):1;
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
    if(Math.abs(v.resolutionScale-scale)>1e-6){v.resolutionScale=scale;v.scene.requestRender();}
  }
  // What the live frames say about the grade the startup sample handed out.
  //
  // That sample runs on the first view: an almost empty globe, before the city,
  // the fleet or a deck exists. A display that looked quick there keeps its
  // budget for the whole session however heavy the scene becomes, which is how
  // an ultrawide ends up drawing every one of its 4.95 million pixels at ten
  // frames a second -- the grade is measured once and the work grows after it.
  //
  // Live frames may only lower the grade, never raise it. Raising it from a
  // quiet moment would put the cost straight back and oscillate; 다시 맞추기 is
  // how a display asks to be graded again. `mode` other than auto is the
  // operator's own choice of budget and is not second-guessed here.
  observe({p50Ms, p75Ms, samples = 0, now = 0, recentMs} = {}) {
    if(this.disposed||this.result.status==='sampling')return this.tier;
    this.holdFloor(samples>=6?recentMs??p50Ms:NaN,now);
    if(this.mode!=='auto')return this.tier;
    // A phone can maintain a 30 Hz median while regularly missing a frame
    // during steering. Require the same sustained evidence as a slow median.
    const uneven=this.profile.touch && p50Ms>=28 && p75Ms>=48 && p75Ms<GAP_CEILING_MS;
    // Every scene is paced at about thirty a second (frame_pace.js), so a frame every 33 ms is a display keeping its
    // pace, not a slower grade. A display that misses the pace at its median is constrained, as it always was. One
    // graded fast that keeps the median but is a refresh late a quarter of the time (33 and 50 ms by turns at
    // 60 Hz) gives back its larger buffer and four samples a pixel first.
    const slow=uneven||cadenceTier({status:'measured',samples,p50Ms,p75Ms})==='constrained';
    const uneasy=this.tier==='fast'&&p75Ms>=45&&p75Ms<GAP_CEILING_MS;
    const graded=slow?'constrained':uneasy?'balanced':this.tier;
    if(!(samples>=20&&TIER_RANK[graded]<TIER_RANK[this.tier])){this.slowSince=null;return this.tier;}
    // Long enough that a building batch or a shader link cannot re-grade a
    // display; short enough that nobody sits through a minute of it.
    this.slowSince??=now;
    if(now-this.slowSince<REGRADE_AFTER_MS)return this.tier;
    this.slowSince=null;this.tier=graded;
    this.result={...this.result,tier:graded,regraded:true};
    this.refresh();
    return this.tier;
  }
  async calibrate({signal}={}) {
    if(this.disposed||signal?.aborted)return this.profile;
    this.calibration?.abort();const controller=new AbortController();this.calibration=controller;
    const revision=++this.revision,abort=()=>controller.abort();
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    // Sample the same bounded baseline every time, not the previous reduced
    // result (which would oscillate between sharp and efficient on each retry).
    this.slowSince=null;this.liftFloor();this.tier='balanced';this.result={status:'sampling',samples:0};this.refresh();
    // The sample reads what the display can do, so the pace (frame_pace.js) is let go while it runs: paced frames
    // would all read a thirtieth of a second and no display could be graded fast.
    // `this.pace` is given by a page that paces its own loop (the drone flight room); a map's widget carries its own.
    const paced=this.pace??(this.viewer.cesiumWidget??this.viewer).aerodtPace?.pace;
    if(paced)paced.free=true;
    try {
      const result=await this.sample(this.viewer.scene,{signal:controller.signal,document:this.environment.document});
      if(this.disposed||revision!==this.revision||controller.signal.aborted)return this.profile;
      this.result=result;this.tier=cadenceTier(result);this.refresh();return this.profile;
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
