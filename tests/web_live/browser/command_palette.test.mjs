// The search of the program (platform/web/shell/command_palette.js): pages, aircraft, places and settings behind one field.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CommandPalette,initials,made,meant,noteOf,offerSearch,rank,slips,typed} from '../../../platform/web/shell/command_palette.js';
import {setNavigator,formatRoute} from '../../../platform/web/shell/route.js';
import {pageDocument,press,settle} from './page_dom.mjs';

const item=(id,opens)=>({id,opens,state:'ready'}),solution=(domain,id,home_domain,items,rest={})=>({domain,id,home_domain,state:'ready',entry:'modes',stages:[{items}],...rest});
const catalog={solutions:[solution('uam','flight_map','drone',[item('plan','flight_plan'),item('records','flight_records')]),
  solution('uam','design_analysis','uam',[item('vertiport','vertiport'),item('operations_watch','operations_watch')]),
  solution('drone','flight_sim','drone',[item('fly','drone_flight')]),
  solution('satellite','orbit_sim','satellite',[item('orbit','orbit_design')])]};
const drones={models:[{id:'kp2a',name:'KP-2A',name_en:'KP-2A',aam_practice:true,preview_url:'/visual-assets/aircraft/civilian/kp2a/practice.webp'}],
  sites:[{id:'konkuk',name:'건국대',home:true}],vertiport_sites:[{id:'vertiport_vp002',name:'잠실 버티포트',vertiport:'VP002',region:'수도권'}]};
const fetch=async url=>({ok:true,json:async()=>String(url).includes('/drone/')?drones:{}});
function palette(options={}){
  const document=pageDocument();
  for(const make=document.createElement;document.createElement===make;)document.createElement=tag=>Object.assign(make(tag),{scrollIntoView(){}});
  const view=new CommandPalette({document,catalog:()=>catalog,language:()=>'ko',labOpen:()=>false,fetch,...options});
  return {document,view,names:()=>view.rows.map(row=>row.label),type:text=>{view.field.set(text);view.paint();}};
}

test('it opens with the pages at once and brings the aircraft and the places after them',async()=>{
  const {view,names}=palette();view.open();
  assert.equal(view.isOpen,true);assert.deepEqual(names().slice(0,2),['임무 생성','비행 기록']);assert.equal(names().includes('궤도 설계'),true);
  assert.deepEqual(view.list.querySelectorAll('h3').map(node=>node.textContent),['화면','설정']);
  await settle();await settle();await settle();
  assert.deepEqual(view.list.querySelectorAll('h3').map(node=>node.textContent),['화면','기체','장소','설정']);
  view.close();assert.equal(view.isOpen,false);
});

test('Korean, English and first consonants find the same row; a name that begins with the word stands first',async()=>{
  assert.equal(initials('버티포트'),'ㅂㅌㅍㅌ');
  const {view,type,names}=palette();view.open();await settle();await settle();await settle();
  for(const word of ['버티포트','ㅂㅌㅍㅌ']){type(word);assert.equal(names()[0],'버티포트',word);}
  type('kp-2a');assert.equal(names()[0],'KP-2A');
  type('dark');assert.deepEqual(names(),['화면 설정']);
  type('없는말');assert.deepEqual(names(),[]);assert.equal(view.list.textContent,'검색 결과 없음');
  assert.deepEqual(rank([made('page','a','새 비행'),made('page','b','비행 기록')],'비행').map(row=>row.label),['비행 기록','새 비행']);
});

test('the arrows move the mark while the field keeps the keyboard, Enter goes there',async()=>{
  const gone=[];setNavigator((route,handed)=>gone.push([formatRoute(route),handed]));
  const {view,type}=palette();view.open();await settle();await settle();await settle();
  const marked=()=>view.list.querySelectorAll('[aria-selected="true"]').map(node=>node.textContent);
  assert.equal(marked().length,1);press(view.field.input,'ArrowDown');
  assert.match(marked()[0],/비행 기록/);assert.equal(view.field.input.getAttribute('aria-activedescendant'),view.list.querySelector('[aria-selected="true"]').id);
  press(view.field.input,'Enter');assert.deepEqual(gone.pop(),['#/uam/flight_map/records',undefined]);assert.equal(view.isOpen,false);
  view.open();type('잠실');press(view.field.input,'Enter');
  assert.deepEqual(gone.pop(),['#/uam/flight_map/plan',{site:'vertiport_vp002'}],'a place is the start of a flight');
  view.open();type('KP-2A');press(view.field.input,'Enter');
  assert.equal(gone.pop()[1].modelId,'kp2a');setNavigator(null);
});

test('letters scattered over a name are no word, and a page is found by what is done on it',()=>{
  const rows=['High-Wing Trainer','Gwangnaru Hangang Drone Park','Banpo Hangang Park'].map(name=>made('place',name,name));
  assert.deepEqual(rank(rows,'gain'),[]);assert.deepEqual(meant(rows,'gain'),[]);assert.deepEqual(rank(rows,'rain'),[]);assert.deepEqual(rank(rows,'wing').map(row=>row.label),['High-Wing Trainer']);
  const plan=made('page','plan','임무 생성',{note:'AAM, 비행 시뮬레이션',address:'#/uam/flight_map/plan'}),craft=made('page','shape','기체',{note:'AAM, 설계',address:'#/uam/flight_design'}),all=[plan,craft];
  for(const word of ['조종석','cockpit','날씨'])assert.deepEqual(rank(all,word),[plan],word);
  assert.deepEqual(rank(all,'gain'),[craft]);assert.deepEqual(meant(all,'whwhdtjr'),[plan],'the English keyboard');
  assert.equal(noteOf(plan,'cockpit'),'조종석, 추적 시점');assert.equal(noteOf(plan,'cockpit',true),'Cockpit view, chase view');assert.equal(noteOf(plan,'임무'),plan.note);assert.equal(noteOf(plan,''),plan.note);
  assert.deepEqual(rank([made('place','x','공지 도서관')],'지도'),[],'a word does not run over two');
});

test('the page in sight puts its rows first and takes them back',()=>{
  const {view,names}=palette();
  offerSearch('watch',()=>[{label:'KD1187',icon:'plane',press(){}}]);view.open();
  assert.equal(names()[0],'KD1187');assert.equal(view.list.querySelector('h3').textContent,'이 화면');view.close();
  offerSearch('watch',null);view.open();assert.equal(names().includes('KD1187'),false);
});

test('the rooms of 연구실 are named only once its number was given',()=>{
  const lab={solutions:[...catalog.solutions,solution('uam','flight_lab','flight_lab',[item('tunnel','flight_lab')])]};
  const shut=palette({catalog:()=>lab}),open=palette({catalog:()=>lab,labOpen:()=>true});
  shut.view.open();open.view.open();
  assert.deepEqual([shut,open].map(({names})=>names().includes('가상 풍동')),[false,true]);
});

test('a slip of the finger and the English keyboard still find the row, and only when nothing holds the word itself',async()=>{
  assert.equal(typed('버티포트'),'qjxlvhxm');assert.equal(slips('qjxlvhxm',typed('버티포드')),1);
  const {type,names,view}=palette();view.open();await settle();await settle();await settle();
  type('버티포드');assert.equal(names()[0],'버티포트');
  type('wkatlf');assert.deepEqual(names(),['잠실 버티포트']);
  type('ㅈㅏㅁ실');assert.deepEqual(names(),['잠실 버티포트']);
  type('버티포트');assert.equal(names().every(name=>name.includes('버티포트')),true);
  view.close();
});
