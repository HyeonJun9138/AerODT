// 연구실: its rooms, each a picture with its name (2026-12-30, docs/adr/20261230_gui_v3.md). Opened behind the code; a room
// carries the way back here. A room without a picture of its own shows its icon.
import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {LANGUAGE_EVENT} from './home_language.js';
import {formatRoute, go} from './route.js';

const picture = name => new URL(`./branding/research/${name}.webp`, import.meta.url).href;

export class ResearchPage {
  // tasks(): the rooms this installation has (workspace_tasks.js researchTasks), in the language now.
  constructor({document, host, tasks}) { Object.assign(this, {document, host, tasks}); }
  start() {
    this.host.studioFrame?.scene?.();
    this.root = buildElement(this.document, 'div', {class: 'lab-list'}); this.host.append(this.root);
    this.paint = () => this.render(); this.document.addEventListener(LANGUAGE_EVENT, this.paint);
    this.render();
    return this;
  }
  render() {
    const d = this.document;
    this.root.replaceChildren(...this.tasks().map(({solution, item, panel, label, icon}) => {
      const image = buildElement(d, 'img', {src: picture(item.id), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false'});
      const frame = buildElement(d, 'span', {class: 'lab-list__picture'}, iconNode(d, icon, {size: 32, className: 'adt-icon'}), image);
      image.addEventListener('error', () => image.remove());
      return buildElement(d, 'button', {type: 'button', class: 'lab-list__room', onclick: () => void go(formatRoute({view: 'workspace', domain: solution.domain, solution: solution.id, item: item.id, panel: panel ?? undefined}))},
        frame, buildElement(d, 'span', {class: 'lab-list__name', text: label}));
    }));
  }
  activate() { this.render(); }
  destroy() { this.document.removeEventListener(LANGUAGE_EVENT, this.paint); this.root?.remove(); }
}
