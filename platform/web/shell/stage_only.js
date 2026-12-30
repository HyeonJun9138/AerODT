// 전체 화면, one for every page: the stage alone (the sidebar, the bar and the panel step away, the strip and the weather
// stay), and the browser's own full screen where it has one. Escape, F or the round button at the upper right brings
// everything back. The sidebar installs it (app_sidebar.js), so every page has it.
import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {readHomeLanguage} from './home_language.js';

export const isStageOnly = (document = globalThis.document) => Boolean(document.body?.hasAttribute?.('data-stage-only'));
export function toggleStageOnly(document = globalThis.document, force = !isStageOnly(document)) {
  const body = document.body, on = Boolean(force);
  if (on === isStageOnly(document)) return on;
  if (on) { body.setAttribute('data-stage-only', ''); document.documentElement.requestFullscreen?.().catch(() => {}); }
  else { body.removeAttribute('data-stage-only'); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); }
  document.dispatchEvent(new CustomEvent('aerodt-stage-only', {detail: {on}}));
  document.defaultView?.dispatchEvent(new Event('resize'));
  return on;
}
const typing = node => Boolean(node?.closest?.('input:not([type=range]):not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable=true]'));
// Something is open over the page: Escape closes that first, and F is a letter there.
const above = document => Boolean(document.querySelector('dialog[open],:popover-open:not(.adt-tip)'));

// available(): whether there is a stage to show alone. Returns what takes it away again.
export function installStageOnly(document = globalThis.document, {available = () => true} = {}) {
  const view = document.defaultView, exit = buildElement(document, 'button', {type: 'button', class: 'stage-only-exit', onclick: () => toggleStageOnly(document, false)}, iconNode(document, 'contract', {size: 18, className: 'adt-icon'}));
  document.body.append(exit);
  const words = () => { const label = readHomeLanguage() === 'en' ? 'Exit full screen' : '전체 화면 끝내기'; exit.title = label + ' (Esc)'; exit.setAttribute('aria-label', label); };
  const key = event => {
    if (event.key === 'Escape' && isStageOnly(document) && !above(document)) { event.preventDefault(); event.stopImmediatePropagation(); toggleStageOnly(document, false); return; }
    if (event.code !== 'KeyF' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || typing(event.composedPath?.()[0] ?? event.target)) return;
    // A flight that uses F for itself has taken the key by the time this runs.
    view.setTimeout(() => { if (!event.defaultPrevented && available() && !above(document)) toggleStageOnly(document); });
  };
  // Left by the browser's own way (Escape inside its full screen).
  const screen = () => { if (!document.fullscreenElement) toggleStageOnly(document, false); };
  words();
  document.addEventListener('keydown', key, true); document.addEventListener('fullscreenchange', screen); document.addEventListener('aerodt-stage-only', words);
  return () => {
    toggleStageOnly(document, false); exit.remove();
    document.removeEventListener('keydown', key, true); document.removeEventListener('fullscreenchange', screen); document.removeEventListener('aerodt-stage-only', words);
  };
}
