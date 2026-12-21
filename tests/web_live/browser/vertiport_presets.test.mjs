// VertiSim and TrafficSim presets (2026-12-16): the installed vertiports as whole studies to start from, the aircraft
// already parked when the day starts, the turnaround typed in as one strip, the passenger floor fitted under the deck,
// and TrafficSim's areas (서울권, 울산권). See ADR 20261216_vertiport_route_presets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {emptyDesign,addItem,addLink} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {turnaroundFlow,taxiLengths,sketchOf,deckSketch,spell} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/turnaround_flow.js';
import {VertiportStudio,parkedOn} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js';
import {replayMoment} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/playback.js';
import {regionOf} from '../../../solutions/aam/integrated_operations/ui/route_studio/facility_catalog.js';
import {RouteStudio} from '../../../solutions/aam/integrated_operations/ui/route_studio/route_studio.js';
import {renderTrafficEditor} from '../../../solutions/aam/integrated_operations/ui/route_studio/traffic_editor.js';
import {StudioKit} from '../../../solutions/aam/integrated_operations/ui/studio_kit.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
// Elements that keep their listeners, so a press on the deck drawing can be made.
const listening={...fakeDocument,
  createElement(tag){return withListeners(new FakeElement(tag));},
  createElementNS(_namespace,tag){return withListeners(new FakeElement(tag));}};
function withListeners(node){
  node.listeners={};node.addEventListener=(type,fn)=>{(node.listeners[type]??=[]).push(fn);};node.removeEventListener=()=>{};
  return node;
}
const all=(root,predicate)=>[...root.walk()].filter(predicate);
const kit=Object.assign(new StudioKit(),{document:listening});

// A deck: one landing pad, one departure pad, two stands, all through a junction 30 m away.
function deck(){
  let d=emptyDesign('T');
  d=addItem(d,'fato',0,40).design;d=addItem(d,'fato',40,40).design;
  d=addItem(d,'stand',-30,0).design;d=addItem(d,'stand',30,0).design;d=addItem(d,'node',0,0).design;
  d={...d,fatos:[{...d.fatos[0],role:'landing'},{...d.fatos[1],role:'takeoff'}]};
  for(const [a,b] of [['F1','J1'],['F2','J1'],['J1','G1'],['J1','G2']])d=addLink(d,a,b).design;
  return d;
}

test('the taxi a deck makes is measured over its drawn links, never through another pad',()=>{
  const d=deck(),lengths=taxiLengths(d);
  // F1 to J1 is 40 m, J1 to either stand 30 m: 70 m in; out, each stand to F2 is 30 + 56.6 m.
  assert.equal(Math.round(lengths.in_m),70);
  assert.equal(Math.round(lengths.out_m),Math.round(30+Math.hypot(40,40)));
  const cut={...d,links:d.links.filter(l=>l.to!=='G2'&&l.from!=='G2')};
  assert.equal(Math.round(taxiLengths(cut).in_m),70,'a stand with no way to it is left out of the mean');
  assert.deepEqual(taxiLengths(emptyDesign('none')),{in_m:null,out_m:null});
  assert.deepEqual([spell(45),spell(600),spell(605),spell(NaN)],['45초','10분','10분 5초','—']);
});

test('the turnaround strip keeps the order of the day and one size for every box, whatever it holds',()=>{
  const heard=[];
  const flow=turnaroundFlow(kit,{items:[
    {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:null,unit:'분',blank:'제한 없음',onChange:v=>heard.push(['hold',v])},
    {key:'landing',group:'도착',kind:'landing',label:'착륙',value:60,unit:'초',seconds:60,note:'FATO 점유',onChange:v=>heard.push(['landing',v])},
    {key:'charge',group:'주기장',kind:'charge',label:'충전',value:10,unit:'분',seconds:600,rename:text=>heard.push(['name',text]),
      toggle:{label:'충전기',on:true,onChange:on=>heard.push(['charger',on])},remove:()=>heard.push(['remove'])},
    {key:'way',group:'출발',kind:'air',label:'도착 혼잡',choice:[{id:'hold',label:'공중 대기'},{id:'ground_delay',label:'출발 전 대기'}],value:'hold',
      onChange:v=>heard.push(['way',v])},
    {key:'out',group:'출발',kind:'ground',label:'지상 이동',fixed:'36초'},
  ],onAdd:()=>heard.push(['add'])});
  const groups=all(flow,n=>n.className==='tf-group').map(n=>n.dataset.group);
  assert.deepEqual(groups,['도착','주기장','출발']);
  // Only what takes time is on the bar, each part as long as it lasts; the total is theirs.
  const parts=all(flow,n=>n.className==='tf-bar__part');
  assert.deepEqual(parts.map(n=>n.title??n.attributes.title),['착륙 1분','충전 10분']);
  assert.equal(all(flow,n=>n.className==='tf-total')[0].textContent,'총 소요 시간 11분');
  // Every box has its head, its value and its foot, empty or not: they are one size (vertiport_studio.css .tf-items).
  const boxes=all(flow,n=>n.className==='tf-item');
  assert.equal(boxes.length,5);
  for(const box of boxes)assert.deepEqual(box.children.map(c=>c.className),['tf-item__head','tf-item__value','tf-item__foot'],box.dataset.key);
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  assert.match(css,/\.tf-items\{[^}]*grid-auto-rows:96px/);
  assert.match(css,/\.tf-item\{[^}]*height:100%/);
  // An empty limit is no limit; a number is a number; the name, the charger and the way are typed in place.
  const hold=all(flow,n=>n.tagName==='INPUT'&&n.attributes['aria-label']==='최대 공중 대기')[0];
  hold.value='';hold.onchange();hold.value='5';hold.onchange();
  const name=all(flow,n=>n.tagName==='INPUT'&&n.attributes['aria-label']==='충전 단계 이름')[0];
  name.value='급속 충전';name.onchange({target:name});
  const charger=all(flow,n=>n.tagName==='INPUT'&&n.attributes.type==='checkbox')[0];
  charger.checked=false;charger.onchange({target:charger});
  const way=all(flow,n=>n.tagName==='SELECT')[0];way.value='ground_delay';way.onchange();
  all(flow,n=>n.tagName==='BUTTON'&&n.attributes['aria-label']==='충전 단계 빼기')[0].click();
  all(flow,n=>n.tagName==='BUTTON'&&n.textContent==='단계 추가')[0].click();
  assert.deepEqual(heard,[['hold',null],['hold',5],['name','급속 충전'],['charger',false],['way','ground_delay'],['remove'],['add']]);
  assert.equal(all(flow,n=>n.className==='tf-item__fixed')[0].textContent,'36초');
});

test('the parked aircraft of a study saved before stands were named stay on the first stands',()=>{
  const d=deck();
  assert.deepEqual(parkedOn({initial_aircraft:1,initial_ready_s:300,initial_stands:null},d).initial_stands,[{stand:'G1',ready_s:300}]);
  assert.deepEqual(parkedOn({initial_aircraft:0},d).initial_stands,[]);
  const named={initial_stands:[{stand:'G2',ready_s:0}]};
  assert.equal(parkedOn(named,d),named,'named stands are kept as they are');
  // On the small deck drawing a parked stand shows its aircraft, an empty one its name.
  const sketch=sketchOf(d),svg=deckSketch(listening,sketch,{parked:new Set(['G2']),onStand:()=>{}});
  const stands=all(svg,n=>n.className==='tf-deck__stand'||n.attributes.class==='tf-deck__stand');
  assert.deepEqual(stands.map(n=>n.attributes['aria-pressed']),['false','true']);
  assert.ok(all(stands[1],n=>n.attributes.class==='tf-deck__craft').length);
  assert.equal(all(stands[0],n=>n.attributes.class==='tf-deck__id')[0].textContent,'G1');
});

test('an arrival that gives up waiting leaves the landing queue when it goes elsewhere',()=>{
  const d=deck();
  const result={design:d,operations:{landing_s:60,takeoff_s:45,taxi_speed_mps:1.5},timeline:{window_s:3600,flights:[
    {aircraft:'A001',requested_s:0,landing_s:null,diverted_s:300,arrival_fato:null,stand:null}]}};
  assert.equal(replayMoment(result,100).waiting.length,1);
  assert.equal(replayMoment(result,301).waiting.length,0);
});

function sheetStudio(){
  const preset={design:{...deck(),name:'여의도'},checks:[],operations:{hours:16,turnaround:[{id:'deboard',label:'하기',seconds:120,charger:false}],
    landing_s:60,takeoff_s:45,fato_buffer_s:15,stand_buffer_s:30,taxi_speed_mps:1.5,priority:'arrival_first',ground_rule:'one_per_link',
    fato_rule:'independent',initial_aircraft:1,initial_ready_s:0,initial_stands:[{stand:'G1',ready_s:0}],departure_hold_s:0,max_hold_s:null,
    demand_per_hour:null,seats:6,load_factor:.8},fees:{currency:'KRW'},terminal:{name:'여의도 터미널',floor:{width_m:182,depth_m:128},facilities:[]},
    source:{id:'VP001',name:'여의도',group:'수도권',region:'서울권'}};
  const sketch=sketchOf(deck());
  const calls=[];
  const api={presets:async()=>{calls.push('list');return {presets:[
      {id:'VP001',name:'여의도',group:'수도권',region:'서울권',stands:2,fatos:2,style:'rooftop',deck_height_m:30,vehicle_d_m:16,size_m:[188,125],sketch},
      {id:'VP021',name:'태화강역',group:'울산 실증',region:'울산권',stands:2,fatos:2,style:'elevated',deck_height_m:20,vehicle_d_m:12,size_m:[142,95],sketch}]};},
    preset:async id=>{calls.push(id);return preset;},check:async()=>({checks:[]}),layout:async()=>({layout:null})};
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');
  host.studioFrame={views,tools,key:'vertiport',scene:()=>{}};
  const s=new VertiportStudio({document:listening,window:{},host,api,realScene:false,setTimer:()=>0,clearTimer:()=>{}});
  s.options={operations:preset.operations,fees:{},design:{styles:[],vehicle_classes:[],patterns:[]},priorities:[],ground_rules:[],fato_rules:[],limits:{turnaround_steps:12}};
  s.operations=structuredClone(preset.operations);s.fees={};
  return {s,views,calls};
}

test('VertiSim offers the installed vertiports by area, and one press opens one whole: deck, parked aircraft, floor',async()=>{
  const {s,views,calls}=sheetStudio();
  // 프리셋 stands in the bar beside 저장, and keeps its word on a narrow bar longer than the other file buttons.
  assert.ok(views.querySelector('.vs-doc').children.includes(s.presetButton));
  assert.match(s.presetButton.className,/vs-doc__preset/);
  assert.match(read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css'),/\.vs-doc__preset[^{]*>span\{display:inline\}/);
  await s.renderPresets();
  const cards=()=>all(s.presetPanel,n=>n.className==='vs-preset');
  assert.deepEqual(cards().map(n=>n.dataset.preset),['VP001'],'one area at a time, the first first');
  const areas=all(s.presetPanel,n=>n.tagName==='BUTTON'&&/권 \d/.test(n.textContent));
  assert.deepEqual(areas.map(n=>n.textContent),['서울권 1','울산권 1']);
  areas[1].click();
  assert.deepEqual(cards().map(n=>n.dataset.preset),['VP021']);
  areas[0].click();
  cards()[0].click();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(calls,['list','VP001']);
  assert.equal(s.design.name,'여의도');
  assert.deepEqual(s.operations.initial_stands,[{stand:'G1',ready_s:0}]);
  assert.equal(s.terminal.floor.width_m,182,'the passenger floor comes with it, fitted to the deck');
  assert.equal(s.source.id,'VP001');
  assert.equal(s.status.textContent,'여의도 프리셋');
});

test('운영 설정 is one rectangle: the strip across the top, three columns under it ending on one line',()=>{
  const {s}=sheetStudio();
  s.load(deck(),[],{operations:s.operations,fees:s.fees});
  s.renderOperate();
  assert.match(s.operatePane.className,/vs-form--ops/);
  assert.deepEqual(s.operatePane.children.map(n=>n.dataset.slot),['flow','parked','demand','rules','fees']);
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  for(const rule of ['.vs-form--ops>[data-slot=flow]{grid-column:1/-1','.vs-form--ops>[data-slot=parked]{grid-column:1;grid-row:2/4',
    '.vs-form--ops>[data-slot=fees]{grid-column:3;grid-row:2/4'])assert.ok(css.includes(rule),rule);
  // The strip: 도착, 주기장, 출발, with the taxi measured on this deck and the new holds.
  const flow=s.operatePane.children[0],keys=all(flow,n=>n.className==='tf-item').map(n=>n.dataset.key);
  assert.deepEqual(keys,['hold','landing','fato_buffer','taxi_도착','step0','departure_hold','taxi_출발','takeoff','stand_buffer']);
  const hold=all(flow,n=>n.tagName==='INPUT'&&n.attributes['aria-label']==='이륙 허가 대기')[0];
  hold.value='90';hold.onchange();assert.equal(s.operations.departure_hold_s,90);
  // A press on a stand of the small deck parks an aircraft there or takes it away.
  const parked=s.operatePane.children[1];
  const stand=id=>all(parked,n=>n.attributes?.['aria-label']?.startsWith(id+' '))[0];
  stand('G2').listeners.click[0]();
  assert.deepEqual(s.operations.initial_stands.map(p=>p.stand),['G1','G2']);
  const g1=all(s.operatePane.children[1],n=>n.attributes?.['aria-label']?.startsWith('G1 '))[0];g1.listeners.click[0]();
  assert.deepEqual(s.operations.initial_stands.map(p=>p.stand),['G2']);
  const ready=all(s.operatePane,n=>n.tagName==='INPUT'&&n.attributes['aria-label']==='G2 남은 턴어라운드')[0];
  ready.value='15';ready.onchange();
  assert.deepEqual(s.operations.initial_stands,[{stand:'G2',ready_s:900}]);
});

test('TrafficSim names its areas as the operator does and lays its settings out the same way',()=>{
  assert.deepEqual(['수도권','서울 도심','울산','울산 실증','부산'].map(regionOf),['서울권','서울권','울산권','울산권',null]);
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');
  host.studioFrame={views,tools,key:'routes',scene:()=>{}};
  const s=new RouteStudio({document:listening,window:{},host,api:{},setTimer:()=>0,clearTimer:()=>{}});
  assert.equal(s.catalogButton.textContent,'프리셋');assert.match(s.catalogButton.className,/vs-doc__preset/);
  const traffic={daily_flights:600,start_minutes:390,end_minutes:1290,weights:{},seed:1,cruise_mps:66.9,terminal_mps:47.3,takeoff_s:14,landing_s:23,
    departure_separation_s:60,arrival_separation_s:90,link_separation_m:1500,turnaround_s:600,arrival_management:'hold',max_hold_s:1800,seats:4,
    load_factor:.8,on_time_s:300,taxi_speed_mps:1.5};
  s.options={traffic,arrival_management:[{id:'hold',label:'공중 대기'},{id:'ground_delay',label:'출발 전 대기'}],hourly_departure_pct:Array(24).fill(1)};
  s.traffic=structuredClone(traffic);
  s.history.reset({...s.network,vertiports:[{id:'VP1',name:'가',stands:8},{id:'VP2',name:'나',stands:3}]});
  renderTrafficEditor(s);
  assert.deepEqual(s.operatePane.children.map(n=>n.dataset.slot),['flow','plan','fleet','separation','hours','weights','other','actions']);
  const flow=s.operatePane.children[0];
  assert.deepEqual(all(flow,n=>n.className==='tf-group').map(n=>n.dataset.group),['도착','주기장','출발']);
  const typed=(label,value)=>{const input=all(flow,n=>n.tagName==='INPUT'&&n.attributes['aria-label']===label)[0];input.value=String(value);input.onchange();};
  typed('턴어라운드',12);typed('최대 공중 대기',20);typed('착륙 간격',120);
  assert.deepEqual([s.traffic.turnaround_s,s.traffic.max_hold_s,s.traffic.arrival_separation_s],[720,1200,120]);
  // Under the automatic fleet, how many aircraft start the day on the ground: half of each vertiport's stands, at least one.
  assert.equal(all(s.operatePane,n=>n.className==='rs-fleet-count')[0].textContent,'5대');
  assert.match(read('solutions/aam/integrated_operations/ui/route_studio/traffic_editor.css'),/\.vs-form\.vs-form--traffic\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
});
