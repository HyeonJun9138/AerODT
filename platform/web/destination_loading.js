import {buildElement} from './dom_builder.js';
import {updateLoadingLine} from './loading.js';

// Feedback only. The map keeps rendering and neither input nor replay pauses.
export class DestinationLoading {
  constructor({document=globalThis.document,host=document.body}={}) {
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.title=el('strong',{text:'주변 기체 준비 중'});
    this.detail=el('span',{class:'destination-loading-detail'});
    this.line=el('span',{class:'adt-loader__bar adt-loader__bar--compact',role:'progressbar',hidden:''});
    this.root=el('div',{class:'destination-loading','aria-hidden':'true'},
      el('div',{class:'destination-loading-card',role:'status','aria-live':'polite'},
        el('i',{class:'destination-loading-spinner','aria-hidden':'true'}),
        el('div',{},this.title,this.detail)),this.line);
    host.append(this.root);
  }
  update({phase,ready=0,total=0}) {
    const title=phase==='watch-map'?'지도 불러오는 중':phase==='watch-aircraft'?'기체 불러오는 중':
      phase==='terrain'?'주변 지형 불러오는 중':phase==='facilities'?'버티포트 시설 준비 중':
      phase==='buildings'?'주변 건물 준비 중':phase==='preparing'?'주변 기체 준비 중':null;
    const active=Boolean(title),models=phase==='preparing';
    this.root.setAttribute('data-active',String(active));
    this.root.setAttribute('aria-hidden',String(!active));
    // A count, no sentence (DESIGN.md 글): the map under the card stays in reach, which says the rest. Until the count is
    // known the title speaks alone rather than the same words again under it (it read 주변 기체 준비 중 · 주변 기체 확인 중).
    const text=models&&total?`3D 모델 ${ready} / ${total}`:'';
    // A terrain wait has no measurable total. Never carry over the last model count.
    const share=models&&total>0&&Number.isFinite(total)&&Number.isFinite(ready)
      ? Math.max(0,Math.min(1,ready/total)) : null;
    if(this.share!==share){
      this.share=share;
      if(share===null)this.root.style.removeProperty('--models-ready');
      else this.root.style.setProperty('--models-ready',share*100+'%');
      this.root.setAttribute('data-counted',String(share!==null));
    }
    updateLoadingLine(this.line,title,share);
    if(!active)return;
    if(this.phase!==phase){this.phase=phase;this.title.textContent=title;}
    if(this.detail.textContent!==text)this.detail.textContent=text;
    if(this.detail.hidden!==!text)this.detail.hidden=!text;
  }
  destroy(){this.root.remove();}
}
