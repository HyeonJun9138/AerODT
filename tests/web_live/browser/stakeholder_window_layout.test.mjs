import {browserResourceFile} from './web_resource_paths.mjs';
// The vertiport and pilot consoles are a strip along the bottom of the map,
// and their body is a fixed 390px with a viewport cap. Put in a workspace
// window they kept that 390px however tall the window was and left the rest of
// it empty, so the window now gives its height to the body.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = name => readFileSync(browserResourceFile('/static/'+name), 'utf8');
const workspace = read('window_workspace.css');
const stakeholder = read('stakeholder_workspace.css');
const vertiport = read('vertiport_panel.css');
const index = read('index.html');

// The declarations of a rule, by its selector, in one stylesheet.
function declarations(css, selector) {
  const at = css.indexOf(selector);
  assert.notEqual(at, -1, 'no rule for ' + selector);
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}
// (ids, classes+attributes+pseudo-classes, elements), as the cascade counts it.
function specificity(selector) {
  const parts = selector.trim().split(/[\s>+~]+/).filter(Boolean);
  let ids = 0, classes = 0, elements = 0;
  for (const part of parts) {
    ids += (part.match(/#[\w-]+/g) ?? []).length;
    classes += (part.match(/\.[\w-]+/g) ?? []).length + (part.match(/\[[^\]]+\]/g) ?? []).length + (part.match(/:(?!:)[\w-]+/g) ?? []).length;
    elements += (part.replace(/[#.[:][^\s]*/g, '').match(/^[a-z]+/i) ?? []).length;
  }
  return [ids, classes, elements];
}
const beats = (a, b) => {
  const x = specificity(a), y = specificity(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

test('a managed vertiport or pilot console spreads the window height down to its body', () => {
  for (const console of ['vp-console', 'pilot-console']) {
    const shell = declarations(workspace, '.ww-content>.' + console + '.ww-managed');
    assert.match(shell, /display:flex/);
    assert.match(shell, /flex-direction:column/);
    assert.match(shell, /overflow:hidden/, 'the body scrolls, not the window');
    assert.match(declarations(workspace, '.ww-content>.' + console + '.ww-managed>.stakeholder-console-header'), /flex:none/);
    const body = declarations(workspace, '.ww-content>.' + console + '.stakeholder-console.ww-managed>.' + console + '-body');
    for (const property of ['flex:1', 'height:auto', 'min-height:0', 'max-height:none', 'overflow:auto']) {
      assert.ok(body.includes(property), console + ' body: ' + property);
    }
  }
});

test('the window rule outranks every fixed height the standing console gives the same body', () => {
  const managed = {
    'vp-console': '.ww-content>.vp-console.stakeholder-console.ww-managed>.vp-console-body',
    'pilot-console': '.ww-content>.pilot-console.stakeholder-console.ww-managed>.pilot-console-body',
  };
  // Every selector in the panel stylesheets that sets a height on one of these
  // bodies. If a new one is written, it has to be beaten here too.
  const sized = [];
  for (const css of [stakeholder, vertiport]) {
    for (const rule of css.split('}')) {
      const open = rule.lastIndexOf('{');
      if (open === -1) continue;
      const selector = rule.slice(rule.lastIndexOf('\n', open) + 1, open).trim().replace(/^[^{]*\{/, '').trim();
      const body = rule.slice(open + 1);
      if (!/(^|[^-])height:/.test(body)) continue;
      for (const one of selector.split(',')) {
        // The embedded role surface is never a managed floating window.
        if (/\.(vp|pilot)-console-body/.test(one) && !one.includes('[data-embedded=true]')) sized.push(one.trim());
      }
    }
  }
  assert.ok(sized.length >= 3, 'found the sized rules: ' + JSON.stringify(sized));
  for (const selector of sized) {
    const key = selector.includes('vp-console-body') ? 'vp-console' : 'pilot-console';
    assert.ok(beats(managed[key], selector),
      `${managed[key]} (${specificity(managed[key])}) must outrank ${selector} (${specificity(selector)})`);
  }
});

test('an embedded role fills its workspace instead of taking the floating position', () => {
  assert.match(stakeholder, /\.stakeholder-role-content>\.stakeholder-console\[data-embedded=true\][^{]*\{[^}]*position:relative/);
  assert.match(stakeholder, /\.stakeholder-role-content>\.ops-console\[data-embedded=true\][^{]*\{[^}]*height:100%/);
  assert.match(stakeholder, /\.stakeholder-role-content>\.vp-console\.stakeholder-console\[data-embedded=true\]>\.vp-console-body\{[^}]*height:auto/);
});

test('the window stylesheet is read after the panel ones, so a tie still falls its way', () => {
  const links = [...index.matchAll(/href="\/static\/([^"?]+)/g)].map(m => m[1]);
  assert.ok(links.indexOf('styles.css') >= 0 && links.indexOf('window_workspace.css') > links.indexOf('styles.css'),
    'styles.css (which imports the panel sheets) comes first: ' + JSON.stringify(links.slice(0, 13)));
  assert.match(read('styles.css'), /@import url\("\.\/stakeholder_workspace\.css/);
  assert.match(read('styles.css'), /@import url\("\.\/vertiport_panel\.css/);
});
