import {platformWebResource} from './web_resource_paths.mjs';
// The AAM single flight as one way in (2026-12-17): one list of AAM aircraft for the map's panel and the flight
// desk, the planned flight asked for from the desk in one pass, and the map's bar taken by that flight the way a
// flight room's bar is. The panel's own behaviour is in simulation_start.test.mjs, the launch in flight_plan.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument,build} from './shell_dom.mjs';
import {RETIRED,aircraftFor,flies,limitOf,singleFlightAircraft} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js';
import {FLIGHT_VIEWS,SingleFlightBar} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_bar.js';
import {CONTROL_MODES,planRequest} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/plan_setup.js';
import {aircraftOptions} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/model_studio.js';
import {AppTopbar} from '../../../platform/web/shell/app_topbar.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');

const LOOKS=[
  {id:'kp2a_v04',exterior:'wheels',name:'KP2A',preview:'/visual-assets/aircraft/civilian/kp2a/practice.webp'},
  {id:'kp2a_v04',exterior:'skid',name:'KP2A-SKID',preview:'/visual-assets/aircraft/civilian/kp2a_skid/practice.webp'},
  {id:'kp2c_v21',exterior:undefined,name:'KP2C',preview:'/x.webp'}];
const model=(id,name,seats,label)=>({id,name,passenger_capacity:seats,flight_model:{label,rotor_count:4,tilt_count:2}});
const OPTIONS={
  visual_models:[model('kp2a_skid','KP2A-SKID',4,'KP-2A, VDT 값'),model('projectairsim_airtaxi','AirTaxi',2,'쿼드 틸트, 1,600 kg'),model('x_57','X-57',4,'전방 2로터 틸트'),
    model('joby_s4','Joby S4',4,'Joby S4, 6로터 틸트'),model('kp2a','KP-2A',4,'KP-2A, VDT 값'),model('amvlab_evtol','EVTOL',6,'AMVLab 6인승')],
  vertiports:[{id:'A',name:'여의도'},{id:'B',name:'잠실'},{id:'C',name:'외딴곳'}],
  reachable:{A:['B'],B:['A'],C:[]},defaults:{passengers:2},
};

test('the single flight lists AAM airframes: the KP-2 line with every way, the others with the planned flight, KP2C gone',()=>{
  const list=singleFlightAircraft({looks:LOOKS,options:OPTIONS,thumbnail:id=>'/thumb/'+id});
  assert.deepEqual(list.map(row=>row.name),['KP2A','KP2A-SKID','에어택시','Joby S4','AMVLab 6인승','X-57']);
  assert.deepEqual(RETIRED,['kp2c_v21']);
  assert.equal(list.some(row=>row.id==='kp2c_v21'),false);
  const [wheels,skid,taxi,joby,amv,x57]=list;
  // The wheeled KP-2A is also the planned flight's KP-2A; it is listed once.
  assert.deepEqual([wheels.key,wheels.plan,wheels.data,wheels.ways],['kp2a_v04','kp2a',true,['together','manual','auto','plan']]);
  assert.deepEqual([skid.key,skid.plan,skid.ways],['kp2a_v04:skid','kp2a_skid',['together','manual','auto','plan']]);
  assert.deepEqual([taxi.key,taxi.id,taxi.plan,taxi.data,taxi.ways],['plan:projectairsim_airtaxi',null,'projectairsim_airtaxi',false,['plan']]);
  assert.equal(taxi.preview,'/visual-assets/aircraft/civilian/projectairsim_airtaxi/practice.webp');
  assert.equal(amv.capacity,6);assert.equal(joby.note,'Joby S4, 6로터 틸트');
  // What is not of the line-up is a concept airframe, after the line-up, with its library picture.
  assert.deepEqual([x57.concept,x57.preview,taxi.concept],[true,'/thumb/x_57',false]);
  assert.equal(singleFlightAircraft({looks:LOOKS,options:OPTIONS,language:'en'})[2].name,'AirTaxi');
  // A way an aircraft does not have says why.
  assert.equal(flies(joby,'manual'),false);assert.equal(limitOf(joby,'manual'),'KP2 계열 전용');
  assert.equal(limitOf(skid,'plan'),'');assert.equal(limitOf(wheels,'plan'),'');
  assert.equal(aircraftFor(list,skid,'plan'),skid);
  const reverse=singleFlightAircraft({looks:[LOOKS[1],LOOKS[0]],options:OPTIONS});
  assert.deepEqual(reverse.slice(0,2).map(row=>[row.key,row.plan]),[[skid.key,'kp2a_skid'],[wheels.key,'kp2a']]);
  const legacy=singleFlightAircraft({looks:LOOKS,options:{visual_models:OPTIONS.visual_models.slice(1)}});
  assert.equal(limitOf(legacy[1],'plan'),'계획 비행 미지원');
  assert.equal(aircraftFor(legacy,legacy[1],'plan'),legacy[0]);
  assert.equal(aircraftFor(list,joby,'plan'),joby);
  // Either catalogue alone still gives a list.
  assert.deepEqual(singleFlightAircraft({looks:LOOKS}).map(row=>row.ways.includes('plan')),[false,false]);
  assert.deepEqual(singleFlightAircraft({options:OPTIONS}).map(row=>row.name).slice(0,2),['에어택시','Joby S4']);
});

test('the flight desk no longer offers the retired aircraft, and its data stays in the catalogue for the saved tests',()=>{
  const catalog={models:[{id:'kp2a_v04',name:'KP2A',exteriors:[{exterior:'wheels',name:'KP2A'},{exterior:'skid',name:'KP2A-SKID'}]},
    {id:'kp2c_v21',name:'KP2C'}]};
  assert.deepEqual(aircraftOptions(catalog).map(row=>row.key),['kp2a_v04','kp2a_v04:skid']);
  assert.equal(catalog.models.length,2);
  const desk=read('domains/uam/vehicle_vdt/model_studio.js');
  assert.match(desk,/if \(!aircraftOptions\(this\.catalog\)\.some\(row => row\.id === id\)\) return;/,'a retired aircraft cannot be switched to');
  assert.match(desk,/if \(aircraftOptions\(this\.catalog\)\.some\(row => row\.id === this\.setup\.aero\)\) \{/,'nor offered from its donor AeroDB');
});

test('the planned flight is asked for with the chosen aircraft, mode, ends and passengers, or says what is missing',()=>{
  const list=singleFlightAircraft({looks:LOOKS,options:OPTIONS});
  const joby=list.find(row=>row.plan==='joby_s4'),skid=list[1];
  assert.deepEqual(CONTROL_MODES.map(mode=>[mode.id,mode.name]),[['autopilot','자동 비행'],['manual','수동 비행']]);
  assert.deepEqual(planRequest(joby,{control_mode:'autopilot',from:'A',to:'B',passengers:3},OPTIONS),
    {request:{visual_asset_id:'joby_s4',from_vertiport:'A',to_vertiport:'B',passengers:3}});
  assert.deepEqual(planRequest(joby,{control_mode:'manual',from:'A',to:'B',passengers:0},OPTIONS).request,
    {visual_asset_id:'joby_s4',from_vertiport:'A',to_vertiport:'B',passengers:0,control_mode:'manual'});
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
  // What gives way to the flight is said in the style sheet: the day's windows, the long settings and the layer list.
  const css=read('shell/app_sidebar.css');
  assert.match(css,/#app-topbar\[data-flight\]\{[^}]*& \.app-topbar__tools>\.app-topbar__tool,\s*& \.app-topbar__panel \.app-topbar__more-list,\s*& \.app-topbar__quick>:is\(\[data-for="settings"\],\[data-for="layer-uam"\]\)\{display:none!important\}/);
  bar.destroy();
});

test("the flight's bar names its aircraft, offers the flight room's viewpoints and reads what is pressed back from the page",()=>{
  const {document,window,rail,timers}=barPage(),calls=[];
  const bar=new AppTopbar({document,window,rail,footer:[],onBack:()=>calls.push('tasks')}).mount();
  bar.show(SHOWN);
  let view='free',routes=true;
  const flight=new SingleFlightBar({document,window,topbar:bar,actions:{
    back:()=>calls.push('back'),view:id=>{calls.push('view:'+id);view=id;},currentView:()=>view,
    replay:()=>calls.push('replay'),pilot:()=>calls.push('pilot'),data:()=>calls.push('data'),
    routesShown:()=>routes,toggleRoutes:()=>{routes=!routes;calls.push('routes');}}});
  assert.deepEqual(FLIGHT_VIEWS.map(([id,name])=>[id,name]),[['free','자유 시점'],['heading','진행 방향 고정'],['cockpit','조종석'],['map','추적 해제']]);
  flight.show({name:'Joby S4'});
  assert.equal(bar.backLabel.textContent,'단일 비행');
  assert.match(bar.flightViews.textContent,/기체Joby S4/);
  assert.match(bar.flightViews.textContent,/시점자유 시점/);
  const controls=()=>bar.flightList.children.map(node=>node.getAttribute('data-flight-control'));
  assert.deepEqual(controls(),['replay','data','routes']);
  assert.equal(document.getElementById('single-flight-views').parentNode,document.body);
  // A viewpoint chosen is asked of the page; what the bar shows is what the page then says.
  flight.viewItems.get('heading').onclick();
  assert.deepEqual(calls,['view:heading']);
  assert.equal(flight.viewName.textContent,'진행 방향 고정');
  assert.equal(flight.viewItems.get('heading').getAttribute('aria-pressed'),'true');
  view='cockpit';timers[0]();assert.equal(flight.viewName.textContent,'조종석','the page changed it (the cockpit key)');
  flight.routes.onclick();assert.equal(flight.routes.getAttribute('aria-pressed'),'false');
  bar.flightList.children[0].onclick();bar.flightList.children[1].onclick();
  assert.deepEqual(calls.slice(1),['routes','replay','data']);
  bar.back.onclick();assert.equal(calls.at(-1),'back');
  // A flight flown by hand is seen from its cockpit: its controls are the pilot's, with no viewpoint menu.
  flight.show({name:'Joby S4',manual:true});
  assert.deepEqual(controls(),['pilot','data','routes']);
  assert.equal(document.getElementById('single-flight-views'),null);
  assert.doesNotMatch(bar.flightViews.textContent,/시점/);
  flight.hide();
  assert.equal(bar.flight,null);assert.equal(bar.backLabel.textContent,'작업 목록');
  assert.equal(flight.shown,false);
  flight.show({name:'UAM0059',fleet:true});
  assert.equal(bar.backLabel.textContent,'작업 목록');
  assert.equal(bar.root.getAttribute('data-fleet'),'true');
  assert.equal(bar.root.getAttribute('data-flight'),null);
  assert.equal(bar.flightList.children.length,0);
  for(const choice of ['free','heading','cockpit','focus','map']){
    flight.viewItems.get(choice).onclick();
    assert.equal(calls.at(-1),'view:'+choice);
  }
  flight.hide();
  assert.equal(bar.root.getAttribute('data-fleet'),null);
  bar.destroy();
});

test('the planned flight starts from the desk in one pass behind its own loading, and the map bar follows the flight',()=>{
  const app=read('app.js'),studio=read('domains/uam/vehicle_vdt/flight_sim_studio.js'),loading=read('shell/workspace_loading.js');
  // The desk asks the map; the map covers the screen, launches, closes the desk and plays.
  assert.match(studio,/plan: \[\['mode', '모드'\], \['plan', '비행 조건'\], \['flight', '비행'\]\]/);
  assert.match(studio,/kit\.button\('시뮬레이션 시작', \(\) => this\.startPlan\(\)/);
  assert.match(studio,/await this\.plan\.start\(request, \{aircraft: setup\.aircraft\}\);/);
  assert.match(app,/const cover=covers\.open\('plan',\{language,manual,detail:aircraft\?\.name\?\?''/);
  assert.match(app,/await owner\.launch\(request,\{onStage:stage=>cover\.planStage\(stage\)\}\);/);
  assert.match(app,/studioShell\.close\(\);\s*mainWorkspace\.minimize\(\{focus:false\}\);\s*syncReplayDisplay\(owner,owner\.displayedPlan\);/);
  assert.match(app,/if\(!manual\)owner\.play\(\);/);
  assert.match(app,/finally\{cover\.close\(\);releaseMap\(\);\}/);
  // No review step, no window of its own and no new tab on the way.
  for(const source of [studio,read('domains/uam/vehicle_vdt/plan_setup.js'),read('domains/uam/planning/single_flight_bar.js')]){
    assert.doesNotMatch(source,/window\.open\(|showModal\(|target=_blank/);
    assert.deepEqual(source.split('\n').filter(line=>line.includes('·')),[],'no middle dot');
  }
  // The cover's three steps are the plan, the flight (or the pilot's seat) and the scene.
  assert.match(loading,/\['비행 계획', manual \? '기체 배치' : '비행 계산', '3D 장면'\]/);
  assert.match(loading,/const current = \{plan: 0, fly: 1, record: 1, terrain: 2, scene: 2, ready: 3\}\[stage\];/);
  assert.match(loading,/kind === 'plan' \? \(english \? 'Back to flight setup' : '비행 조건으로'\)/);
  // The bar is told whenever the flight on the map changes.
  assert.match(app,/function syncReplayDisplay\(owner,plan\)\{[\s\S]{0,200}syncSingleFlightBar\(owner,plan\);/);
  assert.match(app,/singleFlightBar\.show\(\{manual:!owner\.recorded,/);
});
