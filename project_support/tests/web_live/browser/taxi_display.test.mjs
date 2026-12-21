import test from 'node:test';
import assert from 'node:assert/strict';
import {taxiDisplay} from '../../../../digital_twin/visualization/web/taxi_display.js';

test('a two-edge junction uses the same 2 m quadratic trim as ground_motion',()=>{
  const layout={edges:[
    {id:'E1',from:'A',to:'J',width_m:8,points_m:[[0,0],[10,0]]},
    {id:'E2',from:'J',to:'B',width_m:8,points_m:[[10,0],[10,10]]},
  ]};
  const geometry=taxiDisplay(layout);
  assert.deepEqual(geometry.lines[0].points_m.at(-1),[8,0]);
  assert.deepEqual(geometry.lines[1].points_m[0],[10,2]);
  assert.equal(geometry.turns.length,1);
  const turn=geometry.turns[0].points_m;
  assert.deepEqual(turn[0],[8,0]);
  assert.deepEqual(turn.at(-1),[10,2]);
  assert.deepEqual(turn[12],[9.5,.5]);
});

test('unconnected edge retains endpoints and branch turns remain available to the painter',()=>{
  const layout={edges:[
    {from:'A',to:'J',width_m:8,points_m:[[0,0],[10,0]]},
    {from:'J',to:'B',width_m:8,points_m:[[10,0],[20,0]]},
    {from:'J',to:'C',width_m:8,points_m:[[10,0],[10,10]]},
  ]};
  const geometry=taxiDisplay(layout);
  assert.deepEqual(geometry.lines[0].points_m[0],[0,0]);
  assert.equal(geometry.turns.length,3);
  assert.ok(geometry.turns.every(t=>t.branch));
});
