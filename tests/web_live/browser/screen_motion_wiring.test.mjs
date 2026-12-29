import {browserResourceFile} from './web_resource_paths.mjs';
// What the page itself has to carry for the screen motion choice: a place for the row,
// the install before the application, and a loading bar that is never perfectly still.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');

test('the page puts the choice in force before the application is asked for',()=>{
  const html=read('index.html');
  assert.match(read('view_settings_window.js'),/page\.motion=motionSetting\(\{document,motion:installMotion\(\{window,document\}\)\}\);/,'every page has the row');
  const scripts=[...html.matchAll(/<script\b([^>]*)>/g)].map(match=>match[1]);
  const motion=scripts.findIndex(attributes=>/src="\/static\/design_system\/motion_entry\.js"/.test(attributes));
  const application=scripts.findIndex(attributes=>/id="app-bootstrap"/.test(attributes));
  assert.ok(motion>=0&&application>motion,'written ahead of the application\'s script');
  // Module scripts run in the order they are written unless one is marked async.
  for(const index of [motion,application]){
    assert.match(scripts[index],/type="module"/);assert.doesNotMatch(scripts[index],/\basync\b/);
  }
  const boot=html.match(/<script type="module" id="app-bootstrap">([\s\S]*?)<\/script>/)[1];
  assert.equal(boot.indexOf('import('),boot.indexOf('import(entry)'),'the application is still the first thing its own script asks for');
  const entry=read('design_system/motion_entry.js');
  assert.match(entry,/import \{installScreenMotion\} from '\.\/motion_setting\.js';/);
  assert.match(entry,/^installScreenMotion\(document\);$/m);
  assert.doesNotMatch(entry,/\bawait\b/,'nothing in it waits: the next script runs only once it has');
});

test('the loading bar never stands perfectly still',()=>{
  const css=read('domains/uam/integrated_operations/workspace_tools.css');
  const reduced=css.match(/@media\(prefers-reduced-motion:reduce\)\s*\{\.operations-loading-bar::after\s*\{([^}]*)\}/);
  assert.ok(reduced,'the reduced rule for the loading bar');
  assert.match(reduced[1],/animation:operations-loading-breathe/,'still, but breathing');
  assert.doesNotMatch(reduced[1],/animation:none/);
  assert.match(css,/@keyframes operations-loading-breathe\s*\{from\{opacity:[^}]+\}\s*to\{opacity:1\}\}/,'without moving: only its opacity');
});
