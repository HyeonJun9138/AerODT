// What the screen in sight must credit: the map, terrain and data providers, and Cesium ion.
// 2026-11-23 user request: credits must not sit on the scene ("항상 화면에 떠있어야 해? 표기를 어딘가 해 놓기만
// 하면"). The terms still decide two things (ADR 20261123_gui_unification): Cesium ion's logo stays on the main
// screen, and no provider's credit is dropped. So a page hands its credit elements here while it is in sight, and
// the workspace sidebar keeps the ion logo and one 출처 link at its foot; the list opens from there.
//
// The elements are moved, not copied: Cesium's credit display keeps writing into the container it was given,
// wherever that container now stands. A page that leaves takes nothing back; it hands them again when it returns.
export const CREDITS_EVENT='aerodt-credits';

// owner: a stable name for the page (one entry per owner). nodes: elements to show in the list (a Cesium
// creditContainer, a list of site sources). ion: the page draws Cesium ion content, so the logo must stay in sight.
// lines: plain credits as {label, url?} for sources that have no element of their own.
export function showCredits(document,owner,{nodes=[],ion=false,lines=[]}={}){
  send(document,{owner:String(owner),shown:true,nodes:nodes.filter(Boolean),ion:Boolean(ion),lines});
}
export function hideCredits(document,owner){
  send(document,{owner:String(owner),shown:false});
}
function send(document,detail){
  const Event=document?.defaultView?.CustomEvent??globalThis.CustomEvent;
  if(!detail.owner||typeof document?.dispatchEvent!=='function'||!Event)return;
  document.dispatchEvent(new Event(CREDITS_EVENT,{detail}));
}
// The Cesium ion logo as Cesium ships it, when Cesium is loaded.
export function ionLogoUrl(window=globalThis){
  try{return window?.Cesium?.buildModuleUrl?.('Assets/Images/ion-credit.png')??null;}catch{return null;}
}

// The list the sidebar keeps: who is in sight and what they credit. Pure, for the sidebar and the tests.
export class CreditBook{
  constructor(){this.owners=new Map();}
  take(detail){
    if(!detail?.owner)return false;
    if(detail.shown===false)return this.owners.delete(detail.owner);
    this.owners.set(detail.owner,{nodes:detail.nodes??[],ion:Boolean(detail.ion),lines:detail.lines??[]});
    return true;
  }
  get empty(){return this.owners.size===0;}
  get ion(){return [...this.owners.values()].some(entry=>entry.ion);}
  entries(){return [...this.owners].map(([owner,entry])=>({owner,...entry}));}
}
