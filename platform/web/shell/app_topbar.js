import {iconNode} from './icons.js';
import {NodeLoans} from './node_loans.js';
import {pageFrame,paintNote} from './page_frame.js';
import {BarFit} from './page_bar.js';
import {leavePage} from './leave_guard.js';
import {go} from './route.js';
import {interiorText} from './interior_language.js';
import {CONTROLS,FLIGHT_TILE,arrangeControls,controlTile,controlsHead,openSettings} from './flight_controls_menu.js';

// The map workspace's bar (2026-11-23 user request, DESIGN.md "바깥과 안"): a map workspace gets the same outside as
// a studio, the sidebar and one bar along the top in one surface. The bar holds the workspace's name, the clock in
// its middle, the workspace's tools as buttons that show and hide their windows, the 시각화 chips, then sound and
// settings. Its look is the studio frame's bar (design_system/studio.css); its rules are in app_sidebar.css.
//
// Nothing is copied. The clock and the chips (#clock, #layers) are lent to the bar while it is shown and given back
// exactly where they stood when it goes. A tool button presses the work-area rail's own button, so the rail keeps
// its handlers and its open marks and the bar only reads them. The buttons are made again only when the set of
// tools changes; otherwise each one is brought up to date where it stands and stays the same element.

const hasClass=(node,name)=>node?.classList?.contains?.(name)??String(node?.className??'').split(/\s+/).includes(name);
// What a rail button says and whether its window is open. aria-current is left out on purpose: the old rail's
// first button carries it from the page itself and it says nothing about a window.
export const railLabel=button=>button?.querySelector?.('span')?.textContent?.trim()||button?.getAttribute?.('aria-label')||button?.title||'';
export const railOpen=button=>button?.getAttribute?.('aria-expanded')==='true'||button?.getAttribute?.('data-work-active')==='true';

// The rail's tools in its order. A stage heading, and the end item (the library) that belongs to no stage, become a
// hairline between buttons; the home button, the parked buttons and anything hidden are left out.
export function railPlan(rail){
  const plan=[];
  for(const li of [...(rail?.children??[])]){
    if(hasClass(li,'rail-holder')||li.hidden)continue;
    if(hasClass(li,'rail-stage')){if(plan.length&&plan.at(-1).kind!=='rule')plan.push({kind:'rule'});continue;}
    const button=li.querySelector?.('.rail-button');
    if(!button||button.hidden||button.id==='mode-home')continue;
    if(hasClass(li,'rail-item--end')&&plan.length&&plan.at(-1).kind!=='rule')plan.push({kind:'rule'});
    plan.push({kind:'tool',button});
  }
  while(plan.at(-1)?.kind==='rule')plan.pop();
  return plan;
}
const signatureOf=plan=>plan.map(step=>step.kind==='tool'?step.button.id:'|').join(' ');

// Write only what differs: a mirror that is told the same thing every frame changes nothing.
function put(node,name,value){
  if(value===null||value===undefined||value===false){if(node.getAttribute(name)!==null)node.removeAttribute(name);return;}
  const text=value===true?'':String(value);
  if(node.getAttribute(name)!==text)node.setAttribute(name,text);
}
function text(node,value){if(node&&node.textContent!==value)node.textContent=value;}

export class AppTopbar{
  // rail: the work-area rail's list. footer: the rail's foot buttons (sound, theme, settings); the theme stays with the
  // sidebar. visible(button): whether a foot button belongs to the domain in sight.
  // translate: the name a button is shown under (the rail's names are Korean; the frame may speak English).
  // onBack: the way up from this workspace (ADR 20261129 한 길): the same first place and shape as a studio's bar.
  // english: whether the frame speaks English now (the words of the menu 비행 컨트롤, flight_controls_menu.js).
  constructor({document=globalThis.document,window=globalThis.window,rail=null,footer=[],visible=button=>!button?.hidden,translate=label=>label,english=()=>false,onBack=null,sidebar=null}={}){
    Object.assign(this,{document,window,rail,footer,visible,translate,english,onBack,sidebar});
    this.root=null;this.loans=new NodeLoans(document);this.signature=null;this.titleKey=null;this.fitting=null;this.observer=null;
    // The pages on the map that hold the bar, the one in sight last (frame()).
    this.frames=new Map();this.held=[];
    this.tools=new Map();this.feet=new Map();
    // Which rail button each button here presses now (the rail may make a button again under the same id), and the
    // rail buttons whose focus this bar takes while it stands (standIn).
    this.targets=new WeakMap();this.standIns=new Map();
    // What the tiles 촬영, 데이터 and 도움말 hold on this map (setControls), their buttons, and the one that is open.
    this.pages={};this.pageTiles=new Map();this.page=null;
  }
  say(ko,en){return this.english()?en:ko;}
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
  mount(){
    if(this.root)return this;
    const h=this.h.bind(this);
    this.backLabel=h('span');
    this.back=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s app-topbar__back',hidden:true,
      onclick:()=>void leavePage(()=>this.leave())},
      iconNode(this.document,'back',{size:16,className:'adt-icon'}),this.backLabel);
    this.title=h('h1',{class:'app-topbar__title',tabindex:'-1'});
    // What one flight stands beside the title while it has the bar (setFlight): its aircraft and its viewpoint.
    this.flightViews=h('div',{class:'app-topbar__flight',role:'group',hidden:true});
    this.centre=h('div',{class:'app-topbar__centre'});
    this.toolGroup=h('div',{class:'app-topbar__tools adt-float-toggles',role:'group','aria-label':'작업 창'});
    this.layersSlot=h('div',{class:'app-topbar__layers'});
    this.footGroup=h('div',{class:'app-topbar__foot',role:'group','aria-label':'화면 설정'});
    this.divider=h('span',{class:'adt-bar-divider','aria-hidden':'true'});
    // Last at the right end on every page with a flight, as in a flight room: 시야 집중, then 전체 화면.
    this.screenSlot=h('div',{class:'app-topbar__screen'});
    this.end=h('div',{class:'app-topbar__end'},this.toolGroup,this.divider,this.layersSlot,this.footGroup,this.screenSlot);
    // A page that has the bar (frame()): its chip and its two slots stand here, and what is of the old bar steps aside.
    this.note=h('span',{class:'adt-bar__note',hidden:true});
    this.pageViews=h('div',{class:'app-topbar__views'});this.pageTools=h('div',{class:'app-topbar__page'});
    this.root=h('header',{id:'app-topbar',class:'app-topbar',hidden:true,'data-fit':'full'},
      this.back,this.title,this.note,this.pageViews,this.flightViews,h('span',{class:'app-topbar__spacer'}),this.centre,h('span',{class:'app-topbar__spacer'}),this.pageTools,this.end);
    this.buildToolList();
    this.document.body.append(this.root);
    this.barFit=new BarFit({bar:this.root,watch:[this.pageViews,this.pageTools,this.centre],page:()=>this.held.at(-1)?.bar});
    // What decides how much fits: the bar's width, the clock's words and the buttons' words.
    if(this.window?.ResizeObserver){
      this.observer=new this.window.ResizeObserver(()=>this.scheduleFit());
      for(const node of [this.root,this.centre,this.end])this.observer.observe(node);
    }
    return this;
  }
  // One page up: the way the page on the map gives, else the address its place has (domains/workspace_tasks.js pageBack).
  leave(){
    const own=this.held.at(-1)?.state.back?.go??this.flight?.back?.go;
    if(own)own();else if(this.ownBack?.address)go(this.ownBack.address);else this.onBack?.();
  }
  get shown(){return Boolean(this.root&&!this.root.hidden);}
  show({solution,item=null,name=null,back=null}={}){
    if(!this.root)this.mount();
    // The bar stands before its title is painted: the title of the browser's tab goes with it.
    this.root.hidden=false;this.paintTitle(solution,item,name);this.paintBack(back);
    const d=this.document;
    this.loans.lend(d.getElementById?.('clock'),this.centre);
    this.loans.lend(d.getElementById?.('layers'),this.layersSlot);
    this.lendScreen();
    this.sync();this.fit();
  }
  // The bar in the hand of one page on the map: 'watch' | 'day' | 'results' | 'flight'. The same owner gets the same
  // frame again; release() hands the bar to the page that had it before. The page's clock is lent with clock(true).
  frame(owner){
    if(!this.root)this.mount();
    let frame=this.frames.get(owner);
    if(!frame){
      const views=this.h('div',{class:'app-topbar__slot'}),tools=this.h('div',{class:'app-topbar__slot'});
      frame=pageFrame({document:this.document,views,tools,stage:this.document.getElementById?.('map-stage')??null,
        sidebar:this.sidebar,inSight:()=>this.shown&&this.held.at(-1)===frame,paint:()=>this.paintFrames(),release:()=>{this.held=this.held.filter(one=>one!==frame);this.paintFrames();}});
      Object.assign(frame,{views,tools,owner,clock:on=>{frame.state.clock=Boolean(on);this.paintFrames();}});
      this.pageViews.append(views);this.pageTools.append(tools);this.frames.set(owner,frame);
    }
    this.held=[...this.held.filter(one=>one!==frame),frame];
    this.paintFrames();
    return frame;
  }
  paintFrames(){
    if(!this.root)return;
    const now=this.held.at(-1)??null;
    for(const frame of this.frames.values())frame.views.hidden=frame.tools.hidden=frame!==now;
    put(this.root,'data-page',now?.owner??null);put(this.root,'data-clock',now&&!now.state.clock?'off':null);
    paintNote(this.document,this.note,now?.state);
    this.paintBack(this.ownBack);if(this.ownTitle)this.paintTitle(...this.ownTitle);
    if(now)this.barFit.fit();else this.scheduleFit();
  }
  // Both stand in the clock, which is all 시야 집중 leaves on the screen; while there is a bar they are at its end.
  lendScreen(){
    const d=this.document,clock=d.getElementById?.('clock');
    for(const node of [d.getElementById?.('focus-exit'),clock?.querySelector?.('.sim-screen')])this.loans.lend(node,this.screenSlot);
  }
  hide(){
    if(!this.root)return;
    this.showToolList(false);
    if(!this.root.hidden)this.root.hidden=true;
    this.loans.backAll();this.standIn(new Map());
  }
  // On a flight map the same disclosure is the menu 비행 컨트롤 (flight_controls_menu.js), in full-screen playback too.
  buildToolList(){
    const h=this.h.bind(this),d=this.document;
    this.moreLabel=h('span');
    this.moreButton=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s app-topbar__more-button',
      'aria-expanded':'false','aria-controls':'app-operation-tools',onclick:event=>{
        this.showToolList(this.moreList.hidden);
        if(this.operations&&!this.moreList.hidden&&event?.detail===0)this.controlItems()[0]?.focus();
      }},
      iconNode(d,'list',{size:16,className:'adt-icon'}),this.moreLabel,iconNode(d,'down',{size:14,className:'adt-icon'}));
    const head=controlsHead(d,{say:(ko,en)=>this.say(ko,en),onBack:()=>this.openPage(null),onClose:()=>this.showToolList(false,true)});
    this.moreHead=head.root;this.moreHeading=head.heading;this.closeControls=head.close;this.backControls=head.back;
    this.moreHead.hidden=true;
    this.moreList=h('div',{class:'app-topbar__more-list',hidden:true});
    this.quick=h('div',{class:'app-topbar__quick',hidden:true});
    this.flightList=h('div',{class:'app-topbar__flight-list',hidden:true});
    // One grid: the flight's own tiles, the map's own, then the common ones.
    this.grid=h('div',{class:'flight-controls__grid'},this.flightList,this.moreList,this.quick);
    this.rows=h('div',{class:'flight-controls__rows',hidden:true});
    this.morePanel=h('div',{id:'app-operation-tools',class:'app-topbar__panel flight-controls',role:'group',hidden:true},
      this.moreHead,this.grid,this.rows);
    this.more=h('div',{class:'app-topbar__more'},this.moreButton,this.morePanel);
    this.outside=event=>{if(!this.moreList.hidden&&!this.more.contains(event.target))this.showToolList(false);};
    this.menuKey=event=>{
      if(!this.more.contains(event.target))return;
      if(event.key==='Escape'&&!this.moreList.hidden){
        event.preventDefault();event.stopPropagation();this.showToolList(false,true);return;
      }
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key)||event.ctrlKey||event.altKey||event.metaKey)return;
      event.preventDefault();event.stopPropagation();
      const items=this.controlItems();
      if(!items.length)return;
      this.showToolList(true);
      const i=items.indexOf(event.target),last=items.length-1;
      const next=event.key==='Home'?0:event.key==='End'?last:event.key==='ArrowUp'?(i<=0?last:i-1):(i+1)%items.length;
      items[next].focus();
    };
    d.addEventListener?.('pointerdown',this.outside,true);
    d.addEventListener?.('focusin',this.outside,true);
    d.addEventListener?.('keydown',this.menuKey,true);
    // Reposition open sheets on rotation, including changes to height alone.
    this.onResize=()=>{if(this.operations)this.scheduleFit();};
    this.window?.addEventListener?.('resize',this.onResize);
  }
  controlItems(){
    if(this.page)return [...this.rows.querySelectorAll('button')].filter(item=>!item.disabled&&!item.hidden);
    // While a flight has the bar, the day's windows are not in the menu (app_sidebar.css).
    const windows=this.flight&&!this.flight.fleet?[]:this.moreList.children;
    return [...this.flightList.children,...windows,...this.quick.children].filter(item=>!item.disabled&&!item.hidden);
  }
  // What the tiles 촬영, 데이터 and 도움말 do on this map, by their ids: {rows: () => [nodes]}, shown in the place of the
  // tiles with the way back in the head, or {open: () => a window of its own}. has: () => false while there is nothing in it.
  setControls(pages){
    if(!this.root)this.mount();
    this.pages=pages??{};this.pageTiles.clear();
    if(this.operations)this.syncFoot();
  }
  openPage(id){
    const page=id?this.pages[id]:null;
    if(page?.open){this.showToolList(false,true);page.open();return;}
    const back=this.page;
    this.page=page?id:null;
    this.grid.hidden=Boolean(page);this.rows.hidden=this.backControls.hidden=!page;
    this.rows.replaceChildren(...(page?.rows?.()??[]));
    const {ko,en}=page?controlTile(id):CONTROLS.name;
    text(this.moreHeading,this.say(ko,en));
    if(this.morePanel.hidden)return;
    this.morePanel.scrollTop=0;this.positionControls();
    (page?this.controlItems()[0]:this.pageTiles.get(back))?.focus?.({preventScroll:true});
  }
  // One flight on the map takes the bar as a flight room's does (2026-12-17): its own way back, what stands beside
  // the title (the aircraft, the viewpoint) and that flight's own tiles first in the one menu. The windows of the
  // whole day's operations are left out of the menu meanwhile (app_sidebar.css).
  // `flight`: {back: {label, title, go}, title (a name of its own), views: [nodes], controls: [nodes]}; null hands
  // the bar back.
  setFlight(flight){
    if(!this.root)this.mount();
    this.flight=flight??null;
    put(this.root,'data-flight',flight&&!flight.fleet?'true':null);
    put(this.root,'data-fleet',flight?.fleet?'true':null);
    this.flightViews.replaceChildren(...(flight?.views??[]));
    this.flightViews.hidden=!flight?.views?.length;
    this.flightList.replaceChildren(...(flight?.controls??[]));
    this.flightList.hidden=!flight?.controls?.length;
    this.showToolList(false);
    this.paintBack(this.ownBack);
    if(this.ownTitle)this.paintTitle(...this.ownTitle);
    this.scheduleFit?.();
  }
  showToolList(open,restore=false){
    if(this.morePanel.hidden!==!open){
      if(!open&&this.operations)this.morePanel.hidePopover?.();
      this.morePanel.hidden=this.moreList.hidden=!open;
      if(this.page)this.openPage(null);
      if(open&&this.operations){
        this.syncFoot();
        this.morePanel.scrollTop=0;
        this.morePanel.showPopover?.();
        this.positionControls();
      }
    }
    put(this.moreButton,'aria-expanded',String(open));
    if(restore)this.moreButton.focus({preventScroll:true});
  }
  positionControls(){
    const panel=this.morePanel.hidden?this.mapSheet:this.morePanel;
    if(!this.operations||!panel||panel.hidden||!this.moreButton.getBoundingClientRect)return;
    const {right,bottom}=this.moreButton.getBoundingClientRect();
    const {innerWidth,innerHeight}=this.window;
    const left=Math.max(10,Math.min(right,innerWidth-10)-panel.offsetWidth);
    const height=Math.max(60,innerHeight-bottom-19);
    if(panel===this.morePanel){
      panel.style.left=left+'px';panel.style.top=bottom+9+'px';panel.style.maxHeight=height+'px';
    }else{
      // The layer sheet stays in its original container beside the controls.
      const origin=panel.offsetParent?.getBoundingClientRect();
      if(!origin)return;
      this.layersSlot.style.setProperty('--sheet-x',left-origin.left+'px');
      this.layersSlot.style.setProperty('--sheet-y',bottom+9-origin.top+'px');
      this.layersSlot.style.setProperty('--sheet-height',height+'px');
    }
  }
  // back: {label, title}, or nothing when there is nowhere to go up to.
  paintBack(back){
    // The workspace's own way back is kept for when a flight hands the bar back.
    this.ownBack=back;
    const page=this.held.at(-1);
    if(page)back=page.state.back??back;else if(this.flight?.back?.go)back=this.flight.back;
    const shown=Boolean(back?.label&&(back.go||back.address||this.onBack));
    if(this.back.hidden===shown)this.back.hidden=!shown;
    if(!shown)return;
    text(this.backLabel,back.label);put(this.back,'title',back.title??back.label);put(this.back,'aria-label',back.title??back.label);
  }
  paintTitle(solution,item,name=null){
    this.ownTitle=[solution,item,name];
    const label=this.held.at(-1)?.state.title??this.flight?.title??name??item?.label??solution?.label??'',key=`${solution?.id??''}/${item?.id??''}/${label}`;
    if(this.shown)this.document.title=interiorText(label)+' | AerODT';
    if(this.titleKey===key)return;
    this.titleKey=key;
    this.title.replaceChildren(this.h('span',{class:'app-topbar__name',text:label}));
    this.title.title=label;
  }
  // Brings every button up to date with the rail; makes them again only when the set of tools has changed.
  sync(){
    if(!this.root)return;
    const plan=railPlan(this.rail);
    const operations=this.document.body.dataset.workspaceMode==='operations'&&plan.some(step=>step.button?.id==='mode-simulation');
    // A bar too narrow for its window buttons (fitCompact) gathers them into the one menu operations always has.
    const grouped=operations||this.compact===true;
    const signature=(operations?'operations ':'')+(this.compact?'compact ':'')+signatureOf(plan);
    if(signature!==this.signature){
      this.signature=signature;
      this.showToolList(false);put(this.root,'data-operations',operations?'true':null);
      if(this.operations!==operations){
        this.operations=operations;
        this.moreHead.hidden=this.quick.hidden=!operations;
        put(this.morePanel,'popover',operations?'manual':null);
        this.morePanel.removeAttribute('style');
        this.moreButton.replaceChildren(iconNode(this.document,operations?'sliders':'list',{size:16,className:'adt-icon'}),
          this.moreLabel,iconNode(this.document,'down',{size:14,className:'adt-icon'}));
      }
      const nodes=[],kept=new Map();
      for(const step of plan){
        if(step.kind==='rule'){nodes.push(this.h('span',{class:'app-topbar__rule','aria-hidden':'true'}));continue;}
        // A button that stays in the set stays the same element.
        const node=this.tools.get(step.button.id)??this.mirror(step.button,'tool');
        kept.set(step.button.id,node);nodes.push(node);
      }
      this.tools=kept;
      if(grouped){
        const keep=operations?(this.compact?['mode-simulation']:['mode-simulation','mode-analysis']):[];
        const primary=keep.map(id=>kept.get(id)).filter(Boolean);
        const shortcuts=operations?['mode-simulation','mode-analysis'].map(id=>kept.get(id)).filter(Boolean):[];
        const windows=[...shortcuts,...[...kept.values()].filter(node=>!shortcuts.includes(node))];
        this.moreList.replaceChildren(...windows.filter(node=>!primary.includes(node)));
        this.more.hidden=!operations&&!this.moreList.children.length;
        this.toolGroup.replaceChildren(...primary,this.more);
      }else{
        this.moreList.replaceChildren();
        this.toolGroup.replaceChildren(...nodes);
      }
    }
    const pairs=new Map();
    for(const step of plan)if(step.kind==='tool'){
      const node=this.tools.get(step.button.id);this.paintTool(node,step.button);pairs.set(step.button,node);
    }
    if(grouped){
      const active=[...this.moreList.children].find(node=>node.getAttribute('aria-pressed')==='true');
      const say=({ko,en})=>this.say(ko,en),label=operations?say(CONTROLS.name):this.translate('작업 창'),name=active?.getAttribute('aria-label');
      text(this.moreLabel,operations?say(CONTROLS.short):name||label);
      if(!this.page)text(this.moreHeading,label);
      for(const [node,word] of [[this.closeControls,say(CONTROLS.close)],[this.backControls,label]]){put(node,'aria-label',word);put(node,'title',word);}
      put(this.morePanel,'aria-label',label);put(this.moreButton,'aria-label',!operations&&name?label+', '+name:label);
      put(this.moreButton,'title',label);put(this.moreButton,'data-active',name?'true':null);
    }
    for(const [button,node] of this.syncFoot())pairs.set(button,node);
    this.standIn(this.shown?pairs:new Map());
  }
  syncFoot(){
    // In the menu 비행 컨트롤 the sound is a group of the window 설정, as everything else that is set once.
    const buttons=this.footer.filter(button=>button&&button.id!=='theme-toggle'&&!(this.operations&&button.id==='sound-toggle'));
    const host=this.operations?this.quick:this.footGroup;
    if(this.operations)buttons.push(...this.layersSlot.querySelectorAll('[data-map-control]'));
    this.feet=new Map(buttons.map(button=>[button.id,this.feet.get(button.id)??this.mirror(button,'foot')]));
    for(const button of buttons)this.paintFoot(this.feet.get(button.id),button);
    let nodes=[...this.feet.values()];
    if(this.operations){
      const common=Object.fromEntries(buttons.map(button=>[button.dataset.mapControl||button.id,this.feet.get(button.id)]));
      for(const id of Object.keys(this.pages))common[id]=this.pageTile(id);
      nodes=arrangeControls([common[FLIGHT_TILE.id]],common);
    }
    if(nodes.length!==host.children.length||nodes.some((node,i)=>node!==host.children[i])){
      this.quick.replaceChildren();this.footGroup.replaceChildren();
      host.append(...nodes);
    }
    return buttons.map(button=>[button,this.feet.get(button.id)]);
  }
  // A tile of the menu that is no button of the rail: 촬영, 데이터, 도움말.
  pageTile(id){
    const {icon,ko,en}=controlTile(id);let node=this.pageTiles.get(id);
    if(!node){
      node=this.h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s app-topbar__foot-button','data-control':id,
        onclick:()=>this.openPage(id)},iconNode(this.document,icon,{size:18}),this.h('span',{class:'app-topbar__foot-label'}));
      this.pageTiles.set(id,node);
    }
    text(node.querySelector('.app-topbar__foot-label'),this.say(ko,en));put(node,'aria-label',this.say(ko,en));
    node.hidden=this.pages[id].has?.()===false;
    return node;
  }
  // The rail is hidden while the bar stands, so code that gives the focus back to a rail button (a work window that
  // closes or is minimised, main_workspace.js) left it on the page. Meanwhile the button here that stands for a rail
  // button takes its focus; once the bar goes the rail button's own focus is back.
  standIn(pairs){
    for(const [button,node] of [...this.standIns])if(pairs.get(button)!==node){delete button.focus;this.standIns.delete(button);}
    for(const [button,node] of pairs)if(node&&!this.standIns.has(button)){
      button.focus=options=>(this.morePanel.contains(node)&&this.morePanel.hidden?this.moreButton:node).focus(options);this.standIns.set(button,node);
    }
  }
  // A button of the bar that stands for a rail button: pressing it presses the rail's.
  mirror(button,kind){
    const d=this.document,tool=kind==='tool';
    const node=this.h('button',{type:'button','data-for':button.id,
      class:tool?'adt-btn adt-btn--quiet adt-btn--s adt-float-toggle app-topbar__tool':'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn app-topbar__foot-button',
      // The sound controls know their own button by this mark and do not play a click for it.
      'data-settings-source-id':button.id==='sound-toggle'?'sound-toggle':null});
    const icon=button.querySelector?.('svg')?.cloneNode?.(true)??iconNode(d,'dot',{size:16});
    if(icon){icon.removeAttribute?.('id');icon.setAttribute?.('class','adt-icon');icon.setAttribute?.('aria-hidden','true');icon.setAttribute?.('focusable','false');}
    node.append(icon,this.h('span',{class:tool?'adt-float-toggle__label':'app-topbar__foot-label'}));
    this.targets.set(node,button);
    node.onclick=()=>{
      const inMenu=this.morePanel?.contains(node);
      if(inMenu)this.showToolList(false,true);
      const target=this.targets.get(node);
      if(inMenu&&target.id==='settings')openSettings('environment',()=>target.click());
      else target.click();
      if(target.id==='sound-toggle')this.paintFoot(node,target);
      if(target.dataset?.mapControl && target.getAttribute('aria-expanded')==='true'){
        this.mapSheet=d.getElementById(target.getAttribute('aria-controls'));
        this.positionControls();
        this.mapSheet?.querySelector('button[aria-pressed="true"]')?.focus({preventScroll:true});
      }
    };
    return node;
  }
  paintTool(node,button){
    if(!node)return;
    this.targets.set(node,button);
    const label=this.translate(railLabel(button)),open=railOpen(button),state=button.dataset?.state??button.getAttribute?.('data-state')??null;
    this.paintIcon(node,button.dataset?.picture??'');
    text(node.querySelector?.('.adt-float-toggle__label'),label);
    put(node,'title',this.translate(button.title||label));put(node,'aria-label',label);
    put(node,'aria-pressed',String(open));put(node,'data-active',open?'true':null);
    put(node,'data-state',state);
    if(node.disabled!==Boolean(button.disabled))node.disabled=Boolean(button.disabled);
  }
  // The picture of a button here: `name` of shell/icons.js, or '' for the rail button's own.
  paintIcon(node,name){
    const mark=node.querySelector?.('svg');
    if(!mark||(node.dataset.picture??'')===name)return;
    if(name)node.dataset.picture=name;else delete node.dataset.picture;
    const own=name?iconNode(this.document,name,{size:18,className:'adt-icon'}):this.targets.get(node)?.querySelector?.('svg')?.cloneNode?.(true);
    if(own){own.setAttribute?.('class','adt-icon');node.replaceChildren(own,...[...node.children].filter(child=>child!==mark));}
  }
  paintFoot(node,button){
    if(!node)return;
    this.targets.set(node,button);
    // In the menu 비행 컨트롤 the words and pictures are those of every flight (flight_controls_menu.js).
    const tile=this.operations?controlTile(button.dataset?.mapControl||button.id):null;
    if(tile)this.paintIcon(node,tile.icon);
    const label=tile?this.say(tile.ko,tile.en):this.translate(button.getAttribute?.('aria-label')||railLabel(button));
    const pressed=button.getAttribute?.('aria-pressed')??(button.getAttribute?.('aria-expanded')===null?null:String(railOpen(button)));
    put(node,'aria-label',label);put(node,'title',tile?label:this.translate(button.title||label));put(node,'aria-pressed',pressed);
    const sound=this.operations&&button.id==='sound-toggle';
    const word=sound?(pressed==='true'?'소리 켜짐':'소리 꺼짐'):railLabel(button);
    text(node.querySelector('.app-topbar__foot-label'),tile?label:this.translate(word));
    put(node,'aria-haspopup',button.getAttribute('aria-haspopup'));
    put(node,'aria-controls',button.getAttribute('aria-controls'));
    const hidden=!this.visible(button);
    if(node.hidden!==hidden)node.hidden=hidden;
    if(node.disabled!==Boolean(button.disabled))node.disabled=Boolean(button.disabled);
  }
  scheduleFit(){
    if(this.fitting!==null||!this.window?.requestAnimationFrame)return;
    this.fitting=this.window.requestAnimationFrame(()=>{this.fitting=null;this.fit();});
  }
  // The clock stands in the middle of the bar. When the buttons would reach it their names fold into tooltips
  // (icons), and when even that is too wide the clock leaves the middle and takes its turn in the line (flow).
  fit(){
    if(!this.shown||typeof this.root.getBoundingClientRect!=='function')return;
    // This layout flows by container width and needs no forced measurement.
    if(this.root.dataset.operations==='true'){put(this.root,'data-fit','flow');this.fitCompact();this.positionControls();return;}
    const gap=8;
    for(const fit of ['full','icons','flow']){
      if(this.root.dataset.fit!==fit)this.root.dataset.fit=fit;
      if(fit==='flow')break;
      const title=this.title.getBoundingClientRect(),centre=this.centre.getBoundingClientRect(),end=this.end.getBoundingClientRect();
      if(!centre.width||(title.right+gap<=centre.left&&centre.right+gap<=end.left))break;
    }
    this.fitCompact();
  }
  // Still past its end (a phone, 2026-12-16): the window buttons go into the bar's one menu, the way back and the
  // clock keep their icons. They come back once the bar is a little wider than it was when they went.
  fitCompact(){
    const width=this.root.clientWidth??0;
    if(!(width>0))return;
    if(!this.compact){
      if((this.root.scrollWidth??0)<=width+1)return;
      this.compact=true;this.compactAt=width;
    }else if(width>(this.compactAt??0)+48)this.compact=false;
    else return;
    put(this.root,'data-compact',this.compact?'true':null);
    this.signature=null;this.sync();
  }
  destroy(){
    this.window?.removeEventListener?.('resize',this.onResize);
    this.document.removeEventListener?.('pointerdown',this.outside,true);
    this.document.removeEventListener?.('focusin',this.outside,true);
    this.document.removeEventListener?.('keydown',this.menuKey,true);
    this.observer?.disconnect();this.observer=null;this.barFit?.destroy();
    if(this.fitting!==null)this.window?.cancelAnimationFrame?.(this.fitting);this.fitting=null;
    this.hide();this.root?.remove();this.root=null;this.tools.clear();this.feet.clear();this.pageTiles.clear();this.signature=null;this.titleKey=null;
  }
}
