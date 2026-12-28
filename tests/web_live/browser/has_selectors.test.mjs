// A rule that goes on after :has() (`.a:has(.b) .c`) puts what its last part is called into one list for the whole
// document, shadow roots included. When the answer of any :has() may have changed (an element shown, hidden, added,
// emptied), the browser looks that list up below the element concerned, usually the body. One rule whose last part has
// no name (`> :empty`, `> *`, `> :not(.x)`) turns the list into "everything": 814 elements restyled for one line of the
// credits, in the middle of a turn of the map (invalidation trace, 2026-12-28).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = new URL('../../../', import.meta.url);
const sheets = ['platform/web/', 'solutions/', 'visualization/web/'].flatMap(folder =>
  readdirSync(new URL(folder, root), {recursive: true}).filter(name => String(name).endsWith('.css'))
    .map(name => folder + String(name).replaceAll('\\', '/')));

// Text cut at `marks` outside brackets and quotes.
function cut(text, marks) {
  const parts = [];
  let depth = 0, quote = null, part = '';
  for (const c of text) {
    if (quote) {if (c === quote) quote = null; part += c; continue;}
    if (c === '"' || c === "'") quote = c;
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (!depth && marks.includes(c)) {parts.push(part.trim()); part = '';} else part += c;
  }
  return [...parts, part.trim()].filter(Boolean);
}
const compounds = selector => cut(selector, ' >~+\n\t');
// The names a browser can find an element by in one compound. An :is() counts when each of its choices has one;
// what stands in :not() or :has() names other elements.
function names(compound) {
  const found = [];
  for (let rest = compound; rest;) {
    const call = /^::?[-\w]+\(/.exec(rest);
    if (call) {
      let end = call[0].length, depth = 1;
      while (depth && end < rest.length) {depth += (rest[end] === '(') - (rest[end] === ')'); end++;}
      if (/^:(is|where)\(/.test(rest)) {
        const choices = cut(rest.slice(call[0].length, end - 1), ',').map(choice => names(compounds(choice).at(-1)));
        if (choices.every(choice => choice.length)) found.push(...choices.flat());
      }
      rest = rest.slice(end);
      continue;
    }
    const plain = /^(?:::?[-\w]+|\*|&)/.exec(rest), name = !plain && /^(?:\[[^\]]*\]|[.#]?(?:[-\w]|\\.)+)/.exec(rest);
    if (name) found.push(name[0]);
    rest = rest.slice((plain ?? name)?.[0].length || 1);
  }
  return found;
}
function unnamed(css) {
  const bad = [];
  for (const [, head] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
    if (head.trim().startsWith('@') || !head.includes(':has(')) continue;
    for (const selector of cut(head, ',')) {
      const parts = compounds(selector);
      if (parts.slice(0, -1).some(part => part.includes(':has(')) && !names(parts.at(-1)).length) bad.push(selector);
    }
  }
  return bad;
}

test('the reader of rules knows a last part without a name', () => {
  assert.deepEqual(unnamed('.a:has(.b)>:empty{x:y}'), ['.a:has(.b)>:empty']);
  assert.deepEqual(unnamed('.k{c:d}.a:has(.b) > :not(.b),.a:has(.b) *{x:y}'), ['.a:has(.b) > :not(.b)', '.a:has(.b) *']);
  assert.deepEqual(unnamed('@media(min-width:1px){.a:has(.b)~:is(.c,:empty){x:y}}'), ['.a:has(.b)~:is(.c,:empty)']);
  assert.deepEqual(unnamed('.a:has(.b){x:y}.a:has(.b) .c:empty,.a:has(> .b) span,.a:has(.b)>:is(.c,[hidden]){x:y}'), []);
  assert.deepEqual(unnamed('/* .a:has(.b) * {} */.a>:empty{x:y}'), [], 'without :has() before it, a rule is asked of its own kind of change only');
});

test('no rule makes a change anywhere on the page restyle all of it', () => {
  assert.ok(sheets.length > 60, 'every sheet of the page and its solutions is read');
  const bad = sheets.flatMap(sheet => unnamed(readFileSync(fileURLToPath(new URL(sheet, root)), 'utf8')).map(selector => `${sheet}: ${selector}`));
  assert.deepEqual(bad, [], 'end the rule in a class, an id, a tag or an attribute');
});
