// World-space annotations obey depth: aircraft and opaque geometry occlude them.
// Draws one planned flight and the aircraft flying it: the whole route as a
// line coloured by stage, and the aircraft itself — the same quad tiltrotor
// model the simulation flies — turned to its heading and pitched along its
// path, with its name and a drop line to the ground beneath it.
//
// The plan is drawn once when it is shown; playing it only writes a position
// and a matrix, so a frame costs nothing and scrubbing backwards is as smooth
// as playing. Nothing here decides where the aircraft is — the panel samples
// the plan and hands over a position.
//
// The model is a picked primitive like the ones in the entity scene, so a
// click on the aircraft answers with the flight it belongs to. Until the model
// has loaded — or if it fails — the marker point carries it, so the flight is
// never invisible.
import {shedSnow} from './snow_spray.js';
import {showSnow} from './aircraft_snow.js';
import {showCabin,showDoors,cabinAt,manualCabinAt} from './cabin_passengers.js';
import {ManualTurnaround} from './manual_turnaround.js';
import {plannedSkidPose,SkidCarrier} from './skid_carrier.js';
import {StandCable} from './charging_cables.js';
import {loadVisualModel,visualModelScale} from './visual_asset_loader.js';
import {stageAirframe} from './parallel_shader_compile.js';
import {rateOf, tiltOf, flightSpinOf} from './rotor_spin.js';
import {RotorObservationPose as RotorSpin} from './rotor_observation_pose.js';
import {GearPose,gearInput} from './gear_pose.js';
import {ControlSurfacePose} from './control_surface_pose.js';
import {PassengerBoardingLayer, boardingWindow, walkersAt} from './passenger_boarding.js';
import {composeAircraftLabel,uamPhaseName} from './entity_labels.js';
import {NameplateCollection,PLATE_HEIGHT,PLATE_PADDING} from './entity_nameplates.js';
import {handheld} from './memory_class.js';
import {FarAircraft} from './far_aircraft.js';
import {PATH_WIDTH, STAGE_COLORS} from './flight_stages.js';
export {PATH_WIDTH, STAGE_COLORS};
export const VEHICLE_PIXELS = 15;
// A glTF in this library is loaded forward-axis X, but a heading frame points
// its +Y along the heading; the model is turned back by this quarter to fly
// the path it is on. displayHeading does the same for the live entity scene.
export const MODEL_HEADING_OFFSET_DEG = 90;
// A planned flight is local infrastructure like the route it follows: past
// this camera distance it goes, with the rest of the UAM network.
export const VISIBLE_METRES = 260000;
export const LABEL_FAR_METRES = VISIBLE_METRES;
// Support points measured on both grounded KP-2 flight GLBs at a 13.2 m
// span (+X nose, +Z up). The culling sphere includes the full span in every
// direction and can put a cruise label hundreds of pixels below the wheels.
const KP2_PROFILE = [
  [-5.03,2.1,5.26],[-4,2.2,5.35],                 // tail
  [-1.9,6.35,4.85],[-.5,6.6,4.9],[.7,6.55,2.9],   // wings
  [4.6,2.95,4.45],[4.6,4.35,3.5],[5.03,3,2.95],   // forward rotors
  [-4.3,.1,2.65],[.4,1.6,0],[4.2,.25,0],           // fuselage and gear
];
function kp2LabelBounds(span) {
  const k=span/13.2;
  return {centre:{x:0,y:0,z:2.675*k},profile:KP2_PROFILE.flatMap(([x,y,z])=>
    [{x:x*k,y:y*k,z:z*k},{x:x*k,y:-y*k,z:z*k}])};
}
const BOX_CORNERS = [-1,1].flatMap(x=>[-1,1].flatMap(y=>[-1,1].map(z=>({x,y,z}))));
// CSS pixels (not drawing-buffer pixels) keep placement stable at every DPR.
export function flightLabelOffset(C, scene, model, position, result = new C.Cartesian2(), scratch = {}, extent = null) {
  result.x=0; result.y=-16;
  scratch.obscured=false;
  scratch.profileProjected=false;
  if (!model?.ready || !model.show || !position || !C.SceneTransforms?.worldToWindowCoordinates) return result;
  const sphere=model.boundingSphere, camera=scene.camera;
  if (!sphere || !Number.isFinite(sphere.radius) || sphere.radius<=0 || !camera?.upWC) return result;
  const project=C.SceneTransforms.worldToWindowCoordinates;
  const origin=project(scene,position,scratch.origin ??= new C.Cartesian2());
  const profile=C.Matrix4?.multiplyByPoint && model.modelMatrix && extent?.profile;
  const anchor=profile ? C.Matrix4.multiplyByPoint(model.modelMatrix,extent.centre,scratch.mid ??= new C.Cartesian3()) : sphere.center;
  const centre=project(scene,anchor,scratch.centre ??= new C.Cartesian2());
  if (!origin || !centre) return result;
  let top=Infinity,bottom=-Infinity,left=Infinity,rightEdge=-Infinity;
  const p=scratch.point ??= new C.Cartesian3(), out=scratch.out ??= new C.Cartesian2();
  const local=scratch.local ??= new C.Cartesian3(), rotated=scratch.rotated ??= new C.Cartesian3();
  const {rightWC:right,upWC:up,directionWC:forward}=camera, r=sphere.radius;
  for (const point of profile || BOX_CORNERS) {
    const {x,y,z}=point;
    if (profile) {
      C.Matrix4.multiplyByPoint(model.modelMatrix,point,p);
    } else if (extent?.length && C.Matrix4?.multiplyByPointAsVector) {
      local.x=x*extent.length/2;local.y=y*extent.width/2;local.z=z*extent.height/2;
      C.Matrix4.multiplyByPointAsVector(model.modelMatrix,local,rotated);
      for (const axis of ['x','y','z']) p[axis]=sphere.center[axis]+rotated[axis];
    } else for (const axis of ['x','y','z']) p[axis]=sphere.center[axis]+r*(x*right[axis]+y*up[axis]+z*forward[axis]);
    const screen=project(scene,p,out);
    if(screen && Number.isFinite(screen.y) && Number.isFinite(screen.x)){
      top=Math.min(top,screen.y);bottom=Math.max(bottom,screen.y);
      left=Math.min(left,screen.x);rightEdge=Math.max(rightEdge,screen.x);
    }
  }
  if (!Number.isFinite(top)) return result;
  result.x=centre.x-origin.x;
  result.y=Math.max(30,top-12)-origin.y;
  const width=scene.canvas?.clientWidth,height=scene.canvas?.clientHeight;
  if(width>0 && height>0){
    const pad=8,half=(scratch.labelWidth??96)/2;
    const x=Math.min(width-pad-half,Math.max(pad+half,centre.x));
    // When zoomed beyond the KP-2 roofline, yield instead of flipping under the aircraft.
    const y=profile || top-12>=pad+PLATE_HEIGHT ? top-12 : bottom+12+PLATE_HEIGHT;
    scratch.obscured=width<2*(half+pad)||y>height-pad||y<pad+PLATE_HEIGHT||
      left>width||rightEdge<0||top>height||bottom<0;
    if(!scratch.obscured){
      result.x=x-origin.x;result.y=y-origin.y;
      scratch.profileProjected=Boolean(profile);
    }
  }
  return result;
}

function syncLabelVisibility(layer) {
  const label=layer.flightName?.label;
  if(label)label.show=!layer.cockpitLabelsHidden&&layer.visible&&layer.display?.aircraft!==false&&Boolean(layer.labelHasText);
}

// Keep a 0.23 px margin across a rounding boundary. A camera pan or a new
// sample can still move the label any distance in the current frame.
function stablePixel(value,previous) {
  return Math.abs(value-previous)<0.73 ? previous : Math.round(value);
}

// Cesium places glyphs with integer pixel offsets from a fractional world
// projection. Cancel only that fraction in the eye plane, preserving depth.
function alignFlightName(C,scene,label,position,offset,scratch,active) {
  const {camera,canvas}=scene;
  if(active && scene.mode===C.SceneMode?.SCENE3D && camera?.frustum?.getPixelDimensions &&
      canvas?.clientWidth>0 && canvas.clientHeight>0){
    const delta=C.Cartesian3.subtract(position,camera.positionWC,scratch.delta??=new C.Cartesian3());
    const depth=C.Cartesian3.dot(delta,camera.directionWC);
    if(depth>0){
      const metres=camera.frustum.getPixelDimensions(canvas.clientWidth,canvas.clientHeight,depth,1,scratch.metres??=new C.Cartesian2());
      const {x,y}=scratch.origin,ax=Math.round(x),ay=Math.round(y);
      scratch.snapX=stablePixel(x+offset.x,scratch.snapX);
      scratch.snapY=stablePixel(y+offset.y,scratch.snapY);
      offset.x=scratch.snapX-ax;offset.y=scratch.snapY-ay;
      const shift=scratch.shift??=new C.Cartesian3();
      shift.x=(ax-x)*metres.x;shift.y=(y-ay)*metres.y;
      label.eyeOffset=shift;
      return;
    }
  }
  if(scratch.snapX!==undefined){
    scratch.snapX=scratch.snapY=undefined;
    scratch.shift.x=scratch.shift.y=0;
    label.eyeOffset=scratch.shift;
  }
}

const HAND_MODES={multirotor:'수직 비행',transition:'전환 중',fixed_wing:'순항'};
export class FlightLayer {
  // `chargerCabinet(connection)` answers where a charging station stands (VertiportLayer.chargerCabinet).
  constructor(C, viewer, {assets = () => null, onWarning = () => {}, deferLabelLayout = false, chargerCabinet = () => null,
    watchBytes, clock = () => (globalThis.performance?.now?.() ?? Date.now())} = {}) {
    this.watchBytes=watchBytes;
    this.C = C; this.entities = viewer.entities; this.scene = viewer.scene;
    this.plateHost=handheld()?viewer.container??null:null;
    this.assets = assets; this.onWarning = onWarning;this.turnaround=new ManualTurnaround(C,viewer,{assets,warning:onWarning});
    this.cable=new StandCable(C,viewer.scene,chargerCabinet);
    this.plan = null; this.owned = []; this.vehicle = null; this.visible = true;
    this.model = null; this.modelLoading = false; this.modelFailed = false;
    this.far = undefined; this.farMark = null;
    this.modelLoadGeneration = 0;
    this.models = viewer.scene.primitives.add(new C.PrimitiveCollection());
    this.sample = null;
    // The propellers, once a model that has them is loaded, and the real
    // instant the last frame was drawn — the blades turn in real seconds, so
    // playing at sixteen times speed does not spin them sixteen times faster.
    this.rotors = null; this.rotorSpec = null; this.rotorsChecked = false; this.spunAt = 0;
    this.clock = clock;
    this.labelOffset=new C.Cartesian2(0,-16); this.labelScratch={}; this.statusWord=word=>word;
    // Camera changes must reposition the name even when playback is paused.
    this.removeLabelFrame=this.scene.preRender?.addEventListener(()=>{
      if(!this.vehicle&&!this.model)return;
      // Initial model readiness is independent of playback. Apply the pose
      // once even while paused; do not advance blade phase in this callback.
      if (this.attachRotors()) this.scene.requestRender?.();
      if(this.gearSpec&&!this.gearChecked&&this.model?.ready&&this.sample?.position){
        this.updateGear(this.markerPosition);
        this.model.modelMatrix=this.matrixFor(this.sample,this.markerPosition);
      }
      this.updateCarrier();
      this.syncFlightPoint();
      if(!deferLabelLayout)this.updateLabelLayout();
      this.updateControlSurfaces();
      this.passengers?.update(this.sample?.time_s,!this.sample?.manual&&this.visible&&this.display?.passengers!==false);
      this.turnaround?.update(this.sample,this.model,this.assets(this.plan?.aircraft?.asset_id),this.plan,this.visible&&this.display?.passengers!==false);
      this.updateCabin();
      this.updateCable();
    });
  }
  // The place at a stand whose stair hand is drawn at work with the passengers of this flight, or null.
  get stairHand() {
    const {plan,sample}=this;
    if(!this.passengers?.crew?.model.show||!sample)return null;
    const end=plan.alighting&&!(sample.time_s<=plan.legs[0].end_s)?plan.arrival:plan.departure;
    return end?`stair:${end.vertiport}:${end.gate}`:null;
  }
  // Plugged in while the plan charges, its light white once the battery is as full as planned.
  updateCable() {
    const at=this.sample?.position,leg=this.plan?.legs?.[this.sample?.leg_index],port=this.plan?.arrival?.vertiport;
    const shown=at&&!this.sample.manual&&this.sample.stage==='charge'&&leg?.charger&&port&&this.model?.ready&&this.model.show;
    if(!shown&&!this.cable.key)return;
    this.cable.update(shown?{vertiport_id:port,charger_id:leg.charger,state:this.sample.time_s<leg.end_s?'charging':'complete',
      longitude_deg:at.longitude,latitude_deg:at.latitude,heading_deg:this.sample.heading_deg??0,deck_m:at.altitude_m,
      profile:this.assets(this.plan.aircraft?.asset_id)?.cockpit?.charging_port}:null);
  }
  color(css, alpha) {return this.C.Color.fromCssColorString(css).withAlpha(alpha);}
  within(far = VISIBLE_METRES) {return new this.C.DistanceDisplayCondition(0, far);}
  add(description) {
    const entity = this.entities.add(description);
    entity.show = this.visible;
    this.owned.push(entity);
    return entity;
  }
  clear() {
    // A prior plan's asynchronous model may still resolve after this reset.
    // Give the next plan its own load slot without letting that result attach.
    this.modelLoadGeneration++;
    this.modelTransfer?.abort();this.modelTransfer=null;
    this.modelLoading = false;
    this.turnaround?.clear();this.cable?.destroy();
    this.carrier?.destroy();this.carrier=null;this.carrierPose=null;this.carrierFrame=null;
    this.surfaces=null;this.surfaceSpec=null;
    this.gear=this.gearSpec=this.gearState=null;this.gearChecked=false;this.gearTime=null;this.gearDropM=0;
    this.passengers?.destroy(); this.passengers=null;
    if(this.flightName)this.names.remove(this.flightName.label);
    this.flightName=null;this.labelScratch={};
    this.dropFarPicture();
    for (const entity of this.owned) this.entities.remove(entity);
    this.owned = []; this.vehicle = null; this.sample = null; this.snowCover = null;
    this.markerPosition=null;this.markerColor=null;this.pointFollowsModel=false;
    this.lastLabelX=undefined; this.lastLabelY=undefined;
    this.lastLabelShown=undefined; this.labelHasText=undefined;
    this.labelBoundsAbort?.abort(); this.labelBoundsAbort=null; this.labelExtent=null;
    this.rotors?.detach();
    if (this.model) {this.models.remove(this.model); this.model = null;}
    this.rotors = null; this.rotorSpec = null; this.rotorsChecked = false; this.spunAt = 0;
    this.modelFailed = false;
  }
  // The asset that draws this aircraft, from the catalogue the page loaded.
  asset(plan=this.plan) {
    const wanted = plan?.aircraft?.asset_id;
    const personal=plan?.aircraft?.electric_visual;
    if(personal?.id===wanted && /^lab_[0-9a-f]{24}$/.test(wanted)){
      const uri='/api/v1/flight-lab/models/'+wanted+'.glb';
      if(personal.model_url!==uri)return null;
      // With seats the design has a cockpit; a plan made before 26 December 2026 has none in its record.
      return {id:wanted,uri,size_m:personal.extent_m,label_bounds:personal.label_bounds,
        ...(personal.cockpit?{cockpit:personal.cockpit}:{}),
        rotors:{electric:true,axis:'y',tilt:personal.tilt,
        nodes:personal.propellers.map(({node,turn})=>({name:node,turn}))}};
    }
    const asset = wanted ? this.assets(wanted) : null;
    return asset?.flight_visual ? {...asset, ...asset.flight_visual, metadata_uri: null} : asset;
  }
  // Position and attitude as one matrix: the heading it is flying, the pitch
  // of the path it is on, and the size of a real air taxi.
  //
  // The quarter turn is the library's model convention, the same one
  // displayHeading applies to every aircraft in the entity scene: a frame
  // built from a heading puts its +Y along that heading, while a glTF loaded
  // forward-axis-X flies along +X. Without it the aircraft crabs ninety
  // degrees to the right of the path it is on.
  matrixFor(sample,world=null) {
    const C = this.C, at = sample.position;
    const position = world??C.Cartesian3.fromDegrees(at.longitude, at.latitude, at.altitude_m);
    const hpr = new C.HeadingPitchRoll(C.Math.toRadians((sample.heading_deg || 0) - MODEL_HEADING_OFFSET_DEG),
      C.Math.toRadians(sample.pitch_deg || 0), C.Math.toRadians(sample.roll_deg || 0));
    // This is only the pose. loadModel applies the catalog's metre scale to
    // the same grounded rig used by scheduled flights and the Physical twin.
    const frame=C.Transforms.headingPitchRollToFixedFrame(position, hpr);
    const reference=this.plan?.aircraft?.electric_visual?.clearance_m;
    if(Number.isFinite(reference)&&reference>0){
      const lift=C.Cartesian3.fromElements(0,0,reference,this.designLift??=new C.Cartesian3());
      C.Matrix4.multiplyByTranslation(frame,lift,frame);
    }
    if(this.gearDropM>0 && sample===this.sample){
      const offset=C.Cartesian3.fromElements(0,0,-this.gearDropM,this.gearOffset??=new C.Cartesian3());
      C.Matrix4.multiplyByTranslation(frame,offset,frame);
    }
    if(this.carrierPose && sample===this.sample){
      // The rig stays on the deck. Only the airframe rises with the shoes.
      this.carrierFrame=C.Matrix4.clone(frame,this.carrierFrame??new C.Matrix4());
      const lift=C.Cartesian3.fromElements(0,0,this.carrierPose.lift_m,this.gearOffset??=new C.Cartesian3());
      C.Matrix4.multiplyByTranslation(frame,lift,frame);
    }
    return frame;
  }
  updateCarrier(){
    const pose=this.model?.show&&this.carrierFrame?this.carrierPose:null;
    if(!pose && !this.carrier?.model?.show)return;
    const unit=this.carrier??=new SkidCarrier(this.C,this.scene);
    unit.update(pose,this.markerPosition,this.gearSpec,this.model?.scale??1,this.carrierFrame,
      this.plan.aircraft.asset_id,this.sample.time_s);
  }
  watchModel(listener) {
    this.onTransfer=listener;
    return ()=>{if(this.onTransfer===listener)this.onTransfer=null;};
  }
  async readModel(plan,asset,matrix,signal) {
    // The full cabin can take longer than a fleet exterior on the same
    // connection. Give it the first-frame deadline and release it on exit.
    const stop=this.onTransfer&&this.watchBytes?.(asset.uri,this.onTransfer);
    try{
      return await loadVisualModel(this.C,asset,{aerodtFlight:{kind:'vehicle',plan:plan.vehicle?.id}},
        matrix,60000,visualModelScale(this.assets(plan.aircraft?.asset_id),{flight:true}),
        {signal,scene:this.scene,rotors:asset.rotors});
    }finally{stop?.();}
  }
  // Only the approved plan's rig. Parsing may overlap the flight calculation,
  // but the scene owns no new primitive until the resolved pose exists.
  prepareModel(plan,profiles) {
    this.preparedModel?.release();
    const controller=new AbortController();
    const entry={assetId:plan.aircraft?.asset_id,vehicle:plan.vehicle?.id,controller};
    // Cockpit metadata can change both the file and its version. Starting
    // against the provisional URI would download the whole rig twice.
    const begin=()=>{
      if(this.preparedModel!==entry)return;
      const asset=this.asset(plan);
      if(!asset?.uri)return;
      entry.uri=asset.uri;
      entry.pending=this.readModel(plan,asset,this.C.Matrix4?.IDENTITY,controller.signal).catch(()=>null);
    };
    entry.release=()=>{
      if(this.preparedModel!==entry)return;
      this.preparedModel=null;
      controller.abort();
      entry.pending?.then(model=>model?.destroy());
    };
    this.preparedModel=entry;
    if(profiles)profiles.then(begin,begin);else begin();
    return entry.release;
  }
  async loadModel() {
    const asset = this.asset();
    if (!asset?.uri || this.model || this.modelLoading || this.modelFailed || !this.sample) return;
    this.modelLoading = true;
    const loadingPlan = this.plan;
    const loadingGeneration = this.modelLoadGeneration;
    try {
      const entry=this.preparedModel;
      const match=entry&&entry.uri===asset.uri&&entry.assetId===loadingPlan.aircraft?.asset_id&&entry.vehicle===loadingPlan.vehicle?.id;
      const controller=this.modelTransfer=match?entry.controller:new AbortController();
      let model;
      if(match){
        this.preparedModel=null;
        model=await entry.pending;
        if(!model&&(this.plan!==loadingPlan||this.modelLoadGeneration!==loadingGeneration))return;
      }else entry?.release();
      model??=await this.readModel(loadingPlan,asset,this.matrixFor(this.sample),controller.signal);
      if (!this.plan || this.plan !== loadingPlan || this.modelLoadGeneration !== loadingGeneration) {
        model.destroy(); return;
      }
      model.show = this.visible&&this.display?.aircraft!==false;
      model.modelMatrix=this.matrixFor(this.sample);
      this.model = this.models.add(model);
      this.materialProgress=null;
      this.modelPartsPending=stageAirframe(this.C,this.scene,model,()=>{
        if(this.model===model)this.modelPartsPending=false;
      },{transparentParts:()=>this.rotors?.stagingSweeps(),onMaterials:(ready,total)=>{
        if(this.model===model)this.materialProgress={ready,total};
      }});
      this.modelTexturesReady=model.ready===true||model.incrementallyLoadTextures===false||!model.texturesReadyEvent;
      model.texturesReadyEvent?.addEventListener(()=>{
        if(this.model===model){this.modelTexturesReady=true;this.scene.requestRender?.();}
      });
      void this.loadLabelExtent(asset,model);
      // The propellers are found once the model is ready, not now: a model that
      // has only just been parsed has no runtime nodes to look up yet.
      this.rotorSpec = asset?.rotors?.nodes?.length ? asset.rotors : null;
      this.surfaceSpec=asset?.rotors?.control_surfaces;this.surfaces=null;
      this.gearSpec=asset?.landing_gear;this.gearChecked=false;
      this.gear=null;this.gearDropM=0;this.gearTime=null;this.gearState=null;
      this.rotors = null; this.rotorsChecked = false;
      model.readyEvent?.addEventListener(()=>{
        if(this.model===model&&this.sample){this.spinRotors(this.sample);this.updateCabin();}
      });
      this.syncFlightPoint();
      model.errorEvent.addEventListener(() => {
        if (this.model !== model || this.modelLoadGeneration !== loadingGeneration) return;
        this.modelFailed = true;
        this.syncFlightPoint();
        this.onWarning('비행체 3D 모델 오류, 위치 점으로 표시');
      });
    } catch {
      if (this.plan !== loadingPlan || this.modelLoadGeneration !== loadingGeneration) return;
      this.modelFailed = true;
      this.onWarning('비행체 3D 모델 불러오기 실패, 위치 점으로 표시');
    } finally {
      if (this.modelLoadGeneration === loadingGeneration) {this.modelLoading = false;this.modelTransfer=null;}
    }
  }
  // The plan to draw, or null to take it off the map. Returns how many legs
  // were drawn, so the caller can say so.
  show(plan) {
    this.clear();
    this.plan = plan ?? null;
    if (!this.plan) return 0;
    if((this.plan.boarding ?? this.plan.alighting)?.count>0 && (this.plan.boarding ?? this.plan.alighting).count<=8)
      this.passengers=new PassengerBoardingLayer(this.C,this.scene,this.plan,this.assets,this.onWarning);
    const C = this.C;
    let drawn = 0;
    for (const leg of this.plan.legs ?? []) {
      const points = (leg.path ?? []).filter(point => Array.isArray(point) && point.length >= 3);
      if (points.length < 2) continue;
      // A leg that stands still is a dot on a map, not a line; its height
      // change is worth a vertical stroke instead.
      const still = points.every(point => point[0] === points[0][0] && point[1] === points[0][1]);
      const css = STAGE_COLORS[leg.stage] ?? '#e6f7fb';
      this.add({polyline: {
        positions: points.map(([lon, lat, alt]) => C.Cartesian3.fromDegrees(lon, lat, alt)),
        width: still ? 2 : PATH_WIDTH, material: this.color(css, still ? .55 : .9),
        arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()},
        aerodtFlight: {kind: 'leg', stage: leg.stage}});
      drawn++;
    }
    // The aircraft: a point, its name, and a line down to the ground so its
    // height over the city reads at a glance.
    const start = this.plan.legs?.[0]?.path?.[0] ?? [0, 0, 0];
    const at = C.Cartesian3.fromDegrees(start[0], start[1], start[2]);
    // The line down to the ground moves with every sample. Another pair of points is another shape to Cesium: the line
    // is taken out of its batch, made anew by a worker and put back, in every frame of a flight that plays. Under a
    // property that says it may change it is drawn as a line that moves, and only its two points are sent.
    const ends = C.CallbackProperty ? [at, at] : null;
    this.vehicle = {ends,
      marker: this.add({position: at, aerodtFlight: {kind: 'vehicle', plan: this.plan.vehicle?.id},
        point: {pixelSize: VEHICLE_PIXELS, color: this.color('#ffffff', 1),
          outlineColor: this.color('#06121a', .9), outlineWidth: 2,
          disableDepthTestDistance: 0, distanceDisplayCondition: this.within()}}),
      drop: this.add({polyline: {positions: ends ? new C.CallbackProperty(() => ends, false) : [at, at], width: 1.5,
        material: C.PolylineDashMaterialProperty
          ? new C.PolylineDashMaterialProperty({color: this.color('#ffffff', .5), dashLength: 10})
          : this.color('#ffffff', .5),
        arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}}),
    };
    this.addFarPicture();
    // Its name is the plate the aircraft of a day carry. An entity's label samples its world position on the
    // data-source tick, before a late pose can reach the model; the plate takes its position directly and still
    // obeys depth, distance and marker picking.
    if(C.BillboardCollection){
      if(!this.names){
        this.names=new NameplateCollection(C,{scene:this.scene,document:globalThis.document,overlay:this.plateHost});
        this.names.setStatusWords(this.statusWord);
        this.models.add(this.names.billboards);
      }
      const label=this.names.add({text:this.callsign,id:this.vehicle.marker,position:at,
        pixelOffset:new C.Cartesian2(0,-16),disableDepthTestDistance:0});
      this.flightName={label,get position(){return label.position;}};
    }
    this.applyDisplay();
    return drawn;
  }
  // Where the aircraft is now, from a sample the panel took. Only positions,
  // matrices and colours are written: nothing is rebuilt while a flight plays.
  updateCabin(){
    if(!this.model?.ready||!this.sample)return;
    const profile=this.assets(this.plan?.aircraft?.asset_id)?.cockpit;
    const ground=this.sample.ground_handling;
    const b=this.sample.manual?null:boardingWindow(this.plan,this.sample.time_s);
    let seats=[],state;
    this.cabinNow=null; // for the ground page of the pilot's seat (cockpit_observed.js plannedGround)
    if(ground?.walk){
      state=manualCabinAt(ground,this.sample.time_s);seats=state.seats;
    }else if(this.sample.manual){seats=Array.from({length:this.plan?.vehicle?.passengers??0},(_,i)=>i);}
    else if(b){
      state=cabinAt(null,{walk:b.schedule,phase:b.phase,elapsed_s:b.elapsed_s});seats=state.seats;
      this.cabinNow={phase:b.phase,active:b.active,open:state.open,seats:seats.length};
    }
    showCabin(this.C,this.model,profile,seats,{seconds:this.sample.time_s,doorOpen:state?.open,pilotAboard:state?.pilotAboard});
    if(!ground&&state)showDoors(this.C,this.model,profile,state);
  }
  moveTo(sample) {
    if (!this.vehicle || !sample?.position) return false;
    const C = this.C;
    this.sample = sample;
    const air=this.scene?.aerodtAtmosphere;
    const cover=showSnow(this,this.model?.customShader,sample.time_s,air?.shown??air?.parameters,sample,rateOf(sample),this.plan?.aircraft?.asset_id);
    if(this.farMark)this.farMark.snowCover=cover;
    if(cover?.visible)shedSnow(this.C,this.scene,this.model,cover,this.plan?.aircraft?.asset_id);
    this.carrierPose=plannedSkidPose(this.plan,sample);
    const {latitude, longitude, altitude_m: altitude} = sample.position;
    const position=this.markerPosition=C.Cartesian3.fromDegrees(longitude,latitude,altitude);
    if (this.model) {
      this.updateGear(position);
      this.model.modelMatrix = this.matrixFor(sample,position);
      this.spinRotors(sample);
    } else void this.loadModel();
    this.vehicle.marker.position=position;
    if(this.flightName&&!this.cockpitLabelsHidden)this.flightName.label.position=position;
    const color=sample.color??'#ffffff';
    if(this.markerColor!==color){
      this.vehicle.marker.point.color=this.color(color,1);this.markerColor=color;
      if(this.farMark)this.farMark.tint=this.color(color,1);
    }
    this.updateLabelText();
    this.vehicle.drop.show = this.visible && !sample.manual && this.display?.paths!==false;
    if (!sample.manual) {
      const ends = [C.Cartesian3.fromDegrees(longitude, latitude, 0), position];
      if (this.vehicle.ends) Object.assign(this.vehicle.ends, ends); else this.vehicle.drop.polyline.positions = ends;
    }
    return true;
  }
  // The aircraft by its name on the shelf, as the bar says it; a plan's own id stands there only without one.
  get callsign() {return this.shownName??this.plan?.vehicle?.id??'UAM';}
  setFlightName(name) {
    if((name||null)===(this.shownName??null))return;
    this.shownName=name||null;
    if(this.plan)this.updateLabelText();
  }
  // The words of the status in the language of the page, as on the plates of a day.
  setStatusWords(translate) {this.statusWord=translate;this.names?.setStatusWords(translate);}
  updateLabelText() {
    // A new text draws a new picture even when the plate is hidden.
    // Use the latest sample once when the exterior becomes visible again.
    if(this.cockpitLabelsHidden)return;
    const label=this.flightName?.label;if(!label)return;
    const leg=this.sample?.manual?null:boardingWindow(this.plan,this.sample?.time_s);
    const boarding=leg?.active?walkersAt(leg.schedule,leg.elapsed_s):null;
    const status=boarding?.active
      ? `${leg.phase==='alighting'?'하차, 시설 이동':'탑승'} ${boarding.boarded}/${boarding.total}명`
      // The words of a day of many aircraft; a flight by hand has no stage and says how it flies.
      : (this.sample?.manual?(this.sample.airborne?HAND_MODES[this.sample.mode]:''):uamPhaseName(this.sample?.stage))||this.sample?.stage_label;
    const base=composeAircraftLabel(this.callsign,status,this.display);
    label.text=this.sample?.manual?`내 조종 ${base||this.callsign}`:base;
    this.labelHasText=Boolean(label.text);
  }
  // Too far off for its model to be made out the aircraft is a small true picture of itself, as those of a day are
  // (far_aircraft.js). The point stands in until the model is there, and where such a picture cannot be drawn.
  addFarPicture(){
    const {C,scene}=this;
    if(this.far===undefined)this.far=FarAircraft.fits(C,scene)?new FarAircraft(C,scene,{onLost:()=>this.dropFarPicture()}):null;
    if(!this.far?.draws)return;
    this.farMark=this.far.add(this.vehicle.marker,{asset:this.plan.aircraft?.asset_id,kind:'uam',tint:this.color('#ffffff',1)});
    this.farMark.snowCover=this.snowCover;
    this.farMark.size=Number(this.asset()?.size_m)||0;this.farMark.weight=1.5;
  }
  dropFarPicture(){
    if(!this.farMark)return;
    this.far.remove(this.farMark);this.farMark=null;
    if(this.vehicle?.marker?.point)this.vehicle.marker.point.show=true;
    this.pointFollowsModel=false;
  }
  placeFarPicture(ready){
    const mark=this.farMark,s=this.sample,at=this.markerPosition,{C,scene}=this;
    if(!mark)return;
    mark.show=Boolean(ready&&s&&at&&this.visible&&this.display?.aircraft!==false);
    if(!mark.show)return;
    mark.position=C.Matrix4.getTranslation(this.model.modelMatrix,this.farPlace??=new C.Cartesian3());
    mark.heading=s.heading_deg||0;mark.pitch=s.pitch_deg||0;mark.roll=s.roll_deg||0;mark.tilt=Number(s.tilt_deg)||0;
    mark.time=Number(s.time_s)||0;mark.trails=s.kind!=='ground'&&s.airborne!==false;
    const eye=scene.camera?.positionWC,fovy=scene.camera?.frustum?.fovy,span=mark.size||10;
    const metres=eye?Math.hypot(eye.x-at.x,eye.y-at.y,eye.z-at.z):Infinity;
    if(metres>VISIBLE_METRES){mark.show=false;return;}
    // The same sizes on the screen at which an aircraft of a day changes between the two (entity_scene.js).
    const pixels=Number.isFinite(fovy)?span*(scene.canvas?.clientHeight||900)/(2*Math.max(1,metres)*Math.tan(fovy/2)):0;
    const t=Math.min(1,Math.max(0,(32-pixels)/8));
    mark.translucencyByDistance={nearValue:t*t*(3-2*t)};
  }
  syncFlightPoint(){
    const point=this.vehicle?.marker?.point;
    if(!point)return;
    const ready=Boolean(this.model?.ready&&!this.modelFailed&&!this.modelPartsPending&&this.modelTexturesReady!==false);
    this.placeFarPicture(ready);
    if(ready===Boolean(this.pointFollowsModel))return;
    this.pointFollowsModel=ready;
    if(this.farMark)point.show=!ready;
    // Keep the full fallback until the aircraft can be drawn. Fade in a
    // small map marker only beyond the distance of a recognisable rig.
    point.pixelSize=ready?VEHICLE_PIXELS-8:VEHICLE_PIXELS;
    if(ready&&this.C.NearFarScalar){
      const size=Number(this.asset()?.size_m);
      const span=Number.isFinite(size)&&size>0?size:10;
      point.translucencyByDistance=new this.C.NearFarScalar(18*span,0,92*span,1);
    }else point.translucencyByDistance=undefined;
    this.scene.requestRender?.();
  }
  updateLabelLayout() {
    const label=this.flightName?.label;
    if (!label || !this.visible || !this.sample || this.cockpitLabelsHidden) return;
    const at=this.sample.position;
    const position=this.markerPosition??this.C.Cartesian3.fromDegrees(at.longitude,at.latitude,at.altitude_m,undefined,this.labelScratch.anchor);
    this.labelScratch.anchor=position;
    const wide=this.labelScratch.labelWidth=label.size.width,eye=this.scene.camera?.positionWC;
    const offset=flightLabelOffset(this.C,this.scene,this.modelFailed?null:this.model,position,this.labelOffset,this.labelScratch,this.labelExtent);
    // A small picture stands larger than the model it is the picture of.
    if(this.farMark?.show)offset.y-=5*this.farMark.shown;
    const shown=!this.labelScratch.obscured&&(this.labelHasText??(this.display?.labels!==false))&&this.display?.aircraft!==false&&
      !(eye&&Math.hypot(eye.x-position.x,eye.y-position.y,eye.z-position.z)>LABEL_FAR_METRES);
    alignFlightName(this.C,this.scene,label,position,offset,this.labelScratch,shown&&this.labelScratch.profileProjected);
    if(this.lastLabelShown!==shown) {label.show=shown;this.lastLabelShown=shown;}
    // A plate begins at its left end: its middle stands over the aircraft. Unchanged properties are not written again.
    const x=offset.x-Math.round(wide/2)+PLATE_PADDING.x;
    if (this.lastLabelX!==x || this.lastLabelY!==offset.y) {
      label.pixelOffset=new this.C.Cartesian2(x,offset.y);
      this.lastLabelX=x; this.lastLabelY=offset.y;
    }
  }
  // Unlike propeller exposure, wheel travel must follow the recorded clock.
  // Recompute the downward offset from the unmodified sample each time.
  updateGear(position){
    const s=this.sample;
    if(!this.gearSpec||!this.model?.ready||!s?.position||!position)return;
    if(!this.gearChecked){
      this.gearChecked=true;
      const gear=new GearPose(this.C,this.gearSpec,this.model.scale??1);
      if(gear.attach(this.model))this.gear=gear;
    }
    if(!this.gear)return;
    const time=Number.isFinite(s.time_s)?s.time_s:this.clock()/1000;
    let dt=this.gearTime==null?0:time-this.gearTime;
    if(dt<0||dt>.5){
      this.gear.reset();this.gearState=null;dt=0;
    }
    this.gearTime=time;
    const input=gearInput(this.gearState??={},{
      dt,phase:s.stage,airborne:s.airborne??(s.kind==='ground'?false:undefined),
      height_m:s.position.altitude_m,x:position.x,y:position.y,z:position.z,heading_rad:s.heading_deg*Math.PI/180,
      speed_mps:s.speed_mps,yaw_rate_rad_s:s.yaw_rate_deg_s*Math.PI/180,
    });
    this.gearDropM=this.gear.update(dt,input)*this.gear.scale;
  }
  updateControlSurfaces() {
    if(!this.model?.ready || !this.sample || !this.surfaceSpec?.nodes?.length)return;
    if(!this.surfaces){this.surfaces=new ControlSurfacePose(this.C,this.surfaceSpec);this.surfaces.attach(this.model);
      if(this.surfaces.missing.length)this.onWarning('일부 UAM 조종면 없음');}
    this.surfaces.update(this.sample);
  }
  async loadLabelExtent(asset, model) {
    if (asset.rotors?.electric && asset.label_bounds?.profile?.length) {
      if(this.model===model)this.labelExtent=asset.label_bounds;
      return;
    }
    if (asset.flight_visual && (asset.asset_id==='kp2a' || asset.asset_id==='kp2a_skid') &&
        Number.isFinite(asset.size_m) && asset.size_m>0) {
      if (this.model===model) this.labelExtent=kp2LabelBounds(asset.size_m);
      return;
    }
    if (!asset.metadata_uri) return;
    const controller=new AbortController();this.labelBoundsAbort=controller;
    const timer=setTimeout(()=>controller.abort(),5000);
    try {
      const response=await fetch(asset.metadata_uri,{signal:controller.signal});
      if (!response.ok) return;
      const extent=(await response.json())?.display?.extent_m;
      if (this.model!==model || !['length','width','height'].every(k=>Number.isFinite(extent?.[k]) && extent[k]>0)) return;
      this.labelExtent=extent;
      this.scene.requestRender?.();
    } catch { /* The public sphere remains a safe fallback without metadata. */ }
    finally {clearTimeout(timer);if(this.labelBoundsAbort===controller)this.labelBoundsAbort=null;}
  }
  // The propellers the library says this airframe has, looked up the first
  // frame the model can answer for its nodes. A model without a rotor record —
  // or one whose export welded the blades into the airframe — simply does not
  // spin, rather than something else being turned in their place.
  attachRotors() {
    if (this.rotors || this.rotorsChecked || !this.rotorSpec) return 0;
    // Before a model is ready its nodes do not exist yet, so asking now would
    // find nothing and conclude the propellers are missing.
    if (!this.model?.ready) return 0;
    this.rotorsChecked = true;
    const spin = new RotorSpin(this.C, this.rotorSpec);
    // Apply the current sample before playback resumes, including a recorded
    // per-rotor pose when the model finishes loading after a paused seek.
    const tilt = tiltOf(this.sample);
    spin.tilt = tilt;
    const found = spin.attach(this.model,{prepareExposure:true,scene:this.scene});
    if (found && this.sample) {
      spin.advance(0, rateOf(this.sample), tilt, flightSpinOf(this.sample), this.sample.actuator_observation,
        this.sample.next_actuator_observation, this.sample.actuator_fraction);
    }
    this.rotors = found ? spin : null;
    this.spunAt = 0;
    if (spin.missing.length) {
      this.onWarning(`비행체 모델에 프로펠러 ${spin.missing.length}개 없음`);
    }
    return found;
  }
  // Turn them by however much real time has passed since the last frame.
  spinRotors(sample) {
    const layer=this.model?.customShader?.uniforms?.u_snowCover?.value;
    if(layer)this.snowCover?.write(layer);
    if (!this.rotors) this.attachRotors();
    if (!this.rotors?.attached) return false;
    const now = this.clock();
    const elapsed = this.spunAt ? (now - this.spunAt) / 1000 : 0;
    this.spunAt = now;
    if(this.rotors.measured && !sample.actuator_observation &&
       (sample.kind==='ground' || sample.stage==='charge' || sample.rotor_source==='ground-visual-indication')){
      return this.rotors.groundSpeed(elapsed,rateOf(sample),sample.tilt_deg);
    }
    return this.rotors.advance(elapsed, rateOf(sample), tiltOf(sample), flightSpinOf(sample),
      sample.actuator_observation, sample.next_actuator_observation, sample.actuator_fraction);
  }
  // The catalogue arrived, or a failure is worth another go: try once more.
  retryModel() {
    if (this.model || !this.plan) return Promise.resolve();
    this.modelFailed = false;
    return this.loadModel();
  }
  // A resolved glTF promise precedes GPU preparation. Only a rendered frame
  // of this plan may unlock the transport, even if two flights use one GLB.
  // As long as a model may wait for its programs (entity_scene.js): on a slow computer they are most of the time.
  waitForFrame({signal,timeout=60000,onProgress}={}){
    const generation=this.modelLoadGeneration;
    return new Promise((resolve,reject)=>{
      let remove,timer,reported,lastMaterials;
      const finish=error=>{
        remove?.();clearTimeout(timer);signal?.removeEventListener('abort',cancel);
        if(error)reject(error);else resolve();
      };
      const cancel=()=>finish(new DOMException('Scene replaced','AbortError'));
      if(signal?.aborted){cancel();return;}
      signal?.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(()=>finish(Error('기체 표시 대기 시간 초과')),timeout);
      remove=this.scene.postRender.addEventListener(()=>{
        if(generation!==this.modelLoadGeneration||!this.plan){cancel();return;}
        if(this.modelFailed){finish(Error('기체 모델 불러오기 실패'));return;}
        if(!this.sample||!this.model)return;
        const step=!this.model.ready||this.modelTexturesReady===false?'mesh':this.modelPartsPending?'materials':'aircraft';
        const materials=step==='materials'?this.materialProgress:undefined;
        if(step!==reported||lastMaterials!==materials){
          reported=step;lastMaterials=materials;
          onProgress?.(step,materials);
        }
        if(step!=='aircraft')return;
        finish();
      });
      this.scene.requestRender?.();
    });
  }
  // What a scene pick landed on: the flight, or null.
  pick(picked) {
    const found = picked?.id?.aerodtFlight ?? (picked?.id?.id?.aerodtFlight);
    return found?.kind === 'vehicle' && this.plan ? {plan: this.plan, sample: this.sample} : null;
  }
  setVisible(visible) {
    this.visible = Boolean(visible);
    this.applyDisplay();
  }
  setCockpitLabelsHidden(hidden) {
    this.cockpitLabelsHidden=Boolean(hidden);this.lastLabelShown=undefined;
    if(!hidden){
      if(this.flightName && this.markerPosition)this.flightName.label.position=this.markerPosition;
      this.updateLabelText();
    }
    syncLabelVisibility(this);
    this.scene.requestRender?.();
  }
  setDisplayOptions(state) {this.display={...this.display,...state};this.setVisible(state.all!==false);}
  applyDisplay() {
    for(const entity of this.owned)entity.show=this.visible&&(entity.polyline?this.display?.paths!==false:this.display?.aircraft!==false);
    if(this.vehicle?.drop && this.sample?.manual)this.vehicle.drop.show=false;
    if(this.model)this.model.show=this.visible&&this.display?.aircraft!==false;
    this.lastLabelShown=undefined;
    this.updateLabelText();
    syncLabelVisibility(this);
    this.passengers?.update(this.sample?.time_s,!this.sample?.manual&&this.visible&&this.display?.passengers!==false);
      this.turnaround?.update(this.sample,this.model,this.assets(this.plan?.aircraft?.asset_id),this.plan,this.visible&&this.display?.passengers!==false);
      this.updateCabin();
  }
  destroy() {
    this.preparedModel?.release();
    this.removeLabelFrame?.(); this.removeLabelFrame=null;
    this.clear(); this.plan = null;
    this.names?.destroy();this.names=null;
    this.far?.destroy();this.far=null;
    if (this.models) {this.scene.primitives.remove(this.models); this.models = null;}
  }
}
