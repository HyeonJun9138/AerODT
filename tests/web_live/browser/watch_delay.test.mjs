import test from 'node:test';
import assert from 'node:assert/strict';
import {WaitReader,delayParts,heldByPrevious,lateMinutes,waitsIn} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_delay.js';

const PHASES=['gate_out','takeoff','climb','cruise','hold','descent','landing','gate_in'],[OUT,,,CRUISE,HOLD]=[0,1,2,3,4];
const flight=(late,left,more={})=>({id:'B',scheduled:36000,planned_landing:36900,departure:36000+left*60,arrival:36900+late*60,...more});
const sum=parts=>parts.reduce((n,part)=>n+Number(part.match(/(\d+)분/)[1])*(part.endsWith('단축')?-1:1),0);
// One sample a second from `from` on: [phase, speed] of each.
const track=(from,samples)=>samples.map(([phase,speed],i)=>[(from+i)*10,0,0,0,0,speed*10,800,phase]);

test('the parts of a delay add up to the minutes shown, whatever was measured',()=>{
  const cases=[[22,20,{ground:300,hold:0}],[11,2,{ground:960,hold:0}],[19,20,null],[8,1,{ground:0,hold:240,holdFrom:36500}],[9,0,{ground:60,hold:60,holdFrom:36500}],[7,7,null]];
  for(const [late,left,waits] of cases)assert.equal(sum(delayParts(flight(late,left),null,waits,40000)),late,`${late}, ${left}`);
  assert.deepEqual(delayParts(flight(22,20),null,{ground:300,hold:0},40000),['출발 20분 늦음','이륙 대기 2분']);
  assert.deepEqual(delayParts(flight(19,20),null,null,40000),['출발 20분 늦음','출발 뒤 1분 단축']);
  assert.deepEqual(delayParts(flight(8,1),null,{ground:0,hold:240,holdFrom:36500},36400),['출발 1분 늦음','공중 대기 4분 예상','출발 뒤 3분']);
  assert.deepEqual(delayParts(flight(4,4),null,null,40000),[],'under five minutes a flight is in time');
  assert.equal(lateMinutes(flight(4.9,0)),0);
});
test('what is not known yet is not named, and the flight before only where its delay carried over',()=>{
  assert.deepEqual(delayParts(flight(22,20),null,null,40000),['출발 20분 늦음']);
  const before={id:'A',planned_landing:34800,arrival:34800+22*60};
  assert.equal(heldByPrevious(flight(22,20),before),true);
  assert.equal(heldByPrevious(flight(22,20),{...before,arrival:34800+5*60}),false,'it stood longer than planned: something else held it');
  assert.equal(heldByPrevious(flight(22,20),{...before,arrival:34700}),false);
  assert.equal(heldByPrevious(flight(22,20),undefined),false);
  assert.deepEqual(delayParts(flight(20,20),before,null,40000),['출발 20분 늦음 (앞 편 지연)']);
});
test('waits are counted from the departure on and once, though slices overlap',()=>{
  const first=track(100,[[OUT,0],[OUT,0],[OUT,0],[OUT,0],[OUT,3],[CRUISE,40]]),second=track(103,[[OUT,0],[OUT,3],[CRUISE,40],[HOLD,20],[HOLD,20],[HOLD,20],[CRUISE,40]]);
  assert.deepEqual(waitsIn([first,second],{phases:PHASES,departure:102}),{ground:2,hold:3,holdFrom:106});
});
test('a list of late flights reads each slice once, and a flight that lost nothing on its way none',async()=>{
  const read=[],a=flight(22,2,{id:'A'}),b=flight(22,2),c=flight(19,20,{id:'C'});let told=0;
  const reader=new WaitReader({start:36000,step:300,phases:PHASES,flights:[a,b,c]},async key=>{read.push(key);return {};},()=>told++);
  for(const f of [a,b,c])reader.want([f]);
  reader.want([a]);
  await new Promise(done=>setTimeout(done,5));
  assert.deepEqual(read,[0,1,2,3,4,5,6,7]);assert.equal(told,1);assert.deepEqual(reader.of(a),{ground:0,hold:0,holdFrom:null});assert.equal(reader.of(c),null);
});
