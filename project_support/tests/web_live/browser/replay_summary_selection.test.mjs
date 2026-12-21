import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('single replay selection closes old details silently and opens only the summary',()=>{
  const source=readFileSync(new URL('../../../../user_application/web/app.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const callback=source.match(/onDetails:(\(entity,state,\{reopen=false\}=\{\}\)=>\{[\s\S]*?)\n    \},\n    onSnapshot:/)[1]+'\n}';
  const shown=[],summaries=[],closed=[];
  const entity={entity_id:'replay:one'};
  const selectionWindows={windows:new Map([['old',{close:options=>closed.push(options)}]]),open:()=>assert.fail('must not auto-open a window')};
  const handler=new Function('selectionPanel','aircraftDashboard','selectionWindows','aircraftCamera','followMission','replayPresentation',`let detailDrawerOpen=true;return ${callback}`)(
    {show:e=>shown.push(e),text:()=>{},setTrajectory:()=>{}},
    {show:e=>summaries.push(e)},selectionWindows,null,()=>{},{});
  handler(entity,{sample:{time_s:0}},{reopen:true});
  assert.deepEqual(shown,[null]);assert.deepEqual(summaries,[entity]);
  assert.deepEqual(closed,[{notify:false}]);
  handler(entity,{sample:{time_s:1}});
  assert.deepEqual(shown,[null],'telemetry must not reopen the left drawer');
  assert.equal(summaries.length,2);
});

test('focus mode preserves cockpit instruments and the controls popup anchors above the entire summary',()=>{
  const web=new URL('../../../../user_application/web/',import.meta.url);
  const styles=readFileSync(new URL('styles.css',web),'utf8');
  const rule=styles.match(/body\[data-focus\]>[^\n]+/)[0];
  assert.ok(rule.includes(':not(.cockpit-instruments)'));
  assert.ok(rule.includes('display:none!important'));
  const dock=readFileSync(new URL('aircraft_dashboard.css',web),'utf8');
  assert.match(dock,/grid-area:actions;position:static/);
  assert.match(dock,/\.adb-surface\{position:relative\}/);
  assert.match(dock,/\.ww-shelf\{bottom:0;/);
  assert.doesNotMatch(dock,/\.ww-shelf\{bottom:calc\(var\(--aircraft-dashboard-height/);
});

test('side docks stay on the bottom independently of summary height',()=>{
 const css=readFileSync(new URL('../../../../user_application/web/aircraft_dashboard.css',import.meta.url),'utf8');
 assert.doesNotMatch(css,/#attribution\{bottom:calc\(var\(--aircraft-dashboard-height/);
 assert.match(css,/#attribution\{bottom:0;right:8px/);
 assert.match(css,/#camera\{right:8px;bottom:56px/);
 assert.match(css,/@media\(min-width:1601px\)/);
 assert.match(css,/right:320px/);
});

test('bottom chrome shares one opaque colour and all provider credits live in the disclosure',()=>{
 const web=new URL('../../../../user_application/web/',import.meta.url);
 const html=readFileSync(new URL('index.html',web),'utf8');
 const css=readFileSync(new URL('styles.css',web),'utf8');
 const dock=readFileSync(new URL('aircraft_dashboard.css',web),'utf8');
 // One Korean word beside Cesium ion's logo, which its terms keep in sight (DESIGN.md 출처); the list opens from it.
 assert.match(html,/<details class="attribution-details"><summary><img class="attribution-ion" src="[^"]+\/Assets\/Images\/ion-credit\.png" alt="Cesium ion"[^>]*><span>출처<\/span><\/summary><div class="attribution-popover"><div id="map-credits"/);
 assert.doesNotMatch(html,/Data attribution/,'no English word for it');
 // The logo is the one the engine the page loads ships, so a newer engine asks for this line too.
 const engine=readFileSync(new URL('startup_resources.js',web),'utf8').match(/baseUrl='([^']+)'/)?.[1];
 assert.ok(engine&&html.includes(`<img class="attribution-ion" src="${engine}Assets/Images/ion-credit.png"`),engine);
 // The city boundaries' sources are UAM's alone (app.js hides another domain's [data-domain-only]); the maker's mark is
 // the list's last line, not on the scene.
 assert.match(html,/<div id="map-credits"[^>]*><\/div><p data-domain-only="uam">시군 경계:/);
 assert.match(html,/<span class="maker" title="Developed by KADA">(?:(?!<\/div>)[\s\S])*<\/span><\/span><\/div><\/details>/);
 // One opaque colour, the solid counterpart of the glass the panels along the
 // top render with, rather than a navy of its own.
 assert.match(css,/--chrome-surface:var\(--adt-color-surface-overlay-solid\)/,'the solid counterpart of the token glass, in both themes');
 assert.doesNotMatch(css,/--chrome-surface:#344b58/);
 assert.match(css,/#attribution,#camera\{background:var\(--chrome-surface\)/);
 assert.match(css,/#attribution\{flex-wrap:nowrap/);
 assert.doesNotMatch(dock,/#attribution[^\n]*flex-wrap:wrap/);
 assert.doesNotMatch(dock,/#attribution \.maker span\{display:none/);
});
