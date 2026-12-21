// One pace for every moving picture: at most thirty frames a second.
//
// 2026-12-17, the owner: "최대 fps는 30으로 하자, 더 가서 괜히 역효과 내지 말자". There was a 60 FPS choice in the
// settings and most scenes drew on every display refresh; a scene that could not hold 60 swung between rates, and the
// time a faster frame took was taken from loading and from the simulation's own messages. Nothing offers a frame rate
// any more. Every scene draws on every n-th refresh of its display, n chosen so that it is about thirty a second,
// and what a frame does not need goes to streaming.
//
// It follows the display, not a stopwatch. A remote desktop refreshes 32 times a second: a gate of exactly a
// thirtieth of a second lets fifteen refreshes through and holds the sixteenth (a 62 ms frame twice a second), and
// Cesium's own gate (`targetFrameRate`), which wants MORE than the interval since its last frame, holds every other
// one (16 frames a second; measured 2026-12-17 on this computer's remote display). On a 60 Hz display the same exact
// gate is a coin toss between two refreshes and three. So the display's own period is measured (the middle of its
// recent refresh gaps) and the picture is drawn every n-th refresh, to half a refresh's tolerance:
//
//   32 Hz every refresh (32)    60 Hz every 2nd (30)    75 Hz every 3rd (25)    90 Hz every 3rd (30)
//   120 Hz every 4th (30)       144 Hz every 5th (28.8) 165 Hz every 6th (27.5) 240 Hz every 8th (30)
//
// n is the nearest whole number of refreshes to a thirtieth of a second, one more when that would pass 36 a second,
// and it changes only when the measured period says so by a clear margin (a display on the line would flicker
// between two paces).
export const FRAME_RATE = 30;
const FASTEST = 36, WINDOW = 31, FIRST = 6, LONGEST_MS = 250;

// How many refreshes of a display with this period (ms) make one frame.
export function refreshesPerFrame(periodMs, rate = FRAME_RATE) {
  if (!(periodMs > 0)) return 1;
  const interval = 1000 / rate;
  let n = Math.max(1, Math.round(interval / periodMs));
  if (n * periodMs < 1000 / (rate * FASTEST / FRAME_RATE)) n++;
  return n;
}

// The time of the display frame being prepared (the same clock as requestAnimationFrame's argument), wherever the
// caller is in that frame.
export function frameTime(view = globalThis) {
  const time = view.document?.timeline?.currentTime;
  return typeof time === 'number' ? time : view.performance.now();
}

export class FramePace {
  constructor(rate = FRAME_RATE) {
    this.rate = Math.min(rate, FRAME_RATE);
    this.gaps = [];
    this.last = null;
    this.drawn = -Infinity;
    this.period = null;
    this.refreshes = null;
    this.reads = 0;
    // Every refresh is drawn while this is set: the display's own speed is being measured (display_resolution.js
    // calibrate), and paced frames would all read a thirtieth of a second.
    this.free = false;
  }
  // Called on every refresh with its time: whether this one is drawn.
  due(time = frameTime()) {
    if (this.last !== null) {
      const gap = time - this.last;
      if (gap > 0 && gap < LONGEST_MS) {
        this.gaps.push(gap);
        if (this.gaps.length > WINDOW) this.gaps.shift();
        // A display's pace does not change from frame to frame: read now and then.
        if (this.gaps.length >= FIRST && ++this.reads % 8 === 1) {
          const period = this.period = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1];
          const low = refreshesPerFrame(period * .97, this.rate), high = refreshesPerFrame(period * 1.03, this.rate);
          if (low === high) this.refreshes = low;
          else this.refreshes ??= refreshesPerFrame(period, this.rate);
        }
      } else if (gap < 0 || gap >= LONGEST_MS) {
        // A tab that was put away, or another clock: measured again.
        this.gaps.length = 0; this.period = null; this.refreshes = null; this.reads = 0;
      }
    }
    this.last = time;
    // Until the display is known: nine tenths of the interval, which is every refresh at 32 Hz and every second at 60.
    const wait = this.period ? (this.refreshes - .5) * this.period : 900 / this.rate;
    if (time - this.drawn < wait && !this.free) return false;
    this.drawn = time;
    return true;
  }
  restart() {this.drawn = -Infinity;}
}

// A Cesium widget asks its canvas for its size on every refresh (and a viewer its container), and when anything in
// the page has changed since the last frame (a name plate moved, a clock ticked) the browser has to lay the whole
// page out to answer: the largest single item on the main thread following an aircraft, 7% on a desktop and more on a
// phone (2026-12-17). The size is asked for only after something that can change it: the canvas or its container
// resized (ResizeObserver, which the browser reports after its own layout), the window resized or turned, the pixel
// ratio changed, or the widget asked for it itself (a new resolution scale). The picture is stretched for one frame
// while a window is dragged, which the browser's own scaling does.
//
// And the widget was only the first to ask. With its question gone the same layout was paid by the next reader of
// the canvas's size in the frame (the ground scale, the labels' layout, the viewer's own container). So the canvas
// and its containers answer `clientWidth` and `clientHeight` from what the ResizeObserver last saw: the same numbers,
// read once when they change instead of by everyone on every frame.
function rememberSize(element, view, changed) {
  const proto = view.Element?.prototype;
  const width = proto && Object.getOwnPropertyDescriptor(proto, 'clientWidth')?.get;
  const height = proto && Object.getOwnPropertyDescriptor(proto, 'clientHeight')?.get;
  if (!element || !width || !height || Object.hasOwn(element, 'clientWidth')) return () => {};
  const size = {width: width.call(element), height: height.call(element)};
  // The observer reports after the browser's own layout, when asking costs nothing.
  const observer = new view.ResizeObserver(() => {
    size.width = width.call(element); size.height = height.call(element);
    changed();
  });
  observer.observe(element);
  Object.defineProperty(element, 'clientWidth', {configurable: true, get: () => size.width});
  Object.defineProperty(element, 'clientHeight', {configurable: true, get: () => size.height});
  return () => {observer.disconnect(); delete element.clientWidth; delete element.clientHeight;};
}

export function calmResize(target, {view = globalThis} = {}) {
  const widget = target?.cesiumWidget ?? target;
  if (!widget || typeof widget.resize !== 'function' || widget.aerodtCalm || !view.ResizeObserver) return () => {};
  let dirty = true;
  const mark = () => {dirty = true;};
  const forget = [];
  for (const element of new Set([widget.canvas, widget.container, target.container])) {
    try {if (element) forget.push(rememberSize(element, view, mark));} catch {}
  }
  view.addEventListener?.('resize', mark);
  view.addEventListener?.('orientationchange', mark);
  const due = () => dirty || widget._forceResize === true || widget._lastDevicePixelRatio !== view.devicePixelRatio;
  const inner = widget.resize, outer = target !== widget && typeof target.resize === 'function' ? target.resize : null;
  const own = [Object.hasOwn(widget, 'resize'), outer !== null && Object.hasOwn(target, 'resize')];
  widget.resize = function () {
    if (!due()) return undefined;
    dirty = false;
    return inner.call(this);
  };
  if (outer) target.resize = function () {return due() ? outer.call(this) : undefined;};
  const release = () => {
    for (const undo of forget) undo();
    view.removeEventListener?.('resize', mark);
    view.removeEventListener?.('orientationchange', mark);
    if (own[0]) widget.resize = inner; else delete widget.resize;
    if (outer) {if (own[1]) target.resize = outer; else delete target.resize;}
    widget.aerodtCalm = null;
  };
  widget.aerodtCalm = {mark, release};
  return release;
}

// A Cesium widget or viewer whose own loop draws on every refresh is let through about thirty times a second. Its
// loop still runs every refresh (it is how the widget notices a resized canvas); only the draw is held. A frame asked
// for through the scene itself (`scene.render()`, a capture) is never held. Returns what undoes it.
export function paceWidget(target, {view = globalThis, rate = FRAME_RATE} = {}) {
  const widget = target?.cesiumWidget ?? target;
  if (!widget || typeof widget.render !== 'function') return () => {};
  if (widget.aerodtPace) return widget.aerodtPace.release;
  widget.targetFrameRate = undefined;
  const pace = new FramePace(rate), render = widget.render, own = Object.hasOwn(widget, 'render');
  widget.render = function (...args) {
    if (!pace.due(frameTime(view))) return undefined;
    return render.apply(this, args);
  };
  const calm = calmResize(target, {view});
  const release = () => {
    if (!widget.aerodtPace) return;
    if (own) widget.render = render; else delete widget.render;
    widget.aerodtPace = null; calm();
  };
  widget.aerodtPace = {pace, release};
  return release;
}
