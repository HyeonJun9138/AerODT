// The link test's aircraft on an empty ground: nothing but the airframe, turned to the
// attitude it reports, with its rotors, tilt and control surfaces moved part by part to
// what each one reports. It draws no map and holds no state: every pose is the last
// snapshot it was handed. The map view of the same test is twinning_map.js.
import {ModelPreview} from './model_preview.js';
import {loadVisualModel,visualModelChoice} from './visual_asset_loader.js';
import {modelToEnuRotation} from './twinning_map.js';
import {TwinningRigPose} from './twinning_rig_pose.js';

const DEGREES=Math.PI/180;

// Roll and pitch without the heading, as the quaternion the map view's rotation takes
// (body FRD to NED). On an empty ground there is nothing for a heading to be relative to,
// and an airframe that keeps turning away cannot be read part by part: the camera stays
// behind the nose, and the heading is left to the figures and to the map view.
export function levelQuaternion(rollPitchYawDeg){
  const [roll,pitch]=Array.isArray(rollPitchYawDeg)?rollPitchYawDeg:[0,0];
  if(!Number.isFinite(roll)||!Number.isFinite(pitch))return [1,0,0,0];
  const r=roll*DEGREES/2,p=pitch*DEGREES/2;
  return [Math.cos(p)*Math.cos(r),Math.cos(p)*Math.sin(r),Math.sin(p)*Math.cos(r),-(Math.sin(p)*Math.sin(r))||0];
}

export class TwinningAircraftView extends ModelPreview {
  constructor(C,container,onStatus=()=>{},options={}){
    let view;
    super(C,container,status=>{if(status==='ready')view.rigReady();onStatus(status);},
      {...options,loadModel:(C,asset,id,matrix)=>view.loadRig(C,asset,id,matrix)});
    view=this;
    this.background=options.background??'#ffffff';this.onFrame=options.onFrame??(()=>{});
    this.surfaceNodes=options.surfaceNodes??{};
    this.snapshot=null;this.mountDegrees=0;this.frame=null;this.last=null;this.rig=null;
  }
  async loadRig(C,asset,id,matrix){
    const generation=this.generation;
    const choice=visualModelChoice(asset,{flight:true});
    const model=await loadVisualModel(C,{...asset,uri:choice.uri},id,matrix,20000,choice.scale);
    if(generation===this.generation){
      this.model=model;this.base=C.Matrix4.clone(matrix);this.scale=choice.scale;
      this.rotorSpec=choice.flight?asset.flight_visual.rotors:asset.rotors;
    }
    return model;
  }
  async show(asset){
    await super.show(asset);
    this.setBackground(this.background);
  }
  rigReady(){
    const C=this.C;
    this.pivot=C.Matrix4.multiplyByPoint(C.Matrix4.inverse(this.base,new C.Matrix4()),this.center,new C.Cartesian3());
    this.radius=this.model.boundingSphere.radius;
    // From behind and to the left, a little above: the left of the airframe is on the left of the stage.
    this.heading=.55;this.pitch=-.42;this.range*=.8;
    this.home={heading:this.heading,pitch:this.pitch,range:this.range};this.pose?.();
    this.rig=new TwinningRigPose(C,{rotorSpec:this.rotorSpec,surfaceNodes:this.surfaceNodes});this.rig.attach(this.model);
    this.setBackground(this.background);this.applyPose();
    if(this.frame===null){
      const step=time=>{this.frame=requestAnimationFrame(step);this.advance(time);};
      this.frame=requestAnimationFrame(step);
    }
  }
  setBackground(css){
    this.background=css;
    if(this.widget)this.widget.scene.backgroundColor=this.C.Color.fromCssColorString(css);
    this.widget?.scene.requestRender?.();
  }
  // The same call the map view takes, so the page can hold either.
  update(snapshot,mountDegrees=0){this.snapshot=snapshot||{};this.mountDegrees=mountDegrees;this.applyPose();}
  setView(){}
  recenter(){
    if(!this.home)return;
    Object.assign(this,this.home);this.pose?.();
  }
  applyPose(){
    if(!this.model||!this.ready||!this.pivot)return;
    const C=this.C;
    const rotation=C.Matrix3.fromArray(modelToEnuRotation(levelQuaternion(this.snapshot?.applied_rpy_deg),this.mountDegrees));
    const turned=C.Matrix4.multiply(C.Matrix4.fromTranslation(this.pivot),C.Matrix4.fromRotationTranslation(rotation),new C.Matrix4());
    C.Matrix4.multiply(turned,C.Matrix4.fromTranslation(C.Cartesian3.negate(this.pivot,new C.Cartesian3())),turned);
    this.model.modelMatrix=C.Matrix4.multiply(this.base,turned,new C.Matrix4());
    this.widget.scene.requestRender();
  }
  advance(time){
    if(!this.widget||!this.ready||document.hidden){this.last=null;return;}
    const seconds=this.last===null?0:Math.min(.1,(time-this.last)/1000);this.last=time;
    if(this.rig?.advance(seconds,this.snapshot?.vehicle))this.widget.scene.requestRender();
    this.onFrame();
  }
  // Where each part is on screen now, in CSS pixels of the container. `anchor` is a point
  // in the model file's own axes (x forward, y up, z right); `offset` is a point given in
  // bounding radii from the middle of the airframe, forward, left and up, for a model
  // whose parts have not been measured.
  project(parts){
    if(!this.widget||!this.ready||!this.model||!this.pivot)return [];
    const C=this.C,scene=this.widget.scene,scale=this.scale??1,local=new C.Cartesian3(),world=new C.Cartesian3(),found=[];
    for(const part of parts){
      if(part.anchor){local.x=part.anchor[0]*scale;local.y=-part.anchor[2]*scale;local.z=part.anchor[1]*scale;}
      else{const [forward,left,up]=part.offset??[0,0,0];
        local.x=this.pivot.x+forward*this.radius;local.y=this.pivot.y+left*this.radius;local.z=this.pivot.z+up*this.radius;}
      C.Matrix4.multiplyByPoint(this.model.modelMatrix,local,world);
      const at=C.SceneTransforms.worldToWindowCoordinates(scene,world);
      if(at)found.push({id:part.id,x:at.x,y:at.y});
    }
    return found;
  }
  close(){
    if(this.frame!==null)cancelAnimationFrame(this.frame);
    this.frame=null;this.last=null;this.rig?.detach();this.rig=null;
    super.close();this.model=null;this.base=null;this.pivot=null;this.home=null;
  }
}
