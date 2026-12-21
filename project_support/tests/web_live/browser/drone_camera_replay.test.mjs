import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {CameraInertialWindow} from '../../../../communication/browser/drone_inertial_frame.js';

const root = new URL('../../../../', import.meta.url);
registerHooks({resolve(path, context, next) {
  for (const [mount, directory] of [['/visualization/', 'digital_twin/visualization/web/'], ['/communication/', 'communication/browser/']]) {
    if (path.startsWith(mount)) return next(new URL(directory + path.slice(mount.length), root).href, context);
  }
  return next(path, context);
}});
const {CameraRecordingPlayer} = await import('../../../../user_application/web/domains/drone/reality_view/camera_recording_player.js');
const {CameraIntraEncoder} = await import('../../../../user_application/web/domains/drone/reality_view/camera_intra.js');

test('a hardware colour mismatch falls back to the same frozen exposure after the next pose arrives', async t => {
  const originals = ['VideoFrame','VideoEncoder','createImageBitmap'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  t.after(() => {
    for (const [key,descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  let closed=0, finish;
  globalThis.VideoFrame=class {
    constructor(canvas,{timestamp}) {this.pixel=canvas.pixel;this.timestamp=timestamp;this.codedWidth=this.codedHeight=4096;}
    close() {closed++;}
  };
  globalThis.VideoEncoder=class {
    constructor({output}) {this.output=output;}
    configure() {}
    encode(frame) {this.frame=frame;}
    flush() {return new Promise(ok => {finish=()=>{
      this.output({timestamp:this.frame.timestamp,type:'key',byteLength:128},{decoderConfig:{colorSpace:{fullRange:false}}});ok();
    };});}
    close() {}
  };
  globalThis.createImageBitmap=async frame=>({pixel:frame.pixel,close() {closed++;}});
  const camera=new CameraIntraEncoder(),source={pixel:21};
  const jpeg={encode:async image=>Uint8Array.of(image.pixel)};
  const photo=camera.encode(source,jpeg,1024,[.97]);source.pixel=89;finish();
  assert.deepEqual(await photo,Uint8Array.of(21));
  assert.deepEqual(await camera.encode(source,jpeg,1024,[.97]),Uint8Array.of(89));
  camera.dispose();assert.equal(closed,2);
});

function recording(t, decode) {
  const controls = new Map(), requests = [], resets = [];
  globalThis.document = {getElementById(id) {
    if (!controls.has(id)) controls.set(id, {});
    return controls.get(id);
  }};
  globalThis.location = new URL('http://localhost/receiver.html?replay=one');
  globalThis.history = {replaceState() {}};
  t.after(() => {delete globalThis.document; delete globalThis.location; delete globalThis.history;});
  const frames = Array.from({length:267}, (_, i) => [i+101, (i+1)/100]);
  const reference = {origin:{latitude:37, longitude:127, orthometric_height_m:40}};
  const sensors = frames.map(([,time], i) => {
    const window = new CameraInertialWindow();
    window.append([[i+1,time,0,0,.15,0,0,-9.81]]);
    return window.exposure({time_s:time,sensors:{
      gps:{has_3d_fix:true,time_s:time,latitude_deg:37,longitude_deg:127,altitude_m:48,velocity_ned_mps:[0,0,0]},
      magnetometer:{time_s:time,field_body_ut:[50,0,20]},
    }},reference);
  });
  t.mock.method(globalThis, 'fetch', async path => {
    const url = new URL(path, location);
    requests.push(url);
    if (url.pathname.endsWith('navigation')) {
      const start = Number(url.searchParams.get('start')), count = Number(url.searchParams.get('count'));
      return Response.json(frames.slice(start,start+count).map(([,time],i) => [time,sensors[start+i]]));
    }
    if (url.pathname.includes('/frames/')) return new Response(Uint32Array.of(Number(url.pathname.split('/').at(-1))));
    return Response.json({frames, count:frames.length});
  });
  const player = new CameraRecordingPlayer((ko,en) => en, () => resets.push(true), decode);
  t.after(() => player.dispose());
  return {player,requests,resets};
}

test('a direct seek fetches the chosen RGB only and integrates the recorded IMU prefix in order', async t => {
  const poses = [];
  const {player, requests} = recording(t, async (_,pose) => {poses.push(pose);return true;});
  await player.open('one');
  await player.seek(265);
  assert.deepEqual(requests.filter(u=>u.pathname.includes('/frames/')).map(u=>u.pathname.split('/').at(-1)), ['0','265']);
  assert.deepEqual(requests.filter(u=>u.pathname.endsWith('navigation')).map(u=>u.searchParams.get('start')), ['0','128','256']);
  assert.equal(poses.at(-1).imu_sequence, 266);
  assert.equal(poses.at(-1).imu_gaps, 0);
  assert.equal(poses.at(-1).height_m, 8);
  const heading = poses.at(-1).heading_deg;
  assert.ok(Math.abs(heading - .15*2.65*180/Math.PI) < .001);
  await player.seek(0);
  assert.equal(poses.at(-1).imu_sequence, 1);
  assert.equal(poses.at(-1).heading_deg, 0);
  assert.equal(requests.filter(u=>u.pathname.endsWith('navigation')).length, 3);
});

test('a stale decoder cannot replace a newer frame or advance after pause', async t => {
  let entered, release;
  const committed = [];
  const {player} = recording(t, async (packet,_,signal) => {
    const number = new Uint32Array(packet)[0];
    if (number === 1) {
      entered();
      await new Promise(resolve => {release = resolve;});
    }
    if (signal.aborted) return false;
    committed.push(number);
    return true;
  });
  await player.open('one');
  let started = new Promise(resolve => {entered=resolve;});
  let pending=player.seek(1);
  await started;
  await player.seek(3);
  release();
  await pending;
  assert.deepEqual(committed, [0,3]);
  assert.equal(player.index, 3);
  await player.seek(0);
  started = new Promise(resolve => {entered=resolve;});
  pending=player.seek(1,true);
  await started;
  player.pause();
  release();
  await pending;
  assert.deepEqual(committed, [0,3,0]);
  assert.equal(player.index, 0);
});

test('a replay link opens the nearest original exposure and preserves its actual capture time', async t => {
  const {player}=recording(t, async()=>true);
  await player.open('one', '1.357');
  assert.equal(player.index,135);
  const link=new URL(player.permalink.href);
  assert.equal(link.searchParams.get('t'),'1.36');
  assert.equal(link.searchParams.get('view'),'raw');
  assert.equal(link.searchParams.get('replay'),'one');
  await player.open('one', '-1');
  assert.equal(player.index,0);
  await player.open('one', '102');
  assert.equal(player.index,266);
});

test('the recorded panorama preserves the lens direction and field of view in a shared link', async t => {
  const {player} = recording(t, async () => true);
  player.viewName = () => 'panorama';
  player.lookAngles = () => [62, 8.7, 69];
  await player.open('one', '1.357');
  const view = new URL(player.permalink.href);
  assert.equal(view.searchParams.get('look'), '62,8.7,69');
  assert.equal(view.searchParams.get('t'), '1.36');
  player.trafficFocused=()=>'monument';
  player.updateLink();
  assert.equal(new URL(player.permalink.href).searchParams.get('focus'),'monument');
  player.trafficFocused=()=>false;
  player.viewName=()=>'spatial_material';
  player.updateLink();
  assert.equal(new URL(player.permalink.href).searchParams.get('look'),'62,8.7,69');
  globalThis.location = view;
  player.viewName = () => 'orbit';
  player.updateLink();
  assert.equal(new URL(player.permalink.href).searchParams.has('look'), false);
  assert.equal(new URL(player.permalink.href).searchParams.has('focus'), false);
});

test('continuous replay integrates a completed exposure while a paused seek rejects the earlier image', async t=>{
  const {UrbanPerceptionPanel}=await import('../../../../user_application/web/domains/drone/reality_view/urban_perception.js');
  const original=globalThis.createImageBitmap;
  globalThis.createImageBitmap=async()=>({close(){}});
  t.after(()=>{if(original)globalThis.createImageBitmap=original;else delete globalThis.createImageBitmap;});
  const draw={drawImage(){}}, model={run_id:'recorded',size:4,schema_version:1};
  const sample={sequence:41,width:4,height:4,replay:true,observation:{version:1},bitmap:{width:8,height:8}};
  let respond,enter;
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{respond=resolve;enter();}));
  for(const [playing,seek,expected] of [[true,false,41],[false,false,undefined],[true,true,undefined]]){
    const panel={registry:{active:model},activeModel:model,refreshAt:Infinity,epoch:3,latest:sample,
      text:(_,en)=>en,isReplayPlaying:()=>playing,status:{dataset:{}},
      input:{width:8,toBlob:fn=>fn(new Blob())},inputContext:draw,
      exposure:{width:8,height:8,getContext:()=>draw},updateTracks(){},compose(){}};
    const sent=new Promise(resolve=>{enter=resolve;});
    const inference=UrbanPerceptionPanel.prototype.infer.call(panel,sample);
    await sent;
    panel.latest={...sample,sequence:42};
    if(seek)panel.epoch++;
    respond(new Response(new Blob(),{headers:{'X-Flight-Frame':'41','X-Model-Run':model.run_id}}));
    await inference;
    assert.equal(panel.renderedFrame,expected);
  }
});
