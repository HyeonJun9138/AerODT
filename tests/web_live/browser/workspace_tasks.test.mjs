import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {workspaceTasks,directoryTasks,researchTasks,partRows,searchTasks,taskGroups,matchTask,workspaceSections,workspaceLabel,pageTitle,taskBack} from '../../../platform/web/domains/workspace_tasks.js';
import {ICON_NAMES} from '../../../platform/web/shell/icons.js';
import {TaskDirectory} from '../../../platform/web/shell/task_directory.js';
import {parseRoute,formatRoute} from '../../../platform/web/shell/route.js';
import {HomeScreen} from '../../../platform/web/shell/home_screen.js';
import {partOf} from '../../../platform/web/shell/home_domain.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

import {solutionCatalog} from './solution_profiles.mjs';

const catalog=solutionCatalog();

const at=(id,item)=>{
  const solution=catalog.solutions.find(s=>s.id===id&&s.domain!=='library');
  return [solution,solution.stages.flatMap(stage=>stage.items).find(i=>i.id===item)];
};

test('AAM is parted into making one aircraft, flying one and operating many, with the names of 26 December 2026',()=>{
  const names=(part,language='ko')=>partRows(catalog,part,language).map(task=>task.label);
  assert.deepEqual(names('flight_design'),['형상 설계','6자유도 모델','제어기 튜닝','검증 비행']);
  assert.deepEqual(names('drone'),['자유 비행','계획 비행','동시 접속 비행','비행 기록']);
  assert.deepEqual(names('uam'),['다수 비행','실시간 모니터링','버티포트 설계','항로 설계','통신 범위 분석','관제 규칙 비교','운항 중 한 대 탑승','운항 결과 조회']);
  assert.deepEqual(names('flight_design','en'),['Airframe design','6-DOF model','Controller tuning','Verification flight']);
  assert.deepEqual(names('drone','en'),['Free flight','Planned flight','Shared flight','Flight records']);
  for(const part of ['flight_design','drone','uam','flight_lab'])for(const language of ['ko','en'])
    assert.equal(new Set(names(part,language)).size,names(part,language).length,part);
});

test('a served catalogue without the new entries still names its flight rooms',()=>{
  const old={domain:'drone',id:'flight_sim',label:'DroneSim',line:'Saved aircraft'};
  assert.equal(workspaceLabel('ko',old),'비행 시뮬레이션');
  assert.equal(workspaceLabel('en',old),'Flight simulation');
  assert.equal(old.label,'DroneSim');
  assert.equal(catalog.solutions.find(s=>s.domain==='drone'&&s.id==='flight_sim').label,'비행 시뮬레이션');
});

test('back is always the page above',()=>{
  const back=(language,id,item)=>{const way=taskBack(language,...at(id,item));return [way.label,way.title];};
  assert.deepEqual(back('ko','flight_design','control'),['AAM','AAM으로 돌아가기']);
  assert.deepEqual(back('ko','flight_sim','fly'),['비행 시뮬레이션','비행 시뮬레이션으로 돌아가기']);
  assert.deepEqual(back('ko','flight_test_twin','vdt'),['비행 시뮬레이션','비행 시뮬레이션으로 돌아가기']);
  assert.deepEqual(back('ko','flight_map','records'),['비행 시뮬레이션','비행 시뮬레이션으로 돌아가기']);
  assert.deepEqual(back('ko','design_analysis','operations'),['운용','운용으로 돌아가기']);
  assert.deepEqual(back('ko','flight_lab','tunnel'),['연구실','연구실로 돌아가기']);
  assert.deepEqual(back('ko','flight_test_twin','link_test'),['연구실','연구실로 돌아가기']);
  assert.deepEqual(back('en','flight_design','shape'),['AAM','Back to AAM']);
  assert.deepEqual(back('en','design_analysis','psu'),['Operations','Back to Operations']);
  assert.equal(taskBack('ko',{domain:'unknown'}),null);
});

test('the bar of 설계 names the page, not one of its steps',()=>{
  assert.equal(pageTitle('ko',...at('flight_design','control')),'설계');
  assert.equal(pageTitle('en',...at('flight_design','shape')),'Design');
  assert.equal(pageTitle('ko',...at('flight_test_twin','vdt'),'together'),'동시 접속 비행');
  const [solution,item]=at('flight_design','control');
  assert.equal(pageTitle('ko',solution,{...item,opens:'flight_lab'}),'제어기 튜닝','a step done in another room keeps its name');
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
  assert.equal(tasks.find(t=>matchTask(t,'VertiSim')).label,'버티포트 설계');
  assert.ok(matchTask(tasks.find(t=>t.item?.opens==='vehicle_monitor'),'실기체'));
  assert.equal(tasks.find(t=>t.solution.id==='learning_lab'),undefined);
  assert.equal(workspaceTasks(catalog,'drone').find(t=>t.item?.opens==='vehicle_vdt').part,'drone','the KP-2 desk flies one aircraft');
});

test('workspace titles are nouns and previous search terms still select the same tools',()=>{
  for(const [domain,opens,title,old,oldEnglish] of [
    ['uam','vertiport','버티포트 설계','버티포트 설계하기','Design a vertiport'],
    ['uam','routes','항로 설계','항로 설계하기','Design routes'],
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

test('the map with many aircraft is one row to begin a day, one to ride along, one for its results',()=>{
  const make=(state='ready',itemState='ready')=>({solutions:[{
    id:'design_analysis',label:'OpsSim',domain:'uam',entry:'modes',state,
    stages:[{items:[{id:'operations',label:'통합 운용',state:itemState,opens:'operations'}]}],
  }]});
  assert.deepEqual(workspaceTasks(make(),'uam').map(t=>[t.panel,t.group]),[['multi','featured'],['ride','operations'],['analysis','operations']]);
  const starts=c=>directoryTasks(c,'uam').filter(t=>t.group==='featured');
  assert.deepEqual(starts(make()).map(t=>t.key),['uam/design_analysis/operations/multi']);
  for(const c of [make('not_installed'),make('planned'),make('ready','locked'),make('ready','planned'),null]){
    assert.deepEqual(workspaceTasks(c,'uam'),[]);assert.deepEqual(starts(c),[]);
  }
  const missing=make();missing.solutions[0].stages=[];
  assert.deepEqual(workspaceTasks(missing,'uam'),[]);
});

test('a task opens the catalogue item once, sends only a panel choice, and rejects old or disallowed choices',async()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div');root.append(cards);
  cards.setAttribute('data-home-cards','');
  root.showModal=()=>{root.open=true;};root.close=()=>{root.open=false;};
  const calls=[],swaps=[];
  const home=new HomeScreen({root,document:{...fakeDocument,documentElement:{dataset:{}}},
    loadCatalog:async()=>catalog,navigateMode:(_,swap)=>swaps.push(swap),
    onMode:(s,m,panel)=>calls.push([s.id,m.id,panel]),transitionMs:0});
  home.domain='uam';await home.load();home.show();
  const tasks=workspaceTasks(catalog,'uam','ko');
  assert.equal(home.openTask({...tasks[0],key:'uam/learning_lab'}),false);
  assert.equal(home.openTask(workspaceTasks(catalog,'satellite','ko')[0]),false,'another field is not opened from here');
  const lab=workspaceTasks(catalog,'flight_lab','ko')[0];
  assert.equal(home.openTask(lab),false,'연구실 stays behind its number');
  const task=tasks.find(t=>t.panel==='analysis');
  assert.equal(home.openTask(task),true);
  assert.equal(home.openTask(task),false);
  assert.deepEqual(calls,[]);
  swaps[0]();swaps[0]();
  assert.deepEqual(calls,[['design_analysis','operations','analysis']]);
  home.show();
  assert.equal(home.openTask(task),true);
  home.destroy();swaps[1]();
  assert.equal(calls.length,1);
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

test('the sidebar of AAM is the same in all its parts, 연구실 joins it once it is open',()=>{
  for(const language of ['ko','en']){
    const sections=workspaceSections(catalog,'uam',language);
    assert.deepEqual(sections.map(section=>section.title),language==='ko'?['설계','비행 시뮬레이션','운용']:['Design','Flight simulation','Operations']);
    for(const field of ['aam','drone','flight_design','flight_lab'])
      assert.deepEqual(workspaceSections(catalog,field,language).flatMap(s=>s.rows.map(t=>t.key)),sections.flatMap(s=>s.rows.map(t=>t.key)),field);
    const open=workspaceSections(catalog,'drone',language,{research:true});
    assert.equal(open.at(-1).title,language==='ko'?'연구실':'Research Lab');
    assert.deepEqual(open.at(-1).rows.map(t=>t.key),researchTasks(catalog,language).map(t=>t.key));
    const rows=sections.flatMap(section=>section.rows);
    assert.equal(rows.length,new Set(rows.map(t=>t.key)).size);
    assert.ok(!rows.some(t=>t.group==='research'||t.panel==='ride'));
  }
  const free=workspaceSections(catalog,'uam').find(s=>s.id==='drone').rows[0];
  assert.deepEqual([free.label,free.list,free.screens],['자유 비행','drone',['drone/flight_sim/fly','drone/flight_sim/conventional','uam/flight_test_twin/vdt']]);
  const satellite=workspaceSections(catalog,'satellite').flatMap(section=>section.rows);
  assert.deepEqual(satellite.map(t=>t.key).sort(),workspaceTasks(catalog,'satellite').filter(t=>!t.panel&&t.group!=='research').map(t=>t.key).sort());
});

test('one search finds the tasks of all three parts, the old names of the pages included',()=>{
  const found=(word,field='uam')=>searchTasks(catalog,field).filter(task=>matchTask(task,word)).map(task=>[task.where,task.label]);
  const first=(word,field)=>found(word,field)[0];
  for(const field of ['uam','drone']){
    assert.deepEqual(first('비행체 설계',field),['설계','형상 설계']);
    assert.deepEqual(first('조종 연습',field),['비행 시뮬레이션','자유 비행']);
    assert.ok(found('단일 비행',field).some(row=>row[1]==='계획 비행'));
    assert.deepEqual(first('비행체 성능 시험',field),['설계','검증 비행']);
    assert.deepEqual(first('통합 운항',field),['운용','다수 비행']);
    assert.ok(found('시뮬레이션 시작',field).some(row=>row[1]==='다수 비행')&&found('시뮬레이션 시작',field).some(row=>row[1]==='계획 비행'));
    assert.ok(found('비행체 분석',field).some(row=>row[0]==='연구실'&&row[1]==='가상 풍동')&&found('비행체 분석',field).some(row=>row[1]==='제어기 튜닝'));
    assert.deepEqual(found('풍동',field),[['연구실','가상 풍동'],['연구실','추력 시험']]);
    assert.ok(found('VDT',field).some(row=>row[1]==='자유 비행'));
    for(const word of ['Aircraft Design','Aircraft Analysis','Integrated Operations','Pilot Training','single flight','Aircraft performance test','Start simulation','wind tunnel'])
      assert.ok(found(word,field).length,word);
  }
  const lab=searchTasks(catalog,'uam').filter(task=>task.where==='연구실');
  assert.ok(lab.length===2&&lab.every(task=>task.asks),'the rows of 연구실 ask for the number');
  assert.ok(!found('기체 연결 시험').length,'what is on trial is not named outside 연구실');
  assert.ok(searchTasks(catalog,'satellite').every(task=>partOf(task.solution,task.item)==='satellite'&&!task.where));
});

test('directory and search rows use the sidebar action icon, including branded studios and research',()=>{
  const root=new FakeElement('dialog');root.querySelector=()=>new FakeElement('div');
  const directory=new TaskDirectory({root,document:fakeDocument,browse:new FakeElement('div')});
  directory.icon=(name,size)=>{
    const svg=new FakeElement('svg');
    svg.setAttribute('data-name',name);svg.setAttribute('width',String(size));
    return svg;
  };
  for(const domain of ['uam','drone','satellite']){
    for(const task of directoryTasks(catalog,domain)){
      const row=directory.button(task);
      assert.equal(row.querySelector('img'),null,task.key);
      assert.ok(ICON_NAMES.includes(task.icon)&&task.icon!=='dot',task.key);
      assert.equal(row.querySelector('svg')?.getAttribute('data-name'),task.icon,task.key);
      assert.equal(row.querySelector('svg').getAttribute('width'),'20',task.key);
    }
  }
});

test('home starts with actions, locked shared research and a single consistent place for the model gallery',async()=>{
  const render=(domain,source=catalog,language='ko')=>{
    const root=new FakeElement('dialog'),cards=new FakeElement('div'),title=new FakeElement('h2'),line=new FakeElement('p');
    const browse=new FakeElement('div'),actions=new FakeElement('div');
    root.append(browse,title,line,actions,cards);root.open=true;
    let allowed=false;
    root.querySelector=selector=>selector==='[data-task-actions]'?actions:null;
    const directory=new TaskDirectory({root,document:fakeDocument,cards,title,line,browse,
      unlock:async()=>allowed,onChange:()=>directory.render({domain,language,catalog:source}),onOpen:()=>{}});
    directory.render({domain,language,catalog:source});
    return {root,cards,title,browse,actions,directory,allow:()=>{allowed=true;}};
  };
  for(const field of ['uam','drone','satellite']){
    const {root,cards,title,browse,actions,directory,allow}=render(field);
    const names=parent=>parent.querySelectorAll('button').map(n=>n.getAttribute('data-task')).filter(Boolean);
    const groups=()=>cards.querySelectorAll('.task-group').map(group=>[group.getAttribute('data-group'),group.children[0].textContent,...names(group)]);
    assert.equal(browse.querySelectorAll('[data-browse=products]').length,0);
    assert.equal(names(browse).filter(k=>k==='library/'+field).length,1);
    assert.equal(names(cards).filter(k=>k.startsWith('library/')).length,0);
    assert.ok(!root.textContent.includes('Twin'));
    assert.ok(!/단일 비행|다중 비행|조종 연습|통합 운항|비행체|운항 지도|준비 중/.test(root.textContent));
    assert.ok(!names(cards).some(k=>/reality|landing/.test(k)));
    if(field==='uam'){
      assert.equal(title.textContent,'운용');
      assert.deepEqual(groups(),[
        ['design','버티포트와 항로 설계','uam/design_analysis/vertiport','uam/design_analysis/routes'],
        ['network','통신과 관제 분석','uam/design_analysis/infrastructure','uam/design_analysis/psu'],
        ['operations','운항','uam/design_analysis/operations/ride','uam/design_analysis/operations/analysis']]);
      assert.deepEqual(names(actions),['uam/design_analysis/operations/multi','uam/design_analysis/operations_watch']);
      assert.equal(actions.textContent,'다수 비행실시간 모니터링');
      assert.match(cards.textContent,/운항 중 한 대 탑승.*운항 결과 조회/);
      assert.doesNotMatch(cards.textContent,/실시간 연결|기체 연결 시험|운항 서버 연결/);
    }
    if(field==='drone'){
      assert.equal(title.textContent,'비행 시뮬레이션');
      assert.equal(render(field,catalog,'en').title.textContent,'Flight simulation');
      assert.equal(browse.querySelector('[data-research=open]').textContent,'연구실');
      assert.doesNotMatch(root.textContent,/Drone|연습실/);
      // How it is flown is a switch over the button; the shelf comes with the aircraft (drone_flight_choices).
      assert.equal(actions.textContent,'시작비행 기록');
      assert.deepEqual(names(actions).slice(1),['uam/flight_map/records']);
      assert.deepEqual(groups(),[]);
    }
    if(field==='satellite'){
      assert.ok(!cards.textContent.includes('모델 탐색'));
      // The simulation leads and monitoring stands beside it.
      assert.deepEqual(names(actions),['satellite/orbit_sim/operations','satellite/satellite_observation']);
      // Only simulation stays public. Hardware connections require 연구실.
      assert.deepEqual(groups(),[
        ['space_design','운용 설계','satellite/orbit_sim/orbit','satellite/orbit_sim/scenario'],
        ['results','시험 및 분석','satellite/orbit_sim/operations/verification']]);
      assert.equal(actions.textContent,'위성 시뮬레이션위성 모니터링');
    }
    browse.querySelector('[data-research=open]').click();await Promise.resolve();
    assert.ok(!root.dataset.research);
    directory.input.value='기체 연결 시험';directory.filter();
    assert.ok(!names(cards).some(k=>k.endsWith('/link_test')));
    assert.ok(directory.tasks.every(t=>t.group!=='research'));
    directory.input.value='';directory.filter();
    allow();
    browse.querySelector('[data-research=open]').click();await Promise.resolve();
    assert.equal(root.dataset.research,'true');
    assert.equal(title.textContent,'연구실');
    assert.deepEqual(names(cards).slice(0,2),['uam/flight_lab/tunnel','uam/flight_lab/thrust']);
    assert.equal(names(cards).length,10);
    assert.doesNotMatch(root.textContent,/버티포트/);
    assert.ok(names(cards).some(k=>k.startsWith('drone/')));
    assert.equal(names(cards).filter(k=>k.startsWith('uam/')).length,6);
    assert.equal(names(cards).filter(k=>k.startsWith('satellite/')).length,3);
    directory.input.value='실사화';directory.filter();
    assert.equal(names(cards).length,1);
    assert.equal(directory.leaveResearch(),true);
    assert.equal(directory.input.value,'');
    assert.ok(!root.dataset.research);
    directory.input.value='Twin';directory.filter();
    assert.ok(!/잠김|준비 중|미설치/.test(cards.textContent));
    assert.equal(names(cards).length,new Set(names(cards)).size);
  }
  const stripped=structuredClone(catalog);
  for(const s of stripped.solutions){
    if(s.domain==='drone'||s.id==='flight_lab')s.state='not_installed';
    for(const i of s.stages.flatMap(st=>st.items))if(['landing_assist','link_test','vehicle_monitor','operational_twin',
      'sdc_sync','sdc_hybrid','isdc_concept'].includes(i.opens))i.state='locked';
  }
  const partial=render('uam',stripped);
  assert.equal(partial.browse.querySelector('[data-research=open]').hidden,true);
  assert.match(partial.cards.querySelector('[data-group=design]').textContent,/버티포트/);
});

test('연구실 opened from the cards of AAM is a list of its own and is left to the cards',()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),title=new FakeElement('h2'),line=new FakeElement('p');
  const browse=new FakeElement('div'),actions=new FakeElement('div');
  root.append(browse,title,line,actions,cards);root.open=true;
  root.querySelector=selector=>selector==='[data-task-actions]'?actions:null;
  const left=[],directory=new TaskDirectory({root,document:fakeDocument,cards,title,line,browse,unlock:async()=>true,
    onChange:()=>{},onOpen:()=>{},onLeave:()=>left.push('cards')});
  directory.render({domain:'flight_lab',language:'ko',catalog});
  assert.equal(root.dataset.research,'true');assert.equal(title.textContent,'연구실');
  assert.equal(browse.querySelector('[data-research=close]').hidden,true,'the header has the way back');
  assert.equal(directory.leaveResearch(),true);
  assert.deepEqual(left,['cards']);
});

test('a row of another part leads there: 자유 비행 to its page, a room of 연구실 only after the number',async()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),title=new FakeElement('h2'),line=new FakeElement('p');
  const browse=new FakeElement('div'),actions=new FakeElement('div');
  root.append(browse,title,line,actions,cards);root.open=true;
  root.querySelector=selector=>selector==='[data-task-actions]'?actions:null;
  const lists=[],opened=[];let allowed=false,asked=0;
  const directory=new TaskDirectory({root,document:fakeDocument,cards,title,line,browse,
    unlock:async()=>{asked++;return allowed;},onChange:()=>{},onOpen:task=>opened.push(task.key),onList:(field,pick)=>lists.push([field,pick])});
  directory.render({domain:'uam',language:'ko',catalog});
  const row=key=>directory.rows.find(task=>task.key===key);
  await directory.press(row('drone/free'));
  await directory.press(directory.rows.find(task=>task.panel==='together'));
  assert.deepEqual(lists,[['drone',{way:'free'}],['drone',{way:'together'}]],'both are chosen on the page of the flights');
  await directory.press(row('uam/flight_design/control'));assert.deepEqual(opened,['uam/flight_design/control']);
  await directory.press(row('uam/flight_lab/tunnel'));assert.equal(asked,1);assert.equal(opened.length,1);
  allowed=true;await directory.press(row('uam/flight_lab/tunnel'));assert.deepEqual(opened.slice(1),['uam/flight_lab/tunnel']);
});

test('home opens the map with the day, the ride and the results, each once',async()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),browse=new FakeElement('div'),actions=new FakeElement('div');
  const heading=new FakeElement('h2'),line=new FakeElement('p');
  root.append(browse,heading,line,actions,cards);
  const nodes={'.home-title':heading,'[data-home-line]':line,'[data-home-cards]':cards,
    '[data-task-browse]':browse,'[data-task-actions]':actions};
  root.querySelector=selector=>nodes[selector]??null;
  root.showModal=()=>{root.open=true;};root.close=()=>{root.open=false;};
  const calls=[];
  const home=new HomeScreen({root,document:{...fakeDocument,documentElement:{dataset:{}}},
    loadCatalog:async()=>catalog,navigateMode:(_,swap)=>swap(),
    onMode:(solution,item,panel)=>calls.push([item.opens,panel]),transitionMs:0});
  home.domain='uam';await home.load();
  const rows=searchTasks(catalog,'uam');
  for(const [key,opens,panel] of [['uam/design_analysis/operations/multi','operations','multi'],['uam/design_analysis/operations/ride','operations','ride'],
    ['uam/design_analysis/operations/analysis','operations','analysis'],['uam/flight_map/plan','flight_plan',null],
    ['uam/flight_map/records','flight_records',null],['uam/flight_design/check','flight_design',null],['uam/flight_test_twin/vdt/together','vehicle_vdt','together']]){
    home.show();
    assert.equal(home.openTask(rows.find(task=>task.key===key)),true,key);
    assert.deepEqual(calls.pop(),[opens,panel]);
  }
  home.destroy();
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
