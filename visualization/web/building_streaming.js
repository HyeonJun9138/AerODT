// Distance is independent of detail. A city overview must not disappear just
// because the operator chose a small texture budget.
import {hybridShaderUniforms,HYBRID_MASK_GLSL} from './hybrid_buildings.js';
import {facadeQuery,facadeTextureCodec} from './vworld_compressed_textures.js';
import {VWORLD_DETAIL_SHAPE,VWORLD_BALANCED_DETAIL} from './height_aware_detail.js';
import {groundHazeReach} from './scene_look.js';
import {installFarBuildingRing} from './far_building_ring.js';
import {takeDocumentTurns} from './document_turns.js';
import {tendCityRequests} from './city_requests.js';
import {KeptCity,pictureBytes,unloadInTurns} from './kept_city.js';
import {beginBuildingArrivals} from './building_arrival.js';
import {cityEye,FACADE_LIGHTS} from './night_facades.js';
import {TOWER_CUT} from './skyline_shader.js';
import {geoidHeight} from './local_terrain_provider.js';
import {handheld,HANDHELD} from './memory_class.js';
// Settled once for the visit. A handheld page (a phone or tablet browser, which closes a page that keeps a
// desktop's city) keeps a small budget of building tiles, asks for them coarser and draws them less far.
const HAND=handheld()?HANDHELD:null;
// A computer with less than 8 GB has no room to keep more than a flight needs. A browser says how much there is only to
// a page opened by https or on the computer itself. Everybody else on the network opens the map by http: there a
// computer of four processors or fewer is taken for a small one.
export function littleMemory(view=globalThis){
  const {deviceMemory,hardwareConcurrency}=view.navigator??{};
  return (deviceMemory??(view.isSecureContext===false&&hardwareConcurrency<=4?4:8))<8;
}
const LITTLE_MEMORY=littleMemory();
const MIB=1024*1024;
export const BUILDING_PROFILES={compact:{error:16,cache:96,cells:32},balanced:{error:10,cache:192,cells:48},wide:{error:8,cache:256,cells:64}};
export const BUILDING_DISTANCES={near:8000,city:20000,metro:40000};
export const BUILDING_NEAR_HEIGHT=100000,BUILDING_FAR_HEIGHT=120000;
export const BUILDING_COLOURS=[[150,'#b7c0c9'],[80,'#a5b1bd'],[30,'#929fac'],[0,'#81909f']];
export const DEFAULT_OPACITY=.9;
// The fewest pixels the tallest thing in a far building tile may cover and still be drawn (far_building_ring.js
// "too small to show"): a 30 m block is dropped beyond about 9 km on a 900-pixel-high view, a tile of 200 m towers
// beyond about 60 km, which is past every range the buildings are drawn to.
export const SMALL_PIXELS=2.5;
export function profileFor(name){return BUILDING_PROFILES[name]??BUILDING_PROFILES.balanced;}
// Photo tiles get four times the plain budget (balanced: 768 MB): the wider,
// sharper preset keeps ~520 MB resident around a cockpit, and a full cache
// makes Cesium coarsen the whole view by itself.
export function buildingCacheBytes(quality,textured=false,hand=HAND){
  const bytes=profileFor(quality).cache*(textured?4:1)*MIB;
  return hand?Math.min(bytes,hand.buildingMB*MIB):bytes;
}
// How far past the cache a view may load while it settles.
export function buildingOverflowBytes(textured=false,hand=HAND){
  return hand?hand.buildingOverflowMB*MIB:(textured?128:64)*MIB;
}
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
export function buildingRange(distance='auto',height=0,hand=HAND){
  const range=BUILDING_DISTANCES[distance]??clamp(8000+Math.max(0,Number.isFinite(height)?height:0)*1.6,8000,40000);
  return hand?range*(hand.mapBuildingRangeShare??hand.buildingRangeShare):range;
}
// Beyond the photo circle the relay has a stand-in for every coarsest mesh tile (one
// draw of plain prisms, tens of kilobytes: communication/external/vworld_far.py), so
// the city can go on past the circle instead of stopping at it. How far: this many
// times the circle, which grows with height as the circle does; never past where the
// haze has taken the ground from this height when the scene has an atmosphere
// (scene_look.js), the ceiling, or a distance the operator chose; never inside the
// circle. A stand-in costs about 13 microseconds of main thread a frame (RTX 4090,
// 2026-11-19: a low riverside view, 4.7 km circle, 11.5 ms without the ring, 12.2 ms
// with it out to 8 km and 18.1 ms out to the haze at 20 km), so near the ground,
// where the circle is small and frames are short, the ring is kept in proportion.
export const FAR_RANGE_CEILING=30000,FAR_RANGE_SHARE=3;
export function farBuildingRange(range,{visibility,height=0,limit=FAR_RANGE_CEILING}={}){
  const haze=Number.isFinite(visibility)&&visibility>0?groundHazeReach(visibility,height,.9):Infinity;
  return Math.max(range,Math.min(range*FAR_RANGE_SHARE,haze,FAR_RANGE_CEILING,Number.isFinite(limit)?limit:FAR_RANGE_CEILING));
}
export function buildingAltitudeFade(height){
  const t=clamp((height-70000)/50000,0,1);return 1-t*t*(3-2*t);
}
// A bounded ground focus, NOT the centre of computeViewRectangle (which can
// extend hundreds of kilometres toward the horizon). The centre/lower-screen
// ground hits are preferred; heading/pitch is a deterministic fallback while
// terrain or canvas sizes are not ready. Never pick building rooftops.
export function buildingGroundFocus({longitude,latitude,height=0,pitch=-Math.PI/2,heading=0,focusFraction=.8},range,sample=null){
  const cos=Math.max(.2,Math.cos(latitude*Math.PI/180));
  let east=0,north=0;
  if(sample&&Number.isFinite(sample.longitude)&&Number.isFinite(sample.latitude)){
    east=(sample.longitude-longitude)*111320*cos;north=(sample.latitude-latitude)*111320;
  }else if(pitch<0){
    const forward=Math.max(0,height)/Math.max(.035,Math.tan(-pitch));
    east=Math.sin(heading)*forward;north=Math.cos(heading)*forward;
  }
  // Keep the foreground inside the same region as the distant visual focus.
  const scale=Math.min(1,range*focusFraction/Math.max(1,Math.hypot(east,north)));
  east*=scale;north*=scale;
  return {longitude:longitude+east/(111320*cos),latitude:latitude+north/111320,
    cameraLongitude:longitude,cameraLatitude:latitude,range,height,offset:Math.hypot(east,north)};
}
export function buildingTileOptions(C,{textured=false}={}){return {
  show:false,maximumScreenSpaceError:10,cacheBytes:buildingCacheBytes('balanced',textured),maximumCacheOverflowBytes:buildingOverflowBytes(textured),
  preloadWhenHidden:false,preloadFlightDestinations:false,cullRequestsWhileMoving:false,
  // Textured V-World has expensive intermediate city meshes. Skip levels and
  // load the level a view wants directly: tiles already loaded still cover
  // while it arrives. Measured 2026-09-23 (same views, fresh browser): time to
  // the settled view -17..-26% cold and -45..-50% on a revisit, with ~20%
  // fewer tiles and ~35% less GPU memory than loading intermediate levels.
  skipLevelOfDetail:textured,baseScreenSpaceError:1024,skipScreenSpaceErrorFactor:16,skipLevels:1,
  // Both the photo meshes and the far blocks use KHR_materials_unlit. They
  // take the scene light from PHOTO_SHADE_GLSL below, never from a cubemap.
  // Building that unused map linked three synchronous compute programs on
  // first descent, including the irradiance program (~400 ms on ANGLE).
  ...(textured?{environmentMapOptions:{enabled:false}}:{}),
  immediatelyLoadDesiredLevelOfDetail:textured,loadSiblings:false,dynamicScreenSpaceError:true,
  dynamicScreenSpaceErrorDensity:.0002,dynamicScreenSpaceErrorFactor:32,
  foveatedScreenSpaceError:true,foveatedConeSize:.35,foveatedTimeDelay:.15,
  progressiveResolutionHeightFraction:.3,shadows:C.ShadowMode.DISABLED,
  enableCollision:false,enablePick:false,showCreditsOnScreen:true};}

// Stable ordered coverage avoids an extra translucent city pass and sorting.
// No time/random term; FXAA softens the screen-door pattern without shimmer.
export const COVERAGE_GLSL=`
float buildingThreshold() {
    vec2 p = mod(floor(gl_FragCoord.xy), 4.0);
    float a = mod(p.x, 2.0), b = mod(p.y, 2.0);
    float c = floor(p.x / 2.0), d = floor(p.y / 2.0);
    return (8.0 * abs(a-b) + 4.0 * b + 2.0 * abs(c-d) + d + 0.5) / 16.0;
}`;
// Photo facades are unlit and V-World's legacy meshes carry no normals, so
// every wall showed at its photo brightness and a city read flat and pale.
// A face normal from screen derivatives and a fixed sun (south-south-west,
// 55 degrees up, in the local frame, so the shading does not swing with the
// clock or the camera) darken the walls that face away, as a lit model's
// would; the photo's own colours stay. Saturation takes back a little of the
// aerial haze baked into the photographs.
//
// With the atmosphere pass on (atmosphere_pass.js) the scene has one light for
// the sky, the hills and the cloud, and the facades take that one instead: its
// direction for which walls are lit, its colour for a low sun, its strength for
// how much day there is. czm_atmosphereDynamicLighting is 1 only then, so one
// program serves both looks and nothing is rebuilt when the look changes.
// Field scenes only need u_buildingDirect. City views also bind the eye
// and lighting for their own camera, including the aircraft feed.
const photoShade=city=>`
${city?FACADE_LIGHTS:''}
vec3 buildingPhotoShade(vec3 colour, vec3 positionEC, vec3 positionWC) {
    vec3 normalEC = normalize(cross(dFdx(positionEC), dFdy(positionEC)));
    if (czm_atmosphereDynamicLighting == 1.0) {
        const vec3 luminance = vec3(0.2126, 0.7152, 0.0722);
        float day = clamp(dot(czm_lightColorHdr, luminance) * 0.5, 0.0, 1.0);
        float facing = max(dot(normalEC, czm_lightDirectionEC), 0.0);
        // The photos already contain deep shade. Soft sky fill keeps their
        // window detail, and direct light falls on the sunward walls and roofs.
        float direct = clamp(u_buildingDirect, 0.0, 1.0);
        float wall = 0.74 + (0.44 * facing - 0.06) * direct;
        float grey = dot(colour, luminance);
        vec3 tint = czm_lightColor / max(max(czm_lightColor.r, czm_lightColor.g), max(czm_lightColor.b, 0.001));
        vec3 fill = mix(vec3(1.0), vec3(0.93, 0.97, 1.04), direct * (1.0 - facing));
        vec3 light = mix(fill, tint, 0.35 + 0.52 * facing);
        vec3 base = clamp(mix(vec3(grey), colour, 1.04), 0.0, 1.0) * wall * light * mix(0.42, 1.0, smoothstep(0.1, 0.75, day));
        ${city?`if (u_citySky > 0.0 && u_cityNight < 1.0)
            base = dayFacade(colour,base,positionEC,normalEC,direct,tint);
        if (u_cityNight > 0.0) return nightFacade(colour,base,positionEC,normalEC);`:''}
        return base;
    }
    vec3 up = normalize(positionWC);
    vec3 east = normalize(cross(vec3(0.0, 0.0, 1.0), up));
    vec3 north = cross(up, east);
    vec3 sunEC = normalize((czm_view * vec4(normalize(up * 0.819 - north * 0.539 - east * 0.196), 0.0)).xyz);
    float light = 0.66 + 0.34 * max(dot(normalEC, sunEC), 0.0);
    float luma = dot(colour, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(luma), colour, 1.15), 0.0, 1.0) * light;
}`;
export const PHOTO_SHADE_GLSL=photoShade(false);
export const CITY_PHOTO_SHADE=photoShade(true);

// Camera-relative window coordinates must follow each rendered frame,
// independently of the slower building selection and of other viewers.
export class FacadeLight{
  constructor(C){
    this.cityEye=new C.Cartesian3();this.cityWeather=new C.Cartesian3();
    this.cityNight=0;this.citySky=0;
  }
  uniforms(C){
    return {u_citySky:{type:C.UniformType.FLOAT,value:this.citySky},
      u_cityWeather:{type:C.UniformType.VEC3,value:this.cityWeather},
      u_cityEye:{type:C.UniformType.VEC3,value:this.cityEye},u_cityNight:{type:C.UniformType.FLOAT,value:this.cityNight}};
  }
  update(shader,camera,strength,enabled=false,look=null){
    const night=camera?.positionWC&&Number.isFinite(camera?.positionCartographic?.height)&&Number.isFinite(strength)?clamp(strength,0,1):0;
    if(night!==this.cityNight)shader.setUniform('u_cityNight',this.cityNight=night);
    const sky=enabled&&camera?.positionWC&&Number.isFinite(camera?.positionCartographic?.height)?1:0;
    if(sky!==this.citySky)shader.setUniform('u_citySky',this.citySky=sky);
    const w=this.cityWeather,sample=sky?look:null;
    const overcast=sample?.overcast??0,rain=sample?.precipitation?.rain??0,snow=sample?.precipitation?.snow??0;
    if(w.x!==overcast||w.y!==rain||w.z!==snow){
      w.x=overcast;w.y=rain;w.z=snow;shader.setUniform('u_cityWeather',w);
    }
    if(night>0||sky)shader.setUniform('u_cityEye',cityEye(camera,this.cityEye));
  }
}

export function cameraBuildingView(C,viewer,{distance='auto',height=viewer.camera.positionCartographic?.height??0,environment=null}={}){
  const camera=viewer.camera,p=camera.positionCartographic;
  if(!p||!Number.isFinite(p.longitude)||!Number.isFinite(p.latitude))return null;
  const volume=camera.frustum.computeCullingVolume(camera.positionWC,camera.directionWC,camera.upWC);
  const range=Math.min(buildingRange(distance,height),environment?.range??Infinity),canvas=viewer.canvas??viewer.scene?.canvas;
  let sample=null;
  if(canvas?.clientWidth>0&&canvas?.clientHeight>0&&camera.getPickRay&&C.Cartesian2){
    for(const y of [.5,.7,.9]){
      const pixel=new C.Cartesian2(canvas.clientWidth*.5,canvas.clientHeight*y),ray=camera.getPickRay(pixel);
      const hit=(ray&&viewer.scene.globe.pick(ray,viewer.scene))??camera.pickEllipsoid?.(pixel,C.Ellipsoid.WGS84);
      if(!hit)continue;
      const ground=C.Cartographic.fromCartesian(hit);
      if(ground){sample={longitude:C.Math.toDegrees(ground.longitude),latitude:C.Math.toDegrees(ground.latitude)};break;}
    }
  }
  const focus=buildingGroundFocus({longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),height,
    pitch:camera.pitch,heading:camera.heading,focusFraction:environment?.focusFraction??.8},range,sample);
  // How far the scene's air lets the ground be seen, when it has one (atmosphere_pass.js).
  const air=viewer.scene?.aerodtAtmosphere,visibility=air?.active?air.parameters?.haze?.visibility:undefined;
  return {...focus,visibility,hazeStrength:environment?.hazeStrength??.58,accepts:({column,row})=>{
    // Full cell sphere including towers, not a point on the ground.
    const centre=C.Cartesian3.fromDegrees((column+.5)*.01,(row+.5)*.01,300);
    return volume.computeVisibility(new C.BoundingSphere(centre,1050))!==C.Intersect.OUTSIDE;
  }};
}
export class BuildingViewCache{
  constructor(C){this.C=C;this.scans=0;}
  read(viewer,options,now){
    const c=viewer.camera,p=c.positionCartographic,f=c.frustum,canvas=viewer.canvas??viewer.scene.canvas;
    const stamp=[p?.longitude,p?.latitude,options.height,c.heading,c.pitch,c.roll,canvas?.clientWidth,canvas?.clientHeight,
      f.fov,f.aspectRatio,f.left,f.right,f.top,f.bottom,options.distance,options.environment?.range,options.environment?.hazeStrength,viewer.terrainProvider,
      viewer.scene?.aerodtAtmosphere?.active&&viewer.scene.aerodtAtmosphere.parameters?.haze?.visibility];
    const pending=!viewer.scene.globe.tilesLoaded;
    // Refresh while terrain streams, and once when it settles, even if the
    // camera is stationary. Moving or resizing invalidates immediately.
    const same=this.stamp&&stamp.every((v,i)=>v===this.stamp[i]);
    if(same&&this.pending===pending&&now-this.at<(pending?500:5000))return this.view;
    this.stamp=stamp;this.pending=pending;this.at=now;this.scans++;
    return this.view=cameraBuildingView(this.C,viewer,options);
  }
}
// A photo city carries the same meshes at every level (see baseError), so coarser
// texels never draw fewer buildings: seen whole from a few kilometres up it is tens of
// thousands of draws whatever the sharpness (measured 2026-11-19 on an RTX 4090 at
// 6.5 km: 582 tiles, 11,600 draws, 57 ms a frame on the main thread, with the error
// already at its ceiling). Once sharpness has given all it can and the frames are still
// slow, the only thing left to give is how much city is drawn: the circle is drawn in,
// by as much as the frame is over, never below this share of it. It is let out again
// when the view changes, not when the frames recover: recovering is what the smaller
// circle did, and letting it out on that would breathe in and out for ever.
// Nor does a changed view get everything back at once: the whole circle and the finest
// photos asked for in one step stalled the slow computer that had to give them up. They
// come back over about five seconds, a twenty-fifth at a pass, as long as the frames hold.
// Slow ones only make it wait: the median still speaks of the view before for a second or
// two, and sharpness gives way before the circle does. Once it has given all it can and the
// frames have been slow for five seconds more, the view keeps what it has reached.
//
// The error a full memory asked for in the view before comes back the same way, and from no further away: Cesium adds
// two per cent a frame for as long as a tile waits for room, without an end where even the coarsest do not fit, and
// what ten seconds of that add would take steps alone half a minute to undo. And for a moment after the change the
// memory is still full of the view before, whose tiles go over the next frames: that says nothing about the new one
// and does not end its recovery.
export const RANGE_RELIEF_FLOOR=.4,RANGE_RELIEF_AFTER_MS=2500,EXTRA_ERROR_CEILING=14,RECOVERY_STEP=1.04,RECOVERY_ENDS_MS=5000,
  RECOVERY_SETTLES_MS=1000;
export class BuildingTileFocus{
  constructor(C,tileset,{textured=false}={}){
    Object.assign(this,{C,tileset,textured});this.quality='balanced';this.opacity=DEFAULT_OPACITY;this.distance='auto';
    // The hybrid mask exists only while a coordinator has it switched on:
    // its 132 uniforms were set on every draw of every tile (13% of the main
    // thread in a cockpit turn at 3440x1271), whatever the provider.
    this.extraError=0;this.slowSince=null;this.fastSince=null;this.hybridValues=null;
    this.rangeRelief=1;this.reliefSince=null;this.recovering=false;this.heldSince=null;
    this.lastOptions={};
    this.facade=new FacadeLight(C);this.citySwap=new C.Cartesian3();
    this.ground={origin:new C.Cartesian3(),eye:new C.Cartesian3(),local:new C.Matrix4(),inverse:new C.Matrix4()};
    this.planes=new C.ClippingPlaneCollection({unionClippingRegions:true,edgeWidth:0,
      // An octagon follows circular haze closely, culling the square's distant
      // corners during tile traversal instead of only in the fragment shader.
      planes:[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],
        ...[[1,1],[-1,1],[1,-1],[-1,-1]].map(([x,y])=>[x*Math.SQRT1_2,y*Math.SQRT1_2,0])]
        .map(n=>new C.ClippingPlane(new C.Cartesian3(...n),8000))});
    // Every tile keeps the planes, also wholly inside (clipping_memo.js):
    // one program, and no rebuild as the octagon follows the camera.
    this.planes.aerodtAlwaysClip=true;
    tileset.clippingPlanes=this.planes;
    // Far away, photo tiles holding towers refine more and low-rise ones less.
    if(textured)tileset.aerodtDetailShape=VWORLD_BALANCED_DETAIL;
    if(textured)tileset.aerodtSmallPixels=HAND?.buildingSmallPixels??SMALL_PIXELS;
    this.createShader();
    // In hybrid mode a mask already crossfades the underlying footprint.
    this.endArrivals=beginBuildingArrivals(C,tileset,()=>!this.hybridValues);
  }
  createShader(){
    const C=this.C,solid=this.opacity>=1||(this.textured&&this.opacity>=.9),hybrid=Boolean(this.hybridValues);
    if(this.shader&&this.solid===solid)return;
    const previous=this.shader;this.solid=solid;
    // Photos are left to Cesium's own atmosphere, the same the ground gets.
    // The extra haze starts at a fifth of the building range: at cockpit
    // height (range 2.2 km) facades 1.5-3 km away were 20-58% pale grey-blue
    // (95% while following) while the ground behind them stayed clear, and the
    // photo city looked washed out. It still gives plain grey blocks depth.
    // Photos also fade out over a narrower edge (90-99% of the range, not
    // 72-98%): unhazed, a dithered tower 3 km out read as a ghost.
    this.shader=new C.CustomShader({translucencyMode:solid?C.CustomShaderTranslucencyMode?.INHERIT:C.CustomShaderTranslucencyMode?.TRANSLUCENT,
      uniforms:{u_buildingOpacity:{type:C.UniformType.FLOAT,value:this.opacity},u_buildingRange:{type:C.UniformType.FLOAT,value:8000},
        ...(this.textured?{u_buildingDirect:{type:C.UniformType.FLOAT,value:this.lastOptions?.direct??1},
          ...this.facade.uniforms(C),u_citySwap:{type:C.UniformType.VEC3,value:this.citySwap}}:{}),
        u_buildingFocus:{type:C.UniformType.VEC3,value:new C.Cartesian3()},u_buildingEyeGround:{type:C.UniformType.VEC3,value:new C.Cartesian3()},
        u_buildingHazeDistance:{type:C.UniformType.FLOAT,value:8000},u_buildingHazeStrength:{type:C.UniformType.FLOAT,value:.58},u_buildingAltitudeFade:{type:C.UniformType.FLOAT,value:1},
        ...(hybrid?hybridShaderUniforms(C,this.hybridValues):{})},
      fragmentShaderText:`${COVERAGE_GLSL}\n${hybrid?HYBRID_MASK_GLSL:''}\n${this.textured?TOWER_CUT+CITY_PHOTO_SHADE:''}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    ${this.textured?'':'material.diffuse = vec3(0.32, 0.40, 0.48);'}
    // Ground-space distance: climbing the camera no longer makes every
    // building transparent. The soft circular edge lies inside the clip box.
    ${this.textured?'if ((u_citySwap.x > .0 || u_citySwap.y > .0) && cityTowerReplaced(fsInput.attributes.positionWC, buildingThreshold())) discard;':''}
    float distanceToFocus = length(fsInput.attributes.positionWC - u_buildingFocus);
    ${this.textured?'':`float distanceToGround = length(fsInput.attributes.positionWC - u_buildingEyeGround);
    float haze = smoothstep(u_buildingHazeDistance * 0.2, u_buildingHazeDistance, distanceToGround);`}
    ${hybrid?`bool hybrid = u_hybridControl.x > 0.5;
    if (hybrid && hybridPhotoCoverage(fsInput.attributes.positionWC) < buildingThreshold()) discard;`:'bool hybrid = false;'}
    float coverage = u_buildingOpacity * u_buildingAltitudeFade * (hybrid ? 1.0 : (1.0 - smoothstep(u_buildingRange * ${this.textured?'0.9':'0.72'}, u_buildingRange * ${this.textured?'0.99':'0.98'}, distanceToFocus)));
    ${solid?'if (coverage < buildingThreshold()) discard;':'material.alpha *= coverage;'}
    ${this.textured?'material.diffuse = buildingPhotoShade(material.diffuse, fsInput.attributes.positionEC, fsInput.attributes.positionWC);':''}
    ${this.textured?'':'material.diffuse = mix(material.diffuse, vec3(0.50, 0.58, 0.63), haze * u_buildingHazeStrength);'}
}`});this.tileset.customShader=this.shader;previous?.destroy();
  }
  // Called just before the draw. The 200 ms tile-selection cadence is too
  // slow to register lit windows to their walls during a turn.
  setCityLight(camera,strength,enabled=false,look=null){
    if(!this.textured)return;
    this.facade.update(this.shader,camera,strength,enabled,look);
  }
  get cityNight(){return this.facade.cityNight;}
  setSkyline(namsan,lotte){
    if(!this.textured||(this.citySwap.x===namsan&&this.citySwap.y===lotte))return;
    this.citySwap.x=namsan;this.citySwap.y=lotte;
    this.shader.setUniform('u_citySwap',this.citySwap);
  }
  setHybridMask(values){
    this.hybridValues=values??null;
    // Constructor binding retains the shared mutable vector objects. Rebind
    // only when a coordinator attaches/detaches, never on camera movement.
    this.solid=undefined;this.createShader();
  }
  setAppearance({quality=this.quality,opacity=this.opacity,distance=this.distance}={}){
    const previousQuality=this.quality,previousDistance=this.distance;
    this.quality=BUILDING_PROFILES[quality]?quality:'balanced';
    if(this.textured)this.tileset.aerodtDetailShape=this.quality==='wide'?VWORLD_DETAIL_SHAPE:VWORLD_BALANCED_DETAIL;
    this.distance=distance;
    this.opacity=Number.isFinite(opacity)?Math.max(.35,Math.min(1,opacity)):DEFAULT_OPACITY;
    this.createShader();
    // Cesium evicts only unused tiles at cacheBytes. A BC flight often draws
    // 60–100 MiB yet used to retain 768 MiB of passed city blocks. Reserve the
    // same full budget for visible tiles and refinement, including wide views.
    this.visibleBudget=buildingCacheBytes(this.quality,this.textured);
    const compressed=this.textured&&this.tileset.aerodtTextureCodec==='bc';
    const cacheBytes=compressed?buildingCacheBytes(this.quality):this.visibleBudget;
    // Around one place more of it stays (kept_city.js). A saved setting that comes again does not drop that.
    if(!compressed||HAND||LITTLE_MEMORY)this.kept=null;
    else if(this.kept?.least!==cacheBytes)this.kept=new KeptCity(cacheBytes,this.visibleBudget);
    this.holdCity(this.kept?.bytes??cacheBytes);
    // An explicit quality change gets one fresh LOD decision. Repeated saved
    // settings/status updates do not reset Cesium's adaptive memory floor.
    if(previousQuality!==this.quality||previousDistance!==this.distance){this.extraError=0;this.residentError=0;this.recovering=false;this.lodAnchor=null;this.tileset.maximumScreenSpaceError=this.baseError(this.lastOptions.efficient);}
    this.shader.setUniform('u_buildingOpacity',this.solid?1:this.textured?Math.min(1,this.opacity+.08):this.opacity);
    if(this.lastCamera)this.update(this.lastCamera,this.lastOptions);
  }
  // What stays loaded outside the picture. What the picture may use beyond it makes up the rest of the same total.
  holdCity(cacheBytes){
    if(this.textured){
      const overflow=buildingOverflowBytes(true)+this.visibleBudget-cacheBytes;
      if(this.tileset.maximumCacheOverflowBytes!==overflow)this.tileset.maximumCacheOverflowBytes=overflow;
    }
    if(this.tileset.cacheBytes!==cacheBytes)this.tileset.cacheBytes=cacheBytes;
  }
  // V-World's LOD levels carry the same meshes and differ only in facade
  // texel density. A BC tile (codec=bc) holds one level's worth more texels
  // than a WebP one (see vworld_texture.py), so the same look needed one level
  // less refinement (x2). The preset of 2026-09-23 keeps distant facades
  // sharper: x1.6 (balanced 20 -> 16).
  baseError(efficient=false){
    const preset=profileFor(this.quality).error,error=HAND?Math.max(preset,HAND.mapBuildingError??HAND.buildingError):preset;
    const target=efficient?Math.max(error,20):error;
    return this.textured&&this.tileset.aerodtTextureCodec==='bc'?target*1.6:target;
  }
  update(camera,{height=camera.positionCartographic?.height??0,frameMs=0,now=performance.now(),view=null,moving=false,targetFps=60,rangeOverride=this.rangeOverride,direct=1,efficient=false}={}){
    const C=this.C,p=camera.positionCartographic;if(!p)return;
    targetFps=Number.isFinite(targetFps)?Math.max(30,Math.min(60,targetFps)):60;
    if(this.targetFps!==targetFps){this.targetFps=targetFps;this.slowSince=null;this.fastSince=null;this.displayMs=null;}
    this.lastCamera=camera;
    const saved=this.lastOptions;
    if(this.textured&&saved.direct!==direct)this.shader.setUniform('u_buildingDirect',direct);
    saved.direct=direct;saved.efficient=efficient;
    saved.height=height;saved.frameMs=frameMs;saved.now=now;saved.view=view;saved.moving=moving;saved.targetFps=targetFps;
    const outerRange=Math.min(buildingRange(this.distance,height),view?.range??Infinity),range=Number.isFinite(rangeOverride)?Math.min(outerRange,clamp(rangeOverride,500,4000)):outerRange*this.rangeRelief;
    // Hybrid photos are clipped around the circle they are shown in.
    const center=Number.isFinite(rangeOverride)&&this.centerOverride;
    const focus=view&&center?{...view,longitude:center.longitude,latitude:center.latitude}
      :view&&(view.range===range||Number.isFinite(rangeOverride))?view:buildingGroundFocus({longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),
      height,pitch:camera.pitch,heading:camera.heading},range);
    this.view=focus;
    // During a turn the camera can stay put while its focus moves. Reuse each
    // ground transform independently, but follow the tileset's root every tick
    // because terrain correction can move it even while both are stationary.
    const ground=this.ground;
    if(ground.longitude!==focus.longitude||ground.latitude!==focus.latitude){
      ground.longitude=focus.longitude;ground.latitude=focus.latitude;
      ground.origin=C.Cartesian3.fromDegrees(focus.longitude,focus.latitude,0,undefined,ground.origin);
      ground.local=C.Transforms.eastNorthUpToFixedFrame(ground.origin,undefined,ground.local);
    }
    if(ground.eyeLongitude!==p.longitude||ground.eyeLatitude!==p.latitude){
      ground.eyeLongitude=p.longitude;ground.eyeLatitude=p.latitude;
      ground.eye=C.Cartesian3.fromRadians(p.longitude,p.latitude,0,undefined,ground.eye);
    }
    const origin=ground.origin,inverse=C.Matrix4.inverse(this.tileset.clippingPlanesOriginMatrix,ground.inverse);
    this.planes.modelMatrix=C.Matrix4.multiply(inverse,ground.local,this.planes.modelMatrix);
    // With far stand-ins the tiles are kept out to the far range; the circle above stays
    // what it was, as the ground photo meshes may be drawn on (far_building_ring.js
    // holds every stand-in outside it), so the ring costs a draw a tile and the photo
    // city costs what it did. A hybrid circle has simple buildings around it instead.
    const far=this.textured&&this.tileset.aerodtFarError>0&&!Number.isFinite(rangeOverride);
    // Cesium derives horizon error from the root volume. A baked geoid lift
    // keeps a region where a runtime lift produces a box, changing facade
    // detail at the same camera. The BC city already has a distance ramp
    // and a far ring. Keep those stable under either ground adjustment.
    if(this.textured&&this.tileset.aerodtTextureCodec==='bc'){
      const dynamic=!far||this.quality==='compact';
      if(this.tileset.dynamicScreenSpaceError!==dynamic)this.tileset.dynamicScreenSpaceError=dynamic;
    }
    const shown=far?Math.max(range,farBuildingRange(outerRange,{visibility:view?.visibility,height,limit:BUILDING_DISTANCES[this.distance]})*this.rangeRelief):range;
    if(far){
      // Keep the same skyline and clip planes. Only move the boundary
      // between photo meshes and the city's cheaper stand-ins.
      const circle=this.photoCircle??={center:new C.Cartesian3(),range:0};
      C.Cartesian3.clone(origin,circle.center);
      circle.range=efficient?Math.min(range,Math.max(900,range*.65)):range;
      circle.drawRange=shown;
      this.tileset.aerodtPhotoCircle=circle;
    }
    else this.tileset.aerodtPhotoCircle=null;
    this.shownRange=shown;
    for(let i=0;i<this.planes.length;i++)this.planes.get(i).distance=shown;
    this.shader.setUniform('u_buildingRange',shown);this.shader.setUniform('u_buildingFocus',origin);
    this.shader.setUniform('u_buildingEyeGround',ground.eye);
    this.shader.setUniform('u_buildingHazeDistance',outerRange+(focus.offset??0));
    this.shader.setUniform('u_buildingHazeStrength',view?.hazeStrength??.58);
    this.shader.setUniform('u_buildingAltitudeFade',buildingAltitudeFade(height));
    // Sustained load only, not a single shader compile. Recover more slowly.
    // Multi-hundred-ms frame gaps are not a reliable LOD signal (idle/browser
    // scheduling and unrelated work also cause them). Cache pressure remains
    // Cesium's responsibility; never erase detail indefinitely on those gaps.
    // An intentional 30 FPS cap is a healthy 33 ms frame, not persistent GPU
    // pressure. Judge recovery against the chosen cadence while retaining the
    // original 60 FPS tolerances and ignoring long browser scheduling gaps.
    // Both GPU formats have the memory headroom for two more rules.
    // Frames are slow WHILE a view loads (requests, mesh processing, program
    // links); coarsening then only changes which tiles are wanted and restarts
    // the load, so only a settled view is judged (unless it is over its memory
    // budget: then the load itself is the pressure). And a 30-35 Hz display
    // (remote desktop runs at 32 Hz) cannot show a frame faster than ~31 ms:
    // against a 60 FPS target no settled frame ever counted as fast, so added
    // error never came back; the best median seen sets the cadence instead.
    // WebP facades and OSM keep the old ratchet: at their 4x texture memory,
    // taking error back overflowed the cache and thrashed (measured).
    const compressed=this.textured&&(this.tileset.aerodtTextureCodec==='bc'||this.tileset.aerodtTextureCodec==='astc');
    const loading=compressed&&this.tileset.tilesLoaded===false&&!(this.tileset.totalMemoryUsageInBytes>(this.visibleBudget??this.tileset.cacheBytes));
    if(this.kept)this.holdCity(this.kept.step({now,range:outerRange,used:pictureBytes(this.tileset),loading:this.tileset.tilesLoaded===false,
      tight:efficient||Number.isFinite(rangeOverride),focus,eye:{longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude)}}));
    if(compressed&&!loading&&frameMs>0&&frameMs<250)this.displayMs=Math.min(this.displayMs??Infinity,frameMs);
    const cadence=Math.min(targetFps,compressed&&this.displayMs>=28&&this.displayMs<=34?1000/this.displayMs:Infinity);
    const slowFrame=Math.max(35,1000/cadence*1.5),fastFrame=Math.max(23,1000/cadence*1.1);
    if(frameMs>slowFrame&&frameMs<250&&!loading){this.fastSince=null;this.slowSince??=now;if(now-this.slowSince>2000){this.extraError=Math.min(EXTRA_ERROR_CEILING,this.extraError+2);this.slowSince=now;}}
    else if(frameMs>0&&frameMs<fastFrame){this.slowSince=null;this.fastSince??=now;if(now-this.fastSince>6000){this.extraError=Math.max(0,this.extraError-2);this.fastSince=now;}}
    else{this.fastSince=null;this.slowSince=null;}
    // Photo LOD already depends on distance. Switching the permitted error
    // for a turn can load a missing coarser atlas for a resident fine tile.
    const error=this.baseError(efficient)+this.extraError+Math.min(12,Math.floor(height/6000)*2)+(moving&&!this.textured?6:0);
    // The Cesium setter RESETS memoryAdjustedScreenSpaceError even when the
    // value is identical. Setting it every pass defeats the memory budget and
    // endlessly evicts/re-downloads textures. Let its internal floor survive.
    const memoryFloor=this.tileset.memoryAdjustedScreenSpaceError;
    const anchor=this.lodAnchor;
    const moved=anchor?Math.hypot((focus.longitude-anchor.longitude)*Math.cos(focus.latitude*Math.PI/180),focus.latitude-anchor.latitude)*111320:0;
    const zoomed=anchor&&(height>Math.max(100,anchor.height)*1.8||height<anchor.height*.55);
    const changedView=anchor&&now-anchor.at>=3000&&(zoomed||moved>Math.max(4000,range*.6));
    // A huge memory floor from a previous city overview must not keep the
    // next close-up permanently coarse. Re-evaluate ONCE per substantial zoom
    // or relocation, never on a stationary frame or small orbit jitter.
    const pressed=Number.isFinite(memoryFloor)&&memoryFloor>this.tileset.maximumScreenSpaceError+1e-6;
    const slow=frameMs>slowFrame&&frameMs<250;
    if(changedView){this.recovering=true;this.heldSince=null;}
    else if(this.recovering){
      // A view that does not fit the memory, or stays slow with its tiles there, would try again for ever.
      if(slow&&!loading&&this.extraError>=EXTRA_ERROR_CEILING)this.heldSince??=now;else this.heldSince=null;
      if(pressed&&now-anchor.at>RECOVERY_SETTLES_MS||(this.heldSince!==null&&now-this.heldSince>RECOVERY_ENDS_MS))this.recovering=false;
    }
    const recover=this.recovering&&!slow;
    if(this.textured&&!Number.isFinite(rangeOverride)){
      if(this.recovering){this.reliefSince=null;if(recover)this.rangeRelief=Math.min(1,this.rangeRelief*RECOVERY_STEP);}
      else if(this.extraError>=EXTRA_ERROR_CEILING&&frameMs>slowFrame&&frameMs<250&&!loading){
        this.reliefSince??=now;
        if(now-this.reliefSince>RANGE_RELIEF_AFTER_MS){
          // Draws follow the area of city in view: one step aims at a frame the display can hold.
          this.rangeRelief=Math.max(RANGE_RELIEF_FLOOR,this.rangeRelief*clamp(Math.sqrt(slowFrame*.85/frameMs),.6,.92));
          this.reliefSince=now;
        }
      }else this.reliefSince=null;
    }
    if(this.textured){
      // Cesium lowers its adaptive SSE every frame below cacheBytes. After a
      // coarse replacement evicts its children this can immediately request
      // those SAME children again, overflow, evict and repeat indefinitely.
      // Retain the actual memory-driven floor for this view, not an arbitrary
      // lower quality preset. A new view gets a fresh try, step by step; an
      // explicit setting at once.
      if(pressed)this.residentError=Math.max(this.residentError??0,memoryFloor);
      if(changedView)this.residentError=Math.min(this.residentError??0,error/RANGE_RELIEF_FLOOR);
      if(recover&&this.residentError>0){
        this.residentError/=RECOVERY_STEP;
        if(this.residentError<=error)this.residentError=0;
      }
      const stableError=Math.max(error,this.residentError??0);
      if(this.tileset.maximumScreenSpaceError!==stableError)this.tileset.maximumScreenSpaceError=stableError;
    }
    else if(changedView&&Number.isFinite(memoryFloor)&&memoryFloor>error*2)this.tileset.maximumScreenSpaceError=error;
    else if(this.tileset.maximumScreenSpaceError!==error&&(!Number.isFinite(memoryFloor)||memoryFloor<=Math.max(error,this.tileset.maximumScreenSpaceError??0)))this.tileset.maximumScreenSpaceError=error;
    if(this.recovering&&this.rangeRelief===1&&!(this.residentError>0))this.recovering=false;
    if(!anchor||changedView)this.lodAnchor={height,longitude:focus.longitude,latitude:focus.latitude,at:now};
  }
  destroy(){this.endArrivals?.();this.endArrivals=null;if(!this.shader.isDestroyed())this.shader.destroy();}
}
// V-World LoD4 meshes stand on V-World's own DEM at sea-level heights. The
// map's terrain is ellipsoidal (Seoul geoid +22.9 m) and SRTM-based (+9..12 m
// over dense blocks), so low-rise buildings end up under the ground. Until the
// V-World DEM is available, the operator lifts the whole tileset by a value of
// their choosing (settings: buildings.vworld_height_offset, metres). Measured
// 2026-09-23: terrain minus model base, median 31.8 m (Hyochang) / 35.1 m
// (Euljiro). The lift is a translation along the local vertical of a reference
// point, re-anchored once the view has moved 20 km (0.18 deg: under 0.1 m
// sideways at 32 m); tile meshes and their horizontal positions are unchanged.
export const VWORLD_HEIGHT_OFFSET=32;
export const VWORLD_HEIGHT_OFFSET_LIMITS=[-50,100];
export const vworldHeightOffset=value=>{const n=typeof value==='number'?value:Number.NaN;
  return Number.isFinite(n)?Math.max(VWORLD_HEIGHT_OFFSET_LIMITS[0],Math.min(VWORLD_HEIGHT_OFFSET_LIMITS[1],n)):VWORLD_HEIGHT_OFFSET;};
// On bare earth (ADR 20261119_bare_earth_terrain) the ground is where V-World's
// own DEM puts it, give or take the two models, so its sea-level city goes up by
// the geoid there, plus what is left between the two grounds. Measured 2026-11-19
// as the lowest ground under a tile minus the lowest building base in it, geoid
// lift alone: median 1.6 to 4.8 m in five Seoul areas (Yeouido, Sejong-daero,
// Teheran-ro, Gangnam, Hyochang) and 2.1 to 2.4 m in Busan (Haeundae, Seomyeon),
// 3.1 m over all seven, with a geoid 6 m higher in Busan. So the geoid carries the
// regional part and one constant the rest. Rounded to 0.1 m so a pan does not
// re-lift for nothing. Any other terrain keeps the operator's correction.
export const BARE_EARTH_BASE_OFFSET=3;
export function vworldBuildingLift(terrainProvider,offset,{longitude,latitude}={}){
  const meta=terrainProvider?.metadata;
  if(meta?.surface==='bare_earth'){
    const n=geoidHeight(meta,longitude,latitude);
    if(Number.isFinite(n))return Math.round((n+BARE_EARTH_BASE_OFFSET)*10)/10;
  }
  return vworldHeightOffset(offset);
}
//
// The lift is baked into the tileset documents as they load: every tile region
// is raised by it and the root gets the same translation (along the vertical
// at the middle of Korea: at most ~3.5 degrees from any site, under 2 m
// sideways at 32 m). A model matrix would do the same, but Cesium then turns
// every region into an oriented box: in a cockpit turn at 3440x1271 that cost
// ~6 ms a frame (traversal +38%, clipping-polygon tests on box corners). Only
// a lift changed after loading goes through the model matrix, as the
// difference from the baked one, until the next load.
export const VWORLD_LIFT_ANCHOR={longitude:127.5,latitude:36.5};
export function liftVWorldDocument(C,json,lift,{root=false}={}){
  if(!json?.root||!Number.isFinite(lift)||lift===0)return json;
  const raise=volume=>{const r=volume?.region;if(Array.isArray(r)&&r.length===6){r[4]+=lift;r[5]+=lift;}};
  const stack=[json.root];
  while(stack.length){
    const tile=stack.pop();if(!tile||typeof tile!=='object')continue;
    raise(tile.boundingVolume);raise(tile.content?.boundingVolume);raise(tile.viewerRequestVolume);
    for(const content of Array.isArray(tile.contents)?tile.contents:[])raise(content?.boundingVolume);
    for(const child of Array.isArray(tile.children)?tile.children:[])stack.push(child);
  }
  if(root){
    const up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(C.Cartesian3.fromDegrees(VWORLD_LIFT_ANCHOR.longitude,VWORLD_LIFT_ANCHOR.latitude,0),new C.Cartesian3());
    const shift=C.Matrix4.fromTranslation(C.Cartesian3.multiplyByScalar(up,lift,up),new C.Matrix4());
    const given=Array.isArray(json.root.transform)&&json.root.transform.length===16?C.Matrix4.unpack(json.root.transform,0,new C.Matrix4()):C.Matrix4.IDENTITY;
    json.root.transform=C.Matrix4.pack(C.Matrix4.multiply(shift,given,new C.Matrix4()),[]);
  }
  return json;
}
// Wraps Cesium3DTileset.prototype.loadTileset (root and external documents)
// once per Cesium: V-World relay documents are lifted by the value the root
// URL named (`lift=`), which the tileset keeps for its external documents.
export function installVWorldLift(C){
  const proto=C?.Cesium3DTileset?.prototype;
  if(!proto||typeof proto.loadTileset!=='function'||proto.aerodtLiftHook)return false;
  const original=proto.loadTileset;
  proto.loadTileset=function(resource,json,parentTile){
    const url=String(resource?.url??resource??'');
    if(url.includes('/api/visualization/vworld/3d/')){
      if(!parentTile){const m=/[?&]lift=(-?\d+(?:\.\d+)?)/.exec(url);this.aerodtBakedLift=m?vworldHeightOffset(Number(m[1])):0;}
      if(this.aerodtBakedLift)liftVWorldDocument(C,json,this.aerodtBakedLift,{root:!parentTile});
    }
    return original.call(this,resource,json,parentTile);
  };
  proto.aerodtLiftHook=true;
  return true;
}
export function liftBuildings(C,tileset,metres,{longitude,latitude}={}){
  if(!tileset||!Number.isFinite(longitude)||!Number.isFinite(latitude))return false;
  const lift=vworldHeightOffset(metres),residual=lift-(tileset.aerodtBakedLift??0),last=tileset.aerodtLift;
  if(last&&last.metres===lift&&(residual===0||Math.hypot((longitude-last.longitude)*Math.cos(latitude*Math.PI/180),latitude-last.latitude)*111320<20000))return false;
  if(Math.abs(residual)<1e-6){
    // Baked: leave the model matrix alone (identity keeps Cesium's regions).
    if(last&&last.residual)tileset.modelMatrix=C.Matrix4.clone(C.Matrix4.IDENTITY,new C.Matrix4());
  }else{
    const up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(C.Cartesian3.fromDegrees(longitude,latitude,0),new C.Cartesian3());
    tileset.modelMatrix=C.Matrix4.fromTranslation(C.Cartesian3.multiplyByScalar(up,residual,up),new C.Matrix4());
  }
  tileset.aerodtLift={metres:lift,residual,longitude,latitude};
  return true;
}
// The box of photo buildings kept for a view that leaves the field with its aircraft (VDT, drone_buildings.js).
// Over the pad it is the field's own box (`limit` metres each way), so what loads before the studio opens is what
// the field always loaded; it widens to `follow` as the aircraft goes, over its first `growsOver` metres from the pad.
// The box holds that reach round the view's camera and round the aircraft, which stands `east`, `north` metres from
// the camera. Returns the reach and how far the box runs to each side of the camera.
// `wide` is false for a view that does not need the following reach: the small monitor beside another view's
// picture, and the pilot's eye standing at the field. Those keep the field's own reach, round the camera and round
// the aircraft, so the aircraft still has a city under it when it is looked at from afar.
export const FOLLOW_GROWS_OVER_M=900;
export function followingBuildingBox({limit,follow,away,east=0,north=0,wide=true,growsOver=FOLLOW_GROWS_OVER_M}){
  const k=wide?Math.min(1,Math.max(0,away/growsOver)):0,reach=limit+(follow-limit)*k*k*(3-2*k);
  return {reach,toEast:reach+Math.max(0,east),toWest:reach-Math.min(0,east),toNorth:reach+Math.max(0,north),toSouth:reach-Math.min(0,north)};
}
export async function loadVWorldBuildings(C,{scene=null,lift=VWORLD_HEIGHT_OFFSET,codec=scene?facadeTextureCodec(C,scene):'webp'}={}){
  installVWorldLift(C);installFarBuildingRing(C);takeDocumentTurns(C);tendCityRequests(C);unloadInTurns(C);
  // Only the native BC variant has extra resolution. ASTC retains WebP's
  // dimensions, view distance and screen-space error.
  const load=variant=>{
    const url='/api/visualization/vworld/3d/vworld_3d_facility.json?'+facadeQuery(variant)+`&lift=${vworldHeightOffset(lift)}`;
    return C.Cesium3DTileset.fromUrl(new C.Resource({url,credits:[new C.Credit('국토교통부 V-World (브이월드)',true)]}),buildingTileOptions(C,{textured:true}));
  };
  // fromUrl already fetches and parses the root. Do not download it twice.
  let expired=false,timer;
  const pending=load(codec).catch(error=>{
    // Older relays reject a new codec. Retry only that case, once.
    if(!expired&&codec==='astc'&&[400,404].includes(error?.statusCode))return load('webp');
    throw error;
  })
    // The relay states the codec it served; an older relay ignores the request.
    // And whether it has far stand-ins: an older relay has none, and the city then ends at the circle as before.
    .then(tiles=>{if(expired)tiles.destroy();else{tiles.aerodtPhotoRequests=true;
      if(HAND)tiles.aerodtTileWindow=HAND.buildingWindow;
      tiles.aerodtTextureCodec=tiles.extras?.aerodtTextureCodec===codec?codec:'webp';
      const far=tiles.extras?.aerodtFarError;tiles.aerodtFarError=typeof far==='number'&&far>0?far:0;}return tiles;});
  try {
    return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('Building load timeout'));},20000);})]);
  } catch(cause) {
    const error=new Error('3D building provider unavailable');error.disabled=cause?.statusCode===404;throw error;
  } finally {clearTimeout(timer);}
}
