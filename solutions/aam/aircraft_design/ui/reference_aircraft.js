// KP2A and KP2A-SKID in the four steps of 설계. Their shape is given; their data, their controllers and their tests are the
// KP-2 desk's own (aircraft_analysis/ui/vehicle_vdt/flight_sim_studio.js). The desk stands here behind a bar of this page:
// step 2 shows its data, step 3 its controllers, step 4 its tests.
import {FlightSimStudio} from '../../aircraft_analysis/ui/vehicle_vdt/flight_sim_studio.js';
import {Kit,askUnder} from '../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {request} from '../../aircraft_analysis/ui/studio.js';
import {DesignView} from './design_view.js';
import {icon} from '../../aircraft_analysis/ui/instruments.js';
import {openDesign} from '../../../../platform/web/shell/flight_lab_link.js';

const MODEL='kp2a_v04';
const SHELF='kp2a';  // the same aircraft on the shelf of 비행 시뮬레이션 (flight_choices.js)
const LOOKS={'KP2A':{exterior:'wheels',preset:'kp2a'},'KP2A-SKID':{exterior:'skid',preset:'kp2a_skid'}};
// What the page of step 4 shows of the desk: the conditions, the test under way or its results, the list of tests.
const PARTS={test:'test',run:'results',results:'results',mode:'list',flight:'results'};

export class ReferenceAircraft{
  constructor(host,room){
    Object.assign(this,{host,room,document:room.document,window:room.window,t:room.t});
    this.kit=new Kit(this.document);
    this.over=new AbortController();
    host.innerHTML=`<div class="fd-reference">
      <div class="fd-fixed" hidden><div class="fd-orbit"></div>
        <aside class="fd-card"><header><h2></h2></header><div class="fd-card__body"></div></aside></div>
      <div class="fd-desk" hidden><div class="fd-line"><div class="adt-seg" role="group" aria-label="${this.t('조건별 시험','Flight tests')}">
        <button type="button" data-part="test">${this.t('시험 조건','Conditions')}</button>
        <button type="button" data-part="results">${this.t('결과','Results')}</button>
        <button type="button" data-part="list">${this.t('시험 목록','Tests')}</button></div>
        <div class="studio-shell__slot" data-slot="views"></div><span class="fd-gap"></span><div class="studio-shell__slot" data-slot="tools"></div></div>
        <div class="fd-desk__room"></div></div></div>`;
    host.querySelector('.fd-line .adt-seg').addEventListener('click',event=>{
      const part=event.target.closest('[data-part]')?.dataset.part;
      if(part)this.part(part);
    },{signal:this.over.signal});
  }
  find(css){return this.host.querySelector(css);}
  get models(){return this.studio?.models;}
  get modified(){return Boolean(this.models?.data&&this.models.edited);}

  async open(id){
    this.id=id;
    const look=LOOKS[id];
    if(!this.studio){
      this.find('.fd-reference').dataset.waiting='';
      this.studio=new FlightSimStudio({document:this.document,window:this.window,host:this.find('.fd-desk__room'),
        loading:this.cover(),onView:()=>{this.paint();},
        openFlight:async(host,prepared,onConfigure)=>{
          const [{DroneStudio}]=await Promise.all([import('../../flight_simulation/ui/drone_studio.js'),this.engine()]);
          return new DroneStudio({document:this.document,window:this.window,host,family:'vdt',prepared,onConfigure}).start();
        }});
      this.find('.fd-desk__room').studioFrame={views:this.find('[data-slot="views"]'),tools:this.find('[data-slot="tools"]'),key:'flight_design',select(){},scene(){}};
      const started=this.studio.start();
      this.studio.configureFlight({mode:'auto',id:MODEL,exterior:look.exterior});
      await started;
      if(this.over.signal.aborted)return;
      delete this.find('.fd-reference').dataset.waiting;
    }else{
      if(this.studio.view==='run'||this.studio.view==='flight')this.studio.show('test');
      this.studio.configureFlight({mode:'auto',id:MODEL,exterior:look.exterior});
    }
    if(this.models?.data)this.drawShape();
  }
  // The engine of the map comes with the program. A page opened by its address runs without it (entry.js) until a test
  // is watched on the screen.
  engine(){
    if(this.window.Cesium)return null;
    return this.fetched??=import('../../../../platform/web/startup_resources.js').then(({loadStartupEngine,loadStartupStylesheet})=>
      Promise.all([loadStartupEngine({document:this.document}),loadStartupStylesheet({document:this.document})])).catch(error=>{this.fetched=null;throw error;});
  }
  // The fixed shape in 3D beside what the aircraft measures and carries.
  drawShape(){
    const {models,t}=this,{fields}=models.base,{values}=models.setup,esc=text=>{const n=this.document.createElement('i');n.textContent=text;return n.innerHTML;};
    this.find('.fd-fixed h2').textContent=this.id;
    const groups=[['airframe',t('질량 특성','Mass')],['motor',t('모터와 인버터','Motor and inverter')],['propeller',t('프로펠러','Propeller')],['battery',t('배터리','Battery')]];
    const show=value=>Number(value).toLocaleString('ko-KR',{maximumFractionDigits:3});
    const row=(label,value,unit)=>`<tr><th scope="row">${esc(label)}</th><td class="fd-n">${value}</td><td>${esc(unit??'')}</td></tr>`;
    const body=this.find('.fd-fixed .fd-card__body');
    body.replaceChildren(models.aircraftSpecs());
    body.insertAdjacentHTML('beforeend',groups.map(([id,title])=>{
      const rows=Object.entries(fields).filter(([,f])=>f.group===id&&Number.isFinite(f.value));
      return rows.length?`<table class="fd-table"><thead><tr><th colspan="3">${title}</th></tr></thead><tbody>${rows.map(([key,f])=>{
        const value=values[key]??f.value;return key==='soc'?row(f.label,show(value*100),'%'):row(f.label,show(value),f.unit);}).join('')}</tbody></table>`:'';
    }).join(''));
  }
  async stand(){
    const preset=this.room.book.presets.find(p=>p.id===LOOKS[this.id].preset)??this.room.book.presets.find(p=>p.id==='kp2a');
    if(!preset||this.standing===this.id)return;
    this.standing=this.id;
    try{
      this.view??=new DesignView(this.find('.fd-fixed .fd-orbit'));
      const {signal}=this.over,design={...preset.design};
      await this.view.load(await request('preview',{design},signal),design,null,()=>!signal.aborted&&this.standing===this.id);
    }catch(error){if(!this.over.signal.aborted){this.standing=null;this.room.notify(error.message,true);}}
  }

  show(step){
    this.step=step;
    const shape=step==='shape',{studio,models}=this;
    this.find('.fd-fixed').hidden=!shape;this.find('.fd-desk').hidden=shape;
    this.find('.fd-desk').dataset.step=step;
    if(shape){
      if(models?.data)this.drawShape();
      if(this.view)this.view.resume();
      void this.stand();
    }else this.view?.pause();
    if(!shape&&models?.data){
      if(step==='check'){if(studio.view==='model')studio.show('test');}
      else{
        const section=step==='control'?'controller':['controller','overview'].includes(models.section)?'aero':models.section;
        models.section=section;
        if(studio.view!=='model')studio.show('model');
        if(models.panel?.dataset.section!==section)models.redraw(section);
      }
    }
    if(step==='control')this.seen=true;
    this.paint();
  }
  part(part){
    const {studio}=this;
    if(!studio||studio.busy)return;
    if(part==='test')studio.show('test');
    else if(part==='list')studio.showList();
    else{
      // With none open, the newest stored test of this aircraft.
      if(!studio.testId){studio.mode='auto';studio.testId=this.newest()?.id??null;}
      studio.show('results');
    }
  }
  newest(){
    return (this.studio.tests??[]).filter(test=>test.model===MODEL&&test.status==='done')
      .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0]??null;
  }
  // The bar belongs to the room: which aircraft, what is kept, what comes next.
  paint(){
    const {studio,room}=this;
    if(!studio?.models||room.reference!==this)return;
    const part=PARTS[studio.view],line=this.find('.fd-line');
    line.hidden=this.step!=='check';
    for(const button of line.querySelectorAll('[data-part]')){
      button.setAttribute('aria-pressed',String(button.dataset.part===part));
      const none=button.dataset.part==='results'?!studio.testId&&!this.newest():button.dataset.part==='list'&&part!=='list'&&studio.tests?.length===0;
      button.disabled=none||studio.view==='run'&&!studio.reviewingRun&&button.dataset.part!=='results';
      button.title=none?this.t('저장된 시험 없음','No stored tests'):'';
    }
    room.paintReference(this.state());
  }
  state(){
    const {models,studio}=this,ready=Boolean(models?.data),flown=(studio?.tests??[]).some(test=>test.model===MODEL&&test.status==='done');
    return {marks:{shape:'done',model:'done',control:studio?.controllerFor(MODEL)?'done':'open',check:flown?'done':'open'},
      kept:!ready?'':this.modified?this.t('저장 전','Not saved'):models.savedName||this.t('기본 설정','Default setup'),modified:this.modified};
  }
  go(step){return this.room.show(step);}
  async next(){
    const order=['shape','model','control','check'],at=order.indexOf(this.step);
    if(at<3){await this.room.show(order[at+1]);return;}
    openDesign(this.window,'drone',SHELF,LOOKS[this.id].exterior);
  }
  async save(){
    if(!this.modified)return;
    await this.room.show('model');
    this.models.saveDialog(this.room.actions.querySelector('.fd-save'));
  }
  async mayLeave(){
    if(!this.modified)return true;
    const {t}=this,answer=await askUnder(this.room.root,this.room.shelf,{text:t('저장하지 않은 변경','Unsaved changes'),signal:this.over.signal,
      answers:[[t('저장 후 이동','Save and continue'),null,true],[t('저장하지 않고 이동','Continue without saving')],[t('취소','Cancel')]]});
    if(answer===0)await this.models.keep();
    return answer===1||answer===0&&!this.modified;
  }
  // The page goes with a changed set-up (a phone keeps one page at a time): it stays in the list under a free name.
  stow(){if(this.modified)this.models.stow();}
  // The flight of a test seen on the screen is made ready behind this.
  cover(){
    let box=null;
    const hide=()=>{box?.remove();box=null;};
    return {
      show:(text,{cancel}={})=>{
        hide();
        box=this.kit.el('div','fd-cover');box.setAttribute('role','status');
        const label=this.kit.el('p','adt-loader__label',text),bar=this.document.createElement('progress');
        const mark=this.kit.el('span','adt-loader__mark');mark.innerHTML=icon('plane',44);
        bar.max=1;box.label=label;box.bar=bar;
        const loader=this.kit.el('div','adt-loader');loader.append(mark,label,bar);
        if(cancel)loader.append(this.kit.button(this.t('취소','Cancel'),cancel));
        box.append(loader);this.find('.fd-desk__room').append(box);
      },
      say:(text,share)=>{if(box){box.label.textContent=text;box.bar.value=share;}},
      hide,
    };
  }
  activate(){this.studio?.activate();if(this.step==='shape')this.view?.resume();else this.show(this.step);}
  deactivate(){this.view?.pause();this.studio?.deactivate();}
  destroy(){
    this.over.abort();this.studio?.destroy();this.studio=null;this.view?.destroy();this.view=null;
  }
}
