// Runs `read` right after a frame has been painted, at most once for each time it was asked for.
//
// Reading where something stands on the page (getBoundingClientRect, checkVisibility) makes the browser work out the
// styles and the layout of the whole page first if anything has changed since the last frame. Read from a timer that
// fell between two frames of the map, the summary strip and the flight console cost 36 ms at a time on a fast desktop
// while following an aircraft (measured 2026-12-28). Right after a frame is painted both have just been worked out and
// reading is free. A message posted from an animation frame arrives exactly then.
export function afterPaint(read, {requestFrame = run => globalThis.requestAnimationFrame(run),
  createChannel = () => new globalThis.MessageChannel()} = {}) {
  let asked = false;
  const channel = createChannel();
  channel.port1.onmessage = () => {asked = false; read();};
  return () => {
    if (asked) return;
    asked = true;
    requestFrame(() => channel.port2.postMessage(null));
  };
}
