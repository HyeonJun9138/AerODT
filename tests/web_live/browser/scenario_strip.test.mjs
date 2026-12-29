import test from 'node:test';
import assert from 'node:assert/strict';
import {flightsOf,airborneByMinute,deckPresence,ScenarioStrip} from '../../../solutions/aam/integrated_operations/ui/operations/scenario_strip.js';

const row=(flight_id,direction,time_s,counterpart)=>({flight_id,direction,time_s,counterpart});
const boards=[
  {vertiport_id:'A',movements:[row('F1','departure',3600,'B'),row('F2','arrival',5400,'B'),row('F3','departure',7200,'C')]},
  {vertiport_id:'B',movements:[row('F1','arrival',4500,'A'),row('F2','departure',4500,'A')]},
];

test('a flight is read from the two timetables it stands in',()=>{
  assert.deepEqual(flightsOf(boards),[
    {id:'F1',origin:'A',destination:'B',departure:3600,arrival:4500},
    {id:'F2',origin:'B',destination:'A',departure:4500,arrival:5400},
  ],'and one without its arrival is left out');
});

test('an aircraft is in the air from a little after its departure to a little before its arrival',()=>{
  const counts=airborneByMinute([{departure:3600,arrival:4500},{departure:4080,arrival:5400}]);
  assert.equal(counts[60],0);assert.equal(counts[62],1);assert.equal(counts[71],2);assert.equal(counts[74],1);assert.equal(counts[89],0);
  assert.equal(Math.max(...counts),2);assert.equal(counts.at(-1),0,'nobody is left in the air at the end');
});

test('who is at a vertiport stands or moves there',()=>{
  const presence=deckPresence({vertiports:[{vertiport_id:'A',standing:3,moving:1,inbound:2,outbound:0},{vertiport_id:'B'}]});
  assert.deepEqual(presence.get('A'),{here:4,inbound:2,outbound:0});
  assert.deepEqual(presence.get('B'),{here:0,inbound:0,outbound:0});
});

test('the vertiports hear of the decks while the console is open, and nothing after it has closed',async()=>{
  const told=[],layer={setPresence:(presence,how)=>told.push([presence?.get('A')?.here??null,how.jump])};
  let now=0,here=2;
  const strip=new ScenarioStrip({document:{},layer:()=>layer,now:()=>now,
    api:{decks:async()=>({vertiports:[{vertiport_id:'A',standing:here}]}),schedule:async()=>{throw Error('no timetable here');}}});
  const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
  strip.setStatus({loaded:true,control_open:false,scenario_id:'day'});await settle();
  assert.deepEqual(told,[],'a day nobody has opened is not shown');
  const status=time_s=>({loaded:true,control_open:true,scenario_id:'day',time_s});
  strip.setStatus(status(23400));await settle();
  assert.deepEqual(told,[[2,true]],'the first answer is no arrival');
  now=1000;here=3;strip.setStatus(status(23401));await settle();
  assert.equal(told.length,1,'asked every few seconds only');
  now=4000;strip.setStatus(status(23404));await settle();
  assert.deepEqual(told.at(-1),[3,false]);
  now=8000;strip.setStatus(status(23000));await settle();
  assert.equal(told.at(-1)[1],true,'the day began again');
  strip.close();
  assert.deepEqual(told.at(-1),[null,true]);
  strip.destroy();
});
