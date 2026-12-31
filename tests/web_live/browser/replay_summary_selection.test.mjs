import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('single replay selection closes old details silently and opens nothing',()=>{
  const source=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const callback=source.match(/onDetails:(\(entity,state,\{reopen=false\}=\{\}\)=>\{[\s\S]*?)\n    \},\n    onSnapshot:/)[1]+'\n}';
  const shown=[],closed=[];
  const entity={entity_id:'replay:one'};
  const selectionWindows={windows:new Map([['old',{close:options=>closed.push(options)}]]),open:()=>assert.fail('must not auto-open a window')};
  const handler=new Function('selectionPanel','selectionWindows','aircraftCamera','followMission','replayPresentation',`let detailDrawerOpen=true;return ${callback}`)(
    {show:e=>shown.push(e),text:()=>{},setTrajectory:()=>{}},
    selectionWindows,null,()=>{},{});
  handler(entity,{sample:{time_s:0}},{reopen:true});
  assert.deepEqual(shown,[null]);
  assert.deepEqual(closed,[{notify:false}]);
  handler(entity,{sample:{time_s:1}});
  assert.deepEqual(shown,[null],'telemetry must not reopen the left drawer');
});

test('bottom chrome shares one opaque colour and all provider credits live in the disclosure',()=>{
 const web=new URL('../../../platform/web/',import.meta.url);
 const html=readFileSync(new URL('index.html',web),'utf8');
 const css=readFileSync(new URL('styles.css',web),'utf8');
 // One Korean word beside Cesium ion's logo, which its terms keep in sight (DESIGN.md 출처); the list opens from it.
 assert.match(html,/<details class="attribution-details"><summary><img class="attribution-ion" src="[^"]+\/Assets\/Images\/ion-credit\.png" alt="Cesium ion"[^>]*><span>출처<\/span><\/summary><div class="attribution-popover"><div id="map-credits"/);
 assert.doesNotMatch(html,/Data attribution/,'no English word for it');
 // The logo is the one the engine the page loads ships, so a newer engine asks for this line too.
 const resources=readFileSync(new URL('startup_resources.js',web),'utf8');
 assert.match(resources,/baseUrl=engineRoot\(document\)/);
 assert.match(resources,/local==='\/static\/browser\/cesium-1\.143\.0\/'\?local:CESIUM_ASSETS/);
 const engine=resources.match(/const CESIUM_ASSETS='([^']+)'/)?.[1];
 assert.ok(engine&&html.includes(`<img class="attribution-ion" src="${engine}Assets/Images/ion-credit.png"`),engine);
 // The city boundaries' sources are UAM's alone (app.js hides another domain's [data-domain-only]); the maker's mark is
 // the list's last line, not on the scene.
 assert.match(html,/<div id="map-credits"[^>]*><\/div><p data-domain-only="uam">시군 경계:/);
 assert.match(html,/<span class="maker" title="Developed by KADA">(?:(?!<\/div>)[\s\S])*<\/span><\/span><\/div><\/details>/);
 // One opaque colour, the solid counterpart of the glass the panels along the
 // top render with, rather than a navy of its own.
 assert.match(css,/--chrome-surface:var\(--adt-color-surface-float\)/,'the surface of everything over the map, in both themes');
 assert.doesNotMatch(css,/--chrome-surface:#344b58/);
 assert.match(css,/#attribution,#camera\{background:var\(--chrome-surface\)/);
 assert.match(css,/#attribution\{flex-wrap:nowrap/);
});
