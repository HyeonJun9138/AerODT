// What stands in a place of the page while that place opens: a studio page in the program's frame (shell/studio_shell.js),
// the terminal under a deck, the 3D ground of a coverage study, a timetable that is being made, a test that comes on the
// screen. The same cover as every other loading, in its own place: the living scene of its field with the name, the line
// and the word at its lower left (loading.css .stage-loading).
import {sceneNode, sceneOf, wakeScene} from './scene.js';

// `action`: a button under the word, for a wait that can be given up.
export function stageLoading(document, {domain, name, status, action}) {
  const make = (tag, css, text) => { const node = document.createElement(tag); node.className = css; if (text) node.textContent = text; return node; };
  const box = make('div', 'stage-loading'), words = make('div', 'adt-loader'), bar = make('div', 'adt-loader__bar'), scene = sceneNode(document, sceneOf(domain).name);
  box.setAttribute('role', 'status');
  if (domain) box.dataset.domain = domain;
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', name);
  words.append(make('p', 'adt-loader__label', name), bar, make('span', 'adt-loader__status', status));
  if (action) { const actions = make('div', 'loading-actions'); actions.append(action); words.append(actions); }
  box.append(scene, words);
  void wakeScene(scene);
  return box;
}

// How far it is (0 to 1): the line is as long as the work that is done. `status`: what is on its way.
export function stageProgress(box, share, status) {
  const bar = box.querySelector('.adt-loader__bar'), word = box.querySelector('.adt-loader__status');
  const value = Math.floor(Math.max(0, Math.min(1, share)) * 100);
  bar?.setAttribute('aria-valuenow', String(value)); bar?.style.setProperty('--loading-progress', `${value}%`);
  if (status && word) word.textContent = status;
}

// The place is there: the cover goes over it in a short fade, and `gone` is told when it has.
export function leaveStage(box, gone = () => {}) {
  if (!box?.isConnected) return;
  box.dataset.leaving = '';
  const window = box.ownerDocument?.defaultView, end = () => { box.remove(); gone(); };
  if (window?.setTimeout) window.setTimeout(end, 220); else end();
}
