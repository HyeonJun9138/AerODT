// Display-only GLB residency for charging cabinets and boarding shelters.
// Layout and flight state remain owned by the vertiport layer and runtime.
import {facilityShader,FACILITY_VERSION} from './vertiport_facilities.js';
const MODEL_ROOT='/visual-assets/procedural/vertiport_facilities/';
const ASSETS={charger:'charging_station.glb',boarding:'boarding_pavilion.glb',lounge:'gate_lounge.glb',
  // The room at a stand whose opposite neighbour stands in it: ends at the wall the two share.
  party:'gate_lounge_party.glb'};
// What nearly every deck has. The others are kept from the first deck that has one.
const KEPT=['charger','lounge'];
export const facilityUrl=kind=>`${MODEL_ROOT}${ASSETS[kind]}?v=${FACILITY_VERSION}`;
const RESIDENCE_MS=20000,LENS_AGE_MS=1000;
// How near a model takes over from its piece in the deck's kit (vertiport_deck_kit.js), and how much further away it is
// let go again. At this distance a pixel is over a decimetre and the two look alike.
const CLOSE_M=130,CLOSE_SLACK=1.15;

// Keep a full diagonal around the model origin (some originate at their
// base) and a little lead for a turn. The deck kit stays until a detailed
// model has drawn, so a change of view never exposes an empty stand.
function outside(planes,point,radius){
  if(!planes)return false;
  for(const p of planes)if(p.x*point.x+p.y*point.y+p.z*point.z+p.w < -radius)return true;
  return false;
}

export class VertiportFacilityDetail {
  constructor(C,scene,{loadModel,now=()=>performance.now()}={}) {
    this.C=C;this.scene=scene;this.now=now;
    this.shader=facilityShader(C,scene);
    this.loadModel=loadModel??(descriptor=>this.load(descriptor));
    this.records=new Map();this.ports=new Map();this.detailDistance=8000;this.visible=true;this.lastStartFrame=null;this.lastAttachedFrame=null;
    this.lens=null;this.disposed=false;this.kept=null;
  }
  // One hidden model of each kind for as long as the map is open. The engine shares a file's pictures between its models
  // and lets them go with the last one, so every return to a vertiport after RESIDENCE_MS uploaded them all again in
  // one frame: 16 to 21 ms on a fast desktop, 48 to 79 on an office laptop (measured 2026-12-28, 66 pictures; now 8).
  // About 9 MB of graphics memory, which is why a handheld page does without (globe.js warmUpShaders asks for it, behind the loading screen).
  keepKinds() {
    if(this.kept||this.disposed||typeof this.C.Model?.fromGltfAsync!=='function')return;
    this.kept=[];this.keptKinds=new Set();
    for(const kind of KEPT)this.keep(kind);
  }
  keep(kind) {
    if(!this.kept||this.keptKinds.has(kind))return;
    this.keptKinds.add(kind);
    const {C,kept}=this;
    // Hidden, but somewhere on the Earth: the flat map asks every model, a hidden one too, for its longitude, and one
    // left at the centre of the Earth has none. The engine then throws in the middle of its frame and draws no more.
    const somewhere=C.Matrix4.fromTranslation(C.Cartesian3.fromDegrees(127,37));
    Promise.resolve(C.Model.fromGltfAsync({url:facilityUrl(kind),modelMatrix:somewhere,customShader:this.shader,show:false,allowPicking:false,
        runAnimations:false,environmentMapOptions:{enabled:false},incrementallyLoadTextures:false})).then(model=>{
        if(this.disposed){model?.destroy?.();return;}
        kept.push(this.scene.primitives.add(model));this.scene.requestRender?.();
      }).catch(()=>{/* its models load it themselves, as before */});
  }
  // `lifeDistance`: how near the camera must be for a deck's furniture to be drawn where a frame is counted in draw
  // commands (a handheld page, performance_profile.js HANDHELD_FRAME); unlimited elsewhere.
  get far() {return Math.min(this.detailDistance,3000,this.lifeDistance??Infinity);}
  setLifeDistance(value) {
    const next=Number.isFinite(value)&&value>=0?value:Infinity;
    if(next===(this.lifeDistance??Infinity))return;
    this.lifeDistance=next;
    for(const record of this.records.values())this.style(record);
  }
  load(descriptor) {
    // Cesium applies glTF Y-up -> Z-up before the model matrix. This scale
    // is in the local deck frame, unlike a glTF nodeTransformation.
    const C=this.C,scale=new C.Cartesian3(...descriptor.size);
    const matrix=C.Matrix4.fromTranslationQuaternionRotationScale(descriptor.position,descriptor.orientation,scale);
    return C.Model.fromGltfAsync({url:facilityUrl(descriptor.kind),customShader:this.shader,
      modelMatrix:matrix,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,id:descriptor.id,
      minimumPixelSize:0,runAnimations:false,shadows:C.ShadowMode?.ENABLED,
      // A cabinet on a deck needs no reflection of its surroundings: the dynamic
      // environment map Cesium would render for it compiles a convolution program
      // that measured 0.9 s the first time such a model came into view.
      environmentMapOptions:{enabled:false},incrementallyLoadTextures:false,show:false});
  }
  // A facility with a far piece in the deck's kit is a model only close by.
  reach(record) {return record.desc.standIn?Math.min(this.far,CLOSE_M*(record.close?CLOSE_SLACK:1)):this.far;}
  signature(d) {
    const p=d.position,q=d.orientation;
    return [d.kind,p.x,p.y,p.z,q.x,q.y,q.z,q.w,...d.size].join('|');
  }
  setPort(port,descriptors) {
    const keep=new Set();
    for(const desc of descriptors) {
      if(!ASSETS[desc.kind]||!desc.position||!desc.fallback)continue;
      this.keep(desc.kind);
      keep.add(desc.id);
      const signature=this.signature(desc),old=this.records.get(desc.id);
      if(old?.signature===signature) {
        old.desc=desc;old.port=port;this.style(old);continue;
      }
      if(old)this.drop(old);
      const record={port,desc,signature,radius:Math.hypot(...desc.size),failures:0,retryAt:0,loading:false,pendingModel:null,model:null,
        readySeen:false,textureReady:false,nearAt:this.now(),listeners:[],generation:(old?.generation??0)+1};
      this.records.set(desc.id,record);this.style(record);
    }
    for(const record of [...this.records.values()])if(record.port===port&&!keep.has(record.desc.id))this.drop(record);
    // One conservative sphere for the immutable facility positions on a deck.
    // The camera (or a cockpit lens) cannot reach any of them outside this bound.
    if(!keep.size){this.ports.delete(port);return;}
    const members=Array.from(keep,id=>this.records.get(id)),centre=members[0].desc.position;
    let radius=0;
    for(const {desc:{position:p}} of members)
      radius=Math.max(radius,Math.hypot(centre.x-p.x,centre.y-p.y,centre.z-p.z));
    this.ports.set(port,{centre,radius,members,active:true});
  }
  noteLens(position,now=this.now()) {if(position)this.lens={position,at:now};}
  distance(point,camera,lens) {
    const distance=this.C.Cartesian3.distance;
    const d=camera?distance(camera,point):Infinity;
    return lens?Math.min(d,distance(lens,point)):d;
  }
  style(record) {
    const {desc,model}=record,show=this.visible;
    const away=desc.standIn&&!record.close;
    desc.fallback.show=show&&(away||!(record.readySeen&&record.textureReady));
    if(!model)return;
    model.show=show&&!away;
    model.color=this.C.Color.fromCssColorString('#ffffff').withAlpha(desc.fade??1);
    model.distanceDisplayCondition=new this.C.DistanceDisplayCondition(0,this.far);
  }
  detachModel(record) {
    for(const off of record.listeners)off?.();record.listeners=[];
    record.pendingModel?.destroy?.();record.pendingModel=null;
    record.liftShader?.destroy();record.liftShader=null;
    const model=record.model;
    record.model=null;record.readySeen=false;record.textureReady=false;
    if(model&&!this.scene.primitives.remove(model)&&!model.isDestroyed?.())model.destroy?.();
    this.style(record);
  }
  drop(record) {
    if(this.records.get(record.desc.id)===record)this.records.delete(record.desc.id);
    record.generation++;this.detachModel(record);record.loading=false;
  }
  start(record) {
    record.loading=true;const generation=record.generation;
    let loading;
    try {loading=this.loadModel(record.desc);} catch {record.loading=false;this.fail(record);return;}
    Promise.resolve(loading).then(model=>{
      if(this.disposed||this.records.get(record.desc.id)!==record||record.generation!==generation) {
        model?.destroy?.();return;
      }
      // Promise completions may arrive together. Scene registration is reserved
      // for tick(), never a network callback or the cockpit lens render.
      record.pendingModel=model;this.scene.requestRender?.();
    }).catch(()=>{
      if(this.records.get(record.desc.id)!==record||record.generation!==generation)return;
      record.loading=false;this.fail(record);
    });
  }
  fail(record) {
    this.detachModel(record);record.failures++;
    record.retryAt=this.now()+(record.failures===1?5000:30000);
  }
  attach(record,frame) {
    const model=record.pendingModel;record.pendingModel=null;
    try {
      if(model.imageBasedLighting&&this.C.Cartesian2)
        model.imageBasedLighting.imageBasedLightingFactor=new this.C.Cartesian2(2.35,1.1);
      // Each loaded lounge has an independent door fraction. They share
      // weather and the compiled shader. No per-rider draw commands.
      if((record.desc.kind==='lounge'||record.desc.kind==='party') && this.C.UniformType?.FLOAT) {
        record.liftShader=facilityShader(this.C,this.scene,true);
        if(record.liftShader)model.customShader=record.liftShader;
      }
      record.model=this.scene.primitives.add(model);
      model.id=record.desc.id;record.loading=false;record.attachedFrame=frame;
      record.readySeen=false;
      record.textureReady=model.texturesReady!==false||!model.texturesReadyEvent;
      record.listeners.push(model.readyEvent?.addEventListener(()=>{if(record.model===model)record.readySeen=true;}));
      record.listeners.push(model.texturesReadyEvent?.addEventListener(()=>{if(record.model===model)record.textureReady=true;}));
      record.listeners.push(model.errorEvent?.addEventListener(()=>{if(record.model===model)record.errorPending=true;}));
      this.style(record);this.scene.requestRender?.();
    } catch {if(!record.model)model?.destroy?.();record.loading=false;this.fail(record);}
  }
  tick({cameraPosition,now=this.now(),frame}={}) {
    this.pendingVisible=0;
    if(this.disposed)return;
    const far=this.far,lens=this.lens&&now-this.lens.at<=LENS_AGE_MS?this.lens.position:null;
    const {camera,mode}=this.scene;
    let planes;
    // Only the nearest load and the nearest attachment can be used in a frame.
    let candidate,pending,startDistance=Infinity,attachDistance=Infinity,busy=0;
    for(const group of this.ports.values()){
      // Groups with GPU or network work still age out even after a camera jump.
      if(!group.active&&this.distance(group.centre,cameraPosition,lens)>far+group.radius)continue;
      group.active=false;
      for(const record of group.members){
        if(record.errorPending){record.errorPending=false;this.fail(record);}
        if(record.model?.ready===true&&record.attachedFrame!==frame)record.readySeen=true;
        if(record.model?.texturesReady===true)record.textureReady=true;
        const distance=this.distance(record.desc.position,cameraPosition,lens);
        const reach=this.reach(record),relevant=distance<=reach;
        if(record.desc.standIn&&record.close!==relevant){record.close=relevant;if(record.model)record.model.show=this.visible&&relevant;}
        if(record.liftShader && relevant){
          const open=this.liftAt?.(record.desc.position)??0;
          if(record.liftShader.uniforms.u_liftDoor.value!==open)record.liftShader.setUniform('u_liftDoor',open);
        }
        // A retained model is already culled outside its display range.
        const fallback=this.visible&&!(relevant&&record.readySeen&&record.textureReady);
        if(record.desc.fallback.show!==fallback){record.desc.fallback.show=fallback;if(record.desc.standIn)this.scene.requestRender?.();}
        if(relevant)record.nearAt=now;
        if(record.pendingModel&&!relevant&&now-record.nearAt>RESIDENCE_MS) {
          record.pendingModel.destroy?.();record.pendingModel=null;record.loading=false;
        }
        if(record.model&&!relevant&&now-record.nearAt>RESIDENCE_MS)this.detachModel(record);
        if(record.loading||record.model)group.active=true;
        if(!this.visible||!relevant)continue;
        // Cesium culls resident geometry. Apply the camera test earlier
        // only to work that could start a GLB, attach one or hold a cover.
        if(record.readySeen&&record.textureReady)continue;
        if(planes===undefined){
          planes=mode!=null&&mode===this.C.SceneMode?.SCENE3D&&camera?.directionWC&&camera.upWC
            ?camera.frustum?.computeCullingVolume?.(cameraPosition,camera.directionWC,camera.upWC)?.planes??null:null;
        }
        if(outside(planes,record.desc.position,record.radius+Math.min(6,.1*distance))&&
            !(lens&&this.C.Cartesian3.distance(record.desc.position,lens)<=reach)){
          if(record.loading&&!record.pendingModel)busy++;
          continue;
        }
        if(record.loading||record.model&&!record.readySeen)busy++;
        // Report only work this tick can actually admit. A failed asset
        // keeps its fallback while waiting for its retry window.
        if(record.loading||record.model||record.failures<3&&now>=record.retryAt)this.pendingVisible++;
        if(record.pendingModel&&(distance<attachDistance||distance===attachDistance&&record.desc.id.localeCompare(pending.desc.id)<0)){
          pending=record;attachDistance=distance;
        }
        if(record.failures<3&&now>=record.retryAt&&!record.loading&&!record.model&&
           (distance<startDistance||distance===startDistance&&record.desc.id.localeCompare(candidate.desc.id)<0)){
          candidate=record;startDistance=distance;
        }
      }
    }
    if(frame!==undefined&&this.lastAttachedFrame!==frame&&pending) {
      this.lastAttachedFrame=frame;
      this.attach(pending,frame);
    }
    if(!candidate||frame===undefined||this.lastStartFrame===frame||busy>=2)return;
    this.ports.get(candidate.port).active=true;
    this.lastStartFrame=frame;this.start(candidate);
  }
  setDetailDistance(value) {
    if(!Number.isFinite(value))return;
    this.detailDistance=Math.max(1000,Math.min(8000,value));
    for(const record of this.records.values())this.style(record);
  }
  setVisible(value) {this.visible=Boolean(value);if(!value)this.pendingVisible=0;for(const record of this.records.values())this.style(record);}
  clearPort(port) {for(const record of this.ports.get(port)?.members??[])this.drop(record);this.ports.delete(port);}
  destroy() {
    if(this.disposed)return;
    this.disposed=true;
    for(const model of this.kept??[])this.scene.primitives.remove(model);
    this.kept=null;
    for(const record of [...this.records.values()])this.drop(record);
    this.ports.clear();this.lens=null;
    this.shader?.destroy();
  }
}
