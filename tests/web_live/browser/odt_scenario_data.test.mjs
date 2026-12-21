import {browserResourceFile} from './web_resource_paths.mjs';
// 운용 시나리오 viewer, the data module: the eleven scenarios are the concept page's own, word for word,
// behind the key maps of the build specification (sections 5 and 14).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const web = name => browserResourceFile('/static/'+name);
const file = web('domains/satellite/odt/scenario/odt_scenario_data.js');
const source = readFileSync(file, 'utf8');
const data = await import(file.href);
const {PASS, SATELLITES, ROLES, NAMES, PLANES, LINKS, LINK_STATES, ORBITS, PLACES, BEAMS, TOKEN_KINDS, CHIP_TYPES, NOTE_TONES,
  SOFTWARE, WORDS, TONES, SCENARIOS, scenarioById, chipType, scenarioTexts} = data;

// The concept page: the lines from the one starting `var SN=[` to the first later line that is `];`, evaluated.
// One line of that page is a 130 KB picture, so nothing read from it is printed here: a failed comparison names
// its place and shows the one text or the one state it is about.
function conceptScenarios() {
  const lines = readFileSync(web('domains/satellite/isdc_concept/isdc_node_dt_scenarios.html'), 'utf8').split(/\r?\n/);
  const first = lines.findIndex(line => line.startsWith('var SN=['));
  assert.ok(first >= 0, 'the concept page holds the SN array');
  const last = lines.findIndex((line, index) => index > first && line === '];');
  assert.ok(last > first, 'the SN array ends on a line of its own');
  return new Function(`${lines.slice(first, last + 1).join('\n')}\nreturn SN;`)();
}
const SN = conceptScenarios();

// Key maps of specification 5.2.
const KIND = {n:'normal', a:'abnormal'};
const LINK = {n:'normal', r:'route', rv:'reverse', p:'planned', x:'cut', d:'unused', h:'hidden'};
const TOKEN = {'':'data', w:'raw', c:'copy', e:'alert', f:'forged'};
const BEAM = {img:'image', dl:'downlink', dl2:'downlink_2', ul:'uplink', dlx:'downlink_failed'};
const TONE = {g:'good', b:'info', r:'bad', a:'warn', q:'ask', '':'plain'};
const SN_KEYS = ['id', 'no', 'name', 'kind', 'csrc', 'card', 'src', 'ops', 'c0', 'sit', 'lanes', 'base', 'b0', 'steps', 'ok', 'sw', 'dt', 'more', 'g2', 'xn'];
const SCENARIO_KEYS = ['id', 'no', 'name', 'kind', 'sourceShort', 'card', 'source', 'ops', 'start_s', 'nodes', 'places', 'names',
  'situation', 'lanes', 'base', 'steps', 'checks', 'software', 'twin', 'more'];
const PATCH_KEYS = ['focus', 'links', 'chips', 'faults', 'warnings', 'tokens', 'beams', 'notes', 'notice'];

// 5.3: what the port adds to each scenario.
const ADDED = {
  n1:{nodes:['A', 'B', 'C', 'D'], places:['T', 'G'], names:{}, start_s:-12, steps:5},
  n2:{nodes:['A', 'B', 'C', 'D'], places:['T', 'G'], names:{}, start_s:-12, steps:5},
  n3:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-55, steps:4},
  a1:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-24, steps:5},
  a2:{nodes:['A', 'B', 'C', 'D'], places:['G', 'G2'], names:{G:'지상국 1'}, start_s:-55, steps:5},
  a3:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-24, steps:5},
  a4:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-20, steps:4},
  a5:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-20, steps:4},
  a6:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-20, steps:4},
  a7:{nodes:['A', 'B', 'C', 'D', 'X'], places:['G'], names:{}, start_s:-20, steps:4},
  a8:{nodes:['A', 'B', 'C', 'D'], places:['G'], names:{}, start_s:-24, steps:5}};

// 5.4: the 22 chip texts by type.
const CHIPS = {
  data:['선별 영상', '요청 데이터', '옮긴 데이터', '저장 70%', '처리 완료'],
  original:['원본'],
  copy:['사본', '사본 1', '사본 2', '사본 맞춤'],
  new:['새 사본'],
  hold:['전송 대기', '일반 3건 대기', '보관 중', '보관 유지'],
  bad:['사본 1 못 씀', '사본 2 못 씀'],
  log:['로그'],
  warn:['처리 대기 12건', '처리 대기 6건', '처리 중 6건'],
  alert:['경보']};
const CHIP = Object.fromEntries(Object.entries(CHIPS).flatMap(([type, texts]) => texts.map(text => [text, type])));

// 5.5: the 19 note pills as scenario, step, text, tone, anchor; then the four A2A notices.
const ANCHORS = [
  ['n1', 2, '서명, 암호화 (PQC)', 'good', 'A'],
  ['n1', 5, '수신, 서명 확인', 'info', 'G'],
  ['n2', 2, '우선순위 1 (긴급)', 'bad', 'A'],
  ['n2', 4, '경보 수신', 'bad', 'G'],
  ['n2', 5, '일반 데이터 수신', 'info', 'G'],
  ['n3', 1, '영상 요청', 'ask', 'G'],
  ['n3', 2, 'Catalog 조회: 위성 C', 'ask', 'D'],
  ['n3', 4, '요청 데이터 수신', 'info', 'G'],
  ['a1', 3, '새 경로 A → C → D', 'info', 'AC'],
  ['a1', 5, '해시 일치', 'good', 'G'],
  ['a2', 3, '다음 교신: 위성 C, 지상국 2', 'info', 'D'],
  ['a2', 5, '지상국 2 수신', 'good', 'G2'],
  ['a3', 2, '재시작 → 복구 실패', 'bad', 'B'],
  ['a3', 5, '사본 2개 회복 (C, D)', 'good', 'CD'],
  ['a4', 1, '경고 기준 90% (가정)', 'warn', 'A'],
  ['a4', 2, '보존: 긴급, 원본', 'good', 'A'],
  ['a4', 2, '정리: 전송 완료, 사본 있음', 'warn', 'A'],
  ['a6', 4, '해시 일치, 사본 2개', 'good', 'C'],
  ['a7', 2, '서명 검증 실패', 'bad', 'B']];
const NOTICES = [
  ['a3', 3, {from:'B', text:'장애 알림 (A2A)', to:['A', 'C', 'D']}],
  ['a5', 2, {from:'A', text:'협력 추론 요청 (A2A)', to:['B']}],
  ['a7', 4, {from:'B', text:'보안 알림 (A2A)', to:['A', 'C', 'D']}],
  ['a8', 2, {from:'C', text:'장애 알림 (A2A)', to:['A', 'B', 'D']}]];

const hangul = /[가-힣]/;
const MIDDLE_DOT = String.fromCharCode(0xb7);   // never written out, in this file either
const anchorsOf = (id, step) => ANCHORS.filter(row => row[0] === id && row[1] === step).map(row => row[4]);
// Same words, same keys, same order of keys.
const same = (mine, theirs, what) => assert.equal(JSON.stringify(mine), JSON.stringify(theirs), what);
const through = (map, code, where) => {
  assert.ok(Object.hasOwn(map, code), `${where}: a code the key maps do not know`);
  return map[code];
};
// Every state patch of a scenario with its place: base, 상황, then the steps.
const patchesOf = scenario => [['base', scenario.base], ['situation', scenario.situation.state],
  ...scenario.steps.map((step, index) => [`step ${index + 1}`, step.state])].filter(([, patch]) => patch);
function leaves(value, into = []) {
  if (typeof value === 'string') into.push(value);
  else if (value !== null && typeof value === 'object') for (const child of Object.values(value)) leaves(child, into);
  return into;
}

// A state patch of the concept page through the key map; `anchors` are the note anchors of that step (5.5), in order.
function ported(patch, anchors, where) {
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'f') out.focus = value;
    else if (key === 'lk') out.links = Object.fromEntries(Object.entries(value).map(([id, code]) => [id, through(LINK, code, where)]));
    else if (key === 'ch') out.chips = Object.fromEntries(Object.entries(value)
      .map(([id, texts]) => [id, texts.map(text => ({text, type: through(CHIP, text, where)}))]));
    else if (key === 'x') out.faults = {...value};
    else if (key === 'w') out.warnings = {...value};
    else if (key === 'tk') out.tokens = value.map(token => {
      const [path, code = ''] = token.split(':');
      return {path: path.split('>'), kind: through(TOKEN, code, where)};
    });
    else if (key === 'bm') out.beams = value.map(code => through(BEAM, code, where));
    else if (key === 'nt') {
      assert.equal(value.length, anchors.length, `${where}: as many notes as the anchor table has`);
      out.notes = value.map(([, , text, colour = ''], index) => ({at: anchors[index], text, tone: through(TONE, colour, where)}));
    }
    else if (key === 'a2') out.notice = {from: value[0], text: value[1], to: value[2] ?? SATELLITES.filter(id => id !== value[0])};
    else assert.equal(key, 'o', `${where}: a state key the key map does not know`);   // `o` is not ported
  }
  return out;
}

test('the module exports what the specification names and nothing else', () => {
  assert.deepEqual(Object.keys(data).sort(), ['BEAMS', 'CHIP_TYPES', 'LINKS', 'LINK_STATES', 'NAMES', 'NOTE_TONES', 'ORBITS', 'PASS',
    'PLACES', 'PLANES', 'ROLES', 'SATELLITES', 'SCENARIOS', 'SOFTWARE', 'TOKEN_KINDS', 'TONES', 'WORDS', 'chipType', 'scenarioById',
    'scenarioTexts'].sort());
  for (const name of ['chipType', 'scenarioById', 'scenarioTexts']) assert.equal(typeof data[name], 'function', name);
});

test('the eleven scenarios stand in the order of the concept page with its step counts', () => {
  assert.deepEqual(SCENARIOS.map(scenario => scenario.id), ['n1', 'n2', 'n3', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']);
  assert.deepEqual(SCENARIOS.map(scenario => scenario.steps.length), [5, 5, 4, 5, 5, 5, 4, 4, 4, 4, 5]);
  assert.deepEqual(SCENARIOS.map(scenario => scenario.kind),
    ['normal', 'normal', 'normal', ...Array(8).fill('abnormal')]);
  assert.deepEqual(SCENARIOS.map(scenario => scenario.no),
    ['정상 1', '정상 2', '정상 3', '비정상 1', '비정상 2', '비정상 3', '비정상 4', '비정상 5', '비정상 6', '비정상 7', '비정상 8']);
  // 상황, the steps and 확인 make 72 builds in all.
  assert.equal(SCENARIOS.reduce((sum, scenario) => sum + scenario.steps.length + 2, 0), 72);
  assert.deepEqual(SN.map(sn => sn.id), SCENARIOS.map(scenario => scenario.id), 'the same order as the concept page');
});

test('every text and every state key is the concept page word for word behind the key maps', () => {
  assert.equal(SN.length, 11);
  SN.forEach((sn, index) => {
    const scenario = SCENARIOS[index], at = sn.id;
    for (const key of Object.keys(sn)) assert.ok(SN_KEYS.includes(key), `${at}: a key of the concept page the port does not carry (${key})`);
    assert.deepEqual(Object.keys(scenario), SCENARIO_KEYS, `${at} keys`);
    for (const key of ['id', 'no', 'name', 'card']) assert.equal(scenario[key], sn[key], `${at} ${key}`);
    assert.equal(scenario.kind, through(KIND, sn.kind, at), `${at} kind`);
    assert.equal(scenario.sourceShort, sn.csrc, `${at} sourceShort`);
    assert.equal(scenario.source, sn.src, `${at} source`);
    assert.equal(scenario.ops, sn.ops ?? null, `${at} ops`);
    assert.deepEqual(Object.keys(scenario.situation), ['caption', 'text', 'state'], `${at} situation keys`);
    assert.equal(scenario.situation.caption, sn.c0, `${at} situation caption`);
    assert.equal(scenario.situation.text, sn.sit, `${at} situation text`);
    if (sn.b0) same(scenario.situation.state, ported(sn.b0, [], `${at} situation`), `${at} situation state`);
    else assert.equal(scenario.situation.state, null, `${at} situation state`);
    assert.ok(sn.lanes.every(lane => lane.length === 3), `${at} lanes`);
    same(scenario.lanes, sn.lanes.map(([id, title, subtitle]) => ({id, title, subtitle})), `${at} lanes`);
    same(scenario.base, ported(sn.base, [], `${at} base`), `${at} base`);
    assert.equal(scenario.steps.length, sn.steps.length, `${at} steps`);
    sn.steps.forEach((step, k) => {
      const mine = scenario.steps[k], where = `${at} step ${k + 1}`;
      assert.deepEqual(Object.keys(step), ['l', 't', 'cap', 'd', 'st'], `${where}: keys of the concept page`);
      assert.deepEqual(Object.keys(mine), ['lane', 'title', 'caption', 'detail', 'state'], `${where} keys`);
      assert.equal(mine.lane, step.l, `${where} lane`);
      assert.equal(mine.title, step.t.replaceAll('|', ' '), `${where} title`);
      assert.equal(mine.caption, step.cap, `${where} caption`);
      assert.equal(mine.detail, step.d, `${where} detail`);
      same(mine.state, ported(step.st, anchorsOf(at, k + 1), where), `${where} state`);
    });
    same(scenario.checks, sn.ok, `${at} checks`);
    assert.equal(scenario.software, sn.sw, `${at} software`);
    assert.equal(scenario.twin, sn.dt, `${at} twin`);
    assert.equal(scenario.more, sn.more ?? null, `${at} more`);
    // g2 and xn of the concept page.
    assert.equal(scenario.places.includes('G2'), Boolean(sn.g2), `${at} 지상국 2`);
    same(scenario.names, sn.g2 ? {G:'지상국 1'} : {}, `${at} names`);
    assert.equal(scenario.nodes.includes('X'), Boolean(sn.xn), `${at} 미확인 노드`);
  });
  // Only a1 and a8 open with a state of their own; three scenarios have a note under the checks.
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.situation.state).map(scenario => scenario.id), ['a1', 'a8']);
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.more !== null).map(scenario => scenario.id), ['a1', 'a3', 'a7']);
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.ops !== null).map(scenario => [scenario.id, scenario.ops]),
    [['n1', 'n'], ['a1', 'l'], ['a3', 'f']]);
});

test('not one Korean word is added to the concept page or dropped from it', () => {
  const theirs = new Set(leaves(SN).filter(text => hangul.test(text)).map(text => text.replaceAll('|', ' ')));
  const mine = new Set(leaves(SCENARIOS).filter(text => hangul.test(text)));
  for (const text of theirs) assert.ok(mine.has(text), `dropped: ${text}`);
  // The one name the port adds is the first station of 비정상 2 (specification 5.3).
  for (const text of mine) assert.ok(theirs.has(text) || text === '지상국 1', `added: ${text}`);
  assert.ok(leaves(SCENARIOS).every(text => !text.includes('|')), 'the line mark of a title is one space');
  // The arrows and the en dashes of the concept page are kept as written.
  const count = (list, mark) => list.reduce((sum, text) => sum + text.split(mark).length - 1, 0);
  for (const mark of ['→', '–']) {
    assert.ok(count(leaves(SCENARIOS), mark) > 0);
    assert.equal(count(leaves(SCENARIOS), mark), count(leaves(SN), mark));
  }
  // The eleven hold 322 different Korean strings on the screen (lane subtitles are not shown).
  const shown = new Set();
  for (const scenario of SCENARIOS) {
    const texts = [scenario.no, scenario.name, scenario.card, scenario.sourceShort, scenario.source, scenario.situation.caption,
      scenario.situation.text, scenario.software, scenario.twin, scenario.more, ...scenario.checks,
      ...scenario.lanes.map(lane => lane.title), ...scenario.steps.flatMap(step => [step.title, step.caption, step.detail])];
    for (const [, patch] of patchesOf(scenario)) {
      texts.push(...Object.values(patch.chips ?? {}).flat().map(chip => chip.text), ...Object.values(patch.faults ?? {}),
        ...Object.values(patch.warnings ?? {}), ...(patch.notes ?? []).map(note => note.text), patch.notice?.text);
    }
    for (const text of texts) if (text && hangul.test(text)) shown.add(text);
  }
  assert.equal(shown.size, 322);
});

test('each scenario carries the new keys of the specification table', () => {
  assert.deepEqual(Object.keys(ADDED), SCENARIOS.map(scenario => scenario.id));
  for (const scenario of SCENARIOS) {
    const row = ADDED[scenario.id];
    assert.deepEqual([...scenario.nodes], row.nodes, `${scenario.id} nodes`);
    assert.deepEqual([...scenario.places], row.places, `${scenario.id} places`);
    assert.deepEqual({...scenario.names}, row.names, `${scenario.id} names`);
    assert.equal(scenario.start_s, row.start_s, `${scenario.id} start_s`);
    assert.equal(scenario.steps.length, row.steps, `${scenario.id} steps`);
  }
});

test('every chip carries the type chipType gives, and the chips are the 22 of the specification', () => {
  const seen = new Set();
  for (const scenario of SCENARIOS) for (const [where, patch] of patchesOf(scenario)) {
    for (const [id, chips] of Object.entries(patch.chips ?? {})) for (const chip of chips) {
      assert.deepEqual(Object.keys(chip), ['text', 'type'], `${scenario.id} ${where} ${id}`);
      assert.equal(chip.type, chipType(chip.text), `${scenario.id} ${where} ${chip.text}`);
      assert.ok(CHIP_TYPES.includes(chip.type));
      seen.add(chip.text);
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(CHIP).sort());
  assert.equal(seen.size, 22);
  for (const [text, type] of Object.entries(CHIP)) assert.equal(chipType(text), type, text);
  assert.deepEqual(Object.keys(CHIPS).sort(), [...CHIP_TYPES].sort(), 'every type has a chip');
  // The order of the rules: the first that holds wins.
  assert.equal(chipType('경보 전송 대기'), 'alert');
  assert.equal(chipType('처리 대기 3건'), 'warn');
  assert.equal(chipType('사본 보관'), 'hold');
  assert.equal(chipType('새 사본 못 씀'), 'bad');
  assert.equal(chipType('새 사본'), 'new');
  assert.equal(chipType('원본의 사본'), 'copy');
  assert.equal(chipType('원본 로그'), 'original');
  assert.equal(chipType('영상'), 'data');
  assert.equal(chipType(''), 'data');
  assert.equal(chipType(), 'data');
});

test('the 19 note pills stand at the anchors of the specification, and the four A2A notices name their receivers', () => {
  const notes = [], notices = [];
  for (const scenario of SCENARIOS) {
    for (const patch of [scenario.base, scenario.situation.state]) {
      assert.equal(patch?.notes, undefined, `${scenario.id}: notes belong to a step`);
      assert.equal(patch?.notice, undefined, `${scenario.id}: a notice belongs to a step`);
    }
    scenario.steps.forEach((step, index) => {
      for (const note of step.state.notes ?? []) {
        assert.deepEqual(Object.keys(note), ['at', 'text', 'tone']);
        notes.push([scenario.id, index + 1, note.text, note.tone, note.at]);
      }
      if (step.state.notice) {
        assert.deepEqual(Object.keys(step.state.notice), ['from', 'text', 'to']);
        notices.push([scenario.id, index + 1, {...step.state.notice, to: [...step.state.notice.to]}]);
      }
    });
  }
  assert.deepEqual(notes, ANCHORS);
  assert.equal(notes.length, 19);
  assert.deepEqual(notices, NOTICES);
  assert.ok(notes.every(note => NOTE_TONES.includes(note[3])));
});

test('every id a state names is one its scenario has', () => {
  let steps = 0;
  for (const scenario of SCENARIOS) {
    const points = new Set([...scenario.nodes, ...scenario.places]);
    const link = id => Object.hasOwn(LINKS, id) && LINKS[id].every(end => scenario.nodes.includes(end));
    const at = text => `${scenario.id} ${text}`;
    assert.deepEqual(scenario.nodes.slice(0, 4), [...SATELLITES], at('nodes'));
    assert.ok(scenario.nodes.every(id => Object.hasOwn(ORBITS, id)), at('every node has an orbit'));
    assert.ok(scenario.places.every(id => Object.hasOwn(PLACES, id)), at('places'));
    assert.ok(Object.keys(scenario.names).every(id => points.has(id)), at('names'));
    const lanes = scenario.lanes.map(lane => lane.id);
    assert.equal(new Set(lanes).size, lanes.length, at('lane ids'));
    for (const step of scenario.steps) {
      steps += 1;
      assert.ok(lanes.includes(step.lane), at(`lane ${step.lane}`));
      assert.ok(SATELLITES.includes(step.state.focus), at('every step has a focus'));
    }
    for (const [where, patch] of patchesOf(scenario)) {
      const here = text => at(`${where} ${text}`);
      for (const key of Object.keys(patch)) assert.ok(PATCH_KEYS.includes(key), here(key));
      if ('focus' in patch) assert.ok(SATELLITES.includes(patch.focus), here('focus'));
      for (const [id, state] of Object.entries(patch.links ?? {})) {
        assert.ok(link(id), here(`link ${id}`));
        assert.ok(LINK_STATES.includes(state), here(`link state ${state}`));
      }
      for (const key of ['chips', 'faults', 'warnings']) {
        assert.ok(Object.keys(patch[key] ?? {}).every(id => SATELLITES.includes(id)), here(key));
      }
      for (const text of [...Object.values(patch.faults ?? {}), ...Object.values(patch.warnings ?? {})]) assert.equal(typeof text, 'string');
      for (const id of patch.beams ?? []) {
        assert.ok(Object.hasOwn(BEAMS, id), here(`beam ${id}`));
        assert.ok(points.has(BEAMS[id].from) && points.has(BEAMS[id].to), here(`ends of beam ${id}`));
      }
      for (const token of patch.tokens ?? []) {
        assert.deepEqual(Object.keys(token), ['path', 'kind']);
        assert.ok(TOKEN_KINDS.includes(token.kind), here(`token kind ${token.kind}`));
        assert.ok(token.path.length >= 2, here('token path'));
        for (const point of token.path) assert.ok(points.has(point), here(`token point ${point}`));
        // Each hop runs along a link this patch sets carrying that way, or along a beam of this patch.
        for (let hop = 0; hop + 1 < token.path.length; hop++) {
          const from = token.path[hop], to = token.path[hop + 1];
          const carrying = Object.entries(patch.links ?? {}).some(([id, state]) =>
            (state === 'route' && LINKS[id][0] === from && LINKS[id][1] === to) ||
            (state === 'reverse' && LINKS[id][1] === from && LINKS[id][0] === to));
          const beamed = (patch.beams ?? []).some(id => {
            const ends = [BEAMS[id].from, BEAMS[id].to];
            return from !== to && ends.includes(from) && ends.includes(to);
          });
          assert.ok(carrying || beamed, here(`hop ${from} to ${to}`));
        }
      }
      for (const note of patch.notes ?? []) {
        assert.ok(SATELLITES.includes(note.at) || scenario.places.includes(note.at) || link(note.at), here(`note anchor ${note.at}`));
        assert.ok(NOTE_TONES.includes(note.tone), here(`note tone ${note.tone}`));
      }
      if (patch.notice) {
        const {from, to} = patch.notice;
        assert.ok(SATELLITES.includes(from), here('notice sender'));
        assert.ok(to.length > 0 && to.every(id => SATELLITES.includes(id) && id !== from), here('notice receivers'));
        assert.equal(new Set(to).size, to.length, here('notice receivers once each'));
      }
    }
  }
  assert.equal(steps, 50);
  // The rogue node and its link belong to 비정상 7 only, the second station to 비정상 2 only, 촬영 지역 to 정상 1 and 2.
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.nodes.includes('X')).map(scenario => scenario.id), ['a7']);
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.places.includes('G2')).map(scenario => scenario.id), ['a2']);
  assert.deepEqual(SCENARIOS.filter(scenario => scenario.places.includes('T')).map(scenario => scenario.id), ['n1', 'n2']);
  assert.deepEqual(SCENARIOS.filter(scenario => patchesOf(scenario).some(([, patch]) => 'XB' in (patch.links ?? {})))
    .map(scenario => scenario.id), ['a7']);
});

test('the pass, the orbits and the places have the numbers of the specification', () => {
  assert.deepEqual(PASS, {epoch_utc:'2027-04-05T02:00:00Z', epoch_unix_s:1806890400, orbit_rate:1, build_s:8, mask_deg:10});
  assert.equal(Date.parse(PASS.epoch_utc) / 1000, PASS.epoch_unix_s, 'the two forms of the epoch are one moment');
  assert.deepEqual(ORBITS, {
    A:{altitude_km:500, inclination_deg:97.401808, raan_deg:354.591579, phase_deg:33.677558},
    B:{altitude_km:500, inclination_deg:97.401808, raan_deg:354.591579, phase_deg:38.077558},
    C:{altitude_km:500, inclination_deg:97.401808, raan_deg:357.091579, phase_deg:35.277558},
    D:{altitude_km:500, inclination_deg:97.401808, raan_deg:357.091579, phase_deg:39.677558},
    X:{altitude_km:560, inclination_deg:97.401808, raan_deg:352.091579, phase_deg:39.577558}});
  assert.deepEqual(PLACES, {
    G:{kind:'station', latitude:36.37, longitude:127.36},
    G2:{kind:'station', latitude:34.43, longitude:127.54},
    T:{kind:'target', latitude:33.36, longitude:126.53}});
  // Two satellites of a plane fly one orbit 4.4 degrees apart; plane 2 lies 2.5 degrees east and 1.6 degrees ahead.
  for (const plane of PLANES) {
    const [rear, front] = plane.satellites.map(id => ORBITS[id]);
    assert.equal(rear.raan_deg, front.raan_deg, plane.id);
    assert.ok(Math.abs(front.phase_deg - rear.phase_deg - 4.4) < 1e-9, plane.id);
  }
  assert.ok(Math.abs(ORBITS.C.raan_deg - ORBITS.A.raan_deg - 2.5) < 1e-9);
  assert.ok(Math.abs(ORBITS.C.phase_deg - ORBITS.A.phase_deg - 1.6) < 1e-9);
});

test('the ids, the words of the page and the colours are the ones the other parts are written against', () => {
  assert.deepEqual(SATELLITES, ['A', 'B', 'C', 'D']);
  assert.deepEqual(ROLES, {A:'촬영, 원본', B:'사본 1, 중계', C:'사본 2', D:'지상국 교신'});
  assert.deepEqual(NAMES, {A:'위성 A', B:'위성 B', C:'위성 C', D:'위성 D', X:'미확인 노드', G:'지상국', G2:'지상국 2', T:'촬영 지역'});
  assert.deepEqual(PLANES, [{id:'P1', name:'궤도면 1', satellites:['A', 'B']}, {id:'P2', name:'궤도면 2', satellites:['C', 'D']}]);
  assert.deepEqual(LINKS, {AB:['A', 'B'], CD:['C', 'D'], AC:['A', 'C'], BD:['B', 'D'], XB:['X', 'B']});
  assert.deepEqual(LINK_STATES, ['normal', 'route', 'reverse', 'planned', 'cut', 'unused', 'hidden']);
  assert.deepEqual(BEAMS, {
    image:{from:'A', to:'T', look:'glow', tone:'raw'},
    downlink:{from:'D', to:'G', look:'glow', tone:'data'},
    downlink_2:{from:'C', to:'G2', look:'glow', tone:'data'},
    uplink:{from:'G', to:'D', look:'dash', tone:'ask'},
    downlink_failed:{from:'D', to:'G', look:'dash', tone:'alert'}});
  assert.deepEqual(TOKEN_KINDS, ['data', 'raw', 'copy', 'alert', 'forged']);
  assert.deepEqual(CHIP_TYPES, ['data', 'original', 'copy', 'new', 'hold', 'bad', 'log', 'warn', 'alert']);
  assert.deepEqual(NOTE_TONES, ['good', 'info', 'bad', 'warn', 'ask', 'plain']);
  assert.deepEqual(SOFTWARE, ['영상 선별 AI', '운용 판단 AI', '보안 SW', '데이터 분산 저장 SW', '데이터 전달 SW', '이상 탐지 복구 AI', '노드 운용 SW', '구동 SW']);
  assert.deepEqual(WORDS, {
    page:'운용 시나리오', list:'시나리오', satellite:'위성', player:'재생',
    normal:'정상', abnormal:'비정상', situation:'상황', checks:'확인', software:'관련 SW', twin:'DT에서 재현',
    onboard:'탑재 SW 8종', watching:'상시 감시', acting:'이번 단계 동작',
    play:'재생', pause:'일시정지', replay:'처음부터 재생', previous:'이전 단계', next:'다음 단계', follow:'군집 추적 시점',
    sun:'시나리오 시각',
    cut:'단절', blocked:'차단', failed:'연결 실패',
    legend:{data:'데이터', raw:'원시 영상', copy:'사본', alert:'긴급 경보', forged:'위조 데이터', planned:'계획 경로', unused:'사용 중지'},
    status:{loading:'운용 시나리오 불러오는 중', ready:'', error:'운용 시나리오 표시 실패', imagery_error:'지구 영상 수신 오류',
      no_engine:'지도 엔진 미준비', open_failed:'운용 시나리오 열기 실패'}});
  assert.deepEqual(TONES, {
    canvas:{link:'#8fc6e0', data:'#5cc8f5', raw:'#f3b65c', copy:'#8fe0b4', alert:'#e0705f', ask:'#b29af5',
      forged:'#aab3bf', forged_rim:'#3d3d3d', plane:'#b4c2d6', white:'#ffffff'},
    dom:{dark:{original:'#f3b65c', ask:'#b29af5'}, light:{original:'#8a4a06', ask:'#7a3fc8'}}});
  // Every tone a beam or a bead names has a canvas colour, every legend entry is a bead kind or a link state.
  for (const beam of Object.values(BEAMS)) assert.ok(Object.hasOwn(TONES.canvas, beam.tone), beam.tone);
  for (const kind of TOKEN_KINDS) assert.ok(Object.hasOwn(TONES.canvas, kind) && Object.hasOwn(WORDS.legend, kind), kind);
  for (const key of Object.keys(WORDS.legend)) assert.ok(TOKEN_KINDS.includes(key) || LINK_STATES.includes(key), key);
  assert.ok(Object.keys(NAMES).every(id => Object.hasOwn(ORBITS, id) || Object.hasOwn(PLACES, id)));
  assert.ok(Object.values(LINKS).every(ends => ends.length === 2 && ends.every(id => Object.hasOwn(ORBITS, id))));
});

test('the eight onboard SW are spelled as the steps spell them', () => {
  // How many of the eight a step names in its detail or its caption (the node card lights these rows).
  const lit = Object.fromEntries(SCENARIOS.map(scenario => [scenario.id, scenario.steps.map(step =>
    SOFTWARE.filter(name => step.detail.includes(name) || step.caption.includes(name)).length)]));
  assert.deepEqual(lit, {n1:[1, 2, 0, 1, 0], n2:[1, 1, 1, 0, 0], n3:[0, 2, 1, 0], a1:[1, 1, 2, 0, 0], a2:[0, 0, 1, 0, 0],
    a3:[1, 0, 1, 2, 0], a4:[2, 0, 1, 0], a5:[1, 1, 1, 0], a6:[1, 0, 0, 0], a7:[0, 1, 0, 0], a8:[0, 0, 1, 0, 0]});
  assert.equal(Object.values(lit).flat().filter(count => count > 0).length, 23);
  assert.equal(SOFTWARE.length, 8);
  for (const name of SOFTWARE) assert.ok(SCENARIOS.some(scenario => scenario.software.includes(name)), name);
});

test('scenarioById gives the scenario of an id or null', () => {
  for (const scenario of SCENARIOS) assert.equal(scenarioById(scenario.id), scenario);
  for (const id of ['', 'n4', 'N1', 'constructor', undefined, null, 1]) assert.equal(scenarioById(id), null);
});

test('scenarioTexts lists every string that can reach the screen once, first seen first', () => {
  const texts = scenarioTexts();
  assert.equal(new Set(texts).size, texts.length, 'each once');
  assert.ok(texts.every(text => typeof text === 'string' && text !== ''), 'no empty string');
  assert.ok(texts.every(text => !text.includes(MIDDLE_DOT)), 'no middle dot');
  assert.ok(texts.every(text => !text.includes('|')));
  for (const text of ['정상 3종', '비정상 8종', '11종', '위성 A', '상시 감시']) assert.ok(texts.includes(text), text);
  // Everything the scenarios can show (lane subtitles are not shown), then the words of the page.
  const expected = new Set();
  for (const scenario of SCENARIOS) {
    for (const text of [scenario.no, scenario.name, scenario.card, scenario.sourceShort, scenario.source, scenario.situation.caption,
      scenario.situation.text, ...scenario.lanes.map(lane => lane.title), ...Object.values(scenario.names),
      ...scenario.steps.flatMap(step => [step.title, step.caption, step.detail]), ...scenario.checks, scenario.software,
      scenario.twin, scenario.more]) expected.add(text);
    for (const [, patch] of patchesOf(scenario)) {
      for (const text of [...Object.values(patch.chips ?? {}).flat().map(chip => chip.text), ...Object.values(patch.faults ?? {}),
        ...Object.values(patch.warnings ?? {}), ...(patch.notes ?? []).map(note => note.text), patch.notice?.text]) expected.add(text);
    }
  }
  for (const text of [...leaves(NAMES), ...leaves(ROLES), ...PLANES.map(plane => plane.name), ...SOFTWARE, ...leaves(WORDS),
    '정상 3종', '비정상 8종', '11종']) expected.add(text);
  for (const empty of ['', null, undefined]) expected.delete(empty);
  for (const text of expected) assert.ok(texts.includes(text), `missing: ${text}`);
  assert.equal(texts.length, expected.size, 'nothing besides');
  // First seen first: a scenario's own strings in the order of 5.6, the scenarios in order, the page words, the counted heads.
  assert.deepEqual(texts.slice(0, 8), ['정상 1', '기본 흐름', '촬영에서 지상 수신까지', 'OS-00', 'OS-00 (본연구 자료 17, 75쪽)',
    '상황: 위성 A가 촬영 지역 위를 지남', '위성 A가 영상을 찍어 처리하고 사본을 둔 뒤 지상국으로 보냄', '위성 A']);
  assert.deepEqual(texts.slice(-3), ['정상 3종', '비정상 8종', '11종']);
  const place = text => texts.indexOf(text);
  assert.ok(place('촬영, 선별') < place('선별 영상') && place('선별 영상') < place('보호, 저장'), 'a step, then its chips, then the next step');
  assert.ok(place('결과가 지상국에 도착') < place('데이터 발생 시각표, 교신 계획, 링크 가시성'), 'checks before the twin line');
  assert.ok(place('데이터 발생 시각표, 교신 계획, 링크 가시성') < place('정상 2'), 'one scenario after the other');
  assert.ok(place('복구 순서대로 정상화') < place('촬영 지역') && place('촬영 지역') < place('지상국 교신'),
    'the scenarios, then the names, then the roles');
  assert.ok(place('지상국 교신') < place('궤도면 1') && place('궤도면 2') < place('구동 SW') && place('구동 SW') < place('운용 시나리오'),
    'roles, planes, onboard SW, page words');
  // A list of its own each call.
  const again = scenarioTexts();
  assert.notEqual(again, texts);
  again.length = 0;
  assert.equal(scenarioTexts().length, texts.length);
});

test('everything exported is frozen all the way down', () => {
  let objects = 0;
  const frozen = (value, path) => {
    if (value === null || typeof value !== 'object') return;
    objects += 1;
    assert.ok(Object.isFrozen(value), `${path} is frozen`);
    for (const [key, child] of Object.entries(value)) frozen(child, `${path}.${key}`);
  };
  for (const [name, value] of Object.entries(data)) if (typeof value !== 'function') frozen(value, name);
  assert.ok(objects > 500, 'the walk reached the states');
  assert.throws(() => { SCENARIOS[0].steps[0].state.chips.A.push({text:'원본', type:'original'}); }, TypeError);
  assert.throws(() => { SCENARIOS[0].steps[0].state.focus = 'B'; }, TypeError);
  assert.throws(() => { WORDS.legend.data = ''; }, TypeError);
  assert.throws(() => { ORBITS.A.altitude_km = 0; }, TypeError);
  assert.throws(() => { SCENARIOS.push({}); }, TypeError);
});

test('the module stands alone: no page object, no request, no timer, no other module', () => {
  for (const word of ['document', 'window', 'fetch(', 'setTimeout', 'import ']) assert.ok(!source.includes(word), word);
  assert.doesNotMatch(source, /\bimport\b|\brequire\s*\(|\bglobalThis\b|localStorage|sessionStorage|setInterval|requestAnimationFrame/);
  assert.ok(!source.includes(MIDDLE_DOT), 'no middle dot');
  assert.ok(!source.includes('\r'), 'LF line endings');
  assert.notEqual(source.charCodeAt(0), 0xfeff, 'no byte order mark');
});
