// The entry scenes (scene.css): one living picture that carries a visit from the sign-in over the start and home to the
// page it opens. This module makes a scene, keeps every scene of a visit on one clock, and moves one scene between two
// places: a card of home that opens over the whole screen, and the start that closes into its card.
//
// The markup is written out in index.html (#loading, #operations-loading) and hosting/login.html as well, and drawn by the
// first script of index.html after a change of page: all of them keep the shape `sceneNode` gives.
const CLOCK = 'aerodt.scene.clock.v1';
export const OPEN_MS = 720, LEAVE_MS = 460;
const EASE = 'cubic-bezier(.6,.02,.12,1)';
// The scene of a field of the catalogue (home.js SOLUTIONS `scene`, index.html #domain-arrival). `own`: with its own craft in
// it; the rooms of 연구실 and the drones stand their own picture before the same sky.
const SCENES = Object.freeze({uam: 'seoul', satellite: 'satellite', cinema: 'cinema'});
export const sceneOf = domain => ({name: SCENES[domain] ?? 'seoul', own: domain in SCENES});

export function sceneNode(document, name, {bare = false} = {}) {
  const make = (tag, part, ...children) => {
    const node = document.createElement(tag);
    node.className = part.split(' ').map((word, at) => at ? `scene__${part.split(' ')[0]}--${word}` : `scene__${word}`).join(' ');
    if (children.length) node.append(...children);
    return node;
  };
  const picture = (part, file) => Object.assign(make('img', part), {alt: '', draggable: false, src: new URL(`./${file}.webp`, import.meta.url).pathname});
  const scene = document.createElement('span');
  scene.className = 'scene'; scene.dataset.scene = name; scene.setAttribute('aria-hidden', 'true');
  if (bare) scene.dataset.bare = '';
  scene.append(
    make('span', 'ground', make('span', 'drift', picture('plate', name), make('i', 'lights a'), make('i', 'lights b'), make('i', 'cloud far'))),
    make('span', 'craft', make('span', 'body', picture('picture', `${name}_craft`), ...['a', 'b', 'c', 'd'].map(at => make('i', `turn ${at}`)))),
    make('i', 'cloud near'), make('i', 'shade'));
  return scene;
}

// When the first scene of this visit began: what every later one counts from, also on the next page.
function began(window) {
  try {
    const kept = Number(window.sessionStorage.getItem(CLOCK));
    if (kept > 0 && kept <= Date.now()) return kept;
    window.sessionStorage.setItem(CLOCK, String(Date.now()));
  } catch { /* storage may be disabled: this scene is its own clock */ }
  return Date.now();
}
// Puts a scene on the clock of the visit. Called where it comes into sight, since an animation counts from there.
export function clockScene(scene) {
  const window = scene?.ownerDocument?.defaultView;
  if (window) scene.style?.setProperty?.('--clock', `${began(window) - Date.now()}ms`);
  return scene;
}
// Settles when its pictures can be drawn, and shows them together. Quick ones (kept by the browser) are simply there.
export function wakeScene(scene, {patienceMs = 6000} = {}) {
  if (!scene) return Promise.resolve(false);
  clockScene(scene);
  if (scene.dataset.ready) return Promise.resolve(true);
  const asked = Date.now(), pictures = [...(scene.querySelectorAll?.('img') ?? [])];
  const drawn = pictures.map(image => image.complete && image.naturalWidth ? null : typeof image.decode === 'function' ? image.decode().catch(() => {}) : null).filter(Boolean);
  const show = () => { scene.dataset.ready ||= Date.now() - asked < 220 ? 'now' : 'whole'; return true; };
  if (!drawn.length) return Promise.resolve(show());
  return Promise.race([Promise.all(drawn), new Promise(resolve => setTimeout(resolve, patienceMs))]).then(show);
}

// What the screen motion setting says now (design_system/motion.js answers matchMedia).
export function motionAllowed(document) {
  try { return !document?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return true; }
}

const box = node => { const rect = node?.getBoundingClientRect?.(); return rect?.width > 0 && rect.height > 0 ? rect : null; };
// The transform that stands `to` where `from` is, about its own middle.
const stand = (from, to) => `translate(${from.left + from.width / 2 - to.left - to.width / 2}px,${from.top + from.height / 2 - to.top - to.height / 2}px) scale(${from.width / to.width})`;
function play(moves) {
  const running = moves.filter(([node]) => typeof node?.animate === 'function').map(([node, frames, options]) => node.animate(frames, {fill: 'both', duration: OPEN_MS, easing: EASE, ...options}));
  // A page in the background does not finish its moves: nothing waits for them longer than this.
  const late = new Promise(resolve => setTimeout(resolve, OPEN_MS + 900));
  return Promise.race([Promise.all(running.map(move => move.finished.catch(() => {}))), late]).then(() => () => running.forEach(move => move.cancel()));
}

// One scene in two places: `panel` (a card of home) and `cover` (the whole screen). `into` closes the cover into the card;
// otherwise the cover opens out of it. Ground and craft are laid out differently in the two, so each travels by itself; the
// name keeps its letters on the way. Resolves false where nothing can move (a still screen), and leaves no style behind.
export async function moveScene({cover, panel, into = false}) {
  const whole = box(cover), card = box(panel), document = cover?.ownerDocument;
  if (!whole || !card || typeof cover.animate !== 'function' || !motionAllowed(document)) return false;
  const radius = Number.parseFloat(document.defaultView.getComputedStyle(panel).borderTopLeftRadius) || 0;
  const closed = `inset(${card.top - whole.top}px ${whole.right - card.right}px ${whole.bottom - card.bottom}px ${card.left - whole.left}px round ${radius}px)`;
  // Closing, it is in its card a little before the end, and only then gives way to the card, whose words come up through it.
  const both = (from, to) => into ? [to, from] : [from, to], moves = [], way = into ? {duration: OPEN_MS * .84} : {};
  for (const part of ['.scene__ground', '.scene__craft']) {
    const there = box(panel.querySelector(part)), here = cover.querySelector(part), at = box(here);
    if (there && at) moves.push([here, both({transform: stand(there, at)}, {transform: 'none'}), way]);
  }
  const name = cover.querySelector('.domain-arrival__name'), written = panel.querySelector('.home-card__name'), from = box(written), to = box(name);
  if (!into && from && to) moves.push([name, [{transformOrigin: '0 0', transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${from.height / to.height})`}, {transformOrigin: '0 0', transform: 'none'}]]);
  if (into) {
    moves.push([cover.querySelector('.loading-content'), [{opacity: 1}, {opacity: 0, offset: .3}, {opacity: 0}]]);
    moves.push([cover, [{clipPath: 'inset(0px 0px 0px 0px round 0px)'}, {clipPath: closed}], way], [cover, [{opacity: 1}, {opacity: 1, offset: .8}, {opacity: 0}], {easing: 'linear'}]);
  } else {
    for (const part of ['.domain-arrival__progress', '.domain-arrival__status']) moves.push([cover.querySelector(part), [{opacity: 0}, {opacity: 0, offset: .55}, {opacity: 1}]]);
    moves.push([cover, [{opacity: 0}, {opacity: 1}], {duration: 130, easing: 'linear'}], [cover, [{clipPath: closed}, {clipPath: 'inset(0px 0px 0px 0px round 0px)'}]]);
  }
  cover.dataset.moving = '';
  (await play(moves))();
  delete cover.dataset.moving;
  return true;
}
// The cover gives way to what stands behind it, as if flown through.
export async function leaveScene(cover) {
  if (typeof cover?.animate !== 'function' || !motionAllowed(cover.ownerDocument)) return false;
  await play([[cover, [{opacity: 1, transform: 'none'}, {opacity: 0, transform: 'scale(1.045)'}], {duration: LEAVE_MS, easing: 'cubic-bezier(.4,0,.3,1)'}]]);
  return true;
}
// The start closes into its card. Home is a modal dialog, so the start is lifted above it for the move (a popover).
export async function landScene(cover, panel) {
  if (!cover || cover.hidden || cover.dataset.phase !== 'leaving' || typeof cover.showPopover !== 'function' || !motionAllowed(cover.ownerDocument)) return false;
  cover.dataset.landing = '';
  try { cover.setAttribute('popover', 'manual'); cover.showPopover(); await moveScene({cover, panel, into: true}); }
  finally { cover.hidden = true; cover.removeAttribute('popover'); delete cover.dataset.landing; }
  return true;
}

// The glide from the sign-in into the start, while it is on its way (loading.css): only after it does the start close.
export async function glideOver(document) {
  const moves = (document?.getAnimations?.() ?? []).filter(move => move.effect?.pseudoElement?.startsWith('::view-transition'));
  await Promise.allSettled(moves.map(move => move.finished));
}

// The ground and the craft lean a little after the pointer, each at its own depth.
export function leanScene(root, {window = root?.ownerDocument?.defaultView} = {}) {
  if (!window?.addEventListener) return () => {};
  const follow = event => {
    if (event.pointerType === 'touch') return;
    root.style.setProperty('--px', (event.clientX / window.innerWidth * 2 - 1).toFixed(3));
    root.style.setProperty('--py', (event.clientY / window.innerHeight * 2 - 1).toFixed(3));
  };
  root.addEventListener('pointermove', follow, {passive: true});
  return () => root.removeEventListener('pointermove', follow);
}
