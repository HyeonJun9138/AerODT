import {PageBar} from '../../../../../platform/web/shell/page_bar.js';
import {stageTools,moreRows} from '../../../../../platform/web/shell/stage_tools.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {element} from './elements.js';
import {ask,bottomStrip,button,dialogWindow,empty,enable,line,number as numberField,openMenu,picker,segmented,sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {History} from '../vertiport_studio/design_model.js';
import {number,duration} from '../vertiport_studio/studio_charts.js';
import {clone,ACTION_TONES,entryOf,conditionText,compareSituations} from './rule_model.js';
import {RuleEditor} from './rule_editor.js';
import {SceneMap,placeOf,regionsOf} from './scene_map.js';
import {SimulatorRulebook} from './simulator_rulebook.js';

const BASE='/api/v1/psu-lab';
export function createPsuApi(fetch=globalThis.fetch.bind(globalThis)){
  const request=async(path,options)=>{
    const response=await fetch(path,options?{...options,headers:{'Content-Type':'application/json'}}:undefined);
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Object.assign(new Error(body.message||`HTTP ${response.status}`),{field:body.field??null,status:response.status});
    return body;
  };
  const call=(path,options)=>request(`${BASE}${path}`,options);
  const send=(method,path,body)=>call(path,{method,body:JSON.stringify(body??{})});
  return {options:()=>call('/options'),network:id=>call(`/networks/${encodeURIComponent(id)}`),analyze:body=>send('POST','/analyze',body),
    studies:()=>call('/studies'),study:id=>call(`/studies/${encodeURIComponent(id)}`),
    create:body=>send('POST','/studies',body),update:(id,body)=>send('PUT',`/studies/${encodeURIComponent(id)}`,body),
    remove:id=>send('DELETE',`/studies/${encodeURIComponent(id)}`),
    saveSimulatorRules:psu=>request('/api/decisions',{method:'PATCH',body:JSON.stringify({psu})})};
}
const RECORDS=40,BEFORE_S=150,AFTER_S=240,FRAME_MS=33;
const IN_USE='simulation_psu',FIRST_TRIAL='airborne';
// The server's name of a ready set in the words of this page.
const PLAIN=Object.freeze({'공중 흡수':'공중 대기 우선'});
const SIDES=Object.freeze({base:'기준',trial:'실험안'});
const clock=s=>{const v=Math.max(0,Math.floor(s));return [Math.floor(v/3600)%24,Math.floor(v%3600/60),v%60].map(n=>String(n).padStart(2,'0')).join(':');};
const flightName=id=>id?`운항 ${Number(String(id).replace('FPL',''))}`:'';
// A failure is one short Korean line: the server's own Korean words are kept, anything else goes to the tooltip only.
export function failure(prefix,error){
  const detail=String(error?.message??error??'').trim();
  return {text:detail&&/[가-힣]/.test(detail)?`${prefix}: ${detail}`:prefix,title:detail?`${prefix}: ${detail}`:prefix};
}
// What the two sets are compared by. better: +1 more is better, -1 less is better, 0 neither.
export const METRICS=Object.freeze([
  {id:'on_time',label:'정시 도착',unit:'%',places:1,better:1,of:t=>t.on_time_pct},
  {id:'ground',label:'지상 대기',unit:'분',places:0,better:-1,of:t=>t.ground_wait_min+(t.fato_wait_min??0)},
  {id:'hold',label:'공중 대기',unit:'분',places:0,better:-1,of:t=>t.air_hold_min},
  {id:'slow',label:'감속',unit:'분',places:0,better:-1,of:t=>t.slow_min},
  {id:'extra',label:'추가 비행',unit:'km',places:0,better:-1,of:t=>t.extra_km},
  {id:'lost',label:'미운항',unit:'편',places:0,better:-1,of:t=>t.cancelled+t.unresolved},
  {id:'peak',label:'최대 동시 비행',unit:'대',places:0,better:0,of:t=>t.peak_airborne},
]);
export function compareTotals(base,trial){
  return METRICS.map(({id,label,unit,places,better,of})=>{
    const a=base?of(base):null,b=trial?of(trial):null,gap=a===null||b===null?0:(b-a)*better;
    return {id,label,unit,places,base:a,trial:b,tone:Math.abs(gap)<.5*10**-places?'':gap>0?'ok':'danger'};
  });
}

// The decisions of one situation, one line for what one flight was told at one time: the seat asks again and again
// while a flight waits, which is one wait of several rounds and not several decisions to read.
export function recordsOf(events,situation){
  const rows=[];
  for(const event of events){
    if(event.situation!==situation)continue;
    const last=rows.at(-1);
    if(last&&last.flight===event.flight&&last.action===event.action&&last.at_s===event.at_s&&last.place.id===event.place.id)last.times+=1;
    else rows.push({...event,times:1});
  }
  return rows;
}

// 관제 규칙. 적용 규칙: what every simulated day flies with (simulator_rulebook.js). 규칙 실험: two sets of rules on the
// same traffic, their pictures side by side; every change is worked out at once (a fraction of a second on the server).
export class PsuLab{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createPsuApi(),runDelayMs=300,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{document,window:win,host,api,runDelayMs,setTimer,clearTimer});
    this.options=null;this.vocabulary=null;this.history=null;this.base=null;this.traffic=null;this.networkId=null;this.network=null;
    this.studyId=null;this.studies=[];this.result=null;this.view='applied';this.tab='rules';this.event=null;
    this.situation='crossing';this.recordSide='trial';this.filter='';this.recordsShown=RECORDS;this.stale={base:true,trial:true};
    this.runTimer=null;this.runSeq=0;this.dirty=false;this.failed=null;this.disposed=false;this.shown=false;
    this.play={t:0,playing:false,speed:300,frame:null,last:0};
    this.build();
  }
  h(tag,props={},...children){return element(this.document,tag,props,...children);}
  icon(name,size=18){return iconNode(this.document,name,{size,className:'adt-icon'});}
  get book(){return this.history?.present;}
  label(kind,id){return this.vocabulary[kind].find(item=>item.id===id)?.label??id;}
  templateName(template){return template.id===IN_USE?'현재 적용 규칙':PLAIN[template.label]??template.label;}
  bookName(book){const known=this.vocabulary?.templates.find(item=>item.id===IN_USE);return known&&book?.name===known.rulebook.name?'현재 적용 규칙':PLAIN[book?.name]??book?.name??'';}

  // ---- the page ----------------------------------------------------------------------------------------------------
  build(){
    const d=this.document,h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'pl-root',role:'region','aria-label':'관제 규칙'});this.host.append(this.root);frame?.scene?.();
    frame?.guard?.(()=>{
      if(!this.shown)return null;
      const what=[this.applied?.changed?'적용 규칙':null,this.dirty?this.bookName(this.book):null].filter(Boolean);
      return what.length?{title:'저장하지 않은 변경',detail:what.join(', '),action:'버리고 나가기'}:null;
    });
    if(frame?.bar)this.bar=frame.bar;
    else{const views=h('div',{}),tools=h('div',{});this.root.append(h('header',{class:'pl-bar'},views,tools));this.bar=new PageBar({document:d,views,tools});}
    this.appliedStage=h('div',{class:'pl-stage'});this.labStage=h('div',{class:'pl-stage',hidden:true});this.root.append(this.appliedStage,this.labStage);
    this.wide=!this.window?.matchMedia?.('(max-width: 640px), (max-height: 500px)')?.matches;
    // Two pictures of the same moment.
    this.sides={};
    for(const side of ['base','trial']){
      const map=h('div',{class:'pl-side__map'}),name=side==='base'?h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--bare pl-side__name',title:'기준 바꾸기',onclick:()=>this.openBase(name)}):h('b',{class:'pl-side__name'});
      const count=h('span',{class:'pl-side__count'}),caption=h('div',{class:'pl-caption',hidden:true});
      const root=h('section',{class:'pl-side',dataset:{side},'aria-label':SIDES[side]},h('header',{},h('i',{text:SIDES[side]}),name,count),map,caption);
      this.sides[side]={root,map:new SceneMap({document:d,host:map}),name,count,caption};
    }
    this.labStage.append(h('div',{class:'pl-pair'},this.sides.base.root,this.sides.trial.root));
    this.strip=bottomStrip(d,this.labStage,{label:'재생'});
    this.playButton=button(d,{label:'재생',icon:'play',kind:'soft',iconOnly:true,press:()=>this.togglePlayback()});
    this.clockNode=h('b',{class:'pl-clock',role:'timer','aria-label':'시각',text:'00:00:00'});
    this.curve=h('div',{class:'pl-scrub__curve','aria-hidden':'true'});
    this.slider=h('input',{type:'range',class:'adt-range',min:'0',max:'0',step:'1','aria-label':'시각'});
    this.slider.oninput=()=>{this.play.t=Number(this.slider.value);this.showMoment();};
    this.from=h('small',{});this.to=h('small',{});
    this.speedButton=button(d,{label:'300×',kind:'bare',size:'s',title:'재생 속도',press:node=>this.openSpeeds(node?.currentTarget??this.speedButton)});
    this.dayButton=button(d,{label:'하루 전체',kind:'soft',size:'s',press:()=>this.wholeDay()});this.dayButton.hidden=true;
    this.strip.add(this.playButton,this.clockNode,h('div',{class:'pl-scrub'},this.curve,this.slider,h('div',{class:'pl-scrub__ends'},this.from,this.to)),this.speedButton,this.dayButton);
    this.panel=sidePanel(d,this.labStage,{title:'규칙 설정',tabs:[{id:'rules',label:'처리 규칙'},{id:'traffic',label:'조건'},{id:'result',label:'결과'}],value:'rules',open:this.wide,
      onTab:id=>{this.tab=id;this.renderPanel();},onToggle:()=>this.paintBar()});
    this.editor=new RuleEditor({lab:this,host:this.panel.body});
    // On the document: a pressed button that is gone after its change must not take the keys with it.
    this.onKey=e=>this.key(e);d.addEventListener?.('keydown',this.onKey);
    this.paintBar();this.paintPlay();
  }
  key(e){
    if(!this.shown||this.view!=='lab'||e.target?.closest?.('dialog')||/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName??''))return;
    if((e.ctrlKey||e.metaKey)&&/^[zy]$/i.test(e.key)){e.preventDefault?.();this.step(e.key.toLowerCase()==='y'||e.shiftKey?1:-1);}
    else if(e.key===' '&&!/^(BUTTON|SUMMARY)$/.test(e.target?.tagName??'')){e.preventDefault?.();this.togglePlayback();}
  }
  say(text,tone='idle',title=text){this.labState=text?{text,tone,title}:null;if(this.view==='lab')this.paintState(this.labState);}
  fail(prefix,error){const {text,title}=failure(prefix,error);this.say(text,'danger',title);}
  paintState(state){this.bar.set({state:state?{text:state.text,tone:state.tone}:null});if(state&&this.bar.chip)this.bar.chip.title=state.title??state.text;}
  paintBar(){
    const say=ko=>ko,lab=this.view==='lab',panel=lab?this.panel:this.applied?.panel;
    this.bar.set({
      views:{kind:'tabs',label:'화면',value:this.view,items:[{id:'applied',label:'적용 규칙'},{id:'lab',label:'규칙 실험'}],onChange:id=>{this.showView(id);}},
      doc:lab&&this.book?{label:this.bookName(this.book),title:'실험안',open:node=>this.openTrial(node)}:null,
      tools:stageTools({say,panel:panel?{label:'규칙 설정',pressed:panel.isOpen,press:()=>panel.toggle()}:null}),
      menu:()=>moreRows({say,document:this.document,help:()=>this.showHelp(),rows:lab?[
        {icon:'undo',label:'되돌리기',hint:'Ctrl Z',disabled:!this.history?.canUndo,reason:'되돌릴 변경 없음',press:()=>this.step(-1)},
        {icon:'redo',label:'다시 하기',hint:'Ctrl Y',disabled:!this.history?.canRedo,reason:'다시 할 변경 없음',press:()=>this.step(1)}]:[
        {icon:'undo',label:'변경 취소',disabled:!this.applied?.changed,reason:'변경 없음',press:()=>this.applied.revert()},
        {icon:'to_start',label:'기본값으로',disabled:!this.applied?.differs.length,reason:'모두 기본값',press:()=>this.applied.toDefaults()}]}),
    });
    this.paintApplied(this.appliedState);if(lab)this.paintState(this.labState);
  }
  // 저장 is there only while something is changed: it changes every day that is simulated afterwards.
  paintApplied(state){
    this.appliedState=state;if(this.view!=='applied'){this.bar.set({primary:null});return;}
    if(!state){this.bar.set({state:null,primary:null});return;}
    const {changed,differs,pending,error,saved}=state;
    this.paintState(pending?{text:'저장 중',tone:'info'}:error?{...failure('저장 실패',error),tone:'danger'}:saved?{text:'저장됨',tone:'ok',title:'다음 시뮬레이션부터 적용'}:
      differs?{text:`기본값과 다름 ${differs}`,tone:'idle'}:{text:'기본값',tone:'idle'});
    this.bar.set({primary:changed||pending?{label:'저장',icon:'save',busy:pending,disabled:pending,reason:'저장 중',press:()=>void this.saveApplied()}:null});
  }
  async saveApplied(){
    if(!await this.applied.commit())return;
    // The set in use is also what an experiment starts from.
    try{
      const options=await this.api.options();if(this.disposed)return;
      this.options=options;this.vocabulary=options.rulebook;
      if(this.base?.template===IN_USE)this.takeTemplate('base',IN_USE);
    }catch{/* the experiment keeps the set it has */}
  }
  showHelp(){
    const window=dialogWindow(this.document,{title:'도움말',width:'420px',onClose:()=>window.root.remove?.()});
    const rows=this.view==='lab'?[['장면으로 이동','결과의 판단 기록'],['재생, 일시정지','Space'],['되돌리기, 다시 하기','Ctrl + Z, Ctrl + Y']]:[['적용 시점','저장 뒤 다음 시뮬레이션'],['판단 근거','순서의 항목 누르기']];
    window.body.append(this.h('dl',{class:'adt-kv pl-help'},...rows.flatMap(([what,how])=>[this.h('dt',{text:what}),this.h('dd',{text:how})])));window.open();
  }
  showView(id){
    this.view=id;const lab=id==='lab';
    this.appliedStage.hidden=lab;this.labStage.hidden=!lab;
    if(lab){this.applied?.deactivate();this.editor.active=true;this.renderPanel();this.renderScene();if(this.stale.base||this.stale.trial)void this.run();}
    else{this.stopPlayback();this.editor.active=false;this.editor.example.pause();this.applied?.activate();}
    this.paintBar();
  }
  async start(){
    this.shown=true;
    try{
      const studies=this.refreshStudies(),frame=this.host.studioFrame;
      this.options=await this.api.options();this.vocabulary=this.options.rulebook;this.traffic=clone(this.options.traffic);
      if(this.disposed)return this;
      frame?.loadProgress?.(.35,frame.loadingWords?.pages);
      if(this.options.simulator_rules)this.applied=new SimulatorRulebook({document:this.document,window:this.window,host:this.appliedStage,policy:this.options.simulator_rules,open:this.wide,
        save:changes=>this.api.saveSimulatorRules(changes),onState:state=>this.paintApplied(state),onPanel:()=>this.paintBar()});
      else this.appliedStage.append(empty(this.document,'적용 규칙 없음'));
      const list=this.vocabulary.templates,first=list[0],trial=list.find(item=>item.id===FIRST_TRIAL)??list[1]??first;
      this.base={template:first.id,book:clone(first.rulebook),result:null};
      this.history=new History(clone(trial.rulebook));this.networkId=this.options.networks[0].id;
      await studies;if(this.disposed)return this;
      frame?.loadProgress?.(.65,frame.loadingWords?.map);
      const {network}=await this.api.network(this.networkId);
      if(this.disposed)return this;
      this.takeNetwork(network);
      this.paintBar();
      if(this.view==='lab')this.showView('lab');
    }catch(error){
      if(!this.history&&!this.applied){const {text,title}=failure('규칙 불러오기 실패',error);const node=empty(this.document,text,{label:'다시 시도',press:()=>{node.remove();void this.start();}});node.title=title;this.appliedStage.append(node);}
      this.fail('열기 실패',error);
    }
    return this;
  }

  // ---- editing and working out ---------------------------------------------------------------------------------------
  edit(change){
    const current=this.book,next=change(current);
    if(next===current||JSON.stringify(next)===JSON.stringify(current)){this.editor.render();return;}
    this.history.commit(next);this.dirty=true;this.changed();
  }
  step(direction){
    if(direction<0?!this.history?.canUndo:!this.history?.canRedo)return;
    if(direction<0)this.history.undo();else this.history.redo();this.dirty=true;this.changed();
  }
  changed(){this.paintBar();this.schedule('trial');if(this.tab==='rules')this.editor.render();}
  setTraffic(changes){this.traffic={...this.traffic,...changes};this.dirty=true;this.schedule('base','trial');}
  schedule(...sides){
    for(const side of sides)this.stale[side]=true;
    if(this.runTimer!==null)this.clearTimer(this.runTimer);
    ++this.runSeq;this.say('계산 중','info');
    this.runTimer=this.setTimer(()=>{this.runTimer=null;void this.run();},this.runDelayMs);
  }
  // Both sets meet the same traffic on the same network: a change of either is worked out for both.
  async run(){
    if(this.runTimer!==null){this.clearTimer(this.runTimer);this.runTimer=null;}
    if(!this.history||!this.network)return;
    const sequence=++this.runSeq,both={network:this.networkId,traffic:this.traffic},base=this.base,book=this.book,todo={...this.stale};
    this.say('계산 중','info');
    try{
      const first=todo.base?await this.api.analyze({...both,rulebook:base.book}):base.result;
      if(sequence!==this.runSeq||this.disposed)return;
      const second=todo.trial?await this.api.analyze({...both,rulebook:book}):this.result;
      if(sequence!==this.runSeq||this.disposed)return;
      base.result=first;this.result=second;this.stale={base:false,trial:false};this.failed=null;
      if(this.event){const events=(this.event.side==='base'?first:second).events,same=events.find(e=>e.flight===this.event.flight&&e.situation===this.event.situation);this.event=same?{...same,side:this.event.side}:null;}
      if(!this.play.t){const busy=(second.hourly??[]).reduce((best,row)=>row.arrivals+row.departures>(best?.arrivals??0)+(best?.departures??0)?row:best,null);if(busy)this.play.t=busy.hour*3600+900;}
      this.say('계산됨','ok',`${number(second.totals.planned)}편`);
    }catch(error){
      if(sequence!==this.runSeq||this.disposed)return;
      this.failed=error;this.fail('계산 실패',error);
    }
    this.editor.usage();if(this.tab==='result')this.renderPanel();this.renderScene();
  }

  // ---- the two sets --------------------------------------------------------------------------------------------------
  async refreshStudies(){try{this.studies=(await this.api.studies()).studies;}catch{this.studies=[];}}
  sources(side,current){
    const press=value=>()=>void this.take(side,value);
    return [{title:'기본 규칙'},...this.vocabulary.templates.map(item=>({label:this.templateName(item),checked:current===`template:${item.id}`,press:press(`template:${item.id}`)})),
      ...(this.studies.length?['rule',{title:'저장한 규칙'},...this.studies.map(item=>({label:item.name,checked:current===`study:${item.id}`,press:press(`study:${item.id}`)}))]:[])];
  }
  openBase(anchor){
    if(!this.vocabulary)return;
    openMenu(anchor,[{icon:'copy',label:'실험안을 기준으로',press:()=>{this.base={book:clone(this.book),result:this.stale.trial?null:this.result};this.stale.base=this.stale.trial;this.namesOf();if(this.stale.base)this.schedule('base');else{this.renderPanel();this.renderScene();}}},'rule',
      ...this.sources('base',this.base.template?`template:${this.base.template}`:this.base.study?`study:${this.base.study}`:'')],{label:'기준'});
  }
  openTrial(anchor){
    const name=this.h('input',{type:'text',class:'adt-input pl-name-field',maxlength:'80','aria-label':'실험안 이름'});name.value=this.bookName(this.book);
    name.onchange=()=>{const next=name.value.trim();if(!next||next===this.bookName(this.book))return;this.history.commit({...clone(this.book),name:next});this.dirty=true;this.paintBar();this.namesOf();};
    name.onkeydown=e=>{if(e.key==='Enter'){name.onchange();e.preventDefault();menu?.close();}};
    const menu=openMenu(anchor,[{node:name},'rule',{icon:'save',label:'저장',press:()=>void this.save(false)},
      this.studyId?{icon:'copy',label:'사본 저장',press:()=>void this.save(true)}:null,{icon:'copy',label:'기준 복사',press:()=>void this.copyBase()},
      this.studyId?{icon:'trash',label:'삭제',danger:true,press:()=>void this.removeStudy()}:null,'rule',...this.sources('trial',this.studyId?`study:${this.studyId}`:'')].filter(Boolean),{label:'실험안'});
  }
  leave(action){return this.dirty?ask(this.document,{title:'저장하지 않은 변경',detail:this.bookName(this.book),action,danger:true}):Promise.resolve(true);}
  async copyBase(){
    if(!await this.leave('버리고 복사'))return;
    const book=clone(this.base.book);book.name=`${this.bookName(book)} 사본`;this.history.reset(book);this.studyId=null;this.dirty=false;this.afterTake();this.schedule('trial');
  }
  afterTake(){this.event=null;this.editor.rule=null;this.paintBar();this.namesOf();this.renderPanel();}
  takeTemplate(side,id){
    const template=this.vocabulary.templates.find(item=>item.id===id);if(!template)return;
    if(side==='base')this.base={template:id,book:clone(template.rulebook),result:null};
    else{this.history.reset(clone(template.rulebook));this.studyId=null;this.dirty=false;}
    // The rules in use bring the separations they are flown with.
    if(template.traffic)this.traffic={...this.traffic,...template.traffic};
    this.stale[side]=true;if(template.traffic)this.stale={base:true,trial:true};
    this.afterTake();if(this.view==='lab')this.schedule(side);
  }
  async take(side,value){
    if(side==='trial'&&!await this.leave('버리고 열기'))return;
    const [kind,id]=value.split(':');
    try{
      if(kind==='template'){
        if(id===IN_USE){this.options=await this.api.options();this.vocabulary=this.options.rulebook;}
        this.takeTemplate(side,id);return;
      }
      const {study}=await this.api.study(id);
      if(side==='base'){this.base={study:id,book:clone(study.rulebook),result:null};this.afterTake();this.schedule('base');return;}
      this.history.reset(study.rulebook);this.studyId=study.id;this.traffic=study.traffic;
      if(study.network!==this.networkId&&this.options.networks.some(item=>item.id===study.network))await this.setNetwork(study.network,false);
      this.dirty=false;this.afterTake();this.schedule('base','trial');
    }catch(error){this.fail('불러오기 실패',error);}
  }
  takeNetwork(network){this.network=network;this.regions=regionsOf(network);this.showRegion(0);}
  // region: the number of a group of vertiports, or null for the whole network.
  showRegion(region){
    this.region=region;const within=region===null||this.regions.length<2?null:this.regions[region];
    for(const side of Object.values(this.sides))side.map.setNetwork(this.network,within);
  }
  regionName(index){
    const group=this.regions[index],latitude=group.reduce((sum,item)=>sum+item.latitude,0)/group.length;
    return `${latitude>37?'서울권':latitude<36?'울산권':`지역 ${index+1}`}, ${group.length}곳`;
  }
  async setNetwork(id,rerun=true){
    try{
      const {network}=await this.api.network(id);this.networkId=id;this.takeNetwork(network);
      this.event=null;this.dirty=true;if(rerun)this.schedule('base','trial');
    }catch(error){this.fail('항로망 변경 실패',error);}
    if(rerun&&this.tab==='traffic')this.renderPanel();
  }
  async save(copy){
    if(this.saving)return;this.saving=true;
    const book=clone(this.book);if(copy)book.name=`${book.name} 사본`;
    try{
      const body={rulebook:book,network:this.networkId,traffic:this.traffic},{study}=this.studyId&&!copy?await this.api.update(this.studyId,body):await this.api.create(body);
      if(copy)this.history.commit(book);
      this.studyId=study.id;this.dirty=false;await this.refreshStudies();this.paintBar();this.namesOf();this.say('저장됨','ok');
    }catch(error){this.fail('저장 실패',error);}
    finally{this.saving=false;}
  }
  async removeStudy(){
    const id=this.studyId;if(!id||!await ask(this.document,{title:'저장한 규칙 삭제',detail:this.bookName(this.book),action:'삭제',danger:true}))return;
    try{await this.api.remove(id);this.studyId=null;this.dirty=true;if(this.base.study===id)delete this.base.study;await this.refreshStudies();this.paintBar();this.say('삭제됨','ok');}
    catch(error){this.fail('삭제 실패',error);}
  }

  // ---- the panel -----------------------------------------------------------------------------------------------------
  renderPanel(){
    if(!this.vocabulary||!this.history)return;
    this.editor.active=this.view==='lab'&&this.tab==='rules';
    if(this.tab==='rules'){this.editor.render();return;}
    this.editor.example.pause();
    const top=this.panel.body.scrollTop;
    this.panel.body.replaceChildren(...(this.tab==='traffic'?this.trafficRows():this.resultRows()).filter(Boolean));this.panel.body.scrollTop=top;
  }
  trafficRows(){
    const d=this.document,h=this.h.bind(this),t=this.traffic;
    const field=(key,label,unit,min,max,step,scale=1)=>{const part=numberField(d,{label,value:(t[key]??0)/scale,min,max,step,unit,onChange:value=>{
      const kept=Math.min(max,Math.max(min,value));part.input.value=String(kept);this.setTraffic({[key]:scale===1?Math.round(kept):kept*scale});}});return part.root;};
    return [h('section',{},picker(d,{label:'항로망',value:this.networkId,options:this.options.networks.map(item=>({value:item.id,label:item.id==='active'?'운용 항로망':item.id==='demo_cross'?'교차 예시, 버티포트 4곳':item.name})),onChange:id=>void this.setNetwork(id)}).root,
        (this.regions?.length??0)>1?picker(d,{label:'지도 범위',value:String(this.region??''),options:[...this.regions.map((_,index)=>({value:String(index),label:this.regionName(index)})),{value:'',label:'전체'}],
          onChange:value=>{this.showRegion(value===''?null:Number(value));this.showMoment();}}).root:null,
        field('daily_flights','하루 운항','편',50,this.options.limits.daily_flights,50),
        line(d,'고도층',segmented(d,{label:'고도층',size:'s',value:t.altitude_levels,items:[1,2,3].map(id=>({id,label:String(id)})),onChange:id=>this.setTraffic({altitude_levels:id})}).root),
        field('late_s','연착 기준','분',1,240,1,60)),
      t.mixed_separation_s===undefined?null:h('section',{},h('h3',{text:'간격'}),
        field('departure_separation_s','이륙 사이','초',5,1800,5),field('arrival_separation_s','착륙 사이','초',5,1800,5),field('mixed_separation_s','이륙과 착륙 사이','초',5,1800,5),
        field('entry_separation_s','도착 진입','초',0,1800,5),
        line(d,'도착 대기열',segmented(d,{label:'도착 대기열',size:'s',value:t.entry_per_fato??true,items:[{id:true,label:'FATO별'},{id:false,label:'버티포트별'}],
          onChange:id=>this.setTraffic({entry_per_fato:id,entry_separation_s:t.entry_separation_s??0})}).root))];
  }
  resultRows(){
    const d=this.document,h=this.h.bind(this),result=this.result,base=this.base?.result;
    if(!result||!base){const {text}=this.failed?failure('계산 실패',this.failed):{text:'계산 중'};return [empty(d,text,this.failed?{label:'다시 시도',press:()=>void this.run()}:null)];}
    const show=(value,places)=>value===null?'–':number(value,places);
    const table=h('table',{class:'pl-table'},h('thead',{},h('tr',{},h('th',{text:`${number(result.totals.planned)}편`}),h('th',{text:SIDES.base}),h('th',{text:SIDES.trial}))),
      h('tbody',{},...compareTotals(base.totals,result.totals).map(row=>h('tr',{},h('th',{scope:'row'},h('span',{text:row.label}),h('small',{text:row.unit})),
        h('td',{text:show(row.base,row.places)}),h('td',{dataset:row.tone?{tone:row.tone}:{},title:row.tone?{ok:'나아짐',danger:'나빠짐'}[row.tone]:''},h('b',{text:show(row.trial,row.places)}),row.tone?this.icon(row.trial>row.base?'up':'down',14):null)))));
    const compared=compareSituations(result,base),most=Math.max(1,...compared.flatMap(item=>[item.count,item.before??0]));
    const bar=(value,side)=>{const node=h('i',{dataset:{side}});node.style.setProperty('width',`${value/most*100}%`);return node;};
    const rows=compared.map(item=>h('button',{type:'button',class:'pl-count',dataset:{situation:item.id},'aria-pressed':String(item.id===this.situation),onclick:()=>{
      this.situation=item.id;this.filter='';this.recordsShown=RECORDS;this.renderPanel();this.panel.body.querySelector?.(`[data-situation="${item.id}"]`)?.focus?.({preventScroll:true});}},
      h('span',{text:this.label('situations',item.id)}),h('span',{class:'pl-count__bars'},bar(item.before??0,'base'),bar(item.count,'trial')),h('small',{text:`${number(item.before??0)}, ${number(item.count)}`})));
    const places=result.places.slice(0,5),top=Math.max(1,...places.map(item=>item.count));
    return [h('section',{},table),h('section',{},h('h3',{},h('b',{text:'판단 횟수'}),h('span',{class:'pl-keys'},h('i',{dataset:{side:'base'}}),SIDES.base,h('i',{dataset:{side:'trial'}}),SIDES.trial)),h('div',{class:'pl-counts'},...rows)),
      this.records(),places.length?h('section',{},h('h3',{text:'판단이 많은 곳'}),h('div',{class:'pl-counts'},...places.map(place=>{const fill=h('i',{dataset:{side:'trial'}});fill.style.setProperty('width',`${place.count/top*100}%`);
        return h('div',{class:'pl-count'},h('span',{text:this.placeName({place})}),h('span',{class:'pl-count__bars'},fill),h('small',{text:number(place.count)}));}))):null];
  }
  // One line a decision; a press shows its moment in both pictures.
  records(){
    const d=this.document,h=this.h.bind(this),of=side=>side==='base'?this.base.result:this.result;
    const all=recordsOf(of(this.recordSide).events??[],this.situation),actions=[...new Set(all.map(e=>e.action))],shown=all.filter(e=>!this.filter||e.action===this.filter);
    const filter=h('select',{class:'adt-select adt-select--s','aria-label':'행동'},h('option',{value:'',text:'모든 행동'}),...actions.map(id=>h('option',{value:id,text:this.actionName(id)})));
    filter.value=actions.includes(this.filter)?this.filter:'';filter.onchange=()=>{this.filter=filter.value;this.renderPanel();};
    return h('section',{},h('h3',{},h('b',{text:`${this.label('situations',this.situation)} 기록`}),h('span',{text:`${number(shown.reduce((sum,e)=>sum+e.times,0))}건`})),
      h('div',{class:'pl-records__head'},segmented(d,{label:'기록',size:'s',value:this.recordSide,items:Object.entries(SIDES).map(([id,label])=>({id,label})),onChange:id=>{this.recordSide=id;this.filter='';this.recordsShown=RECORDS;this.renderPanel();}}).root,actions.length>1?filter:null),
      shown.length?h('div',{class:'pl-records'},...shown.slice(0,this.recordsShown).map(e=>h('button',{type:'button',class:'pl-record',
        'aria-pressed':String(this.event?.seq===e.seq&&this.event?.side===this.recordSide),onclick:()=>this.pick(e,this.recordSide)},
        h('b',{text:clock(e.at_s).slice(0,5)}),
        h('span',{},h('span',{text:`${flightName(e.flight)}, ${this.placeName(e)}`}),h('small',{text:(this.cost(e)||this.actionName(e.action))+(e.times>1?`, ${e.times}번`:'')}))))):
        h('p',{class:'pl-none',text:'기록 없음'}),
      shown.length>this.recordsShown?button(d,{label:`${number(shown.length-this.recordsShown)}건 더 보기`,kind:'bare',size:'s',press:()=>{this.recordsShown=Infinity;this.renderPanel();}}):null);
  }
  actionName(id){return id==='unresolved'?'해결 못 함':this.label('actions',id);}
  cost(e){return [e.ground_s&&`출발 대기 ${duration(e.ground_s)}`,e.fato_wait_s&&`FATO 대기 ${duration(e.fato_wait_s)}`,e.hold_s&&`공중 대기 ${duration(e.hold_s)}`,
    e.slow_s&&`감속 ${duration(e.slow_s)}`,e.extra_m&&`추가 비행 ${number(e.extra_m/1000,1)} km`].filter(Boolean).join(', ');}
  placeName(event){
    const {kind,id}=event.place,network=this.network,vp=key=>network.vertiports.find(v=>v.id===key)?.name??key;
    const end=key=>key.startsWith('fato:')?vp(key.split(':')[1]):network.nodes.find(n=>n.id===key)?.name??key;
    if(kind==='fato')return `${vp(id.split(':')[1])} ${id.split(':')[2]}`;
    if(kind==='vertiport')return vp(id);
    if(kind==='node')return end(id);
    const link=network.links.find(l=>l.id===id);return link?`${end(link.from)} → ${end(link.to)}`:id;
  }

  // ---- the moment ----------------------------------------------------------------------------------------------------
  pick(event,side){
    this.event={...event,side};this.stopPlayback();
    // The group of vertiports it happened in.
    const at=placeOf(event,this.network,this.sides[side].map.ends),far=item=>Math.hypot(item.latitude-at.latitude,item.longitude-at.longitude);
    if(at&&this.regions.length>1){const region=this.regions.map((group,index)=>[Math.min(...group.map(far)),index]).sort((a,b)=>a[0]-b[0])[0][1];if(region!==this.region)this.showRegion(region);}
    this.play.t=Math.max(event.at_s-60,this.range()[0]);this.play.speed=15;
    if(this.tab==='result')this.renderPanel();if(!this.wide)this.panel.close();
    this.renderScene();
    if(!this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)this.startPlayback();
  }
  wholeDay(){const t=this.play.t;this.event=null;this.stopPlayback();this.play.t=t;this.play.speed=300;if(this.tab==='result')this.renderPanel();this.renderScene();}
  range(){
    const replay=(this.event?.side==='base'?this.base?.result:this.result)?.replay;if(!replay)return [0,0];
    if(!this.event)return [replay.start_s,Math.max(replay.end_s,this.base?.result?.replay.end_s??0)];
    const flight=replay.flights.find(f=>f.id===this.event.flight),end=Math.max(this.event.at_s+AFTER_S,flight?.pad_release_s??flight?.touchdown_s??0);
    return [Math.max(replay.start_s,Math.min(this.event.at_s-BEFORE_S,flight?.requested_s??Infinity)),Math.min(replay.end_s,end)];
  }
  namesOf(){
    this.sides.base.name.replaceChildren(this.h('span',{text:this.bookName(this.base?.book)}),this.icon('down',14));this.sides.trial.name.textContent=this.bookName(this.book);
  }
  renderScene(){
    if(!this.history)return;
    this.namesOf();const [from,to]=this.range(),e=this.event,ready=Boolean(this.result&&this.base?.result);
    this.play.t=Math.max(from,Math.min(to,this.play.t||from));
    this.slider.disabled=!ready;this.slider.min=String(Math.floor(from));this.slider.max=String(Math.ceil(to));this.from.textContent=clock(from).slice(0,5);this.to.textContent=clock(to).slice(0,5);
    enable(this.playButton,ready,'계산 중');this.dayButton.hidden=!e;
    this.paintCurve(from,to);this.paintSpeed();
    for(const [side,{caption}] of Object.entries(this.sides)){const mine=e?.side===side;caption.hidden=!mine;if(mine)caption.replaceChildren(...this.captionOf(e));}
    this.paintPlay();this.showMoment();
  }
  // Flights an hour over the day, behind the scrubber.
  paintCurve(from,to){
    const rows=this.event?[]:this.result?.hourly??[],most=Math.max(1,...rows.map(r=>r.arrivals+r.departures));
    this.curve.replaceChildren(...rows.filter(r=>(r.hour+1)*3600>from&&r.hour*3600<to).map(r=>{const node=this.h('i',{}),a=Math.max(from,r.hour*3600),b=Math.min(to,(r.hour+1)*3600);
      node.style.setProperty('left',`${(a-from)/(to-from)*100}%`);node.style.setProperty('width',`${(b-a)/(to-from)*100}%`);node.style.setProperty('height',`${(r.arrivals+r.departures)/most*100}%`);return node;}));
  }
  captionOf(e){
    const h=this.h.bind(this),V=this.vocabulary,entry=entryOf((e.side==='base'?this.base.result:this.result).rulebook,e.situation),rule=entry.rules.find(item=>item.id===e.rule);
    const why=e.action==='unresolved'?'맞는 규칙 없음':rule?rule.when.map(c=>conditionText(c,V)).join(', '):'그 외';
    return [h('b',{text:`${flightName(e.flight)}, ${this.placeName(e)}`}),h('span',{text:`${this.label('situations',e.situation)}${e.other?`, 상대 ${flightName(e.other)}`:''}, ${duration(e.needed_s)} 부족`}),
      h('span',{class:'pl-caption__rule'},h('span',{text:why}),this.icon('arrow',14),h('b',{dataset:{tone:ACTION_TONES[e.action]??'plain'},text:this.actionName(e.action)})),
      h('small',{text:[this.cost(e),`쌓인 지연 ${duration(e.context.delay_s)}`,`체공 여유 ${duration(Math.max(0,e.context.reserve_s))}`,`승객 ${e.context.passengers}명`,e.refused.length?`실행 불가 규칙 ${e.refused.length}`:null].filter(Boolean).join(', ')})];
  }
  showMoment(){
    if(this.view!=='lab'||!this.network)return;
    const e=this.event,results={base:this.base?.result,trial:this.result};
    for(const [side,{map,count}] of Object.entries(this.sides)){
      if(!results[side])continue;
      map.show({flights:results[side].replay.flights,t:this.play.t,focus:e?[e.flight,e.other].filter(Boolean):[],mark:e?placeOf(e,this.network,map.ends):null});
      const text=`${map.count??0}대 비행`;if(count.textContent!==text)count.textContent=text;
    }
    const now=clock(this.play.t);if(this.clockNode.textContent!==now)this.clockNode.textContent=now;
    this.slider.value=String(Math.round(this.play.t));
  }
  paintPlay(){
    const playing=this.play.playing,word=playing?'일시정지':'재생';
    if(this.playButton.dataset.playing!==String(playing)){this.playButton.dataset.playing=String(playing);this.playButton.replaceChildren(this.icon(playing?'pause':'play'));this.playButton.setAttribute('aria-label',word);this.playButton.title=word;}
  }
  paintSpeed(){this.speedButton.replaceChildren(this.h('span',{text:`${this.play.speed}×`}));}
  openSpeeds(){openMenu(this.speedButton,(this.event?[5,15,30]:[60,300,900]).map(value=>({label:`${value}×`,checked:value===this.play.speed,press:()=>{this.play.speed=value;this.paintSpeed();}})),{label:'재생 속도',side:'above'});}
  togglePlayback(){if(!this.result||!this.base?.result)return;if(this.play.playing)this.stopPlayback();else this.startPlayback();}
  startPlayback(){
    const [from,to]=this.range();if(this.play.t>=to-1)this.play.t=from;
    this.play.playing=true;this.play.last=0;this.paintPlay();
    const raf=this.window?.requestAnimationFrame?.bind(this.window);if(!raf)return;
    const tick=now=>{
      if(!this.play.playing||this.disposed)return;
      // At most 30 pictures a second.
      if(this.play.last&&now-this.play.last<FRAME_MS-2){this.play.frame=raf(tick);return;}
      this.play.t+=(this.play.last?Math.min(.25,(now-this.play.last)/1000):0)*this.play.speed;this.play.last=now;
      if(this.play.t>=to){this.play.t=to;this.stopPlayback();this.showMoment();return;}
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){
    this.play.playing=false;if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);this.play.frame=null;this.paintPlay();
  }

  activate(){this.shown=true;this.paintBar();if(this.view==='lab'){this.editor.active=this.tab==='rules';this.editor.play();this.showMoment();}else this.applied?.activate();}
  deactivate(){this.shown=false;this.stopPlayback();this.editor.active=false;this.editor.example.pause();this.applied?.deactivate();}
  destroy(){
    this.disposed=true;this.shown=false;this.document.removeEventListener?.('keydown',this.onKey);this.stopPlayback();if(this.runTimer!==null)this.clearTimer(this.runTimer);
    this.editor.destroy();this.applied?.destroy();this.panel.destroy();for(const side of Object.values(this.sides))side.map.destroy();this.root.remove();
  }
}
