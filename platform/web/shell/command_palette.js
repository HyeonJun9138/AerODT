// Search (Ctrl K, and the sidebar's 검색): one field that goes to any page, aircraft, place or setting of the program.
//
// The pages are the sidebar's own rows (domains/workspace_tasks.js), so the two can never differ; the aircraft and the
// places are the ones 임무 생성 offers, read once when the window is first opened and kept. A page adds its own rows
// (`offerSearch`) while it is in sight. Everything is chosen through the one navigation (route.js go).
import {buildElement} from '../dom_builder.js';
import {dialogWindow, searchField} from '../design_system/parts.js';
import {directoryTasks, researchTasks, searchable, sidebarSections} from '../domains/workspace_tasks.js';
import {attachStyle} from './attach_style.js';
import {readHomeLanguage} from './home_language.js';
import {researchOpen} from './research_access.js';
import {iconNode} from './icons.js';
import {go} from './route.js';
import {openSettings} from './settings_window.js';

const STYLE = new URL('./windows.css', import.meta.url).href, SHOWN = 8, MISSION = '#/uam/flight_map/plan';
const GROUPS = [['here', '이 화면', 'This page'], ['page', '화면', 'Pages'], ['aircraft', '기체', 'Aircraft'], ['place', '장소', 'Places'], ['setting', '설정', 'Settings']];
const SETTINGS = [
  ['screen', 'monitor', '화면 설정', 'Display', '밝기 어둡게 밝게 다크 모드 테마 언어 영어 한국어 글자 크기 움직임 전체 화면 해상도 theme dark light mode brightness language english korean text size font motion full screen'],
  ['graphics', 'image', '그래픽 설정', 'Graphics', '화질 해상도 프레임 건물 지형 영상 quality resolution fps buildings terrain'],
  ['sound', 'sound', '소리 설정', 'Sound', '음량 볼륨 음소거 효과음 조작음 알림음 환경음 엔진음 로터 소음 volume mute audio effects ambience rotor engine'],
  ['control', 'yoke', '조종 설정', 'Controls', '조이스틱 감도 터치 키보드 단축키 게임패드 joystick keyboard shortcuts gamepad sensitivity'],
  ['about', 'info', '업데이트 내역', 'Updates', '버전 정보 version about'],
];
// What is done on a page, by its address: a person types the thing and not the name of the page. [Korean, English], each
// a list of phrases; the phrase that holds the word stands behind the name of the page.
const INSIDE = {
  '#/uam/flight_map/plan': [['조종석, 추적 시점', '이륙, 순항, 착륙', '날씨, 바람, 비, 밤', '뇌우, 천둥, 번개', '눈, 강설, 강수량', '승객 탑승', '자동 비행, 직접 조종', '함께 비행, 동시 접속', '출발지, 도착지', '배터리, 고도, 속도', '계기판, 시뮬레이션 시작', '드론, 헬기, 비행기'],
    ['Cockpit view, chase view', 'Takeoff, cruise, landing', 'Weather, wind, rain, night', 'Storm, thunder, lightning', 'Snow, precipitation', 'Passengers, boarding', 'Automatic flight, autopilot, fly by hand', 'Fly together, multiplayer', 'Origin, destination', 'Battery, altitude, speed', 'Instruments, start simulation', 'Drone, helicopter, airplane']],
  '#/uam/flight_map/records': [['다시 보기, 재생', '비행 그래프, 고도와 속도', '비행 비교', '충돌'], ['Replay, playback, history', 'Flight graphs, altitude and speed', 'Compare flights', 'Crash, collision']],
  '#/uam/design_analysis/operations_watch': [['지금 비행 중인 기체', '지연, 대기, 정시', '교통 지도, 레이더', '실제 기상'], ['Aircraft in flight now', 'Delay, late, on time', 'Traffic map, radar', 'Current weather']],
  '#/uam/design_analysis/operations/multi': [['시간표 생성, 스케줄', '하루 운항, 여러 기체', '승객 수요, 배정', '기체 구성, 편성', '배속, 운항 시작', '난수 번호'], ['Timetable, schedule', 'Whole day, many aircraft', 'Passenger demand', 'Fleet mix', 'Speed, start the day', 'Random number, seed']],
  '#/uam/design_analysis/operations/analysis': [['지연, 정시 도착률', '공중 대기, 대기 원인', '비행편 표, CSV, 엑셀', '통계, 그래프, 비교', '운항 기록'], ['Delay, on-time arrivals', 'Air hold, reasons of waits', 'Flight table, CSV, Excel, export', 'Statistics, graphs, compare', 'Records of days']],
  '#/uam/flight_design': [['날개, 주익, 동체, 로터', '형상 최적화', '제어기 조정, 게인, 튜닝', '비행 모델, 공력, 양력', '시험 비행, 성능', '배터리, 무게, 모터'], ['Wing, body, rotor, shape', 'Shape optimisation', 'Controller tuning, gain, autopilot', 'Flight model, aerodynamics, lift', 'Test flight, performance', 'Battery, weight, motor']],
  '#/uam/design_analysis/vertiport': [['FATO, 주기장, 이착륙장', '터미널, 게이트', '시간당 처리량', '충전'], ['FATO, stands, landing pad', 'Terminal, gate', 'Throughput per hour, capacity', 'Charging']],
  '#/uam/design_analysis/routes': [['경유지, 회랑, 노선', '비행 고도, 상승과 접근', '항로 교통량'], ['Waypoint, corridor', 'Flight altitude, climb and approach', 'Route traffic']],
  '#/uam/design_analysis/infrastructure': [['전파, 기지국, 안테나', '음영 구역'], ['Radio, antenna, signal, 5G', 'Shadow area']],
  '#/uam/design_analysis/psu': [['분리 간격, 충돌 회피', '착륙 순서, 대기 규칙', '관제사, PSU'], ['Separation, collision avoidance', 'Landing order, hold rule', 'Air traffic control, ATC, PSU']],
};
// Names of aircraft as they are said in Korean.
const SPOKEN = {joby_s4: '조비', volocity: '볼로시티 볼로콥터', projectairsim_airtaxi: '에어 택시 air taxi'};
// 'ㅂㅌㅍㅌ' finds 버티포트: the first consonant of every syllable.
const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
// Every syllable as the keys it is typed with: 버티포트 is 'qjxlvhxm'. A word typed on the English keyboard is then the
// same word, and a slip of the finger is one key.
const KEYS = ['r r s e e f a q q t t d w w c z x v g', 'k o i o j p u p h hk ho hl y n nj np nl b m ml l', '_ r r rt s sw sg e f fr fa fq ft fx fv fg a q qt t t d w c z x v g'].map(row => row.split(' '));
const SINGLE = Object.fromEntries([...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'].map((letter, at) => [letter, KEYS[0][at]]).concat([...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'].map((letter, at) => [letter, KEYS[1][at]])));
export const typed = text => [...String(text).toLowerCase()].map(letter => {
  const at = letter.charCodeAt(0) - 0xac00;
  return at >= 0 && at < 11172 ? KEYS[0][Math.floor(at / 588)] + KEYS[1][Math.floor(at % 588 / 28)] + (at % 28 ? KEYS[2][at % 28] : '') : SINGLE[letter] ?? letter;
}).join('').replace(/[^a-z0-9]/g, '');
// Fewest slips with which `text` begins with `word`.
export function slips(text, word) {
  let row = Array.from({length: text.length + 1}, (_, at) => at);
  for (let i = 1; i <= word.length; i++) {
    const next = [i];
    for (let j = 1; j <= text.length; j++) next[j] = Math.min(row[j - 1] + (word[i - 1] === text[j - 1] ? 0 : 1), row[j] + 1, next[j - 1] + 1);
    row = next;
  }
  return Math.min(...row);
}
export const initials = text => [...String(text)].map(letter => { const at = letter.charCodeAt(0) - 0xac00; return at >= 0 && at < 11172 ? INITIALS[Math.floor(at / 588)] : letter; }).join('');
export function matches(row, query) {
  return String(query).trim().split(/\s+/u).filter(Boolean).every(word => {
    const plain = searchable(word);
    // Letters of English count from the start of a word (rain is not in Trainer), Korean and numbers anywhere in one.
    return (/^[a-z]+$/.test(plain) ? row.starts.some(start => start.startsWith(plain)) : row.words.some(own => own.includes(plain)) || row.starts.some(start => start.startsWith(plain)))
      || /^[ㄱ-ㅎ]+$/u.test(word) && row.initials.includes(word);
  });
}
// A name that begins with what was typed stands before one that only holds it.
export function rank(rows, query) {
  const plain = searchable(query);
  if (!plain) return rows;
  const place = row => { const name = searchable(row.label); return name === plain ? 0 : name.startsWith(plain) ? 1 : name.includes(plain) || initials(name).startsWith(String(query).trim()) ? 2 : 3; };
  return rows.filter(row => matches(row, query)).map((row, index) => [row, place(row), index]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([row]) => row);
}
// What was probably meant, asked only when nothing holds the words as they were typed: the names with the fewest slips.
export function meant(rows, query) {
  const word = typed(query), allowed = word.length < 5 ? 0 : word.length < 9 ? 1 : 2;
  if (word.length < 3) return [];
  // The other keyboard first, then the names. A slip counts from the start of a word: letters scattered over a name are no word.
  const keys = rows.filter(row => row.starts.some(start => typed(start).startsWith(word)));
  if (keys.length) return keys;
  const near = rows.map(row => [row, Math.min(...parts(row.label).map((_, at, all) => slips(typed(all.slice(at).join('')), word)))]).filter(([, count]) => count <= allowed), least = Math.min(...near.map(([, count]) => count));
  return near.filter(([, count]) => count === least).map(([row]) => row);
}
const parts = text => String(text ?? '').split(/[\s,/_()\-‑–]+/u).map(searchable).filter(Boolean);
// words: every word a row is found by. starts: the same with what follows it in its phrase, so 다크모드 finds 다크 모드.
export const made = (group, id, label, props = {}) => {
  const inside = INSIDE[props.address] ?? [[], []], phrases = [label, props.note, props.keywords, ...inside.flat()].filter(Boolean).flatMap(text => String(text).split(',')).map(parts);
  return {...props, group, id, label, inside, words: phrases.flat(), starts: phrases.flatMap(words => words.map((_, at) => words.slice(at).join(''))), initials: initials(searchable(label))};
};
// Behind a page that was found by what is done on it stands that, not where the page is.
export function noteOf(row, query, english = false) {
  const words = String(query ?? '').trim().split(/\s+/u).filter(Boolean), name = made('', '', row.label);
  if (!words.length || !row.inside?.[0].length || matches(name, query) || row.note && matches(made('', '', row.note), query)) return row.note;
  const at = row.inside.map(list => list.findIndex(text => matches(made('', '', text), query))).find(index => index >= 0);
  return at === undefined ? row.note : row.inside[english ? 1 : 0][at];
}

const offered = new Map();
// A page's own rows: [{label, icon | image, note, keywords, press}], first of all, under 이 화면. null takes them back.
// A function is asked when the search opens, for rows that change all the time.
export function offerSearch(id, rows) { if (typeof rows === 'function' || rows?.length) offered.set(id, rows); else offered.delete(id); }

export class CommandPalette {
  constructor({document = globalThis.document, catalog = () => null, language = () => readHomeLanguage(), labOpen = researchOpen, fetch} = {}) {
    Object.assign(this, {document, catalog, language, labOpen, fetch, picked: null, rows: [], places: new Map()});
    void attachStyle(document, STYLE);
  }
  get isOpen() { return Boolean(this.window?.root.open); }
  say(ko, en) { return this.language() === 'en' ? en : ko; }
  pages() {
    const language = this.language(), catalog = this.catalog(), rows = [];
    for (const [place, name] of [['aam', 'AAM'], ['satellite', 'Satellite']]) for (const section of sidebarSections(catalog, place, language, {lab: true})) for (const row of section.rows)
      rows.push(made('page', row.key, row.label, {icon: row.icon, note: section.title ? `${name}, ${section.title}` : name, address: row.address, press: () => go(row.address)}));
    // The pages of 연구실 are named once its number has been given.
    if (this.labOpen()) for (const task of researchTasks(catalog, language))
      rows.push(made('page', task.key, task.label, {icon: task.icon, note: this.say('연구실', 'Research'), keywords: task.hint, press: () => go('#/' + task.key)}));
    rows.push(made('page', 'cinema', 'Cinema', {icon: 'camera', note: this.say('3D 모델 촬영 및 영상 제작', '3D models and video'), keywords: '시네마 촬영 사진 녹화 동영상 영상 3D 모델 라이브러리 photo picture film video record 3D model library', press: () => go('#/library/cinema')}));
    return [...[...offered].flatMap(([id, list]) => (typeof list === 'function' ? list() : list).map((row, index) => made('here', id + index, row.label, row))), ...rows];
  }
  settings() { return SETTINGS.map(([id, icon, ko, en, keywords]) => made('setting', id, this.say(ko, en), {icon, keywords: keywords + ' ' + ko + ' ' + en, press: () => void openSettings(id)})); }
  // The aircraft and the places, in the language of the moment.
  async choices() {
    const language = this.language(), catalog = this.catalog();
    if (!catalog) return [];
    const kept = this.places.get(language);
    if (kept) return kept;
    const read = (async () => {
      const {loadFlightChoices} = await import('../../../solutions/aam/flight_simulation/ui/flight_choices.js');
      const found = await loadFlightChoices(directoryTasks(catalog, 'drone', language), language, undefined, this.fetch);
      if (!found) return [];
      const concepts = await found.concepts?.().catch(() => []) ?? [], groups = [...found.groups, {label: found.conceptTitle, items: concepts}];
      return [...groups.flatMap(group => group.items.map(item => made('aircraft', [item.task?.item?.id, item.modelId, item.exterior].filter(Boolean).join('-'), item.name, {image: item.preview, note: group.label, keywords: [item.keywords, SPOKEN[item.modelId]].filter(Boolean).join(' '),
        press: () => go(MISSION, {modelId: item.modelId, exterior: item.exterior, name: item.name, preview: item.preview, modelUrl: item.modelUrl})}))),
      ...(found.places?.items ?? []).map(site => made('place', site.id, site.name, {image: site.preview, photo: true, note: site.area, keywords: [site.label, site.id, site.hint, site.vertiport].filter(Boolean).join(' '),
        icon: site.vertiport ? 'vertiport' : 'pad', press: () => go(MISSION, {site: site.id})}))];
    })().catch(() => []);
    this.places.set(language, read);
    // An answer that brought nothing is asked for again the next time.
    void read.then(rows => { if (!rows.length && this.places.get(language) === read) this.places.delete(language); });
    return read;
  }
  build() {
    const {document} = this;
    this.field = searchField(document, {label: this.say('화면, 기체, 장소, 설정', 'Pages, aircraft, places, settings'), onInput: () => this.paint()});
    this.list = buildElement(document, 'div', {class: 'search-list', role: 'listbox', id: 'search-list', 'aria-label': this.say('검색 결과', 'Results')});
    this.window = dialogWindow(document, {title: this.say('검색', 'Search'), id: 'search-window', className: 'search-window', onClose: () => { this.window.root.remove(); this.window = null; }});
    this.window.root.replaceChildren(this.field.root, this.list);
    this.window.root.setAttribute('data-language', 'keep');
    Object.entries({role: 'combobox', 'aria-controls': 'search-list', 'aria-expanded': 'true', 'aria-autocomplete': 'list'}).forEach(([name, value]) => this.field.input.setAttribute(name, value));
    // The field keeps the keyboard: the arrows move the mark through what was found.
    this.window.root.addEventListener('keydown', event => {
      const step = {ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5}[event.key];
      if (step) { event.preventDefault(); this.pick(this.rows.indexOf(this.picked) + step); }
      else if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); this.choose(this.picked); }
      else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyK') { event.preventDefault(); this.close(); }
    });
  }
  open(query = '') {
    if (this.isOpen) return this.window.root;
    this.build(); this.field.set(query); this.found = [...this.pages(), ...(this.read?.language === this.language() ? this.read.rows : []), ...this.settings()]; this.paint();
    this.window.open(); this.field.input.focus();
    const language = this.language();
    void this.choices().then(rows => { if (!rows.length || this.read?.rows === rows) return; this.read = {language, rows}; if (!this.window) return; this.found = [...this.pages(), ...rows, ...this.settings()]; this.paint(true); });
    return this.window.root;
  }
  close() { this.window?.close(); }
  paint(keep = false) {
    const {document} = this, query = this.field.value.trim(), before = keep ? this.picked?.group + '/' + this.picked?.id : null, english = this.language() === 'en';
    this.rows = []; this.nodes = new Map();
    const parts = [], near = query && !this.found.some(row => matches(row, query)) ? meant(this.found, query) : null;
    for (const [group, ko, en] of GROUPS) {
      const all = near ? near.filter(row => row.group === group) : rank(this.found.filter(row => row.group === group), query);
      // Before anything is typed: the pages, and a taste of the rest.
      const rows = query ? all.slice(0, group === 'page' ? 12 : SHOWN) : group === 'page' ? all : all.slice(0, 5);
      if (!rows.length) continue;
      parts.push(buildElement(document, 'h3', {text: english ? en : ko}));
      for (const row of rows) { const node = this.node(row); this.nodes.set(row, node); this.rows.push(row); parts.push(node); }
    }
    this.list.replaceChildren(...parts.length ? parts : [buildElement(document, 'p', {class: 'search-none', text: english ? 'No results' : '검색 결과 없음'})]);
    this.pick(Math.max(0, this.rows.findIndex(row => row.group + '/' + row.id === before)), keep);
  }
  node(row) {
    const {document} = this, mark = buildElement(document, 'span', {class: 'search-row__mark'}), note = noteOf(row, this.field.value, this.language() === 'en');
    const drawn = () => mark.replaceChildren(iconNode(document, row.icon ?? 'plane', {size: 18, className: 'adt-icon'}) ?? '');
    if (row.image) mark.append(buildElement(document, 'img', {src: row.image, alt: '', loading: 'lazy', decoding: 'async', 'data-photo': row.photo ? '' : null, onerror: drawn})); else drawn();
    return buildElement(document, 'button', {type: 'button', class: 'search-row', role: 'option', id: 'search-' + (row.group + '-' + row.id).replace(/[^\w-]/g, '_'), tabindex: '-1', 'data-group': row.group, 'aria-selected': 'false',
      onclick: () => this.choose(row), onpointermove: () => { if (this.picked !== row) this.pick(this.rows.indexOf(row), true); }},
    mark, buildElement(document, 'span', {class: 'search-row__name', text: row.label}), note ? buildElement(document, 'small', {text: note}) : null);
  }
  pick(at, still = false) {
    const row = this.rows[Math.max(0, Math.min(this.rows.length - 1, at))] ?? null;
    this.nodes.get(this.picked)?.setAttribute('aria-selected', 'false');
    this.picked = row;
    const node = this.nodes.get(row);
    if (!node) { this.field.input.removeAttribute('aria-activedescendant'); return; }
    node.setAttribute('aria-selected', 'true'); this.field.input.setAttribute('aria-activedescendant', node.id);
    if (this.rows[0] === row) this.list.scrollTop = 0; else if (!still) node.scrollIntoView({block: 'nearest'});
  }
  choose(row) { if (!row) return; this.close(); row.press(); }
}

let palette = null;
// Once for a page: what the search holds, and Ctrl K (Cmd K) anywhere in it.
export function installSearch({document = globalThis.document, ...options} = {}) {
  if (palette) return palette;
  palette = new CommandPalette({document, ...options});
  document.defaultView?.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing) return;
    if (event.code === 'Comma') { event.preventDefault(); void openSettings(); return; }
    // A window that waits for an answer keeps the keyboard; home, and search itself, do not.
    if (event.code !== 'KeyK' || [...document.querySelectorAll('dialog:modal')].some(node => node.id !== 'home')) return;
    event.preventDefault(); palette.open();
  }, true);
  return palette;
}
export const openSearch = query => (palette ?? installSearch()).open(typeof query === 'string' ? query : '');
