// Which interface sound a press makes, read from what was pressed.
//
// Most presses make none (2026-12-09 sound plan: one sound for one action, and nothing for what
// the eye already sees). A page that wants a particular sound says so on the element:
//   data-sound="ui.tick"     that sound
//   data-sound="none"        silence, for it and everything inside it
//   data-sound="ui.step"     a step of a ladder; the place among its marked siblings is the note
// Everything else is told from the shared classes of design_system/base.css.

const CONTROL = 'button,[role="button"],[role="switch"],[role="tab"],[role="radio"],summary,a[href]';
// What leads somewhere: the blue button, a card of home, a row of the sidebar, of a small menu and of the search.
const TICK = '.adt-btn--primary,.home-card,.adt-nav__row,.adt-menu__row,.search-row';
const SWITCH = '.adt-switch,[role="switch"]';
const SEGMENT = '.adt-seg button,[role="tab"],[role="radio"],[role="menuitemradio"]';

const attribute = (node, name) => node?.getAttribute?.(name) ?? null;
const lit = node => attribute(node, 'aria-pressed') === 'true' || attribute(node, 'aria-selected') === 'true' || attribute(node, 'aria-checked') === 'true';

// On or off, as the control says of itself; null when it says nothing.
export function toggleState(control) {
  const said = attribute(control, 'aria-checked') ?? attribute(control, 'aria-pressed');
  return said === 'true' ? true : said === 'false' ? false : null;
}

function ladderPlace(marked) {
  const said = attribute(marked, 'data-sound-step'), own = Number(said);
  if (said !== null && said !== '' && Number.isInteger(own) && own >= 0) return own;
  const steps = [...(marked.parentElement?.children ?? [])].filter(node => attribute(node, 'data-sound') === 'ui.step');
  return Math.max(0, steps.indexOf(marked));
}

// {kind, detail} for a sound to play now, {toggle, others} for one that depends on what the press
// did to the control and to the pressed-or-not buttons beside it (asked again once its own
// handler has run), or null for silence.
export function pressCue(target, document) {
  let control = target?.closest?.(CONTROL) ?? null;
  const disabled = node => node?.disabled || attribute(node, 'aria-disabled') === 'true' || attribute(node, 'aria-busy') === 'true';
  if (disabled(control)) return null;
  if (target?.closest?.('[data-sound="none"]')) return null;
  // A button that stands for another (the top bar's for the rail's) sounds as that one.
  const stood = control?.dataset?.for ? document?.getElementById?.(control.dataset.for) : null;
  if (stood) {
    if (disabled(stood) || stood.closest?.('[data-sound="none"]')) return null;
    control = stood;
  }
  const marked = (stood ?? target)?.closest?.('[data-sound]') ?? null;
  if (marked) {
    const kind = attribute(marked, 'data-sound');
    if (!kind || kind === 'none') return null;
    if (lit(marked) && marked.matches?.('[data-choice],[data-pick],[data-place]')) return null;
    if (kind === 'ui.step') return lit(marked) ? null : {kind, detail: {index: ladderPlace(marked)}};
    if (kind === 'toggle') return {toggle: marked, others: []};
    return {kind, detail: {}};
  }
  if (!control?.matches) return null;
  if (control.matches('summary')) return {disclosure: control.parentElement};
  if (control.matches('.adt-nav__row') && attribute(control, 'aria-current') === 'page') return null;
  if (control.matches(SWITCH)) return {toggle: control, others: []};
  // The segment already showing is pressed to no effect, and says nothing.
  if (control.matches(SEGMENT)) return lit(control) ? null : {kind: 'ui.tab', detail: {}};
  if (control.matches(TICK)) return {kind: 'ui.tick', detail: {}};
  if (control.hasAttribute?.('aria-pressed')) {
    // Pressed-or-not buttons side by side may be one choice of a set or so many switches. Which
    // is told afterwards: in a set, pressing one lets another go.
    const others = [...(control.parentElement?.children ?? [])].filter(node => node !== control && node.hasAttribute?.('aria-pressed'));
    return {toggle: control, others};
  }
  if (control.matches('[aria-haspopup="menu"],.adt-nav__fold,.adt-nav-open,.adt-tile')) {
    return lit(control) ? null : {kind: 'ui.tick', detail: {gainDb: -4}};
  }
  return null;
}

// What a toggle sounded like, from what it was before and is now. A press that changed nothing
// is silent. `gaveWay` says another button of the set went out as this one came on: a choice
// among several, which is a change of view and not a switch.
export function toggleCue(before, after, gaveWay = false) {
  if (after === null || after === before) return null;
  if (after && gaveWay) return 'ui.tab';
  return after ? 'ui.on' : 'ui.off';
}
