// Cinema. One stage for looking at a model, for pictures of it, for recordings and for directed flights.
// Inputs are read-only. The browser renders and packages the selected model locally.
// This file is the page's life: what is chosen, the stage, what is stored. The list, the panel and the strip are
// model_list.js, scene_panel.js and capture_strip.js; they show this page's state and call its methods.
import {buildElement,updateAttribute,updateReadout} from '../../../../platform/web/dom_builder.js';
import {button,closeMenu,dialogWindow,line,openMenu,picker,slider,PHONE} from '../../../../platform/web/design_system/parts.js';
import {PageBar} from '../../../../platform/web/shell/page_bar.js';
import {moreRows,stageTools} from '../../../../platform/web/shell/stage_tools.js';
import {showCredits,hideCredits} from '../../../../platform/web/shell/scene_credits.js';
import {edgeRight} from '../../../../platform/web/design_system/screen_edges.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {soundCue} from '../../../../platform/web/shell/sound/cue.js';
import {currentTheme} from '../../../../platform/web/design_system/theme.js';
import {loadThree,loadMuxer} from './three_runtime.js';
import {StageSound} from './stage_sound.js';
import {DIRECTIONS,captureViews,recordCanvas} from '../../export/cinema_export.js';
import {FLIGHT_GROUPS,flightRoute,flightShots} from './flight_shots.js';
import {filmSettings,weatherLook} from './film_weather.js';
import {LOOKS,DEFAULT_SETTINGS,POSE_SETTINGS,lookSettings,lookForGroup} from './stage_looks.js';
import {FILM_QUALITY,FILM_SIZES,GROUP_LABELS,INDEX_URL,STILL_QUALITY,fileName,findVariant,firstAsset,formatBytes,formatSize,
  scopeIndex,stillSizes,withPersonalAircraft} from './gallery_index.js';
import {ModelList} from './model_list.js';
import {ScenePanel} from './scene_panel.js';
import {CaptureStrip} from './capture_strip.js';
import {creditWord,formName,fullName,modelName,rightsWord} from './model_names.js';
import {takeModel} from './open_model.js';
import {firstLight,lightSettings,placeSettings} from './places.js';

const STYLE=new URL('./model_gallery.css',import.meta.url).href;
const PAGE='cinema';
const MEMORY='aerodt.library.models.v1';
const VIEWS=[['home','사선'],['front','정면'],['back','후면'],['top','위'],['left','좌측'],['right','우측'],['bottom','아래']];
const SECONDS=[6,8,12,16];
// A size in the word it is asked for; the numbers stand beside it in the list.
const SIZE_WORDS={view:'화면 크기',view2:'화면 2배',hd:'HD',fhd:'FHD',uhd:'4K',uhd2:'8K',square:'정사각형',portrait:'세로',wide:'와이드'};
const HANDS=[['회전','끌기'],['이동','오른쪽 단추로 끌기'],['확대','휠'],['초점 맞추기','두 번 누르기'],['전체 화면','F']];
const TOUCHES=[['회전','한 손가락으로 끌기'],['이동','두 손가락으로 끌기'],['확대','두 손가락 벌리기'],['초점 맞추기','두 번 누르기']];

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-model-gallery-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-model-gallery-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}
function remember(storage,value){try{storage?.setItem(MEMORY,JSON.stringify(value));}catch{}}
function recall(storage){try{const value=JSON.parse(storage?.getItem(MEMORY)??'null');return value&&typeof value==='object'?value:{};}catch{return {};}}

// What went wrong, in the words of the page. A browser's or a server's own sentence is not shown.
const plainWords=(error,otherwise)=>/[가-힣]/.test(error?.message??'')?error.message:otherwise;
export class ModelGalleryStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),
    style=loadStyle,runtime=loadThree,muxer=loadMuxer,storage=globalThis.localStorage,
    makeStage=(options)=>import('./model_stage.js').then(({ModelStage})=>new ModelStage(options)),groups=null,
    // handheld: the page runs in a phone or tablet browser (the page says so: visualization/memory_class.js) and the
    // stage keeps a handheld page's budget (model_stage.js STAGE_BUDGET).
    handheld=false,listPorts=null,flightOptions=null,previewPlan=null,listDesigns=null,
    // sidebar: {fill(node)} puts the list of models in the middle of the app's sidebar while this page is in sight.
    sidebar=null,
    makeSound=options=>new StageSound(options)}={}){
    // `groups`: the groups of the index this page shows, as the Library of a home domain names them; none, all of them.
    Object.assign(this,{document,window,host,fetch,style,runtime,muxer,storage,makeStage,groups});
    this.handheld=Boolean(handheld);
    Object.assign(this,{listPorts,flightOptions,previewPlan,listDesigns,sidebar});this.ports=[];this.mode='photo';
    const saved=recall(storage),{view,clear,detail,...kept}=saved.save??{};
    this.index=null;this.asset=null;this.variant=null;this.facts=null;this.stage=null;this.active=false;
    // A place or a light the operator picked is kept; until then each kind of model opens in the one that suits it.
    this.settings={...DEFAULT_SETTINGS,...filmSettings(saved.settings??{}),turntable:false,...POSE_SETTINGS};
    this.lookChosen=Boolean(saved.lookChosen);this.wanted=saved.asset??null;this.wantedVariant=saved.variant??null;
    this.save={guides:true,still:'uhd',stillQuality:'standard',film:'fhd',filmQuality:'standard',fps:30,seconds:8,journey:'hd',...kept,six:false};
    // viewed: the side the model was last turned to by the menu; a hand on the picture ends it. seat: a seat aboard.
    this.viewed='home';this.seat=null;this.clip=null;this.job=null;this.recording=null;this.beforeFlight=null;
    this.shots=[];this.flightError='';this.mapState='';this.mapFailed=false;
    // What the model is heard doing: its rotors and its set-down (stage_sound.js). Silent until a press starts either.
    this.sound=makeSound({window,document});
  }
  h(tag,props={},...children){return buildElement(this.document,tag,props,...children);}
  phone(){return Boolean(this.window?.matchMedia?.(PHONE)?.matches);}
  async start(){
    // Download the renderer alongside the style sheet and catalogue. Observe
    // a rejection immediately and let boot show the normal retry action.
    const parts=Promise.resolve().then(()=>this.runtime());
    parts.catch(()=>{});
    await this.style(this.document);
    this.build();
    this.frame?.loadProgress?.(.15);
    await this.loadIndex();
    this.frame?.loadProgress?.(.3);
    this.activate();
    void this.loadPorts();
    // The Cinema card waits for this initial model. Subsequent choices use the in-scene status.
    this.firstView=this.boot(parts);
    return this;
  }

  // ---- the page ----
  build(){
    const h=this.h.bind(this),{document,host}=this,frame=this.frame=host.studioFrame??null;
    this.scene=h('div',{class:'mg-scene'});
    this.guide=h('div',{class:'mg-guide','aria-hidden':'true',hidden:''});
    this.scene.append(this.guide);
    this.cover=h('div',{class:'mg-cover',hidden:''});
    this.root=h('div',{class:'mg-root',role:'region','aria-label':'Cinema'},this.scene,this.cover,this.buildStatus());
    host.append(this.root);
    this.list=new ModelList({document,choose:id=>{this.sidebar?.close?.();void this.select(id);},retry:()=>void this.loadIndex()});
    this.infoButton=button(document,{label:'모델 정보',icon:'info',kind:'bare',size:'s',iconOnly:true,press:()=>this.openInfo()});
    this.infoButton.setAttribute('aria-haspopup','menu');
    if(frame?.bar){frame.scene?.();this.bar=frame.bar;}
    else{
      const views=h('div',{}),tools=h('div',{});this.nameNode=h('span',{class:'mg-name'});
      this.root.prepend(h('header',{class:'adt-toolbar'},this.nameNode,views,h('span',{class:'adt-toolbar__spacer'}),tools));
      this.bar=new PageBar({document,views,tools});
    }
    frame?.guard?.(()=>this.question());
    this.panel=new ScenePanel({document,host:this.root,page:this,onToggle:()=>{this.measure();this.paintBar();}});
    this.strip=new CaptureStrip({document,host:this.root,mode:this.mode,onMode:id=>this.setMode(id),onShutter:()=>this.press(),onSize:anchor=>this.openSize(anchor)});
    this.placeList();
    // The panel (a sheet on a phone) and the strip change size without the scene doing so.
    this.resizer=this.window?.ResizeObserver?new this.window.ResizeObserver(()=>this.measure()):null;
    for(const node of [this.scene,this.panel.root,this.strip.root])this.resizer?.observe(node);
    this.onStageOnly=()=>this.measure();document.addEventListener('aerodt-stage-only',this.onStageOnly);
    this.fillPorts();this.paint();
  }
  // Before this page is left: a film on its way would be lost. A screen recording ends here and is stored as far as it
  // got; the question gives it the moment it needs, for another solution loads the program anew.
  question(){
    if(this.recording){this.stopRecording();return {title:'녹화 종료',detail:'여기까지 녹화한 영상 저장',action:'나가기',danger:false};}
    return this.job&&this.mode!=='photo'?{title:'영상 제작 중',detail:'나가면 만들던 영상은 저장되지 않음',action:'중지하고 나가기'}:null;
  }
  // The models stand in the sidebar while this page is in sight.
  placeList(){
    if(this.sidebar)this.sidebar.fill(this.list.root);
    else if(!this.list.root.parentNode)this.root.prepend(this.list.root);
  }
  paint(){
    if(!this.root)return;
    this.shots=this.facts?flightShots(this.asset?.group,this.facts.motion):[];
    const {from,to}=this.panel;
    this.flightError=!this.shots.length?'기체 모델 선택':!from.value||!to.value?'연결된 버티포트 없음':from.value===to.value?'서로 다른 출발지와 도착지 선택':'';
    this.panel.paint();this.paintBar();this.paintStrip();
    const busy=Boolean(this.job||this.recording);
    this.list.lock(busy);this.panel.root.inert=Boolean(this.job);
  }
  paintBar(){
    if(!this.bar||!this.panel)return;
    const working=Boolean(this.job),ready=Boolean(this.stage&&this.facts)&&!working,reason=working?'저장 중':'모델 준비 중';
    const seat=this.facts?.motion?.views?.find(view=>view.id===this.seat)?.label;
    const [view,panel]=stageTools({view:{value:seat??VIEWS.find(([id])=>id===this.viewed)?.[1]??'',menu:()=>this.viewRows(),disabled:!ready,reason},
      panel:{label:'장면',pressed:this.panel.side.isOpen,press:()=>this.panel.side.toggle()}});
    this.bar.set({views:this.infoButton,tools:[view,{id:'home',icon:'focus',label:'전체 보기',press:()=>this.view('home'),disabled:!ready,reason},panel],
      menu:()=>moreRows({document:this.document,help:()=>this.openHelp()})});
  }
  // ---- 시점 ----
  viewRows(){
    const {document,settings}=this,scenery=this.stage?.scenery,views=this.facts?.motion?.views??[],range=(label,min,max,key,format)=>
      ({node:this.h('div',{class:'mg-menu-row'},slider(document,{label,min,max,step:key==='fov'?1:.05,value:settings[key],format,onInput:value=>this.apply({[key]:value})}).root)});
    const change=run=>()=>{run();this.paintBar();};
    // The sides and the seats stand four abreast: a row for each of them would fill a phone.
    const grid=(label,items)=>({node:this.h('div',{class:'mg-menu-grid',role:'group','aria-label':label},...items.map(({label,on,press})=>{
      const node=button(document,{label,size:'s',press:()=>{closeMenu();press();}});
      node.setAttribute('role','menuitemradio');node.setAttribute('aria-checked',String(on));return node;}))});
    return [grid('시점',VIEWS.map(([id,label])=>({label,on:!this.seat&&this.viewed===id,press:()=>this.view(id)}))),
      ...(views.length?[{title:'좌석'},grid('좌석',views.map(view=>({label:view.label,on:this.seat===view.id,press:()=>this.setSeat(view.id)})))]:[]),
      'rule',
      {icon:'locate',label:'가운데 맞춤',disabled:Boolean(this.seat),reason:this.seat?'좌석 시점':undefined,press:()=>this.stage?.centerShot()},
      ...(settings.landscape==='apron'&&this.mode!=='flight'?[{icon:'vertiport',label:'버티포트 전경',disabled:!scenery?.port,reason:scenery?.port?undefined:'배경 준비 중',press:change(()=>{this.viewed=null;this.stage?.framePort();})}]:[]),
      {label:'자동 회전',checked:settings.turntable,keep:true,disabled:Boolean(this.seat),press:()=>this.apply({turntable:!this.settings.turntable})},
      {label:'가운데 안내선',checked:this.save.guides,keep:true,press:()=>this.setGuides(!this.save.guides)},
      this.touch()&&{label:'한 손가락으로 이동',checked:Boolean(this.panMode),keep:true,press:()=>this.setPan(!this.panMode)},
      'rule',range('화각',15,70,'fov',value=>`${Math.round(value)}°`),range('배경 흐림',0,1,'depth',value=>`${Math.round(value*100)}%`)];
  }
  touch(){return Boolean(this.window?.matchMedia?.('(pointer: coarse)')?.matches);}
  setPan(on){this.panMode=on;this.stage?.setPanMode?.(on);}
  setGuides(on){this.save.guides=on;if(this.stage)this.stage.guidesEnabled=on;this.showGuide(null,true);this.keep();}
  showGuide(lock,immediate=false){
    this.window.clearTimeout(this.guideTimer);
    if(!lock&&!immediate){
      if(!this.guide.hidden)this.guideTimer=this.window.setTimeout(()=>{this.guide.hidden=true;},600);
      return;
    }
    this.guide.hidden=!(lock?.x||lock?.y);
    this.guide.dataset.x=String(Boolean(lock?.x));
    this.guide.dataset.y=String(Boolean(lock?.y));
  }
  // A view from outside: whoever was looking from a seat steps out first.
  view(name){
    if(!this.stage||this.job)return;
    if(this.seat){this.seat=null;this.stage.seat(null);this.sound.show({inside:false});}
    this.viewed=name;this.stage.fit(name,{animate:true});
    this.paintBar();
  }
  setSeat(id){
    const view=this.asset?.motion?.views?.find(item=>item.id===id)??null;
    if(view)this.setPan(false);
    if(view&&this.settings.turntable)this.apply({turntable:false});
    // Taking a seat and stepping out are heard as a door; the list is no button, so from here.
    soundCue('trn.seat',view?{}:{variant:'out'},this.document);
    this.seat=view?.id??null;this.viewed=view?null:'home';
    this.stage?.seat(view);this.sound.show({inside:Boolean(view)});this.paintBar();
  }

  // ---- 장면 and 빛 ----
  apply(changes){
    if(changes.landscape&&changes.landscape!==this.settings.landscape&&this.stage?.scenery){
      this.motionRequest=null;this.stage.scenery.move=null;
    }
    this.settings={...this.settings,...changes};
    this.stage?.set(this.settings);this.keep();
    if(this.stage?.space?.pending&&this.settings.background==='look')this.sayPlace(-1);
    if('look' in changes||'background' in changes)this.credit();
    if('rpm' in changes||'tilt' in changes)this.sound.show({rpm:this.settings.rpm,tilt:this.settings.tilt});
  }
  choosePlace(id){this.lookChosen=true;this.apply(placeSettings(id,this.settings));this.paint();this.previewPort();}
  chooseLight(id){this.lookChosen=true;this.apply(lightSettings(id,this.settings));this.paint();}
  resetLight(){this.apply(firstLight(this.settings));this.paint();}
  setShadow(on){this.apply({shadow:on?LOOKS[this.settings.look]?.shadow||DEFAULT_SETTINGS.shadow:0});this.panel.paintLight();}
  chooseWeather({time,weather,amount=null,coverage=null}){
    const {settings}=this;
    // How much falls leaves the light as it was set; another hour or another weather brings its own.
    if(time===settings.time&&weather===settings.weather&&!settings.neon){this.apply({amount,coverage});return;}
    this.apply({...weatherLook({time,weather,amount,coverage}),landscape:settings.landscape==='studio'?'apron':settings.landscape});
    this.paint();this.previewPort();
  }

  // ---- 동작 ----
  setMotion(changes){
    // Boarding needs a way in: the doors open for it.
    if(changes.boarded&&!this.settings.boarded&&this.facts?.motion?.doors&&!this.settings.door)changes={...changes,door:true};
    this.apply(changes);this.panel.paintMotion();
  }
  chooseClip(clip){this.clip=clip;this.stage?.setClip(clip);this.panel.paintMotion();}
  playClip(on){this.stage?.setPlaying(on);this.panel.paintMotion();}
  // What the model can be told to do as a whole.
  states(){
    const {motion,rotors}=this.facts,state=(label,values,action)=>({label,press:()=>void this.motionAction(action,values)});
    return [state('처음 자세',{boarded:false},'reset'),
      motion.occupants&&state('탑승',{door:true,boarded:true}),
      motion.wheels&&state('지상 이동',{taxi:4,light:true,rpm:.2},'taxi'),
      rotors&&this.asset.group!=='aircraft'&&state('이륙',{rpm:.78,ground:false,light:true},'takeoff'),
      rotors&&state('순항',{rpm:.65,tilt:motion.tilt?90:0,ground:false},'cruise'),
      // It comes down upright and stays on its wheels. The press only lifts it; what is heard is the wheels meeting the floor, when they do. The press lets that sound start.
      motion.gear&&{label:'착지',press:()=>{this.sound.arm();this.setMotion({tilt:0,taxi:0,ground:true});this.stage?.touchdown();}}].filter(Boolean);
  }
  async motionAction(action,values){
    const scenery=this.stage.scenery,asset=this.asset;
    const ticket=this.motionRequest={};
    scenery.move=null;
    const changes={...POSE_SETTINGS,boarded:this.settings.boarded,...values};
    if(action!=='reset')for(const key of ['wiper','fault','motor'])changes[key]=this.settings[key];
    if(this.settings.landscape==='apron'&&scenery.visible){
      const from=scenery.site,to=this.ports.find(p=>p.id===this.panel.to.value);
      if(action==='cruise'){
        Object.assign(changes,{landscape:'city'});
      }else if(action==='takeoff'&&scenery.pad){
        const pad=scenery.stand;
        scenery.move={action,path:{at:()=>pad},hover:from.layout.takeoff_height_m||30,metres:0};
      }else if(action==='taxi'||action==='takeoff'){
        try{
          const route=await this.routeFor(from,to,asset);
          if(ticket!==this.motionRequest||!this.active||this.job||asset!==this.asset||from!==scenery.site)return;
          scenery.pad=action==='takeoff'?route.plan.departure.fato:null;
          scenery.move={action,path:route.departure,hover:route.plan.departure.hover_m,metres:0,fato:route.plan.departure.fato};
          this.panel.placement.set(action==='taxi'?'taxi':'pad:'+route.plan.departure.fato);
        }catch{
          if(ticket===this.motionRequest&&this.active){
            this.setPlacement('gate:'+this.panel.departGate.value);
            this.setStatus('비행 계획 확인 필요',{tone:'danger',seconds:5});
          }
          return;
        }
      }else if(this.panel.placement.value==='taxi'||action==='reset'){
        this.setPlacement('gate:'+this.panel.departGate.value);
      }
    }
    this.setMotion(changes);
    if(action)this.stage.endWalk?.(this.settings.boarded);
    this.paint();
  }

  // ---- 버티포트 ----
  fillPorts(){this.panel.fillPorts({ports:this.ports,links:this.network?.reachable,flight:this.mode==='flight'});}
  portChosen(which){
    if(which==='departGate'){
      if(this.mode!=='flight'&&this.panel.placement.value==='taxi')return this.setPlacement('taxi');
      return this.setPlacement('gate:'+this.panel.departGate.value);
    }
    this.fillPorts();
    if(which==='from'){this.setPlacement('gate:'+this.panel.departGate.value);this.previewPort();}
    this.paint();
  }
  setPlacement(value){
    const scenery=this.stage?.scenery,{placement,departGate}=this.panel;
    if(!scenery)return;
    this.motionRequest=null;scenery.move=null;
    placement.set(value);
    scenery.pad=value.startsWith('pad:')?value.slice(4):null;
    if(value.startsWith('gate:'))departGate.set(value.slice(5));
    scenery.gate=departGate.value;
    if(this.settings.landscape==='apron'&&scenery.site){
      scenery.location(scenery.site);
      scenery.fly(0,this.stage.facing,this.settings);
      if(value==='taxi')return this.motionAction('taxi',{taxi:4,light:true,rpm:.2});
      this.setMotion({taxi:0,ground:true});
    }
    this.paint();
  }
  taxiTo(share){
    const move=this.stage?.scenery.move;if(move?.action!=='taxi')return;
    move.paused=true;move.metres=share*move.path.length;
    this.stage.scenery.fly(0,this.stage.facing,this.settings);
    this.stage.dirty=true;this.panel.paintTaxi(move);
  }
  taxiPlay(){
    const move=this.stage?.scenery.move;if(move?.action!=='taxi')return;
    if(move.metres>=move.path.length){move.metres=0;move.paused=false;}
    else move.paused=!move.paused;
    if(!move.paused&&!this.settings.taxi)this.setMotion({taxi:4});
    this.panel.paintTaxi(move);
  }
  async loadPorts(){
    if(!this.listPorts)return;
    this.portsAsked=true;this.panel.paintPlace();
    const [sites,network]=await Promise.allSettled([this.listPorts(),this.flightOptions?.()]);
    if(!this.root)return;
    this.portsAsked=false;this.network=network.value;
    this.ports=(sites.value?.vertiports??[]).filter(p=>p.id&&p.layout?.frame&&p.layout.platform?.corners_m?.length>=3
      &&p.layout.gates?.length&&p.layout.fatos?.length&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude));
    this.fillPorts();this.paint();this.previewPort();this.readyPlace();
  }
  // The chosen vertiport's ground, buildings and deck are fetched while the operator looks at the model: a press on the
  // place then shows it at once. A phone keeps to what it is asked for; it gets the program parts alone.
  readyPlace(){
    this.window.clearTimeout(this.quietTimer);
    if(!this.stage?.scenery?.prepare||!this.facts||!this.active)return;
    this.quietTimer=this.window.setTimeout(()=>{
      const {scenery}=this.stage??{},site=this.ports.find(p=>p.id===this.panel?.from.value);
      if(!scenery||!this.active||this.job||this.recording)return;
      void import('./film_vertiport.js').catch(()=>{});void import('/visualization/photo_buildings.js').catch(()=>{});
      if(this.handheld||!site||scenery.visible||scenery.photos.has(site)||this.window.navigator?.connection?.saveData)return;
      this.quiet?.abort();this.quiet=new AbortController();
      void scenery.prepare([site],this.quiet.signal).catch(()=>{});
    },1200);
  }
  previewPort(){
    this.mapRequest?.abort();this.mapState='';this.mapFailed=false;this.sayPlace();
    const scenery=this.stage?.scenery,{from,departGate,placement}=this.panel,site=this.ports.find(p=>p.id===from.value);
    if(!scenery?.visible||!site||this.settings.landscape==='clouds'||!this.active||this.job){
      if(this.stage?.space?.pending)this.sayPlace(-1);
      this.panel.paintPlace();return;
    }
    const request=this.mapRequest=new AbortController();
    if(scenery.site!==site||scenery.gate!==departGate.value){
      this.motionRequest=null;scenery.move=null;
    }
    scenery.gate=departGate.value;
    if(!scenery.move&&!this.motionRequest&&placement.value==='taxi')placement.set('gate:'+scenery.gate);
    scenery.location(site);
    // On its way it is said on the stage, where the place is missing and whatever stands open; what is wrong, beside the choice.
    const say=(text,failed=false)=>{if(request.signal.aborted)return;this.sayPlace();this.mapState=text;this.mapFailed=failed;this.panel.paintPlace();};
    this.sayPlace(0);this.paintStrip();
    this.mapReady=scenery.prepare([site],request.signal,fraction=>{if(!request.signal.aborted)this.sayPlace(fraction);}).then(()=>{
      if(request.signal.aborted)return;
      const data=scenery.photos.get(site);
      say(data?.buildings?'':data?.terrain?.hasPhotos?'건물 자료 없음':'배경 자료 수신 실패',!data?.buildings&&!data?.terrain?.hasPhotos);
      this.credit();this.paintStrip();
    }).catch(error=>say(plainWords(error,'배경 자료 수신 실패'),true));
  }

  // The place is on its way: share, 0 to 1, or -1 where nobody knows; null, it is there. No other line is taken away by it.
  sayPlace(share=null){
    if(share!==null){if(this.job)return;this.setStatus('배경 준비 중',{progress:share<0?null:share});this.placeSaid=true;}
    else if(this.placeSaid)this.setStatus();
  }

  // ---- the index and the list ----
  async loadIndex(){
    try{
      const response=await this.fetch(INDEX_URL,{cache:'no-cache'});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      this.index=scopeIndex(await response.json(),this.groups);
      if(this.listDesigns){
        const designs=await this.listDesigns().catch(()=>[]);
        if(!this.root)return;
        this.index=withPersonalAircraft(this.index,designs);
      }
    }catch(error){this.index=null;this.list.fail();return;}
    if(!this.root)return;
    this.list.fill(this.index);
    const sent=takeModel(this.window);if(sent){this.wanted=sent;this.wantedVariant=null;}
    const asset=firstAsset(this.index,this.wanted);
    if(asset&&(asset.id!==this.asset?.id||!this.facts))void this.select(asset.id,this.wantedVariant);
  }

  // ---- choosing a model ----
  async select(id,variantId=null){
    if(this.job||this.recording)return;
    const asset=this.index?.assets.find(item=>item.id===id);if(!asset)return;
    const variant=findVariant(asset,variantId),name=modelName(asset);
    this.asset=asset;this.variant=variant;this.facts=null;this.sound.setModel(null);
    if(!this.flies()&&this.mode==='flight')this.setMode('photo');
    // Each model starts at rest: rotors still and lifting, doors shut, nobody aboard, seen from outside.
    this.motionRequest=null;this.seat=null;this.viewed='home';this.clip=null;
    if(this.stage?.scenery)this.stage.scenery.move=null;
    this.settings={...this.settings,...POSE_SETTINGS};
    if(this.nameNode)this.nameNode.textContent=name;this.frame?.title?.(name);
    this.list.set(asset);this.credit();this.keep();
    if(!this.stage){this.paint();return;}
    if(!this.lookChosen&&this.settings.landscape==='studio'){
      const look=lookForGroup(asset.group);
      if(look!==this.settings.look)this.settings={...this.settings,...lookSettings(look)};
    }
    this.stage.set(this.settings);
    const status=share=>{
      this.setStatus(`${name} 여는 중`,{progress:share});
      if(this.booting&&Number.isFinite(share))this.frame?.loadProgress?.(.5+.4*Math.min(1,share),
        this.frame.loadingWords?.model);
    };
    status(0);this.paint();
    try{
      // the figures people walk aboard as: the library's own passengers
      this.stage.people=(this.index?.assets??[]).filter(item=>/^aerodt_person_\d+$/.test(item.id)).map(item=>item.variants[0]?.uri).filter(Boolean);
      const facts=await this.stage.load(asset,variant,share=>{if(this.asset===asset&&this.variant===variant)status(share);});
      if(!facts||this.asset!==asset||this.variant!==variant)return;
      this.facts=facts;this.sound.setModel(asset,facts);
      this.clip=facts.clips.includes('idle')?'idle':facts.clips[0]??null;
      if(this.clip)this.stage.setClip(this.clip,false);
      this.panel.setModel(facts,this.states());
      this.setStatus();this.paint();
      this.previewPort();this.readyPlace();
    }catch(error){
      if(this.asset!==asset||this.variant!==variant)return;
      this.setStatus(`${name} 수신 실패`,{tone:'danger',action:['다시 시도',()=>void this.select(asset.id,variant.id)]});
      return false;
    }
  }
  // A flight film is made of what flies; a design of the operator's own once it is ready to fly.
  flies(asset=this.asset){return Boolean(asset&&FLIGHT_GROUPS.has(asset.group)&&!(asset.group==='lab'&&!asset.ready));}
  openInfo(){
    const {asset,variant,document}=this;if(!asset||!variant)return;
    const h=this.h.bind(this),rights=asset.rights??{},b=text=>h('b',{text,title:text});
    const terms=rights.attribution||rights.url,busy=Boolean(this.job||this.recording);
    const form=asset.variants.length>1?picker(document,{label:'형상',value:variant.id,options:asset.variants.map(item=>({value:item.id,label:formName(item.label)})),
      onChange:id=>{this.infoMenu?.close();void this.select(asset.id,id);}}):null;
    if(form)form.input.disabled=busy;
    this.infoMenu=openMenu(this.infoButton,[{node:h('div',{class:'mg-info'},h('h3',{text:fullName(asset)}),form?.root,
      line(document,'크기',b(this.facts?formatSize(this.facts.size):asset.extent_m?`${asset.extent_m} m`:'—')),
      line(document,'종류',b(GROUP_LABELS[asset.group]??asset.group)),
      line(document,'파일',b(formatBytes(variant.bytes))),
      line(document,'제작',b(creditWord(rights.credit||asset.provider)||'—')),
      line(document,'사용권',b(rightsWord(rights.label)||'—')),
      asset.public||terms?h('div',{class:'mg-info__foot'},
        asset.public?h('a',{class:'adt-btn adt-btn--soft',href:variant.uri,download:fileName(modelName(asset),asset.variants.length>1?[formName(variant.label)]:[],'glb')},iconNode(document,'download',{size:18}),h('span',{text:'3D 파일'})):null,
        terms?h('a',{class:'adt-btn',href:terms,target:'_blank',rel:'noopener noreferrer'},iconNode(document,'external',{size:18}),h('span',{text:'이용 조건'})):null):null)}],
      {label:'모델 정보',className:'mg-info-menu'});
  }
  openHelp(){
    this.help??=dialogWindow(this.document,{title:'도움말',width:'420px'});
    this.help.body.replaceChildren(...(this.touch()?TOUCHES:HANDS).map(([does,hand])=>line(this.document,does,this.h('b',{text:hand}))));
    this.help.open();
  }
  credit(){
    if(!this.active||!this.asset)return;
    const rights=this.asset.rights??{};
    showCredits(this.document,PAGE,{lines:[
      {label:[modelName(this.asset),creditWord(rights.credit),rightsWord(rights.label)].filter(Boolean).join(', '),url:rights.url||rights.attribution||undefined},
      // The pictures of the places in the panel are of these grounds too.
      {label:'공간정보 오픈플랫폼 브이월드',url:'https://www.vworld.kr'},
      ...(this.stage?.space?.mesh.visible?[
        ...(this.settings.look==='galaxy'?[]:[{label:'NASA Earth Observatory, Blue Marble and Black Marble',url:'https://science.nasa.gov/earth/'}]),
        {label:'NASA SVS, Deep Star Maps 2020, ESA/Gaia/DPAC',url:'https://svs.gsfc.nasa.gov/4851/'},
        ...(this.settings.look==='moonrise'?[{label:'CesiumJS, Moon',url:'https://cesium.com/'}]:[])]:[]),
      ...(this.stage?.scenery?.visible&&this.stage.scenery.night?.visible?
        [{label:'© OpenStreetMap contributors (ODbL)',url:'https://www.openstreetmap.org/copyright'}]:[]),
      ...(this.stage?.scenery?.visible&&this.stage.scenery.terrain?.credit?[{label:this.stage.scenery.terrain.credit}]:[]),
      {label:'three.js (MIT)',url:'https://threejs.org/'}]});
  }

  keep(){
    // While a flight film is set up the scene is the film's: what is remembered is the one before it.
    const from={...this.settings,...this.beforeFlight};
    const settings=Object.fromEntries(Object.entries(from).filter(([key])=>key!=='turntable'&&!(key in POSE_SETTINGS)));
    const {six,...save}=this.save;
    remember(this.storage,{asset:this.asset?.id??null,variant:this.variant?.id??null,settings,lookChosen:this.lookChosen,save});
  }

  // ---- the stage ----
  async boot(partsReady){
    if(this.stage||this.booting)return;
    this.booting=true;this.setStatus('화면 준비 중');
    try{
      const parts=await (partsReady??this.runtime());
      if(!this.root)return;
      this.frame?.loadProgress?.(.4);
      this.stage=await this.makeStage({parts,host:this.scene,window:this.window,document:this.document,handheld:this.handheld});
      this.stage.guidesEnabled=this.save.guides;
      this.stage.onGuide=(lock,immediate)=>this.showGuide(lock,immediate);
      this.stage.onTaxi=move=>this.panel?.paintTaxi(move);
      this.stage.onSpace=()=>{if(this.root){this.sayPlace(this.stage.space?.pending?-1:null);this.paint();this.credit();}};
      this.stage.onTouchdown=sink=>{if(this.active)this.sound.touchdown(sink);};
      // A hand on the picture: it is no longer the side the menu turned it to.
      this.stage.controls?.addEventListener?.('start',()=>{if(!this.seat&&this.viewed){this.viewed=null;this.paintBar();}});
      // Opened with ?diagnostics (as the map is), the page can be reached by a check: globalThis.aerodtLibrary.
      if(new URLSearchParams(this.window.location?.search??'').has('diagnostics'))this.window.aerodtLibrary=this;
      this.stage.setTheme(currentTheme(this.document));this.stage.set(this.settings);
      this.measure();
      if(this.active)this.stage.start();
      this.setStatus();
      if(this.asset)return await this.select(this.asset.id,this.variant?.id);
      return false;
    }catch(error){
      this.setStatus('화면 준비 실패',{tone:'danger',action:['다시 시도',()=>void this.boot()]});
      return false;
    }finally{this.booting=false;}
  }
  // The view's size, and how much of it the panel and the strip cover. On a phone the panel is a sheet at the foot: the
  // model is framed into the room above it.
  measure(){
    if(!this.stage||!this.root||this.job||this.recording)return;
    const box=this.scene.getBoundingClientRect();if(box.width<2||box.height<2)return;
    this.stage.setSize(box.width,box.height);
    const cover=node=>{const rect=node.getBoundingClientRect();return rect.height>0?rect:null;};
    const panel=this.panel.side.isOpen?cover(this.panel.root):null,strip=cover(this.strip.root);
    const sheet=panel&&panel.width>box.width*.7;
    const foot=Math.max(0,...[sheet?panel:null,strip].filter(Boolean).map(rect=>box.bottom-rect.top+12));
    // A view the operator has not moved is fitted into the new room again.
    if(this.stage.setInset(0,panel&&!sheet?box.right-panel.left+12:edgeRight(this.window),0,Math.min(foot,box.height*.7)))this.stage.refit?.();
    this.paintStrip();
  }
  buildStatus(){
    this.statusText=this.h('span',{});
    this.statusFill=this.h('i',{});this.statusBar=this.h('span',{class:'mg-status__bar',hidden:''},this.statusFill);
    this.statusButton=button(this.document,{label:'다시 시도',size:'s'});this.statusButton.hidden=true;
    return this.status=this.h('div',{class:'mg-status',role:'status',hidden:''},this.statusText,this.statusBar,this.statusButton);
  }
  // seconds: a line that says a thing is done goes away by itself.
  setStatus(text='',{progress=null,tone=null,action=null,detail='',seconds=0}={}){
    this.window.clearTimeout(this.statusTimer);this.placeSaid=false;
    this.status.hidden=!text;updateReadout(this.statusText,text);this.statusText.title=detail??'';
    updateAttribute(this.status,'data-tone',tone);
    this.statusBar.hidden=progress===null;
    if(progress!==null)this.statusFill.style.width=`${Math.round(Math.min(Math.max(progress,0),1)*100)}%`;
    this.statusButton.hidden=!action;
    if(action){updateReadout(this.statusButton.querySelector('.adt-btn__label')??this.statusButton,action[0]);this.statusButton.onclick=action[1];}
    if(seconds)this.statusTimer=this.window.setTimeout(()=>this.setStatus(),seconds*1000);
  }

  // ---- 촬영 ----
  setMode(id){
    if(id===this.mode)return;
    if(this.job||this.recording)return false;
    const flight=id==='flight',left=this.mode==='flight';
    this.mode=id;
    if(flight){
      // The film stands at its first vertiport. The scene there was comes back when the film is left.
      this.beforeFlight=Object.fromEntries(Object.entries(this.settings).filter(([key])=>!(key in POSE_SETTINGS)));
      this.fillPorts();
      if(this.panel.from.value)this.apply({...weatherLook(this.settings),landscape:'apron'});
      this.panel.show('place');if(!this.phone())this.panel.side.open();
    }else if(left){
      const before=this.beforeFlight;this.beforeFlight=null;
      if(before)this.apply({...before,turntable:this.settings.turntable});
      this.fillPorts();
    }
    this.paint();if(flight||left)this.previewPort();
  }
  // The scene is drawn far enough to be stored.
  waiting(){
    const {stage,settings}=this,scenery=stage?.scenery;
    return Boolean(stage?.space?.pending&&settings.background==='look'||scenery?.visible&&(settings.landscape==='apron'&&!scenery.port||settings.landscape==='city'&&!scenery.terrain));
  }
  sizes(){
    const box=this.scene?.getBoundingClientRect?.()??{width:1920,height:1080},ratio=Math.min(this.window?.devicePixelRatio||1,2);
    return stillSizes((box.width||1920)*ratio,(box.height||1080)*ratio);
  }
  sizeWords(){
    const {save,mode}=this;
    if(mode==='photo')return [SIZE_WORDS[save.still],STILL_QUALITY[save.stillQuality]?.label,save.six&&'6면'].filter(Boolean).join(', ');
    if(mode==='turn')return `${SIZE_WORDS[save.film]}, ${save.seconds}초`;
    return mode==='flight'?SIZE_WORDS[save.journey]:SIZE_WORDS.view;
  }
  paintStrip(){
    if(!this.strip)return;
    const {mode,job,recording}=this,loaded=Boolean(this.stage&&this.facts),waiting=mode!=='flight'&&this.waiting();
    const reason=!loaded?'모델 준비 중':waiting?'배경 준비 중':mode==='flight'?this.flightError||null:null;
    const label=job?'중지':recording?'녹화 종료':{photo:this.save.six?'6면 사진 저장':'사진 저장',record:'녹화 시작',turn:'회전 영상 만들기',flight:'비행 영상 만들기'}[mode];
    this.strip.modes.enable('flight',this.flies(),'기체만 가능');
    this.strip.paint({mode,label,state:job?'working':recording?'recording':'idle',ready:Boolean(job||recording)||!reason,reason,
      size:this.sizeWords(),sizeReason:mode==='record'?'화면 크기 그대로 녹화':null,sound:job||recording?'ui.off':mode==='photo'?'ui.shutter':'ui.on',said:this.said??'',share:this.share??null});
  }
  // The shutter: makes what is chosen, or ends what is being made.
  press(){
    if(this.job){this.job.abort();return;}
    if(this.mode==='record'){this.toggleRecording();return;}
    void {photo:()=>this.saveStill(),turn:()=>this.saveFilm(),flight:()=>this.saveJourney()}[this.mode]();
  }
  openSize(anchor){
    const {save,mode}=this,set=(key,value)=>()=>{save[key]=value;this.keep();this.paintStrip();};
    const rows=()=>{
      const pick=(key,list)=>list.map(({id,label,hint})=>({label,hint,checked:String(save[key])===String(id),keep:true,press:set(key,id)}));
      const size=(key,list)=>pick(key,list.map(({id,width,height})=>({id,label:SIZE_WORDS[id],hint:`${width} × ${height}`})));
      const quality=(key,list)=>pick(key,Object.entries(list).map(([id,{label}])=>({id,label})));
      if(mode==='photo')return [{title:'크기'},...size('still',this.sizes()),{title:'품질'},...quality('stillQuality',STILL_QUALITY),
        {title:'찍을 면'},{label:'보이는 대로',checked:!save.six,keep:true,press:set('six',false)},{label:'6면 모두',hint:'ZIP',checked:save.six,keep:true,press:set('six',true)}];
      if(mode==='turn')return [{title:'크기'},...size('film',FILM_SIZES),{title:'품질'},...quality('filmQuality',FILM_QUALITY),
        {title:'한 바퀴'},...pick('seconds',SECONDS.map(id=>({id,label:`${id}초`})))];
      return [{title:'크기'},...size('journey',FILM_SIZES)];
    };
    openMenu(anchor,rows,{label:'크기와 품질',align:'end',side:'above'});
  }
  download(blob,name){
    const url=URL.createObjectURL(blob),link=this.h('a',{href:url,download:name});
    this.root.append(link);link.click();link.remove();
    this.window.setTimeout(()=>URL.revokeObjectURL(url),30000);
    this.setStatus('저장 완료',{detail:name,seconds:3});
  }
  // One picture or one film at a time. While it is drawn the view is covered; the strip says how far along it is and its
  // shutter ends it.
  async runJob(label,work){
    if(this.job||this.recording||!this.stage||!this.facts)return null;
    const abort=new AbortController();this.job=abort;
    this.cover.hidden=false;updateAttribute(this.root,'data-job',this.mode);
    const progress=(share,step)=>{
      this.share=share;this.said=`${Math.round(share*100)}%`;this.strip?.say(this.said,share);
      this.setStatus(DIRECTIONS.find(([id])=>id===step)?.[1]??step??label);
    };
    progress(0);this.paint();
    try{
      const result=await work({signal:abort.signal,onProgress:progress});
      abort.signal.throwIfAborted();
      this.setStatus();return result;
    }catch(error){
      if(error?.name==='AbortError')this.setStatus();
      else this.setStatus(plainWords(error,`${label} 실패`),{tone:'danger',action:['닫기',()=>this.setStatus()]});
      return null;
    }finally{this.job=null;this.said='';this.share=null;this.cover.hidden=true;if(this.root){updateAttribute(this.root,'data-job',null);this.paint();this.measure();}}
  }
  async saveStill(){
    const {save,asset}=this,sizes=this.sizes(),size=sizes.find(item=>item.id===save.still)??sizes[0],quality=STILL_QUALITY[save.stillQuality]??STILL_QUALITY.fine;
    const view=save.six?'six':'current',clear=this.settings.background==='clear';
    const blob=await this.runJob('사진',async options=>{
      if(!clear&&this.stage.scenery?.visible)await this.mapReady;
      // The far ground of a place is drawn at its finest for a stored picture.
      return captureViews(this.stage,{view,clear,detail:true,width:size.width,height:size.height,samples:quality.samples,...options});
    });
    if(blob)this.download(blob,fileName(modelName(asset),[...(save.six?['6']:[]),`${size.width}x${size.height}`],save.six?'zip':'png'));
    return blob;
  }
  async routeFor(from,to,asset){
    if(!from||!to||!this.previewPlan)throw new Error('연결된 버티포트 없음');
    const model=this.network?.visual_models?.find(m=>m.id===asset.id);
    if(asset.group==='lab'&&!model)throw new Error('설계 조건 미충족 또는 이전 저장 버전');
    const {plan}=await this.previewPlan({from_vertiport:from.id,to_vertiport:to.id,
      from_gate:this.panel.departGate.value,to_gate:this.panel.arriveGate.value,
      passengers:asset.group==='drone'?0:Math.min(2,model?.passenger_capacity??2),
      ...(model?{visual_asset_id:model.id}:{})});
    return flightRoute(from,to,plan);
  }
  async saveJourney(){
    if(this.flightError||this.job||this.recording)return;
    const port=control=>this.ports.find(p=>p.id===control.value);
    const from=port(this.panel.from),to=port(this.panel.to);
    const size=FILM_SIZES.find(item=>item.id===this.save.journey)??FILM_SIZES[0];
    const {time,weather,amount,coverage,neon}=this.settings,sky={time,weather,amount,coverage,neon},asset=this.asset;
    this.mapRequest?.abort();
    const blob=await this.runJob('비행 영상',async options=>{
      const route=await this.routeFor(from,to,asset);
      options.signal.throwIfAborted();
      return this.stage.journey({...size,asset,route,sky,fps:24,shots:this.shots,loadMuxer:this.muxer,...options});
    });
    if(this.root)this.previewPort();
    if(blob)this.download(blob,fileName(modelName(asset),[from.name,to.name],'zip'));
    return blob;
  }
  toggleRecording(){
    if(this.recording){this.stopRecording();return;}
    if(this.job||!this.stage||!this.facts)return;
    const start=Date.now(),asset=this.asset;
    try{
      this.recording=recordCanvas(this.stage.canvas,this.window,(blob,extension)=>{
        this.stopRecording(true);
        if(blob)this.download(blob,fileName(modelName(asset),[new Date(start-new Date(start).getTimezoneOffset()*6e4).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','_')],extension));
        else this.setStatus('녹화 실패',{tone:'danger'});
      });
      this.stage.recording=true;
      const update=()=>{
        const seconds=Math.floor((Date.now()-start)/1000);
        this.said=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');this.strip.say(this.said);
        this.recordTime=this.window.setTimeout(update,500);
      };
      update();this.setStatus();this.paint();
    }catch(error){this.setStatus(plainWords(error,'녹화 실패'),{tone:'danger'});}
  }
  stopRecording(discard=false){
    if(!this.recording)return;
    this.recording.stop(discard);
    this.window.clearTimeout(this.recordTime);
    this.stage.recording=false;this.said='';
    if(discard){this.recording=null;this.paint();this.measure();}
  }
  async saveFilm(){
    const size=FILM_SIZES.find(item=>item.id===this.save.film)??FILM_SIZES[0],quality=FILM_QUALITY[this.save.filmQuality]??FILM_QUALITY.standard;
    const asset=this.asset,{fps,seconds}=this.save;
    let begun=false;
    const blob=await this.runJob('회전 영상',options=>{begun=true;return this.stage.record({width:size.width,height:size.height,fps:Number(fps),seconds:Number(seconds),
      samples:quality.samples,loadMuxer:this.muxer,...options});});
    // A film that was begun is heard ending as it was heard starting, drawn to its end or cancelled; leaving the
    // page says nothing.
    if(begun&&this.active)soundCue('ui.off',{},this.document);
    if(blob)this.download(blob,fileName(modelName(asset),['360',`${size.width}x${size.height}`],'mp4'));
    return blob;
  }

  // ---- lifecycle ----
  // Called again when the theme changes (StudioShell): the studio look's ground follows the theme.
  activate(){
    if(!this.root)return;
    this.stage?.setTheme(currentTheme(this.document));
    if(this.active)return;
    const again=this.active===null;
    this.active=true;this.placeList();this.credit();this.stage?.start();this.measure();
    if(this.stage?.scenery?.visible)this.previewPort();
    // Back in sight: a design made meanwhile is in the list, and one that was sent here is shown.
    if(again){this.wanted=this.asset?.id??null;this.wantedVariant=this.variant?.id??null;void this.loadIndex();}
  }
  // Off screen it draws nothing, and the sidebar is the next page's.
  deactivate(){
    if(!this.active)return;
    this.showGuide(null,true);
    this.active=null;this.job?.abort();this.stopRecording();this.mapRequest?.abort();
    this.window.clearTimeout(this.quietTimer);this.quiet?.abort();
    this.stage?.stop();this.sound.close();hideCredits(this.document,PAGE);
    this.help?.close();this.sidebar?.fill(null);
  }
  destroy(){
    this.deactivate();this.sound.destroy();this.resizer?.disconnect();this.resizer=null;
    this.window?.clearTimeout(this.statusTimer);
    this.document.removeEventListener('aerodt-stage-only',this.onStageOnly);
    this.stage?.destroy();this.stage=null;this.panel?.destroy();this.panel=null;this.strip=null;
    this.bar?.set({views:null,tools:null,menu:null});this.bar=null;this.help?.root.remove();
    this.list?.root.remove();this.root?.remove();this.root=null;
  }
}
