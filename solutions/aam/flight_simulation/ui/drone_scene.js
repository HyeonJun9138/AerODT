import {shedSnow} from '/visualization/snow_spray.js';
import {showSnow} from '/visualization/aircraft_snow.js';
import {CAMPUS_GROUND_COLOR, mountDroneCampus, runwayPoint} from '/visualization/drone_campus.js';
import {mountDroneField, northEast} from '/visualization/drone_field.js';
import {compileShadersInParallel, fillTableLater, prelinkEnvironment, prepareShadowTarget, prepareTranslucency, stageAirframe, stageReflections} from '/visualization/parallel_shader_compile.js';
import {compactShaderKeys, retainShaderPrograms} from '/visualization/shader_retention.js';
import {retainGlobeTiles} from '/visualization/globe_tile_retention.js';
import {fewerGroundPrograms} from '/visualization/ground_programs.js';
import {linkSkyBeside} from '/visualization/sky_program.js';
import {airIsWhole, holdUntil} from '/visualization/held_picture.js';
import {keepEnvironmentMapWorkInItsScene} from '/visualization/environment_map_queue.js';
import {FrameCadence} from '/visualization/frame_cadence.js';
import {releaseWidgetContext} from '/visualization/webgl_release.js';
import {CockpitCamera, easeMiddle, fixedPilotView, PilotHead, shiftLens, SEAT} from '/visualization/cockpit_camera.js';
import {cabinLightFunction, CabinLight} from '/visualization/cockpit_displays.js';
import {panelSurfaces, screenCorners, screenTransform} from '/visualization/cockpit_projection.js';
import {EmbeddedCockpit} from '../../integrated_operations/ui/cockpit/embedded_cockpit.js';
import {CockpitStick} from '/visualization/cockpit_stick.js';
import {CockpitThrottle} from '/visualization/cockpit_throttle.js';
import {fittedCockpit} from '../../../../platform/web/flight_instruments.js';
import {onboardAttitude} from './drone_controls.js';
import {DroneGround} from '/visualization/drone_sky.js';
import {GroundDetail, flatWaterLevel} from '/visualization/ground_detail.js';
import {DroneTrail} from '/visualization/drone_trail.js';
import {CAMERA_FOV_DEG, ChaseOrbit, GROUND_FOV_DEG, GROUND_FOV_MAX, GROUND_FOV_MIN, clampGroundFov, cornerReach, easedFov} from '/visualization/drone_view_angle.js';
import {outsideFit} from '/visualization/chase_follow.js';
import {Glass, overEased, overHeight} from '/visualization/watch_view.js';
import {onboardMount} from '/visualization/watch_lens.js';
import {AircraftShadow, SHADOW_MASK, castOnGround, contactGain, contactOnGround, contactShade, ellipseMask, maskFromGlb, prepareFlightShadow, shadowLight, softness} from '/visualization/drone_shadow.js';
import {Windsock} from '/visualization/drone_windsock.js';
import {RotorWash, sceneAir} from '/visualization/rotor_wash.js';
import {FlightAirflow} from '/visualization/flight_airflow.js';
import {sightAnalysis} from '/visualization/drone_sight.js';
import {waitForInitialView} from '/visualization/initial_view.js';
import {steadyCredits} from '/visualization/steady_credits.js';
import {SurroundPreload} from '/visualization/surround_preload.js';
import {budgetTileProcessing} from '/visualization/tile_processing_budget.js';
import {installOutlineStarts} from '/visualization/clip_tileset.js';
import {installClippingMemos} from '/visualization/clipping_memo.js';
import {installNearRegions} from '/visualization/clip_regions_near.js';
import {installGridPick} from '/visualization/terrain_grid_pick.js';
import {MapRequestGate} from '/visualization/map_request_gate.js';
import {configureTileLoadSlice, warmTerrainQueue} from '/visualization/terrain_layer.js';
import {detailFor, settleGrade} from '/visualization/detail_grades.js';
import {HANDHELD, handheld} from '/visualization/memory_class.js';
import {shareGeometryWorkers} from '/visualization/geometry_workers.js';
import {DisplayResolution} from '/visualization/display_resolution.js';
import {ViewPace} from '/visualization/view_pace.js';
import {calmResize} from '/visualization/frame_pace.js';
import {spareCovered} from '/visualization/covered_pictures.js';
import {firstCornerSpeaks} from '/visualization/first_corner.js';
import {TerrainDetail} from '/visualization/terrain_detail.js';
import {DroneBuildings} from './drone_buildings.js';
import {DronePropellers, PracticePropellers} from './drone_propellers.js';
import {RotorObservationPose} from '/visualization/rotor_observation_pose.js';
import {aircraftWeatherUniforms, withAircraftFinish} from '/visualization/aircraft_finish.js';
import {airframeUniforms,applyPanelState,bindPaneView,kp2FinishFunction,kp2cFinishFunction,overheadVertexShader,poseHands} from '/visualization/kp2_optics.js';
import {WindscreenWiper} from '/visualization/airframe_lighting.js';
import {entityRotorExposure, rotorExposure, rotorExposureFunction, rotorShutterFunction, WIDE_EXPOSURE_UNIFORM, WIDE_ROTOR_CHANNELS,
  wideRotorExposureShader} from '/visualization/rotor_spin.js';
import {linkOffsets} from '/visualization/rotor_linkage.js';
import {GearPose, alongNose} from '/visualization/gear_pose.js';
import {HandFlownSurfaces} from '/visualization/hand_flown_surfaces.js';
import {DECK_CONTACT_CLEARANCE_M} from '/visualization/vertiport_layer.js';
import {SiteVertiports, deckDisc} from './site_vertiports.js';
import {alongRadius} from '/visualization/flight_exposure.js';
import {PATH_WIDTH, STAGE_COLORS, flightStages} from '/visualization/flight_stages.js';
import {GateScene, gateCamera} from './vdt_gate_scene.js';
import {OwnAircraftEffects} from './own_aircraft_effects.js';
import {sharedPose} from './peer_aircraft.js';
import {lookThroughGlass, seatGlassShader, seatGlassUniforms, withSeatGlass} from './seat_glass.js';

// Cesium gives the aircraft one material shader in both exterior and pilot views.
const KP2A_SHADER = `${cabinLightFunction}
${kp2FinishFunction}
${rotorExposureFunction}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    if(fsInput.attributes.texCoord_1.x<0.)applyKp2Finish(fsInput,material,u_cabinLight);
    else{
        applyCabinLight(fsInput, material, u_cabinLight);
        applyRotorExposure(fsInput, material);
    }
}`;

// A practice multirotor whose exterior parks a sweep on every rotor (the VoloCity's eighteen): each rotor is drawn
// from its own reported speed with the shared rig's shutter, at the exposure its sweeps were drawn for, on its own
// channel of the wide set. Without the record, keep solid blades and the exterior finish:
// the small-drone shaft shader would read this exterior's blade tags as its own sweeps and hide them.
function sweepOptics(C, optics, scene) {
  if (!optics?.sweeps?.length || !(optics.blades > 0)) return undefined;
  return {bladeCount: optics.blades, shader: withSeatGlass(withAircraftFinish(wideRotorExposureShader)),
    airframeUniforms: {...seatGlassUniforms(C), ...aircraftWeatherUniforms(C, scene)},
    exposure: (speed, blades) => rotorExposure(speed, blades, optics.shutter_s),
    wide: {uniform: WIDE_EXPOSURE_UNIFORM, channels: WIDE_ROTOR_CHANNELS}};
}

// With the city round a room its view ends where the air does, as on the operations map, and not at the first ridge.
const CITY_FAR_M = 400000.;
// Secondary camera pictures per second at normal speed, budget permitting.
const MONITOR_FPS = 25;
// How long the loading screen waits for what is not in yet before the studio is shown anyway. It
// used to wait 2 s, and only for the ground of the first picture: the studio opened with the
// buildings and everything round the pilot still to come (measured 2026-11-22: 12.8 s more of
// ground and buildings arriving in view, 17 MiB of buildings in at the start and 193 at the end).
// A minute was too long to sit through when what was waited for did not fit (see SURROUND_FULL).
const ENTRY_WAIT_MS = 30000;
// Buildings that land are finished this much a frame behind the loading screen, where nobody is
// watching the frames (in flight: tile_processing_budget.js's 3 ms).
const LOADING_TILE_BUDGET_MS = 14;
// How long the city of a view just chosen waits for the ground it stands on.
const GROUND_FIRST_MS = 4000;
const WHOLE_WAIT_MS = 8000;  // the longest wait for all parts of an aircraft: then it is shown as far as it can draw
const FIELD_HEIGHT_TOLERANCE_M = .4;
const TERRAIN_SHADOW_LIFT_M = .065, FLAT_SHADOW_LIFT_M = .029;
// The ground under the shadow is taken as a plane: its slope is measured over this many metres, again
// whenever the shadow has moved this far, and no steeper than this (a bank's edge is not a slope).
const SHADOW_SLOPE_ARM_M = 1.5, SHADOW_SLOPE_STEP_M = .75, SHADOW_SLOPE_MOST = .6;
// How often the naked-eye view looks along the line of sight for ground and buildings in the way.
const SIGHT_RAY_MS = 400;
// A site that starts on a deck (VehicleTwin): past a deck's edge the surface heights are flown above goes from the
// deck's top to the ground over this many metres, and a ground height read from the map is kept this long.
const DECK_RAMP_M = 150, SURFACE_KEEP_MS = 1500, SURFACE_CELL_M = 6;
// The ground is read at the corners of SURFACE_CELL_M squares and taken between them in proportion. It was one
// height for a whole square, so an aircraft flown above it rose or fell at once at every edge it crossed: at 59 m/s
// about ten times a second, and its trail drew stairs (2026-12-03 user report). A corner read again that the map
// now draws higher or lower (finer ground arrived) is gone over to in this many milliseconds, not jumped to.
const SURFACE_BLEND_MS = 600, SURFACE_CORNERS_KEPT = 4000;
// Near the flight's own ground the aircraft is put onto the surface under it (aircraftLiftAt): over a band this
// deep (half the difference, within these), and past a deck's edge over this many metres.
const LANDING_BAND_M = [3, 20], LANDING_EDGE_M = 12;
// How finely this page draws, and what it keeps of ground and buildings, is the row of the one table the operations map
// draws by (detail_grades.js; `detailRow` below). Two rigs have no display that is graded and no choice of quality: a camera
// whose pictures are measured, and the flat exercise ground. Errors in pixels of their ground and their buildings.
const MEASURED = Object.freeze({ground: 1.5, buildings: 5}), PLAIN = Object.freeze({ground: 4, buildings: 12});
// A phone or tablet does not look round beforehand at angles it is not showing: its browser closes a page that keeps
// too much (2026-12-16, visualization/memory_class.js).
const HAND = handheld();
// The pose of a view that only goes with the aircraft (adaptDisplay): nothing in it moves.
const FOLLOWING = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0]);
// The look round stops when the pilot's view holds this share of what it may keep, of buildings or
// of ground. Loading on past that only pushes out what is already in: in a 2560 x 1440 window the
// circle at 60 degrees did not fit, the cache sat at its limit, and the loading screen stayed up the
// whole minute it was allowed (33 s at 1920 x 1080; 2026-11-22 user report).
const SURROUND_FULL = .85;
// A computer short of memory looks round at the angle in use only.
const ROOMY = !HAND && (globalThis.navigator?.deviceMemory ?? 8) >= 8;
// Besides the row of looks a little below level: one up (hills and towers when the pilot looks up at
// the aircraft) and one down (the ground at their feet), which a narrow picture leaves out.
const SURROUND_ROWS_DEG = [16, -36];
// Angles the pilot may choose, every ten degrees. The look round goes round at the one in use first,
// which is all the loading screen waits for; then at these, nearest first, behind the flight. A wider
// picture draws the ground from coarser tiles, whose photographs a narrower look passes over, and a
// narrower one wants finer ground and buildings (surround_preload.js).
const SURROUND_ANGLES_DEG = Array.from({length: Math.floor((GROUND_FOV_MAX - GROUND_FOV_MIN) / 10) + 1}, (_, k) => GROUND_FOV_MIN + 10 * k);
// Where the ground round the field is sampled for the level of water beside it, and how often it is
// tried while the ground further off is still arriving.
const WATER_RINGS_M = [150, 300, 500, 750], WATER_BEARINGS = 12, WATER_TRIES = 8, WATER_EVERY_MS = 1500;

// Whether all the ground a picture draws is in. The globe's own `tilesLoaded` also waits for what it
// loads ahead of need (the coarser tiles above the ones drawn), and one of those that the provider
// never sends (a tile past the edge of the packaged ground: 404) keeps it false for ever. With that
// as the test, the look round never finished a direction and the loading screen sat out its whole
// minute (2026-11-22). What is drawn, and what is wanted to draw it finer, are the globe's first two
// queues (Cesium 1.143, not part of its documented surface: without them, its own answer).
//
// A tile in those queues that the provider has nothing for is not coming either. The camera on a
// drone standing on its pad is a hand's width off the ground and asks for ground twelve levels finer
// than there is (a level 26 tile, failed, in the queue for good): the loading screen waited its
// minute out for it. Such a tile is made up from its parent if at all, and brings nothing new.
const TERRAIN_FAILED = 0;   // Cesium's TerrainState.FAILED
export function groundIn(globe) {
  const surface = globe?._surface, drawn = surface?._tileLoadQueueHigh, finer = surface?._tileLoadQueueMedium;
  if (!Array.isArray(drawn) || !Array.isArray(finer)) return globe?.tilesLoaded === true;
  const coming = tile => tile?.data?.terrainState !== TERRAIN_FAILED;
  return !drawn.some(coming) && !finer.some(coming);
}

export function readyForPad({aircraft,ground,deck,features}) {
  return Boolean(aircraft && ground && deck && features);
}

// Count render prerequisites after the environment has loaded. A ground
// observer also needs the initial sweep. Streamed detail may settle last.
export function fieldProgress({aircraft, ground, deck, features, feed, picture, round, surround = 0, detail}) {
  const site = Boolean(ground && deck && features && feed);
  const map = Boolean(picture && round);
  const parts = detail ? [detail.facilities, detail.firstBuildings || detail.buildings,
    detail.buildings, detail.terrain, picture] : [picture];
  const ready = [true, aircraft, ground, deck && features && feed, ...parts].filter(Boolean).length;
  const sweep = round ? 1 : Math.max(0, Math.min(1, surround || 0));
  const pending = detail && !detail.facilities ? 'facilities' : detail && !detail.buildings ? 'buildings'
    : !picture ? 'terrain' : !round ? 'surround' : null;
  return {aircraft, site, map, pending, share: (ready + sweep) / (5 + parts.length)};
}

export class DroneScene {
  constructor(C, {map, feed, credits, feedCredits, site, reducedMotion, onBuildings, onCabin, onSeat,
    vdt = false, annotations = true, fullResolutionFeed = false, language = 'ko', framePace = null, placeNames = false}) {
    this.C = C;
    this.framePace = framePace;
    this.annotations = annotations;
    this.fullResolutionFeed = fullResolutionFeed;
    this.vdt = vdt;
    this.onCabin = onCabin;
    this.onSeat = onSeat;
    this.fieldSite = site;
    this.site = site;
    this.reducedMotion = reducedMotion;
    // A terrain field stands on the AeroDT ground; its local frame is moved onto that ground
    // once the terrain's height at the origin is known (anchor).
    this.terrain = site.ground === 'terrain';
    this.city = this.terrain && !fullResolutionFeed;
    // The public flying fields also have terrain beyond the local exercise.
    // Leave the VDT deck datum, runway contact and capture rigs alone.
    this.flyingField = this.city && !vdt && !site.deck && !site.runway;
    this.rides = this.terrain && !site.deck && (Boolean(site.terrain) || this.flyingField);
    this.groundDetails = [];
    this.groundHeight = site.origin.height_m;
    // A site that starts on a vertiport's deck stands its frame on the deck's top: the deck's design height over
    // the ground until the deck is drawn, then where it was drawn (deckPlaced).
    this.deckLift = site.deck?.height_m ?? 0;
    this.decks = site.deck ? [[site.deck.vertiport, null], [site.deck.destination, null]]
      .map(([id]) => ({id, top: null, ...deckDisc(site, id)})).filter(deck => Number.isFinite(deck.radius)) : null;
    // What an aircraft and every shadow meet: those, and the decks of the other vertiports as they come to stand. Those say
    // nothing about the level the flight is drawn on (`decks` does).
    this.landings = this.decks ? [...this.decks] : null;
    this.surfaceCache = new Map();
    this.frameHeight = this.groundHeight + this.deckLift;
    this.fieldOrigin = C.Cartographic.fromDegrees(site.origin.longitude, site.origin.latitude);
    this.origin = C.Cartesian3.fromDegrees(site.origin.longitude, site.origin.latitude, this.frameHeight);
    this.frame = C.Transforms.eastNorthUpToFixedFrame(this.origin);
    // How far above the flat frame a height of zero is drawn at a place: the flight's own level ground on a deck site
    // (deckDatum), the arrival pad's datum along a Seoul route. A place in the frame is drawn that much higher (toWorld).
    this.liftAt = (north, east) => {
      if (this.decks) return this.deckDatum(north, east);
      let up = 0;
      const pad = this.arrivalDatum;
      if (pad) {
        const along = Math.max(0, Math.min(1, (north * pad.north + east * pad.east) / pad.lengthSquared));
        up += pad.offset * along * along * (3 - 2 * along);
      }
      return up;
    };
    this.flatWorld = (north, east, up) => C.Matrix4.multiplyByPoint(this.frame, new C.Cartesian3(east, north, up), new C.Cartesian3());
    this.toWorld = (north, east, up) => this.flatWorld(north, east, up + this.liftAt(north, east));
    // Two scenes on one page: the light worked out for one's buildings and aircraft must not be run in
    // the other (environment_map_queue.js).
    keepEnvironmentMapWorkInItsScene(C);
    // The same three savings as on the map: a tile looks only at the cut-outs near it, their picture is drawn
    // from each region's own outlines, and the height of the ground is read from the triangles under a place.
    installClippingMemos(C); installNearRegions(C); installOutlineStarts(C); installGridPick(C);
    // Buildings that arrive are finished a few milliseconds' worth a frame, not all in the frame they
    // land in (tile_processing_budget.js): the look round and a moving camera bring them in batches.
    budgetTileProcessing(C);
    this.map = this.createViewer(map, credits, false);
    try {
      this.feed = this.createViewer(feed, feedCredits, true);
    } catch (error) {
      releaseWidgetContext(this.map);
      throw error;
    }
    // Behind the loading screen only some pictures are drawn in full: the screen in front keeps moving evenly.
    for (const viewer of [this.map, this.feed]) spareCovered(viewer.scene, () => this.preparing && this.displays?.[0]?.result?.status !== 'sampling');
    if (this.city) {
      this.displays = [this.map, this.feed].map(viewer => new DisplayResolution(viewer));
      this.viewPace = new ViewPace(this.map, this.displays[0], {handheld: HAND});
      // The flight room draws its two views itself and asked each for its size on every frame (a page layout each).
      for (const viewer of [this.map, this.feed]) calmResize(viewer);
      const compiler=compileShadersInParallel(C);
      this.lightingLinks = [this.map, this.feed].map(({scene}) => {
        const releaseGeometry=shareGeometryWorkers(C,scene,undefined,HAND?2:undefined);
        prepareTranslucency(C,scene);
        // As on the operations map (globe.js): a program once made stays, the next one of the sky is linked beside the frame,
        // and ground whose program is not linked yet goes on showing what stood there.
        prepareShadowTarget(C,scene);
        compactShaderKeys(C,scene);
        retainShaderPrograms(scene,HAND?{limit:HANDHELD.retainedPrograms}:undefined);
        linkSkyBeside(C,scene);
        fewerGroundPrograms(C,scene.globe);
        const tiles=retainGlobeTiles(scene,compiler);
        const stop=scene.postRender.addEventListener(()=>compiler?.sweep(scene.context?._gl));
        // What is made ready behind the loading screen leaves processors to the picture that moves on it.
        const room=scene.preUpdate.addEventListener(()=>compiler?.cover(scene.context?._gl,this.preparing));
        const release=prelinkEnvironment(C,scene);
        fillTableLater(C,scene,release);
        if(scene===this.map.scene)this.probeLoading=release?.pending;
        return ()=>{stop();room();release?.();tiles?.release();releaseGeometry();};
      });
      this.lightingLinks.push(this.map.scene.primitives.primitiveAdded.addEventListener(primitive=>{
        if (this.drone && primitive.id===this.drone && primitive instanceof C.Model) this.stageAircraft(primitive);
      }));
    }
    this.campuses = this.terrain ? [
      mountDroneField(C, this.map, site, {labels: annotations}),
      mountDroneField(C, this.feed, site, {labels: false}),
    ] : [
      mountDroneCampus(C, this.map, site, this.toWorld, {labels: annotations}),
      mountDroneCampus(C, this.feed, site, this.toWorld, {labels: false}),
    ];
    const {city} = this.detailRow;
    this.buildings = [this.map, this.feed].map((viewer, i) =>
      new DroneBuildings(C, viewer, this.campuses[i], site, status => onBuildings(i, status),
        // A handheld page keeps the one level a picture wants.
        {city: this.city, cacheMiB: i ? city.memoryBesideMB : city.memoryMB, everyLevel: i === 0 && !HAND,
          screenSpaceError: (i && fullResolutionFeed ? MEASURED : PLAIN).buildings}));
    // The buildings are raised to the ground once it is known which ground that is (drone_buildings.js).
    for (const layer of this.buildings) layer.ground = () => this.environment;
    // The city goes with the eye, and with the aircraft where a view follows it from outside (drone_buildings.js).
    this.buildings.forEach((layer, i) => {
      layer.focus = () => this.dronePosition;
      layer.place = this.flyingField;
      layer.outside = () => !i && (this.view === 'chase' || this.view === 'top');
      layer.standing = () => !i && this.view === 'ground';
    });
    // The pilot stands still: what is round them is loaded before they turn to it (surround_preload.js).
    // Grain on the ground near each camera, where the aerial photograph is a smear (ground_detail.js). A room with the
    // city round it has the ground and the water of the operations map instead (world_layers.js).
    this.detail = this.city ? [] : [this.map, this.feed].map(viewer => new GroundDetail(C, viewer, () => this.frame,
      {level: () => this.terrain ? this.groundHeight : null, still: reducedMotion}));
    this.waterTries = 0;
    this.waterAt = 0;
    this.surroundGround = true;
    this.surround = new SurroundPreload({
      look: (heading, pitch, fov) => this.surroundLook(heading, pitch, fov),
      loaded: () => this.surroundGround && this.buildings[0].settled,
      rest: () => this.surroundRest(),
      full: () => this.surroundFull(),
      rowsDeg: SURROUND_ROWS_DEG,
      // Waited for: the wide round, the fine one and the rows, all at the angle in use. (With the
      // wide round alone a turn still fetched ground in 10 of 460 frames.)
      essentialRounds: 2 + SURROUND_ROWS_DEG.length,
    });
    this.markers = [];
    this.trail = new DroneTrail(C, this.map.scene);
    // The aircraft's shadow in both pictures: its own outline, carried along the light to the ground
    // (drone_shadow.js). It was one ellipse for every aircraft, a fixed way off whatever the sun.
    this.shadows = [this.map, this.feed].map(viewer => new AircraftShadow(C, viewer));
    this.shadowMasks = new Map();
    this.shadowGround = {east: 0, north: 0, z: 0, slopeEast: 0, slopeNorth: 0, slopeAt: null};
    this.shadowBody = new C.Matrix3();
    this.shadowLocal = C.Matrix4.clone(C.Matrix4.IDENTITY);
    this.shadowMatrix = new C.Matrix4();
    this.shadowShown = false;
    this.wind = {from_deg: site.wind?.from_deg ?? 0, speed_mps: 0};
    this.wash = new RotorWash(C, this.map.scene);
    this.effects = new OwnAircraftEffects(this);
    const sock = site.field?.windsock;
    this.windsocks = sock ? [this.map, this.feed].map(viewer => {
      const [north_m, east_m] = northEast(sock.at, [site.origin.latitude, site.origin.longitude]);
      return new Windsock(C, viewer, (north, east, up) => this.toWorld(north, east, up),
        {north_m, east_m, ground: () => this.groundDrop(viewer, north_m, east_m)});
    }) : [];
    this.sight = null;
    this.sky = new DroneGround(C, [this.map, this.feed], {city: this.city, still: reducedMotion, field: site.field ?? {}, handheld: HAND, page: index => this.worldPage(index)});
    this.setLook(this.sky.look);
    // The display was measured anew, or is found too slow for what it draws: its sky and its layers follow, as on the map.
    if (this.displays) this.displays[0].onChange = () => {if (!this.choosing) this.setLook(this.look);};
    if (this.city) this.sky.atmospheres.forEach((air, index) => {air.beforeWhole = () => this.dissolveAir(index);});
    this.airflow = new FlightAirflow(C, this.map.scene, HAND);
    // Follow the final chase or sensor camera, not the previous aircraft
    // report. Also runs when the sky changes while the aircraft is parked.
    if (this.city) this.sky.atmospheres.forEach((air, index) => {
      this.lightingLinks.push(air.scene.preUpdate.addEventListener(() => {
        this.sky.worlds[index].update(performance.now(), this.worldView(index));
        air.apronLighting?.update(this.vertiports?.layers[index]?.lights, air.scene.camera.positionWC,
          air.active ? (air.shown ?? air.parameters)?.tones.daylight ?? 1 : 1);
        this.effects.light(air, index, performance.now());
        (index ? this.peers?.onboard : this.peers)?.light(air, performance.now());
      }));
    });
    this.view = 'ground';
    this.pilotViewParked = false;
    // The pilot's view is the wide one; it is the first picture, so there is nothing to ease from.
    this.groundFov = GROUND_FOV_DEG;
    this.pilotFov = SEAT.fov;
    if (vdt) {
      this.pilotMatrix = new C.Matrix4();
      this.pilotRotation = new C.Matrix3();
    }
    this.fovDeg = this.groundFov;
    this.fovAt = null;
    this.map.camera.frustum.fov = C.Math.toRadians(this.fovDeg);
    this.renderedAt = null;
    this.feedAt = null;
    this.monitor = new FrameCadence(MONITOR_FPS);
    // While the flight's reports are late no new tile is asked for (map_request_gate.js).
    this.mapGate = new MapRequestGate(C.RequestScheduler);
    this.previewDrawMs = 0;
    this.closed = false;
    // A vertiport stands on the photograph the operations map has there. A field says itself which one its ground was made on.
    this.environment = this.sky.open(site.origin, {terrain: this.terrain, photo: site.ground_photo ?? (site.deck ? 'vworld' : 'world'), place: site.id}).then(height => {
      if (this.terrain && Number.isFinite(height) && !this.closed) this.anchor(height);
    });
    if (placeNames) void this.sky.worlds[0].names?.setEnabled(true);
    // The decks the flight uses and every other vertiport of the region (site_vertiports.js), stood on the ground once it
    // is in. Round a drone's place in the city they are part of the city.
    const scenery = !site.vertiports?.length && this.flyingField;
    this.vertiports = site.vertiports?.length || scenery ? new SiteVertiports(C, [this.map, this.feed], site, {language, scenery,
      buildings: this.buildings, ready: this.environment, onDeck: (id, top, record) => this.deckPlaced(id, top, record)}) : null;
    this.vertiports?.setDetail(this.detailRow.decks, this.detailRow.picture);
    this.marks = {};
  }

  // Stand the field's local frame on the ground the map draws at the origin.
  anchor(height) {
    const C = this.C, {longitude, latitude} = this.site.origin;
    this.groundHeight = height;
    this.frameHeight = this.deckTop ?? height + this.deckLift;
    this.surfaceCache.clear();
    this.origin = C.Cartesian3.fromDegrees(longitude, latitude, this.frameHeight);
    this.frame = C.Transforms.eastNorthUpToFixedFrame(this.origin);
    this.trail?.clear();
    this.resetSight();
    if (this.scenario) this.setScenario(this.scenario, this.scenarioIndex);
    this.lookRound();
    this.waterTries = 0;
  }

  // A deck the flight uses was drawn with its top at `top` (metres above the ellipsoid). The origin's deck is what
  // the frame stands on; the destination's is where a landing there comes to rest. Every other deck (`record`) is only
  // something to fly over and to throw a shadow on.
  deckPlaced(id, slab, record) {
    // Match the operations view's contact plane. The painted near and far
    // caps are 28 and 30 mm above the structural slab. Only the rendered
    // datum changes here. The solver's altitude and gear load are untouched.
    const top = slab + DECK_CONTACT_CLEARANCE_M;
    const deck = this.decks?.find(item => item.id === id);
    if (!deck && this.decks && !this.closed) this.otherDeckPlaced(id, top, record);
    if (!deck || this.closed || Math.abs((deck.top ?? Infinity) - top) < .02) return;
    deck.top = top;
    this.surfaceCache.clear();
    if (id === this.site.deck.vertiport) {this.deckTop = top; this.anchor(this.groundHeight);}
    else if (this.scenario) this.setScenario(this.scenario, this.scenarioIndex);
  }

  otherDeckPlaced(id, top, record) {
    const C = this.C, {frame, platform} = record?.layout ?? {};
    if (!frame || !platform) return;
    const at = C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(this.frame, new C.Matrix4()),
      C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, top), new C.Cartesian3());
    const [east = 0, north = 0] = platform.outline_center_m ?? [0, 0];
    const radius = platform.outline_radius_m ?? Math.hypot(...(platform.size_m ?? [60, 60])) / 2;
    const disc = {id, top, north: at.y + north, east: at.x + east, radius}, index = this.landings.findIndex(item => item.id === id);
    if (index < 0) this.landings.push(disc); else this.landings[index] = disc;
  }

  // The height (metres above the ellipsoid) of what is under a place of the frame: a deck's top over a deck, the
  // ground the map draws elsewhere. `eased` runs the one into the other past a deck's edge (what heights are flown
  // above); without it the edge is the edge (what a shadow falls on).
  surfaceHeight(north, east, eased, planeHeight) {
    const now = performance.now(), row = north / SURFACE_CELL_M, col = east / SURFACE_CELL_M;
    const r0 = Math.floor(row), c0 = Math.floor(col), fr = row - r0, fc = col - c0;
    let height = 0, plane = 0;
    for (let k = 0; k < 4; k++) {
      const dr = k >> 1, dc = k & 1, share = (dr ? fr : 1 - fr) * (dc ? fc : 1 - fc);
      if (share === 0 && k) continue;
      const corner = this.surfaceCorner(r0 + dr, c0 + dc, now);
      const blend = Math.min(1, (now - corner.at) / SURFACE_BLEND_MS);
      height += share * (corner.from + (corner.height - corner.from) * blend * blend * (3 - 2 * blend));
      plane += share * corner.plane;
    }
    if (planeHeight) planeHeight.value = plane;
    for (const deck of this.landings ?? this.decks) {
      const top = deck.top ?? (deck.id === this.site.deck.vertiport ? this.frameHeight : null);
      if (top === null) continue;
      const beyond = Math.hypot(north - deck.north, east - deck.east) - deck.radius;
      // `eased` true runs over DECK_RAMP_M, a number over that many metres.
      const ramp = eased === true ? DECK_RAMP_M : Number(eased) || 0;
      let on = beyond <= 0 ? 1 : ramp > 0 ? 1 - Math.min(1, beyond / ramp) : 0;
      on = on * on * (3 - 2 * on);
      height += on * (top - height);
    }
    return height;
  }

  // The ground at one corner of the squares: {at, from, height, plane}, read from the map again after SURFACE_KEEP_MS.
  // `from` is what it was before that (eased over to `height`); `plane` is where the frame's flat plane is there.
  surfaceCorner(row, col, now) {
    const key = row + ',' + col, cache = this.surfaceCache;
    const corner = cache.get(key);
    if (corner && now - corner.at <= SURFACE_KEEP_MS) return corner;
    const C = this.C;
    const flat = C.Matrix4.multiplyByPoint(this.frame, new C.Cartesian3(col * SURFACE_CELL_M, row * SURFACE_CELL_M, 0), new C.Cartesian3());
    const where = C.Cartographic.fromCartesian(flat);
    const found = this.map?.scene.globe.getHeight(where);
    const plane = where?.height ?? this.frameHeight;
    // Where no ground is drawn yet it is taken to lie as far under the frame as it does at the origin.
    const height = Number.isFinite(found) ? found : plane - (this.frameHeight - this.groundHeight);
    let from = height;
    if (corner) {
      const blend = Math.min(1, (now - corner.at) / SURFACE_BLEND_MS);
      from = corner.from + (corner.height - corner.from) * blend * blend * (3 - 2 * blend);
      cache.delete(key);
    }
    // The longest unread go first, a few hundred at a time (all at once put the ground under the aircraft back to
    // what the map drew then, a step of its own).
    if (cache.size >= SURFACE_CORNERS_KEPT) {
      let drop = SURFACE_CORNERS_KEPT >> 3;
      for (const old of cache.keys()) {if (drop-- <= 0) break; cache.delete(old);}
    }
    const fresh = {at: now, from, height, plane};
    cache.set(key, fresh);
    return fresh;
  }

  // Heights on a deck site are above a level ground at the top of the deck the flight left: the ground the flight
  // itself flies over (seoul_site.py). They were drawn above the surface under the aircraft, so in level flight off
  // the Jamsil deck it sank by the deck's height, 46 m over 150 m (2026-12-03 user report). The level is kept round
  // the earth's curve (the flat frame leaves it, 8 m at 10 km) and eased onto the destination deck's top over the
  // whole way to it, as a Seoul route without decks is onto its pad: a few millimetres a metre at most.
  deckDatum(north, east) {
    const where = this.C.Cartographic.fromCartesian(this.flatWorld(north, east, 0));
    let up = this.frameHeight - (where?.height ?? this.frameHeight);
    const goal = this.decks.find(deck => deck.id === this.site.deck.destination);
    const lengthSquared = goal ? goal.north ** 2 + goal.east ** 2 : 0;
    if (lengthSquared > 1) {
      const along = Math.max(0, Math.min(1, (north * goal.north + east * goal.east) / lengthSquared));
      up += (this.destinationTop(goal) - this.frameHeight) * along * along * (3 - 2 * along);
    }
    return up;
  }

  // Where the aircraft is drawn on a deck site: on the flight's level (deckDatum), and near the flight's own ground
  // brought down (or up) onto the surface it is over, so that it lands on that and not in the air beside the deck: off
  // the Jamsil deck the flight's ground is 36 m above the real one. Within a band over the flight's ground half as deep
  // as that difference (LANDING_BAND_M) it goes over to the surface, smoothly at both ends; above the band it flies
  // level. A deck's edge is run into the ground beyond it over LANDING_EDGE_M.
  aircraftLiftAt(state) {
    const {north_m: north, east_m: east} = state, datum = this.liftAt(north, east);
    const gap = datum - this.surfaceOffset(north, east, LANDING_EDGE_M);
    if (!(Math.abs(gap) > .01) || !Number.isFinite(state.altitude_m)) return datum;
    let band = Math.min(LANDING_BAND_M[1], Math.max(LANDING_BAND_M[0], Math.abs(gap) / 2));
    // Another vertiport's deck may stand higher than the level of this flight. Over it the aircraft is carried clear of it
    // from high enough above that it never sinks through, and climbs wherever the flight climbs.
    if (gap < 0 && this.overOtherDeck(north, east)) band = Math.max(band, -1.5 * gap);
    const x = Math.min(1, Math.max(0, state.altitude_m / band));
    return datum - gap * (1 - x * x * (3 - 2 * x));
  }

  // Whether a place lies on the deck of a vertiport that is not the flight's own, or on the run-in to its edge.
  overOtherDeck(north, east) {
    const {landings, decks} = this;
    for (let index = decks?.length ?? 0; index < (landings?.length ?? 0); index++) {
      const deck = landings[index];
      if (Math.hypot(north - deck.north, east - deck.east) < deck.radius + LANDING_EDGE_M) return true;
    }
    return false;
  }

  // How far the ground the map draws stands above the frame's flat plane at a place of a field: surfaceHeight's
  // corners (read from the map on a 6 m grid, eased over when finer ground arrives), without its decks.
  groundRise(north, east) {
    const now = performance.now(), row = north / SURFACE_CELL_M, col = east / SURFACE_CELL_M;
    const r0 = Math.floor(row), c0 = Math.floor(col), fr = row - r0, fc = col - c0;
    let rise = 0;
    for (let k = 0; k < 4; k++) {
      const dr = k >> 1, dc = k & 1, share = (dr ? fr : 1 - fr) * (dc ? fc : 1 - fc);
      if (share === 0 && k) continue;
      const corner = this.surfaceCorner(r0 + dr, c0 + dc, now);
      const blend = Math.min(1, (now - corner.at) / SURFACE_BLEND_MS);
      rise += share * (corner.from + (corner.height - corner.from) * blend * blend * (3 - 2 * blend) - corner.plane);
    }
    return rise;
  }

  // A flight keeps one level ground at the pad's height; a place's real ground stands above or below it (a bank,
  // a river, a hillside). The pose is drawn with its height moved onto that ground: never under ground that
  // stands higher, and set down onto ground that stands lower within a band over it (LANDING_BAND_M). Well above
  // the ground the height is the flight's own. The flight itself counts ground far above its level as a wall
  // (drone_mission/flight.py GROUND_RIDE_M), so the two agree about where a hillside is.
  shownOn(state) {
    const altitude = state.altitude_m, rise = this.riseUnder(state);
    if (!Number.isFinite(altitude) || !rise) return state;
    let shown = Math.max(altitude, rise);
    if (rise < 0) {
      const band = Math.min(LANDING_BAND_M[1], Math.max(LANDING_BAND_M[0], -rise / 2));
      const x = Math.min(1, Math.max(0, altitude / band));
      shown = altitude + rise * (1 - x * x * (3 - 2 * x));
    }
    return shown === altitude ? state : {...state, altitude_m: shown};
  }

  // How far the drawn ground under a flight lies above the flight's own level ground there (0 where they are one).
  riseUnder(state) {
    // Gwangnaru's level launch field joins the surface over the same 30 m
    // interval as the simulator. Keep the original contact height on the pad.
    const outside = this.flyingField && !this.site.terrain
      ? Math.hypot(state.north_m, state.east_m) - this.site.range_m : Infinity;
    if (outside <= 0) return 0;
    const t = Math.min(1, outside / 30);
    const rise = this.groundRise(state.north_m, state.east_m) * t * t * (3 - 2 * t);
    if (!Number.isFinite(rise) || Math.abs(rise) < .03) return 0;
    return rise;
  }

  // The destination deck's top: where it was drawn, and until it is, the ground there and the deck's design height.
  destinationTop(goal) {
    if (Number.isFinite(goal.top)) return goal.top;
    return this.surfaceHeight(goal.north, goal.east, false) + (this.site.deck.destination_height_m ?? 0);
  }

  // How far above the frame's flat plane the surface is at a place: nothing on the origin's deck.
  surfaceOffset(north, east, eased = true) {
    const plane = {value: 0};
    return this.surfaceHeight(north, east, eased, plane) - plane.value;
  }

  // The water beside the field: the one level many low points of the ground round it share
  // (ground_detail.js flatWaterLevel). Looked for a few times once the field is shown, while the
  // ground further off is still arriving; a field with no water near simply never finds one.
  findWater(time) {
    if (!this.terrain || this.city || this.waterTries >= WATER_TRIES || time < this.waterAt) return;
    this.waterAt = time + WATER_EVERY_MS;
    this.waterTries++;
    const C = this.C, globe = this.map.scene.globe, heights = [];
    for (const radius of WATER_RINGS_M) {
      for (let k = 0; k < WATER_BEARINGS; k++) {
        const bearing = k / WATER_BEARINGS * 2 * Math.PI;
        const height = globe.getHeight(C.Cartographic.fromCartesian(
          this.toWorld(radius * Math.cos(bearing), radius * Math.sin(bearing), 0)));
        if (Number.isFinite(height)) heights.push(height);
      }
    }
    const level = flatWaterLevel(heights, this.groundHeight);
    if (level === null) return;
    this.waterTries = WATER_TRIES;
    for (const detail of this.detail) detail.setWater(level);
  }

  // Have what is round the pilot loaded again: they stand somewhere else, see another angle, or the
  // buildings round them changed. Nothing is looked for while the field is still being prepared.
  lookRound() {
    if (this.closed) return;
    // A telephoto detail loads in the current direction. Keep the 360° sweep at field-view detail.
    this.surroundFov = clampGroundFov(this.groundFov);
    const further = ROOMY
      ? [...SURROUND_ANGLES_DEG].sort((a, b) => Math.abs(a - this.surroundFov) - Math.abs(b - this.surroundFov)) : [];
    this.surround.restart(this.surroundFov, further);
  }

  // The pilot's view holds nearly all it may keep, of the buildings or of the ground.
  surroundFull() {
    if (HAND && this.surround.ready) return true;
    const tileset = this.buildings[0].tileset, globe = this.map.scene.globe;
    const held = globe._surface?._tileReplacementQueue?.count;
    return Boolean(tileset && tileset.totalMemoryUsageInBytes > SURROUND_FULL * tileset.cacheBytes) ||
      (Number.isFinite(held) && held > SURROUND_FULL * globe.tileCacheSize);
  }

  // One look from the pilot's eye toward a direction they are not facing, loaded but not drawn.
  //   Buildings: Cesium's flight-preload camera loads 3D tiles for a second camera inside the same
  //   frame (its own flights use it; the UAM map points it at where an approach will land).
  //   Ground: the globe's own passes are run once for that direction before the frame's picture;
  //   they choose and queue its tiles, and the draw commands they make are thrown away.
  // Drawing a whole extra picture instead was tried first and is wrong: 3D tiles cancel, at the end of
  // every frame, each request the frame did not ask for, so the two directions kept cancelling each
  // other's buildings and the look round never finished (900 looks, 17 MB of 275 loaded).
  surroundLook(headingDeg, pitchDeg, fovDeg = this.surroundFov) {
    const C = this.C, scene = this.map.scene, camera = this.map.camera, pilot = this.site.pilot;
    // At the look's own angle, whatever the picture's is (the frame sets its own again after).
    camera.frustum.fov = C.Math.toRadians(fovDeg);
    // And further out than a picture is drawn. A picture ends at a flat far wall, which its corners
    // reach further over the ground than its middle does (by 1 / cos of the angle off the middle):
    // at 90 degrees the pilot's picture drew ground 78 km off at its edges that no look, ending at
    // 56, had asked for (five far tiles of ground still arriving in a turn, 2026-11-22). So each
    // look goes as far as the corners of a picture at its own angle do (1.5 times as far at 90
    // degrees, 3.3 times at 140: drone_view_angle.js cornerReach). Each angle has its own round, so
    // a look need not reach as far as the widest angle's corners, which is three times the ground.
    const far = camera.frustum.far;
    camera.frustum.far = far * cornerReach(fovDeg, camera.frustum.aspectRatio);
    try {
      this.lookFrom(headingDeg, pitchDeg);
    } finally {
      camera.frustum.far = far;
    }
  }

  lookFrom(headingDeg, pitchDeg) {
    const C = this.C, scene = this.map.scene, camera = this.map.camera, pilot = this.site.pilot;
    camera.setView({destination: this.toWorld(pilot.north_m, pilot.east_m, pilot.height_m),
      orientation: {heading: C.Math.toRadians(headingDeg), pitch: C.Math.toRadians(pitchDeg), roll: 0}});
    const pre = scene.preloadFlightCamera;
    if (pre && 'preloadFlightCullingVolume' in scene && typeof camera.frustum?.clone === 'function') {
      C.Cartesian3.clone(camera.positionWC, pre.position);
      C.Cartesian3.clone(camera.directionWC, pre.direction);
      C.Cartesian3.clone(camera.upWC, pre.up);
      C.Cartesian3.cross(pre.direction, pre.up, pre.right);
      camera.frustum.clone(pre.frustum);
      // 3D tiles hold back what is off the middle of a picture until its camera has stood still a
      // moment, and nothing ever tells this second camera that it has: without this it loaded only
      // the middle of each look (70% of what the pilot's own turn then wanted).
      pre.timeSinceMoved = 60;
      scene.preloadFlightCullingVolume = pre.frustum.computeCullingVolume(pre.positionWC, pre.directionWC, pre.upWC);
      // Cesium runs that pass only during one of its own flights; this look round is that flight.
      if (typeof camera.canPreloadFlight === 'function' && !Object.hasOwn(camera, 'canPreloadFlight')) camera.canPreloadFlight = () => true;
    }
    this.surroundGround = this.queueGround(scene);
  }

  // Cesium's destination camera queues buildings only. Use its same footprint
  // for a coarse terrain/photo pass so a turn does not uncover a blank floor.
  warmFlightView(index, state, active, time) {
    const layer = this.buildings[index];
    layer.preloadFlight(state, active, time);
    const warm = layer.warm;
    if (!warm || time < warm.groundAt || this.groundLooksOff) return;
    const {scene} = layer.viewer;
    if (scene.preloadFlightCullingVolume !== warm.volume) return;
    const settled = this.queueGround(scene, scene.preloadFlightCamera);
    warm.groundAt = time + (settled ? 760 : this.preparing ? 50 : 175);
  }

  queueGround(scene, overview) {
    const globe = scene.globe, frameState = scene.frameState;
    // These passes are Cesium 1.143's own, not part of its documented surface: if they are not
    // there, or one fails, the ground simply loads as the pilot turns, as it did before.
    if (this.groundLooksOff || typeof scene.updateFrameState !== 'function' || !frameState?.passes || !Array.isArray(frameState.commandList) ||
        ![globe.beginFrame, globe.update, globe.render, globe.endFrame].every(pass => typeof pass === 'function')) return true;
    const passes = frameState.passes, before = {...passes};
    const error = globe.maximumScreenSpaceError;
    const camera = frameState.camera, culling = frameState.cullingVolume;
    try {
      scene.updateFrameState();
      if (overview) {
        frameState.camera = overview;
        frameState.cullingVolume = scene.preloadFlightCullingVolume;
        globe.maximumScreenSpaceError = Math.max(error, 4, scene.drawingBufferHeight / 210);
      }
      for (const name of Object.keys(passes)) passes[name] = name === 'render';
      globe.beginFrame(frameState);
      globe.update(frameState);
      globe.render(frameState);
      globe.endFrame(frameState);
      return groundIn(globe);
    } catch {
      this.groundLooksOff = true;
      return true;
    } finally {
      if (overview) {
        frameState.camera = camera;
        frameState.cullingVolume = culling;
        globe.maximumScreenSpaceError = error;
      }
      frameState.commandList.length = 0;
      Object.assign(passes, before);
    }
  }

  // The look round is over (or put off): the buildings load for the pilot's own picture only.
  surroundRest() {
    const scene = this.map.scene, camera = this.map.camera;
    if ('preloadFlightCullingVolume' in scene) scene.preloadFlightCullingVolume = undefined;
    if (Object.hasOwn(camera, 'canPreloadFlight')) delete camera.canPreloadFlight;
  }

  // The row of the one table (detail_grades.js) this page is drawn by: the 화질 choice, and what its display was found to
  // keep up with. The operations map asks the same question (globe.js detailRow).
  get detailRow() { return detailFor(this.quality, this.displays?.[0], {hand: HAND, scenes: 2, turns: true}); }

  setQuality(quality) {
    if (!this.displays || quality === this.quality) return;
    this.quality = quality;
    // The displays tell of their new mode; the look being set takes it all in once.
    this.choosing = true;
    for (const display of this.displays) {
      display.tier = 'balanced';
      display.setMode(this.detailRow.picture.mode);
      display.recall?.();
    }
    this.choosing = false;
    if (this.prepared && this.detailRow.picture.mode === 'auto') this.calibrateDisplay();
  }

  // What the ground, the city, the trees and the decks are asked for. The same row again changes nothing.
  applyDetail() {
    const row = this.detailRow;
    if (!this.displays || row === this.detailed) return;
    const before = this.detailed;
    this.detailed = row;
    if (before?.ground.error !== row.ground.error) for (const {globe, detail} of this.groundDetails) {
      detail.base = row.ground.error;
      globe.maximumScreenSpaceError = detail.reset();
    }
    for (const layer of this.buildings) layer.setDetail(row.city);
    this.viewPace?.configure({minimumScale: row.picture.moving});
    this.sky?.setDetail?.(row);
    this.vertiports?.setDetail(row.decks, row.picture);
  }

  async calibrateDisplay() {
    const [pilot, camera] = this.displays;
    // What a view of this page has found already is kept: no flight looks for it anew (display_resolution.js).
    if (!pilot.recall?.()) {
      // The room's own pace is let go while the display is measured (the studio gives it: `framePace`).
      pilot.pace = this.framePace ?? null;
      await pilot.calibrate();
      if (this.closed || this.quality !== 'auto') return;
    }
    this.gradeCamera(pilot, camera);
  }

  // Both city views share the grade of the main one, which is found on every device and in every quality as on the map
  // (view_pace.js). For a view that goes with the aircraft only the hand on it is a move, not the flight.
  adaptDisplay(time, recording) {
    const [pilot, camera] = this.displays ?? [];
    if (!pilot?.profile || this.preparing || pilot.result?.status==='sampling') return;
    const {view, chaseOrbit: orbit} = this, city = this.buildings[0]?.tileset?.statistics, turning = Boolean(this.transition);
    this.viewPace.frame(time, {cpuMs: this.cpuMs, paceMs: this.framePace?.interval, seat: view === 'pilot' || view === 'fpv',
      pose: view === 'chase' && orbit ? [orbit.azimuth, orbit.elevation, orbit.range, orbit.pivotUp, orbit.pivotSide, 0, 0, 0, 0]
        : view === 'top' ? FOLLOWING : null,
      arrivals: [this.groundDetails[0]?.pending, city?.numberOfPendingRequests, city?.numberOfTilesProcessing, city?.numberOfTilesTotal],
      loading: (this.groundDetails[0]?.pending ?? 0) + (city?.numberOfPendingRequests ?? 0) + (city?.numberOfTilesProcessing ?? 0),
      changingSeat: turning, scripted: recording || turning});
    for (const {tileset} of this.buildings) tileset?.aerodtTurns?.load(this.cpuMs, this.framePace?.interval);
    this.gradeCamera(pilot, camera);
  }

  gradeCamera(pilot, camera) {
    if (camera.tier===pilot.tier && camera.oneSample===pilot.oneSample && camera.floor.scale===pilot.floor.scale) return;
    camera.tier=pilot.tier;camera.oneSample=pilot.oneSample;camera.floor.scale=pilot.floor.scale;
    camera.refresh();
  }

  // What 자동 leaves open goes by the display's own grade, here as on the map. A rig without a graded display has the
  // finest sky.
  setLook(look) {
    this.look = look;
    this.setQuality(look.quality ?? 'auto');
    this.applyDetail();
    const parameters = this.sky.setLook(look, this.displays ? settleGrade('auto', this.displays[0]) : 'high', {efficient: this.detailRow.lean});
    this.lightModels(parameters);
    for (const detail of this.detail) detail.setLight(parameters);
    // And the aircraft's shadow is cast by it (drone_shadow.js).
    this.shadowLight = shadowLight(parameters);
    return parameters;
  }


  lightModels(parameters) {
    for (const campus of this.campuses ?? []) campus.setLight?.(parameters);
    for (const layer of this.buildings) layer.setDirect(parameters.light.direct);
    // Lift the shaded side of the exterior in daylight. Keep specular reflections
    // and the dark-adapted view at night independent of this diffuse fill.
    const realistic = parameters.look.style === 'realistic';
    const daylight = realistic ? parameters.tones?.daylight ?? 0 : 0;
    const fill = realistic ? parameters.light.fill * (1 + 1.5 * daylight) : 1;
    this.aircraftFill = new this.C.Cartesian2(fill, 1);
    if (this.drone?.model) this.drone.model.imageBasedLightingFactor = this.aircraftFill;
  }
  // The outline the shadow is drawn with: read from the aircraft's own model file, once for each
  // aircraft. A soft ellipse stands in until it is read, and stays if the file cannot be.
  chooseShadow(model) {
    this.shadowRequest?.abort();
    const use = mask => {
      if (this.closed || this.model !== model) return;
      this.shadowMask = mask;
      for (const shadow of this.shadows) shadow.setMask(mask);
      if (mask.contact && !this.gearShadows) {
        this.gearShadows = [this.map, this.feed].map(viewer => new AircraftShadow(this.C, viewer));
        this.gearMatrix = new this.C.Matrix4();
      }
      for (const shadow of this.gearShadows ?? []) shadow.setMask(mask.contact);
    };
    const shape = model.exterior ? model.id + ':' + model.exterior : model.id, known = this.shadowMasks.get(shape);
    if (known) {use(known); return;}
    use(ellipseMask(model.span_m));
    const {signal} = this.shadowRequest = new AbortController();
    this.shadowMaskFor(model).then(mask => {
      if (mask && !signal.aborted && !this.closed && this.model === model) use(mask);
    });
  }

  // The outline an aircraft's shadow is drawn from, read from its model once per shape and kept, or nothing.
  // One read per shape however many ask (this aircraft and the other pilots', peer_aircraft.js): the outline is
  // scaled once, when it is first read.
  shadowMaskFor(model) {
    const shape = model.exterior ? model.id + ':' + model.exterior : model.id, known = this.shadowMasks.get(shape);
    if (known) return Promise.resolve(known);
    this.shadowLoads ??= new Map();
    if (this.shadowLoads.has(shape)) return this.shadowLoads.get(shape);
    // A tilting rotor is drawn at the angle it starts in.
    const tilt = model.tilt, turns = tilt ? Object.fromEntries(tilt.nodes.map(node =>
      [node, {axis: tilt.axis, deg: (model.front_tilt_default_deg ?? 0) + (tilt.offset_deg ?? 0)}])) : {};
    const load = async () => {
      // An aircraft of the operations map stands on the deck with the same dark under its wheels as there.
      const contacts = this.vdt || model.aam_practice;
      if (contacts) {
        const mask = await prepareFlightShadow({url:model.model_url, propellers:model.propellers, turns});
        if (mask || this.closed) return mask;
      }
      const response = await globalThis.fetch(model.model_url);
      if (!response.ok) return null;
      const buffer = await response.arrayBuffer();
      if (this.closed) return null;
      return contacts
        ? maskFromGlb(buffer, {propellers: model.propellers, turns}, {...SHADOW_MASK, contacts: true})
        : maskFromGlb(buffer, {propellers: model.propellers, turns});
    };
    const loading = load().then(mask => {
        if (!mask || this.closed) return null;
        if (model.visual_scale) {
          mask.extentM *= model.visual_scale;
          mask.heightM *= model.visual_scale;
          mask.centreM = mask.centreM.map(n => n * model.visual_scale);
          mask.softerM = mask.softerM.map(n => n * model.visual_scale);
          mask.mountDeg = model.model_yaw_offset_deg ?? 0;
          if (mask.contact) {
            mask.contact.extentM *= model.visual_scale;
            mask.contact.centreM = mask.contact.centreM.map(n => n * model.visual_scale);
          }
        }
        this.shadowMasks.set(shape, mask);
        return mask;
      })
      .catch(() => null)
      .finally(() => this.shadowLoads?.delete(shape));
    this.shadowLoads.set(shape, loading);
    return loading;
  }

  // The ground where the shadow falls, as a plane in the field's frame: how high it is there (every
  // frame, from the ground the map draws) and which way it slopes (again once the shadow has moved on).
  shadowPlane(east, north) {
    const ground = this.shadowGround;
    if (!this.terrain) return ground;
    const C = this.C, globe = this.map.scene.globe;
    const height = this.decks ? (e, n) => this.surfaceOffset(n, e, false) : (e, n) => {
      const found = globe.getHeight(C.Cartographic.fromCartesian(this.toWorld(n, e, 0)));
      return Number.isFinite(found) ? found - this.groundHeight : null;
    };
    const z = height(east, north);
    if (z === null) {
      // No ground drawn there yet: level, at the height last found, and looked at again next frame.
      Object.assign(ground, {east, north, slopeEast: 0, slopeNorth: 0, slopeAt: null});
      return ground;
    }
    const at = ground.slopeAt;
    if (!at || Math.hypot(east - at[0], north - at[1]) > SHADOW_SLOPE_STEP_M) {
      const slope = other => other === null ? 0 :
        Math.max(-SHADOW_SLOPE_MOST, Math.min(SHADOW_SLOPE_MOST, (other - z) / SHADOW_SLOPE_ARM_M));
      ground.slopeEast = slope(height(east + SHADOW_SLOPE_ARM_M, north));
      ground.slopeNorth = slope(height(east, north + SHADOW_SLOPE_ARM_M));
      ground.slopeAt = [east, north];
    }
    ground.east = east; ground.north = north; ground.z = z;
    return ground;
  }

  shadowLiftAt(north, east) {
    // Deck metres already include the cap lift. A terrain-sized offset would
    // draw the shadow through the wheels of a small aircraft.
    if (this.decks) for (const deck of this.decks) {
      const dn=north-deck.north, de=east-deck.east;
      if (dn*dn+de*de <= deck.radius*deck.radius) return .003;
    }
    return this.terrain ? TERRAIN_SHADOW_LIFT_M : FLAT_SHADOW_LIFT_M;
  }

  // Project the model's actual orientation onto the surface under it.
  castShadow(state, angles) {
    const {C, model} = this, mask = this.shadowMask, light = this.shadowLight;
    this.shadowShown = false;
    this.gearShade = 0;
    if (!mask || !light) return;
    // The model's own axes in the field's frame (east, north, up): its nose, its left wing, its top.
    const body = C.Matrix3.fromHeadingPitchRoll(angles, this.shadowBody);
    if (mask.mountDeg) C.Matrix3.multiply(body, C.Matrix3.fromRotationZ(C.Math.toRadians(mask.mountDeg)), body);
    const forward = [body[0], body[1], body[2]], left = [body[3], body[4], body[5]];
    // Diffuse contact stays directly under the wheels even with a very low
    // sun. It uses the deck's height, never the distant point of the cast.
    if (mask.contact && this.gearMatrix) {
      const rise = this.rides ? this.riseUnder(state) : 0;
      const gain = contactGain(state.grounded ? 0 : state.altitude_m - rise - (this.gearRest ?? 0));
      if (gain > 0) {
        const m = contactOnGround(mask.contact, {forward, left, east: state.east_m, north: state.north_m,
          up: (this.aircraftLift ?? 0) + rise + (this.decks ? this.shadowLiftAt(state.north_m, state.east_m) : FLAT_SHADOW_LIFT_M)}, this.shadowLocal);
        C.Matrix4.multiplyTransformation(this.frame, m, this.gearMatrix);
        this.gearShade = gain * contactShade(light);
      }
    }
    const [ahead, aside] = mask.centreM, above = mask.heightM;
    const figure = {forward, left, at: [
      state.east_m + forward[0] * ahead + left[0] * aside + body[6] * above,
      state.north_m + forward[1] * ahead + left[1] * aside + body[7] * above,
      state.altitude_m + model.clearance_m + forward[2] * ahead + left[2] * aside + body[8] * above
        + (this.decks ? this.aircraftLift - (this.gearDrop ?? 0) : 0)]};
    const plane = ground => {
      const length = Math.hypot(ground.slopeEast, ground.slopeNorth, 1);
      return {point: [ground.east, ground.north, ground.z], normal: [-ground.slopeEast / length, -ground.slopeNorth / length, 1 / length]};
    };
    // First on level ground as high as the ground under the last shadow, then on the ground found
    // where that puts it. (The height asked for each frame: for a moment the map may have only coarse
    // ground somewhere and answer metres wrong, and an aircraft set down elsewhere is under old ground;
    // then the ground beneath the aircraft itself is the place to start again from.)
    let onto = {point: [figure.at[0], figure.at[1], this.shadowGround.z], normal: [0, 0, 1]};
    let cast = castOnGround(figure, light.vector, onto);
    if (this.terrain) {
      const [east, north] = cast ? cast.centre : figure.at;
      onto = plane(this.shadowPlane(east, north));
      cast = castOnGround(figure, light.vector, onto);
    }
    if (!cast) return;
    const {forward: along, left: across, centre} = cast, normal = onto.normal;
    // Seen edge on by the light, a flat figure casts a line: nothing to draw.
    const area = Math.hypot(along[1] * across[2] - along[2] * across[1], along[2] * across[0] - along[0] * across[2],
      along[0] * across[1] - along[1] * across[0]);
    if (!(area > 1e-3)) return;
    // The unit rectangle to the field's frame: its sides are the outline's own, carried to the ground.
    // Drawn a little above the surface so it and the pad's paint never lie in the same ground.
    const m = this.shadowLocal, side = mask.extentM, lift = this.shadowLiftAt(centre[1], centre[0]);
    m[0] = along[0] * side; m[1] = along[1] * side; m[2] = along[2] * side;
    m[4] = across[0] * side; m[5] = across[1] * side; m[6] = across[2] * side;
    m[8] = normal[0]; m[9] = normal[1]; m[10] = normal[2];
    m[12] = centre[0] + normal[0] * lift; m[13] = centre[1] + normal[1] * lift; m[14] = centre[2] + normal[2] * lift;
    C.Matrix4.multiplyTransformation(this.frame, m, this.shadowMatrix);
    const {level, gain} = softness(cast.distance, mask, light);
    this.shadowLevel = level;
    this.shadowDarkness = light.darkness * gain;
    this.shadowShown = true;
  }

  // Before a viewer's picture, once its camera is set: that viewer's shadow, where this frame cast it.
  showShadow(index) {
    const contact = this.gearShadows?.[index], cast = !this.warmingField && !this.probing;  // no shadow before its aircraft
    if (contact && this.gearShade > 0 && cast) contact.place(this.gearMatrix, .8, this.gearShade);
    else contact?.hide();
    const shadow = this.shadows[index];
    if (this.shadowShown && cast) shadow.place(this.shadowMatrix, this.shadowLevel, this.shadowDarkness);
    else shadow.hide();
  }

  // How far the ground this viewer draws lies below the field's flat frame at a place (metres), or
  // nothing while it is not drawn yet. The frame stands on the ground at the origin only.
  groundDrop(viewer, north, east) {
    if (!this.terrain) return 0;
    // On a deck site: how far the surface (a deck's top or the ground) lies below the flight's level there.
    if (this.decks) return this.liftAt(north, east) - this.surfaceOffset(north, east, false);
    const local = this.C.Cartographic.fromCartesian(this.toWorld(north, east, 0));
    const height = viewer.scene.globe.getHeight(local);
    if (this.arrivalDatum && Number.isFinite(height)) return local.height - height;
    return Number.isFinite(height) ? this.groundHeight - height : undefined;
  }

  // The wind the flight is flown in: {from_deg, speed_mps}. The windsock shows it.
  setWind(wind) {
    this.wind = {from_deg: Number(wind?.from_deg) || 0, speed_mps: Math.max(0, Number(wind?.speed_mps) || 0)};
    // The water's ripples run before the same wind (ground_detail.js).
    for (const detail of this.detail) detail.setWind(this.wind);
  }

  createViewer(host, credits, capture) {
    const C = this.C, {ground, picture} = this.detailRow;
    const viewer = new C.Viewer(host, {
      animation: false, timeline: false, homeButton: false, fullscreenButton: false,
      baseLayerPicker: false, geocoder: false, sceneModePicker: false, navigationHelpButton: false,
      infoBox: false, selectionIndicator: false, baseLayer: false, useDefaultRenderLoop: false,
      shouldAnimate: false, shadows: false, scene3DOnly: true, creditContainer: credits,
      // City scenes have already resolved MSAA and FXAA before copying the
      // fullscreen quad. Avoid multisampling that final copy on desktop too.
      contextOptions: {webgl: {alpha: false, preserveDrawingBuffer: capture, antialias: !this.city}},
      orderIndependentTranslucency: picture.oit,
    });
    const {scene, camera} = viewer;
    // As on the operations map: no extra stage in front of every program with a flat value (first_corner.js).
    firstCornerSpeaks(scene);
    // Only the ground observer reads the previous frame's picking depth.
    // This controls Cesium's extra copy, not depth testing or shaders.
    if (this.city) scene.useDepthPicking = !capture && this.view === 'ground';
    // The map and onboard views share providers and so their credits: one plate each, steady from frame to frame.
    steadyCredits(scene.frameState.creditDisplay);
    // With the city round it, the ground that has not come yet is coloured by the light (world_layers.js).
    scene.globe.baseColor = C.Color.fromCssColorString(CAMPUS_GROUND_COLOR);
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.maximumScreenSpaceError = this.city ? ground.error : (capture && this.fullResolutionFeed ? MEASURED : PLAIN).ground;
    if (this.city) {
      // Smooth subpixel gear and carbon struts in both cameras.
      // Navigation overlays and the cockpit instruments stay at DOM resolution.
      if(scene.postProcessStages?.fxaa)scene.postProcessStages.fxaa.enabled=picture.fxaa;
      configureTileLoadSlice(scene.globe);
      // The queue it eases at is the map's (terrain_detail.js). A view that goes with an aircraft never rests, so its
      // detail comes back sooner.
      const detail = new TerrainDetail({base:ground.error, lowerAfterMs:900});
      const own = {globe:scene.globe, detail, pending:0};
      this.groundDetails.push(own);
      scene.globe.tileLoadProgressEvent.addEventListener(count => {own.pending=count;});
      scene.preUpdate.addEventListener(() => {
        if (!Number.isFinite(this.renderedAt)) return;
        // A busy CPU alone cannot make the ground blurry. Ease the demand only
        // when this camera also has a sustained queue of visible ground to load.
        const queue=this.quality==='auto' && this.terrainPressure ? own.pending : Math.min(own.pending,detail.backlog);
        const error=detail.observe(queue,0,this.renderedAt);
        if (scene.globe.maximumScreenSpaceError!==error) scene.globe.maximumScreenSpaceError=error;
      });
    }
    scene.globe.enableLighting = false;
    scene.globe.tileCacheSize = capture ? ground.tilesBeside : ground.tiles;
    // Never seen in a room: with the city round it, it only decides what is worth loading in the haze (world_layers.js).
    scene.fog.enabled = this.city;
    scene.screenSpaceCameraController.enableInputs = false;
    scene.backgroundColor = C.Color.fromCssColorString('#82abc5');
    if (scene.skyBox) scene.skyBox.show = false;
    viewer.clock.currentTime = C.JulianDate.fromIso8601('2026-09-22T05:30:00Z');
    camera.frustum.near = .025;
    camera.frustum.far = this.city ? CITY_FAR_M : 55000.;
    // In VDT the same camera canvas becomes the full flight display. At 1.5x
    // it shaded 2.25 pixels per visible pixel even in the full-screen view.
    // Photo and video choose their own capture dimensions when requested.
    if (capture && !this.city) viewer.resolutionScale = 1.5;
    return viewer;
  }

  // The aircraft comes whole: a part whose shader is not linked yet would be left out of the picture, and the aircraft
  // stand there without its wing or fuselage. It is held back until all of them can draw, WHOLE_WAIT_MS at the longest.
  stageAircraft(primitive) {
    const C = this.C, scene = this.map.scene;
    this.probing = primitive;
    clearTimeout(this.wholeTimer);
    const whole = () => {
      if (this.probing !== primitive) return;
      this.probing = null;
      clearTimeout(this.wholeTimer);
      scene.requestRender();
    };
    const parts = () => {
      const update = primitive.update;
      if (this.probing !== primitive) return;
      if (!stageAirframe(C, scene, primitive, whole, {spendMs: 8})) return whole();
      this.wholeTimer = setTimeout(() => {
        if (this.probing !== primitive || primitive.isDestroyed?.()) return;
        primitive.update = update;
        whole();
      }, WHOLE_WAIT_MS);
    };
    if (this.preparing) stageReflections(C, primitive, parts, undefined, this.probeLoading);
    else parts();
  }

  aircraftReady() {
    // ModelVisualizer puts the entity-backed Model in the scene with the entity as its id.
    const primitives = this.map.scene.primitives;
    for (let index = 0; index < primitives.length; index++) {
      const primitive = primitives.get(index);
      if (primitive.id === this.drone) return primitive.ready === true && (primitive !== this.probing || !this.drone.show);
    }
    return false;
  }

  // A change of aircraft only needs the new model on screen, not another
  // terrain, sky and buildings warm-up. Check consecutive rendered frames.
  waitForAircraft(signal) {
    return waitForInitialView({
      scene: this.map.scene, signal, stableMs: 100, timeoutMs: 20000,
      read: () => ({imagery: this.aircraftReady() ? 'ready' : 'loading',
        terrain: this.campuses?.[0]?.ready === false ? 'loading' : 'ready', tilesLoaded: true}),
    });
  }

  fieldSurfaceReady(viewer) {
    if (!this.terrain) return true;
    // Coarse globe tiles can be hundreds of metres away from the sampled field height.
    const drawnHeight = viewer.scene.globe.getHeight(this.fieldOrigin);
    return Number.isFinite(drawnHeight) && Math.abs(drawnHeight - this.groundHeight) < FIELD_HEIGHT_TOLERANCE_M;
  }

  // The initial view needs the pad, the aircraft and visible detail. Water reflection
  // samples continue independently in render, including over a completely dry field.
  // ENTRY_WAIT_MS only relaxes streaming detail, never the pad or airframe.
  async prepare({signal, feed, onProgress = () => {}, onPad = () => {}}) {
    this.preparing = true;
    this.vertiports?.cover(true);
    const budget = this.C.Cesium3DTile?.prototype?.aerodtTileBudget;
    let restoreTerrain;
    try {
      await this.environment;
      this.warmingField = this.terrain;
      const singleField = (this.flyingField || this.city && this.site?.deck) && !feed && this.C.VERSION === '1.143.0';
      if (singleField && ROOMY && !this.displays?.[0]?.profile?.touch && !globalThis.aerodtSoftware) {
        restoreTerrain = warmTerrainQueue(this.map.scene.globe);
      }
      budget?.allow?.(LOADING_TILE_BUDGET_MS);
      const started = performance.now();
      const viewers = feed ? [this.map, this.feed] : [this.map];
      const field = feed ? this.campuses : [this.campuses[0]];
      let told = '', lastPad, lastFrame = started, slowFrames = 0, lastCount = 0, tiles = 0;
      await waitForInitialView({scene: this.map.scene, signal, stableMs: 120, timeoutMs: ENTRY_WAIT_MS + 20000,
        read: () => {
          // Leave normal phones at 1 ms. A shader hitch or resuming a hidden
          // tab alone must not change the budget for the rest of the load.
          if (singleField && slowFrames < 3) {
            const now = performance.now(), gap = now - lastFrame;
            lastFrame = now;
            slowFrames = gap >= 150 && gap < 1500 ? slowFrames + 1 : 0;
            if (slowFrames === 3 && !restoreTerrain) {
              restoreTerrain = warmTerrainQueue(this.map.scene.globe, {slowFrames: true});
            }
          }
          const groundDrawn = viewers.every(viewer => this.fieldSurfaceReady(viewer));
          const finalView = !this.warmingField && viewers.every(viewer => !viewer.scene.aerodtAtmosphere?.bare);
          if (groundDrawn && this.warmingField) {
            // A coarse tile can put the pad tens of metres below its surveyed
            // height. Do not ease the aircraft up from that provisional floor
            // or let the loading screen accept the resulting downward view.
            this.surfaceCache.clear();
            if (this.chaseOrbit) this.chaseOrbit.groundHeight = 0;
            this.warmingField = false;
          }
          const detail = {
            facilities: !this.vertiports || this.vertiports.facilitiesReady(feed),
            firstBuildings: viewers.every((_, i) => this.buildings[i].ready || this.buildings[i].settled),
            buildings: viewers.every((_, i) => this.buildings[i].settled),
            terrain: viewers.every(viewer => groundIn(viewer.scene.globe)),
          };
          const picture = finalView && detail.facilities && detail.terrain && detail.buildings;
          const round = this.view !== 'ground' || this.surround.ready;
          const aircraft=this.aircraftReady();
          const frame = {aircraft, ground:finalView && groundDrawn, features:field.every(layer => layer.ready),
            deck:!this.decks?.length || Number.isFinite(this.decks[0].top)};
          const pad=readyForPad(frame);
          if(pad!==lastPad){lastPad=pad;onPad(pad);}
          const progress = fieldProgress({...frame, feed: !feed || this.feedAt !== null,
            picture, detail, round, surround: round ? 1 : this.surround.progress});
          if (progress.pending === 'buildings' && performance.now() - lastCount >= 600) {
            lastCount = performance.now();
            tiles = viewers.reduce((count, _, i) => count + (this.buildings[i].tileset?.statistics?.numberOfTilesWithContentReady ?? 0), 0);
          }
          if (progress.pending === 'buildings' && tiles > 0) progress.tiles = tiles;
          if (slowFrames === 3) progress.slowFrames = true;
          const key = [Math.round(progress.share * 100), progress.aircraft, progress.site, progress.map, progress.slowFrames, progress.pending, progress.tiles].join('/');
          if (key !== told) {
            told = key;
            onProgress(progress.share, progress);
          }
          return {
            imagery: aircraft ? 'ready' : 'loading',
            // On a deck site the ground is ready once the deck the flight stands on has been drawn at its height.
            terrain: pad && (!feed || this.feedAt !== null) ? 'ready' : 'loading',
            tilesLoaded: (picture && round) || performance.now() - started >= ENTRY_WAIT_MS,
          };
        },
      });
    } finally {
      restoreTerrain?.();
      budget?.allow?.();
      this.warmingField = false;
      this.preparing = false;
      this.vertiports?.cover(false);
      this.sky?.finishOpening?.();
    }
    this.prepared = !signal?.aborted && !this.closed;
    if (this.prepared) this.sky?.worlds?.[0]?.names?.setSuspended(false);
    if (this.prepared && this.displays && this.quality === 'auto') this.calibrateDisplay();
  }

  // An aircraft of the operations map is watched here as it is watched there (watch_lens.js, chase_follow.js); a small
  // drone keeps the distances and the lenses of its field.
  get airTaxi() {return Boolean(this.vdt || this.model?.aam_practice);}
  // An air taxi is watched through the glass of the map's 육안; a small drone at its true size, in the angle chosen.
  get glass() {return this.airTaxi ? this.raised ??= new Glass({touch: handheld()}) : null;}

  selectModel(model) {
    const C = this.C;
    if (!this.chaseOrbit || this.model.id !== model.id) {
      this.chaseOrbit = new ChaseOrbit(model, {onStand: true, style: this.chaseStyle});
      this.overAt = null;
      // Trees stand close to this pad where the camera of a large aircraft would be: it is looked at from the other side.
      if (this.site?.id === 'gwanghwamun_square' && model.span_m > 6) {
        this.chaseOrbit.azimuth = this.chaseOrbit.targetAzimuth = -this.chaseOrbit.azimuth;
      }
      if (this.vdt || model.cockpit) {
        this.pilotMatrix ??= new C.Matrix4();
        this.pilotRotation ??= new C.Matrix3();
        this.pilotHead = new PilotHead(model.span_m, model.id === 'kp2c_v21' ? 0 : -20);
      }
    }
    this.probing = null;
    clearTimeout(this.wholeTimer);
    this.model = model;
    for (const view of this.campuses ?? []) view.practiceGuide?.(Boolean(model.aam_practice));
    this.resetSight();
    const previousEye = this.site.pilot, pilot = this.fieldSite.pilot;
    // Stand far enough back to see the full airframe at the field's normal viewing angle.
    const distance = Math.hypot(pilot.north_m, pilot.east_m);
    const scale = distance > 0 ? Math.max(1, 3 * model.span_m / distance) : 1;
    this.site = scale > 1 ? {...this.fieldSite, pilot:{...pilot, north_m:pilot.north_m*scale, east_m:pilot.east_m*scale}} : this.fieldSite;
    if (previousEye.north_m !== this.site.pilot.north_m || previousEye.east_m !== this.site.pilot.east_m) this.lookRound();
    this.mountRotation = model.model_yaw_offset_deg ? C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Z,
      C.Math.toRadians(model.model_yaw_offset_deg)) : null;
    this.cockpitRequest?.abort();
    this.cockpit?.destroy();
    this.cockpit = null;
    this.cabinLight?.destroy();
    this.cabinLight = null;
    this.hasCabin = false;
    this.onCabin?.([]);
    this.propellers?.destroy();
    if (this.drone) this.map.entities.remove(this.drone);
    this.propellers = this.propellersFor(model, () => this.droneModel());
    // A VDT exterior's sweeps come with its rig (loadAirframeRig), a practice multirotor's with its catalog entry.
    if (!this.vdt) {this.sweepSpec = model.rotor_optics?.sweeps ?? null; this.sweepModel = null;}
    const transforms = this.propellers.transforms;
    if (model.tilt) {
      const axis = new C.Cartesian3(...model.tilt.axis);
      // The hinge's turn from its authored pose: ninety less the rotor's tilt from vertical.
      const hinge = index => {
        const fromVertical = (this.pose?.vdt ?? this.pose?.nacelles)?.tilt_from_vertical_deg?.[index];
        return Number.isFinite(fromVertical) ? 90 - fromVertical :
          (this.pose?.front_tilt_deg ?? model.front_tilt_default_deg ?? 0);
      };
      for (const [index, node] of model.tilt.nodes.entries()) {
        transforms[node] = {rotation: new C.CallbackProperty(() =>
          C.Quaternion.fromAxisAngle(axis, C.Math.toRadians(hinge(index) + (model.tilt.offset_deg ?? 0))), false)};
      }
      // The actuators that push the nacelles round go with them (rotor_linkage.js, as the operations map poses them):
      // their files carry them at cruise, so without this a rotor-up nacelle leaves its horn short of the rod eye.
      for (const link of model.tilt.links ?? []) {
        const index = model.tilt.nodes.findIndex(node => node.endsWith('_' + (link.side ?? link.id[0])));
        if (index < 0 || !linkOffsets(link, 0)) continue;
        let tilt = NaN, offsets = null;
        const at = () => {
          const now = (90 - hinge(index)) * Math.PI / 180;
          if (now !== tilt) {tilt = now; offsets = linkOffsets(link, Math.min(Math.PI / 2, Math.max(0, now)));}
          return offsets;
        };
        for (const [node, part] of [[link.barrel_node, 'barrel'], [link.piston_node, 'piston']]) {
          transforms[node] = {
            translation: new C.CallbackProperty(() => C.Cartesian3.fromArray(at()[part].translation), false),
            rotation: new C.CallbackProperty(() => C.Quaternion.unpack(at()[part].rotation), false)};
        }
      }
    }
    for (const part of model.control_surfaces ?? []) {
      const axis = new C.Cartesian3(...part.axis);
      // A precision flight reports its surfaces with its flight model (`vdt`), a field or runway flight the
      // drawn panels' own angles.
      transforms[part.node] = {rotation: new C.CallbackProperty(() => C.Quaternion.fromAxisAngle(axis,
        C.Math.toRadians(((this.pose?.vdt ?? this.pose)?.surface_deg?.[part.channel] ?? 0) * part.sign)), false)};
    }
    // An aircraft of the operations map whose flight reports no surfaces: moved on its rig, as the map moves it.
    const hinges = !model.control_surfaces && model.aam_rotors?.control_surfaces;
    this.surfaces = hinges?.nodes?.length ? new HandFlownSurfaces(C, hinges) : null;
    if (model.gimbal_node) transforms[model.gimbal_node] = {rotation: new C.CallbackProperty(() => C.Quaternion.fromAxisAngle(
      C.Cartesian3.UNIT_X, C.Math.toRadians((this.pose?.pitch_deg ?? 0) - (this.pose?.gimbal_deg ?? -12))), false)};
    this.aircraftShader = this.propellers.shader ?? (model.cockpit ? this.seatGlass ??= seatGlassShader(C) : undefined);
    this.drone = this.map.entities.add({
      position: new C.CallbackProperty(() => this.dronePosition, false),
      orientation: new C.CallbackProperty(() => this.droneOrientation, false),
      model: {uri: model.model_url, scale: model.visual_scale ?? 1, nodeTransformations: transforms,
        imageBasedLightingFactor: this.aircraftFill,
        customShader: this.aircraftShader,
        minimumPixelSize: new C.CallbackProperty(() => model.minimum_pixel_size ?? (this.view === 'ground' ? 0 : 11), false),
        maximumScale: Math.max(3.5, model.visual_scale ?? 1), silhouetteColor: C.Color.fromCssColorString('#d0f1f7'),
        silhouetteSize: 0, runAnimations: false, shadows: C.ShadowMode.DISABLED},
    });
    this.chooseShadow(model);
    if (this.vdt || model.cockpit) this.selectPilotEye(model);
    this.loadAirframeRig(model);
  }

  // KP2C uses its wooden two-blade mesh in all three flight families. The full-size
  // exteriors carry the separate, phase-tagged sweeps used by Operations. Another pilot's aircraft
  // (동시 접속 비행, peer_aircraft.js) has rotors made the same way as this one's.
  propellersFor(model, getModel, scene = this.map.scene) {
    const C = this.C;
    if (model.aam_rotors) {
      const seat = model.cockpit ? {dress: withSeatGlass, uniforms: seatGlassUniforms(C)} : {};
      return new PracticePropellers(new RotorObservationPose(C, model.aam_rotors), getModel, scene,
        model.id === 'kp2a' ? new WindscreenWiper() : null,
        model.id === 'kp2a' ? null : entityRotorExposure(C, model.aam_rotors, {scene, ...seat}));
    }
    const optics = this.vdt || model.id === 'kp2_mini' ? {
      bladeCount: model.rotor_blades, exposure: rotorExposure,
      airframeUniforms:airframeUniforms(C,scene),finishFunction:kp2cFinishFunction,
      shutterFunction:rotorShutterFunction,
      vertexShader: model.rotor_blur === false ? overheadVertexShader : undefined,
      shader: model.rotor_blur === false ? KP2A_SHADER : undefined,
    } : sweepOptics(C, model.rotor_optics, scene);
    // Untagged practice exteriors keep solid blades. Never read their UVs as drone shaft indices.
    const solid = model.electric_design || model.aam_practice;
    const seat = solid && model.cockpit;
    const rig = new DronePropellers(C, model.propellers, optics, optics ? null : {
      uniforms: {...aircraftWeatherUniforms(C, scene), ...(seat && seatGlassUniforms(C))},
      dress(source) {
        const exterior = withAircraftFinish(solid ? undefined : source, {shell: true, blades: !solid});
        return seat ? withSeatGlass(exterior) : exterior;
      },
    });
    if (rig.optics?.shader === KP2A_SHADER) bindPaneView(rig.shader,scene);
    return rig;
  }

  // Both KP-2A exteriors publish the rotor sweeps and landing gear in their flight_visual record.
  loadAirframeRig(model) {
    this.rigRequest?.abort();
    this.gear = this.gearSpec = null;
    if (this.vdt) this.sweepSpec = this.sweepModel = null;
    this.gearDrop = 0;
    this.gearMemory = {};
    if (!this.vdt && !model.aam_rotors) return;
    const request = this.rigRequest = new AbortController();
    const url = new URL('asset.json', new URL(model.model_url, document.baseURI));
    fetch(url, {signal: request.signal}).then(response => response.ok ? response.json() : null).then(asset => {
      if (request.signal.aborted || this.closed) return;
      // Flown elsewhere than at Jamsil the shared rig attaches its own sweeps (PracticePropellers).
      if (this.vdt) this.sweepSpec = asset?.flight_visual?.rotors?.nodes?.filter(part => part.blur_node);
      const spec = asset?.flight_visual?.landing_gear;
      if (spec?.kind === 'wheels' || spec?.kind === 'skid') this.gearSpec = spec;
    }).catch(() => { /* The solid blades and the authored gear remain visible while the rig is unavailable. */ });
  }

  // The drawn aircraft's Cesium model, once it is ready (ModelVisualizer gives it the entity as its id).
  droneModel() {
    const known = this.droneModelPrimitive;
    if (known && !known.isDestroyed?.() && known.id === this.drone && known.ready) return known;
    const primitives = this.map.scene.primitives;
    for (let index = 0; index < primitives.length; index++) {
      const primitive = primitives.get(index);
      if (primitive.id === this.drone) return (this.droneModelPrimitive = primitive).ready ? primitive : null;
    }
    return null;
  }

  // This frame's gear: struts, links, wheels and light set on the model. Returns how far (m) the body is lowered
  // onto its struts. The flight model reports each of its four contacts' load against what it carries parked
  // (right front, left front, right rear, left rear: kp2a_v04.xml); the nose strut takes the front pair's, each
  // main strut its side's rear one, a skid all four. Without that report a leg on the ground carries its static
  // share and a touchdown presses it by the sink rate, as in AAM.
  updateGear(state, dt) {
    const spec = this.gearSpec, model = spec ? this.droneModel() : null;
    if (!model) return 0;
    if (this.gear?.model !== model) {
      const gear = new GearPose(this.C, spec, this.model.visual_scale ?? 1);
      gear.model = model;
      this.gear = gear.attach(model) ? gear : null;
      if (this.gear?.lamps) this.propellers?.yieldWiper?.();
      this.gearMemory = {};
    }
    if (!this.gear) return 0;
    const memory = this.gearMemory, wow = Boolean(state.grounded), load = state.vdt?.gear_load;
    const touchdown = wow && memory.wow === false;
    const sink = touchdown ? Math.max(0, -(memory.climb ?? 0)) : 0;
    let loads = null;
    if (Array.isArray(load) && load.length === 4 && load.every(Number.isFinite)) {
      const [rightFront, leftFront, rightRear, leftRear] = load, all = (rightFront + leftFront + rightRear + leftRear) / 4;
      loads = {};
      for (const leg of spec.legs) {
        loads[leg.name] = leg.name === 'nose' ? (rightFront + leftFront) / 2 : leg.name === 'main_R' ? rightRear
          : leg.name === 'main_L' ? leftRear : all;
      }
    }
    // The turn rate as reported, else off the heading: the nose wheel steers into a taxi turn either way.
    const heading = state.heading_deg, nose = heading * Math.PI / 180, turned = (heading - memory.heading + 540) % 360 - 180;
    if (dt > 0 && Number.isFinite(turned)) {
      memory.yaw = (memory.yaw ?? 0) + (turned / dt - (memory.yaw ?? 0)) * (1 - Math.exp(-dt / .35));
    }
    // The step drawn since the last frame, for the wheels.
    const turn_rad = turned * Math.PI / 180;
    const drawn = dt > 0 && {ahead_m: alongNose(memory, state.north_m, state.east_m, 0, nose - turn_rad / 2), turn_rad};
    if (dt > 0 || memory.heading === undefined) Object.assign(memory, {heading, x: state.north_m, y: state.east_m, z: 0});
    const north = state.north_mps ?? 0, east = state.east_mps ?? 0;
    memory.wow = wow;
    memory.climb = state.climb_mps;
    const speed = wow ? Math.hypot(north, east) : 0, backs = north * Math.cos(nose) + east * Math.sin(nose) < 0;
    const drop = this.gear.update(dt, {wow, touchdown, sink_mps: sink, speed_mps: speed && backs ? -speed : speed, drawn, loads,
      yaw_rate_rad_s: (state.vdt?.rates_deg_s?.[2] ?? memory.yaw ?? 0) * Math.PI / 180,
      light: wow ? speed > .4 : ['takeoff', 'landing', 'return_descend'].includes(state.phase)});
    return drop * (this.model.visual_scale ?? 1);
  }

  // How high the wheels are above the surface. The flight model's height is its body's above where it rests parked,
  // with its contacts pressed into the ground by their parked compression: on the wheels that is the struts' work
  // (drawn by the gear), and in the air the wheels are that much lower than the height says.
  wheelHeight(state) {
    const pressed = state.vdt?.gear_compression_m, load = state.vdt?.gear_load;
    if (Array.isArray(pressed) && Array.isArray(load)) {
      const rests = pressed.map((c, i) => load[i] > .2 ? c / load[i] : NaN).filter(Number.isFinite);
      if (rests.length) this.gearRest = rests.reduce((a, b) => a + b, 0) / rests.length;
    }
    if (!this.gearSpec || !Number.isFinite(this.gearRest)) return state.altitude_m;
    return state.grounded ? 0 : Math.max(0, state.altitude_m - this.gearRest);
  }

  selectPilotEye(model) {
    this.cockpitRequest?.abort();
    this.trimmedCabin=null;
    this.gateProfile=null;
    this.bodyCorners=null;
    this.seatAspect = null;
    const [forward, up] = model.camera_offset_m;
    // The uncrewed aircraft uses a level virtual eye at its camera mount, in flight-frame metres.
    this.pilotView = fixedPilotView(this.C, {eye: [forward, up, 0], forward: [1, 0, 0], up: [0, 1, 0]});
    this.cockpitSeat = null;
    this.mount = null;
    this.pilotHead?.take('pilot', {eye: [forward, up, 0], forward: [1, 0, 0], up: [0, 1, 0]});
    this.drone.show = this.view !== 'pilot';
    if (model.id !== 'kp2a_v04' && !model.cockpit) return;
    // The record of the seat comes with an own design; an aircraft of the program has it in the asset.json beside its model.
    const own = typeof model.cockpit === 'object' ? model.cockpit : null;
    const request = this.cockpitRequest = new AbortController();
    const url = new URL('asset.json', new URL(model.model_url, document.baseURI));
    const record = own ? Promise.resolve({cockpit: own})
      : fetch(url, {signal: request.signal}).then(response => response.ok ? response.json() : null);
    record.then(asset => {
      if (request.signal.aborted || this.closed) return;
      this.setBodyBounds(asset?.display?.extent);
      this.gateProfile=asset?.cockpit;
      this.mount = onboardMount(asset?.cockpit);
      const profile = fittedCockpit(asset?.cockpit);
      const seat = fixedPilotView(this.C, profile, model.visual_scale);
      if (seat) {
        this.pilotView = seat;
        this.hasCabin = true;
        // The seat's displays and switches are the AAM cockpit's own, the same in every way an
        // AAM aircraft is flown (single flight, multi flight and this room). Only the cabin's
        // baked light is still switched here.
        this.cockpit = new EmbeddedCockpit({C: this.C, viewer: this.map, host: this.map.container,
          Camera: CockpitCamera, Stick: CockpitStick, Throttle: CockpitThrottle, screenCorners, screenTransform, document, setPanelState: applyPanelState});
        this.cockpitSeat = {profile, assetId: model.id, scale: model.visual_scale ?? 1};
        this.seatAspect = null;
        this.cabinLight = new CabinLight(this.C, this.vdt ? this.propellers.shader : null);
        // Practice rigs own their rotor exposure and weather shader for the whole flight, an own design its materials.
        this.cabinLight.keepShader = !this.vdt;
        this.onCabin?.(panelSurfaces(profile).map(surface => surface.id));
        this.drone.show = true;
      }
    }).catch(() => { /* The virtual eye also works when the cabin profile is unavailable. */ });
  }

  async anchorArrivalPad(scenario) {
    await this.environment;
    if (this.closed || this.scenario !== scenario) return;
    const C = this.C, pad = scenario.waypoints.at(-1);
    const where = C.Cartographic.fromCartesian(this.toWorld(pad.north_m, pad.east_m, 0));
    const provider = this.map.scene.terrainProvider;
    let height = this.map.scene.globe.getHeight(where);
    const point = new C.Cartographic(where.longitude, where.latitude);
    try {
      if (provider?.availability) height = (await C.sampleTerrainMostDetailed(provider, [point]))[0].height;
      else if (Number.isFinite(provider?.metadata?.max_level)) {
        height = (await C.sampleTerrain(provider, provider.metadata.max_level, [point]))[0].height;
      } else if (provider instanceof C.EllipsoidTerrainProvider) height = 0;
    } catch { /* Use the drawn ground when the detailed tile is unavailable. */ }
    if (this.closed || this.scenario !== scenario) return;
    this.arrivalDatum = {north:pad.north_m, east:pad.east_m, lengthSquared:pad.north_m**2 + pad.east_m**2,
      offset:(Number.isFinite(height) ? height : this.groundHeight) - where.height};
    this.setScenario(scenario, this.scenarioIndex);
  }

  setScenario(scenario, index = 0) {
    const changed = this.scenario !== scenario;
    const seoul = scenario.id === 'seoul_route' || scenario.procedure === 'seoul_route';
    this.scenario = scenario;
    this.arrivalPoint=null;
    this.vertiports?.setFlight({route: seoul});
    this.scenarioIndex = null;
    if (changed) {
      this.arrivalDatum = null;
      // A deck site needs no datum for its arrival: every height is drawn above the surface under it.
      if (seoul && !this.decks) this.anchorArrivalPad(scenario);
    }
    for (const marker of this.markers) this.map.entities.remove(marker);
    this.markers = [];
    this.waypoints = [];
    const C = this.C;
    const cyan = C.Color.fromCssColorString('#84eaf8');
    if ((this.site.runway || seoul) && scenario.waypoints.length) {
      const path = scenario.ground_track ?? scenario.departure_paths?.[this.model?.id] ?? [[0, 0, .25], ...scenario.waypoints.map(
        ({north_m, east_m, altitude_m}) => [north_m, east_m, altitude_m])];
      if (seoul) {
        const pad = scenario.waypoints.at(-1), radius = this.site.pad_radius_m;
        this.arrivalPoint=this.toWorld(pad.north_m,pad.east_m,.12);
        const height = scenario.waypoints[0].altitude_m;
        if (!scenario.ground_track) {
          path.splice(1, 0, [0, 0, height]);
          path.splice(-1, 0, [pad.north_m, pad.east_m, height]);
        }
        const ring = Array.from({length:49}, (_, i) => this.toWorld(
          pad.north_m + radius * Math.cos(i * Math.PI / 24), pad.east_m + radius * Math.sin(i * Math.PI / 24), .12));
        this.markers.push(this.map.entities.add({polyline:{positions:ring, width:2.5, material:C.Color.fromCssColorString(STAGE_COLORS.landing)}}));
      }
      // Between two vertiports the way is drawn as the map draws a flight's, in the colours of its stages.
      const world = ([north, east, altitude]) => this.toWorld(north, east, Math.max(.25, altitude));
      if (seoul) for (const {stage, points} of flightStages(path)) this.markers.push(this.map.entities.add({polyline: {
        positions: points.map(world), width: PATH_WIDTH, material: C.Color.fromCssColorString(STAGE_COLORS[stage]).withAlpha(.9),
        arcType: C.ArcType.NONE,
      }}));
      else this.markers.push(this.map.entities.add({polyline: {
        positions: path.map(world),
        width: 1.5, material: new C.PolylineDashMaterialProperty({color: cyan.withAlpha(.62), dashLength: 16}),
      }}));
    }
    for (const [at, waypoint] of scenario.waypoints.entries()) {
      if (scenario.id === 'precision') continue;
      const position = this.toWorld(waypoint.north_m, waypoint.east_m, waypoint.altitude_m);
      const marker = this.map.entities.add({position, point: {
        color: cyan.withAlpha(.38), outlineColor: C.Color.BLACK.withAlpha(.6),
        outlineWidth: .5, pixelSize: 7,
      }, label: {
        text: String(at + 1), font: '600 14px system-ui', style: C.LabelStyle.FILL_AND_OUTLINE,
        outlineWidth: 3, fillColor: C.Color.WHITE, showBackground: true,
        backgroundColor: C.Color.fromCssColorString('#112532').withAlpha(.85),
        pixelOffset: new C.Cartesian2(17, -2), distanceDisplayCondition: new C.DistanceDisplayCondition(0, 520),
      }, polyline: {
        show: false, arcType: C.ArcType.NONE,
        positions: [this.toWorld(waypoint.north_m, waypoint.east_m, .05), position],
        width: 1.4, material: new C.PolylineDashMaterialProperty({color: cyan.withAlpha(.7), dashLength: 14}),
      }});
      this.markers.push(marker);
      this.waypoints[at] = marker;
    }
    this.setWaypoint(index);
  }

  // Passing a waypoint changes two highlights. The route and its labels can
  // keep their Cesium geometry buffers throughout the flight.
  setWaypoint(index) {
    if (index === this.scenarioIndex) return;
    const cyan = this.C.Color.fromCssColorString('#84eaf8');
    for (const [at, active] of [[this.scenarioIndex, false], [index, true]]) {
      const marker = this.waypoints[at];
      if (!marker) continue;
      marker.point.color = cyan.withAlpha(active ? .9 : .38);
      marker.point.outlineWidth = active ? 1.5 : .5;
      marker.point.pixelSize = active ? 12 : 7;
      marker.polyline.show = active;
    }
    this.scenarioIndex = index;
  }

  // Another place in the cabin (cockpit_camera.js cabinPlaces), behind the same curtain as the way in.
  setSeat(place, time) {
    const seat = this.cockpitSeat;
    if (!seat || this.view !== 'pilot' || !this.pilotHead) return;
    const take = () => {
      if (this.closed || this.cockpitSeat !== seat) return;
      const eye = fixedPilotView(this.C, seat.profile, seat.scale, 0, place === 'overhead' ? 'pilot' : place);
      if (!eye || !this.pilotHead.take(place, seat.profile)) return;
      this.pilotView = eye;
      this.seatAspect = this.fovAt = null;
      this.onSeat?.(place);
    };
    if (this.cockpit && this.renderedAt !== null && !this.reducedMotion) this.cockpit.cover(take, time);
    else take();
  }

  setView(view, time, covered = false) {
    if (this.cockpit && !covered) {
      // To and from the seat behind the map cockpit's curtain; the onboard camera has a picture of its own.
      if (this.view !== view && (view === 'pilot' || this.view === 'pilot') && view !== 'fpv' && this.view !== 'fpv' &&
          this.renderedAt !== null && !this.preparing && !this.reducedMotion) {
        this.cockpit.cover(() => this.closed || this.setView(view, time, true), time);
        return;
      }
      this.cockpit.uncover();
    }
    if (this.view === view) return;
    if (this.city) for (const layer of this.buildings) layer.releaseFlightView();
    this.viewAt = time;
    const seatChange = view === 'pilot' || this.view === 'pilot';
    if (this.renderedAt !== null && view !== 'fpv' && this.view !== 'fpv' && !seatChange && !this.reducedMotion) {
      const C = this.C, camera = this.map.camera;
      this.transition = {time, position: C.Cartesian3.clone(camera.positionWC),
        direction: C.Cartesian3.clone(camera.directionWC), up: C.Cartesian3.clone(camera.upWC)};
    } else {
      this.transition = null;
    }
    if (view === 'chase') this.chaseOrbit?.arrive(this.pose?.grounded === false);
    const parkedAtPilot = view === 'fpv' && this.view === 'ground';
    if (this.view === 'pilot') {
      this.cockpit?.leave();
      this.cabinLight?.hide();
      lookThroughGlass(this.aircraftShader, false);
      if (this.cockpit) applyPanelState(this.droneModel(),{inside:false});
    }
    this.view = view;
    if (!this.transition) for (const world of this.sky?.worlds ?? []) world?.exposure?.another?.();
    // The way in is always to the pilot's own seat.
    if (view === 'pilot' && this.cockpitSeat && this.pilotHead?.place !== 'pilot') {
      this.pilotView = fixedPilotView(this.C, this.cockpitSeat.profile, this.cockpitSeat.scale);
      this.pilotHead.take('pilot', this.cockpitSeat.profile);
      this.seatAspect = null;
      this.onSeat?.('pilot');
    }
    this.airflow?.reset();
    if (this.drone) this.drone.show = view !== 'pilot' || this.hasCabin;
    // Cesium's default one-metre lift moves the eye after setView even with
    // input disabled. The orbit already samples the ground under its own eye,
    // which is often below a metre when tracking a small aircraft.
    this.map.scene.screenSpaceCameraController.enableCollisionDetection = view !== 'pilot' && view !== 'chase';
    if (seatChange) this.fovAt = null;
    this.feedAt = null;
    this.resetSight();
    // The onboard camera owns a separate viewer. The pilot's tiles and place
    // in the sweep survive that trip. Chase and top move the map itself.
    if (view === 'ground') {
      if (!this.pilotViewParked) this.lookRound();
    } else if (parkedAtPilot) this.surround.suspend();
    else this.surround.stop();
    this.pilotViewParked = parkedAtPilot;
  }

  // The city of every page (platform/web/view_settings.js `buildings`): whether it stands, and how strongly it is drawn.
  setBuildings({shown = true, opacity = 1} = {}) {
    const other = shown !== this.buildingsShown;
    this.buildingsShown = shown;
    for (const layer of this.buildings) layer.setAppearance({shown, opacity});
    if (other) this.lookRound();
  }

  // What the page marks in the picture (platform/web/map_marks.js) and how large it writes names.
  setMarks(marks, scale = 1) {
    this.marks = marks;
    this.vertiports?.setMarks(marks, scale);
    void this.sky?.worlds?.[0]?.names?.setEnabled(marks.places !== false);
    if (this.peers) this.peers.names = marks.labels;
    for (const viewer of [this.map, this.feed]) viewer.scene.requestRender();
  }

  beginGate(walks,carriers) {
    if (walks) this.gateScene = new GateScene(this,walks,carriers);
  }

  clearFlight() {
    this.gateScene?.destroy();
    this.gateScene=null;
    this.wash?.destroy();
    this.trail?.clear();
    this.airflow?.reset();
    this.resetSight();
    this.propellers?.reset();
    if(this.propellers?.snowCover){
      const previous=this.propellers.snowCover;
      previous.sheltered=previous.exposed=previous.burst=0;
      this.propellers.snowCover=null;
    }
    // A new flight starts parked: its first report sets the struts, not a touchdown.
    this.gearMemory = {};
    this.gearRest = undefined;
  }

  resetSight() {
    this.lastGroundPose = null;
    this.sightRays = null;
    this.sightDepth = null;
  }

  lookAt(camera, destination, target, time, cameraUp) {
    const C = this.C;
    const unit = new C.Cartesian3();
    const normal = C.Cartesian3.normalize(destination, new C.Cartesian3());
    const direction = C.Cartesian3.normalize(C.Cartesian3.subtract(target, destination, unit), unit);
    const horizontal = C.Cartesian3.cross(direction, normal, new C.Cartesian3());
    const up = cameraUp ?? C.Cartesian3.normalize(C.Cartesian3.cross(horizontal, direction, horizontal), horizontal);
    if (this.transition) {
      const last = this.transition;
      const t = Math.min(1, Math.max(0, (time - last.time) / 740)), ease = t * t * (3 - 2 * t);
      C.Cartesian3.lerp(last.position, destination, ease, destination);
      if (C.Cartesian3.dot(last.direction, direction) > -.98) {
        C.Cartesian3.normalize(C.Cartesian3.lerp(last.direction, direction, ease, direction), direction);
        C.Cartesian3.normalize(C.Cartesian3.lerp(last.up, up, ease, up), up);
      }
      if (t === 1) this.transition = null;
    }
    camera.setView({destination, orientation: {direction, up}});
  }

  fieldCamera(camera) {
    // Seed the nearby terrain tiles in each viewer before showing the low camera and its horizon.
    camera.setView({destination: this.toWorld(0, 0, 96),
      orientation: {heading: 0, pitch: -this.C.Math.PI_OVER_TWO, roll: 0}});
  }

  // The angle the pilot chose for their own view (the studio's slider); the cameras are not affected.
  setGroundFov(degrees) {
    this.groundFov = clampGroundFov(degrees, this.vdt);
    // Round again with this angle first. What an earlier round brought in is still there, so the
    // looks already made pass at once.
    if (this.surroundFov !== clampGroundFov(this.groundFov)) this.lookRound();
  }

  // A person sees wide; the chase and overhead cameras keep the narrower picture (drone_view_angle.js).
  fitAngle(time) {
    const seconds = this.fovAt === null ? 0 : Math.max(0, time - this.fovAt) / 1000;
    this.fovAt = time;
    this.fovStep = seconds;
    this.fovDeg = easedFov(this.fovDeg, this.view, seconds, this.reducedMotion, this.groundFov,
      this.pilotHead?.fov || this.pilotFov, this.vdt);
    if (this.view !== 'ground') this.glass?.forget();
    else if (this.glass && this.pose) {
      const {pilot} = this.site, {pose} = this;
      const distance = Math.hypot(pose.north_m - pilot.north_m, pose.east_m - pilot.east_m, pose.altitude_m - (pilot.height_m ?? 1.6));
      this.fovDeg = this.C.Math.toDegrees(this.glass.step(this.model.span_m, distance, this.C.Math.toRadians(CAMERA_FOV_DEG), this.reducedMotion ? 10 : seconds));
    }
    const lens=this.map.camera.frustum;
    lens.fov = this.C.Math.toRadians(this.fovDeg);
    // In the seat the screens stand beside an open window, not under it (drone_studio.js measures the free part).
    const middle = this.view === 'pilot' && (this.pilotHead?.place ?? 'pilot') === 'pilot' ? this.seatMiddle ?? 0 : 0;
    this.seatShift = easeMiddle(this.seatShift, middle, this.reducedMotion ? 0 : seconds);
    shiftLens(this.C, lens, this.seatShift);
  }

  // 상공: so many lengths of the aircraft above it, as on the map (watch_view.js); the wheel, two fingers and the buttons
  // set it. A runway is seen whole from above.
  overview(factor) {
    const {runway} = this.site, size = this.model.span_m;
    this.overAt ??= {asked: overHeight(size), shown: overHeight(size), time: null};
    if (runway) return;
    if (factor > 0) this.overAt.asked = overHeight(size, this.overAt.asked * factor);
    else this.overAt.asked = overHeight(size);
  }


  monitorCamera(state, time) {
    const {site, map, C} = this;
    this.fitAngle(time);
    if (this.view === 'pilot') {
      const {aspectRatio} = map.camera.frustum;
      if (this.cockpit && this.seatAspect !== aspectRatio) {
        this.seatAspect = aspectRatio;
        this.pilotHead.showScreens(this.cockpitSeat.profile, aspectRatio, this.pilotFov ?? this.fovDeg);
      }
      const eye = this.pilotView(this.pilotMatrix, this.pilotHead?.advance(time, this.reducedMotion));
      map.camera.setView({destination: eye.position, orientation: {direction: eye.direction, up: eye.up}});
      if (this.cockpit && this.aircraftReady()) {
        // Panel lighting and the warning lamps follow the cockpit's own switches and state.
        this.cockpit.seat({...this.cockpitSeat, model: this.droneModel(), matrix: this.pilotMatrix, place: this.pilotHead.place});
        this.cabinLight.update(this.drone.model, this.cockpit.panelLight);
        lookThroughGlass(this.aircraftShader, true, 1);
        this.cockpit.update(state, time, this.scenario, this);
      }
      return;
    }
    const {north_m: n, east_m: e, altitude_m: height} = state;
    const width = this.model.span_m;
    if (this.view === 'top') {
      const runway = site.runway;
      const [centerN, centerE] = runway && state.grounded ? runwayPoint(site, runway.length_m / 2) : [n, e];
      if (!this.overAt) this.overview();
      const over = this.overAt;
      over.shown = this.reducedMotion || over.time === null ? over.asked : overEased(over.shown, over.asked, Math.min(.1, Math.max(0, time - over.time) / 1000));
      over.time = time;
      const cameraHeight = height + (runway ? runway.length_m * 1.85 : over.shown);
      const destination = this.toWorld(centerN, centerE, cameraHeight);
      const north = C.Cartesian3.normalize(C.Cartesian3.subtract(
        this.toWorld(centerN + 1, centerE, cameraHeight), destination, new C.Cartesian3()), new C.Cartesian3());
      this.lookAt(map.camera, destination, this.toWorld(centerN, centerE, height), time, north);
      return;
    }
    if (this.view === 'chase') {
      // The eye and the point it turns round are carried on the aircraft's own lift, so they move with it as one.
      // (Each was put on the ground under itself: where that differed, the aircraft bobbed in the picture.) Only
      // the ground under the eye still keeps the eye above it.
      const lift = this.aircraftLift ?? 0;
      // Held to the heading, the aircraft sits low in the clear band of the picture, and the heading the camera turns
      // with goes through the spring arm at the frame's time (drone_view_angle.js).
      const cover = this.chaseCover;
      const ground = this.gatePreview && gateCamera(this.chaseOrbit, this.gatePreview, state);
      this.chaseOrbit.fit?.(outsideFit(cover?.width, cover?.height, this.displays?.[0]?.profile?.touch));
      this.chaseOrbit.frame?.(ground ? 0 : map.camera.frustum?.fovy, cover?.height, cover);
      const eye = this.chaseEye = this.chaseOrbit.eye(state, time);
      if (ground) this.gateScene?.frameCarrier(eye,state,time);
      const drop = this.groundDrop(map, eye.north_m, eye.east_m);
      if (Number.isFinite(drop)) this.chaseOrbit.groundHeight = this.liftAt(eye.north_m, eye.east_m) - lift - drop;
      eye.up_m = Math.max(eye.up_m, this.chaseOrbit.groundHeight + this.chaseOrbit.view.floor);
      const pivot = eye.pivot;
      this.lookAt(map.camera, this.flatWorld(eye.north_m, eye.east_m, eye.up_m + lift),
        pivot ? this.flatWorld(pivot.north_m, pivot.east_m, pivot.up_m + lift) : this.dronePosition, time);
      return;
    }
    const pilot = site.pilot;
    const groundEye = this.toWorld(pilot.north_m, pilot.east_m, pilot.height_m);
    const lookDistance = Math.hypot(n - pilot.north_m, e - pilot.east_m);
    const targetHeight = height + Math.max(.25, .13 * width, 1.8 - lookDistance * .10);
    const target = lookDistance < .4 ? this.toWorld(n - .85, e + .1, targetHeight) : this.toWorld(n, e, targetHeight);
    this.lookAt(map.camera, groundEye, target, time);
  }

  feedCamera(state) {
    const {C, feed, model, mount} = this;
    feed.camera.frustum.fov = C.Math.toRadians(mount?.hfov_deg ?? model.camera_hfov_deg);
    const [forward, vertical] = mount?.position_m ?? model.camera_offset_m;
    if((this.vdt || mount) && state===this.pose && this.pilotMatrix) {
      // The camera is attached to the corrected body, not the local surface
      // several metres ahead. Tilt the optical axis in body space before roll.
      const x=forward,y=-(mount?.position_m[2]??0),z=vertical;
      const tilt=C.Math.toRadians(state.gimbal_deg??0),c=Math.cos(tilt),s=Math.sin(tilt);
      const frame=this.pilotMatrix;
      const destination=C.Matrix4.multiplyByPoint(frame,new C.Cartesian3(x,y,z),new C.Cartesian3());
      const direction=C.Matrix4.multiplyByPointAsVector(frame,new C.Cartesian3(c,0,s),new C.Cartesian3());
      const up=C.Matrix4.multiplyByPointAsVector(frame,new C.Cartesian3(-s,0,c),new C.Cartesian3());
      feed.camera.setView({destination,orientation:{direction,up}});
      return;
    }
    const heading = C.Math.toRadians(state.heading_deg);
    const bodyMounted = Boolean(this.site.runway || state.vdt || mount);
    const attitude = onboardAttitude(state, bodyMounted);
    const nosePitch = bodyMounted ? C.Math.toRadians(state.pitch_deg) : 0;
    const effectiveForward = forward * Math.cos(nosePitch) - vertical * Math.sin(nosePitch);
    const effectiveHeight = forward * Math.sin(nosePitch) + vertical * Math.cos(nosePitch);
    const destination = this.toWorld(state.north_m + effectiveForward * Math.cos(heading),
      state.east_m + effectiveForward * Math.sin(heading), Math.max(.09, state.altitude_m + model.clearance_m + effectiveHeight));
    feed.camera.setView({destination, orientation: {heading, pitch: C.Math.toRadians(attitude.pitch_deg),
      roll: C.Math.toRadians(attitude.roll_deg)}});
  }

  bodyAngles(state) {
    const {HeadingPitchRoll, Math: {toRadians}} = this.C;
    return new HeadingPitchRoll(toRadians(state.heading_deg - 90), toRadians(state.pitch_deg), toRadians(state.roll_deg));
  }

  // Camera requests can arrive while the observer window's animation loop is suspended.
  // Place the sensor scene from the requested flight report even in that case.
  cameraRigFrame(state, time) {
    const origin = this.toWorld(state.north_m, state.east_m, state.altitude_m + this.model.clearance_m);
    const angles = this.bodyAngles(state);
    this.castShadow(state, angles);
    this.showShadow(1);
    const air = sceneAir(state, this.wind, time);
    this.windsocks[1]?.update(air.seconds, air.wind);
    this.detail[1]?.setWind(air.wind);
    this.buildings[1].update(time);
    return this.C.Transforms.headingPitchRollToFixedFrame(origin, angles);
  }

  // Catalog axes are length X, height Y, span Z. The VDT rig is grounded
  // at the wheels and scaled by its own span, not the OpsSim catalog scale.
  setBodyBounds(extent) {
    if(!(extent?.x>0 && extent.y>0 && extent.z>0))return;
    const scale=this.model.span_m/extent.z;
    const halfLength=extent.x*scale/2,halfWidth=this.model.span_m/2,height=extent.y*scale;
    this.bodyCorners=[];
    for(const x of [-halfLength,halfLength])for(const y of [-halfWidth,halfWidth]){
      for(const z of [0,height])this.bodyCorners.push(new this.C.Cartesian3(x,y,z));
    }
    if(this.chaseOrbit)this.chaseOrbit.clearance=(this.model.clearance_m??0)+height/2;
  }

  // The two KP2A rigs keep the interior separate from the glass, doors,
  // landing gear and control surfaces. Keep the loaded rig, and avoid
  // submitting the seats and instrument panel for a small exterior view.
  fitCabinDetail(recording) {
    if (!this.hasCabin) return;
    let trim=false;
    if (this.detailRow.aircraft.watchedPixels>0 && this.view!=='pilot' && !recording && !this.preparing) {
      const {camera,canvas}=this.map;
      const range=this.C.Cartesian3.distance(camera.positionWC,this.dronePosition);
      const pixelsPerMetre=.5*canvas.clientHeight/(Math.tan(camera.frustum.fovy/2)*range);
      // A half-metre seat is under 14 CSS pixels here. Separate thresholds
      // prevent repeated switches while orbiting.
      trim=pixelsPerMetre>0 && pixelsPerMetre<(this.trimmedCabin?34:28);
    }
    if (!trim && !this.trimmedCabin) return;
    const model=this.droneModel();
    if (!model || (trim && model===this.trimmedCabin)) return;
    for (const name of ['AeroDT_Cabin','Cockpit_KP2A']) {
      const node=model.getNode(name);
      if (node) node.show=!trim;
    }
    this.trimmedCabin=trim?model:null;
  }

  // How far the eye is from the nearest vertiport (m), for the sound of the place.
  deckDistance() {return this.vertiports?.nearest(this.map.camera.positionWC)?.distance ?? null;}

  // The names of the vertiports and of the corridors for the picture about to be drawn: near by they keep clear of the
  // aircraft, of the pad it lands on and of the instruments.
  drawNames(time) {
    if (!this.vertiports) return;
    this.vertiports.drawNames(time, {position: this.dronePosition, taken: () => this.takenByFlight(),
      range: this.C.Cartesian3.distance(this.map.camera.positionWC, this.dronePosition)});
  }

  takenByFlight() {
    const {C,map,dronePosition}=this;
    const boxes=[],camera=map.camera,scene=map.scene;
    const focal=.5*scene.canvas.clientHeight/Math.tan((camera.frustum.fovy??camera.frustum.fov)/2);
    const project=C.SceneTransforms.worldToWindowCoordinates;
    const out=this.pinWindow??=new C.Cartesian2();
    if(this.view!=='pilot'){
      if(this.bodyCorners){
        let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
        const world=this.pinPoint??=new C.Cartesian3();
        for(const corner of this.bodyCorners){
          const p=project(scene,C.Matrix4.multiplyByPoint(this.pilotMatrix,corner,world),out);
          if(!p)continue;
          left=Math.min(left,p.x);top=Math.min(top,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);
        }
        if(Number.isFinite(left))boxes.push({left:left-6,top:top-6,right:right+6,bottom:bottom+6});
      } else {
        const p=project(scene,dronePosition,out);
        const r=6+Math.max(9,.55*this.model.span_m*focal/Math.max(C.Cartesian3.distance(dronePosition,camera.positionWC),.1));
        if(p)boxes.push({left:p.x-r,top:p.y-r,right:p.x+r,bottom:p.y+r});
      }
    }
    // Looked at through the cabin a name would stand on its wall or on somebody in it.
    else if((this.pilotHead?.place??'pilot')!=='pilot')boxes.push({left:-1e5,top:-1e5,right:1e5,bottom:1e5});
    if(this.arrivalPoint){
      const p=project(scene,this.arrivalPoint,out);
      if(p)boxes.push({left:p.x-16,top:p.y-16,right:p.x+16,bottom:p.y+16});
    }
    return this.overlayBounds?boxes.concat(this.overlayBounds):boxes;
  }

  // The first time on a computer a room opens with a plain air; the whole one takes over in one dissolve, as on the
  // operations map (globe.js). Not over a picture that is flown by or turned: there it would stand still for a moment.
  dissolveAir(index) {
    const viewer = [this.map, this.feed][index], state = this.pose, orbit = this.chaseOrbit;
    const turned = this.view === 'chase' && orbit && Math.abs((orbit.targetAzimuth ?? 0) - (orbit.azimuth ?? 0)) > .01;
    if (this.closed || this.preparing || this.transition || turned || (index === 1) !== (this.view === 'fpv') || this.view === 'pilot' ||
      state && !state.grounded && !state.paused) return;
    this.heldAir?.(true);
    this.heldAir = holdUntil(viewer, airIsWhole(() => this.sky.atmospheres[index]), {maxWidth: HAND ? 1024 : 4096});
  }

  // What only the room knows of one of its two scenes (world_layers.js PAGE).
  worldPage(index) {
    return {city: () => this.buildings[index], buildings: () => this.buildings[index].enabled, ports: () => this.vertiports?.layers[index] ?? null,
      stands: () => groundIn([this.map, this.feed][index].scene.globe), busy: () => Boolean(this.preparing || this.transition || this.terrainPressure)};
  }

  // What the world round the field needs for the picture one camera is about to draw (world_layers.js). It is built up
  // where a picture is looked at at full size: in the small monitor a tree is a few pixels.
  worldView(index) {
    const shown = index ? this.view === 'fpv' : this.view !== 'fpv', state = this.pose, seat = this.view === 'pilot';
    const flown = shown && state && !this.preparing && !this.transition;
    const flight = this.worldFlight ??= {};
    flight.flying = Boolean(flown && !state.paused && !state.grounded);
    flight.seconds = state?.time_s ?? 0;
    // Seen from outside, what is near it is not smeared. Followed, or looked down on, it is never lost in a cloud either.
    const outside = index === 0 && (this.view === 'chase' || this.view === 'top');
    flight.centre = index === 0 && !seat ? this.dronePosition : null;
    // As it is drawn: what is fixed to it is looked for there in the picture before (steady_picture.js).
    const body = flight.centre && this.droneOrientation ? this.C.Matrix4.fromTranslationQuaternionRotationScale(flight.centre, this.droneOrientation,
      this.C.Cartesian3.ONE, this.bodyMatrix ??= new this.C.Matrix4()) : null;
    flight.span = this.model?.span_m;
    // A pilot turning in the seat and a hand orbiting the aircraft both move in display time.
    const turning = seat && !index && this.pilotHead?.turning;
    const orbit = this.view === 'chase' && !index ? this.chaseOrbit : null, off = (aim, at) => Math.abs((aim ?? 0) - (at ?? 0));
    flight.hand = Boolean(turning) || Boolean(orbit) && (off(orbit.targetAzimuth, orbit.azimuth) > .2 || off(orbit.targetElevation, orbit.elevation) > .2 ||
      off(orbit.targetRange, orbit.range) > .02 * orbit.range || Boolean(orbit.wheelPixels));
    flight.gliding = Boolean(this.transition);
    flight.navigating = Boolean(shown && !this.preparing && (turning || flight.centre && (flight.hand || this.transition)));
    const input = this.worldInput ??= {};
    input.shown = shown;
    input.seconds = this.sky.elapsed;
    input.rings = this.buildings[index].deckFootprints;
    input.centre = outside ? this.dronePosition : null;
    input.flown = index === 1 || this.view !== 'ground';
    const camera = [this.map, this.feed][index].camera, photo = input.photo ??= {}, haze = input.haze ??= {};
    photo.camera = shown ? camera : null;
    photo.moving = flight.flying && this.view !== 'ground' && this.view !== 'top' || flight.navigating || Boolean(this.transition);
    haze.following = Boolean(input.centre);
    haze.range = input.centre ? this.C.Cartesian3.distance(camera.positionWC, input.centre) : 0;
    input.laid = this.sky.worlds[index]?.started || groundIn(this.sky.atmospheres[index].scene.globe);
    input.flight = flown || flight.navigating ? flight : null;
    input.body = body;
    input.span = flight.span;
    // The other pilots' aircraft go their own way through the picture. One on the ground begins above what it stands on.
    input.others ??= add => {
      for (const peer of this.peers?.peers.values() ?? []) if (peer.pose && peer.entity.show) {
        add(peer, peer.position, alongRadius(peer.model.span_m), peer.pose.grounded ? .1 - peer.body_m : -1e3);
      }
    };
    input.recording = Boolean(this.recordingNow);
    input.streaming = Boolean(this.terrainPressure);
    return input;
  }

  // Keep the measurement camera, ground operator, overhead view and
  // recordings clean. Only the main moving eye sees the slipstream.
  flightAir(state, time, wind, recording, underPressure, disks) {
    const cockpit = this.view === 'pilot';
    if (this.preparing || this.transition || this.fullResolutionFeed || recording ||
        (!cockpit && this.view !== 'chase')) return this.airflow.rest();
    // Away from a vertiport only a field with a known ground reference can raise dust.
    const field = !this.site?.deck && (this.flyingField || this.site?.field || this.site?.runway);
    const fieldHeight = field && state.altitude_m < 12 ? state.altitude_m + (this.model.clearance_m ?? 0) -
      (this.gearDrop ?? 0) - (this.rides ? this.riseUnder(state) : 0) : undefined;
    this.airflow.present(state, this.sky.atmospheres?.[0]?.shown ?? this.sky.parameters, time, {
      disks, fieldHeight, loose: Boolean(field && !this.site?.runway),
      source: this.model, seconds: state.time_s, cockpit, wind, underPressure, lean: this.detailRow.lean,
      range: cockpit ? 0 : this.C.Cartesian3.distance(this.map.camera.positionWC, this.dronePosition),
      rig: this.sky.atmospheres[0].lampFocus, decks: this.vertiports?.layers[0]?.pilotDetail?.ready,
    });
  }

  render(state, time, feedVisible, recording = false, deliveredRate = null) {
    if (this.closed || !this.model) return;
    // On a place whose ground is not level, everything drawn of the pose stands on the real surface.
    if (this.rides) state = this.shownOn(state);
    const {C, map, feed, model} = this;
    const speed = !this.preparing && !state.paused ? (state.playback_requested ?? 1) : 1;
    const underPressure = this.city && !this.preparing && this.monitor.underPressure(time);
    this.terrainPressure = underPressure && !recording;
    this.recordingNow = recording;
    this.adaptDisplay(time, recording);
    const allowSurround = speed<4 && !underPressure;
    const cityView = this.buildings[this.view === 'fpv' ? 1 : 0];
    this.mapGate.prepareCity(this.city && allowSurround && cityView.enabled &&
      (this.preparing || cityView.tileset?.tilesLoaded === false));
    // Give the launch pad the whole link. The surroundings are needed
    // above the pad, never at the expense of the first visible frame.
    const warmCity = !this.preparing && !this.transition && this.mapGate.level > 2 &&
      allowSurround && !state.grounded && state.altitude_m > 3;
    const trackSurround = allowSurround && this.vdt && this.view === 'ground' && !this.preparing && !this.surround.done;
    if (!allowSurround && this.surround.current) this.surround.suspend();
    const started = trackSurround ? performance.now() : 0;
    // Switch off preloading of every parent tile as a view leaves the field.
    const travelling = this.vdt || (this.city && state.distance_m > this.site.range_m);
    this.buildings[0].travel(travelling && this.view !== 'ground');
    // The onboard camera is the picture itself in its own view and the small monitor beside any other.
    this.buildings[1].asMonitor(!this.fullResolutionFeed && this.view !== 'fpv');
    // In a view that has just been chosen the ground comes first, then what stands on it.
    this.buildings.forEach((layer, i) => {
      if (layer.tileset) layer.tileset.aerodtGroundFirst = i === (this.view === 'fpv' ? 1 : 0) && !this.preparing &&
        time - this.viewAt < GROUND_FIRST_MS && !groundIn(layer.viewer.scene.globe);
      layer.update(time, recording, this.terrainPressure, this.monitor.measurement?.p50Ms);
    });
    const dt = this.renderedAt === null ? 0 : (time - this.renderedAt) / 1000;
    this.renderedAt = time;
    // The depth and camera still belong to the preceding ground picture.
    // Read before submitting the next one so the GPU can finish between frames.
    if (this.lastGroundPose && (!this.sightRays || time - this.sightRays.at > SIGHT_RAY_MS)) {
      this.measureSight(this.lastGroundPose, time);
    }
    this.pose = state;
    if (this.view === 'chase') this.chaseOrbit.advance(dt, this.reducedMotion);
    // The chase camera is set on this same lift, not on the ground under its own eye (monitorCamera). The body is
    // lowered onto its struts by the gear (updateGear), over wheels as high as the flight model has them.
    this.aircraftLift = this.decks ? this.aircraftLiftAt(state) : this.liftAt(state.north_m, state.east_m);
    this.gearDrop = this.updateGear(state, state.paused ? 0 : Math.min(.25, dt));
    this.dronePosition = this.flatWorld(state.north_m, state.east_m,
      (this.vdt ? this.wheelHeight(state) : state.altitude_m) + model.clearance_m + this.aircraftLift - this.gearDrop
      + (state.ground_service?.carrier?.lift_m ?? 0));
    const angles = this.bodyAngles(state);
    this.droneOrientation = C.Transforms.headingPitchRollQuaternion(this.dronePosition, angles);
    this.castShadow(state, angles);
    this.gateScene?.update(state);
    this.effects.seatPilot(state);
    // What the other pilots of a 동시 접속 비행 draw of this aircraft (peer_aircraft.js).
    this.sharedPose = sharedPose(this, state, time);
    if (this.vdt || this.mount || model.cockpit) {
      // The seat uses the flight frame (+X nose, +Z up), and so do the lamps and the air of the rotors on the ground
      // (own_aircraft_effects.js) in every view. The entity's mount correction below is for its GLB.
      C.Matrix4.fromRotationTranslation(C.Matrix3.fromQuaternion(this.droneOrientation, this.pilotRotation),
        this.dronePosition, this.pilotMatrix);
    }
    if (this.mountRotation) C.Quaternion.multiply(this.droneOrientation, this.mountRotation, this.droneOrientation);
    if (this.sweepSpec?.length) {
      const primitive = this.droneModel();
      if (primitive && primitive !== this.sweepModel) {
        this.propellers.attachSweeps(primitive, this.sweepSpec, C.Matrix4.IDENTITY);
        this.sweepModel = primitive;
      }
    }
    const spinRate = speed > 1 && Number.isFinite(deliveredRate) ? Math.min(deliveredRate, speed) : speed;
    this.propellers.advance(state.rotors_rpm, dt, state.paused, spinRate, state);
    const coating=showSnow(this.propellers,this.propellers.shader,state.time_s,
      this.sky?.atmospheres?.[0]?.shown??this.sky?.parameters,state,undefined,this.model?.id);
    if(coating?.visible)shedSnow(this.C,this.map.scene,this.droneModel(),coating,this.model.id);
    this.surfaces?.update(this.droneModel(), state, this.stick, state.paused ? 0 : Math.min(.25, dt) * spinRate);
    if (this.cockpit) poseHands(this.droneModel(), this.cockpit.fly(state, this.stick, dt, model.id, this.gear?.lamps));
    const air = sceneAir(state, this.wind, time);
    if (this.city) {
      air.seconds = this.sky.advance(state, air.wind, time);
    }
    for (const sock of this.windsocks) sock.update(air.seconds, air.wind);
    for (const detail of this.detail) detail.setWind(air.wind);
    const disks = this.effects.downwash(state, air.wind,
      !this.reducedMotion && !this.preparing && this.view !== 'fpv' && this.view !== 'pilot');
    // The naked eye sees the drone, not the line it has flown.
    this.trail.update(this.dronePosition, state,
      this.annotations && this.marks.paths !== false && this.view !== 'ground' && this.view !== 'pilot' && this.view !== 'fpv');
    // From the field's own ground being drawn, behind the loading screen too: the river is water
    // when the studio is shown, not a moment after.
    if (!this.warmingField) this.findWater(time);
    if (this.preparing || this.view !== 'fpv') {
      if (this.city) map.scene.useDepthPicking = this.view === 'ground' && !this.warmingField;
      // A look round the pilot, drawn first and drawn over by the frame's own picture below.
      // Hurried behind the loading screen, which is kept until it is done (prepare).
      if (allowSurround && this.view === 'ground' && !this.warmingField && !this.transition) this.surround.step(this.preparing);
      if (this.warmingField) this.fieldCamera(map.camera);
      else this.monitorCamera(state, time);
      this.showShadow(0);
      this.flightAir(state, time, air.wind, recording, underPressure, disks);
      // The other pilots, in this screen's own light and look (peer_aircraft.js).
      if (!this.warmingField) this.peers?.render(time, state.time_s);
      this.ownName?.follow();
      if(this.vdt)this.fitCabinDetail(recording);
      this.vertiports?.drawFacilities(0, time);
      if (!this.warmingField) this.drawNames(time);
      if (this.city) this.warmFlightView(0, state, warmCity && this.view !== 'ground', time);
      this.detail[0]?.update(air.seconds);
      map.resize();
      map.render();
      if (trackSurround) {
        const budget = Math.min(1000 / 30, this.monitor.periodMs ?? 1000 / 30);
        this.surround.observeFrame(performance.now() - started, budget, time);
      }
    }
    this.lastGroundPose = this.view === 'ground' && !this.warmingField ? state : null;
    this.sight = this.lastGroundPose ? this.projectSight(state) : null;
    // As the main picture the onboard camera is drawn every frame; as the small monitor, at its own rate.
    // (It was held to the monitor's 25 a second in both, which made the camera view the one that stuttered.)
    const preview = this.city && feedVisible && this.view !== 'fpv' && !this.preparing && !recording;
    this.monitor.wantedMs = preview && speed>=8 ? 125 : preview && speed>=4 ? 80 : 1000/MONITOR_FPS;
    if(this.feedAt===null && feedVisible)this.monitor.restart();
    const monitorDue = this.monitor.due(time, preview && this.feedAt !== null ? {
      elapsedMs: performance.now() - time, drawMs: this.previewDrawMs, sinceMs: time - this.feedAt, underPressure,
    } : null);
    if ((feedVisible || this.view === 'fpv') && (this.feedAt === null || this.view === 'fpv' || monitorDue)) {
      this.feedAt = time;
      const started = preview ? performance.now() : 0;
      if (this.warmingField) this.fieldCamera(feed.camera);
      else this.feedCamera(state);
      this.showShadow(1);
      this.vertiports?.followCamera(this.dronePosition, time);
      if (!this.warmingField) this.peers?.renderOnboard(time, state.time_s);
      this.vertiports?.drawFacilities(1, time);
      if (this.city) this.warmFlightView(1, state, warmCity && this.view === 'fpv', time);
      this.detail[1]?.update(air.seconds);
      feed.resize();
      feed.render();
      if (this.vdt || this.cockpit) {
        const frame = this.feedFrame ??= {canvas: feed.canvas};
        frame.gimbal = state.gimbal_deg;
        frame.time = state.time_s;
      }
      if (preview) {
        const spent = performance.now() - started;
        // The first upload after opening is not the steady cost of this camera.
        this.previewDrawMs = this.previewDrawMs ? .8 * this.previewDrawMs + .2 * spent : Math.min(spent,1000/60);
      }
    } else if (!feedVisible && this.view !== 'fpv') {
      this.feedAt = null;
      this.feedFrame = null;
      this.cockpitVideo = null;
      this.previewDrawMs = 0;
      this.readyFeed(state, time);
    }
    this.cpuMs = performance.now() - time;
  }

  // The onboard camera has a scene of its own, with its own ground and buildings, and those come only while it is drawn.
  // Asked for in flight it stood there without any ground for three seconds and with plain blocks for eight (2026-12-26).
  // While nobody looks at it, it is drawn unseen: eight times a second until all is in, then every two seconds. The first
  // look waits until the picture in front has what it needs. A handheld keeps the memory for the one picture it shows.
  get readiesFeed() { return Boolean(this.city && !HAND); }

  readyFeed(state, time) {
    if (!this.readiesFeed || this.preparing || this.transition || this.terrainPressure || state.paused) return;
    this.readyFrom ??= time;
    const {feed} = this, city = this.buildings[1], began = this.readiedAt !== undefined;
    if (!began && time - this.readyFrom < 6000 && !(this.buildings[0].settled && groundIn(this.map.scene.globe))) return;
    if (time - (this.readiedAt ?? -Infinity) < (this.feedReady ? 2000 : 125) || feed.canvas.clientWidth === 0) return;
    this.readiedAt = time;
    // Between two levels of the buildings nothing is on its way for a moment: all is in when ten looks in a row say so.
    const whole = city.settled && groundIn(feed.scene.globe) && (city.ready || !city.enabled);
    this.readyLooks = whole ? (this.readyLooks ?? 0) + 1 : 0;
    if (this.readyLooks >= 10 || time - this.readyFrom > 60000) this.feedReady = true;
    this.feedCamera(state);
    this.showShadow(1);
    this.peers?.renderOnboard(time, state.time_s);
    this.detail[1]?.update(sceneAir(state, this.wind, time).seconds);
    feed.resize();
    feed.render();
  }

  // The depth query uses the aircraft and camera from the same finished picture.
  measureSight(state, time) {
    const {C, map, model, site} = this;
    const scene = map.scene, pilot = site.pilot;
    const eye = this.toWorld(pilot.north_m, pilot.east_m, pilot.height_m);
    // The eye looks at the top of the airframe: a drone or aircraft standing on the ground is
    // seen over the grass in front of it, not hidden by the ground it stands on.
    const top = this.toWorld(state.north_m, state.east_m, state.altitude_m + model.clearance_m + .3);
    const distance = C.Cartesian3.distance(eye, top);
    const direction = C.Cartesian3.normalize(C.Cartesian3.subtract(top, eye, new C.Cartesian3()), new C.Cartesian3());
    const ray = new C.Ray(eye, direction);
    let blocked = false, background = 'sky';
    const look = point => {
      const d = C.Cartesian3.distance(eye, point);
      if (d < distance - Math.max(2, distance * .04)) blocked = true; else background = 'ground';
    };
    const ground = scene.globe.pick(ray, scene);
    if (ground) look(ground);
    // Buildings and shelters: read from the depth of the picture just drawn, which is the pilot's
    // own line of sight. (Picking along the ray drew the whole scene again off screen every time:
    // 10 to 44 ms each 0.4 s, and the pad's paint flickered in the two frames after it.)
    if (!blocked && scene.pickPositionSupported) {
      try {
        const project = C.SceneTransforms.worldToWindowCoordinates ?? C.SceneTransforms.wgs84ToWindowCoordinates;
        const at = project(scene, top);
        const canvas = scene.canvas;
        const inside = point => point && point.x >= 0 && point.y >= 0 && point.x < canvas.clientWidth && point.y < canvas.clientHeight;
        if (inside(at)) {
          const margin = Math.max(2, distance * .04);
          // Reading the depth back makes the page wait for the graphics card (2 to 3 ms here, more
          // on a slower one), so each look reads one point, turn about, and keeps the other's answer:
          // at the aircraft, where something nearer than it is in front of it; and just beside it,
          // where a surface further off is what it is seen against.
          const kept = this.sightDepth ??= {turn: 0, blocked: false, behind: false};
          if (kept.turn++ % 2 === 0) {
            const here = scene.pickPosition(at);
            kept.blocked = Boolean(here) && C.Cartesian3.distance(eye, here) < distance - margin;
          } else {
            const fovy = map.camera.frustum.fovy ?? map.camera.frustum.fov;
            const reach = Math.max(8, model.span_m / Math.max(.5, distance) / fovy * canvas.clientHeight * .5 + 6);
            const beside = new C.Cartesian2(at.x + reach, at.y - reach);
            const behind = inside(beside) ? scene.pickPosition(beside) : null;
            kept.behind = Boolean(behind) && C.Cartesian3.distance(eye, behind) > distance + margin;
          }
          if (kept.blocked) blocked = true;
          else if (kept.behind) background = 'ground';
        }
      } catch {
        // Depth cannot be read while the picture is being rebuilt; the next look tries again.
      }
    }
    this.sightRays = {at: time, blocked, background};
  }

  // Place the sight ring from the current frame even between occlusion readings.
  projectSight(state) {
    const {C, map, model, site} = this, scene = map.scene, pilot = site.pilot;
    const analysis = sightAnalysis({eye: pilot, sizeM: model.span_m, parameters: this.sky.parameters,
      drone: {north_m: state.north_m, east_m: state.east_m, altitude_m: state.altitude_m + model.clearance_m},
      blocked: this.sightRays?.blocked ?? false, background: this.sightRays?.background,
      groundHeightM: site.origin.orthometric_height_m ?? 0});
    const project = C.SceneTransforms.worldToWindowCoordinates ?? C.SceneTransforms.wgs84ToWindowCoordinates;
    const screen = project(scene, this.dronePosition);
    const fovy = map.camera.frustum.fovy ?? map.camera.frustum.fov;
    const pixels = analysis.arcmin / 60 * Math.PI / 180 / fovy * (scene.canvas.clientHeight || 1);
    return {...analysis, screen: screen ? {x: screen.x, y: screen.y} : null, pixels};
  }

  cameraCanvas(state = this.pose) {
    this.feedCamera(state);
    this.showShadow(1);
    this.vertiports?.drawFacilities(1, performance.now());
    this.detail[1]?.update(sceneAir(state, this.wind, this.renderedAt ?? 0).seconds);
    this.feed.forceResize();
    this.feed.render();
    return this.feed.canvas;
  }

  // The camera's window may have opened with this very press: the size of its picture is known a frame later.
  async feedShown() {
    for (let frame = 0; frame < 30 && !this.closed && this.feed.canvas.clientWidth === 0; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }

  async photograph(state, keepResolution) {
    const feed = this.feed;
    if (feed.canvas.clientWidth === 0) await this.feedShown();
    const prior = feed.resolutionScale;
    const display = this.displays?.[1];
    try {
      if (!keepResolution) {
        if (display) display.setCapture(1280, 5);
        else feed.resolutionScale = Math.min(5, Math.max(prior, 1280 / Math.max(1, feed.canvas.clientWidth)));
      }
      const canvas = this.cameraCanvas(state);
      const size = {width: canvas.width, height: canvas.height};
      const blob = await new Promise((resolve, reject) => canvas.toBlob(
        content => content ? resolve(content) : reject(Object.assign(new Error('카메라 프레임 저장 실패'), {message_en: 'Camera frame not saved'})), 'image/png'));
      return {blob, ...size};
    } finally {
      if (!this.closed && !keepResolution) {
        if (display) display.setCapture();
        else feed.resolutionScale = prior;
        feed.forceResize();
      }
    }
  }

  destroy() {
    this.gateScene?.destroy();
    this.gateScene=null;
    if (this.closed) return;
    this.closed = true;
    this.surround.stop();
    this.heldAir?.(true);
    this.shadowRequest?.abort();
    clearTimeout(this.wholeTimer);
    for (const stop of this.lightingLinks ?? []) stop?.();
    this.viewPace?.destroy();
    for (const display of this.displays ?? []) display.destroy();
    this.mapGate.release();
    this.cockpitRequest?.abort();
    this.rigRequest?.abort();
    this.cockpit?.destroy();
    this.cabinLight?.destroy();
    for (const detail of this.detail) detail.destroy();
    for (const shadow of this.shadows) shadow.destroy();
    for (const shadow of this.gearShadows ?? []) shadow.destroy();
    for (const sock of this.windsocks) sock.destroy();
    this.wash?.destroy();
    this.peers?.destroy();
    this.ownName?.destroy();
    this.peers = this.ownName = null;
    this.trail.destroy();
    this.airflow.destroy();
    this.vertiports?.destroy();
    this.sky.destroy();
    for (const layer of this.buildings) layer.destroy();
    for (const campus of this.campuses) campus.destroy();
    // These two contexts belong to the flight room. Leaving them for GC
    // evicts the persistent dashboard map on repeated visits.
    releaseWidgetContext(this.feed);
    releaseWidgetContext(this.map);
    this.propellers?.destroy();
  }
}
