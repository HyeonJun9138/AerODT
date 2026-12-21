import {browserResourceFile} from './web_resource_paths.mjs';
// 운용 시나리오 viewer, the model: story time, the state of a build as the concept page's own snState gives it,
// and the display list the stage and the overlay draw (build specification, sections 6 and 14).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const web = name => browserResourceFile('/static/'+name);
const file = web('domains/satellite/odt/scenario/odt_scenario_model.js');
const source = readFileSync(file, 'utf8');
const model = await import(file.href);
const {TIMING, buildCount, storyLength, lastStory, clampStory, buildAt, insideBuild, buildStart, buildRest, buildKind, atEnd,
  orbitSeconds, advance, stateAt, linkState, actingOf, cardOf, captionOf, stepRows, scenarioGroups, neighbour, nodeCard, legendOf,
  tokenAt, arrivalOf, chipsAt, sceneAt} = model;
const {PASS, SATELLITES, ROLES, NAMES, PLANES, LINKS, BEAMS, TOKEN_KINDS, CHIP_TYPES, NOTE_TONES, SOFTWARE, WORDS, SCENARIOS,
  scenarioById, chipType, scenarioTexts} = await import(web('domains/satellite/odt/scenario/odt_scenario_data.js').href);

const MIDDLE_DOT = String.fromCharCode(0xb7);
const S = id => scenarioById(id);
// The display list of a scenario `inside` seconds into one of its builds.
const at = (id, build, inside, options) => sceneAt(S(id), build * 8 + inside, options);
// The display list at the last frame of a build: everything of the build in place.
const rest = (id, build, options) => sceneAt(S(id), buildRest(build), options);
const near = (actual, expected, message = '', tolerance = 1e-9) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not ${expected}`);
const linkOf = (display, id) => display.links.find(link => link.id === id) ?? null;
const nodeOf = (display, id) => display.nodes.find(node => node.id === id);
const placeOf = (display, id) => display.places.find(place => place.id === id);
const texts = list => list.map(item => item.text);
// Chips by node, nodes without one left out.
const chipsOf = display => Object.fromEntries(display.nodes.filter(node => node.chips.length).map(node => [node.id, texts(node.chips)]));
// Links that are not in their quiet state, as "from-to:state" in the order of the display list.
const busyLinks = display => display.links.filter(link => link.state !== 'normal').map(link => `${link.from}-${link.to}:${link.state}`);
const labelsOf = display => Object.fromEntries(display.nodes.filter(node => node.label).map(node => [node.id, `${node.label.tone}:${node.label.text}`]));

// The concept page: its SN array and its snState, evaluated. One line of that page is a 130 KB picture, so nothing
// read from it is printed here; a failed comparison shows the one small state it is about.
function conceptPage() {
  const lines = readFileSync(web('domains/satellite/isdc_concept/isdc_node_dt_scenarios.html'), 'utf8').split(/\r?\n/);
  const block = (start, end) => {
    const first = lines.findIndex(line => line.startsWith(start));
    assert.ok(first >= 0, `the concept page holds ${start}`);
    const last = lines.findIndex((line, index) => index > first && line === end);
    assert.ok(last > first && last - first < 400, `${start} ends on a line of its own`);
    return lines.slice(first, last + 1).join('\n');
  };
  return new Function(`${block('var SN=[', '];')}\n${block('function snState(S,b){', '}')}\nreturn {SN, snState};`)();
}

// Key maps of specification 5.2.
const LINK = {n:'normal', r:'route', rv:'reverse', p:'planned', x:'cut', d:'unused', h:'hidden'};
const TOKEN = {'':'data', w:'raw', c:'copy', e:'alert', f:'forged'};
const BEAM = {img:'image', dl:'downlink', dl2:'downlink_2', ul:'uplink', dlx:'downlink_failed'};
const TONE = {g:'good', b:'info', r:'bad', a:'warn', q:'ask', '':'plain'};

test('the module exports what the specification names and nothing else', () => {
  assert.deepEqual(Object.keys(model).sort(), ['TIMING', 'actingOf', 'advance', 'arrivalOf', 'atEnd', 'buildAt', 'buildCount', 'buildKind',
    'buildRest', 'buildStart', 'captionOf', 'cardOf', 'chipsAt', 'clampStory', 'insideBuild', 'lastStory', 'legendOf', 'linkState',
    'neighbour', 'nodeCard', 'orbitSeconds', 'scenarioGroups', 'sceneAt', 'stateAt', 'stepRows', 'storyLength', 'tokenAt']);
  assert.deepEqual({...TIMING}, {
    build_s:8, rest_eps_s:0.001, clock_step_max_s:0.1, story_report_s:0.1, back_s:1.0,
    event_s:0.6, card_s:1.2, card_edge_s:0.3, beam_s:0.5,
    token_start_s:1.4, token_hop_s:1.6, token_relay_s:0.25, token_rest_s:0.6, token_fade_s:0.3,
    flow_s:2.4, flow_beads:3, plan_leg_s:0.6, cut_s:0.4, cut_gap:0.18,
    fail_try_s:0.5, fail_reach:0.6, fail_stub:0.35,
    wave_s:0.8, wave_count:2, call_start_s:0.2, call_gap_s:0.12, call_s:0.9, pulse_s:0.5});
  assert.ok(Object.isFrozen(TIMING));
  assert.equal(TIMING.build_s, PASS.build_s, 'one build length in the data and in the model');
});

test('a scenario of n steps has n + 2 builds of eight seconds', () => {
  const n1 = S('n1'), n3 = S('n3');
  assert.equal(buildCount(n1), 7);
  assert.equal(buildCount(n3), 6);
  assert.equal(storyLength(n1), 56);
  assert.equal(storyLength(n3), 48);
  assert.deepEqual(SCENARIOS.map(buildCount), [7, 7, 6, 7, 7, 7, 6, 6, 6, 6, 7]);
  assert.equal(SCENARIOS.reduce((sum, scenario) => sum + buildCount(scenario), 0), 72);
  assert.equal(lastStory(n1), 56 - 0.001);
  assert.equal(lastStory(n3), 48 - 0.001);
  for (const scenario of SCENARIOS) assert.equal(lastStory(scenario), buildRest(buildCount(scenario) - 1), 'the end is the rest of the last build');

  assert.equal(buildAt(n1, 0), 0);
  assert.equal(buildAt(n1, 7.999), 0);
  assert.equal(buildAt(n1, 8), 1);
  assert.equal(buildAt(n1, 47.999), 5);
  assert.equal(buildAt(n1, lastStory(n1)), 6);
  assert.equal(buildAt(n1, 56), 6, 'the length itself still reads as the last build');
  assert.equal(buildAt(n1, 1000), 6);
  assert.equal(buildAt(n3, lastStory(n3)), 5);
  assert.equal(buildAt(n1, -3), 0);
  assert.equal(buildAt(n1, NaN), 0);
  for (let build = 0; build < 7; build++) {
    assert.equal(buildStart(build), build * 8);
    assert.equal(buildRest(build), (build + 1) * 8 - 0.001);
    assert.equal(buildAt(n1, buildStart(build)), build);
    assert.equal(buildAt(n1, buildRest(build)), build);
  }

  assert.equal(insideBuild(n1, 0), 0);
  assert.equal(insideBuild(n1, 8), 0);
  assert.equal(insideBuild(n1, 11), 3);
  assert.equal(insideBuild(n1, 7.999), 7.999);
  near(insideBuild(n1, lastStory(n1)), 7.999, 'inside the last build');
  near(insideBuild(n1, 56), 8, 'past the end the last build goes on');

  assert.deepEqual([0, 1, 5, 6].map(build => buildKind(n1, build)), ['situation', 'step', 'step', 'checks']);
  assert.deepEqual([0, 1, 4, 5].map(build => buildKind(n3, build)), ['situation', 'step', 'step', 'checks']);

  assert.equal(atEnd(n1, lastStory(n1) - 0.01), false);
  assert.equal(atEnd(n1, lastStory(n1)), true);
  assert.equal(atEnd(n1, 56), true);
  assert.equal(atEnd(n3, 48 - 0.001), true);
  assert.equal(atEnd(n1, 48 - 0.001), false);

  assert.equal(clampStory(n1, -1), 0);
  assert.equal(clampStory(n1, 3), 3);
  assert.equal(clampStory(n1, 100), lastStory(n1));
  assert.equal(clampStory(n1, NaN), 0);

  assert.equal(orbitSeconds(n1, 0), -12);
  assert.equal(orbitSeconds(n1, 12), 0, 'the pass of 정상 1 reaches the epoch twelve seconds in');
  assert.equal(orbitSeconds(n3, 10), -45);
  assert.equal(orbitSeconds(S('a1'), 24), 0);
  for (const scenario of SCENARIOS) assert.equal(orbitSeconds(scenario, 7), scenario.start_s + PASS.orbit_rate * 7);
});

test('play runs to the last frame of the scenario and says it ended', () => {
  const n1 = S('n1');
  assert.deepEqual(advance(n1, 10, 0.05, 'play'), {story:10 + 0.05, mode:'play', ended:false});
  assert.deepEqual(advance(n1, 7.95, 0.1, 'play'), {story:7.95 + 0.1, mode:'play', ended:false}, 'play goes on over the end of a build');
  assert.deepEqual(advance(n1, 55.95, 0.1, 'play'), {story:lastStory(n1), mode:'pause', ended:true});
  assert.deepEqual(advance(n1, lastStory(n1), 0.1, 'play'), {story:lastStory(n1), mode:'pause', ended:true});
  let state = {story:0, mode:'play', ended:false}, ticks = 0;
  while (state.mode === 'play' && ticks < 2000) { state = advance(n1, state.story, 0.1, state.mode); ticks += 1; }
  assert.deepEqual(state, {story:lastStory(n1), mode:'pause', ended:true});
  assert.ok(ticks >= 559 && ticks <= 561, `56 s in ticks of 0.1 s, took ${ticks}`);
  assert.deepEqual(advance(S('n3'), 47.95, 0.1, 'play'), {story:48 - 0.001, mode:'pause', ended:true});
});

test('a step runs to the last frame of its build and stops there, a pause stands', () => {
  const n1 = S('n1');
  assert.deepEqual(advance(n1, 8, 0.1, 'step'), {story:8 + 0.1, mode:'step', ended:false});
  assert.deepEqual(advance(n1, 15.95, 0.1, 'step'), {story:buildRest(1), mode:'pause', ended:false});
  assert.deepEqual(advance(n1, buildRest(1), 0.1, 'step'), {story:buildRest(1), mode:'pause', ended:false});
  assert.deepEqual(advance(n1, 55.95, 0.1, 'step'), {story:lastStory(n1), mode:'pause', ended:false}, 'a step into the end is not a play that ended');
  let state = {story:buildStart(2), mode:'step', ended:false}, ticks = 0;
  while (state.mode === 'step' && ticks < 500) { state = advance(n1, state.story, 0.1, state.mode); ticks += 1; }
  assert.deepEqual(state, {story:buildRest(2), mode:'pause', ended:false});
  assert.equal(buildAt(n1, state.story), 2, 'it never reaches the build after');
  assert.ok(ticks >= 79 && ticks <= 81, `8 s in ticks of 0.1 s, took ${ticks}`);

  assert.deepEqual(advance(n1, 12.5, 0.1, 'pause'), {story:12.5, mode:'pause', ended:false});
  assert.deepEqual(advance(n1, lastStory(n1), 0.1, 'pause'), {story:lastStory(n1), mode:'pause', ended:false});
  assert.deepEqual(advance(n1, 12.5, -1, 'play'), {story:12.5, mode:'play', ended:false}, 'time does not run back');
});

test('stateAt holds chips, links, faults and warnings from build to build as the specification pins them', () => {
  // 비정상 1: the opening flow shows in 상황 only, the cut stays to the end.
  const a1 = S('a1');
  assert.equal(stateAt(a1, 0).links.AB, 'route');
  assert.deepEqual(stateAt(a1, 0).tokens, [{path:['A', 'B'], kind:'data'}]);
  assert.equal(stateAt(a1, 0).focus, 'A');
  for (let build = 1; build <= 6; build++) assert.equal(stateAt(a1, build).links.AB, 'cut', `a1 build ${build}`);
  assert.deepEqual(stateAt(a1, 1).tokens, []);
  assert.deepEqual(stateAt(a1, 3).links, {AB:'cut', AC:'planned', CD:'planned'});
  assert.deepEqual(stateAt(a1, 4).links, {AB:'cut', AC:'route', CD:'route'});
  assert.deepEqual(stateAt(a1, 5).links, {AB:'cut'});
  assert.deepEqual(stateAt(a1, 6).links, {AB:'cut'});

  // 정상 1: a carrying link lasts one step; chips stay.
  const n1 = S('n1');
  assert.deepEqual(stateAt(n1, 3).links, {AB:'route', AC:'route'});
  assert.deepEqual(stateAt(n1, 4).links, {AB:'route', BD:'route'});
  assert.equal('AC' in stateAt(n1, 4).links, false);
  const end = stateAt(n1, 6);
  assert.deepEqual(texts(end.chips.A), ['원본']);
  assert.deepEqual(texts(end.chips.B), ['사본 1']);
  assert.deepEqual(texts(end.chips.C), ['사본 2']);
  assert.deepEqual(end.chips.D, []);
  assert.deepEqual(end.links, {}, 'no carrying link in 확인');
  assert.equal(stateAt(n1, 0).focus, null);
  assert.deepEqual(stateAt(n1, 0).chips, {});

  // 비정상 3: links out of use and the fault stay.
  const a3 = S('a3');
  for (const build of [5, 6]) {
    assert.deepEqual(stateAt(a3, build).links, {AB:'unused', BD:'unused'}, `a3 build ${build}`);
    assert.deepEqual(stateAt(a3, build).faults, {B:'저장 모듈 이상'});
  }
  assert.deepEqual(stateAt(a3, 0).faults, {});
  assert.deepEqual(stateAt(a3, 3).notice, {from:'B', text:'장애 알림 (A2A)', to:['A', 'C', 'D']});
  assert.equal(stateAt(a3, 4).notice, null);

  // 비정상 8: the cut link carries again, the failed node comes back.
  const a8 = S('a8');
  assert.deepEqual(stateAt(a8, 1).links, {AB:'cut', AC:'planned'});
  assert.deepEqual(stateAt(a8, 2).links, {AB:'cut', AC:'unused', CD:'unused'});
  assert.deepEqual(stateAt(a8, 2).faults, {C:'노드 장애'});
  assert.deepEqual(stateAt(a8, 4).links, {AB:'route', BD:'route', AC:'unused', CD:'unused'});
  assert.equal('AB' in stateAt(a8, 5).links, false);
  assert.deepEqual(stateAt(a8, 5).links, {AC:'route', CD:'normal'});
  assert.deepEqual(stateAt(a8, 5).faults, {}, 'a fault written as an empty string is cleared');
  assert.equal('AC' in stateAt(a8, 6).links, false);
  assert.deepEqual(stateAt(a8, 6).links, {});

  // 비정상 7: the rogue node's link.
  const a7 = S('a7');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(build => linkState(a7, stateAt(a7, build), 'XB')), ['hidden', 'route', 'route', 'cut', 'cut', 'cut']);

  // 비정상 4: the warning from the start, cleared in step 4.
  const a4 = S('a4');
  for (const build of [0, 1, 2, 3]) assert.deepEqual(stateAt(a4, build).warnings, {A:'저장 92%'}, `a4 build ${build}`);
  for (const build of [4, 5]) assert.deepEqual(stateAt(a4, build).warnings, {}, `a4 build ${build}`);

  // The shape of a state, and a build outside the scenario read as the nearest one.
  assert.deepEqual(Object.keys(stateAt(n1, 1)), ['build', 'kind', 'focus', 'chips', 'links', 'faults', 'warnings', 'tokens', 'beams', 'notes', 'notice']);
  assert.deepEqual(stateAt(n1, 1), {build:1, kind:'step', focus:'A', chips:{A:[{text:'선별 영상', type:'data'}]}, links:{}, faults:{}, warnings:{},
    tokens:[{path:['T', 'A'], kind:'raw'}], beams:['image'], notes:[], notice:null});
  assert.deepEqual(stateAt(n1, 99), stateAt(n1, 6));
  assert.deepEqual(stateAt(n1, -1), stateAt(n1, 0));
});

test('stateAt is the snState of the concept page for 상황 and every step of every scenario', () => {
  const {SN, snState} = conceptPage();
  assert.equal(SN.length, SCENARIOS.length);
  let builds = 0;
  SN.forEach((sn, index) => {
    const scenario = SCENARIOS[index];
    assert.equal(scenario.id, sn.id);
    for (let build = 0; build <= sn.steps.length; build++) {
      builds += 1;
      const where = `${sn.id} build ${build}`, page = snState(sn, build), state = stateAt(scenario, build);
      assert.deepEqual(Object.fromEntries(Object.entries(state.chips).map(([id, chips]) => [id, texts(chips)])), page.ch, `${where} chips`);
      assert.deepEqual(state.links, Object.fromEntries(Object.entries(page.lk).map(([id, value]) => [id, LINK[value]])), `${where} links`);
      assert.deepEqual(state.faults, Object.fromEntries(Object.entries(page.x).filter(([, text]) => text)), `${where} faults`);
      assert.deepEqual(state.warnings, Object.fromEntries(Object.entries(page.w).filter(([, text]) => text)), `${where} warnings`);
      assert.equal(state.focus, page.f ?? null, `${where} focus`);
      assert.deepEqual(state.tokens, page.tk.map(token => {
        const [path, kind = ''] = token.split(':');
        return {path:path.split('>'), kind:TOKEN[kind]};
      }), `${where} tokens`);
      assert.deepEqual(state.beams, page.bm.map(beam => BEAM[beam]), `${where} beams`);
      assert.deepEqual(state.notes.map(note => [note.text, note.tone]), page.nt.map(note => [note[2], TONE[note[3] ?? '']]), `${where} notes`);
      assert.deepEqual(state.notice, page.a2 ? {from:page.a2[0], text:page.a2[1], to:page.a2[2] ?? SATELLITES.filter(id => id !== page.a2[0])} : null,
        `${where} notice`);
      // The page numbers a step's caption itself; here the number is the count beside it.
      const caption = captionOf(scenario, build);
      assert.equal(build ? `${build}. ${caption.text}` : caption.text, page.cap, `${where} caption`);
      for (const id of [...Object.keys(LINKS), 'XB']) {
        const shown = page.lk[id] ?? 'n';
        if (id === 'XB' ? sn.xn : true) assert.equal(linkState(scenario, state, id), id === 'XB' && !page.lk[id] ? 'hidden' : LINK[shown], `${where} link ${id}`);
      }
    }
  });
  assert.equal(builds, 61, '11 상황 and 50 steps');
});

test('확인 keeps what is held, puts carrying and planned links back to normal, and moves nothing', () => {
  for (const scenario of SCENARIOS) {
    const n = scenario.steps.length, last = stateAt(scenario, n), checks = stateAt(scenario, n + 1);
    assert.equal(checks.build, n + 1);
    assert.equal(checks.kind, 'checks');
    assert.deepEqual(checks.chips, last.chips, `${scenario.id} chips`);
    assert.deepEqual(checks.faults, last.faults, `${scenario.id} faults`);
    assert.deepEqual(checks.warnings, last.warnings, `${scenario.id} warnings`);
    assert.deepEqual(checks.links, Object.fromEntries(Object.entries(last.links).filter(([, state]) => ['cut', 'unused', 'hidden'].includes(state))),
      `${scenario.id} links`);
    assert.equal(checks.focus, scenario.steps[n - 1].state.focus, `${scenario.id} focus`);
    assert.deepEqual([checks.tokens, checks.beams, checks.notes, checks.notice], [[], [], [], null], `${scenario.id} nothing moves`);
  }
  assert.deepEqual(stateAt(S('a4'), 5).chips.A.map(chip => chip.text), ['원본', '저장 70%', '로그']);
});

test('linkState hides a link the scenario has no end for, and the rogue link until a build names it', () => {
  const n1 = S('n1'), a7 = S('a7'), a2 = S('a2');
  for (let build = 0; build <= 6; build++) assert.equal(linkState(n1, stateAt(n1, build), 'XB'), 'hidden', `n1 build ${build}`);
  for (const scenario of SCENARIOS.filter(item => item.id !== 'a7')) {
    for (let build = 0; build < buildCount(scenario); build++) assert.equal(linkState(scenario, stateAt(scenario, build), 'XB'), 'hidden');
  }
  assert.equal(linkState(n1, stateAt(n1, 0), 'AB'), 'normal');
  assert.equal(linkState(n1, stateAt(n1, 3), 'AB'), 'route');
  assert.equal(linkState(n1, stateAt(n1, 3), 'BD'), 'normal');
  assert.equal(linkState(a2, stateAt(a2, 4), 'CD'), 'reverse');
  assert.equal(linkState(a7, {links:{}}, 'XB'), 'hidden', 'the rogue link without an entry');
  assert.equal(linkState(a7, {links:{}}, 'AB'), 'normal');
  assert.equal(linkState(a7, {links:{XB:'cut'}}, 'XB'), 'cut');
  assert.equal(linkState(n1, {links:{XB:'route'}}, 'XB'), 'hidden', 'no rogue node in 정상 1');
  for (const id of ['', 'AD', 'constructor', undefined]) assert.equal(linkState(n1, stateAt(n1, 0), id), 'hidden');
});

test('a bead makes one pass: 1.6 s a hop, a short stand at a relay, a rest, a fade', () => {
  const one = {path:['A', 'B'], kind:'copy'}, two = {path:['A', 'B', 'D'], kind:'data'};
  assert.equal(arrivalOf(one), 3);
  near(arrivalOf(two), 4.85, 'two hops');
  near(arrivalOf({path:['A', 'B', 'C', 'D']}), 6.7, 'three hops');

  assert.equal(tokenAt(one, 0), null);
  assert.equal(tokenAt(one, 1.39), null);
  assert.deepEqual(tokenAt(one, 1.4), {from:'A', to:'B', along:0, alpha:1});
  const half = tokenAt(one, 2.2);
  assert.deepEqual([half.from, half.to, half.alpha], ['A', 'B', 1]);
  near(half.along, 0.5, 'half way at 2.2');
  near(tokenAt(one, 1.8).along, 0.25 * 0.25 * (3 - 2 * 0.25), 'the hop eases in');
  assert.ok(tokenAt(one, 1.8).along < 0.25 && tokenAt(one, 2.6).along > 0.75, 'slow at both ends');
  assert.deepEqual(tokenAt(one, 3.0), {from:'A', to:'B', along:1, alpha:1});
  assert.deepEqual(tokenAt(one, 3.59), {from:'A', to:'B', along:1, alpha:1}, 'the rest at the end');
  const fading = tokenAt(one, 3.75);
  assert.deepEqual([fading.from, fading.to, fading.along], ['A', 'B', 1]);
  near(fading.alpha, 0.5, 'half faded');
  assert.equal(tokenAt(one, 3.9), null, 'gone after the rest and the fade');
  assert.equal(tokenAt(one, 7.999), null);

  // Two hops: the stand at the relay from 3.0 to 3.25, the second hop to 4.85.
  near(tokenAt(two, 2.2).along, 0.5, 'first hop');
  for (const inside of [3.0, 3.1, 3.24]) assert.deepEqual(tokenAt(two, inside), {from:'A', to:'B', along:1, alpha:1}, `standing at the relay at ${inside}`);
  assert.deepEqual(tokenAt(two, 3.25), {from:'B', to:'D', along:0, alpha:1});
  const second = tokenAt(two, 4.05);
  assert.deepEqual([second.from, second.to], ['B', 'D']);
  near(second.along, 0.5, 'second hop half way');
  assert.deepEqual(tokenAt(two, 4.85), {from:'B', to:'D', along:1, alpha:1});
  assert.deepEqual(tokenAt(two, 5.4), {from:'B', to:'D', along:1, alpha:1});
  near(tokenAt(two, 5.6).alpha, 0.5, 'two hops half faded');
  assert.equal(tokenAt(two, 5.75), null);

  // Reduced motion: one still bead at the end of the last hop, from the event to the end of the build.
  assert.equal(tokenAt(two, 0.59, true), null);
  for (const inside of [0.6, 1.39, 3.1, 5.75, 7.999]) assert.deepEqual(tokenAt(two, inside, true), {from:'B', to:'D', along:1, alpha:1}, `reduced at ${inside}`);
  assert.deepEqual(tokenAt(one, 2.2, true), {from:'A', to:'B', along:1, alpha:1});
  assert.equal(tokenAt({path:['A']}, 3), null, 'a path without a hop has no bead');
});

test('a chip comes with the bead that brings it, goes with the bead that takes it, waits off the ends of the beads for the last arrival, and else changes with the event', () => {
  const n1 = S('n1');
  // 정상 1, step 1: the picked image arrives with the bead from 촬영 지역.
  assert.deepEqual(chipsAt(n1, 1, 2.9, 'A'), []);
  assert.deepEqual(chipsAt(n1, 1, 3.0, 'A'), [{text:'선별 영상', type:'data'}]);
  assert.deepEqual(chipsAt(n1, 1, 7.999, 'A'), [{text:'선별 영상', type:'data'}]);
  // Step 5: 전송 대기 leaves D with the bead.
  assert.deepEqual(texts(chipsAt(n1, 5, 0, 'D')), ['전송 대기']);
  assert.deepEqual(texts(chipsAt(n1, 5, 1.39, 'D')), ['전송 대기']);
  assert.deepEqual(chipsAt(n1, 5, 1.4, 'D'), []);
  // Step 2: no bead, so the chip changes with the event.
  assert.deepEqual(texts(chipsAt(n1, 2, 0.59, 'A')), ['선별 영상']);
  assert.deepEqual(texts(chipsAt(n1, 2, 0.6, 'A')), ['원본']);
  // Step 3: two copies, each when its bead arrives; step 4: D after two hops.
  assert.deepEqual([chipsAt(n1, 3, 2.99, 'B'), chipsAt(n1, 3, 2.99, 'C')], [[], []]);
  assert.deepEqual([texts(chipsAt(n1, 3, 3.0, 'B')), texts(chipsAt(n1, 3, 3.0, 'C'))], [['사본 1'], ['사본 2']]);
  assert.deepEqual(chipsAt(n1, 4, 4.84, 'D'), []);
  assert.deepEqual(texts(chipsAt(n1, 4, 4.85, 'D')), ['전송 대기']);
  assert.deepEqual(texts(chipsAt(n1, 4, 0, 'B')), ['사본 1'], 'a relay keeps its chips');
  // 상황 and 확인: as held, at once.
  assert.deepEqual(texts(chipsAt(S('n2'), 0, 0, 'D')), ['일반 3건 대기']);
  assert.deepEqual(texts(chipsAt(n1, 6, 0, 'A')), ['원본']);
  assert.deepEqual(chipsAt(n1, 6, 0, 'D'), []);

  // 정상 2, step 3: the alert leaves A with the bead and reaches D two hops later, before the chip D already held.
  const n2 = S('n2');
  assert.deepEqual(texts(chipsAt(n2, 3, 1.39, 'A')), ['경보']);
  assert.deepEqual(texts(chipsAt(n2, 3, 1.4, 'A')), ['원본']);
  assert.deepEqual(texts(chipsAt(n2, 3, 4.84, 'D')), ['일반 3건 대기']);
  assert.deepEqual(texts(chipsAt(n2, 3, 4.85, 'D')), ['경보', '일반 3건 대기']);
  assert.deepEqual(texts(chipsAt(n2, 4, 1.39, 'D')), ['경보', '일반 3건 대기']);
  assert.deepEqual(texts(chipsAt(n2, 4, 1.4, 'D')), ['일반 3건 대기']);

  // 비정상 5, step 4: A only receives, so its chip is swapped at the one moment of the arrival.
  const a5 = S('a5');
  assert.deepEqual(texts(chipsAt(a5, 4, 2.99, 'A')), ['처리 대기 6건']);
  assert.deepEqual(texts(chipsAt(a5, 4, 3.0, 'A')), ['처리 완료']);
  assert.deepEqual(texts(chipsAt(a5, 4, 1.39, 'B')), ['처리 중 6건']);
  assert.deepEqual(chipsAt(a5, 4, 1.4, 'B'), []);
  // 비정상 2, step 4: D only sends, so its chip is swapped when the bead leaves.
  const a2 = S('a2');
  assert.deepEqual(texts(chipsAt(a2, 4, 1.39, 'D')), ['보관 중']);
  assert.deepEqual(texts(chipsAt(a2, 4, 1.4, 'D')), ['보관 유지']);
  assert.deepEqual(chipsAt(a2, 4, 2.99, 'C'), []);
  assert.deepEqual(texts(chipsAt(a2, 4, 3.0, 'C')), ['전송 대기']);
  // 비정상 2, step 5: C sends, so its chip goes when the bead leaves. No bead starts or ends at D, so D keeps
  // its held copy until the last bead of the build is in, the receipt at 지상국 2 ('수신 확인 뒤 D의 보관분 정리').
  assert.deepEqual(texts(chipsAt(a2, 5, 1.39, 'C')), ['전송 대기']);
  assert.deepEqual(chipsAt(a2, 5, 1.4, 'C'), []);
  for (const inside of [0, 0.6, 1.4, 2.99]) assert.deepEqual(texts(chipsAt(a2, 5, inside, 'D')), ['보관 유지'], `a2 step 5 D at ${inside}`);
  assert.deepEqual(chipsAt(a2, 5, 3.0, 'D'), []);
  assert.deepEqual([chipsOf(at('a2', 5, 2.99)), placeOf(at('a2', 5, 2.99), 'G2').notes], [{D:['보관 유지']}, []]);
  assert.deepEqual([chipsOf(at('a2', 5, 3.0)), placeOf(at('a2', 5, 3.0), 'G2').notes], [{}, [{text:'지상국 2 수신', tone:'good'}]],
    'D lets its copy go with the receipt');

  assert.deepEqual(chipsAt(S('a7'), 1, 3, 'X'), []);
  assert.deepEqual(chipsAt(n1, 1, 3, 'Q'), []);
  // Every chip keeps the type of the data, and a list is the caller's own.
  for (const chip of chipsAt(a2, 4, 3, 'D')) assert.equal(chip.type, chipType(chip.text));
  const list = chipsAt(n1, 6, 0, 'A');
  list.length = 0;
  assert.deepEqual(texts(chipsAt(n1, 6, 0, 'A')), ['원본']);
});

test('a cut link stays as it was up to the event, then parts in 0.4 s and gets its tag', () => {
  // 비정상 1, step 1.
  assert.deepEqual(linkOf(at('a1', 1, 0), 'AB'), {id:'AB', from:'A', to:'B', state:'route', tone:'data', gap:0, grow:1});
  assert.equal(linkOf(at('a1', 1, 0.59), 'AB').state, 'route');
  assert.equal(at('a1', 1, 0.59).flow.length, 3, 'still carrying up to the event');
  const cut = linkOf(at('a1', 1, 0.6), 'AB');
  assert.equal(cut.state, 'cut');
  near(cut.gap, 0, 'the gap begins closed');
  assert.equal(at('a1', 1, 0.6).flow.length, 0);
  near(linkOf(at('a1', 1, 0.8), 'AB').gap, 0.09, 'half open at 0.8');
  assert.deepEqual(at('a1', 1, 0.8).tags, []);
  assert.deepEqual(at('a1', 1, 0.99).tags, []);
  assert.equal(linkOf(at('a1', 1, 1.0), 'AB').gap, 0.18);
  assert.deepEqual(at('a1', 1, 1.0).tags, [{from:'A', to:'B', along:0.5, text:'단절', tone:'bad'}]);
  assert.deepEqual(rest('a1', 1).tags, [{from:'A', to:'B', along:0.5, text:'단절', tone:'bad'}]);
  // In the builds after, the cut is not new: open and tagged from the first frame.
  for (let build = 2; build <= 6; build++) {
    assert.equal(linkOf(at('a1', build, 0), 'AB').gap, 0.18, `a1 build ${build}`);
    assert.equal(at('a1', build, 0).tags[0].text, '단절', `a1 build ${build}`);
  }
  // 비정상 7: the rogue link is forged, and its cut reads 차단.
  assert.equal(linkOf(at('a7', 0, 4), 'XB'), null, 'hidden in 상황');
  assert.equal(linkOf(at('a7', 1, 0.59), 'XB'), null);
  assert.deepEqual(linkOf(at('a7', 1, 0.6), 'XB'), {id:'XB', from:'X', to:'B', state:'route', tone:'forged', gap:0, grow:1});
  assert.deepEqual(at('a7', 3, 0.99).tags, []);
  assert.deepEqual(at('a7', 3, 1.0).tags, [{from:'X', to:'B', along:0.5, text:'차단', tone:'bad'}]);
  assert.deepEqual(rest('a7', 5).tags, [{from:'X', to:'B', along:0.5, text:'차단', tone:'bad'}], 'parted through 확인');
  for (const scenario of SCENARIOS.filter(item => item.id !== 'a7')) assert.equal(linkOf(rest(scenario.id, 1), 'XB'), null, scenario.id);
  // 비정상 8, step 4: the cut link carries again and loses its tag with the event.
  assert.equal(at('a8', 4, 0.59).tags[0].text, '단절');
  assert.equal(linkOf(at('a8', 4, 0.59), 'AB').state, 'cut');
  assert.deepEqual(at('a8', 4, 0.6).tags, []);
  assert.equal(linkOf(at('a8', 4, 0.6), 'AB').state, 'route');
});

test('a planned route draws on leg after leg, and a note on a link is a tag at its middle', () => {
  // 비정상 1, step 3: A to C, then C to D.
  assert.equal(linkOf(at('a1', 3, 0.59), 'AC').state, 'normal');
  const first = linkOf(at('a1', 3, 0.9), 'AC'), second = linkOf(at('a1', 3, 0.9), 'CD');
  assert.deepEqual([first.state, first.from, first.to, second.state, second.from, second.to], ['planned', 'A', 'C', 'planned', 'C', 'D']);
  near(first.grow, 0.5, 'the first leg half drawn at 0.9');
  assert.equal(second.grow, 0);
  assert.equal(linkOf(at('a1', 3, 1.19), 'CD').grow, 0, 'the second leg waits for the first');
  near(linkOf(at('a1', 3, 1.2), 'AC').grow, 1, 'the first leg drawn at 1.2');
  near(linkOf(at('a1', 3, 1.5), 'CD').grow, 0.5, 'the second leg half drawn at 1.5');
  assert.equal(linkOf(at('a1', 3, 1.8), 'CD').grow, 1);
  assert.equal(linkOf(rest('a1', 3), 'AC').grow, 1);
  assert.deepEqual(at('a1', 3, 0.59).tags, [{from:'A', to:'B', along:0.5, text:'단절', tone:'bad'}]);
  assert.deepEqual(at('a1', 3, 0.6).tags, [{from:'A', to:'B', along:0.5, text:'단절', tone:'bad'},
    {from:'A', to:'C', along:0.5, text:'새 경로 A → C → D', tone:'info'}]);
  assert.deepEqual(nodeOf(rest('a1', 3), 'A').notes, [], 'a note on a link is not a pill at a node');
  // The planned legs carry in the step after, from its event.
  assert.equal(linkOf(at('a1', 4, 0.3), 'AC').state, 'planned');
  assert.equal(linkOf(at('a1', 4, 0.3), 'AC').grow, 1, 'drawn in full while it waits');
  assert.equal(linkOf(at('a1', 4, 0.6), 'AC').state, 'route');
  // 비정상 8, step 1: the one planned leg is the first, though the step writes the cut before it.
  near(linkOf(at('a8', 1, 0.9), 'AC').grow, 0.5, 'a8 leg');
  // 비정상 3, step 5: the note on C-D.
  assert.deepEqual(rest('a3', 5).tags, [{from:'C', to:'D', along:0.5, text:'사본 2개 회복 (C, D)', tone:'good'}]);
  assert.deepEqual(at('a3', 5, 0.59).tags, []);
});

test('a carrying link shows three flow beads running to the receiver, a reverse link runs the other way', () => {
  // 정상 1, step 3: A-B and A-C carry.
  const display = at('n1', 3, 1.2);
  assert.deepEqual(busyLinks(display), ['A-B:route', 'A-C:route']);
  assert.equal(display.flow.length, 6);
  assert.deepEqual(display.flow.map(bead => `${bead.from}${bead.to}`), ['AB', 'AB', 'AB', 'AC', 'AC', 'AC']);
  assert.ok(display.flow.every(bead => bead.tone === 'data'));
  // story 25.2 is 10.5 turns of 2.4 s: the three beads stand a third apart.
  [0.5, 0.5 + 1 / 3, 0.5 + 2 / 3 - 1].forEach((along, index) => near(display.flow[index].along, along, `flow bead ${index}`, 1e-9));
  near(at('n1', 3, 2.4).flow[0].along, 0, 'a whole turn every 2.4 s', 1e-9);
  // The beads run on the story time, so they do not jump where one build hands over to the next.
  near(at('n1', 4, 1.2).flow[0].along, 33.2 / 2.4 - 13, 'the flow goes on over a build', 1e-9);
  near(at('n1', 3, 7.999).flow[0].along, at('n1', 4, 0).flow[0].along, 'no jump at the hand-over', 0.001);
  // Up to the event of the next step the links of this one stay; then A-B and B-D carry.
  assert.deepEqual(busyLinks(at('n1', 4, 0.3)), ['A-B:route', 'A-C:route']);
  assert.deepEqual(busyLinks(at('n1', 4, 0.6)), ['A-B:route', 'B-D:route']);
  assert.deepEqual(busyLinks(rest('n1', 5)), []);
  assert.deepEqual(rest('n1', 5).flow, []);
  // 비정상 2, step 4: C-D given as a route from D to C.
  assert.deepEqual(linkOf(at('a2', 4, 2), 'CD'), {id:'CD', from:'D', to:'C', state:'route', tone:'data', gap:0, grow:1});
  assert.ok(at('a2', 4, 2).flow.every(bead => bead.from === 'D' && bead.to === 'C'));
  assert.equal(at('a2', 4, 2).links.some(link => link.state === 'reverse'), false);
  // 비정상 5: A to B in step 3, B to A in step 4.
  assert.deepEqual(busyLinks(rest('a5', 3)), ['A-B:route']);
  assert.deepEqual(busyLinks(at('a5', 4, 0.3)), ['A-B:route']);
  assert.deepEqual(busyLinks(rest('a5', 4)), ['B-A:route']);
  // 비정상 7: the rogue link and its flow beads are forged.
  assert.equal(linkOf(at('a7', 1, 2), 'XB').tone, 'forged');
  assert.deepEqual(at('a7', 1, 2).flow.map(bead => [bead.from, bead.to, bead.tone]), [['X', 'B', 'forged'], ['X', 'B', 'forged'], ['X', 'B', 'forged']]);
  assert.deepEqual(at('a7', 1, 2).tokens.map(bead => [bead.from, bead.to, bead.kind]), [['X', 'B', 'forged']]);
  for (const id of ['AB', 'CD', 'AC', 'BD']) assert.equal(linkOf(at('a7', 1, 2), id).tone, 'data');
  // Reduced motion: the flow beads stand still, evenly spread.
  assert.deepEqual(at('n1', 3, 1.2, {reduced:true}).flow.slice(0, 3).map(bead => bead.along), [0.5 / 3, 1.5 / 3, 2.5 / 3]);
  assert.deepEqual(at('n1', 3, 5, {reduced:true}).flow.slice(0, 3).map(bead => bead.along), [0.5 / 3, 1.5 / 3, 2.5 / 3]);
});

test('links at the last frame of every build are the ones the acceptance table names', () => {
  const table = {
    a1:[['A-B:route'], ['A-B:cut'], ['A-B:cut'], ['A-B:cut', 'C-D:planned', 'A-C:planned'], ['A-B:cut', 'C-D:route', 'A-C:route'], ['A-B:cut'], ['A-B:cut']],
    a3:[[], [], [], ['A-B:unused', 'B-D:unused'], ['A-B:unused', 'C-D:route', 'A-C:route', 'B-D:unused'], ['A-B:unused', 'B-D:unused'], ['A-B:unused', 'B-D:unused']],
    a7:[[], ['X-B:route'], ['X-B:route'], ['X-B:cut'], ['X-B:cut'], ['X-B:cut']],
    a8:[['A-B:route'], ['A-B:cut', 'A-C:planned'], ['A-B:cut', 'C-D:unused', 'A-C:unused'], ['A-B:cut', 'C-D:unused', 'A-C:unused'],
      ['A-B:route', 'C-D:unused', 'A-C:unused', 'B-D:route'], ['A-C:route'], []],
    n3:[[], [], [], ['C-D:route'], [], []],
    a4:[[], [], [], ['A-C:route'], [], []],
    a6:[[], [], [], ['A-C:route'], [], []]};
  for (const [id, rows] of Object.entries(table)) {
    assert.equal(rows.length, buildCount(S(id)));
    rows.forEach((row, build) => assert.deepEqual(busyLinks(rest(id, build)), row, `${id} build ${build}`));
  }
  // A scenario shows its four links in every build, in the order of the data; the rogue link only in 비정상 7.
  for (const scenario of SCENARIOS) {
    for (let build = 0; build < buildCount(scenario); build++) {
      const ids = rest(scenario.id, build).links.map(link => link.id);
      assert.deepEqual(ids.filter(id => id !== 'XB'), ['AB', 'CD', 'AC', 'BD'], `${scenario.id} build ${build}`);
      if (scenario.id !== 'a7') assert.equal(ids.includes('XB'), false);
    }
  }
});

test('a beam opens with the event in half a second; the failed contact reaches out twice and stays a stub', () => {
  // 정상 1, step 1: the imaging beam and the place it touches.
  assert.deepEqual(at('n1', 1, 0.59).beams, []);
  assert.equal(placeOf(at('n1', 1, 0.59), 'T').active, false);
  const opening = at('n1', 1, 0.85);
  assert.equal(opening.beams.length, 1);
  assert.deepEqual({...opening.beams[0], grow:0}, {id:'image', from:'A', to:'T', look:'glow', tone:'raw', grow:0});
  near(opening.beams[0].grow, 0.5, 'half open at 0.85');
  assert.equal(at('n1', 1, 1.1).beams[0].grow, 1);
  assert.equal(rest('n1', 1).beams[0].grow, 1);
  assert.equal(placeOf(at('n1', 1, 0.6), 'T').active, true);
  assert.equal(placeOf(at('n1', 1, 0.6), 'G').active, false);
  assert.deepEqual(rest('n1', 2).beams, []);
  assert.equal(placeOf(rest('n1', 2), 'T').active, false);
  // The other beams as the data names them.
  assert.deepEqual(rest('n1', 5).beams, [{id:'downlink', from:'D', to:'G', look:'glow', tone:'data', grow:1}]);
  assert.deepEqual(rest('n3', 1).beams, [{id:'uplink', from:'G', to:'D', look:'dash', tone:'ask', grow:1}]);
  assert.deepEqual(rest('a2', 5).beams, [{id:'downlink_2', from:'C', to:'G2', look:'glow', tone:'data', grow:1}]);
  assert.deepEqual([placeOf(rest('a2', 5), 'G').active, placeOf(rest('a2', 5), 'G2').active], [false, true]);
  for (const scenario of SCENARIOS) {
    for (const build of [0, buildCount(scenario) - 1]) assert.deepEqual(rest(scenario.id, build).beams, [], `${scenario.id} build ${build}`);
  }

  // 비정상 2, step 1: two tries to 60 %, then a stub of 35 % with its tag.
  assert.deepEqual(at('a2', 1, 0.5).beams, []);
  const failed = inside => at('a2', 1, inside).beams[0];
  assert.deepEqual({...failed(0.6), grow:0}, {id:'downlink_failed', from:'D', to:'G', look:'dash', tone:'alert', grow:0});
  near(failed(0.6).grow, 0, 'the first try begins');
  near(failed(0.85).grow, 0.3, 'half way out');
  near(failed(1.1).grow, 0.6, 'the first reach');
  near(failed(1.6).grow, 0, 'back at the satellite');
  near(failed(2.1).grow, 0.6, 'the second reach');
  near(failed(2.35).grow, 0.3, 'coming back');
  assert.deepEqual(at('a2', 1, 2.59).tags, []);
  assert.equal(failed(2.6).grow, 0.35);
  assert.equal(failed(5).grow, 0.35);
  assert.deepEqual(at('a2', 1, 2.6).tags, [{from:'D', to:'G', along:0.35, text:'연결 실패', tone:'bad'}]);
  assert.deepEqual(rest('a2', 1).tags, [{from:'D', to:'G', along:0.35, text:'연결 실패', tone:'bad'}]);
  assert.equal(placeOf(at('a2', 1, 1), 'G').active, true);
  assert.deepEqual(at('a2', 2, 0.6).tags, [], 'the failed contact belongs to its step');
  // Reduced motion: the end value at once.
  assert.equal(at('n1', 1, 0.6, {reduced:true}).beams[0].grow, 1);
  assert.equal(at('a2', 1, 0.6, {reduced:true}).beams[0].grow, 0.35);
  assert.deepEqual(at('a2', 1, 0.6, {reduced:true}).tags, [{from:'D', to:'G', along:0.35, text:'연결 실패', tone:'bad'}]);
  assert.deepEqual(at('a2', 1, 0.5, {reduced:true}).beams, []);
});

test('an A2A call shows with the event: rings at the sender, one bead a receiver, the label among the pills', () => {
  // 비정상 3, step 3: B tells A, C and D.
  assert.equal(at('a3', 3, 0.59).call, null);
  assert.deepEqual(nodeOf(at('a3', 3, 0.59), 'B').notes, []);
  const start = at('a3', 3, 0.6).call;
  assert.deepEqual([start.from, start.to, start.arcs, start.beads], ['B', ['A', 'C', 'D'], true, []]);
  near(start.wave, 0, 'the first ring begins');
  assert.deepEqual(nodeOf(at('a3', 3, 0.6), 'B').notes, [{text:'장애 알림 (A2A)', tone:'ask'}]);
  for (const id of ['A', 'C', 'D']) assert.deepEqual(nodeOf(at('a3', 3, 0.6), id).notes, []);

  // 0.4 s after the event: A's bead left 0.2 s ago, C's 0.08 s ago, D's has not left.
  const early = at('a3', 3, 1.0).call;
  assert.deepEqual(early.beads.map(bead => bead.to), ['A', 'C']);
  near(early.beads[0].along, 0.2 / 0.9, 'the bead to A');
  near(early.beads[1].along, 0.08 / 0.9, 'the bead to C');
  near(early.wave, 0.5, 'half a ring');
  assert.deepEqual(at('a3', 3, 1.5).call.beads.map(bead => bead.to), ['A', 'C', 'D']);
  near(at('a3', 3, 1.5).call.wave, 0.125, 'the second ring');
  // The beads are in by 1.7, 1.82 and 1.94; the rings are over at 2.2.
  assert.deepEqual(at('a3', 3, 1.75).call.beads.map(bead => bead.to), ['C', 'D']);
  assert.deepEqual(at('a3', 3, 1.95).call.beads, []);
  assert.ok(at('a3', 3, 2.19).call.wave > 0.9);
  assert.equal(at('a3', 3, 2.2).call.wave, null);
  const still = rest('a3', 3).call;
  assert.deepEqual(still, {from:'B', to:['A', 'C', 'D'], arcs:true, beads:[], wave:null}, 'the arcs stay to the end of the step');
  assert.equal(at('a3', 4, 0).call, null, 'and go with it');
  assert.deepEqual(nodeOf(at('a3', 4, 0), 'B').notes, []);

  // The other three calls.
  assert.deepEqual(rest('a5', 2).call, {from:'A', to:['B'], arcs:true, beads:[], wave:null});
  assert.deepEqual(texts(nodeOf(rest('a5', 2), 'A').notes), ['협력 추론 요청 (A2A)']);
  assert.deepEqual(rest('a7', 4).call.to, ['A', 'C', 'D']);
  assert.deepEqual(texts(nodeOf(rest('a7', 4), 'B').notes), ['보안 알림 (A2A)']);
  assert.deepEqual(rest('a8', 2).call, {from:'C', to:['A', 'B', 'D'], arcs:true, beads:[], wave:null});
  assert.deepEqual(texts(nodeOf(rest('a8', 2), 'C').notes), ['장애 알림 (A2A)']);
  // Reduced motion: the arcs and the label, no bead, no ring.
  assert.deepEqual(at('a3', 3, 1.0, {reduced:true}).call, {from:'B', to:['A', 'C', 'D'], arcs:true, beads:[], wave:null});
  assert.deepEqual(texts(nodeOf(at('a3', 3, 1.0, {reduced:true}), 'B').notes), ['장애 알림 (A2A)']);
  // The list of receivers is the caller's own.
  const mine = rest('a3', 3).call;
  mine.to.length = 0;
  assert.deepEqual(rest('a3', 3).call.to, ['A', 'C', 'D']);
});

test('a note pill shows with the arrival of the bead that ends there, else with the event', () => {
  // 정상 1, step 5: the pill at 지상국 comes with the bead from D.
  assert.deepEqual(placeOf(at('n1', 5, 2.9), 'G').notes, []);
  assert.deepEqual(placeOf(at('n1', 5, 3.0), 'G').notes, [{text:'수신, 서명 확인', tone:'info'}]);
  assert.deepEqual(placeOf(rest('n1', 5), 'G').notes, [{text:'수신, 서명 확인', tone:'info'}]);
  assert.deepEqual(placeOf(rest('n1', 6), 'G').notes, [], 'a pill belongs to its step');
  // Step 2: no bead, so the pill at A comes with the event.
  assert.deepEqual(nodeOf(at('n1', 2, 0.59), 'A').notes, []);
  assert.deepEqual(nodeOf(at('n1', 2, 0.6), 'A').notes, [{text:'서명, 암호화 (PQC)', tone:'good'}]);
  // 정상 3, step 1: the bead goes up to D, so the request pill at 지상국 comes with the event.
  assert.deepEqual(placeOf(at('n3', 1, 0.59), 'G').notes, []);
  assert.deepEqual(placeOf(at('n3', 1, 0.6), 'G').notes, [{text:'영상 요청', tone:'ask'}]);
  // 비정상 2, step 5: at 지상국 2 with the arrival; 비정상 4, step 2: two pills in the order of the data.
  assert.deepEqual(placeOf(at('a2', 5, 2.99), 'G2').notes, []);
  assert.deepEqual(placeOf(at('a2', 5, 3.0), 'G2').notes, [{text:'지상국 2 수신', tone:'good'}]);
  assert.deepEqual(placeOf(at('a2', 5, 3.0), 'G').notes, []);
  assert.deepEqual(nodeOf(rest('a4', 2), 'A').notes, [{text:'보존: 긴급, 원본', tone:'good'}, {text:'정리: 전송 완료, 사본 있음', tone:'warn'}]);
  // 비정상 2, step 3 stands at 위성 D; 비정상 6, step 4 at 위성 C.
  assert.deepEqual(texts(nodeOf(rest('a2', 3), 'D').notes), ['다음 교신: 위성 C, 지상국 2']);
  assert.deepEqual(texts(nodeOf(rest('a6', 4), 'C').notes), ['해시 일치, 사본 2개']);
  // Every note of every step stands somewhere at the last frame of its build: a pill or a tag.
  let notes = 0;
  for (const scenario of SCENARIOS) {
    scenario.steps.forEach((step, index) => {
      const display = sceneAt(scenario, buildRest(index + 1));
      for (const note of step.state.notes ?? []) {
        notes += 1;
        const host = display.nodes.find(node => node.id === note.at) ?? display.places.find(place => place.id === note.at);
        const shown = host ? host.notes : display.tags;
        assert.ok(shown.some(item => item.text === note.text && item.tone === note.tone), `${scenario.id} step ${index + 1}: ${note.text}`);
      }
    });
  }
  assert.equal(notes, 19);
});

test('an arrival ring grows for half a second where a bead comes in, a relay too', () => {
  // 정상 1, step 4: A to B to D.
  const pulses = inside => Object.fromEntries(at('n1', 4, inside).nodes.map(node => [node.id, node.pulse]));
  assert.deepEqual(pulses(2.99), {A:null, B:null, C:null, D:null});
  assert.equal(pulses(3.0).B, 0);
  near(pulses(3.25).B, 0.5, 'the relay half way');
  assert.equal(pulses(3.5).B, null);
  assert.equal(pulses(4.84).D, null);
  near(pulses(4.85).D, 0, 'the ring begins with the arrival');
  near(pulses(5.1).D, 0.5, 'the receiver half way');
  assert.equal(pulses(5.35).D, null);
  assert.equal(pulses(5.1).A, null, 'the sender has no ring');
  // Places: 촬영 지역 only sends, 지상국 receives.
  near(nodeOf(at('n1', 1, 3.1), 'A').pulse, 0.2, 'the image comes in');
  assert.equal(placeOf(at('n1', 1, 3.1), 'T').pulse, null);
  near(placeOf(at('n1', 5, 3.2), 'G').pulse, 0.4, 'the ground station');
  // A2A beads: in at 1.7, 1.82 and 1.94 for A, C and D of 비정상 3, step 3.
  const called = inside => Object.fromEntries(at('a3', 3, inside).nodes.map(node => [node.id, node.pulse]));
  assert.deepEqual(called(1.69), {A:null, B:null, C:null, D:null});
  near(called(1.95).A, 0.5, 'A');
  near(called(1.95).C, 0.26, 'C');
  near(called(1.95).D, 0.02, 'D');
  assert.equal(called(1.95).B, null);
  assert.deepEqual(called(2.5), {A:null, B:null, C:null, D:null});
  // Reduced motion: no ring.
  assert.equal(nodeOf(at('n1', 4, 3.25, {reduced:true}), 'B').pulse, null);
  assert.equal(placeOf(at('n1', 5, 3.2, {reduced:true}), 'G').pulse, null);
});

test('beads of the build are given as the hop they are on', () => {
  assert.deepEqual(at('n1', 3, 1.39).tokens, []);
  const pair = at('n1', 3, 2.2).tokens;
  assert.deepEqual(pair.map(bead => [bead.from, bead.to, bead.kind, bead.alpha]), [['A', 'B', 'copy', 1], ['A', 'C', 'copy', 1]]);
  pair.forEach(bead => near(bead.along, 0.5, 'half way'));
  assert.deepEqual(Object.keys(pair[0]), ['from', 'to', 'along', 'kind', 'alpha']);
  assert.deepEqual(at('n1', 4, 3.1).tokens, [{from:'A', to:'B', along:1, kind:'data', alpha:1}]);
  assert.deepEqual(at('n1', 4, 3.25).tokens, [{from:'B', to:'D', along:0, kind:'data', alpha:1}]);
  const leaving = at('n1', 1, 1.4).tokens;
  assert.deepEqual(leaving.map(bead => [bead.from, bead.to, bead.kind, bead.alpha]), [['T', 'A', 'raw', 1]]);
  near(leaving[0].along, 0, 'the bead leaves 촬영 지역 at 1.4');
  assert.deepEqual(at('n2', 3, 1.4).tokens.map(bead => bead.kind), ['alert']);
  assert.deepEqual(rest('n1', 3).tokens, [], 'gone by the end of the build');
  // 비정상 1, 상황: the opening flow, a bead from A to B.
  assert.deepEqual(busyLinks(at('a1', 0, 0)), ['A-B:route']);
  assert.deepEqual(at('a1', 0, 2.2).tokens.map(bead => [bead.from, bead.to, bead.kind]), [['A', 'B', 'data']]);
  // Reduced motion: the bead rests at the receiver.
  assert.deepEqual(at('n1', 4, 2, {reduced:true}).tokens, [{from:'B', to:'D', along:1, kind:'data', alpha:1}]);
  assert.deepEqual(rest('n1', 4, {reduced:true}).tokens, [{from:'B', to:'D', along:1, kind:'data', alpha:1}]);
});

test('the camera shot is wide for 상황 and 확인 and near for a step, leaning to the beam or the acting satellite', () => {
  assert.deepEqual(at('n1', 0, 1).shot, {kind:'wide', subject:[]});
  assert.deepEqual(at('n1', 6, 1).shot, {kind:'wide', subject:[]});
  assert.deepEqual(at('n1', 1, 0).shot, {kind:'near', subject:['A', 'T']}, 'from the first frame of the step');
  assert.deepEqual(at('n1', 1, 5).shot, {kind:'near', subject:['A', 'T']});
  assert.deepEqual(at('n1', 2, 1).shot, {kind:'near', subject:['A']});
  assert.deepEqual(at('n1', 5, 1).shot, {kind:'near', subject:['D', 'G']});
  assert.deepEqual(at('n3', 1, 1).shot, {kind:'near', subject:['G', 'D']});
  assert.deepEqual(at('a2', 1, 1).shot, {kind:'near', subject:['D', 'G']});
  assert.deepEqual(at('a2', 5, 1).shot, {kind:'near', subject:['C', 'G2']});
  assert.deepEqual(at('a3', 3, 1).shot, {kind:'near', subject:['B']});
  for (const scenario of SCENARIOS) {
    const n = scenario.steps.length;
    assert.deepEqual(sceneAt(scenario, 0).shot, {kind:'wide', subject:[]});
    assert.deepEqual(sceneAt(scenario, lastStory(scenario)).shot, {kind:'wide', subject:[]});
    for (let build = 1; build <= n; build++) {
      const shot = sceneAt(scenario, buildStart(build)).shot;
      assert.equal(shot.kind, 'near');
      assert.ok(shot.subject.length === 1 || shot.subject.length === 2, `${scenario.id} build ${build}`);
    }
  }
});

test('the focus, the labels and the story card come in their order inside a build, the 상황 card from the first frame', () => {
  // The ring: with the event; 상황 at once where the data gives a focus.
  assert.equal(at('n1', 1, 0.59).focus, null);
  assert.equal(at('n1', 1, 0.6).focus, 'A');
  assert.deepEqual(at('n1', 1, 0.6).nodes.map(node => node.focus), [true, false, false, false]);
  assert.deepEqual(at('n1', 1, 0.59).nodes.map(node => node.focus), [false, false, false, false]);
  assert.equal(at('n1', 0, 4).focus, null);
  assert.equal(at('a1', 0, 0).focus, 'A');
  assert.equal(rest('n1', 6).focus, 'D');
  assert.equal(rest('n1', 5).focus, 'D');
  // A fault label and a warning label: with the event, and gone with the event that clears them.
  assert.equal(nodeOf(at('a3', 1, 0.59), 'B').label, null);
  assert.deepEqual(nodeOf(at('a3', 1, 0.6), 'B').label, {text:'저장 모듈 이상', tone:'fault'});
  assert.deepEqual(nodeOf(at('a4', 0, 0), 'A').label, {text:'저장 92%', tone:'warning'});
  assert.deepEqual(nodeOf(at('a4', 4, 0.59), 'A').label, {text:'저장 92%', tone:'warning'});
  assert.equal(nodeOf(at('a4', 4, 0.6), 'A').label, null);
  assert.deepEqual(labelsOf(rest('a3', 6)), {B:'fault:저장 모듈 이상'}, 'the fault stays through 확인');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(build => labelsOf(rest('a5', build)).A ?? ''),
    ['', 'warning:전력 제한 (식 구간)', 'warning:전력 제한 (식 구간)', 'warning:전력 제한 (식 구간)', '', '']);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(build => labelsOf(rest('a6', build)).C ?? ''), ['', 'fault:해시 불일치', 'fault:해시 불일치', '', '', '']);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(build => labelsOf(rest('a8', build)).C ?? ''), ['', '', 'fault:노드 장애', 'fault:노드 장애', 'fault:노드 장애', '', '']);
  // The card: 1.2 s into a step, 0.3 s into 확인, and 상황 from its first frame, so a scenario opened paused on
  // its 상황 reads the situation.
  assert.equal(at('n1', 1, 1.19).card, null);
  assert.deepEqual(at('n1', 1, 1.2).card, {anchor:'A', kind:'step', number:1, head:'촬영, 선별', body:'영상 선별 AI가 고르고 중요도를 매김', rows:[]});
  const situation = {anchor:'A', kind:'situation', number:null, head:'상황', body:'위성 A가 영상을 찍어 처리하고 사본을 둔 뒤 지상국으로 보냄', rows:[]};
  for (const inside of [0, 0.29, 0.3, 7.999]) assert.deepEqual(at('n1', 0, inside).card, situation, `상황 at ${inside}`);
  assert.equal(at('n1', 6, 0.29).card, null);
  assert.deepEqual(at('n1', 6, 0.3).card, {anchor:'D', kind:'checks', number:null, head:'확인', body:'',
    rows:['결과가 지상국에 도착', '사본 2개 유지 (B, C)', '서명 확인 통과']});
  for (const scenario of SCENARIOS) {
    for (let build = 0; build < buildCount(scenario); build++) {
      assert.deepEqual(sceneAt(scenario, buildRest(build)).card, cardOf(scenario, build), `${scenario.id} build ${build}`);
      assert.deepEqual(sceneAt(scenario, buildStart(build), {reduced:true}).card, cardOf(scenario, build), 'reduced motion: at once');
      if (build === 0) assert.deepEqual(sceneAt(scenario, 0).card, cardOf(scenario, 0), `${scenario.id}: 상황 opens with its card`);
      else assert.equal(sceneAt(scenario, buildStart(build)).card, null, `${scenario.id} build ${build}: a step and 확인 open without their card`);
    }
  }
});

test('비정상 1 and 8 open paused on a 상황 that agrees with its card; with reduced motion the 상황 bead stands from the first frame', () => {
  const bead = [{from:'A', to:'B', along:1, kind:'data', alpha:1}];
  for (const id of ['a1', 'a8']) {
    const still = sceneAt(S(id), 0, {reduced:true}), moving = sceneAt(S(id), 0);
    // Reduced motion: the bead stands at B from story 0, before the 0.6 s a step's bead waits for, to the end of 상황.
    assert.deepEqual(still.tokens, bead, `${id} reduced at story 0`);
    for (const inside of [0.5, 3, 7.999]) assert.deepEqual(at(id, 0, inside, {reduced:true}).tokens, bead, `${id} reduced at ${inside}`);
    // With motion the bead is the animation: it leaves A at 1.4 s.
    assert.deepEqual(moving.tokens, [], `${id} with motion at story 0`);
    assert.deepEqual(at(id, 0, 1.39).tokens, []);
    assert.deepEqual(at(id, 0, 1.4).tokens, [{from:'A', to:'B', along:0, kind:'data', alpha:1}]);
    // Either way the opening frame says what the card and the caption say: A sends to B on the carrying link.
    for (const display of [still, moving]) {
      assert.deepEqual(display.card, cardOf(S(id), 0), `${id}: the 상황 card`);
      assert.equal(display.caption.text, '상황: 위성 A가 B로 데이터를 보내는 중');
      assert.equal(display.focus, 'A');
      assert.deepEqual(busyLinks(display), ['A-B:route']);
      assert.deepEqual(display.flow.map(item => `${item.from}${item.to}`), ['AB', 'AB', 'AB']);
      assert.deepEqual([display.tags, labelsOf(display), chipsOf(display)], [[], {}, {A:['원본']}]);
    }
  }
  assert.equal(cardOf(S('a1'), 0).body, '위성 A가 B로 보내던 중 A–B 링크가 끊김 (예: 300 s)');
  // A step's bead still waits for the event with reduced motion.
  assert.deepEqual(at('n1', 4, 0.59, {reduced:true}).tokens, []);
  assert.deepEqual(at('n1', 4, 0.6, {reduced:true}).tokens, [{from:'B', to:'D', along:1, kind:'data', alpha:1}]);
  assert.deepEqual(at('a1', 1, 0.5, {reduced:true}).tokens, [], 'step 1 of 비정상 1 moves no bead');
});

test('a label changes with the event, or when a bead takes a chip of its node away, never beside a chip of the other state', () => {
  // 비정상 6, step 3: the hash fault stays beside '사본 2 못 씀' until the new copy replaces it.
  for (const inside of [0, 0.6, 1.4, 2.99]) {
    assert.deepEqual(nodeOf(at('a6', 3, inside), 'C').label, {text:'해시 불일치', tone:'fault'}, `a6 step 3 at ${inside}`);
    assert.deepEqual(texts(nodeOf(at('a6', 3, inside), 'C').chips), ['사본 2 못 씀'], `a6 step 3 at ${inside}`);
  }
  assert.equal(nodeOf(at('a6', 3, 3.0), 'C').label, null);
  assert.deepEqual(texts(nodeOf(at('a6', 3, 3.0), 'C').chips), ['새 사본']);
  assert.deepEqual(labelsOf(rest('a6', 3)), {});
  // 비정상 5, step 4: A's power warning goes with '처리 대기 6건' when B's result comes in.
  for (const inside of [0.6, 2.99]) {
    assert.deepEqual(nodeOf(at('a5', 4, inside), 'A').label, {text:'전력 제한 (식 구간)', tone:'warning'}, `a5 step 4 at ${inside}`);
    assert.deepEqual(texts(nodeOf(at('a5', 4, inside), 'A').chips), ['처리 대기 6건']);
  }
  assert.equal(nodeOf(at('a5', 4, 3.0), 'A').label, null);
  assert.deepEqual(texts(nodeOf(at('a5', 4, 3.0), 'A').chips), ['처리 완료']);
  // 비정상 8, step 5 ('C 복구 뒤 빠진 사본과 목록 맞춤'): C holds no chip the bead takes away, so it recovers with the
  // event, before its card says 'C 복구', and the copy comes in after.
  assert.deepEqual(nodeOf(at('a8', 5, 0.59), 'C').label, {text:'노드 장애', tone:'fault'});
  assert.equal(nodeOf(at('a8', 5, 0.6), 'C').label, null);
  assert.equal(at('a8', 5, 1.2).card.head, 'C 복구, 사본 맞춤');
  assert.deepEqual(nodeOf(at('a8', 5, 2.99), 'C').chips, []);
  assert.deepEqual(texts(nodeOf(at('a8', 5, 3.0), 'C').chips), ['사본 맞춤']);
  // A build without beads: with the event.
  assert.equal(nodeOf(at('a8', 2, 0.59), 'C').label, null);
  assert.deepEqual(nodeOf(at('a8', 2, 0.6), 'C').label, {text:'노드 장애', tone:'fault'});

  // Over every frame of every build in which a label changes: the label of the build before never stands beside
  // a chip only this build brings, and the new label never beside a chip only the build before held.
  const labelIn = (state, id) => state.faults[id] ? {text:state.faults[id], tone:'fault'} : state.warnings[id] ? {text:state.warnings[id], tone:'warning'} : null;
  let changes = 0;
  for (const scenario of SCENARIOS) {
    for (let build = 1; build < buildCount(scenario); build++) {
      const now = stateAt(scenario, build), before = stateAt(scenario, build - 1);
      for (const id of SATELLITES) {
        const from = JSON.stringify(labelIn(before, id)), to = JSON.stringify(labelIn(now, id));
        if (from === to) continue;
        changes += 1;
        const old = texts(before.chips[id] ?? []), fresh = texts(now.chips[id] ?? []);
        const leaving = old.filter(text => !fresh.includes(text)), coming = fresh.filter(text => !old.includes(text));
        const seen = new Set();
        for (let frame = 0; frame < 240; frame++) {
          const node = nodeOf(sceneAt(scenario, buildStart(build) + frame / 30), id), shown = texts(node.chips), label = JSON.stringify(node.label);
          const where = `${scenario.id} build ${build} ${id} at ${(frame / 30).toFixed(3)} s`;
          assert.ok(label === from || label === to, where);
          if (label === to) assert.ok(!shown.some(text => leaving.includes(text)), `${where}: the new label beside ${shown}`);
          else assert.ok(!shown.some(text => coming.includes(text)), `${where}: the old label beside ${shown}`);
          seen.add(label);
        }
        assert.equal(seen.size, 2, `${scenario.id} build ${build} ${id}: the label changes inside its build`);
      }
    }
  }
  assert.equal(changes, 8, 'a3 B, a4 A, a5 A twice, a6 C twice, a8 C twice');
});

test('the display list names the nodes, the places and the caption in the words of the data', () => {
  const display = at('n1', 3, 5);
  assert.deepEqual(Object.keys(display), ['build', 'inside', 'kind', 'caption', 'focus', 'shot', 'nodes', 'places', 'links', 'flow', 'beams',
    'tokens', 'call', 'tags', 'card', 'signature']);
  assert.deepEqual([display.build, display.inside, display.kind], [3, 5, 'step']);
  assert.deepEqual(display.caption, {text:'사본을 위성 B, C에 둠', count:'3 / 5'});
  assert.deepEqual(display.nodes.map(node => [node.id, node.kind, node.name, node.role, node.plane]), [
    ['A', 'satellite', '위성 A', '촬영, 원본', 'P1'], ['B', 'satellite', '위성 B', '사본 1, 중계', 'P1'],
    ['C', 'satellite', '위성 C', '사본 2', 'P2'], ['D', 'satellite', '위성 D', '지상국 교신', 'P2']]);
  assert.deepEqual(Object.keys(display.nodes[0]), ['id', 'kind', 'name', 'role', 'plane', 'focus', 'label', 'chips', 'notes', 'pulse']);
  // Places in the order G, G2, T, whatever order the scenario writes them in.
  assert.deepEqual(S('n1').places, ['T', 'G']);
  assert.deepEqual(display.places.map(place => [place.id, place.kind, place.name]), [['G', 'station', '지상국'], ['T', 'target', '촬영 지역']]);
  assert.deepEqual(Object.keys(display.places[0]), ['id', 'kind', 'name', 'active', 'notes', 'pulse']);
  assert.deepEqual(at('a2', 0, 1).places.map(place => [place.id, place.kind, place.name]), [['G', 'station', '지상국 1'], ['G2', 'station', '지상국 2']]);
  assert.deepEqual(at('n3', 0, 1).places.map(place => place.id), ['G']);
  // The rogue node of 비정상 7: last, no role, no plane, never a chip, a label or a ring.
  const rogue = at('a7', 1, 3).nodes[4];
  assert.deepEqual(rogue, {id:'X', kind:'rogue', name:'미확인 노드', role:'', plane:null, focus:false, label:null, chips:[], notes:[], pulse:null});
  assert.deepEqual(at('a7', 1, 3).nodes.map(node => node.id), ['A', 'B', 'C', 'D', 'X']);
  // Kinds and captions over a whole scenario.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(build => rest('n1', build).kind), ['situation', 'step', 'step', 'step', 'step', 'step', 'checks']);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(build => rest('n1', build).caption.count), ['', '1 / 5', '2 / 5', '3 / 5', '4 / 5', '5 / 5', '']);
  assert.equal(rest('n1', 0).caption.text, '상황: 위성 A가 촬영 지역 위를 지남');
  assert.equal(rest('n1', 6).caption.text, '확인');
  // A story time outside the scenario is read as its nearest moment.
  assert.deepEqual([sceneAt(S('n1'), -5).build, sceneAt(S('n1'), -5).inside], [0, 0]);
  assert.equal(sceneAt(S('n1'), 1e6).build, 6);
  near(sceneAt(S('n1'), 1e6).inside, 7.999, 'the last frame');
  assert.deepEqual(sceneAt(S('n1'), 1e6), sceneAt(S('n1'), lastStory(S('n1'))));
});

test('chips at the last frame of every build are the ones the acceptance table names', () => {
  const copies = {A:['원본'], B:['사본 1'], C:['사본 2']};
  const table = {
    n1:[{}, {A:['선별 영상']}, {A:['원본']}, copies, {...copies, D:['전송 대기']}, copies, copies],
    n2:[{D:['일반 3건 대기']}, {A:['경보'], D:['일반 3건 대기']}, {A:['경보'], D:['일반 3건 대기']}, {A:['원본'], D:['경보', '일반 3건 대기']},
      {A:['원본'], D:['일반 3건 대기']}, {A:['원본']}, {A:['원본']}],
    n3:[{A:['원본'], C:['사본']}, {A:['원본'], C:['사본']}, {A:['원본'], C:['사본']}, {A:['원본'], C:['사본'], D:['요청 데이터']},
      {A:['원본'], C:['사본']}, {A:['원본'], C:['사본']}],
    a1:[{A:['원본']}, {A:['원본']}, {A:['원본', '보관 중']}, {A:['원본', '보관 중']}, {A:['원본'], D:['전송 대기']}, {A:['원본']}, {A:['원본']}],
    a2:[{D:['전송 대기']}, {D:['전송 대기']}, {D:['보관 중']}, {D:['보관 중']}, {C:['전송 대기'], D:['보관 유지']}, {}, {}],
    a3:[copies, copies, copies, {...copies, B:['사본 1 못 씀']}, {...copies, B:['사본 1 못 씀'], D:['새 사본']},
      {...copies, B:['사본 1 못 씀'], D:['새 사본']}, {...copies, B:['사본 1 못 씀'], D:['새 사본']}],
    a4:[{A:['원본']}, {A:['원본']}, {A:['원본']}, {A:['원본'], C:['옮긴 데이터']}, {A:['원본', '저장 70%', '로그'], C:['옮긴 데이터']},
      {A:['원본', '저장 70%', '로그'], C:['옮긴 데이터']}],
    a5:[{A:['처리 대기 12건']}, {A:['처리 대기 12건']}, {A:['처리 대기 12건']}, {A:['처리 대기 6건'], B:['처리 중 6건']}, {A:['처리 완료']}, {A:['처리 완료']}],
    a6:[copies, copies, {...copies, C:['사본 2 못 씀']}, {...copies, C:['새 사본']}, {...copies, C:['새 사본']}, {...copies, C:['새 사본']}],
    a7:[{}, {}, {}, {}, {B:['로그']}, {B:['로그']}],
    a8:[{A:['원본']}, {A:['원본']}, {A:['원본']}, {A:['원본', '보관 중']}, {A:['원본']}, {A:['원본'], C:['사본 맞춤']}, {A:['원본'], C:['사본 맞춤']}]};
  assert.deepEqual(Object.keys(table), SCENARIOS.map(scenario => scenario.id));
  for (const [id, rows] of Object.entries(table)) {
    assert.equal(rows.length, buildCount(S(id)));
    rows.forEach((row, build) => assert.deepEqual(chipsOf(rest(id, build)), row, `${id} build ${build}`));
  }
  // In the display list a chip follows chipsAt.
  for (const inside of [0, 1.39, 1.4, 2.99, 3, 4.84, 4.85, 7.999]) {
    for (const id of SATELLITES) assert.deepEqual(nodeOf(at('n2', 3, inside), id).chips, chipsAt(S('n2'), 3, inside, id), `${id} at ${inside}`);
  }
});

test('a fault comes before a warning on the same satellite', () => {
  const a4 = S('a4');
  const both = {...a4, base:{...a4.base, faults:{A:'노드 장애'}}};
  assert.deepEqual(stateAt(both, 0).faults, {A:'노드 장애'});
  assert.deepEqual(stateAt(both, 0).warnings, {A:'저장 92%'});
  assert.deepEqual(nodeCard(both, 0, 'A').label, {text:'노드 장애', tone:'fault'});
  assert.deepEqual(nodeOf(sceneAt(both, 1), 'A').label, {text:'노드 장애', tone:'fault'});
  assert.deepEqual(nodeCard(a4, 0, 'A').label, {text:'저장 92%', tone:'warning'});
  assert.equal(nodeCard(a4, 4, 'A').label, null);
  assert.equal(nodeCard(a4, 0, 'B').label, null);
});

test('rules the eleven scenarios never put to the test hold on a scenario made for them', () => {
  const n1 = S('n1'), a1 = S('a1'), a7 = S('a7');
  const withStep = (scenario, index, state, more = {}) =>
    ({...scenario, steps:scenario.steps.map((step, at) => at === index ? {...step, ...more, state} : step)});

  // A hidden link stays hidden over the steps; a planned link lasts one step, whatever the next one writes.
  const quiet = withStep(a7, 0, {focus:'B'});
  assert.deepEqual(stateAt(quiet, 1).links, {XB:'hidden'});
  const dark = {...n1, base:{links:{AC:'hidden'}}};
  assert.deepEqual([0, 1, 2].map(build => linkState(dark, stateAt(dark, build), 'AC')), ['hidden', 'hidden', 'hidden']);
  assert.equal(linkOf(sceneAt(dark, buildRest(2)), 'AC'), null);
  assert.deepEqual(stateAt(dark, 3).links, {AB:'route', AC:'route'}, 'until a step writes it');
  const waiting = withStep(a1, 3, {focus:'A'});
  assert.deepEqual(stateAt(a1, 3).links, {AB:'cut', AC:'planned', CD:'planned'});
  assert.deepEqual(stateAt(waiting, 4).links, {AB:'cut'});

  // A node that takes a bead in and sends another out in one step: its old chip goes with the bead that
  // leaves (1.4), its new chip comes with the bead that arrives (3.0).
  const relay = {...withStep(n1, 0, {focus:'B', tokens:[{path:['A', 'B'], kind:'data'}, {path:['B', 'D'], kind:'data'}],
    chips:{B:[{text:'새 사본', type:'new'}]}}), base:{chips:{B:[{text:'사본 1', type:'copy'}]}}};
  assert.deepEqual(texts(chipsAt(relay, 1, 1.39, 'B')), ['사본 1']);
  assert.deepEqual(chipsAt(relay, 1, 1.4, 'B'), []);
  assert.deepEqual(chipsAt(relay, 1, 2.99, 'B'), []);
  assert.deepEqual(texts(chipsAt(relay, 1, 3.0, 'B')), ['새 사본']);
  assert.deepEqual(texts(nodeOf(sceneAt(relay, 8 + 2), 'B').chips), []);
  assert.deepEqual(texts(nodeOf(sceneAt(relay, 8 + 3), 'B').chips), ['새 사본']);

  // A node no bead starts or ends at changes once the last bead of the build is in; so does a relay.
  const late = {...withStep(n1, 0, {focus:'A', tokens:[{path:['T', 'A'], kind:'raw'}, {path:['A', 'B', 'D'], kind:'data'}], chips:{B:[], C:[]}}),
    base:{chips:{B:[{text:'사본 1', type:'copy'}], C:[{text:'사본 2', type:'copy'}]}}};
  for (const [id, chip] of [['B', '사본 1'], ['C', '사본 2']]) {
    for (const inside of [0.6, 3.0, 4.84]) assert.deepEqual(texts(chipsAt(late, 1, inside, id)), [chip], `${id} at ${inside}`);
    assert.deepEqual(chipsAt(late, 1, 4.85, id), [], `${id} with the last arrival`);
  }
  // A label on a node whose chip leaves with a bead changes when the bead leaves; a label on a node that only
  // takes chips in changes with the event.
  const sent = {...withStep(n1, 0, {focus:'A', tokens:[{path:['A', 'B'], kind:'data'}], chips:{A:[]}, warnings:{A:''}}),
    base:{chips:{A:[{text:'원본', type:'original'}]}, warnings:{A:'저장 92%'}}};
  assert.deepEqual(nodeOf(sceneAt(sent, 8 + 1.39), 'A').label, {text:'저장 92%', tone:'warning'});
  assert.deepEqual(texts(nodeOf(sceneAt(sent, 8 + 1.39), 'A').chips), ['원본']);
  assert.equal(nodeOf(sceneAt(sent, 8 + 1.4), 'A').label, null);
  assert.deepEqual(nodeOf(sceneAt(sent, 8 + 1.4), 'A').chips, []);
  const marked = withStep(n1, 0, {focus:'A', tokens:[{path:['T', 'A'], kind:'raw'}], chips:{A:[{text:'선별 영상', type:'data'}]}, faults:{A:'노드 장애'}});
  assert.equal(nodeOf(sceneAt(marked, 8 + 0.59), 'A').label, null);
  assert.deepEqual(nodeOf(sceneAt(marked, 8 + 0.6), 'A').label, {text:'노드 장애', tone:'fault'});
  assert.deepEqual(nodeOf(sceneAt(marked, 8 + 2.99), 'A').chips, []);
  assert.deepEqual(texts(nodeOf(sceneAt(marked, 8 + 3), 'A').chips), ['선별 영상']);

  // A pill at a satellite that comes with a bead, and nothing else with it: the signature tells.
  const pill = withStep(n1, 0, {focus:'A', tokens:[{path:['T', 'A'], kind:'raw'}], notes:[{at:'A', text:'수신, 서명 확인', tone:'info'}]});
  assert.deepEqual(nodeOf(sceneAt(pill, 8 + 2.9), 'A').notes, []);
  assert.deepEqual(nodeOf(sceneAt(pill, 8 + 3), 'A').notes, [{text:'수신, 서명 확인', tone:'info'}]);
  assert.notEqual(sceneAt(pill, 8 + 2.9).signature, sceneAt(pill, 8 + 3).signature);
  assert.equal(sceneAt(pill, 8 + 2).signature, sceneAt(pill, 8 + 2.9).signature);
  // The same pill in another tone, a place lit or not, with all else equal: the signature tells.
  const toned = withStep(n1, 0, {focus:'A', tokens:[{path:['T', 'A'], kind:'raw'}], notes:[{at:'A', text:'수신, 서명 확인', tone:'good'}]});
  assert.notEqual(sceneAt(pill, 8 + 5).signature, sceneAt(toned, 8 + 5).signature);
  const lit = withStep(n1, 1, {...n1.steps[1].state, beams:['downlink']});
  assert.equal(placeOf(sceneAt(lit, 16 + 5), 'G').active, true);
  assert.notEqual(sceneAt(lit, 16 + 5).signature, sceneAt(n1, 16 + 5).signature);
  // The label of a satellite in another tone, with all else equal.
  const a4 = S('a4');
  assert.notEqual(sceneAt({...a4, base:{chips:a4.base.chips, faults:a4.base.warnings}}, 3).signature, sceneAt(a4, 3).signature);

  // A SW named in a step's title alone lights nothing: only the detail and the caption count.
  const titled = withStep(n1, 2, n1.steps[2].state, {title:SOFTWARE[2]});
  assert.deepEqual(nodeCard(titled, 3, 'A').software.filter(row => row.lit), []);
  const captioned = withStep(n1, 2, n1.steps[2].state, {caption:SOFTWARE[2]});
  assert.deepEqual(nodeCard(captioned, 3, 'A').software.filter(row => row.lit).map(row => row.name), [SOFTWARE[2]]);

  // Two planned legs written after another link draw on in their own order.
  const legs = withStep(n1, 0, {focus:'A', links:{AB:'cut', BD:'planned', CD:'planned'}});
  near(linkOf(sceneAt(legs, 8 + 0.9), 'BD').grow, 0.5, 'the first planned leg');
  assert.equal(linkOf(sceneAt(legs, 8 + 0.9), 'CD').grow, 0);
  near(linkOf(sceneAt(legs, 8 + 1.5), 'CD').grow, 0.5, 'the second planned leg');
});

test('the signature changes exactly when a word or a mark of the overlay changes', () => {
  // The same settled state at two moments, then the arrival of a chip.
  assert.equal(at('n1', 1, 2.0).signature, at('n1', 1, 2.5).signature);
  assert.notEqual(at('n1', 1, 2.9).signature, at('n1', 1, 3.0).signature);
  assert.equal(at('n1', 1, 3.0).signature, at('n1', 1, 7.999).signature);
  assert.notEqual(at('n1', 1, 0.59).signature, at('n1', 1, 0.6).signature, 'the event: focus and the place lit');
  assert.notEqual(at('n1', 1, 1.19).signature, at('n1', 1, 1.2).signature, 'the card');
  assert.notEqual(at('a1', 1, 0.99).signature, at('a1', 1, 1.0).signature, 'a tag');
  assert.notEqual(rest('n1', 1).signature, at('n1', 2, 0).signature, 'the build');
  assert.notEqual(sceneAt(S('a3'), 4).signature, sceneAt(S('a6'), 4).signature, 'the scenario');
  assert.equal(typeof at('n1', 1, 2).signature, 'string');

  // Over every frame of every scenario: two neighbouring frames have the same signature exactly when the
  // words and the marks the overlay writes are the same.
  const written = display => JSON.stringify([display.build, display.focus, display.card !== null, display.call?.from ?? null,
    display.nodes.map(node => [node.id, node.focus, node.label, node.chips, node.notes]),
    display.places.map(place => [place.id, place.active, place.notes]),
    display.tags.map(tag => [tag.from, tag.to, tag.text, tag.tone])]);
  let changes = 0;
  for (const reduced of [false, true]) {
    for (const scenario of SCENARIOS) {
      let before = null;
      for (let frame = 0; frame / 30 < storyLength(scenario); frame++) {
        const display = sceneAt(scenario, frame / 30, {reduced});
        const now = [display.signature, written(display)];
        if (before) {
          assert.equal(now[0] === before[0], now[1] === before[1], `${scenario.id} at ${(frame / 30).toFixed(3)} s`);
          if (now[0] !== before[0]) changes += 1;
        }
        before = now;
      }
    }
  }
  assert.ok(changes > 300, `the walk saw the overlay change ${changes} times`);
});

test('every frame of every scenario names only ids, words and numbers the stage and the overlay can draw', () => {
  const words = new Set(scenarioTexts());
  const said = (text, where) => assert.ok(words.has(text), `${where}: ${text} is a word of the data`);
  const unit = (value, where) => assert.ok(typeof value === 'number' && value >= 0 && value <= 1, `${where}: ${value}`);
  const most = {chips:0, nodeNotes:0, placeNotes:0, tags:0, tokens:0, routes:0, beams:0, receivers:0};
  let frames = 0;
  for (const reduced of [false, true]) {
    for (const scenario of SCENARIOS) {
      const points = new Set([...scenario.nodes, ...scenario.places]);
      for (let frame = 0; frame / 30 < storyLength(scenario); frame++) {
        const story = frame / 30, display = sceneAt(scenario, story, {reduced}), where = `${scenario.id} at ${story.toFixed(3)} s`;
        frames += 1;
        assert.equal(display.build, buildAt(scenario, story), where);
        assert.equal(display.kind, buildKind(scenario, display.build), where);
        said(display.caption.text, where);
        assert.deepEqual(display.nodes.map(node => node.id), ['A', 'B', 'C', 'D', 'X'].filter(id => scenario.nodes.includes(id)), where);
        assert.deepEqual(display.places.map(place => place.id), ['G', 'G2', 'T'].filter(id => scenario.places.includes(id)), where);
        for (const node of display.nodes) {
          said(node.name, where);
          if (node.role) said(node.role, where);
          if (node.label) { said(node.label.text, where); assert.ok(['fault', 'warning'].includes(node.label.tone), where); }
          for (const chip of node.chips) { said(chip.text, where); assert.ok(CHIP_TYPES.includes(chip.type), where); }
          most.chips = Math.max(most.chips, node.chips.length);
          most.nodeNotes = Math.max(most.nodeNotes, node.notes.length);
          assert.equal(node.focus, display.focus === node.id, where);
        }
        for (const place of display.places) {
          said(place.name, where);
          most.placeNotes = Math.max(most.placeNotes, place.notes.length);
        }
        for (const item of [...display.nodes, ...display.places]) {
          for (const note of item.notes) { said(note.text, where); assert.ok(NOTE_TONES.includes(note.tone), where); }
          if (item.pulse !== null) assert.ok(item.pulse >= 0 && item.pulse < 1 && !reduced, `${where}: pulse ${item.pulse}`);
        }
        for (const link of display.links) {
          assert.deepEqual([...LINKS[link.id]].sort(), [link.from, link.to].sort(), where);
          assert.ok(['normal', 'route', 'planned', 'cut', 'unused'].includes(link.state), `${where}: ${link.state}`);
          assert.ok(points.has(link.from) && points.has(link.to), where);
          assert.equal(link.tone, link.id === 'XB' ? 'forged' : 'data', where);
          assert.ok(link.gap >= 0 && link.gap <= TIMING.cut_gap && (link.gap === 0 || link.state === 'cut'), `${where}: gap ${link.gap}`);
          unit(link.grow, where);
          assert.ok(link.grow === 1 || link.state === 'planned', where);
        }
        const routes = display.links.filter(link => link.state === 'route');
        most.routes = Math.max(most.routes, routes.length);
        assert.equal(display.flow.length, routes.length * TIMING.flow_beads, where);
        for (const bead of display.flow) {
          assert.ok(routes.some(link => link.from === bead.from && link.to === bead.to && link.tone === bead.tone), where);
          assert.ok(bead.along >= 0 && bead.along < 1, where);
        }
        most.beams = Math.max(most.beams, display.beams.length);
        for (const beam of display.beams) {
          assert.deepEqual({from:beam.from, to:beam.to, look:beam.look, tone:beam.tone}, {...BEAMS[beam.id]}, where);
          assert.ok(points.has(beam.from) && points.has(beam.to), where);
          unit(beam.grow, where);
        }
        most.tokens = Math.max(most.tokens, display.tokens.length);
        for (const bead of display.tokens) {
          assert.ok(points.has(bead.from) && points.has(bead.to) && TOKEN_KINDS.includes(bead.kind), where);
          unit(bead.along, where);
          assert.ok(bead.alpha > 0 && bead.alpha <= 1, where);
        }
        if (display.call) {
          assert.ok(SATELLITES.includes(display.call.from) && display.call.arcs === true, where);
          assert.ok(display.call.to.every(id => SATELLITES.includes(id) && id !== display.call.from), where);
          most.receivers = Math.max(most.receivers, display.call.to.length);
          for (const bead of display.call.beads) assert.ok(display.call.to.includes(bead.to) && bead.along > 0 && bead.along < 1, where);
          if (display.call.wave !== null) assert.ok(display.call.wave >= 0 && display.call.wave < 1 && !reduced, where);
          if (reduced) assert.deepEqual(display.call.beads, [], where);
        }
        most.tags = Math.max(most.tags, display.tags.length);
        for (const tag of display.tags) {
          said(tag.text, where);
          assert.ok(points.has(tag.from) && points.has(tag.to) && NOTE_TONES.includes(tag.tone), where);
          unit(tag.along, where);
        }
        if (display.card) {
          assert.ok(SATELLITES.includes(display.card.anchor), where);
          said(display.card.head, where);
          if (display.card.body) said(display.card.body, where);
          for (const row of display.card.rows) said(row, where);
        } else assert.equal(reduced, false, where);
        for (const id of display.shot.subject) assert.ok(points.has(id), where);
      }
    }
  }
  assert.equal(frames, 2 * 30 * (6 * 56 + 5 * 48), 'six scenarios of 56 s and five of 48 s, with and without motion');
  // The pools the stage and the overlay are built with (specification 9.2 and 10.1) are never outrun.
  assert.deepEqual(most, {chips:3, nodeNotes:2, placeNotes:1, tags:2, tokens:2, routes:2, beams:1, receivers:3});
});

test('the model is pure: the same moment gives the same list, and a caller may change what it was given', () => {
  const frozen = JSON.stringify(SCENARIOS);
  for (const [id, story] of [['n1', 0], ['n1', 27.3], ['a1', 9], ['a3', 25.1], ['a7', 46], ['a8', 55.999]]) {
    const first = sceneAt(S(id), story), second = sceneAt(S(id), story);
    assert.deepEqual(first, second);
    assert.notEqual(first, second);
    assert.notEqual(first.nodes, second.nodes);
    // Emptying everything of one list leaves the next one whole.
    for (const node of first.nodes) { node.chips.length = 0; node.notes.length = 0; }
    for (const key of ['nodes', 'places', 'links', 'flow', 'beams', 'tokens', 'tags']) first[key].length = 0;
    if (first.card) first.card.rows.length = 0;
    assert.deepEqual(sceneAt(S(id), story), second);
  }
  const state = stateAt(S('a3'), 3);
  state.links.AB = 'route';
  delete state.faults.B;
  assert.deepEqual(stateAt(S('a3'), 3).links, {AB:'unused', BD:'unused'});
  assert.deepEqual(stateAt(S('a3'), 3).faults, {B:'저장 모듈 이상'});
  const card = nodeCard(S('n1'), 6, 'A');
  card.chips.length = 0;
  card.software.length = 0;
  assert.equal(nodeCard(S('n1'), 6, 'A').chips.length, 1);
  assert.equal(nodeCard(S('n1'), 6, 'A').software.length, 8);
  cardOf(S('n1'), 6).rows.length = 0;
  assert.equal(cardOf(S('n1'), 6).rows.length, 3);
  assert.equal(JSON.stringify(SCENARIOS), frozen, 'the data is as it was');
});

test('the story card, the caption and the step rows of every build', () => {
  const n1 = S('n1'), a2 = S('a2');
  assert.deepEqual(cardOf(n1, 0), {anchor:'A', kind:'situation', number:null, head:'상황', body:'위성 A가 영상을 찍어 처리하고 사본을 둔 뒤 지상국으로 보냄', rows:[]});
  assert.deepEqual(cardOf(n1, 4), {anchor:'A', kind:'step', number:4, head:'지상국 쪽으로 전달', body:'데이터 전달 SW가 교신 계획으로 경로 계산 (CGR)', rows:[]});
  assert.deepEqual(cardOf(n1, 5).anchor, 'D');
  assert.deepEqual(cardOf(n1, 6), {anchor:'D', kind:'checks', number:null, head:'확인', body:'', rows:['결과가 지상국에 도착', '사본 2개 유지 (B, C)', '서명 확인 통과']});
  assert.equal(cardOf(S('a1'), 0).anchor, 'A', 'the focus the opening state gives');
  assert.equal(cardOf(a2, 0).anchor, 'D', 'without one, the satellite that acts first');
  assert.equal(cardOf(a2, 6).anchor, 'C');
  for (const scenario of SCENARIOS) {
    const n = scenario.steps.length;
    assert.equal(actingOf(scenario, 0), scenario.situation.state?.focus ?? scenario.steps[0].state.focus, scenario.id);
    assert.equal(actingOf(scenario, n + 1), scenario.steps[n - 1].state.focus, scenario.id);
    scenario.steps.forEach((step, index) => {
      assert.equal(actingOf(scenario, index + 1), step.state.focus, `${scenario.id} step ${index + 1}`);
      assert.deepEqual(cardOf(scenario, index + 1), {anchor:step.state.focus, kind:'step', number:index + 1, head:step.title, body:step.detail, rows:[]});
      assert.deepEqual(captionOf(scenario, index + 1), {text:step.caption, count:`${index + 1} / ${n}`});
    });
    for (let build = 0; build <= n + 1; build++) {
      assert.equal(cardOf(scenario, build).anchor, actingOf(scenario, build), `${scenario.id} build ${build}: the card stands at the acting satellite`);
      assert.ok(SATELLITES.includes(actingOf(scenario, build)));
    }
    assert.deepEqual(captionOf(scenario, 0), {text:scenario.situation.caption, count:''});
    assert.deepEqual(captionOf(scenario, n + 1), {text:'확인', count:''});
    assert.deepEqual(cardOf(scenario, n + 1).rows, [...scenario.checks]);
    assert.equal(cardOf(scenario, 0).body, scenario.situation.text);
  }
  assert.deepEqual(captionOf(n1, 3), {text:'사본을 위성 B, C에 둠', count:'3 / 5'});
  assert.deepEqual(captionOf(S('n3'), 4), {text:'교신이 남아 있으면 바로, 아니면 다음 교신 때', count:'4 / 4'});

  assert.deepEqual(stepRows(n1), [
    {build:0, mark:'상황', title:'', lane:''},
    {build:1, mark:'1', title:'촬영, 선별', lane:'위성 A'},
    {build:2, mark:'2', title:'보호, 저장', lane:'위성 A'},
    {build:3, mark:'3', title:'사본 2개 배치', lane:'위성 B, C, D'},
    {build:4, mark:'4', title:'지상국 쪽으로 전달', lane:'위성 B, C, D'},
    {build:5, mark:'5', title:'지상 전송, 수신 확인', lane:'지상국'},
    {build:6, mark:'확인', title:'', lane:''}]);
  assert.deepEqual(stepRows(a2).map(row => row.lane), ['', '위성 D', '위성 D', '위성 D', '위성 C', '지상국 1, 2', '']);
  assert.deepEqual(stepRows(S('a7')).map(row => row.lane), ['', '미확인 노드', '위성 B', '위성 B', '위성 A, C, D', '']);
  for (const scenario of SCENARIOS) {
    const rows = stepRows(scenario);
    assert.equal(rows.length, buildCount(scenario));
    assert.deepEqual(rows.map(row => row.build), rows.map((row, index) => index));
    assert.ok(rows.slice(1, -1).every(row => row.title !== '' && row.lane !== ''), `${scenario.id}: every step has a title and a lane`);
  }
});

test('the node card lights the onboard SW the step names, on the acting satellite only', () => {
  const n1 = S('n1');
  const lit = (scenario, build, id) => nodeCard(scenario, build, id).software.filter(row => row.lit).map(row => row.name);
  assert.deepEqual(lit(n1, 1, 'A'), ['영상 선별 AI']);
  assert.deepEqual(lit(n1, 2, 'A'), ['보안 SW', '데이터 분산 저장 SW']);
  assert.deepEqual(lit(n1, 3, 'A'), []);
  assert.deepEqual(lit(n1, 4, 'A'), ['데이터 전달 SW']);
  assert.deepEqual(lit(n1, 5, 'D'), []);
  for (let build = 1; build <= 5; build++) {
    for (const id of SATELLITES.filter(other => other !== n1.steps[build - 1].state.focus)) assert.deepEqual(lit(n1, build, id), [], `${id} in step ${build}`);
  }
  for (const scenario of SCENARIOS) {
    for (const build of [0, scenario.steps.length + 1]) for (const id of SATELLITES) assert.deepEqual(lit(scenario, build, id), [], `${scenario.id} build ${build} ${id}`);
  }
  // How many rows each step lights on its acting satellite, as counted on the concept page.
  const counts = Object.fromEntries(SCENARIOS.map(scenario => [scenario.id,
    scenario.steps.map((step, index) => lit(scenario, index + 1, step.state.focus).length)]));
  assert.deepEqual(counts, {n1:[1, 2, 0, 1, 0], n2:[1, 1, 1, 0, 0], n3:[0, 2, 1, 0], a1:[1, 1, 2, 0, 0], a2:[0, 0, 1, 0, 0],
    a3:[1, 0, 1, 2, 0], a4:[2, 0, 1, 0], a5:[1, 1, 1, 0], a6:[1, 0, 0, 0], a7:[0, 1, 0, 0], a8:[0, 0, 1, 0, 0]});
  assert.equal(Object.values(counts).flat().filter(count => count > 0).length, 23, '23 of the 50 steps light at least one');
  assert.deepEqual(lit(S('a1'), 3, 'A'), ['운용 판단 AI', '데이터 전달 SW']);
  assert.deepEqual(lit(S('a7'), 2, 'B'), ['보안 SW']);

  // The whole card.
  const card = nodeCard(n1, 2, 'A');
  assert.deepEqual(Object.keys(card), ['id', 'name', 'role', 'label', 'chips', 'software']);
  assert.deepEqual([card.id, card.name, card.role, card.label], ['A', '위성 A', '촬영, 원본', null]);
  assert.deepEqual(card.chips, [{text:'원본', type:'original'}]);
  assert.deepEqual(card.software.map(row => row.name), [...SOFTWARE]);
  assert.deepEqual(card.software.map(row => row.note), ['', '', '', '', '', '상시 감시', '', '']);
  // 이상 탐지 복구 AI is on watch whenever it is not acting; lit in 비정상 3, step 1 on B.
  for (const id of SATELLITES) {
    const watcher = nodeCard(n1, 0, id).software[5];
    assert.deepEqual(watcher, {name:'이상 탐지 복구 AI', lit:false, note:'상시 감시'});
  }
  assert.deepEqual(nodeCard(S('a3'), 1, 'B').software[5], {name:'이상 탐지 복구 AI', lit:true, note:''});
  assert.deepEqual(nodeCard(S('a3'), 1, 'A').software[5], {name:'이상 탐지 복구 AI', lit:false, note:'상시 감시'});
  assert.deepEqual(nodeCard(S('a3'), 1, 'B').label, {text:'저장 모듈 이상', tone:'fault'});
  assert.deepEqual(texts(nodeCard(S('a3'), 6, 'B').chips), ['사본 1 못 씀']);
  assert.deepEqual(nodeCard(S('a3'), 6, 'D').chips, [{text:'새 사본', type:'new'}]);
  assert.deepEqual(nodeCard(n1, 0, 'A').chips, []);
  for (const scenario of SCENARIOS) {
    for (let build = 0; build < buildCount(scenario); build++) {
      for (const id of SATELLITES) {
        const state = stateAt(scenario, build), shown = nodeCard(scenario, build, id);
        assert.deepEqual(shown.chips, state.chips[id] ?? [], `${scenario.id} build ${build} ${id}`);
        assert.deepEqual([shown.name, shown.role], [NAMES[id], ROLES[id]]);
        assert.ok(shown.software.every(row => row.note === '' || (row.name === SOFTWARE[5] && !row.lit)));
      }
    }
  }
  for (const id of ['X', 'G', 'T', '', 'E', undefined, null]) assert.equal(nodeCard(S('a7'), 1, id), null);
});

test('the legend holds the bead kinds a scenario moves, then the planned and the unused line', () => {
  assert.deepEqual(legendOf(S('a8')), [{id:'data', text:'데이터', kind:'bead'}, {id:'copy', text:'사본', kind:'bead'},
    {id:'planned', text:'계획 경로', kind:'line'}, {id:'unused', text:'사용 중지', kind:'line'}]);
  assert.deepEqual(legendOf(S('n1')), [{id:'data', text:'데이터', kind:'bead'}, {id:'raw', text:'원시 영상', kind:'bead'}, {id:'copy', text:'사본', kind:'bead'}]);
  const lines = Object.fromEntries(SCENARIOS.map(scenario => [scenario.id, texts(legendOf(scenario)).join(', ')]));
  assert.deepEqual(lines, {
    n1:'데이터, 원시 영상, 사본', n2:'데이터, 원시 영상, 긴급 경보', n3:'데이터, 사본', a1:'데이터, 계획 경로', a2:'데이터',
    a3:'사본, 사용 중지', a4:'데이터', a5:'데이터', a6:'사본', a7:'위조 데이터', a8:'데이터, 사본, 계획 경로, 사용 중지'});
  for (const scenario of SCENARIOS) for (const row of legendOf(scenario)) assert.equal(row.text, WORDS.legend[row.id]);
});

test('the scenarios stand in two counted groups and form one sequence', () => {
  const groups = scenarioGroups(SCENARIOS);
  assert.deepEqual(groups.map(group => [group.kind, group.head, group.tone]), [['normal', '정상 3종', 'ok'], ['abnormal', '비정상 8종', 'caution']]);
  assert.deepEqual(groups.map(group => group.items.map(item => item.id)), [['n1', 'n2', 'n3'], ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']]);
  assert.deepEqual(groups[0].items[0], {id:'n1', no:'정상 1', name:'기본 흐름', card:'촬영에서 지상 수신까지', sourceShort:'OS-00'});
  assert.deepEqual(groups[1].items[7], {id:'a8', no:'비정상 8', name:'복합 장애', card:'장애가 겹쳐도 순서대로 복구', sourceShort:'What-if 복합'});
  assert.deepEqual(Object.keys(groups[0]), ['kind', 'head', 'tone', 'items']);
  for (const group of groups) assert.ok(scenarioTexts().includes(group.head), `${group.head} is a text of the data, so it has its English`);
  // The count is taken from the list given.
  assert.deepEqual(scenarioGroups(SCENARIOS.slice(2, 5)).map(group => [group.head, group.items.length]), [['정상 1종', 1], ['비정상 2종', 2]]);

  assert.equal(neighbour(SCENARIOS, 'n1', -1), null);
  assert.equal(neighbour(SCENARIOS, 'n1', 1), 'n2');
  assert.equal(neighbour(SCENARIOS, 'n3', 1), 'a1', '확인 of 정상 3 leads to 비정상 1');
  assert.equal(neighbour(SCENARIOS, 'a1', -1), 'n3');
  assert.equal(neighbour(SCENARIOS, 'a8', -1), 'a7');
  assert.equal(neighbour(SCENARIOS, 'a8', 1), null);
  assert.equal(neighbour(SCENARIOS, 'zz', 1), null);
  assert.equal(neighbour(SCENARIOS, undefined, -1), null);
  const forward = [];
  for (let id = 'n1'; id; id = neighbour(SCENARIOS, id, 1)) forward.push(id);
  assert.deepEqual(forward, SCENARIOS.map(scenario => scenario.id));
});

test('every word the model hands to the page is a text of the data module', () => {
  const words = new Set(scenarioTexts());
  for (const scenario of SCENARIOS) {
    for (const row of stepRows(scenario)) {
      if (!/^[0-9]+$/.test(row.mark)) assert.ok(words.has(row.mark), row.mark);
      for (const text of [row.title, row.lane]) if (text) assert.ok(words.has(text), text);
    }
    for (const row of legendOf(scenario)) assert.ok(words.has(row.text), row.text);
    for (let build = 0; build < buildCount(scenario); build++) {
      assert.ok(words.has(captionOf(scenario, build).text));
      assert.match(captionOf(scenario, build).count, /^(|[0-9]+ \/ [0-9]+)$/);
      for (const id of SATELLITES) {
        const card = nodeCard(scenario, build, id);
        for (const text of [card.name, card.role, ...card.software.map(row => row.name), ...card.software.map(row => row.note), card.label?.text])
          if (text) assert.ok(words.has(text), text);
      }
    }
  }
  for (const group of scenarioGroups(SCENARIOS)) {
    assert.ok(words.has(group.head));
    for (const item of group.items) for (const text of [item.no, item.name, item.card, item.sourceShort]) assert.ok(words.has(text), text);
  }
  for (const plane of PLANES) assert.ok(words.has(plane.name));
});

test('the module is pure in its source too: one module read, no page object, no request, no timer, no word of its own', () => {
  for (const word of ['document', 'window', 'fetch(', 'setTimeout']) assert.ok(!source.includes(word), word);
  assert.doesNotMatch(source, /\brequire\s*\(|\bglobalThis\b|localStorage|sessionStorage|setInterval|requestAnimationFrame/);
  assert.doesNotMatch(source, /Math\.random|\bDate\b|\bperformance\b|\bconsole\b/, 'nothing but its arguments decides a result');
  assert.equal(source.match(/\bimport\b/g).length, 1, 'one module read');
  assert.match(source, /^import \{[^}]+\}\s+from '\.\/odt_scenario_data\.js';$/m);
  assert.doesNotMatch(source, /[ㄱ-ㆎ가-힣]/, 'every Korean word comes from the data module');
  assert.ok(!source.includes(MIDDLE_DOT), 'no middle dot');
  assert.ok(!source.includes('\r'), 'LF line endings');
  assert.notEqual(source.charCodeAt(0), 0xfeff, 'no byte order mark');
});
