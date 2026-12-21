// MUMT · FighterSim: fighter–UAV teaming scenarios (digital_twin/runtime/mumt_air/run.py) on the
// MUMT map. The page shows what the formation does, not how the run is made: the phase at hand
// at the top, the formation and the enemy at the side, a few effect numbers, short notices. It
// reads the run's status (communication/web/domains/mumt/air_routes.py) a few times a second while
// it is open and visible, and not at all otherwise.
//
// The map answers the pointer as on 임무 수행: an aircraft, a radar site or a target under it
// lights up with a short card; a click on an aircraft follows it (again, or Esc, lets go), a click
// on a site or target goes to it. The 시각화 tool at the top left chooses what is drawn.
import {aircraftRows,approvalText,enemyCounts,enemyRows,hoverLines,metricRows,newEvents,phaseFocus,phaseRows,summary} from './air_view.js';
import {CAMERA_SWITCH,MumtMapTools} from '../execution/mumt_map_tools.js';
import {clearRows as dropRows,keyedRows,replay} from '../execution/mumt_rows.js';
import {COVER_WORDS,MapCover,waitUntil} from '../planning/map_cover.js';
import {iconNode} from '../../../shell/icons.js';

// The execution page's panels, and this page's own.
const STYLES=Object.freeze([['data-mumt-execution-style',new URL('../execution/mumt_execution.css',import.meta.url).href],
  ['data-mumt-air-style',new URL('./air.css',import.meta.url).href]]);
// What the 시각화 tool can show or hide here, in its order.
export const AIR_LAYERS=Object.freeze([['trails','항적'],['coverage','레이더 범위'],['jamming','재밍'],['links','데이터링크'],
  ['bearings','방위 측정선'],['labels','이름']]);
const POLL_RUNNING_MS=200,POLL_IDLE_MS=1000;
const NOTICE_MS=3600,NOTICES_MAX=3;
const VIEW=Object.freeze({latitude:37.98,longitude:127.8,height:180000});
// The camera as director (seconds of flight): a scenario flying in, a phase, the end. The fly-in
// waits a moment after the map opens so the first ground is drawn before it moves; a person who
// moved the map keeps it for USER_HOLD_MS.
const INTRO_S=1.8,PHASE_S=2.2,OUTRO_S=2.4,INTRO_WAIT_MS=900,USER_HOLD_MS=8000;
// Under the cover (planning/map_cover.js) a scenario waits this long at most for its aircraft
// models, and the page this long for its first status, before the view is set.
const MODELS_WAIT_MS=3000,STATUS_WAIT_MS=2500;
// Numbers that light up once when they change: a kill, an allocation.
const FLASH_METRICS=new Set(['targets','auction']);

function loadStyles(document){
  return Promise.all(STYLES.map(([attribute,href])=>{
    const present=document.head.querySelector(`link[${attribute}]`);
    if(present)return present.ready??Promise.resolve();
    const link=document.createElement('link');
    link.rel='stylesheet';link.href=href;link.setAttribute(attribute,'');
    link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
    document.head.append(link);
    return link.ready;
  }));
}
const number=value=>value===null||value===undefined?'—':Number(value).toLocaleString('ko-KR');

export class AirTeamingStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyles,
    loadScene=()=>import('/visualization/mumt_scene.js'),loadLayer=()=>import('/visualization/mumt_air_layer.js'),Cesium=()=>globalThis.Cesium,
    timers={set:(fn,ms)=>globalThis.setTimeout(fn,ms),clear:id=>globalThis.clearTimeout(id)}}={}){
    Object.assign(this,{document,window,host,fetch,style,loadScene,loadLayer,Cesium,timers});
    this.el={};this.active=false;this.scene=null;this.layer=null;this.tools=null;this.status=null;this.scenarios=[];
    this.pollTimer=null;this.polling=false;this.followed=null;this.fitted=null;this.failed=false;
    this.hoverHit=null;this.hoverScreen=null;this.signatures={};
    // Presses waiting their turn, and how many are on their way; the scenario being read in.
    this.pending=Promise.resolve(true);this.sending=0;this.loading=false;
    // The camera as director: on unless switched off; held back while the person moves the map.
    this.autoCamera=true;this.userCameraAt=-Infinity;this.phaseKey=null;this.sceneOpenedAt=0;this.introTimer=null;
    this.rows={blue:new Map(),enemy:new Map(),metric:new Map()};this.seeded=new WeakSet();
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
    return this.h('button',{type:'button',class:`adt-btn adt-btn--s adt-icon-btn mx-icon ${extra}`.trim(),'aria-label':label,title:label,onclick},
      iconNode(this.document,name,{size:17}));
  }
  build(){
    const h=this.h.bind(this),el=this.el;
    const head=(title,count)=>h('div',{class:'mx-section__head'},h('span',{class:'mx-section__title',text:title}),count??null);
    el.map=h('div',{class:'mx-map'});el.credit=h('div',{class:'mx-credit'});
    // Top left: the 시각화 tool comes in with the map (openScene).
    el.tools=h('div',{class:'mx-top-left'});
    // Top centre: the phase at hand, how far along the scenario is, and the notices under it.
    el.phaseCount=h('span',{class:'ax-phase__count'});
    el.phaseName=h('strong',{class:'ax-phase__name'});
    el.phaseDetail=h('p',{class:'ax-phase__detail'});
    el.phaseSteps=h('div',{class:'ax-phase__steps','aria-hidden':'true'});
    // An approval being waited on: who approves and for how long so far (the run goes on meanwhile).
    el.phaseWait=h('p',{class:'ax-phase__wait',hidden:true});
    el.phase=h('section',{class:'ax-phase mx-glass','aria-label':'임무 단계',hidden:true},
      h('div',{class:'ax-phase__head'},el.phaseCount,el.phaseName),el.phaseDetail,el.phaseWait,el.phaseSteps);
    el.notices=h('div',{class:'mx-notices',role:'status','aria-live':'polite'});
    el.top=h('div',{class:'ax-top'},el.phase,el.notices);
    // The scenario, chosen from a list above the transport.
    el.scenarioName=h('span',{class:'mx-plan__name',text:'시나리오 선택'});
    el.scenarioButton=h('button',{type:'button',class:'mx-plan','aria-haspopup':'listbox','aria-expanded':'false',title:'다른 시나리오 고르기',
      onclick:()=>this.togglePicker()},el.scenarioName,h('span',{class:'mx-plan__chevron','aria-hidden':'true'}));
    el.pickerList=h('div',{class:'mx-picker__list',role:'listbox','aria-label':'수행할 시나리오'});
    el.picker=h('div',{class:'mx-picker ax-picker mx-glass',hidden:true},el.pickerList);
    el.empty=h('section',{class:'mx-empty ax-empty mx-glass',hidden:true,'aria-label':'수행할 시나리오 고르기'},
      el.emptyTitle=h('div',{class:'mx-empty__title',text:'수행할 시나리오를 고르세요'}),el.emptyList=h('div',{class:'mx-picker__list'}));
    // The transport: the scenario, play, the clock and phase, speed, back to the start.
    el.play=this.iconButton('start','시작',()=>void this.togglePlay(),'mx-play');
    el.time=h('span',{class:'mx-time',text:'00:00:00'});
    el.step=h('span',{class:'mx-mission'});
    el.state=h('span',{class:'mx-state'});
    el.speeds=h('div',{class:'mx-speeds',role:'group','aria-label':'배속'});
    el.reset=this.iconButton('history','처음으로',()=>void this.control('reset'));
    el.offline=h('span',{class:'mx-offline',hidden:true,role:'status',text:'서버 응답 없음'});
    el.transport=h('div',{class:'mx-transport mx-glass',role:'toolbar','aria-label':'시나리오 수행',hidden:true},
      el.scenarioButton,h('span',{class:'mx-divider','aria-hidden':'true'}),
      el.play,h('div',{class:'mx-clock'},el.time,el.step),el.state,el.speeds,el.reset,el.offline);
    // The side: our formation (click one to follow it), the enemy as known, the effect numbers.
    el.blue=h('div',{class:'mx-rows',role:'list'});el.blueCount=h('span',{class:'mx-count'});
    el.red=h('div',{class:'mx-rows',role:'list'});el.redCount=h('span',{class:'mx-count'});
    el.metrics=h('dl',{class:'ax-metrics'});
    el.side=h('aside',{class:'mx-side ax-side mx-glass','aria-label':'편대와 위협',hidden:true},
      h('section',{class:'mx-section ax-section ax-section--blue'},head('아군 편대',el.blueCount),el.blue),
      el.redSection=h('section',{class:'mx-section ax-section',hidden:true},head('위협·표적',el.redCount),el.red),
      el.metricSection=h('section',{class:'mx-section ax-section ax-section--metrics',hidden:true},head('임무 지표'),el.metrics));
    // What the pointer is on, and which aircraft the camera follows.
    el.hover=h('div',{class:'mx-hover mx-glass',hidden:true,'aria-hidden':'true'});
    el.followName=h('span',{class:'mx-follow__name'});
    el.follow=h('div',{class:'mx-follow mx-glass',hidden:true,role:'group','aria-label':'따라가는 기체'},
      h('span',{class:'mx-dot mx-follow__dot','aria-hidden':'true'}),el.followName,
      h('button',{type:'button',class:'mx-follow__release','aria-label':'따라가기 해제',title:'따라가기 해제 (Esc)',
        onclick:()=>this.layer?.follow(null)},iconNode(this.document,'close',{size:14})));
    this.root=h('div',{class:'mx-root ax-root',role:'region','aria-label':'MUMT 전투기 유무인 협업'},
      el.map,el.tools,el.top,el.follow,el.side,el.picker,el.transport,el.empty,el.hover,el.credit);
    // Over the whole page while the map has nothing worth showing yet (opening, a scenario read in).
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
    void this.refreshScenarios();
    this.poll(true);
  }
  deactivate(){
    if(!this.active)return;
    this.active=false;
    this.document.removeEventListener('keydown',this.keydown,true);
    this.document.removeEventListener('visibilitychange',this.visibility);
    this.timers.clear(this.pollTimer);this.pollTimer=null;
    this.timers.clear(this.introTimer);this.introTimer=null;
    this.el.map.removeEventListener('pointerdown',this.grab);this.el.map.removeEventListener('wheel',this.grab);
    this.tools?.destroy();this.tools=null;
    this.layer?.close();this.layer=null;
    this.scene?.close();this.scene=null;this.fitted=null;this.phaseKey=null;
    this.el.hover.hidden=true;this.el.follow.hidden=true;
  }
  destroy(){this.deactivate();this.root?.remove();this.root=null;}
  async openScene(){
    const C=this.Cesium();
    if(!C||this.scene)return;
    this.covering=true;this.cover.show(COVER_WORDS.map);
    const [{MumtScene,SCENE_LOOK},{MumtAirLayer}]=await Promise.all([this.loadScene(),this.loadLayer()]);
    if(!this.active||this.scene)return;
    const scene=this.scene=new MumtScene(C,this.el.map,{creditContainer:this.el.credit});
    await scene.open(VIEW);
    if(this.scene!==scene)return;
    this.layer=new MumtAirLayer(scene,{onFollow:id=>{this.followed=id;this.paintBlue();this.paintFollow();},
      onHover:(hit,screen)=>this.paintHover(hit,screen),reduced:()=>this.reducedMotion()});
    await this.layer.ready;
    if(this.scene!==scene)return;
    this.tools=new MumtMapTools({document:this.document,host:this.el.tools,look:SCENE_LOOK,layers:[...AIR_LAYERS,CAMERA_SWITCH],
      onLayers:({[CAMERA_SWITCH[0]]:camera,...layers})=>{this.autoCamera=camera!==false;this.layer?.setLayers(layers);},
      onLook:look=>this.scene?.setLook(look),onRecenter:()=>this.fitScenario()});
    this.tools.attach(look=>this.scene?.setLook(look));
    scene.on('move',(_point,screen)=>this.layer?.hover(screen)).on('leave',()=>this.layer?.hover(null))
      .on('click',(_point,screen)=>{this.layer?.click(screen);});
    // A drag or the wheel on the map is the person taking the camera: flights give way, and the
    // director leaves the view alone for a while.
    this.grab=()=>{this.userCameraAt=performance.now();this.layer?.noteUser();};
    this.el.map.addEventListener('pointerdown',this.grab,{passive:true});this.el.map.addEventListener('wheel',this.grab,{passive:true});
    this.fitted=null;this.phaseKey=null;
    await waitUntil(()=>this.status||!this.active,{mostMs:STATUS_WAIT_MS});
    if(this.scene!==scene)return;
    await this.reveal(scene);
  }
  // Under the cover: a scenario is set in view where its flight in would end (not flown to over
  // half-drawn ground), its aircraft models given a moment to come in; the cover fades once that
  // view is drawn, so the first thing seen is the whole scene (2026-11-20 user request).
  async reveal(scene){
    const status=this.status,s=status?summary(status):null;
    if(s&&s.state!=='empty'){
      this.fitted=s.revision;
      this.render(status);
      await waitUntil(()=>!this.layer||[...this.layer.aircraft.values()].every(item=>item.model||!item.alive),{mostMs:MODELS_WAIT_MS});
      if(this.scene!==scene)return;
      this.layer?.overview({duration:0});
    }else if(status)this.render(status);
    await this.cover.lift(scene.whenDrawn());
    if(this.scene!==scene)return;
    this.covering=false;this.sceneOpenedAt=performance.now();
  }
  fitScenario(){this.layer?.overview({duration:1.2});}
  // The camera as director (2026-11-20 user request: scene changes that move by themselves, and
  // smoothly). A scenario flies in from where the view is, each new phase flies to what it is
  // about (the aircraft it gave a new task and what is near them), the end flies out to the whole.
  // It never takes the view from an aircraft being followed or from a person who just moved the
  // map, and the 자동 시점 switch turns it off. The phase banner turns over on each new phase.
  direct(before,status,s){
    const layer=this.layer;
    if(!layer||s.state==='empty')return;
    const key=`${s.revision}|${s.phaseIndex??0}|${s.state==='finished'}`,previous=this.phaseKey;
    this.phaseKey=key;
    if(this.fitted!==s.revision){
      this.fitted=s.revision;
      // The cover is up: reveal() sets the view instead of a flight.
      if(this.covering)return;
      const wait=Math.max(0,INTRO_WAIT_MS-(performance.now()-this.sceneOpenedAt));
      this.timers.clear(this.introTimer);
      this.introTimer=this.timers.set(()=>{
        if(this.layer===layer&&this.status?.run?.revision===s.revision&&this.followed===null)layer.overview({duration:INTRO_S});},wait);
      return;
    }
    if(previous===null||previous===key||previous.split('|')[0]!==String(s.revision))return;
    replay(this.el.phase,'ax-turn');
    if(!this.autoCamera||this.followed!==null||performance.now()-this.userCameraAt<USER_HOLD_MS)return;
    if(s.state==='finished')layer.frame(layer.points('all',status),{duration:OUTRO_S});
    else layer.frame(phaseFocus(before,status)??layer.points('action',status),{duration:PHASE_S});
  }
  // ---- reading the run
  poll(now=false){
    if(!this.active)return;
    this.timers.clear(this.pollTimer);this.pollTimer=null;
    if(this.document.hidden)return;
    const run=async()=>{
      if(!this.active||this.polling)return;
      this.polling=true;
      try{this.render(await this.request('/api/mumt/air'));this.setOffline(false);}
      catch{this.setOffline(true);}
      finally{this.polling=false;}
      if(this.active&&!this.document.hidden)this.pollTimer=this.timers.set(()=>void run(),this.status?.run?.state==='running'?POLL_RUNNING_MS:POLL_IDLE_MS);
    };
    if(now)void run();else this.pollTimer=this.timers.set(()=>void run(),POLL_IDLE_MS);
  }
  setOffline(offline){if(this.failed!==offline){this.failed=offline;this.el.offline.hidden=!offline;}}
  async refreshScenarios(){
    try{this.scenarios=(await this.request('/api/mumt/air/scenarios')).scenarios??[];}
    catch{this.scenarios=[];}
    this.paintScenarios();
  }
  // ---- what the status shows
  render(status){
    const before=this.status;
    this.status=status;
    const s=summary(status),el=this.el,empty=s.state==='empty';
    if(before&&before.run?.revision===status?.run?.revision)for(const text of newEvents(before,status))this.notify(text);
    // Another scenario (or one read in again): its rows come in as new rows, none lights up as changed.
    else if(before)this.clearRows();
    el.scenarioName.textContent=this.loading?'불러오는 중…':s.title??'시나리오 선택';
    el.empty.hidden=!empty;el.transport.hidden=empty;el.side.hidden=empty;
    el.transport.dataset.state=s.state;
    el.time.textContent=s.time;
    el.step.textContent=s.phaseCount?`단계 ${s.phaseIndex??(s.state==='finished'?s.phaseCount:1)}/${s.phaseCount}`:'';
    el.state.textContent=s.stateText;el.state.dataset.state=s.state;
    const playLabel=s.playing?'일시정지':s.state==='finished'?'다시 시작':'시작';
    if(this.playIcon!==s.playing){this.playIcon=s.playing;el.play.replaceChildren(iconNode(this.document,s.playing?'pause':'start',{size:17}));}
    if(el.play.title!==playLabel){el.play.setAttribute('aria-label',playLabel);el.play.title=playLabel;}
    el.play.setAttribute('aria-pressed',String(s.playing));
    el.reset.disabled=empty||s.state==='ready';
    this.paintSpeeds(s);this.paintPhase(s);this.paintBlue();this.paintEnemy();this.paintMetrics();this.paintFollow();
    if(this.layer){
      this.layer.setGeoid(Number(status?.geoidM));
      this.layer.update(status,{speed:s.speed,playing:s.playing});
    }
    if(!empty)this.direct(before,status,s);
    if(this.hoverHit)this.paintHover(this.hoverHit,this.hoverScreen);
  }
  // Rebuilds `node`'s children only when `signature` changed; true when it did.
  changed(name,signature){
    if(this.signatures[name]===signature)return false;
    this.signatures[name]=signature;
    return true;
  }
  paintSpeeds(s){
    const el=this.el;
    if(el.speeds.childElementCount!==s.speeds.length)el.speeds.replaceChildren(...s.speeds.map(speed=>
      this.h('button',{type:'button',class:'mx-speed',dataset:{speed},text:`${speed}×`,onclick:()=>void this.control('speed',speed)})));
    for(const button of el.speeds.children)button.setAttribute('aria-pressed',String(Number(button.dataset.speed)===s.speed));
  }
  paintPhase(s){
    const el=this.el,rows=phaseRows(this.status),finished=s.state==='finished';
    el.phase.hidden=s.state==='empty'||!rows.length;
    el.phaseCount.textContent=finished?'완료':s.phaseIndex?`${s.phaseIndex}/${s.phaseCount}`:`${rows.length}단계`;
    el.phaseName.textContent=finished?(s.title??''):(s.phaseName??s.title??'');
    el.phaseDetail.textContent=finished?'모든 단계를 마쳤습니다':(s.phaseDetail??this.status?.scenario?.summary??'');
    el.phaseDetail.hidden=!el.phaseDetail.textContent;
    const wait=finished?null:approvalText(this.status);
    el.phaseWait.hidden=!wait;
    if(wait&&el.phaseWait.textContent!==wait)el.phaseWait.textContent=wait;
    if(this.changed('phases',rows.map(row=>row.id).join('|')))
      el.phaseSteps.replaceChildren(...rows.map(row=>this.h('span',{class:'ax-phase__step',title:row.name})));
    rows.forEach((row,i)=>{const step=el.phaseSteps.children[i];if(step&&step.dataset.state!==row.state)step.dataset.state=row.state;});
  }
  paintBlue(){
    const rows=aircraftRows(this.status).filter(row=>row.side!=='red'),el=this.el;
    el.blueCount.textContent=rows.length?`${rows.filter(row=>row.alive).length}/${rows.length}기`:'';
    this.keyed(el.blue,this.rows.blue,rows,row=>String(row.id),row=>this.h('button',{type:'button',class:'mx-row ax-row',role:'listitem',dataset:{id:row.id},
        onclick:()=>this.layer?.follow(String(this.followed)===String(row.id)?null:row.id)},
      this.h('span',{class:'mx-dot',style:`--mx-dot:${row.color}`,'aria-hidden':'true'}),
      this.h('span',{class:'mx-row__name',text:row.callsign}),this.h('span',{class:'mx-chip ax-word'}),this.h('span',{class:'mx-row__value'})),
    (node,row,fresh)=>{
      const [,, word,alt]=node.children;
      const text=row.word?.text??'',tone=row.word?.tone??'';
      if(word.textContent!==text)word.textContent=text;
      word.hidden=!text;
      // A row lights up once when trouble starts (lost, link lost, jammed, warned), not on every task.
      if(word.dataset.tone!==tone){if(tone&&!fresh){node.dataset.flash=tone;replay(node,'mx-flash');}word.dataset.tone=tone;}
      const height=`${number(row.altitude)} m`;if(alt.textContent!==height)alt.textContent=height;
      node.dataset.alive=String(row.alive);
      const following=String(this.followed)===String(row.id);
      node.setAttribute('aria-pressed',String(following));
      node.title=`${row.roleText} ${row.callsign} ${following?'따라가기 해제':'따라가기'}`;
    });
  }
  paintEnemy(){
    const rows=enemyRows(this.status),counts=enemyCounts(this.status),el=this.el;
    el.redSection.hidden=!rows.length;
    el.redCount.textContent=rows.length?`식별 ${counts.known}/${counts.total}${counts.destroyed?` · 파괴 ${counts.destroyed}`:''}`:'';
    if(!this.changed('red',rows.map(row=>`${row.kind}:${row.id}:${row.state}:${row.stateText}`).join('|')))return;
    // Kept row by row: a new one comes in, one whose state changed lights up once, the rest stay put.
    this.keyed(el.red,this.rows.enemy,rows,row=>`${row.kind}:${row.id}`,row=>this.h('button',{type:'button',class:'mx-row ax-enemy',role:'listitem',
        dataset:{kind:row.kind},title:row.kind==='aircraft'?`${row.name} 따라가기`:`${row.name}로 가기`,
        onclick:()=>row.kind==='aircraft'?this.layer?.follow(row.id):this.layer?.lookAt(row.kind,row.id)},
      this.h('span',{class:'ax-mark','aria-hidden':'true'}),this.h('span',{class:'mx-row__name',text:row.name}),this.h('span',{class:'mx-row__value'})),
    (node,row,fresh)=>{
      if(node.dataset.state!==row.state){if(!fresh)replay(node,'mx-flash');node.dataset.state=row.state;}
      const value=node.lastElementChild;if(value.textContent!==row.stateText)value.textContent=row.stateText;
    });
  }
  paintMetrics(){
    const rows=metricRows(this.status),el=this.el;
    el.metricSection.hidden=!rows.length;
    if(!this.changed('metrics',rows.map(row=>`${row.id}=${row.value}`).join('|')))return;
    this.keyed(el.metrics,this.rows.metric,rows,row=>row.id,row=>this.h('div',{class:'ax-metric',dataset:{metric:row.id}},
      this.h('dt',{text:row.label}),this.h('dd')),
    (node,row,fresh)=>{
      const value=node.lastElementChild;
      if(value.textContent===row.value)return;
      value.textContent=row.value;
      if(!fresh&&FLASH_METRICS.has(row.id))replay(node,'mx-flash');
    });
  }
  clearRows(){
    dropRows(...Object.values(this.rows));
    this.signatures.red=this.signatures.metrics=null;
  }
  // Kept row by row (mumt_rows.js): a new row comes in, the rest stay as they are.
  keyed(list,nodes,rows,key,make,fill){keyedRows(list,nodes,rows,{key,make,fill,seeded:this.seeded});}
  notify(text){
    const el=this.el,item=this.h('div',{class:'mx-notice mx-glass',text});
    el.notices.append(item);
    while(el.notices.childElementCount>NOTICES_MAX)el.notices.firstElementChild.remove();
    this.timers.set(()=>item.remove(),NOTICE_MS);
  }
  // The card for what the pointer is on.
  paintHover(hit,screen){
    const el=this.el,card=el.hover;
    this.hoverHit=hit;this.hoverScreen=screen;
    const lines=hit&&screen?hoverLines(this.status,hit,this.followed):null;
    if(!lines){card.hidden=true;this.root?.classList.remove('mx-root--pointing');return;}
    const [head,...rest]=lines;
    card.replaceChildren(this.h('div',{class:'mx-hover__head'},head[2]?this.h('span',{class:'mx-dot',style:`--mx-dot:${head[2]}`}):null,
        this.h('strong',{text:head[0]}),head[1]?this.h('span',{class:'mx-chip',text:head[1]}):null),
      ...rest.map((line,i)=>this.h('div',{class:i===rest.length-1?'mx-hover__hint':'mx-hover__line',text:line.join(' · ')})));
    card.hidden=false;this.root?.classList.add('mx-root--pointing');
    const width=this.el.map.clientWidth||0,height=this.el.map.clientHeight||0;
    card.style.left=`${Math.max(8,Math.min(screen.x+16,width-250))}px`;card.style.top=`${Math.max(8,Math.min(screen.y+18,height-150))}px`;
  }
  paintFollow(){
    const el=this.el,row=this.followed===null?null:aircraftRows(this.status).find(item=>String(item.id)===String(this.followed));
    el.follow.hidden=!row;
    if(row){
      const text=`${row.callsign} 따라가는 중`;
      if(el.followName.textContent!==text)el.followName.textContent=text;
      el.follow.querySelector('.mx-follow__dot')?.style.setProperty('--mx-dot',row.color);
    }
  }
  paintScenarios(){
    const chosen=this.status?.run?.scenarioID;
    const row=item=>this.h('button',{type:'button',class:'mx-source ax-scenario',role:'option','aria-selected':String(chosen===item.id),
      onclick:()=>void this.pick(item.id)},this.h('span',{class:'ax-scenario__title',text:item.title}),
      item.summary?this.h('span',{class:'ax-scenario__summary',text:item.summary}):null);
    const none=()=>this.h('div',{class:'mx-source__none',text:'수행할 수 있는 시나리오가 없습니다.'});
    this.el.pickerList.replaceChildren(...(this.scenarios.length?this.scenarios.map(row):[none()]));
    this.el.emptyList.replaceChildren(...(this.scenarios.length?this.scenarios.map(row):[none()]));
  }
  togglePicker(open=this.el.picker.hidden){
    this.el.picker.hidden=!open;this.el.scenarioButton.setAttribute('aria-expanded',String(open));
    if(open)void this.refreshScenarios();
  }
  // ---- changing the run
  // Every press is carried out, in order: one made while another is on its way (a scenario takes
  // a few seconds to read in) waits its turn instead of being lost. True when the server took it.
  control(action,value){
    const turn=this.pending.then(()=>this.send(action,value));
    this.pending=turn;
    return turn;
  }
  async send(action,value){
    this.sending++;this.root?.setAttribute('aria-busy','true');
    try{
      this.render(await this.request(`/api/mumt/air/${action}`,{method:'POST',body:JSON.stringify(value===undefined?{}:{value})}));
      this.setOffline(false);
      return true;
    }catch(error){if(!/HTTP 5|fetch/i.test(error.message))this.flash(error.message);else this.setOffline(true);return false;}
    finally{if(--this.sending===0)this.root?.removeAttribute('aria-busy');this.poll(true);}
  }
  flash(text){
    const el=this.el;el.offline.textContent=text;el.offline.hidden=false;
    this.timers.clear(this.flashTimer);this.flashTimer=this.timers.set(()=>{el.offline.textContent='서버 응답 없음';el.offline.hidden=!this.failed;},2600);
  }
  async pick(id){
    this.togglePicker(false);
    this.layer?.follow(null);
    this.fitted=null;
    this.setLoading(true);
    this.covering=true;this.cover.show(COVER_WORDS.scenario);
    const loaded=await this.control('load',id);
    this.setLoading(false);
    if(loaded)this.paintScenarios();
    const scene=this.scene;
    if(scene&&this.active)await this.reveal(scene);
    else{this.covering=false;await this.cover.lift(true);}
  }
  setLoading(loading){
    const el=this.el;
    this.loading=loading;
    this.root?.toggleAttribute('data-loading',loading);
    el.emptyTitle.textContent=loading?'불러오는 중…':'수행할 시나리오를 고르세요';
    el.scenarioName.textContent=loading?'불러오는 중…':this.status?.scenario?.title??'시나리오 선택';
  }
  async togglePlay(){await this.control(this.status?.run?.state==='running'?'pause':'play');}
  key(event){
    if(!this.active||this.host.hidden)return;
    if(event.key==='Escape'){
      if(this.tools?.isOpen){this.tools.open(false);event.stopPropagation();return;}
      if(!this.el.picker.hidden){this.togglePicker(false);event.stopPropagation();return;}
      if(this.followed!==null){this.layer?.follow(null);event.stopPropagation();return;}
    }
    const tag=event.target?.tagName;
    if(event.key===' '&&!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(tag)&&this.status?.run?.state&&this.status.run.state!=='empty'){
      event.preventDefault();void this.togglePlay();
    }
  }
}
