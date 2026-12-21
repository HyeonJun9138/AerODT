// The aircraft is drawn by the flight's own clock, so reports that arrive unevenly still give even
// motion (user_application/web/domains/drone/flight_timeline.js), and the studio and the scene use it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FlightTimeline, TIMELINE} from '../../../../user_application/web/domains/drone/flight_timeline.js';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
// A flight going north at `speed` m/s, turning `turn` degrees a second, reported every `step` s.
const report = (time, {speed = 10, turn = 0, heading = 0, extra = {}} = {}) => ({time_s: time, north_m: speed * time, east_m: 0, altitude_m: 20,
  north_mps: speed, east_mps: 0, climb_mps: 0, heading_deg: (heading + turn * time + 3600) % 360, pitch_deg: 0, roll_deg: 0, gimbal_deg: -12,
  grounded: false, paused: false, phase: 'flying', mission: {index: 0}, ...extra});
// Reports sent every 47 ms that arrive `late(k)` ms after they were sent; frames every `frameMs`.
function fly({seconds = 4, step = .047, late = () => 0, frameMs = 1000 / 60, options} = {}) {
  const timeline = new FlightTimeline(), arrivals = [];
  for (let k = 0; k * step < seconds; k++) arrivals.push({at: 1000 + k * step * 1000 + late(k), state: report(k * step, options)});
  // One connection: a report held up holds up the ones behind it, none overtakes.
  for (let k = 1; k < arrivals.length; k++) arrivals[k].at = Math.max(arrivals[k].at, arrivals[k - 1].at + .01);
  const frames = [];
  let next = 0;
  for (let now = 1000; now < 1000 + seconds * 1000; now += frameMs) {
    while (next < arrivals.length && arrivals[next].at <= now) {timeline.push(arrivals[next].state, arrivals[next].at); next++;}
    const pose = timeline.sample(now);
    if (pose) frames.push({now, north: pose.north_m, heading: pose.heading_deg});
  }
  return {timeline, frames};
}
// Each frame's step as a share of what the true speed covers in a frame, once the flight is under way.
const steps = (frames, speed = 10, frameMs = 1000 / 60) => frames.slice(30).map((f, i, all) => i ? (f.north - all[i - 1].north) / (speed * frameMs / 1000) : null).filter(v => v !== null);

test('accelerated poses follow delivered fixed steps and return to wall time without rewinding',()=>{
  const clock=new FlightTimeline();let time=0,wall=60000,last=0;
  for(const [requested,delivered] of [[1,1],[8,8],[8,4],[4,4],[1,1]]){
    for(let i=0;i<80;i++){
      time+=.04*delivered;wall+=40;
      clock.push(report(time,{extra:{playback_requested:requested}}),wall);
      for(const delta of [0,16,32]){
        const north=clock.sample(wall+delta).north_m;
        assert.ok(north>=last-1e-9);last=north;
      }
    }
    assert.ok(Math.abs(clock.rate-delivered)<.01);
    assert.ok(Math.abs(time*10-last)<delivered);
  }
  const paused=report(time,{extra:{paused:true,playback_requested:8}});
  clock.push(paused,wall+40);assert.equal(clock.sample(wall+500),paused);
});

test('nothing to draw before the first report, and the first report as it is', () => {
  const timeline = new FlightTimeline();
  assert.equal(timeline.sample(1000), null);
  const first = report(0);
  timeline.push(first, 1000);
  assert.equal(timeline.sample(1005), first);
  timeline.push(null, 1010); timeline.push({north_m: 1}, 1010); timeline.push(report(.05), NaN);
  assert.equal(timeline.reports.length, 1, 'a report without its time, or without a time of arrival, is not kept');
});

test('the first accelerated packets pace the display from delivered steps under load',()=>{
  const clock=new FlightTimeline();
  const frames=[];
  for(let i=0;i<14;i++){
    clock.push(report(.08*i,{extra:{playback_requested:8}}),i*40);
    frames.push(clock.sample(i*40).north_m);
  }
  assert.ok(Math.abs(clock.rate-2)<.01);
  assert.ok(Math.abs(clock.measuredRate-2)<.01);
  assert.ok(frames.at(-1)<=.08*13*10);
  assert.ok(frames.every((v,i)=>!i||v>=frames[i-1]));
});

test('reports that arrive evenly are drawn as an even flight a fixed while behind', () => {
  const {frames} = fly();
  const share = steps(frames);
  assert.ok(share.length > 150);
  for (const value of share) assert.ok(Math.abs(value - 1) < .02, `every frame moves its true step (${value})`);
  // Behind the newest report by the delay: at 3 s of page time the flight is drawn where it was 55 ms before.
  const at = frames.find(f => f.now >= 4000 - 1);
  assert.ok(Math.abs(at.north - 10 * ((at.now - 1000) / 1000 - TIMELINE.delayS)) < .02);
});

test('reports that arrive 36 to 58 ms apart are drawn just as evenly: no standing still, no jumping', () => {
  // The spread measured in the studio: each report up to 11 ms early or late.
  let seed = 7; const random = () => {seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648;};
  const {frames} = fly({seconds: 8, late: () => 11 + (random() * 2 - 1) * 11});
  const share = steps(frames);
  const still = share.filter(v => v < .25).length, jumps = share.filter(v => v > 1.75).length;
  assert.equal(still, 0, 'the aircraft never stands still in the air');
  assert.equal(jumps, 0, 'and never jumps');
  const rough = Math.sqrt(share.reduce((sum, v) => sum + (v - 1) ** 2, 0) / share.length);
  assert.ok(rough < .06, `steps within a few per cent of the true one (${rough})`);
  // The old way, for the same arrivals: slide to each report over 48 ms from when it arrives.
  seed = 7;
  const arrivals = []; for (let k = 0; k * .047 < 8; k++) arrivals.push({at: 1000 + k * 47 + 11 + (random() * 2 - 1) * 11, north: 10 * k * .047});
  const old = []; let i = 0, previous = null, current = null, received = 0;
  for (let now = 1000; now < 9000; now += 1000 / 60) {
    while (i < arrivals.length && arrivals[i].at <= now) {previous = current; current = arrivals[i]; received = arrivals[i].at; i++;}
    if (current) old.push({now, north: previous ? previous.north + (current.north - previous.north) * Math.min(1, (now - received) / 48) : current.north});
  }
  const before = steps(old), roughBefore = Math.sqrt(before.reduce((sum, v) => sum + (v - 1) ** 2, 0) / before.length);
  assert.ok(roughBefore > rough * 4, `which was several times rougher for the same arrivals (${roughBefore} against ${rough})`);
  assert.ok(Math.min(...before) < .5 && Math.max(...before) > 1.5, 'short steps and long ones');
});

test('a report later than the delay is covered for by carrying on, and met without a jump', () => {
  // The 40th report is 60 ms late: its moment has come before it has.
  const {frames} = fly({late: k => k === 40 ? 60 : 0});
  const share = steps(frames);
  assert.ok(Math.min(...share) > .9 && Math.max(...share) < 1.1, `even through the gap (${Math.min(...share)} to ${Math.max(...share)})`);
  // But not for ever: with no more reports the aircraft stops an eighth of a second on.
  const timeline = new FlightTimeline();
  timeline.push(report(0), 1000); timeline.push(report(.047), 1047);
  const far = timeline.sample(1047 + 2000);
  assert.ok(Math.abs(far.north_m - (10 * .047 + 10 * TIMELINE.aheadS)) < 1e-9);
  assert.equal(far.phase, 'flying');
});

test('a turn is carried on and drawn the short way round through north', () => {
  const {frames} = fly({options: {turn: 40, heading: 340}});
  for (let k = 31; k < frames.length; k++) {
    const turned = ((frames[k].heading - frames[k - 1].heading + 540) % 360) - 180;
    assert.ok(turned > .5 && turned < .85, `40 degrees a second, a frame at a time (${turned})`);
  }
  const timeline = new FlightTimeline();
  timeline.push(report(0, {turn: 40, heading: 350}), 1000); timeline.push(report(.05, {turn: 40, heading: 350}), 1050);
  const on = timeline.sample(1050 + 55 + 100);
  assert.ok(Math.abs(((on.heading_deg - (350 + 40 * .15) + 540) % 360) - 180) < 1e-6, 'carried on at the turn it was making');
});

test('a paused flight is drawn as reported, and takes up again without a jump', () => {
  const timeline = new FlightTimeline();
  for (let k = 0; k <= 10; k++) timeline.push(report(k * .047), 1000 + k * 47);
  const paused = report(10 * .047, {extra: {paused: true}});
  for (let k = 11; k <= 40; k++) timeline.push(paused, 1000 + k * 47);
  assert.equal(timeline.sample(1000 + 40 * 47 + 5), paused);
  assert.equal(timeline.sample(1000 + 40 * 47 + 500), paused, 'however long it stays paused');
  // Pausing itself is no jump either: what was still on its way to the screen is drawn out first.
  const stopping = new FlightTimeline();
  for (let k = 0; k <= 10; k++) stopping.push(report(k * .047), 1000 + k * 47);
  const justBefore = stopping.sample(1000 + 10 * 47 + 10).north_m;
  stopping.push(paused, 1000 + 11 * 47);
  const justAfter = stopping.sample(1000 + 11 * 47 + 1).north_m;
  assert.ok(justAfter >= justBefore && justAfter < paused.north_m, `still arriving (${justBefore}, ${justAfter}, ${paused.north_m})`);
  assert.equal(stopping.sample(1000 + 11 * 47 + 200).north_m, paused.north_m);
  // Running again from where it stopped, 1.4 s of page time later.
  let last = paused.north_m;
  for (let k = 41; k <= 60; k++) {
    timeline.push(report((k - 30) * .047), 1000 + k * 47);
    for (const now of [1000 + k * 47 + 1, 1000 + k * 47 + 17, 1000 + k * 47 + 33]) {
      const north = timeline.sample(now).north_m;
      assert.ok(north >= last - 1e-9 && north - last < .5, `never back, never a leap (${last} to ${north})`);
      last = north;
    }
  }
});

test('a stopped or struck aircraft does not coast, a rolling one does', () => {
  const coast = extra => {const timeline = new FlightTimeline(); timeline.push(report(0, {extra}), 1000); timeline.push(report(.047, {extra}), 1047);
    return timeline.sample(1047 + 150).north_m - 10 * .047;};
  assert.equal(coast({phase: 'collision'}), 0);
  assert.equal(coast({paused: true}), 0);
  assert.ok(coast({grounded: true, phase: 'takeoff_roll'}) > .5, 'along the runway it is still moving');
});

test('another flight or another place starts the timeline afresh', () => {
  const timeline = new FlightTimeline();
  for (let k = 0; k <= 10; k++) timeline.push(report(k * .047), 1000 + k * 47);
  timeline.push(report(0), 2000);
  assert.equal(timeline.reports.length, 1, 'the clock went back: a new flight');
  assert.equal(timeline.sample(2001).north_m, 0);
  timeline.push(report(.047), 2047);
  timeline.push({...report(.094), north_m: 500}, 2094);
  assert.equal(timeline.reports.length, 1, 'half a kilometre in one report is not flown');
  timeline.reset();
  assert.equal(timeline.sample(3000), null);
});

test('only the last second or so of the flight is kept', () => {
  const timeline = new FlightTimeline();
  for (let k = 0; k < 400; k++) timeline.push(report(k * .047), 1000 + k * 47);
  assert.ok(timeline.reports.length <= Math.ceil(TIMELINE.keepS / .047) + 2);
});

test('the clocks are matched to the reports that arrive soonest, quickly, and let go of slowly', () => {
  const timeline = new FlightTimeline();
  // Every report 30 ms late, then they start arriving on time.
  for (let k = 0; k < 20; k++) timeline.push(report(k * .047), 1000 + k * 47 + 30);
  const late = timeline.lead;
  for (let k = 20; k < 24; k++) timeline.push(report(k * .047), 1000 + k * 47);
  assert.ok(timeline.lead - late > .025, 'followed within a few reports');
  const soon = timeline.lead;
  for (let k = 24; k < 28; k++) timeline.push(report(k * .047), 1000 + k * 47 + 30);
  assert.ok(soon - timeline.lead < .003, 'a few late ones do not drag it back');
});

// 2026-11-30 user report: the flight hitches whenever a new area of photo buildings comes in. Seen from
// another computer the reports share the line with the map's tiles, and come in bunches behind them.
test('reports held up by a full line cost a moment of slower flight, never a stop and a jump', () => {
  // Every 3 s the line is full for 300 ms: the reports sent meanwhile all come when it clears.
  const held = k => {const sent = k * 47, into = sent % 3000; return sent > 2000 && into < 300 ? 300 - into : 0;};
  const {timeline, frames} = fly({seconds: 14, late: held});
  const share = steps(frames);
  assert.equal(share.filter(v => v < .25).length, 0, 'the aircraft never stands still');
  assert.equal(share.filter(v => v > 1.75).length, 0, 'and never leaps');
  assert.ok(Math.min(...share) > TIMELINE.slowest - .02 && Math.max(...share) < TIMELINE.fastest + .02,
    `no slower or faster than the clock is let run (${Math.min(...share)} to ${Math.max(...share)})`);
  for (let k = 1; k < frames.length; k++) assert.ok(frames[k].north >= frames[k - 1].north, 'never back');
  // It has fallen behind by what the hold-ups ask for, and no further than it is let.
  assert.ok(timeline.delay > .2 && timeline.delay <= TIMELINE.maxDelayS, `behind by the hold-up (${timeline.delay})`);
  // Once it is that far behind, the next hold-up of the same length is not seen at all.
  const settled = steps(frames.filter(f => f.now > 1000 + 7000));
  assert.ok(Math.min(...settled) > .9 && Math.max(...settled) < TIMELINE.fastest + .02, `drawn evenly through later hold-ups (${Math.min(...settled)})`);
  // As it was (a fixed 55 ms and no pacing), the same arrivals: stops and leaps.
  const before = new FlightTimeline(Object.freeze({...TIMELINE, aheadS: .125, maxDelayS: TIMELINE.delayS, slowest: 0, fastest: Infinity, easeS: 1e-9, snapS: Infinity}));
  const old = []; let k = 0;
  const arrivals = []; for (let i = 0; i * .047 < 14; i++) arrivals.push({at: 1000 + i * 47 + held(i), state: report(i * .047)});
  for (let i = 1; i < arrivals.length; i++) arrivals[i].at = Math.max(arrivals[i].at, arrivals[i - 1].at + .01);
  for (let now = 1000; now < 15000; now += 1000 / 60) {
    while (k < arrivals.length && arrivals[k].at <= now) {before.push(arrivals[k].state, arrivals[k].at); k++;}
    const pose = before.sample(now); if (pose) old.push({now, north: pose.north_m});
  }
  const was = steps(old);
  assert.ok(was.filter(v => v < .25).length > 20 && was.filter(v => v > 1.75).length >= 4, 'which stood still and leapt before');
});

test('on a clear line the picture stays 55 ms behind, and comes back to that when a full line clears', () => {
  const clear = fly({seconds: 6});
  assert.equal(clear.timeline.delay, TIMELINE.delayS);
  // One report 60 ms late is left to carrying on: the picture does not fall behind for it.
  assert.equal(fly({late: k => k === 40 ? 60 : 0}).timeline.delay, TIMELINE.delayS);
  // Held up for the first seconds only, then clear for a minute and a half.
  const {timeline, frames} = fly({seconds: 95, late: k => k * 47 < 4000 && (k * 47) % 1000 < 250 ? 250 - (k * 47) % 1000 : 0});
  assert.ok(Math.abs(timeline.delay - TIMELINE.delayS) < .004, `back to the usual distance (${timeline.delay})`);
  const share = steps(frames.filter(f => f.now > 6000));
  assert.ok(Math.min(...share) > .97 && Math.max(...share) < TIMELINE.fastest + .02, 'coming back is not seen');
  // The furthest it falls behind is bounded, however late the reports.
  const worst = fly({seconds: 12, late: k => (k * 47) % 4000 < 2500 ? 2500 - (k * 47) % 4000 : 0});
  assert.ok(worst.timeline.delay <= TIMELINE.maxDelayS);
  assert.ok(TIMELINE.keepS > TIMELINE.maxDelayS + TIMELINE.aheadS, 'what is kept reaches back as far as the picture can fall behind');
});

test('a single burst clears promptly even when two controllers and the renderer are busy',()=>{
  for (const hz of [20,32,60,120]) {
    // Drop deliveries for 560 ms at 2 s, then deliver the original reports in order.
    const late=k=>k>=50 && k<64 ? (64-k)*40 : 0;
    const {frames,timeline}=fly({seconds:9,step:.04,late,frameMs:1000/hz});
    const behind=at=>{
      const f=frames.find(f=>f.now>=1000+at);
      return (f.now-1000)/1000-f.north/10;
    };
    assert.ok(behind(4200)<.26, 'hitch is not retained as half a second of stick delay');
    assert.ok(behind(6500)<.07,'the clear connection is back at the ordinary delay');
    assert.equal(timeline.delay,TIMELINE.delayS);
    const pace=steps(frames,10,1000/hz);
    assert.ok(Math.min(...pace)>=-1e-8 && Math.max(...pace)<=TIMELINE.fastest+.001);
  }
});

test('a slow link can release a much larger one-off gap even when updates stay batched', () => {
  for (const hz of [20,32,60,120]) {
    const late = k => k < 30 ? 0 : Math.max(1740, Math.ceil(k/4)*160) - k*40;
    const {timeline,frames} = fly({step:.04,seconds:10,late,frameMs:1000/hz});
    assert.ok(timeline.delay < .15, '160 ms deliveries do not hold the original outage');
    const after = frames.filter(f=>f.now>=6000);
    assert.ok(after.every(f=>(f.now-1000)/1000 - f.north/10 < .16));
  }
});

test('when reports stop the last fraction of a second eases to the existing hard limit', () => {
  const timeline = new FlightTimeline();
  for (let i=0;i<=25;i++) {
    timeline.push(report(i*.04),1000+i*40);
    timeline.sample(1000+i*40);
  }
  const limit=1+TIMELINE.aheadS;
  const approach=[];
  for(let now=2020;now<=2600;now+=20) approach.push(timeline.sample(now).north_m/10);
  assert.ok(approach.every((t,i)=>t<=limit && (!i || t>approach[i-1])));
  assert.ok(limit - approach.at(-1) < .003);
  assert.ok(timeline.sample(6000).north_m/10 <= limit);
});

test('brief late deliveries recover without carrying the old reserve through a pause or speed switch',()=>{
  for(const paused of [true,false]){
    const line=new FlightTimeline();
    for(let i=0;i<=25;i++)line.push(report(i*.04),1000+i*40);
    for(let at=2000;at<=2280;at+=20)line.sample(at);
    assert.ok(line.delay>.15);
    if(paused)line.push(report(1,{extra:{paused:true}}),2300);
    line.push(report(1.32,{extra:{playback_requested:paused?1:4}}),2320);
    assert.equal(line.delay,TIMELINE.delayS);
    assert.equal(line.age,null);
  }
  const {timeline}=fly({step:.04,seconds:5,late:k=>k===50?170:0});
  assert.equal(timeline.delay,TIMELINE.delayS);
});

test('the studio draws the flight from the timeline', () => {
  const studio = read('user_application/web/domains/drone/drone_studio.js');
  assert.match(studio, /import \{FlightTimeline\} from '\.\/flight_timeline\.js';/);
  assert.match(studio, /this\.timeline = new FlightTimeline\(\);/);
  assert.match(studio, /this\.received = this\.window\.performance\.now\(\);\s+this\.timeline\.push\(this\.state, this\.received\);/);
  assert.match(studio, /if \(this\.state\) return this\.timeline\.sample\(time\) \?\? this\.state;/);
  assert.match(studio, /this\.runId = packet\.run_id;\s+this\.timeline\.reset\(\);/, 'a new flight starts afresh');
  assert.match(studio, /this\.socket = this\.state = this\.previousState = null;\s+this\.timeline\.reset\(\);/);
  assert.doesNotMatch(studio, /\(time - this\.received\) \/ 48/, 'no sliding over a fixed 48 ms from arrival');
});

test('the onboard camera is drawn every frame as the main picture, and arriving buildings are finished a little a frame', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  // (As the small monitor it is drawn on whole frames of the display: frame_cadence.test.mjs.)
  assert.match(scene, /\(this\.feedAt === null \|\| this\.view === 'fpv' \|\| monitorDue\)/);
  assert.match(scene, /import \{budgetTileProcessing\} from '\/visualization\/tile_processing_budget\.js';/);
  assert.match(scene, /budgetTileProcessing\(C\);\s+this\.map = this\.createViewer\(map, credits, false\);/);
  // One read of the depth a look, turn about.
  assert.match(scene, /if \(kept\.turn\+\+ % 2 === 0\) \{\s+const here = scene\.pickPosition\(at\);/);
  assert.equal(scene.match(/scene\.pickPosition\(/g).length, 2, 'two places read, never both in one look');
});
