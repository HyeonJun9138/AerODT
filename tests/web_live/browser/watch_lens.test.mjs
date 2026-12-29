// The aircraft's own camera by its record (watch_lens.js), on the map and in the flight room.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {onboardMount} from '../../../visualization/web/watch_lens.js';
import {airframeCameraPose} from '../../../visualization/web/airframe_camera.js';
// The flight room imports the served /visualization/ mount; here it is the repository folder.
const repo=new URL('../../../',import.meta.url);
registerHooks({resolve:(specifier,context,next)=>next(specifier.startsWith('/visualization/')
  ?new URL('visualization/web/'+specifier.slice(15),repo).href:specifier,context)});
const {DroneScene}=await import(new URL('solutions/aam/flight_simulation/ui/drone_scene.js',repo).href);
const near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<e,`${a} != ${b}`);
const asset=id=>JSON.parse(readFileSync(new URL(`../../../models/visual_assets/aircraft/civilian/${id}/asset.json`,import.meta.url),'utf8'));

test('every air taxi says where its own camera is, at its nose, and VoloCity keeps the one in its cabin',()=>{
  for(const id of ['kp2a','kp2a_skid','joby_s4','amvlab_evtol','projectairsim_airtaxi']){
    const {cockpit}=asset(id),mount=onboardMount(cockpit);
    assert.ok(mount,id);
    assert.ok(mount.position_m[0]>2&&mount.position_m[1]>.5&&mount.position_m[2]===0,id);
    assert.deepEqual([mount.pitch_deg,mount.hfov_deg],[-12,78],id);
  }
  assert.equal(onboardMount(asset('volocity').cockpit),null);
  assert.equal(onboardMount(null),null);assert.equal(onboardMount({onboard_camera:{position_m:[1,2],pitch_deg:0,hfov_deg:78}}),null);
});

class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}}
const turned=[0,1,0,0, -1,0,0,0, 0,0,1,0, 100,200,300,1];     // nose along +y
const C={Cartesian3:Point,Math:{toRadians:d=>d*Math.PI/180},Matrix4:{
  multiplyByPoint:(m,p)=>new Point(m[0]*p.x+m[4]*p.y+m[8]*p.z+m[12],m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13],m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]),
  multiplyByPointAsVector:(m,p)=>new Point(m[0]*p.x+m[4]*p.y+m[8]*p.z,m[1]*p.x+m[5]*p.y+m[9]*p.z,m[2]*p.x+m[6]*p.y+m[10]*p.z)}};
test('the camera an aircraft carries sees the same on the map and in the flight room',()=>{
  const cockpit={...asset('kp2a').cockpit};
  cockpit.onboard_camera={...cockpit.onboard_camera,position_m:[3.7,1.3,.4]};
  const map=airframeCameraPose(turned,cockpit,'front',5);
  let room;
  const scene=Object.assign(Object.create(DroneScene.prototype),{C,mount:cockpit.onboard_camera,vdt:false,pilotMatrix:turned,site:{},
    model:{camera_hfov_deg:60,camera_offset_m:[9,9]},feed:{camera:{frustum:{},setView:value=>room=value}}});
  const pose=scene.pose={gimbal_deg:-12,heading_deg:0,pitch_deg:0,roll_deg:0,altitude_m:0};
  scene.feedCamera(pose);
  for(const [i,axis] of ['x','y','z'].entries()){
    near(room.destination[axis],map.position[i]);near(room.orientation.direction[axis],map.direction[i]);near(room.orientation.up[axis],map.up[i]);
  }
  near(scene.feed.camera.frustum.fov,78*Math.PI/180);
});
