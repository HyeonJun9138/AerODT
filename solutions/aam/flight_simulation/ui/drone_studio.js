import {workspaceUrl} from '../../../../platform/web/shell/simulation_workspace.js';
import {updateReadout as write, updateField as writeField} from '../../../../platform/web/dom_builder.js';
import {button, dialogWindow, empty, line, picker, segmented, slider, toggle} from '../../../../platform/web/design_system/parts.js';
import {PageBar} from '../../../../platform/web/shell/page_bar.js';
import {moreRows, stageTools} from '../../../../platform/web/shell/stage_tools.js';
import {isStageOnly} from '../../../../platform/web/shell/stage_only.js';
import {go} from '../../../../platform/web/shell/route.js';
import {FlightStrip} from '../../../../platform/web/shell/flight_strip.js';
import {choiceWord, sceneLookSetting, storedLook, weatherDialog} from '../../../../platform/web/scene_look_settings.js';
import {DEFAULT_SCENE_LOOK, SCENE_SEASONS, SCENE_STYLES, SCENE_TIMES, SCENE_WEATHER, sceneLook, skyConditions} from '/visualization/scene_look.js';
import {FramePace} from '/visualization/frame_pace.js';
import {FLIGHT_QUALITY} from './drone_weather.js';
import {skyReadout, weatherReadout} from '../../../../platform/web/shell/weather_card.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';
import {fadeView, viewCue, viewVeil} from '../../../../platform/web/shell/view_change.js';
import {hideCredits, showCredits} from '../../../../platform/web/shell/scene_credits.js';
import {soundCue} from '../../../../platform/web/shell/sound/cue.js';
import {SOUND_ITEMS, droneLevels, soundSettingsOf} from '../../../../platform/web/shell/sound/sound_settings.js';
import {viewSettingsOf} from '../../../../platform/web/view_settings.js';
import {offerViewSettings} from '../../../../platform/web/view_settings_window.js';
import {displayRows} from '../../../../platform/web/map_marks.js';
import {FLIGHT_WIND_PROFILES, windOf, windRow} from '../../../../platform/web/wind_setting.js';
import {runwayPoint} from '/visualization/drone_campus.js';
import {helpWindow} from '../../../../platform/web/shell/flight_help.js';
import {batteryLevel} from '../../../../platform/web/flight_readouts.js';
import {paintVdtDisplays} from './vdt_panel_displays.js';
import {bindFlightTerminal, terminalRow} from './flight_terminal.js';
import {FlightKeyboard, canResumeVdtLanding, fineKey, movementKey} from './drone_controls.js';
import {KeyHints} from './key_hints.js';
import {rememberFlight} from './mission/flight_log.js';
import {TouchSticks, prefersTouch, HOVER_MARKS, WING_MARKS} from '../../../../platform/web/shell/touch_sticks.js';
import {openVdtFlightSocket} from './vdt_flight_socket.js';
import {gateTakeoff} from './vdt_gate_controls.js';
import {RETURN_PHASES, roomStrip} from './room_strip.js';
import {RoomWindow} from './room_window.js';
import {RoomPanel} from './room_panel.js';
import {TogetherLink} from './together_link.js';
import {PeerAircraft, peerStatus} from './peer_aircraft.js';
import {OwnName} from './flight_names.js';
import {FlightTimeline} from './flight_timeline.js';
import {PanelAngles, hingePanels} from './panel_angles.js';
import {DroneScene} from './drone_scene.js';
import {FlightMedia} from './drone_media.js';
import {VdtInstruments, TEST_PHASES, TILT_LIMITS} from './vdt_instruments.js';
import {REASONS, SIGHT_LEVELS} from '/visualization/drone_sight.js';
import {FLIGHT_KEYS, FLIGHT_STATES, FLIGHT_VIEWS, flightViews, viewKey, viewRows} from '/visualization/flight_views.js';
import {DroneSound} from '/visualization/drone_sound.js';
import {GROUND_FOV_DEG, GROUND_FOV_MAX, GROUND_FOV_MIN, GROUND_FOV_STEP, ORBIT_LIMIT_DEG, VDT_FOV_MIN, VDT_FOV_MAX,
  clampGroundFov, wheelAngle, wheelPixels, readChaseWay, saveChaseWay} from '/visualization/drone_view_angle.js';
import {TouchHand} from '/visualization/touch_hand.js';
import {WATCH} from '/visualization/watch_view.js';
import {SEAT, SEAT_LENS_KEY, cabinPlaces, clampLens, freeMiddle} from '/visualization/cockpit_camera.js';
import {ViewCapture, saveFile} from '/visualization/view_capture.js';
import {pilotSounds} from '/visualization/neighbour_sounds.js';
import {doorShare} from '/visualization/cabin_passengers.js';

import {flightCatalogUrl} from './flight_choices.js';
// One press of the buttons for the distance, as on the map (app.js zoom-in).
const ZOOM_STEP = 1.1;
const FLIGHT = '/api/v1/drone/flight';
const STYLE = new URL('./drone_studio.css', import.meta.url).href;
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
const VIEW_KEPT = 'aerodt.room.view';
const PILOT_MARKS = {taxi:TAXI_MARKS, hover:HOVER_MARKS, cruise:WING_MARKS, vdtCruise:WING_MARKS, fixed:WING_MARKS, runway:WING_MARKS};
const OTHER_KEYS = [
  ...FLIGHT_KEYS.filter(row => ['height', 'fine', 'pause', 'photo', 'film'].includes(row.id))
    .map(row => [row.keys.join(' '), row.vertical.map(word => word.ko).join(', '), row.vertical.map(word => word.en).join(', ')]),
];
// The minimap's drawing on its glass, one set a theme: rings, the cross, N, buildings, the runway, the planned path,
// home, the next waypoint and the aircraft with its edge.
const MINIMAP_INK = {
  dark: {ring: '#40545e', cross: '#344752', north: '#c0d7df', building: '#4e6b74', runway: '#73838a', path: '#679fae',
    home: '#45bdf2', waypoint: '#ecd497', aircraft: '#6fcbf5', aircraftEdge: '#152831'},
  light: {ring: '#bfcad1', cross: '#d3dbe0', north: '#3f505d', building: '#a9b8c1', runway: '#8b989f', path: '#3f87a6',
    home: '#0b6fb8', waypoint: '#b07a12', aircraft: '#0b6fb8', aircraftEdge: '#ffffff'}
};
const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Space']);
// Nothing is written as minus nought.
const num = (n, digits = 1) => Number.isFinite(n) ? n.toFixed(digits).replace(/^-(0(\.0*)?)$/, '$1') : '—';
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

// The marks of the map's list 시각화 (platform/web/map_marks.js) a flight room can draw: names and lights of the
// vertiports, the flown path, and the names of the others where several fly.
const ROOM_MARKS = ['portLabels', 'lights', 'routes', 'routeLabels', 'labels', 'paths'];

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
const VDT_GROUND_FOV_KEY = 'aerodt.vdt.groundFov', PILOT_FOV_KEY = SEAT_LENS_KEY;
// A press of 높이기 or 낮추기 of the outside camera, as on the map (globe.js adjustFollowHeight).
const ANGLE_STEP_DEG = 5;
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
  if (batteryLevel(state.battery_pct) === 'critical' && !once.battery) {once.battery = true; cues.push(['ntf.caution', {}]);}
  return cues;
}

export class DroneStudio {
  constructor({document = globalThis.document, window = document.defaultView, host, family = 'multirotor', prepared, initialModel, onConfigure}) {
    Object.assign(this, {document, window, host, family, prepared, onConfigure});
    this.language = readHomeLanguage(window.localStorage);
    this.panel = {};
    this.keyboard = new FlightKeyboard(window, (input,touch) => {if (this.scene) this.scene.stick = input; this.send({type: 'input', input},touch);},
      {family,confirmTouch:()=>this.sticks?.confirm()});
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
    this.instrumentUnits = 'aviation';
    // What was chosen about the picture and the wind, on whichever page (platform/web/view_settings.js).
    this.viewSet = viewSettingsOf(document, this.storage);
    this.look = storedLook({settings: this.viewSet, normalize: sceneLook, defaults: DEFAULT_SCENE_LOOK});
    this.stopViewWatch = this.viewSet.watch((_value, changed) => this.followChoices(changed));
    this.groundFovKey = family === 'vdt' ? VDT_GROUND_FOV_KEY : FOV_KEY;
    this.fov = readFov(window.localStorage, this.groundFovKey, value => clampGroundFov(value, family === 'vdt'));
    this.pilotFov = readFov(window.localStorage, PILOT_FOV_KEY, clampLens);
    this.sound = new DroneSound({window});
    // The page's one set of sound settings (shell/sound/sound_settings.js): this studio's switch and levels are
    // that set's, and the engine is given its share of them.
    let kept = null;
    try {kept = window.localStorage ?? null;} catch {kept = null;}
    this.soundSet = soundSettingsOf(document, kept);
    this.sound.apply(droneLevels(this.soundSet.value));
    this.stopSoundWatch = this.soundSet.watch(() => {this.sound.apply(droneLevels(this.soundSet.value));});
    // Who sits in the cabin and what the aircraft is called was said in 임무 생성.
    this.mission = initialModel?.modelId ? initialModel : prepared?.mission ?? null;
    this.passengers = this.mission?.passengers ?? null;
    this.craft = this.mission?.name ? {id: this.modelId, exterior: this.exterior, name: this.mission.name} : null;
    this.lastHud = 0;
    // Thirty pictures a second at most (frame_pace.js); input is still read on every refresh.
    this.pace = new FramePace();
    this.lastWeather = -Infinity;
    this.sight = new ViewCapture({document, window});
    this.media = new FlightMedia(window, () => {
      if (this.gallery?.root.open) this.paintGallery();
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

  // Whether the aircraft's own camera is drawn beside the flight (and, in its own view, as the scene).
  get feedOpen() { return this.small ? this.small.kind === 'camera' : true; }

  text(ko, en) { return this.language === 'en' ? en : ko; }
  // The model base writes the aircraft of the KP-2 line without its hyphen.
  label(record, key = 'name') { return (this.language === 'en' ? record[key + '_en'] ?? record[key] : record[key])?.replace?.(/\bKP2([A-C])\b/g, 'KP-2$1'); }
  // A time of day or a weather of the shared sky table, in the page's language.
  controlId(name) { return (this.conventional ? 'runway-' : 'drone-') + name; }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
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
    const unavailable = this.text('기체 목록 불러오기 실패, 잠시 뒤 다시 시도',
      'The aircraft list is unavailable. Please try again in a moment.');
    let catalog;
    try {
      const response = await this.window.fetch(request, {signal: this.window.AbortSignal.timeout(12000)});
      // A place remembered from an earlier list and no longer offered: the home field.
      if (response.status === 404 && site) return this.loadCatalog(null);
      catalog = response.ok ? await response.json() : null;
    } catch (error) {
      if (error.name === 'TimeoutError') throw setupError(this.text('기체 목록 응답 시간 초과, 다시 시도',
        'The aircraft list timed out. Please try again.'), error);
      if (error.name === 'SyntaxError') throw setupError(unavailable, error);
      throw setupError(this.text('기체 목록 받기 실패, 연결 확인 뒤 다시 시도',
        'Check your connection and try loading the aircraft list again.'), error);
    }
    if (!catalog?.site || !Array.isArray(catalog.models) || !catalog.models.length) throw setupError(unavailable);
    catalog.models.forEach(hingePanels);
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
        throw setupError(this.text('선택한 기체 없음, 작업 목록에서 다른 기체 선택',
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
      this.scene.peers.names = this.viewSet.value.marks.all && this.viewSet.value.marks.labels;
      this.scene.peers.update(packet, this.window.performance.now());
    }
    this.paintTogether();
  }

  // What the plate over one's own aircraft says, in the words of the map: whose hand flies it, or what it is doing.
  ownPlate() {
    const name = this.togetherLink?.seat?.nickname || this.label(this.model);
    return this.manualVdt ? '내 조종 ' + name : name + '\n' + peerStatus({grounded: this.state?.grounded ?? true});
  }

  // The pilots in the room, one's own name first, in the panel; how many of them beside the page's name.
  paintTogether() {
    if (!this.side) return;
    this.side.setPilots([this.togetherLink?.seat?.nickname, ...(this.togetherNames ?? [])].filter(Boolean), this.togetherCount == null);
    this.paintNote();
  }

  // `onProgress(share)`: how much of what the studio will show is in, 0 to 1, for the loading screen.
  async prepare(onProgress) {
    const signal=this.events.signal;
    if (this.graphicsLost) throw setupError(this.graphicsMessage());
    if(this.manualVdt){
      this.padReady=false;
      if(this.panel.map)this.panel.map.dataset.assembling='true';
      this.paintReadiness();
    }
    try {
      await this.scene.prepare({signal, feed: this.feedOpen || this.view === 'fpv',
        onPad:ready=>{if(this.manualVdt&&!signal.aborted&&this.panel.map)this.panel.map.dataset.assembling=String(!ready);},
        onProgress:(share,ready)=>{
          if(signal.aborted)return;
          onProgress?.(share,ready);
        }});
    } catch (error) {
      if (this.graphicsLost) throw setupError(this.graphicsMessage(), error);
      throw error;
    }
    if (this.graphicsLost) throw setupError(this.graphicsMessage());
    if(signal.aborted)return;
    this.padReady=true;
    if(this.panel.map)delete this.panel.map.dataset.assembling;
    this.paintReadiness();
    if(this.startAwaited)this.begin();
  }

  // Until the vertiport stands, the strip says that the flight is being made ready (room_strip.js).
  paintReadiness() { this.paintStrip(); }

  // Once the picture stands the flight begins by itself: the first case of a flight test, else the flight that was
  // set up in 임무 생성. Asked twice, it begins once.
  beginTest() { this.begin(); }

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

  // With passengers a flight begins on its stand, without them on the FATO; a flight with others always on its stand.
  get manualGate() {
    if (!(this.manualVdt || (this.family==='multirotor' && this.model?.aam_practice)) || !this.togetherLink && !this.cabinCount) return null;
    return this.config?.site?.manual_gate;
  }

  // One bar over the scene, one strip under it, the weather card at the upper right and one panel: DESIGN.md v3.
  build() {
    const p = this.panel, {document} = this, frame = this.host.studioFrame ?? null, say = this.say2 = (ko, en) => this.text(ko, en);
    const root = this.root = this.el('section', 'drs-studio');
    root.dataset.view = this.view;
    root.dataset.flight = 'setup';
    root.dataset.family = this.family;
    root.setAttribute('aria-label', this.conventional ? say('고정익 비행', 'Fixed-wing flight') : say('비행 시뮬레이션', 'Flight simulation'));
    // The scene: the field, and in the view of the aircraft's camera the camera's own picture over it.
    const stage = p.stage = this.el('div', 'drs-stage');
    p.map = this.el('div', 'drs-world');
    p.map.tabIndex = -1;
    p.picture = this.el('div', 'drs-picture');
    // Cesium writes each view's credits here; the boxes are listed in the frame's 출처 (shell/scene_credits.js).
    p.mapCredits = this.el('div', 'drs-cesium-credit drs-ground-credit');
    p.feedCredits = this.el('div', 'drs-cesium-credit drs-feed-credit');
    p.flash = this.el('div', 'drs-flash');
    p.viewFade = viewVeil(document);
    p.sightRing = this.el('div', 'drs-sight-ring');
    p.sightRing.hidden = true;
    p.swap = this.el('div', 'drs-swap');
    p.swap.setAttribute('role', 'status');
    p.swap.hidden = true;
    p.swapLabel = this.el('span');
    p.swap.append(p.swapLabel);
    stage.append(p.map, p.sightRing, p.picture, p.viewFade, p.swap);
    const bar = this.buildBar(frame);
    if (!frame) root.append(bar);
    root.append(stage);
    // Beside the frame's loader, which the frame takes away once the page is ready.
    this.host.append(root);
    frame?.scene?.();
    p.sight = this.buildSight();
    p.sensors = this.buildSensors();
    if (this.instruments) this.buildTransitionControls();
    const camera = this.buildCamera();
    this.hints = new KeyHints(document, stage, {say, storage: this.storage});
    this.small = new RoomWindow(document, stage, {say, storage: this.storage, onChange: kind => this.pictureChanged(kind), kinds: [
      {id: 'instruments', label: say('계기판', 'Instruments'), node: this.buildGlass()},
      {id: 'camera', label: say('카메라', 'Camera'), node: p.monitor, foot: camera},
      {id: 'chart', label: say('지도', 'Chart'), node: this.buildMinimap()}]});
    this.buildSky();
    this.conditions = weatherReadout(document, () => this.openWeather());
    p.conditions = this.conditions.button;
    p.conditions.classList.add('drs-conditions');
    stage.append(p.conditions, p.flash);
    p.help = this.buildHelp();
    root.append(p.help);
    this.gallery = dialogWindow(document, {title: say('촬영함', 'Media'), width: '760px', className: 'drs-media'});
    p.galleryContents = this.gallery.body;
    this.strip = new FlightStrip(document, stage, {say, id: this.controlId('strip')});
    // A mouse or touch press gives the keys back to the flight; Tab and Enter keep their place.
    this.strip.root.addEventListener('click', event => {
      if (event.detail > 0 && this.running && !event.target.closest('[aria-haspopup]')) p.map.focus({preventScroll: true});
    });
    this.side = new RoomPanel(this, stage);
    this.paintInputMode();
    this.chaseStyle = readChaseWay(this.storage);
    this.chooseView(this.view);
    this.updateSetup();
    this.paintLook();
    this.paintWind();
    this.paintBar();
    this.paintTogether();
    this.paintStrip();
  }

  // The bar of the frame, or one of the room's own where there is no frame (a bare host) or a room stands inside
  // another page (the flight of the KP-2 line, whose page lends it two slots).
  buildBar(frame) {
    const views = frame?.views ?? this.el('div', 'drs-bar__views'), tools = frame?.tools ?? this.el('div', 'drs-bar__tools');
    this.frame = frame;
    this.ownBar = !frame?.bar || frame.bar.tools !== frame.tools;
    this.bar = this.ownBar ? new PageBar({document: this.document, views, tools}) : frame.bar;
    // In the two slots of another page this bar is the one in sight: it gives way when the line runs out (BarFit).
    if (this.ownBar && frame?.bar) frame.bar.guest = this.bar;
    const header = this.el('header', 'drs-bar');
    if (!frame) header.append(views, tools);
    this.buildFilmSign();
    if (!this.test) {
      frame?.back?.(this.text('임무 생성', 'New flight'), () => this.leave());
      frame?.guard?.(() => this.leaveQuestion());
      frame?.title?.(this.prepared?.together ? this.text('동시 접속 비행', 'Flying together') : this.text('자유 비행', 'Free flight'));
    }
    return header;
  }

  async selectSite(id) {
    if (this.siteId === undefined) return false;
    if (id === this.config.site.id) return true;
    if (this.socket) return false;
    const loaded = await this.loadCatalog(id);
    if (loaded.site.id !== id) {
      throw setupError(this.text('선택한 장소 없음, 다른 장소 선택', 'That place is no longer available. Choose another.'));
    }
    const active = this.active;
    if (active) this.deactivate();
    this.result = null;
    this.config = loaded;
    this.siteId = id;
    savePlace(this.window.localStorage, id);
    if (!loaded.scenarios.some(item => item.id === this.scenarioId)) this.scenarioId = 'free';
    this.minimapBase = null;
    this.updateSetup();
    this.paintWind();
    if (active) this.activate();
    return true;
  }

  // What the list 표시 keeps of the strip. The camera's own view is a picture alone.
  paintFlightDisplays() {
    if (!this.strip) return;
    writeField(this.strip.readBox, 'hidden', this.viewSet.value.panes.metrics === false && !this.result);
    const seat = this.view === 'pilot' && Boolean(this.physicalCockpit);
    this.root.dataset.seat = String(seat);
    if (seat && this.small.kind && this.small.kind !== 'camera' || this.view === 'fpv' && this.small.kind === 'camera') this.small.show(null);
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

  // What a flight has to set, in the application's one settings window, tab 조종: how quickly the aircraft answers, and the
  // circles for the thumbs. A field with one aircraft has no others to turn down.
  buildSettings() {
    const {document} = this, parts = this.lookControl.parts, say = this.say2;
    const names = {cinema: ['부드럽게', 'Soft'], normal: ['보통', 'Normal'], sport: ['민감하게', 'Quick']};
    this.modePart = segmented(document, {label: say('조종 감도', 'Response'), value: this.mode,
      items: Object.keys(this.config.modes ?? {}).map(id => ({id, label: names[id] ? say(...names[id]) : this.label(this.config.modes[id])})),
      onChange: id => {if (this.running) this.action('mode', id); else this.mode = id;}});
    this.touchPart = toggle(document, {label: say('터치 스틱', 'Touch sticks'), value: this.touchMode, onChange: () => {this.toggleTouch();}});
    this.settings = offerViewSettings(document, {
      environment: parts.environment, graphics: [parts.graphics],
      control: this.test ? [] : [...(this.conventional ? [] : [line(document, say('조종 감도', 'Response'), this.modePart.root)]), this.touchPart.root],
      sound: SOUND_ITEMS.map(([key]) => key).filter(key => key !== 'traffic'),
      opened: () => {this.releaseKeys();},
    });
  }

  // What was chosen on another page, or in a window of this one, is drawn here.
  followChoices(changed) {
    if (changed.includes('buildings')) this.scene?.setBuildings(this.viewSet.value.buildings);
    if (changed.includes('marks') || changed.includes('names')) this.paintMarks();
    if (changed.includes('panes')) this.paintFlightDisplays();
    if (changed.includes('wind') && !this.socket && !this.test) {this.windEdit = null; this.paintWind();}
  }

  paintMarks() {
    const {marks, names} = this.viewSet.value;
    this.scene?.setMarks({...marks, ...(marks.all ? {} : Object.fromEntries(ROOM_MARKS.map(key => [key, false])))}, (names?.percent ?? 100) / 100);
  }

  openWeather() {
    this.releaseKeys();
    this.weatherPanel.open(this.panel.conditions);
    this.paintWind();
  }

  // ---- the sky: time of day, weather and wind, the rows of every page (scene_look_settings.js), behind the weather card
  buildSky() {
    const control = sceneLookSetting({
      document: this.document, settings: this.viewSet, language: this.language,
      choices: {style: SCENE_STYLES, time: SCENE_TIMES, weather: SCENE_WEATHER, season: SCENE_SEASONS, quality: FLIGHT_QUALITY},
      normalize: sceneLook, defaults: DEFAULT_SCENE_LOOK, conditions: skyConditions, apply: look => this.chooseLook(look),
    });
    this.lookControl = control;
    // The wind belongs with the weather.
    control.parts.environment.append(this.buildWind());
    this.buildSettings();
    this.weatherPanel = weatherDialog({document: this.document, control, home: this.settings.groups.environment, language: this.language});
    (this.document.body ?? this.root).append(this.weatherPanel.dialog);
  }

  chooseLook(look) {
    const before=this.look.quality;
    this.look = look;
    this.scene?.setLook(look);
    if (look.quality!==before) {
      const name=this.family==='vdt'?'vdt':this.conventional?'runway':'drone';
      this.window.aerodtFrameProbe?.qualityChanged?.(name,look.quality);
    }
    this.paintLook();
  }

  paintLook() {
    this.root.dataset.quality = this.look.quality ?? 'auto';
    this.skyReading=skyReadout(this.look, choiceWord(SCENE_TIMES[this.look.time], this.language) + ', ' +
      choiceWord(SCENE_WEATHER[this.look.weather], this.language), this.language);
    this.paintWeather(this.state);
  }

  // The card at the upper right: the sky, and the wind that blows at the aircraft (before a flight the one it leaves in).
  paintWeather(state) {
    if(!this.conditions||!this.skyReading)return;
    const measured=this.showConditions(state);
    const target=state?.wind_target??measured;
    if(this.windPending && target && sameWind(this.windPending,target))this.windPending=null;
    const why=this.windHeld(state);
    if(why!==this.windWhy){this.windWhy=why;this.paintWind();}
  }

  showConditions(state) {
    const measured=state?.vdt?.wind??state?.wind;
    const source=this.windless?this.text('화면만','Picture only'):this.text('비행에 적용','Used in flight');
    this.conditions.update(measured??this.windSetting(),this.skyReading,source,this.language,!measured);
    return measured;
  }

  // ---- the wind: what a flight starts in is one choice of every page (platform/web/wind_setting.js). A running flight
  // keeps displaying the measured wind while the pilot edits a new one, and a test's wind is the test's own.
  get wind() {
    return this.windEdit ?? windOf(this.viewSet.value.wind, {aam: this.airTaxi,
      from: Math.round((this.config.site.wind?.from_deg ?? 270) / 45) * 45 % 360});
  }

  // An air taxi waits for its flight in still air, one of 내 설계 as well; a small drone in a light wind.
  get airTaxi() {
    const model = this.model;
    return this.family === 'vdt' || Boolean(model?.aam_practice) || Boolean(model?.electric_design && model.mass_kg >= 300);
  }

  windSetting() {
    const {speed: speed_mps, from: from_deg, kind, intensity, seed} = this.wind;
    if (this.family === 'vdt') {
      if (kind === 'turbulence' && (this.prepared || this.socket)) return {speed_mps, from_deg, profile: kind, intensity: intensity ?? 'moderate', seed: seed ?? 0};
      return {speed_mps, from_deg, profile: kind === 'turbulence' ? 'steady' : kind};
    }
    const profiles=this.model?.wind_profiles;
    if (profiles) return {speed_mps, from_deg, profile: profiles.includes(kind) ? kind : 'steady'};
    return {speed_mps: this.model?.aam_practice ? 0 : speed_mps, from_deg};
  }

  // Set by a person: it blows at once. Before a flight it is the choice of every page.
  chooseWind(change) {
    const taken = this.windEdit, next = this.windEdit = {...this.wind, ...change};
    // What stands from the last flight is chosen with it; else only what was pressed, so that a direction set over a
    // small drone's own light wind makes no wind for the air taxis.
    if (!this.test) this.viewSet.set({wind: taken || this.socket ? {speed: next.speed, from: next.from, kind: next.kind} : change});
    this.paintWind();
    if (!this.socket || !this.state?.live_wind) return;
    // A number still being changed is sent once, when the hand rests.
    this.window.clearTimeout(this.windTimer);
    this.windTimer = this.window.setTimeout(() => this.applyWind(), 250);
  }

  useWind(target) {
    if(!Number.isFinite(target?.speed_mps)||!Number.isFinite(target.from_deg))return;
    this.windEdit={speed:Number(target.speed_mps.toFixed(6)),from:Number(target.from_deg.toFixed(6))%360,
      kind:target.kind??'steady',intensity:target.intensity??'moderate',seed:target.seed??0};
    this.paintWind();
  }

  applyWind() {
    this.windTimer=null;
    if(!this.socket||!this.state?.live_wind)return;
    const next=this.windSetting(), target=this.state.wind_target??this.state.vdt?.wind??this.state.wind;
    if(target&&sameWind(next,target))return;
    this.windPending=next;
    this.action('wind',next);
  }

  // The one row of the wind, under the weather. Only plants with time-varying wind can offer gusts.
  buildWind() {
    const vdt = this.family === 'vdt', varies = vdt || this.config.models?.some(item => item.wind_profiles?.length);
    const row = windRow({document: this.document, language: this.language, id: name => this.controlId('wind-' + name),
      kinds: varies ? [...FLIGHT_WIND_PROFILES, ...(vdt ? ['turbulence'] : [])] : [], intensity: vdt, change: change => this.chooseWind(change)});
    this.windEditor = {...row, turbulence: row.kind?.children[3]};
    if (vdt) this.windEditor.turbulence.hidden = !this.prepared;
    return row.row;
  }

  paintWind() {
    if (this.windEditor) {
      const {speed_mps: speed, from_deg: from, profile: kind, intensity} = this.windSetting(), why = this.windHeld();
      this.windEditor.paint({speed, from, kind, intensity}, {held: Boolean(why), why});
      if (this.windEditor.kind && this.family !== 'vdt') this.windEditor.kind.hidden = !this.model?.wind_profiles;
    }
    if (this.conditions && this.skyReading) this.showConditions(this.state);
    if(!this.socket)this.scene?.setWind(this.windSetting());
  }

  // ---- what the pilot sees of the drone with the naked eye (drone_sight.js): the panel's own part in the view 지상
  buildSight() {
    const p = this.panel, card = this.el('div', 'drs-sight');
    p.sightLevel = this.el('strong', 'drs-sight-level adt-chip', '—');
    const grid = this.el('dl', 'adt-kv');
    p.sightVlos = this.el('dd', 'drs-sight-vlos', '—');
    grid.append(this.el('dt', null, this.text('가시권', 'Line of sight')), p.sightVlos);
    p.sightValues = {};
    for (const [id, ko, en] of [['range', '거리', 'Range'], ['elevation', '고도각', 'Elevation'],
      ['size', '겉보기 크기', 'Apparent size'], ['contrast', '남은 대비', 'Contrast'], ['background', '배경', 'Background'],
      ['sun', '태양과의 각', 'From the sun']]) {
      const value = this.el('dd', null, '—');
      grid.append(this.el('dt', null, this.text(ko, en)), value);
      p.sightValues[id] = value;
    }
    p.sightReasons = this.el('p', 'drs-sight-reasons');
    card.title = this.text('조종자 눈높이 ', 'Pilot eye ') + num(this.config.site.pilot?.height_m ?? 1.6, 1) +
      this.text(' m, 시인성은 추정값', ' m, estimated visibility');
    card.append(p.sightLevel, grid, p.sightReasons);
    return card;
  }

  // The displays of the cockpit beside the flight, for an aircraft without a seat of its own and for a small screen.
  buildGlass() {
    const root=this.el('div','drs-glass-panel'), canvas=this.el('canvas');
    canvas.width=640; canvas.height=500;
    this.glass={canvas, page:'pfd', units:'aviation', next:0};
    const again=()=>{this.glass.next=0;};
    const pages=segmented(this.document,{size:'s',label:this.text('계기 화면','Display'),value:'pfd',
      items:[['pfd','PFD'],['nav','NAV'],['system','SYS'],['epu','RPM']].map(([id,label])=>({id,label})),onChange:id=>{this.glass.page=id;again();}});
    const units=segmented(this.document,{size:'s',label:this.text('계기 단위','Units'),value:'aviation',
      items:[{id:'aviation',label:'KT, FT'},{id:'si',label:'M/S, M'}],onChange:id=>{this.glass.units=id;again();}});
    const tabs=this.el('div','drs-glass-tabs');
    tabs.append(pages.root,units.root); root.append(canvas,tabs);
    return root;
  }

  paintGlass(state,time) {
    const glass=this.glass;
    if (!glass || this.small?.kind!=='instruments' || time<glass.next) return;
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

  // What the menu 시점 can set in the view in sight (/visualization/flight_views.js viewChoices): the map's pages answer
  // the same questions of theirs (platform/web/app.js mapViews).
  viewAdjust() {
    const orbit = () => this.scene?.chaseOrbit, head = () => this.scene?.pilotHead, altitude = () => this.scene?.pose?.altitude_m;
    const cabin = () => this.scene?.cockpitSeat?.profile;
    const seats = () => cabinPlaces(cabin()).map(place => place.id).filter(id => !['pilot', 'overhead', 'cabin'].includes(id));
    return {
      read: () => {
        const eye = head(), around = orbit();
        if (this.view === 'chase' && around) {
          const min = around.minimumElevation(altitude());
          return {sides: true, angle: {value: Math.max(min, around.targetElevation), min, max: ORBIT_LIMIT_DEG}};
        }
        if (this.view === 'pilot' && eye) {
          const places = cabinPlaces(cabin()).map(place => place.id), front = eye.place === 'pilot' || eye.place === 'overhead';
          return {
            looks: ['pilot', ...['overhead', 'cabin'].filter(id => places.includes(id)), ...(seats().length ? ['seat'] : [])],
            at: seats().includes(eye.place) ? 'seat' : eye.place,
            panels: front ? this.cabinDisplays : [], units: front && this.cabinDisplays?.length ? this.instrumentUnits : null,
            eye: front ? {value: eye.heightCm, min: -eye.limitCm, max: eye.limitCm} : null,
            lens: {value: this.seatFov, min: SEAT.min, max: SEAT.max},
          };
        }
        const glass = this.view === 'ground' && this.scene?.glass;
        if (glass) return glass.row && {lens: glass.row};
        if (this.view === 'ground') return {lens: {value: this.fov, min: this.family === 'vdt' ? VDT_FOV_MIN : GROUND_FOV_MIN, max: this.family === 'vdt' ? VDT_FOV_MAX : GROUND_FOV_MAX}};
        return null;
      },
      from: side => orbit()?.viewFrom(side),
      angle: steps => {
        if (steps) orbit()?.raise(steps * ANGLE_STEP_DEG, altitude());
        else orbit()?.settleBehind();
      },
      look: id => {
        // 승객석 pressed again is the next seat, as on the map.
        const all = seats(), place = id === 'seat' ? all[(all.indexOf(head()?.place) + 1) % all.length] : id;
        if (place === 'pilot' && head()?.place === 'pilot') this.lookAhead();
        else if (place) this.scene?.setSeat(place, this.window.performance.now());
      },
      panel: id => {
        if (this.scene?.cockpit) this.scene.cockpit.focus = null;
        this.framePanel(id);
        this.panel.map.focus({preventScroll: true});
      },
      units: id => this.setPanelUnits(id),
      eye: steps => {
        const eye = head();
        if (!eye) return;
        if (steps) eye.raise(steps);
        else eye.heightCm = 0;
      },
      lens: steps => {
        const seat = this.view === 'pilot';
        if (!seat && this.scene?.glass) return this.scene.glass.steps(steps);
        this.chooseFov(steps ? (seat ? this.seatFov : this.fov) + steps * GROUND_FOV_STEP : seat ? SEAT.fov : GROUND_FOV_DEG, seat ? 'pilot' : 'ground');
      },
    };
  }

  // 정면 and the Home key: in the seat the instruments and the horizon again, outside the aircraft from behind.
  lookAhead() {
    if (this.view === 'pilot') this.scene?.pilotHead?.lookAhead();
    else if (this.view === 'chase') this.scene?.chaseOrbit?.settleBehind();
    else if (this.view === 'top') this.scene?.overview?.();
    else if (this.view === 'ground') this.scene?.glass?.reset();
  }

  // Nearer or further: the wheel, two fingers and the buttons act on the view in sight.
  zoomView(factor) {
    if (this.view === 'chase') this.scene?.chaseOrbit?.zoom(factor);
    else if (this.view === 'top') this.scene?.overview?.(factor);
    else if (this.view === 'ground') this.scene?.glass?.turn(factor);
  }

  // The glass speaks aviation units or SI, on every page of this browser (cockpit_panel.js setUnits keeps the choice).
  setPanelUnits(units) {
    this.instrumentUnits = units === 'si' ? 'si' : 'aviation';
    if (this.scene) this.scene.instrumentUnits = this.instrumentUnits;
    this.scene?.cockpit?.panel?.setUnits?.(this.instrumentUnits);
  }

  // The first look into a seat whose panel lies low is wider than the angle kept (cockpit_camera.js firstLook).
  get seatFov() { return this.scene?.pilotHead?.fov || this.pilotFov; }

  chooseFov(degrees, view = 'ground', persist = true) {
    if (view === 'pilot') {
      const angle = clampLens(degrees);
      if (angle === this.seatFov) return;
      if (this.scene?.pilotHead) this.scene.pilotHead.fov = 0;
      this.pilotFov = angle;
      if (persist) saveFov(this.window.localStorage, PILOT_FOV_KEY, this.pilotFov);
      if (this.scene) this.scene.pilotFov = this.pilotFov;
      return;
    }
    const angle = clampGroundFov(degrees, this.family === 'vdt');
    if (angle === this.fov) return;
    this.fov = angle;
    saveFov(this.window.localStorage, this.groundFovKey, this.fov);
    this.scene?.setGroundFov(this.fov);
  }

  // Both observer views use their own saved angle. A forward wheel turn narrows the current view; over the aircraft it
  // brings the eye down, as on the map.
  // Left to the browser: Ctrl + wheel (its own zoom), an open dialog, a panel with something to scroll.
  wheel(event) {
    if (event.ctrlKey || (this.view !== 'ground' && this.view !== 'pilot')) return;
    for (let node = event.target; node && node !== this.root; node = node.parentElement) {
      if (node.localName === 'dialog') return;
      if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(this.window.getComputedStyle(node).overflowY)) return;
    }
    event.preventDefault();
    if (this.view === 'ground' && this.scene?.glass) {this.scene.glass.turn(Math.exp(wheelPixels(event.deltaY, event.deltaMode) * WATCH.wheel)); return;}
    const seat = this.view === 'pilot', current = seat ? this.seatFov : this.fov;
    const {degrees, rest} = seat ? wheelAngle(this.wheelRest, event.deltaY, event.deltaMode, SEAT.wheel)
      : wheelAngle(this.wheelRest, event.deltaY, event.deltaMode);
    this.wheelRest = rest;
    if (degrees) this.chooseFov(current + degrees, this.view);
  }

  bindViewInput(signal) {
    // `pans`: the pointers that move the chase orbit's centre (right or middle button, or Shift with the left).
    const surface = this.panel.map, points = new Map(), pans = new Set();
    let pinchSpan = 0, pinchFov = 0;
    // Two fingers: how much nearer is the map's own hand (touch_hand.js), taken a picture at a time (draw).
    const fingers = this.fingers = new TouchHand();
    const release = id => {
      fingers.up(id);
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
    const outside = () => this.view === 'chase' || this.view === 'top';
    surface.addEventListener('pointerdown', event => {
      if (this.view === 'top' && event.pointerType !== 'touch') return;
      const pan = this.view === 'chase' && (event.button === 1 || event.button === 2 || (event.button === 0 && event.shiftKey));
      if ((!outside() && this.view !== 'pilot') || (event.button !== 0 && !pan) || points.size >= 2) return;
      if (points.size && (event.pointerType !== 'touch' || points.values().next().value.pointerType !== 'touch')) return;
      event.preventDefault();
      event.stopPropagation();
      surface.focus({preventScroll: true});
      surface.setPointerCapture(event.pointerId);
      points.set(event.pointerId, event);
      if (pan) pans.add(event.pointerId);
      if (event.pointerType === 'touch' && outside()) fingers.down(event.pointerId, event.clientX, event.clientY);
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
      fingers.move(event.pointerId, event.clientX, event.clientY);
      if (points.size === 1) {
        const dx = event.clientX - last.clientX, dy = event.clientY - last.clientY;
        if (this.view === 'pilot') this.scene.pilotHead.drag(dx, dy, this.seatFov / SEAT.fov);
        else if (pans.has(event.pointerId)) this.scene.chaseOrbit.pan(dx, dy, panShare());
        else if (this.view === 'chase') this.scene.chaseOrbit.drag(dx, dy, this.scene.pose?.altitude_m,
          {width: surface.clientWidth, height: surface.clientHeight, touch: event.pointerType === 'touch'});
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
      if (!outside()) return;
      event.stopPropagation();
      if (event.ctrlKey) return;
      event.preventDefault();
      if (this.view === 'top') this.scene.overview(Math.exp(event.deltaY * (event.deltaMode ? 40 : 1) * WATCH.wheel));
      else this.scene.chaseOrbit.wheel(event.deltaY, event.deltaMode, surface.clientHeight);
    }, {...options, passive: false});
  }

  paintSight() {
    const p = this.panel, sight = this.scene?.sight, ring = p.sightRing;
    if (!sight || this.view !== 'ground' || this.family === 'vdt') {writeField(ring,'hidden',true); this.sightSeen = null; return;}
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

  // An icon button: the close of the windows.
  iconButton(icon, label, fn) {
    return button(this.document, {label, icon, kind: 'bare', size: 's', iconOnly: true, press: fn});
  }

  paintInputMode() {
    this.root.dataset.touch = String(this.touchMode);
    if (this.root.dataset.flight === 'active') this.paintCredits();
    this.touchPart?.set(this.touchMode);
  }

  toggleTouch() {
    if (this.test) return;
    this.releaseKeys();
    this.touchMode = !this.touchMode;
    this.paintInputMode();
    this.syncTouch();
  }

  // The two circles for the thumbs, laid out as a drone's controller; what a push does is drawn in them. Every other
  // function of the flight is in the strip.
  buildTouch() {
    this.sticks = new TouchSticks({document:this.document, target:this.window,
      label:this.text('터치 조종', 'Touch controls'),
      canMove:()=>this.canPilot && this.touchMode && !this.menuOpen && !this.document.hidden,
      onChange:value=>this.keyboard.setSticks(value)});
    const layer = this.panel.touchFlight = this.el('div','drs-touch-flight');
    layer.append(this.sticks.root);
    this.panel.stage.append(layer);
  }

  syncTouch() {
    const p = this.panel;
    const shown = Boolean(this.touchMode && this.running && !this.result && !this.test && !this.side?.isOpen);
    // Small in the cockpit, beside the thumbs, and wherever the picture is too narrow for it.
    if (this.strip) {this.strip.compact(shown || this.root.dataset.seat === 'true'); this.strip.strip.keep(Boolean(this.running && !this.test));}
    this.hints?.show(Boolean(!this.touchMode && this.canPilot && !this.result && !this.test && !this.small?.kind && this.root.dataset.seat !== 'true'), PILOT_MARKS[this.pilotGuide]);
    if (!shown && !this.sticks) return;
    if (!this.sticks) this.buildTouch();
    if (p.touchFlight.hidden === shown) p.touchFlight.hidden = !shown;
    // On its stand the aircraft is not flown: the circles come with the taxiway.
    const idle = shown && !this.canPilot && Boolean(this.manualGate && this.state.ground_service && this.state.phase === 'ready' && !this.state.ground_service.drive);
    writeField(p.touchFlight.dataset, 'ground', String(idle));
    writeField(this.root.dataset, 'sticks', String(shown && !idle));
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

  get canPilot() {
    if (this.graphicsLost || !this.running || this.state.paused || this.state.phase === 'collision') return false;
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

  // What the hands do now, in 도움말.
  paintPilotGuide() {
    const p = this.panel, guide = this.pilotGuide;
    if (!p.helpAxes || p.helpGuide === guide) return;
    p.helpGuide = guide;
    p.helpAxes.forEach((label, index) => {
      const hand = Math.floor(index / 2), start = (index % 2) * 2;
      write(label, PILOT_GUIDES[guide][hand].slice(start, start + 2).map(word => this.text(...word)).join(', '));
    });
  }

  // The tilt schedule of each way of the transition, a choice of the flight itself: in the panel, under 고급.
  buildTransitionControls() {
    const p = this.panel;
    const group = p.transitionControls = this.el('div', 'drs-transition-controls');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', this.text('틸트 시나리오', 'Tilt scenarios'));
    group.hidden = true;
    p.transitionModes = new Map();
    p.transitionPending = new Map();
    for (const [direction, label] of [['forward', ['천이 틸트', 'Tilt to cruise']], ['reverse', ['역천이 틸트', 'Tilt to hover']]]) {
      const field = picker(this.document, {label: this.text(...label), onChange: mode => {
        if (!this.running) return;
        p.transitionPending.set(direction, mode);
        this.action('transition_mode', {direction, mode});
        this.paintTransition(this.state);
      }}), select = field.input;
      select.dataset.transitionDirection = direction;
      select.addEventListener('focus', () => this.releaseKeys());
      p.transitionModes.set(direction, select);
      group.append(field.root);
    }
    p.transitionStatus = this.el('output', 'drs-transition-status');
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
      status = [name, stage && this.text(...stage)].filter(Boolean).join(', ');
      if (transition.active !== transition[transition.direction]) status += this.text(' (새 선택은 다음 전환부터)', ' (new choice on the next transition)');
    }
    write(p.transitionStatus, status);
  }

  // The aircraft's camera: its picture (at 16:9, in the small window or as the scene, placePicture), and its tilt.
  buildCamera() {
    const p = this.panel;
    p.monitor = this.el('div', 'drs-monitor');
    p.viewport = this.el('div', 'drs-camera-viewport');
    p.feed = this.el('div', 'drs-camera');
    p.recMark = this.el('div', 'drs-record-mark', this.text('녹화 중', 'REC'));
    p.recMark.hidden = true;
    p.viewport.append(p.feed, this.el('div', 'drs-reticle'), p.recMark);
    p.monitor.append(p.viewport);
    this.gimbal = slider(this.document, {label: this.text('상하 각도', 'Tilt'), id: this.controlId('gimbal'), min: this.conventional ? -30 : -90, max: 20, step: 1, unit: '°',
      value: this.conventional ? 0 : -12, onInput: angle => {if (this.running) this.action('gimbal', angle); else this.previewPitch = angle;}});
    return this.gimbal.root;
  }

  // The air taxis read in km/h, the small drones in m/s.
  get smallAircraft() {
    const span = this.model?.span_m;
    return Number.isFinite(span) ? span < 5 : this.family !== 'vdt';
  }

  buildMinimap() {
    const canvas = this.panel.minimap = this.el('canvas', 'drs-chart');
    canvas.width = canvas.height = 320;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', this.text('출발점과 기체 위치', 'Aircraft and home positions'));
    return canvas;
  }

  buildSensors() {
    const p = this.panel, list = this.el('section');
    p.sensorValues = {};
    // A sensor by its Korean name; IMU and GNSS are the acronyms everyone reads.
    const sensors = [
      ['imu', 'IMU', '가속도, 각속도', 'Acceleration, angular rate'],
      ['gps', 'GNSS', '위도, 경도, 고도', 'Latitude, longitude, altitude'],
      ['barometer', ['기압계', 'Barometer'], '기압, 표준대기 고도', 'Pressure, standard altitude'],
      ['magnetometer', ['자력계', 'Magnetometer'], '기체축 자속, 방위', 'Body-frame field, heading'],
      ['rangefinder', ['거리계', 'Rangefinder'], '하향 지면 거리', 'Downward ground range'],
      ['rotor', ['모터', 'Motors'], '프로펠러별 회전수', 'Individual propeller speeds'],
    ];
    if (this.conventional) sensors.push(
      ['surfaces', ['조종면', 'Surfaces'], '보조익, 승강타, 방향타', 'Aileron, elevator, rudder'],
      ['forces', ['하중', 'Forces'], '추력, 지면 수직항력', 'Thrust, wheel normal load'],
      ['wheels', ['타이어', 'Tires'], '마찰력, 접지 한계', 'Friction, grip limit'],
    );
    for (const [id, name, ko, en] of sensors) {
      const value = this.el('output', null, '—'), row = line(this.document, Array.isArray(name) ? this.text(...name) : name, value);
      row.classList.add('drs-sensor'); row.title = this.text(ko, en);
      value.dataset.sensor = id;
      p.sensorValues[id] = value;
      list.append(row);
    }
    return list;
  }

  // Help also follows the active flight controls when the aircraft converts. The window is every flight's
  // (platform/web/shell/flight_help.js); the hands, the mission and the wing's keys are this room's.
  buildHelp() {
    const p = this.panel, help = p.helpWindow = helpWindow(this.document, {say: (ko, en) => this.text(ko, en)});
    p.helpAxes = [];
    for (const [hand, codes] of PILOT_HANDS.entries()) {
      for (const start of [0, 2]) {
        const keys = codes.slice(start, start + 2).map(code => (this.keyboard.axes.yaw.find(([primary]) => primary === code) ?? [code]).map(keyCap).join('/')).join(' ');
        const words = PILOT_GUIDES[this.pilotGuide][hand].slice(start, start + 2).map(word => this.text(...word));
        p.helpAxes.push(help.add(keys, words.join(', ')).label);
      }
    }
    help.add('Space', this.text('다음 단계 (이륙, 착륙, 지상 이동)', 'Next step (take off, land, taxi)'));
    p.helpCruise = help.add('T', this.text('순항 전환, 착륙 전환', 'To cruise, to landing')).row;
    for (const [keys, ko, en] of OTHER_KEYS) help.add(keys, this.text(ko, en));
    p.helpViews = help.add('1 2 3 4 5', '');
    help.add('+ −', this.text('가까이, 멀리', 'Nearer, further'));
    help.add('Home', this.text('기수 정면', 'Look ahead'));
    help.add('?', this.text('도움말', 'Help'));
    help.add('Esc', this.text('열린 창 닫기, 조종석 나가기', 'Close what is open, leave the cockpit'));
    help.hand(this.touchMode);
    return help.dialog;
  }

  // 자유 시점 or 진행 방향 고정 for the chase view; choosing one shows the chase view.
  chooseChaseStyle(style) {
    this.chaseStyle = style === 'free' ? 'free' : 'heading';
    saveChaseWay(this.storage, this.chaseStyle);
    if (this.scene) {
      this.scene.chaseStyle = this.chaseStyle;
      this.scene.chaseOrbit?.setStyle?.(this.chaseStyle);
    }
    if (this.view !== 'chase') this.chooseView('chase');
  }

  // Flying by hand begins in the seat where there is one, else behind the aircraft. The seat is taken as soon as its
  // cabin has come (a slow line): until then the flight is seen from behind.
  showFirstView() {
    let kept = null; try {kept = this.test ? null : this.storage?.getItem(VIEW_KEPT);} catch { /* the first view of all */ }
    const first = this.views.has(kept) && (kept !== 'pilot' || this.seat) ? kept : 'chase';
    this.seatAwaited = first === 'pilot' && !this.scene?.hasCabin;
    this.chooseView(this.seatAwaited ? 'chase' : first, {await: this.seatAwaited});
  }

  cabinReady() {
    if (!this.seatAwaited || !this.running) return;
    this.chooseView('pilot');
  }

  chooseView(id, {await: awaited = false} = {}) {
    if (!this.views.has(id)) return;
    if (this.running && !this.test && !awaited) try {this.storage?.setItem(VIEW_KEPT, id);} catch { /* not kept */ }
    this.seatAwaited = awaited;
    if (this.view !== id) {
      this.releaseViewInput?.(); this.wheelRest = 0;
      this.cue(...viewCue(this.view, id));
      // Every change stands in another place at once here, the seat too.
      if (this.scene) fadeView(this.panel.viewFade, {reduced: this.scene.reducedMotion});
    }
    this.view = id;
    this.root.dataset.view = id;
    this.paintFlightDisplays();
    this.syncTouch();
    this.placePicture();
    this.paintBar();
    this.scene?.setView(id, this.window.performance.now());
    this.paintCredits();
  }

  // In the view of the aircraft's camera its picture is the scene; in the others it is in the small window. With that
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

  // The camera's window is opened for what needs the camera's picture (a photo, a recording).
  showFeed() {
    if (!this.feedOpen) this.small.show('camera');
  }

  // KP-2 with the values kept under a name. The page that opened this room hands them over and the way the server reads
  // one (`prepared.setups` [{name, setup}], `prepared.preview`).
  async chooseSetup(name) {
    const {setup} = this.prepared.setups.find(item => item.name === name);
    const request = this.setupRequest = {};
    try {
      const receipt = await this.prepared.preview(setup);
      if (this.setupRequest !== request) return;
      this.prepared = {...this.prepared, setup, receipt, setupName: name};
      this.config.models[0].mass_kg = receipt.mass_kg;
      this.paintNote();
      this.applyNext(() => {});
    } catch (error) {
      if (this.setupRequest !== request) return;
      this.side.setup?.set(this.prepared.setupName ?? '');
      this.fail(error, this.text('설정 불러오기 실패', 'Setup not loaded.'));
    } finally {
      if (this.setupRequest === request) this.setupRequest = null;
    }
  }

  updateSetup() {
    const p = this.panel, views = this.views;
    if (!views.has(this.view)) this.chooseView('chase');
    if (p.helpViews) {
      const here = flightViews(views);
      write(p.helpViews.keys, here.map(view => view.key).join(' '));
      write(p.helpViews.label, here.map(view => this.text(view.ko, view.en)).join(', '));
      p.helpCruise.hidden = !this.model.cruise_supported;
    }
    // The practice battery is an estimate, except where the plant computes it (the VoloCity).
    this.batteryEstimated = Boolean(this.model.aam_practice) && this.model.energy_estimated !== false;
    // Another aircraft has other figures: the panel is made anew for it.
    if (this.side && this.sideModel !== this.modelId) {
      this.side.destroy();
      this.side = new RoomPanel(this, p.stage);
    }
    this.sideModel = this.modelId;
    this.paintNote();
    this.paintPilotGuide();
    this.paintPanel();
  }

  async previewAircraft() {
    const p = this.panel, scene = this.scene;
    this.swap?.abort();
    const request = this.swap = new AbortController();
    this.previewFailed = false;
    this.padReady = false;
    this.failure = null;
    p.swap.hidden = false;
    p.swapLabel.textContent = this.label(this.model) + this.text(' 준비 중', ', loading');
    p.map.setAttribute('aria-busy', 'true');
    try {
      await scene.waitForAircraft(request.signal);
      if (request.signal.aborted) return;
      this.padReady = true;
    } catch {
      if (request.signal.aborted) return;
      this.previewFailed = true;
      if (this.modelRequestedAt!=null) this.window.aerodtFrameProbe?.model(0,true);
      this.modelRequestedAt=null;
      this.failure = this.text('기체 불러오기 실패', 'Could not load the aircraft');
    } finally {
      if (this.swap === request) {
        this.swap = null;
        p.swap.hidden = true;
        p.map.removeAttribute('aria-busy');
        if (this.padReady && this.startAwaited) this.begin();
      }
      this.paintStrip();
    }
  }

  selectModel(id, exterior = null) {
    const base = this.config.models.find(item => item.id === id);
    if (!base) return;
    const look = base.exteriors?.find(item => item.exterior === exterior)?.exterior ?? base.exteriors?.[0]?.exterior ?? null;
    if (this.socket || (!this.previewFailed && id === this.modelId && look === (this.model.exterior ?? null))) return;
    this.modelId = id;
    this.exterior = look;
    this.togetherLink?.sendLook(id, look);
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
    }
    this.sound.setModel(this.model, this.family);
  }

  graphicsMessage() {
    return this.text('3D 비행 화면 연결이 끊겼습니다. 다시 시도하면 현재 비행이 종료되고 화면을 새로고침합니다.',
      'The 3D flight view was lost. Retrying will end this flight and reload the page.');
  }

  // Both contexts participate even with the camera window closed (readyFeed).
  // Restoring a canvas does not restore the flight's Cesium resources.
  holdLostPicture(event) {
    event?.preventDefault?.();
    if (!this.active || this.graphicsLost) return;
    try {
      // Pause is a toggle. An outstanding press may already be on the wire.
      // A session still waiting for its first report cannot acknowledge a pause.
      if (this.socket && !this.state) this.endFlight();
      else if (this.running && !(this.pauseTarget ?? this.state.paused)) this.action('pause');
      else this.releaseKeys();
    } catch { /* A closing transport must not conceal the recovery action. */ }
    this.graphicsLost = true;
    this.window.cancelAnimationFrame(this.animation);
    this.events.abort();
    this.swap?.abort();
    this.sound.setHidden(true);
    this.media.stop();
    if (this.sight?.recorder) this.sight.stopFilm();
    const notice = this.graphicsNotice = this.el('section','studio-shell__error drs-lost-scene');
    notice.setAttribute('role', 'alert');
    const retry = this.el('button','adt-btn adt-btn--primary',this.text('다시 시도','Retry'));
    retry.type = 'button';
    retry.onclick = () => {
      if (this.graphicsNotice === notice && this.active) this.window.location.reload();
    };
    notice.append(this.el('p', '', this.graphicsMessage()), retry);
    // Cesium can paint its own full-page error panel above an inert stage.
    this.panel.stage.hidden = true;
    this.root.append(notice);
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.graphicsLost = false;
    this.settings?.raise();
    this.events = new this.window.AbortController();
    const signal = this.events.signal;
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
      // A covered room is already silent. Only its first visible frame resumes sound.
      if (!this.covered) this.sound.setHidden(this.document.hidden);
    }, {signal});
    // Browsers let sound start only from something the viewer did: any click or key in the studio will do.
    for (const kind of ['pointerdown', 'keydown']) this.window.addEventListener(kind, () => this.sound.arm(), {signal, capture: true});
    // Not passive: the wheel is taken from the page when it changes the angle of view.
    this.root.addEventListener('wheel', event => this.wheel(event), {signal, passive: false});
    if (this.window.ResizeObserver) {
      const docks = new this.window.ResizeObserver(([entry]) => {
        this.sticks?.cancel();
        this.stageWidth = entry.contentRect.width;
        this.syncTouch();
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
        // The names of places stand where the operations map shows them.
        placeNames: this.viewSet.value.marks.places !== false,
        onCabin: displays => {
          const ready = displays.length > 0;
          this.root.classList.toggle('drs-physical-cockpit', ready);
          this.physicalCockpit = ready;
          if (ready) this.cabinReady();
          this.paintFlightDisplays();
          this.cabinDisplays = displays;
        },
        onBuildings: (view, status) => {
          this.root.dataset[view === 0 ? 'groundBuildings' : 'cameraBuildings'] = status;
        },
      });
      const lost = event => this.holdLostPicture(event);
      for (const view of [this.scene.map, this.scene.feed]) {
        view?.canvas?.addEventListener('webglcontextlost', lost, {signal});
      }
      this.scene.instrumentUnits = this.instrumentUnits;
      this.scene.chaseStyle = this.chaseStyle;
      this.scene.gatePreview = this.manualGate;
      if (this.window.aerodtFrameProbe) this.modelRequestedAt=this.window.performance.now();
      this.scene.selectModel(this.model);
      if (this.family === 'vdt') this.scene.ownName = new OwnName(this.scene, () => this.ownPlate(), {document: this.document});
      this.bindViewInput(signal);
      bindFlightTerminal(this, signal);
      this.scene.setScenario(this.scenario);
      this.scene.setLook(this.look);
      this.scene.setWind(this.windSetting());
      this.scene.setGroundFov(this.fov);
      if (this.views.has('pilot')) this.scene.pilotFov = this.pilotFov;
      this.sound.setModel(this.model, this.family);
      this.chooseView(this.view);
      this.scene.setBuildings(this.viewSet.value.buildings);
      this.paintMarks();
    } catch (error) {
      this.deactivate();
      throw error;
    }
    this.animation = this.window.requestAnimationFrame(time => this.draw(time));
  }

  connect(ticket = null) {
    if (this.graphicsLost) return;
    if (this.socket || !this.padReady) return;
    const p = this.panel;
    this.failure = null; this.result = null; this.trip = null;
    // What went wrong stays over the strip until the flight begins again.
    const reportFailure = (fallback, message) => {
      if (this.failure) return;
      this.fail({message}, fallback);
      this.failure = this.notice?.text ?? fallback;
      this.paintStrip();
    };
    // A flight test's case is flown as the test stored it; the server needs only which one.
    const selection = ticket ? {type: 'start', family: this.family, test: ticket} : {type: 'start', model: this.modelId, scenario: this.scenarioId,
      family: this.family, mode: this.mode, wind: this.windSetting(),
      ...(this.siteId ? {site: this.siteId} : {}),
      ...(this.prepared ? {setup:this.prepared.setup} : {}),
      ...(this.manualGate ? {ground_service:{passengers:this.cabinCount, exterior:this.model.exterior,
        ...(this.togetherLink?.ticket ? {seat:this.togetherLink.ticket} : {})}} : {}),
      ...(this.prepared?.controller ? {controller: this.prepared.controller} : {}),
      ...(this.instruments ? {powertrain:this.powertrain, aero_setup:this.canTrim ? this.aeroSetup : 'source'} : {})};
    const endpoint = new this.window.URL(this.prepared?.flightUrl ?? FLIGHT, this.window.location.href);
    workspaceUrl(endpoint, this.window);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    const vdt = this.family === 'vdt';
    const socket = this.socket = vdt || this.touchMode || this.window.navigator?.maxTouchPoints > 0
      ? openVdtFlightSocket(this.window, endpoint, {repeatKeys:vdt}) : new this.window.WebSocket(endpoint);
    this.paintReadiness();
    // Twenty-five looks a second apart, not one long wait: a page that was busy with its picture has not heard yet.
    let looks=25;
    const look=()=>{
      if(this.socket!==socket||this.state)return;
      if(--looks>0){this.connectionTimer=this.window.setTimeout(look,1000);return;}
      this.endFlight();
      // A busy server is asked once more before it is said.
      if(!this.askedAgain){this.askedAgain=true;this.connect(ticket);return;}
      this.askedAgain=false;
      reportFailure(this.text('비행 서버 응답 없음','No answer from the flight server'));
    };
    if(this.manualVdt)this.connectionTimer=this.window.setTimeout(look,1000);
    socket.onopen = () => {if (this.socket === socket) {this.paintReadiness();this.send(selection);}};
    socket.onmessage = event => {
      if (this.socket !== socket) return;
      const packet = JSON.parse(event.data);
      if (this.graphicsLost) {
        if (packet.state) this.state = packet.state;
        return;
      }
      if (packet.type === 'ready') {
        this.runId = packet.run_id;
        this.timeline.reset();
        this.panelAngles = new PanelAngles(this.model);
        this.flightScenario = packet.instruments?.scenario ?? null;
        this.configureTransition(packet.instruments?.transition_modes);
        if (packet.instruments?.setup) this.root.dataset.setupRevision = packet.instruments.setup.revision;
        this.sound.resetFlight();
        this.root.dataset.flight = 'active';
        if (this.touchMode) this.paintCredits();
        this.paintFlightDisplays();
        this.scene.clearFlight();
        // A page can update while a pilot is still connected to a server with timed towing.
        this.legacyTow=this.manualGate && !Array.isArray(packet.instruments?.gate_carriers);
        if (this.manualGate) this.scene.beginGate(packet.instruments?.gate_walks,packet.instruments?.gate_carriers);
        // Seen from the front on its stand, from behind once the flight has begun, as on the map.
        this.scene.chaseOrbit?.trackFlight?.();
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
        this.panel.map.focus({preventScroll: true});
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
        if (ground?.crew) this.scene?.gateScene?.crew?.tell(ground.crew,packet.state.time_s);
        const wind=packet.state.vdt?.wind??packet.state.wind;
        if (wind) this.scene?.setWind(wind);
        this.instruments?.sample(packet.state);
        this.previousState = this.state;
        this.state = packet.state;
        if (this.state.paused === this.pauseTarget) this.pauseTarget = undefined;
        this.followTrip(this.state, this.previousState);
        // The walk through a terminal waits for the pause, and is over once the flight goes on.
        if (this.state.paused) this.terminalPaused?.();
        else if (this.terminalWalk?.active) this.terminalWalk.close();
        this.panelAngles?.observe(this.state);
        if(!this.previousState){
          if(ticket)this.useWind(this.state.wind_target);
          this.paintWeather(this.state);
          if(this.connectionTimer)this.window.clearTimeout(this.connectionTimer);
          this.connectionTimer=null;
          this.askedAgain=false;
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
          this.notice = null;
          if (!this.test) this.result = this.flown({text: this.text('충돌', 'Collision') + (this.state.obstacle ? ', ' + this.obstacleName(this.state.obstacle) : ''), tone: 'danger'});
          this.remember('crashed');
          this.syncTouch();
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
    this.paintStrip();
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

  send(packet, touch) {
    if (this.graphicsLost || this.socket?.readyState !== this.window.WebSocket.OPEN) return;
    if (this.socket.worker) this.socket.send(JSON.stringify(packet),touch);
    else this.socket.send(JSON.stringify(packet));
  }

  action(action, value) {
    if (this.graphicsLost) return;
    if (['pause','land','return'].includes(action)) {
      this.pendingCruise = this.queuedCruise = undefined;
      this.releaseKeys();
    }
    this.send({type: 'action', action, value});
    if (action === 'pause' && this.running) this.pauseTarget = !(this.pauseTarget ?? this.state.paused);
    const request = action === 'cruise' ? value : action === 'tilt' && (value === 0 || value === 90) ? value === 90 : undefined;
    if (this.running && request !== undefined && request !== Boolean(this.state.cruise_requested)) {
      // The action and the newly mapped held axes go onto the same ordered socket before the next key event.
      this.pendingCruise = request;
      this.keyboard.setProfile(request ? 'cruise' : 'multirotor');
      this.paintPilotGuide();
    }
  }

  togglePause() {
    if (this.graphicsLost) return;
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
    if (state.mode && state.mode !== this.mode) {
      this.mode = state.mode;
      this.modePart?.set(state.mode);
    }
  }

  releaseKeys() {
    this.keyboard.releaseAll();
    this.sticks?.cancel();
  }

  endFlight() {
    this.pauseTarget = undefined;
    this.remember('left');
    this.window.clearTimeout(this.windTimer);
    this.windTimer=null;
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
    this.trip = null;
    this.socket = this.state = this.previousState = null;
    this.timeline.reset();
    this.windPending=null;
    this.pendingCruise = this.queuedCruise = undefined;
    this.keyboard.setProfile(this.family);
    if (socket) socket.close();
    this.sound.resetFlight();
    this.root.dataset.flight = 'setup';
    if (this.touchMode) this.paintCredits();
    this.paintFlightDisplays();
    this.syncTouch();
    this.scene?.clearFlight();
    this.paintWind();
    this.updateSetup();
  }

  get cabinCount() { return Math.min(this.passengers ?? (this.togetherLink ? 2 : 0), this.model?.passenger_seats ?? 0); }
  get canStartRunwayAssist() {
    return this.state?.grounded && this.state.on_runway && !this.state.departure_assist_block;
  }

  takeoffOrLand() {
    if (!this.running || this.state.paused || this.state.phase === 'collision') return;
    // Space and its button are heard here, and only when the press does something.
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

  get canTrim() {return this.modelId === 'kp2a_v04' && this.powertrain !== 'vdt_dynamic';}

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
    if (this.graphicsLost || this.terminalWalk?.active || this.enteringTerminal) return;
    // An open menu holds the keys, and a window over the room keeps its own.
    if (this.document.querySelector('.adt-menu:not([data-leaving])')) return;
    const target = event.composedPath?.()[0]??event.target;
    if (this.instruments?.root?.contains?.(target) && !(event.code === 'Space' && target.matches?.('button'))) return;
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    const movement = movementKey(event.code);
    if (movement) this.hints?.used(event.code);
    if (target?.isContentEditable || target?.closest?.('select,textarea,[contenteditable=true]')) return;
    if (target?.matches?.('input') && (target.type !== 'range' || RANGE_KEYS.has(event.code) || event.code==='Space')) return;
    if (this.document.querySelector('dialog[open]:modal')) return;
    // A key of the flight takes the keyboard back from the button that was pressed last, whose ring would light up.
    const consume = () => {
      event.preventDefault(); event.stopPropagation();
      if (this.running && target?.matches?.('button') && !target.closest?.('.adt-panel,.room-window')) this.panel.map.focus({preventScroll: true});
    };
    const view = this.config && viewKey(event.code, this.views);
    if (view) {consume(); this.chooseView(view); return;}
    if (event.code === 'Home' && ['pilot', 'chase', 'top', 'ground'].includes(this.view)) {consume(); this.lookAhead(); return;}
    if (event.code === 'Escape' && !isStageOnly(this.document)) {
      if (this.side.isOpen) {consume(); this.side.close(); return;}
      if (this.view === 'pilot') {consume(); this.chooseView('chase'); return;}
    }
    if (event.key === '?') {consume(); this.openHelp(); return;}
    if (event.key === '+' || event.key === '=' || event.key === '-') {consume(); this.zoomView(event.key === '-' ? ZOOM_STEP : 1 / ZOOM_STEP); return;}
    if (!event.repeat && event.code === 'KeyC') {consume(); void this.takePhoto(); return;}
    if (!event.repeat && event.code === 'KeyV') {consume(); void this.toggleRecording(); return;}
    if (event.code === 'Space') {
      // The next step of the flight, whatever was pressed last; a button that has the focus is pressed with Enter.
      if (target?.closest?.('summary') || !this.running && target?.matches?.('button') && target !== this.strip.button('next')) return;
      consume();
      if (!event.repeat) this.pressNext();
      return;
    }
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
      this.scene.viewPace?.skip(time);
      return false;
    }
    this.lastViewDraw=time;
    return true;
  }

  // Home covers a flight without ending it. Keep the server, input and timeline
  // live. Shared seats, recordings and arrivals still need the rendered view.
  restBehindHome(time) {
    const rest = Boolean(this.frame?.coveredByHome?.() && this.padReady && (!this.socket || this.state) &&
      !this.test && !this.togetherLink && !this.capturing && !this.media.recorder && !this.sight.recorder && !this.enteringTerminal &&
      !this.startAwaited && !this.swap && !this.scene.preparing && !this.scene.transition &&
      this.scene.displays?.[0]?.result?.status !== 'sampling');
    if (rest !== Boolean(this.covered)) {
      this.covered = rest;
      this.sound.setHidden(rest || this.document.hidden);
      if (!rest) {
        this.pace.restart();
        this.scene.monitor?.due(time);
      }
    }
    if (rest && this.state) {
      this.keyboard.flushDueSticks();
      if (this.pace.due(time)) this.timeline.sample(time);
    }
    return rest;
  }

  draw(time) {
    if (!this.active || this.graphicsLost) return;
    // The walk through a terminal draws the picture itself (terminal_walk/visit.js).
    if (this.terminalWalk?.active || this.restBehindHome(time)) {
      this.animation = this.window.requestAnimationFrame(next => this.draw(next));
      return;
    }
    this.keyboard.flushDueSticks();
    if (!this.pace.due(time)) {
      this.animation = this.window.requestAnimationFrame(next => this.draw(next));
      return;
    }
    const state = this.pose(time);
    // A recording whose picture was put away (its panel closed from the keyboard) ends and is kept.
    if (this.media.recorder && !this.feedOpen && this.view !== 'fpv') this.media.stop();
    const recording = Boolean(this.media.recorder), filming = Boolean(this.sight.recorder);
    if (filming) this.paintFilm();
    if (!this.pausedViewDue(time,state,recording || filming)) {
      this.animation = this.window.requestAnimationFrame(next => this.draw(next));
      return;
    }
    if (this.fingers?.zooming) {
      const factor = this.fingers.take(time);
      if (this.view === 'chase') this.scene.chaseOrbit?.close(factor);
      else if (this.view === 'top') this.scene.overview?.(factor);
      else if (this.view === 'ground' && this.scene.glass) this.scene.glass.turn(factor);
      else this.fingers.forget();
      this.lastViewInput = time;
    }
    if((this.view==='chase'||this.view==='pilot') &&
        time-this.lastHud>80 && this.panel.stage?.getBoundingClientRect){
      this.measureCover();
    }
    this.placePicture();
    // The canvas event can arrive one frame late. Avoid submitting that frame
    // into a lost context (including the feed readied between camera visits).
    if (this.scene.map?.scene?.context?._gl?.isContextLost?.() ||
        this.scene.feed?.scene?.context?._gl?.isContextLost?.()) {
      this.holdLostPicture();
      return;
    }
    const probe = this.window.aerodtFrameProbe;
    const started = probe && this.window.performance.now();
    try {
      // The map waits while the flight's reports are late: the line, the page or the server is busy.
      this.scene.mapGate.observe(this.state && !state.paused ? this.timeline.age ?? NaN : NaN, time);
      this.scene.render(state, time, this.feedOpen || recording, recording, this.timeline.rate);
    } catch (error) {
      // A queued frame may observe the loss before the canvas event is delivered.
      if (![this.scene.map, this.scene.feed].some(view => view?.canvas?.getContext?.('webgl2')?.isContextLost())) throw error;
      this.holdLostPicture();
      return;
    }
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
      wind: state.vdt?.wind ?? state.wind ?? this.windSetting(), look: this.look, milliseconds: time,
      deckDistanceM: () => this.scene?.deckDistance?.(),
      others: pilotSounds(this.scene.peers), door: doorShare(this.scene.droneModel?.())});
    if (time - this.lastHud > 80) {
      this.lastHud = time;
      this.paintHud(state);
    }
    this.animation = this.window.requestAnimationFrame(next => this.draw(next));
  }

  // The strip under the scene (room_strip.js says what it holds). `shown`: the aircraft as it is drawn just now.
  paintStrip(shown = this.state) {
    const {strip} = this;
    if (!strip) return;
    const view = this.stripView = roomStrip(this, this.state, this.state ? shown : null);
    strip.readings(view.reads.list);
    for (const [id, {text, level = null}] of Object.entries(view.reads.values)) strip.set(id, text, {level});
    strip.word(view.word?.text ?? null, {tone: view.word?.tone ?? 'info', share: view.word?.share ?? null, action: view.word?.action ?? null});
    strip.next(view.next); strip.steps(view.steps); strip.play(view.play); strip.speed(view.speed); strip.end(view.end);
    if (this.stripResult !== Boolean(view.result)) {
      this.stripResult = Boolean(view.result);
      this.root.dataset.result = String(this.stripResult);
      this.paintFlightDisplays();
      this.syncTouch();
    }
  }

  paintHud(state) {
    const p = this.panel;
    // Gusts change the wind's numbers on every repaint, too fast to read: they hold a quarter of a second. The arrow
    // goes on turning.
    if (this.lastHud - this.lastWeather < 250) this.conditions?.turn(state.vdt?.wind ?? state.wind ?? this.windSetting());
    else {
      this.lastWeather = this.lastHud;
      this.paintWeather(this.state);
    }
    this.paintSight();
    this.paintStrip(state);
    if (this.small.kind === 'chart') this.paintMinimap(state);
    if (this.side.isOpen) this.paintPanel(state);
    if (!this.state) return;
    if (this.small.kind === 'camera' && this.document.activeElement !== this.gimbal.input) this.gimbal.set(Math.round(state.gimbal_deg));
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

  // 사진 and 녹화 in the menu and the keys C and V take the picture in sight, as on the map (view_capture.js): the camera's
  // own when it is that picture, and always in the photo mission, which judges the camera's.
  get cameraInSight() { return this.view === 'fpv' || this.scenarioId === 'photo'; }

  // 촬영: the picture in sight, as on the map; the aircraft's camera as well while its window is open.
  captureRows() {
    const say = this.say2, filming = this.sight.filmed !== null || Boolean(this.media.recorder);
    const film = {icon: filming ? 'stop' : 'record', label: filming ? say('녹화 종료', 'Stop recording') : say('녹화', 'Record'), hint: 'V', press: () => void this.toggleRecording()};
    return [{icon: 'camera', label: say('사진', 'Photo'), hint: 'C', press: () => void this.takePhoto()}, film,
      ...(this.feedOpen && !this.cameraInSight && this.running ? [{title: this.cameraLabel}, {icon: 'camera', label: say('카메라 사진', 'Camera photo'), press: () => void this.takePhoto(true)},
        ...(filming ? [] : [{icon: 'record', label: say('카메라 녹화', 'Camera recording'), press: () => void this.toggleRecording(true)}])] : []),
      'rule', {icon: 'image', label: say('촬영함', 'Media') + ' ' + this.media.items.length, press: () => this.openGallery()}];
  }

  // A picture that is being filmed: the bar says so with the time it has run, and a press there ends it.
  buildFilmSign() {
    const p = this.panel, sign = p.filmSign = button(this.document, {label: this.text('녹화 중', 'Recording'), icon: 'stop', kind: 'soft', title: this.text('녹화 종료 (V)', 'Stop recording (V)'), press: () => void this.toggleRecording()});
    sign.classList.add('drs-film');
    p.filmTime = this.el('strong');
    sign.append(p.filmTime);
  }

  // Filmed, the bar says so for as long as it lasts, and a press there ends it.
  paintFilm() {
    const p = this.panel, seconds = this.sight.filmed, on = seconds !== null;
    if (!p?.filmSign) return;
    if (on) write(p.filmTime, elapsed(seconds));
    if (this.filmShown !== on) {this.filmShown = on; this.paintBar();}
  }

  flash() {
    // The shutter is heard as the picture is taken, with the flash.
    this.cue('ui.shutter');
    if (!this.scene.reducedMotion) this.panel.flash.animate([{opacity: .82}, {opacity: 0}], {duration: 245});
  }

  async takeSight() {
    if (this.capturing || !this.scene?.pose) return;
    this.capturing = true;
    try {
      const {map} = this.scene, canvas = this.sight.still(map.scene.canvas, () => map.render());
      const {width, height} = canvas, blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!this.active) return;
      if (!blob) throw new Error('no picture');
      const item = this.media.save(blob, 'photo', this.state ?? this.scene.pose, {width, height});
      saveFile(item.url, item.name, this.document);
      this.flash();
      this.say(this.text('사진 저장 완료', 'Photo saved'));
    } catch (error) {
      if (this.active) this.fail(error, this.text('사진 저장 실패', 'Photo not saved'));
    } finally {
      this.capturing = false;
    }
  }

  filmSight() {
    if (this.sight.recorder) {this.cue('ui.off'); this.sight.stopFilm(); return;}
    if (!this.scene?.pose) return;
    const state = this.state ?? this.scene.pose, {canvas} = this.scene.map.scene, display = this.scene.displays?.[0];
    // The picture keeps its size while it is filmed, moving or not.
    display?.setCapture(canvas.clientWidth, display.viewer.resolutionScale);
    const started = this.sight.startFilm(canvas, film => {
      if (!this.scene?.closed) display?.setCapture();
      const item = film && this.active ? this.media.save(film.blob, 'video', state, film) : null;
      if (item) saveFile(item.url, item.name, this.document);
      if (!this.active) return;
      this.paintFilm();
      this.say(item ? this.text('녹화 저장 완료', 'Recording saved') : this.text('녹화 파일 저장 실패', 'Video not saved'), !item);
    });
    if (!started) {display?.setCapture(); this.say(this.text('녹화 시작 실패', 'Recording not started'), true); return;}
    this.cue('ui.on');
    this.paintFilm();
    this.say(this.text('녹화 시작, 다시 누르면 저장', 'Recording, press again to save'));
  }

  async takePhoto(camera = this.cameraInSight) {
    if (!camera) return this.takeSight();
    if (!this.running || this.capturing || !this.scene.pose) return;
    this.capturing = true;
    if (this.view !== 'fpv') this.showFeed();
    try {
      const state = this.state;
      const socket = this.socket;
      const frame = this.frameId;
      const {blob, width, height} = await this.scene.photograph(state, Boolean(this.media.recorder));
      if (!this.active) return;
      const item = this.media.save(blob, 'photo', state, {width, height});
      if (item) saveFile(item.url, item.name, this.document);
      if (this.socket === socket) this.action('photo', frame);
      this.flash();
      this.say(this.text('촬영함에 사진 저장', 'Photo saved to Media'));
    } catch (error) {
      if (this.active) this.fail(error, this.text('사진 저장 실패', 'Photo not saved'));
    } finally {
      this.capturing = false;
    }
  }

  async toggleRecording(camera = this.cameraInSight) {
    if (this.sight.recorder || !camera && !this.media.recorder) return this.filmSight();
    if (!this.running || !this.scene.pose) return;
    if (this.media.recorder) {this.cue('ui.off'); this.media.stop(); return;}
    // The picture is recorded from the camera: its window stands open for as long as that lasts.
    if (this.view !== 'fpv') this.showFeed();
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
    const hold = on => {
      p.recMark.hidden = !on;
      this.root.dataset.recording = String(on);
      this.small.hold(on, this.text('녹화 중', 'Recording'));
      write(p.filmTime, '');
      this.paintBar();
    };
    try {
      if (display) display.setCapture(960, 4);
      else viewer.resolutionScale = Math.min(4, Math.max(scale, 960 / Math.max(1, viewer.canvas.clientWidth)));
      this.media.start(this.scene.cameraCanvas(), this.state, saved => {
        if (this.active && this.scene?.feed === viewer) {
          restorePreview();
          hold(false);
          this.chooseView(this.view);
          this.action('record', false);
          this.say(saved ? this.text('촬영함에 영상 저장', 'Video saved to Media') :
            this.text('녹화 파일 저장 실패', 'Video not saved'), !saved);
        }
      });
      hold(true);
      this.chooseView(this.view);
      this.action('record', true);
      this.cue('ui.on');
    } catch (error) {
      restorePreview();
      this.fail(error, this.text('녹화 시작 실패', 'Recording not started'));
    }
  }

  paintGallery() {
    const list = this.panel.galleryContents;
    if (!this.media.items.length) {
      list.replaceChildren(empty(this.document, this.text('사진과 영상 없음', 'No photos or videos')));
      return;
    }
    const box = this.el('div', 'drs-gallery');
    box.append(...this.media.items.map(item => {
      const card = this.el('article', 'drs-media-item');
      const media = this.el(item.kind === 'photo' ? 'img' : 'video');
      media.src = item.url;
      if (item.kind === 'video') media.controls = true;
      else media.alt = this.text('비행 사진', 'Flight photo');
      const download = this.el('a', 'adt-btn adt-btn--s', this.text('내보내기', 'Export'));
      download.href = item.url; download.download = item.name;
      const caption = this.el('div', 'drs-media-caption');
      caption.append(this.el('span', null, elapsed(item.time) + ', ' + num(item.altitude) + ' m, ' +
        item.width + ' × ' + item.height), download);
      card.append(media, caption);
      return card;
    }));
    list.replaceChildren(box);
  }

  // A few words over the strip for a moment.
  say(message, error = false, detail = '') {this.notify({text: message, error, detail}, 3600);}

  // The same with one button, {label, icon, press}, a little longer. Returns the way to take it back.
  offer(message, {press, ...action}) {
    const own = {text: message, action: {...action, press: () => {withdraw(); press();}}};
    const withdraw = () => {if (this.notice === own) this.notify(null);};
    this.notify(own, 8000);
    return withdraw;
  }

  notify(notice, milliseconds) {
    this.window.clearTimeout(this.noticeTimer);
    this.notice = notice;
    this.paintStrip();
    if (notice) this.noticeTimer = this.window.setTimeout(() => this.notify(null), milliseconds);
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

  // What was set up in 임무 생성. A room kept from the last flight takes all of it before its aircraft is shown: whether it
  // stands on its stand or on the FATO, and no task of the flight before.
  takeMission(mission) {
    if (!mission || this.socket) return;
    const {modelId: id = this.modelId, exterior = this.exterior} = mission;
    this.mission = mission; this.result = null;
    if (mission.name) this.craft = {id, exterior: exterior ?? null, name: mission.name};
    if (Number.isInteger(mission.passengers)) this.passengers = mission.passengers;
    const known = this.config.scenarios?.some(item => item.id === mission.scenario), task = known ? mission.scenario : this.conventional ? 'departure' : 'free';
    if (task !== this.scenarioId) {this.scenarioId = task; this.scene?.setScenario(this.scenario); this.side?.mission?.set(task);}
    if (this.scene) this.scene.gatePreview = this.manualGate;
  }

  begin(mission = null) {
    if (!this.active || this.socket) return;
    this.takeMission(mission);
    if (this.test) {this.flyCase(0); return;}
    // The picture still comes: the flight begins as soon as it stands.
    this.startAwaited = !this.padReady;
    if (this.startAwaited) {this.paintStrip(); return;}
    this.connect();
    this.paintStrip();
  }

  // 다시 비행: the same flight from its start.
  restart() {
    this.result = this.failure = null;
    if (this.socket) this.endFlight();
    this.begin();
    this.paintStrip();
  }

  // 비행 종료: what was flown stands in the strip.
  finish() {
    // Ended on the ground, after its way to the stand too, it is a flight that landed.
    const landed = Boolean(this.trip?.airborne && this.state?.grounded);
    this.result = this.flown(landed ? {text: this.text('착륙 완료', 'Landed')} : null);
    this.remember(landed ? 'landed' : 'left');
    this.endFlight();
    this.paintStrip();
  }

  leave() {go('#/uam/flight_map/plan');}
  records() {go('#/uam/flight_map/records');}

  // Once for each flight, where its result is known: a row of 비행 기록.
  remember(end) {
    const trip = this.trip, mission = this.mission ?? {};
    if (!trip?.airborne || trip.kept || this.test) return;
    trip.kept = true;
    rememberFlight({way: this.togetherLink ? 'together' : 'free', control: this.togetherLink ? 'together' : 'manual', modelId: mission.modelId ?? this.modelId,
      name: this.craftName, exterior: mission.exterior ?? this.exterior, from: mission.site ?? this.siteId ?? this.config?.site?.id ?? null, to: null,
      passengers: this.cabinCount, seconds: trip.time_s, metres: trip.distance_m, battery: trip.battery_pct, end, runId: this.runId ?? null}, this.window);
  }

  // Leaving a flight by hand in the air: it waits, and one question decides.
  leaveQuestion() {
    if (!this.active || !this.running || this.test || this.result || !this.trip?.airborne || this.state.grounded) return null;
    const held = !this.state.paused;
    if (held) this.togglePause();
    return {title: this.text('비행을 종료할까요?', 'End this flight?'), detail: '', action: this.text('비행 종료', 'End flight'), cancel: this.text('취소', 'Cancel'),
      stay: () => {if (held && this.running && this.state.paused) this.togglePause();}};
  }

  // The flight from its first lift-off: the time, the way over the ground and what the battery has left.
  flown(word = null) {
    const trip = this.trip ?? {};
    return {word, time_s: trip.time_s ?? 0, distance_m: trip.distance_m ?? 0, battery_pct: trip.battery_pct ?? this.state?.battery_pct ?? 100};
  }

  followTrip(state, before) {
    const trip = this.trip ??= {airborne: false, distance_m: 0, time_s: 0};
    trip.battery_pct = state.battery_pct;
    const rolling = this.conventional && state.departure_assist;
    // What a collision ended stays ended, though the aircraft hangs where it struck.
    if (state.phase === 'collision' && this.result) return;
    if (!state.grounded && (state.altitude_m > .5 || trip.airborne) || rolling) {
      trip.airborne ||= !state.grounded; trip.wing ||= Boolean(state.cruise_requested);
      trip.start_s ??= state.time_s;
      if (before) trip.distance_m += Math.hypot(state.north_m - before.north_m, state.east_m - before.east_m);
      trip.time_s = state.time_s - trip.start_s;
      if (this.result && !state.grounded) this.result = null;
      return;
    }
    if (this.test || this.result || !trip.airborne || !state.grounded || state.paused) return;
    // At a vertiport the flight goes on over the ground to its stand; elsewhere it ends where it stands still.
    const stage = this.manualGate && state.ground_service?.stage;
    if (stage && stage !== 'away') return;
    if (state.phase === 'ready' && Math.hypot(state.north_mps, state.east_mps) < .3) this.result = this.flown({text: this.text('착륙 완료', 'Landed')});
    if (this.result) this.remember('landed');
  }

  // The name it was chosen under in 임무 생성.
  get craftName() {
    const {craft} = this;
    return craft && craft.id === this.modelId && craft.exterior === this.exterior ? craft.name : this.label(this.model);
  }
  // What flies and where, beside the page's name.
  paintNote() {
    if (this.test || !this.frame?.note) return;
    const own = this.togetherLink?.seat?.nickname, count = this.togetherCount;
    // A phone's bar has room for the name alone.
    if (this.window.innerWidth <= 640) {this.frame.note(this.craftName); return;}
    this.frame.note([own, this.craftName, this.prepared?.setupName, this.label(this.config.site), own && count ? this.text(count + '명', count + ' pilots') : null].filter(Boolean).join(', '));
  }

  paintBar() {
    if (!this.bar) return;
    const say = this.say2, filming = this.sight.filmed !== null || Boolean(this.media.recorder);
    this.bar.set({
      state: filming ? this.panel.filmSign : null,
      tools: stageTools({say,
        view: {value: this.viewWord(this.view), menu: () => this.viewList()},
        display: {menu: () => displayRows({document: this.document, view: this.viewSet, say, has: this.roomMarks, rows: this.windowRows()})},
        capture: {menu: () => this.captureRows()},
        panel: {label: say('비행 정보', 'Flight info'), pressed: Boolean(this.side?.isOpen), press: () => {this.releaseKeys(); this.side.toggle();}}}),
      // F lowers the aircraft here, so the full screen has no key of its own.
      menu: () => moreRows({say, document: this.document, rows: [{icon: 'sun', label: say('날씨와 시간', 'Weather and time'), press: () => this.openWeather()}], help: () => this.openHelp()}).map(row => row.hint === 'F' ? {...row, hint: undefined} : row),
    });
  }

  // 시점: the five views, then only what belongs to the one in sight. Nearer and further stand there for a hand without a wheel.
  viewList() {
    const say = this.say2, rows = viewRows(this.document, say, {current: this.view, available: [...this.views], way: this.chaseStyle,
      onView: id => this.chooseView(id), onWay: id => this.chooseChaseStyle(id), adjust: this.viewAdjust()});
    if (this.view === 'chase' || this.view === 'top') rows.push('rule',
      {icon: 'plus', label: say('가까이', 'Nearer'), hint: '+', keep: true, press: () => this.zoomView(1 / ZOOM_STEP)},
      {icon: 'minus', label: say('멀리', 'Further'), hint: '−', keep: true, press: () => this.zoomView(ZOOM_STEP)});
    const inside = terminalRow(this);
    if (inside) rows.push('rule', inside);
    return rows;
  }

  // The marks of the map's list a flight room can draw; names of others only where others fly.
  get roomMarks() {
    const ports = this.config.site.vertiports?.length;
    return ['paths', 'places', 'buildings', ...(ports ? ['portLabels', 'lights', 'routes', 'routeLabels'] : []), ...(this.prepared?.together ? ['labels'] : [])];
  }

  windowRows() {
    const say = this.say2, {metrics} = this.viewSet.value.panes;
    const seat = this.view === 'pilot' && this.physicalCockpit, own = (id, ko, en, off = false) => ({label: say(ko, en), checked: this.small.kind === id, keep: true, disabled: off, press: () => this.small.toggle(id)});
    return [{label: say('비행 수치', 'Flight figures'), checked: metrics !== false, keep: true, press: () => this.viewSet.set({panes: {metrics: metrics === false}})},
      ...(seat ? [] : [own('instruments', '계기판 창', 'Instrument window')]), own('camera', '카메라 창', 'Camera window', this.view === 'fpv'), ...(seat ? [] : [own('chart', '지도 창', 'Chart window')])];
  }

  pictureChanged(kind) {
    if (!this.strip) return;
    this.placePicture();
    this.syncTouch();
    if (kind === 'instruments') this.glass.next = 0;
    if (kind === 'chart') this.paintMinimap(this.pose(this.window.performance.now()));
  }

  panelToggled(open) {
    this.paintBar();
    if (open) this.paintPanel();
    this.syncTouch();
  }

  get windless() { return Boolean(this.model?.aam_practice && !this.model?.wind_profiles); }

  // Why the wind cannot be chosen now, or ''.
  windHeld(state=this.state) {
    if(this.windless)return this.text('무풍 비행 전용','Calm air only');
    if(this.socket&&state&&!state.live_wind)return this.text('운항 중','In flight');
    if(this.test&&!state?.live_wind)return this.text('시험 조건의 바람','Wind of the test');
    return '';
  }

  openHelp() {
    this.releaseKeys();
    this.panel.help.showModal();
    this.panel.help.tabIndex = -1;
    this.panel.help.focus?.({preventScroll: true});
  }

  // A choice that only a new flight can take: an aircraft that has not left its stand starts again with it at once.
  applyNext(change) {
    change();
    if (this.socket && this.trip?.airborne && !this.result) {this.say(this.text('다음 비행부터 적용', 'From the next flight on')); return;}
    if (this.socket) this.restart();
  }

  chooseScenario(id) {
    this.applyNext(() => {
      this.scenarioId = id;
      if (!this.socket || !this.trip?.airborne) this.scene?.setScenario(this.scenario);
    });
    this.updateSetup();
  }

  get caseLabel() { return this.test?.cases[this.caseIndex ?? 0]?.label ?? ''; }

  // The tilt of the rotors, measured, and the word of a transition while one runs. A tilt set by hand says its aim.
  tiltOf(state) {
    const [left, right] = state.vdt?.tilt_from_vertical_deg ?? state.nacelles?.tilt_from_vertical_deg ?? [];
    const pair = Number.isFinite(left) && Number.isFinite(right);
    const angle = pair ? (left + right) / 2 : Number.isFinite(state.front_tilt_deg) ? 90 - state.front_tilt_deg : left ?? state.tilt_deg;
    return {angle, left, right, pair, uneven: pair && Math.abs(left - right) >= 1};
  }

  tiltWords(state) {
    const {angle, left, right, uneven} = this.tiltOf(state), manual = state.vdt?.control?.manual_tilt_deg;
    const now = uneven ? this.text('좌 ', 'L ') + num(left, 0) + '°, ' + this.text('우 ', 'R ') + num(right, 0) + '°' : angle == null ? null : num(angle, 0) + '°';
    return Number.isFinite(manual) ? [now, this.text('목표 ', 'target ') + num(manual, 0) + '°'].filter(Boolean).join(', ') : now;
  }

  conversionWord(state) {
    const manual = state.vdt?.control?.manual_tilt_deg;
    if (Number.isFinite(manual)) {
      // A partial manual tilt is not a request to return to hover. A nacelle can also stand because its angle was limited.
      const limit = state.vdt.control.tilt_limit, reason = limit !== 'none' && TILT_LIMITS[limit];
      return {text: this.text('수동 틸트 ', 'Manual tilt ') + this.tiltWords(state) + (reason ? ', ' + this.text(reason[0] + ' 제한', reason[1] + ' limit') : ''), tone: reason ? 'caution' : 'info'};
    }
    if (STATE_OF[state.flight_regime] !== 'transition') return null;
    const {angle} = this.tiltOf(state), forward = state.flight_regime === 'transition_to_cruise';
    return {text: (forward ? this.text('순항 전환 중', 'Changing to cruise') : this.text('착륙 전환 중', 'Changing to landing')) + (angle == null ? '' : ', ' + this.text('틸트 ', 'tilt ') + num(angle, 0) + '°'),
      share: angle == null ? null : (forward ? angle : 90 - angle) / 90};
  }

  // The flight's own reading of height and speed for the strip (platform/web/flight_readouts.js).
  readout(state) {
    const measured = Number.isFinite(state.terrain_rise_m);
    const relative = this.family === 'multirotor' && !measured && state.distance_m > this.config.site.range_m;
    // The flight's altitude has the pad as its datum. As a low aircraft
    // settles onto ground below that datum, include the visible landing blend.
    const rise = state.terrain_rise_m;
    const shown = rise < 0 ? this.scene?.pose?.altitude_m ?? state.altitude_m : state.altitude_m;
    const height = measured ? state.grounded ? 0 : Math.max(0, shown - rise) : state.altitude_m;
    const low = measured && rise > 5 && height < 10 && !state.grounded && state.phase === 'flying';
    const field = this.config?.site?.origin?.height_m;
    return {height_m: height, altitude_m: Number.isFinite(field) ? field + state.altitude_m : null,
      speed_mps: this.conventional ? state.airspeed_mps : Math.hypot(state.north_mps, state.east_mps), airspeed: this.conventional,
      battery_pct: state.battery_pct, estimated: this.batteryEstimated, small: this.smallAircraft,
      relative, low, slow: Boolean(this.conventional && state.stalled)};
  }

  runwayLeft(state) {
    const length = this.config.site.runway?.length_m;
    if (!state.grounded || !state.on_runway || !Number.isFinite(length - state.along_runway_m)) return null;
    return Math.round(Math.max(0, Math.min(length, length - state.along_runway_m)));
  }

  obstacleName(name) { return this.language === 'en' ? interiorText(name) : name; }

  pressNext() {
    const step = this.stripView?.next;
    if (!step || step.disabled) return;
    if (step.sound && step.sound !== 'none') this.cue(step.sound);
    step.press();
  }

  // The figures of the panel, while it is open.
  paintPanel(state = this.state) {
    const {side} = this;
    if (!side) return;
    if (side.tab === 'data') {if (state && !this.instruments && side.isOpen) this.paintSensors(state); return;}
    const say = this.say2, mission = state ? this.missionWord(this.state) : null;
    side.missionBox.hidden = !side.mission && !mission;
    side.put('task', mission?.text ?? null);
    // The line above says the way to the next point; only the camera's heading is not in it.
    const bearing = state ? this.missionBearing(this.state) : null;
    side.put('bearing', bearing && !mission?.text.includes(bearing) ? bearing : null);
    const at = state ? this.readout(state) : {};
    side.put('height', state ? num(at.height_m, at.small ? 1 : 0) + ' m' : '—');
    side.put('altitude', Number.isFinite(at.altitude_m) ? num(at.altitude_m, 0) + ' m' : null);
    side.put('climb', state ? num(state.climb_mps ?? 0) + ' m/s' : '—');
    side.put('ground', this.conventional ? state ? num(Math.hypot(state.north_mps, state.east_mps)) + ' m/s' : '—' : null);
    side.put('home', this.conventional ? null : state ? num(state.distance_m, 0) + ' m' : '—');
    side.put('throttle', this.conventional ? state ? num(state.throttle * 100, 0) + ' %' : '—' : null);
    const left = this.conventional && state ? this.runwayLeft(state) : null;
    side.put('runway', left === null ? null : left + ' m');
    if (this.model.cruise_supported) {
      const where = FLIGHT_STATES[STATE_OF[state?.flight_regime] ?? 'vertical'];
      side.put('regime', say(where.ko, where.en));
      side.put('tilt', state ? this.tiltWords(state) : null);
      // On the wing: the air speed it holds with the keys let go, and the way it needs to stand still again.
      const wing = state && state.flight_regime !== 'hover', way = state?.stopping_way_m, held = state?.speed_goal_mps;
      side.put('hold', wing && state.cruise_requested && Number.isFinite(held) ? num(held * 3.6, 0) + ' km/h' : null);
      side.put('stop', wing && Number.isFinite(way) && way >= 10 ? Math.round(way / 10) * 10 + ' m' : null);
    }
    side.sight.hidden = this.view !== 'ground' || this.family === 'vdt';
  }

  // What the mission asks for now: {text, tone, share}, or null.
  missionWord(state) {
    const {scenario} = this, mission = state?.mission;
    if (!mission || !scenario) return null;
    const count = scenario.waypoints.length, target = scenario.waypoints[mission.index], share = count ? mission.index / count : null;
    if (mission.test_phase === 'failed' && mission.failure_reason) {
      const reasons = {collision:['충돌','Collision'], unexpected_ground:['예기치 않은 접지','Unexpected ground contact'],
        pad_miss:['정차 위치 오차 1 m 초과','Parking error exceeds 1 m'], low_battery:['배터리 부족','Battery reserve reached'],
        insufficient_range:['출발 보류, 착륙 예비량 포함 항속 부족','Held at departure, insufficient range with landing reserve'],
        departure_unstable:['출발 FATO 대기 조건 이탈','Departure standby outside limits'],
        attitude_limit:['롤 또는 피치 90° 도달','Roll or pitch reached 90°'],
        phase_timeout:['단계 시간 초과','Phase timed out']};
      const failedAt = TEST_PHASES[mission.failed_stage], {required_ah, available_ah} = mission.metrics ?? {};
      if (mission.failure_reason === 'insufficient_range' && [required_ah, available_ah].every(Number.isFinite)) {
        return {tone: 'danger', text: this.text(`출발 보류, 예비량 포함 ${required_ah.toFixed(2)} Ah 필요, 잔량 ${available_ah.toFixed(2)} Ah`,
          `Departure held, ${required_ah.toFixed(2)} Ah required with reserve, ${available_ah.toFixed(2)} Ah available`)};
      }
      return {tone: 'danger', text: [failedAt && this.text(...failedAt), this.text(...TEST_PHASES.failed), this.text(...(reasons[mission.failure_reason] ?? ['원인 미상','Unknown cause']))].filter(Boolean).join(', ')};
    }
    if (mission.complete) return {text: this.text('임무 완료', 'Mission complete'), share: 1};
    if (TEST_PHASES[mission.test_phase]) {
      let task = this.text(...TEST_PHASES[mission.test_phase]);
      if (mission.departure_guidance === 'into_wind') task += ', ' + this.text('바람을 향해 기수 정렬', 'Aligning into wind');
      if (mission.departure_guidance === 'join_route') task += ', ' + this.text('전진하며 항로 합류', 'Joining the route in forward flight');
      if (this.seoulOperation && target && mission.test_phase === 'route_cruise') {
        task += ', ' + this.text(target.label, target.label_en);
        if (target.arc) task += ', ' + (target.arc.sweep_deg > 0 ? this.text('우선회', 'Right') : this.text('좌선회', 'Left')) + ' ' + Math.abs(target.arc.sweep_deg) + '°';
      }
      return {text: task, share};
    }
    if (state.departure_assist_end_reason === 'missed_gate') return {text: this.text('경유점 놓침, 직접 조종', 'Waypoint missed, manual flight'), tone: 'caution'};
    if (state.grounded && scenario.id === 'free') return null;
    if (mission.photo_ready) return {text: this.text('촬영 구도 확보, C 촬영', 'Framing ready, C for photo')};
    if (scenario.id === 'precision') return mission.precision_outbound ? {text: this.text('출발점 복귀 뒤 착륙', 'Return to home and land')} : null;
    if (target) {
      const distance = Math.hypot(target.north_m - state.north_m, target.east_m - state.east_m);
      return {share, text: this.text('지점 ', 'Point ') + (mission.index + 1) + ' / ' + count + ', ' + num(distance, 0) + ' m, ' + this.missionBearing(state)};
    }
    return null;
  }

  // Where the next point of the mission lies, or where the camera should look.
  missionBearing(state) {
    const {scenario} = this, mission = state?.mission, target = scenario?.waypoints[mission?.index];
    if (!target || mission.complete || scenario.id === 'precision') return null;
    const inPhotoArea = scenario.id === 'photo' && Math.hypot(target.north_m - state.north_m, target.east_m - state.east_m) < 18;
    const point = inPhotoArea ? scenario.subject : target, dx = point.north_m - state.north_m, dy = point.east_m - state.east_m;
    const bearing = Math.round(Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360 + '°';
    if (!inPhotoArea) return this.text('방위 ', 'bearing ') + bearing + ', ' + this.text('목표 고도 ', 'altitude ') + target.altitude_m + ' m';
    return this.text('촬영 방향 ', 'camera heading ') + bearing + ', ' + this.text('카메라 각도 ', 'camera tilt ') + num(Math.atan2(point.height_m - state.altitude_m, Math.hypot(dx, dy)) * 180 / Math.PI, 0) + '°';
  }

  openGallery() {
    this.releaseKeys();
    this.paintGallery();
    this.gallery.open();
  }

  // The figures over the picture along its top and bottom, as the map measures it: the aircraft sits low in what they
  // leave open (chase_follow.js uncoveredBelow), and in the seat the eye looks through the free middle.
  measureCover() {
    const stage=this.panel.stage,origin=stage.getBoundingClientRect();
    const across=origin.left+origin.width/2,half=origin.top+origin.height/2;
    let top=0,bottom=0;
    const windows=[];
    this.scene.overlayBounds=[];
    for(const control of stage.querySelectorAll('.adt-strip,.adt-panel:not([hidden]),.weather-card,.room-window:not([hidden]),.touch-stick')){
      const b=control.getBoundingClientRect();
      if(!b.width || !b.height)continue;
      if(b.left<=across && b.right>=across){
        if(b.top>=half)bottom=Math.max(bottom,origin.bottom-b.top);
        else if(b.bottom<=half)top=Math.max(top,b.bottom-origin.top);
      }
      const bounds={left:b.left-origin.left,right:b.right-origin.left,top:b.top-origin.top,bottom:b.bottom-origin.top};
      this.scene.overlayBounds.push(bounds);
      if(control.matches('.adt-panel,.room-window'))windows.push(bounds);
    }
    if(this.view==='pilot')this.scene.seatMiddle=freeMiddle(windows,origin.width,origin.height,
      this.scene.pilotHead?.reach,this.scene.map?.camera.frustum);
    this.scene.chaseCover=this.view==='chase'?{width:origin.width,height:origin.height,top,bottom}:null;
  }

  deactivate() {
    if (!this.active) return;
    if (this.graphicsNotice) {
      this.graphicsNotice.remove();
      this.graphicsNotice = null;
      this.panel.stage.hidden = false;
    }
    if (this.socket && this.state && !this.test) this.result ??= this.flown();
    this.active = false;
    this.settings?.rest();
    this.window.aerodtFrameProbe?.idle();
    this.instruments?.close();
    this.side?.close();
    this.events.abort();
    this.swap?.abort();
    this.swap = null;
    this.previewFailed = false;
    this.panel.swap.hidden = true;
    this.panel.map.removeAttribute('aria-busy');
    this.window.cancelAnimationFrame(this.animation);
    this.window.clearTimeout(this.noticeTimer);
    this.notice = null;
    if (this.caseTimer) {this.window.clearTimeout(this.caseTimer); this.caseTimer = null;}
    for (const dialog of this.root.querySelectorAll('dialog[open]')) dialog.close();
    if (this.weatherPanel?.dialog.open) this.weatherPanel.dialog.close();
    this.gallery?.close();
    this.endFlight();
    this.sound.close();
    // A 동시 접속 seat stays while the room is only put aside; the others are drawn again when it comes back.
    this.scene?.destroy();
    this.scene = null;
    hideCredits(this.document, this.pageKey);
    this.panel.recMark.hidden = true;
    this.root.dataset.recording = 'false';
    this.small.hold(false);
  }

  destroy() {
    this.deactivate();
    this.togetherLink?.close();
    this.sticks?.destroy();
    this.sticks = null;
    this.stopSoundWatch?.();
    this.stopViewWatch?.();
    this.lookControl?.release?.();
    this.settings?.release();
    this.instruments?.close();
    this.sight?.stopFilm();
    this.media.destroy();
    this.side?.destroy();
    this.small?.destroy();
    this.strip?.destroy();
    this.gallery?.root.remove();
    if (this.bar) {
      this.bar.set({state: null, tools: [], menu: null});
      if (this.ownBar) {if (this.frame?.bar?.guest === this.bar) this.frame.bar.guest = null; this.bar.destroy?.();}
      this.bar = null;
    }
    this.weatherPanel?.dialog.remove();
    this.root?.remove();
  }
}
