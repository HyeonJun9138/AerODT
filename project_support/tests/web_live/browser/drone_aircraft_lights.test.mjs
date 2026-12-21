import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CameraAircraftLights} from '../../../../digital_twin/visualization/web/camera_aircraft_lights.js';
import {lampColours,lightPair,upperHeight,lowerHeight,lampRadius} from '../../../../digital_twin/visualization/web/civil_aircraft_lights.js';

const packagePath=new URL('../../../../digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json',import.meta.url);
const rig=JSON.parse(readFileSync(packagePath)).models.camera.reality_cameras;
const rad=Math.PI/180,side=512;
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function render(number,world,pose,{skipLower=false}={}){
  const rgb=new Uint8ClampedArray(16*side*side);
  const h=pose.heading_deg*rad,c=Math.cos(h),s=Math.sin(h);
  const local=[world[0]-pose.east_m,world[1]-pose.height_m,world[2]+pose.north_m];
  const base=[-(c*local[2]-s*local[0]),c*local[0]+s*local[2],-local[1]];
  for(const [cam,m] of rig.mounts.entries()){
    for(const [index,height] of [upperHeight,lowerHeight].entries()){
      if(skipLower&&index)continue;
      const dx=base.map((a,i)=>a-m.offset_frd_m[i]-(i===2?height:0));
      const distance=Math.hypot(...dx),v=dx.map(x=>x/distance);
      const axis=m.direction_frd,up=m.image_up_frd;
      const right=[axis[1]*up[2]-axis[2]*up[1],axis[2]*up[0]-axis[0]*up[2],axis[0]*up[1]-axis[1]*up[0]];
      const theta=Math.acos(dot(v,axis));
      if(theta>=rig.hfov_deg*rad/2||theta<1e-6)continue;
      const k=theta/(rig.hfov_deg*rad*Math.sin(theta));
      const x=side*(.5+k*dot(v,right))-.5,y=side*(.5-k*dot(v,up))-.5;
      const px=lampRadius*side/(rig.hfov_deg*rad*distance),colour=lampColours[lightPair(number)[index]];
      for(let j=Math.ceil(y-px);j<=y+px;j++)for(let i=Math.ceil(x-px);i<=x+px;i++){
        if(i<0||j<0||i>=side||j>=side||Math.hypot(i-x,j-y)>px)continue;
        const at=4*((Math.floor(cam/2)*side+j)*2*side+(cam%2)*side+i);
        rgb.set([colour>>16,(colour>>8)&255,colour&255,255],at);
      }
    }
  }
  return rgb;
}

test('all twelve two-light aircraft IDs come from pixels, range survives a camera turn and duplicate lenses fuse',()=>{
  const p={rig,roll_deg:0,pitch_deg:0,heading_deg:12,east_m:1,north_m:3,height_m:9,time_s:2};
  const world=[7,11,-8];
  for(let n=1;n<=12;n++){
    const tracker=new CameraAircraftLights();
    const a=tracker.observations(render(n,world,p),side,p);
    assert.deepEqual(a.map(t=>t.id),['air-'+n]);
    assert.ok(Math.hypot(...world.map((v,i)=>v-a[0].world[i]))<.55);
    assert.ok(a[0].cameras.length>=2);
    const turned={...p,heading_deg:103,time_s:2.6,east_m:2};
    const b=tracker.observations(render(n,world,turned),side,turned);
    assert.deepEqual(b.map(t=>t.id),['air-'+n]);
    assert.ok(Math.hypot(...world.map((v,i)=>v-b[0].world[i]))<.55);
    assert.deepEqual(tracker.observations(render(n,world,turned,{skipLower:true}),side,turned),[]);
  }
});

