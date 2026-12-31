import {browserResourceFile} from './web_resource_paths.mjs';
// The v3 frame (DESIGN.md "바깥과 안", "출처"; ADR 20261123_gui_unification decisions 6–8): one bar for the frame
// and the page, a scene that fills everything under it, panels that float over the scene and are shown from the bar,
// and credits gathered in the sidebar instead of standing on the scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ScenePanels,PANELS_KEY,readPanels,writePanels} from '../../../platform/web/shell/scene_panels.js';
import {CREDITS_EVENT,CreditBook,showCredits,hideCredits} from '../../../platform/web/shell/scene_credits.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {updateReadout} from '../../../platform/web/dom_builder.js';

test('live readouts keep their text node and write nothing when a reading is unchanged',()=>{
  let current='20',changes=0,replacements=0;
  const leaf={nodeType:3,get data(){return current;},set data(next){current=next;changes++;}};
  const node={firstChild:leaf,get textContent(){return current;},set textContent(next){current=next;replacements++;}};
  updateReadout(node,20);
  assert.equal(changes,0);
  updateReadout(node,21);
  assert.equal(leaf.data,'21');
  assert.equal(changes,1);
  assert.equal(replacements,0);
  updateReadout(node,null);
  assert.equal(replacements,1,'empty labels still match :empty');
  leaf.nextSibling={nodeType:1};
  updateReadout(node,'새 비행');
  assert.equal(replacements,2,'a mixed label keeps textContent semantics');
});

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(browserResourceFile('/static/'+ name),'utf8');
function memory(){
  const values=new Map();
  return {getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value)),values};
}

test('panels float in three docks and each has one button in the bar, pressed while it is open',()=>{
  const host=new FakeElement('div'),bar=new FakeElement('div'),storage=memory();
  const panels=new ScenePanels({document:fakeDocument,host,toggles:bar,page:'demo',storage});
  const fleet=panels.add({id:'fleet',title:'통합 상태',icon:'table',dock:'left',open:true,body:new FakeElement('div')});
  const log=panels.add({id:'events',title:'이벤트 기록',icon:'list',dock:'bottom',open:false});
  assert.equal(host.children[0],panels.root,'the docks stand over the scene the page gave');
  assert.deepEqual(Object.keys(panels.docks),['left','right','bottom']);
  assert.equal(panels.docks.left.children[0],fleet.panel);assert.equal(panels.docks.bottom.children[0],log.panel);
  const toggles=bar.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>[node.title,node.getAttribute('aria-pressed')]),[['통합 상태','true'],['이벤트 기록','false']]);
  assert.deepEqual([fleet.panel.hidden,log.panel.hidden],[false,true]);
  assert.deepEqual([panels.root.dataset.left,panels.root.dataset.bottom],['open','closed']);
  // The head names the panel once; the body holds what the page gave.
  assert.equal(fleet.panel.querySelector('.adt-float__title').textContent,'통합 상태');
  panels.setMeta('fleet','30기');assert.equal(fleet.meta.textContent,'30기');
  toggles[1].click();
  assert.deepEqual([log.panel.hidden,toggles[1].getAttribute('aria-pressed'),panels.root.dataset.bottom],[false,'true','open']);
  fleet.panel.querySelector('.adt-float__close').click();
  assert.deepEqual([fleet.panel.hidden,toggles[0].getAttribute('aria-pressed')],[true,'false']);
  panels.destroy();assert.deepEqual([host.children.length,bar.children.length],[0,0]);
});

test("which panels are open is the operator's choice, kept per page in this browser",()=>{
  const storage=memory();
  const first=new ScenePanels({document:fakeDocument,host:new FakeElement('div'),toggles:new FakeElement('div'),page:'demo',storage});
  first.add({id:'fleet',title:'통합 상태',open:true});first.add({id:'events',title:'이벤트 기록',dock:'bottom',open:false});
  first.toggle('fleet');first.toggle('events');
  assert.deepEqual(readPanels(storage,'demo'),{fleet:false,events:true});
  const again=new ScenePanels({document:fakeDocument,host:new FakeElement('div'),toggles:new FakeElement('div'),page:'demo',storage});
  again.add({id:'fleet',title:'통합 상태',open:true});again.add({id:'events',title:'이벤트 기록',dock:'bottom',open:false});
  assert.deepEqual([again.isOpen('fleet'),again.isOpen('events')],[false,true],'the choice wins over the first default');
  const other=new ScenePanels({document:fakeDocument,host:new FakeElement('div'),toggles:null,page:'other',storage});
  other.add({id:'fleet',title:'통합 상태',open:true});assert.equal(other.isOpen('fleet'),true,'another page keeps its own');
  // Storage that refuses is no reason to fail.
  const blocked={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}};
  assert.deepEqual(readPanels(blocked,'demo'),{});assert.doesNotThrow(()=>writePanels(blocked,'demo',{fleet:true}));
  assert.equal(PANELS_KEY,'aerodt.panels.v1');
});

test('on a narrow scene the two side docks never meet: opening one side closes the other',()=>{
  const host=new FakeElement('div');host.clientWidth=900;
  const panels=new ScenePanels({document:fakeDocument,host,toggles:new FakeElement('div'),page:'narrow',storage:memory()});
  panels.add({id:'left',title:'왼쪽',dock:'left',open:true});panels.add({id:'right',title:'오른쪽',dock:'right',open:false});
  panels.add({id:'log',title:'기록',dock:'bottom',open:true});
  panels.set('right',true);
  assert.deepEqual(['left','right','log'].map(id=>panels.isOpen(id)),[false,true,true],'the bottom dock is not a side');
  host.clientWidth=1400;panels.set('left',true);
  assert.deepEqual(['left','right'].map(id=>panels.isOpen(id)),[true,true],'a wide scene keeps both');
});

test('a scene with its own tools at the top left starts the left dock under them',()=>{
  const panels=new ScenePanels({document:fakeDocument,host:new FakeElement('div'),page:'tools',storage:memory(),sceneTools:true});
  assert.equal(panels.root.dataset.tools,'top-left');
  assert.match(read('design_system/studio.css'),/\.adt-docks\[data-tools="top-left"\] \.adt-dock--left\{top:/);
});

test('credits: a page hands its elements to the sidebar while it is in sight, and takes them away when it leaves',()=>{
  const book=new CreditBook();
  assert.equal(book.empty,true);
  const box=new FakeElement('div');
  assert.equal(book.take({owner:'orbit_design',shown:true,nodes:[box],ion:true,lines:[]}),true);
  assert.deepEqual([book.empty,book.ion,book.entries().map(entry=>entry.owner)],[false,true,['orbit_design']]);
  book.take({owner:'drone',shown:true,nodes:[],ion:false,lines:[{label:'국토교통부 · V-World'}]});
  assert.equal(book.ion,true,'one page with ion content keeps the logo');
  book.take({owner:'orbit_design',shown:false});
  assert.deepEqual([book.ion,book.entries().map(entry=>entry.owner)],[false,['drone']]);
  assert.equal(book.take({shown:true}),false,'nobody named, nothing taken');
  // Without a real document the calls are quiet (unit tests build pages on a fake one).
  assert.doesNotThrow(()=>{showCredits(fakeDocument,'x',{nodes:[box]});hideCredits(fakeDocument,'x');});
  const events=[];const document={defaultView:{CustomEvent:class{constructor(type,init){Object.assign(this,{type},init);}}},dispatchEvent:event=>events.push(event)};
  showCredits(document,'orbit_design',{nodes:[box,null],ion:true});hideCredits(document,'orbit_design');
  assert.deepEqual(events.map(event=>[event.type,event.detail.owner,event.detail.shown,event.detail.nodes?.length]),
    [[CREDITS_EVENT,'orbit_design',true,1],[CREDITS_EVENT,'orbit_design',false,undefined]]);
});


function shellFixture(){
  const root=new FakeElement('div');root.hidden=true;
  const bar=new FakeElement('div');bar.className='studio-shell__bar';
  const title=new FakeElement('h1');title.setAttribute('data-studio-title','');
  const spacer=new FakeElement('span');spacer.className='studio-shell__spacer';
  const body=new FakeElement('div');body.setAttribute('data-studio-body','');
  bar.append(title,spacer);root.append(bar,body);
  // after() as the DOM has it, for the slots the shell puts beside the title.
  for(const node of [title,spacer])node.after=function(...nodes){
    const at=this.parent.children.indexOf(this)+1;for(const item of nodes)item.parent=this.parent;this.parent.children.splice(at,0,...nodes);};
  root.querySelector=selector=>({'[data-studio-title]':title,'[data-studio-body]':body,'.studio-shell__bar':bar}[selector]??null);
  bar.querySelector=selector=>selector==='.studio-shell__spacer'?spacer:null;
  return {root,bar,title,spacer,body};
}

test('only the full Home sheet covers the scene, never the arrival assembled behind it',async()=>{
  const {root}=shellFixture(),directory=new FakeElement('dialog');
  let frame;
  const shell=new StudioShell({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},root,directory,
    pages:{a:async host=>{frame=host.studioFrame;return {};}}});
  await shell.open({domain:'drone',label:'Flight'},{id:'a',opens:'a',label:'Pilot'});
  assert.equal(frame.coveredByHome(),false);
  directory.open=true;
  assert.equal(frame.coveredByHome(),true);
  directory.dataset.leaving='';
  assert.equal(frame.coveredByHome(),false,'load and paint the destination before the sheet dissolves');
  delete directory.dataset.leaving;
  assert.equal(frame.coveredByHome(),true,'a cancelled arrival returns to the directory');
  directory.open=false;
  assert.equal(frame.coveredByHome(),false);
  shell.destroy();
});

test("the studio frame gives each page its own two slots in the one bar, and a scene page fills the frame",async()=>{
  const {root,bar,body}=shellFixture();
  const seen={};
  const pages={a:async host=>{seen.a=host.studioFrame;host.studioFrame.views.append(new FakeElement('span'));host.studioFrame.scene();return {};},
    b:async host=>{seen.b=host.studioFrame;return {};}};
  const shell=new StudioShell({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},root,pages});
  assert.deepEqual(bar.children.map(node=>node.className),['','adt-bar__note','studio-shell__views','studio-shell__spacer','studio-shell__tools'],
    'views beside the title, tools at the end');
  await shell.open({domain:'satellite',label:'OrbitSim'},{id:'a',opens:'a',label:'궤도 설계'});
  assert.deepEqual([seen.a.key,root.dataset.layout,body.children[0].dataset.layout],['a','scene','scene']);
  assert.equal(shell.barViews.children.length,1);assert.equal(shell.barViews.children[0].children.at(-1).tagName?.toLowerCase(),'span');
  await shell.open({domain:'satellite',label:'OrbitSim'},{id:'b',opens:'b',label:'동기화 설정'});
  assert.equal(root.dataset.layout,undefined,'a page that is not a scene keeps its sheet');
  assert.deepEqual(shell.barViews.children.map(slot=>slot.hidden),[true,false],'only the page in sight shows its slots');
  shell.destroy();assert.deepEqual([shell.barViews.children.length,shell.barTools.children.length],[0,0]);
});

test('the frame and the panels follow the tokens: one bar height, the panel radius, no type under 12 px',()=>{
  const css=read('design_system/studio.css');
  assert.match(css,/#studio-shell \.studio-shell__bar\{[^}]*min-height:var\(--adt-bar-height\)/);
  assert.match(css,/#studio-shell\[data-layout="scene"\] \.studio-shell__body\{padding:0\}/);
  assert.match(css,/\.adt-float\{[^}]*border-radius:var\(--adt-radius-panel\)/);
  assert.doesNotMatch(css,/font-size:(?:[0-9]|1[01])(?:\.\d+)?px/);
  const still=css.replace(/@media\(prefers-reduced-motion:no-preference\)\{(?:[^{}]*\{[^{}]*\})*\s*\}/g,'');
  assert.match(css,/\.adt-float[^{]*\{animation:/);assert.doesNotMatch(still,/\.adt-float[^{]*\{[^}]*animation:/,'panels move only where motion is wanted');
});

test('a narrow design bar folds the real slots, restores them and detaches as soon as a flight opens',async()=>{
  const {root,bar,title,spacer}=shellFixture();
  let resize,observed,focus,opens=0;
  const callbacks=new Map();
  const doc={...fakeDocument,defaultView:{ResizeObserver:class{
    constructor(cb){resize=width=>cb([{target:bar,contentRect:{width}}]);}
    observe(target){observed=target;}disconnect(){observed=null;}
  }},addEventListener:(n,fn)=>callbacks.set(n,fn),removeEventListener:(n,fn)=>{if(callbacks.get(n)===fn)callbacks.delete(n);}};
  const button=new FakeElement('button');button.onclick=()=>opens++;
  const shell=new StudioShell({document:doc,root,pages:{routes:async host=>{host.studioFrame.views.append(button);return {};},vehicle_vdt:async()=>({})}});
  await shell.open({domain:'uam',id:'design_analysis'},{id:'routes',opens:'routes'});
  assert.equal(observed,bar);
  resize(1450);
  const {barViews,barTools}=shell;
  assert.deepEqual(bar.children.filter(node=>node!==shell.note),[title,barViews,spacer,barTools]);
  resize(840);
  const find=name=>bar.children.find(el=>el.className.split(' ').includes(name));
  const trigger=find('studio-tools-toggle'),menu=find('studio-tools-popover');
  assert.ok(trigger&&menu);
  assert.equal(menu.hidden,true);
  assert.equal(barViews.parent,menu);assert.equal(barTools.parent,bar);
  trigger.focus=()=>{focus=trigger;};
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');assert.equal(menu.hidden,false);
  assert.ok(barViews.children[0].children.includes(button));
  button.click();assert.equal(opens,1);
  menu.onkeydown({key:'Escape',target:menu,preventDefault(){},stopPropagation(){}});
  assert.equal(trigger.getAttribute('aria-expanded'),'false');assert.equal(menu.hidden,true);assert.equal(focus,trigger);
  resize(470);assert.equal(barTools.parent,menu);
  trigger.click();callbacks.get('pointerdown')({target:title});
  assert.equal(menu.hidden,true);assert.ok(!callbacks.has('pointerdown'));
  resize(1460);assert.deepEqual(bar.children.filter(node=>node!==shell.note),[title,barViews,spacer,barTools]);
  resize(530);find('studio-tools-toggle').click();
  await shell.open({domain:'uam',id:'flight_test_twin'},{id:'vdt',opens:'vehicle_vdt'});
  assert.equal(observed,null);
  assert.deepEqual(bar.children.filter(node=>node!==shell.note),[title,barViews,spacer,barTools]);
  assert.equal(callbacks.has('pointerdown'),false);
  assert.equal(barViews.children[0].hidden,true);assert.equal(barViews.children[1].hidden,false);
  await shell.open({domain:'uam',id:'design_analysis'},{id:'map',opens:'routes'});
  assert.deepEqual(bar.children.filter(node=>node!==shell.note),[title,barViews,spacer,barTools]);
  shell.destroy();
});

test('a covered studio forwards its own preparation to the card until the first frame, never to the next visit',async()=>{
  const {root}=shellFixture(),seen=[],view=Promise.withResolvers();
  let report,settled=false;
  const pages={flight:async host=>{
    report=host.studioFrame.loadProgress;
    assert.equal(host.studioFrame.loadingWords.model,'3D 모델 불러오는 중');
    report?.(.4,'Model');
    return {firstView:view.promise};
  }};
  const shell=new StudioShell({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},root,pages});
  const opened=shell.open({domain:'drone',id:'flight_sim'},{id:'fly',opens:'flight',label:'Flight'},
    {covered:true,onProgress:(n,label)=>seen.push([n,label])}).then(()=>{settled=true;});
  try{
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(seen.some(([share,label])=>share>0&&share<1&&label==='Model'));
    assert.equal(settled,false);
    report(.8,'Scene');
    assert.equal(seen.at(-1)[1],'Scene');
    view.resolve();await opened;
    const count=seen.length;
    report(.9,'Late');assert.equal(seen.length,count);
  }finally{view.resolve();shell.destroy();}
});

test('a selected model reaches the first page build without modifying the catalog',async()=>{
  const {root}=shellFixture(),seen=[];
  const pages={flight:async(host,item,initialModel)=>{seen.push([item.id,initialModel]);return {};}};
  const shell=new StudioShell({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},root,pages});
  const item=Object.freeze({id:'fly',opens:'flight',label:'비행'});
  try{
    await shell.open({domain:'drone',id:'flight_sim'},item,{initialModel:'camera'});
    assert.deepEqual(seen,[['fly','camera']]);
  }finally{shell.destroy();}
});

test('a setup opened over the map returns to its caller and ignores a late selection',async()=>{
  const {root}=shellFixture(),calls=[];
  let ready;
  const shell=new StudioShell({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},root,
    pages:{vehicle_vdt:()=>new Promise(done=>{ready=done;})},onBack:()=>calls.push('directory')});
  const item={id:'vdt',opens:'vehicle_vdt'},solution={domain:'uam',id:'flight_test_twin'};
  const visit={onReady:()=>calls.push('configure'),returnTo:()=>calls.push('map'),backLabel:'기체 비행'};
  const first=shell.open(solution,item,visit);await Promise.resolve();shell.returnToDirectory();
  ready({});await first;assert.deepEqual(calls,['map']);
  await shell.open(solution,item,visit);shell.returnToDirectory();
  await shell.open(solution,item);
  assert.equal(shell.above().address,'#/uam/flight_map/plan','without a caller a flight goes up to 임무 생성');
  assert.deepEqual(calls,['map','configure','map']);
  shell.destroy();
});
