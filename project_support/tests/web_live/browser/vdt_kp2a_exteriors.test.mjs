// VDT flies the KP-2A in either of its exteriors (wheels or skid), and the tilt actuators go with the nacelles
// (2026-12-03). Before, the scene turned the nacelles and left the actuators where their files carry them (cruise),
// so with the rotors up the rod eye stopped short of the horn.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkEndpoints,linkOffsets,RotorLinkage} from '../../../../digital_twin/visualization/web/rotor_linkage.js';
import {RIG_MATH} from '../../../../user_application/web/library/model_gallery/rig_math.js';

const read=path=>readFileSync(new URL('../../../../'+path,import.meta.url),'utf8');
const record=folder=>JSON.parse(read(`digital_twin/model_library/visual_assets/aircraft/civilian/${folder}/asset.json`));

// a pose as a column-major 4×4 from a translation and a quaternion [x, y, z, w]
const matrix=(t,[x,y,z,w])=>[1-2*(y*y+z*z),2*(x*y+z*w),2*(x*z-y*w),0, 2*(x*y-z*w),1-2*(x*x+z*z),2*(y*z+x*w),0,
  2*(x*z+y*w),2*(y*z-x*w),1-2*(x*x+y*y),0, t[0],t[1],t[2],1];
const times=(a,b)=>{const o=new Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o;};

test('an entity\'s actuator offsets put both parts where the operations map\'s linkage puts them',()=>{
  for(const folder of ['kp2a','kp2a_skid']){
    const links=record(folder).flight_visual.rotors.tilt.links;
    assert.equal(links.length,4,folder);
    const nodes=new Map(),node=name=>{if(!nodes.has(name))nodes.set(name,{name,matrix:null});return nodes.get(name);};
    const linkage=new RotorLinkage(RIG_MATH,links);linkage.attach({getNode:node});
    // the files carry the actuators at cruise; Cesium puts nodeTransformations after that matrix
    linkage.pose(Math.PI/2);const authored=new Map([...nodes].map(([name,n])=>[name,Array.from(n.matrix)]));
    for(const tilt of [0,.4,Math.PI/4,1.3,Math.PI/2]){
      linkage.lastTilt=NaN;linkage.pose(tilt);
      for(const link of links){
        const offsets=linkOffsets(link,tilt);
        for(const [name,part] of [[link.barrel_node,offsets.barrel],[link.piston_node,offsets.piston]]){
          const got=times(authored.get(name),matrix(part.translation,part.rotation)),want=nodes.get(name).matrix;
          got.forEach((v,i)=>assert.ok(Math.abs(v-want[i])<1e-9,`${folder} ${name} at ${tilt}`));
        }
        // with the rotors up the rod's eye is on the horn pin, not left at its cruise place
        if(tilt===0){const e=linkEndpoints(link,0),at=nodes.get(link.piston_node).matrix;
          assert.ok(Math.hypot(at[12]-e.moving[0],at[13]-e.moving[1],at[14]-e.moving[2])<1e-9);
          assert.ok(Math.hypot(...e.moving.map((v,i)=>v-link.moving_at_cruise[i]))>.1,'hover is not where the file has it');}
      }
    }
  }
  assert.equal(linkOffsets({style:'piston'},0),null,'only the rigid actuator style is offset');
});

test('the VDT flight lists the KP-2A in both exteriors and poses its actuators from the hinge tilt',()=>{
  const flight=read('user_application/drone_mission/vdt_flight.py');
  for(const [look,folder] of [['wheels','kp2a'],['skid','kp2a_skid']]){
    assert.ok(flight.includes(`("${look}", "${folder}", KP2_NAMES["${folder}"]`));
  }
  assert.match(flight,/links=rotors\["tilt"\]\.get\("links", \[\]\)/);
  const studio=read('user_application/web/domains/drone/drone_studio.js');
  assert.match(studio,/\(item\.exteriors \?\? \[null\]\)\.map\(look => \[item, look\]\)/,'one card for each exterior');
  assert.match(studio,/this\.selectModel\(base\.id, look\?\.exterior \?\? null\)/,'a card keeps the aircraft and picks the look');
  const scene=read('user_application/web/domains/drone/drone_scene.js');
  assert.match(scene,/import \{linkOffsets\} from '\/visualization\/rotor_linkage\.js';/);
  assert.match(scene,/const now = \(90 - hinge\(index\)\) \* Math\.PI \/ 180;/,'the actuators follow the hinge they push');
  // the two records are the same aircraft: the same rig, so the same flight drives either
  const [a,b]=['kp2a','kp2a_skid'].map(f=>record(f).flight_visual.rotors);
  assert.deepEqual(a.tilt.nodes,b.tilt.nodes);assert.deepEqual(a.control_surfaces.nodes.map(n=>n.name),b.control_surfaces.nodes.map(n=>n.name));
  assert.deepEqual(a.nodes.map(n=>n.name),b.nodes.map(n=>n.name));
});

test('VDT keeps the measured span and full actuation rig for both gear variants',()=>{
 const flight=read('user_application/drone_mission/vdt_flight.py').split('def kp2a_exterior(')[1].split('def vdt_catalog(')[0];
 assert.match(flight,/visual_scale=span \/ visual\["measured_extent_m"\]/);
 assert.match(flight,/model_url=f"\{base\}\/\{visual\['path'\]\}/);
 assert.match(flight,/clearance_m=0\.0/);
 for(const folder of ['kp2a','kp2a_skid']){
   const rig=record(folder).flight_visual;
   assert.ok(rig.measured_extent_m>7&&rig.measured_extent_m<7.5);
   // Every screen draws it as VehicleTwin does, at the VDT DB span (true size since 2026-12-14), four passengers.
   assert.equal(rig.display_extent_m,10);assert.equal(rig.seats,4);assert.doesNotMatch(rig.size_basis,/6인승/);
   assert.notEqual(rig.path,rig.compact_path);assert.equal(rig.rotors.nodes.length,4);
   assert.deepEqual(rig.rotors.tilt.links.map(link=>link.id).sort(),['L_main','L_standby','R_main','R_standby']);
 }
});
