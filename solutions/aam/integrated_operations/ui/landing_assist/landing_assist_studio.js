// OperationalTwin · 착륙 보조 (ADR 20261123_uam_landing_assist).
//
// Three views of one landing assist, in the studio frame (DESIGN.md "바깥과 안"): the views stand
// beside the frame's title, what the display is showing (the approach and the model) at its end.
// The cabin display is the scene: the touch screen in the UAM cabin, as large as the page leaves
// it, with the reconstructed view of the deck round the vehicle, what was found on it and what was
// never seen, how fresh the sensors' data are, and the advice. Over the page float the perception
// at work (인식) and the approaches with their conditions (시나리오), shown when wanted
// (shell/scene_panels.js); the approach's playback stands under the display. Training flies varied
// approaches and teaches the cell and object models; verification flies every named approach with
// the models chosen and checks what the display said against what was there. Both are laid out on
// the page's ground.
import {StudioKit} from '../studio_kit.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {ADVICE_TONE,CURVE_EXTRA,CURVE_SERIES,STATUS,ageText,blendPose,classBars,clockText,confusionCells,decodeFrame,frameAt,historyByStage,lossCurve,
  paintGrid,pathData,percent,pipelineRows,sensorTone,stackParts,stackText} from './landing_frames.js';

const STYLE=new URL('./landing_assist.css',import.meta.url).href;
const TABS=[['cabin','객실 화면'],['train','학습'],['verify','검증']];
// A server's own words are shown; a script's (a network error's) go to the tooltip behind a short line.
const said=(error,otherwise)=>/[가-힣]/.test(String(error?.message??''))?error.message:otherwise;
// The device a model learned on, as people say it (torch's own names are cuda:0, cpu).
const deviceName=device=>/^cuda/i.test(String(device))?'GPU':/^cpu/i.test(String(device))?'CPU':String(device);
// A whole approach is about 14 MB of frames: all of it is fetched at once, so the scrubber can go anywhere.
const CHUNK=25,AHEAD_S=Infinity,JOB_POLL_MS=700;
const VIEWS=[['chase','뒤'],['top','위'],['side','옆'],['pad','패드']];
const LAYERS=[['points','점'],['unknown','사각지대'],['generated','생성 추정'],['evidence','AI 근거'],['sensors','센서 시야'],['path','경로']];
const CURVES=[['bev','BEV 합성곱'],['flow','생성 모델'],['cells','칸 MLP'],['objects','종류 MLP']];
const CLASS_ORDER=['person','vehicle','aircraft','debris','structure'];
const CELL_VARIANTS=[['rule','규칙'],['mlp','칸 MLP'],['bev','BEV 합성곱'],['ensemble','칸 MLP + BEV 평균'],['learned','학습 모델']];
const KIND_VARIANTS=[['rule','규칙'],['cluster','형상 MLP'],['vote','칸 투표 (BEV)'],['combined','형상 × 칸 투표'],['tracked','추적 뒤 (화면에 나오는 것)'],['learned','학습 모델']];
const SPEEDS=[[.5,'0.5×'],[1,'1×'],[2,'2×'],[4,'4×']];
const FAULTS=[['','없음'],['nose_down','전방 하향'],['belly','동체 하부'],['left','좌측'],['right','우측']];
const CLASS_TEXT={person:'작업자',vehicle:'지상 차량',aircraft:'주기 기체',debris:'낙하물',structure:'시설물'};
const STAGE_TEXT={start:'준비',data:'접근 비행으로 자료 모으는 중',cells:'칸 MLP 학습',objects:'종류 MLP 학습',bev:'BEV 합성곱 인식망 학습 (GPU)',flow:'생성 모델 학습 (GPU)',evaluate:'평가용 접근 비행으로 비교',verify:'시나리오 검증'};

// On a phone held upright the panels and the playback are one sheet along the foot of the page (shell/scene_panels.js
// sheet()): the display's place is marked while they are (data-sheet), with how much of it the sheet covers, from its
// foot up to the sheet's top, in a property of its own.
function watchSheet(window,panels,scene,name){
  const Observer=window?.ResizeObserver;if(!Observer||!panels?.root||!scene?.style)return null;
  const measure=()=>{
    const sheet=panels.sheet(),cover=sheet?Math.max(0,Math.round(scene.getBoundingClientRect().bottom-panels.root.getBoundingClientRect().top)):0;
    if(scene.dataset.sheet!==String(sheet))scene.dataset.sheet=String(sheet);
    scene.style.setProperty(name,`${cover}px`);
  };
  const watch=new Observer(measure);watch.observe(panels.root);watch.observe(scene);
  return watch;
}

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-landing-assist-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-landing-assist-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class LandingAssistStudio extends StudioKit{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadView=()=>import('/visualization/landing_reality_view.js'),now=()=>globalThis.performance.now()}={}){
    super();
    Object.assign(this,{document,window,host,fetch,style,loadView,now});
    this.view='cabin';this.active=false;this.catalog=null;this.assets=[];
    this.choice={scenario:'crew_on_pad',model:'rule',conditions:{},compare:false};
    this.episode=null;this.frames=[];this.fetching=null;this.generation=0;
    this.t=0;this.playing=false;this.speed=1;this.shownIndex=-1;this.last=null;this.raf=null;this.buffering=false;
    this.layers={points:true,unknown:true,generated:true,evidence:false,sensors:false,path:true};this.cameraView='chase';this.picked=null;
    this.job=null;this.jobTimer=null;this.verifyResult=null;this.trainCard=null;this.restart=null;
    this.loop=time=>this.step(time);
  }
  async start(){
    await this.style(this.document);
    this.build();
    this.activate();
    await this.loadCatalog();
    return this;
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;this.last=null;
    this.raf=this.window.requestAnimationFrame(this.loop);
    this.reality?.resize();
    this.paintCredits();
  }
  deactivate(){
    this.active=false;this.playing=false;this.paintTransport();
    if(this.raf!==null)this.window.cancelAnimationFrame(this.raf);this.raf=null;
    this.paintCredits();
  }
  destroy(){
    this.deactivate();this.generation++;
    if(this.jobTimer)this.window.clearTimeout(this.jobTimer);
    // An approach chosen a moment before the page went has no page left to open on.
    if(this.restart)this.window.clearTimeout(this.restart);this.restart=null;
    this.document.removeEventListener?.('fullscreenchange',this.onFullscreen);
    this.chartWatch?.disconnect();this.chartWatch=null;this.sheetWatch?.disconnect();this.sheetWatch=null;
    this.reality?.destroy();this.reality=null;this.listNode=this.listHome=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];
    this.root?.remove();this.root=null;
  }
  // The deck imagery's credits are in the frame's 출처 while the display's map is in sight, never on the display
  // (shell/scene_credits.js). The display draws no Cesium ion content: the imagery is Esri's, the ground a plain ellipsoid.
  // Two parts are handed: the box Cesium writes its on-screen credits into, and the list it keeps of the providers it
  // does not show on screen (the imagery's own words, "Source: Esri, …"), which otherwise waits behind a link in the map.
  // In the browser's full screen the sidebar and its 출처 are out of sight, so meanwhile both keep to the display's
  // corner, small; leaving it, the list goes back to its place in the map and both go back to the 출처.
  paintCredits(){
    const screen=this.screen,full=Boolean(screen)&&this.document.fullscreenElement===screen,list=this.providerList();
    if(full){
      if(!this.creditsOnScreen){screen.append(this.creditBox);this.creditsOnScreen=true;}
      // The map may be made after the full screen began: its list joins the corner once there is one.
      if(list&&!this.listOnScreen){this.creditBox.append(list);this.listOnScreen=true;}
      hideCredits(this.document,'landing_assist');return;
    }
    if(this.creditsOnScreen){this.creditBox.remove();this.creditsOnScreen=false;}
    if(this.listOnScreen){this.listHome?.append(list);this.listOnScreen=false;}
    if(this.active&&this.view==='cabin'&&this.reality)showCredits(this.document,'landing_assist',{nodes:[this.creditBox,list].filter(Boolean)});
    else hideCredits(this.document,'landing_assist');
  }
  // Cesium's list of the providers it credits off screen, in the display's map; found once the map is made.
  providerList(){
    if(!this.listNode&&this.reality){
      const list=this.screen?.querySelector?.('.cesium-credit-lightbox-overlay ul')??null;
      if(list){this.listNode=list;this.listHome=list.parentNode;}
    }
    return this.listNode??null;
  }
  // The full screen button says which way it goes.
  paintFull(){
    const button=this.fullButton,full=Boolean(this.screen)&&this.document.fullscreenElement===this.screen;
    if(!button)return;
    const label=full?'화면 가득 보기 끝내기':'화면 가득 보기';
    if(button.title!==label){button.title=label;button.setAttribute('aria-label',label);}
  }
  async call(path,{method='GET',body}={}){
    const response=await this.fetch(path,{method,cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},
      ...(body?{body:JSON.stringify(body)}:{})});
    let value=null;
    try{value=await response.json();}catch{/* no body */}
    if(!response.ok){const error=new Error(value?.message??'요청 처리 실패');error.status=response.status;throw error;}
    return value;
  }
  part(name){return this.root.querySelector(`[data-part="${name}"]`);}

  // ---- the page
  // The cabin display fills the page (DESIGN.md "바깥과 안"). The three views stand beside the frame's title; the
  // panels' buttons and what the display is showing at its end. Without the frame (a test's bare host) the same parts
  // stand in a bar of the page's own.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'la-root',role:'region','aria-label':'착륙 보조',dataset:{view:this.view}});
    this.tabs=h('div',{class:'adt-seg la-tabs',role:'tablist','aria-label':'착륙 보조 보기'},...TABS.map(([id,label],index)=>
      h('button',{type:'button',role:'tab',text:label,'aria-selected':String(id===this.view),tabIndex:id===this.view?0:-1,dataset:{tab:id},
        onclick:()=>this.showView(id),onkeydown:event=>this.tabKey(event,index)})));
    // What the display is showing, the approach and the model: a quiet chip, without a status dot.
    this.showing=h('span',{class:'adt-chip adt-chip--fit la-showing',hidden:true},this.showingText=h('span'));
    const end=h('div',{class:'la-bar__end'});
    this.cabinView=this.buildCabin();
    this.root.append(...(frame?[]:[h('div',{class:'la-bar'},this.tabs,h('span',{class:'la-bar__spacer'}),end)]),
      h('div',{class:'la-body'},this.cabinView,this.buildTrain(),this.buildVerify()));
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(this.tabs);}
    const tools=frame?frame.tools:end;
    // 인식 and 시나리오 float at the display's right, open at first; the playback stands under the display, always.
    const P=this.panels=new ScenePanels({document:this.document,host:this.cabinView,toggles:tools,page:'landing_assist'});
    P.group.className+=' la-panel-toggles';
    P.add({id:'ai',title:'인식',icon:'eye',dock:'right',open:true,body:this.buildAi()});
    P.add({id:'scenarios',title:'시나리오',icon:'list',dock:'right',open:true,body:this.buildScenarios(),flush:true});
    P.docks.bottom.append(this.transport);
    // On a phone held upright the display stands in what the sheet leaves above it (--la-sheet).
    this.sheetWatch=watchSheet(this.window,P,this.cabinView,'--la-sheet');
    this.divider=h('span',{class:'adt-bar-divider','aria-hidden':'true'});
    tools.append(this.divider,this.showing);
    this.frameNodes=frame?[this.tabs,this.divider,this.showing]:[];
    this.paintFrame();this.paintStops();
    this.onFullscreen=()=>{this.paintCredits();this.paintFull();};
    this.document.addEventListener?.('fullscreenchange',this.onFullscreen);
    // Space plays and pauses, the arrows step, unless the key belongs to what has the focus (a field, a button, a link).
    this.root.addEventListener?.('keydown',event=>{
      if(this.view!=='cabin'||event.target.closest('input,select,textarea,button,a'))return;
      if(event.key===' '){event.preventDefault();this.togglePlay();}
      else if(event.key==='ArrowRight')this.seek(this.t+2);else if(event.key==='ArrowLeft')this.seek(this.t-2);
    });
  }
  // The views are one tab stop; the arrows move between them, as in every tab list.
  tabKey(event,index){
    const step={ArrowRight:1,ArrowLeft:-1}[event.key];if(!step)return;
    event.preventDefault?.();
    const next=(index+step+TABS.length)%TABS.length;
    this.showView(TABS[next][0]);this.tabs.children[next].focus?.();
  }
  showView(id){
    this.view=id;this.root.dataset.view=id;
    for(const tab of this.tabs.children){tab.setAttribute('aria-selected',String(tab.dataset.tab===id));tab.tabIndex=tab.dataset.tab===id?0:-1;}
    this.paintFrame();this.paintCredits();
    if(id==='cabin')this.window.requestAnimationFrame(()=>this.reality?.resize());
    if(id!=='cabin'&&this.playing){this.playing=false;this.paintTransport();}
    if(id==='train'){void this.readTrainer();this.paintModels();}
  }
  // The panels' buttons and the chip belong to the display: they stand in the bar only beside it.
  paintFrame(){
    const away=this.view!=='cabin';
    if(this.panels)this.panels.group.hidden=away;
    this.divider.hidden=away;this.showing.hidden=away||!this.showingText.textContent;
  }

  // ---- cabin display
  buildCabin(){
    const h=this.h.bind(this);
    const screen=h('div',{class:'cd-screen',dataset:{part:'screen'}},
      h('div',{class:'cd-map',dataset:{part:'map'}}),
      h('div',{class:'cd-tags',dataset:{part:'tags'}}),
      h('div',{class:'cd-top'},
        h('div',{class:'cd-status',dataset:{part:'status',tone:'caution'}},h('span',{class:'cd-status__dot'}),
          h('span',{class:'cd-status__text'},h('strong',{dataset:{part:'status-title'},text:'대기'}),h('span',{dataset:{part:'status-sub'}}))),
        h('div',{class:'cd-alerts',dataset:{part:'alerts'},role:'status','aria-live':'polite'}),
        h('div',{class:'cd-sensors',dataset:{part:'sensors'}})),
      h('div',{class:'cd-height',dataset:{part:'height'}},
        h('span',{class:'cd-height__label',text:'패드 위'}),h('strong',{dataset:{part:'height-value'},text:'—'}),
        h('span',{class:'cd-height__rate',dataset:{part:'height-rate'}}),
        h('span',{class:'cd-height__decision',dataset:{part:'height-decision'}})),
      h('div',{class:'cd-bottom'},
        h('div',{class:'cd-views',role:'group','aria-label':'시점'},...VIEWS.map(([id,label])=>h('button',{type:'button',dataset:{camera:id},
          'aria-pressed':String(id===this.cameraView),onclick:()=>this.setCamera(id),text:label}))),
        h('div',{class:'cd-advice',dataset:{part:'advice',tone:'info'}},
          h('strong',{dataset:{part:'advice-title'},text:'—'}),h('span',{dataset:{part:'advice-drift'}}),h('span',{dataset:{part:'advice-near'}})),
        h('div',{class:'cd-layers'},
          h('div',{class:'cd-layers__menu',dataset:{part:'layer-menu'},hidden:true,role:'group','aria-label':'표시할 것'},...LAYERS.map(([id,label])=>
            h('button',{type:'button',dataset:{layer:id},'aria-pressed':String(this.layers[id]),onclick:()=>this.toggleLayer(id),text:label}))),
          h('button',{type:'button',class:'cd-layers__toggle',dataset:{part:'layer-toggle'},'aria-expanded':'false','aria-label':'표시할 것',title:'표시할 것',
            onclick:()=>this.toggleLayerMenu()},this.icon('layers',20),h('span',{text:'표시'})))),
      h('div',{class:'cd-legend'},
        h('span',{class:'cd-key cd-key--fresh',text:'방금 봄'}),h('span',{class:'cd-key cd-key--remembered',text:'이전에 봄'}),
        h('span',{class:'cd-key cd-key--unknown',text:'확인 안 됨'}),h('span',{class:'cd-key cd-key--obstacle',text:'장애물'}),
        h('span',{class:'cd-key cd-key--generated',text:'생성 추정'})),
      h('button',{type:'button',class:'cd-full',dataset:{part:'full',ownScreen:''},title:'화면 가득 보기','aria-label':'화면 가득 보기',onclick:()=>this.toggleFullScreen()},this.icon('fit',22)),
      h('div',{class:'cd-popover',dataset:{part:'popover'},hidden:true}),
      h('div',{class:'cd-wait',dataset:{part:'wait'},hidden:true,role:'status'},h('span',{dataset:{part:'wait-text'},text:'장면 만드는 중'}),h('span',{class:'cd-wait__bar','aria-hidden':'true'})));
    this.screen=screen;this.fullButton=screen.querySelector('.cd-full');
    // Cesium writes the deck imagery's credits here. The box is shown in the frame's 출처, never on the display
    // (only in the browser's full screen, where the 출처 is out of sight, does it keep to the display's corner).
    this.creditBox=h('div',{class:'la-credit'});
    const speed=this.seg(SPEEDS.map(([v,l])=>[String(v),l]),'1',id=>{this.speed=Number(id);this.paintSpeed();},'재생 속도');
    speed.dataset.part='speed';
    // A ladder of speeds: each step has its own note, higher as it is faster (shell/sound/press_cues.js).
    for(const step of speed.children)step.setAttribute('data-sound','ui.step');
    // The approach's playback: a floating bar of its own under the display, never put away.
    this.transport=h('div',{class:'adt-float la-transport',role:'group','aria-label':'재생'},
      // Its press is silent: play and pause are heard from togglePlay, which the space bar reaches too.
      h('button',{type:'button',class:'adt-btn adt-btn--primary adt-icon-btn la-play',dataset:{part:'play'},'aria-label':'재생',title:'재생','data-sound':'none',onclick:()=>this.togglePlay()},this.icon('start',18)),
      h('span',{class:'la-time',dataset:{part:'time'},text:'0:00'}),
      h('div',{class:'la-scrub'},h('div',{class:'la-scrub__ready',dataset:{part:'ready'}}),h('div',{class:'la-scrub__marks',dataset:{part:'marks'}}),
        h('input',{type:'range',min:'0',max:'1',step:'0.01',value:'0',dataset:{part:'scrub'},'aria-label':'시각',oninput:event=>this.seek(Number(event.target.value))})),
      h('span',{class:'la-time la-time--end',dataset:{part:'duration'},text:'0:00'}),speed);
    // The touch screen stands in the middle of what the panels leave free, as large as fits, at its own proportions.
    return h('div',{class:'la-view la-cabin',dataset:{view:'cabin'}},h('div',{class:'la-device'},screen));
  }
  // 인식: the perception model, how it is made up, and what each of its stages made of the frame on the display.
  buildAi(){
    const h=this.h.bind(this);
    return h('div',{class:'la-ai'},
      h('div',{class:'la-models',dataset:{part:'model-pick'}}),
      h('div',{class:'la-stack',dataset:{part:'ai-stack'}}),
      h('ol',{class:'la-pipe',dataset:{part:'pipe'},'aria-label':'이 프레임의 처리 과정'}),
      h('label',{class:'adt-check la-truth'},h('input',{type:'checkbox',dataset:{part:'compare'},onchange:event=>{this.choice.compare=event.target.checked;this.applyLayers();}}),
        h('span',{text:'실제와 비교'})));
  }
  // 시나리오: the approach's conditions over the list of named approaches; the list scrolls, the conditions stay.
  buildScenarios(){
    const h=this.h.bind(this);
    return h('div',{class:'la-scenario-panel'},h('div',{class:'la-conditions',role:'group','aria-label':'조건',dataset:{part:'conditions'}}),
      h('div',{class:'la-scenarios',dataset:{part:'scenarios'}}));
  }
  async loadCatalog(){
    try{
      const [catalog,assets]=await Promise.all([this.call('/api/landing-assist/catalog'),this.call('/api/visual-assets').catch(()=>({assets:[]}))]);
      this.catalog=catalog;this.assets=assets.assets??[];
    }catch(error){
      this.part('status-title').textContent='불러오기 실패';this.part('status-sub').textContent='';this.part('status').title=String(error?.message??'');return;
    }
    // The newest learned model is what the display shows when there is one; the rule is the fallback and the baseline.
    const learned=(this.catalog.models??[]).find(item=>item.id!=='rule');
    if(learned)this.choice.model=learned.id;
    this.paintScenarios();this.paintConditions();this.paintModelPick();this.paintModels();this.paintVerifyModels();
    await this.openView();
    await this.openEpisode();
  }
  async openView(){
    const C=this.window.Cesium;
    if(!C){this.setWait('지도 엔진 미준비','Cesium 없음');return;}
    const {LandingRealityView}=await this.loadView();
    this.reality=new LandingRealityView(C,this.part('map'),{site:this.catalog.site,sensors:this.catalog.sensors,assets:this.assets,
      tagLayer:this.part('tags'),creditContainer:this.creditBox,onPick:item=>this.pick(item),sample:()=>this.sample()}).start();
    this.applyLayers();this.paintCredits();
  }
  paintScenarios(){
    const list=this.part('scenarios');list.replaceChildren();
    for(const item of this.catalog.scenarios){
      list.append(this.h('button',{type:'button',class:'la-scenario','aria-pressed':String(item.id===this.choice.scenario),title:item.line,
        onclick:()=>{this.choice.scenario=item.id;this.choice.conditions={};this.paintScenarios();this.paintConditions();this.queueEpisode();}},
        this.h('strong',{text:item.label}),this.h('span',{text:item.line})));
    }
    this.panels?.setMeta('scenarios',`${this.catalog.scenarios.length}개`);
  }
  scenarioConditions(){
    const base=this.catalog.scenarios.find(item=>item.id===this.choice.scenario)?.conditions??{};
    return {...base,...this.choice.conditions};
  }
  paintConditions(){
    const box=this.part('conditions');box.replaceChildren();
    const c=this.scenarioConditions();
    // Two to a row; a name cut short for the row keeps its whole name as its tooltip.
    const toggle=(key,label,on,value,whole)=>this.h('label',{class:'adt-check',title:whole},
      this.h('input',{type:'checkbox',checked:Boolean(on),onchange:event=>{this.choice.conditions[key]=event.target.checked?value:(key==='link_lost'?false:0);this.queueEpisode();}}),
      this.h('span',{text:label}));
    box.append(toggle('fog','안개',c.fog>0,.8),toggle('rain','비',c.rain>0,.6),toggle('dust','하강풍 먼지',c.dust>=.6,1,'강한 하강풍 먼지'),
      toggle('latency_s','처리 지연 0.6초',c.latency_s>0,.6),toggle('link_lost','링크 끊김',c.link_lost,true,'버티포트 링크 끊김'));
    const fault=(c.faults??[])[0]??'';
    const select=this.dropdown(FAULTS.map(([id,label])=>({id,label})),fault,id=>{this.choice.conditions.faults=id?[id]:[];this.queueEpisode();},'센서 고장');
    select.className='adt-select adt-select--s';
    box.append(this.h('label',{class:'la-fault'},this.h('span',{text:'센서 고장'}),select));
  }
  paintModelPick(){
    const box=this.part('model-pick');if(!box)return;box.replaceChildren();
    const models=[{id:'rule',label:'규칙'},...(this.catalog?.models??[]).filter(item=>item.id!=='rule')];
    if(!models.some(item=>item.id===this.choice.model))this.choice.model='rule';
    const select=this.dropdown(models.map(item=>({id:item.id,label:item.label})),this.choice.model,id=>{this.choice.model=id;this.queueEpisode();},'인식 모델');
    select.className='adt-select adt-select--s la-model-select';
    box.append(select);
  }
  // How the model on the display is made up, a chip a part. The server's whole description is the tooltip.
  paintStack(model){
    const box=this.part('ai-stack');if(!box)return;
    box.title=stackText(model);
    box.replaceChildren(...stackParts(model).map(part=>this.h('span',{class:'la-stack__part'},
      this.h('span',{class:'la-stack__key',text:part.label}),this.h('span',{text:part.value}))));
  }
  queueEpisode(){
    if(this.restart)this.window.clearTimeout(this.restart);
    this.restart=this.window.setTimeout(()=>{this.restart=null;void this.openEpisode();},250);
  }
  async openEpisode({seek=0,play=true}={}){
    const generation=++this.generation;
    this.playing=false;this.frames=[];this.shownIndex=-1;this.t=0;this.picked=null;this.paintPopover();
    this.reality?.clearObjects();
    this.setWait('장면 만드는 중');
    try{
      const info=await this.call('/api/landing-assist/episodes',{method:'POST',body:{scenario:this.choice.scenario,model:this.choice.model,conditions:this.choice.conditions}});
      if(generation!==this.generation)return;
      this.episode=info;this.reality?.setEpisode(info);
      this.part('duration').textContent=clockText(info.duration_s);
      const scrub=this.part('scrub');scrub.max=String(info.duration_s);scrub.value='0';
      this.paintMarks();
      this.showingText.textContent=`${info.scenario.label}, ${info.model.label}`;this.showing.title=`접근 ${info.scenario.label}, 인식 ${info.model.label}`;
      this.paintFrame();this.paintStack(info.model);
      this.t=Math.min(Math.max(seek,0),info.duration_s);this.wantPlay=play;
      void this.fetchMore(generation);
    }catch(error){if(generation===this.generation)this.setWait(said(error,'장면 만들기 실패'),error?.message);}
  }
  // One fetching loop per approach: choosing another approach lets the old loop run out on its own.
  async fetchMore(generation){
    if(!this.episode||this.fetching===generation)return;
    this.fetching=generation;
    try{
      while(generation===this.generation){
        const need=Math.min(this.episode.total,Math.ceil((this.t+AHEAD_S)*this.episode.rate_hz)+CHUNK);
        if(this.frames.length>=need&&this.frames.length<this.episode.total){await new Promise(r=>this.window.setTimeout(r,250));continue;}
        if(this.frames.length>=this.episode.total)break;
        const chunk=await this.call(`/api/landing-assist/episodes/${this.episode.id}/frames?start=${this.frames.length}&count=${CHUNK}`);
        if(generation!==this.generation)return;
        if(chunk.error){this.setWait('장면 만들기 실패',String(chunk.error));break;}
        const decoded=await Promise.all(chunk.frames.map(decodeFrame));
        if(generation!==this.generation)return;
        this.frames.push(...decoded);
        this.paintReady();
        if(this.wantPlay&&this.frames.length>=Math.min(this.episode.total,15)){this.wantPlay=false;this.playing=true;this.paintTransport();}
        if(!decoded.length)await new Promise(r=>this.window.setTimeout(r,200));
      }
    }catch(error){if(generation===this.generation)this.setWait(error?.status===404?'장면 만료':said(error,'장면 받기 실패'),error?.message);}
    finally{if(this.fetching===generation)this.fetching=null;}
  }
  // What the display is waiting for, one short line; why, in the server's words, is its tooltip. Written only when changed.
  setWait(text,detail=''){
    const wait=this.part('wait');if(!wait)return;
    if(wait.hidden!==!text)wait.hidden=!text;
    if(!text)return;
    const line=this.part('wait-text');if(line.textContent!==text)line.textContent=text;
    const why=String(detail??'');if((wait.getAttribute('title')??'')!==why)wait.setAttribute('title',why);
  }

  // ---- playback
  step(time){
    if(!this.active)return;
    this.raf=this.window.requestAnimationFrame(this.loop);
    const dt=this.last===null?0:Math.min((time-this.last)/1000,.1);this.last=time;
    if(!this.episode||!this.frames.length){return;}
    const rate=this.episode.rate_hz;
    if(this.playing){
      const next=this.t+dt*this.speed;
      const available=(this.frames.length-1)/rate;
      if(next>available&&this.frames.length<this.episode.total){this.buffering=true;this.t=available;}
      else{this.buffering=false;this.t=Math.min(next,this.episode.duration_s);}
      if(this.t>=this.episode.duration_s-1e-3&&this.frames.length>=this.episode.total){this.playing=false;this.paintTransport();}
    }
    this.setWait(this.buffering&&this.playing?'장면 만드는 중':(this.frames.length?'':'장면 만드는 중'));
    const {index}=frameAt(this.t,rate,this.frames.length);
    if(index!==this.shownIndex){this.shownIndex=index;this.showFrame(this.frames[index]);}
    this.paintClock();
  }
  sample(){
    if(!this.episode||!this.frames.length)return null;
    const {index,blend}=frameAt(this.t,this.episode.rate_hz,this.frames.length);
    const a=this.frames[index],b=this.frames[index+1];
    return {pose:blendPose(a.pose,b?.pose,b?blend:0),frame:a};
  }
  togglePlay(){
    if(!this.episode)return;
    if(!this.playing&&this.t>=this.episode.duration_s-.05)this.t=0;
    this.playing=!this.playing;this.paintTransport();
    // One switch, from the button or the space bar, heard as what it became. An approach that starts by
    // itself when its frames arrive, or stops at its end, is not heard.
    soundCue(this.playing?'ui.on':'ui.off',{},this.document);
  }
  seek(t){
    if(!this.episode)return;
    this.t=Math.min(Math.max(t,0),this.episode.duration_s);
    void this.fetchMore(this.generation);
  }
  paintTransport(){
    const play=this.part('play');if(!play)return;
    const label=this.playing?'멈춤':'재생';
    play.replaceChildren(this.icon(this.playing?'pause':'start',18));play.setAttribute('aria-label',label);play.title=label;
  }
  paintSpeed(){for(const b of this.part('speed').querySelectorAll('button'))b.setAttribute('aria-pressed',String(Number(b.textContent.replace('×',''))===this.speed));}
  paintClock(){
    const time=this.part('time');const text=clockText(this.t);if(time.textContent!==text)time.textContent=text;
    const scrub=this.part('scrub');if(this.document.activeElement!==scrub)scrub.value=String(this.t);
  }
  paintReady(){
    if(!this.episode)return;
    this.part('ready').style.width=`${(this.frames.length/this.episode.total*100).toFixed(1)}%`;
  }
  paintMarks(){
    const marks=this.part('marks');marks.replaceChildren();
    const {times,duration_s:duration}=this.episode;
    for(const [key,label] of [['decision_s','결심'],['touchdown_s','착지']]){
      // A mark near an end keeps its name inside the bar.
      const share=times[key]/duration;
      const mark=this.h('span',{class:'la-mark',title:label,dataset:share>.9?{edge:'end'}:share<.1?{edge:'start'}:{}},this.h('span',{class:'la-mark__label',text:label}));
      mark.style.left=`${(share*100).toFixed(2)}%`;marks.append(mark);
    }
  }

  // ---- one frame on the cabin display
  showFrame(frame){
    if(!frame)return;
    const layers=this.layers;
    this.reality?.show(frame,{layers:{...layers,truth:this.choice.compare},
      paint:ctx=>paintGrid(ctx,frame,{showUnknown:layers.unknown,showEvidence:layers.evidence,showGenerated:layers.generated})});
    this.paintPipeline(frame);
    const g=frame.guidance,status=STATUS[g.status]??STATUS.unconfirmed;
    const box=this.part('status');box.dataset.tone=status.tone;
    this.text('status-title',g.status_text);
    const ages=frame.sensors.filter(item=>item.age_s!==null&&item.age_s!==undefined).map(item=>item.age_s);
    const freshest=ages.length?Math.min(...ages):null;
    this.text('status-sub',`패드 관측 ${percent(g.coverage)}, ${ageText(freshest)}`);
    this.text('height-value',`${Math.max(g.height_m,0).toFixed(g.height_m<10?1:0)} m`);
    const rate=-frame.pose.vz;
    this.text('height-rate',rate>.15?`↓ ${rate.toFixed(1)} m/s`:rate<-.15?`↑ ${(-rate).toFixed(1)} m/s`:'정지');
    this.text('height-decision',`결심 ${g.decision_height_m.toFixed(0)} m`);
    this.part('height').dataset.below=String(g.height_m<g.decision_height_m-.5);
    const advice=this.part('advice');advice.dataset.tone=ADVICE_TONE[g.advice]??'info';
    this.text('advice-title',g.advice_text);
    this.text('advice-drift',g.phase==='approach'||g.phase==='reposition'?`패드까지 ${Math.hypot(frame.pose.x,frame.pose.y).toFixed(0)} m`:g.drift_text);
    this.text('advice-near',g.clearance?`가장 가까운 물체 ${g.clearance.distance_m.toFixed(1)} m`:'주변 물체 없음');
    this.paintSensors(frame);this.paintAlerts(frame);
    if(this.picked){const again=frame.objects.find(item=>item.track===this.picked.track);this.picked=again??null;this.paintPopover();}
  }
  text(part,value){const node=this.part(part);if(node&&node.textContent!==value)node.textContent=value;}
  paintPipeline(frame){
    const list=this.part('pipe'),rows=pipelineRows(frame,this.episode?.model);
    if(list.childElementCount!==rows.length)list.replaceChildren(...rows.map(row=>this.h('li',{dataset:{stage:row.id}},
      this.h('span',{class:'la-pipe__label',text:row.label}),this.h('span',{class:'la-pipe__value'}),this.h('span',{class:'la-pipe__time'}))));
    rows.forEach((row,k)=>{
      const item=list.children[k],value=item.children[1],time=item.children[2];
      if(value.textContent!==row.value)value.textContent=row.value;
      if(time.textContent!==row.time)time.textContent=row.time;
    });
  }
  paintSensors(frame){
    const box=this.part('sensors');
    if(box.childElementCount!==frame.sensors.length){
      box.replaceChildren(...frame.sensors.map(item=>this.h('span',{class:'cd-sensor',dataset:{sensor:item.id}},this.h('i'),this.h('span',{text:item.label}))));
    }
    for(const item of frame.sensors){
      const chip=box.querySelector(`[data-sensor="${item.id}"]`);if(!chip)continue;
      chip.dataset.tone=sensorTone(item);
      chip.title=`${item.label}, ${item.status==='fault'?'고장':item.status==='link_lost'?'링크 끊김':ageText(item.age_s)}, 반환 ${item.returns}`;
    }
  }
  paintAlerts(frame){
    const box=this.part('alerts');
    // What an approach opens with, or is taken back to (played again, scrubbed back), is where it starts, not news.
    const opening=this.alertEpisode!==this.episode||frame.index<this.alertIndex;
    this.alertEpisode=this.episode;this.alertIndex=frame.index;
    const key=frame.alerts.map(item=>item.level+item.text).join('|');
    if(box.dataset.key===key)return;
    box.dataset.key=key;
    box.replaceChildren(...frame.alerts.slice(0,3).map(item=>this.h('div',{class:'cd-alert',dataset:{level:item.level},text:item.text})));
    // A caution or a warning that joins the display while the approach plays is heard (sound plan 10.9; the
    // player lets one be heard in four seconds). The same alert counting on (a percentage, an age) is not a
    // new one, a note of how old the data is is not a caution, and scrubbing is as silent as every slider.
    const raised=new Set(frame.alerts.slice(0,3).filter(item=>item.level!=='advisory').map(item=>item.level+String(item.text).replace(/[\d.]+/g,'')));
    if(!opening&&this.playing&&[...raised].some(name=>!this.raised?.has(name)))soundCue('ntf.caution',{},this.document);
    this.raised=raised;
  }
  // The cabin's own screen fills the display: the same page on the touch screen in the cabin.
  toggleFullScreen(){
    const screen=this.part('screen'),doc=this.document;
    // Only the display's own full screen is left: a page that fills the screen itself (the sidebar's 전체 화면 in a
    // phone's browser, shell/full_screen.js) keeps it, under the display and after it.
    if(doc.fullscreenElement===screen){void doc.exitFullscreen();return;}
    void screen.requestFullscreen?.().catch(()=>{});
  }
  setCamera(id){
    this.cameraView=id;this.reality?.setView(id);
    for(const b of this.root.querySelectorAll('[data-camera]'))b.setAttribute('aria-pressed',String(b.dataset.camera===id));
  }
  // Six things to show are too many for a row of the cabin screen: one button opens the list.
  toggleLayerMenu(open){
    const menu=this.part('layer-menu'),toggle=this.part('layer-toggle');
    const show=open??menu.hidden;
    menu.hidden=!show;toggle.setAttribute('aria-expanded',String(show));
    // The list and an object's card share the same corner: one at a time.
    if(show&&this.picked){this.picked=null;this.paintPopover();}
  }
  toggleLayer(id){
    this.layers[id]=!this.layers[id];
    for(const b of this.root.querySelectorAll('[data-layer]'))b.setAttribute('aria-pressed',String(this.layers[b.dataset.layer]));
    this.applyLayers();
  }
  applyLayers(){
    if(!this.reality)return;
    this.reality.layers={...this.reality.layers,...this.layers,truth:this.choice.compare};
    const frame=this.frames[this.shownIndex];if(frame)this.showFrame(frame);
  }
  pick(item){this.picked=item;if(item)this.toggleLayerMenu(false);this.paintPopover();}
  paintPopover(){
    const box=this.part('popover');if(!box)return;
    const item=this.picked;
    if(!item){box.hidden=true;return;}
    box.hidden=false;
    const rows=[['크기',`${item.length_m.toFixed(1)} × ${item.width_m.toFixed(1)} m, 높이 ${item.height_m.toFixed(1)} m`],
      ['패드 중심에서',`${item.distance_m.toFixed(1)} m${item.on_tlof?', 착지 구역 안':item.on_fato?', 접근 구역 안':''}`],
      ['움직임',item.speed_mps>0?`${item.speed_mps.toFixed(1)} m/s`:'정지'],
      ['신뢰도',percent(item.confidence)],
      ['관측',item.remembered>.5?'이전에 본 것(지금은 안 보임)':'지금 보는 중']];
    const bars=classBars(item.scores,CLASS_ORDER.map(id=>CLASS_TEXT[id])).slice(0,3);
    box.replaceChildren(this.h('div',{class:'cd-popover__head'},this.h('strong',{text:item.label}),
      this.h('button',{type:'button',class:'cd-popover__close','aria-label':'닫기',onclick:()=>this.pick(null)},this.icon('close',16))),
      this.h('dl',{},...rows.flatMap(([k,v])=>[this.h('dt',{text:k}),this.h('dd',{text:v})])),
      bars.length?this.h('div',{class:'cd-bars','aria-label':'종류별 가능성'},...bars.map(row=>{
        const fill=this.h('i');fill.style.width=`${(row.value*100).toFixed(0)}%`;
        return this.h('div',{class:'cd-bar'},this.h('span',{text:row.label}),this.h('span',{class:'cd-bar__track'},fill),this.h('span',{text:percent(row.value)}));})):null);
  }

  // ---- training: laid out on the page's ground (DESIGN.md "바깥과 안"): the settings, what the training gives, the models kept.
  buildTrain(){
    const h=this.h.bind(this);
    this.trainForm={episodes:96,epochs:20,seed:1,deep:true};this.curveStage='bev';this.curves=historyByStage(null);
    const number=(value,options)=>{const input=this.numberInput(value,options);input.className='adt-input adt-input--s la-number';return input;};
    const settings=h('section',{class:'la-section la-train__settings'},h('h3',{text:'학습 설정'}),
      h('label',{class:'la-field'},h('span',{text:'접근 비행'}),number(96,{min:4,max:400,label:'접근 비행 횟수',onChange:v=>{this.trainForm.episodes=v;}}),h('span',{class:'la-unit',text:'회'})),
      h('label',{class:'la-field'},h('span',{text:'반복'}),number(20,{min:4,max:60,label:'반복 횟수',onChange:v=>{this.trainForm.epochs=v;}}),h('span',{class:'la-unit',text:'회'})),
      h('label',{class:'la-field'},h('span',{text:'시드'}),number(1,{min:1,max:9999,label:'시드',onChange:v=>{this.trainForm.seed=v;}})),
      h('label',{class:'adt-check'},h('input',{type:'checkbox',checked:true,dataset:{part:'deep'},onchange:event=>{this.trainForm.deep=event.target.checked;}}),
        h('span',{text:'합성곱과 생성 모델 포함'})),
      h('p',{class:'la-note',dataset:{part:'trainer-note'}}),
      h('div',{class:'la-actions'},this.button('학습 시작',{icon:'start',primary:true,onclick:()=>this.startTraining()}),
        this.trainStop=this.button('멈춤',{icon:'pause',onclick:()=>this.stopJob()})),
      h('div',{class:'la-progress',dataset:{part:'train-progress'},hidden:true},h('span',{dataset:{part:'train-stage'}}),
        h('div',{class:'la-progress__bar'},h('i',{dataset:{part:'train-bar'}})),h('span',{class:'la-progress__time',dataset:{part:'train-time'}})));
    const tabs=this.seg(CURVES,this.curveStage,id=>{this.curveStage=id;this.paintCurveTabs();this.paintChart();},'손실 곡선');
    tabs.dataset.part='curve-tabs';
    const chartBody=h('div',{class:'la-chart__body',dataset:{part:'chart'}},h('p',{class:'la-empty',text:'학습 기록 없음'}));
    const chart=h('section',{class:'la-section la-chart'},h('div',{class:'la-section__head'},h('h3',{text:'학습 손실'}),tabs),chartBody);
    // The chart is drawn at the width it has, so its figures keep the frame's sizes; a new width draws it again.
    const Watch=this.window?.ResizeObserver;
    if(Watch){
      let drawn=0;
      this.chartWatch=new Watch(entries=>{
        const width=Math.round(entries[0]?.contentRect?.width??0);
        if(width&&Math.abs(width-drawn)>8){drawn=width;if(this.view==='train')this.paintChart();}
      });
      this.chartWatch.observe(chartBody);
    }
    const result=h('section',{class:'la-section'},h('h3',{text:'평가 비교',title:'평가용 접근 비행에서의 비교'}),
      h('div',{class:'la-compare',dataset:{part:'train-compare'}},h('p',{class:'la-empty',text:'학습한 모델 없음'})));
    const structure=h('section',{class:'la-section'},h('h3',{text:'모델 구성'}),
      h('div',{class:'la-arch',dataset:{part:'arch'}},h('p',{class:'la-empty',text:'모델 미선택'})));
    const models=h('section',{class:'la-section la-train__models'},h('h3',{text:'학습한 모델'}),h('div',{class:'la-model-list',dataset:{part:'models'}}));
    return h('div',{class:'la-view la-train',dataset:{view:'train'}},
      h('div',{class:'la-train__grid'},settings,h('div',{class:'la-train__main'},chart,result,structure),models));
  }
  async readTrainer(){
    if(this.trainer!==undefined)return;
    this.trainer=null;
    try{this.trainer=await this.call('/api/landing-assist/trainer');}catch{this.trainer={deep:false};}
    const deep=this.part('deep'),note=this.part('trainer-note');
    if(!this.trainer.deep){deep.checked=false;deep.disabled=true;this.trainForm.deep=false;}
    // Where the large models learn, in a word; the environment's name and how the data is made, its tooltip.
    note.textContent=this.trainer.deep?'GPU 학습':'작은 모델만';
    note.title=this.trainer.deep?`학습 환경 ${this.trainer.environment??'—'}, 무작위 상황의 접근 비행을 동시에 모사해 자료를 만들고 넷 중 하나는 평가용으로 남김`
      :'이 PC에 torch 환경이 없어 작은 모델 둘만 학습';
  }
  async startTraining(){
    try{this.job=await this.call('/api/landing-assist/training',{method:'POST',body:this.trainForm});this.curves=historyByStage(null);this.pollJob();}
    catch(error){this.flash('train-stage',said(error,'학습 시작 실패'),error?.message);soundCue('ntf.error',{},this.document);}
  }
  async startVerification(){
    const models=['rule',...[...this.root.querySelectorAll('[data-verify-model]:checked')].map(input=>input.value)];
    try{this.job=await this.call('/api/landing-assist/verification',{method:'POST',body:{models}});this.pollJob();}
    catch(error){this.flash('verify-stage',said(error,'검증 시작 실패'),error?.message);soundCue('ntf.error',{},this.document);}
  }
  flash(part,text,detail=''){
    const node=this.part(part);if(!node)return;node.textContent=text;node.title=String(detail??'');
    const progress=node.closest('.la-progress');if(progress)progress.hidden=false;
  }
  async stopJob(){
    if(!this.job||this.job.state!=='running')return;
    try{await this.call(`/api/landing-assist/jobs/${this.job.id}/stop`,{method:'POST'});}catch{/* the poll will say */}
  }
  pollJob(){
    if(this.jobTimer)this.window.clearTimeout(this.jobTimer);
    const tick=async()=>{
      if(!this.job)return;
      try{this.job=await this.call(`/api/landing-assist/jobs/${this.job.id}`);}catch{this.jobTimer=this.window.setTimeout(tick,JOB_POLL_MS*2);return;}
      this.paintJob();
      if(this.job.state==='running')this.jobTimer=this.window.setTimeout(tick,JOB_POLL_MS);
      else await this.jobFinished();
    };
    void tick();
  }
  // 멈춤 stops what this page started while it runs; with nothing running it is switched off, and says so.
  paintStops(){
    for(const [kind,button,idle] of [['training',this.trainStop,'진행 중인 학습 없음'],['verification',this.verifyStop,'진행 중인 검증 없음']]){
      if(!button)continue;
      const running=this.job?.kind===kind&&this.job.state==='running';
      button.disabled=!running;button.title=running?'멈춤':idle;
    }
  }
  paintJob(){
    const job=this.job,prefix=job.kind==='training'?'train':'verify';
    this.paintStops();
    const box=this.part(`${prefix}-progress`);if(!box)return;box.hidden=false;
    const state={done:'끝남',stopped:'멈춤',failed:'실패'}[job.state];
    // The state in a word; an error's own words are the line's tooltip, never the line.
    this.text(`${prefix}-stage`,state??`${STAGE_TEXT[job.stage]??job.stage} ${job.step}/${job.steps}`);
    const line=this.part(`${prefix}-stage`);if(line)line.title=job.error?String(job.error):'';
    const share=job.kind==='training'?trainingShare(job):job.step/Math.max(job.steps,1);
    this.part(`${prefix}-bar`).style.width=`${(Math.min(share,1)*100).toFixed(1)}%`;
    this.text(`${prefix}-time`,`${Math.round(job.elapsed_s)}초`);
    if(job.kind==='training'&&job.state==='running'){
      this.curves=historyByStage(job.history);
      // The curve follows the model being trained now.
      if(CURVES.some(([id])=>id===job.stage)&&job.stage!==this.curveStage&&this.followCurve!==false){this.curveStage=job.stage;this.paintCurveTabs();}
      this.paintChart();
    }
  }
  async jobFinished(){
    const job=this.job;
    // A run is heard finishing: the chime after a long one, a short acknowledgement after one over at once
    // (shell/sound decides by the time it took). One that failed is an error, as one refused at its start is.
    // Stopped by the viewer, it says nothing more.
    if(job.state==='done')soundCue('ntf.done',{elapsedMs:job.elapsed_s*1000},this.document);
    else if(job.state==='failed')soundCue('ntf.error',{},this.document);
    if(job.kind==='training'&&job.state==='done'&&job.result){
      await this.refreshModels();
      this.showCard(job.result);
    }
    if(job.kind==='verification'&&job.state==='done'&&job.result){this.verifyResult=job.result;this.paintVerifyResult();}
  }
  async refreshModels(){
    try{const {models}=await this.call('/api/landing-assist/models');this.catalog.models=[{id:'rule',label:'규칙',kind:'rule'},...models];}
    catch{return;}
    this.paintModels();this.paintModelPick();this.paintVerifyModels();
  }
  showCard(card){
    this.trainCard=card;this.curves=historyByStage(card.history);
    if(!this.curves[this.curveStage]?.length)this.curveStage=this.curves.bev.length?'bev':'cells';
    this.paintCurveTabs();this.paintChart();this.paintCompare(card);this.paintArchitecture(card);this.paintModels();
  }
  paintCurveTabs(){
    const tabs=this.part('curve-tabs');if(!tabs)return;
    [...tabs.querySelectorAll('button')].forEach((button,k)=>{
      const id=CURVES[k][0];button.setAttribute('aria-pressed',String(id===this.curveStage));button.disabled=!this.curves[id]?.length&&id!==this.curveStage;
    });
  }
  paintModels(){
    const box=this.part('models');if(!box||!this.catalog)return;
    const models=(this.catalog.models??[]).filter(item=>item.id!=='rule');
    box.replaceChildren();
    if(!models.length){box.append(this.h('p',{class:'la-empty',text:'학습한 모델 없음'}));return;}
    if(!this.trainCard&&this.view==='train')this.window.queueMicrotask(()=>{if(!this.trainCard)this.showCard(models[0]);});
    for(const item of models){
      const cells=item.metrics?.cells?.learned,rule=item.metrics?.cells?.rule;
      const parts=[item.trainer?.deep?'BEV 합성곱':null,item.metrics?.generator?'생성':null].filter(Boolean);
      box.append(this.h('div',{class:'la-model','aria-current':String(item.id===this.trainCard?.id)},
        this.h('div',{class:'la-model__head'},this.h('strong',{text:item.label}),this.h('span',{text:`접근 ${item.episodes}회, 반복 ${item.epochs}회`})),
        parts.length?this.h('div',{class:'la-model__parts'},...parts.map(text=>this.h('span',{text}))):null,
        cells?this.h('div',{class:'la-model__figures'},this.h('span',{text:`F1 ${cells.f1.toFixed(2)}`}),this.h('span',{text:`규칙 ${rule.f1.toFixed(2)}`})):null,
        this.h('div',{class:'la-model__actions'},
          this.button('결과',{icon:'chart',quiet:true,onclick:()=>this.showCard(item)}),
          this.button('객실 화면에서 보기',{icon:'plane',quiet:true,onclick:()=>{this.choice.model=item.id;this.paintModelPick();this.showView('cabin');void this.openEpisode();}}))));
    }
  }
  paintCompare(card){
    const box=this.part('train-compare');box.replaceChildren();
    const cells=card.metrics?.cells,kinds=card.metrics?.objects,generator=card.metrics?.generator;
    if(!cells){box.append(this.h('p',{class:'la-empty',text:'결과 없음'}));return;}
    const chosenCells={cell:'mlp'}[card.modes?.cells]??card.modes?.cells??'learned';
    const table=(caption,head,rows)=>{
      const t=this.h('table',{class:'la-table la-table--compare'},this.h('caption',{text:caption}),
        this.h('thead',{},this.h('tr',{},...head.map(text=>this.h('th',{text})))));
      const body=this.h('tbody');
      for(const row of rows)body.append(this.h('tr',{dataset:{chosen:String(Boolean(row.chosen))}},this.h('th',{scope:'row'},this.h('span',{text:row.label}),row.chosen?this.h('em',{text:'사용'}):null),
        ...row.values.map(text=>this.h('td',{text}))));
      t.append(body);return t;
    };
    const cellRows=CELL_VARIANTS.filter(([id])=>cells[id]&&(id!=='learned'||!cells.mlp)).map(([id,label])=>({label,chosen:id===chosenCells,
      values:[percent(cells[id].recall,1),percent(cells[id].precision,1),percent(cells[id].false_alarm,2),cells[id].f1.toFixed(3)]}));
    box.append(table('장애물 칸 판정 (지도에 없는 것)',['','감지율','정밀도','거짓 경보','F1'],cellRows));
    if(kinds){
      const chosenKind=card.modes?.classes??'learned';
      const kindRows=KIND_VARIANTS.filter(([id])=>kinds[id]&&(id!=='learned'||!kinds.cluster)).map(([id,label])=>({label,chosen:id===chosenKind,
        values:[percent(kinds[id].accuracy,1),percent(kinds[id].balanced_accuracy??kinds[id].accuracy,1),kinds[id].count.toLocaleString()]}));
      box.append(table('물체 종류',['','정확도','균형 정확도','묶음 수'],kindRows));
      const matrix=kinds[chosenKind]??kinds.learned;
      if(matrix?.confusion)box.append(this.confusion(matrix));
    }
    if(generator?.generated){
      const g=generator.generated;
      const tile=(label,value,note)=>this.h('div',{class:'la-tile'},this.h('span',{class:'la-tile__label',text:label}),
        this.h('strong',{class:'la-tile__value',text:value}),this.h('span',{class:'la-tile__note',text:note}));
      const where=generator.where==='never_seen'?'한 번도 보지 못한 칸':'지금 안 보이는 칸';
      box.append(this.h('div',{class:'la-compare__title',text:`생성 추정 (${where})`}),this.h('div',{class:'la-tiles'},
        tile('보인 것 중 맞은 비율',percent(g.precision,1),`${g.positives.toLocaleString()}칸에 실제 물체`),
        tile('실제 물체 중 찾은 비율',percent(g.recall,1),`표본 ${Math.round((generator.share??.5)*100)}% 이상 일치 시 표시`),
        tile('겹침 (IoU)',g.iou.toFixed(3),`${g.count.toLocaleString()}칸에서`),
        tile('높이 오차',`${generator.height_error_m.toFixed(2)} m`,`${generator.height_count.toLocaleString()}칸`)));
    }
    const samples=card.samples;
    if(samples)box.append(this.h('p',{class:'la-hint',text:[`접근 ${card.episodes}회(평가 ${card.held_episodes??'—'}회)`,
      samples.frames?`학습 프레임 ${samples.frames.toLocaleString()}장`:null,`학습 칸 ${samples.cells.toLocaleString()}개`,
      card.trainer?.device?`장치 ${deviceName(card.trainer.device)}`:null,`${card.seconds}초`].filter(Boolean).join(', ')}));
  }
  confusion(matrix){
    const cells=confusionCells(matrix.confusion),names=matrix.classes.map(id=>CLASS_TEXT[id]??id);
    const table=this.h('table',{class:'la-confusion'},this.h('caption',{text:'물체 종류 혼동 (행: 실제, 열: 판정)'}),
      this.h('thead',{},this.h('tr',{},this.h('th',{}),...names.map(text=>this.h('th',{scope:'col',text})))));
    const body=this.h('tbody');
    cells.forEach((row,r)=>{
      if(!row.some(cell=>cell.count))return;
      const tr=this.h('tr',{},this.h('th',{scope:'row',text:names[r]}));
      row.forEach((cell,c)=>{
        const td=this.h('td',{title:`${names[r]} → ${names[c]}: ${cell.count}개 (${percent(cell.share,1)})`,text:cell.count?percent(cell.share,0):''});
        td.style.setProperty('--share',cell.share.toFixed(3));td.dataset.diagonal=String(r===c);td.dataset.strong=String(cell.share>=.55);
        tr.append(td);
      });
      body.append(tr);
    });
    table.append(body);return table;
  }
  paintArchitecture(card){
    const box=this.part('arch');box.replaceChildren();
    const nets=card.architecture??{};
    const order=['bev','flow','cell','object'].filter(id=>nets[id]);
    if(!order.length){box.append(this.h('p',{class:'la-empty',text:'구성 기록 없음'}));return;}
    for(const id of order){
      const net=nets[id];
      const chain=this.h('div',{class:'la-net__chain'},this.h('span',{class:'la-block la-block--io',text:`입력 ${net.input.join('×')}`}));
      for(const layer of net.layers){
        const kind=layer.kernel?`${layer.kernel}×${layer.kernel}${layer.stride>1?' ↓2':''}`:'선형';
        chain.append(this.h('span',{class:'la-block',title:`${layer.name}: ${layer.in} → ${layer.out}, 매개변수 ${layer.parameters.toLocaleString()}개`},
          this.h('strong',{text:String(layer.out)}),this.h('span',{text:kind})));
      }
      for(const head of net.heads??[])chain.append(this.h('span',{class:'la-block la-block--io',text:head}));
      box.append(this.h('div',{class:'la-net'},this.h('div',{class:'la-net__head'},this.h('strong',{text:net.label}),
        this.h('span',{text:`매개변수 ${net.parameters.toLocaleString()}개`})),chain));
    }
    if(card.trainer?.parity)box.append(this.h('p',{class:'la-hint',title:'서버의 numpy 추론과 학습한 torch 출력의 최대 차이(평가 프레임)',
      text:`추론 일치: 인식망 ${card.trainer.parity.bev.toExponential(1)}, 생성 모델 ${card.trainer.parity.flow.toExponential(1)}`}));
  }
  paintChart(){
    const body=this.part('chart');if(!body)return;
    const stage=this.curveStage,width=Math.max(320,Math.round(body.clientWidth||560));
    const curve=lossCurve(this.curves?.[stage],{width,height:220,series:CURVE_SERIES[stage]});
    if(!curve){if(this.curves&&!body.querySelector('.la-empty'))body.replaceChildren(this.h('p',{class:'la-empty',text:'기록 없음'}));return;}
    const NS='http://www.w3.org/2000/svg',svg=this.document.createElementNS(NS,'svg');
    svg.setAttribute('viewBox',`0 0 ${curve.width} ${curve.height}`);svg.setAttribute('class','la-svg');svg.setAttribute('role','img');
    svg.setAttribute('aria-label','반복에 따른 손실');
    const add=(tag,attrs,text)=>{const n=this.document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(text!==undefined)n.textContent=text;svg.append(n);return n;};
    for(const tick of curve.ticks){
      add('line',{x1:curve.pad.left,x2:curve.width-curve.pad.right,y1:tick.y,y2:tick.y,class:'la-svg__grid'});
      add('text',{x:curve.pad.left-6,y:tick.y+4,class:'la-svg__tick','text-anchor':'end'},tick.value.toFixed(3));
    }
    for(const epoch of [...new Set([curve.first,Math.round((curve.first+curve.last)/2),curve.last])])add('text',{x:curve.x(epoch),y:curve.height-6,class:'la-svg__tick','text-anchor':'middle'},String(epoch));
    curve.lines.forEach((line,k)=>{
      if(!line.points.length)return;
      add('path',{d:pathData(line.points),class:`la-svg__line la-svg__line--${k+1}`});
    });
    const cross=add('line',{x1:0,x2:0,y1:curve.pad.top,y2:curve.height-curve.pad.bottom,class:'la-svg__cross',visibility:'hidden'});
    const hit=add('rect',{x:curve.pad.left,y:curve.pad.top,width:curve.width-curve.pad.left-curve.pad.right,height:curve.height-curve.pad.top-curve.pad.bottom,fill:'transparent'});
    const tip=this.h('div',{class:'la-tip',hidden:true});
    const [extraKey,extraLabel]=CURVE_EXTRA[stage]??[];
    hit.addEventListener('pointermove',event=>{
      const rect=svg.getBoundingClientRect(),x=(event.clientX-rect.left)*curve.width/rect.width;
      const row=curve.rows.reduce((a,b)=>Math.abs(curve.x(b.epoch)-x)<Math.abs(curve.x(a.epoch)-x)?b:a);
      const cx=curve.x(row.epoch);cross.setAttribute('x1',cx);cross.setAttribute('x2',cx);cross.setAttribute('visibility','visible');
      tip.hidden=false;tip.replaceChildren(this.h('strong',{text:`반복 ${row.epoch}`}),
        ...curve.lines.map((line,k)=>Number.isFinite(row[line.key])?this.h('span',{class:`la-tip__row la-tip__row--${k+1}`,text:`${line.label} ${row[line.key].toFixed(4)}`}):null),
        Number.isFinite(row[extraKey])?this.h('span',{class:'la-tip__row',text:`${extraLabel} ${row[extraKey].toFixed(3)}`}):null);
      tip.style.left=`${Math.min(cx/curve.width*rect.width+12,rect.width-170)}px`;
    });
    hit.addEventListener('pointerleave',()=>{tip.hidden=true;cross.setAttribute('visibility','hidden');});
    const legend=this.h('div',{class:'la-legend'},...curve.lines.map((line,k)=>this.h('span',{class:`la-legend__item la-legend__item--${k+1}`,text:line.label})));
    body.replaceChildren(legend,svg,tip);
  }

  // ---- verification: laid out on the page's ground, the run and its summary beside the results by approach
  buildVerify(){
    const h=this.h.bind(this),what='이름 있는 시나리오를 모두 비행하고 화면이 말한 것과 실제를 여섯 항목으로 비교';
    const controls=h('section',{class:'la-section la-verify__controls'},h('h3',{text:'검증 묶음',title:what}),
      h('div',{class:'la-verify__models',dataset:{part:'verify-models'}}),
      h('div',{class:'la-actions'},this.button('검증 시작',{icon:'check',primary:true,title:what,onclick:()=>this.startVerification()}),
        this.verifyStop=this.button('멈춤',{icon:'pause',onclick:()=>this.stopJob()})),
      h('div',{class:'la-progress',dataset:{part:'verify-progress'},hidden:true},h('span',{dataset:{part:'verify-stage'}}),
        h('div',{class:'la-progress__bar'},h('i',{dataset:{part:'verify-bar'}})),h('span',{class:'la-progress__time',dataset:{part:'verify-time'}})));
    // The summary stands once there is one; until then the results' place says, in one line, that there are none.
    const summary=h('section',{class:'la-section la-verify__summary',dataset:{part:'verify-summary'},hidden:true},h('h3',{text:'요약'}));
    const table=h('section',{class:'la-section la-verify__table'},h('h3',{text:'시나리오별 결과'}),
      h('div',{class:'la-table-wrap',dataset:{part:'verify-table'}},h('p',{class:'la-empty',text:'검증 기록 없음'})));
    return h('div',{class:'la-view la-verify',dataset:{view:'verify'}},h('div',{class:'la-verify__grid'},h('div',{class:'la-verify__side'},controls,summary),table));
  }
  paintVerifyModels(){
    const box=this.part('verify-models');if(!box||!this.catalog)return;
    const learned=(this.catalog.models??[]).filter(item=>item.id!=='rule');
    const checked=new Set([...box.querySelectorAll('[data-verify-model]:checked')].map(input=>input.value));
    if(!checked.size&&learned[0])checked.add(learned[0].id);
    box.replaceChildren(this.h('label',{class:'adt-check'},this.h('input',{type:'checkbox',checked:true,disabled:true}),this.h('span',{text:'규칙 (기준)'})),
      ...learned.slice(0,6).map(item=>this.h('label',{class:'adt-check'},this.h('input',{type:'checkbox',value:item.id,checked:checked.has(item.id),dataset:{verifyModel:''}}),this.h('span',{text:item.label}))));
  }
  paintVerifyResult(){
    const result=this.verifyResult;if(!result)return;
    const summary=this.part('verify-summary');
    summary.replaceChildren(this.h('h3',{text:'요약'}));summary.hidden=false;
    for(const [id,item] of Object.entries(result.summary)){
      const block=this.h('div',{class:'la-summary'},this.h('div',{class:'la-summary__head'},this.h('strong',{text:item.label}),
        this.h('span',{class:'la-summary__score',text:`${item.episodes_passed}/${item.episodes} 통과`})));
      const list=this.h('ul',{class:'la-summary__checks'});
      for(const check of result.checks){
        const c=item.checks[check.id];
        list.append(this.h('li',{dataset:{ok:String(c.failed===0)}},this.h('span',{text:check.label}),this.h('span',{text:`${c.passed}/${c.passed+c.failed}`})));
      }
      block.append(list,this.h('span',{class:'la-hint',text:`칸 F1 평균 ${item.cell_f1.toFixed(3)}`}));
      summary.append(block);
      void id;
    }
    const models=Object.keys(result.summary);
    const table=this.h('table',{class:'la-table'});
    const head=this.h('tr',{},this.h('th',{text:'시나리오'}),this.h('th',{text:'모델'}),...result.checks.map(check=>this.h('th',{text:check.label})),this.h('th',{text:''}));
    table.append(this.h('thead',{},head));
    const body=this.h('tbody');
    const scenarios=[...new Set(result.rows.map(row=>row.scenario))];
    for(const scenario of scenarios){
      models.forEach((model,k)=>{
        const row=result.rows.find(item=>item.scenario===scenario&&item.model===model);if(!row)return;
        const tr=this.h('tr',{dataset:{passed:String(row.passed)}});
        if(k===0){const th=this.h('th',{scope:'row',text:row.scenario_label});th.rowSpan=models.length;tr.append(th);}
        tr.append(this.h('td',{class:'la-table__model',text:row.model_label}));
        for(const check of result.checks){
          const c=row.checks[check.id];
          tr.append(this.h('td',{class:'la-check',dataset:{state:c.passed===null?'skip':String(c.passed)},title:c.value},
            this.h('span',{class:'la-check__mark',text:c.passed===null?'—':c.passed?'통과':'실패'}),this.h('span',{class:'la-check__value',text:c.passed===null?'':c.value})));
        }
        tr.append(this.h('td',{},this.button('보기',{icon:'plane',quiet:true,onclick:()=>{
          this.choice={...this.choice,scenario,model,conditions:{}};this.paintScenarios();this.paintConditions();this.paintModelPick();
          this.showView('cabin');void this.openEpisode({seek:Math.max(row.decision_t-6,0)});}})));
        body.append(tr);
      });
    }
    table.append(body);
    this.part('verify-table').replaceChildren(table);
  }
}

// Training's progress as one share: the data, the two small models, the two deck-wide ones, the comparison.
export function trainingShare(job){
  const s=Math.min(job.step/Math.max(job.steps,1),1);
  return {start:0,data:.35*s,cells:.35+.15*s,objects:.5+.05*s,bev:.55+.2*s,flow:.75+.2*s,evaluate:.95+.05*s}[job.stage]??(job.state==='done'?1:0);
}
