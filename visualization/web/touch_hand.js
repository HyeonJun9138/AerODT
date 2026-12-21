// The fingers on a map.
//
// 2026-12-17, the owner, after using the maps on a phone: "터치이다보니, 스무스하게 회전되게하는 그런게 전혀 없어진거
// 같거든 ... 화면 조작(확대, 축소, 이동 등) 그거 때문에 화면이 너무 끊겨보여". Measured the same day on a phone-sized
// page (data/workspace/logs/runs/20261217-touch-glide): two fingers did not zoom the multi-flight map at all (the
// engine's zoom is off there; the wheel has the map's own handler and a pinch had none), and on the monitoring map,
// where the engine's pinch was let through, the zoom came unevenly: frames without any, then one with three frames'
// worth (the two fingers are two pointers, and the engine takes what has arrived when a frame begins).
//
// So the pinch is the map's own, on every map. The fingers' places are kept as they are reported; how much the span
// between the first two has changed since it was last looked at is owed to the picture as a zoom.
//
// And what is owed is shown cushioned, not as fast as the fingers ask. A first version kept the picture with the
// fingers through two very short lags, and the owner, the same day: "마우스 처럼 좀 완충 되어 따라오게 해달래도?? 너무
// 빠르면 오히려 로딩하느라 버벅인다고 ... 확대 축소도 마찬가지야". A quick pinch asks for three times nearer in a
// third of a second, and every step of it is ground and buildings the phone has to load. So, as the wheel is held to
// one notch a frame (about 2.7 times nearer or farther a second):
//   two lags (`first_s`, `second_s`): the zoom starts after the fingers and comes up to them gradually;
//   a rate (`rate`, a little more per unit still owed, `rate_gain`): never faster than about that of the wheel;
//   a bound (`most_owed`): pinch after pinch in a hurry does not leave the picture zooming for seconds afterwards;
//   and when the fingers lift, what is still owed plays out as the zoom slows to a stop.
// Turning and tilting with two fingers stay the engine's.
//
// Display only. `take(now)` answers the factor on the viewing distance for this frame (1: none).
export const TOUCH_HAND = Object.freeze({
  first_s: 0.08, second_s: 0.12,   // the two lags of the shown zoom behind the fingers
  // The most zoom a second, as the natural log of the distance ratio: 0.7 (twice as near in a second), and 0.4
  // more for each unit still owed (at the bound: 1.26, three and a half times as near in a second).
  rate: 0.7, rate_gain: 0.4,
  most_owed: 1.4,     // never more than four times nearer or farther still to show
  least_span: 24,     // px: two fingers this close are one press, and a span never divides by less
  step_s: 0.1,        // the longest frame taken at its length; a stall after it plays out over the next ones
  done: 1e-4,         // the owed zoom (natural log of the distance ratio) below which it is given whole
});
// How much of a finger's flick the monitoring map keeps (the engine's inertia constant: 0 stops dead, 1 never
// stops; its own default is 0.9, about a second of coasting). A mouse there keeps none.
export const TOUCH_FLICK_INERTIA = 0.84;

export class TouchHand {
  constructor(settings = TOUCH_HAND) {
    this.settings = settings;
    this.points = new Map();
    // `owed`: what the fingers have asked for and the first lag has not passed on; `held`: what it has passed on
    // and the picture has not been shown. Both are natural logs of the factor on the viewing distance.
    this.span = 0; this.owed = 0; this.held = 0; this.stamp = null; this.mid = null;
  }
  get count() {return this.points.size;}
  get pinching() {return this.points.size >= 2;}
  // A zoom is still owed to the picture (the fingers may have lifted).
  get zooming() {return this.owed !== 0 || this.held !== 0;}
  down(id, x, y) {
    this.points.set(id, {x, y});
    this.rebase();
  }
  // Whether the pointer was one of the fingers.
  move(id, x, y) {
    const point = this.points.get(id);
    if (!point) return false;
    point.x = x; point.y = y;
    if (this.points.size >= 2) {
      const before = this.span, span = this.measure();
      if (before > 0 && span > 0) {
        // What is still to show stays within the bound, whichever way the fingers went.
        const most = this.settings.most_owed;
        this.owed = Math.max(-most - this.held, Math.min(most - this.held, this.owed + Math.log(before / span)));
      }
      this.span = span;
    }
    return true;
  }
  up(id) {
    if (this.points.delete(id)) this.rebase();
  }
  // Every finger gone at once (the window lost them): what is owed still plays out.
  clear() {this.points.clear(); this.span = 0;}
  // Nothing is owed any more: somebody else has the camera.
  forget() {this.owed = 0; this.held = 0; this.stamp = null; this.span = this.points.size >= 2 ? this.measure() : 0;}
  // A finger came or went: the span starts from where the fingers now are, so nothing jumps.
  rebase() {this.span = this.points.size >= 2 ? this.measure() : 0;}
  measure() {
    const [a, b] = this.points.values();
    this.mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
    return Math.max(this.settings.least_span, Math.hypot(a.x - b.x, a.y - b.y));
  }
  // This frame's share of the owed zoom, as a factor on the viewing distance (below 1: closer).
  take(now) {
    if (!this.zooming) {this.stamp = null; return 1;}
    const s = this.settings;
    const dt = this.stamp === null ? 1 / 30 : Math.min(s.step_s, Math.max(0, (now - this.stamp) / 1000));
    this.stamp = now;
    const passed = this.owed * -Math.expm1(-dt / s.first_s);
    this.owed -= passed; this.held += passed;
    let give = this.held * -Math.expm1(-dt / s.second_s);
    // No faster than the rate, which rises a little with how much is still owed.
    const most = (s.rate + s.rate_gain * Math.abs(this.owed + this.held)) * dt;
    if (Math.abs(give) > most) give = Math.sign(give) * most;
    this.held -= give;
    // The last of it is given whole, once no finger is asking for more.
    if (!this.pinching && Math.abs(this.owed) + Math.abs(this.held) < s.done) {give += this.owed + this.held; this.owed = this.held = 0; this.stamp = null;}
    return Math.exp(give);
  }
}
