import {shedSnow} from './snow_spray.js';
import {showSnow} from './aircraft_snow.js';
import {displayAssetId} from './visual_variants.js';
import {SkidCarrier,standsOnSkids} from './skid_carrier.js';
import {ASSUMED_RADPS} from './rotor_spin.js';
import {runDown} from './rotor_run_down.js';
import {ManualTurnaround} from './manual_turnaround.js';
import {manualCabinAt,showCabin} from './cabin_passengers.js';
import {WholeLabelOcclusion} from './whole_label_occlusion.js';
import {DisplaySamples,chooseLod,displayHeading} from './display_samples.js';
import {loadVisualModel,visualModelScale,visualModelChoice,visualRotors} from './visual_asset_loader.js';
import {stageAirframe} from './parallel_shader_compile.js';
import {prepareSpareCabin} from './airframe_loading.js';
import {projectView,projectMap,categoryRange,drawsSymbol,screenCell,nearLabelPolicy,inLabelBand} from './render_policy.js';
import {RotorObservationPose as RotorSpin} from './rotor_observation_pose.js';
import {ControlSurfacePose} from './control_surface_pose.js';
import {GROUND_PHASES,GearPose,gearInput} from './gear_pose.js';
import {overviewShare} from './overview_share.js';
import {LABEL_FADE_MS,labelFadeAlpha} from './label_fade.js';
import {mapEntityLabel} from './entity_labels.js';
import {NameplateCollection} from './entity_nameplates.js';
import {handheld} from './memory_class.js';
import {ICON_SIZE_PX,headingAxis,iconRotation,paintIcon,paintProfile,profileAspect,turns} from './entity_icon.js';
import {FarAircraft,FarMark} from './far_aircraft.js';
import {ChargingCables,chargingGrip} from './charging_cables.js';
import {keepUsage} from './map_label_buffers.js';

// What emphasis looks like. Hovering is the brighter of the two because it
// answers "this is the one I am about to click"; a selection is already spoken
// for by the open card beside it.
const HOVER_CSS = '#9bdde8';
const HOVER_SILHOUETTE_PX = 3;
const SELECTED_SILHOUETTE_PX = 2;
const articulatedFlight=entity=>entity.source==='scenario' || (entity.kind==='uam' && entity.source==='physical_uam');
const HOVER_GLYPH_SCALE = 1.45;
const SELECTED_GLYPH_SCALE = 1.2;
// A scheduled UAM below this screen size reads better as one batched heading
// glyph than as hundreds of separately drawn, detailed cabin models.
const UAM_MODEL_PX = Object.freeze({enter:32,hold:24});
// In flight its small true picture (far_aircraft.js) is the better likeness for longer: it is filtered, where the thin
// parts of a model fall between the pixels. One that stands keeps the model it has, on its gear and with its shadow.
const PICTURED_MODEL_PX = Object.freeze({enter:40,hold:32});
const OTHER_MODEL_PX = Object.freeze({enter:16,hold:12});
const STANDING = new Set(['parked','gate_in','gate_out','charge']);
// What an air taxi does, in quiet colours, where it is a drop of light (far_aircraft.js).
const PHASE_TINTS = {rising:'#ffb066',flying:'#ffe6ad',settling:'#c8b0ff'};
const RISING = new Set(['takeoff','climb']), SETTLING = new Set(['descent','landing','approach','final']);
// From this share of the overview (overview_share.js) on, one that stands on a deck is part of its vertiport.
const DECKED_FROM = {leave:.5,stay:.35};
const UAM_GLYPH_MAX_PX = 28;
// How long a mark takes to thin out over the model that has just come in under it.
const GLYPH_DISSOLVE_MS = 320;
const SCHEDULED_CSS = '#bdeaff';
const scheduled = entity=>entity.kind==='uam' && entity.source==='scenario';
// A rig already requested for the destination can be shown without requesting
// more models on the city map. Use identical thresholds for reattachment.
const deckRig = (item,map)=>!map && scheduled(item.entity) && Boolean(item.model && !item.failed);
const uamGlyphPixels=item=>Math.min(UAM_GLYPH_MAX_PX,Math.max(ICON_SIZE_PX,Number.isFinite(item.pixels)?item.pixels:ICON_SIZE_PX));

// How far off a model's name may ignore what is in front of it. A model is only
// drawn once it occupies enough screen pixels, which for a ten to
// fifteen metre aircraft on a normal screen is inside two kilometres or so;
// past that the name is depth-tested like every other name on the map.
export const MODEL_LABEL_DEPTH_M = 2500;
// A UAM name obeys the city: a building in front of the aircraft hides its
// name as it hides the aircraft, and past this range the name is not drawn at
// all. Only within the near band, where the aircraft fills the view and the
// name would sink into its own body, does the name sit on top of everything.
// The range grows with the camera's height - a street view names the block, a
// view from twenty kilometres up names the city - and the selected aircraft
// keeps its name at any range, over anything.
export const UAM_LABEL_DEPTH_M = 200;
export const UAM_LABEL_FAR_M = 4000;
export function uamLabelRange(cameraHeight){return Math.max(UAM_LABEL_FAR_M,3*(cameraHeight||0));}
// A name already on screen gets a small exit band. Without it, normal camera
// easing and aircraft motion repeatedly cross the exact same distance cutoff.
const UAM_LABEL_HEIGHT_ENTER_M=400000;
const UAM_LABEL_HEIGHT_EXIT_M=420000;
const UAM_LABEL_RANGE_EXIT_RATIO=1.12;
const UAM_LABEL_COLLISION_GRACE_MS=800;
// One UAM mark per patch of screen, decided by distance and with a margin either way. A grid of fixed
// 5 px cells decided it before: while the camera zoomed, aircraft parked a few pixels apart crossed
// cell edges on every scan, so each scan hid a different one and took its nameplate with it (1,578
// nameplates made or removed in 20 s of zooming over Seoul, 2026-12-09). A mark that carries a
// nameplate now stays until another is almost on top of it, and an unnamed one needs clear room to
// appear, so a pair changes once as it draws together or apart and not on every scan between.
// The clear room is the old cell's width, so a view names about as many aircraft as it did.
const UAM_MARK_NEW_PX=5,UAM_MARK_KEEP_PX=2.5;
// The room one glyph needs before the next is worth drawing. A dot's cell is
// five pixels because a dot is three; a glyph is drawn at ICON_SIZE_PX, so its
// own footprint is what decides when two of them are one too many.
const glyphCell = (x, y, width) => screenCell(x, y, width, ICON_SIZE_PX);
export const ENTITY_PERFORMANCE_DEFAULTS = Object.freeze({maxModels:24,maxDetailedModels:10,maxResidentModels:48,
  modelCacheSeconds:20,modelLoads:2,movingModelLoads:1,rotorMinPixels:12});
export const MODEL_PREPARATION_TIMEOUT_MS=10000;
// A model that is ready and only waits for its programs has longer, if somebody is with the aircraft or it is prepared
// for later. They are linked a few at a time beside the frames (parallel_shader_compile.js): on four slow processors a
// KP-2A took more than ten seconds, was given up and begun again five seconds later, and only its light exterior was
// ever seen (2026-12-29).
export const MODEL_PROGRAMS_TIMEOUT_MS=60000;
// Longer than this between two frames, and the map was not drawn: a hidden tab, a page that covers it.
const STILL_MS=1000;
// How long one `prepareFocus` keeps an unready model from being retired for
// being invisible. Refreshed by whoever keeps asking, so it covers a camera
// glide of any length, and short enough that an abandoned arrival stops
// holding the slot within a beat or two of giving up.
export const MODEL_PREPARATION_HOLD_MS=2000;
// Cabin rigs made ready ahead of a pick (prepareRigs): how many are kept, how long the view has to have stood
// complete and still first, and how often that is looked at.
const RIGS_KEPT=2;
export const RIG_REST_MS=2000;
const RIG_CHECK_MS=250;
// This clock starts only after the exterior is ready and the camera cover has lifted.
const FOLLOWED_SEAT_MS=450;
const roomForSeat=nav=>nav?.deviceMemory>=8&&nav.hardwareConcurrency>=6;
const CAMERA_TRAFFIC_LIMIT=8;
const CAMERA_TRAFFIC_RANGE_M=4000;
const CAMERA_TRAFFIC_TAN_HALF=Math.tan(95*Math.PI/360);
const CAMERA_TRAFFIC_ASPECT=576/360;

// The collection's public ownership flag hands a model back without destroying its shared GLB and GPU buffers.
function withdrawModel(collection,model) {
  const destroy=collection.destroyPrimitives;collection.destroyPrimitives=false;
  try{collection.remove(model);}finally{collection.destroyPrimitives=destroy;}
}

// A model asked for with its textures (visual_asset_loader.js) is not ready before they are and has no event for them.
const texturesComeWithModel=model=>model.incrementallyLoadTextures===false||!model.texturesReadyEvent;

// An aircraft this near reaches into the picture with its middle well outside it: one looks at its charging port, or
// down its cabin. It is drawn, and the engine leaves out what is behind the camera.
const BESIDE_M=30;
const besideCamera=item=>item.entity.kind==='uam' && item.distance<BESIDE_M;

export class EntityScene {
  constructor(C,viewer,onWarning=()=>{},{surfaceOffset=()=>0}={}) {
    Object.assign(this,{C,viewer,onWarning,surfaceOffset});this.samples=new DisplaySamples();this.items=new Map();this.assets=new Map();
    this.labelOcclusion=new WholeLabelOcclusion(C,viewer,this.items,()=>this.layers.uam?.labels);
    this.removeLabelOcclusion=viewer.scene?.postRender?.addEventListener(()=>this.labelOcclusion.schedule({moving:()=>this.modelsMoving===true}));
    this.array=[0,0,0];this.frameItems=[];this.candidates=[];this.residentModels=new Set();this.pendingModels=0;this.detailedLoadItems=new Set();
    this.lastPointUpdate=-Infinity;this.pointInterval=50;this.disposed=false;this.needsLod=true;
    this.performance={...ENTITY_PERFORMANCE_DEFAULTS};this.modelsMoving=false;
    this.colors={satellite:C.Color.fromCssColorString('#7bddff'),aircraft:C.Color.fromCssColorString('#ffc778'),
      uam:C.Color.fromCssColorString('#8ef2c4'),scheduled:C.Color.fromCssColorString(SCHEDULED_CSS),
      // Injected obstacles. The app's warning hues, so an object somebody put in
      // front of a camera on purpose never reads as one of the fleet.
      drone:C.Color.fromCssColorString('#ff8a94'),bird:C.Color.fromCssColorString('#ffb35c')};this.layers={};
    // What the pointer marks, and what is already open in the card. The hover
    // colour is the app's own accent so a marked object reads as part of the
    // same interface; a selection stays white, which is what the point outline
    // has always used.
    this.hoverColour=C.Color.fromCssColorString(HOVER_CSS);this.selectedColour=C.Color.WHITE;
    // The same three colours the points use, as CSS, because a canvas is
    // painted with strings rather than with Cesium colours.
    this.iconColors={satellite:'#7bddff',aircraft:'#ffc778',uam:'#8ef2c4',scheduled:SCHEDULED_CSS,drone:'#ff8a94',bird:'#ffb35c'};
    this.createCanvas=(width,height)=>{const canvas=(viewer.scene?.canvas?.ownerDocument ?? globalThis.document).createElement('canvas');
      canvas.width=width;canvas.height=height;return canvas;};
    // How large each asset is drawn, in metres end to end, when something knows
    // better than the file does. Empty means every model comes as it is.
    this.scales=new Map();
    for(const kind of ['aircraft','satellite','uam']) {
      // Billboards are batched: a whole collection is one draw call whatever the
      // count, which is the point of the tier. The collection is made whether or
      // not this Cesium has one, so a stripped build simply has no middle tier
      // rather than throwing.
      // A UAM carries a drawn nameplate rather than a text label (entity_nameplates.js). It answers to
      // the same properties, so everything below treats the two alike.
      // On a phone or a tablet the plates are also laid over the map at the screen's own resolution: the map's
      // drawing buffer is coarser than the screen there and the names in it read as blocks.
      const plates=kind==='uam'&&C.BillboardCollection?new NameplateCollection(C,{scene:viewer.scene,document:globalThis.document,
        overlay:handheld()?viewer.container??null:null}):null;
      if(plates)viewer.scene.primitives.add(plates.billboards);
      const layer={visible:true,points:viewer.scene.primitives.add(new C.PointPrimitiveCollection()),
        billboards:C.BillboardCollection?viewer.scene.primitives.add(new C.BillboardCollection()):null,
        labels:plates??viewer.scene.primitives.add(new C.LabelCollection()),models:viewer.scene.primitives.add(new C.PrimitiveCollection())};
      layer.points.show=layer.labels.show=layer.models.show=true;
      keepUsage(C,layer.points,['POSITION_INDEX']);
      if(layer.billboards)layer.billboards.show=true;
      this.layers[kind]=layer;
    }
    // A drone or a bird is a small, low thing over a city - which is what the
    // uam layer already is. They share it rather than being kinds of their own:
    // every lookup below is by kind, and an unknown kind is silently skipped at
    // replace(), which is how an injected obstacle went undrawn.
    this.layers.drone=this.layers.uam;this.layers.bird=this.layers.uam;
    // Air taxis and airliners too far off for their model are small true pictures of the airframe (far_aircraft.js).
    // Where those cannot be drawn or have not arrived, the painted glyph is what is left.
    this.far=FarAircraft.fits(C,viewer.scene)?new FarAircraft(C,viewer.scene,{onLost:()=>this.farPicturesLost()}):null;
    // Who plays a recorded day says where an aircraft was in the seconds before, as [seconds ago, x, y, z] each.
    if(this.far?.trails)this.far.trails.before=(id,seconds)=>this.trailBefore?.(id,seconds)??[];
    // How much of the map seen whole there is at a height (0 to 1): who is named and which points there are goes by it.
    this.overviewFor=overviewShare;
    this.stats={total:0,visible:0,models:0,labels:0,candidates:0};this.fadingLabels=new Set();
  }
  // Whether the map's camera follows an aircraft, set by the map: the names'
  // occlusion check then sweeps less often (whole_label_occlusion.js).
  get cameraFollowing() {return this.labelOcclusion?.following===true;}
  set cameraFollowing(value) {this.labelOcclusion?.setCameraFollowing?.(value);}
  // The glyph for a kind, painted once and shared by every billboard of it.
  icon(kind) {
    this.icons ??= new Map();
    // A painted glyph needs a canvas. Where there is none - a stripped Cesium,
    // a worker, a test - the tier simply does not exist and everything falls
    // back to the dot it used before. It is an addition, so it must not be able
    // to take the map down with it.
    if(!this.icons.has(kind)){
      let painted=null;
      // The shared plan view keeps the nose and tail legible over a route.
      try{painted=paintIcon(kind==='scheduled'?'aircraft':kind,this.iconColors[kind] ?? '#ffffff',this.createCanvas);}catch{painted=null;}
      this.icons.set(kind,painted);
    }
    return this.icons.get(kind);
  }
  // The billboard an item is drawn as, made the first time it needs one. An
  // item that never reaches the middle distance never makes one.
  billboardFor(item) {
    const kind=item.entity.kind,layer=this.layers[kind];
    if(!item.billboard && layer && (kind==='uam'||kind==='aircraft') && this.far?.draws){
      item.billboard=this.far.add(item.entity.entity_id,{asset:item.assetId,kind,tint:this.farTint(item)});
      item.billboard.size=this.sizeOf(item.assetId,articulatedFlight(item.entity));
      item.billboardAlpha=undefined;
      this.poseFarMark(item);
    }
    if(item.billboard || !layer?.billboards)return item.billboard ?? null;
    const image=this.icon(scheduled(item.entity)?'scheduled':item.entity.kind);
    if(!image)return null;
    item.billboard=layer.billboards.add({id:item.entity.entity_id,position:item.position,
      image,width:ICON_SIZE_PX,height:ICON_SIZE_PX,rotation:0,show:false});
    item.billboardAlpha=undefined;
    return item.billboard;
  }
  // Named atlas entries are shared, even after a turn back to a previous
  // aspect. Never assign a fresh Cesium image id per aircraft or per frame.
  setTrafficAspect(item,aspect) {
    const billboard=item.billboard;
    if((item.aspect??null)===aspect||!billboard?.setImage)return;
    const kind=scheduled(item.entity)?'scheduled':item.entity.kind;
    const key=kind+'-'+(aspect??'plan');
    if(!this.icons.has(key))this.icons.set(key,aspect==null?this.icon(kind):
      paintProfile(aspect,this.iconColors[kind],this.createCanvas));
    billboard.setImage(key,this.icons.get(key));
    item.aspect=aspect;
  }
  releaseBillboard(item) {
    if(!item.billboard)return;
    if(item.billboard instanceof FarMark)this.far.remove(item.billboard);
    else this.layers[item.entity.kind]?.billboards?.remove(item.billboard);
    item.billboard=null;item.aspect=null;
  }
  // How large an item is on the screen (px) when its model comes in, and when it goes again.
  modelSizes(item,map) {
    if(item.entity.kind!=='uam')return OTHER_MODEL_PX;
    if(!map && this.far?.pictures(item.assetId) && !STANDING.has(item.entity.flight_phase))return PICTURED_MODEL_PX;
    return deckRig(item,map)?OTHER_MODEL_PX:UAM_MODEL_PX;
  }
  // This machine cannot draw them after all: the aircraft go back to the painted glyph.
  farPicturesLost() {
    for(const item of this.items.values()){
      if(!(item.billboard instanceof FarMark))continue;
      this.endGlyphDissolve(item);this.releaseBillboard(item);this.applyVisibility(item,item.selected);
    }
    this.needsLod=true;
  }
  // The colour of the drop an air taxi is from high up tells what it does: on its way, taking off, landing.
  farTint(item) {
    const {kind,flight_phase:phase}=item.entity,plain=this.colors[scheduled(item.entity)?'scheduled':kind];
    if(kind!=='uam'||!this.C?.Color?.fromCssColorString)return plain;
    this.phaseColours??=Object.fromEntries(Object.entries(PHASE_TINTS).map(([key,css])=>[key,this.C.Color.fromCssColorString(css)]));
    return RISING.has(phase)?this.phaseColours.rising:SETTLING.has(phase)?this.phaseColours.settling:GROUND_PHASES.has(phase)?plain:this.phaseColours.flying;
  }
  // Where a far aircraft is and how it lies in the air, at the time the display shows, as its model would be.
  poseFarMark(item) {
    const mark=item.billboard,id=item.entity.entity_id,time=this.samples.renderTime(id),manual=this.manualSample(item);
    mark.position=item.position;mark.tint=this.farTint(item);mark.time=time;mark.trails=!GROUND_PHASES.has(item.entity.flight_phase);
    if(manual){mark.heading=manual.heading_deg??0;mark.pitch=manual.pitch_deg??0;mark.roll=manual.roll_deg??0;mark.tilt=manual.tilt_deg??0;return;}
    mark.heading=this.samples.headingAt(id,time);
    const t=item.telemetry=this.samples.telemetryAt(id,time,item.telemetry??{}),attitude=item.entity.orientation_source==='attitude';
    mark.pitch=attitude?t.pitch_deg??0:0;mark.roll=attitude?t.roll_deg??0:0;
    mark.tilt=item.entity.tilt_deg??item.entity.tilt_visual_deg??0;
    if(Number.isFinite(item.entity.tilt_deg)&&Number.isFinite(t.tilt_deg))mark.tilt=t.tilt_deg;
  }
  pilotOwned(item){return this.manualDisplay?.id===item.entity.entity_id;}
  labelText(item,layer){
    const text=mapEntityLabel(item.entity,{labels:layer.showLabels,status:layer.showStatus});
    return this.pilotOwned(item)?`내 조종 ${text||item.entity.name||item.entity.entity_id}`:text;
  }
  labelColour(item){return this.pilotOwned(item)?(this.pilotColour??=this.C.Color.fromCssColorString('#6fffe0')):this.C.Color.WHITE;}
  startLabelFade(item,now) {
    item.labelLeaving=undefined;
    item.labelFadeStart=now;item.labelFadeDuration=now<(this.arrivalUntil??0)?this.arrivalDuration:LABEL_FADE_MS;
    item.labelAlpha=0;this.fadingLabels.add(item);
    item.label.fillColor=this.labelColour(item).withAlpha(0);
    item.label.backgroundColor=this.C.Color.BLACK.withAlpha(0);
  }
  // A name the camera has risen away from thins out as it came, and comes back from where it was.
  dimLabel(item,now) {
    if(item.labelLeaving===undefined){item.labelLeaving=now;item.labelLeft=item.labelAlpha??1;this.fadingLabels.add(item);}
  }
  keepLabel(item,now) {
    item.labelLeaving=undefined;item.labelFadeDuration=LABEL_FADE_MS;item.labelFadeStart=now-(item.labelAlpha??0)*LABEL_FADE_MS;
    this.fadingLabels.add(item);
  }
  fadeLabelsIn(now=performance.now(),duration=LABEL_FADE_MS) {
    this.arrivalStart=now;this.arrivalDuration=duration;this.arrivalUntil=now+duration;
    for(const item of this.items.values())if(item.label)this.startLabelFade(item,now);
    this.updateArrivalPoints(now);
  }
  updateArrivalPoints(now) {
    if(this.arrivalStart===undefined)return;
    const alpha=labelFadeAlpha(now-this.arrivalStart,this.arrivalDuration);
    this.arrivalAlpha=alpha;
    for(const item of this.items.values())this.fadePoint(item);
    if(alpha===1)this.arrivalStart=undefined;
  }
  fadePoint(item) {
    const alpha=this.arrivalAlpha??1;
    if(item.point && item.pointAlpha!==alpha){
      item.point.translucencyByDistance=new this.C.NearFarScalar(0,alpha,1e12,alpha);item.pointAlpha=alpha;
    }
    if(item.billboard && item.billboardAlpha!==alpha){
      item.billboard.translucencyByDistance=new this.C.NearFarScalar(0,alpha,1e12,alpha);item.billboardAlpha=alpha;
    }
  }
  endGlyphDissolve(item,glyph=item.billboard) {
    if(item.glyphFade===undefined)return;
    item.glyphFade=undefined;this.fadingGlyphs?.delete(item);
    if(glyph && this.C.Color)glyph.color=this.C.Color.WHITE;
  }
  updateLabelFades(now) {
    this.updateArrivalPoints(now);
    if(this.fadingGlyphs?.size){
      const clock=performance.now();
      for(const item of this.fadingGlyphs){
        const glyph=item.billboard,share=(clock-item.glyphFade)/GLYPH_DISSOLVE_MS;
        if(!glyph || this.items.get(item.entity.entity_id)!==item || !(share<1)){
          this.endGlyphDissolve(item,glyph);
          if(glyph)glyph.show=false;
          continue;
        }
        glyph.color=this.C.Color.WHITE.withAlpha(1-share*share*(3-2*share));
      }
      this.viewer.scene.requestRender?.();
    }
    for(const item of this.fadingLabels){
      if(!item.label || this.items.get(item.entity.entity_id)!==item){this.fadingLabels.delete(item);continue;}
      const leaving=item.labelLeaving!==undefined,alpha=leaving?item.labelLeft*(1-labelFadeAlpha(now-item.labelLeaving,LABEL_FADE_MS)):
        labelFadeAlpha(now-item.labelFadeStart,item.labelFadeDuration);
      item.labelAlpha=alpha;
      if(leaving&&alpha<=0){this.fadingLabels.delete(item);item.labelLeaving=undefined;this.layers[item.entity.kind].labels.remove(item.label);item.label=null;continue;}
      item.label.fillColor=this.labelColour(item).withAlpha(alpha);
      item.label.backgroundColor=this.C.Color.BLACK.withAlpha((item.labelSmall?.55:.7)*alpha);
      if(alpha===1&&!leaving)this.fadingLabels.delete(item);
    }
  }
  releaseModel(item) {
    item.loadBegan=null;
    item.hiddenInterior=null;
    this.modelPromotionQueue?.delete(item);
    item.modelRevision=(item.modelRevision??0)+1;
    item.loadAbort?.abort();item.loadAbort=null;
    this.discardDetailedUpgrade(item);
    this.detailedLoadItems?.delete(item);
    item.removeModelReady?.();item.removeModelReady=null;
    item.removeModelError?.();item.removeModelError=null;
    item.removeModelTextures?.();item.removeModelTextures=null;
    item.rotors?.detach();item.rotors=null;item.rotorsChecked=false;item.spunAt=0;
    item.rotorAngles=null;item.compact=false;
    if(item.model){
      if(item.modelAttached===false)item.model.destroy();
      else this.layers[item.entity.kind].models.remove(item.model);
    }
    item.controlSurfaces=null;item.controlSurfaceSpec=null;item.controlSurfaceSample=null;
    item.gear=null;item.gearSpec=null;item.gearChecked=false;item.gearAt=0;
    item.model=null;item.modelPartsPending=false;item.modelVariant=null;item.modelAttached=false;item.modelAttachmentDirty=false;this.residentModels.delete(item);
  }
  discardDetailedUpgrade(item) {
    const upgrade=item.upgrade;if(!upgrade)return;
    item.upgrade=null;
    this.upgradingModels?.delete(item);
    upgrade.abort?.abort();
    upgrade.removeReady?.();upgrade.removeError?.();upgrade.removeTextures?.();
    upgrade.rotors?.detach();
    if(upgrade.apart)upgrade.model.destroy();
    else if(upgrade.model)this.layers[item.entity.kind]?.models.remove(upgrade.model);
  }
  attachModelForFrame(item,active) {
    if(!item.model)return;
    const attached=item.modelAttached!==false;if(attached===active)return;
    const collection=this.layers[item.entity.kind].models;
    if(active){
      // A warm model can have travelled a long way while absent from the scene.
      if(this.C.Transforms)item.model.modelMatrix=this.matrix(item);
      collection.add(item.model);
    }else{
      // Model.show=false still updates Cesium's scene graph and environment map.
      // Retain ready offscreen models outside the render collection so the warm
      // cache costs memory only.
      withdrawModel(collection,item.model);
    }
    item.modelAttached=active;
  }
  // Only browser rendering budgets change here; samples and flight clocks do not.
  setPerformanceOptions(options={}) {
    const bounds={maxModels:[1,160],maxDetailedModels:[1,20],maxResidentModels:[2,256],modelCacheSeconds:[0,120],fullRigPixels:[40,1e6],watchedRigPixels:[0,4000],
      modelLoads:[1,8],movingModelLoads:[0,4],rotorMinPixels:[0,64]};
    for(const [key,[low,high]] of Object.entries(bounds))if(Number.isFinite(options[key]))
      this.performance[key]=Math.min(high,Math.max(low,key==='modelCacheSeconds'?options[key]:Math.round(options[key])));
    this.performance.maxResidentModels=Math.max(this.performance.maxModels+1,this.performance.maxResidentModels);
    this.performance.movingModelLoads=Math.min(this.performance.modelLoads,this.performance.movingModelLoads);
    // Depth readbacks for the names belong to pages that can afford the wait (whole_label_occlusion.js).
    this.labelOcclusion?.setDepthChecks?.(!this.leanRigs());
    this.trimModels(performance.now());this.needsLod=true;this.lodScan=null;
  }
  preparingModels() {
    let count=this.pendingModels;
    for(const item of this.residentModels){
      if(item.model?.ready===false && !item.failed)count++;
      if(item.upgrade?.model&&!item.upgrade.apart&&(item.upgrade.model.ready===false||!item.upgrade.texturesReady))count++;
    }
    return count;
  }
  // No model gets ready without frames, so a time without them is not held against any. Back from another tab after
  // more than ten seconds, every model that had arrived meanwhile was given up as late: a warning and a dot for five
  // seconds, and an anchor or a cabin rig was not prepared again at all.
  allowForStillness(now) {
    const still=now-(this.drawnAt??now);this.drawnAt=now;
    if(!(still>STILL_MS))return;
    for(const item of this.residentModels)if(item.modelPreparedAt!==undefined)item.modelPreparedAt=Math.min(now,item.modelPreparedAt+still);
    for(const {upgrade} of this.upgradingModels??[])if(upgrade?.arrivedAt!==undefined)upgrade.arrivedAt=Math.min(now,upgrade.arrivedAt+still);
    for(const kept of [this.warmed,this.rigs])for(const entry of kept?.values()??[])if(entry.pending&&entry.wait){clearTimeout(entry.timer);entry.wait();}
  }
  retirePreparation(now=performance.now()) {
    for(const item of this.residentModels){
      if(item.model?.ready!==false||item.failed)continue;
      // A model can be loading deliberately without owning the selection.
      // Arriving at an aircraft asks for its model while the camera is still
      // gliding towards it, and until the glide lands the target is far enough
      // off to be 'hidden' -- so this rule would release the very load the glide
      // was meant to be overlapping, and the next beat would start it again.
      const held=(item.modelHeldUntil??0)>now;
      const unused=item.lod==='hidden'&&!item.selected&&!held&&!this.destinationItems?.has(item);
      item.modelUnusedSince=unused?(item.modelUnusedSince??now):null;
      // Ready models keep their warm cache; unready invisible work must not
      // occupy the only moving-camera preparation slot indefinitely.
      if(unused&&now-item.modelUnusedSince>=750){this.releaseModel(item);this.needsLod=true;continue;}
      if(now-(item.modelPreparedAt??now)>=MODEL_PREPARATION_TIMEOUT_MS){
        this.modelFailed(item);this.releaseModel(item);this.applyVisibility(item,item.selected);this.needsLod=true;
      }
    }
  }
  modelStats() {
    let attachedModels=0,readyModels=0,warmModels=0,detailedModels=0,detailedResidentModels=0;
    for(const item of this.residentModels){
      if(item.modelAttached!==false)attachedModels++;
      if(item.modelVariant==='full')detailedResidentModels++;
      if(item.model?.ready!==false && !item.failed){
        if(item.modelAttached===false)warmModels++;
        else if(item.model?.show){readyModels++;if(item.modelVariant==='full')detailedModels++;}
      }
    }
    return {residentModels:this.residentModels.size,pendingModels:this.pendingModels,
      preparingModels:this.preparingModels(),attachedModels,readyModels,warmModels,detailedModels,detailedResidentModels};
  }
  detailedSlotCount() {
    let count=this.detailedLoadItems?.size??0;
    for(const item of this.residentModels)if(item.modelVariant==='full'||(item.upgrade&&!item.upgrade.exterior))count++;
    return count;
  }
  claimDetailedSlot(item,priority=false) {
    if(item.modelVariant==='full'||item.upgrade||this.detailedLoadItems?.has(item))return true;
    const max=this.performance.maxDetailedModels??ENTITY_PERFORMANCE_DEFAULTS.maxDetailedModels;
    if(this.detailedSlotCount()<max)return true;
    // A suspended cabin can be resumed on a quick return, but it must not
    // occupy the last slot needed by the next selection (especially on phones).
    for(const other of this.upgradingModels??[]){
      if(other===item||(!other.upgrade?.reserve&&other.upgrade?.pausedAt===undefined)||other.selected||
         this.pilotOwned(other)||this.destinationItems?.has(other))continue;
      this.discardDetailedUpgrade(other);
      if(this.detailedSlotCount()<max)return true;
    }
    // Invisible full rigs have no frame value. Release one before denying a
    // nearby aircraft; the visible lightweight exterior remains independent.
    const stale=[...this.residentModels].filter(other=>other!==item && other.modelVariant==='full' &&
      other.lod!=='model' && !other.selected && !this.pilotOwned(other) && !this.destinationItems?.has(other));
    stale.sort((a,b)=>(a.lastModelUse??0)-(b.lastModelUse??0));
    for(const other of stale){this.releaseModel(other);if(this.detailedSlotCount()<max)return true;}
    if(!priority)return false;
    // Selection takes the least legible nonpriority rig rather than growing the
    // full-rig set every time the operator changes aircraft. Its position/glyph
    // stays visible and a lightweight exterior may prepare on the next scan.
    const visible=[...this.residentModels].filter(other=>other!==item && other.modelVariant==='full' &&
      !other.selected && !this.pilotOwned(other));
    visible.sort((a,b)=>(a.pixels??0)-(b.pixels??0)||(a.lastModelUse??0)-(b.lastModelUse??0));
    if(visible.length){this.releaseModel(visible[0]);this.applyVisibility(visible[0]);return this.detailedSlotCount()<max;}
    // A selected aircraft and a different manually piloted one can coexist.
    return true;
  }
  // Whether this aircraft's asset has an exterior lighter than its full rig.
  hasLighterModel(item) {return Boolean(this.visualOf(item,{distant:true})?.distant);}
  trimModels(now,reserve=0) {
    // Where only the aircraft the person is with has a full rig (leanRigs), one left over from an earlier
    // selection or cockpit visit goes back to its exterior on the next scan.
    // Only where there is a lighter model to go back to, and not while a pick is still preparing this one. An
    // airframe with no exterior of its own (the air taxi) has its full rig or nothing: taking that away from the
    // watched aircraft made the next scan load it again, and the scan after take it away again, for as long as
    // it stood under the watched size. Its model never arrived, its mark stayed, and its nameplate jumped
    // between the two places a name has, with and without a model (2026-12-17, a phone in 실시간 모니터링).
    if(this.leanRigs())for(const item of [...this.residentModels])
      if(item.modelVariant==='full'&&!this.wantsFullRig(item)&&!item.upgrade&&!item.loading&&
         !this.destinationItems?.has(item)&&now>=(item.modelHeldUntil??0)&&this.hasLighterModel(item)){
        // One that is drawn stands until its exterior can take its place. Let go at once, the aircraft was missing for
        // three to six frames, then a mark, and only then its exterior.
        if(item.lod!=='model'||item.failed||!item.model?.show||item.model.ready===false)this.releaseModel(item);
        else if(!reserve)void this.requestDetailedModel(item,true);
      }
    const unused=[];
    for(const item of this.residentModels)if(item.lod!=='model' && !item.selected && !this.destinationItems?.has(item))unused.push(item);
    unused.sort((a,b)=>a.lastModelUse-b.lastModelUse);
    for(const item of unused)if(now-item.lastModelUse>this.performance.modelCacheSeconds*1000
      || this.residentModels.size+this.pendingModels+reserve>this.performance.maxResidentModels)this.releaseModel(item);
  }
  setLayerVisible(kind,visible) {
    const layer=this.layers[kind];if(!layer)throw new Error('Unknown visual layer');
    layer.visible=Boolean(visible);layer.points.show=layer.labels.show=layer.models.show=layer.visible;
    if(!layer.visible)for(const [id,item] of this.items)if(this.layers[item.entity.kind]===layer)this.chargingCables?.remove(id);
    layer.labels.show=layer.visible&&(layer.showLabels!==false||(kind==='uam'&&layer.showStatus!==false));
    layer.models.show=layer.visible&&layer.showModels!==false;
    for(const item of this.items.values())if(item.entity.kind===kind && !layer.visible){
      this.releaseModel(item);this.releaseBillboard(item);if(item.label){layer.labels.remove(item.label);item.label=null;}item.lod='hidden';item.point.show=false;
    }
    this.frameItems=this.frameItems.filter(item=>this.layers[item.entity.kind].visible);this.needsLod=true;this.lodScan=null;
  }
  setDisplayOptions(kind,{labels=true,status=true,models=true}={}) {
    const layer=this.layers[kind];if(!layer)return;
    layer.showLabels=Boolean(labels);layer.showStatus=kind==='uam'&&Boolean(status);layer.showModels=Boolean(models);
    layer.labels.show=layer.visible&&(layer.showLabels||layer.showStatus);layer.models.show=layer.visible&&layer.showModels;
    for(const item of this.items.values())if(item.entity.kind===kind){
      if(item.label){item.label.text=this.labelText(item,layer);item.label.show=Boolean(item.label.text)&&!item.labelOccluded;}
      if(!layer.showModels && (item.model || item.loading))this.releaseModel(item);
      if(!layer.showModels && item.lod==='model')item.lod='billboard';
      this.applyVisibility(item,item.selected);
    }
    this.needsLod=true;this.lodScan=null;
  }
  // Keep warm nonselected models outside Cesium's render collection until a
  // frame can admit them. The existing glyph covers the transition.
  drainModelPromotions() {
    if(!this.modelPromotionQueue?.size)return;
    const camera=this.viewer.camera,canvas=this.viewer.canvas;
    const checkView=camera?.positionWC && Number.isFinite(camera.frustum?.fovy) &&
      !(this.C.SceneMode && this.viewer.scene.mode===this.C.SceneMode.SCENE2D);
    const view=checkView?{x:camera.positionWC.x,y:camera.positionWC.y,z:camera.positionWC.z,
      dx:camera.directionWC.x,dy:camera.directionWC.y,dz:camera.directionWC.z,
      ux:camera.upWC.x,uy:camera.upWC.y,uz:camera.upWC.z,
      rx:camera.rightWC.x,ry:camera.rightWC.y,rz:camera.rightWC.z,
      tanHalf:Math.tan(camera.frustum.fovy/2),aspect:canvas.clientWidth/Math.max(1,canvas.clientHeight),
      width:canvas.clientWidth,height:canvas.clientHeight}:null;
    let promoted=0;
    for(const item of [...this.modelPromotionQueue]){
      this.modelPromotionQueue.delete(item);
      if(this.items.get(item.entity.entity_id)!==item || item.modelAttached!==false || !item.model || item.failed ||
        item.lod!=='model' || !this.layers[item.entity.kind]?.visible)continue;
      if(view){
        const dx=item.position.x-view.x,dy=item.position.y-view.y,dz=item.position.z-view.z;
        const distance=Math.hypot(dx,dy,dz);
        if(!projectView(item.position,view,this.promotionProjection??={}) && !besideCamera({entity:item.entity,distance}) ||
          chooseLod({distance,previous:'model',selected:item.selected||this.pilotOwned(item),
            sizeM:this.sizeOf(item.assetId,articulatedFlight(item.entity)),viewportHeight:view.height,
            fov:camera.frustum.fovy,modelHoldPixels:this.modelSizes(item,false).hold})!=='model')continue;
      }
      if(!item.selected && !this.pilotOwned(item) && promoted>=2){this.modelPromotionQueue.add(item);continue;}
      this.attachModelForFrame(item,true);
      this.applyVisibility(item,item.selected,true);
      item.modelAttachmentDirty=false;
      if(!item.selected && !this.pilotOwned(item))promoted++;
    }
  }
  // Some rigs have no distant variant. Their seats and displays alone can
  // cost more than the entire exterior. Preserve the exterior and restore
  // exactly the visible nodes when the user approaches or changes aircraft.
  fitParkedCabin(item,selected) {
    const trim=this.trimParkedCabins && !selected && !this.pilotOwned(item) &&
      scheduled(item.entity) && item.entity.flight_phase==='parked' && item.modelVariant==='full' &&
      item.pixels>0 && item.pixels<(item.hiddenInterior?240:200);
    if(trim && !item.hiddenInterior && item.model?.ready && item.model.getNode){
      item.hiddenInterior=[];
      for(const name of ['AeroDT_Cabin','Cockpit_KP2A_transplant']){
        const node=item.model.getNode(name);
        if(node?.show){item.hiddenInterior.push(node);node.show=false;}
      }
    }else if(!trim && item.hiddenInterior){
      for(const node of item.hiddenInterior)node.show=true;
      item.hiddenInterior=null;
    }
  }
  applyVisibility(item,selected=false,deferModelTransfer=false) {
    if(item.hiddenInterior || (this.trimParkedCabins && item.lod==='model'))this.fitParkedCabin(item,selected);
    // Measure from the original model request through Cesium's geometry
    // and texture preparation. Cancelled or recycled requests do not count.
    if(item.loadBegan!=null && !item.failed && item.model?.ready && item.modelTexturesReady && !item.modelPartsPending){
      this.onModelPrepared?.(performance.now()-item.loadBegan,false);
      item.loadBegan=null;
    }
    const visible=this.layers[item.entity.kind].visible && item.lod!=='hidden';
    // A model's moving parts are prepared only in a frame that asks for it, and nothing of it is drawn before the last one
    // is through (stageAirframe). So one whose seat is asked for stands in the scene however far off or out of sight it is.
    const seat=item.seatWantedUntil!==undefined && performance.now()<item.seatWantedUntil;
    const modelWanted=visible && this.layers[item.entity.kind].showModels!==false && (item.lod==='model' || seat) && !!item.model && !item.failed;
    // Parsing a GLB is not GPU readiness. Keep the glyph until Cesium can draw
    // the model, while allowing the model to prepare its asynchronous resources.
    const modelStood=item.model?.show && item.modelAttached===true;
    // The chosen one keeps its model from afar, and changes to its picture where the others do: that has the ring round
    // it. One without a picture is marked once it is down to a few pixels.
    const pictured=Boolean(item.handOver && (selected||this.pilotOwned(item)) && this.far?.ready(item.assetId));
    const locator=scheduled(item.entity) && !item.failed && (selected||this.pilotOwned(item)) &&
      item.pixels<(pictured?(item.located?item.handOver.enter:item.handOver.hold):5);
    item.located=locator;
    if(item.model){item.model.show=modelWanted && (seat || item.modelPartsPending===true || !(locator && pictured));item.modelWasReady=item.model.ready!==false;
      if(!deferModelTransfer){
        const attach=Boolean(modelWanted || (!item.failed && (item.model.ready===false || item.modelTexturesReady===false)));
        if(attach && item.modelAttached===false && item.model.ready!==false && item.modelTexturesReady!==false && !selected && !this.pilotOwned(item)){
          (this.modelPromotionQueue ??= new Set()).add(item);
        }else this.attachModelForFrame(item,attach);
      }
      item.modelAttachmentDirty=deferModelTransfer;}
    const modelVisible=modelWanted && item.model.ready!==false && item.modelAttached!==false && !item.modelPartsPending;
    // A model still loading falls back to its glyph rather than to a dot, so an
    // aircraft does not shrink to three pixels while its file arrives. A model
    // that FAILED still falls back to the point: that is what the warning tells
    // the operator, and a broken asset should look like a broken asset rather
    // than like a smaller aircraft.
    const wantsGlyph=visible && (locator || (!modelVisible &&
      (item.lod==='billboard' || (item.lod==='model' && !item.failed))));
    const glyph=wantsGlyph?this.billboardFor(item):item.billboard;
    if(glyph){
      // A mark whose model has just come in is not cut away: it thins out over the model (GLYPH_DISSOLVE_MS,
      // updateLabelFades), so the model is seen arriving through it. A mark wanted again, or an aircraft that
      // is no longer drawn, ends the dissolve at once.
      if(wantsGlyph || !visible)this.endGlyphDissolve(item,glyph);
      else if(glyph.show && modelVisible && item.glyphFade===undefined && this.C.Color){
        item.glyphFade=performance.now();(this.fadingGlyphs??=new Set()).add(item);
      }
      glyph.show=wantsGlyph || item.glyphFade!==undefined;
      // A far picture comes up softly by itself, but not where it takes the place of the model.
      if(modelStood && wantsGlyph)glyph.shown=1;
      const size=locator?ICON_SIZE_PX:item.lod==='model'?28:item.entity.kind==='uam'?uamGlyphPixels(item):ICON_SIZE_PX;
      glyph.width=glyph.height=size;
    }
    // No glyph could be made: the dot is what is left, exactly as before.
    const glyphVisible=wantsGlyph && Boolean(glyph);
    item.point.show=visible && !glyphVisible && (!modelVisible || (selected && item.pixels<3));
    item.point.pixelSize=selected?6:item.hovered?7:3;item.point.outlineWidth=selected || item.hovered?1.5:0;
    item.point.outlineColor=item.hovered?this.hoverColour:this.selectedColour;
    if(this.arrivalAlpha!==undefined)this.fadePoint(item);
    // Whatever the object is drawn as, hovering it has to show. Only the dot
    // used to change, so an aircraft near enough to be a model or a glyph --
    // which is most of the time an operator is trying to click one -- gave no
    // sign at all of what was about to be picked.
    this.emphasise(item,selected);
  }
  // The pointer is over this one, or it is the selected one. A model gets an
  // outline drawn around it, a glyph grows; both read at a glance without
  // moving anything or changing what the object is.
  emphasise(item,selected=false) {
    const marked=Boolean(item.hovered || selected);
    const colour=item.hovered?this.hoverColour:this.selectedColour;
    if(item.model){
      item.model.silhouetteColor=colour;
      // Cesium extrudes each skinned part separately. On an articulated UAM
      // that draws offset copies of the blades, gear and cabin as it is picked.
      const outline=marked&&!(this.operationsView&&item.entity.kind==='uam'&&articulatedFlight(item.entity));
      item.model.silhouetteSize=outline?(item.hovered?HOVER_SILHOUETTE_PX:SELECTED_SILHOUETTE_PX):0;
    }
    if(item.billboard){
      item.billboard.scale=marked?(item.hovered?HOVER_GLYPH_SCALE:SELECTED_GLYPH_SCALE):1;
      // A mark thinning out over its model keeps the alpha its dissolve gave it (updateLabelFades).
      if(item.glyphFade===undefined)item.billboard.color=marked?colour:this.C.Color.WHITE;
    }
  }
  setHovered(id) {
    if(this.hoveredId===id)return;
    const previous=this.items.get(this.hoveredId);if(previous){previous.hovered=false;this.applyVisibility(previous,previous.selected);}
    this.hoveredId=id;
    const item=this.items.get(id);if(item){item.hovered=true;this.applyVisibility(item,item.selected);}
    // Its name may be one that is only written while it is pointed at.
    if((previous??item)?.entity.kind==='uam'&&(previous?.label||item&&!item.label))this.needsLod=true;
  }
  setAssets(catalog){for(const asset of catalog.assets ?? [])if(asset.uri?.startsWith('/visual-assets/'))this.assets.set(asset.asset_id,asset);this.needsLod=true;}
  // {asset_id: metres}. Models already loaded at another size are let go so the
  // next scan builds them again at the new one.
  setModelSpans(spans){
    const next=new Map(Object.entries(spans ?? {}).filter(([,metres])=>Number(metres)>0).map(([id,metres])=>[id,Number(metres)]));
    let changed=next.size!==this.scales.size;
    for(const [id,metres] of next)if(this.scales.get(id)!==metres)changed=true;
    if(!changed)return;
    this.scales=next;
    for(const item of this.items.values())if(item.model || item.loading)this.releaseModel(item);
    this.needsLod=true;
  }
  // What the thing measures on screen: the size it is drawn at, which is the
  // span when one was given and the file's own extent when it was not.
  sizeOf(assetId,scenario=false){const asset=this.assets.get(assetId);return this.scales.get(assetId) ?? (scenario?asset?.flight_visual?.size_m:null) ?? asset?.size_m ?? 0;}
  // What the file has to be multiplied by to measure that. The scheduled day
  // and the physical twin draw one shared flight rig for every cabin class, so
  // it is scaled to the size that airframe's own metadata gives its class; an
  // acquired library model is already at its documented size, so it is drawn
  // as authored unless a span was pushed in. A rig that never declared what it
  // measures is left alone rather than guessed at.
  scaleOf(assetId,scenario=false){
    return visualModelScale(this.assets.get(assetId),{flight:scenario,span:this.scales.get(assetId)});
  }
  // The file and the scale as one answer. Every view of an item asks here,
  // so no caller can end up drawing one model at the other one's size.
  visualOf(item,{distant=false,compact=false}={}){
    return visualModelChoice(this.assets.get(item.assetId),{flight:articulatedFlight(item.entity),span:this.scales.get(item.assetId),distant,compact});
  }
  // Take one source off the map now, rather than waiting for the wire to stop
  // carrying it. Closing the day's console is the operator saying that day is no
  // longer what the twin is showing; if the stream were slow, stale or refused,
  // its aircraft would otherwise stand on the map as though they still were.
  // Everything of one source, taken off the map at once - the scheduled day is
  // handed back, and its aircraft stop being the twin's state that instant.
  //
  // The source is also disowned until the server agrees. A snapshot encoded
  // before the hand-back and delivered after it still carries every one of
  // those aircraft, and putting them back would strand them there for good:
  // the server never sends them again, so nothing would ever remove them. That
  // is what a day that "will not turn off" looks like from the operator's chair.
  dropSource(source) {
    (this.disowned ??= new Set()).add(source);
    let dropped=0;
    for(const [id,item] of this.items)if(item.entity?.source===source) {
      const layer=this.layers[item.entity.kind];
      layer.points.remove(item.point);if(item.label)layer.labels.remove(item.label);
      this.releaseModel(item);this.releaseBillboard(item);this.items.delete(id);this.samples.forget(id);dropped++;
    }
    this.chargingCables?.retain([...this.items.values()].map(item=>item.entity));
    this.frameItems=this.frameItems.filter(item=>this.items.get(item.entity.entity_id)===item);
    this.fadingLabels=new Set([...this.fadingLabels].filter(item=>this.items.get(item.entity.entity_id)===item));
    this.needsLod=true;this.stats.total=this.items.size;
    return dropped;
  }
  // The source is expected again: a day put back on the map is the twin's state
  // once more, and its aircraft are to be drawn.
  ownSource(source) {return Boolean(this.disowned?.delete(source));}
  // A saved flight is a different point in time. Keep receiving the day in
  // this tab, without drawing a second aircraft on the recording's gate.
  setSingleReplay(active) {
    if(Boolean(active)===Boolean(this.singleReplay))return false;
    this.singleReplay=Boolean(active);
    if(this.singleReplay)for(const [id,item] of this.items){
      if(item.entity.source!=='scenario')continue;
      item.lod='hidden';
      this.applyVisibility(item);
      if(item.label){this.layers[item.entity.kind].labels.remove(item.label);item.label=null;}
      this.chargingCables?.remove(id);
    }
    this.lodScan=null;this.needsLod=true;
    return true;
  }
  // Cockpit metadata may replace an unversioned rig URL. Queue this only
  // when the UAM domain opens, in parallel with the map and route setup.
  prepareFlightAssets(details) {
    this.warmQueue=Promise.allSettled([this.warmQueue,details]).then(()=>{});
  }
  // A scenario's airframes are prepared when the day first shows them parked,
  // not when the first one takes off in front of the camera. What is prepared
  // is the file the map draws them from: the exterior of a type, on a handheld
  // or lean page its compact model (four types are 23 MB of files; their cabin
  // rigs, 113 MB of files and 820 MB of textures, follow in prepareRigs). One
  // anchor model per type is loaded, its programs are linked without it ever
  // being drawn, and it is then kept outside the rendered collection: its glTF
  // buffers, textures and every program stay resident, so the aircraft that
  // later appear are cache hits instead of a 1-2 s parse, upload and Direct3D
  // link wait each (measured 3.6-5.2 s for two). One at a time, so the map
  // does not stall for all of them at once.
  warmAsset(assetId) {
    if(!assetId || this.disposed || !this.viewer?.scene?.camera)return false;
    this.warmed??=new Map();
    if(this.warmed.has(assetId))return false;
    const base=this.assets.get(assetId);
    if(!(base?.flight_visual?.uri||base?.uri))return false;
    const entry={model:null,pending:true,showUntil:0,abort:new AbortController()};
    this.warmed.set(assetId,entry);
    this.warmQueue=(this.warmQueue??Promise.resolve()).then(()=>this.loadWarmAsset(assetId,entry,true))
      .catch(()=>this.finishWarmAsset(entry,true));
    return true;
  }
  async loadWarmAsset(assetId,entry,light) {
    const C=this.C,scene=this.viewer.scene,camera=scene.camera;
    if(this.disposed)return;
    try {
      const asset=this.assets.get(assetId);
      const visual=visualModelChoice(asset,{flight:true,span:this.scales?.get(assetId),
        distant:light,compact:light&&(handheld()||this.leanRigs())});
      // Ahead of the camera and below the ground there: inside the frustum, so
      // it is drawn and its programs compiled, and behind the terrain, so it
      // is not seen.
      const carto=camera.positionCartographic;
      const ahead=Math.max(300,(carto?.height??0)*.02);
      const p=camera.positionWC,d=camera.directionWC;
      const position=C.Cartesian3.fromElements?.(p.x+d.x*ahead,p.y+d.y*ahead,p.z+d.z*ahead) ?? {x:p.x+d.x*ahead,y:p.y+d.y*ahead,z:p.z+d.z*ahead};
      let matrix=C.Matrix4?.fromTranslation?.(position);
      if(C.Cartographic?.fromCartesian && scene.globe?.getHeight){
        const at=C.Cartographic.fromCartesian(position);
        if(at){const ground=scene.globe.getHeight(at);at.height=(Number.isFinite(ground)?ground:0)-200;
          matrix=C.Matrix4.fromTranslation(C.Cartographic.toCartesian?.(at)??C.Cartesian3.fromRadians(at.longitude,at.latitude,at.height));}
      }
      entry.uri=visual.uri;
      entry.scale=visual.scale;
      const model=await loadVisualModel(C,visual,`warm:${assetId}`,matrix,undefined,visual.scale,
        {signal:entry.abort.signal,rotors:visualRotors(asset,visual),scene});
      if(this.disposed||!entry.pending){model.destroy();return;}
      // Hidden while it loads (Cesium still prepares a hidden model).
      model.show=false;
      entry.model=this.layers.uam.models.add(model);
      // fromGltfAsync returns before GPU preparation. Keep the queue occupied
      // through readyEvent and the linking of its programs, not merely the fetch.
      await new Promise(resolve=>{
        entry.complete=resolve;
        entry.listeners=[];
        entry.textureReady=model.texturesReady===true||texturesComeWithModel(model);
        entry.listeners.push(model.texturesReadyEvent?.addEventListener(()=>{
          // Cesium builds the draw commands once more with them, in the update after this event.
          entry.textureReady=entry.rebuilding=true;scene.requestRender?.();
        }));
        // An anchor taken out of the frames while a hand moves the map (settleWarmAssets) is not late, nor is one that
        // no frame was drawn for (allowForStillness).
        const wait=entry.wait=()=>{entry.timer=setTimeout(()=>entry.apart||performance.now()-(this.drawnAt??Infinity)>STILL_MS?
          wait():this.finishWarmAsset(entry,true),entry.staged&&model.ready===true?MODEL_PROGRAMS_TIMEOUT_MS:MODEL_PREPARATION_TIMEOUT_MS);};
        wait();
        // Its programs are linked beside the frames and its draws withheld (parallel_shader_compile.js). Where the
        // driver cannot do that, it is drawn for a moment under the ground instead.
        entry.staged=stageAirframe(C,scene,model,()=>{entry.linked=true;model.show=false;return false;},
          {aside:!entry.opening,prepareSun:entry.opening===true&&this.deferAnchors?.()===true});
        model.show=entry.staged;
        const shown=()=>{if(this.disposed || !entry.pending || entry.model!==model)return;
          clearTimeout(entry.timer);wait();
          if(!entry.staged){model.show=true;entry.showUntil=performance.now()+250;}
          scene.requestRender?.();};
        if(model.ready===true)shown();else entry.listeners.push(model.readyEvent?.addEventListener(shown));
        // Only noted here. The event comes out of the model's own update: taken away in it, the model throws in the
        // rest of that update, and after a frame that throws the map is not drawn again (settleWarmAsset removes it).
        entry.listeners.push(model.errorEvent?.addEventListener(()=>{entry.broken=true;scene.requestRender?.();}));
        scene.requestRender?.();
      });
    } catch {this.finishWarmAsset(entry,true);}
  }
  finishWarmAsset(entry,failed=false) {
    clearTimeout(entry.timer);
    for(const remove of entry.listeners??[])remove?.();
    entry.listeners=[];entry.pending=false;entry.showUntil=0;
    if(entry.model){
      entry.model.show=false;
      if(!failed)this.setApart(entry,true);
      else{
        if(entry.apart)entry.model.destroy();else this.layers.uam.models.remove(entry.model);
        entry.model=null;
      }
    }
    if(failed)entry.abort?.abort();
    const complete=entry.complete;entry.complete=null;complete?.();
  }
  // Outside the rendered collection a model is memory only: no update, no upload and no link in any frame.
  setApart(entry,apart) {
    if(!entry.model || Boolean(entry.apart)===apart)return;
    const models=this.layers.uam.models;
    if(apart)withdrawModel(models,entry.model);else models.add(entry.model);
    entry.apart=apart;
    if(!apart&&entry.pending&&entry.wait){clearTimeout(entry.timer);entry.wait();}   // the time it stood aside does not count
  }
  // Every frame: finished anchors are put aside, and the work on the others stops while a hand moves the map.
  settleWarmAssets(now) {
    const aside=this.modelsMoving===true||Boolean(this.pickedOnItsWay());
    // These are hidden copies for a later close-up. Visible models still
    // load normally, even when the first regional map is under its cover.
    if(this.anchorsDeferred&&!aside&&!this.deferAnchors?.()){
      this.anchorsDeferred=false;
      for(const item of this.items.values()){
        if(item.entity.kind==='uam'&&item.entity.source==='scenario')this.warmAsset(item.assetId);
      }
    }
    for(const entry of this.warmed?.values()??[])this.settleWarmAsset(entry,now,aside);
    for(const entry of this.rigs?.values()??[])this.settleWarmAsset(entry,now,aside);
    this.prepareRigs(now);
  }
  // The aircraft somebody has picked or flies, while its programs are being linked. They are linked a few at a time,
  // and the first in the collection takes every place that gets free: what is only kept ready for later stands aside,
  // and the others have no longer than they had.
  pickedOnItsWay() {
    for(const item of this.upgradingModels??[])
      if((item.selected||this.pilotOwned(item))&&item.upgrade?.staging&&!item.upgrade.exterior&&item.upgrade.model?.ready!==false)return item;
    return null;
  }
  settleWarmAsset(entry,now,aside=this.modelsMoving===true) {
    if(!entry.pending || !entry.model)return;
    if(entry.broken){entry.broken=false;this.finishWarmAsset(entry,true);return;}
    if(entry.rebuilding){entry.rebuilding=false;return;}
    if((entry.linked || entry.showUntil && now>=entry.showUntil) &&
       (entry.textureReady||entry.model.texturesReady===true))this.finishWarmAsset(entry);
    else this.setApart(entry,aside);
  }
  // The aircraft a cabin rig could be wanted for next: those drawn as models in this view, the selected one
  // first and then the largest. A type with a full rig on the map already has its files and programs resident.
  rigTypes() {
    const near=this.frameItems.filter(item=>item.lod==='model'&&!item.failed&&item.entity.kind==='uam'&&articulatedFlight(item.entity));
    near.sort((a,b)=>Number(Boolean(b.selected))-Number(Boolean(a.selected))||b.pixels-a.pixels);
    return [...new Set(near.map(item=>item.assetId))].filter(id=>this.assets.get(id)?.flight_visual?.distant_uri).slice(0,RIGS_KEPT);
  }
  hasResidentRig(assetId) {
    for(const item of this.residentModels)if(item.assetId===assetId&&(item.modelVariant==='full'||item.upgrade&&!item.upgrade.exterior))return true;
    return false;
  }
  // At overview height only navigation lights are drawn. Decode the most
  // common silhouettes while the map opens. Never wait for these to uncover.
  prepareWatchPictures(signal,nav=globalThis.navigator) {
    const {far}=this,layer=this.layers.uam,network=nav?.connection;
    if(!far?.draws||this.disposed||!layer.visible||layer.showModels===false||signal?.aborted||
       network?.saveData||network?.type==='cellular'||/^(slow-2g|2g|3g)$/.test(network?.effectiveType))return;
    const count=new Map();
    for(const {entity,assetId,failed} of this.items.values()){
      if(!assetId||failed||entity.kind!=='uam'||entity.source!=='scenario'||GROUND_PHASES.has(entity.flight_phase))continue;
      count.set(assetId,(count.get(assetId)??0)+1);
    }
    // 832 × 896, RGBA + RG, including mipmaps is under 6 MiB per type.
    const limit=far.small&&!(nav?.deviceMemory>=6)?2:5;
    return far.listing.then(()=>{
      if(this.disposed||signal?.aborted||!far.draws||!far.scene.aerodtCovered||!layer.visible||layer.showModels===false)return;
      const ranked=[...count].filter(([id])=>far.pictures(id)).sort((a,b)=>b[1]-a[1]);
      for(const [id] of ranked.slice(0,limit))far.ready(id);
    });
  }
  // A regional overview draws symbols. There is no nearby model for rigTypes to choose.
  // Prepare just one transferable model, for the most common type in flight today.
  prepareWatchRig() {
    const layer=this.layers.uam,connection=globalThis.navigator?.connection;
    if(this.disposed||handheld()||this.leanRigs()||!layer.visible||layer.showModels===false||
       connection?.saveData||/^(slow-2g|2g|3g)$/.test(connection?.effectiveType)||(this.rigs?.size??0)>=RIGS_KEPT)return;
    const counts=new Map();
    for(const {entity,assetId,failed} of this.items.values()){
      if(failed||entity.kind!=='uam'||entity.source!=='scenario'||GROUND_PHASES.has(entity.flight_phase))continue;
      const visual=this.assets.get(assetId)?.flight_visual;
      if(visual?.uri&&visual.distant_uri)counts.set(assetId,(counts.get(assetId)??0)+1);
    }
    const [id]=[...counts].sort((a,b)=>b[1]-a[1])[0]??[];
    if(!id||this.rigs?.has(id)||this.hasResidentRig(id))return;
    const entry={assetId:id,model:null,pending:true,opening:true,showUntil:0,abort:new AbortController()};
    (this.rigs??=new Map()).set(id,entry);
    // Resolve the versioned URL after the cockpit catalogue arrives, like the other anchors.
    this.warmQueue=(this.warmQueue??Promise.resolve()).then(()=>{
      if(entry.pending&&!this.disposed)return this.loadWarmAsset(id,entry,false);
    }).catch(()=>this.finishWarmAsset(entry,true));
    return entry;
  }
  finishWatchRig(entry,opened) {
    if(!entry||this.rigs?.get(entry.assetId)!==entry)return;
    entry.opening=false;
    if(opened&&!entry.broken&&entry.model?.ready&&(entry.textureReady||entry.model.texturesReady)){
      // The deadline can precede the last shader link. A real pick stages the
      // model with its own lighting anyway, so keep the decoded GLB in that case.
      if(entry.pending)this.finishWarmAsset(entry);
      return;
    }
    this.rigs.delete(entry.assetId);
    this.finishWarmAsset(entry,true);
  }
  // A phone can spend several seconds preparing the cabin after a tap. Use the
  // existing detailed slot only for a sustained follow on a capable device.
  // Keep drawing the light exterior until the usual size or seat test passes.
  prepareTrackedSeat(now,nav=globalThis.navigator) {
    const network=nav?.connection;
    const item=this.cameraFollowing&&this.leanRigs()&&this.frameItems.find(i=>i.selected&&i.lod==='model'&&
      i.entity.kind==='uam'&&i.entity.source==='scenario');
    if(!item||item.failed||item.modelVariant!=='distant'||!item.model?.ready||item.modelPartsPending||
       !this.assets.get(item.assetId)?.cockpit||!this.layers.uam.visible||this.layers.uam.showModels===false||
       !roomForSeat(nav)||!network||network.saveData||
       network.effectiveType!=='4g'||network.type==='cellular'||this.viewer.scene.aerodtCovered){
      this.seatCandidate=null;
      return;
    }
    if(this.seatCandidate!==item){
      this.seatCandidate=item;this.seatCandidateSince=now;return;
    }
    // The camera moves throughout a flight. Respect the moving upload limit.
    // After an explicit entry, leave future requests to the pilot until the
    // selection changes. Otherwise a long chase could reload the same cabin.
    const slots=this.modelsMoving?this.performance.movingModelLoads:this.performance.modelLoads;
    if(now-this.seatCandidateSince<FOLLOWED_SEAT_MS||item.upgrade||item.loading||item.seatWantedUntil!==undefined||
       this.wantsFullRig(item)||this.detailedSlotCount()||this.preparingModels()>=slots)return;
    void this.requestDetailedModel(item,false,{reserve:true});
  }
  // Further cabin rigs (6 to 40 MB per file and 16 to 370 MB of textures each) wait for the visible view.
  // Never on a handheld or lean page, which draws one only for the aircraft somebody is with. Elsewhere one
  // at a time, for the types near the camera, and only once no cover stands over the map, its tiles are loaded
  // and the camera has rested (`viewLoaded` is the map's answer to the first two). The first aircraft of the type
  // to be picked or approached takes the finished rig over (takeWarmAsset); until then its exterior is drawn.
  prepareRigs(now) {
    if(!this.viewLoaded || this.disposed || now-(this.rigsCheckedAt??-Infinity)<RIG_CHECK_MS)return;
    this.rigsCheckedAt=now;
    this.prepareTrackedSeat(now);
    const layer=this.layers.uam,rigs=this.rigs??=new Map();
    const types=handheld()||this.leanRigs()||!layer.visible||layer.showModels===false?[]:this.rigTypes();
    let busy=false;
    for(const [id,entry] of rigs){
      if(!entry.pending)continue;
      if(entry.opening||types.includes(id))busy=true;
      else{rigs.delete(id);this.finishWarmAsset(entry,true);}   // the view has moved on: so does the line
    }
    const next=busy?undefined:types.find(id=>!rigs.has(id)&&!this.hasResidentRig(id));
    if(!next || this.modelsMoving || this.preparingModels() || !this.viewLoaded()){this.restingSince=null;return;}
    this.restingSince??=now;
    if(now-this.restingSince<RIG_REST_MS)return;
    for(const [id,entry] of rigs)if(rigs.size>=RIGS_KEPT&&!types.includes(id)){rigs.delete(id);this.finishWarmAsset(entry,true);}
    if(rigs.size>=RIGS_KEPT)return;
    const entry={model:null,pending:true,showUntil:0,abort:new AbortController()};
    rigs.set(next,entry);
    void this.loadWarmAsset(next,entry,false);
  }
  // Ownership of a prepared rig passes exactly once, to the first aircraft that is drawn in full. One still on
  // its way passes too: its download or its uploads go on as that aircraft's own. The light anchors stay.
  takeWarmAsset(assetId,visual) {
    const entry=this.rigs?.get(assetId);
    if(!entry || entry.broken || visual.distant || entry.uri!==visual.uri || entry.scale!==visual.scale)return null;
    let model=entry.model;
    if(model?.isDestroyed?.())model=null;
    if(model && entry.pending && model.ready!==false)return null;
    if(model && !entry.apart)withdrawModel(this.layers.uam.models,model);
    entry.model=null;this.rigs.delete(assetId);
    this.finishWarmAsset(entry,true);
    if(!model)return null;
    // The aircraft stages the rig again with its own rotors and light, including any remaining links.
    if(entry.staged)delete model.update;
    model.show=false;
    return model;
  }
  // Whether a full rig could be on the map in a moment: prepared, or its files and materials resident with another
  // aircraft of the type. If not, the exterior comes first and is drawn until the rig is ready. Someone taking the
  // seat waits for the cabin itself, and gets it by the shortest way.
  rigAtHand(item) {
    const entry=this.rigs?.get(item.assetId);
    if(entry?.model&&!entry.pending || performance.now()<(item.seatWantedUntil??0))return true;
    for(const other of this.residentModels)if(other.assetId===item.assetId&&other.modelVariant==='full'&&other.model?.ready!==false)return true;
    return false;
  }
  replace(snapshot) {
    snapshot=this.withoutDisowned(snapshot);
    if(!this.samples.replace(snapshot,performance.now()))return;
    const C=this.C;
    for(const [id,sample] of this.samples.entries){
      const layer=this.layers[sample.entity.kind];if(!layer)continue;
      let item=this.items.get(id);
      if(!item){const position=C.Cartesian3.fromArray(sample.entity.position_ecef_m);
        item={position,lod:'hidden',model:null,loading:false,failed:false,label:null,
          point:layer.points.add({id,position,pixelSize:3,color:this.colors[scheduled(sample.entity)?'scheduled':sample.entity.kind],outlineWidth:0,show:false})};this.items.set(id,item);
        if(sample.entity.kind==='uam' && sample.entity.source==='scenario'){
          if(this.deferAnchors?.())this.anchorsDeferred=true;
          else this.warmAsset(displayAssetId(sample.entity,this.assets));
        }
      }
      item.entity=sample.entity;
      if(item.label){const text=this.labelText(item,layer);
        if(item.label.text!==text)item.label.text=text;item.label.show=Boolean(text)&&!item.labelOccluded;}
      const drawn=displayAssetId(sample.entity,this.assets);   // KP-2A or KP2A-SKID, fixed per aircraft
      if(item.assetId!==drawn){this.releaseModel(item);this.releaseBillboard(item);item.failed=false;item.compactFailed=false;item.assetId=drawn;}
    }
    for(const [id,item] of this.items)if(!this.samples.entries.has(id)){
      const layer=this.layers[item.entity.kind];layer.points.remove(item.point);if(item.label)layer.labels.remove(item.label);
      this.releaseModel(item);this.releaseBillboard(item);this.items.delete(id);
    }
    this.chargingCables?.retain([...this.items.values()].map(item=>item.entity));
    this.frameItems=this.frameItems.filter(item=>this.items.get(item.entity.entity_id)===item);
    this.needsLod=true;this.stats.total=this.items.size;
  }
  // A snapshot with nothing of a disowned source in it is the server having
  // caught up, so the source is accepted again from the next one. Until then
  // its entities are taken out of the frame rather than drawn.
  withoutDisowned(snapshot) {
    if(!this.disowned?.size)return snapshot;
    const entities=snapshot.entities ?? [];
    const present=new Set();
    for(const entity of entities)if(this.disowned.has(entity.source))present.add(entity.source);
    for(const source of [...this.disowned])if(!present.has(source))this.disowned.delete(source);
    if(!present.size)return snapshot;
    return {...snapshot,entities:entities.filter(entity=>!present.has(entity.source))};
  }
  // `seat`: asked for by a cockpit entry or a manual assignment, which need the full rig (see leanRigs).
  prepareFocus(item,now=performance.now(),seat=false) {
    if(!item || this.layers[item.entity.kind]?.showModels===false || !this.assets.has(item.assetId))return false;
    // The camera can still be far from an aircraft requested a second time.
    if(item.upgrade)item.upgrade.wasSelected=false;
    if(seat){item.seatWantedUntil=now+MODEL_PREPARATION_HOLD_MS;
      if(item.model && (item.model.show===false || item.modelAttached===false))this.applyVisibility(item,item.selected);}
    // The hold goes on before the sweep, or this call retires its own request.
    item.lastModelUse=now;item.modelHeldUntil=now+MODEL_PREPARATION_HOLD_MS;this.retirePreparation(now);
    if(!item.model)void this.loadModel(item,true);
    else if(item.modelVariant==='distant'&&(!this.leanRigs()||this.wantsFullRig(item)))void this.requestDetailedModel(item);
    return item.loading===true || item.model?.ready===false || Boolean(item.upgrade);
  }
  // The map's LOD is decided from its own camera. The cockpit lens reuses the
  // same scene, but must briefly show traffic the map camera culled. Do not
  // rewrite `lod` or the snapshot: restore every primitive before map render.
  showCameraTraffic(pose,ownId,now=performance.now()) {
    const [px,py,pz]=pose.position,forward=pose.direction,up=pose.up;
    const right=[forward[1]*up[2]-forward[2]*up[1],forward[2]*up[0]-forward[0]*up[2],forward[0]*up[1]-forward[1]*up[0]];
    const candidates=[];
    for(const value of this.items.values()){
      const kind=value.entity?.kind;
      if((kind!=='uam'&&kind!=='aircraft')||value.entity.entity_id===ownId||!this.layers[kind]?.visible||!value.position)continue;
      const dx=value.position.x-px,dy=value.position.y-py,dz=value.position.z-pz;
      const distance=Math.hypot(dx,dy,dz);
      if(!(distance>0&&distance<=CAMERA_TRAFFIC_RANGE_M))continue;
      const ahead=dx*forward[0]+dy*forward[1]+dz*forward[2];
      if(ahead<=0)continue;
      const across=Math.abs(dx*right[0]+dy*right[1]+dz*right[2]);
      const above=Math.abs(dx*up[0]+dy*up[1]+dz*up[2]);
      if(across>ahead*CAMERA_TRAFFIC_TAN_HALF||above>ahead*CAMERA_TRAFFIC_TAN_HALF/CAMERA_TRAFFIC_ASPECT)continue;
      candidates.push({value,distance});
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    const saved=[];
    if(this.far)this.far.lens=true;
    const restore=()=>{
      let failure=null;
      if(this.far)this.far.lens=false;
      for(let i=saved.length-1;i>=0;i--){
        const {value,pointShow,pointPosition,billboard,billboardShow,billboardPosition,model,modelShow,modelMatrix,attached}=saved[i];
        try{if(model){model.show=modelShow;model.modelMatrix=modelMatrix;
          if(value.model===model&&value.modelAttached!==attached)this.attachModelForFrame(value,attached);}}
        catch(error){failure??=error;}
        try{if(billboard){billboard.show=billboardShow;billboard.position=billboardPosition;}}
        catch(error){failure??=error;}
        try{if(value.point){value.point.show=pointShow;value.point.position=pointPosition;}}
        catch(error){failure??=error;}
      }
      if(failure)throw failure;
    };
    let loadRequested=false;
    try{
      for(const {value} of candidates.slice(0,CAMERA_TRAFFIC_LIMIT)){
        const layer=this.layers[value.entity.kind],model=value.model;
        saved.push({value,pointShow:value.point?.show,pointPosition:value.point?.position,
          billboard:value.billboard,billboardShow:value.billboard?.show,billboardPosition:value.billboard?.position,
          model,modelShow:model?.show,
          modelMatrix:model?.modelMatrix&&this.C?.Matrix4?.clone?.(model.modelMatrix) || model?.modelMatrix,
          attached:value.modelAttached});
        value.modelHeldUntil=now+MODEL_PREPARATION_HOLD_MS;
        const ready=model&&!value.failed&&model.ready!==false&&!model.isDestroyed?.()&&layer.showModels!==false;
        if(ready){
          if(value.modelAttached===false)this.attachModelForFrame(value,true);
          model.modelMatrix=this.matrix(value);model.show=true;value.lastModelUse=now;
          if(value.billboard)value.billboard.show=false;
          if(value.point)value.point.show=false;
        }else if(value.billboard){
          if(value.billboard instanceof FarMark)this.poseFarMark(value);
          value.billboard.position=value.position;value.billboard.show=true;
          if(value.point)value.point.show=false;
        }else if(value.point){value.point.position=value.position;value.point.show=true;}
        if(!loadRequested&&!model&&!value.loading&&!value.failed&&layer.showModels!==false&&this.assets.has(value.assetId)){
          loadRequested=true;void this.loadModel(value,false);
        }
        if(!loadRequested&&model&&value.modelVariant==='distant'&&layer.showModels!==false){
          loadRequested=true;void this.requestDetailedModel(value);
        }
      }
    }catch(error){restore();throw error;}
    return restore;
  }
  async loadModel(item,priority=false) {
    if(item.failed && (item.modelFailures??0)>0 && (item.modelFailures??0)<3 && performance.now()>=(item.modelRetryAt??Infinity)){
      this.releaseModel(item);item.failed=false;
    }
    const base=this.assets.get(item.assetId);
    // One decision for the file and the size it is drawn at: visual.flight is
    // the same test the merge used to make on its own, and visual.scale is the
    // scale that goes with the file it chose.
    let visual=this.visualOf(item,{distant:(this.leanRigs()||!priority)&&!this.wantsFullRig(item)||!this.rigAtHand(item),
      compact:!item.compactFailed&&!this.wantsFullRig(item)&&item.pixels>0&&item.pixels<this.compactBelow(item)});
    // Destination preparation reorders the queue; it does not increase GPU
    // concurrency. An explicitly selected single aircraft keeps its own slot.
    if(!priority&&this.destinationItems?.size&&!this.destinationItems.has(item)&&
       [...this.destinationItems].some(target=>!target.failed&&!target.model))return;
    const limit=priority===true?this.performance.modelLoads+1:(this.modelsMoving?this.performance.movingModelLoads:this.performance.modelLoads);
    if(priority===true&&!item.model&&!item.loading&&this.preparingModels()>=limit){
      const stale=[...this.residentModels].find(other=>other!==item&&!other.selected&&other.model?.ready===false&&
        (other.lod==='hidden'||other.modelPriority)&&!this.destinationItems?.has(other));
      if(stale)this.releaseModel(stale);
    }
    if(!visual.uri || item.model || item.loading || item.failed || this.disposed || this.preparingModels()>=limit)return;
    if(!visual.distant && !this.claimDetailedSlot(item,priority===true||item.selected||this.pilotOwned(item))){
      visual=this.visualOf(item,{distant:true});
      if(!visual.distant)return;
    }
    const asset=visual.flight?{...base,...base.flight_visual}:base;
    const rotors=articulatedFlight(item.entity)?visualRotors(base,visual):null;
    this.trimModels(performance.now(),1);
    if(this.residentModels.size+this.pendingModels>=this.performance.maxResidentModels)return;
    item.compact=Boolean(visual.compact);
    if(this.onModelPrepared)item.loadBegan=performance.now();
    item.loading=true;this.pendingModels++;if(!visual.distant)this.detailedLoadItems.add(item);
    const assetId=item.assetId,revision=item.modelRevision,abort=item.loadAbort=new AbortController();
    try {
      const matrix=this.matrix(item);
      const warm=item.entity.kind==='uam'&&this.takeWarmAsset(assetId,visual);
      const model=warm||await loadVisualModel(this.C,visual,item.entity.entity_id,matrix,undefined,visual.scale,
        {signal:abort.signal,rotors,scene:this.viewer.scene});
      const layer=this.layers[item.entity.kind];
      if(this.disposed || this.items.get(item.entity.entity_id)!==item || item.assetId!==assetId || item.modelRevision!==revision || !layer.visible || layer.showModels===false){
        model.destroy();return;
      }
      if(warm){model.id=item.entity.entity_id;model.modelMatrix=matrix;}
      item.rotorSpec=rotors;
      item.controlSurfaceSpec=item.rotorSpec?.control_surfaces;
      item.gearSpec=!visual.distant&&articulatedFlight(item.entity)?asset.landing_gear??null:null;item.gear=null;item.gearChecked=false;
      item.model=layer.models.add(model);item.modelVariant=visual.distant?'distant':'full';item.modelAttached=true;this.residentModels.add(item);item.lastModelUse=performance.now();
      item.modelPartsPending=articulatedFlight(item.entity)&&stageAirframe(this.C,this.viewer.scene,model,()=>{
        item.modelPartsPending=false;item.modelAttachmentDirty=true;
      },{transparentParts:()=>item.rotors?.stagingSweeps(),
         busySelection:warm&&priority?()=>item.selected&&this.busySelection?.():undefined,
         temporaryExterior:visual.distant?()=>item.selected&&item.upgrade&&!item.upgrade.exterior&&
           !item.upgrade.reserve&&this.busySelection?.(item.upgrade):undefined,
         // During a monitor pick, compile the current lighting while the
         // environment map finishes. Still wait for the airframe's materials.
         reflectionWaitMs:item.entity.monitor_replay&&item.selected?120:undefined});
      item.modelPreparedAt=item.lastModelUse;item.modelUnusedSince=null;item.modelPriority=priority===true;
      item.modelTexturesReady=model.ready!==false || texturesComeWithModel(model);
      this.applyVisibility(item,item.selected);
      item.removeModelReady=model.readyEvent?.addEventListener(()=>{
        if(this.disposed || item.model!==model)return;
        this.applyVisibility(item,item.selected);this.needsLod=true;this.viewer.scene.requestRender?.();
      });
      item.removeModelError=model.errorEvent.addEventListener(()=>{if(item.model!==model)return;
        // Model errors can also arrive inside primitive traversal. Show the
        // fallback immediately and transfer the failed resource next frame.
        this.modelFailed(item);this.applyVisibility(item,item.selected,true);});
      item.removeModelTextures=model.texturesReadyEvent?.addEventListener(()=>{
        if(this.disposed || item.model!==model)return;
        // This event runs inside Cesium's primitive traversal. Defer collection
        // changes until our next frame/LOD update so no sibling is skipped.
        item.modelTexturesReady=true;item.modelAttachmentDirty=true;this.needsLod=true;this.viewer.scene.requestRender?.();
      });
      this.viewer.scene.requestRender?.();
    }catch{if(!this.disposed && this.items.get(item.entity.entity_id)===item && item.assetId===assetId && item.modelRevision===revision)this.modelFailed(item);}
    finally{item.loading=false;if(item.loadAbort===abort)item.loadAbort=null;this.pendingModels--;this.detailedLoadItems?.delete(item);this.needsLod=true;
      if(!this.disposed)this.viewer.scene.requestRender?.();}
  }
  // While following a neighbour, a small parked aircraft can keep its
  // articulated exterior. Selection, boarding and the pilot's own aircraft
  // retain the normal upgrade path even before the next camera movement.
  // Where a frame is counted in draw commands (a handheld page, performance_profile.js HANDHELD_FRAME) only the
  // aircraft the person is with can be drawn in full: the one flown by hand, the one whose cockpit is being
  // entered or is occupied, and the selected one once it is seen from close. Every other aircraft is background
  // there and keeps its light exterior at any size (a full rig is 180 commands in view and 20 MB, an exterior
  // under 30 and 1.5 MB). Changing the selection or the view moves the full rig with it.
  leanRigs() {return (this.performance.fullRigPixels??160)>=1e5;}
  // The size under which an aircraft is drawn by its compact model: 48 px, and 120 px for a background aircraft
  // on a lean page.
  compactBelow(item) {return this.leanRigs()&&!item.selected&&!this.wantsFullRig(item)?120:48;}
  wantsFullRig(item) {
    if(this.leanRigs()){
      if(this.pilotOwned(item) || performance.now()<(item.seatWantedUntil??0) ||
         Boolean(item.model && item.model===this.cockpitModel))return true;
      // The watched aircraft earns its full rig when it fills enough of the screen to show the difference (at
      // the usual following distance its exterior, a twentieth of the parts, cannot be told from it), and gives
      // it back a little below that, so a camera resting at the boundary does not swap rigs back and forth.
      const need=this.performance.watchedRigPixels??0;
      return Boolean(item.selected) && item.pixels >= (item.modelVariant==='full' ? need*.8 : need);
    }
    if(item.selected || this.pilotOwned(item))return true;
    const parked=scheduled(item.entity) && item.entity.flight_phase==='parked';
    // The size at which an unselected aircraft earns its full rig: 160 px on a desktop, never on a handheld page
    // (performance_profile.js HANDHELD_FRAME), where only the selected or flown aircraft has one.
    const full=this.performance.fullRigPixels??160;
    return item.pixels >= (parked ? Math.max(this.parkedDetailPixels??160,full) : full);
  }
  // Only move up while resident. A camera hovering at a size boundary
  // cannot evict and reload the same rig on alternating frames.
  upgradeForSize(item) {
    if(this.wantsFullRig(item))return this.requestDetailedModel(item);
    if(item.compact&&item.pixels>=this.compactBelow(item))return this.requestDetailedModel(item,true);
  }
  // Keep the cheap exterior drawn while Cesium fetches and prepares the
  // selected/close-up rig. Collection changes happen in updatePositions, not
  // in a Cesium ready/error callback during primitive traversal.
  async requestDetailedModel(item,exterior=false,{reserve=false}={}) {
    const priority=item.selected||this.pilotOwned(item);
    const limit=priority?this.performance.modelLoads+1:
      this.modelsMoving?this.performance.movingModelLoads:this.performance.modelLoads;
    // `back`: the one way down, for a rig nobody is with any more on a lean page (trimModels).
    const from=item.modelVariant,back=exterior&&from==='full';
    if(from!=='distant'&&!back||!item.model||item.upgrade||item.loading||this.disposed||
      performance.now()<(item.upgradeRetryAt??0)||this.preparingModels()>=limit)return false;
    if(!exterior&&!this.claimDetailedSlot(item,priority))return false;
    const visual=this.visualOf(item,{distant:exterior,
      compact:back&&!item.compactFailed&&item.pixels>0&&item.pixels<this.compactBelow(item)});
    if(exterior&&!visual.distant)return false;
    if(!visual.uri || visual.uri===item.model.url)return false;
    const upgrade={model:null,startedAt:performance.now(),texturesReady:false,error:false,exterior,reserve,compact:Boolean(visual.compact),abort:new AbortController()};
    upgrade.wasSelected=Boolean(item.selected);
    item.upgrade=upgrade;(this.upgradingModels??=new Set()).add(item);this.pendingModels++;
    const rotors=articulatedFlight(item.entity)?visualRotors(this.assets.get(item.assetId),visual):null;
    try{
      const warm=item.entity.kind==='uam'&&this.takeWarmAsset(item.assetId,visual);
      const model=warm||await loadVisualModel(this.C,visual,item.entity.entity_id,this.matrix(item),undefined,visual.scale,
        {signal:upgrade.abort.signal,rotors,scene:this.viewer.scene});
      if(warm)model.id=item.entity.entity_id;
      upgrade.arrivedAt=performance.now();
      if(this.disposed||item.upgrade!==upgrade||this.items.get(item.entity.entity_id)!==item||item.modelVariant!==from){
        model.destroy();return false;
      }
      // Prepare the replacement at the aircraft's current attitude with the
      // same silhouette it will have after the swap, while the exterior draws.
      model.silhouetteColor=item.model.silhouetteColor;model.silhouetteSize=item.model.silhouetteSize;
      upgrade.staging=stageAirframe(this.C,this.viewer.scene,model,()=>{
        upgrade.staging=false;model.show=false;return false;
      },{transparentParts:()=>upgrade.rotors?.stagingSweeps(),
         seatBudget:priority&&!exterior&&this.leanRigs()&&scheduled(item.entity)&&roomForSeat(globalThis.navigator)?
           ()=>{
             if(!item.selected||item.upgrade!==upgrade)return 0;
             if(upgrade.reserve)return 1;
             return performance.now()<item.seatWantedUntil?1.5:0;
           }:undefined,
         // A cold cabin can arrive a few frames after a pick. It shares the
         // same live tile budget as a warm rig until the destination settles.
         busySelection:priority&&!reserve&&!exterior?()=>item.selected&&this.busySelection?.():undefined});
      if (reserve && upgrade.staging && !exterior && !model.ready) {
        model.update = prepareSpareCabin(this.C, this.viewer.scene, model, model.update,
          () => upgrade.reserve, () => performance.now());
      }
      model.show=upgrade.staging;
      upgrade.model=this.layers[item.entity.kind].models.add(model);
      // The exposure shader changes every material on the airframe. Attach it
      // on the staged model so the GPU warms the programs we actually reveal.
      upgrade.entity=item.entity;
      upgrade.rotorSpec=rotors;
      if(model.ready)this.attachRotors(upgrade);
      upgrade.texturesReady=model.ready!==false||texturesComeWithModel(model);
      upgrade.removeReady=model.readyEvent?.addEventListener(()=>{if(item.upgrade!==upgrade)return;
        try{this.attachRotors(upgrade);}catch{upgrade.error=true;}
        this.needsLod=true;this.viewer.scene.requestRender?.();});
      upgrade.removeTextures=model.texturesReadyEvent?.addEventListener(()=>{if(item.upgrade!==upgrade)return;
        upgrade.texturesReady=true;this.needsLod=true;this.viewer.scene.requestRender?.();});
      upgrade.removeError=model.errorEvent?.addEventListener(()=>{if(item.upgrade!==upgrade)return;
        upgrade.error=true;this.needsLod=true;this.viewer.scene.requestRender?.();});
      this.viewer.scene.requestRender?.();return true;
    }catch{if(item.upgrade===upgrade){this.onModelPrepared?.(0,true);this.discardDetailedUpgrade(item);item.upgradeRetryAt=performance.now()+5000;if(upgrade.compact)item.compactFailed=true;}return false;}
    finally{this.pendingModels--;}
  }
  // Retain only the seat just vacated, in its existing detailed slot. Remove
  // it from traversal entirely. Keep its poses with it: reattaching a surface
  // to a deflected node would make that angle the new neutral.
  parkVisitedSeat(item,now,nav) {
    const layer=this.layers.uam;
    if(!item.selected||!this.cameraFollowing||!this.leanRigs()||item.modelVariant!=='full'||
       !roomForSeat(nav)||!(this.performance.modelCacheSeconds>0)||item.seatWantedUntil===undefined||
       !scheduled(item.entity)||!this.assets.get(item.assetId)?.cockpit||!item.model?.ready||
       item.failed||item.modelAttached===false||item.hiddenInterior||!item.modelTexturesReady||
       item.modelPartsPending||!layer.visible||layer.showModels===false)return null;
    const seat={model:item.model,apart:true,reserve:true,texturesReady:true,rotors:item.rotors,
      rotorSpec:item.rotorSpec,gear:item.gear,gearChecked:item.gearChecked,controlSurfaces:item.controlSurfaces,
      keptUntil:now+Math.min(6,this.performance.modelCacheSeconds)*1000};
    withdrawModel(layer.models,seat.model);
    item.model=null;item.rotors=null;
    return seat;
  }
  promoteDetailedModels(now=performance.now(),nav=globalThis.navigator) {
    if(!this.upgradingModels?.size)return;
    const picked=this.pickedOnItsWay();
    for(const item of [...this.upgradingModels]){
      const upgrade=item.upgrade;if(!upgrade)continue;
      // Somebody is with the aircraft again: it keeps the rig it still has.
      if(upgrade.exterior&&item.modelVariant==='full'&&this.wantsFullRig(item)){this.discardDetailedUpgrade(item);continue;}
      // The file has its own, longer limit (loadVisualModel). Ended here with it, a 40 MB cabin that needs more than
      // ten seconds of the line would be cut off and begun again for ever. One nobody is with any more is let go.
      const wanted=this.wantsFullRig(item);
      // show=false still decodes textures, links shaders and issues uploads.
      // Suspend only a superseded detail request. A planned arrival or seat
      // request can legitimately be outside the frustum. The exterior stays.
      if(item.selected)upgrade.wasSelected=true;
      if(upgrade.wasSelected&&!item.selected&&!upgrade.reserve&&!upgrade.exterior&&!upgrade.error&&
         scheduled(item.entity)&&item.lod==='hidden'&&!this.pilotOwned(item)&&
         !(now<item.seatWantedUntil)&&item.model!==this.cockpitModel&&!this.destinationItems?.has(item)){
        upgrade.pausedAt??=now;
        if(now-upgrade.pausedAt>=MODEL_PREPARATION_HOLD_MS)this.discardDetailedUpgrade(item);
        else if(upgrade.model)this.setApart(upgrade,true);
        continue;
      }
      if(upgrade.pausedAt!==undefined){
        if(upgrade.arrivedAt!==undefined)upgrade.arrivedAt+=now-Math.max(upgrade.pausedAt,upgrade.arrivedAt);
        upgrade.pausedAt=undefined;
        if(upgrade.apart&&!upgrade.error)this.setApart(upgrade,false);
      }
      if(upgrade.reserve){
        if(wanted)upgrade.reserve=false;
        else if(!item.selected||!this.cameraFollowing||!this.layers.uam.visible||this.layers.uam.showModels===false||
                (upgrade.keptUntil!==undefined?now>=upgrade.keptUntil:this.seatCandidate!==item)){
          this.discardDetailedUpgrade(item);continue;
        }else if(upgrade.apart&&!upgrade.error)continue;
      }
      const awaited=upgrade.exterior||wanted||upgrade.reserve||now<(item.modelHeldUntil??0)||this.destinationItems?.has(item);
      if(!upgrade.model&&!awaited){
        this.discardDetailedUpgrade(item);continue;
      }
      const linking=awaited&&upgrade.model&&upgrade.model.ready!==false&&(!picked||picked===item);
      const limit=linking?MODEL_PROGRAMS_TIMEOUT_MS:MODEL_PREPARATION_TIMEOUT_MS;
      if(upgrade.error||(!upgrade.apart&&now-(upgrade.arrivedAt??now)>=limit)){
        this.onModelPrepared?.(0,true);
        this.discardDetailedUpgrade(item);item.upgradeRetryAt=now+5000;
        if(upgrade.compact)item.compactFailed=true;
        continue;
      }
      if(!upgrade.model||upgrade.model.ready===false||!upgrade.texturesReady||upgrade.staging)continue;
      if(upgrade.reserve){this.setApart(upgrade,true);continue;}
      if(upgrade.apart)this.setApart(upgrade,false);
      if(upgrade.keptUntil===undefined)this.onModelPrepared?.(performance.now()-upgrade.startedAt,false);
      const model=upgrade.model;
      upgrade.removeReady?.();upgrade.removeError?.();upgrade.removeTextures?.();
      const angles=item.rotors?.displayAngles?.()??item.rotorAngles,spunAt=item.spunAt;
      const seat=upgrade.exterior?this.parkVisitedSeat(item,now,nav):null;
      item.upgrade=null;this.upgradingModels.delete(item);this.releaseModel(item);
      if(seat){item.upgrade=seat;this.upgradingModels.add(item);}
      item.model=model;item.modelVariant=upgrade.exterior?'distant':'full';item.modelAttached=true;this.residentModels.add(item);
      item.compact=upgrade.compact===true;
      item.rotorAngles=angles;item.spunAt=spunAt;
      item.modelPartsPending=false;
      if(this.C.Transforms)model.modelMatrix=this.matrix(item);
      item.modelTexturesReady=true;item.modelPreparedAt=now;item.lastModelUse=now;
      const asset=this.assets.get(item.assetId),rig=asset?.flight_visual;
      item.rotorSpec=upgrade.rotorSpec;
      if(upgrade.rotors){
        item.rotors=upgrade.rotors;item.rotorsChecked=true;
        item.rotors.resumeAngles(angles);item.rotorAngles=null;
      }
      item.controlSurfaceSpec=item.rotorSpec?.control_surfaces;
      item.gearSpec=!upgrade.exterior&&articulatedFlight(item.entity)?rig?.landing_gear??asset?.landing_gear??null:null;item.gear=null;item.gearChecked=false;
      if(upgrade.keptUntil!==undefined){
        item.gear=upgrade.gear;item.gearChecked=upgrade.gearChecked;
        item.controlSurfaces=upgrade.controlSurfaces;
      }
      item.removeModelError=model.errorEvent?.addEventListener(()=>{if(item.model!==model)return;
        this.modelFailed(item);this.applyVisibility(item,item.selected,true);});
      this.applyVisibility(item,item.selected);
    }
  }
  modelFailed(item) {
    if(!item.failed)this.onModelPrepared?.(0,true);
    item.loadBegan=null;
    if(item.compact){
      item.compactFailed=true;item.failed=true;item.modelFailures=1;item.modelRetryAt=0;this.needsLod=true;
      return;
    }
    item.failed=true;item.modelFailures=(item.modelFailures??0)+1;
    item.modelRetryAt=performance.now()+(item.modelFailures===1?5000:30000);
    if(item.modelFailures===1)this.onWarning('3D 모델 준비 지연, 위치 표시 유지, 잠시 후 다시 시도');
  }
  // Orientation follows the same interpolated display time as the position, so a
  // new ground-track sample turns the model over the interval instead of snapping.
  // Render the pilot's existing smoothed socket sample on the fleet model.
  // Never write this presentation override into the fleet observation buffer.
  setManualSample(id,sample,plan=null){
    const previous=this.manualDisplay?.id;this.manualDisplay=id&&sample?{id,sample,plan}:null;
    if(previous===this.manualDisplay?.id)return;
    this.manualTurnaround?.clear();
    this.needsLod=true;this.lodScan=null;
    for(const key of [previous,this.manualDisplay?.id]){
      const item=this.items?.get(key);if(!item?.label)continue;
      item.label.text=this.labelText(item,this.layers[item.entity.kind]);
      item.label.fillColor=this.labelColour(item).withAlpha(item.labelAlpha??1);
    }
  }
  updateManualGround(shown=true){
    const frame=this.manualDisplay,item=this.items.get(frame?.id);
    if(!frame?.plan||!item){this.manualTurnaround?.clear();return;}
    const {sample,plan}=frame,asset=this.assets.get(item.assetId),g=sample.ground_handling;
    this.manualTurnaround??=new ManualTurnaround(this.C,this.viewer,{assets:id=>this.assets.get(id),warning:this.onWarning});
    const visible=shown&&this.layers[item.entity.kind]?.visible!==false;
    this.manualTurnaround.update(sample,item.model,asset,plan,visible);
    // The native/manual sample owns cabin progress, not the fleet polling clock.
    const cabin=g?.walk?manualCabinAt(g,sample.time_s):null;
    const seats=cabin?.seats??Array.from({length:sample.passengers??plan.vehicle?.passengers??0},(_,i)=>i);
    showCabin(this.C,item.model,asset?.cockpit,visible?seats:[],{seconds:sample.time_s,doorOpen:cabin?.open});
  }
  manualSample(item){return this.manualDisplay?.id===item.entity.entity_id?this.manualDisplay.sample:null;}
  matrix(item,stateTime=this.samples.renderTime(item.entity.entity_id)) {
    const C=this.C;item.hpr ??= new C.HeadingPitchRoll();
    const manual=this.manualSample?.(item);
    if(manual){
      item.hpr.heading=((manual.heading_deg??0)-90)*Math.PI/180;
      item.hpr.pitch=(manual.pitch_deg??0)*Math.PI/180;item.hpr.roll=(manual.roll_deg??0)*Math.PI/180;
      return C.Transforms.headingPitchRollToFixedFrame(item.position,item.hpr,C.Ellipsoid.WGS84,undefined,item.matrix);
    }
    item.hpr.heading=displayHeading(item.entity,this.samples.headingAt(item.entity.entity_id,stateTime));item.hpr.pitch=item.hpr.roll=0;
    if(item.entity.orientation_source==='attitude'){
      item.telemetry=this.samples.telemetryAt(item.entity.entity_id,stateTime,item.telemetry ?? {});
      item.hpr.pitch=(item.telemetry.pitch_deg ?? 0)*Math.PI/180;
      item.hpr.roll=(item.telemetry.roll_deg ?? 0)*Math.PI/180;
    }
    return C.Transforms.headingPitchRollToFixedFrame(item.position,item.hpr,C.Ellipsoid.WGS84,undefined,item.matrix);
  }
  refreshPosition(item,now) {
    const manual=this.manualSample?.(item),p=manual?.position;
    if(p&&[p.longitude,p.latitude,p.altitude_m].every(Number.isFinite)){
      this.C.Cartesian3.fromDegrees(p.longitude,p.latitude,p.altitude_m,this.C.Ellipsoid.WGS84,item.position);return;
    }
    this.samples.position(item.entity.entity_id,now,this.array);this.C.Cartesian3.fromArray(this.array,0,item.position);
    this.surfaceLift(item,now);
  }
  // A reported geometric altitude can sit below the rendered terrain: GNSS
  // height noise on a parked or landed aircraft, or a stale estimate held at
  // its last value. The state stays as reported and the panel shows it; only
  // the drawn position is lifted onto the surface, so nothing is shown
  // underground. Terrain changes slowly, so the height is sampled twice a
  // second and only for aircraft that are low and on screen.
  surfaceLift(item,now) {
    const entity=item.entity,globe=this.viewer.scene?.globe;
    if(['scenario','physical_uam'].includes(entity.source) && entity.kind==='uam'){
      this.alignDeck(item);return;
    }
    if(entity.kind!=='aircraft' || !(entity.altitude_m<2000) || !globe?.getHeight)return;
    if((item.lod!=='hidden' || item.selected) && now-(item.liftSampledAt ?? -Infinity)>=500){
      item.liftSampledAt=now;
      const carto=this.liftScratch ??= {longitude:0,latitude:0,height:0};
      carto.longitude=entity.longitude_deg*Math.PI/180;carto.latitude=entity.latitude_deg*Math.PI/180;
      const ground=globe.getHeight(carto);
      item.lift=Number.isFinite(ground)?Math.max(0,ground+3-entity.altitude_m):0;
    }
    if(!(item.lift>0))return;
    const p=item.position,radius=Math.hypot(p.x,p.y,p.z);
    if(radius>0){const k=item.lift/radius;p.x+=p.x*k;p.y+=p.y*k;p.z+=p.z*k;}
  }
  // Register a scenario's display against its own deck, not an arbitrary
  // nearby rooftop. Both ends of the buffered sample use the same display
  // time. No terrain requests, GLB resizing, or writes to simulation state.
  alignDeck(item) {
    const t=this.samples.renderTime(item.entity.entity_id);
    const refs=this.samples.surfaceAt(item.entity.entity_id,t,item.surfaceRefs ??= {});
    if(!refs.from && !refs.to)return;
    const ellipsoid=this.C.Ellipsoid.WGS84;
    const carto=ellipsoid.cartesianToCartographic(item.position,item.surfaceCarto);
    if(!carto)return;
    item.surfaceCarto=carto;
    const same=refs.from===refs.to || (refs.from && refs.to && refs.from.vertiport_id===refs.to.vertiport_id && refs.from.altitude_m===refs.to.altitude_m);
    const a=this.surfaceOffset(refs.from,carto),b=same?a:this.surfaceOffset(refs.to,carto);
    const offset=a+(b-a)*refs.fraction;
    if(!Number.isFinite(offset) || Math.abs(offset)<1e-6)return;
    carto.height+=offset;
    // A geodetic normal, not an ECEF radial lift (which also shifts latitude).
    ellipsoid.cartographicToCartesian(carto,item.position);
  }
  chargingGrip({row,deck}) {
    const item=this.items.get('scenario:'+row.aircraft_id);
    if(!item)return null;
    const c=row.connection??item.entity.charging_connection,profile=this.assets.get(item.assetId)?.cockpit?.charging_port;
    if(!c && !(profile && row.cabinet))return null;
    return chargingGrip(item.entity,c??{longitude_deg:row.cabinet[0],latitude_deg:row.cabinet[1]},deck,profile,row);
  }
  updateChargingCables(now,crew,handlingFrame) {
    if(now-(this.lastCableUpdate??-Infinity)<250 && !handlingFrame && !this.wasHandlingCable)return;
    this.lastCableUpdate=now;
    this.wasHandlingCable=Boolean(handlingFrame);
    this.chargingCables??=new ChargingCables(this.C,this.viewer,{cabinet:connection=>this.chargerCabinet?.(connection)??null});
    this.chargingCables.update(this.items.values(),item=>this.layers[item.entity.kind]?.visible &&
      !(this.singleReplay && item.entity.source==='scenario') && !this.manualSample(item),item=>{
      const carto=this.C.Ellipsoid?.WGS84?.cartesianToCartographic(item.position);
      return carto?carto.height-item.entity.altitude_m:0;
    },crew,item=>this.assets.get(item.assetId)?.cockpit?.charging_port);
  }
  updatePositions(now,actuatorMs=0,cockpitModel=null) {
    this.cockpitModel=cockpitModel;
    for(const unit of this.carriers?.values()??[])unit.visible=false;
    this.allowForStillness(now);
    this.promoteDetailedModels(now);
    this.drainModelPromotions();
    this.settleWarmAssets(now);
    const pointsDue=now-this.lastPointUpdate>=this.pointInterval;if(pointsDue)this.lastPointUpdate=now;
    // Hidden/frustum-culled objects are evaluated by the slower LOD scan only.
    // Models, the selection and near objects (>= 1 px apparent size) follow the
    // render frame; distant points keep the slower point cadence.
    for(const item of this.frameItems){
      if(!this.layers[item.entity.kind].visible || item.lod==='hidden')continue;
      if(item.model && (item.modelAttachmentDirty || item.modelWasReady!==(item.model.ready!==false)))this.applyVisibility(item,item.selected);
      if(!pointsDue && item.lod!=='model' && !item.selected && !(item.pixels>=1))continue;
      this.refreshPosition(item,now);
      this.updateCoating(item);
      if(item.point.show)item.point.position=item.position;
      if(item.label)item.label.position=item.position;
      if(item.model && item.lod==='model'){
        item.matrix=this.matrix(item);
        const carrier=item.entity.skid_carrier??(item.entity.monitor_replay&&
          standsOnSkids(item.assetId)?item.entity.carrier_visual:null);
        if(carrier && item.model.show && !this.manualSample(item)) {
          const units=this.carriers??=new Map(), C=this.C;
          if(!units.has(item))units.set(item,new SkidCarrier(C,this.viewer.scene));
          const unit=units.get(item);
          unit.visible=true;
          unit.update(carrier,item.position,item.gearSpec,item.model.scale??1,item.matrix,item.assetId,item.entity.state_time);
          if(carrier.lift_m)C.Matrix4.multiplyByTranslation(item.matrix,
            C.Cartesian3.fromElements(0,0,carrier.lift_m,item.carrierLift??=new C.Cartesian3()),item.matrix);
        }
        this.updateGear(item,now);item.model.modelMatrix=item.matrix;
        const paced=actuatorMs>0 && item.entity.source==='scenario' && !item.selected &&
          item.model!==cockpitModel && !(item.pixels>=80) && !this.manualSample(item);
        if(paced && item.animationGroup===undefined){
          item.animationGroup=this.nextAnimationGroup??0;
          this.nextAnimationGroup=(item.animationGroup+1)%8;
        }
        // Spread the background rigs over eight phases instead of dirtying all
        // their GLB nodes on one frame. The body pose and wheel contact stay live.
        const slot=paced?Math.floor(now/actuatorMs+item.animationGroup/8):null;
        if(!paced || item.animationSlot!==slot || item.animationInterval!==actuatorMs){
          this.spinRotors(item,now);this.updateControlSurfaces(item);
          item.animationSlot=slot;item.animationInterval=actuatorMs;
        }
      }
      // The glyph turns on the same interpolated display time the model would
      // have used, so an aircraft turns over the interval rather than snapping
      // when the next sample lands.
      if(item.billboard?.show){
        if(item.billboard instanceof FarMark){this.poseFarMark(item);continue;}
        item.billboard.position=item.position;
        const id=item.entity.entity_id,kind=item.entity.kind;
        const heading=this.samples.headingAt(id,this.samples.renderTime(id));
        // In the 3D view the mark is turned in the world, along the heading over the ground, so it points the
        // way the aircraft goes however the camera is turned or tilted. On the flat map north is up the screen
        // and the turn on the screen is the heading itself.
        if(this.C.Cartesian3 && this.viewer.scene.mode===this.C.SceneMode?.SCENE3D && turns(kind) && Number.isFinite(heading)){
          const axis=headingAxis(item.position,heading,item.headingAxis??=new this.C.Cartesian3());
          const aspect=kind==='uam'||kind==='aircraft'?
            profileAspect(item.position,axis,this.viewer.scene.camera,item.aspect):null;
          this.setTrafficAspect(item,aspect);
          if(item.aspect!=null){
            item.billboard.alignedAxis=this.C.Cartesian3.ZERO;
            item.billboard.rotation=0;item.billboardAligned=false;
            continue;
          }
          item.billboard.alignedAxis=axis;item.billboard.rotation=0;item.billboardAligned=true;
        }else{
          this.setTrafficAspect(item,null);
          if(item.billboardAligned){item.billboard.alignedAxis=this.C.Cartesian3.ZERO;item.billboardAligned=false;}
          item.billboard.rotation=iconRotation(kind,heading);
        }
      }
    }
    for(const [item,unit] of this.carriers??[])if(!unit.visible){unit.leave();this.carriers.delete(item);}
  }
  attachRotors(item) {
    if(item.rotorsChecked||!item.rotorSpec||!item.model?.ready||!item.model.getNode)return;
    item.rotorsChecked=true;const spin=new RotorSpin(this.C,item.rotorSpec);
    if(spin.attach(item.model,{prepareExposure:articulatedFlight(item.entity),scene:this.viewer.scene})){
      spin.resumeAngles(item.rotorAngles);item.rotorAngles=null;item.rotors=spin;
    }
  }
  updateCoating(item) {
    const e=item.entity;
    if(e.kind!=='uam' && e.kind!=='aircraft')return;
    const air=this.viewer.scene?.aerodtAtmosphere,weather=air?.shown??air?.parameters;
    if(!item.snowCover && !(weather?.precipitation?.snow>0))return;
    const manual=this.manualSample?.(item);
    const sampled=manual?.time_s??this.samples?.renderTime?.(e.entity_id);
    const time=Number.isFinite(sampled)?sampled:e.state_time;
    const assumed=!manual&&e.monitor_replay&&e.source!=='physical_uam'&&!Number.isFinite(e.rotor_radps);
    const rate=assumed?(GROUND_PHASES.has(e.flight_phase)?0:ASSUMED_RADPS):undefined;
    const cover=showSnow(item,item.model?.customShader,time,weather,manual??e,rate,item.assetId);
    if(item.billboard?.layer)item.billboard.snowCover=cover;
    if(cover?.visible && item.lod==='model')shedSnow(this.C,this.viewer.scene,item.model,cover,item.assetId);
  }
  spinRotors(item,now) {
    if(!item.rotorSpec || !item.model?.ready)return;
    const physical=item.entity.source==='physical_uam';
    this.attachRotors(item);
    if(!item.rotors)return;
    const manual=this.manualSample?.(item);
    const stateTime=manual?.time_s??this.samples.renderTime(item.entity.entity_id);
    const moving=Number.isFinite(item.spinStateTime) && stateTime>item.spinStateTime;
    item.spinStateTime=stateTime;
    // Below this apparent size individual blades are subpixel. Preserve the
    // measured nacelle tilt, but stop dirtying every rotor node each frame.
    const detailed=manual || item.selected || !(item.pixels<this.performance.rotorMinPixels);
    // A stale navigation fix is not a motor shutdown. Physical blades use real
    // frame time and the buffered measured RPM even when position time stops.
    // This is cosmetic only: no extension of position/attitude validity, and
    // no assumed RPM for absent actuator readings. Scenario pause still holds.
    const animate=manual?.manual_rotor_live ?? (physical || moving);
    const dt=detailed && animate && item.spunAt?(now-item.spunAt)/1000:0;item.spunAt=now;
    const t=manual??this.samples.telemetryAt(item.entity.entity_id,stateTime,item.telemetry ?? {});
    const flying=manual?manual.airborne!==false:!['parked','gate_in','gate_out','charge'].includes(item.entity.flight_phase);
    const watch=item.entity.monitor_replay&&!physical;
    let rate=watch&&!Number.isFinite(item.entity.rotor_radps)?(flying?ASSUMED_RADPS:0):
      physical && (!Number.isFinite(item.entity.rotor_radps)||!Number.isFinite(t.rotor_radps))?0:t.rotor_radps ?? 0;
    // Landed, the rotors run down instead of stopping with the report (rotor_run_down.js).
    item.runDown=physical||manual?null:runDown(item.runDown??null,{time:stateTime,rate,flying});
    if(item.runDown&&!flying)rate=item.runDown.shown;
    const degrees=watch&&!Number.isFinite(item.entity.tilt_deg)?item.entity.tilt_visual_deg:t.tilt_deg;
    const tilt=physical && (!Number.isFinite(item.entity.tilt_deg)||!Number.isFinite(degrees))?item.rotors.tilt:(degrees ?? 0)*Math.PI/180;
    const observed=manual?(manual.actuator_observation??item.entity.actuator_observation):t.actuator_observation;
    if(!physical && !observed && !flying && item.rotors.measured)item.rotors.groundSpeed(dt,rate,t.tilt_deg);
    else item.rotors.advance(dt,rate,tilt,flying||item.runDown!=null,observed,t.next_actuator_observation,t.actuator_fraction);
  }
  // Landing gear (gear_pose.js): struts, links, wheels, nose steering and taxi light, and the body lowered onto the
  // compressed struts so the wheels stay on the ground.
  updateGear(item,now) {
    if(!item.gearSpec || !item.model?.ready)return;
    const C=this.C;
    if(!item.gearChecked){
      item.gearChecked=true;const gear=new GearPose(C,item.gearSpec,item.model.scale??1);
      if(gear.attach(item.model))item.gear=gear;
    }
    if(!item.gear)return;
    const dt=item.gearAt?Math.min((now-item.gearAt)/1000,.25):0;item.gearAt=now;
    const carto=C.Cartographic.fromCartesian(item.position,C.Ellipsoid.WGS84,item.gearCarto??=new C.Cartographic());
    if(!carto)return;
    const manual=this.manualSample?.(item);
    const input=gearInput(item.gearState??={},{dt,phase:item.entity.flight_phase,
      airborne:manual?(manual.airborne===false?false:manual.airborne===true?true:undefined):undefined,
      height_m:carto.height,x:item.position.x,y:item.position.y,z:item.position.z,heading_rad:item.hpr?.heading+Math.PI/2});
    const drop=item.gear.update(dt,input)*(item.model.scale??1);
    if(drop>0)C.Matrix4.multiplyByTranslation(item.matrix,C.Cartesian3.fromElements(0,0,-drop,item.gearDrop??=new C.Cartesian3()),item.matrix);
  }
  updateControlSurfaces(item) {
    if(!item.model?.ready || !item.controlSurfaceSpec?.nodes?.length)return;
    if(!item.controlSurfaces){
      item.controlSurfaces=new ControlSurfacePose(this.C,item.controlSurfaceSpec);
      item.controlSurfaces.attach(item.model);
      if(item.controlSurfaces.missing.length)this.onWarning('일부 UAM 조종면 없음');
    }
    const t=this.samples.renderTime(item.entity.entity_id);
    const sample=this.manualSample?.(item)??this.samples.controlSurfaceAt(item.entity.entity_id,t,item.controlSurfaceSample??={});
    if(!sample)return;
    // Low-speed/vertical observations are already neutralized by the shared
    // display proxy. Never use the newest packet's phase at an older playhead.
    if(!this.manualSample?.(item))sample.airborne=true;
    item.controlSurfaces.update(sample);
  }
  // The camera pose a scan projects against. A scan spans several frames and
  // a pursuit moves the camera every frame, so every chunk re-reads it; judged
  // against a camera a few frames old, a fast object is already off screen.
  captureView(camera) {
    const C=this.C,scene=this.viewer.scene;
    this.occluder ??= new C.EllipsoidalOccluder(C.Ellipsoid.WGS84,camera.positionWC);this.occluder.cameraPosition=camera.positionWC;
    const pos=camera.positionWC,dir=camera.directionWC,up=camera.upWC,right=camera.rightWC;
    const view=this.view ??= {};
    Object.assign(view,{x:pos.x,y:pos.y,z:pos.z,dx:dir.x,dy:dir.y,dz:dir.z,ux:up.x,uy:up.y,uz:up.z,rx:right.x,ry:right.y,rz:right.z});
    // Cesium 2D is a north-up orthographic map: objects project by their map
    // coordinates against the frustum extents around the view centre, and the
    // map width stands in for the altitude every display policy keys on.
    view.map=Boolean(C.SceneMode) && scene.mode===C.SceneMode.SCENE2D;
    if(view.map){
      const frustum=camera.frustum,centre=scene.mapProjection.project(camera.positionCartographic,this.mapScratch ??= {x:0,y:0,z:0});
      view.cx=centre.x;view.cy=centre.y;view.mapWidth=frustum.right-frustum.left;view.mapHeight=frustum.top-frustum.bottom;
    }
    return view;
  }
  // Map coordinates of a displayed position; null off the ellipsoid.
  mapPoint(position) {
    const carto=this.C.Ellipsoid.WGS84.cartesianToCartographic(position,this.cartographicScratch ??= {longitude:0,latitude:0,height:0});
    return carto?this.viewer.scene.mapProjection.project(carto,this.projectedScratch ??= {x:0,y:0,z:0}):null;
  }
  updateLod(selectedId,now=performance.now(),{incremental=false,tracking=false,moving=false,budgetMs=2}={}) {
    this.modelsMoving=moving;
    const v=this.viewer,camera=v.camera;
    const began=performance.now();
    const pending=this.lodScan;
    if(incremental && pending && pending.selectedId===selectedId && pending.tracking===tracking){
      const mapMode=Boolean(this.C.SceneMode) && v.scene.mode===this.C.SceneMode.SCENE2D;
      const height=mapMode?camera.frustum.right-camera.frustum.left:Math.max(0,camera.positionCartographic.height);
      const tanHalf=mapMode?(camera.frustum.top-camera.frustum.bottom)/(2*Math.max(1,height)):Math.tan(camera.frustum.fovy/2);
      // Pose can change between chunks, but a large change in zoom or optics
      // must not mix candidates computed with different range and pixel bands.
      // Keep the last committed scene visible until a fresh scan completes.
      if(mapMode!==pending.mapMode || v.canvas.clientWidth!==pending.width ||
        v.canvas.clientHeight!==pending.screenHeight ||
        Math.abs(height-pending.cameraHeight)>Math.max(10,pending.cameraHeight*.2) ||
        Math.abs(tanHalf-pending.tanHalf)>Math.max(1e-6,pending.tanHalf*.2))this.lodScan=null;
    }
    if(!incremental || !this.lodScan || this.lodScan.selectedId!==selectedId || this.lodScan.tracking!==tracking){
      const view=this.captureView(camera),width=v.canvas.clientWidth,screenHeight=v.canvas.clientHeight;
      const height=view.map?view.mapWidth:Math.max(0,camera.positionCartographic.height);
      // On the map the apparent size of an object is its size over the map
      // height; the same pixel formula holds with these stand-in optics.
      const tanHalf=view.map?view.mapHeight/(2*Math.max(1,view.mapWidth)):Math.tan(camera.frustum.fovy/2);
      Object.assign(view,{width,height:screenHeight,tanHalf,aspect:width/Math.max(1,screenHeight)});
      this.pointInterval=height>2000000?100:50;this.candidates.length=0;
      this.lodScan={iterator:this.items.values(),selectedId,tracking,view,width,screenHeight,mapMode:view.map,tanHalf,fov:view.map?2*Math.atan(tanHalf):camera.frustum.fovy,cameraHeight:height,overview:this.overviewFor(height),
        ranges:{aircraft:categoryRange('aircraft',height),satellite:categoryRange('satellite',height),
          uam:categoryRange('uam',height),drone:categoryRange('uam',height),bird:categoryRange('uam',height)},
        symbols:{aircraft:drawsSymbol('aircraft',height),satellite:drawsSymbol('satellite',height),
          uam:drawsSymbol('uam',height),drone:drawsSymbol('uam',height),bird:drawsSymbol('uam',height)}};
    } else this.captureView(camera);
    const C=this.C,scan=this.lodScan,{view,width,screenHeight,ranges}=scan;
    let checked=0;
    while(true){
      if(incremental && (checked++>=(moving?1200:4000) || (checked%128===0 && performance.now()-began>=budgetMs)))return;
      const next=scan.iterator.next();if(next.done)break;const item=next.value;
      if(this.singleReplay && item.entity.source==='scenario')continue;
      const layer=this.layers[item.entity.kind];if(!layer.visible)continue;
      item.previousLod=item.lod;item.selected=item.entity.entity_id===selectedId;
      if(!item.selected&&item.seatWantedUntil!==undefined&&performance.now()>=item.seatWantedUntil)item.seatWantedUntil=undefined;
      // Fresh sampled positions ensure hidden targets can re-enter the view.
      this.refreshPosition(item,now);
      if(item.previousLod==='hidden')this.updateCoating(item);
      item.projection ??= {};
      let projected;
      if(view.map){
        // One scale for the whole map: every object sits at the view's altitude.
        const point=this.mapPoint(item.position);
        projected=Boolean(point) && projectMap(point,view,item.projection);item.distance=view.mapWidth;
      } else {
        const dx=item.position.x-view.x,dy=item.position.y-view.y,dz=item.position.z-view.z;item.distance=Math.hypot(dx,dy,dz);
        projected=projectView(item.position,view,item.projection);
      }
      const visible=view.map?projected:(item.distance<=ranges[item.entity.kind] && (projected || besideCamera(item)) && this.occluder.isPointVisible(item.position));
      // The selection is what the camera is anchored to, or what the operator
      // is reading about: a scan never culls it. Its view may be a few frames
      // old, and a pursued model would blink out for a whole scan at a time.
      const size=visible||item.selected?this.sizeOf(item.assetId,articulatedFlight(item.entity)):0;
      item.pixels=size?size*screenHeight/(2*Math.max(1,item.distance)*view.tanHalf):0;
      // At city scale each parking row collapses onto a vertiport. Its own
      // marker already identifies the site. Keep traffic, selections, the
      // pilot and the dedicated 2D traffic map independent of this filter.
      const tinyStand=this.operationsView && !view.map && scheduled(item.entity) && item.entity.flight_phase==='parked'
        && item.pixels>0 && item.pixels<(item.previousLod==='hidden'?4:3) && !this.pilotOwned(item);
      // From the overview nothing that stands on a deck adds a point of its own to the light of its vertiport.
      const decked=item.entity.kind==='uam' && scan.overview>(item.previousLod==='hidden'?DECKED_FROM.stay:DECKED_FROM.leave)
        && GROUND_PHASES.has(item.entity.flight_phase) && !item.hovered && !this.pilotOwned(item);
      if(!item.selected && (!visible || tinyStand || decked)){
        item.lod='hidden';this.applyVisibility(item,item.selected);if(item.label){layer.labels.remove(item.label);item.label=null;}continue;
      }
      if(!projected){item.projection.x=item.selected?width/2:-width;item.projection.y=screenHeight/2;item.projection.depth=Math.max(1,item.distance);}
      const sizes=item.handOver=this.modelSizes(item,view.map);
      item.candidateLod=chooseLod({distance:item.distance,previous:item.previousLod,
        selected:item.selected||this.pilotOwned(item),sizeM:size,viewportHeight:screenHeight,fov:scan.fov,
        symbol:scan.symbols[item.entity.kind],modelEnterPixels:sizes.enter,modelHoldPixels:sizes.hold});
      if(item.candidateLod==='model' && layer.showModels===false)item.candidateLod='billboard';
      this.candidates.push(item);
    }
    this.lodScan=null;
    // Model/selection priorities matter. Do not sort thousands of indistinguishable
    // 3 px points by distance every scan; stable insertion order also limits shimmer.
    this.candidates.sort((a,b)=>Number(b.selected)-Number(a.selected) || Number(this.pilotOwned(b))-Number(this.pilotOwned(a)) || Number(b.candidateLod==='model')-Number(a.candidateLod==='model') ||
      (a.candidateLod==='model'?b.pixels-a.pixels:Number(Boolean(b.label))-Number(Boolean(a.label))));
    const cells=this.cells ??= (()=>{const uam=new Set();
      // Shared with uam on purpose: one screen cell, one mark, whichever of the
      // three low-flying kinds got there first.
      return {aircraft:new Set(),satellite:new Set(),uam,drone:uam,bird:uam};})();
    for(const set of Object.values(cells))set.clear();
    const labelBounds=this.labelBounds ??= [];labelBounds.length=0;this.frameItems.length=0;
    const nearPolicy=nearLabelPolicy(scan.cameraHeight,this.labelBand);
    this.labelBand=nearPolicy?.kind ?? 'off';
    const queuedGlyphCells=new Set(),uamGlyphGrid=new Map();
    // UAM marks already drawn this scan, in buckets one clear-room wide (UAM_MARK_NEW_PX).
    const uamMarks=new Map(),uamCells=new Set();
    const uamBucket=(x,y)=>(Math.floor(y/UAM_MARK_NEW_PX)+64)*16384+Math.floor(x/UAM_MARK_NEW_PX)+64;
    const uamMarkNear=(x,y,room)=>{
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const marks=uamMarks.get(uamBucket(x+dx*UAM_MARK_NEW_PX,y+dy*UAM_MARK_NEW_PX));
        if(marks)for(let i=0;i<marks.length;i+=2)if(Math.abs(x-marks[i])<room && Math.abs(y-marks[i+1])<room)return true;
      }
      return false;
    };
    let models=0,labels=0,nearLabels=0,automaticLabels=0;
    const labelQueue=this.labelQueue ??= [];labelQueue.length=0;
    for(const item of this.candidates){
      if(this.items.get(item.entity.entity_id)!==item || !this.layers[item.entity.kind].visible)continue;
      const layer=this.layers[item.entity.kind],p=item.projection;
      item.lod=item.candidateLod;
      // Past the model budget an aircraft steps down one tier, not all the way
      // to a dot. Before the glyph tier existed this was the cliff that made a
      // crowded sky look like confetti - and worse, it churned: an aircraft
      // dropped to a dot on one scan asked for its model back on the next.
      if(item.lod==='model' && !item.selected && !this.pilotOwned(item) && models>=this.performance.maxModels)item.lod='billboard';
      const cell=screenCell(p.x,p.y,width);
      const queuedGlyph=item.lod==='model' && !item.selected && !this.pilotOwned(item) &&
        !!item.model && item.model.ready!==false && item.modelAttached===false;
      const queuedCell=queuedGlyph?screenCell(p.x,p.y,width,28):null;
      const fallbackGlyph=item.entity.kind==='uam' && !item.failed && (item.lod==='billboard' ||
        (item.lod==='model' && (!item.model || item.model.ready===false || item.modelAttached===false)));
      // Keep the established 18px crowded-deck label policy. Only enlarged
      // glyphs need this extra footprint check; the old 5px point cell remains.
      const glyphSize=fallbackGlyph && (item.lod==='model' || item.pixels>ICON_SIZE_PX)
        ?(item.lod==='model'?UAM_GLYPH_MAX_PX:uamGlyphPixels(item)):0;
      const gx=Math.floor(p.x/UAM_GLYPH_MAX_PX),gy=Math.floor(p.y/UAM_GLYPH_MAX_PX);
      let glyphCrowded=false;
      if(glyphSize && !item.selected && !this.pilotOwned(item)){
        for(let y=gy-1;y<=gy+1 && !glyphCrowded;y++)for(let x=gx-1;x<=gx+1 && !glyphCrowded;x++){
          for(const other of uamGlyphGrid.get(`${x},${y}`)??[]){
            if(Math.abs(p.x-other.x)<(glyphSize+other.size)/2 && Math.abs(p.y-other.y)<(glyphSize+other.size)/2){glyphCrowded=true;break;}
          }
        }
      }
      // Things sharing a screen cell are dropped: a thousand indistinguishable
      // marks in one cell is a smear, not information. A glyph is bigger than a
      // dot and so needs more room before the next one is worth drawing, which
      // is what keeps a crowded sky a scatter of shapes rather than a wall of
      // them. Batching means the ones that are drawn cost nothing extra.
      // A UAM gives way to another UAM by distance (UAM_MARK_*), and to a drone or a bird that has the cell.
      const uamCrowded=item.entity.kind==='uam' && (uamMarkNear(p.x,p.y,item.label?UAM_MARK_KEEP_PX:UAM_MARK_NEW_PX) ||
        (cells.uam.has(cell) && !uamCells.has(cell)));
      const crowded=glyphCrowded || (item.entity.kind==='uam'?uamCrowded:item.lod==='billboard'?cells[item.entity.kind].has(glyphCell(p.x,p.y,width)):cells[item.entity.kind].has(cell)) ||
        (queuedGlyph && queuedGlyphCells.has(queuedCell));
      if(!item.selected && !this.pilotOwned(item) && (item.lod!=='model' || fallbackGlyph) && (crowded || this.frameItems.length>=8000))item.lod='hidden';
      if(item.lod!=='hidden'){
        if(queuedGlyph)queuedGlyphCells.add(queuedCell);
        if(glyphSize){const key=`${gx},${gy}`,bucket=uamGlyphGrid.get(key)??[];bucket.push({x:p.x,y:p.y,size:glyphSize});uamGlyphGrid.set(key,bucket);}
        cells[item.entity.kind].add(item.lod==='billboard' && item.entity.kind!=='uam'?glyphCell(p.x,p.y,width):cell);
        if(item.entity.kind==='uam'){
          uamCells.add(cell);
          const key=uamBucket(p.x,p.y),marks=uamMarks.get(key);
          if(marks)marks.push(p.x,p.y);else uamMarks.set(key,[p.x,p.y]);
        }
        this.frameItems.push(item);item.point.position=item.position;
        if(item.lod==='model'){
          models++;item.lastModelUse=now;
          if(!item.model || item.failed)this.loadModel(item,item.selected||this.pilotOwned(item));
          else if(item.modelVariant==='distant')void this.upgradeForSize(item);
        }
      }
      const onScreen=p.x>=0 && p.x<=width && p.y>=0 && p.y<=screenHeight && (view.map || this.occluder.isPointVisible(item.position));
      const uam=item.entity.kind==='uam';
      // Whether this one may be named at all, before any count is taken: the
      // counts are taken below, in an order that holds from scan to scan.
      // From the overview only the one that is pointed at, followed or looked up says its name; on the way down the
      // nearest ones join in.
      const named=item.selected || (uam && item.hovered);
      const inRange=this.pilotOwned(item) || (uam ? scan.cameraHeight<=(item.label?UAM_LABEL_HEIGHT_EXIT_M:UAM_LABEL_HEIGHT_ENTER_M) &&
        item.distance<=Math.min(uamLabelRange(scan.cameraHeight)*(1-scan.overview)*(item.label?UAM_LABEL_RANGE_EXIT_RATIO:1),categoryRange('uam',scan.cameraHeight)) :
        !scan.tracking && nearPolicy && inLabelBand(item.entity.kind,nearPolicy.kind) && item.distance<=nearPolicy.range);
      // Most candidates never get a name. Do not format text and construct
      // collision rectangles for every distant dot on every orbit step.
      const labelsEnabled=this.pilotOwned(item)||layer.showLabels!==false||(item.entity.kind==='uam'&&layer.showStatus!==false);
      // The tracking panel identifies this aircraft. Let its windows and
      // rotors fill the picture without a second name across the model.
      const closeFollow=uam && item.selected && scan.tracking && !view.map && item.lod==='model'
        && item.model?.ready && !item.failed && item.pixels>=(item.label?160:130) *
          (this.operationsView && item.entity.source==='scenario'?Math.max(.6,Math.min(1,screenHeight/500,width/500)):1);
      if(closeFollow || !labelsEnabled || item.lod==='hidden' || !onScreen || (!named && (!inRange || (moving&&!item.label&&!uam)))){
        if(item.label && scan.overview>0 && !closeFollow && labelsEnabled && item.lod!=='hidden')this.dimLabel(item,now);
        else if(item.label){layer.labels.remove(item.label);item.label=null;}
        this.applyVisibility(item,item.selected);continue;
      }
      item.labelOrder=labelQueue.length;labelQueue.push(item);
      this.applyVisibility(item,item.selected);
    }
    // Names take their places in a second pass, and in an order that does not
    // depend on the camera. The pass above is ordered by size on screen, which
    // changes with every step of an orbit: taken in that order, the aircraft of
    // one deck claimed their places in a different order each scan and the
    // names traded places or went out and came back. Here the selection goes
    // first, then the pilot's own aircraft, then every UAM that already shows
    // its name, by its id - so a name on screen keeps the place it has and a
    // new one only takes room that is free - and the rest as they were.
    const labelRank=item=>item.selected?0:this.pilotOwned(item)||item.hovered&&item.entity.kind==='uam'?1:item.entity.kind==='uam'&&item.label?2:3;
    for(const item of labelQueue)item.labelRank=labelRank(item);
    labelQueue.sort((a,b)=>a.labelRank-b.labelRank || (a.labelRank===2
      ?(a.entity.entity_id<b.entity.entity_id?-1:a.entity.entity_id>b.entity.entity_id?1:0):a.labelOrder-b.labelOrder));
    // Scale the operations map's label budget in CSS pixels. Count the
    // actual plates after allocating the glyphs, with selection and pilot
    // first. Leave the right-hand zoom controls clear without DOM reads.
    const nameAreaLimit=this.operationsView ? width*screenHeight*.18 : Infinity;
    const nameRight=this.operationsView ? width-Math.min(72,width*.2) : width;
    let nameArea=0;
    // The names of the vertiports keep their places: no aircraft writes its own over them.
    if(this.operationsView)for(const {x,y,w,h} of this.namesTaken?.()??[])labelBounds.push({left:x-w/2,right:x+w/2,top:y-h/2,bottom:y+h/2});
    for(const item of labelQueue){
      const layer=this.layers[item.entity.kind],p=item.projection,onScreen=true;
      const uam=item.entity.kind==='uam';
      const labelsEnabled=true;
      const automatic=this.pilotOwned(item) || (uam ? labels<120 && nameArea<nameAreaLimit : Boolean(nearPolicy) && labels<nearPolicy.max);
      const named=item.selected || (uam && item.hovered);
      if(!named && !automatic){
        if(item.label){layer.labels.remove(item.label);item.label=null;}
        continue;
      }
      const small=!uam && !item.selected && item.lod!=='model';
      const fontSize=small?10:12,offset=small?8:10,text=this.labelText(item,layer);
      // A nameplate knows its own size; a text label is estimated from its lines. Either way the
      // box below is the text with 8 x 4 of padding around it.
      const plate=layer.labels.measure?.(text);
      const lines=text.split('\n'),textWidth=plate?plate.width-16:Math.max(...lines.map(line=>line.length))*fontSize;
      const textHeight=plate?plate.height-8:fontSize*(1+(lines.length-1)*1.4);
      const modelLabel=item.lod==='model' && item.model && !item.failed;
      const rightEdge=uam?nameRight:width;
      let offsetX=offset,offsetY=-offset;
      if(modelLabel){
        // A wing-span sphere greatly overstates vertical extent in rear views.
        // Keep the name near its anchor; the selected-label depth override below
        // preserves readability if the screen-space name overlaps the model.
        const pixels=Number.isFinite(item.pixels)?Math.max(0,item.pixels):0;
        offsetY=-Math.max(24,Math.min(48,16+pixels*.12));
        offsetY=Math.max(textHeight+12-p.y,offsetY);
        offsetX=Math.max(8-p.x,Math.min(offset,rightEdge-p.x-textWidth-16));
      }else if(uam && this.operationsView && (item.selected||this.pilotOwned(item)) && p.x+offset+textWidth+8>rightEdge){
        offsetX=Math.max(8-p.x,Math.min(-textWidth-16,rightEdge-p.x-textWidth-8));
      }
      // Explicit left/bottom anchoring and conservative glyph-width bounds also
      // protect long names across adjacent cells. Selection reserves its space first.
      let box={left:p.x+offsetX-8,right:p.x+offsetX+textWidth+8,
        top:p.y+offsetY-textHeight-4,bottom:p.y+offsetY+4};
      let fits=box.left>=0 && box.right<=rightEdge && box.top>=0 && box.bottom<=screenHeight;
      let overlaps=labelBounds.some(b=>box.left<b.right+2 && box.right+2>b.left && box.top<b.bottom+2 && box.bottom+2>b.top);
      // Keep UAM names around crowded decks: try nearby slots before hiding.
      // Reuse the previous slot first to avoid swapping sides on every scan.
      // So does the chosen one while the map is looked at; followed, its name keeps its place beside it.
      if(uam && (!item.selected || scan.overview>.5 || !scan.tracking)){
        const slots=[[offsetX,offsetY],[-textWidth-16,offsetY],
          [offsetX,textHeight+12],[-textWidth-16,textHeight+12],
          [offsetX,offsetY-textHeight-12],[-textWidth-16,offsetY-textHeight-12],
          [offsetX,2*textHeight+24],[-textWidth-16,2*textHeight+24]];
        const order=[item.labelSlot??0,...slots.map((_,i)=>i)].filter((v,i,a)=>a.indexOf(v)===i);
        for(const slot of order){
          const [x,y]=slots[slot];
          const candidate={left:p.x+x-8,right:p.x+x+textWidth+8,top:p.y+y-textHeight-4,bottom:p.y+y+4};
          const inside=candidate.left>=0 && candidate.right<=rightEdge && candidate.top>=0 && candidate.bottom<=screenHeight;
          const collision=labelBounds.some(b=>candidate.left<b.right+2 && candidate.right+2>b.left && candidate.top<b.bottom+2 && candidate.bottom+2>b.top);
          if(inside&&!collision){box=candidate;offsetX=x;offsetY=y;fits=true;overlaps=false;item.labelSlot=slot;break;}
        }
      }
      const admitted=Boolean(text) && labelsEnabled && item.lod!=='hidden' && onScreen &&
        (named || this.pilotOwned(item) || (automatic && fits && !overlaps));
      // A single collision scan must not destroy and recreate a moving UAM
      // nameplate (which would also restart its entrance fade). Keep its last
      // accepted slot briefly while the camera or the aircraft settles.
      if(admitted)item.labelAdmittedAt=now;
      const collisionGrace=uam && Boolean(item.label) && automatic && onScreen && fits && overlaps &&
        !admitted && now-(item.labelAdmittedAt??-Infinity)<UAM_LABEL_COLLISION_GRACE_MS;
      const showLabel=admitted||collisionGrace;
      if(showLabel){
        if(uam && this.operationsView)nameArea+=(box.right-box.left)*(box.bottom-box.top);
        labels++;if(small)nearLabels++;if(!item.selected)automaticLabels++;labelBounds.push(box);
        if(!item.label){item.label=layer.labels.add({id:item.entity.entity_id,position:item.position,text,
          font:small?'10px sans-serif':'12px sans-serif',fillColor:this.labelColour(item),showBackground:true,
          horizontalOrigin:C.HorizontalOrigin?.LEFT,verticalOrigin:C.VerticalOrigin?.BOTTOM,backgroundPadding:new C.Cartesian2(8,4),
          backgroundColor:C.Color.BLACK.withAlpha(small?.55:.7),pixelOffset:new C.Cartesian2(small?8:10,small?-8:-10)});
          item.labelEverClear=false;item.labelBlockedCount=0;item.labelClearCount=0;this.labelOcclusion?.labelAdded?.();
          this.startLabelFade(item,now);}
        else if(item.labelSmall!==small){item.label.font=small?'10px sans-serif':'12px sans-serif';
          item.label.backgroundColor=C.Color.BLACK.withAlpha((small?.55:.7)*(item.labelAlpha??1));item.label.pixelOffset=new C.Cartesian2(small?8:10,small?-8:-10);}
        item.labelRect={width:textWidth,height:textHeight};
        if(item.labelLeaving!==undefined)this.keepLabel(item,now);
        item.label.show=Boolean(text)&&!item.labelOccluded;
        item.labelSmall=small;
        if(this.pilotOwned(item))item.label.fillColor=this.labelColour(item).withAlpha(item.labelAlpha??1);
        if(item.label.text!==text)item.label.text=text;
        if(plate)item.label.marked=Boolean(item.selected);
        // UAM labels use whole-label occlusion after rendering, so buildings
        // never cut individual glyphs in half. Other traffic keeps its policy.
        item.label.disableDepthTestDistance=uam?Infinity:!modelLabel?0:item.selected?Infinity:MODEL_LABEL_DEPTH_M;
        item.label.pixelOffset=new C.Cartesian2(offsetX,offsetY);
      }
      else if(item.label){layer.labels.remove(item.label);item.label=null;}
    }
    // Ready slots must go to the largest approaching glyph, not catalogue order.
    // Otherwise an unrelated distant aircraft can occupy the only moving slot
    // while the deck immediately in front of the camera waits for a full scan.
    const warm=this.candidates.filter(item=>item.lod==='billboard' && item.pixels>=(item.entity.kind==='uam'?this.modelSizes(item,false).hold:3) && (!item.model || item.failed)
      && this.layers[item.entity.kind].showModels!==false).sort((a,b)=>b.pixels-a.pixels||a.distance-b.distance);
    // A 3px heading glyph may be kilometres from needing its detailed cabin.
    // Do not fill the resident GPU budget with those invisible UAM rigs. Keep
    // the existing earlier prefetch for other categories and start UAM work
    // just before its model tier; the glyph covers preparation.
    for(const item of warm)this.loadModel(item);
    this.trimModels(now);
    Object.assign(this.stats,{visible:this.frameItems.length,candidates:this.candidates.length,models,labels,nearLabels,automaticLabels,labelBand:this.labelBand},this.modelStats());
    this.needsLod=false;
  }
  destroy(){
    this.seatCandidate=null;
    for(const unit of this.carriers?.values()??[])unit.destroy();
    this.carriers?.clear();
    this.far?.destroy();
    this.manualTurnaround?.destroy();this.removeLabelOcclusion?.();this.labelOcclusion?.dispose();this.chargingCables?.destroy();this.disposed=true;this.fadingLabels.clear();this.lodScan=null;for(const item of this.residentModels)this.releaseModel(item);this.frameItems.length=0;
    for(const item of this.items?.values()??[])item.loadAbort?.abort();
    for(const kept of [this.warmed,this.rigs]){for(const entry of kept?.values()??[])this.finishWarmAsset(entry,true);kept?.clear();}}
}
