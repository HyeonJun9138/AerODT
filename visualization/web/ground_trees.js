// The trees of a place stood up in 3D (2026-12-17, the drone field's 광화문광장 first): every tree of the place's
// ground database (the provider's own square trees measured from its 3D models, OpenStreetMap trees, crowns found in
// the aerial photograph), its kind from where it stands and the colour of its crown, grown from rules into a small
// kit of shapes and placed by instancing (tools/ground_tiles: tree_db.py, make_trees.py,
// tree_tiles.py). Static 3D Tiles under the visual assets, three levels by distance, listed in one index.
import {DETAIL, HAND_DETAIL} from './detail_grades.js';
export const GROUND_TREES_ROOT = '/visual-assets/environment/ground_trees';
const PLACE = /^[a-z0-9_]{1,64}$/;
const MIB = 1024 * 1024;
// Baked on the bare-earth surface. Per viewer, keep at most one district of
// each kind. Railings use their own close-range viewer request volumes.
const STREET_LAYERS = [
  {name: 'road_bridges', range: 1800, light: 1430, height: 1250},
  {name: 'road_curbs', range: 1010, light: 770},
  {name: 'road_signals', range: 1070, light: 865},
  {name: 'road_barriers', range: 1750, light: 1620},
];

const SEASONS = ['spring', 'summer', 'autumn', 'winter'];
const seasonOverrides = new WeakMap();

// The season of a date by Seoul's calendar day, including the nine hours before the UTC date changes.
export const seasonOn = date => SEASONS[Math.floor(((new Date(date.getTime() + 9 * 3600000).getUTCMonth() + 10) % 12) / 3)];

// A viewer can be replaying a different date from the other windows.
export function vegetationSeason(C, viewer) {
  const choice = seasonOverrides.get(viewer);
  if (choice) return choice;
  const time = viewer?.clock?.currentTime;
  return seasonOn(time && C?.JulianDate?.toDate ? C.JulianDate.toDate(time) : new Date());
}

export function setVegetationSeason(viewer, season) {
  if (!viewer || viewer.isDestroyed?.()) return;
  if (SEASONS.includes(season)) seasonOverrides.set(viewer, season);
  else seasonOverrides.delete(viewer);
  viewer.scene?.requestRender?.();
}

// tree_glb.py packs the leaf sprays, clumps, ground cover and wood into four
// quadrants. A spray's column and a clump's quadrant both identify the species.
// Keep the bark, evergreen needles and the opaque hill canopy distinct. Vary
// pigments across each crown without another texture or a draw per tree.
const FOLIAGE = `
// The same atlas clump can be a tiny part of a near tree or a complete
// crown. Give it gaps between sprays without another texture fetch. Smooth
// the four neighbours in leaf space so the pattern stays put during flight.
float sprayDensity(vec2 p) {
    vec2 cell = floor(p), w = fract(p);
    w = w * w * (3. - 2. * w);
    vec4 h = fract(dot(cell, vec2(.1031, .11369)) + vec4(0., .1031, .11369, .21679));
    h *= h + 33.33;
    h = fract(h * (h + h));
    return mix(mix(h.x, h.y, w.x), mix(h.z, h.w, w.x), w.y);
}

void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial m) {
    vec3 worldOffset = mat3(czm_model) * fsInput.attributes.positionMC;
    // Only a supplementary stand has a non-zero exclusion square. Keep the
    // original aerial survey inside it, including its trunks and undergrowth.
    if (u_treeSurvey.w > 0.) {
        vec3 delta = (czm_model[3].xyz - u_treeSurvey.xyz) + worldOffset;
        vec3 east = normalize(vec3(-u_treeSurvey.y, u_treeSurvey.x, 0.));
        vec3 north = cross(normalize(u_treeSurvey.xyz), east);
        vec2 local = abs(vec2(dot(delta, east), dot(delta, north)));
        if (max(local.x, local.y) < u_treeSurvey.w) discard;
    }
    vec2 uv = fsInput.attributes.texCoord_0;
    if (uv.x >= .5 && uv.y >= .5) return;
    bool grass = uv.y >= .5;
    bool spray = uv.x < .5 && !grass;
    float kind = spray ? floor(uv.x * 8.) : step(.75, uv.x) + 2. * step(.25, uv.y);
    bool needles = !grass && kind > 2.5;
    bool ginkgo = !grass && kind == 2.;
    // Offset by the tile origin before folding the coordinates, so successive
    // levels of the same stand keep the same variation when the view moves.
    vec3 p = worldOffset + mod(czm_model[3].xyz, 128.);
    vec3 q = fract(vec3(p.x + p.z, p.y - p.x, p.z - p.y) * vec3(3., 2., 5.) / 128.);
    q = q * (1. - q) * 4.;
    float patchTone = dot(q, vec3(.43, .18, .39));
    float lightness = dot(m.diffuse, vec3(.27, .65, .08));
    vec3 leaves = m.diffuse * mix(vec3(.73, .82, .92), vec3(1.19, 1.09, .93), patchTone);
    if (needles) {
        leaves *= vec3(.85, .96, 1.08);
    } else if (u_leafSeason < .5) {
        leaves = mix(leaves, lightness * vec3(1.25, 1.54, .44), .34 + .25 * patchTone);
    } else if (u_leafSeason > 2.5) {
        // The close meshes have real limbs. Shed their sprays, leaving sparse
        // russet inner clumps. Distant woods keep a muted canopy silhouette.
        if (spray || (!grass && m.roughness < .9 && m.alpha < .84)) discard;
        leaves = lightness * (grass ? vec3(1.42, 1.06, .57) : vec3(.83, .71, .56));
    } else if (u_leafSeason > 1.5) {
        vec3 russet = mix(vec3(1.47, .36, .11), vec3(2.15, 1.03, .17), patchTone);
        vec3 fall = ginkgo ? vec3(2.33, 1.68, .13) : grass ? vec3(1.41, 1.14, .45) : russet;
        leaves = mix(leaves, lightness * fall, ginkgo ? .96 : smoothstep(.18, .77, patchTone));
    }
    // Even on the closest tile, dense woods use crossed clumps for speed.
    // Thin their rims, shade each spray and tilt some of the leaf normals
    // skyward. Fade the detail before it becomes subpixel in distant trees.
    float detail = 1. - smoothstep(38., 112., length(fsInput.attributes.positionEC));
    if (detail > 0. && !spray && !grass && m.roughness < .9) {
        vec2 card = fract(uv * 4.) - .5;
        float rim = smoothstep(.03, .265, dot(card, card));
        float cluster = sprayDensity(card * 10. + kind * 5.);
        vec2 slant = mat2(.8, .6, -.6, .8) * card;
        float tips = sprayDensity(slant * vec2(34., 49.) + cluster * 1.2);
        float density = mix(cluster, tips, .62);
        if (density < detail * (.235 + .425 * rim)) discard;
        vec3 up = czm_viewRotation * normalize(czm_viewerPositionWC);
        m.normalEC = normalize(m.normalEC + up * (detail * (.06 + .81 * tips)));
        leaves *= 1. + detail * (1.16 * (tips - .54) + .36 * (cluster - .5) - .18 * rim);
    }
    // Light passing through thin leaves on the side facing away from the key.
    float back = max(0., -dot(normalize(fsInput.attributes.normalEC), czm_lightDirectionEC));
    m.diffuse = leaves;
    m.emissive += leaves * (.12 * back) * min(vec3(1.), czm_lightColor);
}`;

// The structures AeroDT modelled itself where the provider's buildings are older than the place (2026-12-17:
// 광화문광장's 감사의 정원 and others), as static 3D Tiles the same way as the trees.
export const GROUND_STRUCTURES_ROOT = '/visual-assets/environment/ground_structures';

// The same small indices serve fixed drone starts and moving operation views. Coordinates are
// the survey origins in WGS84. Tile transforms already include their surveyed ground heights.
async function readIndex(root, {fetch = globalThis.fetch, signal} = {}) {
  const response = await fetch(`${root}/index.json`, {cache: 'no-cache', signal});
  if (!response.ok) throw new Error(`Ground assets HTTP ${response.status}`);
  return (await response.json())?.places ?? {};
}

function entry(root, place, record) {
  const version = record?.version;
  if (!PLACE.test(place) || typeof version !== 'string' || !version) return null;
  return {place, version, url: `${root}/${place}/tileset.json?v=${encodeURIComponent(version)}`};
}

export async function loadPlaceTiles(root, place, options) {
  if (typeof place !== 'string' || !PLACE.test(place)) return null;
  try {
    return entry(root, place, (await readIndex(root, options))[place]);
  } catch {
    return null;
  }
}

// The place's tree tiles, or null.
export function loadGroundTrees(place, options) {
  return loadPlaceTiles(GROUND_TREES_ROOT, place, options);
}

// The place's own modelled structures, or null.
export function loadGroundStructures(place, options) {
  return loadPlaceTiles(GROUND_STRUCTURES_ROOT, place, options);
}

// How fine the trees are asked for, as the tileset's screen-space error. At 16 on a 900-pixel-high view the leafy
// near trees stand within about 195 m and the limbed ones within 585 m; at 28 within 110 and 330 m. A handheld page
// (a frame there is counted in draws and triangles: an iPhone's flight room drew 589 commands at 20 frames a second,
// 2026-12-17) and the light quality take the coarser figure; the sharp quality a finer one.
// The figures stand in detail_grades.js; `handheld` is a phone's of 자동 and `light` its coarsest.
const trees = row => row.plants.trees;
export const TREE_DETAIL = Object.freeze({high: trees(DETAIL.high), auto: trees(DETAIL.auto), medium: trees(DETAIL.medium), low: trees(DETAIL.low),
  handheld: trees(HAND_DETAIL.auto), light: trees(HAND_DETAIL.low)});
export function treeDetail(quality = 'auto', {handheld = false} = {}) {
  const rows = handheld ? HAND_DETAIL : DETAIL;
  return trees(rows[quality] ?? rows.auto);
}

// The tileset for one viewer (each WebGL context holds its own). A drone's views turn all the time: like the photo
// buildings, the trees are asked for at the level a picture wants, whether or not the camera is moving.
export async function addGroundTrees(C, viewer, trees, {cacheMiB = 96, error = TREE_DETAIL.auto, foliage = true} = {}) {
  const tileset = await C.Cesium3DTileset.fromUrl(new C.Resource({url: trees.url}), {
    maximumScreenSpaceError: error, cacheBytes: cacheMiB * MIB, maximumCacheOverflowBytes: (trees.street ? 2 : trees.supplement ? 6 : 32) * MIB,
    ...(trees.street ? {allowPicking: false, shadows: C.ShadowMode?.DISABLED} : {}),
    foveatedScreenSpaceError: false, cullRequestsWhileMoving: false, dynamicScreenSpaceError: false,
    preloadFlightDestinations: !trees.supplement && !trees.street, enableCollision: false,
  });
  if (viewer.isDestroyed?.()) {tileset.destroy(); return null;}
  if (foliage && C.CustomShader && C.UniformType?.VEC4 && C.Cartesian4) {
    const season = vegetationSeason(C, viewer);
    tileset.customShader = new C.CustomShader({
      uniforms: {
        u_leafSeason: {type: C.UniformType.FLOAT, value: SEASONS.indexOf(season)},
        u_treeSurvey: {type: C.UniformType.VEC4, value: new C.Cartesian4()},
      },
      fragmentShaderText: FOLIAGE,
    });
    tileset.aerodtSeason = season;
  }
  if (foliage) tileset.aerodtGroundTrees = trees.place;
  else tileset.aerodtGroundStructure = trees.place;
  viewer.scene.primitives.add(tileset);
  viewer.scene.requestRender();
  return tileset;
}

// Our landmarks are single-tile GLBs. Ask for them on approach, even when a chase camera
// points away. Waiting for a tile to enter the frustum leaves an invisible obstacle until
// the much larger city and terrain queues have drained. Keep tiled content on Cesium's path.
export async function addGroundStructure(C, viewer, site, options = {}) {
  if (C.Model?.fromGltfAsync) {
    try {
      const response = await (options.fetch ?? globalThis.fetch)(site.url, {priority: 'high'});
      const root = response.ok && (await response.json())?.root;
      if (viewer.isDestroyed?.()) return null;
      if (root?.content?.uri === 'structures.glb' && !root.children?.length &&
          root.transform?.length === 16 && root.transform.every(Number.isFinite)) {
        const model = await C.Model.fromGltfAsync({
          url: site.url.replace('/tileset.json?', '/structures.glb?'),
          modelMatrix: C.Matrix4.fromArray(root.transform), forwardAxis: C.Axis.X, upAxis: C.Axis.Y,
          allowPicking: false, incrementallyLoadTextures: false, environmentMapOptions: {enabled: false},
        });
        if (viewer.isDestroyed?.()) {model.destroy(); return null;}
        model.aerodtGroundStructure = site.place;
        viewer.scene.primitives.add(model);
        viewer.scene.requestRender();
        return model;
      }
    } catch {
      if (viewer.isDestroyed?.()) return null;
    }
  }
  return addGroundTrees(C, viewer, site, {...options, foliage: false});
}

// Every Cesium context has its own primitives. Only index reads are shared by
// simultaneous viewers, never a WebGL resource. Failed reads may retry on a later update.
const pendingIndices = new Map();
function releaseGroundTiles(viewer, tileset) {
  const shader = tileset.aerodtSeason && tileset.customShader;
  if (!viewer.isDestroyed?.()) viewer.scene.primitives.remove(tileset);
  if (shader && !shader.isDestroyed?.()) shader.destroy?.();
}

function requestIndex(root) {
  if (!pendingIndices.has(root)) {
    pendingIndices.set(root, readIndex(root).finally(() => pendingIndices.delete(root)));
  }
  return pendingIndices.get(root);
}

export class GroundPlaces {
  constructor(C, viewer, {home = null, enabled = () => true, error = TREE_DETAIL.handheld,
    index = requestIndex, trees = true, streets = null} = {}) {
    Object.assign(this, {C, viewer, home, enabled, error, index});
    this.layers = [{root: GROUND_STRUCTURES_ROOT, range: 4800}];
    this.streets = streets;
    if (streets) for (const spec of STREET_LAYERS) {
      this.layers.push({...spec, street: true, root: '/visual-assets/environment/' + spec.name});
    }
    // `trees` may be asked again and again: these stand back while the whole map is planted (groves.js).
    if (trees) this.layers.push({root: GROUND_TREES_ROOT, range: 1550, forest: true, wanted: typeof trees === 'function' ? trees : null});
    this.active = new Map();
    this.retry = new Map();
    this.stop = viewer.scene.preUpdate?.addEventListener(() => this.update());
    this.update();
  }

  read(layer, now) {
    if (layer.pending || now < layer.retryAt) return;
    layer.pending = this.index(layer.root).then(places => {
      if (this.closed) return;
      layer.sites = [];
      for (const [place, record] of Object.entries(places)) {
        const tile = entry(layer.root, place, record);
        const [lon, lat] = Array.isArray(record?.center) ? record.center : [];
        if (!tile || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) continue;
        const supplement = layer.forest && /^vp[0-9]+$/.test(place);
        const half = Number.isFinite(record.coverage_half_m) ? record.coverage_half_m : 950;
        const replacesDeck = layer.name === 'road_bridges' && record.replaces_deck === true;
        const traffic = replacesDeck && Array.isArray(record.traffic) ? record.traffic : null;
        layer.sites.push({...tile, forest: layer.forest, street: layer.street, replacesDeck, traffic, supplement, half, center: this.C.Cartesian3.fromDegrees(lon, lat)});
      }
      this.next = 0;
      this.viewer.scene.requestRender();
    }).catch(() => {layer.retryAt = performance.now() + 10000;}).finally(() => {layer.pending = null;});
  }

  // These are single-tile spans. A loaded tileset.json alone says nothing
  // about its GLB. Keep the photo deck on screen until there is a surface.
  get readyBridge() {
    for (const {site, tileset} of this.active.values()) {
      if (site.replacesDeck && tileset?.show !== false && tileset?.root?.contentReady) return site;
    }
    return null;
  }
  get readyDeck() { return this.readyBridge?.place ?? null; }

  update(now = performance.now()) {
    if (this.closed || now < this.next || this.viewer.isDestroyed?.()) return;
    this.next = now + 250;
    const eye = this.viewer.scene.camera?.positionWC;
    const wanted = new Set();
    const visible = this.enabled();
    const light = this.error >= TREE_DETAIL.handheld;
    const camera = this.viewer.scene.camera?.positionCartographic;
    const degrees = 180 / Math.PI;
    const streets = visible && this.streets?.() && camera &&
      Math.abs(camera.longitude * degrees - 126.85) < .55 && Math.abs(camera.latitude * degrees - 37.55) < .25;
    for (const layer of this.layers) {
      if (!visible) break;
      if (layer.street && (!streets || camera.height > (layer.height ?? (light ? 320 : 530)))) continue;
      if (layer.wanted && !layer.wanted()) {this.survey = undefined; continue;}
      const range = light && layer.street ? layer.light : layer.range;
      if (!layer.sites) {this.read(layer, now); continue;}
      let nearest, best = Infinity, port, portBest = Infinity;
      for (const site of layer.sites) {
        const distance = eye ? this.C.Cartesian3.distance(eye, site.center) : Infinity;
        const held = this.active.has(site.url);
        const home = !layer.street && site.place === this.home;
        if (!home && distance > range * (held ? 1.18 : 1)) continue;
        if (site.supplement) {
          const score = distance - (held ? 120 : 0);
          if (score < portBest) {portBest = score; port = site;}
        } else if (layer.forest || layer.street) {
          // Adjacent surveys include some of the same trees and hills. Keep one, with hysteresis.
          const score = (home && distance > 2200 ? 2200 : distance) - (held ? 120 : 0);
          if (score < best) {best = score; nearest = site;}
        } else wanted.add(site);
      }
      if (nearest) wanted.add(nearest);
      if (layer.forest) {
        this.survey = nearest;
        // Keep the aerial survey's hills, islands and waterfront. Its smaller
        // neighbour adds only the missing edge, and only on close approach.
        const reach = this.error >= TREE_DETAIL.handheld ? 600 : 1050;
        if (port && (!nearest || portBest < reach)) wanted.add(port);
      }
    }
    for (const item of this.active.values()) {
      if (wanted.has(item.site)) {
        if (item.site.supplement && item.tileset && item.survey !== this.survey) this.fitStand(item);
        if (item.tileset?.aerodtSeason) {
          const season = vegetationSeason(this.C, this.viewer);
          if (item.tileset.aerodtSeason !== season) {
            item.tileset.customShader.setUniform('u_leafSeason', SEASONS.indexOf(season));
            item.tileset.aerodtSeason = season;
            this.viewer.scene.requestRender();
          }
        }
        continue;
      }
      this.active.delete(item.site.url);
      if (item.tileset) releaseGroundTiles(this.viewer, item.tileset);
    }
    for (const site of wanted) {
      if (this.active.has(site.url) || now < this.retry.get(site.url)) continue;
      const item = {site};
      this.active.set(site.url, item);
      const attach = site.forest || site.street ? addGroundTrees : addGroundStructure;
      const options = site.street ? {foliage: false, error: light ? 7 : 4, cacheMiB: light ? 3 : 6} :
        // The leaf picture alone is 21 MiB of it: with less, a stand stays at its coarsest tiles for ever.
        {error: this.error, cacheMiB: site.supplement ? 26 : 48};
      attach(this.C, this.viewer, site, options).then(tileset => {
        if (!tileset || this.viewer.isDestroyed?.()) return;
        if (this.active.get(site.url) !== item) {
          releaseGroundTiles(this.viewer, tileset);
          return;
        }
        item.tileset = tileset;
        if (site.forest) this.fitStand(item);
        if (site === this.survey) {
          for (const other of this.active.values()) if (other.site.supplement && other.tileset) this.fitStand(other);
        }
      }).catch(() => {
        if (this.active.get(site.url) !== item) return;
        this.active.delete(site.url);
        this.retry.set(site.url, performance.now() + 10000);
      });
    }
  }

  fitStand(item) {
    // A failed or still-pending survey must not cut a hole in the available stand.
    const survey = item.site.supplement && this.active.get(this.survey?.url)?.tileset ? this.survey : undefined;
    item.tileset.maximumScreenSpaceError = survey ? this.error * 1.5 : this.error;
    if (item.survey === survey) return;
    item.survey = survey;
    if (!item.tileset.customShader) return;
    const origin = survey?.center;
    const square = origin ? new this.C.Cartesian4(origin.x, origin.y, origin.z, survey.half) : new this.C.Cartesian4();
    item.tileset.customShader.setUniform('u_treeSurvey', square);
    this.viewer.scene.requestRender();
  }

  setDetail(error) {
    this.error = error;
    for (const item of this.active.values()) {
      if (item.site.forest && item.tileset) this.fitStand(item);
      if (item.site.street && item.tileset) item.tileset.maximumScreenSpaceError = error >= TREE_DETAIL.handheld ? 7 : 4;
    }
  }

  destroy() {
    this.closed = true;
    this.stop?.();
    for (const {tileset} of this.active.values()) if (tileset) releaseGroundTiles(this.viewer, tileset);
    this.active.clear();
  }
}
