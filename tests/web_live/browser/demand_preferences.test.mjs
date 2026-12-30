import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument} from './fake_dom.mjs';
import {DayPlan} from '../../../solutions/aam/integrated_operations/ui/planning/day_plan.js';
const memory=()=>{let value=null;return {getItem:()=>value,setItem:(_k,v)=>{value=v;}};};
const plan=storage=>new DayPlan({api:{list:async()=>({vertiports:[]})},document:fakeDocument,storage,reviewStorage:null});
test('another page restores the settings but never a timetable or defaults of the server',()=>{
 const storage=memory(),a=plan(storage);
 a.state={...a.state,scope:['a','b'],operating:{start:'08:00',end:'19:00'},seed:{mode:'fixed',value:42},
  fleet:{...a.state.fleet,count:3},schedule_planning:{fato_headway_s:85},weight_defaults:{a:{departure:9}}};
 const b=plan(storage);
 for(const key of ['scope','operating','seed','fleet','schedule_planning'])assert.deepEqual(b.state[key],a.state[key]);
 assert.equal(b.review??null,null);assert.equal(b.state.weight_defaults,undefined);
 b.state={...b.state,seed:{mode:'fixed',value:7}};assert.equal(plan(storage).state.seed.value,7);
});
test('corrupt and unavailable storage leave the settings usable',()=>{
 assert.equal(plan({getItem:()=>'{bad'}).state.operating.start,'06:30');
 const blocked=plan({getItem(){throw Error();},setItem(){throw Error();}});
 assert.doesNotThrow(()=>{blocked.state={...blocked.state,seed:{mode:'fixed',value:5}};});
 assert.equal(blocked.state.seed.value,5);
});
test('the last changes are taken back one by one, and the draw stays until another is asked for',()=>{
 const own=plan(memory()),seed=own.state.seed.value,start=own.state.operating.start;
 assert.equal(own.state.seed.mode,'fixed');assert.ok(Number.isSafeInteger(seed)&&seed>=1);
 assert.equal(own.canUndo,false);assert.equal(own.undo(),false);
 own.setHours({start:'08:00',end:'19:00'});own.newSeed();
 assert.notEqual(own.state.seed.value,seed);
 own.undo();assert.equal(own.state.seed.value,seed);assert.equal(own.state.operating.start,'08:00');
 own.undo();assert.equal(own.state.operating.start,start);assert.equal(own.canUndo,false);
});
