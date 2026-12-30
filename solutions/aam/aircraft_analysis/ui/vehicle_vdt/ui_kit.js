// The small parts every screen of the flight simulation is built from: the design system's own controls
// (base.css), made the same way each time. A word that needs explaining carries a "?" whose tooltip says it
// (shell/tooltip.js shows a `title`); nothing is explained in a line of its own.
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {escapeText as esc} from '../instruments.js';

export const API = '/api/v1/uam/vehicle-twin/vdt';

// Where a small window stands: under what opened it, inside the page that holds both.
export function placeUnder(host, anchor, node) {
  const page = host.getBoundingClientRect(), from = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(from.left - page.left, page.width - node.offsetWidth - 8));
  const below = from.bottom - page.top + 6;
  const top = below + node.offsetHeight + 8 > page.height ? Math.max(8, from.top - page.top - node.offsetHeight - 6) : Math.max(8, below);
  node.style.left = left + 'px'; node.style.top = top + 'px'; node.style.right = 'auto'; node.style.bottom = 'auto';
}

export class Kit {
  constructor(document) {this.document = document;}
  get english() {return this.document.documentElement?.lang==='en';}
  name(field) {return (this.english && field?.name_en) || field?.name;}
  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  icon(name, size = 16) {return iconNode(this.document, name, {size});}
  // A button: an icon, then its word. `kind`: 'primary', 'quiet' or none; `small` is the compact height.
  button(label, click, {icon, kind, small = true, title} = {}) {
    const node = this.el('button', 'adt-btn' + (small ? ' adt-btn--s' : '') + (kind ? ' adt-btn--' + kind : '') + (label ? '' : ' adt-icon-btn'));
    node.type = 'button';
    if (icon) node.append(this.icon(icon) ?? '');
    if (label) node.append(this.el('span', null, label));
    if (title) {node.title = title; if (!label) node.setAttribute('aria-label', title);}
    if (click) node.onclick = click;
    return node;
  }
  // The "?" beside a word: what the word means, on hover or focus.
  hint(text) {
    const node = this.el('span', 'fs-hint', '?');
    node.title = text; node.tabIndex = 0;
    node.setAttribute('role', 'img'); node.setAttribute('aria-label', text);
    return node;
  }
  // A caption over a control, with its hint.
  field(label, control, hint) {
    const wrap = this.el('label', 'fs-field');
    const head = this.el('span', 'fs-field__label', label);
    if (hint) head.append(this.hint(hint));
    wrap.append(head, control);
    return wrap;
  }
  // `options`: [{id, name, tip?}] or [[id, name]].
  select(options, value, change, {small = true, label} = {}) {
    const node = this.el('select', 'adt-select' + (small ? ' adt-select--s' : ''));
    for (const item of options) {
      const [id, name, tip] = Array.isArray(item) ? item : [item.id, item.name, item.tip];
      const option = this.el('option', null, name);
      option.value = String(id);
      if (tip) option.title = tip;
      node.append(option);
    }
    node.value = String(value);
    if (label) node.setAttribute('aria-label', label);
    node.onchange = () => change(node.value);
    return node;
  }
  // One of a few, side by side (.adt-seg). `options`: [{id, name, tip?}].
  seg(options, value, change, label) {
    const group = this.el('div', 'adt-seg');
    group.setAttribute('role', 'group');
    if (label) group.setAttribute('aria-label', label);
    const paint = chosen => {for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.value === String(chosen)));};
    for (const item of options) {
      const button = this.el('button', null, item.name);
      button.type = 'button'; button.dataset.value = String(item.id);
      if (item.tip) button.title = item.tip;
      button.onclick = () => {paint(item.id); change(item.id);};
      group.append(button);
    }
    paint(value);
    group.paint = paint;
    return group;
  }
  // Several of a few (chips that stay pressed). Answers the group; `group.values()` is what is chosen now.
  chips(options, chosen, change, label) {
    const group = this.el('div', 'fs-chips');
    group.setAttribute('role', 'group');
    if (label) group.setAttribute('aria-label', label);
    const picked = new Set(chosen.map(String));
    for (const item of options) {
      const button = this.el('button', 'fs-chip', item.name);
      button.type = 'button'; button.dataset.value = String(item.id);
      if (item.tip) button.title = item.tip;
      button.setAttribute('aria-pressed', String(picked.has(String(item.id))));
      button.onclick = () => {
        const key = String(item.id);
        if (picked.has(key)) {if (picked.size > 1) picked.delete(key);} else picked.add(key);
        button.setAttribute('aria-pressed', String(picked.has(key)));
        change(options.filter(option => picked.has(String(option.id))).map(option => option.id));
      };
      group.append(button);
    }
    return group;
  }
  chip(text, tone = 'idle') {
    const node = this.el('span', 'adt-chip', text);
    node.dataset.tone = tone;
    return node;
  }
  // A card's heading: an icon, a name, and whatever stands at its end.
  heading(icon, title, ...end) {
    const node = this.el('header', 'fs-card__head');
    const name = this.el('h2');
    name.append(this.icon(icon, 17) ?? '', title);
    node.append(name, ...end.filter(Boolean));
    return node;
  }
  // A small window of the page itself (.adt-float): at the page's side, or under the button that asked for it. Nothing
  // behind it is blocked, Escape closes it, and what had the focus gets it back. `node.held` keeps it open.
  sheet(host, title, {anchor, className = '', onClose} = {}) {
    const node = this.el('section', 'adt-float fs-sheet' + (className ? ' ' + className : ''));
    const head = this.el('header', 'adt-float__head'), body = this.el('div', 'adt-float__body');
    const before = this.document.activeElement;
    node.setAttribute('role', 'dialog'); node.setAttribute('aria-label', title);
    head.append(this.el('h2', 'adt-float__title', title), this.button('', () => node.close(), {icon: 'close', kind: 'quiet', title: '닫기'}));
    node.append(head, body);
    node.body = body; node.open = true;
    node.close = () => {
      if (!node.open) return;
      node.open = false; node.remove(); onClose?.();
      if (before?.isConnected) before.focus?.({preventScroll: true});
    };
    node.onkeydown = event => {if (event.key === 'Escape' && !node.held) {event.stopPropagation(); node.close();}};
    host.append(node);
    // On a phone every window comes up from the lower edge (flight_sim.css).
    node.place = () => {if (anchor?.isConnected && host.clientWidth > 640) placeUnder(host, anchor, node);};
    return node;
  }
  card(className, ...children) {
    const node = this.el('section', 'fs-card' + (className ? ' ' + className : ''));
    node.append(...children.filter(Boolean));
    return node;
  }
  download(href, name) {
    const a = this.el('a');
    a.href = href; a.download = name ?? '';
    // In the page while it is clicked: the page gives links to the server the name of its simulation window on the way.
    a.hidden = true; this.document.body.append(a);
    a.click(); a.remove();
  }
}

// The server's answer, or an Error carrying its own words.
export async function request(window, path, {method = 'GET', body, signal} = {}) {
  const response = await window.fetch(API + path, {method, signal,
    ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})}).catch(error => {
    if (error instanceof TypeError) error.message = '서버 연결 확인 필요';  // the browser's own words say nothing to the reader
    throw error;
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : '서버 응답 오류'),
    {status:response.status});
  return data;
}

// 95 → "1분 35초"; under a minute, seconds alone.
export function duration(seconds) {
  if (!Number.isFinite(seconds)) return '';
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return whole + '초';
  const minutes = Math.floor(whole / 60), rest = whole % 60;
  if (minutes < 60) return minutes + '분' + (rest ? ' ' + rest + '초' : '');
  return Math.floor(minutes / 60) + '시간 ' + (minutes % 60) + '분';
}

export const number = (value, digits = 1) => value == null || !Number.isFinite(value) ? '—'
  : Number(value).toLocaleString('ko-KR', {minimumFractionDigits: digits, maximumFractionDigits: digits});

// A question opens right under what was pressed. One stands at a time; Escape and a press elsewhere mean the last answer,
// which changes nothing.
export function askUnder(host,anchor,{text,answers,signal}){
  host.querySelector('.fd-ask')?.answer?.();
  const document=host.ownerDocument,box=document.createElement('div');
  box.className='adt-float fd-ask';box.setAttribute('role','group');box.setAttribute('aria-label',text);
  box.innerHTML=`<p>${esc(text)}</p><div>${answers.map(([label,,main],i)=>
    `<button type="button" class="adt-btn${main?' adt-btn--primary':i===answers.length-1?' adt-btn--quiet':''}" data-answer="${i}">${esc(label)}</button>`).join('')}</div>`;
  const over=new AbortController();
  return new Promise(done=>{
    const answer=box.answer=(index=answers.length-1)=>{
      if(over.signal.aborted)return;
      over.abort();box.remove();answers[index][1]?.();done(index);
    };
    const opts={signal:over.signal};
    box.addEventListener('click',event=>{const i=event.target.closest('[data-answer]')?.dataset.answer;if(i!==undefined)answer(Number(i));},opts);
    document.addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();answer();anchor?.focus?.();}},{...opts,capture:true});
    document.addEventListener('pointerdown',event=>{if(!box.contains(event.target)&&!anchor?.contains?.(event.target))answer();},{...opts,capture:true});
    signal?.addEventListener('abort',()=>answer(),opts);
    host.append(box);
    if(anchor?.getBoundingClientRect)placeUnder(host,anchor,box);
    (box.querySelector('.adt-btn--primary')??box.querySelector('button')).focus({preventScroll:true});
  });
}
