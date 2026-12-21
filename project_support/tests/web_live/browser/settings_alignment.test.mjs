// 2026-12-17, the owner, looking at the settings window: "뭔가 글씨 크기가 안 맞아 설정 쪽에, 그거 좀 맞춰 제대로" and, with a
// line drawn down the controls' left edges, "얼라인 맞춰줘". The settings window, the 날씨와 시간 window and a flight room's
// 그래픽 window draw their rows on one grid and in one size (design_system/panels.css, display_settings.css,
// domains/drone/drone_studio.css; DESIGN.md "환경과 그래픽 설정").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const WINDOW = ':is(#main-workspace,.ww-content) .ww-settings-window';
const LENT = ':is(.scene-weather,.drs-graphics,.mx-tools__scene)';
// The declarations of the rule that opens with exactly this text (its selector and the brace).
function rule(css, opening) {
  const at = css.indexOf(opening);
  assert.ok(at >= 0, `no rule ${opening}`);
  return css.slice(at + opening.length, css.indexOf('}', at));
}
// The settings window's own rules, from its first to the line that stills its transitions.
function settingsBlock() {
  const css = read('user_application/web/design_system/panels.css');
  const from = css.indexOf(WINDOW + '{container:'), to = css.indexOf('@media(prefers-reduced-motion:reduce){' + WINDOW);
  assert.ok(from >= 0 && to > from);
  return css.slice(from, to);
}

test('every row of the settings window starts its control on one line: one name column, said once', () => {
  const block = settingsBlock();
  assert.ok(block.includes(WINDOW + '{--settings-name:84px}'));
  const columns = 'grid-template-columns:var(--settings-name) minmax(0,1fr)';
  assert.ok(rule(block, WINDOW + ' :where(.setting-row,.scene-row,.sound-settings label){').includes(columns), 'selects, look rows and sound rows');
  assert.ok(rule(block, WINDOW + ' :is(.setting-row-range,.sound-settings label){').includes(columns + ' 44px'), 'slider rows end in their value');
  // The weather row had a rule of its own with a narrower gap: its choices started eight pixels left of the others.
  const look = rule(block, WINDOW + ' .scene-look .scene-row[data-scene-row]{');
  assert.ok(look.includes(columns) && look.includes('gap:var(--adt-space-1) var(--adt-space-3)'));
  assert.doesNotMatch(block, /grid-template-columns:(56px|minmax\(88px,36%\))/, 'no row keeps a name column of its own');
  // Seven words of unequal length: each as wide as its word, so the longest is not the one cut.
  assert.ok(rule(block, WINDOW + ' .scene-look .scene-row[data-scene-row="weather"] .scene-choices button{').includes('flex:1 1 auto'));
  // On a phone the controls keep their line; only the weather wraps. Rows stack only where five words no longer fit.
  assert.match(block, /@container display-options \(max-width:370px\)\{[^@]*data-scene-row="weather"\] \.scene-choices\{flex-wrap:wrap\}/);
  assert.match(block, /@container display-options \(max-width:320px\)\{[^@]*\.scene-row\[data-scene-row\]\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test('one size for what is read and chosen, one for a line of state, and nothing smaller', () => {
  const block = settingsBlock();
  assert.doesNotMatch(block, /--adt-text-meta|font-size:1[01]px/, 'nothing in the window is written in the caption size');
  for (const opening of [' h3{', ' .setting-row select{', ' .scene-choices button{', ' .settings-advanced>summary{',
    ' :is(.setting-value,.sound-settings output,.flight-weather .wx-summary){'])
    assert.ok(rule(block, WINDOW + opening).includes('font-size:var(--adt-text-body)'), opening);
  assert.ok(rule(block, WINDOW + ' :is(.scene-conditions,[data-settings-source-id="sound-status"]){').includes('font-size:var(--adt-text-small)'));
  // Section names are their rows' size and heavier; the fold is named as a section is, with no faint note beside it.
  for (const opening of [' h3{', ' .settings-advanced>summary{']) {
    const text = rule(block, WINDOW + opening);
    assert.ok(text.includes('font-weight:var(--adt-weight-semibold)') && text.includes('color:var(--adt-color-text-1)'), opening);
  }
  assert.doesNotMatch(read('user_application/web/index.html'), /<summary>세부 설정<span/);
  // The rows that are gone left no rule behind.
  assert.doesNotMatch(block + read('user_application/web/display_settings.css'), /display-calibration|display-profile|performance-readout|performance-detail|performance-control-group/);
});

test('the windows that lend the look draw the same rows: the same name column, size and chosen mark', () => {
  const css = read('user_application/web/display_settings.css'), drone = read('user_application/web/domains/drone/drone_studio.css');
  assert.ok(css.includes(LENT + '{--settings-name:84px}'), 'the settings window\'s own column width');
  const row = rule(css, LENT + ' .scene-row{');
  assert.ok(row.includes('grid-template-columns:var(--settings-name) minmax(0,1fr)') && row.includes('font-size:var(--adt-text-body)'));
  assert.ok(rule(css, LENT + ' .scene-row .scene-choices button{').includes('font-size:var(--adt-text-body)'));
  const chosen = rule(css, LENT + ' .scene-row .scene-choices button[aria-checked=true]{');
  assert.ok(chosen.includes('background:var(--adt-color-thumb)') && chosen.includes('box-shadow:var(--adt-shadow-thumb)'),
    'raised on the track, as the settings window and every .adt-seg draw it');
  assert.doesNotMatch(css, /\.scene-weather \.scene-choices button\[aria-checked=true\]\{color:var\(--adt-color-accent\)/, 'not outlined in blue here and raised there');
  assert.doesNotMatch(css, /\.scene-weather \[data-scene-row="weather"\] \.scene-choices\{grid-template-columns:repeat\(12/, 'the weather is one line of seven where they fit');
  assert.ok(rule(css, '.flight-weather .wx-summary{').includes('font-size:var(--adt-text-body)'));
  // The flight room: the wind stands on the weather window's columns, the graphics rows on the same.
  assert.ok(drone.includes('.scene-weather .drs-wind-head > span:first-child { flex: 0 0 var(--settings-name); }'));
  assert.ok(drone.includes('.scene-weather .drs-wind-row > :not(.drs-wind-head) { margin-left: calc(var(--settings-name) + var(--adt-space-3)); }'));
  assert.ok(drone.includes('.drs-graphics-row { display: grid; grid-template-columns: var(--settings-name) minmax(0, 1fr);'));
  assert.doesNotMatch(drone, /\.drs-graphics \.scene-row \{ display: grid; grid-template-columns: minmax\(0, 1fr\)/, 'no stacked copy of the rows');
  assert.ok(drone.includes('.drs-graphics .scene-edges.adt-switch { font-size: var(--adt-text-body);'), 'its switch reads in the rows\' size');
});

test('the departure weather reads without a middle dot, in Korean and through the phrase book', () => {
  const source = read('user_application/web/domains/uam/integrated_operations/flight_weather.js');
  assert.ok(source.includes("summary.textContent=lines.join(', ')"));
  assert.doesNotMatch(source, /·/);
  const book = JSON.parse(read('user_application/web/language/en/uam_integrated_operations.json'));
  for (const key of ['{} °C, {} m/s, 비 {} mm/h', '{} °C, {} m/s, 눈 {} mm/h', '{} °C, {} m/s, 비 {}, 눈 {} mm/h']) assert.ok(Object.hasOwn(book, key), key);
  assert.equal(Object.keys(book).some(key => /°C ·/.test(key)), false);
});

// 2026-12-17, the owner, with the drone room's weather window: "창, 높이 같은 것도 좀 신경 써 줘, 이것저것 다 열어 보고".
test('every control in a row is 36 px: a track of choices, a select, a field, a sound row', () => {
  const block = settingsBlock(), css = read('user_application/web/display_settings.css');
  const drone = read('user_application/web/domains/drone/drone_studio.css'), sidebar = read('user_application/web/shell/app_sidebar.css');
  const choice = 'min-height:calc(var(--adt-control-m) - 6px)';
  assert.ok(rule(block, WINDOW + ' .scene-choices button{').includes(choice), 'a track: 30 px buttons in 2 px padding and a 1 px border');
  assert.ok(rule(block, WINDOW + ' .setting-row select{').includes('height:var(--adt-control-m);min-height:var(--adt-control-m)'));
  assert.ok(rule(css, LENT + ' .scene-row .scene-choices button{').includes(choice));
  assert.doesNotMatch(block + css, /scene-choices button\{[^}]*min-height:var\(--adt-control-s\)/, 'no track at 34');
  assert.ok(drone.includes('.scene-weather .drs-wind-head > .adt-select { flex: 0 1 auto; height: var(--adt-control-m);'));
  assert.ok(drone.includes('.scene-weather .drs-wind-row .adt-seg > button { min-width: 0; min-height: calc(var(--adt-control-m) - 6px);'));
  assert.ok(drone.includes('.scene-weather .drs-wind-inputs label { flex: 1 1 0; min-width: 0; box-sizing: border-box; height: var(--adt-control-m);'), 'the typed wind values are fields, as the map\'s departure weather draws them');
  assert.ok(drone.includes('.drs-dialog .drs-sound-level { min-height: var(--adt-control-m);'));
  assert.match(sidebar, /\.adt-sound__row\{display:grid;grid-template-columns:84px minmax\(0,1fr\) 44px;align-items:center;gap:12px;min-height:var\(--adt-control-m\)/);
  assert.match(sidebar, /color:var\(--adt-color-text-1\);font-size:var\(--adt-text-body\);white-space:nowrap\}/);
});

test('every window of the flight room has the weather window\'s frame, takes focus as a whole and closes on a click outside', () => {
  const drone = read('user_application/web/domains/drone/drone_studio.css'), studio = read('user_application/web/domains/drone/drone_studio.js');
  const frame = rule(drone, '.drs-dialog {');
  for (const part of ['position: fixed;', 'inset: 60px 12px auto auto;', 'width: min(418px, calc(100vw - 24px));', 'max-height: calc(100dvh - 76px);'])
    assert.ok(frame.includes(part), part);
  assert.ok(drone.includes('.drs-dialog::backdrop { background: transparent; }'), 'the scene is not darkened, as under the weather');
  assert.ok(drone.includes('.drs-dialog > .drs-side-heading { min-height: 46px; margin: 0 0 var(--adt-space-2); border-bottom: 1px solid var(--drs-border); }'));
  const builder = studio.slice(studio.indexOf('  dialog(title, wide = false) {'), studio.indexOf('  buildSensors() {'));
  assert.match(builder, /dialog\.addEventListener\('click', event => \{\n\s+if \(event\.target !== dialog\) return;/);
  assert.match(builder, /dialog\.showModal\(\);\n[^\n]*\n\s+dialog\.tabIndex = -1;\n\s+dialog\.focus\?\.\(\{preventScroll: true\}\);/);
  const weather = read('user_application/web/scene_look_settings.js');
  assert.match(weather, /dialog\.showModal\(\);\n[^\n]*\n[^\n]*\n\s+dialog\.tabIndex=-1;dialog\.focus\?\.\(\{preventScroll:true\}\);/, 'no ring on a chosen time of day as the window opens');
});

test('the flight room says its start line and its wind in short words, and no word is joined by a middle dot', () => {
  const studio = read('user_application/web/domains/drone/drone_studio.js');
  assert.doesNotMatch(studio, /·/);
  for (const line of ['스페이스 이륙, W 상승, S 하강', '왼쪽 스틱 높이와 방향, 오른쪽 스틱 이동', '게이트 출발, 유도로 따라 FATO까지 이동']) assert.ok(studio.includes(line), line);
  assert.doesNotMatch(studio, /이륙하세요|조절하세요|이동합니다\./);
  assert.match(studio, /this\.panel\.windControls\.title=windHint;/, 'what the wind values mean is said on hover');
  assert.match(studio, /weatherDialog\(\{document: this\.document, control, language: this\.language\}\)/, 'no sentence under the window');
  assert.ok(read('user_application/web/domains/mumt/execution/mumt_map_tools.js').includes("['reference','인수, 인계, 복귀']"));
});
