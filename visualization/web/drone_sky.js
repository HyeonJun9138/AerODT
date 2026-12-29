// The ground and the air a drone field stands in, drawn as the UAM map draws them:
// Esri's World Imagery on the bare-earth ground (FABDEM) over World Terrain, the national
// V-World layer standing in when World Imagery cannot be reached, and the same sky, haze,
// cloud and sun (scene_look.js, atmosphere_pass.js) in every view of the field.
// Presentation only: a flight keeps its own flat local ground and is not lifted by this.
import {createProvider, PHOTO_RETRY_MS} from './vworld_imagery.js';
import {loadOrthophotoProvider} from './orthophoto_imagery.js';
import {loadGroundTiles} from './ground_tiles.js';
import {GroundPlaces, treeDetail, setVegetationSeason, vegetationSeason} from './ground_trees.js';
import {LocalTerrainProvider, loadLocalTerrain} from './local_terrain_provider.js';
import {loadWorldTerrain, retryTerrainTile} from './terrain_layer.js';
import {coarseWorldImagery, recoverImageryTiles} from './visual_asset_loader.js';
import {terrainWorkQueue} from './terrain_work_yield.js';
import {NightRoads} from './night_roads.js';
import {SceneAtmosphere} from './atmosphere_pass.js';
import {TerrainWater} from './terrain_water.js';
import {windVector} from './drone_windsock.js';
import {DEFAULT_SCENE_LOOK, SCENE_TIMES, SCENE_WEATHER, lookParameters, sceneLook} from './scene_look.js';

export const WORLD_IMAGERY = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
const FIELD_LOAD_MS = 6500;
const ALTERNATE_PHOTO_MS = 2500;
// The pilot and onboard views stream the same field. Blend their tiles as they
// arrive, with the same per-window budget as the mission map.
const fieldTerrainWork = terrainWorkQueue({budgetMs: 4});
const localFieldOptions = {source: 'bare_earth', yieldWork: fieldTerrainWork};
// A drone field is looked at from a person's height: an afternoon of fair weather by default.
export const DRONE_DEFAULT_LOOK = Object.freeze({...DEFAULT_SCENE_LOOK, time: 'afternoon', weather: 'fair'});
export {SCENE_TIMES, SCENE_WEATHER};

async function loadFieldTerrain(C, {signal}) {
  const world = await loadWorldTerrain(C, {signal, timeoutMs: 3000}).catch(() => null);
  if (signal.aborted) return null;
  const base = world ?? new C.EllipsoidTerrainProvider();
  return loadLocalTerrain(C, base, {signal, ...localFieldOptions}).catch(() => world);
}

function retainWorldRoot(C, viewer, layer, overview) {
  const scheme=layer.imageryProvider.tilingScheme;
  if (!C.ImageryState || !layer.getImageryFromCache || scheme?.getNumberOfXTilesAtLevel?.(0)!==1 ||
      scheme?.getNumberOfYTilesAtLevel?.(0)!==1) return ()=>{};
  // One native texture in each WebGL context backs every World Imagery child.
  // Only retire the local map once Cesium can actually draw this ancestor.
  const root=layer.getImageryFromCache(0,0,0), scene=viewer.scene;
  const stop=scene.preUpdate.addEventListener(()=>{
    if (root.state===C.ImageryState.FAILED || root.state===C.ImageryState.INVALID) {stop();return;}
    if (!scene.frameState?.context) return;
    root.processStateMachine(scene.frameState,true,false);
    if (root.state===C.ImageryState.READY && root.texture?.width>1) {
      viewer.imageryLayers.remove(overview,true);
      stop();
    }
  });
  return ()=>{stop();root.releaseReference();};
}

export class DroneGround {
  constructor(C, viewers, {loadTerrain = loadFieldTerrain, city = false, still = false} = {}) {
    Object.assign(this, {C, viewers, loadTerrain, still});
    this.elapsed = this.offsetEast = this.offsetNorth = 0;
    // WebGL resources belong to a single viewer. The sensor keeps its
    // unfiltered edges and only requests street tiles when it renders.
    this.atmospheres = viewers.map((viewer, index) => {
      if (!city) return new SceneAtmosphere(C, viewer.scene, {distanceEdges: index === 0});
      const streets = new NightRoads(C, viewer, {still});
      return new SceneAtmosphere(C, viewer.scene, {distanceEdges: index === 0, streets});
    });
    this.look = sceneLook(DRONE_DEFAULT_LOOK);
    this.parameters = lookParameters(this.look);
    this.releaseRoots = [];
    this.groundPlaces = [];
    this.closed = false;
  }

  async sampleGround(origin, signal) {
    const C = this.C;
    const provider = await this.loadTerrain(C, {signal});
    if (!provider || signal.aborted) return null;
    const points = [C.Cartographic.fromDegrees(origin.longitude, origin.latitude)];
    const [sample] = await (provider.availability ? C.sampleTerrainMostDetailed(provider, points) :
      C.sampleTerrain(provider, provider.metadata.max_level, points));
    return Number.isFinite(sample?.height) ? {provider, height: sample.height} : null;
  }

  // The local overview can draw while the high-resolution source and field height are pending.
  // A timed-out terrain provider cannot shift the field after the first view.
  // `photo`: 'vworld' draws the national aerial photograph outright (a place in Korea may ask for it).
  // `place`: a place that has a ground of AeroDT's own (ground_tiles.js) has it drawn over the photograph, and its
  // trees stood up in 3D and the structures AeroDT modelled where the provider's buildings are older (ground_trees.js).
  async open(origin, {terrain = true, photo = 'world', place = null} = {}) {
    if (this.closed) return null;
    const C = this.C;
    const controller = this.loading = new AbortController();
    const {signal} = controller;
    const cancelled = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), {once: true}));
    const bounded = task => Promise.race([task.catch(() => null), cancelled]);
    const timer = setTimeout(() => controller.abort(), FIELD_LOAD_MS);
    try {
      const base = coarseWorldImagery(C);
      const overviews = this.viewers.map(viewer => viewer.imageryLayers.addImageryProvider(base, 0));
      const [ground, imagery, own] = await Promise.all([
        terrain ? bounded(this.sampleGround(origin, signal)) : null,
        // The national photograph is the survey the photo buildings were made from: roofs and ground then agree
        // in season and in place. World Imagery over Seoul is a winter picture, its lawns the colour of sand
        // beside buildings photographed in summer (2026-12-16).
        photo === 'vworld' ? null : bounded(C.ArcGisMapServerImageryProvider.fromUrl(WORLD_IMAGERY)),
        place ? bounded(loadGroundTiles(C, place, {signal})) : null,
      ]);
      if (this.closed) return null;
      const images = imagery ?? createProvider(C, 'Satellite', 'jpeg');
      this.stopRecovery = recoverImageryTiles(images, {fallbackDelayMs: imagery ? 0 : PHOTO_RETRY_MS,
        requestRender: () => {for (const viewer of this.viewers) viewer.scene.requestRender();}});
      this.stopTerrainRetry = ground?.provider.errorEvent?.addEventListener(retryTerrainTile);
      const photos = [];
      for (const [index, viewer] of this.viewers.entries()) {
        if (ground) {
          const {provider} = ground;
          // Each viewer gets its own request budget, so the pilot view cannot starve the onboard view.
          viewer.scene.terrainProvider = index && provider instanceof LocalTerrainProvider ?
            new LocalTerrainProvider(C, provider.world, provider.metadata, localFieldOptions) : provider;
        }
        const layer = this.addPhoto(index, images, 1);
        photos.push(layer);
        if (imagery) this.releaseRoots.push(retainWorldRoot(C, viewer, layer, overviews[index]));
        if (own) {
          const drawn = viewer.imageryLayers.addImageryProvider(own, 2);
          drawn.aerodtGround = true;
          this.atmospheres[index].styleLayer(drawn);
        }
        if (place || this.atmospheres[index].streets) {
          this.groundPlaces.push(new GroundPlaces(C, viewer, {home: place, error: this.treeError ?? treeDetail(),
            streets: () => viewer.scene.terrainProvider instanceof LocalTerrainProvider && this.atmospheres[index].streets?.realistic}));
        }
      }
      if (!imagery) this.watchOpening(images, photos, overviews, origin, photo === 'vworld');
      return ground?.height ?? 0;
    } finally {
      clearTimeout(timer);
      this.loading = null;
    }
  }

  addPhoto(index, provider, position) {
    const layer = this.viewers[index].imageryLayers.addImageryProvider(provider, position);
    layer.aerodtPhoto = true;
    this.atmospheres[index].styleLayer(layer);
    return layer;
  }

  // A single failed request (even from both cameras) follows the usual backoff.
  // A burst of unavailable national tiles can otherwise hold the entire field
  // at the loading screen. Only look for alternatives while the cover is up.
  watchOpening(images, photos, overviews, origin, tryWorld) {
    const failures = new Set();
    let first, controller;
    const stop = images.errorEvent.addEventListener(error => {
      if (!error.retry || controller) return;
      const now = performance.now();
      if (!failures.size || now - first > 1500) {
        failures.clear();
        first = now;
      }
      failures.add(`${error.level}/${error.x}/${error.y}`);
      if (failures.size < 3) return;
      controller = new AbortController();
      void this.replaceUnavailablePhotos(photos, overviews, origin, tryWorld, controller);
    });
    this.stopOpening = () => {stop(); controller?.abort();};
  }

  async replaceUnavailablePhotos(photos, overviews, origin, tryWorld, controller) {
    const {C} = this, {signal} = controller;
    const done = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), {once: true}));
    const timer = setTimeout(() => controller.abort(), ALTERNATE_PHOTO_MS);
    const local = loadOrthophotoProvider(C, {fetch: (url, options) => fetch(url, {...options, signal})});
    // World Imagery may already have failed when the field first opened.
    const global = tryWorld ? C.ArcGisMapServerImageryProvider.fromUrl(WORLD_IMAGERY).catch(() => null) : null;
    const [sheet, world] = await Promise.all([Promise.race([local, done]), Promise.race([global, done])]);
    clearTimeout(timer);
    if (this.closed || !this.stopOpening) return;
    this.finishOpening();
    const covered = sheet && C.Rectangle.contains(sheet.rectangle,
      C.Cartographic.fromDegrees(origin.longitude, origin.latitude));
    if (!covered && !world) return;
    this.stopRecovery?.();
    this.stopRecovery = null;
    for (const [index, viewer] of this.viewers.entries()) {
      viewer.imageryLayers.remove(photos[index], true);
      if (world) {
        const layer = this.addPhoto(index, world, 1);
        this.releaseRoots.push(retainWorldRoot(C, viewer, layer, overviews[index]));
      }
      if (covered) this.addPhoto(index, sheet, world ? 2 : 1);
      viewer.scene.requestRender();
    }
  }

  finishOpening() {
    this.stopOpening?.();
    this.stopOpening = null;
  }

  // Sample once for both views. Each globe keeps its own grain, material and WebGL texture.
  async surveyWater(frame, surfaces) {
    const viewer = this.viewers[0], provider = viewer.scene.terrainProvider;
    if (this.closed || !provider?.metadata?.bounds || this.survey) return;
    const survey = this.survey = new TerrainWater(this.C, viewer);
    try {
      await survey.build(survey.token, {east:0,north:0}, frame, provider);
      if (this.closed || !survey.laid) return;
      this.water = surfaces.map(surface => {
        surface.setWaterField(survey.laid);
        return {surface, laid:survey.laid, survey:survey.survey};
      });
    } catch {
      // Local terrain can be absent. Keep the field's single-level river in that case.
      survey.drop();
    }
  }

  // One clock even while the second view is hidden. Integrating the velocity keeps a
  // change of bearing from teleporting the clouds or all the drops in the volume.
  advance(state, wind, milliseconds) {
    const flying = Boolean(state?.phase) && Number.isFinite(state.time_s);
    const clock = flying ? state.time_s : milliseconds / 1000;
    const delta = this.flying === flying ? Math.max(0, clock - this.clock) : 0;
    this.flying = flying;
    this.clock = clock;
    const dt = state?.paused ? 0 : flying ? delta : Math.min(.25, delta);
    const [north,east] = wind.ned_mps ?? windVector(wind.from_deg, wind.speed_mps);
    this.elapsed += dt;
    this.offsetEast -= east * dt;
    this.offsetNorth -= north * dt;
    for (const air of this.atmospheres) {
      air.syncWeather(this.elapsed, this.offsetEast, this.offsetNorth, east, north);
    }
    return this.elapsed;
  }

  // {style, time, weather, quality}; `tier` settles a quality of 'auto'.
  // How fine the place's trees are drawn for a quality of the flight room (ground_trees.js treeDetail).
  setTreeDetail(quality, handheld = false) {
    const error = this.treeError = treeDetail(quality, {handheld});
    for (const layer of this.groundPlaces) layer.setDetail(error);
  }
  setLook(look, tier = 'medium') {
    this.look = sceneLook(look);
    for (const [index, atmosphere] of this.atmospheres.entries()) {
      atmosphere.hillSeason = () => vegetationSeason(this.C, this.viewers[index]);
      setVegetationSeason(this.viewers[index], this.look.season ?? 'auto');
      this.parameters = atmosphere.apply(this.look, tier);
      atmosphere.streets?.setLight(atmosphere.active ? this.parameters : null);
      if (!atmosphere.active) this.viewers[index].scene.globe.enableLighting = false;
    }
    if (!this.atmospheres.length) this.parameters = lookParameters(this.look, tier);
    return this.parameters;
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.loading?.abort();
    this.finishOpening();
    this.survey?.drop();
    this.water = null;
    this.stopRecovery?.();
    this.stopTerrainRetry?.();
    for (const release of this.releaseRoots) release();
    for (const layer of this.groundPlaces) layer.destroy();
    for (const atmosphere of this.atmospheres) {
      atmosphere.destroy();
      atmosphere.streets?.destroy();
    }
  }
}
