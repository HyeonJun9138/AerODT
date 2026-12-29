// The window 도움말 of a flight, the same in a flight room and on the map (2026-12-30): one row to a key or a movement of
// the hand, what it does beside it. The keys themselves are those of every flight (/visualization/flight_views.js
// FLIGHT_KEYS); a page adds the rows it has. Styles: flight-help of app_sidebar.css, the window is the weather's.
import {iconNode} from './icons.js';

const word=(ko,en)=>Object.freeze({ko,en});
// The caps that are words (DESIGN.md 글: no English beside or for Korean).
export const KEY_WORDS=Object.freeze({Space:word('스페이스','Space'),Drag:word('왼쪽 드래그','Left drag'),Pan:word('오른쪽 드래그','Right drag'),
  Wheel:word('휠','Wheel'),Finger:word('한 손가락','One finger'),Fingers:word('두 손가락','Two fingers')});
// What the hand does, for a mouse and for a touch screen.
export const HAND_HELP=Object.freeze({
  mouse:Object.freeze([['Drag',word('추적에서 기체 주위 회전, 조종석에서 둘러보기','Orbit the aircraft in Chase, look around in the cockpit')],
    ['Pan',word('추적에서 회전 중심 이동','Move the orbit centre in Chase')],
    ['Wheel',word('추적에서 거리, 조종석과 육안에서 화각','Distance in Chase, angle of view in the cockpit and Ground view')]]),
  touch:Object.freeze([['Finger',word('추적에서 기체 주위 회전, 조종석에서 둘러보기','Orbit the aircraft in Chase, look around in the cockpit')],
    ['Fingers',word('추적에서 거리, 조종석에서 화각','Distance in Chase, angle of view in the cockpit')]]),
});
export function helpWindow(document,{say}){
  const el=(tag,name=null,text=null)=>{const node=document.createElement(tag);if(name)node.className=name;if(text!==null)node.textContent=text;return node;};
  const title=say('조종 도움말','Controls help'),dialog=el('dialog','scene-weather flight-help'),head=el('header');
  dialog.setAttribute('aria-label',title);
  const close=el('button','adt-btn adt-btn--quiet adt-btn--s adt-icon-btn');close.type='button';close.setAttribute('aria-label',say('닫기','Close'));
  close.append(iconNode(document,'close',{size:16}));close.onclick=()=>dialog.close();
  head.append(iconNode(document,'help',{size:18}),el('h2',null,title),close);
  const lead=el('div'),grid=el('div','flight-help__rows');
  dialog.append(head,lead,grid);
  // The scene is not darkened behind it: a press outside closes it, as the weather's window.
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const {left,right,top,bottom}=dialog.getBoundingClientRect();
    if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom)dialog.close();
  });
  const add=(keys,description)=>{
    const row=el('div'),known=KEY_WORDS[keys],cap=el('kbd',null,known?say(known.ko,known.en):keys),label=el('span',null,description);
    row.append(cap,label);grid.append(row);
    return {row,label,keys:cap};
  };
  const hand=touch=>{for(const [keys,{ko,en}] of HAND_HELP[touch?'touch':'mouse'])add(keys,say(ko,en));};
  return {dialog,lead,grid,add,hand,open(){
    if(!dialog.isConnected)document.body.append(dialog);
    dialog.showModal();dialog.tabIndex=-1;dialog.focus?.({preventScroll:true});
  }};
}
