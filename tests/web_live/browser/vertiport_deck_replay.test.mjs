import {covers} from './owned_files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyDesign,addItem,updateItem} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {DeckCamera,sceneOf,framePoints,project,viewOf,VIEWS} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/deck_view3d.js';
import {replayMoment} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/playback.js';
import {AIRCRAFT_VISUALS,aircraftScale,aircraftVisualFor} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/aircraft_visuals.js';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const pad=addItem(emptyDesign(),'fato',-21,16).design;
const design={...updateItem(pad,'F1',{approach_deg:25,departure_deg:115}),style:'rooftop',deck_height_m:54};
const craft={id:'A1',x:-21,y:16,state:'landing',heading:0,height:0};
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8,`${actual} versus ${expected}`);

test('each aircraft keeps its authored type, footprint and landing height across phases and seeks',()=>{
  const ids=['A001','A002','A003','A004','custom-airframe'];
  const types=ids.map(id=>aircraftVisualFor(id));
  assert.deepEqual(types.slice(0,3).map(v=>v.id),['projectairsim_airtaxi','kp2a','nasa_lift_cruise']);
  assert.equal(types[0],types[3]);
  const largest=Math.max(...types.map(v=>v.displaySpan));
  for(const state of ['holding','landing','pad','taxi_in','stand','taxi_out','takeoff']){
    const aircraft=ids.map(id=>({...craft,id,state,height:0})).reverse();
    for(const planImage of [true,false]){
      const sprites=sceneOf(design,{aircraft,planImage}).filter(s=>s.role==='aircraft');
      assert.equal(sprites.length,aircraft.length);
      for(const sprite of sprites){
        const v=types[ids.indexOf(sprite.id)],scale=aircraftScale(v,design.vehicle_d_m);
        assert.equal(sprite.visual,v);close(v.span*scale,design.vehicle_d_m*v.displaySpan/largest);
        close(sprite.at[2]-v.height*scale/2,54.02);
      }
    }
  }
});

test('all selectable GLBs, authored rotor nodes, projections and credits are present in the module',()=>{
  const repo=new URL('../../../',import.meta.url);
  const manifest=id=>JSON.parse(readFileSync(new URL('platform/modules/'+id+'.module.json',repo)));
  const studio=manifest('vertiport_studio');
  const owns=[...studio.owns,...studio.requires.flatMap(id=>manifest(id).owns)];
  for(const spec of AIRCRAFT_VISUALS){
    const dir='models/visual_assets/aircraft/civilian/'+spec.id+'/';
    for(const file of [spec.file,'asset.json','attribution.txt'])assert.ok(covers(owns,dir+file));
    const meta=JSON.parse(readFileSync(new URL(dir+'asset.json',repo)));
    assert.equal(meta.rights.public_export,true);
    assert.equal(spec.file,spec.useFlightRig?meta.flight_visual.path:meta.model.path);
    const glb=readFileSync(new URL(dir+spec.file,repo));
    if(spec.id==='kp2a'||spec.sourceSha256)assert.equal(createHash('sha256').update(glb).digest('hex'),spec.sourceSha256,
      spec.name+' plan and fallback views must be regenerated when the selected GLB changes');
    assert.equal(glb.toString('utf8',0,4),'glTF');
    const source=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
    const names=new Set(source.nodes.map(n=>n.name)),rig=spec.useFlightRig?meta.flight_visual.rotors:meta.rotors;
    for(const node of [...rig.nodes,...(rig.tilt?.nodes??[])])assert.ok(names.has(node.name??node),`${spec.name} ${node.name??node}`);
    for(const [href,width] of [[spec.plan,480],[spec.views,1920]]){
      const png=readFileSync(new URL(href));assert.equal(png.toString('ascii',1,4),'PNG');assert.equal(png.readUInt32BE(16),width);
    }
  }
});

test('right drag shifts the image in screen axes and only the wheel changes magnification',()=>{
  const events=new Map();
  const canvas={clientHeight:400,addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)};
  const camera=new DeckCamera(canvas,()=>{}),fire=(name,props)=>events.get(name)({pointerId:1,preventDefault(){},...props});
  const view={centre:[0,0,0],width:800,height:400,range:100,focal:200};
  for(const id of Object.keys(VIEWS)){
    camera.preset(id);camera.metresPerPixel=view.range/view.focal;
    fire('pointerdown',{button:2,clientX:100,clientY:100});fire('pointermove',{clientX:140,clientY:75});fire('pointerup',{});
    const [x,y]=project([0,0,0],camera,{...view,centre:camera.offset});
    close(x,440);close(y,175);close(camera.zoom,1);close(camera.yaw,VIEWS[id].heading);close(camera.pitch,-VIEWS[id].pitch);
  }
  fire('pointerdown',{button:0,clientX:0,clientY:0});fire('pointermove',{clientX:20,clientY:10});fire('pointercancel',{});
  assert.notEqual(camera.yaw,VIEWS.side.heading);close(camera.zoom,1);
  fire('pointerdown',{button:1,clientX:0,clientY:0});fire('pointermove',{clientX:0,clientY:90});close(camera.zoom,1);
  fire('wheel',{deltaMode:0,deltaY:-120});assert.ok(camera.zoom>1);
  fire('wheel',{deltaMode:0,deltaY:120});close(camera.zoom,1);
  camera.detach();assert.equal(events.size,0);
});

test('canvas skid contact and airframe rotation use deck metres and clockwise compass headings',()=>{
  const shape=(heading,height)=>sceneOf(design,{aircraft:[{...craft,heading,height}],planImage:true}).filter(face=>face.role==='aircraft');
  const grounded=shape(0,0),east=shape(90,0),aloft=shape(0,1);
  close(grounded[0].skid,54.02);
  for(let i=0;i<grounded.length;i++)for(let j=0;j<grounded[i].points.length;j++){
    const [x,y,z]=grounded[i].points[j],[xe,ye,ze]=east[i].points[j];
    close(xe-craft.x,y-craft.y);close(ye-craft.y,-(x-craft.x));close(ze,z);
    close(aloft[i].points[j][2]-z,2.6*design.vehicle_d_m);
  }
});

test('all camera presets frame the landing queue, approach, deck and departure on wide and narrow panels',()=>{
  const flight={aircraft:'A1',arrival_fato:'F1',requested_s:0,landing_s:0,taxi_in_s:60,at_stand_s:70,
    departure_fato:'F1',taxi_out_s:90,takeoff_s:100,airborne_s:140,stand:'G1',taxi_in_nodes:[],taxi_out_nodes:[]};
  const flights=[flight,...['A2','A3','A4'].map(aircraft=>({aircraft,requested_s:0,arrival_fato:'F1'}))];
  const result={design:addItem(design,'stand',0,-20).design,operations:{landing_s:60,takeoff_s:40,taxi_speed_mps:2},timeline:{flights}};
  const points=framePoints(result.design,true);
  for(const t of [0,11,30,45,100,120,139])for(const a of replayMoment(result,t).aircraft){
    points.push([a.x,a.y,design.deck_height_m+2.6*design.vehicle_d_m*a.height]);
  }
  for(const [width,height] of [[390,220],[1920,470],[350,620]])for(const v of Object.values(VIEWS)){
    const camera={yaw:v.heading,pitch:-v.pitch,zoom:1},view=viewOf(result.design,width,height,{replay:true,camera});
    for(const p of points){
      const [x,y]=project(p,camera,view);
      assert.ok(x>0&&x<width&&y>0&&y<height,`${v.label} ${width}×${height}, ${p}`);
    }
  }
});
