// 바로가기 만들기, 홈 화면에 추가: one press where the browser does it by itself, one window with the presses where they are
// the visitor's own to make (home_install.js says which). The page's one HomeInstall is made as this file is read: a
// browser makes its offer once, soon after the page has loaded.
import {dialogWindow} from '../design_system/parts.js';
import {attachStyle} from './attach_style.js';
import {readHomeLanguage} from './home_language.js';
import {HomeInstall} from './home_install.js';
import {guideNodes} from './install_guide.js';

const pages = new WeakMap();
export function installOf(document = globalThis.document) {
  if (!pages.has(document)) pages.set(document, new HomeInstall({window: document.defaultView, document}));
  return pages.get(document);
}
export async function openInstall(document = globalThis.document) {
  const install = installOf(document), language = readHomeLanguage() === 'en' ? 'en' : 'ko', sheet = install.sheet(language);
  if (!sheet) return install.start();
  await attachStyle(document, new URL('./windows.css', import.meta.url));
  const window = dialogWindow(document, {title: sheet.title, width: '440px', className: 'install-window', onClose: () => window.root.remove()});
  window.body.append(...guideNodes(document, sheet, {prefix: 'install', title: false, icon: '/static/branding/app-icon-192.png',
    classes: {start: 'adt-btn adt-btn--primary', link: 'adt-btn adt-btn--soft'}, onStart: () => { window.close(); void install.start(); }}));
  window.open();
  return 'steps';
}
if (globalThis.document?.defaultView) installOf(globalThis.document);
