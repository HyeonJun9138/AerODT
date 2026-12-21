import {browserResourceFile} from './web_resource_paths.mjs';
// 운용 시나리오 viewer in English: the page's own dictionary (language/en/satellite_odt.json) says every string the
// viewer can show, read through the real phrasebook in the order a Satellite page loads its dictionaries
// (build specification, sections 13 and 14).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Phrasebook, dictionaryFiles} from '../../../platform/web/shell/interior_language.js';
import {NAMES, PLANES, SATELLITES, SCENARIOS, SOFTWARE, WORDS, scenarioTexts}
  from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js';

const web = new URL('../../../platform/web/', import.meta.url);
const read = path => readFileSync(browserResourceFile('/static/'+ path), 'utf8');
const OWN = 'language/en/satellite_odt.json';
// The tooltip space_view.js makes from WORDS.sun for the sun choice of this page.
const SUN_TIP = `${WORDS.sun}의 해 위치`;
const hangul = /[가-힣]/;
// Made from its code so that this file holds no middle dot itself (U+00B7).
const MIDDLE_DOT = String.fromCharCode(0xb7);
// Curly quotes and the ellipsis (U+2018, U+2019, U+201C, U+201D, U+2026): plain quotes and three stops are the house form.
const TYPOGRAPHIC = new RegExp(`[${String.fromCharCode(0x2018, 0x2019, 0x201c, 0x201d, 0x2026)}]`);
const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;
const LATIN = /[A-Za-z][A-Za-z0-9-]*/g;
const count = (text, mark) => text.split(mark).length - 1;

// Page order: the shared files, then the Satellite files as the index lists them. Until the index names the new file
// it is read last, which is where the integration step puts it (the third file of the Satellite group).
const index = JSON.parse(read('language/index.json'));
const listed = dictionaryFiles(index, 'en', 'satellite').map(file => file.replace('/static/', ''));
const order = listed.includes(OWN) ? listed : [...listed, OWN];
const earlierFiles = order.slice(0, order.indexOf(OWN));

const ownText = read(OWN);
const own = JSON.parse(ownText);
const earlier = new Phrasebook();
const heldBy = new Map();
for (const file of earlierFiles) {
  const entries = JSON.parse(read(file));
  for (const key of Object.keys(entries)) if (!heldBy.has(key.trim())) heldBy.set(key.trim(), file);
  earlier.add(entries);
}
const page = new Phrasebook();
for (const file of order) page.add(JSON.parse(read(file)));

const shown = [...scenarioTexts(), SUN_TIP];
const korean = shown.filter(text => hangul.test(text));

test('the dictionary is one flat object of text: UTF-8, LF line ends, no byte order mark, one phrase a line', () => {
  const bytes = readFileSync(new URL(OWN, web));
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'no byte order mark');
  assert.equal(bytes.includes(0x0d), false, 'LF line ends only');
  assert.doesNotThrow(() => new TextDecoder('utf-8', {fatal: true}).decode(bytes), 'valid UTF-8');
  assert.ok(own !== null && typeof own === 'object' && !Array.isArray(own), 'one object');
  assert.ok(ownText.startsWith('{\n') && ownText.endsWith('"\n}\n'), 'braces on lines of their own, one line feed at the end');
  // A key written twice would be dropped silently by JSON.parse, so the lines themselves are counted.
  const lines = ownText.split('\n').slice(1, -2);
  const written = [];
  for (const [at, line] of lines.entries()) {
    assert.match(line, /^  "/, `line ${at + 2} is one entry`);
    const entry = JSON.parse(`{${line.replace(/,$/, '')}}`);
    assert.equal(Object.keys(entry).length, 1, `line ${at + 2} holds one phrase`);
    written.push(Object.keys(entry)[0]);
  }
  assert.equal(new Set(written).size, written.length, 'no phrase is written twice');
  assert.deepEqual([...written].sort(), Object.keys(own).sort());
  assert.ok(written.length > 300, `the dictionary holds the viewer's text (${written.length})`);
});

test('every entry is a Korean phrase and its English: no Korean left, no middle dot, the same holes', () => {
  const problems = [];
  for (const [phrase, english] of Object.entries(own)) {
    if (!hangul.test(phrase)) problems.push(`${phrase}: key without Korean`);
    if (phrase !== phrase.trim()) problems.push(`${phrase}: key with a space at an end`);
    if (typeof english !== 'string' || !english.trim()) { problems.push(`${phrase}: empty`); continue; }
    if (hangul.test(english)) problems.push(`${phrase}: Korean left in "${english}"`);
    if (phrase.includes(MIDDLE_DOT) || english.includes(MIDDLE_DOT)) problems.push(`${phrase}: middle dot`);
    // The same rule the dictionary test of the house applies to every file of the index.
    const holes = count(phrase, '{}'), plain = count(english, '{}');
    const numbered = [...new Set([...english.matchAll(/\{(\d+)\}/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
    if (plain && numbered.length) problems.push(`${phrase}: {} mixed with {n}`);
    else if (numbered.length ? numbered.join() !== Array.from({length: holes}, (_, i) => i + 1).join() : plain !== holes) {
      problems.push(`${phrase}: holes differ in "${english}"`);
    }
  }
  assert.deepEqual(problems, []);
});

test('no entry repeats a phrase an earlier dictionary of the page holds with another English', () => {
  assert.ok(earlierFiles.includes('language/en/satellite.json') && earlierFiles.includes('language/en/satellite_server.json'),
    'the two Satellite dictionaries are read before this one');
  assert.ok(earlierFiles.length > 2, 'the shared dictionaries are read first');
  const problems = [];
  for (const [phrase, english] of Object.entries(own)) {
    // The first English a phrase was given wins, so such an entry would never be shown.
    const first = earlier.exact.get(phrase);
    if (first !== undefined && first !== english) problems.push(`${phrase}: "${first}" in ${heldBy.get(phrase) ?? 'an earlier file'}, "${english}" here`);
  }
  assert.deepEqual(problems, []);
});

test('read in the order of a Satellite page, every string the viewer shows is said in English', () => {
  assert.ok(korean.length > 300, `the data lists the viewer's strings (${korean.length})`);
  assert.ok(shown.includes('정상 3종') && shown.includes('위성 A') && shown.includes('상시 감시'));
  const problems = [];
  for (const text of shown) {
    const said = page.translate(text);
    if (!hangul.test(text)) { if (said !== text) problems.push(`${text}: text without Korean was changed to "${said}"`); continue; }
    if (said === text) problems.push(`${text}: not said`);
    else if (hangul.test(said)) problems.push(`${text}: Korean left in "${said}"`);
    else if (!said.trim()) problems.push(`${text}: said as nothing`);
  }
  assert.deepEqual(problems, []);
  assert.deepEqual([...page.misses], [], 'the phrasebook met nothing it could not say');
});

test('each phrase is written whole, and the dictionary holds nothing the viewer does not show', () => {
  // A whole string of this page is a key here, unless an earlier file of the page already holds that very string
  // (then its English stands there: the first one wins). Nothing leans on pieces or counted forms of other pages.
  const missing = korean.filter(text => !(text in own) && !earlier.exact.has(text));
  assert.deepEqual(missing, [], 'strings of the viewer that are in no dictionary as a whole');
  const unknown = Object.keys(own).filter(phrase => !shown.includes(phrase));
  assert.deepEqual(unknown, [], 'entries that are no string of the viewer (a misspelt key is never met on the screen)');
  const both = Object.keys(own).filter(phrase => earlier.exact.has(phrase));
  assert.deepEqual(both, [], 'a phrase an earlier file holds is left to that file');
});

test('the nouns of the page are the ones the specification fixes', () => {
  // Two nouns of the specification are not pinned here: 정상 and 연결 실패 stand in a shared dictionary that is read
  // first ("Normal", "Connection failed"), and the first English a phrase was given wins. By the specification 정상
  // is not shown alone on this page (only numbered and counted, pinned below); 연결 실패 is shown as the shared file says it.
  const fixed = {
    '운용 시나리오': 'Operating scenarios', '비정상': 'Off-nominal', '상황': 'Situation', '확인': 'Checks',
    '관련 SW': 'Related SW', 'DT에서 재현': 'Reproduced in the DT', '위성 A': 'Satellite A', '지상국': 'Ground station',
    '촬영 지역': 'Imaging area', '궤도면 1': 'Orbit plane 1', '미확인 노드': 'Unknown node',
    '원본': 'Original', '사본': 'Copy', '새 사본': 'New copy', '단절': 'Link down', '차단': 'Blocked',
    '계획 경로': 'Planned route', '사용 중지': 'Not in use', '원시 영상': 'Raw imagery', '긴급 경보': 'Urgent alert',
    '위조 데이터': 'Forged data', '탑재 SW 8종': '8 onboard SW', '상시 감시': 'Always watching',
    '이번 단계 동작': 'Acting in this step', '군집 추적 시점': 'Follow the formation'};
  for (const [phrase, english] of Object.entries(fixed)) {
    assert.ok(shown.includes(phrase), `${phrase} is a string of the viewer`);
    assert.equal(page.translate(phrase), english, phrase);
  }
  assert.deepEqual(SOFTWARE.map(name => page.translate(name)), ['Image selection AI', 'Operations decision AI', 'Security SW',
    'Distributed data storage SW', 'Data delivery SW', 'Anomaly detection and recovery AI', 'Node operations SW', 'Drive SW']);
  assert.deepEqual(SATELLITES.map(id => page.translate(NAMES[id])), ['Satellite A', 'Satellite B', 'Satellite C', 'Satellite D']);
  assert.deepEqual(PLANES.map(plane => page.translate(plane.name)), ['Orbit plane 1', 'Orbit plane 2']);
  // The number of a scenario is said with the noun of its kind: Nominal 1 to 3, Off-nominal 1 to 8.
  const numbers = {normal: 0, abnormal: 0};
  for (const scenario of SCENARIOS) {
    numbers[scenario.kind] += 1;
    const noun = scenario.kind === 'normal' ? 'Nominal' : 'Off-nominal';
    assert.equal(page.translate(scenario.no), `${noun} ${numbers[scenario.kind]}`, scenario.id);
  }
  assert.equal(page.translate(`${WORDS.normal} ${numbers.normal}종`), '3 nominal');
  assert.equal(page.translate(`${WORDS.abnormal} ${numbers.abnormal}종`), '8 off-nominal');
});

test('a whole phrase of this page is said its own way, not through a counted form of another page', () => {
  // The Satellite dictionary counts ground stations and planes ("지상국 {}", "궤도면 {}") and a shared one says 저장
  // as a button; here these are a name, a name and a fill level.
  assert.equal(page.translate('지상국 1'), 'Ground station 1');
  assert.equal(page.translate(NAMES.G2), 'Ground station 2');
  assert.equal(page.translate('지상국 1, 2'), 'Ground stations 1, 2');
  assert.equal(page.translate('저장 92%'), 'Storage 92%');
  assert.equal(page.translate('저장 70%'), 'Storage 70%');
  assert.equal(page.translate('촬영, 선별'), 'Imaging, selection');
  assert.equal(page.translate('B → D → 지상국'), 'B → D → Ground station');
  // The sun choice of the 시각화 tool: its label and the tooltip made from it.
  assert.equal(page.translate(WORDS.sun), 'Scenario time');
  assert.equal(SUN_TIP, '시나리오 시각의 해 위치');
  assert.equal(page.translate(SUN_TIP), 'Sun position at the scenario time');
  // Text around the phrase is kept as the layer keeps it.
  assert.equal(page.translate('  위성 A '), '  Satellite A ');
});

test('English keeps the arrows, dashes, brackets, numbers and Latin words of the document', () => {
  const problems = [];
  for (const [phrase, english] of Object.entries(own)) {
    for (const mark of ['→', '–', '(', ')', '/', '%']) {
      if (count(phrase, mark) !== count(english, mark)) problems.push(`${phrase}: ${mark} differs in "${english}"`);
    }
    const numbers = text => (text.match(NUMBER) ?? []).sort().join(' ');
    if (numbers(phrase) !== numbers(english)) problems.push(`${phrase}: numbers differ in "${english}"`);
    // A, B, C, D, SW, AI, A2A, CGR, Catalog, What-if, s, ms: each as often as the Korean writes it, at least.
    const words = (english.match(LATIN) ?? []);
    for (const word of new Set(phrase.match(LATIN) ?? [])) {
      const wanted = (phrase.match(LATIN) ?? []).filter(other => other === word).length;
      if (words.filter(other => other === word).length < wanted) problems.push(`${phrase}: ${word} missing in "${english}"`);
    }
  }
  assert.deepEqual(problems, []);
});

test('English is short noun form: a capital or a figure first, no full stop at the end, single spaces', () => {
  const problems = [];
  for (const [phrase, english] of Object.entries(own)) {
    if (english !== english.trim()) problems.push(`${phrase}: space at an end of "${english}"`);
    if (/ {2,}/.test(english)) problems.push(`${phrase}: two spaces in "${english}"`);
    if (/[.!?]$/.test(english)) problems.push(`${phrase}: full stop at the end of "${english}"`);
    if (!/^[A-Z0-9]/.test(english)) problems.push(`${phrase}: "${english}" does not begin with a capital or a figure`);
    if (TYPOGRAPHIC.test(english)) problems.push(`${phrase}: curly quote or ellipsis in "${english}"`);
  }
  assert.deepEqual(problems, []);
});

test('once the index names the dictionary, it is a Satellite file read after the two it stands on', () => {
  const groups = index.en ?? {};
  const path = `/static/${OWN}`;
  const holders = Object.entries(groups).filter(([, files]) => files.includes(path)).map(([group]) => group);
  if (!holders.length) return;   // the integration step has not added the line yet
  assert.deepEqual(holders, ['satellite'], 'listed for Satellite pages only');
  const at = name => groups.satellite.indexOf(`/static/language/en/${name}`);
  assert.ok(at('satellite_odt.json') > at('satellite.json') && at('satellite_odt.json') > at('satellite_server.json'));
  assert.equal(groups.satellite.filter(file => file === path).length, 1, 'listed once');
});
