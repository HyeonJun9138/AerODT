// PSUSim: write the traffic manager's rules and watch what they do.
// Choose a situation, design its rules, then compare the day or replay one decision.
// Every edit runs the day again (it takes a fraction of a second), so the
// figures move as the rules do. The server validates the rulebook, runs the
// day and stores studies; nothing here judges traffic.
import {StudioKit,askInSheet,sceneInsets} from '../studio_kit.js';
import {History} from '../vertiport_studio/design_model.js';
import {number,duration,hourlyChart} from '../vertiport_studio/studio_charts.js';
import {clone,ACTION_TONES,entryOf,nextRuleId,addRule,removeRule,moveRule,setCondition,addCondition,removeCondition,setThen,setOtherwise,setOrder,
  conditionText,actionText,ruleUsage,compareSituations,skippedByRule,evaluate,SAMPLES,sampleContext} from './rule_model.js';
import {ExamplePlay} from './example_play.js';
import {SceneMap,placeOf} from './scene_map.js';
import {SimulatorRulebook} from './simulator_rulebook.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';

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
    saveSimulatorRules:psu=>request('/api/decisions',{method:'PATCH',body:JSON.stringify({psu})})};
}
const ORDER='order',EVENT_ROWS=120,SCENE_BEFORE_S=150,SCENE_AFTER_S=240;
// The page's key in the studio frame: the scene's panels keep their open state under it.
const PAGE='psu';
const clock=s=>{const v=Math.max(0,Math.floor(s));return [Math.floor(v/3600)%24,Math.floor(v%3600/60),v%60].map(n=>String(n).padStart(2,'0')).join(':');};
const flightName=id=>id?`${Number(String(id).replace('FPL',''))}편`:'';
// A failure is one short Korean line: the server's own Korean words are kept, anything else goes to the tooltip only.
export function failure(prefix,error){
  const detail=String(error?.message??error??'').trim();
  return {text:detail&&/[가-힣]/.test(detail)?`${prefix}: ${detail}`:prefix,title:detail?`${prefix}: ${detail}`:prefix};
}

export class PsuLab extends StudioKit{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createPsuApi(),runDelayMs=300,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    super();
    Object.assign(this,{document,window:win,host,api,runDelayMs,setTimer,clearTimer});
    this.options=null;this.vocabulary=null;this.history=null;this.traffic=null;this.networkId=null;this.network=null;
    this.studyId=null;this.selected='crossing';this.result=null;this.baseline=null;this.tab='simulator';this.event=null;this.filter='';
    this.openRule=null;
    this.runTimer=null;this.runSeq=0;this.busy=false;this.dirty=false;this.disposed=false;this.failed='';
    this.play={t:0,playing:false,speed:30,frame:null,last:0};this.sample=1;this.preview=null;
    this.build();
  }
  get book(){return this.history.present;}
  // The frame (DESIGN.md "바깥과 안"): the four views stand beside the bar's title, followed by what the view works on
  // (the timetable rulebook: its name opens its file menu; undo and redo) or, in 장면 재생, the scene's clock. The bar's
  // end holds the view's state and its one main action: 변경 취소 and 시뮬레이터 설정 저장 for 규칙 설계; 운항 조건
  // and 규칙집 저장 for the timetable; the panels' buttons, the speed and 재생 for the scene. The rule pages are laid out
  // on the background itself, the situations as a docked column on their left; 장면 재생 is a scene with its panels
  // floating over it (shell/scene_panels.js). Without the frame (a test's bare host) the bar stays in the page.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null,divider=()=>h('span',{class:'adt-bar-divider','aria-hidden':'true'});
    this.root=h('div',{class:'vs-root pl-root',role:'region','aria-label':'PSUSim'});
    // The timetable rulebook. Its name opens the file menu: the name itself, and a template or a saved one to open.
    this.nameInput=h('input',{class:'adt-input adt-input--s pl-docmenu__name',type:'text',maxLength:80,'aria-label':'규칙집 이름',
      onchange:()=>this.edit(book=>({...clone(book),name:this.nameInput.value.trim()||'새 규칙집'}),false)});
    this.templateSelect=h('select',{class:'adt-select adt-select--s pl-open','aria-label':'기본 틀 또는 저장한 규칙집 열기',title:'기본 틀 또는 저장한 규칙집 열기',
      onchange:()=>void this.loadFrom(this.templateSelect.value)});
    this.docName=h('span',{class:'pl-doc__name'});
    this.docPanel=h('div',{class:'pl-menu__panel pl-docmenu__panel'},
      h('label',{class:'pl-menu__field'},h('span',{text:'규칙집 이름'}),this.nameInput),
      h('label',{class:'pl-menu__field'},h('span',{text:'불러오기'}),this.templateSelect));
    this.docMenu=h('details',{class:'pl-menu pl-docmenu'},
      h('summary',{class:'adt-btn adt-btn--quiet adt-btn--s pl-menu__summary pl-docmenu__summary',title:'규칙집 이름, 불러오기'},this.docName,this.icon('down',14)),
      this.docPanel);
    // A question left in the menu goes with it: shut and opened again, the menu is as it was.
    this.docMenu.addEventListener?.('toggle',()=>{if(!this.docMenu.open)this.dropQuestion();});
    this.undoButton=this.button('',{icon:'undo',quiet:true,title:'되돌리기 (Ctrl+Z)',onclick:()=>this.step(-1)});
    this.redoButton=this.button('',{icon:'redo',quiet:true,title:'다시 하기 (Ctrl+Y)',onclick:()=>this.step(1)});
    for(const button of [this.undoButton,this.redoButton])button.className+=' adt-icon-btn';
    this.saveButton=this.button('규칙집 저장',{icon:'save',primary:true,onclick:()=>void this.save()});
    this.saveButton.className+=' pl-save';this.saveButton.setAttribute('aria-label','규칙집 저장');
    this.status=h('span',{class:'adt-chip adt-chip--fit pl-status',role:'status',hidden:true},this.statusText=h('span'));
    this.networkSelect=h('select',{class:'vs-select','aria-label':'항로망',onchange:()=>void this.setNetwork(this.networkSelect.value)});
    this.scenario=h('div',{class:'pl-scenario'});
    this.trafficCount=h('span',{class:'pl-traffic__count'});
    this.trafficSummary=h('summary',{class:'adt-btn adt-btn--quiet adt-btn--s pl-menu__summary pl-traffic__summary',title:'운항 조건','aria-label':'운항 조건'},
      this.icon('sliders',16),h('span',{class:'pl-traffic__label',text:'운항 조건'}),this.trafficCount);
    this.trafficPanel=h('details',{class:'pl-menu pl-traffic'},this.trafficSummary,
      h('div',{class:'pl-menu__panel pl-traffic__panel'},h('label',{class:'pl-inline'},h('span',{text:'항로망'}),this.networkSelect),this.scenario));
    this.side=h('nav',{class:'pl-side','aria-label':'판단 상황'});
    this.flow=h('section',{class:'pl-flow',id:'pl-design','aria-label':'시간표 규칙'});
    this.simulatorSide=h('nav',{class:'pl-side','aria-label':'시뮬레이터 판단 상황'});
    this.simulatorPane=h('section',{class:'pl-flow',id:'pl-simulator','aria-label':'기존 PSU 규칙 설계'});
    this.tabs=h('div',{class:'adt-seg pl-tabs',role:'group','aria-label':'작업 화면'});
    for(const [id,text] of [['simulator','규칙 설계'],['design','시간표 규칙'],['impact','시간표 결과'],['scene','장면 재생']])this.tabs.append(
      h('button',{type:'button',text,dataset:{tab:id},'aria-controls':`pl-${id}`,onclick:()=>this.setTab(id)}));
    this.impact=h('section',{class:'pl-pane',id:'pl-impact',dataset:{pane:'impact'},'aria-label':'결과 비교'});
    // 장면 재생: the network fills the page; what was decided and the timeline float over it.
    this.sceneHost=h('div',{class:'pl-scene__map'});this.caption=h('div',{class:'pl-scene__caption'});
    this.slider=h('input',{type:'range',class:'vs-slider pl-timeline__slider',min:0,max:0,step:1,value:'0','aria-label':'장면 시각'});
    this.slider.oninput=()=>{this.play.t=Number(this.slider.value);this.showMoment();};
    this.rangeFrom=h('span',{class:'pl-timeline__edge'});this.rangeTo=h('span',{class:'pl-timeline__edge'});
    this.playbar=h('div',{class:'pl-timeline'},this.rangeFrom,this.slider,this.rangeTo);
    this.scenePane=h('section',{class:'pl-scene',id:'pl-scene',dataset:{pane:'scene'},'aria-label':'장면 재생'},this.sceneHost);
    this.sceneClock=h('strong',{class:'pl-clock',role:'timer','aria-label':'장면 시각'});
    this.speedSelect=h('select',{class:'adt-select adt-select--s pl-speed','aria-label':'재생 속도',title:'재생 속도',
      onchange:()=>{this.play.speed=Number(this.speedSelect.value);}});
    this.playButton=this.button('재생',{icon:'start',primary:true,onclick:()=>this.togglePlayback()});
    this.playButton.className+=' pl-play';
    // What the view works on, beside the views; at the bar's end, as on every page of the frame: what opens a sheet or a
    // panel, the divider, then the state and the one main action.
    this.studyDoc=h('div',{class:'pl-doc'},this.docMenu,this.undoButton,this.redoButton);
    this.sceneDoc=h('div',{class:'pl-doc pl-doc--scene'},this.sceneClock);
    const views=h('div',{class:'pl-frame pl-frame--views'},this.tabs,this.studyDoc,this.sceneDoc);
    this.simulatorTools=h('div',{class:'pl-frame pl-bar__tools'});
    this.studyTools=h('div',{class:'pl-frame pl-bar__tools'},this.trafficPanel,divider(),this.status,this.saveButton);
    this.sceneTools=h('div',{class:'pl-frame pl-bar__tools'});
    const end=h('div',{class:'pl-frame pl-frame--end'},this.simulatorTools,this.studyTools,this.sceneTools);
    this.bar=frame?null:h('header',{class:'pl-bar','data-toolbar':''},views,h('span',{class:'pl-bar__spacer'}),end);
    this.root.append(...(this.bar?[this.bar]:[]),
      h('div',{class:'pl-body'},this.simulatorSide,this.simulatorPane,this.side,this.flow,this.impact,this.scenePane));
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(views);frame.tools.append(end);}
    this.frameNodes=frame?[views,end]:[];
    const P=this.panels=new ScenePanels({document:this.document,host:this.scenePane,toggles:this.sceneTools,page:frame?.key??PAGE,label:'장면 패널',
      onChange:()=>this.placeSheet()});
    this.decisionPanel=P.add({id:'decision',title:'판단',icon:'branch',dock:'left',open:true,body:this.caption});
    this.timelinePanel=P.add({id:'timeline',title:'타임라인',icon:'timeline',dock:'bottom',open:true,body:this.playbar,width:'720px'});
    // On a phone held upright the panels are one sheet along the scene's foot, as tall as what it holds.
    const Sizes=this.window?.ResizeObserver;
    if(Sizes){this.sheetWatch=new Sizes(()=>this.placeSheet());this.sheetWatch.observe(P.root);}
    this.sceneTools.append(divider(),this.speedSelect,this.playButton);
    this.renderTabs();this.paintPlay();
    // The menus in the bar close with Escape where they are, or when the pointer goes down anywhere else.
    for(const part of [views,end])part.addEventListener?.('keydown',event=>{
      if(event.key!=='Escape')return;
      const menu=[this.docMenu,this.trafficPanel].find(item=>item.open);
      if(!menu)return;
      event.preventDefault();event.stopPropagation();menu.open=false;menu.querySelector('summary')?.focus?.();
    });
    this.onOutside=event=>{for(const menu of [this.docMenu,this.trafficPanel])if(menu.open&&!menu.contains(event.target))menu.open=false;};
    this.root.addEventListener?.('keydown',event=>{
      if(this.tab==='simulator'||!(event.ctrlKey||event.metaKey))return;
      const key=event.key.toLowerCase();
      if(key==='z'){event.preventDefault();this.step(event.shiftKey?1:-1);}else if(key==='y'){event.preventDefault();this.step(1);}
    });
    this.map=new SceneMap({document:this.document,host:this.sceneHost});
    // The example picture is kept across redraws of the flow so it goes on playing.
    this.exampleStage=h('div',{class:'pl-example__stage'});this.exampleCaption=h('p',{class:'pl-example__caption'});
    this.example=new ExamplePlay({document:this.document,window:this.window,host:this.exampleStage});
  }
  // A phone held upright keeps every panel in one sheet along the scene's foot (shell/scene_panels.js sheet()): the network
  // is drawn in what the sheet leaves above it (--pl-sheet, psu_lab.css).
  placeSheet(){
    const panels=this.panels,cover=panels?.sheet?.()?sceneInsets(this.scenePane,{panels}).bottom:0;
    this.scenePane?.style?.setProperty?.('--pl-sheet',`${Math.round(cover)}px`);
  }
  // A press anywhere outside an open menu of the bar closes it, while the page is in sight.
  listen(on=true){
    if(on===this.listening)return;
    this.listening=on;
    if(on)this.document.addEventListener?.('pointerdown',this.onOutside,true);else this.document.removeEventListener?.('pointerdown',this.onOutside,true);
  }
  async start(){
    this.listen();
    try{
      this.options=await this.api.options();this.vocabulary=this.options.rulebook;this.traffic=clone(this.options.traffic);
      if(this.options.simulator_rules){
        new SimulatorRulebook({document:this.document,policy:this.options.simulator_rules,side:this.simulatorSide,
          pane:this.simulatorPane,tools:this.simulatorTools,save:changes=>this.api.saveSimulatorRules(changes)});
      }else{
        this.simulatorPane.replaceChildren(this.h('p',{class:'adt-empty',text:'기존 PSU 규칙 없음'}));
      }
      const first=this.vocabulary.templates[0];
      if(first.id==='simulation_psu')this.selected='arrival_fato';
      this.history=new History(clone(first.rulebook));this.networkId=this.options.networks[0].id;
      await this.refreshStudies();
      this.networkSelect.replaceChildren(...this.options.networks.map(n=>this.h('option',{value:n.id,text:n.name})));
      this.network=(await this.api.network(this.networkId)).network;this.map.setNetwork(this.network);
      this.renderAll();
      // The same starting rulebook and traffic are used for the initial comparison.
      this.baseline={label:first.label,result:await this.api.analyze({rulebook:first.rulebook,network:this.networkId,traffic:this.traffic})};
      await this.run();
    }catch(error){
      if(!this.history){
        const {text,title}=failure('규칙 불러오기 실패',error);
        this.simulatorPane.replaceChildren(this.h('p',{class:'adt-empty',text,title}));
      }
      this.fail('열기 실패',error);
    }
    return this;
  }
  // The status chip: level is ok, danger or busy; the words say it too. `title` holds what the chip is too short for.
  say(text,level='',title=text){
    this.statusText.textContent=text;this.status.title=title;this.status.hidden=!text;this.status.dataset.level=level;
    this.status.dataset.tone=level==='busy'?'info':level;
  }
  // A failure as one short line, its full story in the tooltip.
  fail(prefix,error){const {text,title}=failure(prefix,error);this.say(text,'danger',title);}
  label(kind,id){return this.vocabulary[kind].find(item=>item.id===id)?.label??id;}

  // ---- editing ---------------------------------------------------------------
  edit(change,rerun=true){
    const current=this.book,next=change(current);
    if(next===current||JSON.stringify(next)===JSON.stringify(current))return;
    this.history.commit(next);this.dirty=true;this.nameInput.value=next.name;this.renderHistory();
    if(rerun){this.schedule();this.renderFlow();}
  }
  step(direction){
    if(direction<0)this.history.undo();else this.history.redo();
    this.nameInput.value=this.book.name;this.renderHistory();this.schedule();this.renderFlow();
  }
  renderHistory(){
    this.undoButton.disabled=!this.history.canUndo;this.redoButton.disabled=!this.history.canRedo;this.nameInput.title=this.book.name;
    this.docName.textContent=this.book.name;this.docName.title=this.book.name;
  }
  setTraffic(changes){this.traffic={...this.traffic,...changes};this.dirty=true;this.renderScenario();this.schedule(true);}
  schedule(rebase=false){
    if(this.runTimer!==null)this.clearTimer(this.runTimer);
    this.rebase=this.rebase||rebase;
    ++this.runSeq;this.root.dataset.running='true';this.say('계산 중','busy');
    if(this.pinButton)this.pinButton.disabled=true;
    this.runTimer=this.setTimer(()=>{this.runTimer=null;void this.run();},this.runDelayMs);
  }
  async run(){
    if(this.runTimer!==null){this.clearTimer(this.runTimer);this.runTimer=null;}
    const sequence=++this.runSeq,body={rulebook:this.book,network:this.networkId,traffic:this.traffic};
    const rebase=this.rebase,baseline=this.baseline;
    this.root.dataset.running='true';this.say('계산 중','busy');
    if(this.pinButton)this.pinButton.disabled=true;
    try{
      // A change of traffic or network moves the baseline too, or the comparison would mean nothing.
      const reference=rebase&&baseline?await this.api.analyze({...body,rulebook:baseline.rulebook??baseline.result.rulebook}):null;
      if(sequence!==this.runSeq||this.disposed)return;
      const result=await this.api.analyze(body);
      if(sequence!==this.runSeq||this.disposed)return;
      if(reference)this.baseline={...baseline,result:reference};
      this.rebase=false;
      this.result=result;this.failed='';
      if(this.event)this.event=result.events.find(e=>e.flight===this.event.flight&&e.situation===this.event.situation)??null;
      this.say('분석 완료','ok',`${number(result.totals.planned)}편 분석 완료`);
    }catch(error){
      if(sequence!==this.runSeq||this.disposed)return;
      this.failed=error?.message||'계산 실패';this.fail('계산 실패',error);
    }finally{if(sequence===this.runSeq)delete this.root.dataset.running;}
    this.renderSide();this.renderRuleUsage();this.renderImpact();this.renderScene();
  }
  renderAll(){
    this.nameInput.value=this.book.name;this.renderHistory();this.renderScenario();this.renderSide();this.renderFlow();this.renderTabs();
    this.renderImpact();this.renderScene();
  }

  // ---- top bar ---------------------------------------------------------------
  renderScenario(){
    const t=this.traffic,h=this.h.bind(this);
    const secondsField=(key,label,min)=>h('label',{class:'pl-inline'},h('span',{text:label}),
      this.numberInput(t[key]??0,{min,max:1800,step:5,label,onChange:value=>this.setTraffic({[key]:value})}),h('span',{text:'초'}));
    // The summary keeps its icon and name; the day's count follows them and is said with them to a screen reader.
    this.trafficCount.textContent=`${number(t.daily_flights)}편/일`;
    this.trafficSummary.title=`운항 조건: ${number(t.daily_flights)}편/일`;this.trafficSummary.setAttribute('aria-label',this.trafficSummary.title);
    // A traffic without the separation settings leaves nothing in their place (replaceChildren would write "null").
    this.scenario.replaceChildren(
      h('label',{class:'pl-inline'},h('span',{text:'하루 운항 편수'}),this.numberInput(t.daily_flights,{min:50,max:this.options.limits.daily_flights,step:50,
        label:'하루 운항 편수',onChange:v=>this.setTraffic({daily_flights:Math.round(v)})}),h('span',{text:'편'})),
      h('div',{class:'pl-inline'},h('span',{text:'고도층 수'}),this.seg([[1,'1'],[2,'2'],[3,'3']],t.altitude_levels,v=>this.setTraffic({altitude_levels:v}),'고도층 수')),
      h('label',{class:'pl-inline',title:'이 시간보다 늦으면 연착'},h('span',{text:'연착 기준'}),this.numberInput(t.late_s/60,{min:1,max:240,step:1,
        label:'연착 기준(분)',onChange:v=>this.setTraffic({late_s:v*60})}),h('span',{text:'분'})),
      ...(t.mixed_separation_s===undefined?[]:[h('div',{class:'pl-traffic__spacing'},h('strong',{text:'분리 간격'}),
        secondsField('departure_separation_s','이륙 → 이륙',5),
        secondsField('arrival_separation_s','착륙 → 착륙',5),
        secondsField('mixed_separation_s','이륙 ↔ 착륙',5),
        secondsField('entry_separation_s','도착 진입 간격',0),
        h('div',{class:'pl-inline'},h('span',{text:'도착 대기열'}),this.seg([[true,'FATO별'],[false,'버티포트별']],
          t.entry_per_fato??true,v=>this.setTraffic({entry_per_fato:v,entry_separation_s:t.entry_separation_s??0}),'도착 대기열 기준')))]));
  }
  async refreshStudies(){
    const studies=(await this.api.studies()).studies,h=this.h.bind(this);
    // replaceChildren would write a missing group as the word "null": only the groups that exist are passed.
    this.templateSelect.replaceChildren(h('option',{value:'',text:'규칙집 선택'}),
      h('optgroup',{label:'기본 틀'},...this.vocabulary.templates.map(t=>h('option',{value:`template:${t.id}`,text:t.label,title:t.line}))),
      ...(studies.length?[h('optgroup',{label:'저장한 규칙집'},...studies.map(s=>h('option',{value:`study:${s.id}`,text:s.name})))]:[]));
    this.templateSelect.value='';
  }
  // Unsaved changes are asked about under the choice that asked, in the file menu, never in a browser dialog
  // (DESIGN.md, studio_kit askInSheet): the choice stays shown above the question, 버리고 열기 opens it, 취소 leaves
  // everything as it was.
  async loadFrom(value,{discard=false}={}){
    if(!value){this.templateSelect.value='';return;}
    if(this.dirty&&!discard){
      askInSheet(this,this.docPanel,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',
        onYes:()=>void this.loadFrom(value,{discard:true}),onNo:()=>{this.templateSelect.value='';this.templateSelect.focus?.({preventScroll:true});}});
      return;
    }
    this.dropQuestion();this.docMenu.open=false;
    const [kind,id]=value.split(':');
    try{
      if(kind==='template'){
        if(id==='simulation_psu'){
          const updated=await this.api.options();
          this.options=updated;this.vocabulary=updated.rulebook;
        }
        const template=this.vocabulary.templates.find(t=>t.id===id);
        this.history.reset(clone(template.rulebook));this.studyId=null;
        if(template.traffic){this.traffic={...this.traffic,...template.traffic};this.rebase=true;}
      }else{
        const {study}=await this.api.study(id);
        this.history.reset(study.rulebook);this.studyId=study.id;this.traffic=study.traffic;
        if(this.options.networks.some(n=>n.id===study.network)&&study.network!==this.networkId){await this.setNetwork(study.network,false);}
        this.rebase=true;
      }
      this.dirty=false;this.event=null;this.openRule=null;this.renderAll();await this.run();
    }catch(error){this.fail('불러오기 실패',error);}
  }
  // The question and the choice it was about go together: the list is back at 규칙집 선택.
  dropQuestion(){for(const row of this.docPanel?.querySelectorAll?.('.vs-ask')??[])row.remove?.();this.templateSelect.value='';}
  async setNetwork(id,rerun=true){
    try{
      this.network=(await this.api.network(id)).network;this.networkId=id;this.networkSelect.value=id;this.map.setNetwork(this.network);
      this.event=null;this.rebase=true;this.dirty=true;
      if(rerun)await this.run();
    }catch(error){this.networkSelect.value=this.networkId;this.fail('항로망 변경 실패',error);}
  }
  async save(){
    if(this.busy)return;this.busy=true;this.saveButton.disabled=true;
    try{
      const body={rulebook:this.book,network:this.networkId,traffic:this.traffic};
      const {study}=this.studyId?await this.api.update(this.studyId,body):await this.api.create(body);
      this.studyId=study.id;this.dirty=false;await this.refreshStudies();this.say('저장됨','ok',`${study.name} 저장됨`);
    }catch(error){this.fail('저장 실패',error);}
    finally{this.busy=false;this.saveButton.disabled=false;}
  }

  // ---- left: the situations ---------------------------------------------------
  selectSituation(id){
    if(this.selected===id)return;
    this.selected=id;this.filter='';this.openRule=null;
    this.renderSide();this.renderFlow();this.renderImpact();
    if(this.tab==='design')this.flow.scrollTop=0;
  }
  renderSide(){
    const h=this.h.bind(this);
    const choices=[...this.vocabulary.situations,{id:ORDER,label:'처리 순서',ask:'비슷한 시간에 들어온 요청 중 어느 편에 항로와 시설을 먼저 배정할지'}];
    const focused=this.document.activeElement;
    const focusedId=this.side.contains(focused)?focused.dataset.situation:null;
    // What each situation is about is its tooltip; the list itself only names and counts.
    const rows=choices.map(({id,label,ask})=>{
      const stats=this.result?.situations.find(s=>s.id===id);
      const note=id===ORDER?this.label('order_keys',this.book.order.key):stats?`${number(stats.count)}건`:'';
      return h('button',{type:'button',class:'pl-situation',dataset:{situation:id},'aria-pressed':String(this.selected===id),title:ask,
        onclick:()=>this.selectSituation(id)},h('span',{class:'pl-situation__title',text:label}),h('span',{class:'pl-situation__note',text:note}));
    });
    const select=this.dropdown(choices,this.selected,value=>this.selectSituation(value),'판단 상황');
    const wasSelect=this.side.contains(focused)&&focused===this.situationSelect;
    this.situationSelect=select;
    this.side.replaceChildren(h('h2',{class:'pl-side__title',text:'판단 상황'}),h('div',{class:'pl-situations'},...rows),
      h('label',{class:'pl-situation-picker'},h('span',{text:'판단 상황'}),select));
    if(wasSelect)select.focus?.({preventScroll:true});
    else rows.find(row=>row.dataset.situation===focusedId)?.focus?.({preventScroll:true});
  }

  // ---- centre: the rules as a flow ----------------------------------------------
  actionControls(then,spec,onChange,label){
    const h=this.h.bind(this),options=spec.actions.map(id=>({id,label:this.label('actions',id)}));
    const action=this.vocabulary.actions.find(item=>item.id===then.action),box=h('div',{class:'pl-then',dataset:{tone:ACTION_TONES[then.action]??'plain'}});
    // What the action does is the tooltip of its choice, not a sentence under it.
    const note=then.action==='slow_down'?'앞 구간의 비행 시간을 이 비율까지 늘려 간격 확보':action?.note??'';
    const select=this.dropdown(options,then.action,value=>onChange(value,undefined),label);
    if(note)select.title=note;
    box.append(select);
    if(action?.limit){
      const unset=then.action==='slow_down'?'기본 20':then.action==='air_hold'?'체공 한도':then.action==='wait_on_fato'?'기본 30':'제한 없음';
      const input=h('input',{type:'number',class:'vs-input pl-limit',value:then.limit??'',min:action.limit.min,max:action.limit.max,step:action.limit.step,
        placeholder:unset,'aria-label':action.limit.label,title:action.limit.label});
      input.onchange=()=>{const raw=input.value===''?undefined:Math.min(action.limit.max,Math.max(action.limit.min,Number(input.value)));onChange(then.action,raw);};
      box.append(h('label',{class:'pl-then__limit'},h('span',{text:'최대'}),input,h('span',{text:action.limit.unit})));
    }
    return box;
  }
  usage(item,skipped=0){
    const h=this.h.bind(this),bar=h('span',{class:'pl-usage__fill'});bar.style.setProperty('width',`${Math.round(item.share*100)}%`);
    return h('span',{class:'pl-usage',title:'지난 실행에서 이 규칙이 답한 횟수'},h('span',{class:'pl-usage__track'},bar),
      h('span',{class:'pl-usage__text',text:`적용 ${number(item.count)}건, ${Math.round(item.share*100)}%`}),
      // Matched but could not be carried out (no other FATO, the limit passed): worth knowing when a rule looks idle.
      skipped?h('span',{class:'pl-usage__skipped',title:'조건은 맞았지만 실행할 수 없어 다음 규칙으로 넘어간 횟수',text:`실행 불가 ${number(skipped)}건`}):null);
  }
  renderRuleUsage(){
    if(this.selected===ORDER)return;
    const stats=this.result?.situations.find(s=>s.id===this.selected);
    const skips=skippedByRule(this.result?.events??[],this.selected);
    for(const item of ruleUsage(entryOf(this.book,this.selected),stats)){
      const slot=Array.from(this.flow.querySelectorAll('[data-rule-usage]')).find(node=>node.dataset.ruleUsage===item.id);
      slot?.replaceChildren(...(stats?[this.usage(item,skips.get(item.id)??0)]:[]));
    }
  }
  ruleHeader(rule,index,expanded){
    const h=this.h.bind(this);
    const button=h('button',{type:'button',class:'pl-rule__toggle','aria-expanded':String(expanded),dataset:{editRule:rule.id},onclick:()=>{
      this.openRule=expanded?null:rule.id;this.renderFlow();
      this.flow.querySelector(`[data-edit-rule="${CSS.escape(rule.id)}"]`)?.focus();
    }},
    h('span',{class:'pl-rule__index',text:String(index+1)}),
    h('span',{class:'pl-rule__summary'},
      h('span',{text:rule.when.map(c=>conditionText(c,this.vocabulary)).join(' 그리고 ')}),
      h('strong',{text:`→ ${actionText(rule.then,this.vocabulary)}`})),
    h('span',{class:'pl-rule__toggle-label',text:expanded?'접기':'편집'}));
    return button;
  }
  renderFlow(){
    if(!this.vocabulary||!this.history)return;
    const h=this.h.bind(this);
    if(this.selected===ORDER){
      const order=this.book.order;
      this.example.pause();
      const windowField=this.field('같이 묶어 보는 시간',this.numberInput(order.window_s,{min:0,max:1800,step:30,label:'묶어 보는 시간',
        onChange:v=>this.edit(book=>setOrder(book,{window_s:v}))}),'초');
      windowField.title='요청한 순서대로 처리하면 쓰이지 않음';
      const card=this.card('먼저 처리할 편',this.seg(this.vocabulary.order_keys.map(k=>[k.id,k.label]),order.key,key=>this.edit(book=>setOrder(book,{key})),'처리 순서'),
        windowField);
      card.classList?.add('pl-order');
      this.flow.replaceChildren(card);
      return;
    }
    const spec=this.vocabulary.situations.find(item=>item.id===this.selected),entry=entryOf(this.book,spec.id);
    const V=this.vocabulary,S=spec.id;
    const samples=SAMPLES[S]??SAMPLES.other;
    const context=sampleContext(S,this.sample);
    const example=h('section',{class:'pl-example'},h('div',{class:'pl-example__head'},h('h3',{text:'예시로 확인'}),
      this.seg(samples.map((sample,index)=>[index,sample.label]),this.sample,index=>{this.sample=index;this.renderFlow();},'예시로 볼 경우')),
      this.exampleStage,this.exampleCaption,
      h('details',{class:'pl-example__context'},h('summary',{text:'예시 입력값'}),
        h('dl',{},...V.conditions.flatMap(c=>[h('dt',{text:c.label}),h('dd',{
          text:c.kind==='flag'?(context[c.id]?'사용':'미사용'):`${context[c.id]} ${c.unit}`,
        })]))));
    const chart=h('div',{class:'pl-chart'},
      h('div',{class:'pl-chart__head'},h('h3',{text:'조건 규칙',title:'위에서부터 확인해 조건에 맞고 실행할 수 있는 첫 행동 적용'}),
        entry.rules.length<V.limits.rules?h('div',{class:'pl-add'},this.button('규칙 추가',{icon:'plus',onclick:()=>{
          this.openRule=nextRuleId(entry);this.edit(book=>addRule(book,S,V));
          this.flow.querySelector(`[data-edit-rule="${this.openRule}"]`)?.focus();
        }})):null),
      entry.rules.length?null:h('p',{class:'pl-rule-empty',text:'조건 규칙 없음, 기본 행동만 적용'}));
    entry.rules.forEach((rule,index)=>{
      const expanded=rule.id===this.openRule;
      const card=h('article',{class:'pl-rule',dataset:{rule:rule.id}},this.ruleHeader(rule,index,expanded));
      const footer=h('div',{class:'pl-rule__usage',dataset:{ruleUsage:rule.id}});
      chart.append(card);
      if(!expanded){card.append(footer);return;}
      const when=h('div',{class:'pl-if'},h('h4',{class:'pl-field-title',text:'조건'}));
      rule.when.forEach((condition,c)=>{
        const meta=V.conditions.find(item=>item.id===condition.field);
        if(c)when.append(h('span',{class:'pl-if__and',text:'그리고'}));
        const change=changes=>this.edit(book=>setCondition(book,S,rule.id,c,changes));
        const controls=meta.kind==='flag'
          ? [this.dropdown([{id:'>=',label:'사용'}, {id:'<',label:'미사용'}],condition.op,op=>change({op}),`${meta.label} 사용 여부`)]
          : [this.numberInput(condition.value,{min:meta.min,max:meta.max,step:meta.step,label:`${meta.label} 기준값`,onChange:value=>change({value})}),
            h('span',{class:'pl-chip__unit',text:meta.unit}),
            this.dropdown(V.operators,condition.op,op=>change({op}),'비교 조건')];
        when.append(h('div',{class:'pl-chip'},
          this.dropdown(V.conditions,condition.field,field=>{
            const next=V.conditions.find(item=>item.id===field);
            change(next.kind==='flag'?{field,op:'>=',value:1}:{field,value:Math.min(next.max,Math.max(next.min,condition.value))});
          },'조건 항목'),
          ...controls,
          rule.when.length>1?this.button('',{icon:'minus',quiet:true,title:'이 조건 빼기',onclick:()=>this.edit(book=>removeCondition(book,S,rule.id,c))}):null));
      });
      if(rule.when.length<V.limits.conditions)when.append(this.button('조건 추가',{icon:'plus',quiet:true,onclick:()=>this.edit(book=>addCondition(book,S,rule.id,V))}));
      const up=this.button('위로',{icon:'up',quiet:true,onclick:()=>this.edit(book=>moveRule(book,S,rule.id,-1))});
      const down=this.button('아래로',{icon:'down',quiet:true,onclick:()=>this.edit(book=>moveRule(book,S,rule.id,1))});
      up.disabled=index===0;down.disabled=index===entry.rules.length-1;
      const preview=this.button('이 행동 미리 보기',{quiet:true,onclick:()=>{
        this.preview=this.preview===rule.id?null:rule.id;
        preview.setAttribute('aria-pressed',String(this.preview===rule.id));this.showExample();
      }});
      preview.setAttribute('aria-pressed','false');
      card.append(h('div',{class:'pl-rule__body'},when,
        h('div',{class:'pl-rule__then'},h('h4',{class:'pl-field-title',text:'조건 충족 시'}),
          this.actionControls(rule.then,spec,(action,limit)=>this.edit(book=>setThen(book,S,rule.id,action,limit)),`${index+1}번 규칙의 행동`)),
        h('div',{class:'pl-rule__tools'},up,down,this.button('삭제',{icon:'trash',quiet:true,onclick:()=>{
          this.openRule=null;this.edit(book=>removeRule(book,S,rule.id));
        }}),preview)),footer);
    });
    chart.append(h('article',{class:'pl-rule pl-rule--otherwise',dataset:{rule:'otherwise'}},
      h('div',{class:'pl-rule__body'},h('h3',{text:'기본 행동',title:entry.rules.length?'적용할 수 있는 조건 규칙이 없을 때 사용':'이 상황에서 먼저 시도할 행동'}),
        this.actionControls(entry.otherwise,spec,(action,limit)=>this.edit(book=>setOtherwise(book,S,action,limit)),'기본 행동'),
        h('div',{class:'pl-rule__usage',dataset:{ruleUsage:'otherwise'}}))));
    // The situation is named by the list on the left; the editor starts with its rules.
    this.flow.replaceChildren(h('div',{class:'pl-editor','aria-label':spec.label},chart,h('div',{class:'pl-preview'},example)));
    this.preview=null;this.showExample();this.renderRuleUsage();
  }
  // Plays what the rules do in the sample case, or what one rule does while the pointer is on it.
  showExample(){
    if(this.tab!=='design'||this.selected===ORDER||!this.vocabulary)return;
    const entry=entryOf(this.book,this.selected),samples=SAMPLES[this.selected]??SAMPLES.other,sample=samples[this.sample]??samples[1];
    const hovered=this.preview&&entry.rules.find(rule=>rule.id===this.preview);
    const answer=hovered?{rule:hovered.id,then:hovered.then}:evaluate(entry,sampleContext(this.selected,this.sample));
    const which=answer.rule==='otherwise'?'기본 행동':`${entry.rules.findIndex(rule=>rule.id===answer.rule)+1}번 규칙`;
    const label=actionText(answer.then,this.vocabulary);
    this.example.set(this.selected,answer.then.action,label);
    this.exampleCaption.replaceChildren(this.h('span',{text:hovered?`${which} 미리 보기`:`${sample.label}, ${which}`}),
      this.h('span',{class:'pl-tagged',dataset:{tone:ACTION_TONES[answer.then.action]??'plain'},text:label}));
    for(const row of this.flow.querySelectorAll?.('.pl-rule')??[])
      row.dataset.answers=String((row.dataset.rule??'otherwise')===answer.rule);
  }
  eventTable(spec,stats){
    const h=this.h.bind(this),all=(this.result?.events??[]).filter(e=>e.situation===spec.id);
    const shown=all.filter(e=>!this.filter||e.action===this.filter),actions=Object.keys(stats?.actions??{});
    const filter=this.dropdown([{id:'',label:'모든 행동'},...actions.map(id=>({id,label:id==='unresolved'?'풀지 못함':this.label('actions',id)}))],
      actions.includes(this.filter)?this.filter:'',value=>{
        this.filter=value;this.renderImpact();this.impact.querySelector('.pl-events__head select')?.focus();
      },'행동으로 거르기');
    const head=h('div',{class:'pl-events__head'},h('h3',{text:`${spec.label} 판단 기록`}),filter,
      h('span',{class:'vs-note',text:shown.length>EVENT_ROWS?`${number(shown.length)}건 중 처음 ${EVENT_ROWS}건`:`${number(shown.length)}건`}));
    if(!shown.length)return h('section',{class:'pl-events'},head,h('p',{class:'adt-empty',text:all.length?'해당 기록 없음':'발생 기록 없음'}));
    const cost=e=>[e.ground_s&&`출발 대기 ${duration(e.ground_s)}`,e.fato_wait_s&&`FATO 대기 ${duration(e.fato_wait_s)}`,
      e.hold_s&&`공중 ${duration(e.hold_s)}`,e.slow_s&&`감속 ${duration(e.slow_s)}`,
      e.extra_m&&`+${number(e.extra_m/1000,1)} km`].filter(Boolean).join(', ')||'—';
    const rows=shown.slice(0,EVENT_ROWS).map(e=>h('tr',{class:'pl-event',dataset:{picked:String(this.event?.seq===e.seq)},
      onclick:event=>{if(!event.target.closest('button'))this.pick(e);}},
      h('td',{},h('button',{type:'button',class:'pl-event__open',text:clock(e.at_s),'aria-label':`${clock(e.at_s)} ${flightName(e.flight)} 장면 보기`,onclick:()=>this.pick(e)})),
      h('td',{text:flightName(e.flight)}),h('td',{text:this.placeName(e)}),h('td',{text:duration(e.needed_s)}),
      h('td',{},h('span',{class:'pl-tagged',dataset:{tone:ACTION_TONES[e.action]??'plain'},text:e.action==='unresolved'?'풀지 못함':this.label('actions',e.action)})),
      h('td',{text:cost(e)})));
    return h('section',{class:'pl-events'},head,
      h('div',{class:'pl-events__scroll',title:'시각을 누르면 그때 장면과 판단 근거'},h('table',{class:'vs-table pl-events__table'},
      h('thead',{},h('tr',{},...['시각','운항편','위치','필요 시간','적용 행동','영향'].map(text=>h('th',{text})))),h('tbody',{},...rows))));
  }
  placeName(event){
    const {kind,id}=event.place,network=this.network,vp=key=>network.vertiports.find(v=>v.id===key)?.name??key;
    const end=key=>key.startsWith('fato:')?vp(key.split(':')[1]):network.nodes.find(n=>n.id===key)?.name??key;
    if(kind==='fato')return `${vp(id.split(':')[1])} ${id.split(':')[2]}`;
    if(kind==='vertiport')return vp(id);
    if(kind==='node')return end(id);
    const link=network.links.find(l=>l.id===id);return link?`${end(link.from)} → ${end(link.to)}`:id;
  }

  // ---- right: impact ----------------------------------------------------------
  setTab(tab){
    this.tab=tab;this.renderTabs();
    if(tab==='scene')this.renderScene();else this.stopPlayback();
    if(tab==='design')this.showExample();else this.example.pause();
  }
  // Each view brings its own parts of the bar: 규칙 설계 its save, the timetable views the rulebook and its save,
  // 장면 재생 its clock, panels and playback. The views themselves never move.
  renderTabs(){
    for(const button of this.tabs.children)button.setAttribute('aria-pressed',String(button.dataset.tab===this.tab));
    this.root.dataset.tab=this.tab;
    const simulator=this.tab==='simulator',scene=this.tab==='scene';
    this.simulatorPane.hidden=this.simulatorSide.hidden=this.simulatorTools.hidden=!simulator;
    this.studyDoc.hidden=this.studyTools.hidden=simulator||scene;
    this.sceneDoc.hidden=this.sceneTools.hidden=!scene;
    this.side.hidden=simulator||scene;this.flow.hidden=this.tab!=='design';
    this.impact.hidden=this.tab!=='impact';this.scenePane.hidden=!scene;
    this.docMenu.open=this.trafficPanel.open=false;
  }
  // One short line while there is nothing to show: still calculating, or why it failed.
  waiting(){
    const {text,title}=this.failed?failure('계산 실패',this.failed):{text:'계산 중',title:'계산 중'};
    return this.h('p',{class:'adt-empty',text,title});
  }
  renderImpact(){
    const h=this.h.bind(this),result=this.result,base=this.baseline?.result;
    if(!result){this.impact.replaceChildren(this.waiting());return;}
    const t=result.totals,b=base?.totals;
    const reference=(value,unit,places=0)=>value==null?'':`기준 ${number(value,places)}${unit}`;
    const lost=t.cancelled+t.unresolved;
    const tiles=h('div',{class:'vs-tiles'},
      this.tile('정시 도착률',`${number(t.on_time_pct,1)}%`,reference(b?.on_time_pct,'%',1)),
      this.tile('지상 대기 합계',`${number(t.ground_wait_min+(t.fato_wait_min??0))}분`,
        [reference(b?b.ground_wait_min+(b.fato_wait_min??0):null,'분'),t.fato_wait_min?`FATO 대기 ${number(t.fato_wait_min,1)}분`:null].filter(Boolean).join(', ')),
      this.tile('공중 대기 합계',`${number(t.air_hold_min)}분`,reference(b?.air_hold_min,'분')),
      this.tile('감속 시간 합계',`${number(t.slow_min)}분`,reference(b?.slow_min,'분')),
      this.tile('추가 비행 거리',`${number(t.extra_km)} km`,reference(b?.extra_km,' km')),
      this.tile('운항하지 못한 편',`${number(lost)}편`,lost?`결항 ${number(t.cancelled)}, 해결 못 함 ${number(t.unresolved)}`:reference(b?b.cancelled+b.unresolved:null,'편'),lost?'limiting':''));
    const compared=compareSituations(result,base),top=Math.max(1,...compared.flatMap(c=>[c.count,c.before??0]));
    const bars=h('div',{class:'pl-compare'},...compared.map(c=>{
      const now=h('span',{class:'pl-compare__now'}),was=h('span',{class:'pl-compare__was'});
      now.style.setProperty('width',`${c.count/top*100}%`);was.style.setProperty('width',`${(c.before??0)/top*100}%`);
      return h('button',{type:'button',class:'pl-compare__row','aria-pressed':String(c.id===this.selected),onclick:()=>this.selectSituation(c.id)},
        h('span',{class:'pl-compare__label',text:this.label('situations',c.id)}),h('span',{class:'pl-compare__bars'},was,now),
        h('span',{class:'pl-compare__value',text:c.before===null||c.before===c.count?number(c.count):`${number(c.before)} → ${number(c.count)}`}));
    }));
    const places=result.places.slice(0,6).map(place=>({count:place.count,name:this.placeName({place})}));
    const most=Math.max(1,...places.map(p=>p.count));
    const spec=this.vocabulary.situations.find(item=>item.id===this.selected);
    const stats=result.situations.find(item=>item.id===this.selected);
    this.pinButton=this.button('현재 결과를 비교 기준으로',{quiet:true,onclick:()=>{
      this.baseline={label:this.book.name,result:this.result,rulebook:clone(this.book)};this.renderImpact();
    }});
    this.pinButton.disabled=Boolean(this.failed||this.root.dataset.running);
    const locations=this.card('판단이 몰린 곳',...places.map(p=>{
        const fill=h('span',{class:'pl-usage__fill'});fill.style.setProperty('width',`${p.count/most*100}%`);
        return h('div',{class:'pl-place'},h('span',{class:'pl-place__name',text:p.name}),h('span',{class:'pl-usage__track'},fill),h('span',{class:'pl-place__count',text:`${number(p.count)}건`}));
      }));
    // One summary line of the day, then the figures, the situations, the records and where and when.
    const summary=[`${number(t.planned)}편 중 ${number(t.completed)}편 완료`,`동시 비행 최대 ${number(t.peak_airborne)}대`,
      `판단 ${number(t.events)}번${t.events_truncated?' (기록 한도)':''}`,`비교 기준 ${this.baseline?.label??'없음'}`].join(', ');
    this.impact.replaceChildren(
      h('div',{class:'pl-baseline'},h('p',{class:'pl-baseline__text',text:summary,title:summary}),this.pinButton),
      tiles,
      h('div',{class:'pl-impact-grid'},
        this.card('상황별 판단 횟수',h('div',{class:'vs-legend'},h('span',{class:'pl-key pl-key--was',text:'기준'}),h('span',{class:'pl-key pl-key--now',text:'현재'})),bars),
        h('div',{class:'pl-records'},spec?this.eventTable(spec,stats):h('p',{class:'adt-empty',text:'상황 미선택'}))),
      h('div',{class:'pl-impact-grid pl-impact-grid--even'},locations,
        this.card('시간대별 운항',h('div',{class:'vs-scroll-x'},hourlyChart(this.document,result.hourly.map(r=>({...r,movements:r.arrivals+r.departures})))))));
  }

  // ---- right: one moment --------------------------------------------------------
  pick(event){
    this.event=event;this.stopPlayback();this.play.t=Math.max(event.at_s-60,this.sceneRange()[0]);
    this.setTab('scene');this.tabs.querySelector('[data-tab="scene"]')?.focus();
  }
  sceneRange(){
    const replay=this.result?.replay;if(!replay)return [0,0];
    if(!this.event)return [replay.start_s,replay.end_s];
    const flight=replay.flights.find(f=>f.id===this.event.flight),end=Math.max(this.event.at_s+SCENE_AFTER_S,flight?.pad_release_s??flight?.touchdown_s??0);
    return [Math.max(replay.start_s,Math.min(this.event.at_s-SCENE_BEFORE_S,flight?.requested_s??Infinity)),Math.min(replay.end_s,end)];
  }
  // 장면 재생: the decision in its panel (판단), the scene's clock beside the views, the timeline under the scene, the
  // speed and 재생 at the bar's end.
  renderScene(){
    const h=this.h.bind(this),result=this.result;
    this.paintPlay();
    if(!result){this.caption.replaceChildren(this.waiting());this.panels.setMeta('decision','');this.slider.disabled=true;return;}
    this.slider.disabled=false;
    const [from,to]=this.sceneRange();this.play.t=Math.max(from,Math.min(to,this.play.t||from));
    const e=this.event;
    if(e){
      const spec=this.vocabulary.situations.find(item=>item.id===e.situation),entry=entryOf(result.rulebook,e.situation);
      const rule=entry.rules.find(item=>item.id===e.rule);
      const why=e.action==='unresolved'?'적용할 수 있는 규칙 없음':rule?rule.when.map(c=>conditionText(c,this.vocabulary)).join(' 그리고 '):'기본 행동';
      const cost=[e.ground_s&&`출발 대기 ${duration(e.ground_s)}`,e.hold_s&&`공중 대기 ${duration(e.hold_s)}`,e.slow_s&&`감속 ${duration(e.slow_s)}`,
        e.fato_wait_s&&`접지 후 FATO 대기 ${duration(e.fato_wait_s)}`,
        e.extra_m&&`추가 비행 ${number(e.extra_m/1000,1)} km`].filter(Boolean).join(', ');
      this.panels.setMeta('decision',clock(e.at_s));
      this.caption.replaceChildren(
        h('div',{class:'pl-caption__head'},h('strong',{text:this.placeName(e)}),
          this.button('하루 전체 보기',{quiet:true,onclick:()=>{this.event=null;this.stopPlayback();this.play.t=0;this.renderScene();}})),
        h('p',{text:`${flightName(e.flight)}, ${spec.label}${e.other?`, 상대 ${flightName(e.other)}`:''}, ${duration(e.needed_s)} 부족`,title:spec.ask}),
        h('p',{class:'pl-caption__rule'},h('span',{class:'pl-caption__why',text:why}),h('span',{text:' → '}),
          h('span',{class:'pl-tagged',dataset:{tone:ACTION_TONES[e.action]??'plain'},text:e.action==='unresolved'?'풀지 못함':actionText({action:e.action},this.vocabulary)}),
          cost?h('span',{text:`, ${cost}`}):null),
        h('p',{class:'vs-note',text:[`쌓인 지연 ${duration(e.context.delay_s)}`,`체공 여유 ${duration(Math.max(0,e.context.reserve_s))}`,
          `탑승객 ${e.context.passengers}명`,e.refused.length?`건너뛴 규칙 ${e.refused.length}개`:null].filter(Boolean).join(', '),
          title:e.refused.length?'건너뛴 규칙: 조건은 맞았지만 실행할 수 없던 규칙':undefined}));
    }else{
      // The whole day: no decision is picked. The records are where one is picked.
      this.panels.setMeta('decision','하루 전체');
      this.caption.replaceChildren(h('div',{class:'pl-caption__head'},h('span',{class:'pl-caption__none',text:'판단 미선택',title:'시간표 결과의 판단 기록에서 시각을 눌러 선택'}),
        this.button('판단 기록 보기',{quiet:true,onclick:()=>{this.setTab('impact');this.tabs.querySelector('[data-tab="impact"]')?.focus?.();}})));
    }
    const speeds=e?[5,15,30]:[60,300,900];if(!speeds.includes(this.play.speed))this.play.speed=speeds[1];
    if(this.speedSelect.dataset.speeds!==speeds.join()){
      this.speedSelect.dataset.speeds=speeds.join();
      this.speedSelect.replaceChildren(...speeds.map(value=>h('option',{value:String(value),text:`${value}×`})));
    }
    this.speedSelect.value=String(this.play.speed);
    this.slider.min=String(from);this.slider.max=String(to);
    this.rangeFrom.textContent=clock(from);this.rangeTo.textContent=clock(to);
    this.showMoment();
  }
  showMoment(){
    if(!this.result||this.tab!=='scene')return;
    const e=this.event,ends=this.map.ends;
    this.map.show({flights:this.result.replay.flights,t:this.play.t,focus:e?[e.flight,e.other].filter(Boolean):[],mark:e?placeOf(e,this.network,ends):null});
    const now=clock(this.play.t);
    if(this.sceneClock.textContent!==now)this.sceneClock.textContent=now;
    this.slider.value=String(Math.round(this.play.t));
    this.panels.setMeta('timeline',`장면에 ${this.map.count??0}대`);
  }
  // 재생 and 일시정지 are one button, its word and mark saying which it does.
  paintPlay(){
    if(!this.playButton)return;
    const playing=this.play.playing,word=playing?'일시정지':'재생';
    this.playButton.replaceChildren(this.icon(playing?'pause':'start',16),this.h('span',{text:word}));
    this.playButton.title=word;this.playButton.setAttribute('aria-label',word);this.playButton.disabled=!this.result;
  }
  togglePlayback(){if(this.play.playing)this.stopPlayback();else this.startPlayback();this.paintPlay();}
  startPlayback(){
    const [from,to]=this.sceneRange();if(this.play.t>=to-1)this.play.t=from;
    this.play.playing=true;this.play.last=0;
    const raf=this.window?.requestAnimationFrame?.bind(this.window);if(!raf)return;
    const tick=now=>{
      if(!this.play.playing||this.disposed)return;
      const elapsed=this.play.last?Math.min(.25,(now-this.play.last)/1000):0;this.play.last=now;this.play.t+=elapsed*this.play.speed;
      if(this.play.t>=to){this.play.t=to;this.play.playing=false;this.renderScene();return;}
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){
    this.play.playing=false;if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);this.play.frame=null;
    this.paintPlay();
  }

  activate(){this.listen();this.showExample();this.showMoment();this.paintPlay();}
  deactivate(){this.listen(false);this.docMenu.open=this.trafficPanel.open=false;this.example.pause();this.stopPlayback();}
  destroy(){
    this.disposed=true;this.listen(false);this.example.destroy();this.stopPlayback();if(this.runTimer!==null)this.clearTimer(this.runTimer);
    this.map.destroy();this.sheetWatch?.disconnect();this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root.remove();
  }
}
