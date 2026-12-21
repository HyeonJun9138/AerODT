// What stands round a viewer who stays where they are, loaded before they turn to look at it.
//
// A map fetches only what its camera sees. A pilot standing on a field turns their head to follow
// the aircraft, and every turn showed ground and buildings arriving (2026-11-21 user report: "I am
// standing still, what is round me could be loaded beforehand"). Measured in the drone field's
// pilot view, the aircraft flown once round the pilot in 12 s: the ground was still loading in 372 of
// 384 frames and the buildings in 325, and just the same on the second turn, because the caches were
// too small to keep what the first turn had fetched. With caches that hold one full turn, the second
// turn loaded nothing (2 and 44 frames). So two things are needed: caches big enough for the whole
// circle (the scene sets them), and someone to look round once before the pilot does.
//
// This is that look round, done out of sight. Every few frames it asks the scene to look from the
// same eye toward one direction not yet seen loaded (`look`); the scene loads for that direction
// without drawing it (how is the scene's business: see DroneScene.surroundLook). A few frames later
// it asks whether everything that look wanted is in (`loaded`). A direction is done once it is. The
// first round looks in as few directions as cover the circle, so the bulk arrives soon. The second
// goes round in small steps: a turning view also asks for the large coarse block wherever one pokes
// into the edge of the picture with none of its finer parts in view, and which blocks those are
// depends on exactly where the edge is (a few wide looks left 60 of 320 building tiles for the
// pilot's own turn to fetch). Then it stops, telling the scene to stop loading for a second
// direction (`rest`). A direction that will not finish (a tile the provider never sends) is passed
// over after a while, and the whole look round gives up after a bounded number of looks, so a cache
// too small to hold the circle cannot keep it fetching for ever.
//
// It knows no map library: the scene gives it `look(headingDeg, pitchDeg)`, `loaded()` and `rest()`.
//
// Behind a loading screen there is no flight whose frames must stay short, so the scene may hurry it
// (`step(true)`: a look every frame). A narrow picture also leaves out what is higher and lower than
// its one row of looks; `rowsDeg` adds a wide round at each of those pitches (the hills and towers
// when the viewer looks up at an aircraft, the ground at their feet when it lands beside them).
// `progress` says how far round it has got, for whoever is showing that screen.
//
// One angle of view is not every angle. A wider picture draws the ground from coarser tiles, and a
// globe that has only passed through those on its way to finer ones has their shape but not their
// photograph: looked round at 60 degrees, a turn at 90 still fetched ground pictures in 51 of 480
// frames (2026-11-22). `restart(fov, angles)` goes round once more, in wide steps, at each further
// angle; the scene is handed the angle with each look.
//
// Not all of that is worth a loading screen. How much a look loads grows with the square of the
// picture's height, and what was 763 MiB in a 1600 x 900 window did not fit the cache of a larger
// one: every look pushed out what an earlier one had brought in, and the screen stayed up for 33 s at
// 1920 x 1080 and for the whole minute it was allowed at 2560 x 1440 (2026-11-22 user report: "the
// loading takes really long"). So the look round has a first part, the wide round at the viewer's
// own angle, after which it is `ready`: that is what a turn of the head shows. The rest (the fine
// round, the rows, the further angles) goes on afterwards at the flight's pace. And it stops for
// good when the scene says there is no room for more (`full`), instead of loading in circles.

export const SURROUND = Object.freeze({
  pitchDeg: -8,         // a little below level: the near ground and the horizon are both in the picture
  rowsDeg: [],          // further pitches looked round once each, in wide steps
  everyFrames: 3,       // one look every this many frames, so the flight's own frames stay short
  overlap: .75,         // first round: neighbouring looks share a quarter of the picture
  fineStepDeg: 15,      // second round: a look every this many degrees
  patience: 40,         // looks one direction may take before the next is tried
  looksPerHeading: 150, // after this many looks per direction in all, give up
  essentialRounds: 1,   // rounds after which it is `ready`: the wide one at the viewer's own angle
});

// Compass headings (degrees) whose pictures, each `fovDeg` wide, cover the full circle with overlap.
export function surroundHeadings(fovDeg, overlap = SURROUND.overlap) {
  const fov = Number.isFinite(Number(fovDeg)) ? Number(fovDeg) : 60;
  const step = Math.max(5, Math.min(120, fov * overlap));
  const count = Math.ceil(360 / step);
  return Array.from({length: count}, (_, index) => index * 360 / count);
}

export class SurroundPreload {
  constructor({look, loaded, rest = () => {}, full = () => false, settings = SURROUND, rowsDeg, essentialRounds}) {
    Object.assign(this, {look, loaded, rest, full, settings: {...settings, ...(rowsDeg ? {rowsDeg} : {}), ...(essentialRounds ? {essentialRounds} : {})}});
    this.queue = [];
    this.seen = [];
    this.current = null;
    this.rounds = [];
    this.round = 0;
    this.frame = 0;
    this.looks = 0;
    this.budget = 0;
    this.gaveUp = false;
    this.total = 0;
    this.finished = 0;
    this.essential = 0;
    this.stoppedFull = false;
    this.held = false;
    this.load = 0;
    this.idleSince = null;
  }

  // Start over: the viewer stands somewhere else, sees a different angle, or has something new round them.
  // `anglesDeg`: further angles of view the viewer may choose, each looked round once in wide steps
  // (and along the rows too where it is narrower than the viewer's own, which shows less up and down).
  restart(fovDeg, anglesDeg = []) {
    this.suspend();
    const {pitchDeg, rowsDeg = [], overlap} = this.settings;
    const wide = surroundHeadings(fovDeg, overlap);
    const fine = surroundHeadings(this.settings.fineStepDeg, 1);
    const round = (headings, pitch, fov = fovDeg) => headings.map(heading => ({heading, pitch, fov, tries: 0}));
    const further = [...new Set(anglesDeg)].filter(angle => Number.isFinite(angle) && angle !== fovDeg);
    this.rounds = [round(wide, pitchDeg), round(fine, pitchDeg), ...rowsDeg.map(pitch => round(wide, pitch)),
      ...further.flatMap(angle => {
        const headings = surroundHeadings(angle, overlap);
        return [round(headings, pitchDeg, angle), ...(angle < fovDeg ? rowsDeg.map(pitch => round(headings, pitch, angle)) : [])];
      })];
    this.queue = this.rounds[0];
    this.seen = [];
    this.current = null;
    this.round = 1;
    this.held = false;
    this.load = 0;
    this.idleSince = null;
    this.frame = 0;
    this.looks = 0;
    this.total = this.rounds.reduce((sum, looks) => sum + looks.length, 0);
    this.essential = this.rounds.slice(0, this.settings.essentialRounds ?? this.rounds.length).reduce((sum, looks) => sum + looks.length, 0);
    this.finished = 0;
    this.budget = this.total * this.settings.looksPerHeading;
    this.gaveUp = false;
    this.stoppedFull = false;
  }

  // The first part is in (or there is nothing more to look at): what the viewer sees as they are.
  get ready() { return this.done || this.round > (this.settings.essentialRounds ?? this.rounds.length); }

  // How far that first part has got, 0 to 1.
  get progress() {
    if (this.ready || !this.essential) return 1;
    return Math.min(1, this.finished / this.essential);
  }

  stop() {
    const busy = !this.done || this.current;
    this.queue = [];
    this.seen = [];
    this.current = null;
    if (busy) this.rest();
  }

  get done() { return this.queue.length === 0 && !this.current; }

  // Release Cesium's second culling volume as well as the pending terrain look.
  // The head of the queue must be issued again before it can be marked loaded.
  suspend() {
    if (!this.current) return;
    this.current = null;
    this.rest();
  }

  // Visible work gets the frame first. Resume only after sustained spare time
  // so that a single cheap frame cannot repeatedly restart expensive streaming.
  observeFrame(spentMs, budgetMs, timeMs) {
    if (this.done) return;
    this.load += .2 * (spentMs / budgetMs - this.load);
    if (this.load >= .85) {
      this.held = true;
      this.idleSince = null;
      this.suspend();
    } else if (this.held) {
      if (this.load > .65) this.idleSince = null;
      else if (this.idleSince === null) this.idleSince = timeMs;
      else if (timeMs - this.idleSince >= 750) this.held = false;
    }
  }

  // Once a frame, before the frame's own picture. True when it looked somewhere (the caller's own
  // camera must be set again after it, which it is every frame anyway). `hurried`: there is no
  // flight to keep frames short for, so it looks on every frame.
  step(hurried = false) {
    if (this.done || (this.held && !hurried)) return false;
    if (++this.frame % this.settings.everyFrames && !hurried) return false;
    // What the last look wanted has had a few frames to arrive.
    const last = this.current;
    if (last) {
      this.current = null;
      if (this.loaded()) {
        this.seen.push(this.queue.shift());
        this.finished++;
        last.tries = 0;
      } else if (++last.tries >= this.settings.patience * (hurried ? this.settings.everyFrames : 1)) {
        // Let the others have their turn; this one comes round again. (Hurried looks come that much
        // sooner after one another, so the same wait is that many more of them.)
        this.queue.push(this.queue.shift());
        last.tries = 0;
      }
      if (!this.queue.length && this.round < this.rounds.length) {
        this.queue = this.rounds[this.round++];
        this.seen = [];
      }
    }
    if (this.queue.length && this.looks >= this.budget) {
      this.gaveUp = true;
      this.queue = [];
    }
    // No room for what another look would bring: it would only push out what is already in.
    if (this.queue.length && this.full()) {
      this.stoppedFull = true;
      this.queue = [];
    }
    if (!this.queue.length) {
      this.seen = [];
      this.rest();
      return false;
    }
    this.current = this.queue[0];
    this.look(this.current.heading, this.current.pitch, this.current.fov);
    this.looks++;
    return true;
  }
}
