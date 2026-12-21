import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {measuredRotorGroups,RotorObservationPose} from '../../../../digital_twin/visualization/web/rotor_observation_pose.js';

test('KP2A measured rig maps physical identities and preserves rear spin at full front tilt',()=>{
  const asset=JSON.parse(fs.readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/asset.json',import.meta.url)));
  for(const spec of [asset.rotors,asset.flight_visual.rotors]){
    const before=JSON.stringify(spec),groups=measuredRotorGroups(spec);
    assert.equal(groups.length,4);
    for(const {id,spec:s} of groups){
      assert.equal(s.nodes.length,1);
      assert.equal(s.nodes[0].stop_at_tilt_deg,undefined);
      assert.equal(s.tilt.nodes.length>0,id.includes('_F'));
      if(id.includes('_R'))assert.equal(s.tilt.links.length,0);
    }
    assert.equal(JSON.stringify(spec),before,'legacy visual policy is preserved');
  }
});

test('unrelated visual models cannot claim a KP2A actuator binding',()=>{
  assert.deepEqual(measuredRotorGroups({nodes:[{name:'unrelated'}]}),[]);
});

test('conventional AirTaxi binds all four physical rotor identities to their own shrouds',()=>{
  const asset=JSON.parse(fs.readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/aircraft/civilian/projectairsim_airtaxi/asset.json',import.meta.url)));
  const before=JSON.stringify(asset.rotors),groups=measuredRotorGroups(asset.rotors,'vtol-quad-tiltrotor');
  assert.equal(groups.length,4);
  for(const {id,spec} of groups){
    const corner=id.replace('Prop_','').replace('_actuator','');
    assert.equal(spec.nodes.length,1);assert.equal(spec.tilt.nodes.length,2);
    assert.ok(spec.tilt.nodes.every(n=>n.endsWith('_'+corner)));
  }
  assert.equal(JSON.stringify(asset.rotors),before);
});

test('four-tilt runtime observations drive each real angle and RPM, never the zero scalar fallback',()=>{
  const rig=Object.create(RotorObservationPose.prototype),received=[];
  rig.measured=true;rig.legacy={advance(){assert.fail('measured airframe must use individual observations');}};
  const ids=['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator'];
  rig.groups=ids.map(id=>({id,pose:{advance:(...args)=>{received.push([id,...args]);return true;}}}));
  const rotors=Object.fromEntries(ids.map((id,i)=>[id,{speed_radps:100+i,tilt_actual_rad:.2+i*.1}]));
  assert.equal(rig.advance(.04,0,0,true,{airframe:'vtol-quad-tiltrotor',rotors}),true);
  assert.deepEqual(received,ids.map((id,i)=>[id,.04,100+i,.2+i*.1,true]));
});

test('hinges follow measured rates on the physics clock across object and tuple observations',()=>{
  const rig=Object.create(RotorObservationPose.prototype), id='Prop_FL_actuator';
  let read;
  rig.measured=true;
  rig.groups=[{id,pose:{advance:(_dt,speed,angle)=>{read={speed,angle};return true;}}}];
  const a={airframe:'vtol-front-tiltrotor',physics_time_s:3,package_id:'A',
    rotors:{[id]:{speed_radps:20,tilt_actual_rad:.2}},tilts:{left:{rotor_id:id,rate_radps:0,target_rad:1.4}}};
  const b={...a,physics_time_s:3.5,rotors:[{id,speed_radps:60,tilt_actual_rad:.4}],
    tilts:[{rotor_id:'Prop_FR_actuator',rate_radps:-.4},{rotor_id:id,rate_radps:.4}]};
  const at=(dt,to,t=.5)=>{rig.advance(dt,0,0,true,a,to,t);return read;};
  assert.equal(at(.016,b).speed,40);
  assert.ok(Math.abs(at(.016,b).angle-.275)<1e-12);
  assert.deepEqual(at(.016,b),at(.128,b));
  assert.ok(Math.abs(at(.016,{...b,tilts:[]}).angle-.3)<1e-12);
  assert.equal(at(.016,{...b,package_id:'B'}).angle,.2);
  const reversed={...b,tilts:[{rotor_id:id,rate_radps:-200}]};
  for(let i=0;i<=10;i++){
    const {angle}=at(.01,reversed,i/10);
    assert.ok(angle>=.2&&angle<=.4);
  }
});

test('a pose from a different airframe cannot drive the previous measured rig through a reused actuator id',()=>{
  const rig=Object.create(RotorObservationPose.prototype);
  rig.airframe='vtol-front-tiltrotor';rig.measured=true;
  rig.groups=[{id:'Prop_FL_actuator',pose:{advance(){assert.fail('cross-airframe drive');}}}];
  rig.legacy={advance(){assert.fail('must not fall back to a collective tilt');}};
  const obs={airframe:'vtol-quad-tiltrotor',rotors:{Prop_FL_actuator:{speed_radps:17,tilt_actual_rad:.33}}};
  assert.equal(rig.advance(.04,0,0,true,obs),false);
});
