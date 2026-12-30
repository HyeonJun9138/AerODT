import test from 'node:test';
import assert from 'node:assert/strict';
import {airframeCameraPose} from '../../../visualization/web/airframe_camera.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {fakeDocument} from './fake_dom.mjs';
const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,100,200,300,1];
const profile={forward:[1,0,0],up:[0,1,0]};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
test('external mounts use the displayed aircraft frame, orthogonal orientation and outward directions',()=>{
 const before=structuredClone(matrix);
 for(const mode of ['front','rear','left','right','down']){
  const p=airframeCameraPose(matrix,profile,mode,6);assert.ok(p);
  near(Math.hypot(...p.direction),1);near(Math.hypot(...p.up),1);near(p.direction.reduce((n,x,i)=>n+x*p.up[i],0),0);
  if(mode==='front')assert.ok(p.position[0]>100&&p.direction[0]>0);
  if(mode==='rear')assert.ok(p.position[0]<100&&p.direction[0]<0);
  if(mode==='right')assert.ok(p.position[1]<200&&p.direction[1]<0);
  if(mode==='left')assert.ok(p.position[1]>200&&p.direction[1]>0);
  if(mode==='down')assert.ok(p.position[2]>300&&p.direction[2]===-1);
 }
 assert.deepEqual(matrix,before);assert.equal(airframeCameraPose(matrix,{}),null);assert.equal(airframeCameraPose([NaN],profile),null);
});
test('camera controls activate selected mode, power off and cockpit close release it',()=>{
 const calls=[],p=new CockpitPanel({document:fakeDocument,onCameraChange:v=>calls.push(v)});p.open();
 assert.equal(p.cameraEnabled,false);assert.ok(p.screens.pfd.querySelector('[data-readout=rpm]'));assert.equal(p.screens.nav.querySelector('[data-readout=rpm]'),null);assert.equal(p.screens.system.querySelector('[data-readout=rpm]'),null);
 p.root.querySelector('[data-action=camera-power]').click();assert.deepEqual(calls.at(-1),{enabled:true,mode:'front'});
 for(const mode of ['left','right','down','around']){p.root.querySelector(`[data-action=camera-${mode}]`).click();assert.equal(calls.at(-1).mode,mode);assert.equal(p.cameraButtons[mode].getAttribute('aria-pressed'),'true');}
 p.close();assert.equal(calls.at(-1).enabled,false);assert.equal(p.cameraCover.hidden,false);
});
