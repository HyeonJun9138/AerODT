// 수신 자료 (연구실): what the twin receives and with which models it estimates, and what this installation's library
// holds. The two panels used to be windows over the map (Live Twinning, Library); here they are the two views of one
// page. The sensor calibration and the real aircraft open from the first, where they always were.
import {moreRows} from '../../../../../platform/web/shell/stage_tools.js';

// The panel stands in the middle of the page and scrolls.
const OWN=':host{display:block;height:100%}#drawer-body{box-sizing:border-box;height:100%;max-width:880px;margin:0 auto;padding-inline:var(--adt-space-4)!important;overflow-y:auto}';
// Drawn for a dark window of 500 px; here they take the page's surfaces, its one type and no words that explain.
const PAGE=`
#drawer-body{padding-block:var(--adt-space-4) var(--adt-space-6)!important}
.lt-monitor,.lt-monitor *,.lt-navigation *{letter-spacing:0!important;font-family:var(--adt-font)!important}
.lt-navigation{position:static!important;margin:0 0 var(--adt-space-3)!important;padding:0!important;gap:var(--adt-space-2)!important;border:0!important;background:none!important}
.lt-navigation button{min-height:36px!important;font-size:var(--adt-text-body)!important}
.lt-monitor{position:relative;display:grid;gap:var(--adt-space-3)}
.lt-monitor :is(.lt-eyebrow,.lt-kicker,.lt-signal,.lt-orbit,.lt-flow-label,.lt-ai-intro,.lt-ai-foot,.lt-section-title>span:not([data-lt]),.lt-pipeline b){display:none!important}
.lt-topline{position:absolute;z-index:1;top:14px;right:16px;margin:0!important}
.lt-monitor :is(span,p,b,time,i,summary){font-size:var(--adt-text-small)!important}
.lt-monitor :is(strong,h4,small,label,.lt-composition-label){font-size:var(--adt-text-small)!important}
.lt-monitor .physical-eyebrow{display:none!important}
.lt-monitor :is(h3,.lt-section-title h3){margin:0!important;font-size:var(--adt-text-strong)!important}
.lt-monitor :is(.lt-metrics,.lt-asset-counts) strong{font-size:var(--adt-text-title)!important}
.lt-hero-title{padding-bottom:var(--adt-space-3)!important}
.lt-section-title{margin:var(--adt-space-2) 0 0!important}
.lt-monitor :is(.uam-alignment,.alignment-detail,.physical-demo){border:0!important;border-radius:var(--adt-radius-card)!important;background:var(--adt-color-surface-inset)!important}
.lt-monitor .physical-uam-card{margin:0!important}
.lt-monitor :is(.physical-uam-card,.lt-hero,.lt-history,.lt-pipeline>div,.lt-models>button,.lt-ai-card){border:0!important;border-radius:var(--adt-radius-card)!important;background:var(--adt-color-surface-page)!important;box-shadow:var(--adt-shadow-raised)!important}
.lt-monitor :is(.lt-metrics,.lt-sync-foot){background:none!important}
.lt-monitor :is(.lt-history,.lt-capabilities,.lt-intelligence){margin-top:0!important}
.lt-monitor .lt-intelligence{padding-top:0!important;border:0!important}
.lt-models,.lt-ai-grid{gap:var(--adt-space-2)!important}
`;
const SHEETS=/\/(styles|base|panels|parts|live_twinning_panel|physical_uam|sensor_calibration)\.css/;
const VIEWS=[['live','실시간 수신'],['library','라이브러리']];

export class LiveSourcesStudio{
  // live, library: the application's own two panels; they keep receiving while the page is away.
  // stream({onSnapshot, onStatus}): a client of the live stream ({start(), stop()}), kept only while the page is in sight.
  constructor({document=globalThis.document,host,live,library,stream=null}){Object.assign(this,{document,host,panels:{live,library},stream,view:'live'});}
  start(){
    const frame=this.host.studioFrame;
    frame?.scene();frame?.title?.('수신 자료');this.bar=frame?.bar;
    this.root=this.document.createElement('div');this.root.className='live-sources';this.root.style.height='100%';
    this.root.setAttribute('role','region');this.root.setAttribute('aria-label','수신 자료');
    this.host.append(this.root);
    this.seen=this.panels.live.isVisible;this.panels.live.isVisible=()=>Boolean(this.root)&&this.view==='live'&&!this.away;
    this.show(this.view);
    return this;
  }
  show(view){
    this.view=view;this.away=false;this.listen();
    this.panels.live.leave?.();
    // The panels were drawn for a window of their own: the same sheets, inside a root of its own, so nothing of them
    // reaches the page and nothing of the page reaches them.
    const holder=this.document.createElement('div'),body=this.document.createElement('div'),inner=holder.attachShadow?.({mode:'open'})??holder;
    holder.className='live-sources__view';holder.style.height='100%';body.setAttribute('id','drawer-body');
    const style=this.document.createElement('style');style.textContent=OWN+PAGE;
    inner.append(...this.sheets(),style,body);this.root.replaceChildren(holder);
    this.panels[view].render(body);
    // What the library holds stands open: the page has the room its window had not.
    if(view==='library'){
      const {library}=this.panels,at=body;
      void library.ready?.then(()=>{if(library.body===at)for(const group of library.groups())if(!library.openGroups.has(group.id)||group.kind==='exports'){library.openGroups.delete(group.id);library.toggleGroup(group.id);}});
    }
    this.bar?.set({views:{kind:'tabs',label:'자료',items:VIEWS.map(([id,label])=>({id,label})),value:view,onChange:id=>this.show(id)},
      menu:()=>moreRows({document:this.document})});
  }
  // The panels' sheets among the ones the page has loaded.
  sheets(){
    return [...(this.document.querySelectorAll?.('head link[rel="stylesheet"]')??[])].map(node=>node.getAttribute('href')).filter(href=>SHEETS.test(href)).map(href=>{
      const link=this.document.createElement('link');link.setAttribute('rel','stylesheet');link.setAttribute('href',href);return link;});
  }
  listen(){
    if(this.client||!this.stream)return;
    const {live}=this.panels;
    this.client=this.stream({onSnapshot:snapshot=>live.observe(snapshot),onStatus:status=>live.setTransport(status)});this.client.start();
  }
  activate(){if(this.away)this.show(this.view);}
  deactivate(){this.away=true;this.client?.stop();this.client=null;this.panels.live.leave?.();}
  destroy(){this.deactivate();if(this.seen)this.panels.live.isVisible=this.seen;this.root?.remove();this.root=null;}
}
