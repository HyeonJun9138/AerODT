// What the graphs of flight records share: the colours of the curves, the round numbers on an axis, and the bars of a test.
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
