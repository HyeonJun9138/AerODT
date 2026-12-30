import {browserResourceFile} from './web_resource_paths.mjs';
// How the page uses the domain loading (shell/domain_loading.js): a card of home becomes the loading screen, and the
// page prepares each solution from the same loaders its studios are made from. The card itself is home.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const web=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');

test('the page prepares each solution from the same page loaders the studios are made from',()=>{
  const app=web('app.js');
  assert.match(app,/const pageModules=\{/);
  assert.doesNotMatch(app.slice(app.indexOf('new StudioShell(')),/host=>import\((?!'\.\/shell\/research_page)/,'every studio is made from its loader');
  const loading=app.slice(app.indexOf('const standPlace='),app.indexOf('new Home({'));
  assert.match(loading,/await studio\.firstView;/,'the first model is part of the same wait');
  assert.match(app,/homeTransitions\.keep\(\)/,'an arrival after a reload is taken over, not drawn twice');
  assert.match(app,/since:homeTransitions\.since/,'timed from the press on the page before');
});

test('the first script carries the press time over the reload',()=>{
  assert.match(web('index.html'),/stage\.setAttribute\('data-arrival-at',String\(Math\.round\(note\.at\)\)\)/);
});
