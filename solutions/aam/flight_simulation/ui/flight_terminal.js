// Through the terminal building of a vertiport from a flight room. No operating day belongs to a flight room: the visit
// walks the installed building in the room's own viewer, and leaves the aircraft and the other pilots with their owner.
import * as parts from '../../../../platform/web/design_system/parts.js';

// How near a vertiport stands whose building can be entered (m from the eye).
const NEAR_M = 1500;

const terminalOf = (layer, id) => {
  const record = layer?.records.get(id);
  return record?.layout?.terminal?.plan && Number.isFinite(layer.deckTop(id)) ? record : null;
};
const walkInside = studio => studio.text('실내 보기', 'Walk inside');

// Why the building cannot be entered just now, or ''.
function held(studio) {
  if (studio.media.recorder || studio.sight.recorder) return studio.text('녹화 중', 'Recording');
  if (studio.automaticTest) return studio.text('자동 시험 중', 'Automatic test');
  if (studio.socket && !studio.running) return studio.text('비행 준비 중', 'Getting ready');
  return '';
}

// The last row of 시점: the building of the vertiport beside the flight. Null where there is none.
export function terminalRow(studio) {
  const ports = studio.scene?.vertiports, near = ports?.nearest(studio.scene.map.camera.positionWC);
  if (!near || near.distance > NEAR_M || !terminalOf(ports.layers[0], near.id)) return null;
  const reason = held(studio);
  return {icon: 'building', label: walkInside(studio), disabled: Boolean(reason), reason, press: () => void enter(studio, near.id)};
}

// A press on a deck: the word over the strip names the vertiport and offers its building for a moment. The room takes
// presses on its field on their way down and lets none through to the canvas (bindViewInput): this listens beside it.
export function bindFlightTerminal(studio, signal) {
  const {scene} = studio, layer = scene.vertiports?.layers[0], canvas = scene.map?.canvas;
  if (!layer || !canvas) return;
  const field = studio.panel.map, options = {signal, capture: true};
  let down = null, withdraw = () => {};
  field.addEventListener('pointerdown', event => {
    down = event.button === 0 && event.isPrimary ? event : null;
    withdraw();
  }, options);
  field.addEventListener('pointercancel', () => {down = null;}, options);
  field.addEventListener('pointerup', event => {
    const start = down;
    down = null;
    if (start?.pointerId !== event.pointerId || Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) > 5
      || studio.terminalWalk?.active || studio.view === 'pilot' || studio.view === 'fpv' || held(studio)) return;
    const box = canvas.getBoundingClientRect(), at = new scene.C.Cartesian2(event.clientX - box.left, event.clientY - box.top);
    const record = terminalOf(layer, (layer.floorUnder(scene.map.camera.getPickRay(at)) ?? layer.pick(scene.map.scene.pick(at)))?.id);
    if (record) withdraw = studio.offer(studio.label(record), {label: walkInside(studio), icon: 'building', press: () => void enter(studio, record.id)});
  }, options);
}

// A pause is a toggle on the flight's line: it is sent once, the state that comes back is waited for, and going on is left
// to the pilot. Without an answer the room stays as it is.
function pauseFlight(studio, signal) {
  if (!studio.running || studio.state.paused) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = paused => {
      studio.window.clearTimeout(timer);
      signal.removeEventListener('abort', end);
      studio.terminalPaused = null;
      resolve(paused);
    };
    const end = () => finish(false), timer = studio.window.setTimeout(end, 3500);
    signal.addEventListener('abort', end, {once: true});
    studio.terminalPaused = () => finish(true);
    studio.action('pause');
  });
}

async function enter(studio, id) {
  if (studio.enteringTerminal || studio.terminalWalk?.active || !studio.active) return;
  const {scene, events: {signal}} = studio, {map: viewer, vertiports: ports} = scene, layer = ports.layers[0];
  studio.enteringTerminal = true;
  try {
    const {openTerminal} = await import('/visualization/terminal_walk/visit.js');
    if (signal.aborted) return;
    studio.releaseKeys();
    if (!await pauseFlight(studio, signal) || studio.running && !studio.state.paused) {
      if (studio.active) studio.say(studio.text('일시정지 응답 없음', 'No answer to the pause'), true);
      return;
    }
    if (signal.aborted) return;
    // Names and corridors are drawn past walls: they stay outside, and come back as they were.
    const record = layer.records.get(id), [world] = ports.worlds, marks = {...world.display};
    const outside = () => {if (!ports.closed) world.setDisplay(marks);};
    const visit = await openTerminal({C: scene.C, viewer, layer, id, parts, language: studio.language, signal,
      translate: name => name === record.name ? studio.label(record) : name,
      drawFrame: () => {ports.drawFacilities(0, studio.window.performance.now()); viewer.resize(); viewer.render();},
      // The strip goes on saying 일시정지: the pilot takes the flight up again.
      onClose: () => {studio.terminalWalk = null; studio.lastViewInput = studio.window.performance.now(); outside();}});
    if (visit?.active) {
      studio.terminalWalk = visit;
      world.setDisplay({routes: false, portLabels: false, routeLabels: false});
    } else if (!signal.aborted) studio.say(studio.text('실내 없음', 'No interior'));
  } catch (error) {
    if (!signal.aborted) studio.fail(error, studio.text('실내 열기 실패', 'Could not open the interior'));
  } finally {studio.enteringTerminal = false;}
}
