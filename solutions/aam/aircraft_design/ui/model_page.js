// Step 2 of 설계: the six degree of freedom model of the aircraft that has just been drawn. AVL looks at the shape by itself;
// until it has answered, and where it cannot, the quick estimate stands. The switch only chooses what is looked at: which
// model flies is the server's matter (solutions/aam/aircraft_analysis/aerodynamics.py).
//
//   const step=mount(host,page);  step.show(design,options?);  step.stop();
//   page: {design, lang, tools?, options?, signal?, onState?}, see docs/adr/20261226_aam_model.md
import {request} from '../../aircraft_analysis/ui/studio.js';
import {escapeText as esc,warnings} from '../../aircraft_analysis/ui/instruments.js';
import {iconSvg} from '../../../../platform/web/shell/icons.js';
import {sections} from './model_sections.js';
import {graph} from './model_graphs.js';

const styleSheet=new URL('./model_page.css',import.meta.url).href;
let lastSection='mass';  // the step opens where it was left

export function mount(host,page){return new ModelPage(host,page);}

// `request`, but in words of the program when the server does not answer: the browser's own are English and say little.
export async function ask(t,...asked){
  try{return await request(...asked);}
  catch(error){throw error instanceof TypeError?Error(t('서버 연결 확인 필요','Check the server connection')):error;}
}

function loadStyle(document){
  if(document.querySelector('link[data-model-page]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=styleSheet;link.dataset.modelPage='';
  document.head.append(link);
}

class ModelPage{
  constructor(host,page){
    this.host=host;this.page=page;this.options=page.options;
    this.t=(ko,en)=>page.lang==='en'?en:ko;
    this.side='avl';this.section=lastSection;this.graphs=[];
    this.events=new AbortController();
    page.signal?.addEventListener('abort',()=>this.stop(),{once:true,signal:this.events.signal});
    const document=host.ownerDocument;this.document=document;
    loadStyle(document);
    const {t}=this;
    this.tools=document.createElement('div');this.tools.className='am-tools';
    this.root=document.createElement('section');this.root.className='am-page';this.root.lang=page.lang==='en'?'en':'ko';
    this.root.innerHTML=`<nav class="am-list" aria-label="${t('모델 구분','Model sections')}"></nav>
      <div class="am-graphs"></div>
      <aside class="am-side"><table class="am-table"><thead><tr><th>${t('항목','Item')}</th><th>${t('값','Value')}</th><th>${t('단위','Unit')}</th>
        <th>${t('출처','Source')}</th></tr></thead></table></aside>`;
    if(page.tools)page.tools.append(this.tools);
    else{this.root.dataset.bar='';this.root.prepend(this.tools);}
    host.append(this.root);
    const opts={signal:this.events.signal};
    this.tools.addEventListener('click',event=>{
      const side=event.target.closest('[data-side]')?.dataset.side;
      if(side&&side!==this.side){this.side=side;this.render();}
      if(event.target.closest('[data-again]'))this.show(this.design);
    },opts);
    this.root.addEventListener('click',event=>{
      const section=event.target.closest('[data-section]')?.dataset.section;
      if(section){this.section=lastSection=section;this.render();}
      if(event.target.closest('.am-graphs [data-again]'))this.show(this.design);
    },opts);
    this.show(page.design);
  }

  // Another aircraft, or this one drawn anew: the estimate first, then what AVL says of it.
  async show(design,options=this.options){
    this.running?.abort();this.options=options;
    const running=this.running=new AbortController(),{signal}=running;
    this.design={...design};this.side='avl';this.problem=null;
    const body={design:this.design,options:options??{}};
    try{
      const quick=await ask(this.t,'examine',body,signal);
      if(signal.aborted)return;
      const known=quick.model.source==='avl'||quick.model.reason;
      this.take(quick,!known);
      if(known)return;
      let found=null;
      try{found=await ask(this.t,'model',body,signal);}
      catch(error){if(signal.aborted)return;found={...quick,model:{...quick.model,reason:'failed'}};}
      if(signal.aborted)return;
      this.take(found);
    }catch(error){
      if(signal.aborted)return;
      this.solving=false;this.answer=null;this.problem=error.message;this.render();
    }
  }
  take(answer,solving=false){this.solving=solving;this.answer=answer;this.render();}

  state(){
    const {model,ready,warnings}=this.answer??{};
    const status=this.solving?'solving':model?.source==='avl'?'avl':'formula';
    return {status,reason:model?.reason??null,done:!!model&&!this.solving,ready:!!ready,warnings:warnings??[]};
  }

  render(){
    if(this.stopped)return;
    const state=this.state();
    this.drawTools(state);
    this.root.toggleAttribute('data-empty',!this.answer);
    if(this.answer)this.drawSections();
    else if(this.problem)this.drawProblem();
    const told=JSON.stringify(state);
    if(this.answer&&told!==this.told){this.told=told;this.page.onState?.(state);}
  }
  drawTools(state){
    const {t}=this,both=this.answer?.model.source==='avl';
    const button=(side,name,off)=>`<button type="button" data-side="${side}" aria-pressed="${(both?this.side:'formula')===side}"${off?' disabled':''}>${name}</button>`;
    const why={no_wing:t('날개 없는 형상','no wing'),no_solver:t('AVL 미설치','AVL not installed'),no_trim:t('평형점 없음','no trim point'),
      failed:t('AVL 해석 실패','AVL failed')}[state.reason];
    const chip=(tone,text)=>`<span class="adt-chip" data-tone="${tone}" role="status">${text}</span>`;
    const parts=[];
    if(both||state.status==='solving')parts.push(`<div class="adt-seg" role="group" aria-label="${t('모델 보기','Model shown')}">${
      button('formula',t('간이 계산','Quick estimate'))}${button('avl','AVL',!both)}</div>`);
    if(state.status==='solving')parts.push(chip('info',t('AVL 해석 중','AVL solving')));
    else if(both)parts.push(chip('ok',t('비행 모델 AVL','Flies with AVL')));
    else if(this.answer)parts.push(chip(state.reason==='failed'?'caution':'idle',[t('간이 계산','Quick estimate'),why].filter(Boolean).join(', ')));
    if(state.reason==='failed')parts.push(`<button type="button" class="adt-btn adt-btn--s" data-again>${iconSvg('redo',{size:16})}${t('다시 해석','Solve again')}</button>`);
    const html=parts.join('');
    if(html!==this.toolText){this.toolText=html;this.tools.innerHTML=html;}
  }
  drawProblem(){
    this.clearGraphs();
    this.root.querySelector('.am-list').replaceChildren();
    for(const body of this.root.querySelectorAll('tbody'))body.remove();
    this.root.querySelector('.am-graphs').innerHTML=`<div class="adt-empty" role="alert"><b>${esc(this.problem)}</b>
      <button type="button" class="adt-btn" data-again>${this.t('다시 시도','Try again')}</button></div>`;
  }
  drawSections(){
    const {t,document,root}=this,side=this.answer.model.source==='avl'?this.side:'formula';
    const list=sections(this.answer,this.design,side,t);
    const now=list.find(section=>section.key===this.section)??list[0];
    root.querySelector('.am-list').innerHTML=list.map(section=>`<button type="button" data-section="${section.key}" aria-current="${section===now}"${this.caution(section)}>
      ${iconSvg(section.icon,{size:20})}<b>${section.name}</b><span>${section.figure}</span></button>`).join('');
    const names={avl:'AVL',formula:t('간이 계산','Estimate'),given:t('형상 설계','Design')};
    this.drawTable(list,now,names);
    this.clearGraphs();
    const pane=root.querySelector('.am-graphs'),link={graphs:new Set()};
    pane.dataset.count=now.graphs.length;
    this.graphs=now.graphs.map(spec=>graph(document,spec,t,spec.link?link:null));
    pane.replaceChildren(...this.graphs.map(item=>item.node));
    const pressed=root.querySelector('[aria-current="true"]'),strip=pressed?.parentElement;
    // Beside each other on a narrow page: the chosen one stays in sight.
    if(strip&&strip.scrollWidth>strip.clientWidth)strip.scrollLeft=pressed.offsetLeft-(strip.clientWidth-pressed.offsetWidth)/2;
  }
  // What the examination warns of stands out where its value is, in the words of the step before.
  caution({caution}){return caution?` data-caution title="${esc(warnings(this.t)[caution])}"`:'';}
  // Every section with its values, the chosen one in sight; on a phone only the chosen one.
  drawTable(list,now,names){
    const table=this.root.querySelector('.am-table'),before=this.values??new Map(),values=this.values=new Map();
    const row=(section,item)=>{
      const {name,value,unit,source}=item;
      const key=section.key+name,changed=before.has(key)&&before.get(key)!==value;values.set(key,value);
      return `<tr${changed?' data-new':''}${this.caution(item)}><th scope="row">${esc(name)}</th><td>${value}</td><td>${unit}</td>
        <td><span class="am-source" data-tone="${source}">${names[source]}</span></td></tr>`;
    };
    for(const body of table.querySelectorAll('tbody'))body.remove();
    table.insertAdjacentHTML('beforeend',list.map(section=>`<tbody${section===now?' data-now':''}>
      <tr class="am-group"><th colspan="4" scope="rowgroup"><button type="button" data-section="${section.key}">${section.name}</button></th></tr>
      ${section.rows.map(item=>row(section,item)).join('')}</tbody>`).join(''));
    if(this.inSight===now.key)return;
    const side=table.parentElement,first=this.inSight==null;
    this.inSight=now.key;
    side.scrollTo({top:table.querySelector('tbody[data-now]').offsetTop-table.tHead.offsetHeight,behavior:first||this.still()?'auto':'smooth'});
  }
  still(){return this.document.defaultView.matchMedia('(prefers-reduced-motion:reduce)').matches;}
  clearGraphs(){for(const item of this.graphs)item.stop();this.graphs=[];}

  stop(){
    if(this.stopped)return;
    this.stopped=true;this.running?.abort();this.events.abort();this.clearGraphs();
    this.tools.remove();this.root.remove();
  }
}
