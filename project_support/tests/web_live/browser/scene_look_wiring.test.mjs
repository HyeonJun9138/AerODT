// How the scene look is wired into the page: where its rows sit in the settings panel and
// how the map is told. Kept apart from the rows' own tests because it reads the page and
// the app, which carry other work in progress.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');

test('the panel shows the look and one quality choice, and folds the budgets away',()=>{
  const html=read('user_application/web/index.html'),app=read('user_application/web/app.js'),css=read('user_application/web/display_settings.css');
  const panel=html.match(/<section id="settings-panel"[\s\S]*?<section class="sound-settings"/)[0];
  assert.ok(panel.indexOf('id="scene-settings"')<panel.indexOf('id="quality-settings"')&&panel.indexOf('id="quality-settings"')<panel.indexOf('id="display-settings"'));
  assert.match(html,/<section id="scene-settings" data-domain-only="uam">/,'the look is the UAM map\'s');
  const folded=panel.match(/<details id="display-advanced"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(folded,'one fold');assert.doesNotMatch(folded[0],/<details[^>]*\sopen/,'shut until asked for');
  for(const id of ['render-settings','map-sources'])assert.ok(folded[1].includes(`id="${id}"`),id);
  // 2026-12-17, the owner: one 화질 choice; no preset, no display optimisation row, no building rows the system decides.
  assert.doesNotMatch(panel,/id="building-settings"/);assert.doesNotMatch(panel,/성능/);
  assert.match(panel,/<section id="render-settings"><h3>글자<\/h3><\/section>/);
  for(const id of ['scene-settings','quality-settings','map-visibility'])assert.ok(!folded[1].includes(`id="${id}"`),`${id} stays in sight`);
  assert.match(app,/\$\('scene-settings'\)\.append\(sceneLookControl\.row\)/);
  assert.doesNotMatch(app,/displayQuality\.row/,'the display follows the 화질 choice: no row of its own');
  assert.match(app,/\$\('render-settings'\)\.append\(mapLabelSetting\.row\);/);
  // The map is told the look at the grade the display was given, and again when that grade changes.
  assert.match(app,/sceneLookControl\.attach\(applySceneLook\)/);
  assert.match(app,/globe\.setSceneLook\(drawn,sceneTier\(\)\)/);
  assert.match(app,/displayResolution\.onChange=\(profile,result\)=>\{shown\?\.\(profile,result\);applySceneLook\(sceneLookControl\.value\);\}/);
  assert.match(app,/activeDomain==='satellite'\?\{\.\.\.look,style:'space'\}:look/,'the whole-earth domain has its own space look (space_scene.js)');
  assert.match(app,/\$\('sunlight'\)\.hidden=drawn\.style!=='classic'/,'a time of day, or the real sun of the space look, replaces the sun switch');
  for(const rule of ['.scene-row','.scene-choices button[aria-checked=true]','.scene-choices button:focus-visible','.settings-advanced>summary'])assert.ok(css.includes(rule),rule);
  assert.doesNotMatch(css.slice(css.indexOf('.scene-look')),/#[0-9a-fA-F]{3,8}\b/,'new rules take their colours from the design tokens');
});

test('both photo shader hosts use the same sun and the VDT look cannot write the wind',()=>{
 const globe=read('digital_twin/visualization/web/globe.js'),scene=read('user_application/web/domains/drone/drone_scene.js');
 assert.match(globe,/direct:this\.sceneAtmosphere\?\.parameters\?\.light\.direct/);
 assert.match(scene,/setDirect\(parameters\.light\.direct\)/);
 const studio=read('user_application/web/domains/drone/drone_studio.js');
 assert.match(studio,/schema_version: 1, time: look.time, weather: look.weather/);
 const appearance=studio.match(/  chooseLook\(look\)[\s\S]*?(?=  windSetting\(\))/);
 assert.ok(appearance);
 assert.doesNotMatch(appearance[0],/windSpeed\s*=|windFrom\s*=|\.send\(/);
});

test('the shared globe and the observer opt in while raw camera frames bypass edge smoothing',()=>{
 const globe=read('digital_twin/visualization/web/globe.js');
 const ground=read('digital_twin/visualization/web/drone_sky.js');
 const studio=read('user_application/web/domains/drone/drone_studio.js');
 assert.match(globe,/new SceneAtmosphere\(C,v.scene,\{distanceEdges:true/);
 assert.match(ground,/new SceneAtmosphere\(C, viewer.scene, \{distanceEdges: index === 0\}\)/);
 assert.match(ground,/distanceEdges: index === 0, streets/,'street lighting is independent of observer smoothing');
 assert.match(studio,/visualOnly: true/);
 assert.match(studio,/look\.softEdges === false/);
 assert.match(studio,/saved\.softEdges === false/);
});

// 2026-12-17: "여기저기 흩어져있는 그래픽 설정, 날씨에도 그래픽 관련된 게 있던데? 그런 거를 잘 모아봐, 그리고 드론 ~ AAM
// 여러 모드까지 통일된 개념의 설정" (DESIGN.md "환경과 그래픽 설정").
test('the weather holds the time and the weather, graphics hold how it is drawn, in the same words in every mode',async()=>{
  const {QUALITY_CHOICES,SCENE_QUALITY}=await import('../../../../digital_twin/visualization/web/scene_look.js');
  assert.deepEqual(Object.entries(QUALITY_CHOICES).map(([id,item])=>[id,item.label]),
    [['auto','자동'],['high','고화질'],['medium','균형'],['low','경량']],'one list of words, in one order');
  for(const id of ['high','medium','low'])assert.equal(SCENE_QUALITY[id].label,QUALITY_CHOICES[id].label);
  const html=read('user_application/web/index.html'),app=read('user_application/web/app.js');
  assert.match(html,/<section id="scene-settings" data-domain-only="uam"><h3>환경<\/h3><\/section>/);
  assert.match(html,/<section id="quality-settings"><h3>그래픽<\/h3><\/section>/);
  assert.match(app,/quality:QUALITY_CHOICES\}/,'the map lists the shared choice');
  assert.match(app,/\$\('quality-settings'\)\.append\(sceneLookControl\.parts\.graphics\)/,'how the scene is drawn sits with the display\'s own settings');
  assert.match(read('user_application/web/domains/drone/drone_weather.js'),/export const FLIGHT_QUALITY = QUALITY_CHOICES;/,'the flight rooms show the same list');
  const settings=read('user_application/web/scene_look_settings.js');
  assert.match(settings,/data-scene-part/);
  const dialog=settings.slice(settings.indexOf('export function weatherDialog'));
  assert.match(dialog,/parts\??\.environment/,'the weather window lends the environment part');
  assert.doesNotMatch(dialog,/parts\??\.graphics/,'and never the graphics');
  const studio=read('user_application/web/domains/drone/drone_studio.js');
  assert.match(studio,/buildGraphics\(\)/);
  assert.match(studio,/this\.text\('그래픽', 'Graphics'\)/,'the drone room calls its window by the same name');
  const watch=read('user_application/web/domains/uam/integrated_operations/operations_watch.js');
  assert.match(watch,/#quality-settings \[data-scene-part="graphics"\]/,'the replay\'s own graphics stand where the map\'s stood');
  // No screen offers a frame rate (frame_pace.js).
  for(const file of ['user_application/web/performance_settings.js','user_application/web/display_settings.js','user_application/web/index.html'])
    assert.doesNotMatch(read(file),/60\s*(FPS|fps)|프레임 목표/,file);
});
