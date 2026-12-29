// The linked vehicle on the real map: the same isolated test pose twinning_map.js draws,
// over terrain, the sky and the V-World buildings instead of a flat photograph, and drawn
// as the flight rig with its rotors, tilt and control surfaces moving as they report. It
// adds nothing to the live World and takes no commands; it only draws the last snapshot.
import {TwinningPreview} from './twinning_map.js';
import {loadWorldTerrain} from './terrain_layer.js';
import {loadLocalTerrain} from './local_terrain_provider.js';
import {liftBuildings,loadVWorldBuildings,vworldBuildingLift,VWORLD_HEIGHT_OFFSET} from './building_streaming.js';
import {loadVisualModel,visualModelChoice} from './visual_asset_loader.js';
import {TwinningRigPose} from './twinning_rig_pose.js';
import {WorldLayers} from './world_layers.js';

// A thin light edge round the airframe so it reads against roofs, roads and sky alike. It is
// the shell's hover colour: the vehicle is the thing this page is about. The model's own
// silhouette needs the scene without multisampling: with it, the outline floods the thin flat
// parts of the flight rig (wings, tails). This map smooths its edges with FXAA instead.
export const OUTLINE_CSS='#9bdde8';
export const OUTLINE_ALPHA=.85;
export const OUTLINE_PX=2;
// How close the following camera may come, and how far it may go, in bounding radii.
export const FOLLOW_NEAREST=1.4;
export const FOLLOW_FARTHEST=150;

// The ground the monitoring map stands on: bare earth (FABDEM) where the server holds it,
// over World Terrain elsewhere; World Terrain alone if the package is missing or fails.
// `yieldWork` is the queue its blending waits in (local_terrain_provider.js).
export async function loadMonitorTerrain(C,{signal,yieldWork,loadWorld=loadWorldTerrain,loadPackaged=loadLocalTerrain}={}){
  const world=await loadWorld(C,{signal});
  if(!world)return world;
  try{return await loadPackaged(C,world,{signal,source:'bare_earth',yieldWork});}
  catch{return world;}
}

export class TwinningMonitorMap extends TwinningPreview {
  constructor(C,container,onStatus=()=>{},options={}){
    let map;
    super(C,container,status=>{if(status==='ready')map.rigReady();onStatus(status);},
      {...options,loadModel:options.loadModel??((C,asset,id,matrix)=>map.loadRig(C,asset,id,matrix))});
    map=this;
    this.onLayer=options.onLayer??(()=>{});this.surfaceNodesOf=options.surfaceNodesOf??(()=>({}));
    this.rig=null;this.frame=null;this.last=null;
    this.loadTerrain=options.loadTerrain??loadMonitorTerrain;this.loadBuildings=options.loadBuildings??loadVWorldBuildings;
    this.sampleTerrain=options.sampleTerrain??((terrain,points)=>C.sampleTerrainMostDetailed(terrain,points));
    this.view='follow';this.startGround=0;this.start=null;this.origin=null;this.terrain=null;this.cancel=null;this.buildings=null;
  }
  // The flight rig when the model has one: it is the one whose parts can move.
  async loadRig(C,asset,id,matrix){
    const choice=visualModelChoice(asset,{flight:true});
    this.rotorSpec=choice.flight?asset.flight_visual.rotors:asset.rotors;
    return loadVisualModel(C,{...asset,uri:choice.uri},id,matrix,20000,choice.scale);
  }
  rigReady(){
    this.rig?.detach();
    this.rig=new TwinningRigPose(this.C,{rotorSpec:this.rotorSpec,surfaceNodes:this.surfaceNodesOf(this.assetId)});
    this.rig.attach(this.model);
    this.outline();this.limitZoom();
    if(this.frame!==null)return;
    const step=time=>{
      this.frame=requestAnimationFrame(step);
      if(!this.widget||!this.ready||document.hidden){this.last=null;return;}
      const seconds=this.last===null?0:Math.min(.1,(time-this.last)/1000);this.last=time;
      if(this.rig?.advance(seconds,this.snapshot?.vehicle))this.widget.scene.requestRender();
    };
    this.frame=requestAnimationFrame(step);
  }
  outline(){
    const C=this.C,model=this.model,scene=this.widget?.scene;
    if(!model||!scene?.context?.stencilBuffer)return;
    scene.msaaSamples=1;
    if(scene.postProcessStages?.fxaa)scene.postProcessStages.fxaa.enabled=true;
    model.silhouetteColor=C.Color.fromCssColorString(OUTLINE_CSS).withAlpha(OUTLINE_ALPHA);
    model.silhouetteSize=OUTLINE_PX;
    scene.requestRender();
  }
  // Following, the camera hangs on the vehicle: a drag turns it round the airframe and the
  // wheel brings it nearer or further, and where it was left is kept as the vehicle moves on.
  followPosition(previousCenter){
    if(this.view!=='follow')return super.followPosition(previousCenter);
    const C=this.C,camera=this.widget.scene.camera;
    const offset=C.Matrix4.equals(camera.transform,C.Matrix4.IDENTITY)
      ?C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(C.Transforms.eastNorthUpToFixedFrame(previousCenter),new C.Matrix4()),camera.positionWC,new C.Cartesian3())
      :C.Cartesian3.clone(camera.position,new C.Cartesian3());
    camera.lookAtTransform(C.Transforms.eastNorthUpToFixedFrame(this.center),offset);
  }
  recenter(){
    if(this.view!=='follow'||!this.center||!this.widget)return super.recenter();
    const C=this.C;
    this.widget.scene.camera.lookAt(this.center,new C.HeadingPitchRange(.6,-.5,this.range||50));
    this.widget.scene.requestRender();
  }
  setView(view){
    // Any other view lets go of the vehicle where the camera is.
    if(view!=='follow'&&this.widget)this.widget.scene.camera.lookAtTransform(this.C.Matrix4.IDENTITY);
    super.setView(view);
    this.limitZoom();
  }
  limitZoom(){
    const controller=this.widget?.scene?.screenSpaceCameraController;
    if(!controller)return;
    const radius=Number.isFinite(this.sourceRadius)&&this.sourceRadius>0?this.sourceRadius:null;
    const following=this.view==='follow'&&radius!==null;
    controller.minimumZoomDistance=following?radius*FOLLOW_NEAREST:.1;
    controller.maximumZoomDistance=following?radius*FOLLOW_FARTHEST:Number.POSITIVE_INFINITY;
  }
  async show(asset){
    const fresh=!(this.assetId===asset?.asset_id&&this.widget);
    await super.show(asset);
    if(!fresh||!this.widget)return;
    const C=this.C,widget=this.widget,scene=widget.scene,generation=this.generation;
    scene.skyAtmosphere=new C.SkyAtmosphere();
    scene.globe.showGroundAtmosphere=true;scene.globe.depthTestAgainstTerrain=true;
    scene.backgroundColor=C.Color.fromCssColorString('#9fc4e6');
    // The ground and what stands on it are those of the operations map, as much as this size shows.
    this.world=new WorldLayers(C,widget,{role:'monitor',page:{relief:()=>Boolean(this.terrain)}});
    if(this.base)this.dressGround(this.base);
    this.cleanups.push(scene.preRender.addEventListener(()=>this.world?.update(performance.now(),{photo:{camera:scene.camera}})));
    this.cancel=new AbortController();
    // Each layer arrives when it can; the map is usable without either.
    this.loadTerrain(C,{signal:this.cancel.signal}).then(provider=>{
      if(generation!==this.generation||!provider||!this.widget)return;
      scene.terrainProvider=provider;this.terrain=provider;this.onLayer('terrain',true);
      this.liftCity();this.applyPose();scene.requestRender();
    }).catch(()=>{if(generation===this.generation)this.onLayer('terrain',false);});
    this.loadBuildings(C,{scene}).then(tiles=>{
      if(generation!==this.generation||!this.widget){tiles.destroy?.();return;}
      // The tileset arrives hidden: on the main map a layer decides when to show it.
      tiles.show=true;this.buildings=scene.primitives.add(tiles);this.onLayer('buildings',true);
      this.liftCity();scene.requestRender();
    }).catch(()=>{if(generation===this.generation)this.onLayer('buildings',false);});
  }
  // The national photograph lies on the one of the whole earth, as on the operations map. Whichever comes first, the
  // photograph or this map's own layers, waits for the other.
  dressGround(layer){
    this.base=layer;
    this.world?.open({base:layer,photo:'vworld_satellite',overview:true});
  }
  // A vehicle that says how high it is above where it took off is drawn at that height. The
  // receiver's own figure is the height above the first fix it heard, which is the same
  // thing only when it was listening before take-off.
  update(snapshot,mountDegrees=0){
    const reported=snapshot?.vehicle?.navigation?.relative_altitude_m;
    super.update(Number.isFinite(reported)?{...snapshot,gps_height_above_start_m:reported}:snapshot,mountDegrees);
  }
  // The V-World city goes up by what the ground needs (vworldBuildingLift): the geoid on
  // bare earth, the usual correction on World Terrain. Measured where the vehicle started,
  // or the middle of the view before any fix.
  liftCity(){
    const tiles=this.buildings;
    if(!tiles||!this.widget)return;
    const at=this.origin??this.gpsState?.position??this.positionUnderView();
    if(!at)return;
    const metres=vworldBuildingLift(this.terrain,VWORLD_HEIGHT_OFFSET,at);
    if(liftBuildings(this.C,tiles,metres,{longitude:at.longitude,latitude:at.latitude}))this.widget.scene.requestRender();
  }
  positionUnderView(){
    const p=this.widget?.scene?.camera?.positionCartographic;
    return p?{longitude:p.longitude*180/Math.PI,latitude:p.latitude*180/Math.PI}:null;
  }
  // The ground under the first fix. The vehicle's heights are above that ground, so it does
  // not ride up and down the hills it passes over. The height is asked of the terrain data
  // itself, once per start: what the globe has drawn so far is a coarse mesh that can be
  // tens of kilometres out while tiles are still arriving.
  ground(){
    const state=this.gpsState,terrain=this.terrain;
    // Where this session was first seen; the trail it keeps is only the recent part of the way.
    if(state?.position&&this.origin?.session!==state.session){
      this.origin={session:state.session,...(state.track[0]??state.position)};
      this.liftCity();
    }
    const first=this.origin;
    if(!first||!terrain||!this.widget)return this.startGround;
    const key=`${first.session}|${first.longitude}|${first.latitude}`;
    if(key!==this.start){
      this.start=key;
      const C=this.C,generation=this.generation;
      Promise.resolve(this.sampleTerrain(terrain,[C.Cartographic.fromDegrees(first.longitude,first.latitude)])).then(([sample])=>{
        if(generation!==this.generation||key!==this.start||!Number.isFinite(sample?.height)||Math.abs(sample.height)>9000)return;
        this.startGround=sample.height;this.applyPose();
        if(this.view!=='free')this.recenter();
      }).catch(()=>{});
    }
    return this.startGround;
  }
  close(){
    this.world?.destroy();this.world=null;this.base=null;
    if(this.frame!==null)cancelAnimationFrame(this.frame);
    this.frame=null;this.last=null;this.rig?.detach();this.rig=null;
    this.cancel?.abort();this.cancel=null;this.buildings=null;this.terrain=null;this.start=null;this.origin=null;this.startGround=0;
    super.close();
  }
}
