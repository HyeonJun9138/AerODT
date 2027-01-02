// People getting on and off, across a whole scheduled day.
//
// The single-flight replay draws one aircraft's boarding from the plan it is
// replaying. A day has a hundred aircraft and eighteen decks, so this works the
// other way round: the server says who is walking right now, and the display
// spends a fixed budget of models on the walks the camera can actually see.
//
// Nothing here decides when anybody boards. The schedule is the plan's, the
// clock is the day's, and the only judgement made here is which walks are worth
// drawing — nearest first, and never more people than the budget allows.
import {cabinAt} from './cabin_passengers.js';
import {boardingBody,pathHeading} from './boarding_motion.js';
import {GRIP_UP_M} from './charging_cables.js';
import {LOUNGE_AGENT,agentPlace,restingAt} from './lounge_rest.js';
import {facePilot,guidePose,watchGuide} from './stand_guidance.js';
import {SkidCarrier,carrierOnDuty} from './skid_carrier.js';
import {assistanceAt,PILOT_FIGURE} from './boarding_staff.js';
import {applyAssistance,clearAssistance,applyBoardingPose,releasePose,luggageHand} from './boarding_pose.js';
import {walkersAt,movingLift,passageMatrix,BoardingSteps,stepsOpen,stepsUnfold,crewAt,stairHold} from './passenger_boarding.js';
import {castAsset,nativeHeight,figureScale,playClip,walkSeconds,sampleInteractionClip,ambientSeconds,FIGURE_LIGHT} from './people_cast.js';
import {carryPlacement,partyOf,TravellerProps} from './traveller_kit.js';
import {stageAirframe} from './parallel_shader_compile.js';

// How near a deck has to be before its people are worth drawing at all, and how
// many bodies may be on screen across every deck put together. A person is a
// small mesh, but a hundred of them on eighteen decks is a hundred draw calls
// for figures a few pixels tall.
export const PASSENGER_VISIBLE_M = 900;
const bodyRole=item=>item.figure===PILOT_FIGURE?'pilot':item.figure===LOUNGE_AGENT?'staff':
  item.crew?'crew':!item.figure&&item.party?.role==='child'?'child':'passenger';
/**
 * Which body each person is drawn as: `walking` nearest first, as many as there are bodies. A person keeps the body
 * they had last frame (`held`, owner -> slot, kept up to date here), so nobody turns into somebody else as the people
 * around them move. Keep uniforms and children in their own roles, even
 * while the next batch of models is loading. Returns Map(slot -> item).
 */
export function assignBodies(slots, walking, held=new Map()) {
  const given = new Map(), taken = new Set();
  const available=new Map();
  for(const slot of slots)available.set(slot.role,(available.get(slot.role)??0)+1);
  const waiting = [];
  for (const item of walking) {
    const want=bodyRole(item), remaining=available.get(want);
    if(!remaining)continue;
    available.set(want,remaining-1);
    const slot = item.owner === undefined ? undefined : held.get(item.owner);
    const fits = slot && !taken.has(slot) && slot.role===want;
    if (fits) {given.set(slot, item); taken.add(slot);} else waiting.push(item);
  }
  // Free bodies: those nobody holds first, so a body held by somebody out of view just now is lent last (and they
  // usually get it back when they come into view again).
  const heldBy = new Map([...held].map(([owner, slot]) => [slot, owner]));
  const free = slots.filter(slot => !taken.has(slot)).sort((a, b) => (heldBy.has(a) ? 1 : 0) - (heldBy.has(b) ? 1 : 0));
  for (const item of waiting) {
    const want = bodyRole(item);
    const slot = (item.figure ? free.find(s=>s.role===want&&s.figure===item.figure) : null) ?? free.find(s => s.role === want);
    if (!slot) continue;
    free.splice(free.indexOf(slot), 1);
    given.set(slot, item);
  }
  for (const [slot, item] of given) if (item.owner !== undefined) {
    const before = heldBy.get(slot);
    if (before !== undefined && before !== item.owner) held.delete(before);
    held.set(item.owner, slot);
  }
  if (held.size > 512) for (const owner of [...held.keys()].slice(0, held.size - 512)) held.delete(owner);
  return given;
}

export const PASSENGER_BUDGET = 44;          // (from 36: each stand's three crew now wait in its lounge, 2026-11-25)
export const CREW_BODIES = 12;
// Gate agents: at the stands nearest the camera, and only where the pool is large enough to spare the bodies.
export const AGENT_BODIES = 2;
const AGENT_FROM_BUDGET = 36, AGENT_VISIBLE_M = 160;
const CHILD_BODIES = 4;
// Budget one pair of new glTFs per visible update. Cached files can resolve
// in the same microtask turn, leaving all their GPU work for one frame.
const BODIES_PER_UPDATE = 2;
// How long a stair that is already open takes to fold out when its deck comes into view.
const STAIR_ARRIVAL_MS = 240;
export const REFRESH_MS = 1500;
// Legacy responses without an absolute timestamp use bounded carry-forward.
// Timestamped responses use the same display clock as the aircraft instead.
// A legacy walk is carried forward at the speed the day is running,
// but never further than a refresh and a half is worth. If an answer is late,
// the people slow to a stop and pick up where the day actually is rather than
// running ahead of it and being snapped back - a walker who stops for a moment
// reads as a walker; one who jumps backwards reads as a broken screen.
const CARRY_LIMIT = REFRESH_MS * 1.5 / 1000;
// One answer is twelve seconds of the day at 8x, so a walk or a crew member's next job is often first heard of some
// seconds after it began. Rather than jump there, it is drawn from its beginning and catches up, at 1.6 times the pace,
// within the time it has (2026-11-25, user: "이상한 방향으로 가기도 하고, 멈춰있기도"). A page opened mid-walk is not
// held back: only what began since the last answer is.
export const CATCH_UP_S = 20;
// Each stand's crew, in the order of the places in its lounge (crew_stations, ground_crew.py).
export const CREW_ROLES = ['stair', 'marshaller', 'charger'];
export const CATCH_UP_RATE = 0.6;

const bearingOf=(a,b)=>Math.atan2((b[0]-a[0])*Math.cos(a[1]*Math.PI/180),b[1]-a[1])*180/Math.PI;
const open=s=>s.t1===null||s.t1===undefined;
const clamp01=value=>Math.max(0,Math.min(1,value));
const ease=value=>{const t=clamp01(value);return t*t*(3-2*t);};
const atSpot=(p,q)=>Math.abs(p[0]-q[0])<1e-7 && Math.abs(p[1]-q[1])<1e-7;
const walks=s=>s && !open(s) && s.path.length>1 && s.d?.at(-1)>0;
const connected=(a,b)=>a && b && Math.abs(a.t1-b.t0)<1e-4 && atSpot(a.path.at(-1),b.path[0]);

/**
 * Where a member of a stand's crew is at day time `t` on their timeline (ground_crew.py): walking along a segment's
 * path, standing at the job, or off duty at the indoor starting position.
 */
export function crewPlace(row, t) {
  const segments=Array.isArray(row?.segments)?row.segments:[];
  const spot={longitude:row.spot[0],latitude:row.spot[1],heading:Number(row.heading)||0,walking:false,action:'standby',stride_s:0,cable:false};
  let current=null,before=null,next=null,lead=0;
  for(let j=0;j<segments.length;j++){
    const s=segments[j];
    if(t>=s.t0 && (open(s)||t<s.t1)){current=s;next=segments[j+1];break;}
    if(!open(s) && s.t1<=t){
      lead=walks(s) && connected(s,segments[j+1]) ? lead+s.d.at(-1) : 0;
      before=s;
    }
  }
  const still=(s,p,heading)=>({longitude:p[0],latitude:p[1],heading,walking:false,action:s.action,stride_s:0,cable:false});
  if(!current){
    if(!before || t<segments[0]?.t0)return spot;
    const p=before.path.at(-1),q=before.path.at(-2);
    if(atSpot(p,row.spot))return spot;     // back in their place
    return still(before,p,before.heading ?? (q?bearingOf(q,p):spot.heading));
  }
  const length=current.d?.at(-1)??0;
  if(current.path.length<2 || !(length>0) || open(current))
    return still(current,current.path[0],current.heading ?? spot.heading);
  const at=length*Math.max(0,Math.min(1,(t-current.t0)/(current.t1-current.t0)));
  let i=1;
  while(i<current.d.length-1 && current.d[i]<at)i++;
  const a=current.path[i-1],b=current.path[i],span=current.d[i]-current.d[i-1],f=span>0?(at-current.d[i-1])/span:0;
  // Keep one cadence through joined legs. Meet the specified work pose
  // exactly at the job boundary (including when holding the charge plug).
  const startFace=before && atSpot(before.path.at(-1),current.path[0]) && (lead>0 || !atSpot(current.path[0],row.spot))
    ? (walks(before)?bearingOf(before.path.at(-2),before.path.at(-1)):before.heading??spot.heading)
    : spot.heading;
  const endFace=connected(current,next) ? (walks(next)?undefined:next.heading??spot.heading)
    : atSpot(current.path.at(-1),row.spot) ? spot.heading : current.heading;
  const heading=pathHeading(current.path,current.d,at,length/(current.t1-current.t0),startFace,endFace);
  return {longitude:a[0]+(b[0]-a[0])*f,latitude:a[1]+(b[1]-a[1])*f,heading,walking:true,
    action:current.action,stride_s:t-current.t0,stride_m:lead+at,cable:Boolean(current.cable)};
}

// A job owns its cable even in the gap when the worker is back in the lounge.
export function cableHandling(row,t,deck) {
  const walk=row.segments?.find(s=>s.action==='walk'), plug=row.segments?.find(s=>s.action==='plug');
  const unplug=row.segments?.find(s=>s.action==='unplug'), stow=row.segments?.find(s=>s.action==='stow');
  if(row.segments && (!walk || !plug))return null;
  let action=row.action, progress=0;
  if(walk){
    if(t<walk.t0 || (stow && t>=stow.t1))action='stowed';
    else if(t<plug.t0){action='walk';progress=t-walk.t0;}
    else if(t<plug.t1){action='plug';progress=(t-plug.t0)/(plug.t1-plug.t0);}
    else if(!unplug || t<unplug.t0)action='connected';
    else if(t<unplug.t1){action='unplug';progress=(t-unplug.t0)/(unplug.t1-unplug.t0);}
    else if(stow){action='stow';progress=stow.t1-t;}
    else action='stowed';
  }else{
    // Older answers describe just the current action with elapsed time.
    const elapsed=Number(row.elapsed_s)+t, duration=Number(row.walk_s)||1;
    progress=action==='walk'?elapsed:action==='stow'?duration-elapsed:elapsed/duration;
    if(!['walk','stow','plug','unplug'].includes(action))
      action=row.state==='charging' || (action==='return' && row.state==='complete')?'connected':'stowed';
  }
  const insert=action==='connected'?1:action==='plug'?ease(progress):action==='unplug'?1-ease(progress):0;
  const extension=action==='stowed'?0:['walk','stow'].includes(action)?ease(progress/.65):1;
  let laid;
  if(walk && extension>0){
    // Leave the cable where it was paid out. Its floor bends stay there when the worker lets go.
    const fraction=stow && t>=stow.t0?1-clamp01((t-stow.t0)/Math.max(.01,stow.t1-stow.t0)):clamp01((t-walk.t0)/Math.max(.01,walk.t1-walk.t0));
    const distance=fraction*walk.d.at(-1);
    laid=[walk.path[0]];
    for(let i=1;i<walk.path.length;i++){
      const a=walk.path[i-1],b=walk.path[i];
      if(walk.d[i]<=distance){laid.push(b);continue;}
      const f=(distance-walk.d[i-1])/(walk.d[i]-walk.d[i-1]);
      laid.push([a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]);break;
    }
  }
  return {row,action,insert,extension,deck,laid,hand:null};
}

// Aim one joint's local bone vector while keeping its authored attachment point.
function aimJoint(C,joint,bone,direction) {
  const V=C.Cartesian3,a=V.normalize(bone,new V()),b=V.normalize(direction,new V()),axis=V.cross(a,b,new V());
  const sin=V.magnitude(axis);
  if(sin<1e-6)return;
  const rotation=C.Quaternion.fromAxisAngle(V.divideByScalar(axis,sin,axis),Math.atan2(sin,V.dot(a,b)));
  joint.matrix=C.Matrix4.fromRotationTranslation(C.Matrix3.fromQuaternion(rotation),C.Matrix4.getTranslation(joint.originalMatrix,new V()));
}

// Two-bone reach from the carrying pose to the inlet. Solve in the shoulder parent's glTF frame.
function reachInlet(C,model,arm,target,fraction) {
  const M=C.Matrix4,V=C.Cartesian3,body=M.clone(M.IDENTITY);
  for(const joint of arm.slice(0,4))M.multiply(body,joint.matrix,body);
  const world=V.fromDegrees(...target),walker=M.multiplyByPoint(M.inverseTransformation(model.modelMatrix,new M()),world,new V());
  const rig=new V(walker.y/model.scale,walker.z/model.scale,walker.x/model.scale);
  const goal=M.multiplyByPoint(M.inverseTransformation(body,new M()),rig,rig);
  const [shoulder,elbow,wrist]=arm.slice(4),origin=M.getTranslation(shoulder.originalMatrix,new V());
  const upper=M.getTranslation(elbow.originalMatrix,new V()),lower=M.multiplyByPoint(wrist.matrix,new V(0,-.065,.018),new V());
  const carry=M.multiplyByPoint(shoulder.matrix,M.multiplyByPoint(elbow.matrix,lower,new V()),new V());
  const towards=V.subtract(V.lerp(carry,goal,fraction,new V()),origin,new V());
  const a=V.magnitude(upper),b=V.magnitude(lower),d=Math.min(a+b-.0001,Math.max(Math.abs(a-b)+.0001,V.magnitude(towards)));
  const forward=V.normalize(towards,new V());
  // The elbow bends down and slightly out, on the worker's right.
  const bend=new V(-.35,-1,0);
  V.subtract(bend,V.multiplyByScalar(forward,V.dot(forward,bend),new V()),bend);
  if(V.magnitudeSquared(bend)<1e-8)return;
  V.normalize(bend,bend);
  const along=(a*a-b*b+d*d)/(2*d);
  const elbowAt=V.add(V.multiplyByScalar(forward,along,new V()),V.multiplyByScalar(bend,Math.sqrt(Math.max(0,a*a-along*along)),new V()),new V());
  aimJoint(C,shoulder,upper,elbowAt);
  const forearm=V.subtract(V.multiplyByScalar(forward,d,new V()),elbowAt,new V());
  M.multiplyByPointAsVector(M.inverseTransformation(shoulder.matrix,new M()),forearm,forearm);
  aimJoint(C,elbow,lower,forearm);
}

function chargerGrip(C,slot,pose,gripOf) {
  if(!pose || !['walk','plug','unplug','stow'].includes(pose.action)){
    if(slot.gripping){for(const node of slot.gripArm.slice(4,6))node.matrix=undefined;slot.gripping=false;}
    return;
  }
  const model=slot.model;
  if(!model.ready || !model.getNode)return;
  slot.gripArm??=['root','pelvis','spine','chest','shoulder_r','elbow_r','wrist_r'].map(name=>model.getNode(name));
  if(!slot.gripArm.every(Boolean))return;
  sampleInteractionClip(slot);
  const angles=[-18,-34];
  for(let i=0;i<2;i++){
    const joint=slot.gripArm[4+i];
    const rotate=C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationX(angles[i]*Math.PI/180));
    joint.matrix=C.Matrix4.multiply(joint.originalMatrix,rotate,rotate);
  }
  if(pose.insert>0 && pose.row.port){
    const target=gripOf?.(pose) ?? [...pose.row.port,pose.deck+(pose.row.connection?.port_height_m??1.25)+GRIP_UP_M];
    reachInlet(C,model,slot.gripArm,target,pose.insert);
    pose.reaching=true;
  }
  slot.gripping=true;
  const palm=new C.Cartesian3(0,-.065,.018);
  for(let i=slot.gripArm.length-1;i>=0;i--)C.Matrix4.multiplyByPoint(slot.gripArm[i].matrix,palm,palm);
  const local=new C.Cartesian3(palm.z*model.scale,palm.x*model.scale,palm.y*model.scale);
  const point=C.Cartographic.fromCartesian(C.Matrix4.multiplyByPoint(model.modelMatrix,local,local));
  pose.hand=[C.Math.toDegrees(point.longitude),C.Math.toDegrees(point.latitude),point.height];
}

export class ScenarioPassengerLayer {
  constructor(C, scene, {load, assets, warning = () => {}, deckTop = () => null,
      budget = PASSENGER_BUDGET, visible_m = PASSENGER_VISIBLE_M, displayAnchor = () => null, roles = null,
      now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
    Object.assign(this, {C, scene, load, assets, warning, deckTop, budget, visible_m, now, displayAnchor});
    this.models = scene.primitives.add(new C.PrimitiveCollection());
    this.chargingCrew=new Map();this.lifts=[];
    this.parkedCarriers=new Map();
    this.foldedStairs=new Map();
    this.steps=new Map();
    this.props=new TravellerProps(C, scene);this.parties=new Map();
    this.held=new Map();           // who had which body last frame: a person keeps theirs while they are drawn
    this.pending=false;this.generation=0;this.walkProgress=new Map();
    this.primed=false;this.crewDrawn=new Map();this.crewLag=new Map();this.crewRows=new WeakSet();this.fresh=new WeakSet();
    this.slots = [];            // the pool of bodies, reused across decks
    const crewStart = budget - Math.min(CREW_BODIES, Math.floor(budget / 3));
    const childStart = Math.max(0, crewStart - CHILD_BODIES);
    this.bodyOrder = [];
    this.wantedRoles=new Set();
    this.agents = budget>=AGENT_FROM_BUDGET;
    // Retain each figure's cast index while introducing all roles in the first few frames.
    const pilotStart=childStart-Math.min(2,Math.floor(childStart/5));
    const agentStart=pilotStart-(budget>=AGENT_FROM_BUDGET?AGENT_BODIES:0);
    const groups = [['passenger', 0, agentStart], ['staff', agentStart, pilotStart], ['crew', crewStart, budget], ['child', childStart, crewStart],
      ['pilot',pilotStart,childStart]];
    for (let offset = 0; offset < budget; offset++) {
      for (const [role, first, end] of groups) {
        if (first + offset < end) this.bodyOrder.push({role, index: first + offset});
      }
    }
    // Where the passengers are somebody else's to draw, no bodies are kept for them.
    if (roles) {
      this.bodyOrder = this.bodyOrder.filter(({role}) => roles.includes(role));
      this.budget = this.bodyOrder.length;
    }
    this.away = null;           // whose place at a stand is empty: another layer draws them at work
    this.cabins = [];
    this.walks = [];            // what the server last said is happening
    this.crew = [];             // and who is out on the decks for the aircraft
    this.fetchedAt = -Infinity;
    // The day's clock against the wall clock. The server is asked once every
    // refresh, which at four times speed is six seconds of walking per answer;
    // without carrying the time forward in between, everybody stands still and
    // then teleports. The rate is measured from consecutive answers rather than
    // passed in, so a pause, a seek and a change of speed all take care of
    // themselves - a paused day measures zero and nobody moves.
    this.anchor = null;         // {wall, day} of the last answer
    this.rate = 0;              // day-seconds per wall-second
    this.loading = false; this.failed = false; this.disposed = false; this.shown = false;
    this.scratch = new C.Cartesian3();
    this.scale = new C.Cartesian3();
    this.drawn = 0;
  }

  // The first crew member uses three driver executables (solid, colour and
  // alpha). Exercise them under the map cover on a body from the real pool.
  // It stays available to the schedule, even if the cover ends mid-link.
  prepareWatchCrew(connection=globalThis.navigator?.connection){
    if(!this.shown||!this.watchStations||!this.scene.aerodtCovered||this.slots.length||
       this.disposed||this.failed||this.loading||connection?.saveData||/^(slow-2g|2g|3g)$/.test(connection?.effectiveType))return;
    const asset=this.assets?.(this.crewAsset);
    if(!asset?.uri)return;
    const opening=this.opening={};
    void this.fill(asset,new Set(['crew']),opening);
    return ()=>{if(this.opening===opening)this.finishWatchCrew();};
  }
  finishWatchCrew(){
    const opening=this.opening;
    if(!opening)return;
    this.opening=null;
    if(opening.model){
      opening.model.update=opening.update;
      opening.model.show=false;
      this.models.show=this.drawn>0;
    }
  }
  // The pool is built once and then reused: a body is a body, whichever deck it
  // is standing on, so nothing is loaded again when the busy deck changes.
  async fill(asset,roles,opening) {
    if (this.loading || this.failed || this.disposed || this.slots.length >= this.budget) return;
    if (!asset?.uri) return;    // the catalogue may still be loading
    this.loading = true;
    try {
      // All roles use the same pool, even if the first job is a solo guide.
      // Keep cast indices and role order stable when boarding starts later.
      const batch=this.bodyOrder.filter(body=>!body.filled&&(!roles||roles.has(body.role))).slice(0,opening?1:BODIES_PER_UPDATE);
      for (const body of batch) {
        const {index,role}=body;
        // Not everybody is the same height: each body in the pool is a
        // little taller or shorter than the 1.75 m the schedule names
        // (1.62-1.82 m), so a queue reads as people rather than as copies.
        const figure = castAsset(this.assets, role, index, asset.asset_id) ?? asset;
        const scale = figureScale(figure, 1.75 + ((index * 7) % 11 - 5) * 0.02, index);
        const model = await this.C.Model.fromGltfAsync({url: figure.uri, show: false,
          modelMatrix: this.C.Matrix4.IDENTITY.clone(),
          scale, minimumPixelSize: 0, maximumScale: Math.max(1,scale), incrementallyLoadTextures: false, ...FIGURE_LIGHT,
          forwardAxis: this.C.Axis.Z, upAxis: this.C.Axis.Y,
          id: {aerodtScenarioPassenger: {index}}});
        if (this.disposed) {model.destroy(); return;}
        this.slots.push({model: this.models.add(model), matrix: new this.C.Matrix4(),
          animated: false, elapsed: 0, role, native: nativeHeight(figure), figure:figure.asset_id, scale, index});
        body.filled=true;
        if(opening&&opening===this.opening&&this.scene.aerodtCovered){
          const update=model.update;
          if(stageAirframe(this.C,this.scene,model,()=>{this.finishWatchCrew();return false;},{aside:true})){
            Object.assign(opening,{model,update});
            this.models.show=model.show=true;
          }
        }
      }
      this.scene.requestRender?.();
    } catch {
      if(opening)return; // an optional preload failure must not suppress later walks
      this.failed = true;
      this.warning('탑승객 모델 불러오기 실패, 탑승과 하기 시간표는 그대로 진행');
    } finally {this.loading = false;}
  }

  matrix(person, height, result, schedule, modelHeight) {
    const C = this.C;
    C.Cartesian3.fromDegrees(person.longitude, person.latitude, height-.03*(person.pose?.weight??0), undefined, this.scratch);
    // Kenney character faces glTF +Z; ForwardAxis.Z maps it to the heading frame.
    const matrix=C.Transforms.headingPitchRollToFixedFrame(this.scratch,
      new C.HeadingPitchRoll(C.Math.toRadians(person.heading - 90), 0, 0), undefined, undefined, result);
    return passageMatrix(C,person,matrix,this.scale,schedule,modelHeight);
  }

  // Watch tracks carry no passenger timeline. Use the drawn lounges only, never
  // the separate interactive simulation's walkers, charging jobs or aircraft.
  setWatchStations(stations) {
    const shown=this.shown;
    this.setShown(false);
    this.watchStations=stations;
    if(!stations)this.watchTraffic=null;
    this.crewSchema=undefined;
    this.terminalTime=null;
    this.walkEpoch=undefined;
    this.stateTime=null;
    this.setShown(shown);
  }

  setWatchTraffic(traffic,parked,time,project,nextFlight) {
    const rows=[],nearby=[];
    for(const list of [traffic,parked])for(const track of list){
      if(!track.ground)continue;
      const f=track.flight,deck=track.phase==='gate_out'?f.origin:f.destination;
      nearby.push({id:f.aircraft,deck,point:[track.lon,track.lat]});
      if(track.phase!=='parked'||Number.isFinite(f.in_block)&&time>=f.in_block&&time-f.in_block<10)rows.push(track);
      if(track.phase==='parked'){
        // A parked record can still refer to yesterday's arrival. Dispatch
        // for the next flight, only when due here at this exact stand.
        const next=nextFlight?.(f.aircraft);
        if(next?.origin===deck&&next.departure_stand===f.stand&&next.departure-time<10)
          rows.push({...track,phase:'gate_out',flight:next});
      }
    }
    this.watchTraffic={time,rows,nearby,project};
  }

  // A recorded terminal uses absolute time. A seek, including backwards, takes effect on
  // both the walk and the occupants of the cabin in this same frame. Live polling stays separate.
  aboardAt(walk,elapsed) {
    if(!walk?.walk?.release_s)return walk?.on_board;
    if(!Number.isFinite(elapsed)){
      const carry=this.carriedSeconds();
      if(carry===null)return walk.on_board;
      elapsed=this.walkElapsed(walk,carry);
    }
    return cabinAt(null,{...walk,elapsed_s:elapsed}).seats.length;
  }

  setTerminalWalks(rows,time,cabins=[]) {
    if(!this.watchStations)return;
    this.terminalTime=rows?time:null;
    this.walks=rows??[];
    this.cabins=cabins;
    this.walkTime=time??0;
    this.walkProgress.clear();
  }

  // One flight says who is out for it, at this second of its own clock (deck_crew.js).
  tell(rows,time) {
    this.crew=rows;
    this.crewSchema=2;
    this.walkTime=this.stateTime=time;
    this.primed=true;
  }

  setShown(shown) {
    if(shown&&this.watchStations){
      this.stations=this.watchStations;
      this.crewAsset='kenney_blocky_person_q';
    }
    this.shown = Boolean(shown);
    if (!this.shown) {
      this.generation++;this.walks=[];this.crew=[];this.cabins=[];this.walkProgress.clear();this.anchor=null;this.rate=0;
      this.primed=false;this.crewDrawn.clear();this.crewLag.clear();this.stations=null;
      this.carrierHomes=null;
      this.drawCarriers();
      this.fetchedAt=-Infinity;this.hideAll();
    }
  }

  hideAll() {
    this.finishWatchCrew();
    this.models.show=false;
    this.lifts.length=0;
    for (const slot of this.slots) slot.model.show = false;
    this.props.begin();this.props.end();
    this.chargingCrew.clear();
    this.handlingCable=false;
    for(const steps of this.steps.values())steps.destroy();
    this.steps.clear();
    this.drawn = 0;
  }

  // Every walk the server reported, nearest deck first, with the people who are
  // actually out of the shelter. Answers the flat list the budget is spent on.
  // How far the day has moved on since the server last answered.
  carried() {
    if (!this.anchor || !(this.rate > 0)) return 0;
    const seconds = Math.max(0, (this.now() - this.anchor.wall) / 1000);
    return Math.min(seconds, CARRY_LIMIT) * this.rate;
  }

  // How far the day has moved on since the answer, on the aircraft's own
  // display clock when there is one and by measured carry-forward otherwise.
  // Null when the answer belongs to another display epoch and must not move.
  carriedSeconds() {
    if(Number.isFinite(this.terminalTime))return 0;
    const shared=this.displayAnchor?.();
    if(shared && this.walkEpoch!==undefined && shared.epoch!==this.walkEpoch)return null;
    return Number.isFinite(shared?.time)&&Number.isFinite(this.stateTime) ? shared.time-this.stateTime : this.carried();
  }

  walkElapsed(walk, carried) {
    if(Number.isFinite(this.terminalTime))return walk.elapsed_s;
    const key=[walk.aircraft_id,walk.flight_id,walk.phase].join('|');
    const raw=Number(walk.elapsed_s)+carried;
    let entry=this.walkProgress.get(key);
    if(!entry){
      // Begun since the last answer: drawn from its start, catching up before the schedule ends.
      const behind=this.fresh.has(walk) && raw>.5 && Number(walk.elapsed_s)<=CATCH_UP_S ? raw : 0;
      const left=Number(walk.walk?.duration_s ?? walk.duration_s)+stairHold(walk.walk)-raw-3;
      entry={max:-Infinity,lag:behind,at:raw,peak:raw,rate:Math.max(CATCH_UP_RATE,behind/Math.max(2,left||0))};
      this.walkProgress.set(key,entry);
    }
    entry.peak=Math.max(entry.peak,raw);                 // a clock that steps back does not undo catching up
    const lag=Math.max(0,entry.lag-entry.rate*(entry.peak-entry.at));
    entry.max=Math.max(entry.max,raw-lag);
    return entry.max;
  }

  // The day time a member of the crew is drawn at: the display's, or a little off it while they catch up. When an
  // answer changes their timeline so that they would be somewhere else than where they were just drawn (a job first
  // heard of after it began, a walk that had to go another way, a job that turns out to have begun later), they are
  // drawn from the point of the new timeline nearest to where they were and close the gap at CATCH_UP_RATE: behind it,
  // they walk faster for a while; ahead of it, slower.
  crewTime(row, t) {
    const owner=row.owner,held=this.crewLag.get(owner);
    const lagOf=h=>h?Math.sign(h.lag)*Math.max(0,Math.abs(h.lag)-CATCH_UP_RATE*(h.peak-h.at)):0;
    if(held)held.peak=Math.max(held.peak,t);
    let lag=lagOf(held);
    if(!this.crewRows.has(row)){
      this.crewRows.add(row);
      const drawn=this.crewDrawn.get(owner);
      if(this.primed && drawn && t>=drawn.t && t-drawn.t<5){
        const away=L=>{const p=crewPlace(row,t-L);return Math.hypot((p.longitude-drawn.p[0])*111320*Math.cos(p.latitude*Math.PI/180),(p.latitude-drawn.p[1])*111320);};
        if(away(lag)>.6){
          let best=lag,bestD=away(lag);
          search: for(let step=0;step<=CATCH_UP_S;step+=.25)for(const L of step?[step,-step]:[0]){
            const d=away(L);
            if(d<bestD-1e-6){best=L;bestD=d;}
            if(d<.3){best=L;break search;}
          }
          lag=best;
        }
      }
      if(lag)this.crewLag.set(owner,{lag,at:t,peak:t});else this.crewLag.delete(owner);
    }
    if(!lag)this.crewLag.delete(owner);
    const at=t-lag,place=crewPlace(row,at);
    this.crewDrawn.set(owner,{p:[place.longitude,place.latitude],t});
    if(this.crewDrawn.size>4096)this.crewDrawn.clear();
    return at;
  }

  rememberCable(pose) {
    if(!pose)return;
    const id=pose.row.aircraft_id,other=this.chargingCrew.get(id);
    if(!other || (pose.row.segments?.[0]?.t0??0)>=(other.row.segments?.[0]?.t0??0))this.chargingCrew.set(id,pose);
  }

  people(camera, stairs) {
    const C = this.C, out = [];
    this.lifts.length=0;
    this.chargingCrew.clear();
    const carried=this.carriedSeconds();
    if(carried===null)return out;
    const assists=new Map();
    for (const walk of this.walks) {
      const schedule = walk?.walk;
      if (!schedule || !Array.isArray(schedule.path) || schedule.path.length < 2) continue;
      const start = schedule.path[0];
      const placed=this.deckTop(walk.vertiport);
      const height = (Number.isFinite(placed)?placed:Number(walk.deck_m ?? schedule.deck_m ?? 0)) + 0.03;
      const anchor = C.Cartesian3.fromDegrees(start[0], start[1], height);
      const distance = C.Cartesian3.distance(camera, anchor);
      if (!(distance < this.visible_m)) continue;
      const elapsed=this.walkElapsed(walk,carried);
      const lift=movingLift(C,schedule,elapsed,height);
      if(lift)this.lifts.push(lift);
      if (stairs && stepsOpen(schedule,elapsed)) stairs.push({id:walk.aircraft_id, schedule,deck:height-.03,distance,unfold:stepsUnfold(schedule,elapsed)});
      const state = walkersAt(schedule, elapsed);
      if (!state) continue;
      // Who they are: the same party at the gathering, the boarding and the getting off of one flight.
      const key=walk.flight_id??walk.aircraft_id,party=this.party(key,schedule.count);
      if(state.pilot)out.push({person:state.pilot,schedule,distance,height:height+state.pilot.height_offset_m,
        figure:PILOT_FIGURE,owner:'pilot:'+key});
      if(this.crewSchema>=2 && !schedule.gathering && (schedule.passenger_routes?.length||schedule.exterior_limit_m))
        assists.set(walk.aircraft_id,{schedule,elapsed});
      let seatNo=0;
      for (const walker of state.passengers) {
        const own=party[walker.index];
        // A dog or a bag in the hand keeps one on one's feet. Everybody else sits until the flight is called, and a case stands by.
        const sits=!own?.dog && (!own?.luggage || this.props.kinds?.pull.includes(own.luggage));
        const person=sits && restingAt(schedule,walker.index,elapsed,seatNo++);
        if (person && walker.visible) out.push({person:{...walker,...person}, schedule, distance, height, figure:boardingBody(schedule,walker.index),
          party:own,owner:`${key}:${walker.index}`});
        else if (walker.visible) out.push({person:walker, schedule, distance, height:height+(walker.height_offset_m??0),
          figure:boardingBody(schedule,walker.index),party:own,owner:`${key}:${walker.index}`});
      }
      // The member of the ground crew who sees them on or off: out of the lounge and back in.
      const guide=this.crewSchema>=2?null:crewAt(schedule,elapsed);
      if (guide) out.push({person:{...guide,elapsed:guide.stride_s},walking:guide.walking,distance,height,crew:{role:'guide',action:guide.action},owner:`guide:${key}`});
    }
    const day=Number(this.walkTime)+carried;
    const busy=new Set(this.away);
    for(const crew of this.crew){
      if(Array.isArray(crew.segments) && Array.isArray(crew.spot)){
        // The native path starts inside and goes through the actual doorway.
        // Keep cable ownership between visits, without keeping a worker beside it.
        if(!Number.isFinite(day))continue;
        const time=this.crewTime(crew,day);
        let place=crewPlace(crew,time);
        if(crew.role==='marshaller'&&this.pilot?.deck===crew.vertiport&&this.pilot.stand===crew.stand)
          place=facePilot(place,this.pilot,this.nearby,time);
        const height=(this.deckTop(crew.vertiport)??crew.deck_m??0)+.03;
        const distance=C.Cartesian3.distance(camera,C.Cartesian3.fromDegrees(place.longitude,place.latitude,height));
        const handling=crew.role==='charger'?cableHandling(crew,time,height-.03):null;
        if(handling)handling.heading=place.heading;
        this.rememberCable(handling);
        if(place.action==='standby'||busy.has(crew.owner))continue;
        busy.add(crew.owner);
        if(distance>=this.visible_m)continue;
        const work=crew.role==='stair' && place.action==='assist' && assists.get(crew.aircraft_id);
        const assist=work?assistanceAt(work.schedule,work.elapsed+(time-day)):null;
        out.push({distance,height,handling,crew:{...crew,action:place.action},owner:crew.owner,walking:place.walking,cable:place.cable,
          person:{...place,assist,elapsed:place.stride_s}});
        continue;
      }
      const path=crew.path;
      const f=Math.max(0,Math.min(1,(Number(crew.elapsed_s)+carried)/(crew.walk_s||1)));
      const a=path?.[0],z=path?.at(-1);
      const longitude=a?a[0]+(z[0]-a[0])*f:crew.longitude;
      const latitude=a?a[1]+(z[1]-a[1])*f:crew.latitude;
      const height=(this.deckTop(crew.vertiport)??crew.deck_m??0)+.03;
      const handling=crew.role==='charger'?cableHandling(crew,carried,height-.03):null;
      this.rememberCable(handling);
      // In the lounge (before coming out, while the aircraft charges): not on the deck.
      if(!Number.isFinite(longitude)||!Number.isFinite(latitude)||crew.action==='wait'||crew.action==='away')continue;
      const distance=C.Cartesian3.distance(camera,C.Cartesian3.fromDegrees(longitude,latitude,height));
      if(distance>=this.visible_m)continue;
      // Standing at the port (plugging, unplugging) they face the aircraft, the way the cable came.
      const still=a&&z&&a[0]===z[0]&&a[1]===z[1],from=still&&crew.cabinet?crew.cabinet:a,to=still&&crew.port?crew.port:z;
      const heading=path&&!(from[0]===to[0]&&from[1]===to[1])?Math.atan2((to[0]-from[0])*Math.cos(latitude*Math.PI/180),to[1]-from[1])*180/Math.PI:crew.heading;
      out.push({distance,height,handling,crew,progress:f,walking:Boolean(path)&&!still&&f<1&&!['plug','unplug','idle'].includes(crew.action),
        owner:`${crew.role}:${crew.aircraft_id}:${crew.charger_id??crew.stand??''}`,
        person:{longitude,latitude,elapsed:path?Math.min(crew.walk_s,Math.max(0,Number(crew.elapsed_s)+carried)):0,heading}});
    }
    // A recorded day has no live crew rows. Its own ground tracks and the
    // assigned stand decide when a guide walks out, signals and returns.
    const watch=this.watchTraffic;
    if(watch&&this.watchStations)for(const track of watch.rows){
      const flight=track.flight,depart=track.phase==='gate_out';
      const deck=depart?flight.origin:flight.destination,stand=depart?flight.departure_stand:flight.stand;
      const post=this.stations?.[deck]?.guides?.[stand],owner=`marshaller:${deck}:${stand}`;
      if(!post||busy.has(owner))continue;
      const height=(this.deckTop(deck)??track.alt??0)+.03;
      const distance=C.Cartesian3.distance(camera,C.Cartesian3.fromDegrees(...post.path.at(-1),height));
      if(distance>=this.visible_m)continue;
      const person=watchGuide(post,track,watch.time,watch.project,watch.nearby);
      if(!person)continue;
      busy.add(owner);
      out.push({distance,height,owner,walking:person.walking,person,crew:{role:'marshaller',action:person.action,vertiport:deck,stand,aircraft_id:flight.aircraft}});
    }
    // The desk is staffed for actual passenger movements. Standby locations
    // are continuity anchors for delayed reports, not a queue of idle bodies.
    const serving=new Set(this.walks.map(w=>w.vertiport+':'+w.stand));
    if((!watch&&Number.isFinite(day))||(serving.size&&this.agents))for(const [deck,station] of Object.entries(this.stations??{})){
      const height=(this.deckTop(deck)??station.deck_m??0)+.03,stands=Object.entries(station.stands??{});
      if(!stands.length)continue;
      const [lon0,lat0]=stands[0][1];
      if(C.Cartesian3.distance(camera,C.Cartesian3.fromDegrees(lon0,lat0,height))>=this.visible_m+500)continue;
      if(this.agents)for(const [stand,spots] of stands){
        if(!serving.has(deck+':'+stand))continue;
        const person=agentPlace(spots),distance=C.Cartesian3.distance(camera,C.Cartesian3.fromDegrees(person.longitude,person.latitude,height));
        if(distance<Math.min(AGENT_VISIBLE_M,this.visible_m))
          out.push({distance,height,owner:`agent:${deck}:${stand}`,figure:LOUNGE_AGENT,walking:false,crew:{role:'agent',vertiport:deck,stand,action:'standby'},person});
      }
      if(!Number.isFinite(day)||watch)continue;
      for(const [stand,spots] of stands)for(let k=0;k<CREW_ROLES.length;k++){
        const owner=`${CREW_ROLES[k]}:${deck}:${stand}`;
        if(busy.has(owner))continue;
        this.crewDrawn.set(owner,{p:[spots[0]+k*spots[2],spots[1]+k*spots[3]],t:day});
      }
    }
    // Active jobs get a uniform before anyone waiting.
    out.sort((a,b)=>Number(a.crew?.action==='standby')-Number(b.crew?.action==='standby')||a.distance-b.distance);
    return out;
  }

  party(key,count) {
    const known=this.parties.get(key);
    if (known && known.length===count && (known.kinds||!this.props.items?.size)) return known;
    const party=partyOf(key,count,this.props.kinds);party.kinds=Boolean(this.props.items?.size);
    if (this.parties.size>256) this.parties.clear();
    this.parties.set(key,party);
    return party;
  }

  // Called from the render loop. Fetches on its own slow schedule and repaints
  // every frame it is asked to, because people walk between fetches.
  drawCarriers() {
    const {C,scene,parkedCarriers}=this;
    const wanted=new Set();
    for(const home of this.carrierHomes??[]){
      const id=home.equipment;
      if(carrierOnDuty(scene,id))continue;
      const point=C.Cartesian3.fromDegrees(home.longitude,home.latitude,this.deckTop(home.vertiport)??home.deck_m);
      if(C.Cartesian3.distance(scene.camera.positionWC,point)>Math.min(450,this.visible_m))continue;
      wanted.add(id);
      if(!parkedCarriers.has(id))parkedCarriers.set(id,new SkidCarrier(C,scene));
      parkedCarriers.get(id).update({phase:'parked',equipment:id,north_m:0,east_m:0,grip:0,lift_m:0,
        heading_deg:home.heading_deg,travel_m:0},point,null,1,null,'parked');
    }
    for(const [id,unit] of parkedCarriers)if(!wanted.has(id)){unit.destroy();parkedCarriers.delete(id);}
  }

  prepareBodies(walking){
    if(this.loading||this.failed)return;
    const roles=this.watchStations?this.wantedRoles:null;
    if(roles){
      roles.clear();
      for(const person of walking){
        roles.add(bodyRole(person));
        // Prepare the whole party together, before the last travellers emerge.
        if(person.schedule){roles.add('passenger');roles.add('child');roles.add('pilot');}
      }
      if(!this.bodyOrder.some(body=>!body.filled&&roles.has(body.role)))return;
    }
    const asset=this.assets?.(this.walks[0]?.walk?.asset_id??this.crewAsset??this.crew[0]?.asset_id);
    if(asset)void this.fill(asset,roles);
  }
  update() {
    if (this.disposed || !this.shown) return false;
    if (!this.watchStations && this.now() - this.fetchedAt >= REFRESH_MS) {
      this.fetchedAt = this.now();
      void this.refresh();
    }
    if(this.carrierHomes?.length||this.parkedCarriers.size)this.drawCarriers();
    if (!this.walks.length && !this.crew.length && !this.stations) {
      if (this.drawn || this.steps.size || this.chargingCrew.size || this.lifts.length) {this.hideAll(); return true;}
      return false;
    }
    // The schedule names the body to draw, so the day and the single-flight
    // replay use the same one without this layer knowing which it is.
    const stairs=[];
    const walking = this.people(this.scene.camera.positionWC,stairs);
    if(this.opening&&(walking.length||!this.scene.aerodtCovered))this.finishWatchCrew();
    if (walking.length && this.slots.length < this.budget) {
      this.prepareBodies(walking);
    }
    stairs.sort((a,b)=>a.distance-b.distance);
    const visible=stairs.slice(0,8);
    let stairsChanged=false,turn=true;
    for (const [id,steps] of this.steps) if (!visible.some(item=>item.id===id)) {
      steps.destroy();this.steps.delete(id);stairsChanged=true;
    }
    // One stair is built a turn, the nearest first. On a deck reached in the middle of a boarding a stair is long
    // open: it folds out in a moment then, instead of being there all at once.
    const clock=this.now();
    for (const item of visible) {
      let steps=this.steps.get(item.id);
      if (!steps) this.steps.set(item.id,steps=new BoardingSteps(this.C,this.scene,this.foldedStairs));
      const previous=steps.primitive,out=previous?Math.min(1,(clock-steps.standsSince)/STAIR_ARRIVAL_MS):0;
      const built=steps.update(item.schedule,item.deck,true,Math.min(item.unfold??1,out),turn);
      if (built) turn=false;
      if (steps.primitive!==previous) {
        steps.standsSince=clock;
        if (previous && steps.primitive) steps.update(item.schedule,item.deck,true,0);
      }
      if (built===false || steps.primitive!==previous || out<1) stairsChanged=true;
    }
    const given = assignBodies(this.slots, walking, this.held);
    this.handlingCable=false;
    this.props.begin();
    let used = 0;
    for (const slot of this.slots) {
      const item = given.get(slot);
      clearAssistance(slot);
      if(slot.signalling&&!item?.person?.cue)guidePose(this.C,slot,null);
      if (!item) {slot.model.show = slot.model===this.opening?.model;luggageHand(this.C,slot,null);releasePose(slot);chargerGrip(this.C,slot,null);continue;}
      used += 1;
      slot.model.show = true;
      // Match the fixed seated mesh on both sides of the handover.
      if (slot.scale) slot.model.scale = item.figure && item.figure===slot.figure ? 1 : slot.scale;
      slot.model.modelMatrix = this.matrix(item.person, item.height, slot.matrix,item.schedule,slot.model.scale*(slot.native ?? 2.7));
      slot.elapsed = Math.max(0, item.person.stride_s ?? Math.min(item.person.elapsed,item.person.walk_s??Infinity));
      // A marshaller signals; anybody who is not actually going anywhere stands (rather than freezing mid-stride).
      const action = item.crew?.action;
      const clip = action === 'signal' && !item.person.cue ? 'signal' : (item.crew ? item.walking : !item.person.waiting && item.person.walking !== false) ? 'walk' : 'idle';
      if(slot.bagArm && !item.party)luggageHand(this.C,slot,null);
      if(slot.gripping && !item.handling)chargerGrip(this.C,slot,null);
      applyBoardingPose(this.C,slot,item.person);
      if(!slot.rig?.active)playClip(this.C, slot, clip, clip === 'walk' ? walkSeconds(slot,item.person,slot.elapsed) : ambientSeconds(slot.index));
      if(item.person.cue)guidePose(this.C,slot,item.person);
      if(item.person.assist)applyAssistance(this.C,slot,item.person.assist);
      if(item.handling && item.handling.extension>0 && item.handling.action!=='connected'){
        this.handlingCable=true;
        const grip=carryPlacement({carry:'hand'},item.walking,slot.model.scale*(slot.native??2.7));
        const h=item.person.heading*Math.PI/180,lat=item.person.latitude;
        item.handling.hand=[item.person.longitude+(Math.sin(h)*grip.x-Math.cos(h)*grip.y)/(111320*Math.cos(lat*Math.PI/180)),
          lat+(Math.cos(h)*grip.x+Math.sin(h)*grip.y)/111320,item.height+grip.z];
      }
      chargerGrip(this.C,slot,item.handling,this.chargingGrip);
      const stood=item.person.luggage;
      if (item.party && (stood || !(item.person.pose?.weight>0))) this.props.dress(item.owner,
        stood?this.matrix({...stood,pose:item.person.pose}, item.height, slot.bagMatrix??=new this.C.Matrix4()):slot.model.modelMatrix, item.party,
        {walking: clip === 'walk', height:slot.model.scale*(slot.native??2.7), carrier:slot, person:item.person,
          stride_s: slot.elapsed, play: (s, c, t) => playClip(this.C, s, c, t)});
    }
    this.props.end();
    const changed = used !== this.drawn;
    this.models.show=used>0||Boolean(this.opening?.model);
    this.drawn = used;
    return changed || used > 0 || stairsChanged;
  }

  async refresh() {
    if(this.watchStations || this.pending || this.disposed)return;
    this.pending=true;
    const generation=this.generation,epoch=this.displayAnchor?.()?.epoch;
    try {
      const answer = await this.load();
      if (this.disposed || generation!==this.generation || epoch!==this.displayAnchor?.()?.epoch) return;
      if(epoch!==undefined && this.walkEpoch===epoch && this.scenarioId===answer?.scenario_id
          && Number.isFinite(this.stateTime) && Number.isFinite(answer?.state_time) && answer.state_time<this.stateTime)return;
      if(this.walkEpoch!==epoch || this.scenarioId!==answer?.scenario_id || Number(answer?.time_s)<this.anchor?.day)this.walkProgress.clear();
      this.walkEpoch=epoch;this.scenarioId=answer?.scenario_id;
      this.stateTime=Number.isFinite(answer?.state_time)?answer.state_time:null;
      // An arrival the day has finished with is kept until its last people are down the lounge's stair.
      const next = Array.isArray(answer?.aircraft) ? answer.aircraft : [];
      const key = walk => [walk.aircraft_id, walk.flight_id, walk.phase].join('|');
      const present = new Set(next.map(key)), step = Number(answer?.time_s) - Number(this.walkTime);
      const kept = Number.isFinite(step) && step >= 0 && step < 30 ? this.walks.filter(walk => walk?.walk?.alighting && walk.walk.lounge
        && !present.has(key(walk)) && Number(walk.elapsed_s) + step < Number(walk.walk.duration_s) + (Number(walk.walk.lounge.duration_s) || 0) + stairHold(walk.walk) + 1)
        .map(walk => ({...walk, elapsed_s: Number(walk.elapsed_s) + step})) : [];
      this.walkTime = Number(answer?.time_s);
      // walks that were not in the last answer (a page's first answer has none: everything is as it is)
      const before = new Set(this.walks.map(key));
      if (this.primed) for (const walk of next) if (!before.has(key(walk))) this.fresh.add(walk);
      this.walks = [...next, ...kept];
      this.cabins = Array.isArray(answer?.cabins)?answer.cabins:[];
      this.carrierHomes=answer?.parked_carriers??null;
      this.crew = Array.isArray(answer?.crew) ? answer.crew : [];
      this.crewSchema = Number(answer?.crew_schema) || 1;
      this.stations = answer?.crew_stations && Object.keys(answer.crew_stations).length ? answer.crew_stations : null;
      this.crewAsset = answer?.crew_asset_id ?? null;
      const keys=new Set(this.walks.map(w=>[w.aircraft_id,w.flight_id,w.phase].join('|')));
      for(const key of this.walkProgress.keys())if(!keys.has(key))this.walkProgress.delete(key);
      this.measure(Number(answer?.time_s), this.now());
      this.primed = true;
    } catch {if(generation===this.generation){this.walks = []; this.crew = []; this.cabins=[]; this.stations=null; this.carrierHomes=null; this.anchor = null; this.rate = 0;}}
    finally {this.pending=false;}
  }

  // Two answers say how fast the day is running. A backwards step or a leap is
  // somebody moving the clock rather than the day passing, so it sets no rate:
  // the walkers hold still for one refresh and carry on from wherever the day
  // turns out to be.
  measure(day, wall) {
    if (!Number.isFinite(day)) {this.anchor = null; this.rate = 0; return;}
    if (this.anchor) {
      const wallGap = (wall - this.anchor.wall) / 1000;
      const dayGap = day - this.anchor.day;
      this.rate = wallGap > 0.05 && dayGap >= 0 && dayGap <= wallGap * 64 ? dayGap / wallGap : 0;
    }
    this.anchor = {wall, day};
  }

  destroy() {
    this.disposed = true;
    for(const unit of this.parkedCarriers.values())unit.destroy();
    this.parkedCarriers.clear();
    this.hideAll();
    for(const kept of this.foldedStairs.values())for(const stair of kept)this.scene.primitives.remove(stair);
    this.foldedStairs.clear();
    this.scene.primitives.remove(this.models);
    this.props.destroy();
    this.slots = []; this.walks = [];
  }
}
