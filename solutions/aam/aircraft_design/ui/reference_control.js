// Step 3 of 기체 설계 for the reference aircraft: which controller it flies with, its gains beside the program's own, and the
// automatic tuning. One press tunes over the chosen flights and winds, on the server, and the result is used at once. The
// stage shows how the aircraft followed its targets in the newest kept test.
import {duration,number,request} from '../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {button,empty,openMenu,segmented} from '../../../../platform/web/design_system/parts.js';
import {askName,sureToDelete} from './aircraft_menu.js';
import {ClockGraph} from './step_graph.js';
import {StepPage} from './step_page.js';
import {fill} from './design_steps.js';

const GAINS={attitude_radps:['자세 응답','Attitude response','rad/s'],yaw_radps:['요 응답','Yaw response','rad/s'],damping:['감쇠비','Damping ratio',''],velocity_gain:['속도 게인','Velocity gain',''],
  vertical_gain:['수직 게인','Vertical gain',''],altitude_hold_gain_per_s:['고도 유지','Height hold','1/s'],position_hold_gain_per_s:['위치 유지','Position hold','1/s'],tilt_rate_deg_s:['틸트 속도','Tilt rate','°/s']};
const AXES=[['roll','롤','Roll','roll_deg','roll_ref_deg','°'],['pitch','피치','Pitch','pitch_deg','pitch_ref_deg','°'],['yaw','요','Yaw','heading_deg','heading_ref_deg','°'],['height','고도','Height','altitude_m','altitude_ref_m','m']];
const FLIGHTS={quick:[3,8],standard:[5,12],thorough:[8,16]};

export class ReferenceControl extends StepPage{
  constructor(host,desk,twin){
    super(host,desk);
    Object.assign(this,{twin,axis:'all',graphs:[],record:null});
    this.pane=this.el('div',{class:'am-graphs','data-count':4});host.append(this.pane);
    this.bar=this.el('div',{class:'fd-progress',role:'progressbar','aria-label':this.t('제어기 조정','Controller tuning')},this.el('i',{}));
    this.again=button(desk.document,{label:this.t('다시 조정','Tune again'),icon:'redo',size:'s',press:()=>void this.tune()});
    this.stopButton=button(desk.document,{label:this.t('중단','Stop'),icon:'stop',size:'s',press:()=>void this.halt()});
  }
  get panel(){return this.twin.controllerPanel;}
  get title(){return this.t('제어기','Controller');}
  // A tuned controller of this set-up is in use: the blue button goes on, another tuning waits in the panel.
  get tuned(){const chosen=this.panel.chosen();return !this.panel.job&&!this.starting&&!!chosen?.score&&chosen.matches!==false;}
  get tools(){return this.panel.job?[this.stopButton]:this.tuned?[this.again]:[];}
  get choice(){
    if(!this.record)return null;
    const {t}=this;
    return {label:t('축','Axis'),value:this.axis,items:[{id:'all',label:t('전체','All')},...AXES.map(([id,ko,en])=>({id,label:t(ko,en)}))],onChange:id=>{this.axis=id;this.focus();}};
  }
  get primary(){
    if(this.tuned)return null;
    const {t}=this;
    return {label:t('제어기 조정','Tune controller'),short:t('조정','Tune'),icon:'tune',busy:!!this.panel.job||!!this.starting,disabled:!this.panel.options,press:()=>void this.tune()};
  }
  show(){
    this.visible=true;this.paint();
    void this.load();void this.follow();
    if(this.panel.job)void this.watch();
  }
  hide(){super.hide();this.desk.window.clearTimeout(this.timer);}
  async load(){
    try{
      await this.panel.load();
      if(this.visible)this.paint();
    }catch(error){if(this.visible&&error.name!=='AbortError')this.desk.say(error.message,true);}
  }

  // ---- tuning
  get wanted(){
    const base=this.panel.options?.default;
    return this.choiceOf??=base?{segments:[...base.segments],winds:[...base.winds],effort:base.effort}:null;
  }
  async tune(){
    const {twin,panel}=this,{models}=twin;
    if(panel.job||this.starting||!this.wanted)return;
    this.starting=true;this.paint();
    try{
      await twin.keep();
      const label=(twin.name||this.t('기본 설정','Standard'))+' '+this.t('조정','tuned');
      const job=await request(this.desk.window,'/controllers/tune',{method:'POST',body:{model:twin.model,setup:models.setup,...this.wanted,name:label}});
      panel.job=job.id;
    }catch(error){this.desk.say(error.message,true);}
    this.starting=false;this.paint();
    if(panel.job)void this.watch();
  }
  async halt(){const id=this.panel.job;if(id)try{await request(this.desk.window,'/controllers/tune/'+id+'/stop',{method:'POST'});}catch{/* it ends on its own */}}
  // It goes on at the server when the page is left, and is found again on the way back.
  async watch(){
    const {window}=this.desk,{panel,twin}=this,id=panel.job;
    window.clearTimeout(this.timer);
    if(!id||!this.visible)return;
    let now;
    try{now=await request(window,'/controllers/tune/'+id);}
    catch(error){if(panel.job===id){panel.job=null;this.now=null;this.desk.say(error.message,true);this.paint();}return;}
    if(panel.job!==id)return;
    if(now.status==='running'){this.now=now;this.paint();this.timer=window.setTimeout(()=>void this.watch(),500);return;}
    panel.job=null;this.now=null;
    if(now.status==='done'&&now.controller)twin.useController(twin.model,now.controller);
    else this.desk.say(now.message??(now.status==='stopped'?this.t('조정 중단','Tuning stopped'):now.status==='failed'?this.t('조정 실패','Tuning failed'):this.t('더 나은 게인 없음','No better gains found')),now.status==='failed');
    await this.load();this.paint();
  }

  // ---- the panel
  paint(){
    if(this.visible&&this.twin.models.data){this.draw();this.focus();}
    super.paint();
  }
  use(id){this.twin.useController(this.twin.model,id);this.paint();}
  draw(){
    const {t,desk,panel,twin}=this,{document}=desk,{list,options}=panel,chosen=panel.chosen(),job=panel.job,now=this.now;
    const held=this.body.contains(document.activeElement)?document.activeElement.dataset.key:null;
    const row=(id,name,note,more)=>{
      const pick=this.el('button',{type:'button',class:'fd-part','aria-pressed':String((chosen?.id??'')===id),'data-key':'c'+id},this.el('b',{text:name}),note);
      pick.onclick=()=>this.use(id||null);
      return this.el('div',{class:'fd-row'},pick,more);
    };
    const state=item=>item.matches?item.score?.improvement_pct!=null?this.el('span',{text:t('오차 ','Error ')+'-'+number(item.score.improvement_pct,0)+' %'}):null:this.el('span',{class:'adt-chip','data-tone':'caution',text:t('다른 설정','Other set-up')});
    const controllers=this.el('section',{},this.el('h3',{text:t('사용 제어기','Controller in use')}),this.el('div',{class:'fd-list'},row('',t('기본 제어기','Standard'),null,null),
      ...list.map(item=>row(item.id,item.name,state(item),button(document,{icon:'more',iconOnly:true,size:'s',label:item.name+' '+t('관리','options'),press:event=>this.more(item,event)})))));
    const own=panel.defaults(),gains=Object.entries(own).filter(([key])=>GAINS[key]).map(([key,base])=>{
      const value=chosen?chosen.preset.gains?.[key]??chosen.preset.limits?.[key]??base:base,[ko,en,unit]=GAINS[key],differs=Math.abs(value/base-1)>5e-4;
      return this.el('tr',{},this.el('th',{scope:'row',text:t(ko,en)}),...(chosen?[this.el('td',{class:'fd-n',text:number(base,2)})]:[]),this.el('td',{class:'fd-n','data-now':differs?'':null},number(value,2)),this.el('td',{class:'fd-u',text:unit}));
    });
    const table=this.el('section',{},this.el('h3',{text:t('게인','Gains')}),this.el('table',{class:'fd-table'},chosen?this.el('thead',{},this.el('tr',{},this.el('th',{}),this.el('th',{class:'fd-n',text:t('기본','Standard')}),this.el('th',{class:'fd-n','data-now':'',text:t('사용','In use')}),this.el('th',{}))):null,this.el('tbody',{},...gains)));
    fill(this.body,[job?this.progress(now):null,controllers,table,options?this.settings(options,!!job):null]);
    if(held!=null)this.body.querySelector(`[data-key="${held}"]`)?.focus({preventScroll:true});
  }
  progress(now){
    const {t}=this,share=Math.round((now?.share??0)*100);
    this.bar.firstChild.style.width=share+'%';this.bar.setAttribute('aria-valuenow',String(share));
    const words=[now?.best?t('추종 오차 ','Tracking error ')+'-'+number(100*(1-now.best.cost),0)+' %':'',now?.eta_s>=10?t('남은 시간 약 ','About ')+(this.desk.lang==='en'?Math.ceil(now.eta_s)+' s left':duration(now.eta_s)):''].filter(Boolean).join(', ');
    return this.el('section',{class:'fd-tuning'},this.bar,this.el('div',{class:'adt-line'},this.el('span',{text:words||t('제어기 조정 중','Tuning')}),this.el('b',{text:share+' %'})));
  }
  // What the tuning flies: the parts of the flight, the winds and how far it searches.
  settings(options,off){
    const {t,desk,wanted}=this,name=item=>desk.lang==='en'&&item.name_en||item.name;
    const several=(key,label,items)=>this.el('div',{class:'fd-chips',role:'group','aria-label':label},...items.map(item=>{
      const on=wanted[key].includes(item.id),node=this.el('button',{type:'button',class:'fd-chip','aria-pressed':String(on),disabled:off?'':null,'data-key':key+item.id,text:name(item)});
      node.onclick=()=>{if(on&&wanted[key].length===1)return;wanted[key]=options[key].map(o=>o.id).filter(id=>id===item.id?!on:wanted[key].includes(id));this.paint();};
      return node;
    }));
    const [rounds,each]=FLIGHTS[wanted.effort]??FLIGHTS.standard,flights=(1+rounds*each)*wanted.winds.length+2;
    const effort=segmented(desk.document,{full:true,size:'s',label:t('탐색 수준','Search'),value:wanted.effort,items:options.efforts.map(item=>({id:item.id,label:name(item)})),onChange:id=>{wanted.effort=id;this.paint();}});
    effort.root.inert=off;
    return this.el('section',{},this.el('h3',{text:t('조정 조건','Tuning conditions')},this.el('span',{text:t('시험 비행 '+flights+'회',flights+' flights')})),
      this.el('div',{class:'fd-field'},this.el('span',{text:t('비행 구간','Flight parts')}),several('segments',t('비행 구간','Flight parts'),options.segments)),
      this.el('div',{class:'fd-field'},this.el('span',{text:t('바람','Wind')}),several('winds',t('바람','Wind'),options.winds)),
      this.el('div',{class:'fd-field'},this.el('span',{text:t('탐색 수준','Search')}),effort.root));
  }
  more(item,event){
    const {t,desk,twin}=this,{document,window}=desk,again=async work=>{try{await work();await this.load();}catch(error){desk.say(error.message,true);}};
    openMenu(event?.currentTarget??document.activeElement,[
      {icon:'edit',label:t('이름 바꾸기','Rename'),press:async()=>{
        const name=await askName(document,t,{title:t('제어기 이름','Controller name'),value:item.name.slice(0,32),action:t('저장','Save')});
        if(name)await again(()=>request(window,'/controllers/'+item.id,{method:'PATCH',body:{name}}));
      }},
      {icon:'trash',label:t('삭제','Delete'),danger:true,press:async()=>{
        if(await sureToDelete(twin.room,item.name))await again(async()=>{await request(window,'/controllers/'+item.id,{method:'DELETE'});if(twin.controllerFor()===item.id)twin.useController(twin.model,null);});
      }}],{label:item.name});
  }

  // ---- the stage: target and flown value of the newest test
  async follow(){
    if(!this.twin.tests)await this.twin.loadRecent();
    const test=this.twin.newest;
    if(this.shownTest===(test?.id??''))return;
    this.shownTest=test?.id??'';
    if(!test){this.record=null;this.plain();this.desk.paint();return;}
    try{
      const full=await request(this.desk.window,'/tests/'+test.id),row=full.cases.find(item=>item.status==='done');
      const raw=row?await request(this.desk.window,'/tests/'+test.id+'/cases/'+row.index):null;
      if(this.shownTest!==test.id)return;
      this.record=raw;this.recordName=row?.label??'';
    }catch{this.record=null;this.shownTest=null;}
    if(this.record)this.plot();else this.plain();
    this.desk.paint();
  }
  plain(){
    this.clear();const {t}=this;
    this.pane.dataset.count='1';
    this.pane.replaceChildren(empty(this.desk.document,t('시험 비행 기록 없음','No test flight yet'),{label:t('검증 비행 열기','Open verification'),icon:'forward',press:()=>void this.twin.room.go('check')}));
  }
  plot(){
    this.clear();
    const {t,record}=this,at=Object.fromEntries(record.columns.map((name,i)=>[name,i])),column=key=>key in at?record.rows.map(row=>row[at[key]]):null,x=column('time_s');
    this.graphs=AXES.map(([id,ko,en,flown,target,unit])=>{
      const title=t(ko,en),y=column(flown),goal=column(target),series=[goal&&{name:t('목표','Target'),tone:'target',quiet:true,x,y:goal},{name:t('비행','Flown'),tone:'after',x,y}].filter(Boolean);
      const item=new ClockGraph(this.desk.document,{title,kind:'lines',x:{label:t('시간','Time')+' (s)',name:t('시간','Time'),unit:'s',digits:1},y:{label:title+' ('+unit+')',name:title,unit,digits:1},series});
      item.axis=id;return item;
    });
    this.focus();
  }
  focus(){
    const shown=this.graphs.filter(item=>this.axis==='all'||item.axis===this.axis);
    if(!shown.length)return;
    this.pane.dataset.count=String(shown.length);
    if(shown.length!==this.pane.children.length||shown.some((item,i)=>this.pane.children[i]!==item.node))this.pane.replaceChildren(...shown.map(item=>item.node));
  }
  clear(){for(const item of this.graphs)item.stop();this.graphs=[];}
  destroy(){this.desk.window.clearTimeout(this.timer);this.clear();}
}
