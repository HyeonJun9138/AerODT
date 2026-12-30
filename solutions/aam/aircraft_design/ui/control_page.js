// Step 3 of 기체 설계: the controller. One press searches 30 sets of gains over 320 flights (some seconds, on the server),
// takes the best over and lays the answer of the aircraft before and after over one another. 실행 취소 brings the gains back.
import {num,stages} from '../../aircraft_analysis/ui/instruments.js';
import {button,slider} from '../../../../platform/web/design_system/parts.js';
import {ClockGraph} from './step_graph.js';
import {StepPage} from './step_page.js';
import {alone,fill,gainsOf,sameGains,sameShape,standOf,terms,withAir} from './design_steps.js';

const STANDARD=Object.freeze({response:1,damping:.85,velocity_gain:1.6});
const GAINS=['response','damping','velocity_gain'];
const CONDITIONS=[['height',5,90,1],['wind',-14,14,.5],['elevation',0,4500,10],['temp',-30,50,1]];
const working=job=>job?.status==='queued'||job?.status==='running';

export class ControlPage extends StepPage{
  constructor(host,desk){
    super(host,desk);
    const {t}=desk;
    Object.assign(this,{pair:null,job:null,shown:null,scene:'all',sliders:new Map()});
    this.conditions=withAir({height:20,wind:0},desk);
    this.pane=this.el('div',{class:'am-graphs','data-count':4});host.append(this.pane);
    this.chip=this.el('span',{class:'adt-chip',role:'status'});
    this.again=button(desk.document,{label:t('다시 조정','Tune again'),icon:'redo',size:'s',press:()=>void this.start()});
    this.bar=this.el('div',{class:'fd-progress',role:'progressbar','aria-label':t('제어기 조정','Controller tuning')},this.el('i',{}));
    this.table=this.el('div',{});
    this.build();
  }
  build(){
    const {t,document,design,book}=this.desk,labels=terms(t);
    const section=(title,...rows)=>this.el('section',{},this.el('h3',{text:title}),...rows);
    const row=(key,value,low,high,step,act)=>{
      const part=slider(document,{label:labels[key][0],unit:labels[key][1],min:low,max:high,step,value,edit:true,onInput:next=>act(key,next,false),onChange:next=>act(key,next,true)});
      this.sliders.set(key,part);return part.root;
    };
    fill(this.body,[this.bar,section(t('게인','Gains'),...GAINS.map(key=>row(key,design[key],...book.limits[key],.01,(...args)=>this.typed(...args)))),
      section(t('응답','Response'),this.table),
      section(t('시험 조건','Test conditions'),...CONDITIONS.map(([key,low,high,step])=>row(key,this.conditions[key],low,high,step,(...args)=>this.condition(...args))))]);
  }
  get title(){return this.t('제어기','Controller');}
  // The gains belong to the aircraft as it is: the blue button goes on to the test flights, another study waits in the panel.
  get tuned(){return !this.running&&this.desk.marks?.control==='done';}
  get tools(){return [this.chip.textContent?this.chip:null,this.tuned?this.again:null];}
  get choice(){
    const {t}=this;
    return {label:t('응답','Response'),value:this.scene,items:[{id:'all',label:t('전체','All')},{id:'step',label:t('횡이동','Side step')},{id:'gust',label:t('돌풍','Gust')},
      {id:'landing',label:t('착륙','Landing')},{id:'mission',label:t('전체 임무','Mission')}],onChange:id=>{this.scene=id;this.focus();}};
  }
  get primary(){
    if(this.tuned)return null;
    const {t,desk}=this,ready=desk.stats?.ready!==false;
    return {label:t('제어기 조정','Tune controller'),short:t('조정','Tune'),icon:'tune',busy:!!this.running,disabled:!ready||!desk.book.can_save,reason:ready?t('저장 권한 없음','Saving not allowed'):t('설계 조건 미충족','Design limits not met'),
      press:()=>void this.start()};
  }

  // ---- what is compared
  show(){
    this.visible=true;
    const {design,saved}=this.desk;
    if(this.shown===standOf(this.desk)){
      this.paint();
      if(!this.pair&&!this.running)void this.look();  // the server was away, or the aircraft changed and changed back
      return;
    }
    // The curves of a study stay when only its own gains were applied. Another shape or another aircraft clears them, and a
    // study under way for the one before ends without this page: its result is kept with the aircraft it was made for.
    const alike=this.aircraft===(saved?.root??null)&&sameShape(this.shape,design);
    const known=alike&&this.pair?.after&&(sameGains(this.pair.after.gains,design)||sameGains(this.pair.before.gains,design));
    this.stands();
    if(!alike){this.running=null;this.job=null;}
    if(known){this.paint();return;}
    this.pair=null;
    this.paint();void this.look();
  }
  // From here on the page belongs to the aircraft as it is now.
  stands(){
    const {design,saved}=this.desk;
    this.shown=standOf(this.desk);this.aircraft=saved?.root??null;this.shape={...design};
  }
  // Undone, redone or changed elsewhere while this step is in sight.
  changed(){if(this.visible&&this.shown!==standOf(this.desk))this.show();}
  destroy(){for(const graph of this.graphs??[])graph.stop();}

  // The latest study of this very shape with its curves, or what the controller does now. One that is still under way (the
  // page was loaded again, or another aircraft was looked at) is waited for.
  async look(){
    const {desk}=this,asked=this.shown,here=()=>this.shown===asked&&standOf(desk)===asked;
    const own=desk.saved?desk.studies.filter(job=>job.root===desk.saved.root&&job.current):[];
    const newest=own.find(job=>job.status==='done'),pending=own.find(working);
    if(pending)void alone(this,mine=>this.follow(pending.id,mine));
    try{
      if(newest){
        const kept=await desk.ask('controllers/'+newest.id);
        if(!here())return;
        const pair=this.studied(kept.report,kept.response);
        if(pair&&(sameGains(pair.after.gains,desk.design)||sameGains(pair.before.gains,desk.design))){this.pair=pair;this.paint();return;}
      }
      const now=await this.answer(desk.design);
      if(!here()||this.pair)return;
      this.pair={kind:'now',before:now,after:null};this.paint();
    }catch(error){if(error.name!=='AbortError'&&here())desk.say(error.message,true);}
  }
  async answer(design){
    this.asking?.abort();this.asking=new AbortController();
    const {scenes,response}=await this.desk.ask('response',{design,options:this.conditions},this.asking.signal);
    return {gains:gainsOf(design),scenes:Object.fromEntries(scenes.map(s=>[s.case,s])),response};
  }
  studied(report,response){
    if(!report?.comparisons?.length)return null;
    const side=name=>({scenes:Object.fromEntries(report.comparisons.filter(c=>c[name]).map(c=>[c.case,c[name]])),response:response?.[name]??null});
    const before={...side('before'),gains:gainsOf(report.candidates?.[0]?.gains??STANDARD)};
    const chosen=report.selected?{...side('after'),gains:gainsOf(report.design)}:null;
    return {kind:'study',before,after:chosen??{...before},kept:!chosen,report};
  }

  // ---- the study
  start(){
    const {desk}=this;
    return alone(this,async mine=>{
      const run=this.running;
      if(!await desk.keep()||this.running!==run)return;
      this.stands();
      let study;
      try{study=await desk.ask('qualify',{id:desk.saved.id});}
      catch(error){
        // Another window has saved or deleted this design meanwhile.
        if(error.status!==409||!mine())throw error;
        this.running=null;this.paint();
        await desk.elsewhere();return;
      }
      if(mine())await this.follow(study.id,mine,true);
    });
  }
  // Waits for a study of the server and shows it. One begun here is taken over at once.
  async follow(id,mine,own=false){
    const {desk}=this,{t}=desk;
    for(;;){
      const {jobs}=await desk.ask('controllers');
      if(!mine())return;
      this.job=jobs.find(row=>row.id===id);
      if(!working(this.job))break;
      this.paint();
      await new Promise(done=>desk.window.setTimeout(done,350));
      if(!mine())return;
    }
    if(this.job?.status!=='done')throw Error(t('제어기 조정 실패','Tuning failed'));
    const kept=await desk.ask('controllers/'+id);
    if(!mine())return;
    this.pair=this.studied(kept.report,kept.response);
    await desk.records();
    if(!own||!mine()||!this.pair||this.pair.kept)return;
    if(await desk.adopt(this.pair.after.gains)&&mine())this.stands();
  }

  // ---- gains by hand, the conditions of the response
  typed(key,value,final){
    const {desk}=this;
    if(this.running){this.sliders.get(key).set(desk.design[key]);return;}
    const {pair}=this,base=pair?.kind==='hand'?pair.before:pair?.after&&sameGains(pair.after.gains,desk.design)?pair.after:pair?.before;
    if(base)this.pair={kind:'hand',before:base,after:pair.kind==='hand'?pair.after:null};
    void desk.change({[key]:value},final);
    this.stands();  // the design has them at once, its numbers follow
    if(!base){void this.look();return;}
    void this.answer(desk.design).then(after=>{
      if(this.pair?.kind==='hand'){this.pair.after=after;this.paint();}
    }).catch(()=>{});
  }
  condition(key,value,final){
    this.conditions[key]=value;
    if(!final||this.running)return;
    this.pair=null;void this.look();
  }

  // ---- drawing. A page nobody sees is drawn when it is shown.
  paint(){
    if(this.visible){this.paintState();this.paintTable();this.paintGraphs();this.paintSliders();}
    super.paint();
  }
  paintSliders(){
    const {desk}=this,held=desk.document.activeElement;
    for(const [key,part] of this.sliders){
      part.enable(!this.running);
      if(!part.root.contains(held)||this.running)part.set(Number(Number(desk.design[key]??this.conditions[key]).toFixed(3)));
    }
  }
  paintState(){
    const {t,design}=this.desk,{pair}=this,progress=this.job?.progress,share=progress?.total?progress.completed/progress.total:null;
    const applied=pair?.kind==='study'&&!pair.kept&&sameGains(pair.after.gains,design);
    const [tone,text]=this.running?['info',this.job?.status==='queued'?t('대기','Waiting'):share==null?t('준비 중','Preparing'):Math.round(100*share)+' %']:
      this.desk.stats?.ready===false?['caution',t('설계 조건 미충족','Design limits not met')]:applied?['ok',t('조정됨','Tuned')]:pair?.kept?['idle',t('현재 게인 유지','Gains kept')]:
      this.desk.marks?.control==='again'?['caution',t('다시 조정 필요','Tune again')]:['idle',''];
    this.chip.dataset.tone=tone;if(this.chip.textContent!==text)this.chip.textContent=text;
    this.bar.hidden=!this.running;
    this.bar.firstChild.style.width=100*(share??0)+'%';
  }
  paintTable(){
    const {t,design}=this.desk,{pair}=this,before=pair?.before,after=pair?.kept?null:pair?.after,names=stages(t);
    const now=after&&sameGains(after.gains,design)?2:1;
    const value=(side,read,digits)=>{const v=side?read(side):null;return v==null||!Number.isFinite(v)?'':num(v,digits);};
    const row=(name,unit,digits,read)=>[name,value(before,read,digits),value(after,read,digits),unit];
    const rows=[row(t('상승 시간','Rise time'),'s',2,s=>s.response?.rise_s),row(t('오버슈트','Overshoot'),'%',1,s=>s.response?.overshoot_pct),
      row(t('정착 시간','Settling time'),'s',2,s=>s.response?.settling_s),row(t('최대 자세각','Peak attitude'),'°',1,s=>s.scenes.step?.peak_deg),
      row(t('롤 각속도','Roll rate'),'°/s',1,s=>s.scenes.step?.bank_rate_rms_dps),row(t('모터 포화','Motor saturation'),'%',1,s=>100*s.scenes.step?.saturation_fraction),
      row(t('돌풍 고도 편차','Height error in a gust'),'cm',2,s=>100*s.scenes.gust?.height_rms_m)];
    const checks=pair?.kind==='study'?pair.report.checks??[]:[],failed=checks.filter(c=>!c.passed);
    const text=JSON.stringify([rows,now,checks.length,failed.length]);
    if(this.told===text)return;
    this.told=text;
    const head=after?['',t('조정 전','Before'),t('조정 후','After'),'']:['',t('현재','Now'),''];
    const cells=after?rows:rows.map(([name,value,,unit])=>[name,value,unit]);
    const table=this.el('table',{class:'fd-table'},this.el('thead',{},this.el('tr',{},...head.map((word,i)=>this.el('th',{text:word,class:i&&i<head.length-1?'fd-n':'','data-now':after&&i===now?'':null})))),
      this.el('tbody',{},...cells.map(([name,...values])=>this.el('tr',{},this.el('th',{scope:'row',text:name}),...values.map((word,i)=>this.el('td',{text:word,class:i<values.length-1?'fd-n':'fd-u','data-now':after&&i+1===now?'':null}))))));
    fill(this.table,[table,checks.length?this.el('div',{class:'adt-line'},this.el('span',{text:t('시험 비행 통과','Test flights passed')}),this.el('b',{text:(checks.length-failed.length)+' / '+checks.length,
      title:failed.map(c=>names[c.case]??c.case).join(', ')||null})):null]);
  }
  paintGraphs(){
    const {t,document,design}=this.desk,{pair,pane}=this;
    const scenes=[
      ['step',t('횡이동 응답','Side step'),t('횡속도','Lateral speed'),'m/s'],
      ['gust',t('돌풍','Gust'),t('횡변위','Lateral displacement'),'m'],
      ['landing',t('수직 착륙','Vertical landing'),t('상승률','Climb rate'),'m/s'],
      ['mission',t('전체 임무','Full mission'),t('전진 속도','Forward speed'),'m/s'],
    ].filter(([scene])=>pair?.before.scenes[scene]);
    if(!scenes.length){pane.dataset.empty='';return;}
    delete pane.dataset.empty;
    const after=pair.kept?null:pair.after,text=JSON.stringify([pair.kind,pair.before.gains,after?.gains,scenes.length,after&&sameGains(after.gains,design),this.conditions.height,this.conditions.wind,this.conditions.elevation,this.conditions.temp]);
    if(this.curves===text)return;
    this.curves=text;
    const spec=([scene,title,name,unit])=>{
      const curve=(side,label,tone,column,quiet=false)=>({name:label,tone,quiet,x:side.plot.map(p=>p[0]),y:side.plot.map(p=>p[column])});
      const first=pair.before.scenes[scene],then=after?.scenes?.[scene];
      return {title,kind:'lines',x:{label:t('시간','Time')+' (s)',name:t('시간','Time'),unit:'s',digits:1},
        y:{label:name+' ('+unit+')',name,unit,digits:2},
        series:[curve(first,t('목표','Target'),'target',2,true),curve(first,then?t('조정 전','Before'):t('현재','Now'),then?'before':'after',1),...(then?[curve(then,t('조정 후','After'),'after',1)]:[])]};
    };
    if(this.graphs?.length===scenes.length){scenes.forEach((scene,i)=>this.graphs[i].draws(spec(scene)));return;}
    for(const graph of this.graphs??[])graph.stop();
    this.graphs=scenes.map(scene=>new ClockGraph(document,spec(scene)));
    this.graphs.forEach((graph,i)=>graph.node.dataset.scene=scenes[i][0]);
    pane.replaceChildren(...this.graphs.map(graph=>graph.node));this.focus();
  }
  // One response over the whole stage, or all of them beside each other.
  focus(){
    for(const {node} of this.graphs??[])node.hidden=this.scene!=='all'&&node.dataset.scene!==this.scene;
    this.pane.dataset.count=this.scene==='all'?4:1;
  }
}
