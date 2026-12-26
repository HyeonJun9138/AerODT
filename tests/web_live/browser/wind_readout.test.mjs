// The weather and wind panel of the flight rooms. In gusts every reading changes several times a second: each keeps
// the room of its longest form, so the panel never changes size (2026-12-17 user request "고정크기").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fakeDocument} from './fake_dom.mjs';

const repo = new URL('../../../', import.meta.url);
registerHooks({resolve(specifier, context, next) {
  return next(specifier.startsWith('/visualization/') ?
    new URL('visualization/web/' + specifier.slice(15), repo).href : specifier, context);
}});
const {precipitationSetting, weatherReadout} = await import(new URL('solutions/aam/flight_simulation/ui/drone_weather.js', repo).href);
const SKY = {name: '낮, 맑음', visibility: '시정 60 km'};
const wind = (speed_mps, from_deg, up, profile) => ({speed_mps, from_deg, ned_mps: [0, 0, -up], profile});
const parts = readout => {
  const line = readout.button.querySelector('.drs-air-line');
  const [, direction, speed, vertical] = line.children;
  return {line, direction, speed, vertical};
};
const room = node => node.getAttribute('data-room').split('\n');
// The number alone, as it is with every digit the same.
const figures = (text, digit) => text.replace(/^\D+ /, '').replace(/\d/g, digit);

test('a shifting wind keeps the room of the longest form of every reading, in both languages', () => {
  for (const language of ['ko', 'en']) {
    const readout = weatherReadout(fakeDocument, () => {}), p = parts(readout);
    for (const speed of [0, .04, .3, 9.94, 9.96, 24.6, 41.2]) for (let from = 0; from < 360; from += 3) for (const up of [-11.8, -.4, 0, .04, 7.9]) {
      readout.update(wind(speed, from, up, 'turbulence'), SKY, '', language);
      for (const node of [p.direction, p.speed, p.vertical]) for (const digit of '0123456789') {
        const text = node.textContent, number = figures(text, digit);
        assert.ok(room(node).some(line => line.length >= text.length && (!/\d/.test(text) || line.endsWith(number))), language + ' ' + text);
      }
    }
    assert.equal(p.line.dataset.shifting, 'true');
  }
});

test('rain and snow have one name in the flight rooms and in the weather of the map, short enough for one line', () => {
  const english = JSON.parse(readFileSync(new URL('platform/web/language/en/uam_integrated_operations.json', repo), 'utf8'));
  const map = readFileSync(new URL('solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js', repo), 'utf8');
  for (const weather of ['rain', 'snow']) {
    const [ko, en] = ['ko', 'en'].map(language => {
      const setting = precipitationSetting(fakeDocument, language);
      setting.paint({weather});
      return setting.row.children[0].textContent;
    });
    assert.ok(map.includes(`_mm_h','${ko}','mm/h'`), ko);
    assert.ok(ko.length <= 9 && en.length <= 12, ko + ' ' + en);
    if (weather === 'snow') assert.equal(english[ko], en);
  }
});

test('only a wind that changes by itself keeps spare room', () => {
  const readout = weatherReadout(fakeDocument, () => {}), {line, vertical} = parts(readout);
  for (const [kind, shifting] of [['steady', 'false'], ['gust', 'true'], ['veer', 'true'], ['turbulence', 'true'], [undefined, 'false']]) {
    readout.update(wind(3, 270, 0, kind), SKY, '', 'ko');
    assert.equal(line.dataset.shifting, shifting, String(kind));
    // Gusts along the ground have no draught to show; the other two show it at zero too.
    assert.equal(vertical.textContent, ['veer', 'turbulence'].includes(kind) ? '↑ 0.0' : '', String(kind));
  }
  // A drone's flight names the profile `kind`, and a setting that is not flown yet has no draught.
  readout.update({speed_mps: 3, from_deg: 270, ned_mps: [0, 3, 0], kind: 'veer'}, SKY, '', 'ko');
  assert.equal(line.dataset.shifting, 'true');
  readout.update({speed_mps: 3, from_deg: 270, profile: 'turbulence'}, SKY, '', 'ko', true);
  assert.equal(line.dataset.shifting, 'true');
  assert.equal(vertical.textContent, '');
  assert.match(readout.button.textContent, /설정서풍 270°3\.0 m\/s/);
});

test('the words of a steady wind are what they were', () => {
  const readout = weatherReadout(fakeDocument, () => {}), {line} = parts(readout);
  for (const [value, language, words] of [[wind(7.42, 45, 1.5), 'ko', '북동풍 045°7.4 m/s↑ 1.5'], [wind(7.42, 45, -1.5), 'en', 'NE 045°7.4 m/s↓ 1.5'],
    [wind(3, 359.6, .05), 'ko', '북풍 000°3.0 m/s'], [wind(0, 45, 0), 'ko', '무풍0.0 m/s'], [wind(0, 45, 0), 'en', 'Calm0.0 m/s'], [null, 'ko', '—— m/s']]) {
    readout.update(value, SKY, '', language);
    assert.equal(line.textContent, words);
  }
  assert.equal(readout.update(wind(7.42, 45, 1.5), SKY, '기체 위치의 바람', 'ko'), '북동풍 045° 7.4 m/s ↑ 1.5 m/s');
  assert.equal(readout.button.getAttribute('aria-label'), '날씨와 바람. 기체 위치의 바람, 낮, 맑음, 시정 60 km, 북동풍 045° 7.4 m/s ↑ 1.5 m/s');
});

test('the arrow turns without touching the words', () => {
  const readout = weatherReadout(fakeDocument, () => {}), {line} = parts(readout);
  const arrow = readout.button.querySelector('.drs-wind-arrow');
  readout.update(wind(6, 270, .4, 'turbulence'), SKY, '', 'ko');
  const words = line.textContent;
  assert.equal(arrow.style.transform, 'rotate(90deg)');
  readout.turn(wind(8, 300, -.2, 'turbulence'));
  assert.equal(arrow.style.transform, 'rotate(120deg)');
  assert.equal(arrow.hidden, false);
  assert.equal(line.textContent, words);
  readout.turn(wind(0, 300, 0, 'turbulence'));
  assert.equal(arrow.hidden, true);
});
