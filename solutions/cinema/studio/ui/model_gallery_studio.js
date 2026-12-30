// Cinema. One stage for model inspection, transparent stills, live recording and directed flights.
// Inputs are read-only. The browser renders and packages the selected model locally.
import {ScenePanels} from '../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../platform/web/shell/scene_credits.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {soundCue} from '../../../../platform/web/shell/sound/cue.js';
import {currentTheme} from '../../../../platform/web/design_system/theme.js';
import {lookWords,sceneLookSetting,weatherDialog} from '../../../../platform/web/scene_look_settings.js';
import {sceneLook,skyConditions} from '/visualization/scene_look.js';
import {loadThree,loadMuxer} from './three_runtime.js';
import {withPersonalAircraft} from './gallery_index.js';
import {StageSound,HOVER_SHARE} from './stage_sound.js';
import {MOTOR_EFFECTS} from './motor_effect.js';
import {CAPTURES,DIRECTIONS,captureViews,recordCanvas} from '../../export/cinema_export.js';
import {flightRoute,flightShots} from './flight_shots.js';
import {FILM_CHOICES,filmSettings,weatherLook} from './film_weather.js';
import {LANDSCAPES} from './flight_scenery.js';
import {SPACE_LOOKS,SPACE_REGIONS,regionFor} from './space_sets.js';
import {LOOKS,LOOK_IDS,TONES,BACKGROUNDS,DEFAULT_SETTINGS,POSE_SETTINGS,lookSettings,lookForGroup} from './stage_looks.js';
import {ALL,FILM_QUALITY,FILM_SIZES,GROUP_LABELS,INDEX_URL,STILL_QUALITY,fileName,findVariant,firstAsset,formatBytes,formatCount,
  formatPercent,formatSize,formatStops,groupCounts,listGroups,scopeIndex,stillSizes} from './gallery_index.js';

const STYLE=new URL('./model_gallery.css',import.meta.url).href;
const PAGE='cinema';
const MEMORY='aerodt.library.models.v1';
// The sliders of 연출: what each moves, its range, and how its value is worded.
const SLIDERS=[
  ['exposure','노출',-2,2,.1,formatStops],
  ['environment','환경광',0,2.5,.05,formatPercent],
  ['key','주광',0,2.5,.05,formatPercent],
  ['azimuth','조명 방향',-180,180,1,value=>`${Math.round(value)}°`],
  ['shadow','그림자',0,1,.05,formatPercent],
  ['softness','그림자 번짐',0,1,.05,formatPercent],
  ['bloom','블룸',0,1,.05,formatPercent],
  ['fov','화각',15,70,1,value=>`${Math.round(value)}°`],
  ['depth','심도',0,1,.05,formatPercent],
];
const SWITCHES=[['occlusion','접지 음영'],['reflection','바닥 반사'],['grid','격자']];
const VIEWS=[['home','사선'],...DIRECTIONS];
const MODES={photo:'캡처',record:'녹화',flight:'비행 영상'};
const HELP=[['끌기','회전'],['오른쪽 끌기','이동'],['두 손가락','이동 및 확대'],['이동','한 손가락으로 이동'],
  ['중앙 맞춤','각도와 배율 유지'],['H','패널 숨기기 / 표시'],['휠','확대'],['두 번 누르기','누른 곳으로 초점']];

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

export class ModelGalleryStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),
    style=loadStyle,runtime=loadThree,muxer=loadMuxer,storage=globalThis.localStorage,
    makeStage=(options)=>import('./model_stage.js').then(({ModelStage})=>new ModelStage(options)),groups=null,
    // handheld: the page runs in a phone or tablet browser (the page says so: visualization/memory_class.js) and the
    // stage keeps a handheld page's budget (model_stage.js STAGE_BUDGET).
    handheld=false,listPorts=null,flightOptions=null,previewPlan=null,listDesigns=null,
    makeSound=options=>new StageSound(options)}={}){
    // `groups`: the groups of the index this page shows, as the Library of a home domain names them; none, all of them.
    Object.assign(this,{document,window,host,fetch,style,runtime,muxer,storage,makeStage,groups});
    this.handheld=Boolean(handheld);
    Object.assign(this,{listPorts,flightOptions,previewPlan,listDesigns});this.ports=[];this.mode='photo';
    const saved=recall(storage);
    this.index=null;this.asset=null;this.variant=null;this.facts=null;this.stage=null;this.active=false;this.frameNodes=[];
    this.query='';this.group=ALL;
    // A look the operator picked is kept; until then each kind of model opens in the look that suits it.
    this.settings={...DEFAULT_SETTINGS,...filmSettings(saved.settings??{}),turntable:false,...POSE_SETTINGS};
    this.lookChosen=Boolean(saved.lookChosen);this.wanted=saved.asset??null;this.wantedVariant=saved.variant??null;
    this.save={guides:true,still:'uhd',stillQuality:'standard',film:'fhd',filmQuality:'standard',fps:30,seconds:8,
      journey:'hd',clear:false,detail:true,...(saved.save??{}),view:'current'};
    this.job=null;
    // What the model is heard doing: its rotors and its set-down (stage_sound.js). Silent until a press starts either.
    this.sound=makeSound({window,document});
  }
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  icon(name,size=16){return iconNode(this.document,name,{size});}
  async start(){
    await this.style(this.document);
    this.build();
    await this.loadIndex();
    this.activate();
    void this.loadPorts();
    // The Cinema card waits for this initial model. Subsequent choices use the in-scene status.
    this.firstView=this.boot();
    return this;
  }

  // ---- the page ----
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.scene=h('div',{class:'mg-scene'});
    this.guide=h('div',{class:'mg-guide','aria-hidden':'true',hidden:true});
    this.scene.append(this.guide);
    this.cover=h('div',{class:'mg-cover',hidden:true});
    this.root=h('div',{class:'mg-root',role:'region','aria-label':'Cinema'},this.scene,this.cover,this.buildTools(),this.buildStatus(),this.buildHelp());
    this.host.append(this.root);
    // The bar: the model's name, its forms, the panels' buttons, then the one main action.
    this.nameNode=h('span',{class:'mg-name'});
    this.variantSelect=h('select',{class:'adt-select adt-select--s mg-variant','aria-label':'형상',title:'형상',hidden:true,
      onchange:()=>void this.select(this.asset.id,this.variantSelect.value)});
    const helpButton=this.helpButton=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn','aria-label':'조작 안내',title:'조작 안내',
      'aria-expanded':'false',onclick:()=>this.toggleHelp()},this.icon('help'));
    this.saveButton=h('button',{type:'button',class:'adt-btn adt-btn--primary adt-btn--s',disabled:true,'data-sound':'ui.shutter',onclick:()=>void this.saveStill()},
      this.icon('camera'),h('span',{text:'이미지 저장'}));
    const tools=h('div',{class:'studio-shell__slot'});
    if(frame){frame.scene();frame.views.append(this.nameNode,this.variantSelect);frame.tools.append(tools);this.frameNodes.push(this.nameNode,this.variantSelect,tools);}
    else this.root.prepend(h('header',{class:'adt-toolbar'},this.nameNode,this.variantSelect,h('span',{class:'adt-toolbar__spacer'}),tools));
    const P=this.panels=new ScenePanels({document:this.document,host:this.root,toggles:tools,page:PAGE,storage:this.storage,sceneTools:true,
      label:'창',onChange:(id,open)=>{
        if(open)this.lastPanel=id;
        if(open&&['info','look','save'].includes(id)){
          for(const other of ['info','look','save'])if(other!==id&&this.panels.isOpen(other))this.panels.set(other,false,{save:false});
        }
        this.measure();
      }});
    P.root.style.setProperty('--adt-dock-left','clamp(248px,21%,330px)');
    P.root.style.setProperty('--adt-dock-right','clamp(310px,24%,378px)');
    P.add({id:'models',title:'모델',icon:'list',dock:'left',open:true,flush:true,body:this.buildModels()});
    P.add({id:'info',title:'정보',icon:'info',dock:'right',open:false,body:this.buildInfo()}).panel.dataset.compact='';
    P.add({id:'look',title:'조명',icon:'sliders',dock:'right',open:false,body:this.buildLook()});
    P.add({id:'save',title:'촬영',icon:'camera',dock:'right',open:true,body:this.buildSave()});
    // What the model can do, along the foot of the scene: only for the airframes whose record names moving parts.
    P.add({id:'motion',title:'동작',icon:'rotor',dock:'bottom',open:true,width:'860px',body:this.buildMotion()}).panel.dataset.compact='';
    tools.append(h('span',{class:'adt-bar-divider'}),this.weatherButton,helpButton,this.saveButton);
    this.root.append(this.weather.dialog);
    this.liveBadge=h('button',{class:'adt-btn mg-live',type:'button',hidden:true,onclick:()=>this.stopRecording()},
      this.icon('stop'),this.liveTime=h('span'),h('span',{text:'녹화 종료'}));
    // On narrow screens the main save button is inside the toolbar menu.
    this.shutter=h('button',{type:'button',class:'adt-btn adt-btn--primary mg-shutter',hidden:true,
      'data-sound':'ui.shutter',onclick:()=>void this.saveStill()},this.icon('camera',20));
    this.root.append(this.liveBadge,this.shutter);
    this.resizer=this.window?.ResizeObserver?new this.window.ResizeObserver(()=>this.measure()):null;
    this.resizer?.observe(this.scene);
    // On a phone the panels' sheet, the panel along the foot and the scene's tools change size without the scene doing so.
    this.phoneResizer=this.window?.ResizeObserver?new this.window.ResizeObserver(()=>{if(this.panels?.phone?.())this.measure();}):null;
    for(const node of [P.root,P.docks.bottom,this.toolsRow])this.phoneResizer?.observe(node);
    this.onKey=event=>{
      if(!this.active||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.repeat||event.isComposing||
         event.target?.matches?.('input,select,textarea,[contenteditable]')||
         this.document.querySelector?.('dialog[open],#studio-tools-popover:not([hidden])'))return;
      if(event.key==='Escape'&&!this.help.hidden)this.toggleHelp(false);
      else if(event.code==='KeyH'||(event.key==='Escape'&&this.panelsHidden))this.togglePanels();
      else return;
      event.preventDefault();event.stopPropagation();
    };
    // The studio shell stops bubbling shortcuts before they can reach the map.
    this.document.addEventListener('keydown',this.onKey,true);
    this.paintLook();this.paintSave();this.paintShoot();
  }
  buildTools(){
    const h=this.h.bind(this);
    const tool=(label,icon,onclick,extra={})=>h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn','aria-label':label,title:label,onclick,...extra},this.icon(icon));
    this.angleMenu=h('select',{class:'adt-select adt-select--s','aria-label':'카메라 방향',onchange:()=>this.view(this.angleMenu.value)},
      ...VIEWS.map(([value,text])=>h('option',{value,text})));
    this.turnButton=tool('자동 회전','rotate_right',()=>this.toggle('turntable'),{'aria-pressed':'false'});
    this.rotorButton=tool('로터 회전','rotor',()=>this.setMotion({rpm:this.settings.rpm>0?0:HOVER_SHARE}),{'aria-pressed':'false',hidden:true});
    this.playButton=tool('동작 재생','play',()=>this.togglePlay(),{'aria-pressed':'false',hidden:true});
    this.clipSelect=h('select',{class:'adt-select adt-select--s','aria-label':'동작',title:'동작',hidden:true,onchange:()=>this.stage?.setClip(this.clipSelect.value)});
    const framing=(label,icon,onclick,props={})=>h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s mg-compose',
      'aria-label':label,title:label,onclick,...props},this.icon(icon),h('span',{text:label}));
    this.panButton=framing('이동','cursor',()=>this.setPan(!this.panMode),{'aria-pressed':'false'});
    this.centerButton=framing('중앙 맞춤','locate',()=>this.stage?.centerShot());
    this.panelButton=framing('패널 숨기기','sidebar',()=>this.togglePanels(),{'aria-keyshortcuts':'H'});
    const cameraTools=h('div',{class:'mg-camera-tools'},
      tool('처음 시점','fit',()=>this.view('home'),{'data-sound':'ui.tab'}),
      this.angleMenu,
      h('span',{class:'mg-tools__rule'}),this.turnButton,this.rotorButton,this.playButton,this.clipSelect);
    const framingTools=h('div',{class:'mg-framing-tools',role:'group','aria-label':'촬영 구도'},
      this.panButton,this.centerButton,this.panelButton);
    return this.toolsRow=h('div',{class:'mg-tools',role:'toolbar','aria-label':'보기'},cameraTools,framingTools);
  }
  setPan(on){
    this.panMode=on;
    this.stage?.setPanMode?.(on);
    this.panButton.setAttribute('aria-pressed',String(on));
  }
  togglePanels(){
    if(this.job||this.recording)return;
    const hidden=this.panelsHidden=!this.panelsHidden;
    // Leave each panel's open state and saved preference alone.
    this.panels.root.hidden=this.panels.group.hidden=hidden;
    this.root.dataset.framing=String(hidden);
    const label=hidden?'패널 표시':'패널 숨기기';
    this.panelButton.setAttribute('aria-label',label);this.panelButton.title=label;
    this.panelButton.replaceChildren(this.icon('sidebar'),this.h('span',{text:label}));
    this.shutter.hidden=!hidden||this.mode!=='photo';
    this.toggleHelp(false);this.measure();
    this.panelButton.focus?.({preventScroll:true});
  }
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
    if(!this.stage)return;
    this.angleMenu.value=name;
    if(this.seatSelect.value!=='out'){this.seatSelect.value='out';this.stage.seat(null);this.sound.show({inside:false});}
    this.stage.fit(name,{animate:true});
    this.paintAvailability();
  }
  wiperField(label){
    const h=this.h.bind(this),auto=h('option',{value:'auto',text:'자동 (대기)'});
    const select=h('select',{class:'adt-select adt-select--s','aria-label':label,
      onchange:()=>this.setMotion({wiper:select.value})},auto,
      h('option',{value:'low',text:'저속'}),h('option',{value:'high',text:'고속'}),h('option',{value:'off',text:'끄기'}));
    return {select,auto,node:h('label',{class:'mg-pick',hidden:true},h('span',{text:'와이퍼'}),select)};
  }
  // 날씨와 시간: the window of every other screen, for the film. The stage keeps this choice with the rest of its settings.
  buildWeather(){
    const h=this.h.bind(this),{document}=this;
    const control=this.sky=sceneLookSetting({document,choices:FILM_CHOICES,normalize:sceneLook,conditions:skyConditions,
      settings:false,extension:{note:''},apply:look=>this.chooseWeather(look)});
    this.weather=weatherDialog({document,control});
    const open=()=>{if(!this.weather.dialog.open)this.weather.open();};
    this.weatherButton=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn scene-trigger','aria-label':'날씨와 시간',title:'날씨와 시간',
      'aria-haspopup':'dialog',hidden:true,onclick:open},this.icon('sun'));
    // Among the choices of a shot the same window opens from what is chosen now.
    const now=h('button',{type:'button',class:'adt-select adt-select--s mg-weather','aria-haspopup':'dialog',onclick:open});
    this.weatherPick={now,node:h('div',{class:'mg-pick'},h('span',{text:'날씨'}),now)};
  }
  chooseWeather({time,weather,amount=null,coverage=null}){
    const {settings}=this;
    // How much falls leaves the light as it was set; another hour or another weather brings its own.
    if(time===settings.time&&weather===settings.weather&&!settings.neon){this.apply({amount,coverage});this.paintWeather();return;}
    this.apply({...weatherLook({time,weather,amount,coverage}),landscape:settings.landscape==='studio'?'apron':settings.landscape});
    this.paintLook();this.paintShoot();this.previewPort();
  }
  paintWeather(){
    const {time,weather,amount,coverage,neon}=this.settings;
    this.sky.reflect({time,weather,coverage,...(amount===null?{}:{amount})});
    this.weatherPick.now.textContent=neon?LOOKS.neon.label:lookWords({time,weather,amount,coverage},FILM_CHOICES);
  }
  paintWipers(){
    const {weather,landscape,background,wiper}=this.settings;
    const outdoor=landscape!=='studio'&&background==='look';
    const auto=outdoor&&weather==='rain'?'자동 (비)':outdoor&&weather==='snow'?'자동 (눈)':'자동 (대기)';
    const field=this.motion.wiper;
    field.node.hidden=!this.facts?.motion?.wiper;
    if(field.auto.textContent!==auto)field.auto.textContent=auto;
    field.select.value=wiper;
  }
  buildMotion(){
    const h=this.h.bind(this);
    const slide=(key,label,min,max,step,word)=>{
      const output=h('output'),input=h('input',{type:'range',min,max,step,'aria-label':label,oninput:()=>this.setMotion({[key]:Number(input.value)})});
      return {input,output,word,row:h('label',{class:'mg-row'},h('span',{text:label}),input,output)};
    };
    const flip=(key,label)=>h('button',{type:'button',class:'adt-switch',role:'switch','aria-checked':'false',
      onclick:()=>this.setMotion({[key]:!this.settings[key]})},h('span',{text:label}),h('i'));
    this.motion={
      tilt:slide('tilt','틸트',0,90,1,value=>value<=0?'0° 수직':value>=90?'90° 순항':`${Math.round(value)}°`),
      rpm:slide('rpm','회전수',0,1,.01,value=>{const top=this.facts?.motion?.rpm;return top?`${formatCount(Math.round(value*top))} rpm`:formatPercent(value);}),
      door:flip('door','문 열기'),boarded:flip('boarded','승객 탑승'),
      // the landing gear (gear_pose.js) and the control surfaces (control_surface_pose.js), as the operations map moves them
      ground:flip('ground','지상 하중'),light:flip('light','착륙등'),wiper:this.wiperField('와이퍼 속도'),
      taxi:slide('taxi','주행',0,8,.1,value=>`${value.toFixed(1)} m/s`),
      turn:slide('turn','선회',-30,30,1,value=>value===0?'직진':`${value>0?'우':'좌'} ${Math.abs(Math.round(value))}°/s`),
      stick_roll:slide('stick_roll','롤',-20,20,1,value=>`${Math.round(value)}°`),
      stick_pitch:slide('stick_pitch','피치',-20,20,1,value=>`${Math.round(value)}°`),
      stick_yaw:slide('stick_yaw','요',-20,20,1,value=>`${Math.round(value)}°`)};
    // The press only lifts it; what is heard is the wheels meeting the floor, when they do. The press lets that sound start.
    this.touchdownButton=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'착지',title:'들어 올렸다가 내려놓기',
      onclick:()=>{this.sound.arm();this.stage?.touchdown();}});
    this.seatSelect=h('select',{class:'adt-select adt-select--s','aria-label':'시점',onchange:()=>this.setSeat(this.seatSelect.value)},h('option',{value:'out',text:'바깥'}));
    this.seatPick=h('label',{class:'mg-pick'},h('span',{text:'시점'}),this.seatSelect);
    this.motorSelect=h('select',{class:'adt-select adt-select--s','aria-label':'고장 모터',
      onchange:()=>this.setMotion({motor:Number(this.motorSelect.value)})});
    this.faultSelect=h('select',{class:'adt-select adt-select--s','aria-label':'고장 모의',
      onchange:()=>this.setMotion({fault:this.faultSelect.value})},
      ...Object.entries(MOTOR_EFFECTS).map(([value,text])=>h('option',{value,text})));
    this.faultRow=h('div',{class:'mg-motion mg-motion--actions mg-fault',hidden:true},
      h('label',{class:'mg-pick'},h('span',{text:'고장 모의'}),this.faultSelect),
      h('label',{class:'mg-pick'},h('span',{text:'모터'}),this.motorSelect));
    this.faultHint=h('small',{class:'mg-hint',text:'촬영용 효과입니다. 선택한 모터만 정지합니다.',hidden:true});
    this.presets=h('div',{class:'mg-presets'});
    const sliders=(...items)=>h('div',{class:'mg-motion mg-motion--ranges'},...items.map(item=>item.row));
    const actions=(...items)=>h('div',{class:'mg-motion mg-motion--actions'},...items);
    this.details=h('details',{class:'mg-details'},h('summary',{text:'세부 조작'}),
      actions(this.motion.ground,this.motion.light,this.motion.wiper.node,this.touchdownButton),
      sliders(this.motion.taxi,this.motion.turn,this.motion.stick_roll,this.motion.stick_pitch,this.motion.stick_yaw));
    return h('div',{class:'mg-stack mg-motion-panel'},this.presets,sliders(this.motion.tilt,this.motion.rpm),
      actions(this.motion.door,this.motion.boarded,this.seatPick),this.faultRow,this.faultHint,this.details);
  }
  setMotion(changes){
    // Boarding needs a way in: the doors open for it.
    if(changes.boarded&&this.facts?.motion?.doors&&!this.settings.door)changes={...changes,door:true};
    this.apply(changes);this.paintMotion();this.paintTools();
  }
  motionPresets(){
    const h=this.h.bind(this),motion=this.facts.motion;
    this.motorSelect.replaceChildren(...Array.from({length:this.facts.rotors},(_,i)=>
      h('option',{value:String(i),text:this.facts.motors?.[i]??String(i+1)})));
    const presets=[['동작 초기화',{boarded:false},'reset']];
    if(motion.occupants)presets.push(['탑승 시작',{door:true,boarded:true}]);
    if(motion.wheels)presets.push(['지상 이동',{taxi:4,light:true,rpm:.2},'taxi']);
    if(this.facts.rotors){
      if(this.asset.group!=='aircraft')presets.push(['이륙',{rpm:.78,ground:false,light:true},'takeoff']);
      presets.push(['순항',{rpm:.65,tilt:motion.tilt?90:0,ground:false},'cruise']);
    }
    this.presets.replaceChildren(...presets.map(([text,values,action])=>h('button',{type:'button',class:'adt-btn adt-btn--s',text,
      onclick:()=>void this.motionAction(action,values)})));
    this.details.hidden=!(motion.gear||motion.surfaces||motion.wheels||motion.wiper||motion.light);
  }
  async motionAction(action,values){
    const scenery=this.stage.scenery,asset=this.asset;
    const ticket=this.motionRequest={};
    scenery.move=null;
    const changes={...POSE_SETTINGS,boarded:this.settings.boarded,...values};
    if(action!=='reset')for(const key of ['wiper','fault','motor'])changes[key]=this.settings[key];
    if(this.settings.landscape==='apron'&&scenery.visible){
      const from=scenery.site,to=this.ports.find(p=>p.id===this.to.select.value);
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
          this.placement.select.value=action==='taxi'?'taxi':'pad:'+route.plan.departure.fato;
        }catch{
          if(ticket===this.motionRequest&&this.active){
            this.setPlacement('gate:'+this.departGate.select.value);
            this.setStatus('비행 계획 확인 필요',{tone:'danger'});
          }
          return;
        }
      }else if(this.placement.select.value==='taxi'||action==='reset'){
        this.setPlacement('gate:'+this.departGate.select.value);
      }
    }
    this.setMotion(changes);
    this.paintShoot();
  }
  setSeat(id){
    const view=this.asset?.motion?.views?.find(item=>item.id===id)??null;
    if(view)this.setPan(false);
    if(view&&this.settings.turntable)this.apply({turntable:false});
    // Taking a seat and stepping out are heard as a door; the list is no button, so from here.
    soundCue('trn.seat',view?{}:{variant:'out'},this.document);
    this.stage?.seat(view);this.sound.show({inside:Boolean(view)});this.paintTools();
  }
  paintMotion(){
    this.paintWipers();
    const entry=this.panels?.panels.get('motion');if(!entry)return;
    const facts=this.facts,motion=facts?.motion,settings=this.settings;
    this.faultRow.hidden=!facts?.rotors;
    this.faultHint.hidden=!facts?.rotors||settings.fault==='off';
    this.motorSelect.value=String(settings.motor);
    this.faultSelect.value=settings.fault;
    const any=Boolean(facts&&(facts.rotors>0||motion.tilt||motion.doors||motion.occupants>0||motion.views.length>0||motion.gear||motion.surfaces>0));
    entry.toggle.hidden=!any;entry.panel.hidden=!any||!entry.open;
    if(!any)return;
    this.motion.tilt.row.hidden=!motion.tilt;this.motion.rpm.row.hidden=!(facts.rotors>0);
    this.motion.door.hidden=!motion.doors;this.motion.boarded.hidden=!(motion.occupants>0);this.seatPick.hidden=!motion.views.length;
    this.motion.ground.hidden=this.touchdownButton.hidden=!motion.gear;this.motion.light.hidden=!motion.light;
    this.motion.taxi.row.hidden=!motion.wheels;this.motion.turn.row.hidden=!motion.steer;
    for(const key of ['stick_roll','stick_pitch','stick_yaw'])this.motion[key].row.hidden=!(motion.surfaces>0);
    for(const key of ['tilt','rpm','taxi','turn','stick_roll','stick_pitch','stick_yaw']){const {input,output,word}=this.motion[key];input.value=String(settings[key]);output.textContent=word(Number(settings[key]));}
    this.motion.ground.setAttribute('aria-checked',String(settings.ground));this.motion.light.setAttribute('aria-checked',String(settings.light));
    this.motion.door.setAttribute('aria-checked',String(settings.door));this.motion.boarded.setAttribute('aria-checked',String(settings.boarded));
  }
  buildStatus(){
    const h=this.h.bind(this);
    this.statusText=h('span',{class:'mg-status__text'});
    this.statusFill=h('i');this.statusBar=h('span',{class:'mg-status__bar',hidden:true},this.statusFill);
    this.statusButton=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s',hidden:true});
    this.status=h('div',{class:'mg-status',role:'status',hidden:true},this.statusText,this.statusBar,this.statusButton);
    return this.status;
  }
  buildHelp(){
    const h=this.h.bind(this);
    this.help=h('ul',{class:'mg-help',hidden:true},...HELP.map(([key,does])=>h('li',{},h('b',{text:key}),does)));
    return this.help;
  }
  toggleHelp(open=this.help.hidden){this.help.hidden=!open;this.helpButton.setAttribute('aria-expanded',String(open));}
  buildModels(){
    const h=this.h.bind(this);
    this.searchInput=h('input',{class:'adt-input adt-input--s',type:'search',placeholder:'이름 검색','aria-label':'모델 이름 검색',
      oninput:()=>{this.query=this.searchInput.value;this.paintList();}});
    this.groupSelect=h('select',{class:'adt-select adt-select--s','aria-label':'묶음',title:'묶음',onchange:()=>{this.group=this.groupSelect.value;this.paintList();}});
    this.list=h('div',{class:'mg-list'});
    return h('div',{class:'mg-models'},h('div',{class:'mg-find'},this.searchInput,this.groupSelect),this.list);
  }
  buildInfo(){
    const h=this.h.bind(this);
    this.infoList=h('dl',{class:'adt-kv mg-kv'});
    this.downloadLink=h('a',{class:'adt-btn adt-btn--s',hidden:true},this.icon('download'),h('span',{text:'GLB 받기'}));
    this.termsLink=h('a',{class:'adt-btn adt-btn--quiet adt-btn--s',target:'_blank',rel:'noopener noreferrer',hidden:true,text:'이용 조건'});
    return h('div',{class:'mg-stack'},this.infoList,h('div',{class:'mg-actions'},this.downloadLink,this.termsLink));
  }
  buildLook(){
    const h=this.h.bind(this);
    this.lookButtons=new Map(LOOK_IDS.map(id=>{
      const swatch=h('span',{class:'mg-look__swatch'});swatch.style.background=LOOKS[id].swatch;
      return [id,h('button',{type:'button',class:'mg-look','aria-pressed':'false',onclick:()=>this.chooseLook(id)},swatch,h('span',{text:LOOKS[id].label}))];
    }));
    this.sliders=new Map(SLIDERS.map(([key,label,min,max,step,word])=>{
      const output=h('output'),input=h('input',{type:'range',min,max,step,'aria-label':label,
        oninput:()=>{this.apply({[key]:Number(input.value)});output.textContent=word(Number(input.value));}});
      return [key,{input,output,word,row:h('label',{class:'mg-row'},h('span',{text:label}),input,output)}];
    }));
    this.switches=new Map(SWITCHES.map(([key,label])=>[key,h('button',{type:'button',class:'adt-switch',role:'switch','aria-checked':'false',
      onclick:()=>{this.apply({[key]:!this.settings[key]});this.paintLook();}},h('span',{text:label}),h('i'))]));
    this.groundButtons=new Map(Object.entries(BACKGROUNDS).map(([id,label])=>[id,h('button',{type:'button','aria-pressed':'false',text:label,
      onclick:()=>{this.save.clear=id==='clear';this.apply({background:id});this.paintLook();this.paintShoot();}})]));
    this.toneSelect=h('select',{class:'adt-select adt-select--s','aria-label':'색 보정',onchange:()=>this.apply({tone:this.toneSelect.value})},
      ...Object.entries(TONES).map(([id,label])=>h('option',{value:id,text:label})));
    const rows=keys=>keys.map(key=>this.sliders.get(key).row);
    return h('div',{class:'mg-stack'},
      h('div',{class:'mg-looks',role:'group','aria-label':'연출'},...LOOK_IDS.filter(id=>!LOOKS[id].space).map(id=>this.lookButtons.get(id))),
      this.spaceLighting=h('details',{class:'mg-details'},h('summary',{text:'우주 조명'}),
        h('div',{class:'mg-looks'},...LOOK_IDS.filter(id=>LOOKS[id].space).map(id=>this.lookButtons.get(id)))),
      ...rows(['exposure','environment','key','azimuth','shadow','softness','bloom']),
      this.groundOptions=h('div',{class:'mg-switches'},...this.switches.values()),
      h('hr',{class:'mg-rule'}),
      h('div',{class:'mg-pick'},h('span',{text:'배경'}),h('div',{class:'adt-seg',role:'group','aria-label':'배경'},...this.groundButtons.values())),
      h('label',{class:'mg-pick'},h('span',{text:'색 보정'}),this.toneSelect),
      ...rows(['fov','depth']),
      h('div',{class:'mg-actions'},h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s',text:'연출 초기화',onclick:()=>this.resetLook()})));
  }
  buildSave(){
    const h=this.h.bind(this);
    const seg=(label,options,read,write)=>{
      const buttons=new Map(Object.entries(options).map(([id,item])=>[id,h('button',{type:'button','aria-pressed':'false',text:item.label??item,
        onclick:()=>{write(id);this.paintSave();}})]));
      return {buttons,read,node:h('div',{class:'mg-pick'},h('span',{text:label}),h('div',{class:'adt-seg',role:'group','aria-label':label},...buttons.values()))};
    };
    const pick=(label,key)=>{
      const select=h('select',{class:'adt-select adt-select--s','aria-label':label,onchange:()=>{this.save[key]=select.value;this.paintSave();}});
      return {select,node:h('label',{class:'mg-pick'},h('span',{text:label}),select)};
    };
    this.stillPick=pick('이미지','still');
    this.filmPick=pick('영상','film');
    this.secondsPick=pick('길이','seconds');
    this.secondsPick.select.append(...[6,8,12,16].map(value=>h('option',{value,text:`${value}초 한 바퀴`})));
    this.saveSegs=[
      seg('품질',STILL_QUALITY,()=>this.save.stillQuality,id=>{this.save.stillQuality=id;}),
      seg('품질',FILM_QUALITY,()=>this.save.filmQuality,id=>{this.save.filmQuality=id;}),
    ];
    this.filmButton=h('button',{type:'button',class:'adt-btn adt-btn--s',disabled:true,'data-sound':'ui.on',onclick:()=>void this.saveFilm()},this.icon('play'),h('span',{text:'회전 영상 저장'}));
    this.stillButton=h('button',{type:'button',class:'adt-btn adt-btn--s',disabled:true,'data-sound':'ui.shutter',onclick:()=>void this.saveStill()},this.icon('camera'),h('span',{text:'이미지 저장'}));
    const field=(label,entries,change)=>{
      const select=h('select',{class:'adt-select adt-select--s','aria-label':label,onchange:()=>change(select.value)},
        ...entries.map(([value,text])=>h('option',{value,text})));
      return {select,node:h('label',{class:'mg-pick'},h('span',{text:label}),select)};
    };
    this.modes=seg('촬영 방식',MODES,()=>this.mode,id=>{
      this.mode=id;this.fillPorts();
      if(id==='flight'&&this.from.select.value){
        this.apply({...weatherLook(this.settings),landscape:'apron'});
        this.paintLook();
      }
      this.paintShoot();this.previewPort();
    });
    this.modes.node.className='mg-tabs';
    this.scenePick=field('배경',[...Object.entries(LANDSCAPES),...['hangar','hangar_night','neon','tunnel'].map(key=>[key,LOOKS[key].label])],landscape=>{
      if(LOOKS[landscape]&&landscape!=='studio'){this.chooseLook(landscape);return;}
      const setup=landscape==='studio'?{...lookSettings('studio'),background:'look'}:weatherLook({...this.settings,neon:false});
      this.lookChosen=true;
      this.apply({...setup,landscape});this.paintLook();this.paintShoot();this.previewPort();
    });
    this.spaceGroup=h('optgroup',{label:'우주'},...Object.keys({...SPACE_LOOKS,orbit:true}).map(value=>
      h('option',{value,text:LOOKS[value].label})));
    this.scenePick.select.append(this.spaceGroup);
    this.spaceRegion=field('지구 지역',Object.entries(SPACE_REGIONS).map(([id,[label]])=>[id,label]),
      spaceRegion=>this.apply({spaceRegion}));
    const adjust=(key,label,min,max,unit)=>{
      const output=h('output');
      const input=h('input',{type:'range',min,max,step:1,'aria-label':label,oninput:()=>{
        this.apply({[key]:Number(input.value)});output.textContent=input.value+unit;
      }});
      return {key,unit,input,output,row:h('label',{class:'mg-row'},h('span',{text:label}),input,output)};
    };
    this.skyControls=[adjust('horizon','배경 높이',-40,40,'%'),adjust('skyRoll','배경 기울기',-90,90,'°'),
      adjust('starLight','별빛',0,150,'%'),adjust('cloudCover','구름 농도',0,100,'%')];
    this.spaceHint=h('small',{class:'mg-hint'});
    this.spaceTools=h('div',{class:'mg-stack mg-space',hidden:true},this.spaceRegion.node,
      ...this.skyControls.map(slider=>slider.row),this.spaceHint);
    this.buildWeather();
    this.altitude=field('고도',[150,400,900,1600].map(m=>[m,m+' m']),value=>this.apply({altitude:Number(value)}));
    this.from=field('출발지',[],()=>{this.fillPorts();this.setPlacement('gate:'+this.departGate.select.value);this.previewPort();});
    this.to=field('도착지',[],()=>{this.fillPorts();this.paintShoot();});
    this.departGate=field('출발 주기장',[],()=>{
      if(this.mode!=='flight'&&this.placement.select.value==='taxi')return this.setPlacement('taxi');
      this.setPlacement('gate:'+this.departGate.select.value);
    });
    this.arriveGate=field('도착 주기장',[],()=>{});
    this.placement=field('촬영 위치',[],value=>this.setPlacement(value));
    this.taxiRange=h('input',{type:'range',min:0,max:100,step:.1,'aria-label':'지상 이동 위치',oninput:()=>{
      const move=this.stage.scenery.move;if(move?.action!=='taxi')return;
      move.paused=true;move.metres=Number(this.taxiRange.value)*move.path.length/100;
      this.stage.scenery.fly(0,this.stage.facing,this.settings);
      this.stage.dirty=true;this.paintTaxi(move);
    }});
    this.taxiPlay=h('button',{type:'button',class:'adt-btn adt-btn--s',onclick:()=>{
      const move=this.stage.scenery.move;if(move?.action!=='taxi')return;
      if(move.metres>=move.path.length){move.metres=0;move.paused=false;}
      else move.paused=!move.paused;
      if(!move.paused&&!this.settings.taxi)this.setMotion({taxi:4});
      this.paintTaxi(move);
    }});
    this.taxiTools=h('div',{class:'mg-taxi',hidden:true},this.taxiLabel=h('span'),this.taxiRange,this.taxiPlay);
    this.panorama=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'버티포트 전경',onclick:()=>this.stage?.framePort()});
    this.retryPorts=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'다시 시도',onclick:()=>this.loadPorts()});
    this.mapStatus=h('small',{class:'mg-hint'});
    this.journeySize=field('영상 크기',FILM_SIZES.map(size=>[size.id,size.label]),value=>{
      this.save.journey=value;this.keep();
    });
    this.journeySize.select.value=this.save.journey;
    this.shotList=h('ol',{class:'mg-shots'});
    this.flightHint=h('div',{class:'mg-hint'});
    this.generate=h('button',{class:'adt-btn mg-submit',type:'button',onclick:()=>void this.saveJourney()},
      this.icon('download'),h('span',{text:'영상 생성'}));
    this.flight=h('div',{class:'mg-stack'},this.journeySize.node,this.flightHint,this.shotList,this.generate);
    this.anglePick=field('촬영 시점',CAPTURES,angle=>{
      this.save.view=angle;
      if(!['current','six'].includes(angle))this.view(angle==='three_quarter'?'home':angle);
      this.paintShoot();
    });
    this.clearButton=h('button',{type:'button',class:'adt-switch mg-cutout',role:'switch',
      onclick:()=>{
        this.save.clear=!(this.save.clear||this.settings.background==='clear');
        if(this.settings.background==='clear'){this.apply({background:'look'});this.paintLook();}
        this.keep();this.paintShoot();
      }},
      h('span',{text:'배경 제거'}),h('span',{class:'mg-alpha',title:'투명 PNG'}),h('i'));
    this.backgroundDetail=h('button',{type:'button',class:'adt-switch mg-detail',role:'switch',
      onclick:()=>{this.save.detail=!this.save.detail;this.keep();this.paintShoot();}},h('span',{text:'배경 정밀 렌더링'}),h('i'));
    this.detailHint=h('small',{class:'mg-hint',text:'가까운 건물은 또렷하게, 먼 풍경은 날씨와 거리에 맞춰 자연스럽게 표현합니다. 저장 시간이 길어집니다.'});
    this.captureNote=h('div',{class:'mg-hint'});
    this.guideButton=h('button',{type:'button',class:'adt-switch mg-detail',role:'switch',onclick:()=>{
      this.save.guides=!this.save.guides;
      if(this.stage)this.stage.guidesEnabled=this.save.guides;
      this.showGuide(null,true);this.keep();this.paintShoot();
    }},h('span',{text:'중앙 안내선 및 자동 맞춤'}),h('i'));
    this.photo=h('div',{class:'mg-stack'},this.anglePick.node,this.stillPick.node,this.saveSegs[0].node,this.guideButton,this.clearButton,
      this.backgroundDetail,this.detailHint,this.captureNote,this.stillButton);
    this.recordButton=h('button',{class:'adt-btn mg-submit',type:'button',onclick:()=>this.toggleRecording()});
    this.video=h('div',{class:'mg-stack'},h('div',{class:'mg-hint',text:'현재 시점과 동작만 녹화, 조작 화면 제외'}),this.recordButton,
      h('details',{class:'mg-details'},h('summary',{text:'회전 영상'}),h('div',{class:'mg-stack'},
        this.filmPick.node,this.secondsPick.node,this.saveSegs[1].node,this.filmButton)));
    this.fillPorts();
    return h('div',{class:'mg-stack mg-shoot'},this.modes.node,this.scenePick.node,this.spaceTools,this.from.node,this.placement.node,this.departGate.node,this.taxiTools,this.to.node,this.arriveGate.node,this.panorama,this.retryPorts,
      this.weatherPick.node,this.altitude.node,this.mapStatus,h('hr',{class:'mg-rule'}),this.photo,this.video,this.flight);
  }
  fillPorts(){
    const fill=(control,items)=>{
      const previous=control.select.value;
      control.select.replaceChildren(...items.map(p=>this.h('option',{value:p.id,text:p.name??p.id})));
      control.select.value=(items.find(p=>p.id===previous)??items[0])?.id??'';
      control.select.disabled=!items.length;
    };
    const links=this.network?.reachable,flight=this.mode==='flight';
    fill(this.from,this.ports.filter(p=>!flight||links?.[p.id]?.length));
    const origin=this.from.select.value;
    fill(this.to,this.ports.filter(p=>links?.[origin]?.includes(p.id)));
    for(const [port,gate] of [[this.from,this.departGate],[this.to,this.arriveGate]]){
      fill(gate,this.ports.find(p=>p.id===port.select.value)?.layout.gates??[]);
    }
    const layout=this.ports.find(p=>p.id===origin)?.layout;
    fill(this.placement,layout?[
      ...layout.gates.map(g=>({id:'gate:'+g.id,name:'GATE '+g.id})),
      ...layout.fatos.map(f=>({id:'pad:'+f.id,name:'FATO '+f.id})),
      ...(this.to.select.value?[{id:'taxi',name:'지상 이동'}]:[]),
    ]:[]);
  }
  setPlacement(value){
    const scenery=this.stage?.scenery;
    if(!scenery)return;
    this.motionRequest=null;scenery.move=null;
    this.placement.select.value=value;
    scenery.pad=value.startsWith('pad:')?value.slice(4):null;
    if(value.startsWith('gate:'))this.departGate.select.value=value.slice(5);
    scenery.gate=this.departGate.select.value;
    if(this.settings.landscape==='apron'&&scenery.site){
      scenery.location(scenery.site);
      scenery.fly(0,this.stage.facing,this.settings);
      if(value==='taxi')return this.motionAction('taxi',{taxi:4,light:true,rpm:.2});
      this.setMotion({taxi:0,ground:true});
    }
    this.paintShoot();
  }
  paintTaxi(move){
    const end=move.metres>=move.path.length;
    const label=end?'다시 재생':move.paused?'재생':'일시정지';
    if(this.taxiPlay.textContent!==label)this.taxiPlay.textContent=label;
    const progress=Math.round(move.metres/move.path.length*1000)/10;
    if(Number(this.taxiRange.value)!==progress)this.taxiRange.value=String(progress);
    const title=this.departGate.select.value+' → '+move.fato;
    if(this.taxiLabel.textContent!==title)this.taxiLabel.textContent=title;
  }
  async loadPorts(){
    if(!this.listPorts)return;
    this.retryPorts.hidden=true;
    try{
      const [sites,network]=await Promise.allSettled([this.listPorts(),this.flightOptions?.()]);
      if(!this.root)return;
      this.network=network.value;
      this.ports=(sites.value?.vertiports??[]).filter(p=>p.id&&p.layout?.frame&&p.layout.platform?.corners_m?.length>=3
        &&p.layout.gates?.length&&p.layout.fatos?.length&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude));
      this.fillPorts();this.paintShoot();this.previewPort();
    }catch{
      if(this.root)this.paintShoot();
    }
  }
  previewPort(){
    this.mapRequest?.abort();
    const scenery=this.stage?.scenery,site=this.ports.find(p=>p.id===this.from.select.value);
    if(!scenery?.visible||!site||this.settings.landscape==='clouds'||!this.active||this.job)return;
    const request=this.mapRequest=new AbortController();
    if(scenery.site!==site||scenery.gate!==this.departGate.select.value){
      this.motionRequest=null;scenery.move=null;
    }
    scenery.gate=this.departGate.select.value;
    if(!scenery.move&&!this.motionRequest&&this.placement.select.value==='taxi'){
      this.placement.select.value='gate:'+scenery.gate;
      this.paintShoot();
    }
    scenery.location(site);this.paintAvailability();
    this.mapStatus.hidden=this.mode==='flight';this.mapStatus.textContent='배경 준비 중';
    this.mapReady=scenery.prepare([site],request.signal,fraction=>{
      if(!request.signal.aborted)this.mapStatus.textContent=`배경 준비 중 ${Math.round(fraction*100)}%`;
    }).then(()=>{
      if(request.signal.aborted)return;
      const data=scenery.photos.get(site);
      this.mapStatus.textContent=data?.buildings?'브이월드 정밀 3D 건물':data?.terrain?.hasPhotos?'브이월드 항공사진, 건물 자료 없음':'배경 자료 수신 실패';
      this.mapStatus.hidden=this.mode==='flight'&&Boolean(data?.buildings);
      this.credit();this.paintAvailability();
    }).catch(error=>{if(!request.signal.aborted){this.mapStatus.textContent=error.message;this.retryPorts.hidden=false;}});
  }
  paintShoot(){
    this.paintWipers();
    const h=this.h.bind(this),flight=this.mode==='flight',photo=this.mode==='photo';
    const studio=this.settings.landscape==='studio',sky=this.settings.landscape==='clouds';
    this.photo.hidden=!photo;this.video.hidden=this.mode!=='record';this.flight.hidden=!flight;
    for(const [id,button] of this.modes.buttons){
      button.setAttribute('aria-pressed',String(this.mode===id));button.disabled=Boolean(this.recording);
    }
    const look=LOOKS[this.settings.look],set=look?.space?this.settings.look:look?.set;
    this.spaceTools.hidden=!studio||!look?.skySet||flight||this.settings.background!=='look';
    if(!this.spaceTools.hidden){
      this.spaceRegion.node.hidden=this.settings.look==='galaxy';
      this.spaceRegion.select.value=regionFor(this.settings);
      for(const {key,unit,input,output,row} of this.skyControls){
        row.hidden=key==='cloudCover'&&this.settings.look==='galaxy';
        input.value=String(this.settings[key]);output.textContent=input.value+unit;
      }
      const sky=this.stage?.space;
      this.spaceHint.textContent=sky?.pending?'우주 배경 준비 중':sky?.error?'우주 배경 자료가 없어 별 배경을 표시합니다.':
        this.settings.look==='aurora'?'오로라는 촬영용 연출입니다.':'';
      this.spaceHint.hidden=!this.spaceHint.textContent;
    }
    this.scenePick.node.hidden=flight;
    this.scenePick.select.value=studio&&set?set:this.settings.landscape==='city'&&this.settings.neon?'neon':this.settings.landscape;
    this.from.node.hidden=!flight&&(studio||sky);this.to.node.hidden=!flight;
    this.weatherPick.node.hidden=this.weatherButton.hidden=studio&&!flight;this.paintWeather();
    this.altitude.node.hidden=flight||this.settings.landscape!=='city';this.altitude.select.value=String(this.settings.altitude);
    const apron=!flight&&this.settings.landscape==='apron',move=this.stage?.scenery?.move;
    this.placement.node.hidden=!apron;
    this.departGate.node.hidden=!flight&&!(apron&&this.placement.select.value==='taxi');
    this.taxiTools.hidden=!apron||move?.action!=='taxi';
    if(!this.taxiTools.hidden)this.paintTaxi(move);
    this.arriveGate.node.hidden=!flight;
    this.panorama.hidden=flight||this.settings.landscape!=='apron';
    this.retryPorts.hidden=this.from.node.hidden||Boolean(this.ports.length&&(!flight||this.network));
    this.mapStatus.hidden=flight||this.from.node.hidden||!this.mapStatus.textContent;
    this.clearButton.setAttribute('aria-checked',String(this.save.clear||this.settings.background==='clear'));
    this.backgroundDetail.hidden=studio||this.settings.background!=='look'||this.save.clear;
    this.backgroundDetail.setAttribute('aria-checked',String(this.save.detail));
    this.detailHint.hidden=this.backgroundDetail.hidden||!this.save.detail;
    const six=this.save.view==='six';
    this.guideButton.setAttribute('aria-checked',String(this.save.guides));
    this.captureNote.textContent=six?'정면, 후면, 좌우, 상하 PNG 6장 (ZIP)':this.save.clear||this.settings.background==='clear'?'투명 배경 PNG':'PNG';
    const photoLabel=six?'6면 저장':'이미지 저장';
    this.shutter.setAttribute('aria-label',photoLabel);this.shutter.title=photoLabel;
    this.shutter.hidden=!this.panelsHidden||!photo;
    this.stillButton.replaceChildren(this.icon('camera'),h('span',{text:photoLabel}));
    const recordLabel=this.recording?'녹화 종료':'녹화 시작';
    this.recordButton.replaceChildren(this.icon(this.recording?'stop':'record'),h('span',{text:recordLabel}));
    const primary=photo?photoLabel:flight?'영상 생성':recordLabel;
    this.saveButton.replaceChildren(this.icon(photo?'camera':flight?'download':this.recording?'stop':'record'),h('span',{text:primary}));
    this.saveButton.setAttribute('data-sound',photo?'ui.shutter':this.recording?'ui.off':'ui.on');
    this.saveButton.onclick=()=>photo?void this.saveStill():flight?void this.saveJourney():this.toggleRecording();
    this.shots=this.facts?flightShots(this.asset?.group,this.facts.motion):[];
    const total=this.shots.reduce((n,shot)=>n+shot.seconds,0);
    this.shotList.replaceChildren(...this.shots.map(shot=>h('li',{},h('span',{text:shot.label}),h('time',{text:shot.seconds+' s'}))));
    this.flightError=!total?'비행체 모델 선택':!this.from.select.value||!this.to.select.value?'연결된 버티포트 없음':this.from.select.value===this.to.select.value?'서로 다른 출발지와 도착지 선택':'';
    this.flightHint.textContent=this.flightError||`전체 ${total}초, 구간 ${this.shots.length}개 (MP4, ZIP)`;
    this.shotList.hidden=Boolean(this.flightError);
    this.paintAvailability();
  }
  paintAvailability(){
    const ready=Boolean(this.stage&&this.facts)&&!this.job;
    const scenery=this.stage?.scenery;
    const waiting=this.stage?.space?.pending&&this.settings.background==='look'||scenery?.visible&&(this.settings.landscape==='apron'&&!scenery.port||
      this.settings.landscape==='city'&&!scenery.terrain);
    this.panorama.disabled=!ready||waiting;
    this.saveButton.disabled=!ready||(this.mode==='flight'?Boolean(this.flightError):waiting&&!this.recording);
    this.generate.disabled=!ready||Boolean(this.flightError);
    this.shutter.disabled=this.stillButton.disabled=this.filmButton.disabled=!ready||waiting||Boolean(this.recording);
    this.recordButton.disabled=!ready||waiting&&!this.recording;
    this.variantSelect.disabled=Boolean(this.job||this.recording);
    this.centerButton.disabled=this.panButton.disabled=!ready||Boolean(this.stage?.seatView);
    this.panelButton.disabled=Boolean(this.job||this.recording);
    this.list.inert=Boolean(this.job||this.recording);
    this.panels.root.inert=this.toolsRow.inert=Boolean(this.job);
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
    }catch(error){
      this.index=null;this.list.replaceChildren(this.h('p',{class:'adt-empty',text:'모델 목록 수신 실패',title:String(error?.message??'')}),
        this.h('div',{class:'mg-actions'},this.h('button',{type:'button',class:'adt-btn adt-btn--s',text:'다시 시도',onclick:()=>void this.loadIndex().then(()=>this.pickFirst())})));
      return;
    }
    const counts=groupCounts(this.index),total=this.index.assets.length;
    this.groupSelect.replaceChildren(this.h('option',{value:ALL,text:`전체 ${total}`}),
      ...this.index.groups.map(id=>this.h('option',{value:id,text:`${GROUP_LABELS[id]??id} ${counts[id]}`})));
    // A Library of one group has nothing to choose between.
    this.groupSelect.hidden=this.index.groups.length<2;
    this.panels.setMeta('models',`${total}종`);
    this.paintList();
    this.pickFirst();
  }
  pickFirst(){
    const asset=firstAsset(this.index,this.wanted);
    if(asset)void this.select(asset.id,this.wantedVariant);
  }
  paintList(){
    if(!this.index)return;
    const h=this.h.bind(this),groups=listGroups(this.index,{query:this.query,group:this.group});
    this.tiles=new Map();
    if(!groups.length){this.list.replaceChildren(h('p',{class:'adt-empty',text:'맞는 모델 없음'}));return;}
    this.list.replaceChildren(...groups.map(group=>{
      const nodes=[];let set=null;
      for(const asset of group.assets){
        if((asset.set??null)!==set){set=asset.set??null;if(set)nodes.push(h('p',{class:'mg-set',text:set}));nodes.push(h('div',{class:'mg-tiles'}));}
        else if(!nodes.length)nodes.push(h('div',{class:'mg-tiles'}));
        nodes[nodes.length-1].append(this.tile(asset));
      }
      return h('section',{class:'mg-group'},h('div',{class:'mg-group__head'},h('h3',{class:'adt-section-title',text:group.label}),
        h('span',{class:'mg-group__count',text:String(group.assets.length)})),...nodes);
    }));
    this.paintCurrent();
  }
  tile(asset){
    const h=this.h.bind(this);
    const picture=h('span',{class:'mg-tile__picture'},asset.thumbnail?h('img',{src:asset.thumbnail,alt:'',loading:'lazy',decoding:'async',draggable:'false'}):this.icon('cube',22));
    const button=h('button',{type:'button',class:'mg-tile',title:asset.title,'data-asset':asset.id,'data-sound':'ui.tick',onclick:()=>void this.select(asset.id)},
      picture,h('span',{class:'mg-tile__name',text:asset.title}));
    this.tiles.set(asset.id,button);
    return button;
  }
  paintCurrent(){
    for(const [id,button] of this.tiles??[]){
      if(id===this.asset?.id)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
    }
  }

  // ---- choosing a model ----
  async select(id,variantId=null){
    if(this.job||this.recording)return;
    const asset=this.index?.assets.find(item=>item.id===id);if(!asset)return;
    const variant=findVariant(asset,variantId);
    const noFlight=asset.group==='satellite'||(asset.group==='lab'&&!asset.ready);
    if(noFlight&&this.mode==='flight')this.mode='photo';
    this.modes.buttons.get('flight').hidden=noFlight;
    if(asset.group==='satellite')this.scenePick.select.prepend(this.spaceGroup);
    else this.scenePick.select.append(this.spaceGroup);
    this.asset=asset;this.variant=variant;this.facts=null;this.sound.setModel(null);
    // Each model starts at rest: rotors still and lifting, doors shut, nobody aboard, seen from outside.
    this.motionRequest=null;
    if(this.stage?.scenery)this.stage.scenery.move=null;
    this.settings={...this.settings,...POSE_SETTINGS};
    if(this.seatSelect)this.seatSelect.value='out';
    this.nameNode.textContent=asset.title;this.nameNode.title=asset.title;
    this.variantSelect.replaceChildren(...asset.variants.map(item=>this.h('option',{value:item.id,text:item.label})));
    this.variantSelect.value=variant.id;this.variantSelect.hidden=asset.variants.length<2;
    this.paintCurrent();this.paintInfo();this.credit();this.keep();
    if(!this.stage)return;
    if(!this.lookChosen&&this.settings.landscape==='studio'){
      const look=lookForGroup(asset.group);
      if(look!==this.settings.look){this.settings={...this.settings,...lookSettings(look)};this.stage.set(this.settings);this.paintLook();}
    }
    this.stage.set(this.settings);
    this.setStatus(`${asset.title} 수신 중`,{progress:0});
    this.paintTools();
    try{
      // the figures people walk aboard as: the library's own passengers
      this.stage.people=(this.index?.assets??[]).filter(item=>/^aerodt_person_\d+$/.test(item.id)).map(item=>item.variants[0]?.uri).filter(Boolean);
      const facts=await this.stage.load(asset,variant,share=>{if(this.asset===asset&&this.variant===variant)this.setStatus(`${asset.title} 수신 중`,{progress:share});});
      if(!facts||this.asset!==asset||this.variant!==variant)return;
      this.facts=facts;this.sound.setModel(asset,facts);
      const clip=facts.clips.includes('idle')?'idle':facts.clips[0]??null;
      this.clipSelect.replaceChildren(...facts.clips.map(name=>this.h('option',{value:name,text:name})));
      if(clip){this.clipSelect.value=clip;this.stage.setClip(clip,false);}
      this.seatSelect.replaceChildren(this.h('option',{value:'out',text:'바깥'}),...facts.motion.views.map(view=>this.h('option',{value:view.id,text:view.label})));
      this.motionPresets();this.setStatus();this.paintInfo();this.paintTools();this.paintShoot();
      this.previewPort();
    }catch(error){
      if(this.asset!==asset||this.variant!==variant)return;
      this.setStatus(`${asset.title} 수신 실패`,{tone:'danger',action:['다시 시도',()=>void this.select(asset.id,variant.id)],detail:error?.message});
    }
  }
  paintInfo(){
    const h=this.h.bind(this),asset=this.asset,variant=this.variant;if(!asset||!variant)return;
    this.panels.setTitle('info',asset.title);
    const rights=asset.rights??{};
    const rows=[
      ['크기',this.facts?formatSize(this.facts.size):asset.extent_m?`${asset.extent_m} m`:'—'],
      ['삼각형',formatCount(variant.triangles)],
      ['재질',formatCount(variant.materials)],
      ['파일',formatBytes(variant.bytes)],
      ['묶음',GROUP_LABELS[asset.group]??asset.group],
      ['출처',rights.credit||asset.provider||'—'],
      ['조건',rights.label||'—'],
    ];
    const chip=h('span',{class:'adt-chip','data-tone':asset.public?'ok':'idle',text:asset.public?'공개 후보':'내부 전용'});
    this.infoList.replaceChildren(...rows.flatMap(([name,value])=>[h('dt',{text:name}),h('dd',{text:value,title:value})]),h('dt',{text:'공개'}),h('dd',{},chip));
    this.downloadLink.hidden=!asset.public;
    if(asset.public){this.downloadLink.href=variant.uri;this.downloadLink.setAttribute('download',fileName(asset,[variant.id],'glb'));}
    const terms=rights.attribution||rights.url;
    this.termsLink.hidden=!terms;if(terms)this.termsLink.href=terms;
  }
  paintTools(){
    const facts=this.facts;
    this.rotorButton.hidden=!(facts?.rotors>0);this.playButton.hidden=this.clipSelect.hidden=!(facts?.clips.length>0);
    this.turnButton.setAttribute('aria-pressed',String(this.settings.turntable));
    this.rotorButton.setAttribute('aria-pressed',String(this.settings.rpm>0));this.paintMotion();
    const playing=Boolean(this.stage?.playing);
    this.playButton.setAttribute('aria-pressed',String(playing));this.playButton.replaceChildren(this.icon(playing?'pause':'play'));
    this.paintAvailability();
  }
  toggle(key){this.apply({[key]:!this.settings[key]});this.paintTools();}
  togglePlay(){if(!this.stage)return;this.stage.setPlaying(!this.stage.playing);this.paintTools();}
  credit(){
    if(!this.active||!this.asset)return;
    const rights=this.asset.rights??{};
    showCredits(this.document,PAGE,{lines:[
      {label:[this.asset.title,rights.credit,rights.label].filter(Boolean).join(', '),url:rights.url||rights.attribution||undefined},
      ...(this.stage?.scenery?.visible?[{label:'공간정보 오픈플랫폼 브이월드',url:'https://www.vworld.kr'}]:[]),
      ...(this.stage?.space?.mesh.visible?[
        ...(this.settings.look==='galaxy'?[]:[{label:'NASA Earth Observatory, Blue Marble and Black Marble',url:'https://science.nasa.gov/earth/'}]),
        {label:'NASA SVS, Deep Star Maps 2020, ESA/Gaia/DPAC',url:'https://svs.gsfc.nasa.gov/4851/'},
        ...(this.settings.look==='moonrise'?[{label:'CesiumJS, Moon',url:'https://cesium.com/'}]:[])]:[]),
      ...(this.stage?.scenery?.visible&&this.stage.scenery.night?.visible?
        [{label:'© OpenStreetMap contributors (ODbL)',url:'https://www.openstreetmap.org/copyright'}]:[]),
      ...(this.stage?.scenery?.visible&&this.stage.scenery.terrain?.credit?[{label:this.stage.scenery.terrain.credit}]:[]),
      {label:'three.js (MIT)',url:'https://threejs.org/'}]});
  }

  // ---- 연출 ----
  apply(changes){
    if(changes.landscape&&changes.landscape!==this.settings.landscape&&this.stage?.scenery){
      this.motionRequest=null;this.stage.scenery.move=null;
    }
    this.settings={...this.settings,...changes};
    this.stage?.set(this.settings);this.keep();
    if('look' in changes||'background' in changes)this.credit();
    if('rpm' in changes||'tilt' in changes)this.sound.show({rpm:this.settings.rpm,tilt:this.settings.tilt});
  }
  chooseLook(id){
    this.lookChosen=true;
    const sky=LOOKS[id]?.skySet;
    this.apply(id==='neon'?{...weatherLook({time:'night',weather:'clear',neon:true}),landscape:'city',altitude:150}
      :{...lookSettings(id),landscape:'studio',background:'look',
        ...(sky?{horizon:sky.horizon,skyRoll:sky.roll}:{})});
    this.paintLook();this.paintShoot();this.previewPort();
  }
  resetLook(){
    const look=this.asset?lookForGroup(this.asset.group):DEFAULT_SETTINGS.look;
    this.lookChosen=false;this.apply({...DEFAULT_SETTINGS,...lookSettings(look),turntable:this.settings.turntable,...Object.fromEntries(Object.keys(POSE_SETTINGS).map(key=>[key,this.settings[key]]))});
    this.paintLook();this.paintShoot();
  }
  paintLook(){
    const settings=this.settings;
    const space=Boolean(LOOKS[settings.look]?.space);
    this.groundOptions.hidden=space;
    this.spaceLighting.open=space;
    for(const [id,button] of this.lookButtons)button.setAttribute('aria-pressed',String(id===settings.look));
    for(const [key,{input,output,word}] of this.sliders){input.value=String(settings[key]);output.textContent=word(Number(settings[key]));}
    for(const [key,button] of this.switches)button.setAttribute('aria-checked',String(Boolean(settings[key])));
    for(const [id,button] of this.groundButtons)button.setAttribute('aria-pressed',String(id===settings.background));
    this.toneSelect.value=settings.tone;
  }
  keep(){
    const settings=Object.fromEntries(Object.entries(this.settings).filter(([key])=>key!=='turntable'&&!(key in POSE_SETTINGS)));
    remember(this.storage,{asset:this.asset?.id??null,variant:this.variant?.id??null,settings,lookChosen:this.lookChosen,save:this.save});
  }

  // ---- the stage ----
  async boot(){
    if(this.stage||this.booting)return;
    this.booting=true;this.setStatus('3D 엔진 준비 중');
    try{
      const parts=await this.runtime();
      if(!this.root)return;
      this.stage=await this.makeStage({parts,host:this.scene,window:this.window,document:this.document,handheld:this.handheld});
      this.stage.guidesEnabled=this.save.guides;
      this.stage.onGuide=(lock,immediate)=>this.showGuide(lock,immediate);
      this.stage.onTaxi=move=>this.paintTaxi(move);
      this.stage.onSpace=()=>{if(this.root){this.paintShoot();this.credit();}};
      this.stage.onTouchdown=sink=>{if(this.active)this.sound.touchdown(sink);};
      // Opened with ?diagnostics (as the map is), the page can be reached by a check: globalThis.aerodtLibrary.
      if(new URLSearchParams(this.window.location?.search??'').has('diagnostics'))this.window.aerodtLibrary=this;
      this.stage.setTheme(currentTheme(this.document));this.stage.set(this.settings);
      this.measure();
      if(this.active)this.stage.start();
      this.setStatus();
      if(this.asset)await this.select(this.asset.id,this.variant?.id);
    }catch(error){
      this.setStatus('3D 엔진 수신 실패',{tone:'danger',action:['다시 시도',()=>void this.boot()],detail:error?.message});
    }finally{this.booting=false;}
  }
  // The view's size, and how much of it the open panels cover on each side. On a phone held upright the panels are one
  // sheet along the foot (shell/scene_panels.js sheet()): the model is framed into the room between the scene's tools
  // and the sheet. On a phone on its side a panel along the foot is kept clear of as well.
  measure(){
    if(!this.stage||!this.root||this.job||this.recording)return;
    const box=this.scene.getBoundingClientRect();if(box.width<2||box.height<2)return;
    const panels=this.panels,tools=this.toolsRow?.getBoundingClientRect?.();
    // After a rotation, several desktop docks may now occupy one phone sheet.
    // Keep the last active panel without changing the saved desktop choices.
    if(panels.phone?.()&&!this.panelsHidden){
      const open=[...panels.panels.values()].filter(p=>p.open&&!p.toggle.hidden);
      if(open.length>1){
        const keep=open.find(p=>p.id===this.lastPanel)??open.at(-1);
        panels.set(keep.id,true,{save:false});
      }
    }
    this.stage.setSize(box.width,box.height);
    // What a sheet or a dock covers from its top edge down (nothing while it holds no panel).
    const below=node=>{const rect=node.getBoundingClientRect();return rect.height>0?Math.max(0,box.bottom-rect.top+12):0;};
    let changed;
    if(this.panelsHidden){
      changed=this.stage.setInset(0,0,0,0);
    }else if(panels.sheet?.()){
      changed=this.stage.setInset(0,0,tools?.height?Math.max(0,tools.bottom-box.top+12):0,below(panels.root));
    }else{
      const side=name=>panels.root.dataset[name]==='open'?panels.docks[name].getBoundingClientRect().width+12:0;
      changed=this.stage.setInset(side('left'),side('right'),0,panels.docks.bottom.getBoundingClientRect().height?below(panels.docks.bottom):0);
    }
    // A phone's room changes much from one panel to the next: a view the operator has not moved is fitted into it again.
    if(changed)this.stage.refit?.();
    // Where the scene's tools end: the line of what is happening keeps clear of them (model_gallery.css).
    if(tools?.width){
      this.root.style.setProperty('--mg-tools-room',`${Math.ceil(tools.right-box.left+12)}px`);
      this.root.style.setProperty('--mg-tools-bottom',`${Math.ceil(tools.bottom-box.top+8)}px`);
    }
    this.paintSave();
  }
  setStatus(text='',{progress=null,tone=null,action=null,detail=''}={}){
    this.status.hidden=!text;this.statusText.textContent=text;this.statusText.title=detail??'';
    if(tone)this.status.dataset.tone=tone;else delete this.status.dataset.tone;
    this.statusBar.hidden=progress===null;
    if(progress!==null)this.statusFill.style.width=`${Math.round(Math.min(Math.max(progress,0),1)*100)}%`;
    this.statusButton.hidden=!action;
    if(action){this.statusButton.textContent=action[0];this.statusButton.onclick=action[1];}
  }

  // ---- 저장 ----
  paintSave(){
    const box=this.scene?.getBoundingClientRect?.()??{width:1920,height:1080},ratio=Math.min(this.window?.devicePixelRatio||1,2);
    this.stillSizes=stillSizes((box.width||1920)*ratio,(box.height||1080)*ratio);
    const fill=(select,options,value)=>{
      select.replaceChildren(...options.map(item=>this.h('option',{value:item.id,text:item.id.startsWith('view')?`${item.label} ${item.width} × ${item.height}`:item.label})));
      select.value=options.some(item=>item.id===value)?value:options[0].id;
    };
    fill(this.stillPick.select,this.stillSizes,this.save.still);fill(this.filmPick.select,FILM_SIZES,this.save.film);
    this.secondsPick.select.value=String(this.save.seconds);
    for(const {buttons,read} of this.saveSegs)for(const [id,button] of buttons)button.setAttribute('aria-pressed',String(id===read()));
    this.keep?.();
  }
  download(blob,name){
    const url=URL.createObjectURL(blob),link=this.h('a',{href:url,download:name});
    this.root.append(link);link.click();link.remove();
    this.window.setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  // One picture or one film at a time. While it is drawn the view is covered and the foot says how far along it is.
  async runJob(label,work){
    if(this.job||this.recording||!this.stage||!this.facts)return null;
    const abort=new AbortController();this.job=abort;
    this.cover.hidden=false;this.paintTools();
    const progress=(share,step)=>this.setStatus(`${DIRECTIONS.find(([id])=>id===step)?.[1]??step??label} ${Math.round(share*100)}%`,{progress:share,action:['취소',()=>abort.abort()]});
    progress(0);
    try{
      const result=await work({signal:abort.signal,onProgress:progress});
      abort.signal.throwIfAborted();
      this.setStatus();return result;
    }catch(error){
      if(error?.name==='AbortError')this.setStatus();
      else this.setStatus(error.message||`${label} 실패`,{tone:'danger',action:['닫기',()=>this.setStatus()],detail:error?.message});
      return null;
    }finally{this.job=null;this.cover.hidden=true;if(this.root){this.paintTools();this.measure();}}
  }
  async saveStill(){
    const size=this.stillSizes.find(item=>item.id===this.save.still)??this.stillSizes[0],quality=STILL_QUALITY[this.save.stillQuality]??STILL_QUALITY.fine;
    const asset=this.asset,{view,clear,detail}=this.save;
    const blob=await this.runJob('이미지 그리는 중',async options=>{
      if(!clear&&this.stage.scenery.visible)await this.mapReady;
      return captureViews(this.stage,{view,clear,detail,width:size.width,height:size.height,samples:quality.samples,...options});
    });
    if(blob)this.download(blob,fileName(asset,[this.variant.id,view,`${size.width}x${size.height}`],view==='six'?'zip':'png'));
    return blob;
  }
  async routeFor(from,to,asset){
    if(!from||!to||!this.previewPlan)throw new Error('연결된 버티포트 없음');
    const model=this.network?.visual_models?.find(m=>m.id===asset.id);
    if(asset.group==='lab'&&!model)throw new Error('설계 조건 미충족 또는 이전 저장 버전');
    const {plan}=await this.previewPlan({from_vertiport:from.id,to_vertiport:to.id,
      from_gate:this.departGate.select.value,to_gate:this.arriveGate.select.value,
      passengers:asset.group==='drone'?0:Math.min(2,model?.passenger_capacity??2),
      ...(model?{visual_asset_id:model.id}:{})});
    return flightRoute(from,to,plan);
  }
  async saveJourney(){
    if(this.flightError||this.job||this.recording)return;
    const port=control=>this.ports.find(p=>p.id===control.select.value);
    const from=port(this.from),to=port(this.to);
    const size=FILM_SIZES.find(item=>item.id===this.save.journey)??FILM_SIZES[0];
    const {time,weather,amount,coverage,neon}=this.settings,sky={time,weather,amount,coverage,neon},asset=this.asset;
    this.mapRequest?.abort();
    const blob=await this.runJob('비행 영상 생성 중',async options=>{
      const route=await this.routeFor(from,to,asset);
      options.signal.throwIfAborted();
      return this.stage.journey({...size,asset,route,sky,fps:24,shots:this.shots,loadMuxer:this.muxer,...options});
    });
    if(this.root)this.previewPort();
    if(blob)this.download(blob,fileName(asset,[this.variant.id,from.id,to.id,...(neon?['neon']:[time,weather])],'zip'));
    return blob;
  }
  toggleRecording(){
    if(this.recording){this.stopRecording();return;}
    if(this.job||!this.stage||!this.facts)return;
    const start=Date.now(),asset=this.asset;
    try{
      this.recording=recordCanvas(this.stage.canvas,this.window,(blob,extension)=>{
        this.stopRecording(true);
        if(blob)this.download(blob,fileName(asset,['live',start],extension));
        else this.setStatus('녹화 실패',{tone:'danger'});
      });
      this.stage.recording=true;this.liveBadge.hidden=false;
      const update=()=>{
        const seconds=Math.floor((Date.now()-start)/1000);
        this.liveTime.textContent=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
        this.recordTime=this.window.setTimeout(update,500);
      };
      update();this.setStatus();this.paintShoot();
    }catch(error){this.setStatus(error.message,{tone:'danger'});}
  }
  stopRecording(discard=false){
    if(!this.recording)return;
    this.recording.stop(discard);
    this.window.clearTimeout(this.recordTime);
    this.stage.recording=false;this.liveBadge.hidden=true;
    if(discard){this.recording=null;this.paintShoot();this.measure();}
  }
  async saveFilm(){
    const size=FILM_SIZES.find(item=>item.id===this.save.film)??FILM_SIZES[0],quality=FILM_QUALITY[this.save.filmQuality]??FILM_QUALITY.standard;
    const asset=this.asset,{fps,seconds}=this.save;
    let begun=false;
    const blob=await this.runJob('영상 그리는 중',options=>{begun=true;return this.stage.record({width:size.width,height:size.height,fps:Number(fps),seconds:Number(seconds),
      samples:quality.samples,loadMuxer:this.muxer,...options});});
    // A film that was begun is heard ending as it was heard starting, drawn to its end or cancelled; leaving the
    // page says nothing.
    if(begun&&this.active)soundCue('ui.off',{},this.document);
    if(blob)this.download(blob,fileName(asset,['turntable',this.settings.look,`${size.width}x${size.height}`,`${fps}fps`],'mp4'));
    return blob;
  }

  // ---- lifecycle ----
  // Called again when the theme changes (StudioShell): the studio look's ground follows the theme.
  activate(){
    if(!this.root)return;
    this.stage?.setTheme(currentTheme(this.document));
    if(this.active)return;
    this.active=true;this.credit();this.stage?.start();this.measure();
    if(this.stage?.scenery?.visible)this.previewPort();
  }
  // Off screen it draws nothing.
  deactivate(){
    if(!this.active)return;
    this.showGuide(null,true);
    this.active=false;this.job?.abort();this.stopRecording(true);this.mapRequest?.abort();
    this.stage?.stop();this.sound.close();hideCredits(this.document,PAGE);
  }
  destroy(){
    this.deactivate();this.sound.destroy();this.resizer?.disconnect();this.resizer=null;this.phoneResizer?.disconnect();this.phoneResizer=null;
    this.document.removeEventListener('keydown',this.onKey,true);
    this.stage?.destroy();this.stage=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes)node.remove?.();this.frameNodes=[];
    this.root?.remove();this.root=null;
  }
}
