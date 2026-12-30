// The day of many aircraft as it is asked for: which vertiports, when, how much demand, what stands on the decks, and the
// timetable that was made of it. It draws nothing (day_setup.js and day_timetable.js do) and it works nothing out itself:
// the figures come from demand_setup.js, the timetable and the day from the server.
import {installDemandPreferences} from './demand_preferences.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {allPairs, buildRequest, defaultState, fleetRows, fleetTotals, initialStateDocument, livePairs, outsideRange,
  resolveSeed, routeDistances, togglePair} from '../../../../../platform/web/demand_setup.js';

const KEPT_REVIEW = 'aerodt.uam.schedule_review_id', KEPT_KEY = 'aerodt.uam.schedule_made_from';
const count = value => Number(value ?? 0).toLocaleString('ko-KR');
// The region a day begins with when nothing was chosen yet.
const FIRST_REGION = '수도권';

// The browser saves the file itself; nothing is sent anywhere. False when the page cannot make one.
export function saveFile(document, name, text) {
  try {
    const url = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove();
    globalThis.setTimeout?.(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {return false;}
}
// The schedule a run id belongs to: the id is the schedule's own hash and six hex digits for the run.
const scheduleOf = id => String(id ?? '').replace(/-[0-9a-f]{6}$/, '');
const sameSchedule = (a, b) => Boolean(a && b) && scheduleOf(a) === scheduleOf(b) && scheduleOf(a) !== String(a);

// The number of the draw stays until another is asked for: the same settings make the same day.
const randomSeed = () => 1 + Math.floor(Math.random() * 999999);

export class DayPlan {
  // onChange(what): the page paints itself again. 'setup' the settings, 'timetable' a timetable or its age, 'status' a word
  // or the work on its way.
  constructor({api = {}, plans = null, document = globalThis.document, storage, now = () => new Date(), download = null,
    notify = () => {}, onChange = () => {}, onPlanLoaded = () => {}, onControlPanel = () => {}, onManualRequest = () => {},
    onFocus = () => {}, controlOpen = () => false, applyBlocked = () => '', withFlightView = enter => enter()} = {}) {
    Object.assign(this, {api, plans, document, now, notify, onChange, onPlanLoaded, onControlPanel, onManualRequest, onFocus,
      controlOpen, applyBlocked, withFlightView});
    this.download = download ?? ((name, text) => saveFile(document, name, text));
    installDemandPreferences(this, this.defaults(), storage);
    try {
      this.reviewStorage = storage ?? globalThis.localStorage;
      this.reviewId = this.reviewStorage?.getItem(KEPT_REVIEW) || null;
    } catch {this.reviewId = null;}
    let made = null; try {made = this.reviewId && this.reviewStorage?.getItem(KEPT_KEY) || null;} catch {/* Unknown: taken as fitting. */}
    if (this.state.seed?.mode !== 'fixed') this.state = {...this.state, seed: {mode: 'fixed', value: randomSeed()}};
    this.past = []; this.records = []; this.listState = 'none'; this.error = ''; this.ready = Promise.resolve();
    this.plan = null; this.review = null; this.madeFrom = made; this.revision = 0;
  }
  defaults() {
    const settings = defaultState({capacity: true}), {mode, capacity_pct, objective} = settings.demand;
    return {...settings, demand: {mode, capacity_pct, objective}, seed: {mode: 'fixed', value: randomSeed()}};
  }
  changed(what = 'setup') {this.onChange(what);}
  put(patch, what = 'setup') {this.past.push(this.state); if (this.past.length > 60) this.past.shift(); this.state = {...this.state, ...patch}; this.error = ''; this.changed(what);}

  // The last change of the settings is taken back.
  get canUndo() {return this.past.length > 0;}
  undo() {const last = this.past.pop(); if (!last) return false; this.state = last; this.error = ''; this.changed(); return true;}

  // ---- what can be chosen ---------------------------------------------------
  known(id) {return this.records.find(record => record.id === id) ?? null;}
  scopeRecords() {return this.state.scope.map(id => this.known(id)).filter(Boolean);}
  setCatalog(answer, distances) {
    const records = Array.isArray(answer) ? answer : answer?.vertiports ?? [];
    this.records = records.filter(record => record?.layout);
    const live = new Set(this.records.map(record => record.id));
    // A busy server can answer with a list that lacks decks for a moment. What was chosen comes back with its deck.
    const chosen = [...new Set([...this.state.scope, ...(this.missingScope ?? [])])];
    this.missingScope = chosen.filter(id => !live.has(id));
    let scope = chosen.filter(id => live.has(id));
    // Nothing chosen yet: the first region, so that a day can be made at once.
    if (!chosen.length && !this.emptied) scope = this.regions().find(region => region.name === FIRST_REGION)?.ids ?? this.regions()[0]?.ids ?? [];
    this.state = {...this.state, distances, scope};
    this.listState = 'ready';
  }
  // Read once, and again when the vertiports or the routes of the server have changed.
  load() {
    const catalog = this.api.catalog?.() ?? null;
    if (this.listState === 'ready' && catalog?.revision === this.catalogRevision) return this.ready;
    if (this.listState === 'loading') return this.ready;
    const revision = ++this.revision;
    this.catalogRevision = catalog?.revision;
    this.listState = 'loading';
    if (catalog) this.setCatalog(catalog, routeDistances(catalog.network));
    this.ready = this.read(revision, Boolean(catalog)).catch(() => {
      if (revision !== this.revision) return;
      this.listState = 'error'; this.changed();
    });
    this.changed();
    return this.ready;
  }
  async read(revision, given) {
    if (!given) {
      const [answer, network] = await Promise.all([this.api.list(), Promise.resolve(this.api.network?.()).catch(() => null)]);
      if (revision !== this.revision) return;
      this.setCatalog(answer, routeDistances(network));
      this.changed();
    }
    await Promise.all([this.readDefaults(revision), this.readPlan(revision)]);
    if (revision === this.revision) {this.complete = true; this.changed();}
  }
  reload() {this.listState = 'none'; return this.load();}
  // The hours of the day, the shares of the decks and the rules of the timetable, as the server has them.
  async readDefaults(revision = this.revision) {
    if (typeof this.api.demandDefaults !== 'function') return null;
    try {
      const answer = await this.api.demandDefaults();
      if (revision !== this.revision) return null;
      const defaults = {};
      for (const row of answer?.vertiports ?? []) defaults[row.vertiport] = {departure: row.departure, arrival: row.arrival, known: row.known !== false, source: row.source ?? ''};
      this.planningDefaults = answer?.schedule_planning ? structuredClone(answer.schedule_planning) : null;
      this.state = {...this.state, weight_defaults: defaults, hourly_departure_pct: answer?.profile?.hourly_departure_pct ?? [],
        od_redistribution_rate: answer?.profile?.od_redistribution_rate ?? 0.85,
        schedule_planning: this.state.schedule_planning ?? structuredClone(this.planningDefaults)};
      return defaults;
    } catch {return null;}
  }
  // A day that was put on the decks before this page was opened is still there.
  async readPlan(revision = this.revision) {
    if (typeof this.plans?.describe !== 'function') return null;
    try {
      const answer = await this.plans.describe();
      if (revision !== this.revision) return null;
      this.plan = answer?.loaded ? answer : null;
      if (this.plan) await this.onPlanLoaded(this.plan);
      return this.plan;
    } catch {return null;}
  }
  get catalogMoved() {return this.listState === 'ready' && this.catalogRevision !== this.api.catalog?.()?.revision;}

  // ---- vertiports -----------------------------------------------------------
  // The regions the decks are filed under; what is not filed yet comes last.
  regions() {
    const groups = new Map();
    for (const record of this.records) {
      const name = String(record.group ?? '').trim() || '미분류';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(record.id);
    }
    return [...groups].map(([name, ids]) => ({name, ids}))
      .sort((a, b) => (a.name === '미분류') - (b.name === '미분류') || a.name.localeCompare(b.name, 'ko'));
  }
  // The region the choice is, or null when it is one's own.
  get region() {
    const scope = new Set(this.state.scope);
    return this.regions().find(({ids}) => ids.length === scope.size && ids.every(id => scope.has(id)))?.name ?? null;
  }
  setScope(ids) {
    this.emptied = !ids.length;
    if (!ids.length) this.missingScope = [];
    this.put({scope: [...new Set(ids)].filter(id => this.known(id))});
  }
  toggle(id) {
    if (!this.known(id)) return;
    const scope = new Set(this.state.scope);
    if (!scope.delete(id)) scope.add(id);
    this.setScope([...scope]);
  }
  setRegion(name) {this.setScope(this.regions().find(region => region.name === name)?.ids ?? []);}

  // ---- connections ----------------------------------------------------------
  pairs() {return allPairs(this.state.scope, this.state);}
  // Chosen vertiports no route of the network leads to, or whose connections were all cut.
  get loose() {
    const {scope, distances} = this.state;
    if (scope.length < 2 || !distances) return [];
    const joined = new Set(this.pairs().filter(pair => pair.kept && distances.has(pair.key)).flatMap(pair => [pair.from, pair.to]));
    return scope.filter(id => !joined.has(id));
  }
  cutPair(key) {if (!outsideRange(key, this.state)) this.put(togglePair(this.state, key));}
  joinAll() {this.put({broken: [], excluded: [], range: null});}
  setRange(patch) {
    const range = {min: this.state.range?.min ?? '', max: this.state.range?.max ?? '', ...patch};
    this.put({range: range.min === '' && range.max === '' ? null : range});
  }

  // ---- hours, demand, aircraft, rules ---------------------------------------
  setHours(patch) {this.put({operating: {...this.state.operating, ...patch}});}
  setDemand(percent) {this.put({demand: {...this.state.demand, capacity_pct: Math.max(1, Math.min(100, Math.round(percent)))}});}
  fleet() {return fleetRows(this.scopeRecords(), this.state.fleet);}
  fleetTotals() {return fleetTotals(this.fleet());}
  newSeed() {this.setSeed(randomSeed());}
  setFleet(patch) {this.put({fleet: {...this.state.fleet, overrides: {}, ...patch}});}
  setSeed(value) {this.put({seed: {mode: value === null ? 'random' : 'fixed', value: value ?? this.state.seed.value}});}
  setPlanning(key, value, phase = false) {
    const now = this.state.schedule_planning;
    this.put({schedule_planning: phase ? {...now, phase_floor_s: {...now.phase_floor_s, [key]: value}} : {...now, [key]: value}});
  }
  resetPlanning() {this.put({schedule_planning: structuredClone(this.planningDefaults)});}
  // One aircraft of the day flown by hand: asked for with the day, given by the running day.
  manualRequest() {
    const asked = this.state.manual ?? {};
    return {want: Boolean(asked.want), seats: asked.seats || null, vertiport: asked.vertiport || null};
  }
  setManual(patch) {
    this.state = {...this.state, manual: {...this.manualRequest(), ...patch}};
    this.onManualRequest(this.manualRequest()); this.changed();
  }
  manualOver() {if (this.manualRequest().want) {this.state = {...this.state, manual: {...this.manualRequest(), want: false}}; this.changed();}}

  // ---- the timetable ---------------------------------------------------------
  // What a timetable is made of, as one text: two settings with the same text make the same day. The number of the draw
  // is left out while it is drawn anew each time.
  get key() {
    const {request} = buildRequest(this.state, this.records);
    if (!request) return null;
    const {manual, seed, ...rest} = request;
    return JSON.stringify([rest, seed, this.speeds ?? null]);
  }
  // Why no timetable can be made of the settings, or nothing.
  get problem() {
    if (this.listState === 'loading') return '버티포트 목록 불러오는 중';
    if (this.listState === 'error') return '버티포트 목록 수신 실패';
    if (this.state.seed.mode === 'fixed' && resolveSeed(this.state.seed) === null) return '난수 번호는 1 이상의 정수';
    const wrong = buildRequest(this.state, this.records).errors?.[0];
    return wrong ?? (this.loose.length && this.loose.length === this.state.scope.length ? '선택한 버티포트 사이 항로 없음' : '');
  }
  get changedSince() {
    const now = this.api.catalog?.()?.revision;
    // After a reload the settings come in one by one: no word before they are complete.
    if (!this.complete || this.speeds === undefined && this.madeFrom !== null && JSON.parse(this.madeFrom)[2] !== null) return false;
    return Boolean(this.review && this.madeFrom !== null && this.key !== null && (this.madeFrom !== this.key || this.madeOn && now && this.madeOn !== now));
  }
  // Older than its settings, or flown already: it is made again before the next start.
  get stale() {return this.changedSince || Boolean(this.review && this.flown);}
  setSpeeds(values) {const text = JSON.stringify(values ?? null); if (text !== this.speeds) {if (this.speeds === undefined && this.madeFrom !== null) {const own = JSON.parse(this.madeFrom); if (own[2] === null) {own[2] = text; this.keepKey(JSON.stringify(own));}} this.speeds = text; this.changed();}}
  // What the timetable was made of outlives a reload: settings changed since then still make it stale.
  keepKey(key) {this.madeFrom = key; try {if (key === null) this.reviewStorage?.removeItem(KEPT_KEY); else this.reviewStorage?.setItem(KEPT_KEY, key);} catch {/* Only this page knows. */}}
  // Repeated presses belong to the same request until its timetable has come.
  generate() {
    this.making ??= this.generateOnce().finally(() => {this.making = null; this.changed('status');});
    this.changed('status');
    return this.making;
  }
  async generateOnce() {
    if (this.catalogMoved) await this.reload();
    const problem = this.problem;
    if (problem) {this.say(problem); return null;}
    this.say('');
    const setup = initialStateDocument(this.state, this.records, {generatedAt: this.now().toISOString()}), {request} = setup, key = this.key, asked = Date.now();
    if (!request) {this.say(setup.incomplete?.[0] ?? '운항 설정 확인 필요'); return null;}
    try {
      const answer = await this.api.generate(request);
      if (!answer?.review_id) throw new Error('시간표 생성 실패');
      if (Number.isSafeInteger(answer.summary?.seed)) setup.request = {...request, seed: {mode: 'fixed', value: answer.summary.seed}};
      this.reviewSetup = setup; this.reviewId = answer.review_id; this.keepKey(key); this.flown = false; this.madeOn = this.api.catalog?.()?.revision;
      try {this.reviewStorage?.setItem(KEPT_REVIEW, this.reviewId);} catch {}
      const review = await this.readReview();
      if (review) soundCue('ntf.done', {elapsedMs: Date.now() - asked}, this.document);
      return review;
    } catch (error) {
      this.say(error?.message ?? '시간표 생성 실패');
      soundCue('ntf.error', {}, this.document);
      return null;
    }
  }
  // The timetable made last, also after the page was loaded again.
  async readReview() {
    const id = this.reviewId;
    if (!id || typeof this.api.review !== 'function') return null;
    try {
      const review = await this.api.review(id);
      if (id !== this.reviewId) return null;
      this.review = review; this.changed('timetable');
      return review;
    } catch (error) {
      if (id !== this.reviewId) return null;
      if (error?.status === 404) this.dropReview();
      else this.say(error?.message ?? '시간표 수신 실패');
      return null;
    }
  }
  dropReview() {
    this.review = null; this.reviewId = null; this.keepKey(null); this.reviewSetup = null;
    try {this.reviewStorage?.removeItem(KEPT_REVIEW);} catch {}
    this.changed('timetable');
  }
  get applied() {return Boolean(this.review?.applied && this.plan?.scenario_id && (this.plan.scenario_id === this.review.applied.scenario_id || sameSchedule(this.plan.scenario_id, this.review.applied.scenario_id)));}
  // The timetable in sight goes on the decks and the controls of the day are taken. Answers its status, or null.
  start() {
    this.starting ??= this.withFlightView(() => this.startOnce()).catch(error => {this.say(error?.message ?? '운항 시작 실패'); return null;})
      .finally(() => {this.starting = null; this.changed('status');});
    this.changed('status');
    return this.starting;
  }
  async startOnce() {
    this.say('');
    const id = this.reviewId, blocked = this.applyBlocked();
    if (blocked) throw new Error(blocked);
    if (!this.applied) {
      const current = await this.plans?.status?.();
      if (this.controlOpen() || current?.control_open || ['playing', 'paused'].includes(current?.state)) throw new Error('다른 운항 진행 중, 운항 종료 뒤 시작 가능');
      let plan;
      try {plan = await this.api.applyReview(id);}
      catch (error) {
        // A lost reply can follow a completed publish. Read before trying again.
        const saved = await this.api.review(id).catch(() => null);
        if (!saved?.applied) throw error;
        plan = saved.applied;
      }
      if (!plan?.scenario_id) throw new Error('시간표 적용 실패');
      if (this.review && this.reviewId === id) this.review = {...this.review, applied: plan};
      await this.adoptPlan(plan);
    }
    return this.enterControl();
  }
  async adoptPlan(description) {
    if (!description) return null;
    this.plan = description; this.changed('timetable');
    await this.onPlanLoaded(description, this.manualRequest());
    return description;
  }
  // The day was put away: what is said of it is no longer true.
  forgetPlan() {if (!this.plan) return false; this.plan = null; this.changed('timetable'); return true;}
  async enterControl() {
    if (!this.plan) return null;
    if (this.plan.scenario_id && typeof this.plans?.status === 'function') {
      const current = await this.plans.status();
      // A day that was stopped and set out again is the same schedule under a new run id: still the plan that was applied.
      if (current.scenario_id !== this.plan.scenario_id && sameSchedule(current.scenario_id, this.plan.scenario_id)) this.plan = {...this.plan, scenario_id: current.scenario_id};
      if (current.scenario_id !== this.plan.scenario_id) {this.plan = null; throw new Error('다른 시간표가 적용됨, 시간표 다시 생성 필요');}
    }
    const status = await this.onControlPanel(this.plan, this.manualRequest());
    if (!status) return null;
    // The first look is at a deck with aircraft on it.
    const occupied = new Set((this.plan.initial_state?.placements ?? []).map(item => item.vertiport_id));
    const preferred = this.manualRequest().vertiport ?? this.plan.schedule?.busiest_origin;
    const record = this.records.find(item => item.id === preferred && occupied.has(item.id)) ?? this.records.find(item => occupied.has(item.id));
    if (record) this.onFocus(record, {opening: true});
    return status;
  }

  // ---- the rest ---------------------------------------------------------------
  say(text) {this.error = text; this.changed('status');}
  get untouched() {
    const own = this.defaults(), {demand, operating, fleet, broken, excluded, range} = this.state;
    return JSON.stringify([demand, operating.start, operating.end, fleet, broken, excluded, range ?? null, this.state.schedule_planning ?? null])
      === JSON.stringify([own.demand, own.operating.start, own.operating.end, own.fleet, own.broken, own.excluded, null, this.planningDefaults ?? null]);
  }
  reset() {
    const {weight_defaults, hourly_departure_pct, od_redistribution_rate, distances} = this.state;
    this.missingScope = []; this.emptied = false;
    const region = this.regions().find(one => one.name === FIRST_REGION) ?? this.regions()[0];
    this.put({...this.defaults(), weight_defaults, hourly_departure_pct, od_redistribution_rate, distances, scope: region?.ids ?? [],
      range: null, manual: undefined, schedule_planning: structuredClone(this.planningDefaults ?? null)});
  }
  save(setup = null) {
    const file = setup ?? initialStateDocument(this.state, this.records, {generatedAt: this.now().toISOString()});
    const stamp = new Date(Date.parse(file.generated_at) + 9 * 3600000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_'); // KST
    const saved = this.download(`aerodt_multi_setup_${stamp}.json`, JSON.stringify(file, null, 2)) !== false;
    this.notify(saved ? 'ok' : 'error', saved ? '운항 설정 저장 완료' : '파일 저장 실패');
    return file;
  }
  // The settings of a file that was saved here.
  read_file(text) {
    const file = JSON.parse(text), asked = file?.request ?? file;
    const scope = (asked?.vertiports ?? []).filter(id => this.known(id));
    if (scope.length < 2) throw new Error('운항 설정 파일이 아님');
    const live = new Set((asked.pairs ?? []).map(({from, to}) => [from, to].sort().join('|')));
    const next = {...this.defaults(), scope, broken: allPairs(scope).map(pair => pair.key).filter(key => live.size && !live.has(key)),
      excluded: [], range: null, schedule_planning: asked.planning ?? structuredClone(this.planningDefaults ?? null)};
    if (Number.isInteger(asked.demand?.capacity_pct)) next.demand = {...next.demand, capacity_pct: asked.demand.capacity_pct};
    if (asked.operating?.start && asked.operating?.end) next.operating = {start: asked.operating.start, end: asked.operating.end};
    const seed = asked.seed?.value ?? asked.seed;
    if (Number.isSafeInteger(seed) && seed > 0) next.seed = {mode: 'fixed', value: seed};
    const rows = (file.fleet ?? []).filter(row => row?.id && row.mix);
    if (rows.length) next.fleet = {...next.fleet, overrides: Object.fromEntries(rows.map(row => [row.id, row.mix]))};
    this.put(next);
  }
  get livePairs() {return livePairs(this.state.scope, this.state).length;}
  get text() {return `${count(this.state.scope.length)}곳`;}
}
