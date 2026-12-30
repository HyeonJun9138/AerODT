// How the scene look is wired into the page: where its rows sit in the settings panel and
// how the map is told. Kept apart from the rows' own tests because it reads the page and
// the app, which carry other work in progress.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as sceneLook from '../../../visualization/web/scene_look.js';
import {missionScene} from '../../../platform/web/shell/mission_start.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

test('the map gives the one settings window its look, its graphics and the few things set once, and builds no window of its own',()=>{
  const html=read('platform/web/index.html'),app=read('platform/web/app.js'),css=read('platform/web/display_settings.css');
  const offer=app.match(/const mapSettings=offerViewSettings\(document,\{[\s\S]*?\}\);/)[0];
  assert.match(offer,/environment:lookRow,/);
  assert.match(offer,/graphics:\[graphicsPart,\.\.\.cityRows\.rows\]/,'how the scene is drawn, then the city in it');
  for(const row of ['mapLabelSetting.row','providerRows.terrain.row','providerRows.imagery.row','providerRows.buildings.row'])assert.ok(offer.includes(row),row);
  // 2026-12-17, the owner: one 화질 choice; no preset, no display optimisation row, no building rows the system decides.
  assert.doesNotMatch(html,/id="(building-settings|scene-settings|quality-settings|render-settings|map-sources|display-advanced)"/,'the groups of the old panel are gone');
  assert.doesNotMatch(app,/displayQuality\.row/,'the display follows the 화질 choice: no row of its own');
  // The map is told the look at the grade the display was given, and again when that grade changes.
  assert.match(app,/sceneLookControl\.attach\(applySceneLook\)/);
  assert.match(app,/globe\.setSceneLook\(drawn,sceneTier\(\)\)/);
  assert.match(app,/displayResolution\.onChange=\(profile,result\)=>\{shown\?\.\(profile,result\);applySceneLook\(sceneLookControl\.value\);\}/);
  assert.match(app,/activeDomain==='satellite'\?\{\.\.\.look,style:'space'\}:look/,'the whole-earth domain has its own space look (space_scene.js)');
  assert.match(app,/for\(const row of \[lookRow,graphicsPart,[^\]]*\]\)row\.dataset\.domainOnly='uam';/,'the look is the UAM map\'s');
  assert.match(app,/if\(\$\('sunlight'\)\)\$\('sunlight'\)\.hidden=drawn\.style!=='classic';/,'a time of day, or the real sun of the space look, replaces the sun switch');
  for(const rule of ['.scene-row','.scene-choices button[aria-checked=true]','.scene-choices button:focus-visible'])assert.ok(css.includes(rule),rule);
  assert.doesNotMatch(css.slice(css.indexOf('.scene-look')),/#[0-9a-fA-F]{3,8}\b/,'new rules take their colours from the design tokens');
});

test('both photo shader hosts use the same sun and the VDT look cannot write the wind',()=>{
 const globe=read('visualization/web/globe.js'),scene=read('solutions/aam/flight_simulation/ui/drone_scene.js');
 assert.match(globe,/direct:this\.sceneAtmosphere\?\.parameters\?\.light\.direct/);
 assert.match(scene,/setDirect\(parameters\.light\.direct\)/);
 const studio=read('solutions/aam/flight_simulation/ui/drone_studio.js');
 assert.match(studio,/storedLook\(\{settings: this\.viewSet, normalize: sceneLook, defaults: DEFAULT_SCENE_LOOK\}\)/,'the room keeps no look of its own, nor a start of its own');
 assert.doesNotMatch(studio,/aerodt\.drone\.look|precipitationSetting/);
 const appearance=studio.match(/  chooseLook\(look\)[\s\S]*?(?=  paintLook\(\))/);
 assert.ok(appearance);
 assert.doesNotMatch(appearance[0],/[wW]ind(?!ow)|\.send\(/);
});

test('the shared globe and the observer opt in while raw camera frames bypass edge smoothing',()=>{
 const globe=read('visualization/web/globe.js');
 const ground=read('visualization/web/drone_sky.js');
 assert.match(globe,/this\.world=new WorldLayers\(C,v,\{\.\.\.mapWorld\(this/);
 assert.match(ground,/edges: index === 0/);
 assert.match(read('visualization/web/world_layers.js'),/edges = role === 'main'/,'the map is a view that is looked at');
 assert.match(read('visualization/web/world_layers.js'),/new parts\.air\(C, scene, \{distanceEdges: edges, streets: this\.streets \?\? null/,'street lighting is independent of observer smoothing');
});

// 2026-12-30, the owner: "시뮬레이션 운영 모드 둘다 다른게 많던데, 그런 날씨 조정도 다 맞춰주고".
test('every mode builds its weather window from the one set of rows, and tells it what the air of a look is like',()=>{
  const app=read('platform/web/app.js'),studio=read('solutions/aam/flight_simulation/ui/drone_studio.js');
  const watch=read('solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js');
  for(const [name,text] of Object.entries({app,studio,watch}))assert.match(text,/sceneLookSetting\(/,name);
  assert.match(studio,/conditions: skyConditions/);
  assert.match(watch,/extension:observedWeather\(\{[^}]*conditions:this\.skyConditions/);
  assert.match(app,/normalize:sceneLook,skyConditions,settings:sceneLookControl\.row/,'the monitoring screen gets the same table');
  // A cockpit reads the amount the picture is drawn with.
  assert.match(app,/station:lookStation/);
  for(const text of [studio,watch,read('solutions/aam/flight_simulation/ui/drone_weather.js')])assert.doesNotMatch(text,/강우량|강설/,'one name for what falls');
});

// 2026-12-17: "여기저기 흩어져있는 그래픽 설정, 날씨에도 그래픽 관련된 게 있던데? 그런 거를 잘 모아봐, 그리고 드론 ~ AAM
// 여러 모드까지 통일된 개념의 설정" (DESIGN.md "설정").
test('the weather holds the time and the weather, graphics hold how it is drawn, in the same words in every mode',async()=>{
  const {QUALITY_CHOICES,SCENE_QUALITY}=await import('../../../visualization/web/scene_look.js');
  assert.deepEqual(Object.entries(QUALITY_CHOICES).map(([id,item])=>[id,item.label]),
    [['auto','자동'],['high','고화질'],['medium','균형'],['low','경량']],'one list of words, in one order');
  for(const id of ['high','medium','low'])assert.equal(SCENE_QUALITY[id].label,QUALITY_CHOICES[id].label);
  const app=read('platform/web/app.js');
  assert.match(app,/flightScene=missionScene\(sceneSettings\),mapSceneChoices=flightScene\.choices/);
  const {choices}=missionScene(sceneLook);
  for(const [key,name] of Object.entries({style:'SCENE_STYLES',time:'SCENE_TIMES',weather:'SCENE_WEATHER',season:'SCENE_SEASONS',quality:'QUALITY_CHOICES'})){
    assert.ok(Object.keys(choices[key]).length,key);
    assert.equal(choices[key],sceneLook[name],'same list in the mission and the map');
  }
  assert.match(read('solutions/aam/flight_simulation/ui/drone_weather.js'),/export const FLIGHT_QUALITY = QUALITY_CHOICES;/,'the flight rooms show the same list');
  const settings=read('platform/web/scene_look_settings.js');
  assert.match(settings,/data-scene-part/);
  const dialog=settings.slice(settings.indexOf('export function weatherDialog'));
  assert.match(dialog,/parts\??\.environment/,'the weather window lends the environment part');
  assert.doesNotMatch(dialog,/parts\??\.graphics/,'and never the graphics');
  assert.match(dialog,/if\(note\)dialog\.insertBefore\(lent,note\)/,'what is said besides stands under the rows, which are in the same place in every window');
  const studio=read('solutions/aam/flight_simulation/ui/drone_studio.js');
  assert.match(studio,/choices: \{style: SCENE_STYLES, time: SCENE_TIMES, weather: SCENE_WEATHER, season: SCENE_SEASONS, quality: FLIGHT_QUALITY\}/,'the flight rooms offer the map\'s five rows');
  assert.match(studio,/offerViewSettings\(document, \{\s*environment: parts\.environment, graphics: \[parts\.graphics/,'in the map\'s groups');
  assert.doesNotMatch(studio,/buildGraphics|graphicsDialog|soundDialog/,'and no graphics window of their own');
  const watch=read('solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js');
  assert.match(watch,/own\(\['time','weather','amount','coverage','ceiling'\]\)/,'the monitoring has only the observed air to itself');
  assert.doesNotMatch(watch,/parts\.graphics|data-scene-part/,'the graphics rows there are the map\'s');
  // No screen offers a frame rate (frame_pace.js).
  for(const file of ['platform/web/performance_settings.js','platform/web/display_settings.js','platform/web/index.html'])
    assert.doesNotMatch(read(file),/60\s*(FPS|fps)|프레임 목표/,file);
});
