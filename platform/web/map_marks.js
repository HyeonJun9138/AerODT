// What can stand on the picture, one table for the operations map and the flight rooms (2026-12-30): the words, their
// order and what each switch is kept as (view_settings.js `marks`). A page shows the rows of what it can draw; a mark
// switched off on one page is off on the others.
import {buildElement} from './dom_builder.js';
import {viewSettingsOf} from './view_settings.js';

export const MAP_MARKS=Object.freeze([
  ['ports','버티포트 시설','Vertiport facilities'],['portLabels','버티포트 이름','Vertiport names'],['lights','버티포트 조명','Vertiport lights'],
  ['routes','항로와 경유점','Routes and waypoints'],['routeLabels','항로 이름과 경유점 고도','Route names and waypoint heights'],
  ['aircraft','계획 비행체','Planned aircraft'],['labels','비행체 이름','Aircraft names'],['status','운항 상태','Flight status'],
  ['paths','비행 경로와 수직선','Flight paths and height lines'],['passengers','탑승, 하차 승객','Passengers boarding and leaving'],
].map(Object.freeze));
export const MARK_START=Object.freeze(Object.fromEntries([['all',true],...MAP_MARKS.map(([key])=>[key,true])]));

// The switches of a page that has only some of the marks (a flight room): the rows of the map's own list, by their keys.
// One row of 시각화: its word and the switch, on whichever page. `aria-checked` says whether it is on.
export const switchRow=(document,word,onclick,mark)=>buildElement(document,'button',{type:'button',role:'switch',class:'uam-display-row',...(mark?{'data-mark':mark}:{}),'aria-label':word,onclick},
  buildElement(document,'span',{text:word}),buildElement(document,'i',{'aria-hidden':'true'}));

export function markRows({document,view=viewSettingsOf(document),keys,language='ko'}){
  const rows=MAP_MARKS.filter(([key])=>keys.includes(key)).map(([key,ko,en])=>{
    return [key,switchRow(document,language==='en'?en:ko,()=>view.set({marks:{[key]:!view.value.marks[key]}}),key)];
  });
  const paint=()=>{for(const [key,row] of rows)row.setAttribute('aria-checked',String(view.value.marks[key]));};
  paint();
  const release=view.watch((_value,changed)=>{if(changed.includes('marks'))paint();});
  return {rows:rows.map(([,row])=>row),release};
}
