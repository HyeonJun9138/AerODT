import test from 'node:test';import assert from 'node:assert/strict';
import {observedCockpit,plannedGround,trackSpeed} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_observed.js';
import {CockpitConsole} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
import {fakeDocument} from './fake_dom.mjs';
test('multi cockpit hardware follows sampled attitude and RPM, remains read only, and never borrows another aircraft',()=>{
 const entity={entity_id:'scenario:A',flight_phase:'cruise',battery_pct:83};
 const sample={pitch_deg:-15,roll_deg:12,rotor_radps:300};
 const detail={state:{aircraft_id:'A',airborne:true,on_board:4}};const before=structuredClone({entity,sample,detail});
 const o=observedCockpit(entity,sample,detail);assert.equal(o.controls.throttle,.5);assert.equal(o.controls.pitch,-.5);assert.equal(o.controls.roll,.4);assert.equal(o.controls.enabled,false);
 assert.equal(o.ground.phase,'airborne');assert.equal(o.telemetry.passengers,4);assert.equal(o.telemetry.battery_pct,83);assert.equal(o.ground.door_state,'미수신');
 assert.equal(observedCockpit({...entity,entity_id:'scenario:B'},sample,detail).telemetry.passengers,null);assert.deepEqual({entity,sample,detail},before);
});
test('multi turnaround reads passenger and charger observations while procedure buttons remain disabled',()=>{
 const p=new CockpitConsole({document:fakeDocument});
 const entity={entity_id:'scenario:A',flight_phase:'charge',battery_pct:77},state={aircraft_id:'A',airborne:false,on_board:0,energy:{charge_state:'charging'}};
 let o=observedCockpit(entity,{}, {state});p.update({...o,controls:null});assert.equal(p.groundStatus.textContent,'충전 중');assert.equal(p.passengers.textContent,'0');assert.equal(p.charger.textContent,'CONNECTED');assert.equal(p.energy.textContent,'77 %');assert.equal(p.ground.disabled,true);assert.equal(p.releaseButton.disabled,true);assert.equal(p.controlsRoot.hidden,true);
 state.passenger_flow={phase:'alighting',on_board:2};o=observedCockpit(entity,{}, {state});p.update({...o,controls:null});assert.equal(p.passengers.textContent,'2');assert.equal(p.groundStatus.textContent,'승객 하차');
 p.update({...o,controls:null,stale:true});assert.equal(p.phase.textContent,'STALE');p.destroy();
});
test('the lever of an observed aircraft stands on the scale of its own rotor',()=>{
 const at=full=>observedCockpit({},{rotor_radps:58},null,full).controls.throttle;
 assert.ok(at(1112.54)>.49&&at(1112.54)<.51);assert.ok(at()<.1,'one that is not listed keeps the fixed range');
 assert.equal(observedCockpit({},{}).controls.throttle,null);
});
test('a planned flight reads its ground page off the plan, and nothing in it is called unreceived',()=>{
 const p=new CockpitConsole({document:fakeDocument});
 const plan={departure:{gate:'G1',fato:'F1'},arrival:{gate:'G4',fato:'F2'},vehicle:{passengers:2}};
 const show=(sample,cabin)=>p.update({ground:plannedGround(plan,sample,cabin),telemetry:{airborne:sample.kind==='air'},psuless:true});
 show({kind:'ground',stage:'gate_out'},{phase:'boarding',active:true,open:1,seats:1});
 assert.deepEqual([p.groundStatus.textContent,p.passengers.textContent,p.door.textContent],['승객 탑승','1','OPEN']);
 show({kind:'ground',stage:'gate_out'},{phase:'boarding',active:false,open:0,seats:2});
 assert.deepEqual([p.groundStatus.textContent,p.passengers.textContent,p.groundNote.textContent],['지상 이동','2','주기장 G1 / FATO F1']);
 show({kind:'air',stage:'cruise'},null);assert.equal(p.groundStatus.textContent,'비행 중');
 show({kind:'ground',stage:'charge'},null);assert.deepEqual([p.groundStatus.textContent,p.charger.textContent,p.groundNote.textContent],['충전 중','CONNECTED','주기장 G4 / FATO F2']);
 p.destroy();
});
test('the ground speed of a played flight comes off its track, not in a jump along it',()=>{
 const at=(time_s,north)=>({time_s,position:{latitude:37+north/111320,longitude:127}});
 let track=trackSpeed(null,at(10,0));assert.equal(track.speed,undefined);
 track=trackSpeed(track,at(10.5,20));assert.ok(Math.abs(track.speed-40)<.01);
 assert.equal(trackSpeed(track,at(10.5,20)),track,'paused');
 const up=(time_s,altitude_m)=>({time_s,position:{latitude:37.5,longitude:127,altitude_m}});
 assert.equal(trackSpeed(trackSpeed(null,up(4,100)),up(4.5,102)).climb,4);assert.equal(trackSpeed(track,at(11,40)).climb,undefined,'no height, no climb');
 assert.equal(trackSpeed(track,at(300,9000)).speed,undefined);assert.equal(trackSpeed(track,at(2,0)).speed,undefined);
 assert.equal(trackSpeed(track,{}),null);
});
