import {cableAppearance} from './charging_cables.js';
import {CameraSpringArm} from './camera_spring_arm.js';
import {SkidCarrier,leanCarriers} from './skid_carrier.js';
import {CHASE,ChaseFollow,OUTSIDE,aircraftFraming,carryOffset,drawnHeading,liftFor,lookTilt,outsideFit,outsideView,placeOffset,uncoveredBelow,SIDE_DEG} from './chase_follow.js';
import {DestinationPreparation} from './destination_preparation.js';
import {aircraftReady,groundProgress,pendingView,waitForInitialView} from './initial_view.js';
import {CameraRangeMotion,HAND,cameraEase,queueWheel,wheelStep} from './camera_motion.js';
import {CameraGlide} from './camera_glide.js';
import {TouchHand,TOUCH_FLICK_INERTIA} from './touch_hand.js';
import {FrameClock} from './frame_clock.js';
import {trafficClock} from './street_traffic.js';
import {updateAirframeLights,bindAirframeView} from './airframe_lighting.js';
import {updatePilotHands} from './kp2_optics.js';
import {KeyboardNavigation} from './keyboard_navigation.js';
import {TRAVEL,localOffset,offsetFromHeadingPitchRange,approachOffset,departureOffset,approachDuration,approachPose,approachView,parting,rideDestination,ridePose,rideView,sightPast,turnDuration} from './approach_path.js';
import {ViewAhead} from './view_ahead.js';
import {mapOffset,mapWidthForRange,morphPromise,lockMapControls} from './scene_mode.js';
import {EntityScene} from './entity_scene.js';
import {TrajectoryLayer} from './trajectory_layer.js';
import {FlightTrackLayer} from './flight_track_layer.js';
import {cabinAt,showCabin,showDoors} from './cabin_passengers.js';
import {ScenarioPassengerLayer} from './scenario_passengers.js';
import {localToWorld, loungeStations, texturedAppearance} from './vertiport_layer.js';
import {LAMP_BEAT_MS,VertiportWorld,paintNames} from './vertiport_world.js';
import {installOutlineStarts} from './clip_tileset.js';
import {compactShaderKeys, retainShaderPrograms} from './shader_retention.js';
import {compileShadersInParallel,direct3D11,fillTableLater,prelinkEnvironment,prepareShadowTarget,prepareTranslucency,rehearseEnvironment} from './parallel_shader_compile.js';
import {retainGlobeTiles} from './globe_tile_retention.js';
import {fewerGroundPrograms} from './ground_programs.js';
import {keepLocalGeometryWhole} from './local_geometry.js';
import {budgetTileProcessing,focusUploadBudget,paceMapUploads} from './tile_processing_budget.js';
import {releaseBatchMaterials} from './material_release.js';
import {shareGeometryWorkers} from './geometry_workers.js';
import {installClippingMemos} from './clipping_memo.js';
import {installNearRegions} from './clip_regions_near.js';
import {firstCornerSpeaks} from './first_corner.js';
import {installGridPick} from './terrain_grid_pick.js';
import {steadyCredits} from './steady_credits.js';
import {skipUnchangedNodeMatrices} from './unchanged_node_matrices.js';
import {shareTextureCounts} from './tileset_statistics_copy.js';
import {skipStaticModelEntities} from './static_model_entities.js';
import {mapLabelBuffers} from './map_label_buffers.js';
import {fetchTilesOffThread} from './offthread_tile_fetch.js';
import {MapRequestGate} from './map_request_gate.js';
import {facadeTextureCodec} from './vworld_compressed_textures.js';
import {shapeTileDetail} from './height_aware_detail.js';
import {BuildingStreamingDiagnostics} from './building_streaming_diagnostics.js';
import {WorldLayers} from './world_layers.js';
import {alongRadius} from './flight_exposure.js';
import {GROUND_PHASES} from './gear_pose.js';
import {warmUpShaders, warmUpImage} from './shader_warmup.js';
import {FACILITY_VERSION} from './vertiport_facilities.js';
import {pilotAppearance,pilotSignAppearance} from './vertiport_pilot_detail.js';
import {flightShaderModels} from './visual_asset_loader.js';
import {distanceMetres} from './route_layer.js';
import {PairLayer} from './pair_layer.js';
import {AirspaceLayer,PICK_SLACK_PX,airspaceBoundaryOf,pickThroughAirspace} from './airspace_layer.js';
import {overUamBead,pickNearbyUam,UAM_PICK_RADIUS_PX} from './uam_picking.js';
import {pickNearbySatellite} from './satellite_picking.js';
import {SATELLITE_CUT,satelliteGlideMs,satellitePitch,satelliteRange,travelHeading} from './satellite_framing.js';
import {FlightLayer} from './flight_layer.js';
import {ViewCapture,saveFile} from './view_capture.js';
// Picking stays canvas-local. Only DOM overlays mounted on the page need the inset.
function clientPoint(canvas,point) {
  const box=canvas?.getBoundingClientRect?.();
  return {x:point.x+(box?.left??0),y:point.y+(box?.top??0)};
}
// Frames a second a recording asks the canvas for. Thirty reads as motion
// without doubling what the encoder and the copy each frame have to do.
// How close the camera settles to a followed aircraft whose size is not known. A known one is framed by its size, the
// same on every page (chase_follow.js outsideView). It is where an approach ends, not a limit: the operator moves in
// and out from there freely.
const FLIGHT_VIEW_RANGE_M=180;
// How far off the first look at an aircraft of this size is, further in a low, wide picture on a touch screen.
const firstLook=(span,touchCanvas)=>Number.isFinite(span)&&span>0
  ?outsideView(span).range*outsideFit(touchCanvas?.clientWidth,touchCanvas?.clientHeight):FLIGHT_VIEW_RANGE_M;
// Establish the orbit once. After that, an operator's zoom and rotation
// are kept even while the aircraft turns, or the recording is scrubbed.
function aircraftOrbit(span, headingDegrees, touchCanvas) {
  if (!Number.isFinite(span) || span <= 0) return null;
  const heading=Number.isFinite(headingDegrees)?headingDegrees:0;
  return {range:firstLook(span,touchCanvas),heading:(heading+130)*RAD,pitch:-CHASE.elevation_deg*RAD};
}

// The recorded coordinate is the ground contact point. Aim at the centre
// of the visible aircraft, including the rig's gear compression. Only rotate
// the local offset, since the matrix may still carry the previous position.
function singleFlightTarget(C,layer,at) {
  const target=C.Cartesian3.fromDegrees(at.longitude,at.latitude,at.altitude_m);
  const model=layer?.model,matrix=model?.modelMatrix;
  if(!model?.ready||!matrix||model.show===false||model.isDestroyed?.())return target;
  const centre=layer.labelExtent?.centre;
  if(centre){
    const offset=C.Matrix4.multiplyByPointAsVector(matrix,{...centre,z:centre.z-(layer.gearDropM||0)},new C.Cartesian3());
    target.x+=offset.x;target.y+=offset.y;target.z+=offset.z;
  }else{
    const bounds=model.boundingSphere;
    if(bounds?.center&&bounds.radius>0){
      const delta=C.Cartesian3.subtract(bounds.center,C.Matrix4.getTranslation(matrix,new C.Cartesian3()),new C.Cartesian3());
      if(C.Cartesian3.magnitude(delta)<=bounds.radius)C.Cartesian3.add(target,delta,target);
    }
  }
  return target;
}

// The room a pose on the way to an aircraft is worked out in (approach_path.js).
const ridePoses=C=>Object.fromEntries(['offset','position','aim','upAtAim','right','axis','direction','up'].map(name=>[name,new C.Cartesian3()]));
function initialFlightView(flight, sample, operations, touchCanvas) {
  const span=flight?.asset?.()?.size_m,orbit=operations && !sample.manual && aircraftOrbit(span,sample.heading_deg,touchCanvas);
  return orbit || {range:firstLook(span,touchCanvas),heading:(sample.heading_deg||0)*RAD,pitch:-CHASE.elevation_deg*RAD};
}
import {flatView,overviewView,coveredSides} from './overview_view.js';
import {MapOpening} from './map_opening.js';
import {unveiled} from './overview_share.js';
import {CockpitEnvironment} from './cockpit_environment.js';
import {FlightAirflow} from './flight_airflow.js';
import {RotorWash,updateRotorWash} from './rotor_wash.js';
import {FleetShadows,OUTLINES,updateFleetShadows} from './fleet_shadows.js';
import {SpaceScene} from './space_scene.js';

// Where a session begins and where "처음 위치" returns to.
const HOME_VIEW={longitude:126.978,latitude:37.5665}; // over the middle of Seoul: the views whose programs are made ready
// The page as it now is has been laid out and drawn once. A hidden tab draws nothing and is not waited for.
const nextFrame=()=>new Promise(done=>{const late=setTimeout(done,120);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(late);done();}));});
// What stands on the map in an overview and leaves less of it free (coveredSides), and the least that is kept free at the
// right and at the foot: the map is made ready before its buttons and the strip of the day are there.
const MAP_COVERS='#camera,#main-workspace,.aam-watch>:is(aside,footer),[data-map-cover]',MAP_EDGES={right:58,bottom:84};
const MAP_MAX_ZOOM_DISTANCE_M=6e7;
const RAD=Math.PI/180;
// Centre a picked aircraft in the unobstructed part of the map. Keep the forward view in the pilot's chase camera.
// The arrival, exit from the cockpit and steady follow must aim at the same point, even when the move is cut short.
const followBelow=(globe,key)=>globe.items?.get(key)?.entity?.kind==='uam'?0:CHASE.below;
// A vertiport pressed from no farther than this stands large in the view already (globe.flyToVertiport).
const PRESSED_PORT_STAYS_M=800;
// How steeply one looks down on it there (rad).
const PORT_LOOK_DOWN=1.05;
// How long a press waits at most for the picture it is looked up in to be whole (press).
const PRESS_WAITS_MS=1500;
// Two presses on an aircraft within this are one double click.
const DOUBLE_PRESS_MS=500;
// What a frame under a loading cover may spend on finishing city tiles, against 3 ms while somebody watches.
const COVERED_TILE_MS=14;
// How soon a moved pointer is picked, and how often a still one is re-asked. Asking draws the scene once more for the
// picking pass. An aircraft flies out from under the pointer; a route or a deck in a view that stands still is left
// only when something flies in front of it, and that can wait a little longer.
const HOVER_PICK_MS=80;
const HOVER_STILL_MS=1600;
const HOVER_RECHECK_MS=400;
// Not this soon after a press, which begins a drag or a choice.
const HOVER_PRESS_MS=300;
// One wheel notch moves about 3% of the view, a burst in one render interval at most one such step (camera_motion.js).
const DIRECT_WHEEL_MAX_PX=HAND.wheel_most_px;
const DIRECT_WHEEL_GAIN=HAND.wheel;
// How long the head switch takes to reach full speed, and how long it takes to
// stop. Starting is the keyboard camera's own constant, so the two controls
// feel like one. Stopping is deliberately quicker: an ease-out reads as the
// camera settling, but carried past about a fifth of a second it stops reading
// as smoothness and starts reading as the view drifting after you let go --
// measured at the first pair of these, five degrees over half a second.
const LOOK_RAMP_S=.09;
const LOOK_RELEASE_S=.05;
import {coarseWorldImagery,loadImageryProvider,onlyLatePictures,recoverImageryTiles} from './visual_asset_loader.js';
import {FrameTiming} from './frame_timing.js';
import {CameraRenderBudget,cockpitBudgetPose,scenarioAnimationBudget} from './render_budget.js';
import {performanceProfile,layerBudgets,PRESET_CHOICE,HANDHELD_FRAME} from './performance_profile.js';
import {DETAIL,HAND_DETAIL,detailFor} from './detail_grades.js';
import {FRAME_RATE,paceWidget} from './frame_pace.js';
import {spareCovered} from './covered_pictures.js';
import {linkSkyBeside} from './sky_program.js';
import {WHOLE_AIR,WATCH_VIEW,airIsWhole,dissolve,focusView,keepStill,viewGain} from './held_picture.js';
import {DisplayResolution,LOADING_TILES} from './display_resolution.js';
import {GraphicsTime} from './graphics_time.js';
import {PointerDepth} from './pointer_depth.js';
import {BuildingLayer, loadOsmBuildings} from './building_layer.js';
import {VWorldBuildingLayer, footprintAppearance} from './vworld_building_layer.js';
import {HybridBuildingCoordinator} from './hybrid_buildings.js';
import {appearanceOf} from './building_appearance.js';
import {BuildingTileFocus,BuildingViewCache,loadVWorldBuildings,littleMemory,BUILDING_NEAR_HEIGHT,BUILDING_FAR_HEIGHT,BUILDING_LOAD_HEIGHT,buildingRange,liftBuildings,vworldBuildingLift,vworldHeightOffset,VWORLD_HEIGHT_OFFSET} from './building_streaming.js';
import {CityArrival,PlaceDocuments} from './city_arrival.js';
import {CameraEnvironment} from './camera_environment.js';
import {WatchView,WATCH} from './watch_view.js';
import {BASE_SOURCE} from './vworld_imagery.js';
import {TerrainLayer,loadWorldTerrain,configureTerrainStreaming,configureRequestBudget,motionScreenSpaceError,EyeRest,GroundQueuePace,TERRAIN_SCREEN_SPACE_ERROR} from './terrain_layer.js';
import {KeptGround,TerrainDetail} from './terrain_detail.js';
import {skylineSample} from './city_skyline.js';
import {retainBuildingDocuments} from './building_documents.js';
import {loadLocalTerrain} from './local_terrain_provider.js';
import {terrainWorkQueue} from './terrain_work_yield.js';
import {LABEL_FADE_MS} from './label_fade.js';
import {pickGround,clearanceHeight,lookBelowFirst,SurfaceReadiness} from './camera_surface.js';
import {applySceneStyle, applyImageryStyle, setSunLighting, createStarSkyBox, buildingStyle} from './globe_style.js';
import {handheld,HANDHELD} from './memory_class.js';

// Where a scheduled UAM has already been, served by the day that is flying it.
// Who is walking to or from an aircraft on a deck right now, across the day.
async function defaultScenarioPassengers() {
  let response=await fetch('/api/operations/context/passengers',
    {signal:AbortSignal.timeout(8000),cache:'no-store'});
  if(response.status===404)response=await fetch('/api/simulation/scenario/passengers',
    {signal:AbortSignal.timeout(8000),cache:'no-store'});
  if(!response.ok)return null;
  return response.json();
}

export async function defaultFlightTrack(entityId) {
  const path=entityId.startsWith('physical:')?`/api/live/uam/${encodeURIComponent(entityId)}/track`
    :`/api/simulation/scenario/aircraft/${encodeURIComponent(entityId)}/track`;
  const response=await fetch(path,
    {signal:AbortSignal.timeout(8000),cache:'no-store'});
  if(response.status===404)return null;
  // A transient HTTP failure is not evidence that the already flown path
  // vanished. FlightTrackLayer retains the last valid line on rejection.
  if(!response.ok)throw new Error(`Flight track request failed: ${response.status}`);
  const track=await response.json();
  return Array.isArray(track?.points)?track:null;
}

// Read-only projection served by Communication for the selected object only.
export async function defaultTrajectory(entityId) {
  const response=await fetch(`/api/live/trajectory/${encodeURIComponent(entityId)}`,
    {signal:AbortSignal.timeout(8000),cache:'no-store'});
  if(!response.ok)return null;
  const path=await response.json();
  return path?.schema_version===1 || (path?.schema_version===2 && path?.kind==='uam_prediction_comparison')?path:null;
}

// What the operations map alone knows of the world it draws (world_layers.js PAGE): it can be flat, or a look at the whole
// earth, it can stand on other grounds, and it has other cities to show than the one of photographs.
// `still`: for somebody who asked for less motion.
export function mapWorld(globe,{still=false}={}) {
  const city={get cityFocus(){return globe.vworld3dFocus;},get surface(){return globe.vworld3dFocus?.surface;},
    get shown(){return globe.buildingsEnabled&&globe.buildingProvider==='vworld_3d'&&Boolean(globe.vworld3d?.tileset?.show);},
    // The lit windows are registered to their walls from where the eye is (building_streaming.js FacadeLight).
    setCityLight:(parameters,level,realistic)=>globe.vworld3dFocus?.setCityLight?.(globe.viewer.camera,level,realistic,parameters)};
  return {handheld:globe.handheld,still,page:{flat:()=>globe.is2D(),space:()=>Boolean(globe.spaceScene?.active),relief:()=>!globe.terrainFlat,settled:()=>Boolean(globe.terrain?.ready),
    buildings:()=>globe.buildingsEnabled,stands:()=>globe.groundStands(),height:()=>globe.viewHeight(),city:()=>city,ports:()=>globe.vertiportLayer,
    busy:()=>Boolean(globe.approach||globe.renderBudget?.moving||globe.cameraGlide?.gliding||globe.viewer.camera._currentFlight||
      globe.pendingTiles>=globe.detail?.drained)}};
}

export class LiveGlobe {
  constructor(C, container, {onSelect = () => {}, onHover = () => {}, onEditorPointer = () => {}, onFlightPick = () => {}, onWarning = () => {}, onDestinationPreparation = () => {}, onBuildings = () => {}, onTerrain = () => {}, onPlaceLabels = () => {}, onTrajectory = () => {}, onFlightTrack = () => {}, onMode = () => {}, onTerrainFlat = () => {}, onView = () => {}, loadTrajectory = defaultTrajectory, loadFlightTrack = defaultFlightTrack, loadScenarioPassengers = defaultScenarioPassengers, creditContainer,terrainEnabled=true,resting=false,reducedMotion=false,opening=null} = {}) {
    this.C = C; this.onSelect = onSelect; this.onHover=onHover;this.onEditorPointer=onEditorPointer;this.onFlightPick=onFlightPick;this.onWarning = onWarning;
    this.selected = null;
    configureRequestBudget(C.RequestScheduler);
    this.portRequests=new MapRequestGate(C.RequestScheduler);
    this.timing = new FrameTiming();
    this.renderBudget=new CameraRenderBudget();this.buildingViewCache=new BuildingViewCache(C);
    this.cameraEnvironment=new CameraEnvironment();
    this.capture=new ViewCapture();this.recorder=null;
    // Entity visualizers read properties on clock.tick, BEFORE scene.preRender.
    // Register first so even a newly arrived entity is faded before that read.
    const clock=new C.Clock({clockStep:C.ClockStep.SYSTEM_CLOCK,shouldAnimate:true});
    this.removeAnnotationTick=clock.onTick.addEventListener(()=>{
      // Not in a picture that walks through the city for the next one too (city_turns.js).
      if(this.viewer && !globalThis.document?.hidden && this.vworld3d?.tileset?.aerodtTurns?.room!==0)this.paintInfrastructureFade(performance.now());
    });
    this.annotationClock=new C.ClockViewModel(clock);
    // Preserve Cesium ion and provider credits when streamed buildings are used.
    this.viewer = new C.Viewer(container, {baseLayer: false, baseLayerPicker:false, geocoder:false, useDefaultRenderLoop:!resting,
      homeButton:false, sceneModePicker:false, navigationHelpButton:false, animation:false, timeline:false,
      fullscreenButton:false, infoBox:false, selectionIndicator:false, shouldAnimate:true,creditContainer,clockViewModel:this.annotationClock,
      // WebGL 2 resolves the globe and its own scene MSAA offscreen. The
      // canvas receives one fullscreen quad, even in the 2D map. A second
      // multisampled buffer for that quad adds no edge detail.
      contextOptions:{webgl:{antialias:!globalThis.WebGL2RenderingContext}},
      // A phone draws its translucent parts once, sorted, instead of twice into the weighted layers and a
      // composite over the whole picture (performance_profile.js HANDHELD_FRAME, 2026-12-17).
      orderIndependentTranslucency:(handheld()?HAND_DETAIL:DETAIL).auto.picture.oit});
    const v = this.viewer;
    // The list of providers stands still while the tiles in view change: written anew it restyled the page inside
    // the frame, eleven times in three gestures.
    steadyCredits(v.scene.frameState.creditDisplay);
    // A compiled program stays compiled: a city cell, a deck material or a
    // pick variant that comes back after its last user went is a cache hit,
    // not a 50-1000 ms Direct3D link wait in the middle of a zoom or an edit.
    firstCornerSpeaks(v.scene);
    prepareTranslucency(C,v.scene);
    this.canPrimeSun=prepareShadowTarget(C,v.scene);
    compactShaderKeys(C,v.scene);
    // A phone or tablet browser closes a page that keeps what a desktop page keeps (memory_class.js): there
    // the map keeps less of everything, and lets go of what it holds while something covers it (setResting).
    this.handheld=handheld();
    this.shaderRetention=retainShaderPrograms(v.scene,this.handheld?{limit:HANDHELD.retainedPrograms}:undefined);
    // New programs link beside the frame, not inside it (the map and the airframe camera).
    this.parallelCompile=compileShadersInParallel(C);
    linkSkyBeside(C,v.scene);
    // So do the four that work out the light on a model and round the surveyed trees of a place. The engine links each in
    // the frame that first runs it: with the first aircraft on a phone, which has no warm-up, and in three frames of 0.06,
    // 0.1 and 0.3 to 0.5 s at the first vertiport beside such trees on every device (measured 2026-12-29). A handheld page
    // keeps no unused programs, so there these four, 33 KB of source, are held.
    const environment=prelinkEnvironment(C,v.scene,{hold:this.handheld});
    fillTableLater(C,v.scene,environment);
    rehearseEnvironment(C,v.scene,environment);
    const prepareTerrain=!this.handheld&&globalThis.navigator?.hardwareConcurrency>=8&&direct3D11(v.scene.context?._gl);
    fewerGroundPrograms(C,v.scene.globe);
    this.globeTileRetention=retainGlobeTiles(v.scene,this.parallelCompile,{C:prepareTerrain?C:null});
    v.scene.postRender.addEventListener(()=>this.parallelCompile?.sweep(v.scene.context?._gl));
    // A batch of city tiles is finished one per frame rather than all in the
    // frame it landed: finishing a tile is its GPU upload, its draw commands
    // and its per-feature style, and Cesium OSM Buildings hands over several
    // at once as the camera crosses a city.
    this.tileBudget=budgetTileProcessing(C);
    this.limitFocusUploads=focusUploadBudget(C,v.scene,this.handheld);
    releaseBatchMaterials(C);
    // A vertiport is built round its own middle: not cut in two at a date line it never comes near.
    keepLocalGeometryWhole(C);
    // Per-tile clipping tests Cesium otherwise recomputes for every tile, every frame.
    this.clippingMemo=installClippingMemos(C);
    // A tile of the city is tried against the outlines near it, not against all of them, for every corner.
    this.nearRegions=installNearRegions(C);
    installOutlineStarts(C);
    // The ground a look or a place meets is found in the cell of the height grid it falls in.
    this.gridPick=installGridPick(C);
    this.releaseGeometryWorkers=shareGeometryWorkers(C,v.scene,()=>
      Boolean(this.vertiportLayer?.records?.size||this.routeLayer?.network),this.handheld?2:undefined);
    // Static models (the vertiport facilities) no longer rebuild their scene
    // graph every frame, and tilesets no longer copy their texture counts.
    this.unchangedNodes=skipUnchangedNodeMatrices(C);
    this.textureCounts=shareTextureCounts(C);
    this.staticModels=skipStaticModelEntities(C);
    this.labelBuffers=mapLabelBuffers(C,v);
    // V-World tile bodies are received in a worker, not on the main thread.
    this.offThreadFetch=fetchTilesOffThread(C);
    // Distant photo tiles are refined by the height of what they hold.
    this.detailShaping=shapeTileDetail(C);
    // Thirty frames a second at most, on every device (frame_pace.js, 2026-12-17). Not Cesium's own gate: its
    // loop skips a frame whose interval lands at or under the gate, which at two refreshes of a 60 Hz display is
    // a coin toss between 33 and 50 ms.
    v.targetFrameRate=undefined;
    paceWidget(v);
    // Behind a loading screen only some pictures are drawn in full: the screen in front keeps moving evenly.
    spareCovered(v.scene,()=>this.covers>0&&!(this.covers===1&&this.heldPicture?.covers)&&this.displayResolution?.result?.status!=='sampling');
    v.resolutionScale=1;
    this.displayResolution=new DisplayResolution(v);
    // What a picture costs the graphics card, for the two that decide how many pixels it gets. A handheld page is
    // judged by its frames: its pixels are promised, and a tiled chip puts off work past the end of such a reading.
    this.graphicsTime=this.handheld?null:new GraphicsTime(v.scene);
    v.scene.skyBox.destroy();
    v.scene.skyBox=createStarSkyBox(C,undefined,this.handheld?HANDHELD.starFace:1024);
    applySceneStyle(C, v.scene);
    this.cockpitEnvironment=new CockpitEnvironment(C,v.scene);
    // The sky, the light and the air between (atmosphere_pass.js): nothing until the page
    // says which look it wants. The sun switch is remembered for the look that uses it.
    this.sunEnabled=false;
    // Everything that makes the world round the map: the photographs of the ground, the water, the streets, the woods, what
    // stands on places, the far city, the air (world_layers.js). The two scenes of the flight room stand on the same.
    this.world=new WorldLayers(C,v,{...mapWorld(this,{still:reducedMotion}),onStatus:(layer,status)=>{if(layer==='names')onPlaceLabels(status);}});
    // The first time on a computer the map opens with a plain air; the whole one takes over in one dissolve.
    this.world.air.beforeWhole=()=>{
      if(this.covers>0||this.resting||this.cockpit?.active||this.flightLayer?.sample?.manual)return;
      this.holdPicture(null,{...WHOLE_AIR,report:false,maxWidth:this.handheld?1024:4096,arrived:airIsWhole(()=>this.sceneAtmosphere)});
    };
    this.airflow=new FlightAirflow(C,v.scene,this.handheld);
    // Some fifty short lines under one hovering aircraft: a phone's frame has no room for them.
    this.rotorWash=this.handheld||reducedMotion?null:new RotorWash(C,v.scene);
    this.fleetShadows=new FleetShadows(C,v,{limit:this.handheld?0:OUTLINES});
    // The whole-Earth look (satellite view): star sky, monthly Earth, light and air over it.
    this.spaceScene=new SpaceScene(C,v,{onWarning,restoreImagery:layer=>applyImageryStyle(layer,v.scene.globe.enableLighting),
      starDistance:()=>{
        const target=(this.tracking||this.approaching)&&this.items?.get(this.selected);
        return target?.position?C.Cartesian3.distance(v.camera.positionWC,target.position):undefined;
      }});
    v.clock.clockStep=C.ClockStep.SYSTEM_CLOCK;
    // One building provider shown at a time; only the shown one reports.
    // The map opens on the ground and the city this browser's display settings start from (`opening`: {terrain,
    // buildings, buildingsEnabled}), not on World Terrain and OSM for the seven to ten seconds until the settings
    // arrive - everything loaded by then was thrown away and loaded again on the other ground (2026-11-25).
    this.buildingProvider=['vworld','vworld_3d','vworld_hybrid'].includes(opening?.buildings)?opening.buildings:'osm';
    this.buildingsEnabled=opening?.buildingsEnabled!==false;
    this.buildingAppearance={quality:'balanced',opacity:.9,distance:'auto',tint:'neutral',brightness:1,vworld_height_offset:VWORLD_HEIGHT_OFFSET};
    this.buildings=new BuildingLayer({load:()=>loadOsmBuildings(C),nearMetres:BUILDING_NEAR_HEIGHT,farMetres:BUILDING_FAR_HEIGHT,loadMetres:BUILDING_LOAD_HEIGHT,
      attach:tiles=>{
        tiles.style=buildingStyle(C,appearanceOf(this.buildingAppearance));
        this.osmTiles=tiles;
        // HIGHLIGHT multiplies OSM's baked olive colour by the grey style.
        // Replace it rather than producing dark green silhouettes.
        tiles.colorBlendMode=C.Cesium3DTileColorBlendMode?.REPLACE;
        this.osmBuildingFocus=new BuildingTileFocus(C,tiles);
        this.osmBuildingFocus.setAppearance(this.buildingAppearance);this.osmBuildingFocus.update(v.camera);
        v.scene.primitives.add(tiles);
        tiles.tileFailed.addEventListener(()=>{if(this.buildingProvider==='osm')onBuildings('error','osm');});
      },onStatus:status=>{if(this.buildingProvider==='osm')onBuildings(status,'osm');}});
    this.vworldBuildings=new VWorldBuildingLayer({C,scene:v.scene,groundHeights:points=>this.groundHeights(points),
      onStatus:status=>{if(['vworld','vworld_hybrid'].includes(this.buildingProvider))onBuildings(status,this.buildingProvider);}});
    // Bake the same local datum that live placement will use. A residual translation
    // would force Cesium to rebuild bounding volumes for every streamed region.
    this.vworld3d=new BuildingLayer({load:()=>loadVWorldBuildings(C,{scene:v.scene,lift:this.vworldBuildingLiftAt(this.buildingViewCache?.view)}),nearMetres:BUILDING_NEAR_HEIGHT,farMetres:BUILDING_FAR_HEIGHT,loadMetres:BUILDING_LOAD_HEIGHT,
      attach:tiles=>this.attachPhotoCity(C,v,tiles,onBuildings),
      onStatus:status=>{if(this.buildingProvider==='vworld_3d')onBuildings(status,'vworld_3d');}});
    this.vworld3d.setEnabled(false);
    // False where the map shows no photo buildings: asked again when it does.
    this.placeDocuments=new PlaceDocuments(C,v.scene,(longitude,latitude)=>this.buildingsEnabled&&this.buildingProvider==='vworld_3d'&&
      this.offThreadFetch?.prepareIndex?.(longitude,latitude,this.vworld3d?.tileset?.aerodtTextureCodec??facadeTextureCodec(C,v.scene)));
    this.hybridBuildings=new HybridBuildingCoordinator({C,scene:v.scene,footprints:this.vworldBuildings});
    if(this.buildingProvider!=='osm' || !this.buildingsEnabled)this.applyBuildingProvider();
    configureTerrainStreaming(v.scene.globe);
    this.eyeRest=new EyeRest();this.groundPace=new GroundQueuePace(v.scene.globe);
    // Uniform detail over peak detail: the queue length drives the allowed error.
    this.detail=new TerrainDetail({base:TERRAIN_SCREEN_SPACE_ERROR});this.keptGround=this.handheld?null:new KeptGround(v.scene);this.pendingTiles=0;this.approachDetail=0;this.lastDetail=0;
    v.scene.globe.tileLoadProgressEvent.addEventListener(pending=>{this.pendingTiles=pending;});
    this.surface=new SurfaceReadiness();
    this.terrainSource=['local_dem','conditioned_dem','bare_earth_dem'].includes(opening?.terrain)?opening.terrain:'world_terrain';
    this.openingTerrain=this.terrainSource!=='world_terrain';
    if(this.openingTerrain)this.attachedTerrain=null;      // nothing attached yet: null, until attachTerrain
    this.activeTerrainSource='world_terrain';this.terrainRevision=0;this.onTerrainStatus=onTerrain;
    this.terrain=terrainEnabled ? new TerrainLayer({load:options=>loadWorldTerrain(C,options),
      // A packaged ground wanted from the start is attached in World Terrain's place, not after it
      // (setTerrainSource attaches World Terrain itself if that package cannot be read).
      attach:provider=>{this.worldTerrain=provider;if(this.terrainSource==='world_terrain')this.attachTerrain(provider);
        this.openingGround=this.setTerrainSource(this.terrainSource,{opening:this.openingTerrain});},onStatus:onTerrain}) : null;
    this.buildings.setSurfaceReady(false);this.vworldBuildings.setSurfaceReady(false);
    this.terrainFlat=false;this.savedTerrainProvider=null;this.onTerrainFlat=onTerrainFlat;
    if(!resting)this.terrain?.start();
    v.scene.globe.depthTestAgainstTerrain = true;
    v.scene.screenSpaceCameraController.minimumZoomDistance = 20;
    v.scene.screenSpaceCameraController.maximumZoomDistance = MAP_MAX_ZOOM_DISTANCE_M;
    v.scene.screenSpaceCameraController.enableZoom = false;
    // A lost context cannot be recovered by Cesium; models stop drawing while
    // labels go on, which reads as aircraft vanishing. Name it, so the operator
    // reloads instead of hunting for a setting.
    this.lostGraphics=event=>this.handleGraphicsLoss(event);
    v.canvas.addEventListener('webglcontextlost',this.lostGraphics);
    this.entityScene=new EntityScene(C,v,onWarning);this.items=this.entityScene.items;
    this.entityScene.namesTaken=()=>this.infrastructureLabelFade?.taken;
    this.destinationReport=onDestinationPreparation;
    this.onDestinationPreparation=state=>this.reportDestination(state);
    this.destinationPreparation=new DestinationPreparation(this.entityScene,{onStatus:state=>{
      this.reportDestination(state);
      if(state.phase==='timeout')this.onWarning('주변 지도와 모델을 계속 불러오는 중');
    },
      readView:()=>pendingView(this)||(!this.groundStands()||this.sceneAtmosphere?.bare?'terrain':null)});
    // Display of a path the Live Twin computed; this layer never propagates.
    // An aircraft has a path only while the operator has the twin's prediction
    // switched on: without it the server serves none and none is asked for.
    this.predictAircraft=false;this.predictUam=false;
    this.trajectory=new TrajectoryLayer(C,v,{load:loadTrajectory,onSummary:onTrajectory,onWarning,
      supports:entity=>entity?.kind==='satellite'
        || (this.predictAircraft && entity?.kind==='aircraft')
        || (this.predictUam && entity?.kind==='uam'),
      // Where the object is drawn at this instant, in the twin's own clock, so
      // a predicted path starts on the aircraft and slides along with it.
      anchor:id=>this.displayAnchor(id)});
    // Where the selected UAM has already been. Its own layer because it answers
    // a different question from the prediction and must not replace it: an
    // operator wants the flown path and the projected one on screen together.
    this.flightTrack=new FlightTrackLayer(C,v,{load:loadFlightTrack,onSummary:onFlightTrack,
      supports:entity=>entity?.kind==='uam',
      // Historical samples use the same display-only deck registration as the
      // aircraft model, so the green line cannot appear below it near a deck.
      surfaceOffset:(reference,position)=>this.vertiportLayer?.surfaceOffset(reference,position)??0,
      surfaceRevision:references=>references.map(reference=>
        this.vertiportLayer?.surfaceVersion(reference.vertiport_id)??'unplaced').join('|'),
      // The flown line ends on the aircraft, the way the predicted one starts
      // on it: the twin's track always lags a few seconds, and without this the
      // line stops short and jumps forward each time it is asked again.
      anchor:id=>this.displayAnchor(id)});
    // People boarding and alighting across the day's decks. Off until a day is
    // being replayed, and bounded: a fixed pool of bodies spent on the walks
    // nearest the camera, so eighteen busy decks cost what one does.
    this.scenarioPassengers=new ScenarioPassengerLayer(C,v.scene,{load:loadScenarioPassengers,
      // A handheld page draws the people and parked carriers of a deck only from close by, and fewer of them.
      budget:(handheld()?HAND_DETAIL:DETAIL).auto.aircraft.people,visible_m:(handheld()?HAND_DETAIL:DETAIL).auto.decks.carriers,
      assets:id=>this.entityScene.assets?.get(id) ?? null,warning:this.onWarning,
      displayAnchor:()=>{const samples=this.entityScene.samples;
        return samples.hasClockRate?{time:samples.clockTime(performance.now()),epoch:samples.epoch}:null;}});
    // Simulation infrastructure drawn from server layouts; no definitions live here.
    // A sample that could not be measured comes back as null, not as the
    // ellipsoid: the layers put what the map is showing there in its place and
    // ask again (2026-11-23: a failed tile buried whole vertiports at zero).
    // Both pages hold their vertiports and the corridors between them in the same module (vertiport_world.js).
    this.vertiports=new VertiportWorld(C,v,{groundHeights:points=>this.groundHeights(points,{failed:null}),routes:true,
      onPlaced:(id,info)=>this.onVertiportPlaced?.(id,info),handheld:this.handheld,labelBuffers:this.labelBuffers,
      tilesets:()=>[this.buildings?.tileset,this.vworld3d?.tileset],
      onCleared:(cleared,overlaps)=>this.vworldBuildings?.setCleared?.(cleared,overlaps)});
    this.vertiportLayer=this.vertiports.layer;this.routeLayer=this.vertiports.routes;
    this.onVertiportPlaced=null;
    this.entityScene.surfaceOffset=(reference,position)=>this.vertiportLayer.surfaceOffset(reference,position);
    // Ordinary background rigs wait for the map. stageOpening can prepare a single watch rig sooner.
    this.entityScene.viewLoaded=()=>!(this.covers>0)&&v.scene.globe.tilesLoaded&&!pendingView(this,{includeFleet:true});
    // Once its replacement model is here the cover waits for that model
    // too (aircraftReady), even when the last tile is already on screen.
    this.entityScene.busySelection=upgrade=>Boolean(this.heldPicture?.watch&&this.covers===1&&
      (this.pendingTiles>48||upgrade?.model));
    this.entityScene.deferAnchors=()=>this.watchActive&&this.covers>0;
    this.scenarioPassengers.deckTop=id=>this.vertiportLayer.deckTop(id);
    // The terminal draws its own people from the same catalogue the day's
    // boarding walks use, so there is one body model in the build.
    this.vertiportLayer.personAsset=id=>this.entityScene.assets?.get(id)??null;
    this.vertiportLayer.onWarning=this.onWarning;
    // The stand cable of a charging aircraft leaves the cabinet body the
    // vertiport layer placed, so the cable layer asks it where that is.
    this.entityScene.chargerCabinet=connection=>this.vertiportLayer.chargerCabinet(connection);
    this.scenarioPassengers.chargingGrip=pose=>this.entityScene.chargingGrip(pose);
    // The origin-destination pairs a multi-flight setup is working with. They
    // are drawn well above the decks so they read as a network of demand
    // rather than as anything an aircraft would fly.
    this.pairLayer=new PairLayer(C,v,{placeOf:id=>{
      const frame=this.vertiportLayer.records.get(id)?.layout?.frame;
      if(!frame||!Number.isFinite(frame.longitude)||!Number.isFinite(frame.latitude))return null;
      const top=this.vertiportLayer.deckTop(id);
      return {longitude:frame.longitude,latitude:frame.latitude,height:Number.isFinite(top)?top:(frame.altitude_m??0)};
    }});
    this.demandEditor=null;this.scrap=null;
    // Airspace is drawn only when switched on; the collection waits until then.
    this.airspaceLayer=new AirspaceLayer(C,v);
    // One planned flight and the aircraft flying it; empty until a plan is made.
    this.flightLayer=new FlightLayer(C,v,{assets:id=>this.entityScene.assets?.get(id) ?? null,onWarning:this.onWarning,deferLabelLayout:true,
      watchBytes:this.offThreadFetch?.watchBytes,
      chargerCabinet:connection=>this.vertiportLayer.chargerCabinet(connection)});
    if(this.vertiportLayer.facilityDetail)this.vertiportLayer.facilityDetail.liftAt=position=>{
      const layer=this.flightLayer, lift=layer?.passengers?.lift??layer?.turnaround?.people?.lift;
      if(lift && C.Cartesian3.distance(lift.position,position)<6)return lift.opening;
      for(const car of this.scenarioPassengers.lifts)if(C.Cartesian3.distance(car.position,position)<6)return car.opening;
      return 0;
    };
    this.routeEditor=null;this.vertiportEditor=null;
    this.groundPick=null;this.pickMoveDirty=false;
    this.motion = new CameraRangeMotion(); this.scratch = new C.Cartesian3();
    // What is drawn glides to where the input has put the camera (camera_glide.js): a drag, a wheel or a key
    // still moves the camera at once, and the view follows it gradually and no faster than a set rate. Cesium
    // reads the mouse at the start of a frame, before anything here runs, so that is where the camera is put
    // back at its goal.
    this.cameraGlide=new CameraGlide();this.reducedMotion=reducedMotion;
    this.manualCameraInertia=true;this.pendingWheelPixels=0;
    // The fingers on the map (touch_hand.js). Two of them zoom, on every map, eased over a few frames; and while
    // the last hand on the map was a finger the view is drawn gliding with a finger's own settings (glideCamera)
    // and a flick on the monitoring map keeps some of its momentum (takeTouch).
    this.touchHand=new TouchHand();this.fingers=false;this.touchRect=null;
    // What a drag takes hold of is known before it begins, so its first frame does not wait for the graphics card
    // (pointer_depth.js). A handheld page keeps no depth to ask, and no pointer rests on it.
    this.pointerDepth=this.handheld?null:new PointerDepth(v.scene);
    // The engine keeps the camera off the ground where it is now, not where it was before a cut (camera_surface.js):
    // asked right before the input is read, with the camera back at its goal by then.
    lookBelowFirst(v.scene);
    {const glide=this.cameraGlide,pointer=this.pointerDepth,scene=v.scene,initializeFrame=scene.initializeFrame;
      if(typeof initializeFrame==='function')scene.initializeFrame=function(...args){glide.restore(this.camera);pointer?.arrive();return initializeFrame.apply(this,args);};}
    // The time a frame shows (frame_clock.js) is read where the frame begins, before the clock tick, the data sources
    // and the passes whose cost changes from frame to frame; frame() places everything that moves at it.
    this.frameClock=new FrameClock();this.frameShown=null;
    {const globe=this,scene=v.scene,begin=scene.initializeFrame;
      if(typeof begin==='function')scene.initializeFrame=function(...args){
        globe.frameShown=globe.frameClock.read(performance.now());
        const begun=begin.apply(this,args);
        // What the page moves itself (a flight, picture_steps.js) steps here: after the input, before anything is drawn.
        globe.pictures?.begin(globe.frameShown);
        return begun;
      };}
    // What the render budget is told about the frames (render_budget.js): the display's refresh period, read from the
    // frames' own stamps, and the main thread's time for the last frame drawn, from its beginning to the end of its
    // drawing. A frame that fills its interval with main-thread work is not made faster by fewer pixels.
    this.frameInfo={shown:NaN,raw:NaN,periodMs:undefined,cpuMs:undefined};
    v.scene.postRender.addEventListener(()=>{
      const raw=this.frameClock?.raw,end=performance.now(),info=this.frameInfo;
      if(Number.isFinite(raw))info.cpuMs=end-raw;
      this.timing.complete(raw,info.preRender,end,info.periodMs,this.pendingTiles);
      if(this.beadWarm)this.primeWatchBead(end);
      // Allocate only on a covered, realistic desktop watch with actual
      // traffic. Use a finished frame's camera without adding a shadow pass.
      if(this.canPrimeSun&&this.watchActive&&this.covers>0&&this.items?.size&&
         this.sceneAtmosphere?.active&&!this.handheld&&!this.leanBudget&&!littleMemory()&&
         this.performanceOptions?.preset!=='fleet'&&!this.is2D()){
        this.canPrimeSun=false;
        this.cockpitEnvironment?.prepareExterior();
      }
      // Not in the middle of a drag, nor beside an aircraft the camera turns about: nothing is taken hold of there.
      this.pointerDepth?.ask(this.pointerDragged||this.tracking||this.flightAnchor?undefined:this.pointerClientX,this.pointerClientY);
    });
    this.center = new C.Cartesian2();this.pixelScratch = new C.Cartesian2();this.lastSurface=0; this.lastLod = 0;
    // tracking: the picked object, not the globe, is the camera's centre of rotation.
    this.tracking = false;this.focusRange = 0;this.focusSize = 0;
    // Where a followed simulation flight is, while one is being followed. It is
    // the camera's centre of rotation in the same way a tracked object is, so
    // the zoom distance and the terrain clamp both measure against it.
    this.flightAnchor = null;
    // The three standing views of the aircraft in the middle: overhead, its own camera, the eye on a deck.
    this.watchView = new WatchView(this);
    // Scene mode: the globe or a north-up map. A transition owns the camera
    // until it settles; input during one is ignored rather than cutting it short.
    this.sceneMode='3d';this.modeToken=0;this.modeTransition=null;this.onMode=onMode;this.onView=onView;
    v.scene.completeMorphOnUserInput=false;
    v.screenSpaceEventHandler.setInputAction(event => this.press(event.position), C.ScreenSpaceEventType.LEFT_CLICK);
    // While a placement is armed the right button opens the placement tools
    // where the operator is looking instead of doing nothing.
    v.screenSpaceEventHandler.setInputAction(event => this.press(event.position,'handleRightClick'), C.ScreenSpaceEventType.RIGHT_CLICK);
    v.screenSpaceEventHandler.setInputAction(event=>{
      const {x,y}=event.endPosition;
      if(this.hoverPointer?.x!==x || this.hoverPointer?.y!==y){
        this.hoverPointer={x,y};this.hoverDirty=true;this.pickMoveDirty=true;
      }
    },C.ScreenSpaceEventType.MOUSE_MOVE);
    v.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    this.onWheel=event => {
      event.preventDefault();this.fingers=false;
      if(this.manualCameraInertia===false && event.momentum)return;
      if(this.cockpit?.active){this.cockpit.zoom(event.deltaY,event.deltaMode);return;}if(this.transitioning || this.entryActive)return;
      if(this.watchView?.view){this.watchView.zoom(Math.exp(event.deltaY*(event.deltaMode?40:1)*WATCH.wheel));return;}
      this.takeOver();this.destinationPreparation?.cancel();this.clearHover();v.camera.cancelFlight();this.settleRide();
      if(this.manualCameraInertia===false)this.queueWheelZoom(event);
      else this.motion.wheel(this.range(), -event.deltaY, {minimum:this.minimumRange(),maximum:this.maximumZoomDistance});
    };
    this.onPointerDown=event=>{
      this.takeTouch(event);
      if(this.cockpit?.active || this.watchView?.view || this.transitioning || this.entryActive)return;
      this.cancelExteriorPullback();this.chase?.handTaken();this.takeOver();
      this.pendingWheelPixels=0;this.destinationPreparation?.cancel();this.clearHover();this.motion.cancel();v.camera.cancelFlight();
      this.wentDownAt=this.motion.now();this.settleApproach();
      this.beginCameraDrag(event);
    };
    // Cesium captures the pointer on press, so this also marks drag deltas delivered after leaving the canvas.
    this.onCameraDrag=event=>this.observeMapPointer(event);
    this.onCameraDragEnd=event=>{this.liftTouch(event);this.endCameraDrag(event.pointerId);};
    this.onPointerLeave=()=>{this.pointerDragged=false;this.pointerClientX=this.pointerClientY=undefined;this.clearHover();};
    // Keep the native menu from covering map details or placement tools.
    // RIGHT_CLICK (not RIGHT_DOWN) leaves right-button camera drags intact.
    this.onContextMenu=event=>event.preventDefault();
    v.canvas.addEventListener('contextmenu',this.onContextMenu);
    v.canvas.addEventListener('wheel',this.onWheel,{passive:false});
    v.canvas.addEventListener('pointerdown',this.onPointerDown);
    v.canvas.addEventListener('pointermove',this.onCameraDrag);
    v.canvas.addEventListener('pointerleave',this.onPointerLeave);
    window.addEventListener('pointerup',this.onCameraDragEnd,true);
    window.addEventListener('pointercancel',this.onCameraDragEnd,true);
    v.canvas.addEventListener('lostpointercapture',this.onCameraDragEnd);
    window.addEventListener('blur',this.onCameraDragEnd);
    this.keyboard=new KeyboardNavigation({enabled:()=>this.keyboardAvailable(),
      height:()=>v.camera.positionCartographic.height-(v.scene.globe.getHeight(v.camera.positionCartographic)??0),
      move:step=>this.moveKeyboard(step)});
    this.removeFrame=v.scene.preRender.addEventListener(()=>this.frame());
    // Route markers are drawn at a size on the ground, so they are re-sized
    // whenever the camera moves: zooming out shrinks them with the map, and a
    // tilt counts as much as a zoom because it changes how far away they are.
    if(v.camera.changed){
      v.camera.percentageChanged=.02;
      this.removeCameraChange=v.camera.changed.addEventListener(()=>this.updateGroundScale());
    }
    // Drawn while it can be seen: not in a hidden tab, and not while the page says that
    // something opaque covers all of it (setResting). A cockpit or a recording keeps it.
    this.resting=resting;
    this.onVisibility=()=>this.syncVisibility();
    document.addEventListener('visibilitychange',this.onVisibility);
    // The first drawn frame already stands where the map opens: the ground asked for first is the ground that is shown.
    this.overview={region:'seoul',ports:null};
    this.opening=new MapOpening(C,v);
    v.camera.setView(this.overviewPose());
  }
  handleGraphicsLoss(event) {
    event?.preventDefault?.();
    if(this.contextLost||this.viewer.isDestroyed?.())return;
    this.contextLost=true;
    this.syncVisibility();
    const message='3D 지도 연결이 끊겼습니다. 다시 시도하면 페이지를 새로고침합니다.';
    this.onGraphicsLost?.(message);
    this.onWarning(message);
  }
  syncVisibility() {
    const v=this.viewer;
    this.timing.breakContinuity();
    // Even a restored WebGL context no longer owns this viewer's objects.
    // A tab return or a second studio must not restart those draws.
    if(this.contextLost){v.useDefaultRenderLoop=false;return;}
    const draw=!document.hidden&&!(this.resting&&!this.cockpit?.active&&!this.recorder);
    if(v.useDefaultRenderLoop!==draw)v.useDefaultRenderLoop=draw;
    if(draw){this.lastLod=0;this.timing.previous=null;v.resize();v.scene.requestRender();}
    // Read the display period again on return, possibly on a different display.
    else{this.pendingWheelPixels=0;this.frameClock?.resetPeriod?.();}
  }
  async imagery() {
    this.imageryStatus='loading';
    const C = this.C;
    try {
      const {provider,fallback,local}=await loadImageryProvider(
        ()=>C.ArcGisMapServerImageryProvider.fromUrl('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer'),
        ()=>C.TileMapServiceImageryProvider.fromUrl(C.buildModuleUrl('Assets/Textures/NaturalEarthII')))
        .catch(()=>({provider:coarseWorldImagery(C),fallback:true,local:true}));
      if(this.viewer.isDestroyed())return;
      if(fallback)this.onWarning('고해상도 영상 연결 실패, Natural Earth 영상으로 표시');
      this.removeImageryError?.();
      const layers=this.viewer.imageryLayers, layer=layers.addImageryProvider(provider);
      this.removeImageryError=recoverImageryTiles(provider,{
        requestRender:()=>this.viewer.scene.requestRender(),
        onRootGap:()=>{
          if(local || this.worldOverview || this.viewer.isDestroyed())return;
          this.worldOverview=layers.addImageryProvider(coarseWorldImagery(C),layers.indexOf(layer));
          this.worldOverview.aerodtRole='world_overview';
        },
        onFailure:()=>{
          if(this.imageryStatus==='error')return;
          this.imageryStatus='error';this.onWarning('지구 영상 일부 불러오기 실패, 연결 확인 필요');
        },
      });
      // The base is in: the chosen Korean layers go on top of it now.
      this.world.setBase(layer,{photo:!fallback});
      this.imageryStatus='ready';
    } catch { this.imageryStatus='error';this.onWarning('지구 영상 로드 실패, 기본 타원체로 표시'); }
    void this.placeLabels.setEnabled(this.placeNamesEnabled??true);
  }
  // The programs the first zoom into a city, the first deck and the first hover
  // would otherwise compile in front of the operator, compiled now behind the
  // loading screen instead: the footprint shader with its hybrid mask, the
  // corridor fill, the textured deck and cladding, and the pick variants of
  // everything on screen. Resolves when they are drawn and taken away again.
  warmUpShaders(onPass) {
    const C=this.C,v=this.viewer;
    if(!v || v.isDestroyed?.())return Promise.resolve({primitives:0,picked:false,frames:0,failed:[],ms:0});
    this.vertiports?.keepKinds();
    let image=null;
    const deckImage=()=>image??=warmUpImage();
    // The view the map opens on stands last: with the horizon in it, it compiles the surface programs the first tilt
    // otherwise pays for (measured 0.9 s), and the first hover after the opening picks whatever stands there (measured:
    // 14 pick variants in one 570 ms hover when this view had not been picked before).
    const flights=flightShaderModels(this.entityScene.assets,this.entityScene.items.values(),id=>this.entityScene.scaleOf(id,true));
    const views=[{...HOME_VIEW,height:12000,pitch:-50},
      ...(flights.length?[{...HOME_VIEW,height:700,pitch:-45}]:[]),this.overviewPlace()];
    // The per-instance attributes the Entity API gives its batches, in the
    // order it gives them (the order is part of the program): a fill batch
    // carries show, distance and colour; an outline batch show, colour and
    // distance; a material batch show and distance; the route corridor
    // colour and distance.
    const far=()=>new C.DistanceDisplayConditionGeometryInstanceAttribute(0,1e7);
    const show=()=>new C.ShowGeometryInstanceAttribute(true);
    const white=()=>C.ColorGeometryInstanceAttribute.fromColor(C.Color.WHITE);
    const fill=()=>({show:show(),distanceDisplayCondition:far(),color:white()});
    const outlined=()=>({show:show(),color:white(),distanceDisplayCondition:far()});
    const material=()=>({show:show(),distanceDisplayCondition:far()});
    const corridor=()=>({color:white(),distanceDisplayCondition:far()});
    // A polyline is built around the origin like the boxes (the warm-up
    // places it) and needs the vertex format of the appearance that draws it:
    // a coloured line has positions only, a material line carries texture
    // coordinates for the dashes.
    const line=vertexFormat=>({position,edge})=>new C.PolylineGeometry({positions:[position,new C.Cartesian3(position.x+edge,position.y,position.z)],width:2,
      vertexFormat,arcType:C.ArcType?.NONE});
    const facility=kind=>({url:`/visual-assets/procedural/vertiport_facilities/${kind}.glb?v=${FACILITY_VERSION}`,
      customShader:this.vertiportLayer?.facilityDetail?.shader});
    return warmUpShaders({C,scene:v.scene,views,onPass,appearanceBatch:3,appearances:[
      // The city: opaque, unpicked, one colour per building.
      {name:'footprint',allowPicking:false,appearance:()=>footprintAppearance(C,this.vworldBuildings?.uniforms??{})},
      // Route corridors and the deck's own primitives while it is being placed.
      {name:'corridor',attributes:corridor,appearance:()=>new C.PerInstanceColorAppearance({flat:true,translucent:true,closed:false})},
      {name:'preview-deck',textured:true,appearance:()=>texturedAppearance(C,deckImage())},
      {name:'pilot-deck',textured:true,allowPicking:false,appearance:()=>pilotAppearance(C)},
      {name:'pilot-signs',textured:true,appearance:()=>pilotSignAppearance(C)},
      // The far towers of the city beyond the photographed circle.
      skylineSample(C),
      {name:'preview-cabinet',textured:true,appearance:()=>texturedAppearance(C,deckImage(),1,{closed:true})},
      // Entity batches: the platform mass, FATO columns and their outlines,
      // the clad walls and painted deck, each as drawn and as faded for an edit.
      {name:'platform',attributes:fill,appearance:()=>new C.PerInstanceColorAppearance({translucent:false,closed:true})},
      {name:'platform-faded',attributes:fill,appearance:()=>new C.PerInstanceColorAppearance({translucent:true,closed:true})},
      // The stand cable and its plug: a colour per instance, nothing else, and
      // never picked (charging_cables.js).
      {name:'cable',allowPicking:false,attributes:()=>({color:white()}),appearance:()=>cableAppearance(C)},
      // The colonnade, terrace and steps under a building: shown or not, and a
      // colour (vertiport_base.js). Faded for the building being edited.
      {name:'base',attributes:()=>({show:show(),color:white()}),appearance:()=>new C.PerInstanceColorAppearance({translucent:false,closed:true})},
      {name:'base-faded',attributes:()=>({show:show(),color:white()}),appearance:()=>new C.PerInstanceColorAppearance({translucent:true,closed:true})},
      // What stands on a deck and its glass (vertiport_deck_kit.js).
      ...(this.vertiportLayer?.deckKits&&!this.vertiportLayer.deckKits.direct?[false,true].map(sheer=>this.vertiportLayer.deckKits.sample(sheer)):[]),
      // An open (not closed) solid is lit face-forward: its own program.
      {name:'open',attributes:fill,appearance:()=>new C.PerInstanceColorAppearance({translucent:false,closed:false})},
      {name:'open-faded',attributes:fill,appearance:()=>new C.PerInstanceColorAppearance({translucent:true,closed:false})},
      {name:'outline',outline:true,attributes:outlined,appearance:()=>new C.PerInstanceColorAppearance({flat:true,translucent:false,renderState:{lineWidth:1}})},
      {name:'outline-faded',outline:true,attributes:outlined,appearance:()=>new C.PerInstanceColorAppearance({flat:true,translucent:true,renderState:{lineWidth:1}})},
      {name:'wall',textured:true,attributes:material,appearance:()=>texturedAppearance(C,deckImage())},
      {name:'wall-faded',textured:true,attributes:material,appearance:()=>texturedAppearance(C,deckImage(),1,{translucent:true})},
      // Route lines, plain and dashed.
      {name:'polyline',geometry:line(C.PolylineColorAppearance?.VERTEX_FORMAT),attributes:fill,appearance:()=>new C.PolylineColorAppearance({translucent:true})},
      {name:'polyline-dash',geometry:line(C.PolylineMaterialAppearance?.VERTEX_FORMAT),attributes:material,appearance:()=>new C.PolylineMaterialAppearance({translucent:true,material:C.Material.fromType('PolylineDash',{color:C.Color.WHITE,dashLength:16})})},
    ],collections:[
      // A building, the kit on its deck and the kit's glass, as they go to the card (vertiport_solid.js).
      ...(this.vertiportLayer?.bases?.direct?[{name:'building',collection:()=>this.vertiportLayer.bases.sample()}]:[]),
      ...(this.vertiportLayer?.deckKits?.direct?[false,true].map(sheer=>({name:sheer?'deck-glass':'deck-kit',collection:()=>this.vertiportLayer.deckKits.sample(sheer)})):[]),
      // The entity layers' points and markers, opaque and translucent: an
      // aircraft point fades by distance (a fade that changes nothing would
      // leave the program without its fade: the values must differ from 1);
      // a route node or vertiport marker shares its collection with those
      // and adds a display distance; a marker image is rotated.
      {name:'points',collection:({edge})=>{
        const points=new C.PointPrimitiveCollection(),fade=new C.NearFarScalar(0,.9,1e12,.9);
        points.add({position:new C.Cartesian3(0,0,0),pixelSize:8,color:C.Color.WHITE,translucencyByDistance:fade});
        points.add({position:new C.Cartesian3(edge,0,0),pixelSize:8,color:C.Color.WHITE.withAlpha(.5),translucencyByDistance:fade});
        return points;}},
      {name:'markers',collection:({edge})=>{
        const points=new C.PointPrimitiveCollection(),fade=new C.NearFarScalar(0,.9,1e12,.9),within=new C.DistanceDisplayCondition(0,1e7);
        points.add({position:new C.Cartesian3(0,0,0),pixelSize:9,color:C.Color.WHITE,translucencyByDistance:fade});
        points.add({position:new C.Cartesian3(edge,0,0),pixelSize:9,color:C.Color.WHITE,disableDepthTestDistance:0,distanceDisplayCondition:within});
        points.add({position:new C.Cartesian3(0,edge,0),pixelSize:9,color:C.Color.WHITE.withAlpha(.5),disableDepthTestDistance:0,distanceDisplayCondition:within});
        return points;}},
      {name:'billboards',collection:({edge})=>{
        const billboards=new C.BillboardCollection(),fade=new C.NearFarScalar(0,.9,1e12,.9);
        billboards.add({position:new C.Cartesian3(0,0,0),image:deckImage(),rotation:.3,color:C.Color.WHITE,translucencyByDistance:fade});
        billboards.add({position:new C.Cartesian3(edge,0,0),image:deckImage(),rotation:.3,color:C.Color.WHITE.withAlpha(.5),translucencyByDistance:fade});
        return billboards;}},
    ],models:[
      // Distant/underground anchors do not compile the near-ground atmosphere
      // variants. Carry the actual rigs through the near view while loading.
      ...flights,
      // The cabinet and shelter every deck stands, as drawn and as faded.
      {name:'charger',...facility('charging_station'),color:C.Color.WHITE.withAlpha(1)},
      {name:'shelter',...facility('boarding_pavilion'),color:C.Color.WHITE.withAlpha(1)},
      {name:'charger-faded',...facility('charging_station'),color:C.Color.WHITE.withAlpha(.3)},
      {name:'shelter-faded',...facility('boarding_pavilion'),color:C.Color.WHITE.withAlpha(.3)},
      // The lounge at a stand (2026-11-23): its glazing is a program of its own.
      {name:'lounge',...facility('gate_lounge'),color:C.Color.WHITE.withAlpha(1)},
      {name:'lounge-faded',...facility('gate_lounge'),color:C.Color.WHITE.withAlpha(.3)},
    ]}).then(result=>{this.shaderWarmUp=result;return result;});
  }
  // Whether the ground of this view is there, or nothing of it is missing but pictures that are late. A tile that has
  // arrived is there once its graphics program is: until then the sky shows through, or a coarser tile stands for it.
  groundStands() {
    const {globe}=this.viewer.scene;
    return (globe.tilesLoaded||onlyLatePictures(this.C,globe))&&!this.globeTileRetention?.late?.();
  }
  // Warm the ID pass for a real visible marker. A pick is itself a render:
  // never start one inside a postRender callback or wait on the readback.
  async prepareWatchPick(signal) {
    await Promise.resolve();
    const {viewer:v,C}=this;
    if(signal?.aborted||!this.watchActive||!this.covers||v.isDestroyed?.()||!v.scene?.pickAsync||
      !v.scene.context?.webgl2||!C.DrawCommand?.prototype.aerodtParallelCompile)return;
    const {clientWidth:w,clientHeight:h}=v.canvas;
    for(const item of this.entityScene.items.values()){
      if(item.entity.kind!=='uam'||item.entity.source!=='scenario'||!item.position||item.lod==='hidden')continue;
      const at=C.SceneTransforms.worldToWindowCoordinates(v.scene,item.position);
      if(!at||!(at.x>=0&&at.x<w&&at.y>=0&&at.y<h))continue;
      // The route and port IDs are present under the cover. The beads
      // appear later with the routes' fade, so their ID draw is still absent.
      const draw=this.entityScene.far?.prepareBeadDraw?.();
      if(draw)this.beadWarm={signal,draw,until:performance.now()+3600};
      await v.scene.pickAsync(at,PICK_SLACK_PX,PICK_SLACK_PX);
      return;
    }
  }
  // Use the real bead draw, including Cesium's log-depth variant. All
  // batches share the same shader. No extra pick render or GPU readback.
  primeWatchBead(now) {
    const state=this.beadWarm,scene=this.viewer.scene;
    if(state.signal?.aborted||!this.watchActive||(!this.covers&&!this.freeWatchMap())||now>=state.until){
      this.beadWarm=null;return;
    }
    const {draw}=state,frame=scene.frameState;
    const actual=frame.useLogDepth?draw.derivedCommands?.logDepth?.command??draw:draw;
    const shader=actual.derivedCommands?.picking?.pickCommand?.shaderProgram;
    const compiler=this.C.DrawCommand?.prototype.aerodtParallelCompile;
    try{
      if(shader&&!shader.isDestroyed?.()&&compiler?.warm?.(scene.context._gl,shader,frame.frameNumber)===false)return;
    }catch{/* An optional warm-up must never interrupt the frame. */}
    this.beadWarm=null;
  }
  // `inView`: somebody looks at the map while it is waited for, no cover stands over it.
  waitForInitialView({inView=false,openingRig,warmPick=false,...options}={}) {
    if(options.includeFleet&&!options.follow)this.routeLayer?.prepareOpeningLabels?.({handheld:this.handheld,inReach:this.watchActive});
    const firstTile=this.buildingStreamingDiagnostics?.loaded??0;
    let rigDeadline,cityDeadline;
    const openingCity=warmPick?this.cityArrival:null;
    if(!inView)this.coverMap(1);
    return waitForInitialView({scene:this.viewer.scene,...options,read:()=>{
      const stands=this.groundStands();
      if(!stands&&!this.spaceScene?.active)this.vworldImagery?.deferStalledTiles();
      let pending=pendingView(this,options);
      if(warmPick&&stands&&!pending&&!this.sceneAtmosphere?.bare){
        warmPick=false;
        // Optional work. A lost context or an unsupported readback leaves
        // the same on-demand path available to the actual click.
        this.prepareWatchPick(options.signal).catch(()=>{});
      }
      if(stands&&!pending&&!this.sceneAtmosphere?.bare){
        const now=performance.now();
        if(openingRig?.pending){
          rigDeadline??=now+3200;
          if(now<rigDeadline)pending='preparing';
        }
        if(openingCity?.preparingBlocks){
          // This wait overlaps the rig, and never holds an interactive cut.
          cityDeadline??=now+1200;
          if(now<cityDeadline)pending='preparing';
        }
      }
      return {
        imagery:this.imageryStatus,
        terrain:!this.terrain?'ready':this.terrain.tileError?'error':this.terrain.ready?'ready':this.terrain.lastStatus || 'loading',
        tilesLoaded:stands&&!this.sceneAtmosphere?.bare,
        ground:!stands&&!pending?groundProgress(this):undefined,
        pending,tiles:pending==='buildings'?Math.max(0,(this.buildingStreamingDiagnostics?.loaded??0)-firstTile):0
      };
    }}).finally(()=>{if(!inView)this.coverMap(-1);});
  }
  // Mostly a cover stands over the map while a view is waited for: nobody sees a long frame of it, and the cover lifts the sooner
  // the more each frame gets done. Counted, because one wait may begin before another has ended.
  coverMap(change,watch=false) {
    this.covers=Math.max(0,(this.covers??0)+change);
    const covered=this.covers>0;
    // A held still hides the destination but another press must still get
    // through. Only a full loading screen can spend the opening tile budget.
    const interactive=this.covers===1&&(watch||this.heldPicture?.covers);
    if(!covered||interactive){
      this.cityArrival?.endBlockTrial?.();
      this.globeTileRetention?.finishOverview?.();
    }
    // The opening screen can paint several decks synchronously. On a live
    // switch keep the worker, nearest-first staging and gradual retirement.
    this.vertiports?.cover(covered&&!interactive);
    this.parallelCompile?.cover?.(this.viewer?.scene?.context?._gl,covered&&!interactive);
    if(this.viewer?.scene)this.viewer.scene.aerodtCovered=covered;   // aircraft then appear without small turns (stageAirframe)
    this.tileBudget?.allow(covered&&!interactive?COVERED_TILE_MS:undefined);
  }
  // A live camera keeps following the aircraft. Do not reset the stability
  // window on tracking motion or let an optional map layer strand a pilot.
  async waitForActiveView({timeoutMs=8000,...options}={}) {
    try{
      await this.waitForInitialView({...options,timeoutMs,stableMs:180,follow:true});
    }catch(error){
      if(error.name!=='TimeoutError'||options.signal?.aborted||options.isCurrent?.()===false)throw error;
      this.onWarning('주변 지도와 모델을 계속 불러오는 중');
    }
  }
  // The camera is already following the first sample. Load this view during
  // the model's first draw. A late building can time out, an aircraft cannot
  // be shown without a frame from the current plan.
  async waitForFlightView({signal,inView,isCurrent=()=>true,onStage}={}) {
    const flight=this.flightLayer,generation=flight.modelLoadGeneration;
    const current=()=>isCurrent()&&this.flightLayer===flight&&flight.plan&&flight.modelLoadGeneration===generation;
    const waiting=new AbortController(),stop=()=>waiting.abort();
    if(signal?.aborted||!current())throw new DOMException('Scene replaced','AbortError');
    signal?.addEventListener('abort',stop,{once:true});
    if(!inView)this.coverMap(1);
    try{
      let aircraft=false,view;
      await Promise.all([
        flight.waitForFrame({signal:waiting.signal,onProgress:(step,materials)=>{
          aircraft=step==='aircraft';
          onStage?.(step,aircraft?view:materials);
        }}),
        this.waitForActiveView({signal:waiting.signal,inView:true,isCurrent:current,onStatus:(_,state)=>{
          view=state;
          if(aircraft)onStage?.('aircraft',view);
        }}),
      ]);
      if(waiting.signal.aborted||!current())throw new DOMException('Scene replaced','AbortError');
    }finally{
      stop();
      signal?.removeEventListener('abort',stop);
      if(!inView)this.coverMap(-1);
    }
  }
  setPlaceNamesEnabled(enabled) {
    this.placeNamesEnabled=enabled;
    if(this.resting&&!this.imageryStatus)return;
    return this.placeLabels.setEnabled(enabled);
  }
  // The page has covered the whole map with something opaque (the home screen, a studio)
  // and nothing is being prepared behind it: no frames until it is uncovered. Tiles,
  // models and the camera stay as they are, so coming back is immediate.
  setResting(resting) {
    resting=Boolean(resting);if(resting===this.resting||!this.viewer||this.viewer.isDestroyed?.())return;
    this.resting=resting;
    if(!resting&&!this.terrain?.lastStatus)this.terrain?.start();
    this.onVisibility?.();
    if(resting){this.endWatchView();this.portRequests?.release();}
    if(resting&&this.handheld)this.releaseForRest();
  }
  // A handheld page cannot keep the map's tiles while a studio builds its own scene over it (memory_class.js).
  // Covered, the map gives back what it can load again: the ground's tiles and pictures and the buildings' tiles.
  // Cesium lets go of what a frame did not use, so one frame is drawn looking away from the Earth with nothing
  // allowed to stay; the camera is then put back and nothing more is drawn until the map is uncovered, where its
  // view loads as a first view does. The desktop keeps everything, so coming back there stays immediate.
  releaseForRest() {
    if(this.contextLost)return false;
    const C=this.C,v=this.viewer,scene=v?.scene,camera=scene?.camera,globe=scene?.globe;
    if(!camera||this.cockpit?.active||this.recorder||!(v.canvas?.clientWidth>0&&v.canvas?.clientHeight>0))return false;
    const kept=['position','direction','up','right'].map(key=>[key,C.Cartesian3.clone(camera[key])]);
    const cache=globe?.tileCacheSize;
    this.releasing=true;
    try{
      // Straight up from where the camera stands: in its own frame that is away from the planet's centre, or the
      // local vertical while it follows something.
      const own=C.Matrix4.equals(camera.transform,C.Matrix4.IDENTITY);
      const out=own?C.Cartesian3.normalize(camera.position,new C.Cartesian3()):new C.Cartesian3(0,0,1);
      const side=C.Cartesian3.cross(out,Math.abs(out.z)<.9?C.Cartesian3.UNIT_Z:C.Cartesian3.UNIT_X,new C.Cartesian3());
      C.Cartesian3.normalize(side,side);
      camera.direction=out;camera.right=side;camera.up=C.Cartesian3.cross(side,out,new C.Cartesian3());
      if(globe)globe.tileCacheSize=0;
      const primitives=scene.primitives;
      for(let i=0;i<primitives.length;i++)primitives.get(i)?.trimLoadedTiles?.();
      scene.render();
      return true;
    }catch{return false;}
    finally{
      for(const [key,value] of kept)camera[key]=value;
      if(globe&&cache!==undefined)globe.tileCacheSize=cache;
      this.releasing=false;
    }
  }
  setSunEnabled(enabled) {this.sunEnabled=Boolean(enabled);if(!this.sceneAtmosphere?.active&&!this.spaceScene?.active)setSunLighting(this.viewer.scene,this.sunEnabled);this.viewer.scene.requestRender();}
  // The one row of detail_grades.js the map is drawn by: the 화질 that was chosen and what its display can do with it.
  get detailRow() {return detailFor(this.quality,this.displayResolution,{hand:this.handheld});}
  // How the sky, the light and the air are drawn: {style,time,weather,quality} (scene_look.js).
  // `tier` settles a quality of 'auto'. Presentation only; the clock and the flights are untouched.
  // style 'space' is the whole-Earth look of the satellite view (space_scene.js).
  setSceneLook(look,tier) {
    const previous=this.sceneAtmosphere?.parameters?.look;
    // What the sky shows is what the place sounds like (birds by day, insects at night): the
    // sound sample reads it from here.
    this.soundLook={time:look?.time,weather:look?.weather};
    const space=look?.style==='space';
    this.holdLook(space?'space':look?.style==='realistic'?'realistic':'classic');
    if(!space)this.spaceScene?.leave();
    this.quality=look?.quality??'auto';
    const row=this.detailRow;
    this.world.setDetail(row);
    // The water has a switch of its own here (setTerrainWater).
    // Under a cover the look is there at once. A sky that turns from noon to night would still be turning when it lifts.
    const parameters=this.world.setLook(space?{...look,style:'classic'}:look,tier,{efficient:row.lean,cut:this.covers>0,water:false});
    if(previous&&parameters?.look&&this.frameInfo&&
       ['time','weather','amount','coverage','ceiling','mist','thunder'].some(key=>previous[key]!==parameters.look[key]))
      this.frameInfo.weatherAt=performance.now();
    if(space)this.spaceScene?.enter({tier});
    else if(!this.sceneAtmosphere.active)setSunLighting(this.viewer.scene,this.sunEnabled);
    this.lastSurface=0;this.viewer.scene.requestRender();
    return parameters;
  }
  // 사실적 and 기본 are drawn by other programs: the ground is lit another way, and the engine's own air comes or goes
  // with every building and aircraft (atmosphere_pass.js enter, leave). What has no program yet is left out of the
  // picture, so the first change of a session showed no ground and no city, and gave them back piece by piece within
  // 1.5 to 2.2 s (measured 2026-12-29 over Jamsil). The picture from before stays until nothing is left out any more.
  // The satellite view has a cover of its own (app.js coverDomain), and so has a view that is waited for.
  holdLook(next) {
    const last=this.spaceScene?.active?'space':this.sceneAtmosphere?.parameters?.look.style,{scene}=this.viewer;
    if(!last||last===next||last==='space'||next==='space'||this.covers>0||this.resting)return;
    // Who sits in the cockpit or flies by hand goes on seeing where the aircraft goes.
    const steered=()=>Boolean(this.cockpit?.active||this.entityScene?.manualDisplay||this.flightLayer?.sample?.manual);
    if(steered())return;
    const compiler=this.C.DrawCommand?.prototype.aerodtParallelCompile,gl=scene.context?._gl;
    const {Cartesian3}=this.C,{camera}=scene,{approach}=this,following=Boolean(this.tracking||this.flightAnchor);
    const from=Cartesian3.clone(camera.positionWC),ahead=Cartesian3.clone(camera.directionWC);
    // An aircraft that is followed moves on by itself; any other view stands until somebody moves it.
    const height=camera.positionCartographic?.height??0,far=following?Math.max(1000,height):Math.max(1,height*.002);
    let left=compiler?.deferred(gl)??0,whole=0;
    // Overlapping changes share the still. A gesture releases only the changes it followed.
    const input=this.heldPicture?.lookInput??{sequence:0},since=input.sequence;
    const held=this.holdPicture(null,{bounds:[0,4000],fadeMs:180,report:false,maxWidth:this.handheld?1024:4096,arrived:()=>{
      const count=compiler?.deferred(gl)??0;
      whole=count===left&&!this.sceneAtmosphere?.bare?whole+1:0;left=count;
      if(whole>=2)return true;
      // A hand is on the map, or another place is being gone to: the picture shows the wrong view. One that waits
      // for a place as well has its loading card, and stays.
      return this.heldPicture?.report===false&&(input.sequence!==since||steered()||Boolean(this.watchNotice||this.approach&&this.approach!==approach)||
        Cartesian3.distance(from,camera.positionWC)>far||!following&&Cartesian3.dot(ahead,camera.directionWC)<.9999);
    }});
    if(!held||!this.heldPicture||this.heldPicture.lookInput)return;
    const {canvas}=this.viewer,types=['pointerdown','wheel'],touch=()=>{input.sequence++;};
    for(const type of types)canvas?.addEventListener?.(type,touch,{passive:true,capture:true});
    input.stop=()=>{for(const type of types)canvas?.removeEventListener?.(type,touch,true);};
    this.heldPicture.lookInput=input;
  }
  // Whether the water the terrain holds is given its surface: mirrored sky, glitter, ripples.
  // Presentation only, and nothing is sampled while it is off.
  setTerrainWater(enabled) {
    this.world.setWater(enabled);
    this.viewer.scene.requestRender();
  }
  setBuildingsEnabled(enabled) {this.buildingsEnabled=Boolean(enabled);this.applyBuildingProvider();}
    // Hybrid combines nearby photo tiles with a bounded footprint fallback.
    // Providers outside the chosen mode stop requesting data.
  setBuildingsProvider(provider) {this.buildingProvider=['vworld','vworld_3d','vworld_hybrid'].includes(provider)?provider:'osm';this.applyBuildingProvider();}
  setBuildingAppearance(values={}) {
    this.buildingAppearance={quality:values.quality??'balanced',opacity:values.opacity??.9,distance:values.distance??'auto',
      tint:values.tint??'neutral',brightness:values.brightness??1,vworld_height_offset:vworldHeightOffset(values.vworld_height_offset)};
    this.liftVWorldBuildings();
    this.osmBuildingFocus?.setAppearance(this.buildingAppearance);
    this.vworld3dFocus?.setAppearance(this.buildingAppearance);
    this.vworldBuildings?.setAppearance(this.buildingAppearance);
    // A tileset is recoloured by being handed a new style; the extruded layer
    // does it in its own shader, which is why only these two need telling.
    this.restyleBuildingTilesets();
    this.viewer.scene.requestRender();
  }
  buildingAnchor(place) {
    // The streaming focus follows the centre ray. It can travel kilometres
    // during a turn in place. Use the eye for the regional geoid correction.
    if(Number.isFinite(place?.cameraLongitude)&&Number.isFinite(place.cameraLatitude))
      return {longitude:place.cameraLongitude,latitude:place.cameraLatitude};
    if(Number.isFinite(place?.longitude)&&Number.isFinite(place.latitude))return place;
    const p=this.viewer.camera.positionCartographic;
    return p&&{longitude:p.longitude*180/Math.PI,latitude:p.latitude*180/Math.PI};
  }
  vworldBuildingLiftAt(place) {
    return vworldBuildingLift(this.viewer.terrainProvider,this.buildingAppearance.vworld_height_offset,this.buildingAnchor(place)??{});
  }
  attachPhotoCity(C,v,tiles,onBuildings) {
    // BuildingLayer owns retries. Only hand the tiles to the scene once all
    // hooks are installed, so a discarded attempt cannot survive on a worker.
    try {
      this.buildingStreamingDiagnostics=new BuildingStreamingDiagnostics(tiles,{requestTimings:this.offThreadFetch});
      this.vworld3dFocus=new BuildingTileFocus(C,tiles,{textured:true});
      this.buildingDocuments=retainBuildingDocuments(C,v.scene,tiles);
      this.hybridBuildings?.attach(this.vworld3dFocus);
      this.vworld3dFocus.setAppearance(this.buildingAppearance);
      this.liftVWorldBuildings(this.hybridBuildings?.view);
      this.vworld3dFocus.update(v.camera,{view:this.hybridBuildings?.view??null,targetFps:FRAME_RATE});
      this.cityArrival=new CityArrival(C,v.scene,tiles);
      this.removeCityFailure=tiles.tileFailed.addEventListener(()=>{if(this.buildingProvider==='vworld_3d')onBuildings('error','vworld_3d');});
      tiles.aerodtRecovered=()=>{if(this.buildingProvider==='vworld_3d'&&this.vworld3d.lastStatus==='ready')onBuildings('ready','vworld_3d');};
      v.scene.primitives.add(tiles);
    } catch(error) {
      this.releasePhotoCity();
      throw error;
    }
  }
  releasePhotoCity() {
    const tiles=this.buildingStreamingDiagnostics?.tiles;
    if(tiles)tiles.aerodtRecovered=null;
    this.removeCityFailure?.();this.removeCityFailure=null;
    this.cityArrival?.destroy();this.cityArrival=null;
    this.buildingStreamingDiagnostics?.destroy();this.buildingStreamingDiagnostics=null;
    this.buildingDocuments?.destroy();this.buildingDocuments=null;
    if(this.vworld3dFocus){
      this.hybridBuildings?.attach(null);
      this.vworld3dFocus.destroy();this.vworld3dFocus=null;
    }
  }
  liftVWorldBuildings(place=null) {
    const tiles=this.vworld3d?.tileset;
    if(!tiles)return;
    const at=this.buildingAnchor(place);
    if(at&&liftBuildings(this.C,tiles,this.vworldBuildingLiftAt(at),at))this.viewer.scene.requestRender();
  }
  restyleBuildingTilesets() {
    const look=appearanceOf(this.buildingAppearance);
    // The height ramp recolours OSM's untextured blocks. V-World precise 3D is
    // photographs whose features carry no height: every one fell to the ramp's
    // darkest blue-grey (x brightness), so the photos were multiplied pale blue.
    // They keep their own colours; a style handed out earlier is taken back.
    for(const tiles of [this.osmTiles])if(tiles)tiles.style=buildingStyle(this.C,look);
    if(this.vworld3d?.tileset?.style)this.vworld3d.tileset.style=undefined;
  }
  applyBuildingProvider() {
    this.buildings.setEnabled(this.buildingsEnabled && this.buildingProvider==='osm');
    const hybrid=this.buildingProvider==='vworld_hybrid';
    this.vworldBuildings.setEnabled(this.buildingsEnabled && (this.buildingProvider==='vworld'||hybrid));
    this.vworld3d?.setEnabled(this.buildingsEnabled && (this.buildingProvider==='vworld_3d'||hybrid));
    this.hybridBuildings?.setEnabled(this.buildingsEnabled&&hybrid);
  }
  // Which imagery draws Korea; anything unknown is the world imagery alone.
  setImagerySource(source) {
    this.world.setSources({photo:source ?? BASE_SOURCE,overview:!this.imageryChosen});
    this.imageryChosen=true;
  }
  // Flat ground: the World Terrain heights are swapped for the ellipsoid and
  // restored on demand. Buildings follow the terrain gate, since their bases
  // are baked to World Terrain and would float above a flat surface.
  // The provider metadata can arrive just after the imagery. Let the opening
  // deck survey use it once, without waiting for every tile or a distant retry.
  async waitForDeckTerrain(limitMs=1200) {
    if(!this.terrain||this.terrainFlat||this.attachedTerrain)return;
    const attached=async()=>{
      await this.terrain.pending;
      await this.openingGround;
    };
    let timer;
    try{await Promise.race([attached(),new Promise(resolve=>{timer=setTimeout(resolve,limitMs);})]);}
    finally{clearTimeout(timer);}
  }
  attachTerrain(provider) {
    this.attachedTerrain=provider;
    if(this.terrainFlat)this.savedTerrainProvider=provider;
    else this.viewer.terrainProvider=provider;
    this.surface.anchor=null;this.lastLod=0;
    this.viewer.scene.requestRender();this.vworldBuildings?.rebuild();
    // The V-World city's lift depends on what the ground is (vworldBuildingLift).
    this.liftVWorldBuildings?.();
    void this.vertiportLayer?.refresh().then(()=>this.routeLayer?.refresh());
  }
  async setTerrainSource(source,{opening=false}={}) {
    if(!opening)this.openingTerrain=false;      // the settings have spoken: from here a failure is said aloud
    // Packaged terrain the server may hold: [held as, served as, said as].
    const packaged={local_dem:['localTerrain','local','로컬 DEM'],conditioned_dem:['conditionedTerrain','conditioned','보정 DEM'],
      bare_earth_dem:['bareEarthTerrain','bare_earth','맨땅 지형']};
    const wanted=packaged[source]?source:'world_terrain';
    this.terrainSource=wanted;
    const revision=++this.terrainRevision;
    if(!this.worldTerrain)return;
    const [key,served,label]=packaged[wanted]??packaged.local_dem;
    const pendingKey=key+'Pending';
    if(this.activeTerrainSource===wanted && (wanted==='world_terrain' || this[key]) && this.attachedTerrain!==null)return;
    let next=this.worldTerrain,actual='world_terrain';
    if(wanted!=='world_terrain') {
      try {
        if(!this[key] && !this[pendingKey])this[pendingKey]=loadLocalTerrain(this.C,this.worldTerrain,{
          // Each interior DEM tile is cheap. Meter the actual blending time
          // across all local sources instead of waiting a full frame per tile.
          source:served,yieldWork:this.terrainWork??=terrainWorkQueue({budgetMs:3}),
          onFallback:()=>{if(!this[key+'Warned']){this[key+'Warned']=true;this.onWarning(`${label} 일부 읽기 실패, Cesium 지형으로 대체`);}}
        }).then(provider=>this[key]=provider).finally(()=>{this[pendingKey]=null;});
        next=this[key] || await this[pendingKey];actual=wanted;this.terrainRetries=0;
      } catch(error) {
        if(revision!==this.terrainRevision || this.terrainDisposed)return;
        // The server saying it has no such package is final. Anything else is one read that did not arrive: when
        // the map opens during a running day that read waits behind hundreds of building tiles and can time out,
        // and the map then stayed on World Terrain (roofs and trees as hills) for the rest of the session
        // (2026-11-25). Ask again, with longer pauses, for as long as this ground is still the one wanted.
        if(error?.permanent!==true){
          const attempt=this.terrainRetries=(this.terrainRetries??0)+1;
          if(attempt===1)this.onWarning(`${label} 연결 실패, Cesium 지형으로 그리면서 다시 시도`);
          clearTimeout(this.terrainRetryTimer);
          this.terrainRetryTimer=setTimeout(()=>{
            if(!this.terrainDisposed && this.terrainSource===wanted && this.activeTerrainSource!==wanted)void this.setTerrainSource(wanted);
          },Math.min(30000,2000*2**Math.min(4,attempt-1)));
          // Already drawing World Terrain: nothing to attach again (attaching rebuilds the city and the decks).
          if(this.attachedTerrain!==null){this.onTerrainStatus('ready');return;}
        // A server without the package the map opened on: the settings will name another ground in a moment.
        } else if(!opening)this.onWarning(`${label} 연결 실패, 기존 Cesium 지형 유지`);
      }
    }
    if(revision!==this.terrainRevision || this.terrainDisposed)return;
    this.activeTerrainSource=actual;
    this.attachTerrain(next);this.onTerrainStatus('ready');
  }
  setTerrainEnabled(enabled) {
    const C=this.C,v=this.viewer,flat=!enabled;
    if(flat===Boolean(this.terrainFlat))return;
    this.terrainFlat=flat;
    if(flat){this.buildings.setSurfaceReady(false);this.vworld3d?.setSurfaceReady(false);}
    if(flat){this.savedTerrainProvider=v.terrainProvider;v.terrainProvider=new C.EllipsoidTerrainProvider();}
    else if(this.savedTerrainProvider){v.terrainProvider=this.savedTerrainProvider;this.savedTerrainProvider=null;}
    this.surface.anchor=null;this.lastLod=0;
    this.onTerrainFlat(flat);v.scene.requestRender();
    this.vworldBuildings?.rebuild();
    void this.vertiportLayer?.refresh().then(()=>this.routeLayer?.refresh());
  }
  // How big each airframe is drawn. A scheduled day says so, because the
  // library's acquired models carry no agreed real-world size.
  setModelSpans(spans){this.entityScene.setModelSpans(spans);this.requestRender?.();}
  // People on the decks belong to a day being replayed. Off otherwise: the live
  // twin has no schedule to say who is boarding.
  setScenarioPassengers(shown){
    this.scenarioPassengersRequested=Boolean(shown);
    // One planned flight has no day behind it: its own passengers walk with it (flight_layer.js), and the crews of the
    // stands wait in their places.
    const alone=Boolean(this.entityScene?.singleReplay)&&!this.watchActive;
    if(alone||this.crewAlone){
      this.crewAlone=alone;
      if(!this.watchActive)this.scenarioPassengers?.setWatchStations(alone?loungeStations(this.vertiportLayer.records.values()):null);
      if(alone)shown=this.uamDisplay?.all!==false&&this.uamDisplay?.passengers!==false;
      else if(this.scenarioPassengers)this.scenarioPassengers.away=null;
    }
    if(Boolean(shown)!==this.scenarioPassengers?.shown)this.lastPassengerFrame=-Infinity;
    this.scenarioPassengers?.setShown(shown);this.viewer?.scene?.requestRender?.();
  }
  setWatchCrew(active){
    this.scenarioPassengers.setWatchStations(active?loungeStations(this.vertiportLayer.records.values()):null);
    this.setScenarioPassengers(this.uamDisplay?.all!==false && this.uamDisplay?.passengers!==false);
  }
  setSingleReplay(active){
    if(!this.entityScene.setSingleReplay(active))return;
    this.lastLod=0;
    this.setScenarioPassengers(this.scenarioPassengersRequested??this.scenarioPassengers?.shown);
  }
  // The picture in sight and a film of it (view_capture.js), saved at once.
  captureImage(name='aerodt.png') {
    try {
      const {scene}=this.viewer;
      const url=this.capture.still(scene.canvas,()=>{scene.initializeFrame();scene.render();}).toDataURL('image/png');
      return url?.length>=128 && saveFile(url,name);
    } catch {return false;}
  }
  startRecording(name='aerodt.webm') {
    this.recordingName=name;
    const started=this.capture.startFilm(this.viewer.scene.canvas,film=>{
      this.recorder=null;
      if(!film)return;
      const url=URL.createObjectURL(film.blob);
      saveFile(url,this.recordingName);
      setTimeout(()=>URL.revokeObjectURL(url),4000);
    });
    this.recorder=this.capture.recorder;
    return started;
  }
  stopRecording() {this.recorder=null;return this.capture.stopFilm();}
  setAssets(catalog) {
    this.entityScene.setAssets(catalog);
    // A flight drawn before the catalogue arrived is still waiting for its
    // model; the catalogue is what it was waiting for.
    void this.flightLayer?.retryModel();
  }
  setLayerVisible(kind,visible) {
    this.clearHover();
    if(!visible && this.items.get(this.selected)?.entity.kind===kind)this.select(null);
    this.entityScene.setLayerVisible(kind,visible);this.lastLod=0;
    this.viewer.scene.requestRender();
  }
  setAircraftStatusWords(translate) {
    this.entityScene.layers.uam?.labels?.setStatusWords?.(translate);
    this.flightLayer.setStatusWords(translate);
  }
  setVertiportWords(translate) {this.vertiports.setTranslate(translate);}
  setEntityDisplay(kind,state) {
    this.entityScene.setDisplayOptions(kind,state);
    this.setLayerVisible(kind,state.all!==false);
  }
  // Everything from one source leaves the map at once. The selection and the
  // hover go with it: pointing at an aircraft that is no longer there would
  // keep a panel open on a state nothing is producing any more.
  // The source is expected on the map again; see EntityScene.dropSource.
  ownSource(source) {return this.entityScene.ownSource(source);}
  dropSource(source) {
    const dropped=this.entityScene.dropSource(source);
    if(this.selected && !this.items.has(this.selected))this.select(null,{preserveDetails:true});
    else if(this.detailId && !this.items.has(this.detailId))this.refreshDetails();
    if(this.entityScene.hoveredId && !this.items.has(this.entityScene.hoveredId))this.clearHover();
    return dropped;
  }
  replace(snapshot) {
    this.entityScene.replace(snapshot);
    if(this.selected && !this.items.has(this.selected))this.select(null,{preserveDetails:true});
    else if(this.selected || this.detailId)this.refreshDetails();
    if(this.entityScene.hoveredId && !this.items.has(this.entityScene.hoveredId))this.clearHover();
  }
  // Cesium submits both kinds of pick synchronously. Only delivery of
  // pickAsync's readback is deferred. Restore normal picking before that.
  surfacePick(position,asyncRead=false) {
    const {scene}=this.viewer;
    const core=this.watchActive&&!this.groundPick&&!this.scrap&&!this.flightPortPicker&&
      !this.routeEditor&&!this.demandEditor&&!this.vertiportEditor&&overUamBead(this.C,scene,position,this.entityScene);
    const saved=scene.aerodtBeadPick;
    if(core)scene.aerodtBeadPick=this.entityScene.far;
    try{
      return asyncRead?scene.pickAsync(position,PICK_SLACK_PX,PICK_SLACK_PX):scene.pick(position,PICK_SLACK_PX,PICK_SLACK_PX);
    }finally{if(core)scene.aerodtBeadPick=saved;}
  }
  pickInteraction(position,picked=this.surfacePick(position)) {
    if(airspaceBoundaryOf(picked))picked=pickThroughAirspace(this.viewer.scene,position,picked);
    if(this.scrap||this.groundPick||this.routeEditor||this.demandEditor||this.vertiportEditor)return picked;
    // A satellite dot within reach of the pointer is the one it means, for the hover
    // and for the click alike (satellite_picking.js).
    const near=pickNearbyUam(this.C,this.viewer.scene,position,picked,this.entityScene,this.flightLayer);
    return pickNearbySatellite(this.viewer.scene,position,near,this.entityScene);
  }
  pickEntity(position,picked,resolved=false) {
    if(!resolved)picked=this.pickInteraction(position,picked);
    const id=picked?.id,item=this.items.get(id);
    return typeof id==='string' && item && item.lod!=='hidden' && this.entityScene.layers[item.entity.kind].visible?id:null;
  }
  // The vertiport under the pointer: a part of it that was hit, or its floor where only something lies over it that is
  // nothing to press itself: a route's band, the marks of a landing pad, the track of an aircraft. From close by those
  // cover most of a deck, and pressing it did nothing until one had zoomed out. Where a building is hit, it keeps the deck
  // behind it covered. The hover asks the same question, so what lights up is what a press takes.
  portAt(position,picked) {
    const C=this.C,layer=this.vertiportLayer,hit=layer.pick?.(picked)??null;
    if(hit||!picked||this.is2D()||C.Cesium3DTileset&&picked.primitive instanceof C.Cesium3DTileset)return hit;
    return layer.floorUnder?.(this.viewer.camera.getPickRay(position))??null;
  }
  // While vertiports are edited a near miss counts too (vertiport_layer.js pickAt).
  editedPortAt(position,picked) {return this.portAt(position,picked)??this.vertiportLayer.pickAt(position,picked);}
  beginCameraDrag(event) {
    // A long orbit can finish right over the press point. Cesium can then
    // emit a click on release, dropping the tracked aircraft. Keep the peak
    // displacement for this press independently of the inertia setting.
    this.orbitPress=this.operationsView && this.tracking && event.button===0 && event.isPrimary!==false
      ? {id:event.pointerId,x:event.clientX,y:event.clientY,dragged:false} : null;
    if(this.manualCameraInertia!==false || !this.viewer.scene.screenSpaceCameraController.enableInputs)return;
    // A short free-map drag may end before Cesium reads its first delta.
    // Let the controller consume it with inertia disabled, even after release.
    if(this.freeWatchMap())return;
    const mouse=event.pointerType==='mouse';
    if(!mouse){
      // Leave pinch and free map gestures with the native camera controller.
      if(event.isPrimary===false){
        if(this.cameraDrag?.touch)this.cameraDrag=null;
        return;
      }
      if(!this.tracking && !this.flightAnchor)return;
    }
    this.cameraDrag={pointerId:event.pointerId,x:event.clientX,y:event.clientY,moved:false,touch:!mouse};
  }
  // Whose hand is on the map: two fingers set the pinch pivot and a flick also has a little native momentum.
  takeTouch(event) {
    const fingers=event.pointerType==='touch',hand=this.touchHand;
    this.fingers=fingers;this.pressedAt=performance.now();
    // A press takes a view that is still slowing after a finger's turn, where it is.
    if(this.orbitEasing){this.orbitEasing=false;this.cameraGlide?.stopAtShown();}
    if(!hand)return;
    if(fingers){
      // Where the canvas is on the page, read once a gesture: asking on every frame lays the page out.
      if(!hand.count)this.touchRect=this.viewer.canvas.getBoundingClientRect?.()??null;
      hand.down(event.pointerId,event.clientX,event.clientY);
    }else hand.clear();
    if(this.watchActive){
      const ctrl=this.viewer.scene.screenSpaceCameraController;
      ctrl.inertiaSpin=ctrl.inertiaTranslate=fingers?TOUCH_FLICK_INERTIA:0;
    }
  }
  liftTouch(event) {
    if(event?.pointerId===undefined)this.touchHand?.clear();
    else this.touchHand?.up(event.pointerId);
  }
  observeMapPointer(event) {
    if(event.pointerType==='touch'&&this.touchHand?.move(event.pointerId,event.clientX,event.clientY)&&this.touchHand.zooming)
      this.viewer.scene.requestRender?.();
    const press=this.orbitPress;
    if(press && !press.dragged && event.buttons && event.pointerId===press.id &&
       Math.hypot(event.clientX-press.x,event.clientY-press.y)>8)press.dragged=true;
    const drag=this.cameraDrag;
    if(drag && event.pointerId===drag.pointerId){
      if(!event.buttons)this.endCameraDrag(event.pointerId);
      else if(event.clientX!==drag.x || event.clientY!==drag.y)drag.moved=true;
    }
    const moved=event.clientX!==this.pointerClientX || event.clientY!==this.pointerClientY;
    this.pointerClientX=event.clientX;this.pointerClientY=event.clientY;
    if(event.buttons){
      this.cameraSteered=true;this.pointerDragged=true;
    }else if(moved){
      this.pointerDragged=false;
      this.hoverMovedAt=performance.now();
    }
  }
  freeWatchMap() {
    return this.watchActive&&!this.tracking&&!this.flightAnchor&&!this.carrierTarget&&!this.cockpit?.active;
  }
  setWatchNavigation(active,pickOverlay=null) {
    this.pickWatchOverlay=active?pickOverlay:null;
    if(Boolean(this.watchActive)===active)return;
    this.watchActive=active;
    this.labelBuffers?.prepareRoute?.(active ? this.routeLayer : null, this.handheld);
    if(active&&this.covers>0&&this.sceneAtmosphere?.active){
      const preload=!this.leanBudget&&!littleMemory();
      this.world?.prepareOverview?.(this.sceneAtmosphere.sunShade?.shared,preload);
      if(preload&&!globalThis.aerodtSoftware&&this.buildingProvider==='vworld_3d'){
        this.cityArrival?.prepareBlocks?.(this.C,this.viewer.scene);
        // Not every GPU can overlap additional terrain links with the
        // aircraft's. Leave modest CPUs on just the two common layouts.
        if(!this.handheld&&globalThis.navigator?.hardwareConcurrency>=16)this.globeTileRetention?.prepareOverview?.();
      }
    }
    if(!active){this.globeTileRetention?.finishOverview?.();this.cityArrival?.finishBlocks?.();this.endWatchView();}
    const ctrl=this.viewer.scene.screenSpaceCameraController;
    this.cameraGlide?.reset();this.pendingWheelPixels=0;this.cameraDrag=null;
    if(active){
      const {inertiaZoom,inertiaSpin,inertiaTranslate}=ctrl;
      this.beforeWatchNavigation={inertiaZoom,inertiaSpin,inertiaTranslate};
      // The wheel and the pinch are the map's own here as on every map (onWheel, touch_hand.js): the engine's
      // pinch came in uneven steps. A mouse's pointer travel stays one-to-one; a finger's flick is given its
      // momentum when it presses (takeTouch).
      Object.assign(ctrl,{inertiaZoom:0,inertiaSpin:0,inertiaTranslate:0});
    }else{
      if(this.approach?.cut||this.watchZoomFloor!=null)this.stopTracking();
      Object.assign(ctrl,this.beforeWatchNavigation);
      this.beforeWatchNavigation=null;
    }
  }
  setManualCameraInertia(enabled) {
    this.manualCameraInertia=enabled;
    this.orbitPress=null;
    this.cameraDrag=null;
    this.pendingWheelPixels=0;
  }
  endCameraDrag(pointerId=this.cameraDrag?.pointerId) {
    const drag=this.cameraDrag;
    if(!drag || drag.pointerId!==pointerId)return;
    this.cameraDrag=null;
    if(!drag.moved)return;
    // Ease out only the accepted part of a drag. A new press takes the displayed pose immediately (takeTouch).
    if(!this.reducedMotion&&(drag.touch||this.cameraGlide.releaseTurn?.()))this.orbitEasing=true;
    else this.cameraGlide.stopAtShown();
    this.cameraSteered=false;
    // Cesium 1.143 buffers both unread input and the previous drag vector used for
    // inertia. reset() consumes the former; a zero-length vector ends the latter.
    const inputs=this.viewer.scene.screenSpaceCameraController._aggregator;
    inputs.reset();
    const {LEFT_DRAG,MIDDLE_DRAG,RIGHT_DRAG}=this.C.CameraEventType;
    const {SHIFT,CTRL,ALT}=this.C.KeyboardEventModifier;
    for(const type of [LEFT_DRAG,MIDDLE_DRAG,RIGHT_DRAG]){
      for(const modifier of [undefined,SHIFT,CTRL,ALT]){
        const movement=inputs.getLastMovement(type,modifier);
        if(movement)this.C.Cartesian2.clone(movement.endPosition,movement.startPosition);
      }
    }
  }
  clearHover() {
    if(this.editorPointerVisible){this.editorPointerVisible=false;this.onEditorPointer?.(null);}
    this.hoverAirspace=null;this.hoverFlight=false;
    this.hoverPointer=null;this.hoverDirty=false;this.entityScene.setHovered(null);this.routeLayer?.hover(null);this.vertiportLayer?.setHovered(null);
    this.viewer.canvas.style.cursor=this.groundPick||this.flightPortPicker?'crosshair':'';this.onHover(null);
  }
  is2D() {return Boolean(this.C.SceneMode) && this.viewer.scene.mode===this.C.SceneMode.SCENE2D;}
  get transitioning() {return (this.modeTransition ?? null)!==null || (Boolean(this.C.SceneMode) && this.viewer.scene.mode===this.C.SceneMode.MORPHING);}
  // The altitude the display policies key on: camera height over the globe,
  // or the map width in 2D, which Cesium hands over equal to the height it replaced.
  viewHeight() {
    const camera=this.viewer.camera;
    return this.is2D()?camera.frustum.right-camera.frustum.left:camera.positionCartographic.height;
  }
  // How much ground one pixel covers where the camera is looking. The globe's
  // perspective frustum and the map's orthographic one both answer this, so a
  // marker drawn at a size on the ground is that size in either view.
  groundScale() {
    const v=this.viewer,frustum=v.camera.frustum;
    const width=v.canvas.clientWidth,height=v.canvas.clientHeight;
    if(!frustum?.getPixelDimensions || !(width>0) || !(height>0))return 0;
    const size=frustum.getPixelDimensions(width,height,this.range(),v.scene.pixelRatio ?? 1,this.pixelScratch);
    return Number.isFinite(size?.y) && size.y>0?size.y:0;
  }
  // The camera moved: what is drawn at a size on the ground is re-sized. The
  // arrival and a mode change own the camera; nothing is re-sized under them.
  updateGroundScale() {
    if(this.entryActive || this.transitioning)return;
    const scale=this.groundScale();
    const routesChanged=this.routeLayer.setPixelScale(scale);
    const airspaceChanged=this.airspaceLayer?.setPixelScale(scale);
    if(routesChanged || airspaceChanged)this.viewer.scene.requestRender();
  }
  range() {
    const C=this.C, v=this.viewer;
    if(this.is2D())return v.camera.frustum.right-v.camera.frustum.left;
    if(this.carrierTarget?.aim)return C.Cartesian3.magnitude(v.camera.position);
    const centred=this.tracking?this.items.get(this.selected):null;
    if (centred) return this.trackingAnchor?C.Cartesian3.magnitude(v.camera.position):C.Cartesian3.distance(v.camera.positionWC,centred.position);
    // Following a flight, the distance that matters is to the aircraft. Read
    // off the ground under the screen centre instead, a wheel notch would be
    // scaled to the terrain far below it and overshoot wildly.
    if (this.flightAnchor) return C.Cartesian3.distance(v.camera.positionWC,this.flightAnchor);
    this.center.x=v.canvas.clientWidth/2;this.center.y=v.canvas.clientHeight/2;
    const target=pickGround(v.camera,v.scene,this.center,this.scratch);
    return target ? C.Cartesian3.distance(v.camera.positionWC,target) : Math.max(20,v.camera.positionCartographic.height);
  }
  get maximumZoomDistance() {
    return this.is2D()?MAP_MAX_ZOOM_DISTANCE_M:this.viewer.scene.screenSpaceCameraController?.maximumZoomDistance??MAP_MAX_ZOOM_DISTANCE_M;
  }
  queueWheelZoom({deltaY,deltaMode,clientX,clientY}) {
    // Keep the map location under the mouse in place. A followed aircraft
    // instead remains the orbit centre regardless of pointer position.
    if(this.freeWatchMap()&&!this.is2D()&&Number.isFinite(clientX)&&Number.isFinite(clientY)){
      const rect=this.viewer.canvas.getBoundingClientRect();
      this.wheelPoint={x:clientX-rect.left,y:clientY-rect.top};
    }else this.wheelPoint=null;
    if(!Number.isFinite(deltaY)||!deltaY)return;
    this.motion.cancel();
    const limit=this.freeWatchMap()?360:DIRECT_WHEEL_MAX_PX;
    if(!(this.pendingWheelPixels*deltaY>0)){this.wheelAt=null;this.wheelVelocity=0;}
    this.pendingWheelPixels=queueWheel(this.pendingWheelPixels,deltaY,deltaMode,this.viewer.canvas.clientHeight,limit);
    this.viewer.scene.requestRender();
  }
  applyWheelZoom(now=performance.now()) {
    const pixels=this.pendingWheelPixels;
    this.pendingWheelPixels=0;
    if(!pixels||this.cockpit?.active||this.entryActive||this.approach||this.motion.active||this.viewer.camera._currentFlight){this.wheelPoint=null;return;}
    const dt=this.wheelAt==null?1/60:(now-this.wheelAt)/1000;
    const {step,remaining,velocity}=wheelStep(pixels,this.wheelVelocity,dt,this.reducedMotion||this.is2D());
    this.wheelAt=now;this.pendingWheelPixels=remaining;this.wheelVelocity=velocity;
    const gain=this.freeWatchMap() ? .00125 : DIRECT_WHEEL_GAIN;
    const pivot=this.wheelPoint;
    if(step)this.zoomBy(Math.exp(step*gain));
    this.wheelPoint=remaining?pivot:null;
    if(remaining)this.viewer.scene.requestRender?.();
  }
  // Two fingers: this frame's share of the zoom their span is owed (touch_hand.js), by the same path as the wheel.
  applyTouchZoom(now) {
    const hand=this.touchHand;
    if(!hand?.zooming)return;
    if(this.cockpit?.active||this.entryActive||this.approach||this.motion.active||this.viewer.camera._currentFlight){hand.forget();return;}
    const factor=hand.take(now);
    if(factor===1)return;
    // The monitoring map keeps the place between the fingers under them, as it keeps the place under the mouse.
    const rect=this.touchRect,mid=hand.mid;
    this.wheelPoint=rect&&mid&&this.freeWatchMap()&&!this.is2D()?{x:mid.x-rect.left,y:mid.y-rect.top}:null;
    this.zoomBy(factor);
    if(hand.zooming)this.viewer.scene.requestRender?.();
  }
  // The viewing distance times `factor`: on the free monitoring map toward the ground under `wheelPoint`,
  // otherwise along the view (what is followed stays the centre).
  zoomBy(factor) {
    const current=this.range();
    if(this.wheelPoint&&this.freeWatchMap()&&!this.is2D()){
      const {camera,scene}=this.viewer,C=this.C;
      const ground=pickGround(camera,scene,this.wheelPoint,this.scratch);
      this.wheelPoint=null;
      if(ground){
        const offset=C.Cartesian3.subtract(ground,camera.positionWC,this.scratch);
        const distance=C.Cartesian3.magnitude(offset);
        if(distance>0&&current>0&&distance<current*3){
          const target=Math.max(this.minimumRange(),Math.min(this.maximumZoomDistance,current*factor));
          const before=[camera.position.x,camera.position.y,camera.position.z];
          camera.move(C.Cartesian3.normalize(offset,offset),distance*(1-target/current));
          // Under a finger this map glides: the zoom itself is not smoothed a second time (camera_glide.js shift).
          this.cameraGlide?.shift?.(camera,before,target/current);
          return;
        }
      }
    }
    this.moveManualRange(current,current*factor);
  }
  moveManualRange(current,range) {
    const minimum=this.minimumRange();
    const target=Math.max(minimum,Math.min(this.maximumZoomDistance,range));
    if(!(current>0) || !Number.isFinite(current) || !Number.isFinite(target) || target===current)return;
    const camera=this.viewer.camera;
    if(this.is2D()){
      // Cesium zooms the longer side of the frustum. The slider measures its width.
      const height=camera.frustum.top-camera.frustum.bottom;
      camera.moveForward((current-target)*Math.max(1,height/current));
    }else this.cameraGlide.moveRange(camera,current,target);
  }
  zoom(factor) {
    if(this.cockpit?.active){this.cockpit.zoom(Math.log(factor)*500,0);return;}
    if(this.watchView?.view){this.watchView.zoom(factor);return;}
    const current=this.range();this.setRange(current*factor,current);
  }
  minimumRange() {
    if(this.carrierTarget)return 7;
    const followed=this.followedSize();
    if(followed)return outsideView(followed).nearest;
    return Math.max(20,this.tracking?this.focusSize||0:0);
  }
  // How long the aircraft is that the camera keeps to on the globe, 0 while it keeps to none: the nearest distance and
  // the height over the ground go by it (chase_follow.js outsideView). The map's own 20 m hold without one.
  followedSize() {
    if(this.is2D())return 0;
    if(this.tracking)return this.items.get(this.selected)?.entity.kind==='uam'?this.focusSize||OUTSIDE.unknown_m:0;
    return this.flightAnchor?this.flightLayer?.asset?.()?.size_m||OUTSIDE.unknown_m:0;
  }
  // On the way to a flight the floor is that flight's already: the glide ends where the camera then stays.
  eyeFloor() {const size=this.followedSize()||(this.glidingToFlight?this.flightLayer?.asset?.()?.size_m||OUTSIDE.unknown_m:0);return size?outsideView(size).floor:20;}
  // A touch screen's picture, whose first look stands further off.
  get touchCanvas() {return this.displayResolution?.profile?.touch?this.viewer.canvas:null;}
  firstRange(item=null) {return firstLook(item?this.entityScene.sizeOf?.(item.assetId,true):this.flightLayer?.asset?.()?.size_m,this.touchCanvas);}
  setRange(range,current) {
    if(this.cockpit?.active || !Number.isFinite(range) || (this.manualCameraInertia===false && (this.transitioning||this.entryActive)))return;
    if(this.watchView?.view){this.watchView.setHeight(range);return;}
    if(this.approach?.ride||this.exteriorPullback?.ride){
      const wanted=current>0?range/current:null;this.settleRide();
      if(wanted){current=this.range();range=current*wanted;}
    }
    current??=this.range();
    this.cancelExteriorPullback();
    this.destinationPreparation?.cancel();this.viewer.camera.cancelFlight();
    if(this.approach?.cut)this.settleApproach();
    if(this.manualCameraInertia===false){
      this.settleApproach();this.motion.cancel();this.pendingWheelPixels=0;
      this.moveManualRange(current,range);this.viewer.scene.requestRender();
    }else this.motion.moveTo(current,Math.max(this.minimumRange(),Math.min(this.maximumZoomDistance,range)));
  }
  // What the map just did, for whoever plays the interface sounds (the page's shell/sound).
  // A `position` on the canvas leans the sound a little to that side of the screen.
  cue(kind,detail={},position=null) {
    const width=this.viewer?.canvas?.clientWidth;
    if(position&&width>0)detail={...detail,pan:(position.x/width-.5)*.6};
    this.onSoundCue?.(kind,detail);
  }
  select(id,{focus=false,asked=this.motion?.now(),preserveDetails=false}={}) {
    if(!preserveDetails)this.detailId=null;
    this.clearHover();
    // Re-picking the centred object toggles tracking, not the detail selection.
    if(focus && id!==null && id===this.selected && (this.tracking || this.approaching)){
      // But for the second press of a double click, on the map or in a list: what the first one began goes on, from
      // where the hand has held it up.
      if(asked-this.rideAskedAt<DOUBLE_PRESS_MS){if(this.cutShort===id)this.focus(true);return;}
      this.cue('ui.off');
      this.stopTracking();this.onSelect(this.items.get(id)?.entity || null,{selected:true});return;
    }
    const centred=id!==null && id===this.selected && this.tracking;
    // What the view was riding with goes on to the way there: a list selects first and asks for the view right after (focus).
    this.rode={riding:centred?null:this.ridesWith(),at:asked};
    if(!centred)this.stopTracking();
    const old=this.items.get(this.selected);
    if(old && old!==this.items.get(id)){old.selected=false;this.entityScene.applyVisibility(old,false);}
    this.selected=id;const item=this.items.get(id);if(item){item.selected=true;this.entityScene.applyVisibility(item,true);}
    // A nearby pick moves the listener too, even when no still will be taken.
    if(focus&&!centred&&this.operationsView&&item?.entity?.kind==='uam'&&!this.heldPicture?.watch)this.watchOpenedAt=performance.now();
    this.lastLod=0;this.refreshDetails({selected:true});
    void this.trajectory.show(item?.entity || null);
    void this.flightTrack?.show(item?.entity || null,{force:true});
    // A pick means "show me this one": approach it and orbit it from then on.
    if(focus && item && !centred){this.rideAskedAt=this.motion.now();this.focus(true);}
  }
  // Fleet GLBs stand on their local origin. Centre the orbit on the airframe
  // while the entity, its label and its gear keep the contact position.
  fleetTarget(item,progress=1){
    const {entity,model,position}=item;
    if(!this.operationsView||entity?.kind!=='uam'||entity.source!=='scenario'||this.is2D()||
       !model?.ready||model.isDestroyed?.()||!model.modelMatrix||model.show===false)return position;
    const {Cartesian3,Matrix4}=this.C;
    // A warmed model can be reused, and its world matrix can still refer to
    // the preceding display sample. Keep only the offset in aircraft axes.
    const centres=this.fleetCentres??=new WeakMap();
    let centre=centres.get(model);
    if(!centre||centre.scale!==model.scale){
      const bounds=model.boundingSphere;
      if(!bounds?.center||!Number.isFinite(bounds.radius)||bounds.radius<=0)return position;
      const inverse=Matrix4.inverseTransformation(model.modelMatrix,new Matrix4());
      const local=Matrix4.multiplyByPoint(inverse,bounds.center,new Cartesian3());
      if(!(Cartesian3.magnitude(local)<=bounds.radius))return position;
      centre={scale:model.scale,local};
      centres.set(model,centre);
    }
    const aim=this.fleetAimScratch??=new Cartesian3();
    Matrix4.multiplyByPointAsVector(model.modelMatrix,centre.local,aim);
    aim.x=position.x+aim.x*progress;
    aim.y=position.y+aim.y*progress;
    aim.z=position.z+aim.z*progress;
    return aim;
  }
  // How much of the way from its contact point to the middle of its hull the view of the followed aircraft is centred. A
  // model that arrives while the camera is on its way or already there moves the centre gently.
  hullShare(item,now){
    const id=item.entity.entity_id,ready=this.fleetTarget(item)!==item.position;
    if(this.hull?.id!==id){this.hull={id,since:ready?-Infinity:null};return 1;}
    if(!ready){this.hull.since=null;return 1;}
    const t=Math.min(1,Math.max(0,now-(this.hull.since??=now))/300);
    return t*t*(3-2*t);
  }
  springTarget(target,key,now,range,stateTime=this.entityScene.samples?.stateTime){
    const arm=this.cameraSpring ??= new CameraSpringArm();
    const back=Number.isFinite(stateTime)&&stateTime<this.springStateTime;
    if(back)arm.reset();
    this.springStateTime=stateTime;
    const epoch=this.entityScene.samples?.epoch??0;
    const continuity=this.items.get(this.selected)?.entity?.continuity_id??0;
    // The same aircraft at another time of its day: the view leaps along, its bearing as its place.
    const stretch=`${epoch}:${continuity}`;
    if(this.springKey===key&&(back||this.springStretch!==stretch))this.chase?.leap();
    this.springKey=key;this.springStretch=stretch;
    const position=arm.update(target,now,`${key}:${stretch}`,Math.min(1,Math.max(0,Number.isFinite(range)?range*.003:0)));
    // Centre lock: only 0.3% of viewing range (at most 1 m) may be damped.
    // Translation follows immediately outside this tiny jitter envelope; the
    // display target and user orbit/zoom remain untouched.
    return this.C.Cartesian3.clone(position,this.trackingAnchor ??= new this.C.Cartesian3());
  }
  // `keepPose` is for a caller that is about to put the camera somewhere
  // itself. `focus` flies from where the camera is now, so letting the
  // cockpit snap back to where the pilot had been standing first meant the
  // approach started at the vertiport they had been looking at and flew in
  // from there -- the view went away from the aircraft before coming to it.
  // A stop nobody asked for still restores that pose: there is then nothing
  // left to look at where the camera is standing.
  stopTracking(keepPose=false) {
    this.approach?.cancelStill?.();
    this.watchDetail=null;
    this.watchView?.end();
    this.carrierTarget?.standIn?.destroy();
    this.carrierTarget=null;
    if(this.watchZoomFloor!=null){
      this.viewer.scene.screenSpaceCameraController.minimumZoomDistance=this.watchZoomFloor;
      this.watchZoomFloor=null;
    }
    this.exteriorPullback=null;
    if(this.cockpit?.active)this.cockpit.exit(false,keepPose);
    this.cameraSpring?.reset();this.chase?.reset();this.trackingAnchor=null;this.springStateTime=undefined;this.followedFlightSample=null;
    this.destinationPreparation?.cancel();
    this.approach=null;this.approaching=false;this.clearPreload();
    // The camera's frame is about to be reset, so a flight it was riding with
    // is no longer being ridden: the next follow starts its arm afresh.
    this.flightAnchor=null;
    this.tracking=false;this.focusSize=0;this.lastLod=0;
    this.motion.cancel();this.viewer.camera.cancelFlight();
    this.viewer.camera.lookAtTransform(this.C.Matrix4.IDENTITY);
  }
  // Viewing angle in the object's local frame: never from below, never a pure
  // overhead dot, and otherwise the direction the operator already had.
  viewAngle() {
    const c=this.viewer.camera;
    return {heading:Number.isFinite(c.heading)?c.heading:0,
      pitch:Number.isFinite(c.pitch)?Math.max(-1.4,Math.min(-.2,c.pitch)):-.5};
  }
  // Start an object's model loading without moving the camera to it.
  //
  // Loading the airframe is the longest part of arriving at an aircraft, and it
  // is the one part that does not need the camera to be there. `focus` asks for
  // it too, but only once it is flying the approach -- so entering a cockpit ran
  // the glide and the load end to end. Asking here lets whatever is flying the
  // camera overlap the two instead. Cheap to repeat: the load is skipped once
  // the model exists or is already on its way, and repeating it keeps the model
  // from being trimmed out from under a long glide.
  prepareModel(id,now=this.motion.now()) {
    const item=this.items.get(id);
    // Asked for by a cockpit entry or a manual assignment: this aircraft's seat is wanted, so its full rig is.
    return item?Boolean(this.entityScene?.prepareFocus?.(item,now,true)):false;
  }
  focus(track = true, now = this.motion.now(),{departure=false}={}) {
    const item=this.items.get(this.selected);if (!item) return;
    const C=this.C,camera=this.viewer.camera;this.cutShort=null;
    // Keeping the pose: the approach below is measured from where the camera
    // is now, and inside the cockpit that is at the aircraft.
    this.stopTracking(true);this.hull=null;
    if(item.entity.kind==='satellite'&&!this.is2D()&&!departure){this.focusSatellite(item,now,track);return;}
    // A known model size gives a framing that suits the actual vehicle.
    const catalogSize=this.entityScene.assets?.get(item.assetId)?.size_m??0;
    const operationsAircraft=this.operationsView&&item.entity.kind==='uam';
    // One way to an aircraft of a day, watched or simulated: cut to from far off, travelled to from near by.
    const cuts=this.operationsView&&!departure&&(operationsAircraft||item.entity.kind==='aircraft');
    const duration=(from,to)=>{
      const normal=approachDuration(from,to);
      return operationsAircraft?Math.min(1500,normal*.6):normal;
    };
    const size=(operationsAircraft?this.entityScene.sizeOf(item.assetId,true):0)||catalogSize;
    const floor=Math.max(20,size*1.5);
    const maxRange=operationsAircraft?Math.max(3000,floor):3000;
    const framing=size>0?Math.min(maxRange,Math.max(300,size*8)):(item.entity.kind==='satellite'?1500:600);
    // Never further away than the operator already is. Picking something from
    // close up asks for a look at it, not for the camera to back off to a
    // standard framing, which reads as the view running away from the thing
    // that was just clicked. The floor keeps the camera out of the model.
    const held=distance=>Number.isFinite(distance) && distance>0
      ? Math.min(framing,Math.max(floor,distance)) : framing;
    this.focusSize=size;
    const {heading,pitch}=this.viewAngle(),map=this.is2D();
    // The object keeps moving while the camera closes in, so the approach is
    // flown in the object's own frame: from where the camera is now relative
    // to the object to the chosen framing, recomputed every frame. A flight
    // towards the position at click time lands beside the object and snaps.
    // The pose is set in the world frame and the orientation blends from the
    // operator's view, so the object glides from where it was clicked to the
    // centre; anchoring on the first frame would swing it there at once.
    // On the map the same path is a pan and zoom: centre and width.
    this.entityScene.refreshPosition(item,now);
    let far;
    if(map){
      const centre=camera.positionCartographic,width0=this.range();
      far=!departure&&width0>1200;
      // On the map the same rule is about width: already tighter than the
      // framing means keep the width and only pan to it.
      const width1=mapWidthForRange(held(width0/2));
      this.focusRange=width1/2;
      this.approach={id:this.selected,map:true,centre0:{longitude:centre.longitude,latitude:centre.latitude},width0,width1,
        startedAt:now,track,duration:duration(width0,width1)};
    } else {
      const start=localOffset(C,item.position,camera.positionWC,new C.Cartesian3());
      const distance=C.Cartesian3.magnitude(start);
      far=!departure&&this.cutsTo(distance);
      if(operationsAircraft&&!departure&&distance>600)
        this.placeDocuments?.prepare(item.entity.longitude_deg,item.entity.latitude_deg,now);
      const orbit=track && !departure && operationsAircraft && item.entity.source==='scenario'
        ? aircraftOrbit(size,item.entity.heading_deg,this.touchCanvas) : null;
      const close=orbit && distance>orbit.range?orbit:null;
      const range=close?Math.min(held(distance),close.range):held(distance);
      this.focusRange=range;
      const end=offsetFromHeadingPitchRange(close?.heading??heading,close?.pitch??pitch,range,new C.Cartesian3());
      const view=approachView(camera.positionWC,camera.directionWC,camera.upWC,item.position,
        C.Ellipsoid.WGS84.geodeticSurfaceNormal(item.position,this.upScratch ??= new C.Cartesian3()));
      this.approach={id:this.selected,map:false,start,end,...view,startedAt:now,track,departure,
        checkSurface:!!close&&distance>600,
        clearance:Math.max(60,size*2.5),
        // How far the camera goes, for the sound of the move (a pull-back from the cabin has none).
        travel:departure?0:Math.abs(C.Cartesian3.magnitude(start)-range),
        duration:duration(distance,range)};
      if(track&&!departure&&item.entity.kind==='uam'){
        const aim={heading:close?.heading??heading,pitch:close?.pitch??pitch,range};
        const ride=this.approach.ride=this.rideIn(item.position,start,this.fleetRider(item,now),now,aim);
        this.approach.duration=Math.max(this.approach.duration,ride.duration);
        Object.assign(this.approach,{aim,least:this.approach.duration});
      }
    }
    const preparing=!map && this.entityScene.prepareFocus?.(item,now);
    // From far off a still of the present picture stays up while the camera, already at the aircraft behind it, takes in
    // the new place (its ground, its buildings, its model), and dissolves when that has arrived or after a bound. Flown
    // into, the tiles and buildings dropped in one by one (2026-12-17 on a phone, 2027-01-01 on a computer).
    const covered=cuts&&(far||this.heldPicture?.watch)&&this.prepareWatchStill(item);
    if(covered){
      Object.assign(this.approach,{cut:true,direct:true,waitModel:false,duration:650,travel:0});
    }else if(cuts&&far){
      Object.assign(this.approach,{cut:true,waitModel:Boolean(preparing),duration:650,travel:0});
      this.beginWatchCut('watch-aircraft');
    }else if(cuts&&this.approach.ride&&this.sendsAhead()){
      // From near by the view travels, and sets out once the end of the way is there. Until then the picture goes on.
      Object.assign(this.approach,{prepareUntil:now+TRAVEL.waitMs,ahead:true,riding:Math.abs(now-(this.rode?.at??-1e9))<100?this.rode.riding:null});
    }else if(preparing)this.approach.prepareUntil=now+250;
    this.focusPriorityUntil=now+2500;
    this.approaching=track;this.tracking=false;this.lastLod=0;
    this.stepApproach(now);
  }
  // Whether something this far off (m) is cut to rather than travelled to.
  cutsTo(distance) {return distance>(this.handheld?TRAVEL.handheldMetres:TRAVEL.metres);}
  // Whether the end of a way can be looked at before the view is there (view_ahead.js). A phone has no room for two places.
  sendsAhead() {return !this.handheld&&!this.is2D()&&Boolean(this.viewer.scene.preloadFlightCamera);}
  // Where what the camera rides with is, read each picture, or null when it rides with nothing.
  ridesWith() {
    const {approach,entityScene,items}=this,id=approach?.ride?approach.id:this.selected;
    if(approach?.ahead&&approach.prepareUntil||approach?.pose)return approach.riding??null;
    if((this.tracking||approach?.ride)&&items.has(id))return now=>{const item=items.get(id);if(item)entityScene.refreshPosition(item,now);return item?.position;};
    return this.flightAnchor?()=>this.flightLayer?.sample?.position:null;
  }
  // The picture goes on while the end of a move is loaded: the camera keeps going with what it rode with.
  rideAlong(approach,now) {
    const {Cartesian3}=this.C,camera=this.viewer.camera,at=approach.riding?.(now);
    if(at&&approach.rode)
      camera.setView({destination:new Cartesian3(camera.positionWC.x+at.x-approach.rode.x,camera.positionWC.y+at.y-approach.rode.y,camera.positionWC.z+at.z-approach.rode.z),
        orientation:{direction:Cartesian3.clone(camera.directionWC,new Cartesian3()),up:Cartesian3.clone(camera.upWC,new Cartesian3())}});
    approach.rode=at?Cartesian3.clone(at,approach.rode??new Cartesian3()):null;
  }
  // The end of the way is there: the move sets out, from where the view has got to meanwhile.
  setOut(approach,item,now) {
    const C=this.C,camera=this.viewer.camera,{Cartesian3}=C,start=localOffset(C,item.position,camera.positionWC,new Cartesian3());
    Object.assign(approach,{prepareUntil:0,start,frameAt:now,elapsed:0,
      ...approachView(camera.positionWC,camera.directionWC,camera.upWC,item.position,C.Ellipsoid.WGS84.geodeticSurfaceNormal(item.position,this.upScratch??=new Cartesian3()))});
    approach.ride=this.rideIn(item.position,start,this.fleetRider(item,now),now,approach.aim);
    approach.duration=Math.max(approach.least,approach.ride.duration);
    approach.parting={from:approach.rode,to:Cartesian3.clone(item.position,new Cartesian3())};
  }
  // The first part of the way still has the speed of what the view rode with, or of a view that stood still.
  partFrom(approach,item,now,position) {
    const p=approach.parting,w=parting(approach.elapsed/approach.duration);
    if(!w){approach.parting=null;return;}
    const at=p.from&&(approach.riding?.(now)??p.from);
    for(const axis of ['x','y','z'])position[axis]+=w*((at?at[axis]-p.from[axis]:0)-(item.position[axis]-p.to[axis]));
  }
  // The end of a way, `ms` from now: the aircraft flies on meanwhile, at the speed it has shown since it was pressed.
  endIn(approach,item,now,ms,pose) {
    const seen=approach.seen??={at:now,place:this.C.Cartesian3.clone(item.position,new this.C.Cartesian3())},passed=now-seen.at;
    if(passed>=60)for(const axis of ['x','y','z'])pose.position[axis]+=(item.position[axis]-seen.place[axis])/passed*Math.min(3000,Math.max(0,ms));
    return pose;
  }
  // A flight of the engine's own from near by: it sets out once its end is there, as the way to an aircraft does.
  goWhenThere(pose,commit,riding=null) {
    if(!this.sendsAhead()){commit();return;}
    const now=this.motion.now();
    this.approach={commit,pose,riding,startedAt:now,until:now+TRAVEL.waitMs};
    this.viewer.scene.requestRender?.();
  }
  // The view of a place from a bearing, an angle and a distance, as the engine's own flights end.
  poseAround(centre,heading,pitch,range) {
    const C=this.C,{Cartesian3,Matrix4}=C,frame=C.Transforms.eastNorthUpToFixedFrame(centre,C.Ellipsoid.WGS84,new Matrix4());
    const offset=offsetFromHeadingPitchRange(heading,pitch,range,new Cartesian3()),d={x:-offset.x/range,y:-offset.y/range,z:-offset.z/range},flat=Math.hypot(d.x,d.y)||1;
    const world=(x,y,z)=>Matrix4.multiplyByPointAsVector(frame,new Cartesian3(x,y,z),new Cartesian3());
    return {position:Matrix4.multiplyByPoint(frame,offset,new Cartesian3()),direction:world(d.x,d.y,d.z),up:world(-d.z*d.x/flat,-d.z*d.y/flat,flat)};
  }
  // Once a picture: what the end of a move needs is loaded on the way there, before one that waits for it, and under the
  // still of a cut, where the view is there already.
  stepAhead(now) {
    const {scene,camera}=this.viewer,here=Boolean(this.heldPicture?.watch)&&!this.is2D();
    const going=Boolean(this.approach&&!this.approach.cut||this.exteriorPullback?.ride||camera._currentFlight)&&Boolean(scene.preloadFlightCullingVolume)&&this.sendsAhead();
    if(!here&&!going||this.cockpit?.active){this.viewAhead?.rest(now);return;}
    (this.viewAhead??=new ViewAhead(scene,{city:()=>this.vworld3d?.tileset?.show?this.vworld3d.tileset:null,requests:this.C.RequestScheduler,gate:this.portRequests})).step(now,
      {error:this.detail?.value??2,here,waiting:here||this.waitsAhead(),kept:this.keptGround,cpuMs:this.frameInfo?.cpuMs});
  }
  // Whether a move from near by has yet to set out: what is wanted is its end, and the picture itself asks for next to nothing.
  waitsAhead() {const move=this.approach;return Boolean(move&&(move.ahead&&move.prepareUntil||move.pose&&move.commit));}
  // The move to an aircraft that the camera then rides with takes the view along (approach_path.js rideView). Held to the
  // heading, it ends as the follow camera stands (chase_follow.js): behind the aircraft and a little above it, the
  // aircraft framed as in follow. Zooming in and coming in behind are so one move, and nothing turns once it is there. The
  // free way ends at the bearing given.
  // `start` is the camera's place now, measured from `origin`, and `rider` the aircraft: its key for the follow camera,
  // where the camera centres it and the heading it is drawn with.
  rideIn(origin,start,rider,now,{heading,pitch,range}) {
    const C=this.C,camera=this.viewer.camera,v=C.Cartesian3;
    const frame=C.Transforms.eastNorthUpToFixedFrame(origin,C.Ellipsoid.WGS84,new C.Matrix4()),inverse=C.Matrix4.inverseTransformation(frame,new C.Matrix4());
    const local=vector=>C.Matrix4.multiplyByPointAsVector(inverse,vector,new v());
    const view=rideView(start,local(camera.directionWC),local(camera.upWC));
    const behind=this.chase?.seat({heading:rider.heading,now,key:rider.key});
    const facing=behind?behind.heading*RAD:heading,turn=facing-view.heading;
    const ride={key:rider.key,view,range,pitch,behind:Boolean(behind),facing,turn:Math.atan2(Math.sin(turn),Math.cos(turn))};
    // How high the eye stands over the ground as it sets out, up to the map's own 20 m, and whether it has a way to go.
    const here=camera.positionCartographic,ground=this.viewer.scene.globe?.getHeight?.(here);
    ride.clear=Number.isFinite(ground)&&here?.height>=ground?Math.min(20,Math.max(OUTSIDE.floor_m,here.height-ground)):20;
    ride.far=Math.hypot(start.x,start.y,start.z)>3*range;
    this.rideEnd(ride,rider,now);
    ride.duration=turnDuration(Math.hypot(ride.end.turn,ride.end.pitch-view.pitch)/RAD);
    return ride;
  }
  fleetRider(item,now) {return {key:item.entity.entity_id,at:this.fleetTarget(item),heading:drawnHeading(this.entityScene,item,now)};}
  flightRider(sample) {return {key:'single-flight',at:singleFlightTarget(this.C,this.flightLayer,sample.position),heading:sample.heading_deg};}
  // Where that move ends, as things stand this frame: behind the heading the aircraft has by now, on the spring the
  // follow camera then turns with, and no nearer the ground than the camera is kept while it follows (keepAboveGround).
  rideEnd(ride,rider,now) {
    const C=this.C,camera=this.viewer.camera,globe=this.viewer.scene.globe;
    const seat=ride.behind?this.chase?.seat({heading:rider.heading,now,key:ride.key}):null;
    if(seat){
      ride.elevation=seat.elevation*RAD;
      ride.turned=seat.heading*RAD-ride.facing;
    }
    const elevation=ride.elevation??-ride.pitch,turned=ride.turned??0;
    const offset=placeOffset((ride.facing+turned)/RAD+180,elevation/RAD,ride.range,this.rideScratch??=new C.Cartesian3());
    const frame=C.Transforms.eastNorthUpToFixedFrame(rider.at,C.Ellipsoid.WGS84,this.frameScratch??=new C.Matrix4());
    const place=C.Cartographic.fromCartesian(C.Matrix4.multiplyByPoint(frame,offset,this.placeScratch??=new C.Cartesian3()),C.Ellipsoid.WGS84,this.endPlace);
    this.endPlace=place;
    const wanted=place&&place.height<30000?clearanceHeight(place.height,globe?.getHeight?.(place),OUTSIDE.floor_m)-place.height:0;
    // The ground there is still arriving, and the strip at the foot of the picture may open or fold: both move the end
    // gently.
    const eased=(had,want)=>had===undefined?want:had+(want-had)*-Math.expm1(-Math.max(0,now-ride.at)/250);
    ride.rise=eased(ride.rise,wanted);offset.z+=ride.rise;
    const cover=this.chase?.cover,below=followBelow(this,ride.key);
    const framed=ride.behind||below===0;
    // The card is measured just after the first paint. While the move is only starting,
    // its own easing already carries that change. Later layout changes still ease in.
    const starting=this.approach?.ride===ride&&(this.approach.progress??0)<.02;
    ride.down=eased(starting?undefined:ride.down,framed?uncoveredBelow(this.viewer.canvas?.clientHeight,cover?.top,cover?.bottom,below):0);
    ride.across=eased(starting?undefined:ride.across,below===0?cover?.across||0:0);
    ride.at=now;
    const {side,lift}=aircraftFraming(offset,camera.frustum?.fovy,ride.across,ride.down);
    ride.end=rideDestination(offset,side,lift,ride.facing+turned,ride.turn+turned);
  }
  // The camera on that move at progress t, on the earth; `frame` is the aircraft's own. It goes over a hill that stands
  // in the way of an aircraft which was looked for and not seen, as high as the camera is kept anywhere else. It rises to
  // that height from the one it stood at, and comes down over the second half of the way to the one beside an aircraft.
  ridePlace(ride,t,frame,result) {
    const {Matrix4,Cartographic,Ellipsoid,Cartesian3}=this.C,pose=ridePose(ride.view,ride.end,t,result),{position}=result;
    Matrix4.multiplyByPoint(frame,pose.offset,position);
    Matrix4.multiplyByPointAsVector(frame,pose.direction,result.direction);
    Matrix4.multiplyByPointAsVector(frame,pose.up,result.up);
    const place=this.ridingOver=Cartographic.fromCartesian(position,Ellipsoid.WGS84,this.ridingOver);
    if(t<1&&place?.height<30000){
      const high=ride.far?ride.clear+(20-ride.clear)*cameraEase(Math.min(1,4*t)):ride.clear;
      const floor=high+(OUTSIDE.floor_m-high)*cameraEase(Math.max(0,2*t-1));
      const up=clearanceHeight(place.height,this.viewer.scene.globe?.getHeight?.(place),floor)-place.height;
      if(up>0)Cartesian3.add(position,Cartesian3.multiplyByScalar(Ellipsoid.WGS84.geodeticSurfaceNormal(position,this.upScratch??=new Cartesian3()),up,this.upScratch),position);
    }
    return result;
  }
  // A satellite is looked at from behind and a little above, along the way it is going (satellite_framing.js).
  // From far off it is a cut, not a flight: a still of the present picture stays over the map while the camera
  // stands a little way back on that line, and as the still fades the camera eases in. From close by it is a
  // short glide.
  focusSatellite(item,now,track) {
    const C=this.C,camera=this.viewer.camera;
    const size=this.entityScene.layers?.satellite?.showModels===false?0:this.entityScene.assets?.get(item.assetId)?.size_m??0;
    this.focusSize=size;
    this.entityScene.refreshPosition(item,now);
    const distance=C.Cartesian3.distance(camera.positionWC,item.position),framing=satelliteRange(size);
    // Never further away than the camera already is; never into the model.
    const range=Math.min(framing,Math.max(Math.max(20,size*1.5),distance));
    this.focusRange=range;
    const id=item.entity.entity_id,samples=this.entityScene.samples,at=samples?.renderTime?.(id);
    const was=Number.isFinite(at)?samples.positionAt?.(id,at-1,[0,0,0]):null;
    const travel=was?travelHeading({x:was[0],y:was[1],z:was[2]},item.position):NaN;
    const heading=Number.isFinite(travel)?travel:this.viewAngle().heading;
    const pitch=satellitePitch(C.Cartographic.fromCartesian(item.position)?.height);
    const end=offsetFromHeadingPitchRange(heading,pitch,range,new C.Cartesian3());
    const far=distance>range*SATELLITE_CUT.farTimes;
    const cut=far&&this.holdPicture(item,{bounds:SATELLITE_CUT.bounds,fadeMs:SATELLITE_CUT.fadeMs,report:false,
      maxWidth:this.handheld?1024:4096,needsModel:size>0});
    if(cut){
      // Behind the still: on the same line a few framings back, already looking at the satellite.
      camera.lookAt(item.position,offsetFromHeadingPitchRange(heading,pitch,range*SATELLITE_CUT.pushFrom,new C.Cartesian3()));
      camera.lookAtTransform(C.Matrix4.IDENTITY);
    }
    const start=localOffset(C,item.position,camera.positionWC,new C.Cartesian3());
    const view=approachView(camera.positionWC,camera.directionWC,camera.upWC,item.position,
      C.Ellipsoid.WGS84.geodeticSurfaceNormal(item.position,this.upScratch ??= new C.Cartesian3()));
    this.approach={id:this.selected,map:false,start,end,...view,startedAt:now,track,departure:false,checkSurface:false,clearance:60,
      underPicture:cut,travel:cut?0:Math.abs(distance-range),duration:cut?SATELLITE_CUT.pushMs:satelliteGlideMs(distance,range)};
    this.entityScene.prepareFocus?.(item,now);
    this.focusPriorityUntil=now+2500;
    this.approaching=track;this.tracking=false;this.lastLod=0;
    this.stepApproach(now);
  }
  // Land a running approach now, in one frame, at the framing it was flying to.
  //
  // Entering a cockpit does not need the journey: a loading screen covers the
  // map until the seat is ready, so the flight would be seconds the operator
  // spends watching nothing. What is still wanted is where the approach *ends* --
  // the camera anchored on the aircraft at its framing, tracking it -- because
  // that is the view they are handed back when they leave the cockpit, and it is
  // what the external follow is built on. Dropping the approach altogether would
  // have left them wherever they happened to be looking beforehand.
  finishApproach(now=this.motion.now()) {
    const approach=this.approach;if(!approach)return false;
    approach.cancelStill?.();
    // The 250 ms model hold has nothing left to wait for here: the seat is only
    // asked for once the model is ready.
    approach.prepareUntil=0;approach.direct=true;approach.clock=now;
    this.stepApproach(Math.max(now,(approach.frameAt??approach.startedAt)+(approach.duration??0)+1));
    return !this.approach;
  }
  terrainNotice(visible) {
    if(Boolean(this.showingTerrain)===visible)return;
    this.showingTerrain=visible;
    this.onDestinationPreparation?.({phase:visible?'terrain':'ready'});
  }
  // A coarse parent tile can be higher than an entire vertiport. Closing in
  // before its children arrive would hide the aircraft and force the ground
  // clamp to permanently steepen the orbit. Keep moving at a wider angle
  // while the last tiles arrive. Never change the target or wait on the whole
  // globe, and never slow a forced finish or an operator's own camera move.
  approachStep(move,target,now,step) {
    if(!move.checkSurface)return step;
    const {C,viewer}=this;
    if(!this.terrainFlat && step<move.duration && now-(move.coveredAt??now)<2800 &&
        C.Cartesian3.distance(viewer.camera.positionWC,target.position)<320){
      const point=C.Cartographic.fromCartesian(target.position,C.Ellipsoid.WGS84,this.cartographicScratch??=new C.Cartographic());
      const ground=point&&viewer.scene.globe.getHeight(point);
      if(Number.isFinite(ground)&&ground>point.height+.25){
        move.coveredAt??=now;
        this.terrainNotice(now-move.coveredAt>=240);
        return step*.12;
      }
    }
    this.terrainNotice(false);
    return step;
  }
  // A still of the picture as it is now, laid over the map, and the watch that takes it away once the view
  // behind it has arrived: the ground and the city have stopped loading and the aircraft has its model, no
  // sooner than the first bound and no later than the second (performance_profile.js pickHoldMs).
  // A pressed satellite (focusSatellite) gives its own bounds, a longer fade, the full picture on a desktop, no
  // loading card, and waits for a model only when one is drawn. A change of the look (holdLook) says itself when the
  // view behind is whole.
  holdPicture(item,{bounds=HANDHELD_FRAME.pickHoldMs,fadeMs=240,report=true,maxWidth=1024,needsModel=true,arrived=null,region=false,watch=false,drawn=false}={}) {
    // A change of the look and another reason at the same time, or one region after another: the picture that is up
    // stays, because there is nothing to see behind it yet, and it waits for both. Any other picture gives way to the next.
    const up=this.heldPicture,kept=up&&(arrived||up.look||region&&up.region||watch&&up.watch)?up:null;
    if(up&&!kept)this.releasePicture(true);
    const v=this.viewer;
    let {still,names}=kept??{};
    if(!still){
      still=keepStill(v,{maxWidth,fadeMs,drawn});
      if(!still)return false;
      // The names laid over the map at the screen's resolution are not in the drawing buffer: the still carries
      // a copy of them as they stood (the day's aircraft, a planned flight's own), which goes with it.
      names=[this.entityScene.layers?.uam?.labels,this.flightLayer?.names].map(plates=>plates?.still?.()).filter(Boolean);
      for(const copy of names){copy.style.transition=`opacity ${fadeMs}ms ease`;v.container.append(copy);}
    }
    // Past `patience` (ms) ground that is drawn at all is enough: what stands round it may follow. Without ground there is
    // no Earth to show, and the picture stays.
    const [least,most,patience=most]=bounds,since=performance.now();
    this.settledFrames=this.nearFrames=0;
    this.pendingWheelPixels=0;this.cameraGlide?.reset();this.renderBudget?.snap();
    // No item: a cut of the view itself (the satellite map's way back to the whole Earth, workspace.js earthView).
    const id=item?.entity?.entity_id??null;
    const place=()=>{
      const target=id===null?null:this.items.get(id),age=performance.now()-since;
      // A photograph whose server has stopped answering does not hold up a region either (waitForInitialView).
      if(region&&age>=patience)this.vworldImagery?.deferStalledTiles?.();
      // The lamps of a night belong to it as the ground does, and have as long again to come.
      const late=age>=patience&&this.groundDrawn()&&(age>=2*patience||!this.sceneAtmosphere?.streets?.arriving);
      const ground=this.groundStands(),near=watch&&this.nearCityStands(),settled=ground&&this.destinationSettled();
      // Over a city that comes in as far as the eye reaches a cut opens once the ground and the blocks near by are there.
      const pending=watch?pendingView(this):null,complete=settled&&!pending||near&&ground&&pending==='buildings'&&this.vworld3d?.tileset?._requestedTilesInFlight!==undefined;
      const stands=complete||late;
      const model=!needsModel||!target||aircraftReady(target)||target.failed;
      if(watch){
        // Reuse these checks. Never ask Cesium a second time per tick. A
        // re-queued tile cannot undo a step. Only the reveal ends the wait.
        const file=needsModel&&target?.model?.ready&&!target.failed;
        const checked=Number(Boolean(ground))+Number(Boolean(settled))+Number(Boolean(file))+Number(Boolean(needsModel&&target&&model&&!target.failed));
        reason.progress=Math.max(reason.progress,checked/(needsModel?5:3));
        reason.pending=!model?'watch-aircraft':complete?'':'watch-surroundings';
      }
      return age>=least&&stands&&model;
    };
    // Replacing a destination must not wait for the abandoned aircraft. A
    // concurrent change of light, however, still has to finish on this view.
    const previous=(kept?.reasons??[]).filter(reason=>!watch||!reason.watch);
    const reason={met:arrived??place,until:since+most,watch,progress:0,id,firstTile:this.buildingStreamingDiagnostics?.loaded??0};
    const reasons=[...previous,reason];
    kept?.stop?.();
    const held=this.heldPicture={still,names,reasons,fadeMs:kept?.watch?kept.fadeMs:fadeMs,report:report||kept?.report===true,
      lookInput:kept?.lookInput,
      // Under it nobody sees a long picture, and it lifts the sooner the more each gets done.
      covers:Boolean(kept?.covers||watch&&(this.coverMap(1,true),true)),
      watch:watch||kept?.watch,region:region||(!watch&&kept?.region),look:Boolean(arrived||kept?.look),stop:v.scene.postRender.addEventListener(()=>{
      const now=performance.now();
      if(reasons.every(reason=>now>=reason.until||reason.met()))this.releasePicture();
      else v.scene.requestRender?.();
    })};
    if(held.watch){
      const stop=held.stop,deadline=Math.max(...reasons.map(reason=>reason.until));
      const timeout=setTimeout(()=>{if(this.heldPicture===held)this.releasePicture();},Math.max(0,deadline-since));
      const notice=setTimeout(()=>{
        if(this.heldPicture===held&&!held.report){
          held.report=true;this.reportDestination({phase:held.watch});
        }
      },WATCH_VIEW.noticeMs);
      held.stop=()=>{stop?.();clearTimeout(timeout);clearTimeout(notice);};
    }
    if(report)this.reportDestination({phase:'watch-aircraft'});
    return true;
  }
  releasePicture(immediate=false) {
    const held=this.heldPicture;if(!held)return;
    this.heldPicture=null;held.stop?.();held.lookInput?.stop();
    if(held.covers)this.coverMap(-1);
    if(held.report!==false)this.reportDestination({phase:'ready'});
    const parts=[held.still,...held.names??[]];
    if(!held.watch){dissolve(parts,held.fadeMs??240,immediate);return;}
    this.watchOpenedAt=performance.now();
    const reason=held.reasons?.find(row=>row.watch);
    if(!immediate&&held.report&&reason?.pending){
      // A cold city may keep streaming after the camera is available.
      // Keep only the clock's small cue, without another render listener.
      this.watchDetail={id:reason.id,phase:reason.pending,next:this.watchOpenedAt+150,until:this.watchOpenedAt+8000,
        firstTile:reason.firstTile,countAt:0,tiles:0};
    }
    const fade=immediate||this.reducedMotion||globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches?0:held.fadeMs;
    if(!fade){dissolve(parts,0,true);return;}
    for(const part of parts)part.style.transition=`opacity ${fade}ms cubic-bezier(.4,0,.2,1)`;
    const remove=dissolve(parts,fade),animation=focusView(this.viewer.canvas,fade,this.handheld);
    const timer=setTimeout(()=>{this.cancelOverlap=null;},fade+80);
    this.cancelOverlap=()=>{clearTimeout(timer);animation?.cancel();remove();this.cancelOverlap=null;};
  }
  // The first regular postRender still has the old camera's complete drawing
  // buffer. Use it for the dissolve instead of drawing an extra map inside
  // the click. The aircraft can start loading while that frame is in flight.
  prepareWatchStill(item) {
    const {scene}=this.viewer,approach=this.approach;
    if(this.heldPicture||!scene.postRender?.addEventListener)return this.holdWatchView(item);
    const stop=scene.postRender.addEventListener(()=>{
      if(!approach.cancelStill)return;
      approach.cancelStill();
      if(this.approach!==approach||(item&&this.selected!==approach.id))return;
      if(!this.holdWatchView(item,true)){
        approach.direct=false;
        this.beginWatchCut(item?'watch-aircraft':'watch-map');
      }else if(approach.commit)approach.direct=true;
      scene.requestRender?.();
    });
    approach.cancelStill=()=>{stop?.();approach.cancelStill=null;};
    scene.requestRender?.();
    return true;
  }
  holdWatchView(item=null,drawn=false) {
    this.watchDetail=null;
    this.cancelOverlap?.();
    this.watchOpenedAt=performance.now();
    const held=this.holdPicture(item,{bounds:WATCH_VIEW.bounds,fadeMs:WATCH_VIEW.fadeMs,report:false,drawn,
      maxWidth:this.handheld?960:1920,needsModel:Boolean(item&&!this.is2D()&&(item.model||item.loading||this.entityScene.assets?.has(item.assetId))),region:!item,
      watch:item?'watch-aircraft':'watch-map'});
    if(held)this.watchOpenedAt=Infinity;
    return held;
  }
  viewSoundGain(now) {return viewGain(now,this.watchOpenedAt);}
  get watchPreparation() {
    const held=this.heldPicture;
    return held?.report&&held.watch?held.watch:this.watchDetail?.phase??'';
  }
  get watchProgress() {
    if(!this.heldPicture?.report)return null;
    return this.heldPicture.reasons.find(reason=>reason.watch)?.progress||null;
  }
  get watchTiles() {return this.watchDetail?.tiles??0;}
  updateWatchDetail() {
    const detail=this.watchDetail;if(!detail)return;
    const now=performance.now();
    if(now<detail.next)return;
    const item=detail.id&&this.items.get(detail.id);
    if(now>=detail.until||detail.id&&(!item||item.failed||this.selected!==detail.id)){
      this.watchDetail=null;return;
    }
    detail.next=now+150;
    if(detail.phase==='watch-aircraft'&&item&&!aircraftReady(item))return;
    if(this.groundStands()&&!this.sceneAtmosphere?.bare&&!pendingView(this)){this.watchDetail=null;return;}
    detail.phase='watch-surroundings';
    // The total changes as the aircraft moves. Count tiles delivered since
    // the cut, using the existing counter rather than another tile listener.
    if(now>=detail.countAt){
      detail.countAt=now+600;
      detail.tiles=Math.max(0,(this.buildingStreamingDiagnostics?.loaded??0)-detail.firstTile);
    }
  }
  endWatchView() {
    this.beadWarm=null;
    this.approach?.cancelStill?.();
    if(this.approach?.commit)this.approach=null;
    this.watchDetail=null;
    if(this.heldPicture?.watch)this.releasePicture(true);
    this.cancelOverlap?.();
    this.watchOpenedAt=undefined;
  }
  // The loading card of a destination. While a still has one of its own up, nothing else may call the place ready.
  reportDestination(state) {
    // No flash of the ordinary loading card during a quick dissolve.
    if(this.heldPicture?.watch&&state?.phase!==this.heldPicture.watch)return;
    if(this.heldPicture&&this.heldPicture.report!==false&&state?.phase==='ready')return;
    this.destinationReport?.(state);
  }
  // The Earth is in the picture, and no tile that is missing keeps it from the detail this view asks for.
  groundDrawn() {
    const surface=this.viewer.scene.globe?._surface;
    return (surface?._tilesToRender?.length??0)>0&&!surface._tileLoadQueueHigh?.length&&!this.globeTileRetention?.bare?.();
  }
  // A hand on the map ends what the map was showing by itself: the opening, and the picture held over a change of region.
  takeOver() {
    this.opening?.letGo();
    if(this.heldPicture?.watch){this.heldPicture.fadeMs=170;this.releasePicture();}
    else if(this.heldPicture?.region&&this.groundDrawn())this.releasePicture();
    this.watchDetail=null;
  }
  // Whether what a held pick is waiting for has stopped arriving: no ground tile queued for loading (the preload
  // camera's included), no building tile of the photo city on its way and at night the lights laid, for a few frames running.
  destinationSettled() {
    const surface=this.viewer.scene.globe?._surface;
    const ground=(surface?._tileLoadQueueHigh?.length??0)+(surface?._tileLoadQueueMedium?.length??0);
    const stats=this.vworld3d?.tileset?.show?this.vworld3d.tileset._statistics:null;
    const city=stats?(stats.numberOfPendingRequests??0)+(stats.numberOfTilesProcessing??0):0;
    const settled=ground===0&&city===0&&!this.sceneAtmosphere?.streets?.arriving;
    this.settledFrames=settled?(this.settledFrames??0)+1:0;
    return this.settledFrames>=4;
  }
  // Whether the city near the view is there: no block of it asked for, on its way or being finished, for a few pictures running.
  nearCityStands() {
    const city=this.vworld3d?.tileset?.show?this.vworld3d.tileset:null;
    const coming=tile=>tile._contentState<3&&tile._distanceToCamera<WATCH_VIEW.nearM;   // not READY yet
    const missing=['_requestedTiles','_requestedTilesInFlight','_processingQueue'].some(list=>city?.[list]?.some?.(coming));
    this.nearFrames=missing?0:(this.nearFrames??0)+1;
    return this.nearFrames>=4;
  }
  // Share cancellation with all other approaches, including the Home button.
  beginWatchCut(phase) {
    this.pendingWheelPixels=0;
    this.cameraGlide?.reset();this.renderBudget?.snap();
    this.watchNotice=true;
    this.onDestinationPreparation?.({phase});
    this.viewer.scene.requestRender?.();
  }
  queueWatchView(commit) {
    this.motion.cancel();this.stopTracking();this.viewer.camera.cancelFlight();
    // A port read can finish mid-frame. Keep its camera move outside the
    // scene traversal and take the last view from the next normal draw.
    if(!this.heldPicture&&this.viewer.scene.postRender?.addEventListener){
      this.approach={cut:true,commit,startedAt:this.motion.now()};
      this.prepareWatchStill(null);
      return;
    }
    if(this.holdWatchView()){commit();this.viewer.scene.requestRender?.();return;}
    this.approach={cut:true,commit,startedAt:this.motion.now()};
    this.beginWatchCut('watch-map');
  }
  stepApproach(now,{maxStep=Infinity}={}) {
    const approach=this.approach;if(!approach)return false;
    const age=now-approach.startedAt;
    if(approach.cancelStill){
      if(age<150){this.viewer.scene.requestRender?.();return true;}
      approach.cancelStill();approach.direct=false;
      this.beginWatchCut(approach.commit?'watch-map':'watch-aircraft');
    }
    if(approach.commit){
      const {pose}=approach;
      if(pose){this.rideAlong(approach,now);this.preloadDestination(pose);}
      const waiting=pose?now<approach.until&&!this.viewAhead?.stands:!approach.direct&&age<150;
      if(waiting)this.viewer.scene.requestRender?.();
      else{
        this.approach=null;this.clearPreload();approach.commit();
      }
      return true;
    }
    const target=this.items.get(approach.id);
    if(!target || this.selected!==approach.id){this.stopTracking();return false;}
    const C=this.C,camera=this.viewer.camera;
    let step=Math.max(0,Math.min(maxStep,now-(approach.frameAt??approach.startedAt)));
    approach.frameAt=now;
    if(approach.prepareUntil){
      step=0;
      const model=aircraftReady(target)||target.failed;
      if(approach.ahead){
        this.entityScene.refreshPosition(target,now);this.rideAlong(approach,now);
        if(model&&this.viewAhead?.stands||now>=approach.prepareUntil)this.setOut(approach,target,now);
        else{
          this.rideEnd(approach.ride,this.fleetRider(target,now),now);
          const frame=C.Transforms.eastNorthUpToFixedFrame(this.fleetTarget(target,0),C.Ellipsoid.WGS84,this.frameScratch??=new C.Matrix4());
          this.preloadDestination(this.endIn(approach,target,now,approach.prepareUntil-now+approach.duration,this.ridePlace(approach.ride,1,frame,this.goalScratch??=ridePoses(C))));
          this.viewer.scene.requestRender?.();
          return true;
        }
      }else if(model||now>=approach.prepareUntil)approach.prepareUntil=0;
    }
    // A pressed satellite's ease-in waits under its still and starts as the still fades (focusSatellite).
    if(approach.underPicture){if(this.heldPicture)step=0;else approach.underPicture=false;}
    // Only camera animation is bounded after a missed render. Entity positions
    // still sample the real display clock; physics/replay time is not slowed.
    this.entityScene.refreshPosition(target,now);
    if(approach.ride){const at=approach.clock??now;this.rideEnd(approach.ride,this.fleetRider(target,at),at);}
    // Give the local terrain and foreground imagery several frames, even
    // for a warm model. Never wait for the global tile queue to empty.
    const waiting=approach.cut&&!approach.direct&&(age<(approach.map?150:320)||
      (age<approach.duration&&approach.waitModel&&!aircraftReady(target)&&!target.failed));
    if(approach.cut){
      if(!waiting){this.endApproach(target,1);return true;}
      this.viewer.scene.requestRender?.();
      if(approach.map)return true;
      approach.elapsed=approach.duration;
    }else approach.elapsed=(approach.elapsed??0)+this.approachStep(approach,target,now,step);
    // The move is heard once it is really being flown: one landed in a single frame (a cockpit
    // entry behind its cover) is never heard, and neither is the wait for the model.
    if(!approach.heard&&approach.travel>0&&approach.elapsed>0&&approach.elapsed<approach.duration){
      approach.heard=true;this.cue('trn.fly',{duration:(approach.duration-approach.elapsed)/1000,distanceM:approach.travel});
    }
    const t=approach.progress=cameraEase(Math.min(1,approach.elapsed/approach.duration));
    if(approach.map){
      const goal=C.Cartographic.fromCartesian(target.position,C.Ellipsoid.WGS84,this.cartographicScratch ??= new C.Cartographic());
      const width=t<=0?approach.width0:t>=1?approach.width1:Math.exp(Math.log(approach.width0)+(Math.log(approach.width1)-Math.log(approach.width0))*t);
      const c0=approach.centre0;
      camera.setView({destination:C.Cartesian3.fromRadians(c0.longitude+(goal.longitude-c0.longitude)*t,c0.latitude+(goal.latitude-c0.latitude)*t,width)});
    } else {
      // The approach starts in the original contact frame. Ease in the
      // centre correction with the move and hand off at exactly that pivot.
      const aim=this.fleetTarget(target,approach.cut||approach.direct?t:t*this.hullShare(target,now));
      const frame=C.Transforms.eastNorthUpToFixedFrame(aim,C.Ellipsoid.WGS84,this.frameScratch ??= new C.Matrix4());
      const poseAt=(progress,result)=>approach.ride?this.ridePlace(approach.ride,progress,frame,result)
        :approachPose(approach,progress,aim,(offset,at)=>C.Matrix4.multiplyByPoint(frame,offset,at),
          C.Ellipsoid.WGS84.geodeticSurfaceNormal(aim,this.upScratch ??= new C.Cartesian3()),result);
      const pose=poseAt(t,this.poseScratch ??= ridePoses(C));
      if(waiting){this.preloadDestination(pose);return true;}
      if(approach.parting)this.partFrom(approach,target,now,pose.position);
      camera.setView({destination:pose.position,orientation:{direction:pose.direction,up:pose.up}});
      this.approachDetail=motionScreenSpaceError(t);
      if(t<1)this.preloadDestination(this.endIn(approach,target,now,approach.duration-approach.elapsed,poseAt(1,this.goalScratch ??= ridePoses(C))));
    }
    if(t>=1)this.endApproach(target,1);
    return true;
  }
  // While the camera is on its way, Cesium loads tiles for wherever it is at
  // that moment. Its flight-preload camera, the one its own flights use, is
  // pointed at where this approach will land, so the photo city there is
  // largely loaded by the time the camera arrives. That pass reaches 3D tiles
  // only, never the ground: of that, a few photos no finer than level 15 are
  // made ready on the way (vworld_imagery.js prepareForeground), and the rest
  // is asked for on arrival. Cleared as soon as the approach ends.
  preloadDestination(pose) {
    const C=this.C,scene=this.viewer.scene,camera=this.viewer.camera,pre=scene.preloadFlightCamera,frustum=camera.frustum;
    if(!pre || !('preloadFlightCullingVolume' in scene) || typeof frustum?.clone!=='function')return;
    C.Cartesian3.clone(pose.position,pre.position);C.Cartesian3.clone(pose.direction,pre.direction);C.Cartesian3.clone(pose.up,pre.up);
    C.Cartesian3.cross(pre.direction,pre.up,pre.right);frustum.clone(pre.frustum);
    if(Number.isFinite(pose.fov))pre.frustum.fov=pose.fov;
    if(Number.isFinite(pose.near))pre.frustum.near=pose.near;
    scene.preloadFlightCullingVolume=pre.frustum.computeCullingVolume(pre.positionWC,pre.directionWC,pre.upWC);
    // Cesium runs the preload pass only while one of its own flights is
    // active. This approach is that flight; the instance override is removed
    // with the preload so the prototype answer returns afterwards.
    if(typeof camera.canPreloadFlight==='function' && !Object.hasOwn(camera,'canPreloadFlight'))camera.canPreloadFlight=()=>true;
  }
  clearPreload() {
    if(this.watchNotice){this.watchNotice=false;this.onDestinationPreparation?.({phase:'ready'});}
    this.terrainNotice(false);
    const scene=this.viewer.scene,camera=this.viewer.camera;
    if('preloadFlightCullingVolume' in scene)scene.preloadFlightCullingVolume=undefined;
    if(Object.hasOwn(camera,'canPreloadFlight'))delete camera.canPreloadFlight;
    this.approachDetail=0;
  }
  prepareCabinView(pose,now=performance.now()) {
    const {scene,camera}=this.viewer;
    // A real flight or a running map approach owns the secondary camera.
    if(!pose||this.approach||camera._currentFlight||scene.preloadFlightCullingVolume&&scene.preloadFlightCullingVolume!==this.cabinPreload)return;
    this.preloadDestination(pose);
    this.cabinPreload=scene.preloadFlightCullingVolume;
    this.cabinPhotoUntil=now+1250;
    scene.requestRender?.();
  }
  cabinExteriorPose(sample,frustum,item=null,offset=null) {
    if(!sample?.position&&!item?.position)return null;
    const C=this.C,at=sample?.position,v=C.Cartesian3;
    const target=item?.position?this.fleetTarget(item):singleFlightTarget(C,this.flightLayer,at);
    const range=Math.max(this.firstRange(item),v.distance(this.viewer.camera.positionWC,target));
    offset??=offsetFromHeadingPitchRange(C.Math.toRadians(sample?.heading_deg||0),-CHASE.elevation_deg*RAD,range,new v());
    const frame=C.Transforms.eastNorthUpToFixedFrame(target);
    const position=C.Matrix4.multiplyByPoint(frame,offset,new v()),direction=v.normalize(v.subtract(target,position,new v()),new v());
    const radial=C.Ellipsoid.WGS84.geodeticSurfaceNormal(target,new v());
    const right=v.normalize(v.cross(direction,radial,new v()),new v());
    return {position,direction,up:v.cross(right,direction,new v()),near:frustum?.near,fov:frustum?.fov};
  }
  // Remember the operator's actual exterior orbit only when it belongs to this aircraft.
  cabinReturnOffset(item,sample){
    const C=this.C,c=this.viewer.camera;
    if((item?this.tracking&&this.selected===item.entity.entity_id:this.flightAnchor)&&
        !C.Matrix4.equals(c.transform,C.Matrix4.IDENTITY)){
      const span=(item?this.entityScene.sizeOf(item.assetId,true):this.flightLayer.asset()?.size_m)||10;
      // From the aircraft itself: the chase view looks at a point above it (chase_follow.js).
      const from=this.followOffset(new C.Cartesian3()),range=C.Cartesian3.magnitude(from);
      if(range>0){
        const exterior=Math.max(8,span*1.1,Math.min(range,Math.max(900,span*75)));
        return C.Cartesian3.multiplyByScalar(from,exterior/range,from);
      }
    }
    const heading=item?.entity.heading_deg??sample?.heading_deg??0;
    return offsetFromHeadingPitchRange(C.Math.toRadians(heading),-CHASE.elevation_deg*RAD,this.firstRange(item),new C.Cartesian3());
  }
  leaveCabinForTracking(item,sample,end,reduced,track=true){
    if(!end||(!item&&!sample?.position))return false;
    const C=this.C,camera=this.viewer.camera,v=C.Cartesian3,now=performance.now();
    this.motion.cancel();camera.cancelFlight();this.cameraGlide?.reset();this.cameraSpring?.reset();
    this.trackingAnchor=null;this.springStateTime=undefined;
    if(item)this.entityScene.refreshPosition(item,now);
    const at=sample?.position,target=item?.position?this.fleetTarget(item):singleFlightTarget(C,this.flightLayer,at);
    const span=(item?this.entityScene.sizeOf(item.assetId,true):this.flightLayer.asset()?.size_m)||10;
    const length=v.magnitude(end);
    if(!(length>0))return false;
    const clearance=Math.max(8,span*1.1),range=Math.max(clearance,length);
    end=v.multiplyByScalar(end,range/length,new v());
    // Some aircraft origins are below the fuselage. Fit the actual bounds
    // around that orbit anchor as the curtain opens, including in a narrow view.
    const model=item?.model??this.flightLayer?.model,bounds=model?.ready&&model.boundingSphere;
    const f=camera.frustum,halfAngle=Math.atan(Math.tan((f?.fovy??0)/2)*Math.min(1,f?.aspectRatio??1));
    const fit=bounds?.radius>0&&halfAngle>0?(bounds.radius+v.distance(bounds.center,target))/Math.sin(halfAngle):clearance;
    const start=Math.min(range,Math.max(clearance,fit));
    this.tracking=Boolean(item);this.focusSize=item?span:0;this.focusRange=range;this.lastLod=0;
    if(item&&target!==item.position)this.trackingAnchor=v.clone(target);
    this.flightAnchor=item?null:v.clone(target);this.followedFlightSample=item?null:sample;
    const pullback={end,range,start,started:now,releaseAtEnd:!track,
      // Held to the heading it goes out behind the aircraft, where the follow camera then stands (chase_follow.js).
      behind:track&&(!item||item.entity.kind==='uam')&&this.chase?.style==='heading'};
    this.exteriorPullback=reduced||range===start?null:pullback;
    if(!pullback.behind||!this.pullBehind(pullback,item?this.fleetRider(item,now):this.flightRider(sample),this.exteriorPullback?0:1,this.rideClock()))
      camera.lookAt(target,this.exteriorPullback?v.multiplyByScalar(end,start/range,this.scratch):end);
    if(!this.exteriorPullback&&!track)this.stopTracking(true);
    this.viewer.scene.requestRender();return true;
  }
  // The camera at progress t (0 to 1) of that way out, behind the aircraft as it flies on: the follow camera's own place
  // at that distance, so that nothing is left to turn once it is out. Answers whether the heading is known.
  pullBehind(p,rider,t,now){return this.standBehind(rider,p.start*(p.range/p.start)**t,now,t);}
  // The camera at its follow range, with the framing applied by the share `t`.
  standBehind(rider,range,now,t=1){
    const C=this.C,seat=this.chase?.seat({heading:rider.heading,now,key:rider.key});
    if(!seat)return false;
    const camera=this.viewer.camera,cover=this.chase.cover,elevation=seat.elevation*RAD;
    const offset=placeOffset(seat.heading+180,seat.elevation,range,this.rideScratch??=new C.Cartesian3());
    const down=t*uncoveredBelow(this.viewer.canvas?.clientHeight,cover.top,cover.bottom,followBelow(this,rider.key));
    const lift=liftFor(offset,lookTilt(elevation,camera.frustum?.fovy,down));
    const up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(rider.at,this.upScratch??=new C.Cartesian3());
    const look=C.Cartesian3.add(rider.at,C.Cartesian3.multiplyByScalar(up,lift,new C.Cartesian3()),new C.Cartesian3());
    offset.z-=lift;
    camera.lookAt(look,offset);
    this.chase.take({key:rider.key,now,origin:look,lift,down});
    return true;
  }
  stepExteriorPullback(now,shown=now){
    const p=this.exteriorPullback;if(!p)return;
    if(p.ride){if(!this.followedFlightSample)this.stepFlightRide(shown);return;}
    if((!this.tracking&&!this.flightAnchor)||this.C.Matrix4.equals?.(this.viewer.camera.transform,this.C.Matrix4.IDENTITY)){
      this.exteriorPullback=null;return;
    }
    // Check the end time directly. Subtracting a fractional timestamp can leave t just short of one.
    const duration=850,t=now>=p.started+duration?1:Math.max(0,(now-p.started)/duration),smooth=t*t*(3-2*t);
    // A logarithmic range gives similar on-screen speed near the hull and further out.
    const range=p.start*(p.range/p.start)**smooth,c=this.viewer.camera,item=this.tracking?this.items.get(this.selected):null;
    const rider=!p.behind?null:item?this.fleetRider(item,shown):this.followedFlightSample?.position?this.flightRider(this.followedFlightSample):null;
    // The free way was asked for on the way out behind the aircraft: on along the line the camera is on.
    if(!rider||!this.pullBehind(p,rider,smooth,shown))
      c.lookAtTransform(c.transform,p.behind?this.C.Cartesian3.multiplyByScalar(c.position,range/this.C.Cartesian3.magnitude(c.position),this.scratch)
        :this.C.Cartesian3.multiplyByScalar(p.end,range/p.range,this.scratch));
    if(t===1)this.cancelExteriorPullback();
  }
  cancelExteriorPullback(){
    if(this.exteriorPullback?.ride){this.stepFlightRide(this.exteriorPullback.at??this.rideClock(),true);return;}
    const release=this.exteriorPullback?.releaseAtEnd;this.exteriorPullback=null;
    if(release)this.stopTracking(true);
  }
  // Let go of without riding on: somebody else places the camera.
  dropPullback(){if(this.exteriorPullback?.ride)this.clearPreload();this.exteriorPullback=null;}
  // On its way to an aircraft: of the fleet, or a single flight.
  get travelling(){return Boolean(this.approach||this.exteriorPullback?.ride);}
  get operationsView(){return this.entityScene?.operationsView===true;}
  set operationsView(active){
    this.entityScene.operationsView=active;this.entityScene.needsLod=true;
    if(!active)this.cancelExteriorPullback();
  }
  // How the follow camera rides (chase_follow.js): 'free' keeps its own bearing over the ground, 'heading' turns with
  // the aircraft on a spring arm and looks a little above it, so the aircraft sits in the lower middle of the view.
  get followStyle(){return this.chase?.style??'free';}
  setFollowStyle(style){
    const applied=(this.chase??=new ChaseFollow()).setStyle(style),out=this.exteriorPullback;
    // On the way out behind the aircraft: the free way goes on from where the camera is, to the same distance.
    if(out?.behind&&applied!=='heading'&&!out.releaseAtEnd){this.cancelExteriorPullback();this.motion.moveTo(this.range(),out.range);}
    this.viewer?.scene?.requestRender?.();
    return applied;
  }
  // The panels over the top and the bottom of the map's middle (CSS px): the chase view frames what they leave open.
  setFollowCover(top,bottom,across=0){Object.assign((this.chase??=new ChaseFollow()).cover,{top,bottom,across});}
  // Where the frame the camera rides in stands (a Cesium matrix keeps its translation at 12 to 14).
  followFrame(){
    const m=this.viewer.camera.transform,at=this.chaseFrom??={x:0,y:0,z:0};
    at.x=m?.[12];at.y=m?.[13];at.z=m?.[14];
    return at;
  }
  // From the aircraft to that frame (east, north, up).
  followShift(){
    const at=this.followFrame(),aside=this.chase?.asideAt(at),shift=this.chaseShift??={x:0,y:0,z:0};
    shift.x=aside?.x??0;shift.y=aside?.y??0;shift.z=(aside?.z??0)+(this.chase?.liftAt(at)??0);
    return shift;
  }
  // From the aircraft itself to the camera (east, north, up), where the controls measure from.
  followOffset(result=new this.C.Cartesian3()){
    const shift=this.followShift();
    this.C.Cartesian3.clone(this.viewer.camera.position,result);result.x+=shift.x;result.y+=shift.y;result.z+=shift.z;
    return result;
  }
  // One frame of the follow camera: `offset` (from the frame it rides in) is rewritten for the point returned to look
  // at. `hold` keeps the free way for this frame (something else is moving the camera, or the aircraft is not one the
  // chase view is offered for).
  chaseAim(anchor,offset,heading,now,key,hold=false){
    const C=this.C,camera=this.viewer.camera,chase=this.chase??=new ChaseFollow();
    const up=C.Ellipsoid?.WGS84?.geodeticSurfaceNormal?.(anchor,this.chaseUp??=new C.Cartesian3());
    const below=followBelow(this,key);
    const move=chase.step({offset,origin:this.followFrame(),anchor,up:up??{x:0,y:0,z:0},heading,now,key,fovy:camera.frustum?.fovy,
      height:this.viewer.canvas?.clientHeight,below,across:below===0?chase.cover.across:0,
      aim:this.chaseLook??=new C.Cartesian3(),hold:hold||this.is2D()||!up});
    // Poses in the glide are relative to the hull. Carry only the turn of the aircraft.
    if(move.settling)this.cameraGlide?.reset();
    else if(move.turn)this.cameraGlide?.carry?.(p=>carryOffset(p,{turn:move.turn}));
    // Free and settled on the aircraft, the camera looks at the anchor itself, exactly as it always did.
    return move.off?move.aim:anchor;
  }
  followCameraHeight(){
    if(!this.operationsView||this.is2D()||this.transitioning||this.approaching||this.travelling||this.entryActive||this.exteriorPullback?.releaseAtEnd||this.watchView?.view)return null;
    const head=this.cockpit?.active&&this.cockpit.camera.headHeight;
    if(head)return {value:head.heightCm,unit:'cm',min:-head.limitCm,max:head.limitCm};
    if(!this.flightAnchor&&!(this.tracking&&this.items.get(this.selected)?.entity.kind==='uam'))return null;
    const p=this.followOffset(this.chaseOffset??=new this.C.Cartesian3());
    return {value:this.C.Math.toDegrees(Math.atan2(p.z,Math.hypot(p.x,p.y))),unit:'°',min:-85,max:85};
  }
  // The arrows give an inspection angle relative to the aircraft as it is
  // now. Do not lock yaw to its every turn or reset the operator's distance.
  viewAircraftFrom(side) {
    const degrees=SIDE_DEG[side];
    if(!Number.isFinite(degrees)||this.cockpit?.active)return false;
    const height=this.followCameraHeight();
    if(!height||height.unit!=='°')return false;
    const sample=this.flightAnchor?this.followedFlightSample:this.items.get(this.selected)?.entity;
    if(!Number.isFinite(sample?.heading_deg))return false;
    // Eased round to it with the follow camera (chase_follow.js settleBeside), and then kept.
    this.exteriorPullback=null;this.cameraGlide?.reset();
    (this.chase??=new ChaseFollow()).settleBeside(degrees);
    this.viewer.scene.requestRender();
    return true;
  }
  adjustFollowHeight(steps){
    const height=this.followCameraHeight();if(!height||!Number.isFinite(steps))return;
    this.exteriorPullback=null;this.cameraGlide?.reset();
    if(this.cockpit?.active){
      const head=this.cockpit.camera.headHeight;
      if(steps===0)head.heightCm=0;else head.raise(steps);
    }else if(steps===0&&this.chase?.settleBehind()){
      // 기본 when held to the heading: back behind the aircraft at the chase height, eased.
    }else{
      const C=this.C,c=this.viewer.camera,shift=this.followShift(),p=this.followOffset(this.chaseOffset??=new C.Cartesian3());
      const elevation=steps===0?CHASE.elevation_deg:Math.min(height.max,Math.max(height.min,height.value+steps*5));
      const offset=offsetFromHeadingPitchRange(Math.atan2(-p.x,-p.y),-C.Math.toRadians(elevation),C.Cartesian3.magnitude(p),this.scratch);
      offset.x-=shift.x;offset.y-=shift.y;offset.z-=shift.z;this.chase?.handTaken();
      c.lookAtTransform(c.transform,offset);this.keepAboveGround();
    }
    this.viewer.scene.requestRender();
  }
  finishCabinPreload() {
    if(this.cabinPreload&&this.viewer.scene.preloadFlightCullingVolume===this.cabinPreload&&!this.approach&&!this.viewer.camera._currentFlight)this.clearPreload();
    this.cabinPreload=null;
  }
  // A wheel or a zoom button on the way changes how far off the camera stands, not from which side it looks: the move
  // stops at the distance reached and coming in behind goes on.
  settleRide() {
    const riding=Boolean((this.approach?.ride??this.exteriorPullback?.ride)?.behind);
    this.cancelExteriorPullback();this.settleApproach();
    if(riding&&(this.tracking||this.flightAnchor))this.chase?.settleBehind();
  }
  // Input during an approach stops it at the distance reached. An aircraft stays where it is in the picture and glides
  // to its place from there (rideOn), anything else is centred.
  settleApproach() {
    if(this.approach?.cut){this.stopTracking(true);return;}
    const approach=this.approach,target=approach && this.items.get(approach.id);
    if(!target){if(approach)this.stopTracking();return;}
    this.cutShort=approach.id;
    if(approach.ahead&&approach.prepareUntil)this.setOut(approach,target,approach.frameAt??approach.startedAt);
    this.endApproach(target,approach.progress??0);
  }
  // Anchor on the object at the progress reached: from here on the object,
  // not the globe, is the centre of rotation (or the camera is released).
  endApproach(target,t) {
    const approach=this.approach,{track}=approach;this.approach=null;this.approaching=false;this.lastLod=0;this.clearPreload();
    const offset=approach.map
      ?mapOffset(t<=0?approach.width0:t>=1?approach.width1:Math.exp(Math.log(approach.width0)+(Math.log(approach.width1)-Math.log(approach.width0))*t),this.scratch)
      :(approach.departure
        ?departureOffset(approach.start,approach.end,t,approach.clearance,this.scratch)
        :approach.ride?this.C.Cartesian3.clone(ridePose(approach.ride.view,approach.ride.end,t,this.endScratch??={}).offset,this.scratch)
          :approachOffset(approach.start,approach.end,t,this.scratch));
    this.cameraSpring?.reset();this.trackingAnchor=null;
    // Seen all the way, the middle of a hull whose model has only just come is still being reached (hullShare).
    const now=approach.clock??approach.frameAt??approach.startedAt,unseen=approach.map||approach.cut||approach.direct;
    if(unseen)this.hull=null;
    const aim=approach.map?target.position:this.fleetTarget(target,unseen?1:this.hullShare(target,now));
    if(aim!==target.position)this.trackingAnchor=this.C.Cartesian3.clone(aim);
    if(approach.ride&&track)this.rideOn(approach.ride,aim,t,now);
    else{this.chase?.reset();this.viewer.camera.lookAt(aim,offset);}
    this.tracking=track;if(!track)this.stopTracking();
    const controller=this.viewer.scene.screenSpaceCameraController;
    if(track&&target.entity.monitor_replay&&!approach.map&&Number.isFinite(controller?.minimumZoomDistance)){
      this.watchZoomFloor=controller.minimumZoomDistance;
      controller.minimumZoomDistance=this.eyeFloor();
    }
    if(t===1&&track&&!approach.map&&!approach.cut&&!approach.direct&&target.entity.kind==='uam'&&
       this.entityScene.assets?.has(target.assetId)&&this.entityScene.layers?.uam?.showModels!==false){
      this.destinationPreparation?.watch?.(target);
    }
    this.refreshDetails();
  }
  // The camera rides on from where that move has brought it (rideIn). At its end the follow camera has nothing left to
  // turn or to raise. Stopped on the way by a hand it goes on looking the very way it looked, and the aircraft glides to
  // its place in the picture from where it stood in it.
  rideOn(ride,aim,t,now) {
    const C=this.C,chase=this.chase,camera=this.viewer.camera,v=C.Cartesian3;
    const {offset:o,direction:d}=ridePose(ride.view,ride.end,t,this.endScratch??={}),offset=v.clone(o,new v());
    if(!chase){camera.lookAt(aim,offset);return;}
    const across=t<1?0:ride.across,down=ride.down;
    const {side,lift}=aircraftFraming(offset,camera.frustum?.fovy,across,down);
    const past=t<1?sightPast(o,d):null;
    this.springKey=null;   // a new stretch of following, whatever the clock did meanwhile
    if(past){
      const look=C.Matrix4.multiplyByPoint(C.Transforms.eastNorthUpToFixedFrame(aim,C.Ellipsoid.WGS84,new C.Matrix4()),new v(past.x,past.y,past.z),new v());
      camera.lookAt(look,v.subtract(offset,past,offset));
      chase.take({key:ride.key,now,origin:look,lift,aside:{x:past.x,y:past.y,z:past.z-lift}});
      return;
    }
    const shift=new v(side.x,side.y,lift);
    const look=C.Matrix4.multiplyByPoint(C.Transforms.eastNorthUpToFixedFrame(aim,C.Ellipsoid.WGS84,new C.Matrix4()),shift,new v());
    camera.lookAt(look,v.subtract(offset,shift,offset));
    chase.take({key:ride.key,now,origin:look,lift,side,across,down});
    // No heading on arrival: keep the composition and wait for one before turning behind.
    if(!ride.behind&&chase.style==='heading')chase.settleBehind();
  }
  orient(topDown = false) {
    this.cancelExteriorPullback();
    if(this.is2D() || this.transitioning)return; // a map is already north-up and top-down
    const C=this.C,c=this.viewer.camera; this.motion.cancel();this.settleApproach();
    const centred=this.tracking?this.items.get(this.selected):null;
    if(centred){
      // Re-aim around the centred object rather than releasing it.
      const pitch=topDown?-Math.PI/2:this.viewAngle().pitch;
      c.lookAt(this.trackingAnchor??centred.position,new C.HeadingPitchRange(0,pitch,this.range()));
      return;
    }
    this.stopTracking();
    c.flyTo({destination:c.positionWC.clone(),orientation:{heading:0,pitch:topDown?-Math.PI/2:c.pitch,roll:0},duration:.8});
  }
  // Where a region is seen whole (overview_view.js), as the shader sweep and the camera take it. The flat map has a view of
  // its own: north up, straight down.
  overviewPlace() {
    const box=this.mapBox(),taken=this.takenSides(box);
    for(const [side,least] of Object.entries(MAP_EDGES))taken[side]=Math.max(taken[side]??0,least);
    return overviewView(this.overview?.ports??this.overview?.region??'seoul',box,taken);
  }
  // What windows and bars take of the map's sides now.
  takenSides(box=this.mapBox()) {
    const covers=this.viewer.canvas?.ownerDocument?.querySelectorAll?.(MAP_COVERS)??[];
    return box.right===undefined?{}:coveredSides(box,[...covers].map(e=>e.getBoundingClientRect()));
  }
  // The middle of what they leave free, 0 to 1 across and down.
  freeMiddle() {
    const box=this.mapBox(),{left=0,right=0,top=0,bottom=0}=this.takenSides(box);
    return [box.width>0?.5+(left-right)/2/box.width:.5,box.height>0?.5+(top-bottom)/2/box.height:.5];
  }
  // Where the map stands on the page now. The sizes its elements answer with by themselves are those of the last picture
  // (frame_pace.js): a side bar that has just come is not in them yet.
  mapBox() {
    const {canvas,container=canvas}=this.viewer;
    return container?.getBoundingClientRect?.()??{width:canvas?.clientWidth,height:canvas?.clientHeight};
  }
  overviewPose() {
    const C=this.C,radians=degrees=>degrees*Math.PI/180;
    const at=this.is2D()?flatView(this.overview?.ports??this.overview?.region,this.mapBox()):this.overviewPlace();
    return {destination:C.Cartesian3.fromDegrees(at.longitude,at.latitude,at.height),
      orientation:{heading:radians(at.heading),pitch:radians(at.pitch),roll:0}};
  }
  // The region the map opens on and goes back to, with its vertiports once they are known.
  setOverview(region,ports=null) {this.overview={region,ports};}
  // Everything is there: the picture the cover will uncover is put up. The view is worked out once more, because the side
  // bar and the strip at the foot have come since it was first asked for, and waited for where that has moved it.
  // `show`: with the network still to come (map_opening.js), or whole, for whoever comes back to a map that was open.
  async stageOpening({show=true,signal,requireReady=false,onStatus}={}) {
    await nextFrame();
    this.reset(true);
    if(show&&!this.is2D())this.opening.stage();
    if(requireReady){
      const watch=this.watchActive&&this.covers>0&&!this.is2D()&&!signal?.aborted;
      if(watch&&this.entityScene.items.size){
        this.cockpit?.prepareInstruments?.();
        this.entityScene.prepareWatchPictures?.(signal);
      }
      const openingRig=watch&&!this.leanBudget&&!littleMemory()&&!window.aerodtSoftware
        ? this.entityScene.prepareWatchRig():undefined;
      const finishCrew=watch&&!this.leanBudget&&!littleMemory()&&!window.aerodtSoftware
        ? this.scenarioPassengers?.prepareWatchCrew?.():undefined;
      let opened=false;
      try{
        await this.waitForInitialView({signal,includeFleet:true,stableMs:200,timeoutMs:30000,onStatus,openingRig,warmPick:watch});
        opened=this.watchActive&&!signal?.aborted;
      }finally{
        finishCrew?.();
        if(openingRig)this.entityScene.finishWatchRig(openingRig,opened);
      }
      return;
    }
    // What is only late is not waited for long. Ground that is missing is.
    for(const timeoutMs of [2500,8000]){
      try{await this.waitForInitialView({signal,includeFleet:true,stableMs:120,timeoutMs,onStatus});return;}
      catch(error){if(error?.name!=='TimeoutError')throw error;}
      if(this.groundDrawn())return;
    }
  }
  // The cover goes: from here on the map is the operator's.
  playOpening() {this.opensAfresh=false;this.opening.play();}
  // The map opened from the home page, made ready behind it and uncovered like any other.
  async entry({reducedMotion=false,beforeReveal=()=>{}}={}) {
    const {signal}=this.entryAbort=new AbortController();
    this.opensAfresh=!reducedMotion;
    this.coverMap(1);
    try{
      this.reset(true);
      try{await this.waitForInitialView({signal,timeoutMs:12000,stableMs:350});}
      catch(error){
        if(signal.aborted||this.contextLost||error?.name!=='TimeoutError')throw error;
        this.onWarning?.('서울 지도 상세 타일 준비 지연, 도착 후 선명도 점차 개선');
      }
      await this.stageOpening({show:!reducedMotion,signal});
      await beforeReveal();
    }finally{this.coverMap(-1);}
    this.playOpening();
  }
  // The view changes altogether: the picture that was there stays up until the new one is whole behind it, and dissolves.
  holdView(most=8000) {
    if(this.watchActive&&this.holdWatchView())return;
    if(!this.holdPicture(null,{bounds:[80,most,3000],fadeMs:400,report:false,maxWidth:this.handheld?1024:4096,needsModel:false,region:true}))return;
    const held=this.heldPicture;
    // Said only when it takes a while.
    globalThis.setTimeout(()=>{if(this.heldPicture===held){held.report=true;this.reportDestination({phase:'watch-map'});}},700);
  }
  // Back to the whole region. The way there is never flown: over that distance a flight shows nothing but ground that has
  // not come yet.
  reset(immediate = false) {
    if(this.transitioning)return;
    if(!immediate&&this.watchActive&&!this.is2D()&&this.viewer.scene.postRender?.addEventListener){
      this.opening?.stop();
      this.queueWatchView(()=>this.placeOverview());
      return;
    }
    this.motion.cancel();this.stopTracking();this.opening?.stop();
    if(!immediate){
      this.viewer.camera.cancelFlight?.();
      this.holdView();
    }
    this.placeOverview();
  }
  placeOverview() {
    // Do not let a saved input pose or a wheel still owed turn the cut into a flight.
    this.pendingWheelPixels=0;
    this.cameraGlide?.reset();
    this.renderBudget?.snap();
    this.detail?.reset();
    this.viewer.camera.setView(this.overviewPose());
    // Under the cover of a map that opens: where the camera begins is what is loaded (map_opening.js).
    if(this.opensAfresh&&!this.is2D())this.opening?.back();
    const {width,height}=this.mapBox();
    this.overviewStands={...this.standingPose(),width,height};
    if(this.is2D())this.flatStands={...this.flatPlace(),back:{}};
    this.viewer.scene?.requestRender?.();
  }
  // Where the flat map stands: its middle, and the ground across it.
  flatPlace() {
    const {positionCartographic:{longitude:lon,latitude:lat},frustum}=this.viewer.camera;
    return {lon,lat,width:frustum.right-frustum.left};
  }
  standingPose() {
    const {camera,canvas,container=canvas}=this.viewer,copy=v=>v&&{x:v.x,y:v.y,z:v.z};
    return {eye:copy(camera.positionWC),ahead:copy(camera.directionWC),up:copy(camera.upWC),width:container?.clientWidth,height:container?.clientHeight};
  }
  // The canvas has another shape (a side bar, a window, a phone turned round): the overview is worked out for it again, as
  // long as nobody has moved the map since. A shape that is still changing is waited for.
  refitOverview() {
    const was=this.overviewStands;
    if(!was||this.opening&&this.opening.phase!=='idle')return;
    const now=this.standingPose(),off=(a,b)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y)+Math.abs(a.z-b.z);
    if(off(was.eye,now.eye)>.02||off(was.ahead,now.ahead)>1e-9||off(was.up,now.up)>1e-9||
      this.approach||this.tracking||this.is2D()){this.overviewStands=null;return;}
    if(!(now.width>0&&now.height>0)||Math.abs(now.width/now.height/(was.width/was.height)-1)<.02){was.pending=null;return;}
    if(was.pending?.width!==now.width||was.pending?.height!==now.height){was.pending=now;return;}
    this.reset(true);
  }
  // '2d' is a north-up map, '3d' the globe. Resolves true once this request has
  // settled the scene, false when a newer request superseded it on the way.
  async setSceneMode(mode) {
    if(this.cockpit?.active)this.cockpit.exit();
    const C=this.C,scene=this.viewer.scene,camera=this.viewer.camera;
    const target=mode==='2d'?C.SceneMode.SCENE2D:C.SceneMode.SCENE3D;
    const token=++this.modeToken;this.modeTransition=token;
    const resume=this.tracking || this.approaching?this.selected:null,distance=this.range();
    this.settleApproach();this.stopTracking();
    // A morph still running belongs to a superseded request: finish it where
    // it is and continue from that state instead of fighting it.
    if(scene.mode===C.SceneMode.MORPHING)scene.completeMorph();
    // A timed Cesium morph finishes at its default whole-earth extent over 0°, 0°.
    // Keep the ground point under the crosshair and the horizontal span here, and
    // change the projection in one step: the place on screen stays the place on screen.
    let kept;
    if(scene.mode!==target){
      const flat=this.is2D(),canvas=this.viewer.canvas;
      const point=flat?null:pickGround(camera,scene,{x:canvas.clientWidth/2,y:canvas.clientHeight/2},this.scratch);
      const at=point?C.Cartographic.fromCartesian(point):camera.positionCartographic;
      const frustum=camera.frustum;
      const width=flat?distance:distance*2*Math.tan(frustum.fovy/2)*frustum.aspectRatio;
      if(at&&Number.isFinite(width))kept={lon:at.longitude,lat:at.latitude,width};
      if(flat){
        // Back to the view the flat map was opened from, or to its region's own, unless somebody has moved it since.
        const now=this.flatPlace(),was=this.flatStands;
        if(kept&&was&&Math.abs(now.lon-was.lon)+Math.abs(now.lat-was.lat)<1e-7&&Math.abs(now.width/was.width-1)<.001)kept.back=was.back;
      }else{
        kept&&=Object.assign(kept,{from:this.standingPose()});
        // A change in one step leaves the depth range of the map behind on the globe.
        this.globeDepth={near:frustum.near,far:frustum.far};
      }
    }
    try {
      if(scene.mode!==target){
        if(target===C.SceneMode.SCENE2D&&!this.watchActive){
          // Level first, so the flat map takes over from the same top-down view
          // at the scale already on screen rather than from a tilted one.
          await this.levelCamera(distance);
          if(token!==this.modeToken)return false;
        }
        // The other projection makes all of the ground anew, and the first time its programs too.
        if(!this.covers)this.holdView(15000);
        await morphPromise(scene,()=>target===C.SceneMode.SCENE2D?scene.morphTo2D(0):scene.morphTo3D(0));
        if(token!==this.modeToken)return false;
      }
      const map=scene.mode===C.SceneMode.SCENE2D;
      lockMapControls(scene.screenSpaceCameraController,map);
      if(map){
        // Infinite-scroll 2D ignores view orientation; pin the planar axes north-up.
        camera.lookAtTransform(C.Matrix4.IDENTITY);
        camera.direction=new C.Cartesian3(0,0,-1);camera.up=new C.Cartesian3(0,1,0);camera.right=new C.Cartesian3(1,0,0);
      }
      if(!map&&this.globeDepth)Object.assign(camera.frustum,this.globeDepth);
      this.sceneMode=map?'2d':'3d';this.lastLod=0;this.entityScene.lodScan=null;this.surface.anchor=null;
      const target2=resume!==null && this.selected===resume?this.items.get(resume):null;
      if(target2){
        // The pursuit survives the mode change, re-anchored at the scale on screen.
        this.entityScene.refreshPosition(target2,this.motion.now());
        const aim=map?target2.position:this.fleetTarget(target2);
        const range=map?mapWidthForRange(distance):Math.max(20,distance/2);
        camera.lookAt(aim,map?mapOffset(range,this.scratch):offsetFromHeadingPitchRange(0,-Math.PI/2,range,this.scratch));
        this.tracking=true;
      }else if(kept?.back){
        const {eye,ahead,up}=kept.back,vector=v=>C.Cartesian3.clone(v,new C.Cartesian3());
        camera.setView(eye?{destination:vector(eye),orientation:{direction:vector(ahead),up:vector(up)}}:this.overviewPose());
        scene.requestRender?.();
      }else if(kept){
        const {lon,lat,width}=kept,frustum=camera.frustum;
        const height=map?width:width/(2*Math.tan(frustum.fovy/2)*frustum.aspectRatio)+
          (scene.globe.getHeight(new C.Cartographic(lon,lat))??0);
        camera.setView({destination:C.Cartesian3.fromRadians(lon,lat,Math.max(20,height)),
          orientation:{heading:0,pitch:-Math.PI/2,roll:0}});
        if(map)this.flatStands={...this.flatPlace(),back:kept.from};
        scene.requestRender?.();
      }
      this.onMode(this.sceneMode);
      return true;
    } finally {if(token===this.modeToken)this.modeTransition=null;}
  }
  // Fly to a north-up, top-down view of the ground under the screen centre at
  // the current distance. Resolves when the flight ends or is cancelled.
  levelCamera(distance) {
    const C=this.C,v=this.viewer,camera=v.camera;
    this.center.x=v.canvas.clientWidth/2;this.center.y=v.canvas.clientHeight/2;
    const ground=pickGround(camera,v.scene,this.center,this.scratch);
    const carto=ground?C.Cartographic.fromCartesian(ground,C.Ellipsoid.WGS84,this.cartographicScratch ??= new C.Cartographic()):camera.positionCartographic;
    const levelled=Math.abs(camera.pitch+Math.PI/2)<.02;
    if(!carto || levelled)return Promise.resolve();
    const destination=C.Cartesian3.fromRadians(carto.longitude,carto.latitude,(ground?carto.height:0)+Math.max(20,distance));
    return new Promise(resolve=>camera.flyTo({destination,orientation:{heading:0,pitch:-Math.PI/2,roll:0},
      duration:Math.min(1.2,.5+distance/2e6),easingFunction:C.EasingFunction?.QUADRATIC_IN_OUT,complete:resolve,cancel:resolve}));
  }
  // The aircraft that is looked at, as the deck under it is told: its model and how large it is.
  watchedAircraft() {
    const active=this.items.get(this.selected),flight=this.flightLayer;
    if(active?.entity.kind==='uam'&&active.modelAttached!==false)return {model:active.model,size:this.entityScene.sizeOf(active.assetId,true)};
    if(!flight?.model)return null;
    const asset=flight.assets?.(flight.plan?.aircraft?.asset_id);
    return {model:flight.model,size:asset?.flight_visual?.size_m??asset?.size_m};
  }
  // How long a fade started right now should take. The arrival is slower than
  // an ordinary distance fade because a whole network appears at once.
  setPerformanceOptions(options) {
    // A display graded down, or set to 성능 우선, is handed the lean frame (performance_profile.js LEAN_FRAME); the
    // frame loop hands the budgets out again when that changes.
    const lean=this.leanBudget=Boolean(this.displayResolution?.lean),eased=this.easedBudget=this.displayResolution?.eased||0;
    leanCarriers(this.viewer?.scene,lean);
    const p=this.performanceOptions=performanceProfile(options),budgets=layerBudgets(p,this.handheld?HANDHELD:null,lean,eased),v=this.viewer;
    // The look says which of 자동 and 균형 it is (setSceneLook); a profile that comes before it names the row alone.
    const choice=PRESET_CHOICE[p.preset];
    if(choice&&choice!==(this.quality==='medium'?'auto':this.quality))this.quality=choice;
    // Every page is paced to thirty frames a second (frame_pace.js); nothing chooses a rate any more.
    const targetFps=FRAME_RATE;
    if(!budgets.row.picture.fxaa&&v.scene.postProcessStages?.fxaa)v.scene.postProcessStages.fxaa.enabled=false;
    // Nothing on a handheld map reads positions out of the depth buffer (the names' occlusion check is off
    // there), so the copy of the depth buffer Cesium keeps for such reads every frame is not made.
    if(budgets.frame)v.scene.useDepthPicking=false;
    this.renderBudget?.configure({minimumScale:p.motionFloor,targetFps});
    this.entityScene?.setPerformanceOptions(budgets.entities);
    this.vworldBuildings?.setStreamingBudget(budgets.buildings);
    this.vertiportLayer?.setPerformanceOptions(budgets.vertiports);
    // The ground's cache and detail as the layers' budget gives them: the operator's own on a desktop, capped on a
    // handheld page (performance_profile.js layerBudgets).
    const terrain=budgets.terrain;
    if(v.scene.globe)v.scene.globe.tileCacheSize=terrain.cache;
    if(this.detail&&this.detail.base!==terrain.error){this.detail.base=terrain.error;this.detail.error=terrain.error;this.detail.congestedSince=null;this.detail.idleSince=null;}
    if(v.scene.fog){v.scene.fog.enabled=p.fog>0;v.scene.fog.density=.0006*p.fog;v.scene.fog.screenSpaceErrorFactor=4;}
    this.lastLod=0;this.lastAnnotation=-Infinity;v.scene.requestRender();
    return p;
  }
  performanceSummary() {
    const models=this.entityScene?.modelStats?.();
    return {...this.timing.summary(),models:models?.readyModels??this.entityScene?.stats?.models??0,modelBudget:models,
      buildings:this.vworldBuildings?.stats,buildingStreaming:this.buildingStreamingDiagnostics?.snapshot(),hybridBuildings:this.hybridBuildings?.stats,environment:this.environmentView,profile:this.performanceOptions,
      // Under 1 while a photo city too heavy to draw whole is drawn in (building_streaming.js).
      buildingRelief:this.vworld3d?.tileset?.show?this.vworld3dFocus?.rangeRelief??1:1};
  }
  // The infrastructure's presentation, brought up to date at `now` (vertiport_world.js paintNames). Called every
  // frame, and once by hand at the arrival so that nothing is ever drawn at full
  // strength before its fade has begun.
  paintInfrastructureFade(now) {
    const v=this.viewer,flight=this.flightLayer;
    if(v.isDestroyed?.())return;
    paintNames(this,now,{viewer:v,route:this.routeLayer,ports:this.vertiportLayer,enabled:!this.entryActive,editing:Boolean(this.routeEditor),
      marker:flight?.flightName??flight?.vehicle?.marker,markerShown:flight?.visible,fadeMs:LABEL_FADE_MS,handheld:this.handheld,
      // While the map opens the routes come first, then the vertiports and their names (map_opening.js).
      comes:part=>unveiled(v.scene,part)>0,
      rate:Math.min(this.performanceOptions?.annotationHz??60,this.handheld?HANDHELD_FRAME.annotationHz:Infinity)});
  }
  // CPU terrain ray only: cursor coordinates must not wait for GPU object picking.
  updateEditorPointer(now) {
    if(!this.onEditorPointer)return;
    const pointer=this.hoverPointer;
    const active=Boolean((this.routeEditor||this.vertiportEditor)&&pointer&&!this.cockpit?.active&&
      !this.entryActive&&!this.transitioning&&!this.scrap&&!this.demandEditor);
    if(!active){
      if(this.editorPointerVisible){this.editorPointerVisible=false;this.onEditorPointer?.(null);}
      return;
    }
    const moved=pointer.x!==this.editorPointerX||pointer.y!==this.editorPointerY;
    if(this.editorPointerVisible&&now-(this.editorPointerAt??-Infinity)<(moved?32:100))return;
    this.editorPointerAt=now;this.editorPointerX=pointer.x;this.editorPointerY=pointer.y;
    const ground=this.groundAt(pointer);
    const rect=this.viewer.canvas.getBoundingClientRect();
    this.editorPointerVisible=true;
    this.onEditorPointer?.(ground,{x:rect.left+pointer.x,y:rect.top+pointer.y});
  }
  // Where the camera stood when the pointer was last asked about, and whether it stands somewhere else now.
  keepHoverView() {
    const {positionWC:p,directionWC:d}=this.viewer.camera;
    this.hoverView=p&&d?[p.x,p.y,p.z,d.x,d.y,d.z]:null;
  }
  viewLeftHover() {
    const kept=this.hoverView,{positionWC:p,directionWC:d}=this.viewer.camera;
    return !kept||!p||!d||[p.x,p.y,p.z,d.x,d.y,d.z].some((value,index)=>value!==kept[index]);
  }
  // One hover question to the GPU in flight at a time (frame()). The answer comes inside a render (the GPU fence is
  // read after the frame is drawn), so it is kept and shown where the next frame begins (frame()): what showing it
  // leads to can still read the GPU (a near miss asks again around the pointer), and there that waits for no frame
  // just drawn. It is shown if the pointer is still where it was asked about, the map is in the same mode and hovering
  // is not put off (the view is moving); otherwise the pointer is asked about again. An answer that never comes is
  // given up after a second.
  askHover(now) {
    const v=this.viewer,pointer=this.hoverPointer;
    const asked=this.hoverAsk={x:pointer.x,y:pointer.y,at:now,mode:`${this.sceneMode}:${this.modeToken}`};
    Promise.resolve(this.surfacePick(pointer,true)).then(topPick=>{
      if(this.hoverAsk!==asked)return;
      this.hoverAsk=null;
      if(v.isDestroyed?.())return;
      this.hoverAnswer={x:asked.x,y:asked.y,mode:asked.mode,topPick};
      v.scene.requestRender?.();
    },()=>{if(this.hoverAsk===asked){this.hoverAsk=null;this.hoverDirty=Boolean(this.hoverPointer);}});
  }
  // What the pointer is over, from the GPU's answer for it (`topPick`): hover marks, the cursor and the hover card.
  showHover(topPick) {
    const v=this.viewer;
    const surfacePick=pickThroughAirspace(v.scene,this.hoverPointer,topPick??null)??null;
    // What lights up is what a press takes (handleClick): an aircraft within reach before the deck it stands on. Only
    // while vertiports are edited, or the two ends of a flight are picked, is it the deck and nothing else.
    const directPort=this.vertiportEditor ? this.editedPortAt(this.hoverPointer,surfacePick)
      : this.flightPortPicker ? this.portAt(this.hoverPointer,surfacePick) : null;
    const picked=directPort?surfacePick:this.pickInteraction(this.hoverPointer,surfacePick);
    const id=directPort?null:this.pickEntity(this.hoverPointer,picked,true);this.entityScene.setHovered(id);
    const flightHit=directPort?null:this.flightLayer?.pick(picked);
    this.hoverFlight=Boolean(flightHit);
    // With an editor armed the pointer also lights up what it can act on:
    // route waypoints and links, or a vertiport. These precede airspace info.
    const editing=this.routeEditor || this.vertiportEditor;
    const routeHit=this.routeEditor?this.routeLayer.pick(picked,this.hoverPointer):null;
    const portHoverAllowed=Boolean(this.vertiportEditor)||(!this.routeEditor&&!this.demandEditor&&!this.groundPick&&!this.scrap&&!this.onFoot?.());
    const vertiportHit=portHoverAllowed&&!id&&!flightHit?(directPort??this.portAt(this.hoverPointer,picked)):null;
    if(this.routeLayer.hover(routeHit))v.scene.requestRender();
    if(this.vertiportLayer.setHovered(vertiportHit?.id ?? null))v.scene.requestRender();
    this.hoverAirspace=!picked && !editing && !this.groundPick?airspaceBoundaryOf(topPick):null;
    this.viewer.canvas.style.cursor=this.groundPick || this.flightPortPicker || this.routeEditor?.crosshair?'crosshair':(id || flightHit || routeHit || vertiportHit?'pointer':this.hoverAirspace?'help':'');
    this.onHover(id?this.items.get(id).entity:null,this.hoverPointer,this.hoverAirspace);
  }
  // What is placed by where the eye is, bound for the scene's camera as it stands, and nothing else done: the
  // rain round it, the water under it, the lamp fields of the streets and the decks, the lamps of the aircraft
  // in view, the near deck's share. frame() binds all of it for the map's own picture, along with what it loads
  // and animates. The cockpit's camera view draws this same scene once more from a second eye with the scene's
  // listeners silenced (shared_view_camera.js): it calls this for that eye before it draws, and again when the
  // camera is back. Drawn with the first eye's numbers, its rain fell round the operator's eye and its pools
  // of light lay off their lamps by the distance between the two.
  bindView(now=performance.now()){
    if(this.is2D())return;
    this.world?.bindView();
    this.vertiports?.bind();
    bindAirframeView(this,now);
  }
  // The aircraft the view goes with: the streaks of air past it, and what the world has to know of it (world_layers.js fly):
  // what the clouds keep clear of, and the way a short exposure follows.
  flightAir(now, lean, disks) {
    const world=this.worldState??={};
    world.centre=world.flight=world.body=null;world.span=undefined;world.flown=false;
    if(!this.airflow)return world;
    const cockpit=this.cockpit?.active;
    const single=cockpit?this.cockpit.single:this.flightAnchor;
    const selected=cockpit?this.cockpit.entityId??this.selected:this.selected;
    const item=!single&&(cockpit||this.tracking)?this.items.get(selected):null;
    const state=single?(cockpit?this.flightLayer?.sample:this.followedFlightSample):item?.entity;
    // The aircraft a view follows from outside is never lost in a cloud (low_clouds.js).
    if(state&&!cockpit&&!this.is2D())world.centre=single?this.flightAnchor:item.position;
    world.flown=Boolean(state||cockpit);world.plates=this.infrastructureLabelFade?.faint;
    const samples=this.entityScene.samples;
    const blocked=this.is2D()||this.recorder||this.carrierTarget||this.spaceScene?.active||this.resting;
    const hand=cockpit?Boolean(this.cockpit.camera?.turning):Boolean(this.touchHand?.count||this.touchHand?.zooming||this.cameraDrag?.moved||this.orbitEasing||
      this.pendingWheelPixels||this.motion?.active||this.cameraGlide?.gliding);
    const navigating=!blocked&&!this.heldPicture&&!this.reducedMotion&&Boolean(hand||
      !cockpit&&(this.approach||this.exteriorPullback||this.viewer?.camera?._currentFlight));
    // On its way from one place to another by itself, not under a hand.
    const gliding=Boolean(this.approach||this.exteriorPullback||this.cameraGlide?.gliding||this.viewer?.camera?._currentFlight);
    const span=()=>single?this.flightLayer?.asset?.()?.size_m:item?this.entityScene.sizeOf?.(item.assetId,true):undefined;
    // The matrix it is drawn with, where it is drawn as itself (steady_picture.js).
    const rig=single?this.flightLayer:item,drawn=rig?.model;
    if(world.centre){world.body=drawn?.show!==false&&drawn?.modelMatrix||null;world.span=span();}
    if(!state||(!single&&(state.kind!=='uam'||samples.clockRate===0))||blocked||this.approach||this.exteriorPullback){
      this.airflow.rest?.();
      // The aircraft the view is on its way to stays as sharp as one that is followed.
      const goal=navigating&&!world.centre?this.items.get(this.approach?.id):null;
      if(navigating)world.flight={flying:false,navigating,hand,gliding,centre:world.centre??goal?.position??null,
        span:goal?this.entityScene.sizeOf?.(goal.assetId,true):span()};
      return world;
    }
    const seconds=single?state.time_s:samples.renderTime(state.entity_id);
    // The previous picture's lighting focus may still be on another aircraft.
    const sky=this.sceneAtmosphere;
    this.airflow.present(state,sky.shown??sky.parameters,now,{
      source:single?this.flightLayer?.plan??'single':state.entity_id,
      seconds,
      range:cockpit?0:this.range(),cockpit,lean,
      rig:sky.active===false?null:rig,decks:this.vertiportLayer?.pilotDetail?.ready,disks
    });
    world.flight={seconds,flying:!state.paused&&!state.done&&!state.stale&&!this.heldPicture,
      span:span(),centre:world.centre,hand,navigating,gliding};
    return world;
  }
  // The aircraft beside the one the view goes with, each with its place, how far it reaches round that, and where it begins
  // above it: one in the air has nothing under it that stands still (world_layers.js moving). The small pictures of those too
  // far off for their model stand nearer than the aircraft and are drawn larger (`ahead`, far_aircraft.js).
  otherAircraft(add) {
    const own=this.tracking||this.cockpit?.active?this.items.get(this.selected):null;
    for(const item of this.items.values()){
      const {entity,model,billboard,position}=item,kind=entity?.kind,near=model&&model.show!==false;
      if((kind!=='uam'&&kind!=='aircraft')||(near?item===own:!billboard?.show))continue;
      add(entity.entity_id,position,near?alongRadius(this.entityScene.sizeOf?.(item.assetId,true)):billboard.ahead||20,
        GROUND_PHASES.has(entity.flight_phase)?.1:-1e3);
    }
    // The aircraft of a single flight, which is no part of the traffic.
    const layer=this.flightLayer,{model,farMark}=layer??{},small=farMark?.show&&farMark.shown>.5;
    if(!model||model.show===false||((this.cockpit?.active?this.cockpit.single:this.flightAnchor)&&!small))return;
    add(layer,this.C.Matrix4.getTranslation(model.modelMatrix,this.singlePlace??=new this.C.Cartesian3()),
      small?farMark.ahead||20:alongRadius(layer.asset?.()?.size_m),-1e3);
  }
  // What the world has to know of the picture that is about to be drawn, with what `flightAir` said of the flight in it
  // (world_layers.js update). The photographs and the haze are asked for further down: they need more of the map's view.
  worldView(now,shown,paceMs) {
    return Object.assign(this.worldState??={},{seconds:trafficClock(this.entityScene?.samples,shown),rings:this.clippedGround,deckFootprints:this.clearedGround,
      others:this.others??=add=>this.otherAircraft(add),frameMs:this.timing?.recentMs,paceMs,streaming:now<(this.slowTileFramesUntil??0),recording:Boolean(this.recorder),
      flying:Boolean(this.tracking||this.cockpit?.active||this.flightAnchor||this.followedFlightSample)});
  }
  frame() {
    const C=this.C,v=this.viewer,now=performance.now();
    if(globalThis.document?.hidden)return;
    // The one frame that lets a covered map's tiles go (releaseForRest) is not a frame of the map's work.
    if(this.releasing)return;
    // The chase camera takes its step from its own pose, whichever view was drawn last (watch_view.js).
    this.watchView?.restore();
    // `shown` is the time this frame shows, read where it began (a frame drawn without that beginning reads it here);
    // `now` stays for the budgets, the frame timing, the throttles and the camera glide. The display cursor takes its
    // one step of the frame here, so every position drawn in it, and the camera that follows one, share that time.
    const shown=this.frameShown??(this.frameClock??=new FrameClock()).read(now);this.frameShown=null;
    this.entityScene?.samples?.beginFrame?.(shown);
    const info=this.frameInfo??={};info.preRender=now;info.shown=shown;info.raw=this.frameClock?.raw;info.periodMs=this.frameClock?.periodMs;
    this.updateEditorPointer?.(now);
    this.keyboard?.update(now);
    this.timing.record(now);
    // The display period and the last frame's main-thread time (frameInfo) judge "slow" against what this display
    // can show; without them the budget keeps its fixed ladder.
    const city=this.vworld3d?.tileset?.statistics;
    const loading=(this.pendingTiles??0)+(city?.numberOfPendingRequests??0)+(city?.numberOfTilesProcessing??0);
    const graphics=this.graphicsTime?.take()??null,timed=this.graphicsTime?.answered===true;
    // The result belongs to the marked draw, usually several pictures ago.
    // Share that existing measurement without another query or a GPU wait.
    if(graphics?.mark)graphics.mark.gpuMs=graphics.ms;
    const paceMs=(v.cesiumWidget??v).aerodtPace?.pace?.interval;
    // The camera moves to the next city behind a still. Loading that city
    // must not start a buffer resize trial or set the long-term quality.
    const handover=!!this.heldPicture?.watch;
    const scale=this.renderBudget?.update(v.camera,{now,frameMs:this.timing.recentMs??this.timing.summary().p50Ms,
      displayMs:info.periodMs,cpuMs:info.cpuMs,graphics,timed,samples:v.scene.msaaSamples,paceMs,spare:this.displayResolution?.spare===true,
      // The last frame alone, the pixels it had and what had arrived by then: whether fewer pixels help is tried out.
      lastMs:this.timing.lastMs,pixels:this.displayResolution?.motionPixels,arrivals:[this.pendingTiles,
        city?.numberOfPendingRequests,city?.numberOfTilesProcessing,city?.numberOfTilesTotal,this.vertiportLayer?.lastDeckFrame],
      relative:Boolean(this.tracking||this.flightAnchor||this.cockpit?.active),approaching:this.travelling||this.entryActive,
      gliding:this.cameraGlide?.gliding===true || Boolean(this.pendingWheelPixels),
      viewPose:this.cockpit?.active?cockpitBudgetPose(v.camera):null,
      // The cockpit keeps its pixels: this display is main-thread bound, so
      // the cut bought nothing, and each step of the ladder reallocated every
      // framebuffer -- a hitch on the way down and six coming back, per turn.
      holdResolution:Boolean(handover||this.cockpit?.active||this.cockpit?.pendingEntry),
      changingSeat:Boolean(handover||this.cockpit?.pendingEntry||this.cockpit?.seatHandoff),
      // The camera coming to rest over a map that has just opened is no hand's movement: resizing the drawing buffer
      // for it both stalls its frames and can leave the first view with fewer pixels than it has room for.
      enabled:!this.transitioning&&!this.recorder&&!this.entryActive&&!this.opening?.settling});
    // The view is moving while the camera is being moved and while what is drawn is still gliding after it: no
    // hover pick or depth read (each waits for the GPU) is put into a picture that is still turning.
    const moving=this.renderBudget?.moving===true||this.cameraGlide?.gliding===true;
    // At rest: no hand on the view, no flight, and what it is anchored to stands still as well.
    const resting=this.eyeRest?.observe(v.camera,now)===true&&!moving&&!this.travelling&&!this.entryActive&&!this.transitioning;
    const focusing=handover||now<(this.focusPriorityUntil??0)||now<(this.portFocusUntil??0);
    const interactive=(!this.covers||handover&&this.covers===1)&&!this.recorder;
    const upgrade=interactive&&this.handheld&&this.watchActive&&this.selected?this.items.get(this.selected)?.upgrade:null;
    this.limitFocusUploads?.(interactive&&focusing,upgrade,now);
    this.groundPace?.update(now,{resting,covered:this.covers>0&&!interactive,handover,cpuMs:info.cpuMs});
    // Run before the surface pass (200 ms): the next frame can already
    // contain a batch of new building buffers from the phone's HTTP cache.
    if(this.handheld)paceMapUploads(this.vworld3d?.tileset,moving&&!this.recorder&&!this.entryActive&&!this.transitioning,
      now,this.timing.recentMs,info);
    // City blocks that have arrived get more of a frame while nothing moves (tile_processing_budget.js).
    this.tileBudget?.rest({still:(resting||this.waitsAhead())&&!this.recorder,recentMs:this.timing.recentMs,cpuMs:info.cpuMs,periodMs:info.periodMs});
    this.vworld3d?.tileset?.aerodtTurns?.load(info.cpuMs,paceMs);
    // The grade the display was given on the first, empty view, checked against
    // the frames it is actually delivering now that there is a city on it. In a cockpit the view turns with every
    // breath of the aircraft and the budget above leaves its pixels alone: its frames are judged as they come, or
    // the floor under twenty a second would wait for the flight to end.
    if(this.displayResolution)this.displayResolution.observe({...this.timing.summary?.(),recentMs:this.timing.recentMs,now,graphics,timed,
      paceMs,cpuMs:this.renderBudget?.recentCpuMs,wholeMs:this.renderBudget?.wholeMs,
      lastMs:this.timing.lastMs,arrived:this.renderBudget?.arrived,
      loading,
      moving:moving&&!this.cockpit?.active,scripted:Boolean(this.travelling||this.entryActive||this.opening?.settling||this.transitioning||this.recorder||handover||v.scene.aerodtSparing)});
    // 성능 우선, or a display graded down in 자동 (display_resolution.js `lean`): the decoration is given up with the pixels.
    const efficient=Boolean(this.displayResolution?.lean);
    if((efficient!==(this.leanBudget??false)||(this.displayResolution?.eased||0)!==(this.easedBudget??0))&&this.performanceOptions)
      this.setPerformanceOptions(this.performanceOptions);
    if(this.displayResolution)this.displayResolution.applyMotion(scale??1);
    else if(Number.isFinite(scale)&&v.resolutionScale!==scale)v.resolutionScale=scale;
    if(this.graphicsTime)info.drawTag=this.graphicsTime.mark={budget:this.renderBudget?.mark,display:this.displayResolution?.mark};
    // The arrival owns the camera. Do not scan thousands of live points, initiate
    // live GLB/building loads, pick objects, or terrain-clamp this camera path.
    // Data ingestion continues; the latest samples are displayed on handover.
    if(this.entryActive){
      this.cameraGlide?.reset();
      // Do not refine every intermediate terrain level during the globe-to-city
      // flight. Normal adaptive detail resumes once the camera has arrived.
      if(v.scene?.globe)v.scene.globe.maximumScreenSpaceError=this.entryLandingReady?TERRAIN_SCREEN_SPACE_ERROR:Math.max(this.detail?.value??2,8);
      return;
    }
    // Camera.changed can restyle mesh attributes after the tick. Unlike Entity
    // properties these GPU attributes are consumed by this same render.
    this.routeGeometryFade?.updateMeshes(this.routeLayer,v,now,LABEL_FADE_MS,unveiled(v.scene,'routes')>0);
    this.entityScene.updateLabelFades?.(now);
    // Give streaming terrain room on a slow frame. Hold the lighter secondary
    // animations through the next uploads so they do not switch every frame.
    if(this.pendingTiles>0 && this.timing.recentMs>Math.max(40,(info.periodMs??0)*1.3)){
      this.slowTileFramesUntil=now+1000;
    }
    const animation=scenarioAnimationBudget(this.entityScene.samples,now<(this.slowTileFramesUntil??0));
    this.entityScene.updatePositions(now,animation.actuatorMs,this.cockpit?.active?this.cockpit.model:null);
    // Before the cockpit is posed, so a turn of the head is in this frame
    // rather than the next one.
    this.stepLook(now);
    this.cockpit?.update(shown);
    const cadence=this.timing.summary();
    const airframe=this.items?.get(this.selected);
    const exterior=airframe?.entity?.kind==='uam'&&airframe.modelAttached!==false
      ?airframe.model:this.flightLayer?.model;
    const focused=Boolean(this.operationsView && (this.tracking||this.flightAnchor||this.approaching) &&
      this.performanceOptions?.preset!=='quality' && this.displayResolution?.mode!=='sharp');
    this.entityScene.parkedDetailPixels=focused ? (this.displayResolution?.profile?.touch?320:256) : 160;
    this.entityScene.trimParkedCabins=focused && this.handheld && !this.cockpit?.active;
    this.cockpitEnvironment?.update(Boolean(this.cockpit?.active)&&!this.is2D(),{
      model:this.cockpit?.model,focused,
      // Skip the extra shadow-map draws, keeping the actual model intact.
      exterior:exterior&&!efficient&&!this.spaceScene?.active&&!this.is2D()?exterior:null,
      preset:this.performanceOptions?.preset,
      economy:efficient||cadence.samples>=20&&cadence.p50Ms>Math.max(40,1500/FRAME_RATE)
    });
    const modelsMoving=moving||Boolean(this.travelling||v.camera._currentFlight||
      this.destinationPreparation?.active&&this.destinationPreparation.active.arrivedAt===null);
    this.entityScene.modelsMoving=modelsMoving;
    // Following an aircraft, the names' occlusion check sweeps less often (whole_label_occlusion.js).
    this.entityScene.cameraFollowing=Boolean(this.tracking||this.approaching||this.flightAnchor);
    this.destinationPreparation?.update();
    if(this.watchDetail)this.updateWatchDetail();
    // Only a camera move to a fixed facility has a destination centre.
    // Let its traversal documents and first nearby facades share the queue
    // with imagery while the visible city is still being assembled.
    const portTiles=this.vworld3d?.tileset;
    const atPort=Boolean(this.destinationPreparation?.active?.centre && this.buildingsEnabled &&
      this.buildingProvider==='vworld_3d' && !this.resting);
    // A selected aircraft needs the new neighbourhood while the old picture
    // covers the jump. Give the queue back when the camera becomes usable,
    // even if the clock still reports arrivals. No extra work over a pilot.
    const waiting=this.waitsAhead(),coveredPick=(waiting||Boolean(this.heldPicture?.watch))&&!this.recorder;
    const arriving=(resting||coveredPick) && !this.resting && !this.cockpit?.active && !this.entityScene.manualDisplay && !this.flightLayer?.sample?.manual &&
      (waiting || this.pendingTiles>0 || Boolean(portTiles?.show && !portTiles.tilesLoaded));
    this.portRequests?.prepareCity(atPort && !portTiles?.tilesLoaded || arriving);
    if(portTiles){
      const preparing=atPort && portTiles.show && !this.handheld && !efficient;
      portTiles.preloadFlightDestinations=preparing;
      portTiles.aerodtPortRequests=preparing?2:0;
    }
    this.trackGroundPick();
    // How often the cursor is worth reporting is the editor's business: naming a
    // place is a request and wants the quarter second, carrying a waypoint is a
    // transform and wants every frame.
    if(this.routeEditor?.onMove && this.hoverPointer && now-(this.lastRouteMove || 0)>=(this.routeEditor.moveInterval ?? 250)){
      this.lastRouteMove=now;
      const ground=this.groundAt(this.hoverPointer);
      if(ground)this.routeEditor.onMove(ground);
    }
    // The drag endpoint is a navigation input. Picking it after release can
    // synchronously link previously unseen building shaders for the ID pass.
    const needsEditorPick=this.routeEditor||this.vertiportEditor||this.groundPick;
    const deferHover=this.cockpit?.active || this.watchView?.view || !needsEditorPick&&(moving||this.pointerDragged);
    if(deferHover){
      if(!this.hoverDeferred){
        this.entityScene.setHovered(null);this.routeLayer?.hover(null);this.vertiportLayer?.setHovered(null);
        this.hoverAirspace=null;this.hoverFlight=false;v.canvas.style.cursor='';this.onHover(null,this.hoverPointer,null);
      }
      this.hoverDirty=Boolean(this.hoverPointer);
    }
    this.hoverDeferred=deferHover;
    // Let ordinary pointers settle briefly before rendering an extra picking
    // pass. Editors already have an explicit placement intent.
    const overAircraft=()=>Boolean(this.entityScene?.hoveredId || this.hoverFlight);
    const hovering=()=>overAircraft() || Boolean(this.routeLayer?.hovered || this.vertiportLayer?.hovered || this.hoverAirspace);
    const recheckMs=()=>moving?HOVER_PICK_MS*2:overAircraft()||this.viewLeftHover()?HOVER_RECHECK_MS:HOVER_STILL_MS;
    const sinceHoverPick=now-(this.lastHoverPick || 0);
    const hoverDue=()=>this.hoverDirty?sinceHoverPick>=HOVER_PICK_MS:hovering()&&sinceHoverPick>=recheckMs();
    const rested=now-(this.hoverMovedAt??-Infinity);
    // A frame that has just built a part of a deck has its work done already: the question goes to the next one, or
    // to the one after HOVER_RECHECK_MS while parts keep coming.
    const built=this.vertiportLayer?.lastDeckFrame>=v.scene.frameState?.frameNumber-1 && rested<HOVER_RECHECK_MS;
    const pointerSettled=needsEditorPick || rested>=HOVER_PICK_MS && now-(this.pressedAt??-Infinity)>=HOVER_PRESS_MS && !built;
    this.stepPress();
    // The answer to the last hover question, if it came since the last frame (askHover).
    const answer=this.hoverAnswer;
    if(answer){
      this.hoverAnswer=null;
      const current=this.hoverPointer;
      if(deferHover||current?.x!==answer.x||current?.y!==answer.y||`${this.sceneMode}:${this.modeToken}`!==answer.mode)this.hoverDirty=Boolean(current);
      else this.showHover(answer.topPick);
    }
    if(!deferHover && this.hoverPointer && pointerSettled && hoverDue()) {
      this.lastHoverPick=now;this.hoverDirty=false;this.keepHoverView();
      // What is under the pointer is read from the GPU. An ordinary hover asks without waiting (Scene.pickAsync,
      // CesiumJS 1.136 and later) and is shown at the next frame (askHover): the blocking read stalled each frame
      // that asked, 7-20 ms every 400 ms under a still pointer while following. Editors keep this frame's answer.
      if(needsEditorPick || typeof v.scene.pickAsync!=='function')this.showHover(this.surfacePick(this.hoverPointer));
      else if(!this.hoverAsk || now-this.hoverAsk.at>1000)this.askHover(now);
    }
    // Cesium owns the camera while the scene morphs: the objects keep moving,
    // but nothing here may steer, clamp or re-scan until the mode settles.
    if(this.transitioning){this.pendingWheelPixels=0;this.touchHand?.forget();this.cameraGlide?.reset();return;}
    const visiting=this.terminalWalk?.active;
    const centred=!visiting&&this.tracking?this.items.get(this.selected):null;
    const focusDetail=Boolean(visiting||this.cockpit?.active||centred);
    if(!visiting){
      if(this.carrierTarget&&!this.cockpit?.active)this.stepCarrierCamera(now);
      if(!this.cockpit?.active && !this.stepApproach(shown,{maxStep:50}) && centred){
        // Re-anchoring every frame keeps the operator's orbit while the object
        // moves. On the map the anchor is the current width, not a position.
        this.entityScene.refreshPosition(centred,shown);
        const camera=v.camera;
        const offset=this.is2D()?mapOffset(camera.frustum.right-camera.frustum.left,this.scratch):C.Cartesian3.clone(camera.position,this.scratch);
        const anchor=this.is2D()?centred.position:this.springTarget(this.fleetTarget(centred,this.hullShare(centred,shown)),this.selected,shown,C.Cartesian3.magnitude(offset));
        // The chase view turns with UAM aircraft only (the ones the view controls are offered for).
        camera.lookAt(this.is2D()?anchor:this.chaseAim(anchor,offset,drawnHeading(this.entityScene,centred,shown),shown,this.selected,
          Boolean(this.exteriorPullback)||centred.entity.kind!=='uam'),offset);
      }
      // The scene renders continuously today, so this asks for nothing it would
      // not already get. It is here for the day it does not: a fade is the one
      // thing on screen that changes while the camera is still, and under
      // requestRenderMode it would otherwise stop half way up and stay there.
      if(!this.cockpit?.active&&!centred&&this.followedFlightSample)this.followFlight(this.followedFlightSample,{now:shown});
      else if(!centred)this.settleOnFlight(shown);
      this.stepExteriorPullback(now,shown);
      this.stepAhead(now);
      if(this.pendingWheelPixels)this.applyWheelZoom(now);
      this.applyTouchZoom(now);
      if(!this.cockpit?.active&&this.motion.active){const range=this.range();v.camera.moveForward(range-this.motion.advance(range));}
      if(!this.cockpit?.active)this.keepAboveGround();
      this.opening?.step(now);
      this.glideCamera(now);
      this.watchView?.step(shown);
    }
    const rig=exterior&&exterior===airframe?.model?airframe:this.flightLayer;
    this.flightAir(now,efficient,updateRotorWash(this,rig));
    // Project against the same camera that draws the airframe, after
    // follow, pullback and user orbit have settled for this frame.
    this.flightLayer?.updateLabelLayout?.();
    // The start of the frame sees the orbit target. The cockpit, follow
    // camera and glide have now selected the pose used by this draw.
    // Bind all camera-relative surface coordinates together, every frame.
    this.world?.update(now,this.worldView(now,shown,paceMs));
    // The vertiports' lamps, furniture and near deck: once for the map's own picture, never during the cockpit lens's
    // extra scene.render call. The deck an aircraft stands on is shaded by the one that is looked at.
    this.vertiports?.frame(now,{lampMs:focusDetail?LAMP_BEAT_MS:animation.lampMs,aircraft:this.watchedAircraft(),
      air:this.is2D()?null:this.sceneAtmosphere});
    updateFleetShadows(this,now);
    updatePilotHands(this);
    updateAirframeLights(this,rig,now);
    // Terrain detail: the adaptive level, or the approach's coarser middle.
    const photoView=this.vworldImagery?.layers[0]?.show&&!this.spaceScene?.active&&!this.is2D();
    const surfaceView=photoView&&!this.cockpit?.active;
    const flying=Boolean(this.travelling||this.approaching||v.camera._currentFlight);
    const nationalMap=surfaceView&&!flying;
    const arrivalCamera=flying&&v.scene.preloadFlightCullingVolume&&v.scene.preloadFlightCamera;
    const cabinPhoto=now<this.cabinPhotoUntil&&this.vworldImagery?.layers[0]?.show&&!this.spaceScene?.active&&!this.is2D()&&
      (this.cockpit?.active||this.cockpit?.pendingEntry);
    const cabinCamera=cabinPhoto&&this.cabinPreload&&this.cabinPreload===v.scene.preloadFlightCullingVolume&&v.scene.preloadFlightCamera;
    this.world?.photograph(now,cabinCamera||(photoView?arrivalCamera||v.camera:null),Boolean(cabinPhoto||surfaceView&&(moving||flying)),this.viewHeight());
    this.detail?.flight?.(flying,this.eyeRest?.still===true,now);
    const covered=Boolean(this.heldPicture?.watch);
    if(covered)this.detail?.stand?.();
    const navigation=nationalMap&&!covered?this.detail.navigationWeight(moving,now):0;
    let hazeOver=navigation*12;
    if(v.scene.globe && this.detail){
      if(now-(this.lastDetail ?? 0)>=200){this.lastDetail=now;this.detail.observe(this.pendingTiles ?? 0,this.viewHeight(),now,
        {resting,onTime:!(this.timing.recentMs>Math.max(40,(info.periodMs??0)*1.3))});}
      // Not in the cockpit: a pilot turns all the time, and coarsening the
      // ground for each turn meant re-refining it after each turn -- a burst
      // of tile loads and a visible drop in detail, for every look around.
      // Keep the foreground sharper on the national imagery. Distance fog below
      // relaxes the horizon separately, without adding visible haze.
      const {turning}=this.detailRow.ground,[whole,smaller]=turning[nationalMap?'photo':'other'],turned=scale<1?smaller:whole;
      const motionFloor=nationalMap?this.detail.base+navigation*(turned-this.detail.base):moving&&!this.cockpit?.active?turned:0;
      // Spend less on the ground, without changing the operator's terrain
      // setting or reducing any path/aircraft pixels in the shared viewer.
      // A finger on a phone's map, or the view still settling after one: the ground waits for the hand to lift
      // before it refines (performance_profile.js HANDHELD_FRAME.handError).
      const handFloor=this.handheld&&(this.touchHand?.count>0||moving&&this.fingers)?HANDHELD_FRAME.handError:0;
      const rest=Math.max(this.detail.value,this.approachDetail ?? 0);
      // What is there already stays as it is while the view moves; only what is fetched is coarser (terrain_detail.js).
      const kept=Boolean(this.keptGround?.update(now,{error:flying?0:motionFloor,rest,haze:hazeOver,moving,arriving:loading>=LOADING_TILES,
        late:!this.recorder&&(scale<1||this.timing.recentMs>Math.max(40,(info.periodMs??0)*1.3))}));
      if(kept)hazeOver=0;
      v.scene.globe.maximumScreenSpaceError=Math.max(rest,kept?0:motionFloor,handFloor);
      // When many new descendants compete, show their coarser parent first.
      // Under the still of a cut nobody sees those: straight to the detail.
      v.scene.globe.loadingDescendantLimit=this.heldPicture?.watch?1000:navigation>0||handFloor?8:20;
    }
    if(this.entityScene.needsLod || this.entityScene.lodScan || now-this.lastLod>=(moving?250:200)){
      this.entityScene.retirePreparation?.(now);
      if(!this.entityScene.lodScan)this.lastLod=now;
      this.entityScene.updateLod(this.selected,shown,{incremental:true,moving:modelsMoving,tracking:Boolean(this.tracking || this.approaching)});
      this.routeLayer?.countFlights?.(this.entityScene,now);
    }
    // A predicted path is overtaken while it is watched, so it follows the
    // aircraft every frame; asking the server for a new one stays on its own
    // bounded schedule independently of the surface work.
    if(this.trajectory.follow())v.scene.requestRender();
    // The prediction layer owns its 200 ms / single-in-flight limiter. Do not
    // quantize it again through the unrelated terrain/imagery surface timer.
    void this.trajectory.update(now);
    const passengers=this.scenarioPassengers;
    // In the cockpit or tracking a vehicle the nearby ground operation is the
    // subject of the view. In a fast fleet overview sample it on wall time.
    const passengerMs=focusDetail?0:animation.passengerMs;
    const passengersDue=now-(this.lastPassengerFrame??-Infinity)>=passengerMs;
    this.entityScene.updateManualGround(passengers?.shown!==false);
    if(passengers?.shown && passengersDue){
      this.lastPassengerFrame=now;
      if(this.crewAlone){const hand=this.flightLayer.stairHand;passengers.away=hand?[hand]:null;}
      if(passengers.update())v.scene.requestRender();
      const carry=passengers.carriedSeconds();
      // The indexes are rebuilt when the layer has new answers, not every
      // frame: between fetches the same walks and cabins index the same way.
      const index=this.passengerIndex;
      if(!index||index.walks!==passengers.walks||index.cabins!==passengers.cabins||index.withCabins!==(carry!==null)){
        this.passengerIndex={walks:passengers.walks,cabins:passengers.cabins,withCabins:carry!==null,
          walks_by:new Map(passengers.walks.map(w=>[w.aircraft_id,w])),
          cabins_by:new Map((carry===null?[]:passengers.cabins??[]).map(c=>[c.aircraft_id,c]))};
      }
      const walks=this.passengerIndex.walks_by,cabins=this.passengerIndex.cabins_by;
      for(const [id,item] of this.items){
        if(this.entityScene.manualSample(item))continue;
        // Seats and doors are nodes of a loaded model. An aircraft drawn as a
        // point has nothing to show them on, and both calls below would
        // return at once, so its cabin state is not worked out at all.
        if(!item.model?.ready || (item.model.show===false && !item.selected && this.cockpit?.model!==item.model))continue;
        const key=item.passengerKey??=id.replace(/^(scenario|physical):/,'');
        const profile=this.entityScene.assets.get(item.assetId)?.cockpit;
        const walk=carry===null?null:walks.get(key);
        const state=cabinAt(cabins.get(key),walk && {...walk,elapsed_s:passengers.walkElapsed(walk,carry)});
        const ownSeat=this.cockpit?.active&&this.cockpit.model===item.model?profile?.viewpoints?.find(p=>p.id===this.cockpit.camera.viewpoint)?.occupant_node:null;
        showCabin(this.C,item.model,profile,state.seats,{ownSeat,seconds:carry===null?null:passengers.walkTime+carry,
          pilotAboard:state.pilotAboard??(Boolean(walk)||item.entity?.source!=='scenario'||item.entity.flight_phase!=='parked'),
          doorOpen:state.open,preview:this.cockpit?.active&&this.cockpit.model===item.model&&this.cockpit.panel.occupantsShown});
        showDoors(this.C,item.model,profile,state);
      }
    }
    this.entityScene.updateChargingCables?.(now,passengers?.chargingCrew,passengers?.handlingCable && passengersDue);
    if(this.flightTrack?.update())v.scene.requestRender();
    if(now-this.lastSurface<200)return;this.lastSurface=now;
    this.refitOverview();
    const height=this.viewHeight();
    this.terrain?.update(now);this.terrain?.setTilesLoading(!v.scene.globe.tilesLoaded);
    // A distant terrain/imagery request must not blank an entire city's models.
    // Fixed-height tiles use the provider; footprints wait for their OWN sample.
    const surfaceReady=Boolean(this.terrain?.ready && !this.terrainFlat);
    this.buildings.setSurfaceReady(surfaceReady);
    const buildingHeight=this.is2D()?Infinity:height;
    this.buildings.update(buildingHeight,now);
    const view=this.viewRectangle();
    // Flat ground needs no terrain to stand on; otherwise the same gate as OSM.
    this.vworldBuildings?.setSurfaceReady(this.terrainFlat || !this.terrain || surfaceReady);
    const environment=this.environmentView=this.cameraEnvironment.update({height,
      range:this.range(),following:Boolean(this.tracking||this.approaching||this.flightAnchor),
      fog:this.performanceOptions?.fog??1,maximum:buildingRange(this.buildingAppearance.distance,height),behind:this.detailRow.city.behind},now);
    this.world?.haze(environment,height,hazeOver);
    const buildingView=this.buildingsEnabled&&buildingHeight<BUILDING_FAR_HEIGHT?this.buildingViewCache?.read(v,{...this.buildingAppearance,height,environment},now):null;
    this.hybridBuildings?.update({view:buildingView,distance:this.performanceOptions?.hybridDistance??1500});
    this.liftVWorldBuildings(buildingView);
    const focusedModel=this.items.get(this.selected);
    const focusPending=now<(this.focusPriorityUntil??0)&&Boolean(focusedModel?.loading||focusedModel?.model?.ready===false);
    this.vworldBuildings?.update(buildingHeight,view,now,buildingView,{moving,focusPending});
    // null is the opening interval before the first provider (including fallback)
    // attaches. World Terrain starts with undefined and is already usable.
    this.vworld3d?.setSurfaceReady(surfaceReady&&this.attachedTerrain!==null);
    this.vworld3d?.update(buildingHeight,now);
    // A tileset appears long after the vertiports do, so the ground they cover
    // is applied again whenever one turns up.
    this.vertiports?.cutTilesets();
    // Median ignores isolated shader-compilation/browser-occlusion pauses;
    // sustained GPU load still relaxes the near-field detail gradually.
    const frameMs=this.timing.summary().p50Ms;
    const targetFps=FRAME_RATE;
    // The same for the city: its detail is held through a cockpit's turns.
    const turning=moving&&!this.cockpit?.active;
    if(this.buildings.tileset?.show)this.osmBuildingFocus?.update(v.camera,{height,frameMs,now,view:buildingView,moving:turning,targetFps,efficient});
    if(this.vworld3d?.tileset?.show)this.vworld3dFocus?.update(v.camera,{height,frameMs,now,view:buildingView,moving:turning,targetFps,efficient,
      detail:this.detailRow.city,direct:this.sceneAtmosphere?.parameters?.light.direct??1});
    this.onView(view);
  }
  // The visible ground rectangle in degrees, or null when the camera is not
  // looking at the globe. Display geometry only: the caller decides whether it
  // is worth telling anyone, and nothing here changes what is drawn.
  viewRectangle() {
    // Once per surface pass, so the engine's own result object is cheap enough.
    const C=this.C,rectangle=this.viewer.camera.computeViewRectangle(C.Ellipsoid.WGS84);
    if(!rectangle)return null;
    const degrees=C.Math.toDegrees;
    const window={lamin:degrees(rectangle.south),lamax:degrees(rectangle.north),
      lomin:degrees(rectangle.west),lomax:degrees(rectangle.east)};
    // A rectangle that crosses the antimeridian arrives with west > east. It is
    // reported as the whole band of longitude between its latitudes: wider than
    // what is seen, never narrower. Reporting nothing left the server on an
    // older, smaller view, and a Pacific-centred Earth then drew only the sky
    // over wherever the camera had been before.
    if(Object.values(window).every(Number.isFinite) && window.lomin>window.lomax){window.lomin=-180;window.lomax=180;}
    return Object.values(window).every(Number.isFinite) && window.lamin<window.lamax && window.lomin<window.lomax?window:null;
  }
  centreOrbit(){
    const {chase,viewer:{camera}}=this;
    if(!chase?.origin||this.cockpit?.active||this.travelling||this.is2D())return false;
    const anchor=this.flightAnchor??(this.tracking&&(this.trackingAnchor??this.items.get(this.selected)?.position));
    if(!anchor)return false;
    const {x,y,z}=this.followShift();
    if(!x&&!y&&!z)return false;
    const p=this.followOffset(this.orbitOffset??=new this.C.Cartesian3());
    camera.lookAt(anchor,p);
    chase.origin=null;
    return true;
  }
  // In the local east/north/up frame, turn the lens to the composition for the *displayed*
  // bearing and range. Leave camera.position and transform alone for the next native drag.
  frameOrbit(){
    const {chase,viewer:{camera}}=this,p=camera.position;
    const {side,lift}=aircraftFraming(p,camera.frustum?.fovy,chase.across,chase.down);
    const extra=chase.aside?.now;
    const x=side.x+(extra?.x??0)-p.x,y=side.y+(extra?.y??0)-p.y,z=lift+(extra?.z??0)-p.z;
    const h=Math.hypot(x,y),r=Math.hypot(h,z);
    if(h<1e-8||!Number.isFinite(r))return;
    Object.assign(camera.direction,{x:x/r,y:y/r,z:z/r});
    Object.assign(camera.right,{x:y/h,y:-x/h,z:0});
    Object.assign(camera.up,{x:-x*z/(h*r),y:-y*z/(h*r),z:h/r});
  }
  // Everything that moves the camera this frame has done so: what is drawn follows it gradually. Whoever else owns
  // the camera is left alone - a scripted arrival or approach, a flight to somewhere, the cockpit, the flat map.
  glideCamera(now) {
    const glide=this.cameraGlide;
    if(!glide)return false;
    const rangeMotion=this.motion?.active===true,steering=this.cameraSteered===true||rangeMotion;
    this.cameraSteered=false;
    const C=this.C,v=this.viewer,camera=v.camera;
    // The monitoring map and the rest of the maps share the same hand motion.
    const fingers=this.fingers===true;
    const enabled=!this.reducedMotion&&!this.cockpit?.active&&!this.exteriorPullback&&!this.is2D()&&!this.approach&&!this.approaching&&!this.entryActive&&!this.transitioning&&!camera._currentFlight&&
      !this.opening?.settling;
    // A card moves the line of sight, never the pivot, even when motion is reduced.
    const framed=(enabled||this.reducedMotion)&&this.centreOrbit();
    if(!enabled){
      this.orbitEasing=false;glide.reset();
      if(framed)this.frameOrbit();
      return false;
    }
    const anchored=!C.Matrix4.equals(camera.transform,C.Matrix4.IDENTITY);
    let size=1;
    if(!anchored){
      // How far away the ground in view is: the height, along the way the camera looks.
      const p=camera.positionCartographic,height=Math.max(20,p.height-(p.height<30000?v.scene.globe.getHeight(p)??0:0));
      size=height/Math.max(.15,Math.sin(Math.abs(camera.pitch)));
    }
    // Use the cached physical viewport, even while the rendering buffer is reduced for motion. At the corner
    // of a perspective view a radian covers more pixels than at its centre.
    const profile=this.displayResolution?.profile;
    const width=profile?profile.width*profile.dpr:v.canvas?.width;
    const height=profile?profile.height*profile.dpr:v.canvas?.height;
    const focal=Math.max(width,height)/(2*Math.tan(camera.frustum?.fov/2));
    const pixelsPerRadian=focal+(width*width+height*height)/(4*focal);
    // A finger's turn is still the hand's while what it asked for is being shown after it has lifted (orbitEasing).
    const handOrbit=anchored && (this.cameraDrag?.moved===true||this.orbitEasing===true) && Boolean(this.tracking||this.flightAnchor);
    const gliding=glide.apply(camera,{anchored,size,steering,rangeMotion,handOrbit,touch:fingers,pixelsPerRadian,now});
    if(framed)this.frameOrbit();
    if(gliding)v.scene.requestRender?.();else this.orbitEasing=false;
    return gliding;
  }
  keyboardAvailable() {
    return !this.cockpit?.active && !this.selected && !this.detailId && !this.tracking && !this.carrierTarget && !this.approaching && !this.flightAnchor &&
      !this.entryActive && !this.transitioning && !this.groundPick && !this.routeEditor && !this.vertiportEditor && !this.demandEditor && !this.scrap && !this.recorder &&
      !this.is2D() && this.destinationPreparation?.active?.arrivedAt!==null &&
      this.viewer.scene.screenSpaceCameraController.enableInputs!==false;
  }
  moveKeyboard({forward,right,up,yaw}) {
    this.cameraSteered=true;this.takeOver();
    const C=this.C,c=this.viewer.camera,heading=c.heading;
    this.motion.cancel();c.cancelFlight();c.lookAtTransform(C.Matrix4.IDENTITY);
    const local=this.keyboardLocal ??= new C.Cartesian3(),world=this.keyboardVector ??= new C.Cartesian3();
    // Ground-plane movement remains useful even when looking straight down.
    // Z/X use geodetic up, not the screen's up vector.
    local.x=Math.sin(heading)*forward+Math.cos(heading)*right;
    local.y=Math.cos(heading)*forward-Math.sin(heading)*right;local.z=up;
    const frame=C.Transforms.eastNorthUpToFixedFrame(c.positionWC,undefined,this.keyboardFrame ??= new C.Matrix4());
    C.Matrix4.multiplyByPointAsVector(frame,local,world);
    const distance=C.Cartesian3.magnitude(world);
    if(distance>0)c.move(C.Cartesian3.normalize(world,world),distance);
    if(yaw)c.setView({orientation:{heading:heading+yaw,pitch:c.pitch,roll:c.roll}});
    this.viewer.scene.requestRender();
  }
  keepAboveGround() {
    // The map has no relief to collide with; an approach sets the pose itself.
    if(this.is2D() || this.travelling || this.carrierTarget?.arriving)return;
    const v=this.viewer,c=v.camera,p=c.positionCartographic,floor=this.eyeFloor();
    // The engine keeps the camera off the ground as well, by this number.
    const controller=v.scene.screenSpaceCameraController;
    if(controller&&controller.minimumZoomDistance!==floor)controller.minimumZoomDistance=floor;
    if(p.height>30000)return;
    const height=clearanceHeight(p.height,v.scene.globe.getHeight(p),floor);
    if(height<=p.height+.01)return;
    // Whatever the camera is orbiting: a tracked object, or a flight it is
    // riding with. Rising inside that frame keeps the orbit centre and the
    // operator's direction through a terrain clamp. Releasing the camera here
    // instead would hand it back a frame before the follow grabbed it again,
    // and the two would fight each other into a shake — which is exactly what
    // happens on the way in, when the camera comes low enough to be clamped.
    const centred=this.tracking?this.items.get(this.selected):null;
    const anchor=this.carrierTarget?.aim??(centred?(this.trackingAnchor??centred.position):this.flightAnchor);
    if(anchor){
      const offset=this.C.Cartesian3.clone(c.position,this.scratch);
      offset.z+=height-p.height;
      // The chase view's frame stands above the aircraft (chase_follow.js): rise inside that same frame.
      this.motion.cancel();
      const {x,y,z}=this.followShift();
      if(x||y||z)c.lookAtTransform(c.transform,offset);else c.lookAt(anchor,offset);
      return;
    }
    const destination=this.C.Cartesian3.fromRadians(p.longitude,p.latitude,height);
    const orientation={heading:c.heading,pitch:c.pitch,roll:c.roll};
    this.motion.cancel();this.stopTracking();c.setView({destination,orientation});
  }
  showVertiports(records,onPlaced) {
    const placement=this.portsReady=this.vertiports.show(records,{clear:false,onPlaced});
    // The list comes round again on every revision poll and after every save.
    // The route network stands on the decks, so it is resampled and redrawn
    // only when a deck was actually placed, changed or taken away; an
    // unchanged list is a comparison and nothing more.
    return placement.then(({changed,stale})=>{
      if(stale||this.portsReady!==placement||this.viewer.isDestroyed?.())return;
      if(changed&&this.watchActive)this.setWatchCrew(true);
      else if(changed&&this.crewAlone)this.setScenarioPassengers(this.scenarioPassengersRequested);
      this.clearGroundUnderVertiports(records);
      return changed?this.routeLayer.refresh():undefined;
    }).then(()=>{if(!this.viewer.isDestroyed?.())this.viewer.scene.requestRender();});
  }
  // The ground each deck covers is handed to whatever else is laid there (vertiport_world.js clearGround).
  clearGroundUnderVertiports(records) {
    // A deck that moved changed which buildings are under which route. Every
    // report measured against the old city is now an answer to a question
    // nobody asked, so it goes rather than lingering as a stale warning.
    if(this.vertiports.clearGround(records)){this.routeLayer?.clearConflicts?.();this.onClearedGround?.();}
  }
  // The outlines of the decks themselves, those the photo cities are cut to and what the buildings under them add. The
  // building-conflict check has to be told the same thing: a route is not in danger from a building that is no longer there.
  get clearedGround() {return this.vertiports?.cleared;}
  get clippedGround() {return this.vertiports?.rings;}
  get hostOutlines() {return this.vertiports?.hosts;}
  get hostReaches() {return this.vertiports?.reaches;}
  // A network arriving before the camera has ever moved still needs its scale.
  prepareRouteHeights(network) {
    return {network,provider:this.viewer.terrainProvider,heights:this.routeLayer.measureHeights(network)};
  }
  async showRoutes(network,segments,survey) {
    // Heights read ahead of the network hold for it alone, and for the ground they were read from.
    const shown=await this.vertiports.showRoutes(network,segments,{ready:this.portsReady,heights:async()=>{
      const heights=survey&&survey.network===network?await survey.heights:undefined;
      return survey?.provider===this.viewer.terrainProvider?heights:undefined;
    }});
    if(shown){this.updateGroundScale();this.viewer.scene.requestRender();}
  }
  // Airspace: the zones to draw, and whether they are drawn at all.
  showAirspace(collection) {const count=this.airspaceLayer.show(collection);this.updateGroundScale();this.viewer.scene.requestRender();return count;}
  setAirspaceEnabled(enabled) {if(this.airspaceLayer.setEnabled(enabled)){this.clearHover();this.updateGroundScale();this.viewer.scene.requestRender();}}
  // A flight plan on the map, and the aircraft moved to one second of it.
  retimeFlight(plan) {
    // The route and vehicle are unchanged. Preserve the camera even in the pilot seat.
    this.flightLayer.plan=plan;
    if(this.cockpit?.single)this.cockpit.singlePlan=plan;
    this.viewer.scene.requestRender();
  }
  showFlightPlan(plan) {
    if(this.cockpit?.single)this.cockpit.exit();
    // The camera stays with the flight it was on when that is shown again, and not where another one has been left.
    if(this.flightAnchor&&(this.exteriorPullback||plan!==this.flightLayer.plan))this.releaseFlight();
    const count=this.flightLayer.show(plan);this.viewer.scene.requestRender();return count;
  }
  // The top of a placed vertiport's deck, so a flight plan's heights can be
  // resolved against the same platform the route's FATO endpoints stand on.
  deckTopOf(id) {return this.vertiportLayer.deckTop(id);}
  // What the standing views ask of the map: the middle of the one flight's aircraft, a place of the map in a deck's own
  // frame, and a place of a deck on the map.
  singleFlightCentre() {return singleFlightTarget(this.C,this.flightLayer,this.flightLayer.sample.position);}
  deckLocal(layout,point) {
    const C=this.C,{longitude,latitude}=layout.frame;
    const frame=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(longitude,latitude,0));
    const at=C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(frame,new C.Matrix4()),point,new C.Cartesian3());
    return [at.x,at.y];
  }
  deckPoint(layout,place,height) {return localToWorld(this.C,layout.frame,[place],height)[0];}
  moveFlight(sample) {
    if(this.flightLayer.moveTo(sample)){
      // An external camera follows the newest immutable snapshot, not the
      // snapshot held when the operator left the cockpit.
      if(this.followedFlightSample)this.followedFlightSample=sample;
      this.viewer.scene.requestRender();
    }
  }
  // The same framing flyToFlight picks, reached over a fixed stretch of time
  // rather than as fast as the range motion can travel. Entering manual flight
  // from a city-wide view, that motion covered twenty kilometres in about a
  // third of a second: the camera read as being yanked into the aircraft rather
  // than flown to it. Resolves when the approach has arrived, so whatever comes
  // next -- the cockpit -- does not cut across it.
  flyToFlightSmoothly(sample,{seconds}={}) {
    if(!sample?.position)return Promise.resolve(false);
    this.watchView?.end();
    const C=this.C,at=sample.position,camera=this.viewer.camera;
    const target=singleFlightTarget(C,this.flightLayer,at);
    const distance=C.Cartesian3.distance(camera.positionWC,target);
    // Near enough already: a glide would be a pause with nothing to watch.
    const range=this.firstRange();
    // And from far off it is a cut (flyToFlight).
    if(!(distance>range*2)||this.cutsTo(distance))return Promise.resolve(false);
    if(this.tracking||this.approach)this.stopTracking(true);
    this.dropPullback();
    if(this.cockpit?.active)this.cockpit.exit();
    this.cameraSpring?.reset();this.chase?.reset();this.trackingAnchor=null;this.springStateTime=undefined;this.followedFlightSample=null;
    this.destinationPreparation?.cancel();
    this.motion.cancel();camera.cancelFlight();
    // Measured against the old path from 14 km out: that one was inside 400 m in
    // 1.25 s at a peak of 9.5 e-folds a second. These numbers put the same
    // approach around 2.7 s and nearer 6, which is a glide rather than a pull.
    const travel=Number.isFinite(seconds)?seconds
      :Math.min(3.4,Math.max(1.4,1.1+distance/9000));
    return new Promise(resolve=>{
      this.glidingToFlight=true;
      const end=arrived=>{this.glidingToFlight=false;resolve(arrived);};
      const glide={duration:travel,easingFunction:C.EasingFunction?.QUADRATIC_IN_OUT,complete:()=>end(true),cancel:()=>end(false)};
      if(this.chase?.style==='heading'&&!this.is2D()){
        // Held to the heading it ends in the follow camera's own place (rideEnd), where flyToFlight then has nothing left to move.
        const ride=this.rideIn(target,localOffset(C,target,camera.positionWC),this.flightRider(sample),this.rideClock(),
          initialFlightView(this.flightLayer,sample,this.operationsView,this.touchCanvas));
        const {position:destination,direction,up}=this.ridePlace(ride,1,C.Transforms.eastNorthUpToFixedFrame(target,C.Ellipsoid.WGS84,new C.Matrix4()),ridePoses(C));
        camera.flyTo({...glide,destination,orientation:{direction,up}});
      }else camera.flyToBoundingSphere(new C.BoundingSphere(target,1),{...glide,
        offset:new C.HeadingPitchRange(C.Math.toRadians(sample.heading_deg||0),-CHASE.elevation_deg*RAD,range)});
    });
  }
  // Go to the aircraft and stay with it, the way selecting a live one does:
  // behind it, looking down its path, close enough to read the airframe.
  //
  // The way there is one eased move (rideIn, stepFlightRide). It ends in the
  // follow camera's own place, and following goes on from there. On the 2D map
  // only the distance is eased in.
  flyToFlight(sample) {
    this.watchView?.end();
    // Another aircraft that is being followed, or gone to, is let go of. Its card stays.
    if(sample?.position&&(this.tracking||this.approach))this.stopTracking(true);
    this.dropPullback();
    if(this.cockpit?.active)this.cockpit.exit();
    this.cameraSpring?.reset();this.chase?.reset();this.trackingAnchor=null;this.springStateTime=undefined;this.followedFlightSample=null;
    this.destinationPreparation?.cancel();
    if(!sample?.position)return;
    const C=this.C,at=sample.position,camera=this.viewer.camera;
    const target=singleFlightTarget(C,this.flightLayer,at);
    const {range,heading,pitch}=initialFlightView(this.flightLayer,sample,this.operationsView,this.touchCanvas);
    const from=Math.max(range,C.Cartesian3.distance(camera.positionWC,target));
    this.motion.cancel();camera.cancelFlight();
    this.flightAnchor=C.Cartesian3.clone(target,this.flightAnchor ?? new C.Cartesian3());
    if(!this.is2D()){
      const now=this.rideClock(),start=localOffset(C,target,camera.positionWC),distance=C.Cartesian3.magnitude(start);
      const ride=this.rideIn(target,start,this.flightRider(sample),now,{heading,pitch,range});
      // Out of the seat the way would lead through the aircraft: that is a cut.
      const inside=distance<Math.max(8,(this.flightLayer?.asset?.()?.size_m||10)*1.1)||this.cutsTo(distance)&&this.holdWatchView();
      ride.duration=inside?0:Math.max(ride.duration,approachDuration(distance,range));
      camera.lookAtTransform(C.Matrix4.IDENTITY);
      this.exteriorPullback={ride,sample};
      if(!inside)this.cue('trn.fly',{duration:ride.duration/1000,distanceM:Math.abs(distance-range)});
      this.stepFlightRide(now);
    }else{
      camera.lookAt(target,offsetFromHeadingPitchRange(heading,pitch,from,this.scratch));
      if(from>range+1)this.motion.moveTo(from,range);
    }
    this.viewer.scene.requestRender();
  }
  // The time the frames go by (frame_clock.js), which the follow camera is stepped with.
  rideClock() {return this.frameClock?.time>-Infinity?this.frameClock.time:performance.now();}
  // One frame of that move. It goes to where the flight is by now, followed or not, and stops where it is when a hand
  // takes the view (cancelExteriorPullback).
  stepFlightRide(now,stop=false) {
    const C=this.C,p=this.exteriorPullback,{ride}=p,sample=this.followedFlightSample??this.flightLayer?.sample??p.sample;
    const rider=this.flightRider(sample?.position?sample:p.sample),frame=new C.Matrix4();
    if(!stop){
      // A frame that was missed is not made up for in one step.
      p.gone=Math.min(ride.duration,(p.gone??0)+Math.max(0,Math.min(50,now-(p.at??now))));p.at=now;
      this.rideEnd(ride,rider,now);
    }
    const t=ride.duration>0?cameraEase(p.gone/ride.duration):1;
    C.Transforms.eastNorthUpToFixedFrame(rider.at,C.Ellipsoid.WGS84,frame);
    this.flightAnchor=C.Cartesian3.clone(rider.at,this.flightAnchor??new C.Cartesian3());
    if(t<1&&!stop){
      const pose=this.ridePlace(ride,t,frame,this.poseScratch??=ridePoses(C));
      this.viewer.camera.setView({destination:pose.position,orientation:{direction:pose.direction,up:pose.up}});
      this.approachDetail=motionScreenSpaceError(t);
      this.preloadDestination(this.ridePlace(ride,1,frame,this.goalScratch??=ridePoses(C)));
      return;
    }
    this.exteriorPullback=null;this.approachDetail=0;this.clearPreload();
    this.cameraSpring?.reset();
    this.rideOn(ride,rider.at,t,now);
  }
  // The camera rides with it on an arm the operator owns, the same way it rides
  // with a tracked aircraft: only the anchor moves each frame, so a drag, a
  // tilt and a wheel notch all survive the aircraft moving under them.
  //
  // Writing a heading, a pitch and a range every frame instead would undo every
  // one of those on the next frame — the view could not be turned at all — and
  // would swing the whole world with the airframe's own yaw, which a flown
  // aircraft never holds perfectly still.
  //
  // A sample handed over between frames is taken at the last frame's time: the arm moves only with the frames
  // (frame_clock.js), and a time ahead of the next frame's would read as a jump and snap it.
  followFlight(sample,{reset=false,now=this.frameClock?.time>-Infinity?this.frameClock.time:performance.now()}={}) {
    if(this.cockpit?.active){this.followedFlightSample=sample;return;}
    if(!sample?.position)return;
    // Still on the way to it: that move goes to where the flight is by now, and following goes on from its end.
    if(this.exteriorPullback?.ride){this.followedFlightSample=sample;this.stepFlightRide(now);this.viewer.scene.requestRender();return;}
    // Between frames the camera is still showing an unfinished drag. Moving its pivot now
    // would invalidate the saved input. frame() follows this sample after restore().
    if(!reset&&this.flightAnchor&&this.followedFlightSample&&this.cameraGlide?.pending){
      this.followedFlightSample=sample;this.viewer.scene.requestRender();return;
    }
    this.watchView?.restore();
    const C=this.C,at=sample.position,camera=this.viewer.camera;
    const target=singleFlightTarget(C,this.flightLayer,at);
    // `camera.position` is only an offset while the camera is inside a frame.
    // With no frame set — before the first follow, or straight after a flight
    // to the aircraft — it is a position on the globe, and reusing it as an
    // offset would throw the camera halfway across the world.
    const riding=this.flightAnchor && !C.Matrix4.equals(camera.transform,C.Matrix4.IDENTITY);
    const behind=this.chase?.style==='heading'&&!this.is2D()&&Number.isFinite(sample.heading_deg);
    // Another time of the flight: the view leaps along and keeps its place.
    if(reset){this.cameraSpring?.reset();if(riding&&behind)this.chase.leap();else this.chase?.reset();}
    this.followedFlightSample=sample;
    const initial=riding?null:initialFlightView(this.flightLayer,sample,this.operationsView,this.touchCanvas);
    const offset=riding
      ?C.Cartesian3.clone(camera.position,this.scratch)
      :offsetFromHeadingPitchRange(initial.heading,initial.pitch,initial.range,this.scratch);
    const anchor=this.springTarget(target,'single-flight',now,C.Cartesian3.magnitude(offset),sample.time_s);
    this.flightAnchor=C.Cartesian3.clone(anchor,this.flightAnchor ?? new C.Cartesian3());
    // Held to the heading it is behind the aircraft from the first picture, with nothing to come round to.
    if(!riding&&behind&&this.standBehind({key:'single-flight',at:anchor,heading:sample.heading_deg},initial.range,now)){this.viewer.scene.requestRender();return;}
    camera.lookAt(this.chaseAim(anchor,offset,sample.heading_deg,now,'single-flight',Boolean(this.exteriorPullback)),offset);
    this.viewer.scene.requestRender();
  }
  // The camera went to a flight that nobody follows (paused, or only looked for), and a hand has stopped it on the way:
  // the aircraft still glides to its place in the picture.
  settleOnFlight(now) {
    const {chase,flightAnchor:anchor}=this;
    if(!anchor||this.cockpit?.active||this.exteriorPullback||this.is2D()||!(chase?.aside||chase?.settle))return;
    const camera=this.viewer.camera,offset=this.C.Cartesian3.clone(camera.position,this.scratch);
    camera.lookAt(this.chaseAim(anchor,offset,chase.heading,now,'single-flight'),offset);
    this.viewer.scene.requestRender();
  }
  // A hand controller's head switch moves the view, not the aircraft. Inside
  // the cockpit that is the pilot turning their head; outside it is the same
  // orbit a mouse drag gives. Both survive the aircraft moving underneath,
  // because `followFlight` re-anchors without touching the operator's offset.
  lookAround(dx,dy,dt=1/60) {
    if(!Number.isFinite(dx)||!Number.isFinite(dy)||(!dx&&!dy))return false;
    const step=Math.max(0,Math.min(.1,Number.isFinite(dt)?dt:1/60));
    if(this.cockpit?.active){this.cockpit.look(dx*step*520,dy*step*520);this.viewer?.scene?.requestRender?.();return true;}
    if(this.watchView?.view)return false;
    const camera=this.viewer?.camera,C=this.C;
    this.cancelExteriorPullback();this.chase?.handTaken();
    if(!camera||(!this.flightAnchor&&!this.tracking))return false;
    // Only orbits while the camera sits in a frame around something. Free of
    // one, `camera.position` is a place on the globe and rotating about it
    // would throw the view across the world.
    if(C?.Matrix4&&camera.transform&&C.Matrix4.equals(camera.transform,C.Matrix4.IDENTITY))return false;
    const rate=step*1.05;
    if(dx)camera.rotateRight?.(dx*rate);
    if(dy){
      camera.rotateUp?.(dy*rate);
      // Stop short of straight overhead. Past it the orbit rolls over, the
      // horizon inverts, and it is hard to recover with a four-way switch.
      const at=camera.position,length=at&&C?.Cartesian3?C.Cartesian3.magnitude(at):0;
      if(length>0&&Math.abs(at.z/length)>.985)camera.rotateUp?.(-dy*rate);
    }
    this.viewer.scene?.requestRender?.();
    return true;
  }
  // A head switch is held, not nudged. What arrives here is which way it is
  // being pushed; how far the view has turned by now is settled on the render
  // loop, in `stepLook`. It used to be settled on the flight command's own tick
  // instead -- twenty a second against a screen drawing sixty -- so two frames
  // in three got nothing and the third jumped three degrees. That is the
  // stepping that was reported, and it is a sampling rate, not a speed.
  setLook(x,y,speed=1,zoom=0) {
    const unit=v=>Number.isFinite(v)?Math.max(-1,Math.min(1,v)):0;
    const look=this.look??={x:0,y:0,zoom:0,speed:1,dx:0,dy:0,gain:0,stamp:null};
    look.x=unit(x);look.y=unit(y);look.zoom=unit(zoom);
    look.speed=Number.isFinite(speed)?Math.max(.1,Math.min(4,speed)):1;
    // Diagonals are a direction, not a bonus: pushing two ways at once on a
    // four-button switch would otherwise look around 41% faster than one way.
    // The direction is kept after the switch is let go, so the view coasts to a
    // stop along the way it was already going.
    const length=Math.hypot(look.x,look.y);
    if(length){look.dx=look.x/Math.max(1,length);look.dy=look.y/Math.max(1,length);}
    return look;
  }
  // One frame of it. The ramp is the keyboard camera's own, for the same reason
  // and with the same feel: a switch that goes from nothing to everything
  // between two frames starts and stops with a jolt, and a jolt reads as the
  // camera being coarse even when every frame is drawn.
  stepLook(now=performance.now()) {
    const look=this.look;
    if(!look)return false;
    const held=Boolean(look.x||look.y);
    if(!held&&!look.gain&&!look.zoom){look.stamp=null;return false;}
    // Its own clock, because it is driven by whatever frame rate the scene is
    // managing rather than by a fixed tick.
    const dt=look.stamp===null?1/60:Math.max(0,Math.min(.05,(now-look.stamp)/1000));
    look.stamp=now;
    if(!dt)return false;
    look.gain+=((held?1:0)-look.gain)*-Math.expm1(-dt/(held?LOOK_RAMP_S:LOOK_RELEASE_S));
    // A stop has to be a stop; an exponential only approaches one.
    if(!held&&look.gain<.03)look.gain=0;
    let moved=false;
    if(look.gain)moved=this.lookAround(look.dx*look.gain*look.speed,look.dy*look.gain*look.speed,dt)||moved;
    if(look.zoom)moved=this.lookZoom(look.zoom*dt)||moved;
    // The scene renders continuously today. Under requestRenderMode a camera
    // turning by itself is exactly the case that would otherwise stop the loop
    // that is turning it.
    if(moved)this.viewer?.scene?.requestRender?.();
    return moved;
  }
  lookZoom(amount) {
    if(!Number.isFinite(amount)||!amount)return false;
    if(this.cockpit?.active){this.cockpit.zoom(amount*900,0);return true;}
    this.zoom(Math.exp(amount*.9));return true;
  }
  // Back to the framing an arrival gives. Outside the cockpit the frame has to
  // go first: `followFlight` keeps the operator's offset while one is standing,
  // which is the very thing being undone here.
  resetLook() {
    if(this.cockpit?.active){this.cockpit.resetLook();this.viewer?.scene?.requestRender?.();return true;}
    // Still on the way to it: that move ends in the very framing asked for.
    if(this.exteriorPullback?.ride)return true;
    // The view in sight: from above it is the first height again, and nothing moves behind it.
    if(this.watchView?.view){this.watchView.home();return true;}
    this.cancelExteriorPullback();
    const sample=this.followedFlightSample;
    // An aircraft of a day: behind it again, at the distance of a first look.
    const item=!sample&&this.tracking&&!this.is2D()?this.items.get(this.selected):null;
    if(item?.entity.kind==='uam'){
      if(!this.chase?.settleBehind())this.adjustFollowHeight(0);
      this.motion.moveTo(this.range(),this.firstRange(item));
      this.viewer.scene.requestRender();return true;
    }
    if(!sample)return false;
    // Held to the heading it is one eased move back behind the aircraft and to that distance.
    if(this.flightAnchor&&!this.is2D()&&this.chase?.settleBehind()){
      this.motion.moveTo(this.range(),initialFlightView(this.flightLayer,sample,this.operationsView,this.touchCanvas).range);
      this.viewer.scene.requestRender();return true;
    }
    this.viewer?.camera?.lookAtTransform?.(this.C.Matrix4.IDENTITY);
    this.followFlight(sample,{reset:true});
    return true;
  }
  releaseFlight() {
    this.watchView?.end();
    this.dropPullback();
    if(this.cockpit?.single)this.cockpit.exit();
    this.cameraSpring?.reset();this.chase?.reset();this.trackingAnchor=null;this.springStateTime=undefined;this.followedFlightSample=null;
    this.flightAnchor=null;
    this.viewer.camera.lookAtTransform(this.C.Matrix4.IDENTITY);
    this.viewer.scene.requestRender();
  }
  selectRouteNode(id,blocked) {this.routeLayer.select(id,blocked);this.viewer.scene.requestRender();}
  // What the building check needs for each link: where its ends stand as the
  // map placed them, and the terrain along it, so the path's height over every
  // building can be worked out where the buildings are. `ids` limits it to some
  // links; null is the whole network.
  async routeConflictRequest(ids=null,{stepMetres=100,vertiportId=null,heights=null}={}) {
    const layer=this.routeLayer;
    const wanted=new Set(ids ?? []);
    const links=(layer.network?.links ?? []).filter(link=>(!ids || wanted.has(link.id)) && (!vertiportId || [link.from,link.to].some(id=>layer.placed.get(id)?.node.vertiport===vertiportId)) && layer.placed.has(link.from) && layer.placed.has(link.to));
    const samples=[],spans=[];
    for(const link of links){
      const {from,to}=layer.linkEndpoints(link,{vertiportId,heights});
      const count=Math.max(1,Math.ceil(distanceMetres(from,to)/stepMetres));
      const start=samples.length;
      for(let i=0;i<=count;i++){const u=i/count;samples.push({longitude:from.longitude+(to.longitude-from.longitude)*u,latitude:from.latitude+(to.latitude-from.latitude)*u});}
      spans.push([start,samples.length]);
    }
    let grounds=[];
    try {grounds=(await this.groundHeights(samples,{strict:true})) ?? [];} catch {grounds=[];}
    return {cleared:(this.clearedGround ?? []).map(ring=>ring.map(point=>[point.longitude,point.latitude])),
      links:links.map((link,index)=>{
      const {from,to}=layer.linkEndpoints(link,{vertiportId,heights});
      const [start,end]=spans[index],leg=layer.terminalLeg(from,to);
      const along=grounds.slice(start,end).map(h=>Number.isFinite(h)?h:0);
      return {id:link.id,segment:link.segment,width_m:link.width_m ?? null,
        // Beside a pad the climb or the approach is over after its own stretch: the height is taken from what is drawn.
        ...(leg?{pad:leg.outward?'from':'to'}:{}),
        from:{longitude:from.longitude,latitude:from.latitude,height:from.height,ground:from.ground},
        to:{longitude:to.longitude,latitude:to.latitude,height:to.height,ground:to.ground},
        terrain_available:grounds.slice(start,end).length===end-start && grounds.slice(start,end).every(Number.isFinite),
        grounds:along.length===end-start?along:[from.ground ?? 0,to.ground ?? 0]};
    })};
  }
  previewVertiportHeights(id,heights) {this.routeLayer.previewVertiportHeights(id,heights);this.viewer.scene.requestRender();}
  showVertiportHeightConflicts(reports) {this.routeLayer.setHeightPreviewConflicts(reports);this.viewer.scene.requestRender();}
  // The check's word on some links, drawn: red through a building, amber close over one.
  showRouteConflicts(reports) {this.routeLayer.setConflicts(reports);this.viewer.scene.requestRender();}
  previewRouteLink(from,to) {if(this.routeLayer.previewLink(from,to))this.viewer.scene.requestRender();}
  routePosition(id) {return this.routeLayer.position(id);}
  // Screen position of a world point, or null when it is off screen or behind the globe.
  screenOf({longitude,latitude,height}) {
    const C=this.C,v=this.viewer,world=C.Cartesian3.fromDegrees(longitude,latitude,height);
    const screen=C.SceneTransforms.worldToWindowCoordinates?.(v.scene,world) ?? C.SceneTransforms.wgs84ToWindowCoordinates?.(v.scene,world);
    return screen && Number.isFinite(screen.x) && Number.isFinite(screen.y)?clientPoint(v.canvas,screen):null;
  }
  // Explicit operator action: select one saved facility nearest the viewport centre.
  // Projection alone can include the far side of the globe, so test occlusion too.
  vertiportInView(records) {
    const C=this.C,v=this.viewer,width=v.canvas.clientWidth,height=v.canvas.clientHeight;
    if(!width||!height)return null;
    const occluder=v.scene.mode===C.SceneMode.SCENE3D?new C.EllipsoidalOccluder(C.Ellipsoid.WGS84,v.camera.positionWC):null;
    let chosen=null,best=Infinity;
    for(const record of records){const f=record.layout?.frame;if(!f||!Number.isFinite(f.longitude)||!Number.isFinite(f.latitude))continue;
      const world=C.Cartesian3.fromDegrees(f.longitude,f.latitude,f.altitude_m??0);
      if(occluder&&!occluder.isPointVisible(world))continue;
      const p=C.SceneTransforms.worldToWindowCoordinates(v.scene,world);
      if(!p||p.x<0||p.y<0||p.x>width||p.y>height)continue;
      const score=(p.x-width/2)**2+(p.y-height/2)**2;if(score<best){best=score;chosen=record.id;}
    }
    return chosen;
  }
  // While a route editor is set, clicks answer to it (a node, a link or the
  // ground under the cursor) instead of selecting aircraft; null hands them back.
  setRouteEditor(editor) {
    this.routeEditor=editor ?? null;
    this.routeLayer?.setPhaseCodes?.(Boolean(this.routeEditor));
    if(!this.routeEditor&&!this.vertiportEditor)this.clearHover();
    this.viewer.canvas.style.cursor=this.routeEditor?.crosshair?'crosshair':'';
  }
  // While a vertiport editor is set, a click or right click on a saved
  // vertiport answers to it instead of selecting an aircraft; null hands the
  // map back and clears the hover.
  setVertiportEditor(editor) {
    this.vertiportEditor=editor ?? null;
    if(!this.routeEditor&&!this.vertiportEditor)this.clearHover();
    if(!this.vertiportEditor && this.vertiportLayer.setHovered(null))this.viewer.scene.requestRender();
  }
  // A waypoint on the move: the layer draws it faint where it stands and a
  // ghost under the cursor. A null pose puts it back.
  moveRouteNode(id,pose) {if(this.routeLayer.moveNode(id,pose))this.viewer.scene.requestRender();}
  flyToRouteNode(id,range=2500) {
    const place=this.routeLayer.position(id);
    if(!place)return;
    const C=this.C,{camera}=this.viewer,centre=C.Cartesian3.fromDegrees(place.longitude,place.latitude,place.height);this.motion.cancel();this.stopTracking();
    const go=duration=>camera.flyToBoundingSphere(new C.BoundingSphere(centre,200),{duration,easingFunction:C.EasingFunction?.CUBIC_IN_OUT,offset:new C.HeadingPitchRange(camera.heading,-0.75,range)});
    if(this.cutsTo(C.Cartesian3.distance(camera.positionWC,centre)-range))this.queueWatchView(()=>go(0));
    else this.goWhenThere(this.poseAround(centre,camera.heading,-0.75,range),()=>go(TRAVEL.seconds));
  }
  previewVertiport(layout,name) {return this.vertiportLayer.preview(layout,name).then(()=>this.viewer.scene.requestRender());}
  // Whether the selected aircraft is drawn with the path the twin's estimator
  // expects next. Turning it on asks for the current selection at once;
  // turning it off takes the drawn one away.
  setTrajectoryPrediction(enabled) {return this.setPredictionFor('aircraft',enabled);}
  // A UAM's prediction is its own setting: the twin is flying it along a route,
  // so a different set of models applies and the operator turns it on
  // separately from the aircraft one.
  setUamPrediction(enabled,settings=null) {
    const changed=Boolean(settings && (settings.model!==this.uamPredictionSettings?.model ||
      settings.seconds!==this.uamPredictionSettings?.seconds));
    if(settings)this.uamPredictionSettings={...settings};
    this.trajectory.setComparisonVisibility(this.uamPredictionSettings);
    // A model choice is not a visibility switch. Clear the request token before
    // reloading so an old model cannot paint over the newly chosen one.
    if(changed && this.trajectory.entityKind==='uam')this.trajectory.clear();
    const toggled=this.setPredictionFor('uam',enabled);
    if(changed && !toggled && enabled){
      const item=this.items.get(this.selected);if(item?.entity?.kind==='uam')void this.trajectory.show(item.entity);
    }
    this.viewer.scene.requestRender();return toggled||changed;
  }
  setPredictionFor(kind,enabled) {
    const field=kind==='uam'?'predictUam':'predictAircraft';
    const next=Boolean(enabled);
    if(next===this[field])return false;
    this[field]=next;
    const item=this.items.get(this.selected);
    if(!next && this.trajectory.entityKind===kind)this.trajectory.clear();
    else if(next && item?.entity?.kind===kind)void this.trajectory.show(item.entity);
    this.viewer.scene.requestRender();
    return true;
  }
  // The state time and position an object is being drawn at, or null. The
  // display runs a little behind the twin so it can interpolate; this is that
  // instant, which is what a path drawn against the picture must use.
  displayAnchor(id) {
    if(!id)return null;
    const samples=this.entityScene.samples;
    const time=samples.renderTime(id);
    if(!Number.isFinite(time))return null;
    const position=samples.positionAt(id,time,this.anchorScratch ??= [0,0,0]);
    const item=this.items.get(id),drawn=item?.position;
    const physical=samples.physicalTiming?.(id);
    return {time:samples.observationTime?.(id,time) ?? time,position:position?[position[0],position[1],position[2]]:null,
      displayPosition:drawn?[drawn.x,drawn.y,drawn.z]:null,
      epoch:samples.epoch,continuity_id:item?.entity?.continuity_id ?? 0,
      phase:item?.entity?.flight_phase,clockRate:physical?.rate ?? samples.clockRate,physicalPlayback:physical};
  }
  setUamDisplay(patch) {
    const wanted=this.uamDisplay={all:true,ports:true,routes:true,labels:true,portLabels:true,routeLabels:true,status:true,aircraft:true,paths:true,passengers:true,lights:true,...this.uamDisplay,...patch};
    // Map symbols draw through the ceiling and can cover the people boarding at eye height.
    // Keep the operator's choices intact, including changes made by the underlying view.
    const s=this.terminalWalk?.active?{...wanted,routes:false,paths:false,labels:false,
      portLabels:false,routeLabels:false,status:false}:wanted;
    this.vertiports.setDisplay(s);
    this.flightLayer?.setDisplayOptions(s);
    this.entityScene?.setDisplayOptions('uam',{labels:s.labels,status:s.status});
    this.entityScene?.setLayerVisible('uam',s.all&&s.aircraft);
    this.viewer.scene.requestRender();
  }
  // How large the map draws its own names: vertiports and the route together,
  // so nothing on the infrastructure grows out of step with the rest of it.
  setLabelScale(scale) {return this.vertiports.setLabelScale(scale);}
  // The vertiport being edited stays on the map, drawn faint, so the preview of
  // what it is becoming is the only solid one.
  dimVertiport(id) {this.vertiportLayer.setSelected(id);this.vertiportLayer.setDimmed(id ? [id] : []);this.viewer.scene.requestRender();}
  // Terrain heights from the most detailed tiles; the ellipsoid when terrain is off or unavailable.
  // `failed` is what a sample that could not be measured comes back as: the
  // ellipsoid for a caller that has to have a number, null for one that can
  // tell "not measured" from "at sea level" and do better than guess zero.
  async groundHeights(points,{strict=false,failed=strict?null:0,signal}={}) {
    signal?.throwIfAborted();
    const C=this.C,provider=this.viewer.terrainProvider;
    // No terrain yet is unknown ground (null: never cached); terrain switched off is the ellipsoid.
    if(!provider || !provider.availability || typeof C.sampleTerrainMostDetailed!=='function')return strict?null:(this.terrainFlat || !this.terrain)?points.map(()=>0):null;
    // The environment and the route editor may ask for the same hundreds of
    // endpoints at startup. Share only pending raw samples, never the fallback
    // values or results from a previous terrain provider or completed read.
    if(!points.length)return [];
    this.pendingGround??=new WeakMap();
    let reads=this.pendingGround.get(provider);
    if(!reads){reads=new Map();this.pendingGround.set(provider,reads);}
    const group={keys:[],users:0}, positions=[], groups=new Set();
    const release=batch=>{
      for(const key of batch.keys)if(reads.get(key)?.batch===batch)reads.delete(key);
    };
    // Keep the caller's order and multiplicity. No coordinate quantisation:
    // a neighbouring point can be on a different side of a deck.
    let slots;
    try {
      slots=points.map(({longitude,latitude})=>{
        const key=longitude+','+latitude;
        let slot=reads.get(key);
        if(!slot){
          slot={batch:group,index:positions.length};
          positions.push(C.Cartographic.fromDegrees(longitude,latitude));
          group.keys.push(key);reads.set(key,slot);
        }
        groups.add(slot.batch);
        return slot;
      });
      if(positions.length){
        group.done=Promise.resolve(provider.samplePointHeights?provider.samplePointHeights(positions,()=>this.covers>0):
          C.sampleTerrainMostDetailed(provider.pointSampler??provider,positions))
          .then(samples=>{group.samples=samples;}).finally(()=>release(group));
      }
    }catch(error){release(group);throw error;}
    for(const batch of groups)batch.users++;
    let cancel;
    try {
      const complete=Promise.all(Array.from(groups,batch=>batch.done));
      if(signal){
        const abort=new Promise((_,reject)=>{
          cancel=()=>reject(signal.reason);
          if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true});
        });
        await Promise.race([complete,abort]);
      }else await complete;
      return slots.map(({batch,index})=>{
        const height=batch.samples[index]?.height;
        return Number.isFinite(height)?height:failed;
      });
    }finally{
      if(cancel)signal.removeEventListener('abort',cancel);
      // Cesium owns network cancellation. Detach an orphaned read immediately
      // so a late response cannot remove or serve a newer request.
      for(const batch of groups)if(--batch.users===0)release(batch);
    }
  }
  // Ground under a screen position as degrees and metres, or null off the globe.
  groundAt(screen) {
    const target=pickGround(this.viewer.camera,this.viewer.scene,screen,this.scratch);
    const carto=target?this.C.Cartographic.fromCartesian(target):null;
    return carto?{latitude:this.C.Math.toDegrees(carto.latitude),longitude:this.C.Math.toDegrees(carto.longitude),height:Number.isFinite(carto.height)?carto.height:0}:null;
  }
  // A press asks the GPU what lies under it. What is asked for the first time is left out of that picture, for its
  // program is still being linked (parallel_shader_compile.js). A mouse has asked long before, hovering. The first tap
  // of a finger found nothing there and was lost: it waits a few frames now, until there is an aircraft for it or nothing
  // is left out. The newest press is the one that counts.
  press(position,act='handleClick',since=null) {
    const {scene}=this.viewer,at={x:position.x,y:position.y},reach=UAM_PICK_RADIUS_PX*2+1,now=performance.now();
    this.waitingPress=null;
    // Under the loading card of a phone stands a picture of the view that was left (holdPicture). What is pressed on it is
    // not there any more: the aircraft that is being gone to was let go of by a second, impatient tap.
    if(this.heldPicture?.report)return;
    if(since===null&&act==='handleClick'&&this.pressedTwice(at))return;
    // Region plates are DOM hit targets. Do not render the city underneath
    // them just to discard the result or wait for its picking shaders.
    const ordinary=act==='handleClick'&&!this.cockpit?.active&&!this.orbitPress?.dragged&&
      !this.groundPick&&!this.routeEditor&&!this.vertiportEditor&&!this.demandEditor&&!this.scrap&&!this.flightPortPicker;
    const compiler=this.C.DrawCommand?.prototype.aerodtParallelCompile,gl=scene.context?._gl;
    if(compiler&&now-(since??now)<PRESS_WAITS_MS&&!this.groundPick&&!this.cockpit?.active&&!this.orbitPress?.dragged){
      const retry=()=>{this.waitingPress={at,act,since:since??now};scene.requestRender?.();};
      if(ordinary){
        if(this.pickWatchOverlay?.(clientPoint(this.viewer.canvas,at)))return;
        // Resolve the actual footprint once, including the existing near
        // aircraft probes and deck occlusion. A wider preliminary pick was
        // forcing a second readback even for a direct hit.
        const before=compiler.deferred(gl),hit=this.surfacePick(at);
        // While a shader is missing, empty pixels are inconclusive. Do not
        // probe every nearby aircraft again on each incomplete frame.
        if(compiler.deferred(gl)!==before&&!this.items.has(hit?.id))return retry();
        const picked=this.pickInteraction(at,pickThroughAirspace(scene,at,hit??null)??null)??null;
        if(compiler.deferred(gl)!==before&&!this.pickEntity(at,picked,true))return retry();
        return this.handleClick(at,picked);
      }
      const before=compiler.deferred(gl),found=scene.pick(at,reach,reach),left=compiler.deferred(gl)!==before;
      if(left&&!(this.items.has(found?.id)&&this.pickEntity(at)))return retry();
    }
    this[act](at);
  }
  // It is asked again after the frame, as the first time, and not within it: an error in what a press sets off would
  // stop the map. What was pressed before the page was left for a while is no longer meant.
  stepPress() {
    const waiting=this.waitingPress;
    if(waiting&&performance.now()-waiting.since>PRESS_WAITS_MS*3)this.waitingPress=null;
    else if(waiting)queueMicrotask(()=>{if(this.waitingPress===waiting)this.press(waiting.at,waiting.act,waiting.since);});
  }
  // The second press of a double click belongs to the first one, which took an aircraft. That has flown on since, and
  // the view is on its way to it: under the pointer there is something else by now. It counts from where the button
  // goes down again, however long it is held.
  pressedTwice({x,y}) {
    const first=this.tookAt;this.tookAt=null;
    if(!first||first.id!==this.selected||this.groundPick||this.orbitPress?.dragged)return false;
    const down=this.wentDownAt??this.motion.now();
    if(!(down-first.at<DOUBLE_PRESS_MS&&Math.hypot(x-first.x,y-first.y)<=UAM_PICK_RADIUS_PX))return false;
    this.select(first.id,{focus:true,asked:down});
    return true;
  }
  handleClick(position,resolved) {
    if(this.cockpit?.active)return;
    if(this.orbitPress?.dragged){this.orbitPress=null;return;}
    if(resolved===undefined&&this.pickWatchOverlay?.(clientPoint(this.viewer.canvas,position)))return;
    // Picking endpoints or a service area uses the same projected marker.
    // A single-flight pick leaves pan and zoom available between clicks.
    const portPick=this.flightPortPicker??this.scrap;
    if(portPick){
      if(this.vertiportLayer.visible===false)return;
      const hit=this.portAt(position,pickThroughAirspace(this.viewer.scene,position));
      if(hit){portPick.onToggle(hit.id);return;}
      // A route or a tile at the same pixel may own the pick.
      const {x,y}=position,r=10;
      const [id]=this.vertiportsInRectangle({left:x-r,right:x+r,top:y-r,bottom:y+r},portPick.records(),position);
      if(id!=null)portPick.onToggle(id);
      return;
    }
    if(this.groundPick){
      // Held for the tools: the click puts the preview back under the cursor
      // rather than placing it where the operator is not looking.
      if(this.groundPick.held){this.resumeGroundPick();this.groundPick?.onRelease?.();return;}
      const {resolve}=this.groundPick;this.groundPick=null;this.viewer.canvas.style.cursor='';
      const ground=this.groundAt(position);
      if(ground)this.cue('ui.place',{},position);
      resolve(ground);
      return;
    }
    if(this.routeEditor){
      const hit=this.routeLayer.pick(pickThroughAirspace(this.viewer.scene,position),position);
      if(hit)this.cue('ui.pick',{variant:'route'},position);
      this.routeEditor.onClick({hit,ground:hit?null:this.groundAt(position),screen:clientPoint(this.viewer.canvas,position)});
      return;
    }
    // A demand line is a thing on the map: clicking it cuts the pair or joins
    // it again, which is the same edit the list makes.
    if(this.demandEditor){
      const pair=this.pairLayer.pick(pickThroughAirspace(this.viewer.scene,position));
      if(pair){this.cue('ui.pick',{variant:'route'},position);this.demandEditor.onPair(pair);return;}
    }
    if(this.vertiportEditor){
      const hit=this.editedPortAt(position,pickThroughAirspace(this.viewer.scene,position));
      if(hit){this.cue('ui.pick',{variant:'vertiport'},position);this.vertiportEditor.onSelect({id:hit.id,screen:clientPoint(this.viewer.canvas,position)});return;}
    }
    // A planned aircraft is a thing on the map like any other: clicking it
    // says which flight it is and where it is in it.
    const picked=resolved===undefined?this.pickInteraction(position):resolved;
    const flight=this.flightLayer?.pick(picked);
    if(flight){this.cue('ui.pick',{variant:'aircraft'},position);this.onFlightPick(flight,{x:position.x,y:position.y});return;}
    const entity=this.pickEntity(position,picked??null,true);
    // Whoever walks on a deck presses its floor at every turn of the head.
    if(!entity&&this.onVertiportPick&&!this.routeEditor&&!this.demandEditor&&!this.vertiportEditor&&!this.onFoot?.()){
      const port=this.portAt(position,picked);
      if(port&&this.onVertiportPick){this.cue('ui.pick',{variant:'vertiport'},position);this.select(null);this.onVertiportPick(port.id);return;}
    }
    // A fresh pick is heard here and nowhere else: onSelect is also told on every live
    // snapshot while something stays selected.
    if(entity!==null&&entity!==undefined&&entity!==this.selected)this.cue('ui.pick',{variant:'aircraft'},position);
    this.tookAt=entity?{id:entity,x:position.x,y:position.y,at:this.motion.now()}:null;
    this.select(entity,{focus:true});
  }
  // The right button while a placement is armed: the preview stops at the
  // ground under the cursor and the tools are offered there.
  handleRightClick(position) {
    if(this.transitioning || this.entryActive)return;
    const pick=this.groundPick;
    if(pick?.onTools){
      const pose=this.groundAt(position);
      if(!pose)return;
      pick.held=true;pick.last=pose;
      pick.onTools(pose,clientPoint(this.viewer.canvas,position));
      return;
    }
    if(pick)return;
    // Nothing is being placed: the right button opens what the operator is
    // pointing at, so a saved vertiport is edited without arming anything first.
    if(this.vertiportEditor?.onContextMenu){
      const hit=this.editedPortAt(position,pickThroughAirspace(this.viewer.scene,position));
      if(hit){this.vertiportEditor.onContextMenu({id:hit.id,screen:clientPoint(this.viewer.canvas,position)});return;}
    }
    // Without recorded flights the entity picker owns the only hit test.
    const checkFlight=Boolean(this.flightLayer);
    const picked=checkFlight?this.pickInteraction(position):undefined;
    const flight=this.flightLayer?.pick(picked);
    if(flight){this.onFlightPick(flight,{x:position.x,y:position.y},{detailsOnly:true});return;}
    const id=this.pickEntity(position,picked,checkFlight) || ((this.tracking || this.approaching)?this.selected:null);
    if(!id || !this.items.has(id))return;
    // Inspection is independent of the selected camera anchor. Never call
    // select/focus here: re-picking a tracked target would toggle tracking off.
    this.detailId=id;this.refreshDetails({reopen:true});
  }
  refreshDetails(options) {
    if(this.detailId && !this.items.has(this.detailId))this.detailId=null;
    this.onSelect(this.items.get(this.detailId || this.selected)?.entity || null,options);
  }
  detailsTracked() {
    return Boolean((!this.detailId || this.detailId===this.selected) && (this.tracking || this.approaching));
  }
  focusDetail(track=false,options={}) {
    if(this.detailId && this.detailId!==this.selected)this.select(this.detailId);
    this.focus(track,this.motion.now(),options);
  }
  // The next click on the ground answers with its position instead of selecting;
  // null when cancelled or superseded. `onMove` hears the ground under the cursor
  // meanwhile, `onTools` a right click, and `onRelease` a click that ends a hold.
  pickGroundOnce({onMove=null,onTools=null,onRelease=null}={}) {
    this.cancelGroundPick();this.waitingPress=null;
    this.viewer.canvas.style.cursor='crosshair';
    return new Promise(resolve=>{this.groundPick={resolve,onMove,onTools,onRelease,held:false};this.pickMoveDirty=Boolean(this.hoverPointer);});
  }
  // The preview follows the cursor again after a hold.
  resumeGroundPick() {
    if(!this.groundPick?.held)return;
    this.groundPick.held=false;this.pickMoveDirty=Boolean(this.hoverPointer);
  }
  // Finish an armed placement at a position the operator chose in the tools
  // instead of with a click on the map.
  commitGroundPick(position) {
    if(!this.groundPick)return;
    const {resolve}=this.groundPick;this.groundPick=null;this.viewer.canvas.style.cursor='';
    resolve(position ?? null);
  }
  // Every frame while armed: the ground under a still cursor changes as tiles
  // arrive, so the pose is re-read and reported only when it differs.
  trackGroundPick() {
    const pick=this.groundPick;
    if(!pick?.onMove || pick.held || !this.hoverPointer)return;
    this.pickMoveDirty=false;
    const position=this.groundAt(this.hoverPointer),last=pick.last;
    if(!position || (last && last.latitude===position.latitude && last.longitude===position.longitude && last.height===position.height))return;
    pick.last=position;pick.onMove(position);
  }
  followVertiport(layout,name,pose) {this.vertiportLayer.follow(layout,name,pose);this.viewer.scene.requestRender();}
  moveVertiportPreview(pose) {this.vertiportLayer.moveFollow(pose);this.viewer.scene.requestRender();}
  cancelGroundPick() {
    if(!this.groundPick)return;
    const {resolve}=this.groundPick;this.groundPick=null;this.viewer.canvas.style.cursor='';resolve(null);
  }
  // The carrier is a movable deck resource. A different aircraft can pick up
  // the same unit on its next sortie, and it has no aircraft while parked.
  carrierPosition(record,unit,deckM) {
    const C=this.C,frame=record.layout?.frame;
    if(!frame||!Number.isFinite(frame.latitude)||!Number.isFinite(frame.longitude)
        ||unit?.position_m?.length!==2||!unit.position_m.every(Number.isFinite))return null;
    const id=unit.equipment, metres=111320, east=metres*Math.cos(C.Math.toRadians(frame.latitude));
    let rig,pose;
    for(const [item,carrier] of this.entityScene?.carriers??[]){
      if(item.entity.skid_carrier?.equipment!==id||!carrier.visible)continue;
      rig=carrier;pose=item.entity.skid_carrier;break;
    }
    const parked=this.scenarioPassengers?.parkedCarriers?.get(id);
    if(!rig&&unit.phase==='parked')rig=parked;
    const m=rig?.model?.show&&rig.matrix;
    if(m&&Math.hypot(m[12],m[13],m[14])>1e6){
      const point=new C.Cartesian3(m[12],m[13],m[14]);
      const geo=C.Cartographic.fromCartesian(point);
      return {point,rendered:true,phase:pose?.phase??'parked',heading_deg:pose?.heading_deg??unit.heading_deg,
        position_m:[(C.Math.toDegrees(geo.longitude)-frame.longitude)*east,(C.Math.toDegrees(geo.latitude)-frame.latitude)*metres]};
    }
    // From farther away the GLB can be outside its detail range. Use the
    // same aircraft observation and the robot's own offset, never its gate.
    const item=this.items?.get('scenario:'+unit.aircraft_id);
    const active=item?.entity?.skid_carrier;
    let [x,y]=unit.position_m;
    if(active?.equipment===id&&item.position){
      const geo=C.Cartographic.fromCartesian(item.position);
      if(geo){
        pose=active;
        x=(C.Math.toDegrees(geo.longitude)-frame.longitude)*east+pose.east_m;
        y=(C.Math.toDegrees(geo.latitude)-frame.latitude)*metres+pose.north_m;
      }
    }
    const height=this.vertiportLayer?.deckTop(record.id)??deckM??frame.altitude_m??0;
    return {position_m:[x,y],heading_deg:pose?.heading_deg??unit.heading_deg,phase:pose?.phase??unit.phase,pose,
      point:C.Cartesian3.fromDegrees(frame.longitude+x/east,frame.latitude+y/metres,height)};
  }
  followCarrier(target) {
    this.select(null);
    const {C,viewer}=this,camera=viewer.camera;
    const position=this.carrierPosition(target.record,target.unit,target.deckM);
    if(!position)return false;
    const track=this.carrierTarget={...target,arriving:true};
    const offset=new C.HeadingPitchRange(camera.heading,-.57,18);
    const centre=position.point;
    const prep=this.destinationPreparation?.start(centre);
    camera.flyToBoundingSphere(new C.BoundingSphere(centre,3),{
      duration:globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches?0:1.05,offset,
      complete:()=>{
        if(this.carrierTarget!==track)return;
        this.destinationPreparation?.arrive(prep);
        track.arriving=false;
        camera.lookAt(centre,offset);
        viewer.scene.requestRender();
      },
      cancel:()=>{if(this.carrierTarget===track){this.carrierTarget=null;this.destinationPreparation?.cancel();}}
    });
    return true;
  }
  stepCarrierCamera(now) {
    const track=this.carrierTarget;
    if(!track||track.arriving)return;
    const {C,viewer}=this,camera=viewer.camera;
    const pos=this.carrierPosition(track.record,track.unit,track.deckM);
    if(!pos){this.stopTracking();return;}
    // Retain the equipment if its aircraft switches detail level or the
    // passenger layer is hidden. Never overlay a second rig on a visible one.
    if(!pos.rendered){
      track.standIn??=new SkidCarrier(C,viewer.scene);
      track.standIn.update({phase:pos.phase,north_m:0,east_m:0,heading_deg:pos.heading_deg,
        grip:pos.pose?.grip??0,lift_m:pos.pose?.lift_m??0,travel_m:pos.pose?.travel_m??0},
        pos.point,null,1,null,'parked',now/1000);
    }else if(track.standIn){track.standIn.destroy();track.standIn=null;}
    const frame=C.Transforms.eastNorthUpToFixedFrame(pos.point);
    const offset=C.Cartesian3.clone(camera.position,this.scratch);
    const flat=Math.hypot(offset.x,offset.y),f=camera.frustum;
    const side=track.shift&&flat>.01&&f?.fovy?
      2*track.shift*C.Cartesian3.magnitude(offset)*Math.tan(f.fovy/2)*f.aspectRatio/flat:0;
    const aim=C.Matrix4.multiplyByPoint(frame,new C.Cartesian3(offset.y*side,-offset.x*side,.7),new C.Cartesian3());
    if(track.aim){
      const seconds=Math.max(0,(now-track.at)/1000);
      C.Cartesian3.lerp(track.aim,aim,1-Math.exp(-seconds/.09),aim);
    }
    track.at=now;track.aim=aim;
    // Keep the user's orbit and zoom, even when the robot turns or backs out.
    camera.lookAt(aim,offset);
  }
  // `pressed`: chosen by a press on it. From close by it fills the view already, and the camera stays where the operator
  // has put it. `screenX`, `screenY`: where on the map it comes to stand, in the middle of what is free if not said.
  flyToVertiport(frame,range=520,{screenX,screenY,instant=false,pressed=false}={}) {
    const C=this.C;
    if(this.buildingsEnabled && this.buildingProvider==='vworld_3d')
      this.offThreadFetch?.prepareIndex?.(frame.longitude,frame.latitude,
        this.vworld3d?.tileset?.aerodtTextureCodec??facadeTextureCodec(C,this.viewer.scene));
    const centre=C.Cartesian3.fromDegrees(frame.longitude,frame.latitude,frame.altitude_m ?? 0);
    const eye=this.viewer.camera.positionWC,far=eye?Math.hypot(eye.x-centre.x,eye.y-centre.y,eye.z-centre.z):NaN;
    // Pressed from close by, the view stays as it is, and with it whatever was pressed since: the window opens only when
    // the server has answered.
    if(pressed&&far<=PRESSED_PORT_STAYS_M){this.viewer.scene.requestRender?.();return;}
    // Whatever is selected now has been pressed after the vertiport, whose press has let go of everything.
    if(pressed&&this.selected)return;
    this.portFocusUntil=performance.now()+2500;
    const riding=instant?null:this.ridesWith();
    this.motion.cancel();this.stopTracking();this.select(null);
    if(!instant&&this.cutsTo(far)){
      this.queueWatchView(()=>this.flyToVertiport(frame,range,{screenX,screenY,instant:true}));
      return;
    }
    const heading=C.Math.toRadians(frame.heading_deg ?? 0),frustum=this.viewer.camera.frustum;
    let cameraCentre=centre;
    const free=screenX===undefined||screenY===undefined?this.freeMiddle?.()??[.5,.5]:[],x=screenX??free[0],y=screenY??free[1];
    if((x!==.5||y!==.5) && Number.isFinite(frustum?.fovy)){
      // The camera aims beside it: to its left for a place at the right, short of it on the ground for a place higher up.
      const half=2*range*Math.tan(frustum.fovy/2),aside=(x-.5)*half*frustum.aspectRatio,short=(.5-y)*half/Math.sin(PORT_LOOK_DOWN);
      cameraCentre=C.Matrix4.multiplyByPoint(C.Transforms.eastNorthUpToFixedFrame(centre),
        new C.Cartesian3(-aside*Math.cos(heading)-short*Math.sin(heading),aside*Math.sin(heading)-short*Math.cos(heading),0),new C.Cartesian3());
    }
    const go=()=>{
      if(!instant && Number.isFinite(far))this.cue('trn.fly',{duration:TRAVEL.seconds,distanceM:Math.abs(far-range)});
      if(this.entityScene)this.entityScene.modelsMoving=!instant;
      const token=this.destinationPreparation?.start(centre);
      this.viewer.camera.flyToBoundingSphere(new C.BoundingSphere(cameraCentre,120),{duration:instant?0:TRAVEL.seconds,easingFunction:C.EasingFunction?.CUBIC_IN_OUT,
        complete:()=>this.destinationPreparation?.arrive(token),
        cancel:()=>{if(this.destinationPreparation?.active?.token===token)this.destinationPreparation.cancel();},
        offset:new C.HeadingPitchRange(heading,-PORT_LOOK_DOWN,range)});
    };
    if(instant||!Number.isFinite(far)||!this.sendsAhead())go();
    else this.goWhenThere(this.poseAround(cameraCentre,heading,-PORT_LOOK_DOWN,range),go,riding);
  }
  // ---- multi-flight setup ------------------------------------------------
  showDemandPairs(pairs,options={}) {const count=this.pairLayer.show(pairs,options);this.viewer.scene.requestRender();return count;}
  // While a demand editor is set, a click on one of those lines answers to it.
  setDemandEditor(editor) {this.demandEditor=editor??null;}
  // The demand network and the route network are both lines between the same
  // decks, and read as each other. While the setup owns the map the route
  // network drops to background: still there for bearings, no longer read as
  // the thing being edited.
  setDemandFocus(active) {
    this.vertiports.hush(active);
  }
  setFlightEndpoints(pair) {this.vertiports.setEnds(pair);}
  // How far a place on the earth is from the nearest vertiport: {id, distance} in metres, or null.
  nearestVertiport(position) {return this.vertiports?.nearest(position)??null;}
  setFlightPortPicker(picker) {
    this.flightPortPicker=picker??null;
    this.viewer.canvas.style.cursor=picker||this.groundPick?'crosshair':'';
  }
  // Which of `records` the given screen rectangle encloses. Projection alone
  // would include the far side of the globe, so occlusion is tested too.
  vertiportsInRectangle(rect,records=[],nearest=null) {
    const C=this.C,v=this.viewer;
    const occluder=v.scene.mode===C.SceneMode.SCENE3D?new C.EllipsoidalOccluder(C.Ellipsoid.WGS84,v.camera.positionWC):null;
    const found=[];let closest=(rect.right-rect.left)/2;
    for(const record of records){
      const frame=record.layout?.frame ?? record;
      if(!Number.isFinite(frame?.longitude)||!Number.isFinite(frame?.latitude))continue;
      const world=C.Cartesian3.fromDegrees(frame.longitude,frame.latitude,frame.altitude_m??0);
      if(occluder&&!occluder.isPointVisible(world))continue;
      const screen=C.SceneTransforms.worldToWindowCoordinates(v.scene,world);
      if(!screen||!Number.isFinite(screen.x)||!Number.isFinite(screen.y))continue;
      if(screen.x<rect.left||screen.x>rect.right||screen.y<rect.top||screen.y>rect.bottom)continue;
      if(nearest){
        const distance=Math.hypot(screen.x-nearest.x,screen.y-nearest.y);
        if(distance<closest){closest=distance;found[0]=record.id;}
      }else found.push(record.id);
    }
    return found;
  }
  // A drag over the map that gathers what it encloses. The camera is held
  // still while the box is drawn - a drag would otherwise turn the globe - and
  // the vertiports inside are reported once, on release. A click that moved
  // too little to be a box is a single vertiport being taken in or out.
  beginScrap({records=()=>[],selected=()=>[],onScrap=()=>{},onToggle=()=>{}}={}) {
    this.cancelScrap();
    const v=this.viewer,canvas=v.canvas,controller=v.scene.screenSpaceCameraController;
    // The box is measured against the canvas, so it hangs on the canvas's own
    // parent: the outer container can carry a header or a border and the
    // rectangle would then be drawn a few pixels off the cursor.
    const box=document.createElement('div');box.className='map-scrap';box.hidden=true;
    (canvas.parentNode ?? v.container)?.append(box);
    const repaint=()=>{if(this.vertiportLayer?.highlightScope(selected()))v.scene.requestRender();};
    const state={box,records,onToggle:id=>{onToggle(id);repaint();},inputs:controller.enableInputs,start:null};
    repaint();
    controller.enableInputs=false;canvas.style.cursor='crosshair';
    const at=event=>{const bounds=canvas.getBoundingClientRect();return {x:event.clientX-bounds.left,y:event.clientY-bounds.top};};
    const rectOf=(a,b)=>({left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),right:Math.max(a.x,b.x),bottom:Math.max(a.y,b.y)});
    state.down=event=>{
      if(event.button!==0||state.start)return;
      state.pointer=event.pointerId;state.start=at(event);canvas.setPointerCapture?.(event.pointerId);
    };
    state.cancel=event=>{
      if(event&&event.pointerId!==state.pointer)return;
      const pointer=state.pointer;state.start=null;state.pointer=null;box.hidden=true;
      if(pointer!=null&&canvas.hasPointerCapture?.(pointer))canvas.releasePointerCapture(pointer);
    };
    state.move=event=>{
      if(!state.start||event.pointerId!==state.pointer)return;
      const rect=rectOf(state.start,at(event));
      box.hidden=false;box.style.left=`${rect.left}px`;box.style.top=`${rect.top}px`;
      box.style.width=`${rect.right-rect.left}px`;box.style.height=`${rect.bottom-rect.top}px`;
    };
    state.up=event=>{
      if(!state.start||event.pointerId!==state.pointer)return;
      const rect=rectOf(state.start,at(event));state.cancel();
      // Too small to be a box: the click handler treats it as one vertiport.
      if(rect.right-rect.left<5||rect.bottom-rect.top<5)return;
      onScrap(this.vertiportsInRectangle(rect,records()));repaint();
    };
    canvas.addEventListener('pointerdown',state.down);
    canvas.addEventListener('pointermove',state.move);
    canvas.addEventListener('pointerup',state.up);
    canvas.addEventListener('pointercancel',state.cancel);
    canvas.addEventListener('lostpointercapture',state.cancel);
    this.scrap=state;
    return true;
  }
  cancelScrap() {
    const state=this.scrap;
    if(!state)return false;
    this.scrap=null;
    const canvas=this.viewer.canvas;
    canvas.removeEventListener('pointerdown',state.down);
    canvas.removeEventListener('pointermove',state.move);
    canvas.removeEventListener('pointerup',state.up);
    canvas.removeEventListener('pointercancel',state.cancel);
    canvas.removeEventListener('lostpointercapture',state.cancel);
    state.cancel();
    if(this.vertiportLayer?.highlightScope([]))this.viewer.scene.requestRender();
    this.viewer.scene.screenSpaceCameraController.enableInputs=state.inputs!==false;
    canvas.style.cursor='';state.box.remove();
    return true;
  }
  destroy() {this.endWatchView();this.releasePicture(true);
    this.viewer.canvas?.removeEventListener?.('webglcontextlost',this.lostGraphics);
    this.onGraphicsLost=null;
    this.carrierTarget?.standIn?.destroy();
    this.carrierTarget=null;
    this.onEditorPointer?.(null);
    this.portRequests?.release();
    this.releaseGeometryWorkers?.();
    this.labelBuffers?.release();
    this.limitFocusUploads?.(false);
    this.globeTileRetention?.release();
    this.releasePhotoCity();
    this.airflow?.destroy();
    this.rotorWash?.destroy();
    this.fleetShadows?.destroy();
    this.cockpit?.destroy();
    this.cancelScrap();
    this.destinationPreparation?.cancel();this.terrainNotice(false);
    this.hybridBuildings?.destroy();
    this.displayResolution?.destroy();this.graphicsTime?.destroy();this.pointerDepth?.destroy();
    this.entryAbort?.abort();this.viewer.camera.cancelFlight();
    this.keyboard?.destroy();
    this.removeAnnotationTick?.();this.annotationClock?.destroy();
    this.removeImageryError?.();this.removeFrame?.();this.removeCameraChange?.();document.removeEventListener('visibilitychange',this.onVisibility);
    this.viewer.canvas.removeEventListener('contextmenu',this.onContextMenu);
    this.viewer.canvas.removeEventListener('wheel',this.onWheel);
    this.viewer.canvas.removeEventListener('pointerdown',this.onPointerDown);
    this.viewer.canvas.removeEventListener('pointermove',this.onCameraDrag);
    this.viewer.canvas.removeEventListener('pointerleave',this.onPointerLeave);
    window.removeEventListener('pointerup',this.onCameraDragEnd,true);
    window.removeEventListener('pointercancel',this.onCameraDragEnd,true);
    this.viewer.canvas.removeEventListener('lostpointercapture',this.onCameraDragEnd);
    window.removeEventListener('blur',this.onCameraDragEnd);
    this.terrainDisposed=true;this.terrainRevision++;clearTimeout(this.terrainRetryTimer);this.terrain?.destroy();this.cockpitEnvironment?.destroy();this.spaceScene?.destroy();this.world?.destroy();this.buildings.destroy();this.vworldBuildings?.destroy();this.vworld3d?.destroy();this.osmBuildingFocus?.destroy();this.trajectory.destroy();this.flightTrack?.destroy();this.scenarioPassengers?.destroy();this.pairLayer.clear();this.airspaceLayer?.destroy();this.flightLayer?.destroy();this.vertiports.destroy();this.entityScene.destroy();
    (this.viewer.cesiumWidget??this.viewer).aerodtPace?.release();
    this.viewer.destroy();
  }
}

// The layers of the world by the names this page and its parts call them by.
const WORLD_NAMES={cityLights:'streets',streetTraffic:'traffic',skyline:'skyline',infill:'infill',sceneAtmosphere:'air',exposure:'exposure',
  groundPlaces:'survey',groves:'groves',places:'places',riverBuses:'buses',vworldImagery:'photos',water:'water',placeLabels:'names'};
for(const [name,layer] of Object.entries(WORLD_NAMES))Object.defineProperty(LiveGlobe.prototype,name,{configurable:true,
  get(){return this.world?.[layer];},
  set(value){Object.defineProperty(this,name,{value,writable:true,configurable:true,enumerable:true});}});
