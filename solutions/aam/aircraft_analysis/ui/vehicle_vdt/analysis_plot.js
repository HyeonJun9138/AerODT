// Linked graphs of a flight record, read the way a flight log is read: every graph runs along the same axis
// (time, or distance flown), one cursor stands in all of them, and a span dragged in any one zooms them all.
// A graph of one quantity against another (angle of attack against sideslip, the ground track) keeps only the
// samples inside that span and marks the sample under the cursor.
import {format, niceTicks} from './series_plot.js';

// The span shown and the place pointed at, shared by the graphs of one sheet.
export class PlotLink {
  constructor() {this.view = null; this.cursor = null; this.listeners = new Set();}
  on(listener) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  emit(kind) {for (const listener of [...this.listeners]) listener(kind);}
  zoom(range) {
    const next = range && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] - range[0] > 1e-9 ? [range[0], range[1]] : null;
    this.view = next; this.emit('view');
  }
  point(value) {if (value !== this.cursor) {this.cursor = value; this.emit('cursor');}}
}

// The first index whose value is at least `value` in a non-decreasing array.
export function lowerBound(values, value) {
  let low = 0, high = values.length;
  while (low < high) {const mid = (low + high) >> 1; if (values[mid] < value) low = mid + 1; else high = mid;}
  return low;
}

// The index nearest `value` in a non-decreasing array.
export function nearestIndex(values, value) {
  if (!values.length || !Number.isFinite(value)) return -1;
  const at = lowerBound(values, value);
  if (at <= 0) return 0;
  if (at >= values.length) return values.length - 1;
  return value - values[at - 1] <= values[at] - value ? at - 1 : at;
}

// The samples of a curve inside the shown span, as [first, last + 1).
function spanOf(along, [from, to]) {
  return [Math.max(0, lowerBound(along, from) - 1), Math.min(along.length, lowerBound(along, to) + 1)];
}

const finite = Number.isFinite;

// Smallest, largest and mean of each curve inside the span, and its RMS departure from its target where it has one.
export function curveStats(curve, view) {
  const along = curve.s ?? curve.x;
  const [first, last] = view ? spanOf(along, view) : [0, along.length];
  let low = Infinity, high = -Infinity, sum = 0, count = 0, square = 0, paired = 0;
  for (let i = first; i < last; i++) {
    if (view && (along[i] < view[0] || along[i] > view[1])) continue;
    const y = curve.y[i];
    if (!finite(y)) continue;
    low = Math.min(low, y); high = Math.max(high, y); sum += y; count++;
    const target = curve.ref?.[i];
    if (finite(target)) {square += (y - target) ** 2; paired++;}
  }
  return count ? {min: low, max: high, mean: sum / count, rms: paired ? Math.sqrt(square / paired) : null} : null;
}

// `host`: the element the graph fills. `spec.mode`: 'line' along the shared axis, 'xy' as dots, 'map' as a
// track with equal scales. Curves: {name, color, dashed?, hidden?, x, y, s?, ref?}; `s` is the shared axis of
// each sample (time or distance) where x is something else. `domain`: the shared axis's whole extent.
export function linkedPlot(host, spec) {
  const window = host.ownerDocument.defaultView;
  const base = host.ownerDocument.createElement('canvas'), over = host.ownerDocument.createElement('canvas');
  base.className = 'fs-plot__base'; over.className = 'fs-plot__over';
  base.setAttribute('role', 'img'); base.setAttribute('aria-label', spec.label ?? spec.yLabel ?? '');
  host.append(base, over);
  const {link, mode = 'line', domain} = spec;
  const style = window.getComputedStyle(host), ink = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  const pad = {left: 60, right: 14, top: 10, bottom: 34};
  let box = null, frame = 0, overFrame = 0, drag = null;

  const view = () => link.view ?? domain;
  const visible = () => spec.series.filter(curve => !curve.hidden);
  const along = curve => curve.s ?? curve.x;
  const inView = (curve, i) => {const at = along(curve)[i], [a, b] = view(); return at >= a && at <= b;};

  // The ranges of both axes over what is shown now.
  const extent = () => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const take = (x, y) => {if (finite(x) && finite(y)) {x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);}};
    for (const curve of visible()) {
      const [first, last] = spanOf(along(curve), view());
      for (let i = first; i < last; i++) if (inView(curve, i)) take(curve.x[i], curve.y[i]);
    }
    if (mode === 'map') for (const line of spec.background ?? []) line.x.forEach((x, i) => take(x, line.y[i]));
    if (mode === 'line') [x0, x1] = view();
    if (!finite(y0)) {y0 = 0; y1 = 1;}
    if (!finite(x0)) {x0 = 0; x1 = 1;}
    const padY = (y1 - y0) * 0.07 || Math.abs(y1) * 0.05 || 1;
    y0 -= padY; y1 += padY;
    if (mode !== 'line') {const padX = (x1 - x0) * 0.06 || 1; x0 -= padX; x1 += padX;}
    if (x1 - x0 < 1e-9) x1 = x0 + 1;
    return {x0, x1, y0, y1};
  };

  const layout = () => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return null;
    let {x0, x1, y0, y1} = extent();
    const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
    if (mode === 'map') {
      // One metre is as long north as east.
      const scale = Math.max((x1 - x0) / plotW, (y1 - y0) / plotH), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      x0 = cx - scale * plotW / 2; x1 = cx + scale * plotW / 2; y0 = cy - scale * plotH / 2; y1 = cy + scale * plotH / 2;
    }
    return {width, height, plotW, plotH, x0, x1, y0, y1,
      px: x => pad.left + (x - x0) / (x1 - x0) * plotW, py: y => pad.top + (1 - (y - y0) / (y1 - y0)) * plotH,
      xAt: px => x0 + (px - pad.left) / plotW * (x1 - x0)};
  };

  const size = (canvas, width, height) => {
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    }
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, width, height);
    return context;
  };

  // A long curve is drawn as the lowest and highest sample in each pixel column, so it keeps its peaks.
  const stroke = (context, curve, b) => {
    const xs = curve.x, ys = curve.y, [first, last] = spanOf(xs, view());
    context.beginPath();
    let pen = false;
    if (last - first > b.plotW * 3) {
      let column = null, low = 0, high = 0, enter = 0, leave = 0;
      const flush = () => {
        if (column == null) return;
        if (pen) context.lineTo(column, enter); else {context.moveTo(column, enter); pen = true;}
        context.lineTo(column, low); context.lineTo(column, high); context.lineTo(column, leave);
      };
      for (let i = first; i < last; i++) {
        const y = ys[i];
        if (!finite(y) || !finite(xs[i])) {flush(); column = null; pen = false; continue;}
        const cx = Math.round(b.px(xs[i])), cy = b.py(y);
        if (cx !== column) {flush(); column = cx; low = high = enter = leave = cy;}
        else {low = Math.min(low, cy); high = Math.max(high, cy); leave = cy;}
      }
      flush();
    } else {
      for (let i = first; i < last; i++) {
        const x = xs[i], y = ys[i];
        if (!finite(x) || !finite(y)) {pen = false; continue;}
        if (pen) context.lineTo(b.px(x), b.py(y)); else {context.moveTo(b.px(x), b.py(y)); pen = true;}
      }
    }
    context.stroke();
  };

  const draw = () => {
    frame = 0;
    box = layout();
    if (!box) return;
    const b = box, context = size(base, b.width, b.height);
    const text2 = ink('--adt-color-text-2', '#56636f'), text3 = ink('--adt-color-text-3', '#7a8794'), grid = ink('--adt-color-border', '#d8dee4');
    context.font = '11px system-ui, sans-serif';
    if (mode === 'line') for (const shade of spec.shades ?? []) {
      const from = Math.max(pad.left, b.px(shade.from)), to = Math.min(pad.left + b.plotW, b.px(shade.to));
      if (to <= from) continue;
      context.fillStyle = shade.tone; context.fillRect(from, pad.top, to - from, b.plotH);
      if (to - from > context.measureText(shade.name).width + 8) {
        context.fillStyle = text3; context.textAlign = 'center'; context.textBaseline = 'top';
        context.fillText(shade.name, (from + to) / 2, pad.top + 3);
      }
    }
    const xt = niceTicks(b.x0, b.x1, Math.max(3, Math.floor(b.plotW / 90))), yt = niceTicks(b.y0, b.y1, Math.max(3, Math.floor(b.plotH / 36)));
    context.strokeStyle = grid; context.lineWidth = 1; context.fillStyle = text2;
    context.textAlign = 'right'; context.textBaseline = 'middle';
    for (const tick of yt) {
      const y = Math.round(b.py(tick)) + .5;
      if (y < pad.top || y > pad.top + b.plotH + 1) continue;
      context.beginPath(); context.moveTo(pad.left, y); context.lineTo(pad.left + b.plotW, y); context.stroke();
      context.fillText(format(tick, yt[1] - yt[0]), pad.left - 6, y, pad.left - 26);
    }
    context.textAlign = 'center'; context.textBaseline = 'top';
    for (const tick of xt) {
      const x = Math.round(b.px(tick)) + .5;
      if (x < pad.left || x > pad.left + b.plotW + 1) continue;
      if (mode === 'map') {context.beginPath(); context.moveTo(x, pad.top); context.lineTo(x, pad.top + b.plotH); context.stroke();}
      context.beginPath(); context.moveTo(x, pad.top + b.plotH); context.lineTo(x, pad.top + b.plotH + 4); context.stroke();
      context.fillText(format(tick, xt[1] - xt[0]), x, pad.top + b.plotH + 6);
    }
    context.strokeStyle = text3; context.strokeRect(pad.left + .5, pad.top + .5, b.plotW, b.plotH);
    context.fillStyle = text2; context.font = '600 11.5px system-ui, sans-serif';
    context.fillText(spec.xLabel ?? '', pad.left + b.plotW / 2, b.height - 15);
    if (spec.yLabel) {
      context.save(); context.translate(12, pad.top + b.plotH / 2); context.rotate(-Math.PI / 2); context.textBaseline = 'middle';
      context.fillText(spec.yLabel, 0, 0); context.restore();
    }
    context.save(); context.beginPath(); context.rect(pad.left, pad.top, b.plotW, b.plotH); context.clip();
    if (mode === 'map') {
      // The planned line, then the whole flight faint, then the part inside the span.
      context.setLineDash([6, 5]); context.lineWidth = 1.4; context.strokeStyle = text3;
      for (const line of spec.background ?? []) {
        context.beginPath(); line.x.forEach((x, i) => (i ? context.lineTo(b.px(x), b.py(line.y[i])) : context.moveTo(b.px(x), b.py(line.y[i]))));
        context.stroke();
      }
      context.setLineDash([]);
    }
    for (const curve of visible()) {
      context.strokeStyle = context.fillStyle = curve.color;
      if (mode === 'xy') {
        context.globalAlpha = .55;
        const [first, last] = spanOf(along(curve), view());
        for (let i = first; i < last; i++) {
          const x = curve.x[i], y = curve.y[i];
          if (finite(x) && finite(y) && inView(curve, i)) context.fillRect(b.px(x) - 1.2, b.py(y) - 1.2, 2.4, 2.4);
        }
        context.globalAlpha = 1;
        continue;
      }
      if (mode === 'map') {
        context.lineWidth = 1.2; context.globalAlpha = link.view ? .25 : 1;
        context.beginPath();
        let pen = false;
        for (let i = 0; i < curve.x.length; i++) {
          const x = curve.x[i], y = curve.y[i];
          if (!finite(x) || !finite(y)) {pen = false; continue;}
          if (pen) context.lineTo(b.px(x), b.py(y)); else {context.moveTo(b.px(x), b.py(y)); pen = true;}
        }
        context.stroke(); context.globalAlpha = 1;
        if (link.view) {
          context.lineWidth = 2.2; context.beginPath();
          const [first, last] = spanOf(along(curve), view());
          let on = false;
          for (let i = first; i < last; i++) {
            if (!inView(curve, i) || !finite(curve.x[i]) || !finite(curve.y[i])) {on = false; continue;}
            if (on) context.lineTo(b.px(curve.x[i]), b.py(curve.y[i])); else {context.moveTo(b.px(curve.x[i]), b.py(curve.y[i])); on = true;}
          }
          context.stroke();
        }
        continue;
      }
      context.lineWidth = curve.dashed ? 1.2 : 1.6; context.setLineDash(curve.pattern ?? (curve.dashed ? [5, 4] : []));
      stroke(context, curve, b);
    }
    context.setLineDash([]); context.restore();
    if (!visible().length || !spec.series.some(curve => curve.y.some(finite))) {
      context.fillStyle = text3; context.font = '12px system-ui, sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle';
      context.fillText(spec.empty ?? '값 없음', pad.left + b.plotW / 2, pad.top + b.plotH / 2);
    }
    drawOver();
  };

  // The cursor and a span being dragged, on their own layer so that pointing redraws nothing else.
  const drawOver = () => {
    overFrame = 0;
    const b = box;
    if (!b) return;
    const context = size(over, b.width, b.height);
    const text3 = ink('--adt-color-text-3', '#7a8794'), accent = ink('--adt-color-accent', '#0b84cc');
    if (drag && Math.abs(drag.to - drag.from) > 2) {
      context.fillStyle = 'rgba(11,132,204,.14)'; context.strokeStyle = accent;
      const from = Math.min(drag.from, drag.to), to = Math.max(drag.from, drag.to);
      context.fillRect(from, pad.top, to - from, b.plotH); context.strokeRect(from + .5, pad.top + .5, to - from, b.plotH);
    }
    const cursor = link.cursor;
    if (!finite(cursor)) return;
    if (mode === 'line') {
      if (cursor < b.x0 || cursor > b.x1) return;
      const x = Math.round(b.px(cursor)) + .5;
      context.strokeStyle = text3; context.lineWidth = 1;
      context.beginPath(); context.moveTo(x, pad.top); context.lineTo(x, pad.top + b.plotH); context.stroke();
    }
    for (const curve of visible()) {
      const i = nearestIndex(along(curve), cursor);
      if (i < 0 || !finite(curve.x[i]) || !finite(curve.y[i])) continue;
      const x = b.px(curve.x[i]), y = b.py(curve.y[i]);
      if (x < pad.left || x > pad.left + b.plotW || y < pad.top || y > pad.top + b.plotH) continue;
      context.fillStyle = curve.color; context.strokeStyle = '#fff'; context.lineWidth = 1.5;
      context.beginPath(); context.arc(x, y, mode === 'line' ? 3 : 4.5, 0, Math.PI * 2); context.fill(); context.stroke();
    }
  };

  const ask = () => {if (!frame) frame = window.requestAnimationFrame(draw);};
  const askOver = () => {if (!overFrame && !frame) overFrame = window.requestAnimationFrame(drawOver);};
  const local = event => {const rect = over.getBoundingClientRect(); return {x: event.clientX - rect.left, y: event.clientY - rect.top};};
  const inside = p => box && p.x >= pad.left && p.x <= pad.left + box.plotW && p.y >= pad.top && p.y <= pad.top + box.plotH;

  // Pointing: along the shared axis the place itself; elsewhere the nearest sample shown, and its place.
  const pointAt = p => {
    if (!box) return;
    if (mode === 'line') {link.point(Math.min(box.x1, Math.max(box.x0, box.xAt(p.x)))); return;}
    let best = null, gap = 18 * 18;
    for (const curve of visible()) {
      const [first, last] = spanOf(along(curve), view());
      for (let i = first; i < last; i++) {
        if (!inView(curve, i) || !finite(curve.x[i]) || !finite(curve.y[i])) continue;
        const d = (box.px(curve.x[i]) - p.x) ** 2 + (box.py(curve.y[i]) - p.y) ** 2;
        if (d < gap) {gap = d; best = along(curve)[i];}
      }
    }
    link.point(best);
  };
  const down = event => {
    if (mode !== 'line' || event.button !== 0) return;
    const p = local(event);
    if (!inside(p)) return;
    drag = {from: p.x, to: p.x};
    over.setPointerCapture?.(event.pointerId);
  };
  const move = event => {
    const p = local(event);
    if (drag) {drag.to = Math.min(pad.left + box.plotW, Math.max(pad.left, p.x)); askOver();}
    if (inside(p) || drag) pointAt(p); else link.point(null);
  };
  const up = () => {
    if (!drag) return;
    const span = drag, b = box;
    drag = null;
    if (b && Math.abs(span.to - span.from) > 6) link.zoom([b.xAt(Math.min(span.from, span.to)), b.xAt(Math.max(span.from, span.to))]);
    else askOver();
  };
  const leave = () => {if (!drag) link.point(null);};
  const reset = () => link.zoom(null);
  over.addEventListener('pointerdown', down); over.addEventListener('pointermove', move);
  over.addEventListener('pointerup', up); over.addEventListener('pointercancel', up);
  over.addEventListener('pointerleave', leave); over.addEventListener('dblclick', reset);
  const unlisten = link.on(kind => (kind === 'view' ? ask() : askOver()));
  const observer = window.ResizeObserver ? new window.ResizeObserver(ask) : null;
  observer?.observe(host);
  ask();

  return {
    redraw: ask,
    // The value of each curve at a place on the shared axis: [x, y] of its nearest sample.
    valuesAt(value) {
      return spec.series.map(curve => {
        const i = nearestIndex(along(curve), value);
        return i < 0 ? null : [curve.x[i], curve.y[i]];
      });
    },
    stats: () => spec.series.map(curve => curveStats(curve, link.view)),
    // The graph as a picture on the page's own background, for a report.
    picture() {
      const copy = host.ownerDocument.createElement('canvas');
      copy.width = base.width; copy.height = base.height;
      const context = copy.getContext('2d');
      context.fillStyle = ink('--adt-color-surface-page', '#ffffff'); context.fillRect(0, 0, copy.width, copy.height);
      context.drawImage(base, 0, 0);
      return copy.toDataURL('image/png');
    },
    destroy() {
      unlisten(); observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      if (overFrame) window.cancelAnimationFrame(overFrame);
      over.removeEventListener('pointerdown', down); over.removeEventListener('pointermove', move);
      over.removeEventListener('pointerup', up); over.removeEventListener('pointercancel', up);
      over.removeEventListener('pointerleave', leave); over.removeEventListener('dblclick', reset);
      base.remove(); over.remove();
    },
  };
}
