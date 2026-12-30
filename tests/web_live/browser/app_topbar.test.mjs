import {browserResourceFile} from './web_resource_paths.mjs';
// The map workspace's bar and the sidebar beside it (DESIGN.md "바깥과 안", "출처", "작업공간 사이드바"): the map gets
// the studios' outside; the bar's buttons press the rail's; the clock and the chips are lent to the bar and given
// back; the map's credits go to the sidebar's 출처 list while the map is in sight; rows and buttons are made once
// and brought up to date where they stand; the keys walk the rows and fold the sidebar.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument,build,miniEvent,FakeObserver} from './shell_dom.mjs';
import {AppTopbar,railPlan,railOpen,railLabel} from '../../../platform/web/shell/app_topbar.js';
import {NodeLoans} from '../../../platform/web/shell/node_loans.js';
import {AppSidebar,FOLD_SHORTCUT,isFoldKey} from '../../../platform/web/shell/app_sidebar.js';
import {setNavigator,formatRoute} from '../../../platform/web/shell/route.js';
import {CONTROL_TILES,controlRow} from '../../../platform/web/shell/flight_controls_menu.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(browserResourceFile('/static/'+ name),'utf8');
const catalog={solutions:[
  {id:'design_analysis',domain:'uam',order:1,state:'ready',entry:'modes',label:'OpsSim',stages:[{id:'modes',items:[
    {id:'vertiport',label:'VertiSim',opens:'vertiport',state:'ready'},{id:'operations',label:'가상 통합 운용',opens:'operations',state:'ready'}]}]},
  {id:'flight_test_twin',domain:'uam',order:2,state:'needs_link',entry:'modes',label:'VehicleTwin',stages:[{id:'link',items:[
    {id:'vdt',label:'기체 시험',opens:'vehicle_vdt',state:'ready'},
    {id:'link_test',label:'동기화 설정',opens:'link_test',state:'ready'},{id:'residual',label:'모델 비교',state:'planned'}]}]},
  {id:'learning_lab',domain:'uam',order:4,state:'ready',entry:'planned',label:'AILabs',stages:[]},
]};
const OPS=catalog.solutions[0],OPERATIONS=OPS.stages[0].items[1],VERTIPORT=OPS.stages[0].items[0];
const tool=(id,label,extra={})=>['li',{},[`button#${id}.rail-button`,{title:label,'aria-label':label,...extra},['svg.icon',{}],['span',{},label]]];

// The parts of index.html the sidebar and the bar use, and the operations map's rail.
function page(){
  const document=miniDocument(),body=document.body;
  body.dataset.domain='uam';
  const parts=[
    ['button#domain-badge',{hidden:true}],
    ['main#globe',{},['div.cesium-widget',{},['div.cesium-credit-lightbox-overlay',{},['div.cesium-credit-lightbox',{},
      ['div.cesium-credit-lightbox-title',{},'Data provided by:'],['ul',{},['li',{},'Esri']]]]]],
    ['nav#rail',{},['ul.rail-nav',{},
      tool('mode-environment','운용 환경'),tool('mode-simulation','시뮬레이션 설정'),tool('mode-stakeholders','이해관계자'),
      tool('mode-analysis','운항 분석'),tool('mode-library','라이브러리'),
      ['li.rail-holder',{hidden:true,'aria-hidden':'true'},['button#mode-live.rail-button',{'aria-current':'page'},['span',{},'Live Twinning']]]],
      ['button#sound-toggle.rail-button',{'data-domain-only':'uam','aria-pressed':'false','aria-label':'소리 켜기',title:'소리 켜기'},['svg.icon',{}],['span',{},'사운드']],
      ['button#theme-toggle.rail-button',{'aria-label':'밝은 화면으로'},['svg.icon',{}],['span',{},'화면']],
      ['button#settings.rail-button',{'aria-expanded':'false','aria-label':'설정'},['svg.icon',{}],['span',{},'설정']]],
    '\n',['div#layers.glass',{role:'group'},['button#layer-uam.chip',{'aria-expanded':'false'},['span',{},'시각화']]],
    '\n',['section#settings-panel',{hidden:true}],
    '\n',['div#clock.glass',{},['time#state-time',{},'2026-11-23 12:00:00 UTC'],['button#focus-exit',{},'◎']],
    '\n',['div#role-badge',{hidden:true}],
    // The credit line of 시야 집중: Cesium ion's logo and 출처, the list above it with the maker's mark last.
    ['div#attribution',{},['details.attribution-details',{},['summary',{},['img.attribution-ion',{alt:'Cesium ion'}],['span',{},'출처']],
      ['div.attribution-popover',{},['div#map-credits',{},['div.cesium-widget-credits',{}]],['p',{'data-domain-only':'uam'},'시군 경계: 통계청 SGIS'],
        ['span.maker',{title:'Developed by KADA'},['span',{},'© 2026 KADA']]]],
      ['div#preview-credits',{hidden:true,'aria-hidden':'true'}]],
  ];
  for(const spec of parts)body.append(build(document,spec));
  const $=id=>document.getElementById(id);
  const frames=[];
  const window={innerWidth:1440,MutationObserver:FakeObserver,requestAnimationFrame:callback=>{frames.push(callback);return frames.length;},
    cancelAnimationFrame(){},setTimeout(){},dispatchEvent(){},Event:class{constructor(type){this.type=type;}},
    flush(){while(frames.length)frames.shift()(0);}};
  document.defaultView=window;
  return {document,window,body,$,rail:document.querySelector('#rail .rail-nav'),footer:['sound-toggle','theme-toggle','settings'].map($)};
}
function sidebarOn(fixture,options={}){
  const values=new Map(),calls=[];
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value))};
  const sidebar=new AppSidebar({document:fixture.document,window:fixture.window,storage,catalog:()=>catalog,rail:fixture.rail,
    account:async()=>null,accountMenu:()=>calls.push('menu'),search:()=>calls.push('search'),...options}).mount();
  setNavigator(route=>{calls.push(formatRoute(route));});
  return {sidebar,calls,values};
}
// Where a node stands: its parent and the node after it.
const place=node=>[node.parentNode,node.nextSibling];

test("the bar lists the rail's tools in the rail's order, a hairline at each stage and before the end item",()=>{
  const {document}=page();
  const rail=build(document,['ul.rail-nav',{},
    ['li',{},['button#mode-home.rail-button',{},['span',{},'홈']]],
    ['li.rail-stage',{},'관측'],tool('mode-live','실시간 위성'),
    ['li.rail-stage',{},'준비 중'],tool('mode-simulation','임무계획'),['li',{hidden:true},['button#mode-x.rail-button',{}]],tool('mode-prediction','예측',{hidden:true}),
    ['li.rail-item.rail-item--end',{},['button#mode-library.rail-button',{},['span',{},'라이브러리']]],
    ['li.rail-holder',{hidden:true},['button#mode-analysis.rail-button',{}]]]);
  assert.deepEqual(railPlan(rail).map(step=>step.kind==='tool'?step.button.id:'|'),['mode-live','|','mode-simulation','|','mode-library'],
    'the home button, the parked, the hidden ones and a leading or trailing hairline are left out');
  assert.deepEqual(railPlan(null),[]);
  const button=build(document,['button',{'aria-label':'예측 열기',title:'위성 관측 / 준비 중 / 예측'},['span',{},'예측']]);
  assert.equal(railLabel(button),'예측');
  assert.equal(railOpen(button),false);
  button.setAttribute('aria-current','page');assert.equal(railOpen(button),false,'the old rail\'s page mark says nothing about a window');
  button.setAttribute('data-work-active','true');assert.equal(railOpen(button),true);
});

test("a bar button presses the rail's, shows pressed while the rail marks its window open, and stays the same element",()=>{
  const {document,window,rail,footer,$}=page();
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  const buttons=()=>[...bar.toolGroup.querySelectorAll('.app-topbar__tool')];
  assert.deepEqual(buttons().map(node=>[node.dataset.for,node.textContent,node.getAttribute('aria-pressed')]),[
    ['mode-environment','운용 환경','false'],['mode-simulation','시뮬레이션 설정','false'],['mode-stakeholders','이해관계자','false'],
    ['mode-analysis','운항 분석','false'],['mode-library','라이브러리','false']]);
  assert.ok(buttons().every(node=>node.className.includes('adt-btn adt-btn--quiet adt-btn--s adt-float-toggle')),'the studio bar\'s buttons');
  assert.ok(buttons().every(node=>node.querySelector('svg.adt-icon')&&node.querySelector('.adt-float-toggle__label')),'an icon and a name that folds');
  let pressed=0;$('mode-simulation').onclick=()=>{pressed++;$('mode-simulation').setAttribute('aria-expanded','true');$('mode-simulation').setAttribute('data-work-active','true');};
  const simulation=buttons()[1];
  simulation.click();assert.equal(pressed,1,'the rail\'s own handler ran');
  bar.sync();
  assert.equal(buttons()[1],simulation,'the same element after the rail changed');
  assert.deepEqual([simulation.getAttribute('aria-pressed'),simulation.dataset.active],['true','true']);
  $('mode-simulation').setAttribute('aria-expanded','false');$('mode-simulation').removeAttribute('data-work-active');bar.sync();
  assert.deepEqual([simulation.getAttribute('aria-pressed'),simulation.dataset.active],['false',undefined]);
  // A word the rail changes is changed where it stands.
  $('mode-library').querySelector('span').textContent='자료';bar.sync();
  assert.equal(buttons()[4].textContent,'자료');assert.equal(buttons()[4].getAttribute('aria-label'),'자료','the name it is read by is the one it shows');
  assert.equal(buttons()[4].title,'라이브러리','the tooltip is the rail\'s own');
});

test('full-screen playback keeps the same setup, analysis and controls in the top bar',()=>{
  const {document,window,rail,footer,body}=page();
  body.dataset.workspaceMode='operations';
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  const slots=[bar.tools.get('mode-simulation'),bar.tools.get('mode-analysis'),bar.more];
  body.setAttribute('data-scenario-console','true');
  document.fullscreenElement=document.documentElement;
  bar.sync();
  assert.deepEqual([...bar.toolGroup.children],slots);
  bar.moreButton.click();assert.equal(bar.moreList.hidden,false);
  document.fullscreenElement=null;bar.sync();
  assert.equal(bar.moreList.hidden,false);
  assert.deepEqual([...bar.toolGroup.children],slots);
  bar.destroy();
});

test('integrated operations keeps setup and analysis one click away with named, keyboard accessible secondary windows',()=>{
  const {document,window,rail,footer,$,body}=page();
  body.dataset.workspaceMode='operations';
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  assert.equal(bar.toolGroup.children[0].dataset.for,'mode-simulation');
  assert.equal(bar.toolGroup.children[1].dataset.for,'mode-analysis');
  assert.deepEqual([...bar.moreList.children].map(b=>b.textContent),['운용 환경','이해관계자','라이브러리']);
  assert.equal(bar.moreList.hidden,true);
  bar.moreButton.click();assert.equal(bar.moreList.hidden,false);
  bar.moreButton.dispatchEvent(miniEvent('keydown',{key:'ArrowDown'}));
  assert.equal(document.activeElement,bar.moreList.children[0]);
  bar.moreList.children[0].dispatchEvent(miniEvent('keydown',{key:'Escape'}));
  assert.equal(document.activeElement,bar.moreButton);assert.equal(bar.moreList.hidden,true);
  let opened=0;
  $('mode-analysis').onclick=()=>{opened++;$('mode-analysis').setAttribute('aria-expanded','true');};
  bar.toolGroup.children[1].click();bar.sync();
  assert.equal(opened,1);assert.equal(bar.moreList.hidden,true);
  assert.equal(bar.toolGroup.children[1].getAttribute('aria-pressed'),'true');
  $('mode-analysis').focus();assert.equal(document.activeElement,bar.toolGroup.children[1]);
  $('mode-library').onclick=()=>$('mode-library').setAttribute('aria-expanded','true');
  bar.moreButton.click();bar.moreList.children[2].click();bar.sync();
  assert.equal(bar.moreLabel.textContent,'컨트롤','opening a tool keeps the launcher name stable');assert.equal(bar.moreList.hidden,true);
  $('mode-library').focus();assert.equal(document.activeElement,bar.moreButton);
  delete body.dataset.workspaceMode;bar.sync();assert.equal(bar.toolGroup.children.length,5);
  $('mode-analysis').focus();assert.equal(document.activeElement,bar.tools.get('mode-analysis'));
  bar.destroy();
});
test('AAM controls share weather, display, settings and sound across flight views and return focus',()=>{
  const {document,window,rail,footer,$,body}=page();
  body.dataset.workspaceMode='operations';
  const weather=build(document,['button#ops-weather',{'data-map-control':'weather','aria-label':'날씨와 시간','aria-haspopup':'dialog'},['span',{},'날씨']]);
  $('layers').append(weather);
  $('layer-uam').dataset.mapControl='display';
  let opened=0,settings=0,sounds=0;
  weather.onclick=()=>opened++;
  $('settings').onclick=()=>settings++;
  $('sound-toggle').onclick=()=>{sounds++;$('sound-toggle').setAttribute('aria-pressed','true');};
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  assert.equal(bar.moreButton.getAttribute('aria-label'),'비행 컨트롤');
  assert.equal(bar.moreLabel.textContent,'컨트롤');
  const quick=id=>bar.morePanel.querySelector('[data-for="'+id+'"]');
  assert.equal(quick('ops-weather').getAttribute('aria-haspopup'),'dialog');
  assert.equal(quick('layer-uam').textContent,'시각화');
  bar.moreButton.click();quick('ops-weather').click();
  assert.equal(opened,1);assert.equal(bar.morePanel.hidden,true);
  assert.equal(document.activeElement,bar.moreButton);
  assert.equal(quick('sound-toggle'),null,'the sound is a group of the window 설정');
  // The six of every flight in their order, whatever order the page gave them; one without anything in it falls out.
  let asked=0,known=false;
  bar.setControls({help:{open:()=>asked++},data:{has:()=>known,rows:()=>[]},capture:{rows:()=>[controlRow(document,{icon:'camera',label:'사진',key:'C',press:()=>{}})]}});
  const words=()=>[...bar.quick.children].filter(node=>!node.hidden).map(node=>node.textContent);
  assert.deepEqual(words(),['촬영','시각화','날씨','설정','도움말']);
  known=true;bar.moreButton.click();assert.deepEqual(words(),CONTROL_TILES.map(tile=>tile.ko));
  // What a tile opens stands in the place of the tiles, and the arrow leads back to them.
  const tile=id=>bar.quick.querySelector('[data-control="'+id+'"]');
  tile('capture').click();
  assert.deepEqual([bar.grid.hidden,bar.rows.hidden,bar.backControls.hidden,bar.moreHeading.textContent,bar.rows.textContent],[true,false,false,'촬영','사진C']);
  bar.backControls.click();
  assert.deepEqual([bar.grid.hidden,bar.rows.hidden,bar.backControls.hidden,bar.moreHeading.textContent],[false,true,true,'비행 컨트롤']);
  tile('capture').click();bar.closeControls.click();bar.moreButton.click();
  assert.equal(bar.grid.hidden,false,'opened again it is the menu');
  tile('help').click();assert.equal(asked,1);assert.equal(bar.morePanel.hidden,true);
  bar.moreButton.click();quick('settings').click();assert.equal(settings,1);assert.equal(sounds,0);
  $('settings').focus();assert.equal(document.activeElement,bar.moreButton);
  document.fullscreenElement=document.documentElement;body.setAttribute('data-scenario-console','true');bar.sync();
  bar.moreButton.click();assert.ok(quick('ops-weather'));assert.equal(bar.toolGroup.children[0],bar.tools.get('mode-simulation'));
  bar.closeControls.click();assert.equal(document.activeElement,bar.moreButton);
  delete body.dataset.workspaceMode;bar.sync();
  assert.equal(quick('ops-weather'),null);assert.ok(bar.footGroup.contains(bar.feet.get('settings')));
  bar.destroy();
});


test('the bar is made again only when the set of tools changes, and the buttons that stay are the same elements',()=>{
  const {document,window,rail,footer,$}=page();
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  const first=[...bar.toolGroup.children];
  let made=0;const replace=bar.toolGroup.replaceChildren.bind(bar.toolGroup);bar.toolGroup.replaceChildren=(...nodes)=>{made++;replace(...nodes);};
  for(let i=0;i<20;i++){$('sound-toggle').setAttribute('aria-pressed',i%2?'true':'false');$('mode-analysis').title=`운항 분석 ${i%2}`;bar.sync();}
  assert.equal(made,0,'marks and words are written in place');
  assert.deepEqual([...bar.toolGroup.children],first);
  $('mode-stakeholders').hidden=true;bar.sync();
  assert.equal(made,1);
  assert.deepEqual([...bar.toolGroup.children].map(node=>node.dataset.for),['mode-environment','mode-simulation','mode-analysis','mode-library']);
  assert.equal(bar.toolGroup.children[0],first[0],'a button still in the set is the same element');
});

test('the clock and the chips stand in the bar while it is shown and go back exactly where they stood',()=>{
  const {document,window,rail,footer,$,body}=page();
  const clockBefore=place($('clock')),layersBefore=place($('layers'));
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  assert.equal(bar.root.id,'app-topbar');assert.equal(bar.root.tagName,'HEADER');assert.equal(bar.root.hidden,true);
  bar.show({solution:OPS,item:OPERATIONS});
  assert.equal(bar.root.hidden,false);
  assert.equal($('clock').parentNode,bar.centre,'the clock in the middle of the bar');
  assert.equal($('layers').parentNode,bar.layersSlot,'the chips after the tools');
  assert.equal(bar.title.textContent,'가상 통합 운용');
  assert.equal(bar.title.querySelector('img'),null,'the name alone, as over every flight');
  assert.deepEqual([...bar.screenSlot.children],[$('focus-exit')],'시야 집중 at the right end');assert.equal(bar.end.children[bar.end.children.length-1],bar.screenSlot);
  // Shown again (another show of the same map), nothing moves twice.
  bar.show({solution:OPS,item:OPERATIONS});
  assert.equal(bar.loans.size,3);
  $('focus-exit').focus();
  bar.hide();
  assert.deepEqual(place($('clock')),clockBefore);assert.deepEqual(place($('layers')),layersBefore);
  assert.equal(document.activeElement,$('focus-exit'),'the focused button keeps the focus as it goes back');
  assert.equal(bar.root.hidden,true);
  // The satellite map has no studio mark: the name alone.
  bar.show({solution:{id:'satellite_observation',label:'위성 관측',domain:'satellite'}});
  assert.equal(bar.title.textContent,'위성 관측');assert.equal(bar.title.querySelector('img'),null);
  bar.destroy();
  assert.deepEqual(place($('clock')),clockBefore);assert.equal(body.querySelector('#app-topbar'),null);
});

test('elements lent together go back in their old order, even when one stood next to the other',()=>{
  const document=miniDocument();
  const box=build(document,['div',{},['span#a',{}],['span#b',{}],'end']);document.body.append(box);
  const a=box.querySelector('#a'),b=box.querySelector('#b'),away=build(document,['div',{}]);document.body.append(away);
  const loans=new NodeLoans(document);
  loans.lend(a,away);loans.lend(b,away);
  assert.deepEqual(away.children,[a,b]);
  loans.backAll();
  assert.deepEqual(box.childNodes.map(node=>node.id??node.textContent),['a','b','end']);
  // keep() remembers without moving: whoever moves it later, back() puts it home.
  loans.keep(b);away.append(b);loans.back(b);
  assert.deepEqual(box.childNodes.map(node=>node.id??node.textContent),['a','b','end']);
  assert.equal(loans.size,0);
});


test('the clock keeps the middle of the bar until the buttons would reach it; then their names fold, then the clock takes its turn',()=>{
  const {document,window,rail,footer}=page();
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  const rect=(left,width)=>({left,right:left+width,width,top:12,bottom:40,height:28,x:left,y:12});
  // A 1000 px bar: the name ends at 200, the clock stands in 400..600, the buttons' width depends on their names.
  const layout=widths=>{
    bar.root.rect=rect(0,1000);bar.title.rect=rect(16,184);bar.centre.rect=rect(400,200);
    Object.defineProperty(bar.end,'rect',{configurable:true,get:()=>{const width=widths[bar.root.dataset.fit]??widths.icons;return rect(988-width,width);}});
  };
  layout({full:300,icons:180});bar.fit();assert.equal(bar.root.dataset.fit,'full');
  layout({full:420,icons:300});bar.fit();assert.equal(bar.root.dataset.fit,'icons');
  layout({full:600,icons:420});bar.fit();assert.equal(bar.root.dataset.fit,'flow');
  layout({full:300,icons:180});bar.fit();assert.equal(bar.root.dataset.fit,'full','wide again, the names come back');
});


test("the map's credits are lent to the 출처 list while the map is in sight and go back where they stood when it leaves",()=>{
  const fixture=page(),{$,document,body}=fixture;
  const list=document.querySelector('.cesium-credit-lightbox-overlay ul'),boundaries=document.querySelector('.attribution-popover > p');
  const homes=[$('map-credits'),list,boundaries].map(place);
  const {sidebar}=sidebarOn(fixture);
  sidebar.show({surface:'map',solution:OPS,item:OPERATIONS});
  const entry=sidebar.credits.book.entries().find(item=>item.owner==='map');
  assert.ok(entry,'the map is in the list');assert.equal(entry.ion,true,'the ion logo stays in sight');
  assert.deepEqual(entry.nodes,[$('map-credits'),list,boundaries],'Cesium\'s logo, the providers it lists and the boundaries\' sources');
  sidebar.openCredits(true);
  assert.equal($('map-credits').parentNode.className,'app-credits__group','opened, the list holds the map\'s own elements');
  assert.equal(sidebar.credits.root.textContent.includes('Esri'),true);
  // The 3D preview is credited only when it credits something of its own.
  assert.equal(entry.nodes.includes($('preview-credits')),false);
  $('preview-credits').append(build(document,['div.cesium-credit-textContainer',{},'모델 출처']));
  sidebar.openCredits(false);sidebar.openCredits(true);
  assert.ok(sidebar.credits.book.entries().find(item=>item.owner==='map').nodes.includes($('preview-credits')));
  // A studio over the map: the map's credits go home and the studio hands its own.
  sidebar.openCredits(true);
  sidebar.show({surface:'studio',solution:OPS,item:VERTIPORT});
  assert.deepEqual([$('map-credits'),list,boundaries].map(place),homes);
  assert.equal(sidebar.credits.mark.hidden,true,'nothing to credit in a plan view');
  sidebar.hide();sidebar.destroy();
  assert.deepEqual([$('map-credits'),list,boundaries].map(place),homes);
});

// 2026-11-23 review: the second opening listed the ion logo alone. Once lent, Cesium's list and the boundaries'
// paragraph stood in the panel, where the selectors that find them at home no longer reached them.
test("the 출처 list keeps every map credit however often it opens; closed, the map's elements stand at home again",()=>{
  const fixture=page(),{$,document}=fixture;
  const list=document.querySelector('.cesium-credit-lightbox-overlay ul'),boundaries=document.querySelector('.attribution-popover > p');
  const homes=[$('map-credits'),list,boundaries].map(place);
  const {sidebar}=sidebarOn(fixture);
  sidebar.show({surface:'map',solution:OPS,item:OPERATIONS});
  const listed=()=>[...sidebar.credits.root.querySelectorAll('.app-credits__group > *')];
  for(const time of [1,2,3]){
    sidebar.openCredits(true);
    assert.deepEqual(listed(),[$('map-credits'),list,boundaries],`opening ${time}`);
    assert.ok(sidebar.credits.root.textContent.includes('Esri')&&sidebar.credits.root.textContent.includes('SGIS'),`opening ${time} names the providers`);
    sidebar.openCredits(false);
    assert.deepEqual([$('map-credits'),list,boundaries].map(place),homes,`closed after opening ${time}, back where they stood`);
  }
  // The map shown again while the list is open: what is on loan stays in the list.
  sidebar.openCredits(true);
  sidebar.show({surface:'map',solution:OPS,item:OPERATIONS});
  assert.deepEqual(sidebar.credits.book.entries().find(item=>item.owner==='map').nodes,[$('map-credits'),list,boundaries]);
  assert.deepEqual(listed(),[$('map-credits'),list,boundaries]);
  sidebar.destroy();
  assert.deepEqual([$('map-credits'),list,boundaries].map(place),homes);
});

// 2026-11-23 review: a studio's 출처 named Cesium ion alone. Cesium lists the imagery and data it draws in a lightbox
// inside its viewer, away from the credit element the page hands over, and the list hides Cesium's link to it.
test("a page's Cesium credit element brings the providers Cesium lists for it; they go back to Cesium's lightbox when the list closes",()=>{
  const fixture=page(),{document,body}=fixture;
  const {sidebar}=sidebarOn(fixture);
  sidebar.show({surface:'studio',solution:OPS,item:VERTIPORT});
  // A viewer's credit display as Cesium 1.143 makes it: the lightbox inside the viewer, the link in the credit element.
  const scene=build(document,['div.so-scene',{},['div.cesium-widget',{},['div.cesium-credit-lightbox-overlay',{},['div.cesium-credit-lightbox',{},
    ['div.cesium-credit-lightbox-title',{},'Data provided by:'],['a.cesium-credit-lightbox-close',{},'×'],['ul',{},['li',{},'NASA Blue Marble'],['li',{},'Bright Star Catalog']]]]]]);
  body.append(scene);
  const overlay=scene.querySelector('.cesium-credit-lightbox-overlay'),providers=overlay.querySelector('ul'),home=place(providers);
  overlay.style.display='';
  const credit=build(document,['div.so-credit',{},['div.cesium-widget-credits',{},['div.cesium-credit-logoContainer',{}],['div.cesium-credit-textContainer',{}],
    ['a.cesium-credit-expand-link',{},'Data attribution']]]);
  let asked=0;
  credit.querySelector('.cesium-credit-expand-link').onclick=()=>{asked++;overlay.style.display='block';};
  overlay.querySelector('.cesium-credit-lightbox-close').onclick=()=>{overlay.style.display='none';};
  // The page hands its credit element, kept off the page, as scene_credits.js sends it.
  document.dispatchEvent({type:'aerodt-credits',detail:{owner:'sdc_operations',shown:true,nodes:[credit],ion:true,lines:[]}});
  sidebar.openCredits(true);
  const group=sidebar.credits.root.querySelector('.app-credits__group');
  assert.deepEqual(group.children,[credit,providers],'the credit element and the providers Cesium lists for it');
  assert.ok(sidebar.credits.root.textContent.includes('NASA Blue Marble'));
  assert.equal(overlay.style.display,'','Cesium\'s lightbox is closed again as it was');
  sidebar.openCredits(false);
  assert.deepEqual(place(providers),home,'closed, the list is back in Cesium\'s lightbox');
  sidebar.openCredits(true);sidebar.openCredits(false);sidebar.openCredits(true);
  assert.equal(asked,1,'Cesium is asked once which lightbox is the element\'s');
  assert.ok(sidebar.credits.root.textContent.includes('Bright Star Catalog'));
  // The page leaves while the list is open: its providers go home, nothing of it stays listed.
  document.dispatchEvent({type:'aerodt-credits',detail:{owner:'sdc_operations',shown:false}});
  assert.deepEqual(place(providers),home);assert.equal(sidebar.credits.root.hidden,true,'nothing left to credit');
  // A link that opens no lightbox lists nothing and breaks nothing.
  const quiet=build(document,['div',{},['a.cesium-credit-expand-link',{},'Data attribution']]);quiet.querySelector('a').onclick=()=>{};
  assert.deepEqual(sidebar.credits.providerLists(quiet),[]);
  sidebar.destroy();
});

// 2026-11-23 review: closing or minimising a work window gave the focus back to its rail button, which is hidden on a
// map, so the focus fell to the page.
test("while the bar stands, focus given to a rail button lands on the bar's button for it; the bar presses the rail's button of the moment",()=>{
  const {document,window,rail,footer,$}=page();
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:OPERATIONS});
  const button=id=>bar.root.querySelector(`[data-for="${id}"]`);
  $('mode-analysis').focus({preventScroll:true});
  assert.equal(document.activeElement,button('mode-analysis'),'a closing window gives the focus back where it was opened');
  $('settings').focus();assert.equal(document.activeElement,button('settings'));
  // The rail makes a button again under the same id: the bar's button stays, presses the new one and takes its focus.
  const old=$('mode-library'),fresh=build(document,['button#mode-library.rail-button',{title:'라이브러리'},['svg.icon',{}],['span',{},'라이브러리']]);
  const pressed=[];old.onclick=()=>pressed.push('old');fresh.onclick=()=>pressed.push('fresh');
  const library=button('mode-library');
  old.parentNode.replaceChildren(fresh);bar.sync();
  assert.equal(button('mode-library'),library,'the same element');
  library.click();assert.deepEqual(pressed,['fresh']);
  assert.equal(Object.hasOwn(old,'focus'),false,'the button the rail let go focuses itself again');
  fresh.focus();assert.equal(document.activeElement,library);
  // Once the bar goes, every rail button's own focus is back.
  bar.hide();
  for(const id of ['mode-analysis','mode-library','settings','sound-toggle'])assert.equal(Object.hasOwn($(id),'focus'),false,id);
  $('mode-analysis').focus();assert.equal(document.activeElement,$('mode-analysis'));
  bar.show({solution:OPS,item:OPERATIONS});$('mode-analysis').focus();assert.equal(document.activeElement,button('mode-analysis'),'and taken again when it returns');
  bar.destroy();assert.equal(Object.hasOwn($('mode-analysis'),'focus'),false);
});



test('a bar still past its end (a phone) gathers its window buttons into the one menu, and spreads them again once it is wider',()=>{
  const {document,window,rail,footer}=page();
  const bar=new AppTopbar({document,window,rail,footer}).mount();
  bar.show({solution:OPS,item:VERTIPORT});
  const tools=[...bar.toolGroup.children].filter(node=>node.classList?.contains?.('app-topbar__tool'));
  assert.equal(tools.length,5,'the five window buttons stand in the bar');
  Object.assign(bar.root,{clientWidth:390,scrollWidth:640});bar.fit();
  assert.equal(bar.root.dataset.compact,'true');
  assert.deepEqual([...bar.toolGroup.children],[bar.more],'only the menu stands in the bar');
  assert.deepEqual([...bar.moreList.children],tools,'the same buttons, in the menu');
  assert.equal(bar.moreButton.getAttribute('aria-label'),'작업 창');
  bar.morePanel.hidePopover=()=>assert.fail('ordinary work windows use an inline list');
  bar.moreButton.click();bar.moreButton.click();
  assert.equal(bar.morePanel.hidden,true);
  Object.assign(bar.root,{clientWidth:420,scrollWidth:420});bar.fit();
  assert.equal(bar.root.dataset.compact,'true','a little wider is not enough to spread them again');
  Object.assign(bar.root,{clientWidth:900,scrollWidth:900});bar.fit();
  assert.equal(bar.root.dataset.compact,undefined);
  assert.deepEqual([...bar.toolGroup.children].filter(node=>node.classList?.contains?.('app-topbar__tool')),tools,'back in the bar');
  const css=read('shell/app_sidebar.css');
  assert.match(css,/\.app-topbar\[data-compact\] :is\(\.app-topbar__back span,#state-time,#clock-mode\)\{display:none\}/);
});

test('the rows are addresses, made once; the keys walk them and Ctrl+\\ folds from anywhere but under a dialog',()=>{
  const fixture=page(),{document,body}=fixture,{sidebar,calls,values}=sidebarOn(fixture);
  sidebar.show({surface:'map',solution:OPS,item:OPERATIONS,panel:'multi'});
  assert.deepEqual([body.dataset.appSurface,body.dataset.appSidebar],['map','expanded']);
  const rows=[...sidebar.root.querySelectorAll('.adt-nav__row')],here=()=>sidebar.root.querySelector('.adt-nav__row[aria-current="page"]')?.textContent;
  assert.deepEqual([here(),sidebar.topbar.shown],['다중 운용',true]);
  sidebar.show({surface:'studio',solution:OPS,item:VERTIPORT});
  assert.deepEqual([here(),sidebar.topbar.shown],['버티포트',false],'a studio has its own bar');
  assert.deepEqual([...sidebar.root.querySelectorAll('.adt-nav__row')],rows,'not one row was made again');
  fixture.window.location={hash:'#/uam/design_analysis/vertiport'};
  rows.find(row=>row.textContent==='버티포트').click();rows.find(row=>row.textContent==='다중 운용').click();
  assert.deepEqual(calls,['#/uam/design_analysis/operations/multi'],'the row of the open page leads nowhere');
  // A page inside a section has the section's row marked, and the row leads to the section's first page.
  fixture.window.location.hash='#/uam/design_analysis/vertiport/terminal';rows.find(row=>row.textContent==='버티포트').click();
  assert.equal(calls.at(-1),'#/uam/design_analysis/vertiport');calls.length=1;
  const press=(target,key,extra={})=>{const event=miniEvent('keydown',{key,...extra});target.dispatchEvent(event);return event;};
  rows[0].focus();press(rows[0],'ArrowDown');assert.equal(document.activeElement,rows[1]);
  press(rows[1],'End');assert.equal(document.activeElement,sidebar.footButton);
  assert.equal(FOLD_SHORTCUT,'Ctrl+\\');assert.equal(isFoldKey({ctrlKey:true,shiftKey:true,code:'Backslash'}),false);
  const field=build(document,['input',{}]);body.append(field);
  press(field,'\\',{ctrlKey:true,code:'Backslash'});
  assert.deepEqual([sidebar.collapsed,body.dataset.appSidebar,values.get('aerodt.sidebar.v1')],[true,'collapsed','collapsed']);
  assert.equal(rows[0].title,rows[0].textContent,'folded, a name is a tip');
  const home=build(document,['dialog',{open:true,'data-modal':''}]);body.append(home);
  press(field,'\\',{ctrlKey:true,code:'Backslash'});assert.equal(sidebar.collapsed,true,'not under a dialog');
  home.remove();sidebar.badge('multi',{text:'62 %'});
  assert.equal(rows.find(row=>row.dataset.key.endsWith('/multi')).querySelector('.adt-nav__badge').textContent,'62 %');
  sidebar.badge('multi',null);assert.equal(sidebar.root.querySelector('.adt-nav__badge'),null);
  // A page may have the middle: its own list stands there until it gives it back.
  const models=build(document,['div#models',{}]);sidebar.fill(models);
  assert.equal(sidebar.list.children[0],models);sidebar.fill(null);assert.equal(sidebar.root.querySelectorAll('.adt-nav__row').length,rows.length);
  sidebar.destroy();
});
