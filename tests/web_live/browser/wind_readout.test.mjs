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
const {skyReadout, weatherReadout} = await import(new URL('platform/web/shell/weather_card.js', repo).href);
const SKY = {name: '낮, 맑음', visibility: '시정 60 km'};
const wind = (speed_mps, from_deg, up, profile) => ({speed_mps, from_deg, ned_mps: [0, 0, -up], profile});
const part = (readout, name) => readout.button.querySelector('.weather-card__' + name);

test('a shifting wind says so, for the room of its longest reading, and a steady one does not', () => {
  const readout = weatherReadout(fakeDocument, () => {});
  for (const [kind, shifting, draft] of [['steady', 'false', ''], ['gust', 'true', ''], ['veer', 'true', '↑ 0.0'], ['turbulence', 'true', '↑ 0.0'], [undefined, 'false', '']]) {
    readout.update(wind(3, 270, 0, kind), SKY, '', 'ko');
    assert.equal(readout.button.getAttribute('data-shifting'), shifting, String(kind));
    assert.equal(part(readout, 'wind').textContent, ['서풍 3.0 m/s', draft].filter(Boolean).join(' '), String(kind));
  }
  const css = readFileSync(new URL('platform/web/shell/weather_card.css', repo), 'utf8');
  assert.match(css, /\[data-shifting="true"\] \.weather-card__wind\{min-width:/);
});

test('the bar of a flight room says the amount that falls, the one its picture is drawn with', () => {
  const said = look => skyReadout(look, '낮, ' + look.weather, 'ko').name;
  assert.match(said({time: 'noon', weather: 'rain'}), /rain 12 mm\/h$/);
  assert.match(said({time: 'noon', weather: 'rain', amount: 60}), /rain 60 mm\/h$/);
  assert.match(said({time: 'noon', weather: 'snow', amount: .5}), /snow 0\.5 mm\/h$/);
  assert.doesNotMatch(said({time: 'noon', weather: 'clear'}), /mm\/h/);
});

test('the card says what its weather does, the sky, the wind by name and the sight, and all of it to a reader', () => {
  const readout = weatherReadout(fakeDocument, () => {});
  for (const [value, language, words] of [[wind(7.42, 45, 1.5), 'ko', '북동풍 7.4 m/s ↑ 1.5'], [wind(7.42, 45, -1.5), 'en', 'NE 7.4 m/s ↓ 1.5'],
    [wind(3, 359.6, .05), 'ko', '북풍 3.0 m/s'], [wind(0, 45, 0), 'ko', '무풍'], [wind(0, 45, 0), 'en', 'Calm']]) {
    readout.update(value, SKY, '', language);
    assert.equal(part(readout, 'wind').textContent, words);
  }
  assert.equal(readout.update(wind(7.42, 45, 1.5), SKY, '비행에 적용', 'ko'), '북동풍 045° 7.4 m/s ↑ 1.5 m/s');
  assert.deepEqual(['does', 'sky', 'sight'].map(name => part(readout, name).textContent), ['비행에 적용', SKY.name, SKY.visibility]);
  assert.match(readout.button.getAttribute('aria-label'), /^날씨와 시간\. 비행에 적용, 낮, 맑음, 시정 60 km, 북동풍 045°/);
});

test('the arrow turns without touching the words', () => {
  const readout = weatherReadout(fakeDocument, () => {}), arrow = part(readout, 'arrow');
  readout.update(wind(6, 270, .4, 'turbulence'), SKY, '', 'ko');
  const words = part(readout, 'wind').textContent;
  assert.equal(arrow.style.transform, 'rotate(90deg)');
  readout.turn(wind(8, 300, -.2, 'turbulence'));
  assert.equal(arrow.style.transform, 'rotate(120deg)');
  assert.equal(part(readout, 'wind').textContent, words);
  readout.turn(wind(0, 300, 0, 'turbulence'));
  assert.equal(arrow.hidden, true);
});

test('the picture of the card is that of the sky: sun, moon, cloud, rain, snow', () => {
  const icon = (weather, time = 'noon') => skyReadout({weather, time, amount: 5}, '', 'ko').icon;
  assert.deepEqual([icon('clear'), icon('clear', 'night'), icon('cloudy'), icon('rain'), icon('snow', 'night')], ['sun', 'moon', 'cloud', 'rain', 'snow']);
});

test('the departure wind of a plan is identified separately from a live gust reading', () => {
  const readout = weatherReadout(fakeDocument, () => {});
  readout.update({speed_mps: 6, from_deg: 90, profile: 'veer', baseWind: true}, SKY, '비행에 적용', 'ko');
  assert.match(readout.button.getAttribute('aria-label'), /풍향 변화와 상하 돌풍 \(기준풍\)/);
  readout.update(wind(9, 135, 1.2, 'veer'), SKY, '비행에 적용', 'ko');
  assert.doesNotMatch(readout.button.getAttribute('aria-label'), /기준풍/);
});
