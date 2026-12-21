// MUMT · 임무 수행: a mission carried out by DSS_KU's SIM brought over (digital_twin/runtime/mumt/run.py),
// shown on the MUMT map. The page shows what the run does, not how it is made: no message log and
// no internal names. It reads the run's status (communication/web/domains/mumt/run_routes.py) a few
// times a second while it is open and visible, and not at all otherwise.
//
// The map answers the pointer: an aircraft or a target under it lights up with a short card, a
// click on an aircraft follows it close up (again, or Esc, lets go), a click on a target goes to it.
// The 시각화 tool at the top left chooses what is drawn and how the sky is drawn.
import {AIRCRAFT_COLORS,AIRCRAFT_NAMES,PHASES,TARGET_NAMES,agentRows,missionFocus,notices,planFeatures,planPoints,promptFocus,promptView,
  runSummary,shown,targetCounts,targetRows} from './run_view.js';
import {CAMERA_SWITCH,MAP_LAYERS,MumtMapTools,shownPlanFeatures} from './mumt_map_tools.js';
import {clearRows,keyedRows,replay} from './mumt_rows.js';
import {COVER_WORDS,MapCover,waitUntil} from '../planning/map_cover.js';
import {iconNode} from '../../../shell/icons.js';

const STYLE=new URL('./mumt_execution.css',import.meta.url).href;
const POLL_RUNNING_MS=200,POLL_IDLE_MS=1000;
// The camera as director (2026-11-20 user request, as on FighterSim), seconds of flight: a plan
// flying in (a moment after the map opens, so the first ground is drawn), a new mission, a target
// the operator is asked about, the end. A person who moved the map keeps it for USER_HOLD_MS.
// The plan is seen from straight above, as it always was here; a mission and a target at a slant.
const INTRO_S=1.8,MISSION_S=2.2,PROMPT_S=1.6,OUTRO_S=2.4,INTRO_WAIT_MS=900,USER_HOLD_MS=8000;
// Opening a plan: how long to wait at most for the aircraft models, then for the plan's shapes.
const MODELS_WAIT_MS=2500,PLAN_SETTLE_MS=400;
// Under the cover (planning/map_cover.js): how long the page waits for its first status, and a
// mission for its plan to be read in, before the view is set.
const STATUS_WAIT_MS=2500,PLAN_WAIT_MS=6000;
const PLAN_VIEW=Object.freeze({pitch:-Math.PI/2,minRange:3000,fit:true}),MISSION_VIEW=Object.freeze({pitch:-1.15,minRange:2500,spread:2.4});
const TARGET_VIEW=Object.freeze({pitch:-1,minRange:2200,spread:2.6});
// How a row lights up when it changes: an aircraft on a target, lost; a target found, engaged, destroyed.
const PHASE_TONES=Object.freeze({track:'caution',attack:'caution'});
const SOURCE_KINDS=Object.freeze({example:'예제',saved:'저장한 계획',run:'DSS_KU 계획'});
const NOTICE_MS=3200,NOTICES_MAX=3;
const NEXT_ICON='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5.5v13l9-6.5z"/><path d="M18.5 5.5v13"/></svg>';

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-mumt-execution-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-mumt-execution-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}
const number=value=>value===null||value===undefined?'—':Number(value).toLocaleString('ko-KR');

export class MumtExecutionStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadScene=()=>import('/visualization/mumt_scene.js'),loadLayer=()=>import('/visualization/mumt_run_layer.js'),Cesium=()=>globalThis.Cesium,
    timers={set:(fn,ms)=>globalThis.setTimeout(fn,ms),clear:id=>globalThis.clearTimeout(id)}}={}){
    Object.assign(this,{document,window,host,fetch,style,loadScene,loadLayer,Cesium,timers});
    this.el={};this.active=false;this.scene=null;this.layer=null;this.tools=null;this.status=null;this.plan=null;this.planRevision=null;
    this.sources=[];this.pollTimer=null;this.polling=false;this.followed=null;this.fitted=null;this.failed=false;
    this.layers=null;this.hoverHit=null;
    // Presses waiting their turn (a plan takes a moment to read in; none is lost), how many are on
    // their way, the plan being read in.
    this.pending=Promise.resolve(true);this.sending=0;this.loading=false;
    // The camera as director: on unless switched off; held back while the person moves the map.
    this.autoCamera=true;this.userCameraAt=-Infinity;this.sceneOpenedAt=0;this.introTimer=null;this.sceneKey=null;
    this.rows={aircraft:new Map(),targets:new Map()};this.seeded=new WeakSet();
  }
  // What the screen may do: the page's motion setting answers this media question.
  reducedMotion(){try{return Boolean(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);}catch{return false;}}
  async start(){
    await this.style(this.document);
    this.build();
    this.activate();
    return this;
  }
  async request(path,options={}){
    const response=await this.fetch(path,{cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(body.error||`HTTP ${response.status}`);
    return body;
  }
  // ---- the page
  h(tag,attributes={},...children){
    const node=this.document.createElement(tag);
    for(const [key,value] of Object.entries(attributes)){
      if(value===undefined||value===null||value===false)continue;
      if(key==='text')node.textContent=value;
      else if(key==='class')node.className=value;
      else if(key.startsWith('on'))node[key]=value;
      else if(key==='dataset')Object.assign(node.dataset,value);
      else node.setAttribute(key,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined));
    return node;
  }
  iconButton(name,label,onclick,extra=''){
    const icon=name==='next'?Object.assign(this.document.createElement('span'),{innerHTML:NEXT_ICON}).firstElementChild:iconNode(this.document,name,{size:17});
    return this.h('button',{type:'button',class:`adt-btn adt-btn--s adt-icon-btn mx-icon ${extra}`.trim(),'aria-label':label,title:label,onclick},icon);
  }
  build(){
    const h=this.h.bind(this),el=this.el;
    el.map=h('div',{class:'mx-map'});el.credit=h('div',{class:'mx-credit'});
    // Top left: the 시각화 tool comes in with the map (openScene).
    el.tools=h('div',{class:'mx-top-left'});
    // The plan being carried out, chosen from a list above the transport.
    el.planName=h('span',{class:'mx-plan__name',text:'임무 선택'});
    el.planButton=h('button',{type:'button',class:'mx-plan','aria-haspopup':'listbox','aria-expanded':'false',title:'다른 임무 고르기',
      onclick:()=>this.togglePicker()},el.planName,h('span',{class:'mx-plan__chevron','aria-hidden':'true'}));
    el.pickerList=h('div',{class:'mx-picker__list',role:'listbox','aria-label':'수행할 임무'});
    el.picker=h('div',{class:'mx-picker mx-glass',hidden:true},el.pickerList);
    el.empty=h('section',{class:'mx-empty mx-glass',hidden:true,'aria-label':'수행할 임무 고르기'},
      el.emptyTitle=h('div',{class:'mx-empty__title',text:'수행할 임무를 고르세요'}),el.emptyList=h('div',{class:'mx-picker__list'}));
    // The transport: the plan, play, the clock, the mission at hand, speed, next mission, back to the start.
    el.play=this.iconButton('start','시작',()=>void this.togglePlay(),'mx-play');
    el.time=h('span',{class:'mx-time',text:'00:00:00'});
    el.mission=h('span',{class:'mx-mission'});
    el.state=h('span',{class:'mx-state'});
    el.speeds=h('div',{class:'mx-speeds',role:'group','aria-label':'배속'});
    el.next=this.iconButton('next','다음 임무',()=>void this.control('next'));
    el.reset=this.iconButton('history','처음으로',()=>void this.control('reset'));
    // Who decides: the operator (the default, as DSS_KU's pilot did) or the run by itself.
    el.auto=h('button',{type:'button',role:'switch','aria-checked':'false',class:'mx-switch mx-auto',
      title:'켜면 임무 옵션과 다음 임무를 묻지 않고 알아서 진행합니다',
      onclick:()=>void this.control('mode',this.status?.run?.mode==='auto'?'operator':'auto')},
      h('span',{class:'mx-switch__label',text:'자동 진행'}),h('span',{class:'mx-switch__track','aria-hidden':'true'}));
    el.offline=h('span',{class:'mx-offline',hidden:true,role:'status',text:'서버 응답 없음'});
    // Nothing of the run shows until the first status has come.
    el.transport=h('div',{class:'mx-transport mx-glass',role:'toolbar','aria-label':'임무 수행',hidden:true},
      el.planButton,h('span',{class:'mx-divider','aria-hidden':'true'}),
      el.play,h('div',{class:'mx-clock'},el.time,el.mission),el.state,el.speeds,el.next,el.reset,
      h('span',{class:'mx-divider','aria-hidden':'true'}),el.auto,el.offline);
    // The question the run waits on (DSS_KU's 협업기저임무 완료 and 임무 옵션 선택), and short notices.
    el.prompt=h('section',{class:'mx-prompt mx-glass',role:'dialog','aria-modal':'false','aria-labelledby':'mx-prompt-title',hidden:true});
    el.notices=h('div',{class:'mx-notices',role:'status','aria-live':'polite'});
    // The side: the aircraft (click one to follow it) and the targets.
    el.aircraft=h('div',{class:'mx-rows',role:'list'});
    el.targetCount=h('span',{class:'mx-count'});
    el.targets=h('div',{class:'mx-rows mx-rows--targets',role:'list'});
    el.side=h('aside',{class:'mx-side mx-glass','aria-label':'기체와 표적',hidden:true},
      h('section',{class:'mx-section'},h('div',{class:'mx-section__head'},h('span',{class:'mx-section__title',text:'기체'})),el.aircraft),
      el.targetSection=h('section',{class:'mx-section mx-section--targets',hidden:true},
        h('div',{class:'mx-section__head'},h('span',{class:'mx-section__title',text:'표적'}),el.targetCount),el.targets));
    // What the pointer is on, and which aircraft the camera follows.
    el.hover=h('div',{class:'mx-hover mx-glass',hidden:true,'aria-hidden':'true'});
    el.followName=h('span',{class:'mx-follow__name'});
    // The aircraft followed takes DSS_KU's forced commands: 임무 대기, 임무 복귀, 귀환 (0802).
    const order=(kind,label,title)=>h('button',{type:'button',class:'mx-follow__order',text:label,title,
      onclick:()=>void this.command(kind,title)});
    el.follow=h('div',{class:'mx-follow mx-glass',hidden:true,role:'group','aria-label':'따라가는 기체'},
      h('span',{class:'mx-dot mx-follow__dot','aria-hidden':'true'}),el.followName,
      h('span',{class:'mx-follow__orders'},order('hold','대기','임무 대기'),order('resume','복귀','임무 복귀'),order('rtb','귀환','귀환')),
      h('button',{type:'button',class:'mx-follow__release','aria-label':'따라가기 해제',title:'따라가기 해제 (Esc)',
        onclick:()=>this.layer?.follow(null)},iconNode(this.document,'close',{size:14})));
    this.root=h('div',{class:'mx-root',role:'region','aria-label':'MUMT 임무 수행'},
      el.map,el.tools,el.follow,el.notices,el.side,el.picker,el.transport,el.prompt,el.empty,el.hover,el.credit);
    // Over the whole page while the map has nothing worth showing yet (opening, a mission read in).
    this.cover=new MapCover({document:this.document,host:this.root,reduced:()=>this.reducedMotion()});
    this.keydown=event=>this.key(event);
    this.visibility=()=>{if(!this.document.hidden)this.poll(true);};
    this.host.append(this.root);
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;
    this.document.addEventListener('keydown',this.keydown,true);
    this.document.addEventListener('visibilitychange',this.visibility);
    void this.openScene();
    void this.refreshSources();
    this.poll(true);
  }
  deactivate(){
    if(!this.active)return;
    this.active=false;
    this.document.removeEventListener('keydown',this.keydown,true);
    this.document.removeEventListener('visibilitychange',this.visibility);
    this.timers.clear(this.pollTimer);this.pollTimer=null;
    this.timers.clear(this.introTimer);this.introTimer=null;
    if(this.grab){this.el.map.removeEventListener('pointerdown',this.grab);this.el.map.removeEventListener('wheel',this.grab);}
    this.tools?.destroy();this.tools=null;
    this.layer?.close();this.layer=null;
    this.scene?.close();this.scene=null;this.planRevision=null;this.fitted=null;this.sceneKey=null;
    this.el.hover.hidden=true;this.el.follow.hidden=true;
  }
  destroy(){this.deactivate();this.root?.remove();this.root=null;}
  async openScene(){
    const C=this.Cesium();
    if(!C||this.scene)return;
    this.covering=true;this.cover.show(COVER_WORDS.map);
    // The display models this computer keeps (DSS_KU's UH-60 for the LAH), asked before any is drawn.
    const [{MumtScene,SCENE_LOOK},{MumtRunLayer},models]=await Promise.all([this.loadScene(),this.loadLayer(),
      this.request('/api/mumt/run/models').catch(()=>({}))]);
    if(!this.active||this.scene)return;
    const scene=this.scene=new MumtScene(C,this.el.map,{creditContainer:this.el.credit});
    await scene.open({latitude:38.057393,longitude:127.41063,height:60000});
    if(this.scene!==scene)return;
    this.layer=new MumtRunLayer(scene,{colors:AIRCRAFT_COLORS,names:AIRCRAFT_NAMES,targetNames:TARGET_NAMES,fetch:this.fetch,
      models:{lah:models?.lah??null},reduced:()=>this.reducedMotion(),
      onFollow:id=>{this.followed=id;this.paintAircraft();this.paintFollow();},onHover:(hit,screen)=>this.paintHover(hit,screen)});
    await this.layer.ready;
    this.tools=new MumtMapTools({document:this.document,host:this.el.tools,look:SCENE_LOOK,layers:[...MAP_LAYERS,CAMERA_SWITCH],
      onLayers:({[CAMERA_SWITCH[0]]:camera,...layers})=>{this.autoCamera=camera!==false;this.applyLayers(layers);},
      onLook:look=>this.scene?.setLook(look),onRecenter:()=>this.fitPlan()});
    this.tools.attach(look=>this.scene?.setLook(look));
    const {[CAMERA_SWITCH[0]]:_camera,...layers}=this.tools.layers;
    this.layers=layers;
    scene.on('move',(_point,screen)=>this.layer?.hover(screen)).on('leave',()=>this.layer?.hover(null))
      .on('click',(_point,screen)=>{this.layer?.click(screen);});
    // A drag or the wheel on the map is the person taking the camera: flights give way, and the
    // director leaves the view alone for a while.
    this.grab=()=>{this.userCameraAt=performance.now();this.layer?.noteUser();};
    this.el.map.addEventListener('pointerdown',this.grab,{passive:true});this.el.map.addEventListener('wheel',this.grab,{passive:true});
    this.sceneOpenedAt=performance.now();this.planRevision=null;this.fitted=null;this.sceneKey=null;
    await waitUntil(()=>this.status||!this.active,{mostMs:STATUS_WAIT_MS});
    if(this.scene!==scene)return;
    if(this.status)this.render(this.status);
    await this.reveal(scene);
  }
  // Under the cover: a mission's plan is read in and drawn, its aircraft models given a moment,
  // and the whole plan set in view from above where its flight in would end (not flown to over
  // half-drawn ground); the cover fades once that view is drawn (2026-11-20 user request).
  async reveal(scene){
    const summary=this.status?runSummary(this.status):null;
    if(summary&&summary.state!=='empty'){
      const revision=summary.revision;
      await waitUntil(()=>this.plan?.revision===revision||!this.active||this.scene!==scene,{mostMs:PLAN_WAIT_MS});
      await Promise.race([this.layer?.settled?.()??Promise.resolve(),new Promise(resolve=>this.timers.set(resolve,MODELS_WAIT_MS))]);
      if(this.scene!==scene)return;
      if(this.plan?.revision===revision){this.fitted=revision;this.fitPlan(0);}
    }
    await this.cover.lift(scene.whenDrawn());
    if(this.scene!==scene)return;
    this.covering=false;
  }
  applyLayers(layers){
    this.layers=layers;
    this.layer?.setLayers({labels:layers.labels,footprints:layers.footprints,targets:layers.targets,trails:layers.trails});
    if(this.plan)this.scene?.draw(shownPlanFeatures(planFeatures(this.plan),layers),'plan');
  }
  // The whole plan from straight above (the round button, a plan just opened, the end).
  fitPlan(duration=1.2){
    this.layer?.follow(null);
    if(this.plan)this.layer?.frame(planPoints(this.plan),{...PLAN_VIEW,duration});
  }
  // The camera as director. A plan flies in once drawn (loadPlan); each new mission flies to its
  // areas and routes and the aircraft on it; an options question flies to the target and the
  // aircraft tracking it; the end flies out to the whole plan. Never from an aircraft being
  // followed or from a person who just moved the map; the 자동 시점 switch turns it off.
  direct(before,status,summary){
    const layer=this.layer,run=status?.run??{};
    if(!layer||!this.plan||summary.state==='empty'||this.planRevision!==summary.revision)return;
    const prompt=run.prompt?.kind==='options'?run.prompt.id:'';
    const key=`${summary.revision}|${run.currentInputMissionID??''}|${prompt}|${summary.state==='finished'||Boolean(run.allMissionsComplete)}`;
    const previous=this.sceneKey;
    this.sceneKey=key;
    if(previous===null||previous===key||previous.split('|')[0]!==String(summary.revision))return;
    const [,missionWas,promptWas,doneWas]=previous.split('|'),[,mission,promptNow,done]=key.split('|');
    if(mission!==missionWas)replay(this.el.mission,'mx-turn');
    if(!this.autoCamera||this.followed!==null||performance.now()-this.userCameraAt<USER_HOLD_MS)return;
    if(done==='true'&&doneWas!=='true')this.fitPlan(OUTRO_S);
    else if(promptNow&&promptNow!==promptWas){const points=promptFocus(status);if(points.length)layer.frame(points,{...TARGET_VIEW,duration:PROMPT_S});}
    else if(mission!==missionWas&&mission){
      const ids=new Set(agentRows(status).filter(row=>String(row.mission)===mission).map(row=>row.id));
      layer.frame([...missionFocus(this.plan,mission),...layer.aircraftPoints(ids)],{...MISSION_VIEW,duration:MISSION_S});
    }
  }
  // ---- reading the run
  poll(now=false){
    if(!this.active)return;
    this.timers.clear(this.pollTimer);this.pollTimer=null;
    if(this.document.hidden)return;
    const run=async()=>{
      if(!this.active||this.polling)return;
      this.polling=true;
      try{this.render(await this.request('/api/mumt/run'));this.setOffline(false);}
      catch{this.setOffline(true);}
      finally{this.polling=false;}
      if(this.active&&!this.document.hidden)this.pollTimer=this.timers.set(()=>void run(),this.status?.run?.state==='running'?POLL_RUNNING_MS:POLL_IDLE_MS);
    };
    if(now)void run();else this.pollTimer=this.timers.set(()=>void run(),POLL_IDLE_MS);
  }
  setOffline(offline){if(this.failed!==offline){this.failed=offline;this.el.offline.hidden=!offline;}}
  async refreshSources(){
    try{this.sources=(await this.request('/api/mumt/run/sources')).sources??[];}
    catch{this.sources=[];}
    this.paintSources();
  }
  async loadPlan(revision){
    try{
      const plan=await this.request('/api/mumt/run/plan');
      if(!this.active||plan.revision!==revision)return;
      this.plan=plan;this.planRevision=revision;
      this.layer?.setGeoid(plan.geoidM);
      this.scene?.draw(shownPlanFeatures(planFeatures(plan),this.layers??{}),'plan');
      // A plan just opened flies in once the heavy part is done (the aircraft models in, the plan's
      // ground shapes made, the map's first ground drawn), so the move does not stutter; never
      // more than a moment's wait.
      if(this.fitted!==revision){
        this.fitted=revision;
        this.timers.clear(this.introTimer);
        // The cover is up: reveal() sets the view instead of a flight.
        if(this.covering)return;
        const opened=this.sceneOpenedAt,models=this.layer?.settled?.()??Promise.resolve();
        void Promise.race([models,new Promise(resolve=>this.timers.set(resolve,MODELS_WAIT_MS))]).then(()=>{
          if(!this.active||this.planRevision!==revision)return;
          const wait=Math.max(PLAN_SETTLE_MS,INTRO_WAIT_MS-(performance.now()-opened));
          this.introTimer=this.timers.set(()=>{if(this.active&&this.planRevision===revision&&this.followed===null)this.fitPlan(INTRO_S);},wait);
        });
      }
    }catch{this.planRevision=null;}
  }
  // ---- what the status shows
  render(status){
    const before=this.status;
    this.status=status;
    const summary=runSummary(status),el=this.el;
    if(before?.run?.revision===status?.run?.revision)for(const text of notices(before,status))this.notify(text);
    // Another plan (or one read in again): its rows come in as new rows, none lights up as changed.
    else if(before){clearRows(...Object.values(this.rows));this.targetSignature=null;}
    el.auto.setAttribute('aria-checked',String(summary.auto));
    this.paintPrompt();
    el.planName.textContent=this.loading?'불러오는 중…':summary.plan??'임무 선택';
    el.empty.hidden=summary.state!=='empty';
    el.transport.hidden=summary.state==='empty';el.side.hidden=summary.state==='empty';
    el.transport.dataset.state=summary.state;
    el.time.textContent=summary.time;
    el.mission.textContent=summary.missions?`임무 ${summary.mission??'-'}/${summary.missions}`:'';
    el.state.textContent=summary.stateText;el.state.dataset.state=summary.state;
    const playLabel=summary.playing?'일시정지':summary.state==='finished'?'다시 시작':'시작';
    if(this.playIcon!==summary.playing){this.playIcon=summary.playing;el.play.replaceChildren(iconNode(this.document,summary.playing?'pause':'start',{size:17}));}
    if(el.play.title!==playLabel){el.play.setAttribute('aria-label',playLabel);el.play.title=playLabel;}
    el.play.setAttribute('aria-pressed',String(summary.playing));
    this.paintSpeeds(summary);
    el.next.disabled=summary.state==='empty'||summary.state==='finished'||!summary.missions||summary.mission===summary.missions;
    el.reset.disabled=summary.state==='empty'||summary.state==='ready';
    this.paintAircraft();this.paintTargets();
    if(summary.state!=='empty'&&this.scene&&this.planRevision!==summary.revision){this.planRevision=summary.revision;void this.loadPlan(summary.revision);}
    if(summary.state==='empty'&&this.planRevision!==null){this.planRevision=null;this.plan=null;this.scene?.draw([],'plan');}
    this.layer?.update(status,{speed:summary.speed,playing:summary.playing});
    this.direct(before,status,summary);
    if(this.hoverHit)this.paintHover(this.hoverHit,this.hoverScreen);
  }
  paintSpeeds(summary){
    const el=this.el;
    if(el.speeds.childElementCount!==summary.speeds.length)el.speeds.replaceChildren(...summary.speeds.map(speed=>
      this.h('button',{type:'button',class:'mx-speed',dataset:{speed},text:`${speed}×`,onclick:()=>void this.control('speed',speed)})));
    for(const button of el.speeds.children)button.setAttribute('aria-pressed',String(Number(button.dataset.speed)===summary.speed));
  }
  // Kept row by row (mumt_rows.js): an aircraft that goes onto a target or is lost lights up once.
  paintAircraft(){
    const rows=agentRows(this.status),el=this.el;
    keyedRows(el.aircraft,this.rows.aircraft,rows,{seeded:this.seeded,key:row=>String(row.id),
      make:row=>this.h('button',{type:'button',class:'mx-row mx-row--aircraft',role:'listitem',dataset:{id:row.id},
          onclick:()=>this.layer?.follow(this.followed===row.id?null:row.id)},
        this.h('span',{class:'mx-dot',style:`--mx-dot:${row.color}`,'aria-hidden':'true'}),
        this.h('span',{class:'mx-row__name',text:row.name}),this.h('span',{class:'mx-chip'}),
        this.h('span',{class:'mx-row__value mx-row__alt'}),this.h('span',{class:'mx-row__value mx-row__speed'})),
      fill:(node,row,fresh)=>{
        const [,, chip,alt,speed]=node.children,phase=row.alive?row.phase??'':'lost',word=row.alive?(row.phaseText??''):'손실';
        if(chip.textContent!==word)chip.textContent=word;
        chip.hidden=!word;
        if(chip.dataset.phase!==phase){
          const tone=phase==='lost'?'danger':PHASE_TONES[phase];
          if(!fresh&&tone){node.dataset.flash=tone;replay(node,'mx-flash');}
          chip.dataset.phase=phase;
        }
        const height=`${number(row.altitude)} m`,pace=`${shown(row.speedKmh)} km/h`;
        if(alt.textContent!==height)alt.textContent=height;
        if(speed.textContent!==pace)speed.textContent=pace;
        node.setAttribute('aria-pressed',String(this.followed===row.id));
        node.title=this.followed===row.id?`${row.name} 따라가기 해제`:`${row.name} 따라가기`;
      }});
  }
  paintTargets(){
    const rows=targetRows(this.status).sort((a,b)=>({destroyed:0,found:1,hidden:2}[a.state]-{destroyed:0,found:1,hidden:2}[b.state])||a.id-b.id);
    const counts=targetCounts(rows),el=this.el;
    // A plan without enemy has no target list at all, not an empty one.
    el.targetSection.hidden=!counts.total;
    el.targetCount.textContent=counts.total?`탐지 ${counts.found}/${counts.total}${counts.destroyed?` · 파괴 ${counts.destroyed}`:''}`:'';
    // Touched only when a target changed engagement or watcher; kept row by row, a target found,
    // engaged or destroyed lights up once (mumt_rows.js).
    const signature=rows.map(row=>`${row.id}:${row.engagement}:${row.by}`).join(',');
    if(signature===this.targetSignature)return;
    this.targetSignature=signature;
    keyedRows(el.targets,this.rows.targets,rows,{seeded:this.seeded,key:row=>String(row.id),
      make:row=>this.h('button',{type:'button',class:'mx-row mx-row--target',role:'listitem',title:`${row.name}로 가기`,
          onclick:()=>this.layer?.lookAtTarget(row.id)},
        this.h('span',{class:'mx-target-mark','aria-hidden':'true'}),this.h('span',{class:'mx-row__name',text:row.name}),this.h('span',{class:'mx-row__value'})),
      fill:(node,row,fresh)=>{
        node.dataset.state=row.state;
        if(node.dataset.engagement!==row.engagement){
          const was=node.dataset.engagement;node.dataset.engagement=row.engagement;
          if(!fresh&&was!==undefined&&row.engagement!=='hidden')replay(node,'mx-flash');
        }
        const text=row.by&&row.engagement!=='hidden'?`${row.engagementText} · ${AIRCRAFT_NAMES[row.by]??''}`:row.engagementText;
        if(node.lastElementChild.textContent!==text)node.lastElementChild.textContent=text;
      }});
  }
  // The question the run waits on. Rebuilt only when it is a new one.
  paintPrompt(){
    const view=promptView(this.status),box=this.el.prompt;
    box.hidden=!view;
    if(!view){this.promptShown=null;return;}
    if(this.promptShown===view.id)return;
    this.promptShown=view.id;
    // One answer per question: the box's buttons go still once one is pressed (presses wait their
    // turn now, so a double press would otherwise answer twice).
    const h=this.h.bind(this),answer=choice=>{for(const button of box.querySelectorAll('button'))button.disabled=true;
      void this.control('answer',{id:view.id,choice});};
    const options=view.options?h('div',{class:'mx-options'},...view.options.map(option=>h('button',{type:'button',class:'mx-option',
        dataset:{recommend:String(option.recommend)},onclick:()=>answer(option.choice)},
      h('div',{class:'mx-option__head'},h('strong',{text:option.name}),option.recommend?h('span',{class:'mx-option__badge',text:'추천'}):null),
      option.detail?h('div',{class:'mx-option__detail',text:option.detail}):null,
      h('div',{class:'mx-option__effects'},...option.effects.map(effect=>h('span',{class:'mx-effect',dataset:{tone:effect.tone}},
        h('span',{class:'mx-effect__label',text:effect.label}),h('span',{text:effect.word})))))))
      :null;
    box.replaceChildren(...[h('div',{class:'mx-prompt__title',id:'mx-prompt-title',text:view.title}),h('p',{class:'mx-prompt__text',text:view.text}),
      options,h('div',{class:'mx-prompt__actions'},...view.actions.map(action=>h('button',{type:'button',
        class:`adt-btn adt-btn--s${action.primary?' adt-btn--primary':''}`,text:action.label,onclick:()=>answer(action.choice)})))].filter(Boolean));
    box.querySelector(view.options?'.mx-option':'.adt-btn--primary, .adt-btn')?.focus?.({preventScroll:true});
  }
  notify(text){
    const el=this.el,item=this.h('div',{class:'mx-notice mx-glass',text});
    el.notices.append(item);
    while(el.notices.childElementCount>NOTICES_MAX)el.notices.firstElementChild.remove();
    this.timers.set(()=>item.remove(),NOTICE_MS);
  }
  // The card for what the pointer is on: an aircraft's doing, height and speed; a target's state.
  paintHover(hit,screen){
    const el=this.el,card=el.hover;
    this.hoverHit=hit;this.hoverScreen=screen;
    if(!hit||!screen){card.hidden=true;this.root?.classList.remove('mx-root--pointing');return;}
    let lines=null;
    if(hit.kind==='aircraft'){
      const row=agentRows(this.status).find(item=>item.id===hit.id);
      if(row)lines=[[row.name,row.alive?(PHASES[row.phase]??''):'손실',row.color],
        [`고도 ${number(row.altitude)} m`,`${shown(row.speedKmh)} km/h`],[this.followed===row.id?'누르면 따라가기 해제':'누르면 따라가기']];
    }else{
      const row=targetRows(this.status).find(item=>item.id===hit.id);
      if(row)lines=[[row.name,row.engagementText],row.by&&row.engagement!=='hidden'?[`${AIRCRAFT_NAMES[row.by]??''}`]:null,['누르면 가까이 보기']].filter(Boolean);
    }
    if(!lines){card.hidden=true;return;}
    const [head,...rest]=lines;
    card.replaceChildren(this.h('div',{class:'mx-hover__head'},head[2]?this.h('span',{class:'mx-dot',style:`--mx-dot:${head[2]}`}):null,
        this.h('strong',{text:head[0]}),head[1]?this.h('span',{class:'mx-chip',text:head[1]}):null),
      ...rest.map((line,i)=>this.h('div',{class:i===rest.length-1?'mx-hover__hint':'mx-hover__line',text:line.join(' · ')})));
    card.hidden=false;this.root?.classList.add('mx-root--pointing');
    const width=this.el.map.clientWidth||0,height=this.el.map.clientHeight||0;
    card.style.left=`${Math.max(8,Math.min(screen.x+16,width-220))}px`;card.style.top=`${Math.max(8,Math.min(screen.y+18,height-110))}px`;
  }
  paintFollow(){
    const el=this.el,row=agentRows(this.status).find(item=>item.id===this.followed);
    el.follow.hidden=!row;
    if(row){el.followName.textContent=`${row.name} 따라가는 중`;el.follow.querySelector('.mx-follow__dot')?.style.setProperty('--mx-dot',row.color);}
  }
  paintSources(){
    const row=source=>this.h('button',{type:'button',class:'mx-source',role:'option','aria-selected':String(this.status?.run?.key===source.key),
      onclick:()=>void this.pick(source.key)},this.h('span',{class:'mx-source__name',text:source.name}),
      this.h('span',{class:'mx-source__kind',text:SOURCE_KINDS[source.kind]??''}));
    const none=()=>this.h('div',{class:'mx-source__none',text:'임무 계획에서 저장한 계획이 여기에 나옵니다.'});
    this.el.pickerList.replaceChildren(...(this.sources.length?this.sources.map(row):[none()]));
    this.el.emptyList.replaceChildren(...(this.sources.length?this.sources.map(row):[none()]));
  }
  togglePicker(open=this.el.picker.hidden){
    this.el.picker.hidden=!open;this.el.planButton.setAttribute('aria-expanded',String(open));
    if(open)void this.refreshSources();
  }
  // ---- changing the run
  // Every press is carried out, in order: one made while another is on its way (a plan takes a
  // moment to read in) waits its turn instead of being lost. True when the server took it.
  control(action,value){
    const turn=this.pending.then(()=>this.send(action,value));
    this.pending=turn;
    return turn;
  }
  async send(action,value){
    this.sending++;this.root?.setAttribute('aria-busy','true');
    try{
      this.render(await this.request(`/api/mumt/run/${action}`,{method:'POST',body:JSON.stringify(value===undefined?{}:{value})}));
      this.setOffline(false);
      return true;
    }catch(error){if(!/HTTP 5|fetch/i.test(error.message))this.flash(error.message);else this.setOffline(true);return false;}
    finally{if(--this.sending===0)this.root?.removeAttribute('aria-busy');this.poll(true);}
  }
  flash(text){
    const el=this.el;el.offline.textContent=text;el.offline.hidden=false;
    this.timers.clear(this.flashTimer);this.flashTimer=this.timers.set(()=>{el.offline.textContent='서버 응답 없음';el.offline.hidden=!this.failed;},2600);
  }
  async pick(key){
    this.togglePicker(false);
    this.layer?.follow(null);
    this.fitted=null;
    this.setLoading(true);
    this.covering=true;this.cover.show(COVER_WORDS.mission);
    await this.control('load',key);
    this.setLoading(false);
    const scene=this.scene;
    if(scene&&this.active)await this.reveal(scene);
    else{this.covering=false;await this.cover.lift(true);}
  }
  setLoading(loading){
    const el=this.el;
    this.loading=loading;
    this.root?.toggleAttribute('data-loading',loading);
    el.emptyTitle.textContent=loading?'불러오는 중…':'수행할 임무를 고르세요';
    el.planName.textContent=loading?'불러오는 중…':this.status?.run?.planName??'임무 선택';
  }
  async togglePlay(){await this.control(this.status?.run?.state==='running'?'pause':'play');}
  async command(kind,title){
    const aircraft=this.followed;
    if(aircraft!==null&&await this.control('command',{aircraft,kind}))this.notify(`${AIRCRAFT_NAMES[aircraft]??''} ${title}`);
  }
  key(event){
    if(!this.active||this.host.hidden)return;
    if(event.key==='Escape'){
      if(this.tools?.isOpen){this.tools.open(false);event.stopPropagation();return;}
      if(!this.el.picker.hidden){this.togglePicker(false);event.stopPropagation();return;}
      if(this.followed!==null){this.layer?.follow(null);event.stopPropagation();return;}
    }
    const tag=event.target?.tagName;
    if(event.key===' '&&!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(tag)&&this.status?.run?.state!=='empty'){
      event.preventDefault();void this.togglePlay();
    }
  }
}
