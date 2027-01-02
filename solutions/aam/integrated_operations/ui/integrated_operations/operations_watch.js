import {choiceWord,observedWeather,sceneLookSetting,weatherDialog} from '../../../../../platform/web/scene_look_settings.js';
import {viewSettingsOf} from '../../../../../platform/web/view_settings.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {updateLoadingLine} from '../../../../../platform/web/loading.js';
import {aircraftState,watchSnapshot,watchSchedule,watchDeck,watchSky,watchStart,hourLight,watchSurfaces,WATCH_WEATHER_KEYS} from './watch_projection.js';
import {skyReadout,weatherReadout} from '../../../../../platform/web/shell/weather_card.js';
import {nearestWeather,weatherSymbol} from '../../../../../platform/web/vertiport_operations.js';
import {WatchClock,WatchSlices,trafficAt,parkedAt,projectTrack,clockText,regionalDay,totalsAt} from './watch_day.js';
import {TrackReader,trackOf} from './watch_tracks.js';
import {WaitReader,delayParts,lateMinutes} from './watch_delay.js';
import {REGIONS,phaseWord,portName,weatherWords} from './watch_words.js';
import {watchOverview} from './watch_overview.js';
import {WatchSide,landingAt,minutesLeft,roomForPanel} from './watch_side.js';
import {portBoard} from './watch_schedule.js';
import {DayCurve,beadPlace,portPresence} from './day_strip.js';
import {aircraftType} from './aircraft_card.js';
import {useSheet} from './watch_sheet.js';
import {displayRows} from '../../../../../platform/web/map_marks.js';
import {occupancyFrom} from '../../../../../platform/web/vertiport_occupancy.js';
import {resourcesOf} from '../../../../../platform/web/vertiport_operations.js';
import {buildElement,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {bottomStrip,button,openMenu,reading,segmented} from '../../../../../platform/web/design_system/parts.js';
import {moreRows,stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {helpWindow} from '../../../../../platform/web/shell/flight_help.js';
import {offerSearch} from '../../../../../platform/web/shell/command_palette.js';
import {isStageOnly} from '../../../../../platform/web/shell/stage_only.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
const {viewRows,mapRows,viewLabel,FLIGHT_KEYS,FLIGHT_VIEWS}=await import(import.meta.url.startsWith('file:')
  ?'../../../../../visualization/web/flight_views.js':'/visualization/flight_views.js');

const base='/api/v1/aam-watch/';
const SPEEDS=[1,5,15,30,60,100];
const stations={seoul:{latitude:37.55,longitude:127},ulsan:{latitude:35.54,longitude:129.3}};
// How long what a notice says has to last before it is put up (ms). A slice of tracks that arrives a moment late,
// tick after tick, put the line up and took it down several times a second: it blinked, and every flip of its
// `hidden` restyled the whole page (the page's `:has(... [hidden])` rules are asked again for any such change;
// 43 flips and 49 whole-page style passes in eight seconds on a phone-like page, 2026-12-17).
export const NOTICE_AFTER_MS=700;
// How long the day waits for the weather it was asked for with (ms).
const WEATHER_WAIT_MS=800;
// How long after its landing an aircraft may still wait for its stand to be left.
const STAND_S=300;
let nextEpoch=-1000000;

async function read(url,signal,cache='no-store'){
  const response=await fetch(url,{cache,signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  if(!response.ok)throw new Error(String(response.status));
  return response.json();
}

const tracks=new TrackReader();
// The server's clock and, unless it is the day already `known`, that day with its tracks. The minute on the clock is
// asked for at once. The page calls this while the loading cover still stands (`ahead`), so that the map is uncovered
// with its aircraft on it.
export async function openWatchDay(signal,known){
  const before=Date.now(),{utc_ms,revision}=await read(base+'clock',signal),after=Date.now();
  const found={utc_ms,revision,before,after};
  if(revision===known)return found;
  // The weather decides the light the map is uncovered in: it comes with the day, unless it takes long.
  const weather=read(base+'weather?region=seoul',signal).catch(()=>null);
  const path=base+revision+'/',day=await read(path+'day',signal,'default');
  const clock=new WatchClock(day.start,day.playback_seconds);
  clock.calibrate(utc_ms,before,after);
  const slices=new WatchSlices(day,(key,request)=>tracks.read(path+key,AbortSignal.any([request,AbortSignal.timeout(12000)])));
  slices.at(clock.seconds(after),after);
  return {...found,day,clock,slices,weather:await Promise.race([weather,new Promise(done=>setTimeout(done,WEATHER_WAIT_MS))])};
}
// The look of this hour in Seoul before the day is there. The map is loaded in the light it will be uncovered in: at night
// other pictures and programs are wanted than by day.
export const hourLook=(look,now=Date.now())=>watchSky(watchStart(look),null,'unknown',now/1000+9*3600,undefined,now);

// What the page gives:
//   frame     the bar and the stage of the map (shell/page_frame.js)
//   views     the views of the followed aircraft (app.js mapViews.actions): views, view, currentView, chase, chaseWay, adjust,
//             photo, film, filmed
//   map       {top, north, flat, isFlat}: how the map is looked at
//   focus(id) goes to an aircraft and follows it, showPort(record, {pressed}) goes to a vertiport
//   readPort(id) -> the stored vertiport, groundAt(lon, lat) -> the height of the ground (m)
//   visit(id) opens the terminal building of a vertiport, visitHeld() -> why not just now, or ''
//   radar() -> a RiskRadar for the card, touch() -> fingers, not a mouse
export class OperationsWatch{
  constructor(options){this.weatherReports={};Object.assign(this,options);}
  start(){
    this.session=new AbortController();
    this.english=readHomeLanguage()==='en';
    const {document}=this,t=this.t=(ko,en)=>this.english?en:ko;
    const stage=this.stage=this.frame?.stage??document.getElementById('map-stage');
    useSheet(document);
    this.overview=watchOverview(document,this.english);stage.append(this.overview.root);
    this.buildRegions();this.buildStrip();this.buildCard();
    this.side=new WatchSide({document,stage,english:this.english,open:roomForPanel(this.window),
      onOpen:()=>this.paintBar(),onAircraft:id=>this.step(()=>this.choose({aircraft:id})),onPort:id=>this.step(()=>this.openPort(id)),
      onBack:()=>this.goBack(),follow:on=>{
        if(!on){this.globe.stopTracking();return;}
        this.focus(this.chosen?.aircraft);
        // A sheet covers the map of a phone: it makes room for what is followed.
        if(!roomForPanel(this.window))this.side.close();
      },
      cockpit:()=>this.views?.view('pilot'),folds:this.folds()});
    this.side.repaint=()=>this.paintSide(Date.now());
    this.buildBar();
    offerSearch('watch',()=>this.searchRows());
    this.document.body.dataset.aamWatch='active';
    // Let Cesium distinguish taps from map drags/pinches, even when the
    // press starts on the label of a city. Keyboard activation stays native.
    this.globe.setWatchNavigation(true,point=>{
      const city=this.overview.cityAt(point);
      if(city)this.showRegion(city);
      return Boolean(city);
    });
    this.overview.root.onclick=event=>{const city=event.target.closest('[data-city]')?.dataset.city;if(city)this.showRegion(city);};
    if(this.settings){
      // Share the map settings and weather shortcut, but never persist a
      // replay's station or change the planner's next-departure weather.
      // The weather is the observed one until something of it is chosen here; the window's last row says which, and leads back.
      // How the scene is drawn and the season are everybody's, and are kept like a choice made on the map.
      const language=this.english?'en':'ko';
      this.look=this.normalize(hourLook(this.readLook()));
      this.sceneControl=sceneLookSetting({document:this.document,choices:this.choices,normalize:input=>this.normalizeSky(input),
        defaults:this.look,settings:viewSettingsOf(this.document).own(WATCH_WEATHER_KEYS),language,
        extension:observedWeather({document:this.document,language,conditions:this.skyConditions,live:()=>!this.override,
          follow:real=>{if(real)this.observe();else{this.chooseSky();this.sceneControl.reflect(this.look);this.paintCard();}}}),
        apply:value=>this.applyWeatherChoice(value)});
      this.applySceneLook(this.look);
      this.settingsHome=this.settings.parentElement;
      // How the scene is drawn is the map's own rows still, in the group 그래픽: one choice for every page, followed here.
      this.sceneControl.parts?.graphics.remove();
      this.settings.replaceWith(this.sceneControl.row);
    }
    this.traffic=[];this.parked=[];this.sequence=0;this.epoch=--nextEpoch;
    // It opens on greater Seoul, the view the map is made ready for; both regions together are one press away.
    this.region='seoul';this.weatherCity='seoul';
    this.nextClock=this.nextWeather=0;this.connected=false;
    this.globe.ownSource('scenario');
    this.globe.setWatchCrew(true);
    if(this.globe.entityScene)this.globe.entityScene.trailBefore=(id,seconds)=>this.trailBefore(id,seconds);
    this.globe.flightTrack.clear();
    this.globe.trajectory.clear();
    this.document.addEventListener('visibilitychange',()=>this.resume(),{signal:this.session.signal});
    // Escape lets go of what was chosen. A menu, a window or the full screen that lies over it closes first, by itself.
    this.document.addEventListener('keydown',event=>{
      if(['ArrowLeft','ArrowRight'].includes(event.key)&&this.clock&&!event.defaultPrevented&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey&&!this.rested&&
        (event.target===this.document.body||event.target===this.curve.slider||event.target?.closest?.('#globe'))&&!this.document.querySelector('dialog[open]')){
        event.preventDefault();this.move(event.key==='ArrowLeft'?-300:300,this.clock.speed);
        return;
      }
      if(event.key==='?'&&!this.rested&&!/^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName??'')&&!this.document.querySelector('dialog[open]')){this.openHelp();return;}
      if(event.key!=='Escape'||event.defaultPrevented||this.rested||isStageOnly(this.document)||this.globe.cockpit?.active||
        this.document.querySelector('dialog[open],.adt-menu:not([data-leaving])'))return;
      if(!this.chosen)return;
      event.preventDefault();this.letGo();
    },{signal:this.session.signal});
    this.window.addEventListener('pagehide',()=>this.destroy(),{signal:this.session.signal});
    // This is the engine's own frame: a fault that left it would stop the map for good. After one the tick places them.
    this.unfollow=this.globe.viewer.scene.postRender?.addEventListener(()=>{
      try{this.follow();}catch(error){this.unfollow?.();this.unfollow=null;console.warn('Watch marks left to the tick',error);}
    });
    this.tick();
    return this;
  }
  // The dots and the city plates are placed in the frame that moves the map. Placed by the tick alone they stood still
  // for two or three pictures of a turn or a zoom and then jumped.
  follow(){
    if(!this.day)return;
    const {Matrix4}=this.globe.C,{viewMatrix,frustum:{projectionMatrix}}=this.globe.viewer.camera,seen=this.seen??={};
    if(Matrix4.equals(viewMatrix,seen.view)&&Matrix4.equals(projectionMatrix,seen.lens))return;
    seen.view=Matrix4.clone(viewMatrix,seen.view);seen.lens=Matrix4.clone(projectionMatrix,seen.lens);
    this.overview.place(this.globe,this.day,this.traffic);
  }
  // Answers when the aircraft of the minute stand on the map, when the day cannot be had, or after `limitMs`.
  drawn(limitMs){
    return new Promise(resolve=>{
      const late=setTimeout(resolve,limitMs);
      this.shown=()=>{this.shown=null;clearTimeout(late);resolve();};
    });
  }
  setResting(rested){
    this.rested=rested;
    for(const node of [this.overview.root,this.regions.root,this.strip.root,this.card.button,this.side.panel.root])node.toggleAttribute('data-resting',rested);
    if(rested)this.side.card.close();
    if(rested&&this.weatherDialog?.open)this.weatherDialog.close();
    this.resume();
  }
  resume(){
    clearTimeout(this.timer);
    if(this.rested||this.document.hidden){
      this.slices?.rest();this.syncRequest?.abort();this.weatherRequest?.abort();
    }else{this.nextClock=this.nextWeather=0;this.epoch=--nextEpoch;this.tick();}
  }
  // Another window over the map (app.js showOnlyOperationTool): on a small screen the panel gives way to it.
  hide(){if(this.side&&!roomForPanel(this.window))this.side.close();}

  // ---- What stands on the stage -------------------------------------------------------------------------------------
  buildRegions(){
    this.regions=segmented(this.document,{label:this.t('운항 지역','Region'),value:'seoul',onChange:id=>{this.showRegion(id);},
      items:Object.entries(REGIONS).map(([id,[ko,en]])=>({id,label:this.t(ko,en)}))});
    this.regions.root.classList.add('adt-seg--float','watch-regions');this.regions.root.hidden=true;
    this.regions.root.setAttribute('data-follow-cover','');
    this.regionCounts=Object.fromEntries([...this.regions.root.children].map(node=>{
      const count=buildElement(this.document,'b');node.append(count);return [node.dataset.id,count];
    }));
    this.stage.append(this.regions.root);
  }
  countRegions(){
    const air={all:0,seoul:0,ulsan:0};
    for(const row of this.traffic)if(!row.ground){air.all++;air[row.flight.region]++;}
    for(const [id,node] of Object.entries(this.regionCounts))updateReadout(node,String(air[id]));
    this.overview.counts(this.traffic);
  }
  buildCard(){
    this.card=weatherReadout(this.document,()=>this.openWeather());
    this.card.button.id='watch-weather';this.card.button.hidden=true;this.stage.append(this.card.button);
    this.card.button.setAttribute('data-follow-cover','');
  }
  paintCard(){
    const {point,english}=this,{sky}=weatherWords(this.point,this.kind,this.kindWord??'',english);
    this.card.button.hidden=!point&&!this.override;
    if(this.card.button.hidden)return;
    const language=english?'en':'ko',look=skyReadout(this.look,'',language),presets=this.choices?.weather;
    const main=this.look.thunder?presets?.rain?.storm:presets?.[this.look.weather];
    const mist=presets?.[this.look.mist];
    const names=mist&&!presets?.[this.look.weather]?.falls?[mist]:[main,mist];
    const chosen=this.override&&names.filter(Boolean).map(item=>choiceWord(item,language)).join(', ');
    this.card.update({speed_mps:point?.wind_speed_ms,from_deg:point?.wind_direction_deg},{name:chosen||sky,visibility:look.visibility,icon:look.icon},
      this.override?this.t('직접 선택','Chosen'):this.t('실제 기상','Live weather'),language);
    this.card.button.toggleAttribute('data-chosen',Boolean(this.override));
  }
  buildStrip(){
    const {document,t}=this;
    this.strip=bottomStrip(document,this.stage,{id:'watch-strip',label:t('하루 운항','Service day')});
    this.play=button(document,{label:t('일시정지','Pause'),icon:'pause',kind:'soft',iconOnly:true,press:()=>this.playPause()});
    this.flying=reading(document,t('비행 중','In the air'),t('대',''));this.onTime=reading(document,t('정시 도착','On time'),'%');
    this.curve=new DayCurve({document,english:this.english,onSeek:seconds=>{if(this.clock)this.seek(seconds,this.clock.speed);}});
    this.pace=button(document,{label:'×1',title:t('배속','Speed'),press:()=>openMenu(this.pace,()=>SPEEDS.map(speed=>({label:'×'+speed,
      checked:speed===this.speedNow(),press:()=>this.move(0,speed)})),{label:t('배속','Speed'),align:'end',side:'above'})});
    this.pace.append(iconNode(document,'down',{size:14,className:'adt-icon adt-btn__down'}));this.pace.classList.add('watch-pace');
    this.live=button(document,{label:t('실시간','Live'),kind:'bare',title:t('지금으로','Back to now'),press:()=>this.sync()});
    this.live.classList.add('watch-live');this.live.hidden=true;
    // Live there is nothing to hold or to hasten: only the way back into the day.
    this.before=button(document,{label:t('10분 전','10 min ago'),icon:'history',kind:'soft',press:()=>this.move(-600,1)});
    this.play.hidden=this.pace.hidden=true;
    this.strip.add(this.play,this.flying.root,this.onTime.root,this.curve.day,this.pace,this.live,this.before);
    this.strip.root.hidden=true;
  }
  speedNow(){return this.clock?.speed||this.pacing||1;}
  paintStrip(time,flying){
    if(this.strip.root.hidden===this.curve.ready)this.strip.root.hidden=!this.curve.ready;
    this.curve.lay();this.curve.place(time);
    // While the tracks of a time are still on their way, the day itself knows how many fly then.
    if(!Number.isFinite(flying)&&this.curve.ready)flying=beadPlace(this.curve.curve,this.curve.start,time).quiet?0:this.curve.counts[Math.floor((time-this.curve.start)/60)];
    this.flying.set(Number.isFinite(flying)?String(flying):'–');
    const running=Boolean(this.clock.speed),live=this.clock.live;
    if(this.playing!==running){
      this.playing=running;
      this.play.replaceChildren(iconNode(this.document,running?'pause':'start',{size:18,className:'adt-icon'}));
      this.play.title=running?this.t('일시정지','Pause'):this.t('재생','Play');this.play.setAttribute('aria-label',this.play.title);
    }
    const speed='×'+this.speedNow();
    if(this.paced!==speed){this.paced=speed;this.pace.querySelector('.adt-btn__label').textContent=speed;this.pace.setAttribute('aria-label',this.t('배속 ','Speed ')+speed);}
    if(this.live.hidden!==live)this.live.hidden=this.play.hidden=this.pace.hidden=live;
    if(this.before.hidden===live)this.before.hidden=!live;
    if(time>=this.toldAt&&time-this.toldAt<5)return;
    this.toldAt=time;
    const pct=totalsAt(this.area,time).onTimePct;
    this.onTime.set(pct==null?'–':String(Math.round(pct)));
  }

  // ---- The bar -------------------------------------------------------------------------------------------------------
  buildBar(){
    const {document,t,frame}=this;
    this.stateChip=buildElement(document,'span',{class:'adt-chip'});this.stateTime=buildElement(document,'time');
    // While the map is being recorded: how long, and a press ends it.
    this.filmChip=buildElement(document,'button',{type:'button',class:'adt-chip watch-film',title:t('녹화 종료','Stop recording'),hidden:'',
      onclick:()=>{this.views?.film();this.barStamp='';}});this.filmChip.dataset.tone='danger';
    this.loadLine=buildElement(document,'span',{class:'adt-loader__bar adt-loader__bar--compact',role:'progressbar',hidden:''});
    this.stateNode=buildElement(document,'span',{class:'watch-state'},this.filmChip,this.stateChip,this.stateTime,this.loadLine);
    if(!frame)return;
    frame.title(t('실시간 모니터링','Live monitoring'));frame.back(null);frame.note(null);
    frame.bar.set({doc:null,views:null,primary:null,state:this.stateNode,menu:()=>moreRows({say:t,help:()=>this.openHelp(),rows:[{icon:'sun',label:t('날씨와 시간','Weather and time'),press:()=>this.openWeather()}]})});
    this.paintBar();
  }
  openHelp(){
    const {t}=this,help=helpWindow(this.document,{say:t}),there=this.views?.views()??[];
    for(const node of help.dialog.querySelectorAll('h2'))node.textContent=t('도움말','Help');
    help.dialog.setAttribute('aria-label',t('도움말','Help'));
    const touch=Boolean(this.touch?.());
    for(const {id,keys,vertical} of FLIGHT_KEYS){
      if(touch||!['pause','photo','film','views','nose'].includes(id))continue;
      const views=id==='views'?FLIGHT_VIEWS.filter(view=>!there.length||there.includes(view.id)):null;
      help.add((views?views.map(view=>view.key):keys).join(' '),(views??vertical).map(({ko,en})=>t(ko,en)).join(', '));
    }
    if(!touch)help.add('← →',t('5분 전, 5분 뒤','5 minutes back, 5 minutes on'));
    help.hand(touch);
    help.dialog.addEventListener('close',()=>help.dialog.remove(),{once:true});help.open();
  }
  paintBar(){
    const {t,frame,views}=this;
    if(!frame||!this.side)return;
    const chosen=Boolean(this.chosen?.aircraft),at=chosen?views?.currentView()??'map':'map';
    const map={fit:()=>this.fit(),...this.map};
    const row=chosen?this.find(this.chosen.aircraft):null,name=!row?'':row.phase==='parked'?row.flight.aircraft:row.flight.id;
    const stamp=[at,this.side.isOpen,Boolean(views?.filmed?.()),name].join();
    if(this.barStamp===stamp)return;
    this.barStamp=stamp;
    // Who is being followed, beside the title; its × lets go in every view.
    if(this.noted!==name){this.noted=name;frame.note(name||null,name?()=>this.release():undefined);}
    frame.bar.set({tools:stageTools({say:t,
      view:{value:at==='map'?'':viewLabel(at,this.english?'en':'ko'),menu:()=>this.chosen?.aircraft?viewRows(this.document,t,{current:views.currentView(),
        available:views.views(),way:views.chaseWay(),onView:id=>{views.view(id);this.paintBar();},onWay:id=>{views.chase(id);this.paintBar();},adjust:views.adjust,free:true,
        // How the map lies is asked only while the map is what is seen.
        map:views.currentView()==='map'?map:undefined}):mapRows(t,map)},
      display:{menu:()=>displayRows({document:this.document,say:t})},
      capture:{menu:()=>{
        const filming=Boolean(views.filmed());
        return [{icon:'camera',label:t('사진','Photo'),hint:'C',press:()=>views.photo()},
          {icon:filming?'stop':'record',label:filming?t('녹화 종료','Stop recording'):t('녹화','Record'),hint:'V',press:()=>{views.film();this.barStamp='';}}];
      }},
      panel:{label:t('운항','Traffic'),pressed:this.side.isOpen,press:()=>this.side.toggle()}})});
  }
  paintState(){
    const {t}=this,live=this.clock?.live&&!this.waiting,past=this.clock&&!this.clock.live;
    const word=this.clockLabel(),tone=this.globe?.watchPreparation?'idle':live?'ok':past&&!this.waiting?'caution':'idle';
    if(this.stateChip.dataset.tone!==tone)this.stateChip.dataset.tone=tone;
    updateReadout(this.stateChip,word);
    const loading=this.waiting||!this.clock||this.globe?.watchPreparation;
    // A driver may still be linking the close-up effects while flight and the
    // clock are live. Keep the time visible and use only its thin activity bar.
    const detail=!loading&&this.globe?.sceneAtmosphere?.preparingCity?t('도시 효과 준비 중','Preparing city effects'):'';
    const title=detail||t('한국 표준시','Korea Standard Time');
    if(this.stateNode.title!==title)this.stateNode.title=title;
    updateLoadingLine(this.loadLine,loading?word:detail,this.waiting||!this.clock||!loading?null:this.globe?.watchProgress);
    updateReadout(this.stateTime,Number.isFinite(this.time)?clockText(this.time):'');
    this.stateTime.toggleAttribute('data-past',Boolean(past));
    const filmed=this.views?.filmed?.()||'';
    if(this.filmChip.hidden!==!filmed)this.filmChip.hidden=!filmed;
    if(filmed)updateReadout(this.filmChip,t('녹화 ','Rec ')+filmed);
  }

  // ---- What was chosen: an aircraft or a vertiport --------------------------------------------------------------------
  folds(){
    const {t,document}=this;
    return [this.radar&&{id:'radar',label:t('주변 교통','Traffic nearby'),
      open:body=>{this.scope??=this.radar(body);body.append(this.scope.embed(body));this.lookAround();},close:()=>this.scope?.hide()}].filter(Boolean).map(fold=>({...fold,document}));
  }
  lookAround(){
    const entity=this.globe.items?.get('scenario:'+this.chosen?.aircraft)?.entity;
    if(entity&&this.scope){this.scope.observe(this.snapshot);this.scope.select(entity);this.scope.open();}
  }
  // From the lists: the camera goes to the aircraft and follows it, as after a press on the map.
  choose({aircraft}){
    if(!aircraft)return;
    this.expected=aircraft;this.focus(aircraft);
  }
  // The map says which aircraft is chosen, or that none is (app.js onSelect); it says so again with every sample.
  select(entity){
    const id=entity?String(entity.entity_id).replace(/^scenario:/,''):null;
    if(!id){if(this.chosen?.aircraft){this.chosen=null;if(this.side.view==='card')this.side.show(this.side.tab);this.paintBar();}return;}
    if(this.chosen?.aircraft===id)return;
    if(this.expected!==id)this.trail=[];
    this.expected=null;this.nameBack();
    this.scope?.select(null);
    this.chosen={aircraft:id};
    this.side.show('card');this.side.open();
    this.paintSide(Date.now());this.paintBar();
  }
  // From an aircraft to a vertiport and on: the way back leads through them again.
  step(go){
    const {view}=this.side,from=this.chosen&&(view==='card'||view==='board')?{aircraft:this.chosen.aircraft,port:this.chosen.port}:null;
    const trail=from?[...this.trail??[],from].slice(-6):[];
    go();this.trail=trail;this.nameBack();
  }
  goBack(){
    const to=this.trail?.at(-1),trail=this.trail?.slice(0,-1);
    if(!to||to.aircraft&&!this.find(to.aircraft)){this.letGo();return;}
    if(to.aircraft)this.choose(to);else void this.openPort(to.port);
    this.trail=trail;this.nameBack();
  }
  nameBack(){
    const to=this.trail?.at(-1);
    updateReadout(this.side.back.querySelector('.adt-btn__label'),to?to.port?this.day.ports[to.port].name:this.find(to.aircraft)?.flight.id??to.aircraft:this.t('기체 목록','Aircraft list'));
  }
  // Out of the seat or another view first, then free.
  release(){
    if(this.globe.cockpit?.active)this.views?.view('map');
    this.letGo();
  }
  searchRows(){
    const {day}=this;
    if(!day)return [];
    const route=f=>day.ports[f.origin].name+' → '+day.ports[f.destination].name;
    return [...Object.entries(day.ports).map(([id,port])=>({icon:'vertiport',label:port.name,note:this.t('버티포트','Vertiport'),press:()=>this.openPort(id)})),
      ...this.traffic.map(({flight:f})=>({icon:'plane',label:f.id,note:route(f),keywords:f.aircraft,press:()=>this.choose({aircraft:f.aircraft})}))];
  }
  letGo(){
    this.trail=[];this.nameBack();
    const aircraft=this.chosen?.aircraft;
    this.chosen=null;
    if(aircraft)this.globe.select(null);
    if(this.side.view==='card'||this.side.view==='board')this.side.show(this.side.tab);
    this.paintBar();this.paintSide(Date.now());
  }
  // `pressed`: on the map, whose camera then goes no farther than it must.
  async openPort(id,{pressed=false}={}){
    if(!this.day?.ports[id])return;
    if(this.chosen?.aircraft)this.globe.select(null);
    // The vertiport of another region: its day, on the map as it stands.
    if(!this.area.ports[id])this.showRegion(Object.keys(this.day.regions??{}).find(r=>this.day.regions[r].ports?.includes(id))??'all',true,{camera:false});
    this.trail=[];this.nameBack();
    const chosen=this.chosen={port:id,record:null};
    this.side.panel.root.setAttribute('aria-label',this.day.ports[id].name);
    this.side.show('board');this.side.open();this.paintSide(Date.now());this.paintBar();
    const record=await this.readPort?.(id).catch(()=>null);
    if(this.chosen!==chosen||!record)return;
    chosen.record=record;this.side.paintedAt=-Infinity;this.paintSide(Date.now());
    this.showPort?.(record,{pressed});
  }
  describe(row){
    const {t,time,english}=this,f=row.flight,parked=row.phase==='parked',state=aircraftState(this.day,row);
    const land=landingAt(f),lift=f.takeoff??f.departure??f.scheduled;
    const port=id=>({id,name:this.day.ports[id].name}),ground=row.ground?null:this.groundAt?.(row.lon,row.lat);
    const asset=this.globe.entityScene?.assets?.get(state.asset_id);
    // At its stand the card tells of the flight it is waiting for; without one, where it stands.
    const next=parked?this.nextFlight(f.aircraft):null,stand=f.stand?t('주기장 ','stand ')+f.stand:'';
    const place=[next?next.id:this.day.ports[f.destination].name,stand].filter(Boolean).join(', ');
    const trip=parked?next:f,wait=next?Math.ceil((next.scheduled-time)/60):0;
    // A flight is called by its number here as in the lists and beside the title; the aircraft that flies it comes second.
    return {id:f.aircraft,name:parked?f.aircraft:f.id,type:aircraftType(state.asset_id,english),picture:asset?.thumbnail??null,flight:parked?place:f.aircraft,
      phase:phaseWord(row.phase,english,row.chargeState),tone:row.phase==='hold'?'caution':parked?'idle':'info',
      from:trip&&{...port(trip.origin),time:clockText((parked?null:trip.departure)??trip.scheduled,true)},to:trip&&{...port(trip.destination),time:clockText(parked?trip.planned_landing:land,true)},
      progress:parked?0:(time-lift)/Math.max(1,land-lift),
      left:next?wait>0?wait+t('분 뒤 출발',' min to departure'):t('출발 대기','Waiting'):parked||row.phase==='gate_in'?'':minutesLeft(f,time)+t('분 남음',' min left'),
      readings:[!row.ground&&Number.isFinite(ground)?{id:'height',label:t('고도','Height'),value:Math.max(0,Math.round(row.alt-ground)),unit:'m'}:null,
        parked?null:{id:'speed',label:t('속도','Speed'),value:Math.round(row.speed*3.6),unit:'km/h'},
        Number.isFinite(row.battery)?{id:'battery',label:t('배터리','Battery'),value:Math.round(row.battery),unit:'%',level:row.battery<20?'critical':row.battery<30?'caution':null}:null],
      reason:this.waitsFor(row),late:parked?null:this.lateBy(f),
      following:this.globe.detailsTracked?.()||this.globe.cockpit?.active,
      cockpit:!this.views?null:this.views.views().includes('pilot')?true:parked?t('주기 중','Parked'):false};
  }
  // The flight an aircraft at its stand is there for, or null after its last one.
  nextFlight(aircraft){return this.flightsOf(aircraft).find(f=>!((f.departure??f.scheduled)<=this.time))??null;}
  // The flights of an aircraft in their order.
  flightsOf(aircraft){
    if(this.flownDay!==this.day){
      this.flownDay=this.day;this.flownBy=new Map();
      for(const f of [...this.day.flights].sort((a,b)=>a.scheduled-b.scheduled))this.flownBy.set(f.aircraft,[...this.flownBy.get(f.aircraft)??[],f]);
    }
    return this.flownBy.get(aircraft)??[];
  }
  // The aircraft a flight can be shown by: the one that flies it, or stands ready for it.
  shownBy(f,parked=new Set(this.parked.map(row=>row.flight.aircraft))){
    return this.traffic.some(row=>row.flight.id===f.id)||parked.has(f.aircraft)&&this.nextFlight(f.aircraft)?.id===f.id?f.aircraft:null;
  }
  // What a late flight was planned for, and where its minutes were lost; null for one in time.
  lateBy(f){
    const {t}=this,late=lateMinutes(f);
    if(!late)return null;
    if(this.waits?.day!==this.day){
      const {day,slices}=this;
      this.waits=new WaitReader(day,key=>slices.peek(key,this.session.signal),()=>{if(this.day===day){this.side.paintedAt=-Infinity;this.paintSide(Date.now());}});
    }
    this.waits.want([f]);
    const flown=this.flightsOf(f.aircraft);
    return {by:late+t('분 지연',' min late'),plan:t('계획 ','Due ')+clockText(f.planned_landing,true)+t(' 도착',''),
      why:delayParts(f,flown[flown.findIndex(x=>x.id===f.id)-1],this.waits.of(f),this.time,t).map(part=>part.replaceAll(' ','\u00a0')).join(', ')};
  }
  // Why an aircraft holds: who has the pad it is to land on, who uses the pad before it, or who still stands on its stand.
  waitsFor({phase,flight:f}){
    if(phase!=='hold'||!f.arrival_fato)return null;
    const {t,time}=this,land=landingAt(f),pad='FATO '+String(f.arrival_fato).replace(/^F/,'');
    const lands=x=>x.destination===f.destination&&x.arrival_fato===f.arrival_fato,lifts=x=>x.origin===f.destination&&x.departure_fato===f.arrival_fato;
    const user=this.traffic.find(row=>lands(row.flight)&&row.phase==='landing'||lifts(row.flight)&&row.phase==='takeoff')?.flight;
    const soon=(at,until)=>at>time&&at<until,first=(rows,at)=>rows.sort((a,b)=>at(a)-at(b))[0];
    const useAt=x=>lands(x)?landingAt(x):x.takeoff,others=this.day.flights.filter(x=>x!==f&&x.id!==f.id);
    const next=user??first(others.filter(x=>(lands(x)||lifts(x))&&soon(useAt(x),land)),useAt);
    if(next)return {text:pad+(user?t(' 사용 중',' in use'):lands(next)?t(' 앞 순서',', lands first'):t(' 이륙 먼저',', takes off first')),label:next.id,id:next.aircraft};
    const leaves=x=>x.stand_cleared??x.departure;
    const stands=f.stand&&first(others.filter(x=>x.origin===f.destination&&x.departure_stand===f.stand&&soon(leaves(x),land+STAND_S)),leaves);
    return stands?{text:t('주기장 ','Stand ')+String(f.stand).replace(/^G/,'')+t(' 사용 중',' in use'),label:stands.id,id:stands.aircraft}:null;
  }
  describePort({port:id,record}){
    const {t,time,day,english}=this,{arrivals,departures}=portBoard(day,id,time,{limit:20}),states=record?occupancyFrom({...this.deck(id),time_s:time},resourcesOf(record)):null;
    const flying=new Map(this.traffic.map(row=>[row.flight.id,row]));
    // The place a flight on its way will use is told by its own plan.
    if(states)for(const row of this.traffic){
      const f=row.flight;
      if(f.destination!==id||row.ground)continue;
      for(const key of ['fato:'+f.arrival_fato,'gate:'+f.stand])if(['descent','landing'].includes(row.phase)&&states.get(key)?.state==='free')
        states.set(key,{state:'reserved',occupants:[f.id]});
    }
    const rows=({rows,nextDay},arriving)=>rows.map(f=>{
      const row=nextDay?null:flying.get(f.id);
      const at=arriving?f.planned_landing:f.scheduled;
      return {id:f.id,aircraft:row?f.aircraft:nextDay?null:this.shownBy(f),time:clockText(at,true),place:day.ports[arriving?f.origin:f.destination].name,flight:f.id,
        status:row?(arriving&&!row.ground?minutesLeft(f,time)+t('분 뒤',' min'):phaseWord(row.phase,english)):nextDay?t('다음 운항일','Next day'):
          !arriving&&at<time?t('출발 대기','Waiting'):t('예정','Planned'),
        tone:row&&arriving&&lateMinutes(f)?'caution':row?'':'idle',
        note:row&&arriving&&lateMinutes(f)?t('지연 ','Late ')+lateMinutes(f)+t('분',' min'):''};
    });
    return {id,name:day.ports[id].name,record,states,arrivals:rows(arrivals,true),departures:rows(departures,false),
      visit:record?.layout?.terminal?.plan&&this.visit?()=>this.visit(id):null,visitHeld:this.visitHeld?.()};
  }
  paintSide(now){
    if(!this.side||!Number.isFinite(this.time)||!this.area)return;
    this.side.paint(now,()=>{
      const {area,time}=this,mine=row=>this.region==='all'||row.flight.region===this.region;
      const row=this.chosen?.aircraft?this.find(this.chosen.aircraft):null;
      if(this.chosen?.aircraft&&!row)return null;
      const standing=new Set(this.parked.map(item=>item.flight.aircraft));
      return {area,time,rows:this.traffic.filter(mine),parked:this.parked.filter(mine),chosen:this.chosen?.aircraft??null,
        serviceDay:this.clock.serviceDay(now),flying:new Set(this.traffic.map(item=>item.flight.id)),ready:f=>this.shownBy(f,standing),
        whyLate:f=>{const late=this.lateBy(f);return late?[late.plan,late.why].filter(Boolean).join(', '):'';},
        card:row&&this.describe(row),board:this.chosen?.port&&this.describePort(this.chosen)};
    });
  }
  // The whole region again.
  fit(){this.showRegion(this.region);}
  // `camera` false: another day of the same region, whose map stays where the operator has it.
  showRegion(region,instant=false,{camera=true}={}){
    if(!this.day)return;
    this.region=this.day.regions?.[region]?region:'all';
    this.area=regionalDay(this.day,this.region);
    this.regions.root.hidden=!this.day.regions?.ulsan;this.regions.set(this.region);
    this.curve.setDay({start:this.area.start,counts:this.area.airborne});this.toldAt=-Infinity;
    this.countRegions();
    this.side.stamps={};this.side.matches=null;this.side.planFrom=null;this.side.paintedAt=-Infinity;
    if(camera&&this.chosen?.port)this.letGo();
    const city=this.region==='ulsan'?'ulsan':'seoul';
    if(city!==this.weatherCity){
      this.weatherCity=city;this.showWeather(city);
    }
    if(!this.day.regions?.ulsan)return;
    const {globe}=this,ports=Object.values(this.area.ports);
    if(ports.length)globe.setOverview(this.region,ports);
    if(!camera)return;
    globe.select(null);
    globe.reset(instant||Boolean(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
  }
  // What the clock's tag says (app.js paintClock); `waiting` says there what the day is waiting for.
  clockLabel(){
    const {t}=this;
    if(this.waiting||!this.clock)return this.waiting==='lost'?t('재연결 중','Reconnecting'):!this.clock?t('연결 중','Connecting'):
      t('항적 불러오는 중','Loading tracks');
    if(this.globe?.watchPreparation==='watch-aircraft')return t('기체 준비 중','Loading aircraft');
    if(this.globe?.watchPreparation==='watch-surroundings'){
      const n=this.globe.watchTiles;
      return n>0?t(`타일 ${n}개 수신`,n===1?'1 tile loaded':`${n} tiles loaded`):t('주변 지도 불러오는 중','Loading surroundings');
    }
    if(this.globe?.watchPreparation==='watch-map')return t('지도 준비 중','Loading map');
    return this.clock?.live?t('실시간','Live'):this.planned?t('예정','Planned'):t('다시 보기','Replay');
  }
  millis(){return this.clock?.date(Date.now()).getTime()??null;}
  status(){
    return {loaded:!!this.day,control_open:!!this.day,clock:clockText(this.time??0),time_s:this.time,
      state:this.clock?.speed?'playing':'paused',speed:this.clock?.speed??0};
  }
  schedule(id){return watchSchedule(this.day,id,this.time);}
  deck(id){return watchDeck(this.day,id,this.time,this.traffic);}
  find(id){
    const matches=r=>'scenario:'+r.flight.aircraft===id||r.flight.aircraft===id;
    return this.traffic.find(matches)??this.parked?.find(matches);
  }
  aircraft(id){
    const row=this.find(id);
    if(!row)return null;
    if(row.phase==='parked')return {...this.status(),source:'scenario',state:aircraftState(this.day,row),flight_id:null,flight:null};
    return {...this.status(),source:'scenario',state:aircraftState(this.day,row),flight_id:row.flight.id,
      flight:{...row.flight,origin_name:this.day.ports[row.flight.origin].name,destination_name:this.day.ports[row.flight.destination].name}};
  }
  track(id){
    const row=this.find(id);
    if(!row||row.phase==='parked')return null;
    const points=[],{columns:c,from,length}=trackOf(row.points);
    for(let at=from+row.index;at>=from;at--){
      const t=c.time[at];
      if(this.time-t/10>40||(at+1<from+length&&c.time[at+1]-t>30))break;
      points.push([c.lon[at]/1e7,c.lat[at]/1e7,c.alt[at]/10,t/10]);
    }
    return {entity_id:id,flight_id:row.flight.id,flying:!row.ground,points:points.reverse(),
      surface_references:watchSurfaces(this.day,row.flight)};
  }
  // Where an aircraft was before it is first seen, for the way behind it on the map: [seconds ago, x, y, z] each.
  trailBefore(id,seconds){
    const row=this.find(id);
    if(!row||row.ground||!row.points)return [];
    const places=[],{columns:c,from}=trackOf(row.points),{Cartesian3}=this.globe.C;
    for(let at=from+row.index;at>=from&&this.time-c.time[at]/10<=seconds;at--){
      const {x,y,z}=Cartesian3.fromDegrees(c.lon[at]/1e7,c.lat[at]/1e7,c.alt[at]/10);
      places.push([this.time-c.time[at]/10,x,y,z]);
    }
    return places;
  }
  openWeather(){
    if(!this.sceneControl||this.weatherDialog?.open)return;
    const control=this.sceneControl,home=control.row.parentElement;
    const popup=weatherDialog({document:this.document,control,home,language:this.english?'en':'ko',windHint:this.conditions});
    this.weatherDialog=popup.dialog;
    this.document.body.append(popup.dialog);
    popup.dialog.addEventListener('close',()=>popup.dialog.remove(),{once:true});
    popup.open();
  }
  normalizeSky(input){
    // ViewSettings shares the graphics but never persists an observation.
    // On a graphics-only edit keep the original report's wind marker so
    // the cloud minimum for a manually drawn storm cannot change the feed.
    const sameReport=!this.override&&this.look.observedWind&&WATCH_WEATHER_KEYS.every(key=>input[key]===this.look[key]);
    return this.normalize(sameReport?{...input,observedWind:this.look.observedWind}:input);
  }
  applyWeatherChoice(value){
    // Graphics and season changes leave the live feed attached.
    const previous=this.look;
    if(WATCH_WEATHER_KEYS.some(key=>previous[key]!==value[key]))this.chooseSky();
    this.look={...value,observedWind:previous.observedWind};
    if(this.override)delete this.look.station;
    else this.look.station=previous.station;
    this.applySceneLook(this.look);this.paintCard();
  }
  // From here on the sky is a person's own. What was observed is kept for the way back.
  chooseSky(){
    if(!this.override)this.observed=this.look;
    this.override=true;
  }
  // Back to the observed weather: what stood before the choice comes at once, and the tick lays the newest report over it. Without a
  // report watchSky keeps the weather it is given, and that must not be the one that was chosen.
  observe(){
    const seen=this.override&&this.sceneControl&&this.observed;
    this.override=false;this.skyKey='';
    if(!seen)return;
    this.look=watchStart(this.sceneControl.value);
    for(const key of [...WATCH_WEATHER_KEYS,'station','observedWind']){
      if(seen[key]!==undefined)this.look[key]=seen[key];
    }
    this.sceneControl.reflect(this.look);this.applySceneLook(this.look);
  }
  move(delta,speed){
    if(this.clock)this.seek(this.clock.seconds(Date.now())+delta,speed);
  }
  playPause(){this.move(0,this.clock?.speed?0:this.speedNow());}
  seek(seconds,speed){
    if(speed)this.pacing=speed;
    this.gap=undefined;
    if(Math.abs(seconds-this.clock.seconds(Date.now()))>1)this.epoch=--nextEpoch;
    this.clock.move(seconds,speed,Date.now());this.side.paintedAt=-Infinity;
  }
  // Back to now, with the weather of now.
  sync(){
    this.observe();this.clock?.sync();this.pacing=1;
    this.nextClock=this.nextWeather=0;this.epoch=--nextEpoch;this.side.paintedAt=-Infinity;
  }
  // Who is at each vertiport, told to the map about once a second: the number behind its name, and one breath of its light
  // when somebody lands or takes off. After a jump of the clock nobody has.
  countPorts(now){
    const jump=this.countedEpoch!==this.epoch;
    if(!jump&&now-this.countedAt<900)return;
    this.countedAt=now;this.countedEpoch=this.epoch;
    this.globe.vertiportLayer?.setPresence?.(portPresence(this.traffic.concat(this.parked)),{jump});
  }
  checkDay(now){
    const day=this.clock.serviceDay(now);
    if(this.serviceDay===undefined){this.serviceDay=day;return;}
    if(day<=this.serviceDay)return;
    this.serviceDay=day;
    // Reset only this monitor. Keep the user's region and camera position.
    this.observe();this.nextWeather=0;
    this.weatherRequest?.abort();
    if(this.weatherDialog?.open)this.weatherDialog.close();
    if(!this.clock.live)return;
    this.epoch=--nextEpoch;
    this.globe.flightTrack.clear();this.globe.trajectory.clear();
    if(this.globe.selected){this.globe.stopTracking();this.globe.select(null);}
    this.side.paintedAt=-Infinity;
    return true;
  }
  async refreshClock(){
    this.syncRequest?.abort();
    this.syncRequest=new AbortController();
    const {signal}=this.syncRequest,{ahead}=this;
    this.ahead=null;
    this.nextClock=Date.now()+60000;
    try{
      const {day,revision,clock,slices,weather,utc_ms,before,after}=await (ahead??openWatchDay(signal,this.revision));
      if(signal.aborted){slices?.close();return;}
      if(day){
        for(const port of Object.values(day.ports))port.name=portName(port.name,this.english);
        this.slices?.close();this.epoch=--nextEpoch;
        const first=!this.day;
        this.day=day;this.revision=revision;this.clock=clock;this.slices=slices;
        this.traffic=[];this.parked=[];this.showRegion(this.region,true,{camera:first});this.skyKey='';this.nextWeather=0;
        this.weatherCame=weather&&{seoul:weather};
      }
      this.clock.calibrate(utc_ms,before,after);this.connected=true;
    }catch{
      if(signal.aborted)return;
      this.connected=false;this.nextClock=Date.now()+5000;
      this.shown?.();
    }
  }
  async refreshWeather(){
    this.weatherRequest?.abort();
    this.weatherRequest=new AbortController();
    const {signal}=this.weatherRequest;
    const now=Date.now(),utc=now+this.clock.offset;
    this.nextWeather=now+300000-utc%300000;
    const cities=this.day.regions?.ulsan?['seoul','ulsan']:['seoul'],came=this.weatherCame;
    this.weatherCame=null;
    await Promise.all(cities.map(async city=>{
      try{
        const report=came?.[city]??await read(base+'weather?region='+city,signal);
        if(signal.aborted)return;
        this.weatherReports[city]=report;
      }catch{
        if(signal.aborted)return;
        const previous=this.weatherReports[city];
        if(previous)this.weatherReports[city]={...previous,refresh_failed:true};
      }
      if(!this.showWeather(city))this.nextWeather=Math.min(this.nextWeather,Date.now()+60000);
    }));
  }
  showWeather(city){
    const report=this.weatherReports[city];
    const point=nearestWeather(stations[city],report,Date.now()+(this.clock?.offset??0));
    if(point&&report.refresh_failed)point.stale=true;
    const [kind,label]=weatherSymbol(point);
    const active=city===this.weatherCity;
    const {sky,wind}=weatherWords(point,kind,label,this.english);
    this.overview.weather(city,sky);
    if(active){
      const seen=Number.isFinite(point?.observed_ms)?clockText(point.observed_ms/1000+32400,true)+' KST':'';
      this.conditions=[REGIONS[city][this.english?1:0]+' '+sky,wind,seen].filter(Boolean).join(', ');
      this.point=point?.stale?null:point;this.kind=this.point?kind:'unknown';this.kindWord=label;
      this.skyKey='';this.paintCard();
    }
    return !!point&&!point.stale;
  }
  tick(){
    if(this.session.signal.aborted||this.rested||this.document.hidden)return;
    const now=Date.now();
    if(now>=this.nextClock)this.refreshClock();
    let waiting='';
    if(!this.clock)waiting='first';
    else{
      const rollover=this.checkDay(now);
      if(!this.clock.live){
        // A replay that has caught up with the present goes on as the present.
        const gap=this.clock.present(now)-this.clock.seconds(now);
        this.planned=gap<-1;
        if(this.gap>0&&gap<=0&&this.clock.speed){this.clock.sync();this.pacing=1;this.planned=false;}
        this.gap=gap;
      }else this.gap=undefined;
      if(now>=this.nextWeather)this.refreshWeather();
      const time=this.clock.seconds(now),slot=this.slices.at(time,now,{speed:this.clock.speed,
        runsOn:this.traffic.some(row=>row.interval&&row.interval.end===undefined)});
      // Once lost it stays so until something arrives: every new attempt begins as a wait for tracks.
      if(!slot.rows)waiting=slot.failed||this.waiting==='lost'?'lost':'tracks';
      else if(!this.connected)waiting='lost';
      if(time<this.time-1||Math.abs(time-this.time)>Math.max(25,this.clock.speed))this.epoch=--nextEpoch;
      this.time=time;
      const skyKey=hourLight(time);
      if(!this.override&&this.skyKey!==skyKey){
        this.look=watchSky(this.sceneControl?.value??this.readLook(),this.point,this.kind,time,this.choices.weather);
        this.sceneControl?.reflect(this.look);
        this.applySceneLook(this.look);this.skyKey=skyKey;this.paintCard();
      }
      // The light of the network is as strong as the hour is busy (route_light.js).
      this.globe.routeLayer?.showFlights?.(this.day.flights,time);
      const closed=time>=this.day.last_in_block;
      // Overnight the only changes are stand releases. Avoid projecting a
      // stationary fleet on every animation tick. A seek still applies at once.
      const due=closed&&this.sent>=this.day.last_in_block?Math.floor(time)!==Math.floor(this.sent):time!==this.sent;
      if((slot.rows||rollover)&&(due||this.sentEpoch!==this.epoch||this.speed!==this.clock.speed)){
        if(this.speed!==this.clock.speed)this.globe.sceneAtmosphere?.setMotion(this.clock.speed!==0);
        this.sent=slot.rows?time:undefined;this.sentEpoch=this.epoch;this.speed=this.clock.speed;
        this.traffic=slot.rows?trafficAt(this.day,slot.rows,time,slot.following):[];
        this.parked=parkedAt(this.day,time,this.traffic);
        this.globe.scenarioPassengers?.setWatchTraffic?.(this.traffic,this.parked,time,projectTrack,id=>this.nextFlight(id));
        this.countRegions();
        this.countPorts(now);
        const snapshot=watchSnapshot(this.globe.C,this.day,this.traffic.concat(this.parked),time,this.speed,this.epoch,++this.sequence);
        this.snapshot=snapshot;
        this.globe.replace(snapshot);this.onFrame?.(snapshot);if(this.scope?.isOpen)this.scope.observe(snapshot);this.globe.viewer.scene.requestRender();
        if(slot.rows)this.shown?.();
      }
      this.overview.place(this.globe,this.day,this.traffic);
      this.paintStrip(time,slot.rows||rollover?this.traffic.filter(row=>!row.ground&&
        (this.region==='all'||row.flight.region===this.region)).length:null);
      if(slot.rows||rollover)this.paintSide(now);
      this.paintBar();
      const seated=Boolean(this.globe.cockpit?.active);
      if(seated!==this.seated){this.seated=seated;this.document.body.toggleAttribute('data-aam-seat',seated);
        // The panel makes room for the instruments and comes back after them.
        if(seated){this.beforeSeat=this.side.isOpen;this.side.close();}else if(this.beforeSeat)this.side.open();}
    }
    // Said once it has lasted, taken back as soon as it is over.
    if(!waiting)this.noticeSince=null;
    else this.noticeSince??=now;
    this.waiting=waiting&&now-this.noticeSince>=NOTICE_AFTER_MS?waiting:'';
    this.paintState();
    this.timer=setTimeout(()=>this.tick(),this.clock?.speed?80:125);
  }
  destroy(){
    offerSearch('watch',null);
    if(this.session.signal.aborted)return;
    this.session.abort();clearTimeout(this.timer);this.unfollow?.();
    this.syncRequest?.abort();this.weatherRequest?.abort();this.slices?.close();tracks.close();
    if(this.sceneControl){
      // Return the planner's own controls so it retains its departure conditions.
      if(this.sceneControl.row.parentElement)this.sceneControl.row.replaceWith(this.settings);
      else this.settingsHome?.append(this.settings);
      this.sceneControl.release?.();
    }
    this.weatherDialog?.remove();
    this.side.destroy();this.scope?.destroy();
    this.curve.destroy();this.strip.destroy();this.regions.root.remove();this.card.button.remove();this.overview.root.remove();
    this.frame?.bar.set({state:null,tools:[],menu:null});this.frame?.release();
    delete this.document.body.dataset.aamWatch;this.document.body.removeAttribute('data-aam-seat');
    if(this.globe.viewer.isDestroyed())return;
    this.globe.routeLayer?.showFlights?.(null);
    if(this.globe.entityScene)this.globe.entityScene.trailBefore=null;
    this.globe.setWatchNavigation(false);
    this.globe.setOverview('seoul');
    this.globe.setWatchCrew(false);
    this.globe.vertiportLayer?.setPresence?.(null,{jump:true});
    this.globe.flightTrack.clear();this.globe.trajectory.clear();
    this.globe.dropSource('scenario');this.globe.ownSource('scenario');
    this.globe.sceneAtmosphere?.setMotion(true);
    this.applySceneLook(this.readLook());
  }
}


