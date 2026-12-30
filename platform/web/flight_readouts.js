// What the strip of the followed aircraft says, for every mode: the quantities, their order, units and words, and
// when a battery is low. The map (flight_control_bar.js) and the flight rooms
// (drone_studio.js) both read it, so one aircraft reads the same on every page.
import {batteryLevel} from './flight_instruments.js';
import {buildElement, updateAttribute as attribute, updateReadout as write} from './dom_builder.js';

export {batteryLevel};

const finite = Number.isFinite, KMH = 3.6, KNOT = .514444, FOOT = .3048;
export const figure = (value, digits = 0) => finite(value)
  ? value.toLocaleString('en-US', {minimumFractionDigits: digits, maximumFractionDigits: digits}) : '—';

// The stages in which an aircraft stands or rolls on a deck.
// How fast a flight runs, on every page: the steps, how one is written, and the words.
export const FLIGHT_SPEEDS = Object.freeze([1, 2, 4, 8]);
export const speedWord = speed => '×' + speed;
export const STANDING = new Set(['parked', 'gate_out', 'gate_in', 'charge']);

// The height over the ground as every page takes it: an aircraft that stands is at 0, whatever it stands on.
export const heightOverGround = ({altitude_m, ground_m, standing}) => standing ? 0
  : finite(altitude_m) && finite(ground_m) ? Math.max(0, altitude_m - ground_m) : null;

// The ground the height of a flight is taken from. A vertiport may stand on a building: over its deck that deck is the
// ground, so an aircraft lifts off from 0, and away from it the deck passes over into the land below.
// decks: [{latitude, longitude, top}], top null while the deck is not drawn.
const DECK_NEAR_M = 150, DECK_FAR_M = 600, DEGREE_M = 111320;
export function groundUnder({latitude, longitude}, land, decks = []) {
  let near = null, reach = DECK_FAR_M;
  for (const deck of decks) {
    if (!finite(deck.top)) continue;
    const away = Math.hypot((deck.latitude - latitude) * DEGREE_M, (deck.longitude - longitude) * DEGREE_M * Math.cos(latitude * Math.PI / 180));
    if (away < reach) {reach = away; near = deck;}
  }
  if (!near) return land;
  if (!finite(land)) return reach <= DECK_NEAR_M ? near.top : null;
  const t = Math.min(1, Math.max(0, (reach - DECK_NEAR_M) / (DECK_FAR_M - DECK_NEAR_M))), share = t * t * (3 - 2 * t);
  return near.top + (land - near.top) * share;
}

// The three figures of the strip, height, speed and battery, each {key, label, value, unit, sub, level}. An air
// taxi's speed is read in km/h, with m/s and knots below; a small drone's in m/s. Height over the ground is the large
// figure where the ground is known, the map's own height the small one.
export function flightReadings({height_m = null, altitude_m = null, speed_mps = null, airspeed = false,
  battery_pct = null, estimated = false, small = false, relative = false, low = false, slow = false} = {}, say = ko => ko) {
  const over = finite(height_m), digits = small ? 1 : 0;
  return [
    {key: 'altitude', label: !over ? say('고도', 'Altitude') : relative ? say('상대 고도', 'From pad')
      : low ? say('지면 근접', 'Low AGL') : say('지상고', 'Height AGL'),
      value: figure(over ? height_m : altitude_m, over ? digits : 0), unit: 'm',
      sub: !finite(altitude_m) ? '' : over ? `${say('고도', 'Altitude')} ${figure(altitude_m)} m` : `${figure(altitude_m / FOOT)} ft`,
      level: low ? 'critical' : null},
    {key: 'speed', label: airspeed ? say('대기속도', 'Airspeed') : say('속도', 'Speed'),
      value: figure(finite(speed_mps) ? speed_mps * (small ? 1 : KMH) : null, small ? 1 : 0), unit: small ? 'm/s' : 'km/h',
      sub: !finite(speed_mps) ? '' : small ? `${figure(speed_mps * KMH)} km/h`
        : `${figure(speed_mps, 1)} m/s, ${figure(speed_mps / KNOT)} kt`, level: slow ? 'critical' : null},
    {key: 'battery', label: say('배터리', 'Battery'), value: figure(battery_pct), unit: '%', sub: estimated ? say('추정', 'Estimate') : '',
      level: finite(battery_pct) ? batteryLevel(battery_pct) : null},
  ];
}

// The strip itself: one line at the foot of the picture, the same on every page.
export class FlightStrip {
  constructor(document, {say = ko => ko, className = ''} = {}) {
    this.document = document;
    this.tiles = new Map();
    this.root = buildElement(document, 'div', {class: `flight-strip ${className}`.trim(), role: 'group',
      'aria-label': say('비행 상태', 'Flight readouts')});
  }

  paint(readings) {
    for (const {key, label, value, unit, sub, level} of readings) {
      let held = this.tiles.get(key);
      if (!held) {
        held = Object.fromEntries(['label', 'value', 'unit', 'sub'].map(part =>
          [part, buildElement(this.document, part === 'value' ? 'strong' : part === 'label' ? 'span' : 'small', {'data-part': part})]));
        held.node = buildElement(this.document, 'div', {class: 'flight-strip__tile', 'data-key': key}, held.label,
          buildElement(this.document, 'div', {}, held.value, held.unit), held.sub);
        this.tiles.set(key, held);
        this.root.append(held.node);
      }
      write(held.label, label);
      write(held.value, value);
      write(held.unit, unit);
      write(held.sub, sub || ' ');
      attribute(held.node, 'data-level', level ?? 'none');
    }
  }
}
