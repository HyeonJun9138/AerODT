import {platformWebResource} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {readCollapsed,solutionOf,SIDEBAR_KEY} from '../../../platform/web/shell/app_sidebar.js';
import {AppTopbar} from '../../../platform/web/shell/app_topbar.js';
import {pageBack,sidebarPlace,sidebarSections} from '../../../platform/web/domains/workspace_tasks.js';
import {solutionCatalog} from './solution_profiles.mjs';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');
const catalog=solutionCatalog();
test('the sidebar reuses the loading marks instead of transferring two extra PNGs',()=>{
  const markup=read('index.html'),source=read('shell/app_sidebar.js');
  for(const logo of ['aerodt-1520.webp','aerodt-on-dark-1520.webp']){
    assert.ok(markup.includes(logo));
    assert.ok(source.includes(logo));
  }
});
function railButton(id,label){
  const button=new FakeElement('button');button.id=id;button.setAttribute('id',id);button.className='rail-button';
  const span=new FakeElement('span');span.textContent=label;button.append(span);return button;
}



const pageOf=(id,item,domain='uam')=>{
  const solution=catalog.solutions.find(entry=>entry.id===id&&entry.domain===domain);
  return {solution,item:solution.stages.flatMap(stage=>stage.items).find(entry=>entry.id===item)};
};

test('AAM has one list: every page once, under four headings, and one row for all of 연구실',()=>{
  const names=language=>sidebarSections(catalog,'aam',language).map(({title,rows})=>[title,...rows.map(row=>row.label)]);
  assert.deepEqual(names('ko'),[['비행 시뮬레이션','임무 생성','비행 기록'],['운용','실시간 모니터링','다중 운용','운항 결과'],
    ['설계','기체','버티포트','항로','통신 범위','관제 규칙'],['연구실','시험 화면']]);
  assert.deepEqual(names('en')[0],['Flight simulation','New flight','Flight records']);
  // 연구실 has its row only where this browser has opened it before, or while one of its rooms is open.
  assert.ok(!sidebarSections(catalog,'aam','ko',{lab:false}).some(({id})=>id==='lab'));
  assert.equal(sidebarSections(catalog,'aam','ko',{lab:false,...pageOf('flight_lab','tunnel')}).at(-1).rows[0].label,'가상 풍동');
  assert.deepEqual(sidebarSections(null,'aam'),[]);assert.deepEqual(sidebarSections(catalog,'cinema'),[]);
});

test('the open page has its row, whichever way it was opened, and only an inner page has a way back',()=>{
  const rows=sidebarSections(catalog,'aam','ko').flatMap(section=>section.rows);
  const at=(id,item,panel=null,domain='uam')=>{
    const page=pageOf(id,item,domain),key=sidebarPlace(rows,{...page,panel});
    return [rows.find(row=>row.key===key)?.label,pageBack('ko',page.solution,page.item)?.label??null];
  };
  assert.deepEqual(at('flight_map','plan'),['임무 생성',null]);
  assert.deepEqual(at('flight_sim','fly',null,'drone'),['임무 생성','임무 생성']);
  assert.deepEqual(at('flight_test_twin','vdt','together'),['임무 생성','임무 생성']);
  assert.deepEqual(at('flight_map','records'),['비행 기록',null]);
  assert.deepEqual(at('flight_design','control'),['기체',null]);
  assert.deepEqual(at('design_analysis','operations','multi'),['다중 운용',null]);
  assert.deepEqual(at('design_analysis','operations','analysis'),['운항 결과',null]);
  assert.deepEqual(at('design_analysis','operations_watch'),['실시간 모니터링',null]);
  assert.deepEqual(at('flight_lab','tunnel'),['시험 화면','연구실']);
  assert.equal(solutionOf(pageOf('flight_design','shape').solution),'aam');
});

test('every page carries the sidebar, also one opened by its address alone, and the scene is never clipped for its corner',()=>{
  const app=read('app.js'),css=read('shell/frame.css'),html=read('index.html');
  assert.match(app,/onOpen:\(solution,item,panel\)=>appSidebar\?\.show\(\{surface:'studio',solution,item,panel\}\)/);
  assert.match(app,/appSidebar\?\.show\(mapContext\)/);
  for(const entry of ['aircraft_analysis/ui/entry.js','integrated_operations/ui/comm_studio/entry.js'])
    assert.match(readFileSync(new URL('../../solutions/aam/'+entry,web),'utf8'),/lonePage\(\{/,entry);
  assert.match(css,/\.adt-nav::after\{[^}]*radial-gradient/,'the corner is drawn over the stage');
  assert.match(css,/body\[data-app-sidebar\] #studio-shell\{left:var\(--app-sidebar-width\)\}/);
  assert.ok(html.indexOf('shell/frame.css')>html.indexOf('shell/app_sidebar.css'));
  assert.doesNotMatch(css,/backdrop-filter|transition:left/);
});

test('the browser can fill the screen without a second toolbar, playback gutter or flight layout',()=>{
 for(const file of ['shell/app_sidebar.css','flight_control_bar.css','scenario_control.css','domains/drone/drone_studio.css','domains/uam/vehicle_vdt/flight_sim.css']){
   assert.doesNotMatch(read(file),/data-sim-screen|--playback-tools-width|--sim-top/,file);
 }
 assert.match(read('scenario_control.css'),/@container day-console \(max-width:241px\)\{[^@]*\.sc-summary\{display:none\}/);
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


