import {manualArrivalHolding} from '../operations/psu_pilot_guidance.js';
import {STANDING,heightOverGround} from '../../../../../platform/web/flight_readouts.js';
import {manualFlightTiming} from './cockpit_flight_progress.js';
import {observedCockpit,plannedGround,trackSpeed} from './cockpit_observed.js';
import {CockpitConsole,consoleSurface,CONSOLE_WIDTH,CONSOLE_HEIGHT,CONSOLE_FOCUS_WIDTH,CONSOLE_FOCUS_HEIGHT} from './cockpit_console.js';
import {surfaceChart} from './cockpit_surface.js';
import {SCREEN_WIDTH,SCREEN_HEIGHT} from './cockpit_instruments.js';
import {airframeFor} from './cockpit_airframes.js';
import {cockpitInstrumentState} from './cockpit_state.js';
import {cockpitWeather} from './cockpit_weather.js';
import {CockpitFascia} from './cockpit_fascia.js';
import {fittedCockpit} from '../../../../../platform/web/flight_instruments.js';
import {CockpitPanel} from './cockpit_panel.js';
const {SEAT,hasOverhead}=await import(import.meta.url.startsWith('file:')?'../../../../../visualization/web/cockpit_camera.js':'/visualization/cockpit_camera.js');
const {panelSurfaces}=await import(import.meta.url.startsWith('file:')?'../../../../../visualization/web/cockpit_projection.js':'/visualization/cockpit_projection.js');
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {lookThroughGlass,seatGlassShader,seatGlassUniforms,withSeatGlass} from '../../../flight_simulation/ui/seat_glass.js';
const assignChanged=(object,key,value)=>{if(object[key]!==value)object[key]=value;};
const SEAT_COVER_MS=150;
// How long the seat may be waited for: as long as a model may wait for its programs (entity_scene.js). It can be cancelled.
const SEAT_WAIT_MS=60000;
// The eye and glass travel in the same rigid cabin frame. World translation or
// aircraft yaw does not change their CSS projection. Unknown/non-rigid cameras
// keep the ordinary projection path rather than guessing their geometry.
function projectionKey(view,offset,shelf){
 // Input yaw and pitch are the goal. Until the head reaches it the actual
 // orientation changes even on frames with no further pointer events.
 if(view.embedded||view.camera.turning)return null;
 const c=view.camera,m=view.matrix,f=view.globe.viewer.camera.frustum;
 if(!Number.isFinite(c.yaw)||!Number.isFinite(c.pitch)||!c.eye?.every(Number.isFinite))return null;
 for(let a=0;a<3;a++)for(let b=a;b<3;b++){
  const dot=m[a*4]*m[b*4]+m[a*4+1]*m[b*4+1]+m[a*4+2]*m[b*4+2];
  if(!Number.isFinite(dot)||Math.abs(dot-(a===b?1:0))>1e-6)return null;
 }
 return JSON.stringify([c.yaw,c.pitch,c.eye,c.headHeight?.heightCm,c.forward,c.right,c.up,c.viewpoint,view.scale,
  f.near,f.far,f.fov,f.aspectRatio,f.xOffset,f.yOffset,
  offset.left,offset.top,offset.width,offset.height,shelf?.top,shelf?.height,
  view.panel.focusScreen,view.console?.focused,view.profile.screens]);
}
// Current observed contacts only; prediction paths belong to the radar panel.
export function navTraffic(items, ownId){
 return [...(items?.values()??[])].map(item=>item.entity).filter(e=>e&&e.entity_id!==ownId&&
  ['uam','aircraft','helicopter','drone'].includes(e.kind)&&Number.isFinite(e.latitude_deg)&&Number.isFinite(e.longitude_deg));
}
// Over the ground, or over the deck where there is one (app.js groundAt).
const heightOver=(groundAt,{longitude,latitude,altitude_m},{airborne,stage}={})=>heightOverGround({altitude_m,
 ground_m:groundAt?.(longitude,latitude),standing:airborne===false||STANDING.has(stage)});
// The plan as the displays follow it, with its heights and, on the spot, how fast it climbs or falls.
const planPoints=plan=>(plan.legs??[]).flatMap(({path=[],start_s,end_s})=>path.map(([longitude_deg,latitude_deg,altitude_m],i)=>({longitude_deg,latitude_deg,altitude_m,
 ...i&&path.length===2&&end_s>start_s&&{climb_mps:(altitude_m-path[0][2])/(end_s-start_s)}})));
// Application composition only: all pose and projection inputs come from the
// visualization layer. Optional external rendering is owned by visualization.
export class CockpitView {
 constructor({globe,Camera,Throttle,Stick,screenCorners,screenTransform,document=globalThis.document,readMission=()=>null,readClock=()=>null,readControls=()=>null,readManual=()=>null,readPsu=()=>null,onControl=()=>{},onGround=()=>{},onPsu=()=>{},onViewChange=()=>{},setPanelState=null,Cadence=null,weather=null,groundAt=()=>null,readFlown=()=>null,embedded=false}){
  Object.assign(this,{globe,screenCorners,screenTransform,document,readMission,readClock,onViewChange,weather,groundAt,readFlown});
  // Embedded: the same displays and switches in a pilot seat another scene moves (the drone
  // flight room). That scene owns the eye, the entry button and the pointer; this view only
  // draws and projects the panel (embedded_cockpit.js).
  this.embedded=Boolean(embedded);
  // The displays' turning parts between their full repaints: about thirty times a second, on whole
  // frames of the display (visualization/frame_cadence.js); every frame when no cadence was supplied.
  this.motionCadence=Cadence?new Cadence(30):null;this.motionDue=true;
  this.camera=new Camera(globe.C,globe.viewer);this.panel=new CockpitPanel({document,onViewpoint:id=>this.setCabinView(id),onPreviewSeat:id=>this.previewSeat(id),onOccupants:shown=>this.showOccupants(shown),onCameraChange:value=>this.changeExternalCamera(value),onPlayback:action=>this.playbackAction(action),onScreenFocus:()=>this.console?.setFocused(false)});
  this.readControls=readControls;this.readManual=readManual;this.readPsu=readPsu;this.onControl=onControl;
  // The thrust lever lives in the cabin, not on a page. It draws whatever the
  // throttle already is -- keyboard, stick or this hand -- so the three agree.
  this.throttle3d=Throttle?new Throttle(globe.C,globe.viewer.scene):null;
  this.stick3d=Stick?new Stick(globe.C,globe.viewer.scene):null;
  this.console=new CockpitConsole({document:this.document,onControl,onGround,onPsu:kind=>onPsu(kind),onFocus:()=>this.panel.setScreenFocus(null)});
  this.panel.root.append(this.console.root);
  this.hardware=this.panel.hardware=new CockpitFascia(this.panel,this.console,state=>{
   if(setPanelState?.(this.model,state))globe.viewer.scene.requestRender?.();
  });
  this.hardware.overheadSource=()=>{
   if(!this.active||this.camera.viewpoint!=='pilot')return null;
   const rig=this.single?globe.flightLayer:globe.items.get(this.entityId);
   return rig?.model===this.model?rig?.gear?.lamps:null;
  };
  this.hardware.requestLightFrame=()=>globe.viewer.scene.requestRender?.();
  this.panel.navAutopilot?.append(this.console.autopilotButton,this.console.holdAltitudeButton,this.console.holdPositionButton);
  this.panel.root.classList.add('cockpit-projected');
  if(this.embedded)this.panel.root.classList.add('cockpit-embedded');else document.body.append(this.panel.root);
  // The flight room that embeds this seat gives the low-battery warning itself.
  if(!this.embedded)this.panel.onBatteryLow=()=>soundCue('ntf.caution',{},document);
  for(const screen of Object.values(this.panel.screens))Object.assign(screen.style,{position:'absolute',width:`${SCREEN_WIDTH}px`,height:`${SCREEN_HEIGHT}px`,left:'0',top:'0',transformOrigin:'0 0',pointerEvents:'auto'});
  this.seatCurtain=document.createElement('div');this.seatCurtain.className='cockpit-seat-curtain';
  this.seatCurtain.setAttribute('aria-hidden','true');globe.viewer.container?.append(this.seatCurtain);
  if(this.embedded){this.removePost=globe.viewer.scene.postRender.addEventListener(()=>this.project());return;}
  this.button=document.getElementById('cockpit-view');this.button.onclick=()=>this.active?this.requestExterior():this.requestEntry();
  // The seat's sound is this button's only one. Where the seat is taken within the press (reduced
  // motion) the button is lit at once, and a press that lights a button would be heard a second time.
  this.button.setAttribute?.('data-sound','none');
  this.down=e=>{
   if(!this.active||e.button!==0)return;
   const box=globe.viewer.canvas.getBoundingClientRect?.()??{left:0,top:0};
   const at={x:e.clientX-box.left,y:e.clientY-box.top};
   const controls=this.manualControls();
   // Only a hand that is allowed to fly it may move it. With a stick attached
   // its own lever is the authority, and this one only reports.
   if(controls?.enabled&&controls.source!=='joystick'&&this.throttle3d?.grab(at,controls.throttle)){
    globe.viewer.canvas.setPointerCapture?.(e.pointerId);this.lever={id:e.pointerId,box};return;
   }
   if(controls?.enabled&&controls.source!=='joystick'&&this.stick3d?.grab(at,controls)){
    if(controls.source!=='screen')this.onControl?.('source','screen');
    globe.viewer.canvas.setPointerCapture?.(e.pointerId);this.stickHand={id:e.pointerId,box};return;
   }
   this.drag={id:e.pointerId,x:e.clientX,y:e.clientY};globe.viewer.canvas.setPointerCapture?.(e.pointerId);
  };
  this.move=e=>{
   if(!this.active)return;
   if(this.stickHand?.id===e.pointerId){const value=this.stick3d.move({x:e.clientX-this.stickHand.box.left,y:e.clientY-this.stickHand.box.top});if(value)this.onControl?.('stick',value);return;}
   if(this.lever?.id===e.pointerId){
    const value=this.throttle3d.move({x:e.clientX-this.lever.box.left,y:e.clientY-this.lever.box.top});
    if(value!==null)this.onControl?.('throttle',value);
    return;
   }
   if(this.drag?.id===e.pointerId){this.camera.look(e.clientX-this.drag.x,e.clientY-this.drag.y);this.drag.x=e.clientX;this.drag.y=e.clientY;}
  };
  this.up=()=>{if(this.stickHand)this.onControl?.('stick',{x:0,y:0});this.stickHand=null;this.stick3d?.release();this.drag=null;this.lever=null;this.throttle3d?.release();};
  const canvas=globe.viewer.canvas;canvas.addEventListener('pointerdown',this.down);canvas.addEventListener('pointermove',this.move);canvas.addEventListener('pointerup',this.up);canvas.addEventListener('pointercancel',this.up);canvas.addEventListener('lostpointercapture',this.up);
  this.removePost=globe.viewer.scene.postRender.addEventListener(()=>{this.project();this.presentSeat();});
 }
 setCabinView(id,now=performance.now()){
  if(!this.active)return;
  if(id==='overhead'){
   if(!this.profile?.cockpit_module?.version?.startsWith('kp2a_'))return;
   this.panel.setScreenFocus(null);
   this.console.setFocused(null);
  }
  const pose=this.camera.poseForViewpoint(id,this.matrix,this.scale);
  if(!pose)return;
  this.coverSeat(id,pose,now);
  if(this.seatHandoff.readyAt<=now)this.applySeat();
 }
 previewSeat(id,now=performance.now()){
  if(this.seatHandoff||!this.active)return;
  if(!id||id===(this.camera.preset??this.camera.viewpoint)){
   if(this.seatPreview){this.globe.finishCabinPreload?.();this.seatPreview=null;}
   return;
  }
  const pose=this.camera.poseForViewpoint(id,this.matrix,this.scale);
  if(!pose)return;
  this.seatPreview={until:now+1250};this.globe.prepareCabinView?.(pose,now);
 }
 coverSeat(id,pose,now){
  const reduced=this.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
  const animated=this.seatCurtain&&!reduced;
  // Keep an already darkening canvas dark across rapid changes of mind.
  const readyAt=animated?(this.seatHandoff?.readyAt??now+SEAT_COVER_MS):now;
  this.seatPreview=null;this.seatHandoff={id,readyAt,committed:false};
  if(animated){
   this.seatCurtain.style.opacity='1';
   if(this.panel.root)this.panel.root.style.opacity='0';
  }
  if(pose)this.globe.prepareCabinView?.(pose,now);
  this.globe.viewer?.scene?.requestRender?.();
 }
 applySeat(){
  const handoff=this.seatHandoff;if(!handoff||handoff.committed)return;
  if(handoff.exterior){
   this.seatHandoff=null;this.globe.finishCabinPreload?.();this.exit(true,true,handoff.track);
   this.seatHandoff=handoff;handoff.committed=true;return;
  }
  if(!this.camera.setViewpoint(handoff.id)){this.clearSeat();return;}
  this.hideScreens();this.panel.setViewpointLabel(handoff.id);this.showOccupants(this.panel.occupantsShown);
  handoff.committed=true;
 }
 presentSeat(){
  if(this.seatHandoff?.committed)this.clearSeat();
 }
 // The outer shell as it is seen from the seat (seat_glass.js). The aircraft keeps its rotors' shader inside the one it
 // wears for the time somebody sits there; KP-2A clears its own glass. The curtain covers the change.
 wearSeatShell(inside){
  const worn=this.seatShell,model=this.model,C=this.globe.C;
  // Rotors that start to turn bring a shader of their own: it is taken in here with the next frame.
  if(inside&&worn&&worn.model===model&&model.customShader===worn.shader)return;
  if(worn&&!worn.model.isDestroyed?.()){
   if(worn.model.customShader===worn.shader)worn.model.customShader=worn.before;
   if(worn.sky)worn.model.imageBasedLighting.imageBasedLightingFactor=worn.sky;
  }
  this.seatShell=null;
  const before=model?.customShader;
  if(!inside||!model||model.isDestroyed?.()||!C?.CustomShader||before?.uniforms?.u_kp2Lamps)return;
  const shader=before?new C.CustomShader({mode:before.mode,lightingModel:before.lightingModel,translucencyMode:before.translucencyMode,
   // The uniforms are the same objects, so what turns the rotors goes on reaching them.
   uniforms:{...before.uniforms,...seatGlassUniforms(C)},varyings:before.varyings,vertexShaderText:before.vertexShaderText,
   fragmentShaderText:withSeatGlass(before.fragmentShaderText)}):seatGlassShader(C);
  lookThroughGlass(shader,true);
  model.customShader=shader;
  // No light is baked into the cabin of an own design: the sky would shine on its panel as if it stood outside.
  const light=this.single&&this.singlePlan?.aircraft?.electric_visual?model.imageBasedLighting:null;
  const sky=light?C.Cartesian2.clone(light.imageBasedLightingFactor):null;
  if(light)light.imageBasedLightingFactor=new C.Cartesian2(.25,.25);
  this.seatShell={model,before,shader,sky};
  // A new shader starts at full panel light: the knob is read again.
  this.hardware?.light?.();
 }
 clearSeat(){
  if(!this.seatHandoff)return;
  this.seatHandoff=null;this.globe.finishCabinPreload?.();
  if(this.seatCurtain)this.seatCurtain.style.opacity='0';
  if(this.panel.root)this.panel.root.style.opacity='';
 }
 requestExterior(now=performance.now(),{track=true}={}){
  if(!this.active||this.seatHandoff?.exterior)return;
  // Stream the exterior orbit while the current cabin is still visible.
  const g=this.globe,sample=this.single?g.flightLayer?.sample:null;
  const item=!this.single&&g.operationsView?g.items.get(this.entityId):null;
  const pose=(sample||item)?g.cabinExteriorPose?.(sample,this.camera.saved?.frustum,item,this.returnOffset):null;
  if(!pose)this.globe.finishCabinPreload?.();
  this.coverSeat(null,pose,now);this.seatHandoff.exterior=true;this.seatHandoff.track=track;
  // Heard as the curtain starts to cover, once: a second request while it covers returned above.
  soundCue('trn.seat',{variant:'out'},this.document);
  if(this.seatHandoff.readyAt<=now)this.applySeat();
 }
 showOccupants(shown){
  const C=this.globe.C;if(!this.model?.ready||this.model.isDestroyed?.()||!this.profile?.occupant_nodes?.length)return;
  const ownSeat=this.profile.viewpoints?.find(v=>v.id===this.camera.viewpoint)?.occupant_node;
  this.model.aerodtOwnSeat=this.active?ownSeat:null;this.model.aerodtPreview=shown;
  // Whoever sits in the pilot's seat does not see a pilot sitting in it (cabin_passengers.js).
  const seatOf=this.model;seatOf.aerodtPilotView=()=>this.active&&this.model===seatOf&&(this.camera.viewpoint??'pilot')==='pilot';
  for(const [i,name] of this.profile.occupant_nodes.entries()){
   const node=this.model.getNode(name);if(!node)continue;
   const visible=(shown||(this.model.aerodtCabinSeats??[]).includes(i))&&name!==ownSeat;
   if(visible){const scale=1/(this.profile.occupant_default_scale??.0001);node.matrix=C.Matrix4.multiplyByScale(node.originalMatrix,new C.Cartesian3(scale,scale,scale),new C.Matrix4());node.aerodtSized=true;}
   node.show=visible;
  }
 }
 prepareCabinModels(now){
  if(now-(this.lastCabinPrepare??-Infinity)<500)return;this.lastCabinPrepare=now;
  this.preparedCabins??=new WeakSet();
  const prepare=(model,profile)=>{
   if(!model?.ready||!model.getNode||model.isDestroyed?.()||this.preparedCabins.has(model)||!profile?.occupant_nodes)return;
   // Default preview is off. Avoid issuing tiny occupant draw calls on every aircraft.
   if(!model.aerodtCabinSeats&&(model!==this.model||!this.panel.occupantsShown))for(const name of profile.occupant_nodes){const n=model.getNode(name);if(n)n.show=false;}
   this.preparedCabins.add(model);
  };
  for(const item of this.globe.items.values())prepare(item.model,this.globe.entityScene.assets.get(item.assetId)?.cockpit);
  const l=this.globe.flightLayer;if(l?.model)prepare(l.model,l.asset?.()?.cockpit);
 }
 async changeExternalCamera(value){
  if(!value.enabled){this.externalCamera?.stop();return;}
  try{
   if(!this.externalCamera){
    // Drawn from the map's own scene rather than a second context: every tile,
    // building and aircraft the map holds is in the image, nothing is loaded
    // twice, and no program is linked twice (shared_view_camera.js).
    this.externalModule??=import('/visualization/shared_view_camera.js');
    const {SharedViewCamera}=await this.externalModule;
    if(!this.active||!this.panel.cameraEnabled)return;
    this.externalCamera??=new SharedViewCamera(this.globe,this.panel.cameraCanvas,state=>this.panel.setCameraStatus(state),{cockpit:true,cleanFrame:true});
   }
   this.externalCamera.set({enabled:this.panel.cameraEnabled,mode:this.panel.cameraMode});
  }catch{this.panel.setCameraStatus({text:'카메라 모듈 불러오기 실패',age:'NO VIDEO'});}
 }
 // A control lease belongs to an aircraft, not to a camera mode.
 dockControls(){
  const controls=this.readControls?.();
  if(!controls)return null;
  const owner=controls.entity_id??'preview:selected-flight';
  const viewed=this.active?(this.single?'preview:selected-flight':this.entityId):this.globe.selected;
  return {...controls,viewingOther:Boolean(viewed&&viewed!==owner)};
 }
 manualControls(){
  const controls=this.readControls?.();
  if(!controls)return null;
  if(!this.active)return controls;
  const owner=controls.entity_id??'preview:selected-flight';
  return owner===(this.single?'preview:selected-flight':this.entityId)?controls:null;
 }
 manualFrame(){
  const frame=this.readManual?.();
  return this.manualControls()&&frame?.sample&&frame?.plan?frame:null;
 }
 // What the menu 시점 can set in the seat (/visualization/flight_views.js viewChoices); the flight room says the same of its own.
 adjustments(){
  if(!this.active)return null;
  const {camera,profile,panel}=this,head=camera.headHeight,at=camera.preset??camera.viewpoint,pilot=camera.viewpoint==='pilot';
  return {looks:['pilot',...(hasOverhead(profile)?['overhead']:[]),'cabin',...(profile?.viewpoints?.length?['seat']:[])],at:at.startsWith?.('seat_')?'seat':at,
   panels:pilot?panelSurfaces(profile).map(screen=>screen.id):[],units:pilot?panel.units:null,light:pilot?this.hardware?.brightness:null,
   people:!pilot&&profile?.occupant_nodes?.length?panel.occupantsShown===true:undefined,
   eye:pilot?{value:head.heightCm,min:-head.limitCm,max:head.limitCm}:null,lens:{value:camera.fov,min:SEAT.min,max:SEAT.max}};
 }
 get active(){return this.camera.active;}
 get entityId(){return this.camera.entityId;}
 look(dx,dy){this.camera.look(dx,dy);}
 resetLook(){
  const overhead=this.camera.preset==='overhead';
  this.camera.resetLook();
  if(overhead)this.panel.setViewpointLabel('pilot');
 }
 zoom(delta,mode){this.camera.zoom(delta,mode);}
 eligible(item){
  const g=this.globe,asset=g.entityScene.assets.get(item?.assetId),e=item?.entity;
  return Boolean(asset?.cockpit&&e&&!item.failed&&
   (!asset.flight_visual||e.source==='scenario'||e.kind==='uam'&&e.source==='physical_uam')&&
   g.entityScene.layers[e.kind]?.visible!==false&&g.entityScene.layers[e.kind]?.showModels!==false);
 }
 usable(item){
  return this.eligible(item)&&item.modelVariant!=='distant'&&!item.modelPartsPending&&item.modelTexturesReady!==false&&
    item.model?.ready===true&&item.model.show!==false&&!item.model.isDestroyed?.();
 }
 requestEntry(now=performance.now(),{single=false}={}){
  const g=this.globe;if(g.entryActive||g.transitioning||g.sceneMode==='2d')return false;
  const item=single?null:g.items.get(g.selected),l=g.flightLayer;
  if(this.active){
   if(single&&this.single||!single&&item?.entity.entity_id===this.entityId){this.requestExterior(now);return true;}
   this.exit(false,true);
  }
  if(this.pendingEntry){
   const same=this.pendingEntry.selected===g.selected&&(item?this.pendingEntry.item===item:this.pendingEntry.plan===l?.plan);
   this.cancelEntry();if(same)return true;
  }
  const live=Boolean(item);if(live?!this.eligible(item):!this.singleEligible())return false;
  this.pendingEntry={item:live?item:null,plan:live?null:l.plan,assetId:live?item.assetId:l.plan.aircraft?.asset_id,
   selected:g.selected,continuity:live?item.entity.continuity_id:null,deadline:now+SEAT_WAIT_MS,nextPrepare:now};
  this.button.textContent='조종석 준비 중 (취소)';this.button.setAttribute('aria-busy','true');this.button.disabled=false;this.advanceEntry(now);return true;
 }
 cancelEntry(){
  this.pendingEntry=null;this.clearSeat();this.button.textContent='조종석';this.button.setAttribute('aria-busy','false');
 }
 advanceEntry(now){
  const p=this.pendingEntry;if(!p)return;
  const g=this.globe,l=g.flightLayer,i=p.item;
  if(now>=p.deadline){
   this.cancelEntry();g.onWarning?.('조종석 모델 준비 시간 초과, 다시 시도 필요');return;
  }
  if(g.entryActive||g.transitioning||g.sceneMode==='2d'||g.selected!==p.selected||
    (i?(g.items.get(p.selected)!==i||!this.eligible(i)||i.assetId!==p.assetId||i.entity.continuity_id!==p.continuity):
     (l?.plan!==p.plan||l.plan.aircraft?.asset_id!==p.assetId||!l.sample?.position||l.visible===false||l.display?.aircraft===false||l.modelFailed))){
   this.cancelEntry();return;
  }
  if(!(i?this.usable(i):this.singleUsable())){
   if(this.seatHandoff)this.clearSeat();
   if(now>=p.nextPrepare){p.nextPrepare=now+250;if(i)g.prepareModel?.(p.selected,now);else void l.loadModel?.();}
   return;
  }
  if(!this.seatHandoff){
   const model=i?i.model:l.model,profile=i?g.entityScene.assets.get(i.assetId).cockpit:l.asset().cockpit;
   const pose=this.camera.poseForViewpoint?.('pilot',model.modelMatrix,model.scale??1,profile);
   if(pose)this.coverSeat('pilot',pose,now);
  }
  // Heard as the curtain starts to cover (sound plan 8.5), once for an entry however often its
  // model wavers under the curtain. A wait given up before this frame has made no sound.
  if(!p.sounded){p.sounded=true;soundCue('trn.seat',{},this.document);}
  if(this.seatHandoff&&now<this.seatHandoff.readyAt)return;
  this.pendingEntry=null;this.button.setAttribute('aria-busy','false');
  if(this.seatHandoff)this.seatHandoff.committed=true;
  if(!(i?this.enter():this.enterSingle()))this.cancelEntry();
 }
 playbackSources(){
  const d=this.document,manualFleet=Boolean(this.readControls?.()?.entity_id?.startsWith('scenario:'));
  const single=!manualFleet&&(this.single||(!this.active&&!this.globe.items.get(this.globe.selected)&&this.singleUsable()));
  const playing=single?d.getElementById('plan-play')?.getAttribute('aria-pressed')==='true':d.getElementById('scenario-console')?.getAttribute('data-state')==='playing';
  return {playing,manualFleet,button:d.getElementById(single?'plan-play':playing?'scenario-pause':'scenario-play'),
    rate:single ? d.getElementById('flight-mini-rate') ?? d.getElementById('plan-rate') : d.getElementById('scenario-mini-speed'),clock:d.getElementById(single?'plan-clock':'scenario-clock')};
 }
 playbackAction(action){
  const source=this.playbackSources(),button=action==='toggle'?source.button:action==='rate'?source.rate:null;
  const manual=this.readControls?.();
  if((this.active||this.panel.dockAvailable)&&(!manual||(source.manualFleet&&action==='toggle'))&&button&&!button.disabled)button.click();
 }
 syncPlayback(now){
  if(!this.panel.setPlayback||!this.document.getElementById||now-(this.lastPlaybackPaint??-Infinity)<100)return;
  this.lastPlaybackPaint=now;const s=this.playbackSources();
  this.panel.setPlayback({enabled:Boolean(s.clock&&s.button),time:s.clock?.textContent??'—',playing:s.playing,
    speed:s.manualFleet?'×1 (수동 고정)':s.rate?.textContent??'×1',manualFleet:s.manualFleet,canToggle:Boolean(s.button&&!s.button.disabled),canRate:!s.manualFleet&&Boolean(s.rate&&!s.rate.disabled)});
 }
 hideNameplates(){
  const labels=this.globe.entityScene.layers.uam?.labels;
  this.nameplateState={labels,shown:labels?.show,flightHidden:this.globe.flightLayer?.cockpitLabelsHidden};
  // Collection visibility survives per-entity show writes and LOD recreation.
  if(labels)labels.show=false;
  this.globe.flightLayer?.setCockpitLabelsHidden?.(true);
 }
 restoreNameplates(){
  const saved=this.nameplateState;if(!saved)return;
  if(saved.labels&&!saved.labels.isDestroyed?.())saved.labels.show=saved.shown;
  this.globe.flightLayer?.setCockpitLabelsHidden?.(saved.flightHidden??false);
  this.nameplateState=null;
 }
 singleEligible(){
  const l=this.globe.flightLayer;
  return Boolean(l?.plan&&l.sample?.position&&l.visible!==false&&l.display?.aircraft!==false&&!l.modelFailed&&l.asset()?.cockpit);
 }
 singleUsable(){
  const l=this.globe.flightLayer;
  return this.singleEligible()&&l.model?.ready===true&&!l.modelPartsPending&&l.model.show!==false&&l.modelTexturesReady!==false;
 }
 enterSingle(){
  const g=this.globe,l=g.flightLayer;
  if(this.active&&this.single){this.exit(true);return true;}
  if(!this.singleUsable()||g.entryActive||g.transitioning||g.sceneMode==='2d')return false;
  this.returnOffset=g.operationsView?g.cabinReturnOffset(null,l.sample):null;
  g.stopTracking();
  const profile=fittedCockpit(l.asset().cockpit);
  if(!this.camera.enter({entityId:'preview:selected-flight',profile,spanMeters:l.asset().flight_visual?.size_m??l.asset().size_m}))return false;
  this.button.disabled=false;this.button.textContent='추적';this.button.setAttribute('aria-pressed','true');
  this.single=true;this.singlePlan=l.plan;this.profile=profile;this.model=l.model;{const seatOf=this.model;if(seatOf)seatOf.aerodtPilotView=()=>this.active&&this.model===seatOf&&(this.camera.viewpoint??'pilot')==='pilot';}this.assetId=l.plan.aircraft?.asset_id;
  this.hideNameplates();this.panel.open();this.hideScreens();this.panel.setCabin?.(this.profile,this.assetId);this.showOccupants(false);this.lastState=-Infinity;this.document.body.classList.add('cockpit-active');this.updateSingle(performance.now());if(this.active)this.onViewChange?.();return this.active;
 }
 updateSingle(now){
  const g=this.globe,l=g.flightLayer;
  if(!this.singleUsable()||l.plan!==this.singlePlan||l.model!==this.model||l.plan.aircraft?.asset_id!==this.assetId){this.exit();return;}
  if(this.seatHandoff?.readyAt<=now)this.applySeat();
  if(!this.active)return;
  this.matrix=l.model.modelMatrix;this.scale=l.model.scale??1;
  if(!this.camera.update({matrix:this.matrix,scale:this.scale,now,still:g.reducedMotion,epoch:this.singlePlan})){this.exit();return;}
  this.wearSeatShell(true);
  const s=l.sample,p=s.position;
  // No PSU serves a planned flight until one is connected: its page is not shown before.
  const psu=this.manualControls()?this.readPsu?.():null;
  // A plan that flies itself moves the stick and the lever as an observed aircraft does.
  this.updateHardware(s.manual?null:observedCockpit(s,s,null,airframeFor(this.assetId)?.maxRpm).controls);
  this.paintConsole(now,{controls:s.manual?this.manualControls():null,dockControls:this.dockControls(),ground:s.ground_handling??(s.manual?null:plannedGround(l.plan,s,l.cabinNow)),telemetry:s.manual?s:{...s,airborne:s.airborne??s.kind==='air'},chart:this.lastChart,psu,psuless:!psu});
  if(now>=this.lastState&&now-this.lastState<100&&s.time_s>=this.lastReplayTime){this.paintMotion('preview:selected-flight',s);return;}
  this.lastState=now;this.lastReplayTime=s.time_s;
  this.paintManual(s,l.plan,now,'preview:selected-flight');
 }
 paintManual(s,plan,now,id){
  if(this.lastManualId===id&&this.lastManualPlan===plan&&now>=this.lastManualPaint&&now-this.lastManualPaint<100&&s.time_s>=this.lastManualTime){this.paintMotion(id,s);return;}
  this.lastManualId=id;this.lastManualPlan=plan;this.lastManualPaint=now;this.lastManualTime=s.time_s;
  const g=this.globe,p=s.position,psu=s.manual&&this.manualControls()?this.readPsu?.():null;
  this.track=s.manual?null:trackSpeed(this.track,s);
  this.panel.update({entity:{...s,entity_id:id,kind:'uam',ground_speed_mps:s.ground_speed_mps??this.track?.speed,vertical_speed_mps:s.vertical_speed_mps??(Number.isFinite(s.velocity_ned_mps?.[2])?-s.velocity_ned_mps[2]:this.track?.climb),
    orientation_source:Number.isFinite(s.pitch_deg)&&Number.isFinite(s.roll_deg)?'attitude':'ground_track',
    latitude_deg:p.latitude,longitude_deg:p.longitude,altitude_m:p.altitude_m,height_m:heightOver(this.groundAt,p,s),recorded_speed_mps:s.speed_mps,airborne:typeof s.airborne==='boolean'?s.airborne:s.kind==='air'?true:undefined},
   telemetry:{rotor_radps:s.rotor_radps,tilt_deg:s.tilt_deg,battery_soc_pct:s.battery_pct,mode:s.mode,flight_phase:s.stage_label??s.stage},
   mission:{origin:plan.departure?.name||plan.departure?.vertiport,origin_id:plan.departure?.vertiport,origin_name:g.vertiportLayer?.records?.get(plan.departure?.vertiport)?.name||plan.departure?.name,
     timing:manualFlightTiming({entityId:id,detail:this.readMission?.(id),psu,plan,sample:s}),
     holding:Boolean(manualArrivalHolding(psu)||s.hold?.mode==='position'),
     surface:(this.lastChart=surfaceChart(g.vertiportLayer?.records,{latitude_deg:p.latitude,longitude_deg:p.longitude,stage:s.stage,airborne:s.airborne,manual:s.manual},plan,null,psu)),destination:plan.arrival?.name||plan.arrival?.vertiport,destination_id:plan.arrival?.vertiport,destination_name:g.vertiportLayer?.records?.get(plan.arrival?.vertiport)?.name||plan.arrival?.name,phase:s.stage,route_points:planPoints(plan),flown:s.manual?undefined:this.readFlown?.()??undefined},
   stateTime:s.time_s,epoch:plan,stale:false,nearby:navTraffic(g.items,id)},now);
 }
 // Prime font fallback, text shaping and the actual instrument layouts once behind
 // the opening cover. Keep the dock, panel state, audio and camera untouched.
 prepareInstruments(){
  const {root,screens}=this.panel;
  if(this.embedded||this.instrumentsPrepared||!root.hidden||!root.isConnected||this.panel.destroyed)return;
  const controls=this.hardware.prepare();
  const hidden=[...Object.values(screens),this.console.root,...controls].filter(node=>node.hidden);
  const {visibility}=root.style,inert=root.inert;
  try{
   root.inert=true;root.style.visibility='hidden';root.hidden=false;
   for(const node of hidden)node.hidden=false;
   // One synchronous layout, with no frame in which a control can be drawn or hit.
   this.instrumentsPrepared=root.getBoundingClientRect().width>0;
  }finally{
   root.hidden=true;
   for(const node of hidden)node.hidden=true;
   root.style.visibility=visibility;root.inert=inert;
  }
 }
 enter(){
  const g=this.globe,item=g.items.get(g.selected),profile=fittedCockpit(g.entityScene.assets.get(item?.assetId)?.cockpit);
  if(!this.usable(item))return this.enterSingle();
  if(g.entryActive||g.transitioning||g.sceneMode==='2d')return false;
  this.returnOffset=g.operationsView?g.cabinReturnOffset(item):null;
  g.stopTracking();g.detailId=null;
  if(!this.camera.enter({entityId:g.selected,profile,spanMeters:g.entityScene.sizeOf?.(item.assetId,true)}))return false;
  this.profile=profile;this.assetId=item.assetId;this.model=item.model;{const seatOf=this.model;if(seatOf)seatOf.aerodtPilotView=()=>this.active&&this.model===seatOf&&(this.camera.viewpoint??'pilot')==='pilot';}this.continuity=item.entity.continuity_id;this.hideNameplates();this.panel.open();this.hideScreens();this.panel.setCabin?.(this.profile,this.assetId);this.showOccupants(false);this.document.body.classList.add('cockpit-active');this.button.textContent='추적';
  this.button.setAttribute('aria-pressed','true');this.update(performance.now());if(this.active)this.onViewChange?.();return this.active;
 }
 // The displays' turning parts (horizon, bank, heading rose) at this frame's pose, on the frames
 // their full repaint is held (CockpitPanel.paintMotion).
 paintMotion(id,pose){if(this.motionDue)this.panel.paintMotion?.(id,pose);}
 update(now){
  // Asked on every frame so the cadence knows the display's pace.
  this.motionDue=this.motionCadence?this.motionCadence.due(now):true;
  if(this.seatPreview&&now>=this.seatPreview.until)this.previewSeat(null,now);
  const controls=this.manualControls();
  // The flight bar already provides playback on the map. The cockpit opens
  // its own controls when seated, when a vehicle is selected or under manual control.
  const dockAvailable=Boolean(this.readControls?.()||this.globe.items.get(this.globe.selected)?.entity?.kind==='uam');
  this.panel.setDockAvailable?.(dockAvailable);
  this.console?.updateControls?.(this.dockControls());this.panel.setManualMode?.(Boolean(this.readControls?.()));
  this.prepareCabinModels(now);
  if(this.active||dockAvailable)this.syncPlayback(now);
  if(this.single&&this.active){this.updateSingle(now);return;}
  const g=this.globe,item=g.items.get(this.entityId),selected=g.items.get(g.selected);
  if(!this.active){
   if(this.panel.active)this.exit();
   if(this.pendingEntry){this.advanceEntry(now);return;}
   const disabled=(selected?!this.eligible(selected):!this.singleEligible())||g.sceneMode==='2d';
   if(this.button.disabled!==disabled)this.button.disabled=disabled;
   return;
  }
  if(!this.usable(item)||item.assetId!==this.assetId||item.model!==this.model||fittedCockpit(g.entityScene.assets.get(item.assetId)?.cockpit)!==this.profile||g.selected!==this.entityId||item.entity.continuity_id!==this.continuity||g.entityScene.layers[item.entity.kind]?.visible===false||g.entityScene.layers[item.entity.kind]?.showModels===false){this.exit();return;}
  if(this.seatHandoff?.readyAt<=now)this.applySeat();
  if(!this.active)return;
  g.entityScene.refreshPosition(item,now);this.matrix=g.entityScene.matrix(item);this.scale=item.model.scale??1;
  if(!this.camera.update({matrix:this.matrix,scale:this.scale,now,still:g.reducedMotion,epoch:g.entityScene.samples.epoch})){this.exit();return;}
  this.wearSeatShell(true);
  const manual=this.manualFrame();
  if(manual){
   this.updateHardware(controls);
   this.paintConsole(now,{controls,dockControls:this.dockControls(),ground:manual.sample.ground_handling,plan:manual.plan,telemetry:manual.sample,chart:this.lastChart,psu:this.manualControls()?this.readPsu?.():null});
   this.paintManual(manual.sample,manual.plan,now,this.entityId);return;
  }
  const observed=observedCockpit(item.entity,g.entityScene.samples.telemetryAt(this.entityId,g.entityScene.samples.renderTime(this.entityId),{}),this.readMission(this.entityId),airframeFor(this.assetId)?.maxRpm);
  this.updateHardware(observed.controls);
  this.paintConsole(now,{controls:null,dockControls:this.dockControls(),ground:observed.ground,telemetry:observed.telemetry,attitude:item.entity,chart:this.lastChart,stale:item.entity.stale===true||item.entity.quality==='stale',psu:this.manualControls()?this.readPsu?.():null});
  if(now-(this.lastState??-Infinity)<100){
   if(!this.motionDue)return;
   // The same sampled heading and attitude the full repaint shows, at this frame's time.
   const samples=g.entityScene.samples,time=samples.renderTime(this.entityId),t=samples.telemetryAt(this.entityId,time,{});
   const sampled=key=>Number.isFinite(item.entity[key])&&Number.isFinite(t?.[key])?t[key]:undefined;
   this.paintMotion(this.entityId,{heading_deg:samples.headingAt(this.entityId,time),pitch_deg:sampled('pitch_deg'),roll_deg:sampled('roll_deg')});
   return;
  }
  this.lastState=now;
  const samples=g.entityScene.samples,time=samples.renderTime(this.entityId),t=samples.telemetryAt(this.entityId,time,{}),entity={...item.entity};
  const heading=samples.headingAt(this.entityId,time),display={...t,heading_deg:heading};
  const xyz=samples.positionAt?.(this.entityId,time);
  if(xyz?.every(Number.isFinite)){
   const C=g.C,carto=C.Cartographic.fromCartesian(C.Cartesian3.fromArray(xyz));
   if(carto)Object.assign(display,{latitude_deg:carto.latitude*180/Math.PI,longitude_deg:carto.longitude*180/Math.PI,altitude_m:carto.height});
  }
  const instrumentState=cockpitInstrumentState({entity,display,stateTime:time,epoch:samples.epoch,
   missionDetail:this.readMission(this.entityId),clock:this.readClock?.(this.entityId),stale:entity.stale===true,
   nearby:navTraffic(g.items,this.entityId),
   resolveWaypoint:id=>{const p=g.routeLayer?.placed?.get(id);return p?{latitude_deg:p.latitude,longitude_deg:p.longitude,altitude_m:p.height,name:p.name??id}:null;}});
  this.lastStale=instrumentState.stale;
  const seen=instrumentState.entity;
  seen.height_m=heightOver(this.groundAt,{latitude:seen.latitude_deg,longitude:seen.longitude_deg,altitude_m:seen.altitude_m},{airborne:seen.airborne,stage:entity.flight_phase});
  instrumentState.mission.surface=this.lastChart=surfaceChart(g.vertiportLayer?.records,instrumentState.entity,null,this.readMission(this.entityId));
  instrumentState.mission.destination_name=g.vertiportLayer?.records?.get(instrumentState.mission.destination_id)?.name||instrumentState.mission.destination_name;
  instrumentState.mission.origin_name=g.vertiportLayer?.records?.get(instrumentState.mission.origin_id)?.name||instrumentState.mission.origin_name;
  this.panel.update(instrumentState,now);
 }
 // The screens have nowhere to be until the first projection. Left as they
 // are, opening the panel paints them at their own layout size across the
 // corner of the map for the frame before the postRender that places them —
 // which is why only the very first entry shows it: after that they still
 // carry the matrix the last one left on them. `project` shows them again.
 hideScreens(){this.hardware?.hide();this.projectionCache=null;this.lastConsolePaint=-Infinity;this.revealStart=null;this.reduceMotion=this.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;this.stick3d?.hide();this.throttle3d?.hide();if(this.console)this.console.root.hidden=true;this.lastChart=null;this.lastStale=false;for(const node of Object.values(this.panel.screens??{}))if(node)node.hidden=true;}
 // Text/history follows the existing MFD cadence, not the GPU frame rate.
 // Permission/pending/phase changes bypass it; camera, hardware and input do not.
 paintConsole(now,state){
  const c=state.controls,p=state.psu,t=state.telemetry;
  const key=JSON.stringify([this.entityId,Boolean(c),c?.active,c?.enabled,c?.pending,c?.source,c?.mode,
   c?.autopilotPending,c?.holdPending,c?.groundSupported,c?.groundChargeSupported,c?.nextFlightSupported,
   c?.autopilotSupported,t?.airborne,t?.autopilot?.enabled,t?.hold?.mode,
   state.stale,state.ground?.phase,state.ground?.available,state.ground?.readOnly,
   p?.pending,p?.stale,p?.error,p?.procedure]);
  if(key===this.consolePaintKey&&now>=this.lastConsolePaint&&now-this.lastConsolePaint<100)return;
  this.consolePaintKey=key;this.lastConsolePaint=now;
  if(this.weather&&this.hardware?.active){
   const plan=this.single?this.singlePlan:state.plan;
   const pose=state.attitude??t;
   const heading=pose?.orientation_source==='attitude'||(Number.isFinite(pose?.pitch_deg)&&Number.isFinite(pose?.roll_deg))
     ?pose.heading_deg:null;
   state={...state,weather:cockpitWeather(this.weather,{atmosphere:this.globe.sceneAtmosphere,plan,heading,
     wind:this.single?this.globe.flightLayer?.sample?.wind_ned_mps:null,
     clock:plan?null:this.readClock?.(this.entityId)})};
  }
  this.console?.update(state);this.hardware?.refresh();
 }
 updateHardware(observed=null){
  if(this.hardware){
   if((this.camera.viewpoint??'pilot')==='pilot')this.hardware.mount(this.profile);
   else this.hardware.hide();
  }
  // Scene primitives must be moved before draw, alongside the cabin camera.
  // Updating them in postRender leaves them a frame behind a climbing aircraft.
  // The lever is placed from the cabin's own frame, so it rides the aircraft
  // the same way the screens do and needs no separate anchor.
  const held=observed??this.manualControls();
  // An embedded seat is given its hands; it has no lease of its own to read them from.
  this.panel.setControlInputs?.(this.embedded?held?.hands:this.manualControls());
  // A recorded mount is physical even on a run without inceptor samples.
  // Leave its lever at rest with the readout dashed. Never turn it into an input.
  const mounts=this.profile?.controls,visible=!this.console?.focused&&!this.camera?.viewpoint?.startsWith('seat_');
  this.throttle3d?.update({matrix:this.matrix,scale:this.scale,profile:this.profile,
   throttle:held?.throttle,visible:visible&&Boolean(held||mounts?.throttle)});
  this.stick3d?.update({matrix:this.matrix,scale:this.scale,profile:this.profile,
   controls:held??{enabled:false},visible:visible&&Boolean(held||mounts?.stick)});
 }
 // Start at the first valid projection, not panel.open(): slow model loading
 // must not consume the fade before the instruments reach their cabin surface.
 revealScreen(node,now){
  this.revealStart??=now;
  const t=this.reduceMotion?1:Math.max(0,Math.min(1,(now-this.revealStart)/600));
  const opacity=t*t*(3-2*t);
  assignChanged(node.style,'opacity',String(opacity));assignChanged(node,'inert',t<1);assignChanged(node.style,'pointerEvents',t<1||node===this.console?.root||node===this.hardware?.root||node===this.hardware?.clockGlass||node===this.hardware?.standby?'none':'auto');
  if(t<1)this.globe.viewer.scene.requestRender?.();
 }
 project(now=performance.now()){
  if(!this.active||!this.matrix){this.stick3d?.hide();this.throttle3d?.hide();return;}
  if(this.globe.watchActive&&this.revealStart==null&&!this.single&&!this.embedded&&
     !this.externalCamera?.enabled&&!this.panel.focusScreen&&!this.console?.focused&&!this.manualControls()){
   // A fast pilot request can commit while the map still shows the old
   // neighbourhood. Do not draw instruments over that still. Its existing
   // watch keeps rendering until release, independent of the panel.
   if(this.globe.heldPicture?.watch)return;
   // The first fade sample is transparent. Use the next frame's camera
   // for the expensive layout. An entry cancelled under cover needs none.
   if(!this.reduceMotion&&this.seatHandoff?.id==='pilot'&&this.seatHandoff.committed){
    this.revealStart=now;this.globe.viewer.scene.requestRender?.();return;
   }
  }
  if(this.externalCamera?.enabled)this.externalCamera.update({matrix:this.matrix,scale:this.scale,profile:this.profile,assetId:this.assetId,entityId:this.entityId,model:this.model,radius:this.model?.boundingSphere?.radius,stale:this.globe.items.get(this.entityId)?.entity?.quality==='stale'},performance.now());
  const g=this.globe,C=g.C,v=g.viewer,cam=v.camera,offset=v.canvas.getBoundingClientRect();
  // On the map the panel layer covers the window; embedded, it is a clipped layer of the host's
  // own stage, so the screens are placed from that layer's corner.
  const origin=this.embedded?this.panel.root.getBoundingClientRect():{left:0,top:0};
  const dashboard=(this.panel.focusScreen||this.console?.focused)?this.document.getElementById?.('aircraft-dashboard'):null;
  const shelf=dashboard&&!dashboard.hidden?dashboard.getBoundingClientRect?.():null;
  const key=projectionKey(this,offset,shelf),cached=this.projectionCache;
  if(key!==null&&cached?.key===key&&cached.profile===this.profile){
   for(const node of cached.nodes)if(!node.hidden)this.revealScreen(node,now);
   return;
  }
  // Cesium reads canvas.clientWidth/clientHeight for each projected corner.
  // Revealing one MFD before projecting the next forces the browser to lay
  // out its contents synchronously, once per panel on a fresh cockpit view.
  this.hardware?.refresh();
  const placements=[];
  const world=p=>C.Matrix4.multiplyByPoint(this.matrix,new C.Cartesian3(p[0]*this.scale,-p[2]*this.scale,p[1]*this.scale),new C.Cartesian3());
  for(const screen of [...this.profile.screens,...(consoleSurface(this.profile)?[consoleSurface(this.profile)]:[]),...(this.hardware?.surfaces??[])]){
   const isConsole=screen.id==='console',node=isConsole?this.console?.root:screen.node??this.panel.screens[screen.id];if(!node)continue;
   const focused=isConsole?this.console.focused:this.panel.focusScreen===screen.id;
   const placement={node,focused,transform:null};placements.push(placement);
    if(screen.node&&(this.panel.focusScreen||this.console?.focused))continue;
    const width=isConsole?(focused?CONSOLE_FOCUS_WIDTH:CONSOLE_WIDTH):screen.pixelWidth??SCREEN_WIDTH;
    const height=isConsole?(focused?CONSOLE_FOCUS_HEIGHT:CONSOLE_HEIGHT):screen.pixelHeight??SCREEN_HEIGHT;
   if(focused){
    const top=offset.top+16,bottom=Math.min(offset.top+offset.height-16,shelf?.height>0?shelf.top-16:Infinity);
    const room=Math.max(100,bottom-top),scale=Math.max(.2,Math.min(1.4,(offset.width-32)/width,room/height));
    placement.transform=`translate(${offset.left-origin.left+(offset.width-width*scale)/2}px,${top-origin.top+(room-height*scale)/2}px) scale(${scale})`;
    continue;
   }
   // CSS instrument surfaces have no scene depth: never draw them through seats.
   if(this.camera.viewpoint?.startsWith('seat_'))continue;
   const corners=(this.screenCorners(screen)??[]).map(world);let valid=corners.length===4;
   for(const p of corners)if(C.Cartesian3.dot(C.Cartesian3.subtract(p,cam.positionWC,new C.Cartesian3()),cam.directionWC)<=cam.frustum.near+.005)valid=false;
   if(valid){const normal=C.Cartesian3.cross(C.Cartesian3.subtract(corners[1],corners[0],new C.Cartesian3()),C.Cartesian3.subtract(corners[0],corners[3],new C.Cartesian3()),new C.Cartesian3());if(C.Cartesian3.dot(normal,C.Cartesian3.subtract(cam.positionWC,corners[0],new C.Cartesian3()))<=0)valid=false;}
   const points=valid?corners.map(p=>C.SceneTransforms.worldToWindowCoordinates(v.scene,p)):[];
   const matrix=points.length===4&&points.every(Boolean)?this.screenTransform(points.map(p=>[p.x+offset.left-origin.left,p.y+offset.top-origin.top]),width,height):null;
   if(matrix)placement.transform=`matrix3d(${matrix.join(',')})`;
  }
  for(const {node,focused,transform} of placements){
   assignChanged(node.style,'zIndex',focused?'3':'0');assignChanged(node,'hidden',transform===null);
   if(transform!==null){this.revealScreen(node,now);assignChanged(node.style,'transform',transform);}
  }
  this.projectionCache=key===null?null:{key,profile:this.profile,nodes:placements.map(p=>p.node)};
 }
 // Leaving to look at this same aircraft keeps the camera where the cockpit had
 // it, so the view leaves from the aircraft. An exit nobody asked for -- the
 // model gone, the flight over -- still puts the camera back where the pilot
 // was, because there is nothing left to look at where it is standing.
 exit(follow=false,keepPose=follow,track=true){
  if(this.seatPreview){this.globe.finishCabinPreload?.();this.seatPreview=null;}
  if(this.pendingEntry)this.cancelEntry();if(this.seatHandoff)this.clearSeat();
  this.hideScreens();this.console?.close();this.showOccupants(false);this.wearSeatShell(false);if(this.model)this.model.aerodtOwnSeat=null;const id=this.entityId,single=this.single;this.single=false;this.singlePlan=null;this.camera.exit(keepPose);this.restoreNameplates();if(this.drag){try{this.globe.viewer.canvas.releasePointerCapture?.(this.drag.id);}catch{}}this.up?.();this.throttle3d?.remove();this.stick3d?.remove();this.lastState=-Infinity;this.panel.close();this.document.body.classList.remove('cockpit-active');
  this.button.textContent='조종석';this.button.setAttribute('aria-pressed','false');
  const item=this.globe.items.get(id);if(item)this.globe.entityScene.applyVisibility(item,true);
  const returned=follow&&this.globe.operationsView&&this.globe.leaveCabinForTracking(item,single?this.globe.flightLayer?.sample:null,this.returnOffset,
    this.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true,track);
  this.returnOffset=null;
  if(returned){this.onViewChange?.();return;}
  if(follow&&single&&this.globe.flightLayer?.sample){this.globe.flyToFlight(this.globe.flightLayer.sample);this.globe.followFlight(this.globe.flightLayer.sample);}
  else if(follow&&item)this.globe.focus(true,undefined,{departure:true});
  if(follow)this.onViewChange?.();
 }
 destroy(){
  if(this.embedded){this.hideScreens();this.seatCurtain.remove();this.externalCamera?.destroy();this.removePost?.();this.stick3d?.destroy();this.throttle3d?.destroy();this.console?.destroy();this.panel.destroy();this.camera.destroy();return;}
  this.exit();this.seatCurtain.remove();this.externalCamera?.destroy();this.removePost?.();const c=this.globe.viewer.canvas;for(const [k,f] of [['pointerdown',this.down],['pointermove',this.move],['pointerup',this.up],['pointercancel',this.up],['lostpointercapture',this.up]])c.removeEventListener(k,f);this.button.onclick=null;this.stick3d?.destroy();this.throttle3d?.destroy();this.console?.destroy();this.panel.destroy();this.camera.destroy();}
}
