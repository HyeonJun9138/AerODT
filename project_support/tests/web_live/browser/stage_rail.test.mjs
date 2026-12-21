import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {StageRail} from '../../../../user_application/web/shell/stage_rail.js';
import {PlannedPages} from '../../../../user_application/web/shell/planned_page.js';
import {parseRoute,formatRoute,writeRoute} from '../../../../user_application/web/shell/route.js';

function railButton(id,label){
  const b=new FakeElement('button');b.id=id;b.className='rail-button';
  const span=new FakeElement('span');span.textContent=label;b.append(span);return b;
}
function setup(){
  const list=new FakeElement('ul'),existing={};
  for(const [id,label] of [['live','Live Twinning'],['simulation','Simulation'],['environment','Env Setting'],['library','Library'],
    ['stakeholders','Stakeholders'],['prediction','Prediction'],['analysis','운항 분석']]){
    const li=new FakeElement('li');existing[id]=railButton(`mode-${id}`,label);li.append(existing[id]);list.append(li);
  }
  const events=[];
  const rail=new StageRail({document:fakeDocument,list,existing:id=>existing[id]??null,
    onHome:()=>events.push('home'),onPlanned:(item,stage,solution)=>events.push(['planned',item.id,stage.id,solution.id])});
  return {list,existing,rail,events};
}
const design={id:'design_analysis',label:'설계·분석',stages:[
  {id:'compose',label:'구성',items:[{id:'environment',label:'환경·시설',opens:'environment',state:'ready'}]},
  {id:'run',label:'실행',items:[{id:'simulation',label:'비행·운항',opens:'simulation',state:'ready'},{id:'prediction',label:'예측',opens:'prediction',state:'ready'}]},
  {id:'analyze',label:'분석',items:[{id:'analysis',label:'운항 분석',opens:'analysis',state:'ready'},{id:'compare',label:'실행 비교',icon:'compare',state:'planned',line:'실행 둘을 비교합니다'}]}]};
const learning={id:'learning_lab',label:'AI 학습',stages:[
  {id:'data',label:'자료',items:[{id:'dataset',label:'학습 자료',state:'planned'}]},
  {id:'register',label:'등록',items:[{id:'models',label:'AI 모델',opens:'library',state:'ready'}]}]};
const visible=list=>list.children.filter(li=>!li.hidden&&!(li.className??'').includes('rail-holder'));
const text=li=>li.children.length?(li.querySelector('.rail-button')?.id??li.textContent):li.textContent;

test('the rail shows home, then each stage and its items, reusing the existing work buttons',()=>{
  const s=setup();s.rail.apply(design);
  assert.deepEqual(visible(s.list).map(text),['mode-home','구성','mode-environment','실행','mode-simulation','mode-prediction',
    '분석','mode-analysis','mode-planned-compare','mode-library']);
  assert.equal(s.existing.environment.querySelector('span').textContent,'환경·시설');
  assert.equal(s.existing.environment.getAttribute('aria-label'),'설계·분석 / 구성 / 환경·시설');
  const planned=visible(s.list).find(li=>text(li)==='mode-planned-compare').children[0];
  assert.equal(planned.dataset.state,'planned');assert.match(planned.getAttribute('aria-label'),/준비 중$/);
  planned.onclick();visible(s.list)[0].children[0].onclick();
  assert.deepEqual(s.events,[['planned','compare','analyze','design_analysis'],'home']);
  assert.equal(s.list.dataset.solution,'design_analysis');
});

test('switching solution parks the unused buttons and drops the old planned ones',()=>{
  const s=setup();s.rail.apply(design);s.rail.apply(learning);
  assert.deepEqual(visible(s.list).map(text),['mode-home','자료','mode-planned-dataset','등록','mode-library']);
  assert.equal(s.existing.library.querySelector('span').textContent,'AI 모델','library is an item here, not the footer');
  const holder=s.list.children.find(li=>li.className==='rail-holder');
  assert.ok(holder.hidden);assert.ok(holder.children.includes(s.existing.environment),'kept, not lost');
  assert.ok(!s.list.querySelectorAll('button').some(b=>b.id==='mode-planned-compare'));
  s.rail.apply(design);
  assert.equal(visible(s.list).filter(li=>text(li)==='mode-environment').length,1,'the same button returns');
});

test('returning to Simulation restores all original tool buttons and their own handlers',()=>{
  const s=setup(),rows=[...s.list.children];
  const open=()=>s.events.push('simulation');
  s.existing.simulation.onclick=open;
  s.rail.apply(design);
  s.rail.restore();
  assert.deepEqual(s.list.children,rows);
  assert.deepEqual(visible(s.list).map(text),['mode-live','mode-simulation','mode-environment','mode-library',
    'mode-stakeholders','mode-prediction','mode-analysis']);
  assert.equal(s.existing.simulation.querySelector('span').textContent,'Simulation');
  assert.equal(s.existing.simulation.getAttribute('aria-label'),null);
  assert.equal(s.existing.simulation.dataset.workLabel,undefined);
  s.existing.simulation.onclick();
  assert.deepEqual(s.events,['simulation']);
});

test('a workspace can order its tools and park live and prediction for the next solution',()=>{
  const s=setup(),environment=s.existing.environment;
  environment.onclick=()=>s.events.push('open environment');
  const tools=[['environment','운용 환경'],['simulation','시뮬레이션 설정'],['stakeholders','이해관계자'],
    ['analysis','운항 분석'],['library','라이브러리']];
  s.rail.apply(design);
  s.rail.showTools(tools);
  assert.deepEqual(visible(s.list).map(text),tools.map(([id])=>'mode-'+id));
  assert.equal(environment.dataset.workLabel,'운용 환경');
  assert.equal(environment.querySelector('span').textContent,'운용 환경');
  environment.onclick();
  assert.deepEqual(s.events,['open environment']);
  const parked=s.list.children.find(li=>li.hidden);
  assert.ok(parked.children.includes(s.existing.live)&&parked.children.includes(s.existing.prediction));
  s.rail.apply(learning);
  s.rail.showTools(tools);
  s.rail.restore();
  assert.equal(environment.querySelector('span').textContent,'Env Setting');
  assert.equal(environment.dataset.workLabel,undefined);
});

test('an item whose module is missing becomes a planned button, never another surface',()=>{
  const s=setup();
  s.rail.apply({id:'x',label:'X',stages:[{id:'s',label:'S',items:[{id:'prediction',label:'예측',opens:'prediction',state:'not_installed'}]}]});
  assert.ok(visible(s.list).some(li=>text(li)==='mode-planned-prediction'));
  assert.ok(!visible(s.list).some(li=>text(li)==='mode-prediction'));
});

test('a planned page says what it will do, the module it needs and what to use now, once per item',()=>{
  const created=[],revealed=[];
  const workspace={create:options=>{const node=new FakeElement('div');created.push(options);return {node};},reveal:node=>revealed.push(node),release(){}};
  const pages=new PlannedPages({document:fakeDocument,workspace,moduleLabel:id=>({evaluation:'Evaluation'})[id]??id});
  const item={id:'compare',label:'실행 비교',module:'evaluation',line:'같은 시나리오의 실행 둘 이상을 나란히 봅니다',use_now:'운항 분석에서 기록을 바꿔 보세요'};
  const node=pages.open(item,{id:'analyze',label:'분석'},{id:'design_analysis',label:'설계·분석'});
  assert.equal(created[0].kind,'planned-compare');assert.equal(created[0].label,'설계·분석 / 실행 비교');
  const page=node.children[0];
  assert.match(page.textContent,/실행 비교준비 중같은 시나리오의 실행 둘 이상을 나란히 봅니다/);
  assert.match(page.textContent,/필요한 모듈Evaluation/);assert.match(page.textContent,/지금은운항 분석에서 기록을 바꿔 보세요/);
  pages.open(item,{id:'analyze',label:'분석'},{id:'design_analysis',label:'설계·분석'});
  assert.equal(created.length,1);assert.deepEqual(revealed,[node]);
});

test('the address names a domain and a solution, and anything else means home',()=>{
  assert.deepEqual(parseRoute('#/uam/design_analysis'),{view:'workspace',domain:'uam',solution:'design_analysis'});
  assert.deepEqual(parseRoute('#/uam'),{view:'home',domain:'uam'});
  for(const hash of ['','#','#/home','#/UAM/x','#/uam/../etc','#/uam/a b'])assert.equal(parseRoute(hash).view,'home',hash);
  assert.equal(formatRoute({view:'workspace',domain:'uam',solution:'learning_lab'}),'#/uam/learning_lab');
  assert.equal(formatRoute({view:'home'}),'#/home');
  const location={hash:''},replaced=[];
  writeRoute({view:'workspace',domain:'uam',solution:'design_analysis'},{location,history:{replaceState:(a,b,hash)=>replaced.push(hash)}});
  assert.deepEqual(replaced,['#/uam/design_analysis']);
});
