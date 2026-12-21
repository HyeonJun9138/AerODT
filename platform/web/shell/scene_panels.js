import {iconNode} from './icons.js';
import {updateReadout} from '../dom_builder.js';
import {soundCue} from './sound/cue.js';

// Panels that float over a page's scene (2026-11-23 user request: "전체 화면이 있고 창이 떠 있는 형태",
// "위에다가 통일을 시켜서 필요할 때만 켰다 껐다"). The scene (globe, map, 3D, plan) fills the page; each panel
// stands on glass at one edge of it (a dock) and is shown or hidden by one button in the studio frame's bar.
// Rules: design_system/DESIGN.md "장면과 떠 있는 창".
//
// A panel holds no state of its own: the page builds its contents once and keeps drawing them whether the
// panel is shown or not. Which panels are open is a browser-local preference per page, like the theme;
// nothing here reaches the server.
export const PANELS_KEY='aerodt.panels.v1';
export const DOCKS=Object.freeze(['left','right','bottom']);
// Below this scene width two side docks would meet: opening one side closes the other.
const NARROW=960;
// A phone (2026-12-16 user request "모바일 버전 화면에도"): one panel at a time, held upright or on its side. Held
// upright the docks are one sheet at the bottom of the scene (design_system/studio.css, SHEET_QUERY).
export const PHONE_QUERY='(max-width: 640px), (max-height: 500px) and (pointer: coarse)';
export const SHEET_QUERY='(max-width: 640px)';
// How long a closing panel takes to leave (--adt-motion-leave).
const LEAVE_MS=140;

export function readPanels(storage,page){
  try{const saved=JSON.parse(storage?.getItem(PANELS_KEY)??'{}')?.[page];return saved&&typeof saved==='object'?saved:{};}catch{return {};}
}
export function writePanels(storage,page,state){
  try{
    let all={};try{all=JSON.parse(storage?.getItem(PANELS_KEY)??'{}')??{};}catch{}
    all[page]=state;storage?.setItem(PANELS_KEY,JSON.stringify(all));
  }catch{}
}

export class ScenePanels{
  // host: the page element the scene fills (position:relative). toggles: where the buttons go (the frame's bar).
  // page: the key the open/closed choice is remembered under.
  // sceneTools: the scene keeps its own tools (시각화, …) at its top left; the left dock starts under them.
  // onChange(id, open): told after a panel is shown or hidden (a page that frames its scene into what the panels leave).
  constructor({document=globalThis.document,host,toggles=null,page,storage=globalThis.localStorage,label='패널',sceneTools=false,onChange=null}){
    Object.assign(this,{document,host,page,storage,onChange});
    this.panels=new Map();this.saved=readPanels(storage,page);
    const el=(tag,className)=>{const node=document.createElement(tag);if(className)node.className=className;return node;};
    this.el=el;
    this.root=el('div','adt-docks');
    if(sceneTools)this.root.dataset.tools='top-left';
    this.docks=Object.fromEntries(DOCKS.map(side=>{const dock=el('div',`adt-dock adt-dock--${side}`);dock.dataset.dock=side;return [side,dock];}));
    this.root.append(...Object.values(this.docks));
    host.append(this.root);
    this.group=el('div','adt-float-toggles');this.group.setAttribute('role','group');this.group.setAttribute('aria-label',label);
    toggles?.append(this.group);
    // Escape inside a panel closes that panel and gives the focus back to its button.
    this.onKey=event=>{
      if(event.key!=='Escape')return;
      const entry=[...this.panels.values()].find(item=>item.open&&item.panel.contains?.(event.target));
      if(!entry)return;
      event.preventDefault?.();event.stopPropagation?.();this.set(entry.id,false);(entry.returnFocus??entry.toggle).focus?.({preventScroll:true});
    };
    this.root.addEventListener?.('keydown',this.onKey);
    this.paint();
  }
  // id: stable name. title: the panel's name (also the button's). icon: a shell icon name. dock: left | right | bottom.
  // open: shown the first time (later the operator's choice wins). body: the panel's contents. width: a CSS length.
  // fixed: always shown while the page is (a playback bar): no button in the bar and no ×.
  add({id,title,icon='list',dock='left',open=true,body=null,width=null,flush=false,fixed=false,returnFocus=null}){
    if(this.panels.has(id))return this.panels.get(id);
    const el=this.el,document=this.document;
    const panel=el('section','adt-float');panel.dataset.panel=id;panel.setAttribute('aria-label',title);panel.hidden=true;
    panel.id=`adt-panel-${this.page}-${id}`.replace(/[^a-zA-Z0-9_-]/g,'-');
    if(width)panel.style.setProperty('--adt-float-width',width);
    if(fixed)panel.dataset.fixed='';
    const head=el('header','adt-float__head');
    const name=el('h2','adt-float__title');name.textContent=title;
    const meta=el('span','adt-float__meta');
    const toggle=el('button','adt-btn adt-btn--quiet adt-btn--s adt-float-toggle');toggle.type='button';
    head.append(name,meta);
    if(!fixed){
      const close=el('button','adt-btn adt-btn--quiet adt-btn--s adt-icon-btn adt-float__close');close.type='button';
      close.setAttribute('aria-label',`${title} 닫기`);close.title='닫기';close.append(iconNode(document,'close',{size:16}));
      close.onclick=()=>{this.set(id,false);(returnFocus??toggle).focus?.({preventScroll:true});};
      head.append(close);
    }
    const box=el('div',flush?'adt-float__body adt-float__body--flush':'adt-float__body');
    if(body)box.append(body);
    panel.append(head,box);
    toggle.title=title;toggle.setAttribute('aria-controls',panel.id);toggle.dataset.panel=id;
    const word=el('span','adt-float-toggle__label');word.textContent=title;
    toggle.append(iconNode(document,icon,{size:16}),word);
    toggle.onclick=()=>this.set(id,!this.isOpen(id));
    this.docks[DOCKS.includes(dock)?dock:'left'].append(panel);
    if(!fixed)this.group.append(toggle);
    const entry={id,title,dock:DOCKS.includes(dock)?dock:'left',panel,head,name,body:box,meta,toggle,open:false,fixed,returnFocus};
    this.panels.set(id,entry);
    let shown=fixed?true:typeof this.saved[id]==='boolean'?this.saved[id]:open;
    // On a phone the first panel to open keeps the sheet; the others wait for their buttons.
    if(shown&&!fixed&&this.phone()&&[...this.panels.values()].some(other=>other!==entry&&other.open&&!other.fixed))shown=false;
    this.set(id,shown,{save:false});
    return entry;
  }
  phone(){return Boolean(this.document.defaultView?.matchMedia?.(PHONE_QUERY)?.matches);}
  // The docks stand as one sheet along the bottom: what they cover of the scene is the sheet's height.
  sheet(){return Boolean(this.document.defaultView?.matchMedia?.(SHEET_QUERY)?.matches);}
  isOpen(id){return Boolean(this.panels.get(id)?.open);}
  setMeta(id,text){const entry=this.panels.get(id);if(entry)updateReadout(entry.meta,text);}
  // A panel whose name follows what it shows (the chosen node, the chosen satellite): its button keeps the same name.
  setTitle(id,text){
    const entry=this.panels.get(id);if(!entry||entry.name.textContent===text)return;
    entry.name.textContent=text??'';entry.panel.setAttribute('aria-label',text??entry.title);
  }
  set(id,open,{save=true}={}){
    const entry=this.panels.get(id);if(!entry)return;
    open=entry.fixed?true:Boolean(open);
    // Two side docks never meet: on a narrow scene the other side gives way, for now. That is the room's
    // choice, not the operator's: it is not remembered, so a wider window shows both again next time.
    // On a phone every other panel gives way, the same way.
    if(open&&!entry.fixed&&this.phone()){
      for(const other of this.panels.values())
        if(other!==entry&&other.open&&!other.fixed)this.set(other.id,false,{save:false});
    }else if(open&&entry.dock!=='bottom'&&(this.host.clientWidth||Infinity)<NARROW){
      for(const other of this.panels.values())
        if(other.open&&!other.fixed&&other.dock!==entry.dock&&other.dock!=='bottom')this.set(other.id,false,{save:false});
    }
    const changed=entry.open!==open;
    entry.open=open;entry.toggle.setAttribute('aria-pressed',String(open));
    this.present(entry,open,changed);
    if(save&&!entry.fixed){this.saved={...this.saved,[id]:open};writePanels(this.storage,this.page,this.saved);}
    this.paint();
    // Shown or put away by the viewer, a panel is heard; one the room moved aside for space is not.
    if(changed&&save)soundCue(open?'ui.open':'ui.close',{reason:'window'},this.document);
    if(changed)this.onChange?.(id,open);
  }
  // A panel that closes leaves as it came (ADR 20261129 움직임): it fades down, then is put away. Where motion is
  // off, or there is no window to time it (a test), it is put away at once.
  present(entry,open,changed){
    const panel=entry.panel,view=this.document.defaultView;
    if(entry.leaving){view?.clearTimeout?.(entry.leaving);entry.leaving=null;}
    delete panel.dataset.leaving;
    const moving=changed&&!open&&!panel.hidden&&view?.matchMedia?.('(prefers-reduced-motion: no-preference)')?.matches&&typeof view.setTimeout==='function';
    if(!moving){panel.hidden=!open;return;}
    panel.dataset.leaving='';
    entry.leaving=view.setTimeout(()=>{entry.leaving=null;delete panel.dataset.leaving;if(!entry.open)panel.hidden=true;},LEAVE_MS);
  }
  toggle(id){this.set(id,!this.isOpen(id));}
  paint(){
    for(const side of DOCKS)this.root.dataset[side]=[...this.panels.values()].some(entry=>entry.dock===side&&entry.open)?'open':'closed';
  }
  destroy(){
    for(const entry of this.panels.values())if(entry.leaving)this.document.defaultView?.clearTimeout?.(entry.leaving);
    this.root.removeEventListener?.('keydown',this.onKey);
    this.root.remove();this.group.remove();this.panels.clear();
  }
}
