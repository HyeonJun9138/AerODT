// The stages of one flight as every map draws them: their colours, and which part of a flown course is which.
export const STAGE_COLORS = {
  gate_out: '#7fe0a3', takeoff: '#6edc96', climb: '#ffb457', cruise: '#7fe9f5',
  descent: '#a5c8ff', landing: '#78beff', gate_in: '#7fe0a3', charge: '#ffd166',
};
export const PATH_WIDTH = 3;

// A calculated flight names the stage of every leg. The course of a test flight is a line of places [north, east, altitude]
// (m) and no more: straight up is the take-off, straight down the landing, the way up to the cruise its climb and the way
// from there down its descent. Answers the parts in order, {stage, points}; each begins where the last one ends.
export function flightStages(track, {level = 3, upright = 4} = {}) {
  const points = (track ?? []).filter(point => point?.length >= 3 && point.every(Number.isFinite));
  if (points.length < 2) return [];
  const heights = points.map(point => point[2]), cruise = Math.max(...heights) - level;
  const first = heights.findIndex(height => height >= cruise), last = heights.findLastIndex(height => height >= cruise);
  const parts = [];
  for (let index = 1; index < points.length; index++) {
    const [from, to] = [points[index - 1], points[index]], along = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const steep = along * upright < Math.abs(to[2] - from[2]);
    const stage = steep && to[2] > from[2] && index <= first ? 'takeoff' : steep && to[2] < from[2] && index > last ? 'landing'
      : index <= first ? 'climb' : index > last ? 'descent' : 'cruise';
    if (parts.at(-1)?.stage === stage) parts.at(-1).points.push(to);
    else parts.push({stage, points: [from, to]});
  }
  return parts;
}
