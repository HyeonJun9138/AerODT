// 임무 생성 (2026-12-30), the first page of AAM: where from, where to, with what and how, on one map, and one press to
// flying. The map is 3D and flies the chosen flight before it is flown (mission_scene.js). A start alone is a free flight, 함께 a shared one, a destination makes it a planned flight (mission_rules.js). The
// page needs neither the map of the operations nor a flight room; it hands the mission on and stays as it is for the next one.
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {button, closeMenu, segmented} from '../../../../../platform/web/design_system/parts.js';
import {edgeRight} from '../../../../../platform/web/design_system/screen_edges.js';
import {viewSettingsOf} from '../../../../../platform/web/view_settings.js';
import {lookWords, sceneLookSetting} from '../../../../../platform/web/scene_look_settings.js';
import {FLIGHT_WIND_PROFILES, windOf, windRecord, windRow, windWords} from '../../../../../platform/web/wind_setting.js';
import {roundCorners} from '../../../../../platform/web/flight_plan.js';
import {stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {placePreview} from '../flight_choices.js';
import {MissionMap, areaOf} from './mission_map.js';
import {MissionComposer} from './mission_composer.js';
import {MissionOverview} from './mission_overview.js';
import {at as pointAt, forecastOf, wayOf} from './mission_forecast.js';
import {DRAFT_KEY, HOME_PORT, MissionRules, craftList, placeId, planRequest, readStored, store} from './mission_rules.js';

const STYLE = new URL('./mission.css', import.meta.url).href;
const PREVIEW_MS = 160, WATCH_MS = 1000, CROWD_MS = 4000, STEPS = 480, TOGETHER_ADDRESS = '#/uam/flight_test_twin/vdt/together';
const REGIONS = [{id: 'seoul', label: '수도권'}, {id: 'ulsan', label: '울산'}];
// What a refusal is about, by its words.
const ABOUT = [['conditions', /탑승|승객|바람|풍속|기상|passenger|wind|weather/i], ['craft', /기체|비행체|설계|aircraft|design/i], ['to', /항로|버티포트|출발|도착|route|vertiport/i], ['control', /주기장|게이트|접속|gate/i]];
export const fieldOf = text => ABOUT.find(([, words]) => words.test(text ?? ''))?.[0] ?? null;

// The 3D map, read when the page is opened first.
const readScene = async () => {
  const [{MissionScene}, {handheld}] = await Promise.all([import('./mission_scene.js'), import('/visualization/memory_class.js')]);
  return {MissionScene, light: handheld()};
};

// Free flight uses the air taxi controls. The legacy manual route accepts only the station wind.
const variableWind = state => state?.way === 'plan' ? state.control === 'auto' : ['aam', 'lab'].includes(state?.craft?.group);

// The map, the weather card and the plan share the same limits and aircraft defaults.
function missionWind(view, state) {
  const setting = view.value.wind;
  const wind = windOf(setting, {max: state?.windMax, aam: !['vertical', 'runway'].includes(state?.craft?.group)});
  const kind = variableWind(state) && FLIGHT_WIND_PROFILES.includes(wind.kind) ? wind.kind : 'steady';
  return {...wind, kind, randomFrom: Boolean(setting.randomFrom && wind.speed > 0)};
}

export class MissionPage {
  // service: {choices(signal): flight_choices.js, options(), aircraft(signal, options), preview(request), network(),
  //   scene: {choices, normalize, defaults}}.
  // startFree(task, choice) opens a flight room, startPlan(request, aircraft) the map with the flight; both reject with the
  // words of what was refused. busy(): whether a day of many aircraft runs.
  constructor({document, window, host, service, choice = null, language = 'ko', busy = () => false, startFree, startPlan, onReturn = () => {}, scene = readScene, random = Math.random}) {
    Object.assign(this, {document, window, host, service, language, busy, startFree, startPlan, onReturn, readScene: scene, random});
    this.storage = window.localStorage; this.wanted = choice;
    const el = this.el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    this.view = viewSettingsOf(document, this.storage);
    this.rules = new MissionRules(); this.draft = readStored(this.storage, DRAFT_KEY, {}); this.aim = 'to'; this.sequence = 0; this.working = false;
    this.world = {crafts: [], places: [], reach: {}, taken: null, together: null};

    this.region = segmented(document, {items: REGIONS, value: 'seoul', label: '지역', onChange: id => this.lookAt(id)});
    this.region.root.classList.add('adt-seg--float');
    this.dayButton = button(document, {label: '다중 운용 진행 중', icon: 'back', press: () => this.onReturn()}); this.dayButton.classList.add('ms-day'); this.dayButton.hidden = true;
    this.overlay = el('div', {class: 'ms-top'}, el('div', {class: 'ms-top__row'}, this.region.root, this.dayButton));
    this.whole = button(document, {label: '전체 보기', icon: 'fit', iconOnly: true, press: () => this.map.fit(true, true)}); this.whole.classList.add('ms-whole'); this.whole.hidden = true;
    this.stage = el('div', {class: 'ms-stage'}, this.overlay, this.whole);
    this.overview = new MissionOverview({document, window, stage: this.stage, card: this.overlay, onPick: id => this.change({to: id}), onHover: share => this.map?.show(share === null ? null : this.pointOf(share), share),
      onToggle: on => {if (this.overview?.wide) this.overview.closed = !on; this.paintBar(); this.inset();}});
    this.retry = button(document, {label: '다시 시도', icon: 'undo', press: () => void this.load()});
    this.lost = el('div', {class: 'ms-lost', role: 'alert'}, el('span', {text: '기체와 장소 불러오기 실패'}), this.retry); this.lost.hidden = true; this.stage.append(this.lost);
    this.root = el('section', {class: 'ms', 'aria-label': '임무 생성'}, el('link', {rel: 'stylesheet', href: STYLE}), this.stage);
  }
  // The 3D map, or the flat one where nothing in 3D can be drawn.
  async raise() {
    const options = {document: this.document, window: this.window, host: this.stage, label: '버티포트 지도', onPick: id => this.pick(id), onMoved: moved => {this.whole.hidden = !moved;}};
    let map = null;
    try {
      const {MissionScene, light} = await (this.sceneRead ??= this.readScene());
      map = new MissionScene({...options, light, onTime: share => this.overview.run(share), onLost: () => {if (this.map === map) void this.lower();}});
    } catch {map?.destroy(); map = new MissionMap(options);}
    return map;
  }
  // Everything that has been chosen, on a map that was just made.
  dressMap(map) {
    this.map = map; map.setArea(this.world.area ?? 'seoul'); map.setSky?.(this.sky());
    if (this.ready) {map.setPlaces(this.world.places); if (this.network) map.setNetwork(this.network); this.paintMap(); map.setCraft?.(this.craftLook()); if (this.plan) this.drawRoute();}
    this.inset(); if (this.active) map.wake?.();
  }
  // The drawing in 3D broke off: the flat map takes its place.
  async lower() {this.sceneRead = Promise.reject(new Error('lost')); this.sceneRead.catch(() => {}); const old = this.map; this.map = null; old.destroy(); this.dressMap(await this.raise());}
  paintBar() {
    const {overview} = this;
    this.host.studioFrame?.bar?.set({tools: overview?.wide ? stageTools({panel: {label: '비행 개요', pressed: overview.open, press: () => overview.panel.toggle()}}) : [],
      menu: [{id: 'first', icon: 'undo', label: '처음 선택으로', press: () => this.first()}]});
  }
  async start() {
    const {document, window, stage} = this;
    this.host.studioFrame?.scene?.();
    this.host.append(this.root);
    // One field has an outline at a time: the ring of the keyboard where keys are used, the end the map fills otherwise.
    this.hand = event => {this.root.dataset.hand = event.type === 'keydown' ? 'keys' : 'pointer';};
    for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, this.hand, true);
    this.composer = new MissionComposer({document, window, host: stage, weather: this.makeWeather(), onChange: change => this.change(change),
      onSwap: () => this.apply(this.rules.settle({...this.draft, from: this.draft.to, to: this.draft.from}, 'from')), onAim: end => this.aimAt(end),
      onInvite: button => void this.invite(button), onStart: () => void this.begin()});
    this.composer.aim(this.aim);
    this.paintBar();
    this.dressMap(await this.raise());
    this.host.studioFrame?.loadProgress?.(.25);
    this.sizes = new window.ResizeObserver(() => this.inset());
    this.sizes.observe(this.stage); this.sizes.observe(this.composer.root); this.sizes.observe(this.overview.root);
    this.composer.paint(this.rules.read(this.draft), this.world); this.composer.ready({blocked: '기체와 장소 불러오는 중'});
    this.activate();
    // The cover goes when the land is drawn and the last choice stands in its fields; a slow server holds it for three seconds.
    let late = 0;
    return Promise.race([Promise.all([this.loading, this.map.drawn()]), new Promise(done => {late = window.setTimeout(done, 3000);})]).then(() => {window.clearTimeout(late); return this;});
  }
  activate(choice = null) {
    if (choice) this.wanted = choice;
    this.active = true; this.composer.say('');
    this.unwatch ??= this.view.watch?.(() => {if (this.active) this.changed('conditions');}) ?? null;
    if (this.map) this.map.wake?.(); else if (this.lowered) {this.lowered = false; void this.raise().then(map => this.dressMap(map));}
    this.window.clearInterval(this.timer);
    this.timer = this.window.setInterval(() => {if (Boolean(this.busy()) !== this.blocked) this.paintStart();}, WATCH_MS);
    this.loading = this.load();
  }
  deactivate() {
    this.active = false; this.request?.abort(); this.window.clearInterval(this.timer); this.window.clearInterval(this.crowdTimer); this.crowdTimer = null;
    this.window.clearTimeout(this.previewTimer); this.sequence++; closeMenu(false);
    // A phone needs the room for the flight itself; the map is made again on the way back.
    if (this.map?.light) {this.map.destroy(); this.map = null; this.lowered = true;} else this.map?.sleep?.();
  }
  destroy() {
    this.deactivate(); this.unwatch?.(); this.unwatch = null; this.sizes?.disconnect(); this.map?.destroy(); this.overview.destroy(); this.look?.release?.();
    for (const type of ['keydown', 'pointerdown']) this.document.removeEventListener(type, this.hand, true);
    this.host.studioFrame?.bar?.set({tools: [], menu: null}); this.root.remove();
  }
  // Handed over by another page: an aircraft by its own name or by the planned flight's, a place, a destination, who flies.
  // What is not named stays as it was chosen last. `start`: the flight begins at once (다시 비행).
  choose(choice) {this.wanted = choice; if (this.ready) this.take();}
  take() {
    const wanted = this.wanted; this.wanted = null;
    if (!wanted) return;
    const asked = typeof wanted === 'string' ? {modelId: wanted} : wanted, look = asked.exterior && asked.exterior !== 'wheels' ? ':' + asked.exterior : '', {crafts, byId} = this.rules;
    const craft = crafts.find(row => row.key === asked.modelId + look || asked.plan && row.plan === asked.plan) ?? crafts.find(row => asked.modelId && (row.item?.modelId === asked.modelId || row.plan === asked.modelId) || asked.name && row.name === asked.name);
    const from = asked.site ?? asked.from, next = {...this.draft, ...(craft ? {craft: craft.key, name: craft.name} : {}), ...(byId.has(from) || 'to' in asked ? {kept: undefined} : {}), ...(byId.has(from) ? {from} : {}), ...('to' in asked ? {to: asked.to, control: null} : {}),
      ...(asked.control ? {control: asked.control} : {}), ...(Number.isFinite(asked.passengers) ? {passengers: asked.passengers} : {})};
    const before = this.draft;
    this.apply(this.rules.settle(next, asked.control === 'together' ? 'control' : asked.to ? 'to' : from ? 'from' : 'craft')); this.follow(); this.aimAt(this.rules.aim(this.draft));
    const moved = asked.start || 'to' in asked || !before.craft ? null : this.rules.moved(before, this.draft, {...(craft ? {craft: 1} : {}), ...(byId.has(from) ? {from: 1} : {})});
    this.composer.say(moved?.text ?? '', moved?.field, 'info');
    if (asked.start && (craft || !asked.modelId)) void this.begin();
  }
  first() {this.composer.say(''); this.apply(this.rules.settle({})); this.follow(); this.aimAt(this.rules.aim(this.draft));}

  // --- what there is to choose from ---------------------------------------------------------------------------------
  async load() {
    this.request?.abort();
    const {signal} = this.request = new this.window.AbortController(), {service} = this;
    this.lost.hidden = true;
    const asked = service.options(); asked.catch?.(() => {});
    const planned = service.aircraft(signal, asked).catch(() => null), network = service.network().catch(() => null);
    const [choices, options] = await Promise.all([service.choices(signal).catch(() => null), asked.catch(() => null)]);
    if (signal.aborted) return;
    if (!choices && !options) {if (!this.ready) {this.lost.hidden = false; this.composer.ready({blocked: '기체와 장소 불러오기 실패'});} return;}
    this.host.studioFrame?.loadProgress?.(.6);
    this.choices = choices; this.options = options;
    const places = this.placesOf(choices, options), reach = Object.fromEntries(Object.entries(options?.reachable ?? {}).map(([from, list]) => [placeId(from), list.map(placeId)]));
    const crafts = craftList(choices?.groups, options ? await planned : []);
    if (signal.aborted) return;
    this.host.studioFrame?.loadProgress?.(.8);
    this.world = {...this.world, crafts, places, reach, together: choices?.together ?? null};
    this.rules = new MissionRules({crafts, places, reach, home: choices?.places?.home});
    if (!this.draft.craft) {
      const first = choices?.first;
      this.draft = {craft: first ? first.modelId + (first.exterior && first.exterior !== 'wheels' ? ':' + first.exterior : '') : null, from: choices?.places?.selected ?? HOME_PORT};
    }
    const opened = !this.ready; this.ready = true;
    const next = this.rules.settle(this.draft);
    if (opened) {const from = places.find(place => place.id === next.from); this.showArea(from ? areaOf(from.longitude, from.latitude) ?? 'seoul' : 'seoul');}
    this.map?.setPlaces(places);
    this.apply(next); if (opened) this.aimAt(this.rules.aim(this.draft)); this.take();
    void network.then(found => {if (found && !signal.aborted) {this.network = found; this.map?.setNetwork(found);}});
  }
  // Every place a flight can begin at, once: the vertiports, and the airfield and landmarks of the drones.
  placesOf(choices, options) {
    const rows = (choices?.places?.items ?? []).filter(place => Number.isFinite(place.longitude)).map(place => ({id: place.id, name: place.label ?? place.name, full: place.name, words: [place.name, place.area].join(' '), port: Boolean(place.vertiport),
      longitude: place.longitude, latitude: place.latitude, preview: place.preview}));
    for (const port of options?.vertiports ?? []) {
      const id = placeId(port.id), name = this.language === 'en' ? null : port.name, known = rows.find(row => row.id === id);
      if (known) {if (name) known.name = name;}
      else rows.push({id, name: port.name, words: port.id, port: true, longitude: port.longitude, latitude: port.latitude, preview: placePreview({id, vertiport: port.id, latitude: port.latitude, longitude: port.longitude})});
    }
    // A landmark that has the name of a vertiport says that it is the place in the open.
    for (const row of rows) {
      row.region = !row.port ? 'field' : areaOf(row.longitude, row.latitude) === 'ulsan' ? 'ulsan' : 'seoul';
      if (!row.port && rows.some(other => other.port && other.name === row.name)) row.name = row.full;
    }
    return rows;
  }

  // --- choosing ----------------------------------------------------------------------------------------------------
  change(change) {
    this.composer.say('');
    const before = this.draft, {from, craft} = before;
    this.apply(this.rules.change(before, change));
    const moved = this.rules.moved(before, this.draft, change);
    if (moved) this.composer.say(moved.text, moved.field, 'info');
    if (from !== this.draft.from || craft !== this.draft.craft || change.control) this.aimAt(this.rules.aim(this.draft));
    // Automatic flight goes somewhere: the list of destinations is the next thing to choose from.
    if (change.control === 'auto' && !this.draft.to) this.composer.open('to');
    else if (from !== this.draft.from) this.follow();
  }
  aimAt(end) {this.aim = end; this.composer.aim(end); this.paintMap();}
  // The map goes to the region a new start lies in.
  follow() {
    const from = this.rules.byId.get(this.draft.from), area = from && areaOf(from.longitude, from.latitude);
    if (area && area !== this.world.area) this.showArea(area);
  }
  showArea(id) {this.world.area = id; this.region.set(id); this.map?.setArea(id); this.paintMap(); this.paintCard();}
  // The numbers of a route stand beside it: the small card steps back while the other region is looked at.
  paintCard() {
    const {from} = this.state ?? {}, on = String(Boolean(this.shownKey && from && (areaOf(from.longitude, from.latitude) ?? 'seoul') === this.world.area)), {root} = this.overview;
    if (root.dataset.on !== on) {root.dataset.on = on; this.inset();}
  }
  // The other region, looked at by hand: nothing there can be reached from here, so the next place is a start.
  lookAt(id) {
    this.showArea(id);
    const from = this.rules.byId.get(this.draft.from);
    this.aimAt(from && areaOf(from.longitude, from.latitude) !== id ? 'from' : this.rules.aim(this.draft));
  }
  // A press on the map fills the outlined end. A press on an end outlines it, and nothing is ever taken away.
  pick(id) {
    if (!this.ready) return;
    const {draft, rules, state} = this;
    this.composer.say('');
    if (id === draft.from) return this.aimAt('from');
    if (id === draft.to) return this.aimAt('to');
    if (this.aim === 'from' || state.limits.to) {
      const why = state.limits.from(id);
      return why ? this.composer.say(why, 'from') : this.change({from: id});
    }
    if (!rules.reach[id]) return this.composer.say('도착은 버티포트만', 'to');
    if (!rules.joined(draft.from, id)) return this.composer.say(state.from.name + '에서 가는 항로 없음', 'to');
    this.change({to: id});
  }
  apply(draft) {
    this.draft = draft; store(this.storage, DRAFT_KEY, draft);
    this.changed();
  }
  changed() {
    this.state = this.rules.read(this.draft);
    this.composer.paint(this.state, this.world); this.overview.paint(this.state, this.world); this.overview.seatGuests(this.composer.with.root, this.composer.root);
    this.map?.setCraft?.(this.craftLook()); this.map?.setSky?.(this.sky());
    this.paintMap(); this.paintStart(); this.watchCrowd(); this.forecast();
  }
  paintMap() {
    const {draft, rules, state} = this;
    if (!state || !this.map) return;
    // The places the outlined end can go to stay clear, the others step back.
    this.map.paint({from: draft.from, to: draft.to, free: id => this.aim === 'to' ? rules.joined(draft.from, id) : !state.limits.from(id)});
  }
  // What the map draws of the aircraft and of the air.
  craftLook() {const {craft} = this.state ?? {}; return craft ? {preview: craft.preview, model: craft.item?.modelUrl ?? null} : null;}
  sky() {
    const {scene: {normalize, defaults, choices}} = this.service, look = normalize({...defaults, ...this.view.value.look}), {falls, station, coverage = 0} = choices?.weather?.[look.weather] ?? {};
    const usual = falls && station?.[falls.field], rate = usual ? (look.amount ?? usual) / usual : 1;
    // Keep the whole snow slider useful, including powder below and squalls above the preset.
    const much = look.weather === 'snow' ? Math.sqrt(rate) : Math.min(1.4, Math.max(.5, .55 + .45 * rate));
    return {hour: look.time, weather: look.weather, cover: (look.coverage ?? coverage * 100) / 100,
      mist: look.mist, thunder: look.thunder, much, wind: missionWind(this.view, this.state)};
  }
  paintStart() {
    this.blocked = Boolean(this.busy());
    const {state} = this, day = this.blocked && state?.way === 'plan';
    this.dayButton.hidden = !this.blocked;
    if (!this.ready) return;
    const full = state.way === 'together' && this.world.taken && this.world.taken.capacity > 0 && this.world.taken.count >= this.world.taken.capacity;
    this.composer.ready({missing: state.missing, blocked: day ? '다중 운용 진행 중' : full ? '빈 주기장 없음' : '', working: this.working});
  }
  // Who flies together is asked for only while that is what is chosen.
  watchCrowd() {
    const on = this.active && this.state.control === 'together' && this.world.together;
    if (Boolean(on) === Boolean(this.crowdTimer)) return;
    this.window.clearInterval(this.crowdTimer); this.crowdTimer = null;
    if (!on) return;
    const ask = async () => {
      try {this.world.taken = await this.world.together.summary(this.request.signal);} catch {this.world.taken = null;}
      if (this.active) {this.composer.paint(this.state, this.world); this.paintStart();}
    };
    this.crowdTimer = this.window.setInterval(ask, CROWD_MS); void ask();
  }

  // The address of the shared flight on this server, for the others to open.
  async invite(node) {
    const address = this.window.location.origin + this.window.location.pathname + TOGETHER_ADDRESS, label = node.querySelector('.adt-btn__label');
    try {await this.window.navigator.clipboard.writeText(address);} catch {
      // A page that is not served over https may not write there by itself.
      const box = this.el('textarea', {readonly: ''}); box.value = address; node.after(box); box.select(); const done = this.document.execCommand?.('copy'); box.remove(); node.focus();
      if (!done) return this.composer.say(address, 'control');
    }
    updateReadout(label, '복사됨'); this.window.clearTimeout(this.copied); this.copied = this.window.setTimeout(() => updateReadout(label, '초대 링크 복사'), 1600);
  }

  // --- 날씨 --------------------------------------------------------------------------------------------------------
  // The rows of the one weather setting and the one wind setting, lent to the list of this page.
  makeWeather() {
    const {document, view, language} = this, {choices, normalize, defaults} = this.service.scene, chosen = () => missionWind(view, this.state);
    const wind = windRow({document, language, id: id => 'mission-wind-' + id,
      kinds: FLIGHT_WIND_PROFILES, randomAtStart: true, change: wind => view.set({wind})});
    let box = null;
    // The picture of the weather, or of the hour under a clear sky.
    const icon = () => {const {hour, weather} = this.sky(); return {rain: 'rain', snow: 'snow', clear: hour === 'night' ? 'moon' : 'sun'}[weather] ?? 'cloud';};
    const weather = {icon,
      // 시간, 하늘 and 바람 each on its own.
      parts: () => {const [look, blows] = weather.words(), [time = '', ...sky] = look.split(', '); return [time, sky.join(', '), blows];},
      words: () => {
        const look = normalize({...defaults, ...view.value.look});
        return [look.style === 'classic' ? '' : lookWords(look, choices, language), windWords(chosen(), language)];
      },
      node: () => {
        this.look ??= sceneLookSetting({document, settings: view, choices, normalize, defaults, language, conditions: this.service.scene.conditions});
        return box ??= this.el('div', {class: 'ms-weather mx-tools__scene'}, this.look.parts.environment, wind.row);
      },
      refresh: ({max}) => {
        wind.kind.hidden = !variableWind(this.state);
        wind.paint(chosen(), {limit: max});
      },
    };
    return weather;
  }

  // --- the route and what it comes to -------------------------------------------------------------------------------
  planned(state = this.state) {
    const wind = missionWind(this.view, state);
    return planRequest(state, windRecord(wind), wind.kind);
  }
  forecast() {
    const {state, window} = this;
    const body = state.way === 'plan' && state.from && state.to ? {...this.planned(state), control_mode: undefined} : null;
    const key = body && JSON.stringify(body);
    if (key === this.shownKey) return;
    this.shownKey = key; const turn = ++this.sequence;
    window.clearTimeout(this.previewTimer);
    this.paintCard();
    if (!body) {this.plan = null; this.overview.clear(); this.map?.setRoute(null); this.map?.show(null); return;}
    this.overview.wait(state);
    this.previewTimer = window.setTimeout(async () => {
      try {
        const [answer, table] = await Promise.all([this.service.preview(body), this.times()]);
        if (turn !== this.sequence) return;
        const plan = answer?.plan ?? answer, craft = plan.aircraft ?? {};
        this.plan = plan; this.flight = forecastOf(plan, {fromPad: !state.passengers, dynamics: state.craft.row?.dynamics, table, power: craft.power_kw, capacity_kwh: craft.battery_capacity_kwh});
        this.overview.fill(this.flight); this.inset(); this.drawRoute();
      } catch (error) {
        if (turn !== this.sequence) return;
        this.shownKey = null; this.plan = null; this.overview.clear(); this.map?.setRoute(null); this.paintCard();
        const text = error?.message || '항로 계산 실패'; this.composer.say(text, fieldOf(text));
      }
    }, PREVIEW_MS);
  }
  // The measured times are one small file, read when the first route is shown.
  times() {return this.timesRead ??= this.window.fetch(new URL('./flown_times.json', import.meta.url)).then(answer => answer.ok ? answer.json() : null).catch(() => null);}
  // The moment of the flight at a share of its time, along the curves that are flown.
  pointOf(share) {return pointAt(this.curved, this.flight, share * this.flight.span).point;}
  drawRoute() {
    const {plan, flight} = this; this.curved = roundCorners(plan) ?? plan;
    const points = Array.from({length: STEPS + 1}, (_, i) => {
      const seconds = i / STEPS * flight.span, {stage, height, point} = pointAt(this.curved, flight, seconds), leg = flight.stages.findLast(one => one.start <= seconds) ?? flight.stages[0];
      return {point, height, stage, part: Math.min(1, (seconds - leg.start) / leg.duration)};
    }).filter(({point}) => point);
    this.map?.setRoute(wayOf(plan), {seconds: flight.span, points});
  }
  inset() {
    if (!this.composer || !this.stage.clientWidth) return;
    const wide = this.overview.wide; this.overview.seat(this.stage.clientWidth); if (wide !== this.overview.wide) this.paintBar();
    this.overview.seatGuests(this.composer.with.root, this.composer.root);
    const composer = this.composer.root, floats = this.window.getComputedStyle(composer).position === 'absolute', {root, open, panel} = this.overview, on = !this.overview.wide && root.dataset.on === 'true';
    const above = this.stage.clientWidth < 1140, phone = this.stage.clientWidth < 641;
    this.map?.setInsets({left: on && !above && floats ? root.offsetWidth + 60 : 48, right: (open ? panel.root.offsetWidth + 24 : 0) + 48 + edgeRight(this.window), top: phone ? (on ? 132 : 66) : 70, bottom: floats ? composer.offsetHeight + 46 : 34});
  }

  // --- 비행 시작 ----------------------------------------------------------------------------------------------------
  async begin() {
    if (this.working || !this.ready) return;
    const {state, choices} = this, {craft, way} = state;
    if (state.missing) return this.composer.open(state.missing.field);
    if (way === 'plan' && this.busy()) return this.paintStart();
    this.composer.close(); this.composer.say(''); this.working = true; this.paintStart();
    try {
      // Resolve once. Both flight rooms receive a numeric direction, and a replay keeps that same wind.
      if (missionWind(this.view, state).randomFrom) {
        const from = Math.floor(this.random() * 360);
        this.view.set({wind: {from, randomFrom: true}});
      }
      if (way === 'plan') await this.startPlan(this.planned(state), {key: craft.plan, plan: craft.plan, name: craft.name, preview: craft.preview});
      else {
        const {item} = craft, site = state.from.id;
        choices.remember(way, item); choices.places?.remember(site);
        await this.startFree(choices.taskFor(way, item, site), {modelId: item.modelId, exterior: item.exterior, modelUrl: item.modelUrl, name: craft.name, preview: item.preview, way, site, start: true,
          ...(item.vdt ? {vdt: item.vdt} : {}), ...(state.passengers === null ? {} : {passengers: state.passengers}), ...(way === 'together' ? {nickname: choices.together.value} : {})});
      }
    } catch (error) {const text = error?.message || '비행 시작 실패'; this.composer.say(text, fieldOf(text));}
    finally {this.working = false; this.paintStart();}
  }
}
