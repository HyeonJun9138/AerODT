// Sample only on a display refresh, but keep the phase of the requested rate.
// Rounding 40 ms to two 60 Hz frames, or to one 32 Hz frame, overdraws the
// optional view. The median refresh interval is only a rendering budget.
const WINDOW = 31;
const FIRST = 6;
const LONGEST_MS = 250;
const EARLY_MS = 1; // tolerate timestamp quantisation, never accumulate it
// Keep room for composition and the HUD. A succession of missed frames should
// not teach the preview that it owns a longer frame, or freeze it indefinitely.
const MAX_FRAME_BUDGET_MS = 1000 / 30;
const MAX_PREVIEW_GAP_MS = 100;

export class FrameCadence {
  constructor(perSecond) {
    if (!Number.isFinite(perSecond) || !(perSecond > 0)) throw new Error('A cadence needs a rate.');
    this.wantedMs = 1000 / perSecond;
    this.gaps = [];
    this.last = null;
    this.nextMs = null;
    this.read = 0;
    this.periodMs = null;
    this.measurement = null;
    this.deferred = false;
    this.lastMiss = -Infinity;
    this.holdUntil = -Infinity;
    this.recovered=0;
  }

  // Two missed 30 Hz deadlines close together, or one long foreground stall.
  // Hold briefly after recovery so loading and the monitor do not surge back together.
  underPressure(timeMs) {
    const gap=this.last===null?0:timeMs-this.last;
    if (gap>45) {
      this.recovered=0;
      if (gap>=75 || timeMs-this.lastMiss<300) this.holdUntil=timeMs+800;
      this.lastMiss=timeMs;
    } else if(gap>0 && gap<=36 && timeMs<this.holdUntil && ++this.recovered>=2) {
      this.holdUntil=this.lastMiss=-Infinity;
    }
    return timeMs<this.holdUntil;
  }

  // The display's own frame interval (ms): the middle of its recent gaps, or nothing yet.
  get frameMs() {
    return this.summary()?.p50Ms ?? null;
  }

  summary() {
    if (this.gaps.length < FIRST) return null;
    const ordered = [...this.gaps].sort((a, b) => a - b);
    const samples = ordered.length;
    return {samples, p50Ms:ordered[samples >> 1], p75Ms:ordered[Math.floor(samples * .75)]};
  }

  // Called on every frame of the display with its time (ms): whether the picture is drawn on this one.
  due(timeMs, preview = null) {
    if (!Number.isFinite(timeMs)) {this.restart();return true;}
    if (this.last !== null) {
      const gap = timeMs - this.last;
      if(gap<0 || gap>=LONGEST_MS) {
        this.restart();
        this.gaps.length=0;
        this.read=0;
        this.measurement=null;
      }
      if (gap > 0 && gap < LONGEST_MS) {
        this.gaps.push(gap);
        if (this.gaps.length > WINDOW) this.gaps.shift();
        // The pace of a display does not change from frame to frame; reading it now and then is enough.
        if (this.gaps.length >= FIRST && ++this.read % 8 === 1) {
          this.measurement = this.summary();
          this.periodMs = this.measurement.p50Ms;
        }
      }
    }
    this.last=timeMs;
    if(this.nextMs===null || this.interval!==this.wantedMs){
      this.nextMs=timeMs;
      this.interval=this.wantedMs;
    }
    if(timeMs+EARLY_MS<this.nextMs)return false;
    if (preview) {
      if (preview.underPressure && !this.recovered && preview.sinceMs<150) return false;
      const budget = .8 * Math.min(this.periodMs ?? MAX_FRAME_BUDGET_MS, MAX_FRAME_BUDGET_MS);
      // Even when a single frame takes 100 ms, allow one primary-only refresh.
      // The next due refresh after that time must serve the waiting preview.
      if (preview.elapsedMs + preview.drawMs > budget && (!this.deferred || preview.sinceMs + (this.periodMs ?? 0) < MAX_PREVIEW_GAP_MS)) {
        this.deferred = true;
        return false;
      }
    }
    this.deferred = false;
    // Drop expired deadlines, even after a series of budget deferrals.
    this.nextMs += (1+Math.floor((timeMs+EARLY_MS-this.nextMs)/this.interval))*this.interval;
    return true;
  }

  // Reopening a preview has a new first frame, without losing the measured refresh period.
  restart() {
    this.nextMs = null;
    this.deferred = false;
  }
}
