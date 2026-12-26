import {readFileSync} from 'node:fs';
import test from 'node:test';import assert from 'node:assert/strict';

test('both replay consoles stay on the map, not in a floating window',()=>{
 // SettingsWindows hides the template it repeats, so repeating the single
 // flight console took the bar off the top of the map and reopened it as a
 // panel to drag around. The multi-flight console has always stayed put; this
 // one reads as the same control and belongs in the same place.
 const launchers=readFileSync(new URL('../../../platform/web/window_launchers.js',import.meta.url),'utf8');
 assert.doesNotMatch(launchers,/repeatFlightViews/,'the flight console is not repeated into a window');
 // Each transport owns a map edge. The recorded clock and the live one are separate.
 const flight=readFileSync(new URL('../../../platform/web/flight_control_bar.css',import.meta.url),'utf8');
 const scenario=readFileSync(new URL('../../../platform/web/scenario_control.css',import.meta.url),'utf8');
 const place=(css,selector)=>{
  const at=css.indexOf(selector+'{');
  assert.ok(at>=0,selector+' has no rule');
  const block=css.slice(at+selector.length+1,css.indexOf('}',at));
  const declared=new Map(block.split(';').map(part=>{
   const colon=part.indexOf(':');
   return colon<0?['','']:[part.slice(0,colon).trim(),part.slice(colon+1).trim()];
  }));
  return Object.fromEntries(['position','top','bottom','left','right','justify-content']
   .map(key=>[key,declared.get(key)]));
 };
 const one=place(flight,'.flight-console'),many=place(scenario,'.scenario-console');
 for(const key of ['position','left','right','justify-content'])assert.equal(one[key],many[key]);
 assert.equal(one.position,'fixed');
 assert.equal(one.bottom,'max(12px,env(safe-area-inset-bottom))');
 assert.equal(one.top,undefined);
 assert.equal(many.top,'calc(var(--edge) + var(--top-bar) + 6px)');
 assert.equal(one['justify-content'],'center');
});
