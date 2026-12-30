// The graphs of 다중 운용 and 운항 결과: columns over the hours, shares as lying bars. Each is one stop for the keyboard,
// says the value under the pointer beside it, and where it can be pressed the press chooses that part of the day.
import {buildElement} from '../../../../../platform/web/dom_builder.js';

// Pointer and keys over a row of marks: read(index or null), pick(index).
function hand(root, {size, read, pick, along = 'x'}) {
  let at = -1;
  const from = event => {const node = event.target.closest?.('[data-i]'); return node && root.contains(node) ? Number(node.dataset.i) : -1;};
  const tell = index => {at = index; read(index < 0 ? null : index);};
  root.addEventListener('pointermove', event => {const index = from(event); if (index !== at) tell(index);});
  root.addEventListener('pointerleave', () => tell(-1));
  root.addEventListener('blur', () => tell(-1));
  if (pick) root.addEventListener('click', event => {const index = from(event); if (index >= 0) pick(index);});
  root.addEventListener('keydown', event => {
    const back = along === 'x' ? 'ArrowLeft' : 'ArrowUp', on = along === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key === back || event.key === on) {event.preventDefault(); tell(Math.max(0, Math.min(size() - 1, (at < 0 ? (event.key === on ? -1 : size()) : at) + (event.key === on ? 1 : -1))));}
    else if (pick && at >= 0 && (event.key === 'Enter' || event.key === ' ')) {event.preventDefault(); pick(at);}
  });
}
// rows: [{id, label, title, parts: [number, …]}], one column each; the parts stand on one another, or beside with `beside`.
export function columns(document, {rows, label = '', tones = [''], beside = false, onPick = null, every = 1}) {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  const most = Math.max(1, ...rows.map(row => beside ? Math.max(...row.parts) : row.parts.reduce((sum, value) => sum + value, 0)));
  const tip = el('span', {class: 'res-tip', 'aria-live': 'polite'});
  const marks = rows.map((row, index) => el('span', {class: 'res-column', 'data-i': index},
    el('span', {class: 'res-column__bars', 'data-beside': beside ? '' : null}, ...row.parts.map((value, part) => el('i', {'data-tone': tones[part] || null, style: `--h:${Math.round(1000 * value / most) / 10}%`}))),
    index % every === 0 ? el('small', {text: row.label}) : null));
  const plot = el('div', {class: 'res-columns', tabindex: '0', role: onPick ? 'listbox' : 'img', 'aria-label': label, 'data-pick': onPick ? '' : null}, ...marks);
  const root = el('div', {class: 'res-chart'}, plot, tip);
  hand(plot, {size: () => rows.length, pick: onPick && (index => onPick(rows[index].id)), read: index => {
    marks.forEach((node, i) => node.toggleAttribute('data-at', i === index));
    tip.textContent = index === null ? '' : rows[index].title;
    if (index !== null) tip.style.setProperty('--at', (index + .5) / rows.length);
  }});
  const set = id => {
    const chosen = id !== '' && id !== null && id !== undefined;
    plot.toggleAttribute('data-chosen', chosen);
    marks.forEach((node, index) => node.toggleAttribute('data-on', chosen && String(rows[index].id) === String(id)));
  };
  return {root, set};
}
export function hourBars(document, {rows, label = '', onPick = null}) {
  return columns(document, {label, onPick: onPick && (id => onPick(Number(id))), every: rows.length > 12 ? 3 : 2,
    rows: rows.map(row => ({id: row.hour, label: String(row.hour % 24).padStart(2, '0'), title: row.title, parts: [row.value]}))});
}
// rows: [{id, label, value, text, title, tone}], the longest bar is the largest value.
export function shares(document, {rows, label = '', onPick = null, most = null}) {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  const top = most ?? Math.max(1, ...rows.map(row => row.value));
  const marks = rows.map((row, index) => el('div', {class: 'res-share', 'data-i': index, title: row.title ?? null}, el('span', {class: 'res-share__name', text: row.label}),
    el('span', {class: 'res-share__track'}, el('i', {'data-tone': row.tone ?? null, style: `--w:${Math.round(1000 * Math.max(0, row.value) / top) / 10}%`})), el('b', {text: row.text ?? String(row.value)})));
  const root = el('div', {class: 'res-shares', tabindex: '0', role: onPick ? 'listbox' : 'group', 'aria-label': label, 'data-pick': onPick ? '' : null}, ...marks);
  hand(root, {size: () => rows.length, along: 'y', pick: onPick && (index => onPick(rows[index].id)), read: index => marks.forEach((node, i) => node.toggleAttribute('data-at', i === index))});
  return {root, set: id => marks.forEach((node, index) => node.toggleAttribute('data-on', id !== '' && id != null && String(rows[index].id) === String(id)))};
}
