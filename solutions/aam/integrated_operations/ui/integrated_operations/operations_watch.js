import {sceneLookSetting,weatherDialog} from '../../../../../platform/web/scene_look_settings.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {aircraftState,watchSnapshot,watchSchedule,watchDeck,watchSky,watchSurfaces} from './watch_projection.js';
import {nearestWeather,weatherSymbol} from '../../../../../platform/web/vertiport_operations.js';
import {DAY,WatchClock,WatchSlices,trafficAt,parkedAt,clockText,regionalDay,watchBounds} from './watch_day.js';
import {TrackReader,trackOf} from './watch_tracks.js';
import {portName,watchPanel} from './watch_panel.js';

const base='/api/v1/aam-watch/';
const stations={seoul:{latitude:37.55,longitude:127},ulsan:{latitude:35.54,longitude:129.3}};
// How long what a notice says has to last before it is put up (ms). A slice of tracks that arrives a moment late,
// tick after tick, put the line up and took it down several times a second: it blinked, and every flip of its
// `hidden` restyled the whole page (the page's `:has(... [hidden])` rules are asked again for any such change;
// 43 flips and 49 whole-page style passes in eight seconds on a phone-like page, 2026-12-17).
export const NOTICE_AFTER_MS=700;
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
  const path=base+revision+'/',day=await read(path+'day',signal,'default');
  const clock=new WatchClock(day.start,day.playback_seconds);
  clock.calibrate(utc_ms,before,after);
  const slices=new WatchSlices(day,(key,request)=>tracks.read(path+key,AbortSignal.any([request,AbortSignal.timeout(12000)])));
  slices.at(clock.seconds(after),after);
  return {...found,day,clock,slices};
}

export class OperationsWatch{
  constructor(options){this.weatherReports={};Object.assign(this,options);}
  start(){
    this.session=new AbortController();
    this.english=readHomeLanguage()==='en';
    this.panel=watchPanel(this.document,this.english);
    const {root,w,t}=this.panel;
    this.style=this.document.createElement('link');
    this.style.rel='stylesheet';this.style.href=new URL('./operations_watch.css',import.meta.url).href;
    this.document.head.append(this.style);this.document.body.append(root);
    this.document.body.dataset.aamWatch='active';
    // Let Cesium distinguish taps from map drags/pinches, even when the
    // press starts on the label of a city. Keyboard activation stays native.
    this.globe.setWatchNavigation(true,({x,y})=>{
      if(w.overview.hidden)return false;
      for(const city of w.overview.querySelectorAll('[data-city]')){
        if(city.hidden)continue;
        const box=city.getBoundingClientRect();
        if(x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom){
          city.click();return true;
        }
      }
      return false;
    });
    if(this.settings){
      // Share the map settings and weather shortcut, but never persist a
      // replay's station or change the planner's next-departure weather.
      this.sceneControl=sceneLookSetting({document:this.document,choices:this.choices,normalize:this.normalize,
        defaults:this.readLook(),storage:false,language:this.english?'en':'ko',
        apply:value=>{
          // Graphics choices do not disconnect the live weather feed.
          const previous=this.look??this.readLook();
          if(previous.time!==value.time||previous.weather!==value.weather)this.override=true;
          this.look={...value,observedWind:previous.observedWind};
          if(this.override)delete this.look.station;
          else this.look.station=previous.station;
          this.applySceneLook(this.look);
        }});
      this.settingsHome=this.settings.parentElement;
      this.settings.replaceWith(this.sceneControl.row);
      // The replay's own graphics choices stand where the map's stood, with the other graphics settings.
      const mine=this.sceneControl.parts?.graphics,theirs=this.document.querySelector?.('#quality-settings [data-scene-part="graphics"]');
      if(mine&&theirs&&theirs!==mine){theirs.replaceWith(mine);this.graphicsHome=theirs;}
    }
    this.tools=[['simulation',t('시간 탐색','Timeline')],['analysis',t('운항 분석','Analytics')],
      ['environment',t('실시간 동기화','Sync now')],['library',t('초기화','Reset')]];
    this.traffic=[];this.parked=[];this.lastUI=0;this.sequence=0;this.epoch=--nextEpoch;
    this.region='all';this.weatherCity='seoul';
    this.nextClock=this.nextWeather=0;this.connected=false;
    this.globe.ownSource('scenario');
    this.globe.setWatchCrew(true);
    this.globe.flightTrack.clear();
    this.globe.trajectory.clear();
    this.hide();
    w.rate.onchange=()=>this.move(0,Number(w.rate.value));
    w.seek.oninput=()=>{
      if(!this.clock)return;
      this.seek(this.day.start+Number(w.seek.value),this.clock.speed);
    };
    w.query.oninput=()=>{this.lastUI=0;};
    this.panel.board.openPort=id=>{this.hide();this.openPort(id);};
    w.regions.onclick=e=>{
      const city=e.target.closest('[data-region]')?.dataset.region;
      if(city)this.showRegion(city);
    };
    w.overview.onclick=e=>{
      const city=e.target.closest('[data-city]')?.dataset.city;
      if(city)this.showRegion(city);
    };
    w.rows.onclick=e=>{
      const id=e.target.closest('[data-id]')?.dataset.id;
      const flight=(this.traffic.find(r=>r.flight.id===id)??this.parked.find(r=>r.flight.id===id))?.flight;
      if(flight){this.hide();this.focus(flight.aircraft);}
    };
    root.onclick=e=>{
      const key=e.target.closest('[data-do]')?.dataset.do;
      switch(key){
        case 'reset':case 'sync':this.sync(key==='reset');break;
        case 'overtime':
          if(this.day)this.seek(this.day.start+DAY,0);
          break;
        case 'play':this.move(0,this.clock?.speed?0:Number(w.rate.value));break;
        case 'prev':case 'next':this.move(key==='prev'?-300:300,this.clock?.speed);break;
        case 'peak':
          if(this.area)this.seek(this.area.start+this.area.airborne.indexOf(Math.max(...this.area.airborne))*60,1);
          break;
        case 'openSchedule':this.drawer(this.view==='schedule'?null:'schedule');break;
        case 'analysis':case 'fleet':case 'schedule':this.drawer(key);break;
        case 'hide':case 'fold':this.hide();break;
        default:return;
      }
      this.lastUI=0;
    };
    this.document.addEventListener('visibilitychange',()=>this.resume(),{signal:this.session.signal});
    this.document.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&this.view&&!this.document.querySelector('dialog[open]')){this.hide();e.preventDefault();}
    },{signal:this.session.signal,capture:true});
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
    this.panel.overview(this.globe,this.day,this.traffic);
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
    this.panel.root.hidden=rested;
    if(rested&&this.weatherDialog?.open)this.weatherDialog.close();
    this.resume();
  }
  resume(){
    clearTimeout(this.timer);
    if(this.rested||this.document.hidden){
      this.slices?.rest();this.syncRequest?.abort();this.weatherRequest?.abort();
    }else{this.nextClock=this.nextWeather=this.lastUI=0;this.epoch=--nextEpoch;this.tick();}
  }
  toggle(id){
    if(id==='environment'||id==='library'){this.sync(id==='library');return;}
    const timeline=id==='simulation';
    if(timeline?this.view==='timeline':['fleet','analysis'].includes(this.view))this.hide();
    else this.drawer(timeline?'timeline':'analysis');
  }
  hide(){this.drawer(null);}
  showRegion(region,instant=false){
    if(!this.day)return;
    this.countryView=null;
    this.region=this.day.regions?.[region]?region:'all';
    this.area=regionalDay(this.day,this.region);
    this.panel.prepare(this.area,this.region);
    this.panel.regions(this.traffic);
    if(this.view==='schedule')this.refreshSchedule();
    this.lastUI=0;
    const city=this.region==='ulsan'?'ulsan':'seoul';
    if(city!==this.weatherCity){
      this.weatherCity=city;this.showWeather(city);
    }
    if(!this.day.regions?.ulsan)return;
    const bounds=watchBounds(this.area.ports,this.region==='all');
    if(!bounds)return;
    const {globe}=this;
    globe.motion.cancel();globe.stopTracking();globe.select(null);
    const destination=globe.C.Rectangle.fromDegrees(...bounds);
    const fit=()=>this.fitRegion(destination);
    if(instant||this.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches)fit();
    else globe.queueWatchView(fit);
  }
  fitRegion(destination){
    const {globe}=this,{camera}=globe.viewer;
    camera.setView({destination});
    if(this.region!=='all'||!globe.freeWatchMap?.()||globe.is2D())return;
    const {Cartesian3}=globe.C;
    this.countryView={destination,aspect:camera.frustum.aspectRatio,
      eye:Cartesian3.clone(camera.positionWC),direction:Cartesian3.clone(camera.directionWC),up:Cartesian3.clone(camera.upWC)};
  }
  resizeCountryView(){
    const {globe,countryView:view}=this;
    if(!view)return;
    if(!globe.freeWatchMap()||globe.is2D()||globe.transitioning||globe.approach){
      this.countryView=null;return;
    }
    // Ignore drawing-buffer rounding. Wait for a settled aspect ratio in
    // the existing watch tick, and never recenter after the user navigates.
    const {camera}=globe.viewer,aspect=camera.frustum.aspectRatio;
    if(!(aspect>0&&Number.isFinite(aspect))||Math.abs(aspect/view.aspect-1)<.02){
      view.pending=undefined;return;
    }
    if(view.pending!==aspect){view.pending=aspect;return;}
    this.countryView=null;
    const {equalsEpsilon}=globe.C.Cartesian3;
    if(equalsEpsilon(camera.positionWC,view.eye,1e-12)&&equalsEpsilon(camera.directionWC,view.direction,1e-12)&&
        equalsEpsilon(camera.upWC,view.up,1e-12))this.fitRegion(view.destination);
  }
  drawer(view){
    const {w,actions}=this.panel;
    this.view=view;w.drawer.hidden=!view||view==='timeline';w.timeline.hidden=view!=='timeline';
    actions.openSchedule.setAttribute('aria-expanded',String(view==='schedule'));
    w.drawer.dataset.view=view??'';
    for(const key of ['analysis','fleet','schedule']){
      w[key].hidden=view!==key;actions[key].setAttribute('aria-pressed',String(view===key));
    }
    if(view==='schedule')this.refreshSchedule();
    this.lastUI=0;
  }
  refreshSchedule(){
    if(this.area&&this.clock&&Number.isFinite(this.time))
      this.panel.board.paint(this.area,this.time,this.clock.serviceDay(Date.now()));
  }
  clockLabel(){
    const {t}=this.panel;
    return !this.connected?t('시각 확인 중','Connecting'):this.clock?.live?t('실시간','Live'):
      this.clock?.speed?t('시간 탐색','Exploring'):t('일시정지','Paused');
  }
  millis(){return this.clock?.date(Date.now()).getTime()??null;}
  status(){
    return {loaded:!!this.day,control_open:!!this.day,clock:clockText(this.time??0),time_s:this.time,
      state:this.clock?.speed?'playing':'paused',speed:this.clock?.speed??0};
  }
  schedule(id){return watchSchedule(this.day,id,this.time);}
  showSchedule(id){
    if(!this.day?.ports[id])return;
    if(!this.area.ports[id])this.showRegion('all',true);
    this.drawer('schedule');
    this.panel.board.selectPort(id);
  }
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
  openWeather(){
    if(!this.sceneControl||this.weatherDialog?.open)return;
    const control=this.sceneControl,home=control.row.parentElement;
    const popup=weatherDialog({document:this.document,control,home,language:this.english?'en':'ko',windHint:this.conditions});
    this.weatherDialog=popup.dialog;
    this.document.body.append(popup.dialog);
    popup.dialog.addEventListener('close',()=>popup.dialog.remove(),{once:true});
    popup.open();
  }
  move(delta,speed){
    if(this.clock)this.seek(this.clock.seconds(Date.now())+delta,speed);
  }
  seek(seconds,speed){
    if(speed)this.panel.w.rate.value=String(speed);
    if(Math.abs(seconds-this.clock.seconds(Date.now()))>1)this.epoch=--nextEpoch;
    this.clock.move(seconds,speed,Date.now());this.lastUI=0;
  }
  sync(reset){
    this.override=false;this.clock?.sync();this.panel.w.rate.value='1';
    this.nextClock=this.nextWeather=0;this.epoch=--nextEpoch;this.skyKey='';
    if(reset){
      this.panel.w.query.value='';this.panel.board.reset();this.hide();
      if(this.day?.regions?.ulsan)this.showRegion('all',true);
      else{this.globe.select(null);this.globe.reset(true);}
    }
  }
  checkDay(now){
    const day=this.clock.serviceDay(now);
    if(this.serviceDay===undefined){this.serviceDay=day;return;}
    if(day<=this.serviceDay)return;
    this.serviceDay=day;
    // Reset only this monitor. Keep the user's region and camera position.
    this.override=false;this.skyKey='';this.nextWeather=0;
    this.weatherRequest?.abort();
    if(this.weatherDialog?.open)this.weatherDialog.close();
    if(!this.clock.live)return;
    this.epoch=--nextEpoch;
    this.globe.flightTrack.clear();this.globe.trajectory.clear();
    if(this.globe.selected){this.globe.stopTracking();this.globe.select(null);}
    this.lastUI=0;
    return true;
  }
  async refreshClock(){
    this.syncRequest?.abort();
    this.syncRequest=new AbortController();
    const {signal}=this.syncRequest,{ahead}=this;
    this.ahead=null;
    this.nextClock=Date.now()+60000;
    try{
      const {day,revision,clock,slices,utc_ms,before,after}=await (ahead??openWatchDay(signal,this.revision));
      if(signal.aborted){slices?.close();return;}
      if(day){
        for(const port of Object.values(day.ports))port.name=portName(port.name,this.english);
        this.slices?.close();this.epoch=--nextEpoch;
        this.day=day;this.revision=revision;this.clock=clock;this.slices=slices;
        this.traffic=[];this.parked=[];this.showRegion(this.region,true);this.skyKey='';this.nextWeather=0;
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
    const cities=this.day.regions?.ulsan?['seoul','ulsan']:['seoul'];
    await Promise.all(cities.map(async city=>{
      try{
        const report=await read(base+'weather?region='+city,signal);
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
    const text=this.panel.weather(point,kind,label,city,active);
    if(active){
      this.conditions=text;
      this.point=point?.stale?null:point;this.kind=this.point?kind:'unknown';
      this.skyKey='';
    }
    return !!point&&!point.stale;
  }
  tick(){
    if(this.session.signal.aborted||this.rested||this.document.hidden)return;
    const now=Date.now(),{w,t}=this.panel;
    if(now>=this.nextClock)this.refreshClock();
    let message='';
    if(!this.clock){
      message=this.nextClock-now<=5000?t('대표 계획 연결 실패. 재시도 중','Plan unavailable. Retrying'):
        t('운항 정보 불러오는 중','Loading operations');
    }else{
      const rollover=this.checkDay(now);
      if(now>=this.nextWeather)this.refreshWeather();
      const time=this.clock.seconds(now),slot=this.slices.at(time,now,{speed:this.clock.speed,
        runsOn:this.traffic.some(row=>row.interval&&row.interval.end===undefined)});
      if(!slot.rows)message=slot.failed?t('항적 연결 실패. 재시도 중','Track unavailable. Retrying'):t('항적 불러오는 중','Loading tracks');
      else if(!this.connected)message=t('서버 연결 확인 중. 마지막 시각 기준','Reconnecting. Using last clock offset');
      if(time<this.time-1||Math.abs(time-this.time)>Math.max(25,this.clock.speed))this.epoch=--nextEpoch;
      this.time=time;
      const skyKey=Math.floor(time/3600);
      if(!this.override&&this.skyKey!==skyKey){
        this.look=watchSky(this.sceneControl?.value??this.readLook(),this.point,this.kind,time,this.choices.weather);
        this.sceneControl?.reflect(this.look);
        this.applySceneLook(this.look);this.skyKey=skyKey;
      }
      const closed=time>=this.day.last_in_block;
      // Overnight the only changes are stand releases. Avoid projecting a
      // stationary fleet on every animation tick. A seek still applies at once.
      const due=closed&&this.sent>=this.day.last_in_block?Math.floor(time)!==Math.floor(this.sent):time!==this.sent;
      if((slot.rows||rollover)&&(due||this.sentEpoch!==this.epoch||this.speed!==this.clock.speed)){
        if(this.speed!==this.clock.speed)this.globe.sceneAtmosphere?.setMotion(this.clock.speed!==0);
        this.sent=slot.rows?time:undefined;this.sentEpoch=this.epoch;this.speed=this.clock.speed;
        this.traffic=slot.rows?trafficAt(this.day,slot.rows,time,slot.following):[];
        this.parked=parkedAt(this.day,time,this.traffic);
        this.panel.regions(this.traffic);
        const snapshot=watchSnapshot(this.globe.C,this.day,this.traffic.concat(this.parked),time,this.speed,this.epoch,++this.sequence);
        this.globe.replace(snapshot);this.onFrame(snapshot);this.globe.viewer.scene.requestRender();
        if(slot.rows)this.shown?.();
      }
      this.resizeCountryView();
      this.panel.overview(this.globe,this.day,this.traffic);
      if(this.view&&now-this.lastUI>=160){
        this.lastUI=now;
        if(this.view==='timeline')this.panel.timebar(time,this.clock);
        if(this.view==='schedule')this.refreshSchedule();
        const local=this.region==='all'?this.traffic:this.traffic.filter(r=>r.flight.region===this.region);
        if(this.view==='analysis'){
          this.panel.totals(this.area,time);
          if(slot.rows||rollover)this.panel.analysis(local,time>=this.area.last_in_block);
        }
        if(this.view==='fleet'&&(slot.rows||rollover)){
          const parked=this.region==='all'?this.parked:this.parked.filter(r=>r.flight.region===this.region);
          this.panel.fleet(this.area,local.concat(parked),this.find(this.globe.selected));
        }
      }
    }
    // Put up once it has lasted, taken down as soon as it is over; nothing is written while nothing changes.
    if(!message)this.noticeSince=null;
    else this.noticeSince??=now;
    const shown=message&&now-this.noticeSince>=NOTICE_AFTER_MS?message:'';
    if(w.notice.textContent!==shown)w.notice.textContent=shown;
    if(w.notice.hidden!==!shown)w.notice.hidden=!shown;
    this.timer=setTimeout(()=>this.tick(),this.clock?.speed?80:125);
  }
  destroy(){
    if(this.session.signal.aborted)return;
    this.session.abort();clearTimeout(this.timer);this.unfollow?.();
    this.syncRequest?.abort();this.weatherRequest?.abort();this.slices?.close();tracks.close();
    if(this.sceneControl){
      // Return the planner's own controls so it retains its departure conditions.
      this.settingsHome?.append(this.settings);
      if(this.graphicsHome){this.sceneControl.parts.graphics.replaceWith(this.graphicsHome);this.graphicsHome=null;}
      this.sceneControl.row.remove();
    }
    this.weatherDialog?.remove();this.panel.root.remove();this.style.remove();delete this.document.body.dataset.aamWatch;
    if(this.globe.viewer.isDestroyed())return;
    this.globe.setWatchNavigation(false);
    this.globe.setWatchCrew(false);
    this.globe.flightTrack.clear();this.globe.trajectory.clear();
    this.globe.dropSource('scenario');this.globe.ownSource('scenario');
    this.globe.sceneAtmosphere?.setMotion(true);
    this.applySceneLook(this.readLook());
  }
}


