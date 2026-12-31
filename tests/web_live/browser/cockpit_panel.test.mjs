import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument} from './fake_dom.mjs';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
const make=()=>new CockpitPanel({document:fakeDocument});
const state=()=>({entity:{entity_id:'U1',orientation_source:'attitude',heading_deg:370,pitch_deg:12,roll_deg:-8,latitude_deg:0,longitude_deg:0,altitude_m:120,velocity_ecef_mps:[3,4,0]},telemetry:{battery_soc_pct:72,rotor_radps:Math.PI*2,tilt_deg:35,flight_phase:'cruise'},mission:{destination:'VP2',route_points:[{latitude_deg:0,longitude_deg:.001}]},nearby:[]});
const val=(p,k)=>p.root.querySelector(`[data-readout=${k}]`).textContent;

test('PFD phase shows the concise status while preserving the full ground instruction',()=>{
 const p=make();p.open();const s=state();s.telemetry.flight_phase='충전 중 · 출발하려면 해제';p.update(s,0);
 assert.equal(val(p,'phase'),'충전 중');assert.equal(p.readouts.phase.getAttribute('title'),s.telemetry.flight_phase);
 s.telemetry.flight_phase='지상 직원 · 케이블 운반 / 연결';p.update(s,200);assert.equal(val(p,'phase'),'지상 직원');
 s.telemetry.flight_phase='순항';p.update(s,400);assert.equal(val(p,'phase'),'순항');assert.equal(p.readouts.phase.getAttribute('title'),'순항');p.destroy();
});
test('three reusable screen surfaces are separate from camera toolbar',()=>{const p=make();assert.equal(p.root.hidden,true);p.open();assert.equal(p.root.hidden,false);assert.equal(Object.keys(p.screens).length,3);assert.notEqual(p.root,p.toolbar);p.destroy();assert.equal(p.root.hidden,true);});
test('reads snapshot without mutation, correctly labels non-airspeed and unknown datum',()=>{const p=make();p.open();const s=state(),before=structuredClone(s);p.update(s,0);assert.equal(val(p,'heading'),'010°');assert.equal(val(p,'speed'),'10');assert.equal(val(p,'altitude'),'394');assert.match(p.root.textContent,/ECEF/);assert.match(p.root.textContent,/ALT REF \?/);assert.match(p.speedLabel.getAttribute('title'),/Not airspeed/);assert.doesNotMatch(p.root.textContent,/IAS/);assert.equal(val(p,'rpm'),'60');assert.equal(val(p,'battery'),'72');assert.deepEqual(s,before);
 p.setUnits('si');p.update(s,200);assert.equal(val(p,'speed'),'5.0');assert.equal(val(p,'altitude'),'120');});
test('missing or ground-track attitude never becomes an invented level horizon',()=>{const p=make();p.open();p.update({entity:{orientation_source:'ground_track',heading_deg:90}},0);assert.equal(val(p,'pitch'),'—');assert.equal(val(p,'roll'),'—');assert.equal(val(p,'speed'),'—');assert.equal(p.root.querySelector('.cockpit-attitude').hidden,true);assert.equal(p.horizonMissing.textContent,'ATT DATA');assert.equal(val(p,'battery'),'—');});
test('DOM data updates limited to 10Hz, close clears values, entity changes bypass stale readouts',()=>{const p=make();p.open();p.setUnits('si');const s=state();p.update(s,0);s.entity.altitude_m=220;p.update(s,99);assert.equal(val(p,'altitude'),'120');p.update(s,100);assert.equal(val(p,'altitude'),'220');p.update({entity:{entity_id:'U2'}},101);assert.equal(val(p,'altitude'),'—');p.close();assert.equal(val(p,'heading'),'—');p.open();assert.equal(val(p,'rpm'),'—');});
test('stale flag and state time are explicit without fabricating valid status',()=>{const p=make();p.open();p.update({...state(),stale:true,stateTime:123.4},0);assert.match(p.root.textContent,/오래된 상태/);assert.equal(val(p,'time'),'00:02:03');assert.match(p.readouts.time.getAttribute('title'),/123.4/);p.update({},100);assert.match(p.root.textContent,/미수신/);});
test('display-only controls stop propagation, range is bounded and brightness does not affect toolbar',()=>{const p=make();p.open();const range=p.root.querySelector('[data-action=range]');range.click();assert.match(range.textContent,/2 km/);p.screens.pfd.querySelector('[data-action=brightness-pfd]').click();assert.equal(p.screens.pfd.style.getPropertyValue('--cockpit-brightness'),'0.75');assert.equal(p.screens.nav.style.getPropertyValue('--cockpit-brightness'),'');let stop=0,prevent=0;p.root.onwheel({stopPropagation(){stop++;},preventDefault(){prevent++;}});assert.equal(stop,1);assert.equal(prevent,1);});
test('a key pressed on a button of the panel goes on to the views and the pause of the flight',()=>{
 const p=make();p.open();let kept=0;
 for(const node of [p.root,p.toolbar,p.viewControls,p.displayControls,...Object.values(p.screens)])node.onkeydown?.({key:'2',code:'Digit2',stopPropagation(){kept++;}});
 assert.equal(kept,0);p.destroy();
});
test('heading-up navigation projects points and hides absent traffic instead of showing synthetic contacts',()=>{const p=make();p.open();const s=state();s.entity.heading_deg=90;s.nearby=[{entity_id:'U2',latitude_deg:0,longitude_deg:.001}];p.update(s,0);assert.equal(p.root.querySelectorAll('.cockpit-contact').length,1);assert.match(p.root.querySelector('.cockpit-route').getAttribute('points'),/100,90/);p.update({entity:{}},100);assert.equal(p.root.querySelectorAll('.cockpit-contact').length,0);});

test('destroy detaches all button callbacks and a disposed panel cannot reopen',()=>{let exits=0;const p=new CockpitPanel({document:fakeDocument,onViewpoint:()=>exits++});p.setCabin({});const button=p.pilotButton;p.open();p.destroy();button.click();assert.equal(exits,0);p.open();assert.equal(p.active,false);});
test('new epoch clears previous flight readouts even inside throttle interval',()=>{const p=make();p.open();p.update({...state(),epoch:1},0);p.update({entity:{entity_id:'U1'},epoch:2},1);assert.equal(val(p,'rpm'),'—');assert.equal(val(p,'heading'),'—');});
test('north-up ownship orientation follows received heading without rotating range rings',()=>{const p=make();p.open();const s=state();s.entity.heading_deg=90;p.root.querySelector('[data-action=orientation]').click();p.update(s,0);assert.equal(p.root.querySelector('.cockpit-ownship').getAttribute('transform'),'rotate(90 100 100)');});
test('adapter clock disclosures remain visible and latest velocity is not reprojected using sampled latitude',()=>{const p=make();p.open();p.update({entity:{entity_id:'U1',velocity_reference:'latest_observation',velocity_ecef_mps:[3,4,0],latitude_deg:0,longitude_deg:0},speedNote:'최신 관측 200.0s',systemNote:'모드 / 임무: 최근 조회',nearbyNote:'주변 교통: 최신 관측'},0);assert.match(p.speedLabel.getAttribute('title'),/최신 관측 200.0s/);assert.match(p.screens.pfd.querySelector('.cockpit-system-grid').getAttribute('title'),/모드 \/ 임무: 최근 조회/);assert.equal(val(p,'vertical'),'—');});

test('cockpit dock starts folded, expands accessible groups and playback uses explicit actions only',()=>{
 const actions=[];const p=new CockpitPanel({document:fakeDocument,onPlayback:a=>actions.push(a)});p.open();
 assert.equal(p.dockBody.inert,true);assert.equal(p.dockToggle.getAttribute('aria-expanded'),'false');
 p.dockToggle.click();assert.equal(p.dockBody.inert,false);assert.equal(p.dockToggle.getAttribute('aria-expanded'),'true');
 p.setPlayback({enabled:true,time:'06:32:57',playing:true,speed:'×2',canToggle:true,canRate:true});
 p.toolbar.querySelector('[data-action=playback-toggle]').click();assert.deepEqual(actions,['toggle']);assert.match(p.toolbar.textContent,/06:32:57/);
 p.close();p.open();assert.equal(p.dockToggle.getAttribute('aria-expanded'),'false');p.destroy();
});


test('MFD focus toggles independently and resets on close without flight commands',()=>{
 const p=make();p.open();
 const button=p.screens.nav.querySelector('[data-action=focus-nav]');
 assert.ok(button);button.click();assert.equal(p.focusScreen,'nav');
 assert.equal(button.getAttribute('aria-pressed'),'true');
 p.screens.pfd.querySelector('[data-action=focus-pfd]').click();assert.equal(p.focusScreen,'pfd');
 p.close();assert.equal(p.focusScreen,null);p.destroy();
});

test('altitude tape retains its SVG nodes across repeated and changing samples',()=>{const p=make();p.open();p.update(state(),0);const nodes=[...p.altTicks.children];p.update(state(),200);assert.deepEqual(p.altTicks.children,nodes);const changed=state();changed.entity.altitude_m=141;p.update(changed,400);assert.equal(p.altTicks.children.length,nodes.length);for(let i=0;i<nodes.length;i++)assert.equal(p.altTicks.children[i],nodes[i]);});

test('speed and altitude readouts live in the display\'s own SVG space and roll like a counter, written out where the wheels run out',()=>{
 const p=make();p.open();p.setUnits('si');const s=state();s.entity.altitude_m=12345;s.entity.recorded_speed_mps=144.5;p.update(s,0);
 for(const key of ['speed','altitude','heading','vertical'])assert.equal(p.readouts[key].tagName.toLowerCase(),'text',key);
 assert.equal(p.readouts.altitude.getAttribute('data-rolled'),'false');assert.equal(p.altDrum.group.getAttribute('visibility'),'hidden');
 assert.equal(p.readouts.speed.getAttribute('data-rolled'),'true');assert.equal(p.readouts.speed.textContent,'144.5','the whole value stays readable to a screen reader');
 s.entity.altitude_m=120;s.entity.recorded_speed_mps=null;s.entity.ground_speed_mps=null;s.entity.velocity_ecef_mps=null;p.update(s,200);
 assert.equal(p.readouts.altitude.getAttribute('data-rolled'),'true');assert.equal(p.altDrum.group.getAttribute('visibility'),'visible');
 assert.equal(p.readouts.speed.getAttribute('data-rolled'),'false');assert.equal(p.readouts.speed.textContent,'—');
 const boxes=[...p.horizon.walk()].filter(n=>n.getAttribute('class')==='pfd-box');assert.equal(boxes.length,3,'speed, altitude and heading boxes');
});

test('NAV range cycles through every scale repeatedly and recovers invalid values',()=>{
 const p=make();p.open();
 for(let cycle=0;cycle<3;cycle++)for(const km of [2,5,10,.5,1]){p.rangeButton.click();assert.equal(p.rangeKm,km);assert.equal(p.rangeButton.textContent,`${km} km`);}
 for(const invalid of [undefined,NaN,0,'0.5']){p.rangeKm=invalid;p.rangeButton.click();assert.equal(p.rangeKm,1);assert.equal(p.rangeButton.textContent,'1 km');}
});

test('simulation settings survive external view; cabin controls are only in the view/display menus',()=>{
 const views=[],p=new CockpitPanel({document:fakeDocument,onViewpoint:id=>views.push(id)});p.setCabin({});p.open();
 assert.doesNotMatch(p.dockBody.textContent,/시점|계기 표시|객실|밝기|확대|캡처/);
 p.pilotButton.click();assert.deepEqual(views,['pilot']);
 p.setManualMode(true);p.close();assert.equal(p.toolbar.hidden,false);assert.equal(p.viewControls.hidden,true);assert.equal(p.root.hidden,true);
 p.setPlayback({enabled:true});assert.equal(p.playbackGroup.hidden,true,'manual pause is not duplicated by recorded playback');
 p.setManualMode(false);assert.equal(p.toolbar.hidden,true);p.destroy();
});

test('final destination remains distinct from next WP and departure ground chart',()=>{
 const p=make();p.open();const s=state();
 s.mission.destination_name='Cheonho';s.mission.destination_id='VP011';
 s.mission.next_waypoint='WP 2';
 p.update(s,0);assert.equal(p.finalDestination.textContent,'Cheonho');assert.equal(p.finalDestinationId.textContent,'VP011');
 p.groundButton.click();s.mission.surface={name:'Yeouido',gate:'G4',fato:'F1'};
 p.update(s,200);assert.equal(p.finalDestination.textContent,'Cheonho');assert.equal(val(p,'destination'),'G4');
 s.entity.entity_id='U2';s.mission={};p.update(s,201);
 assert.notEqual(p.finalDestination.textContent,'Cheonho');assert.equal(p.finalDestinationId.textContent,'');p.destroy();
});

import {CockpitView} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js';
test('repainting the same flight does not replace active readouts or rebuild the ground chart',()=>{
 const p=make(),s=state();p.open();p.groundButton.click();
 const point={latitude_deg:0,longitude_deg:0};
 s.mission.surface={name:'Pad',gate:'G3',fato:'F2',paths:[[point,{...point,longitude_deg:.001}]],
   occupied:[{...point,aircraft_id:'U2'}],places:[{...point,id:'G3',radius:3,kind:'gate'}]};
 p.update(s,0);
 const chart=[...p.surface.children];
 assert.ok(chart.length>=4);
 let writes=0;
 for(const n of [p.readouts.heading,p.readouts.altitude,p.readouts.phase,p.readouts.time,p.readouts.destination]){
   const data=n.textContent;
   Object.defineProperty(n,'textContent',{get:()=>data,set:()=>writes++});
 }
 p.update(s,200);
 assert.equal(writes,0);
 assert.equal(chart.length,p.surface.children.length);
 chart.forEach((node,i)=>assert.equal(p.surface.children[i],node));
 s.mission.surface.occupied=[];
 p.update(s,400);
 assert.equal(p.surface.children.find(e=>e.getAttribute('data-ground-occupant')),undefined);
 p.groundButton.click();p.update(s,600);
 assert.equal(p.surface.children.length,0);
 p.destroy();
});

test('PFD monitors bounded command percentages without modifying controls',()=>{
 const p=make();p.open();const c={source:'joystick',enabled:true,throttle:.735,roll:-.25,pitch:.5,yaw:0},before=structuredClone(c);
 p.setControlInputs(c);assert.equal(val(p,'input_throttle'),'74');assert.equal(val(p,'input_roll'),'-25');assert.equal(val(p,'input_pitch'),'+50');assert.equal(val(p,'input_yaw'),'0');
 assert.equal(p.inputBars.roll.style.left,'37.5%');assert.equal(p.inputBars.roll.style.width,'12.5%');assert.deepEqual(c,before);
 p.setControlInputs({...c,throttle:2,pitch:-3,yaw:NaN});assert.equal(val(p,'input_throttle'),'100');assert.equal(val(p,'input_pitch'),'-100');assert.equal(val(p,'input_yaw'),'—');assert.equal(p.inputBars.yaw.hidden,true);
 p.close();assert.equal(p.inputSource.textContent,'NO INPUT');assert.equal(p.inputBars.throttle.hidden,true);
});
test('observed attitude cannot fabricate inputs; AP throttle is explicitly distinguished',()=>{
 const p=make();p.open();p.setControlInputs({source:'observation',throttle:.8,roll:.3});assert.equal(val(p,'input_throttle'),'—');
 p.setControlInputs({source:'keyboard',throttle:.61,roll:.8,autopilot:{enabled:true}});assert.equal(p.inputSource.textContent,'AP THR');assert.equal(val(p,'input_throttle'),'61');assert.equal(val(p,'input_roll'),'—');
 p.setControlInputs(null);assert.equal(val(p,'input_throttle'),'—');p.destroy();
});
test('the heading rose turns under a fixed lubber line, at north wrap and other bearings',()=>{
 const p=make();p.open();for(const heading of [0,1,10,180,323,359]){const s=state();s.entity.heading_deg=heading;p.update(s,heading*200+1000);
  assert.equal(p.compassTicks.getAttribute('transform'),`rotate(${heading?-heading:0})`.replace('rotate(0)','rotate(0)'));
 }
 p.update({entity:{entity_id:'x'}},9999);assert.equal(p.compassTicks.getAttribute('visibility'),'hidden','no heading, no rose');p.destroy();
});

test('PFD input monitor is fed owner-checked commands, not observed hardware estimates',()=>{
 let received;const v={manualControls:()=>null,panel:{setControlInputs:c=>received=c}};
 CockpitView.prototype.updateHardware.call(v,{source:'observation',throttle:1});assert.equal(received,null);
 const c={source:'screen',throttle:.4};v.manualControls=()=>c;CockpitView.prototype.updateHardware.call(v);assert.equal(received,c);
});

test('tape labels keep clear of the readout boxes and missing attitude hides the bank pointer',()=>{
 const p=make();p.open();const s=state();s.entity.recorded_speed_mps=144.5;s.entity.altitude_m=12345;p.update(s,0);
 for(const group of [p.speedTicks,p.altTicks]){const slid=Number(/translate\(0 ([-\d.]+)\)/.exec(group.getAttribute('transform'))[1]);
  for(const {text} of group._tickRows)if(text.getAttribute('visibility')==='visible')assert.ok(Math.abs(slid+Number(text.getAttribute('y'))-6-PFD.cy)>26);}
 assert.equal(p.bankPointer.getAttribute('visibility'),'visible');
 p.update({entity:{entity_id:'other'}},1);assert.equal(p.bankPointer.getAttribute('visibility'),'hidden');p.destroy();
});

test('the horizon is one frame: it turns with bank, slides with pitch, and sky and ground are gradients',()=>{
 const p=make();p.open();const s=state();p.update(s,0);
 assert.equal(p.attitude.getAttribute('transform'),`rotate(8 ${PFD.cx} ${PFD.cy}) translate(0 ${12*PFD.k})`);
 const fills=[...p.attitude.children].filter(n=>n.tagName.toLowerCase()==='rect').map(n=>n.getAttribute('fill'));assert.deepEqual(fills,['url(#cockpit-sky)','url(#cockpit-ground)']);
 assert.equal(p.bankPointer.getAttribute('transform'),`rotate(8 ${PFD.cx} ${PFD.cy})`,'the sky pointer turns with the horizon');
 p.destroy();
});

import {PFD} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_instruments.js';

test('units: aviation by default, SI on request, remembered, and the scales follow',()=>{
 const store=new Map(),doc=Object.create(fakeDocument);doc.defaultView={localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)}};
 const p=new CockpitPanel({document:doc});p.open();
 assert.equal(p.units,'aviation');assert.equal(p.speedUnit.textContent,'KT');assert.equal(p.altUnit.textContent,'FT');assert.equal(p.vsiUnit.textContent,'FPM');
 p.unitsButton.click();assert.equal(p.units,'si');assert.equal(store.get('aerodt.cockpit.units'),'si');
 assert.equal(p.speedUnit.textContent,'M/S');assert.equal(p.altUnit.textContent,'M');assert.equal(p.vsiUnit.textContent,'M/S');assert.equal(p.unitsButton.getAttribute('aria-pressed'),'true');
 const again=new CockpitPanel({document:doc});assert.equal(again.units,'si','the choice comes back with the next panel');
 p.unitsButton.click();assert.equal(p.units,'aviation');p.destroy();again.destroy();
});

test('vertical speed: signed readout and a pointer that stays on the scale',()=>{
 const p=make();p.open();const s=state();s.entity.vertical_speed_mps=2.5;p.update(s,0);
 assert.equal(val(p,'vertical'),'+490');assert.equal(p.vsiPointer.getAttribute('visibility'),'visible');
 assert.equal(p.vsiPointer.getAttribute('transform'),`translate(0 ${-Math.round(Math.min(1,2.5*196.850394/2000)*96*100)/100})`);
 s.entity.vertical_speed_mps=-40;p.update(s,200);assert.equal(p.vsiPointer.getAttribute('transform'),'translate(0 96)','pinned at the end of the scale');
 s.entity.vertical_speed_mps=undefined;s.entity.velocity_ecef_mps=undefined;p.update(s,400);assert.equal(val(p,'vertical'),'—');assert.equal(p.vsiPointer.getAttribute('visibility'),'hidden');p.destroy();
});

test('plan course and deviation ride on the heading rose; nothing is drawn without a plan or when stale',()=>{
 const p=make();p.open();const s=state();s.entity.heading_deg=90;
 s.mission={route_points:[{latitude_deg:0,longitude_deg:-.01,name:'A'},{latitude_deg:.004,longitude_deg:.02,name:'B'}],next_waypoint:'B'};
 p.update(s,0);
 assert.equal(p.cdi.getAttribute('visibility'),'visible');assert.match(p.pfdGuidance.textContent,/^PLAN \d{3}°\s+XTK \d+ m [LR]/);
 const rotation=Number(/rotate\((-?[\d.]+)\)/.exec(p.cdi.getAttribute('transform'))[1]);assert.ok(Math.abs(rotation)<45,'the course is within a turn of the heading');
 const bar=Number(/translate\((-?[\d.]+) 0\)/.exec(p.cdiBar.getAttribute('transform'))[1]);assert.ok(Math.abs(bar)<=40);
 s.stale=true;p.update(s,200);assert.equal(p.cdi.getAttribute('visibility'),'hidden');assert.equal(p.courseBug.getAttribute('visibility'),'hidden');
 s.stale=false;s.mission={route_points:[]};p.update(s,400);assert.equal(p.cdi.getAttribute('visibility'),'hidden');assert.equal(p.pfdGuidance.textContent,'NO FLIGHT PLAN');p.destroy();
});

test('the height of the plan: a line of words, the marks beside the tape and the height over the ground',()=>{
 const p=make(),s=state(),point=(m,altitude_m)=>({latitude_deg:0,longitude_deg:m/111320,altitude_m});p.open();
 const shown=node=>node.getAttribute('visibility')==='visible',marks=p.heightMarks;
 Object.assign(s.entity,{longitude_deg:2000/111320,heading_deg:90,altitude_m:260,height_m:180,airborne:true,velocity_ecef_mps:null,ground_speed_mps:50,vertical_speed_mps:0});
 s.telemetry.tilt_deg=88;s.mission={route_points:[point(0,300),point(5000,300),point(7000,100),point(7000,30)]};
 p.update(s,0);
 assert.equal(p.pfdHeight.textContent,'131 ft 낮음, 상승');assert.equal(p.pfdHeight.hidden,false);
 assert.ok(shown(marks.plan)&&shown(marks.bar)&&shown(marks.wanted)&&shown(marks.radio)&&shown(marks.ground));assert.ok(!shown(marks.lever));
 assert.match(marks.planMark.getAttribute('transform'),/translate\(0 -4\d/,'the plan is above');assert.equal(marks.radioText.textContent,'RA 590');
 assert.equal(p.altTarget.textContent,'984');assert.equal(p.altTarget.getAttribute('data-source'),'plan');
 // On the rotors the lever answers; on the way down the decision height counts.
 Object.assign(s.entity,{longitude_deg:7000/111320,altitude_m:80,height_m:50,ground_speed_mps:0,vertical_speed_mps:-3});s.telemetry.tilt_deg=0;p.update(s,200);
 assert.equal(p.pfdHeight.textContent,'수직 하강, 착륙');assert.ok(shown(marks.lever)&&!shown(marks.bar)&&!shown(marks.plan));
 assert.equal(marks.radio.getAttribute('data-below'),'true');
 // A height the pilot holds stands before the plan's.
 p.hardware={controls:{targets:{altitude:70}},paint(){},attitude(){}};p.update(s,400);assert.equal(p.altTarget.getAttribute('data-source'),'held');assert.equal(p.altTarget.textContent,'230');
 // Without heights in the plan, or without ground, nothing of it is drawn.
 p.hardware=null;s.mission={route_points:s.mission.route_points.map(({altitude_m,...at})=>at)};delete s.entity.height_m;p.update(s,600);
 assert.equal(p.pfdHeight.hidden,true);assert.ok([marks.plan,marks.lever,marks.bar,marks.wanted,marks.radio,marks.ground].every(node=>!shown(node)));assert.equal(p.altTarget.textContent,'');p.destroy();
});

test('the flight path marker needs attitude and a velocity, and is left out when hovering',()=>{
 const p=make();p.open();const east=[0,40,0],s=state();s.entity.velocity_ecef_mps=east;s.entity.heading_deg=90;s.entity.pitch_deg=4;s.entity.roll_deg=0;
 p.update(s,0);assert.equal(p.fpm.getAttribute('visibility'),'visible');assert.equal(p.trackMark.getAttribute('visibility'),'visible');
 assert.equal(p.fpmLayer.getAttribute('transform'),`rotate(0 ${PFD.cx} ${PFD.cy}) translate(0 ${4*PFD.k})`,'in the horizon\'s own frame');
 s.entity.velocity_ecef_mps=[0,3,0];p.update(s,200);assert.equal(p.fpm.getAttribute('visibility'),'hidden','too slow for a flight path angle');
 s.entity.velocity_ecef_mps=east;s.entity.pitch_deg=undefined;s.entity.roll_deg=undefined;s.entity.orientation_source='ground_track';p.update(s,400);assert.equal(p.fpm.getAttribute('visibility'),'hidden','no attitude');
 p.destroy();
});

test('aircraft systems: bars fill with the value and say their level in an attribute',()=>{
 const p=make();p.open();const s=state();
 p.update(s,0);assert.equal(p.systemBars.battery.children[0].style.width,'72%');assert.equal(p.systemBars.battery.getAttribute('data-level'),'ok');assert.equal(p.systemBars.tilt.children[0].style.width,'39%');
 s.telemetry.battery_soc_pct=28;p.update(s,200);assert.equal(p.systemBars.battery.getAttribute('data-level'),'low');
 s.telemetry.battery_soc_pct=12;p.update(s,400);assert.equal(p.systemBars.battery.getAttribute('data-level'),'critical');
 p.close();assert.equal(p.systemBars.battery.getAttribute('data-level'),'none');assert.equal(p.systemBars.battery.children[0].style.width,'0%');p.destroy();
});

test('nearest traffic is listed with range, bearing and relative height, and the half-range ring is named',()=>{
 const p=make();p.open();const s=state();s.entity.altitude_m=100;
 s.nearby=[{entity_id:'scenario:B',name:'B',latitude_deg:.02,longitude_deg:0,altitude_m:130},{entity_id:'scenario:A',name:'A',latitude_deg:0,longitude_deg:.01,altitude_m:60,stale:true},{entity_id:'U1',latitude_deg:0,longitude_deg:0}];
 p.update(s,0);
 const shown=p.trafficRows.filter(row=>!row.hidden);assert.equal(shown.length,2,'not itself');
 assert.equal(shown[0].children[0].textContent,'A');assert.equal(shown[0].children[1].textContent,'1.1 km');assert.equal(shown[0].children[2].textContent,'090°');assert.equal(shown[0].children[3].textContent,'−131');assert.equal(shown[0].getAttribute('data-stale'),'true');
 assert.equal(shown[1].children[3].textContent,'+98');
 assert.equal(p.ringLabels.children[0].textContent,'0.5 km');
 p.update({entity:{entity_id:'U1',latitude_deg:0,longitude_deg:0}},200);assert.equal(p.trafficRows.filter(row=>!row.hidden).length,0);assert.equal(p.trafficTitle.textContent,'TRAFFIC —','no traffic data is not an empty sky');
 p.destroy();
});

test('hold mode and the original stick source can be read together',()=>{
 const p=make();
 p.setControlInputs({source:'joystick',hold:{mode:'position',engaged:true}});
 assert.equal(p.inputMode.textContent,'HOVER');assert.equal(p.inputSource.textContent,'JOYSTICK');
 p.setControlInputs({source:'keyboard',hold:{mode:'altitude',engaged:true}});
 assert.equal(p.inputMode.textContent,'ALT HOLD');
 p.setControlInputs({source:'keyboard',hold:{mode:'off',engaged:false}});
 assert.equal(p.inputMode.textContent,'COMMAND');
 p.destroy();
});
