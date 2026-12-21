// 연구실의 ISDC 위성 노드 (개념 자료): one bundled, self-contained document shown inside the
// frame. Same window, no new tab, no modal. The document keeps its own five tabs and its own
// keys (arrows, Space, Home, End), which work while focus is inside it, so the page hands it
// the focus whenever it comes into sight.
//
// The document is shown through `src`, never `srcdoc`: it writes its own #fragment for its
// slides, and only as a document of its own does that stay out of the app's address.
const STYLE=new URL('./concept_sheet.css',import.meta.url).href;
export const SHEET=new URL('./isdc_node_dt_scenarios.html',import.meta.url).href;
export const SHEET_TITLE='ISDC 위성 노드 구조, DT, 운용 시나리오';

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-concept-sheet-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-concept-sheet-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class ConceptSheetStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,style=loadStyle,sheet=SHEET}={}){
    Object.assign(this,{document,window,host,style,sheet});
    this.active=false;this.root=null;this.frame=null;
  }
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  build(){
    const {document,host}=this;
    // The document fills everything under the bar.
    host.studioFrame?.scene();
    const root=this.root=document.createElement('div');
    root.className='concept-sheet';root.dataset.loading='';
    const frame=this.frame=document.createElement('iframe');
    // Named for a screen reader only: a title would hang the app's tooltip over the document.
    frame.setAttribute('aria-label',SHEET_TITLE);
    frame.onload=()=>{delete root.dataset.loading;this.focusSheet();};
    frame.src=this.sheet;
    root.append(frame);host.append(root);
  }
  // The document's own keys work only while focus is inside it.
  focusSheet(){if(this.active)this.frame?.contentWindow?.focus?.();}
  // Also called on every theme change (studio_shell.js), so it only hands the focus back.
  activate(){this.active=true;this.focusSheet();}
  deactivate(){this.active=false;}
  destroy(){this.deactivate();this.root?.remove();this.root=null;this.frame=null;}
}
