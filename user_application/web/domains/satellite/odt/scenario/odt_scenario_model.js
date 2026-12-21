// Operating scenario viewer, the model: story time, the state of a build, and the display list.
// Pure functions of (scenario, story time). Nothing is kept between calls, no argument is changed, and
// the data module is the only other module read. Every word a result carries comes from that module.
//
// Story time is seconds from the start of a scenario. A scenario of n steps has n + 2 builds of 8 s:
// build 0 is the situation, build k is step k, build n + 1 is the checks. Inside a build the order is
// camera, event, beads, hold (TIMING). Orbit time runs beside the story at the rate of the pass.
//
// stateAt is the concept page's snState carried over: chips, links, faults and warnings are held from
// build to build (a carrying or a planned link only for its own step), everything else belongs to one
// build. The checks build is new here: what is held stays, carrying and planned links go back to normal.
//
// sceneAt turns one moment into the display list the stage and the overlay draw: ids, words and numbers
// from 0 to 1, never a coordinate.
import {PASS, SATELLITES, ROLES, NAMES, PLANES, PLACES, LINKS, BEAMS, TOKEN_KINDS, SOFTWARE, WORDS, scenarioTexts}
  from './odt_scenario_data.js';

export const TIMING = Object.freeze({
  build_s:8, rest_eps_s:0.001, clock_step_max_s:0.1, story_report_s:0.1, back_s:1.0,
  event_s:0.6,                       // the build's change of state shows (build 0: at once)
  card_s:1.2, card_edge_s:0.3,       // the story card rises: a step, the checks (the situation's stands at once)
  beam_s:0.5,
  token_start_s:1.4, token_hop_s:1.6, token_relay_s:0.25, token_rest_s:0.6, token_fade_s:0.3,
  flow_s:2.4, flow_beads:3,
  plan_leg_s:0.6, cut_s:0.4, cut_gap:0.18,
  fail_try_s:0.5, fail_reach:0.6, fail_stub:0.35,
  wave_s:0.8, wave_count:2, call_start_s:0.2, call_gap_s:0.12, call_s:0.9,
  pulse_s:0.5});

const ROGUE = 'X';                                   // the unidentified node of the security scenario
const NODE_ORDER = [...SATELLITES, ROGUE];           // the order of a display list: A, B, C, D, X
const PLACE_ORDER = ['G', 'G2', 'T'];
const LINK_IDS = Object.keys(LINKS);
const PLANE_OF = Object.fromEntries(PLANES.flatMap(plane => plane.satellites.map(id => [id, plane.id])));
const WATCHER = SOFTWARE[5];                         // the anomaly detection SW: on watch whenever it is not acting
const GROUP_TONE = {normal:'ok', abnormal:'caution'};
const NONE = Object.freeze([]);
// The counter word of a counted head ("<kind> <count><word>") is the data module's own: its text list
// ends with the total written the same way.
const COUNT_WORD = (() => { const texts = scenarioTexts(); return texts[texts.length - 1].replace(/^[0-9]+/, ''); })();
// A mark of the time grid counts as reached a nanosecond early, so a story time such as 8 + 2.6, which
// a float holds a hair below, stands on the far side of the 2.6 s mark, as it is meant.
const EDGE_S = 1e-9;

const reached = (time, mark) => time >= mark - EDGE_S;
const clamp = value => value > 0 ? (value < 1 ? value : 1) : 0;
// 0 to 1 over `length` seconds from `start`, whole at the mark where it ends.
const ramp = (time, start, length) => reached(time, start + length) ? 1 : clamp((time - start) / length);
const frac = value => value - Math.floor(value);
const smooth = k => k * k * (3 - 2 * k);
const tri = value => 1 - Math.abs(frac(value / 2) * 2 - 1);      // 0, 1, 0, 1, 0 at 0, 1, 2, 3, 4
// A build number as a whole build of the scenario: one outside it is read as the nearest.
const wholeBuild = (scenario, build) => Math.max(0, Math.min(scenario.steps.length + 1, Math.floor(build) || 0));

// ---------------------------------------------------------------------------------------------- time

export function buildCount(scenario) {
  return scenario.steps.length + 2;
}

export function storyLength(scenario) {
  return buildCount(scenario) * TIMING.build_s;
}

// The last moment of a scenario: the last frame of its checks build.
export function lastStory(scenario) {
  return storyLength(scenario) - TIMING.rest_eps_s;
}

export function clampStory(scenario, story) {
  const value = Number(story);
  return value > 0 ? Math.min(value, lastStory(scenario)) : 0;
}

export function buildAt(scenario, story) {
  const build = Math.floor(story / TIMING.build_s);
  return build > 0 ? Math.min(buildCount(scenario) - 1, build) : 0;
}

export function insideBuild(scenario, story) {
  return story - buildAt(scenario, story) * TIMING.build_s;
}

export function buildStart(build) {
  return build * TIMING.build_s;
}

// The last frame of a build: everything of the build is in place and nothing of the next has begun.
export function buildRest(build) {
  return (build + 1) * TIMING.build_s - TIMING.rest_eps_s;
}

export function buildKind(scenario, build) {
  if (!(build > 0)) return 'situation';
  return build > scenario.steps.length ? 'checks' : 'step';
}

export function atEnd(scenario, story) {
  return story >= lastStory(scenario);
}

// Seconds after the epoch of the pass.
export function orbitSeconds(scenario, story) {
  return scenario.start_s + PASS.orbit_rate * story;
}

// One tick of the story clock. `play` runs to the end of the scenario and stops there with ended true;
// `step` runs to the last frame of the build the story is in; `pause` (and any other word) stands.
// The caller bounds elapsed_s (TIMING.clock_step_max_s).
export function advance(scenario, story, elapsed_s, mode) {
  if (mode !== 'play' && mode !== 'step') return {story, mode:'pause', ended:false};
  const next = story + (elapsed_s > 0 ? elapsed_s : 0);
  if (mode === 'play') {
    const end = lastStory(scenario);
    return next >= end ? {story:end, mode:'pause', ended:true} : {story:next, mode:'play', ended:false};
  }
  const rest = buildRest(buildAt(scenario, story));
  return next >= rest ? {story:rest, mode:'pause', ended:false} : {story:next, mode:'step', ended:false};
}

// --------------------------------------------------------------------------------- state of a build

const HELD = ['chips', 'links', 'faults', 'warnings'];
const KEPT_LINK = {cut:1, unused:1, hidden:1};

// What stands in a build. Order is clean, then merge: a carrying or a planned link lasts one step, a cut,
// an unused or a hidden one stays. The opening state of the situation shows in build 0 only.
export function stateAt(scenario, build) {
  const n = scenario.steps.length, last = n + 1;
  build = wholeBuild(scenario, build);
  const held = {chips:{}, links:{}, faults:{}, warnings:{}};
  const merge = patch => { if (patch) for (const key of HELD) if (patch[key]) Object.assign(held[key], patch[key]); };
  const clean = () => { for (const id of Object.keys(held.links)) if (!KEPT_LINK[held.links[id]]) delete held.links[id]; };
  merge(scenario.base);
  for (let i = 0; i < Math.min(build, n); i++) { clean(); merge(scenario.steps[i].state); }
  if (build === 0) merge(scenario.situation.state);
  if (build === last) clean();
  for (const key of ['faults', 'warnings']) for (const id of Object.keys(held[key])) if (!held[key][id]) delete held[key][id];
  const now = build === 0 ? (scenario.situation.state ?? {}) : build === last ? {focus: scenario.steps[n - 1].state.focus} : scenario.steps[build - 1].state;
  return {build, kind: buildKind(scenario, build), focus: now.focus ?? null, ...held,
    tokens: now.tokens ?? [], beams: now.beams ?? [], notes: now.notes ?? [], notice: now.notice ?? null};
}

// The state of a link in a state of stateAt. A link with an end the scenario does not have is hidden,
// and so is the rogue node's link while no build names it; any other link without an entry is normal.
export function linkState(scenario, state, id) {
  if (!Object.hasOwn(LINKS, id)) return 'hidden';
  const ends = LINKS[id];
  if (!scenario.nodes.includes(ends[0]) || !scenario.nodes.includes(ends[1])) return 'hidden';
  return state.links[id] ?? (ends.includes(ROGUE) ? 'hidden' : 'normal');
}

// ------------------------------------------------------------------------------------ pure helpers

// The satellite a build is about; in a situation without a focus, the one that acts first.
export function actingOf(scenario, build) {
  const state = stateAt(scenario, build);
  return state.focus ?? (state.build === 0 ? scenario.steps[0].state.focus ?? null : null);
}

// The story card of a build: where it stands and what it says.
export function cardOf(scenario, build) {
  const state = stateAt(scenario, build);
  if (state.kind === 'situation') {
    return {anchor: actingOf(scenario, 0), kind:'situation', number:null, head: WORDS.situation, body: scenario.situation.text, rows:[]};
  }
  if (state.kind === 'checks') return {anchor: state.focus, kind:'checks', number:null, head: WORDS.checks, body:'', rows:[...scenario.checks]};
  const step = scenario.steps[state.build - 1];
  return {anchor: state.focus, kind:'step', number: state.build, head: step.title, body: step.detail, rows:[]};
}

// The caption of the player: the words of the build and, in a step, its place among the steps.
export function captionOf(scenario, build) {
  const n = scenario.steps.length, whole = wholeBuild(scenario, build);
  if (whole === 0) return {text: scenario.situation.caption, count:''};
  if (whole > n) return {text: WORDS.checks, count:''};
  return {text: scenario.steps[whole - 1].caption, count:`${whole} / ${n}`};
}

// One row a build, for the list under the chosen scenario and for the marks of the player.
export function stepRows(scenario) {
  const laneTitle = id => scenario.lanes.find(lane => lane.id === id)?.title ?? '';
  return [{build:0, mark: WORDS.situation, title:'', lane:''},
    ...scenario.steps.map((step, index) => ({build: index + 1, mark: String(index + 1), title: step.title, lane: laneTitle(step.lane)})),
    {build: scenario.steps.length + 1, mark: WORDS.checks, title:'', lane:''}];
}

// The scenarios in their two groups, each with its counted head.
export function scenarioGroups(scenarios) {
  return ['normal', 'abnormal'].map(kind => {
    const items = scenarios.filter(scenario => scenario.kind === kind)
      .map(({id, no, name, card, sourceShort}) => ({id, no, name, card, sourceShort}));
    return {kind, head:`${WORDS[kind]} ${items.length}${COUNT_WORD}`, tone: GROUP_TONE[kind], items};
  });
}

// The id of the scenario after (+1) or before (-1) the one given; null at either end and for an unknown id.
export function neighbour(scenarios, id, direction) {
  const index = scenarios.findIndex(scenario => scenario.id === id);
  if (index < 0) return null;
  return scenarios[index + (direction < 0 ? -1 : 1)]?.id ?? null;
}

function labelOf(state, id) {
  if (state.faults[id]) return {text: state.faults[id], tone:'fault'};
  if (state.warnings[id]) return {text: state.warnings[id], tone:'warning'};
  return null;
}

// The node card of a satellite in a build: its label (a fault before a warning), its chips, and the eight
// onboard SW. A row is lit only in a step, only on the satellite that step is about, and only when the
// step's own words name that SW. Null for the rogue node and for an unknown id.
export function nodeCard(scenario, build, id) {
  if (!SATELLITES.includes(id)) return null;
  const state = stateAt(scenario, build);
  const step = state.kind === 'step' ? scenario.steps[state.build - 1] : null;
  const acting = step !== null && step.state.focus === id;
  return {id, name: NAMES[id], role: ROLES[id], label: labelOf(state, id), chips: [...(state.chips[id] ?? NONE)],
    software: SOFTWARE.map(name => {
      const lit = acting && (step.detail.includes(name) || step.caption.includes(name));
      return {name, lit, note: !lit && name === WATCHER ? WORDS.watching : ''};
    })};
}

// What the legend explains: the bead kinds the scenario moves, then the two line looks without a word on the globe.
export function legendOf(scenario) {
  const kinds = new Set(), states = new Set();
  for (const patch of [scenario.base, scenario.situation.state, ...scenario.steps.map(step => step.state)]) {
    if (!patch) continue;
    for (const token of patch.tokens ?? NONE) kinds.add(token.kind);
    for (const state of Object.values(patch.links ?? {})) states.add(state);
  }
  return [...TOKEN_KINDS.filter(kind => kinds.has(kind)).map(kind => ({id: kind, text: WORDS.legend[kind], kind:'bead'})),
    ...['planned', 'unused'].filter(state => states.has(state)).map(state => ({id: state, text: WORDS.legend[state], kind:'line'}))];
}

// Hop h of a bead (from 0) starts here, seconds into the build; between two hops it stands at the relay.
const hopStart = hop => TIMING.token_start_s + hop * (TIMING.token_hop_s + TIMING.token_relay_s);
// The end of the last of `hops` hops.
const hopsEnd = hops => TIMING.token_start_s + hops * TIMING.token_hop_s + (hops - 1) * TIMING.token_relay_s;

// Seconds into the build at which the bead of a token reaches the end of its path.
export function arrivalOf(token) {
  return hopsEnd(token.path.length - 1);
}

// Where the bead of a token is `inside` seconds into its build, as the hop it is on: one pass, a short
// stand at each relay, a rest at the end, then it fades. With reduced motion: one still bead at the end.
export function tokenAt(token, inside, reduced = false, shown_s = TIMING.event_s) {
  const path = token.path, hops = path.length - 1;
  if (hops < 1) return null;
  if (reduced) return reached(inside, shown_s) ? {from: path[hops - 1], to: path[hops], along:1, alpha:1} : null;
  if (!reached(inside, TIMING.token_start_s)) return null;
  const arrive = hopsEnd(hops);
  if (!reached(inside, arrive)) {
    let hop = hops - 1;
    while (hop > 0 && !reached(inside, hopStart(hop))) hop -= 1;
    return {from: path[hop], to: path[hop + 1], along: smooth(clamp((inside - hopStart(hop)) / TIMING.token_hop_s)), alpha:1};
  }
  if (reached(inside, arrive + TIMING.token_rest_s + TIMING.token_fade_s)) return null;
  const fade = clamp((inside - arrive - TIMING.token_rest_s) / TIMING.token_fade_s);
  return {from: path[hops - 1], to: path[hops], along:1, alpha: 1 - fade};
}

// When the first bead of a build ends its path at `id`; undefined when none does.
function arrivalAt(tokens, id) {
  let first;
  for (const token of tokens) {
    if (token.path[token.path.length - 1] !== id) continue;
    const time = arrivalOf(token);
    if (first === undefined || time < first) first = time;
  }
  return first;
}

// When the last bead of a build reaches the end of its path; undefined in a build without beads.
function lastArrival(tokens) {
  let last;
  for (const token of tokens) {
    const time = arrivalOf(token);
    if (last === undefined || time > last) last = time;
  }
  return last;
}

const holds = (chips, text) => chips.some(chip => chip.text === text);

// When the chips of a node change inside a build: `come` for the chips the build brings, `gone` for the
// chips it takes away. A node a bead ends at changes with the first arrival there, a node a bead starts at
// when the bead leaves. A node no bead starts or ends at changes once the last bead of the build is in
// (a2, step 5: D clears its held copy once the second ground station has the data), and with the event
// in a build without beads.
function chipTimes(now, id) {
  const arrive = arrivalAt(now.tokens, id);
  const leave = now.tokens.some(token => token.path[0] === id) ? TIMING.token_start_s : undefined;
  const last = lastArrival(now.tokens) ?? TIMING.event_s;
  return {come: arrive ?? leave ?? last, gone: leave ?? arrive ?? last};
}

// The chips of a node as shown at one moment: `now` is the state of the build, `before` of the build before.
function chipsShown(now, before, inside, id) {
  const chips = now.chips[id] ?? NONE, old = before.chips[id] ?? NONE;
  const times = chipTimes(now, id);
  const come = reached(inside, times.come), gone = reached(inside, times.gone);
  const shown = [];
  if (!gone) for (const chip of old) if (!holds(chips, chip.text)) shown.push(chip);
  for (const chip of chips) if (come || holds(old, chip.text)) shown.push(chip);
  return shown;
}

// The label of a node as shown at one moment. It changes with the event, but never stands beside a chip of
// the other state: where the build takes a chip of the node away, the label changes when that chip goes
// (a6, step 3: the hash fault clears when the new copy replaces the unusable one). A label beside chips
// that only come still changes with the event (a8, step 5: C recovers, then the copy comes in).
function labelShown(now, before, inside, event, id) {
  const chips = now.chips[id] ?? NONE, old = before.chips[id] ?? NONE;
  const taken = old.some(chip => !holds(chips, chip.text));
  return labelOf(reached(inside, taken ? Math.max(event, chipTimes(now, id).gone) : event) ? now : before, id);
}

// The chips of a node `inside` seconds into a build. A chip the data brings appears when its bead arrives,
// a chip the data takes away goes when its bead leaves, a chip of a node off the ends of the beads changes
// when the last bead is in, and in a build without beads with the event.
export function chipsAt(scenario, build, inside, id) {
  const now = stateAt(scenario, build);
  return chipsShown(now, now.build > 0 ? stateAt(scenario, now.build - 1) : now, inside, id);
}

// -------------------------------------------------------------------------------- the display list

// The pills at a node or a place: the notes of the build anchored there, each from the arrival of the
// bead that ends there (without one, from the event), and last the label of an A2A call it sends.
function notesShown(state, inside, event, settled, id) {
  const notes = [];
  if (reached(inside, arrivalAt(state.tokens, id) ?? event)) {
    for (const note of state.notes) if (note.at === id) notes.push({text: note.text, tone: note.tone});
  }
  if (settled && state.notice && state.notice.from === id) notes.push({text: state.notice.text, tone:'ask'});
  return notes;
}

// The arrival ring at a node or a place: 0 to 1 over TIMING.pulse_s after the latest bead reached it
// (a data bead at the end of each of its hops, an A2A bead at its target), else null.
function pulseAt(state, inside, event, id) {
  let latest = -1;
  for (const token of state.tokens) {
    for (let hop = 0; hop + 1 < token.path.length; hop++) {
      if (token.path[hop + 1] !== id) continue;
      const time = hopsEnd(hop + 1);
      if (time > latest && reached(inside, time)) latest = time;
    }
  }
  if (state.notice) {
    const targets = state.notice.to;
    for (let j = 0; j < targets.length; j++) {
      if (targets[j] !== id) continue;
      const time = event + TIMING.call_start_s + j * TIMING.call_gap_s + TIMING.call_s;
      if (time > latest && reached(inside, time)) latest = time;
    }
  }
  if (latest < 0) return null;
  const pulse = (inside - latest) / TIMING.pulse_s;
  return pulse < 1 ? Math.max(0, pulse) : null;
}

// Where the camera looks in a build: wide for the situation and the checks, near for a step, leaning to
// the two ends of its first beam or else to the satellite it is about.
function shotOf(state) {
  if (state.kind !== 'step') return {kind:'wide', subject:[]};
  const beam = BEAMS[state.beams[0]];
  return {kind:'near', subject: beam ? [beam.from, beam.to] : state.focus ? [state.focus] : []};
}

// Everything drawn at one moment of a scenario. `reduced` (reduced motion) gives still marks: beads at
// their ends, no rings, the card at once.
export function sceneAt(scenario, story, {reduced = false} = {}) {
  const moment = clampStory(scenario, story);
  const build = buildAt(scenario, moment), inside = moment - buildStart(build);
  const state = stateAt(scenario, build), before = build > 0 ? stateAt(scenario, build - 1) : state;
  const kind = state.kind;
  const event = build === 0 ? 0 : TIMING.event_s;          // when this build's change of state shows
  const settled = reached(inside, event);
  const since = Math.max(0, inside - event);              // time since the event
  const focus = settled ? state.focus : null;
  const tags = [];

  const nodes = NODE_ORDER.filter(id => scenario.nodes.includes(id)).map(id => ({
    id, kind: id === ROGUE ? 'rogue' : 'satellite', name: NAMES[id], role: ROLES[id] ?? '', plane: PLANE_OF[id] ?? null,
    focus: focus === id, label: labelShown(state, before, inside, event, id), chips: chipsShown(state, before, inside, id),
    notes: notesShown(state, inside, event, settled, id), pulse: reduced ? null : pulseAt(state, inside, event, id)}));

  const places = PLACE_ORDER.filter(id => scenario.places.includes(id)).map(id => ({
    id, kind: PLACES[id].kind, name: scenario.names[id] ?? NAMES[id],
    active: settled && state.beams.some(beam => BEAMS[beam] && (BEAMS[beam].from === id || BEAMS[beam].to === id)),
    notes: notesShown(state, inside, event, settled, id), pulse: reduced ? null : pulseAt(state, inside, event, id)}));

  // Links. A planned leg of this step draws on after the leg before it, in the order the step writes them.
  const links = [], flow = [];
  const written = kind === 'step' ? scenario.steps[build - 1].state.links ?? {} : {};
  const legs = Object.keys(written).filter(id => written[id] === 'planned');
  for (const id of LINK_IDS) {
    const now = linkState(scenario, state, id), old = linkState(scenario, before, id);
    const shown = settled ? now : old;
    if (shown === 'hidden') continue;
    const fresh = settled && build > 0 && now !== old;
    const reverse = shown === 'reverse', linkKind = reverse ? 'route' : shown;
    const from = LINKS[id][reverse ? 1 : 0], to = LINKS[id][reverse ? 0 : 1];
    const tone = LINKS[id].includes(ROGUE) ? 'forged' : 'data';
    let gap = 0, grow = 1;
    if (linkKind === 'cut') {
      const open = fresh ? ramp(inside, event, TIMING.cut_s) : 1;      // a cut of an earlier build stands open
      gap = TIMING.cut_gap * open;
      if (open === 1) tags.push({from, to, along:0.5, text: LINKS[id].includes(ROGUE) ? WORDS.blocked : WORDS.cut, tone:'bad'});
    } else if (linkKind === 'planned' && fresh) {
      grow = ramp(inside, event + Math.max(0, legs.indexOf(id)) * TIMING.plan_leg_s, TIMING.plan_leg_s);
    }
    links.push({id, from, to, state: linkKind, tone, gap, grow});
    if (linkKind !== 'route') continue;
    for (let i = 0; i < TIMING.flow_beads; i++) {
      flow.push({from, to, tone,
        along: reduced ? (i + 0.5) / TIMING.flow_beads : frac(moment / TIMING.flow_s + i / TIMING.flow_beads)});
    }
  }

  // Beams, from the event on. The failed contact reaches out twice and stays a stub.
  const beams = [];
  if (settled) {
    for (const id of state.beams) {
      const beam = BEAMS[id];
      if (!beam) continue;
      let grow = reduced ? 1 : ramp(inside, event, TIMING.beam_s);
      if (id === 'downlink_failed') {
        const given = reduced || reached(inside, event + 4 * TIMING.fail_try_s);
        grow = given ? TIMING.fail_stub : TIMING.fail_reach * tri(since / TIMING.fail_try_s);
        if (given) tags.push({from: beam.from, to: beam.to, along: TIMING.fail_stub, text: WORDS.failed, tone:'bad'});
      }
      beams.push({id, from: beam.from, to: beam.to, look: beam.look, tone: beam.tone, grow});
    }
    for (const note of state.notes) {
      if (Object.hasOwn(LINKS, note.at)) tags.push({from: LINKS[note.at][0], to: LINKS[note.at][1], along:0.5, text: note.text, tone: note.tone});
    }
  }

  const tokens = [];
  for (const token of state.tokens) {
    const bead = tokenAt(token, inside, reduced, build === 0 ? 0 : TIMING.event_s);
    if (bead) tokens.push({from: bead.from, to: bead.to, along: bead.along, kind: token.kind, alpha: bead.alpha});
  }

  // The A2A call: one bead a receiver, a breath apart, and two rings spreading from the sender.
  let call = null;
  if (settled && state.notice) {
    const beads = [];
    let wave = null;
    if (!reduced) {
      state.notice.to.forEach((to, j) => {
        const along = ramp(inside, event + TIMING.call_start_s + j * TIMING.call_gap_s, TIMING.call_s);
        if (along > 0 && along < 1) beads.push({to, along});
      });
      if (!reached(inside, event + TIMING.wave_count * TIMING.wave_s)) wave = frac(since / TIMING.wave_s);
    }
    call = {from: state.notice.from, to: [...state.notice.to], arcs:true, beads, wave};
  }

  // The story card: card_s into a step, card_edge_s into the checks, and the situation's from the first frame,
  // so a scenario opened on its situation and paused reads it. With reduced motion at once.
  const rise = kind === 'step' ? TIMING.card_s : kind === 'checks' ? TIMING.card_edge_s : 0;
  const card = reduced || reached(inside, rise) ? cardOf(scenario, build) : null;

  // One string that changes exactly when a word or a data attribute of the overlay does.
  const marks = [scenario.id, build, focus ?? '', card ? 'card' : '', call ? call.from : ''];
  for (const node of nodes) {
    marks.push(`@${node.id}`, node.label ? `l=${node.label.tone}=${node.label.text}` : '');
    for (const chip of node.chips) marks.push(`c=${chip.text}`);
    for (const note of node.notes) marks.push(`n=${note.tone}=${note.text}`);
  }
  for (const place of places) {
    marks.push(`@${place.id}`, place.active ? 'active' : '');
    for (const note of place.notes) marks.push(`n=${note.tone}=${note.text}`);
  }
  for (const tag of tags) marks.push(`t=${tag.from}${tag.to}=${tag.tone}=${tag.text}`);

  return {build, inside, kind, caption: captionOf(scenario, build), focus, shot: shotOf(state),
    nodes, places, links, flow, beams, tokens, call, tags, card, signature: marks.join('\n')};
}
