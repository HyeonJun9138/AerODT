// One graph of a flight record: any column against any other, with both axes named and given their units.
// Against time the curves are lines and the flight's stages are shaded behind them; against another quantity
// (angle of attack against sideslip, say) each sample is a dot. A target is drawn dashed in its curve's colour.
export const PALETTE = ['#0b84cc', '#e8743b', '#19a979', '#945ecf', '#c99700', '#d64550', '#3c9db5', '#7a8a2e'];

// Ticks at round numbers that cover a range.
export function niceTicks(low, high, about = 5) {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [0, 1];
  if (high < low) [low,high]=[high,low];
  if (!Number.isFinite(high-low)) return [low,high];
  // A nearly constant channel can differ only in the last bit. A tick
  // smaller than that bit never advances when added to the current value.
  if (high-low <= Math.max(Math.abs(low),Math.abs(high))*Number.EPSILON*32) {
    const pad=Math.abs(low)*0.05||1;
    low=Math.max(-Number.MAX_VALUE,low-pad);
    high=Math.min(Number.MAX_VALUE,high+pad);
  }
  const count=Number.isFinite(about)?Math.max(2,Math.min(128,Math.round(about))):5;
  const rough = (high - low) / count, power = Math.pow(10, Math.floor(Math.log10(rough)));
  if (!power) return [low,high];
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= rough) ?? 10 * power;
  const ticks = [];
  const start=Math.ceil(low/step-1e-9);
  for(let i=0;i<=count+1;i++){
    const value=(start+i)*step;
    if(!Number.isFinite(value)||value>high+step*1e-9)break;
    ticks.push(Math.abs(value)<step*1e-9?0:value);
  }
  return ticks.length>=2?ticks:[low,high];
}
export const format = (value, step) => {
  const interval=Math.abs(step)||1;
  const base=Math.max(0,-Math.floor(Math.log10(interval)+1e-9));
  // Steps like 2.5 and 0.0025 need one more decimal than powers of ten.
  const scaled=interval*10**base;
  const digits=Math.min(8,base+Number(Math.abs(scaled-Math.round(scaled))>1e-8));
  if(base>8)return value===0?'0':value.toExponential(2);
  return value.toLocaleString('ko-KR', {minimumFractionDigits: digits, maximumFractionDigits: digits});
};

// `series`: [{name, color, dashed?, x: number[], y: number[]}]; `shades`: [{from, to, name, tone}] along x;
// `scatter` draws dots. `onHover(text|null)` hears what the pointer is over. Answers a function that takes the graph away.
export function seriesPlot(canvas, {series, xLabel, yLabel, shades = [], scatter = false, onHover = () => {}}) {
  const window = canvas.ownerDocument.defaultView, context = canvas.getContext('2d');
  const style = window.getComputedStyle(canvas);
  const ink = name => style.getPropertyValue(name).trim();
  let frame = 0, pointer = null;
  const points = series.flatMap(line => line.x.map((x, index) => [x, line.y[index]])).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const range = at => points.length ? [Math.min(...points.map(p => p[at])), Math.max(...points.map(p => p[at]))] : [0, 1];
  let [x0, x1] = range(0), [y0, y1] = range(1);
  const padY = (y1 - y0) * 0.06 || Math.abs(y1) * 0.05 || 1;
  y0 -= padY; y1 += padY;
  if (scatter) {const padX = (x1 - x0) * 0.06 || 1; x0 -= padX; x1 += padX;}
  if (x0 === x1) x1 = x0 + 1;

  const draw = () => {
    frame = 0;
    const ratio = window.devicePixelRatio || 1, width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const text2 = ink('--adt-color-text-2') || '#56636f', text3 = ink('--adt-color-text-3') || '#7a8794', line = ink('--adt-color-border') || '#d8dee4';
    const left = 58, right = 14, top = 10, bottom = 40;
    const plotW = width - left - right, plotH = height - top - bottom;
    const px = x => left + (x - x0) / (x1 - x0) * plotW, py = y => top + (1 - (y - y0) / (y1 - y0)) * plotH;
    context.font = '11px system-ui, sans-serif';
    // The stages of the flight, behind everything, named along the top where there is room.
    for (const shade of shades) {
      const from = Math.max(left, px(shade.from)), to = Math.min(left + plotW, px(shade.to));
      if (to <= from) continue;
      context.fillStyle = shade.tone; context.fillRect(from, top, to - from, plotH);
      if (to - from > context.measureText(shade.name).width + 8) {
        context.fillStyle = text3; context.textAlign = 'center'; context.textBaseline = 'top';
        context.fillText(shade.name, (from + to) / 2, top + 3);
      }
    }
    const xt = niceTicks(x0, x1, Math.max(3, Math.floor(plotW / 90))), yt = niceTicks(y0, y1, Math.max(3, Math.floor(plotH / 42)));
    context.strokeStyle = line; context.lineWidth = 1; context.fillStyle = text2;
    context.textAlign = 'right'; context.textBaseline = 'middle';
    for (const tick of yt) {
      const y = Math.round(py(tick)) + .5;
      context.beginPath(); context.moveTo(left, y); context.lineTo(left + plotW, y); context.stroke();
      context.fillText(format(tick, yt[1] - yt[0]), left - 6, y);
    }
    context.textAlign = 'center'; context.textBaseline = 'top';
    for (const tick of xt) {
      const x = Math.round(px(tick)) + .5;
      context.beginPath(); context.moveTo(x, top + plotH); context.lineTo(x, top + plotH + 4); context.stroke();
      context.fillText(format(tick, xt[1] - xt[0]), x, top + plotH + 6);
    }
    context.strokeStyle = text3; context.strokeRect(left + .5, top + .5, plotW, plotH);
    // Each axis says what it is and in what unit.
    context.fillStyle = text2; context.font = '600 12px system-ui, sans-serif';
    context.fillText(xLabel, left + plotW / 2, height - 16);
    context.save(); context.translate(13, top + plotH / 2); context.rotate(-Math.PI / 2); context.textBaseline = 'middle';
    context.fillText(yLabel, 0, 0, plotH); context.restore();
    context.save(); context.beginPath(); context.rect(left, top, plotW, plotH); context.clip();
    for (const curve of series) {
      context.strokeStyle = context.fillStyle = curve.color;
      if (scatter) {
        context.globalAlpha = .55;
        for (let i = 0; i < curve.x.length; i++) {
          const x = curve.x[i], y = curve.y[i];
          if (Number.isFinite(x) && Number.isFinite(y)) context.fillRect(px(x) - 1.2, py(y) - 1.2, 2.4, 2.4);
        }
        context.globalAlpha = 1;
        continue;
      }
      context.lineWidth = curve.dashed ? 1.2 : 1.7; context.setLineDash(curve.dashed ? [5, 4] : []);
      context.beginPath();
      let pen = false;
      for (let i = 0; i < curve.x.length; i++) {
        const x = curve.x[i], y = curve.y[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {pen = false; continue;}
        if (pen) context.lineTo(px(x), py(y)); else {context.moveTo(px(x), py(y)); pen = true;}
      }
      context.stroke();
    }
    context.setLineDash([]); context.restore();
    if (pointer && !scatter) {
      const x = Math.min(left + plotW, Math.max(left, pointer.x));
      context.strokeStyle = text3; context.beginPath(); context.moveTo(x + .5, top); context.lineTo(x + .5, top + plotH); context.stroke();
      const at = x0 + (x - left) / plotW * (x1 - x0);
      const parts = [];
      for (const curve of series) {
        let best = -1, gap = Infinity;
        for (let i = 0; i < curve.x.length; i++) {
          const d = Math.abs(curve.x[i] - at);
          if (d < gap && Number.isFinite(curve.y[i])) {gap = d; best = i;}
        }
        if (best >= 0) {
          context.fillStyle = curve.color; context.beginPath(); context.arc(px(curve.x[best]), py(curve.y[best]), 3, 0, Math.PI * 2); context.fill();
          parts.push(`${curve.name} ${curve.y[best].toLocaleString('ko-KR', {maximumFractionDigits: 3})}`);
        }
      }
      const stage = shades.find(shade => at >= shade.from && at < shade.to)?.name;
      onHover(`${xLabel} ${at.toLocaleString('ko-KR', {maximumFractionDigits: 2})}${stage ? ', ' + stage : ''}: ${parts.join(', ')}`);
    }
  };
  const ask = () => {if (!frame) frame = window.requestAnimationFrame(draw);};
  const move = event => {const box = canvas.getBoundingClientRect(); pointer = {x: event.clientX - box.left, y: event.clientY - box.top}; ask();};
  const leave = () => {pointer = null; onHover(null); ask();};
  canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerleave', leave);
  const observer = window.ResizeObserver ? new window.ResizeObserver(ask) : null;
  observer?.observe(canvas);
  ask();
  return () => {
    canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerleave', leave);
    observer?.disconnect();
    if (frame) window.cancelAnimationFrame(frame);
  };
}

// A bar for each case of a test for one figure, for the comparison of conditions.
export function barPlot(canvas, {bars, yLabel, xLabel='시험 번호'}) {
  const window = canvas.ownerDocument.defaultView, context = canvas.getContext('2d');
  const style = window.getComputedStyle(canvas), ink = name => style.getPropertyValue(name).trim();
  let frame = 0;
  const draw = () => {
    frame = 0;
    const ratio = window.devicePixelRatio || 1, width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, width, height);
    const text2 = ink('--adt-color-text-2') || '#56636f', text3 = ink('--adt-color-text-3') || '#7a8794', line = ink('--adt-color-border') || '#d8dee4';
    const values = bars.map(bar => bar.value).filter(Number.isFinite);
    const low = Math.min(0, ...values), high = Math.max(0, ...values, low + 1e-9);
    const ticks = niceTicks(low, high * 1.08, 5);
    const y0 = Math.min(low, ticks[0]), y1 = Math.max(high * 1.08, ticks.at(-1));
    context.font = '11px system-ui, sans-serif';
    const labels=ticks.map(tick=>format(tick,ticks[1]-ticks[0]));
    const widest=Math.max(...labels.map(label=>context.measureText?.(label)?.width??0));
    const left=Math.max(58,Math.min(94,Math.ceil(widest)+30)),right=12,top=10,bottom=44;
    const plotW = width - left - right, plotH = height - top - bottom;
    const py = y => top + (1 - (y - y0) / (y1 - y0)) * plotH;
    context.font = '11px system-ui, sans-serif'; context.strokeStyle = line; context.fillStyle = text2;
    context.textAlign = 'right'; context.textBaseline = 'middle';
    for (const [index,tick] of ticks.entries()) {
      const y = Math.round(py(tick)) + .5;
      context.beginPath(); context.moveTo(left, y); context.lineTo(left + plotW, y); context.stroke();
      context.fillText(labels[index], left - 6, y, left - 28);
    }
    const slot = plotW / Math.max(1, bars.length), wide = Math.max(3, Math.min(46, slot * .62));
    bars.forEach((bar, index) => {
      const x = left + slot * (index + .5);
      if (Number.isFinite(bar.value)) {
        context.fillStyle = bar.color;
        const a = py(bar.value), b = py(0);
        context.fillRect(x - wide / 2, Math.min(a, b), wide, Math.max(1, Math.abs(b - a)));
      }
      context.fillStyle = text2; context.textAlign = 'center'; context.textBaseline = 'top';
      if (slot >= 16) context.fillText(bar.name, x, top + plotH + 6);
    });
    context.strokeStyle = text3; context.strokeRect(left + .5, top + .5, plotW, plotH);
    context.fillStyle = text2; context.font = '600 12px system-ui, sans-serif'; context.textAlign = 'center';
    context.fillText(xLabel, left + plotW / 2, height - 16);
    context.save(); context.translate(13, top + plotH / 2); context.rotate(-Math.PI / 2); context.textBaseline = 'middle';
    context.fillText(yLabel, 0, 0, plotH); context.restore();
  };
  const ask = () => {if (!frame) frame = window.requestAnimationFrame(draw);};
  const observer = window.ResizeObserver ? new window.ResizeObserver(ask) : null;
  observer?.observe(canvas);
  ask();
  return () => {observer?.disconnect(); if (frame) window.cancelAnimationFrame(frame);};
}
