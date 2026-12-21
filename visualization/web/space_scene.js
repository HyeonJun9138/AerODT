// The whole-Earth look of the satellite views: catalogue stars, the Earth in the
// colours of the current month, and the light, air, clouds and city lights over it
// (space_shading.js). Entered and left as a whole; everything it changes on the scene
// is put back on leave. The main map and every satellite page with a globe of its own
// (orbit_scene.js) dress their scene with this one class.
//
// Earth imagery is built by project_support/tools/visual_assets/build_space_assets.py
// and served at /space-assets. Blue Marble from NASA GIBS is the fallback. The stars
// come from the small catalogue served with the renderer.
//
// What the person chose (setView) is only how it is drawn: where the sun is taken
// from, clouds, city lights and how bright the stars are. The page keeps the choice
// and hands it to every view (user_application/web/domains/satellite/space_view.js).
//
// Presentation only: no twin state, clock or orbit is read or written here except the
// scene clock's date, which picks the month and places the clock's sun.
import {SpaceShading,SHADING_MIN_HEIGHT_M} from './space_shading.js';
import {StarField,loadStarCatalog} from './star_field.js';

export {loadStarCatalog};

export const SPACE_ASSET_ROOT='/space-assets/';
export const SPACE_LAYER_ROLE='space_day';
export const SPACE_MAX_ZOOM_DISTANCE_M=4e8;
// Layers that carry close-up detail (the world imagery and the national imagery over
// Korea). From orbit the monthly Earth is shown: the world imagery paints its oceans in
// light bathymetric blue that no camera in orbit sees. They come in only near the ground.
export const NEAR_LAYER_ROLES=new Set(['world_imagery','world_overview','vworld']);
export const NEAR_LAYER_HEIGHTS_M=Object.freeze([60000,250000]);
const NEUTRAL_LOOK=Object.freeze({brightness:1,contrast:1,saturation:1,gamma:1});
// Blue Marble is drawn a little richer than its file: the air over it greys it again.
const DAY_LOOK=Object.freeze({brightness:1,contrast:1.06,saturation:1.18,gamma:1});
const GIBS_BLUE_MARBLE='https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/BlueMarble_NextGeneration/default/500m/{gibsLevel}/{y}/{x}.jpeg';
const OCEAN='#02050f';

// How it is drawn. `sun`: 'clock' (the view's own time: now on the main map, the run's
// time on a run's page), 'manual' (overhead at longitude/latitude, degrees) or 'off' (no
// sun: every place lit from above, no night side). `stars` scales the sky exposure.
export const SPACE_VIEW_DEFAULTS=Object.freeze({sun:'clock',longitude:127,latitude:0,clouds:true,lights:true,stars:1});
export const SUN_MODES=Object.freeze(['clock','manual','off']);
export const STAR_GAIN_RANGE=Object.freeze([.4,2]);
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const finite=(value,fallback)=>Number.isFinite(Number(value))&&value!==null&&value!==''?Number(value):fallback;
export function normaliseSpaceView(view={}){
  const d=SPACE_VIEW_DEFAULTS;
  const longitude=((finite(view.longitude,d.longitude)+540)%360+360)%360-180;
  return {sun:SUN_MODES.includes(view.sun)?view.sun:d.sun,
    longitude:Math.round(longitude*10)/10,latitude:Math.round(clamp(finite(view.latitude,d.latitude),-90,90)*10)/10,
    clouds:view.clouds===undefined?d.clouds:Boolean(view.clouds),lights:view.lights===undefined?d.lights:Boolean(view.lights),
    stars:Math.round(clamp(finite(view.stars,d.stars),...STAR_GAIN_RANGE)*100)/100};
}

const RAD=Math.PI/180;
// A unit vector towards the sun when it stands overhead at a place (Earth-fixed), and back.
export function towardSubsolar(longitude,latitude){
  const lo=longitude*RAD,la=latitude*RAD;
  return {x:Math.cos(la)*Math.cos(lo),y:Math.cos(la)*Math.sin(lo),z:Math.sin(la)};
}
export function subsolarOf(direction){
  const length=Math.hypot(direction.x,direction.y,direction.z)||1;
  return {longitude:Math.atan2(direction.y,direction.x)/RAD,latitude:Math.asin(clamp(direction.z/length,-1,1))/RAD};
}
// Where the engine puts the sun at a time: its inertial position turned into the Earth's
// frame, as Scene does for its own lighting.
export function sunDirectionAt(C,time){
  const turn=C.Transforms.computeIcrfToFixedMatrix?.(time,new C.Matrix3())??C.Transforms.computeTemeToPseudoFixedMatrix(time,new C.Matrix3());
  const sun=C.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(time,new C.Cartesian3());
  C.Matrix3.multiplyByVector(turn,sun,sun);
  return C.Cartesian3.normalize(sun,sun);
}

const smooth=(low,high,value)=>{const t=Math.max(0,Math.min(1,(value-low)/(high-low)));return t*t*(3-2*t);};
export const nearLayerAlpha=height=>1-smooth(NEAR_LAYER_HEIGHTS_M[0],NEAR_LAYER_HEIGHTS_M[1],Number.isFinite(height)?height:Infinity);
export const monthOf=date=>String((date instanceof Date&&!Number.isNaN(date.getTime())?date:new Date()).getUTCMonth()+1).padStart(2,'0');
// The month to draw: this one if it was built, else the nearest built one around the year.
export function nearestMonth(available,month){
  const months=[...available].filter(m=>/^(0[1-9]|1[0-2])$/.test(m));
  if(!months.length)return null;
  if(months.includes(month))return month;
  const target=Number(month),gap=m=>{const d=Math.abs(Number(m)-target);return Math.min(d,12-d);};
  return months.sort((a,b)=>gap(a)-gap(b)||Number(a)-Number(b))[0];
}
export const spaceAssetUrl=path=>SPACE_ASSET_ROOT+String(path).replace(/^\/+/,'');
// A built file under the build it came from: a rebuild keeps the file names, and the
// manifest (never cached) carries the build time, so a browser asks for the new files.
export const builtAssetUrl=(manifest,path)=>spaceAssetUrl(path)+(manifest?.built?`?v=${encodeURIComponent(manifest.built)}`:'');

export async function loadSpaceManifest(fetchImpl=globalThis.fetch){
  try{
    const response=await fetchImpl(spaceAssetUrl('manifest.json'),{cache:'no-store'});
    if(!response.ok)return null;
    const manifest=await response.json();
    return manifest?.schema===1?manifest:null;
  }catch{return null;}
}

// The placed sun, drawn where the light comes from (the engine's own sun follows the
// clock). A disc with a soft warm glow.
const SUN_MARKER_PX=72;
const SUN_MARKER_DISTANCE_M=2e8;
function sunMarkerImage(document){
  const canvas=document?.createElement?.('canvas');
  if(!canvas)return null;
  canvas.width=canvas.height=SUN_MARKER_PX;
  const g=canvas.getContext?.('2d');if(!g)return null;
  const c=SUN_MARKER_PX/2,gradient=g.createRadialGradient(c,c,0,c,c,c);
  gradient.addColorStop(0,'rgba(255,255,252,1)');gradient.addColorStop(.12,'rgba(255,250,236,1)');
  gradient.addColorStop(.2,'rgba(255,226,170,.55)');gradient.addColorStop(.45,'rgba(255,196,120,.16)');
  gradient.addColorStop(1,'rgba(255,180,100,0)');
  g.fillStyle=gradient;g.fillRect(0,0,SUN_MARKER_PX,SUN_MARKER_PX);
  return canvas;
}

export class SpaceScene {
  // `restoreImagery(layer)` gives a ground layer back the look it has outside this one.
  constructor(C,viewer,{loadManifest=()=>loadSpaceManifest(),restoreImagery=()=>{},onWarning=()=>{},
    createShading=options=>new SpaceShading(C,options),loadStars=loadStarCatalog,starDistance,document=globalThis.document}={}){
    Object.assign(this,{C,viewer,scene:viewer.scene,loadManifest,restoreImagery,onWarning,createShading,loadStars,starDistance,document});
    this.active=false;this.tier='medium';this.saved=null;this.nearLayers=new Map();
    this.layer=null;this.layerMonth=null;this.shading=null;this.sky=null;this.starsReady=null;this.lowered=false;
    this.view={...SPACE_VIEW_DEFAULTS};this.marker=null;
    // Asked for on the first entry, not at construction: no request before the view is chosen.
    this.manifest=undefined;this.manifestReady=null;
  }
  requestManifest(){
    return this.manifestReady??=Promise.resolve().then(this.loadManifest)
      .then(manifest=>{this.manifest=manifest??null;},()=>{this.manifest=null;})
      .then(()=>{if(this.active)this.dress();});
  }
  get cameraHeight(){return this.scene.camera?.positionCartographic?.height;}
  render(){this.scene.requestRender?.();}
  month(){
    const time=this.viewer.clock?.currentTime;
    return monthOf(time&&this.C.JulianDate?.toDate?this.C.JulianDate.toDate(time):new Date());
  }
  enter({tier='medium'}={}){
    this.tier=tier;
    if(this.active){this.shading?.setQuality(tier);return;}
    const {scene}=this,globe=scene.globe,controller=scene.screenSpaceCameraController;
    this.saved={skyBox:scene.skyBox,background:scene.backgroundColor,sun:scene.sun?.show,moon:scene.moon?.show,light:scene.light,
      skyAtmosphere:scene.skyAtmosphere?.show,lighting:globe?.enableLighting,dynamic:globe?.dynamicAtmosphereLighting,
      fromSun:globe?.dynamicAtmosphereLightingFromSun,groundAtmosphere:globe?.showGroundAtmosphere,baseColor:globe?.baseColor,
      fade:globe?[globe.lightingFadeOutDistance,globe.lightingFadeInDistance,globe.nightFadeOutDistance,globe.nightFadeInDistance]:null,
      maximumZoomDistance:controller?.maximumZoomDistance};
    this.active=true;this.lowered=false;
    if(controller)controller.maximumZoomDistance=SPACE_MAX_ZOOM_DISTANCE_M;
    this.sky??=new StarField(this.C,{brightness:()=>this.view.stars,distance:this.starDistance});
    scene.skyBox=this.sky;
    this.prepareStars();
    this.applySpaceSettings();
    if(scene.moon)scene.moon.show=true;
    this.shading=this.createShading({quality:tier,credits:[],onLoad:()=>this.render(),
      onError:error=>this.onWarning(`우주 배경 일부 불러오기 실패: ${error.message}`)});
    scene.primitives?.add?.(this.shading);
    this.removeTick=scene.preRender?.addEventListener?.(()=>this.tick());
    this.applyView();
    if(this.manifest!==undefined)this.dress();else void this.requestManifest();
    this.tick();
    this.render();
  }
  prepareStars(){
    if(this.starsReady)return;
    const sky=this.sky;
    this.starsReady=Promise.resolve().then(()=>this.loadStars()).then(catalog=>{
      if(this.sky!==sky)return;
      sky.setCatalog(catalog);
      if(this.active)this.render();
    }).catch(error=>{
      if(this.sky!==sky)return;
      this.starsReady=null;
      if(this.active)this.onWarning(`별 목록 불러오기 실패: ${error.message}`);
    });
  }
  // How it is drawn (SPACE_VIEW_DEFAULTS). Kept between visits; applied at once while shown.
  setView(view={}){
    const previous=this.view;
    this.view=normaliseSpaceView({...previous,...view});
    if(!this.active)return;
    // A star-brightness drag only changes the sky shader's exposure.
    if(Object.keys(this.view).some(key=>key!=='stars'&&this.view[key]!==previous[key]))this.applyView();
    this.render();
  }
  sunDirection(){
    return this.view.sun==='manual'?towardSubsolar(this.view.longitude,this.view.latitude):null;
  }
  applyView(){
    const {C,scene}=this,view=this.view,direction=this.sunDirection();
    this.shading?.setSun(view.sun==='off'?{mode:'overhead'}:direction?{mode:'direction',direction}:{mode:'clock'});
    if(this.shading){this.shading.look.clouds=view.clouds;this.shading.look.lights=view.lights;}
    // The engine's sun is the clock's; a placed sun is drawn by the marker instead.
    if(scene.sun)scene.sun.show=view.sun==='clock';
    // Models, and the globe when the view comes down to the ground, take the same light.
    if(direction&&C.DirectionalLight){
      scene.light=new C.DirectionalLight({direction:new C.Cartesian3(-direction.x,-direction.y,-direction.z)});
    }else if(this.saved&&'light' in this.saved&&scene.light!==this.saved.light)scene.light=this.saved.light;
    if(this.lowered)this.applyLowSettings();
    this.placeMarker();
  }
  // Settings of the far view: an unlit globe the shading lights, our own air and sky.
  applySpaceSettings(){
    const {C,scene}=this,globe=scene.globe;
    if(globe){
      globe.enableLighting=false;globe.dynamicAtmosphereLighting=false;globe.showGroundAtmosphere=false;
      globe.baseColor=C.Color.fromCssColorString(OCEAN);
    }
    if(scene.skyAtmosphere)scene.skyAtmosphere.show=false;
    scene.backgroundColor=C.Color.BLACK?.clone?.()??C.Color.fromCssColorString('#000000');
    if(this.shading)this.shading.show=true;
  }
  // Below the shell's lowest height the engine's own sky and lighting take over, lit by
  // the same sun: the clock's, the placed one (scene.light), or none.
  applyLowSettings(){
    const globe=this.scene.globe,sun=this.view.sun;
    if(globe){
      globe.enableLighting=sun!=='off';globe.dynamicAtmosphereLighting=sun!=='off';globe.dynamicAtmosphereLightingFromSun=sun==='clock';
      globe.showGroundAtmosphere=true;
      globe.lightingFadeOutDistance=1;globe.lightingFadeInDistance=2;globe.nightFadeOutDistance=1;globe.nightFadeInDistance=2;
    }
    if(this.scene.skyAtmosphere)this.scene.skyAtmosphere.show=true;
    if(this.shading)this.shading.show=false;
  }
  // The parts that depend on what this machine has built.
  dress(){
    if(!this.active)return;
    const manifest=this.manifest,C=this.C;
    this.updateDayLayer();
    if(this.shading){
      const month=nearestMonth(Object.keys(manifest?.day?.months??{}),this.month());
      this.shading.setImages({lights:manifest?.lights?.image&&builtAssetUrl(manifest,manifest.lights.image),
        clouds:manifest?.clouds?.image&&builtAssetUrl(manifest,manifest.clouds.image),
        water:month&&manifest.day.months[month]?.water&&builtAssetUrl(manifest,manifest.day.months[month].water)});
      this.shading.credits=[manifest?.lights?.credit,manifest?.clouds?.credit].filter(Boolean).map(text=>new C.Credit(text));
    }
    this.render();
  }
  dayProvider(month){
    const C=this.C,day=this.manifest?.day;
    if(month&&day?.months?.[month]?.tiles){
      return new C.UrlTemplateImageryProvider({url:builtAssetUrl(this.manifest,day.months[month].tiles),
        tilingScheme:new C.GeographicTilingScheme({numberOfLevelZeroTilesX:day.root?.[0]??2,numberOfLevelZeroTilesY:day.root?.[1]??1}),
        tileWidth:day.tile??512,tileHeight:day.tile??512,maximumLevel:(day.levels??5)-1,credit:day.credit});
    }
    // GIBS EPSG:4326 doubles cleanly only from its 10x5 level.
    return new C.UrlTemplateImageryProvider({url:GIBS_BLUE_MARBLE,
      tilingScheme:new C.GeographicTilingScheme({numberOfLevelZeroTilesX:10,numberOfLevelZeroTilesY:5}),
      tileWidth:512,tileHeight:512,maximumLevel:5,customTags:{gibsLevel:(_provider,_x,_y,level)=>level+3},
      credit:'NASA Earth Observatory, Blue Marble: Next Generation (NASA EOSDIS GIBS)'});
  }
  updateDayLayer(){
    if(!this.active||this.manifest===undefined)return;
    const month=nearestMonth(Object.keys(this.manifest?.day?.months??{}),this.month())??'gibs';
    if(this.layer&&this.layerMonth===month)return;
    const layers=this.scene.globe?.imageryLayers;if(!layers)return;
    let layer;
    try{layer=new this.C.ImageryLayer(this.dayProvider(month==='gibs'?null:month));}
    catch(error){this.onWarning(`지구 영상 준비 실패: ${error.message}`);return;}
    layer.aerodtRole=SPACE_LAYER_ROLE;Object.assign(layer,DAY_LOOK);
    layers.add(layer,0);
    if(this.layer)layers.remove(this.layer,true);
    this.layer=layer;this.layerMonth=month;
  }
  // The placed sun is drawn at the light's direction, a long way off, seen from the camera.
  placeMarker(){
    const C=this.C,show=this.active&&this.view.sun==='manual';
    if(!show){if(this.marker)this.marker.collection.show=false;return;}
    if(!this.marker&&C.BillboardCollection){
      const image=sunMarkerImage(this.document);
      if(!image)return;
      const collection=this.scene.primitives?.add?.(new C.BillboardCollection());
      if(!collection)return;
      this.marker={collection,billboard:collection.add({image,width:SUN_MARKER_PX,height:SUN_MARKER_PX,position:new C.Cartesian3()})};
    }
    if(!this.marker)return;
    this.marker.collection.show=true;
    const camera=this.scene.camera?.positionWC,d=this.sunDirection();
    if(camera&&d)this.marker.billboard.position=new C.Cartesian3(camera.x+d.x*SUN_MARKER_DISTANCE_M,camera.y+d.y*SUN_MARKER_DISTANCE_M,camera.z+d.z*SUN_MARKER_DISTANCE_M);
  }
  // Where the sun stands overhead now: the placed point, or the clock's sun.
  subsolar(){
    if(this.view.sun==='manual')return {longitude:this.view.longitude,latitude:this.view.latitude};
    try{
      const time=this.viewer.clock?.currentTime;
      return time?subsolarOf(sunDirectionAt(this.C,time)):null;
    }catch{return null;}
  }
  // The ground at the middle of the view, or under the camera when the middle is sky.
  viewCenter(){
    const {C,scene}=this,canvas=scene.canvas,camera=scene.camera;
    try{
      let point=camera?.positionWC;
      if(canvas&&camera?.getPickRay){
        const ray=camera.getPickRay(new C.Cartesian2(canvas.clientWidth/2,canvas.clientHeight/2));
        const hit=ray&&C.IntersectionTests.rayEllipsoid(ray,C.Ellipsoid.WGS84);
        if(hit)point=C.Ray.getPoint(ray,hit.start);
      }
      const place=point&&C.Cartographic.fromCartesian(point);
      return place?{longitude:place.longitude/RAD,latitude:place.latitude/RAD}:null;
    }catch{return null;}
  }
  tick(){
    if(!this.active)return;
    const height=this.cameraHeight,layers=this.scene.globe?.imageryLayers;
    // Close-up layers fade in as the camera comes down; their own look is kept aside.
    const alpha=nearLayerAlpha(height);
    for(let i=0;i<(layers?.length??0);i++){
      const layer=layers.get(i);
      if(!NEAR_LAYER_ROLES.has(layer.aerodtRole))continue;
      if(!this.nearLayers.has(layer))this.nearLayers.set(layer,{alpha:layer.alpha,show:layer.show});
      Object.assign(layer,NEUTRAL_LOOK);
      if(layer.alpha!==alpha)layer.alpha=alpha;
      const show=alpha>.005;if(layer.show!==show)layer.show=show;
    }
    const low=Number.isFinite(height)&&height<(this.lowered?SHADING_MIN_HEIGHT_M*1.3:SHADING_MIN_HEIGHT_M);
    if(low!==this.lowered){this.lowered=low;if(low)this.applyLowSettings();else this.applySpaceSettings();}
    if(this.layer&&this.manifest!==undefined)this.updateDayLayer();
    if(this.view.sun==='manual')this.placeMarker();
  }
  leave(){
    if(!this.active)return;
    this.active=false;
    const {scene}=this,globe=scene.globe,saved=this.saved??{};
    this.removeTick?.();this.removeTick=null;
    if(this.shading){scene.primitives?.remove?.(this.shading);if(!this.shading.isDestroyed?.())this.shading.destroy?.();this.shading=null;}
    if(this.marker){scene.primitives?.remove?.(this.marker.collection);this.marker=null;}
    if(this.layer){globe?.imageryLayers?.remove(this.layer,true);this.layer=null;this.layerMonth=null;}
    for(const [layer,look] of this.nearLayers){
      if(layer.isDestroyed?.())continue;
      layer.alpha=look.alpha;layer.show=look.show;this.restoreImagery(layer);
    }
    this.nearLayers.clear();
    scene.skyBox=saved.skyBox;
    if(saved.maximumZoomDistance!==undefined)scene.screenSpaceCameraController.maximumZoomDistance=saved.maximumZoomDistance;
    if(saved.background)scene.backgroundColor=saved.background;
    if(scene.sun&&saved.sun!==undefined)scene.sun.show=saved.sun;
    if(scene.moon&&saved.moon!==undefined)scene.moon.show=saved.moon;
    if('light' in saved&&scene.light!==saved.light)scene.light=saved.light;
    if(scene.skyAtmosphere&&saved.skyAtmosphere!==undefined)scene.skyAtmosphere.show=saved.skyAtmosphere;
    if(globe){
      if(saved.lighting!==undefined)globe.enableLighting=saved.lighting;
      if(saved.dynamic!==undefined)globe.dynamicAtmosphereLighting=saved.dynamic;
      if(saved.fromSun!==undefined)globe.dynamicAtmosphereLightingFromSun=saved.fromSun;
      if(saved.groundAtmosphere!==undefined)globe.showGroundAtmosphere=saved.groundAtmosphere;
      if(saved.baseColor)globe.baseColor=saved.baseColor;
      if(saved.fade)[globe.lightingFadeOutDistance,globe.lightingFadeInDistance,globe.nightFadeOutDistance,globe.nightFadeInDistance]=saved.fade;
    }
    this.saved=null;this.lowered=false;
    this.render();
  }
  destroy(){
    this.leave();
    this.sky?.destroy();
    this.sky=null;this.starsReady=null;
  }
}
