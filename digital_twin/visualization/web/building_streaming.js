// Distance is independent of detail. A city overview must not disappear just
// because the operator chose a small texture budget.
import {hybridShaderUniforms,HYBRID_MASK_GLSL} from './hybrid_buildings.js';
import {facadeTextureCodec} from './vworld_compressed_textures.js';
import {VWORLD_DETAIL_SHAPE} from './height_aware_detail.js';
export const BUILDING_PROFILES={compact:{error:16,cache:96,cells:32},balanced:{error:10,cache:192,cells:48},wide:{error:8,cache:256,cells:64}};
export const BUILDING_DISTANCES={near:8000,city:20000,metro:40000};
export const BUILDING_NEAR_HEIGHT=100000,BUILDING_FAR_HEIGHT=120000;
export const BUILDING_COLOURS=[[150,'#b7c0c9'],[80,'#a5b1bd'],[30,'#929fac'],[0,'#81909f']];
export const DEFAULT_OPACITY=.9;
export function profileFor(name){return BUILDING_PROFILES[name]??BUILDING_PROFILES.balanced;}
// Photo tiles get four times the plain budget (balanced: 768 MB): the wider,
// sharper preset keeps ~520 MB resident around a cockpit, and a full cache
// makes Cesium coarsen the whole view by itself.
export function buildingCacheBytes(quality,textured=false){
  return profileFor(quality).cache*(textured?4:1)*1024*1024;
}
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
export function buildingRange(distance='auto',height=0){
  return BUILDING_DISTANCES[distance]??clamp(8000+Math.max(0,Number.isFinite(height)?height:0)*1.6,8000,40000);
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
  show:false,maximumScreenSpaceError:10,cacheBytes:buildingCacheBytes('balanced',textured),maximumCacheOverflowBytes:(textured?128:64)*1024*1024,
  preloadWhenHidden:false,preloadFlightDestinations:false,cullRequestsWhileMoving:false,
  // Textured V-World has expensive intermediate city meshes. Skip levels and
  // load the level a view wants directly: tiles already loaded still cover
  // while it arrives. Measured 2026-09-23 (same views, fresh browser): time to
  // the settled view -17..-26% cold and -45..-50% on a revisit, with ~20%
  // fewer tiles and ~35% less GPU memory than loading intermediate levels.
  skipLevelOfDetail:textured,baseScreenSpaceError:1024,skipScreenSpaceErrorFactor:16,skipLevels:1,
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
export const PHOTO_SHADE_GLSL=`
vec3 buildingPhotoShade(vec3 colour, vec3 positionEC, vec3 positionWC) {
    vec3 normalEC = normalize(cross(dFdx(positionEC), dFdy(positionEC)));
    vec3 up = normalize(positionWC);
    vec3 east = normalize(cross(vec3(0.0, 0.0, 1.0), up));
    vec3 north = cross(up, east);
    vec3 sunEC = normalize((czm_view * vec4(normalize(up * 0.819 - north * 0.539 - east * 0.196), 0.0)).xyz);
    float light = 0.66 + 0.34 * max(dot(normalEC, sunEC), 0.0);
    float luma = dot(colour, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(luma), colour, 1.15), 0.0, 1.0) * light;
}`;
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
  return {...focus,hazeStrength:environment?.hazeStrength??.58,accepts:({column,row})=>{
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
      f.fov,f.aspectRatio,f.left,f.right,f.top,f.bottom,options.distance,options.environment?.range,options.environment?.hazeStrength,viewer.terrainProvider];
    const pending=!viewer.scene.globe.tilesLoaded;
    // Refresh while terrain streams, and once when it settles, even if the
    // camera is stationary. Moving or resizing invalidates immediately.
    const same=this.stamp&&stamp.every((v,i)=>v===this.stamp[i]);
    if(same&&this.pending===pending&&now-this.at<(pending?500:5000))return this.view;
    this.stamp=stamp;this.pending=pending;this.at=now;this.scans++;
    return this.view=cameraBuildingView(this.C,viewer,options);
  }
}
export class BuildingTileFocus{
  constructor(C,tileset,{textured=false}={}){
    Object.assign(this,{C,tileset,textured});this.quality='balanced';this.opacity=DEFAULT_OPACITY;this.distance='auto';
    // The hybrid mask exists only while a coordinator has it switched on:
    // its 132 uniforms were set on every draw of every tile (13% of the main
    // thread in a cockpit turn at 3440x1271), whatever the provider.
    this.extraError=0;this.slowSince=null;this.fastSince=null;this.hybridValues=null;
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
    if(textured)tileset.aerodtDetailShape=VWORLD_DETAIL_SHAPE;
    this.createShader();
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
        u_buildingFocus:{type:C.UniformType.VEC3,value:new C.Cartesian3()},u_buildingEyeGround:{type:C.UniformType.VEC3,value:new C.Cartesian3()},
        u_buildingHazeDistance:{type:C.UniformType.FLOAT,value:8000},u_buildingHazeStrength:{type:C.UniformType.FLOAT,value:.58},u_buildingAltitudeFade:{type:C.UniformType.FLOAT,value:1},
        ...(hybrid?hybridShaderUniforms(C,this.hybridValues):{})},
      fragmentShaderText:`${COVERAGE_GLSL}\n${hybrid?HYBRID_MASK_GLSL:''}\n${this.textured?PHOTO_SHADE_GLSL:''}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    ${this.textured?'':'material.diffuse = vec3(0.32, 0.40, 0.48);'}
    // Ground-space distance: climbing the camera no longer makes every
    // building transparent. The soft circular edge lies inside the clip box.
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
  setHybridMask(values){
    this.hybridValues=values??null;
    // Constructor binding retains the shared mutable vector objects. Rebind
    // only when a coordinator attaches/detaches, never on camera movement.
    this.solid=undefined;this.createShader();
  }
  setAppearance({quality=this.quality,opacity=this.opacity,distance=this.distance}={}){
    const previousQuality=this.quality,previousDistance=this.distance;
    this.quality=BUILDING_PROFILES[quality]?quality:'balanced';
    this.distance=distance;
    this.opacity=Number.isFinite(opacity)?Math.max(.35,Math.min(1,opacity)):DEFAULT_OPACITY;
    const p=profileFor(this.quality);
    this.createShader();
    const cacheBytes=buildingCacheBytes(this.quality,this.textured);
    if(this.tileset.cacheBytes!==cacheBytes)this.tileset.cacheBytes=cacheBytes;
    // An explicit quality change gets one fresh LOD decision. Repeated saved
    // settings/status updates do not reset Cesium's adaptive memory floor.
    if(previousQuality!==this.quality||previousDistance!==this.distance){this.extraError=0;this.residentError=0;this.lodAnchor=null;this.tileset.maximumScreenSpaceError=this.baseError();}
    this.shader.setUniform('u_buildingOpacity',this.solid?1:this.textured?Math.min(1,this.opacity+.08):this.opacity);
    if(this.lastCamera)this.update(this.lastCamera,this.lastOptions);
  }
  // V-World's LOD levels carry the same meshes and differ only in facade
  // texel density. A BC tile (codec=bc) holds one level's worth more texels
  // than a WebP one (see vworld_texture.py), so the same look needed one level
  // less refinement (x2). The preset of 2026-09-23 keeps distant facades
  // sharper: x1.6 (balanced 20 -> 16).
  baseError(){const error=profileFor(this.quality).error;return this.textured&&this.tileset.aerodtTextureCodec==='bc'?error*1.6:error;}
  update(camera,{height=camera.positionCartographic?.height??0,frameMs=0,now=performance.now(),view=null,moving=false,targetFps=60,rangeOverride=this.rangeOverride}={}){
    const C=this.C,p=camera.positionCartographic;if(!p)return;
    targetFps=Number.isFinite(targetFps)?Math.max(30,Math.min(60,targetFps)):60;
    if(this.targetFps!==targetFps){this.targetFps=targetFps;this.slowSince=null;this.fastSince=null;this.displayMs=null;}
    this.lastCamera=camera;this.lastOptions={height,frameMs,now,view,moving,targetFps};
    const outerRange=Math.min(buildingRange(this.distance,height),view?.range??Infinity),range=Number.isFinite(rangeOverride)?Math.min(outerRange,clamp(rangeOverride,500,4000)):outerRange;
    // Hybrid photos are clipped around the circle they are shown in.
    const center=Number.isFinite(rangeOverride)&&this.centerOverride;
    const focus=view&&center?{...view,longitude:center.longitude,latitude:center.latitude}
      :view&&(view.range===range||Number.isFinite(rangeOverride))?view:buildingGroundFocus({longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),
      height,pitch:camera.pitch,heading:camera.heading},range);
    this.view=focus;
    const origin=C.Cartesian3.fromDegrees(focus.longitude,focus.latitude,0),local=C.Transforms.eastNorthUpToFixedFrame(origin);
    const inverse=C.Matrix4.inverse(this.tileset.clippingPlanesOriginMatrix,new C.Matrix4());
    this.planes.modelMatrix=C.Matrix4.multiply(inverse,local,this.planes.modelMatrix);
    for(let i=0;i<this.planes.length;i++)this.planes.get(i).distance=range;
    this.shader.setUniform('u_buildingRange',range);this.shader.setUniform('u_buildingFocus',origin);
    this.shader.setUniform('u_buildingEyeGround',C.Cartesian3.fromRadians(p.longitude,p.latitude,0));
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
    // BC facades (codec=bc) have the memory headroom for two more rules.
    // Frames are slow WHILE a view loads (requests, mesh processing, program
    // links); coarsening then only changes which tiles are wanted and restarts
    // the load, so only a settled view is judged (unless it is over its memory
    // budget: then the load itself is the pressure). And a 30-35 Hz display
    // (remote desktop runs at 32 Hz) cannot show a frame faster than ~31 ms:
    // against a 60 FPS target no settled frame ever counted as fast, so added
    // error never came back; the best median seen sets the cadence instead.
    // WebP facades and OSM keep the old ratchet: at their 4x texture memory,
    // taking error back overflowed the cache and thrashed (measured).
    const compressed=this.textured&&this.tileset.aerodtTextureCodec==='bc';
    const loading=compressed&&this.tileset.tilesLoaded===false&&!(this.tileset.totalMemoryUsageInBytes>this.tileset.cacheBytes);
    if(compressed&&!loading&&frameMs>0&&frameMs<250)this.displayMs=Math.min(this.displayMs??Infinity,frameMs);
    const cadence=Math.min(targetFps,compressed&&this.displayMs>=28&&this.displayMs<=34?1000/this.displayMs:Infinity);
    const slowFrame=Math.max(35,1000/cadence*1.5),fastFrame=Math.max(23,1000/cadence*1.1);
    if(frameMs>slowFrame&&frameMs<250&&!loading){this.fastSince=null;this.slowSince??=now;if(now-this.slowSince>2000){this.extraError=Math.min(14,this.extraError+2);this.slowSince=now;}}
    else if(frameMs>0&&frameMs<fastFrame){this.slowSince=null;this.fastSince??=now;if(now-this.fastSince>6000){this.extraError=Math.max(0,this.extraError-2);this.fastSince=now;}}
    else{this.fastSince=null;this.slowSince=null;}
    // Keep the city extent and resident textures; only temporarily request
    // coarser detail while navigating. Existing distance haze stays continuous.
    const error=this.baseError()+this.extraError+Math.min(12,Math.floor(height/6000)*2)+(moving?6:0);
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
    if(this.textured){
      // Cesium lowers its adaptive SSE every frame below cacheBytes. After a
      // coarse replacement evicts its children this can immediately request
      // those SAME children again, overflow, evict and repeat indefinitely.
      // Retain the actual memory-driven floor for this view, not an arbitrary
      // lower quality preset. A new view/explicit setting gets a fresh try.
      if(changedView)this.residentError=0;
      else if(Number.isFinite(memoryFloor)&&memoryFloor>this.tileset.maximumScreenSpaceError+1e-6)
        this.residentError=Math.max(this.residentError??0,memoryFloor);
      const stableError=Math.max(error,this.residentError??0);
      if(this.tileset.maximumScreenSpaceError!==stableError)this.tileset.maximumScreenSpaceError=stableError;
    }
    else if(changedView&&Number.isFinite(memoryFloor)&&memoryFloor>error*2)this.tileset.maximumScreenSpaceError=error;
    else if(this.tileset.maximumScreenSpaceError!==error&&(!Number.isFinite(memoryFloor)||memoryFloor<=Math.max(error,this.tileset.maximumScreenSpaceError??0)))this.tileset.maximumScreenSpaceError=error;
    if(!anchor||changedView)this.lodAnchor={height,longitude:focus.longitude,latitude:focus.latitude,at:now};
  }
  destroy(){if(!this.shader.isDestroyed())this.shader.destroy();}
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
export async function loadVWorldBuildings(C,{scene=null,lift=VWORLD_HEIGHT_OFFSET}={}){
  installVWorldLift(C);
  // An S3TC context gets the provider's facade blocks uploaded as they are
  // (codec=bc); any other page keeps the WebP relay. The choice travels with
  // every child URI the relay writes into the tileset.
  const codec=scene?facadeTextureCodec(C,scene):'webp';
  const url='/api/visualization/vworld/3d/vworld_3d_facility.json'+(codec==='bc'?'?v=8&codec=bc':'?v=6')+`&lift=${vworldHeightOffset(lift)}`;
  // fromUrl already fetches and parses the root. Do not download it twice.
  let expired=false,timer;
  const pending=C.Cesium3DTileset.fromUrl(new C.Resource({url,credits:[new C.Credit('국토교통부 · V-World (브이월드)',true)]}),buildingTileOptions(C,{textured:true}))
    // The relay states the codec it served; an older relay ignores the request.
    .then(tiles=>{if(expired)tiles.destroy();else tiles.aerodtTextureCodec=tiles.extras?.aerodtTextureCodec==='bc'?'bc':'webp';return tiles;});
  try {
    return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('Building load timeout'));},20000);})]);
  } catch(cause) {
    const error=new Error('3D building provider unavailable');error.disabled=cause?.statusCode===404;throw error;
  } finally {clearTimeout(timer);}
}
