// One table of a model's data drawn against its row axis: the chosen column bold over the table's other columns,
// the edited samples marked over the package's own curve, both axes named. The height axis is the whole table's,
// so stepping through the columns moves the curve in a frame that stands still.
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';
import {LANGUAGE_EVENT} from '../../../../../platform/web/shell/home_language.js';

function scaleTicks(low, high, degrees) {
  const rough = (high - low) / 4, magnitude = 10 ** Math.floor(Math.log10(rough));
  const steps = degrees && rough >= 10 ? [10,15,30,45,90,180] : [1,2,2.5,5,10].map(n => n * magnitude);
  const step = steps.reduce((best,n) => Math.abs(n-rough)<Math.abs(best-rough)?n:best);
  if (!(step > 0) || !Number.isSafeInteger(Math.ceil(low / step)) || !Number.isSafeInteger(Math.floor(high / step))) return [low, high];
  const marks = [];
  for (let i = Math.ceil(low / step); i <= Math.floor(high / step); i++) marks.push(i * step);
  return marks;
}

// The lowest and highest value the table holds, edits included, with a little air above and below.
export function plotRange(grid, changes) {
  let low = Infinity, high = -Infinity;
  for (const row of grid.values) for (const value of row) {if (value < low) low = value; if (value > high) high = value;}
  for (const value of Object.values(changes ?? {})) {if (value < low) low = value; if (value > high) high = value;}
  const air = (high - low || Math.abs(low) || 1) * .08;
  return [low - air, high + air];
}

const short = value => Number(value.toPrecision(4)).toString();

// `labels`: {x, y} are the axes' names with their units; {xMark, xUnit, yMark} are what the pointer's note says.
// `view`: {column, row, changes}. Answers {show(view), stop()}.
export function coefficientPlot(canvas, grid, labels, view, pickRow) {
  const window = canvas.ownerDocument.defaultView;
  const ticks = grid.rows;
  let state = {...view}, from = 0, to = 1, hover = -1;
  // Axes and curves are invariant while a sample is being inspected. Keep one backing surface, and paint
  // only the most recent pointer position at the next display frame.
  const base = canvas.ownerDocument.createElement('canvas');
  let frame = 0, overlay = null;
  const valueAt = (row, column) => state.changes?.[row + ',' + column] ?? grid.values[row][column];
  function draw() {
    frame = 0;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = base.width = w;
      canvas.height = base.height = h;
      overlay = null;
    }
    if (!overlay) overlay = drawCurves(width, height, ratio);
    const c = canvas.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, w, h);
    c.drawImage(base, 0, 0);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    overlay(c);
  }
  function drawCurves(width, height, ratio) {
    const c = base.getContext('2d');
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    const style = window.getComputedStyle(canvas);
    const color = name => style.getPropertyValue('--adt-color-' + name).trim();
    const family = style.fontFamily || 'system-ui';
    const formatter = v => Number(v.toPrecision(3)).toString();
    from = 64; to = Math.max(from + 1, width - 18);
    const top = 14, bottom = Math.max(top + 1, height - 46);
    const [lo, hi] = plotRange(grid, state.changes);
    const x = t => from + (to - from) * (t - ticks[0]) / (ticks.at(-1) - ticks[0] || 1);
    const y = v => bottom - (bottom - top) * (v - lo) / (hi - lo);
    function line(c, x1, y1, x2, y2, ink) {
      c.strokeStyle = ink; c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
    }
    c.lineWidth = 1; c.font = '11px ' + family; c.fillStyle = color('text-3');
    for (const v of scaleTicks(lo, hi, false)) {
      c.textAlign = 'right'; c.fillText(formatter(v), from - 8, y(v) + 4);
      line(c, from, y(v), to, y(v), v === 0 ? color('border-strong') : color('border'));
    }
    for (const t of scaleTicks(ticks[0], ticks.at(-1), labels.xUnit === '°')) {
      line(c, x(t), top, x(t), bottom, t === 0 ? color('border-strong') : color('border'));
      c.textAlign = 'center'; c.fillText(formatter(t), x(t), bottom + 16);
    }
    // The axes say what they measure.
    c.fillStyle = color('text-2'); c.font = '600 12px ' + family; c.textAlign = 'center';
    c.fillText(interiorText(labels.x), (from + to) / 2, height - 10);
    c.save(); c.translate(15, (top + bottom) / 2); c.rotate(-Math.PI / 2); c.fillText(interiorText(labels.y), 0, 0); c.restore();
    c.save(); c.beginPath(); c.rect(from, top, to - from, bottom - top); c.clip();
    const curve = column => {
      c.beginPath();
      ticks.forEach((t, i) => i ? c.lineTo(x(t), y(valueAt(i, column))) : c.moveTo(x(t), y(valueAt(i, column))));
      c.stroke();
    };
    // The table's other columns, faint, so the chosen one is seen among them.
    if (grid.columns.length > 1) {
      c.globalAlpha = .2; c.lineWidth = 1; c.strokeStyle = color('text-3');
      for (let column = 0; column < grid.columns.length; column++) if (column !== state.column) curve(column);
      c.globalAlpha = 1;
    }
    const edited = Object.keys(state.changes ?? {}).map(cell => cell.split(',').map(Number)).filter(([, column]) => column === state.column);
    if (edited.length) {
      c.lineWidth = 1.4; c.setLineDash([5, 4]); c.strokeStyle = color('text-3'); c.beginPath();
      ticks.forEach((t, i) => i ? c.lineTo(x(t), y(grid.values[i][state.column])) : c.moveTo(x(t), y(grid.values[i][state.column])));
      c.stroke(); c.setLineDash([]);
    }
    c.lineWidth = 2.4; c.lineJoin = 'round'; c.strokeStyle = color('accent'); curve(state.column);
    c.restore();
    const dot = (c, row, radius, ink) => {
      const px = x(ticks[row]), py = y(valueAt(row, state.column));
      c.fillStyle = color('field'); c.beginPath(); c.arc(px, py, radius + 2, 0, 2 * Math.PI); c.fill();
      c.fillStyle = ink; c.beginPath(); c.arc(px, py, radius, 0, 2 * Math.PI); c.fill();
    };
    for (const [row] of edited) dot(c, row, 3.2, color('status-caution'));
    return c => {
      const sx = x(ticks[state.row]);
      c.lineWidth = 1; c.setLineDash([3, 4]); line(c, sx, top, sx, bottom, color('text-2')); c.setLineDash([]);
      dot(c, state.row, 4.8, color('accent'));
      if (hover >= 0 && hover !== state.row) dot(c, hover, 3.4, color('text-2'));
      const noted = hover >= 0 ? hover : state.row;
      const words = `${interiorText(labels.xMark)} ${short(ticks[noted])}${labels.xUnit ?? ''}   ${labels.yMark} ${short(valueAt(noted, state.column))}`;
      c.font = '600 12px ' + family;
      const wide = c.measureText(words).width + 16, nx = Math.min(to - wide, Math.max(from, x(ticks[noted]) + 10));
      const ny = Math.max(top + 4, Math.min(bottom - 30, y(valueAt(noted, state.column)) - 34));
      c.fillStyle = color('surface-overlay-solid') || color('field'); c.strokeStyle = color('border-strong');
      c.beginPath();
      if (c.roundRect) c.roundRect(nx, ny, wide, 24, 5); else c.rect(nx, ny, wide, 24);
      c.fill(); c.stroke();
      c.fillStyle = color('text-1'); c.textAlign = 'left'; c.fillText(words, nx + 8, ny + 16);
    };
  }
  const schedule = () => {if (!frame) frame = window.requestAnimationFrame(draw);};
  const invalidate = () => {overlay = null; schedule();};
  const nearest = event => {
    const target = ticks[0] + (event.offsetX - from) / (to - from) * (ticks.at(-1) - ticks[0]);
    return ticks.reduce((best, v, j) => Math.abs(v - target) < Math.abs(ticks[best] - target) ? j : best, 0);
  };
  canvas.onclick = event => pickRow(nearest(event));
  canvas.onmousemove = event => {const now = nearest(event); if (now !== hover) {hover = now; schedule();}};
  canvas.onmouseleave = () => {if (hover >= 0) {hover = -1; schedule();}};
  const resize = new window.ResizeObserver(invalidate);
  resize.observe(canvas);
  const theme = new window.MutationObserver(invalidate);
  theme.observe(canvas.ownerDocument.documentElement, {attributes:true, attributeFilter:['data-theme']});
  // The axes' names follow the page's language; the other language's words may arrive a moment after the change.
  let later = 0;
  const language = () => {invalidate(); window.clearTimeout(later); later = window.setTimeout(invalidate, 900);};
  canvas.ownerDocument.addEventListener(LANGUAGE_EVENT, language);
  return {
    show(next) {
      if ('changes' in next || ('column' in next && next.column !== state.column)) overlay = null;
      Object.assign(state, next); schedule();
    },
    stop() {
      if (frame) window.cancelAnimationFrame(frame);
      resize.disconnect(); theme.disconnect(); window.clearTimeout(later);
      canvas.ownerDocument.removeEventListener(LANGUAGE_EVENT, language);
      canvas.onclick = canvas.onmousemove = canvas.onmouseleave = null;
    },
  };
}
