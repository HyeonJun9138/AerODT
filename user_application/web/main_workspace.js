// Presentation-only home for the primary UAM task. Domain controllers own their
// drafts and feeds; switching tasks only changes which mounted page is visible.
// The task floats at the right of the map the way an artifact stands beside a chat
// (DESIGN.md "작업공간 사이드바"): the sidebar on the left, the map in the middle and
// the window on the right. 크게 보기 widens it over the map.
import {iconSvg} from './shell/icons.js';
const DEFAULT_MIN_WIDTH=620;
const CONTEXT_WIDTH=218;
const MAP_MIN_WIDTH=350;
// The window's margin to the screen edges and the bar, and its share of the area right of the sidebar.
const GAP=12;
const SHARE=.43;
// Beside the map the window is as tall as its page asks (DESIGN.md 공간과 해상도: no empty box under a short page), up to
// the room under the bar, and never shorter than FIT_MIN. A page that shrinks by less than FIT_SLACK keeps its height, so
// a live page does not make the window's edge flicker; a page that keeps changing is measured at most every FIT_INTERVAL.
const FIT_MIN=160;
const FIT_SLACK=24;
const FIT_INTERVAL=250;
// A window coming in takes the heights its page asks for at once while it fades in (--adt-motion-panel, 200 ms) and its
// page fills; after that it glides as its page changes.
const SETTLE_MS=320;
// A page that asks for less waits SHRINK_HOLD before the window gives the room back, so a tab still filling (its rows come
// from the server) does not fold the window up only to open it again a moment later (2026-11-24: 이해관계자 › 버티포트 went
// 201 → 160 → 1004, 시뮬레이션 › 단일 비행 860 → 164 → 744). Asking again for about the same height (within FIT_SLACK)
// does not start the wait over; asking for more ends it at once.
const SHRINK_HOLD=500;
// While the window glides to another width (크게 보기 ↔ 지도와 함께, another task, the sidebar folding) its page wraps
// differently at every step: it is measured once the window stands at its width, or after MOVE_LIMIT however it stands
// (2026-11-24: back from 크게 보기 the window dipped 1004 → 507 → 877, measured mid-glide).
const MOVE_LIMIT=400;
// The window cannot stand beside the map: 지도와 함께 says why instead of doing nothing.
export const SIDE_UNAVAILABLE='화면이 좁아 크게 보기만';
// Fields that are not typed into: the window may change its height while one of them has the focus.
const NOT_TYPED=new Set(['button','checkbox','radio','range','color','file','submit','reset','image','hidden']);

// Fraction of the actual Cesium canvas at the centre of the unobstructed map.
export function mapCentreX(viewport,rail,side){
  if(!side||!viewport?.width)return .5;
  const left=Math.max(viewport.left,rail?.right??0);
  return Math.max(0,Math.min(1,(left+side.left-2*viewport.left)/(2*viewport.width)));
}
export function mainWorkspaceLayout({width,height,rail=76,minWidth=DEFAULT_MIN_WIDTH,mapMinWidth=MAP_MIN_WIDTH,mode='side',context=true,top=78,bottom=GAP}){
  // area: everything right of the sidebar. Beside the map the window may take what leaves the map its strip on the left.
  const area=Math.max(180,width-rail),room=Math.max(180,area-2*GAP),sideRoom=area-GAP-mapMinWidth;
  const focus=mode==='focus'||width<=900||sideRoom<minWidth;
  const showContext=context&&(focus?room:sideRoom)>=minWidth+CONTEXT_WIDTH;
  const contextWidth=showContext?CONTEXT_WIDTH:0;
  const panelWidth=focus?room:Math.min(sideRoom,Math.max(minWidth+contextWidth,Math.round(area*SHARE)));
  return {left:width-GAP-panelWidth,right:GAP,width:panelWidth,workWidth:panelWidth-contextWidth,context:showContext,
    mode:focus?'focus':'side',top:Math.min(Math.max(GAP,top),Math.max(GAP,height-180)),
    bottom:Math.max(8,bottom)};
}

// The window's height beside the map: what its page asks for (natural: header and borders included), between FIT_MIN and
// the room under the bar. It grows at once; a shrink smaller than the slack waits, and so does a larger one while `hold`
// (the page has not asked for it for SHRINK_HOLD yet); while the operator types in it the window keeps the height it has
// and only grows, so a field never moves under the caret.
// A page not measured yet keeps the height the window has, or takes the room when the window has none.
export function fittedHeight({available,natural,current=null,typing=false,hold=false,min=FIT_MIN,slack=FIT_SLACK}){
  const known=Number.isFinite(current)&&current>0;
  if(!Number.isFinite(natural)||natural<=0)return known?Math.min(current,available):available;
  const wanted=Math.min(available,Math.max(Math.min(min,available),Math.ceil(natural)));
  if(!known)return wanted;
  const kept=Math.min(current,available);
  if(wanted>=kept)return wanted;
  return typing||hold||kept-wanted<slack?kept:wanted;
}

const visibleRect=(window,node)=>{
  if(!node||node.hidden||window.getComputedStyle(node).display==='none')return null;
  const r=node.getBoundingClientRect();return r.width>0&&r.height>0?r:null;
};
// Every element of a page, inside its shadow roots too, that is scrolled away from its top.
function scrolledIn(root){
  const found=[];
  const walk=node=>{for(const child of node?.children??[]){
    if(child.scrollTop>0)found.push([child,child.scrollTop]);
    if(child.shadowRoot)walk(child.shadowRoot);
    walk(child);
  }};
  walk(root);return found;
}
// The element a page's content stands in: a work window's #drawer-body in its shadow root, else the page itself.
const contentOf=node=>node?.shadowRoot?.getElementById?.('drawer-body')??node??null;
function markWorkButton(button,open){
  if(!button)return;
  button.setAttribute('aria-expanded',String(open));
  if(open)button.setAttribute('data-work-active','true');else button.removeAttribute('data-work-active');
}

export class MainWorkspace{
  constructor({document=globalThis.document,window=globalThis.window,rail=document?.getElementById?.('rail'),storage}={}){
    Object.assign(this,{document,window,rail});this.entries=new Map();this.actions=new Map();
    try{this.storage=storage??window.localStorage;this.mode=this.storage?.getItem('aerodt.main-workspace.v1')==='focus'?'focus':'side';}
    catch{this.mode='side';}
    this.contextWanted=true;this.contextOverlay=false;this.active=null;this.frame=null;
    // What the page beside the map asks for (fitting): its natural height, whether that is out of date, when it was
    // last measured, and the height the window was given from it; since when it asks for less (low) and since when the
    // window glides to another width (moving); the next layout asked for (timer, due).
    this.fit={natural:null,stale:true,at:-Infinity,height:null,timer:null,due:null,target:null,low:null,moving:null};
  }
  el(tag,props={}){const node=this.document.createElement(tag);for(const [key,value] of Object.entries(props)){
    if(key==='class')node.className=value;else if(key==='text')node.textContent=value;
    else if(key==='onclick')node.onclick=value;else node.setAttribute(key,String(value));
  }return node;}
  start(){
    this.root=this.el('section',{id:'main-workspace',class:'mw-root','aria-label':'UAM 주 작업면'});
    this.root.hidden=true;
    this.header=this.el('header',{class:'mw-header'});
    this.menuButton=this.el('button',{type:'button',class:'mw-icon mw-menu','aria-label':'작업 메뉴 보기',title:'작업 메뉴',text:'☰',onclick:()=>{
      if(this.root.dataset.context==='open'){this.contextWanted=false;this.contextOverlay=false;}
      else if(this.root.dataset.context==='overlay')this.contextOverlay=false;
      else{this.contextWanted=true;this.contextOverlay=true;}
      this.updateLayout();}});
    this.title=this.el('strong',{class:'mw-title',text:'작업'});
    this.sideButton=this.el('button',{type:'button',class:'mw-mode',text:'지도와 함께',onclick:()=>this.setMode('side')});
    this.focusButton=this.el('button',{type:'button',class:'mw-mode',text:'크게 보기',onclick:()=>this.setMode('focus')});
    this.mapButton=this.el('button',{type:'button',class:'mw-icon','aria-label':'지도만 보기',title:'지도만 보기',onclick:()=>this.minimize()});
    this.closeButton=this.el('button',{type:'button',class:'mw-icon mw-close','aria-label':'작업 닫기',title:'작업 닫기 (운항은 계속)',onclick:()=>this.closeActive()});
    this.menuButton.innerHTML=iconSvg('sidebar',{size:17});this.mapButton.innerHTML=iconSvg('minus',{size:17});
    this.closeButton.innerHTML=iconSvg('close',{size:17});
    // Beside the map or large is one choice of two, drawn as one segmented control.
    const modes=this.el('div',{class:'mw-modes',role:'group','aria-label':'작업면 배치'});modes.append(this.sideButton,this.focusButton);
    this.header.append(this.menuButton,this.title,modes,this.mapButton,this.closeButton);
    this.main=this.el('div',{class:'mw-main'});
    this.context=this.el('aside',{class:'mw-context','aria-label':'현재 작업의 메뉴'});
    this.contextList=this.el('div',{class:'mw-context-list'});this.context.append(this.contextList);
    this.pages=this.el('div',{class:'mw-pages'});this.main.append(this.context,this.pages);
    this.root.append(this.header,this.main);this.document.body.append(this.root);
    this.resized=()=>this.scheduleLayout();this.window.addEventListener('resize',this.resized);
    this.observer=new this.window.MutationObserver(()=>this.scheduleLayout());
    this.observer.observe(this.document.body,{childList:true});
    this.focusObserver=new this.window.MutationObserver(()=>this.scheduleLayout());
    // Focus mode, and the sidebar folding or giving way, change the room the window has.
    this.focusObserver.observe(this.document.body,{attributes:true,attributeFilter:['data-focus','data-app-sidebar']});
    this.resizeObserver=this.window.ResizeObserver?new this.window.ResizeObserver(()=>this.scheduleLayout()):null;
    // The page beside the map changes its height (a group opens, a tab changes, rows arrive): the window follows it.
    this.pageSizes=this.window.ResizeObserver?new this.window.ResizeObserver(()=>this.refit()):null;
    this.pageChanges=new this.window.MutationObserver(()=>this.refit());
    // Typing ends: a height held while the operator typed may follow the page again.
    this.typed=()=>this.refit();this.root.addEventListener?.('focusout',this.typed);
    this.scheduleLayout();return this;
  }
  // The page's size may have changed: measure it again at the next layout.
  refit(){this.fit.stale=true;this.scheduleLayout();}
  // Watch the page in sight for what changes its height: its content's boxes, and what opens, closes or changes in it.
  watchPage(entry){
    const fit=this.fit,content=entry?contentOf(entry.node):null;
    if(fit.target!==content){
      this.pageChanges?.disconnect();fit.target=content;fit.kids=null;
      if(content)this.pageChanges?.observe(entry.node.shadowRoot??entry.node,{subtree:true,childList:true,attributes:true,
        attributeFilter:['hidden','open','class','style','aria-expanded','aria-selected','data-state']});
    }
    // The boxes watched are the content's own and its children's, made again when its children change.
    const kids=content?[content,...(content.children??[])]:[];
    if(fit.kids&&kids.length===fit.kids.length&&kids.every((kid,at)=>kid===fit.kids[at]))return;
    this.pageSizes?.disconnect();fit.kids=kids;
    if(this.pageSizes)for(const node of kids)this.pageSizes.observe(node);
  }
  // The operator is typing in the window: a text field in it (inside its shadow roots too) has the focus.
  typing(){
    let node=this.document.activeElement;
    if(!node||!this.root?.contains?.(node))return false;
    while(node.shadowRoot?.activeElement)node=node.shadowRoot.activeElement;
    if(node.isContentEditable||node.tagName==='TEXTAREA')return true;
    return node.tagName==='INPUT'&&!NOT_TYPED.has(String(node.type||'text').toLowerCase());
  }
  // What the page asks for at the window's present width: the header and borders, and the taller of the page and the
  // task menu, the page laid out for a moment at the height of its content. Every scroller in it keeps its place.
  naturalHeight(entry){
    const page=entry?.page;
    if(typeof this.root?.getBoundingClientRect!=='function'||typeof page?.getBoundingClientRect!=='function'||!page.style)return null;
    const kept=scrolledIn(page);
    const frame=this.root.getBoundingClientRect().height-(this.pages.getBoundingClientRect?.().height??0);
    const height=page.style.height||'';
    page.style.height='max-content';
    const content=page.getBoundingClientRect().height;
    page.style.height=height;
    for(const [node,top] of kept)if(node.scrollTop!==top)node.scrollTop=top;
    const menu=this.root.dataset.context==='open'?this.contextList.getBoundingClientRect?.().height??0:0;
    return frame>0&&content>0?frame+Math.max(content,menu):null;
  }
  // The height the window beside the map takes now, at the width it is given. A page that keeps changing is measured at
  // most every FIT_INTERVAL; the last measure stands meanwhile and the next one is already asked for.
  fittedFor(entry,available,width=null){
    const fit=this.fit,now=this.window.performance?.now?.()??Date.now(),typing=this.typing();
    // Still gliding to its width: the window keeps its height (the room, when it has none yet) and looks again shortly.
    const drawn=this.root.getBoundingClientRect?.().width;
    if(Number.isFinite(width)&&Number.isFinite(drawn)&&Math.abs(drawn-width)>1){
      fit.moving??=now;
      if(now-fit.moving<MOVE_LIMIT){this.later(16);return fittedHeight({available,natural:null,current:fit.height});}
    }else fit.moving=null;
    fit.passes=(fit.passes??0)+1;
    if((fit.stale||fit.natural===null)&&!typing){
      // A page just put in the window is measured at once, frame after frame, until it has something to measure; so is
      // the page of a window coming in, for as long as it comes in (its rows arrive while it fades in: 2026-11-24 the live
      // page stood 250 ms at 160 px, measured before its form came, before it took the room).
      const coming=this.root.dataset?.settling!==undefined||entry.kind==='work-simulation';
      const wait=coming||fit.natural===null&&fit.passes<=3?0:FIT_INTERVAL-(now-fit.at);
      if(wait<=0){fit.natural=this.naturalHeight(entry);fit.stale=false;fit.at=now;}
      else this.later(wait);
    }
    const asked={available,natural:fit.natural,current:fit.height,typing};
    let height=fittedHeight(asked);
    // Less than the window has: given back once the page has asked for it for SHRINK_HOLD.
    if(entry.kind!=='work-simulation'&&fit.natural!==null&&Number.isFinite(fit.height)&&height<Math.min(fit.height,available)){
      if(!fit.low||Math.abs(fit.natural-fit.low.natural)>FIT_SLACK)fit.low={at:now,natural:fit.natural};
      const wait=SHRINK_HOLD-(now-fit.low.at);
      if(wait>0){height=fittedHeight({...asked,hold:true});this.later(wait);}
    }else fit.low=null;
    // Only a height taken from the page is remembered: the first measure of a window coming in is exact.
    if(fit.natural!==null)fit.height=height;
    return height;
  }
  // A layout again in `ms`; the earliest one asked for stands.
  later(ms){
    const fit=this.fit,wait=Math.max(0,ms),due=(this.window.performance?.now?.()??Date.now())+wait;
    if(!this.window.setTimeout||(fit.timer!==null&&fit.due<=due))return;
    if(fit.timer!==null)this.window.clearTimeout?.(fit.timer);
    fit.due=due;fit.timer=this.window.setTimeout(()=>{fit.timer=null;this.scheduleLayout();},wait);
  }
  // The window taken from beside the map: the next fit starts from the page, not from the last height.
  resetFit(){Object.assign(this.fit,{natural:null,stale:true,height:null,passes:0,low:null,moving:null});}
  // Heights change without gliding for SETTLE_MS (main_workspace.css [data-settling]), then glide again.
  settle(){
    this.root.dataset.settling='';
    if(this.settleTimer!=null)this.window.clearTimeout?.(this.settleTimer);
    this.settleTimer=this.window.setTimeout?.(()=>{this.settleTimer=null;if(this.root)delete this.root.dataset.settling;},SETTLE_MS)??null;
  }
  watchHud(){
    if(!this.resizeObserver)return;
    const nodes=['.sc-surface','.flight-console-surface','.adb-surface','.ww-shelf'].map(selector=>this.document.querySelector(selector)).filter(Boolean);
    for(const node of nodes)if(!this.watched?.has(node)){
      this.watched??=new Set();this.watched.add(node);this.resizeObserver.observe(node);
    }
  }
  scheduleLayout(){if(this.frame!==null)return;this.frame=this.window.requestAnimationFrame(()=>{this.frame=null;this.updateLayout();});}
  create(options={}){
    const node=this.el('div',{class:'mw-panel'});
    return {node,entry:this.manage(node,options)};
  }
  manage(node,options={}){
    const page=this.el('section',{class:'mw-page'});page.hidden=true;page.append(node);this.pages.append(page);
    const label=options.label??'작업';
    const button=options.button??this.document.getElementById?.(`mode-${String(options.kind??'').replace(/^work-/,'')}`)??null;
    const entry={...options,node,page,button,label,minWidth:options.minWidth??DEFAULT_MIN_WIDTH};this.entries.set(node,entry);
    this.reveal(node);return entry;
  }
  reveal(node){
    const entry=this.entries.get(node);if(!entry)return;
    this.finishMapAction(false);
    this.beforeReveal?.();
    // Another page asks for its own height. A work window's page is filled just after this, so it is measured again at
    // the next frame; until then the window keeps its height. A window that is coming in takes its heights at once.
    if(this.active!==entry){
      const fresh=this.root.hidden;Object.assign(this.fit,{natural:null,stale:true,passes:0,low:null});
      if(fresh){this.fit.height=null;this.settle();}
      this.scheduleLayout();
    }
    if(this.active&&this.active!==entry){this.active.page.hidden=true;markWorkButton(this.active.button,false);this.active.onDeactivate?.();}
    if(!this.active)for(const other of this.entries.values())if(other!==entry)other.page.hidden=true;
    this.active=entry;this.contextWanted=(this.actions.get(entry.kind)?.length??0)>0;this.contextOverlay=false;entry.page.hidden=false;markWorkButton(entry.button,true);
    this.root.hidden=false;this.title.textContent=entry.button?.dataset?.workLabel||entry.label;entry.onActivate?.();
    this.paintContext();this.updateLayout();return entry;
  }
  isVisible(node){return Boolean(this.active?.node===node&&!this.root.hidden&&this.document.body.dataset.focus!=='on');}
  setActions(kind,actions){this.actions.set(kind,actions);if(this.active?.kind===kind){this.contextWanted=actions.length>0;this.paintContext();this.updateLayout();}}
  paintContext(){
    if(!this.contextList)return;this.contextList.replaceChildren();
    const current=this.active;if(!current)return;
    const heading=this.el('div',{class:'mw-context-title',text:current.button?.dataset?.workLabel||current.label});this.contextList.append(heading);
    for(const action of this.actions.get(current.kind)??[]){
      const button=this.el('button',{type:'button',class:'mw-context-action',text:action.label,
        title:action.description??action.label,onclick:()=>{const wasOverlay=this.root.dataset.context==='overlay';
          action.run();this.contextOverlay=false;this.paintContext();this.updateLayout();
          if(wasOverlay)this.menuButton.focus();
          else [...this.contextList.querySelectorAll('button')].find(item=>item.textContent===action.label)?.focus();}});
      button.setAttribute('aria-current',String(Boolean(action.current?.())));
      this.contextList.append(button);
    }
  }
  setMode(mode){this.mode=mode==='focus'?'focus':'side';try{this.storage?.setItem('aerodt.main-workspace.v1',this.mode);}catch{}
    this.updateLayout();}
  // A temporary tool on the map keeps the form mounted and its scroll position
  // intact. Leaving the form by any route must also release pointer capture.
  showMapAction({kind,title,hint,label,onEnd,restore}){
    if(!this.active||this.root.hidden)return false;
    this.finishMapAction(false);
    const strip=this.el('div',{class:'mw-map-action',role:'group','aria-label':label});
    const heading=this.el('strong',{role:'status','aria-live':'polite',text:title});
    const info=this.el('div',{class:'mw-map-info'});info.append(heading);
    if(hint)info.append(this.el('span',{text:hint}));
    const done=this.el('button',{type:'button','data-action':'return',text:label,onclick:()=>this.finishMapAction()});
    strip.append(info,done);this.root.append(strip);
    this.mapAction={kind,strip,heading,onEnd,restore};
    this.root.setAttribute('data-map-action',kind);this.updateLayout();done.focus?.({preventScroll:true});
    return true;
  }
  setMapActionTitle(title){
    const heading=this.mapAction?.heading;
    if(heading&&heading.textContent!==title)heading.textContent=title;
  }
  finishMapAction(focus=true){
    const current=this.mapAction;if(!current)return;
    this.mapAction=null;this.root.removeAttribute('data-map-action');current.strip.remove();
    current.onEnd?.();this.refit();this.updateLayout();
    if(focus)current.restore?.();
  }
  escape({selected=false}={}){
    if(this.mapAction){this.finishMapAction();return true;}
    if(!this.active||selected)return false;
    if(this.contextOverlay){
      this.contextOverlay=false;this.updateLayout();this.menuButton.focus?.();
    }else this.minimize();
    return true;
  }
  minimize({focus=true}={}){if(!this.active)return;this.finishMapAction(false);this.active.onDeactivate?.();this.active.page.hidden=true;markWorkButton(this.active.button,false);
    const button=this.active.button;this.active=null;this.root.hidden=true;this.updateLayout();if(focus)button?.focus();}
  closeActive(){if(!this.active)return;const entry=this.active;entry.onClose?.();
    if(this.entries.has(entry.node))this.release(entry.node);
    entry.button?.focus();}
  release(node){const entry=this.entries.get(node);if(!entry)return;
    if(this.active===entry)this.finishMapAction(false);
    this.entries.delete(node);entry.page.remove();markWorkButton(entry.button,false);
    if(this.active===entry){this.active=null;const next=this.reopenPrevious!==false&&[...this.entries.values()].at(-1);
      if(next)this.reveal(next.node);else{this.root.hidden=true;this.updateLayout();}}
    else this.updateLayout();
  }
  // The bottom of the frame's bar over a map workspace (shell/app_sidebar.js), or null where there is none.
  barBottom(){
    const bar=visibleRect(this.window,this.document.getElementById?.('app-topbar'));
    if(bar)return bar.bottom;
    const height=parseFloat(this.window.getComputedStyle?.(this.document.body)?.getPropertyValue?.('--app-topbar-height'));
    return height>0?height:null;
  }
  updateLayout(){
    if(!this.root)return;this.watchHud();
    const body=this.document.body;
    if(this.root.hidden||!this.active||body.dataset.focus==='on'){body.style.removeProperty('--right-offset');return;}
    const width=this.window.innerWidth,height=this.window.innerHeight;
    const rail=this.rail?.getBoundingClientRect?.().width??(width<=700?56:76);
    if(this.mapAction){
      const available=width-rail;
      const size=Math.min(536,Math.max(1,available-2*GAP));
      Object.assign(this.root.style,{left:'auto',right:`${Math.round((available-size)/2)}px`,
        width:`${size}px`,top:`${Math.round(this.barBottom()??66)+GAP}px`,height:'auto',bottom:'auto'});
      body.style.removeProperty('--right-offset');return;
    }
    const simulationFlow=this.active.kind==='work-simulation'?this.active.node.dataset.simulationFlow:null;
    const setup=['single','multi','records'].includes(simulationFlow);
    // The settings stand beside the map and offer no other placement (2026-12-17, the owner: "지도와 함께라는 표기는
    // 없애버려, 그냥 항상 하나로 통일"); on a screen too narrow for that the layout widens them by itself.
    const settings=this.active.kind==='work-settings';
    const preferred=setup?480:this.active.minWidth;
    const find=selector=>visibleRect(this.window,this.document.querySelector(selector));
    // A visible transport console, or the aircraft dashboard along the bottom, needs a wider map strip beside the window.
    const consoles=['.sc-surface','.flight-console-surface'].map(find).filter(Boolean);
    const mapMinWidth=consoles.length||find('.adb-surface')?680:MAP_MIN_WIDTH;
    // The window starts under the frame's bar; with no bar, under the line of the chips and the clock.
    const bar=this.barBottom(),start=bar===null?78:Math.round(bar)+GAP;
    const options={width,height,rail,minWidth:preferred,mapMinWidth,mode:setup||settings?'side':this.mode,context:this.contextWanted};
    const first=mainWorkspaceLayout({...options,top:start});
    // 크게 보기 covers the map, so it stays clear of what stands over the map: a console above it, the aircraft
    // dashboard and the minimised windows below it. Beside the map those stand in the map's strip instead.
    const hud=[find('.sc-surface'),find('#clock')].filter(Boolean);
    const top=first.mode==='focus'?Math.max(start,...hud.map(r=>Math.round(r.bottom)+8)):start;
    const below=first.mode==='focus'?['.flight-console-surface','.adb-surface','.ww-shelf'].map(find).filter(Boolean):[];
    // On a phone the credit line stands at the bottom left of the map (app_sidebar.css --app-credit-room): the window ends above it.
    const creditRoom=parseFloat(this.window.getComputedStyle?.(body)?.getPropertyValue?.('--app-credit-room'))||0;
    const layout=mainWorkspaceLayout({...options,top,bottom:Math.max(GAP+creditRoom,...below.map(r=>Math.round(height-r.top)+8))});
    const environmentEditor=this.active.kind==='work-environment';
    const networkEditor=environmentEditor||simulationFlow==='network';
    const side=layout.mode==='side';
    // Forms read better narrow beside the map; the network editors stay narrow even when the screen forces the
    // window large, so the map they pick places on stays in sight.
    const panelWidth=side&&this.active.preferredWidth?Math.min(layout.width,this.active.preferredWidth):networkEditor?
      Math.min(layout.width,width<=900?Math.max(300,Math.round((width-rail)*.72)):600):
      setup?Math.min(layout.width,600):layout.width;
    this.root.dataset.mode=layout.mode;this.root.dataset.context=layout.context?'open':this.contextOverlay?'overlay':'closed';
    this.root.dataset.simulationFlow=environmentEditor?'network':simulationFlow??'';
    this.active.node.dataset.contextVisible=String(layout.context||this.contextOverlay);
    const emptyAnalysis=this.active.kind==='work-analysis'&&
      this.active.node.shadowRoot?.querySelector('.oa-window')?.dataset.empty==='true';
    const availableHeight=Math.max(80,height-layout.top-layout.bottom);
    // What stands on the map moves left of the window beside it (DESIGN.md: --right-offset), except the camera tools,
    // which keep their corner under the window. 크게 보기 covering the map
    // moves nothing. A network editor kept narrow on a small screen still leaves the map at its side its tools, unless
    // a console or the dashboard spans the map above or below it.
    const beside=side||panelWidth<layout.width&&!consoles.length&&!below.length;
    // An empty analysis needs only a short window. Over the map (크게 보기) a short window ends above the camera tools
    // in the corner instead of cutting them in two; with no room for that it covers them.
    let windowHeight=emptyAnalysis?Math.min(440,availableHeight):availableHeight;
    // Beside the map any other page sets the window's height (fittedFor); 크게 보기 keeps the full height, except on a
    // phone, where a short page leaves the map in sight under it (2026-12-16 user request "모바일 버전 화면에도").
    const phone=width<=640;
    // An analysis is as tall as the room it has, except an empty one: its heading and two buttons stood at the top of
    // a 440 px window (2026-12-17, the owner: "창 높이 같은 것도 신경 써 줘"). Beside the map it is as tall as they are.
    const fitting=(side||phone)&&(this.active.kind!=='work-analysis'||emptyAnalysis)&&simulationFlow!=='multi';
    // Anchored to the right edge: a narrower task gives the map more room, never a gap at the window's side. It is placed
    // before its page is measured, so the page is measured at the width it is shown at.
    Object.assign(this.root.style,{left:'auto',right:`${layout.right}px`,width:`${panelWidth}px`,top:`${layout.top}px`,bottom:'auto'});
    this.watchPage(fitting?this.active:null);
    if(fitting)windowHeight=this.fittedFor(this.active,availableHeight,panelWidth);else this.resetFit();
    // Fitted or not, an empty analysis is never taller than its short window.
    if(emptyAnalysis)windowHeight=Math.min(windowHeight,440,availableHeight);
    const camera=!beside&&windowHeight<availableHeight?find('#camera'):null;
    if(camera&&layout.top+windowHeight>camera.top-GAP){
      const room=Math.round(camera.top)-GAP-layout.top;windowHeight=room>=200?room:availableHeight;
    }
    this.root.style.height=`${windowHeight}px`;
    const fixed=networkEditor||setup||settings;
    if(this.sideButton.hidden!==fixed)this.sideButton.hidden=fixed;
    if(this.focusButton.hidden!==fixed)this.focusButton.hidden=fixed;
    const expanded=String(layout.context||this.contextOverlay);
    if(this.menuButton.getAttribute('aria-expanded')!==expanded)this.menuButton.setAttribute('aria-expanded',expanded);
    // When the room beside the map is narrower than the task, 지도와 함께 cannot take effect: it is off, and says why.
    const sideFits=mainWorkspaceLayout({...options,top:start,mode:'side'}).mode==='side';
    if(this.sideButton.disabled!==!sideFits)this.sideButton.disabled=!sideFits;
    if(sideFits)this.sideButton.removeAttribute('title');else if(this.sideButton.getAttribute('title')!==SIDE_UNAVAILABLE)this.sideButton.setAttribute('title',SIDE_UNAVAILABLE);
    if(this.sideButton.getAttribute('aria-pressed')!==String(side))this.sideButton.setAttribute('aria-pressed',String(side));
    if(this.focusButton.getAttribute('aria-pressed')!==String(!side))this.focusButton.setAttribute('aria-pressed',String(!side));
    if(beside)body.style.setProperty('--right-offset',`${panelWidth+2*GAP}px`);
    else body.style.removeProperty('--right-offset');
  }
  destroy(){this.finishMapAction(false);this.observer?.disconnect();this.focusObserver?.disconnect();this.resizeObserver?.disconnect();
    this.pageSizes?.disconnect();this.pageChanges?.disconnect();this.root?.removeEventListener?.('focusout',this.typed);
    if(this.fit.timer!==null)this.window.clearTimeout?.(this.fit.timer);this.fit.timer=null;
    if(this.settleTimer!=null)this.window.clearTimeout?.(this.settleTimer);this.settleTimer=null;
    this.window.removeEventListener('resize',this.resized);if(this.frame!==null)this.window.cancelAnimationFrame(this.frame);
    this.document.body.style.removeProperty('--right-offset');
    for(const entry of this.entries.values())markWorkButton(entry.button,false);
    this.root?.remove();this.entries.clear();this.active=null;}
}
