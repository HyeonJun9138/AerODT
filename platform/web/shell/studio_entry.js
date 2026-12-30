// The AAM planner and independent design pages use their own drawings or scenes.
// Keep their frame alive when a flight or another workspace needs the full host.
import {getJSON, loadStartupEngine, loadStartupStylesheet} from '../startup_resources.js';
import {installSearch} from './command_palette.js';
import {wantedPick} from './flight_lab_link.js';
import {readHomeLanguage} from './home_language.js';
import {openProgram, pageLoading, studioFrame} from './lone_page.js';
import {missionInputs, missionScene} from './mission_start.js';
import {connectWorkspace, studyPages} from './study_pages.js';
import {handheld, HANDHELD} from '/visualization/memory_class.js';
import {researchOpen} from './research_access.js';
import {followHistory, formatRoute, go, parseRoute, recoverPageOnReturn, setNavigator, writeRoute} from './route.js';
import {startWorkspace} from './simulation_workspace.js';
import {loadSolutions} from './solution_client.js';
import {cinemaCatalog, FIRST_PAGE, keepHanded, placeOf, takeHanded} from './solution_entry.js';
import {InterfaceSound} from './sound/interface_sound.js';
import {soundSettingsOf} from './sound/sound_settings.js';
import {flightHeader} from './workspace_loading.js';
import {workspaceLabel} from '../domains/workspace_tasks.js';
import * as cues from '/visualization/sound_cues.js';
import * as look from '/visualization/scene_look.js';

const stop = new AbortController(), {signal} = stop;
let watchTransfers;
export function watchWorkspaceStart(watch) { watchTransfers = watch; }
const loading = pageLoading(document);
const say = (ko, en) => readHomeLanguage() === 'en' ? en : ko;
const pick = id => document.getElementById(id);
const orbit = document.documentElement.dataset.startStudio === 'orbit';
const studies = orbit || document.documentElement.dataset.startStudio === 'studies';
const planning = !studies && import('../../../solutions/aam/flight_simulation/ui/mission/mission_page.js');
if (planning) planning.catch(() => {});
// Only the satellite pages require the 3D engine at launch. Other studies
// load it from their own 3D button. Start the transfer beside the catalogue.
const engine = orbit && Promise.all([loadStartupEngine({document, signal}), loadStartupStylesheet({document, signal})]);
if (engine) engine.catch(() => {});
recoverPageOnReturn(window);
window.addEventListener('pagehide', () => stop.abort(), {once: true});
loading.advance(14, say('서버 연결 중', 'Connecting to the server'));
await startWorkspace(window);
loading.advance(32, say('솔루션 목록 확인 중', 'Checking available solutions'));
const solutions = await loadSolutions(url => getJSON(url, {signal}), {signal});
const catalog = cinemaCatalog(solutions);
const initial = parseRoute(location.hash), place = placeOf(catalog, initial);
const studyAt = (route, next) => route.domain === (orbit ? 'satellite' : 'uam')
  && route.solution === (orbit ? 'orbit_sim' : 'design_analysis') && !route.panel
  && !!route.item && next?.item?.id === route.item && Object.hasOwn(studyPages, next.item.opens);
if (!signal.aborted && (studies ? studyAt(initial, place) : place?.item?.opens === 'flight_plan')) {
  const {solution, item} = place;
  if (orbit) {
    loading.advance(40, say('3D 엔진 준비 중', 'Preparing the 3D engine'));
    await engine;
  }
  const sound = new InterfaceSound({document, window, cues, settings: soundSettingsOf(document)}).start();
  const unwatch = followHistory(studies ? navigate : () => { stop.abort(); location.reload(); }, {window});
  signal.addEventListener('abort', () => { unwatch(); sound.destroy(); }, {once: true});
  installSearch({document, catalog: () => catalog, language: readHomeLanguage, labOpen: researchOpen});
  setNavigator(studies ? navigate : (route, handed) => {
    const address = formatRoute(route);
    try { keepHanded(sessionStorage, address, handed); } catch { /* storage may be disabled */ }
    stop.abort();
    openProgram(address, window);
  });
  const {MissionPage} = studies ? {} : await planning;
  const shell = studioFrame({document, window, solutions: catalog.solutions, onBack: () => go('#/home'),
    keep: handheld() ? HANDHELD.keptStudios : Infinity, pages: studies ? studyPages : {
    flight_plan: host => new MissionPage({document, window, host, language: readHomeLanguage(),
      choice: takeHanded(sessionStorage, FIRST_PAGE.aam) ?? wantedPick(window),
      service: missionInputs(() => catalog, readHomeLanguage(), missionScene(look)),
      startFree: async (task, choice) => {
        const title = task.item.opens === 'vehicle_vdt' ? say('비행 시뮬레이션', 'Flight simulation')
          : workspaceLabel(readHomeLanguage(), task.solution, task.item);
        const host = await openWorkspace({...choice, title, runway: task.item.opens === 'drone_conventional'});
        return host.startFree(task, choice);
      },
      startPlan: async (request, aircraft) => {
        const host = await openWorkspace({preview: aircraft.preview, title: say('계획 비행', 'Planned flight')});
        return host.startPlan(request, aircraft);
      },
    }).start(),
  }});
  shell.root.inert = true;
  writeRoute(studies ? initial : parseRoute(FIRST_PAGE.aam));
  loading.advance(56, orbit ? say('위성 화면 준비 중', 'Preparing the satellite view')
    : studies ? say('설계 자료 준비 중', 'Preparing design data')
    : say('기체와 출발지 확인 중', 'Checking aircraft and departure sites'));
  const opened = shell.open(solution, item, {covered: true, onProgress(share, words) {
    if (share === 1) loading.advance(100, say('준비 완료', 'Ready'));
    else loading.advance(56 + 42 * share, words);
  }});
  let connecting;
  async function navigate(route, handed) {
    const next = placeOf(catalog, route);
    if (!connecting && studyAt(route, next)) {
      writeRoute(route);
      return shell.open(next.solution, next.item);
    }
    const open = await openWorkspace(null, route);
    if (!signal.aborted) return open(route, handed);
  }
  async function openWorkspace(header, destination) {
    // A repeated mission can ask to start from within MissionPage.start().
    await opened;
    if (signal.aborted) throw signal.reason;
    if (connecting) return connecting;
    const done = header ? flightHeader(pick('loading-title'), header) : undefined;
    return connecting = connectWorkspace({shell, solutions, sound, destination, detach() {
      unwatch();
      shell.detachFrame();
    }}, loadMap, signal).finally(done);
  }
  await opened;
  if (!signal.aborted) loading.close(shell);
} else if (!signal.aborted) {
  writeRoute({view: 'home'});
  location.reload();
}

async function loadMap() {
  const root = pick('loading'), retry = pick('retry');
  root.hidden = false;
  root.dataset.phase = 'loading';
  root.setAttribute('aria-busy', 'true');
  const bar = pick('loading-progress');
  bar.removeAttribute('aria-valuenow');
  bar.removeAttribute('data-percent');
  bar.style.setProperty('--loading-progress', '0%');
  pick('loading-step').textContent = studies ? say('작업 화면 불러오는 중', 'Loading the workspace')
    : say('비행 화면 준비 중', 'Preparing flight view');
  retry.onclick = () => location.reload();
  const panels = pick('map-panel-styles');
  panels.after(panels.content);
  for (const link of document.head.querySelectorAll('link[data-flight-style]')) link.rel = 'stylesheet';
  document.head.append(pick('globe-preloads').content);
  const finish = watchTransfers?.();
  try {
    await import('../app.js');
  } catch (error) {
    root.dataset.phase = 'error';
    root.setAttribute('aria-busy', 'false');
    pick('loading-step').textContent = studies ? say('작업 화면 준비 실패', 'Could not open the workspace')
      : say('비행 화면 준비 실패', 'Could not prepare the flight view');
    retry.hidden = false;
    throw error;
  } finally {
    finish?.();
  }
}
