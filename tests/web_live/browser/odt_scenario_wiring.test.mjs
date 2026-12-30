import {covers} from './owned_files.mjs';
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const web=path=>browserResourceFile('/static/'+path);
const repo=path=>new URL(`../../../${path}`,import.meta.url);

test('the scenario page is wired into the shell under 운용 설계',()=>{
  const app=readFileSync(web('app.js'),'utf8'),language=readFileSync(web('shell/home_language.js'),'utf8');
  const tasks=readFileSync(web('domains/workspace_tasks.js'),'utf8');
  const studies=readFileSync(web('shell/study_pages.js'),'utf8');
  assert.ok(app.includes('...studyModules')&&app.includes('...studyPages'));
  assert.ok(studies.includes(`odt_scenario: () => import('../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_studio.js')`),'loader');
  assert.ok(studies.includes('odt_scenario: host => studyModules.odt_scenario().then(({OdtScenarioStudio}) => new OdtScenarioStudio({document,window,host}).start())'),'page');
  assert.match(tasks,/odt_scenario:\['space_design','운용 시나리오',/);
  assert.ok(language.includes(`'satellite/orbit_sim/scenario': [`),'English name');
});

test('the catalogue lists the page after 궤도 설계 and its module owns the folder',()=>{
  const solution=JSON.parse(readFileSync(repo('solutions/satellite/profiles/orbit_sim/solution.json'),'utf8'));
  const design=solution.stages.find(stage=>stage.id==='design').items.map(item=>item.id);
  assert.equal(design[design.indexOf('orbit')+1],'scenario');
  const item=solution.stages.find(stage=>stage.id==='design').items.find(item=>item.id==='scenario');
  assert.deepEqual([item.label,item.opens,item.module],['운용 시나리오','odt_scenario','odt_scenario']);
  const module=JSON.parse(readFileSync(repo('platform/modules/odt_scenario.module.json'),'utf8'));
  assert.ok(covers(module.owns,'solutions/satellite/verification/ui/odt/scenario'));
  const shell=JSON.parse(readFileSync(repo('platform/modules/shell.module.json'),'utf8'));
  assert.ok(module.requires.includes('shell')&&covers(shell.owns,'platform/web/language/en/satellite_odt.json'),'the shell has the English of every page');
});

test('the page phrasebook loads after the Satellite files',()=>{
  const index=JSON.parse(readFileSync(web('language/index.json'),'utf8'));
  const files=Object.values(index).flatMap(group=>Object.entries(group)).find(([field])=>field==='satellite')?.[1];
  assert.deepEqual(files?.slice(-1),['/static/language/en/satellite_odt.json']);
});
