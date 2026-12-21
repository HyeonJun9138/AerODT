// The time a frame is drawn for.
//
// A display shows its frames at an even pace; the moment a frame's code reaches a given line is not as even. The map
// placed everything that moves at the time read in preRender, 3-9 ms after the frame began and alternating from one
// frame to the next (27 and 36 ms apart under a display showing one every 31, measured 2026-11-23 while following an
// aircraft at 8x). Each frame then moved the followed scene by an uneven step: 12 % spread against the frame times,
// 2 % against the times the positions were read for. That spread is the ground judder seen while following.
//
// The browser stamps each frame with the time it began (document.timeline.currentTime, the time a
// requestAnimationFrame callback is handed). Read where the frame begins, that stamp is the one time everything that
// moves on screen in the frame is placed at. It is taken while it is a sane one -- a number, less than a quarter of a
// second old and not ahead of the moment it is read (1 ms of slack for the two clocks' rounding) -- and the moment of
// reading otherwise. Never earlier than a time already handed out.
export const FRAME_STAMP_MS = 250;
// The display's refresh period (`periodMs`, for render_budget.js), read from the same stamps. They fall on the
// display's refreshes, so a missed frame normally gives a multiple of the period.
// A fast minority must count even on a busy GPU. The former third shortest of
// 240 gaps also accepted a few 1-3 ms compositor pulses on a 32 Hz desktop.
// Since the minimum persists until reset, that made the map shrink to 70%
// and prevented recovery for the rest of the flight. Use a lower quantile
// (one period in twelve) with at least three samples in the early window.
// This still distinguishes a 60 Hz panel missing six of every seven frames.
// Ignore background-sized gaps. Reset when hidden, in case monitors change.
export const PERIOD_GAPS = 240, PERIOD_FIRST = 24, PERIOD_LONGEST_MS = 120;

export class FrameClock {
  constructor({stamp = () => globalThis.document?.timeline?.currentTime} = {}) {
    this.stamp = stamp; this.time = -Infinity; this.raw = NaN;
    this.resetPeriod();
  }
  resetPeriod() {
    this.periodMs = undefined; this.lastStamp = NaN; this.gaps = []; this.paced = 0;
    this.shortRun = 0; this.unpaced = false;
  }
  read(raw) {
    const stamped = this.stamp();
    const own = typeof stamped === 'number' && stamped > raw - FRAME_STAMP_MS && stamped <= raw + 1;
    if (own) this.pace(stamped);
    this.raw = raw; this.time = Math.max(this.time, own ? stamped : raw);
    return this.time;
  }
  pace(stamp) {
    const gap = stamp - this.lastStamp;
    this.lastStamp = stamp;
    // Unpaced Chrome can issue hundreds of 0.1 ms callbacks while the
    // canvas is still empty. Their minimum would survive the entire flight.
    // Keep the frame's actual timestamp but ignore these timer pulses when
    // estimating what interval to budget for the display.
    if (gap > 0 && gap < 1) {
      if (++this.shortRun >= PERIOD_FIRST) this.unpaced = true;
      return;
    }
    this.shortRun = 0;
    if (!(gap >= 1 && gap < PERIOD_LONGEST_MS)) return;
    this.gaps.push(gap);
    if (this.gaps.length > PERIOD_GAPS) this.gaps.shift();
    // The period does not change from frame to frame; reading it every eighth frame is enough.
    if (this.gaps.length >= PERIOD_FIRST && ++this.paced % 8 === 1) {
      const rank = Math.max(3, Math.ceil(this.gaps.length / 12));
      const reading = [...this.gaps].sort((a, b) => a - b)[rank - 1];
      // Without vsync there is no fixed display period to hold across
      // changes in workload. Keep the rolling estimate in that case.
      this.periodMs = this.unpaced || this.periodMs === undefined ? reading : Math.min(this.periodMs, reading);
    }
  }
}
