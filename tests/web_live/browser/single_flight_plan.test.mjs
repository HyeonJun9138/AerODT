import {platformWebResource} from './web_resource_paths.mjs';
// The AAM single flight as one way in (2026-12-17): one list of AAM aircraft for the map's panel and the flight
// desk, the planned flight asked for from the desk in one pass, and the map's bar taken by that flight the way a
// flight room's bar is. The panel's own behaviour is in simulation_start.test.mjs, the launch in flight_plan.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument,build} from './shell_dom.mjs';
import {PLAN_GROUPS,RETIRED,aircraftFor,calmOnly,conceptName,flies,plannedAircraft,recordedAircraft} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js';
import {MAP_VIEW,SingleFlightBar} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_bar.js';
import {CHASE_WAYS,FLIGHT_VIEWS,viewChoices} from '../../../visualization/web/flight_views.js';
import {flightTiles} from '../../../solutions/aam/integrated_operations/ui/planning/flight_tiles.js';
import {CONTROL_MODES,PlanSetup,planRequest} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/plan_setup.js';
import {aircraftOptions} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/model_studio.js';
import {AppTopbar} from '../../../platform/web/shell/app_topbar.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');

const model=(id,name,seats,label)=>({id,name,passenger_capacity:seats,flight_model:{label,rotor_count:4,tilt_count:2}});
const OPTIONS={
  visual_models:[model('kp2a_skid','KP2A-SKID',4,'KP-2A, VDT 값'),model('projectairsim_airtaxi','AirTaxi',2,'쿼드 틸트, 1,600 kg'),model('x_57','X-57',4,'전방 2로터 틸트'),
    model('joby_s4','Joby S4',4,'Joby S4, 6로터 틸트'),model('kp2a','KP-2A',4,'KP-2A, VDT 값'),model('amvlab_evtol','EVTOL',6,'AMVLab 6인승')],
  vertiports:[{id:'A',name:'여의도'},{id:'B',name:'잠실'},{id:'C',name:'외딴곳'}],
  reachable:{A:['B'],B:['A'],C:[]},defaults:{passengers:2},
};

test('a planned flight lists its own aircraft by the names of the shelf: AAM, own designs, concept aircraft',()=>{
  const own={...model('lab_1',' 내 날개',2,'자체 모델'),electric_design:true,preview_url:'/api/v1/flight-lab/models/lab_1.png'};
  const list=plannedAircraft({...OPTIONS,visual_models:[own,...OPTIONS.visual_models]});
  assert.deepEqual(list.map(row=>[row.name,row.group]),[['KP2A','aam'],['KP2A-SKID','aam'],['에어택시','aam'],['Joby S4','aam'],
    ['AMVLab 6인승','aam'],[' 내 날개','own'],['X-57','concept']]);
  const [wheels,,taxi,joby,amv,mine,x57]=list;
  assert.deepEqual([wheels.key,wheels.plan,wheels.preview],['kp2a','kp2a','/visual-assets/aircraft/civilian/kp2a/practice.webp']);
  assert.equal(taxi.preview,'/visual-assets/aircraft/civilian/projectairsim_airtaxi/practice.webp');
  assert.equal(x57.preview,'/visual-assets/aircraft/civilian/x_57/practice.webp');
  assert.equal(mine.preview,own.preview_url);assert.equal(mine.owned,true);assert.equal(amv.capacity,6);
  assert.equal(plannedAircraft(OPTIONS,'en')[2].name,'AirTaxi');
  assert.deepEqual(PLAN_GROUPS.map(([id])=>id),['aam','own','concept']);
  assert.equal(conceptName('NASA Tiltduct (직결)'),'NASA Tiltduct 직결');
  assert.deepEqual(plannedAircraft({visual_models:[model('nasa_tiltduct_direct','NASA Tiltduct (직결)',4,''),model('nasa_tiltduct_cross','NASA Tiltduct (교차축)',4,'')]},'en')
    .map(row=>row.name),['NASA Tiltduct direct drive','NASA Tiltduct cross-shaft'],'no Korean on the English page');
  // Every concept aircraft the server names, by the words the English page has for them.
  const named=Object.keys(JSON.parse(readFileSync(new URL('../../../platform/web/language/en/uam_server_a.json',import.meta.url),'utf8'))).filter(name=>/^NASA .+\(.+\)$/u.test(name));
  assert.ok(named.length>=3);
  for(const name of named)assert.doesNotMatch(conceptName(name,'en'),/[가-힣]/u);
  assert.ok(flies(joby,'plan'));assert.equal(flies(joby,'manual'),false);
  assert.equal(aircraftFor(list,joby,'plan'),joby);assert.equal(aircraftFor(list,{key:'gone'},'plan'),wheels);
  // The automatic flight of the KP-2 line is flown in still air; by hand it takes the wind like the others.
  assert.deepEqual([calmOnly(wheels,'autopilot'),calmOnly(wheels,'manual'),calmOnly(joby,'autopilot')],[true,false,false]);
  // A record keeps the library's name with its engine behind it; the list calls the aircraft as the shelf does.
  assert.deepEqual(recordedAircraft('Joby S4 (Joby S4, 6로터 틸트)',OPTIONS),{name:'Joby S4',preview:joby.preview});
  assert.deepEqual(recordedAircraft('KP-2A (KP-2A, VDT 값)',OPTIONS),{name:'KP2A',preview:wheels.preview});
  assert.deepEqual(recordedAircraft('옛 기체 (시험)',OPTIONS),{name:'옛 기체',preview:null});
  assert.deepEqual(plannedAircraft(null),[]);
});

test('the flight desk no longer offers the retired aircraft, and its data stays in the catalogue for the saved tests',()=>{
  const catalog={models:[{id:'kp2a_v04',name:'KP2A',exteriors:[{exterior:'wheels',name:'KP2A'},{exterior:'skid',name:'KP2A-SKID'}]},
    {id:'kp2c_v21',name:'KP2C'}]};
  assert.deepEqual(RETIRED,['kp2c_v21']);
  assert.deepEqual(aircraftOptions(catalog).map(row=>row.key),['kp2a_v04','kp2a_v04:skid']);
  assert.equal(catalog.models.length,2);
  const desk=read('domains/uam/vehicle_vdt/model_studio.js');
  assert.match(desk,/if \(!aircraftOptions\(this\.catalog\)\.some\(row => row\.id === id\)\) return;/,'a retired aircraft cannot be switched to');
  assert.match(desk,/if \(aircraftOptions\(this\.catalog\)\.some\(row => row\.id === this\.setup\.aero\)\) \{/,'nor offered from its donor AeroDB');
});

test('the planned flight is asked for with the chosen aircraft, mode, ends and passengers, or says what is missing',()=>{
  const list=plannedAircraft(OPTIONS);
  const joby=list.find(row=>row.plan==='joby_s4'),skid=list[1];
  assert.deepEqual(CONTROL_MODES.map(mode=>[mode.id,mode.name]),[['autopilot','자동 비행'],['manual','수동 비행']]);
  assert.deepEqual(planRequest(joby,{control_mode:'autopilot',from:'A',to:'B',passengers:3},OPTIONS),
    {request:{visual_asset_id:'joby_s4',from_vertiport:'A',to_vertiport:'B',passengers:3,flight_weather:undefined}});
  assert.deepEqual(planRequest(joby,{control_mode:'manual',from:'A',to:'B',passengers:0},OPTIONS).request,
    {visual_asset_id:'joby_s4',from_vertiport:'A',to_vertiport:'B',passengers:0,control_mode:'manual',flight_weather:undefined});
  assert.equal(planRequest(joby,{from:'A',to:'B',passengers:5},OPTIONS).field,'passengers');
  assert.match(planRequest(joby,{from:'A',to:'B',passengers:NaN},OPTIONS).problem,/0명부터 4명/);
  assert.match(planRequest(joby,{from:'C',to:'A',passengers:1},OPTIONS).problem,/출발지와 도착지/);
  for(const control_mode of ['manual','autopilot']){
    const {request}=planRequest(skid,{from:'A',to:'B',passengers:4,control_mode},OPTIONS);
    assert.equal(request.visual_asset_id,'kp2a_skid');
    assert.equal(request.control_mode??'autopilot',control_mode);
  }
  assert.match(planRequest({plan:null},{from:'A',to:'B',passengers:1},OPTIONS).problem,/계획 비행 기체/);
});

test('a design saved after the page was read is waited for, no other aircraft is flown in its place',async()=>{
  const document=miniDocument(),own={...model('lab_1','내 날개',2,'자체 모델'),electric_design:true};
  let served=OPTIONS,answer=()=>served,changed=0;
  const service={aircraft:async(_,asked)=>plannedAircraft(await asked),options:async()=>answer(),preview:async()=>null};
  const window={AbortController,localStorage:{getItem:()=>null,setItem(){}},setTimeout:()=>1,clearTimeout(){}};
  const kit={document,english:false,button:text=>build(document,['button',{},text])};
  const setup=new PlanSetup({kit,window,service,choice:{key:'kp2a'},onChange:()=>{changed++;}});
  // The page's drawing is not what is asked here.
  setup.paint=()=>{setup.painted=setup.aircraft?.key;};
  document.body.append(setup.render());await new Promise(done=>setTimeout(done));
  assert.deepEqual([setup.ready,setup.aircraft.key],[true,'kp2a']);
  setup.choose({key:'joby_s4'});
  assert.deepEqual([setup.ready,setup.painted],[true,'joby_s4']);
  let arrive;served={...OPTIONS,visual_models:[own,...OPTIONS.visual_models]};
  answer=()=>new Promise(done=>{arrive=()=>done(served);});
  const before=changed;
  setup.choose({key:'lab_1'});
  assert.deepEqual([setup.ready,changed],[false,before+1],'the start is locked until the list has it');
  document.body.append(setup.render());await Promise.resolve();
  arrive();await new Promise(done=>setTimeout(done));
  assert.deepEqual([setup.ready,setup.aircraft.plan,setup.painted],[true,'lab_1',setup.aircraft.key]);
  setup.leave();
});

test('the page of a planned flight opens the weather window of every other screen and names what is chosen there',()=>{
  const document=miniDocument(),told=new Set();
  let words='한낮, 맑음',opened=0;
  const service={aircraft:async()=>[],options:async()=>OPTIONS,preview:async()=>null,
    scene:{words:()=>words,open:()=>{opened++;},watch:tell=>{told.add(tell);return()=>told.delete(tell);}}};
  const window={AbortController,localStorage:{getItem:()=>null,setItem(){}},setTimeout:()=>1,clearTimeout(){}};
  const select=(options,value,change)=>build(document,['select',{}]);
  const kit={document,english:false,select,icon:()=>build(document,['svg.icon',{}]),seg:()=>build(document,['div',{}]),button:text=>build(document,['button',{},text])};
  const setup=new PlanSetup({kit,window,service,choice:null,onChange(){}});
  setup.options=OPTIONS;setup.list=plannedAircraft(OPTIONS);
  const card=setup.conditionsCard(setup.list[0]);
  const field=card.querySelectorAll('div').find(node=>node.getAttribute('data-field')==='weather'),pick=field.querySelector('button');
  assert.deepEqual([field.querySelector('span').textContent,pick.textContent,pick.getAttribute('aria-haspopup')],['날씨','한낮, 맑음','dialog']);
  pick.click();assert.equal(opened,1);
  words='밤, 비 60 mm/h';for(const tell of told)tell();
  assert.deepEqual([pick.textContent,pick.getAttribute('aria-label')],['밤, 비 60 mm/h','날씨와 시간: 밤, 비 60 mm/h']);
  // Drawn again there is one listener, and none once the page is left.
  setup.conditionsCard(setup.list[0]);assert.equal(told.size,1);
  setup.leave();assert.equal(told.size,0);
});

test('after a reload the aircraft and the way of flying are the ones chosen before',async()=>{
  const document=miniDocument(),kept=new Map(),storage={getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value)};
  const service={aircraft:async(_,asked)=>plannedAircraft(await asked),options:async()=>OPTIONS,preview:async()=>null};
  const window={AbortController,localStorage:storage,setTimeout:()=>1,clearTimeout(){}};
  const kit={document,english:false,button:text=>build(document,['button',{},text])};
  const open=async()=>{
    const setup=new PlanSetup({kit,window,service,choice:null,onChange(){}});
    setup.paint=()=>{};document.body.append(setup.render());await new Promise(done=>setTimeout(done));
    return setup;
  };
  const first=await open();
  assert.equal(first.aircraft.key,'kp2a');
  first.choose({key:'joby_s4'});first.draft.control_mode='manual';first.keep();first.leave();
  const second=await open();
  assert.deepEqual([second.aircraft.key,second.draft.control_mode],['joby_s4','manual']);
  second.leave();
  // An aircraft that is no longer offered leaves the first one of the list.
  kept.set('aerodt.single.plan.v1',JSON.stringify({key:'gone',control_mode:'manual'}));
  assert.equal((await open()).aircraft.key,'kp2a');
});

// The map's bar and its rail, as far as a flight needs them.
function barPage(){
  const document=miniDocument();
  const tool=(id,label)=>['li',{},[`button#${id}.rail-button`,{title:label,'aria-label':label},['svg.icon',{}],['span',{},label]]];
  for(const spec of [['nav#rail',{},['ul.rail-nav',{},tool('mode-simulation','시뮬레이션 설정'),tool('mode-analysis','운항 분석')]],
    ['div#clock',{}],['div#layers',{}]])document.body.append(build(document,spec));
  const timers=[];
  const window={innerWidth:1440,requestAnimationFrame(){return 1;},cancelAnimationFrame(){},
    setInterval:callback=>{timers.push(callback);return timers.length;},clearInterval:id=>{timers[id-1]=null;}};
  document.defaultView=window;
  return {document,window,timers,rail:document.querySelector('#rail .rail-nav')};
}
const SHOWN={solution:{id:'design_analysis',label:'OpsSim'},item:{id:'operations',label:'가상 통합 운용',opens:'operations'},back:{label:'작업 목록'}};

test('one flight takes the map bar as a flight room does, and hands it back as it was',()=>{
  const {document,window,rail}=barPage(),went=[];
  const bar=new AppTopbar({document,window,rail,footer:[],onBack:()=>went.push('tasks')}).mount();
  bar.show(SHOWN);
  assert.equal(bar.backLabel.textContent,'작업 목록');
  assert.equal(bar.flightViews.hidden,true);
  const tag=document.createElement('span'),control=document.createElement('button');
  bar.setFlight({back:{label:'단일 비행',title:'비행을 닫고 단일 비행 설정으로',go:()=>went.push('single')},views:[tag],controls:[control]});
  assert.equal(bar.root.getAttribute('data-flight'),'true');
  assert.equal(bar.backLabel.textContent,'단일 비행');
  bar.back.onclick();assert.deepEqual(went,['single']);
  assert.equal(tag.parentNode,bar.flightViews);assert.equal(bar.flightViews.hidden,false);
  assert.equal(control.parentNode,bar.flightList);assert.equal(bar.flightList.hidden,false);
  assert.ok(bar.controlItems().includes(control));
  // The workspace showing itself again does not take the way back from the flight.
  bar.show(SHOWN);assert.equal(bar.backLabel.textContent,'단일 비행');
  bar.setFlight(null);
  assert.equal(bar.root.getAttribute('data-flight'),null);
  assert.equal(bar.backLabel.textContent,'작업 목록');
  bar.back.onclick();assert.deepEqual(went,['single','tasks']);
  assert.equal(bar.flightViews.hidden,true);assert.equal(bar.flightViews.children.length,0);
  assert.equal(bar.flightList.children.length,0);
  // What gives way to the flight is said in the style sheet: the day's windows, and nothing of what every flight has.
  const css=read('shell/app_sidebar.css');
  assert.match(css,/#app-topbar\[data-flight\]\{[^}]*& \.app-topbar__tools>\.app-topbar__tool,\s*& \.app-topbar__panel \.app-topbar__more-list\{display:none!important\}/);
  bar.destroy();
});

test('the menu of the views is made in one place: the number, the name, and under them the two ways behind the aircraft',()=>{
  const asked=[];
  const {views,ways,nodes}=viewChoices(miniDocument(),(ko,en)=>en,{onView:id=>asked.push(id),onWay:id=>asked.push('chase '+id)});
  assert.deepEqual([...views].map(([id,node])=>[id,node.getAttribute('aria-keyshortcuts'),node.textContent,node.title]),
    FLIGHT_VIEWS.map(view=>[view.id,view.key,view.en,`${view.en} (${view.key})`]));
  assert.deepEqual([...ways.values()].map(node=>node.textContent),CHASE_WAYS.map(way=>way.en));
  assert.deepEqual(nodes.map(node=>[node.className,node.getAttribute('aria-label')]),[['flight-views','Flight views'],['flight-ways','Chase']]);
  assert.deepEqual([...nodes[0].children],[...views.values()]);
  views.get('top').onclick();ways.get('free').onclick();
  assert.deepEqual(asked,['top','chase free']);
});

test("the flight's bar names its aircraft and offers the one list of views, with the numbers of their keys",()=>{
  const {document,window,rail,timers}=barPage(),calls=[];
  const bar=new AppTopbar({document,window,rail,footer:[],onBack:()=>calls.push('tasks')}).mount();
  bar.show(SHOWN);
  let view='chase',way='heading',has=['pilot','chase','fpv','ground','top'];
  const flight=new SingleFlightBar({document,window,topbar:bar,actions:{
    back:()=>calls.push('back'),view:id=>{calls.push('view:'+id);view=id;},currentView:()=>view,views:()=>has,
    chase:id=>{calls.push('chase:'+id);way=id;view='chase';},chaseWay:()=>way,find:()=>calls.push('find')}});
  flight.show({name:'Joby S4',route:'여의도 출발, 잠실 도착'});
  assert.equal(bar.backLabel.textContent,'비행 시뮬레이션');
  assert.deepEqual([...bar.flightViews.querySelectorAll('.app-topbar__flight-tag')].map(tag=>tag.textContent),['Joby S4','여의도 출발, 잠실 도착'],'the aircraft, then the way');
  assert.match(bar.flightViews.textContent,/시점추적/);
  const rows=()=>flight.menu.querySelector('.flight-views').children.filter(node=>!node.hidden)
    .map(node=>node.textContent+(node.getAttribute('aria-keyshortcuts')??''));
  assert.deepEqual(rows(),['조종석1','추적2','기체 카메라3','육안4','상공5','지도로']);
  // Under the views the two ways of 추적, the one held to the heading first: the list of the flight room, made in one place.
  const ways=flight.menu.querySelector('.flight-ways').children[1].children,pressed=()=>ways.map(node=>node.getAttribute('aria-pressed'));
  assert.deepEqual(ways.map(node=>node.textContent),['진행 방향 고정','자유 시점']);
  assert.deepEqual(CHASE_WAYS.map(one=>one.ko),['진행 방향 고정','자유 시점']);
  assert.deepEqual(pressed(),['true','false']);
  assert.equal(document.getElementById('single-flight-views').parentNode,document.body);
  assert.equal(bar.flightList.children.length,0,'the photo and the film are in 촬영 of the menu, as in a flight room');
  // A view chosen is asked of the page; what the bar shows is what the page then says.
  flight.viewItems.get('top').onclick();
  assert.deepEqual(calls,['view:top']);assert.equal(flight.viewName.textContent,'상공');
  assert.deepEqual(pressed(),['true','false']);
  ways[1].onclick();assert.equal(calls.at(-1),'chase:free');assert.equal(flight.viewName.textContent,'추적');
  assert.deepEqual(pressed(),['false','true']);
  view='pilot';timers[0]();assert.equal(flight.viewName.textContent,'조종석','the page changed it (key 1)');
  // An aircraft without a seat leaves a gap: the others keep their numbers.
  has=['chase','fpv','ground','top'];view='chase';timers[0]();
  assert.deepEqual(rows(),['추적2','기체 카메라3','육안4','상공5','지도로']);
  bar.back.onclick();assert.equal(calls.at(-1),'back');
  // A record played again leads back to the list it was opened from.
  flight.show({name:'Joby S4',replay:true});
  assert.equal(bar.backLabel.textContent,'비행 기록');assert.match(bar.root.textContent,/다시 보기/);
  flight.hide();
  assert.equal(bar.flight,null);assert.equal(bar.backLabel.textContent,'작업 목록');
  assert.equal(flight.shown,false);
  // One aircraft of a day: the same list with 기체 찾기 before it, and the day keeps its own way back.
  has=['pilot','chase','fpv','ground','top'];
  flight.show({name:'UAM0059',fleet:true});
  assert.equal(bar.backLabel.textContent,'작업 목록');
  assert.equal(bar.root.getAttribute('data-fleet'),'true');
  assert.equal(bar.root.getAttribute('data-flight'),null);
  assert.equal(flight.menu.children[0].textContent,'기체 찾기');flight.menu.children[0].onclick();assert.equal(calls.at(-1),'find');
  for(const choice of [...FLIGHT_VIEWS.map(one=>one.id),MAP_VIEW.id]){
    flight.viewItems.get(choice).onclick();
    assert.equal(calls.at(-1),'view:'+choice);
  }
  flight.hide();
  assert.equal(bar.root.getAttribute('data-fleet'),null);
  bar.destroy();
});

test('a single flight is photographed and filmed from its controls, and the bar says how long it films',()=>{
  const {document,window,rail,timers}=barPage(),calls=[];
  const bar=new AppTopbar({document,window,rail,footer:[],onBack:()=>{}}).mount();
  bar.show(SHOWN);
  let filmed='';
  const flight=new SingleFlightBar({document,window,topbar:bar,actions:{views:()=>['chase'],currentView:()=>'chase',
    photo:()=>calls.push('photo'),film:()=>{calls.push('film');filmed=filmed?'':'00:00';},filmed:()=>filmed}});
  flight.show({name:'KP2A'});
  // 촬영 of the menu (flight_tiles.js): the rows are made when the tile is opened, so they say what is true then.
  let camera=null;
  const tiles=flightTiles({document,say:ko=>ko,close:()=>calls.push('close'),actions:{...flight.actions,camera:()=>camera,details:()=>null,flown:()=>false,touch:()=>false}});
  const rows=()=>tiles.capture.rows(),[photo,film]=rows();
  assert.deepEqual(rows().map(node=>[node.textContent,node.getAttribute('aria-keyshortcuts')]),[['사진C','C'],['녹화V','V']]);
  assert.equal(tiles.data.has(),false,'nothing in the middle of the map, no 데이터');
  camera=()=>calls.push('camera');assert.equal(rows()[2].textContent,'기체 카메라');rows()[2].onclick();assert.deepEqual(calls.splice(0),['close','camera']);
  assert.equal(flight.filmSign.hidden,true);
  photo.onclick();film.onclick();timers[0]();
  assert.deepEqual(calls.filter(call=>call!=='close'),['photo','film']);calls.splice(0,calls.length,'photo','film');
  assert.equal(flight.filmSign.hidden,false);filmed='00:12';timers[0]();
  assert.match(flight.filmSign.textContent,/녹화 중00:12/);assert.match(rows()[1].textContent,/녹화 종료/);
  flight.filmSign.onclick();
  assert.deepEqual(calls,['photo','film','film']);assert.equal(flight.filmSign.hidden,true);assert.match(rows()[1].textContent,/^녹화V/);
  // A flight that is closed while it is filmed keeps what there is.
  flight.actions.film();flight.hide();assert.equal(calls.length,5);assert.equal(filmed,'');
  // One aircraft of a day: the day's console has both, and letting go of the aircraft ends no recording of the day.
  filmed='00:40';flight.show({name:'UAM0059',fleet:true});
  assert.equal(bar.flightList.children.length,0);timers.at(-1)();
  flight.hide();assert.equal(calls.length,5);
  bar.destroy();
});

test('a planned flight starts from its page in one press behind one cover, and a replay takes the same way',()=>{
  const app=read('app.js'),loading=read('shell/workspace_loading.js');
  const page=read('domains/uam/planning/plan_page.js'),setup=read('domains/uam/vehicle_vdt/plan_setup.js'),records=read('domains/uam/planning/records_page.js');
  assert.match(page,/시뮬레이션 시작/);
  assert.match(app,/onStart:\(request,aircraft\)=>startPlannedFlight\(request,\{aircraft\}\)/);
  assert.match(app,/onReplay:\(run,shown\)=>startReplay\(run,shown\)/);
  // Both are flown on the map by one function: its cover, the flight, the map, the bar.
  assert.match(app,/work:\(owner,onStage\)=>owner\.launch\(request,\{onStage\}\)/);
  assert.match(app,/work:\(owner,onStage\)=>owner\.replay\(run\.run_id,\{onStage\}\)/);
  assert.equal(app.match(/return flightOnMap\(\{/g).length,2);
  const onMap=app.slice(app.indexOf('const flightOnMap='),app.indexOf('const startPlannedFlight='));
  assert.match(onMap,/covers\.open\('plan',/);assert.match(onMap,/cover\.close\(\)/);
  // No review step, no window of its own and no new tab on the way.
  for(const source of [page,setup,records,read('domains/uam/planning/single_flight_bar.js')]){
    assert.doesNotMatch(source,/window\.open\(|showModal\(|target=_blank|\bconfirm\(/);
    assert.deepEqual(source.split('\n').filter(line=>line.includes('\u00b7')),[],'no middle dot');
  }
  // The cover's three steps are the plan, the flight (or the pilot's seat) and the scene.
  assert.match(loading,/\[replay \? '비행 기록' : '비행 계획', manual \? '기체 배치' : replay \? '지형 높이' : '비행 계산', '3D 지도'\]/);
  assert.match(loading,/const current = \(replay \? \{plan: 0, fly: 0, record: 0, terrain: 1, scene: 2, ready: 3\}/);
  // The bar is told whenever the flight on the map changes.
  assert.match(app,/function syncReplayDisplay\(owner,plan\)\{[\s\S]{0,200}syncSingleFlightBar\(owner,plan\);/);
  // An automatic flight and a replay begin behind the aircraft, a flight by hand in its seat.
  assert.match(onMap,/firstView|chase|pilot/);
});
