// Home (platform/web/shell/home.js): three solutions side by side, one press each, and the way back to what is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Home,SOLUTIONS,solutionOf,solutionState} from '../../../platform/web/shell/home.js';
import {LANGUAGE_EVENT} from '../../../platform/web/shell/home_language.js';
import {FIRST_PAGE,keepHanded,placeOf,solutionAt,takeHanded} from '../../../platform/web/shell/solution_entry.js';
import {parseRoute} from '../../../platform/web/shell/route.js';
import {miniEvent} from './shell_dom.mjs';
import {memory,pageDocument,press,settle} from './page_dom.mjs';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');
const item=(id,opens=id,state='ready')=>({id,opens,state}),modes=(domain,id,home_domain,items,rest={})=>({domain,id,home_domain,state:'ready',entry:'modes',stages:[{items}],...rest});
const catalog={solutions:[
  modes('uam','flight_map','drone',[item('plan','flight_plan'),item('records','flight_records')],{default_mode:'plan'}),
  modes('uam','design_analysis','uam',[item('vertiport'),item('operations')]),
  modes('uam','flight_lab','flight_lab',[item('tunnel','flight_lab')],{default_mode:'tunnel'}),
  modes('satellite','satellite_observation','satellite',[item('live')],{entry:'workspace'}),
  modes('satellite','orbit_sim','satellite',[item('orbit','orbit_design')]),
  modes('library','cinema','cinema',[item('viewer','model_gallery')],{entry:'studio'})]};
function home(options={}){
  const document=pageDocument(),root=document.createElement('dialog'),calls=[];
  root.id='home';document.body.append(root);
  const view=new Home({root,document,window:{sessionStorage:memory(),fetch:async()=>({ok:false,json:async()=>null})},storage:memory(),loadCatalog:async()=>catalog,
    transition:(_document,kind,update)=>{calls.push(kind);update();return {finished:Promise.resolve(true)};},
    open:async id=>{calls.push('open '+id);},...options});
  return {document,root,view,calls,card:id=>root.querySelector(`[data-solution="${id}"]`)};
}

test('home is a logo, one menu and three cards in the one order, nothing else to press',async()=>{
  const {view,root}=home();await view.load();view.show();
  assert.deepEqual(root.querySelectorAll('.home-card').map(node=>node.dataset.solution),['aam','satellite','cinema']);
  assert.deepEqual(root.querySelectorAll('.home-card__name').map(node=>node.textContent),['AAM','Satellite','Cinema'],'the names are the same in both languages');
  assert.equal(root.querySelectorAll('button').filter(node=>!node.hidden).length,4);
  assert.equal(view.isOpen,true);
});

test('one press opens a solution under its own card, and home goes with the cover',async()=>{
  let handed=null;
  const {view,root,calls,card}=home({now:()=>5,open:async(id,given)=>{handed={id,...given};assert.equal(root.querySelectorAll('.domain-arrival').length,1);}});
  await view.load();view.show();card('satellite').click();await settle();await settle();
  assert.equal(handed.id,'satellite');assert.equal(handed.since,5);assert.equal(handed.stage.dataset.domain,'satellite');
  assert.deepEqual(calls,['departing','arriving']);
  assert.equal(view.isOpen,false);assert.equal(root.querySelectorAll('.domain-arrival').length,0);
});

test('a page that does not open leaves home as it was, with the reason',async()=>{
  const {view,root,card}=home({open:async()=>{throw new Error('no map');}});
  await view.load();view.show();card('aam').click();await settle();await settle();
  assert.equal(view.isOpen,true);assert.match(root.querySelector('[data-home-status]').textContent,/no map/);
  assert.equal(root.querySelectorAll('.domain-arrival').length,0);assert.equal(card('aam').getAttribute('aria-disabled'),null);
});

test('open work stands on its card as one line; the card and Escape lead back to it',async()=>{
  const back=[],{view,root,card,calls}=home({running:()=>({id:'aam',text:'다중 운용'}),resume:()=>back.push('back')});
  await view.load();view.show();
  assert.equal(card('aam').querySelector('.home-card__state').textContent,'다중 운용 이어서 하기');
  assert.equal(card('satellite').querySelector('.home-card__state').hidden,true);
  card('aam').click();await settle();
  assert.equal(calls.includes('open aam'),false);assert.equal(view.isOpen,false);
  view.show();root.requestClose=()=>root.dispatchEvent(miniEvent('cancel'));press(root,'Escape');await settle();
  assert.deepEqual([back.length,view.isOpen],[2,false]);
});

test('another solution over open work asks once where something would be lost, and loads the program anew',async()=>{
  const left=[],{view,document,card}=home({running:()=>({id:'aam',text:'자유 비행'}),leaving:()=>({title:'이동',detail:'비행 종료',action:'닫고 이동'}),reopen:id=>FIRST_PAGE[id],leave:address=>left.push(address)});
  await view.load();view.show();card('cinema').click();await settle();
  assert.deepEqual(left,[]);
  const dialog=document.querySelectorAll('dialog').find(node=>node.id!=='home'&&node.open);assert.ok(dialog,'asked');
  dialog.querySelectorAll('button').find(node=>node.textContent.includes('닫고 이동')).click();await settle();await settle();
  assert.deepEqual(left,['#/library/cinema/viewer']);
});

test('arrows move between the cards, Home and End to the ends',async()=>{
  const {view,document,root,card}=home();await view.load();view.show();
  for(const [key,id] of [['ArrowRight','aam'],['ArrowRight','satellite'],['ArrowDown','cinema'],['ArrowRight','aam'],['End','cinema'],['ArrowLeft','satellite'],['Home','aam']]){
    press(document.activeElement===document.body?root:document.activeElement,key);assert.equal(document.activeElement,card(id),key);}
});

test('a catalogue that does not come says so with one button, and the language turns every word at once',async()=>{
  let fail=true;const retried=[];
  const {view,root,document}=home({loadCatalog:async()=>{if(fail)throw new Error('offline');return catalog;},onRetry:()=>retried.push(1)});
  await view.load();view.show();
  const again=root.querySelectorAll('button').at(-1);
  assert.equal(again.hidden,false);assert.match(root.querySelector('[data-home-status]').textContent,/수신 실패/);
  fail=false;again.click();await settle();await settle();
  assert.equal(again.hidden,true);assert.equal(retried.length,1);
  view.storage.setItem('aerodt.home.language.v1','en');document.dispatchEvent({type:LANGUAGE_EVENT});
  assert.equal(root.querySelector('.home-card__line').textContent,'Design, flight simulation, operations');
});

test('a page that failed because the server is away does not blame the vertiports',async()=>{
  const {view,root}=home(),status=root.querySelector('[data-home-status]');await view.load();
  const said=async state=>{view.window={...view.window,aerodtServer:{check:async()=>state}};view.fail('버티포트와 항로 수신 실패');await settle();return status.textContent;};
  assert.equal(await said(null),'열기 실패 (버티포트와 항로 수신 실패)');
  assert.equal(await said('update'),'','the window in the middle of the screen says it');
  assert.equal(await said('login'),'');
  assert.equal(await said('lost'),'열기 실패 (서버 연결 실패)');
});

test('an address leads to a page this installation has, or home',()=>{
  const at=(hash,can)=>{const place=placeOf(catalog,parseRoute(hash),can);return place&&[place.solution.id,place.item?.id??null,solutionAt(place)];};
  assert.deepEqual(at(FIRST_PAGE.aam),['flight_map','plan','aam']);
  assert.deepEqual(at(FIRST_PAGE.satellite),['satellite_observation',null,'satellite'],'the map itself');
  assert.deepEqual(at(FIRST_PAGE.cinema),['cinema','viewer','cinema']);
  for(const old of ['#/aam','#/uam','#/drone','#/flight_design/none/none'])assert.equal(at(old)?.[2],'aam',old);
  assert.deepEqual(at('#/satellite'),['satellite_observation',null,'satellite']);
  assert.deepEqual(at('#/library/uam'),['cinema','viewer','cinema'],'a bookmark of an old collection');
  assert.deepEqual(at('#/uam/design_analysis/unknown'),['design_analysis','vertiport','aam']);
  assert.equal(at('#/home'),null);assert.equal(at(FIRST_PAGE.aam,()=>false),null);
  assert.equal(placeOf(null,parseRoute(FIRST_PAGE.aam)),null);
});

test('a choice made for a page of another solution waits for that page alone, half a minute',()=>{
  const storage=memory(),address='#/uam/flight_map/plan',choice={modelId:'kp2a'};
  keepHanded(storage,address,choice,1000);assert.deepEqual(takeHanded(storage,address,2000),choice);assert.equal(takeHanded(storage,address,2000),null,'once');
  keepHanded(storage,address,choice,1000);assert.equal(takeHanded(storage,'#/library/cinema',2000),null);
  keepHanded(storage,address,choice,1000);assert.equal(takeHanded(storage,address,40000),null);
});

test('a solution is open where one of its fields is; the parts of AAM are one',()=>{
  assert.deepEqual(['uam','drone','flight_design','flight_lab','satellite','cinema',null].map(solutionOf),['aam','aam','aam','aam','satellite','cinema',null]);
  assert.deepEqual(SOLUTIONS.map(({id})=>solutionState({solutions:[catalog.solutions[0]]},id)),['ready','planned','planned']);
});

test('the program opens every page through one place, and home keeps nothing of the ring',()=>{
  const app=read('platform/web/app.js');
  assert.equal(app.includes('setNavigator(openAddress)'),true);assert.equal(app.includes('const openPlace='),true);
  assert.doesNotMatch(app,/HomeScreen|DomainCarousel|goList|goCards|window\.confirm\('조종/);
  assert.match(read('platform/web/index.html'),/<dialog id="home"[^>]*><\/dialog>/);
  // The scenes bring their own colours (shell/scenes/scene.css); home itself has the tokens only.
  assert.doesNotMatch(read('platform/web/shell/home.css'),/linear-gradient|backdrop-filter|#[0-9a-f]{3,8}\b/i);
});
