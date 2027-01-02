// A visit beginning at the picker has no scene. Keep the workspace and account
// checks, but let the chosen address start its own renderer, streams and panels.
import {LoadingScreen} from '../loading_screen.js';
import {getJSON} from '../startup_resources.js';
import {Home} from './home.js';
import {HomeTransitions, motionAllowed} from './home_transitions.js';
import {glideOver} from './scenes/scene.js';
import {readHomeLanguage} from './home_language.js';
import {FIRST_PAGE, cinemaCatalog, keepHanded, placeOf} from './solution_entry.js';
import {loadSolutions} from './solution_client.js';
import {followHistory, formatRoute, parseRoute, recoverPageOnReturn, setNavigator, writeRoute} from './route.js';
import {startWorkspace} from './simulation_workspace.js';
import {installSearch} from './command_palette.js';
import {researchOpen} from './research_access.js';
import {InterfaceSound} from './sound/interface_sound.js';
import {soundSettingsOf} from './sound/sound_settings.js';
import * as cues from '/visualization/sound_cues.js';

const pick = id => document.getElementById(id);
const cinema = document.documentElement.dataset.startStudio === 'cinema';
// Import in parallel with the connection check, only after a Cinema choice.
const parts = cinema && Promise.all([import('./lone_page.js'), import('../../../solutions/cinema/studio/ui/entry.js')]);
if (parts) parts.catch(() => {});
const loading = new LoadingScreen({root: pick('loading'), progress: pick('loading-progress'),
  status: pick('loading-step'), retry: pick('retry')});
const transitions = new HomeTransitions({document});
const stop = new AbortController(), {signal} = stop;
const say = (ko, en) => readHomeLanguage() === 'en' ? en : ko;
const advance = (value, text) => { loading.paint(value, value); loading.setStatus(text); };
const leave = (address, handed) => {
  try { keepHanded(window.sessionStorage, address, handed); } catch { /* storage may be disabled */ }
  history.pushState(null, '', address);
  location.reload();
};
recoverPageOnReturn(window);
window.addEventListener('pagehide', () => {
  stop.abort();
  transitions.destroy();
  loading.destroy();
}, {once: true});
pick('retry').onclick = () => location.reload();
advance(cinema ? 10 : 25, say('서버 연결 중', 'Connecting to the server'));
await startWorkspace(window);
if (!signal.aborted) {
  advance(cinema ? 20 : 52, say('솔루션 목록 확인 중', 'Checking available solutions'));
  const sound = new InterfaceSound({document, window, cues, settings: soundSettingsOf(document)}).start();
  let shell = null;
  const resume = () => {
    writeRoute(parseRoute(FIRST_PAGE.cinema));
    shell.asleep = false;
    shell.opened.get('model_gallery')?.studio?.activate?.();
    shell.focusPage();
  };
  const home = new Home({root: pick('home'), document, window,
    loadCatalog: async () => cinemaCatalog(await loadSolutions(url => getJSON(url, {signal}), {signal})),
    running: () => shell?.isOpen ? {id: 'cinema', text: ''} : null, resume,
    reopen: id => FIRST_PAGE[id], leave});
  const showHome = () => {
    if (shell?.isOpen) {
      shell.asleep = true;
      shell.opened.get('model_gallery')?.studio?.deactivate?.();
    }
    writeRoute({view: 'home'});
    home.show();
  };
  const navigate = (route, handed, historyChange = false) => {
    if (route.view === 'home' && !route.domain) return showHome();
    if (shell?.isOpen && placeOf(home.catalog, route)?.item?.opens === 'model_gallery') {
      home.close();
      return resume();
    }
    if (historyChange) return location.reload();
    leave(formatRoute(route), handed);
  };
  const unwatch = followHistory(route => navigate(route, null, true), {window});
  setNavigator(navigate);
  installSearch({document, catalog: () => home.catalog, language: () => home.language, labOpen: researchOpen});
  window.addEventListener('pagehide', () => { unwatch(); sound.destroy(); home.destroy(); }, {once: true});
  const ready = home.ready.then(() => glideOver(document));
  const catalog = await home.load();
  const place = cinema && placeOf(catalog, parseRoute(location.hash));
  if (!signal.aborted && place?.item?.opens === 'model_gallery') {
    advance(30, say('3D 엔진 준비 중', 'Preparing the 3D engine'));
    const [{studioFrame}, {openGallery}] = await parts;
    if (!signal.aborted) {
      const {solution, item} = place;
      shell = studioFrame({document, window, solutions: catalog.solutions, onBack: showHome, pages: {
        model_gallery: host => openGallery({document, window, host, item, sidebar: shell.sidebar()}),
      }});
      shell.root.inert = true;
      const studio = await shell.open(solution, item, {covered: true, onProgress: (share, label) => {
        advance(40 + 55 * share, label || say('촬영 화면 준비 중', 'Preparing Cinema'));
      }});
      const rendered = studio && await studio.firstView !== false;
      if (!signal.aborted) {
        if (rendered) {
          advance(96, say('첫 화면 그리는 중', 'Drawing the first view'));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        writeRoute(parseRoute(FIRST_PAGE.cinema));
        loading.finish(rendered ? 100 : loading.shown, rendered ? say('준비 완료', 'Ready') : say('화면 준비 실패', 'Could not prepare the view'), {
          until: ready, reducedMotion: !motionAllowed(document), holdMs: 0,
          onLeave: () => transitions.arrive(() => { shell.root.inert = false; shell.focusPage(); }),
        });
      }
    }
  } else if (!signal.aborted) {
    advance(86, say('솔루션 화면 준비 중', 'Preparing the picker'));
    loading.finish(catalog ? 100 : 86, catalog ? say('준비 완료', 'Ready') : home.words.catalogError, {
      until: ready, reducedMotion: !motionAllowed(document), holdMs: 0,
      onLeave: () => transitions.arrive(showHome),
    });
  }
}
