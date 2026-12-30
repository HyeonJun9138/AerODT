// Step 4 of 기체 설계 for the reference aircraft: flights from 잠실 to the chosen vertiport under conditions that are set here,
// many at once as data or one after the other on the screen. Three faces of one page: the conditions with the height profile
// on the stage, the run with how far every flight is, the results with their figures and graphs.
import {TestSetup} from '../../aircraft_analysis/ui/vehicle_vdt/test_setup.js';
import {TestResults,caseOutcome,conditionNotes} from '../../aircraft_analysis/ui/vehicle_vdt/test_results.js';
import {PALETTE} from '../../aircraft_analysis/ui/vehicle_vdt/series_plot.js';
import {API,duration,number,request} from '../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {button,openMenu,picker,reading,segmented} from '../../../../platform/web/design_system/parts.js';
import {StepPage} from './step_page.js';
import {fill} from './design_steps.js';
import {sureToDelete} from './aircraft_menu.js';

const FLIGHT_CSS=new URL('../../aircraft_analysis/ui/vehicle_vdt/flight_sim.css',import.meta.url).href;
const ENGINES={python:['기본','Standard'],kfds:['정밀','Fine'],vdt_dynamic:['신규 동역학','New dynamics']};
const when=(value,lang)=>{const at=new Date(value);return Number.isFinite(at.getTime())?new Intl.DateTimeFormat(lang==='en'?'en-US':'ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(at):'';};

// The conditions of the desk, laid out for the panel: the profile stands on the stage, every part of the flight is open.
class Conditions extends TestSetup{
  constructor(options,page){super(options);this.page=page;}
  renderCondition(){
    this.condition??=this.kit.el('div');
    super.renderCondition();
    const {page}=this,{t}=page;
    if(!this.selected)return;
    for(const hint of [...this.condition.querySelectorAll('.fs-hint')]){const label=hint.closest('.fs-field__label');if(label)label.title=hint.title;hint.remove();}
    for(const part of this.parts.children){part.hidden=false;part.firstChild.className='fd-part-name';}
    const words=[...this.condition.querySelectorAll('.fs-presets button')];
    this.sheet={presets:words,procedures:this.profile.querySelector('.fs-procedures'),parts:this.parts,wind:this.weather.querySelector('.fs-wind__fields')};
    page.stands(this.figure,this.rose);
  }
  selectArea(){}
  selectPart(id){this.activePart=id;if(this.figure)this.figure.dataset.phase=id;if(this.parts&&this.page?.ready)[...this.parts.children][['takeoff','conversion','cruise','return','arrival'].indexOf(id)]?.scrollIntoView({block:'nearest',behavior:'smooth'});}
  repaint(rows=false,key,focus='select'){
    this.renderCondition();this.page.paint();
    if(key)this.page.body.querySelector(`[data-key="${key}"]`)?.querySelector(focus)?.focus({preventScroll:true});
  }
  changed(key){
    if(['height_shape','wind.kind','departure_procedure','arrival_procedure'].includes(key)){this.repaint(false,key);return;}
    if(key.startsWith('wind.'))this.paintRose();else this.paintFigure();
    this.page.count();
  }
  updateRow(){this.page?.count();}
  paintCount(){this.page?.count();}
  modelChanged(){}
}

class Results extends TestResults{
  constructor(options,page){super(options);this.page=page;}
  updateExportTools(){this.page.paint();}
  ask(){return sureToDelete(this.page.twin.room,this.test.name).then(yes=>yes?0:1);}
  paint(focus=null,tick=false){
    const {page}=this;
    this.clearPlots();
    page.passed(this.test);
    if(this.test.cases.filter(item=>item.status==='done').length<2&&this.tab==='compare')this.tab='figures';
    this.view=this.kit.el('div','fs-results__view');this.readout=this.kit.el('span','fs-results__readout');
    this.root.replaceChildren(this.view);
    page.paint();
    if(focus!=null)page.body.querySelector(`[data-case="${focus}"] ${tick?'input':'button'}`)?.focus({preventScroll:true});
    if(this.selected==null){this.view.append(this.kit.el('p','adt-empty',page.t('완료된 시험 없음','No finished flight')));return;}
    if(this.tab==='figures')void this.paintFigures();else if(this.tab==='graphs')void this.paintGraphs();else this.paintCompare();
  }
}

export class ReferenceCheck extends StepPage{
  constructor(host,desk,twin){
    super(host,desk);
    Object.assign(this,{twin,face:'plan',area:'route'});
    const {document,t}=desk;
    if(![...document.head.children].some(node=>node.href===FLIGHT_CSS)){const sheet=this.el('link',{rel:'stylesheet',href:FLIGHT_CSS});document.head.prepend(sheet);}
    this.stage=this.el('div',{class:'fd-check'});host.append(this.stage);
    this.numbers={count:reading(document,t('시험 수','Flights'),t('건','')),time:reading(document,t('예상 시간','Expected time'))};
    this.mode=segmented(document,{size:'s',label:t('실행 방식','How it runs'),value:'data',items:[{id:'data',label:t('데이터만','Data only')},{id:'visual',label:t('3D 화면','3D view')}],onChange:id=>{this.setup.mode=id;this.count();}});
    this.again=button(document,{label:t('새 시험','New test'),icon:'plus',size:'s',press:()=>this.turnTo('plan')});
    this.past=button(document,{label:t('지난 결과','Earlier results'),icon:'history',iconOnly:true,size:'s',press:event=>this.history(event.currentTarget)});
    this.files=button(document,{label:t('결과 파일','Result files'),icon:'download',iconOnly:true,size:'s',press:event=>this.fileMenu(event.currentTarget)});
    this.stop=button(document,{label:t('중단','Stop'),icon:'stop',size:'s',press:()=>void this.halt()});
    this.bar=this.el('div',{class:'fd-progress',role:'progressbar'},this.el('i',{}));
  }
  get title(){return this.face==='results'?this.t('시험 결과','Results'):this.t('검증 비행','Verification');}
  get tabs(){const {t}=this;return this.face==='plan'?[{id:'route',label:t('비행 경로','Flight path')},{id:'wind',label:t('바람','Wind')},{id:'craft',label:t('계산','Calculation')}]:null;}
  get tab(){return this.area;}
  turn(id){this.area=id;this.paint();}
  get tools(){
    const earlier=this.twin.own.length?this.past:null;
    return this.face==='run'?[this.stop]:this.face==='results'?[this.again,earlier,this.results?.test?this.files:null]:[earlier];
  }
  get strip(){return this.face==='plan'&&this.setup?[this.numbers.count.root,this.numbers.time.root,this.mode.root]:[];}
  get choice(){
    if(this.face!=='results'||!this.results?.test)return null;
    const {t}=this,several=this.results.test.cases.filter(item=>item.status==='done').length>1;
    return {label:t('결과 보기','Results view'),value:this.results.tab,items:[{id:'figures',label:t('비행 지표','Figures')},{id:'graphs',label:t('그래프','Graphs')},...(several?[{id:'compare',label:t('조건 비교','Compare')}]:[])],
      onChange:id=>{this.results.tab=id;this.results.paint();}};
  }
  get primary(){
    const {t}=this;
    if(this.face==='results')return null;
    const wrong=this.problem();
    return {label:t('시험 시작','Start test'),short:t('시작','Start'),icon:'start',busy:this.face==='run'||!!this.starting,disabled:!!wrong,reason:wrong,press:()=>void this.start()};
  }

  show(){
    this.visible=true;
    if(!this.setup){
      this.setup=new Conditions({kit:this.twin.kit,window:this.desk.window,studio:this.twin},this);
      this.setup.renderCondition();this.ready=true;
    }
    if(this.face==='results'&&this.twin.testId)this.stage.replaceChildren(this.results.render(this.twin.testId));
    if(this.face==='run')void this.poll();
    void this.twin.controllerPanel.load().catch(()=>{});
    this.paint();
  }
  hide(){super.hide();this.desk.window.clearTimeout(this.timer);}
  leave(){this.land();this.results?.leave();this.setup?.destroy();if(this.setup)this.setup=null;}
  turnTo(face){
    this.desk.window.clearTimeout(this.timer);
    if(this.face==='results'&&face!=='results')this.results?.leave();
    this.face=face;
    if(face==='results'){
      this.results??=new Results({kit:this.twin.kit,window:this.desk.window,studio:this.twin},this);
      this.stage.replaceChildren(this.results.render(this.twin.testId));
    }else this.stands(this.setup.figure,this.setup.rose);
    this.paint();
  }
  // The height profile fills the stage; the wind rose stands with the values of the wind.
  stands(figure,rose){
    if(this.face==='results'||!figure)return;
    this.stage.replaceChildren(this.el('div',{class:'fd-profile'},figure,this.legend??=this.legendRow()));this.rose=rose;
  }
  legendRow(){
    const {t}=this;
    return this.el('div',{class:'fs-legend'},...[['rotor','로터 비행','Rotor-borne'],['transition','전환 중','Converting'],['wing','고정익','Wing-borne']].map(([id,ko,en])=>this.el('span',{'data-carry':id,text:t(ko,en)})));
  }

  // ---- the panel
  paint(){
    if(this.visible&&this.setup){
      if(this.face==='plan')this.drawPlan();else if(this.face==='run')this.drawRun();else this.drawResults();
      this.count();
    }
    super.paint();
  }
  problem(){
    const {t,setup}=this;
    if(!setup)return null;
    const wrong=setup.rows.find(row=>row.invalidNumbers.size),total=setup.total(),{max_cases}=setup.limits;
    return wrong?t('조건 '+(setup.rows.indexOf(wrong)+1)+' 입력 확인','Check condition '+(setup.rows.indexOf(wrong)+1)):total>max_cases?t('한 번에 '+max_cases+'건까지','At most '+max_cases+' flights'):null;
  }
  count(){
    const {setup,t}=this;
    if(!setup||!this.visible||this.face!=='plan')return;
    const seconds=setup.expectedSeconds();
    this.numbers.count.set(String(setup.total()));
    this.numbers.time.set(!seconds?'–':seconds<60?t('1분 미만','< 1 min'):this.desk.lang==='en'?Math.round(seconds/60)+' min':duration(Math.max(1,seconds)));
    for(const row of this.rowNodes??[])row.note.textContent=this.summary(row.row);
    const wrong=this.problem()??'';
    if(this.wrong!==wrong){this.wrong=wrong;this.desk.paint();}
  }
  summary(row){
    const {setup,t}=this,list=key=>setup.rowValues(row,key).join(', '),speeds=setup.rowValues(row,'wind.speed_mps'),flights=setup.combinations(row)*row.repeats;
    if(row.invalidNumbers.size)return t('입력 확인','Check input');
    return [list('cruise_altitude_m')+' m',list('cruise_speed_mps')+' m/s',speeds.every(v=>v===0)?t('무풍','Calm'):t('바람 ','Wind ')+speeds.join(', ')+' m/s',flights>1?t(flights+'건',flights+' flights'):''].filter(Boolean).join(' / ');
  }
  nameOf(row){return row.name===`조건 ${row.number}`?this.t('조건 ','Condition ')+row.number:row.name;}
  drawPlan(){
    const {setup,t,desk}=this,{document}=desk,kit=setup.kit,row=setup.selected;
    this.rowNodes=[];
    const conditions=setup.rows.map((item,i)=>{
      const note=this.el('span',{text:this.summary(item)}),pick=this.el('button',{type:'button',class:'fd-part fd-two','aria-pressed':String(item===row)},this.el('b',{text:this.nameOf(item)}),note);
      pick.onclick=()=>{if(setup.selected!==item){setup.selected=item;setup.repaint();}};
      this.rowNodes.push({row:item,note});
      return this.el('div',{class:'fd-row'},pick,setup.rows.length>1?button(document,{icon:'close',iconOnly:true,size:'s',label:t('조건 '+(i+1)+' 삭제','Remove condition '+(i+1)),press:()=>{setup.removeCondition(item);setup.repaint();}}):null);
    });
    const add=button(document,{label:t('추가','Add'),icon:'plus',size:'s',press:()=>{setup.addCondition();setup.repaint();}});
    const list=this.el('section',{},this.el('h3',{text:t('시험 조건','Conditions')},add),this.el('div',{class:'fd-list'},...conditions));
    const {sheet}=setup;let part=[];
    if(this.area==='route')part=[this.route(),sheet.presets.length?this.el('div',{class:'fd-chips'},...sheet.presets):null,sheet.procedures,sheet.parts];
    else if(this.area==='wind')part=[this.el('div',{class:'fd-rose'},this.rose),sheet.wind];
    else part=[this.craft()];
    fill(this.body,this.area==='craft'?part:[list,...part]);
  }
  route(){
    const {setup,t,desk}=this,{document}=desk,row=setup.selected,routes=desk.window&&this.twin.catalog.test.routes;
    const repeat=this.el('input',{type:'number',min:1,max:setup.limits.max_repeats,step:1,'aria-label':t('반복 횟수','Repeats')});repeat.value=String(row.repeats);
    repeat.onchange=()=>{row.repeats=Math.max(1,Math.min(setup.limits.max_repeats,Math.round(Number(repeat.value)||1)));repeat.value=String(row.repeats);this.count();};
    const name=this.el('input',{type:'text',class:'adt-input',maxlength:80,'aria-label':t('조건 이름','Condition name')});name.value=this.nameOf(row);
    name.onchange=()=>{const next=name.value.trim();row.name=next&&next!==this.nameOf(row)?next:next?row.name:`조건 ${row.number}`;this.paint();};
    const {route}=setup,names=setup.routeNames;
    return this.el('section',{class:'fd-plain'},
      setup.destinations.length>1?picker(document,{label:t('도착','To'),value:setup.destination,options:setup.destinations.map(id=>({value:id,label:routes[id].destination_name})),onChange:id=>{setup.destination=id;setup.repaint();}}).root
        :this.el('div',{class:'adt-line'},this.el('span',{text:t('도착','To')}),this.el('b',{text:names.destination})),
      this.el('div',{class:'adt-line'},this.el('span',{text:t('거리','Distance')}),this.el('b',{text:(route.length_m/1000).toFixed(1)},this.el('small',{text:'km'}))),
      this.el('div',{class:'adt-line'},this.el('span',{text:t('조건 이름','Condition name')}),name),
      this.el('div',{class:'adt-line'},this.el('span',{text:t('반복 횟수','Repeats')}),this.el('span',{class:'adt-number'},repeat)));
  }
  // What calculates the flight. The controller is chosen in step 3.
  craft(){
    const {setup,t,desk,twin}=this,{document}=desk,{catalog,models}=twin,chosen=twin.controllerPanel.chosen();
    const ways=['python',...(catalog.kfds_available?['kfds']:[]),...(catalog.vdt_dynamic_available?['vdt_dynamic']:[])];
    const fixed=(label,value)=>this.el('div',{class:'adt-line'},this.el('span',{text:label}),this.el('b',{text:value}));
    const title=this.el('input',{type:'text',class:'adt-input',maxlength:80,'aria-label':t('시험 이름','Test name'),placeholder:t('KP-2A 시험','KP-2A test')});title.value=setup.name;title.oninput=()=>{setup.name=title.value;};
    return this.el('section',{class:'fd-plain'},this.el('div',{class:'adt-line'},this.el('span',{text:t('시험 이름','Test name')}),title),
      fixed(t('기체 설정','Set-up'),twin.name||t('기본 설정','Standard')),fixed(t('제어기','Controller'),chosen?.name??t('기본 제어기','Standard')),
      ways.length>1?picker(document,{label:t('동역학 모델','Dynamics model'),value:setup.powertrain,options:ways.map(id=>({value:id,label:t(...ENGINES[id])})),onChange:id=>{setup.powertrain=id;this.paint();}}).root:null,
      setup.powertrain!=='vdt_dynamic'&&(models.setup.aero===models.model||models.setup.aerodb)?picker(document,{label:t('공력 보정','Aerodynamic trim'),value:setup.aeroSetup,options:[{value:'flight_trim',label:t('자동','Automatic')},{value:'source',label:t('없음','None')}],onChange:id=>{setup.aeroSetup=id;}}).root:null);
  }

  // ---- flying
  async start(){
    const {setup,twin,desk,t}=this,{models}=twin;
    if(!setup.canStart()||this.starting||twin.busy)return;
    this.starting=true;this.desk.paint();
    try{
      await twin.keep();
      const wanted=setup.request(),visual=wanted.mode==='visual',body={model:twin.model,setup:JSON.parse(JSON.stringify(models.setup)),controller:twin.controllerFor(),...wanted};
      const receipt=visual?await models.preview(body.setup):null;
      const test=await request(desk.window,'/tests',{method:'POST',body});
      twin.testId=test.id;this.begun={id:test.id,stand:twin.stand};
      if(test.mode==='visual')await this.fly(test,receipt??await models.preview(body.setup),body);
      else{this.test=null;this.turnTo('run');void this.poll();}
    }catch(error){if(!desk.signal.aborted)desk.say(error.message,true);}
    this.starting=false;this.desk.paint();
  }
  async poll(){
    const {window}=this.desk,{twin}=this,id=twin.testId;
    window.clearTimeout(this.timer);
    let test;
    try{test=await request(window,'/tests/'+id);this.missed=0;}
    catch(error){
      if(this.face!=='run'||twin.testId!==id||!this.visible)return;
      if((error.status>=400&&error.status<500)||++this.missed>5){this.desk.say(error.message,true);this.turnTo('plan');return;}
      this.timer=window.setTimeout(()=>void this.poll(),2000);return;
    }
    if(this.face!=='run'||twin.testId!==id||!this.visible)return;
    this.test=test;
    if(test.status==='running'){this.paint();this.timer=window.setTimeout(()=>void this.poll(),700);return;}
    void twin.loadRecent();this.turnTo('results');
  }
  // Every flight of the test that was started here has passed: the aircraft as it stood is verified.
  passed(test){
    if(this.begun?.id!==test.id||!test.cases.every(item=>item.status==='done'&&item.outcome==='passed'))return;
    this.twin.verify(this.begun.stand);this.begun=null;
  }
  async halt(){try{await request(this.desk.window,'/tests/'+this.twin.testId+'/stop',{method:'POST'});}catch(error){this.desk.say(error.message,true);}}
  drawRun(){
    const {t,test,desk}=this,stages=Object.fromEntries(this.twin.catalog.test.record.stages.map(item=>[item.id,desk.lang==='en'&&item.name_en||item.name]));
    const total=test?.cases.length??0,progress=test?.progress??{share:0,done:0,total},share=Math.round(progress.share*100);
    this.bar.firstChild.style.width=share+'%';this.bar.setAttribute('aria-valuenow',String(share));this.bar.setAttribute('aria-label',t('시험 진행','Progress'));
    const left=progress.eta_s>=10?t('남은 시간 약 '+duration(progress.eta_s),Math.ceil(progress.eta_s)+' s left'):'';
    fill(this.body,[this.el('section',{class:'fd-tuning'},this.bar,this.el('div',{class:'adt-line'},this.el('span',{text:left||t('계산 중','Calculating')}),this.el('b',{text:progress.done+' / '+total}))),
      this.el('div',{class:'fd-list'},...(test?.cases??[]).map(item=>{
        const word=caseOutcome(item,test.status),live=word==='진행 중'||progress.stages?.[item.index];
        return this.el('div',{class:'fd-part'},this.el('b',{text:(item.index+1)+'. '+item.label}),item.status==='done'?this.chip(item,test):this.el('span',{text:live?stages[progress.stages?.[item.index]]??t('비행 중','Flying'):t('대기','Waiting')}));
      }))]);
  }
  chip(item,test){
    const {t}=this,word=caseOutcome(item,test.status),[tone,text]={통과:['ok',t('통과','Pass')],실패:['danger',t('미달','Fail')],중단:['caution',t('중단','Stopped')],'계산 오류':['danger',t('계산 오류','Error')],'진행 중':['info',t('진행 중','Running')]}[word]??['idle',t('미실행','Not flown')];
    return this.el('span',{class:'adt-chip','data-tone':tone,text});
  }

  // ---- the results
  drawResults(){
    const {results,t,desk}=this,test=results?.test;
    if(!test){fill(this.body,[]);return;}
    const {document}=desk,notes=conditionNotes(test.cases,desk.lang==='en'),order=[...results.compared],stage=results.stageNames,done=test.cases.filter(item=>item.status==='done').length;
    const passed=test.cases.filter(item=>item.status==='done'&&item.outcome==='passed').length;
    const waiting=test.cases.filter(item=>item.status!=='done'||item.failure==='stopped').map(item=>item.index);
    const rows=test.cases.map((item,i)=>{
      const at=order.indexOf(item.index),failed=caseOutcome(item,test.status)==='실패',note=[failed?[stage[item.failed_stage],item.failure_name].filter(Boolean).join(', '):'',notes[i]].filter(Boolean).join(' / ');
      const pick=this.el('button',{type:'button',class:'fd-part'+(note?' fd-two':''),'aria-pressed':String(item.index===results.selected),disabled:item.status==='done'?null:''},this.el('b',{text:(item.index+1)+'. '+item.label}),note?this.el('span',{text:note}):null,this.chip(item,test));
      pick.onclick=()=>{results.prefer(item.index);results.paint(item.index);};
      let tick=null;
      if(done>1){
        tick=this.el('input',{type:'checkbox','aria-label':t((item.index+1)+'번 함께 보기','Compare '+(item.index+1)),title:t('함께 보기','Compare'),disabled:item.status==='done'?null:''});
        tick.checked=at>=0;if(at>=0)tick.style.accentColor=PALETTE[at%PALETTE.length];
        tick.onchange=()=>{
          if(tick.checked){if(results.compared.size>=6){tick.checked=false;return;}results.compared.add(item.index);}
          else if(results.compared.size>1)results.compared.delete(item.index);else{tick.checked=true;return;}
          if(!results.compared.has(results.selected))results.selected=[...results.compared][0];
          results.paint(item.index,true);
        };
      }
      return this.el('div',{class:'fd-row','data-case':item.index},pick,tick);
    });
    const line=(label,value)=>this.el('div',{class:'adt-line'},this.el('span',{text:label}),this.el('b',{text:value})),route=results.analysis.route;
    fill(this.body,[this.el('section',{class:'fd-plain'},line(t('시험','Test'),test.name),route?.destination_name?line(t('경로','Route'),route.origin_name+' → '+route.destination_name):null,
      line(t('제어기','Controller'),test.controller?.name??t('기본 제어기','Standard')),line(t('통과','Passed'),passed+' / '+test.cases.length)),
      waiting.length&&test.status!=='running'?button(document,{label:t('남은 시험 '+waiting.length+'건 계산','Calculate the remaining '+waiting.length),icon:'start',press:()=>void results.resume(waiting)}):null,
      this.el('div',{class:'fd-list'},...rows)]);
  }
  history(anchor){
    const {t,twin,desk}=this;
    openMenu(anchor,twin.own.slice(0,60).map(test=>({label:test.name+' ('+when(test.created_at,desk.lang)+')',hint:test.passed+' / '+test.cases,checked:test.id===twin.testId&&this.face==='results',
      press:()=>{twin.testId=test.id;if(test.status==='running'){this.test=null;this.turnTo('run');void this.poll();}else this.turnTo('results');}})),{label:t('지난 결과','Earlier results'),align:'end',className:'fd-past'});
  }
  fileMenu(anchor){
    const {t,results,twin}=this,{test,selected}=results,save=format=>{results.exportFormat=format;void results.saveAll();},off=results.exportJob?{disabled:true,reason:t('파일 만드는 중','Making the file')}:{};
    openMenu(anchor,[{icon:'download',label:t('요약 CSV','Summary CSV'),press:()=>twin.kit.download(API+'/tests/'+test.id+'/summary.csv')},
      selected==null?null:{icon:'download',label:t('선택한 비행 CSV','Chosen flight CSV'),press:()=>twin.kit.download(API+'/tests/'+test.id+'/cases/'+selected+'/csv')},
      {icon:'download',label:t('전체 시계열 CSV','All time series CSV'),...off,press:()=>save('csv')},{icon:'download',label:t('전체 기록 JSON','All records JSON'),...off,press:()=>save('json')},
      'rule',{icon:'trash',label:t('시험 삭제','Delete test'),danger:true,press:()=>void results.remove(anchor)}],{label:t('결과 파일','Result files'),align:'end'});
  }

  // ---- a test on the screen: the flight room lies over the page until its last flight has landed
  async fly(test,receipt,body){
    const {desk,twin,t}=this,{room}=twin,{document,window}=desk,frame=room.host.studioFrame;
    const box=this.flightBox=this.el('div',{class:'fd-test-flight'}),cover=this.el('div',{class:'fd-cover',role:'status'},this.el('p',{text:t('비행 화면 준비 중','Preparing the flight')}),this.el('div',{class:'fd-progress','data-open':''},this.el('i',{})),button(document,{label:t('취소','Cancel'),press:()=>this.land()}));
    room.root.append(box,cover);this.cover=cover;
    const here=()=>this.flightBox===box&&!desk.signal.aborted;
    try{
      const [{DroneStudio}]=await Promise.all([import('../../flight_simulation/ui/drone_studio.js'),this.engine()]);
      if(!here())return;
      if(frame){
        room.flying=true;
        frame.bar.set({doc:null,views:null,state:null,tools:[],menu:null,second:null,primary:null});
        frame.back?.(t('검증 비행','Verification'),()=>this.land());box.studioFrame=frame;
      }
      const {catalog}=twin,site=test.site,full=site?{...catalog,site,models:catalog.models.map(model=>({...model,heading_deg:site.heading_deg}))}:catalog;
      const flight=await new DroneStudio({document,window,host:box,family:'vdt',onConfigure:()=>this.land(),prepared:{setup:body.setup,receipt,site,controller:body.controller,catalog:full,exterior:twin.exterior,flightUrl:API+'/flight',
        test:{id:test.id,cases:test.cases.map(({index,label,plan,wind})=>({index,label,plan,wind})),finished:()=>{this.land();this.turnTo('results');void twin.loadRecent();},compute:()=>void twin.computeRest()}}}).start();
      if(!here()){flight.destroy();return;}
      this.flight=flight;
      await flight.prepare(share=>{if(here()){cover.children[1].removeAttribute('data-open');cover.children[1].firstChild.style.width=Math.round(share*100)+'%';}});
      if(!here())return;
      cover.remove();box.dataset.ready='';flight.beginTest();
    }catch(error){if(here()){this.land();desk.say(error.message,true);}}
  }
  // The engine of the map comes with the program. A page opened by its address runs without it until a test is watched.
  engine(){
    const {window,document}=this.desk;
    if(window.Cesium)return null;
    return this.fetched??=import('../../../../platform/web/startup_resources.js').then(({loadStartupEngine,loadStartupStylesheet})=>
      Promise.all([loadStartupEngine({document}),loadStartupStylesheet({document})])).catch(error=>{this.fetched=null;throw error;});
  }
  land(){
    if(!this.flightBox&&!this.flight)return;
    const {room}=this.twin;
    this.flight?.destroy();this.flight=null;this.cover?.remove();this.flightBox?.remove();this.flightBox=null;
    if(room.flying){room.flying=false;room.redress();}
  }
  destroy(){this.land();this.leave();this.desk.window.clearTimeout(this.timer);this.results?.destroy();}
}
