// A cockpit can say where its side-stick and thrust lever are (asset.json cockpit.controls);
// without that they hang off the NAV display as before (digital_twin/visualization/web/cockpit_inceptors.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inceptorFrame} from '../../../../digital_twin/visualization/web/cockpit_inceptors.js';
import {CockpitThrottle,throttleFrame} from '../../../../digital_twin/visualization/web/cockpit_throttle.js';
import {CockpitStick} from '../../../../digital_twin/visualization/web/cockpit_stick.js';

const NAV={id:'nav',center:[2.3,0.9,0],width:0.184,height:0.144,right:[0,0,1],up:[0,1,0]};
const PROFILE={screens:[NAV]};

test('without a record the NAV-hung frame stands exactly',()=>{
  const f=throttleFrame(PROFILE);
  assert.equal(inceptorFrame(PROFILE,'throttle',f),f);
  assert.equal(inceptorFrame({...PROFILE,controls:{throttle:{anchor:[1,2]}}},'throttle',f),f,'a broken anchor is ignored');
  assert.equal(inceptorFrame({...PROFILE,controls:{throttle:{anchor:[1,2,3],right:[0,1,0],up:[0,1,0]}}},'throttle',f),f,
    'axes that make no frame are ignored');
  assert.equal(inceptorFrame(PROFILE,'throttle',null),null);
});

test('a recorded inceptor keeps its size and takes its place and axes',()=>{
  const f=throttleFrame(PROFILE);
  const g=inceptorFrame({...PROFILE,controls:{throttle:{anchor:[1.9,0.815,-0.355]}}},'throttle',f);
  assert.deepEqual(g.anchor,[1.9,0.815,-0.355]);
  assert.equal(g.span,f.span);assert.equal(g.rise,f.rise);
  assert.deepEqual(g.toward,[-1,0,0],'upright, facing the pilot');
});

test('the side-stick and the thrust lever go where the cockpit puts them',()=>{
  const profile={...PROFILE,controls:{stick:{anchor:[1.905,0.813,0.355]},throttle:{anchor:[1.905,0.815,-0.355]}}};
  assert.deepEqual(new CockpitStick({},{}).placement(profile).anchor,[1.905,0.813,0.355]);
  assert.deepEqual(new CockpitThrottle({},{}).placement(profile).anchor,[1.905,0.815,-0.355]);
  // And without the record, where they always were.
  const stick=new CockpitStick({},{}).placement(PROFILE),lever=new CockpitThrottle({},{}).placement(PROFILE);
  assert.ok(Math.abs(stick.anchor[2]-0)<1e-12&&lever.anchor[2]<0);
});

test("KP-2A's record puts them on its consoles, beside the seat, at armrest height",()=>{
  const asset=JSON.parse(readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/asset.json',import.meta.url),'utf8'));
  const {controls,eye}=asset.cockpit;
  assert.ok(controls?.stick&&controls?.throttle);
  assert.ok(controls.stick.anchor[2]>0.3&&controls.throttle.anchor[2]<-0.3,'right stick, left lever');
  for(const c of [controls.stick,controls.throttle]){
    assert.ok(c.anchor[0]>eye[0]&&c.anchor[0]<eye[0]+0.2,'just ahead of the pilot');
    assert.ok(c.anchor[1]<eye[1]-0.25,'at hand height, well below the eye');
  }
});
