// The shelf of aircraft on the page 비행 시뮬레이션: found by a search, chosen on a card, handed to the flight room by 시작.
import test from 'node:test';
import assert from 'node:assert/strict';

import {TaskDirectory} from '../../../platform/web/shell/task_directory.js';
import {HomeScreen} from '../../../platform/web/shell/home_screen.js';
import {loadFlightChoices} from '../../../solutions/aam/flight_simulation/ui/flight_choices.js';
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

test('a search finds an aircraft in the family it takes off with, and only 시작 opens it',async()=>{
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
  assert.equal(start.textContent,'Start');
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

test('an aircraft list that did not come is asked for again in its place, and a list without rotor aircraft starts what is there',async()=>{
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
  assert.equal(actions.querySelector('button').textContent,'다시 시도');
  actions.querySelector('button').click();await directory.choicesReady;
  assert.deepEqual(calls,[]);
  assert.equal(actions.querySelector('button').textContent,'시작');
  assert.equal(directory.line.textContent,'모터 글라이더');
  actions.querySelector('button').click();
  assert.deepEqual(calls,[['drone_conventional','powered_glider']]);
});

test('back from a flight the same aircraft has the focus, unless the person has moved on meanwhile',async()=>{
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

test('a card selects without opening, the pointer over it changes nothing, and a late picture never replaces the newer one',async()=>{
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

test('the flight room gets the very exterior or runway aircraft that was chosen, and only on 시작',async()=>{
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

// The page 비행 시뮬레이션 with the choices of its own module: the ways of flying, the places, the concept aircraft.
const craft=(id,name,more={})=>({id,name,name_en:name,preview_url:`/visual-assets/aircraft/civilian/${id}/preview.webp`,...more});
const answer=url=>url.includes('/plans/options')?{visual_models:[craft('kp2a','KP-2A'),craft('joby_s4','Joby S4'),craft('x_57','X-57')]}
  :url.includes('/together')?{count:0,capacity:12,pilots:[]}
  :url.includes('conventional')?{models:[craft('high_wing','고익기')]}
  :{models:[craft('kp2a','KP2A',{aam_practice:true,dynamics:{engine:'vdt_jsbsim',model:'kp2a_v04'}}),craft('joby_s4','Joby S4',{aam_practice:true})],
    sites:[{id:'home_field',name:'광나루 한강드론장',home:true},{id:'seoul_plaza',name:'서울광장'}],
    vertiport_sites:[{id:'vertiport_vp002',name:'잠실 버티포트',vertiport:'VP002',area:'수도권',latitude:37.51,longitude:127.07}]};
// A design of 설계 stands among the aircraft under the number of its newest save.
const design=(id,name)=>({id,name,name_en:name,electric_design:true,preview_url:`/api/v1/flight-lab/models/${id}.png`,model_url:`/api/v1/flight-lab/models/${id}.glb`});
const withMine=(said,mine)=>said.sites?{...said,models:[...said.models,...mine]}:said;
// The list of who is there looks for the section around it.
if(!('parentNode' in FakeElement.prototype))Object.defineProperty(FakeElement.prototype,'parentNode',{configurable:true,get(){return this.parentElement??this.parent??null;}});
async function shelf({kept=new Map(),wish,domain='drone',mine=[],refused=[]}={}){
  const root=new FakeElement('dialog'),cards=new FakeElement('div'),actions=new FakeElement('div'),line=new FakeElement('p'),opened=[],picked=[];
  root.append(cards,actions);root.open=true;root.querySelector=selector=>selector==='[data-task-actions]'?actions:null;
  const storage={getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value)};
  const list=new TaskDirectory({root,document:fakeDocument,cards,line,title:new FakeElement('h2'),browse:new FakeElement('div'),onChange(){},
    onOpen:(task,choice)=>opened.push([task.item.opens,choice?.modelId]),onList:(_field,pick)=>picked.push(pick),
    loadChoices:(_domain,tasks,language,signal)=>loadFlightChoices(tasks,language,signal,async url=>({ok:!refused.some(part=>url.includes(part)),json:async()=>withMine(answer(url),mine)}),storage)});
  if(wish)list.prefer(wish);
  const settle=()=>new Promise(done=>setTimeout(done,2));
  list.render({domain,language:'ko',catalog});await list.choicesReady;await settle();
  const found=()=>cards.querySelectorAll('.task-choice'),of=node=>node.getAttribute('data-place-result')??node.getAttribute('data-model');
  return {list,kept,opened,picked,line,
    async again(){list.render({domain,language:'ko',catalog});await list.choicesReady;await settle();},
    async way(id){list.wayButtons.find(button=>button.getAttribute('data-way')===id).click();await settle();},
    found:()=>found().map(of),
    async search(word){list.input.value=word;list.filter();await settle();return this.found();},
    async press(id){found().find(node=>of(node)===id).click();await settle();},
    place:()=>cards.querySelectorAll('.task-place').find(node=>node.getAttribute('aria-pressed')==='true')?.getAttribute('data-place'),
    start(){list.startButton.click();return opened.at(-1);}};
}

test('a place found by the search is flown at, whatever way and aircraft were chosen before',async()=>{
  for(const [way,model,flown] of [['free','joby_s4','joby_s4'],['free','high_wing','kp2a'],['plan','joby_s4','joby_s4'],['plan','x_57','kp2a'],['together','kp2a','kp2a']]){
    const page=await shelf();
    if(way!=='free')await page.way(way);
    if(model==='high_wing')await page.search('고익기');
    await page.press(model);
    const before=new Map(page.kept);
    assert.deepEqual(await page.search('서울광장'),['seoul_plaza']);
    await page.press('seoul_plaza');
    assert.deepEqual([page.list.way,page.place(),page.list.input.value],['free','seoul_plaza',''],way+' '+model);
    assert.match(page.line.textContent,/, 서울광장$/);
    assert.deepEqual(page.start(),['drone_flight',flown]);
    // Found on another list of AAM, the place comes with the page, and the last way and aircraft are the ones from before.
    const later=await shelf({kept:before,wish:{place:'seoul_plaza'}});
    assert.deepEqual([later.list.way,later.place(),later.start()],['free','seoul_plaza',['drone_flight',flown]]);
  }
});

test('a concept aircraft is found by the search beside its card and is chosen for the flight it has',async()=>{
  const page=await shelf();
  await page.way('plan');
  for(const word of ['X-57','개념 기체'])assert.deepEqual(await page.search(word),['x_57'],word);
  await page.press('x_57');
  assert.deepEqual([page.list.way,page.start()],['plan',['flight_plan','x_57']]);
  // It has no other flight: another way takes the first aircraft that has, and the search leads back.
  await page.way('free');
  assert.deepEqual(page.start(),['vehicle_vdt','kp2a']);
  await page.search('X-57');await page.press('x_57');
  assert.deepEqual([page.list.way,page.start()],['plan',['flight_plan','x_57']]);
});

test('the search of a first visit finds the concept aircraft before 계획 비행 was ever chosen',async()=>{
  const page=await shelf();
  await page.search('X-57');
  assert.deepEqual([page.found(),page.list.way],[['x_57'],'free'],'the answer that comes after the word is drawn');
  await page.press('x_57');
  assert.deepEqual([page.list.way,page.start()],['plan',['flight_plan','x_57']]);
  // Another list of AAM finds it, too, and the page of the aircraft opens with it.
  const other=await shelf({domain:'uam'});
  await other.search('X-57');
  assert.deepEqual(other.found(),['x_57']);
  await other.press('x_57');
  const there=await shelf({wish:other.picked[0]});
  assert.deepEqual([there.list.way,there.start()],['plan',['flight_plan','x_57']]);
});

test('a design that was saved again is still the chosen one, a deleted one gives way to the first aircraft',async()=>{
  const [first,second]=['lab_'+'1'.repeat(24),'lab_'+'2'.repeat(24)],mine=[design(first,'점검 하나')];
  const page=await shelf({mine});
  assert.deepEqual(await page.search('점검 하나'),[first]);
  await page.press(first);
  mine[0]=design(second,'점검 하나');
  // From a page that kept the list, and in a new visit.
  await page.again();
  assert.deepEqual(page.start(),['drone_flight',second]);
  assert.deepEqual((await shelf({mine,kept:page.kept})).start(),['drone_flight',second]);
  mine.length=0;
  await page.again();
  assert.deepEqual(page.start(),['vehicle_vdt','kp2a']);
});

test('a concept aircraft chosen last is chosen again after a reload and when the list is opened again',async()=>{
  const page=await shelf();
  assert.deepEqual(await page.search('X-57'),['x_57']);
  await page.press('x_57');
  await page.again();
  assert.deepEqual(page.start(),['flight_plan','x_57']);
  assert.deepEqual((await shelf({kept:page.kept})).start(),['flight_plan','x_57']);
  // The list of a planned flight refused once: the line-up stands without it, and the next search asks again.
  const refused=['/plans/options'],late=await shelf({kept:page.kept,refused});
  assert.deepEqual(late.start(),['flight_plan','kp2a']);
  refused.length=0;
  assert.deepEqual(await late.search('X-57'),['x_57']);
});
