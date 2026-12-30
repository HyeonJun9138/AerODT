// User/Application: how large the map draws its own names — the vertiports and
// the route's waypoints and segments. A wall screen is read from across a room
// and a desk screen from an arm's length, so the size is the operator's to set
// rather than a constant in a layer. The choice belongs to the browser it was
// made in: it is kept in localStorage and applied to the layers, never sent to
// the server, so two people on the same dashboard can each read it their way.
import {buildElement} from './dom_builder.js';
import {viewSettingsOf} from './view_settings.js';

// Percent of the size the layers were drawn at. The step is small on purpose:
// the request is names that grow a little, not a different map.
export const SCALE_RANGE = {min: 80, max: 200, step: 10, default: 100};

// A stored or typed value as a usable percent, or the default. Anything out of
// range is pulled back into it rather than refused: a bad value in storage
// should not leave the map unreadable.
export function normalizeScale(value, range = SCALE_RANGE) {
  const percent = Math.round(Number(value) / range.step) * range.step;
  if (!Number.isFinite(percent)) return range.default;
  return Math.min(range.max, Math.max(range.min, percent));
}

// The settings row. `apply(scale)` receives the multiplier the layers take (1
// is the size they were drawn at), once on build and on every change, wherever it was made: the size is one choice of the
// map and the flight rooms (view_settings.js `names`), and `null` there is nobody's choice yet.
export function labelSizeSetting({document, storage, view = viewSettingsOf(document, storage), apply = () => {}, language = 'ko', id = 'label-scale',
  range = SCALE_RANGE, label = language === 'en' ? 'Text size' : '글자 크기',
  description = language === 'en' ? 'Size of the names of vertiports and waypoints' : '버티포트와 항로 지점 이름의 글자 크기'} = {}) {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  const chosen = () => view.value.names.percent;
  let percent = normalizeScale(chosen() ?? range.default, range);
  let manual = chosen() !== null;
  const readout = el('b', {class: 'setting-value', text: `${percent}%`});
  const input = el('input', {id, type: 'range', min: String(range.min), max: String(range.max),
    step: String(range.step), value: String(percent), 'aria-label': description});
  input.value = String(percent);
  // The row names the size shortly and says what it is for on hover: the map's
  // own names, not the place names, which are painted into the map tiles.
  const row = el('div', {class: 'setting-row setting-row-range', title: description, 'data-settings-own': ''},
    el('span', {text: label}), input, readout);
  const show = next => {
    percent = normalizeScale(next, range);
    input.value = String(percent);
    readout.textContent = `${percent}%`;
    apply(percent / 100);
  };
  // Dragging shows the size at once; the stored value waits for the drag to end,
  // so a slow write is never in the way of the slider.
  input.oninput = () => {manual=true;show(input.value);};
  input.onchange = () => {manual=true;show(input.value); view.set({names: {percent}});};
  show(percent);
  const release = view.watch((_value, changed) => {
    if (!changed.includes('names') || chosen() === null || chosen() === percent) return;
    manual = true;show(chosen());
  });
  return {row, input, release, get percent() {return percent;}, set: show,
    // An automatic screen recommendation is not a saved operator preference.
    // A manual choice, including a drag in progress, always wins on resize.
    recommend(value){if(!manual&&normalizeScale(value,range)!==percent)show(value);}};
}
