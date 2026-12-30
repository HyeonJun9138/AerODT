// What can stand on the picture, one table for the operations map and the flight rooms (2026-12-30): the words, their
// order and what each switch is kept as (view_settings.js `marks`). A page shows the rows of what it can draw; a mark
// switched off on one page is off on the others.
import {buildElement} from './dom_builder.js';
import {VIEW_START,viewSettingsOf} from './view_settings.js';

export const MAP_MARKS=Object.freeze([
  ['ports','버티포트 시설','Vertiport facilities'],['portLabels','버티포트 이름','Vertiport names'],['lights','버티포트 조명','Vertiport lights'],
  ['routes','항로와 경유점','Routes and waypoints'],['routeLabels','항로 이름과 경유점 고도','Route names and waypoint heights'],
  ['aircraft','기체','Aircraft'],['labels','기체 이름','Aircraft names'],['status','운항 상태','Flight status'],
  ['paths','비행 경로와 수직선','Flight paths and height lines'],['passengers','탑승, 하차 승객','Passengers boarding and leaving'],
].map(Object.freeze));
export const MARK_START=Object.freeze(Object.fromEntries([['all',true],...MAP_MARKS.map(([key])=>[key,true])]));

// The list 표시 of every page with a map (parts.js openMenu, stage_tools.js `display`): the same words in the same order
// under the same headings, wherever it is opened. [heading, [[key, word], …]].
export const DISPLAY_LIST=Object.freeze([
  [['기체','Aircraft'],[['aircraft','기체','Aircraft'],['labels','기체 이름','Aircraft names'],['status','운항 상태','Flight status'],['paths','비행 경로','Flight paths']]],
  [['버티포트','Vertiports'],[['ports','버티포트 시설','Vertiport facilities'],['portLabels','버티포트 이름','Vertiport names'],['lights','버티포트 조명','Vertiport lights'],['passengers','승객','Passengers']]],
  [['항로','Routes'],[['routes','항로와 경유점','Routes and waypoints'],['routeLabels','항로 이름과 고도','Route names and heights']]],
  [['배경 지도','Map'],[['places','지역 이름','Place names'],['airspace','비행금지, 제한 공역','Restricted airspace'],['buildings','건물','Buildings']]],
]);
// `all` gates only what flies and lands (view_settings.js); the background keeps its own switches.
const GATED=new Set(MAP_MARKS.map(([key])=>key));
const markOn=(value,key)=>key==='buildings'?value.buildings.shown:value.marks[key]&&(value.marks.all||!GATED.has(key));
const kept=new WeakMap();   // what stood before 모두 끄기, for the way back
// The rows, read afresh each time the menu is filled: give the function itself to the menu, `menu: () => displayRows({…})`.
// say(ko, en): the word in the page's language. has: the keys this page can draw (all of them unless it says).
// rows: the page's own rows, first in the list (비행 수치, 계기판 창 of a flight).
export function displayRows({document=globalThis.document,view=viewSettingsOf(document),say=ko=>ko,has=null,rows=[]}={}){
  const value=view.value,groups=DISPLAY_LIST.map(([title,marks])=>[title,marks.filter(([key])=>!has||has.includes(key))]).filter(([,marks])=>marks.length);
  const keys=groups.flatMap(([,marks])=>marks.map(([key])=>key)),shown=keys.filter(key=>markOn(value,key));
  const put=on=>{
    const marks={};let buildings;
    for(const [key,to] of Object.entries(on))if(key==='buildings')buildings={shown:to};else marks[key]=to;
    view.set({...(Object.keys(marks).length?{marks}:{}),...(buildings?{buildings}:{})});
  };
  // With everything off, one press brings back that one mark alone.
  const press=key=>value.marks.all||!GATED.has(key)?put({[key]:!markOn(value,key)})
    :put({...Object.fromEntries([...GATED].map(mark=>[mark,mark===key])),all:true});
  const off=()=>{kept.set(view,Object.fromEntries(keys.map(key=>[key,markOn(value,key)])));put(Object.fromEntries(keys.map(key=>[key,false])));};
  const on=()=>put({all:true,...(kept.get(view)??Object.fromEntries(keys.map(key=>[key,key==='buildings'||VIEW_START.marks[key]])))});
  return [...rows,...(rows.length?['rule']:[]),
    ...groups.flatMap(([[ko,en],marks])=>[{title:say(ko,en)},...marks.map(([key,word,english])=>({label:say(word,english),checked:markOn(value,key),keep:true,press:()=>press(key)}))]),
    'rule',shown.length?{icon:'close',label:say('모두 끄기','Hide all'),keep:true,press:off}:{icon:'check',label:say('모두 켜기','Show all'),keep:true,press:on}];
}

// The switches of a page that has only some of the marks (a flight room): the rows of the map's own list, by their keys.
// One row of 시각화: its word and the switch, on whichever page. `aria-checked` says whether it is on.
export const switchRow=(document,word,onclick,mark)=>buildElement(document,'button',{type:'button',role:'switch',class:'uam-display-row',...(mark?{'data-mark':mark}:{}),'aria-label':word,onclick},
  buildElement(document,'span',{text:word}),buildElement(document,'i',{'aria-hidden':'true'}));

