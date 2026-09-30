// Presentation-only home for the primary UAM task. Domain controllers own their
// drafts and feeds; switching tasks only changes which mounted page is visible.
const DEFAULT_MIN_WIDTH=620;
const CONTEXT_WIDTH=218;
const MAP_MIN_WIDTH=350;

export function mainWorkspaceLayout({width,height,rail=76,minWidth=DEFAULT_MIN_WIDTH,mapMinWidth=MAP_MIN_WIDTH,mode='side',context=true,top=78,bottom=12}){
  const left=rail+8,available=Math.max(180,width-left-12);
  const focus=mode==='focus'||width<=900||available<minWidth+mapMinWidth+12;
  const showContext=context&&(focus?available>=minWidth+CONTEXT_WIDTH+12:available>=minWidth+mapMinWidth+CONTEXT_WIDTH+18);
  const contextWidth=showContext?CONTEXT_WIDTH:0;
  const workWidth=focus?available-contextWidth:
    Math.min(Math.max(minWidth,Math.round(available*.58)),available-mapMinWidth-contextWidth-10);
  const panelWidth=Math.max(180,Math.min(available,workWidth+contextWidth));
  return {left,width:panelWidth,workWidth:panelWidth-contextWidth,context:showContext,
    mode:focus?'focus':'side',top:Math.min(Math.max(66,top),Math.max(66,height-180)),
    bottom:Math.max(8,bottom)};
}

const visibleRect=(window,node)=>{
  if(!node||node.hidden||window.getComputedStyle(node).display==='none')return null;
  const r=node.getBoundingClientRect();return r.width>0&&r.height>0?r:null;
};

export class MainWorkspace{
  constructor({document=globalThis.document,window=globalThis.window,rail=document?.getElementById?.('rail'),storage}={}){
    Object.assign(this,{document,window,rail});this.entries=new Map();this.actions=new Map();
    try{this.storage=storage??window.localStorage;this.mode=this.storage?.getItem('aerodt.main-workspace.v1')==='focus'?'focus':'side';}
    catch{this.mode='side';}
    this.contextWanted=true;this.contextOverlay=false;this.active=null;this.frame=null;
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
    this.mapButton=this.el('button',{type:'button',class:'mw-icon','aria-label':'지도만 보기',title:'지도만 보기',text:'▁',onclick:()=>this.minimize()});
    this.closeButton=this.el('button',{type:'button',class:'mw-icon mw-close','aria-label':'작업 닫기',title:'작업 닫기 · 운항 종료 아님',text:'×',onclick:()=>this.closeActive()});
    this.header.append(this.menuButton,this.title,this.sideButton,this.focusButton,this.mapButton,this.closeButton);
    this.main=this.el('div',{class:'mw-main'});
    this.context=this.el('aside',{class:'mw-context','aria-label':'현재 작업의 메뉴'});
    this.contextList=this.el('div',{class:'mw-context-list'});this.context.append(this.contextList);
    this.pages=this.el('div',{class:'mw-pages'});this.main.append(this.context,this.pages);
    this.root.append(this.header,this.main);this.document.body.append(this.root);
    this.resized=()=>this.scheduleLayout();this.window.addEventListener('resize',this.resized);
    this.observer=new this.window.MutationObserver(()=>this.scheduleLayout());
    this.observer.observe(this.document.body,{childList:true});
    this.focusObserver=new this.window.MutationObserver(()=>this.scheduleLayout());
    this.focusObserver.observe(this.document.body,{attributes:true,attributeFilter:['data-focus']});
    this.resizeObserver=this.window.ResizeObserver?new this.window.ResizeObserver(()=>this.scheduleLayout()):null;
    this.scheduleLayout();return this;
  }
  watchHud(){
    if(!this.resizeObserver)return;
    const nodes=['.sc-surface','.flight-console-surface','.adb-surface'].map(selector=>this.document.querySelector(selector)).filter(Boolean);
    for(const node of nodes)if(!this.watched?.has(node)){
      this.watched??=new Set();this.watched.add(node);this.resizeObserver.observe(node);
    }
  }
  scheduleLayout(){if(this.frame!==null)return;this.frame=this.window.requestAnimationFrame(()=>{this.frame=null;this.updateLayout();});}
  create(options={}){
    const page=this.el('section',{class:'mw-page'});page.hidden=true;
    const node=this.el('div',{class:'mw-panel'});page.append(node);this.pages.append(page);
    const label=options.label??'작업';
    const button=this.document.getElementById?.(`mode-${String(options.kind??'').replace(/^work-/,'')}`)??null;
    const entry={...options,node,page,button,label,minWidth:options.minWidth??DEFAULT_MIN_WIDTH};this.entries.set(node,entry);
    this.reveal(node);return {node,entry};
  }
  reveal(node){
    const entry=this.entries.get(node);if(!entry)return;
    if(this.active&&this.active!==entry){this.active.page.hidden=true;this.active.button?.removeAttribute('data-work-active');this.active.onDeactivate?.();}
    if(!this.active)for(const other of this.entries.values())if(other!==entry)other.page.hidden=true;
    this.active=entry;this.contextWanted=(this.actions.get(entry.kind)?.length??0)>0;this.contextOverlay=false;entry.page.hidden=false;entry.button?.setAttribute('data-work-active','true');
    this.root.hidden=false;this.title.textContent=entry.label;entry.onActivate?.();
    this.paintContext();this.updateLayout();return entry;
  }
  isVisible(node){return Boolean(this.active?.node===node&&!this.root.hidden&&this.document.body.dataset.focus!=='on');}
  setActions(kind,actions){this.actions.set(kind,actions);if(this.active?.kind===kind){this.contextWanted=actions.length>0;this.paintContext();this.updateLayout();}}
  paintContext(){
    if(!this.contextList)return;this.contextList.replaceChildren();
    const current=this.active;if(!current)return;
    const heading=this.el('div',{class:'mw-context-title',text:current.label});this.contextList.append(heading);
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
  minimize(){if(!this.active)return;this.active.onDeactivate?.();this.active.page.hidden=true;this.active.button?.removeAttribute('data-work-active');
    const button=this.active.button;this.active=null;this.root.hidden=true;this.updateLayout();button?.focus();}
  closeActive(){if(!this.active)return;const entry=this.active;entry.onClose?.();
    if(this.entries.has(entry.node))this.release(entry.node);
    this.document.getElementById?.(`mode-${entry.kind?.replace(/^work-/,'')}`)?.focus();}
  release(node){const entry=this.entries.get(node);if(!entry)return;
    this.entries.delete(node);entry.page.remove();entry.button?.removeAttribute('data-work-active');
    if(this.active===entry){this.active=null;const next=[...this.entries.values()].at(-1);
      if(next)this.reveal(next.node);else{this.root.hidden=true;this.updateLayout();}}
    else this.updateLayout();
  }
  updateLayout(){
    if(!this.root)return;this.watchHud();
    const body=this.document.body;
    if(this.root.hidden||!this.active||body.dataset.focus==='on'){
      body.style.removeProperty('--left-offset');body.style.removeProperty('--main-workspace-right');return;
    }
    const width=this.window.innerWidth,height=this.window.innerHeight;
    const rail=this.rail?.getBoundingClientRect?.().width??(width<=700?56:76);
    const preferred=this.active.minWidth;
    // A visible transport needs its own map strip in side mode. The ordinary
    // chips and clock stay on their top row, above the task's 78px start.
    const consoles=['.sc-surface','.flight-console-surface'].map(selector=>visibleRect(this.window,this.document.querySelector(selector))).filter(Boolean);
    const mapMinWidth=consoles.length?680:MAP_MIN_WIDTH;
    const first=mainWorkspaceLayout({width,height,rail,minWidth:preferred,mapMinWidth,mode:this.mode,context:this.contextWanted});
    const hud=[...consoles,visibleRect(this.window,this.document.querySelector('#clock'))].filter(Boolean);
    const top=first.mode==='focus'?Math.max(78,...hud.map(r=>r.bottom+8)):78;
    const dashboard=visibleRect(this.window,this.document.querySelector('.adb-surface'));
    const bottom=first.mode==='focus'&&dashboard?Math.max(12,height-dashboard.top+8):12;
    const layout=mainWorkspaceLayout({width,height,rail,minWidth:preferred,mapMinWidth,mode:this.mode,
      context:this.contextWanted,top,bottom});
    const environmentEditor=this.active.kind==='work-environment';
    const simulationFlow=this.active.kind==='work-simulation'?this.active.node.dataset.simulationFlow:null;
    const networkEditor=environmentEditor||simulationFlow==='network';
    const panelWidth=networkEditor?
      Math.min(layout.width,width<=900?Math.max(300,Math.round((width-rail)*.72)):600):
      simulationFlow==='single'?Math.min(layout.width,650):layout.width;
    this.root.dataset.mode=layout.mode;this.root.dataset.context=layout.context?'open':this.contextOverlay?'overlay':'closed';
    this.root.dataset.simulationFlow=environmentEditor?'network':simulationFlow??'';
    this.active.node.dataset.contextVisible=String(layout.context||this.contextOverlay);
    this.root.style.left=`${layout.left}px`;this.root.style.width=`${panelWidth}px`;
    const emptyAnalysis=this.active.kind==='work-analysis'&&
      this.active.node.shadowRoot?.querySelector('.oa-window')?.dataset.empty==='true';
    const availableHeight=Math.max(80,height-layout.top-layout.bottom);
    this.root.style.top=`${layout.top}px`;
    this.root.style.bottom='auto';
    this.root.style.height=`${emptyAnalysis?Math.min(440,availableHeight):availableHeight}px`;
    this.sideButton.hidden=networkEditor;this.focusButton.hidden=networkEditor;
    this.menuButton.setAttribute('aria-expanded',String(layout.context||this.contextOverlay));
    this.sideButton.setAttribute('aria-pressed',String(layout.mode==='side'));
    this.focusButton.setAttribute('aria-pressed',String(layout.mode==='focus'));
    if(layout.mode==='side'){
      const offset=layout.left+panelWidth+8;
      if(consoles.length)body.style.setProperty('--left-offset',`${offset}px`);
      else body.style.removeProperty('--left-offset');
      body.style.setProperty('--main-workspace-right',`${offset}px`);
    }else{body.style.removeProperty('--left-offset');body.style.removeProperty('--main-workspace-right');}
  }
  destroy(){this.observer?.disconnect();this.focusObserver?.disconnect();this.resizeObserver?.disconnect();
    this.window.removeEventListener('resize',this.resized);if(this.frame!==null)this.window.cancelAnimationFrame(this.frame);
    this.document.body.style.removeProperty('--left-offset');this.document.body.style.removeProperty('--main-workspace-right');
    for(const entry of this.entries.values())entry.button?.removeAttribute('data-work-active');
    this.root?.remove();this.entries.clear();this.active=null;}
}
