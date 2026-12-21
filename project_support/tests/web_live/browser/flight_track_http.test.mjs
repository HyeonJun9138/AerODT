import test from 'node:test';
import assert from 'node:assert/strict';
import * as globe from '../../../../digital_twin/visualization/web/globe.js';
import {FlightTrackLayer} from '../../../../digital_twin/visualization/web/flight_track_layer.js';

test('a temporary track HTTP failure rejects so the drawn history can be retained', async t => {
  assert.equal(typeof globe.defaultFlightTrack, 'function');
  const calls=[];
  t.mock.method(globalThis, 'fetch', async url => {calls.push(url); return {ok:false,status:503};});
  await assert.rejects(globe.defaultFlightTrack('scenario:UAM1'), /503/);
  assert.match(calls[0], /\/api\/simulation\/scenario\/aircraft\/scenario%3AUAM1\/track$/);
});

test('a missing track is distinct from a temporary HTTP failure', async t => {
  assert.equal(typeof globe.defaultFlightTrack, 'function');
  t.mock.method(globalThis, 'fetch', async () => ({ok:false,status:404}));
  assert.equal(await globe.defaultFlightTrack('scenario:UAM1'), null);
});

test('a 503 refresh leaves the selected aircraft trail visible until an explicit 404 clears it', async t => {
  const track={points:[[127,37,300,0],[127.01,37.01,301,1]]};
  const responses=[{ok:true,status:200,json:async()=>track},{ok:false,status:503},{ok:false,status:404}];
  t.mock.method(globalThis, 'fetch', async()=>responses.shift());
  class Collection {
    items=[];
    add(value){this.items.push(value);return value;}
    remove(value){this.items=this.items.filter(item=>item!==value);}
  }
  const C={PolylineCollection:Collection,Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z})},
    Color:{fromCssColorString:()=>({withAlpha:()=>({})}),BLACK:{withAlpha:()=>({})}},
    Material:{fromType:()=>({})}};
  const viewer={scene:{primitives:new Collection(),requestRender(){}}};
  const layer=new FlightTrackLayer(C,viewer,{load:globe.defaultFlightTrack,anchor:()=>null,now:()=>1000});
  const selected={entity_id:'scenario:UAM1',kind:'uam'};
  await layer.show(selected,{force:true});
  const existing=layer.line;
  assert.ok(existing);
  await layer.show(selected,{force:true});
  assert.equal(layer.line,existing,'a temporary server error must not remove the last visible history');
  assert.equal(layer.track,track);
  await layer.show(selected,{force:true});
  assert.equal(layer.line,null,'an explicit missing-track response may clear the old history');
  layer.destroy();
});
