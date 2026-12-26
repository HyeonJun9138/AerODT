// The aircraft of a planned flight, by the names of the shelf of 비행 시뮬레이션. Read from the planned flight's own list
// (GET /api/simulation/plans/options); nothing is started here.

// Taken off the list (the operator, 2026-12-17). Its saved tests still open from the test history.
export const RETIRED = Object.freeze(['kp2c_v21']);
// Preserve the original key for wheels. Exterior order may differ between the two catalogues.
export const aircraftKey = (id, exterior) => !exterior || exterior === 'wheels' ? id : id + ':' + exterior;
// The AAM line-up as the drone field names it (drone_mission/aam_practice.py); the rest are concept airframes.
const LINE_UP = Object.freeze({
  projectairsim_airtaxi: ['에어택시', 'AirTaxi'],
  joby_s4: ['Joby S4', 'Joby S4'],
  amvlab_evtol: ['AMVLab 6인승', 'AMVLab 6-seat'],
});

const practiceImage = id => `/visual-assets/aircraft/civilian/${id}/practice.webp`;
// "NASA Tiltduct (직결)": the brackets of the model library are left out of a name on a page.
const CONCEPT_WORDS = Object.freeze({직결: 'direct drive', 교차축: 'cross-shaft', 콜렉티브: 'collective'});
export const conceptName = (name, language = 'ko') => String(name ?? '').replace(/^NASA (.+) \((.+)\)$/u,
  (_, craft, drive) => `NASA ${craft} ${language === 'en' && CONCEPT_WORDS[drive] || drive}`);
// A planned flight's aircraft by the names of the shelf of 비행 시뮬레이션, in its order.
const PLANNED = Object.freeze({kp2a: ['KP2A', 'KP2A'], kp2a_skid: ['KP2A-SKID', 'KP2A-SKID'], ...LINE_UP});
export const PLAN_GROUPS = Object.freeze([['aam', 'AAM', 'AAM'], ['own', '내 설계', 'My designs'], ['concept', '개념 기체', 'Concept aircraft']]);

// The aircraft of 비행 조건: what the planned flight itself offers (GET /api/simulation/plans/options), so the page
// needs neither the map nor the room for its list. `key` is the planned flight's own name of the aircraft.
export function plannedAircraft(options, language = 'ko') {
  const english = language === 'en', order = Object.keys(PLANNED);
  const rows = (options?.visual_models ?? []).map(model => {
    const owned = model.electric_design === true, name = PLANNED[model.id];
    return {key: model.id, plan: model.id, owned, concept: !owned && !name, group: owned ? 'own' : name ? 'aam' : 'concept',
      name: name ? name[english ? 1 : 0] : owned ? model.name : conceptName(model.name, language),
      preview: owned ? model.preview_url : practiceImage(model.id),
      capacity: model.passenger_capacity ?? null, flight: model.flight_model ?? null, ways: ['plan']};
  });
  const at = row => row.group === 'aam' ? order.indexOf(row.key) : order.length + (row.group === 'own' ? 0 : 1);
  return rows.map((row, index) => [row, index]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([row]) => row);
}
// The planned flight of the KP-2 line is flown on the VDT model in still air; by hand it takes the wind like the others.
export const calmOnly = (aircraft, mode) => ['kp2a', 'kp2a_skid'].includes(aircraft?.plan) && mode !== 'manual';
// Whose record it is. A record keeps the model library's name of its aircraft with its engine behind it.
export function recordedAircraft(label, options, language = 'ko') {
  const text = String(label ?? ''), models = [...options?.visual_models ?? []].sort((a, b) => b.name.length - a.name.length);
  const model = models.find(entry => text.startsWith(entry.name));
  const row = model && plannedAircraft({visual_models: [model]}, language)[0];
  return row ? {name: row.name, preview: row.preview} : {name: text.replace(/\s*\(.*$/u, '') || text, preview: null};
}

export const flies = (aircraft, way) => Boolean(aircraft?.ways?.includes(way));

// The first aircraft that flies this way, preferring the one already chosen.
export function aircraftFor(list, chosen, way) {
  const kept = list.find(row => row.key === chosen?.key);
  if (kept && (!way || flies(kept, way))) return kept;
  return list.find(row => !way || flies(row, way)) ?? list[0] ?? null;
}
