// Local development portal only. Count pictures that actually finished drawing,
// not animation callbacks. No frame pixels, routes, account IDs or pointer data.
const REPORT_MS = 5000;
const MAX_QUALITY_STEPS = 8;
const qualityOf = mode => mode==='sharp'?'high':mode==='efficient'?'low':mode;
const round = n => Math.round(n * 10) / 10;
const finite = Number.isFinite;
function keep(list, value) {
  if (finite(value) && value >= 0 && list.length < 1200) list.push(Math.min(60000, value));
}
function p95(list) {
  if (!list.length) return;
  list.sort((a,b) => a-b);
  return round(list[Math.ceil(list.length*.95)-1]);
}

export class FrameSample {
  constructor(now) { this.reset(now); }
  reset(now) {
    this.lastEnd = this.lastStart = this.lastPacket = this.pending = null;
    this.previousTime = this.previousRate = null;
    this.clear(now);
  }
  clear(now) {
    this.since = now;
    this.frames = this.packets = this.gaps = this.stops = this.jumps = 0;
    this.rested = 0;
    this.intervals = []; this.work = []; this.waits = []; this.arrivals = [];
  }
  input(stamp, now) {
    // One paint can serve several coalesced movements. Keep the oldest.
    if (this.pending === null) this.pending = finite(stamp) && stamp > 0 && stamp <= now+1 && now-stamp < 10000 ? stamp : now;
  }
  packet(now) {
    if (this.lastPacket !== null) keep(this.arrivals, now - this.lastPacket);
    this.lastPacket = now;
    this.packets++;
  }
  frame(start, end, shown, rate, stamp=start, resting=false) {
    if (!finite(start) || !finite(end) || start>end) return;
    if (this.lastEnd !== null) {
      const gap = end - this.lastEnd;
      keep(this.intervals, gap);
      if (gap > 50 && !resting && !this.lastResting) this.gaps++;
      // Discontinuities here concern the display clock, not distance flown.
      if (rate>0 && rate===this.previousRate && finite(shown) && finite(this.previousTime) &&
          finite(stamp) && finite(this.lastStart) && stamp>this.lastStart) {
        const progress = (shown-this.previousTime)*1000 / ((stamp-this.lastStart)*rate);
        if (progress >= 0 && progress < .1) this.stops++;
        if (progress > 1.75) this.jumps++;
      }
    }
    this.lastStart = stamp;
    if (resting) this.rested++;
    this.lastResting = resting;
    this.lastEnd = end;
    this.previousTime = shown;
    this.previousRate = rate;
    keep(this.work, end-start);
    if (this.pending !== null && this.pending <= start) {
      keep(this.waits, end-this.pending);
      this.pending = null;
    }
    this.frames++;
  }
  take(now) {
    const duration = Math.min(60000, Math.max(0, now-this.since));
    const sample = {
      duration:Math.round(duration), frames:this.frames, packets:this.packets,
      fps:duration>=500 ? Math.min(1000,round(1000*this.frames/duration)) : undefined,
      gaps:this.gaps, stops:this.stops, jumps:this.jumps, rested:this.rested||undefined,
      frame_p95:p95(this.intervals), frame_max:round(this.intervals.at(-1)) || undefined,
      packet_p95:p95(this.arrivals), packet_max:round(this.arrivals.at(-1)) || undefined,
      input_p95:p95(this.waits), draw_p95:p95(this.work),
    };
    this.clear(now);
    return sample;
  }
}

// Keep only counters. ResourceTiming URLs can contain tokens, coordinates or
// account-specific paths and must never reach a report or an application log.
function assetKind(url, origin) {
  if (typeof url !== 'string' || !url.startsWith(origin+'/')) return;
  const path = url.slice(origin.length).split(/[?#]/,1)[0];
  if (path.startsWith('/api/visualization/')) {
    if (/\/vworld\/(3d|buildings)\//.test(path)) return 'city';
    if (/\/(vworld\/tiles|imagery)\//.test(path)) return 'imagery';
    if (path.includes('/terrain/')) return 'terrain';
  }
  if (/\.(glb|gltf)$/i.test(path)) return 'model';
  if (path.startsWith('/visual-assets/')) {
    if (/\.(jpg|jpeg|png|ktx2|webp|avif)$/i.test(path)) return 'texture';
    if (/\.bin$/i.test(path) && path.startsWith('/visual-assets/aircraft/')) return 'model';
  }
}

class Backlog {
  constructor(){ this.clear(0,0); }
  clear(now, count) {
    this.last=now;
    this.count=this.peak=count;
    this.elapsed=0;
  }
  update(now, count) {
    if (!finite(count) || count<0) return;
    if (this.count>0) this.elapsed+=Math.max(0,now-this.last);
    this.last=now;
    this.count=count;
    this.peak=Math.max(this.peak,count);
  }
  take(now) {
    this.update(now,this.count);
    const result={peak:this.peak,ms:Math.min(60000,Math.round(this.elapsed))};
    this.clear(now,this.count);
    return result;
  }
}

export class AssetSample {
  constructor(origin){
    this.origin=origin;
    this.ground=new Backlog();
    this.city=new Backlog();
    this.processing=new Backlog();
    this.reset();
  }
  reset(){
    this.groups={};
    this.ready=[];
    this.cityCodec=this.textureMiB=undefined;
    this.pacedFrames=0;
    this.failed=this.completed=this.rejected=this.evicted=this.models=this.commands=0;
  }
  resource(entry){
    const name=assetKind(entry.name,this.origin);
    if (!name || !finite(entry.duration)) return;
    const r=this.groups[name]??={count:0,durations:[],first:[],body:[],maximum:0,slow:0};
    r.count++;
    keep(r.durations,entry.duration);
    r.maximum=Math.min(60000,Math.max(r.maximum,entry.duration));
    if (entry.duration>=500) r.slow++;
    if (entry.requestStart>0 && entry.responseStart>=entry.requestStart)
      keep(r.first,entry.responseStart-entry.requestStart);
    if (entry.responseStart>0) keep(r.body,entry.responseEnd-entry.responseStart);
    if (finite(entry.transferSize)) {
      r.bytes=(r.bytes??0)+entry.transferSize;
      if (entry.decodedBodySize>0) r.cached=(r.cached??0)+Number(entry.transferSize===0);
    }
    if (entry.responseStatus>0) r.errors=(r.errors??0)+Number(entry.responseStatus>=400);
  }
  model(elapsed,failed=false) {
    if (failed) this.failed++;
    else keep(this.ready,elapsed);
  }
  take(now) {
    const resources={};
    for (const [name,r] of Object.entries(this.groups)) {
      resources[name]={count:r.count,bytes:r.bytes,cached:r.cached,errors:r.errors,slow:r.slow,
        p95:p95(r.durations),maximum:round(r.maximum),ttfb:p95(r.first),body:p95(r.body)};
    }
    const ground=this.ground.take(now),city=this.city.take(now),processing=this.processing.take(now);
    const out={
      resources,ground_peak:ground.peak,ground_ms:ground.ms,
      city_peak:city.peak,processing_peak:processing.peak,city_ms:city.ms,
      city_ready:this.completed,city_failed:this.rejected,city_evicted:this.evicted,
      model_peak:this.models,model_ready:this.ready.length,model_p95:p95(this.ready),
      model_failed:this.failed,commands:this.commands,
    };
    if (this.reportCity && this.cityCodec) {
      out.city_codec=this.cityCodec;
      out.city_texture_mib=this.textureMiB;
      out.city_paced_frames=Math.min(36000,this.pacedFrames);
    }
    this.reset();
    return out;
  }
}

// What the longest frame of a report was made of, so that a stutter seen on another computer can be traced: the time
// between two pictures, the drawing of the second, other script, style and layout, and the tiles then waiting. A
// browser with long-animation-frame entries (Chromium) takes frames of 50 ms or more apart itself; a script of 5 ms or
// more is one row of theirs. Without them there is the drawing and the rest is unknown.
const SCRIPT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,47}\.m?js$/;
const shared = (from,to,start,end) => Math.max(0,Math.min(to,end)-Math.max(from,start));
export class LongestFrame {
  constructor(origin){this.origin=origin;this.offered=false;this.reset();}
  reset(){this.longest=null;this.entries=[];this.gaps100=0;}
  // `since` is the end of the picture before. Style and layout of a frame follow its picture, so they count for the next.
  picture(since,start,end,tiles,detail){
    const total=end-since;
    if(detail&&total>100)this.gaps100++;
    if(total>50 && !(total<=this.longest?.total))this.longest={since,start,end,total,tiles,
      phases:!!detail,pre:detail?.preRender,tag:detail?.drawTag,weatherAt:detail?.weatherAt};
  }
  // Entries come after their frame, and a frame may pass without a picture: kept until the report is made.
  observe(entry){
    if(this.entries.length>=120)this.entries.shift();
    this.entries.push({end:entry.startTime+entry.duration,style:entry.styleAndLayoutStart||Infinity,
      scripts:Array.from(entry.scripts??[],script=>({start:script.startTime,end:script.startTime+script.duration,
        forced:script.forcedStyleAndLayoutDuration||0,file:this.file(script.sourceURL)}))});
  }
  // The name of the page's own file only: an address can carry a token, a place or an account.
  file(url){
    if(typeof url!=='string'||!url.startsWith(this.origin+'/'))return;
    const name=url.split(/[?#]/,1)[0].split('/').pop();
    return SCRIPT.test(name)?name:undefined;
  }
  take(){
    const f=this.longest;
    const gaps=this.gaps100;
    this.longest=null;this.gaps100=0;
    if(!f)return;
    const out={long_ms:round(Math.min(60000,f.total)),long_draw:round(Math.min(60000,f.end-f.start)),long_tiles:f.tiles};
    if(f.phases){
      out.gaps100=gaps;
      if(finite(f.pre)&&f.pre>=f.start&&f.pre<=f.end)out.long_setup=round(Math.min(60000,f.pre-f.start));
      if(finite(f.tag?.gpuMs)&&f.tag.gpuMs>0)out.long_gpu=round(Math.min(60000,f.tag.gpuMs));
      const age=f.end-f.weatherAt;
      if(age>=0&&age<=5000)out.long_weather_age=round(age);
    }
    if(!this.offered)return out;
    let script=0,style=0,most=5;
    for(const entry of this.entries){
      style+=shared(entry.style,entry.end,f.since,f.end);
      for(const s of entry.scripts){
        const time=shared(s.start,s.end,f.since,f.end);
        if(!time)continue;
        const beside=time-shared(s.start,s.end,f.start,f.end);
        script+=beside;
        style+=s.forced*time/(s.end-s.start);
        if(s.file && beside>=most){most=beside;out.long_file=s.file;}
      }
    }
    out.long_script=round(Math.min(60000,script));
    out.long_style=round(Math.min(60000,style));
    return out;
  }
}

// Watch the displayed camera only. Swapping a scene or changing providers
// detaches old Cesium events even if the model itself is kept warm.
function watchScene(assets,now){
  let globe,tiles,offGround,offTiles=[],lastPoll=-Infinity;
  return (viewer,city,models,backlog)=>{
    const scene=viewer?.scene;
    if (globe!==scene?.globe) {
      offGround?.();
      globe=scene?.globe;
      assets.ground.clear(now(),backlog??0);
      offGround=globe?.tileLoadProgressEvent?.addEventListener(n=>assets.ground.update(now(),n));
    }
    if (tiles!==city) {
      for (const off of offTiles) off?.();
      tiles=city;
      assets.cityCodec=assets.textureMiB=undefined;
      assets.pacedFrames=0;
      assets.city.clear(now(),0);
      assets.processing.clear(now(),0);
      offTiles=tiles?[
        tiles.loadProgress?.addEventListener((pending,processing)=>{
          const at=now();
          assets.city.update(at,pending);
          assets.processing.update(at,processing);
        }),
        tiles.tileLoad?.addEventListener(()=>assets.completed++),
        tiles.tileFailed?.addEventListener(()=>assets.rejected++),
        tiles.tileUnload?.addEventListener(()=>assets.evicted++),
      ]:[];
    }
    if (!scene) return;
    // Already maintained by Cesium; no GPU readback or device identifier.
    const codec=tiles?.aerodtTextureCodec;
    if (assets.reportCity && tiles?.show && (codec==='astc'||codec==='bc'||codec==='webp')) {
      assets.cityCodec=codec;
      const bytes=tiles.statistics?.texturesByteLength;
      if (finite(bytes)&&bytes>=0) assets.textureMiB=Math.min(32768,round(bytes/1048576));
      if (tiles.aerodtBusyTurn) assets.pacedFrames++;
    }
    assets.commands=Math.max(assets.commands,scene.frameState?.commandList?.length??0);
    if (finite(models)) assets.models=Math.max(assets.models,models);
    else if (models && now()-lastPoll>=200) {
      lastPoll=now();
      assets.models=Math.max(assets.models,models.preparingModels?.()??0);
    }
  };
}

export function installFrameProbe(win, initial='home') {
  if (win.aerodtRenderSlot) return;
  const {document:doc,navigator:nav} = win;
  const page = Array.from(win.crypto.getRandomValues(new Uint8Array(8)), n=>n.toString(16).padStart(2,'0')).join('');
  const now = () => win.performance.now();
  const sample = new FrameSample(now());
  const assets = initial==='stream' ? null : new AssetSample(win.location?.origin);
  const watch = assets && watchScene(assets,now);
  const longest = assets && new LongestFrame(win.location?.origin);
  const listeners = new AbortController();
  const options = {signal:listeners.signal, passive:true, capture:true};
  let scene = initial, timer, stopped = false, hidden = doc.hidden, request, rtt, lost=0;
  let width, height, quality, tiles;
  // Preserve short switches within a report, even if a second selection
  // arrives before the first paint. Retire steps only on a server ACK.
  let step, reportError, sequence=0, acknowledged=0;
  const steps=[];
  function finishQuality(at) {
    if (!step) return;
    const {since,...values}=step;
    steps.push({end:at,number:++sequence,values:{...values,duration:Math.min(60000,Math.max(0,Math.round(at-since)))}});
    if (steps.length>MAX_QUALITY_STEPS) steps.shift();
    step=null;
  }
  function selectQuality(mode, preset, at) {
    const next=qualityOf(mode);
    if (step && step.quality===next && step.preset===preset) return;
    finishQuality(at);
    if (next && scene!=='stream' && scene!=='home') step={scene,quality:next,preset,since:at,frames:0};
  }
  let observer;
  if (assets && win.PerformanceObserver) {
    try {
      observer=new win.PerformanceObserver(list=>{
        if (!hidden && !stopped) for (const entry of list.getEntries()) assets.resource(entry);
      });
      observer.observe({type:'resource',buffered:true});
    } catch { observer?.disconnect();observer=null; }
  }
  let longFrames, reportLongest=false, reportPhases=false;
  if (longest && win.PerformanceObserver?.supportedEntryTypes?.includes('long-animation-frame')) {
    try {
      longFrames=new win.PerformanceObserver(list=>{
        if (!hidden && !stopped) for (const entry of list.getEntries()) longest.observe(entry);
      });
      longFrames.observe({type:'long-animation-frame'});
      longest.offered=true;
    } catch { longFrames?.disconnect();longFrames=null; }
  }
  function switchView(name) {
    if (scene === name) return;
    const at=now();
    finishQuality(at);
    scene = name;
    width = height = quality = tiles = undefined;
    sample.reset(at);
    longest?.reset();
  }
  function schedule(ms) {
    win.clearTimeout(timer);
    if (!stopped && !hidden) timer = win.setTimeout(send, ms);
  }
  function stop() {
    stopped=true;
    listeners.abort();
    observer?.disconnect();
    longFrames?.disconnect();
    watch?.();
    win.clearTimeout(timer);
    request?.abort();
  }
  async function send() {
    if (stopped) return;
    const net = nav.connection;
    const started = now();
    finishQuality(started);
    const sent=sequence;
    const stats = sample.take(started);
    if (assets) {
      Object.assign(stats,assets.take(started));
      if (!observer) delete stats.resources;
      for (const entry of longFrames?.takeRecords() ?? []) longest.observe(entry);
      const made=longest.take();
      if (reportLongest) Object.assign(stats,made);
    }
    const payload = {
      version:1, page, scene, ...stats, active:!hidden, rtt, lost,
      width:win.innerWidth, height:win.innerHeight, dpr:round(win.devicePixelRatio || 1),
      standalone:nav.standalone === true || !!win.matchMedia?.('(display-mode: standalone)').matches,
      network:['slow-2g','2g','3g','4g'].includes(net?.effectiveType) ? net.effectiveType : undefined,
      downlink:finite(net?.downlink) ? net.downlink : undefined,
      render_width:width, render_height:height, quality, tiles,
      report_error:reportError,
    };
    if (steps.length) {
      payload.quality_steps=steps.map(({end,values})=>({...values,end_ago_ms:Math.min(60000,Math.round(started-end))}));
      payload.quality_omitted=sent-acknowledged-steps.length||undefined;
    }
    if (scene==='home' || scene==='other') delete payload.fps;
    const controller = request = new AbortController();
    const expiry = hidden ? null : win.setTimeout(()=>controller.abort(), 4500);
    try {
      const response = await win.fetch('/api/v1/host/performance', {
        method:'POST', cache:'no-store', credentials:'same-origin', redirect:'error',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
        keepalive:hidden, signal:controller.signal,
      });
      if (controller !== request) return;
      if ([401,403,404].includes(response.status)) {stop();return;}
      if (!response.ok) throw Object.assign(new Error(),{status:response.status});
      // An older host rejects unknown fields. Negotiate on the existing report.
      if (assets) assets.reportCity=response.headers?.get?.('X-AeroDT-City-Stats')==='1';
      reportLongest=response.headers?.get?.('X-AeroDT-Longest-Frame')==='1';
      reportPhases=reportLongest&&response.headers?.get?.('X-AeroDT-Frame-Phases')==='1';
      rtt = Math.min(60000,round(now()-started));
      acknowledged=sent;
      while(steps.length && steps[0].number<=sent) steps.shift();
      reportError=undefined;
      lost = 0;
    } catch (error) {
      if (controller === request) {
        lost = Math.min(lost+1,100);rtt=undefined;
        reportError=controller.signal.aborted?'timeout':error.status===429?'rate':
          error.status===400?'format':error.status===503?'unavailable':error.status?'http':'network';
      }
    } finally {
      if (expiry !== null) win.clearTimeout(expiry);
      if (controller === request) {
        request=null;
        schedule(Math.max(1000,REPORT_MS-(now()-started)));
      }
    }
  }
  function visibility(next) {
    if (next === hidden || stopped) return;
    hidden=next;
    win.clearTimeout(timer);
    request?.abort(); request=null;
    if (hidden) {void send();watch?.();}
    else {sample.reset(now()); assets?.reset(); longest?.reset(); rtt=undefined; schedule(REPORT_MS);}
  }
  const input = e => {if (!hidden && scene!=='home') sample.input(e.timeStamp, now());};
  for (const type of ['pointerdown','pointermove','wheel']) doc.addEventListener(type,input,options);
  doc.addEventListener('visibilitychange',()=>visibility(doc.hidden),options);
  win.addEventListener('pagehide',()=>visibility(true),options);
  win.addEventListener('pageshow',()=>visibility(doc.hidden),options);
  schedule(1000);
  return {
    stop,
    idle({mapOnly=false}={}){
      if(stopped || (mapOnly && ['drone','runway','vdt'].includes(scene)))return;
      watch?.();switchView('home');
    },
    model(elapsed,failed){if (!hidden && !stopped) assets?.model(elapsed,failed);},
    view(name,viewer,city,models,backlog){
      if (hidden || stopped) return;
      switchView(name);
      watch?.(viewer,city,models,backlog);
    },
    packet(){if (!hidden && !stopped) sample.packet(now());},
    qualityChanged(name, mode) {
      if (!hidden && !stopped && name===scene && qualityOf(mode)!==quality) {
        selectQuality(mode,undefined,now());
        quality=qualityOf(mode);
        width=height=undefined;
      }
    },
    frame(name, start, shown, rate, canvas, mode, pending, stamp, resting, preset, detail) {
      if (hidden || stopped) return;
      switchView(name);
      const end=now(),before=sample.lastEnd,rested=resting||sample.lastResting;
      sample.frame(start,end,shown,rate,stamp,resting);
      width=canvas?.width; height=canvas?.height;
      quality=qualityOf(mode);
      // The first paint may have started behind the previous view or long
      // after the reporting timer. Keep its interval aligned to FrameSample.
      selectQuality(mode,preset,step && finite(start) && start<=end?Math.max(step.since,start):sample.since);
      if (step && finite(start) && start<=end) {
        step.frames++;
        step.render_width=width;step.render_height=height;
      }
      tiles=finite(pending)?Math.min(1000000,Math.max(0,Math.round(pending))):undefined;
      if (before!==null && !rested && finite(start) && start<=end) longest?.picture(before,start,end,tiles,reportPhases?detail:null);
    },
  };
}
