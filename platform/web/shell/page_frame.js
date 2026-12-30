// What the frame gives a page, the same on a studio page (host.studioFrame) and on a page of the map (topbar.frame()):
// its bar, its stage, its name, the way back and the chip beside the name. Plain members, so that a page can hand a
// changed copy on ({...frame}).
import {PageBar} from './page_bar.js';
import {guardPage} from './leave_guard.js';
import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {readHomeLanguage} from './home_language.js';

// views, tools: the page's two slots in the bar. stage: the element that holds its panel, strip and floats.
// paint(state): writes the name, the way back and the chip while this page is the one in sight.
// inSight(): whether this page is the one on the screen. sidebar: {fill(node), badge(page, {text, tone})}.
export function pageFrame({document, views, tools, stage, paint, sidebar = null, inSight = () => true, release = () => {}}) {
  const state = {title: null, back: null, note: null, noteClose: null};
  const owner = {};
  const bar = new PageBar({document, views, tools});
  // Another name or chip needs another room: the bar is measured again.
  const set = change => {Object.assign(state, change); paint(state); bar.onChange?.();};
  return {
    state, stage, bar,
    title: text => set({title: text || null}),
    back: (label, go) => set({back: label ? {label, title: label, go} : null}),
    // With onClose the chip ends in × (an aircraft that is followed is let go).
    note: (text, onClose = null) => {state.noteClose = onClose; if (state.note !== (text || null)) set({note: text || null}); else paint(state);},
    // fn(): the question before this page is left, {title, detail, action, cancel, stay}, or null (leave_guard.js).
    guard: fn => guardPage(owner, fn, inSight),
    sidebar, release: () => {guardPage(owner, null); release();},
  };
}

// The chip beside the name, the same in both bars.
export function paintNote(document, chip, state) {
  const {note = null, noteClose = null} = state ?? {};
  chip.hidden = !note;
  if (chip.firstChild?.textContent !== (note ?? '')) chip.replaceChildren(buildElement(document, 'span', {text: note ?? ''}));
  const close = chip.querySelector?.('button');
  if (!noteClose) close?.remove(); else if (!close) {
    const node = buildElement(document, 'button', {type: 'button', 'aria-label': readHomeLanguage() === 'en' ? 'Let go' : '해제'}, iconNode(document, 'close', {size: 14, className: 'adt-icon'}));
    chip.append(node); node.onclick = () => chip.leave?.();
  }
  chip.leave = noteClose;
}
