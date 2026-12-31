// The two design pages, 버티포트 and 항로, as they are used (design_page.js, DESIGN.md v3): one bar with the document, three
// steps, the state and one 실행; one panel; one strip; saving by itself; 지난 결과 after a change; opening, copying, deleting.
import {checkWords} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/check_words.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {emptyDesign,addItem,addLink} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {VertiportStudio} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js';
import {turnaroundFlow,sketchOf} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/turnaround_flow.js';
import {DesignPage} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_page.js';
import {RouteStudio} from '../../../solutions/aam/integrated_operations/ui/route_studio/route_studio.js';
import {areasOf,regionOf} from '../../../solutions/aam/integrated_operations/ui/route_studio/facility_catalog.js';
import {pathThrough} from '../../../solutions/aam/integrated_operations/ui/route_studio/route_pictures.js';
import {partsOf,starterNetwork,emptyNetwork,addVertiport,connect,fixOf,turnFix} from '../../../solutions/aam/integrated_operations/ui/route_studio/network_model.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
const settled=()=>new Promise(resolve=>setTimeout(resolve,0));
function documentThatHears(){
  const events=[];class Heard{constructor(type,init){this.detail=init?.detail;}}
  const make=tag=>{const node=new FakeElement(tag);node.listeners={};node.addEventListener=(type,fn)=>{(node.listeners[type]??=[]).push(fn);};node.removeEventListener=()=>{};
    node.prepend=(...nodes)=>{const rest=node.children;node.children=[];node.append(...nodes,...rest);};
    node.replaceWith=other=>{node.before(other);node.remove();};node.focus=()=>{};
    Object.defineProperty(node,'firstElementChild',{get(){return this.children[0]??null;}});return node;};
  const document={...fakeDocument,body:make('body'),createElement:make,createElementNS:(_ns,tag)=>make(tag),defaultView:{CustomEvent:Heard,setTimeout:()=>0,clearTimeout(){}},
    dispatchEvent:event=>{events.push(event.detail);return true;}};
  return {document,events,heard:()=>events.splice(0).map(detail=>detail.kind).filter(Boolean)};
}
const texts=(root,selector)=>root.querySelectorAll(selector).map(node=>node.textContent);
const press=(root,label)=>{const hit=root.querySelectorAll('button').find(node=>node.textContent===label||node.getAttribute('aria-label')===label);assert.ok(hit,label);hit.click();};
const typed=(root,label,value)=>{const field=root.querySelectorAll('input').find(node=>node.getAttribute('aria-label')===label);assert.ok(field,label);field.value=String(value);field.onchange({target:field});};

const operations={hours:16,turnaround:[{id:'deboard',label:'승객 내림',seconds:120,charger:false}],landing_s:60,takeoff_s:45,fato_buffer_s:15,stand_buffer_s:30,
  taxi_speed_mps:1.5,priority:'arrival_first',ground_rule:'one_per_link',fato_rule:'independent',initial_aircraft:1,initial_ready_s:0,
  initial_stands:[{stand:'G1',ready_s:0}],departure_hold_s:0,max_hold_s:null,demand_per_hour:null,seats:6,load_factor:.8};
function deck(name='시험 데크'){
  let d=emptyDesign(name);
  d=addItem(d,'fato',0,40).design;d=addItem(d,'stand',-20,0).design;d=addItem(d,'stand',20,0).design;d=addItem(d,'node',0,0).design;
  d=addLink(d,'F1','J1').design;d=addLink(d,'J1','G1').design;return addLink(d,'J1','G2').design;
}
function vertiport(api={}){
  const heard=documentThatHears(),timers=[],calls=[],log=name=>(...args)=>{calls.push([name,...args]);};
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');host.studioFrame={views,tools,key:'vertiport',scene(){}};
  const s=new VertiportStudio({document:heard.document,window:{},host,realScene:false,setTimer:fn=>timers.push(fn),clearTimer(){},
    api:{check:async()=>({checks:[]}),layout:async()=>({layout:null}),studies:async()=>({studies:[]}),presets:async()=>({presets:[]}),
      create:async body=>{log('create')(body);return {study:{id:'S1'}};},update:async(id,body)=>{log('update')(id,body);return {study:{id}};},remove:async id=>{log('remove')(id);},...api}});
  s.options={operations,fees:{currency:'KRW'},design:{styles:[],vehicle_classes:[],patterns:[]},priorities:[],ground_rules:[],fato_rules:[],limits:{turnaround_steps:12}};
  s.load(deck(),[],{operations:structuredClone(operations),fees:{currency:'KRW'}});
  return {s,views,tools,timers,calls,...heard};
}
function routes(api={}){
  const heard=documentThatHears(),timers=[],calls=[];
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');host.studioFrame={views,tools,key:'routes',scene(){}};
  const s=new RouteStudio({document:heard.document,window:{},host,setTimer:fn=>timers.push(fn),clearTimer(){},
    api:{check:async()=>({checks:[]}),footprint:()=>new Promise(()=>{}),studies:async()=>({studies:[]}),create:async body=>{calls.push(['create',body]);return {study:{id:'R1'}};},
      update:async(id,body)=>{calls.push(['update',id,body]);return {study:{id}};},remove:async id=>{calls.push(['remove',id]);},...api}});
  s.options={traffic:{daily_flights:600,start_minutes:390,end_minutes:1290,seed:1,terminal_mps:47,takeoff_s:14,landing_s:23,departure_separation_s:60,arrival_separation_s:90,
    link_separation_m:1500,turnaround_s:600,arrival_management:'hold',max_hold_s:1800,seats:4,load_factor:.8,on_time_s:300,cruise_mps:60},arrival_management:[{id:'hold',label:'공중 대기'}],hourly_departure_pct:Array(24).fill(1)};
  s.traffic=structuredClone(s.options.traffic);s.load(starterNetwork(),[]);
  return {s,views,tools,timers,calls,...heard};
}

test('the deck and route covers advance after options and the drawing, without claiming the first view',async()=>{
  for(const {s} of [vertiport(),routes()]){
    const steps=[];
    s.host.studioFrame.loadProgress=share=>steps.push(share);
    s.api.options=async()=>{assert.deepEqual(steps,[]);return s.options;};
    s.api.template=async()=>({design:deck(),checks:[]});
    s.loadBackdrop=async()=>{};
    await s.start();
    assert.ok(steps.length>=2);
    assert.ok(steps.every((share,i)=>share>(steps[i-1]??0)&&share<1));
    s.destroy();
  }
});

test('one bar: the document, three steps, the state and one blue 실행; nothing has a second bar, sheet or panel',()=>{
  for(const {s,views,tools} of [vertiport(),routes()]){
    assert.equal(views.querySelectorAll('.adt-bar__name').length,1);
    assert.equal(texts(views,'.adt-seg__item').length||s.steps.length,3);
    assert.equal(tools.querySelectorAll('.adt-btn--primary').length+views.querySelectorAll('.adt-btn--primary').length,1,'one blue button');
    assert.equal(s.root.querySelectorAll('.adt-btn--primary').length,0);
    assert.equal(s.root.querySelectorAll('.adt-panel').length,1,'one panel');
    assert.equal(s.checkChip.textContent,'점검 통과');assert.equal(s.savedWord.hidden,true,'nothing to say of a page nobody touched');
    assert.equal(s.strip.root.hidden,true,'no strip without a replay');
    // 결과 opens only after a run.
    s.setStep('result');assert.equal(s.step,'layout');
    s.setStep('operate');assert.equal(s.root.dataset.step,'operate');assert.equal(s.palette.hidden,true,'the drawing tools go with the drawing step');
    s.destroy();assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving takes its parts out of the bar');
  }
});

test('the tool of the panel has the word of the panel it opens, and the blue button says what it runs',()=>{
  for(const [{s},whole,second] of [[vertiport(),'배치','운영 조건'],[routes(),'항로망','교통']]){
    const tool=()=>s.bar.tool('panel').textContent,head=()=>s.panel.root.querySelector('.adt-panel__title').textContent;
    assert.deepEqual([tool(),head(),s.bar.parts.primary.label,s.bar.parts.primary.short],[whole,whole,'시뮬레이션 시작','시작']);
    s.setStep('operate');assert.equal(tool(),second);
    s.destroy();
  }
});

test('a result of a drawing with open problems says so first, and a press lists those problems',()=>{
  const {s}=vertiport();let opened=null;
  assert.equal(s.doubt([]),null);
  const list=[{level:'error',message:'주기장이 없습니다',ids:[]},{level:'caution',message:'x',ids:[]}],line=s.doubt(list);
  assert.equal(line.textContent,'문제 2건, 결과 참고용');
  s.openChecks=(anchor,rows)=>{opened=[anchor,rows];};line.onclick();assert.deepEqual([opened[0]===line,opened[1]===list],[true,true]);
  s.destroy();
});

test('a change is saved by itself; only when that failed does the word become the button 저장',async()=>{
  let refuse=false;const {s,calls,heard}=vertiport({create:async()=>{if(refuse)throw new Error('x');calls.push(['create']);return {study:{id:'S1'}};}});
  assert.equal(calls.length,0,'opening stores nothing');
  s.editDesign(d=>addItem(d,'stand',50,0).design);
  assert.deepEqual([s.savedWord.hidden,s.savedWord.textContent],[false,'저장 중']);
  await s.save();
  assert.deepEqual([calls.map(call=>call[0]),s.studyId,s.savedWord.textContent,s.saveButton.hidden],[['create'],'S1','저장됨',true]);
  s.editDesign(d=>({...d,name:'다른 이름'}));await s.save();assert.equal(calls.at(-1)[0],'update');
  heard();s.studyId=null;refuse=true;s.editDesign(d=>({...d,name:'또'}));await s.save();
  assert.deepEqual([s.saveButton.hidden,s.savedWord.hidden,heard()],[false,true,['ntf.error']]);
  s.destroy();
});

test('a run opens 결과 with its arrival heard; a change makes it 지난 결과, and one overtaken by an edit or failed shows nothing',async()=>{
  const answer=()=>({checks:[],design:deck(),operations,resources:{fatos:[],stands:[],links:[]},summary:{movements_per_hour:24,turns_per_hour:12},timeline:{window_s:100,flights:[]}});
  let run=async()=>answer();
  const {s,events}=vertiport({analyze:()=>run()});s.paintResult=()=>{};
  await s.run();
  const done=events.find(event=>event.kind==='ntf.done');
  assert.ok(done.elapsedMs>=0&&done.elapsedMs<3000);assert.equal(s.step,'result');
  assert.equal(s.notice.textContent,'',s.notice.title);
  assert.deepEqual([s.staleChip.hidden,s.strip.root.hidden,s.bar.main?.textContent??'다시 시작'],[true,false,'다시 시작']);
  // Its pads are counted per second from here: play and pause are heard as a switch.
  s.setStep('operate');s.setOps({landing_s:70});
  assert.deepEqual([s.staleChip.hidden,s.staleChip.textContent],[false,'지난 결과']);
  events.length=0;run=async()=>{s.operations={...s.operations};return answer();};await s.run();
  assert.equal(events.some(event=>event.kind==='ntf.done'),false,'the conditions changed under it');
  run=async()=>{throw new Error('x');};await s.run();assert.equal(events.some(event=>event.kind==='ntf.done'),false);assert.match(s.notice.textContent,/시뮬레이션 실패/);
  s.destroy();
});

test('the replay is a switch: heard when it starts and stops, not when it cannot start or runs out',()=>{
  const {s,heard}=vertiport(),frames=[];
  s.window={requestAnimationFrame:fn=>frames.push(fn),cancelAnimationFrame(){}};s.showMoment=()=>{};
  Object.assign(s,{result:{design:deck(),operations,timeline:{window_s:86400,flights:[]}},step:'result',stale:false});s.next=()=>{};
  heard();s.togglePlayback();s.togglePlayback();assert.deepEqual(heard(),['ui.on','ui.off']);
  s.stale=true;s.togglePlayback();assert.deepEqual([s.play.playing,heard()],[false,[]]);
  s.stale=false;frames.length=0;s.play.t=86339;s.play.speed=120;s.togglePlayback();
  frames.shift()(0);frames.shift()(500);assert.equal(s.play.t,86399);
  frames.shift()(1000);assert.deepEqual([s.play.t,s.play.playing,heard()],[86400,false,['ui.on']],'it ran out by itself, unheard');
  s.togglePlayback();assert.equal(s.play.t,0,'and starts over');
  s.destroy();
});

test('the drawing is heard once when it stops passing, and a press in the list of problems shows the place',async()=>{
  const wrong=[{level:'error',code:'x',message:'G1 유도로 없음',ids:['G1']}];let answer=wrong;
  const {s,heard}=vertiport({check:async()=>({checks:answer})});await s.runCheck();await s.runCheck();
  assert.deepEqual(heard(),['ui.deny'],'once, not again while it stays wrong');
  assert.equal(s.checkChip.textContent,'문제 1건');
  s.setStep('operate');s.showPlace(wrong[0]);assert.deepEqual([s.step,s.selected],['layout','G1']);
  heard();s.removeSelected();assert.deepEqual([s.design.stands.length,heard()],[1,['ui.remove']]);
  s.removeSelected();assert.deepEqual(heard(),[],'nothing chosen, nothing heard');s.destroy();
});

test('step 2 of 버티포트: the turn in its order, and an aircraft parked by a press on its stand',()=>{
  const {s}=vertiport();s.setStep('operate');
  const rows=s.panel.body.querySelectorAll('li').filter(node=>node.className==='tf-row').map(node=>node.dataset.key);
  assert.deepEqual(rows,['hold','landing_s','fato_buffer_s','taxi_in','taxi_speed','step0','departure_hold_s','taxi_out','takeoff_s','stand_buffer_s']);
  typed(s.panel.body,'이륙 허가 대기',90);assert.equal(s.operations.departure_hold_s,90);
  s.pick('G2');assert.deepEqual(s.operations.initial_stands.map(place=>place.stand),['G1','G2']);
  s.pick('G1');assert.deepEqual(s.operations.initial_stands.map(place=>place.stand),['G2']);
  s.destroy();
});

test('the rows of the turn: an empty limit is no limit; names, chargers and choices are set in place',()=>{
  const heard=[],page=Object.assign(new DesignPage(),{document:documentThatHears().document,folds:new Map()});
  const flow=turnaroundFlow(page,{title:'한 대가 도는 순서',items:[
    {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:null,unit:'분',blank:'제한 없음',onChange:v=>heard.push(['hold',v])},
    {key:'landing',group:'도착',kind:'landing',label:'착륙',value:60,unit:'초',seconds:60,onChange:v=>heard.push(['landing',v])},
    {key:'charge',group:'주기장',kind:'charge',label:'충전',value:10,unit:'분',seconds:600,rename:text=>heard.push(['name',text]),charger:{on:true,onChange:on=>heard.push(['charger',on])},remove:()=>heard.push(['remove'])},
    {key:'out',group:'출발',kind:'ground',label:'지상 이동',fixed:'36초'}],onAdd:()=>heard.push(['add'])});
  assert.equal(flow.querySelectorAll('.tf-bar__part').length,2,'only what takes time is on the bar');
  typed(flow,'최대 공중 대기','');typed(flow,'최대 공중 대기',5);
  const name=flow.querySelectorAll('input').find(node=>node.value==='충전');name.value='급속 충전';name.onchange({target:name});
  press(flow,'단계 추가');
  assert.deepEqual(heard,[['hold',null],['hold',5],['name','급속 충전'],['add']]);
  assert.match(flow.textContent,/36초/);
});

test('an installed vertiport opens whole: deck, parked aircraft, floor; it becomes a study of its own at the first change',async()=>{
  const preset={design:{...deck(),name:'여의도'},checks:[],operations,fees:{},terminal:{floor:{width_m:182,depth_m:128},facilities:[]},source:{id:'VP001'}};
  const item={id:'VP001',name:'여의도',region:'서울권',stands:2,fatos:1,sketch:sketchOf(deck())};
  const {s,calls}=vertiport({presets:async()=>({presets:[item,{...item,id:'VP021',name:'태화강역',region:'울산권'}]}),preset:async()=>preset});
  await s.loadDocuments();
  const groups=s.documentGroups();assert.deepEqual(groups.map(group=>group.label),['저장한 설계','서울권','울산권']);
  await groups[1].items[0].open();await settled();
  assert.deepEqual([s.design.name,s.terminal.floor.width_m,s.studyId,calls.length],['여의도',182,null,0]);
  s.destroy();
});

test('the network that is flown with is shown, not edited; a copy of it is an own design',async()=>{
  const {s,calls}=routes({existing:async()=>({network:{...starterNetwork(),name:'서울 항로망'},checks:[]}),});
  await s.openStudy('existing');
  assert.deepEqual([s.documentName,s.locked,s.dirty],['운항 항로망',true,false]);
  const [mine,used]=s.documentGroups();assert.deepEqual([mine.label,used.label,used.items[0].current],['내 설계','운항에 사용',true]);
  assert.ok(used.more.textContent.includes('다중 운용에서 편집'));
  press(s.panel.root,'복제해서 설계');await settled();
  assert.deepEqual([s.locked,s.documentName,s.dirty],[false,'운항 항로망 복사',true]);
  await s.save();assert.deepEqual(calls.map(call=>call[0]),['create']);
  await s.removeDocument();assert.deepEqual([calls.at(-1),s.studyId],[['remove','R1'],null]);
  s.destroy();
});

test('places outside the criteria stand in the panel and in the state, and one press turns the points to their traffic',()=>{
  let network=emptyNetwork();for(const longitude of [126.9,127,127.1])network=addVertiport(network,{latitude:37.5,longitude},{name:'가'+longitude,preset:'split'}).network;
  const ids=network.vertiports.map(port=>port.id);network=connect(network,ids[0],ids[1]).network;network=connect(network,ids[1],ids[2]).network;
  const exit=fixOf(network,ids[0],'exit').id,{s}=routes();
  s.load(turnFix(network,exit,0),[{level:'warning',code:'criteria_turn',message:'가 출항점 선회각 122°, 기준 120° 이하',ids:[exit]}]);
  assert.deepEqual(texts(s.panel.body,'.dp-verdict'),['상승 구간충족','선회각1곳 벗어남','간격충족']);
  assert.match(s.checkRows(s.checks).at(-1).label,/^고치기/);
  press(s.panel.body,'고치기: 입출항 방향 맞춤');
  assert.deepEqual(s.network.nodes.find(node=>node.id===exit),network.nodes.find(node=>node.id===exit));assert.equal(s.history.canUndo,true);
  s.destroy();
});

test('a chosen route shows its heights from pad to pad: under the map while drawing, nowhere else',()=>{
  const {s}=routes(),link=s.network.links.find(item=>item.segment==='F');
  const path=pathThrough(s.network,link.id);
  assert.deepEqual([path[0].pad,path.at(-1).pad,path[0].altitude,path[1].altitude],[true,true,0,304.8]);
  assert.ok(path.at(-1).metres>path[1].metres);
  s.pick(link.id);assert.equal(s.profileBox.hidden,false);
  s.setStep('operate');assert.equal(s.profileBox.hidden,true);s.destroy();
});

test('the areas of the installed vertiports are whole networks to start from',()=>{
  assert.deepEqual(['수도권','서울 도심','울산','울산 실증','부산'].map(regionOf),['서울권','서울권','울산권','울산권',null]);
  const port=(id,group)=>({id,group,latitude:37,longitude:127});
  assert.deepEqual(areasOf(fakeDocument,[port('a','수도권'),port('b','울산'),port('c','울산 실증'),port('d','부산')]).map(area=>[area.name,area.ids.join('')]),
    [['서울권','a'],['울산권','bc'],['울산','b'],['울산 실증','c'],['전체','abc']]);
});

test('the pages keep only which document was open, poll nothing, ask in the page and have no blur, middle dot or old word',()=>{
  const base='solutions/aam/integrated_operations/ui/';
  const files=['vertiport_studio/design_page.js','vertiport_studio/vertiport_studio.js','vertiport_studio/turnaround_flow.js','route_studio/route_studio.js','route_studio/traffic_editor.js','route_studio/facility_catalog.js','route_studio/route_pictures.js'];
  const all=files.map(file=>read(base+file)).join('\n');
  assert.equal(all.match(/localStorage/g).length,2,'read and written at one place, the id of the document only');
  assert.doesNotMatch(all,/sessionStorage|setInterval|\.confirm\(|·/);
  assert.doesNotMatch(all,/'[^']*(이착륙장|게이트|비행체|시드|입력 변경됨)[^']*'/);
  for(const file of ['vertiport_studio/design_page.css','route_studio/route_studio.css','route_studio/traffic_editor.css','route_studio/facility_catalog.css'])assert.doesNotMatch(read(base+file),/backdrop-filter/,file);
  assert.match(read('platform/web/index.html'),/vertiport_studio\/design_page\.css/);
});

test('the document of last time is opened again, and a new one takes its place once it is saved',async()=>{
  const kept=new Map(),{s}=vertiport({options:async()=>({operations,fees:{currency:'KRW'}}),study:async id=>({study:{id,design:deck('어제 데크'),checks:[],operations,fees:{currency:'KRW'}}}),
    template:async()=>({design:deck('새 버티포트'),checks:[]})});
  s.window={localStorage:{getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value),removeItem:key=>kept.delete(key)}};
  await s.start();assert.equal(s.documentName,'새 버티포트');
  s.editDesign(d=>({...d,deck_height_m:5}));await s.save();assert.deepEqual([...kept.values()],['S1']);
  await s.start();assert.equal(s.documentName,'어제 데크');assert.equal(s.studyId,'S1');
});
test('what the hand draws stays where it is: no fitting by itself after the first mark',()=>{
  const {s}=vertiport();s.plan.fit();assert.equal(s.plan.view.fitted,true);
  s.plan.commit(addItem(s.design,'stand',90,90).design);const seen={...s.plan.view};
  s.refit();s.plan.setLayout(null);assert.deepEqual(s.plan.view,seen);
});
test('a run that cannot be made says so shortly, and the word goes with the next change',()=>{
  const {s}=vertiport();s.checks=[{level:'error',message:'주기장이 없습니다',ids:[]}];let opened=0;s.openChecks=()=>{opened++;};
  s.runFailed(new Error('x'));assert.equal(opened,1);assert.equal(s.notice.textContent,'시뮬레이션 실패');
  s.checks=[];s.runFailed(new Error('x'));assert.equal(s.notice.dataset.tone,'danger');s.touch();assert.equal(s.notice.hidden,true);
});
test('networks far apart are looked at one by one, the largest first',()=>{
  let n=emptyNetwork();for(const [latitude,longitude] of [[35.55,129.3],[37.5,127],[37.55,127.05]])n=addVertiport(n,{latitude,longitude}).network;
  assert.deepEqual(partsOf(n).map(p=>[p.name,p.vertiports.length]),[['서울권',2],['울산권',1]]);assert.ok(partsOf(n)[0].nodes.length);
  const {s}=routes();assert.equal(s.choice.root.hidden,true);s.load(n,[]);assert.equal(s.choice.root.hidden,false);
  assert.equal(s.map.partOf().name,'서울권');s.setView('all');assert.equal(s.map.partOf(),undefined);
});
test('the checks are short rows, and what has no rule stands as it came',()=>{
  assert.equal(checkWords('F2에서 G1로 가는 길이 없습니다'),'F2 → G1 유도로 없음');
  assert.equal(checkWords('안산에서 나가는 출항 경로가 없습니다'),'안산 출항 경로 없음');
  assert.equal(checkWords('안산 → 수서 항로가 없습니다'),'안산 → 수서 항로 없음');
  assert.equal(checkWords('수서에 착륙할 수 있는 FATO가 없습니다'),'수서 착륙 FATO 없음');
  assert.equal(checkWords('그 밖에 이어지지 않은 구간 3개'),'그 밖에 이어지지 않은 구간 3개');
});
