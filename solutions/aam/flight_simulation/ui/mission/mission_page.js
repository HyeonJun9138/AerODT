// 임무 생성 (2026-12-30), the first page of AAM: where from, where to, with what and how, on one map, and one press to
// flying. A start alone is a free flight, 함께 a shared one, a destination makes it a planned flight (mission_rules.js). The
// page needs neither the 3D map nor a flight room; it hands the mission on and stays as it is for the next one.
import {buildElement, buildSvg, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {button, closeMenu, segmented} from '../../../../../platform/web/design_system/parts.js';
import {edgeRight} from '../../../../../platform/web/design_system/screen_edges.js';
import {viewSettingsOf} from '../../../../../platform/web/view_settings.js';
import {lookWords, sceneLookSetting} from '../../../../../platform/web/scene_look_settings.js';
import {windOf, windRecord, windRow, windWords} from '../../../../../platform/web/wind_setting.js';
import {clock} from '../../../../../platform/web/flight_plan.js';
import {placePreview} from '../flight_choices.js';
import {MissionMap, areaOf} from './mission_map.js';
import {MissionComposer} from './mission_composer.js';
import {at as pointAt, forecastOf, wayOf} from './mission_forecast.js';
import {DRAFT_KEY, HOME_PORT, MissionRules, craftList, placeId, planRequest, readStored, store} from './mission_rules.js';

const STYLE = new URL('./mission.css', import.meta.url).href;
const PREVIEW_MS = 160, WATCH_MS = 1000, CROWD_MS = 4000, TOGETHER_ADDRESS = '#/uam/flight_test_twin/vdt/together';
const REGIONS = [{id: 'seoul', label: '수도권'}, {id: 'ulsan', label: '울산'}];
// The stages of a flight in the words of the buttons that begin them.
const PROFILE = {gate_out: '지상 이동', takeoff: '이륙', climb: '순항 전환', cruise: '순항', descent: '착륙 전환', landing: '착륙', gate_in: '지상 이동'};
// What a refusal is about, by its words.
const ABOUT = [['conditions', /탑승|승객|바람|풍속|기상|passenger|wind|weather/i], ['craft', /기체|비행체|설계|aircraft|design/i], ['to', /항로|버티포트|출발|도착|route|vertiport/i], ['control', /주기장|게이트|접속|gate/i]];
export const fieldOf = text => ABOUT.find(([, words]) => words.test(text ?? ''))?.[0] ?? null;

export class MissionPage {
  // service: {choices(signal): flight_choices.js, options(), aircraft(signal, options), preview(request), network(),
  //   scene: {choices, normalize, defaults}}.
  // startFree(task, choice) opens a flight room, startPlan(request, aircraft) the map with the flight; both reject with the
  // words of what was refused. busy(): whether a day of many aircraft runs.
  constructor({document, window, host, service, choice = null, language = 'ko', busy = () => false, startFree, startPlan, onReturn = () => {}}) {
    Object.assign(this, {document, window, host, service, language, busy, startFree, startPlan, onReturn});
    this.storage = window.localStorage; this.wanted = choice;
    const el = this.el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    this.view = viewSettingsOf(document, this.storage);
    this.rules = new MissionRules(); this.draft = readStored(this.storage, DRAFT_KEY, {}); this.aim = 'to'; this.sequence = 0; this.working = false;
    this.world = {crafts: [], places: [], reach: {}, taken: null, together: null};

    this.region = segmented(document, {items: REGIONS, value: 'seoul', label: '지역', onChange: id => this.lookAt(id)});
    this.region.root.classList.add('adt-seg--float');
    this.dayButton = button(document, {label: '다중 운용 진행 중', icon: 'back', press: () => this.onReturn()}); this.dayButton.classList.add('ms-day'); this.dayButton.hidden = true;
    this.card = this.makeCard();
    this.whole = button(document, {label: '전체 보기', icon: 'fit', iconOnly: true, press: () => this.map.fit()}); this.whole.classList.add('ms-whole'); this.whole.hidden = true;
    this.stage = el('div', {class: 'ms-stage'}, el('div', {class: 'ms-top'}, el('div', {class: 'ms-top__row'}, this.region.root, this.dayButton), this.card.root), this.whole);
    this.retry = button(document, {label: '다시 시도', icon: 'undo', press: () => void this.load()});
    this.lost = el('div', {class: 'ms-lost', role: 'alert'}, el('span', {text: '기체와 장소 불러오기 실패'}), this.retry); this.lost.hidden = true; this.stage.append(this.lost);
    this.root = el('section', {class: 'ms', 'aria-label': '임무 생성'}, el('link', {rel: 'stylesheet', href: STYLE}), this.stage);
  }
  start() {
    const {document, window, stage} = this;
    this.host.studioFrame?.scene?.();
    this.host.append(this.root);
    // One field has an outline at a time: the ring of the keyboard where keys are used, the end the map fills otherwise.
    this.hand = event => {this.root.dataset.hand = event.type === 'keydown' ? 'keys' : 'pointer';};
    for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, this.hand, true);
    this.map = new MissionMap({document, window, host: stage, label: '버티포트 지도', onPick: id => this.pick(id), onMoved: moved => {this.whole.hidden = !moved;}});
    this.composer = new MissionComposer({document, window, host: stage, weather: this.makeWeather(), onChange: change => this.change(change),
      onSwap: () => this.apply(this.rules.settle({...this.draft, from: this.draft.to, to: this.draft.from}, 'from')), onAim: end => this.aimAt(end),
      onInvite: button => void this.invite(button), onStart: () => void this.begin()});
    this.composer.aim(this.aim);
    this.host.studioFrame?.bar?.set({tools: [], menu: [{id: 'first', icon: 'undo', label: '처음 선택으로', press: () => this.first()}]});
    this.map.setArea('seoul');
    this.host.studioFrame?.loadProgress?.(.25);
    this.sizes = new window.ResizeObserver(() => this.inset());
    this.sizes.observe(this.stage); this.sizes.observe(this.composer.root); this.sizes.observe(this.card.root);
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
    this.window.clearInterval(this.timer);
    this.timer = this.window.setInterval(() => {if (Boolean(this.busy()) !== this.blocked) this.paintStart();}, WATCH_MS);
    this.loading = this.load();
  }
  deactivate() {
    this.active = false; this.request?.abort(); this.window.clearInterval(this.timer); this.window.clearInterval(this.crowdTimer); this.crowdTimer = null;
    this.window.clearTimeout(this.previewTimer); this.sequence++; closeMenu(false);
  }
  destroy() {
    this.deactivate(); this.unwatch?.(); this.unwatch = null; this.sizes.disconnect(); this.map.destroy(); this.look?.release?.();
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
    this.map.setPlaces(places);
    this.apply(next); if (opened) this.aimAt(this.rules.aim(this.draft)); this.take();
    void network.then(found => {if (found && !signal.aborted) this.map.setNetwork(found);});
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
    if (area && area !== this.map.area) this.showArea(area);
  }
  showArea(id) {this.world.area = id; this.region.set(id); this.map.setArea(id); this.paintMap(); this.paintCard();}
  // The numbers of a route stand beside it: they step back while the other region is looked at.
  paintCard() {
    const {from} = this.state ?? {}, on = String(Boolean(this.shownKey && from && (areaOf(from.longitude, from.latitude) ?? 'seoul') === this.map.area));
    if (this.card.root.dataset.on !== on) {this.card.root.dataset.on = on; this.inset();}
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
    this.composer.paint(this.state, this.world);
    this.paintMap(); this.paintStart(); this.watchCrowd(); this.forecast();
  }
  paintMap() {
    const {draft, rules, state} = this;
    if (!state) return;
    // The places the outlined end can go to stay clear, the others step back.
    this.map.paint({from: draft.from, to: draft.to, free: id => this.aim === 'to' ? rules.joined(draft.from, id) : !state.limits.from(id)});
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
    const {document, view, language} = this, {choices, normalize, defaults} = this.service.scene, chosen = (max = 15) => windOf(view.value.wind, {max, aam: !['vertical', 'runway'].includes(this.state?.craft?.group)});
    const wind = windRow({document, language, id: id => 'mission-wind-' + id, max: 15, change: wind => view.set({wind})});
    let box = null;
    return {
      words: ({calm}) => {
        const look = normalize({...defaults, ...view.value.look});
        return [look.style === 'classic' ? '' : lookWords(look, choices, language), calm ? windWords({speed: 0}, language) : windWords(chosen(this.state?.windMax), language)];
      },
      node: () => {
        this.look ??= sceneLookSetting({document, settings: view, choices, normalize, defaults, language});
        return box ??= this.el('div', {class: 'ms-weather mx-tools__scene'}, this.look.parts.environment, wind.row);
      },
      refresh: ({calm, max}) => wind.paint(calm ? {speed: 0, from: 270} : chosen(max), {held: calm, why: calm ? this.state.craft.name + ' 자동 비행은 무풍' : ''}),
    };
  }

  // --- the route and what it comes to -------------------------------------------------------------------------------
  planned() {
    const weather = this.state.calm ? undefined : windRecord(windOf(this.view.value.wind, {max: this.state.windMax}));
    return planRequest(this.state, weather);
  }
  forecast() {
    const {state, window} = this, body = state.way === 'plan' && state.from && state.to ? planRequest({...state, control: 'auto'}, undefined) : null, key = body && JSON.stringify(body);
    if (key === this.shownKey) return;
    this.shownKey = key; const turn = ++this.sequence;
    window.clearTimeout(this.previewTimer);
    this.paintCard();
    if (!body) {this.plan = null; this.map.setRoute(null); this.map.show(null); return;}
    this.card.wait(state);
    this.previewTimer = window.setTimeout(async () => {
      try {
        const [answer, table] = await Promise.all([this.service.preview(body), this.times()]);
        if (turn !== this.sequence) return;
        const plan = answer?.plan ?? answer, craft = plan.aircraft ?? {};
        this.plan = plan; this.flight = forecastOf(plan, {fromPad: !state.passengers, dynamics: state.craft.row?.dynamics, table, power: craft.power_kw, capacity_kwh: craft.battery_capacity_kwh});
        this.map.setRoute(wayOf(plan)); this.card.fill(this.flight); this.inset();
      } catch (error) {
        if (turn !== this.sequence) return;
        this.shownKey = null; this.plan = null; this.map.setRoute(null); this.paintCard();
        const text = error?.message || '항로 계산 실패'; this.composer.say(text, fieldOf(text));
      }
    }, PREVIEW_MS);
  }
  // The measured times are one small file, read when the first route is shown.
  times() {return this.timesRead ??= this.window.fetch(new URL('./flown_times.json', import.meta.url)).then(answer => answer.ok ? answer.json() : null).catch(() => null);}
  makeCard() {
    const {document, el} = this, svg = (tag, props, ...children) => buildSvg(document, tag, props, ...children), WIDTH = 300, HIGH = 64;
    const title = el('h2', {}), numbers = new Map(), box = el('div', {class: 'ms-numbers'});
    for (const [id, label] of [['distance', '거리'], ['time', '비행 시간'], ['energy', '소비 전력'], ['battery', '착륙 시 배터리']]) {
      const value = el('b', {}), unit = el('small', {}), node = el('div', {}, el('span', {text: label}), el('strong', {}, value, unit));
      box.append(node); numbers.set(id, {node, value, unit});
    }
    const area = svg('path', {class: 'ms-profile__area'}), line = svg('path', {class: 'ms-profile__line', fill: 'none'}), mark = svg('line', {class: 'ms-profile__mark', y1: 0, y2: HIGH}); mark.style.display = 'none';
    const graph = svg('svg', {class: 'ms-profile', viewBox: `0 0 ${WIDTH} ${HIGH}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': '고도 변화'}, area, line, mark);
    const names = el('div', {class: 'ms-stages'}), root = el('section', {class: 'ms-card', 'data-on': 'false', 'aria-label': '예상 비행'}, title, box, graph, names);
    let forecast = null;
    const put = (id, value, unit = '') => {const part = numbers.get(id); part.node.hidden = value === null; updateReadout(part.value, value ?? ''); updateReadout(part.unit, unit);};
    // The four words under the graph are what is under the hand while it is over it.
    const words = () => {
      const {stages, cruise_m, span} = forecast, shares = stages.reduce((list, {stage, duration}) => {
        const name = {takeoff: 'climb', landing: 'descent'}[stage] ?? stage, last = list.at(-1);
        if (last?.name === name) last.part += duration; else list.push({name, part: duration});
        return list;
      }, []);
      names.replaceChildren(...shares.map(({name, part}) => {const node = el('span', {text: PROFILE[name] + (name === 'cruise' && cruise_m ? ` ${Math.round(cruise_m)} m` : '')}); node.style.flexGrow = String(Math.max(.12, part / span)); return node;}));
    };
    const over = event => {
      if (!forecast || !this.plan) return;
      const place = graph.getBoundingClientRect(), share = Math.min(1, Math.max(0, (event.clientX - place.left) / place.width)), seconds = share * forecast.span, now = pointAt(this.plan, forecast, seconds);
      mark.style.display = ''; mark.setAttribute('x1', String(share * WIDTH)); mark.setAttribute('x2', String(share * WIDTH));
      names.replaceChildren(el('b', {text: PROFILE[now.stage]}), ...(forecast.duration_s === null ? [] : [el('b', {text: clock(seconds)})]), el('b', {text: Math.round(now.height) + ' m'}));
      this.map.show(now.point);
    };
    graph.addEventListener('pointermove', over); graph.addEventListener('pointerdown', over);
    graph.addEventListener('pointerleave', () => {mark.style.display = 'none'; if (forecast) words(); this.map.show(null);});
    return {root,
      wait: state => {updateReadout(title, `${state.from.name} → ${state.to.name}`); root.dataset.waiting = '';},
      fill: flight => {
        forecast = flight; delete root.dataset.waiting;
        put('distance', (flight.distance_m / 1000).toFixed(1), 'km'); put('time', flight.duration_s === null ? null : clock(flight.duration_s));
        put('energy', flight.energy_kwh === null ? null : flight.energy_kwh.toFixed(1), 'kWh'); put('battery', flight.battery_pct === null ? null : String(Math.round(flight.battery_pct)), '%');
        const heights = flight.height.map(point => point[1]), low = Math.min(...heights), top = Math.max(...heights);
        const points = flight.height.map(([t, h]) => `${(t / flight.span * WIDTH).toFixed(1)} ${(HIGH - 3 - (h - low) / Math.max(1, top - low) * (HIGH - 10)).toFixed(1)}`);
        line.setAttribute('d', 'M' + points.join('L')); area.setAttribute('d', `M0 ${HIGH}L${points.join('L')}L${WIDTH} ${HIGH}Z`);
        words();
      }};
  }
  inset() {
    const composer = this.composer.root, floats = this.window.getComputedStyle(composer).position === 'absolute', card = this.card.root, on = card.dataset.on === 'true';
    const phone = this.stage.clientWidth < 560;
    this.map.setInsets({left: on && !phone && floats ? card.offsetWidth + 60 : 48, right: 64 + edgeRight(this.window), top: phone ? (on ? 132 : 66) : 70, bottom: floats ? composer.offsetHeight + 46 : 34});
  }

  // --- 비행 시작 ----------------------------------------------------------------------------------------------------
  async begin() {
    if (this.working || !this.ready) return;
    const {state, choices} = this, {craft, way} = state;
    if (state.missing) return this.composer.open(state.missing.field);
    if (way === 'plan' && this.busy()) return this.paintStart();
    this.composer.close(); this.composer.say(''); this.working = true; this.paintStart();
    try {
      if (way === 'plan') await this.startPlan(this.planned(), {key: craft.plan, plan: craft.plan, name: craft.name, preview: craft.preview});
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
