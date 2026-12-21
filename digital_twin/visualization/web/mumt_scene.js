// The MUMT pages' map: the ground of Korea under a mission, with whatever the page hands it
// drawn on that ground. Esri's World Imagery on the bare-earth ground (FABDEM) where the server
// keeps it, as on the vehicle monitoring map.
// It holds no mission state: a page gives it features and is told where the pointer is.
//
// A feature: {kind, type: 'point'|'line'|'polygon', points: [[lon, lat], ...], label?, color?,
// fill?, width?, dashed?}. Polygons and lines lie on the ground; points and labels stay on top.
import {createProvider} from './vworld_imagery.js';
import {loadMonitorTerrain} from './twinning_monitor_map.js';
import {releaseWidgetContext} from './webgl_release.js';
import {SceneAtmosphere} from './atmosphere_pass.js';
import {DEFAULT_SCENE_LOOK,SCENE_STYLES,SCENE_TIMES,SCENE_WEATHER,sceneLook} from './scene_look.js';
import {terrainWorkQueue} from './terrain_work_yield.js';
import {PERFORMANCE_PRESETS} from './performance_profile.js';
import {paceWidget} from './frame_pace.js';

// The sky, the light and the air: the UAM map's look (scene_look.js, atmosphere_pass.js), so a
// page can offer the same choice (scene_look_settings.js) and draw it the same way.
export const SCENE_LOOK=Object.freeze({choices:{style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER},
  normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});

const WORLD_IMAGERY='https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
// How the ground streams in when the view jumps to another aircraft. The engine keeps 100 tiles once
// they leave the view, so going back fetched the same ground again; the UAM map's balanced profile
// keeps 768. The bare-earth tiles are blended on the main thread a slice at a time, and the shared
// queue's one slice a paint held a jump to new ground for about 8 s: this map's queue blends tiles as
// they arrive, up to GROUND_WORK_MS in each 16 ms (measured 2026-11-20 on FighterSim: new ground
// 8.2 s to about 3 s, the next aircraft 4.4 s to 1.3 s, going back 8 s to 1.5 s; ADR 0115).
export const GROUND_CACHE_TILES=PERFORMANCE_PRESETS.balanced.terrainCache;
export const GROUND_WORK_MS=4;
const groundWork=terrainWorkQueue({budgetMs:GROUND_WORK_MS});
// The colours DSS_KU's planning map used, so a plan looks the same on both.
export const KIND_COLORS=Object.freeze({
  takeover:'#44d3ff',handover:'#79e184',rtb:'#f2d55c',flight:'#34d5df',prohibited:'#ff6961',
  mission_area:'#f2d55c',mission_line:'#f2d55c',mission_vertex:'#f2d55c',target:'#ff4d4d',active:'#ffffff',
  width:'#bffff2',region:'#f2d55c',label:'#e8f0ed',
});
const FILL_ALPHA=Object.freeze({flight:.18,prohibited:.28,mission_area:.22,mission_line_area:.14,active:.16,width:.28});

export class MumtScene{
  constructor(C,container,{creditContainer,onStatus=()=>{},loadTerrain=loadMonitorTerrain}={}){
    Object.assign(this,{C,container,creditContainer,onStatus,loadTerrain});
    this.viewer=null;this.handlers={};this.cleanups=[];this.closed=false;
  }
  async open(view){
    const C=this.C;
    const viewer=this.viewer=new C.Viewer(this.container,{baseLayer:false,baseLayerPicker:false,geocoder:false,homeButton:false,
      sceneModePicker:false,navigationHelpButton:false,animation:false,timeline:false,fullscreenButton:false,infoBox:false,
      selectionIndicator:false,scene3DOnly:true,requestRenderMode:true,maximumRenderTimeChange:Infinity,
      terrainProvider:new C.EllipsoidTerrainProvider(),creditContainer:this.creditContainer,shouldAnimate:false});
    paceWidget(viewer);
    const scene=viewer.scene;
    scene.globe.depthTestAgainstTerrain=false;scene.globe.enableLighting=false;
    scene.globe.tileCacheSize=GROUND_CACHE_TILES;
    scene.screenSpaceCameraController.enableLook=false;
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    this.cleanups.push(scene.renderError.addEventListener(()=>this.onStatus('error')));
    this.atmosphere=new SceneAtmosphere(C,scene);
    this.cleanups.push(()=>this.atmosphere?.destroy());
    this.plan=new C.CustomDataSource('mumt-plan');this.overlay=new C.CustomDataSource('mumt-overlay');
    await viewer.dataSources.add(this.plan);await viewer.dataSources.add(this.overlay);
    if(view)this.look(view);
    // One picture of the ground (2026-11-20 user choice). V-World's satellite layer used to lie over Korea,
    // but it is a mosaic of captures by region with hard seams (around the DMZ most of all) and it doubled
    // the imagery requests. It stays as the stand-in for when World Imagery cannot be reached.
    const imagery=C.ArcGisMapServerImageryProvider.fromUrl(WORLD_IMAGERY).then(provider=>{
      if(this.closed)return;
      viewer.imageryLayers.addImageryProvider(provider,0);
      scene.requestRender();
    }).catch(()=>{if(!this.closed){viewer.imageryLayers.addImageryProvider(createProvider(C,'Satellite','jpeg'));this.onStatus('imagery_error');}});
    const ground=this.loadTerrain(C,{yieldWork:groundWork}).then(terrain=>{if(terrain&&!this.closed){scene.terrainProvider=terrain;scene.requestRender();}}).catch(()=>{});
    // What a drawn view waits for first (whenDrawn): the imagery added and the ground model in, or given up on.
    this.sources=Promise.all([imagery,ground]);
    this.listen();
    const resize=new ResizeObserver(()=>{viewer.resize();scene.requestRender();});resize.observe(this.container);
    this.cleanups.push(()=>resize.disconnect());
    this.onStatus('ready');
    return this;
  }
  // ---- the pointer: handed to the page as {latitude, longitude} plus the screen point
  on(event,handler){this.handlers[event]=handler;return this;}
  listen(){
    const C=this.C,handler=new C.ScreenSpaceEventHandler(this.viewer.scene.canvas);
    const send=(event,position)=>{const fn=this.handlers[event];if(fn)fn(this.toGround(position),{x:position.x,y:position.y});};
    handler.setInputAction(e=>send('click',e.position),C.ScreenSpaceEventType.LEFT_CLICK);
    handler.setInputAction(e=>send('rightclick',e.position),C.ScreenSpaceEventType.RIGHT_CLICK);
    handler.setInputAction(e=>send('down',e.position),C.ScreenSpaceEventType.LEFT_DOWN);
    handler.setInputAction(e=>send('up',e.position),C.ScreenSpaceEventType.LEFT_UP);
    handler.setInputAction(e=>send('move',e.endPosition),C.ScreenSpaceEventType.MOUSE_MOVE);
    const leave=()=>this.handlers.leave?.();
    this.viewer.scene.canvas.addEventListener('mouseleave',leave);
    const menu=event=>event.preventDefault();this.viewer.scene.canvas.addEventListener('contextmenu',menu);
    this.cleanups.push(()=>{handler.destroy();this.viewer?.scene?.canvas?.removeEventListener('mouseleave',leave);
      this.viewer?.scene?.canvas?.removeEventListener('contextmenu',menu);});
  }
  toGround(position){
    const C=this.C,scene=this.viewer?.scene;
    if(!scene||!position)return null;
    const ray=scene.camera.getPickRay(position);
    const cartesian=(ray&&scene.globe.pick(ray,scene))||scene.camera.pickEllipsoid(position,scene.globe.ellipsoid);
    if(!cartesian)return null;
    const c=C.Cartographic.fromCartesian(cartesian);
    return {latitude:C.Math.toDegrees(c.latitude),longitude:C.Math.toDegrees(c.longitude)};
  }
  toScreen(point){
    const C=this.C,scene=this.viewer?.scene;
    if(!scene||!point)return null;
    const cartographic=C.Cartographic.fromDegrees(Number(point.longitude),Number(point.latitude));
    const height=scene.globe.getHeight(cartographic)??0;
    const project=C.SceneTransforms.worldToWindowCoordinates??C.SceneTransforms.wgs84ToWindowCoordinates;
    const window=project(scene,C.Cartesian3.fromDegrees(Number(point.longitude),Number(point.latitude),height));
    return window?{x:window.x,y:window.y}:null;
  }
  // {style, time, weather, quality} as scene_look.js reads it; `tier` settles a quality of 'auto'.
  setLook(look,tier='medium'){
    if(!this.viewer||!this.atmosphere)return;
    this.atmosphere.apply(look,tier);
    if(!this.atmosphere.active)this.viewer.scene.globe.enableLighting=false;
    this.viewer.scene.requestRender();
  }
  // Whether the view in front of the camera is drawn: the imagery and the ground model in (or
  // given up on), then every tile the view needs loaded, and still so `settleMs` later. True then;
  // false after `timeoutMs` or once closed, so a page never waits on a slow source for good.
  // `onProgress(tiles)` hears how many tiles are still to come. Frames are asked for while it
  // waits: in request-render mode nothing loads unless something draws.
  whenDrawn({timeoutMs=12000,settleMs=400,onProgress=null}={}){
    const viewer=this.viewer;
    if(!viewer||this.closed)return Promise.resolve(false);
    const scene=viewer.scene,globe=scene.globe,started=performance.now();
    const unhear=onProgress?globe.tileLoadProgressEvent.addEventListener(count=>onProgress(count)):()=>{};
    return new Promise(resolve=>{
      let sourcesIn=false,calmSince=null,timer=null,done=false;
      const finish=value=>{if(done)return;done=true;clearTimeout(timer);unhear();resolve(value);};
      Promise.resolve(this.sources).catch(()=>{}).then(()=>{sourcesIn=true;});
      const check=()=>{
        if(this.closed||this.viewer!==viewer){finish(false);return;}
        const now=performance.now();
        if(now-started>timeoutMs){finish(false);return;}
        scene.requestRender();
        if(sourcesIn&&globe.tilesLoaded){calmSince??=now;if(now-calmSince>=settleMs){finish(true);return;}}
        else calmSince=null;
        timer=setTimeout(check,100);
      };
      check();
    });
  }
  // Camera drags stay off while a width is dragged out from a line.
  setNavigation(enabled){
    const controller=this.viewer?.scene?.screenSpaceCameraController;
    if(controller)controller.enableInputs=Boolean(enabled);
  }
  look({latitude,longitude,height=42000}){
    const C=this.C;
    this.viewer?.camera.setView({destination:C.Cartesian3.fromDegrees(longitude,latitude,height),
      orientation:{heading:0,pitch:-C.Math.PI_OVER_TWO,roll:0}});
    this.viewer?.scene.requestRender();
  }
  fit(points,{duration=.6}={}){
    const C=this.C,good=(points??[]).filter(p=>Number.isFinite(Number(p?.latitude))&&Number.isFinite(Number(p?.longitude)));
    if(!this.viewer||!good.length)return false;
    if(good.length===1){this.look({latitude:Number(good[0].latitude),longitude:Number(good[0].longitude),height:12000});return true;}
    const lats=good.map(p=>Number(p.latitude)),lons=good.map(p=>Number(p.longitude));
    const pad=(max,min)=>Math.max((max-min)*.12,.004);
    const south=Math.min(...lats),north=Math.max(...lats),west=Math.min(...lons),east=Math.max(...lons);
    this.viewer.camera.flyTo({destination:C.Rectangle.fromDegrees(west-pad(east,west),south-pad(north,south),east+pad(east,west),north+pad(north,south)),
      orientation:{heading:0,pitch:-C.Math.PI_OVER_TWO,roll:0},duration});
    return true;
  }
  // ---- drawing
  color(css,alpha=1){return this.C.Color.fromCssColorString(css).withAlpha(alpha);}
  entity(source,feature){
    const C=this.C,css=feature.color??KIND_COLORS[feature.kind]??KIND_COLORS.label;
    const positions=feature.points.map(([lon,lat])=>C.Cartesian3.fromDegrees(lon,lat));
    if(feature.type==='polygon'){
      if(positions.length<3)return;
      const fill=feature.fill??FILL_ALPHA[feature.kind]??.2;
      source.entities.add({polygon:{hierarchy:new C.PolygonHierarchy(positions),material:this.color(feature.fillColor??css,fill),
        classificationType:C.ClassificationType.TERRAIN}});
      source.entities.add({polyline:{positions:[...positions,positions[0]],clampToGround:true,width:feature.width??2,
        material:feature.dashed?new C.PolylineDashMaterialProperty({color:this.color(css),dashLength:12}):this.color(css)}});
    }else if(feature.type==='line'){
      if(positions.length<2)return;
      source.entities.add({polyline:{positions,clampToGround:true,width:feature.width??3,
        material:feature.dashed?new C.PolylineDashMaterialProperty({color:this.color(css),dashLength:10}):this.color(css)}});
    }else{
      source.entities.add({position:positions[0],
        point:feature.hidden?undefined:{pixelSize:feature.size??(feature.kind==='active'?9:feature.kind==='target'?10:8),color:this.color(css),
          outlineColor:this.color('#0e1414'),outlineWidth:1.5,heightReference:C.HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:Number.POSITIVE_INFINITY},
        label:feature.label?{text:feature.label,font:'600 11px "Segoe UI","Malgun Gothic",sans-serif',fillColor:this.color(feature.labelColor??css),
          outlineColor:this.color('#0d1312',.92),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset:new C.Cartesian2(0,feature.hidden?0:14),verticalOrigin:feature.hidden?C.VerticalOrigin.CENTER:C.VerticalOrigin.TOP,
          heightReference:C.HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:Number.POSITIVE_INFINITY}:undefined});
    }
  }
  // A corridor being dragged out from a line: one live shape that follows the pointer every
  // frame, instead of a new ground shape per movement (those are built asynchronously).
  setPreview(ring,line){
    const C=this.C,viewer=this.viewer;
    if(!viewer)return;
    this.preview={ring:ring?.length>=3?ring.map(([lon,lat])=>C.Cartesian3.fromDegrees(lon,lat)):null,
      line:line?.length>=2?line.map(([lon,lat])=>C.Cartesian3.fromDegrees(lon,lat)):null};
    if(!this.previewEntities){
      const ringOf=()=>this.preview?.ring?new C.PolygonHierarchy(this.preview.ring):new C.PolygonHierarchy([]);
      this.previewEntities=[
        this.overlay.entities.add({polygon:{hierarchy:new C.CallbackProperty(ringOf,false),material:this.color('#58d6c6',.3),
          classificationType:C.ClassificationType.TERRAIN},show:false}),
        this.overlay.entities.add({polyline:{positions:new C.CallbackProperty(()=>this.preview?.ring?[...this.preview.ring,this.preview.ring[0]]:[],false),
          clampToGround:true,width:2,material:this.color('#bffff2')},show:false}),
        this.overlay.entities.add({polyline:{positions:new C.CallbackProperty(()=>this.preview?.line??[],false),clampToGround:true,width:2,
          material:new C.PolylineDashMaterialProperty({color:this.color('#ffffff'),dashLength:10})},show:false}),
      ];
    }
    const [fill,edge,center]=this.previewEntities;
    fill.show=edge.show=Boolean(this.preview.ring);center.show=Boolean(this.preview.line);
    viewer.scene.requestRender();
  }
  draw(features,source='plan'){
    const target=source==='overlay'?this.overlay:this.plan;
    if(!target)return;
    target.entities.suspendEvents();target.entities.removeAll();
    for(const feature of features??[])this.entity(target,feature);
    target.entities.resumeEvents();this.viewer.scene.requestRender();
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    for(const cleanup of this.cleanups.splice(0))try{cleanup();}catch{}
    const viewer=this.viewer;this.viewer=null;
    if(viewer&&!viewer.isDestroyed()){releaseWidgetContext(viewer.cesiumWidget);viewer.destroy();}
  }
}
