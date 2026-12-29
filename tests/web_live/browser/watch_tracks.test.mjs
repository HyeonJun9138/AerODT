// The monitored day's tracks: read beside the page, handed over as columns, asked for when they are needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {packTracks,readTracks,trackOf,poseAt,TrackReader} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_tracks.js';
import {AHEAD_S,WatchSlices,projectTrack,trafficAt} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_day.js';
import {OperationsWatch,openWatchDay} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js';

const folder='../../../solutions/aam/integrated_operations/ui/integrated_operations/';
const source=name=>readFileSync(new URL(folder+name,import.meta.url),'utf8');
const carrier={equipment:'K1',phase:'approach',north_m:1.25,east_m:-3,lift_m:0,grip:0,travel_m:1,heading_deg:359};
const sample=(t,phase,pose,extra={})=>[t*10,1270000000+t*50,375000000-t*30,1000+t,(3590+t*7)%3600,extra.speed??20,980,phase,...(pose?[pose]:[])];
const later=()=>new Promise(done=>setImmediate(done));

test('columns hold what the rows held: every sample, attitude, absent carrier and unassigned carrier',()=>{
  const rows={3:[sample(1,0),sample(2,1,{tilt_deg:0,rotor_radps:12.345}),sample(3,1,{skid_carrier:null}),sample(4,2,{pitch_deg:-2.5,skid_carrier:carrier})],
    11:[sample(2,4)],20:[]};
  const packed=packTracks(rows),read=readTracks(structuredClone(packed));
  assert.deepEqual(Object.keys(read),['3','11','20']);
  for(const [key,points] of Object.entries(rows)){
    const {columns:c,from,length}=read[key];
    assert.equal(length,points.length);
    points.forEach((point,i)=>{
      const at=from+i;
      assert.deepEqual([c.time[at],c.lon[at],c.lat[at],c.alt[at],c.hdg[at],c.speed[at],c.charge[at],c.phase[at]],point.slice(0,8));
      assert.deepEqual(poseAt(read[key],at),point[8]);
    });
  }
  // Only what is there is laid out: a day without attitudes brings no columns for them.
  assert.deepEqual(Object.keys(packTracks({0:[sample(1,3)]}).columns),['time','lon','lat','alt','hdg','speed','charge','phase']);
});

test('a flight drawn from the shared columns stands where it stood when drawn from rows, at every moment',()=>{
  const flights=[0,1,2].map(n=>Array.from({length:40},(_,i)=>sample(100+i+(i>25?30:0),i<12?0:i<30?2:3,
    n===1?{tilt_deg:i,roll_deg:i%2?179:-179,skid_carrier:i<9?{...carrier,north_m:i}:null}:null,{speed:i<4?0:120})));
  const shared=readTracks(packTracks({...flights}));
  const day={flights:flights.map((_,id)=>({id})),phases:['gate_out','takeoff','climb','cruise']};
  for(let t=98;t<172;t+=.37){
    const plain=trafficAt(day,{...flights},t),columns=trafficAt(day,shared,t);
    assert.equal(plain.length,columns.length);
    plain.forEach((row,i)=>assert.deepEqual({...columns[i],points:null},{...row,points:null}));
  }
  assert.equal(projectTrack(shared[1],99),null,'not from the flight laid out before it');
  assert.equal(projectTrack(shared[1],200),null);
  assert.equal(trackOf(flights[0]),trackOf(flights[0]),'laid out once');
});

// A worker that answers when it is told to.
function bench(){
  const made=[];
  const reader=new TrackReader({create:()=>{const worker={sent:[],ended:false,postMessage(m){this.sent.push(m);},terminate(){this.ended=true;}};made.push(worker);return worker;}});
  return {reader,made};
}
test('one worker reads every slice, a request taken back is told to it, and closing leaves nothing waiting',async()=>{
  const {reader,made}=bench(),first=new AbortController(),second=new AbortController();
  const a=reader.read('/day/3',first.signal),b=reader.read('/day/4',second.signal);
  assert.equal(made.length,1);assert.deepEqual(made[0].sent,[{id:1,url:'/day/3'},{id:2,url:'/day/4'}]);
  second.abort();await assert.rejects(b);
  assert.deepEqual(made[0].sent.at(-1),{id:2},'without an address: take it back');
  made[0].onmessage({data:{id:2,slice:packTracks({0:[sample(1,3)]})}});
  made[0].onmessage({data:{id:1,slice:packTracks({7:[sample(1,3)]})}});
  assert.equal((await a)[7].length,1);
  const c=reader.read('/day/5',first.signal);made[0].onmessage({data:{id:3}});await assert.rejects(c,'the worker could not read it');
  const d=reader.read('/day/6',first.signal);reader.close();await assert.rejects(d);
  assert.equal(made[0].ended,true);assert.equal(reader.waiting.size,0);
  void reader.read('/day/7',first.signal);assert.equal(made.length,2,'the next visit starts its own');
});
test('without a worker, or once it has failed, the page reads the slices itself',async t=>{
  const asked=[];
  t.mock.method(globalThis,'fetch',async url=>{asked.push(url);return {ok:true,json:async()=>({5:[sample(1,3)]})};});
  const none=new TrackReader({create:()=>{throw new Error('no workers here');}});
  assert.equal((await none.read('/day/1',new AbortController().signal))[5].length,1);
  const {reader,made}=bench(),waiting=reader.read('/day/2',new AbortController().signal);
  made[0].onerror();
  assert.equal((await waiting)[5].length,1,'what was on its way is read again');
  await reader.read('/day/3',new AbortController().signal);
  assert.equal(made.length,1);assert.deepEqual(asked,['/day/1','/day/2','/day/3']);
});
test('the worker gives its columns away instead of copying them, under the page\'s own slot',()=>{
  const worker=source('watch_worker.js');
  assert.match(worker,/joinWorkspace\(\);/);
  assert.match(worker,/postMessage\(\{id,slice\},Object\.values\(slice\.columns\)\.map\(column=>column\.buffer\)\)/);
  assert.match(source('watch_tracks.js'),/new Worker\(workspaceUrl\(new URL\('\.\/watch_worker\.js',import\.meta\.url\)\),\{type:'module'\}\)/);
});

test('the following slice is asked for shortly before the clock comes to it, or when a stage runs on into it',async()=>{
  const asked=[],slices=new WatchSlices({start:0,step:300},async key=>{asked.push(key);return {};});
  const at=async(time,options)=>{const slot=slices.at(time,0,options);await later();return slot;};
  await at(10);await at(11);await at(200);
  assert.deepEqual(asked,[0],'five minutes ahead at the pace of the clock');
  await at(300-AHEAD_S);assert.deepEqual(asked,[0,1]);
  await at(300);await at(301);assert.deepEqual(asked,[0,1],'and it is there when the clock comes to it');
  await at(420,{speed:60});assert.deepEqual(asked,[0,1,2],'at sixty times the pace that is five seconds');
  await at(700,{speed:0});await at(701,{speed:0,runsOn:true});assert.deepEqual(asked,[0,1,2,3]);
  assert.ok((await at(702,{speed:0})).following,'once here it is used');
});
// Asked for only as the clock came near, it was missing on a slow line after a step of five minutes or a change of pace:
// the map stood still for as long as the read took (4 s at 4 s a slice, 2026-12-29).
test('once the first view has settled the following slice is at hand for a step or a faster pace',async()=>{
  const asked=[],slices=new WatchSlices({start:0,step:300},async key=>{asked.push(key);return {};});
  const at=async(time,now)=>{const slot=slices.at(time,now);await later();return slot;};
  await at(10,1000);await at(11,2000);await at(20,11900);
  assert.deepEqual(asked,[0],'it does not compete with the first tiles of the map');
  await at(21,12000);assert.deepEqual(asked,[0,1]);
  assert.ok((await at(321,12100)).rows);assert.deepEqual(asked,[0,1,2]);
});
test('under a cover the slices that have come are kept and those on their way are dropped',async()=>{
  const signals=[];
  const slices=new WatchSlices({start:0,step:300},(key,signal)=>{signals.push(signal);return key?new Promise(()=>{}):Promise.resolve({});});
  slices.at(290,0);await later();slices.at(290,0);
  slices.rest();
  assert.deepEqual([...slices.slots.keys()],[0]);assert.deepEqual(signals.map(s=>s.aborted),[false,true]);
});
test('the day and the tracks of the minute on the clock are asked for together, before the screen is there',async t=>{
  const start=23400,utc=Date.parse('2026-12-17T08:00:10+09:00'),asked=[];
  const day={start,step:300,ports:{},flights:[],phases:[],airborne:[]};
  t.mock.method(globalThis,'fetch',async(url,options)=>{asked.push([url,options?.cache]);
    return {ok:true,json:async()=>url.endsWith('/clock')?{utc_ms:utc,revision:'r1'}:url.endsWith('/day')?day:{}};});
  const {signal}=new AbortController(),found=await openWatchDay(signal);
  await later();
  assert.deepEqual(asked.map(([url])=>url),['/api/v1/aam-watch/clock','/api/v1/aam-watch/weather?region=seoul','/api/v1/aam-watch/r1/day','/api/v1/aam-watch/r1/18']);
  assert.deepEqual(asked.slice(0,3).map(([,cache])=>cache),['no-store','no-store','default']);
  assert.deepEqual(found.weather,{},'the weather of the hour comes with the day');
  assert.equal(Math.round(found.clock.seconds(Date.now())),8*3600+10);
  found.slices.close();
  const known=await openWatchDay(signal,'r1');
  assert.equal(known.day,undefined);assert.equal(asked.length,5,'the day already shown is not read again');
});
test('the loading cover waits for the first aircraft, for a day that cannot be had, or for its limit',async()=>{
  const watch=new OperationsWatch({});
  let over=0;
  const wait=watch.drawn(10000).then(()=>over++);
  await later();assert.equal(over,0);
  watch.shown();await wait;assert.equal(over,1);
  await watch.drawn(1);
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  const open=app.slice(app.indexOf('const watchDay=monitoring?'));
  assert.ok(open.indexOf('openWatchDay(')<open.indexOf('await readyMap('),'asked for while the map is made ready');
  assert.ok(open.indexOf('await operationsWatch.drawn(')<open.indexOf('revealWorkspace('));
  const file=source('operations_watch.js');
  assert.match(file,/this\.connected=false;this\.nextClock=Date\.now\(\)\+5000;\s*this\.shown\?\.\(\);/);
  assert.match(file,/if\(slot\.rows\)this\.shown\?\.\(\);/);
});
test('the dots and plates are placed in the frame that moves the map, and only in such a frame',()=>{
  const Matrix4={equals:(a,b)=>!!b&&a.every((v,i)=>v===b[i]),clone:(m,to=[])=>{to.length=0;to.push(...m);return to;}};
  const camera={viewMatrix:[1,2],frustum:{projectionMatrix:[3]}},placed=[];
  const watch=new OperationsWatch({globe:{C:{Matrix4},viewer:{camera}},panel:{overview:(...args)=>placed.push(args)}});
  watch.follow();assert.equal(placed.length,0,'no day yet');
  watch.day={};watch.traffic=[];
  watch.follow();watch.follow();assert.equal(placed.length,1);
  camera.viewMatrix[0]=9;watch.follow();watch.follow();assert.equal(placed.length,2,'turned or moved');
  camera.frustum.projectionMatrix[0]=9;watch.follow();assert.equal(placed.length,3,'a flat map is zoomed by its lens');
  assert.deepEqual(placed[0],[watch.globe,watch.day,watch.traffic]);
  // A fault here would leave the engine's own frame and stop the map for good: the listener takes itself away instead.
  const file=source('operations_watch.js'),from=file.indexOf('this.unfollow=this.globe.viewer.scene.postRender');
  const listen=new Function('console',file.slice(from,file.indexOf('this.tick();',from)));
  let run,gone=0;
  const faulty={globe:{viewer:{scene:{postRender:{addEventListener:f=>{run=f;return ()=>gone++;}}}}},follow(){throw new Error('no such region');}};
  listen.call(faulty,{warn(){}});
  assert.doesNotThrow(()=>run());assert.equal(gone,1);assert.equal(faulty.unfollow,null);
  assert.match(source('operations_watch.js'),/clearTimeout\(this\.timer\);this\.unfollow\?\.\(\);/);
});
test('each city has a line of its own for its dots, those on the ground under those in the air',()=>{
  const css=source('operations_watch.css'),panel=source('watch_panel.js');
  assert.match(panel,/\['surface','aloft'\]\.flatMap\(state=>\['seoul','ulsan'\]\.map\(id=>`<path data-dots="\$\{id\}-\$\{state\}"\/>`\)\)/);
  assert.match(css,/\.aw-overview \[data-dots\$=surface\]\{stroke:var\(--adt-color-status-caution\)\}/);
  const from=panel.indexOf('  function overview(globe,day,traffic){'),body=panel.slice(from,panel.indexOf('\n  }\n',from)+4);
  const line=key=>({dataset:{dots:key},writes:0,d:null,getAttribute(){return this.d;},setAttribute(_,d){this.d=d;this.writes++;}});
  const lines=['seoul-surface','ulsan-surface','seoul-aloft','ulsan-aloft'].map(line),box={left:0,top:0,width:900,height:600};
  const overview=new Function('w','root','cities','lines','document','cityLabelPosition',body+';return overview;')(
    {overview:{hidden:true},drawer:{hidden:true}},{getBoundingClientRect:()=>box},[],lines,{getElementById:()=>null},()=>({}));
  const globe={is2D:()=>false,C:{Cartesian3:{fromDegrees:(x,y)=>({x,y})},SceneTransforms:{worldToWindowCoordinates:(scene,p)=>p}},
    viewer:{scene:{canvas:{getBoundingClientRect:()=>box}},camera:{positionCartographic:{height:600000}}}};
  const row=(lon,lat,region,ground)=>({lon,lat,ground,flight:{region}});
  const traffic=[row(10.04,20,'seoul',false),row(11,21,'seoul',true),row(500,400.26,'ulsan',false),row(12,22,'seoul',false),row(-5,3,'ulsan',true)];
  overview(globe,{regions:{seoul:{},ulsan:{}}},traffic);
  assert.deepEqual(lines.map(path=>path.d),['M11 21h.1','','M10 20h.1M12 22h.1','M500 400.3h.1'],'one off the picture is not drawn');
  overview(globe,{regions:{seoul:{},ulsan:{}}},traffic);
  assert.deepEqual(lines.map(path=>path.writes),[1,1,1,1],'an unchanged line is not written again');
});
