// The flight's own windows in the studio frame: what it is set to, its run, its readings, the flight picture and
// what the cameras gave. Every route of the reality view is flown in them.
// Beside a campus course the receiver is a map of what the cameras saw, drawn on the flight's own clock: the
// reference camera stays in the simulator and the receiver returns only the identity of a processed exposure.
// Away from the campus (`solo`: the city street, the Gwangnaru field) the receiver shows the cameras themselves.
import {interpolateFlight} from '../drone_controls.js';
import {FlightTimeline,TIMELINE} from '../flight_timeline.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {bottomStrip,closeMenu,PHONE,reading,sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {bracket,ExposureClock,turnBetween} from '/visualization/drone_street_motion.js';
import {forecastVelocity} from '/visualization/drone_inertial_navigation.js';
import {COMPASS,COMPASS_EN,WIND_SPEEDS} from '/visualization/drone_windsock.js';
import {photorealStudent} from './photoreal_layer.js';
import {VisualFixLink} from './visual_fix_link.js';

function flightAt(a,b,f,time){
  if(!f||a===b)return a;
  const state=interpolateFlight(a,b,f);
  state.time_s=time;
  state.phase=a.phase;
  for(const key of ['north_mps','east_mps']){
    if(Number.isFinite(a[key])&&Number.isFinite(b[key]))state[key]=a[key]+f*(b[key]-a[key]);
  }
  const route=a.urban_course,wrap=b.urban_course.lap>route.lap?route.planned_m:0;
  const distance=route.progress_m+f*(b.urban_course.progress_m+wrap-route.progress_m);
  state.urban_course=wrap&&distance>=route.planned_m
    ?{...b.urban_course,progress_m:distance-route.planned_m}:{...route,progress_m:distance};
  let byId;
  state.urban_actors=a.urban_actors.map((actor,i)=>{
    let next=b.urban_actors[i];
    if(next?.id!==actor.id){byId??=new Map(b.urban_actors.map(s=>[s.id,s]));next=byId.get(actor.id);}
    if(!next)return actor;
    const v={...actor};
    for(const k of ['north_m','east_m','height_m','travel_m'])if(Number.isFinite(actor[k]))v[k]+=f*(next[k]-v[k]);
    v.heading_deg+=f*turnBetween(actor.heading_deg,next.heading_deg);
    v.phase_rad+=f*turnBetween(actor.phase_rad,next.phase_rad,2*Math.PI);
    return v;
  });
  return state;
}

// Where a flight can be flown: the choice in the window, the route it stands for, its name, and its group.
const ROUTES=[
  ['lakeside','campus_lakeside','일감호','Ilgam Lake'],
  ['landing_route','campus_landing_route','고고도 착륙','High-altitude landing'],
  ['landing','campus_landing','단거리 착륙','Short landing trial'],
  ['campus','campus_loop','캠퍼스','Campus'],
  ['relief','campus_loop','경사지','Hillside'],
  ['campus_street_users','campus_street_users','보행자와 자전거','Pedestrians and cyclists'],
  ['campus_arts','campus_arts','예술문화관','Art & Design Building'],
  ['campus_library_corner','campus_library_corner','도서관 둘레','Library circuit'],
  ['campus_round_trip','campus_round_trip','도로 왕복','Road round trip'],
  ['campus_library','campus_library','도서관 광장','Library plaza'],
  ['street_pass','street_pass','시가지 왕복','City flyby'],
  ['manual','manual','시가지 자유 비행','Free flight over the city'],
  ['field','field','광나루','Gwangnaru'],
];

export class BlockComparison {
  // Beside the map of a campus course, unless made for a route away from the campus.
  get paired(){return !this.solo;}
  // The flight's own reports, drawn by the flight's clock (flight_timeline.js): where the aircraft is now.
  // The line is this computer's own, so a late report is covered by carrying on and the picture is never let
  // fall far behind to wait for one: a pilot steers by it.
  get timeline(){return this.reports??=new FlightTimeline({...TIMELINE,maxDelayS:.1,holdS:2,releaseS:2});}
  constructor(studio){
    this.studio=studio;this.frames=new Map();this.exposures=[];this.draws=[];this.arrivals=[];this.cameraTimes=[];
    // The fused road user tracks are carried on from the newest exposure by their own motion, so the map and the
    // flight picture show the flight's present moment. The earlier tracker (`tracker=legacy` on the address) is
    // drawn between two exposures and stays a reserve behind the newest one.
    this.clock=new ExposureClock({live:new URLSearchParams(studio.win?.location?.search).get('tracker')!=='legacy'});
    this.exposureIds=new WeakMap();
    const t=(ko,en)=>studio.text(ko,en);
    const course=studio.urban?.course;
    this.solo=!course;
    this.lakeside=course?.traffic_profile==='lakeside';
    this.courseId=course?.id??studio.routeId;this.landing=Boolean(course?.landing);
    const dialog=this.dialog=studio.doc.createElement('dialog');
    dialog.className='block-comparison';
    dialog.dataset.kind=this.solo?'solo':'paired';
    // The drone's own picture on the left and the rebuilt one on the right. The menu 표시 can give the whole stage
    // to the rebuilt one, with the drone's picture in a small window over it.
    dialog.dataset.layout=this.solo?studio.soloLayout??'split':
      studio.blockLayout??(new URLSearchParams(studio.win.location.search).get('layout')==='inset'?'inset':'split');
    dialog.setAttribute('aria-label',this.solo?t('비행과 카메라 수신','Flight and camera receiver'):t('비행과 리얼리티 뷰','Flight and reality view'));
    dialog.innerHTML=`<div class="block-panes">
        <section class="block-external" aria-label="${t('비행 화면','Flight view')}"></section>
        <section class="block-receiver" aria-label="${this.solo?t('카메라 수신','Camera receiver'):t('리얼리티 뷰','Reality view')}"><p data-wait role="status">${t('카메라 대기 중','Waiting for cameras')}</p></section>
        <span data-observation-delay role="status" hidden>${t('지도 관측 지연','Map observations delayed')}</span>
      </div>`;
    // One panel holds what the flight is set to and how its links go; the strip under the pictures holds its run and
    // its readings, as on every page that flies.
    const part=(className,html)=>{const node=studio.doc.createElement('div');node.className=className;node.innerHTML=html;return node;};
    const flight=part('block-flight',`<section id="block-settings" class="block-settings" role="group" aria-label="${t('비행 설정','Flight settings')}">
          <label>${t('경로','Route')}<select class="adt-select" data-course></select></label>
          <label>${t('조종','Control')}<select class="adt-select" data-pilot><option value="auto">${t('자동 비행','Automatic')}</option><option value="manual">${t('직접 조종','Direct control')}</option></select></label>
          <label>${t('환경','Conditions')}<select class="adt-select" data-weather><option value="day">${t('주간','Day')}</option><option value="overcast">${t('흐림','Overcast')}</option><option value="dusk">${t('해질녘','Dusk')}</option></select></label>
          <label>${t('비행 고도','Flight altitude')}<select class="adt-select" data-level></select></label>
          <label>${t('바람','Wind')}<select class="adt-select" data-wind>${Object.entries(WIND_SPEEDS).map(([id,item])=>`<option value="${id}">${t(item.label,item.label_en)}${item.mps?' '+item.mps+' m/s':''}</option>`).join('')}</select></label>
          <label>${t('풍향','Wind from')}<select class="adt-select" data-wind-from>${COMPASS.map((name,index)=>`<option value="${index*45}">${t(name,COMPASS_EN[index])}</option>`).join('')}</select></label>
        </section>
        <ul class="block-keys" aria-label="${t('조종 키','Control keys')}">
          <li><kbd data-code="KeyW">W</kbd><kbd data-code="KeyS">S</kbd><span>${t('전후','Forward, back')}</span></li>
          <li><kbd data-code="KeyA">A</kbd><kbd data-code="KeyD">D</kbd><span>${t('좌우','Left, right')}</span></li>
          <li><kbd data-code="KeyQ">Q</kbd><kbd data-code="KeyE">E</kbd><span>${t('회전','Turn')}</span></li>
          <li><kbd data-code="KeyZ">Z</kbd><kbd data-code="KeyX">X</kbd><span>${t('상하','Up, down')}</span></li>
          <li data-lift><kbd data-code="Space">Space</kbd><span>${t('이착륙','Take off, land')}</span></li>
        </ul>
        <details class="block-more"><summary>${t('시험 조건','Test conditions')}</summary><div class="block-settings">
          <label>${t('카메라','Camera')}<select class="adt-select" data-camera-mode><option value="live">${t('실시간 인식','Live perception')}</option><option value="precision">${t('2048 px 원본','2048 px originals')}</option></select></label>
          <label>${t('교통','Traffic')}<select class="adt-select" data-traffic><option value="crossing">${t('혼잡','Busy')}</option><option value="standard">${t('보통','Normal')}</option></select></label>
          <label class="adt-check block-record" title="${t('카메라 원본 저장, 기록 재생 보기에서 확인','Camera originals saved, opened in the Recordings view')}"><input type="checkbox" data-record><span>${t('원본 기록','Record originals')}</span></label>
          <label class="adt-check block-gps-denied" title="${t('비행 중 GPS 차단, 아래 카메라 영상과 항공사진 매칭으로 위치 추정','GPS cut in flight, position from the down camera matched to the aerial photograph')}"><input type="checkbox" data-gps-denied><span>${t('GPS 끊김','GPS denied')}</span></label>
        </div></details>
        <section class="block-state"><h3>${t('비행 상태','Flight status')}</h3><dl class="block-diagnostics">
          <div><dt>${this.solo?t('이륙점 거리','From launch'):t('비행 거리','Distance flown')}</dt><dd data-distance>0 m</dd></div>
          <div><dt>${t('방위','Heading')}</dt><dd data-heading>—</dd></div>
          <div><dt>${t('카메라 수신','Camera link')}</dt><dd data-link></dd></div>
          <div hidden><dt>${t('인식 결과 전송','Recognition link')}</dt><dd data-link-result></dd></div>
          <div hidden><dt>${t('영상 전송 대비','Against video')}</dt><dd data-link-saving></dd></div>
          <div><dt>${t('실사화','Photoreal')}</dt><dd data-photoreal></dd></div>
          <div class="block-visual-fix" hidden><dt>${t('영상 위치','Visual fix')}</dt><dd data-visual-fix></dd></div>
        </dl></section>`);
    this.picture=part('block-picture','');this.picture.hidden=true;
    const bar=studio.host.studioFrame,phone=studio.win.matchMedia?.(PHONE)?.matches;
    this.panel=sidePanel(studio.doc,dialog,{title:t('비행 조건','Flight settings'),open:!phone,onToggle:()=>studio.paintBar?.()});
    this.panel.body.append(flight);
    const strip=this.strip=bottomStrip(studio.doc,dialog,{label:t('비행','Flight')});
    strip.root.classList.add('block-strip');
    const phase=part('block-phase','<span data-phase role="status"></span>');
    const cells=[['time',t('비행 시간','Flight time'),''],['groundspeed',t('대지속도','Ground speed'),'km/h'],['height',t('고도','Altitude'),'m']].map(([key,name,unit])=>{
      const cell=reading(studio.doc,name,unit),value=cell.root.querySelector('.adt-num__value');
      value.setAttribute('data-'+key,'');value.textContent=key==='time'?'0:00':'–';return cell.root;});
    const run=part('block-controls',`<button class="adt-btn" type="button" data-exit hidden>${t('비행 종료','End flight')}</button>
        <button class="adt-btn adt-btn--primary" type="button" data-run autofocus></button>`);
    const way=part('block-course',`<progress value="0" max="1" aria-label="${t('비행 진행 거리','Distance flown on course')}"></progress>`);
    strip.add(phase,...cells);strip.rule();strip.add(run,way);
    dialog.append(this.picture);
    this.el=s=>dialog.querySelector(s);this.run=this.el('[data-run]');
    // The two pictures are two things. The flight picture is the drone's own footage of the world as it is, and is
    // only that. The reality view is the operator's reconstruction of it from the recognition messages alone (P2D),
    // and how it looks is chosen inside it (street_panel.js `3D 모델 | 실사화`): as 3D models, or as a photograph
    // painted by the photoreal student, offered when the server has one (photoreal_layer.js).
    if(!this.solo)void photorealStudent().then(described=>{this.photorealStudent=described;});
    this.face('start',t('비행 시작','Start flight'));
    this.traffic=this.el('[data-traffic]');
    // The wind the flight is flown in (the native airframe is given it at the start): its speed, and where it
    // blows from. The flight's forecast path and the reality view's wind arrow follow it.
    this.wind=this.el('[data-wind]');this.windFrom=this.el('[data-wind-from]');
    const query=new URLSearchParams(studio.win.location.search);
    const asked=studio.blockWind??query.get('wind');
    this.wind.value=asked in WIND_SPEEDS?asked:'calm';
    const from=Number(studio.blockWindFrom??query.get('wind_from')??270);
    this.windFrom.value=String(Number.isFinite(from)?Math.round((from%360+360)%360/45)%8*45:270);
    const showWind=()=>{this.windFrom.closest('label').hidden=this.wind.value==='calm'||this.wind.closest('label').hidden;};
    this.wind.onchange=()=>{studio.blockWind=this.wind.value;showWind();};
    this.windFrom.onchange=()=>{studio.blockWindFrom=Number(this.windFrom.value);};
    this.showWind=showWind;
    this.weather=this.el('[data-weather]');this.record=this.el('[data-record]');
    this.weather.value=studio.weather??'day';
    // Another light is another scene: the same windows are made again for it.
    this.weather.onchange=()=>{studio.weather=this.weather.value;void studio.reopen(studio.routeId,true);};
    this.record.checked=Boolean(studio.blockRecord);
    this.record.onchange=()=>{studio.blockRecord=this.record.checked;};
    // GPS 끊김 시험: from the moment it is ticked, also in flight, the down lens's pictures place the aircraft
    // (visual_fix_link.js); the map draws where they put it, and this window says how far that is from the truth.
    this.gpsDenied=this.el('[data-gps-denied]');
    const launch=course?.launch_ne_m,urban=studio.urban;
    if(this.solo||!urban?.downLensPicture||!Array.isArray(launch))this.gpsDenied.closest('label').hidden=true;
    else{
      this.visualFix=new VisualFixLink({session:()=>studio.session,launch,onChange:shown=>this.showVisualFix(shown)});
      this.downLens=urban.onDownLens=state=>this.visualFix.offer(state,()=>urban.downLensPicture());
      this.gpsDenied.checked=Boolean(studio.blockGpsDenied);
      this.gpsDenied.onchange=()=>{studio.blockGpsDenied=this.gpsDenied.checked;this.visualFix.set(this.gpsDenied.checked);};
      this.visualFix.set(this.gpsDenied.checked);
    }
    if(this.lakeside){
      this.traffic.options[0].textContent=t('양방향 차량 행렬','Two-way convoys');
      const parking=studio.doc.createElement('option');parking.value='parking_pass';
      parking.textContent=t('버스의 주차열 가림','Bus passing parked cars');this.traffic.append(parking);
    }
    this.level=this.el('[data-level]');
    this.cameraMode=this.el('[data-camera-mode]');
    // Flown by hand it starts in the air over the launch point and the course is not flown for it.
    const pilot=this.pilot=this.el('[data-pilot]');
    // Over the city and over the field there is no course to fly: the flight is the pilot's.
    const free=this.courseId==='manual'||this.courseId==='field';
    const wanted=studio.blockPilot??new URLSearchParams(studio.win.location.search).get('pilot');
    pilot.value=free||(wanted==='manual'&&!this.landing)?'manual':'auto';
    dialog.dataset.pilot=pilot.value;
    pilot.onchange=()=>{studio.blockPilot=dialog.dataset.pilot=pilot.value;};
    const trial=this.trial=this.el('[data-course]');
    // A campus course the server does not offer is left out, once the server has said which it offers.
    const offered=studio.campusConfig?.courses;
    const groups=[[t('건국대 캠퍼스','Konkuk campus'),id=>id.startsWith('campus_')],[t('시가지, 광나루','City street, Gwangnaru'),id=>!id.startsWith('campus_')]];
    for(const [name,belongs] of groups){
      const group=studio.doc.createElement('optgroup');group.label=name;
      for(const [value,id,ko,en] of ROUTES){
        if(!belongs(id))continue;
        if(id.startsWith('campus_')&&id!==this.courseId&&offered&&
          !offered.some(row=>row.id===id&&(!id.startsWith('campus_landing')||row.landing)))continue;
        const option=studio.doc.createElement('option');option.value=value;option.textContent=t(ko,en);group.append(option);
      }
      if(group.children.length)trial.append(group);
    }
    trial.value=this.courseId==='campus_loop'?(studio.blockTerrain==='relief'?'relief':'campus'):
      ROUTES.find(([,id])=>id===this.courseId)?.[0]??'lakeside';
    studio.urban?.world?.showTerrainTrial?.(trial.value==='relief');
    trial.onchange=()=>{
      const next=ROUTES.find(([value])=>value===trial.value)?.[1];
      if(next==='campus_loop')studio.blockTerrain=trial.value;
      // Another route is another scene: the same windows are made again for it, with the route still in hand.
      if(next&&next!==this.courseId)void studio.reopen(next).then(()=>studio.block?.trial.focus({preventScroll:true}));
      else studio.urban?.world?.showTerrainTrial?.(trial.value==='relief');
    };
    this.cameraMode.value=studio.blockCameraMode??(new URLSearchParams(studio.win.location.search).get('precision')==='1'?'precision':'live');
    this.cameraMode.onchange=()=>{studio.blockCameraMode=this.cameraMode.value;};
    if(this.landing)this.cameraMode.value='live';
    // Only what the route lets be chosen is shown: a landing is flown for the pilot at its own height, a course
    // without scripted traffic has none to set, and away from the campus the cameras are shown as they are.
    const unused=this.landing?[this.cameraMode,this.traffic,this.level,this.pilot]:
      this.solo?[this.cameraMode,this.traffic,this.level,...(free?[this.pilot]:[]),...(this.courseId==='field'?[this.weather]:[])]:
      course?.traffic_profile?[]:[this.traffic];
    for(const control of unused)control.closest('label').hidden=true;
    // The wind is set for the campus flights, whose airframe makes a forecast in it.
    if(this.solo)this.wind.closest('label').hidden=true;
    this.showWind();
    const addLevel=(key,name,height)=>{
      const option=studio.doc.createElement('option');option.value=key;option.textContent=name+' '+height+' m';this.level.append(option);
    };
    if(course?.low_observation_height_m)addLevel('low',t('저고도','Low'),course.low_observation_height_m);
    addLevel('standard',t('기본','Standard'),course?.cruise_height_m??12);
    if(course?.high_observation_height_m)addLevel('high',t('고고도','High'),course.high_observation_height_m);
    const preferredLevel=studio.blockLevel??new URLSearchParams(studio.win.location.search).get('level');
    this.level.value=[...this.level.options].some(option=>option.value===preferredLevel)?preferredLevel:
      course?.low_observation_height_m?'low':'standard';
    this.level.onchange=()=>{studio.blockLevel=this.level.value;};
    // One height is nothing to choose.
    if(this.level.options.length<2)this.level.closest('label').hidden=true;
    const traffic=studio.blockTraffic??new URLSearchParams(studio.win.location.search).get('traffic');
    this.traffic.value=[...this.traffic.options].some(option=>option.value===traffic)?traffic:'crossing';
    this.traffic.onchange=()=>{studio.blockTraffic=this.traffic.value;};
    this.run.onclick=()=>{
      if(this.finished){studio.stop();void studio.openBlock(true);}
      else if(studio.flight){this.run.disabled=true;studio.send({type:'action',action:'pause'});}
      else studio.begin();
    };
    // Ending a flight in the middle is heard as a flight's end. The page stays as it is, ready for the next one.
    this.exit=this.el('[data-exit]');
    this.exit.onclick=()=>{
      if(studio.flight&&!this.finished)soundCue('ntf.end',{},studio.doc);
      void studio.ready();
    };
    this.onMessage=e=>this.receive(e);studio.win.addEventListener('message',this.onMessage);
    const flightPane=this.el('.block-external');
    // Shown inside the page, under the bar and beside the sidebar: not over them.
    studio.host.append(dialog);flightPane.append(studio.stage);dialog.show();
    this.arrange(dialog.dataset.layout);
    // Repaint the held exposure at the new aspect ratio while the flight is paused.
    this.resize=new studio.win.ResizeObserver(()=>{this.painted=null;});
    this.resize.observe(flightPane);
    const length=studio.urban?.course?.length_m;
    if(length)this.el('[data-distance]').textContent='0 / '+Math.round(length)+' m';
    this.el('[data-phase]').textContent=t('이륙 대기','Ready');
    studio.paintBar?.();
    // A scene that could not be opened (the bar says why) cannot be flown. Another route can still be chosen.
    if(!studio.urban&&!studio.scene){this.run.disabled=true;this.el('[data-phase]').textContent=t('장면 없음','No scene');}
  }
  // The run's one button: a start stands out, a pause does not.
  face(icon,label){
    iconLabel(this.studio.doc,this.run,icon,label);
    this.run.classList?.toggle('adt-btn--primary',icon==='start');
  }
  // The flight's place is given to another view of the page, and taken back (studio.js `show`).
  reveal(visible){
    this.dialog.hidden=!visible;
  }
  // What the rebuilt picture shows and from where is set in the page's bar (studio.js): the switches themselves are the
  // map's own (street_panel.js), so a flight's map and a recording's map answer the same way.
  get map(){return this.dialog.hasAttribute('data-presenting')?this.frame?.contentDocument:null;}
  mapSwitches(){
    const map=this.map;if(!map||this.solo)return [];
    return ['[data-labels]','[data-motion-details]','[data-locator]','[data-walls]','[data-furniture]','[data-terrain]'].map(at=>map.querySelector(at))
      .filter(node=>node&&!node.hidden).map(node=>({label:node.firstChild.textContent.trim(),checked:node.getAttribute('aria-pressed')==='true',press:()=>node.click()}));
  }
  mapView(){
    const now=this.map?.querySelector('[data-mode][aria-pressed=true]')?.dataset.mode;
    return {now,look:mode=>this.map?.querySelector(`[data-mode=${mode}]`)?.click(),whole:()=>this.map?.querySelector('[data-recenter]')?.click(),
      cameras:()=>this.map?.querySelector('[data-open-rig]')?.click(),objects:()=>this.map?.getElementById('street-detections')?.togglePopover()};
  }
  // The reality view asked for its reconstruction as a picture (to paint as a photograph, 실사화): the site's optical
  // scene is this page's, so the operator's picture is drawn here, from the recognition messages alone and at the
  // map's own viewpoint (urban_flight.js operatorPicture), and handed over.
  async operatorPicture({id,width,height}){
    const reply=(answer,transfer=[])=>this.frame?.contentWindow?.postMessage(
      {type:'aerodt.block.operator-picture',session:this.studio.session,id,...answer},this.studio.win.location.origin,transfer);
    try{
      const urban=this.studio.urban;
      if(!urban?.operatorPicture)throw Error('No reconstruction');
      const picture=await urban.operatorPicture(width,height);
      // With the viewpoint it was drawn from (urban_flight.js operatorTold).
      if(this.frame?.contentWindow)reply({picture,view:picture.view??null},[picture]);else picture.close();
    }catch(error){reply({error:String(error?.message??error)});}
  }
  // Another scene is being opened for these windows: nothing is set or started meanwhile.
  busy(message){
    this.setFlightSettingsLocked(true);this.exit.hidden=true;this.run.disabled=true;
    this.el('[data-phase]').textContent=message;
  }
  // The receiver has given its first picture: its pane is shown and the layout can be chosen.
  presenting(){
    delete this.dialog.dataset.connecting;delete this.dialog.dataset.connectionError;
    this.dialog.dataset.presenting='true';this.arrange();
  }
  connect(url){
    if(this.frame)return;
    this.setFlightSettingsLocked(true);
    if(!this.studio.panelKept)this.panel?.close();
    const frame=this.frame=this.studio.doc.createElement('iframe');
    this.dialog.dataset.connecting='true';
    this.connectingText=this.studio.text('카메라 연결 중','Connecting cameras');
    const root=this.studio.doc.documentElement;
    const syncTheme=()=>{
      const child=frame.contentDocument?.documentElement;
      if(child&&root.dataset.theme)child.dataset.theme=root.dataset.theme;
    };
    frame.addEventListener('load',()=>{
      syncTheme();
      const child=frame.contentDocument;
      if(child){
        // Away from the campus the receiver is the page of the camera tabs: inside these windows it drops its own
        // title and its links to the other pages (reality_view.css `[data-embedded]`).
        if(this.solo&&child.body)child.body.dataset.embedded='cameras';
        this.toolEvents=new AbortController();
        const connection=child.getElementById('connection'),panel=child.getElementById('street-panel');
        const linkStatus=()=>{
          if(this.shown)return;
          const notice=panel?.querySelector('[data-notice][data-error]');
          const failed=connection&&['error','invalid','disconnected'].includes(connection.dataset.state);
          if(this.solo){
            // The cameras themselves: the receiver's own word for its link, and its pane from the first picture.
            this.el('[data-link]').textContent=connection?.textContent??'';
            this.dialog.toggleAttribute('data-connection-error',Boolean(failed));
            if(connection?.dataset.state==='live'&&!this.dialog.hasAttribute('data-presenting'))this.presenting();
            return;
          }
          const message=notice?.textContent||(failed?connection.textContent:'');
          // The strip has room for what is wrong; the reason after it is in the tip.
          const phase=this.el('[data-phase]');phase.textContent=(message||this.connectingText).split(': ')[0];phase.title=message;
          this.dialog.toggleAttribute('data-connection-error',Boolean(message));
        };
        this.linkObserver=new MutationObserver(linkStatus);
        for(const node of [connection,panel])if(node)this.linkObserver.observe(node,{attributes:true,attributeFilter:['data-error','data-state'],childList:true,characterData:true,subtree:true});
        linkStatus();
        // The receiver records the flight when 원본 기록 is ticked. Its own bar is hidden in these windows, so how the
        // recording goes is said beside the tick (receiver.js `recordState`).
        const recordFeedback=child.getElementById('record-feedback'),recordName=this.record?.nextElementSibling;
        if(recordFeedback&&recordName){
          const named=recordName.dataset.name??=recordName.textContent;
          const said={recording:this.studio.text('저장 중','saving'),closed:this.studio.text('저장됨','saved'),error:this.studio.text('저장 실패','not saved')};
          const recordStatus=()=>{
            const state=said[recordFeedback.dataset.state];
            recordName.textContent=state?named+', '+state:named;
            this.dialog.toggleAttribute('data-record-error',recordFeedback.dataset.state==='error');
          };
          this.recordObserver?.disconnect();
          this.recordObserver=new MutationObserver(recordStatus);
          this.recordObserver.observe(recordFeedback,{attributes:true,attributeFilter:['data-state']});
          recordStatus();
        }
        child.addEventListener('toggle',()=>{
          const open=child.querySelector('.street-inspect[open],#street-detections:popover-open,#street-layers:popover-open');
          this.dialog.toggleAttribute('data-tool-open',Boolean(open));
        },{capture:true,signal:this.toolEvents.signal});
        // The map is where the pilot looks and clicks: a flying key pressed there flies the aircraft too.
        // A press on it lets go of an open menu of the bar, as a press anywhere else on the page does.
        child.addEventListener('pointerdown',()=>closeMenu(),{capture:true,signal:this.toolEvents.signal});
        for(const type of ['keydown','keyup'])child.addEventListener(type,event=>this.studio.key(event),{capture:true,signal:this.toolEvents.signal});
        frame.contentWindow.addEventListener('blur',()=>this.studio.keyboard.releaseAll(),{signal:this.toolEvents.signal});
      }
    },{once:true});
    this.themeObserver=new this.studio.win.MutationObserver(syncTheme);
    this.themeObserver.observe(root,{attributes:true,attributeFilter:['data-theme']});
    frame.title=this.solo?this.studio.text('카메라 수신','Camera receiver'):this.studio.text('실시간 카메라 인식','Live camera observations');
    frame.src=url.href;this.el('.block-receiver').replaceChildren(frame);
    this.run.disabled=true;this.el('[data-link]').textContent=this.studio.text('카메라 연결 중','Connecting cameras');
    this.el('[data-phase]').textContent=this.connectingText;
  }
  setFlightSettingsLocked(locked){
    for(const control of [this.trial,this.weather,this.cameraMode,this.level,this.traffic,this.wind,this.windFrom,this.pilot,this.record]){
      if(!control)continue;
      control.disabled=locked;
      control.title=locked?this.studio.text('비행 전 변경','Available before flight'):'';
    }
    if(!locked&&this.locked&&!this.studio.win.matchMedia?.(PHONE)?.matches)this.panel?.open();
    this.locked=locked;
    // A flight under way can be ended; before one, and after it, there is nothing to end.
    if(this.exit)this.exit.hidden=!locked;
  }
  // Where the flight picture stands: a pane of its own beside the map, or a small window while the map fills the
  // scene. Until the map has its first exposure the flight picture is all there is to show, and fills it.
  arrange(layout=this.dialog.dataset.layout){
    const dialog=this.dialog,picture=this.el('.block-external');
    dialog.dataset.layout=layout;
    const windowed=layout==='inset'&&dialog.hasAttribute('data-presenting');
    const home=windowed?this.picture:this.el('.block-panes');
    if(picture.parentNode!==home){if(windowed)home.append(picture);else home.prepend(picture);}
    this.picture.hidden=!windowed;
    this.painted=null;this.studio.paintBar?.();
  }
  remember(packet,pass){
    const now=performance.now();
    this.cameraTimes.push(now);
    while(this.cameraTimes.length>2&&this.cameraTimes[0]<now-3000)this.cameraTimes.shift();
    this.frames.set(packet.frame,packet.state);
    if(this.frames.size>48)this.frames.delete(this.frames.keys().next().value);
    if(pass==='detail'){
      const surveys=this.surveyFrames??=new Map();
      surveys.set(packet.frame,packet.state);
      if(surveys.size>2)surveys.delete(surveys.keys().next().value);
    }
  }
  flightState(state){
    const s=this.studio;
    // Each report is kept with the moment it came off the line, not the moment this busy page got round to it.
    const arrived=s.flight?.arrivals?.at(-1);
    this.timeline.push(state,Number.isFinite(arrived)?arrived-performance.timeOrigin:performance.now());
    this.liveMotion=forecastVelocity(this.liveMotion,state.time_s,[state.north_mps,state.east_mps,-state.climb_mps]);
    this.startWhenAligned(state);
    // Away from the campus there is no first map to wait for, and the pass along the street ends on its own landing.
    if(this.solo&&!this.finished){
      if(state.street_pass?.complete){
        this.finished=true;this.setFlightSettingsLocked(false);soundCue('ntf.done',{},s.doc);
        this.run.disabled=false;this.face('start',s.text('다시 비행','Fly again'));
        delete this.run.dataset.sound;this.el('[data-phase]').textContent=s.text('착륙 완료','Landed');
        return;
      }
    }
    if(this.landing&&this.shown&&!this.finished&&!this.landingFinishTimer&&this.isTerminal(state)){
      this.landingFinishTimer=s.win.setTimeout(()=>this.finishFlight(state,s.win.performance.now()),600);
    }
    if(!this.finished&&this.paused!==state.paused){
      this.paused=state.paused;this.run.disabled=false;
      const pair=this.shown&&bracket(this.exposures,this.time??this.shown.time_s);
      this.held=state.paused&&pair?(pair.f>0?pair.b:pair.a):null;
      this.heldFlight=state.paused&&this.observationDelayed?this.externalState:null;
      if(this.shown)this.reportExposure(this.held??this.shown);
      this.face(state.paused?'start':'pause',state.paused?s.text('계속 비행','Resume'):s.text('일시정지','Pause'));
      // Its next press pauses or resumes: heard as a switch, not as the start it was (shell/sound/press_cues.js).
      this.run.dataset.sound=state.paused?'ui.on':'ui.off';
      if(state.paused)this.el('[data-phase]').textContent=s.text('일시정지','Paused');
    }
    if(!this.shown)this.instruments(state);
    const byHand=this.pilot?.value==='manual';
    // Down with too little charge to lift off again: the flight is over.
    const spent=byHand&&state.phase==='ready'&&state.battery_pct<8;
    if(!this.finished&&(state.phase==='collision'||spent)){
      this.failed=true;this.el('[data-phase]').textContent=spent?s.text('배터리 소진','Battery spent'):s.text('비행 충돌','Collision');
      // Flown by hand, that ends the flight and the next one is a press away.
      if(byHand){
        this.finished=true;this.setFlightSettingsLocked(false);
        this.run.disabled=false;this.face('start',s.text('다시 비행','Fly again'));
        delete this.run.dataset.sound;
      }else this.run.disabled=true;
    }
  }
  // The keys the pilot holds, lit on the strip.
  showKeys(held){
    for(const key of this.dialog.querySelectorAll('.block-keys kbd'))key.toggleAttribute('data-held',held.has(key.dataset.code));
  }
  startWhenAligned(state){
    if(!this.waitingTakeoff||!this.groundCameraReady||!state)return;
    if(state.phase!=='ready'){
      if(this.landing&&this.takeoffRequestedAt!=null)this.waitingTakeoff=false;
      return;
    }
    if(state.paused)return;
    if(this.landing){
      if(state.visual_landing?.traffic_hold!==false||state.time_s-(this.departureClearAt??-Infinity)>.5||
        state.time_s-(this.takeoffRequestedAt??-Infinity)<1)return;
      // A queued camera hold can reach the native pilot before takeoff.
      // Keep waiting for the actual airborne acknowledgement.
      this.takeoffRequestedAt=state.time_s;
    }else this.waitingTakeoff=false;
    this.studio.send({type:'action',action:'takeoff'});
  }
  landingObservation(report,state){
    if(!this.landing||!report||!state)return;
    const time_s=state.time_s,head=this.studio.latest?.state;
    const ground=state.phase==='ready'&&!this.isTerminal(state);
    if(ground){
      const scan=state.visual_landing?.departure_scan_s;
      if(report.available===true&&!Number.isFinite(scan)&&!this.departureScanRequested){
        this.departureScanRequested=true;
        this.studio.send({type:'action',action:'departure_scan'});
      }
      this.departureClearAt=report.departureClear===true&&Number.isFinite(scan)&&time_s-scan>=3.25?time_s:null;
    }
    if(!head||head.paused||head.time_s-time_s>.52||this.isTerminal(state))return;
    const armed=!ground&&report.armed===true;
    const hold=report.hold!==false||(ground&&report.departureClear!==true);
    const row=report.target;
    const nearGround=state.visual_landing?.phase==='descending'&&state.altitude_m<.86;
    const target=armed&&!hold&&!nearGround&&row&&['H','V','point'].includes(row.source)&&
      Number.isFinite(row.north_m)&&Number.isFinite(row.east_m)&&Number.isFinite(row.time_s)&&
      row.time_s<=time_s&&head.time_s-row.time_s<=.52?
      {source:row.source,north_m:row.north_m,east_m:row.east_m}:null;
    const last=this.landingCommand;
    if(last&&last.armed===armed&&last.hold===hold&&last.target?.source===target?.source&&time_s-last.time_s<.12)return;
    this.landingCommand={time_s,armed,hold,target,...(target?{target_time_s:row.time_s}:{})};
    this.studio.send({type:'action',action:'visual_landing',value:this.landingCommand});
  }
  present(now,finish=false){
    if(!this.shown)return false;
    const urban=this.studio.urban;
    const observerReady=!(urban.observerFramePending||urban.observerPixels&&urban.rigReady);
    const head=this.studio.latest?.state;
    const cameraPriority=this.lakeside&&this.localCameras&&this.cameraMode.value==='live'&&
      this.shown.phase==='flying'&&!this.paused&&!this.failed&&!finish;
    // Leave the shared WebGL thread available for new six-lens exposures.
    // This limits only the paired presentation, including both synced views.
    if(cameraPriority){
      const span=this.arrivals.at(-1)-this.arrivals[0];
      const congested=span>1000&&(this.arrivals.length-1)*1000/span<16.5;
      const cost=this.paintCost??37;
      const period=congested?Math.max(50,Math.min(100,1.55*cost)):Math.max(40,Math.min(85,1.3*cost));
      if(now<(this.nextViewPaint??-Infinity))return true;
      this.nextViewPaint=Math.max(now+period/2,(this.nextViewPaint??now)+period);
    }
    const held=finish?this.shown.time_s:this.held?.time_s;
    const liveTime=!this.paused&&!this.failed&&head?.phase==='flying'?head.time_s:null;
    const lag=head?head.time_s-this.shown.time_s:0;
    // Keep the two pictures on one clock while camera results are arriving.
    // A missed round trip or sustained backlog lets the flight continue independently.
    const delayed=!this.paused&&!this.failed&&!finish&&lag>.6&&(now-this.clock.arrival>220||lag>1.1);
    const rejoining=this.observationDelayed&&!delayed&&held==null;
    // Flown by hand the flight runs from the first moment, also while the cameras are still starting: the street
    // would then be drawn seconds old and take as long again to catch up. It is put where it belongs at once.
    if(head?.urban_course?.manual&&held==null&&this.clock.latest-this.clock.time>2)this.clock.time=this.clock.latest-.2;
    this.time=this.clock.advance(now,held,liveTime,rejoining?this.externalState?.time_s:null);
    const {a,b,f}=bracket(this.exposures,this.time);
    const beyond=b===a&&head?.time_s>=this.time&&this.time>a.time_s;
    const state=beyond?flightAt(a,head,(this.time-a.time_s)/(head.time_s-a.time_s),this.time):
      flightAt(a,b,f,this.time);
    // A stalled detector may hold the map at its prediction horizon. The
    // independent inset keeps showing genuine, newer simulator states.
    // Flown by hand, the pilot's own aircraft is drawn from the flight's own reports, where it is now, so that it
    // answers the keys at once. The street stays as the cameras last saw it, a few tenths of a second older.
    const live=head?.urban_course?.manual&&head.phase!=='collision'&&!head.paused&&!this.paused&&!this.failed&&!finish&&!this.terminalState
      ?this.timeline.sample(now)??head:null;
    let external=this.terminalState??this.heldFlight??live??(delayed?head:state);
    if(!live&&!this.terminalState&&rejoining&&this.externalState?.time_s>this.time){
      const previous=this.externalState,span=(head?.time_s??previous.time_s)-previous.time_s;
      const step=Math.min(span,.7*Math.max(0,now-(this.flightPaintAt??now))/1000);
      external=step>0?flightAt(previous,head,step/span,previous.time_s+step):previous;
    }
    const separate=live?delayed:external.time_s>this.time+1e-6;
    if(this.observationDelayed!==separate){
      this.observationDelayed=separate;
      this.dialog.toggleAttribute('data-observation-delayed',separate);
      this.el('[data-observation-delay]').hidden=!separate;
    }
    const mapChanged=this.painted!==this.time||finish||Boolean(live);
    // Beside the map the flight picture is a thumbnail. In flight it is redrawn no more than about ten times a
    // second, and what that saves on the one drawing thread goes to the map and to the cameras (2026-12-10: the map
    // 12.3 to 18.4 pictures a second, the cameras 11.3 to 17.6 exposures). Held or finished, it is drawn at once.
    const thumbnail=this.dialog.dataset.layout!=='split'&&!this.landing;
    const due=this.painted==null||finish||!thumbnail||this.paused||held!=null||now-(this.flightPaintAt??-Infinity)>=95;
    const flightChanged=observerReady&&due&&(this.painted==null||this.externalState?.time_s!==external.time_s||finish);
    const landing=this.landing?(this.terminalState?.visual_landing??head?.visual_landing??state.visual_landing):null;
    const landingStale=Boolean(this.landing&&!this.paused&&!finish&&now-this.clock.arrival>650);
    const cameraLive=!this.paused&&!finish&&!landingStale;
    const landingChanged=this.landing&&(this.landingPhase!==landing?.phase||
      this.landingRoutePhase!==landing?.route_phase||this.landingStale!==landingStale||this.landingCameraLive!==cameraLive);
    if(!mapChanged&&!flightChanged&&!landingChanged)return true;
    const paintStart=performance.now();
    if(mapChanged||landingChanged){
      // The aircraft's own forecast (flight_forecast.py), the newest made by the moment its picture on the map is
      // drawn for, and the wind it flies in.
      const shownAt=live?live.time_s:this.time;
      let forecast=null;
      for(const made of [a.forecast,b.forecast,head?.forecast,live?.forecast])
        if(made&&made.time_s<=shownAt+.06&&(!forecast||made.time_s>forecast.time_s))forecast=made;
      this.frame.contentDocument?.dispatchEvent(new CustomEvent('aerodt:block-present',{detail:{session:this.studio.session,time:this.time,
        manual:Boolean(state.urban_course?.manual),forecast,wind:head?.wind??a.wind??null,
        // GPS 끊김 시험: where the down lens's pictures put the aircraft, against where it is (visual_fix_link.js).
        visualFix:this.visualFixShown??null,
        // How far the aircraft has come since the moment the street is drawn for.
        ...(live?{lead:{time_s:live.time_s-this.time,north_m:live.north_m-state.north_m,east_m:live.east_m-state.east_m,
          up_m:live.altitude_m-state.altitude_m,heading_deg:turnBetween(state.heading_deg,live.heading_deg),motion:this.liveMotion}}:{}),
        // Past the newest exposure the map holds no pose for the drawn moment. How far the flight's own reports
        // have the aircraft from where it was at that exposure, so the map need not guess it.
        ...(beyond?{advance:{from_s:a.time_s,north_m:state.north_m-a.north_m,east_m:state.east_m-a.east_m,
          up_m:state.altitude_m-a.altitude_m,heading_deg:turnBetween(a.heading_deg,state.heading_deg)}}:{}),
        ...(this.landing?{landing:landing&&{...landing,cameraLive},landingStale}:{})}}));
      this.landingPhase=landing?.phase;this.landingRoutePhase=landing?.route_phase;this.landingStale=landingStale;
      this.landingCameraLive=cameraLive;
      this.painted=this.time;
    }
    if(flightChanged){
      this.studio.urban.render(external,false,cameraPriority);
      this.externalState=external;
      this.flightPaintAt=now;
      this.dialog.dataset.flightTime=String(external.time_s);
    }
    const paint=performance.now()-paintStart;
    this.paintCost=(this.paintCost??paint)*.85+.15*paint;
    this.dialog.dataset.presentedTime=String(this.time);
    if(!this.lastHud||now-this.lastHud>120||finish){
      this.instruments(external);this.lastHud=now;
    }
    if(mapChanged)this.draws.push(now);
    while(this.draws.length>1&&this.draws[0]<now-2500)this.draws.shift();
    if(now-(this.lastRates??-1000)>600&&this.arrivals.length>1&&this.draws.length>1){
      const rate=xs=>(1000*(xs.length-1)/(xs.at(-1)-xs[0])).toFixed(1);
      const camera=this.cameraTimes?.length>1?this.studio.text('촬영 ','Camera ')+rate(this.cameraTimes)+' Hz,':'';
      // Each rate kept whole on its line: a long line breaks at the spaces between them, not between a number and
      // its unit. The words read as before: 촬영 25.0 Hz, 인식 25.0 Hz, 화면 24.0 fps.
      const parts=[camera,this.studio.text('인식 ','Perception ')+rate(this.arrivals)+' Hz,',
        this.studio.text('화면 ','Display ')+rate(this.draws)+' fps'].filter(Boolean).map(text=>{
        const part=this.dialog.ownerDocument.createElement('span');part.textContent=text;return part;});
      this.el('[data-link]').replaceChildren(...parts.flatMap((part,index)=>index?[' ',part]:[part]));
      this.el('[data-photoreal]').textContent=this.photorealHz?this.photorealHz.toFixed(1)+' Hz':'';
      // P2D: the recognition result's bytes on the link, and the same exposures' six pictures as JPEG
      // (/communication/drone_perception_link.js, weighed by the receiver).
      const link=this.linkFigures;
      if(link?.bytes_per_s>0){
        const result=this.el('[data-link-result]'),saving=this.el('[data-link-saving]');
        result.textContent=(link.bytes_per_s*8/1000).toFixed(0)+' kbps, '+this.studio.text('객체 ','objects ')+Math.round(link.objects);
        result.parentElement.hidden=false;
        const pictures=link.picture_jpeg_per_s>0?['JPEG',link.picture_jpeg_per_s]:link.picture_raw_per_s>0?[this.studio.text('무압축','Raw'),link.picture_raw_per_s]:null;
        if(pictures){
          saving.textContent=pictures[0]+' '+(pictures[1]*8/1e6).toFixed(0)+' Mbps'+this.studio.text('의 1/',', 1/')+Math.round(pictures[1]/link.bytes_per_s).toLocaleString('en-US');
          saving.parentElement.hidden=false;
        }
      }
      this.lastRates=now;
    }
    return true;
  }
  instruments(state){
    const course=state.urban_course;
    if(!course){this.freeInstruments(state);return;}
    const s=this.studio,t=(ko,en)=>s.text(ko,en),p=this.el('progress');
    if(p.max!==course.planned_m)p.max=course.planned_m;
    if(p.value!==course.progress_m)p.value=course.progress_m;
    const write=(selector,value)=>{
      const node=this.el(selector);
      if(node.textContent!==value)node.textContent=value;
    };
    // By hand there is no course to be along: the distance is what was flown.
    write('[data-distance]',course.manual?Math.round(course.horizontal_m)+' m':Math.round(course.progress_m)+' / '+Math.round(course.planned_m)+' m');
    const phases={ready:t('대기','Ready'),takeoff:t('이륙','Takeoff'),flying:t('비행 중','In flight'),landing:t('착륙','Landing'),collision:t('충돌','Collision')};
    const visual=state.visual_landing;
    const transitHold=visual?.route_phase==='cruise'?t('이동 보류','Transit hold'):
      visual?.route_phase==='departure'?t('이륙 보류','Takeoff hold'):t('착륙 보류','Landing on hold');
    const landing=this.landing&&({
      cruise:t('도심 이동 중','In transit'),approach_high:t('고고도 접근 중','High-altitude approach'),
      approach:t('착륙장 접근 중','Approaching landing area'),ready:t('착륙 대기','Ready to land'),
      holding:transitHold,aligning:t('착륙점 정렬','Aligning with target'),
      descending:t('착륙 하강','Landing descent'),
      aborted:t('착륙 중단','Landing aborted'),
    })[visual?.phase];
    const byHand=course.manual&&state.phase==='flying'?t('직접 조종','Direct control'):null;
    const phase=course.complete?t('착륙 완료','Landed'):this.paused||state.paused?t('일시정지','Paused'):landing||byHand||phases[state.phase]||state.phase;
    if((!this.frame||this.shown)&&!this.failed)write('[data-phase]',phase);
    const seconds=Math.floor(state.time_s);
    write('[data-time]',Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'));
    write('[data-height]',state.altitude_m.toFixed(1));
    const kmh=3.6*Math.hypot(state.north_mps,state.east_mps);
    // A tenth of a km/h around a rounding boundary should not alternate the instrument digit.
    if(!Number.isFinite(kmh))this.displaySpeed=null;
    else if(this.displaySpeed==null||Math.abs(kmh-this.displaySpeed)>.62)this.displaySpeed=Math.round(kmh);
    write('[data-groundspeed]',this.displaySpeed==null?'—':String(this.displaySpeed));
    write('[data-heading]',Math.round((state.heading_deg+360)%360)+'°');
  }
  // A flight with no course to be along (the city street, the field): where it stands, how high, how fast, how far
  // from where it lifted off.
  freeInstruments(state){
    const s=this.studio,t=(ko,en)=>s.text(ko,en);
    const write=(selector,value)=>{
      const node=this.el(selector);
      if(node.textContent!==value)node.textContent=value;
    };
    const phases={ready:t('대기','Ready'),takeoff:t('이륙','Takeoff'),flying:t('비행 중','In flight'),landing:t('착륙','Landing'),
      returning:t('복귀','Returning'),collision:t('충돌','Collision')};
    if(!this.failed&&!this.finished)write('[data-phase]',this.paused||state.paused?t('일시정지','Paused'):phases[state.phase]||String(state.phase??''));
    const seconds=Math.floor(state.time_s);
    write('[data-time]',Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'));
    write('[data-height]',state.altitude_m.toFixed(1));
    const kmh=3.6*Math.hypot(state.north_mps,state.east_mps);
    if(!Number.isFinite(kmh))this.displaySpeed=null;
    else if(this.displaySpeed==null||Math.abs(kmh-this.displaySpeed)>.62)this.displaySpeed=Math.round(kmh);
    write('[data-groundspeed]',this.displaySpeed==null?'—':String(this.displaySpeed));
    write('[data-heading]',Math.round((state.heading_deg+360)%360)+'°');
    write('[data-distance]',Math.round(Math.hypot(state.north_m,state.east_m))+' m');
  }
  // GPS 끊김 시험 in the flight window: how far the down lens's pictures put the aircraft from where it truly is,
  // beside how far the inertial unit alone would have it.
  showVisualFix(shown){
    this.visualFixShown=shown;
    const row=this.el('.block-visual-fix'),out=this.el('[data-visual-fix]'),t=(ko,en)=>this.studio.text(ko,en);
    if(row.hidden===Boolean(shown))row.hidden=!shown;
    if(!shown){delete this.dialog.dataset.visualFix;return;}
    const text=shown.status==='unavailable'?t('사용 불가','Unavailable'):
      Number.isFinite(shown.error_m)?t('오차 ','Error ')+shown.error_m.toFixed(1)+' m, '+t('관성 ','inertial ')+shown.inertial_error_m.toFixed(1)+' m':
      shown.status==='starting'?t('준비 중','Starting'):t('이륙 후 시작','After takeoff');
    if(out.textContent!==text)out.textContent=text;
    const title=shown.status==='unavailable'?shown.detail??'':'';
    if(out.title!==title)out.title=title;
    this.dialog.dataset.visualFix=shown.status;
  }
  reportExposure(state){
    this.dialog.dataset.frame=String(this.exposureIds.get(state));this.dialog.dataset.time=String(state.time_s);
    this.dialog.dataset.segment=String(state.urban_course.segment);this.dialog.dataset.progress=String(state.urban_course.progress_m);
  }
  isTerminal(state){
    return Boolean(state?.urban_course?.complete||this.landing&&state?.visual_landing?.phase==='aborted');
  }
  finishFlight(state,now){
    if(this.finished)return;
    const s=this.studio;
    s.win.clearTimeout(this.landingFinishTimer);
    if(this.landing)this.terminalState=state;
    this.present(now,true);
    this.finished=true;
    this.dialog.dataset.complete=String(Boolean(state.urban_course.complete));
    if(state.urban_course.complete)soundCue('ntf.done',{},s.doc);
    this.setFlightSettingsLocked(false);
    this.frame.contentWindow.postMessage({type:'aerodt.block.landed',session:s.session},s.win.location.origin);
    this.run.disabled=false;this.face('start',s.text('다시 비행','Fly again'));
    delete this.run.dataset.sound;
    if(!state.paused)s.send({type:'action',action:'pause'});
    if(this.lakeside&&!this.landing){
      this.el('[data-phase]').textContent=s.text('착륙 후 배터리 교체','Landed, changing battery');
      this.restartTimer=s.win.setTimeout(()=>{
        if(s.block===this){s.stop();void s.openBlock(true,'campus_lakeside');}
      },2500);
    }
  }
  receive(e){
    const {studio:s}=this,m=e.data;
    if(e.origin!==s.win.location.origin||e.source!==this.frame?.contentWindow||m?.session!==s.session)return;
    // The reality view's own look and viewpoint, also after the flight has ended: how its reconstruction is shown
    // (remembered for the next flight), where its map looks from, and a picture of the reconstruction from there.
    if(m.type==='aerodt.block.look'){
      s.reconstructionLook=m.look;
      if(m.look!=='photo'){this.photorealHz=null;this.el('[data-photoreal]').textContent='';}
      return;
    }
    if(m.type==='aerodt.block.view'){s.urban?.setOperatorView?.(m);return;}
    if(m.type==='aerodt.block.operator-picture'){void this.operatorPicture(m);return;}
    if(m.type==='aerodt.block.photoreal-rate'){this.photorealHz=m.hz;return;}
    if(this.finished)return;
    if(m.type==='aerodt.block.camera.closed'){
      if(this.cameraPort&&s.captureQueue?.socket===this.cameraPort)s.captureQueue=null;
      this.cameraPort?.close();this.cameraPort=null;
      return;
    }
    if(m.type==='aerodt.block.camera'&&this.localCameras&&e.ports?.length===1){
      this.cameraPort?.close();
      const port=this.cameraPort=e.ports[0];
      port.onmessage=({data})=>{
        if(port!==this.cameraPort)return;
        if(data==='next')s.cameraCredit(port,1,'bitmap');
        if(data==='next-street')s.cameraCredit(port,this.lakeside?3:2,'street');
        if(data==='next-street-rgba'&&this.lakeside)s.cameraCredit(port,5,'street-rgba');
        if(data==='next-street-rgb'&&this.lakeside)s.cameraCredit(port,5,'street-rgb');
        if(data?.type==='retain-exposure'){
          const state=this.frames.get(data.sequence)??this.surveyFrames?.get(data.sequence);
          if(state){
            // Preserve source poses for the bounded inference window even if
            // independent camera receipt runs for seconds ahead of inference.
            const retained=this.processingFrames??=new Map();
            retained.set(data.sequence,state);
            if(retained.size>8)retained.delete(retained.keys().next().value);
          }
        }
        if(data?.type==='recycle-street-rgba'&&this.lakeside)s.urban?.sensor?.recycleImagePixels?.(data.buffer);
        if(data==='close'){port.close();this.cameraPort=null;s.captureQueue=null;}
      };
      port.postMessage('online');return;
    }
    if(m.type==='aerodt.block.camera.ready'){
      const ground=this.frames.get(m.sequence);
      if(ground?.time_s===m.time&&ground.phase==='ready'){
        this.groundCameraReady=true;
        this.startWhenAligned(s.latest?.state);
        if(!this.shown){
          this.connectingText=s.text('첫 지도 관측 대기','Waiting for first map observation');
          this.el('[data-phase]').textContent=this.connectingText;
        }
      }
      return;
    }
    if(m.type==='aerodt.block.landing_cancel'&&this.landing&&this.landingCommand?.armed){
      const time_s=s.latest?.state.time_s??this.landingCommand.time_s;
      this.landingCommand={time_s,armed:false,hold:true,target:null};
      s.send({type:'action',action:'visual_landing',value:this.landingCommand});
      return;
    }
    if(m.type!=='aerodt.block.exposure')return;
    if(m.link)this.linkFigures=m.link;
    // The recognition message itself, handed to the operator's end (the reconstruction as a photograph).
    if(m.recognition)s.urban?.receive?.(m.recognition);
    // Once the student is there, the reality view is told it may offer the photograph: what the server says of its
    // student (the size it learned at and the sizes it paints), the largest picture that can be drawn (the cameras'
    // framebuffer, where the operator's picture is drawn), and the look chosen last.
    if(this.photorealStudent&&!this.photorealOffered&&s.urban?.operatorPicture){
      this.photorealOffered=true;
      const {size,widths,sides=null}=this.photorealStudent,atlas=s.urban.sensor.renderer.domElement;
      this.frame.contentWindow.postMessage({type:'aerodt.block.photoreal',session:s.session,student:{size,widths,sides},
        most:[atlas.width,atlas.height],look:s.reconstructionLook??'model'},s.win.location.origin);
    }
    const state=this.processingFrames?.get(m.sequence)??this.frames.get(m.sequence)??this.surveyFrames?.get(m.sequence);
    if(!state||state.time_s!==m.time||m.sequence<=(this.sequence??-1))return;
    this.sequence=m.sequence;this.shown=state;
    if(this.landing)this.landingObservation(m.landing,state);
    for(const key of this.frames.keys())if(key<=m.sequence)this.frames.delete(key);
    for(const key of this.processingFrames?.keys()??[])if(key<=m.sequence)this.processingFrames.delete(key);
    const now=s.win.performance.now();
    this.clock.receive(state.time_s,now);
    this.arrivals.push(now);
    while(this.arrivals.length>2&&this.arrivals[0]<now-3000)this.arrivals.shift();
    this.exposures.push(state);
    this.exposureIds.set(state,m.sequence);
    while(this.exposures.length>2&&this.exposures[1].time_s<state.time_s-3)this.exposures.shift();
    if(this.paused&&!this.held)this.held=state;
    if(!this.held||state===this.held||state.urban_course.complete)this.reportExposure(state);
    if(!this.dialog.hasAttribute('data-presenting')){
      this.linkObserver?.disconnect();this.presenting();
      this.el('[data-link]').textContent=s.text('관측 동기화','Synchronized');
    }
    if(this.time==null&&!this.isTerminal(state))this.present(now);
    if(state.phase==='ready'){
      this.groundCameraReady=true;
      this.startWhenAligned(s.latest?.state);
    }
    if(this.isTerminal(state))this.finishFlight(state,now);
  }
  dispose(){
    this.visualFix?.dispose();
    if(this.studio.urban&&this.studio.urban.onDownLens===this.downLens)this.studio.urban.onDownLens=null;
    this.resize.disconnect();
    this.themeObserver?.disconnect();
    this.linkObserver?.disconnect();
    this.recordObserver?.disconnect();
    this.toolEvents?.abort();
    this.studio.win.clearTimeout(this.restartTimer);
    this.studio.win.clearTimeout(this.landingFinishTimer);
    this.cameraPort?.close();this.cameraPort=null;
    this.studio.win.removeEventListener('message',this.onMessage);
    this.frames.clear();this.shown=null;this.frame?.remove();this.dialog.close();
    this.studio.host.prepend(this.studio.stage);this.panel?.destroy();this.dialog.remove();this.studio.paintBar?.();
  }
}
