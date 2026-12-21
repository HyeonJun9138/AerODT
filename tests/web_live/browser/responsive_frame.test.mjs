import {browserResourceFile} from './web_resource_paths.mjs';
// Phones, tablets and every resolution (2026-12-16 user request "모바일 버전 화면에도 적용될 수 있게, 다양한 해상도"): the
// shared frame on a phone. The sidebar steps off the screen and leaves a menu button and the credit line; the panels
// over a scene share one sheet at the bottom, one at a time; a studio bar that runs out of line moves its views and tools
// into its menu, and the map's bar gathers its window buttons; a finger held on a control shows its name.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {miniDocument,build,miniEvent} from './shell_dom.mjs';
import {ScenePanels,PHONE_QUERY,SHEET_QUERY} from '../../../platform/web/shell/scene_panels.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {installTooltips,LONG_PRESS_MS} from '../../../platform/web/shell/tooltip.js';
import {sceneInsets} from '../../../solutions/aam/integrated_operations/ui/studio_kit.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(browserResourceFile('/static/'+ name),'utf8');
function memory(){
  const values=new Map();
  return {getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value)),values};
}
// A document whose window answers media queries as a phone held upright does.
const phoneDocument=(queries=[PHONE_QUERY,SHEET_QUERY])=>({...fakeDocument,
  defaultView:{matchMedia:query=>({matches:queries.includes(query)})}});

test('on a phone the panels share one sheet: the first one open keeps it, opening another puts the rest away',()=>{
  const host=new FakeElement('div'),bar=new FakeElement('div'),storage=memory();
  const panels=new ScenePanels({document:phoneDocument(),host,toggles:bar,page:'phone',storage});
  const tools=panels.add({id:'tools',title:'도구',dock:'left',open:true});
  const detail=panels.add({id:'detail',title:'상세',dock:'right',open:true});
  const log=panels.add({id:'log',title:'기록',dock:'bottom',open:true});
  const player=panels.add({id:'player',title:'재생',dock:'bottom',fixed:true});
  assert.deepEqual([tools.open,detail.open,log.open,player.open],[true,false,false,true],'the first panel keeps the sheet; a fixed one always stands');
  assert.equal(panels.phone(),true);assert.equal(panels.sheet(),true);
  detail.toggle.click();
  assert.deepEqual([tools.open,detail.open,log.open,player.open],[false,true,false,true],'the one asked for takes the sheet');
  assert.equal(JSON.parse(storage.getItem('aerodt.panels.v1')).phone.tools,undefined,'giving way is not the operator closing it');
  panels.destroy();
});

test('a phone on its side also shows one panel at a time, beside the scene rather than in a sheet',()=>{
  const host=new FakeElement('div'),bar=new FakeElement('div');
  const panels=new ScenePanels({document:phoneDocument([PHONE_QUERY]),host,toggles:bar,page:'side',storage:memory()});
  const left=panels.add({id:'left',title:'왼쪽',dock:'left',open:true});
  const right=panels.add({id:'right',title:'오른쪽',dock:'right',open:true});
  assert.deepEqual([left.open,right.open,panels.sheet()],[true,false,false]);
  panels.destroy();
});

test('on a desktop the panels are unchanged: both docks open, no sheet',()=>{
  const host=new FakeElement('div'),bar=new FakeElement('div');
  host.clientWidth=1600;
  const panels=new ScenePanels({document:phoneDocument([]),host,toggles:bar,page:'desk',storage:memory()});
  const left=panels.add({id:'left',title:'왼쪽',dock:'left',open:true});
  const right=panels.add({id:'right',title:'오른쪽',dock:'right',open:true});
  assert.deepEqual([left.open,right.open,panels.phone(),panels.sheet()],[true,true,false,false]);
  panels.destroy();
});

test('in the sheet a drawing is framed into what is left above the sheet, whichever dock its panel belongs to',()=>{
  const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  const scene={getBoundingClientRect:()=>rect(0,52,390,792)};
  const panel=(top,height)=>({hidden:false,getBoundingClientRect:()=>rect(8,top,374,height)});
  const panels={root:{hidden:false,dataset:{left:'closed',right:'open',bottom:'closed'}},docks:{},sheet:()=>true,
    panels:new Map([['detail',{dock:'right',open:true,panel:panel(500,302)}]])};
  assert.deepEqual(sceneInsets(scene,{panels}),{left:0,right:0,top:0,bottom:844-500+12});
});

function shellFixture(){
  const root=new FakeElement('div');root.hidden=true;
  const bar=new FakeElement('div');bar.className='studio-shell__bar';
  const title=new FakeElement('h1');title.setAttribute('data-studio-title','');
  const spacer=new FakeElement('span');spacer.className='studio-shell__spacer';
  const body=new FakeElement('div');body.setAttribute('data-studio-body','');
  bar.append(title,spacer);root.append(bar,body);
  for(const node of [title,spacer])node.after=function(...nodes){
    const at=this.parent.children.indexOf(this)+1;for(const item of nodes)item.parent=this.parent;this.parent.children.splice(at,0,...nodes);};
  root.querySelector=selector=>({'[data-studio-title]':title,'[data-studio-body]':body,'.studio-shell__bar':bar}[selector]??null);
  bar.querySelector=selector=>selector==='.studio-shell__spacer'?spacer:null;
  return {root,bar,title,spacer,body};
}

test("a page whose bar runs out of line moves its views and tools into the bar's menu, and back once the bar is wide enough",async()=>{
  const {root,bar,title,spacer}=shellFixture();
  let fire=null;const watched=[];
  const doc={...fakeDocument,addEventListener(){},removeEventListener(){},defaultView:{ResizeObserver:class{
    constructor(callback){fire=()=>callback([]);}observe(target){watched.push(target);}disconnect(){watched.length=0;}}}};
  const chip=new FakeElement('button');
  const shell=new StudioShell({document:doc,root,pages:{link_test:async host=>{host.studioFrame.tools.append(chip);return {};}}});
  await shell.open({domain:'uam',id:'flight_test_twin'},{id:'link_test',opens:'link_test'});
  const {barViews,barTools}=shell;
  assert.deepEqual(watched,[bar,barViews,barTools],'the bar and both slots are watched');
  // A phone: the line needs 560 px and the bar has 390.
  Object.assign(bar,{clientWidth:390,scrollWidth:560});Object.assign(barViews,{clientWidth:80,scrollWidth:80});
  fire();
  const menu=bar.children.find(node=>node.className==='studio-tools-popover');
  assert.ok(menu,'the menu stands in the bar');
  assert.deepEqual([barViews.parent,barTools.parent],[menu,menu]);
  assert.equal(barTools.children[0].children[0],chip,'the same controls, not copies');
  Object.assign(bar,{clientWidth:500});fire();
  assert.equal(barTools.parent,menu,'still short of what the line needed');
  Object.assign(bar,{clientWidth:600,scrollWidth:600});fire();
  assert.deepEqual(bar.children,[title,barViews,spacer,barTools],'wide again, everything is back in the line');
  shell.destroy();
});

test("a flight room keeps its own narrow bar: its slots are not watched",async()=>{
  const {root}=shellFixture();
  const watched=[];
  const doc={...fakeDocument,addEventListener(){},removeEventListener(){},defaultView:{ResizeObserver:class{
    observe(target){watched.push(target);}disconnect(){}}}};
  const shell=new StudioShell({document:doc,root,pages:{drone_flight:async()=>({})}});
  await shell.open({domain:'drone',id:'flight_sim'},{id:'fly',opens:'drone_flight'});
  assert.deepEqual(watched,[]);
  shell.destroy();
});

test('on a touch screen a finger held on a control shows its name, and that hold does not also press it',()=>{
  const document=miniDocument();
  const timers=[];
  const window={innerWidth:390,innerHeight:844,setTimeout:(callback,ms)=>timers.push({callback,ms}),
    clearTimeout:id=>{if(timers[id-1])timers[id-1].callback=null;},requestAnimationFrame:callback=>{callback();return 1;},
    addEventListener(){},removeEventListener(){}};
  document.defaultView=window;
  const button=build(document,['button',{title:'시뮬레이션 설정','aria-label':'시뮬레이션 설정'},['svg',{}]]);
  const map=build(document,['canvas',{}]);
  document.body.append(button,map);
  const stop=installTooltips({document,window});
  const bubble=document.getElementById('adt-tip');
  const event=(type,target=button,props={})=>({...miniEvent(type,{target,pointerType:'touch',clientX:20,clientY:20,...props}),
    composedPath:()=>[target,document.body,document.documentElement,document]});
  const run=ms=>{for(const timer of timers.filter(entry=>entry.ms===ms&&entry.callback)){const callback=timer.callback;timer.callback=null;callback();}};
  document.dispatchEvent(event('pointerdown'));
  run(LONG_PRESS_MS);
  assert.equal(bubble.hidden,false,'the name shows while the finger rests');
  assert.equal(bubble.textContent,'시뮬레이션 설정');
  document.dispatchEvent(event('pointerup'));
  const click=event('click');document.dispatchEvent(click);
  assert.equal(click.defaultPrevented,true,'the hold does not press the button');
  run(600);run(1400);
  assert.equal(bubble.hidden,true,'the name goes a moment later');
  // A finger that moves is scrolling, not asking.
  document.dispatchEvent(event('pointerdown'));
  document.dispatchEvent(event('pointermove',button,{clientX:60,clientY:20}));
  run(LONG_PRESS_MS);
  document.dispatchEvent(event('pointerup'));
  const tap=event('click');document.dispatchEvent(tap);
  assert.equal(tap.defaultPrevented,false,'a tap is a tap');
  // A dialog can return focus on tap. It must not leave a tooltip covering the instruments.
  const matches=button.matches.bind(button);
  button.matches=s=>s===':focus-visible'||matches(s);
  document.dispatchEvent(event('focusin'));
  assert.equal(button.getAttribute('title'),'시뮬레이션 설정');
  document.dispatchEvent(event('keydown',button,{key:'Tab'}));
  document.dispatchEvent(event('focusin'));
  assert.equal(button.getAttribute('title'),null,'keyboard focus still borrows the title');
  document.dispatchEvent(event('focusout'));
  // Nothing named under the finger (the map): nothing waits.
  const before=timers.length;
  document.dispatchEvent(event('pointerdown',map));
  assert.equal(timers.length,before);
  stop();
});

test('the phone frame: the sidebar steps off as a drawer, the bars leave its button room, the panels form one sheet',()=>{
  const sidebar=read('shell/app_sidebar.css'),studio=read('design_system/studio.css'),base=read('design_system/base.css');
  const phone=sidebar.slice(sidebar.indexOf('@media (max-width:640px),(max-height:500px) and (pointer:coarse){'));
  assert.ok(phone.length>0,'a phone block in the sidebar sheet');
  assert.match(phone,/--app-sidebar-width:0px;--app-menu-width:44px/);
  assert.match(phone,/\.app-sidebar\[data-collapsed="true"\]\{width:0;overflow:visible;align-items:flex-start;/,'folded it has no width of its own');
  assert.match(phone,/>:not\(\.app-sidebar__head,\.app-sidebar__credit\)\{display:none\}/,'only the menu button and the credit line stay');
  assert.match(phone,/\[data-app-sidebar="expanded"\]::after\{[^}]*background:var\(--adt-color-scrim\)/,'unfolded over a scrim');
  assert.match(phone,/:is\(\.app-topbar,#studio-shell \.studio-shell__bar\)\{padding-left:var\(--app-menu-width\)\}/);
  assert.match(phone,/--app-credit-room:34px/);
  const sheet=studio.slice(studio.indexOf('@media (max-width:640px){'));
  assert.match(sheet,/\.adt-docks\{inset:auto 8px calc\(8px \+ var\(--app-credit-room,0px\)\);display:flex;flex-direction:column;justify-content:flex-end;/);
  assert.match(sheet,/max-height:min\(62%,calc\(100% - 72px - var\(--app-credit-room,0px\)\)\)/,'the top of the scene stays in sight');
  assert.match(studio,/@media \(max-height:500px\) and \(pointer:coarse\) and \(min-width:640\.02px\)\{\s*\.adt-docks\{inset:8px;--adt-dock-side:clamp\(240px,40%,320px\)\}/);
  assert.match(base,/@media\(hover:none\) and \(pointer:coarse\)\{\s*:where\(button,[^)]*\)\{\s*-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;/);
  assert.doesNotMatch(phone+sheet,/font-size:(?:[0-9]|10)px/,'no type under 11 px');
});
