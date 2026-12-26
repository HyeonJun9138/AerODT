// Step 3 of 설계: the controller. One press searches 30 sets of gains over 320 flights (some seconds, on the server) and lays
// the answer of the aircraft before and after over one another. What is shown stays after it has been applied.
import {num,smart,fold,inputs,stages,escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';
import {iconSvg} from '../../../../platform/web/shell/icons.js';
import {ClockGraph,table} from './step_graph.js';
import {alone,gainsOf,pressedOnce,sameGains,sameShape,standOf,withAir} from './design_steps.js';

const STANDARD=Object.freeze({response:1,damping:.85,velocity_gain:1.6});
const GAINS=[['response','×',.01],['damping','',.01],['velocity_gain','1/s',.01]];
const working=job=>job?.status==='queued'||job?.status==='running';

export class ControlPage{
  constructor(host,desk){
    Object.assign(this,{host,desk,pair:null,job:null,shown:null});
    this.conditions=withAir({height:20,wind:0},desk);
    const {document,t}=desk;
    this.root=document.createElement('section');this.root.className='fd-two fd-control';
    this.root.innerHTML=`<div class="fd-graphs"></div>
      <aside class="fd-card"><header><h2>${t('제어기','Controller')}</h2><span class="fd-chip" role="status"></span></header>
        <div class="fd-card__body"><div class="fd-tables"></div><div class="fd-folds"></div></div>
        <footer></footer></aside>`;
    host.append(this.root);
    const opts={signal:desk.signal},once=pressedOnce();
    this.root.addEventListener('click',event=>{
      const act=event.target.closest('[data-control]');
      if(act&&!act.disabled&&once(event))void this[act.dataset.control]();
    },opts);
    this.root.addEventListener('input',event=>this.typed(event.target,false),opts);
    this.root.addEventListener('change',event=>this.typed(event.target,true),opts);
  }
  find(css){return this.root.querySelector(css);}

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
    const same=this.aircraft===(saved?.root??null)&&sameShape(this.shape,design);
    const applied=same&&this.pair?.kind==='study'&&sameGains(this.pair.after.gains,design);
    this.stands();
    if(!same){this.running=null;this.job=null;}
    if(applied){this.paint();return;}
    this.pair=null;
    this.paint();void this.look();
  }
  // From here on the page belongs to the aircraft as it is now.
  stands(){
    const {design,saved}=this.desk;
    this.shown=standOf(this.desk);this.aircraft=saved?.root??null;this.shape={...design};
  }
  hide(){this.visible=false;}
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
  studied(report,response,kind='study'){
    if(!report?.comparisons?.length)return null;
    const side=name=>({scenes:Object.fromEntries(report.comparisons.filter(c=>c[name]).map(c=>[c.case,c[name]])),response:response?.[name]??null});
    const before={...side('before'),gains:gainsOf(report.candidates?.[0]?.gains??STANDARD)};
    const chosen=report.selected?{...side('after'),gains:gainsOf(report.design)}:null;
    return {kind,before,after:chosen??{...before},kept:!chosen,report};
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
        await desk.elsewhere(this.find('[data-control="start"]'));return;
      }
      if(mine())await this.follow(study.id,mine);
    });
  }
  // Waits for a study of the server and shows it.
  async follow(id,mine){
    const {desk}=this,{t}=desk;
    for(;;){
      const {jobs}=await desk.ask('controllers');
      if(!mine())return;
      this.job=jobs.find(row=>row.id===id);
      if(!working(this.job))break;
      this.paintState();
      await new Promise(done=>desk.window.setTimeout(done,350));
      if(!mine())return;
    }
    if(this.job?.status!=='done')throw Error(t('튜닝 계산 실패','Tuning failed'));
    const kept=await desk.ask('controllers/'+id);
    if(!mine())return;
    this.pair=this.studied(kept.report,kept.response);
    await desk.records();
  }
  async apply(){
    const {desk,pair,aircraft}=this;
    if(!pair?.after||pair.kept)return;
    this.applying=true;this.paint();
    try{
      if(await desk.adopt(pair.after.gains)&&desk.saved?.root===aircraft)this.stands();
    }finally{this.applying=false;this.paint();}
  }
  quick(){
    const {desk}=this;
    return alone(this,async mine=>{
      const study=await desk.ask('tune',{design:desk.design,options:this.conditions},desk.signal,event=>{
        if(mine()){this.job={status:'running',progress:event};this.paintState();}});
      if(mine())this.pair=this.studied(study,study.response,'quick');
    });
  }

  // ---- gains by hand, conditions of the quick comparison
  typed(field,final){
    const {gain,condition}=field.dataset;
    if(!gain&&!condition||!field.value||!field.validity.valid){
      if(final){this.paintFolds(true);void this.desk.change({});}  // left empty: this change ends here, the next is one of its own
      return;
    }
    const value=field.valueAsNumber;
    for(const twin of this.root.querySelectorAll(gain?`[data-gain="${gain}"]`:`[data-condition="${condition}"]`))if(twin!==field)twin.value=field.value;
    if(condition){this.conditions[condition]=value;return;}
    const base=this.pair?.kind==='hand'?this.pair.before:this.pair&&!this.pair.kept&&this.pair.after&&sameGains(this.pair.after.gains,this.desk.design)?this.pair.after:this.pair?.before;
    if(base)this.pair={kind:'hand',before:base,after:this.pair.kind==='hand'?this.pair.after:null};
    void this.desk.change({[gain]:value},final);
    this.stands();  // the design has them at once, its numbers follow
    if(!base){void this.look();return;}
    void this.answer(this.desk.design).then(after=>{
      if(this.pair?.kind==='hand'){this.pair.after=after;this.paintGraphs();this.paintTables();this.paintState();}
    }).catch(()=>{});
  }

  // ---- drawing
  // A page nobody sees is drawn when it is shown.
  paint(){
    if(!this.visible)return;
    this.paintState();this.paintTables();this.paintGraphs();this.paintFolds();this.desk.paint();
  }
  names(){
    const {t}=this.desk,{pair}=this;
    const standard=pair&&sameGains(pair.before.gains,STANDARD);
    return [standard?t('기본값','Default'):t('현재값','Current'),pair?.kind==='hand'?t('조정값','Adjusted'):t('튜닝값','Tuned')];
  }
  paintState(){
    const {t,design}=this.desk,{pair}=this,again=this.desk.marks?.control==='again';
    const applied=pair&&pair.kind!=='hand'&&pair.after&&!pair.kept&&sameGains(pair.after.gains,design);
    const share=this.job?.progress?.total?this.job.progress.completed/this.job.progress.total:null;
    const chip=(tone,text,busy)=>`<span class="adt-chip" data-tone="${tone}"${busy?' data-busy':''}>${text}</span>`;
    const ready=this.desk.stats?.ready!==false,short=t('설계 조건 미충족','Design limits not met');
    this.find('.fd-chip').innerHTML=this.running?chip('info',this.job?.status==='queued'?t('대기','Waiting')+' '+this.job.position:t('튜닝 중','Tuning'),true):
      !ready?chip('caution',short):applied?chip('ok',t('적용됨','Applied')):pair?.kept?chip('idle',t('현재 설정 유지','Current setting kept')):
      again?chip('caution',t('다시 튜닝','Tune again')):pair?.report?chip('idle',t('시험 비행','Flights')+' '+num(pair.report.runs,0)+t('회','')):'';
    const button=(act,icon,text,main,off)=>`<button type="button" class="adt-btn${main?' adt-btn--primary':''}" data-control="${act}"${off?' disabled':''}${
      ready?'':` title="${short}"`}>${iconSvg(icon,{size:16})}${text}</button>`;
    const offer=pair?.after&&!pair.kept&&!applied&&pair.kind!=='hand';
    const html=(this.running?`<progress ${share==null?'':`value="${share}"`} max="1" aria-label="${t('튜닝 중','Tuning')}"></progress>`:'')+
      button('start',pair?.report?'redo':'play',pair?.report?t('다시 튜닝','Tune again'):t('튜닝 시작','Start tuning'),!offer&&!applied,this.running||this.applying||!ready||!this.desk.book.can_save)+
      (offer?button('apply','check',t('적용','Apply'),true,this.running||this.applying):'');
    this.wants=html.includes('adt-btn--primary');
    const foot=this.find('footer');
    if(foot.dataset.text!==html){foot.dataset.text=html;foot.innerHTML=html;}
  }
  paintTables(){
    const {t}=this.desk,{pair}=this,[a,b]=this.names();
    const before=pair?.before,after=pair?.after;
    const value=(side,read,digits)=>{const v=side?read(side):null;return v==null||!Number.isFinite(v)?'':num(v,digits);};
    const row=(name,unit,digits,read)=>[name,value(before,read,digits),after?`<b>${value(after,read,digits)}</b>`:'',unit];
    const labels=inputs(t);
    this.find('.fd-tables').innerHTML=table([t('응답','Response'),a,after?b:'',t('단위','Unit')],[
      row(t('응답 시간','Rise time'),'s',2,s=>s.response?.rise_s),
      row(t('오버슈트','Overshoot'),'%',1,s=>s.response?.overshoot_pct),
      row(t('정착 시간','Settling time'),'s',2,s=>s.response?.settling_s),
      row(t('최대 자세각','Peak attitude'),'°',1,s=>s.scenes.step?.peak_deg),
      row(t('롤 각속도','Roll rate'),'°/s',1,s=>s.scenes.step?.bank_rate_rms_dps),
      row(t('모터 포화','Motor saturation'),'%',1,s=>100*s.scenes.step?.saturation_fraction),
      row(t('돌풍 고도 편차','Height error in a gust'),'cm',2,s=>100*s.scenes.gust?.height_rms_m),
    ])+table([t('이득','Gains'),a,after?b:'',t('단위','Unit')],GAINS.map(([key,unit])=>row(labels[key][0],unit,2,s=>s.gains[key])));
  }
  paintGraphs(){
    const {t,document}=this.desk,{pair}=this,[a,b]=this.names(),pane=this.find('.fd-graphs');
    const scenes=[
      ['step',t('횡이동 응답','Side step'),t('횡속도','Lateral speed'),'m/s'],
      ['gust',t('돌풍','Gust'),t('횡변위','Lateral displacement'),'m'],
      ['landing',t('수직 착륙','Vertical landing'),t('상승률','Climb rate'),'m/s'],
      ['mission',t('전체 임무','Full mission'),t('전진 속도','Forward speed'),'m/s'],
    ].filter(([scene])=>pair?.before.scenes[scene]);
    if(!scenes.length){pane.dataset.empty='';return;}
    delete pane.dataset.empty;
    const spec=([scene,title,name,unit])=>{
      const curve=(side,label,tone,column,quiet=false)=>({name:label,tone,quiet,x:side.plot.map(p=>p[0]),y:side.plot.map(p=>p[column])});
      const before=pair.before.scenes[scene],after=pair.after?.scenes?.[scene];
      return {title,kind:'lines',x:{label:t('시간','Time')+' (s)',name:t('시간','Time'),unit:'s',digits:1},
        y:{label:name+' ('+unit+')',name,unit,digits:2},
        series:[curve(before,t('목표','Target'),'target',2,true),curve(before,a,after?'before':'after',1),...(after&&!pair.kept?[curve(after,b,'after',1)]:[])]};
    };
    if(this.graphs?.length===scenes.length){scenes.forEach((scene,i)=>this.graphs[i].draws(spec(scene)));return;}
    for(const graph of this.graphs??[])graph.stop();
    this.graphs=scenes.map(scene=>new ClockGraph(document,spec(scene)));
    this.graphs[0].node.dataset.wide='';
    pane.replaceChildren(...this.graphs.map(graph=>graph.node));
  }
  paintFolds(force=false){
    const {t,design,book}=this.desk,{pair}=this,labels=inputs(t),box=this.find('.fd-folds');
    const checks=pair?.kind==='study'?pair.report.checks:null;
    const text=JSON.stringify([gainsOf(design),this.running,checks?.length,pair?.report?.elapsed_s,this.conditions.elevation,this.conditions.temp]);
    if(!force&&this.folds===text)return;
    this.folds=text;
    if(!force&&box.contains(this.desk.document.activeElement)&&this.desk.document.activeElement.matches('input'))return;
    const open=new Set([...box.querySelectorAll('details[open]')].map(node=>node.dataset.fold));
    const line=(name,value)=>`<div class="fl-line"><span>${name}</span><b>${value}</b></div>`;
    const slide=(name,unit,attribute,key,value,[low,high],step,off)=>`<div class="fl-field"><label for="fd-${key}">${name}</label>
      <input type="range" ${attribute}="${key}" aria-label="${name}" min="${low}" max="${high}" step="${step}" value="${value}"${off}>
      <div><input id="fd-${key}" type="number" inputmode="decimal" ${attribute}="${key}" min="${low}" max="${high}" step="any" value="${value}"${off}><span>${unit}</span></div></div>`;
    const names={...stages(t),pilot:t('조종 입력','Pilot input')};
    const off=this.running?' disabled':'';
    box.innerHTML=fold('conditions',t('튜닝 조건','Study conditions'),
        line(t('이득 조합','Gain sets'),num(pair?.kind==='study'?pair.report.evaluations:30,0)+t('개',''))+
        line(t('시험 비행','Flights'),num(320,0)+t('회',''))+
        (checks?checks.map((c,i)=>line((i<pair.report.search_count?t('시험','Search'):t('검증','Holdout'))+' '+(i<pair.report.search_count?i+1:i-pair.report.search_count+1)+', '+esc(names[c.case]??c.case),
          `<span class="fd-verdict" data-passed="${!!c.passed}">${c.passed?t('통과','Pass'):t('미달','Fail')}</span>`)).join(''):
          line(t('시험 조건','Search conditions'),10+t('개',''))+line(t('검증 조건','Holdout conditions'),5+t('개',''))))+
      fold('manual',t('직접 조정','Manual gains'),GAINS.map(([key,unit,step])=>
        slide(labels[key][0],unit,'data-gain',key,smart(design[key],2).replaceAll(',',''),book.limits[key],step,off)).join(''))+
      fold('quick',t('빠른 비교','Quick comparison'),[['height',[5,90],1],['wind',[-14,14],.5],['elevation',[0,4500],10],['temp',[-30,50],1]].map(([key,range,step])=>
        slide(labels[key][0],labels[key][1],'data-condition',key,this.conditions[key],range,step,off)).join('')+
        `<button type="button" class="adt-btn fd-wide" data-control="quick"${off}>${iconSvg('compare',{size:16})}${t('이득 8개 비교','Compare 8 gain sets')}</button>`);
    for(const node of box.querySelectorAll('details'))node.open=open.has(node.dataset.fold);
  }
}
