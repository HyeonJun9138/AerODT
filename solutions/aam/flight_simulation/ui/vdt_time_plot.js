const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

export function boundedTimeRange([left, right], [first, last]) {
  const width = clamp(right - left, Math.min(1, last - first), last - first);
  const start = clamp(left, first, last - width);
  return [start, start + width];
}

export function zoomTimeRange(range, extent, factor, anchor) {
  const [left, right] = range;
  const width = clamp((right - left) * factor, 1, extent[1] - extent[0]);
  const fraction = clamp((anchor - left) / (right - left), 0, 1);
  return boundedTimeRange([anchor - width * fraction, anchor + width * (1 - fraction)], extent);
}

// Keep the first, extrema and last time-ordered points in every screen column.
// Gaps in a signal and discontinuities at angular wraps break the line.
export function tracePixels(history, signal, [start, end], pixelWidth) {
  const first = history.lowerBound(start);
  const pastEnd = history.lowerBound(end, false);
  const points = [];
  let column, previous, low = Infinity, high = -Infinity;
  let firstTime, minTime, maxTime, lastTime, firstValue, min, max, lastValue;
  const flush = () => {
    if (column == null) return;
    points.push([firstTime, firstValue]);
    if (firstTime !== lastTime) {
      const keepMin = minTime > firstTime && minTime < lastTime;
      const keepMax = maxTime > firstTime && maxTime < lastTime;
      if (keepMax && maxTime < minTime) points.push([maxTime, max]);
      if (keepMin) points.push([minTime, min]);
      if (keepMax && maxTime > minTime) points.push([maxTime, max]);
      points.push([lastTime, lastValue]);
    }
    column = null;
  };
  // Allocate [time, value] pairs only for the screen points kept by flush, even for a whole-flight view.
  for (const {times, values, first: offset, limit} of history.signalBlocks(signal.id, first, pastEnd)) {
    for (let i = offset; i < limit; i++) {
      const value = values?.[i];
      if (!Number.isFinite(value) || (previous != null && signal.wrap && Math.abs(value - previous) > signal.wrap / 2)) {
        flush();
        if (points.length && points.at(-1) !== null) points.push(null);
      }
      previous = Number.isFinite(value) ? value : null;
      if (previous == null) continue;
      const time = times[i];
      const next = Math.floor((time - start) / (end - start) * pixelWidth);
      low = Math.min(low, value);
      high = Math.max(high, value);
      if (column !== next) {
        flush();
        column = next;
        firstTime = minTime = maxTime = time;
        firstValue = min = max = value;
      } else if (value < min) {min = value; minTime = time;}
      else if (value > max) {max = value; maxTime = time;}
      lastTime = time;
      lastValue = value;
    }
  }
  flush();
  return {points, low, high};
}

const compact = new Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: 2});
const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
const axisValue = value => Math.abs(value) >= 1000 ? compact.format(value) :
  Math.abs(value) > 0 && Math.abs(value) < 0.001 ? value.toExponential(1) : number.format(value);
const timeValue = value => number.format(value);

function tickStep(span, count) {
  const raw = span / count;
  const scale = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find(step => step * scale >= raw) ?? 10) * scale;
}

function ticks(min, max, step) {
  const start = Math.ceil(min / step - 1e-8);
  const end = Math.floor(max / step + 1e-8);
  return Array.from({length: Math.max(0, end - start + 1)}, (_, i) => (start + i) * step);
}

// Room is kept on the left and under the plot for what each axis is (drawTimePlot `axes`).
export function plotArea(width, height) {
  return {left: (width < 300 ? 48 : 56) + 16, right: width - 14, top: 10, bottom: height - 38};
}

// `axes`: {x, y}, the name and unit of each axis, written along it.
export function drawTimePlot(canvas, width, height, dpr, history, range, series, bands, colors, emptyLabel, axes = null) {
  const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const c = canvas.getContext('2d');
  if (!c) return;
  const {left, right, top, bottom} = plotArea(width, height);
  const [start, end] = range;
  const x = time => left + (time - start) / (end - start) * (right - left);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, width, height);
  const traces = series.map(line => ({...line, ...tracePixels(history, line.signal, range, right - left)}));
  const low = Math.min(...traces.map(trace => trace.low));
  const high = Math.max(...traces.map(trace => trace.high));
  const hasData = Number.isFinite(low) && Number.isFinite(high);
  const padding = hasData ? Math.max((high - low) * 0.08, Math.abs(high) * 1e-6, 0.00001) : 0;
  const step = tickStep(hasData ? high - low + 2 * padding : 1, height > 250 ? 5 : 4);
  const paddedLow = low >= 0 ? Math.max(0, low - padding) : low - padding;
  const paddedHigh = high <= 0 && low < 0 ? Math.min(0, high + padding) : high + padding;
  const lo = hasData ? Math.floor(paddedLow / step) * step : 0;
  const hi = hasData ? Math.ceil(paddedHigh / step) * step : 1;
  const y = value => bottom - (value - lo) / (hi - lo) * (bottom - top);

  c.globalAlpha = 0.12;
  for (const band of bands) {
    c.fillStyle = band.regime === 'transition_to_cruise' ? colors.forward : colors.reverse;
    c.fillRect(x(band.start), top, x(band.end) - x(band.start), bottom - top);
  }
  c.globalAlpha = 1;
  c.lineWidth = 1;
  c.font = '11px "Segoe UI", sans-serif';
  c.textBaseline = 'middle';
  c.textAlign = 'right';
  const line = (x1, y1, x2, y2, color = colors.grid) => {
    c.beginPath(); c.strokeStyle = color;
    c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  };
  c.fillStyle = colors.text;
  for (const value of ticks(lo, hi, step)) {
    line(left, y(value), right, y(value), value === 0 && hasData ? colors.axis : colors.grid);
    if (hasData) c.fillText(axisValue(value), left - 7, y(value), left - 10);
  }
  c.textAlign = 'center';
  const timeStep = tickStep(end - start, Math.max(2, Math.floor((right - left) / 73)));
  for (const time of ticks(start, end, timeStep)) {
    line(x(time), top, x(time), bottom);
    c.fillText(timeValue(time), x(time), bottom + 13);
  }
  line(left, top, left, bottom, colors.axis);
  line(left, bottom, right, bottom, colors.axis);
  if (axes) {
    c.font = '600 11px "Segoe UI", sans-serif';
    c.fillText(axes.x, (left + right) / 2, bottom + 28, right - left);
    c.save(); c.translate(10, (top + bottom) / 2); c.rotate(-Math.PI / 2);
    c.fillText(axes.y, 0, 0, bottom - top);
    c.restore();
    c.font = '11px "Segoe UI", sans-serif';
  }

  if (!hasData) {
    c.fillText(emptyLabel, (left + right) / 2, (top + bottom) / 2, right - left - 8);
    return;
  }
  c.save(); c.beginPath(); c.rect(left, top, right - left, bottom - top); c.clip();
  for (const {points, color, reference} of traces) {
    c.strokeStyle = c.fillStyle = color;
    c.lineWidth = reference ? 1.1 : 1.7;
    c.globalAlpha = reference ? 0.72 : 1;
    c.setLineDash(reference ? [5, 4] : []);
    c.beginPath();
    let connected = false;
    for (const point of points) {
      if (!point) { connected = false; continue; }
      const [time, value] = point;
      if (connected) c.lineTo(x(time), y(value));
      else c.moveTo(x(time), y(value));
      connected = true;
    }
    c.stroke();
    if (points.length === 1 && points[0]) {
      c.beginPath(); c.arc(x(points[0][0]), y(points[0][1]), 2, 0, 2 * Math.PI); c.fill();
    }
  }
  c.restore();
}
