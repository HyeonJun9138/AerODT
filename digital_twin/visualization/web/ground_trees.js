// The trees of a place stood up in 3D (2026-12-17, the drone field's 광화문광장 first): every tree of the place's
// ground database (the provider's own square trees measured from its 3D models, OpenStreetMap trees, crowns found in
// the aerial photograph), its kind from where it stands and the colour of its crown, grown from rules into a small
// kit of shapes and placed by instancing (project_support/tools/ground_tiles: tree_db.py, make_trees.py,
// tree_tiles.py). Static 3D Tiles under the visual assets, three levels by distance, listed in one index.
export const GROUND_TREES_ROOT = '/visual-assets/environment/ground_trees';
const PLACE = /^[a-z0-9_]{1,64}$/;
const MIB = 1024 * 1024;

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
export const TREE_DETAIL = Object.freeze({high: 12, auto: 16, medium: 16, low: 28, handheld: 28, light: 40});
export function treeDetail(quality = 'auto', {handheld = false} = {}) {
  const error = TREE_DETAIL[quality] ?? TREE_DETAIL.auto;
  if (!handheld) return error;
  return quality === 'low' ? TREE_DETAIL.light : quality === 'high' ? TREE_DETAIL.auto : Math.max(error, TREE_DETAIL.handheld);
}

// The tileset for one viewer (each WebGL context holds its own). A drone's views turn all the time: like the photo
// buildings, the trees are asked for at the level a picture wants, whether or not the camera is moving.
export async function addGroundTrees(C, viewer, trees, {cacheMiB = 96, error = TREE_DETAIL.auto} = {}) {
  const tileset = await C.Cesium3DTileset.fromUrl(new C.Resource({url: trees.url}), {
    maximumScreenSpaceError: error, cacheBytes: cacheMiB * MIB, maximumCacheOverflowBytes: 32 * MIB,
    foveatedScreenSpaceError: false, cullRequestsWhileMoving: false, dynamicScreenSpaceError: false,
    preloadFlightDestinations: true, enableCollision: false,
  });
  if (viewer.isDestroyed?.()) {tileset.destroy(); return null;}
  tileset.aerodtGroundTrees = trees.place;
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
  return addGroundTrees(C, viewer, site, options);
}

// Every Cesium context has its own primitives. Only the two small indices are shared by
// simultaneous viewers, never a WebGL resource. Failed reads may retry on a later update.
const pendingIndices = new Map();
function requestIndex(root) {
  if (!pendingIndices.has(root)) {
    pendingIndices.set(root, readIndex(root).finally(() => pendingIndices.delete(root)));
  }
  return pendingIndices.get(root);
}

export class GroundPlaces {
  constructor(C, viewer, {home = null, enabled = () => true, error = TREE_DETAIL.handheld,
    index = requestIndex, trees = true} = {}) {
    Object.assign(this, {C, viewer, home, enabled, error, index});
    this.layers = [{root: GROUND_STRUCTURES_ROOT, range: 4800}];
    if (trees) this.layers.push({root: GROUND_TREES_ROOT, range: 1550, forest: true});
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
        layer.sites.push({...tile, forest: layer.forest, center: this.C.Cartesian3.fromDegrees(lon, lat)});
      }
      this.next = 0;
      this.viewer.scene.requestRender();
    }).catch(() => {layer.retryAt = performance.now() + 10000;}).finally(() => {layer.pending = null;});
  }

  update(now = performance.now()) {
    if (this.closed || now < this.next || this.viewer.isDestroyed?.()) return;
    this.next = now + 250;
    const eye = this.viewer.scene.camera?.positionWC;
    const wanted = new Set();
    const visible = this.enabled();
    for (const layer of this.layers) {
      if (!visible) break;
      if (!layer.sites) {this.read(layer, now); continue;}
      let nearest, best = Infinity;
      for (const site of layer.sites) {
        const distance = eye ? this.C.Cartesian3.distance(eye, site.center) : Infinity;
        const held = this.active.has(site.url);
        const home = site.place === this.home;
        if (!home && distance > layer.range * (held ? 1.18 : 1)) continue;
        if (layer.forest) {
          // Adjacent surveys include some of the same trees and hills. Keep one, with hysteresis.
          const score = (home && distance > 2200 ? 2200 : distance) - (held ? 120 : 0);
          if (score < best) {best = score; nearest = site;}
        } else wanted.add(site);
      }
      if (nearest) wanted.add(nearest);
    }
    for (const item of this.active.values()) {
      if (wanted.has(item.site)) continue;
      this.active.delete(item.site.url);
      if (item.tileset) this.viewer.scene.primitives.remove(item.tileset);
    }
    for (const site of wanted) {
      if (this.active.has(site.url) || now < this.retry.get(site.url)) continue;
      const item = {site};
      this.active.set(site.url, item);
      const attach = site.forest ? addGroundTrees : addGroundStructure;
      attach(this.C, this.viewer, site, {error: this.error, cacheMiB: 48}).then(tileset => {
        if (!tileset || this.viewer.isDestroyed?.()) return;
        if (this.active.get(site.url) !== item) {
          this.viewer.scene.primitives.remove(tileset);
          return;
        }
        item.tileset = tileset;
        if (site.forest) tileset.maximumScreenSpaceError = this.error;
      }).catch(() => {
        if (this.active.get(site.url) !== item) return;
        this.active.delete(site.url);
        this.retry.set(site.url, performance.now() + 10000);
      });
    }
  }

  setDetail(error) {
    this.error = error;
    for (const {site, tileset} of this.active.values()) if (site.forest && tileset) tileset.maximumScreenSpaceError = error;
  }

  destroy() {
    this.closed = true;
    this.stop?.();
    if (!this.viewer.isDestroyed?.()) {
      for (const {tileset} of this.active.values()) if (tileset) this.viewer.scene.primitives.remove(tileset);
    }
    this.active.clear();
  }
}
