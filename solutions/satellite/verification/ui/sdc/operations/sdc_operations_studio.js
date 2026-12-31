// The SDC operations console: 통합 운용 시뮬레이션 (every satellite simulated), and with
// `hybrid` the same console for 하이브리드 운용 (some satellites' operating functions run on
// an engineering model or a verification PC, the rest simulated, in real time).
//
// There is one run, and it lives on the server. This page reads it once a second while it
// is on screen (GET /api/sdc) and draws everything from that one answer: the constellation
// in the middle, the run along the top, who runs what on the left, the chosen satellite,
// the mission and the verdicts on the right, faults and events below. It holds no state of
// the run itself; what the operator asks for is sent, and shown once the server answers.
// A run is started from the scenario chosen beside the title, a story the twin computes with the faults its plan
// brings at their times, or from 자유 운용, the configuration 궤도 설계 applied.
// The models behind the run are stand-ins and every place that names them says so.
import {DEFAULT_FAULT_S,DEFAULT_TARGET_PORT,FAULT_KINDS,bindingRows,configurationView,errorMessage,eventRows,faultRequest,faultRows,faultTargets,
  legend,missionView,missionsView,runStrip,satelliteDetail,satelliteRows,scenarioChoices,sceneFrame,storyView,targetRequest,verificationView} from './sdc_operations_model.js';
import {restView} from '../../../../orbit_design/ui/orbit_design_model.js';
import {recenterButton,spaceSceneTools} from '../../../../operations/ui/space_view.js';
import {ScenePanels} from '../../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../../platform/web/shell/scene_credits.js';
import {iconNode} from '../../../../../../platform/web/shell/icons.js';

const STYLE=new URL('./sdc_operations.css',import.meta.url).href;
const POLL_MS=1000,FOLLOW_MS=250,REQUEST_TIMEOUT_MS=5000;
// The representative missions are worked out by the server the first time they are asked for: that may take a while.
const MISSIONS_TIMEOUT_MS=60000;
// How many readings an armed 초기화 waits for its second press.
const RESET_ARM_POLLS=4;
const SCENE_STATUS={loading:'운용 시각화 불러오는 중',ready:'',error:'운용 시각화 표시 실패',imagery_error:'지구 영상 수신 오류'};
const TABS=[['state','상태','상태 연동'],['mission','임무','임무'],['verification','결과 분석','결과 분석']];
const MISSION_NOTES={idle:'대표 임무 계산 중',loading:'대표 임무 계산 중'};
// The run's state as the chip's tone: the word says it, the dot repeats it. Amber is kept for caution.
const RUN_TONES={running:'ok',finished:'info',error:'danger'};
const NO_SATELLITE='위성 미선택';

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-sdc-operations-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-sdc-operations-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class SdcOperationsStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,hybrid=false,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadScene=()=>import('/visualization/orbit_scene.js'),
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,window,host,hybrid:hybrid===true,fetch,style,loadScene,setTimer,clearTimer});
    this.active=false;this.timer=null;this.generation=0;this.leaving=null;
    // Every request takes a ticket; an answer older than one already shown is dropped.
    this.ticket=0;this.applied=0;
    this.state=null;this.failed=false;this.pending=false;this.selected=null;this.tab='state';
    this.notices={run:'',fault:'',binding:''};this.resetArmed=0;this.shownSpeed=null;
    this.fault={kind:'node',target:''};this.target={kind:'em'};
    // 결과 분석's representative missions: the same for every run, asked for once the tab is seen.
    this.missions={state:'idle',answer:null,error:''};
    this.scene=null;this.sceneOpening=null;this.sceneState='';this.colours=null;
    this.live={};this.kept=new Map();this.lists=new Map();
    this.onVisible=()=>{if(this.active&&!this.document.hidden)this.schedule(0);};
  }
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;this.leaving=globalThis.AbortController?new globalThis.AbortController():null;
    this.document.addEventListener?.('visibilitychange',this.onVisible);
    // The globe's credits go to the frame's 출처 (shell/scene_credits.js), not onto the scene.
    showCredits(this.document,this.creditOwner,{nodes:[this.creditBox],ion:true});
    this.paint();this.schedule(0);this.firstView=this.openScene();
    if(this.tab==='verification')void this.loadMissions();
  }
  get creditOwner(){return this.hybrid?'sdc_hybrid':'sdc_operations';}
  // Off screen it asks nothing, waits for nothing and holds no scene: the graphics memory goes back.
  deactivate(){
    this.active=false;this.generation++;this.pending=false;this.resetArmed=0;
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;this.document.removeEventListener?.('visibilitychange',this.onVisible);
    this.leaving?.abort();this.leaving=null;
    hideCredits(this.document,this.creditOwner);
    this.spaceTools?.detach();this.scene?.close();this.scene=null;this.sceneOpening=null;this.sceneState='';this.framed=undefined;
  }
  destroy(){this.deactivate();this.spaceTools?.destroy();this.spaceTools=null;this.sheetWatch?.disconnect();this.sheetWatch=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root?.remove();this.root=null;}

  // ---- reading and asking
  schedule(ms){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=this.setTimer(()=>{this.timer=null;void this.poll();},ms);
  }
  signal(ms=REQUEST_TIMEOUT_MS){
    const timeout=globalThis.AbortSignal?.timeout?.(ms),leaving=this.leaving?.signal;
    return timeout&&leaving&&globalThis.AbortSignal.any?globalThis.AbortSignal.any([timeout,leaving]):timeout??leaving;
  }
  async call(path,{method='GET',body,timeout}={}){
    let response;
    try{
      response=await this.fetch(path,{method,cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:this.signal(timeout)});
    }catch{throw new Error('서버 응답 없음');}
    let value=null;
    try{value=await response.json();}catch{/* an answer without a body is still an answer */}
    if(!response.ok){const error=new Error(errorMessage(value,response.status));error.status=response.status;throw error;}
    return value;
  }
  async poll(){
    if(!this.active||this.document.hidden)return;
    const generation=this.generation,ticket=++this.ticket;
    try{
      const state=await this.call('/api/sdc');
      if(generation!==this.generation)return;
      if(!state?.run)throw new Error('not a status');
      if(ticket>this.applied){this.applied=ticket;this.take(state);}
    }catch{
      if(generation!==this.generation)return;
      // The last good reading stays on screen, marked as no longer answered.
      if(ticket>this.applied)this.failed=true;
    }
    if(this.resetArmed>0)this.resetArmed--;
    this.paint();
    if(this.active)this.schedule(POLL_MS);
  }
  take(state){
    this.state=state;this.failed=false;
    if(this.selected&&!state.satellites?.some(satellite=>satellite.id===this.selected)){this.selected=null;this.scene?.select(null);}
    this.scene?.setFrame(sceneFrame(state));
    this.frameStory(state);
  }
  // One request of the operator's at a time. The buttons come back whether it worked or not.
  async act(where,run){
    if(this.pending)return;
    const generation=this.generation;
    this.pending=true;this.notices[where]='';this.paint();
    try{
      const answer=await run();
      if(generation!==this.generation)return;
      // What an action answers is newer than any reading asked before it came back.
      if(answer?.run){this.applied=++this.ticket;this.take(answer);}
    }catch(error){
      if(generation!==this.generation)return;
      this.notices[where]=error.message||'요청 처리 실패';
    }
    this.pending=false;this.shownSpeed=null;this.paint();
    if(this.active)this.schedule(FOLLOW_MS);
  }
  control(action,value){
    this.resetArmed=0;
    return this.act('run',()=>this.call(`/api/sdc/run/${action}`,{method:'POST',body:value===undefined?undefined:{value}}));
  }
  toggleRun(){return this.control(runStrip(this.state).toggle.action);}
  reset(){
    if(runStrip(this.state).reset.confirm&&!this.resetArmed){this.resetArmed=RESET_ARM_POLLS;this.paint();return Promise.resolve();}
    return this.control('reset');
  }
  injectFault(){
    const wanted=faultRequest(this.fault.kind,this.fault.target,this.faultDuration.value);
    if(wanted.error){this.notices.fault=wanted.error;this.paint();return Promise.resolve();}
    return this.act('fault',()=>this.call('/api/sdc/faults',{method:'POST',body:wanted.body}));
  }
  // Asked for when 결과 분석 is first seen, and again only after an answer that did not come: when the tab is
  // seen again or the page comes back. A server older than this page has no such answer: it needs restarting.
  async loadMissions(){
    if(this.missions.state==='loading'||this.missions.state==='ready')return;
    this.missions={state:'loading',answer:null,error:''};
    let next;
    try{next={state:'ready',answer:await this.call('/api/sdc/missions',{timeout:MISSIONS_TIMEOUT_MS}),error:''};}
    catch(error){next={state:'error',answer:null,error:error.status===404?'서버 재시작 필요':error.message||'요청 처리 실패'};}
    this.missions=next;
    if(this.root&&this.tab==='verification')this.paintMissions();
  }
  // 결과 분석 at the satellite home: the panel that holds it is opened, on that tab.
  showResults(){
    if(!this.root)return;
    if(this.panels&&!this.panels.isOpen('satellite'))this.panels.set('satellite',true);
    this.showTab('verification');
  }
  // A scenario chosen beside the title is started over from at once (PUT /api/sdc/scenario; '' is 자유 운용), and its
  // story is shown under 임무.
  async choose(id){
    this.resetArmed=0;
    await this.act('run',()=>this.call('/api/sdc/scenario',{method:'PUT',body:{id:id||null}}));
    if(id&&this.state?.scenario_run?.id===id)this.showStory();
  }
  showStory(){
    if(!this.root)return;
    if(this.panels&&!this.panels.isOpen('satellite'))this.panels.set('satellite',true);
    this.showTab('mission');
  }
  clearFault(id){return this.act('fault',()=>this.call(`/api/sdc/faults/${encodeURIComponent(id)}`,{method:'DELETE'}));}
  bind(){
    if(!this.hybrid)return Promise.resolve();
    const wanted=this.selected?targetRequest(this.target.kind,this.hostInput.value,this.portInput.value):{error:NO_SATELLITE};
    if(wanted.error){this.notices.binding=wanted.error;this.paint();return Promise.resolve();}
    return this.act('binding',()=>this.call(`/api/sdc/targets/${encodeURIComponent(this.selected)}`,{method:'PUT',body:wanted.body}));
  }
  unbind(){
    if(!this.hybrid||!this.selected)return Promise.resolve();
    return this.act('binding',()=>this.call(`/api/sdc/targets/${encodeURIComponent(this.selected)}`,{method:'DELETE'}));
  }

  // ---- the scene
  async openScene(){
    const generation=this.generation;
    if(this.scene||this.sceneOpening===generation)return;
    const C=this.window?.Cesium;
    if(!C){this.sceneState='지도 엔진 미준비';this.paintScene();return false;}
    this.sceneOpening=generation;
    const frame=this.host.studioFrame;
    frame?.loadProgress?.(.28,frame.loadingWords?.engine);
    try{
      const {OrbitScene,SATELLITE_COLOURS}=await this.loadScene();
      if(generation!==this.generation||!this.active)return false;
      this.colours=SATELLITE_COLOURS??null;
      for(const item of legend(this.colours))if(item.colour)this.root.style.setProperty(`--so-${item.id}`,item.colour);
      const scene=this.scene=new OrbitScene(C,this.sceneBox,{creditContainer:this.creditBox,covered:frame?.coveredByHome,onPick:id=>this.pick(id),
        onStatus:status=>{if(this.scene!==scene)return;this.sceneState=SCENE_STATUS[status]??String(status);this.paintScene();}});
      // The Earth and the sky as every satellite view draws them (space_view.js).
      this.spaceTools?.attach(scene);
      await scene.show();
      if(this.scene!==scene)return false;
      scene.select(this.selected);
      if(this.state){scene.setFrame(sceneFrame(this.state));this.frameStory(this.state);}
      frame?.loadProgress?.(.74,frame.loadingWords?.space);
      return scene.waitForEarth?.();
    }catch{
      if(generation===this.generation){
        this.spaceTools?.detach();this.scene?.close?.();this.scene=null;
        this.sceneState='운용 시각화 열기 실패';
      }
      return false;
    }finally{
      if(this.sceneOpening===generation)this.sceneOpening=null;
      this.paintScene();
    }
  }
  // A scenario's cluster is brought into view once it is chosen, and the whole Earth again with 자유 운용: at once, as the
  // round button brings it back, never flown to. The same choice started over (초기화) leaves the camera where it is.
  frameStory(state){
    const key=state?.scenario_run?.id??'';
    if(!this.scene||key===this.framed)return;
    const first=this.framed===undefined;this.framed=key;
    if(first&&!key)return;
    this.scene.setRest?.(key?restView(state):null);
    this.scene.home?.();
  }
  // A click on the globe: only a satellite of this run is a choice.
  pick(id){if(this.state?.satellites?.some(satellite=>satellite.id===id))this.select(id);}
  select(id,toggle=false){
    const next=toggle&&this.selected===id?null:id;
    this.selected=next;this.scene?.select(next);this.notices.binding='';
    if(next){
      if(this.fault.kind==='node')this.fault.target=next;
      // A satellite that already has a target shows that target's address to change or let go.
      const bound=this.hybrid?this.state?.bindings?.find(binding=>binding.satellite_id===next):null;
      if(bound){this.target.kind=bound.kind;this.hostInput.value=String(bound.host);this.portInput.value=String(bound.port);}
      this.showTab('state');
      // Chosen on the globe, its row may be out of sight: the list is brought to it, and no further.
      this.lists.get(this.live.fleet)?.nodes.get(next)?.node.scrollIntoView?.({block:'nearest'});
      return;
    }
    this.paint();
  }

  // ---- building blocks
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else if(name==='dataset')Object.assign(node.dataset,value);
      else if(name in node&&name!=='list'&&name!=='form')node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  button(label,{primary=false,quiet=false,onclick,title}={}){
    return this.h('button',{type:'button',class:`adt-btn adt-btn--s${primary?' adt-btn--primary':''}${quiet?' adt-btn--quiet':''}`,text:label,onclick,title});
  }
  seg(options,current,onPick,label){
    return this.h('div',{class:'adt-seg',role:'group','aria-label':label},...options.map(([value,text])=>
      this.h('button',{type:'button',text,dataset:{value},'aria-pressed':String(value===current),onclick:()=>onPick(value)})));
  }
  // `figures` are the columns that hold numbers: they are set to the right, under their names.
  table(headers,body,figures=[]){
    return this.h('table',{class:'so-table'},this.h('thead',{},this.h('tr',{},...headers.map((text,index)=>
      this.h('th',{scope:'col',text,class:figures.includes(index)?'so-num':undefined})))),body);
  }
  emptyRow(columns,text){return this.h('tr',{class:'so-table__empty'},this.h('td',{colSpan:columns,text}));}
  // Each of these writes only what has changed since it last wrote.
  text(node,value){if(node&&node.textContent!==value)node.textContent=value;}
  attr(node,name,value){if(node.getAttribute(name)!==value)node.setAttribute(name,value);}
  data(node,name,value){if(node.dataset[name]!==value)node.dataset[name]=value;}
  redraw(box,key,build){
    if(this.kept.get(box)===key)return false;
    this.kept.set(box,key);box.replaceChildren(...build());
    return true;
  }
  // A list whose rows stay the same elements for as long as the same things are listed, so
  // that a row under the pointer or holding the focus is not taken away once a second.
  rows(box,items,create,update){
    const ids=items.map(item=>item.id).join('\n');
    let held=this.lists.get(box);
    if(!held||held.ids!==ids){
      held={ids,nodes:new Map(items.map(item=>[item.id,create(item)]))};this.lists.set(box,held);
      box.replaceChildren(...[...held.nodes.values()].map(entry=>entry.node));
    }
    for(const item of items)update(held.nodes.get(item.id),item);
  }

  // ---- frame
  // The constellation fills the page (DESIGN.md "바깥과 안"). The run stands in the frame's one bar: where it is
  // beside the title; the panels' buttons, its state and its controls at the end. Everything else floats over the
  // globe and is shown only when wanted (shell/scene_panels.js): 통합 상태 and the chosen satellite open at first,
  // 실행 구성, 장애 주입 and 이벤트 기록 a button away. Without the frame (a test's bare host) the bar stays in the page.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root so-root',role:'region','aria-label':this.hybrid?'하이브리드 운용':'통합 운용 시뮬레이션',
      dataset:{hybrid:String(this.hybrid),run:'unknown'}});
    this.sceneBox=h('div',{class:'so-scene',role:'group','aria-label':'운용 시각화'});
    // Cesium writes the globe's credits here; the box itself is shown in the frame's 출처 (shell/scene_credits.js).
    this.creditBox=h('div',{class:'so-credit'});
    const run=this.buildRun();
    this.body=h('div',{class:'so-body'},this.sceneBox,this.buildStage());
    this.root.append(...(frame?[]:[run.bar]),this.body);
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(run.where);}
    const bar=frame?frame.tools:run.bar;
    const P=this.panels=new ScenePanels({document:this.document,host:this.body,toggles:bar,page:this.creditOwner,sceneTools:true});
    P.add({id:'config',title:'실행 구성',icon:'sliders',dock:'left',open:false,body:this.buildConfig()});
    if(this.hybrid){const binding=P.add({id:'binding',title:'실행 대상 연결',icon:'link',dock:'left',open:true,body:this.bindingBox});this.live.bindingFor=binding.meta;}
    const fleet=P.add({id:'fleet',title:'통합 상태',icon:'table',dock:'left',open:true,body:this.buildFleet(),flush:true});
    this.live.fleetCount=fleet.meta;
    P.add({id:'satellite',title:'위성',icon:'satellite',dock:'right',open:true,body:this.buildRight(),flush:true});
    P.add({id:'faults',title:'장애 주입',icon:'bolt',dock:'right',open:false,body:this.buildDock()});
    const log=P.add({id:'events',title:'이벤트 기록',icon:'list',dock:'bottom',open:false,body:this.buildLog()});
    this.live.eventTotal=log.meta;
    bar.append(h('span',{class:'adt-bar-divider','aria-hidden':'true'}),run.controls);
    this.frameNodes=frame?[run.where,run.controls]:[];
    this.watchSheet();
    this.showTab(this.tab);
  }
  // On a phone held upright every panel is one sheet along the foot (shell/scene_panels.js sheet()): the globe is drawn
  // in the room above it, the sheet's height measured as it changes (--so-sheet, sdc_operations.css).
  watchSheet(){
    const Observer=this.window?.ResizeObserver,sheet=this.panels?.root;
    if(!Observer||!sheet||!this.body?.style)return;
    this.sheetWatch=new Observer(()=>{
      const height=`${this.panels?.sheet?.()?Math.ceil(sheet.offsetHeight||0):0}px`;
      if(this.body&&this.body.style.getPropertyValue('--so-sheet')!==height)this.body.style.setProperty('--so-sheet',height);
    });
    this.sheetWatch.observe(sheet);
  }
  // 시뮬레이션 실행: the scenario it is started from and where it stands (beside the title), its state and the time
  // controls (at the bar's end; 하이브리드: 실시간 동기화 in place of the speed). The page's one primary action is 시작.
  buildRun(){
    const h=this.h.bind(this),live=this.live;
    live.toggle=this.button('시작',{primary:true,onclick:()=>this.toggleRun()});
    live.step=this.button('한 단계',{onclick:()=>this.control('step',1)});
    live.reset=this.button('초기화',{onclick:()=>this.reset()});
    live.speed=h('select',{class:'adt-select adt-select--s so-run__select','aria-label':'배속',title:'배속',onchange:()=>this.control('speed',Number(live.speed.value))});
    live.speedBox=h('label',{class:'so-run__speed'},live.speed);
    live.realtime=h('span',{class:'adt-chip so-run__realtime',hidden:true,dataset:{tone:'info'},text:'실시간 동기화 1×',
      title:'실행 대상이 연결되어 실제 시간과 같은 속도로 진행'});
    live.scenarioPick=h('select',{class:'adt-select adt-select--s so-run__scenario','aria-label':'시나리오',title:'시나리오',
      onchange:()=>void this.choose(live.scenarioPick.value)});
    const where=h('div',{class:'so-run so-run__where',role:'group','aria-label':'시뮬레이션 실행'},
      h('h3',{class:'so-sr',text:'시뮬레이션 실행'}),
      live.scenarioBox=h('label',{class:'so-run__pick',hidden:true},live.scenarioPick),
      h('div',{class:'so-run__block so-run__time',role:'group','aria-label':'모사 시각'},live.time=h('strong'),live.utc=h('span')),
      h('div',{class:'so-run__block so-run__progress'},
        live.bar=h('div',{class:'so-meter',role:'progressbar','aria-label':'진행','aria-valuemin':'0','aria-valuemax':'100'},live.barFill=h('i')),
        live.progress=h('span')));
    const controls=h('div',{class:'so-run so-run__end'},
      live.runState=h('strong',{class:'adt-chip so-run__state',role:'status',dataset:{tone:'idle'}}),
      live.speedBox,live.realtime,
      h('div',{class:'so-run__controls',role:'group','aria-label':'시간 제어'},live.step,live.reset,live.toggle));
    const bar=h('header',{class:'so-bar'},where,h('span',{class:'so-run__spacer'}));
    return {where,controls,bar};
  }
  // 실행 구성: the scenario, the constellation, the five model seats, the mapping, and the test record to take away.
  buildConfig(){
    const h=this.h.bind(this),live=this.live;
    const fact=(label,value,extra='')=>h('div',{class:`so-fact${extra}`},h('dt',{text:label}),value);
    this.bindingBox=this.buildBinding();
    return h('div',{class:'so-config'},
      h('dl',{class:'so-facts'},
        fact('시나리오',live.scenario=h('dd',{},live.scenarioName=h('span'),live.scenarioId=h('code'))),
        live.situationFact=fact('상황',live.situation=h('dd')),
        live.planFact=fact('고장 계획',live.plan=h('dd',{class:'so-plan-lines'})),
        fact('위성군 구성',live.constellation=h('dd')),
        fact('모델 연결',live.seats=h('dd'),' so-fact--seats'),
        fact('입출력 매핑',live.mapping=h('dd'))),
      // On the plain page the targets are shown here as they are, when there are any.
      this.hybrid?null:this.bindingBox,
      h('a',{class:'adt-btn adt-btn--s so-run__record',href:'/api/sdc/record',download:'',title:'이 실행의 시험 기록(JSON)'},
        iconNode(this.document,'download',{size:16}),h('span',{text:'시험 기록 내려받기'})));
  }
  // 통합 상태: one row a satellite, the names of the columns above.
  buildFleet(){
    const h=this.h.bind(this),live=this.live;
    return h('div',{class:'so-fleet'},
      h('div',{class:'so-sat so-sat--head','aria-hidden':'true'},...['위성','출처','배터리','저장 MB','연산','대기/선별'].map(text=>h('span',{text}))),
      h('div',{class:'so-fleet__scroll'},live.fleet=h('div',{class:'so-fleet__list'}),live.fleetNote=h('p',{class:'so-quiet so-fleet__note',role:'status'})));
  }
  // 실행 대상 연결: set here only on the hybrid page; elsewhere shown as it is, when there is any.
  buildBinding(){
    const h=this.h.bind(this),live=this.live;
    // On the hybrid page the panel's own head names it; the buttons follow the fields they act on.
    const head=this.hybrid?null:h('div',{class:'so-binding__head'},h('h3',{},'실행 대상 연결',live.bindingFor=h('span',{class:'so-count'})));
    const box=h('section',{class:'so-binding','aria-label':'실행 대상 연결',hidden:true},head);
    if(this.hybrid){
      const enter=event=>{if(event.key==='Enter')void this.bind();};
      this.kindSeg=this.seg([['em','EM'],['sw','SW']],this.target.kind,kind=>{this.target.kind=kind;this.paint();},'실행 대상 종류');
      this.hostInput=h('input',{type:'text',class:'adt-input adt-input--s so-binding__host',inputMode:'decimal',autocomplete:'off',placeholder:'192.168.0.21',
        'aria-label':'실행 대상 IPv4 주소',title:'이 PC, 내부망 또는 VPN의 IPv4 주소',onkeydown:enter});
      this.hostInput.setAttribute('spellcheck','false');
      this.portInput=h('input',{type:'number',class:'adt-input adt-input--s so-binding__port',min:1024,max:65535,value:String(DEFAULT_TARGET_PORT),'aria-label':'포트',onkeydown:enter});
      this.bindButton=this.button('연결',{onclick:()=>this.bind()});
      this.unbindButton=this.button('해제',{quiet:true,onclick:()=>this.unbind()});
      box.append(h('div',{class:'so-binding__row'},this.kindSeg,this.hostInput,this.portInput),
        h('div',{class:'so-binding__actions'},this.bindButton,this.unbindButton),live.bindingNotice=h('p',{class:'so-notice',role:'alert'}));
    }
    box.append(live.bindings=h('div',{class:'so-bindings'}),live.bindingsEmpty=h('p',{class:'so-quiet',text:'실행 대상 없음'}));
    return box;
  }
  // 운용 시각화 위: the globe's own tools (시각화, the round way back to the first view) and the colours of who runs
  // a satellite, in one line at its top left, as on every map; what is said about the run, at its top centre.
  buildStage(){
    const h=this.h.bind(this),live=this.live;
    this.homeButton=recenterButton(this.document,{onclick:()=>this.scene?.home()});this.homeButton.hidden=true;
    this.spaceTools=spaceSceneTools({document:this.document,scene:()=>this.scene,clock:'실행 시각'});
    this.spaceTools.anchor.hidden=true;
    return h('div',{class:'so-stage'},
      h('div',{class:'so-stage__tools'},this.spaceTools.anchor,this.homeButton,
        live.legend=h('ul',{class:'so-panel so-legend','aria-label':'출처 구분'}),
        live.sceneState=h('span',{class:'so-panel so-scene-state',role:'status'})),
      live.notice=h('p',{class:'so-panel so-notice so-stage__notice',role:'alert'}));
  }
  // 상태, 임무, 결과 분석: the panel is as tall as what it holds; with no satellite chosen it is one line.
  buildRight(){
    const h=this.h.bind(this),live=this.live;
    live.tabs=h('div',{class:'adt-seg so-tabs',role:'tablist','aria-label':'상세'},...TABS.map(([id,label],index)=>h('button',{type:'button',role:'tab',text:label,
      dataset:{tab:id},'aria-selected':'false',onclick:()=>this.showTab(id),onkeydown:event=>this.tabKey(event,index)})));
    live.detailEmpty=h('p',{class:'adt-empty so-empty',text:NO_SATELLITE});
    live.detailBody=h('div',{class:'so-detail',hidden:true},
      h('header',{class:'so-detail__head'},live.detailDot=h('i',{class:'so-dot','aria-hidden':'true'}),live.detailName=h('strong'),live.detailPlace=h('span')),
      live.detailFacts=h('dl',{class:'so-rows'}),
      h('h4',{text:'링크'}),this.table(['상대','종류','상태','지연','손실'],live.detailLinks=h('tbody'),[3,4]),
      live.detailBindingBox=h('section',{class:'so-detail__binding',hidden:true},h('h4',{text:'실행 대상'}),live.detailBinding=h('dl',{class:'so-rows'})));
    live.panels={
      state:h('div',{class:'so-tab',role:'tabpanel','aria-label':TABS[0][2]},live.detailEmpty,live.detailBody),
      // The mission is watched here. A scenario's story comes first: the checks it is judged on as the run tells it, its
      // situation, and the faults its plan brings at their times.
      mission:h('div',{class:'so-tab',role:'tabpanel','aria-label':TABS[1][2],hidden:true},
        live.story=h('section',{class:'so-story',hidden:true},
          h('h4',{text:'시나리오 진행'}),live.storyRow=h('ul',{class:'so-requirements so-missions'}),
          live.storyFacts=h('dl',{class:'so-rows'}),
          h('h4',{text:'고장 계획'}),this.table(['시각','고장','상태'],live.storyPlan=h('tbody'))),
        h('h4',{text:'임무 현황'}),live.counts=h('div',{class:'so-tiles'}),
        h('h4',{text:'운용 기능별 명령'}),live.functions=h('div',{class:'so-tiles so-tiles--4'}),
        h('h4',{text:'최근 데이터'}),this.table(['데이터','촬영 위성','상태','보유'],live.data=h('tbody')),
        h('h4',{text:'전송'}),this.table(['데이터','경로','방식','남은 양','상태'],live.transfers=h('tbody'),[3])),
      verification:h('div',{class:'so-tab',role:'tabpanel','aria-label':TABS[2][2],hidden:true},
        // The representative missions on the close cluster, then the run on screen. Every mission figure is a
        // stand-in model's: said once, as a tag beside the heading, the model named in its title.
        h('h4',{class:'so-h4-tagged'},'대표 임무',live.missionsTag=h('span',{class:'so-tag',text:'모사값',title:'모사값'})),
        live.missions=h('ul',{class:'so-requirements so-missions'}),
        live.missionsNote=h('p',{class:'so-quiet so-missions__note',role:'status'}),
        h('div',{class:'so-verdict'},h('h4',{text:'현재 실행 판정'}),live.verdict=h('strong',{class:'so-judged'})),
        // The thresholds are examples: said once, as a tag beside the heading.
        h('h4',{class:'so-h4-tagged'},'요구사항 판정',h('span',{class:'so-tag',text:'기준값 예시',title:'요구사항 기준값은 예시'})),
        live.requirements=h('ul',{class:'so-requirements'}),
        h('h4',{text:'성능 산출'}),this.table(['지표','값','표본'],live.figures=h('tbody'),[1,2]),
        h('h4',{text:'시험 기록'}),live.evidence=h('dl',{class:'so-rows'})),
    };
    return h('div',{class:'so-right'},live.tabs,...TABS.map(([id])=>live.panels[id]));
  }
  // 장애 주입: under the inspector, where the chosen satellite is offered first.
  buildDock(){
    const h=this.h.bind(this),live=this.live;
    this.faultKinds=this.seg(FAULT_KINDS,this.fault.kind,kind=>{
      this.fault.kind=kind;this.fault.target=kind==='node'&&this.selected?this.selected:'';this.notices.fault='';this.paint();
    },'장애 종류');
    this.faultTarget=h('select',{class:'adt-select adt-select--s so-fault__target','aria-label':'장애 대상',onchange:()=>{this.fault.target=this.faultTarget.value;}});
    this.faultDuration=h('input',{type:'number',class:'adt-input adt-input--s so-fault__seconds',min:1,max:86400,step:1,value:String(DEFAULT_FAULT_S),'aria-label':'지속 시간(초)',
      onkeydown:event=>{if(event.key==='Enter')void this.injectFault();}});
    this.faultButton=this.button('주입',{onclick:()=>this.injectFault()});
    return h('div',{class:'so-dock'},
      h('div',{class:'so-dock__head'},this.faultKinds),
      h('div',{class:'so-fault'},this.faultTarget,h('label',{class:'so-fault__duration'},this.faultDuration,h('span',{text:'초'})),
        this.faultButton,live.faultNotice=h('p',{class:'so-notice',role:'alert'})),
      live.faults=h('div',{class:'so-faults',role:'list','aria-label':'주입된 장애'}));
  }
  // 이벤트 기록: under the globe, newest first.
  buildLog(){
    const h=this.h.bind(this),live=this.live;
    return h('div',{class:'so-log'},live.events=h('ol',{class:'so-events'}));
  }
  showTab(tab){
    this.tab=tab;
    for(const button of this.live.tabs.children){
      const chosen=button.dataset.tab===tab;
      this.attr(button,'aria-selected',String(chosen));button.tabIndex=chosen?0:-1;
    }
    for(const [id,panel] of Object.entries(this.live.panels))panel.hidden=id!==tab;
    this.paint();
    if(tab==='verification'&&this.active)void this.loadMissions();
  }
  tabKey(event,index){
    const step={ArrowRight:1,ArrowLeft:-1}[event.key];
    if(!step)return;
    event.preventDefault?.();
    const next=(index+step+TABS.length)%TABS.length;
    this.showTab(TABS[next][0]);this.live.tabs.children[next].focus?.();
  }

  // ---- what the last answer says
  paint(){
    if(!this.root)return;
    this.paintRun();this.paintConfiguration();this.paintBindings();this.paintFleet();
    if(this.tab==='mission')this.paintMission();else if(this.tab==='verification')this.paintVerification();else this.paintDetail();
    this.paintFaults();this.paintEvents();this.paintScene();
  }
  paintRun(){
    const h=this.h.bind(this),live=this.live,view=runStrip(this.state,{failed:this.failed,pending:this.pending});
    this.data(this.root,'run',view.state);this.data(live.runState,'tone',RUN_TONES[view.state]??'idle');
    this.text(live.runState,view.label);this.text(live.time,view.time);this.text(live.utc,view.utc);
    this.text(live.progress,`${view.progress}, 전체 ${view.duration}`);
    const scale=`scaleX(${(view.share??0).toFixed(4)})`;
    if(live.barFill.style.transform!==scale)live.barFill.style.transform=scale;
    this.attr(live.bar,'aria-valuenow',((view.share??0)*100).toFixed(1));this.attr(live.bar,'aria-valuetext',view.progress);
    this.text(live.toggle,view.toggle.label);live.toggle.disabled=view.toggle.disabled;this.attr(live.toggle,'title',view.toggle.reason||view.toggle.label);
    live.step.disabled=view.step.disabled;this.attr(live.step,'title',view.step.reason||'한 단계');
    const armed=this.resetArmed>0;
    this.text(live.reset,armed?'다시 눌러 초기화':'초기화');live.reset.disabled=view.reset.disabled;
    this.attr(live.reset,'title',armed?'지금까지의 실행과 기록 삭제':'초기화');this.data(live.reset,'armed',String(armed));
    // The speeds are the server's; with a target bound the run keeps real time and offers none.
    const redrawn=this.redraw(live.speed,view.speeds.map(speed=>speed.value).join(),()=>view.speeds.map(speed=>h('option',{value:String(speed.value),text:speed.label})));
    const speed=view.speed===null?'':String(view.speed);
    if(redrawn||this.shownSpeed!==speed){this.shownSpeed=speed;live.speed.value=speed;}
    live.speed.disabled=this.pending||!view.speeds.length;
    live.speedBox.hidden=view.realtime;live.realtime.hidden=!view.realtime;
    // The scenarios are the server's. A list open under the operator's hand is not rewritten beneath it.
    const choices=scenarioChoices(this.state),chosen=this.state?.scenario_run?.id??'';
    live.scenarioBox.hidden=!choices.length;
    if(this.document.activeElement!==live.scenarioPick||!this.kept.has(live.scenarioPick)){
      const redrawn=this.redraw(live.scenarioPick,choices.map(choice=>`${choice.value}\t${choice.label}`).join('\n'),
        ()=>choices.map(choice=>h('option',{value:choice.value,text:choice.label})));
      if(redrawn||live.scenarioPick.value!==chosen)live.scenarioPick.value=chosen;
    }
    live.scenarioPick.disabled=this.pending||!choices.length;
    this.text(live.notice,this.notices.run);
  }
  paintConfiguration(){
    const h=this.h.bind(this),live=this.live,view=configurationView(this.state);
    this.text(live.scenarioName,view.scenario.name);this.text(live.scenarioId,view.scenario.id);this.attr(live.scenario,'title',view.scenario.detail);
    live.situationFact.hidden=!view.scenario.situation;this.text(live.situation,view.scenario.situation);
    const plan=view.scenario.plan;live.planFact.hidden=!plan;
    this.redraw(live.plan,JSON.stringify(plan),()=>plan?.length?plan.map(row=>h('span',{class:'so-plan-line'},h('time',{text:row.time}),this.planFault(row)))
      :[h('span',{text:'없음'})]);
    this.text(live.constellation,view.constellation);this.attr(live.constellation,'title',view.places);
    this.redraw(live.seats,JSON.stringify(view.models),()=>view.models.map(model=>h('span',{class:'so-seat',dataset:{standin:String(model.standin)}},
      h('b',{text:model.label}),h('i',{text:model.mark}))));
    this.text(live.mapping,view.mapping);
  }
  paintBindings(){
    const h=this.h.bind(this),live=this.live,rows=bindingRows(this.state);
    this.bindingBox.hidden=!this.hybrid&&!rows.length;
    this.rows(live.bindings,rows,row=>{
      const entry={dot:h('i',{class:'so-dot','aria-hidden':'true'}),kind:h('span'),address:h('code'),state:h('span',{class:'so-link-state'})};
      entry.node=h('button',{type:'button',class:'so-bound','aria-pressed':'false',onclick:()=>this.select(row.id)},
        h('span',{text:row.id}),h('span',{class:'so-who'},entry.dot,entry.kind),entry.address,entry.state);
      return entry;
    },(entry,row)=>{
      this.data(entry.dot,'look',row.look);this.text(entry.kind,row.kind);this.text(entry.address,row.address);
      this.text(entry.state,row.stateLabel);this.data(entry.state,'state',row.state);
      this.attr(entry.node,'aria-pressed',String(row.id===this.selected));this.attr(entry.node,'aria-label',row.spoken);this.attr(entry.node,'title',row.detail);
    });
    live.bindingsEmpty.hidden=!this.hybrid||rows.length>0;
    if(!this.hybrid){this.text(live.bindingFor,`${rows.length}개`);return;}
    for(const button of this.kindSeg.children)this.attr(button,'aria-pressed',String(button.dataset.value===this.target.kind));
    this.text(live.bindingFor,this.selected??NO_SATELLITE);
    this.bindButton.disabled=this.pending||!this.selected;
    this.unbindButton.disabled=this.pending||!rows.some(row=>row.id===this.selected);
    this.text(live.bindingNotice,this.notices.binding);
  }
  paintFleet(){
    const h=this.h.bind(this),live=this.live,rows=satelliteRows(this.state);
    this.text(live.fleetCount,rows.length?`${rows.length}기`:'');
    // Until the first reading the list says so, rather than standing empty.
    const note=rows.length?'':this.state?'위성 없음':this.failed?'서버 응답 없음':'불러오는 중';
    this.text(live.fleetNote,note);live.fleetNote.hidden=!note;
    this.rows(live.fleet,rows,row=>{
      const entry={dot:h('i',{class:'so-dot','aria-hidden':'true'}),who:h('span'),battery:h('span'),storage:h('span'),computing:h('span'),scenes:h('span')};
      entry.node=h('button',{type:'button',class:'so-sat','aria-pressed':'false',onclick:()=>this.select(row.id,true)},
        h('span',{text:row.id}),h('span',{class:'so-who'},entry.dot,entry.who),entry.battery,entry.storage,entry.computing,entry.scenes);
      return entry;
    },(entry,row)=>{
      this.data(entry.dot,'look',row.look);this.text(entry.who,row.who);
      this.text(entry.battery,row.battery);this.data(entry.battery,'low',String(row.low));
      this.text(entry.storage,row.storage);this.text(entry.computing,row.computing);this.text(entry.scenes,row.scenes);
      this.data(entry.node,'alive',String(row.alive));
      this.attr(entry.node,'aria-pressed',String(row.id===this.selected));this.attr(entry.node,'aria-label',row.spoken);
    });
  }
  facts(box,pairs){
    this.redraw(box,JSON.stringify(pairs),()=>pairs.flatMap(([label,value])=>[this.h('dt',{text:label}),this.h('dd',{text:value})]));
  }
  paintDetail(){
    const h=this.h.bind(this),live=this.live,detail=satelliteDetail(this.state,this.selected);
    live.detailEmpty.hidden=Boolean(detail);live.detailBody.hidden=!detail;
    if(!detail)return;
    this.data(live.detailDot,'look',detail.look);this.text(live.detailName,detail.id);this.text(live.detailPlace,detail.place);
    this.facts(live.detailFacts,detail.facts);
    this.redraw(live.detailLinks,JSON.stringify(detail.links),()=>detail.links.length?detail.links.map(link=>h('tr',{},
      h('th',{scope:'row',text:link.to}),h('td',{text:link.kind}),h('td',{},h('span',{class:'so-link-state',dataset:{state:link.state},text:link.stateLabel})),
      h('td',{class:'so-num',text:link.delay}),h('td',{class:'so-num',text:link.loss}))):[this.emptyRow(5,'링크 없음')]);
    live.detailBindingBox.hidden=!detail.binding;
    if(detail.binding)this.facts(live.detailBinding,detail.binding.facts);
  }
  // A mission as a row: its number and name, its verdict, what it measured, and each of its checks under it.
  missionItem(row){
    const h=this.h.bind(this);
    const figure=([label,value])=>h('span',{class:'so-mission__figure'},h('span',{text:label}),h('strong',{text:value}));
    return h('li',{class:'so-requirement so-mission',dataset:{status:row.status,mission:row.id},title:row.record||undefined},
      h('span',{class:'so-requirement__name so-mission__name'},h('b',{text:row.no}),h('span',{text:row.name})),
      h('span',{class:'so-judged',dataset:{status:row.status},text:row.label}),
      h('span',{class:'so-requirement__figures'},...row.figures.map(figure)),
      h('ul',{class:'so-checks'},...row.checks.map(check=>h('li',{class:'so-check',dataset:{status:check.status}},
        h('span',{class:'so-check__name',text:check.name}),h('span',{class:'so-check__value',text:check.value}),
        h('span',{class:'so-judged',dataset:{status:check.status},text:check.label})))));
  }
  // What a planned fault is and where it falls; each part its own words.
  planFault(row){
    const h=this.h.bind(this);
    return h('span',{class:'so-plan__fault'},h('b',{text:row.kind}),row.target?h('span',{text:row.target}):null,row.detail?h('span',{text:row.detail}):null);
  }
  paintStory(){
    const h=this.h.bind(this),live=this.live,story=storyView(this.state);
    live.story.hidden=!story;
    if(!story)return;
    this.redraw(live.storyRow,JSON.stringify([story.id,story.status,story.label,story.figures,story.checks]),()=>[this.missionItem(story)]);
    this.facts(live.storyFacts,[['상황',story.situation]]);
    this.redraw(live.storyPlan,JSON.stringify(story.plan),()=>story.plan.length?story.plan.map(row=>h('tr',{dataset:{done:String(row.done)}},
      h('th',{scope:'row',text:row.time}),h('td',{},this.planFault(row)),h('td',{text:row.state}))):[this.emptyRow(3,'고장 계획 없음')]);
  }
  paintMission(){
    const h=this.h.bind(this),live=this.live,view=missionView(this.state);
    this.paintStory();
    const tile=item=>h('div',{class:'so-tile'},h('span',{text:item.label}),h('strong',{text:item.value}));
    this.redraw(live.counts,JSON.stringify(view.counts),()=>view.counts.map(tile));
    this.redraw(live.functions,JSON.stringify(view.functions),()=>view.functions.map(tile));
    this.redraw(live.data,JSON.stringify(view.data),()=>view.data.length?view.data.map(datum=>h('tr',{},
      h('th',{scope:'row',text:datum.id}),h('td',{text:datum.origin}),h('td',{text:datum.stateLabel}),h('td',{class:'so-clip',text:datum.holders,title:datum.holders})))
      :[this.emptyRow(4,'데이터 없음')]);
    this.redraw(live.transfers,JSON.stringify(view.transfers),()=>view.transfers.length?view.transfers.map(transfer=>h('tr',{},
      h('th',{scope:'row',text:transfer.data}),h('td',{class:'so-clip',text:transfer.path,title:transfer.path}),h('td',{text:transfer.kind}),h('td',{class:'so-num',text:transfer.remaining}),
      h('td',{text:transfer.state}))):[this.emptyRow(5,'전송 없음')]);
  }
  paintMissions(){
    const h=this.h.bind(this),live=this.live,{state,answer,error}=this.missions,view=missionsView(answer);
    const note=MISSION_NOTES[state]??(state==='error'?error:view.rows.length?'':'대표 임무 없음');
    this.text(live.missionsNote,note);live.missionsNote.hidden=!note;
    this.attr(live.missionsTag,'title',view.model||'모사값');
    this.redraw(live.missions,JSON.stringify([view.rows,view.log]),()=>view.rows.length?[
      ...view.rows.map(row=>this.missionItem(row)),
      h('li',{class:'so-requirement so-mission so-mission--log',dataset:{status:view.log.status}},
        h('span',{class:'so-requirement__name so-mission__name'},h('span',{text:'같은 입력 같은 로그'})),
        h('span',{class:'so-judged',dataset:{status:view.log.status},text:view.log.label}),
        h('span',{class:'so-requirement__figures'},h('strong',{text:view.log.count}),h('span',{text:view.log.detail})))]:[]);
  }
  paintVerification(){
    this.paintMissions();
    const h=this.h.bind(this),live=this.live,view=verificationView(this.state);
    this.text(live.verdict,view.verdict.label);this.data(live.verdict,'status',view.verdict.status);
    this.redraw(live.requirements,JSON.stringify(view.requirements),()=>view.requirements.map(item=>h('li',{class:'so-requirement',dataset:{status:item.status}},
      h('span',{class:'so-requirement__name',text:item.name}),h('span',{class:'so-judged',dataset:{status:item.status},text:item.label,title:item.status}),
      h('span',{class:'so-requirement__figures'},h('strong',{text:item.value}),h('span',{text:`기준 ${item.threshold}`}),h('span',{text:`표본 ${item.samples}`})))));
    this.redraw(live.figures,JSON.stringify(view.figures),()=>view.figures.length?view.figures.map(figure=>h('tr',{},
      h('th',{scope:'row',text:figure.name}),h('td',{class:'so-num',text:figure.value}),h('td',{class:'so-num',text:figure.samples}))):[this.emptyRow(3,'지표 없음')]);
    this.facts(live.evidence,view.evidence);
  }
  paintFaults(){
    const h=this.h.bind(this),live=this.live,options=faultTargets(this.state,this.fault.kind);
    for(const button of this.faultKinds.children)this.attr(button,'aria-pressed',String(button.dataset.value===this.fault.kind));
    // A list that is open under the operator's hand is not rewritten beneath it.
    if(this.document.activeElement!==this.faultTarget||!this.kept.has(this.faultTarget)){
      const redrawn=this.redraw(this.faultTarget,`${this.fault.kind}\n${options.map(option=>option.value).join('\n')}`,
        ()=>options.map(option=>h('option',{value:option.value,text:option.label})));
      if(!options.some(option=>option.value===this.fault.target))this.fault.target=options[0]?.value??'';
      if(redrawn||this.faultTarget.value!==this.fault.target)this.faultTarget.value=this.fault.target;
    }
    this.faultButton.disabled=this.pending||!options.length;
    this.text(live.faultNotice,this.notices.fault);
    this.rows(live.faults,faultRows(this.state),row=>{
      const entry={label:h('span'),clear:this.button('해제',{quiet:true,onclick:()=>this.clearFault(row.id)})};
      entry.node=h('span',{class:'so-fault-chip',role:'listitem'},entry.label,entry.clear);
      return entry;
    },(entry,row)=>{
      const label=`${row.id}, ${row.kind} ${row.target}, 남은 ${row.remaining}`;
      this.text(entry.label,label);this.attr(entry.node,'title',label);
      entry.clear.disabled=this.pending;this.attr(entry.clear,'aria-label',`${row.id} 해제`);
    });
  }
  paintEvents(){
    const h=this.h.bind(this),live=this.live,rows=eventRows(this.state),total=this.state?.event_total;
    this.text(live.eventTotal,Number.isFinite(total)?`전체 ${total.toLocaleString('ko-KR')}건`:'');
    this.redraw(live.events,`${this.state?.run?.id}\n${rows[0]?.seq}\n${rows.length}`,()=>rows.length?rows.map(row=>h('li',{dataset:{type:row.type}},
      h('time',{text:row.time}),h('b',{text:row.label}),h('span',{text:row.detail,title:row.detail}))):[h('li',{class:'so-quiet',text:'이벤트 없음'})]);
  }
  paintScene(){
    if(!this.root)return;
    const live=this.live;
    this.redraw(live.legend,JSON.stringify(this.colours),()=>legend(this.colours).map(item=>
      this.h('li',{},this.h('i',{class:'so-dot',dataset:{look:item.id},'aria-hidden':'true'}),item.label)));
    this.text(live.sceneState,this.sceneState);
    this.homeButton.hidden=!this.scene;
    if(this.spaceTools)this.spaceTools.anchor.hidden=!this.scene;
  }
}
