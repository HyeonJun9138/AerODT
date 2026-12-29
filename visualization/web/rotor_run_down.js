// The rotors of an aircraft of the operations map after it lands. The fleet's report drops to no rotor speed with the
// first sample on the deck; the blades are drawn, and heard, running down from the speed they last flew at, on the curve
// of the planned flight (MotorsOnGround, engine/simulation/src/native_flight_engine.cpp). A function of the time of the
// day that is shown, so it is the same at any playback speed, and a jump in that time ends it.
export const RUN_DOWN_S = 6;
// On the deck a report under this much of the last flown speed is the report stopping, not the rotors still at work.
const FLOWN_SHARE = .95;

export function runDownShare(sinceS) {
  const share = Math.min(1, Math.max(0, 1 - sinceS / RUN_DOWN_S));
  return share * share * (3 - 2 * share);
}

// `kept` holds the last flown speed and its time between frames (null at first); the answer replaces it.
export function runDown(kept, {time, rate, flying}) {
  if (kept && !(time >= kept.time && time - kept.time <= RUN_DOWN_S)) kept = null;
  if (rate > 0 && (flying || !kept || rate >= kept.rate * FLOWN_SHARE)) return {time, rate, shown: rate};
  if (!kept) return null;
  return {...kept, shown: Math.max(rate, kept.rate * runDownShare(time - kept.time))};
}
