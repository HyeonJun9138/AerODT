// 운용 시나리오: the eleven operating scenarios of the concept document, played build by build on the real globe
// (Satellite, page key odt_scenario). The page is the frame round the stage: the list of scenarios on the left, the
// node card of a satellite on the right, the player at the foot, the globe's own tools at its top left. The stage
// (odt_scenario_stage.js) draws the globe and everything anchored on it; it arrives through loadParts and talks back
// through five callbacks. Every word this page shows comes from odt_scenario_data.js; the page writes none of its own.
//
// The skeleton is the one of the SDC operations console (sdc_operations_studio.js): the sheet loaded first, the page
// built once, the scene opened only while the page is in sight and given back when it is left, with a generation
// that drops whatever comes back late. Without the globe engine the page keeps a story of its own: the steps, the
// player and the node card still move, build by build.
import {SATELLITES, SCENARIOS, SOFTWARE, TONES, WORDS, scenarioById, scenarioTexts} from './odt_scenario_data.js';
import {TIMING, actingOf, atEnd, buildAt, buildCount, captionOf, cardOf, insideBuild, legendOf, neighbour, nodeCard, scenarioGroups,
  stepRows} from './odt_scenario_model.js';
import {recenterButton, spaceSceneTools} from '../../../../operations/ui/space_view.js';
import {ScenePanels} from '../../../../../../platform/web/shell/scene_panels.js';
import {showCredits, hideCredits} from '../../../../../../platform/web/shell/scene_credits.js';
import {iconNode} from '../../../../../../platform/web/shell/icons.js';
import {soundCue} from '../../../../../../platform/web/shell/sound/cue.js';
import {updateReadout} from '../../../../../../platform/web/dom_builder.js';

const STYLES = Object.freeze({page: new URL('./odt_scenario_studio.css', import.meta.url).href,
  overlay: new URL('./odt_scenario_overlay.css', import.meta.url).href});
const PAGE = 'odt_scenario';
// Named for a screen reader only; the legend's own entries say what they are.
const LEGEND_LABEL = '범례';
const GROUPS = scenarioGroups(SCENARIOS);
const TONE_OF = Object.freeze(Object.fromEntries(GROUPS.map(group => [group.kind, group.tone])));
// The meta of the list: the total, written by the data module the way its counted heads are (11종).
const TEXTS = scenarioTexts();
const ALL_COUNT = TEXTS.find(text => text.startsWith(String(SCENARIOS.length)) && !/\s/.test(text)) ?? TEXTS[TEXTS.length - 1] ?? '';
// What covers the stage: the row of the globe's tools along its top, and a margin round every open panel.
const TOOLS_TOP = 52, GAP = 12;
// Under this much free stage the story card leaves the globe and is told in the player (spec 11.3).
const NARROW = Object.freeze({width:500, height:360});   // the story card stands on the globe on a laptop with both panels open
// The side panels open by themselves on a window this wide (ScenePanels then keeps the person's own choice).
const WIDE = 960, WIDER = 1440;
const clamp01 = value => value > 0 ? (value < 1 ? value : 1) : 0;

function styleLink(document, which) {
  const head = document?.head;
  if (!head) return Promise.resolve();
  const present = head.querySelector?.(`link[data-odt-scenario-style=${which}]`);
  if (present) return present.ready ?? Promise.resolve();
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = STYLES[which]; link.setAttribute('data-odt-scenario-style', which);
  link.ready = new Promise(resolve => { link.onload = link.onerror = () => resolve(); });
  head.append(link);
  return link.ready;
}

// The page's sheet and the overlay's, each added once; resolved when both are in (or failed: the page still works).
export function loadStyle(document) {
  return Promise.all([styleLink(document, 'page'), styleLink(document, 'overlay')]).then(() => undefined);
}

// The stage and what it may use. The model loader and the handheld test are not needed: without them the stage
// draws points only, on a desk and a phone alike.
export async function defaultParts() {
  const {OdtScenarioStage, MODEL_URI} = await import('./odt_scenario_stage.js');
  const [assets, memory] = await Promise.all([
    import('/visualization/visual_asset_loader.js').catch(() => null),
    import('/visualization/memory_class.js').catch(() => null)]);
  return {OdtScenarioStage, MODEL_URI,
    loadVisualModel: typeof assets?.loadVisualModel === 'function' ? assets.loadVisualModel : null,
    handheld: typeof memory?.handheld === 'function' ? view => memory.handheld(view) : () => false};
}

export class OdtScenarioStudio {
  constructor({document = globalThis.document, window = document?.defaultView, host, style = loadStyle,
    loadScene = () => import('/visualization/orbit_scene.js'), loadParts = defaultParts,
    cesium = () => window?.Cesium, scenario = 'n1'} = {}) {
    Object.assign(this, {document, window, host, style, loadScene, loadParts, cesium});
    this.scenario = scenarioById(scenario) ? scenario : SCENARIOS[0].id;
    // `build` is the build on screen (0 상황, 1..n the steps, n + 1 확인); `clicked` a satellite pressed by hand,
    // shown on the node card until the build changes.
    this.build = 0; this.clicked = null;
    this.active = false; this.generation = 0; this.sceneOpening = null;
    this.scene = null; this.stage = null; this.status = ''; this.narrowBox = false; this.narrowShown = null;
    this.root = null; this.panels = null; this.docked = {}; this.frameNodes = [];
    this.live = {}; this.blocks = new Map();
    // What this page last wrote, kept here: text on screen is never read back (the English layer rewrites it).
    this.said = new WeakMap(); this.written = new WeakMap();
    this.reduced = () => Boolean(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  }
  get current() {return scenarioById(this.scenario) ?? SCENARIOS[0];}

  async start() {
    await this.style(this.document);
    this.make(); this.activate();
    return this;
  }
  // Called again on every change of theme: the colours follow, nothing else is done twice.
  activate() {
    this.paintTones();
    if (this.active || !this.root) return;
    this.active = true;
    // The globe's credits go to the frame's 출처 (shell/scene_credits.js), not onto the scene.
    showCredits(this.document, PAGE, {nodes:[this.creditBox], ion:true});
    this.root.focus?.({preventScroll:true});
    this.firstView = this.openScene();
  }
  // Off screen the page holds no stage and no scene: the graphics memory goes back. The build is kept, so coming
  // back shows the same scenario and build, paused. The stage goes before the scene (it needs the live widget).
  deactivate() {
    this.active = false; this.generation++; this.sceneOpening = null;
    this.build = this.stage?.build ?? this.build;
    hideCredits(this.document, PAGE);
    this.stage?.destroy(); this.stage = null;
    this.spaceTools?.detach(); this.scene?.close(); this.scene = null;
    this.setStatus('');
    this.paintScene();
  }
  destroy() {
    this.deactivate();
    this.spaceTools?.destroy(); this.spaceTools = null;
    this.sheetWatch?.disconnect(); this.sheetWatch = null;
    this.boxWatch?.disconnect(); this.boxWatch = null;
    this.panels?.destroy(); this.panels = null;
    for (const node of this.frameNodes) node.remove?.();
    this.frameNodes = [];
    this.root?.remove(); this.root = null;
  }

  // ---- the scene and the stage
  async openScene() {
    const generation = this.generation;
    if (!this.active || this.scene || this.sceneOpening === generation) return;
    const C = this.cesium?.();
    if (!C) {this.setStatus(WORDS.status.no_engine); this.paintScene(); return false;}
    this.sceneOpening = generation;
    this.setStatus(WORDS.status.loading);
    const frame = this.host.studioFrame;
    frame?.loadProgress?.(.28, frame.loadingWords?.engine);
    let scene = null, stage = null;
    try {
      const [{OrbitScene}, parts] = await Promise.all([this.loadScene(), this.loadParts()]);
      if (generation !== this.generation) return false;
      scene = this.scene = new OrbitScene(C, this.sceneBox, {creditContainer: this.creditBox, covered: frame?.coveredByHome,
        onPick: id => {if (this.scene === scene) this.pick(id);},
        onStatus: status => {if (this.scene === scene) this.setStatus(WORDS.status[status] ?? '');}});
      // The Earth and the sky as every satellite view draws them (space_view.js).
      this.spaceTools?.attach(scene);
      await scene.show();
      if (generation !== this.generation || this.scene !== scene) return false;
      // The scene could not be drawn and has said so (onStatus): the page goes on without a stage.
      if (!scene.widget) return false;
      const loadVisualModel = parts.loadVisualModel;
      const loadModel = typeof loadVisualModel === 'function' ? (id, matrix) => loadVisualModel(C, {uri: parts.MODEL_URI}, id, matrix) : null;
      stage = this.stage = new parts.OdtScenarioStage(C, scene.widget, {document: this.document, host: this.layer, loadModel,
        handheld: Boolean(parts.handheld?.(this.window)), reduced: this.reduced,
        onBuild: event => {if (this.stage === stage) this.showBuild(event);},
        onStory: story => {if (this.stage === stage) this.fill(story);},
        onState: event => {if (this.stage === stage) this.showPlaying(event);},
        onSelect: id => {if (this.stage === stage) this.pick(id);},
        onView: following => {if (this.stage === stage) this.showView(following);}});
      stage.open();
      this.layout();
      // It opens paused, where the person left it; it never starts playing by itself.
      stage.load(this.current, {build: this.build, rest: this.build > 0, playing: false});
      frame?.loadProgress?.(.74, frame.loadingWords?.space);
      return scene.waitForEarth?.();
    } catch {
      if (generation === this.generation) {
        if (stage) try {stage.destroy();} catch {/* a stage that broke while opening is let go as it is */}
        this.stage = null;
        this.spaceTools?.detach(); scene?.close?.(); this.scene = null;
        this.setStatus(WORDS.status.open_failed);
      }
      return false;
    } finally {
      if (this.sceneOpening === generation) this.sceneOpening = null;
      this.paintScene();
    }
  }
  // A satellite pressed on the globe (its plate or its body): its node card, a ring round it, until the next build.
  // Anything else lets the choice go.
  pick(id) {
    if (SATELLITES.includes(id)) {
      this.clicked = id; this.stage?.select(id);
      // Opened for the pick, not by the person's own button: not remembered, and the pick is the one sound.
      this.panels?.set('satellite', true, {save:false});
      soundCue('ui.pick', {}, this.document);
      this.paintNodeCard();
      return;
    }
    this.clicked = null; this.stage?.select(null);
    this.paintNodeCard();
  }

  // ---- what the person does
  // A scenario from its build 0, playing if it was playing; `rest` lands on the last frame of the build, paused.
  // One stepped build running out is not playing: the next scenario then opens paused.
  choose(id, {build = 0, rest = false} = {}) {
    const scenario = scenarioById(id);
    if (!scenario || !this.root) return false;
    const playing = this.stage?.mode === 'play';
    this.scenario = id; this.build = Math.max(0, Math.min(buildCount(scenario) - 1, Math.floor(build) || 0)); this.clicked = null;
    this.showScenario(); this.paintBuild();
    this.stage?.load(scenario, {build: this.build, rest, playing: playing && !rest});
    this.paintPlay();
    return true;
  }
  toggle() {
    if (!this.stage) return false;
    const playing = Boolean(this.stage.toggle());
    soundCue(playing ? 'ui.on' : 'ui.off', {}, this.document);
    this.paintPlay();
    return playing;
  }
  // The next build; past 확인 the next scenario from 상황. Answers whether anything moved.
  next() {
    if (this.stage) {
      if (this.stage.step(1) !== false) return true;
    } else if (this.build < buildCount(this.current) - 1) {
      this.local(this.build + 1); return true;
    }
    const id = neighbour(SCENARIOS, this.scenario, 1);
    return id ? this.choose(id, {build:0}) : false;
  }
  // The build before; before 상황 the scenario before, on its 확인, at rest.
  previous() {
    if (this.stage) {
      if (this.stage.step(-1) !== false) return true;
    } else if (this.build > 0) {
      this.local(this.build - 1); return true;
    }
    const id = neighbour(SCENARIOS, this.scenario, -1);
    return id ? this.choose(id, {build: buildCount(scenarioById(id)) - 1, rest:true}) : false;
  }
  seek(build) {
    if (this.stage) this.stage.seekBuild(build);
    else this.local(build);
  }
  follow() {this.stage?.follow(); this.paintView();}
  // The page's own story, while there is no stage.
  local(build) {
    this.build = Math.max(0, Math.min(buildCount(this.current) - 1, build));
    this.clicked = null;
    this.paintBuild();
  }
  shift(direction) {
    const id = neighbour(SCENARIOS, this.scenario, direction);
    if (!id) return false;
    this.choose(id);
    soundCue('ui.tab', {}, this.document);
    return true;
  }
  stepSound() {soundCue('ui.step', {index: this.stage?.build ?? this.build}, this.document);}
  // Space plays and pauses, the arrows step, the page keys change the scenario, Home goes back to 상황. Keys typed
  // into a field are the field's; Space and Enter on a button press that button; every key inside a sheet over the
  // page (시각화, role=dialog) is the sheet's, so the story behind an open sheet does not move.
  key(event) {
    if (!event || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target, tag = String(target?.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
    if (target?.closest?.('[role=dialog]')) return;
    const key = event.key;
    if ((key === ' ' || key === 'Spacebar' || key === 'Enter') && (tag === 'BUTTON' || tag === 'A')) return;
    if (key === ' ' || key === 'Spacebar') this.toggle();
    else if (key === 'ArrowRight') {if (this.next()) this.stepSound();}
    else if (key === 'ArrowLeft') {if (this.previous()) this.stepSound();}
    else if (key === 'PageDown') this.shift(1);
    else if (key === 'PageUp') this.shift(-1);
    else if (key === 'Home') {this.seek(0); this.stepSound();}
    else return;
    event.preventDefault?.();
  }

  // ---- what the stage tells
  showBuild({scenario, build} = {}) {
    const changed = Boolean(scenario?.id && scenario.id !== this.scenario && scenarioById(scenario.id));
    if (changed) this.scenario = scenario.id;
    const at = Number.isInteger(build) ? build : this.build;
    this.build = Math.max(0, Math.min(buildCount(this.current) - 1, at));
    if (changed) this.showScenario();
    if (this.clicked !== null) {this.clicked = null; this.stage?.select(null);}
    this.paintBuild();
  }
  showPlaying({ended = false} = {}) {
    this.paintPlay();
    if (ended) soundCue('ntf.end', {}, this.document);
  }
  showView(following) {this.attr(this.viewButton, 'aria-pressed', String(Boolean(following)));}

  // ---- building blocks
  h(tag, props = {}, ...children) {
    const node = this.document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'class') node.className = value;
      else if (name === 'text') node.textContent = value;
      else if (name.startsWith('on')) node[name] = value;
      else if (name in node && name !== 'list' && name !== 'form') node[name] = value;
      else node.setAttribute(name, value === true ? '' : String(value));
    }
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
  }
  // Each of these writes only what changed since this page last wrote it.
  say(node, text) {
    if (!node) return;
    const value = String(text ?? '');
    if (this.said.get(node) === value) return;
    this.said.set(node, value); updateReadout(node, value);
  }
  attr(node, name, value) {
    if (!node) return;
    let held = this.written.get(node);
    if (!held) this.written.set(node, held = {});
    const next = value === null || value === undefined || value === false ? null : value === true ? '' : String(value);
    if (Object.hasOwn(held, name) && held[name] === next) return;
    held[name] = next;
    if (next === null) node.removeAttribute?.(name); else node.setAttribute(name, next);
  }
  show(node, visible) {if (node && node.hidden !== !visible) node.hidden = !visible;}
  iconButton(icon, word, onclick, extra = '') {
    return this.h('button', {type:'button', class:`adt-btn adt-btn--s adt-icon-btn${extra}`, 'aria-label': word, title: word, onclick},
      iconNode(this.document, icon, {size:16}));
  }

  // ---- the page
  // The globe fills the page (DESIGN.md "바깥과 안"); the chosen scenario stands in the frame's bar beside the title,
  // the panels' buttons at its end. Without the frame (a test's bare host) there is no bar and the page still works.
  make() {
    const h = this.h.bind(this), frame = this.host.studioFrame ?? null, live = this.live;
    this.root = h('div', {class:'vs-root osc-root', role:'region', 'aria-label': WORDS.page, tabindex:'-1'});
    this.root.onkeydown = event => this.key(event);
    this.sceneBox = h('div', {class:'osc-scene', role:'group', 'aria-label': WORDS.page});
    // Keys work again after a press on the globe.
    this.sceneBox.onpointerdown = () => this.root?.focus?.({preventScroll:true});
    // The overlay's host: the same box as the canvas.
    this.layer = h('div', {class:'osc-layer'});
    // Cesium writes the globe's credits here; the box is shown in the frame's 출처, not in the page.
    this.creditBox = h('div', {class:'osc-credit'});
    this.body = h('div', {class:'osc-body'}, this.sceneBox, this.layer, this.makeStage());
    this.root.append(this.body);
    this.host.append(this.root);
    if (frame) {
      frame.scene();
      live.barChip = h('span', {class:'adt-chip'});
      live.barName = h('span', {class:'adt-bar-meta'});
      frame.views.append(live.barChip, live.barName);
      this.frameNodes = [live.barChip, live.barName];
    }
    const width = Number(this.window?.innerWidth) || 0;
    const P = this.panels = new ScenePanels({document: this.document, host: this.body, toggles: frame?.tools ?? null, page: PAGE,
      sceneTools: true, onChange: () => this.layout()});
    this.docked.scenario = P.add({id:'scenario', title: WORDS.list, icon:'list', dock:'left', open: width >= WIDE, flush:true, body: this.makeList()});
    P.setMeta('scenario', ALL_COUNT);
    this.docked.satellite = P.add({id:'satellite', title: WORDS.satellite, icon:'satellite', dock:'right', open: width >= WIDER, body: this.makeNodeCard()});
    this.docked.player = P.add({id:'player', title: WORDS.player, icon:'start', dock:'bottom', fixed:true, width:'880px', body: this.makePlayer()});
    this.watchSheet(); this.watchBox();
    this.paintTones();
    this.showScenario(); this.paintBuild(); this.paintScene();
  }
  // At the globe's top left, in one line as on every map: 시각화, the way back to the formation, the legend, the state.
  makeStage() {
    const h = this.h.bind(this), live = this.live;
    this.spaceTools = spaceSceneTools({document: this.document, scene: () => this.scene, clock: WORDS.sun});
    this.spaceTools.anchor.hidden = true;
    this.viewButton = recenterButton(this.document, {onclick: () => this.follow(), label: WORDS.follow});
    this.viewButton.hidden = true; this.attr(this.viewButton, 'aria-pressed', 'false');
    live.legend = h('ul', {class:'osc-legend', 'aria-label': LEGEND_LABEL, hidden:true});
    live.sceneState = h('span', {class:'osc-scene-state', role:'status'});
    return h('div', {class:'osc-stage'},
      h('div', {class:'osc-stage__tools'}, this.spaceTools.anchor, this.viewButton, live.legend, live.sceneState));
  }
  // 시나리오: the two groups with their counted heads, one row a scenario; the chosen one opens into its steps and facts.
  // The chosen row is lit (data-choice): pressed again it does nothing and keeps the person's place, as its silence says
  // (shell/sound/press_cues.js).
  makeList() {
    const h = this.h.bind(this), live = this.live;
    live.rows = new Map(); live.items = new Map();
    const list = h('div', {class:'osc-list'});
    for (const group of GROUPS) {
      list.append(h('h4', {class:'osc-group', text: group.head}));
      for (const item of group.items) {
        const row = h('button', {type:'button', class:'osc-row', 'data-scenario': item.id, 'data-choice':'', 'aria-pressed':'false',
          'data-sound':'ui.tab', onclick: () => {if (item.id !== this.scenario) this.choose(item.id);}},
          h('span', {class:'adt-chip', 'data-tone': group.tone, text: item.no}),
          h('span', {class:'osc-row__name', text: item.name}),
          h('span', {class:'osc-row__card', text: item.card}));
        const holder = h('div', {class:'osc-item', 'data-scenario': item.id}, row);
        live.rows.set(item.id, row); live.items.set(item.id, holder);
        list.append(holder);
      }
    }
    return list;
  }
  // The block under a chosen row, built the first time it is chosen and kept.
  openBlock(scenario) {
    let block = this.blocks.get(scenario.id);
    if (block) return block;
    const h = this.h.bind(this);
    const steps = stepRows(scenario).map(row => h('button', {type:'button', class:'osc-step', 'data-build': String(row.build), 'data-state':'todo',
      'data-sound':'ui.step', 'data-sound-step': String(row.build), onclick: () => this.seek(row.build)},
      h('span', {class:'osc-step__mark', text: row.mark}),
      row.title ? h('span', {class:'osc-step__title', text: row.title}) : null,
      row.lane ? h('span', {class:'osc-step__lane', text: row.lane}) : null));
    const node = h('div', {class:'osc-open'},
      h('p', {class:'osc-source', text: scenario.source}),
      h('ol', {class:'osc-steps'}, ...steps.map(step => h('li', {}, step))),
      h('dl', {class:'osc-facts'}, h('dt', {text: WORDS.software}), h('dd', {text: scenario.software}),
        h('dt', {text: WORDS.twin}), h('dd', {text: scenario.twin})),
      scenario.more ? h('p', {class:'osc-more', text: scenario.more}) : null);
    block = {node, steps, current: -1};
    this.blocks.set(scenario.id, block);
    this.live.items.get(scenario.id)?.append(node);
    return block;
  }
  // 위성: the satellite the build is about (or the one pressed), its label and chips, and the eight onboard SW.
  makeNodeCard() {
    const h = this.h.bind(this), live = this.live;
    live.nodeName = h('span', {class:'osc-nodecard__name'});
    live.nodeChips = h('span', {class:'osc-chips'});
    live.sw = SOFTWARE.map(name => {
      const note = h('span', {class:'osc-sw__note', hidden:true});
      return {name, note, li: h('li', {}, h('span', {class:'osc-sw__name', text: name}), note)};
    });
    live.nodeCard = h('div', {class:'osc-nodecard'},
      h('div', {class:'osc-nodecard__head'}, live.nodeName), live.nodeChips,
      h('h4', {text: WORDS.onboard}), h('ul', {class:'osc-sw'}, ...live.sw.map(row => row.li)));
    return live.nodeCard;
  }
  // The player: the caption is the panel's title, the count its meta; one row of controls and marks; the story
  // text under it, shown when the story card cannot stand on the globe.
  makePlayer() {
    const h = this.h.bind(this), live = this.live;
    live.previous = this.iconButton('back', WORDS.previous, () => this.previous());
    live.previous.setAttribute('data-sound', 'ui.step');
    live.play = this.iconButton('start', WORDS.play, () => this.toggle(), ' adt-btn--primary');
    live.play.setAttribute('data-sound', 'none'); live.play.setAttribute('data-icon', 'start'); live.playIcon = 'start';
    live.next = this.iconButton('forward', WORDS.next, () => this.next());
    live.next.setAttribute('data-sound', 'ui.step');
    live.marks = h('div', {class:'osc-marks', role:'group'});
    live.story = {head: h('strong'), body: h('span'), rows: h('ul', {hidden:true})};
    return h('div', {class:'osc-player'},
      h('div', {class:'osc-player__row', role:'group', 'aria-label': WORDS.player}, live.previous, live.play, live.next, live.marks),
      h('div', {class:'osc-player__story'}, live.story.head, live.story.body, live.story.rows));
  }
  // On a phone held upright every panel is one sheet along the foot (shell/scene_panels.js sheet()): the globe is
  // drawn in the room above it, the sheet's height measured as it changes (--osc-sheet, odt_scenario_studio.css).
  watchSheet() {
    const Observer = this.window?.ResizeObserver, sheet = this.panels?.root;
    if (!Observer || !sheet || !this.body?.style) return;
    this.sheetWatch = new Observer(() => {
      const height = `${this.panels?.sheet?.() ? Math.ceil(sheet.offsetHeight || 0) : 0}px`;
      if (this.body && this.body.style.getPropertyValue('--osc-sheet') !== height) this.body.style.setProperty('--osc-sheet', height);
    });
    this.sheetWatch.observe(sheet);
  }
  // The stage is framed into what the panels leave: told again when the scene box or the player changes size.
  watchBox() {
    const Observer = this.window?.ResizeObserver;
    if (!Observer || !this.sceneBox) return;
    this.boxWatch = new Observer(() => this.layout());
    this.boxWatch.observe(this.sceneBox);
    if (this.docked.player?.panel) this.boxWatch.observe(this.docked.player.panel);
  }

  // ---- layout
  insets(box) {
    const insets = {left:0, right:0, top: TOOLS_TOP, bottom:0};
    // In the sheet the scene box already ends above the panels.
    if (this.panels.sheet()) return insets;
    const rect = entry => entry?.open ? entry.panel?.getBoundingClientRect?.() ?? null : null;
    const left = rect(this.docked.scenario), right = rect(this.docked.satellite), player = rect(this.docked.player);
    if (left?.width) insets.left = Math.max(0, Math.round(left.right - box.left + GAP));
    if (right?.width) insets.right = Math.max(0, Math.round(box.right - right.left + GAP));
    if (player?.height) insets.bottom = Math.max(0, Math.round(box.bottom - player.top + GAP));
    return insets;
  }
  layout() {
    if (!this.root || !this.panels) return;
    const box = this.sceneBox?.getBoundingClientRect?.();
    if (!box) return;
    let insets = this.insets(box);
    const narrow = this.panels.phone() || box.width - insets.left - insets.right < NARROW.width
      || box.height - insets.top - insets.bottom < NARROW.height;
    this.narrowBox = narrow;
    // The story text comes into the player or leaves it: the player is measured again.
    if (this.setNarrow(narrow)) insets = this.insets(this.sceneBox.getBoundingClientRect?.() ?? box);
    this.stage?.setBox({width: box.width, height: box.height, insets, narrow});
  }
  // Without a stage the story is told in the player whatever the room.
  setNarrow(value) {
    if (!this.root) return false;
    const flag = Boolean(value) || !this.stage;
    if (this.narrowShown === flag) return false;
    this.narrowShown = flag;
    if (flag) this.root.setAttribute('data-narrow', ''); else this.root.removeAttribute('data-narrow');
    return true;
  }

  // ---- painting
  // The two colours without a token, by theme, and the canvas colours the legend repeats.
  paintTones() {
    if (!this.root) return;
    const theme = this.document?.documentElement?.dataset?.theme === 'light' ? 'light' : 'dark';
    const style = this.root.style;
    const put = (name, value) => {if (style.getPropertyValue?.(name) !== value) style.setProperty(name, value);};
    for (const [name, value] of Object.entries(TONES.dom[theme])) put(`--osc-${name}`, value);
    for (const [name, value] of Object.entries(TONES.canvas)) put(`--osc-c-${name}`, value);
  }
  setStatus(text) {
    this.status = text ?? '';
    this.say(this.live.sceneState, this.status);
  }
  // The chosen scenario: its row pressed and opened, the legend, the marks of the player, the frame's bar. The marks
  // are made anew and the other scenarios' steps are hidden: a focus on one of them would fall to the document and
  // the keys would stop, so it goes to the mark of the same build (or the page).
  showScenario() {
    if (!this.root) return;
    const scenario = this.current, live = this.live, h = this.h.bind(this);
    const active = this.document?.activeElement ?? null;
    const holds = node => Boolean(active && node && (node === active || node.contains?.(active)));
    const lost = holds(live.marks) || [...this.blocks].some(([id, block]) => id !== scenario.id && holds(block.node));
    this.attr(this.root, 'data-kind', scenario.kind);
    for (const [id, row] of live.rows ?? []) this.attr(row, 'aria-pressed', String(id === scenario.id));
    for (const [id, block] of this.blocks) this.show(block.node, id === scenario.id);
    this.show(this.openBlock(scenario).node, true);
    live.legend.replaceChildren(...legendOf(scenario).map(entry => h('li', {},
      h('span', {class:'osc-legend__mark', 'data-kind': entry.kind, 'data-id': entry.id, 'aria-hidden':'true'}),
      h('span', {text: entry.text}))));
    const rows = stepRows(scenario);
    live.fills = []; live.filled = null; live.fillValue = '';
    live.markNodes = rows.map(row => {
      const fill = h('span', {class:'osc-mark__fill', 'aria-hidden':'true'});
      live.fills.push(fill);
      return h('button', {type:'button', class:'osc-mark', 'data-build': String(row.build), 'data-state':'todo', 'data-sound':'ui.step',
        'data-sound-step': String(row.build), title: row.title || row.mark, onclick: () => this.seek(row.build)},
        fill, h('span', {class:'osc-mark__text', text: row.mark}));
    });
    live.marks.replaceChildren(...live.markNodes);
    if (lost) {
      const mark = live.markNodes[this.build];
      mark?.focus?.({preventScroll:true});
      if (this.document.activeElement !== mark) this.root.focus?.({preventScroll:true});
    }
    if (live.barChip) {
      this.say(live.barChip, scenario.no); this.attr(live.barChip, 'data-tone', TONE_OF[scenario.kind]);
      this.say(live.barName, scenario.name);
    }
  }
  // The build on screen: the caption and its count, the marks and the step rows, the story, the node card, the player.
  paintBuild() {
    if (!this.root) return;
    const scenario = this.current, live = this.live, build = this.build, last = buildCount(scenario) - 1;
    const caption = captionOf(scenario, build);
    if (live.caption !== caption.text) {live.caption = caption.text; this.panels?.setTitle('player', caption.text);}
    if (live.count !== caption.count) {live.count = caption.count; this.panels?.setMeta('player', caption.count);}
    const block = this.blocks.get(scenario.id);
    const stateOf = at => at < build ? 'done' : at === build ? 'current' : 'todo';
    for (const nodes of [live.markNodes ?? [], block?.steps ?? []]) {
      nodes.forEach((node, at) => {this.attr(node, 'data-state', stateOf(at)); this.attr(node, 'aria-current', at === build ? 'step' : null);});
    }
    // The note of a step key rises with the build it leads to (shell/sound/press_cues.js).
    this.attr(live.previous, 'data-sound-step', String(Math.max(0, build - 1)));
    this.attr(live.next, 'data-sound-step', String(Math.min(last, build + 1)));
    this.fill();
    if (block && block.current !== build) {
      block.current = build;
      // The current step is brought into sight. A scroll lays the page out: while the story plays the build changes
      // inside the globe's frame (the stage's preUpdate), so the scroll waits, once, until that frame has run.
      const bring = () => {if (this.root && block.current === build && !block.node.hidden) block.steps[build]?.scrollIntoView?.({block:'nearest'});};
      if (this.stage?.mode === 'play') queueMicrotask(bring); else bring();
    }
    this.paintStory(); this.paintNodeCard(); this.paintPlay();
  }
  // How far the story is inside the current build, as the fill of its mark. The other marks are drawn by the sheet:
  // a build done is full, one to come empty.
  fill(story) {
    const live = this.live, scenario = this.current;
    const fill = live.fills?.[this.build] ?? null;
    if (live.filled && live.filled !== fill) {live.filled.style.transform = ''; live.fillValue = '';}
    live.filled = fill;
    if (!fill) return;
    let share = 1;
    if (this.stage) {
      const at = Number.isFinite(story) ? story : this.stage.story;
      if (!Number.isFinite(at) || buildAt(scenario, at) !== this.build) return;
      share = clamp01(insideBuild(scenario, at) / TIMING.build_s);
    }
    const value = `scaleX(${share.toFixed(3)})`;
    if (live.fillValue !== value) {live.fillValue = value; fill.style.transform = value;}
  }
  paintStory() {
    const story = this.live.story, card = cardOf(this.current, this.build);
    this.say(story.head, card.head);
    this.say(story.body, card.body); this.show(story.body, Boolean(card.body));
    const key = card.rows.join('\n');
    if (story.rowsKey !== key) {
      story.rowsKey = key;
      story.rows.replaceChildren(...card.rows.map(text => this.h('li', {}, iconNode(this.document, 'check', {size:14}), this.h('span', {text}))));
    }
    this.show(story.rows, card.rows.length > 0);
  }
  paintNodeCard() {
    if (!this.root) return;
    const live = this.live, scenario = this.current;
    const card = nodeCard(scenario, this.build, this.clicked ?? actingOf(scenario, this.build));
    this.attr(live.nodeCard, 'data-node', card?.id ?? null);
    this.say(live.nodeName, card?.name ?? '');
    const role = card?.role ?? '';
    if (live.role !== role) {live.role = role; this.panels?.setMeta('satellite', role);}
    // The label first (a fault before a warning), then what the satellite holds, in the overlay's chip look.
    const chips = card ? [...(card.label ? [{text: card.label.text, type: card.label.tone}] : []), ...card.chips] : [];
    const key = chips.map(chip => `${chip.type}=${chip.text}`).join('\n');
    if (live.chipsKey !== key) {
      live.chipsKey = key;
      live.nodeChips.replaceChildren(...chips.map(chip => this.h('span', {class:'osc-chip', 'data-type': chip.type, text: chip.text})));
    }
    const rows = card?.software ?? SOFTWARE.map(name => ({name, lit:false, note:''}));
    rows.forEach((row, index) => {
      const entry = live.sw[index];
      if (!entry) return;
      this.attr(entry.li, 'data-lit', row.lit ? '' : null);
      this.attr(entry.li, 'title', row.lit ? WORDS.acting : null);
      this.say(entry.note, row.note); this.show(entry.note, Boolean(row.note));
    });
  }
  // Play or pause, and 처음부터 재생 at the end. Without a stage there is nothing to play.
  paintPlay() {
    const live = this.live, stage = this.stage;
    if (!live.play) return;
    const playing = Boolean(stage?.playing);
    const ended = !playing && stage ? atEnd(this.current, stage.story) : false;
    const word = playing ? WORDS.pause : ended ? WORDS.replay : WORDS.play;
    this.attr(live.play, 'title', word); this.attr(live.play, 'aria-label', word);
    const icon = playing ? 'pause' : 'start';
    if (live.playIcon !== icon) {
      live.playIcon = icon;
      const node = iconNode(this.document, icon, {size:16});
      live.play.replaceChildren(...(node ? [node] : []));
      live.play.setAttribute('data-icon', icon);
    }
    if (live.play.disabled !== !stage) live.play.disabled = !stage;
  }
  paintView() {if (this.stage) this.attr(this.viewButton, 'aria-pressed', String(Boolean(this.stage.following)));}
  // The globe's tools and the legend stand only over a globe; the state line says what is missing.
  paintScene() {
    if (!this.root) return;
    const ready = Boolean(this.stage);
    this.show(this.viewButton, ready); this.show(this.spaceTools?.anchor, ready); this.show(this.live.legend, ready);
    this.say(this.live.sceneState, this.status);
    this.setNarrow(this.narrowBox);
    this.paintPlay(); this.paintView();
  }
}
