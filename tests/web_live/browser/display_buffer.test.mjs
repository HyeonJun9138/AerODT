import test from 'node:test';
import assert from 'node:assert/strict';
import {DisplaySamples} from '../../../visualization/web/display_samples.js';

// Truth: x = 100 m/s * t. Wall clock is ms; state time is seconds.
const sample=(t,changes={})=>({entity_id:'a',kind:'aircraft',quality:'valid',continuity_id:0,orientation_source:'ground_track',heading_deg:90,position_ecef_m:[100*t,0,0],...changes});
const snapshot=(sequence,t,entities=[sample(t)])=>({sequence,state_time:t,entities});

// Replays arrivals with jitter and renders at 100 ms between them.
function replay({count=16,gap=2.5,lag=k=>k%2?4400:3000,stepMs=100,samples=new DisplaySamples(),entities=t=>[sample(t)],from=6}={}) {
  const frames=[];const arrivals=Array.from({length:count},(_,k)=>({k,t:k*gap,at:k*gap*1000+lag(k)})).sort((a,b)=>a.at-b.at);
  let now=arrivals[0].at,index=0;const position=[0,0,0];
  while(index<arrivals.length) {
    while(index<arrivals.length && arrivals[index].at<=now){const a=arrivals[index++];samples.replace(snapshot(a.k+1,a.t,entities(a.t)),a.at);}
    if(samples.position('a',now,position))frames.push({now,x:position[0],delay:samples.delaySeconds(now),warm:index>from});
    now+=stepMs;
  }
  return {samples,frames};
}
const deltas=frames=>frames.slice(1).map((f,i)=>f.x-frames[i].x);

test('the watch follows recorded height and reverse taxi between local snapshots without pulsing at each tick',()=>{
  const samples=new DisplaySamples();
  for(let k=0;k<=10;k++){
    const t=k*.08;
    samples.replace({...snapshot(k+1,t,[sample(t,{kind:'uam',source:'scenario',monitor_replay:true,
      position_ecef_m:[-t*1.5,0,120-t*2],velocity_ecef_mps:[1.5,0,0]})]),clock_rate:1},t*1000);
  }
  for(let j=0;j<=80;j++){
    const t=j*.01,[x,y,z]=samples.positionAt('a',t);
    assert.ok(Math.abs(z-(120-2*t))<1e-8 && Math.abs(x+1.5*t)<1e-8 && y===0,`pulse at ${t}s, ${x},${z}`);
  }
});

test('10x simulation remains continuous between packets, with no 2x catch-up ceiling',()=>{
  const samples=new DisplaySamples();const frames=[];
  for(let now=0;now<=8000;now+=20){
    if(now%100===0)samples.replace({...snapshot(now/100+1,now/100),clock_rate:10},now);
    const p=samples.position('a',now);
    if(now>2000)frames.push({x:p[0]});
  }
  const d=deltas(frames);
  assert.ok(d.every(v=>v>19.9 && v<20.1),'100 m/s at 10x advances 20 m each 20 ms frame');
  assert.equal(samples.breaks,0);
  samples.replace({...snapshot(99,110),clock_rate:10},11000);
  assert.equal(samples.breaks,0,'30 simulated seconds is only 3 wall seconds, not a restart');
});

test('speed changes and pause preserve position continuity and never extrapolate',()=>{
  const samples=new DisplaySamples();let t=0,last=-Infinity,lastClock=-Infinity;
  for(let now=0;now<=12000;now+=20){
    const rate=now<3000?1:now<7000?10:now<9000?0:2;
    if(now%100===0){t+=rate*.1;samples.replace({...snapshot(now+1,t,[sample(t,{source:'scenario'})]),clock_rate:rate},now);}
    const p=samples.position('a',now)[0];
    assert.ok(p>=last-1e-8 && p<=t*100+1e-8);last=p;
    const clock=samples.clockTime(now);assert.ok(clock>=lastClock && clock<=t+1e-8);lastClock=clock;
  }
  assert.equal(samples.breaks,0);
});

test('irregular arrivals are absorbed: no holds, no jumps, bounded delay',()=>{
  const {frames}=replay();const warm=frames.filter(f=>f.warm);const d=deltas(warm);
  assert.ok(warm.length>40);
  assert.ok(d.every(v=>v>0),'displayed position keeps advancing between late messages');
  assert.ok(Math.max(...d)<=10*1.6 && Math.min(...d)>=10*.4,'per-frame motion stays near the 10 m truth');
  assert.ok(warm.every(f=>f.delay>=0 && f.delay<=5.5),'display delay is bounded');
});
test('display never extrapolates past the newest sample',()=>{
  const samples=new DisplaySamples();samples.replace(snapshot(1,0),3000);samples.replace(snapshot(2,2.5),5500);
  assert.deepEqual(samples.position('a',5500+60000),[250,0,0]);
  assert.deepEqual(samples.positionAt('a',10),[250,0,0]);assert.deepEqual(samples.positionAt('a',-5),[0,0,0]);
  assert.deepEqual(samples.positionAt('a',1.25),[125,0,0]);
});
test('a late message holds briefly, then the grown buffer resumes motion without a jump or reversal',()=>{
  const {frames,samples}=replay({lag:k=>k===8?7000:3000});const d=deltas(frames.filter(f=>f.warm));
  assert.ok(d.every(v=>v>=0),'never reverses');assert.ok(d.some(v=>v<1),'the late sample causes a short hold');
  assert.ok(Math.max(...d)<=10*2.05,'resuming never sweeps faster than the bounded catch-up rate');
  assert.ok(d.slice(-10).every(v=>v>5),'motion resumes at real speed');
  assert.ok(samples.bufferMs>2750 && samples.bufferMs<=5000,'the buffer grew to cover the observed jitter within its cap');
});
test('duplicate, older and equal-time snapshots are rejected',()=>{
  const samples=new DisplaySamples();
  assert.equal(samples.replace(snapshot(5,10),0),true);
  assert.equal(samples.replace(snapshot(5,10),100),false);
  assert.equal(samples.replace(snapshot(4,9),200),false);
  assert.equal(samples.replace(snapshot(6,9.5),300),false);
  assert.equal(samples.replace(snapshot(1,20),400),true,'newer server epoch restarts the sequence');
});
test('a long break resynchronizes instead of sweeping across minutes',()=>{
  const samples=new DisplaySamples();
  for(let k=0;k<4;k++)samples.replace(snapshot(k+1,k*2.5),k*2500+3000);
  samples.replace(snapshot(5,600),603000);
  assert.deepEqual(samples.position('a',603001),[60000,0,0]);
  assert.equal(samples.entries.get('a').count,1,'old samples are discarded at a break');
  assert.ok(samples.delaySeconds(603001)<=5.5);
});
test('continuity changes and discontinuities reset the ring immediately',()=>{
  const samples=new DisplaySamples();samples.replace(snapshot(1,0),3000);samples.replace(snapshot(2,2.5),5500);
  samples.replace(snapshot(3,5,[sample(5,{position_ecef_m:[90000,0,0],continuity_id:1})]),8000);
  assert.deepEqual(samples.position('a',8000),[90000,0,0]);
  samples.replace(snapshot(4,7.5,[sample(7.5,{position_ecef_m:[1,0,0],continuity_id:1,discontinuity:true})]),10500);
  assert.deepEqual(samples.position('a',10500),[1,0,0]);assert.equal(samples.entries.get('a').count,1);
});
test('heading interpolates across north the short way and only for ground-track sources',()=>{
  const samples=new DisplaySamples();
  samples.replace(snapshot(1,0,[sample(0,{heading_deg:350})]),3000);samples.replace(snapshot(2,2.5,[sample(2.5,{heading_deg:10})]),5500);
  assert.ok(Math.abs(samples.headingAt('a',1.25))<1e-9);assert.equal(samples.headingAt('a',0),350);assert.equal(samples.headingAt('a',2.5),10);
  assert.ok(Math.abs(samples.headingAt('a',0.625)-355)<1e-9);
  samples.replace(snapshot(3,5,[sample(5,{heading_deg:10,orientation_source:'unavailable'})]),8000);
  assert.ok(Number.isNaN(samples.headingAt('a',5)));
  samples.replace(snapshot(4,7.5,[sample(7.5,{heading_deg:null})]),10500);
  assert.ok(Number.isNaN(samples.headingAt('a',7.5)));
});
test('stale frozen samples are interpolated like any other rather than popping',()=>{
  const samples=new DisplaySamples();
  samples.replace(snapshot(1,0),3000);samples.replace(snapshot(2,2.5,[sample(2.5,{quality:'stale',position_ecef_m:[250,0,0]})]),5500);
  samples.replace(snapshot(3,5,[sample(5,{quality:'stale',position_ecef_m:[250,0,0]})]),8000);
  assert.deepEqual(samples.positionAt('a',1.25),[125,0,0]);assert.deepEqual(samples.positionAt('a',3.75),[250,0,0]);
});
test('sample rings are bounded, reused and never mutate snapshot arrays',()=>{
  const samples=new DisplaySamples();const first=sample(0);samples.replace(snapshot(1,0,[first]),3000);const entry=samples.entries.get('a');
  for(let k=1;k<40;k++)samples.replace(snapshot(k+1,k*2.5,[sample(k*2.5)]),k*2500+3000);
  assert.equal(samples.entries.get('a'),entry);assert.ok(entry.count<=samples.capacity);assert.deepEqual(first.position_ecef_m,[0,0,0]);
  const out=[0,0,0];assert.equal(samples.position('a',100000,out),out);
});
test('display delay tracks slower and faster transport without accumulating',()=>{
  const lag=k=>k<12?3000:k<24?6000:3000;const {frames}=replay({count:40,lag});
  const warm=frames.filter(f=>f.warm);
  assert.ok(warm.every(f=>f.delay<=5.5),'delay bounded even while transport is slow');
  assert.ok(warm.slice(-5).every(f=>f.delay<=4),'delay shrinks after transport recovers');
  const d=deltas(warm);
  assert.ok(d.every(v=>v>=0),'no backward motion while the clock adapts');
  assert.ok(Math.max(...d)<=10*2.05,'recovered time is caught up at most at twice real speed');
  assert.ok(d.some(v=>v>10*1.5),'the display does catch up instead of keeping the extra delay');
});
test('absent entities are removed and entities re-added start a fresh ring',()=>{
  const samples=new DisplaySamples();samples.replace(snapshot(1,0),3000);samples.replace(snapshot(2,2.5,[]),5500);
  assert.equal(samples.entries.size,0);assert.equal(samples.position('a',6000),null);
  samples.replace(snapshot(3,5),8000);assert.deepEqual(samples.position('a',8000),[500,0,0]);
});

test('10 Hz native UAM display uses a small adaptive buffer, including accelerated playback',()=>{
  for(const rate of [1,10]){
    const samples=new DisplaySamples();let last=-Infinity;const delays=[];
    for(let now=0;now<5000;now+=20){
      const t=now/1000*rate;
      if(now%100===0)samples.replace({...snapshot(now+1,t,[sample(t,{kind:'uam',source:'scenario',
        velocity_ecef_mps:[100,0,0]})]),clock_rate:rate},now);
      const x=samples.position('a',now)[0];
      assert.ok(x>=last && x<=samples.stateTime*100+1e-6);last=x;
      if(now>2000)delays.push(now/1000-x/100/rate);
    }
    assert.ok(Math.max(...delays)<.18,'stable native transport should not impose half a second of delay');
    assert.ok(Math.min(...delays)>.1,'still enough history to interpolate between real states');
  }
});

test('native velocity interpolation reconstructs acceleration and clamps corrupt slopes',()=>{
  const samples=new DisplaySamples();
  const native=(t,x,v)=>sample(t,{kind:'uam',source:'scenario',position_ecef_m:[x,0,0],velocity_ecef_mps:[v,0,0]});
  samples.replace(snapshot(1,0,[native(0,0,0)]),0);
  samples.replace(snapshot(2,1,[native(1,1,2)]),1000);
  assert.ok(Math.abs(samples.positionAt('a',.5)[0]-.25)<1e-8,'reconstructs x=t² between measured endpoints');
  samples.replace(snapshot(3,2,[native(2,2,10000)]),2000);
  for(let t=1;t<=2;t+=.01)assert.ok(samples.positionAt('a',t)[0]>=1 && samples.positionAt('a',t)[0]<=2);
  assert.deepEqual(samples.positionAt('a',500),[2,0,0]);
});

test('background aircraft interpolate their own 1 Hz states inside a 10 Hz Physical stream',()=>{
  const samples=new DisplaySamples();const frames=[];
  for(let now=0;now<=14000;now+=20){
    if(now%100===0){
      const own=Math.floor(now/1000);
      samples.replace(snapshot(now+1,now/1000,[sample(own,{source:'opensky',state_time:own})]),now);
    }
    const x=samples.position('a',now)[0];
    if(now>6000)frames.push({x});
  }
  const d=deltas(frames);
  assert.ok(d.every(v=>v>1.99 && v<2.01),'100 m/s advances 2 m every frame, not hold/burst');
  assert.equal(samples.entries.get('a').time(0),14);
  assert.equal(samples.entries.get('a').time(1),13,'repeated packets do not evict useful history');
  assert.equal(samples.position('a',100000)[0],1400,'no extrapolation during source outage');
});

test('background timing is independent from fast Physical and other source clocks',()=>{
  const samples=new DisplaySamples();const frames=[];
  for(let now=0;now<=12000;now+=20){
    if(now%100===0){
      const own=Math.floor(now/1000),sat=Math.floor(now/2000)*2;
      samples.replace(snapshot(now+1,now/1000,[sample(own,{source:'opensky',state_time:own}),
        sample(sat,{entity_id:'sat',kind:'satellite',source:'celestrak',state_time:sat}),
        sample(now/1000,{entity_id:'physical',kind:'uam',source:'physical_uam',state_time:now/1000})]),now);
    }
    const x=samples.position('a',now)[0],sat=samples.position('sat',now)[0];
    if(now>6000)frames.push({x,sat});
  }
  assert.ok(deltas(frames).every(v=>Math.abs(v-2)<1e-6));
  assert.ok(frames.slice(1).every((f,i)=>Math.abs(f.sat-frames[i].sat-2)<1e-6));
  assert.equal(samples.entries.get('physical').clock,null);
  assert.equal(samples.sourceClocks.size,2);
});

test('held discontinuity resets once and a new epoch clears background timing',()=>{
  const samples=new DisplaySamples();
  const packet=(seq,t,et,changes={})=>snapshot(seq,t,[sample(et,{source:'opensky',state_time:et,...changes})]);
  samples.replace(packet(1,0,0),0);
  samples.replace(packet(2,1,1,{discontinuity:true,continuity_id:1}),1000);
  samples.position('a',1000);
  samples.replace(packet(3,1.1,1,{discontinuity:true,continuity_id:1}),1100);
  assert.equal(samples.entries.get('a').count,1);
  samples.replace(packet(4,2,2,{continuity_id:1}),2000);
  assert.equal(samples.entries.get('a').count,2);
  samples.replace({...packet(1,0,0),epoch:1},3000);
  assert.equal(samples.entries.get('a').count,1);
  assert.equal(samples.sourceClocks.get('opensky').lastTime,0);
  assert.equal(samples.position('a',3000)[0],0);
});

test('background recovery after a long source outage resets instead of bridging minutes',()=>{
  const samples=new DisplaySamples();
  for(let now=0;now<=20000;now+=100){
    const own=now<1000?0:now<20000?1:20;
    samples.replace(snapshot(now+1,now/1000,[sample(own,{source:'opensky',state_time:own})]),now);
    samples.position('a',now);
  }
  assert.equal(samples.entries.get('a').count,1);
  assert.equal(samples.position('a',20000)[0],2000);
});

test('scenario playback does not alternate holds and bursts when delivered rate is below requested 2x',()=>{
  const samples=new DisplaySamples();const frames=[];let t=0;
  for(let now=0;now<=20000;now+=20){
    if(now%300===0){t+=.25;samples.replace({...snapshot(now+1,t,[sample(t,{kind:'uam',source:'scenario'})]),clock_rate:2},now);}
    const x=samples.position('a',now)[0];
    if(now>6000)frames.push({x});
    assert.ok(x<=t*100+1e-8,'display must not invent future position');
  }
  const d=deltas(frames);
  assert.ok(d.every(v=>v>0.5 && v<3),'delayed but continuous motion rather than freeze/catch-up');
});

test('scenario display recovers throughput, respects speed changes/pause and resets on seek',()=>{
  const samples=new DisplaySamples();let t=1000000,last=-Infinity,lastClock=-Infinity;const delays=[];
  for(let now=0;now<=24000;now+=20){
    const rate=now<14000?2:now<16000?0:4;
    if(now%100===0){
      t+=(now<6000?.8:rate)*.1;
      samples.replace({...snapshot(now+1,t,[sample(t,{kind:'uam',source:'scenario'})]),clock_rate:rate},now);
    }
    const p=samples.position('a',now)[0]/100,clock=samples.clockTime(now);
    assert.ok(p>=last-1e-8 && p<=t+1e-8);last=p;
    assert.ok(clock>=lastClock-1e-8 && clock<=t+1e-8);lastClock=clock;
    if(now>21000)delays.push((t-p)/rate);
  }
  assert.ok(Math.max(...delays)<.2,'buffer shrinks after normal throughput returns');
  samples.replace({...snapshot(1,100,[sample(100,{kind:'uam',source:'scenario'})]),clock_rate:2,epoch:1},25000);
  assert.equal(samples.position('a',25000)[0],10000,'seek starts a fresh display timeline');
  assert.equal(samples.clockTime(25000),100);
  assert.equal(samples.position('a',100000)[0],10000,'outage never extrapolates');
});

test('regular small packet delays do not modulate constant taxi speed every buffer window',()=>{
  const samples=new DisplaySamples(),speeds=[];let last=null,index=0;
  const arrivals=Array.from({length:501},(_,i)=>({t:i*.1,at:i*100+([0,15,35,5,50,0,20,5,80,0][i%10])}));
  for(let now=0;now<49000;now+=10){
    while(index<arrivals.length && arrivals[index].at<=now){const a=arrivals[index++];
      samples.replace({...snapshot(index,a.t,[sample(a.t,{kind:'uam',source:'scenario',flight_phase:'gate_out',velocity_ecef_mps:[100,0,0]})]),clock_rate:1},a.at);}
    const x=samples.position('a',now)[0];if(now>10000)speeds.push((x-last)/.01);last=x;
    assert.ok(x<=samples.stateTime*100+1e-6);
  }
  assert.ok(Math.min(...speeds)>90 && Math.max(...speeds)<110,`steady taxi: ${Math.min(...speeds)}..${Math.max(...speeds)} m/s`);
});

test('a scenario stream with occasional network pauses does not stop dead and lurch: what a followed aircraft shows',()=>{
  // 2026-11-24, user: on the operations map a taxiing aircraft the camera follows moves "뚝뚝뚝뚝" (seen from another
  // computer over the network). Ten states a second, small jitter, and every 4 s one packet held up for 0.6 s.
  const samples=new DisplaySamples(),speeds=[];let last=null,index=0,delayMax=0;
  const arrivals=Array.from({length:601},(_,i)=>({t:i*.1,at:i*100+(i%40===20?600:[0,15,35,5,50,0,20,5,40,0][i%10])}));
  for(let k=1;k<arrivals.length;k++)arrivals[k].at=Math.max(arrivals[k].at,arrivals[k-1].at);   // TCP keeps the order
  for(let now=0;now<59000;now+=10){
    while(index<arrivals.length && arrivals[index].at<=now){const a=arrivals[index++];
      samples.replace({...snapshot(index,a.t,[sample(a.t,{kind:'uam',source:'scenario',flight_phase:'gate_out',velocity_ecef_mps:[100,0,0]})]),clock_rate:1},a.at);}
    const x=samples.position('a',now)[0];
    assert.ok(x<=samples.stateTime*100+1e-6,'never ahead of the newest state');
    if(now>12000){speeds.push((x-last)/.01);delayMax=Math.max(delayMax,samples.stateTime-x/100);}
    last=x;
  }
  assert.ok(Math.min(...speeds)>80 && Math.max(...speeds)<120,`steady while paused packets arrive: ${Math.min(...speeds)}..${Math.max(...speeds)} m/s`);
  assert.ok(delayMax<1.2,`and still close behind the twin: ${delayMax} s`);
});

// A day at 8x as the map receives it: one simulated second per message, about eight a second with a little jitter,
// a UAM at 55 m/s. Frames are shown every 31.25 ms (vsync), and the code that reads positions runs 3 or 7.5 ms into
// each frame by turns, so it runs 27 and 36 ms apart: the turnabout measured while following (2026-11-23).
function frameRun({frames=1500,paced=true,between=null,off=null}={}){
  const samples=new DisplaySamples(),rows=[];let index=0,seed=11;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
  const arrivals=Array.from({length:Math.ceil(frames*31.25/125)+8},(_,i)=>({t:i,at:i*125+random()*10}));
  const uam=t=>sample(t,{kind:'uam',source:'scenario',position_ecef_m:[55*t,0,0],velocity_ecef_mps:[55,0,0]});
  const apply=until=>{while(index<arrivals.length && arrivals[index].at<=until){const a=arrivals[index++];
    samples.replace({...snapshot(index,a.t,[uam(a.t)]),clock_rate:8},a.at);}};
  for(let k=0;k<frames;k++){
    const vsync=k*31.25,read=vsync+(k%2?7.5:3);
    if(off && vsync>=off[0] && vsync<off[1]){apply(vsync+20);between?.(samples,vsync+20,k);continue;}   // render loop off
    apply(read);
    if(paced)samples.beginFrame(vsync);
    const x=samples.position('a',read)?.[0];
    if(x!==undefined)rows.push({k,vsync,x,newest:samples.stateTime,render:samples.renderTime('a')});
    between?.(samples,read+7,k);
  }
  return {samples,rows};
}
const evenness=rows=>{
  const steps=rows.slice(1).map((r,i)=>({vsync:r.vsync,step:r.x-rows[i].x})).filter(s=>s.vsync>8000);
  return steps.map((s,i)=>{const near=steps.slice(Math.max(0,i-7),i+8).map(n=>n.step).sort((a,b)=>a-b);return s.step-near[near.length>>1];});
};

test('placed at the frame time, a followed aircraft moves by even steps although the frame code runs 27 and 36 ms apart',()=>{
  const paced=evenness(frameRun().rows),legacy=evenness(frameRun({paced:false}).rows);
  assert.ok(paced.length>1000);
  // 0.09 m is half a pixel at a 300 m follow range: within it the ground no longer judders.
  assert.ok(Math.max(...paced.map(Math.abs))<=.09,`per-vsync step spread ${Math.max(...paced.map(Math.abs))} m`);
  assert.ok(Math.max(...legacy.map(Math.abs))>1,'read at the moment the code runs, the steps alternate by metres');
  for(const r of frameRun().rows)assert.ok(r.render<=r.newest+1e-9,'never ahead of the newest state');
});

test('reads between frames neither move the next frame nor split its step',()=>{
  const plain=frameRun().rows;
  let lastClock=-Infinity;
  const busy=frameRun({between:(samples,now)=>{
    // The console clock's 100 ms timer, a delay readout and a panel asking where an aircraft is, between frames.
    const clock=samples.clockTime(now);assert.ok(clock>=lastClock && clock<=samples.stateTime+1e-9);lastClock=clock;
    samples.delaySeconds(now+3);samples.displayTime(now+5);samples.position('a',now+9);
  }}).rows;
  assert.equal(busy.length,plain.length);
  for(let i=0;i<plain.length;i++)assert.equal(busy[i].x,plain[i].x,`frame ${plain[i].k} moved by reads between frames`);
});

test('with the render loop off the console clock keeps going, and drawing resumes without a step back',()=>{
  const clocks=[];
  const {rows}=frameRun({frames:400,off:[4000,7000],between:(samples,now,k)=>clocks.push({now,k,clock:samples.clockTime(now),newest:samples.stateTime})});
  const off=clocks.filter(c=>c.now>=4000+20 && c.now<7000);
  assert.ok(off.length>50);
  for(let i=1;i<clocks.length;i++)assert.ok(clocks[i].clock>=clocks[i-1].clock && clocks[i].clock<=clocks[i].newest+1e-9);
  const late=off.filter(c=>c.now>=4000+300);
  assert.ok(late.at(-1).clock-late[0].clock>.8*8*(late.at(-1).now-late[0].now)/1000,'the clock runs at about the playing speed without frames');
  for(let i=1;i<rows.length;i++)assert.ok(rows[i].x>=rows[i-1].x,'no step back when frames resume');
  const resumed=rows.filter(r=>r.vsync>=7000).slice(0,3);
  assert.ok(resumed[0].x>=rows.filter(r=>r.vsync<4000).at(-1).x+55*8*2,'the aircraft did move on while nothing was drawn');
});

test('an earlier frame time is not a step back for the shared or a physical cursor',()=>{
  const samples=new DisplaySamples();
  for(let i=0;i<8;i++)samples.replace({...snapshot(i+1,i,[sample(i,{kind:'uam',source:'scenario'})]),clock_rate:8},i*125);
  samples.beginFrame(1000);const at=samples.playback.at,time=samples.playback.time;
  assert.equal(samples.playbackTime(990),time);assert.equal(samples.playback.at,at,'the cursor keeps its own time');
  assert.equal(samples.beginFrame(980),1000,'a frame time never runs back');
});

test('a taxi turn is drawn as one smooth curve: no velocity jump at the states, the nose along the drawn path',()=>{
  // 8 m/s turning at 30 degrees a second, states 1 s apart (one per message at 8x), placed at Seoul in ECEF so the
  // turn mixes the world axes the way a real one does.
  const lat=37.5262*Math.PI/180,lon=126.9245*Math.PI/180,a=6378137,e2=6.69437999014e-3,N=a/Math.sqrt(1-e2*Math.sin(lat)**2);
  const origin=[(N+40)*Math.cos(lat)*Math.cos(lon),(N+40)*Math.cos(lat)*Math.sin(lon),(N*(1-e2)+40)*Math.sin(lat)];
  const E=[-Math.sin(lon),Math.cos(lon),0],Nn=[-Math.sin(lat)*Math.cos(lon),-Math.sin(lat)*Math.sin(lon),Math.cos(lat)];
  const ecef=(e,n)=>[0,1,2].map(i=>origin[i]+e*E[i]+n*Nn[i]),vec=(e,n)=>[0,1,2].map(i=>e*E[i]+n*Nn[i]);
  const enu=p=>{const d=[0,1,2].map(i=>p[i]-origin[i]);return [d[0]*E[0]+d[1]*E[1]+d[2]*E[2],d[0]*Nn[0]+d[1]*Nn[1]+d[2]*Nn[2]];};
  const speed=8,w=30*Math.PI/180,R=speed/w,T0=1_791_604_800;
  const state=t=>({p:ecef(R*Math.sin(w*t),R*(1-Math.cos(w*t))),v:vec(speed*Math.cos(w*t),speed*Math.sin(w*t)),heading:(90-30*t+360*4)%360});
  const samples=new DisplaySamples();
  for(let k=0;k<=12;k++){const s=state(k);
    samples.replace({sequence:k+1,state_time:T0+k,clock_rate:8,entities:[sample(k,{kind:'uam',source:'scenario',
      position_ecef_m:s.p,velocity_ecef_mps:s.v,heading_deg:s.heading})]},k*125);}
  const at=t=>enu(samples.positionAt('a',T0+t)),eps=1e-3;
  let jump=0,nose=0,error=0;
  for(let k=1;k<=11;k++){
    const before=at(k-eps),here=at(k),after=at(k+eps);
    const v0=[(here[0]-before[0])/eps,(here[1]-before[1])/eps],v1=[(after[0]-here[0])/eps,(after[1]-here[1])/eps];
    jump=Math.max(jump,Math.hypot(v1[0]-v0[0],v1[1]-v0[1]));
    for(let j=1;j<40;j++){
      const t=k+j/40,p=at(t),q=at(t+eps),track=Math.atan2(q[0]-p[0],q[1]-p[1])*180/Math.PI;
      nose=Math.max(nose,Math.abs(((samples.headingAt('a',T0+t)-track)%360+540)%360-180));
      const truth=enu(state(t).p);error=Math.max(error,Math.hypot(p[0]-truth[0],p[1]-truth[1]));
    }
  }
  assert.ok(jump<.05,`velocity jumps ${jump} m/s at the states`);
  assert.ok(nose<.5,`the nose is ${nose} degrees off the drawn path`);
  assert.ok(error<.02,`the drawn path is ${error} m off the turn`);
});

test('the chord-frame reconstruction stays between the states for corrupt or reversing velocities',()=>{
  // Each interval carries one hazard: a wild finite velocity, a velocity reversed against the way the states go, one
  // far across the chord, then NaN and an infinite component (linear).
  const p=[[0,0,0],[10,0,0],[20,0,0],[20,10,0],[20,20,0],[20,30,0]];
  const v=[[1e6,-1e6,3],[10,0,0],[-40,5,0],[300,-200,0],[NaN,0,0],[0,Infinity,0]];
  const samples=new DisplaySamples();
  for(let k=0;k<p.length;k++)samples.replace({sequence:k+1,state_time:k,clock_rate:8,entities:[sample(k,{kind:'uam',source:'scenario',position_ecef_m:p[k],velocity_ecef_mps:v[k]})]},k*125);
  for(let k=0;k+1<p.length;k++){
    const A=p[k],B=p[k+1],c=[0,1,2].map(i=>B[i]-A[i]),L=Math.hypot(...c);
    let previous=-Infinity;
    for(let j=0;j<=50;j++){
      const q=samples.positionAt('a',k+j/50);assert.ok(q.every(Number.isFinite));
      const along=[0,1,2].reduce((sum,i)=>sum+(q[i]-A[i])*c[i],0)/L,across=Math.sqrt(Math.max(0,[0,1,2].reduce((sum,i)=>sum+(q[i]-A[i])**2,0)-along*along));
      assert.ok(along>=-1e-9 && along<=L+1e-9 && along>=previous-1e-9,`interval ${k}: along the chord, monotone, never past a state (${along})`);
      assert.ok(across<=.375*L+1e-9,`interval ${k}: bulge ${across} m within the bound`);
      previous=along;
    }
    assert.deepEqual(samples.positionAt('a',k),p[k],'the states themselves are drawn exactly');
  }
  for(const k of [3,4])for(let j=0;j<=10;j++){const q=samples.positionAt('a',k+j/10);
    assert.ok(Math.abs(q[0]-20)<1e-9 && Math.abs(q[1]-(10*(k-2)+j))<1e-9,'without a usable velocity: the straight line');}
});

// A day as the console plays it: a message every 125 ms carrying `perMessage(now)` simulated seconds at the requested
// `rate(now)` (`late(now)` ms late), frames every 31.25 ms placed at their own time. Per frame: drawn time and speed.
function playRun({rate,perMessage,late=()=>0,until=16000}){
  const samples=new DisplaySamples(),rows=[],queue=[];let t=1000,sequence=0,last=null;
  for(let now=0;now<=until;now+=31.25){
    if(now%125===0){const r=rate(now);t+=r?perMessage(now):0;
      queue.push({at:Math.max(now+late(now),queue.at(-1)?.at??0),snapshot:{...snapshot(++sequence,t,[sample(t,{kind:'uam',source:'scenario'})]),clock_rate:r}});}
    while(queue.length && queue[0].at<=now){const message=queue.shift();samples.replace(message.snapshot,now);}
    samples.beginFrame(now);
    const x=samples.position('a',now)[0]/100;
    rows.push({now,x,newest:samples.stateTime,speed:last===null?NaN:(x-last)/.03125,playback:{...samples.playback}});last=x;
  }
  return {samples,rows};
}

test('a 10 Hz heartbeat between 5 Hz fleet steps updates the current fix without stopping the display clock',()=>{
  const s=new DisplaySamples();
  const send=(n,t,rate=1,x=t)=>s.replace({...snapshot(n,t,[sample(x,{kind:'uam',source:'scenario'})]),clock_rate:rate},n*100);
  for(let n=1;n<=120;n++){
    const t=1000+Math.floor((n-1)/2)*.2;
    send(n,t,1,t+(n%2?0:.001));
    assert.ok(Math.abs(s.playback.rate-1)<1e-9,`rate at heartbeat ${n}: ${s.playback.rate}`);
    assert.equal(s.positionAt('a',t)[0],(t+(n%2?0:.001))*100);
    for(let dt=0;dt<100;dt+=20){
      const before=s.playback.time;
      s.beginFrame(n*100+dt);
      assert.ok(s.playback.time>=before && s.playback.time<=t);
      if(n>50)assert.ok(s.playback.time-before>.018,'steady taxiing never hesitates between steps');
    }
  }
  // Clock changes on the same step are real, including pause and resume.
  send(121,s.stateTime,0);assert.equal(s.playback.rate,0);
  send(122,s.stateTime,8);assert.equal(s.playback.rate,8);
  send(123,s.stateTime,8);assert.equal(s.playback.rate,8);
});

test('sparse paused heartbeats do not count as a network stall on resume',()=>{
  const s=new DisplaySamples();
  const send=(n,t,rate,now)=>s.replace({...snapshot(n,t,[sample(t,{kind:'uam',source:'scenario'})]),clock_rate:rate},now);
  send(1,1000,0,0);send(2,1000,0,500);
  send(3,1000,1,980);
  for(let n=1;n<=25;n++){
    send(3+n,1000+n*.2,1,980+n*200);
    s.beginFrame(980+n*200);
  }
  assert.equal(s.playback.pause,0);
  assert.ok(s.playback.delayS<.25,`reserve after resume ${s.playback.delayS}`);
  send(29,1005.2,1,6580);
  assert.ok(s.playback.pause>.25,'a real gap in active playback is remembered');
});

test('a pause plays out what is buffered no faster than it was arriving and settles on the paused state',()=>{
  // 8x requested, 5x arriving (a congested day); paused at 8 s.
  const {rows}=playRun({rate:now=>now<8000?8:0,perMessage:()=>.625});
  const before=rows.filter(r=>r.now>=5000 && r.now<8000),after=rows.filter(r=>r.now>=8000);
  const arriving=(before.at(-1).x-before[0].x)/((before.at(-1).now-before[0].now)/1000);
  assert.ok(Math.abs(arriving-5)<.25,`5x arriving before the pause (${arriving})`);
  assert.ok(after[0].speed>.5*arriving,'no dead stop when the pause arrives');
  for(let i=0;i<after.length;i++){
    const r=after[i];
    assert.ok(!(r.speed>arriving*1.05),`at ${r.now} ms the paused display runs at ${r.speed}x: never a hurry`);
    assert.ok(r.x<=r.newest+1e-9 && r.speed>=-1e-9,'never past the newest state, never back');
    if(i)assert.ok(r.speed<=after[i-1].speed+1e-3,'it slows into the paused state without surging again (the last 1e-6 s lands exactly)');
  }
  const settled=after.find(r=>Math.abs(r.newest-r.x)<1e-6);
  assert.ok(settled && settled.now<8000+2500,'and comes to rest on it');
});

test('a slower speed starts at what can arrive and keeps its reserve and remembered holds',()=>{
  // 8x requested with 5x arriving, one message held up 600 ms at 6 s (a viewer on another computer), then 4x.
  const {rows}=playRun({rate:now=>now<8000?8:4,perMessage:now=>now<8000?.625:.5,late:now=>now===6000?600:0});
  const change=rows.findIndex(r=>r.now>=8000),before=rows[change-1].playback,first=rows[change].playback;
  assert.ok(before.pause>.3,'a hold is remembered before the change');
  assert.equal(first.rate,4,'no faster than the 4x requested, nor than the 5x that was arriving');
  assert.equal(first.seeded,true);
  assert.ok(first.pause>=.9*before.pause,'the hold is still remembered');
  assert.ok(first.delayS>1.5,`and the reserve kept in wall time (${first.delayS} simulated s; a fresh start has .56)`);
  for(const r of rows.filter(r=>r.now>=8500))assert.ok(r.speed>3.4 && r.speed<4.6,`at ${r.now} ms the display runs at ${r.speed}x after the change to 4x`);
});

test('a faster speed after one that arrived in full, a resume and a new stream start from the requested speed',()=>{
  const faster=playRun({rate:now=>now<8000?4:8,perMessage:now=>now<8000?.5:1});
  const fp=faster.rows.find(r=>r.now>=8000).playback;
  assert.equal(fp.seeded,false);assert.equal(fp.rate,8);assert.ok(fp.delayS<1.5,'from the smallest reserve, as before');
  const resumed=playRun({rate:now=>now<6000?8:now<9000?0:8,perMessage:()=>1});
  const rp=resumed.rows.find(r=>r.now>=9000).playback;
  assert.equal(rp.seeded,false);assert.equal(rp.rate,8);assert.ok(rp.delayS<1.5);
  for(let i=1;i<resumed.rows.length;i++)assert.ok(resumed.rows[i].x>=resumed.rows[i-1].x && resumed.rows[i].x<=resumed.rows[i].newest+1e-9);
  const fresh=playRun({rate:()=>8,perMessage:()=>1,until:500}).rows.at(-1).playback;
  assert.notEqual(fresh.seeded,true,'a new stream adopts what it measures at start-up');
});
