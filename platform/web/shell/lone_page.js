// The frame of a page that runs by itself at its own address, without the map and the home (aircraft_analysis/ui/entry.js,
// comm_studio/entry.js): the same sidebar, search and credits as in the program. Another page loads the program there.
import {AppSidebar} from './app_sidebar.js';
import {installSearch} from './command_palette.js';
import {readHomeLanguage} from './home_language.js';
import {carryResearch, researchOpen} from './research_access.js';
import {followHistory, formatRoute, setNavigator} from './route.js';
import {StudioShell} from './studio_shell.js';
import {LoadingScreen} from '../loading_screen.js';
import {paintArrival} from './home_transitions.js';

// Direct links have the startup bar. A card may cover it with its artwork.
// Update both so the same stage survives a slow start or a missing picture.
export function pageLoading(document) {
  const find=id=>document.getElementById(id);
  const root=find('loading'), cover=document.querySelector('.domain-arrival[data-arrival-page]');
  const status=cover?.querySelector('.domain-arrival__status');
  const screen=new LoadingScreen({root,progress:find('loading-progress'),status:find('loading-step'),retry:find('retry')});
  if(status){cover.removeAttribute('aria-hidden');status.setAttribute('role','status');}
  return {
    root,cover,
    advance(value,message){
      if(screen.disposed||!Number.isFinite(value)||value<screen.shown)return;
      screen.paint(value,value);
      paintArrival(cover,value);
      if(message){
        screen.setStatus(message);
        if(status)status.textContent=message;
      }
    },
    close(shell){
      screen.destroy();
      root.hidden=true;
      root.dataset.phase='ready';
      root.setAttribute('aria-busy','false');
      cover?.remove();
      shell.root.inert=false;
      shell.focusPage();
    },
  };
}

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
export function studioFrame({document, window, solutions, pages, onSelect, onBack, keep}) {
  let sidebar = null;
  // The map's own controls stay in the document, without a map: out of sight and out of the way of the keyboard (shell.css).
  document.documentElement?.toggleAttribute?.('data-map-under', true);
  const shell = new StudioShell({document, root: document.getElementById('studio-shell'), pages, onSelect, onBack, keep, sidebar: () => sidebar,
    onOpen: (solution, item, panel) => sidebar.show({surface: 'studio', solution, item, panel})});
  sidebar = new AppSidebar({document, window, catalog: () => ({solutions})}).mount();
  const close = () => {shell.destroy(); sidebar.destroy();};
  window.addEventListener('pagehide', close, {once: true});
  // A planner can continue in the full workspace without rebuilding its form.
  shell.detachFrame = () => {
    window.removeEventListener('pagehide', close);
    sidebar.destroy();
    delete shell.detachFrame;
  };
  return shell;
}

export function lonePage({document, window, solutions, pages, onSelect}) {
  const shell = studioFrame({document, window, solutions, pages, onSelect});
  installSearch({document, catalog: () => ({solutions}), language: readHomeLanguage, labOpen: researchOpen});
  setNavigator(route => openProgram(formatRoute(route), window));
  // The browser's back, and an address typed over this one: what stands there now is loaded.
  followHistory(() => reopen(window.location.hash, window.history, window.location), {window});
  return shell;
}
