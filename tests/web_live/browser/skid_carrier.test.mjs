import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {carrierFit,plannedSkidPose} from '../../../visualization/web/skid_carrier.js';
import {carrierSignal} from '../../../visualization/web/skid_carrier_audio.js';
import {acousticProfile, soundFrame, soundMemory} from '../../../visualization/web/drone_sound_model.js';
import {entitySoundProfile} from '../../../visualization/web/entity_sound_profile.js';
import {sceneSoundSample} from '../../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';
import {displayAssetId} from '../../../visualization/web/visual_variants.js';
import {uamPhaseName} from '../../../visualization/web/entity_labels.js';
import {gateTakeoff} from '../../../solutions/aam/flight_simulation/ui/vdt_gate_controls.js';
import {definitionFromForm} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {carrierCard} from '../../../platform/web/vertiport_operations.js';
import {taxiing} from '../../../platform/web/vertiport_ground_routes.js';
import {buildElement} from '../../../platform/web/dom_builder.js';
import {fakeDocument} from './fake_dom.mjs';

test('planned skid transport follows recorded taxi timing on either deck and when seeking',()=>{
  const leg={stage:'gate_out',start_s:20,ground_motion:{times_s:[35,42,55]}};
  const plan={aircraft:{asset_id:'kp2a_skid'},legs:[leg]};
  const at=(time_s,changes={})=>plannedSkidPose(plan,{time_s,leg_index:0,stage:leg.stage,
    heading_deg:90,distance_done_m:18,...changes});
  assert.equal(at(36),null);
  assert.deepEqual([45,51,54,60,76,79,84].map(t=>at(t).phase),
    ['approach','engage','lift','loaded','lower','release','clear']);
  assert.ok(at(45).east_m>0);
  assert.equal(at(60).lift_m,.18);
  assert.equal(at(60).travel_m,18);
  assert.equal(at(60).grip,1);
  assert.equal(at(54).lift_m,at(76).lift_m);
  assert.equal(at(90),null);
  for(const changes of [{manual:true},{airborne:true},{stage:'charge'},{leg_index:1}]){
    assert.equal(at(60,changes),null);
  }
  leg.stage='gate_in';
  assert.ok(at(45).east_m<0);
  assert.equal(at(79).phase,'release');
  assert.equal(at(60).reverse,true);
  // Every aircraft without wheels is carried in a planned flight, as on a day of operations.
  for(const id of ['projectairsim_airtaxi','volocity']){
    plan.aircraft.asset_id=id;
    assert.equal(at(60).phase,'loaded');
  }
  for(const id of ['kp2a','joby_s4','amvlab_evtol']){
    plan.aircraft.asset_id=id;
    assert.equal(at(60),null);
  }
});

test('the carrier display uses the real AirTaxi track and VoloCity leg positions',()=>{
  const air=carrierFit(null,1,'projectairsim_airtaxi'), volo=carrierFit(null,1,'volocity');
  assert.ok(Math.abs(air.track*.952-2.231)<1e-6);
  assert.ok(Math.abs(volo.track*.952-.62)<1e-6);
  assert.ok(Math.abs(volo.center+volo.length*1.02-.80)<1e-6);
  assert.ok(Math.abs(volo.center-volo.length*1.02+.62)<1e-6);
});

test('a port can specify a pool or leave it on automatic, and queued aircraft do not animate taxiways',()=>{
  const fields={name:'T',latitude:37.,longitude:127.,heading_deg:0,gates:4,fatos:['both']};
  assert.equal(definitionFromForm({...fields,carrier_count:'1'}).definition.carrier_count,1);
  assert.equal(definitionFromForm({...fields,carrier_count:''}).definition.carrier_count,undefined);
  assert.ok(definitionFromForm({...fields,carrier_count:'5'}).errors.length);
  const state={aircraft_id:'Q',phase:'gate_out',on_ground:true,from:'G1',to:'F1',taxiing:false};
  assert.equal(taxiing([state]).length,0);
  const e=(...args)=>buildElement(fakeDocument,...args);
  const carriers={units:[{equipment:'VP-K01',phase:'secured',busy_s:70,flight_id:'OUT1',gate:'G1'}],
    queue:[{flight_id:'IN2',inbound:true,gate:'G2',wait_s:74}]};
  const card=carrierCard(e,fields,{carriers});
  assert.match(card.textContent,/0 \/ 1.*승객 탑승.*OUT1.*1:10.*IN2.*FATO → G2.*1:14/);
  assert.doesNotMatch(carrierCard(e,fields,{carriers,stale:true}).textContent,/OUT1|IN2/);
});

test('KADA saddle centres track the two real cross tubes at either flight scale',()=>{
  const root = new URL('../../../models/',import.meta.url);
  const meta=JSON.parse(readFileSync(new URL('visual_assets/aircraft/civilian/kp2a_skid/asset.json',root)));
  const gear=meta.flight_visual.landing_gear;
  for(const span of [10,13.2]) {
    const scale=span/meta.flight_visual.measured_extent_m;
    const fit=carrierFit(gear,scale);
    for(const {foot} of gear.struts) {
      assert.ok(Math.abs(Math.abs(foot[0]*scale-fit.center)-1.02*fit.length)<1e-5);
      assert.ok(Math.abs(Math.abs(foot[2]*scale)-.952*fit.track)<1e-5);
    }
    assert.ok(fit.center+2.03*fit.length>gear.skid_x_file[1]*scale);
  }
  const model=readFileSync(new URL('../../../visualization/web/kada_skid_carrier.glb',import.meta.url));
  assert.equal(model.readUInt32LE(8),model.length);
  const data=JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  assert.deepEqual(data.nodes.map(n=>n.name),['KADA','Shoes_L','Wheel_L_aft','Wheel_L_fore','Shoes_R','Wheel_R_aft','Wheel_R_fore']);
  // Three carriers by a stand were a fifth of all draw commands of the picture while every colour was one of its own.
  assert.equal(data.nodes.reduce((sum,n)=>sum+data.meshes[n.mesh].primitives.length,0),8);
});

test('the scheduled variant matches dispatch, and a manual carrier hold blocks takeoff including release',()=>{
  const roles=['S1','S2','S3'].map(id=>displayAssetId({source:'scenario',entity_id:'scenario:'+id,visual_asset_id:'kp2a'}));
  assert.deepEqual(roles,['kp2a_skid','kp2a','kp2a_skid']);
  for(const phase of ['approach','engage','lift','loaded','lower','release','clear']) {
    assert.equal(gateTakeoff({ground_service:{stage:'carrier',carrier:{phase}}}),false);
    assert.notEqual(uamPhaseName('gate_in',{skid_carrier:{phase}}),uamPhaseName('gate_in'));
  }
});

const pose={equipment:'G1',phase:'lift',grip:1,lift_m:.09,travel_m:0,north_m:0,east_m:0};
const sample={id:'A',pose,level:1,time:1,speed:0,distance:6};
test('shoe contacts fire once, lifting sounds different from lowering, waiting and a frozen clock are quiet',()=>{
  const engage=carrierSignal({...sample,pose:{...pose,phase:'engage'},time:.9},null,0);
  const lift=carrierSignal(sample,engage,.1);
  assert.ok(lift.motor>0 && lift.hit && !lift.drive);
  assert.equal(carrierSignal(sample,lift,.2).hit,false);
  const lower=carrierSignal({...sample,pose:{...pose,phase:'lower'}},null,0);
  assert.ok(lower.motor>0 && lower.motorHz<lift.motorHz);
  assert.ok(carrierSignal({...sample,inside:true},null,0).gain<lift.gain);
  assert.equal(carrierSignal({...sample,distance:160},null,0).gain,0);
  let last=lift;
  for(const now of [.6,.9,1.5]){
    last=carrierSignal(sample,last,now);
    assert.equal(last.motor,0);
  }
  const hold=carrierSignal({...sample,pose:{...pose,phase:'loaded'},time:1.1},lift,.2);
  assert.ok(hold.hit && !hold.drive && !hold.motor);
  assert.ok(!carrierSignal({...sample,time:8},engage,.2).hit);
});

test('empty return rolls backwards, blocked wheels stop and faster travel raises the drive pitch',()=>{
  const run=(travel_m,time,previous)=>carrierSignal({...sample,time,pose:{...pose,phase:'clear',travel_m}},previous,time);
  const start=run(12,0), slow=run(11.9,.1,start), fast=run(11.6,.2,slow), held=run(11.6,.3,fast);
  assert.ok(slow.drive>0 && fast.drive>slow.drive && fast.motorHz>slow.motorHz);
  assert.equal(held.drive,0);
  assert.equal(held.motor,0);
});

test('manual VDT hears one set of wheels, and pauses all carrier sounds with the flight',()=>{
  const model={id:'kp2a',span_m:10,mass_kg:2000,propellers:[]};
  const profile=acousticProfile(model,'vdt');
  const frame=(carrier,paused=false)=>soundFrame({profile,model,memory:soundMemory(profile),
    state:{grounded:true,north_m:0,east_m:0,north_mps:1.5,east_mps:2,altitude_m:0,
      time_s:32,paused,ground_service:{stage:'taxi_out',carrier}}});
  const loaded={...pose,phase:'loaded',lift_m:.18};
  assert.equal(frame(loaded).carrier.speed,2.5);
  assert.equal(frame(loaded).airframe.roll_level,0);
  assert.equal(frame(loaded,true).carrier,undefined);
  assert.ok(frame(null).airframe.roll_level>0);
});

test('fleet hears the visible carrier at its own position with the aircraft powered off',()=>{
  const entity={entity_id:'A',kind:'uam',grounded:true,state_time:12,rotor_radps:0,motor_state:'off',skid_carrier:pose};
  const item={entity,position:{x:40,y:0,z:0}};
  const unit={visible:true,matrix:{12:-12,13:0,14:0}};
  const globe={viewer:{camera:{positionWC:{x:0,y:0,z:0},rightWC:{x:1,y:0,z:0}}},
    items:new Map([['A',item]]),entityScene:{carriers:new Map([[item,unit]])}};
  const carrier=sceneSoundSample(globe).carriers[0];
  assert.equal(carrier.distance,12);
  assert.equal(carrier.pan,-1);
  assert.equal(carrier.own,false);
  globe.selected='A';
  assert.ok(sceneSoundSample(globe).carriers[0].own);
  assert.equal(entitySoundProfile({...entity,speed_mps:3},10).roll,0);
  unit.visible=false;
  assert.equal(sceneSoundSample(globe).carriers,undefined);
});
