import test from 'node:test';
import assert from 'node:assert/strict';
import {SnapshotEncoder,SnapshotDecoder} from '../../../../communication/browser/snapshot_codec.js';

// What the server sends the satellite domain since ADR 20261120_satellite_view_detail
// (communication/web/wire_snapshot.py compact_value): the twelve descriptive fields
// and the numeric ones, nothing else.
const COMPACT={entity_id:'celestrak:59028',name:'STARLINK-31206',kind:'satellite',derivation:'gp_propagated',
  quality:'valid',source:'celestrak',model_id:'sgp4_v1',visual_asset_id:'eo_1',provenance:'live',
  orientation_source:'unavailable',visual_match:'representative',flight_phase:null,
  position_ecef_m:[5384699.3,-2140781.3,-3678326.3],velocity_ecef_mps:[4177.3,4987.91,3214.645],
  latitude_deg:-32.5684228,longitude_deg:-21.6811594,altitude_m:491552.9,heading_deg:null,
  state_time:1795104495.645,observation_time:null,received_time:1795104425.134,orbit_epoch:1795054464.85,
  valid_until:null,discontinuity:false,continuity_id:0,pitch_deg:null,roll_deg:null,tilt_deg:null,rotor_radps:null};

test('a compact satellite stream takes the decoder fast path and keeps everything it carries',()=>{
  const snapshot={schema_version:1,sequence:1,state_time:1795104495.645,entities:[COMPACT],sources:[],
    detail:{satellite:{shown:1,total:16914,view:'global'}}};
  const frame=new SnapshotEncoder().encode(snapshot);
  assert.equal(frame.complete,true,'no entity needs the slow per-field path');
  const decoded=new SnapshotDecoder().decode(frame);
  assert.deepEqual(decoded.detail,{satellite:{shown:1,total:16914,view:'global'}},'the share and the total reach the page');
  for(const [key,value] of Object.entries(COMPACT))assert.deepEqual(decoded.entities[0][key],value,key);
});
