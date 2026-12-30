// Read-only view of the exact displayed model frame; never a spring-arm target.
// Cesium 1.143 ModelUtility.getAxisCorrectionMatrix(Y, X) uses Y_UP_TO_Z_UP:
// the authored flight GLB [x,y,z] becomes [x,-z,y] before modelMatrix.
import {panelSurfaces, screenCorners} from './cockpit_projection.js';
const RAD=Math.PI/180;
// The seat of every flight, the flight room's (PilotHead) and the map's (CockpitCamera), 2026-12-30: the lens in degrees
// across the longer side, how far a hand's drag turns the head (degrees a pixel at the first lens, less through a closer
// one), how much a wheel turns the lens (degrees a pixel), a step of its buttons, and how far down and up the head goes.
export const SEAT=Object.freeze({fov:100,min:20,max:130,step:5,turn:.003/RAD,wheel:.025,down:-55,up:75,overhead:Object.freeze({pitch:67,fov:90})});
// Desktop render review: a small downward head angle includes the full panel
// while keeping the horizon in view. This never changes the authored eye.
const DEFAULT_PITCH=-22*RAD;
const DEFAULT_FOV=SEAT.fov;
// The lens a pilot chose holds for the next seat, on every page of this browser.
export const SEAT_LENS_KEY='aerodt.vdt.pilotFov';
export const clampLens=degrees=>{const n=Number(degrees);return Number.isFinite(n)&&n>0?Math.max(SEAT.min,Math.min(SEAT.max,Math.round(n))):SEAT.fov;};
const keptLens=()=>{try{return clampLens(globalThis.localStorage?.getItem(SEAT_LENS_KEY));}catch{return SEAT.fov;}};
const keepLens=degrees=>{try{globalThis.localStorage?.setItem(SEAT_LENS_KEY,String(clampLens(degrees)));}catch{}};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const finite3=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return n>1e-10?v.map(x=>x/n):null;};
const corrected=v=>[v[0],-v[2],v[1]];
function viewFrame(view,profile){
  const {forward=profile.forward,up=profile.up}=view;
  if(!finite3(forward)||!finite3(up))return null;
  const facing=unit(corrected(forward)),vertical=unit(corrected(up));
  const right=facing&&vertical&&unit(cross(facing,vertical));
  return right?{forward:facing,right,up:cross(right,facing)}:null;
}
const overheadPanel=profile=>Boolean(profile?.cockpit_module?.version?.startsWith('kp2a_'));
// The switches over the pilot's head are the KP-2A cockpit's own.
export const hasOverhead=profile=>overheadPanel(profile)&&!profile.cockpit_module.transplant;
// Up to the middle of that panel, which stands where the record's shift puts it (cockpit_fascia.js); an older record
// has it right over the head.
const OVERHEAD_AT=[1.842,1.342];
function overheadPitch({eye,cockpit_module:{overhead_shift:shift}}){
  if(!finite3(shift))return SEAT.overhead.pitch*RAD;
  const ahead=OVERHEAD_AT[0]+shift[0]-eye[0],above=OVERHEAD_AT[1]+shift[1]-eye[1];
  return clamp(Math.atan2(above,ahead),0,SEAT.overhead.pitch*RAD);
}
// The places inside this aircraft that can be looked out of, by the names the cockpit has for them (cockpit_panel.js).
export function cabinPlaces(profile){
  if(!finite3(profile?.eye))return [];
  const seats=(profile.viewpoints??[]).filter(seat=>finite3(seat.eye)&&seat.id);
  return [{id:'pilot',ko:'조종석',en:'Pilot seat'},
    ...hasOverhead(profile)?[{id:'overhead',ko:'천장 패널',en:'Overhead panel'}]:[],
    ...seats.map((seat,i)=>({id:seat.id,ko:seat.label??`승객석 ${i+1}`,en:seats.length>1?`Passenger seat ${i+1}`:'Passenger seat'})),
    {id:'cabin',ko:'객실 뒤쪽',en:'Rear cabin'}];
}
function seatFrame(id,profile){
  const overhead=id==='overhead'&&overheadPanel(profile);
  const view=overhead||id==='pilot'||id==='cabin'?profile:profile?.viewpoints?.find(v=>v.id===id);
  if(!finite3(view?.eye))return null;
  const frame=viewFrame(view,profile);
  return frame&&{...frame,eye:corrected(view.eye),yaw:id==='cabin'?Math.PI:0,
    pitch:overhead?overheadPitch(profile):id==='cabin'?-8*RAD:DEFAULT_PITCH,fov:overhead?SEAT.overhead.fov:DEFAULT_FOV};
}
function worldPose(C,frame,matrix,scale,heightCm=0,look=frame){
  const {eye,forward,right,up}=frame,{yaw,pitch}=look;
  const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const horizontal=forward.map((v,i)=>v*cy+right[i]*sy);
  const direction=horizontal.map((v,i)=>v*cp+up[i]*sp);
  const vertical=horizontal.map((v,i)=>-v*sp+up[i]*cp);
  const transform=([x,y,z],position=false)=>{
    const s=position?scale:1;
    return [s*(matrix[0]*x+matrix[4]*y+matrix[8]*z)+(position?matrix[12]:0),
      s*(matrix[1]*x+matrix[5]*y+matrix[9]*z)+(position?matrix[13]:0),
      s*(matrix[2]*x+matrix[6]*y+matrix[10]*z)+(position?matrix[14]:0)];
  };
  const d=unit(transform(direction)),r=d&&unit(cross(d,transform(vertical)));
  if(!r)return null;
  const raised=heightCm?eye.map((value,i)=>value+up[i]*heightCm/(100*scale)):eye;
  return {position:new C.Cartesian3(...transform(raised,true)),direction:new C.Cartesian3(...d),up:new C.Cartesian3(...cross(r,d))};
}
const WIDEST_FIRST_LOOK=90, SKY=3.5*RAD, FRAME=1.06, SIDE=1.12, FLIGHT_BAR_PX=80;
// The first look from the seat: the horizon is in the picture and the three screens are whole. A panel that lies low
// takes a lower head, a low window a higher one, and where both do not go together a wider angle; where that does not
// help either the horizon stays. A seat beside the middle of its panel turns the head towards the screens, no further than
// they need to be whole and clear of the map's buttons at the edge; where they do not fit the head stays.
// `foot` is the share of half the picture a bar covers at its lower edge; `reach` is how far the screens go to either
// side, as a share of the distance ahead.
export function firstLook(profile,aspect,pitch=DEFAULT_PITCH,fov=DEFAULT_FOV,foot=0){
  const frame=seatFrame('pilot',profile),look={pitch,fov,yaw:0,reach:0};
  if(!frame||!(aspect>0))return look;
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const rays=(profile.screens??[]).flatMap(s=>(screenCorners(s)??[]).map(p=>{
    const ray=corrected(p).map((v,i)=>v-frame.eye[i]);
    return [dot(ray,frame.forward),dot(ray,frame.right),dot(ray,frame.up)];
  })).filter(([ahead])=>ahead>0);
  if(!rays.length)return look;
  const low=Math.min(...rays.map(([ahead,,up])=>Math.atan2(up,ahead)));
  const half=wide=>Math.tan(wide*RAD/2)/Math.max(1,aspect);
  look.pitch=Math.max(pitch,Math.min(0,SKY-Math.atan(half(fov))));
  for(let wide=fov;wide<=Math.max(fov,WIDEST_FIRST_LOOK);wide++){
    const lowest=SKY-Math.atan(half(wide)),highest=low+Math.atan(half(wide)*(1-foot)/FRAME);
    if(lowest>highest)continue;
    look.pitch=clamp(pitch,lowest,highest);look.fov=wide;
    break;
  }
  const cp=Math.cos(look.pitch),sp=Math.sin(look.pitch);
  const across=yaw=>{
    const cy=Math.cos(yaw),sy=Math.sin(yaw),at=rays.map(([ahead,side,up])=>(side*cy-ahead*sy)/((ahead*cy+side*sy)*cp+up*sp));
    return [Math.min(...at),Math.max(...at)];
  };
  const edge=Math.tan(look.fov*RAD/2)*Math.min(1,aspect);
  let yaw=0,[left,right]=across(0);
  if(Math.max(-left,right)*FRAME>edge){
    const step=Math.sign(left+right)*RAD/2,fits=()=>Math.max(-left,right)*SIDE<=edge;
    while(!fits()&&(left+right)*step>0)[left,right]=across(yaw+=step);
    if(fits())look.yaw=yaw;else [left,right]=across(0);
  }
  look.reach=Math.max(-left,right);
  return look;
}

// The middle of the free part of the picture beside the windows that reach down to the seat's screens, as a share of half
// its width: 0 is the middle of the picture itself. `reach` and the lens keep the last screen inside the picture.
export function freeMiddle(windows,width,height,reach=0,lens=null){
  const low=windows.filter(w=>w.bottom>height*.62&&w.right>0&&w.left<width).sort((a,b)=>a.left-b.left);
  let at=0,from=0,to=0;
  for(const {left,right} of [...low,{left:width,right:width}]){
    if(left-at>to-from){from=at;to=left;}
    at=Math.max(at,right);
  }
  if(!(to-from>width*.45))return 0;
  const half=lens?Math.tan(lens.fov/2)*Math.min(1,lens.aspectRatio):1;
  const room=lens?Math.max(0,1-reach*FRAME/half):1;
  return clamp((from+to)/width-1,-room,room);
}

// The way there takes about a quarter of a second; without `seconds` it is there at once.
export function easeMiddle(from,to,seconds=0){
  const rest=seconds>0?(from-to)*Math.exp(-seconds/.12):0;
  return Math.abs(rest)<5e-4?to:to+rest;
}

// The lens looks past the middle of the picture. Cesium draws one picture through several near and far walls, each with a
// clone of the camera's lens; its clone forgets the offset, and the offset is a length on the near wall, another one for
// each of them. So the lens keeps it as a share of half the picture's width and works out the length itself.
export function shiftLens(C,lens,shift){
  if(!shift&&!lens.shift)return;
  const kind=C.PerspectiveFrustum.prototype;
  if(!kind.clone.keepsShift){
    const clone=kind.clone;
    kind.clone=function(result){
      const copy=clone.call(this,result);
      if(this.shift||copy.shift)setShift(copy,this.shift??0);
      return copy;
    };
    kind.clone.keepsShift=true;
  }
  setShift(lens,shift);
}
function setShift(lens,shift){
  if(lens.shift===undefined)Object.defineProperty(lens,'xOffset',{configurable:true,enumerable:true,set(){},get(){
    return -this.shift*Math.tan(this.fov/2)*Math.min(1,this.aspectRatio)*this.near;
  }});
  lens.shift=shift;
}
const wrapYaw = yaw => ((yaw + Math.PI) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI) - Math.PI;
function turnHead(head, dx, dy, sensitivity, minPitch, maxPitch) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(sensitivity)) return;
  const previous = head.pitch;
  head.yaw = wrapYaw(head.yaw + dx * sensitivity);
  head.pitch = clamp(head.pitch - dy * sensitivity, minPitch, maxPitch);
  if (!Number.isFinite(head.lookTime)) return;
  // Preserve the sign of a drag across the rear bearing. Only the requested
  // head turn waits for the eye, never the aircraft pose or seat height.
  const lag = head.lag ??= {across:0, up:0};
  lag.across += dx * sensitivity;
  lag.up += head.pitch - previous;
}

function advanceHead(head, now, still) {
  const dt = (now-head.lookTime)/1000, lag = head.lag;
  head.lookTime = now;
  if (!lag) return head;
  let angle = Math.hypot(lag.across, lag.up);
  if (still || !(dt >= 0) || angle < .00015) {
    head.lag = null;
    return head;
  }
  // A stalled frame can deliver a full screen of pointer travel at once.
  // Limit the pending turn without moving the eye until the next step.
  const limit = 28*RAD;
  if (angle>limit) {
    const keep = limit/angle;
    head.yaw = wrapYaw(head.yaw - lag.across*(1-keep));
    head.pitch -= lag.up*(1-keep);
    lag.across *= keep;
    lag.up *= keep;
    angle = limit;
  }
  const step = Math.min(dt,.05);
  const remaining = 1 - Math.min(-Math.expm1(-step/.065), step*(2/angle+1.6));
  lag.across *= remaining;
  lag.up *= remaining;
  lag.yaw = head.yaw - lag.across;
  lag.pitch = head.pitch - lag.up;
  lag.heightCm = head.heightCm;
  return lag;
}

export class PilotHead {
  constructor(spanMeters, entryPitchDegrees = 0) {
    // Four steps above or below the design eye, scaled to the full-size or miniature aircraft.
    this.stepCm = clamp(Math.round(spanMeters / 2) || 1, 1, 5);
    this.limitCm = 4 * this.stepCm;
    this.heightCm = 0;
    this.faceForward();
    this.pitch = this.entryPitch = entryPitchDegrees * RAD;
    this.entry = true;
    this.fov = this.reach = this.restPitch = 0;
    this.place = 'pilot';
  }
  get turning() {return Boolean(this.lag);}
  advance(now, still = false) {return advanceHead(this, now, still);}
  faceForward() {
    this.lag = null;
    if (this.place === 'overhead') {this.place = 'pilot'; this.fov = 0;}
    this.yaw = 0; this.pitch = this.restPitch; this.entry = false;
  }
  // Another place in the cabin: looked round from anew, as from the map (CockpitCamera.setViewpoint). The panel over the
  // windscreen is a look from the pilot's own seat.
  take(place, profile) {
    const frame = seatFrame(place, profile);
    if (!frame) return false;
    const pilot = place === 'pilot', overhead = place === 'overhead';
    this.lag = null;
    this.place = place;
    this.heightCm = this.yaw = this.reach = 0;
    this.entry = pilot;
    this.pitch = pilot ? this.entryPitch : frame.pitch;
    this.restPitch = pilot || overhead ? 0 : frame.pitch;
    this.fov = overhead ? frame.fov : 0;
    return true;
  }
  // 정면 and the Home key: the first look of this place again, in the pilot's seat the instruments and the horizon.
  lookAhead() {
    this.lag = null;
    if (this.place === 'overhead') this.place = 'pilot';
    const pilot = this.place === 'pilot';
    this.yaw = 0; this.pitch = pilot ? this.entryPitch : this.restPitch; this.entry = pilot; this.fov = 0;
  }
  // Until the pilot looks elsewhere the first look fits the picture, whatever its shape.
  showScreens(profile, aspect, fov) {
    if (!this.entry) return;
    const look = firstLook(profile, aspect, this.entryPitch, fov);
    this.pitch = look.pitch;
    this.yaw = look.yaw;
    this.fov = look.fov > fov ? look.fov : 0;
    this.reach = look.reach;
  }
  lookAtPanel(profile, scale, aspect, display = 'all') {
    const frame = seatFrame('pilot', profile);
    if (!frame || !(scale > 0) || !Number.isFinite(aspect) || !(aspect > 0)) return null;
    const surfaces = panelSurfaces(profile);
    const selected = display === 'all' ? surfaces : surfaces.filter(s => s.id === display);
    const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
    const fromEye = point => {
      const ray = corrected(point).map((v,i) => (v-frame.eye[i])*scale - frame.up[i]*this.heightCm/100);
      return [dot(ray,frame.forward),dot(ray,frame.right),dot(ray,frame.up)];
    };
    const rays = selected.flatMap(surface => (screenCorners(surface) ?? []).map(fromEye));
    if (!rays.length) return null;
    if (this.place === 'overhead') this.place = 'pilot';
    this.lag = null;
    this.yaw = 0;
    this.pitch = DEFAULT_PITCH;
    this.entry = false;
    this.fov = 0;
    if (display !== 'all') {
      const [ahead,side,up] = fromEye(selected[0].center);
      this.yaw = Math.atan2(side,ahead);
      this.pitch = Math.atan2(up,Math.hypot(ahead,side));
    }
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    let tangent = 0;
    for (const [forward,side,up] of rays) {
      const ahead = forward*cy + side*sy, depth = ahead*cp + up*sp;
      if (depth <= 0) continue;
      tangent = Math.max(tangent, Math.abs(side*cy-forward*sy)/depth, Math.abs(up*cp-ahead*sp)*aspect/depth);
    }
    // Cesium specifies FOV along the longer side. Keep space for the bezels outside the glass.
    const angle = Math.ceil(2*Math.atan(1.14*tangent / Math.min(1,aspect))/RAD);
    return display === 'all' ? Math.max(DEFAULT_FOV,angle) : angle;
  }
  drag(dx, dy, angleRatio = 1) {
    this.entry = false;
    turnHead(this, dx, dy, SEAT.turn * RAD * angleRatio, SEAT.down * RAD, SEAT.up * RAD);
  }
  raise(steps) {
    if (Number.isFinite(steps)) this.heightCm = clamp(this.heightCm + steps * this.stepCm, -this.limitCm, this.limitCm);
  }
}

// The mount stays on the airframe. Rebuild its local eye and look only when the pilot moves their head. `place`: another
// seat of the cabin (cabinPlaces), whose own way ahead the head then turns from.
export function fixedPilotView(C, profile, scale = 1, pitchDegrees = 0, place = 'pilot') {
  const frame = seatFrame(place, profile);
  if (!frame) return null;
  const ahead = frame.yaw, initialPitch = pitchDegrees * RAD;
  let local, lastHeight;
  const pose = {position: new C.Cartesian3(), direction: new C.Cartesian3(), up: new C.Cartesian3()};
  return (matrix, head) => {
    const yaw = ahead + (head?.yaw ?? 0), pitch = head?.pitch ?? initialPitch, height = (head?.heightCm ?? 0) / 100;
    if (!local || frame.yaw !== yaw || frame.pitch !== pitch || lastHeight !== height) {
      frame.yaw = yaw;
      frame.pitch = pitch;
      local = worldPose(C, frame, C.Matrix4.IDENTITY, scale, head?.heightCm);
      lastHeight = height;
    }
    C.Matrix4.multiplyByPoint(matrix, local.position, pose.position);
    C.Matrix4.multiplyByPointAsVector(matrix, local.direction, pose.direction);
    C.Matrix4.multiplyByPointAsVector(matrix, local.up, pose.up);
    return pose;
  };
}
// Collision adjustment runs even when pointer input is disabled in Cesium.
const inputKeys=['enableInputs','enableRotate','enableZoom','enableTranslate','enableTilt','enableLook','enableCollisionDetection'];

export class CockpitCamera {
  constructor(C,viewer){
    this.C=C;this.viewer=viewer;this.active=false;this.destroyed=false;
    this.entityId=null;this.saved=null;this.epoch=undefined;this.hasEpoch=false;
    this.yaw=0;this.pitch=DEFAULT_PITCH;this.fov=DEFAULT_FOV;this.reach=this.middle=0;
  }
  available(){return !this.destroyed&&!!this.viewer&&!this.viewer.isDestroyed?.();}
  enter({entityId,profile,spanMeters=10}={}){
    if(!this.available()||this.viewer.scene.mode!==this.C.SceneMode.SCENE3D||
      entityId==null||!finite3(profile?.eye))return false;
    const frame=viewFrame(profile,profile);
    if(!frame)return false;
    const camera=this.viewer.camera;
    if(!Number.isFinite(camera.frustum.fov)||typeof camera.frustum.clone!=='function')return false;
    if(this.active)this.exit();
    const inputs=this.viewer.scene.screenSpaceCameraController;
    this.saved={frustum:camera.frustum,inputs:Object.fromEntries(inputKeys.map(k=>[k,inputs[k]])),
      destination:this.C.Cartesian3.clone(camera.positionWC),
      orientation:{direction:this.C.Cartesian3.clone(camera.directionWC),up:this.C.Cartesian3.clone(camera.upWC)},
      endTransform:this.C.Matrix4.clone(camera.transform)};
    camera.cancelFlight();
    camera.frustum=camera.frustum.clone();camera.frustum.near=0.02;this.middle=0;this.movedAt=undefined;
    for(const key of inputKeys)inputs[key]=false;
    this.profile=profile;this.viewpoint='pilot';this.eye=corrected(profile.eye);Object.assign(this,frame);
    this.entityId=entityId;this.active=true;this.hasEpoch=false;this.headHeight=new PilotHead(spanMeters);this.resetLook();
    return true;
  }
  // `windows` are the places of the open windows in the picture.
  update({matrix,scale=1,epoch,continuity=true,windows=[],now=0,still=false}={}){
    if(!this.active)return false;
    if(!this.available()){this.active=false;this.saved=null;this.entityId=null;return false;}
    if(this.viewer.scene.mode!==this.C.SceneMode.SCENE3D||continuity===false||
      !matrix||!Array.from({length:16},(_,i)=>matrix[i]).every(Number.isFinite)||
      !Number.isFinite(scale)||scale<=0||(this.hasEpoch&&epoch!==this.epoch)){
      this.exit();return false;
    }
    this.epoch=epoch;this.hasEpoch=true;this.modelScale=scale;
    // The first look follows the shape of the window until the pilot looks elsewhere.
    if(this.fitted&&this.fitted!==this.viewer.camera.frustum.aspectRatio)this.resetLook();
    const pose=worldPose(this.C,this,matrix,scale,this.headHeight.heightCm,advanceHead(this,now,still));
    if(!pose){this.exit();return false;}
    const {canvas,camera}=this.viewer,lens=camera.frustum;
    camera.setView({destination:pose.position,
      orientation:{direction:pose.direction,up:pose.up},endTransform:this.C.Matrix4.IDENTITY});
    // The screens stand beside the open windows, as in the flight room.
    const free=this.preset==='pilot'?freeMiddle(windows,canvas?.clientWidth,canvas?.clientHeight,this.reach,lens):0;
    this.middle=easeMiddle(this.middle,free,(now-(this.movedAt??now))/1000);this.movedAt=now;
    shiftLens(this.C,lens,this.middle);
    return true;
  }
  get turning(){return Boolean(this.lag);}
  look(dx,dy){
    // Even a pure horizontal drag must preserve the pitch selected by the pilot. Through a closer lens the head turns
    // less for the same movement of the hand: what is under it stays under it.
    this.fitted=0;
    if(this.active)turnHead(this,dx,dy,SEAT.turn*RAD*this.fov/SEAT.fov,SEAT.down*RAD,SEAT.up*RAD);
  }
  zoom(delta,deltaMode=0){
    if(!this.active||!this.available()||!Number.isFinite(delta))return;
    const pixels=delta*(deltaMode===1?16:deltaMode===2?800:1);
    this.setLens(this.fov+pixels*SEAT.wheel);
  }
  // The lens by a hand (wheel, pinch, buttons): kept for the next seat.
  setLens(degrees){
    if(!this.active||!this.available()||!Number.isFinite(degrees))return;
    this.fitted=0;
    this.fov=clamp(degrees,SEAT.min,SEAT.max);
    this.viewer.camera.frustum.fov=this.fov*RAD;
    keepLens(this.fov);
  }
  // 계기 보기: the head turned to one display, or to the whole panel, and the lens closed in until it fills the picture.
  lookAtPanel(display='all'){
    if(!this.active||!this.available()||this.viewpoint!=='pilot')return false;
    const head=this.headHeight,lens=this.viewer.camera.frustum;
    const angle=head.lookAtPanel(this.profile,this.modelScale??1,lens.aspectRatio,display);
    if(angle===null)return false;
    this.lag=null;
    this.preset='pilot';this.fitted=0;this.yaw=head.yaw;this.pitch=head.pitch;
    this.fov=clamp(angle,SEAT.min,SEAT.max);lens.fov=this.fov*RAD;
    return true;
  }
  // The bar of the flight stands over the foot of the picture: the three screens end above it.
  firstLook(profile=this.profile){
    const {canvas,camera}=this.viewer,height=canvas?.clientHeight;
    this.fitted=camera.frustum.aspectRatio;
    return firstLook(profile,camera.frustum.aspectRatio,DEFAULT_PITCH,keptLens(),height>500?2*FLIGHT_BAR_PX/height:0);
  }
  resetLook(){
    this.lag=null;
    this.preset=this.viewpoint;
    this.yaw=0;this.pitch=DEFAULT_PITCH;this.fov=DEFAULT_FOV;this.fitted=0;
    if(this.active&&this.available()&&this.viewpoint==='pilot')Object.assign(this,this.firstLook());
    if(this.active&&this.available())this.viewer.camera.frustum.fov=this.fov*RAD;
  }
  setViewpoint(id='pilot'){
    if(!this.active)return false;
    const frame=seatFrame(id,this.profile);
    if(!frame)return false;
    this.lag=null;
    this.headHeight.heightCm=this.fitted=0;
    if(id==='pilot'&&this.available())Object.assign(frame,this.firstLook());
    Object.assign(this,frame);
    this.preset=id;
    // A change in where the pilot looks is not a change of seat.
    this.viewpoint=id==='overhead'?'pilot':id;
    if(this.available())this.viewer.camera.frustum.fov=frame.fov*RAD;
    return true;
  }
  poseForViewpoint(id,matrix,scale=1,profile=this.profile){
    const frame=seatFrame(id,profile);
    if(id==='pilot'&&frame&&this.available())Object.assign(frame,this.firstLook(profile));
    const pose=frame&&matrix&&Number.isFinite(scale)&&scale>0?worldPose(this.C,frame,matrix,scale):null;
    return pose&&{...pose,fov:frame.fov*RAD,near:.02};
  }
  // `keepPose` leaves the camera where the cockpit had it -- at the aircraft --
  // instead of putting it back where the pilot was standing before they got in.
  // Anyone leaving the cockpit to look at that same aircraft is about to fly the
  // camera there anyway, and putting it back first meant the view jumped to
  // wherever they had been -- the vertiport they were looking at -- and flew in
  // from there. The frustum and the camera inputs are the cockpit's own and are
  // always given back; only the pose is in question.
  exit(keepPose=false){
    if(this.saved&&this.available()){
      const {frustum,inputs,...pose}=this.saved;
      // The window may have another shape than when the pilot got in (a phone that was turned).
      if(frustum.aspectRatio)frustum.aspectRatio=this.viewer.camera.frustum.aspectRatio??frustum.aspectRatio;
      this.viewer.camera.frustum=frustum;
      Object.assign(this.viewer.scene.screenSpaceCameraController,inputs);
      // 2D/morphing owns its own pose; do not restore an ECEF 3D view into it.
      if(!keepPose&&this.viewer.scene.mode===this.C.SceneMode.SCENE3D)this.viewer.camera.setView(pose);
    }
    this.active=false;this.saved=null;this.entityId=null;this.hasEpoch=false;
    this.lag=null;this.lookTime=undefined;
  }
  destroy(){this.exit();this.destroyed=true;this.viewer=null;}
}
