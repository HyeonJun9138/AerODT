import test from 'node:test';
import assert from 'node:assert/strict';
import {DemandPanel} from '../../../solutions/aam/integrated_operations/ui/planning/demand_panel.js';
import {fakeDocument} from './fake_dom.mjs';
const memory=()=>{let value=null;return {getItem:()=>value,setItem:(_k,v)=>{value=v;}};};
const panel=storage=>new DemandPanel({api:{},document:fakeDocument,storage});
test('new planning window restores edited form but never a generated result or server defaults',()=>{
 const storage=memory(),a=panel(storage);
 a.state={...a.state,scope:['a','b'],operating:{start:'08:00',end:'19:00'},seed:{mode:'fixed',value:42},
  fleet:{...a.state.fleet,count:3},manual:{want:true,seats:'6',vertiport:'a'},schedule_planning:{fato_headway_s:85},weight_defaults:{a:{departure:9}}};
 a.result={flights:99};const b=panel(storage);
 for(const key of ['scope','operating','seed','fleet','manual','schedule_planning'])assert.deepEqual(b.state[key],a.state[key]);
 assert.equal(b.result,null);assert.equal(b.state.weight_defaults,undefined);
 b.state={...b.state,seed:{mode:'fixed',value:7}};assert.equal(panel(storage).state.seed.value,7);
});
test('explicit reset persists while corrupt and unavailable storage remain usable',()=>{
 const storage=memory(),a=panel(storage);a.state={...a.state,operating:{start:'09:00',end:'18:00'}};
 a.repaint=()=>{};a.say=()=>{};a.setScrapping=()=>{};a.reset();
 assert.equal(panel(storage).state.operating.start,'06:30');
 assert.equal(panel({getItem:()=>'{bad'}).state.operating.start,'06:30');
 const blocked=panel({getItem(){throw Error();},setItem(){throw Error();}});
 assert.doesNotThrow(()=>{blocked.state={...blocked.state,seed:{mode:'fixed',value:5}};});
});

test('an old passenger forecast cannot override capacity, the fleet or the operating window',()=>{
  const storage=memory(),old=panel(storage);
  old.state={...old.state,scope:['a','b'],demand:{mode:'direct',riders:16789,objective:'passengers'},
    fleet:{...old.state.fleet,count:4},operating:{start:'23:00',end:'02:00',demand_release:'hour_start'},
    weights:{a:{departure:0}},range:{min:'1',max:'25'},broken:['a|b']};
  const open=()=>new DemandPanel({api:{capacity:async()=>{}},document:fakeDocument,storage});
  const fresh=open();
  assert.equal(fresh.state.demand.mode,'capacity');
  assert.equal(fresh.state.demand.capacity_pct,80);
  assert.equal(fresh.state.demand.objective,'max_flights');
  assert.equal(fresh.state.demand.baseline,undefined);
  assert.equal(fresh.state.demand.riders,undefined);
  assert.equal(fresh.state.fleet.count,4);
  assert.deepEqual(fresh.state.scope,['a','b']);
  assert.deepEqual(fresh.state.operating,{start:'23:00',end:'02:00'});
  assert.deepEqual(fresh.state.broken,['a|b']);assert.deepEqual(fresh.state.weights,{});
  assert.deepEqual(fresh.state.range,{min:'1',max:'25'});
  fresh.state={...fresh.state,demand:{...fresh.state.demand,capacity_pct:41}};
  assert.equal(open().state.demand.capacity_pct,41);
});

test('a late answer in one planning window keeps what was chosen in another',async()=>{
  let answer;
  const storage=memory(),api={demandDefaults:()=>new Promise(resolve=>{answer=resolve;})};
  const waiting=new DemandPanel({api,document:fakeDocument,storage}),used=panel(storage);
  const defaults=waiting.readWeightDefaults();
  used.state={...used.state,scope:['VP001','VP002']};
  answer({vertiports:[],schedule_planning:{fato_headway_s:85}});await defaults;
  const next=panel(storage);
  assert.deepEqual(next.state.scope,['VP001','VP002']);
  assert.deepEqual(next.state.schedule_planning,{fato_headway_s:85});
  used.state={...used.state,scope:[]};
  assert.deepEqual(panel(storage).state.scope,[],'taken out on purpose');
});

test('a list that lacks decks for a moment takes none of the chosen ones away',()=>{
  const storage=memory(),planner=panel(storage),decks=ids=>ids.map(id=>({id,layout:{}}));
  planner.setCatalog(decks(['a','b','c']));
  planner.state={...planner.state,scope:['a','b']};
  planner.setCatalog([]);assert.deepEqual(planner.state.scope,[]);
  planner.setCatalog(decks(['a','b','c']));assert.deepEqual(planner.state.scope,['a','b']);
  assert.deepEqual(panel(storage).state.scope,['a','b']);
  planner.setCatalog([]);planner.setScope([]);planner.setCatalog(decks(['a','b']));
  assert.deepEqual(planner.state.scope,[],'nothing comes back after 모두 해제');
});
