// Where the aircraft is drawn between the flight's reports.
//
// The flight reports its state about every 47 ms (a 40 ms step, as the server's timer lets it run),
// and the reports do not arrive evenly: measured in the studio, 36 to 58 ms apart. The picture is
// drawn far more often. The studio used to slide from the last report to the new one over a fixed
// 48 ms from the moment the new one arrived: when the next came later than that the aircraft stood
// still until it did, and when it came sooner the aircraft jumped the rest of the way. Measured over
// a flight, the aircraft did not move at all in 13% of the frames and moved more than 1.75 times its
// true step in 8% (2026-11-21 user report: flying well, then a hitch, again and again; frame times
// were even, the motion was not).
//
// So the aircraft is drawn by the flight's own clock instead of by when reports happen to arrive.
// Every report carries the flight time it is for (`time_s`). The timeline keeps the last few, works
// out how the flight's clock runs against this page's (from the reports that arrived soonest), and
// draws the aircraft where it was a short, fixed while ago: between the two reports either side of
// that moment, in proportion. A report that is late changes nothing as long as it is in before its
// moment is drawn, which the delay sees to; when one is later still, the aircraft carries on at its
// last reported speed and turn for up to a quarter of a second, and meets the late report without a
// jump. What is drawn is 55 ms behind the newest report, where it used to be 0 to 48 ms behind.
//
//
// Reports that are late by more than that (2026-11-30 user report: the flight hitches whenever a new
// area of photo buildings comes in). Watched from another computer, the reports share the line with
// the map: a few megabytes of building tiles fill it, and the reports queue behind them. Through a
// 30 Mbit/s line the pictures stayed at 32 a second while reports came up to 309 ms apart, and the
// aircraft stood still in 20 frames of a flight and leapt in 9. So the picture's distance behind the
// newest report is not fixed: every picture notes how old the newest report is, and when that is more
// than carrying on covers comfortably the picture falls further behind, as far as the worst of the
// last few seconds asks for, and comes back as the line clears. The drawn clock never stops to wait
// and never leaps to catch up: it runs a little slower or a little faster until it is where it
// should be, so a late report costs a moment of slower flight in place of a stop and a jump. The same
// recorded arrivals drawn both ways: stood still 20 and leapt 10 before, 0 and 0 after, with the
// picture 89 ms behind on average and 266 ms at the most (it is 55 ms on a clear line, as before).
//
// Presentation only: the flight is not told, slowed or predicted. A paused aircraft, or one that has
// hit something, is drawn as reported.
import {interpolateFlight} from './drone_controls.js';

export const TIMELINE = Object.freeze({
  delayS: .055,     // how far behind the newest report the picture runs on a clear line
  aheadS: .25,      // how long a late report is covered for by carrying on (an eighth of a second until 2026-11-30)
  keepS: 1.2,       // how much of the flight is kept (more than the furthest the picture falls behind)
  coverS: .07,      // of a report's lateness, what is left to carrying on; the rest the picture falls behind by
  marginS: .012,    // and this much to spare
  maxDelayS: .8,    // the furthest behind the picture is let fall
  holdS: .18,       // let a burst drain before reducing its reserve
  repeatS: 3.4,     // keep the common part of two nearby outages across the next one
  releaseS: .45,    // release surplus reserve; the motion limits below still pace the picture
  slowest: .6,      // the drawn clock against the true one while falling behind
  fastest: 1.15,    // and while catching up
  easeS: .12,       // how gently it goes over to either (seconds, time constant)
  snapS: 1,         // further off than this the picture is put where it belongs at once
  catchUp: .5,      // how fast the clocks' offset follows a report that arrived sooner than any before
  drift: .01,       // and how slowly it lets go of that
  jumpM: 40,        // further than this between two reports is not flown, it is a new place
});

const finite = value => Number.isFinite(value);

export class FlightTimeline {
  constructor(settings = TIMELINE) {
    this.settings = settings;
    this.reset();
  }

  reset() {
    this.reports = [];
    this.lead = null;      // flight seconds minus page seconds, for a report that arrives at once
    this.still = false;    // the flight's clock is not running (paused)
    this.rate = this.requested = 1;
    this.rateAnchor = null;
    this.measuredRate = null;
    this.drawnTime = -Infinity;
    this.sampledAt = null;                 // page seconds of the last picture
    this.resetDelay();
  }

  resetDelay() {
    this.late = this.peak = this.previousPeak = 0;
    this.lateAt = this.peakAt = -Infinity;
    this.age = null;                       // how old it was at the last picture (null: paused, or nothing yet)
    this.delay = this.settings.delayS;     // how far behind the picture runs now
  }

  // A report from the flight, received at `nowMs` of the page's clock.
  push(state, nowMs) {
    if (!state || !finite(state.time_s) || !finite(nowMs)) return;
    const {reports, settings} = this, last = reports.at(-1), time = state.time_s, now = nowMs / 1000;
    if (last) {
      const far = Math.hypot(state.north_m - last.state.north_m, state.east_m - last.state.east_m,
        state.altitude_m - last.state.altitude_m) > settings.jumpM;
      if (time < last.time || far) this.reset();          // another flight, or put somewhere else
      else if (time === last.time) {                      // the clock stands: paused
        last.state = state;
        this.still = true;
        this.rateAnchor = null;
        this.measuredRate = null;
        return;
      }
    }
    const requested = state.playback_requested ?? 1;
    if (requested !== this.requested || this.still || !this.rateAnchor) {
      this.requested = this.rate = requested;
      this.rateAnchor = {time, now};
      this.measuredRate = null;
      this.lead = null;
      this.resetDelay();
    } else if (requested > 1 && now-this.rateAnchor.now >= (this.measuredRate === null ? .12 : .6)) {
      // A busy host may fit fewer fixed steps in its publication budget. Pace
      // the picture from delivered flight seconds and keep the clock continuous.
      const measured = (time-this.rateAnchor.time)/(now-this.rateAnchor.now);
      const rate = Math.max(.1, Math.min(requested, measured));
      // Establish the first estimate promptly. Preserving the initial 8×
      // prediction on a busy 2× host would keep the pose ahead of its samples.
      this.lead = this.measuredRate === null ? time - now*rate : this.lead + now*(this.rate-rate);
      this.measuredRate = measured;
      this.rate = rate;
      this.resetDelay();
      this.rateAnchor = {time, now};
    }
    const lead = time - now*this.rate;
    if (this.still) {
      // Running again: the clocks are matched afresh, and the flight takes up from where it stood
      // (what led up to the pause is behind what is on the screen now).
      this.lead = lead;
      this.reports.splice(0, this.reports.length - 1);
    } else if (this.lead === null) this.lead = lead;
    else {
      // Reports released in a batch describe the same wait. Repeating the
      // slow clock adjustment for every queued packet makes the camera brake
      // just when the link has cleared.
      const spacing = (now - last.now)*this.rate/(time - last.time);
      const drift = settings.drift * Math.min(1, Math.max(0, spacing));
      this.lead += (lead - this.lead) * (lead > this.lead ? settings.catchUp : drift);
    }
    this.still = false;
    this.reports.push({time, state, now});
    while (this.reports.length > 2 && this.reports[0].time < time - settings.keepS*this.requested) this.reports.shift();
  }

  // What to draw at `nowMs` of the page's clock; null before the first report.
  sample(nowMs) {
    const {reports, settings} = this, last = reports.at(-1);
    if (!last) return null;
    if (reports.length === 1 || !finite(nowMs)) return last.state;
    // While paused the page's clock runs on and the flight's does not: what was still to be drawn
    // when it paused is drawn out, and then the aircraft stands where it was reported.
    const now = nowMs / 1000, mapped = this.lead + now*this.rate;   // the flight's clock at this picture
    const target = mapped - this.delay*this.rate;
    const limit = last.time + (this.still?0:settings.aheadS);
    let time = target;
    if (finite(this.drawnTime) && this.sampledAt !== null && Math.abs(target - this.drawnTime) <= settings.snapS*this.rate) {
      // A true step, and then towards where it should be: eased into, and at no less than `slowest`
      // and no more than `fastest` of the true pace. On a clear line there is nothing to make up.
      const since = Math.max(0, now - this.sampledAt), flown = since*this.rate;
      const off = (target - this.drawnTime - flown)*(1 - Math.exp(-since/settings.easeS));
      time = this.drawnTime + flown + Math.max(flown*(settings.slowest - 1), Math.min(flown*(settings.fastest - 1), off));
    }
    // Let the last 40 ms of dead reckoning taper off at the horizon when
    // even the slower clock will run out of data. Keep the same hard limit.
    const tail = Math.min(.04, settings.aheadS);
    if (!this.still && !last.state.paused && last.state.phase !== 'collision' && tail > 0 &&
        finite(this.drawnTime) && this.drawnTime < limit && time > limit - tail) {
      const start = Math.max(this.drawnTime, limit - tail);
      time = start - (limit - start)*Math.expm1(-(time - start)/tail);
    }
    time = Math.max(this.drawnTime, Math.min(time, limit));
    if (!this.still) {
      // A single busy frame or radio stall should not leave the controls half
      // a second behind for the next minute. Group consecutive late frames
      // into one outage. Only repeated gaps need a lasting reserve, and only
      // one normal report of tolerance for the phase of the previous gap.
      // Keep the same bounds on the speed of the displayed flight.
      const threshold = settings.delayS + settings.coverS - settings.marginS;
      const wasLate = this.age > threshold;
      const age = this.age = (mapped - last.time)/this.rate;
      const since = this.sampledAt === null ? 0 : Math.max(0, now - this.sampledAt);
      const late = age > threshold;
      if (late) {
        if (!wasLate) {
          this.previousPeak = now - this.lateAt <= settings.repeatS ? this.peak : 0;
          this.peak = 0;
        }
        this.peak = Math.max(this.peak, age);
        if (age >= this.late) {
          this.late = age;
          this.peakAt = now;
        }
        this.lateAt = now;
      }
      // A smaller, continuing gap should not renew the larger one's hold.
      if (!late && this.late > 0 && now - this.peakAt > settings.holdS) {
        const reserve = this.previousPeak && now - this.lateAt <= settings.repeatS
          ? Math.min(this.peak, this.previousPeak + settings.delayS) : 0;
        this.late += (reserve - this.late)*(1 - Math.exp(-since/settings.releaseS));
        if (this.late < threshold) this.late = 0;
      }
      this.delay = Math.min(settings.maxDelayS, Math.max(settings.delayS, this.late - settings.coverS + settings.marginS));
    }
    else this.age = null;
    this.sampledAt = now;
    this.drawnTime = time;
    if (time >= last.time) return this.carryOn(time - last.time);
    for (let index = reports.length - 2; index >= 0; index--) {
      const from = reports[index];
      if (time < from.time) continue;
      const to = reports[index + 1];
      return interpolateFlight(from.state, to.state, (time - from.time) / (to.time - from.time));
    }
    return reports[0].state;
  }

  // The newest report, carried on for `seconds` at the speed and turn it reported.
  carryOn(seconds) {
    const {reports, settings} = this, last = reports.at(-1), state = last.state;
    // Stopped is stopped; an aircraft rolling along the runway carries on like one in the air.
    if (this.still || state.paused || state.phase === 'collision') return state;
    const dt = Math.min(Math.max(0, seconds), settings.aheadS);
    const pose = {...state};
    if (finite(state.north_mps)) pose.north_m = state.north_m + state.north_mps * dt;
    if (finite(state.east_mps)) pose.east_m = state.east_m + state.east_mps * dt;
    if (finite(state.climb_mps)) pose.altitude_m = state.altitude_m + state.climb_mps * dt;
    const before = reports.at(-2);
    if (before && last.time > before.time) {
      // The turn it was making between its last two reports.
      const turn = ((state.heading_deg - before.state.heading_deg + 540) % 360 - 180) / (last.time - before.time);
      pose.heading_deg = (state.heading_deg + turn * dt + 360) % 360;
    }
    return pose;
  }
}
