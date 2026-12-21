// Control surfaces and propellers that move as the aircraft flies (digital_twin/visualization/web/moving_parts.js),
// checked against the library's own records of the MUM-T models.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MAX_STEP_S,MovingParts,commands,deflection} from '../../../../digital_twin/visualization/web/moving_parts.js';

const library=new URL('../../../../digital_twin/model_library/visual_assets/aircraft/military/',import.meta.url);
const record=id=>JSON.parse(readFileSync(new URL(`${id}/asset.json`,library),'utf8')).moving_parts;
const IDS=['lowus_like','ew_uav_like','swarm_drone','rq4_global_hawk'];

// Just enough Cesium for the arithmetic, column-major as Cesium keeps it.
const C={
  Cartesian3:class{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static normalize(v,out){const n=Math.hypot(v.x,v.y,v.z);out.x=v.x/n;out.y=v.y/n;out.z=v.z/n;return out;}},
  Quaternion:class{constructor(){Object.assign(this,{x:0,y:0,z:0,w:1});}
    static fromAxisAngle(a,angle,out){const s=Math.sin(angle/2);Object.assign(out,{x:a.x*s,y:a.y*s,z:a.z*s,w:Math.cos(angle/2)});return out;}},
  Matrix3:class{constructor(){return [1,0,0,0,1,0,0,0,1];}
    static fromQuaternion(q,out){const {x,y,z,w}=q;
      const m=[1-2*(y*y+z*z),2*(x*y+z*w),2*(x*z-y*w),2*(x*y-z*w),1-2*(x*x+z*z),2*(y*z+x*w),2*(x*z+y*w),2*(y*z-x*w),1-2*(x*x+y*y)];
      m.forEach((v,k)=>{out[k]=v;});return out;}},
  Matrix4:class{constructor(){return [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];}
    static clone(m,out=[]){m.forEach((v,k)=>{out[k]=v;});return out;}
    static multiplyByMatrix3(m,r,out){const res=[...m];
      for(let c=0;c<3;c++)for(let row=0;row<3;row++)res[c*4+row]=m[row]*r[c*3]+m[4+row]*r[c*3+1]+m[8+row]*r[c*3+2];
      res.forEach((v,k)=>{out[k]=v;});return out;}},
};
// A model whose nodes sit where the record says, translated only (as the tool writes them).
function model(rec){
  const nodes=new Map();
  for(const part of [...rec.surfaces,...rec.propellers]){
    const at=part.at??[0,0,0];
    nodes.set(part.node,{name:part.node,originalMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,at[0],at[1],at[2],1],matrix:null});
  }
  for(const node of nodes.values())node.matrix=[...node.originalMatrix];
  return {getNode:name=>nodes.get(name),nodes};
}
// Where a point of a node lands: its matrix applied to the node-local point.
const apply=(m,p)=>[0,1,2].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);

test('roll right, nose up and a turn read off the drawn attitude',()=>{
  assert.deepEqual(commands(null,{roll:0,pitch:0},.1),{roll:0,pitch:0,yaw:0});
  const rolling=commands({roll:0,pitch:0,heading:90},{roll:3,pitch:0,heading:90},.1);
  assert.ok(rolling.roll>.99&&rolling.yaw>0,'30 deg/s of roll right is full aileron, with a little rudder');
  assert.ok(commands({roll:60,pitch:0},{roll:60,pitch:0},.1).pitch>.5,'a 60-degree bank needs the stick back');
  const turning=commands({roll:0,pitch:0,heading:350},{roll:0,pitch:0,heading:352},.1);
  assert.ok(turning.yaw>.4&&turning.roll===0,'a flat turn through north steers with the tail alone');
});

for(const id of IDS)test(`${id}: every surface goes the way a pilot's stick would send it`,()=>{
  const rec=record(id);
  assert.ok(rec.surfaces.length>=6);
  for(const s of rec.surfaces){
    const t=s.toward;
    if(s.mix.roll){
      // Roll right: the port trailing edge goes down, the starboard one up.
      const down=deflection(s,{roll:1,pitch:0,yaw:0})*t[1];
      if(s.role!=='fin')assert.ok(s.at[2]<0?down<0:down>0,`${s.node} rolls the right way`);
    }
    if(s.mix.pitch)assert.ok(deflection(s,{roll:0,pitch:1,yaw:0})*t[1]>0,`${s.node}: nose up lifts the trailing edge`);
    if(s.mix.yaw)assert.ok(deflection(s,{roll:0,pitch:0,yaw:1})*t[2]>0,`${s.node}: nose right sends the trailing edge to starboard`);
    assert.ok(s.max_deg>0&&s.max_deg<=20);
  }
});

test('surfaces swing about their hinges, propellers turn only while flying, and both go back on detach',()=>{
  const rec=record('swarm_drone'),m=model(rec);
  const parts=new MovingParts(C,m,rec);
  assert.equal(parts.size,rec.surfaces.length+rec.propellers.length);
  // A missing node is left out rather than failing.
  assert.equal(new MovingParts(C,{getNode:()=>undefined},rec).size,0);
  const prop=parts.propellers[0],aileron=parts.surfaces.find(p=>p.node.name==='aileron_port');
  let attitude={roll:0,pitch:0,heading:0};parts.update(1/60,attitude,true);
  for(let k=0;k<30;k++){attitude={roll:attitude.roll+.5,pitch:0,heading:0};parts.update(1/60,attitude,true);}
  assert.ok(aileron.angle>.2,'the port aileron is well down in a roll right');
  // The hinge stays put: a point on the hinge axis does not move.
  const onHinge=[aileron.axis.x,aileron.axis.y,aileron.axis.z];
  const moved=apply(aileron.node.matrix,onHinge),authored=apply(aileron.node.originalMatrix,onHinge);
  assert.ok(moved.every((v,k)=>Math.abs(v-authored[k])<1e-9));
  const turned=prop.angle;
  parts.update(1/60,attitude,false);
  assert.equal(prop.angle,turned,'a paused or lost aircraft does not turn its propeller');
  parts.update(1/60,attitude,true);
  assert.ok(Math.abs(prop.angle-turned-rec.propellers[0].turns_per_s*2*Math.PI/60)<1e-9);
  parts.update(5,attitude,true);
  assert.ok(Math.abs(prop.angle-turned)<=rec.propellers[0].turns_per_s*2*Math.PI*(1/60+MAX_STEP_S)+1e-9,'a long frame is held to one step');
  parts.detach();
  for(const node of m.nodes.values())assert.deepEqual(node.matrix,node.originalMatrix);
});
