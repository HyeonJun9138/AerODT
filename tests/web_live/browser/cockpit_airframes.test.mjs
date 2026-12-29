// The propulsion pages are drawn from each aircraft's own numbers: these are the vehicle packages' numbers, read here from
// the packages themselves, so a package that is retuned without its display is caught.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument as document} from './fake_dom.mjs';
import {AIRFRAMES, airframeFor} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_airframes.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {CockpitFascia} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_fascia.js';
import {glassAction} from '../../../visualization/web/cockpit_keys.js';

const AIR = '../../../models/packages/vehicles/air/';
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const number = (text, name) => Number(new RegExp(name + '\\s*=\\s*([\\d.]+)').exec(text)[1]);
const stations = text => [...(/stations\{\{([\s\S]*?)\}\};/.exec(text)[1] + '}').matchAll(/\{(-?[\d.]+), ?(-?[\d.]+), ?(-?[\d.]+)\}/g)]
  .map(match => [+match[1], +match[2]]);
const near = (a, b, message, room = 1e-9) => assert.ok(Math.abs(a - b) <= room, `${message}: ${a} against ${b}`);

test('the two numbered tiltrotors stand their rotors where their packages do, at the same full speed and schedule', () => {
  for (const [id, path] of [['joby_s4', 'joby_tiltrotor_uam/0.1.0/joby_tiltrotor_config.hpp'], ['amvlab_evtol', 'amvlab_tiltrotor_uam/0.1.0/amvlab_tiltrotor_config.hpp']]) {
    const text = file(AIR + path), craft = AIRFRAMES[id], hinges = stations(text);
    assert.equal(craft.rotors.length, hinges.length, id);
    craft.rotors.forEach((rotor, i) => {near(rotor.x, hinges[i][1], `${id} ${rotor.id} x`); near(-rotor.y, hinges[i][0], `${id} ${rotor.id} y`);});
    near(craft.maxRpm, number(text, 'rotor\\.max_rpm'), id);
    near(craft.schedule.start, number(text, 'transition_start_speed_mps'), id);
    near(craft.schedule.full, number(text, 'full_tilt_speed_mps'), id);
  }
});

test('the KP-2A has the values of its flight model, and only its front pair tilts', () => {
  const text = file(AIR + 'kp2a_tiltrotor_uam/0.1.0/kp2a_vdt_values.hpp'), craft = AIRFRAMES.kp2a;
  near(craft.diameter, number(text, 'kRotorDiameterM'), 'diameter');
  near(craft.maxRpm, number(text, 'kRotorMaxRpm'), 'rpm');
  near(craft.schedule.start, number(text, 'kTransitionStartMps'), 'start');
  near(craft.schedule.full, number(text, 'kFullTiltMps'), 'full');
  assert.deepEqual(craft.tilting.map(rotor => rotor.label), ['FL', 'FR']);
  assert.equal(AIRFRAMES.kp2a_skid, craft);
});

test('the VoloCity has its eighteen rotors in their places and none of them tilts', () => {
  const spec = JSON.parse(file(AIR + 'multirotor/volocity/volocity_spec.json')), craft = AIRFRAMES.volocity;
  assert.deepEqual(craft.rotors.map(rotor => rotor.id), spec.rotors.map(rotor => rotor.id));
  craft.rotors.forEach((rotor, i) => {
    near(rotor.x, spec.rotors[i].y_m, rotor.id + ' x', .02);
    near(-rotor.y, spec.rotors[i].x_m, rotor.id + ' y', .02);
  });
  near(craft.diameter, spec.rotors[0].diameter_m, 'diameter');
  near(craft.maxRpm, JSON.parse(file(AIR + 'multirotor/volocity/airframe.json')).top_rpm ?? craft.maxRpm, 'rpm', 1);
  assert.deepEqual([craft.tilting.length, craft.schedule], [0, null]);
});

test('a packet names its airframe, and an unknown one is not taken for another', () => {
  assert.equal(airframeFor(null, {airframe: 'vtol-octo-tiltrotor'}), AIRFRAMES.amvlab_evtol);
  assert.equal(airframeFor(null, {airframe: 'something-new'}), null);
  assert.equal(airframeFor('volocity', {airframe: 'vtol-octo-tiltrotor'}), AIRFRAMES.volocity, 'the aircraft drawn comes first');
});

const cabin = id => JSON.parse(file(`../../../models/visual_assets/aircraft/civilian/${id}/asset.json`)).cockpit;
function rig(id) {
  const panel = new CockpitPanel({document}), profile = cabin(id);
  const fascia = panel.hardware = new CockpitFascia(panel, {}, () => {});
  panel.open(); panel.setCabin(profile, id); fascia.mount(profile);
  return {panel, fascia};
}

test('every aircraft gets a dial for each of its rotors, and TILT only where a rotor tilts', () => {
  for (const [id, rotors, tilting] of [['kp2a', 4, 2], ['joby_s4', 6, 6], ['amvlab_evtol', 8, 8], ['projectairsim_airtaxi', 4, 4], ['volocity', 18, 0]]) {
    const {panel, fascia} = rig(id), system = panel.propulsion;
    assert.equal(system.enabled, true, id);
    assert.equal([...system.views.epu.g.walk()].filter(node => node.getAttribute('data-shaft')).length, rotors, id);
    assert.equal(system.craft.tilting.length, tilting, id);
    system.select('tilt');
    assert.equal(system.page, tilting ? 'tilt' : 'epu', id);
    assert.equal(Boolean(system.buttons.tilt.hidden), !tilting, id);
    panel.update({entity: {entity_id: 'a', orientation_source: 'attitude'}, telemetry: {tilt_deg: tilting ? 10 : undefined}}, 1000);
    fascia.refresh?.();
    assert.equal(Boolean(panel.systemRows.tilt.hidden), !tilting, id);
    if (fascia.keys?.tilt) assert.equal(Boolean(fascia.keys.tilt.hidden), !tilting, id + ' panel switch');
    panel.destroy();
  }
});

test('a tap on the glass steps over the tilt page of an aircraft without tilt', () => {
  assert.equal(glassAction('system', {page: 'epu', tilt: false}), 'batt');
  assert.equal(glassAction('system', {page: 'epu'}), 'tilt');
  assert.equal(glassAction('console', {tilt: false}), 'epu');
});
