import {loadVWorldBuildings, vworldBuildingLift, followingBuildingBox, FacadeLight, CITY_PHOTO_SHADE, PHOTO_SHADE_GLSL, COVERAGE_GLSL} from '/visualization/building_streaming.js';
import {beginBuildingArrivals} from '/visualization/building_arrival.js';
import {facadeTextureCodec} from '/visualization/vworld_compressed_textures.js';
import {CitySkyline} from '/visualization/city_skyline.js';
import {TOWER_CUT} from '/visualization/skyline_shader.js';
import {clipPolygons, CLIP_QUALITY} from '/visualization/clip_regions.js';
import {groundFitShader, loadGroundFit} from '/visualization/ground_fit.js';

const READY_TIMEOUT_MS = 28000;
// How long the buildings wait to learn which ground they stand on before taking the site's own figure.
const GROUND_WAIT_MS = 8000;
const MIB = 1024 * 1024;
// Whether the fit picture's first row reaches the shader as its top (north) row (Cesium's TextureUniform loading).
const GROUND_FIT_FLIP = 0;
// A field the aircraft leaves (VDT, `site.photo_buildings_follow_m`): the box of buildings kept goes with the
// view's camera and the aircraft (building_streaming.js followingBuildingBox). It is moved in steps of this many
// metres, not every frame.
const FOLLOW_STEP_M = 40;

export class DroneBuildings {
  // `cacheMiB` is how much of the photo buildings this view keeps in memory. `everyLevel`: the view
  // stays in one place and is looked round beforehand (the pilot's), so it holds the coarser tiles
  // above the ones it draws as well.
  constructor(C, viewer, campus, site, onStatus, {cacheMiB = 48, everyLevel = false, screenSpaceError = 12, city = false} = {}) {
    Object.assign(this, {C, viewer, campus, site, onStatus, cacheMiB, everyLevel, screenSpaceError});
    const {latitude, longitude, height_m: height} = site.origin;
    this.center = C.Cartesian3.fromDegrees(longitude, latitude, height);
    this.facade = city ? new FacadeLight(C) : null;
    this.ready = false;
    this.visible = false;
    this.enabled = false;
  }

  setCacheMiB(value) {
    this.cacheMiB = value;
    const {tileset} = this;
    if (!tileset) return;
    tileset.cacheBytes = this.cacheMiB * MIB;
    tileset.maximumCacheOverflowBytes = Math.max(24, Math.round(this.cacheMiB / 4)) * MIB;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this.releaseFlightView();
      this.dropSkyline();
      this.campus.showBuildings(true);
      if (this.tileset) this.tileset.show = false;
      this.publish('model');
      return;
    }
    if (this.tileset) {
      this.visible = this.ready;
      this.campus.showBuildings(!this.ready);
      this.tileset.show = true;
      this.publish(this.ready ? 'photo' : 'loading');
      this.deadline = performance.now() + READY_TIMEOUT_MS;
    } else if (!this.pending) {
      this.pending = this.load();
    }
  }

  setCityLight(parameters, level) {
    if (!this.facade || !this.exposure || !this.enabled) return;
    this.facade.update(this.exposure, this.viewer.camera, level, parameters?.look?.style === 'realistic', parameters);
    if (!this.cityFocus || this.small) return;
    const focus = this.cityFocus;
    focus.cityNight = this.facade.cityNight;
    const range = this.far || this.box?.reach || this.limit;
    if (this.circle) {
      // u_flightRange uses eye-space distance. The photo centre follows in
      // 40 m steps and is not the origin of that fade.
      this.circle.drawCenter = this.viewer.camera.positionWC;
      this.circle.drawRange = range;
    }
    if (focus.shownRange !== range) {
      focus.shownRange = range;
      this.exposure.setUniform('u_flightRange', range);
    }
    focus.ground.origin = this.circle?.center ?? this.viewer.camera.positionWC;
    // Use the same depth-tested skyline, real district footprints and
    // coverage hand-off as the operations map. No second tileset.
    this.skyline ??= new CitySkyline(this.C, this.viewer);
    this.skyline.update(performance.now(), true, focus, parameters);
  }

  dropSkyline() {
    this.skyline?.destroy();
    this.skyline = null;
  }

  setDirect(value) {
    this.direct=value;
    this.exposure?.setUniform('u_buildingDirect',value);
  }

  setDeckFootprints(rings) {
    this.deckFootprints = rings;
    const {C, tileset} = this;
    if (!tileset || tileset.aerodtClippedRings === rings) return;
    // The two viewers have separate WebGL contexts. Each tileset owns its collection,
    // alongside the moving clipping planes that keep the city around the flight.
    const {polygons, regions} = clipPolygons(C, rings);
    tileset.clippingPolygons = Object.assign(new C.ClippingPolygonCollection({polygons, quality: CLIP_QUALITY}), {aerodtAlwaysClip: true});
    tileset.aerodtClippedRings = rings;
    tileset.aerodtClipRegions = regions;
    this.viewer.scene.requestRender();
  }

  async load() {
    this.publish('loading');
    const {C, viewer, site} = this;
    const {height_m: height, orthometric_height_m: msl, longitude, latitude} = site.origin;
    // Keep the index and the root on the same variant across the terrain wait.
    const codec = facadeTextureCodec(C, viewer.scene);
    if (this.facade) C.Resource?._Implementations?.aerodtOffThreadFetch?.prepareIndex?.(
      longitude, latitude, codec);
    // The city is raised to the ground it stands on. On bare-earth terrain that is the geoid there plus the map's
    // constant (building_streaming.js vworldBuildingLift): the site's own figure (32 m at Gwangnaru) was measured
    // against World Terrain and left every building and bridge pier 5-8 m in the air once the field moved to bare
    // earth (2026-11-25). `ground` (set by the scene) resolves when the terrain has been attached; any other ground
    // keeps the site's figure.
    const sited = site.vworld_lift_m ?? (height - msl + 3);
    // A place with a ground of AeroDT's own may say how far each building comes down to stand on it (ground_fit.js).
    const fitting = loadGroundFit(site.id);
    await Promise.race([Promise.resolve(this.ground?.()).catch(() => null), new Promise(resolve => setTimeout(resolve, GROUND_WAIT_MS))]);
    if (this.closed) return;
    const lift = vworldBuildingLift(viewer.scene.terrainProvider, sited, {longitude, latitude});
    this.lift = lift;
    try {
      const tileset = await loadVWorldBuildings(C, {scene: viewer.scene, lift, codec});
      if (this.closed) {tileset.destroy(); return;}
      this.tileset = tileset;
      this.setCacheMiB(this.cacheMiB);
      tileset.maximumScreenSpaceError = this.screenSpaceError;
      tileset.dynamicScreenSpaceError = false;
      // The pilot's view loads what is round the pilot through Cesium's flight-preload camera (DroneScene.surroundLook).
      tileset.preloadFlightDestinations = true;
      // A drone's views turn all the time. Cesium by default keeps what is off the middle of a
      // picture coarser and finishes it only once the camera has rested, and asks for nothing new
      // while the camera travels: every turn then ended with the edges filling in, and what the look
      // round had loaded for the middle of one look was not what the edge of the next wanted
      // (2026-11-22: buildings still arriving in 66 of 480 frames of a turn after the look round).
      tileset.foveatedScreenSpaceError = false;
      tileset.cullRequestsWhileMoving = false;
      // The photo buildings are fetched at the one level a picture wants, skipping the coarser tiles
      // above it. Another angle of view wants another level: looked round at 60 degrees, the same
      // place at 90 asked for 63 tiles in a turn that were the parents of ones already there. With
      // every level kept, the finest look holds what any wider one draws.
      if (this.everyLevel) {
        tileset.skipLevelOfDetail = false;
        tileset.immediatelyLoadDesiredLevelOfDetail = false;
      }
      tileset.show = this.enabled;
      // The provider's photos have deep baked shadows: they are lifted a little, and the walls are then lit by the
      // scene's sun as the operations map lights them (PHOTO_SHADE_GLSL). The lift used to be several times as
      // strong with no shading at all: pale walls burned out to white, their shadows went magenta, and a block of
      // flats had no lit and unlit side (2026-11-25).
      const freeCity = this.followView && this.facade;
      const swap = freeCity && new C.Cartesian3();
      const fit = await Promise.race([fitting, new Promise(resolve => setTimeout(resolve, GROUND_WAIT_MS, null))]);
      if (this.closed) {tileset.destroy(); return;}
      const fitted = fit ? groundFitShader(C, fit, lift, {flip: GROUND_FIT_FLIP}) : null;
      this.fitted = Boolean(fitted);
      this.exposure = new C.CustomShader({
        uniforms: {u_buildingDirect: {type: C.UniformType.FLOAT, value: this.direct ?? 1}, ...this.facade?.uniforms(C),
          ...(freeCity ? {
            u_citySwap: {type: C.UniformType.VEC3, value: swap},
            u_flightRange: {type: C.UniformType.FLOAT, value: site.photo_buildings_m ?? 1600},
            u_buildingAltitudeFade: {type: C.UniformType.FLOAT, value: 1},
          } : {}), ...fitted?.uniforms},
        ...(fitted?.vertexShaderText ? {vertexShaderText: fitted.vertexShaderText} : {}),
        fragmentShaderText: [
          fitted?.fragmentText ?? '',
          freeCity ? COVERAGE_GLSL + TOWER_CUT : '',
          this.facade ? CITY_PHOTO_SHADE : PHOTO_SHADE_GLSL,
          'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {',
          fitted?.hide ?? '',
          freeCity ? `
            float threshold = buildingThreshold();
            float d = length(fsInput.attributes.positionEC);
            float edge = 1. - smoothstep(.90*u_flightRange,.99*u_flightRange,d);
            if (edge*u_buildingAltitudeFade < threshold) discard;
            if (cityTowerReplaced(fsInput.attributes.positionWC,threshold)) discard;
          ` : '',
          '    vec3 rgb = clamp(material.diffuse, vec3(0.0), vec3(1.0));',
          '    rgb = rgb / (0.86 + 0.14 * rgb);',
          '    material.diffuse = max(vec3(0.008), buildingPhotoShade(rgb, fsInput.attributes.positionEC, fsInput.attributes.positionWC));',
          '}',
        ].join('\n'),
      });
      tileset.customShader = this.exposure;
      if (fitted) {
        const updateEye = () => fitted.updateEye(this.exposure, viewer.camera);
        updateEye();
        this.stopFit = viewer.scene.preRender.addEventListener(updateEye);
      }
      if (freeCity) {
        this.endArrivals = beginBuildingArrivals(C, tileset, () => !this.small);
        this.cityFocus = {tileset, solid: true, distance: 'city', ground: {}, setSkyline: (namsan, lotte) => {
          if (swap.x === namsan && swap.y === lotte) return;
          swap.x = namsan; swap.y = lotte;
          this.exposure.setUniform('u_citySwap', swap);
        }};
      }
      // Round a field on the real ground the whole view across the river is wanted, not only the campus.
      const limit = site.photo_buildings_m ?? site.range_m + 175;
      const follow = site.photo_buildings_follow_m;
      this.limit = limit;
      this.follow = Number.isFinite(follow) && follow > limit ? follow : 0;
      // A free flight can leave the field in either view. Move the window
      // with that view even at places without a larger photo radius.
      if (this.followView && !this.follow) this.follow = limit;
      // Beyond the photo buildings a place may keep the far stand-ins the relay makes (far_building_ring.js): every
      // building as a plain prism, a draw a tile, out to `far_buildings_m`. The photo meshes stay inside the reach
      // they had, now a circle. Without it the city ended at the box and the ground beyond it lay bare, which a
      // drone a hundred metres up, or a pilot on a hill, looks straight at.
      const far = site.far_buildings_m;
      this.farMost = Number.isFinite(far) && far > limit && tileset.aerodtFarError > 0 ? far : 0;
      if (this.farMost) this.circle = {center: C.Cartesian3.clone(this.center), range: limit};
      this.far = this.farNow();
      tileset.aerodtPhotoCircle = this.far ? this.circle : null;
      const globeToSite = C.Transforms.eastNorthUpToFixedFrame(this.center);
      const inverse = C.Matrix4.inverse(tileset.clippingPlanesOriginMatrix, new C.Matrix4());
      this.clipInverse = inverse;
      tileset.clippingPlanes = new C.ClippingPlaneCollection({
        unionClippingRegions: true,
        modelMatrix: C.Matrix4.multiply(inverse, globeToSite, new C.Matrix4()),
        planes: [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, y]) =>
          new C.ClippingPlane(new C.Cartesian3(x, y, 0), this.far || limit)),
      });
      if (this.deckFootprints) this.setDeckFootprints(this.deckFootprints);
      this.removeVisible = tileset.tileVisible.addEventListener(tile => this.observeBuilding(tile));
      this.travel(this.travelling);
      viewer.scene.primitives.add(tileset);
      this.deadline = performance.now() + READY_TIMEOUT_MS;
    } catch {
      if (this.enabled && !this.closed) this.publish('fallback');
    } finally {
      this.pending = null;
    }
  }

  // A feed first opened kilometres into free flight will never see the
  // launch pad. Only real nearby building geometry can retire its fallback.
  observeBuilding(tile) {
    if (this.ready || !this.enabled || !(tile.content?.trianglesLength > 0)) return;
    const box = tile.contentBoundingVolume?.boundingSphere ?? tile.boundingSphere;
    const center = this.followView ? this.viewer.camera.positionWC : this.center;
    const reach = this.site.ground === 'terrain' ? this.limit : 95;
    if (box && this.C.Cartesian3.distance(box.center, center) <= box.radius + reach) this.ready = true;
  }

  // Nothing more of the buildings is on its way for the view just drawn: they are off, could not be
  // had, or every tile the view wants is in.
  get settled() {
    if (!this.enabled || this.status === 'fallback') return true;
    return Boolean(this.tileset) && this.tileset.tilesLoaded === true;
  }

  // This view's camera is going with the aircraft (true) or standing where it was looked round from (false).
  // A travelling view fetches the level a picture wants, not every coarser one above it as well: those are
  // for the view that stays put, and at the aircraft's speed they were never drawn before they were left behind.
  travel(on) {
    this.travelling = Boolean(on);
    const tileset = this.tileset;
    if (!tileset || !this.everyLevel || tileset.skipLevelOfDetail === this.travelling) return;
    tileset.skipLevelOfDetail = this.travelling;
    tileset.immediatelyLoadDesiredLevelOfDetail = this.travelling;
  }

  // This view is shown as the small monitor beside another view's picture (true) or is the picture itself.
  // The monitor keeps the field's own reach round the aircraft, not the following one. It is 295 pixels wide,
  // where a building two kilometres off is three pixels; and the provider's coarsest tiles are about 40 000
  // triangles each whatever detail is asked for (2026-11-30: 49 tiles and 2.05 M triangles in the monitor at
  // any screen-space error from 12 to 48), so only the area kept decides what the monitor costs.
  asMonitor(on) {
    if (this.small === Boolean(on)) return;
    if (on) {
      this.releaseFlightView();
      this.dropSkyline();
    } else if (this.followView && this.enabled && this.tileset && !this.ready) {
      this.deadline = performance.now() + READY_TIMEOUT_MS;
      this.publish('loading');
    }
    this.small = Boolean(on);
    this.reachFar();
    if (this.small && this.cityFocus) {
      this.cityFocus.shownRange = this.limit;
      this.exposure.setUniform('u_flightRange', this.limit);
    }
  }

  // How far out the stand-ins are kept now: the place's own reach, less of it at a lower quality of picture, and
  // none for the small monitor beside another view (295 pixels wide, where the far city is a few rows of pixels).
  // Measured over Haneul Park at 150 m, the whole city in view: 82 tiles and 0.19 M triangles without them, 258 and
  // 1.18 M with, 3.4 and 6.9 ms a picture on the processor (2026-12-16).
  farNow() {
    if (!this.farMost || this.small) return 0;
    // Low quality still gets the inexpensive outer neighbourhood in free flight.
    const share = Math.max(this.followView ? .2 : 0, this.farShare ?? 1);
    const far = this.limit + (this.farMost - this.limit) * share;
    return far > this.limit + 1 ? far : 0;
  }

  // `share` of the far reach, 0 to 1 (DroneScene.setQuality).
  setFarShare(share) {
    this.farShare = Math.max(0, Math.min(1, share));
    this.reachFar();
  }

  // Put the box and the circle where the reach now is: a change of quality, or of what the view is shown as.
  reachFar() {
    const tileset = this.tileset;
    if (!tileset?.clippingPlanes || !this.farMost) return;
    const far = this.farNow();
    if (far === this.far) return;
    this.far = far;
    tileset.aerodtPhotoCircle = far ? this.circle : null;
    // A following box is laid out again by followAircraft; a standing one here.
    if (this.follow) {if (this.box) this.box.wide = null; return;}
    const planes = tileset.clippingPlanes;
    for (let i = 0; i < planes.length; i++) planes.get(i).distance = far || this.limit;
    this.viewer.scene.requestRender();
  }

  // The following reach is for a picture that goes with the aircraft. The monitor does without it (above), and
  // so does the pilot's eye standing at the field: with it, looking after an aircraft 4 km off drew 186 tiles
  // and 5.9 M triangles and held 810 MiB (2026-11-30).
  get wide() {
    return this.everyLevel ? this.travelling : !this.small;
  }

  // Cesium can queue one extra frustum in this viewer, without drawing it.
  // Look down so a turn reveals the previous overview while photographs
  // refine. Lead by ground velocity rather than the heading of an orbiting eye.
  preloadFlight(state, active, now) {
    const {C, tileset, viewer} = this;
    if (!active || !this.followView || !this.enabled || this.small || !tileset ||
        this.cacheMiB < 256 || tileset.totalMemoryUsageInBytes > tileset.cacheBytes * .9) {
      this.releaseFlightView();
      return;
    }
    const {scene, camera} = viewer, pre = scene.preloadFlightCamera;
    if (!pre || !('preloadFlightCullingVolume' in scene) || !camera.frustum?.clone ||
        typeof camera.canPreloadFlight !== 'function') return;
    const current = scene.preloadFlightCullingVolume;
    if (current && current !== this.warm?.volume) return;
    if (!this.warm) {
      if (camera.canPreloadFlight()) return;
      const lead = {frame:new C.Matrix4(), offset:new C.Cartesian3(), next:0, groundAt:0, due:true,
        previous:Object.getOwnPropertyDescriptor(camera,'canPreloadFlight')};
      lead.allow = () => this.warm === lead && (lead.due || scene.preloadFlightCullingVolume !== lead.volume);
      this.warm = lead;
      camera.canPreloadFlight = lead.allow;
      tileset.aerodtOverviewCamera = pre;
    }
    const warm = this.warm;
    if (now < warm.next && current) {
      // The look ahead is fixed for 350 ms. Cesium cancels outstanding
      // requests that a frame omits, so keep asking until even deferred
      // and processing tiles have drained. Then spare the second traversal
      // until the next look. The actual view always gets its own pass.
      warm.due = tileset.tilesLoaded !== true;
      return;
    }
    warm.due = true;
    warm.next = now + 350;
    const north = state.north_mps || 0, east = state.east_mps || 0;
    const lead = Math.min(18, 480 / Math.max(1,Math.hypot(north,east)));
    const frame = C.Transforms.eastNorthUpToFixedFrame(camera.positionWC, undefined, warm.frame);
    const offset = warm.offset;
    offset.x = east * lead; offset.y = north * lead; offset.z = 900;
    C.Matrix4.multiplyByPoint(frame, offset, pre.position);
    offset.x = 0; offset.y = 0; offset.z = -1;
    C.Matrix4.multiplyByPointAsVector(frame, offset, pre.direction);
    offset.y = 1; offset.z = 0;
    C.Matrix4.multiplyByPointAsVector(frame, offset, pre.up);
    C.Cartesian3.cross(pre.direction, pre.up, pre.right);
    camera.frustum.clone(pre.frustum);
    pre.frustum.aspectRatio = 1;
    pre.frustum.fov = 112 * Math.PI / 180;
    pre.frustum.far = 2200;
    pre.timeSinceMoved = 60;
    warm.volume = pre.frustum.computeCullingVolume(pre.positionWC, pre.directionWC, pre.upWC);
    scene.preloadFlightCullingVolume = warm.volume;
  }

  releaseFlightView() {
    if (!this.warm) return;
    const {scene,camera} = this.viewer;
    if (scene.preloadFlightCullingVolume === this.warm.volume) scene.preloadFlightCullingVolume = undefined;
    if (camera.canPreloadFlight === this.warm.allow) {
      if (this.warm.previous) Object.defineProperty(camera,'canPreloadFlight',this.warm.previous);
      else delete camera.canPreloadFlight;
    }
    this.tileset.aerodtOverviewCamera = null;
    this.warm = null;
  }

  // The box of buildings kept, where the aircraft leaves the field: round this view's camera and round the
  // aircraft (`focus`, set by the scene), each by `reach`. Over the pad that is the field's own box, so what
  // loads before the studio opens is what it always was. Until 2026-11-29 the box stayed on the pad, and a
  // flight to Jamsil (5.7 km) had no buildings under it or ahead of it for all but its first 1.6 km.
  followAircraft(recording = false) {
    const C = this.C, eye = this.viewer.camera.positionWC;
    // The pilot can remain on the ground kilometres behind the drone. Keep
    // one bounded window per viewer rather than loading the whole strip.
    const craft = this.followView ? eye : this.focus?.() ?? eye;
    const away = C.Cartesian3.distance(craft, this.center);
    const wide = Boolean(this.wide);
    const budget = this.followView && this.far && !recording ? this.photoBudgetM ?? Infinity : Infinity;
    const box = this.box ??= {eye: new C.Cartesian3(), craft: new C.Cartesian3(), away: -1e9, wide: null, reach: 0,
      frame: new C.Matrix4(), back: new C.Matrix4(), local: new C.Cartesian3()};
    if (wide === box.wide && budget === box.budget && Math.abs(away - box.away) < FOLLOW_STEP_M &&
        C.Cartesian3.distance(eye, box.eye) < FOLLOW_STEP_M && C.Cartesian3.distance(craft, box.craft) < FOLLOW_STEP_M) return;
    C.Cartesian3.clone(eye, box.eye);
    C.Cartesian3.clone(craft, box.craft);
    box.away = away;
    box.wide = wide;
    box.budget = budget;
    C.Transforms.eastNorthUpToFixedFrame(eye, undefined, box.frame);
    const at = C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(box.frame, box.back), craft, box.local);
    const sides = followingBuildingBox({limit: this.limit, follow: this.follow, wide, away, east: at.x, north: at.y});
    box.reach = sides.reach;
    const planes = this.tileset.clippingPlanes;
    C.Matrix4.multiply(this.clipInverse, box.frame, planes.modelMatrix);
    // In the order the planes were made (normals east, west, north, south): each keeps its normal's side, so the
    // plane facing east is the box's western wall.
    // With far stand-ins the box runs out to them, and the circle of photo meshes takes the box's place: round
    // the point midway between the eye and the aircraft, wide enough to hold the reach round each.
    const beyond = this.far ? Math.max(0, this.far - sides.reach) : 0;
    [sides.toWest, sides.toEast, sides.toSouth, sides.toNorth].forEach((distance, i) => {planes.get(i).distance = distance + beyond;});
    if (this.circle) {
      C.Cartesian3.midpoint(eye, craft, this.circle.center);
      this.circle.range = Math.min(budget, sides.reach + C.Cartesian3.distance(eye, craft) / 2);
    }
  }

  update(now, recording = false, underPressure = false) {
    if (!this.enabled || !this.tileset) return;
    if (this.tileset.aerodtTileWindow) {
      // Compare successive view directions, including orbits with a stationary
      // aircraft. A quarter degree per frame is well above ordinary jitter.
      const eye=this.viewer.camera.directionWC, last=this.lastDirection;
      this.tileset.aerodtBusyTurn=Boolean(underPressure && !recording && last && now-last.at<250 &&
        (eye.x-last.x)**2+(eye.y-last.y)**2+(eye.z-last.z)**2 > .00436**2);
      const saved=this.lastDirection??={};
      saved.x=eye.x;saved.y=eye.y;saved.z=eye.z;saved.at=now;
    }
    if (this.follow) this.followAircraft(recording);
    if (this.ready && !this.visible) {
      this.visible = true;
      this.campus.showBuildings(false);
      this.publish('photo');
    } else if (!this.ready && now > this.deadline) {
      this.publish('fallback');
    }
  }

  publish(status) {
    if (this.status !== status) {
      this.status = status;
      this.onStatus(status);
    }
  }

  destroy() {
    this.closed = true;
    this.releaseFlightView();
    this.dropSkyline();
    this.endArrivals?.();
    this.removeVisible?.();
    this.stopFit?.();
    if (this.tileset) {
      this.tileset.customShader = undefined;
      this.viewer.scene.primitives.remove(this.tileset);
    }
    this.exposure?.destroy();
  }
}
