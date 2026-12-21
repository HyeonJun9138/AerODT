import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {workspaceTasks,directoryTasks,directoryPanel,taskGroups,matchTask,workspaceSections,workspaceLabel,taskBack} from '../../../platform/web/domains/workspace_tasks.js';
import {ICON_NAMES} from '../../../platform/web/shell/icons.js';
import {TaskDirectory} from '../../../platform/web/shell/task_directory.js';
import {parseRoute,formatRoute} from '../../../platform/web/shell/route.js';
import {HomeScreen} from '../../../platform/web/shell/home_screen.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

import {solutionProfiles} from './solution_profiles.mjs';

function specs(domain){
  return solutionProfiles().filter(s=>s.domain===domain).map(s=>{
    for(const stage of s.stages)for(const item of stage.items)item.state??=item.opens?'ready':'planned';
    return {...s,state:s.entry==='planned'?'planned':s.needs_link?'needs_link':'ready'};
  });
}
const catalog={solutions:[...['uam','drone','satellite'].flatMap(specs),...['uam','drone','satellite'].map(id=>({
  domain:'library',id,home_domain:id,entry:'studio',state:'ready',label:'Library',order:90,
  stages:[{items:[{id:'viewer',opens:'model_gallery',state:'ready'}]}],
}))]};

test('a previously served flight catalogue uses the training name without changing its link',()=>{
  const old={domain:'drone',id:'flight_sim',label:'DroneSim',line:'Saved aircraft'};
  assert.equal(workspaceLabel('ko',old),'조종 연습');
  assert.equal(workspaceLabel('en',old),'Pilot Training');
  assert.equal(taskBack('ko',old).title,'조종 연습 작업 목록으로');
  assert.equal(taskBack('en',old).title,'Back to Pilot Training tasks');
  assert.equal(old.label,'DroneSim');
  assert.equal(catalog.solutions.find(s=>s.domain==='drone'&&s.id==='flight_sim').label,'조종 연습');
});

test('each installed workspace has one destination, product names and Korean or English task names find it',()=>{
  for(const domain of ['uam','drone','satellite']){
    const snapshot=JSON.stringify(catalog);
    const tasks=workspaceTasks(catalog,domain,'ko'),english=workspaceTasks(catalog,domain,'en');
    assert.equal(JSON.stringify(catalog),snapshot);
    assert.equal(tasks.length,new Set(tasks.map(t=>t.key)).size);
    assert.deepEqual(tasks.map(t=>t.key),english.map(t=>t.key));
    assert.ok(english.every(t=>!/[가-힣]/.test(t.label+t.hint)),domain);
    const entries=tasks.filter(t=>!t.panel);
    assert.equal(entries.filter(t=>t.solution.domain==='library').length,1);
    assert.equal(entries.find(t=>t.solution.domain==='library').solution.id,domain);
    for(const s of catalog.solutions.filter(s=>(s.home_domain??s.domain)===domain)){
      const listed=entries.filter(t=>t.solution===s);
      if(!['ready','needs_link'].includes(s.state)){assert.deepEqual(listed,[]);continue;}
      if(s.entry!=='modes'){assert.equal(listed.length,1);continue;}
      for(const item of s.stages.flatMap(stage=>stage.items)){
        const row=listed.find(t=>t.item===item);
        if(!item.opens||item.state!=='ready'){assert.equal(row,undefined,item.id);continue;}
        assert.ok(row,item.id);
        assert.equal(row.open,item.state==='ready'&&s.state!=='planned',item.id);
        if(row.open)assert.ok(matchTask(row,s.label));
      }
    }
    assert.ok(taskGroups(tasks,'ko').every(group=>group.rows.length&&group.title));
  }
  const tasks=workspaceTasks(catalog,'uam','ko');
  assert.ok(tasks.find(t=>t.item?.opens==='vehicle_vdt').group!=='link');
  assert.ok(['link_test','vehicle_monitor','operational_twin'].every(name=>tasks.find(t=>t.item?.opens===name).group==='research'));
  assert.equal(tasks.find(t=>matchTask(t,'VertiSim')).label,'버티포트 설계');
  assert.ok(matchTask(tasks.find(t=>t.group==='workspace'),'kp 2'));
  assert.ok(matchTask(tasks.find(t=>t.item?.opens==='vehicle_monitor'),'실기체'));
  assert.equal(tasks.find(t=>t.solution.id==='learning_lab'),undefined);
});

test('workspace titles are nouns and previous search terms still select the same tools',()=>{
  for(const [domain,opens,title,old,oldEnglish] of [
    ['uam','vertiport','버티포트 설계','버티포트 설계하기','Design a vertiport'],
    ['uam','routes','항로 설계','항로 설계하기','Design routes'],
    ['drone','drone_flight','수직 이착륙','수직 이륙하기','Take off vertically'],
    ['drone','drone_conventional','활주 이륙','활주로에서 이륙하기','Use a runway'],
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

test('only reports get map shortcuts and a locked or missing map has no start action',()=>{
  const make=(state='ready',itemState='ready',domain='uam')=>({solutions:[{
    id:'design_analysis',label:'OpsSim',domain,entry:'modes',state,
    stages:[{items:[{id:'operations',label:'통합 운용',state:itemState,opens:'operations'}]}],
  }]});
  const shortcuts=(c,domain='uam')=>workspaceTasks(c,domain,'ko').filter(t=>t.panel);
  assert.deepEqual(shortcuts(make()).map(t=>t.panel).sort(),['analysis','records']);
  const starts=c=>directoryTasks(c,'uam').filter(t=>t.group==='featured');
  assert.deepEqual(starts(make()).map(t=>t.key),['uam/design_analysis/operations']);
  for(const c of [make('not_installed'),make('planned'),make('ready','locked'),make('ready','planned'),null]){
    assert.deepEqual(shortcuts(c),[]);
    assert.deepEqual(starts(c),[]);
    assert.ok(!workspaceTasks(c,'uam','ko').some(t=>t.open));
  }
  assert.deepEqual(shortcuts(make('ready','ready','satellite'),'satellite'),[]);
  const missing=make();missing.solutions[0].stages=[];
  assert.deepEqual(shortcuts(missing),[]);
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
  assert.equal(home.openTask(workspaceTasks(catalog,'drone','ko')[0]),false);
  const task=tasks.find(t=>t.panel==='records');
  assert.equal(home.openTask(task),true);
  assert.equal(home.openTask(task),false);
  assert.deepEqual(calls,[]);
  swaps[0]();swaps[0]();
  assert.deepEqual(calls,[['design_analysis','operations','records']]);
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
  assert.equal(directoryPanel(row,''),'verification');
  const run=tasks.find(task=>task.item?.opens==='sdc_operations'&&!task.panel);
  assert.deepEqual([run.label,run.lead],['위성 시뮬레이션',true]);
  const english=directoryTasks(catalog,'satellite','en').find(task=>task.key===row.key);
  assert.deepEqual([english.label,english.hint],['Results analysis','Mission completion, duration and recovery time']);
  for(const term of ['결과 분석','대표 임무','완주','verification'])assert.ok(matchTask(row,term),term);
  assert.ok(!workspaceSections(catalog,'satellite','ko').flatMap(section=>section.rows).some(task=>task.panel),'the tab is inside the run, not a second entry');
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/if\(item\.opens==='sdc_operations'&&panel==='verification'\)\{\s*return studioShell\.open\(solution,item,\{onReady:studio=>studio\.showResults\(\)\}\);/);
});

test('the sidebar lists each real destination once and returns to its own field, including a gallery',()=>{
  for(const field of ['uam','drone','satellite'])for(const language of ['ko','en']){
    const sections=workspaceSections(catalog,field,language),items=sections.flatMap(section=>section.rows);
    assert.deepEqual(items.map(t=>t.key).sort(),workspaceTasks(catalog,field,language).filter(t=>!t.panel&&t.group!=='research').map(t=>t.key).sort());
    assert.deepEqual(workspaceSections(catalog,field,language,{research:true}).flatMap(g=>g.rows.map(t=>t.key)).sort(),
      workspaceTasks(catalog,field,language).filter(t=>!t.panel).map(t=>t.key).sort());
    for(const {solution,item,label} of items){
      if(item?.opens==='vehicle_vdt')assert.equal(label,language==='ko'?'비행체 성능 시험 결과':'Aircraft test results');
      else assert.equal(workspaceLabel(language,solution,item),label);
      assert.equal(taskBack(language,solution).label,language==='ko'?'작업 목록':'Tasks');
    }
    if(field==='uam'){
      const first=sections[0].rows;
      assert.equal(first[0].item.opens,'operations');
      assert.ok(sections.find(s=>s.id==='results').rows.some(t=>t.item.opens==='vehicle_vdt'));
      assert.equal(items.filter(t=>t.item?.opens==='operations').length,1);
      assert.ok(!items.some(t=>t.item?.opens==='operational_twin'));
    }
  }
  assert.equal(taskBack('ko',{domain:'unknown'}),null);
});

test('directory and search rows use the sidebar action icon, including branded studios and research',()=>{
  const directory=new TaskDirectory({root:new FakeElement('dialog'),document:fakeDocument,browse:new FakeElement('div')});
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
    assert.equal(browse.querySelectorAll('[data-browse=products]').length,0);
    assert.equal(names(browse).filter(k=>k==='library/'+field).length,1);
    assert.equal(names(cards).filter(k=>k.startsWith('library/')).length,0);
    assert.ok(!root.textContent.includes('Twin'));
    assert.ok(!/단일 비행|다중 비행|운항 지도|준비 중|비행 시험과 기록/.test(root.textContent));
    assert.ok(!names(cards).some(k=>/reality|landing/.test(k)));
    assert.equal(names(cards).filter(k=>k.endsWith('/vertiport')).length,field==='uam'?1:0);
    if(field==='uam'){
      assert.equal(title.textContent,'AAM');
      const design=cards.querySelector('[data-group=design]');
      assert.equal(design.children[0].textContent,'운항 설계');
      assert.deepEqual(names(design.children[1]),['vertiport','routes','infrastructure','psu'].map(k=>'uam/design_analysis/'+k));
      assert.deepEqual(names(actions),['uam/design_analysis/operations','uam/design_analysis/operations_watch']);
      assert.equal(actions.textContent,'시뮬레이션 시작실시간 운항 모니터링');
      assert.doesNotMatch(root.textContent,/한 편 비행|고정밀 비행|하루 운항 짜기/);
      assert.match(cards.textContent,/운항 설계.*시험 및 분석.*비행체 성능 시험 결과.*비행 기록 조회.*운항 결과 조회/);
      assert.doesNotMatch(cards.textContent,/실시간 연결|기체 연결 시험|운항 서버 연결/);
      assert.equal(names(cards).filter(x=>x.endsWith('/vdt')).length,1);
      assert.ok(!names(cards).includes('uam/design_analysis/operations'));
      assert.ok(!/KP-2/.test(actions.textContent));
    }
    if(field==='drone'){
      assert.equal(title.textContent,'조종 연습');
      assert.equal(render(field,catalog,'en').title.textContent,'Pilot Training');
      assert.equal(browse.querySelector('[data-research=open]').textContent,'연구');
      assert.doesNotMatch(root.textContent,/Drone|연습실|연구실/);
      assert.equal(actions.querySelectorAll('button').length,1);
      assert.equal(actions.textContent,'시작');
    }
    if(field==='satellite'){
      assert.ok(!cards.textContent.includes('모델 탐색'));
      // The simulation leads and monitoring stands beside it, as in AAM.
      assert.deepEqual(names(actions),['satellite/orbit_sim/operations','satellite/satellite_observation']);
      // Only simulation stays public. Hardware connections require Research.
      assert.deepEqual(cards.querySelectorAll('.task-group').map(group=>[group.getAttribute('data-group'),group.children[0].textContent,...names(group)]),[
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
    assert.equal(names(cards).length,8);
    assert.doesNotMatch(root.textContent,/버티포트/);
    assert.ok(names(cards).some(k=>k.startsWith('drone/')));
    assert.equal(names(cards).filter(k=>k.startsWith('uam/')).length,4);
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
    if(s.domain==='drone')s.state='not_installed';
    for(const i of s.stages.flatMap(st=>st.items))if(['landing_assist','link_test','vehicle_monitor','operational_twin',
      'sdc_sync','sdc_hybrid','isdc_concept'].includes(i.opens))i.state='locked';
  }
  const partial=render('uam',stripped);
  assert.equal(partial.browse.querySelector('[data-research=open]').hidden,true);
  assert.match(partial.cards.querySelector('[data-group=design]').textContent,/버티포트/);
});

test('a single start works in both languages and searches still reach the intended editor or test',()=>{
  for(const language of ['ko','en']){
    const rows=directoryTasks(catalog,'uam',language);
    const start=rows.find(row=>row.key==='uam/design_analysis/operations');
    const monitor=rows.find(row=>row.key==='uam/design_analysis/operations_watch');
    assert.deepEqual(rows.filter(t=>t.group==='featured'),[start,monitor]);
    assert.equal(monitor.label,language==='ko'?'실시간 운항 모니터링':'Live flight monitor');
    assert.equal(start.label,language==='ko'?'시뮬레이션 시작':'Start simulation');
    assert.equal(start.icon,'start');
    assert.equal(rows.filter(t=>t.item?.opens==='operations'&&!t.panel).length,1);
    assert.ok(!rows.some(t=>['multi','single'].includes(t.panel)));
    const testFlight=rows.find(row=>row.item?.opens==='vehicle_vdt');
    assert.equal(testFlight.label,language==='ko'?'비행체 성능 시험 결과':'Aircraft test results');
    assert.equal(testFlight.history,true);
    assert.ok(matchTask(start,'비행체 성능 시험'));
    assert.ok(matchTask(testFlight,'기체 시험 결과 보기'));
    for(const term of ['고정밀 비행하기','High-fidelity flight','KP2','KP2A-SKID','기체 성능 시험하기','Test aircraft performance','Aircraft performance test','공력']){
      assert.ok(matchTask(start,term));
      assert.ok(!matchTask(testFlight,term));
    }
    const standalone=directoryTasks({solutions:catalog.solutions.filter(s=>s.id!=='design_analysis')},'uam',language);
    const desk=standalone.find(t=>t.item?.opens==='vehicle_vdt');
    assert.equal(desk.label,language==='ko'?'비행체 성능 시험':'Aircraft performance test');
    assert.ok(!desk.history);
    const noDesk=directoryTasks({solutions:catalog.solutions.filter(s=>s.id!=='flight_test_twin')},'uam',language);
    assert.ok(!noDesk.some(t=>matchTask(t,'고정밀 비행하기')));
    for(const term of ['시뮬레이션 시작하기','Start simulation','한 편 비행하기','비행 계획','하루 운항','스케줄링','Plan a day','single flight']){
      assert.ok(matchTask(start,term),term);
    }
  }
});

test('home opens the simulator once and a specific search can still target either setup tab',async()=>{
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
  const start=directoryTasks(catalog,'uam').find(t=>t.group==='featured');
  for(const [query,panel] of [['',null],['시간표','multi'],['한 편','single'],['비행 계획','single'],['schedule','multi'],['운항 일정','multi'],['KP2','single']]){
    home.show();home.directory.input.value=query;home.directory.filter();
    assert.equal(home.openTask(start),true);
    assert.deepEqual(calls.pop(),['operations',panel]);
  }
  home.show();const history=directoryTasks(catalog,'uam').find(row=>row.history);
  assert.equal(home.openTask(history),true);
  assert.deepEqual(calls.pop(),['vehicle_vdt','tests']);
  home.destroy();
});

test('an operations address keeps the chosen action without opening arbitrary panels or other modes',()=>{
  const base={view:'workspace',domain:'uam',solution:'design_analysis',item:'operations'};
  const path='#/uam/design_analysis/operations';
  for(const panel of ['single','multi','records','analysis']){
    assert.equal(formatRoute({...base,panel}),path+'/'+panel);
    assert.deepEqual(parseRoute(path+'/'+panel),{...base,panel});
  }
  assert.deepEqual(parseRoute(path),base);
  for(const suffix of ['apply','start','multi/run','<xyz>'])assert.deepEqual(parseRoute(path+'/'+suffix),base);
  assert.equal(formatRoute({...base,item:'routes',panel:'multi'}),'#/uam/design_analysis/routes');
  assert.equal(parseRoute('#/uam/design_analysis/routes/single').panel,undefined);
});

test('choosing a single flight hides the other console’s schedule even before a local replay exists',async()=>{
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

test('the back button identifies the shared research list even when the tool belongs to another field', () => {
  for (const language of ['ko', 'en']) {
    const lab = directoryTasks(catalog, 'drone', language).filter(t => t.group === 'research');
    assert.equal(lab.length, 8);
    assert.ok(lab.every(t=>t.item?.opens!=='vertiport'));
    const design=workspaceSections(catalog,'uam',language).find(section=>section.id==='design');
    const port=design.rows.find(t=>matchTask(t,'VertiSim'));
    assert.equal(port.item.opens,'vertiport');
    assert.equal(taskBack(language,port.solution,port.item).label,language==='ko'?'작업 목록':'Tasks');
    for (const {solution, item} of lab) {
      const back = taskBack(language, solution, item);
      assert.equal(back.label, language === 'ko' ? '연구' : 'Research');
      assert.ok(back.title.includes(back.label));
    }
  }
});

test('model search selects the right takeoff family and only Start can open it',async()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),browse=new FakeElement('div'),actions=new FakeElement('div');
  root.append(browse,cards,actions);root.open=true;
  root.querySelector=selector=>selector==='[data-task-actions]'?actions:null;
  const calls=[],signals=[];let send;
  const directory=new TaskDirectory({root,document:fakeDocument,cards,title:new FakeElement('h2'),line:new FakeElement('p'),browse,
    onOpen:(task,choice)=>calls.push([task.item.opens,choice.modelId]),
    loadChoices:(domain,tasks,language,signal)=>{
      signals.push(signal);
      return new Promise(resolve=>{send=()=>resolve({title:'기체 선택',placeholder:'기체 검색',groups:[
        {id:'vertical',label:'드론',items:[{modelId:'kp2_mini',name:'KP-2 Mini',hint:'수직 이륙',task:tasks.find(t=>t.item?.opens==='drone_flight')}]},
        {id:'fixed',label:'고정익',items:[{modelId:'kp2_mini',name:'KP-2 Mini',hint:'활주로',task:tasks.find(t=>t.item?.opens==='drone_conventional')}]},
      ]});});
    }});
  directory.render({domain:'drone',language:'ko',catalog});
  const previous=send,oldStart=actions.querySelector('button');
  oldStart.click();assert.deepEqual(calls,[]);
  directory.render({domain:'drone',language:'en',catalog});
  assert.equal(signals[0].aborted,true);previous();await Promise.resolve();
  assert.equal(cards.querySelector('[data-model=kp2_mini]'),null);
  send();await directory.choicesReady;
  const start=actions.querySelector('button');
  assert.equal(actions.textContent,'Start');
  oldStart.click();assert.deepEqual(calls,[]);
  start.click();assert.deepEqual(calls.pop(),['drone_flight','kp2_mini']);
  assert.equal(cards.querySelectorAll('[data-model=kp2_mini]').length,1);
  directory.input.value='kp2 mini';directory.filter();
  const matches=cards.querySelectorAll('[data-model=kp2_mini]');
  assert.equal(matches.length,2);
  matches[1].click();assert.deepEqual(calls,[]);
  assert.equal(directory.input.value,'');
  assert.equal(actions.hidden,false);
  assert.equal(cards.querySelector('[data-pick=fixed]').getAttribute('aria-pressed'),'true');
  start.click();assert.deepEqual(calls,[['drone_conventional','kp2_mini']]);
  let focused=false;directory.input.focus=()=>{focused=true;};
  directory.clear();assert.equal(focused,true);
  directory.cancelChoices();matches[0].click();start.click();
  assert.equal(calls.length,1);
});

test('a failed list retries in place and a runway-only list starts the available model',async()=>{
  const root=new FakeElement('dialog'),actions=new FakeElement('div'),calls=[];
  root.querySelector=s=>s==='[data-task-actions]'?actions:null;
  const render=()=>directory.render({catalog,domain:'drone',language:'ko'});
  let requests=0;
  const directory=new TaskDirectory({root,document:fakeDocument,browse:new FakeElement('div'),
    cards:new FakeElement('div'),title:new FakeElement('h2'),line:new FakeElement('p'),
    onChange:render,onOpen:(task,choice)=>calls.push([task.item.opens,choice.modelId]),
    loadChoices:async(_domain,tasks)=>{
      if(!requests++)throw Error('offline');
      const task=tasks.find(t=>t.item?.opens==='drone_conventional');
      return {title:'기체 선택',placeholder:'기체 검색',groups:[{id:'runway',label:'고정익',
        items:[{task,modelId:'powered_glider',name:'모터 글라이더',hint:'활주로 이륙'}]}]};
    }});
  render();await directory.choicesReady;
  assert.equal(actions.textContent,'다시 시도');
  actions.querySelector('button').click();await directory.choicesReady;
  assert.deepEqual(calls,[]);
  assert.equal(actions.textContent,'시작');
  assert.match(directory.line.textContent,/모터 글라이더.*활주로/);
  actions.querySelector('button').click();
  assert.deepEqual(calls,[['drone_conventional','powered_glider']]);
});

test('returning from a direct flight restores that aircraft only while its task still has focus',async()=>{
  const key='drone/flight_sim/fly',modelId='kp2_mini',doc={};
  const button=dataset=>({dataset,focus(){doc.activeElement=this;}});
  const task=button({task:key}),runway=button({choice:'drone/flight_sim/conventional',model:modelId});
  const choice=button({choice:key,model:modelId}),search=button({});
  const home=Object.assign(Object.create(HomeScreen.prototype),{root:{open:true},document:doc,
    directory:{active:true,lastKey:key},buttons:()=>[task,runway,choice]});
  for(const action of ['back','type','leave','rebuild']){
    let resolve;
    home.lastChoice={key,modelId};home.root.open=true;
    home.directory.choicesReady=new Promise(done=>{resolve=done;});
    home.focusChoice('fly');
    assert.equal(doc.activeElement,task);
    if(action==='type')search.focus();
    if(action==='leave')home.root.open=false;
    if(action==='rebuild')home.directory.choicesReady=Promise.resolve();
    resolve();await Promise.resolve();
    assert.equal(doc.activeElement,action==='back'?choice:action==='type'?search:task,action);
  }
});

test('cards select without opening, keep the selection on hover and ignore stale image loads',async()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),browse=new FakeElement('div');
  const art=new FakeElement('span'),defaultImage=new FakeElement('img'),actions=new FakeElement('div');
  art.append(defaultImage);root.append(browse,art,cards);
  root.querySelector=s=>s==='[data-task-actions]'?actions:s==='.domain-hero__art'?art:null;
  const opened=[];
  const directory=new TaskDirectory({root,document:fakeDocument,cards,browse,title:new FakeElement('h2'),line:new FakeElement('p'),
    onOpen:(_task,choice)=>opened.push(choice.name),loadChoices:async(_domain,tasks)=>{
      const task=tasks.find(t=>t.item?.opens==='drone_flight');
      const choice=name=>({name,task,preview:'/visual-assets/aircraft/civilian/'+name+'/practice.webp',modelId:name});
      return {title:'기체',placeholder:'기체 검색',groups:[
        {id:'vertical',label:'드론',items:[choice('Mini')]},
        {id:'aam',label:'AAM',items:[choice('AirTaxi'),choice('Joby')]}]};
    }});
  directory.render({catalog,domain:'drone',language:'ko'});await directory.choicesReady;
  const drone=cards.querySelector('[data-model=Mini]');
  assert.equal(drone.getAttribute('aria-pressed'),'true');
  const stale=directory.previewImage;
  cards.querySelector('[data-pick=aam]').click();
  const first=directory.previewImage;first.onload();stale.onload?.();
  assert.equal(art.children[0],defaultImage);
  assert.match(directory.line.textContent,/AirTaxi/);assert.doesNotMatch(directory.line.textContent,/Mini/);
  const joby=cards.querySelector('[data-model=Joby]');
  joby.onpointermove?.({pointerType:'mouse'});joby.onfocus?.();assert.equal(directory.previewImage,first);
  joby.click();const next=directory.previewImage;
  next.onload();assert.match(directory.line.textContent,/Joby/);
  assert.equal(art.querySelector('.task-preview').querySelector('img'),next);
  const taxi=cards.querySelector('[data-model=AirTaxi]');
  taxi.onpointermove?.({pointerType:'mouse'});taxi.onfocus?.();
  assert.equal(joby.getAttribute('aria-pressed'),'true');
  assert.equal(taxi.getAttribute('aria-pressed'),'false');
  assert.equal(directory.previewImage,next);
  assert.deepEqual(opened,[]);
  actions.querySelector('button').click();assert.deepEqual(opened,['Joby']);
  taxi.click();
  directory.previewImage.onerror();assert.equal(art.children.length,1);
  assert.match(directory.line.textContent,/AirTaxi/);
  joby.click();const late=directory.previewImage;
  directory.cancelChoices();late.onload?.();joby.click();
  assert.equal(art.children.length,1);assert.equal(directory.previewImage,null);
});

test('Home passes the exact exterior or runway aircraft to the studio only on Start',async()=>{
  const root=new FakeElement('dialog'),actions=new FakeElement('div'),cards=new FakeElement('div');
  const nodes={'.home-title':new FakeElement('h2'),'[data-home-line]':new FakeElement('p'),
    '[data-home-cards]':cards,'[data-task-browse]':new FakeElement('div'),'[data-task-actions]':actions};
  root.querySelector=selector=>nodes[selector]??null;
  root.showModal=()=>{root.open=true;};root.close=()=>{root.open=false;};
  const opened=[];
  const home=new HomeScreen({root,document:{...fakeDocument,documentElement:{dataset:{}}},
    transitionMs:0,loadCatalog:async()=>catalog,onMode:(_s,item,_p,choice)=>opened.push([item.opens,choice]),
    loadChoices:async (_domain,tasks)=>{
      const group=(id,page,models)=>({id,label:id,items:models.map(([modelId,exterior])=>({
        name:exterior||modelId,modelId,exterior,task:tasks.find(t=>t.item?.opens===page),
        modelUrl:'/planes/'+(exterior||modelId),preview:'/preview/'+(exterior||modelId),
      }))});
      return {title:'기체 선택',placeholder:'기체 검색',groups:[
        group('aam','drone_flight',[['kp2a','wheels'],['kp2a','skid']]),
        group('runway','drone_conventional',[['kp2_mini'],['high_wing']])]};
    }});
  home.domain='drone';await home.load();home.show();await home.directory.choicesReady;
  cards.querySelector('[data-exterior=skid]').click();
  assert.equal(root.open,true);assert.deepEqual(opened,[]);
  actions.querySelector('button').click();
  assert.deepEqual(opened.pop(),['drone_flight',{modelId:'kp2a',exterior:'skid',name:'skid',modelUrl:'/planes/skid',preview:'/preview/skid'}]);
  home.show();await home.directory.choicesReady;
  assert.equal(cards.querySelector('[data-exterior=skid]').getAttribute('aria-pressed'),'true');
  cards.querySelector('[data-pick=runway]').click();
  cards.querySelector('[data-model=high_wing]').click();
  assert.equal(root.open,true);assert.deepEqual(opened,[]);
  actions.querySelector('button').click();
  assert.equal(opened.length,1);assert.equal(opened[0][0],'drone_conventional');
  assert.equal(opened[0][1].modelId,'high_wing');
  home.destroy();
});
