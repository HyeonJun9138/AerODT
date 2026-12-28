import test from 'node:test';
import assert from 'node:assert/strict';
import {FrameTiming,SteadyFrames} from '../../../visualization/web/frame_timing.js';
test('long draws distinguish the interval outside Cesium from the new render and stay bounded',()=>{
 const t=new FrameTiming();
 t.complete(90,95,100,31.25,3);
 t.complete(171.5,174,183.8,31.25,0);
 assert.equal(t.slowFrames.length,1);
 const gap=t.slowFrames[0];
 assert.equal(gap.atMs,183.8);
 assert.equal(gap.intervalMs,83.8);
 assert.equal(gap.betweenFramesMs,71.5);
 assert.equal(gap.setupMs,2.5);
 assert.equal(gap.drawMs,9.8);
 assert.equal(gap.periodMs,31.25);
 assert.equal(gap.pendingTiles,0);
 t.complete(201,203,215,31.25,0);
 assert.equal(t.slowFrames.length,1);
 for(let i=0;i<100;i++){const t0=230+i*70;t.complete(t0,t0+6,t0+57,16.67,i);}
 assert.equal(t.slowFrames.length,32);
 assert.equal(t.slowFrames[31].drawMs,51);
 assert.equal(t.slowFrames[31].pendingTiles,99);
 assert.equal(t.summary().samples,0,'does not feed diagnostics back into the frame budget');
});
test('a pause, hidden tab or an unmatched render does not create a spurious long frame',()=>{
 const t=new FrameTiming();
 t.complete(0,5,10,undefined,0);
 t.breakContinuity();
 t.complete(6500,6504,6510,undefined,0);
 t.complete(6500,6504,6910,undefined,0);
 t.complete(6990,6995,7000,undefined,0);
 assert.deepEqual(t.slowFrames,[]);
 t.complete(7040,7045,7050,undefined,0);
 assert.equal(t.slowFrames[0].intervalMs,50);
});

test('frame telemetry measures rolling frame interval and excludes first sample',()=>{
 const timing=new FrameTiming();timing.record(0);
 for(let i=1;i<=60;i++)timing.record(i*1000/60);
 const stats=timing.summary();assert.ok(Math.abs(stats.fps-60)<.001);assert.ok(Math.abs(stats.frameMs-1000/60)<.001);
 assert.ok(stats.p95Ms<17);assert.equal(stats.samples,60);
});
test('median used for adaptive LOD is not skewed by a single browser scheduling pause',()=>{
 const t=new FrameTiming();t.record(0);
 for(let i=1;i<60;i++)t.record(i*20);
 t.record(2180);const s=t.summary();assert.equal(s.p50Ms,20);assert.ok(s.frameMs>35);
});
test('per-frame consumers share one bounded-cadence percentile calculation',()=>{
 const t=new FrameTiming();t.record(0);t.record(16);const first=t.summary();
 for(let now=32;now<200;now+=16){t.record(now);assert.equal(t.summary(),first);}
 t.record(240);assert.notEqual(t.summary(),first);assert.equal(t.summary().samples,13);
});
test('navigation load signal responds to recent frames and ignores a background gap',()=>{
 const t=new FrameTiming();let now=0;t.record(now);
 for(let i=0;i<120;i++){now+=16;t.record(now);}
 for(let i=0;i<6;i++){now+=33;t.record(now);}
 assert.ok(t.recentMs>29);assert.equal(t.summary().p50Ms,16);
 const recent=t.recentMs;t.record(now+1000);assert.equal(t.recentMs,recent);
});
test('the last interval is given as it was, next to the smoothed one',()=>{
 const t=new FrameTiming();t.record(100);assert.equal(t.lastMs,0,'no frame before it');
 t.record(133);assert.equal(t.lastMs,33);t.record(183);assert.equal(t.lastMs,50);
 assert.ok(t.recentMs<50);
});
test('steady frames give the cost between two refresh counts and leave out the odd long one',()=>{
 const middle=list=>{const s=new SteadyFrames();for(const ms of list)s.add(ms);return s.middle();};
 const mix=share=>Array.from({length:20},(_,i)=>i<20*share?50:34);
 assert.equal(middle(mix(0)),34);assert.equal(middle(mix(1)),50);
 assert.ok(middle(mix(.4))>middle(mix(.3))&&middle(mix(.5))>middle(mix(.4)),'where a median jumps from one to the other');
 assert.equal(middle([...Array(17).fill(40),300,400,500]),40,'three stalls in twenty are not the cost of a frame');
 const s=new SteadyFrames(10);assert.ok(Number.isNaN(s.middle()));
 for(const ms of [0,-3,NaN,1000,4000])s.add(ms);
 assert.equal(s.count,0,'a pause or a first frame is no interval');
 for(let i=0;i<25;i++)s.add(i<15?80:40);
 assert.equal(s.count,10);assert.equal(s.middle(),40,'the newest frames only');
 s.clear();assert.equal(s.count,0);
});
