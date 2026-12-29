import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DISPLAY_ATLAS, displayMesh, CabinLight} from '../../../visualization/web/cockpit_displays.js';
import {fittedCockpit} from '../../../platform/web/flight_instruments.js';
import {footwellMesh} from '../../../tools/visual_assets/cockpit_footwell.mjs';
import {paintVdtDisplays} from '../../../solutions/aam/flight_simulation/ui/vdt_panel_displays.js';
import {PilotHead} from '../../../visualization/web/cockpit_camera.js';
import {screenCorners} from '../../../visualization/web/cockpit_projection.js';

const asset = new URL('../../../models/visual_assets/aircraft/civilian/kp2a/asset.json', import.meta.url);
const profile = JSON.parse(readFileSync(asset, 'utf8')).cockpit;
test('all five active faces fit the authored KP-2A glass inside its bezels at VDT scale', () => {
  const scale = 1.36, mesh = displayMesh(profile, scale);
  assert.equal(mesh.indices.length, 30);
  for (const [i, surface] of [...profile.screens, profile.cockpit_module.lower_display, profile.cockpit_module.standby_display].entries()) {
    const points = Array.from({length: 4}, (_, k) => {
      const [x,y,z] = mesh.positions.slice(12*i + 3*k, 12*i + 3*k + 3);
      return [x/scale, z/scale, -y/scale];
    });
    const centre = surface.center.map((_, j) => points.reduce((sum, p) => sum + p[j]/4, 0));
    const length = (a,b) => Math.hypot(...a.map((v,j) => v-b[j]));
    assert.ok(Math.abs(length(centre, surface.center) - (surface.overlay_offset ?? .0018)) < 1e-7);
    assert.ok(Math.abs(length(points[0], points[1]) - surface.width) < 1e-6);
    assert.ok(Math.abs(length(points[1], points[2]) - surface.height) < 1e-6);
  }
  assert.equal(displayMesh({}, 1).indices.length, 0);
  assert.equal(displayMesh({...profile,cockpit_module:{lower_display:profile.cockpit_module.lower_display}},scale).indices.length,24);
});

test('all practice aircraft carry their glass faces, including the narrower donor kits',()=>{
  for (const id of ['kp2a','kp2a_skid','joby_s4','amvlab_evtol','projectairsim_airtaxi','volocity']) {
    const original=JSON.parse(readFileSync(new URL('../'+id+'/asset.json',asset),'utf8')).cockpit;
    const p=fittedCockpit(original),m=p.cockpit_module;
    assert.equal(displayMesh(p,1).indices.length,m?30:18,id);
    if(!m)continue;
    const scale=m.transplant?.scale??[1,1,1];
    // The shared module of 2026-12-29 stands at its true size and its record names its own glass.
    if(m.transplant && !/2026122\d$/.test(m.version)){
      assert.equal(original.cockpit_module.lower_display,undefined);
      assert.ok(Math.abs(m.lower_display.height/scale[1]-.112)<1e-6);
      assert.ok(Math.abs(m.lower_display.width/scale[2]-.396)<1e-6);
    }
  }
});

test('the toe board and console returns fill the lower nose without covering the glass or pedals',()=>{
  for (const id of ['kp2a','kp2a_skid','joby_s4','amvlab_evtol','projectairsim_airtaxi','volocity']) {
    const p=JSON.parse(readFileSync(new URL('../'+id+'/asset.json',asset),'utf8')).cockpit;
    const {positions,indices,uv}=footwellMesh(p,id);
    // The VoloCity's floor is drawn in its own metres, whatever panel stands in it.
    const fit=id==='volocity' ? undefined : p.cockpit_module?.transplant;
    assert.ok(positions.every(Number.isFinite) && indices.length<1200);
    assert.equal(uv.length,positions.length/3*2);
    assert.ok(uv.every(n=>n>0 && n<1));
    const vertices=Array.from({length:positions.length/3},(_,i)=>{
      const [x,y,z]=positions.slice(3*i,3*i+3);
      return [x,z,-y].map((v,k)=>(v-(fit?.translation[k]??0))/(fit?.scale[k]??1));
    });
    // Cross-section in the source rig. Intersect a horizontal ray with each
    // actual triangle rather than testing the mesh bounding box.
    const first=(height,side)=>{
      let hit=Infinity;
      for(let i=0;i<indices.length;i+=3){
        const [a,b,c]=indices.slice(i,i+3).map(k=>vertices[k]);
        const det=(b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1]);
        if(Math.abs(det)<1e-10)continue;
        const u=((height-a[1])*(c[2]-a[2])-(side-a[2])*(c[1]-a[1]))/det;
        const v=((side-a[2])*(b[1]-a[1])-(height-a[1])*(b[2]-a[2]))/det;
        if(u>=-1e-8 && v>=-1e-8 && u+v<=1+1e-8)hit=Math.min(hit,a[0]+u*(b[0]-a[0])+v*(c[0]-a[0]));
      }
      return hit;
    };
    // The shared module's own consoles close the nose outside its toe board (cockpit_module.py, 2026-12-29).
    const reach=fit&&p.cockpit_module.version>='kp2a_cockpit_20261229' ? 8 : 10;
    const twin=id==='volocity',bottom=twin ? .57:fit ? .60:.73;
    for(let y=bottom;y<bottom+.12;y+=.017)for(let k=-reach;k<=reach;k++){
      const x=first(y,k*(twin ? .048:.032));
      assert.ok(Number.isFinite(x),id+' opening at '+[y,k]);
      if(!twin && Math.abs(k)<=4)assert.ok(x>2.24,'pedal clearance');
    }
    assert.equal(first(twin?1.19:fit?1.02:1.21,0),Infinity);
  }
  for(const variant of ['lift_cruise','multi_tiltrotor','qsmr','quadrotor_collflap','quadrotor_rpm',
    'side_by_side','tiltduct_cross','tiltduct_direct','tiltwing']){
    const id='nasa_'+variant;
    const p=JSON.parse(readFileSync(new URL('../'+id+'/asset.json',asset),'utf8')).cockpit;
    const {positions}=footwellMesh(p,id);
    const [x,y,z]=p.screens.find(s=>s.id==='nav').center;
    const axis=k=>positions.filter((_,i)=>i%3===k);
    assert.ok(Math.min(...axis(0))<x-.35 && Math.max(...axis(0))>x);
    assert.ok(Math.max(...axis(2))<y-.08 && Math.min(...axis(2))<y-.79);
    assert.ok(Math.abs((Math.min(...axis(1))+Math.max(...axis(1)))/2+z)<1e-6);
  }
  assert.equal(footwellMesh({},'quad'),null);
});

test('each published cockpit contains exactly one embedded trim mesh with its own texture',()=>{
  for(const id of ['kp2a','kp2a_skid','joby_s4','amvlab_evtol','projectairsim_airtaxi','volocity',
    'nasa_lift_cruise','nasa_multi_tiltrotor','nasa_qsmr','nasa_quadrotor_collflap','nasa_quadrotor_rpm',
    'nasa_side_by_side','nasa_tiltduct_cross','nasa_tiltduct_direct','nasa_tiltwing']){
    const url=new URL('../'+id+'/asset.json',asset);
    const meta=JSON.parse(readFileSync(url,'utf8'));
    const glb=readFileSync(new URL((meta.flight_visual??meta.model).path,url));
    const doc=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
    const name='AeroDT_CockpitFootwell';
    const parts=doc.nodes.filter(n=>n.name===name);
    assert.equal(parts.length,1,id);
    assert.ok(doc.nodes.find(n=>n.name==='AeroDT_Cabin').children.includes(doc.nodes.indexOf(parts[0])),id);
    const prim=doc.meshes[parts[0].mesh].primitives;
    assert.equal(prim.length,1,id);
    const {indices,omit}=footwellMesh(meta.cockpit,id);
    assert.equal(doc.accessors[prim[0].indices].count,indices.length,id);
    const tex=doc.materials[prim[0].material].pbrMetallicRoughness.baseColorTexture.index;
    assert.ok(doc.images[doc.textures[tex].source].bufferView>=0,id);
    for(const node of doc.nodes)if(omit.includes(node.name))assert.equal(node.mesh,undefined,id);
  }
});

test('the lower instrument texture preserves the physical glass proportions', () => {
  const glass = profile.cockpit_module.lower_display, [, , width, height] = DISPLAY_ATLAS.console;
  assert.ok(Math.abs(width / height - glass.width / glass.height) < .01);
});

function readouts(state, units, video = null, rectangles = DISPLAY_ATLAS, options) {
  const words = [], turns = [], images = [];
  const ctx = new Proxy({fillText: value => words.push(value), rotate: angle => turns.push(angle),
    createLinearGradient: () => ({addColorStop(){}}), drawImage: (...args) => images.push(args)}, {
    get: (target, name) => target[name] ?? (() => {}),
  });
  paintVdtDisplays(ctx, rectangles, state, {waypoints:[{north_m:0,east_m:90}]}, units, video, options);
  return {words, turns, images};
}

test('the seated NAV distinguishes the next taxi junction from the final stand',()=>{
  const drive={north_m:6,east_m:8,remaining_m:35,can_dock:false};
  const state={north_m:0,east_m:0,north_mps:0,east_mps:0,heading_deg:0,
    ground_service:{stage:'taxi_in',gate:'G5',drive}};
  const {words}=readouts(state,'si');
  for(const w of ['TAXI TO','G5, 35 m','10 m','MANUAL TAXI']) assert.ok(words.includes(w),w);
  assert.ok(!words.includes('HOME PAD'));
});

test('practice uses actual RPM, ground speed and terrain clearance without manufacturing bus data',()=>{
  const practice=Object.freeze({north_mps:3,east_mps:4,heading_deg:75,altitude_m:125,terrain_rise_m:15,
    north_m:0,east_m:0,rotors_rpm:[1408,1455],battery_pct:73});
  const {words}=readouts(practice,'si');
  for(const w of ['GS','5.0','110','73.0 %','— V','1408 – 1455'])assert.ok(words.includes(w),w);
  assert.ok(!words.includes('TAS'));
  const page=readouts(practice,'si',null,DISPLAY_ATLAS,{northUp:true,system:'epu'}).words;
  for(const w of ['NORTH UP','1408','1455'])assert.ok(page.includes(w),w);
});

test('screens distinguish airspeed, groundspeed, height and actual surfaces from their commands', () => {
  const state = {flight_regime:'cruise', altitude_m:74.2, airspeed_mps:32,
    roll_deg:17, pitch_deg:-4, heading_deg:358.9, climb_mps:-1.5, north_mps:3, east_mps:4,
    north_m:10, east_m:4, mission:{index:0}, vdt:{battery:{soc_pct:61.2, power_w:213000, current_a:234, voltage_v:910},
      surface_cmd_deg:[30,30,30], surface_deg:[1.2,-2.5,4.8], tilt_from_vertical_deg:[82.3,82.4]}};
  const {words, turns} = readouts(state,'si');
  for (const value of ['32.0', '74', 'TAS', 'AGL', 'CRUISE', '359°', '5.0 M/S', 'WP1', '−1.5 M/S',
    '61.2 %', '213 kW', '234 A', '910 V', '82.3°', '82.4°', '1.2°', '-2.5°', '4.8°']) assert.ok(words.includes(value), value);
  assert.ok(!words.includes('30.0°'));
  assert.ok(Math.abs(turns[0] + 17*Math.PI/180) < 1e-10);
  const aviation = readouts(state).words;
  for (const value of ['62','243','10 KT','−300 FPM','KT, FT']) assert.ok(aviation.includes(value),value);
  const standby = readouts(null).words;
  assert.ok(standby.includes('STBY') && standby.includes('ATT DATA') && standby.includes('— %'));
  assert.ok(!standby.includes('000°') && !standby.includes('0.0°'));
  assert.ok(readouts({...state, mission:{complete:true,index:1}}).words.includes('PLAN COMPLETE'));
});

test('console uses the bound stops and separates hinge position, speed and target on both sides', () => {
  const vdt = {surface_limit_deg:[20,23,23], surface_deg:[20,-23,0], surface_cmd_deg:[-15,-10,12],
    tilt_from_vertical_deg:[52,58], tilt_target_from_vertical_deg:[84,86], tilt_rate_deg_s:[5.5,-2.5]};
  const panel = state => readouts({vdt:state},'si',null,{console:DISPLAY_ATLAS.console}).words;
  const words = panel(vdt);
  for (const word of ['±20°','±23°','TARGET','52.0°','58.0°','5.5°/s','-2.5°/s','20.0°','-23.0°'])
    assert.ok(words.includes(word),word);
  assert.equal(words.filter(t=>t==='±23°').length,2);
  assert.ok(!words.includes('84.0°') && !words.includes('-15.0°') && !words.includes('+30°'));
  const legacy = panel({surface_deg:vdt.surface_deg,tilt_from_vertical_deg:vdt.tilt_from_vertical_deg});
  assert.ok(legacy.includes('+30°') && legacy.includes('52.0°'));
  assert.ok(!legacy.includes('TARGET') && !legacy.some(t=>t.includes('°/s')));
});

test('standby glass repeats the primary attitude, TAS and AGL from the same sample in each unit set', () => {
  const state = {roll_deg:-13, pitch_deg:4, airspeed_mps:53, altitude_m:90};
  for (const [units, speed, height] of [['si','53.0','90'], ['aviation','103','295']]) {
    const primary = readouts(state,units,null,{pfd:DISPLAY_ATLAS.pfd});
    const standby = readouts(state,units,null,{standby:DISPLAY_ATLAS.standby});
    assert.ok(standby.words.includes('STBY ATT'));
    assert.ok(standby.words.includes(speed) && primary.words.includes(speed));
    assert.ok(standby.words.includes(height) && primary.words.includes(height));
    assert.ok(Math.abs(standby.turns[0] - 13*Math.PI/180) < 1e-10);
    assert.equal(standby.turns[0], primary.turns[0]);
  }
  assert.ok(readouts(null,'si',null,{standby:DISPLAY_ATLAS.standby}).words.includes('ATT DATA'));
});

test('external vision letterboxes the actual gimbal picture and the power data stays visible with it off', () => {
  const frame = {canvas:{width:640,height:360},gimbal:-12}, state={paused:true,gimbal_deg:-25,vdt:{battery:{power_w:213000}}};
  const on = readouts(state,'aviation',frame), off = readouts(state,'aviation');
  assert.equal(on.images.length,1);
  const [source,,,w,h] = on.images[0];
  assert.equal(source,frame.canvas); assert.equal(w/h,640/360);
  for(const word of ['EXTERNAL VISION','HOLD','GMB -12°','213 kW']) assert.ok(on.words.includes(word));
  assert.equal(off.images.length,0); assert.ok(off.words.includes('CAM STBY') && off.words.includes('213 kW'));
});

test('panel glance fits the KP-2A glass at both seat limits in portrait and ultrawide, and Home looks along the nose', () => {
  const scale=1.36, mesh=displayMesh(profile,scale), [ex,ey,ez]=profile.eye;
  for (const aspect of [.46,16/9,3.6]) for (const steps of [-4,4]) {
    const head=new PilotHead(10,-12); head.raise(steps);
    const fov=head.lookAtPanel(profile,scale,aspect), half=Math.tan(fov*Math.PI/360);
    const tanX=half*Math.min(1,aspect),tanY=half/Math.max(1,aspect);
    for(let i=0;i<mesh.positions.length;i+=3) {
      const x=mesh.positions[i]-ex*scale,y=mesh.positions[i+1]+ez*scale,z=mesh.positions[i+2]-ey*scale-head.heightCm/100;
      const depth=x*Math.cos(head.pitch)+z*Math.sin(head.pitch);
      assert.ok(Math.abs(y/depth)<tanX && Math.abs((z*Math.cos(head.pitch)-x*Math.sin(head.pitch))/depth)<tanY);
    }
    head.faceForward(); assert.equal(head.pitch,0); assert.equal(head.heightCm,steps*5);
  }
});

test('one instrument fills the view from either eye height without cropping its glass', () => {
  const scale = 1.36;
  const surfaces = [...profile.screens, profile.cockpit_module.lower_display, profile.cockpit_module.standby_display];
  for (const aspect of [.46, 16/9, 3.6]) for (const steps of [-4, 4]) {
    const head = new PilotHead(10);
    head.raise(steps);
    const fromEye = ([x, y, z]) => [
      (x - profile.eye[0]) * scale,
      (z - profile.eye[2]) * scale,
      (y - profile.eye[1]) * scale - head.heightCm / 100,
    ];
    for (const surface of surfaces) {
      const fov = head.lookAtPanel(profile, scale, aspect, surface.id);
      const [forward, right, up] = fromEye(surface.center);
      assert.ok(Math.abs(head.yaw - Math.atan2(right, forward)) < 1e-8);
      assert.ok(Math.abs(head.pitch - Math.atan2(up, Math.hypot(forward, right))) < 1e-8);
      const half = Math.tan(Math.max(20, Math.min(150, fov)) * Math.PI / 360);
      const cy = Math.cos(head.yaw), sy = Math.sin(head.yaw), cp = Math.cos(head.pitch), sp = Math.sin(head.pitch);
      for (const [f, r, u] of screenCorners(surface).map(fromEye)) {
        const ahead = f*cy + r*sy, depth = ahead*cp + u*sp;
        assert.ok(depth > 0);
        assert.ok(Math.abs(r*cy - f*sy) / depth < half * Math.min(1, aspect), surface.id);
        assert.ok(Math.abs(u*cp - ahead*sp) / depth < half / Math.max(1, aspect), surface.id);
      }
    }
    const previous = [head.yaw, head.pitch, head.heightCm];
    assert.equal(head.lookAtPanel(profile, scale, aspect, 'missing'), null);
    assert.deepEqual([head.yaw, head.pitch, head.heightCm], previous);
  }
});

test('switching into the seat toggles its light on the running rotor shader, and the panel knob dims it', () => {
  const changes = [];
  const shader = {setUniform: (name,value) => changes.push([name,value])};
  const graphics = {customShader: shader};
  const light = new CabinLight({}, shader);
  light.update(graphics);
  light.update(graphics);
  assert.equal(graphics.customShader, shader);
  light.update(graphics, .68);
  light.hide();
  light.hide();
  assert.equal(graphics.customShader, shader);
  assert.deepEqual(changes, [['u_cabinLight',1], ['u_cabinLight',.68], ['u_cabinLight',0]]);
});

test('a plain airframe is lent the cabin light in the seat and given its own shader back', () => {
  const made = [];
  const C = {CustomShader: class {constructor(options) {made.push(options);} destroy() {made.push('destroyed');}}};
  const graphics = {customShader: 'exterior'}, light = new CabinLight(C);
  light.update(graphics);
  assert.equal(graphics.customShader, light.light);
  light.hide();
  assert.equal(graphics.customShader, 'exterior');
  const kept = new CabinLight(C);
  kept.keepShader = true;
  kept.update(graphics);
  assert.equal(graphics.customShader, 'exterior', 'a rig that owns its shader keeps it');
  light.destroy();
  assert.equal(made.at(-1), 'destroyed');
});
