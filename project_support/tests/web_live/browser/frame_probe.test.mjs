import test from 'node:test';
import assert from 'node:assert/strict';
import {AssetSample, FrameSample, installFrameProbe} from '../../../../user_application/web/shell/frame_probe.js';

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

test('no browser probe runs inside a server renderer',()=>{
  const {win,tasks}=fixture();win.aerodtRenderSlot='t1';
  assert.equal(installFrameProbe(win),undefined);
  assert.equal(tasks.size,0);
});
