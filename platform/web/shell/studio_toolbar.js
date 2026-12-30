// The AAM design pages contribute two sets of real controls to the frame.
// Moving their slots keeps form values, bindings, shortcuts and panel state
// together. No clone or proxy points to an action on a previous page.
import {iconNode} from './icons.js';

const designPages=new Set(['routes','infrastructure','psu','vertiport']);
// Flight rooms have their own controls popover and fixed screen actions. 설계 folds its four steps into a select itself.
// 비행 조건 and 비행 기록 have one or two buttons, which stay in sight on a phone.
const flightPages=new Set(['vehicle_vdt','drone_flight','drone_conventional','flight_design','flight_plan','flight_records']);

export class StudioToolbar {
  // owned(): the page in sight uses the frame's own bar (page_bar.js), which gives way by itself.
  constructor(document,bar,title,views,tools,owned=()=>false){
    Object.assign(this,{document,bar,title,views,tools,owned});
    this.spacer=bar?.querySelector?.('.studio-shell__spacer');
    this.outside=event=>{
      const target=event.target;
      if(target!==this.trigger&&!this.trigger?.contains?.(target)&&!this.menu?.contains?.(target))this.close();
    };
    this.mode='wide';
  }
  watch(page,language){
    this.reset();
    this.language=language;
    const Observer=this.document.defaultView?.ResizeObserver;
    if(!this.spacer||!Observer||flightPages.has(page))return;
    if(designPages.has(page)){
      this.observer=new Observer(([entry])=>{
        if(this.observer&&entry.contentRect.width>0)this.fit(entry.contentRect.width);
      });
      this.observer.observe(this.bar);
      return;
    }
    // Every other page (2026-12-16 user request "모바일 버전 화면에도, 다양한 해상도"): when its views and tools no
    // longer fit on the bar's line they go into the same menu, and come back once the bar is as wide as they needed.
    // The slots are watched too, since a page fills them after it opens and a status word can grow.
    this.need=0;
    this.observer=new Observer(()=>{if(this.observer)this.fitLine();});
    for(const node of [this.bar,this.views,this.tools])this.observer.observe(node);
  }
  // Whether the line overflows: the tools pushed past the bar's end, or the views cut short in their place.
  fitLine(){
    if(this.owned()){this.apply('wide');return;}
    const bar=this.bar,width=bar?.clientWidth??0;
    if(!(width>0))return;
    if(this.mode==='wide'){
      const past=Math.max(0,(bar.scrollWidth??0)-width),cut=Math.max(0,(this.views.scrollWidth??0)-(this.views.clientWidth??0));
      if(past+cut<=1)return;
      this.need=width+past+cut+8;
      this.apply('all');
    }else if(width>=this.need)this.apply('wide');
  }
  label(language){
    this.language=language;
    if(!this.trigger)return;
    const both=this.mode==='all';
    const label=language==='en'?(both?'Views and tools':'Views and files'):(both?'화면과 도구':'화면과 파일');
    this.caption.textContent=label;
    this.trigger.title=label;
    this.trigger.setAttribute('aria-label',label);
    this.menu.setAttribute('aria-label',label);
  }
  fit(width){
    this.apply(this.owned()?'wide':width<710?'all':width<1050?'views':'wide');
  }
  apply(next){
    if(next===this.mode)return;
    const active=this.document.activeElement;
    // Keep a document open while the side rail expands or the window changes width.
    if(next!=='wide'&&this.mode!=='wide'){
      this.tools.remove();
      if(next==='all')this.menu.append(this.tools);else this.spacer.after(this.tools);
      this.mode=next;this.label(this.language);
      if(this.tools.contains?.(active)) (next==='all'&&this.menu.hidden?this.trigger:active).focus?.({preventScroll:true});
      return;
    }
    const focused=(this.trigger&&this.trigger===active)||this.menu?.contains?.(active);
    this.unfold();
    if(next==='wide'){
      if(focused)(active?.isConnected?active:this.title)?.focus?.({preventScroll:true});
      return;
    }
    this.mode=next;
    const h=tag=>this.document.createElement(tag);
    const trigger=this.trigger=h('button'), menu=this.menu=h('div');
    trigger.type='button';
    trigger.className='adt-btn adt-btn--s studio-tools-toggle';
    this.caption=h('span');
    trigger.append(iconNode(this.document,'sliders',{size:16}),this.caption,iconNode(this.document,'down',{size:14}));
    menu.id='studio-tools-popover';
    menu.className='studio-tools-popover';
    menu.setAttribute('role','group');
    menu.hidden=true;
    trigger.setAttribute('aria-controls',menu.id);
    trigger.setAttribute('aria-expanded','false');
    this.label(this.language);
    this.title.after(trigger,menu);
    this.views.remove();menu.append(this.views);
    if(next==='all'){this.tools.remove();menu.append(this.tools);}
    trigger.onclick=()=>{
      if(!menu.hidden){this.close();return;}
      menu.hidden=false;
      trigger.setAttribute('aria-expanded','true');
      this.document.addEventListener('pointerdown',this.outside,true);
      this.document.addEventListener('focusin',this.outside,true);
    };
    menu.onkeydown=trigger.onkeydown=event=>{
      if(event.key!=='Escape'||event.defaultPrevented||menu.hidden)return;
      event.preventDefault();event.stopPropagation();
      const note=menu.querySelector('[role=note]:not([hidden])');
      if(note?.close){note.close();return;}
      const detail=event.target.closest?.('details[open]');
      if(detail){detail.open=false;detail.querySelector('summary')?.focus();return;}
      this.close(true);
    };
    menu.onclick=event=>{
      if(event.defaultPrevented||!event.target.closest?.('button:enabled'))return;
      // Editing a field or a document inside the menu is a multi-step action.
      if(event.target.closest('details[open], [role=dialog]')||menu.querySelector('[role=note]:not([hidden])'))return;
      this.close(menu.contains(this.document.activeElement));
    };
    if(focused||menu.contains?.(active))trigger.focus?.({preventScroll:true});
  }
  close(focus=false){
    if(!this.menu||this.menu.hidden)return;
    this.menu.querySelector('[role=note]:not([hidden])')?.close?.();
    this.menu.hidden=true;
    this.trigger.setAttribute('aria-expanded','false');
    this.document.removeEventListener('pointerdown',this.outside,true);
    this.document.removeEventListener('focusin',this.outside,true);
    for(const detail of this.menu.querySelectorAll('details[open]'))detail.open=false;
    if(focus)this.trigger.focus({preventScroll:true});
  }
  unfold(){
    if(this.mode==='wide')return;
    this.close();
    this.views.remove();(this.note?.after?this.note:this.title).after(this.views);
    if(this.mode==='all'){this.tools.remove();this.spacer.after(this.tools);}
    this.trigger.remove();this.menu.remove();
    this.trigger=this.caption=this.menu=null;this.mode='wide';
  }
  reset(){
    this.observer?.disconnect();this.observer=null;
    this.unfold();
  }
}
