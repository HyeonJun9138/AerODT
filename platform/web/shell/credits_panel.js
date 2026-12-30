// The credits of the screen in sight (scene_credits.js): Cesium ion's logo small at the lower left of the stage, which its
// terms keep in sight, and the whole list in a panel that opens from the logo and from the menu of the sidebar's foot (출처).
//
// The elements are borrowed, never copied: Cesium goes on writing into them, and closed again they stand where they stood.
import {buildElement} from '../dom_builder.js';
import {button} from '../design_system/parts.js';
import {CREDITS_EVENT, CreditBook, ionLogoUrl} from './scene_credits.js';
import {NodeLoans} from './node_loans.js';

export class CreditsPanel {
  constructor({document = globalThis.document, window = document.defaultView, say = ko => ko}) {
    Object.assign(this, {document, window, say, book: new CreditBook(), mapLoans: new NodeLoans(document), listLoans: new NodeLoans(document), providers: new WeakMap(), onMap: false});
    // The class of the sidebar's old line stays: the map's own credit plate steps aside where it stands (styles.css).
    this.mark = buildElement(document, 'button', {type: 'button', class: 'stage-credit app-sidebar__credit', hidden: '', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'app-credits'});
    this.mark.hidden = true; this.mark.onclick = () => this.open(this.root.hidden, this.mark);
    this.heading = buildElement(document, 'h2', {class: 'adt-panel__title'});
    this.shut = button(document, {label: say('닫기', 'Close'), icon: 'close', kind: 'bare', iconOnly: true, press: () => this.open(false)});
    this.list = buildElement(document, 'div', {class: 'app-credits__list'});
    this.root = buildElement(document, 'section', {id: 'app-credits', class: 'app-credits', role: 'dialog'},
      buildElement(document, 'header', {class: 'adt-panel__head'}, this.heading, this.shut), this.list, buildElement(document, 'p', {class: 'app-credits__maker', text: 'AerODT © 2026 KADA'}));
    this.root.hidden = true;
    document.body.append(this.mark, this.root);
    this.take = event => { if (this.book.take(event.detail)) this.paint(); };
    this.outside = event => { if (!this.root.hidden && !this.root.contains(event.target) && !this.mark.contains(event.target)) this.open(false, null, false); };
    this.key = event => { if (event.key === 'Escape' && !this.root.hidden) { event.preventDefault(); event.stopPropagation(); this.open(false); } };
    document.addEventListener(CREDITS_EVENT, this.take); document.addEventListener('pointerdown', this.outside, true); document.addEventListener('keydown', this.key, true);
    this.words();
  }
  words() {
    const {say} = this, name = say('출처', 'Credits');
    this.heading.textContent = name; this.root.setAttribute('aria-label', name); this.mark.title = name; this.mark.setAttribute('aria-label', 'Cesium ion, ' + name);
    const close = say('닫기', 'Close'); this.shut.title = close; this.shut.setAttribute('aria-label', close);
  }
  paint() {
    const logo = this.book.ion ? ionLogoUrl(this.window) : null;
    this.mark.hidden = !logo;
    if (logo && !this.mark.firstChild) this.mark.append(buildElement(this.document, 'img', {src: logo, alt: ''}));
    if (this.root.hidden) return;
    if (this.book.entries().length) this.fill(); else this.open(false, null, false);
  }
  open(on, from = null, focus = true) {
    on = Boolean(on);
    if (on) {
      this.from = from ?? this.document.activeElement;
      // What the 3D preview draws may have something to credit by now.
      if (this.onMap) this.lendMap(false);
      this.fill();
    }
    const inside = this.root.contains(this.document.activeElement);
    this.root.hidden = !on; this.mark.setAttribute('aria-expanded', String(on));
    if (on) this.shut.focus?.({preventScroll: true});
    else { if (focus && inside) this.from?.focus?.({preventScroll: true}); this.mapLoans.backAll(); this.listLoans.backAll(); }
  }
  fill() {
    const {document} = this, groups = [];
    this.listLoans.backAll();
    for (const entry of this.book.entries()) {
      const group = buildElement(document, 'div', {class: 'app-credits__group'});
      for (const node of entry.nodes) {
        group.append(node);
        for (const list of this.providerLists(node)) if (!entry.nodes.includes(list) && !group.contains(list)) { this.listLoans.keep(list); group.append(list); }
      }
      if (entry.lines.length) group.append(buildElement(document, 'ul', {class: 'app-credits__lines'}, ...entry.lines.map(line => buildElement(document, 'li', {},
        line.url ? buildElement(document, 'a', {href: line.url, target: '_blank', rel: 'noopener noreferrer', text: line.label}) : buildElement(document, 'span', {text: line.label})))));
      if (group.childNodes.length) groups.push(group);
    }
    this.list.replaceChildren(...groups);
  }
  // The map's credits: Cesium's own (its logo and the providers it lists rather than shows), the city boundaries' sources,
  // and the 3D preview's when it credits anything. One already lent is out of the selectors' reach and still the map's.
  mapNodes() {
    const {document} = this, preview = document.getElementById?.('preview-credits');
    const own = node => node !== preview || Boolean(preview?.querySelector?.('.cesium-credit-textContainer')?.textContent?.trim());
    const found = [document.getElementById?.('map-credits'), document.querySelector?.('#globe .cesium-credit-lightbox-overlay ul'), document.querySelector?.('#attribution .attribution-popover > p'), preview];
    return [...new Set([...this.mapLoans.nodes(), ...found])].filter(node => node && own(node));
  }
  lendMap(paint = true) {
    const nodes = this.mapNodes();
    for (const node of nodes) this.mapLoans.keep(node);
    this.onMap = true; this.book.take({owner: 'map', shown: true, nodes, ion: true, lines: []});
    if (paint) this.paint();
  }
  returnMap() {
    if (!this.onMap) return;
    this.onMap = false; this.book.take({owner: 'map', shown: false}); this.paint(); this.mapLoans.backAll();
  }
  // Cesium lists the providers it does not put on screen in a lightbox inside its viewer, away from the credit element a
  // page hands over. Which lightbox is an element's own is asked of Cesium's link in it: its handler opens that lightbox,
  // which is closed again at once, before anything is drawn. A link that opens none lists nothing.
  providerLists(node) {
    const lists = [];
    for (const link of node?.querySelectorAll?.('.cesium-credit-expand-link') ?? []) {
      if (!this.providers.has(link)) {
        if (typeof link.onclick !== 'function') continue;
        const overlays = [...(this.document.querySelectorAll?.('.cesium-credit-lightbox-overlay') ?? [])], before = overlays.map(overlay => overlay.style?.display ?? '');
        try { link.onclick(); } catch { continue; }
        const at = overlays.findIndex((overlay, index) => overlay.style?.display === 'block' && before[index] !== 'block');
        if (at < 0) continue;
        try { overlays[at].querySelector?.('.cesium-credit-lightbox-close')?.onclick?.(); } catch { /* It is put back below. */ }
        overlays[at].style.display = before[at];
        const found = overlays[at].querySelector?.('.cesium-credit-lightbox ul');
        if (!found) continue;
        this.providers.set(link, found);
      }
      lists.push(this.providers.get(link));
    }
    return lists;
  }
  destroy() {
    this.open(false, null, false); this.returnMap();
    const {document} = this;
    document.removeEventListener(CREDITS_EVENT, this.take); document.removeEventListener('pointerdown', this.outside, true); document.removeEventListener('keydown', this.key, true);
    this.mark.remove(); this.root.remove();
  }
}
