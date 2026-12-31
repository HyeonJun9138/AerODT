// The map gives way to the flight.
//
// A flight shown in the browser is a stream of small reports; the map round it is megabytes of tiles
// (photo buildings above all: 160 to 340 MiB in a two and a half minute flight across Seoul). Watched
// from another computer both come down one line, and a burst of tiles fills it: the reports queue
// behind the tiles. Through a 15 Mbit/s line reports came up to 0.8 s late, and the aircraft stood
// and leapt (2026-11-30 user report: the flight hitches whenever a new area of buildings comes in).
// The picture can fall behind to cover that (flight_timeline.js), but only so far, and a picture a
// second behind the stick is no way to fly.
//
// So whoever draws the flight tells this gate, every picture, how old the newest report was. While
// the reports are late no new tile is asked for (those on their way finish, and the line drains);
// once they are on time again the map is let back in a step at a time. The same holds when it is the
// page or the server that is busy and not the line: whatever holds the flight up, the map waits.
// A line that has filled once will fill again, so each time the map is held back it comes back to one
// request fewer at a time than before (never fewer than two), and earns that one back only after the
// reports have been on time for a good while. On a line with room to spare none of this happens.
//
// What is bounded is Cesium's request scheduler: how many requests are out at once, to the dashboard
// (its relay carries the photo buildings and the V-World imagery) and in all. Nothing already on its
// way is cancelled, and no tile is given up: a tile not asked for now is asked for a moment later.
export const MAP_GATE = Object.freeze({
  lateS: .13,       // the newest report older than this at a picture: the flight is being held up
  heldS: .25,       // older than this: nothing new is asked for at all
  clearMs: 600,     // on time for this long before the map is let back in
  stepMs: 400,      // and then a step at a time, this far apart
  full: 6,          // steps to the usual numbers (the dashboard relay's six connections)
  each: 3,          // requests in all for every step below that
  floor: 2,         // however often the line fills, the map comes back to at least this many steps
  regainMs: 20000,  // on time for this long: one more step is allowed again
});

function serverKey(origin) {
  try {
    const url = new URL(origin);
    return `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return null;
  }
}

export class MapRequestGate {
  constructor(scheduler, {origin = globalThis.location?.origin, settings = MAP_GATE} = {}) {
    this.scheduler = scheduler;
    this.settings = settings;
    this.key = origin ? serverKey(origin) : null;
    this.level = this.ceiling = settings.full;
    this.lateAt = -Infinity;
    this.steppedAt = -Infinity;
    this.ceilingAt = -Infinity;
    this.usual = null;       // the scheduler's own numbers, kept while they are bounded
    this.closures = 0;       // how many times the map was held back (for a check, not for the page)
  }

  // `ageS`: how old the newest report was at this picture (FlightTimeline.age); `nowMs`: the page's clock.
  // Not a number (no flight, or a paused one): the map is let back in as on a clear line.
  observe(ageS, nowMs) {
    const {settings} = this;
    if (!this.scheduler || !Number.isFinite(nowMs)) return this.level;
    let level = this.level;
    if (Number.isFinite(ageS) && ageS > settings.lateS) {
      if (nowMs - this.lateAt >= settings.clearMs) {
        // Held up afresh: the line (or the page) could not carry what the map was asking for.
        this.closures++;
        this.ceiling = Math.max(settings.floor, Math.min(this.ceiling, Math.max(level, 1)) - 1);
        this.ceilingAt = nowMs;
      }
      this.lateAt = nowMs;
      level = ageS > settings.heldS ? 0 : Math.min(level, 1);
    } else if (nowMs - this.lateAt >= settings.clearMs && nowMs - this.steppedAt >= settings.stepMs) {
      if (!Number.isFinite(ageS)) this.ceiling = settings.full;   // no flight to give way to
      if (level >= this.ceiling && this.ceiling < settings.full && nowMs - Math.max(this.ceilingAt, this.lateAt) >= settings.regainMs) {
        this.ceiling++;
        this.ceilingAt = nowMs;
      }
      if (level < this.ceiling) {level++; this.steppedAt = nowMs;}
    }
    if (level !== this.level) {
      this.level = level;
      this.apply();
    }
    return level;
  }

  apply() {
    const {scheduler, settings, key} = this;
    this.prepareCity(false);
    if (this.level >= settings.full) {this.restore(); return;}
    if (!this.usual) {
      this.usual = {total: scheduler.maximumRequests, server: key ? scheduler.requestsByServer?.[key] : undefined};
    }
    scheduler.maximumRequests = Math.min(this.usual.total, this.level * settings.each);
    if (key) (scheduler.requestsByServer ??= {})[key] = Math.min(this.usual.server ?? scheduler.maximumRequestsPerServer ?? settings.full, this.level);
  }

  restore() {
    const {scheduler, key, usual} = this;
    if (!usual) return;
    scheduler.maximumRequests = usual.total;
    if (key && scheduler.requestsByServer) {
      if (usual.server === undefined) delete scheduler.requestsByServer[key];
      else scheduler.requestsByServer[key] = usual.server;
    }
    this.usual = null;
  }

  // Cesium normally issues a batch per frame. Fast cached replies can
  // finish well before the next frame. Queue one more batch only while a
  // view is loading and nobody flies by hand (the map says when, globe.js
  // frame), leaving actual HTTP connections and the global cap alone.
  prepareCity(active) {
    const {scheduler, key, settings} = this;
    const limits = scheduler?.requestsByServer;
    if (!key || !limits) return;
    if (!active || this.level !== settings.full || this.usual) {
      if (this.leading && limits[key] === 12) limits[key] = 6;
      this.leading = false;
    } else if (limits[key] === 6 && scheduler.maximumRequests >= 12) {
      const network = globalThis.navigator?.connection;
      if (network?.saveData || /2g/.test(network?.effectiveType)) return;
      limits[key] = 12;
      this.leading = true;
    }
  }

  // Runs `ask` with `places` of the dashboard's requests left free for whoever asks after it.
  leaving(places, ask) {
    const {key} = this, limits = this.scheduler?.requestsByServer, all = limits?.[key];
    if (!(places > 0) || !(all > places)) return ask();
    limits[key] = all - places;
    try {return ask();} finally {limits[key] = all;}
  }

  // The flight is over or the view is closed: the map has the line to itself.
  release() {
    this.prepareCity(false);
    this.level = this.ceiling = this.settings.full;
    this.lateAt = this.steppedAt = this.ceilingAt = -Infinity;
    if (this.scheduler) this.restore();
  }
}
