// Keep the path flown (path_styles.js) in the same world frame as the rendered aircraft.
// Only the short moving end needs new Cesium vertices on every frame.
import {FLOWN, flownMaterial} from './path_styles.js';

const SPACING_M = 1.25;
const CHUNK = 16;
const EPSILON_M = 1e-5;

export class DroneTrail {
  constructor(C, scene) {
    this.C = C;
    this.primitives = scene.primitives;
    // Cesium can rebuild all buffers in a collection when a line changes length.
    this.historyLines = this.primitives.add(new C.PolylineCollection());
    this.headLines = this.primitives.add(new C.PolylineCollection());
    this.clear();
  }

  clear() {
    this.time = undefined;
    this.grounded = true;
    this.tip = null;
    this.saved = [];
    this.recent = [];
    this.historyDirty = this.headDirty = false;
    if (this.history) this.history.show = false;
    if (this.head) this.head.show = false;
  }

  line(collection, existing, positions) {
    if (existing) {
      existing.positions = positions;
      return existing;
    }
    return collection.add({positions, width: FLOWN.width, material: flownMaterial(this.C)});
  }

  update(position, {time_s, grounded}, visible) {
    if (time_s < this.time || (this.grounded && !grounded && this.tip)) this.clear();
    this.time = time_s;
    const {Cartesian3} = this.C;
    // End at touchdown, never extend the last flight during taxi.
    if ((!grounded || !this.grounded) && (!this.tip || Cartesian3.distance(this.tip, position) > EPSILON_M)) {
      const anchor = this.recent.at(-1);
      const gap = anchor ? Cartesian3.distance(anchor, position) : Infinity;
      this.tip = gap < EPSILON_M ? anchor : position;
      this.headDirty = true;
      if (gap >= SPACING_M) {
        this.recent.push(position);
        if (this.recent.length > CHUNK) {
          // Both strips share the join. Leave room for the next chunk and its live tip.
          this.saved = this.saved.concat(this.recent.slice(this.saved.length ? 1 : 0));
          // The whole flight stays in sight: once the line is full, every other point of it goes.
          if (this.saved.length > FLOWN.points - CHUNK)
            this.saved = this.saved.filter((point, k, all) => k % 2 === 0 || k === all.length - 1);
          this.recent = [position];
          this.historyDirty = true;
        }
      }
    }
    this.grounded = grounded;
    if (visible && this.historyDirty) {
      this.history = this.line(this.historyLines, this.history, this.saved);
      this.historyDirty = false;
    }
    const atAnchor = this.tip === this.recent.at(-1);
    const hasHead = this.recent.length > 1 || (this.tip !== null && !atAnchor);
    if (visible && this.headDirty && hasHead) {
      const positions = atAnchor ? this.recent.slice() : this.recent.concat(this.tip);
      this.head = this.line(this.headLines, this.head, positions);
      this.headDirty = false;
    }
    if (this.history) this.history.show = visible && this.saved.length > 0;
    if (this.head) this.head.show = visible && hasHead;
  }

  destroy() {
    this.primitives.remove(this.headLines);
    this.primitives.remove(this.historyLines);
  }
}
