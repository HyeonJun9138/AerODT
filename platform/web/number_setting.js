// User/Application: a setting the operator types, in the unit it is measured in.
//
// Some corrections are read off a comparison ("the buildings sit about 32 m
// too low") rather than dragged towards a look, so the row takes a number.
// Like the slider rows, the value belongs to the dashboard's settings: the
// change is applied and written when the field is committed (Enter or leaving
// it), and a refused write puts the previous value back.
import {buildElement} from './dom_builder.js';
import {normalize} from './slider_setting.js';

export function numberSetting({document, id, label, description = label, unit = '',
  min = 0, max = 100, step = 1, fallback = min, apply = () => {}} = {}) {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  let current = fallback;
  const input = el('input', {type: 'number', id, min: String(min), max: String(max), step: String(step),
    value: String(current), 'aria-label': description, disabled: ''});
  input.disabled = true;
  const row = el('div', {class: 'setting-row setting-row-number', title: description},
    el('span', {text: label}), input, el('b', {class: 'setting-value', text: unit}));
  const show = value => {
    current = normalize(value, {min, max, step, fallback});
    input.value = String(current);
    return current;
  };
  const setValue = value => {
    show(value);
    input.disabled = false;
    input.removeAttribute('disabled');
    return current;
  };
  input.onchange = () => {
    const previous = current;
    // An emptied or unreadable field is a slip, not a request for the default.
    if (String(input.value).trim() === '' || !Number.isFinite(Number(input.value))) {show(previous); return;}
    const value = show(input.value);
    if (value === previous) return;
    Promise.resolve(apply(value)).then(ok => {
      if (ok === false) show(previous);
    });
  };
  return {row, input, setValue, get value() {return current;}};
}
