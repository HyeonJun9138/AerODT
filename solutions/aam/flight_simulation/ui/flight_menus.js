import {iconNode} from '../../../../platform/web/shell/icons.js';
import {CONTROLS, controlTile, controlsHead} from '../../../../platform/web/shell/flight_controls_menu.js';

// Disclosures, not ARIA menus. A viewpoint has real select and range
// controls as well as buttons. Tab, arrow keys and Escape all keep working.
// The menu 비행 컨트롤 and its tiles are those of every page that flies (shell/flight_controls_menu.js).
export class FlightMenus {
  constructor(studio) {
    this.studio = studio;
    this.current = null;
    this.view = this.group('view', 'eye', '시점', 'View');
    this.capture = this.tile('capture');
    this.data = this.tile('data');
    this.display = this.tile('display');
    this.environment = this.tile('settings', 'environment');
  }

  // A disclosure that is one of the menu's common tiles.
  tile(id, name = id) {
    const {icon, ko, en} = controlTile(id);
    return this.group(name, icon, ko, en);
  }

  group(id, icon, ko, en) {
    const s = this.studio;
    const label = s.text(ko, en);
    const body = s.el('div', id === 'controls' ? 'drs-pop flight-controls flight-controls__grid' : 'drs-pop flight-controls__rows');
    body.id = s.pageKey + '-flight-' + id;
    body.dataset.group = id;
    body.setAttribute('popover', 'manual');
    body.setAttribute('role', 'group');
    body.setAttribute('aria-label', label);
    body.hidden = true;
    s.root.append(body);
    const button = s.button('', () => this.toggle(group), id === 'view' ? 'adt-btn adt-btn--s drs-disclosure flight-view-button' : 'adt-btn adt-btn--quiet adt-btn--s drs-disclosure');
    button.dataset.flightMenu = id;
    button.title = label;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', body.id);
    button.append(iconNode(s.document, icon, {size:16}), s.el('span', 'drs-disclosure__label', label));
    const value = s.el('span', 'drs-view-name');
    if (id === 'view' || id === 'aircraft') button.append(value);
    button.append(iconNode(s.document, 'down', {size:14}));
    const group = {button, body, label, value};
    button.onkeydown = event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      if (this.current !== group) this.toggle(group);
      this.focusEdge(event.key === 'ArrowUp');
    };
    return group;
  }

  // The compact toolbar lends its actual controls to one popover. The
  // panel state, disabled flags and shortcuts stay on the original nodes.
  collect(...nodes) {
    const s = this.studio;
    const {icon, short, name} = CONTROLS;
    const group = this.controls = this.group('controls', icon, short.ko, short.en);
    group.nodes = nodes;
    group.button.setAttribute('aria-label', this.title = s.text(name.ko, name.en));
    const head = controlsHead(s.document, {say: (ko, en) => s.text(ko, en), onBack: () => this.toggle(group), onClose: () => this.close(true)});
    this.header = head.root;
    this.back = head.back;
    this.heading = head.heading;
    group.body.onclick = event => {
      // The flight panel, weather and help open their own surfaces.
      if (this.current === group && event.target.closest?.('button')) this.close();
    };
    return group.button;
  }

  // Close before a modal opens, so closing it can restore a visible trigger.
  action(button) {
    const run = button.onclick;
    button.onclick = event => {this.close(true); run?.call(button, event);};
    return button;
  }

  listen(signal) {
    const w = this.studio.window;
    const away = event => {
      const group = this.current;
      if (!group) return;
      const node = event.composedPath?.()[0] ?? event.target;
      if (!group.body.contains(node) && !group.button.contains(node)) this.close();
    };
    w.addEventListener('pointerdown', away, {capture:true, signal});
    w.addEventListener('focusin', away, {capture:true, signal});
    w.addEventListener('resize', () => this.position(), {signal});
    w.addEventListener('blur', () => this.close(), {signal});
    signal.addEventListener('abort', () => this.close(), {once:true});
  }

  toggle(group) {
    if (this.current === group) {this.close(true); return;}
    const nested = this.controls?.body.contains(group.button);
    this.close();
    this.studio.releaseKeys();
    this.studio.releaseViewInput?.();
    this.current = group;
    this.anchor = nested ? this.controls.button : group.button;
    if (group === this.controls || nested) {
      if (!nested) {
        for (const node of group.nodes) node.remove();
        group.body.append(...group.nodes);
      }
      this.back.hidden = !nested;
      this.heading.textContent = nested ? group.label : this.title;
      group.body.prepend(this.header);
      this.anchor.setAttribute('aria-expanded', 'true');
    }
    group.button.setAttribute('aria-expanded', 'true');
    group.body.hidden = false;
    group.body.showPopover?.();
    this.position();
    if (this.current === group) this.focusEdge();
  }

  position() {
    const group = this.current;
    if (!group || !this.anchor?.getBoundingClientRect) return;
    if (this.anchor.getClientRects && !this.anchor.getClientRects().length) {
      this.close();
      return;
    }
    const {innerWidth, innerHeight} = this.studio.window;
    const {left, right, bottom} = this.anchor.getBoundingClientRect();
    const style = group.body.style;
    const margin = 10;
    const width = group.body.offsetWidth;
    // A menu at the start of the bar (the view, the place) opens under its own left edge.
    const x = group === this.view || group.start ? left : right - width;
    style.left = Math.max(margin, Math.min(innerWidth - width - margin, x)) + 'px';
    style.top = bottom + 9 + 'px';
    style.maxHeight = Math.max(60, innerHeight - bottom - 19) + 'px';
  }

  items() {
    const controls = this.current.body.querySelectorAll('button:not([disabled]),select:not([disabled]),input:not([disabled])');
    return [...controls].filter(control => control.getClientRects?.().length);
  }

  focusEdge(last = false) {
    const items = this.items();
    const selected = this.current === this.view && items.find(item => item.getAttribute('aria-pressed') === 'true');
    const first = items.find(item => !this.header?.contains(item));
    (last ? items.at(-1) : selected || first || items[0])?.focus?.({preventScroll:true});
  }

  handles(event) {
    if (!this.current) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target?.matches?.('button')) {
      const items = this.items(), index = items.indexOf(event.target);
      if (index !== -1) {
        event.preventDefault();
        const step = event.key === 'ArrowUp' ? -1 : 1;
        items[(index + step + items.length) % items.length].focus();
      }
    }
    return true;
  }

  close(focus = false) {
    const group = this.current;
    if (!group) return;
    const anchor = this.anchor;
    this.anchor = null;
    this.current = null;
    group.button.setAttribute('aria-expanded', 'false');
    anchor.setAttribute('aria-expanded', 'false');
    group.body.hidePopover?.();
    group.body.hidden = true;
    this.header?.remove();
    if (group === this.controls) {
      for (const node of group.nodes) node.remove();
      group.button.before(...group.nodes);
    }
    if (focus) anchor.focus?.({preventScroll:true});
  }
}
