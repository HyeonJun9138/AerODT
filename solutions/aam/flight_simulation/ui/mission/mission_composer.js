// The one bar a mission is put together in: 기체 with its passengers, 출발, 도착, 조종, 날씨 and
// 비행 시작. A field opens one list over it, 조종 is chosen where it stands. The outlined end is the one the next place on the map fills.
// It holds no choice of its own: the page tells it what stands (paint) and hears what was chosen (onChange).
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {button, busy, closeMenu, empty, enable, openMenu, PHONE, searchField, segmented, tiles} from '../../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {made, meant, rank} from '../../../../../platform/web/shell/command_palette.js';
import {CONTROLS, CONTROL_NAMES, craftGroups} from './mission_rules.js';

export const PLACE_GROUPS = [['seoul', '수도권'], ['ulsan', '울산'], ['field', '비행장과 서울 명소']];
// What a word finds in a list, as the search of the program finds it: also by first sounds (ㄱㅎㅁ), on the other keyboard and
// with a slip of the finger.
export function findItems(items, word) {
  if (!word.trim()) return items;
  const rows = items.map(item => ({...made('', '', item.label, {keywords: item.words}), item})), found = rank(rows, word);
  return (found.length ? found : meant(rows, word)).map(row => row.item);
}

export class MissionComposer {
  // weather: {node(): the rows of time, weather and wind, words(): what stands, refresh()}. together: {label, max, value,
  // remember, summary(stop)} of flight_choices.js. onChange({craft|from|to|control|passengers: …}), onSwap(), onAim(end),
  // onInvite(), onStart().
  constructor({document, window, host, weather, onChange, onSwap, onAim, onInvite, onStart}) {
    Object.assign(this, {document, window, host, weather, onChange, onSwap, onAim, onInvite, onStart});
    const el = this.el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    this.fields = new Map(); this.people = el('b', {}); this.crew = el('span', {class: 'ms-field__more'}, el('small', {text: '승객'}), this.people);
    this.sky = el('span', {class: 'ms-sky', 'aria-hidden': 'true'}); this.airs = ['시간대', '날씨', '바람'].map(label => {const value = el('b', {}); return {value, node: el('span', {class: 'ms-field__part'}, el('small', {text: label}), value)};});
    const field = (id, label, lead) => {
      const value = el('b', {}), node = el('button', {type: 'button', class: 'ms-field', 'data-field': id, 'aria-haspopup': 'menu'}, lead, el('span', {}, el('small', {text: label}), value));
      node.onclick = () => this.open(id);
      if (id === 'craft') node.append(this.crew);
      if (id === 'conditions') node.append(...this.airs.map(part => part.node));
      this.fields.set(id, {node, value, label, lead});
      return node;
    };
    this.photo = el('img', {class: 'ms-field__photo', alt: '', decoding: 'async'});
    this.swap = button(document, {label: '출발과 도착 바꾸기', icon: 'swap', iconOnly: true, press: () => onSwap()});
    this.swap.classList.add('ms-swap');
    this.clear = button(document, {label: '도착 비우기', icon: 'close', kind: 'bare', iconOnly: true, press: () => {this.fields.get('to').node.focus({preventScroll: true}); onChange({to: null});}});
    this.clear.classList.add('ms-clear');
    this.control = segmented(document, {items: CONTROLS.map(id => ({id, label: CONTROL_NAMES[id]})), value: 'manual', label: '조종', onChange: id => {onChange({control: id}); return false;}});
    this.with = this.makeTogether();
    this.start = button(document, {label: '비행 시작', icon: 'start', kind: 'main', size: 'l', press: () => onStart()});
    this.note = el('p', {class: 'ms-say', role: 'alert'}); this.note.hidden = true;
    this.root = el('div', {class: 'ms-composer', role: 'group', 'aria-label': '임무'}, this.note, this.with.root,
      field('craft', '기체', this.photo),
      el('div', {class: 'ms-leg'}, field('from', '출발', el('i', {class: 'ms-end', 'data-end': 'a', text: 'A'})), this.swap, field('to', '도착', el('i', {class: 'ms-end', 'data-end': 'b', text: 'B'})), this.clear),
      el('div', {class: 'ms-control'}, el('small', {text: '조종'}), this.control.root),
      field('conditions', '날씨', this.sky), this.start);
    host.append(this.root);
    // Enter in a field opens it; with Ctrl it starts the flight from wherever the hand is.
    this.root.addEventListener('keydown', event => {if (event.key === 'Enter' && event.ctrlKey) {event.preventDefault(); onStart();}});
  }
  set(id, text, more = '') {const {node, value, label} = this.fields.get(id); updateReadout(value, text); node.setAttribute('aria-label', [label, text, more].filter(Boolean).join(', '));}
  // state: mission_rules.js read(); world: {crafts, places, reach, taken: {count, capacity} | null}
  paint(state, world) {
    this.state = state; this.world = world;
    const {craft, from, to, control, passengers, limits} = state;
    if (craft?.preview && this.photo.getAttribute('src') !== craft.preview) this.photo.src = craft.preview;
    this.photo.hidden = !craft?.preview;
    const people = passengers === null ? '' : passengers ? `${passengers}명` : '없음'; this.crew.hidden = !people; updateReadout(this.people, people);
    this.set('craft', craft?.name ?? '', people && '승객 ' + people);
    const icon = this.weather.icon?.() ?? 'sun'; if (this.sky.dataset.icon !== icon) {this.sky.dataset.icon = icon; this.sky.replaceChildren(iconNode(this.document, icon, {size: 24, className: 'adt-icon'}));}
    this.set('from', from?.name ?? '출발 선택');
    this.set('to', to?.name ?? (state.missing?.field === 'to' ? '도착 선택' : '자유 비행'));
    this.set('conditions', this.weather.words().filter(Boolean).join(', '));
    this.weather.parts?.().forEach((text, i) => {const {node, value} = this.airs[i]; node.hidden = !text; updateReadout(value, text);});
    this.control.set(control);
    for (const id of CONTROLS) this.control.enable(id, !limits[id], limits[id]);
    this.with.paint(control === 'together', world);
    this.fields.get('to').node.dataset.empty = String(!to);
    enable(this.fields.get('to').node, !limits.to, limits.to);
    this.swap.hidden = !to; this.clear.hidden = !to;
    this.pop?.repaint?.();
  }
  aim(end) {for (const id of ['from', 'to']) this.fields.get(id).node.toggleAttribute('data-aim', id === end);}
  // `blocked`: why no flight can be started at all now.
  ready({missing = null, blocked = '', working = false}) {
    busy(this.start, working); enable(this.start, !blocked, blocked);
    // The next press opens the arrival list when the autopilot needs a route.
    const needPort = missing?.field === 'to' && !blocked;
    updateReadout(this.start.querySelector('.adt-btn__label'), needPort ? missing.text : '비행 시작');
    if (!blocked) this.start.title = '';
  }
  // What was refused, over the field it is about; 'info': what a choice has moved.
  say(text, field = null, tone = 'danger') {
    this.note.hidden = !text; this.note.textContent = text ?? ''; this.note.dataset.tone = tone;
    for (const [id, {node}] of this.fields) node.toggleAttribute('data-wrong', Boolean(text) && tone === 'danger' && id === field);
    const node = text && this.fields.get(field)?.node;
    this.note.style.setProperty('--at', node ? Math.max(0, node.getBoundingClientRect().left - this.root.getBoundingClientRect().left) + 'px' : '0px');
    this.note.toggleAttribute('data-end', Boolean(text) && !node);
  }
  open(id) {
    const {node, label} = this.fields.get(id);
    if (node.getAttribute('aria-disabled') === 'true') return;
    if (id === 'from' || id === 'to') this.onAim(id);
    const made = this['list_' + id]();
    this.pop = made;
    const beside = this.window.matchMedia('(max-height: 500px)').matches && !this.window.matchMedia(PHONE).matches;
    const menu = openMenu(node, [{title: label}, ...made.rows], {label, side: beside ? 'below' : 'above', className: 'ms-pop ms-pop--' + id, onClose: () => {if (this.pop === made) this.pop = null; made.leave?.();}});
    if (!menu) {this.pop = null; return;}
    // The hand of a phone finds the list, not the keyboard that a focused search field would bring up.
    const now = menu.root.querySelector('[aria-pressed="true"],[aria-checked="true"]');
    if (!this.window.matchMedia(PHONE).matches && made.search) made.search.input.focus({preventScroll: true});
    else if (made.search) (now ?? menu.root.querySelector('.adt-tile'))?.focus?.({preventScroll: true});
    now?.scrollIntoView?.({block: 'nearest'});
  }
  close() {closeMenu(false);}
  choose(change) {closeMenu(true); this.onChange(change);}

  // Groups of pictures under one search field. groups(): [{label, items}]
  gallery(groups, value, change, label, first = null) {
    // `first` stands over the search field and stays there with it.
    const {document, el} = this, box = el('div', {class: 'ms-groups'});
    const search = searchField(document, {label, onInput: () => paint()});
    const paint = () => {
      const found = [], hits = new Set(findItems(groups.flatMap(group => group.items), search.value));
      for (const {label: name, items} of groups) {
        const rows = items.filter(item => hits.has(item));
        if (rows.length) found.push(el('h3', {text: name}), tiles(document, {items: rows, value, label: name, onChange: id => {change(id);}}).root);
      }
      box.replaceChildren(...(found.length ? found : [empty(document, '검색 결과 없음')]));
    };
    paint();
    search.input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      const items = [...box.querySelectorAll('.adt-tile:not([aria-disabled="true"])')];
      if (event.key === 'Enter' && search.value && items.length) {event.preventDefault(); items[0].click();}
      if (event.key === 'ArrowDown' && items.length) {event.preventDefault(); event.stopPropagation(); items[0].focus();}
    });
    // The arrows go over the pictures as they stand: sideways one by one, up and down by a row.
    box.addEventListener('keydown', event => {
      const step = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0, ArrowUp: 0}[event.key];
      if (step === undefined) return;
      const all = [...box.querySelectorAll('button')], at = all.indexOf(document.activeElement);
      if (at < 0) return;
      event.preventDefault(); event.stopPropagation();
      let next = all[at + step];
      if (!step) {
        const here = all[at].getBoundingClientRect(), down = event.key === 'ArrowDown';
        const rows = all.map(node => [node, node.getBoundingClientRect()]).filter(([, box]) => down ? box.top > here.bottom - 4 : box.bottom < here.top + 4);
        next = rows.sort(([, a], [, b]) => Math.abs(a.top - here.top) - Math.abs(b.top - here.top) || Math.abs(a.left - here.left) - Math.abs(b.left - here.left))[0]?.[0];
        if (!next && !down) return search.input.focus();
      }
      next?.focus();
    });
    return {rows: [{node: el('div', {class: 'ms-pop__head'}, first, search.root)}, {node: box}], search};
  }
  list_craft() {
    const {document, el} = this;
    const groups = craftGroups(this.world.crafts).map(({label, rows}) => ({label, items: rows.map(row => ({id: row.key, label: row.name, image: row.preview, words: row.keywords}))}));
    const seats = el('div', {class: 'ms-line'}), say = el('small', {class: 'ms-begins'}), count = segmented(document, {label: '승객', onChange: id => this.onChange({passengers: Number(id)})});
    seats.append(el('span', {text: '승객'}), count.root, say);
    const repaint = () => {
      const {seats: free, passengers, begins} = this.state;
      seats.hidden = free === null;
      if (free === null) return;
      if (count.items.length !== free + 1) count.fill(Array.from({length: free + 1}, (_, i) => ({id: String(i), label: i ? String(i) : '없음'})));
      count.set(String(passengers)); updateReadout(say, begins);
    };
    repaint();
    return {...this.gallery(groups, this.state.craft?.key ?? null, key => this.choose({craft: key}), '기체 검색', seats), repaint};
  }
  places(fits, reason = () => '') {
    // The region on the map comes first.
    const {area} = this.world;
    return [...PLACE_GROUPS].sort((a, b) => (b[0] === area) - (a[0] === area)).map(([id, label]) => ({label, items: this.world.places.filter(place => place.region === id && fits(place)).map(place => {
      const why = reason(place.id);
      return {id: place.id, label: place.name, image: place.preview, words: place.words, disabled: Boolean(why), reason: why};
    })})).filter(group => group.items.length);
  }
  list_from() {return this.gallery(this.places(() => true, this.state.limits.from), this.state.from?.id ?? null, id => this.choose({from: id}), '장소 검색');}
  list_to() {
    const {from, to} = this.state, {reach} = this.world, ways = reach[from?.id];
    // From a place without routes any vertiport can be named: the start then goes to the one nearest to it.
    return this.gallery(this.places(place => ways?.length ? ways.includes(place.id) : reach[place.id]?.length), to?.id ?? null, id => this.choose({to: id}), '버티포트 검색');
  }
  // Beside 함께: the name the others read, who is there, and the address to send them.
  makeTogether() {
    const {document, el} = this, name = el('input', {class: 'adt-input', placeholder: '닉네임', 'aria-label': '닉네임', autocomplete: 'off', spellcheck: 'false'});
    const count = el('span', {class: 'ms-crowd', role: 'status'}), invite = button(document, {label: '초대 링크 복사', icon: 'link', kind: 'bare', press: () => this.onInvite(invite)});
    const root = el('div', {class: 'ms-together'}, name, count, invite); root.hidden = true;
    name.oninput = () => {const {together} = this.world; if (together) together.value = together.remember(name.value); this.say('');};
    return {root, paint: (on, {together, taken}) => {
      if (on && root.hidden && together) {name.maxLength = together.max; name.value = together.value ?? '';}
      root.hidden = !on;
      updateReadout(count, taken ? `접속 ${taken.count}명, 빈 주기장 ${Math.max(0, taken.capacity - taken.count)}곳` : '');
      count.title = (taken?.pilots ?? []).map(pilot => [pilot.nickname, pilot.gate && '주기장 ' + pilot.gate].filter(Boolean).join(' ')).join(', ');
    }};
  }
  list_conditions() {
    const box = this.el('div', {class: 'ms-conditions'}, this.weather.node());
    this.weather.refresh({max: this.state.windMax});
    return {rows: [{node: box}], repaint: () => this.weather.refresh({max: this.state.windMax}), leave: () => this.weather.release?.()};
  }
}
