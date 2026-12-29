import {BuildingTileFocus, BuildingViewCache, buildingRange, loadVWorldBuildings, vworldBuildingLift, followingBuildingBox, PHOTO_SHADE_GLSL} from '/visualization/building_streaming.js';
import {CameraEnvironment} from '/visualization/camera_environment.js';
import {FRAME_RATE} from '/visualization/frame_pace.js';
import {facadeTextureCodec} from '/visualization/vworld_compressed_textures.js';
import {cutTileset} from '/visualization/clip_tileset.js';
import {groundFitShader, loadGroundFit} from '/visualization/ground_fit.js';

const READY_TIMEOUT_MS = 28000;
// How long the buildings wait to learn which ground they stand on before taking the site's own figure.
const GROUND_WAIT_MS = 8000;
const MIB = 1024 * 1024;
// Whether the fit picture's first row reaches the shader as its top (north) row (Cesium's TextureUniform loading).
const GROUND_FIT_FLIP = 0;
// A rig whose pictures are measured, on a field the aircraft leaves (VDT, `site.photo_buildings_follow_m`): the box of
// buildings kept goes with the view's camera and the aircraft (building_streaming.js followingBuildingBox). It is moved
// in steps of this many metres, not every frame.
const FOLLOW_STEP_M = 40;
// How often the city is laid anew round a view that moves, as on the operations map (globe.js frame).
const LAY_MS = 200;

// The photo buildings of one view of a flight room. A room with the city round it (`city`) shows the operations map's:
// the same circle of photo houses, the same plain blocks behind it as far as the air lets them be seen, the same walls,
// light, landmark towers and dissolving, by the same class (building_streaming.js BuildingTileFocus) and the same row of
// detail_grades.js, whatever kind of flight it is. What is a room's own is the height its houses stand at, how much it
// keeps for views that stand and turn, and the look ahead of a flight. The flat exercise ground and a rig whose pictures
// are measured have a fixed box of buildings and none of that.
export class DroneBuildings {
  // `cacheMiB` is how much of the photo buildings this view keeps in memory. `everyLevel`: the view
  // stays in one place and is looked round beforehand (the pilot's), so it holds the coarser tiles
  // above the ones it draws as well.
  constructor(C, viewer, campus, site, onStatus, {cacheMiB = 48, everyLevel = false, screenSpaceError = 12, city = false} = {}) {
    Object.assign(this, {C, viewer, campus, site, onStatus, cacheMiB, everyLevel, screenSpaceError});
    const {latitude, longitude, height_m: height} = site.origin;
    this.center = C.Cartesian3.fromDegrees(longitude, latitude, height);
    this.city = city;
    // One of the drone places has limits of its own (detail_grades.js `place`).
    this.place = false;
    if (city) {this.environment = new CameraEnvironment(); this.views = new BuildingViewCache(C);}
    this.ready = false;
    this.visible = false;
    this.enabled = false;
  }

  // The `city` part of the row the page is drawn by (detail_grades.js).
  setDetail(city) {
    this.detail = city;
    this.cityFocus?.setDetail(city);
    this.laidAt = null;
  }

  // Whether the city stands and how strongly it is drawn: from 90 % up its walls are solid, under it the ground shows
  // through them, by the rule of the operations map (building_streaming.js setAppearance).
  setAppearance({shown = true, opacity = 1} = {}) {
    this.opacity = opacity;
    this.cityFocus?.setAppearance({opacity});
    if (this.exposure) this.dressBox();
    // Switched off there are no buildings at all, a field's plain ones included.
    if (shown !== this.enabled || !shown) this.setEnabled(shown);
    this.viewer.scene.requestRender();
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this.releaseFlightView();
      this.campus.showBuildings(false);
      if (this.tileset) this.tileset.show = false;
      this.publish('off');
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

  // The words and numbers of these walls, for the houses raised where the photo city has none (world_layers.js).
  get surface() { return this.cityFocus?.surface ?? null; }
  // Whether the city stands in a picture that is looked at at full size: then the far blocks stand behind it.
  get shown() { return Boolean(this.enabled && !this.small && this.tileset?.show); }

  setCityLight(parameters, level, realistic = parameters?.look?.style === 'realistic') {
    if (this.enabled) this.cityFocus?.setCityLight(this.viewer.camera, level, realistic, parameters);
  }

  setDirect(value) {
    this.direct=value;
    this.exposure?.setUniform('u_buildingDirect',value);
    this.laidAt=null;
  }

  setDeckFootprints(rings) {
    this.deckFootprints = rings;
    const {C, tileset} = this;
    // The two viewers have separate WebGL contexts. Each tileset owns its collection,
    // alongside the moving clipping planes that keep the city around the flight.
    if (tileset && cutTileset(C, tileset, rings) !== 'same') this.viewer.scene.requestRender();
  }

  async load() {
    this.publish('loading');
    const {C, viewer, site} = this;
    const {height_m: height, orthometric_height_m: msl, longitude, latitude} = site.origin;
    // Keep the index and the root on the same variant across the terrain wait.
    const codec = facadeTextureCodec(C, viewer.scene);
    if (this.city) C.Resource?._Implementations?.aerodtOffThreadFetch?.prepareIndex?.(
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
      tileset.cacheBytes = this.cacheMiB * MIB;
      tileset.maximumCacheOverflowBytes = Math.max(24, Math.round(this.cacheMiB / 4)) * MIB;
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
      const fit = await Promise.race([fitting, new Promise(resolve => setTimeout(resolve, GROUND_WAIT_MS, null))]);
      if (this.closed) {tileset.destroy(); return;}
      const fitted = fit ? groundFitShader(C, fit, lift, {flip: GROUND_FIT_FLIP}) : null;
      this.fitted = Boolean(fitted);
      this.limit = site.photo_buildings_m ?? site.range_m + 175;
      if (this.city) this.layCity(performance.now(), fitted);
      else this.boxBuildings(fitted);
      if (fitted) {
        const updateEye = () => fitted.updateEye(this.cityFocus?.shader ?? this.exposure, viewer.camera);
        updateEye();
        this.stopFit = viewer.scene.preRender.addEventListener(updateEye);
      }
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

  // The city round this view. Its circle goes by the height of the eye, or by how near the aircraft is that the view goes
  // with from outside (`outside`, set by the scene); round an eye that stands on the field and turns (`standing`) it lies
  // round that eye and not ahead of it, for all of it has been loaded before (surround_preload.js).
  layCity(now, fit = null, frameMs = 0) {
    const {C, viewer, tileset} = this, {camera} = viewer, height = camera.positionCartographic?.height;
    this.laidAt = now;
    if (!this.cityFocus) {
      const focus = this.cityFocus = new BuildingTileFocus(C, tileset, {textured: true, fit, keepMB: this.cacheMiB});
      focus.place = this.place;
      if (this.detail) focus.setDetail(this.detail);
      focus.holdDetail();
      if (this.opacity !== undefined) focus.setAppearance({opacity: this.opacity});
      tileset.maximumScreenSpaceError = focus.baseError();
    }
    if (!Number.isFinite(height)) return;
    const focus = this.cityFocus, {detail} = focus, following = Boolean(this.outside?.()) && !this.small;
    const range = following ? C.Cartesian3.distance(camera.positionWC, this.focus?.() ?? camera.positionWC) : 0;
    const environment = this.environment.update({height, range, following, maximum: buildingRange('auto', height), behind: detail.behind}, now);
    if (this.standing?.() || this.small) environment.focusFraction = 0;
    focus.rangeOverride = this.small ? detail.beside : null;
    focus.update(camera, {height, frameMs, now, view: this.views.read(viewer, {height, environment}, now), targetFps: FRAME_RATE,
      direct: this.direct ?? 1, detail});
  }

  // The walls of a fixed box. Those that let the ground through blend and are another program: made anew when the choice
  // goes over the line.
  dressBox(fitted = this.boxFit) {
    const {C, tileset, opacity = 1} = this, solid = opacity >= .9, share = Math.max(.35, opacity) + .08, former = this.exposure;
    this.boxFit = fitted;
    if (former && this.solidBox === solid) {if (!solid) former.setUniform('u_buildingOpacity', share); return;}
    this.solidBox = solid;
    // The provider's photos have deep baked shadows: they are lifted a little, and the walls are then lit by the
    // scene's sun as the operations map lights them (PHOTO_SHADE_GLSL). The lift used to be several times as
    // strong with no shading at all: pale walls burned out to white, their shadows went magenta, and a block of
    // flats had no lit and unlit side (2026-11-25).
    this.exposure = new C.CustomShader({
      ...(solid ? {} : {translucencyMode: C.CustomShaderTranslucencyMode?.TRANSLUCENT}),
      uniforms: {u_buildingDirect: {type: C.UniformType.FLOAT, value: this.direct ?? 1}, ...fitted?.uniforms,
        ...(solid ? {} : {u_buildingOpacity: {type: C.UniformType.FLOAT, value: share}})},
      ...(fitted?.vertexShaderText ? {vertexShaderText: fitted.vertexShaderText} : {}),
      fragmentShaderText: [
        fitted?.fragmentText ?? '',
        PHOTO_SHADE_GLSL,
        'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {',
        fitted?.hide ?? '',
        `
              vec3 rgb = clamp(material.diffuse, vec3(0.0), vec3(1.0));
              rgb = rgb / (0.86 + 0.14 * rgb);
              material.diffuse = max(vec3(0.008), buildingPhotoShade(rgb, fsInput.attributes.positionEC, fsInput.attributes.positionWC));`,
        solid ? '' : 'material.alpha *= u_buildingOpacity;',
        '}',
      ].join('\n'),
    });
    tileset.customShader = this.exposure;
    former?.destroy?.();
  }

  // The fixed box of a field without the city round it.
  boxBuildings(fitted) {
    const {C, site, tileset, limit} = this;
    this.dressBox(fitted ?? null);
    // Round a field on the real ground the whole view across the river is wanted, not only the campus.
    const follow = site.photo_buildings_follow_m;
    this.follow = Number.isFinite(follow) && follow > limit ? follow : 0;
    // Beyond the photo buildings a place may keep the far stand-ins the relay makes (far_building_ring.js): every
    // building as a plain prism, a draw a tile, out to `far_buildings_m`. The photo meshes stay inside the reach
    // they had, now a circle. Without it the city ended at the box and the ground beyond it lay bare, which a
    // drone a hundred metres up, or a pilot on a hill, looks straight at.
    const far = site.far_buildings_m;
    this.far = Number.isFinite(far) && far > limit && tileset.aerodtFarError > 0 ? far : 0;
    if (this.far) this.circle = {center: C.Cartesian3.clone(this.center), range: limit};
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
  }

  // A feed first opened kilometres into free flight will never see the
  // launch pad. Only real nearby building geometry can retire its fallback.
  observeBuilding(tile) {
    if (this.ready || !this.enabled || !(tile.content?.trianglesLength > 0)) return;
    const box = tile.contentBoundingVolume?.boundingSphere ?? tile.boundingSphere;
    const center = this.city ? this.viewer.camera.positionWC : this.center;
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
  // The monitor has photo houses near it and nothing behind them (detail_grades.js `beside`). It is 295 pixels wide,
  // where a building two kilometres off is three pixels; and the provider's coarsest tiles are about 40 000
  // triangles each whatever detail is asked for (2026-11-30: 49 tiles and 2.05 M triangles in the monitor at
  // any screen-space error from 12 to 48), so only the area kept decides what the monitor costs.
  asMonitor(on) {
    if (this.small === Boolean(on)) return;
    if (on) {
      this.releaseFlightView();
    } else if (this.city && this.enabled && this.tileset && !this.ready) {
      this.deadline = performance.now() + READY_TIMEOUT_MS;
      this.publish('loading');
    }
    this.small = Boolean(on);
    this.laidAt = null;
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
    if (!active || !this.city || !this.enabled || this.small || !tileset ||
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
  followAircraft() {
    const C = this.C, eye = this.viewer.camera.positionWC;
    const craft = this.focus?.() ?? eye;
    const away = C.Cartesian3.distance(craft, this.center);
    const wide = Boolean(this.wide);
    const box = this.box ??= {eye: new C.Cartesian3(), craft: new C.Cartesian3(), away: -1e9, wide: null, reach: 0,
      frame: new C.Matrix4(), back: new C.Matrix4(), local: new C.Cartesian3()};
    if (wide === box.wide && Math.abs(away - box.away) < FOLLOW_STEP_M &&
        C.Cartesian3.distance(eye, box.eye) < FOLLOW_STEP_M && C.Cartesian3.distance(craft, box.craft) < FOLLOW_STEP_M) return;
    C.Cartesian3.clone(eye, box.eye);
    C.Cartesian3.clone(craft, box.craft);
    box.away = away;
    box.wide = wide;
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
      this.circle.range = sides.reach + C.Cartesian3.distance(eye, craft) / 2;
    }
  }

  // `frameMs`: the middle of the room's last frames, by which a city that is too much is drawn more coarsely.
  update(now, recording = false, underPressure = false, frameMs = 0) {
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
    if (this.follow) this.followAircraft();
    if (this.cityFocus && (this.laidAt === null || now - this.laidAt >= LAY_MS)) this.layCity(now, null, frameMs);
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
    this.removeVisible?.();
    this.stopFit?.();
    if (this.tileset) {
      this.tileset.customShader = undefined;
      this.viewer.scene.primitives.remove(this.tileset);
    }
    this.cityFocus?.destroy();
    this.exposure?.destroy();
  }
}
