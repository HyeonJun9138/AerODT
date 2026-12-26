// The controller a model configuration flies with: the package's own, or one tuned to a configuration and kept on
// this computer (controller_tuning.py). Choosing, tuning, bringing in and taking out a controller all happen
// here, in the model configuration's 제어기 section.
import {request, duration, number} from './ui_kit.js';

const WORDS = {attitude_radps: '자세 응답', yaw_radps: '요 응답', damping: '감쇠', velocity_gain: '속도 이득', vertical_gain: '수직 이득',
  altitude_hold_gain_per_s: '고도 유지', position_hold_gain_per_s: '위치 유지', tilt_rate_deg_s: '틸트 속도'};
const UNITS = {attitude_radps: 'rad/s', yaw_radps: 'rad/s', altitude_hold_gain_per_s: '1/s', position_hold_gain_per_s: '1/s', tilt_rate_deg_s: '°/s'};
const HINTS = {attitude_radps: '롤과 피치 자세 루프의 고유진동수', yaw_radps: '요 자세 루프의 고유진동수', damping: '자세 루프 감쇠비',
  velocity_gain: '수평 속도 오차에서 가속도 지령으로 가는 이득', vertical_gain: '수직속도 오차에서 수직 가속도 지령으로 가는 이득',
  altitude_hold_gain_per_s: '설정한 고도로 돌아가는 세기', position_hold_gain_per_s: '조종을 멈췄을 때 제자리로 돌아가는 세기'};

// The tuning under way, one at a time at the server. 설계 makes this panel anew for every aircraft that is opened there.
const RUNNING = 'aerodt.vehicletwin.kp2.tuning.v1';
// The two turns of the rotors are called as in the test flights (test_results.js).
const SEGMENTS = {transition: ['순항 전환', 'Transition to cruise'], reconversion: ['착륙 전환', 'Transition to landing']};
const namedSegments = options => options?.segments ? {...options, segments: options.segments.map(item =>
  SEGMENTS[item.id] ? {...item, name: SEGMENTS[item.id][0], name_en: SEGMENTS[item.id][1]} : item)} : options;

export class ControllerPanel {
  constructor({kit, window, studio}) {
    Object.assign(this, {kit, window, studio});
    this.list = []; this.options = null; this.loadedFor = null;
  }

  get job() {
    try {return this.window.sessionStorage.getItem(RUNNING);} catch {return this.watched ?? null;}
  }
  set job(id) {
    this.watched = id;
    try {
      if (id) this.window.sessionStorage.setItem(RUNNING, id);
      else this.window.sessionStorage.removeItem(RUNNING);
    } catch { /* no storage: known to this panel */ }
  }

  section() {
    return {id: 'controller', icon: 'sliders', label: '제어기',
      badge: () => this.studio.controllerFor() ? '튜닝' : 0, render: panel => this.render(panel)};
  }

  chosen() {
    const id = this.studio.controllerFor();
    return this.list.find(item => item.id === id) ?? null;
  }

  // The stored controllers of this aircraft, each marked when it was tuned to the configuration as it stands now.
  async load() {
    const models = this.studio.models, model = models.model;
    const requestId = this.requestId = (this.requestId ?? 0) + 1;
    const signal = models.abort.signal;
    const stale = () => signal.aborted || requestId !== this.requestId || model !== models.model;
    let revision = '';
    try {revision = (await models.preview(models.setup)).revision;} catch { /* an unfinished edit: listed without the mark */ }
    if (stale()) return;
    const data = await request(this.window, `/controllers?model=${encodeURIComponent(model)}&revision=${encodeURIComponent(revision)}`, {signal});
    if (stale()) return;
    this.list = data.controllers; this.options = namedSegments(data.options); this.loadedFor = model; this.revision = revision;
    if (this.studio.controllerFor() && !this.chosen()) this.studio.useController(model, null);
    return this.list;
  }

  render(panel) {
    this.panel = panel;
    this.body = this.kit.el('div', 'fs-ctl');
    panel.append(this.body);
    if (this.loadedFor !== this.studio.model) {this.list = []; this.options = null; this.tuningCard = null;}
    this.paint();
    const body = this.body;
    const visible = () => this.body === body && this.studio.models.section === 'controller' && this.studio.active;
    void this.load().then(list => {if (list && visible()) this.refresh();})
      .catch(error => {if (visible()) this.studio.models.note(error.message, true);});
  }

  refresh() {
    this.paint();
    this.studio.models.paintBadge('controller');
  }

  paint() {
    const kit = this.kit, studio = this.studio;
    if (!this.body) return;
    const chosen = this.chosen();
    const options = [{id: '', name: '기본 제어기'}, ...this.list.map(item => ({id: item.id, name: item.name + (item.matches ? ', 이 구성 튜닝' : ', 다른 구성')}))];
    const select = kit.select(options, chosen?.id ?? '', value => {
      studio.useController(studio.model, value || null);
      this.refresh();
      this.body.querySelector('select')?.focus({preventScroll:true});
    }, {label: '사용 제어기'});
    const selectField = kit.field('사용 제어기', select);
    selectField.className += ' vdt-label';
    const row = kit.el('div', 'vdt-controls fs-ctl__actions');
    row.append(this.importButton());
    if (chosen) {
      row.append(kit.button('내려받기', () => kit.download(`/api/v1/uam/vehicle-twin/vdt/controllers/${chosen.id}?download=true`, chosen.id + '.json'), {icon: 'download', title: '제어기 내려받기'}),
        kit.button('이름 변경', event => this.renameDialog(chosen, event.currentTarget)),
        kit.button('삭제', () => this.remove(chosen), {icon: 'trash', title: '제어기 삭제'}));
    }
    const use = kit.el('section', 'fs-ctl__use');
    use.append(selectField, row);
    if (chosen?.score) {
      const facts = kit.el('dl', 'vdt-facts');
      const fact = (term, value) => {const pair = kit.el('div'); pair.append(kit.el('dt', null, term), kit.el('dd', null, value)); facts.append(pair);};
      fact('추종 오차 개선', chosen.score.untuned_flies === false ? '기본 제어기 비행 불가, 튜닝 후 완주' : number(chosen.score.improvement_pct, 1) + ' %');
      if (chosen.conditions) {
        const named = (table, ids) => ids.map(id => table.find(item => item.id === id)?.name ?? id).join(', ');
        fact('튜닝 구간', named(this.options?.segments ?? [], chosen.conditions.segments ?? []));
        fact('바람 조건', named(this.options?.winds ?? [], chosen.conditions.winds ?? []));
      }
      fact('튜닝 구성', chosen.aero_name + (chosen.matches ? '' : ' (지금 구성과 다름)'));
      use.append(facts);
    }
    const side = kit.el('div', 'fs-ctl__side');
    side.append(use, this.tuning());
    this.body.replaceChildren(this.gains(chosen), side);
  }

  // What a tuning changes: the value flown with, drawn against the package's own (the mark in the middle of its line).
  gains(chosen) {
    const kit = this.kit, table = kit.el('table', 'fs-gains'), head = kit.el('thead'), names = kit.el('tr'), body = kit.el('tbody');
    for (const word of ['이득', '', '현재값', '기본값', '비율']) names.append(kit.el('th', null, word));
    head.append(names); table.append(head, body);
    for (const [key, base] of Object.entries(this.defaults())) {
      const value = chosen ? chosen.preset.gains?.[key] ?? chosen.preset.limits?.[key] ?? base : base, ratio = value / base;
      const row = kit.el('tr'), name = kit.el('th', null, WORDS[key] ?? key), bar = kit.el('span', 'fs-ratio'), fill = kit.el('i');
      name.setAttribute('scope', 'row');
      if (HINTS[key]) name.append(kit.hint(HINTS[key]));
      row.dataset.changed = String(Math.abs(ratio - 1) > 5e-4);
      fill.style.width = Math.max(0, Math.min(100, 50 * ratio)) + '%'; bar.append(fill);
      const cell = node => {const td = kit.el('td'); td.append(node); return td;};
      const now = kit.el('td', 'fs-gain__value', number(value, 3)); now.append(kit.el('small', null, UNITS[key] ? ' ' + UNITS[key] : ''));
      row.append(name, cell(bar), now, kit.el('td', null, number(base, 3)), kit.el('td', null, Math.round(ratio * 100) + ' %'));
      body.append(row);
    }
    return table;
  }

  // The package's own values of what a tuning changes, read from the aircraft's catalogue entry.
  defaults() {
    const base = this.studio.catalog?.models.find(item => item.id === this.studio.model)?.controller;
    return base ? {...base.gains, ...base.limits} : {};
  }

  importButton() {
    const kit = this.kit;
    const input = kit.el('input'); input.type = 'file'; input.accept = '.json,application/json'; input.hidden = true;
    input.setAttribute('aria-label', '제어기 가져오기');
    input.onchange = async () => {
      const file = input.files[0]; input.value = ''; if (!file) return;
      try {
        const record = await request(this.window, '/controllers/import', {method: 'POST', body: JSON.parse(await file.text())});
        if (record.model !== this.studio.model) {this.studio.models.note(`${record.name}: 다른 기체의 제어기로 저장됨`); return;}
        this.studio.useController(this.studio.model, record.id);
        if (await this.load()) {this.refresh(); this.studio.models.note(record.name + ' 가져옴');}
      } catch (error) {this.studio.models.note(error instanceof SyntaxError ? 'JSON 형식 오류' : error.message, true);}
    };
    const box = kit.el('span', 'vdt-file');
    box.append(input, kit.button('가져오기', () => input.click(), {icon: 'upload', title: '제어기 가져오기 (JSON)'}));
    return box;
  }

  async remove(item) {
    const model = this.studio.model;
    try {
      await request(this.window, `/controllers/${item.id}`, {method: 'DELETE'});
      if (this.studio.controllerFor(model) === item.id) this.studio.useController(model, null);
      if (this.studio.active && model === this.studio.model && await this.load()) {
        this.refresh();
        this.studio.models.note(item.name + ' 삭제됨');
      }
    } catch (error) {this.studio.models.note(error.message, true);}
  }

  // The page's own small window: at its side for the tuning, under the pressed button for a question.
  dialog(title, anchor) {
    this.dialogNode?.close();
    const node = this.dialogNode = this.kit.sheet(this.studio.root, title, {anchor, className: anchor ? 'fs-sheet--ask' : '',
      onClose: () => {if (this.dialogNode === node) this.dialogNode = null;}});
    return node;
  }

  renameDialog(item, anchor) {
    const kit = this.kit, node = this.dialog('제어기 이름', anchor), form = kit.el('form');
    const input = kit.el('input', 'adt-input'); input.required = true; input.maxLength = 80; input.value = item.name;
    input.setAttribute('aria-label', '제어기 이름');
    const actions = kit.el('div', 'vdt-controls');
    const ok = kit.button('저장', null, {icon: 'save', kind: 'primary'}); ok.type = 'submit';
    actions.append(kit.button('취소', () => node.close()), ok);
    form.append(input, actions);
    form.onsubmit = async event => {
      event.preventDefault();
      try {await request(this.window, `/controllers/${item.id}`, {method: 'PATCH', body: {name: input.value}}); node.close(); if (await this.load()) this.refresh();}
      catch (error) {this.studio.models.note(error.message, true);}
    };
    node.body.append(form); node.place(); input.focus?.(); input.select();
  }

  // The tuning stands beside the gains: what is tuned and in which air, then how far it is, then what it found. The same
  // card stays while the list beside it is drawn anew.
  tuning() {
    if (this.tuningCard) return this.tuningCard;
    const kit = this.kit, card = kit.el('section', 'fs-ctl__tuning');
    card.append(kit.el('h3', null, '자동 튜닝'));
    const body = kit.el('div', 'fs-tune');
    if (!this.options) {card.append(kit.el('p', 'adt-empty', this.loadedFor ? '튜닝 설정 없음' : '불러오는 중')); return card;}
    card.append(body); card.body = body;
    this.tuningCard = card;
    if (this.job) this.watch(); else this.tuneForm();
    return card;
  }

  tuneForm() {
    const kit = this.kit, options = this.options, body = this.tuningCard.body;
    const state = this.choice ??= {segments: [...options.default.segments], winds: [...options.default.winds], effort: options.default.effort};
    const name = kit.el('input', 'adt-input'); name.maxLength = 80;
    name.placeholder = `${this.studio.modelName || this.studio.models.db.name} 튜닝`;
    const flights = kit.el('p', 'fs-dialog__meta');
    const efforts = {quick: [3, 8], standard: [5, 12], thorough: [8, 16]};
    const paint = () => {
      const [generations, candidates] = efforts[state.effort];
      flights.textContent = `평가 비행 ${(1 + generations * candidates) * state.winds.length + 2}회`;
    };
    const start = kit.button('튜닝 시작', () => this.tune({...state, name: name.value.trim()}), {icon: 'play', kind: 'primary', small: false});
    body.replaceChildren(kit.field('제어기 이름', name),
      kit.field('비행 구간', kit.chips(options.segments, state.segments, values => {state.segments = values;}, '비행 구간'), '추종 성능을 평가할 비행 구간'),
      kit.field('바람 조건', kit.chips(options.winds, state.winds, values => {state.winds = values; paint();}, '바람 조건'), '고른 바람 모두에서 평가'),
      kit.field('탐색 수준', kit.seg(options.efforts, state.effort, value => {state.effort = value; paint();}, '탐색 수준'), '후보 수와 세대 수'),
      flights, start);
    paint();
  }

  async tune(choice) {
    const kit = this.kit, studio = this.studio, models = studio.models, body = this.tuningCard?.body;
    const {signal} = models.abort;
    if (!body || this.job || body.inert) return;
    body.inert = true;
    let job;
    try {
      job = await request(this.window, '/controllers/tune', {method: 'POST', body: {model: studio.model, setup: models.setup, ...choice}});
    } catch (error) {if (!signal.aborted) models.note(error.message, true); return;}
    finally {body.inert = false;}
    this.job = job.id;
    if (this.tuningCard) this.watch();
  }

  // The tuning under way on its card. It goes on at the server when the page is left, and is found again on the way back.
  watch() {
    const kit = this.kit, studio = this.studio, models = studio.models, body = this.tuningCard.body, id = this.job;
    const {signal} = models.abort;
    const label = kit.el('p', 'fs-tune__label', '제어기 튜닝 중'), stage = kit.el('p', 'fs-tune__stage');
    const meter = kit.el('div', 'fs-meter'), fill = kit.el('i'); meter.append(fill); meter.setAttribute('role', 'progressbar');
    const eta = kit.el('p', 'fs-run__eta'), best = kit.el('p', 'fs-tune__best');
    const stop = kit.button('중단', async () => {try {await request(this.window, `/controllers/tune/${id}/stop`, {method: 'POST'});} catch { /* it ends on its own */ }}, {icon: 'stop'});
    body.replaceChildren(label, stage, meter, eta, best, stop);
    const tick = async () => {
      if (signal.aborted || this.job !== id) return;
      if (studio.document.hidden) {
        studio.document.addEventListener('visibilitychange', tick, {once:true, signal});
        return;
      }
      let now;
      try {now = await request(this.window, `/controllers/tune/${id}`, {signal});}
      catch (error) {if (!signal.aborted) {models.note(error.message, true); this.job = null; this.tuneForm();} return;}
      if (signal.aborted || this.job !== id) return;
      if (now.status === 'running') {
        const percent = Math.round((now.share ?? 0) * 100);
        stage.textContent = now.stage === 'search' ? `${now.stage_name}, ${Math.min(now.generation + 1, now.generations)} / ${now.generations}세대` : now.stage_name;
        fill.style.width = percent + '%'; meter.setAttribute('aria-valuenow', String(percent));
        // A wait of some seconds is over before it is read: only a longer one says how long.
        eta.textContent = now.eta_s >= 10 ? `남은 시간 약 ${duration(now.eta_s)}` : '';
        best.textContent = now.best ? `지금까지 추종 오차 ${number(100 * (1 - now.best.cost), 1)} % 개선` : '';
        this.timer = this.window.setTimeout(tick, 400);
        return;
      }
      this.job = null;
      await this.finish(now);
    };
    void tick();
  }

  async finish(job) {
    const kit = this.kit, studio = this.studio, body = this.tuningCard?.body;
    if (!body) return;
    const again = kit.button('다시 튜닝', () => this.tuneForm(), {icon: 'redo'}), actions = kit.el('div', 'vdt-controls');
    if (job.status === 'done' && job.controller) {
      await this.load().catch(() => {});
      const record = this.list.find(item => item.id === job.controller);
      actions.append(again, kit.button('이 제어기 사용', () => {studio.useController(studio.model, job.controller); this.tuneForm(); this.refresh();}, {icon: 'check', kind: 'primary'}));
      body.replaceChildren(kit.el('p', 'fs-tune__label', job.name), kit.el('p', 'fs-tune__best',
        record?.score?.untuned_flies === false ? '기본 제어기 비행 불가, 튜닝 후 완주' : `추종 오차 ${number(record?.score?.improvement_pct, 1)} % 개선, 검증 비행 통과`), actions);
    } else {
      actions.append(again);
      body.replaceChildren(kit.el('p', 'fs-tune__label', job.status === 'stopped' ? '튜닝 중단' : job.status === 'failed' ? '튜닝 실패' : '튜닝 완료'),
        kit.el('p', 'fs-tune__best', job.message ?? (job.status === 'stopped' ? '저장된 제어기 없음' : '')), actions);
    }
    this.refresh();
  }

  stop() {
    if (this.timer) this.window.clearTimeout(this.timer);
    this.tuningCard = null;
    this.dialogNode?.close();
  }
}
