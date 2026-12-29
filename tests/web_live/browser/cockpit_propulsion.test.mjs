import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument as document} from './fake_dom.mjs';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {CockpitFascia} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_fascia.js';
import {cockpitInstrumentState} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_state.js';
import {AIRFRAMES} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_airframes.js';
import {propulsionReadings} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_propulsion.js';
const profile=JSON.parse(readFileSync(new URL('../../../models/visual_assets/aircraft/civilian/kp2a/asset.json',import.meta.url),'utf8')).cockpit;
const rotor=(id,rpm,thrust,tilt)=>({id:'Prop_'+id+'_actuator',speed_radps:rpm*Math.PI/30,thrust_n:thrust,tilt_actual_rad:tilt});
function state(){
 const rotors=[rotor('RR',221,124,0),rotor('FR',820,1790,1),rotor('FL',815,1795,1.1),rotor('RL',216,119,0)];
 return {epoch:{aircraft:{battery_capacity_kwh:320}},entity:{entity_id:'kp-2',actuator_observation:{
   schema_version:1,airframe:'vtol-front-tiltrotor',rotors,tilts:{right:{rotor_id:rotors[1].id,command:1,target_rad:Math.PI/2,rate_radps:.5},
    left:{rotor_id:rotors[2].id,command:.94}}}},telemetry:{battery_soc_pct:65,rotor_rpm:518,tilt_deg:58}};
}
function rig(){
 const events=[],p=new CockpitPanel({document,onCameraChange:e=>events.push(e)});
 const f=p.hardware=new CockpitFascia(p,{},()=>{});
 p.open();p.setCabin(profile);f.mount(profile);
 return {p,f,events};
}
test('shaft RPM and thrust follow the rotor name even when the order changes',()=>{
 const s=state();
 const a=propulsionReadings(s);
 assert.deepEqual(a.shafts.map(x=>Math.round(x.rpm)),[815,820,216,221]);
 assert.deepEqual(a.shafts.map(x=>x.thrust),[1795,1790,119,124]);
 assert.equal(a.shafts[0].target,null,'a normalized command is not a measured or target angle');
 assert.equal(a.shafts[1].target,90);
 assert.ok(Math.abs(a.shafts[1].rate-28.64789)<.0001);
 assert.ok(Math.abs(a.shafts[0].angle-63.02536)<.0001);
 const o=s.entity.actuator_observation;
 o.rotors=Object.fromEntries(o.rotors.map(r=>[r.id,r]));
 assert.deepEqual(propulsionReadings(s),a);
 assert.equal(a.energy.remaining,208);
 assert.equal(a.energy.power,null);
});
test('missing measurements, unsupported packets and stale states never copy overall RPM to a motor',()=>{
 const s=state(),o=s.entity.actuator_observation;
 o.rotors.pop();o.rotors[0].speed_radps=NaN;o.rotors[2].thrust_n=Infinity;
 assert.deepEqual(propulsionReadings(s).shafts.slice(2).map(x=>x.rpm),[null,null]);
 assert.equal(propulsionReadings(s).shafts[0].thrust,null);
 for(const input of [{...s,stale:true},{...s,entity:{...s.entity,quality:'stale'}},{...s,entity:{}},{}]){
   assert.ok(propulsionReadings(input).shafts.every(x=>x.rpm===null&&x.angle===null&&x.thrust===null));
 }
 assert.equal(propulsionReadings({...s,stale:true}).energy.soc,null);
 o.airframe='vtol-joby-tiltrotor';
 assert.equal(propulsionReadings(s).shafts[1].rpm,null);
 assert.equal(propulsionReadings(s).rpm,518);
});
test('transplanted glass uses the actual actuator list, clears stale values and distinguishes an average',()=>{
 const {p}=rig(),shown=id=>p.propulsion.svg.querySelector('[data-shaft='+id+']').textContent;
 p.setCabin({screens:profile.screens,cockpit_module:{...profile.cockpit_module,transplant:{}}});
 const s=state(),o=s.entity.actuator_observation;
 o.airframe='vtol-joby-tiltrotor';
 o.rotors=Array.from({length:6},(_,i)=>rotor(String(i+1),400+i,1,.25));
 p.update(s,300);
 const system=p.propulsion;
 assert.equal(system.craft,AIRFRAMES.joby_s4,'the packet names the aircraft');
 assert.equal(system.data.shafts.length,6);assert.equal(shown('6'),'405');
 system.select('tilt');assert.ok(system.data.shafts.every(unit=>unit.angle.toFixed(1)==='14.3'));
 assert.equal(system.views.epu.g.getAttribute('display'),'none');
 system.select('epu');system.update({...s,stale:true});
 assert.equal(p.cameraAge.textContent,'STALE');
 assert.equal(shown('1'),'—');
 system.update({telemetry:s.telemetry});
 assert.equal(p.cameraAge.textContent,'AVG ONLY');
 assert.equal(shown('1'),'—','an average is not shown as the speed of one rotor');
 assert.match(system.views.epu.g.textContent,/AVG RPM—?518|518/);
 p.destroy();
});

test('only matching multi-aircraft energy detail can supply signed power and capacity',()=>{
 const energy={power_kw:-46.2,capacity_kwh:100,remaining_kwh:65,charge_state:'charging',target_pct:90};
 const arg={entity:{entity_id:'scenario:K2'},missionDetail:{state:{aircraft_id:'K2',battery_pct:65,energy}}};
 assert.equal(propulsionReadings(cockpitInstrumentState(arg)).energy.power,-46.2);
 arg.entity.entity_id='scenario:K9';
 assert.equal(propulsionReadings(cockpitInstrumentState(arg)).energy.power,null);
});
test('physical EPU, BATT and TILT switch the same MFD, turning off the camera releases its renderer',()=>{
 const {p,f,events}=rig(),s=state();
 p.update(s,200);
 assert.equal(p.propulsion.page,'epu');assert.equal(p.propulsion.root.hidden,false);
 assert.equal(p.propulsion.root.querySelector('[data-shaft=FL]').textContent,'815');
 assert.equal(events.length,0);
 f.keys.batt.click();
 assert.equal(p.propulsion.page,'batt');assert.equal(p.cameraEnabled,false);
 assert.equal(p.propulsion.root.querySelector('[data-energy=soc]').textContent,'65');
 p.root.querySelector('[data-action=systems-tilt]').click();
 assert.equal(p.propulsion.page,'tilt');assert.equal(f.keys.tilt.getAttribute('aria-pressed'),'true');
 p.cameraButtons.left.click();assert.ok(p.propulsion.root.hidden);
 f.keys.epu.click();
 assert.equal(events.length,2);assert.deepEqual(events.at(-1),{mode:'left',enabled:false});
 assert.equal(p.cameraEnabled,false);assert.equal(p.propulsion.root.hidden,false);
 f.keys.tilt.click();assert.equal(f.keys.back,undefined);f.keys.epu.click();assert.equal(p.propulsion.page,'epu');
 p.update({...s,stale:true},210);
 assert.equal(p.propulsion.root.querySelector('[data-shaft=FL]').textContent,'—');
 p.close();p.open();p.setCabin({screens:profile.screens});
 assert.equal(p.propulsion.root.hidden,true);
 assert.equal(p.cameraCover.hidden,false);
 p.destroy();
});

test('legacy controller commands stay percentages and battery deltas use only this recorded plan',()=>{
 const s=state();
 s.epoch.request={battery_start_pct:75};
 const a=propulsionReadings(s);
 assert.equal(a.energy.netUsed,32);
 assert.equal(a.energy.power,null);
 assert.equal(a.shafts[0].command,94);
 assert.equal(a.shafts[0].target,null);
 s.telemetry.battery_soc_pct=0;
 assert.equal(propulsionReadings(s).energy.netUsed,240);
 s.telemetry.battery_soc_pct=120;
 assert.equal(propulsionReadings(s).energy.netUsed,null);
 assert.equal(propulsionReadings({...s,stale:true}).energy.netUsed,null);
 const single=cockpitInstrumentState({entity:{entity_id:'scenario:only',battery_pct:25}});
 assert.equal(propulsionReadings(single).energy.soc,25);
});

test('no late camera label overwrites the repurposed KP-2 display',()=>{
 const {p}=rig();
 p.update(state(),100);
 p.setCameraEnabled(true);p.setCameraEnabled(false);
 p.setCameraStatus({age:'● 3D LIVE',label:'CAM 01'});
 assert.equal(p.cameraAge.textContent,'ACTUATOR');
 assert.equal(p.cameraLabel.textContent,'ELECTRIC PROPULSION');
 p.destroy();
});
