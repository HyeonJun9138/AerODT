// Pairs rows with columns so that the sum of the chosen costs is least (the Hungarian method with potentials).
// `costs[row][column]` is the price of that pair; `Infinity` forbids it. Rows and columns left without an
// allowed partner stay unpaired. Answers [[row, column], ...].
export function leastCostAssignment(costs) {
  const rows = costs.length, columns = rows ? costs[0].length : 0, size = Math.max(rows, columns), FORBIDDEN = 1e9;
  if (!rows || !columns) return [];
  const cost = (i, j) => i < rows && j < columns && Number.isFinite(costs[i][j]) ? costs[i][j] : FORBIDDEN;
  const u = new Float64Array(size + 1), v = new Float64Array(size + 1), owner = new Int32Array(size + 1), way = new Int32Array(size + 1);
  for (let i = 1; i <= size; i++) {
    owner[0] = i;
    let j0 = 0;
    const least = new Float64Array(size + 1).fill(Infinity), used = new Uint8Array(size + 1);
    do {
      used[j0] = 1;
      const i0 = owner[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= size; j++) {
        if (used[j]) continue;
        const current = cost(i0 - 1, j - 1) - u[i0] - v[j];
        if (current < least[j]) {least[j] = current; way[j] = j0;}
        if (least[j] < delta) {delta = least[j]; j1 = j;}
      }
      for (let j = 0; j <= size; j++) {
        if (used[j]) {u[owner[j]] += delta; v[j] -= delta;} else least[j] -= delta;
      }
      j0 = j1;
    } while (owner[j0] !== 0);
    do {const j1 = way[j0]; owner[j0] = owner[j1]; j0 = j1;} while (j0);
  }
  const pairs = [];
  for (let j = 1; j <= columns; j++) if (owner[j] && owner[j] <= rows && cost(owner[j] - 1, j - 1) < FORBIDDEN) pairs.push([owner[j] - 1, j - 1]);
  return pairs;
}
