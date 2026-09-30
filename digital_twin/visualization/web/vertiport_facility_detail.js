// Display-only GLB residency for charging cabinets and boarding shelters.
// Layout and flight state remain owned by the vertiport layer and runtime.
const MODEL_ROOT='/visual-assets/procedural/vertiport_facilities/';
const ASSETS={charger:'charging_station.glb',boarding:'boarding_pavilion.glb'};
const RESIDENCE_MS=20000,LENS_AGE_MS=1000;

export class VertiportFacilityDetail {
  constructor(C,scene,{loadModel,now=()=>performance.now()}={}) {
    this.C=C;this.scene=scene;this.now=now;
    this.loadModel=loadModel??(descriptor=>this.load(descriptor));
    this.records=new Map();this.detailDistance=8000;this.visible=true;this.lastStartFrame=null;this.lastAttachedFrame=null;
    this.lens=null;this.disposed=false;
  }
  get far() {return Math.min(this.detailDistance,3000);}
  load(descriptor) {
    const C=this.C,scale=new C.Cartesian3(descriptor.size[0],descriptor.size[2],descriptor.size[1]);
    const matrix=C.Matrix4.fromTranslationQuaternionRotationScale(descriptor.position,descriptor.orientation,scale);
    return C.Model.fromGltfAsync({url:`${MODEL_ROOT}${ASSETS[descriptor.kind]}?v=20260917-realism`,
      modelMatrix:matrix,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,id:descriptor.id,
      minimumPixelSize:0,runAnimations:false,shadows:C.ShadowMode?.ENABLED,
      environmentMapOptions:{enabled:false},incrementallyLoadTextures:false,show:false});
  }
  signature(d) {
    const p=d.position,q=d.orientation;
    return [d.kind,p.x,p.y,p.z,q.x,q.y,q.z,q.w,...d.size].join('|');
  }
  setPort(port,descriptors) {
    const keep=new Set();
    for(const desc of descriptors) {
      if(!ASSETS[desc.kind]||!desc.position||!desc.fallback)continue;
      keep.add(desc.id);
      const signature=this.signature(desc),old=this.records.get(desc.id);
      if(old?.signature===signature) {
        old.desc=desc;old.port=port;this.style(old);continue;
      }
      if(old)this.drop(old);
      const record={port,desc,signature,failures:0,retryAt:0,loading:false,pendingModel:null,model:null,
        readySeen:false,textureReady:false,nearAt:this.now(),listeners:[],generation:(old?.generation??0)+1};
      this.records.set(desc.id,record);this.style(record);
    }
    for(const record of [...this.records.values()])if(record.port===port&&!keep.has(record.desc.id))this.drop(record);
  }
  noteLens(position,now=this.now()) {if(position)this.lens={position,at:now};}
  distance(record,cameraPosition,now) {
    const d=position=>position?this.C.Cartesian3.distance(position,record.desc.position):Infinity;
    return Math.min(d(cameraPosition),this.lens&&now-this.lens.at<=LENS_AGE_MS?d(this.lens.position):Infinity);
  }
  style(record) {
    const {desc,model}=record,show=this.visible;
    desc.fallback.show=show&&!(record.readySeen&&record.textureReady);
    if(!model)return;
    model.show=show;
    model.color=this.C.Color.fromCssColorString('#ffffff').withAlpha(desc.fade??1);
    model.distanceDisplayCondition=new this.C.DistanceDisplayCondition(0,this.far);
  }
  detachModel(record) {
    for(const off of record.listeners)off?.();record.listeners=[];
    record.pendingModel?.destroy?.();record.pendingModel=null;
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
    if(this.disposed)return;
    const candidates=[],pending=[];let busy=0;
    for(const record of this.records.values()) {
      if(record.errorPending){record.errorPending=false;this.fail(record);}
      if(record.model?.ready===true&&record.attachedFrame!==frame)record.readySeen=true;
      if(record.model?.texturesReady===true)record.textureReady=true;
      if(record.model&&record.readySeen&&record.textureReady&&record.desc.fallback.show)record.desc.fallback.show=false;
      const distance=this.distance(record,cameraPosition,now);
      const relevant=distance<=this.far;
      if(relevant)record.nearAt=now;
      if(record.pendingModel&&!relevant&&now-record.nearAt>RESIDENCE_MS) {
        record.pendingModel.destroy?.();record.pendingModel=null;record.loading=false;
      }
      if(record.model&&!relevant&&now-record.nearAt>RESIDENCE_MS)this.detachModel(record);
      if(relevant&&(record.loading||record.model&&!record.readySeen))busy++;
      if(this.visible&&relevant&&record.pendingModel)pending.push({record,distance});
      if(this.visible&&relevant&&record.failures<3&&now>=record.retryAt&&!record.loading&&!record.model)candidates.push({record,distance});
    }
    if(this.visible&&frame!==undefined&&this.lastAttachedFrame!==frame&&pending.length) {
      pending.sort((a,b)=>a.distance-b.distance||a.record.desc.id.localeCompare(b.record.desc.id));
      this.lastAttachedFrame=frame;
      const next=pending[0].record;
      this.attach(next,frame);
    }
    if(!this.visible||frame===undefined||this.lastStartFrame===frame||
       busy>=2)return;
    candidates.sort((a,b)=>a.distance-b.distance||a.record.desc.id.localeCompare(b.record.desc.id));
    const next=candidates[0];if(!next)return;
    this.lastStartFrame=frame;this.start(next.record);
  }
  setDetailDistance(value) {
    if(!Number.isFinite(value))return;
    this.detailDistance=Math.max(1000,Math.min(8000,value));
    for(const record of this.records.values())this.style(record);
  }
  setVisible(value) {this.visible=Boolean(value);for(const record of this.records.values())this.style(record);}
  clearPort(port) {for(const record of [...this.records.values()])if(record.port===port)this.drop(record);}
  destroy() {this.disposed=true;for(const record of [...this.records.values()])this.drop(record);this.lens=null;}
}
