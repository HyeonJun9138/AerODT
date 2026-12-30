import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {workspaceTasks,directoryTasks,researchTasks,taskGroups,matchTask,workspaceSections,workspaceLabel,pageTitle} from '../../../platform/web/domains/workspace_tasks.js';
import {ICON_NAMES} from '../../../platform/web/shell/icons.js';
import {parseRoute,formatRoute} from '../../../platform/web/shell/route.js';
import {partOf} from '../../../platform/web/shell/home_domain.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

import {solutionCatalog} from './solution_profiles.mjs';

const catalog=solutionCatalog();

const at=(id,item)=>{
  const solution=catalog.solutions.find(s=>s.id===id&&s.domain!=='library');
  return [solution,solution.stages.flatMap(stage=>stage.items).find(i=>i.id===item)];
};

test('AAM is parted into making one aircraft, flying one and operating many, with the names of 26 December 2026',()=>{
  const names=(part,language='ko')=>workspaceTasks(catalog,part,language).filter(task=>!['research','library'].includes(task.group)).map(task=>task.label);
  assert.deepEqual(names('flight_design'),['형상','비행 모델','제어기','검증 비행']);
  assert.deepEqual([...new Set(names('drone'))].sort(),['동시 접속 비행','비행 기록','임무 생성','자유 비행']);
  assert.deepEqual(names('uam'),['버티포트','항로','통신 범위','관제 규칙','다중 운용','운항 결과','실시간 모니터링']);
  assert.deepEqual(names('flight_design','en'),['Airframe','Flight model','Controller','Verification flight']);
  assert.deepEqual([...new Set(names('drone','en'))].sort(),['Flight records','Free flight','New flight','Shared flight']);
});

test('a served catalogue without the new entries still names its flight rooms',()=>{
  const old={domain:'drone',id:'flight_sim',label:'DroneSim',line:'Saved aircraft'};
  assert.equal(workspaceLabel('ko',old),'비행 시뮬레이션');
  assert.equal(workspaceLabel('en',old),'Flight simulation');
  assert.equal(old.label,'DroneSim');
  assert.equal(catalog.solutions.find(s=>s.domain==='drone'&&s.id==='flight_sim').label,'비행 시뮬레이션');
});

test('the bar of 설계 names the page, not one of its steps',()=>{
  assert.equal(pageTitle('ko',...at('flight_design','control')),'기체');
  assert.equal(pageTitle('en',...at('flight_design','shape')),'Aircraft');
  assert.equal(pageTitle('ko',...at('flight_test_twin','vdt'),'together'),'동시 접속 비행');
  const [solution,item]=at('flight_design','control');
  assert.equal(pageTitle('ko',solution,{...item,opens:'flight_lab'}),'제어기','a step done in another room keeps its name');
});

test('each installed workspace has one destination, product names and Korean or English task names find it',()=>{
  const parts=['uam','drone','flight_design','flight_lab','satellite'],seen=new Set();
  for(const part of parts){
    const snapshot=JSON.stringify(catalog);
    const tasks=workspaceTasks(catalog,part,'ko'),english=workspaceTasks(catalog,part,'en');
    assert.equal(JSON.stringify(catalog),snapshot);
    assert.equal(tasks.length,new Set(tasks.map(t=>t.key)).size);
    assert.deepEqual(tasks.map(t=>t.key),english.map(t=>t.key));
    assert.ok(english.every(t=>!/[가-힣]/.test(t.label+t.hint)),part);
    assert.ok(tasks.every(t=>t.open&&t.item?t.item.state==='ready'&&Boolean(t.item.opens):t.open));
    for(const task of tasks)seen.add([task.solution.domain,task.solution.id,task.item?.id].join('/'));
    assert.ok(taskGroups(tasks,'ko').every(group=>group.rows.length&&group.title));
  }
  // The gallery of an older installation is listed under its field.
  for(const domain of ['uam','drone','satellite'])
    assert.equal(workspaceTasks(catalog,domain).filter(t=>t.solution.domain==='library').length,1);
  // Every screen that can be opened is on one of the lists; the flight on the map is reached by starting one.
  for(const s of catalog.solutions.filter(s=>s.entry==='modes'&&['ready','needs_link'].includes(s.state)))
    for(const item of s.stages.flatMap(stage=>stage.items)){
      const listed=seen.has([s.domain,s.id,item.id].join('/'));
      assert.equal(listed,Boolean(item.opens)&&item.state==='ready'&&item.opens!=='operations_flight',s.id+'/'+item.id);
    }
  const tasks=workspaceTasks(catalog,'uam','ko');
  assert.ok(['link_test','vehicle_monitor','operational_twin'].every(name=>tasks.find(t=>t.item?.opens===name).group==='research'));
  assert.equal(tasks.find(t=>matchTask(t,'VertiSim')).label,'버티포트');
  assert.ok(matchTask(tasks.find(t=>t.item?.opens==='vehicle_monitor'),'실기체'));
  assert.equal(tasks.find(t=>t.solution.id==='learning_lab'),undefined);
  assert.equal(workspaceTasks(catalog,'drone').find(t=>t.item?.opens==='vehicle_vdt').part,'drone','the KP-2 desk flies one aircraft');
});

test('workspace titles are nouns and previous search terms still select the same tools',()=>{
  for(const [domain,opens,title,old,oldEnglish] of [
    ['uam','vertiport','버티포트','버티포트 설계하기','Design a vertiport'],
    ['uam','routes','항로','항로 설계하기','Design routes'],
    ['drone','drone_flight','자유 비행','수직 이륙하기','Take off vertically'],
    ['drone','drone_conventional','자유 비행','활주로에서 이륙하기','Use a runway'],
    ['satellite','satellite_observation','위성 모니터링','위성 추적하기','Track satellites'],
    ['satellite','orbit_design','궤도 설계','궤도 설계하기','Design orbits'],
  ]){
    const ko=workspaceTasks(catalog,domain);
    const row=ko.find(task=>task.item?.opens===opens||task.solution.id===opens);
    assert.equal(row.label,title);
    assert.equal(workspaceLabel('ko',row.solution,row.item),title);
    const en=workspaceTasks(catalog,domain,'en').find(task=>task.key===row.key);
    for(const term of [old,oldEnglish,title])for(const task of [row,en])assert.ok(matchTask(task,term),term);
    for(const task of directoryTasks(catalog,domain))assert.doesNotMatch(task.label,/하기$| 보기$/);
  }
});

test('the map with many aircraft is one row to run a day, one for its results',()=>{
  const make=(state='ready',itemState='ready')=>({solutions:[{
    id:'design_analysis',label:'OpsSim',domain:'uam',entry:'modes',state,
    stages:[{items:[{id:'operations',label:'통합 운용',state:itemState,opens:'operations'}]}],
  }]});
  assert.deepEqual(workspaceTasks(make(),'uam').map(t=>[t.panel,t.group]),[['multi','featured'],['analysis','operations']]);
  const starts=c=>directoryTasks(c,'uam').filter(t=>t.group==='featured');
  assert.deepEqual(starts(make()).map(t=>t.key),['uam/design_analysis/operations/multi']);
  for(const c of [make('not_installed'),make('planned'),make('ready','locked'),make('ready','planned'),null]){
    assert.deepEqual(workspaceTasks(c,'uam'),[]);assert.deepEqual(starts(c),[]);
  }
  const missing=make();missing.solutions[0].stages=[];
  assert.deepEqual(workspaceTasks(missing,'uam'),[]);
});


test('결과 분석 at the satellite home opens the constellation run on its results tab, and the sidebar keeps the run once',()=>{
  const tasks=directoryTasks(catalog,'satellite','ko');
  const row=tasks.find(task=>task.panel==='verification');
  assert.deepEqual([row.key,row.label,row.hint,row.group,row.icon,row.item.opens,Boolean(row.lead)],
    ['satellite/orbit_sim/operations/verification','결과 분석','임무 완주 여부, 소요시간, 복구 시간','results','chart','sdc_operations',false]);
  const run=tasks.find(task=>task.item?.opens==='sdc_operations'&&!task.panel);
  assert.deepEqual([run.label,run.lead],['위성 시뮬레이션',true]);
  const english=directoryTasks(catalog,'satellite','en').find(task=>task.key===row.key);
  assert.deepEqual([english.label,english.hint],['Results analysis','Mission completion, duration and recovery time']);
  for(const term of ['결과 분석','대표 임무','완주','verification'])assert.ok(matchTask(row,term),term);
  assert.ok(!workspaceSections(catalog,'satellite','ko').flatMap(section=>section.rows).some(task=>task.panel),'the tab is inside the run, not a second entry');
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/if\(item\.opens==='sdc_operations'&&panel==='verification'\)\{\s*return studioShell\.open\(solution,item,\{onReady:studio=>studio\.showResults\(\)\}\);/);
});


test('a single flight on the map hides the other console\u2019s schedule even before a local replay exists',async()=>{
  const {isolateScheduledTraffic}=await import('../../../platform/web/domains/workspace_tasks.js');
  for(const panel of ['single','records']){
    assert.equal(isolateScheduledTraffic(panel,false),true);
    assert.equal(isolateScheduledTraffic(panel,true),true);
  }
  for(const panel of [null,'multi','analysis']){
    assert.equal(isolateScheduledTraffic(panel,false),false);
    assert.equal(isolateScheduledTraffic(panel,true),true);
  }
});
