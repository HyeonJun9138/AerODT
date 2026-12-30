import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {displayProfile,cadenceTier,sampleRenderCadence,DisplayResolution,drawingBufferLimit,TIER_MSAA,MODE_MSAA,
  sharpnessFloor,TOUCH_SHARP,TOUCH_SHARP_PIXELS} from '../../../visualization/web/display_resolution.js';
import {displayQualitySetting} from '../../../platform/web/display_settings.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

test('only a CPU-hosted map starts on a low pixel budget, with sharp still an explicit choice',()=>{
  const desktop={width:1920,height:1080,dpr:1};
  const normal=displayProfile(desktop);
  const cpu=displayProfile({...desktop,software:true});
  assert.equal(normal.renderWidth,1920);
  assert.equal(cpu.msaa,1);
  assert.ok(cpu.renderWidth*cpu.renderHeight<=409600);
  assert.equal(cpu.textScale,normal.textScale);
  assert.deepEqual(displayProfile({...desktop,software:true},{mode:'sharp'}),displayProfile(desktop,{mode:'sharp'}));
});
import {LiveGlobe} from '../../../visualization/web/globe.js';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
test('HD, HiDPI, 4K and ultrawide displays include density once and obey the pixel budget',()=>{
  for(const mode of ['auto','sharp','efficient'])for(const tier of ['balanced','fast','constrained'])
    for(const [width,height,dpr] of [[1366,768,1],[1920,1080,1],[1536,864,1.25],[1920,1080,2],
      [2560,1440,1.5],[3840,2160,1],[3840,2160,2],[7680,2160,2],[15360,8640,4]]){
      const p=displayProfile({width,height,dpr},{mode,tier});
      assert.ok(p.renderWidth*p.renderHeight<=p.budget+1);
      assert.ok(p.pixelRatio<=Math.min(dpr,2));assert.ok(Math.max(p.renderWidth,p.renderHeight)<=8192);
      assert.ok(p.renderWidth>0&&p.renderHeight>0);
    }
  near(displayProfile({width:1536,height:864,dpr:1.25}).pixelRatio,1.25);
  near(displayProfile({width:2560,height:1440,dpr:1.5},{mode:'sharp'}).pixelRatio,1.5);
  assert.ok(displayProfile({width:1920,height:1080,dpr:2}).pixelRatio>1.4,'denser than the old CSS-only drawing');
});
test('browser zoom / OS scaling is not applied twice to the UI and map name sizes never auto-shrink',()=>{
  assert.equal(displayProfile({width:3840,height:2160,dpr:1}).labelPercent,120);
  assert.equal(displayProfile({width:1920,height:1080,dpr:2}).labelPercent,110);
  assert.equal(displayProfile({width:960,height:540,dpr:4}).labelPercent,100);
  assert.equal(displayProfile({width:800,height:600,dpr:.8}).textScale,1);
});
test('invalid metrics and old preference values are safe and do not become zero-sized buffers',()=>{
  for(const input of [{},{width:0,height:NaN,dpr:-1},{width:Infinity,height:-1,dpr:'no'}]){
    const p=displayProfile(input,{mode:'obsolete',tier:'unknown'});
    assert.equal(p.mode,'auto');assert.ok(Number.isFinite(p.pixelRatio));assert.ok(p.renderWidth>0);
  }
});
test('old GPU allocation limits also bound a wide sharp-mode drawing buffer without reading GPU identity',()=>{
  const gl={MAX_RENDERBUFFER_SIZE:1,MAX_TEXTURE_SIZE:2,getParameter:key=>key===1?4096:8192};
  const maxDimension=drawingBufferLimit({getContext:()=>gl});assert.equal(maxDimension,4096);
  const p=displayProfile({width:7680,height:2160,dpr:2},{mode:'sharp',maxDimension});
  assert.equal(p.renderWidth,4096);assert.ok(p.renderHeight<=4096);
  assert.equal(drawingBufferLimit({getContext(){throw Error('lost');}}),8192);
  assert.equal(drawingBufferLimit({}),8192);
});
test('cadence choices use enough visible frames, not a lone hitch or missing measurement',()=>{
  assert.equal(cadenceTier({status:'measured',samples:30,p50Ms:16,p75Ms:18}),'fast');
  assert.equal(cadenceTier({status:'measured',samples:30,p50Ms:33,p75Ms:34}),'balanced');
  assert.equal(cadenceTier({status:'measured',samples:30,p50Ms:45,p75Ms:60}),'constrained');
  assert.equal(cadenceTier({status:'measured',samples:3,p50Ms:60,p75Ms:60}),'balanced');
  assert.equal(cadenceTier({status:'unavailable',samples:30,p50Ms:60,p75Ms:60}),'balanced');
});

function cadenceHarness({hidden=false,signal}={}) {
  const listeners=new Set(),timers=new Map(),document=new EventTarget();document.hidden=hidden;
  let time=0,id=0;
  const scene={postRender:{addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);}},requestRender(){}};
  const pending=sampleRenderCadence(scene,{signal,document,now:()=>time,
    setTimer(fn){timers.set(++id,fn);return id;},clearTimer(id){timers.delete(id);}});
  return {pending,listeners,timers,document,frame(dt=16.67){time+=dt;for(const fn of [...listeners])fn();},
    expire(){for(const fn of [...timers.values()])fn();}};
}
test('short post-render warmup measures cadence and releases every subscription/timer',async()=>{
  const h=cadenceHarness();for(let i=0;i<6;i++)h.frame(80);
  for(let i=0;i<50;i++)h.frame(16.67);
  const result=await h.pending;assert.equal(result.status,'measured');near(result.p50Ms,16.67);
  assert.equal(cadenceTier(result),'fast');assert.equal(h.listeners.size,0);assert.equal(h.timers.size,0);
});
test('a slower display is never handed a bigger budget than a faster one',async()=>{
  // Measured before this was fixed: 14 fps was graded cheap, 12 fps was graded
  // balanced and told to draw twice the pixels, and at 8 fps every frame was
  // discarded as noise so nothing was graded at all. The grade has to fall as
  // the display slows, or the machines least able to pay get the larger bill.
  // 1800 ms is the sampler's own window, so how many frames fit in it is part
  // of what is being tested here.
  const graded=[];
  for(const fps of [60,40,30,20,16,14,12,10,8,6]){
    const gap=1000/fps,h=cadenceHarness();
    for(let i=0;i*gap<1800;i++)h.frame(gap);
    h.expire();
    const tier=cadenceTier(await h.pending);
    graded.push({fps,tier,pixels:(p=>p.renderWidth*p.renderHeight)(displayProfile(
      {width:3440,height:1384,dpr:1},{mode:'auto',tier}))});
  }
  for(const [faster,slower] of graded.slice(0,-1).map((x,i)=>[x,graded[i+1]]))
    assert.ok(slower.pixels<=faster.pixels,
      `${slower.fps} fps was given ${slower.pixels} pixels while ${faster.fps} fps was given ${faster.pixels}`);
  for(const row of graded)
    if(row.fps<=20)assert.equal(row.tier,'constrained',`${row.fps} fps must get the cheap budget`);
  assert.equal(graded[0].tier,'fast','a display that is genuinely quick still earns the large budget');
});

test('throttled / empty / hidden tabs fall back without being classified as a weak GPU',async()=>{
  for(const gap of [1000,0]){
    const h=cadenceHarness();for(let i=0;i<10;i++)h.frame(gap);h.expire();
    const r=await h.pending;assert.equal(r.status,'unavailable');assert.equal(cadenceTier(r),'balanced');
  }
  const hidden=cadenceHarness({hidden:true});assert.equal((await hidden.pending).status,'hidden');
  assert.equal(hidden.listeners.size,0);assert.equal(hidden.timers.size,0);
  const h=cadenceHarness();h.frame();h.document.hidden=true;h.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal((await h.pending).status,'hidden');assert.equal(h.timers.size,0);
});
test('isolated shader stalls do not bias the median, and cancellation cleans up even before sampling',async()=>{
  const h=cadenceHarness();for(let i=0;i<6;i++)h.frame();h.frame(110);h.frame(1500);
  for(let i=0;i<45;i++)h.frame();assert.equal(cadenceTier(await h.pending),'fast');
  for(const initially of [false,true]){
    const controller=new AbortController();if(initially)controller.abort();
    const h=cadenceHarness({signal:controller.signal});controller.abort();
    assert.equal((await h.pending).status,'cancelled');assert.equal(h.listeners.size,0);assert.equal(h.timers.size,0);
  }
});

// 2026-12-17, the owner on an iPhone ("낮은 해상도 너무 심해 ... 어느정도 선명함 이상을 모든 상황에서 기본으로 ... 고화질 기준으로"):
// the grades ended at 1.125 buffer pixels to a CSS pixel and the floor halved that. A touch display now starts from
// its sharpest density and no grade takes it under what it is owed.
test('touch auto budgets start from the sharpest density and never go under what a touch display is owed',()=>{
  for(const [width,height] of [[844,338],[390,759],[1024,768],[1536,2048]]){
    const panel={width,height,dpr:3,touch:true};
    const normal=displayProfile(panel);
    const slow=displayProfile(panel,{tier:'constrained'});
    const fast=displayProfile(panel,{tier:'fast'});
    const owed=sharpnessFloor(panel);
    assert.equal(normal.pixelRatio,fast.pixelRatio,'the grade in hand before any frame is measured is already the sharpest');
    assert.ok(slow.pixelRatio<=normal.pixelRatio && slow.pixelRatio>=owed-1e-9,'a slow display gives up pixels only down to what it is owed');
    assert.ok(normal.pixelRatio>=owed-1e-9);assert.equal(normal.sharpness,owed);
    assert.deepEqual([fast.msaa,normal.msaa,slow.msaa],[1,1,1],'a dense touch buffer is never multisampled');
    assert.equal(normal.textScale,displayProfile({...panel,touch:false}).textScale);
    assert.ok(normal.renderWidth*normal.renderHeight<=Math.max(2073600,TOUCH_SHARP_PIXELS));
    const efficient=displayProfile(panel,{mode:'efficient'});
    assert.ok(efficient.pixelRatio>=Math.min(1,panel.dpr));
    assert.ok(efficient.renderWidth*efficient.renderHeight<=Math.max(2073600,width*height));
    near(displayProfile(panel,{mode:'sharp'}).pixelRatio,displayProfile({...panel,touch:false},{mode:'sharp'}).pixelRatio);
  }
  // The owner's phone unfolded (an 807x617 map at 3x): two buffer pixels to a CSS pixel, 1.57 once its frames are slow
  // (it was 1.5, 1.125 and then 0.56). A phone held upright keeps two even then: that is under 1.2 million pixels.
  const unfolded={width:807,height:617,dpr:3,touch:true};
  near(displayProfile(unfolded).pixelRatio,2);
  const graded=displayProfile(unfolded,{tier:'constrained'});
  assert.ok(graded.pixelRatio>=TOUCH_SHARP && graded.pixelRatio<2 && graded.renderWidth>=1210);
  near(displayProfile({width:390,height:759,dpr:3,touch:true},{tier:'constrained'}).pixelRatio,2);
  // What is owed: 1.5 to a CSS pixel, all a display of lower density has, less on a tablet too large for it at
  // 2.4 million pixels; nothing is promised to a mouse display or to a software renderer.
  assert.equal(sharpnessFloor(unfolded),TOUCH_SHARP);
  assert.equal(sharpnessFloor({...unfolded,dpr:1.25}),1.25);
  near(sharpnessFloor({width:1366,height:1024,dpr:2,touch:true}),Math.sqrt(TOUCH_SHARP_PIXELS/(1366*1024)));
  assert.equal(sharpnessFloor({...unfolded,touch:false}),0);
  assert.equal(sharpnessFloor({...unfolded,software:true}),0);
  assert.equal(displayProfile({width:1920,height:1080,dpr:1}).sharpness,0);
});

function resolutionHarness(options={}) {
  const environment=new EventTarget(),document=new EventTarget(),timers=new Map(),queries=[];let id=0,observer;
  Object.assign(environment,{document,innerWidth:1920,innerHeight:1080,devicePixelRatio:2,
    setTimeout(fn){timers.set(++id,fn);return id;},clearTimeout(id){timers.delete(id);},
    matchMedia(media){const query=new EventTarget();query.media=media;queries.push(query);return query;},
    ResizeObserver:class {constructor(fn){observer=this;this.fn=fn;}observe(){}disconnect(){this.disconnected=true;}}});
  let writes=0,scale=1;
  let samples=0;
  const viewer={canvas:{clientWidth:1920,clientHeight:1080,style:{}},
    scene:{requestRender(){},get msaaSamples(){return this._m??4;},set msaaSamples(v){this._m=v;samples++;}},
    get resolutionScale(){return scale;},set resolutionScale(v){scale=v;writes++;}};
  const r=new DisplayResolution(viewer,{environment,...options});
  return {r,viewer,environment,timers,queries,get observer(){return observer;},get writes(){return writes;},
    get samples(){return samples;},
    flush(){for(const [id,fn] of [...timers]){timers.delete(id);fn();}}};
}
test('a view can cap its preview across resizes and still recover the full capture ratio',()=>{
  const h=resolutionHarness(),{r,viewer,environment}=h;
  environment.devicePixelRatio=3;
  r.pointer.matches=true;
  Object.assign(viewer.canvas,{clientWidth:853,clientHeight:607});
  r.setMode('efficient',{pixelRatio:1,pixels:921600});
  assert.equal(r.captureRatio,2);
  // A preview's cap does not take a touch display under what it is owed either.
  assert.equal(viewer.resolutionScale,TOUCH_SHARP);
  assert.deepEqual([r.profile.renderWidth,r.profile.renderHeight],[Math.floor(853*TOUCH_SHARP),Math.floor(607*TOUCH_SHARP)]);
  assert.equal(r.profile.msaa,1);
  assert.equal(r.profile.textScale,1);
  const writes=h.writes;
  r.applyMotion(.5); r.refresh();
  assert.equal(h.writes,writes);
  Object.assign(viewer.canvas,{clientWidth:820,clientHeight:1180});
  h.observer.fn();h.flush();
  near(r.profile.pixelRatio,r.profile.sharpness);
  assert.ok(r.profile.renderWidth*r.profile.renderHeight<=TOUCH_SHARP_PIXELS);
  r.setMode('sharp');
  assert.equal(viewer.resolutionScale,2);
  r.setMode('efficient');
  assert.ok(viewer.resolutionScale>1,'the main map still gets its normal budget');
  r.destroy();
});

test('opening a camera panel and the delayed resize keep the recording budget until stop',()=>{
  const h=resolutionHarness(),{r,viewer,environment}=h;
  environment.devicePixelRatio=3;
  r.pointer.matches=true;
  Object.assign(viewer.canvas,{clientWidth:250,clientHeight:141});
  r.setMode('efficient',{pixelRatio:1,pixels:921600});
  r.setCapture(960,4);
  near(viewer.resolutionScale,960/250);
  h.observer.fn(); h.flush();
  near(viewer.resolutionScale,960/250);
  Object.assign(viewer.canvas,{clientWidth:807,clientHeight:617});
  h.observer.fn(); h.flush();
  assert.equal(viewer.resolutionScale,2);
  r.setCapture();
  assert.equal(viewer.resolutionScale,TOUCH_SHARP);
  r.setCapture(1280,5);
  assert.equal(viewer.resolutionScale,2);
  r.setCapture();
  assert.equal(viewer.resolutionScale,TOUCH_SHARP);
  r.destroy();
});

test('a coarse primary pointer adapts only the 3D buffer, including orientation, slow frames and a return to mouse',()=>{
  const h=resolutionHarness(),{r,viewer,environment}=h;
  Object.assign(viewer.canvas,{clientWidth:844,clientHeight:338});
  environment.devicePixelRatio=3;
  const pointer=h.queries.find(q=>q.media==='(pointer: coarse)');
  r.refresh();near(viewer.resolutionScale,2);
  pointer.matches=true;pointer.dispatchEvent(new Event('change'));h.flush();
  near(viewer.resolutionScale,2);
  assert.equal(viewer.scene.msaaSamples,1);
  Object.assign(viewer.canvas,{clientWidth:390,clientHeight:759});
  h.observer.fn();h.flush();near(viewer.resolutionScale,2);
  // Unfolded: a view large enough that the slow grade has pixels to give.
  Object.assign(viewer.canvas,{clientWidth:807,clientHeight:617});
  h.observer.fn();h.flush();near(viewer.resolutionScale,2);
  const slow={samples:31,p50Ms:33,p75Ms:52};
  const writes=h.writes;
  r.observe({...slow,now:0});r.observe({...slow,now:1200});
  assert.equal(h.writes,writes,'short bursts leave the buffer intact');
  environment.document.hidden=true;environment.document.dispatchEvent(new Event('visibilitychange'));
  environment.document.hidden=false;environment.document.dispatchEvent(new Event('visibilitychange'));h.flush();
  r.observe({...slow,now:8000});assert.equal(h.writes,writes,'hidden time cannot count as slow frames');
  r.observe({...slow,now:15000});assert.equal(r.tier,'constrained');
  assert.equal(h.writes,writes+1);
  assert.ok(viewer.resolutionScale<2 && viewer.resolutionScale>=TOUCH_SHARP,`slower, never under what is owed: ${viewer.resolutionScale}`);
  // A moving view gives up pixels in auto, and only down to the same.
  r.applyMotion(.5);near(viewer.resolutionScale,TOUCH_SHARP);r.applyMotion(1);
  r.setMode('sharp');r.applyMotion(.7);near(viewer.resolutionScale,2);
  // The sharpest setting on a touch screen keeps its two buffer pixels to a CSS pixel and does not multisample them.
  assert.equal(viewer.scene.msaaSamples,1);
  r.applyMotion(1);r.setMode('auto');
  pointer.matches=false;pointer.dispatchEvent(new Event('change'));h.flush();
  near(viewer.resolutionScale,2);
  r.destroy();pointer.matches=true;pointer.dispatchEvent(new Event('change'));assert.equal(h.timers.size,0);
});

test('the grade sets how many samples each pixel costs, not just how many pixels',()=>{
  // Cesium defaults to four samples per pixel. A balanced budget of 4.19
  // million pixels is then 16.8 million samples in the opaque pass, paid by
  // displays already missing their frame target - while the airframe camera
  // had set its own widget to 1 all along. FXAA still runs for every grade, so
  // what a slower grade gives up is sub-pixel coverage, not aliased edges.
  const h=resolutionHarness();
  assert.equal(h.viewer.scene.msaaSamples,TIER_MSAA.balanced,'the starting grade sets it at once');
  for(const tier of ['constrained','fast','balanced']){
    h.r.tier=tier;h.r.refresh();
    assert.equal(h.viewer.scene.msaaSamples,TIER_MSAA[tier],`${tier} keeps its own sample count`);
  }
  assert.ok(TIER_MSAA.constrained<TIER_MSAA.balanced&&TIER_MSAA.balanced<TIER_MSAA.fast,
    'a slower grade may never cost more samples than a faster one');
  // An operator who picked a budget by hand is not second-guessed by a grade.
  h.r.setMode('efficient');assert.equal(h.viewer.scene.msaaSamples,MODE_MSAA.efficient);
  h.r.setMode('sharp');assert.equal(h.viewer.scene.msaaSamples,MODE_MSAA.sharp);
  // Assigning it rebuilds the scene's framebuffers, so a refresh that changes
  // nothing must not touch it.
  const before=h.samples;for(let i=0;i<20;i++)h.r.refresh();assert.equal(h.samples,before);
});

test('motion is a multiplier of the calibrated base, with no repeated buffer reallocations at rest',()=>{
  const h=resolutionHarness();const base=h.r.profile.pixelRatio;
  h.r.applyMotion(.7);near(h.viewer.resolutionScale,base*.7);
  h.r.applyMotion(1);near(h.viewer.resolutionScale,base);assert.equal(h.viewer.useBrowserRecommendedResolution,true);
  assert.equal(h.viewer.canvas.style.imageRendering,'auto');
  const before=h.writes;for(let i=0;i<100;i++)h.r.applyMotion(1);assert.equal(h.writes,before);
  h.r.destroy();
});

test('the two explicit modes protect the aircraft, names and routes during navigation',()=>{
  const h=resolutionHarness();
  h.r.applyMotion(.7);
  h.r.setMode('sharp');near(h.viewer.resolutionScale,h.r.profile.pixelRatio);
  const writes=h.writes;
  for(const scale of [.6,.7,.85,1,.7])h.r.applyMotion(scale);
  assert.equal(h.writes,writes,'motion cannot repeatedly resize a sharp-mode buffer');
  near(h.viewer.resolutionScale,h.r.profile.pixelRatio);
  h.r.setMode('auto');near(h.viewer.resolutionScale,h.r.profile.pixelRatio*.7);
  h.r.setMode('efficient');near(h.viewer.resolutionScale,2);
  const efficientWrites=h.writes;
  for(const scale of [.6,.7,.85,1,.7])h.r.applyMotion(scale);
  assert.equal(h.writes,efficientWrites);
  h.r.setMode('auto');near(h.viewer.resolutionScale,h.r.profile.pixelRatio*.7);
  h.r.destroy();
});
test('performance priority keeps native foreground pixels on laptops, 4K and phones, within device limits',()=>{
  for(const panel of [{width:3840,height:2160,dpr:1},{width:1920,height:1080,dpr:2},
    {width:1440,height:900,dpr:1.5},{width:844,height:390,dpr:3,touch:true},
    {width:390,height:844,dpr:3,touch:true}]){
    const sharp=displayProfile(panel,{mode:'sharp'}),efficient=displayProfile(panel,{mode:'efficient',tier:'constrained'});
    for(const key of ['renderWidth','renderHeight','labelPercent','textScale'])assert.equal(efficient[key],sharp[key],key);
    if(panel.touch)assert.deepEqual([efficient.msaa,sharp.msaa],[1,1],'a dense touch buffer is never multisampled');
    else assert.ok(efficient.msaa<sharp.msaa);
  }
  const tablet=displayProfile({width:1180,height:820,dpr:2,touch:true},{mode:'efficient'});
  near(tablet.pixelRatio,TOUCH_SHARP);assert.ok(tablet.renderWidth*tablet.renderHeight<=TOUCH_SHARP_PIXELS);
  const capped=displayProfile({width:3840,height:2160,dpr:2},{mode:'efficient',maxDimension:2048});
  assert.equal(capped.renderWidth,2048);
});
test('efficient draws one sample a pixel everywhere: the pictures before hold its thin lines still',()=>{
  const screen={width:1920,height:1080,dpr:1},mode={mode:'efficient'};
  for(const params of [{},{touch:true},{software:true},{dpr:2},{width:3840,height:2160}]){
    assert.equal(displayProfile({...screen,...params},mode).msaa,1);
  }
});
test('globe frames hand the transient budget to client resolution rather than overwriting it with one',()=>{
  const h=resolutionHarness();const g={entryActive:true,timing:{record(){},recentMs:16},viewer:h.viewer,
    renderBudget:{update:()=>1,moving:false},displayResolution:h.r};
  LiveGlobe.prototype.frame.call(g);near(h.viewer.resolutionScale,h.r.profile.pixelRatio);h.r.destroy();
});
test('resize, browser density changes and element resizing debounce and keep bounds, then teardown unsubscribes',()=>{
  const h=resolutionHarness();
  h.viewer.canvas.clientWidth=2560;h.viewer.canvas.clientHeight=1440;
  for(let i=0;i<20;i++)h.environment.dispatchEvent(new Event('resize'));
  assert.equal(h.timers.size,1);h.flush();assert.equal(h.r.profile.width,2560);
  h.environment.devicePixelRatio=1.25;h.queries.at(-1).dispatchEvent(new Event('change'));h.flush();
  assert.equal(h.r.profile.dpr,1.25);
  h.viewer.canvas.clientWidth=800;h.observer.fn();h.flush();assert.equal(h.r.profile.width,800);
  h.r.resize();h.r.destroy();assert.equal(h.timers.size,0);assert.equal(h.observer.disconnected,true);
  h.environment.dispatchEvent(new Event('resize'));h.environment.document.dispatchEvent(new Event('visibilitychange'));
  h.queries.at(-1).dispatchEvent(new Event('change'));assert.equal(h.timers.size,0);
});
test('a larger container is re-budgeted immediately, before delayed canvas resize and debounced labels',()=>{
  const updates=[];const h=resolutionHarness({onChange:p=>updates.push(p)});
  h.viewer.container={clientWidth:3840,clientHeight:2160};
  h.environment.dispatchEvent(new Event('resize'));
  assert.equal(h.r.profile.width,3840,'read the new container, not the canvas still at the old size');
  assert.ok(3840*2160*h.viewer.resolutionScale**2<=h.r.profile.budget+.001);
  assert.equal(updates.length,1,'text and readouts wait for resize to settle');
  h.flush();assert.equal(updates.length,2);assert.equal(updates.at(-1).width,3840);h.r.destroy();
});
test('actual sampling changes auto budget, but manual quality choices are retained and late samples cannot undo them',async()=>{
  let finish;
  const h=resolutionHarness({sample:()=>new Promise(r=>finish=r)});
  const pending=h.r.calibrate();finish({status:'measured',samples:40,p50Ms:16,p75Ms:18});await pending;
  assert.equal(h.r.tier,'fast');assert.equal(h.r.profile.budget,6291456);
  const late=h.r.calibrate();h.r.setMode('efficient');finish({status:'measured',samples:40,p50Ms:16,p75Ms:18});await late;
  assert.equal(h.r.mode,'efficient');assert.equal(h.r.profile.renderWidth,3840);
  const gone=h.r.calibrate();const profile=h.r.profile;h.r.destroy();finish({status:'measured',samples:40,p50Ms:16,p75Ms:18});
  await gone;assert.equal(h.r.profile,profile);
});
test('late frames while the map comes in do not take a display with a clock down to one sample',async()=>{
  const slow=async()=>({status:'measured',samples:30,p50Ms:60,p75Ms:90});
  const plain=resolutionHarness({sample:slow});await plain.r.calibrate();assert.equal(plain.r.tier,'constrained');
  const told=resolutionHarness({sample:slow}),gl={createQuery(){},getExtension:name=>name==='EXT_disjoint_timer_query_webgl2'};
  told.viewer.scene.context={_gl:gl};await told.r.calibrate();
  assert.equal(told.r.tier,'balanced');assert.equal(told.r.profile.msaa,2);
});
// 2026-12-17, the owner: "그래픽에서 이미 선택했는데 ... 사람이 뭐 선택하게 하지 마". 화면 최적화 was a second quality choice
// beside 화질, with what was measured and a 다시 맞추기 button under it. The display now follows the 화질 choice.
test('the display follows the quality choice: no row of its own, nothing kept in the browser, and auto measures again',async()=>{
  const document={...fakeDocument,documentElement:new FakeElement('html')},labels=[];
  const setting=displayQualitySetting({document,applyLabels:p=>labels.push(p)});
  assert.equal(setting.row,undefined);assert.equal(setting.select,undefined);assert.equal(setting.retry,undefined);
  let samples=0;
  const h=resolutionHarness({sample:async()=>{samples++;return {status:'measured',samples:40,p50Ms:16,p75Ms:18};}});
  setting.attach(h.r);assert.equal(h.r.mode,'auto');assert.equal(labels.at(-1),110);
  assert.equal(document.documentElement.style['--display-text-scale'],'1.1');
  await setting.calibrate();assert.equal(samples,1);
  setting.setMode('efficient');assert.equal(h.r.mode,'efficient');assert.equal(h.r.profile.renderWidth,3840);
  setting.setMode('sharp');assert.equal(h.r.mode,'sharp');assert.equal(h.r.profile.budget,8294400);
  assert.equal(samples,1,'a mode the person asked for is not measured');
  setting.setMode('sharp');assert.equal(samples,1);
  setting.setMode('auto');await new Promise(done=>setTimeout(done,0));
  assert.equal(h.r.mode,'auto');assert.equal(samples,2,'back at auto the display is measured again, as the button did');
  // A mode chosen before the map exists is the one the map starts in.
  const early=displayQualitySetting({document});early.setMode('sharp');
  const later=resolutionHarness({sample:async()=>({status:'measured',samples:40,p50Ms:16,p75Ms:18})});
  early.attach(later.r);assert.equal(later.r.mode,'sharp');
  h.r.destroy();later.r.destroy();
  const source=readFileSync(new URL('../../../platform/web/display_settings.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/localStorage|getItem|setItem|el\('select'|display-calibration/);
});
test('a resized window cannot receive stale cadence from the previous resolution',async()=>{
  let finish;
  const h=resolutionHarness({sample:()=>new Promise(r=>finish=r)});
  const pending=h.r.calibrate();h.viewer.canvas.clientWidth=3840;h.r.resize();h.flush();
  finish({status:'measured',samples:40,p50Ms:16,p75Ms:18});await pending;
  assert.equal(h.r.profile.width,3840);assert.equal(h.r.tier,'balanced');assert.equal(h.r.result.status,'unavailable');
  h.r.destroy();h.observer.fn();assert.equal(h.timers.size,0,'late resize delivery after teardown is inert');
});
test('optional measurement failures fall back to a usable profile and external teardown cancels the sample',async()=>{
  const h=resolutionHarness({sample:async()=>{throw Error('measurement unavailable');}});
  const profile=await h.r.calibrate();assert.ok(profile.renderWidth>0);assert.equal(h.r.result.status,'unavailable');h.r.destroy();
  let aborted=false;
  const other=resolutionHarness({sample:(_scene,{signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve({status:'cancelled',samples:0});});
  })});
  const controller=new AbortController(),pending=other.r.calibrate({signal:controller.signal});controller.abort();await pending;
  assert.equal(aborted,true);other.r.destroy();
});
test('a mode asked for before the map exists, or one that does not exist, does not prevent startup',async()=>{
  const setting=displayQualitySetting({document:fakeDocument});
  assert.doesNotThrow(()=>setting.setMode('efficient'));assert.equal(setting.mode,'efficient');
  setting.setMode('obsolete');assert.equal(setting.mode,'auto');
  assert.equal(await setting.calibrate(),undefined,'nothing to measure yet');
});
test('startup really waits for display preparation before releasing the intro, not a fake loading delay',()=>{
  const root=new URL('../../../',import.meta.url);
  const app=readFileSync(new URL('platform/web/app.js',root),'utf8');
  assert.match(app,/displayQuality.attach\(globe.displayResolution\)/);
  assert.match(app,/display:10/);
  assert.ok(app.indexOf('await displayQuality.calibrate')<app.indexOf('await globe.waitForInitialView'));
  assert.ok(app.indexOf('await globe.waitForInitialView')<app.indexOf("report('globe'"));
  const startup=app.slice(app.indexOf('await displayQuality.calibrate'),app.indexOf("report('globe'"));
  assert.equal((startup.match(/await globe\.waitForInitialView/g)||[]).length,1,'the boot view is checked once after the final buffer resize');
  assert.ok(app.indexOf('await displayQuality.calibrate')<app.indexOf('loadingScreen.finish('));
  assert.match(app,/applyLabels:percent=>mapLabelSetting.recommend\(percent\)/);
  const source=readFileSync(new URL('visualization/web/display_resolution.js',root),'utf8');
  assert.doesNotMatch(source,/fetch\(|localStorage|hardwareConcurrency|deviceMemory|WEBGL_debug_renderer_info/);
});
test('a moving view is told how many pixels it has to give: none where they are held or owed',()=>{
  const h=resolutionHarness(),{r,viewer}=h;
  r.tier='balanced';r.refresh();
  const full=r.profile.width*r.profile.height*r.profile.pixelRatio**2;
  near(r.motionPixels,full);
  // The floor takes pixels of its own; what is known of this window stays known through its steps.
  r.floor.scale=.8;r.refresh();near(r.motionPixels,full);r.liftFloor();r.refresh();
  r.applyMotion(.7);near(r.motionPixels,full);r.applyMotion(1);
  r.setCapture(960,4);assert.equal(r.motionPixels,0,'a recording holds its size');r.setCapture();
  for(const mode of ['sharp','efficient']){r.setMode(mode);r.applyMotion(.7);assert.equal(r.motionPixels,0,mode);near(viewer.resolutionScale,r.profile.pixelRatio);}
});

test('고화질 that falls short of thirty is eased after a while and keeps its pixels; a quick computer gets it back, each step once',()=>{
  const {r}=resolutionHarness({mode:'sharp'});let told=0;r.onChange=()=>{told++;};
  const before={ratio:r.profile.pixelRatio,msaa:r.profile.msaa};let now=0;
  const run=(seconds,reading)=>{for(const end=now+seconds*1000;now<end;now+=250)r.observe({p50Ms:34,p75Ms:34,p95Ms:reading.frameMs*1.4,samples:120,now,...reading});};
  run(6,{frameMs:40});assert.equal(r.eased,0,'not at once');
  run(1,{frameMs:33});run(7,{frameMs:40});assert.equal(r.eased,0,'a moment on time starts the wait again');
  run(2,{frameMs:40});assert.equal(r.eased,1);assert.equal(told,1);assert.equal(r.lean,false);
  assert.deepEqual({ratio:r.profile.pixelRatio,msaa:r.profile.msaa},before);
  run(30,{frameMs:33.4,cpuMs:27});assert.equal(r.eased,1,'on time because it was eased');
  run(16,{frameMs:33.4,cpuMs:14});assert.equal(r.eased,0);assert.equal(told,2);
  run(9,{frameMs:40,cpuMs:32});assert.equal(r.eased,1);run(9,{frameMs:40,cpuMs:32});assert.equal(r.eased,2,'one step more where one is not enough');
  run(40,{frameMs:40,cpuMs:32});assert.equal(r.eased,2,'and no further');
  run(60,{frameMs:33.4,cpuMs:10});assert.equal(r.eased,1,'given back twice in all, not to and fro');
  r.setMode('sharp');assert.equal(r.eased,0,'chosen again: all of it');
});
