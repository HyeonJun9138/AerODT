// What a mission is made of and what follows from what: an aircraft, a start, a destination or none, and who flies it.
// The last choice stands and the others follow it, so nothing impossible is ever left standing; what the chosen things do
// not allow is said by `limits`, in the words a person reads when he comes near it. No page and no request in here.
export const HOME_PORT = 'vertiport_vp002';
const FIRST_CRAFT = 'kp2a';
export const CONTROLS = ['manual', 'auto', 'together'];
export const CONTROL_NAMES = {manual: '직접', auto: '자동', together: '함께'};
export const PLAN_WIND_MAX = 12, FREE_WIND_MAX = 15;
const START = Object.freeze({craft: FIRST_CRAFT, name: null, from: HOME_PORT, to: null, control: null, passengers: null});

// The aircraft of a mission, one list out of the shelf's groups and the planned flight's own list.
// groups: flight_choices.js; planned: single_flight_aircraft.js plannedAircraft().
const GROUPS = [['aam', 'AAM'], ['lab', '내 설계'], ['vertical', '드론'], ['runway', '고정익'], ['concept', '개념 기체']];
export const craftKey = item => item.modelId + (item.exterior && item.exterior !== 'wheels' ? ':' + item.exterior : '');
export function craftList(groups = [], planned = null) {
  const rows = [], plans = new Map((planned ?? []).map(row => [row.plan, row]));
  for (const {id, items} of groups) for (const item of items) {
    // Until the planned flight's list is read an aircraft counts as one of it; afterwards the list says so.
    const plan = item.plan && (!planned || plans.has(item.plan)) ? item.plan : null;
    rows.push({key: craftKey(item), name: item.name, group: id, item, plan, vdt: item.vdt ?? null, owned: id === 'lab',
      preview: item.preview, row: plans.get(plan) ?? null, homeOnly: Boolean(item.homeOnly), keywords: item.keywords ?? ''});
  }
  const shown = new Set(rows.map(row => row.plan).filter(Boolean));
  for (const row of planned ?? []) if (!shown.has(row.plan) && !row.owned) {
    rows.push({key: row.key, name: row.name, group: 'concept', item: null, plan: row.plan, vdt: null, owned: false, preview: row.preview, row, homeOnly: false, keywords: row.key});
  }
  return rows;
}
export const craftGroups = list => GROUPS.map(([id, label]) => ({id, label, rows: list.filter(row => row.group === id)})).filter(group => group.rows.length);

// The world a mission is chosen in.
//   crafts: craftList(); places: [{id, name, port, longitude, latitude}]; reach: {placeId: [placeId]}; home: the runway field
export class MissionRules {
  constructor({crafts = [], places = [], reach = {}, home = null} = {}) {
    Object.assign(this, {crafts, places, reach, home: home ?? places[0]?.id ?? null});
    this.byKey = new Map(crafts.map(row => [row.key, row])); this.byId = new Map(places.map(place => [place.id, place]));
  }
  craft(draft) {
    return this.byKey.get(draft.craft) ?? this.crafts.find(row => draft.name && row.name === draft.name) ?? this.crafts.find(row => row.item?.modelId === draft.craft)
      ?? this.byKey.get(FIRST_CRAFT) ?? this.crafts[0] ?? null;
  }
  joined(from, to) {return Boolean(this.reach[from]?.includes(to));}
  ports() {return this.places.filter(place => this.reach[place.id]?.length);}
  // Everything put in order: `last` is what a person has just chosen, and it is kept.
  settle(draft, last = 'craft') {
    const next = {...START, ...draft};
    // Together is flown with the KP-2A line only: whoever chooses it gets one.
    if (next.control === 'together' && last === 'control' && !this.craft(next)?.vdt) next.craft = this.crafts.find(row => row.vdt)?.key ?? next.craft;
    const craft = this.craft(next);
    if (!craft) return next;
    next.craft = craft.key; next.name = craft.owned ? craft.name : null;
    if (!this.byId.has(next.from)) next.from = this.byId.has(HOME_PORT) ? HOME_PORT : this.places[0]?.id ?? null;
    if (next.to && (!craft.plan || !this.byId.has(next.to))) next.to = null;
    if (next.control === 'together' && last !== 'to' && last !== 'from' && craft.vdt) {next.to = null; next.from = HOME_PORT;}
    if (next.control === 'together' && (!craft.vdt || next.to || next.from !== HOME_PORT)) next.control = null;
    if (craft.homeOnly) next.from = this.home;
    // A destination needs a start that is joined to it. When the destination was chosen last, the start goes to the nearest
    // vertiport that leads there; otherwise the destination goes.
    if (next.to && !this.joined(next.from, next.to)) {
      if (last === 'to') next.from = this.nearest(next.from, id => this.joined(id, next.to)); else next.to = null;
      if (!next.from) next.from = HOME_PORT;
    }
    // A concept aircraft flies planned flights only, and those begin at a vertiport.
    if (!craft.item && !this.reach[next.from]?.length) next.from = this.nearest(next.from, id => this.reach[id]?.length) ?? next.from;
    if (next.control === 'auto' && !craft.plan) next.control = null;
    if (next.control === 'manual' && craft.owned && next.to) next.control = null;
    if (next.passengers !== null) next.passengers = Math.max(0, Math.min(this.seats(craft) ?? 0, Math.round(next.passengers) || 0));
    return next;
  }
  // A destination that comes makes the flight fly itself, one that goes gives it back to the hand; who flies it can be
  // chosen after that. What an aircraft cannot do is kept, and comes back with the next one that can, until a place or
  // the control is chosen anew.
  change(draft, change) {
    const {kept, ...rest} = draft, craft = 'craft' in change, start = craft ? {...rest, ...kept} : rest;
    const flips = 'to' in change && Boolean(change.to) !== Boolean(start.to);
    const next = this.settle({...start, ...(flips ? {control: null} : {}), ...change}, Object.keys(change)[0]), {from, to, control} = start;
    if (craft && (to && !next.to || from !== next.from || control && !next.control)) next.kept = {from, to, control};
    else if ('passengers' in change && kept) next.kept = kept;
    return next;
  }
  // What had to go or to move for a choice, in words, with the field it is about; null when everything stayed.
  moved(before, after, change) {
    if ('craft' in change && before.kept && !after.kept) return null;
    const was = this.read(before), now = this.read(after), {craft} = now, out = [], shared = change.control === 'together';
    if (!('craft' in change) && was.craft?.key !== craft?.key) out.push(['craft', '기체 변경: ' + craft.name]);
    if (!('from' in change) && !('to' in change) && was.from?.id !== now.from?.id) out.push(['from', '출발 변경: ' + now.from.name]);
    if (!('to' in change) && was.to && !now.to) out.push(['to', '도착 비움: ' + (shared ? '함께 비행은 자유 비행' : now.limits.to || now.from.name + '에서 가는 항로 없음')]);
    if (!('passengers' in change) && was.passengers && now.passengers !== null && now.passengers < was.passengers) out.push(['craft', `승객 ${now.passengers}명으로 변경: 정원`]);
    return out.length ? {field: out[0][0], text: out.map(([, text]) => text).join(', ')} : null;
  }
  // Which end the next place on the map is for: the destination, where the start leads to one.
  aim(draft) {return this.limits(this.craft(draft), draft).to || !this.reach[draft.from]?.length ? 'from' : 'to';}
  nearest(id, fits) {
    const at = this.byId.get(id); let best = null, least = Infinity;
    for (const place of this.places) if (fits(place.id)) {
      const far = at ? Math.hypot((place.longitude - at.longitude) * .79, place.latitude - at.latitude) : 0;
      if (far < least) {least = far; best = place.id;}
    }
    return best;
  }
  seats(craft) {return Number.isFinite(craft?.row?.capacity) ? craft.row.capacity : craft?.plan ? 4 : null;}
  // What the choices come to.
  read(draft) {
    const craft = this.craft(draft), concept = craft && !craft.item;
    const control = draft.control ?? (draft.to || concept ? 'auto' : 'manual');
    const way = control === 'together' ? 'together' : draft.to || control === 'auto' || concept ? 'plan' : 'free';
    const calm = way === 'plan' && control === 'auto' && ['kp2a', 'kp2a_skid'].includes(craft?.plan);
    // Passengers sit down at a stand, and only vertiports have one.
    const seats = craft && ['aam', 'lab', 'concept'].includes(craft.group) && this.reach[draft.from] ? this.seats(craft) : null;
    const passengers = seats === null ? null : Math.min(draft.passengers ?? 0, seats);
    return {craft, from: this.byId.get(draft.from) ?? null, to: this.byId.get(draft.to) ?? null, control, way, calm, seats, passengers,
      begins: seats === null ? '' : way === 'together' ? '주기장에서 출발' : passengers ? '주기장에서 탑승' : 'FATO에서 바로 이륙', windMax: way === 'plan' ? PLAN_WIND_MAX : FREE_WIND_MAX,
      missing: way === 'plan' && !draft.to ? {field: 'to', text: '도착 선택'} : null, limits: this.limits(craft, draft)};
  }
  // Why something cannot be chosen now; an empty word means that it can.
  limits(craft, draft) {
    const name = craft?.name ?? '', only = craft?.owned ? '계획 비행을 지원하지 않는 설계' : name + ' 자유 비행 전용';
    return {
      to: craft && !craft.plan ? only : '',
      from: id => craft?.homeOnly && id !== this.home ? '고정익은 ' + (this.byId.get(this.home)?.name ?? '') + ' 출발 전용'
        : craft && !craft.item && !this.reach[id]?.length ? '개념 기체는 계획 비행만' : '',
      manual: craft?.owned && draft.to ? '내 설계의 계획 비행은 자동만' : '',
      auto: craft && !craft.plan ? only : '',
      together: this.crafts.some(row => row.vdt) ? '' : 'KP-2A, KP-2A 스키드 전용',
    };
  }
}

// The request a planned flight is asked with. It always says its own weather, also when that is none.
export function planRequest({craft, from, to, control, passengers}, weather) {
  return {visual_asset_id: craft.plan, from_vertiport: portId(from.id), to_vertiport: portId(to.id), passengers, flight_weather: weather,
    ...(control === 'manual' ? {control_mode: 'manual'} : {})};
}
export const portId = place => String(place).replace(/^vertiport_/, '').toUpperCase();
export const placeId = port => 'vertiport_' + String(port).toLowerCase();

// ---- What was chosen last in this browser. ------------------------------------------------------------------------
export const DRAFT_KEY = 'aerodt.mission.v1';
export function readStored(storage, key, other = null) {
  try {return JSON.parse(storage?.getItem(key) ?? 'null') ?? other;} catch {return other;}
}
export function store(storage, key, value) {try {storage?.setItem(key, JSON.stringify(value));} catch { /* not kept */ }}
