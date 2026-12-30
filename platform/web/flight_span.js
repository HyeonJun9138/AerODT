// What counts as the flight. One rule for every place that says its time or its way (the strip, 비행 정보, 임무 생성, the
// list and the graphs of 비행 기록): without passengers it runs from the take-off to the touchdown, with passengers from
// the stand to the stand. The charging after it never belongs to it, and the way flown is the way through the air.
const finite = Number.isFinite;
// Nobody to sit down at a stand: the flight begins and ends on a FATO.
export const offPad = vehicle => vehicle?.passengers === 0;

// The stretch of a plan, in its own seconds. `entered(index)`: when the record enters a leg, where it is known; a rounded
// boundary of the plan can precede it.
export function flightSpan(plan, entered = () => undefined) {
  const legs = plan?.legs ?? [], charge = legs.length > 1 && legs.at(-1).stage === 'charge' ? legs.at(-1) : null;
  const all = {from: 0, until: charge?.start_s ?? (Number(plan?.totals?.duration_s) || 0)};
  if (!offPad(plan?.vehicle)) return all;
  const up = legs.findIndex(leg => leg.stage === 'takeoff'), down = legs.findLast(leg => leg.stage === 'landing');
  return {from: up < 0 ? 0 : entered(up) ?? legs[up].start_s, until: down?.end_s ?? all.until};
}
// The same stretch of a record, read from its states.
export function recordSpan(run, states) {
  const last = finite(run?.totals?.flight_duration_s) ? run.totals.flight_duration_s : Infinity;
  if (!offPad(run?.vehicle)) return {from: 0, until: last};
  return {from: states.find(state => state.stage === 'takeoff')?.t ?? 0, until: states.findLast(state => state.stage === 'landing')?.t ?? last};
}
// What the summary of a record says of it, before its states are read.
export const flownSeconds = run => (offPad(run?.vehicle) && finite(run.summary?.flight_duration_s) ? run.summary.flight_duration_s : run?.totals?.flight_duration_s ?? run?.summary?.duration_s);
export const flownMetres = run => run?.totals?.air_distance_m ?? run?.summary?.distance_m;
