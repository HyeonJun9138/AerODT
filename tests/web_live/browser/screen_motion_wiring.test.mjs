import {browserResourceFile} from './web_resource_paths.mjs';
// What the page itself has to carry for the screen motion choice: a place for the row,
// the install before the application, and a loading bar that is never perfectly still.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');

test('the page puts the choice in force before the application is asked for',()=>{
  const html=read('index.html');
  assert.match(read('view_settings_window.js'),/installMotion\(\{window[^}]*document[^}]*\}\)/,'the settings window has the row on every page');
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
  const css=read('loading.css'),base=read('design_system/base.css');
  const reduced=css.slice(css.lastIndexOf('@media(prefers-reduced-motion:reduce)'));
  for(const bar of ['#loading-progress','.domain-arrival__progress','.operations-loading-bar']){
    const opacityOnly=reduced.split('animation:adt-loader-breathe')[0].split('{').at(-2);
    assert.ok(opacityOnly?.includes(bar)&&opacityOnly.includes('aria-valuenow')&&opacityOnly.includes('::after'),bar);
  }
  assert.match(reduced,/animation:adt-loader-breathe/,'still, but breathing');
  const known=css.match(/[^{}]*\[aria-valuenow\][^{}]*100[^{}]*::after\s*\{[^{}]*animation:adt-loader-breathe[^{}]*\}/)?.[0]??'';
  for(const key of ['#loading-progress','.operations-loading-bar','.domain-arrival__progress','.adt-loader__bar'])assert.ok(known.includes(key),key);
  assert.doesNotMatch(known,/width:|transform:|translate:/,'long steps keep their measured length');
  assert.match(base,/@keyframes adt-loader-breathe\{from\{opacity:[^}]+\}to\{opacity:1\}\}/,'without moving: only its opacity');
});
