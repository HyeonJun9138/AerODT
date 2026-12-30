// The one small picture over the map (DESIGN.md "작은 그림"): at the lower left, in two sizes, never dragged. It answers as
// the free windows of window_workspace.js do (manage, reveal, release), so what stands in it need not know which it is in.
import {buildElement} from '../dom_builder.js';
import {button} from '../design_system/parts.js';
import {iconNode} from './icons.js';

const KEY = 'aerodt.picture.size';

// stage(): the node it stands in, asked for at each opening.
export function pictureWindow({document, stage, storage = null, say = ko => ko}) {
  let shown = null, large = false;
  try { large = storage?.getItem(KEY) === 'large'; } catch { /* not kept */ }
  const release = content => { if (!shown || shown.content !== content) return; shown.shell.remove(); shown = null; };
  return {
    get content() { return shown?.content ?? null; },
    manage(content, {label = '', kind = '', onClose = () => {}} = {}) {
      const before = shown; if (before) { before.onClose(); release(before.content); }
      const sizer = button(document, {label: say('크게'), icon: 'expand', kind: 'bare', size: 's', iconOnly: true, press: () => resize(!large)});
      const shell = buildElement(document, 'section', {class: 'picture-window', 'aria-label': label, 'data-kind': kind},
        buildElement(document, 'header', {class: 'picture-window__head'}, buildElement(document, 'b', {text: label}), sizer,
          button(document, {label: say('닫기'), icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: onClose})), content);
      const resize = next => {
        large = next; shell.setAttribute('data-size', large ? 'large' : 'small');
        const word = say(large ? '작게' : '크게');
        sizer.setAttribute('title', word); sizer.setAttribute('aria-label', word);
        sizer.replaceChildren(iconNode(document, large ? 'contract' : 'expand', {size: 18, className: 'adt-icon'}));
        try { storage?.setItem(KEY, large ? 'large' : 'small'); } catch { /* not kept */ }
      };
      resize(large);
      shown = {content, shell, onClose};
      (stage() ?? document.body).append(shell);
      return {shell, minimized: false};
    },
    reveal() {},
    release
  };
}
