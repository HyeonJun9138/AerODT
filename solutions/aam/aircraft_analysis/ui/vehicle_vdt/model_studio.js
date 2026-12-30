import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {coefficientPlot} from './coefficient_plot.js';
import {exportComponent, readAeroXml, replaceComponent} from './model_files.js';
import {aircraftPortrait} from './aircraft_portrait.js';
import {dynamicsLoop} from './dynamics_loop.js';
import {API, Kit} from './ui_kit.js';
import {aircraftKey, RETIRED} from '../../../integrated_operations/ui/planning/single_flight_aircraft.js';

// Map cards and the setup desk share the same catalogue and exterior keys. A retired aircraft is not offered
// (its data stays in the catalogue for the tests saved with it).
export function aircraftOptions(catalog) {
  return (catalog?.models??[]).filter(m => !RETIRED.includes(m.id)).flatMap(m => (m.exteriors?.length ? m.exteriors : [m]).map(look =>
    ({id:m.id, look, key:aircraftKey(m.id, look.exterior)})));
}

const STORE = 'aerodt.vehicletwin.kp2.preset.v1/';
const presetKey = (model, name) => STORE + model + '/' + encodeURIComponent(name);
const STYLE = new URL('./model_studio.css', import.meta.url).href;
const sections = [
  ['aero','chart','공력'], ['airframe','plane','질량 특성'], ['motor','motor','모터와 인버터'],
  ['propeller','rotor','프로펠러'], ['battery','battery','배터리'], ['dynamics','network','비행 동역학 및 센서'],
];
const names = {CL:'양력', CD:'항력', CS:'측력', Cl:'롤 모멘트', Cm:'피치 모멘트', Cn:'요 모멘트'};
const tables = {C_THRUST:'추력계수', C_POWER:'동력계수', V_oc:'개방회로 전압'};
const surfaces = {ail:'에일러론', lrv:'왼쪽 V꼬리', rrv:'오른쪽 V꼬리'};
const rates = {p:'롤 각속도', q:'피치 각속도', r:'요 각속도'};
const familyNames = {static:'정적 계수', surface:'조종면 효과', rate:'동안정 미계수'};
const tablesOf = {propeller:['C_THRUST', 'C_POWER'], battery:['V_oc']};
const sectionHelp={
  aero:'받음각과 조종면에 따른 힘과 모멘트',
  airframe:'질량, 무게중심과 관성',
  motor:'출력과 전력 변환',
  propeller:'회전 속도에 따른 추력과 동력',
  battery:'배터리 용량과 전압 곡선',
  dynamics:'동역학 모델과 센서 설정',
  controller:'비행 제어기 선택과 조정',
};
const shortLabels = {motor:'모터', dynamics:'동역학'};
const sensorDefinitions = {
  'SensorGPS.xml': ['GPS', '위치, 고도, 지상 속도'],
  'SensorIMU.xml': ['IMU', '가속도, 각속도, 자기장'],
  'SensorBaro.xml': ['기압계', '정압, 동압, 기압고도, 온도'],
};
const fresh = model => ({version:1, model, aero:model, values:{}, edits:{}});
const basename = path => path.split('/').at(-1);
const pretty = value => Number(value).toLocaleString('ko-KR', {maximumFractionDigits:6});
const nearestZero = ticks => ticks.reduce((best, v, i) => Math.abs(v) < Math.abs(ticks[best]) ? i : best, 0);
const clone = value => JSON.parse(JSON.stringify(value));
const tidy = value => Number(value.toPrecision(12));

// A table's place among a model's data by its shape: one against two angles (static), one against a single
// deflection (surface), or a single number (rate). Answers {static, surface, rate}, each a list of keys.
export function coefficientFamilies(grids) {
  const families = {static:[], surface:[], rate:[]};
  for (const [key, grid] of Object.entries(grids)) {
    families[!grid.rows.length ? 'rate' : grid.columns.length ? 'static' : 'surface'].push(key);
  }
  return families;
}
// A table's symbol as its letter and what is written under it: CL → C, L; CLq → C, Lq; C_THRUST → C, T.
export function symbolParts(key) {
  if (key === 'C_THRUST') return ['C', 'T'];
  if (key === 'C_POWER') return ['C', 'P'];
  if (key === 'V_oc') return ['V', 'oc'];
  const head = key.split('_')[0];
  return /^C[A-Za-z]{1,2}$/.test(head) ? ['C', head.slice(1)] : [key, ''];
}
const plain = key => symbolParts(key).join('');
// What a table's two axes measure, and the short marks the pointer's note uses.
export function curveAxes(section, key, grid) {
  const [axis, surface] = key.split('_');
  if (key === 'V_oc') return {x:'충전율', y:'개방회로 전압 [V]', xMark:'충전율', xUnit:'', yMark:'Voc'};
  if (section === 'propeller') return {x:'전진비 J', y:tables[key] + ' ' + plain(key), xMark:'J', xUnit:'', yMark:plain(key)};
  const y = (names[axis] ?? axis) + '계수 ' + plain(key);
  if (grid.columns.length) return {x:'받음각 α (°)', y, xMark:'α', xUnit:'°', yMark:plain(key)};
  return {x:(surfaces[surface] ?? '조종면') + ' 변위 (°)', y, xMark:'δ', xUnit:'°', yMark:plain(key)};
}

// The model configuration of the flight simulation (flight_sim_studio.js): the aircraft, its data and the
// store of named configurations. `extras` are sections another part draws
// ({id, icon, label, badge?(), render(panel)}); `onBusy(busy)` hears when a check is under way;
// `onChange()` hears when the aircraft or its data changed, `onKept()` when the list of kept set-ups is drawn: whether
// something is unsaved stands there, and in the bar of 설계.
export class VdtModelStudio {
  constructor({document, window, host, extras = [], onBusy = () => {}, onChange = () => {}, onKept = () => {}, onError = () => {}}) {
    Object.assign(this, {document, window, host, extras, onBusy, onChange, onKept, onError});
    this.drafts = new Map();
    this.validated = new Map();
    this.applied = new Map();
    this.names = new Map();
    this.savedCopies = new Map();
    this.views = {}; this.generation = 0; this.kit = new Kit(document);
    this.section = 'overview';
  }
  el(tag, cls, text) {
    const node = this.document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  icon(id, size = 17) {return iconNode(this.document, id, {size});}
  button(title, click, icon, primary = false, tip = '') {
    const b = this.el('button', 'adt-btn adt-btn--s' + (primary ? ' adt-btn--primary' : ''));
    b.type = 'button'; if (icon) b.append(this.icon(icon));
    if (title) b.append(this.document.createTextNode(title)); else b.className += ' adt-icon-btn';
    b.onclick = click;
    if (tip) {b.title = tip; b.setAttribute('aria-label', tip);}
    return b;
  }
  select(label, options, value, change) {
    const wrap = this.el('label', 'vdt-label', label);
    const sel = this.el('select', 'adt-select adt-select--s');
    sel.dataset.vdtSelect = label;
    for (const [id, name] of options) {
      const opt = this.el('option', '', name); opt.value = id; sel.append(opt);
    }
    sel.value = String(value); sel.onchange = () => change(sel.value);
    wrap.append(sel); return wrap;
  }
  // One of a few, side by side (.adt-seg). `options`: [[id, name]].
  seg(label, options, value, change) {
    const group = this.el('div', 'adt-seg');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
    for (const [id, name] of options) {
      const b = this.el('button', '', name);
      b.type = 'button'; b.dataset.value = id;
      b.setAttribute('aria-pressed', String(id === value)); b.onclick = () => change(id);
      group.append(b);
    }
    return group;
  }
  // A table's symbol, its index written under the letter.
  symbol(key) {
    const [letter, index] = symbolParts(key);
    const node = this.el('span', 'vdt-sym', letter);
    if (index) node.append(this.el('sub', '', index));
    return node;
  }
  async json(path, init = {}) {
    const res = await this.window.fetch(API + path, {...init, signal:this.abort.signal});
    const data = await res.json();
    if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '구성 데이터 불러오기 실패');
    return data;
  }
  async preview(setup) {
    const body=JSON.stringify(setup);
    const receipt=await this.json('/preview', {method:'POST', headers:{'Content-Type':'application/json'}, body});
    if(this.active && JSON.stringify(this.setup)===body) {
      this.validated.set(this.model,body);
      this.refreshLibrary();
    }
    return receipt;
  }
  markApplied(setup) {
    this.applied.set(setup.model,JSON.stringify(setup));
    if(this.active && this.model===setup.model)this.refreshLibrary();
  }
  refreshLibrary() {
    if(!this.libraryNode)return;
    const next=this.library();
    this.libraryNode.replaceChildren(...next.children);
  }
  async start() {
    if (!this.document.head.querySelector('link[data-vdt-model-style]')) {
      const sheet = this.el('link'); sheet.rel = 'stylesheet'; sheet.href = STYLE;
      sheet.dataset.vdtModelStyle = ''; this.document.head.append(sheet);
    }
    this.root = this.el('section', 'vdt-model'); this.root.setAttribute('aria-label','기체 설정');
    this.content = this.el('div','vdt-content');
    this.status = this.el('p','vdt-status'); this.status.setAttribute('role','status');
    this.host.append(this.root);
    this.activate();
    await this.load();
    return this;
  }
  activate() {
    if (this.active) return;
    this.active = true; this.abort = new this.window.AbortController();
    if (!this.host.hidden && this.data) this.render();
  }
  async load() {
    const token = this.generation;
    try {
      const catalog = await this.json('/config');
      if (token !== this.generation) return;
      this.catalog = catalog;
      const models = await Promise.all(this.catalog.models.map(m => this.json('/models/' + m.id)));
      if (token !== this.generation) return;
      this.data = Object.fromEntries(models.map(m => [m.model, m]));
      this.model = this.catalog.models[0].id;
      this.setDraft(fresh(this.model));
      if (!this.host.hidden) this.render();
    } catch (err) {
      if (!this.active || token !== this.generation) return;
      this.root.replaceChildren(this.status, this.button('다시 불러오기', () => this.load(), 'undo'));
      this.note(err.message, true);
    }
  }
  get base() {return this.data[this.model];}
  get setup() {return this.drafts.get(this.model);}
  get db() {return this.setup.aerodb ?? this.data[this.setup.aero].aerodb;}
  get pristine() {
    const setup = this.setup;
    return setup.aero === this.model && !setup.aerodb && !Object.keys(setup.values).length && !Object.keys(setup.edits).length;
  }
  setDraft(raw) {
    const next = {...fresh(raw.model), ...clone(raw)};
    this.model = raw.model; this.drafts.set(this.model, next); this.views = {};
    this.onChange();
  }
  // An exterior is a display choice. Both landing gear options share one draft.
  get aircraft() {
    const model=this.catalog?.models.find(m=>m.id===this.model);
    return model?.exteriors?.find(look=>look.exterior===this.exterior) ?? model?.exteriors?.[0] ?? model;
  }
  selectAircraft(id, exterior) {
    // Only an aircraft the desk offers: a retired one keeps its data as a donor but is not flown.
    if (!aircraftOptions(this.catalog).some(row => row.id === id)) return;
    if ((id === this.model && exterior === this.aircraft?.exterior) || !this.validate()) return;
    this.exterior=exterior;
    if (id !== this.model) {
      const kept=!this.pristine && !this.savedName?this.catalog.models.find(m=>m.id===this.model)?.name:'';
      this.names.set(this.model,this.savedName??'');
      this.setDraft(this.drafts.get(id) ?? fresh(id)); this.savedName = this.names.get(id)??'';
      this.note(kept?kept+' 편집본 유지':'');
    }
    this.render();
    this.content.querySelector('.vdt-pick button[aria-pressed=true]')?.focus({preventScroll:true});
  }
  note(message = '', error = false) {
    this.status.textContent = message; this.status.dataset.error = String(error);
    if (error && this.host.hidden) this.onError(message);
  }
  stores() {
    try {
      const storage = this.window.localStorage, entries = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(STORE + this.model + '/')) continue;
        try {
          const name = decodeURIComponent(key.slice(key.lastIndexOf('/')+1));
          const setup = JSON.parse(storage.getItem(key));
          if (setup?.model === this.model) entries.push({name,setup});
        } catch { /* A damaged entry does not prevent loading the others. */ }
      }
      return entries.sort((a,b)=>a.name.localeCompare(b.name));
    } catch {return [];}
  }
  validate() {
    const invalid = this.root.querySelector('input[type=number]:invalid');
    if (invalid) {invalid.focus(); invalid.reportValidity(); return false;}
    return Boolean(this.data);
  }
  async task(message, work) {
    if (this.busy || !this.active || !this.validate()) return;
    const token = this.generation;
    this.busy = true; this.content.inert = true; this.onBusy(true); this.note(message);
    try {await work(() => this.active && this.generation === token);}
    catch (err) {if (this.generation === token) this.note(err.message || '구성 확인 실패', true);}
    finally {if (this.generation === token) {this.busy = false; this.content.inert = false; this.onBusy(false);}}
  }
  render() {
    const scrollTop = this.content?.scrollTop ?? 0;
    const activeSelect = this.document.activeElement?.dataset?.vdtSelect;
    this.buildLayout();
    this.content.scrollTop = scrollTop;
    if (activeSelect) {
      const replacement = [...this.content.querySelectorAll('select')].find(sel => sel.dataset.vdtSelect === activeSelect);
      replacement?.focus({preventScroll:true});
    }
  }
  // Only the selected component owns a plot or controller list. The aircraft and its draft stay in place.
  redraw(id) {
    this.plot?.stop(); this.plot = null;
    this.section = id;
    this.panel.dataset.section = id;
    this.navigation.hidden=id==='overview';
    this.panel.replaceChildren();
    this.drawSection(id);
    for (const button of this.navigation.children) {
      const key = button.dataset.section;
      button.setAttribute('aria-pressed', String(key === id));
      this.paintBadge(key);
    }
  }
  buildLayout() {
    const layout = this.el('div','vdt-columns'), side = this.el('div','vdt-side'), data = this.el('div','vdt-data');
    this.libraryNode = this.library();
    side.append(this.aircraftCard(), this.libraryNode);
    this.navigation = this.el('div','vdt-sections');
    this.navigation.setAttribute('role','group');
    this.navigation.setAttribute('aria-label','모델 데이터');
    this.badges = {};
    this.parts=[...sections, ...this.extras.map(item => [item.id,item.icon,item.label])];
    const overview=this.el('button','vdt-overview-tab','설정 요약');
    overview.type='button';overview.dataset.section='overview';
    overview.onclick=()=>{
      if(!this.validate())return;
      this.redraw('overview');
      this.panel.querySelector('.vdt-overview__entry')?.focus?.({preventScroll:true});
    };
    this.navigation.append(overview);
    for (const [id, icon, label] of this.parts) {
      const button = this.el('button','vdt-section');
      button.type = 'button'; button.dataset.section = id; button.title = label;
      button.setAttribute('aria-label', label);
      const badge = this.badges[id] = this.el('span','vdt-badge');
      button.append(this.icon(icon,16), this.el('span','',shortLabels[id] ?? label), badge);
      button.onclick = () => {if (id !== this.section && this.validate()) this.redraw(id);};
      this.navigation.append(button);
    }
    this.panel = this.el('section','vdt-card');
    this.redraw(this.section);
    data.append(this.navigation, this.panel);
    layout.append(side, data); this.content.replaceChildren(layout);
    if (this.content.parentNode !== this.root) this.root.replaceChildren(this.content,this.status);
  }
  preparePortrait(model = this.aircraft) {
    if (model && this.active) return aircraftPortrait(this.document, model.preview_url, this.abort.signal);
    return Promise.resolve(null);
  }
  aircraftCard() {
    const model = this.aircraft;
    const card = this.el('section','vdt-aircraft'); card.dataset.model = this.model;
    const choices = aircraftOptions(this.catalog);
    const selected = choices.find(row => row.look === model);
    const pick = this.seg('시험 비행체', choices.map(row => [row.key, row.look.name]), selected?.key, key => {
      const {id,look} = choices.find(row => row.key === key);
      this.selectAircraft(id,look.exterior);
    });
    pick.className += ' vdt-pick';
    for (const [i,button] of Array.from(pick.children).entries())
      button.onpointerenter = button.onfocus = () => this.preparePortrait(choices[i].look);
    const visual = this.el('div','vdt-visual'); visual.dataset.state = 'loading';
    // The package's portrait stands on the desk's own ground when it can be cut out of its backdrop.
    void this.preparePortrait().then(canvas => {
      if (!this.active || !visual.isConnected) return;
      if (!canvas) {
        const art = this.el('img'); art.src = model.preview_url; art.alt = model.name;
        visual.append(art); visual.dataset.state = 'photo'; return;
      }
      canvas.setAttribute('role','img'); canvas.setAttribute('aria-label', model.name);
      visual.append(canvas); visual.dataset.state = 'cut';
    });
    const selector = this.el('div','vdt-label'); selector.append(this.el('h2','','시험 비행체'), pick);
    card.append(selector, visual, this.aircraftSpecs());
    return card;
  }
  aircraftSpecs() {
    const {fields,span_m,chord_m} = this.base, {values} = this.setup;
    const model = this.catalog.models.find(m => m.id === this.model);
    const specs = this.el('dl','vdt-specs');
    for (const [label,value,unit] of [
      ['주익 폭',span_m,'m'], ['이륙 중량',values.mass ?? fields.mass.value,'kg'],
      [fields.area.label,values.area ?? fields.area.value,fields.area.unit], ['평균 공력시위',chord_m,'m'],
      ['프로펠러 직경',model.rotor_diameter_m,'m'], ['순항 속도',model.speed_mps,'m/s'],
    ]) {
      if (value == null) continue;
      const pair = this.el('div'), dd = this.el('dd','',pretty(value));
      dd.append(this.el('small','',' '+unit)); pair.append(this.el('dt','',label),dd); specs.append(pair);
    }
    return specs;
  }
  // How many values of a section differ from the package's own (an extra says its own mark).
  editCount(id) {
    const own = this.extras.find(item => item.id === id);
    if (own) return own.badge?.() ?? 0;
    const {values, edits} = this.setup;
    const cells = keys => keys.reduce((sum, key) => sum + Object.keys(edits[key] ?? {}).length, 0);
    if (id === 'aero') return cells(Object.keys(this.db.coefficients));
    if (id === 'dynamics') return 0;
    return Object.keys(values).filter(key => this.base.fields[key]?.group === id).length + cells(tablesOf[id] ?? []);
  }
  // The store: the package's own configuration, the named ones kept in this browser, and the draft when it is neither.
  library() {
    const wrap = this.el('section','vdt-library');
    wrap.append(this.el('h2','','저장된 설정'));
    const list = this.stores().filter(e => e.setup.model === this.model);
    const rows = this.el('div','vdt-lib'); rows.setAttribute('role','group'); rows.setAttribute('aria-label','저장된 구성');
    const row = (name, chosen, click, end) => {
      const line = this.el('div','vdt-lib__row'), pick = this.el('button','vdt-lib__pick',name);
      pick.type = 'button'; pick.setAttribute('aria-pressed', String(chosen));
      if (click) pick.onclick = click; else pick.disabled = true;
      line.append(pick); if (end) line.append(end);
      return line;
    };
    if (!this.pristine && !this.savedName) {
      const mark = this.el('span','adt-chip','저장 전'); mark.dataset.tone = 'caution';
      rows.append(row('수정한 설정', true, null, mark));
    }
    rows.append(row('기본 설정', this.pristine && !this.savedName, () => this.applyFile(fresh(this.model),'')));
    for (const entry of list) {
      const remove = this.button('', event => this.removeDialog(entry.name, event.currentTarget), 'trash', false, '저장본 삭제');
      remove.className += ' adt-btn--quiet vdt-lib__remove'; remove.dataset.removePreset = '';
      rows.append(row(entry.name, this.savedName === entry.name, () => this.applyFile(entry.setup, entry.name), remove));
    }
    const actions = this.el('div','vdt-controls');
    actions.append(this.button('새로 저장', event => this.saveDialog(event.currentTarget),'save'),
      this.fileButton('가져오기', data => {
        if (!this.data[data?.model]) throw new Error('기체 설정 파일 아님');
        return this.applyFile(data,'');
      }, {label:'설정 가져오기'}),
      this.button('내보내기', () => this.download(this.setup,this.model+'-setup.json'),'download',false,'설정 내보내기'));
    wrap.append(rows, actions);
    if(!this.pristine || (!this.savedName && this.savedCopies.has(this.model)))wrap.append(this.draftChanges());
    this.onKept();
    return wrap;
  }
  draftChanges() {
    const draft=this.setup, body=JSON.stringify(draft);
    const status=this.applied.get(this.model)===body?'최근 적용 구성':
      this.validated.get(this.model)===body?'검증 완료':'검증 전';
    const panel=this.el('section','vdt-diff');
    panel.append(this.el('strong','',status));
    const grid=this.el('div','vdt-diff__grid');
    const row=(label,before,after)=>{
      for(const value of [label,before,after])grid.append(this.el('span','',String(value)));
    };
    row('항목','기준','편집본');
    if(draft.aerodb || draft.aero!==this.model)row('AeroDB',this.base.aerodb.name,this.db.name);
    for(const [key,next] of Object.entries(draft.values)){
      const field=this.base.fields[key], percent=key==='soc';
      const format=value=>Number.isFinite(value)?(pretty(value*(percent?100:1))+' '+(percent?'%':field?.unit??'')).trim():'—';
      row(field?.label??key,format(field?.value),format(next));
    }
    for(const [key,changes] of Object.entries(draft.edits)){
      const base=this.db.coefficients?.[key]??this.base.equipment?.[key];
      for(const [cell,next] of Object.entries(changes)){
        const [i,j]=cell.split(','), original=base?.values?.[i]?.[j],unit=key==='V_oc'?' V':'';
        row(key+' ['+cell+']',original==null?'—':pretty(original)+unit,pretty(next)+unit);
      }
    }
    panel.append(grid);
    if(this.savedName)return panel;
    const cancel=this.button('편집 취소',()=>{
      const copy=this.savedCopies.get(this.model);
      this.setDraft(copy?.setup??fresh(this.model));this.savedName=copy?.name??'';
      this.render();this.note(copy?copy.name+' 불러옴':'기본 설정 복원');
    },'undo');
    cancel.className+=' vdt-undo-changes';
    panel.append(cancel);
    return panel;
  }
  applyFile(setup, name) {
    return this.task('구성 확인 중…', async current => {
      await this.preview(setup); if (!current()) return;
      this.setDraft(setup); this.savedName = name;
      if(name)this.savedCopies.set(this.model,{name,setup:clone(this.setup)});
      else this.savedCopies.delete(this.model);
      this.render(); this.note(name ? name+' 불러옴' : '구성 불러옴');
    });
  }
  // What this aircraft can be flown with: the program's own data first, then the configurations kept in this browser.
  setups() {return [{name: '', setup: fresh(this.model)}, ...this.stores()];}
  get edited() {return Boolean(this.setup) && !this.pristine && !this.savedName;}
  // A name nobody has taken yet, for a configuration kept without asking.
  freeName() {
    const taken = new Set(this.stores().map(entry => entry.name)), base = this.aircraft.name + ' 시험 구성';
    let name = base;
    for (let n = 2; taken.has(name); n++) name = base + ' ' + n;
    return name;
  }
  keep(name = this.freeName()) {
    return this.task('구성 확인 중…',async current => {
      await this.preview(this.setup); if (!current()) return;
      try {this.window.localStorage.setItem(presetKey(this.model,name), JSON.stringify(this.setup));}
      catch {throw new Error('브라우저 저장 공간 부족, 구성 내보내기로 파일 저장');}
      this.savedCopies.set(this.model,{name,setup:clone(this.setup)});
      this.savedName = name; this.render(); this.note(name+' 저장됨');
    });
  }
  // The same without the server's look at it, for a page that is going: it is looked at when the set-up is opened again.
  stow() {
    try {this.window.localStorage.setItem(presetKey(this.model,this.freeName()), JSON.stringify(this.setup));} catch {}
  }
  // A question of the page itself, under the button that asked it.
  question(title, anchor) {
    this.asked?.close();
    const node = this.asked = this.kit.sheet(this.root, title, {anchor, className: 'fs-sheet--ask', onClose: () => {if (this.asked === node) this.asked = null;}});
    return node;
  }
  saveDialog(anchor) {
    const d = this.question('설정 저장', anchor), form = this.el('form');
    const label = this.el('label','vdt-label','설정 이름'), input = this.el('input','adt-input');
    input.required = true; input.maxLength = 64; input.value = this.savedName || this.freeName();
    label.append(input);
    const actions = this.el('div','vdt-controls');
    const ok = this.button('저장', null,'save',true); ok.type = 'submit';
    actions.append(this.button('취소',()=>d.close()),ok);
    form.append(label,actions);
    form.onsubmit = e => {
      e.preventDefault(); const name = input.value.trim(); if (!name) {input.focus();return;}
      d.close(); void this.keep(name);
    };
    d.body.append(form); d.place(); input.focus?.(); input.select();
  }
  removeDialog(name, anchor) {
    const d = this.question('저장본 삭제', anchor), actions = this.el('div','vdt-controls');
    const cancel = this.button('취소',()=>d.close());
    actions.append(cancel,this.button('저장본 삭제',()=>{
      try {
        this.window.localStorage.removeItem(presetKey(this.model,name));
      } catch {d.close();this.note('저장본 삭제 실패',true);return;}
      if(this.savedCopies.get(this.model)?.name===name)this.savedCopies.delete(this.model);
      d.close();if (this.savedName===name) this.savedName='';this.render();this.note(name+' 저장본 삭제됨');
    },'trash'));
    d.body.append(this.el('p','',name),actions); d.place(); cancel.focus();
  }
  // A file brought in: the button says the short word, its tooltip and the input's name say which file.
  fileButton(title, read, {xml = false, label = title} = {}) {
    const input = this.el('input'); input.type = 'file'; input.accept = xml?'.json,.xml':'.json,application/json'; input.hidden = true;
    input.setAttribute('aria-label', label);
    input.onchange = async () => {
      const file = input.files[0], token = this.generation; input.value = ''; if (!file) return;
      try {
        if (file.size > 4 * 1024 * 1024) throw new Error('모델 파일은 4 MB 이하');
        const text = await file.text();
        const data = xml && text.trimStart().startsWith('<') ?
          readAeroXml(text,file.name,this.window.DOMParser,this.base.axes) : JSON.parse(text);
        if (this.active && this.generation === token) await read(data);
      } catch (err) {this.note(err instanceof SyntaxError ? 'JSON 형식 오류' : err.message, true);}
    };
    const box = this.el('span','vdt-file');
    box.append(input,this.button(title,()=>input.click(),'upload',false,label + (xml ? ' (JSON, XML)' : ' (JSON)'))); return box;
  }
  download(value, name) {
    const url = this.window.URL.createObjectURL(new this.window.Blob([JSON.stringify(value)],{type:'application/json'}));
    const a = this.el('a'); a.href = url; a.download = name; a.click();
    this.window.setTimeout(()=>this.window.URL.revokeObjectURL(url),1000);
  }
  swapDb(aero, imported) {
    const next = {...this.setup, aero, edits:{...this.setup.edits}};
    delete next.aerodb;
    Object.keys(this.db.coefficients).forEach(key => delete next.edits[key]);
    if (imported !== undefined) next.aerodb = imported;
    return this.applyFile(next,'');
  }
  // A card's top line: its name, how much of it differs from the package, the files it is read from, and what
  // can be done with the whole of it.
  head(id, icon, title, files = [], actions = []) {
    const head = this.el('header','vdt-head'), name = this.el('h2','vdt-section-title',title);
    name.prepend(this.icon(icon, 18)); head.append(name);
    for (const file of files.filter(Boolean)) head.append(this.el('code','vdt-source',file));
    if (actions.length) {const box = this.el('div','vdt-head__actions'); box.append(...actions); head.append(box);}
    this.panel.append(head);
  }
  paintBadge(id) {
    const badge = this.badges[id];
    if (!badge) return;
    const edits=this.editCount(id);
    badge.hidden = !edits;
    badge.textContent = edits ? String(edits) : '';
    const label = badge.parentElement?.title;
    if (label) badge.parentElement.setAttribute('aria-label', edits ? label + ', ' + (typeof edits === 'number' ? '편집 ' + edits : edits) : label);
  }
  // A heading inside a card, with the file that part is read from when it has one of its own.
  sub(title, file) {
    const node = this.el('h3','vdt-sub',title);
    if (file) node.append(this.el('code','vdt-source',file));
    return node;
  }
  // The same deck, draft and validation apply whether a pilot inspects one part
  // or proceeds with the selected configuration. The overview starts no plot.
  overview(){
    const box=this.el('div','vdt-overview');
    const intro=this.el('header','vdt-overview__intro');
    const config=this.savedName||(this.pristine?'기본 설정':'수정한 설정');
    intro.append(this.el('span','vdt-overview__caption','시험 구성'),
      this.el('h2','vdt-section-title',this.aircraft.name+' / '+config));
    const source=this.setup.aerodb?this.db.name:this.catalog.models.find(m=>m.id===this.setup.aero)?.name;
    const meta=this.el('div','vdt-overview__meta');
    if(this.base.package)meta.append(this.el('span','','Package '+this.base.package));
    if(source)meta.append(this.el('span','','AeroDB '+source));
    intro.append(meta);
    const list=this.el('div','vdt-overview__list');
    for(const [key,icon,label] of this.parts){
      const entry=this.el('button','vdt-overview__entry');
      entry.type='button';entry.dataset.section=key;
      const words=this.el('span','vdt-overview__words');
      words.append(this.el('strong','',label),this.el('small','',sectionHelp[key]??''));
      const edits=this.editCount(key);
      entry.append(this.icon(icon,20)??'',words);
      if(edits)entry.append(this.el('span','vdt-badge',String(edits)));
      entry.append(this.icon('forward',16)??'');
      entry.onclick=()=>{
        if(!this.validate())return;
        this.redraw(key);
        const selected=[...this.navigation.children].find(item=>item.dataset.section===key);
        selected?.focus?.({preventScroll:true});selected?.scrollIntoView?.({block:'nearest'});
      };
      list.append(entry);
    }
    box.append(intro,list);this.panel.append(box);
  }
  drawSection(id) {
    if(id==='overview'){this.overview();return;}
    const extra = this.extras.find(item => item.id === id);
    if (extra) {this.head(id, extra.icon, extra.label); extra.render(this.panel); return;}
    if (id === 'aero') this.aeroSection();
    else if (id === 'dynamics') this.dynamicsSection();
    else this.componentSection(id);
  }
  aeroSection() {
    const source = this.setup.aerodb ? this.db.name : basename(this.data[this.setup.aero].files.airframe);
    this.head('aero','chart','공력',[source],[
      this.fileButton('', value=>this.swapDb(this.setup.aero,value), {xml:true, label:'AeroDB 가져오기'}),
      this.button('',()=>this.exportDb(),'download',false,'AeroDB 내보내기')]);
    const options = this.catalog.models.map(m => [m.id,m.name+' 기본 AeroDB']);
    if (this.setup.aerodb) options.push(['imported',this.db.name+', 가져온 자료']);
    const bar = this.el('div','vdt-controls');
    bar.append(this.select('적용 공력표',options,this.setup.aerodb?'imported':this.setup.aero,id=>this.swapDb(id)));
    if (!this.setup.aerodb && this.setup.aero !== this.model) {
      bar.append(this.el('span','vdt-label','시험 비행체 ' + this.aircraft.name));
      // The donor's own airframe is offered only while the desk flies it.
      if (aircraftOptions(this.catalog).some(row => row.id === this.setup.aero)) {
        bar.append(this.button(this.db.name + ' 기체로 전환', () => this.selectAircraft(this.setup.aero), 'plane'));
      }
    }
    this.panel.append(bar);
    this.curves(this.db.coefficients,'aero',bar);
  }
  dynamicsSection() {
    const base = this.base, kfds = this.catalog.kfds_available;
    this.head('dynamics','network','비행 동역학 및 센서',[kfds ? 'JSBSim / KFDS' : 'JSBSim']);
    const aero = this.setup.aerodb?.name ?? basename(this.data[this.setup.aero].files.airframe);
    this.panel.append(dynamicsLoop((tag, cls, text) => this.el(tag, cls, text), [
      {name:'제어기', sources:['SimpleFlight', '20 ms']},
      {name:'구동기', sources:[basename(base.files.motor), base.inverter]},
      {name:'힘과 모멘트', sources:[aero, basename(base.files.propeller)]},
      {name:'6자유도 강체 적분', sources:['JSBSim 4 ms', ...(kfds ? ['KFDS 1 ms'] : [])]},
    ], ['틸트, 로터, 조종면 지령', '회전수, 틸트각, 조종면 변위', '힘, 모멘트', '자세, 각속도, 속도, 구동기 상태']));
    if (!base.sensors.length) return;
    const sensors = this.el('ul','vdt-sensors');
    for (const file of base.sensors) {
      const item=this.el('li'), definition=sensorDefinitions[basename(file)];
      if (definition) item.append(this.el('strong','',definition[0]),this.el('span','',definition[1]));
      item.append(this.el('code','',file)); sensors.append(item);
    }
    this.panel.append(this.sub('센서 정의'),sensors);
  }
  componentSection(group) {
    const base = this.base, [,icon,title] = sections.find(s => s[0] === group);
    this.head(group,icon,title,[basename(base.files[group])],[
      this.fileButton('', file=>this.applyFile(replaceComponent(this.setup,base,group,file),''), {label:'구성품 DB 가져오기'}),
      this.button('',()=>this.download(exportComponent(this.setup,base,group),this.model+'-'+group+'.json'),'download',false,'구성품 DB 내보내기')]);
    const entries = Object.entries(base.fields).filter(([,f])=>f.group===group);
    const grid = list => {
      const fields = this.el('div','vdt-fields');
      for (const [key,f] of list) fields.append(this.field(key,f));
      return fields;
    };
    if (group === 'motor') {
      const inverter = entries.filter(([key])=>key.startsWith('inverter_'));
      this.panel.append(this.sub('모터'),grid(entries.filter(([key])=>!key.startsWith('inverter_'))));
      if (inverter.length) this.panel.append(this.sub('인버터',base.inverter),grid(inverter));
    } else this.panel.append(grid(entries));
    if (group === 'airframe') {
      this.panel.append(this.sub('관성 모멘트 (kg·m²)'));
      this.facts(Object.entries(base.inertia_kg_m2).map(([key,v])=>{
        const mark = this.el('span','vdt-sym','I'); mark.append(this.el('sub','',key.slice(1)));
        return [mark,pretty(v)];
      }));
    }
    const curves = Object.fromEntries((tablesOf[group] ?? []).filter(key=>base.equipment[key]).map(key=>[key,base.equipment[key]]));
    if (Object.keys(curves).length) this.curves(curves,group);
  }
  // One value of a component: under 인버터 the heading already says whose it is.
  field(key, f) {
    const scale = key==='soc'?100:1, unit = key==='soc'?'%':f.unit;
    return this.numeric({label:f.label.replace(/^인버터 /,''), unit, key,
      value:tidy((this.setup.values[key] ?? f.value)*scale), base:tidy(f.value*scale), min:f.min*scale, max:f.max*scale,
      change:input=>{
        const v=input/scale;
        if (v===f.value) delete this.setup.values[key]; else this.setup.values[key]=v;
        this.changed();
        if (key==='mass' || key==='area') this.root.querySelector('.vdt-specs').replaceWith(this.aircraftSpecs());
      }});
  }
  facts(entries) {
    const dl=this.el('dl','vdt-facts');
    for (const [label,value] of entries) {
      const pair=this.el('div'), term=this.el('dt'); term.append(label);
      pair.append(term,this.el('dd','',value));dl.append(pair);
    }
    this.panel.append(dl);
  }
  // A number with its unit beside it. A value that differs from the package's own is marked, and the package's
  // value stands under it as the way back. `label` is a word or a node; answers the field, whose
  // `set(value, base)` shows another value in it.
  numeric({label, said, unit = '', value, base, min, max, key, change, word = '기본', tip = ''}) {
    const field=this.el('div','vdt-num'), caption=this.el('label','vdt-num__field'), name=this.el('span','vdt-num__label');
    name.append(label); if (tip) name.title = tip;
    said ??= (typeof label === 'string' ? label : label.textContent) + (unit ? ' ('+unit+')' : '');
    const box=this.el('span','vdt-num__box'), input=this.el('input','vdt-num__input');
    Object.assign(input,{type:'number',step:'any',required:true,min:String(min),max:String(max),value:String(value)});
    input.setAttribute('aria-label',said);
    input.dataset.field=key;
    box.append(input); if (unit) box.append(this.el('span','vdt-num__unit',unit));
    const reset=this.el('button','vdt-num__reset'); reset.type='button'; reset.title=word==='원값' ? '원값으로 되돌리기' : '기본값으로 되돌리기';
    let original=base;
    const paint=()=>{
      const differs=Number(input.value)!==original;
      field.dataset.changed=String(differs); reset.hidden=!differs;
      reset.replaceChildren(this.icon('undo',12),word+' '+pretty(original));
    };
    input.onchange=()=>{
      if (input.reportValidity()) {change(input.valueAsNumber);paint();}
      else this.note(said+' 입력 범위 '+min+' ~ '+max,true);
    };
    reset.onclick=()=>{input.value=String(original);change(original);paint();};
    field.set=(next,nextBase)=>{original=nextBase;input.value=String(next);paint();};
    caption.append(name,box); field.append(caption,reset); paint();
    return field;
  }
  changed() {
    this.savedName='';
    this.refreshLibrary();
    for (const id of Object.keys(this.badges)) this.paintBadge(id);
    this.note('편집본 변경');
    this.onChange();
  }
  // The tables of a section: which one is shown, its curve, and the one sample that can be changed.
  // `bar` is a row the choice of family joins when the section has one already.
  curves(grids, section, bar) {
    const form=this.el('div','vdt-curve'); this.panel.append(form);
    const view=this.views[section]??={};
    const groups=coefficientFamilies(grids), present=Object.keys(familyNames).filter(id=>groups[id].length);
    if (!Object.hasOwn(grids,view.curve)) view.curve=null;
    if (view.curve) view.family=present.find(id=>groups[id].includes(view.curve));
    if (!present.includes(view.family)) view.family=present[0];
    const family=view.family, keys=groups[family];
    const choose = (field, id) => {
      if (view[field] === id || !this.validate()) return;
      if (field !== 'curve') view.curve = null;
      view[field] = id;
      this.redraw(section);
      const attr = field === 'curve' ? 'curve' : 'value';
      const selected = [...this.panel.querySelectorAll('button')].find(button => button.dataset[attr] === id);
      selected?.focus({preventScroll:true});
    };
    if (present.length>1) {
      const seg=this.seg('계수 종류',present.map(id=>[id,familyNames[id]]),family,id=>choose('family',id));
      if (bar) bar.append(seg); else form.append(seg);
    }
    const edit=(key,cell,original)=>value=>{
      const changes=this.setup.edits[key]??={};
      if (value===original) delete changes[cell]; else changes[cell]=value;
      if (!Object.keys(changes).length) delete this.setup.edits[key];
      this.changed();
    };
    if (family==='rate') {
      // Single numbers: all of them at once.
      const fields=this.el('div','vdt-fields');
      for (const key of keys) {
        const original=grids[key].values[0][0], [axis]=key.split('_'), rate=rates[key.at(-1)];
        fields.append(this.numeric({label:this.symbol(key), said:key, key:'coefficient', word:'원값',
          tip:rate && names[axis.slice(0,2)] ? rate+'에 대한 '+names[axis.slice(0,2)]+' 미계수' : '',
          value:this.setup.edits[key]?.['0,0']??original, base:original, min:-10000, max:10000, change:edit(key,'0,0',original)}));
      }
      form.append(fields); return;
    }
    // A deflection table belongs to one surface: the surface first, then its coefficients.
    let shown=keys;
    const surfaceOf=key=>key.split('_')[1], known=Object.keys(surfaces);
    const owned=[...new Set(keys.map(surfaceOf))].sort((a,b)=>(known.indexOf(a)+1||99)-(known.indexOf(b)+1||99));
    const picker=this.el('div','vdt-coefs');
    if (family==='surface' && owned.length>1) {
      if (view.curve) view.surface=surfaceOf(view.curve);
      if (!owned.includes(view.surface)) view.surface=owned[0];
      shown=keys.filter(key=>surfaceOf(key)===view.surface);
      const seg=this.seg('조종면',owned.map(id=>[id,surfaces[id]??id]),view.surface,id=>choose('surface',id));
      if (bar) bar.append(seg); else picker.append(seg);
    }
    const key=shown.includes(view.curve)?view.curve:shown[0], g=grids[key];
    if (view.cursor!==key) {view.cursor=key;view.row=nearestZero(g.rows);view.col=nearestZero(g.columns);}
    view.curve=key;
    if (shown.length>1) {
      for (const each of shown) {
        const b=this.el('button','vdt-coef'); b.type='button'; b.dataset.curve=each;
        b.append(this.symbol(each),this.el('span','',tables[each]??names[each.split('_')[0]]??''));
        b.setAttribute('aria-pressed',String(each===key));
        b.onclick=()=>choose('curve',each);
        picker.append(b);
      }
    }
    if (picker.children.length) form.append(picker);
    const labels=curveAxes(section,key,g), battery=key==='V_oc';
    const original=()=>g.values[view.row][view.col], cell=()=>view.row+','+view.col;
    const figure=this.el('figure','vdt-chart'), top=this.el('figcaption','vdt-chart__head');
    top.append(this.el('strong','',labels.y));
    const canvas=this.el('canvas'); canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label',labels.y+' 곡선, '+labels.x+' '+g.rows[0]+' ~ '+g.rows.at(-1));
    figure.append(top,canvas); form.append(figure);
    const plot=coefficientPlot(canvas,g,labels,{column:view.col,row:view.row,changes:this.setup.edits[key]},i=>{view.row=i;sync();});
    this.plot=plot;
    const rowSelect=this.select(labels.x,g.rows.map((t,i)=>[i,String(t)]),view.row,i=>{view.row=Number(i);sync();});
    const value=this.numeric({label:battery?'셀 전압':'계수값', unit:battery?'V':'', key:'coefficient', word:'원값',
      value:this.setup.edits[key]?.[cell()]??original(), base:original(), min:-10000, max:10000,
      change:next=>{edit(key,cell(),original())(next);plot.show({changes:this.setup.edits[key]});}});
    // Another column or another sample: the curve and the two fields follow, nothing is built again.
    const sync=()=>{
      plot.show({column:view.col,row:view.row});
      rowSelect.querySelector('select').value=String(view.row);
      value.set(this.setup.edits[key]?.[cell()]??original(),original());
    };
    if (g.columns.length>1) {
      const name=section==='aero'?'옆미끄럼각 β':'블레이드 피치';
      const slide=this.el('label','vdt-slide',name), range=this.el('input'), now=this.el('output','',g.columns[view.col]+'°');
      Object.assign(range,{type:'range',min:'0',max:String(g.columns.length-1),step:'1',value:String(view.col)});
      range.setAttribute('aria-valuetext',g.columns[view.col]+'°');
      range.oninput=()=>{
        view.col=Number(range.value); now.textContent=g.columns[view.col]+'°';
        range.setAttribute('aria-valuetext',now.textContent); sync();
      };
      slide.append(range,now); top.append(slide);
    }
    const point=this.el('div','vdt-point');
    point.append(rowSelect,value); form.append(point);
  }
  exportDb() {
    const db=clone(this.db);
    for (const [key,changes] of Object.entries(this.setup.edits)) {
      if (!Object.hasOwn(db.coefficients,key)) continue;
      for (const [cell,value] of Object.entries(changes)) {
        const [row,col]=cell.split(',');db.coefficients[key].values[row][col]=value;
      }
    }
    this.download(db,this.model+'-aerodb.json');
  }
  deactivate() {
    if (!this.active) return;
    this.active=false;this.generation++;this.busy=this.content.inert=false;this.abort.abort();
    this.asked?.close();
    this.plot?.stop();this.plot=null;this.panel=null;this.note();
  }
  destroy() {this.deactivate();this.root.remove();}
}
