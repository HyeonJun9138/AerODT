import {FlightLab,labStyle,request} from '../../aircraft_analysis/ui/studio.js';
import {btn,ico,icon,choices,num,smart,escapeText as esc,layoutNames,hint} from '../../aircraft_analysis/ui/instruments.js';
import {inspection} from '../../aircraft_analysis/ui/inspection.js';
import {drawing,dragged} from './drafting.js';
import {canApply,hasProposal} from '../../aircraft_analysis/ui/design_comparison.js';
import {openDesign,wantedDesign} from '../../../../platform/web/shell/flight_lab_link.js';

export class FlightDesigner extends FlightLab{
  async start(){
    this.designRoom=true;
    this.host.studioFrame?.scene();
    const {t,document,window}=this,opts={signal:this.events.signal};
    this.root=document.createElement('section');
    this.root.className='fl-studio fd-room';this.root.lang=this.lang;
    this.root.innerHTML=`<header class="fd-bar">
      <select class="fd-library" aria-label="${t('기체 선택','Select aircraft')}"></select>
      <div class="fd-tools">${ico('undo',t('실행 취소','Undo'),'undo')}${ico('redo',t('다시 실행','Redo'),'redo')}</div>
      <span class="fd-state"></span>
      ${btn('save',t('저장','Save'),'save')}${btn('transfer',t('비행체 분석','Aircraft Analysis'),'forward','fl-accent')}
    </header>
    <main class="fd-paper">
      <section class="fd-plan">
        <header><strong>2D</strong>${choices('plane',[['plan',t('평면','Plan')],['side',t('측면','Side')]],'plan')}</header>
        <svg viewBox="0 0 480 400" role="img" aria-label="${t('치수 및 배치','Geometry and dimensions')}"></svg>
        <footer>${t('점을 끌어 치수와 무게중심을 조정하세요.','Drag points to adjust dimensions and CG.')}</footer>
      </section>
      <section class="fd-model">
        <header><strong>3D</strong><div class="fd-tools">
          ${ico('reset',t('시점 초기화','Reset view'),'cube')}${ico('focusModel',t('3D 크게 보기','Expand 3D view'),'expand')}
        </div></header>
        <div class="fd-orbit"></div><footer></footer>
      </section>
      <div class="fd-facts"></div>
    </main>
    <aside class="fd-properties">
      <nav></nav><div class="fl-scroll"><div class="fl-controls"></div></div>
      <footer class="fl-footer"></footer>
    </aside>
    <div class="fl-message" hidden role="status"></div>
    <dialog class="fd-confirm"><h2>${t('비행체 분석으로 이동할까요?','Continue to Aircraft Analysis?')}</h2>
      <p></p><div class="fl-row">${btn('stay',t('계속 설계','Keep editing'))}${btn('goTest',t('비행체 분석으로 이동','Aircraft Analysis'),'forward','fl-accent')}</div></dialog>`;
    this.host.append(this.root);
    try{
      const [book,module]=await Promise.all([request('catalog',null,opts.signal),import('./design_view.js').catch(()=>null),labStyle(document,opts.signal)]);
      this.book=book;
      if(!this.alive)return;
      const pane=this.query('.fd-orbit');
      try{if(module)this.stage=new module.DesignView(pane);}catch{}
      if(!this.stage)pane.innerHTML='<img class="fl-fallback" alt="">';
      this.root.addEventListener('click',e=>{
        const target=e.target.closest('[data-do]');if(target&&!target.disabled)this.act(target.dataset.do);
      },opts);
      this.root.addEventListener('input',e=>{
        if(e.target.dataset.key)this.changed(e.target,false);
      },opts);
      this.root.addEventListener('change',e=>{
        if(e.target.matches('.fd-library'))void this.choose(e.target.value);
        else this.changed(e.target,true);
      },opts);
      this.root.addEventListener('keydown',e=>{
        if(e.key==='Enter'&&e.target.matches('input:not([type=range])'))e.target.blur();
      },opts);
      this.root.addEventListener('pointerdown',e=>this.pressing=!!e.target.closest('[data-do]'),opts);
      for(const name of ['pointerup','pointercancel'])window.addEventListener(name,()=>this.pressing=false,opts);
      this.installDrag(opts);
      window.addEventListener('beforeunload',e=>{if(this.modified){e.preventDefault();e.returnValue='';}},opts);
      const wanted=wantedDesign(window,'design');
      const match=book.designs.find(r=>r.id===wanted)??book.presets.find(p=>'preset_'+p.id===wanted);
      const row=match??book.presets.find(p=>p.id==='kp2a')??book.presets[0];
      await this.select(row,!!row.revision);
      if(wanted&&!match)this.notify(this.t('선택한 설계를 찾을 수 없어 기본 기체를 열었습니다.','Design unavailable. Opened the default template.'),true);
      return this;
    }catch(error){this.destroy();throw error;}
  }
  async choose(id){
    if(this.busy)return;
    if(this.modified&&!this.window.confirm(this.t('저장하지 않은 변경을 버릴까요?','Discard unsaved changes?'))){this.library();return;}
    this.previewRequest?.abort();this.clearTrial();
    const row=[...this.book.designs,...this.book.presets].find(p=>p.id===id);
    if(row)await this.select(row,!!row.revision);
  }
  async select(item,saved=false){
    this.tab='design';this.preset=saved?null:item.id;this.saved=saved?item:null;
    this.base={...item.design};this.d={...this.base};this.options.speed=this.d.cruise_mps;
    this.inlet={azimuth:0,elevation:0};this.part='body';this.review=null;
    this.undo=[];this.redo=[];this.side=false;
    for(const btn of this.root.querySelectorAll('[data-do^="plane:"]'))btn.setAttribute('aria-pressed',String(btn.dataset.do==='plane:plan'));
    if(this.stage)this.stage.scale=null;
    this.library();this.waiting(this.t('기체 준비 중','Preparing aircraft'));
    try{await this.refresh(true,true);}finally{this.waiting('');}
  }
  library(){
    const {book,t}=this;
    const group=(label,rows)=>rows.length?`<optgroup label="${label}">${rows.map(p=>'<option value="'+p.id+'">'+esc(p.design.name)+(p.revision?' · R'+p.revision:'')+'</option>').join('')}</optgroup>`:'';
    const node=this.query('.fd-library');
    node.innerHTML=group(book.shared?t('개발자 공유 설계','Developer designs'):t('내 설계','My designs'),book.designs)+group(t('기본 기체','Templates'),book.presets);
    node.value=this.saved?.id??this.preset;
  }
  installDrag(opts){
    const svg=this.query('.fd-plan svg');
    let drag;
    svg.addEventListener('pointerdown',e=>{
      const handle=e.target.closest('[data-drag]');
      if(!handle||this.busy||this.review||drag)return;
      svg.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,key:handle.dataset.drag,k:Number(handle.dataset.scale),
        d:{...this.d},g:this.stats.geometry,x:e.clientX,y:e.clientY,screen:svg.getScreenCTM().a};
    },opts);
    svg.addEventListener('pointermove',e=>{
      if(!drag||e.pointerId!==drag.id)return;
      const {d,g,key,k,x,y,screen}=drag;
      const [a,b]=this.book.limits[key],v=dragged(d,g,key,this.side,(e.clientX-x)/screen,(e.clientY-y)/screen,k);
      const value=Number(Math.max(a,Math.min(b,v)).toFixed(3));
      if(value===this.d[key])return;
      if(!drag.moved){this.remember();drag.moved=true;}
      this.d[key]=value;this.changedMesh=true;
      this.draw(this.d,g,k);
      clearTimeout(this.changeTimer);this.changeTimer=setTimeout(()=>this.refresh(true,false),130);
      const field=this.query('#fl-'+key);
      if(field)field.value=value*Number(field.dataset.factor);
    },opts);
    svg.addEventListener('lostpointercapture',()=>{
      const moved=drag?.moved;drag=null;
      if(moved)void this.refresh(true,true);
    },opts);
  }
  clearTrial(){this.preview=null;this.previewStats=null;}
  pose(){}
  top(){
    const {t}=this;
    this.query('.fd-state').textContent=(this.book.shared?t('개발자 공유','Shared'):t('내 설계','Private'))+
      (this.saved?' · R'+this.saved.revision:'')+(this.unsaved?t(' · 저장 전',' · Unsaved'):'');
    for(const k of ['undo','redo'])this.query('[data-do="'+k+'"]').disabled=!this[k].length||!!this.review;
    this.query('[data-do="save"]').disabled=!this.unsaved||!!this.review||!this.book.can_save;
    this.query('[data-do="transfer"]').disabled=!!this.review||!this.book.can_save;
  }
  bottom(){if(this.stats&&!this.preview)this.draw(this.d,this.stats.geometry);this.top();}
  draw(d,g,scale,r=this.previewStats??this.stats){
    const {t}=this;
    this.query('.fd-plan svg').innerHTML=drawing(d,g,t,this.side,!this.busy&&!this.review,scale);
    this.query('.fd-model footer').textContent=d.name+'  ·  '+layoutNames(t)[d.airframe];
    this.query('.fd-facts').innerHTML=[[t('최대 이륙 중량','MTOW'),smart(d.mtow_kg),'kg'],
      [t('모터','Motors'),g.motors.length+' × '+smart(d.motor_kw),'kW'],
      [t('추력 중량비','Thrust / weight'),num(r.thrust_weight,2),''],
      [t('예상 체공','Hover'),num(r.hover_min,1),'min']].map(([name,value,u])=>
        '<div>'+name+'<b>'+value+' <small>'+u+'</small></b></div>').join('');
  }
  panel(reset=false){
    const {t}=this;
    const parts=[['body',t('동체','Body')],...(this.stats.geometry.wing?[['wing',t('날개','Wing')]]:[]),
      ['power',t('추진','Power')],['paint',t('도장','Paint')],['study',t('해석','Analysis')]];
    this.query('.fd-properties nav').innerHTML=choices('part',parts,this.part);
    this.query('.fl-controls').innerHTML=inspection(this);
    this.query('.fl-footer').innerHTML=this.review?
      btn('dismiss',t('돌아가기','Back'))+(canApply(this.review)&&hasProposal(this)?
        btn('accept',t('설계에 반영','Apply design'),'check','fl-accent'):''):
      (this.part==='study'?btn('part:body',t('동체로','Airframe'),'back'):
      btn('part:study',t('해석 · AI 최적화','Analysis · Optimize'),'lab'))+
      (this.saved?btn('duplicate',t('사본 만들기','Make copy'),'branch'):'');
    if(reset)this.query('.fl-scroll').scrollTop=0;
    this.top();
  }
  waiting(label){
    this.busy=!!label;
    this.query('.fd-properties').inert=this.busy;this.query('.fd-bar').inert=this.busy;
    const status=this.query('.fd-state');
    if(label)status.textContent=label;
    else if(this.stats)this.bottom();
  }
  async candidate(d){
    this.previewRequest?.abort();
    const op=this.previewRequest=new AbortController();
    const {signal}=op;
    try{
      const stats=await request('examine',{design:d,options:this.options},signal);
      if(!this.alive||signal.aborted)return;
      this.preview=d;this.previewStats=stats;
      this.draw(d,stats.geometry,this.planScale,stats);
      if(this.stage){
        const model=await request('preview',{design:d},signal);
        await this.stage.load(model,d,stats,()=>this.alive&&!signal.aborted);
      }
    }catch(e){if(this.alive&&!signal.aborted)this.notify(e.message,true);}
  }
  async run(kind){
    const {t}=this;
    this.waiting(t('계산 중','Computing'));
    const dock=this.query('.fl-controls');
    dock.innerHTML='<div class="fd-progress" role="status"><h2>'+
      (kind==='optimize'?'DESAIN · 0.2.0':kind==='avl'?'AVL':t('조합 비교','Trade study'))+
      '</h2><p></p><progress></progress><ol></ol></div>';
    const log=dock.querySelector('ol');
    this.planScale=this.querySelectorScale();
    if(this.stage)this.stage.scale=this.stats.geometry.extent_m;
    this.preview=this.d;
    this.query('.fl-scroll').scrollTop=0;
    try{
      const data=await request(kind,{design:this.d,options:this.options},this.events.signal,kind==='optimize'?e=>{
        if(!this.alive)return;
        const check=e.phase==='verify';
        dock.querySelector('p').textContent=(check?t('AVL 재검증','AVL verification'):t('AI 형상 탐색','AI search'))+
          '   '+e.completed+' / '+e.total;
        dock.querySelector('progress').value=(Number(check)+e.completed/e.total)*.5;
        if(e.design){
          void this.candidate(e.design);
          const row=this.document.createElement('li');
          row.textContent=(check?'AVL ':'PPO ')+e.completed+'   ·   '+num(e.design.span_m,3)+' m   ·   L/D '+num(e.ld,3);
          log.prepend(row);
        }
      }:null);
      if(!this.alive)return;
      if(!data.design)data.design=this.d;
      this.review={kind,data,after:kind!=='avl'};
      await this.candidate(this.review.after?data.design:this.d);
    }catch(e){
      if(this.alive){this.notify(e.message,true);await this.candidate(this.d);this.clearTrial();}
    }finally{
      if(this.alive){this.panel(true);this.waiting('');}
    }
  }
  querySelectorScale(){
    const {d,side}=this;
    return Math.min(376/(side?d.length_m+d.diameter_m:d.span_m+d.diameter_m),
      306/(side?this.stats.geometry.height_m*2+d.diameter_m/2:d.length_m+d.diameter_m));
  }
  async act(action){
    const [key,value]=action.split(':'),{t}=this;
    if(this.busy||!this.d)return;
    if(key==='focusModel'){
      const wide=this.query('.fd-paper').toggleAttribute('data-wide');
      const button=this.query('[data-do="focusModel"]');
      button.title=wide?t('2D와 함께 보기','Show 2D and 3D'):t('3D 크게 보기','Expand 3D view');
      button.setAttribute('aria-label',button.title);
      button.innerHTML=icon(wide?'contract':'expand');
    }else if(key==='plane'){
      this.side=value==='side';
      for(const btn of this.root.querySelectorAll('[data-do^="plane:"]'))btn.setAttribute('aria-pressed',String(btn.dataset.do===action));
      this.draw(this.preview??this.d,this.previewStats?.geometry??this.stats.geometry);
    }else if(key==='reset')this.stage?.controls.reset();
    else if(key==='part'||key==='dismiss'||key==='accept'){
      const next=key==='accept'&&canApply(this.review)?this.review.data.design:null;
      if(key==='part')this.part=value;
      const restore=!!this.review;
      this.previewRequest?.abort();this.review=null;this.clearTrial();
      if(this.stage)this.stage.scale=null;
      if(next)this.apply(next);
      else if(restore)await this.refresh(true,true);
      this.panel(true);this.bottom();
    }else if(key==='compare'){
      this.review.after=value==='after';
      this.panel();
      await this.candidate(this.review.after?this.review.data.design:this.d);
    }else if(key==='duplicate'){
      this.saved=null;this.d.name=this.d.name.slice(0,27)+' 02';this.library();await this.refresh();
    }else if(key==='save'||key==='transfer'){
      if(this.unsaved)await this.save(false);
      if(!this.alive||this.unsaved)return;
      this.library();
      this.query('.fd-confirm p').textContent=this.saved.name+' · R'+this.saved.revision+' '+t('저장 완료','saved');
      this.query('.fd-confirm').showModal();
    }else if(key==='stay')this.query('.fd-confirm').close();
    else if(key==='goTest'&&!this.unsaved)openDesign(this.window,'test',this.saved.id);
    else if(!this.review)await super.act(action);
  }
  destroy(){this.previewRequest?.abort();super.destroy();}
}
