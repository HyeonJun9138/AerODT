import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {AircraftDashboard, batteryLevel} from '../../../../user_application/web/aircraft_dashboard.js';
import {describeFlightReadouts} from '../../../../user_application/web/entity_details.js';

// The operator asked for the click on an aircraft to bring up a summary along
// the bottom rather than the whole inspection drawer, with the drawer and a
// window one press away.

const entity={entity_id:'scenario:UAM7',name:'UAM7 · FPL42',source:'scenario',kind:'uam',quality:'nominal',
  provenance:'simulation',derivation:'simulated',orientation_source:'attitude',latitude_deg:37.5,longitude_deg:126.9,
  altitude_m:304.8,velocity_ecef_mps:[30,40,0],heading_deg:55,pitch_deg:1,roll_deg:-2,tilt_deg:90,
  rotor_radps:200,flight_phase:'cruise',state_time:100,observation_time:100,battery_pct:63.4,charge_state:'disconnected'};
const mission={state:{aircraft_id:'UAM7',flight_id:'FPL42',phase:'cruise',flight_mode:'fixed_wing',airborne:true,
  passengers:3,on_board:2,seats:4,adherence:{progress:.42,plan_share:.5,remaining_s:300,delay_s:95}},
  flight:{origin_name:'여의도',destination_name:'목동'},remaining:12};

test('a short touch viewport starts compact on a scheduled aircraft and respects an explicit expansion',()=>{
  const {dashboard,document}=harness();
  document.defaultView={matchMedia:q=>({matches:q.includes('pointer: coarse')&&q.includes('max-height')})};
  dashboard.show(entity);
  assert.equal(dashboard.minimised,true);
  dashboard.minimise.click();
  dashboard.show({...entity,heading_deg:42});
  assert.equal(dashboard.minimised,false);
  dashboard.destroy();
});

function harness(actions={}){
  const document={...fakeDocument,body:new FakeElement('body')};
  const dashboard=new AircraftDashboard({document,actions,supportsCamera:e=>e.kind==='uam',cockpitReady:()=>true,following:()=>false});
  return {dashboard,document};
}
const tile=(dashboard,key)=>dashboard.root.querySelector(`[data-key=${key}]`);

test('operations and monitor share the one-line selection, expansion and top viewpoint handoff',()=>{
  for(const monitor_replay of [false,true]){
    const {dashboard}=harness(),changed=[];
    dashboard.fleetSummary=()=>true;
    dashboard.onFleet=e=>{changed.push(e?.entity_id??null);};
    dashboard.show({...entity,monitor_replay});
    dashboard.setMission(mission);
    assert.equal(dashboard.root.getAttribute('data-fleet'),'true');
    assert.ok(dashboard.minimised&&dashboard.instrumentToggle.hidden&&dashboard.menus.every(m=>m.hidden));
    assert.equal(dashboard.routeFrom.textContent,'여의도');
    assert.equal(dashboard.routeTo.textContent,'목동');
    dashboard.minimise.click();
    dashboard.show({...entity,monitor_replay,altitude_m:490});
    assert.equal(dashboard.minimised,false);
    assert.ok(dashboard.instruments&&dashboard.instrumentToggle.hidden&&dashboard.menus.every(m=>m.hidden));
    assert.equal(dashboard.minimise.getAttribute('aria-expanded'),'true');
    dashboard.hide();
    assert.deepEqual(changed,['scenario:UAM7',null]);
    dashboard.show({...entity,source:'live'});
    assert.equal(dashboard.root.getAttribute('data-fleet'),'false');
    assert.ok(!dashboard.instrumentToggle.hidden);
  }
});

test('the scheduled dashboard separates the en-route leg from the measured rotor position',()=>{
  const {dashboard}=harness();
  for(const [tilt,mode,label] of [[29.61,'천이','천이'],[15,'회전익 비행','회전익'],[15.1,'천이','천이'],
      [75,'고정익 순항','고정익'],[74.9,'천이','천이'],[0,'회전익 비행','회전익']]){
    dashboard.show({...entity,tilt_deg:tilt});
    assert.equal(dashboard.phase.textContent,mode);
    assert.equal(dashboard.mode.textContent,`틸트 ${Math.round(tilt)}°`);
    assert.equal(tile(dashboard,'tilt').querySelector('.adb-sub').textContent,label);
  }
  dashboard.show({...entity,tilt_deg:undefined});
  assert.equal(dashboard.phase.textContent,'항로 비행');
  assert.equal(dashboard.mode.textContent,'정보 없음');
  dashboard.show({...entity,flight_phase:'landing',tilt_deg:0});
  assert.equal(dashboard.phase.textContent,'착륙');
  dashboard.show({...entity,flight_phase:'parked',tilt_deg:0});
  assert.equal(dashboard.mode.textContent,'지상');
});

test('the battery rides on the readouts once the wire carries it, labelled as the estimate it is',()=>{
  const view=describeFlightReadouts(entity);
  assert.equal(view.battery.value,'63');assert.equal(view.battery.pct,63.4);assert.match(view.battery.sub,/미연결/);
  assert.equal(describeFlightReadouts({...entity,battery_pct:undefined}).battery,null,'nothing invented for an aircraft the twin does not fly');
  assert.equal(batteryLevel(63),'ok');assert.equal(batteryLevel(35),'caution');assert.equal(batteryLevel(12),'low');assert.equal(batteryLevel(NaN),'unknown');
});

test('a selection paints the identity, the instruments and the leg; a snapshot tick rewrites the same nodes',()=>{
  const {dashboard,document}=harness();
  dashboard.show(entity);
  const root=document.body.querySelector('#aircraft-dashboard');
  assert.ok(root && !root.hidden);
  assert.equal(root.querySelector('.adb-name').textContent,'UAM7');
  assert.equal(root.querySelector('.adb-kind').textContent,'UAM');
  assert.equal(root.querySelector('.adb-phase').textContent,'고정익 순항');
  assert.equal(root.querySelector('.adb-mode').textContent,'틸트 90°');
  assert.equal(tile(dashboard,'altitude').querySelector('.adb-value').textContent,'305');
  assert.equal(tile(dashboard,'speed').querySelector('.adb-value').textContent,'180');
  assert.equal(tile(dashboard,'heading').querySelector('.adb-value').textContent,'55');
  assert.match(tile(dashboard,'heading').querySelector('.adb-arrow-mark').style.transform,/rotate\(-35deg\)/);
  assert.equal(tile(dashboard,'battery').querySelector('.adb-value').textContent,'63');
  assert.equal(tile(dashboard,'battery').getAttribute('data-level'),'ok');
  assert.equal(tile(dashboard,'battery').querySelector('.adb-gauge-fill').style.width,'63%');
  assert.equal(tile(dashboard,'tilt').querySelector('.adb-value').textContent,'90');
  assert.equal(root.querySelector('.adb-route').hidden,true,'no leg until the mission poll answers');
  dashboard.setMission(mission);
  assert.equal(root.querySelector('.adb-from').textContent,'여의도');assert.equal(root.querySelector('.adb-to').textContent,'목동');
  assert.equal(root.querySelector('.adb-progress').getAttribute('aria-valuenow'),'42');
  assert.equal(root.querySelector('.adb-progress-done').style.width,'42%');
  assert.equal(root.querySelector('.adb-progress-planned').style.left,'50%');
  assert.match(root.querySelector('.adb-eta').textContent,/42%, 착륙까지 5분/);
  assert.equal(root.querySelector('.adb-timing').getAttribute('data-level'),'late');
  assert.equal(tile(dashboard,'passengers').querySelector('.adb-value').textContent,'2 / 4명');
  const before=tile(dashboard,'altitude');
  dashboard.show({...entity,altitude_m:310,battery_pct:18});
  assert.equal(tile(dashboard,'altitude'),before,'the same tile, rewritten');
  assert.equal(before.querySelector('.adb-value').textContent,'310');
  assert.equal(tile(dashboard,'battery').getAttribute('data-level'),'low');
  assert.equal(root.querySelector('.adb-from').textContent,'여의도','the leg survives a telemetry tick');
  assert.equal(tile(dashboard,'passengers').hidden,false,'and so does the seats tile: it blinked on every snapshot');
  assert.equal(tile(dashboard,'passengers').querySelector('.adb-value').textContent,'2 / 4명');
});

test('another aircraft clears the old leg, the buttons hand the entity to the app, and deselecting hides the strip',()=>{
  const calls=[];
  const actions=Object.fromEntries(['expand','window','focus','follow','cockpit','camera','radar','close'].map(k=>[k,e=>calls.push([k,e.entity_id])]));
  const {dashboard,document}=harness(actions);
  dashboard.show(entity);dashboard.setMission(mission);
  dashboard.show({...entity,entity_id:'scenario:UAM8',name:'UAM8'});
  const root=document.body.querySelector('#aircraft-dashboard');
  assert.equal(root.querySelector('.adb-route').hidden,true,'the other aircraft has not answered its mission yet');
  dashboard.setMission(mission);
  assert.equal(root.querySelector('.adb-route').hidden,true,'a late answer for the previous aircraft is not painted on this one');
  for(const key of ['expand','window','focus','follow','cockpit','camera','radar','close'])root.querySelector(`[data-action=${key}]`).click();
  assert.deepEqual(calls.map(c=>c[0]),['expand','window','focus','follow','cockpit','camera','radar','close']);
  assert.ok(calls.every(c=>c[1]==='scenario:UAM8'));
  dashboard.show({...entity,entity_id:'a1',kind:'aircraft',name:'KAL123',tilt_deg:undefined,rotor_radps:undefined,battery_pct:undefined});
  assert.equal(root.querySelector('[data-action=cockpit]').hidden,true,'no cockpit for a live airliner');
  assert.equal(root.querySelector('[data-action=camera]').hidden,true);
  assert.equal(tile(dashboard,'battery').hidden,true);
  dashboard.show(null);
  assert.equal(root.hidden,true);assert.equal(root.getAttribute('data-open'),'false');
  dashboard.setMinimised(true);assert.equal(root.getAttribute('data-minimised'),'true');
});

test('fold control stays next to close and keeps a centred CSS chevron through toggles',()=>{
  const {dashboard}=harness(); dashboard.show(entity);
  const group=dashboard.root.querySelector('.adb-window-controls');
  assert.deepEqual(group.children,[dashboard.minimise,dashboard.close]);
  const arrow=dashboard.minimise.querySelector('.adb-chevron');
  for(const folded of [true,false,true]){
    dashboard.setMinimised(folded);
    assert.equal(dashboard.minimise.getAttribute('aria-expanded'),String(!folded));
    assert.equal(dashboard.minimise.getAttribute('aria-label'),folded?'요약 펼치기':'요약 접기');
    assert.equal(dashboard.minimise.querySelector('.adb-chevron'),arrow);
  }
});

test('the same cockpit toolbar is docked, restored on hide, and reattached without losing its handler',()=>{
  const {dashboard,document}=harness(); dashboard.build();
  // Give this fixture real DOM reparenting semantics without changing the shared fake.
  for(const parent of [document.body,dashboard.controlsHost]){
    const append=parent.append.bind(parent);
    parent.append=(node)=>{node.remove(); append(node);};
  }
  const toolbar=new FakeElement('section');
  Object.defineProperty(toolbar,'parentNode',{get(){return this.parent;}});
  const button=new FakeElement('button'); let clicks=0;button.onclick=()=>clicks++;
  toolbar.append(button); document.body.append(toolbar);toolbar.hidden=true;
  dashboard.setControls(toolbar);assert.equal(toolbar.parentNode,document.body);
  dashboard.show(entity);assert.equal(toolbar.parentNode,dashboard.controlsHost);
  assert.equal(toolbar.hidden,true,'docking must not open a closed cockpit');
  toolbar.hidden=false;button.click();dashboard.hide();
  assert.equal(toolbar.parentNode,document.body);assert.equal(toolbar.hidden,false);
  dashboard.show(entity);button.click();
  assert.equal(toolbar.parentNode,dashboard.controlsHost);assert.equal(clicks,2);
  dashboard.destroy();assert.equal(toolbar.parentNode,document.body);
});

test('the strip opens the camera and the radar for the aircraft it is showing, and the drawer button it used to press is no longer dead', () => {
  const app = readFileSync(new URL('../../../../user_application/web/app.js', import.meta.url), 'utf8');
  // The strip used to press the drawer's buttons. The drawer's camera button
  // works from the drawer's own last selection — which a replayed flight never
  // becomes — and its radar button had no handler at all, so a strip showing a
  // replay opened neither.
  assert.match(app, /camera:entity=>\{if\(AircraftCameraPanel\.supports\(entity\)\)aircraftCamera\?\.select\(entity,\{selected:true\}\)/,
    'the strip opens the camera for its own aircraft');
  assert.match(app, /radar:entity=>openRiskRadar\(entity\?\.entity_id\)/, 'and the radar for its own aircraft');
  assert.doesNotMatch(app, /camera:\(\)=>\$\('camera-live'\)\.click\(\)/, 'not by pressing the drawer for it');
  assert.doesNotMatch(app, /radar:\(\)=>\$\('radar-live'\)\.click\(\)/);
  assert.match(app, /\$\('radar-live'\)\.onclick=\(\)=>openRiskRadar\(/, 'the drawer button answers too, instead of doing nothing');
  assert.match(app, /\$\('radar-live'\)\.hidden=!RADAR_KINDS\.includes/, 'and is shown for what can carry a radar, as the detail window shows it');
  assert.match(app, /const RADAR_KINDS=\['uam','aircraft','helicopter','drone'\]/);
  // A radar that cannot be opened says which of the two things is missing.
  assert.match(app, /실시간 교통 수신에 없는 비행, 주변 레이더 불가/, 'a replayed flight is not on the traffic wire, and says so');
  assert.match(app, /비행체 미선택, 주변 레이더 불가/, 'nothing chosen still says to choose something');
});

test('focus mode starts with only its handle and preserves ordinary fold state on exit',()=>{
 const {dashboard:d}=harness();d.show(entity);d.setMinimised(false);d.setFocusMode(true);
 assert.equal(d.root.getAttribute('data-focus-expanded'),'false');assert.equal(d.root.querySelector('.adb-surface').inert,true);
 d.focusHandle.click();assert.equal(d.focusHandle.getAttribute('aria-expanded'),'true');assert.equal(d.root.querySelector('.adb-surface').inert,false);
 d.focusHandle.click();assert.equal(d.focusHandle.getAttribute('aria-expanded'),'false');
 d.setFocusMode(false);assert.equal(d.minimised,false);assert.equal(d.root.querySelector('.adb-surface').inert,false);
 d.setFocusMode(true);assert.equal(d.focusHandle.getAttribute('aria-expanded'),'false');

 // The handle comes before the panel. In focus mode the strip is a column
 // docked to the bottom of the screen, so first in the column is the top
 // edge -- which is the edge this handle is drawn for: rounded at the top,
 // open at the bottom, shadow cast upward. Appended after the panel it came
 // out underneath, lifting the whole strip 26 px off the screen's bottom and
 // leaving a tab attached to nothing (measured in the browser, both ways).
 const order=[...d.root.children];
 assert.equal(order.indexOf(d.focusHandle),0,'핸들이 먼저');
 assert.ok(order.indexOf(d.root.querySelector('.adb-surface'))>0,'패널이 그 다음');
 // Reading order follows: collapsed, the handle is the only thing there.
 assert.equal(d.root.children[0].getAttribute('aria-label'),'조작부 펼치기');
});

// The readings ran into each other: 3,151 rpm met 80 % and read as '3,15180 %'.
// Measured at the old width, six tiles shared 559 px -- 67-82 px of content box
// each against readings that needed up to 74 -- and with the battery there are
// seven. Nothing inside a tile clipped, so the overflow simply drew over the
// neighbour.
test('no reading may be drawn outside its own tile', () => {
  const css = readFileSync(new URL('../../../../user_application/web/aircraft_dashboard.css', import.meta.url), 'utf8');
  // Each of the three texts in a tile clips rather than spilling.
  assert.match(css, /\.adb-label\{[^}]*overflow:hidden;text-overflow:ellipsis\}/);
  assert.match(css, /\.adb-reading\{[^}]*min-width:0\}/);
  assert.match(css, /\.adb-tile\{[^}]*overflow:hidden\}/);
  // A number that is cut in half is a wrong number, so the value holds its
  // width and the unit beside it gives way first.
  assert.match(css, /\.adb-value\{[^}]*flex:none\}/);
  assert.match(css, /\.adb-unit\{[^}]*text-overflow:ellipsis\}/);
  // And a floor with wrapping, so a narrow window makes a second row instead
  // of crushing seven tiles into nothing.
  assert.match(css, /\.adb-tile\{flex:1 1 98px;min-width:98px/);
  assert.match(css, /\.adb-tiles\{[^}]*flex-wrap:wrap/);
});

test('a wide phone keeps the flight phase and tilt within their own column',()=>{
  const css=readFileSync(new URL('../../../../user_application/web/aircraft_dashboard.css',import.meta.url),'utf8');
  const landscape=css.slice(css.lastIndexOf('@media (max-height:500px) and (pointer:coarse)'));
  assert.match(landscape,/\.adb-state\{[^}]*max-width:100%[^}]*flex-wrap:wrap/);
  assert.match(landscape,/\.adb-surface\{[^}]*grid-template-columns:minmax\(88px,[\d.]+fr\) minmax\(256px,3fr\) auto/);
});

test('short touch displays put the leg beside the selected aircraft, leaving the full instruments unchanged',()=>{
 const css=readFileSync(new URL('../../../../user_application/web/aircraft_dashboard.css',import.meta.url),'utf8');
 const small=css.slice(css.indexOf('@media (max-height:500px) and (pointer:coarse){'));
 assert.match(small,/@container aircraft-strip \(min-width:398px\) and \(max-width:665px\)/);
 assert.match(small,/grid-template-areas:"identity route actions" "tiles tiles tiles"/);
 // At 480 by 320, spending the spare width on two carets clips both port codes.
 assert.match(small,/@container aircraft-strip \(min-width:320px\)[^{]*\{[^@]*"identity actions" "route route" "tiles tiles"/);
 const narrow=small.slice(small.indexOf('@container aircraft-strip (min-width:320px) and (max-width:455px)'),small.indexOf('@container aircraft-strip (min-width:666px)'));
 assert.match(narrow,/\.adb-route-pair\{gap:2px\}/);
 assert.match(narrow,/\.adb-menu>summary::after\{display:none\}/);
 assert.match(css,/@container aircraft-strip \(max-width:293px\)\{[^@]*data-key=heading[^@]*data-key=passengers[^@]*display:none/);
 assert.match(small,/\.aircraft-dashboard\[data-scheduled=true\]\[data-instruments=false\]:not\(\[data-manual=true\]\)/);
});

test('a tile carries its own full text for whatever had to be clipped', () => {
  const {dashboard} = harness();
  dashboard.show(entity);
  dashboard.paintTile('rotor', {label: '로터 회전수', value: '3,151', unit: 'rpm', sub: '시뮬레이션 상태값'});
  assert.equal(tile(dashboard, 'rotor').getAttribute('title'), '로터 회전수 3,151 rpm (시뮬레이션 상태값)');
  // Nothing absent is written into it as an empty separator.
  dashboard.paintTile('tilt', {label: '로터 틸트', value: '0', unit: '°'});
  assert.equal(tile(dashboard, 'tilt').getAttribute('title'), '로터 틸트 0 °');
});

test('the flight strip starts with core readings, keeps measurement context, and expands on request',()=>{
 const {dashboard:d}=harness();d.show(entity);d.setMission(mission);
 const tools=d.root.querySelector('[data-action=instruments]');
 assert.equal(tools.getAttribute('aria-pressed'),'false');
 assert.equal(d.root.getAttribute('data-instruments'),'false');
 const altitude=tile(d,'altitude'),speed=tile(d,'speed');
 assert.equal(altitude.querySelector('.adb-label').textContent,'고도');
 assert.equal(speed.querySelector('.adb-label').textContent,'속력');
 assert.match(altitude.getAttribute('title'),/원본 상태/);
 assert.match(speed.getAttribute('aria-label'),/ECEF/);
 tools.click();assert.equal(d.root.getAttribute('data-instruments'),'true');
 assert.equal(tools.getAttribute('aria-pressed'),'true');
 assert.equal(altitude.querySelector('.adb-label').textContent,'고도 (원본 상태)');
 assert.equal(speed.querySelector('.adb-label').textContent,'속력 (ECEF)');
 d.show({...entity,altitude_m:310});assert.equal(altitude.querySelector('.adb-value').textContent,'310');
 d.setMission(null);assert.equal(tile(d,'passengers').hidden,true);
 d.setMinimised(true);assert.equal(tools.hidden,true);
 d.setMinimised(false);assert.equal(tools.hidden,false);
 tools.click();assert.equal(altitude.querySelector('.adb-label').textContent,'고도');
});

test('view and detail menus dismiss on action, Escape, selection change or hide',()=>{
 const calls=[];
 const {dashboard:d}=harness({follow:e=>calls.push(e.entity_id)});d.show(entity);
 const menus=d.root.querySelectorAll('.adb-menu');
 assert.equal(menus.length,2);
 const [view,extra]=menus;view.open=true;view.ontoggle();
 d.buttons.follow.click();assert.deepEqual(calls,[entity.entity_id]);assert.equal(view.open,false);
 extra.open=true;extra.ontoggle();
 let prevented=false;extra.onkeydown({key:'Escape',preventDefault(){prevented=true;},stopPropagation(){}});
 assert.equal(prevented,true);assert.equal(extra.open,false);
 view.open=true;view.ontoggle();d.show({...entity,entity_id:'scenario:UAM9'});assert.equal(view.open,false);
 extra.open=true;extra.ontoggle();d.hide();assert.equal(extra.open,false);
});

test('waiting for a scheduled departure reads as routine while a pilot fault stays visible',()=>{
 const {dashboard:d}=harness();d.show(entity);
 const state={aircraft_id:'UAM7',phase:'parked',instruction:{action:'departure_wait',reason:'계획 출발 시각 대기'}};
 d.setMission({state});
 assert.equal(d.warning.getAttribute('data-level'),'normal');
 assert.match(d.warning.textContent,/출발 시각/);
 d.setMission({state:{...state,pilot_failed:true}});
 assert.equal(d.warning.getAttribute('data-level'),'error');
 assert.match(d.warning.textContent,/오류/);
});

test('the English strip fits seat use and retains both endpoints in accessible text',()=>{
  const {dashboard,document}=harness();
  document.documentElement={lang:'en'};
  dashboard.show(entity);dashboard.setMission(mission);
  assert.equal(tile(dashboard,'passengers').querySelector('.adb-value').textContent,'2 / 4');
  assert.equal(dashboard.root.querySelector('.adb-from').getAttribute('title'),'여의도');
  assert.equal(dashboard.root.querySelector('.adb-to').getAttribute('title'),'목동');
  dashboard.setMission({...mission,state:{...mission.state,seats:null}});
  assert.equal(tile(dashboard,'passengers').querySelector('.adb-value').textContent,'2');
  dashboard.destroy();
});

test('a parked aircraft is at a stand, not flying a route to that stand',()=>{
  const {dashboard}=harness();
  dashboard.show(entity);dashboard.setMission(mission);
  assert.equal(dashboard.root.querySelector('.adb-arrow').textContent,'→');
  const state={aircraft_id:'UAM7',phase:'parked',vertiport:'VP001',stand:'G3',energy:{charge_state:'charging'}};
  dashboard.show({...entity,flight_phase:'parked',charge_state:'charging'});
  dashboard.setMission({state,standPortName:'여의도',completed:1,remaining:0});
  assert.equal(dashboard.root.querySelector('.adb-from').textContent,'여의도');
  assert.equal(dashboard.root.querySelector('.adb-arrow').textContent,'·');
  assert.equal(dashboard.root.querySelector('.adb-to').textContent,'G3');
  assert.equal(dashboard.root.querySelector('.adb-progress').hidden,true);
  assert.equal(dashboard.root.querySelector('.adb-eta').textContent,'충전 중');
  dashboard.setMission(mission);
  assert.equal(dashboard.root.querySelector('.adb-arrow').textContent,'→');
  assert.equal(dashboard.root.querySelector('.adb-progress').hidden,false);
});

test('an action in the cockpit slot closes its menu even when the button consumes the click',()=>{
  const {dashboard:d,document}=harness();
  const capture=new Map();
  document.createElement=tag=>{
    const n=new FakeElement(tag);
    n.addEventListener=(type,handler,options)=>{
      if(type==='click'&&(options===true||options?.capture))capture.set(n,handler);
    };
    return n;
  };
  d.show(entity);
  for(const [i,slot] of [d.viewExtra,d.displayExtra].entries()){
    const menu=d.menus[i];
    let focused=false;
    menu.querySelector('summary').focus=()=>{focused=true;};
    menu.open=true;menu.ontoggle();
    const activate=capture.get(slot);
    assert.equal(typeof activate,'function');
    const button=new FakeElement('button');
    button.setAttribute('data-action',i?'occupants':'view-overhead');
    slot.append(button);
    const target={closest:()=>button};
    button.disabled=true;activate({target});
    assert.ok(menu.open&&!focused);
    button.disabled=false;activate({target});
    assert.ok(!menu.open&&focused);
  }
});

test('the scheduled strip changes its route tag with the leg and clears it on a new selection',()=>{
  const {dashboard:d}=harness();
  d.show(entity);d.setMission(mission);
  assert.equal(d.root.getAttribute('data-scheduled'),'true');
  const tag=d.root.querySelector('.adb-route-tag');
  assert.equal(tag.textContent,'FPL42');
  assert.equal(d.route.getAttribute('aria-label'),'비행 구간');
  d.setMission({state:{aircraft_id:'UAM7',phase:'parked',stand:'G1'},standPortName:'여의도'});
  assert.equal(tag.textContent,'주기 위치');
  assert.equal(d.route.getAttribute('data-leg'),'false');
  d.show({...entity,entity_id:'other',source:'live'});
  assert.equal(d.root.getAttribute('data-scheduled'),'false');
  assert.equal(d.route.hidden,true);
  d.destroy();
});
