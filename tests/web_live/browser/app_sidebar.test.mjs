import {platformWebResource} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {AppSidebar,sidebarGroups,readCollapsed,SIDEBAR_DOMAINS,SIDEBAR_KEY} from '../../../platform/web/shell/app_sidebar.js';
import {AppTopbar} from '../../../platform/web/shell/app_topbar.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');
const catalog={solutions:[
  {id:'learning_lab',domain:'uam',order:4,state:'ready',entry:'planned',label:'AILabs',stages:[]},
  {id:'design_analysis',domain:'uam',order:1,state:'ready',entry:'modes',label:'OpsSim',stages:[{id:'modes',items:[
    {id:'vertiport',label:'VertiSim',opens:'vertiport',state:'ready'},{id:'operations',label:'가상 통합 운용',opens:'operations',state:'ready'}]}]},
  {id:'flight_test_twin',domain:'uam',order:2,state:'needs_link',entry:'modes',label:'VehicleTwin',stages:[{id:'link',items:[
    {id:'link_test',label:'동기화 설정',opens:'link_test',state:'ready'},{id:'residual',label:'모델 비교',state:'planned'}]}]},
  {id:'flight_sim',domain:'drone',order:1,state:'ready',entry:'modes',label:'DroneSim',stages:[]},
  {id:'ai_labs',domain:'drone',order:2,state:'ready',entry:'modes',label:'AI Labs',stages:[]},
  // Each home domain's Library runs in the library domain and is listed last under its card.
  {id:'uam',domain:'library',home_domain:'uam',order:90,state:'ready',entry:'studio',label:'Library',stages:[]},
  {id:'drone',domain:'library',home_domain:'drone',order:90,state:'ready',entry:'studio',label:'Library',stages:[]},
]};
function railButton(id,label){
  const button=new FakeElement('button');button.id=id;button.setAttribute('id',id);button.className='rail-button';
  const span=new FakeElement('span');span.textContent=label;button.append(span);return button;
}

test("the sidebar lists a domain's solutions in catalogue order, each with its studios",()=>{
  const groups=sidebarGroups(catalog,'uam');
  assert.deepEqual(groups.map(group=>group.solution.id),['design_analysis','flight_test_twin','learning_lab','uam']);
  assert.deepEqual(groups[0].items.map(row=>[row.item.id,row.open]),[['vertiport',true],['operations',true]]);
  assert.deepEqual(groups[1].items.map(row=>[row.item.id,row.open]),[['link_test',true],['residual',false]],'a planned studio is listed, not opened');
  assert.equal(groups[2].open,false,'a planned solution is listed, not opened');
  // By home domain (ADR 20261203_home_domains): Drone lists DroneSim and AI Labs, then its own Library.
  assert.deepEqual(sidebarGroups(catalog,'drone').map(group=>[group.solution.domain,group.solution.id]),[['drone','flight_sim'],['drone','ai_labs'],['library','drone']]);
});

test('the original credit button belongs below Home on a phone map and returns when the surface changes',()=>{
 const root=new FakeElement('nav'),camera=new FakeElement('nav'),home=new FakeElement('button');
 const button=new FakeElement('button'),body=new FakeElement('body');
 Object.defineProperty(button,'parentNode',{get:()=>button.parent});
 root.append(button);camera.append(home);body.dataset.workspaceMode='operations';
 const document={body,getElementById:id=>({camera,reset:home})[id]};
 const s=Object.assign(Object.create(AppSidebar.prototype),{root,document,creditButton:button,
   context:{surface:'map'},collapsed:true,phoneCredits:{matches:true}});
 s.dockCredits();s.dockCredits();assert.deepEqual(camera.children,[home,button]);
 s.collapsed=false;s.dockCredits();assert.equal(button.parentNode,root);
 s.collapsed=true;s.dockCredits();assert.equal(button.parentNode,camera);
 s.phoneCredits.matches=false;s.dockCredits();assert.equal(button.parentNode,root);
 document.fullscreenElement=document.documentElement={};
 s.dockCredits();assert.equal(button.parentNode,root,'fullscreen uses the same desktop sidebar');
 s.phoneCredits.matches=true;s.dockCredits();assert.equal(button.parentNode,camera);
 s.context.surface='studio';s.dockCredits();assert.equal(button.parentNode,root);
 s.context.surface='map';camera.hidden=true;s.dockCredits();assert.equal(button.parentNode,root);
});

test('the browser can fill the screen without a second toolbar, playback gutter or flight layout',()=>{
 for(const file of ['shell/app_sidebar.css','flight_control_bar.css','scenario_control.css','domains/drone/drone_studio.css','domains/uam/vehicle_vdt/flight_sim.css']){
   assert.doesNotMatch(read(file),/data-sim-screen|--playback-tools-width|--sim-top/,file);
 }
 assert.match(read('scenario_control.css'),/@container day-console \(max-width:241px\)\{[^@]*\.sc-summary\{display:none\}/);
});

test('flight credits follow touch controls independently of browser fullscreen',()=>{
 const root=new FakeElement('nav'),bar=new FakeElement('header');
 const button=new FakeElement('button'),body=new FakeElement('body');
 Object.defineProperty(button,'parentNode',{get:()=>button.parent});
 root.append(button);
 let sticks=true;
 const studio={hidden:false,querySelector:sel=>sel.includes('data-touch')?(sticks?{}:null):bar};
 const document={body,getElementById:id=>id==='studio-shell'?studio:null};
 const s=Object.assign(Object.create(AppSidebar.prototype),{root,document,creditButton:button,
   context:{surface:'studio'},flightCredits:{matches:true}});
 s.dockCredits();assert.equal(button.parentNode,bar);
 sticks=false;s.dockCredits();assert.equal(button.parentNode,root);
 document.fullscreenElement=document.documentElement={};
 s.dockCredits();assert.equal(button.parentNode,root);
 sticks=true;s.dockCredits();assert.equal(button.parentNode,bar);
 studio.hidden=true;s.dockCredits();assert.equal(button.parentNode,root);
});

test('the fold is a browser-local preference, folded at first only on narrow screens',()=>{
  const storage=value=>({getItem:key=>key===SIDEBAR_KEY?value:null});
  assert.equal(readCollapsed(storage('collapsed'),1920),true);
  assert.equal(readCollapsed(storage('expanded'),900),false);
  assert.equal(readCollapsed(storage(null),1280),true);
  assert.equal(readCollapsed(storage(null),1920),false);
  assert.equal(readCollapsed(storage(null),1000),true);
  assert.equal(readCollapsed({getItem(){throw new Error('blocked');}},1280),true,'blocked storage still decides');
});

test('AAM, Drone and Satellite carry the sidebar',()=>{
  assert.deepEqual([...SIDEBAR_DOMAINS],['uam','drone','satellite']);
});

// On a map the rail's tools stand in the map's bar (shell/app_topbar.js), no longer as rows under the workspace's row.
test('a bar button on a map presses the rail button it stands for, so the rail keeps its handlers and open marks',()=>{
  const bar=new AppTopbar({document:fakeDocument,window:{}});
  const button=railButton('mode-simulation','시뮬레이션 설정');button.setAttribute('aria-expanded','true');
  let pressed=0;button.onclick=()=>pressed++;
  const node=bar.mirror(button,'tool');bar.paintTool(node,button);
  assert.equal(node.getAttribute('data-for'),'mode-simulation');
  assert.equal(node.getAttribute('aria-pressed'),'true','an open tool shows as pressed');
  assert.equal(node.getAttribute('data-active'),'true');
  assert.equal(node.textContent,'시뮬레이션 설정');
  node.click();assert.equal(pressed,1);
});

test('the app shows the sidebar beside studios and map workspaces, in place of the rail',()=>{
  const app=read('app.js'),css=read('shell/app_sidebar.css'),html=read('index.html'),shell=read('shell/studio_shell.js');
  assert.match(app,/new AppSidebar\(/);
  assert.match(app,/onOpen:\(solution,item\)=>appSidebar\?\.show\(\{surface:'studio',solution,item\}\)/,'a studio carries it');
  assert.match(app,/appSidebar\?\.show\(mapContext\)/,'a map workspace carries it');
  assert.match(app,/mainWorkspace\.rail=\{getBoundingClientRect:/,'the work page is laid out beside it');
  assert.match(shell,/this\.onOpen\?\.\(solution,item\)/);
  assert.match(css,/body\[data-app-sidebar\]\[data-app-surface="map"\] #rail\{display:none\}/,'the rail it stands in for is hidden');
  assert.match(css,/body\[data-app-sidebar\] #studio-shell\{left:var\(--app-sidebar-width\)/,'studios start beside it');
  assert.ok(html.indexOf('shell/app_sidebar.css')>html.indexOf('workspace_tools.css'),'its rules follow the map-workspace rules');
  assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b(?![\w-])|rgba?\(/,'tokens only');
});

const displayModule=()=>import('../../../platform/web/shell/simulation_display.js');
function screenHarness(reject=false){
  const document=new EventTarget(),attrs=new Map(),host={append(button){this.button=button;}};
  document.body={dataset:{}};
  document.createElement=()=>({setAttribute(k,v){attrs.set(k,v);},remove(){},focus(){this.focused=true;}});
  const change=()=>document.dispatchEvent(new Event('fullscreenchange'));
  document.documentElement={lang:'ko',async requestFullscreen(){
    if(reject)throw Error('not permitted');
    document.fullscreenElement=this;change();
  }};
  document.exitFullscreen=async()=>{document.fullscreenElement=null;change();};
  return {document,host,attrs};
}
test('a single scene fills the document, exits with browser Esc, restores focus, and leaves foreign fullscreen alone',async()=>{
  const {SimulationDisplay}=await displayModule();
  const {host,document,attrs}=screenHarness();
  const screen=new SimulationDisplay(document,host);
  assert.equal(attrs.get('aria-label'),'전체 화면');
  await host.button.onclick();
  assert.equal(document.fullscreenElement,document.documentElement);
  assert.equal(document.body.dataset.simScreen,undefined,'fullscreen does not change the workspace layout');
  assert.equal(attrs.get('aria-pressed'),'true');
  await document.exitFullscreen();
  assert.equal(document.body.dataset.simScreen,undefined);
  assert.equal(host.button.focused,true);
  const video=document.fullscreenElement={};
  screen.destroy();assert.equal(document.fullscreenElement,video);
});
test('a refused request leaves the toolbar in place, with a working retry and no Escape handler',async()=>{
  const {SimulationDisplay}=await displayModule();
  const {host,document,attrs}=screenHarness(true);
  const screen=new SimulationDisplay(document,host);
  await host.button.onclick();
  assert.equal(attrs.get('aria-pressed'),'false');
  assert.equal(document.body.dataset.simScreen,undefined);
  assert.match(host.button.title,/전체 화면/);
  const escape=Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'});
  document.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented,false);
  document.documentElement.requestFullscreen=async function(){document.fullscreenElement=this;};
  await host.button.onclick();assert.equal(attrs.get('aria-pressed'),'true');
  await host.button.onclick();assert.equal(document.fullscreenElement,null);
  screen.destroy();
});
test('without browser fullscreen the button cannot open a simulated layout',async()=>{
  const {SimulationDisplay}=await displayModule();
  const {host,document,attrs}=screenHarness();
  delete document.documentElement.requestFullscreen;
  const screen=new SimulationDisplay(document,host);
  assert.equal(host.button.disabled,true);
  assert.equal(attrs.get('aria-pressed'),'false');
  assert.equal(document.body.dataset.simScreen,undefined);
  screen.destroy();
});
test('a late fullscreen grant cannot cover the next studio, every screen command has a distinct named icon and help',async()=>{
  const {SimulationDisplay,DISPLAY_ACTIONS}=await displayModule();
  const {ICON_NAMES}=await import('../../../platform/web/shell/icons.js');
  for(const action of Object.values(DISPLAY_ACTIONS)){
    assert.ok(ICON_NAMES.includes(action.icon)&&action.icon!=='dot',action.icon);
    for(const lang of ['ko','en'])assert.ok(action[lang].every(Boolean));
  }
  const {host,document}=screenHarness(),grant=Promise.withResolvers();
  document.documentElement.requestFullscreen=async()=>{await grant.promise;document.fullscreenElement=document.documentElement;};
  const screen=new SimulationDisplay(document,host);
  const pending=host.button.onclick();screen.destroy();grant.resolve();await pending;
  assert.ok(!document.fullscreenElement);assert.equal(document.body.dataset.simScreen,undefined);
});


test('every enabled OpsSim and VehicleTwin route has a named line icon, with no fallback dot',async()=>{
  const {ICON_NAMES}=await import(new URL('shell/icons.js',web).href);
  const {homeCardText}=await import(new URL('shell/home_language.js',web).href);
  for(const id of ['design_analysis','flight_test_twin']){
    const solution=JSON.parse(readFileSync(new URL('../../solutions/aam/profiles/'+id+'/solution.json',web),'utf8'));
    for(const item of [solution,...solution.stages.flatMap(s=>s.items).filter(item=>item.state==='ready')]){
      assert.ok(ICON_NAMES.includes(item.icon)&&item.icon!=='dot',item.id+' '+item.icon);
      for(const language of ['ko','en']) assert.ok(homeCardText(language,solution,item===solution?null:item)[0]);
    }
  }
});


test('Escape delivered to a native simulation exits only when a modal is not on top',async()=>{
  const {SimulationDisplay}=await displayModule();
  const {host,document}=screenHarness();
  const display=new SimulationDisplay(document,host);
  await display.enter();
  const escape=()=>document.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'}));
  document.querySelector=()=>({});escape();
  assert.equal(document.fullscreenElement,document.documentElement);
  document.querySelector=()=>null;escape();await Promise.resolve();
  assert.equal(document.fullscreenElement,null);
  assert.equal(host.button.focused,true);display.destroy();
});

test('a local flyout gets the first Escape while the simulation fills the screen',async()=>{
  const {SimulationDisplay}=await displayModule();
  const {host,document}=screenHarness();
  const screen=new SimulationDisplay(document,host);
  await host.button.onclick();
  let handled=false;
  screen.escape({key:'Escape',target:{closest:q=>q.includes('data-escape-local')?{}:null},
    preventDefault:()=>handled=true,stopImmediatePropagation(){}});
  assert.equal(handled,false);assert.equal(document.fullscreenElement,document.documentElement);
  screen.destroy();
});


test('the folded flight shortcut uses its task icon and name without the packaging name',async()=>{
  const {AppSidebar}=await import(new URL('shell/app_sidebar.js',web).href);
  const bar=new AppSidebar({document:fakeDocument,window:{},storage:null});
  const group=sidebarGroups(catalog,'uam')[1], icons=[];
  bar.icon=name=>{icons.push(name);return new FakeElement('svg');};
  const row=bar.row(group,{id:'vdt',opens:'vehicle_vdt',icon:'plane'},
      {open:true,label:'비행체 성능 시험',product:'VehicleTwin',icon:'yoke'},'results');
  assert.equal(row.querySelector('button').getAttribute('title'),'비행체 성능 시험');
  assert.deepEqual(icons,['yoke']);
});

test('the integrated sidebar links to aircraft test history without a duplicate mode selector',async()=>{
  const {AppSidebar}=await import(new URL('shell/app_sidebar.js',web).href);
  const calls=[],bar=new AppSidebar({document:fakeDocument,window:{},storage:null,
    onOpenMode:(_solution,item,target)=>calls.push([item.id,target])});
  const group={solution:{id:'flight_test_twin'},modes:true};
  bar.icon=()=>new FakeElement('svg');
  const row=bar.row(group,{id:'vdt',opens:'vehicle_vdt'},
    {open:true,label:'비행체 성능 시험 결과',icon:'yoke',history:true},'results');
  row.querySelector('button').click();
  assert.deepEqual(calls,[['vdt','tests']]);
});
