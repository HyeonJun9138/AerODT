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
const EVALUATION_S = 7, WORKERS = 10;

export class ControllerPanel {
  constructor({kit, window, studio}) {
    Object.assign(this, {kit, window, studio});
    this.list = []; this.options = null; this.job = null; this.loadedFor = null;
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
    this.list = data.controllers; this.options = data.options; this.loadedFor = model; this.revision = revision;
    if (this.studio.controllerFor() && !this.chosen()) this.studio.controllers.set(model, null);
    return this.list;
  }

  render(panel) {
    this.panel = panel;
    this.body = this.kit.el('div', 'fs-ctl');
    panel.append(this.body);
    if (this.loadedFor !== this.studio.model) {this.list = []; this.options = null;}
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
      studio.controllers.set(studio.model, value || null);
      this.refresh();
      this.body.querySelector('select')?.focus({preventScroll:true});
    }, {label: '사용 제어기'});
    const selectField = kit.field('사용 제어기', select, '비행과 시험에 적용할 제어기. 구성 표시는 지금 모델 데이터와 같은 구성에서 튜닝했는지 여부');
    selectField.className += ' vdt-label';
    // The one main action first; what is done with a stored controller stands at the row's end.
    const row = kit.el('div', 'vdt-controls fs-ctl__actions');
    const tune = kit.button('자동 튜닝', () => this.tuneDialog(), {icon: 'bolt'});
    tune.disabled = !this.options;
    if (tune.disabled) tune.title = '튜닝 설정 없음';
    row.append(tune, this.importButton());
    if (chosen) {
      row.append(kit.button('', () => kit.download(`/api/v1/uam/vehicle-twin/vdt/controllers/${chosen.id}?download=true`, chosen.id + '.json'), {icon: 'download', title: '제어기 내려받기'}),
        kit.button('이름 변경', () => this.renameDialog(chosen)),
        kit.button('', () => this.remove(chosen), {icon: 'trash', title: '제어기 삭제'}));
    }
    // What a tuning changes, one tile each: the value flown with, and against the package's own when they differ.
    const gains = kit.el('div', 'fs-gains');
    for (const [key, base] of Object.entries(this.defaults())) {
      const tuned = chosen ? chosen.preset.gains?.[key] ?? chosen.preset.limits?.[key] ?? base : base;
      const tile = kit.el('div', 'fs-gain'), name = kit.el('span', 'fs-gain__name', WORDS[key] ?? key);
      if (HINTS[key]) name.append(kit.hint(HINTS[key]));
      const value = kit.el('strong', 'fs-gain__value', number(tuned, 3));
      if (UNITS[key]) value.append(kit.el('small', null, ' ' + UNITS[key]));
      tile.append(name, value);
      if (chosen) {
        const ratio = tuned / base;
        const bar = kit.el('span', 'fs-ratio'), fill = kit.el('i');
        // The bar is centred on the package's own value: left of the middle is lower, right is higher.
        fill.style.left = Math.min(50, 50 * ratio) + '%'; fill.style.width = Math.min(50, Math.abs(50 * ratio - 50)) + '%';
        bar.append(fill);
        const against = kit.el('span', 'fs-gain__ratio');
        against.append(bar, kit.el('span', null, `기본 ${number(base, 3)}, ${Math.round(ratio * 100)}%`));
        tile.dataset.changed = String(Math.abs(ratio - 1) > 5e-4);
        tile.append(against);
      }
      gains.append(tile);
    }
    const parts = [selectField, row, gains];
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
      parts.push(facts);
    }
    this.body.replaceChildren(...parts);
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
        this.studio.controllers.set(this.studio.model, record.id);
        if (await this.load()) {this.refresh(); this.studio.models.note(record.name + ' 가져옴');}
      } catch (error) {this.studio.models.note(error instanceof SyntaxError ? 'JSON 형식 오류' : error.message, true);}
    };
    const box = kit.el('span', 'vdt-file');
    box.append(input, kit.button('', () => input.click(), {icon: 'upload', title: '제어기 가져오기 (JSON)'}));
    return box;
  }

  async remove(item) {
    const model = this.studio.model;
    try {
      await request(this.window, `/controllers/${item.id}`, {method: 'DELETE'});
      if (this.studio.controllerFor(model) === item.id) this.studio.controllers.set(model, null);
      if (this.studio.active && model === this.studio.model && await this.load()) {
        this.refresh();
        this.studio.models.note(item.name + ' 삭제됨');
      }
    } catch (error) {this.studio.models.note(error.message, true);}
  }

  dialog(title) {
    const kit = this.kit;
    const node = this.dialogNode = kit.el('dialog', 'vdt-dialog fs-dialog');
    node.append(kit.el('h2', null, title));
    this.studio.root.append(node);
    node.onclose = () => {if (this.dialogNode === node) this.dialogNode = null; node.remove();};
    return node;
  }

  renameDialog(item) {
    const kit = this.kit, node = this.dialog('제어기 이름'), form = kit.el('form');
    const input = kit.el('input', 'adt-input'); input.required = true; input.maxLength = 80; input.value = item.name;
    const actions = kit.el('div', 'vdt-controls');
    const ok = kit.button('저장', null, {icon: 'save', kind: 'primary'}); ok.type = 'submit';
    actions.append(kit.button('취소', () => node.close()), ok);
    form.append(input, actions);
    form.onsubmit = async event => {
      event.preventDefault();
      try {await request(this.window, `/controllers/${item.id}`, {method: 'PATCH', body: {name: input.value}}); node.close(); if (await this.load()) this.refresh();}
      catch (error) {this.studio.models.note(error.message, true);}
    };
    node.append(form); node.showModal(); input.select();
  }

  // What is tuned and in which air, then the tuning itself behind a loading screen with the time left.
  tuneDialog() {
    const kit = this.kit, options = this.options;
    if (!options) return;
    const node = this.dialog('제어기 자동 튜닝');
    const state = {segments: [...options.default.segments], winds: [...options.default.winds], effort: options.default.effort};
    const name = kit.el('input', 'adt-input'); name.maxLength = 80;
    name.placeholder = `${this.studio.models.db.name} 튜닝`;
    const estimate = kit.el('p', 'fs-dialog__meta');
    const efforts = {quick: [3, 8], standard: [5, 12], thorough: [8, 16]};
    const paint = () => {
      const [generations, candidates] = efforts[state.effort];
      const flights = (1 + generations * candidates) * state.winds.length + 2;
      estimate.textContent = `평가 비행 ${flights}회, 예상 약 ${duration(flights * EVALUATION_S / WORKERS + 20)}`;
    };
    const form = kit.el('div', 'fs-dialog__form');
    form.append(kit.field('제어기 이름', name),
      kit.field('비행 구간', kit.chips(options.segments, state.segments, values => {state.segments = values;}, '비행 구간'), '추종 성능을 평가할 비행 구간'),
      kit.field('바람 조건', kit.chips(options.winds, state.winds, values => {state.winds = values; paint();}, '바람 조건'), '고른 바람 모두에서 평가. 많을수록 오래 걸림'),
      kit.field('탐색 수준', kit.seg(options.efforts, state.effort, value => {state.effort = value; paint();}, '탐색 수준'), '후보 수와 세대 수'),
      estimate);
    const actions = kit.el('div', 'vdt-controls fs-dialog__actions');
    actions.append(kit.button('취소', () => node.close()), kit.button('튜닝 시작', () => this.tune(node, {...state, name: name.value.trim()}), {icon: 'play', kind: 'primary'}));
    node.append(form, actions);
    paint();
    node.showModal();
  }

  async tune(node, choice) {
    const kit = this.kit, studio = this.studio, models = studio.models;
    const {signal} = models.abort;
    if (node.inert) return;
    node.oncancel = event => event.preventDefault();
    node.inert = true;
    let job;
    try {
      job = await request(this.window, '/controllers/tune', {method: 'POST', body: {model: studio.model, setup: models.setup, ...choice}});
    } catch (error) {if (!signal.aborted) {models.note(error.message, true); node.close();} return;}
    if (signal.aborted || !node.open) return;
    node.inert = false;
    this.job = job.id;
    const loader = kit.el('div', 'adt-loader fs-tune');
    const mark = kit.el('span', 'adt-loader__mark'); mark.append(kit.icon('sliders', 48) ?? '');
    const label = kit.el('p', 'adt-loader__label', '제어기 튜닝 중'), stage = kit.el('p', 'fs-tune__stage');
    const meter = kit.el('div', 'fs-meter'), fill = kit.el('i'); meter.append(fill); meter.setAttribute('role', 'progressbar');
    const eta = kit.el('p', 'fs-run__eta'), best = kit.el('p', 'fs-tune__best');
    const stop = kit.button('중단', async () => {try {await request(this.window, `/controllers/tune/${job.id}/stop`, {method: 'POST'});} catch { /* it ends on its own */ }}, {icon: 'stop'});
    loader.append(mark, label, stage, meter, eta, best, stop);
    node.replaceChildren(loader);
    const tick = async () => {
      if (signal.aborted || this.job !== job.id) return;
      if (studio.document.hidden) {
        studio.document.addEventListener('visibilitychange', tick, {once:true, signal});
        return;
      }
      let now;
      try {now = await request(this.window, `/controllers/tune/${job.id}`, {signal});}
      catch (error) {if (!signal.aborted) {models.note(error.message, true); node.close();} return;}
      if (signal.aborted || this.job !== job.id) return;
      if (now.status === 'running') {
        const percent = Math.round((now.share ?? 0) * 100);
        stage.textContent = now.stage === 'search' ? `${now.stage_name}, ${Math.min(now.generation + 1, now.generations)} / ${now.generations}세대` : now.stage_name;
        fill.style.width = percent + '%'; meter.setAttribute('aria-valuenow', String(percent));
        eta.textContent = now.eta_s != null ? `남은 시간 약 ${duration(now.eta_s)}` : '';
        best.textContent = now.best ? `지금까지 추종 오차 ${number(100 * (1 - now.best.cost), 1)} % 개선` : '';
        this.timer = this.window.setTimeout(tick, 800);
        return;
      }
      this.job = null;
      await this.finish(node, now);
    };
    void tick();
  }

  async finish(node, job) {
    const kit = this.kit, studio = this.studio;
    node.oncancel = null;
    const done = kit.el('div', 'fs-tune fs-tune--done');
    const actions = kit.el('div', 'vdt-controls fs-dialog__actions');
    if (job.status === 'done' && job.controller) {
      await this.load().catch(() => {});
      const record = this.list.find(item => item.id === job.controller);
      done.append(kit.el('h3', null, '튜닝 완료'),
        kit.el('p', 'fs-tune__best', record?.score?.untuned_flies === false ? '기본 제어기 비행 불가, 튜닝 후 완주'
          : `추종 오차 ${number(record?.score?.improvement_pct, 1)} % 개선, 검증 비행 통과`),
        kit.el('p', 'fs-dialog__meta', `${job.name}, 이 컴퓨터에 저장됨`));
      actions.append(kit.button('닫기', () => node.close()),
        kit.button('이 제어기 사용', () => {studio.controllers.set(studio.model, job.controller); node.close(); this.refresh();}, {icon: 'check', kind: 'primary'}));
    } else {
      done.append(kit.el('h3', null, job.status === 'stopped' ? '튜닝 중단' : job.status === 'failed' ? '튜닝 실패' : '튜닝 완료'),
        kit.el('p', 'fs-tune__best', job.message ?? (job.status === 'stopped' ? '저장된 제어기 없음' : '')));
      actions.append(kit.button('닫기', () => node.close(), {kind: 'primary'}));
    }
    done.append(actions);
    node.replaceChildren(done);
    this.refresh();
  }

  stop() {
    if (this.timer) this.window.clearTimeout(this.timer);
    this.job = null;
    this.dialogNode?.close();
  }
}
