import test from 'node:test';
import assert from 'node:assert/strict';
import {shellOf,deckFurniture,groundSamplePoints} from '../../../../digital_twin/visualization/web/vertiport_layer.js';
import {rotateLayout} from '../../../../digital_twin/visualization/web/vertiport_paint.js';
import {pilotSigns} from '../../../../digital_twin/visualization/web/vertiport_pilot_detail.js';

const ring = Array.from({length: 128}, (_,i) => [10 + 40*Math.cos(i*Math.PI/64), -5 + 40*Math.sin(i*Math.PI/64)]);
const layout = {frame:{heading_deg:0},pattern:'radial',platform:{outline_m:ring,outline_center_m:[10,-5],outline_radius_m:40,
  corners_m:[[-30,-45],[50,-45],[50,35],[-30,35]],corner_radius_m:40},fatos:[],gates:[]};

test('the shell, base and close detail use the server radial ring rather than rounded bounding corners',()=>{
  const shell=shellOf(layout);
  assert.equal(shell.points.length,128);
  ring.forEach((p,i)=>assert.ok(Math.hypot(shell.points[i][0]-p[0],shell.points[i][1]-p[1])<.001));
  assert.equal(shell.texture.length,128);
  const rotated=rotateLayout(layout,90);
  assert.equal(rotated.platform.outline_m.length,128);
  assert.ok(Math.abs(rotated.platform.outline_m[0][0]-ring[0][1])<1e-6);
  assert.ok(Math.abs(rotated.platform.outline_m[0][1]+ring[0][0])<1e-6);
  assert.deepEqual(rotated.platform.outline_center_m,[-5,-10]);
  assert.deepEqual(pilotSigns(layout),[]);
  assert.ok(groundSamplePoints(layout).every(p=>Math.hypot(p[0]-10,p[1]+5)<=40.001),
    'terrain probes belong under the circular deck, not its bounding square');
});

test('each gate keeps its original enclosed boarding shelter',()=>{
  const placed={...layout,boarding_points:[
    {id:'B1',gate:'G1',center_m:[30,0],size_m:[3.6,2.6],height_m:2.8},
    {id:'B2',gate:'G2',center_m:[-30,0],size_m:[3.6,2.6],height_m:2.8},
  ],terminal:{cores:[{id:'T1',boarding:'B1'},{id:'T2',boarding:'B2'}]}};
  const furniture=deckFurniture(placed);
  assert.equal(furniture.boarding.length,2);
  assert.ok(furniture.boarding.every(p=>p.kind==='core'));
});
