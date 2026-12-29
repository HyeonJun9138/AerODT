import {applyBoardingPose,applyAssistance,rail} from './boarding_pose.js';
import {assistanceAt,firstTravellerTime,pilotRun,walkingPilot,PILOT_FIGURE,stairHold,stairTimes,UNFOLD_S} from './boarding_staff.js';
export {STAIR_OPEN_S,stairHold,stairTimes} from './boarding_staff.js';
import {movement,boardingBody,stairCount,pathHeading,turnFromRest} from './boarding_motion.js';
import {castAsset,figureScale,nativeHeight,playClip,walkSeconds,ambientSeconds,FIGURE_LIGHT} from './people_cast.js';
import {partyOf,TravellerProps} from './traveller_kit.js';
import {displayOnly} from './display_only.js';
// Render-only replay of a plan-owned schedule. No crowd simulation or polling.
export const BOARDING_VISIBLE_M = 650;
const TREADS = 5;
const STAIR_WIDTH_M = .52;
const STAIR_FORWARD_OFFSET_M = .111;

// Treads sit at their measured top faces. All parts are opaque instances in
// one primitive, local to the threshold (X outboard, Z up). Only its root
// transform moves while extending. The rail is aft, away from the door swing.
function gangway(C,run,rise,count,side,frame) {
  const depth=run/count,step=rise/count,width=rail.width,half=width/2;
  const metal='#aeb9be', dark='#303c43', trim='#596a74', caution='#dba339', rubber='#232a2c';
  const boxes=[],matrices=C.Matrix4, Point=C.Cartesian3, Matrix=C.Matrix3;
  const basis=C.PerInstanceColorAppearance.VERTEX_FORMAT;
  const part=(x,y,z,geometry,rotation,color,id)=>{
    const transform=matrices.fromRotationTranslation(rotation,new Point(x,y,z));
    boxes.push(new C.GeometryInstance({geometry,modelMatrix:transform,id,
      attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(color))}}));
  };
  const plate=(x,y,z,dx,dy,dz,color,tilt=0,id)=>part(x,y,z,
    C.BoxGeometry.fromDimensions({dimensions:new Point(dx,dy,dz),vertexFormat:basis}),
    Matrix.fromRotationY(tilt),color,id);
  const tube=(x,y,z,x2,z2,r,color)=>{
    const length=Math.hypot(x2-x,z2-z);
    part((x+x2)*.5,y,(z+z2)*.5,new C.CylinderGeometry({length,topRadius:r,bottomRadius:r,
      slices:10,vertexFormat:basis}),Matrix.fromRotationY(Math.atan2(x2-x,z2-z)),color);
  };
  for(let i=0;i<count;i++){
    const x=(i+.5)*depth,z=-i*step;
    plate(x,0,z-.029,depth-.01,width,.044,metal,0,'tread:'+i);
    plate(x-.012,0,z-.006,depth-.052,width-.032,.012,dark);
    plate(x+depth*.5-.019,0,z-.005,.028,width-.01,.011,caution);
    plate(x+depth*.5-.004,0,z-.022,.006,width-.044,.023,trim);
    for(const strip of [-.07,-.01,.05])plate(x+strip,0,z+.0005,.009,width-.065,.002,trim);
  }
  const slope=Math.atan2(rise,run),length=Math.hypot(run,rise);
  for(const sign of [-1,1]){
    const y=sign*(half-.016);
    plate(.5*run,y,-.5*rise-.012,length-.09,.038,.09,trim,slope);
    plate(.5*run,y+sign*.02,-.5*rise-.012,length-.124,.006,.023,metal,slope);
    for(let i=0;i<count;i++){
      const x=(i+.48)*depth,z=-i*step;
      plate(x,y,z-.084,.053,.036,.078,trim);
      plate(x,y+sign*.022,z-.086,.017,.007,.017,metal);
    }
    plate(run-.048,y,-rise+.019,.148,.079,.038,rubber);
    plate(run-.048,y,-rise+.055,.054,.045,.061,metal);
  }
  const aft=-side*(half+rail.standoff);
  for(const x of [.14,run*.5,run-.13]){
    const z=.005-rise*x/run;
    tube(x,aft,z,x,z+.879,.017,metal);
    tube(x,aft,z+.06,x,z+.195,.022,trim);
    tube(x,aft,z+.74,x,z+.807,.021,caution);
  }
  tube(.12,aft,rail.height-rise*.12/run,run-.11,rail.height-rise*(run-.11)/run,.023,dark);
  tube(.14,aft,.468-rise*.14/run,run-.13,.468-rise*(run-.13)/run,.012,metal);
  return displayOnly(new C.Primitive({geometryInstances:boxes,modelMatrix:matrices.clone(frame),asynchronous:false,
    allowPicking:false,appearance:new C.PerInstanceColorAppearance({translucent:false,closed:true})}));
}

// A busy deck opens and shuts its stairs all day, and a stair is 85 parts turned into triangles in the frame in which
// it is first drawn. Folded away it is kept for the next hatch of the same height, as many as are ever drawn at once.
const FOLDED_STAIRS = 8;

export class BoardingSteps {
  // `folded`: the kept stairs of a layer, shape -> primitives.
  constructor(C,scene,folded=null) {this.C=C;this.scene=scene;this.folded=folded;}
  // True when this call built a stair, false when one is needed and it is not the turn for it (`build`).
  update(schedule, deck, shown, unfold=1, build=true) {
    let built;
    if (!shown || !(schedule?.path?.length>=2) || !this.C.BoxGeometry) {
      if (this.primitive) this.primitive.show=false;
      return;
    }
    if (this.schedule!==schedule || this.deck!==deck) {
      const path=schedule.path,entry=schedule.alighting?0:path.length-1;
      const sill=path[entry],foot=path[schedule.alighting?1:entry-1];
      const rise=schedule.path_height_offsets_m?.[entry] ?? schedule.door_height_m;
      const side=Math.sign(schedule.door_side??0);
      const count=stairCount(schedule)??TREADS;
      const key=[...sill.slice(0,2),...foot.slice(0,2),rise,deck,side,count].join(',');
      if (key!==this.key) {
        this.destroy();
        this.count=count;
        if (rise>0 && (sill[0]!==foot[0] || sill[1]!==foot[1])) {
          this.primitive=this.kept(sill,foot,rise,deck,side);
          if (!this.primitive) {
            if (!build) {this.frame=null;return false;}
            this.primitive=this.scene.primitives.add(this.build(sill,foot,rise,deck,side));built=true;
          }
        }
        this.key=key;
      }
      this.schedule=schedule;this.deck=deck;
    }
    if (this.primitive) {
      this.primitive.show=unfold>0;
      if (this.frame) {
        if (unfold!==this.unfold){
          this.unfold=unfold;
          const t=Math.max(0,Math.min(1,unfold)),f=Math.max(.002,t*t*(3-2*t));
          this.C.Matrix4.multiplyByScale(this.frame,new this.C.Cartesian3(f,1,f),this.primitive.modelMatrix);
        }
        return built;
      }
      // From the sill down: a tread shows once the stair has unfolded that far (stepsUnfold).
      const treads=Math.ceil(Math.max(0,Math.min(1,unfold))*TREADS);
      if (this.primitive.ready && treads!==this.treads) {
        for (let i=0;i<TREADS;i++) {
          const attributes=this.primitive.getGeometryInstanceAttributes?.(`tread:${i}`);
          if (attributes) attributes.show=this.C.ShowGeometryInstanceAttribute.toValue(i<treads);
        }
        this.treads=treads;
      }
    }
    return built;
  }
  // A folded stair of this shape, set up at this hatch.
  kept(sill,foot,rise,deck,side) {
    if (this.count===TREADS || !this.folded) return null;
    const {run,frame}=this.place(sill,foot,rise,deck,side);
    this.frame=frame;this.shape=[run,rise,this.count,side].map(value=>value.toFixed(3)).join();
    const stair=this.folded.get(this.shape)?.pop();
    if (stair) this.C.Matrix4.clone(frame,stair.modelMatrix);
    return stair ?? null;
  }
  place(sill,foot,rise,deck,side) {
    const C=this.C,dx=foot[0]-sill[0],dy=foot[1]-sill[1];
    const lonScale=Math.cos(sill[1]*Math.PI/180)*111320;
    const east=dx*lonScale,north=dy*111320,run=Math.hypot(east,north);
    // Set the stair slightly forward of the walking line to clear the
    // undercarriage behind the hatch, keeping the tread beneath the walker.
    const shift=side*(this.count===TREADS ? STAIR_FORWARD_OFFSET_M : rail.offset)/run;
    const lon=sill[0]-north*shift/lonScale,lat=sill[1]+east*shift/111320;
    const orientation=new C.HeadingPitchRoll(Math.atan2(east,north)-Math.PI/2,0,0);
    return {run,dx,dy,lon,lat,orientation,
      frame:this.count===TREADS?null:C.Transforms.headingPitchRollToFixedFrame(C.Cartesian3.fromDegrees(lon,lat,deck+rise),orientation)};
  }
  build(sill,foot,rise,deck,side) {
    const C=this.C,{run,dx,dy,lon,lat,orientation,frame}=this.place(sill,foot,rise,deck,side);
    if(frame){
      this.frame=frame;
      return gangway(C,run,rise,this.count,side,frame);
    }
    const count=TREADS,depth=run/count;
    const color=C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#707f86'));
    const boxes=Array.from({length:count},(_,i)=>{
      const f=(i+.5)/count,height=rise*(1-i/count);
      const position=C.Cartesian3.fromDegrees(lon+dx*f,lat+dy*f,deck+height/2);
      return new C.GeometryInstance({id:`tread:${i}`,modelMatrix:C.Transforms.headingPitchRollToFixedFrame(position,orientation),
        geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(depth+.01,STAIR_WIDTH_M,height),
          vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),attributes:{color,show:new C.ShowGeometryInstanceAttribute(true)}});
    });
    return displayOnly(new C.Primitive({geometryInstances:boxes,asynchronous:false,allowPicking:false,
      appearance:new C.PerInstanceColorAppearance({translucent:false,closed:true})}));
  }
  destroy() {
    if (this.primitive && !this.foldAway()) this.scene.primitives.remove(this.primitive);
    this.primitive=null;this.key=null;this.schedule=null;this.treads=null;this.frame=null;this.unfold=null;
  }
  foldAway() {
    const {folded,primitive}=this;
    if (!folded || !this.frame || [...folded.values()].reduce((sum,kept)=>sum+kept.length,0)>=FOLDED_STAIRS) return false;
    primitive.show=false;
    if (!folded.has(this.shape)) folded.set(this.shape,[]);
    folded.get(this.shape).push(primitive);
    return true;
  }
}

// Use the same stair timings as the crew and the pilot.

export function stepsOpen(schedule,elapsed) {
  if (!schedule?.passenger_routes?.length || schedule.walk_visible===false) return false;
  const {open,close}=stairTimes(schedule);
  return elapsed>open && elapsed<close;
}

// How far the stair has folded out of the hatch: out over UNFOLD_S once the stair hand has it, back in before it shuts.
export function stepsUnfold(schedule,elapsed) {
  if (!stepsOpen(schedule,elapsed)) return 0;
  const {open,close}=stairTimes(schedule);
  return Math.max(0,Math.min(1,(elapsed-open)/UNFOLD_S,(close-elapsed)/UNFOLD_S));
}

export function passengerSeated(schedule, i, elapsed, alighting=false) {
  const release=schedule.release_s[i];
  const walk=schedule.passenger_routes?.[i]?.walk_s ?? schedule.walk_s;
  return alighting ? elapsed<release : elapsed>=release+walk+schedule.enter_s;
}

// The canonical Y-up character is corrected by Cesium into a +X-forward,
// +Z-up heading frame. Keep stride length while drawing in arms and head.
export function passageMatrix(C, person, matrix, scale, schedule, height=schedule?.height_m) {
  if (person.pose || !person.posture || !height) return matrix;
  scale.x=1;
  scale.y=passageScale(schedule.walk_width_m,height*.924/2.7,person.posture);
  scale.z=passageScale(schedule.walk_height_m,height,person.posture);
  return C.Matrix4.multiplyByScale(matrix,scale,matrix);
}

function passageScale(target, natural, progress) {
  return target ? 1+progress*(Math.min(1,target/natural)-1) : 1;
}
// Where each person on one schedule is, this far into it. The schedule owns the
// path, the spacing and the walking speed; this only reads them, so a single
// flight's replay and a whole day's decks place people the same way.
export function walkersAt(schedule, elapsed_s) {
  const b = schedule;
  if (!b || !Array.isArray(b.release_s) || !Number.isFinite(elapsed_s)) return null;
  const hold = stairHold(b), shown_s = elapsed_s - hold;
  const passengers = b.release_s.map((release, index) => {
    const elapsed_s = shown_s;
    const raw = elapsed_s - release;
    const elapsed = index===0 ? firstTravellerTime(b,raw) : raw;
    const track = b.passenger_routes?.[index] ?? b;
    const boarded = passengerSeated(b,index,elapsed_s);
    const distance = Math.min(track.distances_m.at(-1), Math.max(0, elapsed * b.walk_mps));
    const outside = !Number.isFinite(b.exterior_limit_m) || (b.alighting ? distance >= b.exterior_limit_m : distance <= b.exterior_limit_m);
    const visible = b.walk_visible!==false && outside && elapsed >= 0 && !boarded;
    // A stand with a lounge: a boarding party stands by its door until each is released and walks out from there;
    // arriving people carry on through it to the stair and down out of sight (the schedule's own times do not move).
    const entry=queueEntry(b,index,track);
    const inLounge = b.lounge && b.walk_visible!==false ? loungeAt(b, index, elapsed, track, elapsed_s, entry) : null;
    if (inLounge?.hidden) return {index,seat_index:track.seat_index??index,elapsed,visible:false,boarded:false,walk_s:track.walk_s,posture:0};
    if (inLounge) return {index,seat_index:track.seat_index??index,elapsed,visible:true,boarded:false,walk_s:track.walk_s,posture:0,
      height_scale:1,width_scale:1,altitude_m:undefined,...inLounge};
    const lead=entry?.length??0;
    const pose=track!==b && movement(b,track,elapsed,entry?.heading);
    if (pose) return {index,seat_index:track.seat_index??index,elapsed,visible,boarded,walk_s:track.walk_s,stride_m:lead+pose.pose.distance,...pose};
    let segment = 1;
    while (segment < track.distances_m.length - 1 && track.distances_m[segment] < distance) segment++;
    const a = track.path[segment - 1], z = track.path[segment];
    const span = track.distances_m[segment] - track.distances_m[segment - 1];
    const f = span > 0 ? (distance - track.distances_m[segment - 1]) / span : 0;
    const heading = pathHeading(track.path,track.distances_m,distance,b.walk_mps,entry?.heading);
    const inside = b.alighting ? track.sill_distance_m-distance : distance-track.sill_distance_m;
    let posture = Number.isFinite(inside) ? Math.min(1,Math.max(0,1+inside)) : 0;
    const offsets=track.path_height_offsets_m,altitudes=track.path_altitudes_m;
    const smoothHeight=offsets?offsets[segment-1]+(offsets[segment]-offsets[segment-1])*f:0;
    let height=smoothHeight;
    if (track!==b && inside<0) {
      const idx=b.alighting?0:b.path.length-1,adjacent=b.alighting?1:idx-1;
      const rise=b.path_height_offsets_m?.[idx],run=Math.abs(b.distances_m[idx]-b.distances_m[adjacent]);
      if (rise>0 && -inside<run) {
        height=rise*(1-Math.floor(-inside/run*TREADS)/TREADS);
        // Finish ducking on the upper tread, where the feet have reached sill height.
        posture=Math.min(1,posture/Math.max(.1,1-run/TREADS));
      }
    }
    return {index,seat_index:track.seat_index??index,elapsed,visible,boarded,walk_s:track.walk_s,walking:elapsed < track.walk_s,stride_m:lead+distance,
      posture,height_scale:passageScale(b.walk_height_m,b.height_m,posture),
      width_scale:passageScale(b.walk_width_m,b.height_m*.924/2.7,posture),
      longitude:a[0]+(z[0]-a[0])*f, latitude:a[1]+(z[1]-a[1])*f, heading,
      height_offset_m:height,
      altitude_m:altitudes?altitudes[segment-1]+(altitudes[segment]-altitudes[segment-1])*f+(height-smoothHeight):undefined};
  });
  const pilot=walkingPilot(b,shown_s,along);
  return {passengers,pilot,elapsed_s, boarded:passengers.filter(p=>p.boarded).length, total:b.count,
    schedule:b, active:inWindow(b,elapsed_s)};
}

function inWindow(b,elapsed) {
  // Departure starts at the first lift. Arrival ends after the lounge has emptied.
  const linger=b.lounge&&b.alighting?(Number(b.lounge.duration_s)||0)+1:0;
  return elapsed < b.duration_s+linger+stairHold(b) && elapsed>=gatherFrom(b);
}

const EARTH_M=111320;
const metres=(a,b)=>Math.hypot((b[0]-a[0])*EARTH_M*Math.cos(a[1]*Math.PI/180),(b[1]-a[1])*EARTH_M);
const bearing=(a,b)=>Math.atan2((b[0]-a[0])*Math.cos(a[1]*Math.PI/180),b[1]-a[1])*180/Math.PI;

export function gatherFrom(b) {
  const gather=!b?.alighting && b?.lounge?.gather;
  return Array.isArray(gather) && gather.length ? Math.min(0,...gather.map(g=>Number(g.appear_s)||0)) : 0;
}

const approach = new WeakMap();
function queueEntry(b,index,track) {
  if (b.alighting || !b.lounge?.queue?.length || b.walk_visible===false) return;
  const spot=b.lounge.queue[index%b.lounge.queue.length],start=track.path[0];
  if (!spot) return;
  const known=approach.get(spot);
  if (known?.start===start) return known;
  const length=metres(spot,start);
  const entry={spot,start,length,heading:length>.001 ? bearing(spot,start) : Number(b.lounge.queue_bearing_deg)||0};
  approach.set(spot,entry);
  return entry;
}

// Along a path of [lon, lat] points with distances, `along` metres from its start.
function along(path,marks,metresAlong,mps,startFace,endFace) {
  let segment=1;
  while (segment < marks.length-1 && marks[segment] < metresAlong) segment++;
  const a=path[segment-1],z=path[segment],span=marks[segment]-marks[segment-1];
  const f=span>0?Math.max(0,Math.min(1,(metresAlong-marks[segment-1])/span)):0;
  return {longitude:a[0]+(z[0]-a[0])*f,latitude:a[1]+(z[1]-a[1])*f,heading:pathHeading(path,marks,metresAlong,mps,startFace,endFace),segment,f};
}

// A car-load rides together, then files through the same lift door at the
// spacing supplied by the plan. Keep the riders apart until the threshold.
const ease=t=>(t=Math.min(1,Math.max(0,t)),t*t*(3-2*t));
const LIFT_EXIT_S=3;
export function liftOpening(b,time) {
  const lounge=b?.lounge;
  if(!lounge?.lift || !Number.isFinite(time))return 0;
  let opening=0;
  if(!b.alighting && time<0){
    for(const entry of lounge.gather??[]){
      const since=time-entry.appear_s-LIFT_EXIT_S;
      if(since<-.65 || since>4)continue;
      const clear=entry.distances_m[1]/b.walk_mps+1.05;
      opening=Math.max(opening,Math.min(ease((since+.65)/.65),ease((clear-since)/.65)));
    }
  } else if(b.alighting && lounge.lift_path) {
    const marks=lounge.lift_path.distances_m;
    for(let i=0;i<b.release_s.length;i++){
      if(lounge.down?.[i]!=='lift')continue;
      const since=time-stairHold(b)-b.release_s[i]-(b.passenger_routes?.[i]?.walk_s??b.walk_s);
      const before=marks.at(-2)/b.walk_mps, inside=marks.at(-1)/b.walk_mps;
      opening=Math.max(opening,Math.min(ease((since-before+1.45)/.7),ease((inside+.65-since)/.55)));
    }
  }
  return opening;
}

// Only active openings need a world position. The layout has a single
// lift per lounge. Match its car to the nearby building at the same level.
export function movingLift(C,schedule,time,deck) {
  const opening=liftOpening(schedule,time);
  if(!opening)return null;
  const [lon,lat]=schedule.lounge.lift.inside;
  return {opening,position:C.Cartesian3.fromDegrees(lon,lat,deck)};
}

function ridingLift(lounge,index,time) {
  const group=lounge.gather, entry=group[index];
  const drop=lounge.height_offsets_m?.at(-1);
  if(!lounge.lift || !(drop<0))return null;
  let first=index;
  while(first>0 && group[first].appear_s-group[first-1].appear_s<2)first--;
  const age=time-group[first].appear_s;
  if(age<0)return {hidden:true};
  const heading=bearing(lounge.lift.inside,lounge.lift.door);
  const angle=heading*Math.PI/180;
  const offset=index===first?0:index===first+1?.44:-.44;
  const start=entry.path[0], since=time-entry.appear_s-LIFT_EXIT_S;
  const dx=offset*Math.cos(angle),dy=-offset*Math.sin(angle);
  const shift=1-ease(since/.85);
  const longitude=dx*shift/(EARTH_M*Math.cos(start[1]*Math.PI/180)),latitude=dy*shift/EARTH_M;
  if(since<0)return {longitude:start[0]+longitude,latitude:start[1]+latitude,heading,
    height_offset_m:drop*(1-ease(age/2.5)),walking:false,waiting:true,stride_s:0};
  return {since,longitude,latitude};
}

// Where somebody is inside a stand's lounge, or null when they are out on the deck (or not there at all); {hidden}
// when they are not yet up from the floor below.
function loungeAt(b, index, elapsed, track, elapsed_s, entry) {
  const lounge=b.lounge, speed=b.walk_mps;
  if (!b.alighting) {
    const start=track.path[0], queueFace=Number(lounge.queue_bearing_deg)||0;
    // Up in the lift: out of its doors and round to a place in the queue.
    const gather=lounge.gather?.[index];
    if (gather && elapsed_s<0 && elapsed_s<gather.appear_s+LIFT_EXIT_S+gather.distances_m.at(-1)/speed) {
      const ride=ridingLift(lounge,index,elapsed_s);
      if(ride?.waiting || ride?.hidden)return ride;
      const since=ride?.since??(elapsed_s-Number(gather.appear_s));
      if (since < 0) return {hidden:true};
      const total=gather.distances_m.at(-1);
      const metresAlong=since*speed;
      if (metresAlong < total) {
        const at=along(gather.path,gather.distances_m,metresAlong,speed,undefined,queueFace);
        return {longitude:at.longitude+(ride?.longitude??0),latitude:at.latitude+(ride?.latitude??0),heading:at.heading,height_offset_m:0,
          walking:true,waiting:false,stride_s:since,stride_m:metresAlong,stop_m:total-metresAlong};
      }
    }
    if (!entry || elapsed>=0) return null;
    const {spot,length,heading}=entry, lead=length/speed;
    if (elapsed < -lead) return {longitude:spot[0],latitude:spot[1],heading:queueFace,
      height_offset_m:0,walking:false,waiting:true,stride_s:0};
    const f=(elapsed+lead)/lead;
    return {longitude:spot[0]+(start[0]-spot[0])*f,latitude:spot[1]+(start[1]-spot[1])*f,
      heading:turnFromRest(queueFace,heading,elapsed+lead,lead),
      height_offset_m:0,walking:true,waiting:false,stride_s:elapsed+lead,stride_m:length*f};
  }
  if (elapsed < track.walk_s) return null;
  // Keep the deck distance through both exits, including variable-rate stairs
  // where elapsed * speed is not the distance that was actually walked.
  const lift=lounge.down?.[index]==='lift' && lounge.lift_path;
  const {path,distances_m:marks,height_offsets_m:heights=[]}=lift||lounge;
  if (!path) return null;
  const walked=(elapsed-track.walk_s)*speed, total=marks.at(-1);
  const face=lift?bearing(lounge.lift.inside,lounge.lift.door):undefined;
  if (walked>=total) {
    if (!lift || walked>=total+speed*(Number(lounge.lift.close_s)||0)) return null;
    const descent=ease(((walked-total)/speed-.65)/Math.max(.1,lounge.lift.close_s-.65));
    return {longitude:path.at(-1)[0],latitude:path.at(-1)[1],heading:face,
      height_offset_m:(lounge.height_offsets_m?.at(-1)??0)*descent,walking:false,waiting:true,stride_s:0};
  }
  const startFace=bearing(track.path.at(-2),track.path.at(-1));
  const {longitude,latitude,heading,segment,f}=along(path,marks,walked,speed,startFace,face);
  return {longitude,latitude,heading,
    height_offset_m:(heights[segment-1]??0)+((heights[segment]??0)-(heights[segment-1]??0))*f,
    walking:true,waiting:false,stride_s:elapsed,stride_m:track.distances_m.at(-1)+walked,stop_m:total-walked};
}

// The stair hand at this stand (2026-11-25): out of the lounge to beside the foot of the stair as the schedule starts -
// getting off, from where they were already waiting a few metres short of it (crew.wait_m), having come out as the
// aircraft taxied in (negative times) - there while people get on or off (facing the hatch), and back into the lounge
// once the stair is folded. The day's crew rows (ground_crew.py stair_segments) use the same times.
export function crewAt(schedule, elapsed_s) {
  const crew=schedule?.crew;
  if (!crew?.path?.length || !Number.isFinite(elapsed_s)) return null;
  const mps=Number(crew.walk_mps)||1.4,total=crew.distances_m.at(-1);
  const from=schedule.alighting?Math.max(0,Number(crew.wait_m)||0):0,walk=(total-from)/mps;
  const post=crew.path.at(-1), face=bearing(post,crew.face??post);
  if (elapsed_s<0) {
    // Ease into and out of the six-second pause while the aircraft taxis in.
    if (!schedule.alighting || !(from>0)) return null;
    const lead=from/mps+6,t=elapsed_s+lead;
    if (t<0) return null;
    if (t<from/mps) return {...along(crew.path,crew.distances_m,t*mps,mps),walking:true,action:'walk',stride_s:t,stride_m:t*mps};
    const at=along(crew.path,crew.distances_m,from,mps);
    const wait=bearing([at.longitude,at.latitude],crew.face??post);
    const heading=turnFromRest(at.heading,wait,Math.min(elapsed_s+6,-elapsed_s),3);
    return {...at,heading,walking:false,action:'idle',stride_s:0};
  }
  const releases=schedule.release_s??[],last=releases.length-1;
  const routes=schedule.passenger_routes,{close}=stairTimes(schedule);
  // Done when the stair is folded (and, getting off, the last one is past its foot).
  const done=Math.max(walk,schedule.alighting
    ? Math.max(close,schedule.boarding_motion && schedule.door_clear_s ||
      (releases[last]??0)+stairHold(schedule)+((routes?.[last]?.sill_distance_m??0)+4)/(Number(schedule.walk_mps)||1.15))
    : Math.max(walk+.5,close));
  if (elapsed_s < walk) {
    const at=along(crew.path,crew.distances_m,from+elapsed_s*mps,mps,undefined,face);
    return {...at,walking:true,action:'walk',stride_s:elapsed_s,stride_m:elapsed_s*mps};
  }
  if (elapsed_s < done) {
    return {longitude:post[0],latitude:post[1],heading:face,walking:false,
      action:'idle',assist:assistanceAt(schedule,elapsed_s),stride_s:0};
  }
  const back=elapsed_s-done;
  if (back >= total/mps) return null;
  const at=along(crew.path,crew.distances_m,total-back*mps,mps,undefined,face-180);
  return {...at,heading:(at.heading+180)%360,walking:true,action:'walk',stride_s:back,stride_m:back*mps};
}

// Seat occupancy, door angle and the cruise label need no gait evaluation.
export function boardingWindow(plan, seconds) {
  if (!Number.isFinite(seconds)) return null;
  const charge=plan?.legs?.find(leg=>leg.stage==='charge');
  const arriving=plan?.alighting && charge && seconds>=charge.start_s;
  const b=arriving ? plan.alighting : plan?.boarding;
  if (!Array.isArray(b?.release_s)) return null;
  const elapsed_s=seconds-(arriving ? charge.start_s : 0);
  return {schedule:b,elapsed_s,active:inWindow(b,elapsed_s),phase:arriving?'alighting':'boarding'};
}

export function boardingAt(plan, seconds) {
  const leg=boardingWindow(plan,seconds);
  return leg && {...walkersAt(leg.schedule,leg.elapsed_s),phase:leg.phase};
}

export class PassengerBoardingLayer {
  constructor(C, scene, plan, assets, warning=()=>{}, {steps=true,role='passenger'}={}) {
    this.C=C; this.scene=scene; this.plan=plan; this.assets=assets; this.warning=warning; this.role=role;
    this.models=scene.primitives.add(new C.PrimitiveCollection());
    this.slots=[]; this.disposed=false; this.loading=false; this.failed=false;
    this.schedule=null;
    this.time=0; this.height=plan.legs[0].path[0][2]+.03;
    const p=(plan.boarding ?? plan.alighting).path[0];
    this.anchor=C.Cartesian3.fromDegrees(p[0],p[1],this.height);
    this.scratch=new C.Cartesian3();
    this.scale=new C.Cartesian3();
    this.steps=steps?new BoardingSteps(C,scene):null;
    // What they carry and who travels together (traveller_kit.js): the same people get on and get off.
    this.props=role==='passenger'?new TravellerProps(C,scene):null;
  }
  party(count) {
    const kinds=Boolean(this.props?.items?.size);
    if (!this.partyCache || this.partyCache.length!==count || this.partyCache.kinds!==kinds) {
      this.partyCache=partyOf(String(this.plan?.vehicle?.id??'flight'),count,this.props?.kinds);this.partyCache.kinds=kinds;
    }
    return this.partyCache;
  }
  matrix(person, result) {
    const C=this.C;
    const z=Number.isFinite(person.altitude_m)?person.altitude_m+.03:this.height+(person.height_offset_m??0);
    // The deck overlay offset is for pavement markings only. On the steps
    // feet and hands use the actual model-space contact planes.
    C.Cartesian3.fromDegrees(person.longitude,person.latitude,z-.03*(person.pose?.weight??0),undefined,this.scratch);
    // Kenney character faces glTF +Z. ForwardAxis.Z maps it to the heading frame.
    const matrix=C.Transforms.headingPitchRollToFixedFrame(this.scratch,
      new C.HeadingPitchRoll(C.Math.toRadians(person.heading-90),0,0),undefined,undefined,result);
    return passageMatrix(C,person,matrix,this.scale,this.schedule);
  }
  async loadStaff(role) {
    const pilot=role==='pilot',loading=role+'Loading';
    if(this[role] || this[loading] || this.role!=='passenger' || this.disposed)return;
    if(pilot?!pilotRun(this.schedule):!this.schedule?.crew)return;
    const figure=pilot?this.assets(PILOT_FIGURE):castAsset(this.assets,'crew',0,'kenney_blocky_person_q');
    if(!figure?.uri)return;
    this[loading]=true;
    try {
      const scale=pilot?1:figureScale(figure,1.75,3);
      const model=await this.C.Model.fromGltfAsync({url:figure.uri,show:false,modelMatrix:this.C.Transforms.eastNorthUpToFixedFrame(this.anchor),
        scale,minimumPixelSize:0,maximumScale:scale,incrementallyLoadTextures:false,...FIGURE_LIGHT,forwardAxis:this.C.Axis.Z,upAxis:this.C.Axis.Y,
        id:{aerodtGroundCrew:{vehicle:this.plan.vehicle.id,role}}});
      if(this.disposed){model.destroy();return;}
      this[role]={model:this.models.add(model),figure:figure.asset_id,index:pilot?98:99,elapsed:0,matrix:new this.C.Matrix4()};
      this.scene.requestRender?.();
    } catch {this[loading]='failed';return;}
    this[loading]=false;
  }
  async load() {
    if(this.loading || this.slots.length || this.failed || this.disposed)return;
    const b=this.schedule, asset=this.assets(b.asset_id);
    if(!asset?.uri)return; // Catalogue may still be loading; try on a later frame.
    this.loading=true;
    try {
      // Keep a traveller's figure consistent with the seated mesh inside the aircraft.
      for(let i=0;i<b.count;i++) {
        // Each traveller is a different figure of the cast (people_cast.js); the schedule's own body if there is none.
        const role=this.role==='passenger'&&this.party(b.count)[i]?.role==='child'?'child':this.role;
        const id=role==='crew'?null:boardingBody(b,i), assigned=id?this.assets(id):null;
        const figure=assigned?.uri?assigned:castAsset(this.assets,role,i,b.asset_id)??asset;
        const scale=assigned?.uri?1:figureScale(figure,b.height_m,i);
        const model=await this.C.Model.fromGltfAsync({url:figure.uri,show:false,
          modelMatrix:this.C.Transforms.eastNorthUpToFixedFrame(this.anchor),
          scale,minimumPixelSize:0,maximumScale:scale,incrementallyLoadTextures:false,...FIGURE_LIGHT,
          forwardAxis:this.C.Axis.Z,upAxis:this.C.Axis.Y,
          id:{aerodtPassenger:{vehicle:this.plan.vehicle.id,index:i+1}}});
        if(this.disposed){model.destroy();return;}
        const slot={model:this.models.add(model),figure:figure.asset_id,native:nativeHeight(figure),index:i,elapsed:0,animated:false,matrix:new this.C.Matrix4()};
        this.slots.push(slot);
        this.scene.requestRender?.();
      }
    } catch {this.failed=true;this.warning('탑승객 모델을 불러오지 못했습니다. 탑승 시간표는 유지합니다.');}
    finally {this.loading=false;}
  }
  update(seconds, shown=true) {
    if(this.disposed)return;
    this.time=seconds;
    const section=boardingWindow(this.plan,seconds);
    if(section && section.schedule!==this.schedule) {
      this.schedule=section.schedule;
      const leg=section.phase==='alighting' ? this.plan.legs.find(l=>l.stage==='charge') : this.plan.legs[0];
      this.height=leg.path[0][2]+.03;
      const p=this.schedule.path[0];
      this.C.Cartesian3.fromDegrees(p[0],p[1],this.height,undefined,this.anchor);
    }
    const near=this.C.Cartesian3.distance(this.scene.camera.positionWC,this.anchor)<BOARDING_VISIBLE_M;
    const active=shown && section?.active && near;
    const state=active ? walkersAt(section.schedule,section.elapsed_s) : null;
    this.lift=active?movingLift(this.C,this.schedule,state.elapsed_s,this.height):null;
    this.steps?.update(this.schedule,this.height-.03,active && stepsOpen(this.schedule,state.elapsed_s),
      active?stepsUnfold(this.schedule,state.elapsed_s):0);
    if(active && state.schedule.walk_visible!==false){void this.load();void this.loadStaff('crew');void this.loadStaff('pilot');}
    // The stair hand who sets the stair and sees them on or off; before an arrival's getting off, out of the lounge
    // to wait a few metres short of the stair while the aircraft taxis in.
    const charge=this.plan?.legs?.find(l=>l.stage==='charge'),arriving=this.plan?.alighting;
    let early=null;
    if(shown && this.role==='passenger' && arriving?.crew && charge && seconds<charge.start_s){
      const deck=charge.path[0],place=this.C.Cartesian3.fromDegrees(deck[0],deck[1],deck[2]);
      if(this.C.Cartesian3.distance(this.scene.camera.positionWC,place)<BOARDING_VISIBLE_M){
        early=crewAt(arriving,seconds-charge.start_s);
        if(early){early={...early,altitude_m:deck[2]};if(!this.crew){this.schedule??=arriving;void this.loadStaff('crew');}}
      }
    }
    if(this.crew){
      const at=early ?? (active && this.role==='passenger' ? crewAt(this.schedule,state.elapsed_s) : null);
      this.crew.model.show=Boolean(at);
      if(at){
        this.crew.elapsed=at.stride_s;
        this.crew.model.modelMatrix=this.matrix({...at,height_offset_m:0},this.crew.matrix);
        playClip(this.C,this.crew,at.walking?'walk':'idle',
          at.walking?walkSeconds(this.crew,at,at.stride_s*((this.schedule?.crew?.walk_mps||1.4)/1.15)):ambientSeconds(7));
      }
      applyAssistance(this.C,this.crew,at?.assist);
    }
    if(this.pilot) {
      const pilot=state?.pilot,slot=this.pilot;
      slot.model.show=Boolean(pilot);
      if(pilot) {
        slot.model.modelMatrix=this.matrix(pilot,slot.matrix);
        applyBoardingPose(this.C,slot,pilot);
        if(!slot.rig?.active)playClip(this.C,slot,'walk',walkSeconds(slot,pilot,pilot.elapsed));
      }
    }
    const party=this.props&&this.schedule?this.party(this.schedule.count):null;
    this.props?.begin();
    for(const slot of this.slots) {
      const person=state?.passengers[slot.index];
      slot.model.show=Boolean(active && person?.visible);
      if(!slot.model.show)continue;
      slot.elapsed=person.stride_s??Math.min(person.elapsed,person.walk_s);
      slot.model.modelMatrix=this.matrix(person,slot.matrix);
      applyBoardingPose(this.C,slot,person);
      if(!slot.rig?.active) playClip(this.C,slot,person.waiting?'idle':'walk',person.waiting?ambientSeconds(slot.index):walkSeconds(slot,person,Math.max(0,slot.elapsed)));
      if(party?.[slot.index] && !(person.pose?.weight>0))this.props.dress(`${slot.index}`,slot.model.modelMatrix,party[slot.index],
        {walking:!person.waiting,height:slot.native*(slot.model.scale||1),carrier:slot,person,stride_s:Math.max(0,slot.elapsed),play:(s,c,t)=>playClip(this.C,s,c,t)});
    }
    this.props?.end();
    if(state) state.phase=section.phase;
    return state;
  }
  destroy() {
    this.disposed=true;
    this.steps?.destroy();
    this.props?.destroy();
    this.scene.primitives.remove(this.models);
    this.slots=[];
  }
}
