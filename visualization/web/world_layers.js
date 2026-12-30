// The world round a picture, layer by layer, put together in one place: the photographs on the ground, the water, the
// streets with their lamps and cars, the woods, the pitches and parking, the surveyed trees and the structures AeroDT
// modelled, the river buses, the far city and the houses the photo city lacks, the air over all of it, the short exposure
// of a camera that flies along, and the names of places.
//
// Two pages of one program show one Seoul: the operations map (globe.js) and the flight room (drone_sky.js), whose two
// cameras have a scene each. Until 2026-12-30 each of them made, fed and put away these layers in lines of its own, and
// what was added to one was missing in the other. Now every scene has one of these: a layer that is added here is added
// everywhere, and world_layers.test.mjs fails when one page hands its world something the other does not.
//
//  - `role` says what a scene is for, and so which layers it has (ROLES).
//  - How finely they are drawn is a row of the one table (detail_grades.js), handed in with setDetail.
//  - `page` holds what only the page knows, asked again and again: is this the flat map, is the relief on, which city.
//  - What changes with every picture comes with update().
//
// Presentation only: no flight, route or ground that a flight stands on is asked or changed here.
import {SceneAtmosphere} from './atmosphere_pass.js';
import {buildingRange} from './building_streaming.js';
import {CameraEnvironment} from './camera_environment.js';
import {CityInfill} from './city_infill.js';
import {CitySkyline} from './city_skyline.js';
import {detailFor} from './detail_grades.js';
import {FlightExposure, alongRadius} from './flight_exposure.js';
import {BARE_GLOBE, applyImageryStyle} from './globe_style.js';
import {GroundPlaces, setVegetationSeason, vegetationSeason} from './ground_trees.js';
import {Groves} from './groves.js';
import {NightRoads} from './night_roads.js';
import {PlaceLabels} from './place_labels.js';
import {Places} from './places.js';
import {RiverBuses} from './river_bus.js';
import {SteadyPicture} from './steady_picture.js';
import {StreetTraffic} from './street_traffic.js';
import {ROAD_SIZES} from './street_traffic_mesh_shapes.js';
import {TerrainWater} from './terrain_water.js';
import {coarseWorldImagery, loadImageryProvider} from './visual_asset_loader.js';
import {VWorldImagery} from './vworld_imagery.js';

export const WORLD_IMAGERY = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
export const PLACE_NAMES = 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer';
// Woods, surveyed trees and structures stand under an eye this high; above it a tree is less than a pixel.
export const HIGHEST_M = 6500;
// A handheld keeps the world of one picture: that of the view it left goes after so long.
const LEFT_MS = 1500;
// Cars and trees on ground whose photograph is still on its way look like toys on a table: it goes first, for so long.
const GROUND_FIRST_MS = 8000;
// Ground whose photograph has not come yet, by day in the look that has a sky over it. By night, and in the plain look, it
// is as dark as ever (globe_style.js).
const BARE_BY_DAY = '#74786a';
// For somebody who asked for less motion the cars and the river's boats stand where they are at this second.
const STILL_S = 6;
// How often it is worked out anew what the haze leaves worth loading.
const HAZE_MS = 200;

// `main`: a picture that is looked at. `lens`: the camera of an aircraft, which keeps its raw edges and reads no lettering.
// `monitor`: a small map beside another picture, where a tree is a few pixels. `window`: the same on ground that is copied
// from another picture (airframe_camera.js). `capture`: the ground and the plain air of a camera whose pictures are
// measured, not looked at.
const WHOLE = ['streets', 'traffic', 'skyline', 'infill', 'air', 'steady', 'exposure', 'survey', 'groves', 'places', 'buses', 'photos', 'water', 'names'];
export const ROLES = Object.freeze({
  main: Object.freeze(WHOLE),
  lens: Object.freeze(WHOLE.filter(name => name !== 'names' && name !== 'steady')),
  monitor: Object.freeze(['survey', 'photos']),
  window: Object.freeze(['survey']),
  capture: Object.freeze(['air', 'survey']),
});
// The class of each layer; a test hands in others.
export const PARTS = Object.freeze({streets: NightRoads, traffic: StreetTraffic, skyline: CitySkyline, infill: CityInfill, air: SceneAtmosphere,
  steady: SteadyPicture, exposure: FlightExposure, survey: GroundPlaces, groves: Groves, places: Places, buses: RiverBuses, photos: VWorldImagery, water: TerrainWater,
  names: PlaceLabels});
// What only the page knows, with the answers of a page that never leaves the globe.
const PAGE = Object.freeze({
  flat: () => false,        // the 2D map
  space: () => false,       // the look at the whole earth
  relief: () => true,       // the ground is drawn with its heights
  settled: () => true,      // the ground's own provider is in place
  buildings: () => true,    // the building switch
  stands: () => true,       // what is in view has its ground
  busy: () => false,        // the view moves, or waits for its ground
  height: null,             // metres over the ground, or the camera's own height
  city: () => null,         // the photo city: {cityFocus, surface, shown, setCityLight(parameters, level, realistic)}
  ports: () => null,        // the layer of the vertiports, for the lights the far blocks keep clear of
  season: look => look?.season ?? 'auto',   // 'auto' goes by the date of the viewer's clock (ground_trees.js)
});
// The layers that stand on the ground. A flight room makes them with the first picture that is looked at.
const STANDING = ['traffic', 'infill', 'groves', 'places', 'buses'];

export class WorldLayers {
  // `field`: a rectangle no road of the map is painted across; `home`: a place with a ground of its own; `beside`: this
  // scene is also drawn as the small picture beside another; `lazy`: what stands on the ground waits for the first picture
  // that is looked at; `edges`: the far city's edges are smoothed; `clearings`: rings kept free of trees and houses.
  constructor(C, viewer, {role = 'main', handheld = false, still = false, clearings = [], onStatus = () => {}, field = null, home = null,
    beside = false, lazy = false, edges = role === 'main', page = {}, restoreImagery, parts = PARTS} = {}) {
    Object.assign(this, {C, viewer, role, handheld, still, clearings, onStatus, home, beside, lazy, parts});
    this.page = {...PAGE, ...page};
    this.has = new Set(ROLES[role] ?? ROLES.main);
    // A small picture is drawn with the numbers of the lightest row until it is given another.
    this.detail = detailFor(this.has.has('air') ? 'auto' : 'low', null, {hand: handheld});
    this.frameMs = 33;
    this.shown = !lazy;
    const {scene} = viewer;
    const plain = this.restoreImagery = restoreImagery ?? (layer => applyImageryStyle(layer, scene.globe?.enableLighting));
    if (this.has.has('streets')) {this.streets = new parts.streets(C, viewer, {still}); this.streets.ownField = field;}
    if (!lazy) {this.start('traffic'); this.start('skyline'); this.start('infill');}
    if (this.has.has('air')) this.air = new parts.air(C, scene, {distanceEdges: edges, streets: this.streets ?? null, restoreImagery: plain, still,
      // The rain on a lens that is looked through is the rain of the map, whatever becomes of its edges.
      ...(role === 'lens' ? {drops: 15360} : {})});
    if (this.has.has('steady')) this.steady = new parts.steady(C, scene, {off: handheld});
    if (this.has.has('exposure')) this.exposure = new parts.exposure(C, scene, {off: handheld});
    if (!lazy) this.begin();
    if (this.has.has('photos')) this.photos = new parts.photos(C, viewer, {style: layer => this.dress(layer)});
    if (this.has.has('water')) this.water = new parts.water(C, viewer, {still, busy: () => this.page.busy()});
    if (this.has.has('names')) this.names = this.nameLayer();
  }

  // The packaged bare ground: the woods, the houses and what stands on places were made for its heights and stand on no other.
  get ground() {
    const provider = this.viewer.scene.terrainProvider, held = provider?.metadata;
    return held?.version && Array.isArray(held.bounds) && (provider.source ?? 'bare_earth') === 'bare_earth' ? {source: 'bare_earth', version: held.version} : null;
  }
  get height() { return this.page.height?.() ?? this.viewer.camera.positionCartographic?.height ?? Infinity; }
  // Whether the streets of the realistic look are drawn on the ground of a globe.
  get open() { return Boolean(this.shown && this.streets?.realistic && !this.page.flat() && !this.page.space()); }
  // Whether the woods are planted here, and the surveyed trees of a place stand back (ground_trees.js).
  serves() { return Boolean(this.shown && this.groves?.serves()); }
  // Whether the surveyed trees are wanted: in a small picture, and where these woods cannot stand.
  wantsSurvey(monitor = this.beside) {
    if (!this.has.has('groves')) return true;
    if (this.started) return !this.groves?.serves() && (this.shown || monitor);
    // The small picture that is opened to full size keeps the trees it has until the woods stand. A view that opens at
    // full size waits for the woods: the same trees are not planted twice.
    return monitor || this.shown && !this.ground;
  }

  // One layer, with everything it asks of the scene it stands in. The same for every page.
  start(name) {
    if (!this.has.has(name) || this[name]) return;
    const {C, viewer, handheld, still, parts, page} = this;
    const relief = () => !page.flat() && page.relief(), standing = () => Boolean(this.ground) && page.relief();
    if (name === 'traffic') this.traffic = new parts.traffic(C, viewer, {small: handheld, still});
    else if (name === 'skyline') this.skyline = new parts.skyline(C, viewer);
    else if (name === 'infill') this.infill = viewer.scene.primitives.add(new parts.infill(C, viewer, {shader: () => page.city()?.surface}));
    else if (name === 'survey') this.survey = new parts.survey(C, viewer, {home: this.home, error: this.detail.plants.trees,
      // The structures belong to the buildings; the surveyed trees stand while no woods do.
      enabled: () => page.buildings() && relief() && page.settled() && this.height < HIGHEST_M,
      streets: this.streets ? () => Boolean(this.ground && this.streets.realistic) : null, trees: () => this.wantsSurvey()});
    else if (name === 'groves') this.groves = new parts.groves(C, viewer, {handheld, rings: () => this.rings, bedRings: () => this.bedRings,
      look: () => this.air?.shown ?? this.air?.parameters, ground: () => this.ground,
      enabled: () => Boolean(this.shown && this.air?.active) && relief() && this.height < HIGHEST_M});
    else if (name === 'places') this.places = new parts.places(C, viewer, {handheld, still, season: () => vegetationSeason(C, viewer),
      enabled: () => this.open && page.relief(), standing});
    else if (name === 'buses') this.buses = new parts.buses(C, viewer, {handheld, enabled: () => this.open, standing});
  }
  begin() {
    this.started = true;
    for (const name of ['traffic', 'skyline', 'infill', 'survey', 'groves', 'places', 'buses']) this.start(name);
    this.setDetail(this.detail);
  }

  // The ground of a page: its photograph of the whole earth, or the packaged overview where that cannot be had (`whole` is
  // false), the national one over it, and the place with a ground of its own.
  open({base = null, whole = true, photo, overview, home} = {}) {
    if (home !== undefined) this.home = home;
    if (base) this.setBase(base, {photo: whole});
    if (photo) this.setSources({photo, overview});
    this.start('survey');
  }
  // The photograph of the whole earth. The national one lies on it (vworld_imagery.js), so the ground is never bare while
  // that arrives, and beyond the country there is still a ground.
  setBase(layer, {photo = true} = {}) {
    layer.aerodtRole = 'world_imagery';
    layer.aerodtGlobalPhoto = photo;
    this.dress(layer);
    this.photos?.apply(this.photos.source, {force: true});
  }
  // Which photograph draws the country (vworld_imagery.js VWORLD_SOURCES).
  setSources({photo, overview, force} = {}) {
    if (photo !== undefined) this.photos?.apply(photo, {...(overview === undefined ? {} : {overview}), ...(force ? {force} : {})});
  }
  // A layer of the ground wears the tones of the look, or its own without one.
  dress(layer) {
    if (this.air?.active) this.air.styleLayer(layer); else this.restoreImagery(layer);
  }
  nameLayer() {
    const {C, viewer} = this;
    return new this.parts.names({
      isReady: () => this.page.stands(),
      stableMs: 250,
      suspended: true,   // The names wait until the page has settled on its first view.
      load: async () => (await loadImageryProvider(() => C.ArcGisMapServerImageryProvider.fromUrl(PLACE_NAMES),
        () => Promise.reject(new Error('Place names unavailable')))).provider,
      attach: provider => {
        // Regional names only. Below terrain level 14 this layer would double the imagery requests to the same host for
        // street-level text that is unreadable at that size, and those requests compete with the tiles.
        const layer = new C.ImageryLayer(provider, {maximumTerrainLevel: 14});
        viewer.imageryLayers.add(layer);
        return layer;
      },
      detach: layer => viewer.imageryLayers.remove(layer, true),
      onStatus: status => this.onStatus('names', status),
    });
  }

  // {style, time, weather, season, quality} (scene_look.js); `tier` settles a quality of 'auto'. `efficient`: a display
  // that cannot keep its pace. The ground wears a water's surface in the look that has a sky to mirror.
  // `cut`: nothing of the last look is mixed in, for a picture that is covered while it changes.
  setLook(look, tier = 'medium', {efficient = this.detail.lean, water = true, cut = false} = {}) {
    setVegetationSeason(this.viewer, this.page.season(look));
    if (!this.air) return null;
    const parameters = this.air.apply(look, tier, {efficient, cut});
    if (water) this.water?.setEnabled(this.air.active);
    this.water?.setLight(parameters);
    this.sceneLight(this.air.shown ?? parameters);
    return parameters;
  }
  // One displayed exposure for the sky and its surroundings. Keep the pilot's wind on the water.
  sceneLight(shown) {
    this.displayedLight = shown;
    if (this.air.active) this.water?.surface?.setLight?.(shown);
    this.streets?.setLight(this.air.active && (!this.water || this.water.enabled) ? shown : null);
    // The look at the whole earth has a colour of its own under it (space_scene.js).
    if (this.streets && !this.page.space()) this.bare(this.air.active ? shown?.tones?.daylight ?? 0 : 0);
  }
  // The switch for the water's surface. The lamps' pools and the cars lie on the same drawn ground and go with it.
  setWater(enabled) {
    this.water?.setEnabled(enabled);
    this.streets?.setLight(enabled && this.air?.active ? this.air.shown ?? this.air.parameters : null);
  }
  bare(daylight) {
    const {C} = this, {globe} = this.viewer.scene, css = colour => C.Color.fromCssColorString(colour);
    if (C.Color && globe) globe.baseColor = C.Color.lerp(css(BARE_GLOBE), css(BARE_BY_DAY), Math.min(1, Math.max(0, daylight)), new C.Color());
  }
  // A row of detail_grades.js. The same row again changes nothing.
  setDetail(row) {
    if (!row) return;
    this.detail = row;
    this.survey?.setDetail?.(row.plants.trees);
    this.groves?.setDetail?.(row.plants.woods, {lean: false});
  }
  // `rings`: the outlines of the decks in this scene, where nothing is planted or raised, with the field's own clearings.
  setDecks({rings, deckFootprints} = {}) {
    if (this.decks === rings && this.rings) return;
    this.decks = rings;
    this.rings = this.clearings.length ? [...rings ?? [], ...this.clearings] : rings;
    // The photo cut can include a whole former stadium. Only the designed
    // landscaping uses the smaller outline of the building standing today.
    this.bedRings = deckFootprints ? [...deckFootprints, ...this.clearings] : this.rings;
  }
  // The photographs' own upkeep, by the camera the picture is seen through: which of the two is drawn from this height,
  // and the tiles right before a camera that moves.
  photograph(now, camera = this.viewer.camera, moving = false, height = this.viewer.camera.positionCartographic?.height) {
    const {photos, page} = this, space = page.space();
    if (!photos) return;
    // A flight down to a city has its photographs asked for from its first moment.
    const {scene} = this.viewer, arrival = scene.preloadFlightCullingVolume ? scene.preloadFlightCamera?.positionCartographic?.height : undefined;
    if (!space) photos.updateOverview(height, now, arrival);
    photos.prepareForeground(space || page.flat() ? null : camera, now, moving);
  }
  // The air pass draws the haze. The engine's own fog is never seen under it: it only decides what is worth loading in it.
  // `environment`: that of a page which keeps one for its city as well (camera_environment.js).
  haze(environment, height = this.height, extra = 0) {
    const {fog} = this.viewer.scene;
    if (!fog) return;
    const air = this.air?.fog(environment, height) ?? environment;
    fog.density = air.density;
    fog.visualDensityScalar = air.visualDensity;
    fog.screenSpaceErrorFactor = air.fogError + extra;
  }
  // Answers of the page that have changed for good.
  setShown(page = {}) { Object.assign(this.page, page); }

  // Once a picture, when the camera stands where it is drawn from.
  //   shown: looked at at full size   seconds: the clock of the streets and the river   laid: the ground's picture is in
  //   rings: outlines of the decks    centre, flown: the aircraft that is followed from outside; the view goes with one
  //   flight: what the short exposure needs, or nothing    streaming, flying, recording, paceMs, frameMs: how busy it is
  //   photo: {camera, moving} for the photographs' upkeep    haze: {range, following} of the subject; a page that has more to
  //   ask of either calls photograph() and haze() itself
  update(now, state = {}) {
    if (this.closed) return;
    const {air, streets, page} = this, {shown = true} = state;
    if (this.at !== undefined) this.frameMs += .1 * (Math.min(200, now - this.at) - this.frameMs);
    this.at = now;
    this.shown = shown;
    if (this.lazy) this.wait(now, state);
    if ('rings' in state) this.setDecks(state);
    this.fly(now, state);
    if (air?.shown && air.shown !== this.displayedLight) this.sceneLight(air.shown);
    const flat = Boolean(streets?.realistic && page.flat()), solid = Boolean(air?.active && air.stage?.ready && air.stage.enabled);
    const seconds = this.still ? STILL_S : state.seconds ?? now / 1000, night = streets?.level ?? 0, height = this.height;
    this.groves?.tick(now);
    this.water?.update(now);
    this.places?.update(now, {height, night});
    this.buses?.update(now, seconds, {night});
    if (streets) this.lamps(now, seconds, flat, solid, state);
    if (this.names?.update(now)) this.viewer.scene.requestRender?.();
    if (state.photo) this.photograph(now, state.photo.camera, state.photo.moving);
    if (state.haze && !(now - this.hazeAt < HAZE_MS)) {
      this.hazeAt = now;
      this.environment ??= new CameraEnvironment();
      this.haze(this.environment.update({height, maximum: buildingRange('auto', height), ...state.haze}, now), height);
    }
  }
  // The streets with their lamps and cars, and what goes by the light of this hour: the water's own sheet and the city.
  lamps(now, seconds, flat, solid, state) {
    const {air, streets, page, detail, shown} = this;
    streets.update(now, flat, this.water);
    this.traffic?.update(now, seconds, streets, shown && !flat && solid && Boolean(this.ground) && page.relief(), {
      bridges: this.survey?.readyBridge?.traffic,
      frameMs: state.frameMs ?? this.frameMs, paceMs: state.paceMs ?? 1000 / 30, efficient: detail.lean, streaming: Boolean(state.streaming),
      flying: state.flying ?? true, capture: Boolean(state.recording), quality: detail.choice === 'high'});
    // Where the map of open water is laid the air pass draws all of it, near and far alike; the ground's own sheet lies
    // under it, and beyond it as far as the streets' picture reaches.
    const covered = solid && streets.uniforms?.streetField.z > 0;
    const post = covered && ((air.shown ?? air.parameters)?.tones?.daylight > .93 || streets.uniforms.streetEye.z > .985);
    const mapped = solid ? air.water?.reach ?? 0 : 0;
    this.water?.surface?.setWaterPass?.(Math.max(mapped, post ? streets.level > 0 ? 1940 : 4160 : 0), mapped > 0);
    this.light(now, flat);
  }
  // The photo city by this light, the far blocks behind it and the houses it lacks.
  light(now = this.at, flat = Boolean(this.streets?.realistic && this.page.flat())) {
    const {air, streets, detail} = this, city = this.page.city(), on = Boolean(city && !flat && air?.active);
    city?.setCityLight?.(air?.shown ?? air?.parameters, flat ? 0 : streets.level, !flat && streets.realistic);
    const focus = city?.cityFocus, shown = on && this.shown && Boolean(city.shown);
    focus?.setRoadDeck?.(this.survey?.readyDeck);
    if (focus?.tileset?.aerodtTurns?.room === 0) return;     // the picture after this one has the time (city_turns.js)
    if (focus || this.skyline?.region) this.skyline?.update(now, shown, focus, air?.shown ?? air?.parameters, this.page.ports());
    this.infill?.sync(now, Boolean(shown && focus?.solid), {focus, cleared: this.buses?.cleared(this.rings) ?? this.rings,
      districts: this.skyline?.districts, size: detail.city.infill});
  }
  // The clouds keep clear of the aircraft a view follows from outside, and a camera that flies along draws a trail.
  // `body` and `span`: the matrix the followed aircraft is drawn with and how large it is (m), known when nothing flies as well.
  fly(now, {shown = true, centre = null, flown = Boolean(centre), flight = null, body = null, span, recording = false, plates, others = null} = {}) {
    const low = this.air?.lowClouds;
    if (low) {
      low.follow?.(centre, now, flown);
      if (plates !== undefined) low.plates = plates;
    }
    // A recording is a view like any other here: what trembles in it trembles in every film made of it.
    const along = alongRadius(flight?.span ?? span);
    this.others = others;
    if (this.steady && shown && !this.page.flat() && !this.page.space()) this.steady.step(now, {centre: flight?.centre ?? centre, body,
      radius: along, lean: !this.detail.steady, movers: this.movers ??= add => this.moving(add)});
    else this.steady?.rest(now);
    // An aircraft is sharp, and a little of the air round it: as far as it is wide.
    if (flight && shown && !recording) this.exposure?.step(now, {...flight, radius: along,
      lean: !this.detail.trails, still: this.still || undefined});
    else this.exposure?.rest(now);
  }
  // What goes its own way through the picture (steady_picture.js `goes`): the road with all that is on it, the boats, and the
  // aircraft beside the one that is watched, which only the page knows (`others`).
  moving(add) {
    for (const {id, kind, position} of this.traffic?.shown ?? []) {
      const size = ROAD_SIZES[kind];
      if (size) add(id, position, Math.hypot(size[0], size[1], 2 * size[2]) / 2, .1);
    }
    for (const ship of this.buses?.ships ?? []) if (ship.shown) add(ship, ship.position, ship.sphere.radius, .3);
    this.others?.(add);
  }
  // What stands on the ground comes with the first picture that is looked at, on ground that has its photograph.
  wait(now, {shown = true, laid = true}) {
    if (shown) this.shownAt = now;
    else if (this.started && this.handheld && now - this.shownAt > LEFT_MS) this.release();
    if (!shown) this.askedAt = null;
    else if (!this.started && this.ground && this.air?.active) {
      this.askedAt ??= now;
      if (laid || now - this.askedAt > GROUND_FIRST_MS) this.begin();
    }
  }
  // Put away until the next picture that is looked at.
  release() {
    this.started = false;
    this.lazy = true;
    for (const name of STANDING) this.drop(name);
    this.drop('skyline');
  }
  drop(name) {
    const part = this[name];
    if (!part) return;
    this[name] = null;
    if (name === 'infill') this.viewer.scene.primitives.remove(part); else part.destroy();
  }
  // No aircraft is in view: no trail of one, no clearing in the clouds for one.
  rest(now = this.at) { this.fly(now); }

  prepareOverview(shade, preload) {
    this.groves?.prepareOverview?.(shade);
    this.buses?.prepareOverview?.();
    if (!preload) return;
    this.groves?.preloadAtlas?.();
    if (!this.handheld && !globalThis.aerodtSoftware) this.water?.surface?.preloadGrain?.();
  }

  // Everything that goes by where the eye is, for the camera as it stands: a second picture of the same scene from another
  // eye (shared_view_camera.js) is drawn with the scene's listeners silenced, and asks for this before and after.
  bindView() {
    if (this.page.flat()) return;
    this.air?.bindView?.();
    this.water?.bind();
    this.streets?.bind(this.water);
    this.page.city()?.setCityLight?.(this.air?.shown ?? this.air?.parameters, this.streets?.level ?? 0, this.streets?.realistic);
  }

  // Which layers stand and with what numbers: what two pages are compared by.
  report() {
    const {detail, air, page} = this, stands = [...this.has].filter(name => this[name]);
    return {role: this.role, layers: stands, waiting: [...this.has].filter(name => !this[name]), handheld: this.handheld, still: this.still,
      ground: this.ground?.version ?? null, look: air?.parameters?.look ? {...air.parameters.look} : null, realistic: Boolean(this.streets?.realistic),
      photo: this.photos ? this.photos.source : null, city: Boolean(page.city()?.cityFocus),
      numbers: {grade: detail.grade, lean: detail.lean, trees: detail.plants.trees, woods: detail.plants.woods, infill: detail.city.infill.reach,
        cells: detail.city.infill.cells, steady: detail.steady, trails: detail.trails, sky: detail.sky.picture, shade: detail.sky.shade, ripples: detail.water}};
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    for (const name of ['names', 'steady', 'exposure', 'traffic', 'infill', 'groves', 'places', 'buses', 'skyline', 'survey', 'photos']) this.drop(name);
    this.water?.setEnabled(false);
    this.air?.destroy();
    this.streets?.destroy();
  }
}

// The photograph of the whole earth for a page that has no base yet: World Imagery, or the packaged relief without a line.
export function loadBase(C, {local = null} = {}) {
  return loadImageryProvider(() => C.ArcGisMapServerImageryProvider.fromUrl(WORLD_IMAGERY),
    local ?? (() => C.TileMapServiceImageryProvider.fromUrl(C.buildModuleUrl('Assets/Textures/NaturalEarthII'))))
    .catch(() => ({provider: coarseWorldImagery(C), fallback: true, local: true}));
}
