// Read-only view of the exact displayed model frame; never a spring-arm target.
// Cesium 1.143 ModelUtility.getAxisCorrectionMatrix(Y, X) uses Y_UP_TO_Z_UP:
// the authored flight GLB [x,y,z] becomes [x,-z,y] before modelMatrix.
import {panelSurfaces, screenCorners} from './cockpit_projection.js';
const RAD=Math.PI/180;
// Desktop render review: a small downward head angle includes the full panel
// while keeping the horizon in view. This never changes the authored eye.
const DEFAULT_PITCH=-22*RAD;
const DEFAULT_FOV=78;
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
function seatFrame(id,profile){
  const overhead=id==='overhead'&&profile?.cockpit_module?.version?.startsWith('kp2a_');
  const view=overhead||id==='pilot'||id==='cabin'?profile:profile?.viewpoints?.find(v=>v.id===id);
  if(!finite3(view?.eye))return null;
  const frame=viewFrame(view,profile);
  return frame&&{...frame,eye:corrected(view.eye),yaw:id==='cabin'?Math.PI:0,
    pitch:overhead?67*RAD:id==='cabin'?-8*RAD:DEFAULT_PITCH,fov:overhead?90:DEFAULT_FOV};
}
function worldPose(C,frame,matrix,scale,heightCm=0){
  const {eye,forward,right,up,yaw,pitch}=frame;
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
function turnHead(head, dx, dy, sensitivity, minPitch, maxPitch) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(sensitivity)) return;
  const turn = 2 * Math.PI;
  head.yaw = ((head.yaw + dx * sensitivity + Math.PI) % turn + turn) % turn - Math.PI;
  head.pitch = clamp(head.pitch - dy * sensitivity, minPitch, maxPitch);
}

export class PilotHead {
  constructor(spanMeters, entryPitchDegrees = 0) {
    // Four steps above or below the design eye, scaled to the full-size or miniature aircraft.
    this.stepCm = clamp(Math.round(spanMeters / 2) || 1, 1, 5);
    this.limitCm = 4 * this.stepCm;
    this.heightCm = 0;
    this.faceForward();
    this.pitch = entryPitchDegrees * RAD;
  }
  faceForward() { this.yaw = 0; this.pitch = 0; }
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
    this.yaw = 0;
    this.pitch = DEFAULT_PITCH;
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
    turnHead(this, dx, dy, .003 * angleRatio, -85 * RAD, 85 * RAD);
  }
  raise(steps) {
    if (Number.isFinite(steps)) this.heightCm = clamp(this.heightCm + steps * this.stepCm, -this.limitCm, this.limitCm);
  }
}

// The mount stays on the airframe. Rebuild its local eye and look only when the pilot moves their head.
export function fixedPilotView(C, profile, scale = 1, pitchDegrees = 0) {
  const frame = seatFrame('pilot', profile);
  if (!frame) return null;
  const initialPitch = pitchDegrees * RAD;
  let local, lastHeight;
  const pose = {position: new C.Cartesian3(), direction: new C.Cartesian3(), up: new C.Cartesian3()};
  return (matrix, head) => {
    const yaw = head?.yaw ?? 0, pitch = head?.pitch ?? initialPitch, height = (head?.heightCm ?? 0) / 100;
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
    this.yaw=0;this.pitch=DEFAULT_PITCH;this.fov=DEFAULT_FOV;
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
    camera.frustum=camera.frustum.clone();camera.frustum.near=0.02;
    for(const key of inputKeys)inputs[key]=false;
    this.profile=profile;this.viewpoint='pilot';this.eye=corrected(profile.eye);Object.assign(this,frame);
    this.entityId=entityId;this.active=true;this.hasEpoch=false;this.headHeight=new PilotHead(spanMeters);this.resetLook();
    return true;
  }
  update({matrix,scale=1,epoch,continuity=true}={}){
    if(!this.active)return false;
    if(!this.available()){this.active=false;this.saved=null;this.entityId=null;return false;}
    if(this.viewer.scene.mode!==this.C.SceneMode.SCENE3D||continuity===false||
      !matrix||!Array.from({length:16},(_,i)=>matrix[i]).every(Number.isFinite)||
      !Number.isFinite(scale)||scale<=0||(this.hasEpoch&&epoch!==this.epoch)){
      this.exit();return false;
    }
    this.epoch=epoch;this.hasEpoch=true;
    const pose=worldPose(this.C,this,matrix,scale,this.headHeight.heightCm);
    if(!pose){this.exit();return false;}
    this.viewer.camera.setView({destination:pose.position,
      orientation:{direction:pose.direction,up:pose.up},endTransform:this.C.Matrix4.IDENTITY});
    return true;
  }
  look(dx,dy){
    // Leave a few degrees above the overhead switches. Even a pure
    // horizontal drag must preserve the pitch selected by the pilot.
    if(this.active)turnHead(this,dx,dy,.003,-55*RAD,(this.preset==='overhead'?75:65)*RAD);
  }
  zoom(delta,deltaMode=0){
    if(!this.active||!this.available()||!Number.isFinite(delta))return;
    const pixels=delta*(deltaMode===1?16:deltaMode===2?800:1);
    this.fov=clamp(this.fov+pixels*0.025,35,90);
    this.viewer.camera.frustum.fov=this.fov*RAD;
  }
  resetLook(){
    this.preset=this.viewpoint;
    this.yaw=0;this.pitch=DEFAULT_PITCH;this.fov=DEFAULT_FOV;
    if(this.active&&this.available())this.viewer.camera.frustum.fov=this.fov*RAD;
  }
  setViewpoint(id='pilot'){
    if(!this.active)return false;
    const frame=seatFrame(id,this.profile);
    if(!frame)return false;
    this.headHeight.heightCm=0;
    Object.assign(this,frame);
    this.preset=id;
    // A change in where the pilot looks is not a change of seat.
    this.viewpoint=id==='overhead'?'pilot':id;
    if(this.available())this.viewer.camera.frustum.fov=frame.fov*RAD;
    return true;
  }
  poseForViewpoint(id,matrix,scale=1,profile=this.profile){
    const frame=seatFrame(id,profile);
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
      this.viewer.camera.frustum=frustum;
      Object.assign(this.viewer.scene.screenSpaceCameraController,inputs);
      // 2D/morphing owns its own pose; do not restore an ECEF 3D view into it.
      if(!keepPose&&this.viewer.scene.mode===this.C.SceneMode.SCENE3D)this.viewer.camera.setView(pose);
    }
    this.active=false;this.saved=null;this.entityId=null;this.hasEpoch=false;
  }
  destroy(){this.exit();this.destroyed=true;this.viewer=null;}
}
