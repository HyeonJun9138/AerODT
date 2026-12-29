// KADA AGV. The same movable rig is registered to the skids in both flight rooms.
// The fixed dimensions are those of build_kada_carrier.py at KP-2A's ten-metre display span.
import {handheld} from './memory_class.js';
import {HANDHELD_FRAME,DESKTOP_FRAME} from './performance_profile.js';
import {displayOnly} from './display_only.js';
const URL_GLTF = new URL('./kada_skid_carrier.glb',import.meta.url).href;
const HALF_TRACK = .952, SHOE_X = 1.02;
// The passenger layer polls less often than the live aircraft layer. Suppress
// an old parked rig as soon as its moving counterpart is on screen.
const movingByScene=new WeakMap();
// A scene whose display is drawing lean (display_resolution.js `lean`; the map says so) draws its carriers only
// from close by, as a handheld page does: three of them were 135 of the 760 commands of a followed departure on
// an office PC's graphics (2026-12-17).
const leanScenes=new WeakSet();
export function leanCarriers(scene,lean){if(!scene)return;if(lean)leanScenes.add(scene);else leanScenes.delete(scene);}
export function carrierReach(scene){return handheld()||leanScenes.has(scene)?HANDHELD_FRAME.deckLife:DESKTOP_FRAME.deckLife;}
export function carrierOnDuty(scene,id){return Boolean(movingByScene.get(scene)?.get(id)?.model);}

// A deck keeps several carriers, and each is 45 draw commands built in the frame that makes it ready: over a whole map
// one is prepared at a time, the nearest of those asking first. A unit that sets off or comes home is the same unit
// drawn by another layer, so its model goes over as it stands. Loaded anew it was missing for the frames in between.
const standsByScene=new WeakMap();
const PREPARE_LIMIT_MS=8000, HANDOVER_MS=400;
function standOf(scene) {
  let stand=standsByScene.get(scene);
  if(!stand)standsByScene.set(scene,stand={frame:null,building:null,since:0,next:null,distance:Infinity,parked:new Map(),left:new Map()});
  return stand;
}
function nextToPrepare(unit,distance) {
  const stand=standOf(unit.scene),frame=unit.scene.frameState?.frameNumber;
  if(stand.building&&performance.now()-stand.since>PREPARE_LIMIT_MS)stand.building=null;
  if(frame===undefined||frame!==stand.frame){
    // All who asked in the frame before have been heard.
    const next=stand.next;stand.frame=frame;stand.next=null;stand.distance=Infinity;
    if(next&&!stand.building&&!next.closed&&!next.model&&!next.loading)next.load();
  }
  if(!unit.loading&&!unit.failed&&distance<stand.distance){stand.next=unit;stand.distance=distance;}
}

// A new unit comes in through a raster of the pixels it covers. Alpha would have all its commands built again when the
// fade begins and when it ends, with a second set of programs.
export const CARRIER_FADE_MS=240;
const RASTER=`void fragmentMain(FragmentInput fsInput,inout czm_modelMaterial material){
  if(u_shown<1.){
    mat4 order=mat4(0.,12.,3.,15.,8.,4.,11.,7.,2.,14.,1.,13.,10.,6.,9.,5.);
    ivec2 cell=ivec2(mod(floor(gl_FragCoord.xy),4.));
    if(u_shown<=(order[cell.x][cell.y]+.5)/16.)discard;
  }
}`;

// The aircraft that stand on skids and are carried over a deck: those of OnSkids (engine/simulation/src/skid_transport.cpp).
const ON_SKIDS=new Set(['kp2a_skid','projectairsim_airtaxi','volocity']);
export const standsOnSkids=assetId=>ON_SKIDS.has(assetId);

const GRIP_S=2, LIFT_S=3, CLEAR_M=7, DOCK_S=1.5*CLEAR_M/1.2;
// A single replay records only the taxi profile.
// Draw only the straight docking manoeuvre and ride, relative to the sampled
// aircraft. Match skid_transport's grip (2 s), lift (3 s) and clearance (7 m).
export function plannedSkidPose(plan,sample) {
  if(!standsOnSkids(plan?.aircraft?.asset_id)||!sample||sample.manual||sample.airborne||
     (sample.stage!=='gate_out'&&sample.stage!=='gate_in'))return null;
  const leg=plan.legs?.[sample.leg_index],times=leg?.ground_motion?.times_s;
  if(leg?.stage!==sample.stage||!(times?.length>=2))return null;
  const t=sample.time_s-leg.start_s,before=times[0]-t,after=t-times.at(-1);
  const gap=Math.max(before,after,0),coupling=GRIP_S+LIFT_S;
  if(!Number.isFinite(gap)||gap>=coupling+DOCK_S)return null;
  const phase=before>coupling?'approach':before>LIFT_S?'engage':before>0?'lift':
    after<=0?'loaded':after<LIFT_S?'lower':after<coupling?'release':'clear';
  const reverse=sample.stage==='gate_in';
  const heading=((sample.heading_deg??0)+(reverse?180:0))%360,angle=heading*Math.PI/180;
  const offset=CLEAR_M*smooth((gap-coupling)/DOCK_S);
  return {phase,reverse,heading_deg:heading,north_m:offset*Math.cos(angle),east_m:offset*Math.sin(angle),
    grip:smooth((coupling-gap)/GRIP_S),lift_m:.18*smooth(1-gap/LIFT_S),
    travel_m:(sample.distance_done_m??0)+offset*(before>0?-1:1)};
}
function smooth(value) {
  const t=Math.max(0,Math.min(1,value));
  return t*t*(3-2*t);
}

export function carrierFit(gear, scale, assetId) {
  // Contact locations in the authors' frames. VoloCity uses the two leg feet,
  // AirTaxi uses the two rails in its drawn ground footprint (metres).
  if (assetId==='volocity') return {center:.09*scale,length:.71*scale/SHOE_X,track:.62*scale/HALF_TRACK};
  if (assetId==='projectairsim_airtaxi') return {center:.634,length:1.16,track:2.231/HALF_TRACK};
  if (assetId==='parked') return {center:0,length:1,track:1};
  const feet = gear?.struts?.map(leg=>leg.foot[0]) ?? [];
  const front = feet.length ? Math.max(...feet) : 1.55;
  const aft = feet.length ? Math.min(...feet) : .05;
  const half = (gear?.skid_track_m_file ?? 1.4)*scale/2;
  return {center:(front+aft)*scale/2, length:(front-aft)*scale/(2*SHOE_X),
    track:half/HALF_TRACK};
}

export class SkidCarrier {
  constructor(C,scene) {
    this.C=C;
    this.scene=scene;
    this.anchor=new C.Matrix4();
    this.matrix=new C.Matrix4();
    this.translation=new C.Cartesian3();
    this.orientation=new C.HeadingPitchRoll();
    this.size=new C.Cartesian3();
    this.rotation=new C.Matrix3();
  }

  async load() {
    const C=this.C,stand=standOf(this.scene);
    stand.building=this;stand.since=performance.now();this.loading=true;
    const done=()=>{this.loading=false;if(stand.building===this)stand.building=null;};
    try {
      const shader=C.CustomShader&&C.UniformType?new C.CustomShader({uniforms:{u_shown:{type:C.UniformType.FLOAT,value:0}},
        fragmentShaderText:RASTER}):null;
      // A carrier is 45 draw commands: it is drawn only from where it can be seen (900 m on a desktop page, where
      // it is four pixels long; from close by on a handheld one).
      const model=await C.Model.fromGltfAsync({url:URL_GLTF,show:false,allowPicking:false,
        distanceDisplayCondition:new C.DistanceDisplayCondition(0,this.reach=carrierReach(this.scene)),
        upAxis:C.Axis.Y,forwardAxis:C.Axis.X,environmentMapOptions:{enabled:false},incrementallyLoadTextures:false,
        minimumPixelSize:0,shadows:C.ShadowMode.DISABLED,...(shader?{customShader:shader}:{})});
      if(this.closed || this.scene.isDestroyed?.()){model.destroy();done();return;}
      if(model.imageBasedLighting)model.imageBasedLighting.imageBasedLightingFactor=new C.Cartesian2(2.3,1.2);
      this.model=this.scene.primitives.add(displayOnly(model));this.shader=this.unseen=shader;
      if(model.ready===false)model.readyEvent?.addEventListener(done);else done();
      this.scene.requestRender?.();
    } catch(error) {
      this.failed=true;done();
      if(!this.closed)console.warn('KADA carrier',error);
    }
  }

  // The model of the same unit, from the layer that drew it until now. If it is still coming in, that goes on here.
  takeOver(unit) {
    if(unit.stopFade){unit.stopFade();unit.stopFade=null;unit.unseen=unit.shader;}
    for(const part of ['model','shader','unseen','lights','lamps','shoes','wheels','reach']){this[part]=unit[part];unit[part]=null;}
    this.grip=this.lift=this.travel=null;unit.loading=false;
  }

  prepare(id,origin,parked) {
    const stand=standOf(this.scene),known=id&&(parked?stand.left:stand.parked).get(id);
    if(known?.model&&known.model.ready!==false){this.takeOver(known);if(parked)known.destroy();return;}
    if(known?.loading)return;
    const eye=this.scene.camera?.positionWC;
    nextToPrepare(this,eye&&origin?this.C.Cartesian3.distance(eye,origin):0);
  }

  fadeIn() {
    const shader=this.unseen,from=performance.now()-shader.uniforms.u_shown.value*CARRIER_FADE_MS;this.unseen=null;
    const step=()=>{
      const shown=Math.min(1,(performance.now()-from)/CARRIER_FADE_MS);
      shader.setUniform('u_shown',shown);
      if(shown<1){this.scene.requestRender?.();return;}
      stop?.();this.stopFade=null;
      if(this.lights)this.lights.show=this.model.show;
    };
    const stop=this.stopFade=this.scene.preRender?.addEventListener(step)??null;
    if(stop)step();else shader.setUniform('u_shown',1);
  }

  update(pose, origin, gear, scale, aircraftMatrix=null, assetId, seconds=0) {
    const {C,translation:v,matrix:m}=this,home=assetId==='parked';
    if(home&&pose?.equipment&&!this.homeId)standOf(this.scene).parked.set(this.homeId=pose.equipment,this);
    if(!home && pose?.equipment!==this.activeId){
      this.release();
      if(pose?.equipment){
        if(!movingByScene.has(this.scene))movingByScene.set(this.scene,new Map());
        this.activeId=pose.equipment;
        movingByScene.get(this.scene).set(this.activeId,this);
      }
    }
    if(!this.model&&pose)this.prepare(pose.equipment,origin,home);
    const model=this.model;
    if (!model) return;
    const reach=carrierReach(this.scene);
    if(reach!==this.reach){this.reach=reach;model.distanceDisplayCondition=new C.DistanceDisplayCondition(0,reach);}
    model.show=Boolean(pose);
    if (!pose) {if(this.lights)this.lights.show=false;return;}
    if (this.gear!==gear || this.scale!==scale || this.assetId!==assetId || !this.fit) {
      this.gear=gear;this.scale=scale;
      this.assetId=assetId;
      this.fit=carrierFit(gear,scale,assetId);
    }
    const {center,length,track}=this.fit;
    const locked = pose.phase!=='approach' && pose.phase!=='clear' && pose.phase!=='parked';
    if (locked && aircraftMatrix) {
      // Use the interpolated fleet heading, including turns under a stopped aircraft.
      C.Matrix4.clone(aircraftMatrix,m);
      if(pose.reverse) C.Matrix4.multiplyByMatrix3(m,C.Matrix3.fromRotationZ(Math.PI,this.rotation),m);
    } else {
      C.Transforms.eastNorthUpToFixedFrame(origin,C.Ellipsoid.WGS84,this.anchor);
      C.Cartesian3.fromElements(pose.east_m,pose.north_m,0,v);
      C.Matrix4.multiplyByPoint(this.anchor,v,v);
      this.orientation.heading=C.Math.toRadians(pose.heading_deg-90);
      C.Transforms.headingPitchRollToFixedFrame(v,this.orientation,C.Ellipsoid.WGS84,undefined,m);
    }
    // A parking bay locates the centre of the unit. Only at the aircraft
    // does it need the skid offset, which reverses with the pickup direction.
    const offset=(pose.reverse?-center:center)*(pose.alignment ?? 1);
    C.Matrix4.multiplyByTranslation(m,C.Cartesian3.fromElements(offset,0,.005,v),m);
    C.Matrix4.multiplyByScale(m,C.Cartesian3.fromElements(length,track,1,this.size),m);
    model.modelMatrix=m;
    if (!model.ready) return;
    if(this.unseen)this.fadeIn();
    this.lightRig(pose,seconds);
    if (!this.shoes) {
      this.shoes=['L','R'].map(side=>model.getNode('Shoes_'+side));
      this.wheels=['L_aft','L_fore','R_aft','R_fore'].map(id=>model.getNode('Wheel_'+id));
    }
    if (this.grip!==pose.grip || this.lift!==pose.lift_m) {
      this.grip=pose.grip; this.lift=pose.lift_m;
      for(const [i,node] of this.shoes.entries()) {
        C.Cartesian3.fromElements(0,Math.max(0,this.lift-.035),(i?1:-1)*.212*(1-this.grip),v);
        node.matrix=C.Matrix4.multiplyByTranslation(node.originalMatrix,v,new C.Matrix4());
      }
    }
    if (this.travel!==pose.travel_m) {
      this.travel=pose.travel_m;
      C.Matrix3.fromRotationZ((pose.reverse?1:-1)*this.travel/.157,this.rotation);
      for(const node of this.wheels)node.matrix=C.Matrix4.multiplyByMatrix3(node.originalMatrix,this.rotation,new C.Matrix4());
    }
  }

  lightRig(pose,seconds) {
    const C=this.C;
    if(!this.lights) {
      const points=this.lights=this.scene.primitives.add(displayOnly(new C.PointPrimitiveCollection()));
      this.lamps=[];
      for(const x of [-1,1])for(const y of [-1,1]){
        const add=(a,b,z,size)=>points.add({position:new C.Cartesian3(a*x,b*y,z),pixelSize:size,
          scaleByDistance:new C.NearFarScalar(8,1.2,110,.25),distanceDisplayCondition:new C.DistanceDisplayCondition(0,145)});
        this.lamps.push({x,y,beacon:add(2.156,1.398,.717,6),beam:add(2.483,1.398,.32,4)});
      }
    }
    this.lights.show=!this.stopFade;   // no lamps in the air before the unit is there (fadeIn)
    C.Matrix4.clone(this.matrix,this.lights.modelMatrix);
    const parked=pose.phase==='parked', locked=pose.phase==='secured';
    const reverse=pose.phase==='clear'||(pose.phase==='loaded'&&pose.reverse);
    for(const {x,y,beacon,beam} of this.lamps){
      beacon.show=parked||locked||((Math.floor(seconds*4)&1)===Number(x===y));
      beacon.color=parked?C.Color.DARKCYAN:locked?C.Color.LIMEGREEN:C.Color.ORANGE;
      beam.show=!parked&&!locked;
      beam.color=(x<0)===reverse?C.Color.WHITE:C.Color.RED;
    }
  }

  release(){
    const active=movingByScene.get(this.scene);
    if(active?.get(this.activeId)===this)active.delete(this.activeId);
    this.activeId=null;
  }

  // Its aircraft no longer needs it. It stands where it is until the layer of the parked units, which is asked less
  // often, has taken its model over, and for a moment at most.
  leave() {
    const id=this.activeId,{left}=standOf(this.scene);
    if(!id||!this.model?.ready||this.scene.isDestroyed?.()){this.destroy();return;}
    this.release();left.get(id)?.destroy();
    left.set(this.leftId=id,this);this.leaving=setTimeout(()=>this.destroy(),HANDOVER_MS);
  }

  destroy() {
    this.release();clearTimeout(this.leaving);
    const stand=standOf(this.scene),{parked,left}=stand;
    if(parked.get(this.homeId)===this)parked.delete(this.homeId);
    if(left.get(this.leftId)===this)left.delete(this.leftId);
    if(stand.building===this)stand.building=null;
    this.stopFade?.();this.stopFade=null;
    this.closed=true;
    if(this.lights&&!this.scene.isDestroyed?.())this.scene.primitives.remove(this.lights);
    this.lights=null;
    if(this.model && !this.scene.isDestroyed?.())this.scene.primitives.remove(this.model);
    this.shader?.destroy?.();
    this.model=this.shader=this.unseen=null;
  }
}
