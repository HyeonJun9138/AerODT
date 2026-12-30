import {platformWebResource} from './web_resource_paths.mjs';
// The AAM single flight as one way in (2026-12-17): one list of AAM aircraft for the map's panel and the flight
// desk, the planned flight asked for from the desk in one pass, and the map's bar taken by that flight the way a
// flight room's bar is. The panel's own behaviour is in simulation_start.test.mjs, the launch in flight_plan.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pageDocument} from './page_dom.mjs';
import {RETIRED,conceptName,flies,plannedAircraft,recordedAircraft} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js';
import {SingleFlightBar} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_bar.js';
import {tracePath} from '../../../solutions/aam/integrated_operations/ui/planning/flight_info.js';
import {closeMenu} from '../../../platform/web/design_system/parts.js';
import {aircraftOptions} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/model_studio.js';
import {PageBar} from '../../../platform/web/shell/page_bar.js';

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
  assert.deepEqual(list.map(row=>[row.name,row.group]),[['KP-2A','aam'],['KP-2A 스키드','aam'],['에어택시','aam'],['Joby S4','aam'],
    ['AMVLab','aam'],[' 내 날개','own'],['X-57','concept']]);
  const [wheels,,taxi,joby,amv,mine,x57]=list;
  assert.deepEqual([wheels.key,wheels.plan,wheels.preview],['kp2a','kp2a','/visual-assets/aircraft/civilian/kp2a/practice.webp']);
  assert.equal(taxi.preview,'/visual-assets/aircraft/civilian/projectairsim_airtaxi/practice.webp');
  assert.equal(x57.preview,'/visual-assets/aircraft/civilian/x_57/practice.webp');
  assert.equal(mine.preview,own.preview_url);assert.equal(mine.owned,true);assert.equal(amv.capacity,6);
  assert.equal(plannedAircraft(OPTIONS,'en')[2].name,'AirTaxi');
  assert.equal(conceptName('NASA Tiltduct (직결)'),'NASA Tiltduct 직결');
  assert.deepEqual(plannedAircraft({visual_models:[model('nasa_tiltduct_direct','NASA Tiltduct (직결)',4,''),model('nasa_tiltduct_cross','NASA Tiltduct (교차축)',4,'')]},'en')
    .map(row=>row.name),['Tiltduct, direct drive','Tiltduct, cross-shaft'],'no Korean on the English page');
  // Every concept aircraft the server names, by the words the English page has for them.
  const named=Object.keys(JSON.parse(readFileSync(new URL('../../../platform/web/language/en/uam_server_a.json',import.meta.url),'utf8'))).filter(name=>/^NASA .+\(.+\)$/u.test(name));
  assert.ok(named.length>=3);
  for(const name of named)assert.doesNotMatch(conceptName(name,'en'),/[가-힣]/u);
  assert.ok(flies(joby,'plan'));assert.equal(flies(joby,'manual'),false);
  // A record keeps the library's name with its engine behind it; the list calls the aircraft as the shelf does.
  assert.deepEqual(recordedAircraft('Joby S4 (Joby S4, 6로터 틸트)',OPTIONS),{id:'joby_s4',name:'Joby S4',preview:joby.preview});
  assert.deepEqual(recordedAircraft('KP-2A (KP-2A, VDT 값)',OPTIONS),{id:'kp2a',name:'KP-2A',preview:wheels.preview});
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

// The frame of a map page (shell/page_frame.js) with the real bar in it, and the bar's page beside it.
function barPage(actions={}){
  const document=pageDocument(),timers=[],said={};
  const [views,tools,stage]=['div','div','div'].map(tag=>document.createElement(tag));
  document.body.append(views,tools,stage);
  const window={innerWidth:1440,setInterval:callback=>{timers.push(callback);return timers.length;},clearInterval:id=>{timers[id-1]=null;},setTimeout,clearTimeout,
    addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false})};
  document.defaultView=window;
  const topbar={frame:name=>({name,stage,bar:new PageBar({document,views,tools}),title:text=>{said.title=text;},back:(label,go)=>{said.back=label;said.go=go;},
    note:text=>{said.note=text;},clock:on=>{said.clock=on;},guard:fn=>{said.guard=fn;},release:()=>{said.released=true;}})};
  const bar=new SingleFlightBar({document,window,topbar,actions});
  const button=name=>[...views.querySelectorAll('button'),...tools.querySelectorAll('button')].find(node=>(node.getAttribute('aria-label')||node.textContent).startsWith(name));
  const rows=()=>document.querySelector('.adt-menu')?.querySelectorAll('.adt-menu__row')??[];
  // A menu is read as it opens, and closed again.
  const list=name=>{button(name).click();const words=rows().map(node=>node.textContent);closeMenu();document.querySelector('.adt-menu')?.remove();return words;};
  const pick=(name,row)=>{button(name).click();rows().find(node=>node.textContent.startsWith(row)).click();closeMenu();document.querySelector('.adt-menu')?.remove();};
  return {document,bar,said,timers,button,list,pick,tick:()=>timers.at(-1)()};
}

test("the bar of a flight on the map: its name, its aircraft and way, the way back, and the tools of every flight",()=>{
  const calls=[];let view='chase';
  const page=barPage({back:()=>calls.push('back'),view:id=>{calls.push('view:'+id);view=id;},currentView:()=>view,views:()=>['pilot','chase','fpv','ground','top'],
    chase:id=>calls.push('chase:'+id),chaseWay:()=>'heading',weather:()=>calls.push('weather')});
  const {bar,said,list,pick}=page;
  bar.show({kind:'plan',name:'KP-2A',from:'잠실',to:'여의도'});
  assert.deepEqual([said.title,said.back,said.note],['계획 비행','임무 생성','KP-2A, 잠실 → 여의도']);
  assert.deepEqual(list('시점').slice(0,6),['조종석1','추적2','기체 카메라3','지상4','상공5','지도'],'the numbers of their keys');
  pick('시점','상공');assert.deepEqual(calls.splice(0),['view:top']);assert.match(page.button('시점').textContent,/상공/);
  view='pilot';page.tick();assert.match(page.button('시점').textContent,/조종석/,'the page changed it (key 1)');
  assert.equal(list('더보기')[0],'날씨와 시간');
  pick('더보기','날씨와 시간');assert.deepEqual(calls.splice(0),['weather']);
  said.go();assert.deepEqual(calls.splice(0),['back'],'the frame asks by itself (guard)');
  // A record played again leads back to the list it was opened from; an aircraft of a day to its day.
  bar.show({kind:'replay',name:'Joby S4'});assert.deepEqual([said.title,said.back,said.note],['다시 보기','비행 기록','Joby S4']);
  bar.show({kind:'day',name:'KD1187',from:'잠실',to:'김포'});assert.deepEqual([said.title,said.back,said.clock],['직접 조종','다중 운용',true]);
  bar.hide();assert.equal(said.released,true);assert.equal(bar.shown,false);assert.equal(page.timers.at(-1),null);
});

test('photo, film and the camera picture stand in the menus, and the bar says how long it films',()=>{
  const calls=[];let filmed='',camera=null;
  const page=barPage({views:()=>['chase'],currentView:()=>'chase',photo:()=>calls.push('photo'),camera:()=>camera,
    film:()=>{calls.push('film');filmed=filmed?'':'00:00';},filmed:()=>filmed}),{bar,list,pick}=page;
  bar.show({name:'KP-2A'});
  assert.deepEqual(list('촬영'),['사진C','녹화V']);
  pick('촬영','사진');pick('촬영','녹화');assert.deepEqual(calls.splice(0),['photo','film']);
  assert.equal(bar.sign.hidden,false);filmed='00:12';page.tick();assert.match(bar.sign.textContent,/녹화 중00:12/);
  assert.deepEqual(list('촬영'),['사진C','녹화 종료V']);
  bar.sign.click();assert.deepEqual(calls.splice(0),['film']);assert.equal(bar.sign.hidden,true);
  assert.ok(!list('표시').includes('카메라 창'));
  camera={shown:false,press:()=>calls.push('camera')};assert.equal(list('표시')[0],'카메라 창');
  pick('표시','카메라 창');assert.deepEqual(calls.splice(0),['camera']);
  // A flight that is closed while it is filmed keeps what there is.
  bar.actions.film();calls.length=0;bar.hide();assert.deepEqual(calls,['film']);
});

test('the panel of a flight writes what it reads in plain words, and the graph asks for the second that is pressed',()=>{
  const sample={time_s:10,stage:'cruise',position:{altitude_m:340},speed_mps:60,heading_deg:270,battery_pct:80,tilt_deg:90,vertical_speed_mps:-.02};
  const page=barPage({views:()=>['chase'],currentView:()=>'chase',flight:()=>({plan:null,sample,hand:true,name:'KP-2A',recorded:null,height:300,stage:'순항',seek:null})});
  page.bar.show({name:'KP-2A'});page.bar.info.toggle();
  const text=page.document.body.textContent;
  for(const words of ['비행 단계순항','조종직접','지상고300 m','해발고도340 m','대지속도216 km/h','기수 방위270°, 서'])assert.ok(text.includes(words),words);
  assert.ok(!/-0\.0/.test(text));
  assert.match(page.button('비행 정보').getAttribute('aria-pressed')??page.button('비행 정보').getAttribute('aria-expanded'),/true/);
});

test('the graphs of a flight begin where the clock of its strip begins',()=>{
  const samples=[0,10,20,30].map(time_s=>({time_s,position:{altitude_m:time_s},speed_mps:0,battery_pct:100}));
  assert.match(tracePath(samples,sample=>sample.position.altitude_m,30,{from:10}).path,/^M0\.0,[^L]*L[^L]*L[^L]*$/);
  assert.equal(tracePath(samples,sample=>sample.position.altitude_m,30,{from:10}).low,10);
});

test('how the map lies is asked in the view menu, and only while nothing is followed',()=>{
  const calls=[];let view='chase';
  const map={fit:()=>calls.push('fit'),top:()=>calls.push('top'),north:()=>calls.push('north'),flat:()=>calls.push('flat'),isFlat:()=>false};
  const page=barPage({views:()=>['chase'],currentView:()=>view,map});page.bar.show({name:'KP-2A'});
  const list=()=>page.list('시점').join(' ');
  assert.ok(!/수직/.test(list()));view='map';assert.match(list(),/수직.*2D/);
  assert.ok(page.document.body.hasAttribute('data-one-flight'));page.bar.hide();assert.ok(!page.document.body.hasAttribute('data-one-flight'));
});

test('a planned flight starts from its page in one press behind one cover, and a replay takes the same way',()=>{
  const app=read('app.js'),loading=read('shell/workspace_loading.js');
  const mission=name=>readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/mission/'+name,import.meta.url),'utf8');
  const page=mission('mission_page.js'),setup=mission('mission_composer.js'),records=read('domains/uam/planning/records_page.js');
  assert.match(setup,/비행 시작/);
  assert.match(app,/startPlan:\(request,aircraft\)=>startPlannedFlight\(request,\{aircraft\}\)/);
  assert.match(app,/onReplay:\(run,shown\)=>startReplay\(run,shown\)/);
  // Both are flown on the map by one function: its cover, the flight, the map, the bar.
  assert.match(app,/work:\(owner,onStage\)=>owner\.launch\(request,\{onStage\}\)/);
  assert.match(app,/work:\(owner,onStage\)=>owner\.replay\(run\.run_id,\{onStage\}\)/);
  assert.equal(app.match(/=? ?flightOnMap\(\{title/g).length,2);
  const onMap=app.slice(app.indexOf('const flightOnMap='),app.indexOf('const startPlannedFlight='));
  assert.match(onMap,/covers\.open\('plan',/);assert.match(onMap,/cover\.close\(\)/);
  // No review step, no window of its own and no new tab on the way.
  for(const source of [page,setup,records,read('domains/uam/planning/single_flight_bar.js')]){
    assert.doesNotMatch(source,/window\.open\(|showModal\(|target=_blank|\bconfirm\(/);
    assert.deepEqual(source.split('\n').filter(line=>line.includes('\u00b7')),[],'no middle dot');
  }
  // The cover follows the plan, the flight (or the pilot's seat) and the scene.
  assert.match(loading,/const current = \(replay \? \{plan: 0, fly: 0, record: 0, terrain: 1, scene: 2, mesh: 3, materials: 4, aircraft: 5, ready: 6\}/);
  // The bar is told whenever the flight on the map changes.
  assert.match(app,/function syncReplayDisplay\(owner,plan\)\{[\s\S]{0,200}syncSingleFlightBar\(owner,plan\);/);
  // An automatic flight and a replay begin behind the aircraft, a flight by hand in its seat.
  assert.match(onMap,/firstView|chase|pilot/);
});
