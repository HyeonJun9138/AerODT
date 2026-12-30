// The one small menu behind the gear, at the foot of the sidebar and at the upper right of home: settings, the theme, the
// language, the shortcut, the updates, the sources of what is shown, and the account. Until 2026-12-30 these stood on
// eleven places (a theme button on every bar, four rows under the sidebar, a sound popover, three icons on home).
import {openMenu} from '../design_system/parts.js';
import {currentTheme, followDeviceTheme, toggleTheme} from '../design_system/theme.js';
import {readHomeLanguage, setLanguage} from './home_language.js';
import {installOf, openInstall} from './install_window.js';
import {researchKnown} from './research_access.js';
import {go} from './route.js';
import {openSettings} from './settings_window.js';
import {updatesKnown} from './update_list.js';
import {fullScreenOf} from './full_screen.js';

// Made with the page: the first press of a visit may take the whole screen again, and the device may turn dark.
if (globalThis.document?.defaultView) { fullScreenOf(globalThis.document); followDeviceTheme(); }

let account = null;
// Who is signed in: {name, initial, monitor} or null where the program runs without a sign-in. Asked once.
export function accountName({window = globalThis.window, fetch = window?.fetch?.bind(window)} = {}) {
  if (!window?.aerodtHosted) return Promise.resolve(null);
  return account ??= fetch('/api/v1/host/session', {cache: 'no-store'}).then(async reply => {
    if (!reply.ok) return null;
    const {username, monitor} = await reply.json(), name = String(username ?? '').split('@')[0].trim();
    return name ? {name, initial: [...name][0].toUpperCase(), monitor: Boolean(monitor)} : null;
  }).catch(() => null);
}
// Signing out is the server's own form (hosting): a press of it, not a request of the page.
function signOut(document) {
  const form = document.createElement('form');
  form.method = 'post'; form.action = '/account/logout'; form.hidden = true;
  document.body.append(form); form.submit();
}

// `credits`: opens the sources of the page in sight, given by the pages that show any.
export function openAccountMenu(anchor, {document = anchor.ownerDocument, credits = null, align = 'start', side = 'below'} = {}) {
  const window = document.defaultView, en = readHomeLanguage() === 'en', say = (ko, english) => en ? english : ko, light = currentTheme(document) === 'light';
  const install = installOf(document), hosted = Boolean(window.aerodtHosted), tab = path => window.open(path, '_blank', 'noopener');
  const menu = openMenu(anchor, [
    {icon: 'gear', label: say('설정', 'Settings'), press: () => void openSettings()},
    {icon: light ? 'moon' : 'sun', label: light ? say('어두운 화면', 'Dark') : say('밝은 화면', 'Light'), press: () => toggleTheme({document})},
    {icon: 'globe', label: en ? '한국어' : 'English', press: () => setLanguage(en ? 'ko' : 'en', {document})},
    'rule',
    install.kind && {icon: 'add_home', label: install.label(en ? 'en' : 'ko'), press: () => void openInstall(document)},
    updatesKnown(document) && {icon: 'history', label: say('업데이트 내역', 'Updates'), press: () => openSettings('about')},
    credits && {icon: 'info', label: say('출처', 'Credits'), press: credits},
    // Once opened in this browser, 연구실 stands in the sidebar.
    !researchKnown() && {icon: 'lab', label: say('연구실', 'Research Lab'), press: () => void go('#/uam/flight_lab')},
    hosted && 'rule',
    hosted && {icon: 'people', label: say('내 계정', 'Account'), press: () => tab('/account')},
    window.aerodtMonitor && {icon: 'monitor', label: say('접속 현황', 'Connections'), press: () => tab('/account/monitor')},
    hosted && {icon: 'power', label: say('로그아웃', 'Sign out'), press: () => signOut(document)},
  ].filter(Boolean), {label: say('메뉴', 'Menu'), align, side});
  // A language is named in itself, whatever the page is shown in.
  menu?.root.children[2].setAttribute('data-language', 'keep');
  return menu;
}
