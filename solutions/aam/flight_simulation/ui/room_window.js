// The one small picture beside the flight, at the lower left (DESIGN.md "작은 그림"): the instruments, the camera of the
// aircraft or the chart from above. One at a time, in two sizes; it is not dragged about. What each shows is the room's
// (drone_studio.js), this is only the frame round it.
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {button, segmented} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';

const KEY = 'aerodt.flight.window.size';

export class RoomWindow {
  // kinds: [{id, label, node, foot}]. onChange(id or null) once another picture stands there or none.
  constructor(document, stage, {say, kinds, storage = null, onChange = () => {}}) {
    Object.assign(this, {document, say, kinds, storage, onChange, kind: null});
    let kept = null; try { kept = storage?.getItem(KEY); } catch { /* not kept */ }
    this.large = kept === 'large';
    this.choice = segmented(document, {items: kinds, label: say('작은 화면', 'Picture'), size: 's', onChange: id => this.show(id)});
    this.sizer = button(document, {label: say('크게', 'Larger'), icon: 'expand', kind: 'bare', size: 's', iconOnly: true, press: () => this.resize(!this.large)});
    this.closer = button(document, {label: say('닫기', 'Close'), icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => this.show(null)});
    this.body = buildElement(document, 'div', {class: 'room-window__body'});
    this.foot = buildElement(document, 'div', {class: 'room-window__foot'});
    this.root = buildElement(document, 'section', {class: 'room-window', 'aria-label': say('작은 화면', 'Picture'), hidden: true},
      buildElement(document, 'header', {class: 'room-window__head'}, this.choice.root, this.sizer, this.closer), this.body, this.foot);
    stage.append(this.root); this.resize(this.large);
  }
  get isOpen() { return this.kind !== null; }
  show(id) {
    const next = this.kinds.find(item => item.id === id) ?? null;
    if (this.kind === (next?.id ?? null)) return;
    this.kind = next?.id ?? null;
    this.root.hidden = !next;
    if (next) { this.choice.set(next.id); this.body.replaceChildren(next.node); this.foot.replaceChildren(...[next.foot].flat().filter(Boolean)); this.root.dataset.kind = next.id; }
    this.onChange(this.kind);
  }
  toggle(id) { this.show(this.kind === id ? null : id); }
  // A picture that is being recorded stays where it is.
  hold(on, reason) { for (const node of [this.closer]) { node.disabled = on; node.title = on ? reason : this.say('닫기', 'Close'); } for (const {id} of this.kinds) if (id !== this.kind) this.choice.enable(id, !on, reason); }
  resize(large) {
    this.large = large; this.root.dataset.size = large ? 'large' : 'small';
    const label = large ? this.say('작게', 'Smaller') : this.say('크게', 'Larger');
    this.sizer.title = label; this.sizer.setAttribute('aria-label', label);
    this.sizer.querySelector('.adt-icon')?.replaceWith(iconNode(this.document, large ? 'contract' : 'expand', {size: 18, className: 'adt-icon'}));
    try { this.storage?.setItem(KEY, large ? 'large' : 'small'); } catch { /* not kept */ }
  }
  destroy() { this.root.remove(); }
}
