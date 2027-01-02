// The card of wind and weather over the picture of a flight: on the map (app.js) and in the flight rooms
// (drone_studio.js), in the same corner. A press opens the window of the weather. The numbers are the simulator's own
// readings, not a report from a weather service.
import {buildElement, updateAttribute, updateReadout} from '../dom_builder.js';
import {attachStyle} from './attach_style.js';
import {iconNode} from './icons.js';
import {sightWords} from '../scene_look_settings.js';
const {lookStation, skyConditions} = await import(import.meta.url.startsWith('file:')
  ? '../../../visualization/web/scene_look.js' : '/visualization/scene_look.js');
const {compassName} = await import(import.meta.url.startsWith('file:') ? '../../../visualization/web/compass.js' : '/visualization/compass.js');

export function weatherReadout(document, open) {
  if (document.head) void attachStyle(document, new URL('./weather_card.css', import.meta.url));
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  const icon = el('span', {class: 'weather-card__icon', 'aria-hidden': 'true'}), sky = el('strong', {class: 'weather-card__sky'});
  // North is up: the arrow shows where the wind blows to, its word where it comes from.
  const arrow = el('span', {class: 'weather-card__arrow', 'aria-hidden': 'true'}, iconNode(document, 'arrow', {size: 14}));
  const wind = el('span', {class: 'weather-card__wind'}), sight = el('span', {class: 'weather-card__sight'});
  // The first word says what this weather does: the real one, one that is only drawn, or the one that is flown in.
  const does = el('span', {class: 'weather-card__does'});
  const button = el('button', {type: 'button', class: 'weather-card', 'aria-haspopup': 'dialog', onclick: open},
    does, icon, sky, el('span', {class: 'weather-card__air'}, arrow, wind, sight), iconNode(document, 'down', {size: 14, className: 'adt-icon weather-card__open'}));
  let lastAngle, lastTitle, drawn = null;
  const bearingOf = value => Number.isFinite(value?.speed_mps) && value.speed_mps >= .05 && Number.isFinite(value.from_deg)
    ? (Math.round(value.from_deg) % 360 + 360) % 360 : null;
  function turn(value) {
    const from = bearingOf(value);
    if (lastAngle === from) return;
    lastAngle = from;
    arrow.hidden = from === null;
    if (from !== null) arrow.style.transform = 'rotate(' + ((from + 180) % 360) + 'deg)';
  }
  return {button, turn, update(value, look, source, language, preview = false) {
    const en = language === 'en', valid = Number.isFinite(value?.speed_mps) && value.speed_mps >= 0, calm = valid && value.speed_mps < .05;
    const from = bearingOf(value), up = -(value?.ned_mps?.[2] ?? 0), kind = value?.profile ?? value?.kind ?? 'steady';
    // Gusts and turbulence blow up and down as well: there a still moment reads 0.0, or the reading would come and go.
    const drafty = Boolean(value?.ned_mps) && (kind === 'turbulence' || kind === 'veer');
    const draft = Number.isFinite(up) && (drafty || Math.abs(up) >= .1) ? (up < 0 ? '↓ ' : '↑ ') + Math.abs(up).toFixed(1) : '';
    const name = calm ? (en ? 'Calm' : '무풍') : from === null ? '' : compassName(from, language) + (en ? '' : '풍');
    const speed = calm ? '' : (valid ? value.speed_mps.toFixed(1) : '—') + ' m/s';
    const picture = look.icon ?? 'sun';
    if (drawn !== picture) { drawn = picture; icon.replaceChildren(iconNode(document, picture, {size: 22})); }
    // A wind that changes by itself keeps the room of its longest reading, so that the card stays one size.
    updateAttribute(button, 'data-shifting', kind !== 'steady');
    turn(value);
    if (value?.baseWind) {
      const windKind = kind === 'natural' ? (en ? 'Natural wind' : '자연풍') :
        kind === 'veer' ? (en ? 'Veering & vertical gusts' : '풍향 변화와 상하 돌풍') : (en ? 'Gusts' : '돌풍');
      source = windKind + (en ? ' (base wind)' : ' (기준풍)');
    }
    if (source) updateReadout(does, source);
    updateReadout(sky, look.name); updateReadout(sight, look.visibility);
    updateReadout(wind, [name, speed, draft].filter(Boolean).join(' '));
    const reading = [name + (from === null ? '' : ' ' + String(from).padStart(3, '0') + '°'), speed, draft && draft + ' m/s'].filter(Boolean).join(' ');
    const title = [source, look.name, look.visibility, reading].filter(Boolean).join(', ');
    if (title !== lastTitle) { lastTitle = title; button.setAttribute('aria-label', (en ? 'Weather and time. ' : '날씨와 시간. ') + title); }
    return reading;
  }};
}

const DULL=new Set(['broken','cloudy','haze','fog']);
function skyIcon(look,rain,snow){
  if(rain||snow)return snow>rain?'snow':'rain';
  return look.mist||DULL.has(look.weather)?'cloud':look.time==='night'?'moon':'sun';
}
export function skyReadout(look, title, language) {
  const {visibility,coverage,precipitation:{rain,snow}}=skyConditions(look),sample=lookStation(look);
  const rate=sample?.rain_mm_h||sample?.snow_water_mm_h;
  const clouds=['fair','broken'].includes(look.weather)?' '+Math.round(coverage*100)+'%':'';
  const mist=look.mist==='fog'?(language==='en'?'Fog':'안개'):look.mist==='haze'?(language==='en'?'Haze':'연무'):'';
  const storm=look.thunder&&rain&&!snow?(language==='en'?'Storm':'뇌우'):'';
  const name=storm?title.split(', ')[0]+', '+storm:title+clouds;
  return {name:name+(rate?' '+rate+' mm/h':'')+(mist?', '+mist:''),icon:skyIcon(look,rain,snow),
    visibility:(language==='en'?'Vis ':'시정 ')+sightWords(visibility)};
}
