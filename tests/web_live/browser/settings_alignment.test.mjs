// 2026-12-17, the owner, looking at the settings window: "뭔가 글씨 크기가 안 맞아 설정 쪽에, 그거 좀 맞춰 제대로" and, with a
// line drawn down the controls' left edges, "얼라인 맞춰줘". The settings window (platform/web/shell/windows.css) draws its
// rows with the shared parts; the rows of 날씨와 시간 and of the wind stand on one grid (platform/web/display_settings.css).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const LENT = ':is(.scene-weather,.mx-tools__scene)';
// The declarations of the rule that opens with exactly this text (its selector and the brace).
function rule(css, opening) {
  const at = css.indexOf(opening);
  assert.ok(at >= 0, `no rule ${opening}`);
  return css.slice(at + opening.length, css.indexOf('}', at));
}
const sheet = () => read('platform/web/display_settings.css');
test('every row of the settings window is one height, name at the left and control at the right edge', () => {
  const css = read('platform/web/shell/windows.css');
  assert.ok(rule(css, '.set-rows>.adt-line{').includes('min-height:var(--adt-pill-height)'));
  assert.ok(rule(css, '.set-rows>:is(.adt-slide,.adt-switch){').includes('min-height:var(--adt-pill-height)'));
  assert.doesNotMatch(css, /font-size:\d|#[0-9a-f]{3,8}\b/i, 'sizes and colours from the tokens');
});

test('the rows of 날씨와 시간 and of the wind start their control on one line: one name column, said once', () => {
  const css = sheet();
  assert.ok(css.includes(LENT + '{--settings-name:84px}'));
  assert.equal(css.split('--settings-name:').length - 1, 1, 'and nowhere again');
  const columns = 'grid-template-columns:var(--settings-name) minmax(0,1fr)';
  const look = rule(css, LENT + ' .scene-row{');
  assert.ok(look.includes(columns) && look.includes('gap:var(--adt-space-1) var(--adt-space-3)'), 'the rows of the look');
  assert.ok(rule(css, '.wind-setting{').includes('grid-template-columns:var(--settings-name,max-content) minmax(0,1fr)'), 'the wind');
  // Eight weathers do not fit one line beside a name: two lines of four.
  assert.ok(rule(css, LENT + ' .scene-row[data-scene-row="weather"] .scene-choices{').includes('grid-template-columns:repeat(4,minmax(0,1fr))'));
  // What falls and how high the cloud hangs: a slider that ends in its value, in a cell of one width.
  assert.ok(rule(css, LENT + ' .scene-row--number{').includes(columns + ' 68px'));
  for (const opening of [LENT + ' .scene-row{', LENT + ' .scene-row .scene-choices button{', '.wind-setting{'])
    assert.ok(rule(css, opening).includes('font-size:var(--adt-text-body)'), opening);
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
test('every control in a row is 36 px: a track of choices, a select, a field', () => {
  const css = sheet(), choice = 'min-height:calc(var(--adt-control-m) - 6px)', full = 'height:var(--adt-control-m)';
  assert.ok(rule(css, LENT + ' .scene-row .scene-choices button{').includes(choice), 'a track: 30 px buttons in 2 px padding and a 1 px border');
  assert.ok(rule(css, '.wind-setting>.adt-seg>button{').includes(choice));
  assert.ok(rule(css, '.wind-setting__line>select{').includes(full));
  assert.ok(rule(css, '.wind-setting__number{').includes(full), 'the typed wind values are fields');
  assert.doesNotMatch(css, /scene-choices button\{[^}]*min-height:var\(--adt-control-s\)/, 'no track at 34');
});

test('the window of the weather takes focus as a whole, without a ring on a chosen time of day', () => {
  const weather = read('platform/web/scene_look_settings.js');
  assert.match(weather, /dialog\.tabIndex=-1;dialog\.focus\?\.\(\{preventScroll:true\}\);/);
});

test('the flight room says its start line and its wind in short words, and no word is joined by a middle dot', () => {
  const studio = read('solutions/aam/flight_simulation/ui/drone_studio.js');
  assert.doesNotMatch(studio, /·/);
  assert.doesNotMatch(studio, /이륙하세요|조절하세요|이동합니다\./);
  assert.match(studio, /weatherDialog\(\{document: this\.document, control, home: this\.settings\.groups\.environment, language: this\.language\}\)/, 'no sentence under the window');
});

// 2026-12-30, the comparison of the two sides: in the dark theme the choice under the pointer was filled like the chosen one.
test('a choice under the pointer gets a ring, never a fill; only the chosen one is filled', () => {
  assert.doesNotMatch(rule(read('platform/web/design_system/base.css'), '.adt-seg button:hover:where(:not(:disabled)){'), /background/, 'the shared choice changes only its word');
  for (const [css, selector] of [[sheet(), '\n.scene-choices button'],
    [sheet(), LENT + ' .scene-row .scene-choices button']]) {
    // The page's own button:hover fills, so that is taken back in words.
    assert.ok(rule(css, selector + ':hover:where(:not(:disabled)){').startsWith('background:transparent;box-shadow:inset 0 0 0 1px'), selector);
  }
  assert.ok(rule(sheet(), LENT + ' .scene-row .scene-choices button[aria-checked=true]{').startsWith('background:var(--adt-color-thumb)'));
});

test('a switch looks one way, whichever list it stands in', () => {
  // The rows of the settings, of 시각화 on the map and of a flight room are one rule; the switch of the design system wears the same track.
  const tools = read('solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.css');
  assert.ok(rule(tools, '.map-background-toggle i, .uam-display-row i {').includes('background:var(--adt-color-border-strong)'));
  assert.ok(rule(read('platform/web/design_system/base.css'), '.adt-switch i{').includes('background:var(--adt-color-border-strong)'));
  assert.equal(rule(tools, '.map-background-toggle[aria-pressed=true] i, .uam-display-row[aria-checked=true] i {'), 'background:var(--adt-color-accent)');
  assert.doesNotMatch(read('platform/web/styles.css'), /\.uam-display-row/, 'no second look for the same row');
});
