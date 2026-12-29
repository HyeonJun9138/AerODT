import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildCrossings,crossingActors,crossingBlocked,signalLight} from '../../../visualization/web/street_crossings.js';
import {TrafficSource} from '../../../visualization/web/street_traffic_data.js';

const ns={x:-6,y:0,ex:6,ey:0,code:16384,flags:16<<8|8|16|64|128};
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,`${x} not close to ${y}`);

test('bar centres match the paint shader and vehicle heads face incoming traffic',()=>{
  const plan=buildCrossings([ns,{...ns}, {...ns,ex:-6}]);
  assert.equal(plan.crossings.length,1);
  assert.equal(plan.stops.length,2);
  const [north,south]=plan.stops;
  near(north.x,3);near(north.y,-3.75);near(north.angle,Math.PI/2);
  near(south.x,-3);near(south.y,3.75);near(south.angle,Math.PI*1.5);
  assert.equal(north.axis,0);
  assert.equal(north.halfWidth,3);
  const actors=crossingActors(plan,1);
  const signals=actors.filter(a=>a.kind==='signal');
  assert.equal(signals.length,2);
  assert.ok(signals[0].x>6&&signals[1].x<-6);
  near(Math.sin(signals[0].angle),-1);
  assert.equal(signals[0].light,'green');
  const skew=buildCrossings([{...ns,ey:2,flags:16<<8|4|16|64|128}]);
  near(skew.stops[0].x,1.5);near(skew.stops[0].y,-3.25);
  near(skew.stops[1].x,-4.5);near(skew.stops[1].y,4.25);
});

test('one clock separates both vehicle axes, protected turns and walkers',()=>{
  const n={axis:0},e={axis:1};
  for(const [t,l] of [[0,'green'],[11.99,'green'],[12,'amber'],[15,'red'],[18,'left'],[25,'red']]){
    for(const period of [-96,0,96]){
      assert.equal(signalLight(n,t+period),l);
      assert.equal(signalLight(e,t+28+period),l);
    }
  }
  for(let t=-96;t<192;t+=.25){
    assert.ok(signalLight(e,t)==='red'||signalLight(n,t)==='red');
    if(crossingBlocked(null,null,t)){
      assert.equal(signalLight(e,t),'red');assert.equal(signalLight(n,t),'red');
    }
  }
  for(const [t,result] of [[60.99,false],[61,true],[93.99,true],[94,false],[96,false]]){
    assert.equal(crossingBlocked(null,null,t),result);
  }
  assert.equal(crossingBlocked(null,null,57,4.5),true);
});

test('walkers never enter during red, including a wide crossing, reverse trip and tile refresh',()=>{
  const r={...ns,x:-18,ex:18};
  const plan=buildCrossings([r]);
  const first=crossingActors(plan,0);
  const waiting=first.filter(a=>a.kind==='walk');
  assert.ok(waiting.length>=2);
  for(let t=0;t<=192;t+=.25){
    const actors=crossingActors(plan,t);
    const green=t%96>=61&&t%96<94;
    const walkers=actors.filter(a=>a.kind==='walk');
    assert.deepEqual(walkers.map(a=>a.id),waiting.map(a=>a.id));
    if(!green)assert.ok(walkers.every(a=>a.step===null&&Math.abs(a.x)>18));
    if(t===76||t===172)assert.ok(walkers.every(a=>Number.isFinite(a.step)));
    for(const signal of actors.filter(a=>a.kind==='pedSignal'))assert.equal(signal.light,green?'green':'red');
    if(t===96)for(let i=0;i<walkers.length;i++)assert.ok(walkers[i].x*waiting[i].x<0);
  }
  const clone=structuredClone(plan);
  assert.deepEqual(crossingActors(clone,66),crossingActors(buildCrossings([{...ns,y:60,ey:60},r]),66,[],
    {x:0,y:0,radius:25}));
  assert.deepEqual(crossingActors(plan,10,[],{x:900,y:0,radius:100}),[]);
});

test('unsignalized and oblique zebra crossings have yield controls but no conflicting traffic heads',()=>{
  for(const flags of [16<<8|8,16<<8|8|16]){
    const plan=buildCrossings([{...ns,flags}]);
    assert.equal(plan.stops.length,2);
    assert.ok(plan.stops.every(s=>!s.signal));
  }
  const oblique=buildCrossings([{...ns,ey:8}]);
  assert.ok(oblique.stops.length===2&&oblique.stops.every(s=>!s.signal));
  for(const time of [0,94]){
    for(const a of crossingActors(oblique,time)){
      assert.ok(Math.abs(a.x)>6.6); // wait on the pavement despite the skew
    }
  }
  const missing=buildCrossings([{...ns,flags:16<<8|8|16|64}]);
  assert.deepEqual(missing.stops.map(s=>s.signal),[true,false]);
  const single=buildCrossings([{...ns,flags:16<<8|32|16|64}]);
  assert.equal(single.stops.length,1);
  near(single.stops[0].x,0);
  near(single.stops[0].halfWidth,6);
});

test('signal junctions without painted crossings use incoming road geometry and omit bridges',()=>{
  const j={id:1,x:0,y:0,signal:true,junction:true,out:[]};
  const nodes=new Map([[1,j]]);
  for(const [x,y,bridge] of [[-45,0,false],[0,-40,false],[0,45,true]]){
    const n={id:nodes.size+1,x,y,out:[]};
    n.out.push({from:n,to:j,width:12,lanes:2,opposite:2,bridge});
    nodes.set(n.id,n);
  }
  const plan=buildCrossings([],nodes);
  assert.equal(plan.stops.length,2);
  assert.deepEqual(plan.stops.map(s=>s.axis).sort(),[0,1]);
  assert.ok(plan.stops.every(s=>s.signal&&s.crossing===-1&&s.halfWidth===3));
  assert.equal(crossingActors(plan,1).length,2);
  assert.doesNotThrow(()=>JSON.stringify(plan));
});

test('Seo-i School in the local RL01/ST01 surveys uses one four-head junction and both diagonals',async()=>{
  const load=name=>readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_'+name+'.bin',import.meta.url));
  const [data,traffic]=await Promise.all([load('crossings'),load('traffic')]);
  const source=new TrafficSource(async()=>({status:200,arrayBuffer:async()=>
    traffic.buffer.slice(traffic.byteOffset,traffic.byteOffset+traffic.byteLength)}));
  const x=15615.625,y=-6422.625;
  const {nodes}=await source.around(x,y,90);
  const col=Math.floor(x/4096),row=Math.floor(y/4096),i=(row+5)*20+col+10;
  const rows=[];
  for(let j=data.readUInt32LE(32+4*i);j<data.readUInt32LE(36+4*i);j++){
    const p=836+12*j;
    const a=4096*col+data.readInt16LE(p)*.25,b=4096*row+data.readInt16LE(p+2)*.25;
    if(Math.hypot(a-x,b-y)<35)rows.push({x:a,y:b,ex:4096*col+data.readInt16LE(p+4)*.25,
      ey:4096*row+data.readInt16LE(p+6)*.25,code:data.readUInt16LE(p+8),flags:data.readUInt16LE(p+10)});
  }
  const plan=buildCrossings(rows,nodes);
  assert.equal(plan.crossings.length,6);
  assert.equal(new Set(plan.crossings.map(r=>r.group)).size,1);
  assert.ok(plan.crossings.every(r=>r.signal));
  assert.equal(plan.crossings.filter(r=>r.diagonal&&r.extra>1&&!r.stops.length).length,2);
  const outer=plan.stops.filter(s=>Math.hypot(s.x-x,s.y-y)<25);
  assert.deepEqual(outer.map(s=>s.axis).sort(),[0,0,1,1]);
  assert.ok(outer.every(s=>s.signal&&(x-s.x)*Math.cos(s.angle)+(y-s.y)*Math.sin(s.angle)>5));
  const actors=crossingActors(plan,73,[],{x,y,radius:30});
  assert.equal(actors.filter(a=>a.kind==='signal'&&a.light==='red').length,4);
  assert.equal(actors.filter(a=>a.kind==='pedSignal'&&a.light==='green').length,8);
  assert.equal(new Set(actors.map(a=>a.id)).size,actors.length);
});
