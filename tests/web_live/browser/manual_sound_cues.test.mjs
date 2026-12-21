import test from 'node:test';
import assert from 'node:assert/strict';
import {ManualFlightSession} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
const fixture=()=>{const s=Object.create(ManualFlightSession.prototype),sounds=[];Object.assign(s,{twin:'UAM1',generation:1,onSound:k=>sounds.push(k),notify:()=>{}});return {s,sounds};};
test('PSU background clock updates stay quiet; changed instruction and explicit refresh announce',async()=>{
 const old=globalThis.fetch,{s,sounds}=fixture();let body={flight_id:'f1',instruction:{action:'hold'},clock:1};globalThis.fetch=async()=>({ok:true,json:async()=>body});
 try{await s.pollPsu();body={...body,clock:2};await s.pollPsu();assert.deepEqual(sounds,[]);body={...body,instruction:{action:'taxi'}};await s.pollPsu();assert.deepEqual(sounds,['received']);sounds.length=0;await s.requestPsu('refresh');assert.deepEqual(sounds,['request','received']);}finally{globalThis.fetch=old;}
});
test('PSU request acknowledges response, reports failures, ignores replies from ended sessions',async()=>{
 const old=globalThis.fetch,{s,sounds}=fixture();globalThis.fetch=async()=>({ok:true,json:async()=>({state:'accepted'})});
 try{await s.requestPsu('departure');assert.deepEqual(sounds,['request','received']);sounds.length=0;globalThis.fetch=async()=>{throw Error('offline');};await s.requestPsu('departure');assert.deepEqual(sounds,['request','error']);sounds.length=0;globalThis.fetch=async()=>{s.generation++;return {ok:true,json:async()=>({state:'accepted'})};};await s.requestPsu('departure');assert.deepEqual(sounds,['request']);}finally{globalThis.fetch=old;}
});
// 2026-12-09 sound plan, table 10.8.
test('a clearance withheld is a caution and the one sound of its reading; a clearance stays an answer',async()=>{
 const old=globalThis.fetch,{s,sounds}=fixture();
 const advisory=(stage,hold)=>({flight_id:'f1',hold,procedure:{version:2,stage,phase:stage,text:'t',next:{kind:'landing',enabled:false}}});
 let body=advisory('접근 허가',false);globalThis.fetch=async()=>({ok:true,json:async()=>body});
 try{
  await s.pollPsu();assert.deepEqual(sounds,['received']);sounds.length=0;
  body=advisory('접근 보류',true);await s.pollPsu();assert.deepEqual(sounds,['ntf.caution'],'not the answer sound as well');sounds.length=0;
  await s.pollPsu();assert.deepEqual(sounds,[],'said once');
  body=advisory('착륙 허가 보류',true);await s.pollPsu();assert.deepEqual(sounds,['ntf.caution']);sounds.length=0;
  await s.requestPsu('refresh');assert.deepEqual(sounds,['request','received'],'asked for, the same hold is only an answer');sounds.length=0;
  body=advisory('착륙 허가',false);await s.pollPsu();assert.deepEqual(sounds,['received','received']);
 }finally{globalThis.fetch=old;}
});
test('the autopilot and the holds are heard as switches once the far end answers, a refusal is not',()=>{
 const sounds=[],s=Object.create(ManualFlightSession.prototype);let hold='off';
 Object.assign(s,{groundSequence:0,onSound:k=>sounds.push(k),notify:()=>{},readControls:()=>({autopilotSupported:true}),
  socket:{readyState:1,send:()=>{}},display:{get latest(){return {hold:{mode:hold}};},push(){}}});
 const answer=(accepted,kind)=>kind==='ap'?s.handleAutopilotAck({request_id:s.autopilotPending,accepted}):s.handleHoldAck({request_id:s.holdPending,accepted});
 try{
  s.setAutopilot(true);assert.deepEqual(sounds,[],'the press alone is not heard');answer(true,'ap');
  s.setAutopilot(false);answer(true,'ap');
  s.setAutopilot(true);answer(false,'ap');
  assert.deepEqual(sounds,['ui.on','ui.off']);sounds.length=0;
  s.setHold('altitude');answer(true);hold='altitude';
  s.setHold('position');answer(true);hold='position';
  s.setHold('position');answer(true);hold='off';
  s.setHold('off');answer(true);
  s.setHold('altitude');answer(false);
  assert.deepEqual(sounds,['ui.on','ui.on','ui.off','error'],'on, swapped, let go, nothing to let go of, refused');
 }finally{clearTimeout(s.autopilotTimer);clearTimeout(s.holdTimer);}
});
