// The menu 비행 컨트롤 of everything that flies (2026-12-30, user request: 시뮬레이션과 운용은 모두 똑같이, 따로 만들지
// 말고 공용으로). A flight room (solutions/aam/flight_simulation/ui/flight_menus.js) and the map (app_topbar.js) open it
// from the same button: the page's own tiles first, then always the same six in this order. What a page does not have
// falls out and the grid closes up. Names, pictures, order and form are here (styles: flight-controls of
// app_sidebar.css); what a tile does belongs to the page.
import {iconNode} from './icons.js';

const word=(ko,en)=>Object.freeze({ko,en});
const tile=(id,icon,ko,en)=>Object.freeze({id,icon,ko,en});
export const CONTROLS=Object.freeze({icon:'sliders',short:word('컨트롤','Controls'),name:word('비행 컨트롤','Flight controls'),
  close:word('닫기','Close')});
export const CONTROL_TILES=Object.freeze([
  tile('capture','camera','촬영','Capture'),
  tile('data','chart','데이터','Data'),
  tile('display','layers','시각화','Visualization'),
  tile('weather','sun','날씨','Weather'),
  tile('settings','sliders','설정','Settings'),
  tile('help','help','도움말','Help'),
]);
// The tile of an aircraft that a hand flies, before the six: the flight room's panel, the map's input of the pilot.
export const FLIGHT_TILE=tile('flight','drone','조종','Controls');
export const controlTile=id=>id===FLIGHT_TILE.id?FLIGHT_TILE:CONTROL_TILES.find(item=>item.id===id)??null;
// The page's own tiles, then those of the six it has: `common` by their ids.
export const arrangeControls=(own,common)=>[...own,...CONTROL_TILES.map(({id})=>common[id])].filter(Boolean);

// The window 설정, one for every page (platform/web/view_settings_window.js openViewSettings). Until that window is
// there each page opens the one it has (`own`); with it this line becomes `group=>openViewSettings(group)`.
export const openSettings=(group,own)=>own(group);

// The head of the menu and of what a tile opens in its place: the way back to the tiles, the name, the close button.
export function controlsHead(document,{say,onBack,onClose}){
  const button=(name,label,press)=>{
    const node=document.createElement('button');node.type='button';node.className='adt-btn adt-btn--quiet adt-btn--s adt-icon-btn';
    node.append(iconNode(document,name,{size:16}));node.onclick=press;
    if(label){node.setAttribute('aria-label',label);node.title=label;}
    return node;
  };
  const root=document.createElement('div'),heading=document.createElement('strong');
  const back=button('back',say(CONTROLS.name.ko,CONTROLS.name.en),onBack),close=button('close',say(CONTROLS.close.ko,CONTROLS.close.en),onClose);
  root.className='flight-controls__head';back.hidden=true;
  root.append(back,heading,close);
  return {root,back,heading,close};
}
// A row of what a tile opens: the picture, the word and, where it has one, the key that does the same. `pressed` is for
// a row that switches something: true or false, or nothing for one that only acts.
export function controlRow(document,{id=null,icon,label,key=null,pressed=null,press}){
  const node=document.createElement('button'),name=document.createElement('span');
  node.type='button';node.className='adt-btn adt-btn--quiet adt-btn--s';node.onclick=press;
  if(id)node.id=id;
  name.textContent=label;node.append(iconNode(document,icon,{size:16}),name);
  if(key){
    const cap=document.createElement('kbd');cap.className='flight-controls__key';cap.textContent=key;
    node.append(cap);node.setAttribute('aria-keyshortcuts',key);
  }
  if(pressed!==null)node.setAttribute('aria-pressed',String(Boolean(pressed)));
  return node;
}
// The words over a part of the rows.
// A name and what is known, to be read only.
export function controlFact(document,name,value){
  const node=document.createElement('div'),label=document.createElement('span'),text=document.createElement('strong');
  node.className='flight-controls__fact';label.textContent=name;text.textContent=text.title=value;node.append(label,text);
  return node;
}
export function controlLabel(document,label){
  const node=document.createElement('div');node.className='flight-controls__label';node.textContent=label;
  return node;
}
