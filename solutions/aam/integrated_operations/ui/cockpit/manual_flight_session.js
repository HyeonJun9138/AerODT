import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
import {ManualFlightPanel} from './manual_flight_panel.js';
import {ManualFlightDisplay} from './manual_flight_display.js';
// How many regular samples may be unanswered at once. With one, a reply that arrived
// just after a tick cost the whole next tick, so the gap the server steps by
// doubled and a turn came in lumps; at a 60 ms round trip the effective control
// rate fell from 20 Hz to about 12. Four keeps the cadence over a line that takes
// 200 ms there and back, and still is the back-pressure that stops an unanswered
// client filling the socket. With two the flight ran at three quarters of real time
// there: the server steps by what one message may carry (manual_routes.py).
const COMMANDS_IN_FLIGHT=4;
// A held sample never uses these two slots. They fit the two independent
// thumb releases, or one press and its release behind four idle samples.
const TOUCH_EDGE_LIMIT=COMMANDS_IN_FLIGHT+2;
const CONTROL_MS=50;
// The socket has to be kept alive from a worker, not from the page's own timer.
// While the tab is hidden the panel suspends input on purpose and only
// keepalives are left flowing -- but the interval that sends them is a page
// timer, and a hidden page's timers are throttled to one second and then, after
// about five minutes, to one a minute. The server gives up after thirty
// seconds of silence, so a session left in the background died on its own: 16
// of 63 recorded manual flights ended that way, their median length 217 s.
// A dedicated worker's timer is not throttled like that, so the beat survives.
const HEARTBEAT_MS=4000;
// How long before the issued approach time the cockpit says so out loud.
const APPROACH_CALL_S=60;
// What the keys read of the flight before they move the lever: the climb, the height over the place of departure, the
// height over a deck of this flight while the aircraft is near one of the two, and the speed the wing is to keep.
// The same plan without the way to the FATO: a flight without passengers begins where it takes off.
export function fromThePad(plan){
 const first=plan.legs.findIndex(leg=>leg.stage==='takeoff');
 return first>0?{...plan,legs:plan.legs.slice(first)}:plan;
}
// How far and which way the FATO of the arrival lies from here: {name, metres, bearing}, or null.
export function wayOf(sample,plan){
 const at=sample?.position,end=(plan?.legs?.findLast?.(leg=>leg.stage==='landing')??plan?.legs?.at?.(-1))?.path?.at?.(-1),name=plan?.arrival?.name;
 if(!at||!name||!(end?.length>1))return null;
 const east=(end[0]-at.longitude)*111320*Math.cos(at.latitude*Math.PI/180),north=(end[1]-at.latitude)*111320;
 return {name,metres:Math.hypot(east,north),bearing:(Math.atan2(east,north)*180/Math.PI+360)%360};
}
export function motionOf(sample,plan){
 const at=sample?.position;
 if(!at)return null;
 const ends=[plan?.legs?.[0]?.path?.[0],plan?.legs?.at?.(-1)?.path?.at?.(-1)].filter(point=>point?.length>2);
 const away=point=>Math.hypot((point[0]-at.longitude)*111320*Math.cos(at.latitude*Math.PI/180),(point[1]-at.latitude)*111320);
 const near=ends.find(point=>away(point)<120);
 return {airborne:sample.airborne,tilt:sample.tilt_deg,speed:sample.speed_mps,climb:-(sample.velocity_ned_mps?.[2]??0),
  rise:ends[0]?at.altitude_m-ends[0][2]:NaN,height:near?at.altitude_m-near[2]:NaN,held:sample.actuator_observation?.commanded_speed_mps??null,power:sample.throttle??null};
}
let heartbeatSource=null;
function heartbeatWorker(){
 // Anywhere without workers -- a test, a locked-down page -- simply keeps the
 // page timer it already had. The beat is a backstop, never the only thing.
 try{
  if(!heartbeatSource)heartbeatSource=URL.createObjectURL(new Blob(
   ['let t=null;onmessage=e=>{clearInterval(t);t=e.data>0?setInterval(()=>postMessage(0),e.data):null;};'],
   {type:'text/javascript'}));
  return new Worker(heartbeatSource);
 }catch{return null;}
}
export class ManualFlightSession {
 constructor({onSample,onClear=()=>{},onTelemetry=()=>{},onReady,onExit,canResume,contactDecks=()=>[],notify=()=>{},onLook=()=>{},onAction=()=>{},onSound=()=>{},onFrame=null,onAgain=()=>{},onRecords=()=>{},pictures=null}){
  Object.assign(this,{onSample,onClear,onTelemetry,onReady,onExit,canResume,contactDecks,notify,onAction,onSound,onFrame,pictures});
  this.display=new ManualFlightDisplay();
  this.panel=new ManualFlightPanel({onPause:reason=>this.pause(reason),onResume:()=>this.resume(),onExit:()=>this.stop(),onLook,onAction,onHold:mode=>this.setHold(mode),onAgain,onRecords,groundAt:position=>this.groundAt?.(position)??null});
  this.panel.input.onKey=()=>this.sendKey();this.frame=null;this.generation=0;
 }
  readControls(){
   if(!this.socket||this.socket.readyState!==WebSocket.OPEN||!this.plan)return null;
   const input=this.panel.input,locked=this.display?.latest?.ground_handling?.locked;
   return {...this.lastCommand,entity_id:this.twin?`scenario:${this.twin}`:'preview:selected-flight',active:input.active,throttle:this.display?.latest?.autopilot?.enabled?(this.display.latest.throttle??input.leverAt):input.leverAt,mode:input.mode,source:input.source,enabled:input.active&&!locked,
    touchSticks:Boolean(this.panel.touch),
    autopilot:this.display?.latest?.autopilot,autopilotPending:Boolean(this.autopilotPending),autopilotSupported:this.capabilities?.includes('autopilot_v1'),
    hold:this.display?.latest?.hold,holdPending:Boolean(this.holdPending),holdWaitingFor:this.holdPending?this.holdWaitingFor:null,
    pending:Boolean(this.groundPending),error:this.groundError,groundChargeSupported:this.capabilities?.includes('ground_handling_v2'),groundProcedureSeparated:this.capabilities?.includes('ground_handling_v3'),groundSupported:this.capabilities?.includes('ground_handling_v1'),nextFlightSupported:this.capabilities?.includes('next_flight_v1')};
  }
  control(action,value){
   if(action==='find_aircraft'){if(this.readControls())this.onAction?.('find_aircraft');return;}
   if(action==='autopilot'){this.setAutopilot(value);return;}
   if(action==='hold'){this.setHold(value);return;}
   if(action==='pause'){this.pause();return;}
   if(action==='resume'){this.resume();return;}
   // Reachable whether or not input is live -- the window is opened precisely
   // when the stick is not yet doing the right thing.
   if(action==='tune'){this.panel.setSource('joystick');return;}
   if(!this.readControls()?.enabled&&!(action==='stick'&&value?.x===0&&value?.y===0)&&!(action==='yaw'&&value===0))return;
   const p=this.panel,i=p.input;
   if(action==='source')p.setSource(value);
   if(action==='mode')i.setMode(value);
   if(action==='stick'&&i.source==='screen')i.setStick(value.x,value.y);
   if(action==='yaw'&&i.source==='screen')i.setYaw(value);
   if(action==='throttle'&&i.source!=='joystick')i.setLever(value);
   p.paint(this.lastCommand);
  }
  receiveState(sample,now){
   const before=this.display.latest;
   if(this.display.push(sample,now)===false)return;
   // A stick override or touchdown can release the hold without a button reply.
   // Explicit releases already carry the same state in their acknowledgement.
   if(before?.autopilot?.enabled&&!sample?.autopilot?.enabled)this.notify(sample?.autopilot?.message??'AP 해제');
   if(before?.hold?.engaged&&sample?.hold?.mode==='off')this.notify(sample.hold.message||'유지가 해제됐습니다');
   if(now-(this.lastTelemetry??-Infinity)>=100){this.lastTelemetry=now;this.onTelemetry(sample);}
  }
  handleAutopilotAck(message){
   if(message.request_id!==this.autopilotPending)return;
   clearTimeout(this.autopilotTimer);this.autopilotPending=null;
   if(message.sample)this.display.push(message.sample,performance.now());
   // A switch, heard as the one it became once the far end has said so (sound plan 10.8):
   // the press alone does not know. A refusal is the notice below, as before.
   if(message.accepted)this.onSound?.(this.autopilotWanted?'ui.on':'ui.off');
   if(message.message)this.notify(message.message);
  }
  setAutopilot(enabled){
   if(this.holdPending||this.autopilotPending||!this.readControls()?.autopilotSupported||this.socket?.readyState!==1)return;
   const id=`ap-${++this.groundSequence}`;this.autopilotPending=id;this.autopilotWanted=Boolean(enabled);
   this.socket.send(JSON.stringify({type:'autopilot',enabled:Boolean(enabled),request_id:id}));
   this.autopilotTimer=setTimeout(()=>{if(this.autopilotPending===id){this.autopilotPending=null;this.notify('AP 응답 지연, 상태 확인 필요');}},5000);
  }
  changeWind(input){
    if(this.windPending||this.socket?.readyState!==1||!this.running||this.twin||!this.capabilities.includes('wind_v1'))
      return Promise.reject(Error('현재 비행에서 바람 변경을 사용할 수 없습니다.'));
    const id='wind-'+(++this.groundSequence);
    return new Promise((resolve,reject)=>{
      const finish=(error,reply)=>{
        if(this.windPending?.id!==id)return;
        clearTimeout(this.windPending.timer);this.windPending=null;
        if(error)reject(Error(error));else resolve(reply);
      };
      this.windPending={id,finish,timer:setTimeout(()=>finish('바람 변경 응답이 지연되고 있습니다.'),8000)};
      try{this.socket.send(JSON.stringify({type:'wind',request_id:id,...input}));}
      catch{finish('바람 변경 요청을 보내지 못했습니다.');}
    });
  }
  handleHoldAck(message){
   if(message.request_id!==this.holdPending)return;
   clearTimeout(this.holdTimer);this.holdPending=null;
   if(message.sample)this.display.push(message.sample,performance.now());
   // A hold is a switch too, on the console or on the stick: accepted, it is heard as the
   // switch it turned rather than as an answer, so one press makes one sound. A refusal keeps its error.
   const cue=message.accepted?this.holdCue:'error';if(cue)this.onSound?.(cue);
   if(message.message)this.notify(message.message);
  }
  // A hold is a toggle on a stick button: pressing the one that is already on
  // is how a pilot takes it off, and they should not have to find a second
  // button to do it.
  setHold(mode){
   if(this.autopilotPending||this.holdPending||this.socket?.readyState!==1)return;
   const engaged=this.display?.latest?.hold?.mode;
   const wanted=mode==='off'||mode===engaged?'off':mode;
   // Letting go of a hold that was never on changes nothing, and is not heard.
   this.holdCue=wanted!=='off'?'ui.on':engaged&&engaged!=='off'?'ui.off':null;
   const id=`hold-${++this.groundSequence}`;this.holdPending=id;this.holdWaitingFor=wanted==='off'?engaged:wanted;
   this.socket.send(JSON.stringify({type:'hold',mode:wanted,request_id:id}));
   this.holdTimer=setTimeout(()=>{if(this.holdPending===id){this.holdPending=null;this.notify('유지 응답 지연, 상태 확인 필요');}},5000);
  }
 ground(action){
   if(this.groundPending)return;
   if(!this.readControls()?.groundSupported){this.groundError='서버 재시작 후 지상 조작 사용 가능';return;}
   if(['open_door','close_door','reopen'].includes(action)&&!this.readControls()?.groundProcedureSeparated){this.groundError='서버 재시작 후 분리된 문과 하차 조작 사용 가능';return;}
   if(action==='charge'&&!this.readControls()?.groundChargeSupported){this.groundError='서버 재시작 후 개별 충전 요청 사용 가능';return;}
   if(action==='next_flight'&&!this.readControls()?.nextFlightSupported){this.groundError='서버 재시작 후 다음 비행 이어가기 사용 가능';return;}
   const id=`ground-${++this.groundSequence}`;this.groundPending=id;this.groundError=null;
   this.socket.send(JSON.stringify({type:'ground',action,request_id:id}));this.onSound?.('request');
   clearTimeout(this.groundTimer);this.groundTimer=setTimeout(()=>{if(this.groundPending===id){this.groundPending=null;this.groundError='응답 지연, 상태 확인 후 재요청';this.onSound?.('error');}},5000);
  }
 // What the service is saying to this pilot, for the cockpit to draw. Null
 // when this is a flight of its own: there is no service to talk to, and an
 // empty PSU screen is a worse answer than no PSU screen.
 readPsu(){
  if(!this.twin)return null;
  return {...this.advisory,stale:!this.psuReceivedAt||Date.now()-this.psuReceivedAt>3500,pending:Boolean(this.psuPending),error:this.psuRequestError||this.psuError,answer:this.psuAnswer};
 }
 async pollPsu(announce=false){
  if(!this.twin||this.psuReading)return;
  const twin=this.twin,generation=this.generation;this.psuReading=true;if(announce)this.onSound?.("request");
  try{
   const answer=await fetch(`/api/simulation/scenario/manual/${encodeURIComponent(this.twin)}`,{cache:'no-store',signal:AbortSignal.timeout(5000)});
   if(!answer.ok)throw new Error(String(answer.status));
   const body=await answer.json();
   if(twin!==this.twin||generation!==this.generation)return;
   const key=JSON.stringify([body.flight_id,body.instruction?.action,body.procedure?.phase,body.procedure?.state,
    body.departure?.state,body.departure?.status,Boolean(body.departure),body.arrival?.state,body.arrival?.status,Boolean(body.arrival),Boolean(body.hold),body.violations?.length,body.next_flight?.flight_id]);
   this.advisory=body;this.psuReceivedAt=Date.now();this.psuError=null;
   // A hold the approach announces is this reading's one sound: the changed instruction behind
   // it is the same news, and a caution with an answer over it is neither.
   const held=this.announceApproach(body);
   if(!held&&(announce||(this.advisorySoundKey&&key!==this.advisorySoundKey&&Date.now()-(this.lastSoundReply??0)>600)))this.onSound?.('received');
   this.advisorySoundKey=key;
  }catch{
   // A day that went away is worth saying once, not every second.
   if(twin===this.twin&&generation===this.generation){this.psuError='PSU 상태 읽기 실패';if(announce)this.onSound?.('error');}
  }finally{this.psuReading=false;}
 }
 // The two moments a holding pilot needs told rather than shown: the service
 // has moved their approach time, and that time is nearly here. Everything
 // else about the hold is on the PSU screen to be read at leisure -- these two
 // are worth a sound, because a pilot watching the aircraft is not watching a
 // clock. Said once each, so neither becomes background noise.
 // Answers whether what it said was a hold.
 announceApproach(body){
  if(body?.procedure?.version>=2){
   const p=body.procedure;let held=false;
   const key=body.stale||body.error||(body.clock&&body.clock.state!=='playing')?null:`${p.stage}:${p.next?.kind}:${Boolean(p.next?.enabled)}`;
   if(key&&key!==this.approachSaid?.key){
    if(p.next?.kind==='arrival'&&p.next.enabled){this.onSound?.('received');this.notify('접근 순번 요청 기준 도달, 지금 PSU에 요청');}
    else if(p.next?.kind==='approach'&&p.next.enabled){this.onSound?.('received');this.notify('접근 허가 요청 가능, 허가 전 접근 금지');}
    else if(p.stage==='접근 허가'||p.stage==='착륙 허가'||p.stage==='접근 보류'||p.stage==='착륙 허가 보류'){
     // A clearance is an answer. A clearance withheld is a caution (sound plan 10.8): it
     // used to sound the same as the clearance it took away.
     held=p.stage.endsWith('보류');
     this.onSound?.(held?'ntf.caution':'received');this.notify(`${p.stage}: ${p.text}`);
    }
   }
   this.approachSaid={key};return held;
  }
  const arrival=body?.arrival;
  if(!arrival||Number.isFinite(arrival.released_s)||!Number.isFinite(arrival.eat_s)){
   this.approachSaid=null;return false;
  }
  const revision=arrival.eat_revision??0;
  if(this.approachSaid&&this.approachSaid.revision!==revision){
   const moved=Math.round(arrival.eat_moved_s??0);
   this.onSound?.('received');
   this.notify(`접근 시각 수정: ${moved>0?`${moved}초 늦춰짐`:`${-moved}초 당겨짐`}`);
  }
  const now=body?.procedure?.timeline?.now_s;
  const left=Number.isFinite(now)?arrival.eat_s-now:null;
  const near=left!=null&&left<=APPROACH_CALL_S;
  if(near&&!this.approachSaid?.near){
   this.onSound?.('received');
   this.notify(left>0?`접근 검토 예상까지 ${Math.max(0,Math.round(left))}초`:'접근 검토 예상 시각 도달, 허가 확인 필요');
  }
  this.approachSaid={revision,near:Boolean(near||this.approachSaid?.near&&left!=null&&left<=APPROACH_CALL_S)};
  return false;
 }
 async requestPsu(kind){
  if(kind==='refresh'){this.psuRequestError=null;return this.pollPsu(true);}
  if(!this.twin||this.psuPending)return null;
  const twin=this.twin,generation=this.generation;
  this.onSound?.("request");this.psuPending=kind;this.psuError=null;this.psuRequestError=null;
  try{
   const messageId=globalThis.crypto?.randomUUID?.()??`pilot-${Date.now()}-${Math.random().toString(16).slice(2)}`;
   const sequence=++this.psuSequence;
   const answer=await fetch(`/api/simulation/scenario/manual/${encodeURIComponent(this.twin)}/request`,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,message_id:messageId,sequence}),signal:AbortSignal.timeout(5000)});
   const body=await answer.json().catch(()=>({}));
   if(!answer.ok)throw new Error(body.message||(typeof body.detail==='string'?body.detail:null)||`PSU 요청 실패 (HTTP ${answer.status})`);
   if(twin!==this.twin||generation!==this.generation)return null;
   this.psuAnswer={kind,...body};this.lastSoundReply=Date.now();this.onSound?.(['rejected','denied','error'].includes(body.state)?'error':'received');
   if(body.reason)this.notify(`PSU: ${body.reason}`);
   return body;
  }catch(error){if(twin===this.twin&&generation===this.generation){this.onSound?.('error');this.psuRequestError=`요청 결과 확인 실패: ${error.message}, 지시 새로 확인으로 접수 여부 확인 필요`;}return null;}
  finally{if(twin===this.twin&&generation===this.generation){this.psuPending=null;await this.pollPsu();}}
 }
 async start({plan_id,plan,aircraft_id}){
  this.stop(false);
  const pad=!aircraft_id&&!plan.request?.passengers;if(pad)plan=fromThePad(plan);
  const generation=++this.generation;this.plan=plan;this.preparing=true;
  // One airframe of a running day, or a flight of its own.
  this.twin=aircraft_id??null;this.panel.day=Boolean(this.twin);this.lastCommand=null;this.advisory=null;this.advisorySoundKey=null;this.lastSoundReply=0;this.psuReceivedAt=null;this.psuAnswer=null;this.psuError=null;this.psuRequestError=null;this.psuPending=null;this.psuSequence=0;this.displayed=null;this.targetSample=null;this.groundSequence=0;this.groundPending=null;this.groundError=null;this.capabilities=[];this.panel.input.setThrottle(0);this.panel.input.setMode('multirotor');
  const point=plan.legs[0].path[0],decks=await this.contactDecks();
  if(generation!==this.generation)throw new Error('수동 시작 취소');
  const url=workspaceUrl(new URL('/api/simulation/manual',location.href));url.protocol=location.protocol==='https:'?'wss:':'ws:';
  const socket=this.socket=new WebSocket(url);let ready=false;
  return await new Promise((resolve,reject)=>{
   this.cancelStart=()=>{clearTimeout(timeout);reject(new Error('수동 시작 취소'));};
   const timeout=setTimeout(()=>{if(generation!==this.generation)return;if(!ready){reject(new Error('수동 엔진 연결 시간 초과, 서버 재시작과 native 빌드 확인 필요'));this.stop(false);}},12000);
   socket.onopen=()=>socket.send(JSON.stringify(this.twin?{aircraft_id:this.twin,altitude_m:point[2],contact_decks:decks}:{plan_id,altitude_m:point[2],contact_decks:decks,...(pad?{from_pad:true}:{})}));
   socket.onmessage=event=>{
    if(generation!==this.generation)return;
    let message;try{message=JSON.parse(event.data);}catch{return;}
    if(message.type==='ready'){
      this.capabilities=message.capabilities??[];
     // The day built the real plan for this flight; the page started from a
     // stand-in with just the stand in it, so take the real one now.
     if(message.plan)this.plan=message.plan;
     ready=true;this.running=true;clearTimeout(timeout);this.run_id=message.run_id;this.display.reset(message.sample,performance.now());this.displayed=message.sample;this.onSample(message.sample);this.onTelemetry(message.sample);this.panel.open();this.panel.input.active=false;this.panel.setStatus('preparing','조종석 준비 중');
     Promise.resolve().then(()=>this.onReady()).then(()=>{if(generation!==this.generation)return;this.preparing=false;this.cancelStart=null;this.resume();resolve(message);}).catch(error=>{if(generation!==this.generation)return;reject(error);this.notify(error.message);this.stop();});
     this.last=performance.now();this.lastSend=0;this.sequence=0;this.inFlight=0;this.sentSticks=0;
     this.lastAck=this.lastControl=this.last;
     this.controlDue=this.lastControl+CONTROL_MS;
     this.transport=setInterval(()=>this.sendDueControls(),CONTROL_MS);
     this.startHeartbeat();
     // The service answers in seconds, not frames: a second is often enough to
     // see a hold appear and slow enough not to ask a running day 20 times a second.
     if(this.twin){this.pollPsu();this.psuTimer=setInterval(()=>this.pollPsu(),1000);}
     this.loop();
    }else if(message.type==='resumed'){this.inFlight=0;if(!this.resumePending)return;this.resumePending=false;this.autoRecovery=false;this.pauseReason=null;this.pauseAcknowledged=false;this.lastAck=performance.now();this.panel.input.start();this.panel.setStatus('active','조작 중','조작 중: 방향키 지상 이동, Q/E 회전, W/S 스로틀');}
    else if(message.type==='wind_ack'){
      if(this.windPending?.id===message.request_id)this.windPending.finish(message.accepted?null:message.message||'바람 변경 실패',message);
    }
    else if(message.type==='state'){this.inFlight=Math.max(0,this.inFlight-1);this.lastAck=performance.now();if(this.keyWaits)this.sendKey();this.receiveState(message.sample,this.lastAck);}
     else if(message.type==='ground_ack'){
      if(message.request_id!==this.groundPending)return;
      this.onSound?.(message.accepted?'received':'error');
     clearTimeout(this.groundTimer);this.groundPending=null;this.groundError=message.accepted?null:message.message;
      if(message.plan)this.plan=message.plan;
      if(message.sample)this.display.push(message.sample,performance.now());
      if(message.accepted){this.panel.input.keys.clear();this.panel.input.setThrottle(0);this.panel.releaseStick();this.panel.input.setYaw(0);}
     }else if(message.type==='autopilot_ack'){this.handleAutopilotAck(message);}
     else if(message.type==='hold_ack'){this.handleHoldAck(message);}
     else if(message.type==='paused'){this.inFlight=0;this.handlePaused(message);}
    else if(message.type==='error'){const error=new Error(message.message);this.notify(error.message);if(!ready)reject(error);this.stop();}
   };
   socket.onerror=()=>{if(generation!==this.generation)return;if(!ready){clearTimeout(timeout);reject(new Error('수동 서버 연결 실패, 변경한 서버 재시작 필요'));this.stop(false);}};
   socket.onclose=()=>{
    clearTimeout(timeout);
    // A close this side asked for bumps the generation first, so reaching here
    // means the far end went away on its own.
    if(generation!==this.generation)return;
    if(!ready){reject(new Error('수동 세션 연결 종료'));return;}
    this.panel.input.active=false;this.panel.setStatus('closed','연결 종료');
    this.dropStep();clearInterval(this.transport);
    // The session is over, so the mode is over. Leaving the strip up said
    // 종료됨 and still offered a button, over a workspace that stayed put
    // away -- which is what read as 종료 doing nothing.
    this.notify('수동 세션 연결 종료');
    this.stop();
   };
  });
 }
 // One step for each picture of the map, at the time that picture shows (picture_steps.js).
 loop(at){
  const now=performance.now();
  this.sendDueControls(now);
  const sample=this.display.sample(Number.isFinite(at)?at:now,this.panel.input.active,this.lastCommand);
  if(sample){this.displayed=sample;this.panel.read(sample);this.onSample(sample);}
  this.panel.allowExit?.(!this.twin||!sample?.airborne||this.advisory?.departed!==false);
  // Unconditional, unlike the sample above: a person standing on the deck
  // is still walking on the frames where the aircraft's interpolation had
  // nothing new to say, and their camera must never stall.
  this.onFrame?.(now);
  const step=next=>this.loop(next);
  this.frame=this.pictures?this.pictures.request(step):requestAnimationFrame(step);
 }
 dropStep(){
  if(!this.frame)return;
  if(this.pictures)this.pictures.cancel(this.frame);else cancelAnimationFrame(this.frame);
  this.frame=null;
 }
 // Nothing is sent from here that moves the aircraft: a keepalive steps no
 // physics and replays no control, it only tells the server this pilot is still
 // there. The pose stays where the hidden tab left it, and the panel resumes on
 // its own when the window comes back.
 startHeartbeat(){
  this.stopHeartbeat();
  this.beat=heartbeatWorker();
  if(!this.beat)return;                 // no worker: the page timer is all there is
  this.beat.onmessage=()=>this.keepAlive();
  this.beat.postMessage(HEARTBEAT_MS);
 }
 stopHeartbeat(){if(this.beat){this.beat.postMessage(0);this.beat.terminate();this.beat=null;}}
 keepAlive(){
  if(this.socket?.readyState!==1)return;
  const now=performance.now();
  if(now-(this.lastHeartbeat??-Infinity)<HEARTBEAT_MS/2)return;
  if(now-(this.lastSend??-Infinity)<HEARTBEAT_MS/2)return;    // commands already say we are here
  this.lastHeartbeat=now;this.socket.send(JSON.stringify({type:'keepalive'}));
 }
 // A busy page can deliver frames while starving its timer for several ticks.
 // Whichever callback reaches the deadline first reads the current controls.
 // Keep the timer for slow or absent frames, with no queue of missed inputs.
 sendDueControls(now=performance.now()){
  if(this.transport==null||this.socket?.readyState!==1||now+1<this.controlDue)return;
  this.controlDue=now-this.controlDue>=CONTROL_MS ? now+CONTROL_MS :
   Math.max(this.controlDue+CONTROL_MS,now+CONTROL_MS/2);
  this.sendControls();
 }
 // A key pressed or let go is on its way at once: waiting for the next turn of the clock cost it up to 50 ms, and the server
 // steps by the time between two messages whenever they come. With the answers still out it goes with the next one that is in.
 sendKey(){
  this.keyWaits=true;
  const limit=this.panel.input.source==='screen'?TOUCH_EDGE_LIMIT:COMMANDS_IN_FLIGHT;
  if(this.transport==null||this.socket?.readyState!==1||this.preparing||this.inFlight>=limit)return;
  const now=performance.now();
  this.controlDue=now;this.sendDueControls(now);
 }
 sendControls(){
  if(this.preparing){this.keepAlive();return;}
  const now=performance.now(),dt=(now-this.lastControl)/1000;this.lastControl=now;
  if(this.inFlight>0&&now-(this.lastAck??now)>2000&&this.panel.input.active)this.panel.input.suspend('transport');
  this.recoverTransport();
  const sample=this.display?.latest;
  this.panel.input.motion=motionOf(sample,this.plan);this.panel.way=wayOf(sample,this.plan);
  const handsOff=Boolean(sample?.ground_handling?.locked || this.groundPending ||
    sample?.autopilot?.enabled || this.autopilotPending);
  let command=this.panel.tick(dt,handsOff);
  command=this.panel.input.groundIdle(command,now-(this.lastAck??-Infinity)<=500?this.display?.latest:null,dt);
  command=this.panel.input.liftStraight(command,this.display?.latest);
   if(this.display?.latest?.ground_handling?.locked&&command){this.panel.input.keys.clear();this.panel.input.setThrottle(0);this.panel.releaseStick();this.panel.input.setYaw(0);command={...command,throttle:0,roll:0,pitch:0,yaw:0,flight_mode:'multirotor'};}
   this.lastCommand=command;
  if(!command&&this.socket?.readyState===1&&now-(this.lastHeartbeat??0)>1000){this.lastHeartbeat=now;this.socket.send(JSON.stringify({type:'keepalive'}));}
  if(!command||this.socket?.readyState!==1)return;
  if(command.input_source==='screen'){
   const right=Boolean(command.roll||command.pitch);
   const left=Boolean(command.yaw||this.panel.input.lift);
   const sticks=Number(right)+Number(left);
   // A timeout can release a stick on a timer, without a pointer event.
   const previous=this.sentSticks??0,released=sticks<previous;
   if(!this.keyWaits&&!released&&this.inFlight>0&&this.socket.bufferedAmount>0)return;
   const firstPress=this.keyWaits&&previous===0&&sticks===1;
   const limit=released||firstPress ? TOUCH_EDGE_LIMIT-sticks : COMMANDS_IN_FLIGHT;
   if(this.inFlight>=limit)return;
   this.sentSticks=sticks;
  }else{
   if(this.inFlight>=COMMANDS_IN_FLIGHT)return;
   this.sentSticks=0;
  }
  this.inFlight++;this.lastSend=now;this.keyWaits=false;
  this.socket.send(JSON.stringify({...command,sequence:++this.sequence}));
 }
 resume(){
  if(this.preparing||this.panel.joystick?.isOpen||this.canResume?.()===false)return;
  if(this.resumePending&&this.socket?.readyState===1)return;
  if(this.socket?.readyState===1){
   this.resumePending=true;this.pauseAcknowledged=false;this.panel.input.active=false;
   this.panel.setStatus('linking','입력 연결 중');this.socket.send(JSON.stringify({type:'resume'}));
  }else this.panel.setStatus('closed','연결 종료');
 }
 // Intentional pause and temporary back-pressure must not share a recovery policy.
 handlePaused(message){
  if(this.resumePending)return; // Older queued pause replies cannot cancel a newer resume.
  const input=this.panel.input;
  if(input.active&&!this.pauseReason)this.autoRecovery=true;
  this.pauseAcknowledged=true;this.lastAck=performance.now();
  input.active=false;input.keys.clear();
  this.panel.setStatus('held',this.autoRecovery?'서버 응답 지연, 자동 재개 대기':message.reason??'일시정지');
  this.recoverTransport();
 }
 recoverTransport(){
  const document=this.panel.document??globalThis.document;
  if(!this.autoRecovery||!this.pauseAcknowledged||this.resumePending||this.panel.tuningHeld||
     document?.hidden||document?.hasFocus?.()===false||this.socket?.readyState!==1)return;
  const input=this.panel.input;
  if(input.source==='joystick'&&!input.pad())return;
  // The pause acknowledgement proves the socket is responsive. Resume clears
  // server carry; only a new device reading after its acknowledgement may move.
  this.resume();
 }
 pause(reason='user'){
  this.panel.touch?.enable(false);
  this.resumePending=false;this.pauseAcknowledged=false;
  this.autoRecovery=reason==='transport'||(reason==='focus'&&this.autoRecovery);
  this.pauseReason=reason;
  const i=this.panel.input;if(reason==='user'||reason==='tuning')i.returnOnFocus=false;i.active=false;i.keys.clear();i.setStick(0,0);i.setYaw(0);if(this.socket?.readyState===1)this.socket.send(JSON.stringify({type:'pause'}));}
 // Every way out comes through here: the 종료 button, the plan panel, a socket
 // that stopped answering, and the page unloading. Leaving is announced once,
 // and only when there was a session to leave -- `onExit` puts the workspace
 // back and clears the flight, which must not happen twice or on a session
 // that never started.
 stop(notify=true){
  if(this.stopping)return;this.stopping=true;
  this.windPending?.finish('비행 연결이 종료되었습니다.');
    const live=this.running;this.running=false;this.preparing=false;
  try{this.teardown(notify&&live);}finally{this.stopping=false;}
 }
 teardown(notify){clearTimeout(this.autopilotTimer);this.autopilotPending=null;clearTimeout(this.holdTimer);this.holdPending=null;this.autoRecovery=false;this.resumePending=false;this.pauseReason=null;this.pauseAcknowledged=false;this.onClear?.();this.stopHeartbeat();clearInterval(this.psuTimer);this.psuTimer=null;this.twin=null;this.advisory=null;clearTimeout(this.groundTimer);this.groundPending=null;clearInterval(this.transport);this.transport=null;this.cancelStart?.();this.cancelStart=null;++this.generation;this.dropStep();this.inFlight=0;this.panel.close();if(this.socket){if(this.socket.readyState===1)this.socket.send(JSON.stringify({type:'stop'}));this.socket.close();this.socket=null;}if(notify)this.onExit?.();}
 destroy(){this.stop(false);this.panel.destroy();}
}
