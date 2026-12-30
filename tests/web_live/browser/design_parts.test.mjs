// The shared parts (platform/web/design_system/parts.js), the tip that tells why something is off, the words of a
// loading page and the pictures of the tools: what every page leans on.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL('../../../platform/web/' + path, import.meta.url), 'utf8');
const parts = await read('design_system/parts.js'), css = await read('design_system/parts.css'), tip = await read('shell/tooltip.js');
const body = name => { const at = parts.indexOf('export function ' + name + '('); return parts.slice(at, parts.indexOf('\n}', at)); };

test('a question that would lose work starts with the hand on 취소, any other on what it offers', () => {
  assert.match(body('ask'), /\(danger \? stay : go\)\.focus\(\)/);
});
test('a menu stays beside its button when rows unfold or disappear', () => {
  const menu = body('openMenu');
  assert.match(menu,/root.style.maxHeight = \(below .* : at.top - 14\)/);
  assert.match(menu,/root.style.bottom = below \? 'auto' : innerHeight - at.top \+ 6/);
  assert.match(menu,/root.style.top = below \? at.bottom \+ 6 \+ 'px' : 'auto'/);
});
test('a strip that is kept stays above the sheet of a phone', () => {
  assert.match(body('bottomStrip'), /keep\(on\).*data-strip/);
  assert.match(css, /\[data-panel="open"\]:not\(\[data-strip="kept"\]\)>\.adt-strip\{display:none\}/);
  assert.match(css, /\[data-strip="kept"\]>\.adt-panel\{bottom:var\(--adt-strip-room/);
});
test('what is switched off says why for two seconds when it is pressed', () => {
  assert.match(tip, /REASON_MS\s*=\s*2000/); assert.match(tip, /aria-disabled/);
});
test('a loading page says one word without dots, whoever writes it', async () => {
  const {loadingWord} = await import('../../../platform/web/loading.js');
  assert.equal(loadingWord('지형 불러오는 중…'), '지형 불러오는 중');
  assert.equal(loadingWord('Loading terrain...'), 'Loading terrain');
});
test('every tool of the bar has a picture of its own', async () => {
  const {iconSvg} = await import('../../../platform/web/shell/icons.js');
  const drawn = name => iconSvg(name);
  const names = ['eye', 'layers', 'camera', 'panel', 'sidebar', 'list', 'more', 'gear', 'sliders', 'focus', 'expand', 'contract', 'external', 'copy', 'edit', 'link', 'history', 'fleet', 'seat', 'shield', 'wind'];
  assert.equal(new Set(names.map(drawn)).size, names.length);
  for (const name of names) assert.notEqual(drawn(name), drawn('no-such-picture'), name);
});
