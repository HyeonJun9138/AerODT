// 설계: one aircraft is made in four steps on one page. This file keeps the aircraft (its design, its saved revision, its
// records) and the bar; every step draws itself. Step 1 stands here, the other three are pages of their own:
// model_page.js, control_page.js, check_page.js. KP2A and KP2A-SKID go through the same steps in reference_aircraft.js.
import {FlightLab,labStyle,request} from '../../aircraft_analysis/ui/studio.js';
import {btn,ico,icon,choices,num,smart,escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';
import {inspection} from '../../aircraft_analysis/ui/inspection.js';
import {drawing,dragged} from './drafting.js';
import {STEPS,StepLine,gainsOf,marksOf,nextOf,pressedOnce,sameShape,drawShapes,shapeSheet,stepStyle} from './design_steps.js';
import {askUnder} from '../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {canApply,hasProposal} from '../../aircraft_analysis/ui/design_comparison.js';
import {openDesign,wantedDesign,labId} from '../../../../platform/web/shell/flight_lab_link.js';

const LAST='aerodt.flight-design.last.v1';
export const REFERENCES=Object.freeze([['KP2A','KP2A'],['KP2A-SKID','KP2A-SKID']]);
const isReference=id=>REFERENCES.some(([key])=>key===id);

export class FlightDesigner extends FlightLab{
  static steps=Object.freeze(STEPS.map(step=>step.id));
  constructor(options){
    super(options);
    Object.assign(this,{designRoom:true,tab:'design',step:'shape',studies:[],history:[],pages:{},reference:null,seen:null});
  }

  async start(){
    const {t,document,window}=this,opts={signal:this.events.signal};
    this.host.studioFrame?.scene();
    this.root=document.createElement('section');
    this.root.className='fd-room';this.root.lang=this.lang;
    this.root.innerHTML=`<div class="fl-studio fd-page fd-shape" data-page="shape">
      <main class="fd-paper">
        <section class="fd-plan">
          <header><strong>2D</strong><div class="fd-tools">${ico('undo',t('실행 취소','Undo'),'undo')}${ico('redo',t('다시 실행','Redo'),'redo')}
            ${choices('plane',[['plan',t('평면','Plan')],['side',t('측면','Side')]],'plan')}</div></header>
          <svg viewBox="0 0 480 400" role="img" aria-label="${t('치수 및 배치','Geometry and dimensions')}"></svg>
        </section>
        <section class="fd-model">
          <header><strong>3D</strong><div class="fd-tools">
            ${ico('reset',t('시점 초기화','Reset view'),'cube')}${ico('focusModel',t('3D 크게 보기','Expand 3D view'),'expand')}
          </div></header>
          <div class="fd-orbit"></div>
        </section>
        <div class="fd-facts"></div>
      </main>
      <aside class="fd-properties"><nav></nav><div class="fl-scroll"><div class="fl-controls"></div></div><footer class="fl-footer"></footer></aside>
    </div>${['model','control','check','reference'].map(page=>`<div class="fd-page" data-page="${page}" hidden></div>`).join('')}
    <div class="fl-message" hidden role="status"></div>`;
    this.host.append(this.root);
    this.buildBar(opts);
    try{
      const [book,module]=await Promise.all([request('catalog',null,opts.signal),import('./design_view.js').catch(()=>null),
        labStyle(document,opts.signal),stepStyle(document)]);
      if(!this.alive)return;
      this.book=book;
      const pane=this.query('.fd-orbit');
      try{if(module)this.stage=new module.DesignView(pane);}catch{}
      if(!this.stage)pane.innerHTML='<img class="fl-fallback" alt="">';
      this.listen(opts);
      await this.openFirst(wantedDesign(window,'design')??wantedDesign(window,'test'));
      return this;
    }catch(error){this.destroy();throw error;}
  }
  listen(opts){
    const {root,window}=this;
    root.addEventListener('click',event=>{
      const target=event.target.closest('[data-do]');if(target&&!target.disabled)void this.act(target.dataset.do,target);
    },opts);
    const drawn=event=>event.target.closest('[data-page="shape"]');
    root.addEventListener('input',event=>{if(drawn(event)&&event.target.dataset.key)this.changed(event.target,false);},opts);
    root.addEventListener('change',event=>{if(drawn(event))this.changed(event.target,true);},opts);
    root.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&event.target.matches('input:not([type=range])'))event.target.blur();
    },opts);
    root.addEventListener('pointerdown',event=>this.pressing=!!event.target.closest('[data-do]'),opts);
    for(const name of ['pointerup','pointercancel'])window.addEventListener(name,()=>this.pressing=false,opts);
    this.installDrag(opts);
    window.addEventListener('beforeunload',event=>{if(this.modified){event.preventDefault();event.returnValue='';}},opts);
    // Whoever closes the window has been asked by the browser: what was let go is not saved behind his back.
    window.addEventListener('pagehide',()=>this.closing=true,{...opts,capture:true});
  }

  // ---------------------------------------------------------------------------------------------- the bar
  buildBar(opts){
    const {t,document}=this,frame=this.host.studioFrame;
    this.views=document.createElement('div');this.views.className='fd-views';
    this.views.innerHTML=`<select class="adt-select fd-library" aria-label="${t('기체 선택','Aircraft')}"></select>`;
    this.line=new StepLine(document,this.lang,step=>void this.go(step));
    this.views.append(this.line.node);
    this.actions=document.createElement('div');this.actions.className='fd-actions';
    this.actions.innerHTML=`<span class="fd-state" role="status"></span>
      <button type="button" class="adt-btn fd-save" data-do="save" aria-label="${t('저장','Save')}">${icon('save',16)}<span>${t('저장','Save')}</span></button>
      <button type="button" class="adt-btn fd-next" data-do="next"><span></span><span class="fd-next__short">${t('다음','Next')}</span>${icon('forward',16)}</button>`;
    if(frame?.views){frame.views.append(this.views);frame.tools.append(this.actions);}
    else{
      const own=document.createElement('header');own.className='fd-bar';own.append(this.views,this.actions);
      this.root.dataset.bar='';this.root.prepend(own);
    }
    this.shelf=this.views.querySelector('.fd-library');
    this.shelf.addEventListener('change',()=>void this.choose(this.shelf.value),opts);
    const once=pressedOnce();
    this.actions.addEventListener('click',event=>{
      const target=event.target.closest('[data-do]');if(target&&!target.disabled&&once(event))void this.act(target.dataset.do,target);
    },opts);
  }
  get aircraft(){return this.reference?.id??this.saved?.id??'draft';}
  library(){
    const {book,t,shelf}=this;
    if(!shelf||!book)return;
    const option=(value,name)=>`<option value="${value}">${esc(name)}</option>`;
    const group=(label,rows)=>rows.length?`<optgroup label="${label}">${rows.join('')}</optgroup>`:'';
    // The revision that stands here keeps its name while a newer one is on the shelf.
    const own=this.saved,older=own&&!book.designs.some(m=>m.id===own.id);
    shelf.innerHTML=(older?option(own.id,own.design.name+' R'+own.revision):own||this.reference?'':option('draft',this.d?.name??''))+
      group(t('내 설계','My designs'),book.designs.map(m=>option(m.id,m.design.name+' R'+m.revision)))+
      group(t('기준 기체','Reference aircraft'),REFERENCES.map(([id,name])=>option(id,name)))+option('new',t('새 설계','New design'));
    shelf.value=this.aircraft;
  }
  top(){this.paintBar();}
  paintBar(){
    if(!this.actions||!this.book)return;
    if(this.reference){this.reference.paint();return;}
    if(!this.d)return;
    const {t,saved}=this,held=this.busy||!!this.review,state=this.actions.querySelector('.fd-state');
    // Looked at just now, or by AVL at any time before: the server has its answer for this shape.
    const modelSeen=sameShape(this.seen,this.d)||this.stats?.model?.source==='avl';
    this.marks=marksOf({design:this.d,saved,studies:this.studies,tests:this.history,modelSeen});
    this.line.paint(this.step,this.marks);
    state.textContent=this.word||(this.unsaved?t('저장 전','Not saved'):t('R'+saved.revision+' 저장됨','R'+saved.revision+' saved'));
    // The name of a drawing that has not been saved yet stands in the select as it is typed.
    const draft=this.shelf?.querySelector('option[value="draft"]');
    if(draft&&draft.textContent!==this.d.name)draft.textContent=this.d.name;
    const save=this.actions.querySelector('.fd-save'),next=this.actions.querySelector('.fd-next'),to=nextOf(this.step);
    save.hidden=false;save.disabled=!this.unsaved||held||!this.book.can_save;
    next.querySelector('span').textContent=to[this.lang];
    // One blue button on a screen: on the page while it still has something to do, here once it has not.
    next.classList.toggle('adt-btn--primary',!this.pages[this.step]?.wants);
    const grounded=to.id==='fly'&&this.stats&&!this.stats.ready;
    next.disabled=held||grounded||!this.stats||(to.id==='fly'&&!this.book.can_save);
    next.title=grounded?t('설계 조건 미충족','Design limits not met'):'';
    for(const key of ['undo','redo']){const node=this.query('[data-do="'+key+'"]');if(node)node.disabled=!this[key].length||held;}
  }
  // The bar of a reference aircraft: what it says of itself (reference_aircraft.js), in the same places.
  paintReference({marks,kept,modified}){
    this.marks=marks;this.line.paint(this.step,marks);
    const save=this.actions.querySelector('.fd-save'),next=this.actions.querySelector('.fd-next');
    this.actions.querySelector('.fd-state').textContent=this.word||kept;
    save.disabled=!modified||this.busy;
    next.querySelector('span').textContent=nextOf(this.step)[this.lang];
    next.classList.toggle('adt-btn--primary',!['control','check'].includes(this.step)||marks[this.step]==='done');
    next.disabled=this.busy;next.title='';
  }
  waiting(label){
    this.busy=!!label;this.word=label||'';
    // While an aircraft is being opened or saved no step takes a press meant for the one before.
    for(const part of this.root.querySelectorAll('.fd-properties,.fd-page:not(.fd-shape)'))part.inert=this.busy;
    this.shelf.disabled=this.busy;
    if(!label&&this.stats&&!this.reference)this.bottom();else this.paintBar();
  }

  // ---------------------------------------------------------------------------------------------- which aircraft
  async openFirst(wanted){
    const {book}=this;
    let last=null;
    try{last=this.window.localStorage?.getItem(LAST);}catch{}
    const preset=book.presets.find(p=>'preset_'+p.id===wanted);
    const own=book.designs.find(m=>m.id===wanted)??(preset?null:book.designs.find(m=>m.id===last||m.root===last)??book.designs[0]);
    if(isReference(wanted??last)){await this.openReference(wanted??last);return;}
    const fresh=!own&&!preset;
    await this.select(own??preset??book.presets.find(p=>p.id==='kp2a')??book.presets[0],!!own);
    if(labId(wanted)&&own?.id!==wanted)this.notify(this.t('선택한 설계를 찾을 수 없음','Design not found'),true);
    this.newcomer=fresh;
    void drawShapes(this.window,book.presets,()=>this.alive);
  }
  keepInMind(id){try{this.window.localStorage?.setItem(LAST,id);}catch{}}
  // Another aircraft from the select, from another page or from the sheet of shapes. An open change is asked about first.
  async choose(id,{step=null}={}){
    if(this.busy||id===this.aircraft)return true;
    if(id==='new'){this.library();this.openShapes();return false;}
    if(!await this.mayLeave()){this.library();return false;}
    this.newcomer=false;this.closeShapes();  // whoever has chosen an aircraft is not asked for a shape any more
    if(isReference(id)){await this.openReference(id,step);return true;}
    const preset=this.book.presets.find(p=>'preset_'+p.id===id),own=this.book.designs.find(m=>m.id===id);
    if(!preset&&!own){this.library();return false;}
    this.closeReference();
    await this.select(own??preset,!!own);
    return true;
  }
  question(anchor,asks){return askUnder(this.root,anchor,{...asks,signal:this.events.signal});}
  async mayLeave(){
    if(this.reference)return this.reference.mayLeave();
    if(!this.modified)return true;
    const {t}=this,answer=await this.question(this.shelf,{text:t('저장하지 않은 변경','Unsaved changes'),
      answers:[[t('저장 후 이동','Save and continue'),null,true],[t('저장하지 않고 이동','Continue without saving')],[t('취소','Cancel')]]});
    return answer===1||answer===0&&await this.keep();
  }
  // A name none of the own designs has: KP-2A, KP-2A 02, KP-2A 03.
  freeName(name){
    const taken=new Set(this.book.designs.map(m=>m.design.name)),stem=name.replace(/ \d\d$/,'').slice(0,28);
    let free=name;
    for(let n=2;taken.has(free);n++)free=stem+' '+String(n).padStart(2,'0');
    return free;
  }
  closeShapes(){this.shapes?.remove();this.shapes=null;}
  openShapes(){
    if(this.shapes)return;
    const close=()=>{this.closeShapes();this.shelf.focus({preventScroll:true});};
    this.shapes=shapeSheet(this.document,{presets:this.book.presets,lang:this.lang,onClose:close,onPick:async id=>{
      if(this.busy||!await this.mayLeave()||!this.shapes)return;
      close();this.closeReference();
      const preset=this.book.presets.find(p=>p.id===id);
      await this.select({...preset,design:{...preset.design,name:this.freeName(preset.design.name)}},false);
      await this.show('shape');
    }});
    this.root.append(this.shapes);this.shapes.querySelector('[data-shape]')?.focus({preventScroll:true});
  }
  async select(item,saved=false){
    this.previewRequest?.abort();this.clearTrial();
    // Without an answer of the server the aircraft before stays, with its name and its numbers.
    const before=this.stats&&Object.fromEntries(['preset','saved','base','d','inlet','part','seen','undo','redo','side','history','studies','stats'].map(key=>[key,this[key]]));
    this.preset=saved?null:item.id;this.saved=saved?item:null;
    this.base={...item.design};this.d={...this.base};
    Object.assign(this.options,{speed:this.d.cruise_mps,motor:1,tilt:0,case:'mission'});
    this.inlet={azimuth:0,elevation:0};this.part='body';this.review=null;this.seen=null;
    this.undo=[];this.redo=[];this.side=false;this.history=[];this.studies=[];this.stats=null;
    for(const button of this.root.querySelectorAll('[data-do^="plane:"]'))button.setAttribute('aria-pressed',String(button.dataset.do==='plane:plan'));
    if(this.stage)this.stage.scale=null;
    if(saved)this.keepInMind(item.root??item.id);
    this.library();this.waiting(this.t('기체 준비 중','Preparing aircraft'));
    try{await Promise.all([this.refresh(true,true),this.loadRecords()]);}
    catch(error){
      if(!before||!this.alive)throw error;
      Object.assign(this,before);if(this.saved)this.keepInMind(this.saved.root);this.library();
    }
    finally{if(this.alive)this.waiting('');}
    if(this.alive)await this.present(this.step);
  }
  // The flights and the studies kept with this design, in all its revisions.
  async loadRecords(){
    const id=this.saved?.id,signal=this.events.signal;
    if(!id)return;
    const [history,queue]=await Promise.all([request('designs/'+id+'/tests',null,signal).catch(()=>null),
      request('controllers',null,signal).catch(()=>null)]);
    if(!this.alive||this.saved?.id!==id)return;
    if(history)this.history=history;
    if(queue)this.studies=queue.jobs;
    this.paintBar();
  }

  // ---------------------------------------------------------------------------------------------- the four steps
  // The app opens a step here: from the home, from the side bar, or with an aircraft handed over by another page.
  async openStep(step,{aircraft}={}){
    for(const target of ['design','test'])wantedDesign(this.window,target);
    for(let spent=0;this.busy&&this.alive&&spent<12000;spent+=60)await new Promise(done=>setTimeout(done,60));
    if(!this.alive)return;
    if(aircraft&&aircraft!==this.aircraft){
      const row=this.book.designs.find(m=>m.id===aircraft);
      if(labId(aircraft)&&!row)await this.loadShelf();
      await this.choose(aircraft,{step});
    }
    await this.show(step);
    if(this.newcomer&&step==='shape'){this.newcomer=false;this.openShapes();}
  }
  async go(step){
    if(step===this.step||this.busy)return;
    if(this.reference)return this.reference.go(step);
    if(this.review)await this.act('dismiss');
    if(this.modified&&this.book.can_save&&!await this.keep())return;
    await this.show(step);
  }
  // Another step: the address, the side bar and the title follow it.
  async show(step){
    if(!this.alive)return;
    this.host.studioFrame?.select?.(step);
    await this.present(step);
  }
  async present(step){
    const before=this.pages[this.step]?this.step:'shape';
    this.step=step;
    const seen=this.reference?'reference':step;
    for(const page of this.root.querySelectorAll('[data-page]'))page.hidden=page.dataset.page!==seen;
    if(seen==='shape')this.stage?.resume();else this.stage?.pause();
    for(const [name,page] of Object.entries(this.pages))if(name!==seen)page.hide?.();
    if(this.reference){this.reference.show(step);return;}
    this.paintBar();
    if(step==='shape'){this.panel();this.bottom();return;}
    const page=await this.page(step);
    if(!this.alive||this.step!==step||this.reference)return;
    if(page)page.show();else await this.show(before);  // without the server the step before stays, not an empty page
  }
  async page(step){
    if(this.pages[step])return this.pages[step];
    const host=this.query(`[data-page="${step}"]`);
    host.dataset.waiting='';
    const code=await this.code(step);
    delete host.dataset.waiting;
    if(!code||!this.alive)return null;
    return this.pages[step]??=step==='model'?this.modelPage(code.mount,host):new code[step==='control'?'ControlPage':'CheckPage'](host,this.desk());
  }
  // The program of a step, or nothing and the words for it when the server does not answer.
  async code(step){
    const fetched={model:()=>import('./model_page.js'),control:()=>import('./control_page.js'),check:()=>import('./check_page.js'),
      reference:()=>import('./reference_aircraft.js')};
    try{return await fetched[step]();}
    catch{if(this.alive)this.notify(this.t('서버 연결 확인 필요','Check server connection'),true);return null;}
  }
  modelPage(mount,host){
    let page=null,drawn=null;
    const conditions=()=>({elevation:this.options.elevation,temp:this.options.temp});
    return {
      show:()=>{
        const design={...this.d},now={...design,...conditions()},same=drawn&&Object.keys({...drawn,...now}).every(key=>drawn[key]===now[key]);
        if(page&&same)return;
        drawn=now;
        if(page)page.show(design,conditions());
        else page=mount(host,{design,lang:this.lang,options:conditions(),signal:this.events.signal,
          onState:state=>{if(state.status!=='solving'&&!state.reason?.startsWith('failed')){this.seen={...this.d};this.paintBar();}}});
      },
      destroy:()=>page?.stop(),
    };
  }
  // What a page may see and do of the design. Nothing of the bar or of the other steps.
  desk(){
    const room=this;
    return {
      document:this.document,window:this.window,lang:this.lang,t:this.t,signal:this.events.signal,
      get design(){return room.d;},get saved(){return room.saved;},get stats(){return room.stats;},get book(){return room.book;},
      get options(){return room.options;},get tests(){return room.history;},get studies(){return room.studies;},get marks(){return room.marks;},
      ask:(action,body,signal,progress)=>request(action,body,signal??room.events.signal,progress),
      keep:()=>room.keep(),change:(gains,final)=>room.change(gains,final),air:values=>room.breathe(values),adopt:gains=>room.adopt(gains),
      elsewhere:anchor=>room.savedElsewhere(anchor),
      records:()=>room.loadRecords(),say:(text,error)=>room.notify(text,error),paint:()=>room.paintBar(),
    };
  }
  // Going on saves by itself. False: it could not be saved, the reason stands on the page.
  async keep(){
    if(this.unsaved&&this.book.can_save)await this.save();
    return !this.unsaved;
  }
  async save(){
    let newer=false;
    this.waiting(this.t('저장 중','Saving'));
    try{
      const kept=await request('save',{design:this.d,id:this.saved?.id},this.events.signal);
      this.d={...kept.design};this.base={...kept.design};this.saved=kept;this.preset=null;
      this.book.designs=[kept,...this.book.designs.filter(row=>row.root!==kept.root)];
      this.keepInMind(kept.root??kept.id);this.library();
    }catch(error){newer=error.status===409&&!!this.saved;if(this.alive&&!newer)this.notify(error.message,true);}
    finally{if(this.alive)this.waiting('');}
    if(newer&&this.alive)return this.savedElsewhere();
    if(this.alive&&!this.unsaved){if(this.step==='shape')this.panel();await this.loadRecords();}
  }
  // The wind tunnel or another window has saved this design meanwhile, or deleted it. What stands here does not go over it
  // and is not lost either.
  async savedElsewhere(anchor=this.actions?.querySelector('.fd-save')){
    const {t}=this,{root}=this.saved;
    await this.loadShelf();
    if(!this.alive||this.saved?.root!==root)return;
    const newest=this.book.designs.find(m=>m.root===root);
    // Without a change here there is nothing to save beside it.
    const ways=[...(this.unsaved||!newest?['copy']:[]),...(newest?['open']:[]),'stay'];
    const words={copy:t('새 설계로 저장','Save as new design'),open:t('새 버전 열기','Open that revision'),stay:t('취소','Cancel')};
    const answer=ways[await this.question(anchor,{
      text:newest?t('다른 화면에서 저장된 새 버전','Newer revision from another page'):t('다른 화면에서 삭제된 설계','Design deleted on another page'),
      answers:ways.map((way,i)=>[words[way],null,i===0])})];
    if(!this.alive)return;
    if(answer==='open')await this.select(newest,true);
    if(answer!=='copy')return;
    this.saved=null;this.d={...this.d,name:this.freeName(this.d.name)};
    await this.save();
    if(this.alive&&!this.unsaved)await this.refresh(true,true);
  }
  // One drag of a slider is one step to undo, as in the drawing: `final` is the release, with the value it already has.
  async change(gains,final=true){
    const same=Object.entries(gains).every(([key,value])=>this.d[key]===value),begun=this.editing;
    this.editing=!final&&(begun||!same);
    if(same)return;
    if(!begun)this.remember();
    this.d={...this.d,...gains};
    this.paintBar();await this.refresh(false,false);
  }
  // Another height or temperature of the air: the numbers of the bar and of every step follow.
  async breathe(values){
    Object.assign(this.options,values);this.paintBar();await this.refresh(false,false);
  }
  async adopt(gains){
    this.remember();this.d={...this.d,...gainsOf(gains)};
    await this.save();
    if(this.alive&&!this.unsaved)await this.refresh(false,false);
    return !this.unsaved;
  }

  // ---------------------------------------------------------------------------------------------- step 1
  installDrag(opts){
    const svg=this.query('.fd-plan>svg');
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
  bottom(){
    if(this.stats&&!this.preview)this.draw(this.d,this.stats.geometry);
    this.paintBar();
  }
  draw(d,g,scale,r=this.previewStats??this.stats){
    const {t}=this;
    this.query('.fd-plan>svg').innerHTML=drawing(d,g,t,this.side,!this.busy&&!this.review,scale);
    this.query('.fd-facts').innerHTML=[[t('최대 이륙 중량','MTOW'),smart(d.mtow_kg),'kg'],
      [t('모터','Motors'),g.motors.length+' × '+smart(d.motor_kw),'kW'],
      [t('추력 중량비','Thrust / weight'),num(r.thrust_weight,2),''],
      [t('호버 시간','Hover time'),num(r.hover_min,1),t('분','min')]].map(([name,value,u])=>
        '<div>'+name+'<b>'+value+' <small>'+u+'</small></b></div>').join('');
  }
  panel(reset=false){
    const {t}=this;
    if(!this.stats||this.reference)return;
    const parts=[['body',t('동체','Body')],...(this.stats.geometry.wing?[['wing',t('날개','Wing')]]:[]),
      ['power',t('추진','Power')],['paint',t('도장','Paint')],['study',t('최적화','Optimize')]];
    this.query('.fd-properties nav').innerHTML=`<div class="adt-seg" role="group" aria-label="${t('설계 항목','Design items')}">${parts.map(([key,name])=>
      `<button type="button" data-do="part:${key}" aria-pressed="${key===this.part}">${name}</button>`).join('')}</div>`;
    this.query('.fl-controls').innerHTML=inspection(this);
    const proposed=this.review&&canApply(this.review)&&hasProposal(this),footer=this.query('.fl-footer');
    footer.innerHTML=this.review?btn('dismiss',t('돌아가기','Back'),'back')+(proposed?btn('accept',t('설계에 반영','Use this design'),'check','fl-accent'):''):
      this.saved?btn('duplicate',t('사본 만들기','Make copy'),'branch')+btn('discard',t('설계 삭제','Delete design'),'trash'):'';
    footer.hidden=!footer.innerHTML;
    if(reset)this.query('.fl-scroll').scrollTop=0;
    this.paintBar();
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
    this.waiting(kind==='optimize'?t('AI 최적화 중','Optimizing'):t('조합 비교 중','Comparing'));
    const dock=this.query('.fl-controls');
    dock.innerHTML='<div class="fd-progress" role="status"><h2>'+(kind==='optimize'?t('AI 최적화','AI optimization'):t('조합 비교','Trade study'))+
      '</h2><p></p><progress></progress><ol></ol></div>';
    const log=dock.querySelector('ol');
    this.planScale=this.scaleNow();
    if(this.stage)this.stage.scale=this.stats.geometry.extent_m;
    this.preview=this.d;
    this.query('.fl-scroll').scrollTop=0;
    try{
      const data=await request(kind,{design:this.d,options:this.options},this.events.signal,kind==='optimize'?e=>{
        if(!this.alive)return;
        const check=e.phase==='verify';
        dock.querySelector('p').textContent=(check?t('AVL 재검증','AVL verification'):t('형상 탐색','Shape search'))+' '+e.completed+' / '+e.total;
        dock.querySelector('progress').value=(Number(check)+e.completed/e.total)*.5;
        if(e.design){
          void this.candidate(e.design);
          const row=this.document.createElement('li');
          row.innerHTML=`<span>${check?t('검증','Check'):t('후보','Candidate')} ${e.completed}</span><span>${num(e.design.span_m,2)} m</span><span>L/D ${num(e.ld,2)}</span>`;
          log.prepend(row);
        }
      }:null);
      if(!this.alive)return;
      if(!data.design)data.design=this.d;
      this.review={kind,data,after:true};
      await this.candidate(data.design);
    }catch(e){
      if(this.alive){this.notify(e.message,true);await this.candidate(this.d);this.clearTrial();}
    }finally{
      if(this.alive){this.waiting('');this.panel(true);}
    }
  }
  scaleNow(){
    const {d,side}=this;
    return Math.min(376/(side?d.length_m+d.diameter_m:d.span_m+d.diameter_m),
      306/(side?this.stats.geometry.height_m*2+d.diameter_m/2:d.length_m+d.diameter_m));
  }
  async act(action,button=null){
    const [key,value]=action.split(':'),{t}=this;
    if(this.reference){if(key==='next')await this.reference.next();else if(key==='save')await this.reference.save();return;}
    if(this.busy||!this.d)return;
    if(key==='next'){
      const to=nextOf(this.step);
      if(this.unsaved&&this.book.can_save&&!await this.keep())return;
      if(to.id==='fly')openDesign(this.window,'drone',this.saved.id);
      else await this.show(to.id);
    }else if(key==='save'){
      if(this.unsaved)await this.save();
    }else if(key==='focusModel'){
      const wide=this.query('.fd-paper').toggleAttribute('data-wide');
      button.title=wide?t('2D와 함께 보기','Show 2D and 3D'):t('3D 크게 보기','Expand 3D view');
      button.setAttribute('aria-label',button.title);
      button.innerHTML=icon(wide?'contract':'expand');
    }else if(key==='plane'){
      this.side=value==='side';
      for(const node of this.root.querySelectorAll('[data-do^="plane:"]'))node.setAttribute('aria-pressed',String(node.dataset.do===action));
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
      if(!await this.keep())return;
      this.saved=null;this.history=[];this.studies=[];this.d={...this.d,name:this.freeName(this.d.name)};
      this.library();await this.refresh(true,true);
    }else if(key==='discard'){
      await this.question(button,{text:t(this.saved.design.name+' 설계 삭제','Delete '+this.saved.design.name),
        answers:[[t('삭제','Delete'),()=>void this.discard(this.saved.id),true],[t('취소','Cancel')]]});
    }else if(!this.review)await super.act(action);
  }
  async discard(id){
    const {root}=this.saved;
    try{
      try{await request('archive',{id},this.events.signal);}
      catch(error){
        if(error.status!==409)throw error;
        await this.loadShelf();  // changed in another window; deleted there already is what was asked for
        if(this.book.designs.some(m=>m.root===root)){await this.savedElsewhere(this.query('[data-do="discard"]'));return;}
      }
      this.book.designs=this.book.designs.filter(m=>m.root!==root);
      const next=this.book.designs[0];
      await this.select(next??this.book.presets.find(p=>p.id==='kp2a')??this.book.presets[0],!!next);
      if(!next)this.openShapes();
    }catch(error){if(this.alive)this.notify(error.message,true);}
  }

  // ---------------------------------------------------------------------------------------------- KP2A and KP2A-SKID
  async openReference(id,step=null){
    const code=await this.code('reference');
    if(!this.alive)return;
    if(!code){
      this.library();
      if(!this.d)await this.select(this.book.presets.find(p=>p.id==='kp2a')??this.book.presets[0]);
      return;
    }
    this.saved=null;this.d=null;this.stats=null;this.review=null;this.history=[];this.studies=[];
    this.keepInMind(id);
    this.reference??=new code.ReferenceAircraft(this.query('[data-page="reference"]'),this);
    this.waiting(this.t('기체 준비 중','Preparing aircraft'));
    try{const opened=this.reference.open(id);await this.present(step??this.step);await opened;}
    catch(error){if(this.alive)this.notify(error.message,true);}
    finally{if(this.alive)this.waiting('');}
    if(!this.alive||!this.reference)return;
    this.library();await this.show(step??this.step);
  }
  closeReference(){
    if(!this.reference)return;
    this.reference.destroy();this.reference=null;this.query('[data-page="reference"]').replaceChildren();
  }
  get unsaved(){return !!this.d&&super.unsaved;}
  get modified(){return this.reference?this.reference.modified:!!this.d&&super.modified;}

  // ---------------------------------------------------------------------------------------------- leaving and coming back
  deactivate(){
    this.suspended=true;this.stage?.pause();
    for(const page of Object.values(this.pages))page.hide?.();
    this.reference?.deactivate();
  }
  activate(){
    this.suspended=false;
    if(this.reference){this.reference.activate();return;}
    if(this.step==='shape')this.stage?.resume();else this.pages[this.step]?.show();
    void this.loadShelf().then(async()=>{
      if(!this.alive)return;
      this.library();this.paintBar();
      // Saved in the wind tunnel or in another window meanwhile: the newest revision stands here, or the page asks.
      const newest=this.saved&&this.book.designs.find(m=>m.root===this.saved.root);
      if(!newest||newest.id===this.saved.id||this.busy||this.suspended)return;
      await (this.unsaved?this.savedElsewhere():this.select(newest,true));
    });
    void this.loadRecords();
  }
  destroy(){
    // A phone keeps one page at a time: what was drawn there is saved as the page goes, not lost.
    if(this.alive&&!this.closing&&!this.reference&&this.d&&this.modified&&this.book?.can_save)
      void fetch('/api/v1/flight-lab/save',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({design:this.d,id:this.saved?.id})}).catch(()=>{});
    if(this.alive&&!this.closing)this.reference?.stow();
    this.previewRequest?.abort();
    for(const page of Object.values(this.pages))page.destroy?.();
    this.reference?.destroy();this.reference=null;
    this.views?.remove();this.actions?.remove();
    super.destroy();
  }
}
