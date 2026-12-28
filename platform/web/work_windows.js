// Independent presentation forms. A closed form does not own the running simulation.
import {iconNode} from './shell/icons.js';
// The names the map workspace gives these tools (domains/uam/integrated_operations/workspace_tools.js).
const LABELS={live:'Live Twinning',simulation:'시뮬레이션 설정',environment:'운용 환경',library:'라이브러리',stakeholders:'이해관계자',analysis:'운항 결과'};
const ICONS={live:'globe',simulation:'play',environment:'map',library:'database',stakeholders:'people',analysis:'chart'};
const MIN_WIDTH={live:620,simulation:580,environment:580,library:650,stakeholders:700,analysis:640};
// The window's own first rules, in force before any sheet arrives: the page, and the shared loader
// (.adt-loader, design_system/base.css) drawn over it while the sheets are still on their way.
const SHADOW_BASE=':host{display:block;height:100%;min-height:0;color:inherit;font:inherit}'+
 '#drawer-body{height:100%;box-sizing:border-box;padding:16px;overflow:auto;background:transparent;color:var(--adt-color-text-1);'+
 'font-family:var(--adt-font);font-size:var(--adt-text-body);line-height:var(--adt-leading)}'+
 '.adt-loader{position:absolute;inset:0;display:grid;justify-items:center;align-content:center;gap:12px;padding:24px;color:var(--adt-color-text-1);font-family:var(--adt-font)}'+
 '.adt-loader__mark{width:40px;height:40px;color:var(--adt-color-accent)}'+
 '.adt-loader__label{margin:0;font-size:var(--adt-text-strong);font-weight:var(--adt-weight-semibold);color:var(--adt-color-text-1)}'+
 '.adt-loader__bar{display:block;width:96px;height:3px;overflow:hidden;border-radius:var(--adt-radius-pill);background:var(--adt-color-border)}'+
 '.adt-loader__bar::after{content:"";display:block;width:40%;height:100%;border-radius:inherit;background:var(--adt-color-accent);animation:ww-loader-sweep 1.2s ease-in-out infinite alternate}'+
 '.adt-loader[data-failed] .adt-loader__bar{display:none}.adt-loader[data-failed] .adt-loader__label{color:var(--adt-color-status-danger)}'+
 '@keyframes ww-loader-sweep{to{transform:translateX(150%)}}@keyframes ww-loader-breathe{from{opacity:.35}to{opacity:1}}'+
 '@media(prefers-reduced-motion:reduce){.adt-loader__bar::after{animation:ww-loader-breathe 1.4s ease-in-out infinite alternate;margin-inline:auto}}';
// The page has already loaded and parsed the sheets a window needs. A window adopts copies of them, made once
// and shared by every window, instead of asking the server again: the server answers stylesheets with
// no-cache, and with the @imports of styles.css one window cost nineteen requests, so on a busy server a
// window stood on its loading line for seconds (이해관계자, 2026-11-23). Null when a sheet cannot be read
// here; the window then links the sheets as before.
export function adoptedCopies(document,sources){
 const Sheet=document.defaultView?.CSSStyleSheet,sheets=typeof Sheet==='function'&&sources.length?sheetsOf(sources):null;
 if(!sheets)return null;
 try{
  for(const sheet of sheets)for(const steps=copying(Sheet,sheet);!steps.next().done;);
 }catch{return null;}
 return sheets.every(sheet=>copied.has(sheet))?sheets.flatMap(sheet=>copied.get(sheet)):null;
}
// The copies are made ahead of the first window, a slice whenever the page has nothing to do. All in one, some 450 kB
// of rules written out and read again, they were one task of the press that opens the window.
const COPY_SLICE=32000;
export function prepareCopies(document,sources,{idle=run=>{const view=document.defaultView;
  if(view.requestIdleCallback)view.requestIdleCallback(run,{timeout:500});else view.setTimeout(run,40);}}={}){
 const Sheet=document.defaultView?.CSSStyleSheet,sheets=typeof Sheet==='function'?sheetsOf(sources):null;
 if(!sheets)return;
 const next=()=>{
  const sheet=sheets.find(sheet=>!copied.has(sheet));
  if(!sheet)return;
  // Done without a copy: an earlier try failed (a browser without sheets of its own), and so would every other.
  try{if(copying(Sheet,sheet).next().done&&!copied.has(sheet))return;}catch{return;}
  idle(next);
 };
 idle(next);
}
const imported=rule=>'styleSheet' in rule&&'media' in rule&&'href' in rule;
// The sheets behind the links in the order they apply. An imported sheet comes first, as a sheet of its own so its
// relative addresses keep their base. Null when one cannot be read here.
function sheetsOf(sources){
 const found=[];
 const add=sheet=>{
  let rules;try{rules=sheet?.cssRules;}catch{return false;}
  if(!rules)return false;
  for(const rule of rules)if(imported(rule)&&(rule.media?.mediaText||!add(rule.styleSheet)))return false;
  found.push(sheet);return true;
 };
 return sources.every(link=>add(link.sheet))?found:null;
}
// Each sheet is copied once for all windows, in pieces of whole rules. A window opened meanwhile goes on where the
// slices are.
const copied=new WeakMap(),begun=new WeakMap();
function copying(Sheet,sheet){
 let steps=begun.get(sheet);
 if(!steps)begun.set(sheet,steps=copy());
 return steps;
 function* copy(){
  const pieces=[];
  let text='';
  const piece=()=>{const made=new Sheet(sheet.href?{baseURL:sheet.href}:{});made.replaceSync(text);pieces.push(made);text='';};
  for(const rule of sheet.cssRules){
   if(imported(rule))continue;
   text+=rule.cssText+'\n';
   if(text.length>COPY_SLICE){piece();yield;}
  }
  if(text||!pieces.length)piece();
  copied.set(sheet,pieces);
 }
}
export function workPanelStyles(document,kind){
 const base=document.baseURI??'http://localhost/';
 const origin=new URL(base).origin;
 const links=[...document.querySelectorAll('head link[rel="stylesheet"]')].filter(link=>{
  const href=link.getAttribute('href');
  return href&&new URL(href,base).origin===origin;
 });
 // The shared parts and the panel rules (design_system/DESIGN.md) reach inside the shadow root too.
 const required=links.filter(link=>{
  const path=new URL(link.getAttribute('href'),base).pathname;
  return path.endsWith('/styles.css')||path.endsWith('/design_system/base.css')||path.endsWith('/design_system/panels.css')
   ||(kind==='live'&&path.endsWith('/live_twinning_panel.css'));
 });
 return required.length?required:links;
}
export class WorkWindows {
 constructor({document=globalThis.document,workspace,factories,labelPrefix='',singleton=false,activeOnly=false,onActivate=()=>{}}){Object.assign(this,{document,workspace,factories,labelPrefix,singleton,activeOnly,onActivate});this.rows=new Set();this.retained=new Set();}
 // Asked for while a loading cover stands, before the first window is.
 prepareStyles(){prepareCopies(this.document,workPanelStyles(this.document));}
 open(kind,view){
  const existing=this.singleton?[...this.rows].find(row=>row.kind===kind&&!row.closed):null;
  if(existing){if(view)existing.controller.selectView?.(view);this.workspace.reveal?.(existing.node);this.active=existing;this.onActivate(kind,existing.controller);return existing;}
  const factory=this.factories[kind];if(!factory)throw new Error(`Unknown work window: ${kind}`);
  let row;const created=this.workspace.create({kind:`work-${kind}`,label:this.labelPrefix+(LABELS[kind]??kind),width:420,height:650,minWidth:MIN_WIDTH[kind]??620,
   onClose:()=>{if(!row||!this.rows.delete(row))return;row.closed=true;row.controller.close?.();row.node.remove();this.workspace.release?.(row.node);if(this.active===row)this.active=null;},
   onActivate:()=>{if(row&&!row.closed){this.active=row;this.onActivate(kind,row.controller);if(this.snapshot)row.controller.observe?.(this.snapshot);}},
   onDeactivate:()=>{if(row&&!row.closed)row.controller.deactivate?.();}});
  // Shadow roots keep legacy form ids/labels local without copying state or event handlers.
  const host=created.node.attachShadow?.({mode:'open'})??created.node;
  const style=this.document.createElement('style');style.textContent=SHADOW_BASE;host.append(style);
  const body=this.document.createElement('div');body.setAttribute('id','drawer-body');
  const sources=workPanelStyles(this.document,kind);
  // The page's own sheets, adopted at once: the window opens styled, with nothing to wait for.
  const adopted='adoptedStyleSheets' in host?adoptedCopies(this.document,sources):null;
  if(adopted){host.adoptedStyleSheets=adopted;host.append(body);}
  else{
   // Shadow-root links do not block first paint. Keep layout measurable while
   // preventing the unstyled controls from flashing before their CSS arrives.
   body.style.visibility=sources.length?'hidden':'visible';
   const name=LABELS[kind]??kind;
   const label=this.document.createElement('p');label.className='adt-loader__label';label.textContent=`${name} 준비 중`;
   const bar=this.document.createElement('span');bar.className='adt-loader__bar';bar.setAttribute('aria-hidden','true');
   const loading=this.document.createElement('div');loading.className='adt-loader';loading.setAttribute('role','status');
   loading.append(iconNode(this.document,ICONS[kind]??'dot',{size:40,className:'adt-loader__mark'}),label,bar);
   if(sources.length)host.append(loading);host.append(body);
   let remaining=sources.length,failed=false;
   for(const source of sources){
    const link=this.document.createElement('link');link.setAttribute('rel','stylesheet');link.setAttribute('href',source.getAttribute('href'));
    const settle=ok=>{link.onload=link.onerror=null;failed ||= !ok;if(--remaining>0 || row?.closed)return;
     if(failed){label.textContent='스타일 불러오기 실패';loading.setAttribute('data-failed','');loading.setAttribute('title','창을 닫고 다시 열기');return;}
     body.style.visibility='visible';loading.remove();};
    link.onload=()=>settle(true);link.onerror=()=>settle(false);host.append(link);
   }
  }
  const controller=factory({body,node:created.node,entry:created.entry});row={...created,kind,body,controller,closed:false};this.rows.add(row);this.retained.add(row);
  if(view)controller.selectView?.(view);
  controller.render(body);if(this.snapshot)controller.observe?.(this.snapshot);this.active=row;this.onActivate(kind,controller);return row;
 }
 observe(snapshot){this.snapshot=snapshot;for(const row of this.rows)if(!this.activeOnly||this.workspace.isVisible?.(row.node))row.controller.observe?.(snapshot);}
 setTransport(status){for(const row of this.rows)row.controller.setTransport?.(status);}
 setAssets(catalog){this.assets=catalog;for(const row of this.retained)row.controller.setAssets?.(catalog);}
 escape(){const c=this.active?.controller;return Boolean(c?.escape?.());}
 destroy(){for(const row of this.retained)row.controller.destroy?.();this.rows.clear();this.retained.clear();this.active=null;this.snapshot=null;}
}
