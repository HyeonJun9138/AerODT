// The aircraft of the AAM single flight: one list for the map's panel and for the flight desk (2026-12-17).
// It joins two catalogues that already exist and starts nothing. The VehicleTwin models are the KP-2 line, the
// only aircraft whose model data (AeroDB and the rest) can be changed; the planned flight's aircraft are the
// other AAM airframes. Each entry says which ways of flying it has, so a button that cannot fly it is shown
// switched off with its reason instead of opening a screen that refuses.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';

// Taken off the list (the operator, 2026-12-17). Its saved tests still open from the test history.
export const RETIRED = Object.freeze(['kp2c_v21']);
// Preserve the original key for wheels. Exterior order may differ between the two catalogues.
export const aircraftKey = (id, exterior) => !exterior || exterior === 'wheels' ? id : id + ':' + exterior;
const PLANNED_AS = Object.freeze({kp2a_v04: 'kp2a', 'kp2a_v04:skid': 'kp2a_skid'});
// The AAM line-up as the drone field names it (drone_mission/aam_practice.py); the rest are concept airframes.
const LINE_UP = Object.freeze({
  projectairsim_airtaxi: ['에어택시', 'AirTaxi'],
  joby_s4: ['Joby S4', 'Joby S4'],
  amvlab_evtol: ['AMVLab 6인승', 'AMVLab 6-seat'],
});
export const FLIGHT_WAYS = Object.freeze(['together', 'manual', 'auto', 'plan']);
// Why a way of flying is switched off for an aircraft, as the button's own mark.
export const WAY_LIMITS = Object.freeze({
  data: {ko: 'KP2 계열 전용', en: 'KP2 line only'},
  plan: {ko: '계획 비행 미지원', en: 'No planned flight'},
});

const practiceImage = id => `/visual-assets/aircraft/civilian/${id}/practice.webp`;

// `looks`: VehicleTwin's aircraft as flightAircraft() lists them ({id, exterior, name, preview}).
// `options`: the planned flight's options (GET /api/simulation/plans/options). `thumbnail(id)`: a library picture.
export function singleFlightAircraft({looks = [], options = null, thumbnail = () => null, language = 'ko'} = {}) {
  const english = language === 'en';
  const planned = new Map((options?.visual_models ?? []).map(model => [model.id, model]));
  const rows = [], taken = new Set();
  for (const look of looks) {
    if (RETIRED.includes(look.id)) continue;
    const key = aircraftKey(look.id, look.exterior);
    const plan = planned.get(PLANNED_AS[key])?.id ?? null;
    if (plan) taken.add(plan);
    rows.push({
      key, id: look.id, exterior: look.exterior, plan,
      name: look.name, preview: look.preview, data: true, concept: false,
      capacity: plan ? planned.get(plan).passenger_capacity : null,
      note: plan ? planned.get(plan).flight_model?.label ?? '' : '',
      flight: plan ? planned.get(plan).flight_model ?? null : null,
      ways: ['together', 'manual', 'auto', ...(plan ? ['plan'] : [])],
    });
  }
  for (const model of planned.values()) {
    if (taken.has(model.id)) continue;
    const lined = LINE_UP[model.id];
    const owned = model.electric_design === true;
    rows.push({
      key: 'plan:' + model.id, id: null, exterior: null, plan: model.id,
      name: lined ? lined[english ? 1 : 0] : model.name,
      preview: owned ? model.preview_url : lined ? practiceImage(model.id) : thumbnail(model.id),
      data: false, concept: !lined && !owned, ...(owned ? {owned: true} : {}), capacity: model.passenger_capacity ?? null,
      note: model.flight_model?.label ?? model.note ?? '', flight: model.flight_model ?? null, ways: ['plan'],
    });
  }
  // The line-up first, in the order the KP-2 line and the drone field give; the concept airframes after it.
  return [...rows.filter(row => !row.concept), ...rows.filter(row => row.concept)];
}

export const flies = (aircraft, way) => Boolean(aircraft?.ways?.includes(way));
export const limitOf = (aircraft, way, language = 'ko') => flies(aircraft, way) ? ''
  : WAY_LIMITS[way === 'plan' ? 'plan' : 'data'][language === 'en' ? 'en' : 'ko'];

// The first aircraft that flies this way, preferring the one already chosen.
export function aircraftFor(list, chosen, way) {
  const kept = list.find(row => row.key === chosen?.key);
  if (kept && (!way || flies(kept, way))) return kept;
  return list.find(row => !way || flies(row, way)) ?? list[0] ?? null;
}

// The aircraft cards, the same wherever an aircraft is chosen: a picture and a name each, the chosen one
// marked. The concept airframes wait behind one button so the line-up reads at a glance.
// Answers {node, select(aircraft), value}. `onSelect(aircraft)` hears a change made here.
export function aircraftPicker(document, {aircraft, selected = null, way = null, onSelect = () => {}, language = 'ko',
  label = language === 'en' ? 'Choose an aircraft' : '기체 선택'} = {}) {
  const el = (tag, props = {}, ...children) => buildElement(document, tag, props, ...children);
  const english = language === 'en';
  const offered = aircraft.filter(row => !way || flies(row, way));
  const lineUp = offered.filter(row => !row.concept), concepts = offered.filter(row => row.concept);
  const node = el('div', {class: 'sim-aircraft-picker'});
  const grid = el('div', {class: 'sim-aircraft-choices', role: 'group', 'aria-label': label});
  const personal = offered.some(row => row.owned) ? el('div', {class:'sim-aircraft-choices',role:'group',
    'aria-label':english?'My designs':'내 설계'}) : null;
  const more = el('div', {class: 'sim-aircraft-choices sim-aircraft-concepts', role: 'group',
    'aria-label': english ? 'Concept aircraft' : '개념 기체', hidden: ''});
  const buttons = new Map();
  const state = {node, value: null, select};
  const toggle = concepts.length ? el('button', {type: 'button', class: 'sim-aircraft-more', 'aria-expanded': 'false',
    onclick: () => open(more.hidden)},
    el('span', {text: (english ? 'Concept aircraft ' : '개념 기체 ') + concepts.length}),
    iconNode(document, 'down', {size: 14})) : null;
  function open(show) {
    more.hidden = !show;
    if (show) more.removeAttribute('hidden'); else more.setAttribute('hidden', '');
    toggle?.setAttribute('aria-expanded', String(show));
  }
  function select(target, {silent = false} = {}) {
    const next = offered.find(row => row.key === target?.key) ?? offered[0] ?? null;
    state.value = next;
    for (const [row, button] of buttons) button.setAttribute('aria-pressed', String(row === next));
    if (next?.concept) open(true);
    if (!silent && next) onSelect(next);
    return next;
  }
  for (const row of offered) {
    const image = row.preview ? el('img', {src: row.preview, alt: '', loading: 'lazy', decoding: 'async',
      onerror: () => {image.hidden = true;}}) : null;
    const button = el('button', {type: 'button', class: 'sim-aircraft-choice', 'data-aircraft': row.key,
      onclick: () => select(row)}, image, el('span', {text: row.name}), iconNode(document, 'check', {size: 15}));
    buttons.set(row, button);
    (row.owned ? personal : row.concept ? more : grid).append(button);
  }
  if(personal)node.append(el('h3',{text:english?'My designs':'내 설계'}),personal,el('h3',{text:english?'Fleet':'기본 기체'}));
  node.append(grid);
  if (toggle) node.append(toggle, more);
  select(selected, {silent: true});
  return state;
}
