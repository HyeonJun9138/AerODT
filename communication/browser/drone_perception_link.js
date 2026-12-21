// P2D: what the aircraft sends down instead of its cameras' pictures. One message an exposure, in a fixed binary
// layout: the aircraft's own pose and every road user and flier its recognition follows (number, kind, where it is,
// which way it faces and moves, how sure). The remote operator's scene is drawn from these messages alone; their
// bytes are counted beside the pictures of the same exposures to say how much less is sent (LinkMeter).
//
// Message, little endian: a 28 byte header and 20 bytes an object.
//   header  version u8 | flags u8 | objects u16 | sequence u32 | time ms u32 | north cm i32 | east cm i32 |
//           height 2 cm i16 | heading 0.01 deg u16 | pitch 0.01 deg i16 | roll 0.01 deg i16
//   object  number u24 | kind u8 | flags u8 | east 2 cm i16 and south 2 cm i16 from the aircraft | up cm i16 |
//           heading 360/256 deg u8 | velocity east, up, south 0.2 m/s i8 x 3 | sureness u8 | shown share u8 |
//           spread 5 cm u8 | unseen for 20 ms u8 | lenses u8 (one bit a camera)
export const LINK_VERSION=1;
export const HEADER_BYTES=28,OBJECT_BYTES=20;
export const OBJECT_FLAGS={heading:1,coasting:2,moving:4,remembered:8,screened:16};
const clamp=(value,low,high)=>Math.max(low,Math.min(high,Math.round(value)));

// pose: {time_s, north_m, east_m, height_m, heading_deg, pitch_deg, roll_deg}. objects: rows of
// {id, label, east_m, up_m, south_m, heading_deg (null when not known), velocity [east, up, south] m/s,
//  confidence 0..1, alpha 0..1, sigma_m, age_s, cameras [lens indices], coasting, moving, remembered, screened}.
export function encodeRecognition(sequence,pose,objects){
  const count=Math.min(objects.length,0xffff),bytes=new Uint8Array(HEADER_BYTES+OBJECT_BYTES*count),view=new DataView(bytes.buffer);
  view.setUint8(0,LINK_VERSION);view.setUint8(1,0);view.setUint16(2,count,true);
  view.setUint32(4,sequence>>>0,true);view.setUint32(8,clamp(pose.time_s*1000,0,0xffffffff),true);
  view.setInt32(12,clamp(pose.north_m*100,-0x80000000,0x7fffffff),true);view.setInt32(16,clamp(pose.east_m*100,-0x80000000,0x7fffffff),true);
  view.setInt16(20,clamp(pose.height_m*50,-32768,32767),true);
  view.setUint16(22,clamp(((pose.heading_deg%360)+360)%360*100,0,35999),true);
  view.setInt16(24,clamp((pose.pitch_deg??0)*100,-32768,32767),true);view.setInt16(26,clamp((pose.roll_deg??0)*100,-32768,32767),true);
  // What the header says after rounding is where the objects are measured from, so both ends agree.
  const east=view.getInt32(16,true)/100,south=-view.getInt32(12,true)/100;
  for(let i=0;i<count;i++){
    const row=objects[i],at=HEADER_BYTES+OBJECT_BYTES*i,id=row.id>>>0;
    view.setUint8(at,id&255);view.setUint8(at+1,id>>>8&255);view.setUint8(at+2,id>>>16&255);
    view.setUint8(at+3,row.label);
    view.setUint8(at+4,(row.heading_deg!=null?OBJECT_FLAGS.heading:0)|(row.coasting?OBJECT_FLAGS.coasting:0)|
      (row.moving?OBJECT_FLAGS.moving:0)|(row.remembered?OBJECT_FLAGS.remembered:0)|(row.screened?OBJECT_FLAGS.screened:0));
    view.setInt16(at+5,clamp((row.east_m-east)*50,-32768,32767),true);view.setInt16(at+7,clamp((row.south_m-south)*50,-32768,32767),true);
    view.setInt16(at+9,clamp(row.up_m*100,-32768,32767),true);
    // A heading just short of a full turn rounds to north again.
    view.setUint8(at+11,row.heading_deg!=null?Math.round(((row.heading_deg%360)+360)%360*256/360)&255:0);
    for(let axis=0;axis<3;axis++)view.setInt8(at+12+axis,clamp((row.velocity?.[axis]??0)*5,-127,127));
    view.setUint8(at+15,clamp((row.confidence??1)*255,0,255));view.setUint8(at+16,clamp((row.alpha??1)*255,0,255));
    view.setUint8(at+17,clamp((row.sigma_m??0)*20,0,255));view.setUint8(at+18,clamp((row.age_s??0)*50,0,255));
    view.setUint8(at+19,(row.cameras??[]).reduce((mask,lens)=>mask|1<<lens,0)&255);
  }
  return bytes;
}

export function decodeRecognition(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(bytes.byteLength<HEADER_BYTES||view.getUint8(0)!==LINK_VERSION)throw Error('Unknown recognition message');
  const count=view.getUint16(2,true);
  if(bytes.byteLength!==HEADER_BYTES+OBJECT_BYTES*count)throw Error('Recognition message cut short');
  const pose={time_s:view.getUint32(8,true)/1000,north_m:view.getInt32(12,true)/100,east_m:view.getInt32(16,true)/100,
    height_m:view.getInt16(20,true)/50,heading_deg:view.getUint16(22,true)/100,pitch_deg:view.getInt16(24,true)/100,
    roll_deg:view.getInt16(26,true)/100};
  const objects=[];
  for(let i=0;i<count;i++){
    const at=HEADER_BYTES+OBJECT_BYTES*i,flags=view.getUint8(at+4),lenses=view.getUint8(at+19),cameras=[];
    for(let lens=0;lens<8;lens++)if(lenses&1<<lens)cameras.push(lens);
    objects.push({id:view.getUint8(at)|view.getUint8(at+1)<<8|view.getUint8(at+2)<<16,label:view.getUint8(at+3),
      east_m:pose.east_m+view.getInt16(at+5,true)/50,south_m:-pose.north_m+view.getInt16(at+7,true)/50,up_m:view.getInt16(at+9,true)/100,
      heading_deg:flags&OBJECT_FLAGS.heading?view.getUint8(at+11)*360/256:null,
      velocity:[view.getInt8(at+12)/5,view.getInt8(at+13)/5,view.getInt8(at+14)/5],
      confidence:view.getUint8(at+15)/255,alpha:view.getUint8(at+16)/255,sigma_m:view.getUint8(at+17)/20,age_s:view.getUint8(at+18)/50,
      cameras,coasting:Boolean(flags&OBJECT_FLAGS.coasting),moving:Boolean(flags&OBJECT_FLAGS.moving),
      remembered:Boolean(flags&OBJECT_FLAGS.remembered),screened:Boolean(flags&OBJECT_FLAGS.screened)});
  }
  return {sequence:view.getUint32(4,true),pose,objects};
}

// Bytes a second over the last `window_s` of the flight's own clock, for the messages and for what the same
// exposures would have been as pictures.
export class LinkMeter{
  constructor(window_s=2){this.window=window_s;this.rows=[];}
  add(time_s,bytes,objects=0,pictureBytes=0){
    if(this.rows.length&&time_s<this.rows.at(-1)[0])this.rows=[];
    this.rows.push([time_s,bytes,objects,pictureBytes]);
    while(this.rows.length>2&&this.rows[0][0]<time_s-this.window)this.rows.shift();
  }
  // {messages_hz, bytes_per_s, objects, picture_bytes_per_s} or null before two messages.
  read(){
    if(this.rows.length<2)return null;
    const span=this.rows.at(-1)[0]-this.rows[0][0];
    if(!(span>0))return null;
    // The first row opens the span: its bytes belong to the second before it.
    const rows=this.rows.slice(1),sum=index=>rows.reduce((total,row)=>total+row[index],0);
    return {messages_hz:rows.length/span,bytes_per_s:sum(1)/span,objects:sum(2)/rows.length,picture_bytes_per_s:sum(3)/span};
  }
}

// Corrections only (the synchronisation of the twin: prediction and correction). Both ends carry every object on
// from its last message at the velocity it was sent with. The aircraft, which knows where the object really is,
// sends it again only when that guess can no longer stand: it has drifted by more than the tolerance, the object has
// turned, stopped, set off, faded or gone behind traffic, or `refresh_s` have passed. What it no longer follows is
// taken off by number. A message is the same header (version 2, flag 1: start afresh), a count of numbers taken off
// (u16), the objects sent (20 bytes each, as above) and those numbers (u24 each).
//
// A message that never arrives: the messages are numbered, so the other end sees the gap. What it missed mends by
// itself within the refresh (a correction or a new object is said again by then), except a number taken off, which
// is said once: so the other end lets go of an object that has not been said for two refreshes and a little. It may
// also ask the aircraft to start afresh (restart), and has everything right again with the next message.
export const CORRECTIONS_VERSION=2;
export const REFRESH_S=2;
const START_AFRESH=1,REMOVAL_BYTES=3;
// The aircraft's intent (2026-12-12 evening): where its own forecast (solutions/aam/flight_simulation/mission/
// flight_forecast.py, its response model flown ahead under the command in hand, in the wind) puts it over the next
// seconds, so that the operator's map draws the aircraft's path from what crosses the link like everything else.
// Carried by a message (flag 2) when a newer forecast is in hand, at most every `intent_every_s`, as a block after
// the numbers taken off:
//   points u8 | spacing 10 ms u8 | made, ms from the message's time i16 | a building ahead, in 0.1 s u8 (0: none) |
//   height when made 5 cm i16 from the message's height, then each point's north and east 5 cm i16 from the
//   message's position and its height 5 cm i16 from the message's height.
// Every second point of the forecast goes (ten over five seconds): the map draws a smooth curve through them.
export const INTENT_FLAG=2,INTENT_HEADER_BYTES=7,INTENT_POINT_BYTES=6;
const at20=value=>clamp(value*20,-32768,32767);
function encodeIntent(intent,pose){
  const interval=intent.interval_s>0?intent.interval_s:.25,step=Math.max(1,Math.round(.5/interval));
  const points=intent.points.filter((_,index)=>(index+1)%step===0).slice(0,255);
  const bytes=new Uint8Array(INTENT_HEADER_BYTES+INTENT_POINT_BYTES*points.length),view=new DataView(bytes.buffer);
  view.setUint8(0,points.length);view.setUint8(1,clamp(interval*step*100,1,255));
  view.setInt16(2,clamp((intent.time_s-pose.time_s)*1000,-32768,32767),true);
  view.setUint8(4,intent.hazard?clamp(intent.hazard.seconds*10,1,255):0);
  view.setInt16(5,at20((intent.altitude_m??intent.points[0][2])-pose.height_m),true);
  points.forEach(([north,east,altitude],index)=>{
    const at=INTENT_HEADER_BYTES+INTENT_POINT_BYTES*index;
    view.setInt16(at,at20(north-pose.north_m),true);view.setInt16(at+2,at20(east-pose.east_m),true);
    view.setInt16(at+4,at20(altitude-pose.height_m),true);
  });
  return bytes;
}
function decodeIntent(view,start,pose){
  const count=view.getUint8(start),interval_s=view.getUint8(start+1)/100,points=[];
  for(let index=0;index<count;index++){
    const at=start+INTENT_HEADER_BYTES+INTENT_POINT_BYTES*index;
    points.push([pose.north_m+view.getInt16(at,true)/20,pose.east_m+view.getInt16(at+2,true)/20,pose.height_m+view.getInt16(at+4,true)/20,0]);
  }
  const ahead=view.getUint8(start+4);
  return {time_s:pose.time_s+view.getInt16(start+2,true)/1000,interval_s,altitude_m:pose.height_m+view.getInt16(start+5,true)/20,
    points,...(ahead?{hazard:{seconds:ahead/10}}:{})};
}
const turned=(a,b)=>Math.abs(((a-b)%360+540)%360-180);
const carried=(object,time_s)=>{
  const dt=time_s-object.time_s;
  return dt>0?{...object,east_m:object.east_m+object.velocity[0]*dt,up_m:object.up_m+object.velocity[1]*dt,
    south_m:object.south_m+object.velocity[2]*dt,age_s:object.coasting?object.age_s+dt:object.age_s}:object;
};

export class RecognitionSender{
  // tolerance_m: how far the operator's guess may stand from the object across the ground before it is sent again
  // (fliers, which the cameras place less surely, twice that). heading_deg: the turn that sends it again.
  constructor({tolerance_m=.35,heading_deg=8,refresh_s=REFRESH_S,intent_every_s=.25}={}){
    Object.assign(this,{tolerance_m,heading_deg,refresh_s,intent_every_s});
    this.sent=new Map();this.time=-Infinity;this.intentTime=-Infinity;this.intentAt=-Infinity;
    // How many objects were sent for each reason and kind ('drift/1': a person whose guess drifted), for tuning.
    this.reasons={};
  }
  // Why an object the other end has is sent again, or null while its guess stands.
  stale(last,object,time_s){
    if(last.label!==object.label)return 'kind';
    if(time_s-last.time_s>=this.refresh_s)return 'refresh';
    if(last.coasting!==Boolean(object.coasting))return 'unseen';
    if(last.remembered!==Boolean(object.remembered))return 'remembered';
    // Setting off or stopping is said when the speed says so too: a speed hovering at the line between the two
    // would otherwise send the object with every flicker.
    const speed=velocity=>Math.hypot(velocity?.[0]??0,velocity?.[2]??0);
    if(last.moving!==Boolean(object.moving)&&Math.abs(speed(last.velocity)-speed(object.velocity))>.5)return 'moving';
    if((last.heading_deg==null)!==(object.heading_deg==null)||
       last.heading_deg!=null&&turned(last.heading_deg,object.heading_deg)>this.heading_deg)return 'turn';
    // How sure the aircraft is, and whether traffic hides the object, ride along with the other reasons. How much of
    // the object is shown is said when it passes from hidden to faint to plain or back.
    const level=alpha=>alpha<.45?0:alpha<.8?1:2;
    if(level(last.alpha)!==level(object.alpha??1)&&Math.abs(last.alpha-(object.alpha??1))>.2)return 'fade';
    // The guess may stand as far from the object as the object's own kind allows (`tolerance_m` of the object, a
    // bus more than a walker) and as the aircraft itself is unsure of where it is.
    const guess=carried(last,time_s),limit=Math.max(object.tolerance_m??this.tolerance_m*(object.up_m>4?2:1),object.sigma_m??0);
    return Math.hypot(guess.east_m-object.east_m,guess.south_m-object.south_m)>limit||Math.abs(guess.up_m-object.up_m)>limit?'drift':null;
  }
  // The other end missed messages and asks for everything again: the next message starts afresh.
  restart(){this.sent.clear();this.time=-Infinity;this.intentTime=-Infinity;this.intentAt=-Infinity;}
  // The message for this exposure: the pose, the objects whose guess no longer stands, the numbers taken off and,
  // when a newer one is in hand, the aircraft's intent (its forecast).
  pack(sequence,pose,objects,intent=null){
    const afresh=!(pose.time_s>=this.time)||pose.time_s-this.time>5;
    if(afresh){this.sent.clear();this.intentTime=-Infinity;this.intentAt=-Infinity;}
    this.time=pose.time_s;
    const followed=new Set(),updates=[];
    for(const object of objects){
      followed.add(object.id);
      const last=this.sent.get(object.id),why=last?this.stale(last,object,pose.time_s):'new';
      if(!why)continue;
      const reason=why+'/'+object.label;
      this.reasons[reason]=(this.reasons[reason]??0)+1;
      // The velocity the other end carries the object on with is the one it has kept since it was last sent, where
      // that was long enough ago to tell (a second): the tracker's own estimate of a walker is held back while it is
      // unsure, and a guess made with it fell behind three times in a second.
      const dt=last?pose.time_s-last.time_s:0,weight=object.moving&&why!=='new'?Math.min(1,dt/1.2):0;
      updates.push(weight>0?{...object,velocity:[0,1,2].map(axis=>{
        const kept=((axis===0?object.east_m-last.east_m:axis===1?object.up_m-last.up_m:object.south_m-last.south_m))/dt;
        return (object.velocity?.[axis]??0)+weight*(kept-(object.velocity?.[axis]??0));
      })}:object);
    }
    const removed=[...this.sent.keys()].filter(id=>!followed.has(id));
    for(const id of removed)this.sent.delete(id);
    const body=encodeRecognition(sequence,pose,updates);
    const carries=Boolean(intent?.points?.length)&&Number.isFinite(intent.time_s)&&intent.time_s>this.intentTime&&
      pose.time_s-this.intentAt>=this.intent_every_s-1e-6;
    const decoded=decodeRecognition(body),said=carries?encodeIntent(intent,decoded.pose):null;
    if(carries){this.intentTime=intent.time_s;this.intentAt=pose.time_s;}
    const bytes=new Uint8Array(body.byteLength+2+REMOVAL_BYTES*removed.length+(said?.byteLength??0)),view=new DataView(bytes.buffer);
    bytes.set(body.subarray(0,HEADER_BYTES));bytes.set(body.subarray(HEADER_BYTES),HEADER_BYTES+2);
    view.setUint8(0,CORRECTIONS_VERSION);view.setUint8(1,(afresh?START_AFRESH:0)|(said?INTENT_FLAG:0));view.setUint16(HEADER_BYTES,removed.length,true);
    if(said)bytes.set(said,body.byteLength+2+REMOVAL_BYTES*removed.length);
    removed.forEach((id,i)=>{
      const at=body.byteLength+2+REMOVAL_BYTES*i;
      view.setUint8(at,id&255);view.setUint8(at+1,id>>>8&255);view.setUint8(at+2,id>>>16&255);
    });
    // What the other end now holds of each object sent, as it reads it (rounded as the message rounds).
    for(const object of decoded.objects)this.sent.set(object.id,{...object,time_s:pose.time_s});
    return bytes;
  }
}

export class RecognitionReceiver{
  // expire_s: an object not said again for this long is let go (its taking off never arrived).
  constructor({expire_s=2*REFRESH_S+.5}={}){
    this.objects=new Map();this.expire_s=expire_s;
    this.sequence=null;this.time=null;this.lost=0;this.intent=null;
  }
  // Every object held, carried on to `time_s` (between messages, or past one that never arrived).
  at(time_s){return [...this.objects.values()].map(object=>carried(object,time_s));}
  // {sequence, pose, objects, sent, removed, missed, intent}: every object the aircraft follows, carried on to the
  // message's own time, how many messages before this one never arrived, and the aircraft's latest intent.
  read(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(bytes.byteLength<HEADER_BYTES+2||view.getUint8(0)!==CORRECTIONS_VERSION)throw Error('Unknown recognition message');
    const sent=view.getUint16(2,true),removed=view.getUint16(HEADER_BYTES,true),flags=view.getUint8(1);
    const intentAt=HEADER_BYTES+2+OBJECT_BYTES*sent+REMOVAL_BYTES*removed;
    const intentBytes=flags&INTENT_FLAG&&bytes.byteLength>intentAt?INTENT_HEADER_BYTES+INTENT_POINT_BYTES*view.getUint8(intentAt):0;
    if(bytes.byteLength!==intentAt+intentBytes)throw Error('Recognition message cut short');
    const body=new Uint8Array(HEADER_BYTES+OBJECT_BYTES*sent);
    body.set(bytes.subarray(0,HEADER_BYTES));body.set(bytes.subarray(HEADER_BYTES+2,HEADER_BYTES+2+OBJECT_BYTES*sent),HEADER_BYTES);
    body[0]=LINK_VERSION;body[1]=0;
    const {sequence,pose,objects}=decodeRecognition(body),afresh=Boolean(flags&START_AFRESH);
    // A gap in the numbers is messages that never arrived. A flight begun again (its clock back) is not a gap.
    const missed=!afresh&&this.sequence!=null&&pose.time_s>=this.time&&sequence>this.sequence+1?sequence-this.sequence-1:0;
    this.lost+=missed;this.sequence=sequence;this.time=pose.time_s;
    if(afresh){this.objects.clear();this.intent=null;}
    if(intentBytes)this.intent=decodeIntent(view,intentAt,pose);
    for(let i=0;i<removed;i++){
      const at=HEADER_BYTES+2+OBJECT_BYTES*sent+REMOVAL_BYTES*i;
      this.objects.delete(view.getUint8(at)|view.getUint8(at+1)<<8|view.getUint8(at+2)<<16);
    }
    for(const object of objects)this.objects.set(object.id,{...object,time_s:pose.time_s});
    for(const [id,object] of this.objects)if(pose.time_s-object.time_s>this.expire_s)this.objects.delete(id);
    return {sequence,pose,objects:this.at(pose.time_s),sent,removed,missed,intent:this.intent};
  }
}
