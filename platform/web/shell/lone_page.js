// The frame of a page that runs by itself at its own address, without the map and the home (aircraft_analysis/ui/entry.js,
// comm_studio/entry.js): the same sidebar, search and credits as in the program. Another page loads the program there.
import {AppSidebar} from './app_sidebar.js';
import {installSearch} from './command_palette.js';
import {readHomeLanguage} from './home_language.js';
import {carryResearch, researchOpen} from './research_access.js';
import {followHistory, formatRoute, setNavigator} from './route.js';
import {StudioShell} from './studio_shell.js';

// The open 연구실 stays open on the way, this once.
export function openProgram(address, {history = globalThis.history, location = globalThis.location} = {}) {
  history.pushState(null, '', address);
  reopen(address, history, location);
}
function reopen(address, history, location) {
  if (researchOpen()) carryResearch(history, address);
  location.reload();
}
// solutions: the catalogue. Returns the shell; it has the sidebar and goes with the page.
export function lonePage({document, window, solutions, pages, onSelect = () => {}}) {
  let sidebar = null;
  // The map's own controls stay in the document, without a map: out of sight and out of the way of the keyboard (shell.css).
  document.documentElement?.toggleAttribute?.('data-map-under', true);
  const shell = new StudioShell({document, root: document.getElementById('studio-shell'), pages, onSelect, sidebar: () => sidebar,
    onOpen: (solution, item, panel) => sidebar.show({surface: 'studio', solution, item, panel})});
  sidebar = new AppSidebar({document, window, catalog: () => ({solutions})}).mount();
  installSearch({document, catalog: () => ({solutions}), language: readHomeLanguage, labOpen: researchOpen});
  setNavigator(route => openProgram(formatRoute(route), window));
  // The browser's back, and an address typed over this one: what stands there now is loaded.
  followHistory(() => reopen(window.location.hash, window.history, window.location), {window});
  window.addEventListener('pagehide', () => {shell.destroy(); sidebar.destroy();}, {once: true});
  return shell;
}
