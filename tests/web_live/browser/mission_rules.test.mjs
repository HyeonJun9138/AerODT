// 임무 생성: what follows from what is chosen, what is asked for, and what the map does with names and views.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {MissionRules, craftGroups, craftList, placeId, planRequest, portId} from '../../../solutions/aam/flight_simulation/ui/mission/mission_rules.js';
import {forecastOf, flownTimes, routeShape, wayOf} from '../../../solutions/aam/flight_simulation/ui/mission/mission_forecast.js';
import {areaOf, held, nameSides, onPicture, viewOf} from '../../../solutions/aam/flight_simulation/ui/mission/mission_map.js';
import {FLIGHT_LOG_MAX, flightLog, rememberFlight} from '../../../solutions/aam/flight_simulation/ui/mission/flight_log.js';
import {findItems, MissionComposer} from '../../../solutions/aam/flight_simulation/ui/mission/mission_composer.js';
import {fieldOf, MissionPage} from '../../../solutions/aam/flight_simulation/ui/mission/mission_page.js';
import {fakeDocument} from './fake_dom.mjs';
import {miniDocument} from './shell_dom.mjs';
import {ViewSettings} from '../../../platform/web/view_settings.js';
import {buildElement} from '../../../platform/web/dom_builder.js';
import {DEFAULT_SCENE_LOOK, SCENE_TIMES, SCENE_WEATHER, sceneLook} from '../../../visualization/web/scene_look.js';
import {AREAS} from '../../../solutions/aam/flight_simulation/ui/mission/maps/areas.js';

test('an empty destination distinguishes free flight from the next action in a planned flight', () => {
  const document = miniDocument();
  const panel = new MissionComposer({document, host: document.body, weather: {words: () => []}});
  const arrival = panel.fields.get('to').value, action = panel.start.querySelector('.adt-btn__label');
  for (const [control, to, missing, label, next] of [
    ['manual', null, null, '자유 비행', '비행 시작'],
    ['auto', null, {field: 'to', text: '도착 선택'}, '도착 선택', '도착 선택'],
    ['auto', {name: '여의도'}, null, '여의도', '비행 시작'],
  ]) {
    panel.paint({control, to, missing, limits: {}, passengers: null}, {});
    panel.ready({missing});
    assert.equal(arrival.textContent, label);
    assert.equal(action.textContent, next);
  }
});

test('mission wind buttons, direction, exact speed and the departure summary share one setting', () => {
  const view = new ViewSettings(), scene = {choices: {time: SCENE_TIMES, weather: SCENE_WEATHER}, normalize: sceneLook, defaults: DEFAULT_SCENE_LOOK};
  const weather = MissionPage.prototype.makeWeather.call({document: fakeDocument, view, service: {scene},
    el: (...args) => buildElement(fakeDocument, ...args)});
  const root = weather.node();
  root.querySelectorAll('button').find(b => b.getAttribute('data-wind-speed') === 'moderate').click();
  assert.equal(view.value.wind.speed, 6);
  const from = root.querySelector('select'), speed = root.querySelectorAll('input').find(i => i.getAttribute('data-wind-number') === 'speed');
  from.value = '90'; from.onchange();
  speed.value = '4.5'; speed.onchange();
  assert.equal(weather.words()[1], '동풍 4.5 m/s');
  root.querySelectorAll('button').find(b => b.getAttribute('data-wind-speed') === 'calm').click();
  assert.equal(weather.words()[1], '무풍');
});

const item = (modelId, name, extra = {}) => ({modelId, name, preview: `/p/${modelId}.webp`, task: {}, ...extra});
const crafts = craftList([
  {id: 'lab', items: [item('lab-1', '내 기체', {plan: 'lab-1'})]},
  {id: 'aam', items: [item('kp2a', 'KP-2A', {exterior: 'wheels', plan: 'kp2a', vdt: {id: 'kp2a_v04'}}), item('kp2a', 'KP-2A 스키드', {exterior: 'skid', plan: 'kp2a_skid', vdt: {id: 'kp2a_v04', exterior: 'skid'}}),
    item('joby_s4', 'Joby S4', {plan: 'joby_s4'}), item('volocity', 'VoloCity')]},
  {id: 'vertical', items: [item('camera', '카메라 드론')]}, {id: 'runway', items: [item('glider', '글라이더', {homeOnly: true})]},
], [{key: 'kp2a', plan: 'kp2a', name: 'KP-2A', capacity: 4}, {key: 'kp2a_skid', plan: 'kp2a_skid', name: 'KP-2A 스키드', capacity: 4}, {key: 'joby_s4', plan: 'joby_s4', name: 'Joby S4', capacity: 4},
  {key: 'lab-1', plan: 'lab-1', owned: true, name: '내 기체', capacity: 2}, {key: 'nasa_qsmr', plan: 'nasa_qsmr', name: 'NASA 저소음 단일주회전익', capacity: 6}]);
const place = (id, longitude, latitude, port = true) => ({id, name: id, longitude, latitude, port});
const [JAMSIL, YEOUIDO, ULSAN, OTHER, FIELD, PARK] = ['vertiport_vp002', 'vertiport_vp001', 'vertiport_vp022', 'vertiport_vp024', 'gwangnaru_rotor', 'olympic_park'];
const rules = new MissionRules({crafts, home: FIELD, reach: {[JAMSIL]: [YEOUIDO], [YEOUIDO]: [JAMSIL], [ULSAN]: [OTHER], [OTHER]: [ULSAN]},
  places: [place(JAMSIL, 127.0718, 37.5122), place(YEOUIDO, 126.9204, 37.5248), place(ULSAN, 129.1316, 35.5556), place(OTHER, 129.3095, 35.563), place(FIELD, 127.1194, 37.5473, false), place(PARK, 127.1164, 37.5186, false)]});
const first = rules.settle({});

test('a first visit has KP-2A at Jamsil, no destination and direct control: a free flight', () => {
  const state = rules.read(first);
  assert.deepEqual([state.craft.name, state.from.id, state.to, state.control, state.way, state.missing], ['KP-2A', JAMSIL, null, 'manual', 'free', null]);
});
test('a destination makes the flight fly itself, without one it is flown by hand; who flies can be chosen after that', () => {
  const planned = rules.change(first, {to: YEOUIDO}), manual = rules.change(planned, {control: 'manual'});
  assert.deepEqual((({way, control, windMax}) => [way, control, windMax])(rules.read(planned)), ['plan', 'auto', 12]);
  assert.deepEqual((({way, control, windMax}) => [way, control, windMax])(rules.read(manual)), ['plan', 'manual', 12]);
  assert.equal(rules.read(rules.change({...first, control: 'manual'}, {to: YEOUIDO})).control, 'auto');
  assert.deepEqual((({way, control}) => [way, control])(rules.read(rules.change(planned, {to: null}))), ['free', 'manual']);
  assert.equal(rules.read(rules.change(first, {control: 'auto'})).missing.field, 'to');
});
test('the next place on the map is a destination where the start leads to one, and a start otherwise', () => {
  assert.deepEqual([rules.aim(first), rules.aim({...first, from: PARK}), rules.aim({...first, craft: 'camera'})], ['to', 'from', 'from']);
});
test('without passengers a flight begins on the FATO, with them at the stand; a place without a stand asks for nobody', () => {
  const says = change => {const {passengers, begins} = rules.read(rules.change(first, change)); return [passengers, begins];};
  assert.deepEqual(says({}), [0, 'FATO에서 바로 이륙']); assert.deepEqual(says({passengers: 9}), [4, '주기장에서 탑승']);
  assert.deepEqual(says({control: 'together'}), [0, '주기장에서 출발']); assert.deepEqual(says({from: PARK}), [null, '']); assert.deepEqual(says({craft: 'camera'}), [null, '']);
});
test('flying together is at Jamsil without a destination, and only for the KP-2 line', () => {
  const planned = rules.change(first, {from: YEOUIDO, to: JAMSIL}), together = rules.change(planned, {control: 'together'});
  assert.deepEqual([together.from, together.to, rules.read(together).way], [JAMSIL, null, 'together']);
  assert.equal(rules.read(rules.change(together, {to: YEOUIDO})).way, 'plan');
  assert.equal(rules.read(rules.change(together, {from: YEOUIDO})).way, 'free');
  assert.equal(rules.read(rules.change(together, {craft: 'joby_s4'})).way, 'free');
  const joby = rules.change(rules.change(first, {craft: 'joby_s4'}), {to: YEOUIDO}), shared = rules.change(joby, {control: 'together'});
  assert.deepEqual([shared.craft, shared.to, rules.read(shared).way], ['kp2a', null, 'together'], 'whoever chooses it gets a KP-2A');
  assert.match(rules.moved(joby, shared, {control: 'together'}).text, /기체 변경: KP-2A, 도착 비움/);
  assert.equal(rules.read(rules.change(first, {craft: 'kp2a:skid'})).limits.together, '');
});
test('a drone takes the destination away, a runway aircraft also the start', () => {
  const planned = rules.change(first, {to: YEOUIDO}), drone = rules.change(planned, {craft: 'camera'}), glider = rules.change(planned, {craft: 'glider'});
  assert.deepEqual([drone.to, drone.from, rules.read(drone).way, rules.read(drone).passengers], [null, JAMSIL, 'free', null]);
  assert.deepEqual([glider.to, glider.from], [null, FIELD]);
  assert.match(rules.read(glider).limits.from(JAMSIL), /고정익/); assert.ok(rules.read(drone).limits.to); assert.ok(rules.read(drone).limits.auto);
});
test('what a choice takes away or moves is said, and nothing is said when all of it stays', () => {
  const planned = rules.change({...first, passengers: 4}, {to: YEOUIDO}), says = change => rules.moved(planned, rules.change(planned, change), change);
  assert.equal(says({craft: 'joby_s4'}), null); assert.equal(says({to: null}), null); assert.equal(says({control: 'manual'}), null);
  assert.match(says({craft: 'camera'}).text, /^도착 비움: 카메라 드론 자유 비행 전용$/);
  assert.match(says({craft: 'glider'}).text, /출발 변경.*도착 비움/); assert.match(says({from: ULSAN}).text, /항로 없음/); assert.match(says({craft: 'lab-1'}).text, /승객 2명/);
});
test('a destination comes back with the next aircraft that can fly there, until a place is chosen anew', () => {
  const planned = rules.change(first, {to: YEOUIDO}), glider = rules.change(rules.change(planned, {craft: 'camera'}), {craft: 'glider'}), back = rules.change(glider, {craft: 'joby_s4'});
  assert.deepEqual([back.from, back.to, rules.moved(glider, back, {craft: 'joby_s4'})], [JAMSIL, YEOUIDO, null]);
  assert.equal(rules.change(rules.change(rules.change(planned, {craft: 'camera'}), {from: PARK}), {craft: 'kp2a'}).to, null);
});
test('a place is found by its name, its first sounds, on the other keyboard and with a slip', () => {
  const items = [{label: '광화문', words: 'VP010'}, {label: '여의도', words: 'VP001'}, {label: '잠실', words: '잠실 한강공원'}], names = word => findItems(items, word).map(item => item.label);
  assert.deepEqual([names(''), names('광화'), names('ㅇㅇㄷ'), names('dudmleh'), names('vp001'), names('한강'), names('부산')].map(list => list.join()), ['광화문,여의도,잠실', '광화문', '여의도', '여의도', '여의도', '잠실', '']);
});
test('a concept aircraft waits for a destination and begins at a vertiport; an own design is not flown by hand on a route', () => {
  const concept = rules.change(rules.change(first, {from: PARK}), {craft: 'nasa_qsmr'}), state = rules.read(concept);
  assert.deepEqual([state.way, state.missing.field, state.from.id], ['plan', 'to', JAMSIL]);
  const own = rules.change(rules.change(rules.change(first, {craft: 'lab-1'}), {to: YEOUIDO}), {control: 'manual'});
  assert.equal(rules.read(own).control, 'auto'); assert.ok(rules.read(own).limits.manual);
  assert.equal(own.name, '내 기체');
});
test('a destination that the start does not lead to moves the start to the nearest vertiport that does', () => {
  assert.equal(rules.change({...first, from: PARK}, {to: YEOUIDO}).from, JAMSIL);
  assert.equal(rules.change({...first, to: YEOUIDO}, {from: ULSAN}).to, null);
});
test('a design saved again under another number is found by its name', () => {
  assert.equal(rules.craft({craft: 'lab-9', name: '내 기체'}).key, 'lab-1');
});
test('the request names the vertiports as the server does and is manual only when it is', () => {
  const state = rules.read(rules.change(first, {to: YEOUIDO}));
  assert.deepEqual(planRequest(state, undefined), {visual_asset_id: 'kp2a', from_vertiport: 'VP002', to_vertiport: 'VP001', passengers: 0, flight_weather: undefined});
  assert.equal(planRequest({...state, control: 'manual'}).control_mode, 'manual');
  assert.equal(portId(placeId('VP021')), 'VP021');
});
test('the aircraft stand in their groups, the concepts last and once', () => {
  assert.deepEqual(craftGroups(crafts).map(group => [group.label, group.rows.length]), [['AAM', 4], ['내 설계', 1], ['드론', 1], ['고정익', 1], ['개념 기체', 1]]);
  assert.equal(crafts.find(row => row.key === 'volocity').plan, null);
});
test('the browser remembers its last fifty flights, a record of the server once', () => {
  const kept = new Map(), window = {localStorage: {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value)}};
  assert.equal(rememberFlight({modelId: 'kp2a', seconds: 1, at: 5}, window), null, 'a flight that never left the ground');
  for (let at = 1; at <= FLIGHT_LOG_MAX + 5; at++) rememberFlight({modelId: 'kp2a', from: JAMSIL, seconds: 60, metres: 900, battery: 91.5, end: 'landed', at}, window);
  rememberFlight({way: 'plan', control: 'auto', modelId: 'kp2a', from: JAMSIL, to: YEOUIDO, seconds: 800, at: 100, runId: 'run_1'}, window);
  rememberFlight({way: 'plan', control: 'auto', modelId: 'kp2a', from: JAMSIL, to: YEOUIDO, seconds: 840, at: 101, runId: 'run_1'}, window);
  const rows = flightLog(window);
  assert.equal(rows.length, FLIGHT_LOG_MAX); assert.deepEqual([rows[0].seconds, rows[1].at, rows[1].metres], [840, FLIGHT_LOG_MAX + 5, 900]);
  assert.deepEqual(flightLog({localStorage: {getItem: () => '{broken'}}), []); assert.deepEqual(flightLog({get localStorage() {throw Error('off');}}), []);
});

// ---- the forecast -------------------------------------------------------------------------------------------------
const table = JSON.parse(readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/mission/flown_times.json', import.meta.url), 'utf8'));
const air = (stage, path, distance_m, duration_s) => ({stage, kind: 'air', path, distance_m, duration_s});
const plan = {departure: {vertiport: 'VP001', datum: 'deck:VP001', deck_height_m: 30}, arrival: {vertiport: 'VP002', datum: 'deck:VP002', deck_height_m: 35}, request: {battery_start_pct: 100}, legs: [
  {stage: 'gate_out', kind: 'ground', path: [[126.92, 37.524, 0, 'deck:VP001'], [126.921, 37.525, 0, 'deck:VP001']], distance_m: 146, duration_s: 186},
  air('takeoff', [[126.921, 37.525, 0, 'deck:VP001'], [126.921, 37.525, 30, 'deck:VP001']], 0, 11.8), air('climb', [[126.921, 37.525, 30, 'deck:VP001'], [126.93, 37.525, 304.8, 'agl']], 800, 17),
  air('cruise', [[126.93, 37.525, 304.8, 'agl'], [126.99, 37.515, 304.8, 'agl'], [127.05, 37.518, 304.8, 'agl']], 13507.9, 202), air('descent', [[127.05, 37.518, 304.8, 'agl'], [127.06, 37.518, 30, 'deck:VP002']], 800, 17),
  air('landing', [[127.06, 37.518, 30, 'deck:VP002'], [127.06, 37.518, 0, 'deck:VP002']], 0, 19.7), {stage: 'gate_in', kind: 'ground', path: [[127.06, 37.518, 0, 'deck:VP002'], [127.061, 37.518, 0, 'deck:VP002']], distance_m: 103, duration_s: 110},
  {stage: 'charge', kind: 'ground', path: [], distance_m: 0, duration_s: 75}]};
const power = {gate_out: 12, gate_in: 12, takeoff: 320, climb: 240, cruise: 130, descent: 110, landing: 300};
test('a route that was flown is timed by that flight, as the server flew it: 여의도 to 잠실 with KP-2A in twelve and a half minutes', () => {
  const flight = forecastOf(plan, {dynamics: 'kp2a', table, power, capacity_kwh: 110});
  assert.ok(Math.abs(flight.duration_s - 767.7) < 12, String(flight.duration_s)); assert.ok(Math.abs(flight.energy_kwh - 22.2) < .8, String(flight.energy_kwh)); assert.ok(Math.abs(flight.battery_pct - 79.77) < .8);
  const pad = forecastOf(plan, {dynamics: 'kp2a', table, power, capacity_kwh: 110, fromPad: true});
  assert.ok(Math.abs(flight.duration_s - pad.duration_s - 186 - 110) < 1e-6, 'from the take-off to the touchdown'); assert.equal(pad.battery_pct, flight.battery_pct); assert.deepEqual([pad.stages[0].stage, pad.stages.at(-1).stage], ['takeoff', 'landing']);
  assert.equal(flight.distance_m, 800 + 13507.9 + 800, 'the way through the air'); assert.equal(pad.distance_m, flight.distance_m);
  assert.equal(flight.stages.length, 7); assert.equal(flight.height[0][1], 30); assert.ok(flight.height.every(([t], i) => !i || t >= flight.height[i - 1][0]));
});
test('a route changed since is timed by the rule, and close to it', () => {
  const longer = structuredClone(plan); longer.legs[3].distance_m = 14500;
  const known = flownTimes(plan, 'kp2a', table), ruled = flownTimes(longer, 'kp2a', table);
  assert.notDeepEqual(known, ruled); assert.ok(Math.abs(known.reduce((a, b) => a + b) - ruled.reduce((a, b) => a + b)) < 130);
  assert.ok(routeShape(plan).turn > 5);
});
test('without a measured flight model there is a route and no time, energy or battery', () => {
  const flight = forecastOf(plan, {dynamics: null, table, power, capacity_kwh: 110});
  assert.deepEqual([flight.duration_s, flight.energy_kwh, flight.battery_pct], [null, null, null]); assert.ok(flight.distance_m > 15000);
  assert.ok(wayOf(plan).length > 5);
});

// ---- the map ------------------------------------------------------------------------------------------------------
test('the map never shows past its own edge, and a place stands where it lies', () => {
  const seoul = AREAS.seoul, frame = {width: 1300, height: 660}, view = viewOf([1000, 500, 1900, 900], frame, {left: 40, right: 40, top: 60, bottom: 100}, seoul);
  assert.ok(view.x <= 0 && view.y <= 0 && view.x + seoul.width * view.k >= frame.width - 1e-6 && view.y + seoul.height * view.k >= frame.height - 1e-6);
  assert.deepEqual(onPicture(seoul, seoul.west, seoul.north), [0, 0]);
  assert.equal(areaOf(127.07, 37.51), 'seoul'); assert.equal(areaOf(129.3, 35.5), 'ulsan'); assert.equal(areaOf(128, 36), null);
  assert.equal(held({k: .01, x: 50, y: 50}, frame, seoul).x, 0);
});
test('names do not lie on each other; one without a free side is left out, the more important one never', () => {
  const marks = [{id: 'a', x: 100, y: 100, r: 13, text: '잠실'}, {id: 'b', x: 130, y: 100, r: 7, text: '수서'}, {id: 'c', x: 104, y: 104, r: 5, text: '잠실 한강공원'}], sides = nameSides(marks);
  assert.ok(sides.has('a'));
  const boxes = [...sides].map(([id, {x, y, wide}]) => {const mark = marks.find(one => one.id === id); return [mark.x + x, mark.y + y - 8, mark.x + x + wide, mark.y + y + 8];});
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]);
});
test('a refusal is said at the field it is about', () => {
  assert.deepEqual(['탑승객 0명부터 4명', '항로 없음', '선택한 기체 없음', '빈 주기장 없음', '서버 오류'].map(fieldOf), ['conditions', 'to', 'craft', 'control', null]);
});

function missionInWind(craft, control = 'auto') {
  const view = new ViewSettings(), scene = {choices: {time: SCENE_TIMES, weather: SCENE_WEATHER}, normalize: sceneLook, defaults: DEFAULT_SCENE_LOOK};
  const state = rules.read(rules.settle({...first, craft: craft.key, to: YEOUIDO, control}));
  const page = Object.assign(Object.create(MissionPage.prototype), {document: fakeDocument, view, state, service: {scene},
    el: (...args) => buildElement(fakeDocument, ...args)});
  const weather = page.makeWeather(), root = weather.node();
  view.watch(() => weather.refresh({max: state.windMax}));
  weather.refresh({max: state.windMax});
  return {page, weather, root, view};
}
test('wind controls, map and departure agree for both KP-2As and every plannable aircraft', () => {
  const planned = crafts.filter(craft => craft.plan);
  for (const id of ['kp2a', 'kp2a_skid', 'joby_s4', 'lab-1', 'nasa_qsmr']) assert.ok(planned.some(c => c.plan === id));
  for (const craft of planned) {
    const {page, weather, root, view} = missionInWind(craft);
    assert.equal(page.state.control, 'auto');
    assert.equal(page.planned().visual_asset_id, craft.plan);
    const button = name => root.querySelectorAll('button').find(b => b.getAttribute('data-wind-speed') === name);
    assert.equal(button('strong').disabled, false, craft.plan);
    button('strong').click();
    const direction = root.querySelector('select');
    assert.equal(direction.disabled, false);
    direction.value = '90'; direction.onchange();
    assert.equal(weather.parts()[2], '동풍 9 m/s');
    assert.equal(page.sky().wind.from, 90);
    assert.equal(page.planned().flight_weather.wind_east_mps, -9);
    const profile = root.querySelectorAll('select')[1];
    assert.equal(profile.hidden, false);
    assert.equal(profile.value, 'steady');
    for (const kind of ['natural', 'gust', 'veer']) {
      profile.value = kind; profile.onchange();
      assert.equal(page.sky().wind.kind, kind);
      assert.equal(page.planned().wind_profile, kind);
      assert.equal(profile.value, kind);
    }
    view.set({wind: {speed: 14}});
    assert.equal(page.sky().wind.speed, 12);
    assert.equal(page.planned().flight_weather.wind_east_mps, -12);
    assert.equal(view.value.wind.speed, 14);
    const speed = root.querySelectorAll('input').find(n => n.getAttribute('data-wind-number') === 'speed');
    assert.equal(speed.max, '12');
    speed.value = '13'; speed.onchange();
    assert.equal(speed.value, '12');
    assert.equal(view.value.wind.speed, 14);
    button('calm').click();
    assert.equal(page.planned().flight_weather, undefined);
    assert.equal(page.planned().wind_profile, undefined);
    assert.equal(direction.disabled, true);
  }
});
test('a manual plan can depart in the same natural wind that can be selected in flight', () => {
  const {page, root} = missionInWind(crafts.find(c => c.plan === 'kp2a'), 'manual');
  const profile = root.querySelectorAll('select')[1];
  assert.equal(profile.hidden, false);
  root.querySelectorAll('button').find(b => b.getAttribute('data-wind-speed') === 'strong').click();
  profile.value = 'natural'; profile.onchange();
  assert.equal(page.planned().control_mode, 'manual');
  assert.equal(page.planned().wind_profile, 'natural');
});
test('random direction is chosen once per start, never by redraws, and released by an exact bearing', async () => {
  const {page, weather, root, view} = missionInWind(crafts.find(c => c.plan === 'kp2a'));
  const direction = root.querySelector('select');
  assert.ok(direction.disabled);
  view.set({wind: {speed: 6, from: 270}});
  direction.value = 'random'; direction.onchange();
  assert.equal(direction.value, 'random');
  assert.equal(weather.words()[1], '랜덤 6 m/s');
  const departures = [], draws = [.25, .5];
  Object.assign(page, {ready: true, composer: {close(){}, say(){}}, busy: () => false, paintStart(){},
    random: () => draws.shift(), startPlan: request => departures.push(request)});
  page.sky(); weather.parts(); weather.refresh({max: 12});
  assert.equal(draws.length, 2);
  await page.begin(); await page.begin();
  assert.equal(departures[0].flight_weather.wind_east_mps, -6);
  assert.equal(departures[1].flight_weather.wind_north_mps, 6);
  const bearing = root.querySelectorAll('input').find(n => n.getAttribute('data-wind-number') === 'from');
  bearing.value = '270'; bearing.onchange();
  assert.equal(weather.words()[1], '서풍 6 m/s');
  await page.begin();
  assert.equal(departures[2].flight_weather.wind_east_mps, 6);
});

test('map snowfall distinguishes powder, normal snow and the heavy end of the slider', () => {
  const {page, view} = missionInWind(crafts.find(c => c.plan === 'kp2a'));
  const much = (weather, amount) => {
    view.set({look: {weather, amount}});
    return page.sky().much;
  };
  const light = much('snow', .1), normal = much('snow', 1.8), heavy = much('snow', 6), maximum = much('snow', 15);
  assert.ok(light > 0 && light < .4);
  assert.equal(normal, 1);
  assert.ok(normal < heavy && heavy < maximum);
  assert.equal(much('rain', 12), 1);
  assert.equal(much('rain', 100), 1.4);
});

function missionSceneImports() {
  const three = new URL('../../../data/workspace/environment/visual_assets/node_modules/three/', import.meta.url);
  return registerHooks({resolve(id, context, next) {
    if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
    if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), three).href, context);
    if (id.startsWith('/visualization/')) return next(new URL('../../../visualization/web/' + id.slice(15), import.meta.url).href, context);
    return next(id, context);
  }});
}

test('map snow keeps travelling through a turn, a wind edit and a transition to rain', async () => {
  const hooks = missionSceneImports();
  try {
    const T = await import('three');
    const {MissionScene} = await import('../../../solutions/aam/flight_simulation/ui/mission/mission_scene.js');
    const shared = {tint: {value: new T.Vector3()}, haze: {}, cover: {}, white: {}, drift: {value: new T.Vector2()}};
    const map = Object.assign(Object.create(MissionScene.prototype), {
      document: {documentElement: {dataset: {}}}, land3: {shared}, view: {yaw: 0}, size: {width: 1280, height: 720},
      sky: {wind: {from: 270, speed: 6}}, flight: {over: new T.Scene(), shared: {time: {value: 3599}, unit: {value: 1}}},
      mood: {snow: 1, rain: 0, wind: 0, red: 1, green: 1, blue: 1}, goalMood: {snow: 1, rain: 0},
    });
    map.makeAir();
    const fall = map.falling.material.uniforms, travel = fall.snowTravel.value;
    map.blow(100);
    assert.ok(map.falling.visible && travel.x > 0 && travel.y < 0, 'a west wind carries flakes right and down');
    const before = travel.clone();
    map.view.yaw = Math.PI;
    map.flight.shared.time.value = 0;
    map.blow(0);
    assert.deepEqual(travel, before, 'a new heading never moves a flake without elapsed time');
    for (let i = 0; i < 30; i++) map.blow(32);
    assert.ok(travel.x < before.x && travel.y < before.y);
    map.sky.wind.from = 90;
    for (let i = 0; i < 50; i++) map.blow(32);
    assert.ok(travel.x > 0);
    map.goalMood = {snow: 0, rain: 1};
    map.blow(75);
    assert.ok(fall.rain.value > 0 && fall.snow.value > 0);
    const pause = travel.clone();
    map.still = true;
    map.blow(100);
    assert.ok(!map.falling.visible);
    assert.deepEqual(travel, pause);
    for (const mesh of [map.falling, map.wind]) {mesh.geometry.dispose(); mesh.material.dispose();}
  } finally {hooks.deregister();}
});

test('a mission aircraft keeps its screen span across wheel and pinch zoom, tilted views and flight heights', async () => {
  const hooks = missionSceneImports();
  try {
    const T = await import('three');
    const {MissionScene} = await import('../../../solutions/aam/flight_simulation/ui/mission/mission_scene.js');
    const {MissionFlight} = await import('../../../solutions/aam/flight_simulation/ui/mission/mission_flight.js');
    const flight = new MissionFlight();
    flight.rig = {high: .3, spins: [], tilts: []};
    const pose = {x: .2, y: 0, z: .1, floor: 0, heading: 0, pitch: 0, bank: 0, tilt: 0};
    const map = Object.assign(Object.create(MissionScene.prototype), {
      camera: new T.PerspectiveCamera(30), flight, seconds: 0, still: true, pose: () => pose, blow() {},
      renderer: {render() {}, clearDepth() {}}, land3: {levels: [], shared: {time: {}, reach: {}, fine: {}, tall: {}}},
    });
    for (const [width, height, expected] of [[3440, 1440, 72], [1508, 814, 72], [390, 844, 48], [844, 390, 48]]) {
      map.size = {width, height};
      for (const [d, tilt, yaw, altitude] of [[92, .72, 0, 0], [9, .9, .5, .4], [2.4, 1.2, -.6, .7]]) {
        pose.y = altitude;
        map.view = {x: 0, z: 0, d, tilt, yaw, ox: width * .1, oy: 12};
        map.put(map.camera, map.view);
        map.draw(0);
        const {position, scale} = flight.craft;
        const tip = new T.Vector3(scale.x, 0, 0).applyQuaternion(map.camera.quaternion).add(position);
        const pixels = (tip.project(map.camera).x - position.clone().project(map.camera).x) * width / 2;
        assert.ok(Math.abs(pixels - expected) < .01, `${width}×${height}, d=${d}, span ${pixels}px`);
      }
    }
    pose.y = 20;
    map.draw(0);
    assert.ok(!flight.craft.visible && !flight.shadow.visible && !flight.halo.visible);
    flight.dispose();
  } finally {hooks.deregister();}
});
