// User/Application: the window that says what is about to be generated.
//
// Keep the reviewed inputs in view while the editor is still available.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {DIRECTIONS, odEstimates} from '../../../../../platform/web/demand_setup.js';

// How many origin-destination pairs are worth listing. Enough to see the shape,
// few enough to read without scrolling; the whole matrix is in the file.
export const TOP_PAIRS = 8;
const count = value => Number(value ?? 0).toLocaleString('ko-KR');
const percent = value => `${(Number(value ?? 0) * 100).toFixed(1)}%`;

// A share drawn against the biggest one rather than against 100%: with
// seventeen decks every bar would otherwise be a sliver, and what the operator
// is reading is which deck is bigger than which.
export function barWidth(share, largest) {
  if (!(largest > 0)) return 0;
  return Math.max(2, Math.round(share / largest * 100));
}

export class DemandSummary {
  constructor({document = globalThis.document, mount = null, notify = () => {}}) {
    Object.assign(this, {document, mount, notify});
    this.root = null; this.view = null; this.actions = null; this.busy = false;
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  get isOpen() {return Boolean(this.root);}

  open(view, actions = {}) {
    this.close();
    this.view = view; this.actions = actions; this.busy = false;
    const panel = this.el('section', {class: 'demand-summary glass', id: 'demand-summary-window',
      role: 'dialog', tabindex: '-1', onkeydown: event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault(); event.stopPropagation(); this.close();
      }, 'aria-modal': 'false', 'aria-label': '다수 비행 조건 확인'},
      this.header(), this.body(), this.footer());
    this.root = panel;
    (this.mount ?? this.document.body)?.append(panel);
    // The window frame may reparent this panel during open.
    queueMicrotask(() => {if (this.root === panel && panel.isConnected) panel.focus?.({preventScroll:true});});
    return panel;
  }
  close() {
    const edit = this.root && !this.busy && this.actions?.origin;
    this.root?.remove();
    if (edit?.isConnected) edit.focus?.({preventScroll:true});
    this.root = null;
    return this;
  }
  destroy() {this.close(); this.view = null; this.actions = null;}

  header() {
    return this.el('header', {class: 'ds-header'},
      this.el('div', {},
        this.el('span', {class: 'ds-eyebrow', text: '다수 비행'}),
        this.el('strong', {text: '운항 조건 확인'})),
      this.el('button', {type: 'button', class: 'place-close', 'aria-label': '닫기', title: '닫기', text: '×',
        onclick: () => this.close()}));
  }

  body() {
    const view = this.view ?? {};
    const body = this.el('div', {class: 'ds-body'});
    if (view.changed) body.append(this.el('p', {class:'ds-changed',role:'status',
      text:'조건이 바뀌었습니다. 새 내용을 확인하고 다시 선택하세요.'}));
    if (view.errors?.length) body.append(this.problems(view.errors));
    body.append(this.figures(view));
    if(!view.capacity)body.append(this.rules(view));
    if (view.capacity) {
      const c=view.capacity;
      body.append(this.el('div',{class:'ds-block ds-capacity'},
        this.el('strong',{text:'예상 최대 탑승 인원'}),this.el('strong',{text:`${count(c.reference_passengers)}명 · ${count(c.reference_flights)}편`}),
        this.el('progress',{max:100,value:c.percent,'aria-label':'수요 (%)'}),
        this.el('p',{class:'ds-note',text:c.reference_passengers?
          `${count(c.reference_passengers)}명 × ${c.percent}% → ${count(c.target_passengers)}명`:
          '배정 가능한 편이 없습니다. 운항 시간과 항로, 기체 배치를 확인하세요.'}),
        this.el('p',{class:'ds-note',text:'현재 기체 배치와 항로, 충전 시간을 기준으로 계산했습니다. 실제 배정 인원은 스케줄링 결과에 따라 달라질 수 있습니다.'})));
      body.append(this.el('details',{class:'ds-block'},this.el('summary',{text:'스케줄링 기준'}),this.rules(view)));
    } else if (view.od?.disconnected_trips > 0) body.append(this.networkDemand(view.od));
    const fleet = view.fleet ?? {};
    const short = !view.capacity && fleet.capacity > 0 && fleet.capacity < (view.od?.schedulable_trips ?? view.operating_trips ?? view.trips);
    body.append(this.fleet(view, short));
    if(!view.capacity)body.append(this.distribution(view));
    if(!view.capacity)body.append(this.pairs(view));
    return body;
  }

  rules(view) {
    const planning = view.request?.planning, defaults = view.planning_defaults;
    const rows = this.el('dl', {class:'ds-rules'});
    const row = (label,value) => rows.append(this.el('div', {},
      this.el('dt', {text:label}),this.el('dd', {text:value})));
    const limit = (label,value,base,always=false) => {
      if (!Number.isFinite(value) || (!always && value === base)) return;
      row(label, Number.isFinite(base) && base !== value ? `${base}초 → ${value}초` : `${value}초`);
    };
    if(view.range)row('운항 거리', (view.range.min||'0')+' – '+(view.range.max||'∞')+' km');
    if (!view.capacity&&view.request?.demand_release) row('승객 배정', view.request.demand_release === 'spread'
      ? '시간대 안에서 분산' : '시간대 시작에 일괄 배정');
    const input=view.request?.demand, optimize=input?.objective==='max_flights';
    if(input?.objective)row('편성 목표',optimize?'운항 편수 우선':'탑승 인원 우선');
    if(input?.od_timing)row('구간별 시간 배정',input.od_timing==='compare'?
      (optimize?'두 방식 중 운항 편수가 많은 안':'두 방식 중 탑승 인원이 많은 안'):'시간대마다 같은 구간 비중');
    limit('같은 이착륙 지점 사용 간격',planning?.fato_headway_s,defaults?.fato_headway_s,true);
    limit('다음 비행 전 추가 대기',planning?.turnaround_recovery_s,defaults?.turnaround_recovery_s,true);
    limit('같은 진입점 사용 간격',planning?.arrival_entry_headway_s,defaults?.arrival_entry_headway_s);
    limit('예상 비행시간 보정',planning?.native_air_allowance_s,defaults?.native_air_allowance_s);
    for (const [key,label] of Object.entries({gate_out:'출발 지상이동',takeoff:'수직 이륙',climb:'상승 및 정천이',
      descent:'강하 및 역천이',landing:'수직 착륙',gate_in:'도착 지상이동'}))
      limit(label,planning?.phase_floor_s?.[key],defaults?.phase_floor_s?.[key]);
    if (!rows.children.length) row('배정 기준','서버 기본값 사용');
    return this.el('section', {class:'ds-block',id:'demand-summary-planning','aria-label':'시간표 배정 기준'},rows);
  }

  problems(errors) {
    const list = this.el('ul', {class: 'ds-problems', id: 'demand-summary-problems'});
    for (const problem of errors) list.append(this.el('li', {text: problem}));
    return this.el('div', {class: 'ds-block ds-block-problem'},
      this.el('h3', {text: '확인이 필요한 조건'}), list);
  }

  figures(view) {
    const cell = (label, value, note) => this.el('div',
      {class: 'ds-figure', 'data-wide': String(value).length > 9 ? 'true' : undefined},
      this.el('span', {text: label}), this.el('strong', {text: value}),
      note ? this.el('small', {text: note}) : null);
    return this.el('div', {class: 'ds-figures', id: 'demand-summary-figures'},
      view.capacity? cell('예상 수요',`${count(view.capacity.target_passengers)}명`,`수요 ${view.capacity.percent}%`):
        cell('배정 대상', `${count(view.scope_trips ?? view.operating_trips ?? view.trips)}명`,
          view.request?.demand?.mode==='window'?`운항 시간 내 ${count(view.trips)}명`:
            `24시간 ${count(view.trips)}명 중 시간 외 ${count(view.out_of_window_trips)}명`),
      cell('버티포트', `${count(view.scope?.count)}곳`,
        `선택 구간 ${count(view.scope?.pairs)} / ${count(view.scope?.total_pairs)}쌍`),
      cell('운항 시간', view.hours ?? '', view.capacity?'':view.seed ?? ''),
      cell('배치 기체', `${count(view.fleet?.totals?.aircraft)}대`,
        `${count(view.fleet?.totals?.seats)}석`));
  }

  networkDemand(od) {
    return this.el('p', {class: 'ds-note', id: 'demand-summary-network-demand',
      text: `선택에서 제외한 구간 수요 ${count(od.disconnected_trips)}명 중 `
        + `대체 구간 분산 예상 ${count(od.redistributed_trips)}명, `
        + `다른 교통수단 또는 시간대 이탈 ${count(od.lost_trips)}명, `
        + `항로 검증 전 예상 수요 ${count(od.schedulable_trips)}명`});
  }

  // The shape of the day: which decks carry it, drawn rather than listed. Both
  // directions on one row, because "sends a lot but receives little" is the
  // thing worth seeing and two separate lists hide it.
  distribution(view) {
    const rows = [...(view.weights ?? [])].sort((a, b) =>
      (b.departure_share + b.arrival_share) - (a.departure_share + a.arrival_share));
    const largest = rows.reduce((most, row) =>
      Math.max(most, row.departure_share, row.arrival_share), 0);
    const list = this.el('ul', {class: 'ds-bars', id: 'demand-summary-bars'});
    for (const row of rows) {
      const item = this.el('li', {class: 'ds-bar-row', 'data-id': row.id,
        'data-changed': String(Boolean(row.changed)),
        'data-off': row.departure === 0 && row.arrival === 0 ? 'true' : undefined},
        this.el('span', {class: 'ds-bar-name', text: row.name}));
      for (const [direction, label] of DIRECTIONS) {
        const fill = this.el('i', {class: `ds-bar-fill ds-bar-${direction}`});
        fill.style.width = `${barWidth(row[`${direction}_share`], largest)}%`;
        item.append(this.el('div', {class: 'ds-bar', title: `${label} ${percent(row[`${direction}_share`])}`},
          fill, this.el('b', {text: `${row[direction]}%`})));
      }
      list.append(item);
    }
    const note = view.source
      ? `기본값 출처: ${view.source} (조정한 곳 표시)`
      : '100% = 평균 버티포트 (조정한 곳 표시)';
    return this.el('details', {class: 'ds-block'},
      this.el('summary', {text: '버티포트별 수요 분배'}),
      this.el('p', {class: 'ds-note'},
        this.el('span', {class: 'ds-key ds-key-departure', text: '출발'}),
        this.el('span', {class: 'ds-key ds-key-arrival', text: '도착'}),
        this.el('span', {text: note})),
      rows.length ? list : this.el('p', {class: 'ds-empty', text: '선택된 버티포트 없음'}));
  }

  // What the two sets of weights come to, pair by pair. This is an estimate for
  // reading, not the schedule: it says which routes the day is mostly about.
  pairs(view) {
    const legs = (view.od?.legs ?? odEstimates(view.weights ?? [], view.pairs ?? [],
      view.operating_trips ?? view.trips ?? 0)).slice(0, TOP_PAIRS);
    const list = this.el('ul', {class: 'ds-pairs', id: 'demand-summary-pairs'});
    const largest = legs[0]?.share ?? 0;
    for (const leg of legs) {
      const fill = this.el('i', {class: 'ds-bar-fill ds-bar-pair'});
      fill.style.width = `${barWidth(leg.share, largest)}%`;
      list.append(this.el('li', {class: 'ds-pair-row'},
        this.el('span', {class: 'ds-pair-name', text: `${leg.from_name} → ${leg.to_name}`}),
        this.el('div', {class: 'ds-bar'}, fill),
        this.el('b', {text: `${count(leg.trips)}명`})));
    }
    return this.el('details', {class: 'ds-block'},
      this.el('summary', {text: `수요가 많은 구간 (상위 ${TOP_PAIRS})`}),
      this.el('p', {class: 'ds-note',
        text: '출발과 도착 비율 기반 참고 추정, 실제 편성은 생성 시 결정'}),
      legs.length ? list : this.el('p', {class: 'ds-empty', text: '선택한 구간 없음'}));
  }

  fleet(view, short) {
    const capacity = view.fleet?.capacity ?? 0;
    const trips = view.od?.schedulable_trips ?? view.operating_trips ?? view.trips ?? 0;
    const rows = (view.fleet?.rows ?? []).filter(row => row.aircraft > 0);
    const list = this.el('ul', {class: 'ds-fleet', id: 'demand-summary-fleet'});
    for (const row of rows.slice(0, 6)) {
      list.append(this.el('li', {},
        this.el('span', {text: row.name}),
        this.el('b', {text: `${row.aircraft}대, ${count(row.seats)}석`})));
    }
    if (rows.length > 6) list.append(this.el('li', {class: 'ds-fleet-more',
      text: `외 ${rows.length - 6}곳`}));
    return this.el('details', {class: 'ds-block'},
      this.el('summary', {}, this.el('span',{text:'기체 배치와 예상 좌석'}),
        short ? this.el('span',{class:'ds-short',text:'좌석 부족 예상'}) : null),
      this.el('p', {class: short ? 'ds-warn' : 'ds-note', id: 'demand-summary-capacity',
        text: view.capacity||view.fleet?.capacity===null?'실제 시간표는 항로와 충전, 게이트 운영 조건을 반영합니다.':capacity > 0
          ? `예상 공급 ${count(capacity)}석, 배정 대상 ${count(trips)}명`
            + (short ? ', 공급 부족' : '')
          : '배치된 기체 없음, 좌석 공급 계산 불가'}),
      rows.length ? list : this.el('p', {class: 'ds-empty', text: '배치된 기체 없음'}));
  }

  footer() {
    const blocked = Boolean(this.view?.errors?.length);
    // The button that sets the job going is heard as a main button (shell/sound). The window
    // itself is one of the workspace's windows, which says its opening and closing.
    this.runButton = this.el('button', {type: 'button', class: 'adt-btn adt-btn--primary ds-run', id: 'demand-summary-run',
      'data-sound': 'ui.tick', text: '스케줄링 시작', onclick: () => void this.run()});
    if (blocked) {this.runButton.disabled = true; this.runButton.title = '입력한 조건을 먼저 확인하세요.';}
    return this.el('footer', {class: 'ds-footer'},
      this.el('button', {type: 'button', class: 'adt-btn adt-btn--quiet ds-save', id: 'demand-summary-download',
        text: '조건 저장', title:'설정 저장 (JSON)', onclick: () => this.actions?.download?.()}),
      this.el('button', {type: 'button',class:'adt-btn', id: 'demand-summary-close', text: '조건 수정',
        onclick: () => this.close()}),
      this.runButton);
  }

  async run() {
    if (this.busy || this.runButton?.disabled || typeof this.actions?.generate !== 'function') return null;
    const panel = this.root;
    this.busy = true;
    this.runButton.disabled = true;
    this.runButton.textContent = '스케줄링 중…';
    try {
      const answer = await this.actions.generate();
      // The panel says what came of it; this closes so the answer is not read
      // through a window describing what was asked for.
      if (answer && this.root === panel) this.close();
      return answer;
    } finally {
      if (this.root === panel) {
        this.busy = false;
        this.runButton.disabled = Boolean(this.view?.errors?.length);
        this.runButton.textContent = '스케줄링 시작';
      }
    }
  }
}
