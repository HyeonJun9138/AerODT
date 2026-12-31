import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDocument, settle} from './page_dom.mjs';
import {guardPage} from '../../../platform/web/shell/leave_guard.js';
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

test('only the final history entry opens when several fragment changes arrive together', async () => {
  const window = browser(), opened = [];
  const navigate = hash => {
    window.history.pushState(null, '', hash);
    window.history.go(0);
  };
  const stop = followHistory(route => {opened.push(route.view === 'home' ? 'home' : route.item ?? route.solution);}, {window});
  navigate('#/uam/flight_design');
  navigate('#/satellite/orbit_sim/orbit');
  navigate('#/home');
  await Promise.resolve();
  assert.deepEqual(opened, ['home']);
  navigate('#/uam/flight_map/records');
  await Promise.resolve();
  assert.deepEqual(opened, ['home', 'records'], 'a later step is its own navigation');
  stop();
});

test('an obsolete location or released listener cannot start a late navigation', async () => {
  const window = browser(), opened = [];
  const stop = followHistory(route => {opened.push(route.item);}, {window});
  window.history.pushState(null, '', '#/uam/flight_map/records');
  window.history.go(0);
  window.history.replaceState(null, '', '#/home');
  await Promise.resolve();
  assert.deepEqual(opened, []);
  window.history.pushState(null, '', '#/uam/flight_map/plan');
  window.history.go(0);
  stop();
  await Promise.resolve();
  assert.deepEqual(opened, []);
});

test('a coalesced history step still asks before leaving unsaved work and honours cancel', async () => {
  const window = browser(), opened = [], owner = {};
  const stop = followHistory(route => {opened.push(route.item);}, {window});
  let refused = 0, asked = 0;
  guardPage(owner, () => {
    asked++;
    return {title: 'Leave?', action: 'Leave', cancel: 'Keep', stay: () => {refused++;}};
  });
  try {
    window.history.pushState(null, '', '#/uam/flight_map/records');
    window.history.go(0);
    window.history.pushState(null, '', '#/uam/flight_design');
    window.history.go(0);
    await settle();
    assert.equal(asked, 1);
    window.document.body.querySelector('dialog button').click();
    await settle();
    assert.equal(refused, 1);
    assert.deepEqual(opened, []);
    window.history.pushState(null, '', '#/uam/flight_map/plan');
    window.history.go(0);
    await settle();
    assert.equal(asked, 2);
    window.document.body.querySelectorAll('dialog button')[1].click();
    await settle();
    assert.deepEqual(opened, ['plan']);
  } finally {
    guardPage(owner, null);
    stop();
  }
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
