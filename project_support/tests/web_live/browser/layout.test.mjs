import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const web = new URL('../../../../user_application/web/', import.meta.url);
const html = readFileSync(new URL('index.html', web), 'utf8');
const css = readFileSync(new URL('styles.css', web), 'utf8');
const app = readFileSync(new URL('app.js', web), 'utf8');
const rule = selector => css.match(new RegExp(`(?:^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]+)\\}`))?.[1] ?? '';
function element(id) {
  const start = html.search(new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"`));
  if (start < 0) return '';
  const tag = html.slice(start).match(/^<([a-z]+)/)[1];
  const token = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
  token.lastIndex = start;
  let depth = 0, found;
  while ((found = token.exec(html))) {
    depth += found[0][1] === '/' ? -1 : 1;
    if (depth === 0) return html.slice(start, found.index + found[0].length);
  }
  return html.slice(start);
}

test('a vertical work-area rail sits at the far left with labelled icon buttons', () => {
  const rail = element('rail');
  assert.ok(rail, 'the rail exists');
  assert.match(rail, /aria-label="[^"]+"/);
  for (const [id, label] of [['mode-live', 'Live Twinning'], ['mode-simulation', 'Simulation']]) {
    const button = rail.match(new RegExp(`<button\\b[^>]*\\bid="${id}"[\\s\\S]*?</button>`))?.[0];
    assert.ok(button, `${id} button exists`);
    assert.match(button, /<svg[\s\S]*<\/svg>/, `${id} carries an inline icon`);
    assert.ok(button.includes(label), `${id} carries its readable label`);
  }
  assert.match(element('mode-live'), /aria-current="page"/, 'Live Twinning is the current view');
  const simulation = element('mode-simulation');
  assert.doesNotMatch(simulation, /aria-disabled/, 'the button does act: it opens its panel');
  assert.doesNotMatch(simulation, /data-state="preparing"/, 'the working simulation is available from the rail');
  assert.match(app, /\$\('mode-'\+id\)\.onclick=\(\)=>toggleWorkTool\(id\)/, 'clicking a rail button opens its work tool');
  assert.match(rule('.rail-button[aria-expanded=true]'), /opacity:1/, 'the open section is never dimmed');
  assert.match(rule('.rail-button[aria-expanded=true]'), /background:/);
  assert.doesNotMatch(rule('.rail-button[data-state=preparing]'), /opacity/, 'preparing dims its icon, not the whole button');
  assert.equal(rule('.rail-button[aria-current=page]'), '', 'no extra marker competes with the open section');
  assert.doesNotMatch(css, /\.rail-button[^{]*\{[^}]*box-shadow:inset/, 'the rail carries no edge accent');
  const settings = element('settings');
  assert.match(settings, /<svg[\s\S]*<\/svg>/);
  assert.match(settings, /aria-expanded="false"/);
  assert.ok(rail.indexOf('id="settings"') > rail.indexOf('id="mode-simulation"'), 'settings sits at the end of the rail');
  assert.doesNotMatch(html, /앱 설치/);
  assert.match(rule('#rail'), /position:fixed/);
  assert.match(rule('#rail'), /left:0/);
  assert.match(rule('#rail'), /width:var\(--rail-width\)/);
  assert.match(rule('#rail'), /border-radius:0(?:;|$)/, 'the rail meets the window edges square');
  assert.match(css, /--rail-width:\d+px/);
});

test('the target chips are a rounded bar at the top left, not a bottom corner block', () => {
  const layers = element('layers');
  assert.ok(layers);
  for (const [id, label] of [['layer-aircraft', '항공기'], ['layer-satellite', '위성'], ['layer-uam', 'UAM']]) {
    const chip = layers.match(new RegExp(`<button\\b[^>]*\\bid="${id}"[\\s\\S]*?</button>`))?.[0];
    assert.ok(chip, `${id} chip exists`);
    assert.match(chip, /<svg[\s\S]*<\/svg>/);
    assert.ok(chip.includes(label));
  }
  assert.equal(element('summary'), '', 'the old bottom-right counter block is gone');
  assert.doesNotMatch(layers, /<b\b|id="(?:satellites|aircraft|uam)"/, 'chips show icons and names, without counts');
  assert.doesNotMatch(app, /\$\('(?:satellites|aircraft|uam)'\)/, 'removed count elements are not accessed');
  assert.match(rule('#layers'), /top:var\(--edge\)/);
  assert.match(rule('#layers'), /left:calc\(var\(--left-offset\)/, 'the offset is the rail width until a panel widens it');
  assert.match(rule('.chip'), /border-radius:\d+px/);
});

test('the two bars along the top are the same shape and sit on the same line', () => {
  const layers = rule('#layers'), clock = rule('#clock');
  const radius = text => text.match(/border-radius:([^;]+)/)?.[1];
  assert.ok(radius(layers), 'the chip bar states its curve');
  assert.equal(radius(clock), radius(layers), 'and the clock carries the same one, not the panel curve');
  const height = text => text.match(/min-height:([^;]+)/)?.[1];
  assert.ok(height(clock), 'the clock states a height');
  assert.equal(height(clock), height(layers), 'the same one the chips have, so the two read as one line');
  assert.match(clock, /top:var\(--edge\)/, 'and the same distance from the top');
  assert.match(layers, /top:var\(--edge\)/);
  // A block with padding leaves its text a pixel low; centring puts it on the line.
  assert.match(clock, /display:flex/);
  assert.match(clock, /align-items:center/);
});

test('camera hints sit left of the pointer and do not duplicate native tooltips',()=>{
  for(const id of ['north','top','scene-mode','zoom-in','zoom-out','reset']){
    assert.match(element(id),/aria-label="[^"]+"/);
    assert.doesNotMatch(element(id),/\btitle=/);
  }
  const hint=rule('#camera button[aria-label]::after');
  assert.match(hint,/content:attr\(aria-label\)/);
  assert.match(hint,/right:calc\(100% \+ 14px\)/);
  assert.match(hint,/pointer-events:none/);
  assert.match(css,/:is\(:hover,:focus-visible\)::after/);
  assert.doesNotMatch(app,/\$\('scene-mode'\)\.title=/);
});

test('a display toggle in the settings panel shows whether it is on', () => {
  // The buttons are moved out of the camera rail into the settings panel, so
  // the rail's pressed styling no longer reaches them.
  const on = rule('.setting-row button[aria-pressed=true]');
  const off = rule('.setting-row button[aria-pressed=false]');
  assert.ok(on, 'an on state is styled');
  assert.ok(off, 'and an off state is styled');
  assert.notEqual(on, off, 'the two states do not look the same');
  assert.match(on + off, /background|color|opacity/);
});

test('the UAM chip opens individual display settings without showing a count', () => {
  const chip = element('layer-uam');
  assert.doesNotMatch(chip, /aria-disabled/);
  assert.match(chip, /aria-expanded="false"/);
  assert.doesNotMatch(chip, /id="uam"/);
  assert.match(app, /setUamDisplay/, 'the menu drives separate UAM layers');
  assert.match(app, /savedVertiportCount=records.length/, 'library summary keeps its count independently of the chip');
  assert.doesNotMatch(app, /globe\.setLayerVisible\('uam'/, 'no live feed layer is toggled for UAM');
});

test('credits and the maker mark are a small bottom-right overlay on the shared glass', () => {
  assert.equal(element('program-footer'), '', 'the full-width footer bar is gone');
  assert.doesNotMatch(css, /#program-footer/);
  const attribution = element('attribution');
  assert.ok(attribution);
  assert.match(attribution, /id="map-credits"/);
  assert.match(attribution, /id="preview-credits"[^>]*hidden/);
  assert.match(attribution, /branding\/aerodt\.png/);
  assert.match(attribution, /KADA/);
  // The credits sit on a plate so they read over bright imagery, and it is the
  // same grey glass as every other overlay rather than a colour of their own.
  assert.match(attribution, /class="glass"/, 'the credits wear the shared surface');
  const style = rule('#attribution');
  assert.match(style, /position:fixed/);
  assert.match(style, /right:var\(--edge\)/);
  assert.match(style, /bottom:/);
  assert.doesNotMatch(style, /background:/, 'no surface of its own');
  // The provider link wrapped onto a second line, which made the plate two rows tall.
  assert.match(rule('#map-credits .cesium-credit-expand-link'), /white-space:nowrap/, 'the attribution link keeps to one line');
});

test('the map fills the window and nothing reserves a footer strip', () => {
  assert.match(rule('#globe'), /inset:0(?:;|$)/);
  assert.doesNotMatch(css, /--footer-height/);
  assert.doesNotMatch(css, /var\(--footer-height\)/);
  assert.doesNotMatch(html, /footer/i);
});

test('map credits stay attributed but compact', () => {
  assert.match(rule('#map-credits'), /font-size:9px/);
  assert.match(css, /#map-credits \.cesium-credit-logoContainer img\{[^}]*width:\d\dpx/);
  const text = css.match(/#map-credits \.cesium-credit-textContainer\{([^}]+)\}/)?.[1] ?? '';
  assert.doesNotMatch(text, /display:none/, 'provider attribution stays on screen, only smaller');
  assert.match(text, /text-overflow:ellipsis/);
  assert.match(css, /#map-credits \.cesium-credit-expand-link/, 'the full attribution stays one click away');
});

test('panels anchored to the left clear the rail', () => {
  assert.match(css, /--left-offset:var\(--rail-width\)/, 'the shell offset starts at the rail width');
  assert.match(css, /#selection\{[^}]*left:calc\(var\(--left-offset\)/);
  const inspection=readFileSync(new URL('selection_panel.css',web),'utf8');
  assert.match(css, /@import url\("\.\/selection_panel\.css(?:\?[^"]+)?"\)/);
  assert.match(inspection, /#selection\[aria-label\]\{[^}]*translateX\(calc\(-100% - var\(--left-offset\)/);
});

test('the rail, chips and settings share the one translucent surface', () => {
  for (const selector of ['#rail', '#layers', '#settings-panel']) {
    assert.match(html, new RegExp(`id="${selector.slice(1)}"[^>]*class="[^"]*glass`), `${selector} uses the shared glass class`);
  }
  assert.match(rule('.glass'), /background:var\(--panel-glass\)/);
  assert.doesNotMatch(rule('#rail'), /background:#|background:rgb/, 'no separate surface colour for the rail');
});

test('settings opens a panel that holds the display toggles instead of a second copy', () => {
  const panel = element('settings-panel');
  assert.ok(panel);
  assert.match(panel, /hidden/);
  assert.match(app, /\$\('settings'\)\.onclick/);
  assert.match(app, /settings-panel/);
  // The existing toggle elements are moved, so their wiring and state stay single-sourced.
  assert.match(html, /id="display-settings"\s*>\s*<section id="map-visibility"/);
  assert.match(app, /baseLayers:\$\('map-visibility'\)/);
  for (const id of ['sunlight', 'buildings', 'terrain', 'place-names']) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} still exists once in the markup`);
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} is not duplicated`);
  }
});

test('choosing a view that is not built yet says so instead of switching silently', () => {
  assert.match(app, /mode-simulation/);
  assert.match(app, /준비/, 'the unavailable view reports itself');
});

// The map workspaces beside the sidebar (DESIGN.md "바깥과 안", "출처"): no credit plate on the scene, the camera tools in
// the map's bottom right corner, and in 시야 집중 (no sidebar) one small 출처 line instead of the old plate.
test('beside the sidebar the credits leave the map, the camera tools take the corner, and 시야 집중 keeps one small 출처 line', () => {
  const onMap = 'body\\[data-app-sidebar\\]\\[data-app-surface="map"\\]:not\\(\\[data-focus\\]\\):has\\(\\.app-sidebar__credit:not\\(\\[hidden\\]\\)\\)';
  assert.match(css, new RegExp(`${onMap} #attribution\\{display:none\\}`), 'the plate leaves the scene while the sidebar holds the credits');
  assert.match(css, new RegExp(`${onMap} #camera\\{right:var\\(--edge\\);bottom:var\\(--edge\\)\\}`),
    'the camera tools keep the bottom right corner');
  // They do not follow an open work window (2026-12-09): no #camera rule reads --right-offset, so the window covers them.
  assert.doesNotMatch(css, /#camera\{[^}]*--right-offset/, 'the camera tools never step aside for the work window');
  const zen = css.match(/body\[data-app-sidebar\]\[data-app-surface="map"\]\[data-focus\] #attribution\.glass\{([^}]+)\}/)?.[1] ?? '';
  assert.match(zen, /right:var\(--adt-space-3\);bottom:var\(--adt-space-3\)/, '시야 집중: a line in the corner');
  assert.match(zen, /min-height:var\(--adt-control-s\)/);
  assert.match(zen, /opacity:1/, 'legible, not a half-faded plate');
  assert.match(zen, /font-size:var\(--adt-text-meta\)/, 'nothing under 11 px');
  // A quiet line, no plate under it: no surface, no border, no blur, no shadow.
  assert.match(zen, /border-color:transparent;[^}]*background:transparent;box-shadow:none;\s*-webkit-backdrop-filter:none;backdrop-filter:none/);
  // The maker's mark is not on the scene: it is the last line of the list (DESIGN.md 출처).
  assert.match(element('attribution'), /<span class="maker"[^>]*>(?:(?!<\/div>)[\s\S])*<\/span><\/span><\/div><\/details>/, 'no maker mark on the scene');
  assert.match(css, /\[data-focus\] #attribution \.attribution-details>summary\{font-size:var\(--adt-text-meta\)/);
  // Cesium ion's logo stands beside 출처, small. The line is on the imagery, so like the map's labels it is light on a
  // dark halo in the light theme too; only the list, on a light panel, turns Cesium's white logo grey.
  assert.match(css, /\[data-focus\] #attribution \.attribution-ion\{height:14px/);
  assert.match(css, /:root\[data-theme="light"\] body\[data-app-sidebar\]\[data-app-surface="map"\]\[data-focus\] #attribution \.attribution-details>summary\{color:var\(--adt-color-surface-overlay-solid\);\s*filter:drop-shadow\(0 0 1px var\(--adt-color-text-1\)\)/);
  assert.doesNotMatch(css, /\[data-theme="light"\][^{}]*\.attribution-ion[^{}]*\{[^}]*filter/, 'the line keeps Cesium\'s logo as it is');
  assert.match(css, /\[data-focus\] #attribution \.attribution-popover :is\(#map-credits,\.cesium-widget-credits,\.cesium-credit-textContainer\)\{font-size:var\(--adt-text-small\)/,
    'the list it opens reads at 12 px');
});

test('floating windows on the map workspaces wear the frame panel: 40 px head, 13 px name, panel corners, nothing under 11 px', () => {
  const windows = readFileSync(new URL('window_workspace.css', web), 'utf8');
  const scoped = selector => windows.match(new RegExp(`body\\[data-app-sidebar\\] ${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]+)\\}`))?.[1] ?? '';
  assert.match(scoped('.ww-shell'), /border-radius:var\(--adt-radius-panel\);\s*background:var\(--adt-color-surface-float\);box-shadow:var\(--adt-shadow-overlay\)/);
  assert.match(scoped('.ww-titlebar'), /height:40px;flex:0 0 40px/);
  assert.match(scoped('.ww-title'), /font-size:var\(--adt-text-body\);font-weight:var\(--adt-weight-semibold\)/);
  assert.match(scoped('.ww-label'), /font-size:var\(--adt-text-meta\)/);
  assert.match(scoped('.ww-choices button'), /font-size:var\(--adt-text-meta\)/);
  assert.match(windows, /body\[data-app-sidebar\] \.ww-shell\[data-window-kind="risk"\]:not\(\[data-snap\^="bottom-"\]\) :is\(\.risk-identity,\.risk-controls label,\.risk-stats,\.risk-status,\.risk-detail\)\{font-size:var\(--adt-text-meta\)\}/);
  // Pages without the sidebar keep their windows as they were.
  assert.match(windows, /^\.ww-shell\{position:fixed;/m);
});
