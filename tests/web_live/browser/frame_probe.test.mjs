import test from 'node:test';
import assert from 'node:assert/strict';
import {AssetSample, FrameSample, LongestFrame, installFrameProbe} from '../../../platform/web/shell/frame_probe.js';

test('resource accounting separates tile families and carries no filenames, coordinates, or query values',()=>{
  const origin='https://portal.example',a=new AssetSample(origin);
  const rows=['/visual-assets/aircraft/a/model.glb?key=secret','/api/visualization/vworld/3d/model.glb',
    '/api/visualization/vworld/tiles/satellite/13/2/5.jpg','/api/visualization/terrain/v/0/123.terrain',
    '/visual-assets/aircraft/a/skin.ktx2','/api/private/address','/api/v1/host/performance'];
  for(const name of rows) a.resource({name:origin+name,duration:724,transferSize:2403,decodedBodySize:2500,
    responseStatus:200,requestStart:10,responseStart:100,responseEnd:732});
  a.resource({name:origin+'.other/plane.glb',duration:100});
  a.resource({name:origin+rows[0],duration:2,transferSize:0,decodedBodySize:2500});
  a.resource({name:origin+rows[2],duration:420,responseStatus:503});
  const {resources:g}=a.take(5000);
  assert.deepEqual(Object.keys(g).sort(),['city','imagery','model','terrain','texture']);
  assert.equal(g.model.count,2);assert.equal(g.model.bytes,2403);assert.equal(g.model.cached,1);
  assert.equal(g.model.ttfb,90);assert.equal(g.model.body,632);assert.equal(g.model.slow,1);
  assert.equal(g.model.p95,724);assert.equal(g.imagery.errors,1);
  assert.ok(!/secret|satellite|private|glb|address/.test(JSON.stringify(g)));
  assert.deepEqual(a.take(10000).resources,{});
});

test('counts rendered frames, clock holds and input delays without retaining events or coordinates', () => {
  const s = new FrameSample(0);
  s.frame(10, 20, 1, 1);
  s.packet(25);
  s.input(27, 36);
  s.input(34, 38);
  s.frame(40, 60, 1.03, 1);
  s.packet(90);
  s.frame(115, 130, 1.03, 1);
  s.frame(140, 155, 1.15, 1);
  const row=s.take(1000);
  assert.equal(row.frames,4);
  assert.equal(row.fps,4);
  assert.equal(row.gaps,1);
  assert.equal(row.input_p95,33);
  assert.equal(row.frame_p95,70);
  assert.equal(row.packet_p95,65);
  assert.equal(row.draw_p95,20);
  assert.equal(row.stops,1);
  assert.equal(row.jumps,1);
  s.frame(1001,1008,1.15,0);
  const b=s.take(1500);
  assert.equal(b.stops,0);
  assert.equal(b.input_p95,undefined);
  assert.equal(b.frame_max,853,'a gap across report windows still counts');
});

test('intentional rest frames appear in FPS without triggering a slow-flight alert',()=>{
  const sample=new FrameSample(0);
  sample.frame(10,20,5,0);
  sample.frame(120,130,5,0,120,true);
  sample.frame(240,250,5,0);
  const data=sample.take(1000);
  assert.equal(data.gaps,0);assert.equal(data.rested,1);assert.equal(data.frames,3);
  assert.equal(data.frame_max,120);
});

test('movement uses the animation timestamp even when the start of drawing is delayed',()=>{
  const s=new FrameSample(0);
  s.frame(68,70,1,8,20);
  s.frame(71,73,1.4,8,70);
  const sample=s.take(100);
  assert.equal(sample.jumps,0);
  assert.equal(sample.draw_p95,2);
});

function fixture() {
  const document=new EventTarget(),win=new EventTarget(),tasks=new Map(),requests=[];
  document.hidden=false;
  let time=0,id=0;
  Object.assign(win,{document,navigator:{standalone:true},innerWidth:382,innerHeight:580,devicePixelRatio:3,
    performance:{now:()=>time},crypto:globalThis.crypto,
    setTimeout(fn,delay){tasks.set(++id,{fn,delay});return id;},
    clearTimeout(n){tasks.delete(n);},
    async fetch(path,{body}){requests.push([path,JSON.parse(body)]);time+=32;return {ok:true,status:204};}});
  return {win,document,tasks,requests,advance:ms=>{time+=ms;},async tick(){
    const [key,{fn,delay}]=[...tasks][0];tasks.delete(key);time+=delay;await fn();await Promise.resolve();
  }};
}

test('home-screen phone posts summaries only while visible, resumes with a fresh baseline, and stops on logout',async()=>{
  const {win,document,tasks,requests,advance,tick}=fixture();
  const probe=installFrameProbe(win);
  advance(22);probe.frame('drone',10,1,1);
  await tick();await tick();
  assert.equal(requests[0][0],'/api/v1/host/performance');
  assert.equal(requests[0][1].standalone,true);
  assert.equal(requests[1][1].rtt,32);
  assert.equal(requests[0][1].scene,'drone');
  assert.equal(requests[0][1].network,undefined);
  assert.equal(requests[0][1].page.length,16);
  document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));await Promise.resolve();
  assert.equal(tasks.size,0);assert.equal(requests.at(-1)[1].active,false);
  advance(120000);document.hidden=false;document.dispatchEvent(new Event('visibilitychange'));
  advance(32);probe.frame('fleet',120000,2,1);await tick();
  assert.equal(requests.at(-1)[1].scene,'fleet');
  assert.equal(requests.at(-1)[1].gaps,0);
  win.fetch=async()=>({ok:false,status:401});await tick();assert.equal(tasks.size,0);
  win.dispatchEvent(new Event('pageshow'));assert.equal(tasks.size,0);
});

test('only an opted-in, compatible monitor receives the selected GPU format and Cesium texture usage',async()=>{
  const {win,requests,tick}=fixture();
  const post=win.fetch;
  win.fetch=async(...args)=>({...await post(...args),headers:{get:key=>key==='X-AeroDT-City-Stats'?'1':null}});
  const probe=installFrameProbe(win);
  const viewer={scene:{}};
  const tiles={show:true,aerodtTextureCodec:'astc',statistics:{texturesByteLength:3*1048576},aerodtBusyTurn:true};
  probe.view('map',viewer,tiles,0);
  await tick();
  assert.ok(!('city_codec' in requests[0][1]),'the first report works with an old host');
  probe.view('map',viewer,tiles,0);
  tiles.aerodtBusyTurn=false;probe.view('map',viewer,tiles,0);
  await tick();
  const stats=requests.at(-1)[1];
  assert.equal(stats.city_codec,'astc');assert.equal(stats.city_texture_mib,3);assert.equal(stats.city_paced_frames,1);
  probe.view('map',viewer,{show:true,aerodtTextureCodec:'private'},0);
  await tick();
  assert.ok(!('city_codec' in requests.at(-1)[1]));
  assert.ok(!('city_texture_mib' in requests.at(-1)[1]));
  probe.stop();
});

test('tile pressure spans report intervals and releases listeners when switching views or pausing',async()=>{
  const {win,advance,requests,tick,document}=fixture();
  const event=()=>{const fns=new Set();return {addEventListener(fn){fns.add(fn);return()=>fns.delete(fn);},
    emit(...a){for(const fn of fns)fn(...a);},get count(){return fns.size;}};};
  const ground=event(),progress=event(),tileLoad=event(),tileUnload=event(),tileFailed=event();
  const view={scene:{globe:{tileLoadProgressEvent:ground},frameState:{commandList:[1,2,3]}}};
  const city={loadProgress:progress,tileLoad,tileUnload,tileFailed};
  const probe=installFrameProbe(win);
  for(let i=0;i<20;i++)probe.view('fleet',view,city,2,0);
  assert.equal(ground.count,1);assert.equal(progress.count,1);
  ground.emit(18);progress.emit(6,2);tileLoad.emit();tileFailed.emit();tileUnload.emit();
  advance(100);ground.emit(0);probe.model(833);probe.model(0,true);await tick();
  const first=requests[0][1];
  assert.equal(first.ground_peak,18);assert.equal(first.ground_ms,100);
  assert.equal(first.city_peak,6);assert.equal(first.processing_peak,2);
  assert.equal(first.city_ready,1);assert.equal(first.city_failed,1);assert.equal(first.city_evicted,1);
  assert.equal(first.model_peak,2);assert.equal(first.model_p95,833);assert.equal(first.model_failed,1);
  assert.equal(first.commands,3);assert.equal(first.resources,undefined);
  advance(200);progress.emit(0,0);await tick();
  assert.equal(requests[1][1].city_ms,232);
  probe.view('vdt',view,null,0);assert.equal(progress.count,0);
  document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(ground.count,0);probe.stop();
});

test('a quick return to Low preserves the High interval, including changes between paints',async()=>{
  const {win,requests,advance,tick}=fixture();
  const probe=installFrameProbe(win);
  const paint=quality=>probe.frame('drone',win.performance.now()-2,0,1,
    {width:quality==='high'?1734:867,height:quality==='high'?1234:617},quality);
  advance(10);paint('low');
  probe.idle({mapOnly:true}); // A covered map rests after the first studio frame.
  advance(300);probe.qualityChanged('drone','high');
  advance(100);paint('high');advance(600);paint('high');
  advance(50);probe.qualityChanged('drone','medium');
  advance(20);probe.qualityChanged('drone','low');advance(30);paint('low');
  assert.equal(requests.length,0,'changes do not burst past the server rate limit');
  await tick();
  const row=requests.at(-1)[1];
  assert.equal(row.quality,'low');assert.equal(row.frames,4);
  assert.deepEqual(row.quality_steps.map(x=>[x.quality,x.frames,x.render_width]),
    [['low',1,867],['high',2,1734],['medium',0,undefined],['low',1,867]]);
  assert.equal(row.quality_steps[1].duration,750);
  advance(100);paint('low');await tick();
  assert.equal(requests.at(-1)[1].quality_steps.length,1);
  probe.stop();
});

test('failed posts retain bounded quality history even after the scene closes',async()=>{
  const {win,requests,tick,advance}=fixture();
  const probe=installFrameProbe(win),send=win.fetch;
  win.fetch=async()=>({ok:false,status:503});
  advance(30);probe.frame('map',20,0,1,{width:1200,height:720},'sharp',0,20,false,'quality');
  await tick();
  win.fetch=send;probe.idle();await tick();
  const row=requests.at(-1)[1];
  assert.equal(row.scene,'home');assert.equal(row.lost,1);assert.equal(row.report_error,'unavailable');
  assert.equal(row.quality_steps[0].quality,'high');assert.equal(row.quality_steps[0].preset,'quality');
  assert.ok(row.quality_steps[0].end_ago_ms>0);
  for(let i=0;i<20;i++){advance(20);probe.frame('drone',win.performance.now()-1,0,1,{},i%2?'low':'high');}
  await tick();
  const last=requests.at(-1)[1];
  assert.equal(last.quality_steps.length,8);
  assert.equal(last.quality_omitted,12);assert.equal(last.report_error,undefined);
  assert.equal(last.quality_steps.at(-1).quality,'low');
  probe.stop();
});

const longEntry=(startTime,duration,styleAndLayoutStart,scripts=[])=>({startTime,duration,styleAndLayoutStart,scripts:scripts.map(([startTime,duration,sourceURL,forcedStyleAndLayoutDuration=0])=>
  ({startTime,duration,sourceURL,forcedStyleAndLayoutDuration,invoker:'https://portal.example/private?key=1',sourceCharPosition:77}))});
test('the longest frame is told as drawing, other script, style and layout and waiting tiles, with a bare file name',()=>{
  const f=new LongestFrame('https://portal.example');f.offered=true;
  f.picture(1000,1090,1120,3);
  // Style after the picture before, a task of the page, a script from elsewhere, then the frame that draws.
  f.observe(longEntry(940,75,990,[]));
  f.observe(longEntry(1015,110,1121,[[1016,40,'https://portal.example/solutions/a/plan_panel.js?token=secret#126.97,37.5',6],
    [1058,12,'https://elsewhere.example/other.js'],[1072,48,'https://portal.example/visualization/globe.js',4]]));
  f.picture(1120,1125,1160,9);
  const out=f.take();
  assert.deepEqual(out,{long_ms:120,long_draw:30,long_tiles:3,long_script:70,long_style:25,long_file:'plan_panel.js'},
    'script outside the drawing: 40 + 12 + 18; style: 15 after the picture before, 10 forced in scripts');
  assert.equal(f.take(),undefined,'told once');
  f.picture(2000,2005,2049);assert.equal(f.take(),undefined,'a frame of 50 ms or less needs no explanation');
  f.picture(3000,3080,3100,0);
  assert.deepEqual(f.take(),{long_ms:100,long_draw:20,long_tiles:0,long_script:0,long_style:0},'nothing on the main thread: the wait was elsewhere');
  for(const url of ['','https://portal.example/','https://portal.example/a/b','https://portal.example.evil/x.js','blob:https://portal.example/1.js',
    'https://portal.example/a/%ED%95%9C.js','https://portal.example/'+'x'.repeat(60)+'.js',null])assert.equal(f.file(url),undefined,String(url));
  assert.equal(f.file('https://portal.example/vendor/three.module.min.js?v=1'),'three.module.min.js');
});
test('without entries of the browser only the drawing and the tiles are told',()=>{
  const f=new LongestFrame('https://portal.example');f.picture(0,60,90,2);
  assert.deepEqual(f.take(),{long_ms:90,long_draw:30,long_tiles:2});
});
test('only matching delayed GPU samples reach the longest picture, with a bounded weather age',()=>{
  const f=new LongestFrame('https://portal.example'),tag={},info={preRender:1025,drawTag:tag,weatherAt:800};
  f.picture(1000,1020,1150,0,info);
  info.drawTag={gpuMs:98};info.preRender=1190;info.weatherAt=1175;
  f.picture(1150,1160,1251,2,info);
  tag.gpuMs=31.6;
  assert.deepEqual(f.take(),{long_ms:150,long_draw:130,long_tiles:0,long_setup:5,long_gpu:31.6,long_weather_age:350,gaps100:2});
  f.picture(8000,8060,8100,1,{weatherAt:2000});
  assert.deepEqual(f.take(),{long_ms:100,long_draw:40,long_tiles:1,gaps100:0});
  f.picture(8100,8200,8250,2,info);
  f.reset();
  assert.equal(f.take(),undefined);
});
test('what made the longest frame goes only to a host that asks for it, and not across a change of view',async()=>{
  const {win,requests,advance,tick}=fixture(),post=win.fetch,observers=[];
  let asks=null;
  win.location={origin:'https://portal.example'};
  win.fetch=async(...args)=>({...await post(...args),headers:{get:key=>key==='X-AeroDT-Longest-Frame'?asks:null}});
  win.PerformanceObserver=class{
    static supportedEntryTypes=['long-animation-frame','resource'];
    constructor(run){this.run=run;this.records=[];observers.push(this);}
    observe(options){this.type=options.type;}
    takeRecords(){return this.records.splice(0);}
    disconnect(){this.ended=true;}
  };
  const probe=installFrameProbe(win),paint=(gap,draw,name='map',resting=false)=>{advance(gap);probe.frame(name,win.performance.now()-draw,1,0,null,'auto',4,undefined,resting);};
  const long=observers.find(o=>o.type==='long-animation-frame');
  paint(20,5);paint(130,30);
  await tick();
  assert.ok(!Object.keys(requests[0][1]).some(key=>key.startsWith('long_')),'an older host refuses fields it does not know');
  asks='1';paint(100,20);await tick();
  // Another view in between: what was measured before it does not count for the map.
  paint(30,5,'drone');paint(30,5);const at=win.performance.now();
  // Still with the browser when the report is made.
  long.records.push(longEntry(at,90,at+89,[[at+2,50,'https://portal.example/platform/web/app.js']]));
  paint(90,20);
  await tick();
  const told=requests.at(-1)[1];
  assert.deepEqual([told.long_ms,told.long_draw,told.long_script,told.long_file,told.long_tiles],[90,20,50,'app.js',4]);
  assert.equal(told.gaps100,undefined);
  assert.doesNotMatch(JSON.stringify(told),/portal|private|token/);
  paint(3000,20,'drone');paint(40,5,'drone');paint(400,5,'drone',true);paint(400,5,'drone');await tick();
  assert.equal(requests.at(-1)[1].long_ms,undefined,'the wait for another view and pictures held back on purpose are no stutter');
  probe.stop();assert.ok(observers.every(o=>o.ended));
});

test('no browser probe runs inside a server renderer',()=>{
  const {win,tasks}=fixture();win.aerodtRenderSlot='t1';
  assert.equal(installFrameProbe(win),undefined);
  assert.equal(tasks.size,0);
});
