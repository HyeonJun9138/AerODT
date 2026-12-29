// Personal map choices live in this browser/origin. Acquisition, estimation and
// flight rules still use the shared Library API. Its field descriptions remain
// the authority for available providers and value limits.
import {BUILDING_OPACITY,viewSettingsOf} from './view_settings.js';

const KEY = 'aerodt.map-display.v1';
const FIELDS = {
  terrain: ['enabled', 'provider'],
  imagery: ['provider'],
  buildings: ['enabled', 'provider', 'opacity'],
};
// What the system decides and no form offers (2026-12-17, the owner: "종류만 선택하게, 사람이 뭐 선택하게 하지 마.
// 밝기, 높이 보정도 공개할 값은 아니잖아"). The buildings' detail follows the 화질 choice (scene_look.js
// QUALITY_GRADES); their distance, tint, brightness and the V-World city's height correction keep the values the
// server holds. What a browser kept of them from the rows that used to offer them is dropped, and they are taken
// out of the described fields so that neither the settings nor the Library draws a control for them.
export const SYSTEM_FIELDS = Object.freeze({buildings: Object.freeze(['quality', 'distance', 'tint', 'brightness', 'vworld_height_offset'])});
const TOGGLES = new Set(['sunlight']);
// Whether the buildings stand and how strongly they are drawn is one choice for every page that has a city under it
// (view_settings.js `buildings`): the Library's form and the map read it there and write it there.
const SHARED = Object.freeze({enabled: 'shown', opacity: 'opacity'});
// What every opening of the map starts from (the operator's choice, 2026-11-19): bare-earth
// ground, V-World imagery and the textured V-World city. A change holds while the page is
// open and is not carried into the next opening; a reload, a relaunch or coming back to the
// page starts here again. A choice this server does not offer falls back as any invalid
// value does. Every other display choice is still remembered by this browser.
export const OPENING_CHOICES = Object.freeze({
  terrain: Object.freeze({provider: 'bare_earth_dem'}),
  imagery: Object.freeze({provider: 'vworld_satellite'}),
  buildings: Object.freeze({provider: 'vworld_3d'}),
});
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const valid = (field, value) => {
  if (!field) return false;
  if (field.kind === 'toggle') return typeof value === 'boolean';
  if (field.kind === 'choice') return field.choices?.some(choice => choice.id === value) ?? false;
  return field.kind === 'number' && typeof value === 'number' && Number.isFinite(value)
    && (field.min == null || value >= field.min) && (field.max == null || value <= field.max);
};

export function browserDisplaySettings({api, storage, onStorageError = () => {}}) {
  let warned = false;
  const warn = () => {if (!warned) {warned = true; onStorageError();}};
  try {storage ??= globalThis.localStorage;} catch {warn();}
  let saved;
  try {saved = JSON.parse(storage?.getItem(KEY) || 'null');} catch { /* recover from old/corrupt data */ }
  const sources = object(saved?.sources) ? saved.sources : {};
  for (const [id, fields] of Object.entries(OPENING_CHOICES)) sources[id] = {...(object(sources[id]) ? sources[id] : {}), ...fields};
  for (const [id, names] of Object.entries(SYSTEM_FIELDS)) for (const name of names) delete sources[id]?.[name];
  const toggles = {};
  for (const id of TOGGLES) if (typeof saved?.toggles?.[id] === 'boolean') toggles[id] = saved.toggles[id];
  const view = viewSettingsOf(globalThis.document, storage ?? null);
  const city = () => ({enabled: view.value.buildings.shown, opacity: view.value.buildings.opacity});
  let description = null;
  const persist = () => {
    try {
      if (!storage) throw new Error('Storage unavailable');
      const {enabled, opacity, ...buildings} = sources.buildings ?? {};
      storage.setItem(KEY, JSON.stringify({sources: {...sources, buildings}, toggles}));
    } catch {warn();} // still usable in memory; never fall back to a shared PUT
  };
  const fieldOf = (id, name) => description?.sources?.find(source => source.id === id)?.fields?.find(field => field.name === name);
  const overlay = raw => {
    description = raw;
    const result = structuredClone(raw);
    result.values ??= {};
    let seeded = false;
    for (const [id, names] of Object.entries(FIELDS)) {
      const values = result.values[id];
      if (!values) continue;
      if (!object(sources[id])) sources[id] = {};
      if (id === 'buildings') Object.assign(sources[id], city());
      for (const name of names) {
        const field = fieldOf(id, name);
        if (!field) continue;
        // Adopt legacy server choices once, including untouched fields. A later
        // server read must never silently become this PC's new preferences.
        if (!valid(field, sources[id][name]) && valid(field, values[name])) {
          sources[id][name] = values[name]; seeded = true;
        }
        if (valid(field, sources[id][name])) values[name] = sources[id][name];
      }
      const source = result.sources?.find(source => source.id === id);
      if (source) {
        if (SYSTEM_FIELDS[id]) source.fields = source.fields?.filter(field => !SYSTEM_FIELDS[id].includes(field.name));
        if (id === 'buildings') for (const field of source.fields ?? []) if (field.name === 'opacity') field.min = BUILDING_OPACITY.min;
        source.note = ['이 브라우저에만 적용', source.note].filter(Boolean).join(', ');
        const provider = fieldOf(id, 'provider')?.choices?.find(choice => choice.id === values.provider);
        if (provider) source.provider = provider.label;
      }
      // The server cannot report whether this browser has rendered a layer. A layer that is
      // on says so in its state word alone (화면 설정 켜짐); only a hidden one adds a word.
      const state = result.state?.find(state => state.id === id);
      if (state) {state.status = values.enabled === false ? 'disabled' : 'configured';
        state.message = values.enabled === false ? '이 브라우저에서 숨김' : '';}
    }
    if (seeded) persist();
    return result;
  };
  return {
    // What the map can start on before the server has described anything: this opening's ground and city, and
    // whether this browser had them switched off. (If the server turns out not to offer one, the description's
    // overlay falls back as it always did and the map is told so then.)
    opening: Object.freeze({terrain: sources.terrain?.enabled === false ? null : sources.terrain?.provider ?? null,
      buildings: sources.buildings?.provider ?? null, buildingsEnabled: city().enabled}),
    toggle(id, fallback) {return toggles[id] ?? fallback;},
    setToggle(id, value) {
      if (!TOGGLES.has(id) || typeof value !== 'boolean') return false;
      toggles[id] = value; persist(); return true;
    },
    api: {
      ...api,
      async describe() {return overlay(await api.describe());},
      async apply(patch) {
        if (!description) overlay(await api.describe());
        const local = {}, shared = {};
        for (const [id, fields] of Object.entries(patch.sources ?? {})) {
          for (const [name, value] of Object.entries(fields)) {
            // Not a person's to set from this page, here or on the shared server.
            if (SYSTEM_FIELDS[id]?.includes(name)) continue;
            const personal = FIELDS[id]?.includes(name);
            if (personal && !valid(fieldOf(id, name), value)) {
              throw Object.assign(new Error('Invalid display preference'), {data: {message: '화면 설정 값 허용 범위 초과'}});
            }
            const target = personal ? local : shared;
            (target[id] ??= {})[name] = value;
          }
        }
        // Mixed forms retain the existing shared validation/error contract.
        // Personal changes are committed only after any shared part succeeds.
        const answer = Object.keys(shared).length ? await api.apply({...patch, sources: shared}) : description;
        for (const [id, fields] of Object.entries(local)) sources[id] = {...sources[id], ...fields};
        const shown = Object.entries(SHARED).filter(([name]) => Object.hasOwn(local.buildings ?? {}, name)).map(([name, to]) => [to, name === 'opacity' ? Math.max(BUILDING_OPACITY.min, local.buildings[name]) : local.buildings[name]]);
        if (shown.length) view.set({buildings: Object.fromEntries(shown)});
        if (Object.keys(local).length) persist();
        return overlay(answer);
      },
    },
  };
}
