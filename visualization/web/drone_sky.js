// What is special to a flight room about the world it stands in: its two cameras have a scene each and share one clock, one
// wind and one survey of the water, it opens on a field whose height has to be known before anything stands there, and a
// place may have a ground of AeroDT's own. The layers themselves are those of the operations map (world_layers.js), one set
// for each scene, so that both pages of the program show the same Seoul.
// Presentation only: a flight keeps its own flat local ground and is not lifted by this.
import {createProvider, PHOTO_RETRY_MS} from './vworld_imagery.js';
import {loadOrthophotoProvider} from './orthophoto_imagery.js';
import {loadGroundTiles} from './ground_tiles.js';
import {seasonOn} from './ground_trees.js';
import {LocalTerrainProvider, loadLocalTerrain} from './local_terrain_provider.js';
import {loadWorldTerrain, retryTerrainTile} from './terrain_layer.js';
import {coarseWorldImagery, recoverImageryTiles} from './visual_asset_loader.js';
import {terrainWorkQueue} from './terrain_work_yield.js';
import {WORLD_IMAGERY, WorldLayers} from './world_layers.js';
import {fieldClearings, ownField} from './field_world.js';
import {windVector} from './drone_windsock.js';
import {DEFAULT_SCENE_LOOK, SCENE_TIMES, SCENE_WEATHER, lookParameters, sceneLook} from './scene_look.js';

const FIELD_LOAD_MS = 6500;
const ALTERNATE_PHOTO_MS = 2500;
// The pilot and onboard views stream the same field. Blend their tiles as they
// arrive, with the same per-window budget as the mission map.
const fieldTerrainWork = terrainWorkQueue({budgetMs: 4});
const localFieldOptions = {source: 'bare_earth', yieldWork: fieldTerrainWork};
export {SCENE_TIMES, SCENE_WEATHER, WORLD_IMAGERY};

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

// The clock of a room stands still for the light, on a day of September. It does not hold the season: 자동 is that of today,
// as on the map.
const roomSeason = look => look?.season && look.season !== 'auto' ? look.season : seasonOn(new Date());

// What a flight room hands the world of one of its two scenes: 0 the view that is looked at, 1 the camera on the aircraft,
// which keeps its unfiltered edges. A room without the city round it measures its pictures and has the plain air alone.
export function roomWorld(C, index, {city = false, still = false, field = null, handheld = false, home = null, page = {}} = {}) {
  return {role: city ? index ? 'lens' : 'main' : 'capture', edges: index === 0, beside: index > 0, lazy: true, handheld, still, home,
    field: city ? ownField(C, field) : null, clearings: city ? fieldClearings(field) : [], page: {season: roomSeason, ...page}};
}

export class DroneGround {
  // `page(index)`: what the room alone knows of a scene (world_layers.js PAGE). `parts`: other classes for the layers, in a test.
  constructor(C, viewers, {loadTerrain = loadFieldTerrain, city = false, still = false, field = null, handheld = false, home = null,
    page = () => ({}), parts} = {}) {
    Object.assign(this, {C, viewers, loadTerrain, still, city});
    this.elapsed = this.offsetEast = this.offsetNorth = 0;
    // WebGL resources belong to a single viewer, so each has a world of its own.
    this.worlds = viewers.map((viewer, index) => new WorldLayers(C, viewer,
      {...roomWorld(C, index, {city, still, field, handheld, home, page: page(index)}), parts}));
    this.atmospheres = this.worlds.map(world => world.air);
    // Share a strike in world coordinates, so only one thunderclap is scheduled.
    for (const air of this.atmospheres.slice(1)) if (air) air.stormSource = this.atmospheres[0]?.storm;
    // The second camera sees the same river: one survey serves both.
    for (const world of this.worlds) if (world.water) world.water.twin = this.worlds.find(other => other !== world)?.water ?? null;
    this.look = sceneLook(DEFAULT_SCENE_LOOK);
    this.parameters = lookParameters(this.look);
    this.releaseRoots = [];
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
  // `photo`: 'vworld' draws the national aerial photograph, as the operations map does over all of Korea; a field whose own
  // ground was made on World Imagery keeps that.
  // `place`: a place that has a ground of AeroDT's own (ground_tiles.js) has it drawn over the photograph, and its
  // trees stood up in 3D and the structures AeroDT modelled where the provider's buildings are older (ground_trees.js).
  async open(origin, {terrain = true, photo = 'world', place = null} = {}) {
    if (this.closed) return null;
    const C = this.C, {city} = this;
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
        // A measured picture of a place in Korea has the national photograph alone: World Imagery over Seoul is a winter
        // picture, its lawns the colour of sand beside buildings photographed in summer (2026-12-16). A room that is looked
        // at has it beneath, as the map has: there it is seen only until the photograph over it is in.
        photo === 'vworld' && !city ? null : bounded(C.ArcGisMapServerImageryProvider.fromUrl(WORLD_IMAGERY)),
        place ? bounded(loadGroundTiles(C, place, {signal})) : null,
      ]);
      if (this.closed) return null;
      // Without World Imagery the national photograph lies on the packaged overview.
      const national = city && (photo === 'vworld' || !imagery);
      const images = imagery ?? (city ? null : createProvider(C, 'Satellite', 'jpeg'));
      if (images) this.stopRecovery = recoverImageryTiles(images, {fallbackDelayMs: imagery ? 0 : PHOTO_RETRY_MS,
        requestRender: () => {for (const viewer of this.viewers) viewer.scene.requestRender();}});
      this.stopTerrainRetry = ground?.provider.errorEvent?.addEventListener(retryTerrainTile);
      const photos = [];
      for (const [index, viewer] of this.viewers.entries()) {
        const world = this.worlds[index];
        if (ground) {
          const {provider} = ground;
          // Each viewer gets its own request budget, so the pilot view cannot starve the onboard view.
          viewer.scene.terrainProvider = index && provider instanceof LocalTerrainProvider ?
            new LocalTerrainProvider(C, provider.world, provider.metadata, localFieldOptions) : provider;
        }
        const layer = images ? this.addPhoto(index, images, 1) : overviews[index];
        photos.push(layer);
        if (imagery) this.releaseRoots.push(retainWorldRoot(C, viewer, layer, overviews[index]));
        if (city) world.open({base: layer, whole: Boolean(imagery), ...(national ? {photo: 'vworld_satellite', overview: true} : {}), home: place});
        else if (place) world.open({home: place});
        if (own) {
          const drawn = viewer.imageryLayers.addImageryProvider(own, viewer.imageryLayers.length);
          drawn.aerodtGround = true;
          world.dress(drawn);
        }
      }
      this.opening = city;
      if (!imagery && images) this.watchOpening(images, photos, overviews, origin, photo === 'vworld');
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
    this.opening = false;
    this.stopOpening?.();
    this.stopOpening = null;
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
    // The ripples run before the same wind. While the cover is up nobody waits for a photograph that has stalled.
    for (const world of this.worlds) {
      world.water?.setWind(wind);
      if (this.opening) world.photos?.deferStalledTiles();
    }
    return this.elapsed;
  }

  // How finely the world is drawn in both scenes: a row of the table (detail_grades.js).
  setDetail(row) {
    this.detail = row;
    for (const world of this.worlds) world.setDetail(row);
  }
  // {style, time, weather, season, quality}; `tier`: what a quality of 'auto' comes to on this display; `efficient`: a display
  // that cannot keep its pace.
  setLook(look, tier = 'medium', {efficient} = {}) {
    this.look = sceneLook(look);
    for (const [index, world] of this.worlds.entries()) {
      this.parameters = world.setLook(this.look, tier, {efficient});
      if (!world.air.active) this.viewers[index].scene.globe.enableLighting = false;
    }
    if (!this.worlds.length) this.parameters = lookParameters(this.look, tier);
    return this.parameters;
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.loading?.abort();
    this.finishOpening();
    this.stopRecovery?.();
    this.stopTerrainRetry?.();
    for (const release of this.releaseRoots) release();
    for (const world of this.worlds) world.destroy();
  }
}
