import {workspaceUrl} from '../../../../platform/web/shell/simulation_workspace.js';
import {updateReadout as write, updateField as writeField} from '../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {sceneLookSetting, weatherDialog} from '../../../../platform/web/scene_look_settings.js';
import {sceneLook, SCENE_SEASONS} from '/visualization/scene_look.js';
import {FramePace} from '/visualization/frame_pace.js';
import {FLIGHT_QUALITY, precipitationSetting, skyReadout, weatherReadout} from './drone_weather.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';
import {ScenePanels} from '../../../../platform/web/shell/scene_panels.js';
import {SimulationDisplay} from '../../../../platform/web/shell/simulation_display.js';
import {hideCredits, showCredits} from '../../../../platform/web/shell/scene_credits.js';
import {soundCue} from '../../../../platform/web/shell/sound/cue.js';
import {SOUND_ITEMS, droneLevels, soundSettingsOf} from '../../../../platform/web/shell/sound/sound_settings.js';
import {runwayPoint} from '/visualization/drone_campus.js';
import {FlightMenus} from './flight_menus.js';
import {paintVdtDisplays} from './vdt_panel_displays.js';
import {FlightKeyboard, canResumeVdtLanding, fineKey, movementKey} from './drone_controls.js';
import {TouchSticks, prefersTouch, HOVER_MARKS, WING_MARKS} from '../../../../platform/web/shell/touch_sticks.js';
import {openVdtFlightSocket} from './vdt_flight_socket.js';
import {gateSetup, gatePanel, gateTakeoff, paintGate} from './vdt_gate_controls.js';
import {TogetherLink} from './together_link.js';
import {PeerAircraft} from './peer_aircraft.js';
import {FlightTimeline} from './flight_timeline.js';
import {DroneScene} from './drone_scene.js';
import {FlightMedia} from './drone_media.js';
import {VdtInstruments, TEST_PHASES, TILT_LIMITS} from './vdt_instruments.js';
import {vdtSolver} from './vdt_telemetry.js';
import {DRONE_DEFAULT_LOOK, SCENE_TIMES, SCENE_WEATHER} from '/visualization/drone_sky.js';
import {WIND_SPEEDS, compassName} from '/visualization/drone_windsock.js';
import {REASONS, SIGHT_LEVELS} from '/visualization/drone_sight.js';
import {FLIGHT_KEYS, FLIGHT_STATES, FLIGHT_VIEWS, firstView, flightViews, viewChoices, viewKey} from '/visualization/flight_views.js';
import {DroneSound} from '/visualization/drone_sound.js';
import {GROUND_FOV_MAX, GROUND_FOV_MIN, GROUND_FOV_STEP, PILOT_FOV_DEG, PIVOT_STEP, VDT_FOV_MIN, VDT_FOV_MAX,
  clampGroundFov, clampPilotFov, wheelAngle, wheelPixels, readChaseWay, saveChaseWay} from '/visualization/drone_view_angle.js';
import {freeMiddle} from '/visualization/cockpit_camera.js';

import {aamPlace, flightCatalogUrl, placeArea, placePreview} from './flight_choices.js';
const FLIGHT = '/api/v1/drone/flight';
const STYLE = new URL('./drone_studio.css', import.meta.url).href;
const PHASES = {
  ready: ['이륙 대기', 'Ready'], takeoff: ['이륙 중', 'Taking off'], flying: ['수동 비행', 'Manual flight'],
  takeoff_roll: ['지상 이동', 'Ground roll'], landing_roll: ['착륙 후 이동', 'Landing roll'],
  landing: ['착륙 중', 'Landing'], return_climb: ['복귀 고도 확보', 'Climbing to return'],
  return_travel: ['이륙점 복귀 중', 'Returning'], return_descend: ['이륙점 착륙 중', 'Landing at home'],
  collision: ['장애물 충돌', 'Obstacle collision'],
};
// Why an air taxi that came from its wing waits in the hover, or lands, of its own accord (drone_flight.cpp, stays_for).
const STAYS_FOR = {
  high_ground: ['이륙장보다 높은 지면, 착륙 불가', 'The ground here is higher than the pad, no landing'],
  roof_below: ['아래 건물, 착륙 불가', 'A building stands below, no landing'],
  way_home: ['직선 복귀 고도가 비행 고도 한도 초과, 다른 위치에서 복귀', 'The straight way home is above the height limit, return from another place'],
  closed_ahead: ['전방 지형이 비행 고도 한도보다 높음, 수직 비행으로 전환', 'The ground ahead is above the height limit, back to vertical flight'],
  gusty_wind: ['바람 변화가 순항 한계 초과, 수직 비행으로 전환', 'The wind changes too much for the wing, back to vertical flight'],
  low_battery: ['배터리 부족, 이 위치에 자동 착륙', 'Battery low, landing here automatically'],
};
// Where the aircraft is between hovering and flying on the wing, in the words every flight has for it.
const STATE_OF = {hover: 'vertical', transition_to_cruise: 'transition', transition_to_hover: 'transition', cruise: 'cruise'};
const TRANSITION_STAGES = {
  tilt_lead: ['로터 기울이기', 'Tilting rotors'], pitch_lead: ['기수 각도 조절', 'Adjusting pitch'],
  capture: ['저속 진입', 'Capturing low speed'], hold: ['저속 유지', 'Holding low speed'],
  handover: ['추력과 양력 조절', 'Transferring lift'],
};
const LAUNCH_TYPES = [['conventional', '활주 이륙', 'Runway takeoff'], ['multirotor', '수직 이륙', 'Vertical takeoff']];
const PILOT_HANDS = [['KeyW', 'KeyS', 'KeyA', 'KeyD'], ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']];
const ARROWS = {ArrowUp:'↑', ArrowDown:'↓', ArrowLeft:'←', ArrowRight:'→'};
const keyCap = code => ARROWS[code] ?? code.slice(3);
const YAW = [['왼쪽 회전', 'Yaw left'], ['오른쪽 회전', 'Yaw right']];
// The two hands of vertical flight and of flight on the wing, in the words every flight has for its keys.
const wordsOf = way => ['power', 'yaw', 'move'].map(id => FLIGHT_KEYS.find(row => row.id === id)[way].map(({ko, en}) => [ko, en]));
const handsOf = way => {const [power, yaw, move] = wordsOf(way); return [[...power, ...yaw], move];};
const PITCH = [['기수 내림', 'Nose down'], ['기수 들기', 'Nose up']];
const POWER = [['출력 증가', 'More power'], ['출력 감소', 'Less power']];
// The two hands keep their places as the aircraft changes how it responds.
const TAXI_KEYS = [['전진','Forward'],['후진','Reverse'],['좌회전','Turn left'],['우회전','Turn right']];
const PILOT_GUIDES = {
  taxi: [TAXI_KEYS,TAXI_KEYS],
  hover:   handsOf('vertical'),
  cruise:  handsOf('wing'),
  vdtCruise: handsOf('wing'),
  fixed:   [[...POWER, ...YAW], [...PITCH, ['왼쪽 기울임','Bank left'], ['오른쪽 기울임','Bank right']]],
  runway:  [[...POWER, ...YAW],
    [...PITCH, ['왼쪽 조향','Steer left'], ['오른쪽 조향','Steer right']]],
};
// What those pushes do to the aircraft, drawn on the touch discs (shell/touch_sticks.js mark). Hovering, the left
// hand climbs, descends and turns and the right hand goes four ways. Wingborne or on the runway the left hand's push
// is power, and pushing the right hand forward puts the nose down.
const TAXI_MARKS = [HOVER_MARKS[0],HOVER_MARKS[0]];
const PILOT_MARKS = {taxi:TAXI_MARKS, hover:HOVER_MARKS, cruise:WING_MARKS, vdtCruise:WING_MARKS, fixed:WING_MARKS, runway:WING_MARKS};
const OTHER_KEYS = [
  ...FLIGHT_KEYS.filter(row => ['height', 'fine', 'pause', 'photo', 'film'].includes(row.id))
    .map(row => [row.keys.join(' '), row.vertical.map(word => word.ko).join(', '), row.vertical.map(word => word.en).join(', ')]),
  ['Drag', '추적에서 기체 주위 회전, 조종석에서 둘러보기', 'Orbit the aircraft in Chase, look around in the cockpit'],
  ['Wheel', '추적에서 거리, 조종석과 육안에서 화각', 'Distance in Chase, angle of view in the cockpit and Ground view'],
];
const RUNWAY_KEYS = [
  ['Space', '활주 이륙 보조와 해제', 'Engage / cancel takeoff assist'],
];
// The keys that are words, as the help shows them in Korean (DESIGN.md 글: no English beside or for Korean).
const KEY_WORDS = {Space: ['스페이스', 'Space'], Wheel: ['휠', 'Wheel'], Drag: ['왼쪽 드래그', 'Left drag']};
const RETURN_PHASES = new Set(['landing', 'return_climb', 'return_travel', 'return_descend']);
// The minimap's drawing on its glass, one set a theme: rings, the cross, N, buildings, the runway, the planned path,
// home, the next waypoint and the aircraft with its edge.
const MINIMAP_INK = {
  dark: {ring: '#40545e', cross: '#344752', north: '#c0d7df', building: '#4e6b74', runway: '#73838a', path: '#679fae',
    home: '#45bdf2', waypoint: '#ecd497', aircraft: '#6fcbf5', aircraftEdge: '#152831'},
  light: {ring: '#bfcad1', cross: '#d3dbe0', north: '#3f505d', building: '#a9b8c1', runway: '#8b989f', path: '#3f87a6',
    home: '#0b6fb8', waypoint: '#b07a12', aircraft: '#0b6fb8', aircraftEdge: '#ffffff'}
};
const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Space']);
const num = (n, digits = 1) => Number.isFinite(n) ? n.toFixed(digits) : '—';
const vectorText = (v, digits = 1) => v?.map(x => num(x, digits)).join('  /  ') ?? '—';
const elapsed = seconds => {
  const whole = Math.max(0, Math.floor(seconds ?? 0));
  return String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0');
};
// The status colour of each naked-eye level (the chip says the level in words as well).
const SIGHT_TONES = {clear: 'ok', dot: 'info', faint: 'caution', lost: 'danger'};
// The wind choice sits under its own name, so the speeds need not say 바람 again.
function sameWind(request, target) {
  return Math.abs(request.speed_mps-target.speed_mps)<1e-6 &&
    (!request.speed_mps||Math.abs((request.from_deg-target.from_deg+540)%360-180)<1e-6) &&
    (request.profile??'steady')===(target.kind??'steady') &&
    (request.profile!=='turbulence'||(request.intensity===target.intensity&&request.seed===target.seed));
}

const WIND_WORDS = {calm: ['무풍', 'Calm'], light: ['약함', 'Light'], moderate: ['보통', 'Moderate'], strong: ['강함', 'Strong']};
// The shared sky table names its times and weather in Korean only; these are their English twins.
const LOOK_WORDS_EN = {morning: 'Morning', noon: 'Midday', afternoon: 'Afternoon', sunset: 'Dusk', night: 'Night',
  clear: 'Clear', fair: 'Few clouds', cloudy: 'Overcast', haze: 'Haze', fog: 'Low visibility', rain: 'Rain', snow: 'Snow',
  spring:'Spring', summer:'Summer', autumn:'Autumn', winter:'Winter',
  auto:'Auto', high:'High', medium:'Balanced', low:'Low'};

// The sky a viewer last chose (time of day and weather), kept in this browser only.
const LOOK_KEY = 'aerodt.drone.look';
function readLook(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(LOOK_KEY) ?? 'null');
    if (saved && (saved.schema_version === undefined || saved.schema_version === 1) &&
        Object.hasOwn(SCENE_TIMES, saved.time) && Object.hasOwn(SCENE_WEATHER, saved.weather)) {
      return {...DRONE_DEFAULT_LOOK, time: saved.time, weather: saved.weather,
        ...(Object.hasOwn(SCENE_SEASONS,saved.season)?{season:saved.season}:{}),
        ...(Object.hasOwn(FLIGHT_QUALITY,saved.quality)?{quality:saved.quality}:{}),
        ...(saved.softEdges === false ? {softEdges: false} : {})};
    }
  } catch {
    // A private window or blocked storage starts from the default sky.
  }
  return {...DRONE_DEFAULT_LOOK};
}
function saveLook(storage, look) {
  try {storage?.setItem(LOOK_KEY, JSON.stringify({schema_version: 1, time: look.time, weather: look.weather,
    quality:look.quality, ...(look.season?{season:look.season}:{}),
    ...(look.softEdges === false ? {softEdges: false} : {})}));} catch {/* not kept */}
}

// The flying place a viewer last chose, kept in this browser only.
const PLACE_KEY = 'aerodt.drone.place';
function readPlace(storage) {
  try {
    const saved = storage?.getItem(PLACE_KEY);
    return typeof saved === 'string' && /^[a-z0-9_]{1,64}$/.test(saved) ? saved : null;
  } catch {
    return null;
  }
}
function savePlace(storage, id) {
  try {storage?.setItem(PLACE_KEY, id);} catch {/* not kept */}
}

// The angle of the pilot's own view the viewer last chose, kept in this browser only.
const FOV_KEY = 'aerodt.drone.fov';
const VDT_GROUND_FOV_KEY = 'aerodt.vdt.groundFov', PILOT_FOV_KEY = 'aerodt.vdt.pilotFov';
function readFov(storage, key, clamp) {
  try {
    const saved = storage?.getItem(key) ?? (key === VDT_GROUND_FOV_KEY ? storage?.getItem(FOV_KEY) : null);
    return clamp(saved ?? undefined);
  } catch {
    return clamp(undefined);
  }
}
function saveFov(storage, key, degrees) {
  try {storage?.setItem(key, String(degrees));} catch {/* not kept */}
}

// Only locally authored, translated hints may be shown on the retry screen.
const setupError = (uiHint, cause) => Object.assign(new Error(uiHint, {cause}), {uiHint});

function installStyle(document, failure, instruments = false) {
  const previous = document.head.querySelector(instruments ? 'link[data-flight-analysis]' : 'link[data-drone-studio]');
  if (previous) return previous.ready;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = instruments ? new URL('./vdt_instruments.css', import.meta.url).href : STYLE;
  link.dataset[instruments ? 'flightAnalysis' : 'droneStudio'] = '';
  link.ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {link.remove(); reject(setupError(failure));};
  });
  document.head.append(link);
  return link.ready;
}

// What a flight report says has just happened, as the interface sounds to ask for: [kind, detail] pairs
// (2026-12-09 sound plan, 10.11 and 10.12). Each is told from the report before it, so nothing repeats from one
// report to the next; `once` keeps what a flight says a single time. A collision is not here: the flight's own
// sound plays the impact, and a test it ends says no more.
export function flightCues(previous, state, once = {}) {
  const cues = [], mission = state.mission ?? {}, before = previous?.mission ?? {};
  const turned = stage => mission.test_phase === stage && before.test_phase !== stage;
  // One moment, one sound: a passed test completes its mission in the same report, and the last waypoint is the
  // mission's end.
  if (turned('failed')) {if (state.phase !== 'collision') cues.push(['ntf.error', {}]);}
  else if ((mission.complete && !before.complete) || turned('complete')) cues.push(['ntf.done', {}]);
  else if (mission.index > before.index) cues.push(['ui.tab', {gainDb: -2}]);
  if (mission.photo_ready && !before.photo_ready) cues.push(['ui.on', {}]);
  // On the ground a slow wing is no stall (paintHud says 실속 in the air only).
  const stalled = report => Boolean(report?.stalled && !report.grounded);
  if (stalled(state) && !stalled(previous)) cues.push(['ntf.warning', {}]);
  if (state.battery_pct < 20 && !once.battery) {once.battery = true; cues.push(['ntf.caution', {}]);}
  return cues;
}

export class DroneStudio {
  constructor({document = globalThis.document, window = document.defaultView, host, family = 'multirotor', switchLaunch, switchPlace, prepared, initialModel, onConfigure}) {
    Object.assign(this, {document, window, host, family, switchLaunch, switchPlace, prepared, onConfigure});
    this.language = readHomeLanguage(window.localStorage);
    this.panel = {};
    this.keyboard = new FlightKeyboard(window, input => this.send({type: 'input', input}),
      {family, onChange: () => this.paintPilotKeys()});
    // The aircraft is drawn by the flight's own clock, not by when its reports arrive (flight_timeline.js).
    this.timeline = new FlightTimeline();
    this.modelId = prepared?.setup.model ?? (this.family === 'vdt' ? 'kp2a_v04' : initialModel?.modelId ?? initialModel ?? (this.conventional ? 'kp2_mini' : 'camera'));
    // Which of the aircraft's exteriors is drawn (the KP-2A's wheels or skid); null for its first. Its look only.
    this.exterior = prepared?.exterior ?? initialModel?.exterior ?? null;
    // Where the rotor aircraft fly from: the place asked for, else the one last chosen in this browser, else the
    // home field (null asks the server for it). The runway aircraft and VDT have their own sites.
    this.siteId = family === 'multirotor' && !prepared ? initialModel?.site ?? readPlace(window.localStorage) : undefined;
    this.aeroSetup = 'flight_trim';
    this.powertrain = 'python';
    if (this.family === 'vdt') this.instruments = new VdtInstruments(this);
    this.scenarioId = this.conventional ? 'departure' : 'free';
    this.mode = 'normal';
    this.manualVdt = this.family === 'vdt' && Boolean(prepared) && !this.test;
    this.touchMode = !this.test && prefersTouch(window);
    this.padReady=!this.manualVdt;
    this.view = 'chase';
    this.windSpeed = 'light';
    this.windProfile = 'steady';
    this.windFrom = null;
    this.instrumentUnits = 'aviation';
    this.look = readLook(window.localStorage);
    this.groundFovKey = family === 'vdt' ? VDT_GROUND_FOV_KEY : FOV_KEY;
    this.fov = readFov(window.localStorage, this.groundFovKey, value => clampGroundFov(value, family === 'vdt'));
    this.pilotFov = readFov(window.localStorage, PILOT_FOV_KEY, clampPilotFov);
    this.sound = new DroneSound({window});
    // The page's one set of sound settings (shell/sound/sound_settings.js): this studio's switch and levels are
    // that set's, and the engine is given its share of them.
    let kept = null;
    try {kept = window.localStorage ?? null;} catch {kept = null;}
    this.soundSet = soundSettingsOf(document, kept);
    this.sound.apply(droneLevels(this.soundSet.value));
    this.stopSoundWatch = this.soundSet.watch(() => {this.sound.apply(droneLevels(this.soundSet.value)); this.paintSound();});
    this.texturedBuildings = true;
    this.buildingStatus = ['model', 'model'];
    this.lastHud = 0;
    // Thirty pictures a second at most (frame_pace.js); input is still read on every refresh.
    this.pace = new FramePace();
    this.lastWeather = -Infinity;
    this.media = new FlightMedia(window, () => {
      this.paintGalleryCount();
      if (this.panel.galleryDialog.open) this.paintGallery();
    });
  }

  // The page's key in the studio frame: its panels are remembered under it and its credits are listed under it.
  get pageKey() { return this.family === 'vdt' ? 'vehicle_vdt' : this.conventional ? 'drone_conventional' : 'drone_flight'; }
  get cameraLabel() { return this.viewWord('fpv'); }
  viewWord(id) { const view = FLIGHT_VIEWS.find(item => item.id === id); return this.text(view.ko, view.en); }
  // A private window may refuse to hand its storage out at all.
  get storage() { try {return this.window.localStorage ?? null;} catch {return null;} }
  // Whether this aircraft has a seat to look out of: its catalogue says so, or gives the whole record.
  get seat() { return this.family === 'vdt' ? this.modelId === 'kp2a_v04' : Boolean(this.model?.cockpit); }
  get views() { return new Set(this.seat ? ['pilot', 'chase', 'fpv', 'ground', 'top'] : ['chase', 'fpv', 'ground', 'top']); }
  // The onboard camera's monitor is drawn while its panel is open (and, in the onboard view, as the scene).
  get feedOpen() { return this.panels ? this.panels.isOpen('camera') : true; }

  text(ko, en) { return this.language === 'en' ? en : ko; }
  label(record, key = 'name') { return this.language === 'en' ? record[key + '_en'] ?? record[key] : record[key]; }
  // A time of day or a weather of the shared sky table, in the page's language.
  lookWord(id, item) { return this.text(item.label, LOOK_WORDS_EN[id] ?? item.label); }
  controlId(name) { return (this.conventional ? 'runway-' : 'drone-') + name; }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  button(label, fn, className = 'adt-btn adt-btn--s') {
    const button = this.el('button', className, label);
    button.type = 'button';
    button.onclick = fn;
    return button;
  }

  // An interface sound (shell/sound), asked of the page this studio stands on.
  cue(kind, detail = {}) { soundCue(kind, detail, this.document); }

  async start() {
    try {
      await this.loadSetup();
      this.build();
      this.activate();
      return this;
    } catch (error) {
      // The constructor already registered a sound watcher. The shell has
      // no page to dispose of until this promise resolves.
      this.destroy();
      throw error;
    }
  }

  async loadCatalog(site = this.siteId) {
    const request = flightCatalogUrl(this.family, site);
    const unavailable = this.text('기체 목록을 불러오지 못했습니다. 잠시 후 다시 시도하세요.',
      'The aircraft list is unavailable. Please try again in a moment.');
    let catalog;
    try {
      const response = await this.window.fetch(request, {signal: this.window.AbortSignal.timeout(12000)});
      // A place remembered from an earlier list and no longer offered: the home field.
      if (response.status === 404 && site) return this.loadCatalog(null);
      catalog = response.ok ? await response.json() : null;
    } catch (error) {
      if (error.name === 'TimeoutError') throw setupError(this.text('기체 목록을 기다리다 시간이 초과됐습니다. 다시 시도하세요.',
        'The aircraft list timed out. Please try again.'), error);
      if (error.name === 'SyntaxError') throw setupError(unavailable, error);
      throw setupError(this.text('기체 목록을 받을 수 없습니다. 연결을 확인한 뒤 다시 시도하세요.',
        'Check your connection and try loading the aircraft list again.'), error);
    }
    if (!catalog?.site || !Array.isArray(catalog.models) || !catalog.models.length) throw setupError(unavailable);
    return catalog.vertiport_sites?.length ? {...catalog, sites:[...catalog.sites,...catalog.vertiport_sites]} : catalog;
  }

  async loadSetup() {
    const [loaded] = await Promise.all([
      this.prepared ? null : this.loadCatalog(),
      installStyle(this.document, this.text('비행 화면 스타일 불러오기 실패', 'Flight screen style not loaded')),
      this.instruments && installStyle(this.document, this.text('분석 화면 스타일 불러오기 실패', 'Analysis style not loaded'), true),
    ]);
    if (this.prepared) {
      const {catalog, receipt} = this.prepared;
      const model = catalog.models.find(item => item.id === this.modelId);
      this.config = {...catalog, models: [{...model, mass_kg:receipt.mass_kg}]};
      if (this.prepared.together && this.family === 'vdt') await this.joinTogether();
    } else {
      if(this.modelId && !loaded.models.some(item=>item.id===this.modelId &&
          (!this.exterior || item.exteriors?.some(look=>look.exterior===this.exterior)))){
        throw setupError(this.text('선택한 기체를 찾을 수 없습니다. 작업 목록에서 다른 기체를 골라 주세요.',
          'The selected aircraft is no longer available. Choose another from Tasks.'));
      }
      this.config = loaded;
      if (this.siteId !== undefined) this.siteId = loaded.site.id;
    }
  }

  // 동시 접속 비행: a seat in the server's room for as long as this flight room is open (together_link.js). The gate
  // the room hands out is where this flight stands and starts from; the others are drawn in this screen's scene under
  // this screen's own settings (peer_aircraft.js). Nothing of this screen's settings is sent.
  async joinTogether() {
    const link = this.togetherLink = new TogetherLink(this.window, {
      nickname: this.prepared.together.nickname ?? '', model: this.modelId, exterior: this.model?.exterior ?? null,
      onPeers: packet => this.showPeers(packet),
      onLost: message => {
        if (this.togetherLink !== link) return;
        this.scene?.peers?.destroy();
        if (this.scene) this.scene.peers = null;
        this.togetherCount = null;
        this.paintTogether();
        this.say(message, true);
      }});
    const joined = await link.join();
    this.togetherCount = joined.count;
    this.config = {...this.config, site: {...this.config.site, manual_gate: joined.preview}};
  }

  // The other pilots' aircraft, as this screen draws them.
  peerModel(id, exterior) {
    const base = (this.prepared?.catalog ?? this.config).models.find(item => item.id === id);
    const look = base?.exteriors?.find(item => item.exterior === exterior) ?? base?.exteriors?.[0];
    return look ? {...base, ...look} : base;
  }

  showPeers(packet) {
    this.togetherCount = packet.count;
    this.togetherNames = packet.peers.map(row => row.nickname);
    if (this.scene && !this.scene.closed) {
      this.scene.peers ??= new PeerAircraft(this.scene, (id, exterior) => this.peerModel(id, exterior), {document: this.document});
      this.scene.peers.update(packet, this.window.performance.now());
    }
    this.paintTogether();
  }

  paintTogether() {
    const row = this.panel?.together;
    if (!row) return;
    const count = this.togetherCount;
    write(row.value, count == null ? this.text('연결 끊김', 'Disconnected') : this.text(count + '명', String(count)));
    const names = [this.togetherLink?.seat?.nickname, ...(this.togetherNames ?? [])].filter(Boolean);
    writeField(row.root, 'title', count == null ? '' : names.join(', '));
  }

  // `onProgress(share)`: how much of what the studio will show is in, 0 to 1, for the loading screen.
  async prepare(onProgress) {
    const signal=this.events.signal;
    if(this.manualVdt){
      this.padReady=false;
      if(this.panel.map)this.panel.map.dataset.assembling='true';
      this.paintReadiness();
    }
    await this.scene.prepare({signal, feed: this.feedOpen || this.view === 'fpv',
      onPad:ready=>{if(this.manualVdt&&!signal.aborted&&this.panel.map)this.panel.map.dataset.assembling=String(!ready);},
      onProgress:(share,ready)=>{
        if(signal.aborted)return;
        if(this.manualVdt)this.paintReadiness(share);
        onProgress?.(share,ready);
      }});
    if(signal.aborted)return;
    this.padReady=true;
    if(this.panel.map)delete this.panel.map.dataset.assembling;
    this.paintReadiness();
  }

  paintReadiness(share=0) {
    if(!this.manualVdt || !this.panel?.connect)return;
    const p=this.panel;
    p.connect.disabled=!this.padReady||Boolean(this.socket)||Boolean(this.setupRequest);
    if(!p.checks)return;
    const open=this.socket?.readyState===this.window.WebSocket.OPEN;
    const waiting=this.text('대기','Waiting'),ok=this.text('준비','Ready');
    const pending=share>0?Math.min(99,Math.round(share*100))+'%':this.text('준비 중','Loading');
    const values=[this.touchMode ? this.text('터치 스틱','Touch sticks') : this.text('키보드','Keyboard'),this.padReady?ok:pending,
      open?this.text('연결됨','Connected'):this.socket?this.text('연결 중','Connecting'):waiting,
      this.state?this.text('수신','Received'):waiting];
    p.checks.forEach((node,i)=>{
      write(node,values[i]);node.dataset.ready=String([true,this.padReady,open,Boolean(this.state)][i]);
    });
  }
  // Once the studio is shown: a flight test starts with its first case (flight_sim_studio.js).
  beginTest() {
    if (this.test && this.active && !this.socket) this.flyCase(0);
  }

  get conventional() { return this.family === 'conventional'; }
  get exerciseRadius() {
    if (this.family !== 'multirotor' || this.prepared) return 0;
    const field = this.config?.site?.range_m;
    if (!(field > 0)) return 0;
    return this.scenarioId === 'free' ? field : Math.max(field, this.model?.range_m ?? 0);
  }

  fieldNotice(state) {
    if (state.phase !== 'flying') return '';
    const radius = this.exerciseRadius;
    if (!radius) return '';
    if (this.scenarioId !== 'free') {
      return state.distance_m > radius - 32
        ? this.text(`훈련 반경 ${radius} m 부근, 바깥쪽으로 감속`, `Near the ${radius} m training limit, outbound speed reduced`) : '';
    }
    if (!(state.distance_m > radius)) return '';
    return this.view === 'ground'
      ? this.text('비행장 밖, 추적 시점 권장', 'Outside the field, Chase view recommended')
      : this.text('비행장 밖, 건물 충돌 판정 제한', 'Outside the field, limited building collision data');
  }
  get model() {
    const base = this.config.models.find(item => item.id === this.modelId);
    const look = base?.exteriors?.find(item => item.exterior === this.exterior) ?? base?.exteriors?.[0];
    if (!look) return base;
    // the same object for as long as the choice stands (the scene tells its model by identity)
    if (this.drawn?.base !== base || this.drawn.look !== look) this.drawn = {base, look, model: {...base, ...look}};
    return this.drawn.model;
  }
  modelKey(id, exterior) { return exterior ? id + ':' + exterior : id; }
  get scenario() {
    // A flight test brings its own course (VehicleTwin): the one the connection said it flies.
    if (this.flightScenario) return this.flightScenario;
    const choice = this.config?.scenarios?.find(item => item.id === this.scenarioId);
    return choice?.aircraft_routes?.[this.modelId] ?? choice;
  }
  // The flight test this studio was opened to fly, case after case (flight_sim_studio.js), or nothing.
  get test() { return this.prepared?.test ?? null; }
  get seoulOperation() { return this.scenarioId === 'seoul_route' || this.scenario?.procedure === 'seoul_route'; }
  get running() { return this.padReady && this.socket?.readyState === this.window.WebSocket.OPEN && Boolean(this.state); }

  get manualGate() { return (this.manualVdt || (this.family==='multirotor' && this.model?.aam_practice)) && this.config?.site?.manual_gate; }

  // Keep flight controls one click away. The frame and standalone host share
  // the same disclosures and the same scene panel state.
  build() {
    const p = this.panel, frame = this.host.studioFrame ?? null;
    const root = this.root = this.el('section', 'drs-studio');
    root.dataset.view = this.view;
    root.dataset.flight = 'setup';
    root.dataset.family = this.family;
    root.setAttribute('aria-label', this.conventional ? this.text('고정익 비행', 'Fixed-wing flight') : this.text('비행 시뮬레이션', 'Flight simulation'));
    // The scene: the field, and in the onboard view the camera's own picture over it.
    const stage = p.stage = this.el('div', 'drs-stage');
    p.map = this.el('div', 'drs-world');
    p.map.tabIndex = -1;
    p.picture = this.el('div', 'drs-picture');
    // Cesium writes each view's credits here; the boxes are listed in the frame's 출처 (shell/scene_credits.js).
    p.mapCredits = this.el('div', 'drs-cesium-credit drs-ground-credit');
    p.feedCredits = this.el('div', 'drs-cesium-credit drs-feed-credit');
    const menus = this.flightMenus = new FlightMenus(this);
    const bar = this.buildBar();
    p.feedShell = this.buildCamera();
    p.pilot = this.buildPilot();
    p.sight = this.buildSight();
    p.metrics = this.buildMetrics();
    p.notice = this.el('div', 'drs-notice');
    p.notice.hidden = true;
    p.notice.setAttribute('role', 'status');
    p.flash = this.el('div', 'drs-flash');
    p.viewFade = this.el('div', 'drs-view-fade');
    p.sensorsDialog = this.buildSensors();
    p.galleryDialog = this.dialog(this.text('촬영함', 'Media gallery'), true);
    p.galleryContents = this.el('div', 'drs-gallery');
    p.galleryDialog.append(p.galleryContents);
    p.help = this.buildHelp();
    p.skyDialog = this.buildSky();
    this.conditions = weatherReadout(this.document, () => p.skyButton.click());
    p.conditions = this.conditions.button;
    p.soundDialog = this.buildSound();
    p.graphicsDialog = this.buildGraphics();
    p.sightRing = this.el('div', 'drs-sight-ring');
    p.sightRing.hidden = true;
    p.swap = this.el('div', 'drs-swap');
    p.swap.setAttribute('role', 'status');
    p.swap.hidden = true;
    p.swapLabel = this.el('span', 'drs-glass');
    p.swap.append(p.swapLabel);
    stage.append(p.map, p.sightRing, p.picture, p.viewFade, p.swap);
    if (this.family === 'vdt' || this.config.models.some(item => item.cockpit)) this.buildViewControls(menus.view.body);
    if (!frame) root.prepend(bar.bar);
    root.append(stage, p.sensorsDialog, p.galleryDialog, p.help, p.skyDialog, p.soundDialog, p.graphicsDialog);
    // Beside the frame's loader, which the frame takes away once the page is ready.
    this.host.append(root);
    if (frame) {frame.scene(); frame.views.append(bar.views);}
    const end = frame ? frame.tools : bar.end;
    const P = this.panels = new ScenePanels({document: this.document, host: stage, toggles: end, page: this.pageKey,
      label: this.text('패널', 'Panels')});
    const controls = frame ? menus.collect(P.group, bar.divider, bar.tools) : null;
    // On a narrow scene the two sides take turns, and the flight is the one to keep: it is added last, its
    // button put first.
    this.cameraPanel = P.add({id: 'camera', title: this.cameraLabel, icon: 'camera', dock: 'right',
      open: false, body: p.feedShell, flush: true, returnFocus: controls ?? menus.capture.button});
    this.sightPanel = P.add({id: 'sight', title: this.text('육안 시야', 'Naked eye'), icon: 'eye', dock: 'right',
      open: false, body: p.sight, returnFocus: menus.view.button});
    this.glassPanel = P.add({id:'instruments', title:this.text('비행 계기','Flight instruments'), icon:'plane',
      dock:'right', open:false, body:this.buildGlass(), flush:true, returnFocus:menus.view.button});
    this.glassPanel.toggle.remove();
    menus.view.body.append(menus.action(this.glassPanel.toggle));
    p.openFlight = this.iconButton('yoke', this.text('조종 창 열기', 'Open flight controls'), () => {
      menus.close();
      P.set('flight', true);
      this.flightPanel.head.querySelector('.adt-float__close').focus?.({preventScroll:true});
    });
    p.openFlight.className += ' drs-open-flight drs-glass';
    this.flightPanel = P.add({id: 'flight', title: this.text('조종', 'Controls'), icon: this.conventional ? 'plane' : 'drone',
      dock: 'left', open: true, body: p.pilot, flush: true, returnFocus: p.openFlight});
    p.openFlight.setAttribute('aria-controls', this.flightPanel.panel.id);
    p.openFlight.hidden = this.flightPanel.open;
    P.onChange = () => {
      p.openFlight.hidden = this.flightPanel.open;
      if (!this.test) this.syncTouch();
    };
    // Keep the clock and its pause action in view while the controls scroll.
    this.flightPanel.head.querySelector('.adt-float__close').before(p.pause);
    menus.capture.body.prepend(menus.action(this.cameraPanel.toggle));
    this.sightPanel.toggle.remove();
    menus.view.body.append(menus.action(this.sightPanel.toggle));
    p.mapInset = this.buildMinimap();
    stage.append(p.openFlight, p.mapInset, p.conditions, p.flash);
    if (!this.test) {
      this.paintInputMode();
      if (this.touchMode) P.set('flight',true,{save:false});
    }
    P.docks.bottom.append(p.notice, p.metrics);
    end.append(bar.divider, bar.tools);
    this.frameNodes = frame ? [bar.views, bar.divider, bar.tools] : [];
    if (controls) {
      menus.action(this.flightPanel.toggle);
      end.append(controls);
      this.frameNodes.push(controls);
    }
    this.chooseView(this.view);
    this.paintPlace();
    this.updateSetup();
    this.paintLook();
    this.paintWind();
    this.paintSound();
    this.paintGalleryCount();
  }

  // In the frame's bar: where the flight is (which simulator it is, the title says) and the view switch; at its
  // end the view's own tools, quiet, an icon and a word (on a narrow bar the icon alone, the word in its
  // tooltip), and the help.
  buildBar() {
    const p = this.panel;
    const menus = this.flightMenus;
    const location = this.buildPlace(menus);
    // All five, each with its own number. An aircraft without one of them leaves its place out (updateSetup).
    // How the chase view keeps to the aircraft (drone_view_angle.js) is kept in this browser. Choosing a way shows it.
    const choices = viewChoices(this.document, (ko, en) => this.text(ko, en),
      {onView: id => this.chooseView(id), onWay: id => this.chooseChaseStyle(id)});
    p.views = choices.views;
    p.chaseStyles = choices.ways;
    // Heard in chooseView, where the button and its number key both arrive.
    for (const button of p.views.values()) button.dataset.sound = 'none';
    p.views.get('chase').title += this.text(', 왼쪽 드래그로 회전, 오른쪽 드래그로 회전 중심 이동, 휠로 확대와 축소',
      ', left drag to orbit, right drag to move the orbit centre, scroll to zoom');
    p.views.get('pilot').title += this.text(', 드래그로 둘러보기, Esc로 나가기', ', drag to look around, Esc to leave');
    menus.view.body.append(...choices.nodes);
    const views = this.el('div', 'drs-bar-views');
    this.chaseStyle = readChaseWay(this.storage);
    this.paintChaseStyle();
    // What flies, and where. With a page behind it that sets the aircraft up, its name opens the way there.
    if (this.onConfigure) views.append(location, this.buildAircraftMenu(menus));
    else {
      const craft = this.el('span', 'drs-location drs-craft');
      p.craftName = this.el('span');
      craft.append(iconNode(this.document, 'plane', {size: 16}), p.craftName);
      views.append(craft, location);
    }
    views.append(menus.view.button);
    const tools = this.el('div', 'drs-bar-tools');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', this.text('화면 도구', 'View tools'));
    p.skyButton = this.tool('sun', () => {
      menus.close(true);
      this.releaseKeys();
      this.weatherPanel.open();
      this.paintWeather(this.state);
    });
    p.skyButton.className += ' scene-trigger';
    p.skyButton.setAttribute('aria-label',this.text('날씨와 시간','Weather and time'));
    p.soundButton = this.tool('sound', () => this.openDialog(p.soundDialog));
    p.soundButton.id = this.controlId('sound');
    p.buildings = this.tool('building', () => this.toggleBuildings());
    p.buildings.id = this.controlId('buildings');
    p.sensorsToggle = this.tool('gauge', () => {
      p.sensorsDialog.open ? p.sensorsDialog.close() : this.openDialog(p.sensorsDialog);
    });
    this.setTool(p.sensorsToggle, this.text('센서', 'Sensors'), this.text('기체 센서', 'Onboard sensors'));
    p.gallery = this.tool('image', () => {
      this.paintGallery();
      this.openDialog(p.galleryDialog);
    });
    for (const opener of [p.skyButton, p.soundButton, p.sensorsToggle, p.gallery]) opener.setAttribute('aria-haspopup', 'dialog');
    if (this.instruments) {
      p.instruments = this.tool('chart', () => {
        this.releaseKeys(); this.instruments.open('analysis');
      });
      this.setTool(p.instruments, this.text('비행 데이터 분석', 'Analyze flight data'), this.text('비행 데이터 분석 열기', 'Open flight analysis'));
      p.instruments.id = 'vdt-instruments';
      menus.data.body.append(menus.action(p.instruments));
    }
    menus.data.body.append(menus.action(p.sensorsToggle));
    const display = (icon, key, label) => {
      const toggle = this.tool(icon, () => {
        this.flightDisplays[key] = toggle.getAttribute('aria-pressed') !== 'true';
        this.paintFlightDisplays();
      });
      this.setTool(toggle, label);
      return toggle;
    };
    this.flightDisplays = {};
    p.showMetrics = display('gauge', 'metrics', this.text('비행 계기', 'Flight readouts'));
    p.showMap = display('map', 'mapInset', this.text('작은 지도', 'Minimap'));
    p.showWeather = display('sun', 'conditions', this.text('날씨와 바람', 'Weather and wind'));
    menus.data.body.append(this.el('div', 'drs-pop-label', this.text('화면에 표시', 'Show on screen')), p.showMetrics, p.showMap, p.showWeather);
    // 설정 holds what is set rarely, each in its own window: touch sticks, sound, graphics. The building choice,
    // which used to sit here loose, is one of the graphics.
    p.graphicsButton = this.tool('monitor', () => this.openDialog(p.graphicsDialog));
    this.setTool(p.graphicsButton, this.text('그래픽', 'Graphics'), this.text('화질과 건물 표현', 'Quality and buildings'));
    p.graphicsButton.id = this.controlId('graphics');
    p.graphicsButton.setAttribute('aria-haspopup', 'dialog');
    menus.environment.body.append(menus.action(p.soundButton), menus.action(p.graphicsButton));
    if (!this.test) {
      p.touchMenu = this.tool('drone', () => this.toggleTouch());
      this.setTool(p.touchMenu, this.text('터치 스틱', 'Touch sticks'));
      menus.environment.body.prepend(menus.action(p.touchMenu));
    }
    menus.capture.body.append(menus.action(p.gallery));
    p.helpButton = menus.action(this.helpButton());
    p.helpButton.append(this.el('span', 'drs-help-label', this.text('도움말', 'Help')));
    tools.append(menus.capture.button, menus.data.button, p.skyButton, menus.environment.button, p.helpButton);
    const divider = this.el('span', 'adt-bar-divider drs-bar-divider');
    divider.setAttribute('aria-hidden', 'true');
    const end = this.el('div', 'drs-bar__end');
    const bar = this.el('header', 'drs-bar');
    bar.append(views, this.el('span', 'drs-bar__spacer'), end);
    return {views, tools, divider, end, bar};
  }

  // Inspect the selected exterior without leaving the flight. Only the
  // destination button returns to the manual setup or the test conditions.
  buildAircraftMenu(menus) {
    const group = menus.aircraft = menus.group('aircraft', 'plane', '기체', 'Aircraft');
    group.start = true;
    const action = this.test ? this.text('시험 조건으로 이동', 'Open test conditions')
      : this.text('기체 설정으로 이동', 'Open aircraft setup');
    const header = this.el('div', 'drs-aircraft-head');
    group.preview = this.el('img');
    group.preview.alt = '';
    group.name = this.el('strong');
    const info = this.el('div');
    info.append(group.name, this.el('span', '', this.test ? this.text('조건별 시험', 'Flight test')
      : this.prepared?.together ? this.text('동시 접속 비행', 'Flying together') : this.text('자유 비행', 'Free flight')));
    header.append(group.preview, info, this.iconButton('close', this.text('닫기', 'Close'), () => menus.close(true)));
    const setup = this.tool('sliders', () => this.onConfigure(this.model.exterior));
    this.setTool(setup, action);
    setup.className += ' drs-setup-action';
    setup.append(iconNode(this.document, 'forward', {size:14}));
    const notice = this.el('span', 'drs-aircraft-note', this.text('이동 시 비행 화면 닫힘', 'Closes the flight view'));
    notice.id = group.body.id + '-note';
    setup.setAttribute('aria-describedby', notice.id);
    group.body.append(header, menus.action(setup), notice);
    return group.button;
  }

  // Where the flight is. With more than one place to fly from (the rotor aircraft), the name opens the list of
  // them; choosing another loads that place behind the loading screen (selectSite). A flight locks the list.
  buildPlace(menus) {
    const p = this.panel, title = this.text('비행 장소', 'Flying site');
    const sites = this.siteId !== undefined ? this.config.sites ?? [] : [];
    if (sites.length < 2) {
      const location = this.el('span', 'drs-location');
      location.title = title;
      p.placeName = this.el('span', null, this.label(this.config.site));
      location.append(iconNode(this.document, 'map', {size: 16}), p.placeName);
      return location;
    }
    const group = menus.place = menus.group('place', 'map', title, title);
    group.start = true;
    group.button.classList.add('drs-place');
    p.placeName = group.button.querySelector('.drs-disclosure__label');
    p.places = new Map();
    let section;
    for (const site of sites) {
      const label = site.vertiport ? this.text('버티포트','Vertiports') + ' / ' + placeArea(site, this.language === 'en') : this.text('비행장','Flying sites');
      if (label !== section && this.config.vertiport_sites?.length) {
        group.body.append(this.el('strong','drs-place-section',label));
        section = label;
      }
      const option = this.button('', () => this.choosePlace(site.id), 'adt-btn adt-btn--quiet adt-btn--s drs-place-option');
      option.dataset.place = site.id;
      const preview = placePreview(site);
      if (preview) {
        const image = this.el('img', 'drs-place-option__photo');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.onerror = () => image.remove();
        image.src = preview;
        option.append(image);
      }
      option.append(this.el('span', 'drs-place-option__name', this.label(site)),
        this.el('span', 'drs-place-option__area', site.vertiport ?? this.label(site, 'area') ?? ''));
      option.title = [this.label(site), this.label(site, 'highlight')].filter(Boolean).join(', ');
      p.places.set(site.id, option);
      group.body.append(option);
    }
    return group.button;
  }

  // The place's own words on the screen: its name in the bar, its mark in the list, its missions.
  paintPlace() {
    const p = this.panel, site = this.config.site;
    if (p.placeName) write(p.placeName, this.label(site));
    for (const [id, option] of p.places ?? []) {
      option.setAttribute('aria-pressed', String(id === site.id));
      option.dataset.sound = id === site.id ? 'none' : 'ui.tick';
    }
    if (!p.scenarioSelect) return;
    p.scenarioSelect.replaceChildren(...this.config.scenarios.map(item => {
      const option = this.el('option', null, this.label(item));
      option.value = item.id;
      return option;
    }));
  }

  // Another place from the list: asked of the page that opened this studio, whose loading screen stays up while
  // the place loads, or done here where the studio stands alone.
  choosePlace(id) {
    this.flightMenus.close(true);
    if (this.socket || this.placeChange || id === this.config.site.id) return;
    if (this.switchPlace) {void this.switchPlace(id); return;}
    this.placeChange = this.selectSite(id).then(moved => moved && this.prepare()).catch(error => {
      if (this.active) this.fail(error, this.text('장소를 불러오지 못했습니다.', 'Could not load the place.'));
    }).finally(() => {this.placeChange = null;});
  }

  // Fly from another listed place: its catalog (missions, headings) replaces this one's and the scene is made
  // again there. Nothing changes while a flight is on, or when the place cannot be read. The caller prepares the
  // new scene (prepare) as it does a new studio's.
  async selectSite(id) {
    if (this.siteId === undefined) return false;
    if (id === this.config.site.id) return true;
    if (this.socket) return false;
    const loaded = await this.loadCatalog(id);
    if (loaded.site.id !== id) {
      throw setupError(this.text('선택한 장소를 찾을 수 없습니다. 다른 장소를 골라 주세요.', 'That place is no longer available. Choose another.'));
    }
    if (this.socket) return false;
    const active = this.active;
    if (active) this.deactivate();
    this.config = loaded;
    this.siteId = id;
    savePlace(this.window.localStorage, id);
    if (!loaded.scenarios.some(item => item.id === this.scenarioId)) this.scenarioId = 'free';
    this.minimapBase = null;
    this.paintPlace();
    this.updateSetup();
    this.paintWind();
    if (active) this.activate();
    return true;
  }

  // Display both instruments on connection. An explicit choice wins until
  // the studio is closed, including while inspecting the aircraft on the pad.
  paintFlightDisplays() {
    const p = this.panel;
    if (!p?.mapInset) return;
    const active = this.root.dataset.flight === 'active';
    p.detailMetrics.hidden = !active;
    for (const [key, button] of [['metrics', p.showMetrics], ['mapInset', p.showMap], ['conditions',p.showWeather]]) {
      const show = this.flightDisplays[key] ?? (key==='conditions'||active);
      p[key].hidden = !show;
      button.setAttribute('aria-pressed', String(show));
    }
    p.showMap.hidden = this.view === 'fpv' || (this.view === 'pilot' && Boolean(this.physicalCockpit));
    this.root.dataset.minimap = String(!p.mapInset.hidden && !p.showMap.hidden);
  }

  // A tool of the bar: its icon, then its word (setTool), which is its name; the tooltip says what it is for.
  tool(icon, fn) {
    const button = this.button('', fn, 'adt-btn adt-btn--quiet adt-btn--s drs-bar-tool');
    button.append(iconNode(this.document, icon, {size: 16}) ?? '', this.el('span', 'drs-bar-tool__label'));
    return button;
  }

  setTool(button, word, title = word) {
    const label = button.querySelector('.drs-bar-tool__label');
    if (label) write(label, word);
    if (button.title !== title) button.title = title;
  }

  // What is in sight must be credited (shell/scene_credits.js): the providers of the view on screen (the field's
  // and the onboard camera's are the same ones), the site's own sources, and Cesium ion's logo, which the
  // sidebar keeps in sight.
  paintCredits() {
    if (!this.active) return;
    const p = this.panel;
    showCredits(this.document, this.pageKey, {nodes: [this.view === 'fpv' ? p.feedCredits : p.mapCredits], ion: true,
      lines: (this.config.site.attribution ?? []).map(item => ({label: item.label, url: item.url}))});
  }

  // ---- sound: the aircraft and the field, synthesised (drone_sound.js)
  // How the flight is drawn, in one window (2026-12-17: the quality choice was inside the weather window and the
  // building choice loose in the settings menu). The quality row is the scene look's own graphics part: the same
  // state as the weather window's, shown where graphics are set.
  buildGraphics() {
    const p = this.panel;
    const dialog = this.dialog(this.text('그래픽', 'Graphics'));
    dialog.classList?.add('drs-graphics-dialog');
    const body = this.el('div', 'drs-dialog-body drs-graphics');
    const part = this.lookControl?.parts?.graphics;
    if (part) body.append(part);
    if (p.buildings) {
      const row = this.el('div', 'drs-graphics-row');
      row.append(this.el('span', 'drs-graphics-label', this.text('건물', 'Buildings')), p.buildings);
      body.append(row);
    }
    dialog.append(body);
    return dialog;
  }

  buildSound() {
    const p = this.panel;
    const dialog = this.dialog(this.text('소리', 'Sound'));
    dialog.querySelector('h2').title = this.text('로터, 프로펠러, 바람, 주변 소리를 비행 상태에서 합성. 거리에 따른 크기와 지연, 지나갈 때 음 낮아짐',
      'Rotors, propellers, wind and surroundings synthesised from the flight. Quieter and later with distance, lower in pitch as it passes');
    const body = this.el('div', 'drs-dialog-body');
    p.soundToggle = this.button('', () => {
      // All sound, here and everywhere: the one set's switch. Its watchers (this studio among them) follow at once.
      this.soundSet.set({enabled: !this.soundSet.value.enabled});
      // The click that switches sound on is the one the browser lets it start from.
      this.sound.arm();
      this.paintSound();
    }, 'adt-switch');
    p.soundToggle.setAttribute('role', 'switch');
    p.soundToggle.append(this.el('span', null, this.text('소리', 'Sound')), this.el('i'));
    body.append(p.soundToggle);
    p.soundLevels = {};
    // The set's rows under the names they have everywhere; a field with one aircraft has no others to turn down.
    for (const [key, ko, en] of SOUND_ITEMS.filter(([key]) => key !== 'traffic')) {
      const row = this.el('label', 'drs-sound-level');
      const input = this.el('input');
      input.type = 'range'; input.min = 0; input.max = 100; input.step = 5;
      input.id = this.controlId('sound-' + key);
      input.setAttribute('aria-label', this.text(ko, en));
      const readout = this.el('output');
      input.oninput = () => {this.soundSet.set({[key]: Number(input.value) / 100}); this.paintSound();};
      row.append(this.el('span', null, this.text(ko, en)), input, readout);
      p.soundLevels[key] = {input, readout};
      body.append(row);
    }
    dialog.append(body);
    return dialog;
  }

  paintSound() {
    const p = this.panel, settings = this.soundSet.value;
    if (!p?.soundButton) return;
    const state = settings.enabled ? this.text('소리 켬', 'Sound on') : this.text('소리 끔', 'Sound off');
    this.setTool(p.soundButton, state, this.text('소리 설정: ', 'Sound settings: ') + state);
    // It opens the sound dialog, so it is no toggle of its own: whether sound is on is drawn (data-on) and said in
    // its name, and the switch in the dialog carries the state.
    p.soundButton.dataset.on = String(settings.enabled);
    p.soundToggle.setAttribute('aria-checked', String(settings.enabled));
    for (const [key, {input, readout}] of Object.entries(p.soundLevels)) {
      const percent = Math.round(settings[key] * 100);
      if (this.document.activeElement !== input) input.value = percent;
      input.disabled = !settings.enabled;
      readout.textContent = percent + '%';
    }
  }

  // ---- the sky: time of day and weather, the UAM map's looks (scene_look.js)
  buildSky() {
    const control = sceneLookSetting({
      document: this.document, choices: {time: SCENE_TIMES, weather: SCENE_WEATHER, season:SCENE_SEASONS, quality:FLIGHT_QUALITY},
      normalize: sceneLook, defaults: this.look, visualOnly: true, language: this.language,
      extension: precipitationSetting(this.document,this.language),
      choiceLabel: (id,item) => this.lookWord(id,item), apply: look => this.chooseLook(look),
    });
    this.panel.lookButtons = control.buttons;
    // What the wind's values mean is said on hover over them, not in a sentence under the window.
    const windHint = this.text('풍속 0~15 m/s, 풍향은 바람이 불어오는 방향, 지도의 화살표는 바람이 가는 쪽',
      'Speed 0–15 m/s; the bearing is where the wind comes from; the arrow on the map points downwind');
    this.panel.windEditor={};
    this.panel.windControls=this.buildWind(this.panel.windEditor);
    this.panel.windControls.title=windHint;
    this.panel.windStatus=this.el('div','drs-wind-status');
    this.panel.windStatus.setAttribute('role','status');
    // The wind belongs with the weather; how the flight is drawn has its own window (buildGraphics).
    this.lookControl = control;
    (control.parts?.environment ?? control.row).append(this.panel.windControls,this.panel.windStatus);
    this.weatherPanel = weatherDialog({document: this.document, control, language: this.language});
    this.weatherPanel.dialog.addEventListener('close',()=>this.discardWindEdit());
    return this.weatherPanel.dialog;
  }

  chooseLook(look) {
    const before=this.look.quality;
    this.look = look;
    saveLook(this.window.localStorage, look);
    this.scene?.setLook(look);
    if (look.quality!==before) {
      const name=this.family==='vdt'?'vdt':this.conventional?'runway':'drone';
      this.window.aerodtFrameProbe?.qualityChanged?.(name,look.quality);
    }
    this.paintLook();
  }

  paintLook() {
    const p = this.panel;
    this.root.dataset.quality = this.look.quality ?? 'auto';
    if (!p.skyButton) return;
    const look = this.lookWord(this.look.time, SCENE_TIMES[this.look.time]) + ', ' +
      this.lookWord(this.look.weather, SCENE_WEATHER[this.look.weather]);
    this.setTool(p.skyButton, this.text('날씨', 'Weather'), this.text('날씨와 시간: ', 'Weather and time: ') + look);
    this.skyReading=skyReadout(this.look,look,this.language);
    this.paintWeather(this.state);
  }

  paintWeather(state) {
    if(!this.conditions||!this.skyReading)return;
    // Older manual libraries may not advertise a wind input.
    const calm=Boolean(this.model?.aam_practice&&!this.model?.wind_profiles);
    const measured=state?.vdt?.wind??state?.wind;
    const source=measured?this.text('기체 위치의 바람','Simulated local wind'):
      calm?this.text('무풍 조건','Calm air'):
      this.text('비행 설정풍','Configured flight wind');
    const reading=this.conditions.update(measured??this.windSetting(),this.skyReading,source,this.language,!measured);
    const p=this.panel, editor=p.windEditor, active=Boolean(this.socket);
    if(p.skyDialog?.open && measured)write(editor.current,this.text('기체 위치','At aircraft')+'  '+reading);
    const ended=state?.phase==='collision'||(this.test&&this.caseEnded);
    const locked=Boolean(calm||ended||((active||this.test)&&!state?.live_wind));
    const target=state?.wind_target??measured;
    if(this.windPending && target && sameWind(this.windPending,target))this.windPending=null;
    const dirty=target&&!sameWind(this.windSetting(),target);
    const show=(node,visible)=>{
      const hidden=!visible;
      if(node && node.hidden!==hidden)node.hidden=hidden;
    };
    show(p.windControls,!locked);
    show(editor.current,active&&measured);
    show(editor.apply,active);
    show(p.windStatus,locked||active);
    show(editor.turbulence,state?.wind_turbulence||(!active&&this.prepared));
    show(editor.intensity,this.windProfile==='turbulence');
    if(!active&&!locked)return;
    const disabled=Boolean(!dirty||this.windPending||locked);
    if(editor.apply.disabled!==disabled)editor.apply.disabled=disabled;
    const status=calm?this.text('풍향과 풍속 변경에 비행 모델 업데이트 필요','Flight model update needed to change the wind'):
      ended?this.text('종료된 비행','Flight ended'):
      locked?(state?this.text('이 연결에서는 바람 변경 불가','Fixed wind on this connection'):
        this.text('기체 연결 중…','Connecting to the aircraft…')):
      this.windPending?this.text('바람 적용 중…','Applying wind…'):
      dirty?this.text('바람 적용 전','Not applied yet'):
      state?.paused?this.text('비행 재개 후 새 바람 반영','New wind after the flight resumes'):
      this.test?this.text('변경 시각과 바람을 시험에 기록','Changes logged with the test'):
        this.text('현재 비행에 적용 중','Active on this flight');
    write(p.windStatus,status);
  }

  // A running flight keeps displaying the measured wind while the pilot edits a new one.
  windSetting() {
    const from = this.windFrom ?? Math.round((this.config.site.wind?.from_deg ?? 270) / 45) * 45 % 360;
    const speed=this.windExact??WIND_SPEEDS[this.windSpeed].mps;
    if (this.family === 'vdt') return {speed_mps:speed, from_deg:from, profile:this.windProfile,
      ...(this.windProfile==='turbulence'?{intensity:this.windIntensity??'moderate',seed:this.windSeed??0}:{})};
    const profiles=this.model?.wind_profiles;
    if (profiles) return {speed_mps:speed, from_deg:from, profile:profiles.includes(this.windProfile)?this.windProfile:'steady'};
    return {speed_mps:this.model?.aam_practice?0:speed,from_deg:from};
  }

  useWind(target) {
    if(!Number.isFinite(target?.speed_mps)||!Number.isFinite(target.from_deg))return;
    this.windSpeed=Object.keys(WIND_SPEEDS).find(key=>Math.abs(WIND_SPEEDS[key].mps-target.speed_mps)<1e-6);
    this.windExact=this.windSpeed?null:Number(target.speed_mps.toFixed(6));
    this.windFrom=Number(target.from_deg.toFixed(6))%360;
    this.windProfile=target.kind??'steady';
    this.windIntensity=target.intensity??'moderate';
    this.windSeed=target.seed??0;
    this.paintWind();
  }

  applyWind() {
    if(!this.socket||!this.state?.live_wind||this.windPending||this.panel.windEditor.apply.disabled)return;
    this.windPending=this.windSetting();
    this.action('wind',this.windPending);
    this.paintWeather(this.state);
  }

  discardWindEdit() {
    const target=this.state?.wind_target??this.state?.wind;
    if(target&&!this.windPending&&!sameWind(this.windSetting(),target))this.useWind(target);
  }

  buildWind(p = this.panel) {
    const prefix=p===this.panel?'':'weather-';
    const group = this.el('div', 'drs-group drs-wind-row');
    const speeds = this.el('div', 'adt-seg drs-seg-fill');
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', this.text('풍속', 'Wind speed'));
    p.windSpeeds = Object.entries(WIND_SPEEDS).map(([id, item]) => {
      const button = this.button(this.text(...WIND_WORDS[id]),
        () => {this.windSpeed = id; this.windExact=null; this.paintWind();}, null);
      button.dataset.windSpeed = id;
      button.title = this.label(item, 'label') + ', ' + item.mps + ' m/s';
      button.setAttribute('aria-label', button.title);
      speeds.append(button);
      return button;
    });
    p.wind = this.el('select', 'adt-select adt-select--s drs-wind-from');
    p.wind.id = this.controlId(prefix+'wind-from');
    p.wind.setAttribute('aria-label', this.text('바람이 불어오는 방향', 'Wind from'));
    for (let k = 0; k < 8; k++) {
      const option = this.el('option', null, compassName(k * 45, this.language) + this.text('풍', ' wind'));
      option.value = String(k * 45);
      p.wind.append(option);
    }
    p.wind.onchange = () => {this.windFrom = Number(p.wind.value); this.paintWind();};
    p.customDirection=this.el('option');
    p.customDirection.hidden=true;
    p.wind.append(p.customDirection);
    p.windNote = this.el('span', 'drs-wind-note');
    const head = this.el('div', 'drs-row drs-wind-head');
    head.append(this.el('span', null, this.text('바람', 'Wind')), p.wind, p.windNote);
    group.append(head, speeds);
    // Only plants with time-varying wind can offer gusts.
    if (this.family === 'vdt' || this.config.models?.some(item => item.wind_profiles?.length)) {
      p.windProfile = this.el('select', 'adt-select adt-select--s');
      p.windProfile.id = this.controlId(prefix+'wind-profile');
      p.windProfile.setAttribute('aria-label', this.text('바람 변화', 'Wind profile'));
      for (const [id, ko, en] of [['steady','일정풍','Steady wind'],['gust','돌풍','Gusts'],
        ['veer','풍향 변화와 상하 돌풍','Veering gusts with up/down drafts']]) {
        const o = this.el('option', null, this.text(ko, en));
        o.value = id;
        p.windProfile.append(o);
      }
      p.windProfile.onchange = () => {this.windProfile = p.windProfile.value; this.paintWind();};
      group.append(p.windProfile);
    }
    if (this.family === 'vdt') {
      p.turbulence=this.el('option',null,this.text('난류','Turbulence'));
      p.turbulence.value='turbulence';
      p.turbulence.hidden=!this.prepared;
      p.windProfile.append(p.turbulence);
      if(prefix){
        p.intensity=this.el('select','adt-select adt-select--s');
        p.intensity.setAttribute('aria-label',this.text('난류 강도','Turbulence intensity'));
        for(const [id,ko,en] of [['light','약한 난류','Light'],['moderate','보통 난류','Moderate'],['severe','강한 난류','Severe']]){
          const option=this.el('option',null,this.text(ko,en));
          option.value=id;
          p.intensity.append(option);
        }
        p.intensity.onchange=()=>{this.windIntensity=p.intensity.value;this.paintWind();};
        group.append(p.intensity);
      }
    }
    if(prefix){
      p.current=this.el('span','drs-actual-wind');
      group.append(p.current);
      const inputs=this.el('div','drs-wind-inputs');
      const field=(title,unit,max,assign)=>{
        const box=this.el('label'),input=this.el('input');
        Object.assign(input,{type:'number',min:'0',max:String(max),step:'any'});
        input.setAttribute('aria-label',title);
        input.onchange=()=>{
          const next=Number(input.value);
          if(input.value!==''&&Number.isFinite(next)&&next>=0&&next<=max)assign(next);
          this.paintWind();
        };
        box.append(input,this.el('span',null,unit));
        inputs.append(box);
        return input;
      };
      p.speed=field(this.text('풍속 (m/s)','Wind speed (m/s)'),'m/s',15,n=>{
        this.windExact=n;
        this.windSpeed=Object.keys(WIND_SPEEDS).find(key=>WIND_SPEEDS[key].mps===n);
      });
      p.bearing=field(this.text('풍향 (도)','Wind from (degrees)'),'°',360,n=>{this.windFrom=n%360;});
      p.apply=this.button(this.text('바람 적용','Apply wind'),()=>this.applyWind(),'adt-btn adt-btn--s adt-btn--primary');
      inputs.append(p.apply);
      group.append(inputs);
    }
    return group;
  }

  paintWind() {
    const wind = this.windSetting();
    for(const p of [this.panel,this.panel.windEditor]){
      if (!p?.windSpeeds) continue;
      for (const button of p.windSpeeds) button.setAttribute('aria-pressed', String(button.dataset.windSpeed === this.windSpeed));
      if(wind.from_deg%45){
        p.customDirection.value=String(wind.from_deg);
        p.customDirection.textContent=compassName(wind.from_deg,this.language)+' '+wind.from_deg+'°';
      }
      p.wind.value = String(wind.from_deg);
      if(p.speed)p.speed.value=String(wind.speed_mps);
      if(p.bearing)p.bearing.value=String(wind.from_deg);
      if(p.intensity)p.intensity.value=this.windIntensity??'moderate';
      const peak = ['gust','veer'].includes(wind.profile) ? '–' + Number((wind.speed_mps*1.5).toFixed(2)) : '';
      // A gust choice hidden for this aircraft (a drone beside the VoloCity) leaves the note as the drones have it.
      const profiled = p.windProfile && !p.windProfile.hidden;
      p.windNote.textContent = wind.speed_mps || profiled ? wind.speed_mps + peak + ' m/s' : this.text('바람 없음', 'No wind');
      if (p.windProfile) p.windProfile.value = this.windProfile;
    }
    this.paintWeather(this.state);
    if(!this.socket)this.scene?.setWind(wind);
  }

  // ---- what the pilot sees of the drone with the naked eye (drone_sight.js)
  buildSight() {
    const p = this.panel;
    // The panel's own head names it; first here is how much of the aircraft the pilot makes out.
    const card = this.el('div', 'drs-sight');
    p.sightLevel = this.el('strong', 'drs-sight-level adt-chip', '—');
    // What the pilot needs at a glance: in sight or not, how far, how high. The rest folds under 상세.
    const grid = this.el('dl', 'adt-kv drs-sight-grid');
    p.sightVlos = this.el('dd', 'drs-sight-vlos', '—');
    grid.append(this.el('dt', null, this.text('가시권', 'Line of sight')), p.sightVlos);
    const more = this.el('details', 'drs-more');
    more.append(this.el('summary', null, this.text('상세', 'Details')));
    const detail = this.el('dl', 'adt-kv');
    p.sightValues = {};
    for (const [id, ko, en] of [['range', '거리', 'Range'], ['elevation', '고도각', 'Elevation'],
      ['size', '겉보기 크기', 'Apparent size'], ['contrast', '남은 대비', 'Contrast'], ['background', '배경', 'Background'],
      ['sun', '태양과의 각', 'From the sun']]) {
      const value = this.el('dd', null, '—');
      (id === 'range' || id === 'elevation' ? grid : detail).append(this.el('dt', null, this.text(ko, en)), value);
      p.sightValues[id] = value;
    }
    more.append(detail);
    p.sightReasons = this.el('p', 'drs-sight-reasons');
    // How wide the pilot's own view is: narrow to read the aircraft, wide to see the rest of the field.
    const fov = this.el('label', 'drs-fov');
    p.fov = this.el('input');
    p.fov.type = 'range';
    p.fov.min = this.family === 'vdt' ? VDT_FOV_MIN : GROUND_FOV_MIN;
    p.fov.max = this.family === 'vdt' ? VDT_FOV_MAX : GROUND_FOV_MAX;
    p.fov.step = GROUND_FOV_STEP;
    p.fov.value = this.fov;
    p.fov.id = this.controlId('fov');
    p.fov.setAttribute('aria-label', this.text('육안 화각', 'Field of view'));
    p.fovReadout = this.el('output', null, this.fov + '°');
    p.fov.oninput = () => this.chooseFov(Number(p.fov.value));
    if (this.family === 'vdt') p.fov.onpointerup = () => p.map.focus({preventScroll:true});
    fov.title = this.text('마우스 휠로도 조절', 'Also with the mouse wheel');
    fov.append(this.el('span', null, this.text('화각', 'View angle')), p.fov, p.fovReadout);
    // What the figures rest on is said on hover, not in a line of its own.
    card.title = this.text('조종자 눈높이 ', 'Pilot eye ') + num(this.config.site.pilot?.height_m ?? 1.6, 1) +
      this.text(' m, 시인성은 추정값', ' m, estimated visibility');
    card.append(p.sightLevel, grid, p.sightReasons, more, fov);
    return card;
  }

  // A detachable repeater for aircraft without an authored cabin, or a small screen.
  buildGlass() {
    const root=this.el('div','drs-glass-panel'), tabs=this.el('div','adt-seg');
    const canvas=this.el('canvas');
    canvas.width=640; canvas.height=500;
    this.glass={canvas, page:'pfd', units:'aviation', next:0};
    const buttons=[];
    for (const [page,label] of [['pfd','PFD'],['nav','NAV'],['system','SYS'],['epu','RPM']]) {
      const button=this.button(label,()=>{
        this.glass.page=page;
        this.glass.next=0;
        for(const other of buttons) other.setAttribute('aria-pressed', String(other===button));
      },'');
      button.setAttribute('aria-pressed',String(page==='pfd'));
      buttons.push(button); tabs.append(button);
    }
    const unit=this.button('KT, FT',()=>{
      this.glass.units=this.glass.units==='si'?'aviation':'si';
      write(unit,this.glass.units==='si'?'M/S, M':'KT, FT');
      this.glass.next=0;
    },'');
    unit.title=this.text('계기 단위 전환','Switch units');
    tabs.append(unit); root.append(tabs,canvas);
    return root;
  }

  paintGlass(state,time) {
    const glass=this.glass;
    if (!glass || !this.glassPanel?.open || time<glass.next) return;
    glass.next=time+1000/12;
    const id=glass.page==='epu'?'system':glass.page;
    const ctx=glass.canvas.getContext('2d');
    if (ctx) paintVdtDisplays(ctx,{[id]:[0,0,640,500]},state,this.scenario,glass.units,null,{system:glass.page});
  }

  // The cockpit's own units key and this room's units button are one setting.
  syncPanelUnits() {
    const units=this.scene?.cockpit?.panel?.units;
    if (!units || units===this.instrumentUnits) return;
    this.instrumentUnits=units;
    write(this.panel.panelUnits, units==='aviation' ? 'KT, FT' : 'M/S, M');
    if (this.scene) this.scene.instrumentUnits=units;
  }

  // The view menu's own choice: frame the whole panel or one display. The seat's switches and
  // glass never do this: they are the AAM cockpit's own (uam/cockpit/embedded_cockpit.js).
  framePanel(action) {
    const scene=this.scene, deck=scene?.cockpit;
    if (!deck || this.view!=='pilot') return;
    this.lastViewInput=this.window.performance.now();
    const {clientWidth,clientHeight}=scene.map.canvas;
    const target=deck.focus===action?'all':action;
    const fov=scene.pilotHead.lookAtPanel(deck.profile,deck.scale,clientWidth/clientHeight,target);
    if (fov!==null) {
      deck.focus=target==='all'?null:target;
      this.chooseFov(fov,'pilot',false);
    }
  }

  buildViewControls(stage) {
    const p = this.panel;
    const group = (ko, en, host = stage) => {
      const label = this.text(ko, en);
      const row = this.el('div', host === stage ? 'drs-camera-adjust' : 'drs-pilot-view__group');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      row.append(this.el('span', 'drs-camera-adjust__label', label));
      host.append(row);
      return row;
    };
    p.pilotControls = this.el('div', 'drs-camera-adjust drs-pilot-view');
    p.pilotControls.setAttribute('role', 'group');
    p.pilotControls.setAttribute('aria-label', this.text('조종석 시점 조작', 'Cockpit view controls'));
    stage.append(p.pilotControls);
    const look = this.el('div', 'drs-pilot-view__group drs-pilot-view__look');
    p.faceForward = this.button(this.text('기수 정면', 'Face forward'), () => this.scene?.pilotHead?.faceForward());
    p.faceForward.title = this.text('기수 방향으로 다시 보기 (Home)', 'Look along the nose (Home)');
    p.faceForward.setAttribute('aria-keyshortcuts', 'Home');
    look.append(this.el('span', 'drs-camera-adjust__label', this.text('드래그로 둘러보기', 'Drag to look around')), p.faceForward);
    p.panelGlance = this.el('select', 'adt-select adt-select--s drs-panel-glance');
    p.panelGlance.setAttribute('aria-label', this.text('계기 보기', 'Instrument view'));
    for (const [id, ko, en] of [['','계기 보기','Instruments'],['all','계기판 전체','Full panel'],
      ['pfd','PFD (주비행)','PFD (Flight)'],['nav','NAV (항법)','NAV (Navigation)'],
      ['system','VISION (전력)','VISION (Electrical)'],['console','조종면','Flight controls'],['standby','예비 자세계','Standby attitude']]) {
      const option = this.el('option', null, this.text(ko, en));
      option.value = id;
      option.disabled = option.hidden = !id;
      p.panelGlance.append(option);
    }
    p.panelGlance.value = '';
    p.panelGlance.onchange = () => {
      const selected = p.panelGlance.value;
      p.panelGlance.value = '';
      if (this.scene?.cockpit) this.scene.cockpit.focus=null;
      this.framePanel(selected);
      p.map.focus({preventScroll:true});
    };
    p.panelGlance.title = this.text('계기판 전체 또는 한 화면 확대', 'Frame the full panel or one instrument');
    p.panelUnits = this.button('KT, FT', () => {
      this.instrumentUnits = this.instrumentUnits === 'aviation' ? 'si' : 'aviation';
      const aviation = this.instrumentUnits === 'aviation';
      write(p.panelUnits, aviation ? 'KT, FT' : 'M/S, M');
      if (this.scene) this.scene.instrumentUnits = this.instrumentUnits;
      this.scene?.cockpit?.panel?.setUnits?.(this.instrumentUnits);
    });
    p.panelUnits.title = this.text('계기 단위 전환 (항공 / SI)', 'Switch instrument units (aviation / SI)');
    look.append(p.panelGlance, p.panelUnits);
    p.pilotControls.append(look);

    const height = group('눈높이', 'Eye height', p.pilotControls);
    const heightButton = (symbol, step, ko, en) => {
      const button = this.button(symbol, () => {
        this.scene?.pilotHead?.raise(step);
        this.paintEyeHeight();
      });
      button.title = this.text(ko, en);
      button.setAttribute('aria-label', button.title);
      return button;
    };
    p.eyeDown = heightButton('↓', -1, '눈높이 낮추기', 'Lower eye height');
    p.eyeUp = heightButton('↑', 1, '눈높이 높이기', 'Raise eye height');
    p.eyeHeight = this.el('output', null, '0 cm');
    height.append(p.eyeDown, p.eyeHeight, p.eyeUp);
    p.pilotZoom = group('조종석 화각', 'Cockpit field of view', p.pilotControls);
    const zoomButton = (symbol, step, ko, en) => {
      const button = this.button(symbol, () => this.chooseFov(this.seatFov + step, 'pilot'));
      button.title = this.text(ko, en);
      button.setAttribute('aria-label', button.title);
      return button;
    };
    p.zoomIn = zoomButton('+', -GROUND_FOV_STEP, '확대', 'Zoom in');
    p.zoomOut = zoomButton('−', GROUND_FOV_STEP, '축소', 'Zoom out');
    p.pilotAngle = this.el('input');
    p.pilotAngle.type = 'range';
    p.pilotAngle.min = VDT_FOV_MIN;
    p.pilotAngle.max = VDT_FOV_MAX;
    p.pilotAngle.step = 1;
    p.pilotAngle.setAttribute('aria-label', this.text('조종석 화각 (도)', 'Cockpit field of view in degrees'));
    p.pilotAngle.oninput = () => this.chooseFov(Number(p.pilotAngle.value), 'pilot');
    p.pilotAngle.onpointerup = () => p.map.focus({preventScroll:true});
    p.pilotReadout = this.el('output');
    p.pilotZoom.append(p.zoomIn, p.pilotAngle, p.zoomOut, p.pilotReadout);
    this.paintPilotFov();

    p.chaseHeight = group('추적 높이', 'Chase height');
    p.chaseHeight.title = this.text('0°는 기체와 같은 높이, 음수는 기체 아래입니다.', '0° is level with the aircraft. Negative angles look up from below.');
    const adjust = delta => {
      const orbit = this.scene?.chaseOrbit;
      if (!orbit) return;
      const altitude = this.scene.pose?.altitude_m;
      if (delta === 0) orbit.setElevation(0, altitude);
      else orbit.raise(delta, altitude);
      this.paintChaseHeight();
    };
    p.chaseReadout = this.el('output');
    p.chaseHeight.append(this.button(this.text('낮추기', 'Lower'), () => adjust(-5)),
      this.button(this.text('수평', 'Level'), () => adjust(0)),
      this.button(this.text('높이기', 'Raise'), () => adjust(5)), p.chaseReadout);
    // The point the chase camera turns round, moved up or down off the aircraft (drone_view_angle.js PIVOT_*).
    const pivot = this.el('span', 'drs-chase-pivot');
    pivot.title = this.text('오른쪽 드래그 또는 Shift 드래그로 상하좌우 이동', 'Right drag or Shift drag moves it in any direction');
    const shift = up => {
      const orbit = this.scene?.chaseOrbit;
      if (!orbit) return;
      if (up === 0) orbit.centrePivot();
      else orbit.movePivot(0, up);
      this.paintChaseHeight();
    };
    p.pivotReadout = this.el('output');
    pivot.append(this.el('span', 'drs-camera-adjust__label', this.text('회전 중심', 'Orbit centre')),
      this.button(this.text('내리기', 'Down'), () => shift(-PIVOT_STEP)),
      this.button(this.text('기체', 'Aircraft'), () => shift(0)),
      this.button(this.text('올리기', 'Up'), () => shift(PIVOT_STEP)), p.pivotReadout);
    p.chaseHeight.append(pivot);
  }

  paintPilotFov() {
    const p = this.panel;
    p.pilotAngle.value = this.seatFov;
    p.zoomIn.disabled = this.seatFov === VDT_FOV_MIN;
    p.zoomOut.disabled = this.seatFov === VDT_FOV_MAX;
    write(p.pilotReadout, this.seatFov + '°');
  }

  paintEyeHeight() {
    const head = this.scene?.pilotHead;
    if (!head) return;
    write(this.panel.eyeHeight, (head.heightCm > 0 ? '+' : '') + head.heightCm + ' cm');
    this.panel.eyeDown.disabled = head.heightCm <= -head.limitCm;
    this.panel.eyeUp.disabled = head.heightCm >= head.limitCm;
  }

  paintChaseHeight() {
    const orbit = this.scene?.chaseOrbit;
    if (!this.panel.chaseReadout || !orbit) return;
    const angle = Math.round(Math.max(orbit.minimumElevation(this.scene.pose?.altitude_m), orbit.targetElevation));
    write(this.panel.chaseReadout, (angle > 0 ? '+' : '') + angle + '°');
    const up = Math.round(orbit.pivotHeight() * 10) / 10;
    if (this.panel.pivotReadout) write(this.panel.pivotReadout, (up > 0 ? '+' : '') + (up || 0).toFixed(1) + ' m');
  }

  // The first look into a seat whose panel lies low is wider than the angle kept (cockpit_camera.js firstLook).
  get seatFov() { return this.scene?.pilotHead?.fov || this.pilotFov; }

  chooseFov(degrees, view = 'ground', persist = true) {
    if (view === 'pilot') {
      const angle = clampPilotFov(degrees);
      if (angle === this.seatFov) return;
      if (this.scene?.pilotHead) this.scene.pilotHead.fov = 0;
      this.pilotFov = angle;
      if (persist) saveFov(this.window.localStorage, PILOT_FOV_KEY, this.pilotFov);
      if (this.scene) this.scene.pilotFov = this.pilotFov;
      this.paintPilotFov();
      return;
    }
    const angle = clampGroundFov(degrees, this.family === 'vdt');
    if (angle === this.fov) return;
    this.fov = angle;
    saveFov(this.window.localStorage, this.groundFovKey, this.fov);
    this.scene?.setGroundFov(this.fov);
    // The slider follows when the angle came from the wheel.
    if (Number(this.panel.fov.value) !== this.fov) this.panel.fov.value = this.fov;
    this.panel.fovReadout.textContent = this.fov + '°';
  }

  // Both observer views use their own saved angle. A forward wheel turn narrows the current view.
  // Left to the browser: Ctrl + wheel (its own zoom), an open dialog, a panel with something to scroll.
  wheel(event) {
    if (this.flightMenus?.current || event.ctrlKey || (this.view !== 'ground' && this.view !== 'pilot')) return;
    for (let node = event.target; node && node !== this.root; node = node.parentElement) {
      if (node.localName === 'dialog') return;
      if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(this.window.getComputedStyle(node).overflowY)) return;
    }
    event.preventDefault();
    const {degrees, rest} = wheelAngle(this.wheelRest, event.deltaY, event.deltaMode);
    this.wheelRest = rest;
    const current = this.view === 'pilot' ? this.seatFov : this.fov;
    if (degrees) this.chooseFov(current + degrees, this.view);
  }

  bindViewInput(signal) {
    // `pans`: the pointers that move the chase orbit's centre (right or middle button, or Shift with the left).
    const surface = this.panel.map, points = new Map(), pans = new Set();
    let pinchSpan = 0, pinchFov = 0;
    const release = id => {
      if (pinchSpan > 0 && this.pilotFov !== pinchFov) saveFov(this.window.localStorage, PILOT_FOV_KEY, this.pilotFov);
      points.delete(id);
      pans.delete(id);
      pinchSpan = 0;
      if (surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
    };
    this.releaseViewInput = () => {for (const id of points.keys()) release(id);};
    signal.addEventListener('abort', this.releaseViewInput, {once: true});
    for (const type of ['blur', 'pagehide']) this.window.addEventListener(type, this.releaseViewInput, {signal});
    // Capture on the field before Cesium's entity-picking handlers see a camera gesture.
    // Panels and the onboard monitor are siblings of the field and keep their own input.
    const options = {signal, capture: true};
    // A pixel of the picture's height as a share of the camera's distance.
    const panShare = () => {
      const frustum = this.scene?.map?.camera?.frustum, fovy = frustum?.fovy ?? frustum?.fov;
      return Number.isFinite(fovy) ? 2 * Math.tan(fovy / 2) / Math.max(1, surface.clientHeight) : NaN;
    };
    surface.addEventListener('contextmenu', event => {
      if (this.view === 'chase') {event.preventDefault(); event.stopPropagation();}
    }, options);
    surface.addEventListener('pointerdown', event => {
      const pan = this.view === 'chase' && (event.button === 1 || event.button === 2 || (event.button === 0 && event.shiftKey));
      if ((this.view !== 'chase' && this.view !== 'pilot') || (event.button !== 0 && !pan) || points.size >= 2) return;
      if (points.size && (event.pointerType !== 'touch' || points.values().next().value.pointerType !== 'touch')) return;
      event.preventDefault();
      event.stopPropagation();
      surface.focus({preventScroll: true});
      surface.setPointerCapture(event.pointerId);
      points.set(event.pointerId, event);
      if (pan) pans.add(event.pointerId);
      if (points.size === 2 && this.view === 'pilot') {
        const first = points.values().next().value;
        pinchSpan = Math.hypot(event.clientX - first.clientX, event.clientY - first.clientY);
        pinchFov = this.seatFov;
      }
    }, options);
    surface.addEventListener('pointermove', event => {
      const last = points.get(event.pointerId);
      if (!last) return;
      event.stopPropagation();
      if (points.size === 1) {
        const dx = event.clientX - last.clientX, dy = event.clientY - last.clientY;
        if (this.view === 'pilot') this.scene.pilotHead.drag(dx, dy, this.seatFov / PILOT_FOV_DEG);
        else if (pans.has(event.pointerId)) this.scene.chaseOrbit.pan(dx, dy, panShare());
        else this.scene.chaseOrbit.drag(dx, dy, this.scene.pose?.altitude_m);
      } else {
        const other = [...points.values()].find(point => point.pointerId !== event.pointerId);
        const before = Math.hypot(last.clientX - other.clientX, last.clientY - other.clientY);
        const after = Math.hypot(event.clientX - other.clientX, event.clientY - other.clientY);
        if (after > 1 && this.view === 'pilot') {
          if (pinchSpan <= 1) {pinchSpan = after; pinchFov = this.seatFov;}
          const halfAngle = Math.atan(Math.tan(pinchFov * Math.PI / 360) * pinchSpan / after);
          this.chooseFov(halfAngle * 360 / Math.PI, 'pilot', false);
        }
        if (after > 1 && before > 1 && this.view === 'chase') {
          this.scene.chaseOrbit.zoom(before / after);
          // Two fingers moved together move the centre, by half of one finger's travel (the midpoint's).
          this.scene.chaseOrbit.pan((event.clientX - last.clientX) / 2, (event.clientY - last.clientY) / 2, panShare());
        }
      }
      points.set(event.pointerId, event);
    }, options);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      surface.addEventListener(type, event => {
        if (!points.has(event.pointerId)) return;
        event.stopPropagation();
        release(event.pointerId);
      }, options);
    }
    surface.addEventListener('wheel', event => {
      if (this.view !== 'chase') return;
      event.stopPropagation();
      if (event.ctrlKey) return;
      event.preventDefault();
      this.scene.chaseOrbit.zoom(Math.exp(wheelPixels(event.deltaY, event.deltaMode) * .0016));
    }, {...options, passive: false});
  }

  paintSight() {
    const p = this.panel, sight = this.scene?.sight, ring = p.sightRing;
    if (!sight || this.view !== 'ground') {writeField(ring,'hidden',true); this.sightSeen = null; return;}
    // Losing the aircraft from sight in a flight is said once, as it happens; what the view opens on is not news.
    if (sight.level === 'lost' && this.sightSeen && this.sightSeen !== 'lost' && this.running) this.cue('ntf.caution');
    this.sightSeen = sight.level;
    write(p.sightLevel, this.label(SIGHT_LEVELS[sight.level], 'label'));
    writeField(p.sightLevel.dataset,'level',sight.level);
    writeField(p.sightLevel.dataset,'tone',SIGHT_TONES[sight.level] ?? 'idle');
    const v = p.sightValues;
    write(v.range, num(sight.range_m, 0) + ' m');
    write(v.elevation, num(sight.elevation_deg, 1) + '°');
    write(v.size, num(sight.arcmin, sight.arcmin < 10 ? 1 : 0) + '′');
    write(v.contrast, num(Math.abs(sight.contrast) * 100, 0) + '%');
    write(v.background, sight.background === 'sky' ? this.text('하늘', 'Sky') : this.text('지면, 건물', 'Ground'));
    write(v.sun, num(sight.sun_angle_deg, 0) + '°');
    write(p.sightVlos, sight.vlos ? this.text('유지', 'Kept') : this.text('벗어남', 'Lost'));
    writeField(p.sightVlos.dataset,'ok',String(sight.vlos));
    write(p.sightReasons, sight.reasons.map(reason => this.text(...REASONS[reason])).join(', '));
    if (!sight.screen) {writeField(ring,'hidden',true); return;}
    const size = Math.max(26, Math.min(160, sight.pixels * 2.6 + 18));
    writeField(ring,'hidden',false);
    writeField(ring.dataset,'level',sight.level);
    ring.style.width = ring.style.height = size + 'px';
    ring.style.transform = `translate(${sight.screen.x - size / 2}px, ${sight.screen.y - size / 2}px)`;
  }

  // An icon button: the help of the panels and the close of the dialogs.
  iconButton(icon, label, fn) {
    const button = this.button('', fn, 'adt-btn adt-btn--s adt-btn--quiet adt-icon-btn');
    button.append(iconNode(this.document, icon, {size: 16}) ?? (icon === 'close' ? '×' : '?'));
    button.setAttribute('aria-label', label);
    button.title = label;
    return button;
  }

  helpButton() {
    const button = this.iconButton('help', this.text('조종 도움말', 'Controls help'), () => this.openDialog(this.panel.help));
    button.setAttribute('aria-haspopup', 'dialog');
    return button;
  }

  // The flight panel: the setup before a flight, the flight while it lasts.
  buildPilot() {
    const p = this.panel;
    p.setup = this.buildSetup();
    p.flight = this.buildFlight();
    const pilot = this.el('div', 'drs-pilot');
    pilot.append(p.setup, p.flight);
    return pilot;
  }

  vdtSettings(title) {
    const group = this.el('details', 'drs-more vdt-dynamics');
    const summary = this.el('summary', null, title);
    const value = this.el('span');
    summary.append(value);
    group.append(summary);
    // In a short panel the fields appear below its fold. Reveal them without moving focus off the summary.
    group.ontoggle = () => {if (group.open) group.scrollIntoView({block:'nearest', inline:'nearest'});};
    return {group, value};
  }

  // Keep each list's last selection when pilots switch between the two.
  buildModelGroups(aircraft) {
    const p = this.panel;
    p.modelGroups = [];
    if (!this.config.models.some(item => item.aam_practice || item.electric_design)) return;
    const groups = this.el('div', 'adt-seg drs-seg-fill drs-model-groups');
    groups.setAttribute('role', 'group');
    groups.setAttribute('aria-label', this.text('기체 종류', 'Aircraft type'));
    // The names and the order of the shelf before the flight (flight_choices.js).
    for (const [key, label] of [['lab', this.text('내 설계', 'My designs')], ['aam', 'AAM'], ['drone', this.text('드론', 'Drones')]]) {
      const items = [...p.models.values()].filter(button => button.dataset.group === key);
      if (!items.length) continue;
      const button = this.button(label + ' ' + items.length, () => {
        if (button.disabled || button.getAttribute('aria-pressed') === 'true') return;
        const pick = p.models.get(button.dataset.last) ?? items[0];
        this.selectModel(pick.dataset.model, pick.dataset.exterior);
      }, null);
      button.dataset.group = key;
      groups.append(button);
      p.modelGroups.push(button);
    }
    aircraft.append(groups);
  }

  buildSetup() {
    const p = this.panel;
    const setup = this.el('section', 'drs-setup');
    setup.setAttribute('aria-label', this.text('비행 준비', 'Flight setup'));
    p.models = new Map();
    const single = this.config.models.length === 1 ? this.config.models[0] : null;
    const appearances = single?.exteriors?.length > 1;
    const modelLabel = appearances ? this.label(single) + this.text(' 외형 선택', ' appearance') : this.text('기체', 'Aircraft');
    const models = this.el('div', appearances ? 'drs-models drs-exteriors' : 'drs-models');
    models.setAttribute('role', 'group');
    models.setAttribute('aria-label', modelLabel);
    const mass = item => this.el('span', 'drs-model-mass',
      (item.aam_practice || appearances ? item.mass_kg.toLocaleString(this.language)
        : num(item.mass_kg, item.mass_kg < 1 ? 2 : 1)) + ' kg');
    // One row for each aircraft, and for each exterior of an aircraft that has more than one (the same flight).
    const listed = [...this.config.models].sort((a, b) => aamPlace(a.id) - aamPlace(b.id));
    listed.flatMap(item => (item.exteriors ?? [null]).map(look => [item, look])).forEach(([base, look]) => {
      const item = look ? {...base, ...look} : base, key = this.modelKey(base.id, look?.exterior);
      const model = this.button('', () => this.selectModel(base.id, look?.exterior ?? null), 'drs-model');
      model.dataset.model = base.id;
      model.dataset.group = base.electric_design ? 'lab' : base.aam_practice ? 'aam' : 'drone';
      if (look) model.dataset.exterior = look.exterior;
      model.title = appearances ? this.label(item) + ': ' + this.label(item, 'purpose') : this.label(item, 'purpose');
      const art = this.el('img');
      if (item.aam_practice) art.loading = 'lazy';
      art.src = item.preview_url; art.alt = '';
      const name = appearances && look.exterior === 'wheels' ? this.text('바퀴형', 'Wheels')
        : appearances && look.exterior === 'skid' ? this.text('스키드형', 'Skids') : this.label(item);
      model.append(art, this.el('strong', null, name));
      if (!appearances) {
        p.mass = mass(item);
        model.append(p.mass);
      }
      models.append(model);
      p.models.set(key, model);
    });
    const select = this.el('label', 'drs-row');
    p.scenarioSelect = this.el('select', 'adt-select adt-select--s');
    p.scenarioSelect.id = this.controlId('scenario');
    for (const item of this.config.scenarios) {
      const option = this.el('option', null, this.label(item));
      option.value = item.id;
      p.scenarioSelect.append(option);
    }
    p.scenarioSelect.onchange = () => {
      // A list is no button: its choice is heard from here.
      this.cue('ui.tab');
      this.scenarioId = p.scenarioSelect.value;
      this.updateSetup();
      this.scene?.setScenario(this.scenario);
    };
    select.append(this.el('span', null, this.text('비행 임무', 'Mission')), p.scenarioSelect);
    // With one mission there is nothing to choose.
    select.hidden = this.config.scenarios.length < 2;
    p.launch = this.el('div', 'drs-row drs-launch');
    const launchLabel = this.text('이륙 방식', 'Takeoff type');
    const options = this.el('div', 'adt-seg');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', launchLabel);
    p.launchButtons = LAUNCH_TYPES.map(([family, ko, en]) => {
      const option = this.button(this.text(ko, en), () => {
        if (family !== this.family) void this.switchLaunch?.(family);
      }, null);
      option.dataset.launchFamily = family;
      option.setAttribute('aria-pressed', String(family === this.family));
      options.append(option);
      return option;
    });
    p.launch.append(this.el('span', null, launchLabel), options);
    const aircraft = this.el('div', 'drs-group');
    this.buildModelGroups(aircraft);
    if (appearances) {
      const heading = this.el('div', 'drs-row drs-exterior-label');
      p.mass = mass(single);
      heading.append(this.el('h3', 'drs-section-title', modelLabel), p.mass);
      aircraft.append(heading);
    } else if (!p.modelGroups.length) aircraft.append(this.el('h3', 'drs-section-title', modelLabel));
    aircraft.append(models);
    const dynamics = this.instruments ? this.vdtSettings(this.text('고급 설정', 'Advanced')) : null;
    if (this.prepared) {
      if (this.prepared.setups?.length > 1) aircraft.append(this.buildSetupChoice());
      p.aeroData = this.el('div', 'drs-row');
      p.aeroName = this.el('strong');
      p.aeroData.append(this.el('span', null, 'AeroDB'), p.aeroName);
      (dynamics?.group ?? aircraft).append(p.aeroData);
      this.paintReceipt();
    }
    p.weather = this.buildWind();
    p.connect = this.button(this.text('비행 시작', 'Start flight'), () => this.connect(), 'adt-btn adt-btn--primary');
    p.connect.id = this.controlId('start');
    // The choices scroll when the window is short; 비행 시작 stays in view.
    const body = this.el('div', 'drs-side-body');
    body.append(p.launch, aircraft, select);
    if (this.family==='multirotor') {
      p.practiceGate = this.el('div');
      body.append(p.practiceGate);
    } else if (this.manualGate) body.append(gateSetup(this,this.manualGate));
    if (this.instruments) {
      p.aeroField = this.el('label', 'drs-row');
      p.aero = this.el('select', 'adt-select adt-select--s');
      for (const [id,ko,en] of [['flight_trim','추정 트림 보정','Estimated flight trim'],
                                ['source','원본 모멘트표','Source moment table']]) {
        const option = this.el('option', null, this.text(ko,en)); option.value = id; p.aero.append(option);
      }
      p.aero.onchange = () => {this.aeroSetup = p.aero.value;};
      p.aeroField.append(this.el('span', null, this.text('KP-2A 공력','KP-2A aerodynamics')), p.aero);
      const driveField = this.el('label', 'drs-row');
      p.drive = this.el('select', 'adt-select adt-select--s');
      for (const id of ['python', 'kfds', 'vdt_dynamic']) {
        if (id === 'vdt_dynamic' && !this.config.vdt_dynamic_available) continue;
        const opt = this.el('option', null, vdtSolver(id));
        opt.value = id;
        if (id === 'kfds' && !this.config.kfds_available) {
          opt.disabled = true;
          opt.textContent += this.text(' (설치 필요)', ' (installation required)');
        }
        p.drive.append(opt);
        if (id === this.powertrain) dynamics.value.textContent = opt.textContent;
      }
      p.drive.value = this.powertrain;
      p.solverInfo = this.el('small', 'drs-pilot-hint');
      p.drive.onchange = () => {
        this.powertrain = p.drive.value;
        dynamics.value.textContent = vdtSolver(this.powertrain);
        this.paintSolver();
      };
      driveField.append(this.el('span', null, this.text('계산 방식', 'Solver')), p.drive);
      dynamics.group.append(driveField, p.aeroField, p.solverInfo);
    }
    if (!this.conventional) body.append(this.modeGroup());
    body.append(p.weather);
    if (dynamics) body.append(dynamics.group);
    const foot = this.el('div', 'drs-side-foot');
    if(this.manualVdt){
      const list=this.el('dl','drs-readiness');
      p.checks=[['입력','Input'],['이륙장과 기체','Takeoff area and aircraft'],['비행 서버','Flight server'],['비행 데이터','Flight data']].map(pair=>{
        const item=this.el('div'),value=this.el('dd');
        item.append(this.el('dt',null,this.text(...pair)),value);list.append(item);return value;
      });
      dynamics.group.append(this.el('h4', 'drs-section-title', this.text('연결 상태', 'Connection status')), list);
    }
    p.setupGuide = this.el('small', 'drs-pilot-hint');
    p.connectionError = this.el('p', 'drs-connection-error');
    p.connectionError.hidden = true;
    p.connectionError.setAttribute('role', 'alert');
    foot.append(p.setupGuide, p.connectionError);
    if (this.test) foot.append(p.connect);
    else {
      p.touchToggle = this.button(this.text('터치 스틱', 'Touch sticks'), () => this.toggleTouch(), 'adt-btn drs-touch-toggle');
      const launch = this.el('div', 'drs-touch-launch');
      launch.append(p.touchToggle,p.connect);
      foot.append(launch);
    }
    setup.append(body, foot);
    return setup;
  }

  modeLabel(id) {
    const names = {cinema:['부드럽게','Soft'], normal:['보통','Normal'], sport:['민감하게','Quick']};
    return names[id] ? this.text(...names[id]) : this.label(this.config.modes[id]);
  }

  modeGroup() {
    const group = this.el('div', 'drs-row');
    group.append(this.el('span', null, this.text('조종 감도', 'Response')));
    const options = this.el('div', 'adt-seg');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', this.text('조종 감도', 'Response'));
    for (const id of Object.keys(this.config.modes)) {
      const button = this.button(this.modeLabel(id), () => {
        if (this.running) this.action('mode', id);
        else {this.mode = id; this.updateSetup();}
      }, null);
      button.dataset.flightMode = id;
      options.append(button);
    }
    group.append(options);
    return group;
  }

  paintInputMode() {
    this.root.dataset.touch = String(this.touchMode);
    if (this.root.dataset.flight === 'active') this.paintCredits();
    for (const button of [this.panel.touchMenu, this.panel.touchToggle]) {
      button?.setAttribute('aria-pressed', String(this.touchMode));
    }
  }

  toggleTouch() {
    if (this.test) return;
    this.releaseKeys();
    this.touchMode = !this.touchMode;
    this.paintInputMode();
    this.paintReadiness();
    if (this.root.dataset.flight === 'active') {
      this.panels.set('flight', !this.touchMode, {save:false});
      this.syncTouch();
    } else this.updateSetup();
  }

  buildTouch() {
    const p = this.panel;
    this.sticks = new TouchSticks({document:this.document, target:this.window,
      label:this.text('터치 조종', 'Touch controls'),
      canMove:()=>this.canPilot && this.touchMode && !this.flightMenus.current && !this.document.hidden,
      onChange:value=>this.keyboard.setSticks(value)});
    p.touchBar = this.el('div', 'drs-touch-actions');
    p.touchState = this.el('span','drs-touch-state');
    // Keep the actual controls authoritative, including runway restrictions,
    // the landing interlock, and the switch back from automatic flight.
    const action = (button,primary=false) => {
      const proxy = this.button('',()=>{
        if (this.running && !button.disabled && !button.hidden) button.click();
      },'adt-btn'+(primary ? ' adt-btn--primary' : ''));
      // Only the touch press is trusted. Keep the owner's cue, including
      // silence for actions that already sound in their keyboard handler.
      if (button.dataset.sound) proxy.dataset.sound = button.dataset.sound;
      return proxy;
    };
    p.touchTakeoff = action(p.takeoff,true);
    p.touchReturn = action(p.return);
    p.touchCruise = action(p.cruise);
    p.touchPause = action(p.pause);
    if (p.gate) {
      p.touchGround = action(p.gate.main,true);
      p.touchSecondary = action(p.gate.second);
      p.touchBar.append(p.touchGround,p.touchSecondary);
    }
    p.touchBar.append(p.touchTakeoff,p.touchReturn,p.touchCruise,p.touchPause);
    p.touchFlight = this.el('div','drs-touch-flight');
    p.touchFlight.append(this.sticks.root,p.touchState,p.touchBar);
    p.stage.append(p.touchFlight);
  }

  syncTouch() {
    const p = this.panel;
    const shown = Boolean(this.touchMode && this.running && !this.flightPanel?.open &&
      !this.cameraPanel?.open && !this.sightPanel?.open);
    if (!shown && !this.sticks) return;
    if (!this.sticks) this.buildTouch();
    if (p.touchFlight.hidden === shown) p.touchFlight.hidden = !shown;
    writeField(this.root.dataset, 'sticks', String(shown));
    this.sticks.enable(shown && this.canPilot);
    if (!shown) return;
    const guide = this.pilotGuide;
    if (this.stickGuide !== guide) {
      this.stickGuide = guide;
      const labels = PILOT_GUIDES[guide].map(hand => hand.map(pair=>this.text(...pair)));
      labels[0].push(guide==='taxi' ? this.text('전후진과 조향','Drive / steer') : guide==='hover' ? this.text('고도와 회전','Lift and yaw') : this.text('출력과 회전','Power and yaw'));
      labels[1].push(guide==='taxi' ? this.text('전후진과 조향','Drive / steer') : guide==='hover' ? this.text('전후와 좌우','Move') : guide==='runway'
        ? this.text('피치와 조향','Pitch and steer') : this.text('피치와 롤','Pitch and roll'));
      this.sticks.describe(...labels);
      this.sticks.mark(...PILOT_MARKS[guide]);
    }
  }

  paintTouch(state) {
    const p = this.panel;
    if (!this.sticks || p.touchFlight.hidden) return;
    const copy = (node,owner,text,hidden=false) => {
      if (node.hidden !== hidden) node.hidden = hidden;
      if (node.disabled !== owner.disabled) node.disabled = owner.disabled;
      write(node,text);
    };
    write(p.touchState, p.phase.textContent + '  ' + elapsed(state.time_s));
    if (p.touchGround) {
      writeField(p.touchFlight.dataset,'ground',String(!p.gate.root.hidden && !state.ground_service?.drive));
      for (const [node,owner] of [[p.touchGround,p.gate.main],[p.touchSecondary,p.gate.second]]) {
        copy(node,owner,owner.textContent,p.gate.root.hidden || owner.hidden);
      }
      if (!p.gate.root.hidden && !state.paused) {
        const g = state.ground_service;
        const left = Math.ceil(Math.max(0,g.duration_s - (state.time_s - g.start_s)));
        const status = g.duration_s ? left+' s' : g.stage==='departure' || g.stage==='arrival' ? g.fato :
          ['charged','charging','service'].includes(g.stage) ? p.gate.load.textContent : g.gate;
        write(p.touchState,g.drive ? p.gate.detail.textContent : p.phase.textContent + ', ' + status);
      }
    }
    const assist = this.conventional && state.phase !== 'collision';
    const takeoff = !assist ? p.takeoff.textContent : state.departure_assist
      ? this.text('보조 해제','Cancel assist') : this.text('이륙 보조','Takeoff assist');
    copy(p.touchTakeoff,p.takeoff,takeoff,p.takeoff.hidden);
    const resume = this.automaticTest || RETURN_PHASES.has(state.phase);
    copy(p.touchReturn,p.return,resume ? this.text('수동','Manual') : this.text('복귀','Home'),
      this.conventional || state.grounded || state.phase==='collision');
    const cruise = this.pendingCruise ?? state.cruise_requested;
    copy(p.touchCruise,p.cruise,cruise ? this.text('수직','Hover') : this.text('순항','Cruise'),
      p.vtolControls.hidden || state.phase!=='flying' || this.automaticTest);
    copy(p.touchPause,p.pause,state.paused ? this.text('재개','Resume') : this.text('일시정지','Pause'));
  }

  get canPilot() {
    if (!this.running || this.state.paused || this.state.phase === 'collision') return false;
    if (this.conventional) return true;
    if (this.automaticTest) return false;
    if (this.driving) return true;
    return this.state.phase === 'flying' || (this.family === 'vdt' && canResumeVdtLanding(this.state));
  }

  get automaticTest() {
    const stage = this.state?.mission?.test_phase;
    return this.family === 'vdt' && Boolean(stage) && !['idle','manual','complete','failed'].includes(stage);
  }

  get driving() {
    return Boolean(this.manualGate) && this.state?.phase==='ready' && Boolean(this.state.ground_service?.drive);
  }

  get pilotGuide() {
    if (this.driving) return 'taxi';
    if (this.conventional) return this.state?.grounded === false ? 'fixed' : 'runway';
    if (!(this.pendingCruise ?? this.state?.cruise_requested)) return 'hover';
    if (this.family !== 'vdt') return 'cruise';
    const control = this.state?.vdt?.control;
    // Static assets can update while a flight is still on the previous controller.
    return control && !Object.hasOwn(control, 'sideslip_ref_deg') ? 'cruise' : 'vdtCruise';
  }

  pilotShortcuts(code) {
    return this.keyboard.axes.yaw.find(([primary]) => primary === code) ?? [code];
  }

  buildPilotPad() {
    const p = this.panel;
    const pad = this.el('fieldset', 'drs-pilot-pad');
    pad.disabled = true;
    // Holding a stick is flying, not a press of the interface.
    pad.dataset.sound = 'none';
    const legend = this.el('legend', 'drs-section-title');
    p.pilotRegime = this.el('span');
    legend.append(p.pilotRegime, this.el('small', null, this.text('길게 눌러 조종', 'Hold a key or button')));
    pad.append(legend);
    p.pilotButtons = new Map();
    p.handLabels = [];
    for (const [hand, codes] of PILOT_HANDS.entries()) {
      const row = this.el('div', 'drs-pilot-hand');
      const name = hand === 0 ? this.text('왼손: 출력과 회전', 'Left hand: power and yaw') : this.text('오른손: 이동과 자세', 'Right hand: pitch and roll');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', name);
      const label=this.el('span','drs-hand-name',name);
      p.handLabels.push({row,label,name});
      row.append(label);
      for (const code of codes) {
        const shortcuts = this.pilotShortcuts(code);
        const button = this.el('button', 'adt-btn adt-btn--s drs-pilot-key');
        button.type = 'button';
        button.dataset.pilotKey = code;
        button.setAttribute('aria-keyshortcuts', shortcuts.map(k => ARROWS[k] ? k : keyCap(k)).join(' '));
        button.setAttribute('aria-pressed', 'false');
        button.append(this.el('kbd', shortcuts.length > 1 ? 'drs-alternate-keys' : null, shortcuts.map(keyCap).join('/')), this.el('span'));
        button.onpointerdown = event => {
          if (event.button !== 0 || !this.canPilot) return;
          event.preventDefault();
          button.setPointerCapture(event.pointerId);
          this.keyboard.press(code, event.pointerId);
        };
        button.onpointerup = button.onpointercancel = button.onlostpointercapture =
          event => this.keyboard.release(code, event.pointerId);
        // Native Space/Enter activation follows the same press/hold/release path as a pointer.
        button.onkeydown = button.onkeyup = event => {
          if (event.code !== 'Space' && event.code !== 'Enter') return;
          event.preventDefault();
          if (event.type === 'keyup') this.keyboard.release(code, event.code);
          else if (!event.repeat && this.canPilot) this.keyboard.press(code, event.code);
        };
        button.onblur = () => {
          this.keyboard.release(code, 'Space');
          this.keyboard.release(code, 'Enter');
        };
        button.onclick = event => {
          if (event.detail !== 0 || !this.canPilot) return;
          // Assistive activation may arrive as a click without key or pointer events.
          this.keyboard.press(code, 'click');
          this.keyboard.release(code, 'click');
        };
        p.pilotButtons.set(code, button);
        row.append(button);
      }
      pad.append(row);
    }
    p.pilotHint = this.el('small', 'drs-pilot-hint');
    pad.append(p.pilotHint);
    return pad;
  }

  paintPilotKeys() {
    if (!this.panel.pilotButtons) return;
    for (const pair of Object.values(this.keyboard.axes)) {
      for (const codes of pair) {
        const button = this.panel.pilotButtons.get(codes[0]);
        const pressed = String(codes.some(code => this.keyboard.keys.has(code)));
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
      }
    }
  }

  paintPilotGuide() {
    const p = this.panel, guide = this.pilotGuide;
    if (!p.pilotPad) return;
    if (p.pilotPad.dataset.guide !== guide) {
      p.pilotPad.dataset.guide = guide;
      const names = {taxi:['직접 지상 조종','Manual taxi'], hover:['수직 비행 조종','Multirotor controls'], cruise:['순항 조종','Cruise controls'],
        vdtCruise:['순항 조종','Cruise controls'], runway:['고정익 지상 조종','Runway controls'],
        fixed:['고정익 비행 조종','Fixed-wing controls']};
      write(p.pilotRegime, this.text(...names[guide]));
      for (const [hand, codes] of PILOT_HANDS.entries()) {
        const {row,label,name}=p.handLabels[hand];
        const title=guide==='taxi' ? this.text(hand?'방향키':'키보드',hand?'Arrow keys':'Keyboard') : name;
        write(label,title);
        row.setAttribute('aria-label',title);
        for (const [index, code] of codes.entries()) {
          const button = p.pilotButtons.get(code), word = this.text(...PILOT_GUIDES[guide][hand][index]);
          write(button.querySelector('span'), word);
          button.setAttribute('aria-label', button.querySelector('kbd').textContent + ' ' + word);
        }
      }
      p.helpAxes?.forEach((label, index) => {
        const hand = Math.floor(index / 2), start = (index % 2) * 2;
        write(label, PILOT_GUIDES[guide][hand].slice(start, start + 2).map(word => this.text(...word)).join(' / '));
      });
    }
    const disabled = !this.canPilot;
    if (p.pilotPad.disabled !== disabled) p.pilotPad.disabled = disabled;
    if (this.state) write(p.pilotHint, this.pilotHint(this.state));
  }

  pilotHint(state) {
    if (state.paused) return this.text('P로 재개 후 조종', 'Press P to resume and fly');
    if (this.driving) {
      const radius = state.ground_service.drive.dock_radius_m ?? 2;
      return this.text('↑↓ 전후진, ←→ 제자리 회전, 목표 중심 '+radius+' m 안에서 정지',
        '↑↓ drive, ←→ turn in place, stop within '+radius+' m of the center');
    }
    if (state.phase === 'collision') return this.text('다시 시작으로 비행 준비', 'Start over to prepare another flight');
    if (this.family === 'vdt' && state.phase === 'landing' && state.battery_pct <= 4) return this.text('배터리 부족, 자동 착륙 중', 'Battery low, landing automatically');
    if (this.automaticTest) return state.grounded ? this.text('자동 임무 대기 중', 'Automatic mission on standby')
      : this.text('자동 임무 중, 수동 전환으로 직접 조종', 'Automatic mission, Resume manual to take control');
    if (state.departure_assist) return this.text('활주 이륙 보조 중, 조종키로 수동 전환', 'Takeoff assist is flying, a flight key takes over');
    if (this.conventional) {
      if (!state.grounded) return this.text('A/D 기수, ←/→ 기울기, W/S를 놓으면 출력 유지',
        'A/D turn the nose, ←/→ bank, release W/S to hold power');
      if (state.departure_assist_block === 'battery') return this.text('배터리 부족, 비행 종료 후 다시 시작',
        'Battery too low for takeoff assist, end the flight and start again');
      if (state.departure_assist_block === 'short_runway') return this.text('남은 활주로 부족, 비행 종료 후 출발점에서 다시 시작',
        'Too little runway left for assist, end the flight and start again');
      if (state.departure_assist_block === 'heading') return this.text('이륙 보조는 A/D로 활주로 방향에 맞춘 뒤 사용',
        'Line up with the runway with A/D for takeoff assist');
      if (state.departure_assist_block === 'off_runway' || state.on_runway === false) return this.text(
        '이륙 보조는 활주로 안에서 사용, A/D로 방향 전환', 'Return to the runway for takeoff assist, steer with A/D');
      return this.text('A/D 또는 ←/→ 방향 전환, W/S를 놓으면 출력 유지',
        'Steer with A/D or ←/→, release W/S to hold power');
    }
    if (this.family === 'vdt' && canResumeVdtLanding(state)) return this.text('조종키나 T로 착륙 취소', 'A flight key or T resumes manual hover');
    if (RETURN_PHASES.has(state.phase)) return this.text('수동 전환 후 조종', 'Resume manual flight to use these controls');
    if (state.phase !== 'flying') return this.text('이륙 후 수동 조종', 'Manual controls after takeoff');
    if (this.pilotGuide === 'vdtCruise') {
      if (state.flight_regime && state.flight_regime !== 'cruise') return this.text('순항으로 전환 중, Q/E 회전은 로터에서 V꼬리로',
        'Converting to cruise, Q/E yaw moves from the rotors to the V-tail');
      return this.text('Q/E 기수, ←/→ 기울기, 함께 사용 가능',
        'Q/E yaw with the V-tail, ←/→ roll with the ailerons, both together');
    }
    if (this.pilotGuide === 'cruise') {
      if (this.family === 'vdt') return this.text('지금은 회전할 때 기체도 함께 기울어집니다. 서버를 다시 시작하면 따로 조종할 수 있습니다.',
        'This connection banks with yaw input. Restart the server to use independent yaw and roll.');
      if (state.climbs_over) return this.text('전방 지형과 건물 위로 상승 중', 'Climbing over the ground and roofs ahead');
      return this.text('키를 놓으면 고도와 속도 유지', 'Release the keys to hold height and speed');
    }
    return this.text('키를 놓으면 제자리 유지', 'Release the keys to brake and hover');
  }

  buildFlight() {
    const p = this.panel;
    const flight = this.el('section', 'drs-flight');
    flight.setAttribute('aria-label', this.text('비행', 'Flight'));
    // The aircraft flown and its size; the time flown is in the panel's head.
    const heading = this.el('header', 'drs-flight-model');
    p.flightName = this.el('strong');
    p.flightSub = this.el('span', 'drs-model-line');
    heading.append(p.flightName, p.flightSub);
    p.phase = this.el('strong', 'drs-phase', this.text(...PHASES.ready));
    p.phase.dataset.phase = 'ready';
    p.phase.setAttribute('role', 'status');
    p.mission = this.el('div', 'drs-mission');
    p.missionTitle = this.el('strong');
    p.missionTask = this.el('p');
    p.missionBearing = this.el('p', 'drs-mission-bearing');
    p.progress = this.el('div', 'drs-progress');
    p.progressFill = this.el('span');
    p.progress.append(p.progressFill);
    p.mission.append(p.missionTitle, p.missionTask, p.missionBearing, p.progress);
    p.takeoff = this.button(this.text('이륙', 'Take off'), () => this.takeoffOrLand(), 'adt-btn adt-btn--primary');
    p.takeoff.id = this.controlId('takeoff');
    p.takeoff.setAttribute('aria-keyshortcuts', 'Space');
    p.return = this.button(this.text('이륙점 복귀', 'Return to home'), () => this.returnOrManual(), 'adt-btn');
    p.return.dataset.sound = 'ui.tab';
    p.pause = this.button(this.text('일시정지', 'Pause'), event => {
      this.togglePause();
      if (event?.detail > 0 && this.running) p.map.focus({preventScroll:true});
    }, 'adt-btn adt-btn--s drs-pause');
    p.pause.id = this.controlId('pause');
    p.pause.setAttribute('aria-keyshortcuts', 'P');
    p.cruise = this.button(this.text('순항으로 전환', 'Switch to cruise'), () => this.toggleCruise(), 'adt-btn');
    p.cruise.id = this.controlId('cruise');
    p.cruise.setAttribute('aria-keyshortcuts', 'T');
    // What Space, P and T do is heard where the key and its button meet (takeoffOrLand, togglePause, toggleCruise),
    // so the buttons make no sound of their own.
    for (const keyed of [p.takeoff, p.pause, p.cruise]) keyed.dataset.sound = 'none';
    p.regime = this.el('span', 'drs-regime');
    p.vtolControls = this.el('div', 'drs-vtol-controls');
    p.vtolControls.hidden = true;
    p.wingLine = this.el('span', 'drs-wing-line');
    p.wingLine.hidden = true;
    p.cruise.dataset.shortcut = 'T';
    p.vtolControls.append(p.regime, p.cruise, p.wingLine);
    if (this.instruments) {
      const tilt = this.button(this.text('틸트 각도 설정', 'Tilt settings'), () => {
        this.releaseKeys(); this.instruments.open('control');
      }, 'adt-btn adt-btn--s adt-btn--quiet');
      tilt.dataset.tiltSettings = '';
      const transition = this.buildTransitionControls();
      p.vtolControls.append(tilt, this.manualVdt ? p.transitionStatus : transition);
    }
    const end = this.button(this.text('비행 종료', 'End flight'), () => this.endFlight(), 'adt-btn adt-btn--s adt-btn--quiet');
    if(this.manualVdt)end.title=this.text('연결을 끊고 지상 설정으로 돌아갑니다.','Disconnect and return to ground setup.');
    end.id = this.controlId('end');
    end.dataset.sound = 'ntf.end';
    let settings = flight;
    if (this.manualVdt) {
      heading.replaceChildren(p.flightName, p.phase);
      flight.append(heading);
      if (this.manualGate) {
        p.gate = gatePanel(this);
        flight.append(p.gate.root);
      }
      if (this.togetherLink) {
        const root = this.el('div', 'drs-row drs-together');
        p.together = {root, value: this.el('span', 'drs-together__count')};
        root.append(this.el('strong', null, this.text('동시 접속', 'Pilots online')), p.together.value);
        flight.append(root);
        this.paintTogether();
      }
      const options = this.vdtSettings(this.text('비행 설정', 'Flight settings'));
      settings = options.group;
      p.settingsSummary = options.value;
      settings.append(p.flightSub, p.transitionControls);
    } else if (this.conventional) {
      const status = this.el('div', 'drs-runway-status');
      p.runwayRemaining = this.el('span', 'drs-model-line');
      p.runwayRemaining.hidden = true;
      status.append(p.phase, p.runwayRemaining);
      flight.append(heading, status);
    } else {
      flight.append(heading, p.phase);
      if (this.family==='multirotor') {
        p.gate = gatePanel(this);
        flight.append(p.gate.root);
      }
    }
    if (this.test) {
      // The test under way: which case, and the two ways out of watching the rest.
      p.testInfo = this.el('div', 'drs-test');
      p.testCount = this.el('strong'); p.testLabel = this.el('span');
      const rest = this.button(this.text('남은 시험 데이터만 계산', 'Compute the rest for data'), () => this.test.compute(), 'adt-btn adt-btn--s');
      rest.title = this.text('화면 비행을 끝내고 남은 시험을 빠르게 계산', 'Leave the screen flights and compute what is left');
      const stop = this.button(this.text('시험 종료', 'End test'), () => this.test.finished(), 'adt-btn adt-btn--s adt-btn--quiet');
      stop.title=this.text('화면 비행을 종료하고 완료한 비행의 결과를 엽니다.','End on-screen flights and open completed results.');
      const actions = this.el('div', 'drs-2-col'); actions.append(rest, stop);
      p.testInfo.append(p.testCount, p.testLabel, actions);
      flight.append(p.testInfo);
    }
    p.takeoff.dataset.shortcut = this.text('스페이스', 'Space');
    if (this.conventional) flight.append(p.takeoff);
    else {
      const actions = p.mainActions = this.el('div', 'drs-2-col drs-main-actions');
      actions.append(p.takeoff, p.return);
      flight.append(actions, p.vtolControls);
    }
    p.pilotPad = this.buildPilotPad();
    if (this.conventional) {
      p.pilotHint.id = this.controlId('pilot-hint');
      p.takeoff.setAttribute('aria-describedby', p.pilotHint.id);
    }
    flight.append(p.pilotPad);
    if (!this.conventional) settings.append(this.modeGroup());
    {
      const row = this.el('div', 'drs-row drs-playback');
      p.playback = this.el('div', 'adt-seg');
      p.playback.id = this.family === 'vdt' ? 'vdt-playback-speed' : 'drone-playback-speed';
      p.playback.setAttribute('role','group');
      p.playback.setAttribute('aria-label',this.text('비행 배속','Flight speed'));
      p.rates = new Map();
      for (const speed of [1,2,4,8]) {
        const button = this.button(speed+'×', () => this.action('playback_speed', speed), null);
        button.dataset.playbackSpeed = String(speed);
        button.dataset.sound = 'ui.step';
        button.setAttribute('aria-pressed', String(speed === 1));
        p.rates.set(speed, button); p.playback.append(button);
      }
      p.playbackRate = this.el('output');
      row.append(this.el('span',null,this.text('비행 배속','Flight speed')),p.playback,p.playbackRate);
      row.title = this.text('4배속부터 보조 화면 갱신을 줄이고 시야 밖 지형의 미리 읽기를 쉽니다. 실제 배속은 처리 속도에 따라 달라집니다.',
        'At 4× and above, the preview updates less often and offscreen preloading pauses. Actual speed depends on processing time.');
      settings.append(row);
    }
    if (this.manualVdt) flight.append(settings);
    flight.append(p.mission);
    if(!this.test)flight.append(end);
    flight.addEventListener('click', event => {
      // A mouse/touch setting is complete after the click. Typed Space and Enter still work on a tabbed-to button.
      if (event.detail > 0 && this.running && event.target.closest('[data-playback-speed],[data-flight-mode],[aria-keyshortcuts="T"],[data-shortcut],.drs-2-col button')) {
        p.map.focus({preventScroll:true});
      }
    });
    return flight;
  }

  buildTransitionControls() {
    const p = this.panel;
    const group = p.transitionControls = this.el('div', 'drs-transition-controls');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', this.text('틸트 시나리오', 'Tilt scenarios'));
    group.hidden = true;
    p.transitionModes = new Map();
    p.transitionPending = new Map();
    for (const [direction, label] of [['forward', ['출발 틸트', 'Departure tilt']], ['reverse', ['복귀 틸트', 'Return tilt']]]) {
      const field = this.el('label', 'drs-transition-field');
      const select = this.el('select', 'adt-select');
      select.dataset.transitionDirection = direction;
      let pointerSelection = false;
      select.addEventListener('focus', () => this.releaseKeys());
      select.addEventListener('pointerdown', () => { pointerSelection = true; });
      select.addEventListener('keydown', () => { pointerSelection = false; });
      select.addEventListener('blur', () => { pointerSelection = false; });
      select.addEventListener('change', () => {
        if (!this.running) return;
        p.transitionPending.set(direction, select.value);
        this.action('transition_mode', {direction, mode: select.value});
        this.paintTransition(this.state);
        if (pointerSelection) p.map.focus({preventScroll: true});
      });
      p.transitionModes.set(direction, select);
      field.append(this.el('span', null, this.text(...label)), select);
      group.append(field);
    }
    p.transitionStatus = this.el('output', 'drs-transition-status');
    group.append(p.transitionStatus);
    return group;
  }

  configureTransition(modes) {
    const p = this.panel;
    if (!p.transitionControls) return;
    p.transitionPending.clear();
    p.transitionControls.hidden = !modes?.forward?.length || !modes?.reverse?.length;
    if (p.transitionControls.hidden) return;
    for (const [direction, select] of p.transitionModes) {
      select.replaceChildren(...modes[direction].map(mode => {
        const option = this.el('option', null, this.text(mode.name, mode.name_en));
        option.value = mode.id;
        return option;
      }));
    }
  }

  paintTransition(state) {
    const p = this.panel;
    const transition = state.vdt?.control?.transition;
    if (!p.transitionControls || p.transitionControls.hidden || !transition) return;
    for (const [direction, select] of p.transitionModes) {
      if (p.transitionPending.get(direction) === transition[direction]) p.transitionPending.delete(direction);
      if (!p.transitionPending.has(direction) && select.value !== transition[direction]) select.value = transition[direction];
    }
    let status = '';
    if (transition.active) {
      const select = p.transitionModes.get(transition.direction);
      const name = Array.from(select?.options ?? []).find(option => option.value === transition.active)?.textContent;
      const stage = TRANSITION_STAGES[transition.stage];
      status = [name, stage && this.text(...stage)].filter(Boolean).join(' / ');
      if (transition.active !== transition[transition.direction]) status += this.text(' (새 선택은 다음 전환에 적용)', ' (new choice on next transition)');
    }
    if (p.transitionPending.size) status = this.text('시나리오 적용 중', 'Applying scenario');
    write(p.transitionStatus, status);
  }

  // The onboard camera panel: the monitor (the camera's picture at 16:9) over its controls. In the onboard view the
  // picture is the scene itself (placePicture) and the panel keeps the controls.
  buildCamera() {
    const p = this.panel;
    const wrap = this.el('div', 'drs-feed');
    p.monitor = this.el('div', 'drs-monitor');
    p.viewport = this.el('div', 'drs-camera-viewport');
    p.feed = this.el('div', 'drs-camera');
    p.recMark = this.el('div', 'drs-record-mark', this.text('녹화 중', 'REC'));
    p.recMark.hidden = true;
    p.viewport.append(p.feed, this.el('div', 'drs-reticle'), p.recMark);
    p.monitor.append(p.viewport);
    const actions = this.el('div', 'drs-camera-actions');
    const gimbal = this.el('label', 'drs-gimbal');
    const caption = this.el('span', null, this.text('상하 각도', 'Tilt'));
    p.pitch = this.el('input');
    p.pitch.type = 'range'; p.pitch.min = this.conventional ? -30 : -90; p.pitch.max = 20;
    p.pitch.value = this.conventional ? 0 : -12;
    p.pitch.id = this.controlId('gimbal');
    p.pitch.setAttribute('aria-label', this.text('카메라 상하 각도', 'Camera tilt'));
    p.pitch.title = this.text('0°는 수평, 음수는 아래, 양수는 위를 향합니다.', '0° is level. Negative angles look down and positive angles look up.');
    p.gimbalReadout = this.el('output');
    this.paintCameraAngle(p.pitch.value);
    p.pitch.oninput = () => {
      this.paintCameraAngle(p.pitch.value);
      if (this.running) this.action('gimbal', Number(p.pitch.value));
      else this.previewPitch = Number(p.pitch.value);
    };
    gimbal.append(caption, p.pitch, p.gimbalReadout);
    p.photo = this.button(this.text('사진', 'Photo'), () => void this.takePhoto(), 'adt-btn adt-btn--s');
    p.photo.id = this.controlId('photo'); p.photo.title = this.text('사진 촬영 (C)', 'Take photo (C)');
    p.video = this.button(this.text('녹화', 'Record'), () => this.toggleRecording(), 'adt-btn adt-btn--s drs-record');
    p.video.id = this.controlId('video'); p.video.title = this.text('녹화 전환 (V)', 'Toggle recording (V)');
    actions.append(gimbal, p.photo, p.video);
    wrap.append(p.monitor, actions);
    return wrap;
  }

  paintCameraAngle(angle) {
    const p = this.panel, value = angle + '°';
    if (p.gimbalReadout.textContent === value) return;
    p.gimbalReadout.textContent = value;
    p.pitch.setAttribute('aria-valuetext', value);
  }

  buildMetrics() {
    const strip = this.el('div', 'drs-metrics drs-glass');
    const details = this.panel.detailMetrics = this.el('div', 'drs-detail-metrics');
    this.flightMenus.data.body.prepend(details);
    const speed = this.conventional ? 'airspeed' : 'speed';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', this.text('비행 계기', 'Flight readouts'));
    this.panel.values = {};
    const metrics = this.conventional ? [
      ['altitude', '지상고', 'Height AGL', 'm'],
      ['airspeed', '대기속도', 'Airspeed', 'm/s'],
      ['speed', '지상 속도', 'Ground speed', 'm/s'],
      ['throttle', '출력 설정', 'Throttle', '%'],
      ['heading', '기수 방향', 'Heading', '°'],
      ['battery', '배터리', 'Battery', '%'],
    ] : [
      ['altitude', '지상고', 'Height AGL', 'm'],
      ['speed', '지상 속도', 'Ground speed', 'm/s'],
      ['heading', '기수 방향', 'Heading', '°'],
      ['distance', '이륙점 거리', 'Home distance', 'm'],
      ['battery', '배터리', 'Battery', '%'],
    ];
    for (const [id, ko, en, unit] of metrics) {
      const metric = this.el('div', 'drs-metric');
      const reading = this.el('div');
      const value = this.el('strong', null, '0.0');
      value.dataset.metric = id;
      reading.append(value, this.el('small', null, unit));
      const label = this.el('span', null, this.text(ko, en));
      if (id === 'altitude') this.panel.altitudeLabel = label;
      if (id === 'battery') this.panel.batteryLabel = label;
      metric.append(label, reading);
      this.panel.values[id] = value;
      const primary = id === 'altitude' || id === speed || id === 'battery';
      (primary ? strip : details).append(metric);
    }
    return strip;
  }

  buildMinimap() {
    const map = this.el('div', 'drs-minimap drs-glass');
    this.panel.minimap = this.el('canvas');
    this.panel.minimap.width = 172;
    this.panel.minimap.height = 172;
    this.panel.minimap.setAttribute('aria-label', this.text('이륙점과 기체 위치', 'Aircraft and home positions'));
    map.append(this.panel.minimap);
    return map;
  }

  dialog(title, wide = false) {
    const dialog = this.el('dialog', wide ? 'drs-dialog drs-dialog--wide' : 'drs-dialog');
    dialog.setAttribute('aria-label', title);
    dialog.addEventListener('cancel', event => {event.preventDefault(); dialog.close();});
    // The scene is not darkened behind it (drone_studio.css .drs-dialog): a click outside it closes it, as the weather's.
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
    const header = this.el('header', 'drs-side-heading');
    header.append(this.el('h2', null, title), this.iconButton('close', this.text('닫기', 'Close'), () => dialog.close()));
    dialog.append(header);
    return dialog;
  }

  openDialog(dialog) {
    this.releaseKeys();
    dialog.showModal();
    // The window itself takes focus, not its close button (whose ring stood out as the window opened); Tab goes on.
    dialog.tabIndex = -1;
    dialog.focus?.({preventScroll: true});
  }

  buildSensors() {
    const p = this.panel;
    const dialog = this.dialog(this.text('기체 센서', 'Onboard sensors'));
    const list = this.el('div', 'drs-sensors');
    p.sensorValues = {};
    // A sensor by its Korean name; IMU and GNSS are the acronyms everyone reads.
    const sensors = [
      ['imu', 'IMU', '가속도, 각속도', 'Acceleration, angular rate'],
      ['gps', 'GNSS', '위도, 경도, 고도', 'Latitude, longitude, altitude'],
      ['barometer', ['기압계', 'BARO'], '기압, 표준대기 고도', 'Pressure, standard altitude'],
      ['magnetometer', ['자력계', 'MAG'], '기체축 자속, 방위', 'Body-frame field, heading'],
      ['rangefinder', ['거리계', 'RANGE'], '하향 지면 거리', 'Downward ground range'],
      ['rotor', ['모터', 'MOTOR'], '프로펠러별 회전수', 'Individual propeller speeds'],
    ];
    if (this.conventional) sensors.push(
      ['surfaces', ['조종면', 'Surfaces'], '보조익 / 승강타 / 방향타', 'Aileron / elevator / rudder'],
      ['forces', ['하중', 'Forces'], '추력 / 지면 수직항력', 'Thrust / wheel normal load'],
      ['wheels', ['타이어', 'Tires'], '마찰력 / 접지 한계', 'Friction / grip limit'],
    );
    for (const [id, name, ko, en] of sensors) {
      const row = this.el('section', 'drs-sensor');
      const label = this.el('div');
      label.append(this.el('strong', null, Array.isArray(name) ? this.text(...name) : name), this.el('small', null, this.text(ko, en)));
      const value = this.el('output', null, '—');
      value.dataset.sensor = id;
      p.sensorValues[id] = value;
      row.append(label, value);
      list.append(row);
    }
    dialog.append(list);
    return dialog;
  }

  // Help also follows the active flight controls when the aircraft converts.
  buildHelp() {
    const p = this.panel;
    const dialog = this.dialog(this.text('조종 도움말', 'Controls help'));
    p.helpMission = this.el('section', 'drs-help-mission');
    p.helpMission.setAttribute('aria-label', this.text('비행 임무', 'Mission'));
    p.helpMissionName = this.el('strong');
    p.helpMissionText = this.el('p');
    p.helpMission.append(p.helpMissionName, p.helpMissionText);
    const grid = this.el('div', 'drs-help');
    const add = (keys, description) => {
      const row = this.el('div'), label = this.el('span', null, description);
      const cap = this.el('kbd', null, KEY_WORDS[keys] ? this.text(...KEY_WORDS[keys]) : keys);
      row.append(cap, label);
      grid.append(row);
      return {row, label, keys: cap};
    };
    p.helpAxes = [];
    for (const [hand, codes] of PILOT_HANDS.entries()) {
      for (const start of [0, 2]) {
        const keys = codes.slice(start, start + 2).map(code => this.pilotShortcuts(code).map(keyCap).join('/')).join(' ');
        const words = PILOT_GUIDES[this.pilotGuide][hand].slice(start, start + 2).map(word => this.text(...word));
        p.helpAxes.push(add(keys, words.join(' / ')).label);
      }
    }
    const actions = this.conventional ? RUNWAY_KEYS : [['Space', '이륙 / 자동 착륙', 'Take off / auto land']];
    for (const [keys, ko, en] of [...actions, ...OTHER_KEYS]) add(keys, this.text(ko, en));
    p.helpViews = add('1 2 3 4 5', '');
    p.helpNose = add('Home', this.text('기수 정면', 'Look ahead')).row;
    p.helpSeat = add('Esc', this.text('조종석 나가기', 'Leave the cockpit')).row;
    p.helpCruise = add('T', this.text('순항으로 전환, 수직 비행으로 전환', 'Change to cruise, to vertical flight')).row;
    const notes = this.el('dl', 'drs-help-notes');
    for (const [ko, en, koText, enText] of [
      ['터치 스틱','Touch sticks','설정에서 터치 스틱을 켜면 비행 중 화면 아래에 나타납니다. 두 스틱을 동시에 움직일 수 있습니다. 조종 패널을 닫으면 다시 보입니다.',
        'Enable Touch sticks in Settings. Move both sticks together during flight. Close the flight panel to show them again.'],
      ['경량 화질', 'Low quality', '터치 기기에서는 경량을 선택하면 실시간 3D 화면의 해상도와 지형과 건물의 세부 수준을 낮춥니다. 계기와 촬영 해상도, 비행 계산은 유지합니다.',
        'On touch devices, Low reduces live 3D resolution and terrain and building detail. Instruments, capture resolution and flight calculations stay unchanged.'],
      ['두 손 조종', 'Two-hand controls', '왼손 WASD로 출력과 기수 방향을 조절합니다. 오른손 방향키는 조종간처럼 ↑로 밀고 ↓로 당깁니다.',
        'Use WASD for power and yaw. Use the arrow keys like the other stick: push ↑ or pull ↓.'],
      ['보조 키', 'Alternate keys', 'Q/E는 A/D와 같은 기수 회전입니다. Z/X는 수직 비행과 순항에서 상승과 하강, 활주 고정익에서는 기수 들기와 내리기입니다.',
        'Q/E yaw like A/D. Z/X climb and descend in vertical flight and in cruise, and pitch a runway aircraft up and down.'],
      ...(this.conventional ? [
        ['접근과 착륙', 'Approach and landing', 'S로 출력을 줄이고 ↑/↓로 접근 각도를 조절합니다. W/S를 놓으면 출력을 유지합니다.',
          'Reduce power with S and set the approach pitch with ↑/↓. Release W/S to hold throttle.'],
      ] : this.family === 'vdt' ? [
        ['고정익 순항', 'Wingborne cruise', 'Q/E로 기수를 돌리고 ←/→로 기체를 기울입니다. W/S로 속도를 바꿉니다. ↑는 하강, ↓는 상승입니다.',
          'Q/E turn the nose. ←/→ bank the aircraft. W/S change speed. Push ↑ to descend or pull ↓ to climb.'],
        ['보조 카메라', 'Camera preview', '주 화면이 느려지면 보조 영상의 갱신을 잠시 늦춥니다. 기체 카메라 시점은 매 화면 갱신마다 그립니다.',
          'The preview refreshes less often under load. The onboard view draws on every display refresh.'],
        ['육안 시점', 'Ground view', '화면 부하가 높으면 시야 밖 지형과 건물의 미리 읽기를 쉬었다가 여유가 생기면 이어갑니다.',
          'Offscreen terrain and building preloading pauses under load and resumes when frame time allows.'],
      ] : []),
    ]) notes.append(this.el('dt', null, this.text(ko, en)), this.el('dd', null, this.text(koText, enText)));
    if (this.family === 'vdt') {
      notes.append(this.el('dt', null, this.text('전방 틸트', 'Nacelle tilt')),
        this.el('dd', null, this.text('T를 누르면 수직 비행과 순항 사이를 전환합니다. 틸트는 로터를 기울인 각도입니다. 위를 향하면 0°, 앞을 향하면 90°입니다.',
          'Press T to switch between hover and cruise. Rotor tilt is 0° when pointing up and 90° when pointing forward.')));
    }
    dialog.append(p.helpMission, grid, notes);
    return dialog;
  }

  // 자유 시점 or 진행 방향 고정 for the chase view; choosing one shows the chase view.
  chooseChaseStyle(style) {
    this.chaseStyle = style === 'free' ? 'free' : 'heading';
    saveChaseWay(this.storage, this.chaseStyle);
    if (this.scene) {
      this.scene.chaseStyle = this.chaseStyle;
      this.scene.chaseOrbit?.setStyle?.(this.chaseStyle);
    }
    this.paintChaseStyle();
    if (this.view !== 'chase') this.chooseView('chase');
  }

  paintChaseStyle() {
    for (const [style, button] of this.panel.chaseStyles ?? []) button.setAttribute('aria-pressed', String(style === this.chaseStyle));
  }

  // Flying by hand begins in the seat where there is one, else behind the aircraft. The seat is taken as soon as its
  // cabin has come (a slow line): until then the flight is seen from behind.
  showFirstView() {
    const first = firstView({seat: this.seat, automatic: Boolean(this.test)});
    this.seatAwaited = first === 'pilot' && !this.scene?.hasCabin;
    this.chooseView(this.seatAwaited ? 'chase' : first, {await: this.seatAwaited});
  }

  cabinReady() {
    if (!this.seatAwaited || !this.running) return;
    this.chooseView('pilot');
  }

  chooseView(id, {await: awaited = false} = {}) {
    if (!this.views.has(id)) return;
    this.seatAwaited = awaited;
    if (this.view !== id) {
      this.releaseViewInput?.(); this.wheelRest = 0;
      // A view is a tab; the pilot's seat is a way in and a way out.
      const seat = id === 'pilot' ? {} : this.view === 'pilot' ? {variant: 'out'} : null;
      this.cue(seat ? 'trn.seat' : 'ui.tab', seat ?? {});
    }
    if (this.view !== id && this.scene && !this.scene.reducedMotion && (this.view === 'fpv' || id === 'fpv')) {
      this.panel.viewFade.getAnimations().forEach(animation => animation.cancel());
      this.panel.viewFade.animate([{opacity: .67}, {opacity: 0}], {duration: 490, easing: 'ease-out'});
    }
    this.view = id;
    this.root.dataset.view = id;
    if (this.panel.pilotControls) {
      this.panel.pilotControls.hidden = id !== 'pilot';
      this.panel.chaseHeight.hidden = id !== 'chase';
      if (id === 'chase') this.paintChaseHeight();
      if (id === 'pilot') this.paintEyeHeight();
    }
    for (const [name, button] of this.panel.views) button.setAttribute('aria-pressed', String(name === id));
    const menu = this.flightMenus?.view;
    if (menu) {
      const label = this.panel.views.get(id)?.textContent ?? '';
      write(menu.value, label);
      menu.button.title = menu.label + ': ' + label;
      menu.button.setAttribute('aria-label', menu.button.title);
      this.flightMenus.position();
    }
    this.paintFlightDisplays();
    this.placePicture();
    this.paintPanels();
    this.scene?.setView(id, this.window.performance.now());
    this.paintBuildingStatus();
    this.paintCredits();
  }

  // In the onboard view the camera's picture is the scene; in the others it is the monitor in its panel. With the panel
  // closed it waits unseen at the size of the scene, where it is kept ready (DroneScene.readyFeed).
  placePicture() {
    const p = this.panel, place = this.view === 'fpv' ? 'scene' : !this.feedOpen && this.scene?.readiesFeed ? 'waiting' : 'monitor';
    if (p.viewport.dataset.place === place) return;
    const home = place === 'monitor' ? p.monitor : p.picture;
    if (p.viewport.parentNode !== home) {
      p.viewport.remove();
      home.append(p.viewport);
    }
    p.viewport.dataset.place = place;
    p.picture.dataset.waiting = String(place === 'waiting');
  }

  // What the panels' buttons allow just now. A recording needs the camera's picture: its panel stays open while
  // one runs. The naked-eye sight is the pilot's own view's.
  paintPanels() {
    if (!this.cameraPanel) return;
    const recording = Boolean(this.media.recorder), ground = this.view === 'ground';
    this.cameraPanel.toggle.disabled = recording;
    const close = this.cameraPanel.head.querySelector('.adt-float__close');
    if (close) close.disabled = recording;
    this.sightPanel.toggle.disabled = !ground;
    this.sightPanel.toggle.hidden = !ground;
    this.sightPanel.toggle.title = ground ? this.text('육안 시야', 'Naked eye') : this.text('육안 시야 (육안 시점에서만)', 'Naked eye (pilot view only)');
  }

  // The camera panel is opened for what needs the camera's picture (a photo, a recording).
  showFeed() {
    if (!this.feedOpen) this.panels.set('camera', true);
  }

  paintBuildingStatus() {
    const status = this.buildingStatus[this.view === 'fpv' ? 1 : 0];
    const button = this.panel.buildings;
    button.dataset.source = status;
    button.setAttribute('aria-pressed', String(this.texturedBuildings));
    const options = {
      photo: this.text('실사 3D 건물 (브이월드)', 'Photo-textured 3D buildings (V-World)'),
      loading: this.text('실사 건물 로딩 중', 'Loading photo-textured buildings'),
      fallback: this.text('기본 건물 표시, 실사 다시 연결', 'Using modeled buildings, retry photo textures'),
      model: this.text('기본 3D 건물', 'Modeled 3D buildings'),
    };
    this.setTool(button, status === 'model' || status === 'fallback' ? this.text('기본 3D', 'Model 3D') :
      status === 'loading' ? this.text('실사 연결 중', 'Loading 3D') : this.text('실사 3D', 'Photo 3D'), options[status]);
  }

  toggleBuildings() {
    const status = this.buildingStatus[this.view === 'fpv' ? 1 : 0];
    if (this.texturedBuildings && status === 'fallback') {
      this.scene.useTexturedBuildings(false);
      this.scene.useTexturedBuildings(true);
    } else {
      this.texturedBuildings = !this.texturedBuildings;
      this.scene.useTexturedBuildings(this.texturedBuildings);
    }
    this.paintBuildingStatus();
  }

  // KP-2: the aircraft as the program knows it (the set-up without a name), or with the values kept under a name. The page that
  // opened this room hands over both and the way the server reads one (`prepared.setups` [{name, setup}], `prepared.preview`).
  buildSetupChoice() {
    const p = this.panel, row = this.el('label', 'drs-row');
    p.setupSelect = this.el('select', 'adt-select adt-select--s');
    for (const {name} of this.prepared.setups) {
      const option = this.el('option', null, name || this.text('기본', 'Default'));
      option.value = name;
      p.setupSelect.append(option);
    }
    p.setupSelect.value = this.prepared.setupName ?? '';
    p.setupSelect.onchange = () => {this.cue('ui.tab'); void this.chooseSetup(p.setupSelect.value);};
    row.append(this.el('span', null, this.text('설정', 'Setup')), p.setupSelect);
    return row;
  }

  paintReceipt() {
    const {aero_name, revision} = this.prepared.receipt, p = this.panel;
    write(p.aeroName, aero_name);
    p.aeroData.title = this.text('적용 구성 ', 'Configuration ') + revision;
  }

  async chooseSetup(name) {
    const p = this.panel, {setup} = this.prepared.setups.find(item => item.name === name);
    const request = this.setupRequest = {};
    this.paintReadiness();
    p.connectionError.hidden = true;
    try {
      const receipt = await this.prepared.preview(setup);
      if (this.setupRequest !== request) return;
      this.prepared = {...this.prepared, setup, receipt, setupName: name};
      this.config.models[0].mass_kg = receipt.mass_kg;
      write(p.mass, receipt.mass_kg.toLocaleString(this.language) + ' kg');
      this.paintReceipt();
    } catch (error) {
      if (this.setupRequest !== request) return;
      p.setupSelect.value = this.prepared.setupName ?? '';
      p.connectionError.textContent = error?.message || this.text('설정을 불러오지 못했습니다.', 'Setup not loaded.');
      p.connectionError.hidden = false;
    } finally {
      if (this.setupRequest === request) this.setupRequest = null;
      this.paintReadiness();
    }
  }

  updateSetup() {
    const p = this.panel;
    if (p.practiceGate && (p.previewGate !== this.manualGate || p.previewModel !== this.modelId)) {
      p.previewGate = this.manualGate;
      p.previewModel = this.modelId;
      p.passengers = null;
      p.practiceGate.hidden = !this.manualGate;
      p.practiceGate.replaceChildren(...(this.manualGate ? [gateSetup(this,this.manualGate)] : []));
    }
    const aircraft = this.flightMenus.aircraft;
    if (p.craftName) write(p.craftName, this.label(this.model));
    if (aircraft) {
      const model = this.model, name = this.label(model);
      write(aircraft.value, name); write(aircraft.name, name);
      aircraft.button.title = aircraft.label + ' ' + name;
      aircraft.button.setAttribute('aria-label', aircraft.button.title);
      aircraft.preview.hidden = !model.preview_url;
      if (model.preview_url && aircraft.preview.getAttribute('src') !== model.preview_url) {
        aircraft.preview.setAttribute('src', model.preview_url);
      }
    }
    const practice = !!this.model.aam_practice;
    const views = this.views;
    for (const [id, button] of p.views) button.hidden = !views.has(id);
    if (!views.has(this.view)) this.chooseView('chase');
    if (p.helpViews) {
      const here = flightViews(views);
      write(p.helpViews.keys, here.map(view => view.key).join(' '));
      write(p.helpViews.label, here.map(view => this.text(view.ko, view.en)).join(', '));
      p.helpSeat.hidden = p.helpNose.hidden = !this.seat;
    }
    const chosen = this.modelKey(this.modelId, this.model.exterior);
    const group = this.model.electric_design ? 'lab' : practice ? 'aam' : 'drone';
    // Keep both editors in sync when the aircraft changes.
    const windy = Boolean(this.model.wind_profiles);
    if (this.family !== 'vdt') {
      for (const q of [p, p.windEditor]) if (q?.windProfile) q.windProfile.hidden = !windy;
    }
    if (p.modelGroups.length) {
      p.weather.hidden = practice && !windy;
      p.sensorsToggle.hidden = practice;
      if (practice && p.sensorsDialog.open) p.sensorsDialog.close();
      for (const button of p.modelGroups) {
        const active = button.dataset.group === group;
        button.setAttribute('aria-pressed', String(active));
        if (active) button.dataset.last = chosen;
      }
    }
    // The practice battery is an estimate, except where the plant computes it (the VoloCity).
    const estimated = practice && this.model.energy_estimated !== false;
    if (p.batteryLabel) p.batteryLabel.textContent = estimated ? this.text('배터리 추정', 'Est. battery') : this.text('배터리', 'Battery');
    for (const [key, button] of p.models) {
      button.hidden = button.dataset.group !== group;
      button.setAttribute('aria-pressed', String(key === chosen));
      // Choosing an aircraft is heard; pressing the one already chosen changes nothing and says nothing.
      button.dataset.sound = key === chosen ? 'none' : 'ui.tick';
    }
    // In a window as low as a lying phone's the chosen aircraft is scrolled into the list once.
    const row = p.models.get(chosen);
    if (this.shownModel !== chosen && row?.clientHeight) {
      this.shownModel = chosen;
      row.scrollIntoView?.({block: 'center'});
    }
    p.scenarioSelect.value = this.scenarioId;
    // What the mission asks is said on hover and in the help, not in a line under the choice.
    const radius = this.exerciseRadius;
    const boundary = !radius ? '' : this.scenarioId === 'free'
      ? this.text('비행장 밖 비행 가능, 외곽의 지형과 건물 충돌 자료는 일부 지역만',
                  'Flight beyond the field possible, terrain and building collision data there for some areas only')
      : this.text(`이륙점에서 훈련 반경 ${radius} m, 더 먼 비행은 자유 비행 임무`,
                  `Training radius ${radius} m from takeoff, farther with the Free flight mission`);
    const description = [this.label(this.scenario, 'description'), boundary].filter(Boolean).join(', ');
    p.scenarioSelect.title = description;
    p.mission.title = description;
    p.helpMissionName.textContent = this.label(this.scenario);
    p.helpMissionText.textContent = description;
    // The flight panel opens on the mission as chosen; the flight fills in the rest (paintMission).
    p.missionTitle.textContent = this.label(this.scenario);
    p.missionTask.hidden = p.missionBearing.hidden = true;
    p.mission.hidden = this.scenario.id === 'free';
    p.progress.hidden = !this.scenario.waypoints.length;
    p.progressFill.style.width = '0%';
    // The camera's horizontal angle of view, in the panel's head.
    this.panels?.setMeta('camera', this.text('화각 ', 'HFOV ') + this.model.camera_hfov_deg + '°');
    if (this.cameraPanel) this.cameraPanel.meta.title = this.text('카메라가 가로로 담는 범위입니다.', 'Horizontal field of view of the camera.');
    p.flightName.textContent = this.label(this.model);
    const span = this.model.wingspan_m ?? (this.model.tilt ? this.model.span_m : this.model.rotor_span_m);
    p.flightSub.textContent = this.model.mass_kg.toLocaleString(this.language, {maximumFractionDigits: 2})
      + ' kg, ' + num(span, span < 1 ? 2 : 1) + ' m';
    if (this.conventional) p.flightSub.textContent += ', ' + this.text('이륙 ', 'Rotate ') + num(this.model.rotation_speed_mps) + ' m/s';
    p.vtolControls.hidden = !this.model.cruise_supported;
    p.helpCruise.hidden = !this.model.cruise_supported;
    write(p.setupGuide, this.manualGate && this.model.exterior === 'skid' ?
      this.text('장비 호출 후 FATO까지 직접 운전','Call the carrier and drive to the FATO') :
      this.manualGate ? this.text('게이트 출발, 유도로 따라 FATO까지 이동',
      'Start at the gate, taxi to the FATO') : this.touchMode ? (this.conventional
      ? this.text('왼쪽 스틱 출력과 회전, 오른쪽 스틱 피치와 조향', 'Left stick power and yaw, right stick pitch and steering')
      : this.text('왼쪽 스틱 높이와 방향, 오른쪽 스틱 이동', 'Left stick height and yaw, right stick move'))
      : this.manualVdt ? this.text('비행 시작 후 스페이스로 이륙', 'Start the flight, then Space to take off')
      : this.conventional ? this.text('비행 시작 후 스페이스로 활주 이륙 보조', 'Start the flight, then Space for takeoff assist')
      : this.model.cruise_supported ? this.text(`스페이스 이륙, 고도 ${this.cruiseHeight} m부터 T 순항`,
        `Space to take off, T for cruise from ${this.cruiseHeight} m`)
      : this.text('스페이스 이륙, W 상승, S 하강', 'Space to take off, W climb, S descend'));
    this.paintPilotGuide();
    p.launch.hidden = !this.model.tilt || !this.switchLaunch || Boolean(this.config.site.deck);
    this.paintSolver();
    this.paintModes(this.mode);
  }

  paintModes(mode) {
    for (const button of this.root.querySelectorAll('[data-flight-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.flightMode === mode));
      const id = button.dataset.flightMode;
      const profile = this.config.modes[id];
      const handling = this.model.handling?.[id];
      if (handling) {
        button.title = this.text('순항 상승 ', 'Cruise climb ') + num(handling.climb_angle_deg, 0) +
          '°, ' + this.text('하강 ', 'descent ') + num(handling.descent_angle_deg, 0) +
          '°, ' + this.text('틸트 속도 ', 'tilt slew ') + num(handling.tilt_rate_factor, 2) + '×';
      } else {
        button.title = this.text('수평 최대 ', 'Horizontal limit ') + num(this.model.speed_mps * profile.horizontal) + ' m/s';
      }
    }
  }

  async previewAircraft() {
    const p = this.panel, scene = this.scene;
    this.swap?.abort();
    const request = this.swap = new AbortController();
    this.previewFailed = false;
    this.padReady = false;
    p.connect.disabled = true;
    p.connectionError.hidden = true;
    p.swap.hidden = false;
    p.swapLabel.textContent = this.label(this.model) + this.text(' 준비 중', ', loading');
    p.map.setAttribute('aria-busy', 'true');
    try {
      await scene.waitForAircraft(request.signal);
      if (request.signal.aborted) return;
      this.padReady = true;
      p.connect.disabled = !!this.socket;
    } catch {
      if (request.signal.aborted) return;
      this.previewFailed = true;
      if (this.modelRequestedAt!=null) this.window.aerodtFrameProbe?.model(0,true);
      this.modelRequestedAt=null;
      p.connectionError.textContent = this.text('기체를 불러오지 못했습니다. 다시 선택하세요.',
        'Could not load the aircraft. Select it to retry.');
      p.connectionError.hidden = false;
    } finally {
      if (this.swap === request) {
        this.swap = null;
        p.swap.hidden = true;
        p.map.removeAttribute('aria-busy');
      }
    }
  }

  selectModel(id, exterior = null) {
    const base = this.config.models.find(item => item.id === id);
    if (!base) return;
    const look = base.exteriors?.find(item => item.exterior === exterior)?.exterior ?? base.exteriors?.[0]?.exterior ?? null;
    if (this.socket || (!this.previewFailed && id === this.modelId && look === (this.model.exterior ?? null))) return;
    this.modelId = id;
    this.exterior = look;
    this.updateSetup();
    this.paintWind();
    if (this.scene) {
      if (this.window.aerodtFrameProbe) this.modelRequestedAt=this.window.performance.now();
      this.scene.gatePreview = this.manualGate;
      this.scene.selectModel(this.model);
      this.scene.setScenario(this.scenario);
      if (!this.instruments && this.scene.waitForAircraft) void this.previewAircraft();
      if(this.manualVdt && this.padReady && !this.socket){
        void this.prepare().catch(error=>{
          if(this.active)this.fail(error,this.text('기체 준비 실패','Aircraft not ready'));
        });
      }
      if (this.view === 'pilot') this.paintEyeHeight();
    }
    this.sound.setModel(this.model, this.family);
  }

  activate() {
    if (this.active) return;
    this.active = true;
    // A VDT flight inherits its screen button from the test room.
    const displayHost = this.host.studioFrame?.displayHost;
    if (this.family !== 'vdt' && displayHost) {
      this.display = new SimulationDisplay(this.document, displayHost);
    }
    this.events = new this.window.AbortController();
    const signal = this.events.signal;
    this.flightMenus?.listen(signal);
    this.lastViewInput = this.window.performance.now();
    const wake = () => {
      if (this.state?.paused) this.lastViewInput=this.window.performance.now();
    };
    for (const kind of ['pointerdown','pointermove','wheel','keydown','input','resize']) {
      this.window.addEventListener(kind,wake,{signal,capture:true,passive:true});
    }
    // StudioShell stops keydown during bubbling before it reaches window.
    this.window.addEventListener('keydown', event => this.keydown(event), {signal, capture: true});
    this.window.addEventListener('keyup', event => this.keyup(event), {signal, capture: true});
    this.window.addEventListener('blur', () => this.releaseKeys(), {signal});
    this.window.addEventListener('pagehide', () => this.releaseKeys(), {signal});
    this.document.addEventListener('visibilitychange', () => {
      if (this.document.hidden) {this.releaseKeys(); this.releaseViewInput?.();}
      this.sound.setHidden(this.document.hidden);
    }, {signal});
    // Browsers let sound start only from something the viewer did: any click or key in the studio will do.
    for (const kind of ['pointerdown', 'keydown']) this.window.addEventListener(kind, () => this.sound.arm(), {signal, capture: true});
    // Not passive: the wheel is taken from the page when it changes the angle of view.
    this.root.addEventListener('wheel', event => this.wheel(event), {signal, passive: false});
    if (this.window.ResizeObserver) {
      const docks = new this.window.ResizeObserver(([entry]) => {
        this.sticks?.cancel();
        this.narrowStage = entry.contentRect.width <= 680;
        if (this.narrowStage && this.panels.isOpen('flight') &&
          (this.panels.isOpen('camera') || this.panels.isOpen('sight'))) {
          this.panels.set('flight', true, {save:false});
        }
      });
      docks.observe(this.panel.stage);
      signal.addEventListener('abort', () => docks.disconnect(), {once:true});
    }
    try {
      this.scene = new DroneScene(this.window.Cesium, {
        framePace: this.pace,
        map: this.panel.map, feed: this.panel.feed, credits: this.panel.mapCredits,
        feedCredits: this.panel.feedCredits, site: this.config.site, vdt: this.family === 'vdt', language: this.language,
        reducedMotion: this.window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        onCabin: displays => {
          const ready = displays.length > 0;
          this.root.classList.toggle('drs-physical-cockpit', ready);
          this.physicalCockpit = ready;
          if (ready) this.cabinReady();
          this.paintFlightDisplays();
          const select = this.panel.panelGlance;
          if (!select) return;
          select.disabled = this.panel.panelUnits.disabled = !ready;
          for (const option of select.options) {
            if (option.value && option.value !== 'all') option.hidden = option.disabled = !displays.includes(option.value);
          }
        },
        onBuildings: (view, status) => {
          this.buildingStatus[view] = status;
          this.root.dataset[view === 0 ? 'groundBuildings' : 'cameraBuildings'] = status;
          this.paintBuildingStatus();
        },
      });
      this.scene.instrumentUnits = this.instrumentUnits;
      this.scene.chaseStyle = this.chaseStyle;
      this.scene.gatePreview = this.manualGate;
      if (this.window.aerodtFrameProbe) this.modelRequestedAt=this.window.performance.now();
      this.scene.selectModel(this.model);
      this.bindViewInput(signal);
      this.scene.setScenario(this.scenario);
      this.scene.setLook(this.look);
      this.scene.setWind(this.windSetting());
      this.scene.setGroundFov(this.fov);
      if (this.panel.views.has('pilot')) this.scene.pilotFov = this.pilotFov;
      this.sound.setModel(this.model, this.family);
      this.chooseView(this.view);
      this.scene.useTexturedBuildings(this.texturedBuildings);
    } catch (error) {
      this.deactivate();
      throw error;
    }
    this.animation = this.window.requestAnimationFrame(time => this.draw(time));
  }

  connect(ticket = null) {
    if (this.socket || !this.padReady) return;
    const p = this.panel;
    if (p.connectionError) p.connectionError.hidden = true;
    const reportFailure = (fallback, message) => {
      if (p.connectionError && !p.connectionError.hidden) return;
      this.fail({message}, fallback);
      if (p.connectionError) {
        p.connectionError.textContent = p.notice.textContent;
        p.connectionError.title = p.notice.title || '';
        if (p.notice.title) p.connectionError.textContent += this.text(', 서버 로그 확인', ', check the server log');
        p.connectionError.hidden = false;
      }
    };
    // A flight test's case is flown as the test stored it; the server needs only which one.
    const selection = ticket ? {type: 'start', family: this.family, test: ticket} : {type: 'start', model: this.modelId, scenario: this.scenarioId,
      family: this.family, mode: this.mode, wind: this.windSetting(),
      ...(this.siteId ? {site: this.siteId} : {}),
      ...(this.prepared ? {setup:this.prepared.setup} : {}),
      ...(this.manualGate ? {ground_service:{passengers:Number(p.passengers?.value ?? 0), exterior:this.model.exterior,
        ...(this.togetherLink?.ticket ? {seat:this.togetherLink.ticket} : {})}} : {}),
      ...(this.prepared?.controller ? {controller: this.prepared.controller} : {}),
      ...(this.instruments ? {powertrain:this.powertrain, aero_setup:this.canTrim ? this.aeroSetup : 'source'} : {})};
    this.lockSetup(true);
    p.connect.textContent = this.text('기체 준비 중…', 'Starting aircraft…');
    const endpoint = new this.window.URL(this.prepared?.flightUrl ?? FLIGHT, this.window.location.href);
    workspaceUrl(endpoint, this.window);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = this.family === 'vdt' ? openVdtFlightSocket(this.window, endpoint) :
      new this.window.WebSocket(endpoint);
    this.paintReadiness();
    if(this.manualVdt)this.connectionTimer=this.window.setTimeout(()=>{
      if(this.socket!==socket||this.state)return;
      this.endFlight();
      reportFailure(this.text('기체 응답이 없습니다. 다시 연결해 주세요.','No telemetry. Please reconnect.'));
    },15000);
    socket.onopen = () => {if (this.socket === socket) {this.paintReadiness();this.send(selection);}};
    socket.onmessage = event => {
      if (this.socket !== socket) return;
      const packet = JSON.parse(event.data);
      if (packet.type === 'ready') {
        this.runId = packet.run_id;
        this.timeline.reset();
        this.flightScenario = packet.instruments?.scenario ?? null;
        this.configureTransition(packet.instruments?.transition_modes);
        if (packet.instruments?.setup) this.root.dataset.setupRevision = packet.instruments.setup.revision;
        this.sound.resetFlight();
        this.root.dataset.flight = 'active';
        if (this.touchMode) this.paintCredits();
        if (this.touchMode) this.panels.set('flight',false,{save:false});
        this.panel.flight.scrollTop = 0;
        this.paintFlightDisplays();
        this.scene.clearFlight();
        // A page can update while a pilot is still connected to a server with timed towing.
        this.legacyTow=this.manualGate && !Array.isArray(packet.instruments?.gate_carriers);
        if (this.manualGate) this.scene.beginGate(packet.instruments?.gate_walks,packet.instruments?.gate_carriers);
        else this.scene.chaseOrbit?.trackFlight?.();
        this.lastMissionIndex = null;
        this.takeoffAskedS = undefined;
        this.fieldNoticeShown = false;
        // The cases of a test are watched one after the other: the view chosen over the first one stays.
        if (!ticket || !this.caseIndex) this.showFirstView();
        // What a flight says once (flightCues), the next may say again.
        this.heardOnce = {};
        this.cue('ntf.ready');
        this.scene.setScenario(this.scenario);
        if (Number.isFinite(this.previewPitch)) this.action('gimbal', this.previewPitch);
        this.onApplied?.();
        if(!this.manualVdt && !this.manualGate && !this.touchMode)this.panel.takeoff.focus({preventScroll: true});
        if (ticket) {
          // A test flies itself: it takes off at once, at the speed the last case was watched at.
          this.updateSetup();
          if (this.testSpeed > 1) this.action('playback_speed', this.testSpeed);
          this.action('takeoff');
        }
      }
      if (packet.instruments) this.instruments?.configure(packet.instruments);
      if (packet.state) {
        const ground=packet.state.ground_service;
        if (ground?.walk && this.scene?.gateScene)
          this.scene.gateScene.walks[ground.vertiport][ground.stage]=ground.walk;
        const wind=packet.state.vdt?.wind??packet.state.wind;
        if (wind) this.scene?.setWind(wind);
        this.instruments?.sample(packet.state);
        this.previousState = this.state;
        this.state = packet.state;
        if(!this.previousState){
          if(ticket)this.useWind(this.state.wind_target);
          this.paintWeather(this.state);
          if(this.connectionTimer)this.window.clearTimeout(this.connectionTimer);
          this.connectionTimer=null;
          this.paintReadiness();
        }
        this.syncPilot();
        this.keyboard.observeStep(this.state.time_s);
        this.frameId = packet.frame;
        this.received = this.window.performance.now();
        this.timeline.push(this.state, this.received);
        this.window.aerodtFrameProbe?.packet();
        if (this.lastMissionIndex !== this.state.mission.index) {
          this.lastMissionIndex = this.state.mission.index;
          this.scene.setWaypoint(this.lastMissionIndex);
        }
        if (this.state.phase === 'collision' && this.previousState?.phase !== 'collision') {
          this.releaseKeys();
          this.say(this.text('충돌: ', 'Collision: ') + this.state.obstacle, true);
        } else if (this.state.stays_for && !this.previousState?.stays_for) {
          this.cue('ntf.error');
          this.say(this.text(...STAYS_FOR[this.state.stays_for]), true);
        } else if (!this.fieldNoticeShown) {
          const message = this.fieldNotice(this.state);
          if (message) {
            this.fieldNoticeShown = true;
            this.say(message);
          }
        }
        for (const [kind, detail] of flightCues(this.previousState, this.state, this.heardOnce ??= {})) this.cue(kind, detail);
        if (ticket) this.watchCase(this.state);
      }
      // The server's own words are said as they are; a raw exception's go to the tooltip behind a short line.
      if (packet.type === 'error') {
        this.cue('ntf.error');
        reportFailure(this.text('비행 서버 오류', 'Flight server error'), packet.message);
      }
      if (packet.type === 'notice') {
        this.windPending=null;
        this.pendingCruise = this.queuedCruise = undefined;
        this.panel.transitionPending?.clear();
        this.syncPilot();
        this.instruments?.notice(packet.message);
        this.cue('ntf.error');
        this.fail({message: packet.message}, this.text('조종 요청 처리 실패', 'Control request failed'));
      }
    };
    // A line that fails is heard once, whether it says so by an error, by closing, or by both.
    let warned = false;
    const lost = () => {if (!warned && this.active) {warned = true; this.cue('ntf.warning');}};
    socket.onerror = () => {
      if(this.socket!==socket)return;
      lost();
      reportFailure(this.text('비행 서버 연결 실패', 'Flight server connection failed'));
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.endFlight();
      if (this.active) {lost(); reportFailure(this.text('비행 연결 종료', 'Flight connection closed'));}
    };
  }

  // --- a flight test on the screen: its cases one after another (VehicleTwin) ---
  flyCase(index) {
    const test = this.test;
    if (!test || !this.active) return;
    if (index >= test.cases.length) {test.finished(); return;}
    this.caseIndex = index; this.caseEnded = false;
    this.useWind(test.cases[index].wind);
    this.paintTest();
    this.connect({id: test.id, case: test.cases[index].index});
  }

  // A failed case stays available for inspection until the user leaves or computes the rest.
  watchCase(state) {
    const stage = state.mission?.test_phase;
    if (this.caseEnded || !['complete', 'failed'].includes(stage)) return;
    this.caseEnded = true;
    this.testSpeed = state.playback_requested ?? 1;
    if(stage!=='complete')return;
    const test=this.test,index=this.caseIndex,epoch=this.caseEpoch,socket=this.socket;
    this.caseTimer = this.window.setTimeout(() => {
      if (!this.active || !test || test!==this.test || index!==this.caseIndex ||
          socket!==this.socket || epoch!==this.caseEpoch)return;
      this.caseTimer = null;
      this.endFlight();
      this.flyCase(index + 1);
    }, 2500);
  }

  paintTest() {
    const p = this.panel, test = this.test;
    if (!test || !p.testInfo) return;
    const item = test.cases[this.caseIndex ?? 0];
    write(p.testCount, this.text('시험 ', 'Test ') + ((this.caseIndex ?? 0) + 1) + ' / ' + test.cases.length);
    write(p.testLabel, item?.label ?? '');
  }

  send(packet) {
    if (this.socket?.readyState === this.window.WebSocket.OPEN) this.socket.send(JSON.stringify(packet));
  }

  action(action, value) {
    if (['pause','land','return'].includes(action)) {
      this.pendingCruise = this.queuedCruise = undefined;
      this.releaseKeys();
    }
    this.send({type: 'action', action, value});
    const request = action === 'cruise' ? value : action === 'tilt' && (value === 0 || value === 90) ? value === 90 : undefined;
    if (this.running && request !== undefined && request !== Boolean(this.state.cruise_requested)) {
      // The action and the newly mapped held axes go onto the same ordered socket before the next key event.
      this.pendingCruise = request;
      this.keyboard.setProfile(request ? 'cruise' : 'multirotor');
      this.paintPilotGuide();
    }
  }

  // Pause and resume, from the button and from P: heard as a switch going off and coming on again.
  togglePause() {
    if (this.running) this.cue(this.state.paused ? 'ui.on' : 'ui.off');
    this.action('pause');
  }

  syncPilot() {
    const state = this.state;
    if (!state) return;
    if (state.paused || state.phase !== 'flying') this.pendingCruise = this.queuedCruise = undefined;
    if (this.pendingCruise !== undefined && state.cruise_requested === this.pendingCruise) {
      const queued = this.queuedCruise;
      this.pendingCruise = this.queuedCruise = undefined;
      if (queued !== undefined && queued !== state.cruise_requested) this.action('cruise', queued);
    }
    if (!this.canPilot && (this.keyboard.keys.size || Object.values(this.keyboard.lastSent).some(Boolean))) this.releaseKeys();
    this.keyboard.setProfile(this.conventional || (this.pendingCruise ?? state.cruise_requested) ? 'cruise' : 'multirotor');
    this.syncTouch();
    this.paintPilotGuide();
    this.paintTransition(state);
    if (this.panel.cruise) {
      const disabled = !this.canConvert;
      if (this.panel.cruise.disabled !== disabled) this.panel.cruise.disabled = disabled;
    }
    if (this.panel.rates && this.previousState?.playback_requested !== state.playback_requested) {
      for (const [rate, button] of this.panel.rates) button.setAttribute('aria-pressed', String(rate === state.playback_requested));
    }
    if (state.mode && state.mode !== this.mode) {
      this.mode = state.mode;
      this.paintModes(state.mode);
    }
    if (this.panel.settingsSummary && (!this.previousState || this.previousState.mode !== state.mode ||
        this.previousState.playback_requested !== state.playback_requested)) {
      write(this.panel.settingsSummary, this.modeLabel(this.mode) + ' / ' + (state.playback_requested || 1) + '×');
    }
  }

  lockSetup(locked) {
    const p = this.panel;
    const controls = [p.connect, p.wind, ...p.windSpeeds, p.scenarioSelect, ...p.modelGroups, ...p.models.values(), ...p.launchButtons,
      ...p.setup.querySelectorAll('[data-flight-mode]')];
    for (const control of controls) control.disabled = locked;
    for (const option of p.places?.values() ?? []) option.disabled = locked;
    if (p.setupSelect) p.setupSelect.disabled = locked;
    if (p.aero) p.aero.disabled = locked;
    if (p.drive) p.drive.disabled = locked;
    if (p.passengers) p.passengers.disabled = locked;
    if (p.windProfile) p.windProfile.disabled = locked;
  }

  releaseKeys() {
    this.keyboard.releaseAll();
    this.sticks?.cancel();
  }

  endFlight() {
    this.discardWindEdit();
    if(this.connectionTimer)this.window.clearTimeout(this.connectionTimer);
    this.connectionTimer=null;
    this.caseEpoch=(this.caseEpoch??0)+1;
    if(this.caseTimer!=null){this.window.clearTimeout(this.caseTimer);this.caseTimer=null;}
    this.instruments?.reset();
    this.configureTransition(null);
    this.releaseKeys();
    this.media.stop();
    const socket = this.socket;
    this.flightScenario = null;
    this.socket = this.state = this.previousState = null;
    this.timeline.reset();
    this.windPending=null;
    this.pendingCruise = this.queuedCruise = undefined;
    this.keyboard.setProfile(this.family);
    if (socket) socket.close();
    this.lockSetup(false);
    this.sound.resetFlight();
    this.panel.connect.textContent = this.text('비행 시작', 'Start flight');
    this.paintReadiness();
    this.root.dataset.flight = 'setup';
    if (this.touchMode) this.paintCredits();
    this.paintFlightDisplays();
    this.syncTouch();
    if (this.touchMode && this.active) this.panels?.set('flight',true,{save:false});
    this.panels?.setMeta('flight', '');
    this.scene?.clearFlight();
    this.paintWind();
    this.updateSetup();
  }

  get canStartRunwayAssist() {
    return this.state?.grounded && this.state.on_runway && !this.state.departure_assist_block;
  }

  takeoffOrLand() {
    if (!this.running || this.state.paused) return;
    // Space and its button are heard here, and only when the press does something.
    if (this.state.phase === 'collision' || this.seoulFlightEnded(this.state)) {this.cue('ui.tick'); this.endFlight(); return;}
    if (this.conventional) {
      if (this.state.departure_assist) {this.cue('ui.tick'); this.action('cancel_assist');}
      else if (this.canStartRunwayAssist) {this.cue('ui.tick'); this.action('takeoff');}
      return;
    }
    if (this.state.phase === 'takeoff' || (this.family === 'vdt' && this.state.phase === 'landing')) return;
    const ready = this.family === 'vdt' ? this.state.phase === 'ready' : this.state.grounded;
    if (ready && !gateTakeoff(this.state)) return;
    // Pressed twice at once: the aircraft still stands, and the server would refuse the second take-off.
    const since = this.state.time_s - this.takeoffAskedS;
    if (ready && since >= 0 && since < 1) return;
    if (ready) this.takeoffAskedS = this.state.time_s;
    this.cue('ui.tick');
    this.action(ready ? 'takeoff' : 'land');
  }

  seoulFlightEnded(state) {
    return this.seoulOperation && state.grounded && state.phase === 'ready' &&
      ['complete', 'failed'].includes(state.mission?.test_phase);
  }

  get canTrim() {return this.modelId === 'kp2a_v04' && this.powertrain !== 'vdt_dynamic';}

  paintSolver() {
    const p = this.panel;
    if (!p.aeroField) return;
    p.aeroField.hidden = !this.canTrim;
    const binding = this.model.dynamics_options?.[this.powertrain];
    const info = binding ? binding.model + ' / ' + binding.step_s * 1000 + ' ms' : '';
    const note = this.powertrain === 'vdt_dynamic' ? this.text('납품 DB의 공력표 사용', 'Uses the delivery aerodynamic tables') : '';
    p.solverInfo.textContent = [info,note].filter(Boolean).join(' / ');
    p.solverInfo.hidden = !p.solverInfo.textContent;
  }

  get canConvert() {
    if (!this.running || !this.model.cruise_supported || this.state.paused || this.automaticTest) return false;
    if (this.family === 'vdt' && this.state.phase === 'landing') return canResumeVdtLanding(this.state);
    return this.state.phase === 'flying' && !this.cruiseRefused && (this.pendingCruise !== undefined ||
      this.state.cruise_requested || !this.tooLowToCruise(this.state));
  }
  // The height the flight itself gives for the change to the wing.
  get cruiseHeight() { return this.model.cruise_height_m ?? 4; }
  // The take-off of an air taxi ends at that height, and in a gusty wind it sags by a foot (drone_flight.cpp).
  tooLowToCruise(state) { return state.altitude_m < this.cruiseHeight - (this.model.hand_cruise ? .5 : 0); }
  // Why this aircraft stays in vertical flight here, or ''.
  get cruiseRefused() {
    return this.model.hand_cruise && this.scenarioId !== 'free' ? this.text('자유 비행 전용', 'Free flight only') : '';
  }

  paintConversion(state) {
    const p = this.panel;
    const [left, right] = state.vdt?.tilt_from_vertical_deg ?? state.nacelles?.tilt_from_vertical_deg ?? [];
    const measuredPair = Number.isFinite(left) && Number.isFinite(right);
    const angle = measuredPair ? (left + right) / 2 :
      (Number.isFinite(state.front_tilt_deg) ? 90 - state.front_tilt_deg : left ?? state.tilt_deg);
    const manual = state.vdt?.control?.manual_tilt_deg;
    const where = FLIGHT_STATES[STATE_OF[state.flight_regime] ?? 'vertical'];
    let regime = this.text(where.ko, where.en);
    if (Number.isFinite(manual)) {
      // A partial manual tilt is not a request to return to hover. A nacelle
      // can also be stationary because the commanded angle was limited.
      const limit = state.vdt.control.tilt_limit;
      const reason = limit !== 'none' && TILT_LIMITS[limit];
      const rates = state.vdt.tilt_rate_deg_s;
      const moving = rates?.some(rate => Number.isFinite(rate) && Math.abs(rate) >= .1);
      const atTarget = measuredPair && Math.max(Math.abs(left - manual), Math.abs(right - manual)) < .5;
      regime = reason ? this.text(reason[0] + ' 제한', reason[1] + ' limit')
        : moving ? this.text('수동 틸트 이동', 'Manual tilt moving')
        : atTarget ? this.text('수동 틸트 유지', 'Manual tilt held')
        : this.text('수동 틸트', 'Manual tilt');
      regime += this.text(', 수동 목표 ', ', Manual target ') + num(manual, 0) + '°';
    }
    if (measuredPair && Math.abs(left - right) >= 1) {
      regime += ', ' + this.text('실제 틸트 좌 ', 'Tilt L ') + num(left, 0) + '°' +
        this.text(' / 우 ', ' / R ') + num(right, 0) + '°';
    } else if (angle != null) {
      regime += ', ' + this.text('틸트 ', 'Tilt ') + num(angle, 0) + '°';
    }
    const reference = angle == null ? '' : this.text('로터가 수직이면 0°, 앞을 향하면 90°입니다.',
      'The rotors point up at 0° and forward at 90°.');
    if (p.regime.title !== reference) p.regime.title = reference;
    write(p.regime, regime);
    // On the wing: the air speed it holds with the keys let go, and the way it needs to stand still again.
    const held = state.speed_goal_mps, way = state.stopping_way_m;
    const wing = Number.isFinite(way) && way >= 10 && state.flight_regime !== 'hover';
    writeField(p.wingLine, 'hidden', !wing);
    if (wing) {
      const metres = Math.round(way / 10) * 10, stop = this.text(`정지 거리 ${metres} m`, `Stops in ${metres} m`);
      const speed = Number.isFinite(held) && state.cruise_requested;
      write(p.wingLine, speed ? this.text(`유지 속도 ${num(held, 0)} m/s, `, `Holds ${num(held, 0)} m/s, `) + stop : stop);
    }
    let command;
    const landing = this.family === 'vdt' && state.phase === 'landing';
    if (this.cruiseRefused) command = this.cruiseRefused;
    else if (landing && !canResumeVdtLanding(state)) command = this.text('자동 착륙 중', 'Auto landing');
    else if (this.automaticTest) command = this.text('수동 전환 후 조작', 'Resume manual to convert');
    else if (landing) command = this.text('착륙 취소', 'Cancel landing');
    else if (this.queuedCruise !== undefined) command = this.queuedCruise ? this.text('순항 전환 대기', 'Cruise queued') : this.text('수직 비행 전환 대기', 'Hover queued');
    else if (this.pendingCruise ?? state.cruise_requested) command = this.text('수직 비행으로 전환', 'Return to hover');
    else if (this.tooLowToCruise(state)) command = this.text(`고도 ${this.cruiseHeight} m부터`, `From ${this.cruiseHeight} m`);
    else command = this.text('순항으로 전환', 'Switch to cruise');
    write(p.cruise, command);
    const pressed = String(Boolean(state.cruise_requested));
    if (p.cruise.getAttribute('aria-pressed') !== pressed) p.cruise.setAttribute('aria-pressed', pressed);
  }

  toggleCruise() {
    if (!this.canConvert) return;
    this.cue('ui.tab');
    if (this.family === 'vdt' && this.state.phase === 'landing') {
      if (canResumeVdtLanding(this.state)) this.action('cancel_assist');
      return;
    }
    if (this.pendingCruise !== undefined) {
      const next = !(this.queuedCruise ?? this.pendingCruise);
      this.queuedCruise = next === this.pendingCruise ? undefined : next;
      return;
    }
    this.action('cruise', !this.state.cruise_requested);
  }

  returnOrManual() {
    this.action(this.automaticTest || RETURN_PHASES.has(this.state?.phase) ? 'cancel_assist' : 'return');
  }

  keydown(event) {
    if (this.flightMenus?.handles(event)) return;
    const target = event.composedPath?.()[0]??event.target;
    if (this.instruments?.root?.contains?.(target)) return;
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    const movement = movementKey(event.code);
    if (target?.isContentEditable || target?.closest?.('select,textarea,[contenteditable=true]')) return;
    if (target?.matches?.('input') && (target.type !== 'range' || RANGE_KEYS.has(event.code) || event.code==='Space')) return;
    if (this.document.querySelector('dialog[open]:modal')) return;
    const consume = () => {event.preventDefault(); event.stopPropagation();};
    const view = this.config && viewKey(event.code, this.views);
    if (view) {consume(); this.chooseView(view); return;}
    if (event.code === 'Home' && this.view === 'pilot') {consume(); this.scene?.pilotHead?.faceForward(); return;}
    if (event.code === 'Escape' && this.view === 'pilot') {consume(); this.chooseView('chase'); return;}
    if (!this.running) return;
    if (fineKey(event.code)) {
      if (!event.repeat && this.canPilot) this.keyboard.press(event.code);
      return;
    }
    if (movement) {
      consume();
      if (!event.repeat && this.canPilot) this.keyboard.press(event.code);
      return;
    }
    if (event.repeat) return;
    if (event.code === 'Space') {
      if (this.manualVdt && target?.closest?.('summary')) return;
      if (target?.matches?.('button') && target !== this.panel.takeoff) return;
      consume();
      this.takeoffOrLand();
    }
    if (event.code === 'KeyC') {consume(); void this.takePhoto();}
    if (event.code === 'KeyV') {consume(); this.toggleRecording();}
    if (event.code === 'KeyP') {consume(); this.togglePause();}
    if (event.code === 'KeyT' && this.model.cruise_supported) {consume(); this.toggleCruise();}
  }

  keyup(event) {
    this.keyboard.release(event.code);
  }

  pose(time) {
    if (this.state) return this.timeline.sample(time) ?? this.state;
    return {north_m: 0, east_m: 0, altitude_m: 0, north_mps: 0, east_mps: 0, climb_mps: 0,
      heading_deg: this.model.heading_deg ?? this.config.site.heading_deg, roll_deg: 0, pitch_deg: 0, grounded: true,
      battery_pct: 100, distance_m: 0, time_s: 0, airspeed_mps: 0, throttle: 0,
      ...(this.manualGate || {}),
      front_tilt_deg: this.model.front_tilt_default_deg,
      gimbal_deg: this.previewPitch ?? (this.conventional ? 0 : -12)};
  }

  // A paused phone still accepts input on every refresh. Only the expensive
  // picture rests, after camera inertia and UI transitions have settled.
  pausedViewDue(time,state,recording) {
    const allowed = state.paused && this.state?.paused && !recording && !this.feedOpen &&
      this.view!=='fpv' && !this.scene.preparing && !this.swap && !this.scene.transition &&
      this.scene.displays?.[0]?.profile?.touch && this.scene.displays[0].result?.status!=='sampling';
    if(!allowed) this.lastViewInput=time;
    this.restingView=Boolean(allowed && time-this.lastViewInput>1200);
    if(this.restingView && time-this.lastViewDraw<100) {
      // Cadence still observes the display clock. Intentional skips should
      // never lower the automatic quality selected for the next flight.
      this.scene.monitor.due(time);
      return false;
    }
    this.lastViewDraw=time;
    return true;
  }

  draw(time) {
    if (!this.active) return;
    this.keyboard.flushDueSticks();
    if (!this.pace.due(time)) {
      this.animation = this.window.requestAnimationFrame(next => this.draw(next));
      return;
    }
    const state = this.pose(time);
    // A recording whose picture was put away (its panel closed from the keyboard) ends and is kept.
    if (this.media.recorder && !this.feedOpen && this.view !== 'fpv') this.media.stop();
    const recording = Boolean(this.media.recorder);
    if (!this.pausedViewDue(time,state,recording)) {
      this.animation = this.window.requestAnimationFrame(next => this.draw(next));
      return;
    }
    if((this.family==='vdt'||this.narrowStage||this.scene.chaseWindow||this.view==='pilot') &&
        time-this.lastHud>80 && this.panel.stage?.getBoundingClientRect){
      const stage=this.panel.stage,origin=stage.getBoundingClientRect();
      const compact=origin.width<960 && this.view==='chase';
      if(compact && this.flightPanel?.open && this.cameraPanel?.open)this.panels.set('camera',false,{save:false});
      let top=0,bottom=origin.height;
      const windows=[];
      this.scene.overlayBounds=[];
      // Reserve each hand separately so a deck label can still fit between them.
      const overlays='.adt-float:not([hidden],[data-leaving]),.drs-glass,.drs-notice';
      const reserveTouch=this.family==='vdt' && this.sticks && !this.panel.touchFlight.hidden;
      for(const control of stage.querySelectorAll(reserveTouch
        ? overlays+',.touch-stick,.drs-touch-state,.drs-touch-actions' : overlays)){
        const b=control.getBoundingClientRect();
        if(!b.width || !b.height)continue;
        if(compact && control.classList.contains('drs-camera-adjust'))top=Math.max(top,b.bottom-origin.top);
        // The narrow controls and readouts sit below the aircraft. A side
        // panel starts at the top edge and must not shrink the vertical gap.
        if(compact && b.top-origin.top>30 && (control.classList.contains('adt-float') ||
            control.classList.contains('drs-metrics')))bottom=Math.min(bottom,b.top-origin.top);
        const bounds={left:b.left-origin.left,right:b.right-origin.left,top:b.top-origin.top,bottom:b.bottom-origin.top};
        this.scene.overlayBounds.push(bounds);
        if(control.classList.contains('adt-float'))windows.push(bounds);
      }
      if(this.view==='pilot')this.scene.seatMiddle=freeMiddle(windows,origin.width,origin.height,
        this.scene.pilotHead?.reach,this.scene.map?.camera.frustum);
      this.scene.chaseWindow=compact && bottom<origin.height && bottom>top+30?{height:origin.height,top,bottom}:null;
    }
    this.placePicture();
    // The map waits while the flight's reports are late: the line, the page or the server is busy.
    this.scene.mapGate.observe(this.state && !state.paused ? this.timeline.age ?? NaN : NaN, time);
    const probe = this.window.aerodtFrameProbe;
    const started = probe && this.window.performance.now();
    this.scene.render(state, time, this.feedOpen || recording, recording, this.timeline.rate);
    this.togetherLink?.sendPose(this.scene.sharedPose);
    this.syncPanelUnits();
    this.paintGlass(state,time);
    if (probe && !this.scene.closed && this.scene.model) {
      const camera=this.view==='fpv' && !this.scene.preparing;
      const view = camera ? this.scene.feed : this.scene.map;
      const name = this.family==='vdt' ? 'vdt' : this.conventional ? 'runway' : 'drone';
      probe.view(name,view,this.scene.buildings[camera?1:0]?.tileset,Number(this.modelRequestedAt!=null));
      if (this.modelRequestedAt!=null && this.scene.aircraftReady()) {
        probe.model(this.window.performance.now()-this.modelRequestedAt);
        this.modelRequestedAt=null;
      }
      // The flight time this picture is drawn at (flight_timeline.js `drawnTime`). A picture drawn past the newest
      // report carries that report on and keeps its `time_s`, which the record read as a stopped clock and then a
      // jump: 85 stops and 60 jumps a minute for a visitor whose flight was in fact being drawn evenly (2026-12-17).
      const shownTime = this.state && Number.isFinite(this.timeline.drawnTime) ? this.timeline.drawnTime : state.time_s;
      probe.frame(name,started,shownTime,this.state && !state.paused ? this.timeline.rate : 0,
        view.canvas,this.scene.quality,undefined,time,this.restingView);
    }
    this.sound.update(state, {view: this.view, site: this.scene?.site ?? this.config.site, chaseEye: this.scene.chaseEye,
      wind: state.vdt?.wind ?? state.wind ?? this.windSetting(), look: this.look, milliseconds: time});
    if (time - this.lastHud > 80) {
      this.lastHud = time;
      this.paintHud(state);
    }
    this.animation = this.window.requestAnimationFrame(next => this.draw(next));
  }

  paintFieldHeight(state) {
    const {values, altitudeLabel} = this.panel;
    const measured = Number.isFinite(state.terrain_rise_m);
    const relative = this.family === 'multirotor' && !measured && state.distance_m > this.config.site.range_m;
    // The flight's altitude has the pad as its datum. As a low aircraft
    // settles onto ground below that datum, include the visible landing blend.
    const rise = state.terrain_rise_m;
    const shown = rise < 0 ? this.scene?.pose?.altitude_m ?? state.altitude_m : state.altitude_m;
    const height = measured ? state.grounded ? 0 : Math.max(0, shown - rise) : state.altitude_m;
    const low = measured && rise > 5 && height < 10 && !state.grounded && state.phase === 'flying';
    if (altitudeLabel) write(altitudeLabel, relative ? this.text('상대 고도','From pad') :
      low ? this.text('지면 근접','Low AGL') : this.text('지상고','Height AGL'));
    write(values.altitude, num(height));
    writeField(values.altitude.dataset,'low',String(low));
  }

  paintHud(state) {
    const p = this.panel, values = p.values;
    // Gusts change the wind's numbers on every repaint, too fast to read: they hold a quarter of a second. The arrow
    // goes on turning.
    if (this.lastHud - this.lastWeather < 250) this.conditions?.turn(state.vdt?.wind ?? state.wind ?? this.windSetting());
    else {
      this.lastWeather = this.lastHud;
      this.paintWeather(state);
    }
    if (this.view === 'chase') this.paintChaseHeight();
    this.paintSight();
    this.paintFieldHeight(state);
    write(values.speed, num(Math.hypot(state.north_mps, state.east_mps)));
    write(values.heading, num(state.heading_deg, 0).padStart(3, '0'));
    if (this.conventional) {
      write(values.airspeed, num(state.airspeed_mps));
      writeField(values.airspeed.dataset,'low',String(Boolean(state.stalled)));
      write(values.throttle, num(state.throttle * 100, 0));
    } else write(values.distance, num(state.distance_m));
    write(values.battery, num(state.battery_pct, 0));
    writeField(values.battery.dataset,'low',String(state.battery_pct < 20));
    writeField(p.photo,'disabled',!this.running);
    writeField(p.video,'disabled',!this.running);
    if (this.view !== 'fpv' && !p.mapInset?.hidden) this.paintMinimap(state);
    if (!this.state) return;
    this.panels.setMeta('flight', elapsed(state.time_s));
    writeField(p.phase.dataset,'phase',state.phase);
    const routePhase = this.seoulOperation ? state.mission?.test_phase : null;
    if (state.paused) write(p.phase, this.text('일시정지', 'Paused'));
    else if (state.stalled && !state.grounded) write(p.phase, this.text('실속', 'Stall'));
    else if (state.departure_assist) write(p.phase, state.grounded ? this.text('이륙 활주', 'Takeoff roll') : this.text('출발 보조', 'Departure assist'));
    else if (this.conventional && state.phase === 'ready' && !this.canStartRunwayAssist) write(p.phase, this.text('지상 정지', 'Parked'));
    else if (routePhase === 'complete') write(p.phase, this.text('도착 패드 대기', 'Parked at destination'));
    else if (['depart_wait', 'arrive_wait', 'failed'].includes(routePhase)) write(p.phase, this.text(...TEST_PHASES[routePhase]));
    else if (this.automaticTest && state.phase === 'flying') write(p.phase, this.text('자동 운항', 'Automatic flight'));
    else write(p.phase, this.text(...PHASES[state.phase]));
    const collided = state.phase === 'collision';
    if (this.conventional) {
      writeField(p.takeoff,'hidden',!(state.grounded || state.departure_assist || collided));
      write(p.takeoff, collided ? this.text('다시 시작', 'Start over') : state.departure_assist
        ? this.text('이륙 보조 해제', 'Cancel assist') : this.text('활주 이륙 보조', 'Takeoff assist'));
      writeField(p.takeoff,'disabled',!collided && (state.paused || (!state.departure_assist && !this.canStartRunwayAssist)));
      const length = this.config.site.runway?.length_m;
      const remaining = length - state.along_runway_m;
      writeField(p.runwayRemaining,'hidden',collided || !state.grounded || !state.on_runway || !Number.isFinite(remaining));
      if (!p.runwayRemaining.hidden) {
        const meters = Math.round(Math.max(0, Math.min(length, remaining)));
        write(p.runwayRemaining, this.text('활주로 ' + meters + ' m 남음', meters + ' m left'));
      }
    } else {
      const ready = this.family === 'vdt' ? state.phase === 'ready' : state.grounded;
      const vdtLanding = this.family === 'vdt' && state.phase === 'landing';
      write(p.takeoff, collided ? this.text('다시 시작', 'Start over') :
        this.seoulFlightEnded(state) ? this.text('새 비행 준비', 'Set up a new flight') :
        ready ? this.text('이륙', 'Take off') : this.family === 'vdt' ? this.text('자동 착륙', 'Auto land') : this.text('착륙', 'Land'));
      writeField(p.takeoff,'disabled',state.paused || state.phase === 'takeoff' || vdtLanding);
      writeField(p.return,'disabled',state.grounded || state.paused || collided || (vdtLanding && !canResumeVdtLanding(state)));
      write(p.return, this.automaticTest || RETURN_PHASES.has(state.phase) ? this.text('수동 전환', 'Resume manual') : this.text('이륙점 복귀', 'Return to home'));
      if (this.model.cruise_supported) this.paintConversion(this.state);
    }
    const paused = String(Boolean(state.paused));
    if (p.pause.dataset.paused !== paused) p.pause.dataset.paused = paused;
    write(p.pause, (state.paused ? this.text('비행 재개', 'Resume') : this.text('일시정지', 'Pause')) + ' (P)');
    paintGate(this,this.state);
    this.paintTouch(this.manualGate ? this.state : state);
    if (p.playback && state.playback_requested) {
      write(p.playbackRate, state.playback_requested>1 && !state.paused && this.timeline.measuredRate!=null ?
        this.text('실제 ','Actual ')+this.timeline.measuredRate.toFixed(1)+'×' : '');
    }
    if (this.document.activeElement !== p.pitch) {
      p.pitch.value = state.gimbal_deg;
      this.paintCameraAngle(num(state.gimbal_deg, 0));
    }
    this.paintMission(state);
    if (p.sensorsDialog.open) this.paintSensors(state);
  }

  paintMission(state) {
    const p = this.panel, scenario = this.scenario, mission = state.mission;
    if (!mission) return;
    write(p.missionTitle, this.label(scenario));
    writeField(p.mission.dataset,'complete',String(mission.complete));
    const count = scenario.waypoints.length;
    writeField(p.progress,'hidden',!count);
    p.progressFill.style.width = (100 * mission.index / Math.max(1, count)) + '%';
    // Only what changes in flight is written here; what the mission asks is on hover and in the help.
    let task = '';
    const target = scenario.waypoints[mission.index];
    writeField(p.missionBearing,'hidden',!(target && !mission.complete && scenario.id !== 'precision'));
    if (mission.complete) task = this.text('임무 완료', 'Mission complete');
    else if (mission.test_phase === 'failed' && mission.failure_reason) {
      const reasons = {collision:['충돌','Collision'], unexpected_ground:['예기치 않은 접지','Unexpected ground contact'],
        pad_miss:['정차 위치 오차 1 m 초과','Parking error exceeds 1 m'], low_battery:['배터리 부족','Battery reserve reached'],
        insufficient_range:['출발 보류, 착륙 예비량 포함 항속 부족','Held at departure, insufficient range with landing reserve'],
        departure_unstable:['출발 패드 대기 조건 이탈','Departure standby outside limits'],
        attitude_limit:['롤 또는 피치 90° 도달','Roll or pitch reached 90°'],
        phase_timeout:['단계 시간 초과','Phase timed out']};
      const reason = reasons[mission.failure_reason] ?? ['원인 미상','Unknown cause'];
      const failedAt = TEST_PHASES[mission.failed_stage];
      task = [failedAt && this.text(...failedAt), this.text(...TEST_PHASES.failed), this.text(...reason)].filter(Boolean).join(', ');
      const {required_ah, available_ah} = mission.metrics ?? {};
      if (mission.failure_reason === 'insufficient_range' && [required_ah, available_ah].every(Number.isFinite)) {
        task = this.text(`출발 보류, 예비량 포함 ${required_ah.toFixed(2)} Ah 필요, 잔량 ${available_ah.toFixed(2)} Ah`,
          `Departure held, ${required_ah.toFixed(2)} Ah required with reserve, ${available_ah.toFixed(2)} Ah available`);
      }
    } else if (TEST_PHASES[mission.test_phase]) {
      task = this.text(...TEST_PHASES[mission.test_phase]);
      if (mission.departure_guidance === 'into_wind') task += ', ' + this.text('바람을 향해 기수 정렬', 'Aligning into wind');
      if (mission.departure_guidance === 'join_route') task += ', ' + this.text('전진하며 항로 합류', 'Joining the route in forward flight');
      if (this.seoulOperation && target && mission.test_phase === 'route_cruise') {
        task += ', ' + this.text(target.label, target.label_en);
        if (target.arc) {
          const radialError = Math.hypot(state.north_m - target.arc.north_m, state.east_m - target.arc.east_m) - target.arc.radius_m;
          task += ', ' + (target.arc.sweep_deg > 0 ? this.text('우선회', 'Right') : this.text('좌선회', 'Left')) +
            ' ' + Math.abs(target.arc.sweep_deg) + '°, R ' + Math.round(target.arc.radius_m) + ' m, ' +
            this.text('반경 오차 ', 'Radius error ') + num(radialError, 1) + ' m';
        }
      }
    }
    else if (state.departure_assist_end_reason === 'missed_gate') task = this.text(
      '경유점 놓침, 수동 비행', 'Waypoint missed, manual flight');
    else if (mission.photo_ready) task = this.text('촬영 구도 확보, C 촬영', 'Framing ready, C for photo');
    else if (scenario.id === 'precision' && mission.precision_outbound) task = this.text('이륙점 복귀 후 착륙', 'Return to home and land');
    else if (target && scenario.id !== 'precision') {
      const distance = Math.hypot(target.north_m - state.north_m, target.east_m - state.east_m);
      task = this.text('지점 ', 'Point ') + (mission.index + 1) + ' / ' + count + ', ' +
        num(distance, 0) + ' m, ' + this.text('목표 고도 ', 'Target altitude ') + target.altitude_m + ' m';
    }
    if (!task && scenario.id === 'free') task = this.fieldNotice(state);
    write(p.missionTask, task);
    writeField(p.missionTask,'hidden',!task);
    // A free flight asks for nothing: its card stands there only while it has something to say.
    writeField(p.mission,'hidden',scenario.id === 'free' && !task);
    if (!p.missionBearing.hidden) {
      const inPhotoArea = scenario.id === 'photo' &&
        Math.hypot(target.north_m - state.north_m, target.east_m - state.east_m) < 18;
      const point = inPhotoArea ? scenario.subject : target;
      const dx = point.north_m - state.north_m, dy = point.east_m - state.east_m;
      const bearing = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      let guidance = this.text('경유점 방위 ', 'Waypoint bearing ') + num(bearing, 0) + '°';
      if (inPhotoArea) {
        const elevation = Math.atan2(point.height_m - state.altitude_m, Math.hypot(dx, dy)) * 180 / Math.PI;
        guidance = this.text('촬영 방향 ', 'Camera heading ') + num(bearing, 0) + '°, ' +
          this.text('카메라 각도 ', 'Camera tilt ') + num(elevation, 0) + '°';
      }
      write(p.missionBearing, guidance);
    }
  }

  paintSensors(state) {
    const samples = state.sensors ?? {}, values = this.panel.sensorValues;
    const {imu, gps, barometer, magnetometer, rangefinder} = samples;
    write(values.imu, imu ? vectorText(imu.specific_force_mps2) + ' m/s²\n' +
      vectorText(imu.angular_velocity_radps, 3) + ' rad/s' : '—');
    write(values.gps, gps?.has_3d_fix ? num(gps.latitude_deg, 6) + '°, ' + num(gps.longitude_deg, 6) + '°\n' +
      num(gps.altitude_m) + ' m MSL' : this.text('위치 고정 대기', 'Waiting for fix'));
    write(values.barometer, barometer ? num(barometer.pressure_pa / 100) + ' hPa, ' + num(barometer.altitude_m) + ' m' : '—');
    write(values.magnetometer, magnetometer ? vectorText(magnetometer.field_body_ut) + ' μT\n' + num(magnetometer.heading_deg) + '°' : '—');
    write(values.rangefinder, rangefinder?.valid ? num(rangefinder.distance_m, 2) + ' m' :
      rangefinder ? this.text('측정 범위 밖', 'Out of range') : '—');
    write(values.rotor, vectorText(state.rotors_rpm, 0) + ' rpm');
    if (this.conventional) {
      const loads = state.runway_loads;
      write(values.surfaces, loads
        ? vectorText([loads.aileron_deg, loads.elevator_deg, loads.rudder_deg]) + '°' : '—');
      write(values.forces, loads ? vectorText([loads.thrust_n, loads.normal_n]) + ' N' : '—');
      write(values.wheels, loads
        ? vectorText([Math.hypot(loads.longitudinal_n, loads.lateral_n), loads.grip_n]) + ' N' : '—');
    }
  }

  // The minimap's glass follows the theme (drone_studio.css), so its drawing does as well.
  get minimapInk() {
    return this.document.documentElement.dataset.theme === 'light' ? MINIMAP_INK.light : MINIMAP_INK.dark;
  }

  minimapBackground(site, path, size, range, position) {
    const old = this.minimapBase, ink = this.minimapInk;
    if (old && old.site === site && old.path === path && old.canvas.width === size && old.range === range && old.ink === ink) return old.canvas;
    const canvas = old?.canvas ?? this.document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d'), mid = size / 2;
    ctx.strokeStyle = ink.ring;
    for (const r of [.5, 1]) {
      ctx.beginPath(); ctx.arc(mid, mid, (mid - 13) * r, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.strokeStyle = ink.cross;
    ctx.beginPath(); ctx.moveTo(mid, 19); ctx.lineTo(mid, size - 13);
    ctx.moveTo(13, mid); ctx.lineTo(size - 13, mid); ctx.stroke();
    ctx.fillStyle = ink.north; ctx.font = '600 11px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('N', mid, 16);
    ctx.fillStyle = ink.building;
    for (const building of site.buildings ?? []) {
      ctx.beginPath();
      building.footprint.forEach(([n, e], i) => i ? ctx.lineTo(...position(n, e)) : ctx.moveTo(...position(n, e)));
      ctx.closePath(); ctx.fill();
    }
    if (site.runway) {
      const {length_m: length, width_m: width} = site.runway;
      ctx.fillStyle = ink.runway;
      ctx.beginPath();
      ctx.moveTo(...position(...runwayPoint(site, 0, -width / 2)));
      ctx.lineTo(...position(...runwayPoint(site, length, -width / 2)));
      ctx.lineTo(...position(...runwayPoint(site, length, width / 2)));
      ctx.lineTo(...position(...runwayPoint(site, 0, width / 2)));
      ctx.closePath(); ctx.fill();
    }
    if (path?.length) {
      ctx.save();
      ctx.strokeStyle = ink.path;
      ctx.lineJoin = 'round';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(...position(path[0][0], path[0][1]));
      for (const [north, east] of path.slice(1)) ctx.lineTo(...position(north, east));
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = ink.home;
    ctx.strokeRect(mid - 3.5, mid - 3.5, 7, 7);
    this.minimapBase = {canvas, site, path, range, ink};
    return canvas;
  }

  paintMinimap(state) {
    const canvas = this.panel.minimap, ctx = canvas.getContext('2d');
    const size = canvas.width, mid = size / 2;
    const site = this.config.site;
    const range = Math.max(site.runway ? site.runway.length_m + 16 : 118, Math.ceil(state.distance_m / 70) * 76);
    const scale = (mid - 13) / range;
    const position = (n, e) => [mid + scale * e, mid - scale * n];
    const path = this.scenario.departure_paths?.[this.modelId];
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(this.minimapBackground(site, path, size, range, position), 0, 0);
    const waypoint = this.scenario.waypoints[state.mission?.index ?? 0];
    const ink = this.minimapInk;
    if (waypoint) {
      ctx.fillStyle = ink.waypoint;
      ctx.beginPath(); ctx.arc(...position(waypoint.north_m, waypoint.east_m), 3.3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.save();
    ctx.translate(...position(state.north_m, state.east_m));
    ctx.rotate(state.heading_deg * Math.PI / 180);
    ctx.fillStyle = ink.aircraft; ctx.strokeStyle = ink.aircraftEdge; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(5.5, 5); ctx.lineTo(0, 2); ctx.lineTo(-5.5, 5);
    ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
  }

  async takePhoto() {
    if (!this.running || this.capturing || !this.scene.pose) return;
    this.capturing = true;
    if (this.view !== 'fpv') this.showFeed();
    try {
      const state = this.state;
      const socket = this.socket;
      const frame = this.frameId;
      const {blob, width, height} = await this.scene.photograph(state, Boolean(this.media.recorder));
      if (!this.active) return;
      this.media.save(blob, 'photo', state, {width, height});
      if (this.socket === socket) this.action('photo', frame);
      // The shutter is heard as the picture is taken, with the flash.
      this.cue('ui.shutter');
      if (!this.scene.reducedMotion) this.panel.flash.animate([{opacity: .82}, {opacity: 0}], {duration: 245});
      this.say(this.text('촬영함에 사진 저장', 'Photo saved to Media'));
    } catch (error) {
      if (this.active) this.fail(error, this.text('사진 저장 실패', 'Photo not saved'));
    } finally {
      this.capturing = false;
    }
  }

  async toggleRecording() {
    if (!this.running || !this.scene.pose) return;
    if (this.media.recorder) {this.cue('ui.off'); this.media.stop(); return;}
    // The picture is recorded from the camera, and its stop button is in the camera's panel.
    this.showFeed();
    if (this.scene.feed.canvas.clientWidth === 0) {
      await this.scene.feedShown();
      if (!this.running || this.media.recorder) return;
    }
    const p = this.panel, viewer = this.scene.feed;
    const scale = viewer.resolutionScale, display = this.scene.displays?.[1];
    const restorePreview = () => {
      if (display) display.setCapture();
      else viewer.resolutionScale = scale;
      viewer.forceResize();
    };
    try {
      if (display) display.setCapture(960, 4);
      else viewer.resolutionScale = Math.min(4, Math.max(scale, 960 / Math.max(1, viewer.canvas.clientWidth)));
      this.media.start(this.scene.cameraCanvas(), this.state, saved => {
        if (this.active && this.scene?.feed === viewer) {
          restorePreview();
          p.recMark.hidden = true;
          p.video.textContent = this.text('녹화', 'Record');
          this.root.dataset.recording = 'false';
          this.chooseView(this.view);
          this.action('record', false);
          this.say(saved ? this.text('촬영함에 영상 저장', 'Video saved to Media') :
            this.text('녹화 파일 저장 실패', 'Video not saved'), !saved);
        }
      });
      p.recMark.hidden = false;
      p.video.textContent = this.text('녹화 정지', 'Stop recording');
      this.root.dataset.recording = 'true';
      this.chooseView(this.view);
      this.action('record', true);
      this.cue('ui.on');
    } catch (error) {
      restorePreview();
      this.fail(error, this.text('녹화 시작 실패', 'Recording not started'));
    }
  }

  // The count beside the gallery's button.
  paintGalleryCount() {
    if (this.panel.gallery) this.setTool(this.panel.gallery, this.text('촬영함', 'Media') + ' ' + this.media.items.length, this.text('촬영함', 'Media gallery'));
  }

  paintGallery() {
    const list = this.panel.galleryContents;
    if (!this.media.items.length) {
      list.replaceChildren(this.el('p', 'drs-empty', this.text('사진과 영상 없음', 'No photos or videos')));
      return;
    }
    const items = this.media.items.map(item => {
      const card = this.el('article', 'drs-media-item');
      const media = this.el(item.kind === 'photo' ? 'img' : 'video');
      media.src = item.url;
      if (item.kind === 'video') media.controls = true;
      else media.alt = this.text((this.family === 'vdt' ? '기체' : '드론') + ' 카메라 사진', 'Onboard camera photo');
      const download = this.el('a', 'adt-btn adt-btn--s', this.text('다운로드', 'Download'));
      download.href = item.url; download.download = item.name;
      const caption = this.el('div', 'drs-media-caption');
      caption.append(this.el('span', null, elapsed(item.time) + ', ' + num(item.altitude) + ' m, ' +
        item.width + ' × ' + item.height), download);
      card.append(media, caption);
      return card;
    });
    list.replaceChildren(...items);
  }

  say(message, error = false, detail = '') {
    clearTimeout(this.noticeTimer);
    this.panel.notice.hidden = false;
    this.panel.notice.textContent = message;
    this.panel.notice.title = detail;
    this.panel.notice.dataset.error = String(error);
    this.noticeTimer = this.window.setTimeout(() => {this.panel.notice.hidden = true;}, 3600);
  }

  // A failure is said in one short line of the page's language; a script's own words go to the tooltip.
  fail(error, fallback) {
    const english = this.language === 'en';
    // A script that says its failure in Korean may carry the English beside it (message_en); the page's phrasebook knows
    // the server's refusals.
    const given = String((english && error?.message_en) || error?.message || '');
    const message = english ? interiorText(given) : given;
    const own = english ? message !== given : /[가-힣]/.test(message);
    this.say(own ? message : fallback, true, own ? '' : message);
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.window.aerodtFrameProbe?.idle();
    this.display?.destroy();
    this.display = null;
    this.instruments?.close();
    this.events.abort();
    this.swap?.abort();
    this.swap = null;
    this.previewFailed = false;
    this.panel.swap.hidden = true;
    this.panel.map.removeAttribute('aria-busy');
    this.window.cancelAnimationFrame(this.animation);
    clearTimeout(this.noticeTimer);
    if (this.caseTimer) {this.window.clearTimeout(this.caseTimer); this.caseTimer = null;}
    for (const dialog of this.root.querySelectorAll('dialog[open]')) dialog.close();
    this.endFlight();
    this.sound.close();
    // A 동시 접속 seat stays while the room is only put aside; the others are drawn again when it comes back.
    this.scene?.destroy();
    this.scene = null;
    hideCredits(this.document, this.pageKey);
    this.panel.notice.hidden = true;
    this.panel.recMark.hidden = true;
    this.panel.video.textContent = this.text('녹화', 'Record');
    this.root.dataset.recording = 'false';
    this.paintPanels();
  }

  destroy() {
    this.flightMenus?.close();
    this.deactivate();
    this.togetherLink?.close();
    this.sticks?.destroy();
    this.sticks = null;
    this.stopSoundWatch?.();
    this.instruments?.close();
    this.media.destroy();
    this.panels?.destroy();
    this.panels = null;
    for (const node of this.frameNodes ?? []) node.remove();
    this.frameNodes = [];
    this.root?.remove();
  }
}
