// Which hills stand between a low sun and the places round the eye: one small picture of the ground's heights, taken from
// the packaged terrain itself, with the shadow each ridge throws and how squarely every slope looks at the sun.
//
// The city's own shadows (sun_shade.js) come from houses and trees and reach a few kilometres. With the sun six degrees up
// a mountain of 800 metres throws its shadow eight kilometres far, over woods, streets and houses alike, and its far side
// has none of the last light. The grid lies like the city's: one step to the right is one step towards the sun, so a
// shadow is found in one walk along each row. All of it is worked out here, off and on; the picture costs one reading a pixel.
const EARTH_M = 6371000;
// Steps across the picture, metres of one, the level of the terrain its heights are taken from (posts some 150 m apart, 300 m).
export const HILL_PLANS = Object.freeze({
  desk: Object.freeze({span: 256, metres: 140, level: 11}),
  hand: Object.freeze({span: 192, metres: 190, level: 10}),
  above: Object.freeze({span: 256, metres: 420, level: 9}),     // for an eye kilometres up (overview_share.js)
});
const AHEAD = .45;               // the middle lies so far ahead of the eye, as a share of half the width
const MOVE_SHARE = .22;          // ...and is moved when it is off by this share of it
const ARRIVE_MS = 1500, LEAVE_MS = 500, AT_ONCE = 3, RETRY_MS = 250, GIVE_UP = 40;

// Heights at the steps of a grid, first the one farthest from the sun, `tangent` how steeply the sun stands. Returns four
// numbers a step: the height up to which hills take the sun away, how squarely the slope looks at the sun (0..1, the sine
// of its height on level ground), the ground's own height, and 1.
export function hillField(heights, span, metres, tangent, out = new Float32Array(span * span * 4)) {
  const length = Math.hypot(1, tangent), up = tangent / length, along = 1 / length, fall = metres * tangent;
  for (let row = 0; row < span; row++) {
    const above = Math.min(span - 1, row + 1) * span, below = Math.max(0, row - 1) * span, line = row * span;
    let shadow = -9000;
    for (let col = span - 1; col >= 0; col--) {
      const i = line + col, right = Math.min(span - 1, col + 1), left = Math.max(0, col - 1);
      const dx = (heights[line + right] - heights[line + left]) / ((right - left) * metres);
      const dy = (heights[above + col] - heights[below + col]) / ((above - below) / span * metres);
      out[i * 4] = shadow;
      out[i * 4 + 1] = Math.max(0, (up - dx * along) / Math.sqrt(1 + dx * dx + dy * dy));
      out[i * 4 + 2] = heights[i];
      out[i * 4 + 3] = 1;
      shadow = Math.max(heights[i], shadow) - fall;
    }
  }
  return out;
}

const word = new Float32Array(1), bits = new Uint32Array(word.buffer);
// A number in the sixteen bits a graphics card reads as a half.
export function half(value) {
  word[0] = value;
  const x = bits[0], sign = x >>> 16 & 0x8000, size = x & 0x7fffffff;
  if (size < 0x38800000) return sign;                    // smaller than the picture needs
  if (size > 0x477fe000) return sign | 0x7bff;
  return sign | size + 0x1000 - 0x38000000 >>> 13;
}

export class HillShade {
  constructor(C, scene, plan, {now = () => performance.now()} = {}) {
    Object.assign(this, {C, scene, now, ...plan});
    this.tiles = new Map(); this.waiting = []; this.active = 0;
    this.front = null; this.presence = 0; this.job = null; this.version = 0;
  }

  // Once a frame: `frame` as sun_shade.js keeps it, the eye in it, and the way it looks. `wanted`: how low the sun is.
  // Returns true when a new picture is there to be laid.
  update(frame, eye, ahead, wanted, step) {
    if (!this.scene.terrainProvider?.metadata && !this.scene.globe?.terrainProvider?.metadata) return false;
    const reach = this.span * this.metres / 2, front = this.front, goal = [eye[0] + ahead[0] * reach * AHEAD, eye[1] + ahead[1] * reach * AHEAD];
    const same = front?.frame === frame && Math.hypot(goal[0] - front.middle[0], goal[1] - front.middle[1]) < reach * MOVE_SHARE;
    // Under another sun the old shadows go before the new ones come.
    const next = this.made, stale = front && front.frame !== frame && this.C.Cartesian3.angleBetween(front.frame.sun, frame.sun) > .02;
    const target = front && wanted > 0 && !stale ? 1 : 0;
    if (this.presence !== target) {
      this.presence = target > this.presence ? Math.min(1, this.presence + step / ARRIVE_MS) : Math.max(0, this.presence - step / LEAVE_MS);
      this.scene.requestRender?.();
    }
    if (next && (!stale || this.presence === 0)) {
      this.made = null; this.front = next; this.version++;
      this.scene.requestRender?.();
      return true;
    }
    if (wanted > 0 && !same && !this.made && this.job?.frame !== frame &&
        (this.missing?.frame !== frame || this.now() >= this.missing.retryAt)) this.start(frame, goal);
    if (this.job) this.scene.requestRender?.();
    return false;
  }

  start(frame, goal) {
    const unit = this.metres * 4, middle = goal.map(v => Math.round(v / unit) * unit), job = this.job = {frame, middle};
    this.heights(job).then(heights => {
      if (this.job !== job || this.gone) return;
      this.job = null;
      // A missing region must not consume a grid pass on every render.
      this.missing = heights ? null : {frame, retryAt: this.now() + 10000};
      if (!heights) return;
      const field = hillField(heights, this.span, this.metres, frame.tangent), texels = new Uint16Array(field.length);
      for (let i = 0; i < field.length; i++) texels[i] = half(field[i]);
      this.made = {frame, middle, texels, matrix: new this.C.Matrix4()};
      this.scene.requestRender?.();
    }).catch(() => {
      if (this.job === job) { this.job = null; this.missing = {frame, retryAt: this.now() + 10000}; }
    });
  }

  // The ground's heights at the steps, in the level frame: the Earth falls away from it.
  async heights({frame, middle}) {
    const {C, span, metres} = this, {origin, x, y} = frame, at = C.Cartographic.fromCartesian(origin);
    const sin = Math.sin(at.longitude), cos = Math.cos(at.longitude), sinLat = Math.sin(at.latitude), cosLat = Math.cos(at.latitude);
    const east = v => -sin * v.x + cos * v.y, north = v => -sinLat * cos * v.x - sinLat * sin * v.y + cosLat * v.z;
    // Radii of the Earth's bend at that latitude, along and across the meridian.
    const w = Math.sqrt(1 - .00669438 * sinLat * sinLat), round = 6378137 / w, bend = 6378137 * (1 - .00669438) / w ** 3;
    const wide = Math.PI / 2 ** this.level, spots = new Float64Array(span * span * 2), wanted = new Map();
    for (let row = 0; row < span; row++) for (let col = 0; col < span; col++) {
      const a = middle[0] + (col + .5 - span / 2) * metres, b = middle[1] + (row + .5 - span / 2) * metres;
      const e = a * east(x) + b * east(y), n = a * north(x) + b * north(y), i = (row * span + col) * 2;
      const lat = at.latitude + n / bend, lon = at.longitude + e / (round * Math.cos(at.latitude + n / bend / 2));
      spots[i] = (lon + Math.PI) / wide; spots[i + 1] = (Math.PI / 2 - lat) / wide;
      const key = Math.floor(spots[i]) * 1e5 + Math.floor(spots[i + 1]);
      if (!wanted.has(key)) wanted.set(key, null);
    }
    await Promise.all([...wanted.keys()].map(async key => wanted.set(key, await this.tile(key))));
    if ([...wanted.values()].every(tile => !tile)) return null;
    const heights = new Float32Array(span * span);
    for (let i = 0; i < heights.length; i++) {
      const u = spots[i * 2], v = spots[i * 2 + 1], tile = wanted.get(Math.floor(u) * 1e5 + Math.floor(v));
      const a = middle[0] + (i % span + .5 - span / 2) * metres, b = middle[1] + (Math.floor(i / span) + .5 - span / 2) * metres;
      const fall = at.height + (a * a + b * b) / (2 * EARTH_M);
      if (!tile) {heights[i] = -fall; continue;}
      const side = tile.side - 1, p = (u - Math.floor(u)) * side, q = (v - Math.floor(v)) * side, c = Math.min(side - 1, Math.floor(p)), r = Math.min(side - 1, Math.floor(q));
      const f = p - c, g = q - r, o = r * tile.side + c, {values: h} = tile;
      heights[i] = (h[o] * (1 - f) + h[o + 1] * f) * (1 - g) + (h[o + tile.side] * (1 - f) + h[o + tile.side + 1] * f) * g - fall;
    }
    await new Promise(done => setTimeout(done));   // the shadows are the next picture's work
    return heights;
  }
  // The heights of one tile of the terrain the globe stands on, north row first; the store of the browser has most of them.
  tile(key) {
    if (!this.tiles.has(key)) {
      if (this.tiles.size > 90) this.tiles.delete(this.tiles.keys().next().value);
      const loading = new Promise(done => {this.waiting.push({key, done, tries: 0}); this.drain();});
      this.tiles.set(key, loading);
      loading.then(value => {if (!value && this.tiles.get(key) === loading) this.tiles.delete(key);});
    }
    return this.tiles.get(key);
  }
  drain() {
    while (this.active < AT_ONCE && this.waiting.length) {
      const ask = this.waiting.shift(), provider = this.scene.globe?.terrainProvider ?? this.scene.terrainProvider;
      let coming;
      try {coming = provider?.requestTileGeometry?.(Math.floor(ask.key / 1e5), ask.key % 1e5, this.level);} catch {}
      if (coming === undefined) {
        // The terrain in view has the provider's few places.
        if (++ask.tries > GIVE_UP || this.gone) {ask.done(null); continue;}
        this.waiting.push(ask);
        this.later ??= setTimeout(() => {this.later = null; this.drain();}, RETRY_MS);
        return;
      }
      this.active++;
      Promise.resolve(coming).then(data => {
        const values = data?._buffer, side = data?._width;
        ask.done(side > 1 && data._height === side && values?.length === side * side ? {side, values: Float32Array.from(values)} : null);
      }, () => ask.done(null)).finally(() => {this.active--; this.drain();});
    }
  }
  clear() {
    this.gone = true; this.job = this.made = this.front = this.missing = null; this.presence = 0;
    clearTimeout(this.later); for (const ask of this.waiting.splice(0)) ask.done(null);
    this.tiles.clear();
  }
}
