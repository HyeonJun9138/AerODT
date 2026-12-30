// The flights flown from this browser, the newest first: what 비행 기록 shows beside the records of the server, and what
// 다시 비행 begins again. The room or the map that ends a flight writes it here; nothing is asked of the server.
export const FLIGHT_LOG_KEY = 'aerodt.flights.v1', FLIGHT_LOG_MAX = 50;
export const FLIGHT_ENDS = ['landed', 'crashed', 'left'];
const number = value => value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
const word = value => typeof value === 'string' && value ? value : null;
const storageOf = window => {try {return window?.localStorage ?? null;} catch {return null;}};

export function flightLog(window = globalThis) {
  try {
    const rows = JSON.parse(storageOf(window)?.getItem(FLIGHT_LOG_KEY) ?? '[]');
    return Array.isArray(rows) ? rows.filter(row => row && word(row.modelId) && number(row.at) !== null) : [];
  } catch {return [];}
}
export function forgetFlight({at = null, runId = null}, window = globalThis) {
  try {storageOf(window)?.setItem(FLIGHT_LOG_KEY, JSON.stringify(flightLog(window).filter(row => row.at !== at && !(runId && row.runId === runId))));} catch { /* a browser that keeps nothing */ }
}
// way: 'free' | 'plan' | 'together'; control: 'manual' | 'auto' | 'together'; from, to: ids of places (vertiport_vp002);
// seconds, metres: of the whole flight; battery: per cent left; end: FLIGHT_ENDS; at: when it ended (ms);
// runId: the server's record of a planned flight. A second call for the same record replaces the first.
export function rememberFlight(flight, window = globalThis) {
  const row = {way: word(flight.way) ?? 'free', control: word(flight.control) ?? 'manual', modelId: word(flight.modelId), name: word(flight.name), exterior: word(flight.exterior),
    from: word(flight.from), to: word(flight.to), passengers: number(flight.passengers), seconds: number(flight.seconds), metres: number(flight.metres), battery: number(flight.battery),
    end: FLIGHT_ENDS.includes(flight.end) ? flight.end : null, at: number(flight.at) ?? Date.now(), runId: word(flight.runId)};
  // A flight that never left the ground is not a flight.
  if (!row.modelId || row.seconds !== null && row.seconds < 3) return null;
  const rows = [row, ...flightLog(window).filter(old => !(row.runId && old.runId === row.runId))].sort((a, b) => b.at - a.at).slice(0, FLIGHT_LOG_MAX);
  try {storageOf(window)?.setItem(FLIGHT_LOG_KEY, JSON.stringify(rows));} catch { /* a browser that keeps nothing */ }
  return row;
}
