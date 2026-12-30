import test from 'node:test';
import assert from 'node:assert/strict';
import {airframeCameraPose,protectCameraSurface,cockpitFramePacing} from '../../../visualization/web/airframe_camera.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {fakeDocument} from './fake_dom.mjs';
const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,100,200,300,1],profile={forward:[1,0,0],up:[0,1,0]};
class V{constructor(x,y,z){Object.assign(this,{x,y,z});}static distance(){return 10;}static fromRadians(x,y,z){return new V(x,y,z);}}
const C={Cartesian3:V,Cartographic:{fromCartesian:p=>({longitude:p.x,latitude:p.y,height:p.z})},Matrix4:{clone:m=>m.slice()},Axis:{X:0,Y:1}};
test('front is raised; down does not mount below the aircraft; around is one centred top view',()=>{
 assert.ok(airframeCameraPose(matrix,profile,'front',6).position[2]>=302);
 assert.equal(airframeCameraPose(matrix,profile,'down',6).position[2],300.5);
 const p=airframeCameraPose(matrix,profile,'around',6,[0,0,1]);
 assert.deepEqual(p.position,[100,200,318]);assert.equal(p.direction[2],-1);
 assert.equal(p.up[0],1);assert.deepEqual(matrix.slice(12,15),[100,200,300]);
});
test('loaded DEM and aircraft centre clamp downward camera without mutating pose or observation',()=>{
 const pose={mode:'down',position:[100,200,296],direction:[0,0,-1],up:[1,0,0]};
 assert.equal(protectCameraSurface(C,pose,{matrix},{getHeight:()=>305},{}).position[2],305.5);
 assert.equal(protectCameraSurface(C,pose,{matrix},{getHeight:()=>undefined},{}).position[2],300.5);
 assert.equal(pose.position[2],296);assert.equal(matrix[14],300);
 const flying={...pose,position:[100,200,500]};assert.equal(protectCameraSurface(C,flying,{matrix},{getHeight:()=>305},{}),flying);
});
test('cockpit pacing sheds expensive frames without changing detection throughput defaults',()=>{
 assert.equal(cockpitFramePacing(12,16),200);
 assert.ok(cockpitFramePacing(120,16)>=1000);
 assert.equal(cockpitFramePacing(10,150),450);
 assert.ok(cockpitFramePacing(NaN,16)>=500);
});
test('top controls include a power toggle, remove capture and explanatory footer',()=>{
 const p=new CockpitPanel({document:fakeDocument});p.open();
 assert.equal(p.root.querySelector('[data-action=camera-capture]'),null);
 assert.equal(p.root.querySelector('.cockpit-camera-bottom'),null);
 assert.equal(p.screens.system.querySelector('.cockpit-camera-modes').children.length,6);
 p.cameraOff.click();assert.equal(p.cameraEnabled,true);assert.equal(p.cameraOff.getAttribute('aria-pressed'),'true');
 p.cameraButtons.around.click();assert.match(p.cameraLabel.textContent,/TOP VIEW/);
 p.cameraOff.click();assert.equal(p.cameraEnabled,false);p.destroy();
});
