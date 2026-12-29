// 2026-12-17, the owner, looking at the settings window: "뭔가 글씨 크기가 안 맞아 설정 쪽에, 그거 좀 맞춰 제대로" and, with a
// line drawn down the controls' left edges, "얼라인 맞춰줘". Since 2026-12-30 there is one settings window for the map and
// the flight rooms (platform/web/view_settings_window.js): its rows, those of the window 날씨와 시간 and the wind's stand on
// one grid and in one size (platform/web/display_settings.css; DESIGN.md "설정").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const WINDOW = '.view-settings';
const LENT = ':is(.scene-weather,.mx-tools__scene)';
// The declarations of the rule that opens with exactly this text (its selector and the brace).
function rule(css, opening) {
  const at = css.indexOf(opening);
  assert.ok(at >= 0, `no rule ${opening}`);
  return css.slice(at + opening.length, css.indexOf('}', at));
}
const sheet = () => read('platform/web/display_settings.css');
// The settings window's own rules, up to the wind's.
function settingsBlock(css = sheet()) {
  const from = css.indexOf(WINDOW + '{padding-bottom'), to = css.indexOf('/* The wind (wind_setting.js)');
  assert.ok(from >= 0 && to > from);
  return css.slice(from, to);
}

test('every row of the settings window starts its control on one line: one name column, said once', () => {
  const css = sheet(), block = settingsBlock(css);
  assert.ok(css.includes(LENT + '{--settings-name:84px}'), 'the window is a .scene-weather, so the column is said once for all of them');
  assert.equal(css.split('--settings-name:').length - 1, 1, 'and nowhere again');
  const columns = 'grid-template-columns:var(--settings-name) minmax(0,1fr)';
  assert.ok(rule(block, WINDOW + ' :is(.setting-row,.view-settings__row){').includes(columns), 'selects and choices');
  assert.ok(rule(block, WINDOW + ' .setting-row-range{').includes(columns + ' 44px'), 'slider rows end in their value');
  const look = rule(css, LENT + ' .scene-row{');
  assert.ok(look.includes(columns) && look.includes('gap:var(--adt-space-1) var(--adt-space-3)'), 'the rows of the look');
  assert.ok(rule(css, '.wind-setting{').includes('grid-template-columns:var(--settings-name,max-content) minmax(0,1fr)'), 'the wind');
  assert.match(read('platform/web/shell/app_sidebar.css'), /\.adt-sound__row\{display:grid;grid-template-columns:84px minmax\(0,1fr\) 44px;/, 'the levels of the sound');
  // Eight weathers do not fit one line beside a name: two lines of four.
  assert.ok(rule(css, LENT + ' .scene-row[data-scene-row="weather"] .scene-choices{').includes('grid-template-columns:repeat(4,minmax(0,1fr))'));
  // What falls and how high the cloud hangs: a slider that ends in its value, in a cell of one width.
  assert.ok(rule(css, LENT + ' .scene-row--number{').includes(columns + ' 68px'));
  // Rows stack only where five words no longer fit beside a name; a slider always does.
  assert.match(css, /@container scene-look \(max-width:290px\)\{\s*:is\(\.scene-weather,\.mx-tools__scene\) \.scene-row:not\(\.scene-row--number\)\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test('one size for what is read and chosen, one for a line of state, and nothing smaller', () => {
  const css = sheet(), block = settingsBlock(css);
  assert.doesNotMatch(block, /--adt-text-meta|font-size:1[01]px/, 'nothing in the window is written in the caption size');
  for (const opening of [WINDOW + ' :is(.setting-row,.view-settings__row){', WINDOW + ' .setting-row .setting-value{',
    WINDOW + ' .settings-advanced>summary{', LENT + ' .scene-row{', LENT + ' .scene-row .scene-choices button{', '.wind-setting{'])
    assert.ok(rule(css, opening).includes('font-size:var(--adt-text-body)'), opening);
  assert.ok(rule(css, LENT + ' .scene-conditions:not([hidden]){').includes('font-size:var(--adt-text-small)'));
  // The names of the groups are their rows' size and heavier; the fold is named as a group is.
  const title = rule(block, WINDOW + '__group>h3{');
  assert.ok(title.includes('font:inherit') && title.includes('font-weight:var(--adt-weight-semibold)') && title.includes('color:var(--adt-color-text-1)'));
  assert.ok(rule(block, WINDOW + ' .settings-advanced>summary{').includes('font-weight:var(--adt-weight-semibold)'));
});

test('the window of the settings before 2026-12-30 left nothing behind', () => {
  for (const path of ['platform/web/design_system/panels.css', 'platform/web/display_settings.css', 'platform/web/styles.css', 'platform/web/window_workspace.css',
    'solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.css', 'solutions/aam/flight_simulation/ui/drone_studio.css'])
    assert.doesNotMatch(read(path), /ww-settings-window|#settings-panel|drs-graphics|drs-wind-(?:row|head|inputs)|drs-sound-level|display-calibration/, path);
  assert.doesNotMatch(read('platform/web/index.html'), /settings_windows\.css|class="sound-settings"|<details id="display-advanced"/);
});

test('the windows that lend the look draw the same rows: the same name column, size and chosen mark', () => {
  const css = sheet(), drone = read('solutions/aam/flight_simulation/ui/drone_studio.css');
  const chosen = rule(css, LENT + ' .scene-row .scene-choices button[aria-checked=true]{');
  assert.ok(chosen.includes('background:var(--adt-color-thumb)') && chosen.includes('box-shadow:var(--adt-shadow-thumb)'),
    'raised on the track, as the settings window and every .adt-seg draw it');
  assert.doesNotMatch(css, /\.scene-weather \.scene-choices button\[aria-checked=true\]\{color:var\(--adt-color-accent\)/, 'not outlined in blue here and raised there');
  assert.ok(rule(css, '.flight-weather .wx-summary{').includes('font-size:var(--adt-text-body)'));
  // No page draws rows of its own: a flight room has only the wind of the running flight to add.
  assert.doesNotMatch(drone, /\.scene-row|\.scene-choices|\.setting-row/, 'no copy of the rows in the flight room');
});

test('the departure weather reads without a middle dot, in Korean and through the phrase book', () => {
  const source = read('solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js');
  assert.ok(source.includes("summary.textContent=lines.join(', ')"));
  assert.doesNotMatch(source, /·/);
  const book = JSON.parse(read('platform/web/language/en/uam_integrated_operations.json'));
  for (const key of ['{} °C, {} m/s, 비 {} mm/h', '{} °C, {} m/s, 눈 {} mm/h', '{} °C, {} m/s, 비 {}, 눈 {} mm/h']) assert.ok(Object.hasOwn(book, key), key);
  assert.equal(Object.keys(book).some(key => /°C ·/.test(key)), false);
});

// 2026-12-17, the owner, with the drone room's weather window: "창, 높이 같은 것도 좀 신경 써 줘, 이것저것 다 열어 보고".
test('every control in a row is 36 px: a track of choices, a select, a field, a sound row', () => {
  const css = sheet(), block = settingsBlock(css), sidebar = read('platform/web/shell/app_sidebar.css');
  const choice = 'min-height:calc(var(--adt-control-m) - 6px)', full = 'height:var(--adt-control-m)';
  assert.ok(rule(css, LENT + ' .scene-row .scene-choices button{').includes(choice), 'a track: 30 px buttons in 2 px padding and a 1 px border');
  assert.ok(rule(css, '.wind-setting>.adt-seg>button{').includes(choice));
  assert.ok(rule(block, WINDOW + ' .setting-row select{').includes(full));
  assert.ok(rule(css, '.wind-setting__line>select{').includes(full));
  assert.ok(rule(css, '.wind-setting__number{').includes(full), 'the typed wind values are fields, as the map\'s departure weather draws them');
  assert.doesNotMatch(css, /scene-choices button\{[^}]*min-height:var\(--adt-control-s\)/, 'no track at 34');
  assert.match(sidebar, /\.adt-sound__row\{display:grid;grid-template-columns:84px minmax\(0,1fr\) 44px;align-items:center;gap:12px;min-height:var\(--adt-control-m\)/);
  assert.match(sidebar, /color:var\(--adt-color-text-1\);font-size:var\(--adt-text-body\);white-space:nowrap\}/);
});

test('every window of the flight room has the weather window\'s frame, takes focus as a whole and closes on a click outside', () => {
  const drone = read('solutions/aam/flight_simulation/ui/drone_studio.css'), studio = read('solutions/aam/flight_simulation/ui/drone_studio.js');
  const frame = rule(drone, '.drs-dialog {');
  for (const part of ['position: fixed;', 'inset: 60px 12px auto auto;', 'width: min(418px, calc(100vw - 24px));', 'max-height: calc(100dvh - 76px);'])
    assert.ok(frame.includes(part), part);
  assert.ok(drone.includes('.drs-dialog::backdrop { background: transparent; }'), 'the scene is not darkened, as under the weather');
  assert.ok(drone.includes('.drs-dialog > .drs-side-heading { min-height: 46px; margin: 0 0 var(--adt-space-2); border-bottom: 1px solid var(--drs-border); }'));
  const builder = studio.slice(studio.indexOf('  dialog(title, wide = false) {'), studio.indexOf('  buildSensors() {'));
  assert.match(builder, /dialog\.addEventListener\('click', event => \{\n\s+if \(event\.target !== dialog\) return;/);
  assert.match(builder, /dialog\.showModal\(\);\n[^\n]*\n\s+dialog\.tabIndex = -1;\n\s+dialog\.focus\?\.\(\{preventScroll: true\}\);/);
  const weather = read('platform/web/scene_look_settings.js');
  assert.match(weather, /dialog\.showModal\(\);\n[^\n]*\n[^\n]*\n\s+dialog\.tabIndex=-1;dialog\.focus\?\.\(\{preventScroll:true\}\);/, 'no ring on a chosen time of day as the window opens');
});

test('the flight room says its start line and its wind in short words, and no word is joined by a middle dot', () => {
  const studio = read('solutions/aam/flight_simulation/ui/drone_studio.js');
  assert.doesNotMatch(studio, /·/);
  for (const line of ['스페이스 이륙, W 상승, S 하강', '왼쪽 스틱 높이와 방향, 오른쪽 스틱 이동', '게이트 출발, 유도로 따라 FATO까지 이동']) assert.ok(studio.includes(line), line);
  assert.doesNotMatch(studio, /이륙하세요|조절하세요|이동합니다\./);
  assert.match(studio, /weatherDialog\(\{document: this\.document, control, home: this\.settings\.groups\.environment, language: this\.language\}\)/, 'no sentence under the window');
});

// 2026-12-30, the comparison of the two sides: in the dark theme the choice under the pointer was filled like the chosen one.
test('a choice under the pointer gets a ring, never a fill; only the chosen one is filled', () => {
  for (const [css, selector] of [[read('platform/web/design_system/base.css'), '.adt-seg button'], [sheet(), '\n.scene-choices button'],
    [sheet(), LENT + ' .scene-row .scene-choices button']]) {
    // The page's own button:hover fills, so that is taken back in words.
    assert.ok(rule(css, selector + ':hover:where(:not(:disabled)){').startsWith('background:transparent;box-shadow:inset 0 0 0 1px'), selector);
  }
  assert.ok(rule(sheet(), LENT + ' .scene-row .scene-choices button[aria-checked=true]{').startsWith('background:var(--adt-color-thumb)'));
  for (const css of ['platform/web/shell/app_sidebar.css|.adt-sound__switch:hover{', 'platform/web/display_settings.css|.view-settings .map-background-toggle:hover{']) {
    const [path, opening] = css.split('|');
    assert.equal(rule(read(path), opening), 'background:transparent', opening);
  }
});

test('a switch looks one way, whichever list it stands in', () => {
  // The rows of the settings, of 시각화 on the map and of a flight room are one rule; the switch of the design system wears the same track.
  const tools = read('solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.css');
  assert.ok(rule(tools, '.map-background-toggle i, .uam-display-row i {').includes('background:var(--adt-color-border-strong)'));
  assert.ok(rule(read('platform/web/design_system/base.css'), '.adt-switch i{').includes('background:var(--adt-color-border-strong)'));
  assert.equal(rule(tools, '.map-background-toggle[aria-pressed=true] i, .uam-display-row[aria-checked=true] i {'), 'background:var(--adt-color-accent)');
  assert.doesNotMatch(read('platform/web/styles.css'), /\.uam-display-row/, 'no second look for the same row');
});
