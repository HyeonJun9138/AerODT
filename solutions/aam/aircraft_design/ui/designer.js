// 기체 설계: one aircraft is made in four steps on one page. This file keeps the aircraft (its design, its saved revision, its
// records), saves it by itself, and dresses the page: one stage, one panel, one strip and one floating choice, whose content
// every step gives (step_page.js): shape_page.js, model_page.js, control_page.js, check_page.js. KP-2A and KP-2A 스키드 stand
// in the same steps: their shape is drawn from the shelf, the rest is reference_aircraft.js. The first change of their shape
// makes an own design of them.
import {request,labStyle} from '../../aircraft_analysis/ui/studio.js';
import {num} from '../../aircraft_analysis/ui/instruments.js';
import {canApply} from '../../aircraft_analysis/ui/design_comparison.js';
import {STEPS,gainsOf,marksOf,sameShape,same,drawShapes,stepStyle,fill} from './design_steps.js';
import {ShapePage} from './shape_page.js';
import {openAircraft,askName,sureToDelete,saveFile,pickFile,readDesign} from './aircraft_menu.js';
import {PHONE,bottomStrip,openMenu,segmented,sidePanel} from '../../../../platform/web/design_system/parts.js';
import {PageBar} from '../../../../platform/web/shell/page_bar.js';
import {moreRows} from '../../../../platform/web/shell/stage_tools.js';
import {openDesign,wantedDesign,labId} from '../../../../platform/web/shell/flight_lab_link.js';

const LAST='aerodt.flight-design.last.v1',SAVE_AFTER=1600;
export const REFERENCES=Object.freeze([['KP2A','KP-2A'],['KP2A-SKID','KP-2A 스키드']]);
const PRESETS={KP2A:'kp2a','KP2A-SKID':'kp2a_skid'},EXTERIOR={KP2A:'wheels','KP2A-SKID':'skid'},SHELF='kp2a';
const isReference=id=>REFERENCES.some(([key])=>key===id);
// What of a design is seen: a change of anything else needs no new model of the aircraft.
const SEEN=new Set(['accent','skin','airframe','shell','body_style','blade_set','seats','length_m','width_m','span_m','area_m2',
  'diameter_m','cg_pct','wing_pct','wing_height','dihedral_deg','incidence_deg','sweep_deg','fin_ratio','tail_ratio']);

export class FlightDesigner{
  static steps=Object.freeze(STEPS.map(step=>step.id));
  constructor({document,window,host,language}){
    Object.assign(this,{document,window,host,lang:language==='en'?'en':'ko',alive:true,step:'shape',studies:[],history:[],pages:{},undo:[],redo:[],
      reference:null,twin:null,seen:null,generation:0,options:{elevation:0,temp:15,alpha:4,case:'mission',wind:0,height:20,motor:1,tilt:0,goal:'range'}});
    this.t=(ko,en)=>this.lang==='en'?en:ko;
    this.events=new AbortController();
  }
  query(css){return this.root.querySelector(css);}
  get references(){return REFERENCES.map(([id])=>({id,preset:PRESETS[id],name:this.referenceName(id)}));}
  referenceName(id){return id==='KP2A'?'KP-2A':this.t('KP-2A 스키드','KP-2A Skid');}
  // KP-2A and KP-2A SKID of the shelf carry one name everywhere.
  nameOf(design){return /^KP-?2A SKID$/i.test(design.name)?this.referenceName('KP2A-SKID'):design.name;}

  async start(){
    const {t,document,window}=this,opts={signal:this.events.signal},frame=this.host.studioFrame;
    frame?.scene?.();
    this.root=document.createElement('section');
    this.root.className='fd-room adt-stage';this.root.lang=this.lang;
    this.root.innerHTML=`<div class="fd-page fd-shape" data-page="shape"><div class="fd-orbit" data-view="3d"></div></div>${['model','control','check','reference'].map(page=>
      `<div class="fd-page" data-page="${page}" hidden></div>`).join('')}<div class="fd-message" hidden role="status"></div>`;
    this.host.append(this.root);
    this.phone=!!window.matchMedia?.(PHONE)?.matches;
    this.panel=sidePanel(document,this.root,{id:'fd-panel',title:t('형상','Shape'),tabs:[{id:'body',label:t('동체','Body')}],open:!this.phone,
      onTab:id=>this.face?.turn(id),onToggle:()=>{this.paintBar();this.twin?.resized?.();}});
    this.strip=bottomStrip(document,this.root,{label:t('결과','Results')});
    this.choice=segmented(document,{onChange:id=>this.face.choice.onChange(id)});
    this.choice.root.classList.add('adt-seg--float');this.root.append(this.choice.root);
    this.buildBar(frame);
    this.pages.shape=new ShapePage(this.query('[data-page="shape"]'),this.desk());
    this.busy=true;this.dress();
    try{
      const [book,module]=await Promise.all([request('catalog',null,opts.signal),import('./design_view.js').catch(()=>null),
        labStyle(document,opts.signal),stepStyle(document)]);
      if(!this.alive)return;
      this.book=book;
      const pane=this.query('.fd-orbit');
      try{if(module)this.stage=new module.DesignView(pane);}catch(error){console.warn('3D:',error.message);}
      if(!this.stage)pane.innerHTML='<img class="fd-portrait" alt="">';
      this.listen(opts);
      await this.openFirst(wantedDesign(window,'design')??wantedDesign(window,'test'));
      return this;
    }catch(error){this.destroy();throw error;}
  }
  listen(opts){
    const {window}=this;
    window.addEventListener('keydown',event=>{
      if(!(event.ctrlKey||event.metaKey)||event.altKey||this.suspended||this.host.hidden||this.document.querySelector('dialog[open]'))return;
      const key=event.key.toLowerCase(),back=key==='z'&&!event.shiftKey,forth=key==='y'||key==='z'&&event.shiftKey;
      if(!back&&!forth||event.target.matches?.('input:not([type=range]):not([type=color]),textarea,[contenteditable]'))return;
      event.preventDefault();void this.wind(back?'undo':'redo');
    },opts);
    // Whoever closes the window has nothing to lose: what was drawn last goes to the server on the way out.
    window.addEventListener('pagehide',()=>this.parting(),{...opts,capture:true});
  }

  // ---------------------------------------------------------------------------------------------- the frame
  buildBar(frame){
    const {t,document}=this;
    this.bar=frame?.bar??null;
    if(!this.bar){
      const own=document.createElement('header'),views=document.createElement('div'),tools=document.createElement('div');
      own.className='fd-bar';own.append(views,tools);this.root.before(own);this.ownBar=own;
      this.bar=new PageBar({document,views,tools});
    }
    frame?.title?.(t('기체','Aircraft'));
    this.menuRows=()=>moreRows({document,say:t,rows:[
      ...(this.narrow?this.winding().map(({value,id,...row})=>row):[]),
      ...(this.step==='shape'?[{icon:'focus',label:t('전체 보기','Show all'),press:()=>this.stage?.reset()}]:[]),
      {icon:'camera',label:t('Cinema에서 촬영','Film in Cinema'),press:()=>void this.film()}]});
    this.bar.set({menu:this.menuRows});
  }
  // What the step in sight gives goes into the panel, the strip, the floating choice and the bar. Only what is another
  // one is exchanged, so this may be asked as often as anything changes.
  dress(){
    const face=this.face;
    if(!face||!this.alive)return;
    const {panel,strip,choice}=this;
    panel.title(face.title);
    const tabs=face.tabs,tabText=JSON.stringify(tabs);
    panel.tabs.root.parentElement.hidden=!tabs;
    if(tabs&&this.tabText!==tabText){this.tabText=tabText;panel.tabs.fill(tabs);}
    if(tabs)panel.tabs.set(face.tab);
    if(panel.body.firstChild!==face.body){panel.body.replaceChildren(face.body);panel.body.scrollTop=0;}
    fill(panel.actions,face.tools);fill(panel.foot,face.foot);fill(strip.root,face.strip);
    strip.root.hidden=!face.strip.some(Boolean);
    this.root.toggleAttribute('data-strip',!strip.root.hidden);
    const pick=face.choice,pickText=pick&&JSON.stringify(pick.items);
    choice.root.hidden=!pick;this.root.toggleAttribute('data-choice',!!pick);
    if(pick&&this.pickText!==pickText){this.pickText=pickText;choice.root.setAttribute('aria-label',pick.label);choice.fill(pick.items);}
    if(pick&&choice.value!==pick.value)choice.set(pick.value);
    panel.root.inert=!!this.busy&&!this.searching;
  }
  get face(){return this.reference&&this.step!=='shape'?this.twin?.page(this.step)??null:this.pages[this.step]??null;}
  // After a flight of a test had the bar for itself.
  redress(){
    const frame=this.host.studioFrame;
    frame?.back?.();frame?.title?.(this.t('기체','Aircraft'));frame?.select?.(this.step);
    this.pickText=this.tabText=this.named=null;this.bar.set({menu:this.menuRows});this.paintBar();
  }
  // Until its gains and its flights belong to the aircraft as it is, the blue button is the calculation that is missing.
  next(){
    const {t}=this,ready=this.reference||this.d&&this.stats?.ready!==false&&this.book?.can_save;
    if(!ready)return null;
    const marks=this.reference?{control:this.owed.control?'again':'done',check:this.owed.check?'again':'done'}:this.marks;
    const begin=async step=>{await this.go(step);if(this.step===step)this.face?.primary?.press?.();};
    if(marks?.control!=='done')return {label:t('제어기 조정','Tune controller'),short:t('조정','Tune'),icon:'tune',disabled:!!this.busy,press:()=>void begin('control')};
    if(marks?.check!=='done')return {label:t('시험 시작','Start test'),short:t('시작','Start'),icon:'start',disabled:!!this.busy,press:()=>void begin('check')};
    return null;
  }
  // On a phone both wait in ⋯: the bar keeps the aircraft and the step.
  get narrow(){return !!this.window.matchMedia?.(PHONE)?.matches;}
  winding(){
    const {t}=this,past=this.reference&&this.step!=='shape'?this.twin?.past:{undo:this.undo.length>0,redo:this.redo.length>0},off=!!this.busy||!!this.review;
    return [{id:'undo',icon:'undo',label:t('되돌리기','Undo'),value:'Ctrl Z',disabled:off||!past?.undo,press:()=>void this.wind('undo')},
      {id:'redo',icon:'redo',label:t('다시 하기','Redo'),value:'Ctrl Y',disabled:off||!past?.redo,press:()=>void this.wind('redo')}];
  }
  // The word beside a step whose result is of an earlier aircraft.
  markSteps(){
    const {owed,t}=this,box=this.bar.viewBox;
    for(const node of box?.querySelectorAll?.('[data-id]')??[]){
      const late=!!owed[node.dataset.id],word=node.querySelector('.fd-late');
      if(late&&!word)node.append(Object.assign(this.document.createElement('em'),{className:'fd-late',textContent:t('다시 필요','Needed again')}));
      else if(!late)word?.remove();
    }
  }
  // The calculations a step still owes after the last change of the shape, the model or the gains.
  get owed(){
    if(this.reference)return this.twin?.owed??{};
    return {control:this.marks?.control==='again',check:this.marks?.check==='again'||this.marks?.control==='again'};
  }
  paintBar(){
    if(!this.bar||!this.alive||this.flying)return;
    const {t,face}=this;
    if(this.d)this.marks=this.markNow();
    this.dress();
    const steps=STEPS.map(step=>({id:step.id,label:this.narrow&&step.brief?t(...step.brief):step[this.lang]}));
    const flight={label:t('이 기체로 비행','Fly this aircraft'),short:t('비행','Fly'),icon:'plane',press:()=>void this.fly(),busy:!!this.leaving,
      disabled:!!this.whyNotFly(),reason:this.whyNotFly()};
    // While a search or its result is open, or a limit is broken, no step is the next one.
    const held=!!(this.review||this.searching)||!this.reference&&this.stats?.ready===false,next=held?null:face?.primary??this.next();
    // Its button is built anew only for another name: an open menu hangs on it.
    const named=!this.d?'':this.reference?[this.referenceName(this.reference),this.twin?.name].filter(Boolean).join(', '):this.nameOf(this.d);
    if(this.named!==named){
      this.named=named;
      this.bar.set({doc:named?{label:named,title:t('기체 선택','Choose aircraft'),open:anchor=>openAircraft(this,anchor)}:null});
    }
    this.bar.set({
      views:{kind:'steps',label:t('설계 단계','Design steps'),items:steps,value:this.step,onChange:id=>{void this.go(id);return false;}},
      state:this.stateHere(),
      tools:[...(this.narrow?[]:this.winding()),{id:'panel',icon:'panel',text:true,label:face?.title||t('패널','Panel'),pressed:this.panel.isOpen,press:()=>this.panel.toggle()}],
      // The flight keeps its place at the end of the bar: blue when it is the next step, quiet before that.
      second:next||held?flight:null,primary:held?null:next??flight,
    });
    this.markSteps();
  }
  // On a phone only what is not in order: the name of the aircraft needs the room.
  stateHere(){const state=this.stateNow();return this.narrow&&state?.tone==='ok'?null:state;}
  stateNow(){
    const {t}=this;
    if(this.word)return {text:this.word,tone:'info'};
    if(this.failed)return {text:t('저장 실패','Not saved'),tone:'danger'};
    if(this.saving||this.saver)return {text:t('저장 중','Saving'),tone:'info'};
    if(this.reference)return this.step==='shape'?null:this.twin?.kept??null;
    return this.saved&&!this.unsaved?{text:t('저장됨','Saved'),tone:'ok'}:null;
  }
  // While an aircraft is being opened no step takes a press meant for the one before.
  waiting(label){this.busy=!!label;this.word=label||'';this.paintBar();}
  notify(message,error=false){
    const node=this.query('.fd-message');
    clearTimeout(this.toast);node.hidden=false;node.dataset.tone=error?'danger':'info';node.textContent=message;
    this.toast=setTimeout(()=>node.hidden=true,error?6500:2900);
  }

  // ---------------------------------------------------------------------------------------------- which aircraft
  get aircraft(){return this.reference??this.saved?.id??'draft';}
  get stand(){return this.reference??this.saved?.root??this.preset??'draft';}
  async openFirst(wanted){
    const {book}=this;
    let last=null;
    try{last=this.window.localStorage?.getItem(LAST);}catch{}
    const preset=book.presets.find(p=>'preset_'+p.id===wanted);
    const own=book.designs.find(m=>m.id===wanted)??(preset||isReference(wanted)?null:book.designs.find(m=>m.id===last||m.root===last));
    if(own||preset&&!Object.values(PRESETS).includes(preset.id))await this.select(own??preset,!!own);
    else await this.openReference(isReference(wanted)?wanted:preset?Object.keys(PRESETS).find(id=>PRESETS[id]===preset.id):isReference(last)?last:'KP2A');
    if(labId(wanted)&&own?.id!==wanted)this.notify(this.t('설계 없음, KP-2A 표시','Design not found, showing KP-2A'),true);
    void drawShapes(this.window,book.presets,()=>this.alive);
  }
  keepInMind(id){try{this.window.localStorage?.setItem(LAST,id);}catch{}}
  // Another aircraft from the list or from another page. What stands here is kept first.
  async choose(id,{step=null}={}){
    if(this.busy||id===this.aircraft)return true;
    if(!await this.settle())return false;
    if(isReference(id)){await this.openReference(id);if(step)await this.show(step);return true;}
    const preset=this.book.presets.find(p=>'preset_'+p.id===id),own=this.book.designs.find(m=>m.id===id);
    if(!preset&&!own)return false;
    await this.select(own??preset,!!own);
    return true;
  }
  // Nothing is lost by going on: the design is saved, the set-up of KP-2A kept. False: the server did not take it.
  async settle(){
    await this.twin?.keep?.();
    if(this.reference||!this.saver&&!this.saving&&!(this.saved&&this.unsaved))return true;
    return await this.keep();
  }
  // A name none of the own designs has: KP-2A 02, KP-2A 03. The reference aircraft keep theirs for themselves.
  freeName(name){
    const taken=new Set([...this.book.designs.map(m=>m.design.name),'KP-2A','KP2A','KP-2A SKID','KP-2A 스키드','KP-2A Skid']),stem=name.replace(/ \d\d$/,'').slice(0,28);
    let free=name;
    for(let n=2;taken.has(free);n++)free=stem+' '+String(n).padStart(2,'0');
    return free;
  }
  // A new design from a starting shape. It stands on the shelf from its first moment.
  async begin(id){
    if(this.busy||!await this.settle())return;
    const preset=this.book.presets.find(p=>p.id===id);
    await this.select({...preset,design:{...preset.design,name:this.freeName(this.nameOf(preset.design))}},false);
    await this.show('shape');
    void this.save();
  }
  async openReference(id){
    this.keepInMind(id);
    const preset=this.book.presets.find(p=>p.id===PRESETS[id])??this.book.presets.find(p=>p.id==='kp2a')??this.book.presets[0];
    this.twin?.wear(id,EXTERIOR[id]);
    await this.select(preset,false,id);
  }
  async select(item,saved=false,reference=null){
    this.halt();
    // Without an answer of the server the aircraft before stays, with its name and its numbers.
    const before=this.stats&&Object.fromEntries(['reference','preset','saved','base','d','seen','undo','redo','history','studies','stats'].map(key=>[key,this[key]]));
    this.reference=reference;this.preset=saved?null:item.id;this.saved=saved?item:null;
    this.base={...item.design};this.d={...this.base};
    Object.assign(this.options,{speed:this.d.cruise_mps,motor:1,tilt:0,case:'mission'});
    this.review=null;this.shown=null;this.seen=null;this.failed=false;
    this.undo=[];this.redo=[];this.history=[];this.studies=[];this.stats=null;
    this.pages.shape.renew();
    if(this.stage)this.stage.scale=null;
    if(saved)this.keepInMind(item.root??item.id);
    this.waiting(this.t('기체 준비 중','Preparing aircraft'));
    try{await Promise.all([this.refresh(true),this.loadRecords()]);if(this.alive&&!this.stats)throw Error();}
    catch(error){
      if(!before||!this.alive)throw error.message?error:Error(this.t('서버 연결 확인 필요','Check server connection'));
      Object.assign(this,before);
      if(this.reference||this.saved)this.keepInMind(this.reference??this.saved.root);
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
  markNow(){
    // Looked at just now, or by the lattice at any time before: the server has its answer for this shape.
    const modelSeen=sameShape(this.seen,this.d)||this.stats?.model?.source==='avl';
    return marksOf({design:this.d,saved:this.saved,studies:this.studies,tests:this.history,modelSeen});
  }

  // ---------------------------------------------------------------------------------------------- the aircraft as a file
  fileRows(anchor=null){
    const {t}=this,rows=[],kept=!this.book.can_save;
    const no=kept?{disabled:true,reason:t('저장 권한 없음','Saving not allowed')}:{};
    rows.push({icon:'copy',label:t('복제','Duplicate'),...no,press:()=>void this.copyAircraft()});
    if(!this.reference)rows.push({icon:'edit',label:t('이름 바꾸기','Rename'),...no,press:()=>void this.rename()});
    rows.push('rule',{icon:'upload',label:t('가져오기','Import'),...no,press:()=>void this.bringIn()},
      {icon:'download',label:t('내보내기','Export'),press:()=>void this.takeOut(anchor)});
    if(this.twin&&this.reference)rows.push(...this.twin.fileRows());
    if(!this.reference)rows.push('rule',{icon:'trash',label:t('삭제','Delete'),danger:true,...no,press:()=>void this.remove()});
    return rows;
  }
  async copyAircraft(){
    if(this.busy||!await this.settle())return;
    const name=this.freeName(this.nameOf(this.d)),from=this.reference;
    this.reference=null;this.saved=null;this.preset=null;this.history=[];this.studies=[];this.undo=[];this.redo=[];this.d={...this.d,name};
    this.pages.shape.renew();
    if(from&&this.step!=='shape')await this.show(this.step);else this.pages.shape.paint();
    if(await this.save())this.notify(name+this.t(' 저장됨',' saved'));
    this.paintBar();
  }
  async rename(){
    const {t}=this,taken=name=>this.book.designs.some(m=>m.root!==this.saved?.root&&m.design.name===name)||REFERENCES.some(([,ko])=>ko===name);
    const name=await askName(this.document,t,{title:t('이름 바꾸기','Rename'),value:this.d.name,action:t('바꾸기','Rename'),taken});
    if(!name||!this.alive||name===this.d.name)return;
    this.remember();this.d={...this.d,name};this.touched();void this.save();
  }
  async bringIn(){
    const file=await pickFile(this.document);
    if(!file||!this.alive)return;
    const {t}=this,text=await file.text(),design=readDesign(text);
    if(design){
      if(!await this.settle())return;
      try{await request('examine',{design,options:{}},this.events.signal);}
      catch(error){this.notify(t('읽을 수 없는 기체 파일','Aircraft file not readable'),true);return;}
      await this.select({id:null,design:{...design,name:this.freeName(design.name||t('가져온 기체','Imported'))}},false);
      await this.show('shape');void this.save();return;
    }
    // Everything else belongs to KP-2A: its set-up, its aerodynamic table, a component, a controller.
    if(!this.reference){if(!await this.settle())return;await this.openReference('KP2A');}
    const twin=await this.wake();
    try{if(twin&&!await twin.bringIn(file,text))this.notify(t('읽을 수 없는 파일','File not readable'),true);}
    catch(error){if(this.alive)this.notify(error.message,true);}
  }
  takeOut(anchor=null){
    const name=this.reference?this.referenceName(this.reference):this.d.name,write=()=>saveFile(this.document,name.replace(/[\\/:*?"<>|]/g,'_')+'.json',JSON.stringify({format:'aerodt-aircraft-design',version:1,design:{...this.d,name}},null,2));
    const rows=this.reference&&anchor&&this.twin?.exportRows({icon:'download',label:this.t('형상','Shape'),press:write});
    if(rows?.length>1)openMenu(anchor,rows,{label:this.t('내보내기','Export')});else write();
  }
  async remove(){
    const {saved,t}=this,name=this.d.name;
    if(!await sureToDelete(this,name)||!this.alive)return;
    clearTimeout(this.saver);this.saver=null;await this.saving?.catch(()=>{});
    try{
      if(saved)await request('archive',{id:this.saved.id},this.events.signal).catch(async error=>{
        if(error.status!==409)throw error;
        await this.loadShelf();  // changed in another window: its newest revision is what goes; deleted there already is what was asked for
        const newest=this.book.designs.find(m=>m.root===saved.root);
        if(newest)await request('archive',{id:newest.id},this.events.signal);
      });
      this.book.designs=this.book.designs.filter(m=>m.root!==saved?.root);
      const next=this.book.designs[0];
      if(next)await this.select(next,true);else await this.openReference('KP2A');
      this.notify(name+t(' 삭제됨',' deleted'));
    }catch(error){if(this.alive)this.notify(error.message,true);}
  }
  async loadShelf(){
    try{this.book.designs=await request('designs',null,this.events.signal);}
    catch(error){if(this.alive&&error.name!=='AbortError')this.notify(error.message,true);}
  }
  // Why the aircraft in sight cannot be flown now, or nothing.
  whyNotFly(){
    const {t,stats}=this;
    if(this.searching)return t('형상 최적화 중','Optimising the shape');
    if(this.review)return t('최적화 결과 선택 뒤','After choosing a result');
    if(this.busy||!this.reference&&!stats)return t('기체 준비 중','Preparing the aircraft');
    if(this.reference)return null;
    if(stats.ready===false)return t('설계 조건 미충족','Design limits not met');
    return this.book?.can_save?null:t('저장 권한 없음','Saving not allowed');
  }
  // The aircraft as it stands goes to the studio of Cinema.
  async film(){
    if(this.reference)await this.twin?.keep?.();else if(!await this.keep())return;
    const [{showInCinema},{go}]=await Promise.all([import('../../../cinema/studio/ui/open_model.js'),import('../../../../platform/web/shell/route.js')]);
    if(this.alive)showInCinema(this.window,this.reference?PRESETS[this.reference]:this.saved.id,go);
  }
  async fly(){
    if(this.leaving)return;
    if(this.reference){await this.twin?.keep?.();openDesign(this.window,'drone',SHELF,EXTERIOR[this.reference]);return;}
    this.leaving=true;this.paintBar();
    try{if(await this.keep())openDesign(this.window,'drone',this.saved.id);}
    finally{this.leaving=false;if(this.alive)this.paintBar();}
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
      await this.choose(aircraft);
    }
    await this.show(step);
  }
  async go(step){
    if(step===this.step||this.busy)return;
    if(this.review)await this.dismiss();
    await this.show(step);
  }
  // Another step: the address, the side bar and the title follow it.
  async show(step){
    if(!this.alive)return;
    this.host.studioFrame?.select?.(step);
    await this.present(step);
  }
  async present(step){
    const before=this.step,worn=this.face;
    this.step=step;
    const twin=this.reference&&step!=='shape',seen=twin?'reference':step;
    for(const page of this.root.querySelectorAll('[data-page]'))page.hidden=page.dataset.page!==seen;
    if(seen==='shape')this.stage?.resume();else this.stage?.pause();
    if(worn&&worn!==this.face)worn.hide();
    for(const page of Object.values(this.pages))if(page!==this.face&&page.visible)page.hide();
    if(!twin)this.twin?.rest();
    this.root.toggleAttribute('data-waiting',!this.face);
    this.paintBar();
    const page=twin?await this.wake():await this.page(step);
    this.root.removeAttribute('data-waiting');
    if(!this.alive||this.step!==step||twin!==(this.reference&&step!=='shape'))return;
    if(!page){if(before!==step)await this.show(before);return;}  // without the server the step before stays, not an empty page
    if(twin)await page.show(step);else page.show();
    this.paintBar();
  }
  async page(step){
    if(this.pages[step])return this.pages[step];
    const code=await this.code(step);
    if(!code||!this.alive)return null;
    const Page=code[{model:'ModelPage',control:'ControlPage',check:'CheckPage'}[step]];
    return this.pages[step]??=new Page(this.query(`[data-page="${step}"]`),this.desk());
  }
  // The program of a step, or nothing and the words for it when the server does not answer.
  async code(step){
    const fetched={model:()=>import('./model_page.js'),control:()=>import('./control_page.js'),check:()=>import('./check_page.js'),
      reference:()=>import('./reference_aircraft.js')};
    try{return await fetched[step]();}
    catch(error){if(this.alive){console.warn('기체 설계:',error?.message);this.notify(this.t('서버 연결 확인 필요','Check server connection'),true);}return null;}
  }
  // The data, the controllers and the tests of KP-2A.
  async wake(){
    const code=await this.code('reference');
    if(!code||!this.alive||!this.reference)return null;
    this.twin??=new code.ReferenceAircraft(this.query('[data-page="reference"]'),this);
    try{await this.twin.open(this.reference,EXTERIOR[this.reference]);return this.twin;}
    catch(error){if(this.alive)this.notify(error.message,true);return null;}
  }
  // What a page may see and do of the design. Nothing of the bar or of the other steps.
  desk(){
    const room=this;
    return {
      document:this.document,window:this.window,lang:this.lang,t:this.t,signal:this.events.signal,
      get design(){return room.d;},get saved(){return room.saved;},get stats(){return room.stats;},get book(){return room.book;},
      get options(){return room.options;},get fixed(){return !!room.reference;},duplicate:()=>room.copyAircraft(),get tests(){return room.history;},get studies(){return room.studies;},get marks(){return room.marks;},
      get stand(){return room.stand;},get review(){return room.review;},get searching(){return room.searching;},get shown(){return room.shown;},get editing(){return room.editing;},
      nameOf:design=>room.nameOf(design),
      ask:(action,body,signal,progress)=>request(action,body,signal??room.events.signal,progress),
      keep:()=>room.keep(),change:(gains,final)=>room.change(gains,final),air:values=>room.breathe(values),adopt:gains=>room.adopt(gains),
      elsewhere:()=>room.savedElsewhere(),modelled:()=>{room.seen={...room.d};room.marks=room.markNow();},
      records:()=>room.loadRecords(),say:(text,error)=>room.notify(text,error),paint:()=>room.paintBar(),
      input:(key,value,final)=>room.input(key,value,final),layout:id=>room.layout(id),cabin:value=>room.cabin(value),blades:value=>room.blades(value),
      finish:(skin,accent)=>room.apply({...room.d,skin,accent}),look:view=>{room.query('.fd-orbit').dataset.view=view;room.stage?.look(view);},
      search:(kind,goal)=>room.search(kind,goal),halt:()=>room.halt(true),compare:after=>room.compare(after),accept:()=>room.accept(),dismiss:()=>room.dismiss(),
    };
  }

  // ---------------------------------------------------------------------------------------------- a change, and keeping it
  get unsaved(){return !this.reference&&!!this.d&&(!this.saved||!same(this.saved.design,this.d));}
  // Whether something would be lost by closing the page this moment (the app asks before it lets a page go).
  get modified(){return !!this.twin?.modified||!!this.failed&&this.unsaved;}
  // The first change of a reference aircraft makes an own design of it.
  own(){
    if(!this.reference)return;
    const name=this.freeName(this.referenceName(this.reference));
    this.reference=null;this.saved=null;this.preset=null;this.d={...this.d,name};
    this.notify(this.t(name+' 새 설계 시작','New design '+name));
  }
  remember(){
    this.undo.push({...this.d});if(this.undo.length>60)this.undo.shift();this.redo=[];
    this.own();
  }
  // Whatever has changed the design ends here: it is saved a moment later.
  touched(){
    if(!this.unsaved||!this.book.can_save){clearTimeout(this.saver);this.saver=null;this.paintBar();return;}
    clearTimeout(this.saver);this.failed=false;
    this.saver=setTimeout(()=>{this.saver=null;if(this.alive)void this.save();},SAVE_AFTER);
    this.paintBar();
  }
  // A value while the hand moves (`final` false) and when it lets go: one drag is one step back.
  input(key,value,final=true){
    if(this.busy||!this.d||this.review)return;
    if(!Object.hasOwn(this.d,key)){void this.breathe({[key]:value},final);return;}
    if(this.d[key]!==value){
      if(!this.editing)this.remember();
      this.editing=!final;this.d={...this.d,[key]:value};this.changedMesh||=SEEN.has(key);
      if(key==='cruise_mps')this.options.speed=value;
      if(key==='seats'&&!value)delete this.d.body_style;
      if(key==='seats'&&this.d.shell&&!this.book.presets.some(p=>p.design.shell===this.d.shell&&p.design.seats===value))this.detachShell(this.d);
    }else if(!final)return;
    if(final)this.editing=false;
    clearTimeout(this.changeTimer);
    if(final){void this.refresh(this.changedMesh);this.touched();}
    else{this.changeTimer=setTimeout(()=>void this.refresh(this.changedMesh),110);this.paintBar();}
  }
  apply(d){
    if(this.busy||same(d,this.d))return;
    this.remember();this.d={...d,name:this.d.name};
    this.options.motor=1;this.options.speed=this.d.cruise_mps;
    void this.refresh(true);this.touched();
  }
  detachShell(d){
    // Retain the donor cabin and gear when only the lift layout changes.
    if(d.seats&&this.book.visual_parts?.body_style?.includes(d.shell))d.body_style=d.shell;
    delete d.shell;
  }
  layout(value){
    const preset=this.book.presets.find(p=>p.design.airframe===value),src=this.d;
    if(!preset||value===src.airframe)return;
    // Within a family compare arrangements at equal geometry. Crossing to a winged
    // configuration sizes an initial wing by the reference's similarity ratios.
    const d={...src,airframe:value};
    this.detachShell(d);
    if(!value.startsWith('vtol-'))d.area_m2=0;
    else if(!d.area_m2)d.area_m2=Math.min(145,Math.max(.025,+(preset.design.area_m2*(src.span_m/preset.design.span_m)**2).toFixed(3)));
    this.apply(d);
  }
  cabin(value){
    const [kind,id]=value.split(':'),d={...this.d};
    if(kind==='shell'){d.shell=id;delete d.body_style;}
    else{delete d.shell;if(id)d.body_style=id;else delete d.body_style;}
    this.apply(d);
  }
  blades(value){const d={...this.d};if(value)d.blade_set=value;else delete d.blade_set;this.apply(d);}
  async wind(way){
    if(this.busy||this.review)return;
    if(this.reference&&this.step!=='shape'){this.twin?.wind(way);return;}
    const other=way==='undo'?'redo':'undo';
    if(!this[way].length)return;
    this[other].push({...this.d});this.d={...this[way].pop(),name:this.d.name};this.editing=false;
    this.options.motor=1;this.options.speed=this.d.cruise_mps;
    this.touched();
    await this.refresh(true);
    this.face?.changed?.();
  }
  // Another shape or another number: the server's figures and the picture of the aircraft follow.
  async refresh(mesh=true){
    clearTimeout(this.changeTimer);
    const seq=++this.generation;
    this.calc?.abort();this.calc=new AbortController();
    const {signal}=this.calc,active=()=>this.alive&&this.generation===seq;
    const d={...this.d},body={design:d,options:{...this.options}},visual=mesh||this.changedMesh||(this.stage?!this.stage.model:!this.portrait);
    if(visual)this.changedMesh=true;
    try{
      const [stats,model]=await Promise.all([request('examine',body,signal),visual?request(this.stage?'preview':'portrait',body,signal):null]);
      if(!active())return;
      if(!stats.geometry.tilt_count&&['transition','reverse'].includes(this.options.case))this.options.case='mission';
      if(model&&this.stage)await this.stage.load(model,active);
      if(!active())return;
      this.stats=stats;this.changedMesh=false;this.stage?.update(this.measures(d,stats));
      if(model&&!this.stage)this.portraitOf(model,d);
      this.pages.shape.paint();if(this.step!=='shape')this.paintBar();
    }catch(error){if(active()&&error.name!=='AbortError')this.notify(error.message,true);}
  }
  portraitOf(model,d){
    if(this.portrait)URL.revokeObjectURL(this.portrait);
    this.portrait=URL.createObjectURL(model);
    const image=this.query('.fd-portrait');image.alt=d.name;image.src=this.portrait;
  }
  // The measures that stand around the aircraft from above and from the side.
  measures(d,{geometry:g}){
    const {t}=this,m=value=>num(value,2)+' m',right=g.motors.filter(motor=>!motor.pusher).sort((a,b)=>b.x-a.x||b.y-a.y)[0];
    return {span:d.span_m,length:d.length_m,height:g.height_m,cg:g.cg_m,wing:g.wing?g.wing_x_m-.25*(g.chord_m??0):0,
      rotor:right?{x:right.x+(right.shaft_x_m??0),z:right.y,r:d.diameter_m/2}:null,
      words:{span:(d.area_m2?t('주익 폭','Wingspan'):t('모터 대각 거리','Motor diagonal'))+' '+m(d.span_m),length:t('동체 길이','Body length')+' '+m(d.length_m),
        height:t('높이','Height')+' '+m(this.stage?.tall??g.height_m),cg:t('무게중심','CG')+' '+num(d.cg_pct,1)+' %',rotor:t('로터 직경','Rotor diameter')+' '+m(d.diameter_m)}};
  }
  // Going on saves by itself. False: it could not be saved, the reason stands on the page.
  async keep(){
    if(this.unsaved&&this.book.can_save)await this.save();
    return !this.unsaved;
  }
  // One save at a time. What is changed while it is under way is saved after it.
  async save(){
    clearTimeout(this.saver);this.saver=null;
    if(this.saving)await this.saving;
    if(!this.alive||!this.unsaved||!this.book.can_save){if(this.alive)this.paintBar();return !this.unsaved;}
    this.saving=this.push();this.paintBar();
    try{await this.saving;}finally{this.saving=null;if(this.alive)this.paintBar();}
    return !this.unsaved;
  }
  async push(){
    const sent={...this.d},{root,id}=this.saved??{};
    try{
      const kept=await request('save',{design:sent,id},this.events.signal);
      if(!this.alive||this.saved?.root!==root)return;
      const further=!same(sent,this.d);
      this.saved=kept;this.preset=null;this.base={...kept.design};this.failed=false;
      if(!further)this.d={...kept.design};
      this.book.designs=[kept,...this.book.designs.filter(row=>row.root!==kept.root)];
      this.keepInMind(kept.root??kept.id);
      await this.loadRecords();
      if(further)this.touched();
    }catch(error){
      if(!this.alive||error.name==='AbortError')return;
      if(error.status===409&&this.saved)await this.savedElsewhere(true);
      else{this.failed=true;this.notify(error.message,true);}
    }
  }
  // The wind tunnel or another window has saved this design meanwhile, or deleted it. What stands here does not go over it
  // and is not lost either: a change of here goes into a design of its own, without one the newest revision is opened.
  async savedElsewhere(inside=false){
    const root=this.saved?.root;
    await this.loadShelf();
    if(!this.alive||!root||this.saved?.root!==root)return;
    const newest=this.book.designs.find(m=>m.root===root);
    if(newest&&!this.unsaved){await this.select(newest,true);return;}
    const name=this.freeName(this.d.name);
    this.saved=null;this.d={...this.d,name};this.history=[];this.studies=[];
    this.notify(this.t('다른 화면에서 변경된 설계, '+name+'에 저장','Changed on another page, saved as '+name));
    if(inside)await this.push();else await this.save();
  }
  // One drag of a slider is one step to undo, as in the drawing: `final` is the release, with the value it already has.
  async change(gains,final=true){
    const alike=Object.entries(gains).every(([key,value])=>this.d[key]===value),begun=this.editing;
    this.editing=!final&&(begun||!alike);
    if(alike){if(final&&begun)this.touched();return;}
    if(!begun)this.remember();
    this.d={...this.d,...gains};
    if(final)this.touched();else this.paintBar();
    await this.refresh(false);
  }
  // Another height or temperature of the air: the numbers of every step follow.
  async breathe(values,final=true){
    Object.assign(this.options,values);this.paintBar();
    clearTimeout(this.changeTimer);
    if(!final){this.changeTimer=setTimeout(()=>void this.refresh(false),110);return;}
    await this.refresh(false);
  }
  async adopt(gains){
    this.remember();this.d={...this.d,...gainsOf(gains)};
    const kept=await this.save();
    if(this.alive&&kept)await this.refresh(false);
    return kept;
  }

  // ---------------------------------------------------------------------------------------------- 형상 최적화
  async search(kind,goal=null){
    if(this.busy||this.searching)return;
    const op=this.seeking=new AbortController(),{signal}=op,mine=()=>this.alive&&this.seeking===op&&!signal.aborted;
    if(goal)this.options.goal=goal;
    this.searching={kind,completed:0,total:0,found:[]};
    if(this.stage)this.stage.scale=this.stats.geometry.extent_m;
    this.panel.open();this.pages.shape.paint();
    try{
      const data=await request(kind,{design:this.d,options:this.options},signal,kind==='optimize'?event=>{
        if(!mine())return;
        Object.assign(this.searching,{phase:event.phase,completed:event.completed,total:event.total});
        if(event.design){this.searching.found.unshift({count:event.completed,span:event.design.span_m,ld:event.ld});void this.candidate(event.design);}
        this.pages.shape.paint();
      }:null);
      if(!mine())return;
      data.design??=this.d;
      this.searching=null;this.review={kind,data,after:true};
      await this.candidate(data.design);
    }catch(error){
      if(!mine())return;
      this.notify(error.message,true);this.searching=null;await this.unveil();
    }finally{if(this.alive&&this.seeking===op){this.searching=null;this.pages.shape.paint();}}
  }
  // Stopped by hand, or another aircraft is opened.
  halt(back=false){
    if(!this.searching&&!this.seeking)return;
    this.seeking?.abort();this.seeking=null;this.previewRequest?.abort();this.searching=null;
    if(back)void this.unveil();
  }
  async candidate(d){
    this.previewRequest?.abort();
    const {signal}=this.previewRequest=new AbortController();
    try{
      const [stats,model]=await Promise.all([request('examine',{design:d,options:this.options},signal),this.stage?request('preview',{design:d},signal):null]);
      if(!this.alive||signal.aborted)return;
      this.shown={design:d,stats};
      if(model){await this.stage.load(model,()=>this.alive&&!signal.aborted);this.stage.update(this.measures(d,stats));}
      this.pages.shape.paint();
    }catch(error){if(this.alive&&!signal.aborted)this.notify(error.message,true);}
  }
  async compare(after){this.review.after=after;this.pages.shape.paint();await this.candidate(after?this.review.data.design:this.d);}
  async unveil(){
    this.previewRequest?.abort();this.review=null;this.shown=null;if(this.stage)this.stage.scale=null;
    await this.refresh(true);
  }
  async dismiss(){await this.unveil();}
  async accept(){
    const {review}=this;
    if(!review||!canApply(review))return;
    this.previewRequest?.abort();this.review=null;this.shown=null;if(this.stage)this.stage.scale=null;
    if(same({...review.data.design,name:''},{...this.d,name:''}))await this.refresh(true);else this.apply(review.data.design);
    this.pages.shape.renew();
  }

  // ---------------------------------------------------------------------------------------------- leaving and coming back
  deactivate(){
    this.suspended=true;this.stage?.pause();
    if(this.unsaved&&this.saver)void this.save();
    for(const page of Object.values(this.pages))page.hide();
    this.twin?.deactivate();
  }
  activate(){
    this.suspended=false;this.named=null;
    this.host.studioFrame?.title?.(this.t('기체','Aircraft'));
    if(this.reference&&this.step!=='shape'){this.twin?.activate();this.paintBar();return;}
    if(this.step==='shape')this.stage?.resume();
    this.pages[this.step]?.show();
    void this.loadShelf().then(async()=>{
      if(!this.alive)return;
      this.paintBar();
      // Saved in the wind tunnel or in another window meanwhile: the newest revision stands here.
      const newest=this.saved&&this.book.designs.find(m=>m.root===this.saved.root);
      if(!newest||newest.id===this.saved.id||this.busy||this.suspended)return;
      await (this.unsaved?this.savedElsewhere():this.select(newest,true));
    });
    void this.loadRecords();
  }
  // The page goes in the middle of a change (a phone keeps one page at a time): what was drawn is saved as it goes.
  parting(){
    if(!this.alive||!this.saver||!this.unsaved||!this.book?.can_save)return;
    clearTimeout(this.saver);this.saver=null;
    void fetch('/api/v1/flight-lab/save',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({design:this.d,id:this.saved?.id})}).catch(()=>{});
  }
  destroy(){
    this.parting();
    this.twin?.stow();
    this.alive=false;this.events.abort();this.calc?.abort();this.seeking?.abort();this.previewRequest?.abort();
    clearTimeout(this.toast);clearTimeout(this.changeTimer);clearTimeout(this.saver);
    for(const page of Object.values(this.pages))page.destroy();
    this.twin?.destroy();this.twin=null;
    if(this.portrait)URL.revokeObjectURL(this.portrait);
    this.stage?.destroy();this.panel?.destroy();this.root?.remove();
    if(this.ownBar)this.ownBar.remove();
    else{this.bar?.set({doc:null,views:null,state:null,tools:[],menu:null,second:null,primary:null});this.host.studioFrame?.title?.(null);}
  }
}
