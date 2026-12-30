// 운용 시나리오 viewer, what stands on the globe in HTML (odt_scenario_overlay.js and odt_scenario_overlay.css):
// the pool made once, the words and attributes of a moment of the story, where a frame puts everything, the sides
// the stacks hang on, the rings, and the house rules of the sheet (build specification, sections 10.1, 10.2, 12.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {iconSvg} from '../../../platform/web/shell/icons.js';
import {NAMES, PLACES, PLANES, ROLES, SCENARIOS} from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js';
import {OdtScenarioOverlay, groundBox, growOfPlace, planeSpot, sidesOf, snap, tagSpot} from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_overlay.js';

const folder = new URL('../../../solutions/satellite/verification/ui/odt/scenario/', import.meta.url);
const source = readFileSync(new URL('odt_scenario_overlay.js', folder), 'utf8');
const css = readFileSync(new URL('odt_scenario_overlay.css', folder), 'utf8');
const tokens = readFileSync(new URL('../../../platform/web/design_system/tokens.css', import.meta.url), 'utf8');
// The model (P2) turns a scenario into display lists; the sweep over the eleven scenarios needs it, nothing else does.
const model = await import(new URL('odt_scenario_model.js', folder).href).catch(() => null);

// ---- a page of stand-in elements
// shell/icons.js puts an icon into a holder through innerHTML and hands back its first element; this element takes
// the markup as one child, so the test can see which icon went where.
class Element extends FakeElement {
  set innerHTML(markup) {
    this.children = [];
    const svg = /^<svg class="([^"]+)" width="(\d+)"/.exec(markup);
    if (!svg) return;
    const icon = new FakeElement('svg');
    icon.className = svg[1];
    icon.setAttribute('width', svg[2]);
    icon.markup = markup;
    this.append(icon);
  }
  get firstElementChild() { return this.children[0] ?? null; }
}
function page({ratio = 1, presses = []} = {}) {
  const made = [];
  const document = {createElement: tag => { const node = new Element(tag); made.push(node); return node; }, defaultView: {devicePixelRatio: ratio}};
  const host = new FakeElement('div');
  const overlay = new OdtScenarioOverlay({document, host, onPress: id => presses.push(id)}).mount();
  return {overlay, host, made, presses, root: host.children[0]};
}
const shown = element => { for (let at = element; at; at = at.parent) if (at.hidden) return false; return true; };
const nodeOf = (host, id) => host.querySelectorAll('.osc-node').find(node => node.getAttribute('data-node') === id);
const placeOf = (host, id) => host.querySelectorAll('.osc-place').find(place => place.getAttribute('data-place') === id);
const planeOf = (host, id) => host.querySelectorAll('.osc-plane').find(plane => plane.getAttribute('data-plane') === id);
const chipsOf = element => element.querySelectorAll('.osc-chip').filter(shown).map(chip => [chip.textContent, chip.getAttribute('data-type')]);
const notesOf = element => element.querySelectorAll('.osc-note').filter(shown).map(note => [note.textContent, note.getAttribute('data-tone')]);
const tagsOf = host => host.querySelectorAll('.osc-tag').filter(shown).map(tag => [tag.textContent, tag.getAttribute('data-tone')]);
const ringOf = (element, kind) => element.children.find(child => child.className === `osc-ring osc-ring--${kind}`);
const waveOf = element => element.children.find(child => child.className === 'osc-wave');

// ---- display lists of the form section 6.4 gives, written by hand
const PLANE = {A: 'P1', B: 'P1', C: 'P2', D: 'P2'};
const nodeEntry = (id, more = {}) => ({id, kind: id === 'X' ? 'rogue' : 'satellite', name: NAMES[id], role: ROLES[id] ?? '',
  plane: PLANE[id] ?? null, focus: false, label: null, chips: [], notes: [], pulse: null, ...more});
const placeEntry = (id, more = {}) => ({id, kind: PLACES[id].kind, name: NAMES[id], active: false, notes: [], pulse: null, ...more});
function scene({ids = ['A', 'B', 'C', 'D'], nodes = {}, places = {G: {}}, tags = [], card = null, call = null} = {}) {
  return {build: 1, inside: 2, kind: 'step', caption: {text: '', count: ''}, focus: null, shot: {kind: 'near', subject: []},
    nodes: ids.map(id => nodeEntry(id, nodes[id])), places: Object.entries(places).map(([id, more]) => placeEntry(id, more)),
    links: [], flow: [], beams: [], tokens: [], call, tags: tags.map(tag => ({from: 'A', to: 'B', along: 0.5, ...tag})), card, signature: ''};
}

// ---- frames: where the stage put everything, CSS px
// The view the pass opens with, wide, on 1400 x 800 with the left dock open (section 10.3, and 비정상 7 for X).
const OPENING = {A: {x: 859, y: 464}, B: {x: 810, y: 299}, C: {x: 935, y: 399}, D: {x: 876, y: 248}, X: {x: 711, y: 235}};
const FREE = {left: 348, top: 52, right: 1400, bottom: 668};
const PLACE_POINTS = {G: {x: 830, y: 404}, G2: {x: 818, y: 397}, T: {x: 821, y: 517}};
const TAG_POINTS = [{x: 835, y: 380}, {x: 897, y: 430}, {x: 860, y: 450}];
const frame = (more = {}) => ({nodes: OPENING, places: PLACE_POINTS, planes: {P1: {x: 880, y: 600}, P2: {x: 955, y: 540}}, tags: TAG_POINTS,
  pulses: {}, wave: null, free: FREE, ...more});

test('mount builds the pool once: two plane names, three places, five nodes, three tags, all hidden until placed', () => {
  const {overlay, host, made, root} = page();
  assert.equal(host.children.length, 1);
  assert.equal(root.className, 'osc-overlay');
  assert.deepEqual(root.children.map(child => child.className.split(' ')[0]),
    ['osc-plane', 'osc-plane', 'osc-place', 'osc-place', 'osc-place', 'osc-node', 'osc-node', 'osc-node', 'osc-node', 'osc-node', 'osc-tag', 'osc-tag', 'osc-tag']);
  // The plane names come from the data module.
  assert.deepEqual(PLANES.map(plane => [planeOf(host, plane.id).tagName, planeOf(host, plane.id).textContent]), [['SPAN', '궤도면 1'], ['SPAN', '궤도면 2']]);
  // The places: a station has the antenna sign, 촬영 지역 an empty mark; two pills and the name in the stack.
  for (const [id, kind] of [['G', 'station'], ['G2', 'station'], ['T', 'target']]) {
    const place = placeOf(host, id);
    assert.equal(place.tagName, 'DIV');
    assert.equal(place.getAttribute('data-kind'), kind);
    assert.deepEqual(place.children.map(child => child.className), ['osc-wave', 'osc-place__mark', 'osc-place__stack']);
    const sign = place.querySelector('.osc-place__mark');
    if (kind === 'station') {
      assert.equal(sign.children.length, 1);
      assert.equal(sign.children[0].markup, iconSvg('antenna', {size: 14}));
    } else assert.equal(sign.children.length, 0);
    const stack = place.querySelector('.osc-place__stack');
    assert.deepEqual(stack.children.map(child => child.className), ['osc-note', 'osc-note', 'osc-place__name']);
  }
  // The nodes: three rings, the wave, the stack with the plate, three pills and (A to D) the story card.
  for (const id of ['A', 'B', 'C', 'D', 'X']) {
    const node = nodeOf(host, id), rogue = id === 'X';
    assert.equal(node.tagName, 'DIV');
    assert.equal(node.getAttribute('data-kind'), rogue ? 'rogue' : 'satellite');
    assert.deepEqual(node.children.map(child => child.className),
      ['osc-ring osc-ring--focus', 'osc-ring osc-ring--state', 'osc-ring osc-ring--selected', 'osc-wave', 'osc-node__stack']);
    const stack = node.querySelector('.osc-node__stack');
    assert.deepEqual(stack.children.map(child => child.className),
      ['osc-plate', 'osc-note', 'osc-note', 'osc-note', ...(rogue ? [] : ['osc-card'])]);
    const plate = stack.children[0];
    assert.equal(plate.getAttribute('data-node'), id);
    if (rogue) {
      assert.equal(plate.tagName, 'DIV');
      assert.equal(plate.querySelector('.osc-plate__badge'), null);
      assert.equal(plate.getAttribute('aria-pressed'), null);
    } else {
      assert.equal(plate.tagName, 'BUTTON');
      assert.equal(plate.getAttribute('type'), 'button');
      assert.equal(plate.getAttribute('aria-pressed'), 'false');
      assert.equal(plate.querySelector('.osc-plate__badge').textContent, id);
    }
    // The label chip first, then three chips, in the plate's chip row.
    assert.equal(plate.querySelector('.osc-chips').querySelectorAll('.osc-chip').length, 4);
    if (!rogue) {
      const card = stack.querySelector('.osc-card');
      assert.deepEqual(card.children.map(child => child.className), ['osc-card__head', 'osc-card__body', 'osc-card__rows']);
      assert.deepEqual(card.children[0].children.map(child => child.className), ['osc-card__number', 'osc-card__title']);
      assert.equal(card.children[1].tagName, 'P');
      const rows = card.children[2];
      assert.equal(rows.tagName, 'UL');
      assert.equal(rows.children.length, 3);
      for (const row of rows.children) {
        assert.equal(row.tagName, 'LI');
        assert.equal(row.children[0].markup, iconSvg('check', {size: 14}));
        assert.equal(row.children[1].tagName, 'SPAN');
      }
    }
  }
  assert.ok(host.querySelectorAll('.osc-tag').every(tag => tag.tagName === 'SPAN' && tag.children.length === 1));
  // Nothing stands on the stage before a build wants it and a frame has put it.
  for (const kind of ['.osc-plane', '.osc-place', '.osc-node', '.osc-tag']) assert.ok(host.querySelectorAll(kind).every(item => item.hidden), kind);
  // Mounting again builds nothing more.
  const count = made.length;
  assert.equal(overlay.mount(), overlay);
  assert.equal(made.length, count);
  assert.equal(host.children.length, 1);
});

test('show and place create no element, whatever moment of the story they are given', () => {
  const {overlay, made, root} = page();
  const count = made.length, items = root.children.length;
  const moments = [
    scene(),
    scene({ids: ['A', 'B', 'C', 'D', 'X'], nodes: {B: {label: {text: '저장 모듈 이상', tone: 'fault'}, chips: [{text: '사본 1 못 씀', type: 'bad'}],
      notes: [{text: '재시작 → 복구 실패', tone: 'bad'}, {text: '장애 알림 (A2A)', tone: 'ask'}]}},
    places: {G: {active: true, notes: [{text: '수신, 서명 확인', tone: 'info'}]}, G2: {}, T: {}}, tags: [{text: '단절', tone: 'bad'}, {text: '차단', tone: 'bad'}],
    card: {anchor: 'B', kind: 'checks', number: null, head: '확인', body: '', rows: ['결과가 지상국에 도착', '사본 2개 유지 (B, C)', '서명 확인 통과']},
    call: {from: 'B', to: ['A', 'C', 'D'], arcs: true, beads: [], wave: 0.3}}),
    scene({ids: ['A'], places: {}, card: {anchor: 'A', kind: 'step', number: 1, head: '촬영, 선별', body: '영상 선별 AI가 고르고 중요도를 매김', rows: []}})];
  for (let round = 0; round < 3; round += 1) {
    for (const moment of moments) {
      overlay.show(moment, {selected: round === 1 ? 'C' : null});
      overlay.place(frame({pulses: {A: 0.2, G: 0.7}, wave: {id: 'B', p: 0.4}}));
      overlay.place(frame({nodes: {...OPENING, B: null}, tags: [null, null, null]}));
    }
  }
  assert.equal(made.length, count);
  assert.equal(root.children.length, items);
});

test('a plate shows the name, the role and the chips with their type, a fault or a warning first', () => {
  const {overlay, host} = page();
  overlay.show(scene({ids: ['A', 'B', 'C', 'D', 'X'], nodes: {
    A: {chips: [{text: '원본', type: 'original'}, {text: '보관 중', type: 'hold'}]},
    B: {label: {text: '저장 모듈 이상', tone: 'fault'}, chips: [{text: '사본 1 못 씀', type: 'bad'}]},
    C: {chips: [{text: '새 사본', type: 'new'}, {text: '로그', type: 'log'}, {text: '경보', type: 'alert'}]},
    D: {label: {text: '저장 92%', tone: 'warning'}}}}));
  overlay.place(frame());
  const plate = id => nodeOf(host, id).querySelector('.osc-plate');
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => [plate(id).querySelector('.osc-plate__name').textContent, plate(id).querySelector('.osc-plate__role').textContent]),
    [['위성 A', '촬영, 원본'], ['위성 B', '사본 1, 중계'], ['위성 C', '사본 2'], ['위성 D', '지상국 교신']]);
  assert.deepEqual(chipsOf(plate('A')), [['원본', 'original'], ['보관 중', 'hold']]);
  assert.deepEqual(chipsOf(plate('B')), [['저장 모듈 이상', 'fault'], ['사본 1 못 씀', 'bad']]);
  assert.deepEqual(chipsOf(plate('C')), [['새 사본', 'new'], ['로그', 'log'], ['경보', 'alert']]);
  assert.deepEqual(chipsOf(plate('D')), [['저장 92%', 'warning']]);
  // The broken ring of a fault or a warning, only round a node with a label.
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => [shown(ringOf(nodeOf(host, id), 'state')), ringOf(nodeOf(host, id), 'state').getAttribute('data-state')]),
    [[false, null], [true, 'fault'], [false, null], [true, 'warning']]);
  // 미확인 노드: the name only, no role, no chips.
  const rogue = plate('X');
  assert.equal(rogue.querySelector('.osc-plate__name').textContent, '미확인 노드');
  assert.equal(shown(rogue.querySelector('.osc-plate__role')), false);
  assert.equal(shown(rogue.querySelector('.osc-chips')), false);
  // The next moment: the fault is cleared, the chips change, a node without chips hides its row.
  overlay.show(scene({nodes: {A: {chips: []}, B: {chips: [{text: '사본 1 못 씀', type: 'bad'}]}, D: {label: {text: '노드 장애', tone: 'fault'}}}}));
  assert.equal(shown(plate('A').querySelector('.osc-chips')), false);
  assert.deepEqual(chipsOf(plate('B')), [['사본 1 못 씀', 'bad']]);
  assert.equal(shown(ringOf(nodeOf(host, 'B'), 'state')), false);
  assert.deepEqual(chipsOf(plate('D')), [['노드 장애', 'fault']]);
  assert.equal(ringOf(nodeOf(host, 'D'), 'state').getAttribute('data-state'), 'fault');
  // X is not in this build, so it stands nowhere, whatever point the frame gives it.
  overlay.place(frame());
  assert.equal(nodeOf(host, 'X').hidden, true);
});

test('pills keep their tone, the sender of a call is marked, places and tags take their words', () => {
  const {overlay, host} = page();
  overlay.show(scene({
    nodes: {B: {notes: [{text: '재시작 → 복구 실패', tone: 'bad'}, {text: '장애 알림 (A2A)', tone: 'ask'}]}},
    places: {G: {name: '지상국 1', active: true, notes: [{text: '수신, 서명 확인', tone: 'info'}]}, G2: {name: '지상국 2'}},
    tags: [{text: '단절', tone: 'bad'}, {text: '새 경로 A → C → D', tone: 'info'}],
    call: {from: 'B', to: ['A', 'C', 'D'], arcs: true, beads: [{to: 'A', along: 0.3}], wave: 0.2}}));
  overlay.place(frame());
  assert.deepEqual(notesOf(nodeOf(host, 'B')), [['재시작 → 복구 실패', 'bad'], ['장애 알림 (A2A)', 'ask']]);
  assert.deepEqual(notesOf(nodeOf(host, 'A')), []);
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => nodeOf(host, id).getAttribute('data-call')), [null, '', null, null]);
  const station = placeOf(host, 'G'), second = placeOf(host, 'G2');
  assert.equal(station.querySelector('.osc-place__name').textContent, '지상국 1');
  assert.equal(station.getAttribute('data-active'), '');
  assert.deepEqual(notesOf(station), [['수신, 서명 확인', 'info']]);
  assert.equal(second.querySelector('.osc-place__name').textContent, '지상국 2');
  assert.equal(second.getAttribute('data-active'), null);
  assert.equal(shown(placeOf(host, 'T')), false, '촬영 지역 is not in this scenario');
  assert.deepEqual(tagsOf(host), [['단절', 'bad'], ['새 경로 A → C → D', 'info']]);
  // The call is over, the station is quiet again, the tags change.
  overlay.show(scene({places: {G: {name: '지상국 1'}}, tags: [{text: '연결 실패', tone: 'bad'}]}));
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => nodeOf(host, id).getAttribute('data-call')), [null, null, null, null]);
  assert.deepEqual(notesOf(nodeOf(host, 'B')), []);
  assert.equal(station.getAttribute('data-active'), null);
  assert.deepEqual(tagsOf(host), [['연결 실패', 'bad']]);
});

test('the story card stands in the stack of its anchor only, with its number, its body or its checks', () => {
  const {overlay, host} = page();
  const cardOf = id => nodeOf(host, id).querySelector('.osc-card');
  const showing = () => ['A', 'B', 'C', 'D'].filter(id => shown(cardOf(id)));
  overlay.place(frame());
  overlay.show(scene({card: {anchor: 'C', kind: 'step', number: 3, head: '사본 2개 배치', body: '원본은 A, 사본은 B와 C (복제 수 2)', rows: []}}));
  overlay.place(frame());
  assert.deepEqual(showing(), ['C']);
  const step = cardOf('C');
  assert.equal(step.getAttribute('data-kind'), 'step');
  assert.equal(step.querySelector('.osc-card__number').textContent, '3');
  assert.equal(shown(step.querySelector('.osc-card__number')), true);
  assert.equal(step.querySelector('.osc-card__title').textContent, '사본 2개 배치');
  assert.equal(step.querySelector('.osc-card__body').textContent, '원본은 A, 사본은 B와 C (복제 수 2)');
  assert.equal(shown(step.querySelector('.osc-card__body')), true);
  assert.equal(shown(step.querySelector('.osc-card__rows')), false);
  // 확인: no number, no body, the checks with their icon.
  overlay.show(scene({card: {anchor: 'D', kind: 'checks', number: null, head: '확인', body: '', rows: ['결과가 지상국에 도착', '서명 확인 통과']}}));
  assert.deepEqual(showing(), ['D']);
  const checks = cardOf('D');
  assert.equal(checks.getAttribute('data-kind'), 'checks');
  assert.equal(shown(checks.querySelector('.osc-card__number')), false);
  assert.equal(checks.querySelector('.osc-card__title').textContent, '확인');
  assert.equal(shown(checks.querySelector('.osc-card__body')), false);
  const rows = checks.querySelector('.osc-card__rows').children;
  assert.deepEqual(rows.map(row => [shown(row), row.children[1].textContent]), [[true, '결과가 지상국에 도착'], [true, '서명 확인 통과'], [false, '']]);
  // 상황: the situation text, no number, no rows.
  overlay.show(scene({card: {anchor: 'A', kind: 'situation', number: null, head: '상황', body: '위성 A가 영상을 찍어 처리하고 사본을 둔 뒤 지상국으로 보냄', rows: []}}));
  assert.deepEqual(showing(), ['A']);
  assert.equal(cardOf('A').getAttribute('data-kind'), 'situation');
  assert.equal(shown(cardOf('A').querySelector('.osc-card__number')), false);
  assert.equal(shown(cardOf('A').querySelector('.osc-card__rows')), false);
  // Before the card rises: none.
  overlay.show(scene());
  assert.deepEqual(showing(), []);
  // The card takes no press and no focus: nothing in it answers a click or the Tab key.
  for (const id of ['A', 'B', 'C', 'D']) {
    for (const part of [cardOf(id), ...cardOf(id).walk()]) {
      assert.notEqual(part.tagName, 'BUTTON');
      assert.equal(part.onclick, undefined);
      assert.equal(part.getAttribute('tabindex'), null);
    }
  }
});

test('a press on a plate says whose it is, and the chosen satellite and the focus are ringed', () => {
  const presses = [], {overlay, host} = page({presses});
  overlay.show(scene({ids: ['A', 'B', 'C', 'D', 'X'], nodes: {A: {focus: true}}}), {selected: 'C'});
  overlay.place(frame());
  for (const id of ['B', 'A', 'D']) nodeOf(host, id).querySelector('.osc-plate').click();
  nodeOf(host, 'X').querySelector('.osc-plate').click();
  assert.deepEqual(presses, ['B', 'A', 'D'], 'the unknown node is not a button');
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => nodeOf(host, id).querySelector('.osc-plate').getAttribute('aria-pressed')), ['false', 'false', 'true', 'false']);
  assert.deepEqual(['A', 'B', 'C', 'D', 'X'].map(id => shown(ringOf(nodeOf(host, id), 'selected'))), [false, false, true, false, false]);
  assert.deepEqual(['A', 'B', 'C', 'D', 'X'].map(id => shown(ringOf(nodeOf(host, id), 'focus'))), [true, false, false, false, false]);
  overlay.show(scene({nodes: {D: {focus: true}}}), {selected: null});
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => nodeOf(host, id).querySelector('.osc-plate').getAttribute('aria-pressed')), ['false', 'false', 'false', 'false']);
  assert.deepEqual(['A', 'B', 'C', 'D'].map(id => shown(ringOf(nodeOf(host, id), 'focus'))), [false, false, false, true]);
});

test('a word is written once and never read back: what the English layer put in its place stays', () => {
  const {overlay, host} = page();
  const moment = scene({nodes: {A: {chips: [{text: '원본', type: 'original'}]}}, tags: [{text: '단절', tone: 'bad'}]});
  overlay.show(moment);
  overlay.place(frame());
  const name = nodeOf(host, 'A').querySelector('.osc-plate__name'), chip = nodeOf(host, 'A').querySelectorAll('.osc-chip')[1];
  const tag = host.querySelector('.osc-tag').children[0];
  // The phrasebook rewrites the text nodes on the page.
  name.textContent = 'Satellite A';
  chip.textContent = 'Original';
  tag.textContent = 'Link down';
  overlay.show(moment);
  overlay.show({...moment});
  assert.deepEqual([name.textContent, chip.textContent, tag.textContent], ['Satellite A', 'Original', 'Link down']);
  // A word that changes is written.
  overlay.show(scene({nodes: {A: {chips: [{text: '사본', type: 'copy'}]}}, tags: [{text: '차단', tone: 'bad'}]}));
  assert.deepEqual([name.textContent, chip.textContent, chip.getAttribute('data-type'), tag.textContent], ['Satellite A', '사본', 'copy', '차단']);
});

test('place puts each mark on its point in whole device pixels and hides what has no point', () => {
  const {overlay, host} = page({ratio: 2});
  // Placed before any build wants it: still hidden.
  overlay.place(frame());
  assert.ok(host.querySelectorAll('.osc-node').every(node => node.hidden));
  overlay.show(scene({tags: [{text: '단절', tone: 'bad'}]}));
  overlay.place(frame({nodes: {...OPENING, A: {x: 100.26, y: 50.74}, B: null}, tags: [{x: 10.3, y: 20.8}, null, {x: 1, y: 1}]}));
  const a = nodeOf(host, 'A');
  assert.equal(a.style.transform, 'translate3d(100.5px,50.5px,0)');
  assert.equal(a.hidden, false);
  assert.equal(nodeOf(host, 'B').hidden, true, 'behind the Earth');
  assert.equal(nodeOf(host, 'X').hidden, true, 'not in the build');
  assert.equal(placeOf(host, 'G').hidden, false);
  assert.equal(placeOf(host, 'G').style.transform, 'translate3d(830px,404px,0)');
  assert.equal(placeOf(host, 'G2').hidden, true, 'not in the build');
  assert.deepEqual(['P1', 'P2'].map(id => planeOf(host, id).hidden), [false, false]);
  const tags = host.querySelectorAll('.osc-tag');
  assert.equal(tags[0].style.transform, 'translate3d(10.5px,21px,0)');
  assert.deepEqual(tags.map(tag => tag.hidden), [false, true, true], 'one tag in the build');
  // B comes round the limb, A goes behind it and comes back to the same point.
  overlay.place(frame({nodes: {...OPENING, A: null}}));
  assert.deepEqual([a.hidden, nodeOf(host, 'B').hidden], [true, false]);
  overlay.place(frame({nodes: {...OPENING, A: {x: 100.26, y: 50.74}}}));
  assert.equal(a.hidden, false);
  assert.equal(a.style.transform, 'translate3d(100.5px,50.5px,0)');
  // A point that is not a number is no point.
  overlay.place(frame({nodes: {...OPENING, A: {x: NaN, y: 3}}}));
  assert.equal(a.hidden, true);
  // A plane without a satellite of its own in the build has no name on the stage.
  overlay.show(scene({ids: ['C', 'D']}));
  overlay.place(frame());
  assert.deepEqual(['P1', 'P2'].map(id => planeOf(host, id).hidden), [true, false]);
});

test('the name of an orbit plane stays off when it would leave the free part or touch a ground mark', () => {
  assert.deepEqual(planeSpot({x: 900, y: 500}, FREE, []), {x: 900, y: 500});
  assert.equal(planeSpot({x: 900, y: 662}, FREE, []), null, 'under the player');
  assert.equal(planeSpot({x: 1320, y: 500}, FREE, []), null, 'past the right dock');
  assert.equal(planeSpot({x: 330, y: 500}, FREE, []), null, 'under the left dock');
  assert.equal(planeSpot({x: 900, y: 500}, FREE, [{x: 930, y: 520}]), null, 'on 촬영 지역');
  assert.deepEqual(planeSpot({x: 900, y: 500}, FREE, [{x: 830, y: 404}]), {x: 900, y: 500});
  assert.equal(planeSpot(null, FREE, []), null);
  assert.deepEqual(planeSpot({x: 5, y: 5}, null, []), {x: 5, y: 5}, 'with no free box known it stands');
  // On the stage: the place T sits on the name of plane 1.
  const {overlay, host} = page();
  overlay.show(scene({places: {G: {}, T: {}}}));
  overlay.place(frame({planes: {P1: {x: 800, y: 500}, P2: {x: 955, y: 540}}, places: {...PLACE_POINTS, T: {x: 830, y: 515}}}));
  assert.deepEqual(['P1', 'P2'].map(id => planeOf(host, id).hidden), [true, false]);
});

test('a tag that would sit on a ground mark or its words rises just above them', () => {
  const out = {x: 0, y: 0};
  // 지상국 at (867, 522) with its name over the mark (up): words from 488 to 534.
  const up = groundBox({x: 867, y: 522}, 'up', 0);
  assert.deepEqual(up, {x: 867, top: 488, bottom: 534});
  assert.deepEqual(groundBox({x: 867, y: 522}, 'down', 1), {x: 867, top: 510, bottom: 582});
  assert.deepEqual(tagSpot({x: 880, y: 482}, [up], out), {x: 880, y: 473}, '새 경로 A → C → D over 지상국');
  assert.deepEqual(tagSpot({x: 880, y: 450}, [up], out), {x: 880, y: 450}, 'clear already');
  assert.deepEqual(tagSpot({x: 1000, y: 500}, [up], out), {x: 1000, y: 500}, 'far across');
  assert.equal(tagSpot(null, [up], out), null);
  // Rising off one mark onto another goes over that one too.
  const above = groundBox({x: 880, y: 470}, 'down', 0);
  assert.equal(tagSpot({x: 880, y: 520}, [up, above], out).y, 443);
  // On the stage the tag's pill is written where the rule puts it.
  const {overlay, host} = page();
  overlay.show(scene({places: {G: {}}, tags: [{text: '새 경로 A → C → D', tone: 'info'}]}));
  overlay.place(frame({nodes: {...OPENING, A: {x: 830, y: 600}}, places: {...PLACE_POINTS, G: {x: 867, y: 522}}, tags: [{x: 880, y: 540}, null, null]}));
  const box = groundBox({x: 867, y: 522}, placeOf(host, 'G').getAttribute('data-grow'), 0);
  const tag = host.querySelectorAll('.osc-tag')[0];
  assert.equal(tag.style.transform, `translate3d(880px,${box.top - 15}px,0)`);
});

test('an unchanged point writes no transform, not even a move inside the same device pixel', () => {
  const {overlay, host} = page({ratio: 2});
  overlay.show(scene());
  const a = nodeOf(host, 'A');
  let writes = 0, value = '';
  Object.defineProperty(a.style, 'transform', {get: () => value, set: next => { writes += 1; value = next; }});
  for (let tick = 0; tick < 5; tick += 1) overlay.place(frame({nodes: {...OPENING, A: {x: 100.26, y: 50.74}}}));
  assert.equal(writes, 1);
  overlay.place(frame({nodes: {...OPENING, A: {x: 100.4, y: 50.6}}}));
  assert.equal(writes, 1, 'the same device pixel');
  overlay.place(frame({nodes: {...OPENING, A: {x: 101, y: 50.6}}}));
  assert.equal(writes, 2);
  assert.equal(value, 'translate3d(101px,50.5px,0)');
  // Hidden and shown again at the same point: nothing to write.
  overlay.place(frame({nodes: {...OPENING, A: null}}));
  overlay.place(frame({nodes: {...OPENING, A: {x: 101, y: 50.6}}}));
  assert.equal(writes, 2);
});

test('snap rounds to whole device pixels', () => {
  assert.equal(snap(10.26, 2), 10.5);
  assert.equal(snap(10.24, 2), 10);
  assert.equal(snap(10.26, 1), 10);
  assert.equal(snap(10.5, 1), 11);
  assert.equal(snap(10.26, 1.5), 10);
  assert.equal(snap(-3.3, 1), -3);
});

test('the stacks hang on the outer sides on the view the pass opens with: A, B and X left, C and D right', () => {
  const opening = sidesOf(OPENING, null, FREE);
  assert.deepEqual(Object.keys(opening).sort(), ['A', 'B', 'C', 'D', 'X']);
  assert.deepEqual(Object.fromEntries(Object.entries(opening).map(([id, hung]) => [id, hung.side])), {A: 'left', B: 'left', C: 'right', D: 'right', X: 'left'});
  // In each pair the lower grows down, the upper up; the unknown node grows up, and B, which it stands above on
  // B's own side, grows down out of its way.
  assert.deepEqual(Object.fromEntries(Object.entries(opening).map(([id, hung]) => [id, hung.grow])), {A: 'down', B: 'down', C: 'down', D: 'up', X: 'up'});
  const {X, ...four} = OPENING;
  assert.deepEqual(sidesOf(four, null, FREE), {A: {side: 'left', grow: 'down'}, B: {side: 'left', grow: 'up'}, C: {side: 'right', grow: 'down'}, D: {side: 'right', grow: 'up'}});
  // Without a free box the sides are the same; a node with no point is left out; one alone grows down.
  assert.deepEqual(sidesOf(four, null, null), sidesOf(four, null, FREE));
  assert.deepEqual(sidesOf({A: OPENING.A, B: null, C: {x: NaN, y: 1}}, null, FREE), {A: {side: 'left', grow: 'down'}});
  assert.deepEqual(sidesOf({}, null, FREE), {});
});

test('the planes change sides only when they have passed each other by more than 24 px', () => {
  const view = (first, second) => ({A: {x: first, y: 464}, B: {x: first, y: 299}, C: {x: second, y: 399}, D: {x: second, y: 248}, X: {x: first - 100, y: 200}});
  const sides = all => Object.fromEntries(Object.entries(all).map(([id, hung]) => [id, hung.side]));
  let before = sidesOf(view(835, 905), null, null);
  assert.deepEqual(sides(before), {A: 'left', B: 'left', C: 'right', D: 'right', X: 'left'});
  before = sidesOf(view(900, 880), before, null);                  // plane 1 is 20 px right of plane 2: not yet
  assert.deepEqual(sides(before), {A: 'left', B: 'left', C: 'right', D: 'right', X: 'left'});
  before = sidesOf(view(905, 880), before, null);                  // 25 px: the view is from the other side
  assert.deepEqual(sides(before), {A: 'right', B: 'right', C: 'left', D: 'left', X: 'right'});
  before = sidesOf(view(890, 880), before, null);                  // back to 10 px: as before
  assert.deepEqual(sides(before), {A: 'right', B: 'right', C: 'left', D: 'left', X: 'right'});
  before = sidesOf(view(880, 900), before, null);                  // 20 px the other way: still as before
  assert.deepEqual(sides(before), {A: 'right', B: 'right', C: 'left', D: 'left', X: 'right'});
  before = sidesOf(view(870, 900), before, null);                  // 30 px: back to the opening sides
  assert.deepEqual(sides(before), {A: 'left', B: 'left', C: 'right', D: 'right', X: 'left'});
  // The first time, a tie is the opening sides; with one plane out of sight nothing flips.
  assert.deepEqual(sides(sidesOf(view(910, 900), null, null)), {A: 'left', B: 'left', C: 'right', D: 'right', X: 'left'});
  const flipped = sidesOf(view(960, 900), null, null);
  assert.deepEqual(sides(sidesOf({A: {x: 300, y: 464}, B: {x: 300, y: 299}}, flipped, null)), {A: 'right', B: 'right'});
});

test('a node with less than 120 px of room on its side stands over its mark', () => {
  const at = (x, id) => sidesOf({[id]: {x, y: 400}}, null, FREE)[id].side;
  assert.equal(at(FREE.left + 121, 'A'), 'left');
  assert.equal(at(FREE.left + 119, 'A'), 'over');
  assert.equal(at(FREE.right - 121, 'C'), 'right');
  assert.equal(at(FREE.right - 119, 'C'), 'over');
  assert.equal(at(FREE.left + 60, 'X'), 'over');
  // Only the room on its own side counts: C close to the left edge still hangs right.
  assert.equal(at(FREE.left + 10, 'C'), 'right');
  // With no free box known, nothing stands over.
  assert.equal(sidesOf({A: {x: 5, y: 400}}, null, null).A.side, 'left');
});

test('in a pair the lower node grows down, and a near tie keeps what stood', () => {
  const grows = all => Object.fromEntries(Object.entries(all).map(([id, hung]) => [id, hung.grow]));
  let before = sidesOf({A: {x: 860, y: 464}, B: {x: 810, y: 299}, C: {x: 935, y: 399}, D: {x: 876, y: 248}}, null, null);
  assert.deepEqual(grows(before), {A: 'down', B: 'up', C: 'down', D: 'up'});
  // B passes under A (a view from the other way along the orbit): they change over.
  before = sidesOf({A: {x: 860, y: 299}, B: {x: 810, y: 464}, C: {x: 935, y: 248}, D: {x: 876, y: 399}}, before, null);
  assert.deepEqual(grows(before), {A: 'up', B: 'down', C: 'up', D: 'down'});
  // Within 24 px of each other: as they were.
  before = sidesOf({A: {x: 860, y: 320}, B: {x: 810, y: 300}, C: {x: 935, y: 400}, D: {x: 876, y: 420}}, before, null);
  assert.deepEqual(grows(before), {A: 'up', B: 'down', C: 'up', D: 'down'});
  // A first look at a tie: the first of each pair grows down.
  assert.deepEqual(grows(sidesOf({A: {x: 860, y: 310}, B: {x: 810, y: 300}}, null, null)), {A: 'down', B: 'up'});
});

test('the story card slides toward its mark to stay clear of a dock, and back when there is room', () => {
  const {overlay, host} = page();
  const cardOf = id => nodeOf(host, id).querySelector('.osc-card');
  overlay.show(scene({card: {anchor: 'B', kind: 'step', number: 1, head: '저장 모듈 이상', body: '', rows: []}}));
  overlay.place(frame());
  // B at x 810 hangs left: the card spans 514 to 754, clear of the dock edge at 348.
  assert.equal(cardOf('B').style.translate ?? '', '');
  overlay.place(frame({free: {...FREE, left: 549}}));
  assert.equal(cardOf('B').style.translate, '35px 0', 'it slides right just enough');
  overlay.place(frame({free: {...FREE, left: 549, right: 1000}, nodes: {...OPENING, C: {x: 935, y: 399}}}));
  overlay.show(scene({card: {anchor: 'C', kind: 'step', number: 2, head: '보관', body: '', rows: []}}));
  overlay.place(frame({free: {...FREE, left: 549, right: 1000}}));
  // C has 65 px of room on its right: it stands over its mark, and its card, centred on it, slides left of the edge.
  assert.equal(cardOf('C').style.translate, '-55px 0', 'near the right edge it slides left');
  assert.equal(cardOf('B').style.translate, '', 'a card no longer shown keeps no slide');
  overlay.place(frame({free: {...FREE, left: 549}}));
  assert.equal(cardOf('C').style.translate, '');
});

test('place writes the sides on the nodes, and the rings of an arrival and of a call spread and fade', () => {
  const {overlay, host} = page();
  overlay.show(scene({ids: ['A', 'B', 'C', 'D', 'X'], places: {G: {}, T: {}}, call: {from: 'C', to: ['A', 'B', 'D'], arcs: true, beads: [], wave: 0.25}}));
  overlay.place(frame({pulses: {A: 0.5, G: 0, B: null}, wave: {id: 'C', p: 0.25}}));
  assert.deepEqual(['A', 'B', 'C', 'D', 'X'].map(id => [nodeOf(host, id).getAttribute('data-side'), nodeOf(host, id).getAttribute('data-grow')]),
    [['left', 'down'], ['left', 'down'], ['right', 'down'], ['right', 'up'], ['left', 'up']]);
  const style = element => [shown(waveOf(element)), waveOf(element).style.transform, waveOf(element).style.opacity];
  assert.deepEqual(style(nodeOf(host, 'A')), [true, 'scale(1.7)', '0.5']);
  assert.deepEqual(style(placeOf(host, 'G')), [true, 'scale(1)', '1']);
  assert.equal(shown(waveOf(nodeOf(host, 'B'))), false);
  assert.equal(shown(waveOf(placeOf(host, 'T'))), false);
  assert.deepEqual(style(nodeOf(host, 'C')), [true, 'scale(1.6)', '0.75'], 'the call ring spreads 2.4 times');
  // The call ring wins over an arrival at the same satellite.
  overlay.place(frame({pulses: {C: 0.5}, wave: {id: 'C', p: 0}}));
  assert.deepEqual(style(nodeOf(host, 'C')), [true, 'scale(1)', '1']);
  // All quiet: every ring hidden.
  overlay.place(frame());
  assert.ok([...['A', 'B', 'C', 'D', 'X'].map(id => nodeOf(host, id)), ...['G', 'G2', 'T'].map(id => placeOf(host, id))].every(item => !shown(waveOf(item))));
});

test('a ground mark puts its words over the mark when a satellite stands just below it or the foot is near', () => {
  const G = {x: 830, y: 404};
  assert.equal(growOfPlace(G, {}, null, FREE, 0), 'down');
  // 위성 A seen on 지상국: its plate would cover the name under the mark.
  assert.equal(growOfPlace(G, {A: {x: 859, y: 444}}, null, FREE, 0), 'up');
  assert.equal(growOfPlace(G, {A: {x: 859, y: 364}}, 'up', FREE, 0), 'down', 'a satellite above sends it under');
  // Level with it (within 8 px): as it stood.
  assert.equal(growOfPlace(G, {A: {x: 859, y: 409}}, 'up', FREE, 0), 'up');
  assert.equal(growOfPlace(G, {A: {x: 859, y: 399}}, 'down', FREE, 0), 'down');
  assert.equal(growOfPlace(G, {A: {x: 859, y: 409}}, null, FREE, 0), 'down');
  // Only a neighbour counts (140 px across, 70 px up or down), and the nearest one decides.
  assert.equal(growOfPlace(G, {A: {x: 975, y: 444}}, null, FREE, 0), 'down');
  assert.equal(growOfPlace(G, {A: {x: 859, y: 480}}, null, FREE, 0), 'down');
  assert.equal(growOfPlace(G, {A: {x: 840, y: 464}, B: {x: 830, y: 374}}, null, FREE, 0), 'down');
  assert.equal(growOfPlace(G, {A: {x: 840, y: 434}, B: {x: 830, y: 344}, C: null, D: {x: NaN, y: 1}}, null, FREE, 0), 'up');
  // The foot of the free part (668): the name and its pills would run past it.
  assert.equal(growOfPlace({x: 830, y: 640}, {}, null, FREE, 0), 'up');
  assert.equal(growOfPlace({x: 830, y: 630}, {}, null, FREE, 0), 'down');
  assert.equal(growOfPlace({x: 830, y: 600}, {}, null, FREE, 2), 'up', 'two pills under the name');
  assert.equal(growOfPlace({x: 830, y: 640}, {}, null, null, 0), 'down', 'no free part known');
  // No point: as it stood.
  assert.equal(growOfPlace(null, {}, 'up', FREE, 0), 'up');
  assert.equal(growOfPlace({x: NaN, y: 1}, {}, null, FREE, 0), 'down');
});

test('place tells each ground mark which way its words go, minding the satellites and the other ground marks', () => {
  const {overlay, host} = page();
  overlay.show(scene({places: {G: {name: '지상국 1'}, G2: {name: '지상국 2', notes: [{text: '지상국 2 수신', tone: 'good'}]}, T: {}}}));
  const far = {A: {x: 500, y: 500}, B: {x: 450, y: 300}, C: {x: 600, y: 450}, D: {x: 550, y: 250}};
  // 지상국 1 with 지상국 2 just under it, 촬영 지역 near the foot, 지상국 2 alone.
  overlay.place(frame({nodes: far, places: {G: {x: 900, y: 300}, G2: {x: 910, y: 340}, T: {x: 1100, y: 650}}}));
  assert.deepEqual(['G', 'G2', 'T'].map(id => placeOf(host, id).getAttribute('data-grow')), ['up', 'down', 'up']);
  // 위성 A comes just under 지상국 2, nearer to it than 지상국 1 above.
  overlay.place(frame({nodes: {...far, A: {x: 915, y: 365}}, places: {G: {x: 900, y: 300}, G2: {x: 910, y: 340}, T: {x: 1100, y: 500}}}));
  assert.deepEqual(['G', 'G2', 'T'].map(id => placeOf(host, id).getAttribute('data-grow')), ['up', 'up', 'down']);
  // A ground mark that is not in the build is left alone.
  overlay.show(scene({places: {G: {}}}));
  overlay.place(frame({nodes: far, places: {G: {x: 900, y: 300}, G2: {x: 910, y: 340}, T: {x: 1100, y: 650}}}));
  assert.equal(placeOf(host, 'G').getAttribute('data-grow'), 'down');
  assert.equal(placeOf(host, 'T').getAttribute('data-grow'), 'down', 'as it was last written');
});

test('every moment of the eleven scenarios fits the pool: nothing the model shows is dropped',
  {skip: model ? false : 'the model (odt_scenario_model.js) is not in place'}, () => {
    const {overlay, host, made} = page();
    const count = made.length;
    const points = {...OPENING}, tags = TAG_POINTS;
    const cards = Object.fromEntries(['A', 'B', 'C', 'D'].map(id => [id, nodeOf(host, id).querySelector('.osc-card')]));
    const nodes = Object.fromEntries(['A', 'B', 'C', 'D', 'X'].map(id => [id, nodeOf(host, id)]));
    const plates = Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, node.querySelector('.osc-plate')]));
    const places = Object.fromEntries(['G', 'G2', 'T'].map(id => [id, placeOf(host, id)]));
    let moments = 0;
    for (const scenario of SCENARIOS) {
      const last = model.lastStory(scenario);
      for (let story = 0; story <= last; story = Math.round((story + 0.1) * 1000) / 1000) {
        const display = model.sceneAt(scenario, story);
        overlay.show(display, {selected: null});
        overlay.place(frame({nodes: points, tags}));
        moments += 1;
        const where = `${scenario.id} at ${story}`;
        for (const node of display.nodes) {
          const element = nodes[node.id];
          assert.equal(element.hidden, false, where);
          const words = [...(node.label ? [[node.label.text, node.label.tone]] : []), ...node.chips.map(chip => [chip.text, chip.type])];
          assert.deepEqual(chipsOf(plates[node.id]), words, `${where}, chips of ${node.id}`);
          assert.deepEqual(notesOf(element), node.notes.map(note => [note.text, note.tone]), `${where}, pills of ${node.id}`);
        }
        for (const id of Object.keys(nodes)) if (!display.nodes.some(node => node.id === id)) assert.equal(nodes[id].hidden, true, `${where}, ${id}`);
        for (const place of display.places) assert.deepEqual(notesOf(places[place.id]), place.notes.map(note => [note.text, note.tone]), `${where}, ${place.id}`);
        assert.deepEqual(tagsOf(host), display.tags.map(tag => [tag.text, tag.tone]), `${where}, tags`);
        const standing = Object.keys(cards).filter(id => shown(cards[id]));
        assert.deepEqual(standing, display.card ? [display.card.anchor] : [], `${where}, card`);
        if (display.card?.kind === 'checks') {
          const rows = cards[display.card.anchor].querySelector('.osc-card__rows').children.filter(shown).map(row => row.children[1].textContent);
          assert.deepEqual(rows, display.card.rows, `${where}, checks`);
        }
      }
    }
    assert.ok(moments > 5000);
    assert.equal(made.length, count, 'nothing was made while the stories played');
  });

test('destroy takes the overlay out of the host, and a later show or place does nothing', () => {
  const {overlay, host} = page();
  overlay.show(scene());
  overlay.place(frame());
  overlay.destroy();
  assert.equal(host.children.length, 0);
  assert.doesNotThrow(() => overlay.show(scene()));
  assert.doesNotThrow(() => overlay.place(frame()));
  assert.doesNotThrow(() => overlay.destroy());
  assert.equal(host.children.length, 0);
  // Without a document or a host it mounts nothing and does nothing.
  const bare = new OdtScenarioOverlay({}).mount();
  assert.doesNotThrow(() => { bare.show(scene()); bare.place(frame()); bare.destroy(); });
});

// ---- the sheet
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
// The selector lists of the sheet, at any depth, without the at-rules.
const preludes = [...bare.matchAll(/([^{}]+)\{/g)].map(match => match[1].trim()).filter(prelude => !prelude.startsWith('@'));
function splitList(list) {
  const parts = [];
  let depth = 0, start = 0;
  for (let index = 0; index < list.length; index += 1) {
    if (list[index] === '(') depth += 1;
    else if (list[index] === ')') depth -= 1;
    else if (list[index] === ',' && depth === 0) { parts.push(list.slice(start, index).trim()); start = index + 1; }
  }
  parts.push(list.slice(start).trim());
  return parts;
}
// The declarations of every rule written with exactly this selector, inside `within` (the sheet by default).
function rule(selector, within = bare) {
  const found = [];
  for (let at = within.indexOf(`${selector}{`); at >= 0; at = within.indexOf(`${selector}{`, at + 1)) {
    const before = within[at - 1];
    if (before !== undefined && !/[\s{};]/.test(before)) continue;        // part of a longer selector
    const open = at + selector.length + 1;
    found.push(within.slice(open, within.indexOf('}', open)));
  }
  assert.ok(found.length > 0, `a rule for ${selector}`);
  return found.join(';');
}
const block = head => {
  const at = bare.indexOf(head);
  assert.ok(at >= 0, head);
  let depth = 0;
  for (let index = bare.indexOf('{', at); index < bare.length; index += 1) {
    if (bare[index] === '{') depth += 1;
    else if (bare[index] === '}' && --depth === 0) return bare.slice(at, index + 1);
  }
  return '';
};

test('the sheet keeps the house rules: tokens only, no motion of its own, nothing under 11 px, all under .osc-root', () => {
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour of its own');
  assert.doesNotMatch(css, /animation|@keyframes|text-shadow|background-clip:\s*text/);
  assert.doesNotMatch(css, /gradient/);
  const eased = css.indexOf('@media(prefers-reduced-motion:no-preference){'), end = css.indexOf('}\n}', eased);
  assert.ok(eased > 0 && end > eased);
  assert.equal(css.slice(0, eased).includes('transition'), false);
  assert.equal(css.slice(end).includes('transition'), false, 'it eases only where motion is wanted');
  // Every token it names exists; a colour or a shadow exists in the light theme too.
  const used = new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match => match[1]));
  const split = tokens.indexOf(':root[data-theme="light"]'), dark = tokens.slice(0, split), light = tokens.slice(split);
  assert.ok(split > 0);
  for (const token of used) {
    assert.ok(dark.includes(`${token}:`), `${token} exists`);
    if (/^--adt-(color|shadow)-/.test(token)) assert.ok(light.includes(`${token}:`), `${token} exists in the light theme`);
  }
  for (const token of ['--adt-color-surface-float', '--adt-blur', '--adt-color-border', '--adt-radius-control', '--adt-shadow-overlay', '--adt-color-focus', '--adt-radius-panel'])
    assert.ok(used.has(token), token);
  // The colours without a token are the page's own custom properties.
  const own = new Set([...css.matchAll(/var\((--[a-z0-9_-]+)/g)].map(match => match[1]).filter(name => !name.startsWith('--adt-')));
  assert.deepEqual([...own].filter(name => !/^--osc-(original|ask|c-[a-z_]+)$/.test(name)), []);
  assert.ok(own.has('--osc-original') && own.has('--osc-ask'));
  // Type only by the token sizes, and none of them under 11 px; radii only by the radius tokens.
  for (const [, value] of bare.matchAll(/font-size:([^;}]+)/g)) assert.match(value, /^var\(--adt-text-(meta|small|body)\)$/);
  for (const size of ['meta', 'small', 'body']) assert.ok(Number(new RegExp(`--adt-text-${size}:([\\d.]+)px`).exec(tokens)[1]) >= 11, size);
  for (const [, value] of bare.matchAll(/border-radius:([^;}]+)/g)) assert.match(value, /^var\(--adt-radius-(tag|control|panel|pill)\)$/);
  // Every selector stands under the page's root.
  assert.ok(preludes.length > 40);
  for (const prelude of preludes) for (const selector of splitList(prelude)) assert.match(selector, /^(html\[lang=en\] )?\.osc-root[ .[:]/, selector);
  // Dark and light come from the tokens alone.
  assert.doesNotMatch(bare, /data-theme/);
  assert.equal(css.includes('\u00b7'), false, 'no middle dot');
  assert.equal(css.includes('\r'), false, 'LF line endings');
  assert.notEqual(css.charCodeAt(0), 0xfeff, 'no BOM');
});

test('the sheet draws what section 12.1 asks of the overlay', () => {
  const has = (declarations, ...parts) => { for (const part of parts) assert.ok(declarations.includes(part), `${part} in ${declarations}`); };
  has(rule('.osc-root .osc-overlay'), 'position:absolute', 'inset:0', 'overflow:hidden', 'pointer-events:none', 'font-family:var(--adt-font)', 'font-size:var(--adt-text-small)');
  has(rule('.osc-root :is(.osc-node,.osc-place,.osc-tag,.osc-plane)'), 'position:absolute', 'left:0', 'top:0', 'width:0', 'height:0');
  has(rule('.osc-root .osc-overlay [hidden]'), 'display:none');
  // The stack round a satellite.
  has(rule('.osc-root .osc-node__stack'), 'position:absolute', 'display:flex', 'gap:4px', 'width:max-content', 'max-width:260px');
  has(rule('.osc-root .osc-node[data-side=left]>.osc-node__stack'), 'right:28px', 'align-items:flex-end');
  has(rule('.osc-root .osc-node[data-side=right]>.osc-node__stack'), 'left:28px', 'align-items:flex-start');
  has(rule('.osc-root .osc-node[data-grow=down]>.osc-node__stack'), 'top:-17px', 'flex-direction:column');
  has(rule('.osc-root .osc-node[data-grow=up]>.osc-node__stack'), 'bottom:-17px', 'flex-direction:column-reverse');
  has(rule('.osc-root .osc-node[data-side=over]>.osc-node__stack'), 'bottom:26px', 'flex-direction:column-reverse', 'align-items:center', 'translateX(-50%)');
  // The over rule comes after the grow rules, so it wins whichever way the node grows.
  assert.ok(bare.indexOf('[data-side=over]>.osc-node__stack') > bare.indexOf('[data-grow=up]>.osc-node__stack'));
  // The plate.
  has(rule('.osc-root .osc-plate'), 'pointer-events:auto', 'background:var(--adt-color-surface-float)', 'blur(var(--adt-blur))',
    'border:1px solid var(--adt-color-border)', 'border-radius:var(--adt-radius-control)', 'var(--adt-shadow-overlay)', 'display:grid');
  has(rule('.osc-root .osc-plate[aria-pressed=true]'), 'border-color:var(--adt-color-border-strong)');
  has(rule('.osc-root button.osc-plate:hover'), 'border-color:var(--adt-color-accent)');
  has(rule('.osc-root button.osc-plate:focus-visible'), 'outline:2px solid var(--adt-color-focus)');
  has(rule('.osc-root .osc-plate__name'), 'font-size:var(--adt-text-small)', 'font-weight:var(--adt-weight-semibold)', 'color:var(--adt-color-text-1)');
  has(rule('.osc-root .osc-plate__role'), 'font-size:var(--adt-text-meta)', 'color:var(--adt-color-text-2)');
  has(rule('.osc-root .osc-plate__badge'), 'width:20px', 'height:20px', 'background:var(--adt-color-accent)', 'color:var(--adt-color-on-accent)',
    'font-size:var(--adt-text-meta)', 'font-weight:var(--adt-weight-bold)');
  has(rule('.osc-root .osc-node[data-kind=rogue] .osc-plate'), 'border-style:dashed');
  has(rule('.osc-root .osc-node[data-kind=rogue] .osc-plate__name'), 'color:var(--adt-color-status-danger)');
  // Chips by their type.
  has(rule('.osc-root .osc-chips'), 'display:flex', 'flex-wrap:wrap', 'gap:4px');
  has(rule('.osc-root .osc-chips:empty'), 'display:none');
  has(rule('.osc-root .osc-chip'), 'height:20px', 'font-size:var(--adt-text-meta)', 'font-weight:var(--adt-weight-semibold)', 'border:1px solid currentColor',
    'background:var(--adt-color-surface-raised)', 'color:var(--adt-color-status-info)');
  has(rule('.osc-root .osc-chip[data-type=original]'), 'var(--osc-original');
  has(rule('.osc-root .osc-chip:is([data-type=copy],[data-type=new])'), 'var(--adt-color-status-ok)');
  has(rule('.osc-root .osc-chip[data-type=new]'), 'border-width:2px', 'var(--adt-weight-bold)');
  has(rule('.osc-root .osc-chip:is([data-type=hold],[data-type=warn],[data-type=warning])'), 'var(--adt-color-status-caution)');
  has(rule('.osc-root .osc-chip:is([data-type=bad],[data-type=fault])'), 'var(--adt-color-status-danger)');
  has(rule('.osc-root .osc-chip:is([data-type=warn],[data-type=bad])'), 'border-style:dashed');
  has(rule('.osc-root .osc-chip[data-type=log]'), 'var(--adt-color-status-idle)');
  has(rule('.osc-root .osc-chip[data-type=alert]'), 'background:var(--adt-color-status-danger)', 'color:var(--adt-color-bg)');
  has(rule('.osc-root .osc-chip:is([data-type=fault],[data-type=warning])'), 'border-width:2px');
  // Pills and tags by their tone.
  has(rule('.osc-root :is(.osc-note,.osc-tag__pill)'), 'min-height:22px', 'border:1px solid currentColor', 'background:var(--adt-color-surface-float)',
    'font-size:var(--adt-text-small)', 'font-weight:var(--adt-weight-semibold)');
  for (const [tone, colour] of [['good', '--adt-color-status-ok'], ['info', '--adt-color-status-info'], ['bad', '--adt-color-status-danger'],
    ['warn', '--adt-color-status-caution'], ['ask', '--osc-ask']])
    has(rule(`.osc-root :is(.osc-note,.osc-tag)[data-tone=${tone}]`), `var(${colour}`);
  has(rule('.osc-root :is(.osc-note,.osc-tag)'), 'color:var(--adt-color-text-2)');
  has(rule('.osc-root .osc-tag__pill'), 'translate(-50%,-50%)');
  // The story card.
  has(rule('.osc-root .osc-card'), 'width:240px', 'padding:10px 12px', 'border-radius:var(--adt-radius-panel)', 'background:var(--adt-color-surface-float)');
  has(rule('html[lang=en] .osc-root .osc-card'), 'width:300px');
  has(rule('.osc-root[data-narrow] .osc-card'), 'display:none');
  has(rule('.osc-root .osc-card__number'), 'width:18px', 'height:18px', 'background:var(--adt-color-accent)');
  has(rule('.osc-root .osc-card__title'), 'font-size:var(--adt-text-body)', 'font-weight:var(--adt-weight-semibold)');
  has(rule('.osc-root .osc-card__body'), 'font-size:var(--adt-text-body)', 'color:var(--adt-color-text-1)');
  has(rule('.osc-root .osc-card__rows .adt-icon'), 'color:var(--adt-color-status-ok)');
  // Rings and the wave.
  has(rule('.osc-root :is(.osc-ring,.osc-wave)'), 'border-radius:var(--adt-radius-pill)', 'pointer-events:none');
  has(rule('.osc-root .osc-ring--focus'), 'width:34px', 'height:34px', 'border:2px solid var(--adt-color-accent)');
  has(rule('.osc-root .osc-ring--state'), 'width:46px', 'height:46px', 'border:2px dashed var(--adt-color-status-danger)');
  has(rule('.osc-root .osc-ring--state[data-state=warning]'), 'var(--adt-color-status-caution)');
  has(rule('.osc-root .osc-ring--selected'), 'width:42px', 'height:42px', 'border:1.5px solid var(--adt-color-text-1)');
  has(rule('.osc-root .osc-wave'), 'width:34px', 'height:34px', 'border:1.5px solid var(--adt-color-accent)');
  has(rule('.osc-root .osc-node[data-call]>.osc-wave'), 'var(--osc-ask');
  // Ground marks and plane names.
  has(rule('.osc-root .osc-place__mark'), 'width:24px', 'height:24px', 'background:var(--adt-color-surface-float)');
  has(rule('.osc-root .osc-place[data-kind=target]>.osc-place__mark'), 'display:none');
  has(rule('.osc-root .osc-place[data-active]>.osc-place__mark'), 'border-color:var(--adt-color-accent)');
  has(rule('.osc-root .osc-place__stack'), 'flex-direction:column', 'align-items:center', 'translateX(-50%)', 'top:16px');
  has(rule('.osc-root .osc-place[data-grow=up]>.osc-place__stack'), 'top:auto', 'bottom:16px', 'flex-direction:column-reverse');
  has(rule('.osc-root .osc-place__name'), 'font-weight:var(--adt-weight-semibold)');
  has(rule('.osc-root :is(.osc-place__name,.osc-plane__name)'), 'font-size:var(--adt-text-meta)', 'background:var(--adt-color-surface-float)');
  has(rule('.osc-root .osc-plane__name'), 'left:8px', 'color:var(--adt-color-text-2)');
  // Motion only where it is wanted: things rise 6 px as they show.
  const motion = block('@media(prefers-reduced-motion:no-preference){');
  has(rule('.osc-root :is(.osc-chip,.osc-note,.osc-tag__pill,.osc-card)', motion), 'opacity var(--adt-motion-panel) var(--adt-ease)', 'transform var(--adt-motion-panel) var(--adt-ease)');
  has(rule('.osc-root .osc-ring', motion), 'transition:opacity');
  assert.ok(motion.includes('translateY(6px)'));
  // A phone.
  const phone = block('@media (max-width:640px){');
  has(rule('.osc-root :is(.osc-plate__role,.osc-plane)', phone), 'display:none');
  has(rule('.osc-root .osc-node__stack', phone), 'max-width:150px');
  has(rule('.osc-root .osc-plate', phone), 'min-height:44px');
});

test('the module imports only the house helpers and the data, and keeps no clock, store or markup of its own', () => {
  const imports = [...source.matchAll(/^import\s+\{([^}]+)\}\s+from\s+'([^']+)';$/gm)].map(match => [match[2], match[1].split(',').map(name => name.trim()).sort()]);
  assert.deepEqual(imports, [['../../../../../../platform/web/dom_builder.js', ['updateReadout']], ['../../../../../../platform/web/shell/icons.js', ['iconNode']],
    ['./odt_scenario_data.js', ['PLACES', 'PLANES', 'SATELLITES']]]);
  assert.equal((source.match(/^import\s/gm) ?? []).length, 3);
  assert.doesNotMatch(source, /\bimport\(/);
  assert.doesNotMatch(source, /uam/i);
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB/);
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame|fetch\(/);
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/);
  // Nothing is measured and nothing is read back from the page.
  assert.doesNotMatch(source, /getBoundingClientRect|offset(Width|Height|Top|Left)|client(Width|Height)|getComputedStyle|textContent|innerText/);
  // No modal, no new window, no pop-over.
  assert.doesNotMatch(source, /showModal|window\.open|popover|_blank/);
  assert.equal(source.includes('\u00b7'), false, 'no middle dot');
  assert.equal(source.includes('\r'), false, 'LF line endings');
  assert.notEqual(source.charCodeAt(0), 0xfeff, 'no BOM');
  // The only words it holds of its own are none: everything shown comes in the display list or from the data module.
  assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, '').replace(/\/\/.*$/gm, ''), /[가-힣]/);
});
