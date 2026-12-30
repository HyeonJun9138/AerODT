import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDocument} from './page_dom.mjs';
import {beginStep, followHistory, writeRoute} from '../../../platform/web/shell/route.js';
import {flightLog, forgetFlight, rememberFlight} from '../../../solutions/aam/flight_simulation/ui/mission/flight_log.js';

// A browser's history: each step keeps its state and address, and back or forward answers with popstate.
function browser() {
  const rows = [{state: null, hash: '#/uam/flight_map/plan'}], heard = [];
  let at = 0;
  const window = {document: pageDocument(), addEventListener: (type, run) => type === 'popstate' && heard.push(run), removeEventListener() {},
    location: {get hash() {return rows[at].hash;}},
    history: {get state() {return rows[at].state;}, replaceState(state, _, hash) {rows[at] = {state, hash};},
      pushState(state, _, hash) {rows.splice(at + 1); rows.push({state, hash}); at++;},
      go(by) {at = Math.min(rows.length - 1, Math.max(0, at + by)); for (const run of heard) run();}}};
  return window;
}

test('one press of back leaves a flight, and the page it went back to is not there twice', async () => {
  const window = browser(), opened = [], page = item => ({view: 'workspace', domain: 'uam', solution: 'flight_map', item});
  followHistory(async route => {opened.push(route.item);}, {window});
  const settled = () => new Promise(done => setTimeout(done, 5));
  writeRoute(page('plan'), window);
  beginStep(); writeRoute(page('records'), window);
  // 다시 보기: a flight is a step of its own.
  beginStep(); writeRoute(page('flight'), window);
  window.history.go(-1); await settled();
  assert.deepEqual(opened, ['records']);
  // Left by its own button the flight becomes the page it went back to, which stands before it already.
  beginStep(); writeRoute(page('flight'), window); writeRoute(page('records'), window);
  window.history.go(-1); await settled();
  assert.deepEqual(opened, ['records', 'plan'], 'not the records once more');
});

test('a flight deleted from the server is forgotten here too', () => {
  const kept = new Map(), window = {localStorage: {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value)}};
  const flight = {way: 'plan', control: 'auto', modelId: 'kp2a', name: 'KP-2A', from: 'vertiport_vp002', to: 'vertiport_vp001', passengers: 0, seconds: 799, metres: 15100, battery: 79, end: 'landed'};
  rememberFlight({...flight, at: 1000, runId: 'a'}, window); rememberFlight({...flight, at: 2000, runId: null}, window); rememberFlight({...flight, at: 3000, runId: null}, window);
  forgetFlight({runId: 'a'}, window);
  assert.deepEqual(flightLog(window).map(row => row.at).sort(), [2000, 3000]);
  forgetFlight({at: 2000, runId: null}, window);
  assert.deepEqual(flightLog(window).map(row => row.at), [3000], 'flights without a run are not one another');
});
