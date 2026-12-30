// Where an address leads, and what is carried over a reload into another solution (2026-12-30, docs/adr/20261230_gui_v3.md).
//
// Every way into a page is an address: a card of home, the sidebar, the search, a bookmark, the browser's back. This says
// which solution and which of its pages the address stands for; opening it is the program's (app.js openPlace).
import {cinemaCatalog, isAam, oldCollection, partOf} from './home_domain.js';
import {SOLUTIONS} from './home.js';
import {parseRoute} from './route.js';
import {LAB_LIST} from '../domains/workspace_tasks.js';

export {cinemaCatalog};
// The page a card of home opens.
export const FIRST_PAGE = Object.freeze({aam: '#/uam/flight_map/plan', satellite: '#/satellite/satellite_observation', cinema: '#/library/cinema/viewer'});
export const itemsOf = solution => (solution?.stages ?? []).flatMap(stage => stage.items ?? []);

const OPEN = new Set(['ready', 'needs_link']);
// {solution, item, panel}: the page an address opens, or null where it names none (home then). `item` is null for a
// solution that is the map itself (위성 모니터링). An address that names only a solution, or a page this installation does
// not have, opens the first page there is.
export function placeOf(catalog, route, can = () => true) {
  const all = catalog?.solutions ?? [], at = (domain, id) => all.find(entry => entry.domain === domain && entry.id === id && OPEN.has(entry.state)) ?? null;
  if (!route?.domain) return null;
  const cinema = route.domain === 'cinema' || oldCollection(route.domain, route.solution);
  const solution = (cinema ? at('library', 'cinema') : null) ?? (route.solution ? at(route.domain, route.solution) : null);
  if (!solution) {
    const id = isAam(route.domain) ? 'aam' : route.domain === 'library' ? 'cinema' : route.domain, first = FIRST_PAGE[id] && parseRoute(FIRST_PAGE[id]);
    return first && !(first.domain === route.domain && first.solution === route.solution) ? placeOf(catalog, first, can) : null;
  }
  if (solution.entry === 'workspace') return {solution, item: null, panel: undefined};
  // 연구실 without a room is its list.
  if (solution.id === 'flight_lab' && !route.item && can(LAB_LIST)) return {solution, item: LAB_LIST, panel: undefined};
  const ready = itemsOf(solution).filter(item => item.state === 'ready' && can(item));
  const named = ready.find(item => item.id === route.item), item = named ?? ready.find(entry => entry.id === solution.default_mode) ?? ready[0];
  return item ? {solution, item, panel: named ? route.panel : undefined} : null;
}
// The card of home a page belongs to.
export const solutionAt = place => { const part = place ? partOf(place.solution, place.item) : null; return SOLUTIONS.find(item => item.parts.includes(part))?.id ?? (part ? 'aam' : null); };

// A choice made in one solution for a page of another (an aircraft found by the search while Satellite is open): the
// program is loaded anew there, and the choice waits for it in this tab, for one page and half a minute.
const KEY = 'aerodt.handed.v1', FRESH_MS = 30000;
export function keepHanded(storage, address, handed, now = Date.now()) {
  try { if (handed) storage.setItem(KEY, JSON.stringify({address, handed, at: now})); else storage.removeItem(KEY); return true; } catch { return false; }
}
export function takeHanded(storage, address, now = Date.now()) {
  try {
    const kept = JSON.parse(storage.getItem(KEY) ?? 'null'); storage.removeItem(KEY);
    return kept && kept.address === address && now - kept.at >= 0 && now - kept.at < FRESH_MS ? kept.handed : null;
  } catch { return null; }
}
