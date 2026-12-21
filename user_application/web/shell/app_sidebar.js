import {iconNode} from './icons.js';
import {CREDITS_EVENT,CreditBook,ionLogoUrl} from './scene_credits.js';
import {AppTopbar,NodeLoans} from './app_topbar.js';
import {SimulationDisplay} from './simulation_display.js';
import {workspaceSections,workspaceLabel,taskBack} from '../domains/workspace_tasks.js';
import {LANGUAGE_EVENT,readHomeLanguage,shellWords,homeWords} from './home_language.js';
import {homeDomainOf,solutionsOf} from './home_domain.js';
import {SoundPanel} from './sound/sound_panel.js';
import {SOUND_WORDS} from './sound/sound_settings.js';
import {HomeInstall} from './home_install.js';
import {guideNodes} from './install_guide.js';
import {FullScreen} from './full_screen.js';

// The one sidebar of every workspace, read the way Claude's and ChatGPT's are (2026-11-23, user request):
// the mark and a fold button on top, the domain under it, then its tasks grouped as on the home screen,
// with workspaces as named rows, the place you are in filled in, and the screen settings at the bottom.
// Folded, only icons stay and their names come up as tooltips. The fold is a browser-local
// preference, like the theme; nothing here reaches the server.
//
// On a map workspace the work-area rail is hidden and the map gets the studios' outside (DESIGN.md "바깥과 안"):
// one bar along the top (shell/app_topbar.js) with the workspace's name, the clock, the rail's tools as buttons and
// the 시각화 chips. The bar's buttons press the rail's, so the rail keeps its handlers and open marks and no state
// is copied. The map's credits leave the scene for the 출처 line at the foot.
//
// Rows are made once and brought up to date where they stand; they are made again only when the set of rows
// changes, so a row stays the same element while it is pointed at or pressed.
export const SIDEBAR_KEY='aerodt.sidebar.v1';
// Home domains (shell/home_domain.js) whose workspaces carry the sidebar. MUMT is parked (root AGENTS.md) and keeps its own frame.
export const SIDEBAR_DOMAINS=Object.freeze(['uam','drone','satellite']);
const DOMAIN={uam:{icon:'plane'},drone:{icon:'drone'},satellite:{icon:'satellite'}};
const OPENABLE=new Set(['ready','needs_link']);
const WATCHED=['aria-expanded','aria-pressed','aria-current','aria-label','data-work-active','data-state','disabled','hidden','title'];
// Folding from anywhere: Ctrl+\ (Cmd+\ on a Mac). No page and no map shortcut uses it.
export const FOLD_SHORTCUT='Ctrl+\\';
export const isFoldKey=event=>Boolean(event&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&
  (event.code==='Backslash'||event.key==='\\'));
const ROW_KEYS=new Set(['ArrowDown','ArrowUp','Home','End']);

export const solutionItems=solution=>(solution?.stages??[]).flatMap(stage=>stage.items??[]);
// Which rows a home domain shows: the solutions home lists under it, in their order, each with its studios.
export function sidebarGroups(catalog,domain){
  return solutionsOf(catalog,domain)
    .map(solution=>{
      const open=solution.entry!=='planned'&&OPENABLE.has(solution.state);
      return {solution,open,modes:solution.entry==='modes',
        items:solutionItems(solution).map(item=>({item,open:open&&(solution.entry!=='modes'||item.state==='ready')}))};
    });
}
export function readCollapsed(storage,width=1440){
  try{const stored=storage?.getItem(SIDEBAR_KEY);if(stored==='collapsed')return true;if(stored==='expanded')return false;}catch{}
  return width<=1280;
}
// What the rows of a domain are made of. The same text means the same rows: they are brought up to date in place.
export function rowsSignature(domain,groups,language='ko'){
  return JSON.stringify([domain,language,groups.map(group=>[group.solution.id,group.solution.label,group.solution.line??'',group.solution.icon??'',
    group.open,group.modes,group.items.map(({item,open})=>[item.id,item.label,item.opens??'',item.icon??'',open])])]);
}
// Which row is the place in sight.
export function rowKey(group,item=null){return group.modes&&item?`${group.solution.id}/${item.id}`:group.solution.id;}

export class AppSidebar{
  constructor({document=globalThis.document,window=globalThis.window,storage=globalThis.localStorage,catalog=()=>null,
    rail=null,footer=[],onOpenMode=()=>{},onOpenSolution=()=>{},onHome=()=>{},onDomains=()=>{},onTheme=()=>{},onBack=null,sound=null,install=null,
    fullScreen=null}){
    // sound: the page's one set of sound settings (shell/sound/sound_settings.js). With it the foot carries a 소리 row.
    Object.assign(this,{document,window,storage,catalog,rail,footer,onOpenMode,onOpenSolution,onHome,onDomains,onTheme,onBack,sound});
    // What this device can do to keep the app at hand (shell/home_install.js). Made now, not when the sidebar is first
    // shown: a browser's offer to install comes once, soon after the page has loaded.
    this.install=install??new HomeInstall({window,document,onChange:()=>this.paintFoot()});
    // The whole screen for a phone browser's tab (shell/full_screen.js). Made now as well: a choice kept from an
    // earlier visit is taken up at the first press, wherever that is.
    this.fullScreen=fullScreen??new FullScreen({window,document,storage,onChange:()=>this.paintFoot()});
    this.context=null;this.root=null;this.frame=null;this.observer=null;this.focusWatch=null;
    this.narrow=window?.matchMedia?.('(max-width: 1024px)');
    this.collapsed=Boolean(this.narrow?.matches)||readCollapsed(storage,window?.innerWidth??1440);
    // The outside speaks the home's language (shell/home_language.js); a studio's inside is the studio's own.
    this.language=readHomeLanguage(storage);
    // What the screen in sight must credit (shell/scene_credits.js): the ion logo and one 출처 link at the foot.
    this.credits=new CreditBook();
    // The map workspace's bar, and the map's credits lent to the 출처 list while the map is in sight.
    this.topbar=new AppTopbar({document,window,rail,footer,visible:button=>this.visible(button),
      translate:label=>this.words.tools?.[label]??label,
      onBack:onBack?()=>this.onBack(this.context?.solution,this.context?.item):null});
    this.creditLoans=new NodeLoans(document);this.mapCredits=false;
    // Cesium's provider lists that belong to the credit elements pages hand over (providerLists), by Cesium's own link
    // in each, and the lists lent to the open 출처 list.
    this.providerCache=new WeakMap();this.listLoans=new NodeLoans(document);
    // The rows as they were made (rows signature) and what each stands for now, by row key.
    this.signature=null;this.rows=new Map();this.domainKey=null;
  }
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  icon(name,size=18){return iconNode(this.document,name,{size,className:'app-sidebar__icon'});}
  get words(){return shellWords[this.language]??shellWords.ko;}
  name(solution,item=null){return workspaceLabel(this.language,solution,item);}
  // The home changed its language: every word of the sidebar and the bar is written again.
  setLanguage(language){
    language=language==='en'?'en':'ko';if(language===this.language)return;
    this.language=language;this.domainKey=null;this.signature=null;
    if(this.themeButton)delete this.themeButton.dataset.icon;if(this.creditButton)delete this.creditButton.dataset.ion;
    if(this.soundButton)delete this.soundButton.dataset.words;this.soundControls?.setLanguage(language);
    if(this.installButton)delete this.installButton.dataset.words;
    if(this.fullButton)delete this.fullButton.dataset.words;
    this.paintWords();this.paintFold();if(this.shown){this.render();this.paintSurface();}this.paintCredits();
  }
  paintWords(){
    if(!this.root)return;
    const w=this.words;
    this.brand.title=w.home;this.brand.setAttribute('aria-label',w.homeLabel);
    this.creditButton.title=w.credits;this.creditButton.setAttribute('aria-label',w.credits);
    this.creditPanel.setAttribute('aria-label',w.credits);this.root.setAttribute('aria-label',w.nav);
    this.root.lang=this.language;
  }
  mount(){
    if(this.root)return this;
    const h=this.h.bind(this),d=this.document;
    const logoLight=h('img',{class:'app-sidebar__logo app-sidebar__logo--light',src:'/static/branding/aerodt.png',alt:'AerODT'});
    const logoDark=h('img',{class:'app-sidebar__logo app-sidebar__logo--dark',src:'/static/branding/aerodt-on-dark.png',alt:'AerODT'});
    this.brand=h('button',{type:'button',class:'app-sidebar__brand',title:'홈','aria-label':'홈, 솔루션 선택',onclick:()=>this.onHome()},logoLight,logoDark);
    this.toggleButton=h('button',{type:'button',class:'app-sidebar__toggle','aria-keyshortcuts':'Control+\\',onclick:()=>this.toggle()},this.icon('sidebar',18));
    this.domainButton=h('button',{type:'button',class:'app-sidebar__domain',onclick:()=>this.onDomains()});
    this.list=h('div',{class:'app-sidebar__groups'});
    this.foot=h('div',{class:'app-sidebar__foot'});
    if(this.window?.aerodtHosted){
      this.accountButton=h('button',{type:'button',class:'app-sidebar__row app-sidebar__row--quiet',
        onclick:()=>this.window.open('/account','_blank','noopener')},this.icon('people',18),
        h('span',{class:'app-sidebar__label'}));
    }
    // A quiet row makes no sound of its own; the theme is a change of view and says so (shell/sound).
    this.themeButton=h('button',{type:'button',class:'app-sidebar__row app-sidebar__row--quiet','data-sound':'ui.tab',onclick:()=>this.onTheme()});
    this.creditButton=h('button',{type:'button',class:'app-sidebar__credit',hidden:true,'aria-haspopup':'dialog','aria-expanded':'false',
      title:'출처','aria-label':'출처',onclick:()=>this.openCredits(this.creditPanel.hidden)});
    this.creditPanel=h('section',{id:'app-credits',class:'app-credits',role:'dialog','aria-label':'출처',hidden:true});
    this.root=h('nav',{id:'app-sidebar',class:'app-sidebar','aria-label':'작업 탐색',hidden:true},
      h('div',{class:'app-sidebar__head'},this.brand,this.toggleButton),this.domainButton,this.list,this.foot,this.creditButton);
    d.body.append(this.root,this.creditPanel);
    if(this.sound)this.mountSound();
    this.mountInstall();
    // A quiet row: the screen changing is what the press does, and is seen.
    this.fullButton=h('button',{type:'button',class:'app-sidebar__row app-sidebar__row--quiet app-sidebar__full','aria-pressed':'false',
      onclick:()=>void this.fullScreen.toggle()});
    this.languageListener=event=>this.setLanguage(event.detail?.language);
    d.addEventListener(LANGUAGE_EVENT,this.languageListener);
    this.paintWords();
    this.themeListener=()=>this.paintFoot();
    d.addEventListener('aerodt-theme',this.themeListener);
    this.creditListener=event=>{if(this.credits.take(event.detail))this.paintCredits();};
    d.addEventListener(CREDITS_EVENT,this.creditListener);
    this.creditOutside=event=>{if(!this.creditPanel.hidden&&!this.creditPanel.contains(event.target)&&!this.creditButton.contains(event.target))this.openCredits(false,false);};
    this.creditKey=event=>{if(event.key==='Escape'&&!this.creditPanel.hidden){event.stopPropagation();this.openCredits(false);}};
    d.addEventListener('pointerdown',this.creditOutside,true);
    d.addEventListener('keydown',this.creditKey,true);
    // ArrowUp and ArrowDown walk the rows; Ctrl+\ folds the sidebar from anywhere, a studio's page included.
    this.rowKeys=event=>this.walkRows(event);
    this.root.addEventListener?.('keydown',this.rowKeys);
    this.foldKey=event=>{
      if(!isFoldKey(event)||event.repeat||!this.shown||this.covered())return;
      event.preventDefault?.();this.toggle();
    };
    d.addEventListener('keydown',this.foldKey,true);
    // A narrow window opens navigation over the map, without replacing the
    // desktop preference or leaving an overlay on the next workspace.
    this.breakpoint=()=>this.toggle(this.narrow.matches||readCollapsed(this.storage,this.window.innerWidth),false);
    this.phoneCredits=this.window?.matchMedia?.('(max-width:640px), (max-height:500px) and (pointer:coarse)');
    this.flightCredits=this.window?.matchMedia?.('(max-width:1024px), (max-height:540px)');
    this.moveCredits=()=>this.dockCredits();
    this.phoneCredits?.addEventListener?.('change',this.moveCredits);
    this.flightCredits?.addEventListener?.('change',this.moveCredits);
    this.narrow?.addEventListener?.('change',this.breakpoint);
    this.dismissOverlay=event=>{
      if(!this.shown||!this.narrow?.matches||this.collapsed)return;
      if(event.type==='keydown'){
        if(event.key!=='Escape'||!this.creditPanel.hidden||this.soundPanel&&!this.soundPanel.hidden||this.installPanel&&!this.installPanel.hidden)return;
        event.preventDefault();event.stopPropagation();this.toggleButton.focus({preventScroll:true});
      }else if([this.root,this.creditPanel,this.soundPanel,this.installPanel].some(node=>node?.contains(event.target)))return;
      this.toggle(true,false);
    };
    d.addEventListener('pointerdown',this.dismissOverlay,true);
    d.addEventListener('keydown',this.dismissOverlay,true);
    // The rail and its foot buttons change their marks often (the sound button many times a second); only the bar
    // reads them, and it writes nothing that has not changed.
    if(this.rail&&this.window?.MutationObserver){
      this.observer=new this.window.MutationObserver(()=>this.schedule());
      this.observer.observe(this.rail,{subtree:true,childList:true,attributes:true,attributeFilter:WATCHED});
      for(const button of this.footer)if(button)this.observer.observe(button,{attributes:true,attributeFilter:WATCHED});
    }
    // 시야 집중 puts the sidebar and the bar away: the clock and the credits go back to the map meanwhile.
    if(this.window?.MutationObserver&&d.body){
      this.focusWatch=new this.window.MutationObserver(()=>this.paintSurface());
      this.focusWatch.observe(d.body,{attributes:true,attributeFilter:['data-focus']});
    }
    this.paintFold();
    return this;
  }
  get shown(){return Boolean(this.root&&!this.root.hidden);}
  // Where the operator is: a studio page, or a map workspace (the rail's tools belong to it).
  show({surface,solution,item=null}){
    if(!this.root)this.mount();
    if(!SIDEBAR_DOMAINS.includes(homeDomainOf(solution))){this.hide();return false;}
    if(this.narrow?.matches&&(this.context?.solution?.id!==solution.id||this.context?.item?.id!==item?.id)){
      this.collapsed=true;this.paintFold();
    }
    this.context={surface,solution,item};
    const body=this.document.body;
    body.dataset.appSidebar=this.collapsed?'collapsed':'expanded';body.dataset.appSurface=surface;
    this.root.hidden=false;this.render();this.paintSurface();
    const clock=surface==='map'&&body.dataset.workspaceMode==='operations'&&this.document.getElementById('clock');
    if(clock)this.display??=new SimulationDisplay(this.document,clock);
    else{this.display?.destroy();this.display=null;}
    return true;
  }
  hide(){
    if(!this.root)return;
    this.display?.destroy();this.display=null;
    this.openCredits(false,false);this.openSound(false,false);this.openInstall(false,false);
    this.root.hidden=true;this.context=null;
    delete this.document.body.dataset.appSidebar;delete this.document.body.dataset.appSurface;
    this.paintSurface();
  }
  // The map and studios return to the same place.
  wayBack(){return taskBack(this.language,this.context?.solution);}
  // The map is in sight: shown beside the sidebar, not under a studio, not put away by 시야 집중.
  get onMap(){return Boolean(this.shown&&this.context?.surface==='map'&&!this.document.body?.hasAttribute?.('data-focus'));}
  // On the map its bar stands and its credits are in the 출처 list; anywhere else both go back where they were.
  paintSurface(){
    this.dockCredits();
    if(this.onMap){
      this.topbar.show({solution:this.context.solution,item:this.context.item,name:this.name(this.context.solution,this.context.item),back:this.wayBack()});
      this.lendMapCredits();
    }else{
      this.topbar.hide();
      this.returnMapCredits();
    }
  }
  toggle(force,persist=true){
    this.collapsed=typeof force==='boolean'?force:!this.collapsed;
    if(persist&&!this.narrow?.matches)try{this.storage?.setItem(SIDEBAR_KEY,this.collapsed?'collapsed':'expanded');}catch{}
    if(this.shown)this.document.body.dataset.appSidebar=this.collapsed?'collapsed':'expanded';
    this.paintFold();
    // Panels laid out from the sidebar's width measure again once it has settled.
    this.window?.setTimeout?.(()=>this.window.dispatchEvent?.(new this.window.Event('resize')),240);
    this.window?.dispatchEvent?.(new this.window.Event('resize'));
  }
  paintFold(){
    if(!this.toggleButton)return;
    const label=this.collapsed?this.words.unfold:this.words.fold;
    this.toggleButton.title=`${label} (${FOLD_SHORTCUT})`;this.toggleButton.setAttribute('aria-label',label);
    this.toggleButton.setAttribute('aria-expanded',String(!this.collapsed));
    this.root.dataset.collapsed=String(this.collapsed);
    this.dockCredits();
  }

  // The same button and live source list follow the active surface.
  dockCredits(){
    if(!this.creditButton)return;
    const body=this.document.body;
    const camera=this.collapsed && this.phoneCredits?.matches && this.onMap
      && body.dataset.workspaceMode==='operations'
      && this.document.getElementById('camera');
    const studio=this.shown && this.context?.surface==='studio' && this.document.getElementById?.('studio-shell');
    const bar=studio && !studio.hidden && this.flightCredits?.matches &&
      studio.querySelector('.studio-shell__page:not([hidden]) [data-touch="true"][data-flight="active"]') &&
      studio.querySelector('.studio-shell__bar:has(.studio-shell__slot:not([hidden]) [data-flight-menu="controls"])');
    const host=bar || (camera && !camera.hidden ? camera : this.root);
    if(this.creditButton.parentNode!==host)host.append(this.creditButton);
  }
  // A dialog over everything (home, a loading screen) covers the sidebar: its keys are not ours then.
  covered(){
    try{return [...(this.document.querySelectorAll?.('dialog[open]')??[])].some(dialog=>dialog.matches?.(':modal'));}catch{return false;}
  }
  // The rail changed: only the bar reads the rail, and it changes only what differs.
  schedule(){
    if(this.frame!==null||!this.window?.requestAnimationFrame)return;
    this.frame=this.window.requestAnimationFrame(()=>{this.frame=null;if(this.topbar.shown)this.topbar.sync();});
  }
  render(){
    if(!this.root||!this.context)return;
    const {solution:current,item:currentItem}=this.context,domain=homeDomainOf(current);
    this.paintDomain(domain);
    const catalog=this.catalog(),groups=sidebarGroups(catalog,domain),signature=rowsSignature(domain,groups,this.language);
    if(signature!==this.signature){
      // The row that had focus keeps it when the rows are made again.
      const focused=this.document.activeElement,keep=focused&&this.list.contains?.(focused)?focused.dataset?.key??null:null;
      this.signature=signature;this.build(groups,workspaceSections(catalog,domain,this.language));this.currentRow=null;
      if(keep)[...this.rows.values()].find(row=>row.button.dataset.key===keep)?.button.focus?.({preventScroll:true});
    }
    // What each row stands for now, and which one is the place in sight, written where they stand.
    const here=current.id;
    const key=rowKey({solution:current,modes:current.entry==='modes'},currentItem);
    if(this.currentRow!==key){
      this.currentRow=key;this.expandGroup(this.rows.get(key)?.section);
    }
    for(const group of groups){
      const items=group.modes?group.items.map(({item})=>item):[null];
      for(const item of items){
        const row=this.rows.get(rowKey(group,item));if(!row)continue;
        Object.assign(row,{group,item:item??{id:group.solution.id,label:group.solution.label,icon:group.solution.icon}});
        const now=group.solution.id===here&&(!group.modes||currentItem?.id===item.id);
        if(now&&row.button.getAttribute('aria-current')!=='page')row.button.setAttribute('aria-current','page');
        else if(!now&&row.button.getAttribute('aria-current')!==null)row.button.removeAttribute('aria-current');
      }
    }
    this.paintFoot();
  }
  paintDomain(domain){
    if(this.domainKey===domain)return;
    this.domainKey=domain;
    const meta=DOMAIN[domain]??{icon:'dot'},label=this.words.domains[domain]??domain;
    this.domainButton.replaceChildren(this.icon(meta.icon,18),this.h('span',{class:'app-sidebar__label',text:label}),this.icon('switch',16));
    this.domainButton.title=this.words.domain;this.domainButton.setAttribute('aria-label',`${label}, ${this.words.domain}`);
  }
  build(groups,sections){
    const h=this.h.bind(this),nodes=[],bySolution=new Map(groups.map(g=>[g.solution,g]));
    this.rows=new Map();this.sections=new Map();
    for(const {id,title,icon,rows} of sections){
      const children=rows.map(task=>{
        const {solution,item}=task;
        return this.row(bySolution.get(solution),item??{id:solution.id,label:solution.label,icon:solution.icon},task,id);
      });
      if(id==='library'&&children.length===1){
        nodes.push(h('section',{class:'app-sidebar__group app-sidebar__group--single'},h('ul',{},...children)));
        continue;
      }
      const list=h('ul',{id:'sidebar-items-'+id},...children);
      const toggle=h('button',{type:'button',class:'app-sidebar__section',title,
        'aria-label':title,'aria-controls':list.id,'aria-expanded':'false',
        onclick:()=>this.expandGroup(list.hidden?id:null)},
        this.icon(icon),h('span',{class:'app-sidebar__label',text:title}),this.icon('down',14));
      this.sections.set(id,{toggle,list});
      nodes.push(h('section',{class:'app-sidebar__group','data-section':id},h('h2',{class:'app-sidebar__group-title'},toggle),list));
    }
    this.list.replaceChildren(...nodes);
  }
  // Keep the user's chosen section open through rail and language updates.
  expandGroup(id){
    for(const [key,{toggle,list}] of this.sections){
      const open=key===id;
      toggle.setAttribute('aria-expanded',String(open));
      if(!open&&list.contains?.(this.document.activeElement))toggle.focus?.({preventScroll:true});
      list.hidden=!open;
    }
  }
  row(group,item,{open,label,icon:taskIcon,state,history},section){
    const h=this.h.bind(this),key=rowKey(group,group.modes?item:null);
    const soon=state==='locked'||state==='not_installed'?homeWords[this.language][state]:this.words.soon;
    const icon=this.icon(taskIcon||item.icon||group.solution.icon||'dot',18);
    const button=h('button',{type:'button',class:'app-sidebar__row',title:open?label:`${label} (${soon})`,'aria-label':open?label:`${label}, ${soon}`,
      'data-state':open?null:state,'data-mode':item.id,'data-key':key,disabled:!open},
      icon,h('span',{class:'app-sidebar__label',text:label}),open?null:h('span',{class:'app-sidebar__soon',text:soon}));
    const row={button,group,item,section};this.rows.set(key,row);
    // The row asks what it stands for when it is pressed, so a row kept across places opens the right one.
    if(open)button.onclick=()=>{
      if(button.getAttribute('aria-current')==='page')return;
      if(row.group.modes)this.onOpenMode(row.group.solution,row.item,history?'tests':undefined);else this.onOpenSolution(row.group.solution);
    };
    return h('li',{},button);
  }
  // ArrowDown and ArrowUp move between the rows (Home and End to the first and the last), past the ones that are off.
  walkRows(event){
    if((event.key==='ArrowRight'||event.key==='ArrowLeft')&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
      const active=this.document.activeElement;
      for(const [id,{toggle,list}] of this.sections){
        if(active!==toggle&&!list.contains?.(active))continue;
        event.preventDefault?.();
        if(event.key==='ArrowRight'){
          this.expandGroup(id);list.querySelector?.('button:enabled')?.focus?.();
        }else{
          if(active===toggle&&!list.hidden)this.expandGroup(null);
          toggle.focus?.();
        }
        return;
      }
      return;
    }
    if(!ROW_KEYS.has(event.key)||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    // Walking to a sibling section opens that group, including when folded down to icons.
    const rows=[...this.root.querySelectorAll('.app-sidebar__domain,.app-sidebar__row,.app-sidebar__credit')]
      .filter(node=>!node.disabled&&!node.hidden&&(node.dataset.key||(node.getClientRects?.().length??1)>0));
    const at=rows.indexOf(this.document.activeElement);
    if(at<0)return;
    event.preventDefault?.();
    const next=event.key==='Home'?0:event.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,at+(event.key==='ArrowDown'?1:-1)));
    for(const [id,{list}] of this.sections)if(list.hidden&&list.contains(rows[next])){this.expandGroup(id);break;}
    rows[next].focus?.();
  }
  visible(button){
    if(!button||button.hidden)return false;
    const only=button.dataset?.domainOnly;
    return !only||only===this.document.body.dataset.domain;
  }
  // The foot's screen setting. On a map, sound and settings stand in its bar (shell/app_topbar.js).
  paintFoot(){
    if(!this.foot)return;
    const light=this.document.documentElement.dataset.theme==='light';
    const w=this.words,label=light?w.dark:w.light,icon=light?'moon':'sun';
    // The theme row stays the same element, so it keeps focus while its words change.
    if(this.themeButton.dataset.icon!==icon){
      this.themeButton.dataset.icon=icon;
      this.themeButton.replaceChildren(this.icon(icon,18),this.h('span',{class:'app-sidebar__label',text:label}));
      const to=light?w.toDark:w.toLight;this.themeButton.title=to;this.themeButton.setAttribute('aria-label',to);
    }
    this.paintSound();
    if(this.accountButton){
      const account=this.language==='en'?'My account':'내 계정';
      if(this.accountButton.title!==account){
        this.accountButton.title=account;
        this.accountButton.setAttribute('aria-label',account);
        this.accountButton.lastChild.textContent=account;
      }
    }
    this.paintInstall();this.paintFull();
    const rows=[this.accountButton,this.fullScreen.available?this.fullButton:null,this.install.kind?this.installButton:null,
      this.soundButton,this.themeButton].filter(Boolean);
    if(rows.some((row,index)=>this.foot.children[index]!==row)||this.foot.children.length!==rows.length)this.foot.replaceChildren(...rows);
  }
  // 전체 화면 (shell/full_screen.js, 2026-12-16): in an Android browser's tab, where an icon on the home screen cannot
  // take the address bar away from a plain http address, one row gives the page the whole screen and takes it back.
  // The row says which way its press goes.
  paintFull(){
    if(!this.fullButton)return;
    const on=this.fullScreen.active,key=`${this.language}/${on}`;
    if(this.fullButton.dataset.words===key)return;
    this.fullButton.dataset.words=key;
    const label=this.fullScreen.label(this.language);
    this.fullButton.replaceChildren(this.icon(on?'contract':'expand',18),this.h('span',{class:'app-sidebar__label',text:label}));
    this.fullButton.title=label;this.fullButton.setAttribute('aria-label',label);this.fullButton.setAttribute('aria-pressed',String(on));
  }
  // 홈 화면에 추가 (shell/home_install.js, 2026-12-16): one row at the foot, named for what this device can do. Where the
  // browser has an install window of its own the press opens it (on Windows that makes the shortcut); a Windows browser
  // without one is handed a shortcut file; where the phone's own windows do the adding, the row opens a card with
  // the guide (install_guide.js guideNodes, the same nodes the sign-in page shows). Opened from its icon already,
  // there is no row.
  mountInstall(){
    const h=this.h.bind(this),d=this.document;
    this.installButton=h('button',{type:'button',class:'app-sidebar__row app-sidebar__row--quiet app-sidebar__install',onclick:()=>void this.pressInstall()});
    this.installTitle=h('h2');
    this.installClose=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn app-credits__close',onclick:()=>this.openInstall(false)},this.icon('close',16));
    this.installBody=h('div',{class:'app-install__body'});
    this.installPanel=h('section',{id:'app-install',class:'app-credits app-install',role:'dialog',hidden:true},
      h('header',{class:'app-credits__head'},this.installTitle,this.installClose),this.installBody);
    d.body.append(this.installPanel);
    this.installOutside=event=>{if(!this.installPanel.hidden&&!this.installPanel.contains(event.target)&&!this.installButton.contains(event.target))this.openInstall(false,false);};
    this.installKey=event=>{if(event.key==='Escape'&&!this.installPanel.hidden){event.stopPropagation();this.openInstall(false);}};
    d.addEventListener('pointerdown',this.installOutside,true);
    d.addEventListener('keydown',this.installKey,true);
  }
  paintInstall(){
    if(!this.installButton)return;
    const kind=this.install.kind,key=`${this.language}/${kind}/${this.install.guide}`;
    if(this.installButton.dataset.words===key)return;
    this.installButton.dataset.words=key;
    if(!kind){this.openInstall(false,false);return;}
    const label=this.install.label(this.language),sheet=this.install.sheet(this.language),handheld=['ios','android'].includes(this.install.platform);
    this.installButton.replaceChildren(this.icon(handheld?'add_home':'external',18),this.h('span',{class:'app-sidebar__label',text:label}));
    this.installButton.title=label;this.installButton.setAttribute('aria-label',label);
    // Only a row that opens the card says so.
    if(sheet){this.installButton.setAttribute('aria-haspopup','dialog');this.installButton.setAttribute('aria-expanded',String(!this.installPanel.hidden));}
    else{this.installButton.removeAttribute?.('aria-haspopup');this.installButton.removeAttribute?.('aria-expanded');this.openInstall(false,false);}
    const title=sheet?.title??label;
    this.installTitle.textContent=title;this.installPanel.setAttribute('aria-label',title);
    this.installClose.title=this.words.close;this.installClose.setAttribute('aria-label',this.words.close);
    // The card's head carries the guide's title; under it whose phone it is for, the presses, the icon's arrival,
    // and where this page opens the browser's window, the button that does.
    this.installBody.replaceChildren(...(sheet?guideNodes(this.document,sheet,{prefix:'app-install',title:false,
      icon:'/static/branding/app-icon-192.png',classes:{start:'adt-btn adt-btn--primary',link:'adt-btn adt-btn--primary adt-btn--s'},
      onStart:()=>{this.openInstall(false,false);void this.install.start();}}):[]));
  }
  async pressInstall(){
    if(this.install.guide){this.openInstall(this.installPanel.hidden);return;}
    await this.install.run();
  }
  openInstall(open,focus=true){
    if(!this.installPanel)return;
    open=Boolean(open)&&Boolean(this.install.guide);
    if(open){this.openCredits(false,false);this.openSound(false,false);}
    this.installPanel.hidden=!open;
    if(this.installButton.getAttribute?.('aria-haspopup'))this.installButton.setAttribute('aria-expanded',String(open));
    if(open)this.installClose.focus?.({preventScroll:true});
    else if(focus&&this.installPanel.contains(this.document.activeElement))this.installButton.focus?.({preventScroll:true});
  }
  // Sound, in every domain the sidebar stands in (2026-12-09 sound plan, 4.5): one row at the foot that opens the one
  // sound control. The row says whether sound is on; the levels are inside.
  mountSound(){
    const h=this.h.bind(this),d=this.document;
    // A quiet row: opening the control is no event of its own.
    this.soundButton=h('button',{type:'button',class:'app-sidebar__row app-sidebar__row--quiet app-sidebar__sound','aria-haspopup':'dialog','aria-expanded':'false',
      onclick:()=>this.openSound(this.soundPanel.hidden)});
    this.soundControls=new SoundPanel({document:d,settings:this.sound,language:this.language});
    this.soundTitle=h('h2');
    this.soundClose=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn app-credits__close',onclick:()=>this.openSound(false)},this.icon('close',16));
    this.soundPanel=h('section',{id:'app-sound',class:'app-credits app-sound',role:'dialog',hidden:true},
      h('header',{class:'app-credits__head'},this.soundTitle,this.soundClose),this.soundControls.node);
    d.body.append(this.soundPanel);
    this.soundOutside=event=>{if(!this.soundPanel.hidden&&!this.soundPanel.contains(event.target)&&!this.soundButton.contains(event.target))this.openSound(false,false);};
    this.soundKey=event=>{if(event.key==='Escape'&&!this.soundPanel.hidden){event.stopPropagation();this.openSound(false);}};
    d.addEventListener('pointerdown',this.soundOutside,true);
    d.addEventListener('keydown',this.soundKey,true);
    this.soundWatch=this.sound.watch(()=>this.paintSound());
  }
  paintSound(){
    if(!this.soundButton)return;
    const words=SOUND_WORDS[this.language]??SOUND_WORDS.ko,on=this.sound.value.enabled,key=this.language+(on?'/on':'/off');
    if(this.soundButton.dataset.words===key)return;
    this.soundButton.dataset.words=key;this.soundButton.dataset.on=String(on);
    const label=this.language==='en'?'Sound settings':'음향 설정';
    this.soundButton.replaceChildren(this.icon('sound',18),this.h('span',{class:'app-sidebar__label',text:label}));
    const state=label+', '+(on?words.on:words.off);this.soundButton.title=state;this.soundButton.setAttribute('aria-label',state);
    this.soundTitle.textContent=words.sound;this.soundPanel.setAttribute('aria-label',words.sound);
    this.soundClose.title=this.words.close;this.soundClose.setAttribute('aria-label',words.close);
  }
  openSound(open,focus=true){
    if(!this.soundPanel)return;
    open=Boolean(open);
    if(open){this.openCredits(false,false);this.openInstall(false,false);}
    this.soundPanel.hidden=!open;
    this.soundButton.setAttribute('aria-expanded',String(open));
    if(open)this.soundControls.switch.focus?.({preventScroll:true});
    else if(focus&&this.soundPanel.contains(this.document.activeElement))this.soundButton.focus?.({preventScroll:true});
  }
  // The map's credits: Cesium's own (the ion logo, and the providers it lists rather than shows), the city
  // boundaries' sources, and the 3D preview's when it credits anything of its own. They stay the map's elements:
  // the list borrows them while the map is in sight and they go back where they stood when it leaves.
  mapCreditNodes(){
    const d=this.document,preview=d.getElementById?.('preview-credits');
    const own=node=>node!==preview||Boolean(preview?.querySelector?.('.cesium-credit-textContainer')?.textContent?.trim());
    // Found where they stand at home; one already lent stands in the open list, out of the selectors' reach, and is
    // still the map's (2026-11-23: the list lost Cesium's providers and the boundaries' sources the second time).
    const found=[d.getElementById?.('map-credits'),d.querySelector?.('#globe .cesium-credit-lightbox-overlay ul'),
      d.querySelector?.('#attribution .attribution-popover > p'),preview];
    return [...new Set([...this.creditLoans.nodes(),...found])].filter(node=>node&&own(node));
  }
  lendMapCredits(paint=true){
    const nodes=this.mapCreditNodes();
    for(const node of nodes)this.creditLoans.keep(node);
    this.mapCredits=true;
    if(this.credits.take({owner:'map',shown:true,nodes,ion:true,lines:[]})&&paint)this.paintCredits();
  }
  returnMapCredits(){
    if(!this.mapCredits)return;
    this.mapCredits=false;
    if(this.credits.take({owner:'map',shown:false}))this.paintCredits();
    this.creditLoans.backAll();
  }
  // The foot's last line: Cesium ion's logo when the screen draws ion content (its terms keep it in sight), and
  // 출처, which opens every credit of the screen. Nothing of it stands on the scene.
  paintCredits(){
    if(!this.creditButton)return;
    this.dockCredits();
    const h=this.h.bind(this),empty=this.credits.empty,ion=this.credits.ion;
    if(this.creditButton.hidden!==empty)this.creditButton.hidden=empty;
    const logo=ion?ionLogoUrl(this.window):null;
    // The line stays the same element (it is a row the arrow keys walk); its mark changes only with ion's.
    if(this.creditButton.dataset.ion!==String(Boolean(logo))||!this.creditButton.childNodes?.length){
      this.creditButton.replaceChildren(logo?h('img',{class:'app-sidebar__ion',src:logo,alt:'Cesium ion'}):this.icon('map',16),
        h('span',{class:'app-sidebar__label',text:this.words.credits}));
      this.creditButton.dataset.ion=String(Boolean(logo));
    }
    if(empty)this.openCredits(false,false);
    else if(!this.creditPanel.hidden)this.fillCredits();
  }
  // Cesium lists the providers it does not put on screen in a lightbox inside its viewer, away from the credit element a
  // page hands over, and this list hides Cesium's link to it (2026-11-23 review: a studio's 출처 named Cesium ion alone,
  // not the imagery it draws). Which lightbox is an element's own is asked of Cesium's link in it: its handler opens that
  // lightbox, which is closed again at once, before anything is drawn. A link that opens none lists nothing.
  providerLists(node){
    const lists=[];
    for(const link of node?.querySelectorAll?.('.cesium-credit-expand-link')??[]){
      if(!this.providerCache.has(link)){
        if(typeof link.onclick!=='function')continue;
        const overlays=[...(this.document.querySelectorAll?.('.cesium-credit-lightbox-overlay')??[])];
        const before=overlays.map(overlay=>overlay.style?.display??'');
        try{link.onclick();}catch{continue;}
        const at=overlays.findIndex((overlay,index)=>overlay.style?.display==='block'&&before[index]!=='block');
        if(at<0)continue;
        try{overlays[at].querySelector?.('.cesium-credit-lightbox-close')?.onclick?.();}catch{}
        overlays[at].style.display=before[at];
        const found=overlays[at].querySelector?.('.cesium-credit-lightbox ul');
        if(!found)continue;
        this.providerCache.set(link,found);
      }
      lists.push(this.providerCache.get(link));
    }
    return lists;
  }
  fillCredits(){
    const h=this.h.bind(this),list=h('div',{class:'app-credits__list'});
    // Lent provider lists go home first; the ones still in sight are lent again below.
    this.listLoans.backAll();
    for(const entry of this.credits.entries()){
      const group=h('div',{class:'app-credits__group'});
      for(const node of entry.nodes){
        group.append(node);
        for(const providers of this.providerLists(node))if(!entry.nodes.includes(providers)&&!group.contains?.(providers)){
          this.listLoans.keep(providers);group.append(providers);
        }
      }
      if(entry.lines.length)group.append(h('ul',{class:'app-credits__lines'},...entry.lines.map(line=>h('li',{},
        line.url?h('a',{href:line.url,target:'_blank',rel:'noopener noreferrer',text:line.label}):h('span',{text:line.label})))));
      if(group.childNodes.length)list.append(group);
    }
    const close=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn app-credits__close','aria-label':this.words.creditsClose,title:this.words.close,
      onclick:()=>this.openCredits(false)},this.icon('close',16));
    this.creditPanel.replaceChildren(h('header',{class:'app-credits__head'},h('h2',{text:this.words.credits}),close),list,
      h('p',{class:'app-credits__maker',text:'AerODT © 2026 KADA'}));
  }
  openCredits(open,focus=true){
    if(!this.creditPanel)return;
    open=Boolean(open)&&!this.credits.empty;
    if(open){this.openSound(false,false);this.openInstall(false,false);}
    // The 3D preview may have something to credit by now.
    if(open&&this.mapCredits)this.lendMapCredits(false);
    if(open)this.fillCredits();
    this.creditPanel.hidden=!open;
    this.creditButton.setAttribute('aria-expanded',String(open));
    if(open)this.creditPanel.querySelector('.app-credits__close')?.focus({preventScroll:true});
    else if(focus&&this.creditPanel.contains(this.document.activeElement))this.creditButton.focus({preventScroll:true});
    // Closed, the map's own elements go back where they stand (the focus has left them first); the next opening
    // borrows them again from there.
    if(!open){this.creditLoans.backAll();this.listLoans.backAll();}
  }
  destroy(){
    this.phoneCredits?.removeEventListener?.('change',this.moveCredits);
    this.flightCredits?.removeEventListener?.('change',this.moveCredits);
    this.observer?.disconnect();this.observer=null;
    this.focusWatch?.disconnect();this.focusWatch=null;
    if(this.frame!==null)this.window?.cancelAnimationFrame?.(this.frame);this.frame=null;
    this.document.removeEventListener('aerodt-theme',this.themeListener);
    this.document.removeEventListener(LANGUAGE_EVENT,this.languageListener);
    this.document.removeEventListener(CREDITS_EVENT,this.creditListener);
    this.document.removeEventListener('pointerdown',this.creditOutside,true);
    this.document.removeEventListener('keydown',this.creditKey,true);
    this.document.removeEventListener('keydown',this.foldKey,true);
    this.narrow?.removeEventListener?.('change',this.breakpoint);
    this.document.removeEventListener('pointerdown',this.dismissOverlay,true);
    this.document.removeEventListener('keydown',this.dismissOverlay,true);
    if(this.soundPanel){
      this.document.removeEventListener('pointerdown',this.soundOutside,true);this.document.removeEventListener('keydown',this.soundKey,true);
      this.soundWatch?.();this.soundControls.destroy();
    }
    if(this.installPanel){
      this.document.removeEventListener('pointerdown',this.installOutside,true);this.document.removeEventListener('keydown',this.installKey,true);
    }
    this.install?.destroy?.();this.fullScreen?.destroy?.();
    this.root?.removeEventListener?.('keydown',this.rowKeys);
    this.hide();this.topbar.destroy();this.returnMapCredits();
    this.root?.remove();this.root=null;this.creditPanel?.remove();this.creditPanel=null;this.soundPanel?.remove();this.soundPanel=null;
    this.installPanel?.remove();this.installPanel=null;
  }
}
