import {buildElement, buildSvg} from '../../../../../platform/web/dom_builder.js';

export const HEIGHT_CONTROLS = [
  ['platform_height_m', '데크 높이', '기준 지면에서 데크까지', 0, 60, 0.1, 1],
  ['takeoff_height_m', '이륙 상승 높이', '데크 위에서 수평 비행으로 전환', 1, 300, 1, 30],
  ['landing_height_m', '착륙 진입 높이', '데크 위에서 수직 착륙 시작', 1, 300, 1, 30],
];

// Both editors write the same draft fields; this component only draws and emits input.
export class VertiportHeightEditor {
  constructor({document, values = {}, limits = {}, onChange = () => {}}) {
    this.document = document; this.onChange = onChange; this.inputs = new Map();
    const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    this.drawing = buildSvg(document, 'svg', {viewBox: '0 0 340 182', role: 'img', class: 'vp-height-diagram'});
    this.altitude = el('p', {class: 'vp-height-altitude'});
    this.root = el('div', {class: 'vp-height-editor'}, this.drawing, this.altitude);
    for (const [name, label, hint, low, high, step, fallback] of HEIGHT_CONTROLS) {
      const [min, max] = limits[name] ?? [low, high];
      const value = String(values[name] ?? fallback);
      const number = el('input', {type: 'number', name, min, max, step, value, 'aria-label': `${label} (m)`});
      const slider = el('input', {type: 'range', name: `${name}_slider`, min, max, step, value, 'aria-label': `${label} 슬라이더`});
      number.value = value; slider.value = value;
      this.inputs.set(name, {number, slider});
      const change = source => {
        const chosen = Number(source.value);
        if (source.value === '' || !Number.isFinite(chosen) || chosen < min || chosen > max) return;
        number.value = slider.value = String(chosen);
        this.draw(); this.onChange(name, chosen);
      };
      number.oninput = () => change(number); slider.oninput = () => change(slider);
      // What each height is measured from is said on hover, not as a line under the slider.
      const row = el('div', {class: 'vp-height-control', 'data-height-field': name, title: hint},
        el('div', {class: 'vp-height-control-head'}, el('span', {text: label}),
          el('label', {class: 'vp-height-number'}, number, el('span', {text: 'm'}))),
        slider);
      const highlight = active => this.drawing.setAttribute('data-active', active ? name : '');
      row.onmouseenter = () => highlight(true); row.onmouseleave = () => highlight(false);
      row.onfocusin = () => highlight(true); row.onfocusout = () => highlight(false);
      this.root.append(row);
    }
    this.sync(values);
  }
  sync(values = {}, ground = null) {
    this.values = values; this.ground = ground;
    for (const [name, {number, slider}] of this.inputs) {
      if (values[name] != null) number.value = slider.value = String(values[name]);
    }
    this.draw();
  }
  draw() {
    const numbers = Object.fromEntries([...this.inputs].map(([name, {number}]) => [name, Number(number.value)]));
    const deck = Math.max(0, numbers.platform_height_m || 0), up = numbers.takeoff_height_m || 30, down = numbers.landing_height_m || 30;
    const reference = this.values?.ground_reference;
    const base = reference === 'manual' ? Number(this.values?.altitude_m) : this.ground?.[reference === 'lowest' ? 'min' : reference === 'mean' ? 'mean' : 'max'];
    const known = Number.isFinite(base) && !(reference === 'manual' && !String(this.values?.altitude_m ?? '').trim());
    const signature = JSON.stringify([deck, up, down, known ? base : null]);
    if (signature === this.drawn) return;
    this.drawn = signature;
    const svg = (tag, props, ...children) => buildSvg(this.document, tag, props, ...children);
    // A readable section, not a surveyed elevation: short decks retain a visible edge.
    const scale = 110 / Math.max(10, deck + up, deck + down);
    const y = 156 - Math.max(6, deck * scale), takeoffY = y - up * scale, landingY = y - down * scale;
    const measure = (name, x, start, end, label, textX) => svg('g', {'data-measure': name},
      svg('path', {d: `M${x},${start} V${end} M${x-5},${start} h10 M${x-5},${end} h10`, class: 'vp-height-measure'}),
      svg('text', {x: textX, y: 20, text: label}));
    this.drawing.replaceChildren(
      svg('path', {d: 'M12 157 H328', class: 'vp-height-ground'}),
      svg('rect', {x: 116, y, width: 108, height: 156-y, class: 'vp-height-building'}),
      svg('path', {d: `M106 ${y} H234`, class: 'vp-height-deck'}),
      svg('path', {d: `M70 ${y} V${takeoffY} m-5 7 l5 -7 l5 7 M270 ${landingY} V${y} m-5 -7 l5 7 l5 -7`, class: 'vp-height-flight'}),
      measure('takeoff_height_m', 46, y, takeoffY, `이륙 +${up} m`, 12),
      measure('landing_height_m', 294, y, landingY, `착륙 +${down} m`, 228),
      measure('platform_height_m', 244, 156, y, `데크 ${deck} m`, 127),
      svg('text', {x: 170, y: y-7, 'text-anchor': 'middle', text: '데크 (이착륙면)'}),
      svg('text', {x: 170, y: 176, 'text-anchor': 'middle', text: '기준 지면, 높이 개념도 (축척 생략)'}));
    this.drawing.setAttribute('aria-label', `기준 지면 위 데크 ${deck} m, 데크 위 이륙 ${up} m, 착륙 ${down} m`);
    this.altitude.textContent = known
      ? `해발 기준: 지면 ${base.toFixed(1)} m → 데크 ${(base+deck).toFixed(1)} m`
      : '데크 높이는 지면 기준, 이륙과 착륙 높이는 데크 기준';
  }
}
