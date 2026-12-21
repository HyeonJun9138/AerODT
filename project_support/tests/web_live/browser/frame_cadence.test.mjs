// A second picture is redrawn on whole frames of the display, not by a clock the display does not
// keep (digital_twin/visualization/web/frame_cadence.js), and the drone studio's camera monitor uses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FrameCadence} from '../../../../digital_twin/visualization/web/frame_cadence.js';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
// A display of `hz` frames a second for `seconds`, each frame up to `jitter` ms early or late:
// the times the picture was drawn at.
function show(cadence, hz, {seconds = 6, jitter = .4, from = 1000} = {}) {
  const drawn = [];
  let wobble = 7;
  for (let k = 0; k * 1000 / hz < seconds * 1000; k++) {
    wobble = (wobble * 16807) % 2147483647;
    const time = from + k * 1000 / hz + (wobble / 2147483647 - .5) * 2 * jitter;
    if (cadence.due(time)) drawn.push(time);
  }
  return drawn;
}
test('25 Hz is scheduled by presentation deadlines on 30 to 240 Hz displays including jitter', () => {
  for (const hz of [30,30.6,32,37.5,60,75,120,144,165,240]) {
    for(const jitter of [0,.4,1.5]){
      const frames = show(new FrameCadence(25), hz, {seconds:10,jitter});
      assert.ok(Math.abs(frames.length-250)<=1, hz+' Hz drew '+frames.length);
      frames.forEach((t,i)=>{
        const error=t-frames[0]-i*40;
        assert.ok(error>=-1.1 && error<1000/hz+2*jitter+1.1,hz+' Hz phase drift '+error+' at '+i);
      });
    }
  }
});

test('a slow display presents at most once per refresh, up to its own rate', () => {
  for (const hz of [10,20,24]) assert.equal(show(new FrameCadence(25), hz).length,6*hz);
});

test('a return from hiding, a backwards seek and a rate change do not replay overdue pictures', () => {
  const cadence = new FrameCadence(25);
  assert.equal(cadence.frameMs, null);
  assert.equal(cadence.due(0), true);
  assert.equal(cadence.due(4), false);
  show(cadence,60,{seconds:3,from:1000});
  const drawn = show(cadence,30,{seconds:4,from:40000});
  assert.ok(Math.abs(drawn.length-100)<=1);
  assert.ok(cadence.frameMs>32 && cadence.frameMs<35);
  for(const time of [48000,0]){
    assert.equal(cadence.due(time), true);
    assert.equal(cadence.due(time+8), false);
    cadence.restart();
    assert.equal(cadence.due(time+10),true);
    assert.equal(cadence.due(time+17),false);
  }
  cadence.wantedMs=125;
  assert.equal(show(cadence,60,{seconds:10}).length,80);
  assert.throws(()=>new FrameCadence(0));
  assert.equal(new FrameCadence(25).due(NaN),true);
});

test('the camera monitor shares measured frame percentiles and drops background gaps',()=>{
  const meter=new FrameCadence(25);
  let time=0;
  for(let i=0;i<40;i++){meter.due(time);time+=i%3===0?55:32;}
  assert.equal(meter.measurement.p50Ms,32);
  assert.equal(meter.measurement.p75Ms,55);
  assert.equal(meter.measurement.samples,31);
  meter.due(time+3000);
  assert.equal(meter.measurement,null);
  assert.equal(meter.frameMs,null);
});

test('the drone studio draws its camera monitor by it, and the camera view itself every frame', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  assert.match(scene, /import \{FrameCadence\} from '\/visualization\/frame_cadence\.js';/);
  assert.match(scene, /this\.monitor = new FrameCadence\(MONITOR_FPS\);/);
  // Asked on every frame, shown or not, so it knows the display's pace when the monitor is opened.
  assert.match(scene, /const preview = this\.city && feedVisible && this\.view !== 'fpv' && !this\.preparing && !recording;/);
  assert.match(scene, /const monitorDue = this\.monitor\.due\(time, preview && this\.feedAt !== null/);
  assert.match(scene, /if \(\(feedVisible \|\| this\.view === 'fpv'\) && \(this\.feedAt === null \|\| this\.view === 'fpv' \|\| monitorDue\)\) \{/);
  assert.doesNotMatch(scene, /time - this\.feedAt >= 1000 \/ MONITOR_FPS/, 'not by the clock');
});

test('a busy primary view can defer the preview to the next refresh without starving the camera', () => {
  for (const hz of [32, 60, 120]) {
    const cadence = new FrameCadence(25);
    show(cadence, hz, {seconds: 3});
    const step = 1000 / hz;
    let now = 4100, last = now;
    cadence.restart();
    const frame = elapsedMs => {
      now += step;
      return cadence.due(now, {elapsedMs, drawMs: 3, sinceMs: now - last});
    };
    assert.equal(frame(step), false);
    assert.equal(frame(1), true, 'a spare refresh pays the deferred draw');
    last = now;
    for (let i = 0; i < hz * 2; i++) {
      if (frame(80)) last = now;
      assert.ok(now - last < 100 + 1e-8, 'the preview still updates under sustained load');
    }
  }
});

test('at single-digit FPS a late preview still leaves a refresh for the main view', () => {
  const cadence = new FrameCadence(25);
  const busy = {elapsedMs: 100, drawMs: 40, sinceMs: 125};
  assert.equal(cadence.due(125, busy), false);
  assert.equal(cadence.due(250, {...busy, sinceMs:250}), true);
  assert.equal(cadence.due(375, busy), false);
  assert.equal(cadence.due(500), true, 'capture bypasses the preview budget');
});

test('missed foreground deadlines reduce optional redraws, then release after a stable interval', () => {
  const cadence=new FrameCadence(25);
  let last=0;
  const frame=t=>{
    const underPressure=cadence.underPressure(t);
    const due=cadence.due(t,{underPressure,elapsedMs:2,drawMs:3,sinceMs:t-last});
    if(due)last=t;
    return {due,underPressure};
  };
  frame(0);
  assert.equal(frame(52).underPressure,false);
  assert.deepEqual(frame(106),{due:false,underPressure:true});
  for(let t=160;t<=970;t+=54) {
    const since=t-last,r=frame(t);
    assert.equal(r.underPressure,true);
    assert.equal(r.due,since>=150);
  }
  for(let t=1000;t<1900;t+=20)frame(t);
  assert.equal(frame(1900).underPressure,false);
  assert.equal(frame(6000).underPressure,true,'the main view gets the first frames after a long stall');
});

test('two missed refreshes do not consume the following 800 ms of otherwise healthy preview slots',()=>{
  const cadence=new FrameCadence(25);
  let last=0,draws=0;
  for(let k=0;k<320;k++){
    if(k===129 || k===132)continue;
    const t=k*31.25;
    if(cadence.due(t,{elapsedMs:3,drawMs:2,underPressure:cadence.underPressure(t),sinceMs:t-last})){
      if(k>133)assert.ok(t-last<100,'throttle should release on primary recovery');
      last=t;draws++;
    }
  }
  assert.ok(draws>=246 && draws<=251, String(draws));
});
