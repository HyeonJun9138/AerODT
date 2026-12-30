// KP-2A and KP-2A 스키드 in the steps 2 to 4 of 기체 설계. Their data, controllers and tests are the KP-2 desk's own
// (aircraft_analysis/ui/vehicle_vdt/): this file keeps the chosen set-up of the aircraft, saves it by itself under a name in
// this browser, winds changes back, and gives the parts of the desk what they ask of the page they stand on.
import {VdtModelStudio} from '../../aircraft_analysis/ui/vehicle_vdt/model_studio.js';
import {ControllerPanel} from '../../aircraft_analysis/ui/vehicle_vdt/controller_panel.js';
import {readAeroXml,exportComponent,replaceComponent} from '../../aircraft_analysis/ui/vehicle_vdt/model_files.js';
import {API,Kit,request} from '../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {ReferenceModel} from './reference_model.js';
import {ReferenceControl} from './reference_control.js';
import {ReferenceCheck} from './reference_check.js';
import {askName,saveFile,sureToDelete} from './aircraft_menu.js';

const FLOWN='aerodt.design.flown.v1';
export const MODEL='kp2a_v04';
const CHOSEN='aerodt.vehicletwin.kp2.controller.v1/',PLACE='aerodt.vehicletwin.kp2.preset.v1/',SAVE_AFTER=900,DEPTH=60;
const LOOK=new URL('./reference_aircraft.css',import.meta.url).href;
export const COMPONENTS=[['airframe','질량 특성','Mass'],['motor','모터와 인버터','Motor and inverter'],['propeller','프로펠러','Propeller'],['battery','배터리','Battery']];
const copy=value=>JSON.parse(JSON.stringify(value));

// The desk's data and its rules without its drawing: the pages here draw.
class Setups extends VdtModelStudio{
  constructor(options,twin){super(options);this.twin=twin;}
  render(){this.twin.redraw();}
  refreshLibrary(){}
  validate(){return !!this.data;}
  note(text='',error=false){if(text&&error)this.twin.note(text,true);}
  changed(){this.twin.edited();}
  freeName(){
    const taken=new Set(this.stores().map(entry=>entry.name)),word=this.twin.t('설정','Set-up');
    let n=2;while(taken.has(word+' '+n))n++;
    return word+' '+n;
  }
  // Another table is an edit of the set-up like any other.
  swapDb(aero,imported){
    const next={...copy(this.setup),aero};delete next.aerodb;
    for(const key of Object.keys(this.db.coefficients))delete next.edits[key];
    if(imported!==undefined)next.aerodb=imported;
    return this.become(next);
  }
  become(next){
    return this.task('',async current=>{
      await this.preview(next);
      if(!current())return;
      const name=this.savedName;this.setDraft(next);this.savedName=name;this.changed();
    });
  }
}

export class ReferenceAircraft{
  constructor(host,room){
    Object.assign(this,{host,room,document:room.document,window:room.window,t:room.t,active:true,view:'model',undo:[],redo:[],controllers:new Map(),tests:null,testId:null});
    this.over=new AbortController();
    if(![...this.document.head.children].some(node=>node.href===LOOK)){
      const sheet=this.document.createElement('link');sheet.rel='stylesheet';sheet.href=LOOK;this.document.head.append(sheet);
    }
    this.root=room.root;this.kit=new Kit(this.document);
    const parts={};
    host.replaceChildren(...['model','control','check'].map(id=>{const node=parts[id]=this.document.createElement('div');node.className='fd-twin';node.dataset.part=id;node.hidden=true;return node;}));
    const store=this.document.createElement('div');store.hidden=true;host.append(store);
    this.models=new Setups({document:this.document,window:this.window,host:store,onBusy:()=>this.room.paintBar(),onError:text=>this.note(text,true)},this);
    this.controllerPanel=new ControllerPanel({kit:this.kit,window:this.window,studio:this});
    const desk=room.desk();
    this.pages={model:new ReferenceModel(parts.model,desk,this),control:new ReferenceControl(parts.control,desk,this),check:new ReferenceCheck(parts.check,desk,this)};
  }
  // ---- what the parts of the desk ask of their page
  get catalog(){return this.models.catalog;}
  get model(){return this.models.model;}
  get modelName(){return this.models.aircraft?.name??'';}
  get busy(){return !!this.models.busy;}
  note(text='',error=false){if(text)this.room.notify(text,error);}
  controllerFor(model=this.model){
    try{return this.window.localStorage.getItem(CHOSEN+model)||null;}catch{return this.controllers.get(model)??null;}
  }
  useController(model,id){
    this.controllers.set(model,id);
    try{if(id)this.window.localStorage.setItem(CHOSEN+model,id);else this.window.localStorage.removeItem(CHOSEN+model);}catch{/* kept for this visit */}
  }

  // ---- opening
  async open(id,exterior){
    this.id=id;this.exterior=exterior;
    if(!this.models.data){
      this.opening??=(this.models.root?this.models.load():this.models.start()).finally(()=>{this.opening=null;});
      await this.opening;
      if(!this.models.data)throw Error(this.t('기체 자료 열기 실패','Aircraft data not available'));
      this.known=this.snapshot();
      void this.loadRecent();
    }
    this.models.selectAircraft(MODEL,exterior);
    void this.match();
  }
  wear(id,exterior){this.id=id;this.exterior=exterior;if(this.models.data)this.models.selectAircraft(MODEL,exterior);}
  page(step){return this.pages[step];}
  show(step){
    for(const [id,page] of Object.entries(this.pages))if(id!==step){if(page.visible)page.hide();page.host.hidden=true;}
    this.step=step;this.view=step==='check'?'test':'model';
    this.pages[step].host.hidden=false;this.pages[step].show();
  }
  rest(){for(const page of Object.values(this.pages)){if(page.visible)page.hide();page.host.hidden=true;}}
  resized(){this.pages[this.step]?.resized?.();}
  redraw(){for(const page of Object.values(this.pages))if(page.visible)page.paint();}
  async loadRecent(){
    try{this.tests=(await request(this.window,'/tests',{signal:this.over.signal})).tests;}
    catch(error){if(!this.over.signal.aborted)this.tests??=[];return;}
    this.redraw();
  }
  get newest(){return this.own.find(test=>test.status==='done')??null;}
  get own(){return (this.tests??[]).filter(test=>test.model===MODEL).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));}

  // ---- the set-up: kept by itself, wound back step by step
  snapshot(){return JSON.stringify({setup:this.models.setup,name:this.models.savedName??''});}
  get name(){return this.models.data?this.models.savedName??'':'';}
  // The program's own data comes with a tuned and flown controller. A set-up of one's own owes both after every change.
  get owed(){
    if(!this.models.data||this.models.pristine)return {};
    const {controllerPanel:panel}=this;
    return {control:!this.controllerFor()||!!panel.loadedFor&&!panel.chosen()?.matches,check:!this.verified().includes(this.stand)};
  }
  // The server says which controllers were tuned for the set-up as it is.
  async match(){try{await this.controllerPanel.load();}catch{return;}if(!this.over.signal.aborted)this.room.paintBar();}
  get stand(){
    let sum=7;for(const c of JSON.stringify([this.models.setup,this.controllerFor()]))sum=(sum*31+c.charCodeAt(0))|0;
    return sum;
  }
  verified(){try{return JSON.parse(this.window.localStorage.getItem(FLOWN))??[];}catch{return [];}}
  // `stand` flew its conditions without a failure.
  verify(stand){try{this.window.localStorage.setItem(FLOWN,JSON.stringify([stand,...this.verified().filter(at=>at!==stand)].slice(0,40)));}catch{}}
  get past(){return {undo:this.undo.length>0,redo:this.redo.length>0};}
  get modified(){return !!this.timer||!!this.failed;}
  get kept(){
    const {t}=this;
    if(!this.models.data)return null;
    if(this.failed)return {text:t('저장 실패','Not saved'),tone:'danger'};
    return this.timer||this.writing?{text:t('저장 중','Saving'),tone:'info'}:{text:t('저장됨','Saved'),tone:'ok'};
  }
  edited(){
    const {models}=this;
    // The first change of the program's own data begins a set-up of its own.
    if(!models.savedName&&!models.pristine){models.savedName=models.freeName();this.begun=models.savedName;}
    const now=this.snapshot();
    if(now===this.known)return;
    this.undo.push(this.known);if(this.undo.length>DEPTH)this.undo.shift();
    this.redo=[];this.known=now;this.later();this.redraw();
  }
  later(){this.window.clearTimeout(this.timer);this.timer=this.window.setTimeout(()=>void this.keep(),SAVE_AFTER);this.room.paintBar();}
  async keep(){
    this.window.clearTimeout(this.timer);this.timer=null;
    const {models}=this,name=models.savedName;
    if(!models.data||!name)return;
    const setup=copy(models.setup),text=JSON.stringify(setup);
    this.writing=true;this.room.paintBar();
    try{
      // The server looks at the numbers first: what cannot fly is not kept.
      await models.preview(setup);
      this.window.localStorage.setItem(PLACE+MODEL+'/'+encodeURIComponent(name),text);
      this.failed=false;
    }catch(error){if(!this.over.signal.aborted&&error.name!=='AbortError'){this.failed=true;this.note(error.message,true);}}
    this.writing=false;this.room.paintBar();
    void this.match();
  }
  forget(name){try{this.window.localStorage.removeItem(PLACE+MODEL+'/'+encodeURIComponent(name));}catch{/* no storage */}}
  wind(way){
    const from=this[way],to=way==='undo'?this.redo:this.undo;
    if(!from.length||this.busy)return;
    to.push(this.known);this.known=from.pop();
    const {setup,name}=JSON.parse(this.known);
    this.models.setDraft(setup);this.models.savedName=name;
    if(!name&&this.begun)this.forget(this.begun);
    this.failed=false;
    if(name)this.later();else{this.window.clearTimeout(this.timer);this.timer=null;}
    this.redraw();this.room.paintBar();
  }
  // Another set-up of the list, or the program's own data.
  async pick(entry){
    await this.keep();
    await this.models.applyFile(entry.setup,entry.name);
    this.undo=[];this.redo=[];this.known=this.snapshot();this.failed=false;
    this.room.paintBar();
  }
  setups(){
    const {models,t}=this;
    if(!this.room.reference||!models.data)return [];
    const all=models.setups();
    if(all.length<2)return [];
    return all.map(entry=>({label:entry.name||t('기본 설정','Standard'),checked:(models.savedName??'')===entry.name,press:()=>void this.pick(entry)}));
  }
  // The rows of the aircraft's list that belong to its data and its named set-up.
  fileRows(anchor){
    const {t,models}=this,name=this.name;
    if(!models.data)return [];
    return name?[{icon:'edit',label:t('설정 이름 바꾸기','Rename set-up'),press:()=>void this.rename()},{icon:'trash',label:t('설정 삭제','Delete set-up'),danger:true,press:()=>void this.remove()}]:[];
  }
  // What can be taken out of the reference aircraft: a second short list at the same place.
  exportRows(design){
    const {t,models}=this,file=(what,label,make)=>({icon:'download',label,press:()=>saveFile(this.document,'kp2a-'+what+'.json',JSON.stringify(make()))});
    if(!models.data)return [design];
    const chosen=this.controllerPanel.chosen();
    return [design,file('setup',t('기체 설정','Aircraft set-up'),()=>models.setup),{icon:'download',label:t('공력표','Aerodynamic table'),press:()=>models.exportDb()},
      ...COMPONENTS.map(([id,ko,en])=>file(id,t(ko,en),()=>exportComponent(models.setup,models.base,id))),
      chosen?{icon:'download',label:t('제어기','Controller'),press:()=>this.kit.download(API+'/controllers/'+chosen.id+'?download=true',chosen.id+'.json')}:null].filter(Boolean);
  }
  async rename(){
    const {t,models}=this,before=this.name;
    const name=await askName(this.document,t,{title:t('설정 이름','Set-up name'),value:before,action:t('저장','Save'),taken:next=>next!==before&&models.stores().some(entry=>entry.name===next)});
    if(!name||name===before)return;
    models.savedName=name;await this.keep();
    if(!this.failed)this.forget(before);
    this.known=this.snapshot();this.undo=[];this.redo=[];this.room.paintBar();
  }
  async remove(){
    const name=this.name;
    if(!await sureToDelete(this.room,name))return;
    this.window.clearTimeout(this.timer);this.timer=null;
    this.models.savedName='';this.forget(name);
    await this.pick(this.models.setups()[0]);
  }
  // One way in for every file of the aircraft: a set-up, an aerodynamic table (JSON, XML), a component, a controller.
  async bringIn(file,text){
    const {models}=this;
    if(text.trimStart().startsWith('<')){await models.swapDb(models.setup.aero,readAeroXml(text,file.name,this.window.DOMParser,models.base.axes));return true;}
    let data;try{data=JSON.parse(text);}catch{return false;}
    if(!data||typeof data!=='object')return false;
    if(data.coefficients){await models.swapDb(models.setup.aero,data);return true;}
    if(data.preset){
      const record=await request(this.window,'/controllers/import',{method:'POST',body:data});
      if(record.model===MODEL)this.useController(MODEL,record.id);
      await this.controllerPanel.load();this.redraw();return true;
    }
    if(data.model&&data.values){
      if(data.model!==MODEL)return false;
      await this.pick({setup:data,name:models.freeName()});await this.keep();return true;
    }
    if(data.format!=='aerodt.component.v1'||!COMPONENTS.some(([group])=>group===data.group))return false;
    await models.become(replaceComponent(models.setup,models.base,data.group,data));return true;
  }

  // What the results ask for: the flights of a test that are not finished, and the list when a test is gone.
  async computeRest(){
    const {check}=this.pages;check.land();check.test=null;check.turnTo('run');
    try{await request(this.window,'/tests/'+this.testId+'/run',{method:'POST'});}catch(error){this.note(error.message,true);}
    void check.poll();
  }
  showList(){this.pages.check.turnTo('plan');}

  // ---- the frame's life
  activate(){if(this.active)return;this.active=true;this.models.activate();this.pages[this.step]?.show();void this.loadRecent();}
  deactivate(){
    if(!this.active)return;
    void this.keep();this.rest();this.active=false;this.pages.check.leave();this.controllerPanel.stop();this.models.deactivate();
    if(this.step)this.pages[this.step].host.hidden=false;
  }
  stow(){if(this.timer&&this.name)try{this.window.localStorage.setItem(PLACE+MODEL+'/'+encodeURIComponent(this.name),JSON.stringify(this.models.setup));}catch{/* no storage */}}
  destroy(){this.stow();this.over.abort();for(const page of Object.values(this.pages))page.destroy();this.models.root&&this.models.destroy();this.host.replaceChildren();}
}
