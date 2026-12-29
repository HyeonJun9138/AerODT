// The day at the foot of the map and the numbers at the vertiports (day_strip.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {beadPlace,curveAt,curvePath,flownSpan,hourlyDepartures,hourMarks,portPresence,softCurve}
  from '../../../solutions/aam/integrated_operations/ui/integrated_operations/day_strip.js';
import {overTheMap} from '../../../platform/web/over_the_map.js';

const flight=(origin,destination)=>({origin,destination});

test('an aircraft is at the vertiport it stands on, gone from the one it left and on its way to the next',()=>{
  const ports=portPresence([
    {phase:'gate_out',flight:flight('A','B')},{phase:'cruise',flight:flight('A','B')},{phase:'landing',flight:flight('C','B')},
    {phase:'gate_in',flight:flight('A','B')},{phase:'parked',flight:flight('B','B')},{phase:'parked',flight:null}]);
  assert.deepEqual(ports.get('A'),{here:1,inbound:0,outbound:1});
  assert.deepEqual(ports.get('B'),{here:2,inbound:2,outbound:0});
  assert.deepEqual(ports.get('C'),{here:0,inbound:0,outbound:1});
});

test('the curve runs from the first flight to the last, begins and ends on nothing, and has no corner of its own',()=>{
  const counts=Array(1440).fill(0);
  for(let i=400;i<=1300;i++)counts[i]=20+(i%7===0?6:0);
  const span=flownSpan(counts),curve=softCurve(counts);
  assert.ok(span.from<400&&span.from>=370&&span.to>1300&&span.to<=1330);
  assert.equal(curve.points[0].value,0);assert.equal(curve.points.at(-1).value,0);
  // Every seventh minute has six more: the line shows a calm day and keeps its size.
  const middle=curve.points.filter(p=>p.minute>500&&p.minute<1200).map(p=>p.value);
  assert.ok(Math.max(...middle)-Math.min(...middle)<.6);
  assert.ok(Math.abs(curveAt(curve,850)-(20+6/7))<.4);
  assert.equal(softCurve(Array(1440).fill(0)),null,'no flight, no curve');assert.equal(flownSpan([]),null);
});

test('the path is drawn for the size it has, inside it',()=>{
  const counts=Array(1440).fill(0);for(let i=420;i<1200;i++)counts[i]=30*Math.sin((i-420)/780*Math.PI);
  const numbers=curvePath(softCurve(counts),600,40).match(/-?\d+(\.\d+)?/g).map(Number);
  for(let i=0;i<numbers.length;i+=2){
    assert.ok(numbers[i]>=0&&numbers[i]<=600);assert.ok(numbers[i+1]>=2.9&&numbers[i+1]<=40);
  }
});

test('hours are written every third one, every sixth where there is little room, and never at the edge',()=>{
  const span={from:350,to:1330};
  assert.deepEqual(hourMarks(0,span,900).map(m=>m.hour),['06','09','12','15','18','21']);
  assert.deepEqual(hourMarks(0,span,260).map(m=>m.hour),['12','18']);
  // A day that begins at 05:00 keeps the hours of the clock.
  assert.equal(hourMarks(18000,{from:40,to:1000},900)[0].hour,'06');
  for(const {share} of hourMarks(0,span,900))assert.ok(share*900>9&&(1-share)*900>9);
});

test('the bead waits at the nearer end while nothing flies',()=>{
  const curve={from:360,to:1320};
  assert.deepEqual(beadPlace(curve,0,600*60),{minute:600,quiet:false});
  assert.deepEqual(beadPlace(curve,0,1330*60),{minute:1320,quiet:true});
  assert.deepEqual(beadPlace(curve,0,300*60),{minute:360,quiet:true});
  // Early on the next morning, still counted in the seconds of the day before.
  assert.deepEqual(beadPlace(curve,0,(1440+300)*60),{minute:360,quiet:true});
});

test('departures are counted in the hours of the clock',()=>{
  const hours=hourlyDepartures([{departure:7*3600+5},{departure:7*3600+3599},{departure:8*3600},{scheduled:8*3600+60},{}]);
  assert.deepEqual([...hours],[[7,2],[8,2]]);
});

test('what lies over the map is told from its upper left corner, and what cannot be seen is not',()=>{
  const node=(x,y,width,height,extra={})=>({getBoundingClientRect:()=>({x,y,width,height}),...extra});
  const nodes=[node(1540,620,38,256),node(281,824,1240,62),node(1000,60,580,820,{hidden:true}),node(0,0,0,0),
    node(261,65,1078,658,{checkVisibility:()=>false})];
  const boxes=overTheMap({querySelectorAll:()=>nodes},node(248,52,1352,848));
  assert.deepEqual(boxes,[{x:1292,y:568,width:38,height:256},{x:33,y:772,width:1240,height:62}]);
});
