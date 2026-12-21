// Resume terrain CPU slices in measured turns, not all completed downloads in the same
// microtask checkpoint. Shared by local DEM providers.
//
// The shared queue resumes one continuation per paint (ADR 0115). A queue made with a
// budget does not wait for a paint: it resumes continuations as they come while the
// current window's budget lasts (each one once the slice before it has run), and once the
// budget is spent waits for the next window. A view that needs a hundred cheap tiles is
// not held to one tile a frame, a tile is blended soon after it arrives, and a window still
// gives the work no more than the budget and one slice.
export function terrainWorkQueue({budgetMs = 0, windowMs = 16, now = () => globalThis.performance?.now?.() ?? Date.now()} = {}) {
  const waiting = [];
  let scheduled = false, windowStart = -Infinity, spent = 0;
  function afterPaint(run) {
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      setTimeout(run, 0);
      return;
    }
    let frame;
    const fallback = setTimeout(() => {
      globalThis.cancelAnimationFrame?.(frame);
      run();
    }, 100);
    frame = globalThis.requestAnimationFrame(() => {
      clearTimeout(fallback);
      setTimeout(run, 0);
    });
  }
  function schedule(delay = 0) {
    if (scheduled || !waiting.length) return;
    scheduled = true;
    if (budgetMs > 0) setTimeout(paced, Math.max(0, delay));
    else afterPaint(one);
  }
  function one() {
    scheduled = false;
    if (waiting.length) waiting.shift()();
    schedule();
  }
  function paced() {
    scheduled = false;
    const step = () => {
      if (!waiting.length || scheduled) return;
      const started = now();
      if (started - windowStart >= windowMs) {windowStart = started; spent = 0;}
      if (spent >= budgetMs) {schedule(windowStart + windowMs - started); return;}
      waiting.shift()();
      // The resumed slice runs in the microtask its resolve queued; this one is queued behind it.
      queueMicrotask(() => {spent += now() - started; step();});
    };
    step();
  }
  return () => new Promise(resolve => {waiting.push(resolve); schedule();});
}
// The queue every local DEM provider uses unless it is handed another.
export const yieldTerrainWork = terrainWorkQueue();
