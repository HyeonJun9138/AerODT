import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
import {FramePace} from '/visualization/frame_pace.js';
import {CameraStream, MAX_CAMERA_JPEG_BYTES, packCameraFrame, packCameraAvcFrame, socketUrl} from '/communication/drone_camera_stream.js';
import {CameraIntraEncoder, canEncodeCameraAvc} from './camera_intra.js';
import {CameraInertialWindow} from '/communication/drone_inertial_frame.js';
import {openCameraFlight} from '/communication/drone_camera_flight.js';
import {DroneCameraRig} from '/visualization/drone_camera_rig.js';
import {WIND_SPEEDS} from '/visualization/drone_windsock.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {hideCredits, showCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {openMenu} from '../../../../../platform/web/design_system/parts.js';
import {moreRows, stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {FlightKeyboard, movementKey} from '../drone_controls.js';
import {DroneScene} from '../drone_scene.js';
import {BlockComparison} from './block_comparison.js';
import {RealityFlightSound, cameraEar} from './flight_sound.js';

const PAGE = 'drone_reality_view';
const CAPTURE_PERIOD_MS = 100;
// A light air over every scene: none of them sets a wind of its own.
const BREEZE = Object.freeze({speed_mps: 2});
// Where a flight can be flown. The courses on the campus are drawn beside a map of what the cameras saw; the pass
// along the city street, the free flight over the city and the Gwangnaru field show the cameras themselves.
export const ROUTES = Object.freeze(['campus_lakeside', 'campus_landing_route', 'campus_landing', 'campus_loop',
  'campus_street_users', 'campus_arts', 'campus_library_corner', 'campus_round_trip', 'campus_library',
  'street_pass', 'manual', 'field']);
export const WEATHER = Object.freeze(['day', 'overcast', 'dusk']);
// What stands under the bar: the flight, or one of the pages that go with it. All of them open in this frame.
const VIEWS = Object.freeze([
  ['flight', '비행', 'Flight'],
  ['recordings', '기록', 'Recordings'],
  ['material', '자료', 'Material'],
]);
// What the view 자료 holds: one at a time, chosen beside the page's name.
const MATERIAL = Object.freeze([
  ['sample', '인식 샘플', 'Recognition sample'],
  ['photos', '현장 사진', 'Site photos'],
  ['training', '학습 결과', 'Training results'],
]);
const sessionId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');

export class RealityViewStudio {
  constructor(host) {
    this.host = host;
    this.doc = host.ownerDocument;
    this.win = this.doc.defaultView;
    this.en = readHomeLanguage(this.win.localStorage) === 'en';
    this.keyboard = new FlightKeyboard(this.win, input => this.send({type: 'input', input}),
      {family: 'multirotor', onChange: () => this.block?.showKeys(this.keyboard.keys)});
    // The flight heard as it is seen (flight_sound.js). Silent until something in the studio is pressed.
    this.sound = new RealityFlightSound({window: this.win, document: this.doc});
  }

  text(ko, en) { return this.en ? en : ko; }

  async start() {
    const css = this.doc.createElement('link');
    css.rel = 'stylesheet';
    css.href = new URL('./reality_view.css', import.meta.url).href;
    const styled = new Promise((resolve, reject) => {css.onload = resolve; css.onerror = reject;});
    this.doc.head.append(css);
    this.css = css;
    try {
      const [response] = await Promise.all([this.win.fetch('/api/v1/drone/config', {signal: AbortSignal.timeout(12000)}), styled]);
      if (!response.ok) throw new Error(this.text('비행 설정을 읽을 수 없습니다.', 'Flight configuration unavailable.'));
      const config = await response.json();
      this.site = config.site;
      this.model = config.models.find(model => model.id === 'camera');
      if (!this.model?.reality_cameras) throw new Error(this.text('기체의 카메라 구성을 읽을 수 없습니다.', 'Camera rig unavailable.'));
      this.avcReady = await canEncodeCameraAvc(this.model.reality_cameras);
      this.build();
      await this.activate();
      // Every route is set, flown and ended in the same windows (block_comparison.js).
      await this.openBlock(false);
      return this;
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  build() {
    const {doc, host} = this;
    const frame = host.studioFrame;
    frame.scene();
    const params = new URLSearchParams(this.win.location?.search);
    this.routeId = ROUTES.includes(params.get('course')) ? params.get('course') : 'campus_lakeside';
    this.weather = WEATHER.includes(params.get('weather')) ? params.get('weather') : 'day';
    this.view = 'flight';
    this.material = 'sample';
    this.bar = frame.bar;
    frame.title?.(this.text('드론 리얼리티 뷰', 'Drone reality view'));
    // A word about the page (a scene that is loading, a link that is lost) stands beside its name.
    this.note = {get textContent() {return this.said ?? '';}, set textContent(text) {this.said = text; frame.note?.(text);}, remove() {frame.note?.('');}};
    this.stage = doc.createElement('div');
    this.stage.className = 'reality-stage';
    this.stage.tabIndex = 0;
    this.stage.setAttribute('aria-label', this.text('드론 시험 비행 장면', 'Drone test flight scene'));
    this.map = doc.createElement('div');
    this.map.className = 'reality-map';
    this.feed = doc.createElement('div');
    this.feed.className = 'reality-sensor';
    this.feed.setAttribute('aria-hidden', 'true');
    this.feed.inert = true;
    const spec = this.model.reality_cameras;
    this.feed.style.width = spec.width_px + 'px';
    this.feed.style.height = spec.height_px + 'px';
    this.stage.append(this.map, this.feed);
    this.urbanHost=doc.createElement('div');this.urbanHost.className='reality-map';this.urbanHost.hidden=true;this.stage.append(this.urbanHost);
    // A page that goes with the flight (a recording, the sample, the site photographs, the training results) is
    // shown here, where the flight stands, when its view is chosen.
    this.sheet = doc.createElement('div');
    this.sheet.className = 'reality-sheet';
    this.sheet.hidden = true;
    host.append(this.stage, this.sheet);
    this.mapCredits = doc.createElement('div');
    this.feedCredits = doc.createElement('div');
  }

  // The bar: the page's three views, what is shown in 자료, and over a flight the viewpoint, what is drawn and the panel.
  // A flight under way is not left by accident: the other views open once it has ended.
  paintBar(flying = Boolean(this.flight)) {
    if (!this.bar) return;
    const t = (ko, en) => this.text(ko, en), {block, view} = this, flight = view === 'flight';
    const map = flight && block?.map && !block.solo ? block.mapView() : null;
    const views = {top: t('위', 'Top'), orbit: t('입체', '3D')};
    this.bar.set({
      doc: view === 'material' ? {label: t(...MATERIAL.find(([id]) => id === this.material).slice(1)), title: t('자료', 'Material'),
        open: node => openMenu(node, MATERIAL.map(([id, ko, en]) => ({label: t(ko, en), checked: id === this.material, press: () => this.show('material', id)})), {label: t('자료', 'Material')})} : null,
      views: {kind: 'tabs', label: t('보기', 'View'), value: view,
        items: VIEWS.map(([id, ko, en]) => ({id, label: t(ko, en), disabled: flying && id !== 'flight', reason: t('비행 종료 후 전환', 'Available after the flight')})),
        onChange: id => this.show(id)},
      tools: !flight || !block ? [] : stageTools({say: t,
        view: map ? {value: views[map.now] ?? views.orbit, menu: () => [...Object.entries(views).map(([id, label]) => ({label, checked: map.now === id, press: () => {block.mapView().look(id); this.paintBar();}})),
          'rule', {icon: 'focus', label: t('전체 보기', 'Show all'), press: map.whole}]} : null,
        display: block.map ? {menu: () => this.displayRows()} : null,
        panel: {label: t('비행 조건', 'Flight settings'), pressed: block.panel.isOpen, press: () => {block.panel.toggle(); this.panelKept = Boolean(this.flight) && block.panel.isOpen;}}}),
      menu: () => moreRows({say: t, document: this.doc}),
    });
  }

  displayRows() {
    const t = (ko, en) => this.text(ko, en), {block} = this, look = this.block.mapView();
    const layout = block.dialog.dataset.layout, choose = id => () => {this[block.solo ? 'soloLayout' : 'blockLayout'] = id; block.arrange(id);};
    const switches = block.mapSwitches();
    return [{title: t('화면', 'Pictures')},
      {label: t('나란히', 'Side by side'), checked: layout === 'split', press: choose('split')},
      {label: block.solo ? t('카메라 크게', 'Cameras only') : t('재구성 크게', 'Rebuilt picture large'), checked: layout === 'inset', press: choose('inset')},
      ...(switches.length ? [{title: t('재구성 화면', 'Rebuilt picture')}, ...switches.map(row => ({...row, keep: true})),
        'rule', {icon: 'camera', label: t('카메라 영상', 'Camera pictures'), press: look.cameras}, {icon: 'list', label: t('인식 객체', 'Recognised objects'), press: look.objects}] : [])];
  }

  address(view) {
    const page = {recordings: 'receiver.html', sample: 'street.html', photos: 'field_photo.html', training: 'urban_report.html'}[view];
    // The page asks the server for itself: without the slot of this window the lab is locked to it.
    const url = workspaceUrl(new URL('./' + page, import.meta.url), this.win);
    url.searchParams.set('lang', this.en ? 'en' : 'ko');
    if (view === 'recordings') url.searchParams.set('replay', '');
    if (view === 'photos' && this.routeId === 'campus_arts') url.searchParams.set('site', 'arts');
    return url;
  }

  show(view, material = this.material) {
    if ((view === this.view && material === this.material) || (this.flight && view !== 'flight') || !VIEWS.some(([id]) => id === view)) return;
    this.view = view;
    this.material = material;
    this.paintBar();
    const flight = view === 'flight';
    this.sheetTheme?.disconnect();
    this.sheetTheme = null;
    this.sheet.replaceChildren();
    this.sheet.hidden = flight;
    this.stage.hidden = !flight && !this.block;
    this.block?.reveal(flight);
    this.keyboard.releaseAll();
    this.sound.setHidden(!flight || this.doc.hidden);
    if (flight) return;
    const frame = this.doc.createElement('iframe');
    const page = view === 'material' ? material : view;
    frame.title = this.text(...[...VIEWS, ...MATERIAL].find(([id]) => id === page).slice(1));
    // The page follows the frame's theme, also when it is changed while the page is open. Inside the frame it
    // drops its own title and its links to the other pages (reality_view.css `[data-embedded]`): the bar has them.
    const root = this.doc.documentElement;
    const follow = () => {
      const child = frame.contentDocument?.documentElement;
      if (child && root.dataset.theme) child.dataset.theme = root.dataset.theme;
    };
    this.sheet.dataset.loading = '';
    frame.addEventListener('load', () => {
      follow();
      if (frame.contentDocument?.body) frame.contentDocument.body.dataset.embedded = 'true';
      delete this.sheet.dataset.loading;
    });
    // Recorded footage with nothing recorded offers the next flight with its originals kept (receiver.html
    // #record-next-flight): the flight window's 원본 기록 is ticked and the flight view opens, in one press.
    frame.addEventListener('reality-view:record-flight', () => {
      this.blockRecord = true;
      if (this.block?.record) this.block.record.checked = true;
      this.show('flight');
    });
    this.sheetTheme = new this.win.MutationObserver(follow);
    this.sheetTheme.observe(root, {attributes: true, attributeFilter: ['data-theme']});
    frame.src = this.address(page).href;
    this.sheet.append(frame);
  }

  openField() {
    if(this.scene)return;
    this.scene = new DroneScene(this.win.Cesium, {
      map: this.map, feed: this.feed, credits: this.mapCredits, feedCredits: this.feedCredits,
      site: this.site, annotations: false, fullResolutionFeed: true, onBuildings: () => {},
      reducedMotion: this.win.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
    this.scene.selectModel(this.model);
    this.scene.setView('chase', 0);
    this.scene.chaseOrbit.zoom(.65);
    this.scene.chaseOrbit.setElevation(12);
    this.scene.setBuildings();
    this.rig = new DroneCameraRig(this.win.Cesium, this.scene.feed, this.model.reality_cameras, this.doc.createElement('canvas'));
  }

  // The scene of the route in hand (`routeId`) under the weather in hand: the Gwangnaru field, the city street, or
  // the campus with the course's own launch point. What could not be opened is said in the bar.
  async changeEnvironment() {
    const generation=this.sceneGeneration=(this.sceneGeneration??0)+1;
    this.sceneRoute=this.routeId;
    this.urban?.dispose();this.urban=null;
    this.urbanHost.hidden=true;this.map.hidden=false;
    this.note.textContent='';
    if(this.routeId==='field'){
      this.openField();
      this.sound.setScene({model:this.model,environment:'field'});
      showCredits(this.doc,PAGE,{nodes:[this.mapCredits,this.feedCredits],ion:true,lines:this.site.attribution??[]});
      return;
    }
    this.rig?.destroy();this.scene?.destroy();this.rig=this.scene=null;
    this.map.hidden=true;
    this.note.textContent=this.text('시험 장면 로딩 중','Loading test scene');
    try {
      let scene;
      {
        const {UrbanFlight}=await import('./urban_flight.js');
        if(generation!==this.sceneGeneration)return;
        let campus=null;
        if(this.routeId.startsWith('campus_')){
          if(!this.campusConfig){
            const response=await this.win.fetch('/api/v1/drone/urban/campus',{signal:AbortSignal.timeout(12000)});
            if(!response.ok)throw Error(this.text('캠퍼스 지도를 읽을 수 없습니다.','Campus map unavailable.'));
            this.campusConfig=await response.json();
          }
          if(generation!==this.sceneGeneration)return;
          const course=this.campusConfig.courses.find(row=>row.id===this.routeId&&(!row.id.startsWith('campus_landing')||row.landing));
          if(!course)throw Error(this.text('코스 자료를 읽을 수 없습니다.','Course unavailable.'));
          campus={site:this.campusConfig.site,course};
        }
        scene=await UrbanFlight.open(this.urbanHost,this.model,this.weather,campus,(ko,en)=>this.text(ko,en));
      }
      if(generation!==this.sceneGeneration){scene.dispose();return;}
      this.urban=scene;this.urbanHost.hidden=false;this.map.hidden=true;this.note.textContent='';
      this.sound.setScene({model:this.model,environment:this.weather,course:scene.course??null});
      this.campusSources=scene.course?[
        {label:this.text('항공사진과 3D 건물 © 국토교통부 브이월드','Aerial imagery and 3D buildings © MOLIT / VWorld'),url:'https://www.vworld.kr'},
        {label:this.text('도로 © OpenStreetMap','Roads © OpenStreetMap'),url:'https://www.openstreetmap.org/copyright'},
        {label:this.text('예술문화관 실사: Marcopolis (퍼블릭 도메인)','Art & Design Building photographs: Marcopolis (public domain)'),url:'/visual-assets/environment/urban_photography/attribution.md'},
        {label:this.text('도서관과 광장 사진: Gyuwon Lee, Konkukeditor (CC BY-SA 4.0), Marcopolis (퍼블릭 도메인)','Library and square photographs: Gyuwon Lee, Konkukeditor (CC BY-SA 4.0), Marcopolis (public domain)'),url:'/visual-assets/environment/urban_photography/attribution.md'},
        {label:this.text('공학관 골목: 포장 사진 Crane21c (CC BY 2.0 KR), 대표 창호 James Ray Cock (CC0)','Engineering street: adapted paving photo by Crane21c (CC BY 2.0 KR), representative windows by James Ray Cock (CC0)'),url:'/visual-assets/environment/urban_photography/attribution.md'},
        ...(this.campusConfig.site.attribution??[]),
        {label:'Sky, foliage and street lamps: Poly Haven (CC0)',url:'https://polyhaven.com/license'},
        {label:'Car Concept, Eric Chadwick, CC BY 4.0, AeroDT exterior adaptation',url:'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept'},
        {label:this.text('주차 차량, 버스, 승합차, 자전거: tevy (CC0)','Parked cars, bus, van and bicycle: tevy (CC0)'),url:'/visual-assets/environment/urban_photography/attribution.md'},
        {label:this.text('인물, 보행 동작, 참새: Microsoft Rocketbox / Avatar Studio (MIT)','People, walking motion and sparrow: Microsoft Rocketbox / Avatar Studio (MIT)'),url:'/visual-assets/environment/urban_photography/rocketbox_license.txt'},
        ...(scene.course.traffic_profile==='lakeside'?[{label:'Flying gull: Poly by Google / Poly Pizza (CC BY 3.0)',url:'/visual-assets/aircraft/civilian/poly_flying_gull/attribution.txt'}]:[]),
      ]:[];
      if(scene.course)showCredits(this.doc,PAGE,{lines:this.campusSources});
      else hideCredits(this.doc,PAGE);
    } catch (err) {
      if(generation===this.sceneGeneration)this.note.textContent=String(err.message);
    }
  }

  activate() {
    if (this.events) return;
    this.events = new AbortController();
    const {signal} = this.events;
    const parked = {north_m: 0, east_m: 0, altitude_m: 0, heading_deg: this.model.heading_deg, pitch_deg: 0,
      roll_deg: 0, grounded: true, gimbal_deg: -12, rotors_rpm: [0, 0, 0, 0], time_s: 0};
    const pace = new FramePace();
    const draw = now => {
      this.animation = this.win.requestAnimationFrame(draw);
      // Thirty pictures a second at most (frame_pace.js).
      if (!pace.due(now)) return;
      // Another view has the scene's place: nothing of the flight is drawn under it.
      if(this.view!=='flight')return;
      const state=this.latest?.state ?? parked;
      if(this.urban){
        parked.heading_deg=this.urban.course?.heading_deg??this.model.heading_deg;
        // Other windows can spend much of this animation frame rendering
        // before our callback runs. Sample the clock at our own paint.
        if(!this.block?.present(this.win.performance.now()))this.urban.render(this.latest?.state??parked);
      }
      else this.scene?.render(this.latest?.state ?? parked, now, false);
      // Heard from where the picture is taken: the scene's own camera.
      const scene=this.urban;
      this.sound.update(state,{ear:scene?cameraEar(scene.view??scene.camera,scene.craft,state):this.scene?.chaseEye??null,
        site:this.site,wind:BREEZE,milliseconds:now});
    };
    this.animation = this.win.requestAnimationFrame(draw);
    for (const type of ['keydown', 'keyup']) this.win.addEventListener(type, event => this.key(event), {signal, capture: true});
    this.win.addEventListener('blur', () => this.keyboard.releaseAll(), {signal});
    this.win.addEventListener('pagehide', () => this.deactivate(), {signal});
    this.doc.addEventListener('visibilitychange', () => {if (this.doc.hidden) this.keyboard.releaseAll(); this.sound.setHidden(this.doc.hidden || this.view !== 'flight');}, {signal});
    // Browsers let sound start only from something the viewer did: any press or key in the studio will do.
    for (const kind of ['pointerdown', 'keydown']) this.win.addEventListener(kind, () => this.sound.arm(), {signal, capture: true});
    return this.changeEnvironment();
  }

  // The flight's windows for the route in hand, ready to start. Another route, or the same one under another
  // weather (`reload`), is another scene and the windows are made again for it. A scene that could not be opened
  // still gets its windows, so that another route can be chosen.
  async openBlock(start,route,reload=false){
    if(this.flight||this.block||this.openingBlock)return;
    this.openingBlock=true;
    try{
      const wanted=route??this.routeId;
      // A scene that was tried and could not be opened is not tried again here: the bar says why, and the
      // windows let another route be chosen.
      if(reload||wanted!==this.sceneRoute){
        this.routeId=wanted;await this.changeEnvironment();
      }
      if(!this.events)return;
      this.block=new BlockComparison(this);
      this.block.reveal(this.view==='flight');
      this.paintBar(false);
      // In these windows the aircraft is flown along its own axes with one hand (drone_controls.js).
      this.keyboard.setProfile('direct');
      if(start&&(this.urban||this.scene))this.begin();
    }finally{this.openingBlock=false;}
  }

  // The flight is over, by its own end, by an error or by the pilot: the same route stands ready again, and what
  // ended it is said in the bar.
  async ready(message){
    const route=this.routeId;
    this.stop();
    await this.openBlock(false,route);
    this.note.textContent=message??'';
  }

  // Another route, or the same one under another light: the windows stay, out of use, while its scene is opened,
  // and are then made again for it.
  async reopen(route,reload=false){
    if(this.flight||this.openingBlock)return;
    this.block?.busy(this.text('시험 장면 로딩 중','Loading test scene'));
    this.openingBlock=true;
    try{
      if(reload||route!==this.sceneRoute){this.routeId=route;await this.changeEnvironment();}
    }finally{this.openingBlock=false;}
    this.stop();
    await this.openBlock(false,route);
  }

  // The receiver's page for this flight, opened inside the flight's own windows. Beside a campus course it is the
  // map of what the cameras saw and takes its pictures on this page; elsewhere it shows the cameras themselves.
  openReceiver() {
    const block=this.block;
    const url = new URL('./receiver.html', import.meta.url);
    workspaceUrl(url, this.win);
    url.hash = this.session;
    url.searchParams.set('lang', this.en ? 'en' : 'ko');
    const record=Boolean(block.record.checked);
    if(this.urban?.course)url.searchParams.set('view','street');
    if(record)url.searchParams.set('record','1');
    // `tracker=legacy` on this page's address runs the earlier road user tracker, for comparison.
    const tracker=new URLSearchParams(this.win.location?.search).get('tracker');
    if(tracker)url.searchParams.set('tracker',tracker);
    if(!block.solo){
      url.searchParams.set('layout','block');
      if(block.landing||this.urban?.course?.traffic_profile==='lakeside')url.searchParams.set('course',this.urban.course.id);
      if(block.cameraMode?.value==='precision')url.searchParams.set('precision','1');
      block.localCameras=!record&&typeof createImageBitmap==='function'&&typeof MessageChannel==='function';
      if(block.localCameras)url.searchParams.set('transport','bitmap');
    }
    block.connect(url);
  }

  begin() {
    if (this.flight || !this.block || !(this.urban || this.scene)) return;
    this.session = sessionId();
    this.note.textContent = '';
    this.openReceiver();
    this.paintBar(true);
    const paired = !this.block.solo;
    this.lastCapture = -Infinity;
    this.takeoffExposure = null;
    this.sound.resetFlight();
    const recordFromGround = Boolean(this.block.record.checked);
    this.inertial=this.urban?.course?new CameraInertialWindow():null;
    const capacity=this.urban?.jpeg?2:1;
    this.intra=capacity===2&&this.avcReady?new CameraIntraEncoder():null;
    this.source = new CameraStream(this.win, this.session, 'publisher', (message, socket) => {
      if (message !== 'next' && message !== 'next-avc') return;
      if(!this.block?.cameraPort)this.cameraCredit(socket,capacity,message);
    }, status => {
      if(!this.block?.cameraPort)this.captureQueue = null;
      if (status === 'disconnected') this.note.textContent = this.text('영상 통신 재연결 중', 'Reconnecting camera link');
      if (status === 'open' && this.latest) this.note.textContent = '';
    }, capacity, Boolean(this.intra));
    this.source.connect();
    const endpoint=socketUrl('/api/v1/drone/flight',this.win.location,this.win.aerodtWorkspace);
    const flight=this.flight=openCameraFlight(this.win,endpoint);
    flight.onopen = () => {
      if (this.flight === flight) this.send(
        {type: 'start', family: 'multirotor', model: this.model.id, scenario: 'free', mode: 'normal',urban_trial:this.urban?this.routeId:null,
          ...(paired?{traffic:this.block.traffic.value,observation_level:this.block.level.value,pilot:this.block.pilot.value,
            // The wind the airframe is flown in, where one is set (block_comparison.js): its speed and the bearing it blows from.
            ...(WIND_SPEEDS[this.block.wind.value]?.mps?{wind:{speed_mps:WIND_SPEEDS[this.block.wind.value].mps,from_deg:Number(this.block.windFrom.value)}}:{})}:{})});
    };
    flight.onmessage = event => {
      if (this.flight !== flight) return;
      const packet=typeof event.data==='string'?JSON.parse(event.data):event.data;
      if (packet.type === 'error') {void this.ready(packet.message); return;}
      // Beside the map the flight window says where the flight stands, and a notice of the server's is not set
      // against it. Away from the campus the notice is all there is, and is said in the bar.
      if (packet.type === 'notice') {if (this.block?.solo) this.note.textContent = packet.message; return;}
      if (packet.type !== 'ready' && packet.type !== 'state') return;
      this.latest = packet;
      this.block?.flightState(packet.state);
      this.inertial?.append(packet.state.camera_imu);
      this.keyboard.observeStep(packet.state.time_s);
      if (packet.type === 'ready') {
        soundCue('ntf.ready', {}, this.doc);
        // Flown by hand it is already in the air, and set down it lifts off on the pilot's own key. A server
        // started before direct control was made still begins on the ground: that flight is lifted off as before,
        // and is the pilot's from the first key.
        if(paired)this.block.waitingTakeoff=this.block.pilot.value!=='manual'||packet.state.phase==='ready';
        // Every kind of road user is drawn once now, so that none of them holds the picture up later (urban_flight.js).
        if(paired)this.urban?.warmUp?.(packet.state);
        if(recordFromGround)this.takeoffExposure=packet;
        // Away from the campus no map waits for its first picture: the aircraft lifts off at once.
        else if(!paired)this.send({type: 'action', action: 'takeoff'});
      }
      this.scheduleCapture();
    };
    flight.onclose = () => {
      if (this.flight === flight) void this.ready(this.text('비행 연결 종료', 'Flight connection closed'));
    };
  }

  cameraCredit(socket,capacity,format){
    if(this.captureQueue?.socket!==socket)this.captureQueue={socket,capacity,credit:0,formats:[],inFlight:0,frame:-1,ordered:Promise.resolve()};
    const queue=this.captureQueue;
    queue.capacity=capacity;
    if(queue.credit<capacity){queue.formats.push(format);queue.credit++;}
    this.scheduleCapture();
  }

  scheduleCapture() {
    if(this.block?.finished||(this.block?.paused&&this.block.shown))return;
    const queue=this.captureQueue,packet=this.takeoffExposure??this.latest;
    if (!queue?.credit || !packet || queue.inFlight>=queue.capacity || queue.frame===packet.frame ||
        (this.takeoffExposure && queue.inFlight)) return;
    // Published physics frame IDs pace the local rig. A late browser timer must
    // not discard the next distinct physics tick just for arriving 1 ms early.
    const delay=queue.formats[0]?.startsWith('street')?0:this.lastCapture+(this.block&&!this.block.solo?40:CAPTURE_PERIOD_MS)-performance.now();
    if (delay <= 0) {
      // Flight reports also wake a capture when the receiver covers the simulator
      // and the browser throttles its animation frames and timers.
      this.win.clearTimeout(this.timer);
      void this.capture();
    } else if (this.timer == null && !this.doc.hidden) {
      this.timer = this.win.setTimeout(() => this.capture(), delay);
    }
  }

  async capture() {
    this.timer = null;
    const queue=this.captureQueue;
    // An opt-in recording starts with the actual grounded ready exposure even if the receiver takes time to load.
    const packet = this.takeoffExposure ?? this.latest;
    const local=Boolean(this.block?.cameraPort&&queue?.socket===this.block.cameraPort);
    if (!queue?.credit || (!local&&queue.socket!==this.source?.socket) || !packet || queue.inFlight>=queue.capacity ||
        queue.frame===packet.frame || (this.takeoffExposure && queue.inFlight)) return;
    const socket=queue.socket,preceding=queue.ordered;
    let release;
    queue.ordered=new Promise(resolve=>{release=resolve;});
    const format=queue.formats.shift();
    const intra=local?{encode:canvas=>canvas.transferToImageBitmap?.()??createImageBitmap(canvas)}:format==='next-avc'?this.intra:null;
    queue.credit--;queue.inFlight++;queue.frame=packet.frame;
    this.lastCapture = performance.now();
    try {
      const {state, frame} = packet;
      const capturedAt=Date.now();
      const sensors=this.inertial?.exposure(state,this.urban.course);
      const scene = this.scene;
      // Every campus course is read the same way beside the map: traffic exposures at the detector's own size, and a
      // full survey of the surfaces between them. The pass is also what returns the receiver's credit for the picture.
      const liveStreet=local&&format.startsWith('street')&&Boolean(this.urban?.course);
      const surveyPeriod=this.urban?.course?.traffic_profile==='lakeside'?2.1:1.05;
      const traffic=liveStreet&&queue.detailTime!=null&&state.time_s>queue.detailTime&&state.time_s-queue.detailTime<surveyPeriod;
      const pass=liveStreet?(traffic?'traffic':'detail'):null;
      if(liveStreet&&!traffic)queue.detailTime=state.time_s;
      const pixels=traffic&&(format==='street-rgb'||format==='street-rgba')&&!queue.rgbaFailed&&
        this.urban.sensor.rig.vertical_mounts&&(format==='street-rgb'?'rgb-tiles':true);
      let image;
      if(this.urban){
        const interleave=Boolean(this.block&&!this.block.solo)&&!liveStreet;
        try{
          image=await this.urban.capture(state,MAX_CAMERA_JPEG_BYTES,intra,interleave,pass,pixels);
        }catch(error){
          if(!pixels||scene!==this.scene||socket!==this.block?.cameraPort)throw error;
          queue.rgbaFailed=true;
          image=await this.urban.capture(state,MAX_CAMERA_JPEG_BYTES,intra,interleave,pass);
        }
      }else{
        image=await this.rig.capture(scene.cameraRigFrame(state,this.lastCapture),
          ()=>scene.detail[1].update(this.lastCapture/1000),MAX_CAMERA_JPEG_BYTES);
      }
      await preceding;
      if (local?socket===this.block?.cameraPort:socket===this.source?.socket&&socket.readyState===WebSocket.OPEN) {
        const model=this.model;
        const observation = {
          version: sensors?2:1, model_id: model.id, rig: model.reality_cameras,
          scene: this.urban?'urban_'+this.weather:'gwangnaru',
          time_s:state.time_s,captured_at_ms:capturedAt,
          ...(sensors?{sensors}:{heading_deg:state.heading_deg,north_m:state.north_m,east_m:state.east_m,
            height_m:state.altitude_m+model.clearance_m,pitch_deg:state.pitch_deg,roll_deg:state.roll_deg}),
        };
        this.block?.remember(packet,pass);
        if(local){
          const packet={sequence:frame,time:state.time_s,observation,pass,
            ...(this.block?.landing?{groundScan:state.phase==='ready'&&!state.urban_course.complete}:{})};
          if(image.pixels){
            const {width,height,pixels}=image;
            socket.postMessage({...packet,width,height,pixels},[pixels.buffer]);
          }else{
            try{socket.postMessage({...packet,bitmap:image},[image]);}
            finally{image.close();}
          }
        }else socket.send(image.avc?packCameraAvcFrame(frame,state.time_s,image.avc,observation):
          packCameraFrame(frame,state.time_s,image,observation));
        if(this.takeoffExposure===packet){
          this.takeoffExposure=null;
          if(!this.block||this.block.solo)this.send({type:'action',action:'takeoff'});
        }
      }else if(local)image.close?.();
    } catch(error) {
      if(local&&socket===this.block?.cameraPort){
        this.block.dialog.dataset.cameraFallback=String(error?.message??error);
        socket.postMessage('fallback');
      }
      else if (socket === this.source?.socket) void this.ready(this.text('카메라 영상 생성 실패', 'Camera capture failed'));
    } finally {
      release();queue.inFlight--;
      this.scheduleCapture();
    }
  }

  send(message) {
    if (this.flight?.readyState === WebSocket.OPEN) this.flight.send(JSON.stringify(message));
  }

  key(event) {
    const block = this.block;
    if (!block?.dialog.open || this.view !== 'flight' || event.altKey || event.metaKey || event.ctrlKey) return;
    const {code} = event;
    // Only the flying keys are taken, and only for a flight that is flown by hand: a stray key must not take an
    // automatic flight off its course, and a key typed into a setting is not flying. Away from the campus the
    // space bar lifts the aircraft off and sets it down, unless it is pressing a button.
    const lift = code === 'Space' && block.solo && !event.target?.closest?.('button,a,summary');
    if (!(movementKey(code) || lift) || block.pilot.value !== 'manual' ||
      event.target?.closest?.('select,input,textarea,[contenteditable]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (movementKey(code)) {
      if (event.type === 'keyup') this.keyboard.release(code);
      else if (this.latest && !event.repeat) this.keyboard.press(code);
    } else if (event.type === 'keydown' && !event.repeat && this.latest) {
      this.send({type: 'action', action: this.latest.state.grounded ? 'takeoff' : 'land'});
    }
  }

  stop(message) {
    this.block?.dispose();this.block=null;
    this.keyboard.setProfile('multirotor');
    this.keyboard.releaseAll();
    this.win.clearTimeout(this.timer);
    this.timer = this.captureQueue = null;
    this.source?.close();
    this.source = null;
    this.intra?.dispose();this.intra=null;
    const flight = this.flight;
    this.flight = this.latest = null;
    this.takeoffExposure = null;
    this.inertial=null;
    flight?.close();
    this.sound.resetFlight();
    this.scene?.clearFlight();
    this.paintBar(false);
    if (message) this.note.textContent = message;
  }

  deactivate() {
    if (!this.events) return;
    this.events.abort();
    this.events = null;
    this.stop();
    this.sheetTheme?.disconnect();
    this.sheetTheme = null;
    this.win.cancelAnimationFrame(this.animation);
    this.rig?.destroy();
    this.sceneGeneration=(this.sceneGeneration??0)+1;
    this.urban?.dispose();this.urban=null;this.map.hidden=false;this.urbanHost.hidden=true;
    this.scene?.destroy();
    this.scene = this.rig = null;
    this.sound.close();
    hideCredits(this.doc, PAGE);
  }

  destroy() {
    this.deactivate();
    this.sound.destroy();
    this.css?.remove();
    for (const node of [this.stage, this.sheet, this.note]) node?.remove();
  }
}
