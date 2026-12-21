// User/Application: the Simulation section of the work panel. The section is
// classified like the target chips (aircraft, satellite, UAM); the UAM class
// holds the vertiport tools, the route editor and, next, flight plans. It talks to the simulation
// API through an injected client and hands generated layouts to the map
// through callbacks; it keeps only the last fetched list and the server's form
// options, never a copy of map or twin state.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {VertiportHeightEditor} from './vertiport_height_editor.js?v=20260930-env-editor-4';
import {DesignReportPanel} from './design_report_panel.js';
import {aircraftPicker,flies,limitOf} from './single_flight_aircraft.js';

export const FATO_ROLES = [['takeoff', '이륙'], ['landing', '착륙'], ['both', '이착륙']];
// Which edge of the deck a FATO stands off, in the vertiport's own frame: the
// front is the approach edge the name faces. Only the arrangements that line
// stands up along a taxiway offer it; the ones that put FATOs in the middle
// keep them there.
export const FATO_SIDES = [['front', '앞'], ['back', '뒤'], ['left', '왼쪽'], ['right', '오른쪽']];
// One choice that sets every FATO's side at once — the common decks — with the
// rows below for the odd one out.
export const FATO_PRESETS = [['custom', '직접 지정 (아래)'], ['front', '한쪽 (앞)'], ['ends', '앞뒤 반반'], ['sides', '좌우 반반'], ['around', '사방']];
export function presetSides(preset, count) {
  const pair = {ends: ['front', 'back'], sides: ['left', 'right']}[preset];
  if (preset === 'around') return Array.from({length: count}, (_, index) => ['front', 'back', 'left', 'right'][index % 4]);
  if (!pair) return Array.from({length: count}, () => 'front');
  const half = Math.ceil(count / 2);
  return Array.from({length: count}, (_, index) => pair[index < half ? 0 : 1]);
}
// The preset that produces these sides, or custom when none does.
export function presetFor(sides) {
  const found = FATO_PRESETS.map(([id]) => id).find(id => id !== 'custom' && presetSides(id, sides.length).every((side, index) => side === sides[index]));
  return found ?? 'custom';
}
export const CATEGORIES = [['aircraft', '항공기'], ['satellite', '위성'], ['uam', 'UAM']];
export const UAM_TABS = [['vertiports', '버티포트'], ['routes', '항로'], ['plans', '비행 계획']];
const PLANS_HINT = '비행 계획 도구 준비 중';
const SIMULATION_FLOWS = [
  ['single', '단일 비행', '기체 한 대의 출발지와 도착지를 정합니다.'],
  ['multi', '다수 비행', '여러 기체의 운항 시간표를 만듭니다.'],
];
const ROLE_LABEL = Object.fromEntries(FATO_ROLES);
// 동시 접속 비행 (2026-12-17): how often the button's count of pilots is asked for, and where this browser keeps
// the nickname last typed (a convenience of this browser only).
export const TOGETHER_POLL_MS = 4000;
const NICKNAME_KEY = 'aerodt.together.nickname';
const NICKNAME_MAX = 20;
const LIMITS = {gates: [1, 20], fatos: [1, 8], vehicle_d_m: [4, 30], platform_height_m: [0, 60], group: [1, 40]};
const PREVIEW_NAME = '새 버티포트';
const DIMENSION_HINT = '치수 자동 산출: FATO 1.5 D, 게이트 1.2 D, 안전구역 0.25 D';
// Offered until the server's options arrive, and kept if they never do.
const FALLBACK_OPTIONS = {
  patterns: [{id: 'row', label: '가로 일렬', description: '', fato_sides: true}, {id: 'column', label: '세로 일렬', description: '', fato_sides: true},
    {id: 'double', label: '양옆 이중', description: '', fato_sides: true}, {id: 'flank', label: 'FATO 중앙', description: '', fato_sides: false},
    {id: 'split', label: '좌우 분기', description: '', fato_sides: true}, {id: 'radial', label: '원형 배치', description: '', fato_sides: false},
    {id: 'court', label: '중정 사각', description: '', fato_sides: false}],
  fato_sides: FATO_SIDES.map(([id, label]) => ({id, label})),
  vehicle_classes: [{id: 'small', label: '소형 eVTOL (D 8 m)', d_m: 8}, {id: 'medium', label: '중형 eVTOL (D 12 m)', d_m: 12},
    {id: 'large', label: '대형 eVTOL (D 16 m)', d_m: 16}, {id: 'custom', label: '직접 입력', d_m: null}],
  ground_references: [{id: 'highest', label: '최고 지면 (기본)'}, {id: 'mean', label: '평균 지면'}, {id: 'lowest', label: '최저 지면'}, {id: 'manual', label: '직접 입력'}],
  defaults: {pattern: 'row', vehicle_class: 'medium', vehicle_d_m: 12, platform_height_m: 1, ground_reference: 'highest', gates: 4, fatos: 1, group: '미분류'},
  groups: [],
  limits: LIMITS,
};

// Form values -> definition the server accepts, or the reasons it would not.
export function definitionFromForm(values = {}, options = FALLBACK_OPTIONS) {
  const errors = [];
  const limits = {...LIMITS, ...(options.limits ?? {})};
  const name = String(values.name ?? '').trim();
  if (!name || name.length > 80) errors.push('이름 1~80자');
  // What network this deck belongs to. Left blank it falls to the default
  // rather than refusing: a vertiport is worth placing before it is filed.
  const group = String(values.group ?? '').trim() || (options.defaults?.group ?? '미분류');
  const groupMax = (limits.group ?? [1, 40])[1];
  if (group.length > groupMax) errors.push(`분류 1~${groupMax}자`);
  const number = (key, label, [low, high], {required = true, fallback = null} = {}) => {
    const raw = values[key];
    if (raw === '' || raw === undefined || raw === null) {
      if (required) errors.push(`${label} 입력 필요`);
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < low || value > high) {
      errors.push(`${label} ${low}~${high} 사이 숫자 필요`);
      return null;
    }
    return value;
  };
  const latitude = number('latitude', '위도', [-90, 90]);
  const longitude = number('longitude', '경도', [-180, 180]);
  let heading = Number(values.heading_deg ?? 0);
  if (!Number.isFinite(heading)) heading = 0;
  heading = ((heading % 360) + 360) % 360;
  const gates = Number.parseInt(values.gates, 10);
  const carriers = String(values.carrier_count ?? '').trim();
  if (carriers && (!Number.isInteger(Number(carriers)) || +carriers<1 || +carriers>gates))
    errors.push('장비 대수는 1부터 게이트 수까지 입력하세요.');
  if (!Number.isInteger(gates) || gates < limits.gates[0] || gates > limits.gates[1]) errors.push(`게이트 수 ${limits.gates[0]}~${limits.gates[1]} 사이 정수 필요`);
  const patterns = options.patterns ?? FALLBACK_OPTIONS.patterns;
  const pattern = patterns.some(p => p.id === values.pattern) ? values.pattern : (options.defaults?.pattern ?? 'row');
  // A FATO is a role, and on a lined-up deck a side; an older form gave the role alone.
  const entries = (Array.isArray(values.fatos) ? values.fatos : []).map(item => (typeof item === 'string' ? {role: item} : (item ?? {})));
  if (entries.length < limits.fatos[0] || entries.length > limits.fatos[1]) errors.push(`FATO ${limits.fatos[0]}~${limits.fatos[1]}개 필요`);
  const sided = patterns.find(p => p.id === pattern)?.fato_sides === true;
  const sides = (options.fato_sides ?? FALLBACK_OPTIONS.fato_sides).map(s => s.id);
  // The only FATO must serve arrivals and departures.
  const fatos = entries.map(item => ({role: entries.length === 1 || !ROLE_LABEL[item.role] ? 'both' : item.role,
    side: sided && sides.includes(item.side) ? item.side : 'front'}));
  const classes = options.vehicle_classes ?? FALLBACK_OPTIONS.vehicle_classes;
  const vehicleClass = classes.some(c => c.id === values.vehicle_class) ? values.vehicle_class : (options.defaults?.vehicle_class ?? 'medium');
  const custom = classes.find(c => c.id === vehicleClass)?.d_m == null;
  const vehicleD = custom ? number('vehicle_d_m', '기체 D값', limits.vehicle_d_m) : undefined;
  const platformHeight = number('platform_height_m', '데크 높이', limits.platform_height_m, {required: false, fallback: options.defaults?.platform_height_m ?? 1});
  const references = (options.ground_references ?? FALLBACK_OPTIONS.ground_references).map(r => r.id);
  const groundReference = references.includes(values.ground_reference) ? values.ground_reference : (options.defaults?.ground_reference ?? 'highest');
  const altitude = groundReference === 'manual' ? number('altitude_m', '기준 고도', [-500, 10000]) : undefined;
  const takeoffHeight = number('takeoff_height_m', '이륙 상승 높이', [1,300], {required:false,fallback:30});
  const landingHeight = number('landing_height_m', '착륙 진입 높이', [1,300], {required:false,fallback:30});
  if (errors.length) return {errors};
  const definition = {name, group, latitude, longitude, heading_deg: heading, gates, pattern, vehicle_class: vehicleClass, platform_height_m: platformHeight,
    ground_reference: groundReference, fatos, takeoff_height_m:takeoffHeight, landing_height_m:landingHeight};
  if (custom) definition.vehicle_d_m = vehicleD;
  if (carriers) definition.carrier_count = Number(carriers);
  if (groundReference === 'manual') definition.altitude_m = altitude;
  return {definition};
}

export function describeVertiport(record) {
  const fatos = record.fatos ?? [];
  const takeoff = fatos.filter(f => f.role === 'takeoff' || f.role === 'both').length;
  const landing = fatos.filter(f => f.role === 'landing' || f.role === 'both').length;
  const edges = record.layout?.edges?.length;
  const where = Number.isFinite(record.latitude) && Number.isFinite(record.longitude)
    ? `위치 ${record.latitude.toFixed(4)}, ${record.longitude.toFixed(4)}` : '위치 미정';
  const network = Number.isFinite(edges) ? `, 지상 경로 ${edges}` : '';
  const pattern = record.layout?.pattern_label ?? record.pattern ?? '';
  const size = Number.isFinite(record.vehicle_d_m) ? `, D ${record.vehicle_d_m} m` : '';
  const head = pattern ? `${pattern}${size}, ` : size ? `${size.slice(2)}, ` : '';
  return `${head}게이트 ${record.gates}, FATO ${fatos.length} (이륙 ${takeoff}, 착륙 ${landing})${network}, ${where}, 방향 ${Math.round(record.heading_deg ?? 0)}°`;
}

export function describeDimensions(layout) {
  const d = layout?.dimensions, size = layout?.platform?.size_m;
  if (!d) return '';
  const metres = v => `${Math.round(v * 10) / 10}`;
  const parts = [`FATO Ø${metres(2 * d.fato_radius_m)} m`, `게이트 Ø${metres(2 * d.gate_radius_m)} m`, `유도로 폭 ${metres(d.taxiway_width_m)} m`];
  if (size) parts.push(`데크 ${metres(size[0])} × ${metres(size[1])} m`);
  return parts.join(', ');
}

export function roleLabel(role) {return ROLE_LABEL[role] ?? role;}

// Two definitions describe the same shape when only where it stands differs.
export function sameDesign(one, other) {
  const shape = ({latitude, longitude, name, ...rest}) => JSON.stringify(rest);
  return Boolean(one && other) && shape(one) === shape(other);
}

// How long after the last change the route-and-building check waits.
export const HEIGHT_CHECK_DELAY_MS = 450;
// How long after the last placement-tool tick the server is asked for the design.
export const TOOL_PREVIEW_DELAY_MS = 150;

export class SimulationPanel {
  constructor({api, notify = () => {}, onShow = () => {}, onPreview = () => {}, onFocus = () => {},
    onFollow = () => {}, onFollowMove = () => {}, onEditing = () => {}, rotateLayout = null,
    drawThumbnail = null, pickLocation = null, cancelPick = () => {}, document = globalThis.document,
    placeMenu = null, resumePick = () => {}, commitPick = () => {}, routePanel = null, planPanel = null, aircraftDesk = null,
    card = null, domainOnly = null, environmentOnly = false, designReportPanel = null, onVertiportEditor = () => {}, onFlowChange = () => {}, screenOf = () => null,
    setTimer = globalThis.setTimeout?.bind(globalThis), clearTimer = globalThis.clearTimeout?.bind(globalThis)}) {
    Object.assign(this, {api, notify, onShow, onPreview, onFocus, onFollow, onFollowMove, onEditing, rotateLayout, drawThumbnail, pickLocation, cancelPick, document, placeMenu, resumePick, commitPick, routePanel, planPanel, aircraftDesk, card, onVertiportEditor, onFlowChange, screenOf, setTimer, clearTimer});
    // The last layout the server produced and the definition it answers, so a
    // heading edit can turn it locally before the server confirms.
    this.domainOnly=domainOnly;this.environmentOnly=environmentOnly;this.lastPreview = null;
    this.designReportPanel=environmentOnly?(designReportPanel??new DesignReportPanel({document})):null;
    this.records = []; this.editingId = null; this.category = 'uam';
    this.tab = environmentOnly ? 'vertiports' : 'plans'; this.flow = environmentOnly ? 'network' : 'single';
    this.vertiportDraft = null; this.previewTimer = null; this.body = null;
    this.options = FALLBACK_OPTIONS; this.optionsLoaded = false; this.picking = false; this.ready = Promise.resolve();
    // Design edits preview after a short pause; only the newest answer is shown.
    this.previewDelayMs = 60; this.previewSequence = 0;
    // The placement tools are dragged: a slider sends a change per pointer
    // event, and each one used to be a server round trip and a full preview
    // rebuild. Changes made with the tools wait for a short pause instead.
    this.toolPreviewDelayMs = TOOL_PREVIEW_DELAY_MS;
    // While picking, the preview follows the cursor: the pose moves every frame,
    // the layout is fetched once and again only when the design changes.
    this.followPose = null; this.followLayout = null; this.followPending = false;
    // Which situation the placement tools are open for: placing a new vertiport
    // at the cursor, or adjusting one that is already there.
    this.toolsMode = null;
    // The saved list is a summary the operator opens when they want it; the
    // form is what the tab is for, so the list starts closed.
    this.listOpen = false;
    // What the map measured under the preview deck, shown next to the dimensions.
    this.ground = null; this.dimensionText = '';
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  // Whatever the current tab holds on the map is let go before another tab,
  // category or section takes the panel: an armed placement, route editing.
  leave({switching = false} = {}) {
    if (!switching) {
      this.aircraftChoices = null;
      this.planPanel?.demandPanel?.forgetCatalog?.();
    }
    this.aircraftLoad?.abort();
    this.aircraftLoad=null;
    if (this.tab === 'vertiports' && this.form_ && this.body?.querySelector?.('#vertiport-form') === this.form_) {
      this.vertiportDraft = {values: this.values(), editingId: this.editingId};
    }
    if (this.previewTimer !== null) this.clearTimer?.(this.previewTimer);
    this.previewTimer = null; this.previewSequence += 1;
    this.editWatching=false;this.editGeneration=(this.editGeneration??0)+1;
    this.clearTimer?.(this.editPoll);this.editPoll=null;this.heightSequence=(this.heightSequence??0)+1;this.api.heightPreview?.(null,null);
    if (this.picking) this.cancelPick();
    this.routePanel?.deactivate();
    this.designReportPanel?.deactivate();
    this.planPanel?.deactivate();
    this.card?.close({silent: true});
    if (this.toolsMode === 'edit') this.closeTools();
    this.onVertiportEditor(null);
    this.onPreview(null);
    this.onEditing(null);
    this.body = null;
  }
  // Escape closes the card this tab opened on the map, then whatever the route
  // tab has open. False when there was nothing to close.
  escape() {
    if (this.card?.isOpen) {this.card.close(); return true;}
    // The adjustment tools close on their own; the edit stays in the form so it
    // can still be saved or cancelled there.
    if (this.toolsMode === 'edit') {this.closeTools(); return true;}
    return this.routeEscape();
  }
  // Left click selects the full editor's target; only right click opens the
  // compact tools beside the pointer.
  armMap() {
    const active = this.category === 'uam' && this.tab === 'vertiports';
    this.onVertiportEditor(active
      ? {onSelect: hit => this.selectVertiport(hit),
         onContextMenu: hit => this.openVertiportTools(this.records.find(item => item.id === hit?.id), hit?.screen)}
      : null);
  }
  // Two clicks to delete: the first only arms the button.
  dangerButton(remove) {
    const button = this.el('button', {type: 'button', text: '삭제', class: 'sim-danger'});
    button.onclick = () => {
      if (button.dataset.armed !== 'true') {
        button.dataset.armed = 'true'; button.textContent = '삭제 확인';
        this.setTimer?.(() => {button.dataset.armed = 'false'; button.textContent = '삭제';}, 4000);
        return;
      }
      void remove();
    };
    return button;
  }
  selectVertiport({id} = {}) {
    const record = this.records.find(item => item.id === id);
    if (!record) return;
    this.edit(record);
  }
  // What else the tools offer on a saved vertiport: seeing it, and removing it.
  vertiportActions(record) {
    return [
      this.el('button', {type: 'button', text: '전체 편집', onclick: () => {
        this.closeTools(); this.body?.querySelector('#vertiport-form-title')?.scrollIntoView?.({block: 'start'});
        this.portChoice?.focus?.();
      }}),
      this.el('button', {type: 'button', class: 'place-look', text: '보기', onclick: () => this.onFocus(record)}),
      this.dangerButton(async () => {this.closeTools(); this.reset(); await this.remove(record);}),
    ];
  }
  // Escape while the route tab is open closes its card, then its adding mode.
  routeEscape() {return this.tab === 'routes' && this.category === 'uam' ? Boolean(this.routePanel?.escape()) : false;}
  async loadOptions() {
    if (this.optionsLoaded || typeof this.api?.options !== 'function') return;
    try {
      const options = await this.api.options();
      if (options?.patterns?.length && options?.vehicle_classes?.length) {this.options = {...FALLBACK_OPTIONS, ...options}; this.optionsLoaded = true;}
    } catch {/* the fallback options stay in force */}
  }
  // The map and the aircraft desk share only a catalogue choice. Neither
  // selecting a card nor changing a tab can prepare, submit or start a flight.
  // Every way of flying, the planned flight included, opens on the flight desk with the chosen aircraft
  // (2026-12-17): the aircraft is one list of AAM airframes, and a way the chosen one cannot fly is switched
  // off with its reason on the button.
  async renderAircraft(slot,desk) {
    this.aircraftLoad?.abort();
    const load=this.aircraftLoad=new AbortController();
    const el=this.el.bind(this);
    const language=this.document.documentElement?.lang==='en'?'en':'ko';
    const action=(id,icon,title,hint,onclick)=>el('button',{type:'button',id,class:'sim-flight-action',onclick},
      iconNode(this.document,icon,{size:20}),
      el('span',{},el('strong',{text:title}),el('small',{text:hint})),
      el('span',{class:'sim-flight-limit',hidden:''}),
      iconNode(this.document,'forward',{size:16}));
    const heading=el('h3',{text:'기체 선택'});
    const choices=el('div',{class:'sim-aircraft-slot'});
    const modes=el('div',{class:'sim-flight-modes'});
    const message=el('p',{role:'status',class:'sim-aircraft-status',text:'기체 목록 불러오는 중…'});
    slot.className='sim-aircraft-desk';
    slot.replaceChildren(heading,message,choices,modes);
    let aircraft;
    try {aircraft=this.aircraftChoices ?? await desk.list(load.signal);} catch {aircraft=[];}
    if(load.signal.aborted)return;
    if(!aircraft?.length){
      message.textContent='기체 목록을 불러오지 못했습니다.';
      const retry=el('button',{type:'button',id:'sim-retry-aircraft',text:'다시 불러오기',
        onclick:()=>{this.ready=this.renderAircraft(slot,desk);}});
      modes.append(retry);
      return;
    }
    this.aircraftChoices=aircraft;
    message.remove();
    const ways=[];
    // A way the chosen aircraft cannot fly stays in its place, switched off, with why on its own button.
    const paint=()=>{
      for(const {way,button,limit} of ways){
        const reason=limitOf(this.aircraft,way,language);
        const mark=button.querySelector('.sim-flight-limit');
        mark.textContent=reason;mark.hidden=!reason;
        if(reason)mark.removeAttribute('hidden');else mark.setAttribute('hidden','');
        button.title=reason;
        if(limit)limit(Boolean(reason));else button.disabled=Boolean(reason);
      }
    };
    const requested=desk.initialDesign?.();
    if(requested)this.aircraft=aircraft.find(row=>row.owned&&row.plan===requested)??this.aircraft;
    const picker=aircraftPicker(this.document,{aircraft,selected:this.aircraft,language,
      onSelect:row=>{this.aircraft=row;paint();}});
    this.aircraft=picker.value;
    choices.append(picker.node);
    const launch=mode=>event=>{
      if(load.signal.aborted||!flies(this.aircraft,mode))return;
      const trigger=event.currentTarget;
      const {key,id,exterior,plan,name,preview}=this.aircraft;
      desk.open({key,id,exterior,plan,name,preview,mode,...(mode==='together'?{nickname:event.nickname??''}:{})},selection=>{
        if(load.signal.aborted)return;
        const back=selection&&aircraft.find(row=>selection.key?row.key===selection.key
          :row.id===selection.id&&row.exterior===selection.exterior);
        if(back){this.aircraft=picker.select(back,{silent:true});paint();}
        trigger?.focus?.({preventScroll:true});
      });
    };
    const together=this.togetherAction(action,launch,load.signal,desk);
    const manual=action('sim-manual','yoke','자유 비행','실시간 비행 데이터 확인 및 기체 조종',launch('manual'));
    const auto=action('sim-auto','chart','조건별 시험','항로 및 바람 조건별 자동 비행 결과 비교',launch('auto'));
    const plan=action('sim-plan-route','route','계획 비행','출발지와 도착지 사이 자동 또는 수동 비행',launch('plan'));
    ways.push({way:'together',button:[...together.children][0],limit:together.limit},
      {way:'manual',button:manual},{way:'auto',button:auto},{way:'plan',button:plan});
    modes.append(together,manual,auto,plan);
    paint();
  }
  // 동시 접속 비행: the free flight with the other pilots on this server, each from a gate near the others. The
  // button carries how many fly now; choosing it asks for a nickname in place (any text), then opens as the free
  // flight does.
  togetherAction(action,launch,signal,desk){
    const el=this.el.bind(this);
    const count=el('span',{class:'sim-together-count','aria-live':'polite',text:'접속 확인 중'});
    const button=action('sim-together','people','동시 접속 비행','주변 버티포트 게이트 출발, 다른 조종사 기체 표시',()=>open());
    button.className+=' sim-together';
    [...button.children].at(-1).before(count);
    let limited=false,full=false;
    const apply=()=>{
      button.disabled=enter.disabled=limited||full;
      if(limited&&!form.hidden){form.hidden=true;button.setAttribute('aria-expanded','false');}
    };
    let saved='';
    try{saved=this.document.defaultView?.localStorage?.getItem(NICKNAME_KEY)??'';}catch{}
    const input=el('input',{type:'text',id:'sim-together-nickname',class:'adt-input',maxlength:String(NICKNAME_MAX),
      autocomplete:'nickname',placeholder:'아무 이름',value:saved});
    const enter=el('button',{type:'submit',class:'adt-btn adt-btn--primary',text:'입장'});
    const form=el('form',{class:'sim-together-entry',hidden:'','aria-label':'동시 접속 비행 닉네임'},
      el('label',{for:'sim-together-nickname',text:'닉네임'}),input,enter);
    const wrap=el('div',{class:'sim-together-wrap'},button,form);
    const go=launch('together');
    function open(){
      form.hidden=false;
      button.setAttribute('aria-expanded','true');
      input.focus({preventScroll:true});
      input.select?.();
    }
    form.onsubmit=event=>{
      event.preventDefault();
      const nickname=input.value.replace(/\s+/gu,' ').trim().slice(0,NICKNAME_MAX);
      try{this.document.defaultView?.localStorage?.setItem(NICKNAME_KEY,nickname);}catch{}
      go({currentTarget:button,nickname});
    };
    input.onkeydown=event=>{
      if(event.key!=='Escape')return;
      event.stopPropagation();
      if(event.isComposing||event.keyCode===229)return;
      event.preventDefault();
      form.hidden=true;
      button.setAttribute('aria-expanded','false');
      button.focus({preventScroll:true});
    };
    button.setAttribute('aria-expanded','false');
    const paint=summary=>{
      if(!summary){count.textContent='접속 확인 불가';count.dataset.state='unknown';return;}
      count.textContent=`접속 ${summary.count}명`;
      count.dataset.state=summary.count?'active':'empty';
      const names=(summary.pilots??[]).map(row=>row.nickname).join(', ');
      count.title=names?`비행 중: ${names}`:'';
      full=Boolean(summary.capacity&&summary.count>=summary.capacity);
      if(full)count.textContent=`접속 ${summary.count}명, 빈 게이트 없음`;
      apply();
    };
    wrap.limit=on=>{limited=on;apply();};
    // Asked for while the button is on the panel; the panel's leaving (the load's abort) stops it.
    let started=false,timer=null;
    signal.addEventListener('abort',()=>this.clearTimer?.(timer),{once:true});
    const poll=async()=>{
      if(signal.aborted||(started&&!wrap.isConnected))return;
      started=true;
      let summary=null;
      try{summary=await desk.together(signal);}catch{summary=null;}
      if(signal.aborted)return;
      paint(summary);
      timer=this.setTimer?.(()=>void poll(),TOGETHER_POLL_MS);
    };
    if(desk.together)void poll();
    else paint(null);
    return wrap;
  }
  get flows(){
    const api=this.planPanel?.api;
    const setup=this.desk
      ?[['single','단일 비행','동시 접속 비행, 자유 비행, 조건별 시험 및 계획 비행'],SIMULATION_FLOWS[1]]
      :SIMULATION_FLOWS;
    return api?.runs&&api.run&&api.states?[...setup,['records','비행 기록','저장한 비행을 다시 보거나 두 기록을 비교합니다.']]:setup;
  }
  // Switching editors never loads a shared plan or starts the simulator.
  selectFlow(id) {
    if (this.environmentOnly) return false;
    if (!this.flows.some(([flow]) => flow === id)) return false;
    if (id === this.flow) return true;
    const body = this.body;
    if (body) this.leave({switching:true});
    this.flow = id;
    this.tab = 'plans';
    if (body) this.render(body);
    this.onFlowChange(id);
    return true;
  }
  render(body) {
    this.body = body;
    body.textContent = '';
    body.dataset.simulationFlow = 'detail';
    body.dataset.flightSetup = this.environmentOnly ? '' : this.flow;
    // The map answers to whichever tab is now on screen.
    this.armMap();
    if (!this.domainOnly) {
      const categories = this.el('div', {class: 'sim-categories', role: 'group', 'aria-label': '시뮬레이션 분류'});
      for (const [id, label] of CATEGORIES) {
        categories.append(this.el('button', {type: 'button', class: 'sim-category', id: `sim-category-${id}`,
          'aria-pressed': String(this.category === id), onclick: () => {this.leave(); this.category = id; this.render(body);}}, label));
      }
      body.append(categories);
    }
    if (this.category !== 'uam') {
      const label = CATEGORIES.find(([id]) => id === this.category)?.[1] ?? this.category;
      body.append(this.el('p', {class: 'sim-empty', text: `${label} 시뮬레이션 준비 중`}));
      this.ready = Promise.resolve();
      return;
    }
    this.desk=this.environmentOnly?null:this.aircraftDesk?.();
    const title = this.environmentOnly ? '운용 환경' : this.flows.find(([id])=>id===this.flow)?.[1] ?? '운항 계획';
    const detail = this.el('section', {class: 'sim-flow-detail', 'aria-label': title});
    if (!this.environmentOnly) {
      const choices = this.el('div', {class: 'sim-purpose-tabs', role: 'group', 'aria-label': '비행 작업 선택'});
      for (const [id, label, hint] of this.flows) choices.append(this.el('button', {
        type: 'button', class: 'sim-purpose-tab', id: `sim-flow-${id}`, 'aria-description': hint,
        // These are built again on every change, so a press cannot be heard by what it did to
        // the button (shell/sound/press_cues.js): each names its sound, the one showing none.
        'data-sound': this.flow === id ? 'none' : 'ui.tab',
        'aria-pressed': String(this.flow === id), text: label, onclick: () => {
          if(this.selectFlow(id))this.body?.querySelector('#sim-flow-'+id)?.focus?.({preventScroll:true});
        }}));
      body.append(choices);
      const activeDay=['single','records'].includes(this.flow)&&this.planPanel?.twinBusy?.();
      if(activeDay){
        body.append(this.el('aside',{class:'sim-active-day'},
          this.el('span',{text:activeDay}),
          this.el('button',{type:'button',id:'sim-return-day',text:'다수 비행으로 돌아가기',onclick:()=>{
            this.selectFlow('multi');
            this.body?.querySelector('#sim-flow-multi')?.focus?.({preventScroll:true});
          }})));
      }
    }
    body.append(detail);
    if (this.tab !== 'plans') {
      const tabs = this.el('div', {class: 'sim-tabs', role: 'tablist', 'aria-label': '시설과 항로 편집'});
      const editorTabs=[...UAM_TABS.filter(([id]) => id !== 'plans'),...(this.environmentOnly?[['reports','설계 보고서']]:[])];
      for (const [id, label] of editorTabs) {
        tabs.append(this.el('button', {type: 'button', class: 'sim-tab', role: 'tab', id: `sim-tab-${id}`,
          'aria-selected': String(this.tab === id), onclick: () => {if (this.tab === id) return; this.leave(); this.tab = id; this.render(body);}}, label));
      }
      detail.append(tabs);
    }
    if (this.tab === 'reports' && this.designReportPanel) {
      const slot=this.el('div',{id:'design-report-slot'});detail.append(slot);
      this.designReportPanel.render(slot);this.ready=this.designReportPanel.ready;return;
    }
    if (this.tab === 'routes') {
      if (!this.routePanel) {
        detail.append(this.el('p', {class: 'sim-empty', text: '항로 편집기 준비 중'}));
        this.ready = Promise.resolve();
        return;
      }
      const slot = this.el('div', {id: 'route-slot'});
      detail.append(slot);
      this.routePanel.render(slot);
      this.routePanel.activate();
      this.ready = this.routePanel.ready;
      return;
    }
    if (this.tab === 'plans') {
      if (!this.planPanel) {
        detail.append(this.el('p', {class: 'sim-empty', id: 'plans-hint', text: PLANS_HINT}));
        this.ready = Promise.resolve();
        return;
      }
      const slot = this.el('div', {id: 'plan-slot'});
      this.planPanel.setPurpose?.(this.flow);
      if(this.flow==='single' && this.desk){
        detail.append(slot);
        this.ready=this.renderAircraft(slot,this.desk);
        return;
      }
      detail.append(slot);
      this.ready = this.planPanel.render(slot);
      return;
    }
    // The form is what this tab is for, so it comes first; the saved list is a
    // summary under it that opens when the operator asks for it.
    this.portChoice = this.el('select', {'aria-label': '편집할 버티포트', onchange: () => {
      const record = this.records.find(item => item.id === this.portChoice.value);
      if (record) this.edit(record); else this.reset();
    }});
    this.identityName = this.el('strong', {class: 'vp-editor-name', text: '새 버티포트'});
    this.identityState = this.el('span', {class: 'vp-editor-state', text: '새로 만들기'});
    this.locateSelected = this.el('button', {type: 'button', text: '지도에서 보기', hidden: '', onclick: () => {
      const record = this.records.find(item => item.id === this.editingId); if (record) this.onFocus(record);
    }});
    detail.append(this.el('div', {class: 'vp-editor-header', id: 'vertiport-form-title'},
      this.el('div', {class: 'vp-editor-identity'}, this.el('div', {}, this.identityState, this.identityName), this.locateSelected),
      this.portChoice));
    const formSlot = this.el('div', {id: 'vertiport-form-slot'});
    detail.append(formSlot);
    this.listToggle = this.el('button', {type: 'button', class: 'sim-heading sim-toggle', id: 'vertiport-list-toggle',
      'aria-expanded': String(this.listOpen), 'aria-controls': 'vertiport-list',
      onclick: () => {this.listOpen = !this.listOpen; this.renderList();}});
    this.list = this.el('ul', {class: 'sim-list', id: 'vertiport-list'});
    detail.append(this.listToggle, this.list);
    this.renderList();
    // Options first so the form offers the server's patterns and classes; once
    // they are known the form appears at once, so re-rendering never flickers.
    const mount = () => {
      if (this.body !== body) return;
      formSlot.textContent = ''; formSlot.append(this.form());
      if (this.vertiportDraft) {
        this.fill(this.vertiportDraft.values);
        this.editingId = this.vertiportDraft.editingId;
        this.cancel.hidden = !this.editingId;
        if (this.editingId) {
          this.onEditing(this.editingId);
          this.syncEditor();
        }
      }
      this.editWatching=true;this.editGeneration=(this.editGeneration??0)+1;void this.pollEditState();
      // Coming back to the tab, the shape that was last worked out is drawn at
      // once, so the frame is never empty while the server answers again.
      if (this.lastPreview) this.showThumbnail(this.lastPreview.layout, this.lastPreview.definition.name);
      this.schedulePreview(0);   // the default design has a shape before anything is typed
      return this.refresh();
    };
    const needsOptions = !this.optionsLoaded && typeof this.api?.options === 'function';
    this.ready = needsOptions ? this.loadOptions().then(mount) : Promise.resolve(mount());
  }
  renderList() {
    if (this.portChoice) {
      this.portChoice.replaceChildren(this.el('option', {value: '', text: '새 버티포트'}),
        ...this.records.map(record => this.el('option', {value: record.id, text: record.name})));
      this.portChoice.value = this.editingId ?? '';
    }
    if (!this.list) return;
    if (this.listToggle) {
      this.listToggle.textContent = `생성된 버티포트 ${this.records.length}`;
      this.listToggle.setAttribute('aria-expanded', String(this.listOpen));
    }
    this.list.hidden = !this.listOpen;
    if (this.list.hidden) this.list.setAttribute('hidden', ''); else this.list.removeAttribute('hidden');
    this.list.textContent = '';
    if (!this.listOpen) return;
    if (!this.records.length) {
      this.list.append(this.el('li', {class: 'sim-empty', text: '저장된 버티포트 없음'}));
      return;
    }
    for (const record of this.records) {
      const actions = this.el('div', {class: 'sim-item-actions'},
        this.el('button', {type: 'button', text: '보기', onclick: () => this.onFocus(record)}),
        this.el('button', {type: 'button', text: '편집', onclick: () => this.edit(record)}));
      actions.append(this.dangerButton(() => this.remove(record)));
      this.list.append(this.el('li', {class: 'sim-item', 'data-id': record.id},
        this.el('strong', {text: record.name}), this.el('span', {text: describeVertiport(record)}), actions));
    }
  }
  form() {
    const options = this.options, defaults = options.defaults ?? FALLBACK_OPTIONS.defaults;
    const form = this.form_ = this.el('form', {class: 'sim-form', id: 'vertiport-form', novalidate: ''});
    const field = (label, name, props = {}) => this.el('label', {}, this.el('span', {text: label}),
      this.el('input', {name, ...props, oninput: () => this.schedulePreview()}));
    const select = (label, name, items, value, onchange) => {
      const node = this.el('select', {name, onchange: () => {onchange?.(); this.schedulePreview();}});
      // The default carries the selected attribute so a form reset returns to it.
      for (const item of items) node.append(this.el('option', {value: item.id, text: item.label, title: item.description || undefined, selected: item.id === value ? '' : undefined}));
      node.value = value;
      return this.el('label', {}, this.el('span', {text: label}), node);
    };
    const row = (...children) => this.el('div', {class: 'sim-row'}, ...children);
    const group = (title, ...children) => this.el('fieldset', {class: 'sim-fieldset'}, this.el('legend', {text: title}), ...children);

    // The shape comes first: it answers what is being made before any of the
    // fields that change it, and it is the one part that needs no position.
    // Hidden until it has something on it: an empty canvas would stand in the
    // frame with the waiting line squashed beside it.
    this.thumb = this.el('canvas', {id: 'vertiport-thumb', width: '300', height: '186', role: 'img', hidden: '',
      'aria-label': '설계한 버티포트의 예상 형상'});
    this.thumbEmpty = this.el('p', {class: 'sim-thumb-empty', id: 'vertiport-thumb-empty',
      text: '형상 계산 중'});
    this.dimensions = this.el('p', {class: 'sim-dimensions', id: 'vertiport-dimensions', text: DIMENSION_HINT});
    form.append(this.el('div', {class: 'sim-thumb', id: 'vertiport-preview'}, this.thumb, this.thumbEmpty), this.dimensions);

    this.pickButton = this.el('button', {type: 'button', text: '지도에서 선택', id: 'vertiport-pick', 'aria-pressed': 'false', onclick: () => void this.pick()});
    // A deck belongs to a network, and the network is what people select by.
    // The list offers what is already in use so the same one is not spelled two
    // ways; typing over it makes a new one, which is how the first 울산 deck
    // gets a 울산 to belong to.
    this.groupList = this.el('datalist', {id: 'vertiport-group-list'});
    const groupField = field('분류', 'group', {type: 'text', maxlength: String(LIMITS.group[1]),
      list: 'vertiport-group-list', placeholder: '예: 수도권', title: '목록에 없으면 새로 입력'});
    groupField.append(this.groupList);
    this.paintGroupChoices();
    form.append(group('위치',
      row(field('이름', 'name', {type: 'text', maxlength: '80', placeholder: '예: 김포 버티허브'}), groupField),
      row(field('위도', 'latitude', {type: 'number', step: '0.000001', min: '-90', max: '90'}),
        field('경도', 'longitude', {type: 'number', step: '0.000001', min: '-180', max: '180'})),
      this.el('div', {class: 'sim-row sim-locate'}, this.pickButton)));

    const headingField = field('방향 (°)', 'heading_deg', {type: 'number', step: '1', min: '-360', max: '360', value: '0'});
    headingField.querySelector('input').oninput = () => {
      if (this.headingChanged()) {this.dropHeightConflicts(); if (this.lastPreview) this.scheduleHeightCheck(this.lastPreview.definition);}
      else this.schedulePreview();
    };
    form.append(group('배치',
      row(select('배치 형태', 'pattern', options.patterns, defaults.pattern, () => this.syncFatoRoles()), headingField),
      row(field('게이트 수', 'gates', {type: 'number', step: '1', min: '1', max: '20', value: String(defaults.gates)}),
        field('FATO 수', 'fato_count', {type: 'number', step: '1', min: '1', max: '8', value: String(defaults.fatos)})),
      field('KADA 지상 이동장비 수', 'carrier_count', {type:'number', min:'1', step:'1',
        placeholder:'자동 배치 (게이트 수 기준)'})));

    const classes = options.vehicle_classes;
    const sizeField = field('기체 D값 (m)', 'vehicle_d_m', {type: 'number', step: '0.1', min: String(LIMITS.vehicle_d_m[0]), max: String(LIMITS.vehicle_d_m[1]),
      value: String(defaults.vehicle_d_m)});
    const sizeInput = sizeField.querySelector('input');
    const applyClass = () => {
      const chosen = classes.find(c => c.id === this.form_.querySelector('[name=vehicle_class]').value);
      const fixed = chosen?.d_m != null;
      if (fixed) sizeInput.value = String(chosen.d_m);
      sizeInput.disabled = fixed;
      if (fixed) sizeInput.setAttribute('disabled', ''); else sizeInput.removeAttribute('disabled');
    };
    // Uneven ground: choose which ground the deck refers to, or type the altitude.
    const altitudeField = field('기준 고도 (m)', 'altitude_m', {type: 'number', step: '0.1', min: '-500', max: '10000', placeholder: '자동'});
    const altitudeInput = altitudeField.querySelector('input');
    const applyReference = () => {
      const manual = this.form_.querySelector('[name=ground_reference]').value === 'manual';
      altitudeInput.disabled = !manual;
      if (manual) altitudeInput.removeAttribute('disabled'); else altitudeInput.setAttribute('disabled', '');
      if (manual && altitudeInput.value === '' && this.ground) altitudeInput.value = String(Math.round(this.ground.max * 10) / 10);
    };
    form.append(group('설계 기체', row(select('설계 기체', 'vehicle_class', classes, defaults.vehicle_class, applyClass), sizeField)));
    this.heights = new VertiportHeightEditor({document: this.document, values: {platform_height_m: defaults.platform_height_m}, limits: options.limits,
      onChange: () => this.schedulePreview(this.toolPreviewDelayMs)});
    form.append(group('데크와 이착륙 높이', this.heights.root,
      this.el('details', {class: 'vp-ground-settings'}, this.el('summary', {text: '기준 지면 설정'}),
        row(select('기준 지면', 'ground_reference', options.ground_references ?? FALLBACK_OPTIONS.ground_references, defaults.ground_reference ?? 'highest', applyReference), altitudeField))));

    this.fatoBox = this.el('div', {class: 'sim-fatos', id: 'fato-roles'});
    // Where the FATOs stand, in one choice; the rows below hold each one's own.
    this.fatoPreset = this.el('select', {name: 'fato_preset', id: 'fato-preset', onchange: () => {this.applyPreset(); this.schedulePreview();}});
    for (const [value, label] of FATO_PRESETS) this.fatoPreset.append(this.el('option', {value, text: label}));
    form.append(group('FATO 속성 (F1부터)',
      this.el('label', {class: 'sim-fato-preset'}, this.el('span', {text: 'FATO 배치'}), this.fatoPreset), this.fatoBox));
    form.querySelector('[name=fato_count]').oninput = () => {this.syncFatoRoles(); this.schedulePreview();};

    this.editNotice=this.el('p',{class:'sim-error',role:'status'});
    this.heightReport=this.el('p',{class:'route-note',role:'status',text:'',title:'높이 변경 시 연결 경로의 건물 충돌 검사, 저장 후 다음 계획 생성에 반영\n연결 경로 중심선 표본 기준, 수직 이착륙 구간과 미수신 장애물은 별도 확인 필요'});
    form.append(this.editNotice,this.heightReport);
    this.error = this.el('p', {class: 'sim-error' , role: 'alert', id: 'vertiport-error'});
    this.cancel = this.el('button', {type: 'button', text: '취소', hidden: '', id: 'vertiport-cancel', onclick: () => this.reset()});
    form.append(this.el('div', {class: 'sim-actions'}, this.el('button', {type: 'submit', text: '저장', id: 'vertiport-save'}), this.cancel));
    form.append(this.error);
    form.onsubmit = event => {event.preventDefault(); void this.save();};
    applyClass();
    applyReference();
    this.syncFatoRoles();
    return form;
  }
  // Whether the chosen arrangement lets a FATO stand off any edge of the deck.
  patternHasSides() {
    const chosen = this.form_?.querySelector('[name=pattern]')?.value;
    return (this.options.patterns ?? FALLBACK_OPTIONS.patterns).find(p => p.id === chosen)?.fato_sides === true;
  }
  // Each FATO's role and side, F1 first. `fatos` may give them; otherwise the
  // rows keep what they have while the count changes.
  syncFatoRoles(fatos = null) {
    const count = Math.max(1, Math.min(8, Number.parseInt(this.form_.querySelector('[name=fato_count]').value, 10) || 1));
    const current = (fatos ?? this.fatoRoles()).map(item => (typeof item === 'string' ? {role: item} : (item ?? {})));
    const sided = this.patternHasSides();
    const off = (select, why) => {select.disabled = true; select.setAttribute('disabled', ''); select.setAttribute('title', why);};
    this.fatoBox.textContent = '';
    const sides = [];
    for (let index = 0; index < count; index++) {
      const role = this.el('select', {name: `fato_role_${index}`, onchange: () => this.schedulePreview()});
      for (const [value, label] of FATO_ROLES) role.append(this.el('option', {value, text: label}));
      role.value = count === 1 ? 'both' : (current[index]?.role ?? 'both');
      // A single FATO has no choice: it takes off and lands.
      if (count === 1) off(role, 'FATO가 하나면 이착륙 겸용');
      const side = this.el('select', {name: `fato_side_${index}`, onchange: () => {this.fatoPreset.value = presetFor(this.fatoRoles().map(f => f.side)); this.schedulePreview();}});
      for (const item of this.options.fato_sides ?? FALLBACK_OPTIONS.fato_sides) side.append(this.el('option', {value: item.id, text: item.label}));
      side.value = sided ? (current[index]?.side ?? 'front') : 'front';
      if (!sided) off(side, '이 배치는 FATO 중앙 고정');
      sides.push(side.value);
      this.fatoBox.append(this.el('label', {class: 'sim-fato'}, this.el('span', {text: `F${index + 1}`}), role, side));
    }
    if (this.fatoPreset) {
      this.fatoPreset.value = presetFor(sides);
      this.fatoPreset.disabled = !sided;
      if (sided) this.fatoPreset.removeAttribute('disabled'); else this.fatoPreset.setAttribute('disabled', '');
    }
  }
  applyPreset() {
    const preset = this.fatoPreset?.value;
    if (!preset || preset === 'custom') return;
    const sides = presetSides(preset, this.fatoRoles().length);
    this.syncFatoRoles(this.fatoRoles().map((fato, index) => ({...fato, side: sides[index]})));
  }
  fatoRoles() {
    return [...this.fatoBox.querySelectorAll('.sim-fato')].map(row => {
      const [role, side] = row.querySelectorAll('select');
      return {role: role.value, side: side?.value ?? 'front'};
    });
  }
  // Every group already in use, from the server's answer and from the decks on
  // screen, so one that was just made is offered before the options are re-read.
  groupChoices() {
    return [...new Set([...(this.options.groups ?? []),
      ...this.records.map(record => String(record.group ?? '').trim())].filter(Boolean))].sort();
  }
  paintGroupChoices() {
    if (!this.groupList) return;
    this.groupList.textContent = '';
    for (const name of this.groupChoices()) this.groupList.append(this.el('option', {value: name}));
  }
  values() {
    const read = name => this.form_.querySelector(`[name=${name}]`)?.value;
    return {group: read('group'), name: read('name'), latitude: read('latitude'), longitude: read('longitude'), heading_deg: read('heading_deg'),
      pattern: read('pattern'), vehicle_class: read('vehicle_class'), vehicle_d_m: read('vehicle_d_m'),
      takeoff_height_m:read('takeoff_height_m'), landing_height_m:read('landing_height_m'), platform_height_m: read('platform_height_m'), ground_reference: read('ground_reference'), altitude_m: read('altitude_m'),
      gates: read('gates'), carrier_count: read('carrier_count'), fatos: this.fatoRoles()};
  }
  fill(record) {
    this.heightSequence=(this.heightSequence??0)+1;this.api.heightPreview?.(null,null);
    const set = (name, value) => {const input = this.form_.querySelector(`[name=${name}]`); if (input) input.value = value == null ? '' : String(value);};
    this.paintGroupChoices();
    set('carrier_count', record.carrier_count ?? record.layout?.carrier_count);
    set('name', record.name); set('group', record.group ?? this.options.defaults?.group ?? '미분류');
    set('latitude', record.latitude); set('longitude', record.longitude);
    set('heading_deg', record.heading_deg ?? 0); set('gates', record.gates); set('fato_count', (record.fatos ?? []).length || 1);
    set('pattern', record.pattern ?? this.options.defaults?.pattern ?? 'row');
    const classes = this.options.vehicle_classes;
    const vehicleClass = classes.some(c => c.id === record.vehicle_class) ? record.vehicle_class
      : (Number.isFinite(record.vehicle_d_m) ? 'custom' : (this.options.defaults?.vehicle_class ?? 'medium'));
    set('vehicle_class', vehicleClass);
    this.form_.querySelector('[name=vehicle_class]').onchange?.();
    if (classes.find(c => c.id === vehicleClass)?.d_m == null) set('vehicle_d_m', record.vehicle_d_m ?? this.options.defaults?.vehicle_d_m ?? 12);
    set('takeoff_height_m',record.takeoff_height_m ?? 30);set('landing_height_m',record.landing_height_m ?? 30);
    set('platform_height_m', record.platform_height_m ?? this.options.defaults?.platform_height_m ?? 1);
    set('ground_reference', record.ground_reference ?? this.options.defaults?.ground_reference ?? 'highest');
    set('altitude_m', record.ground_reference === 'manual' ? record.altitude_m : '');
    this.form_.querySelector('[name=ground_reference]').onchange?.();
    this.syncFatoRoles((record.fatos ?? []).map(f => ({role: f.role, side: f.side ?? 'front'})));
  }
  edit(record) {
    if (!this.form_) return;
    // Re-picking the preview must keep unsaved slider changes.
    if (this.editingId === record.id) {this.syncEditor(); return;}
    this.closeTools(); this.ground = null; this.onPreview(null);
    this.editingId = record.id; this.fill(record); this.cancel.hidden = false;
    // What is on the map now is the old shape; it goes faint so the preview of
    // the edit is the one that reads solid.
    this.onEditing(record.id);
    this.schedulePreview(0);
  }
  reset() {
    this.closeTools();
    this.vertiportDraft = null;
    this.heightSequence=(this.heightSequence??0)+1;this.api.heightPreview?.(null,null);
    this.editingId = null; this.lastPreview = null; this.form_.reset(); this.cancel.hidden = true; this.error.textContent = '';
    this.onEditing(null);
    this.form_.querySelector('[name=vehicle_class]').onchange?.();
    this.form_.querySelector('[name=ground_reference]').onchange?.();
    this.ground = null; this.dimensionText = '';
    if (this.dimensions) this.dimensions.textContent = DIMENSION_HINT;
    this.syncFatoRoles([]); this.onPreview(null);
    this.schedulePreview(0);   // the empty form still has a shape to show
  }
  // The map reports where a deck ended up; only the preview's reading is shown.
  groundPlaced(id, info) {
    if (id !== '__preview__' || !info) return;
    this.ground = info;
    this.showDimensions();
    this.showGround();
  }
  // The measured ground, repeated on the parked tools so the deck height is
  // raised against a reading rather than a guess.
  showGround() {
    this.syncEditor();
  }
  showDimensions() {
    if (!this.dimensions) return;
    const ground = this.ground && Number.isFinite(this.ground.min)
      ? `, 지면 ${this.ground.min.toFixed(1)}~${this.ground.max.toFixed(1)} m, 상면 ${this.ground.top.toFixed(1)} m` : '';
    this.dimensions.textContent = (this.dimensionText || DIMENSION_HINT) + ground;
  }
  // The expected shape, redrawn whenever the server answers with a layout. A
  // canvas the page cannot draw on simply says nothing.
  showThumbnail(layout, name = '') {
    if (!this.thumb) return;
    const drawn = typeof this.drawThumbnail === 'function' && Boolean(this.drawThumbnail(layout, name, this.thumb));
    this.thumb.hidden = !drawn;
    if (this.thumbEmpty) this.thumbEmpty.hidden = drawn;
  }
  setPosition({latitude, longitude}) {
    const set = (name, value) => {const input = this.form_.querySelector(`[name=${name}]`); if (input) input.value = value;};
    set('latitude', latitude.toFixed(6)); set('longitude', longitude.toFixed(6));
    this.error.textContent = '';
    this.schedulePreview(0);
  }
  // One click on the map answers with a position; a second press or Escape
  // cancels. Meanwhile the preview follows the cursor.
  async pick() {
    if (typeof this.pickLocation !== 'function') {this.error.textContent = '지도 준비 중'; return;}
    if (this.picking) {this.cancelPick(); return;}
    this.picking = true;
    this.followPose = null; this.followLayout = null; this.followPending = false;
    // While picking, the button is the way out; where to click is the map's own cue (and Esc also cancels).
    this.pickButton.textContent = '선택 취소';
    this.pickButton.setAttribute('aria-pressed', 'true');
    this.error.textContent = '';
    let position = null;
    try {
      position = await this.pickLocation({onMove: pose => this.followCursor(pose),
        onTools: (pose, screen) => this.openTools(pose, screen), onRelease: () => this.closeTools()});
    } catch {position = null;}
    this.picking = false;
    this.closeTools();
    this.followPose = null; this.followLayout = null; this.followPending = false;
    this.pickButton.textContent = '지도에서 선택';
    this.pickButton.setAttribute('aria-pressed', 'false');
    if (position && Number.isFinite(position.latitude) && Number.isFinite(position.longitude)) this.setPosition(position);
    else {this.error.textContent = '위치 선택 취소'; this.schedulePreview(0);}
  }
  // The map parked the preview where the operator right-clicked: hold that pose
  // and offer the three tools there. Every change is written into the form, so
  // the tools and the panel always describe the same vertiport.
  openTools(pose, screen) {
    if (!this.placeMenu || !this.form_) return;
    this.toolsMode = 'place';
    this.followPose = pose;
    const count = this.form_.querySelector('[name=fato_count]')?.value;
    this.placeMenu.open({screen, values: {...this.values(), fato_count: count}, options: this.options,
      limits: {...LIMITS, ...(this.options.limits ?? {})}});
    this.syncEditor(); this.showGround();
  }
  closeTools() {this.placeMenu?.close(); this.toolsMode = null;}
  // The same tools on a vertiport that is already there: the record goes into
  // the form and the card beside the pointer adjusts it, so a height or a
  // heading is changed where it stands instead of across the panel.
  openVertiportTools(record, screen) {
    if (!record || !this.placeMenu || !this.form_) return;
    this.card?.close({silent: true});
    this.edit(record);
    this.showVertiportTools(record, screen);
  }
  // The tools over whatever the form currently says, so reopening them after a
  // move keeps the new position instead of reading the record again.
  showVertiportTools(record, screen) {
    if (!record || !this.placeMenu || !this.form_) return;
    this.toolsMode = 'edit';
    const count = this.form_.querySelector('[name=fato_count]')?.value;
    this.placeMenu.open({screen: screen ?? this.screenFor(record), values: {...this.values(), fato_count: count},
      options: this.options, limits: {...LIMITS, ...(this.options.limits ?? {})},
      title: `수정: ${record.name}`, confirmLabel: '저장', dismissLabel: '닫기',
      note: '저장 전 미리보기',
      actions: this.vertiportActions(record),
      onConfirm: () => {this.closeTools(); void this.save();},
      // Closing this view keeps Env Setting, its selection and its draft alive.
      onDismiss: () => this.closeTools(),
      onRelocate: typeof this.pickLocation === 'function' ? () => void this.relocateVertiport(record) : null});
    this.syncEditor(); this.showGround();
  }
  // Pick the vertiport up: the map goes back to following the cursor, and when
  // a place is chosen the tools come back there so it can be saved.
  async relocateVertiport(record) {
    if (typeof this.pickLocation !== 'function') return;
    this.closeTools();
    await this.pick();
    if (this.editingId !== record.id) return;
    const values = this.values();
    const screen = this.screenOf({longitude: Number(values.longitude), latitude: Number(values.latitude), height: 0});
    this.showVertiportTools(record, screen ?? undefined);
  }
  // Where a saved vertiport is on screen, for tools opened from the list.
  screenFor(record) {
    const frame = record.layout?.frame ?? record;
    return this.screenOf({longitude: frame.longitude, latitude: frame.latitude, height: 0}) ?? {x: 120, y: 120};
  }
  get toolsOpen() {return Boolean(this.placeMenu?.isOpen);}
  // A tool moved: the form field it names is the one that changes, and the
  // preview follows from there exactly as a panel edit would.
  toolChanged(name, value) {
    if(this.editLocked){this.notify('error',this.editNotice?.textContent);return;}
    const input = this.form_?.querySelector(`[name=${name}]`);
    if (!input) return;
    input.value = String(value);
    if (name === 'fato_count' || name === 'pattern') this.syncFatoRoles();
    this.syncEditor();
    // A turn is a rigid transform of the last answer, applied on the spot; the
    // server would only say the same and the map would rebuild the same deck
    // again. Only the building check has to look at the turned deck.
    if (name === 'heading_deg' && this.headingChanged()) {
      this.dropHeightConflicts();
      if (this.lastPreview) this.scheduleHeightCheck(this.lastPreview.definition);
      return;
    }
    this.schedulePreview(this.toolPreviewDelayMs);
  }
  // Finish the placement where the tools are, instead of asking for one more click.
  placeWithTools() {
    if (this.toolsMode !== 'place') return;
    const pose = this.followPose;
    this.closeTools();
    if (pose) this.commitPick(pose); else this.cancelPick();
  }
  // Back to following the cursor, leaving every adjustment in place.
  resumeTools() {
    const placing = this.toolsMode === 'place';
    this.closeTools();
    if (placing) this.resumePick();
  }
  followCursor(pose) {
    if (!this.picking || !pose) return;
    this.followPose = pose;
    if (this.followLayout) {this.onFollowMove(pose); return;}
    // A layout for this design is often already on screen: show it at the
    // cursor immediately, and let the server's answer replace it.
    const parsed = this.followDefinition(pose);
    if (!parsed.errors && this.lastPreview && sameDesign(parsed.definition, this.lastPreview.definition)) {
      this.followLayout = this.lastPreview.layout;
      this.onFollow(this.lastPreview.layout, parsed.definition.name, pose);
    }
    if (this.followPending) return;
    this.followPending = true;
    void this.preview().finally(() => {this.followPending = false;});
  }
  // Previews substitute a name so the model shows before one is typed; saving
  // still needs it. The shape does not depend on where the vertiport stands
  // either, so a position stands in as well and `positioned` says whether the
  // form gave a real one — only the map waits for that.
  previewValues() {
    const values = this.values();
    if (!String(values.name ?? '').trim()) values.name = PREVIEW_NAME;
    const given = key => String(values[key] ?? '').trim() !== '' && Number.isFinite(Number(values[key]));
    values.positioned = given('latitude') && given('longitude');
    if (!values.positioned) {values.latitude = '0'; values.longitude = '0';}
    return values;
  }
  followDefinition(pose) {
    const values = this.previewValues();
    values.latitude = String(pose.latitude); values.longitude = String(pose.longitude);
    return definitionFromForm(values, this.options);
  }
  // A heading edit turns the last layout at once when nothing else changed;
  // the server's answer, requested as usual, then replaces it with the same shape.
  // True when the turn was applied here, so no server answer is needed for it.
  headingChanged() {
    const last = this.lastPreview;
    if (!last || typeof this.rotateLayout !== 'function') return false;
    const following = this.picking && this.followPose ? this.followPose : null;
    const parsed = following ? this.followDefinition(following) : definitionFromForm(this.previewValues(), this.options);
    if (parsed.errors) return false;
    const same = key => key === 'heading_deg' || JSON.stringify(parsed.definition[key]) === JSON.stringify(last.definition[key]);
    if (!Object.keys(parsed.definition).every(same) || !Object.keys(last.definition).every(same)) return false;
    const layout = this.rotateLayout(last.layout, parsed.definition.heading_deg);
    this.lastPreview = {definition: parsed.definition, layout};
    this.showThumbnail(layout, parsed.definition.name);
    if (following) {this.followLayout = layout; this.onFollow(layout, parsed.definition.name, this.followPose);}
    else if (parsed.definition.latitude !== 0 || parsed.definition.longitude !== 0) this.onPreview(layout, parsed.definition.name);
    return true;
  }
  // A changed design makes every earlier building report an answer about a
  // deck that is no longer there.
  dropHeightConflicts() {this.heightSequence=(this.heightSequence??0)+1;this.api.heightConflicts?.({});}
  schedulePreview(delay = this.previewDelayMs) {
    this.syncEditor();
    this.dropHeightConflicts();
    if (this.previewTimer !== null) this.clearTimer?.(this.previewTimer);
    this.previewTimer = this.setTimer?.(() => {this.previewTimer = null; void this.preview();}, delay) ?? null;
  }
  syncEditor() {
    if (!this.form_ || !this.fatoBox) return;
    const values = this.values();
    if (this.identityName) this.identityName.textContent = this.editingId ? (values.name || '이름 없음') : (values.name || '새 버티포트');
    if (this.identityState) this.identityState.textContent = this.editingId ? '선택한 버티포트 편집 중' : '새로 만들기';
    if (this.portChoice) this.portChoice.value = this.editingId ?? '';
    if (this.locateSelected) this.locateSelected.hidden = !this.editingId;
    this.heights?.sync(values, this.ground);
    this.placeMenu?.sync?.({...values, fato_count: values.fatos.length}, this.ground, Boolean(this.editLocked));
  }
  async preview() {
    const following = this.picking && this.followPose ? this.followPose : null;
    const values = this.previewValues();
    const placed = Boolean(following) || values.positioned;
    const parsed = following ? this.followDefinition(following) : definitionFromForm(values, this.options);
    if (parsed.errors) {if (!following) {this.onPreview(null); this.showThumbnail(null);} return;}
    const sequence = ++this.previewSequence;
    try {
      const {layout} = await this.api.preview(parsed.definition);
      if (sequence !== this.previewSequence) return;
      this.scheduleHeightCheck(parsed.definition);
      this.lastPreview = {definition: parsed.definition, layout};
      this.dimensionText = describeDimensions(layout);
      this.showDimensions();
      this.showThumbnail(layout, parsed.definition.name);
      if (following && this.picking) {
        this.followLayout = layout;
        this.onFollow(layout, parsed.definition.name, this.followPose ?? following);
      } else {
        // Without a position there is nowhere on the map to put it; the form
        // still shows what it would be.
        this.onPreview(placed ? layout : null, placed ? parsed.definition.name : undefined);
      }
    } catch {if (sequence === this.previewSequence && !following) this.onPreview(null);}
  }
  async readEditState() {
    if(!this.api.editState)return {locked:false};
    const generation=this.editGeneration,read=this.editRead=(this.editRead??0)+1;
    let state;try{state=await this.api.editState();}catch(error){state={locked:true,message:error?.status===404||/HTTP 404/.test(error?.message??'')?'편집 잠김, 서버 재시작 필요':'편집 잠김, 서버 상태 확인 불가'};}
    if(generation!==this.editGeneration||read!==this.editRead)return state;
    this.editLocked=Boolean(state.locked);this.editLockMessage=state.message;
    if(this.editNotice)this.editNotice.textContent=state.message??'';
    for(const field of this.form_?.querySelectorAll('fieldset')??[])field.disabled=this.editLocked;
    const save=this.form_?.querySelector('#vertiport-save');if(save)save.disabled=this.editLocked;
    this.syncEditor();
    if(this.editLocked){this.api.heightPreview?.(null,null);this.heightSequence=(this.heightSequence??0)+1;}
    return state;
  }
  async pollEditState(){
    this.clearTimer?.(this.editPoll);
    const generation=this.editGeneration;await this.readEditState();
    if(generation===this.editGeneration&&this.category==='uam'&&this.editWatching&&this.body?.isConnected&&this.tab==='vertiports')this.editPoll=this.setTimer?.(()=>void this.pollEditState(),1000);
  }
  // The route-and-building check for a changed height is the slow part of an
  // edit: seconds while the building cells under the routes are fetched, and
  // half a second a batch after. Fired from every slider tick it queued up
  // behind itself and answered "판정 불가" while the server was busy with the
  // previous one. So it waits for the operator to pause, runs one at a time,
  // and runs once more at the end if the value moved while it was running.
  scheduleHeightCheck(definition) {
    this.pendingHeightDefinition = definition;
    if (this.heightReport && this.editingId && !this.editLocked) this.heightReport.textContent = '변경 높이의 경로 및 건물 충돌 검사 대기 중…';
    if (this.heightCheckTimer !== null && this.heightCheckTimer !== undefined) this.clearTimer?.(this.heightCheckTimer);
    this.heightCheckTimer = this.setTimer?.(() => {this.heightCheckTimer = null; void this.runHeightCheck();}, HEIGHT_CHECK_DELAY_MS) ?? null;
  }
  async runHeightCheck() {
    if (this.heightCheckBusy) {this.heightCheckAgain = true; return;}
    const definition = this.pendingHeightDefinition;
    if (!definition) return;
    this.heightCheckBusy = true;
    try {await this.checkHeightPreview(definition);}
    finally {
      this.heightCheckBusy = false;
      if (this.heightCheckAgain) {
        this.heightCheckAgain = false;
        if (this.pendingHeightDefinition !== definition) void this.runHeightCheck();
      }
    }
  }
  async checkHeightPreview(definition){
    if(!this.api.checkHeights||!this.heightReport)return;
    const seq=this.heightSequence=(this.heightSequence??0)+1;
    if(!this.editingId||this.editLocked){this.api.heightPreview?.(null,null);this.heightReport.textContent=this.editLocked?(this.editLockMessage||'편집 상태 확인 중'):'높이 검사는 저장과 항로 연결 후 가능';return;}
    const id=this.editingId;
    const saved=this.records.find(r=>r.id===id);
    if(saved&&(['latitude','longitude','heading_deg','platform_height_m','altitude_m'].some(k=>Number(saved[k]??0)!==Number(definition[k]??0))||['pattern','ground_reference','gates','vehicle_class'].some(k=>String(saved?.[k]??'')!==String(definition[k]??'')))){
      this.api.heightPreview?.(null,null);this.heightReport.textContent='판정 불가, 위치와 형상 변경 저장 후 검사';return;
    }
    this.api.heightPreview?.(id,definition);
    this.heightReport.textContent='변경 높이의 경로 및 건물 충돌 검사 중…';
    try{
      const answer=await this.api.checkHeights(id,definition);
      if(seq!==this.heightSequence)return;
      this.api.heightConflicts?.(answer.links??{});
      const reports=Object.values(answer.links??{});
      const terrain=reports.reduce((n,r)=>n+(r.terrain_collisions??0),0);
      const terrainKnown=reports.length&&reports.every(r=>(r.terrain_checked??0)>0);
      const hits=reports.reduce((n,r)=>n+(r.collisions??0),0),tight=reports.reduce((n,r)=>n+(r.tight??0),0);
      const gaps=reports.flatMap(r=>r.buildings??[]).map(b=>b.clearance_m).filter(Number.isFinite);
      this.heightReport.textContent=!reports.length?'판정 불가, 연결 경로와 장애물 자료 없음':
        `건물 충돌 ${hits}건, 근접 ${tight}건, ${terrainKnown?'지형 침범 '+terrain+'표본':'지형 판정 불가'}${gaps.length?', 최소 여유 '+Math.min(...gaps).toFixed(1)+' m':''}`;
    }catch{if(seq===this.heightSequence)this.heightReport.textContent='판정 불가, 검사 응답 없음';}
  }
  async save() {
    const state=await this.readEditState();if(state.locked){this.error.textContent=state.message;return;}
    const parsed = definitionFromForm(this.values(), this.options);
    if (parsed.errors) {this.error.textContent = parsed.errors.join(', '); return;}
    this.error.textContent = '';
    try {
      const {vertiport} = this.editingId
        ? await this.api.update(this.editingId, parsed.definition)
        : await this.api.create(parsed.definition);
      this.notify('ready', `버티포트 저장: ${vertiport.name}, 비행계획을 다시 불러오면 변경 높이 적용`);
      this.reset();
      await this.refresh();
      this.onFocus(vertiport);
    } catch (error) {
      this.error.textContent = error?.data?.message ? `저장 실패: ${error.data.message}` : '저장 실패 (연결 실패)';
    }
  }
  async remove(record) {
    const state=await this.readEditState();if(state.locked){this.notify('error',state.message);return;}
    try {
      await this.api.remove(record.id);
      if (this.editingId === record.id) this.reset();
      this.notify('ready', `버티포트 삭제: ${record.name}`);
      await this.refresh();
    } catch {this.notify('error', '버티포트 삭제 실패');}
  }
  async refresh() {
    try {
      const {vertiports} = await this.api.list();
      this.setSavedPorts(vertiports);
    } catch {
      this.notify('error', '버티포트 목록 불러오기 실패');
      return;
    }
    this.onShow(this.records);
  }
  setSavedPorts(vertiports) {
    this.records = Array.isArray(vertiports) ? vertiports : [];
    this.paintGroupChoices();
    this.renderList();
  }
}
