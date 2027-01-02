// What a place sounds like from where the listener is, as numbers (2026-12-09 sound plan, 9).
// Going down, the world is heard; going up, only wind is left; higher still it is quiet. That
// change is the sound of zooming: the wheel itself makes none. Pure functions: ambience_player.js
// plays what these describe, and the map's and the drone field's sound engines ask them.

import {skyConditions} from './scene_look.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finite = Number.isFinite;

// The map supplies the fall being drawn during weather changes. At the field the
// listener instead has the same weather dial or measured station as the sky.
export function precipitationMix({weather, amount, station, precipitation, heightM = 0, inside, windMps, airspeedMps}) {
  const wet = precipitation ?? (station || weather === 'rain' || weather === 'snow'
    ? skyConditions({weather, amount, station}).precipitation : null);
  if (!wet || !(wet.rain > 0 || wet.snow > 0)) return null;
  const distance = 1 - clamp((heightM - 900) / 1100, 0, 1);
  if (!distance) return null;
  const rain = clamp(finite(wet.rain) ? wet.rain : 0, 0, 1) * distance;
  const snow = clamp(finite(wet.snow) ? wet.snow : 0, 0, 1) * distance;
  const speed = inside ? airspeedMps : windMps;
  const drift = clamp((finite(speed) ? speed : 0) / (inside ? 60 : 12), 0, 1);
  return {rain, snow, inside, drift, life: Math.max(0, 1 - 1.75 * (rain + snow))};
}

// Straight lines between points [x, y]; flat beyond the ends. Every band joins the next with no step.
export function along(x, points) {
  if (!(x > points[0][0])) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (x <= x1) {
      const [x0, y0] = points[i - 1];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return points.at(-1)[1];
}

// Height of the listener above the ground, in metres, to the share of each layer.
const CITY_NEAR = [[40, 1], [150, 0]];
const CITY_FAR = [[40, .4], [150, 1], [600, .4], [2000, 0]];
const GROUND_LIFE = [[40, 1], [150, 0]];
const WIND = [[40, .3], [150, .5], [600, .8], [2000, 0]];
// Distance to the nearest deck: heard from where its passengers are first seen (900 m), a third of
// it from where the camera stands after a vertiport is picked (520 m), all of it close by.
const VERTIPORT = [[120, 1], [250, .7], [520, .35], [900, 0]];
const WATER = [[20, 1], [60, 0]];
// The many far rotors of a busy sky: only from where the city is small and the aircraft are specks.
const SKY_HEIGHT = [[150, 0], [600, 1], [3000, 1], [4000, 0]];

export const DAYLIGHT = Object.freeze({dawn: .8, morning: 1, noon: .6, afternoon: .7, sunset: .45, night: 0});
export const DUSK = Object.freeze({sunset: .5, night: 1});
export const BIRDS_PER_MINUTE = 9;
// A rotor turning this near sends the birds off.
export const BIRD_SCARE_M = 60;

export function heightBands(heightM) {
  const h = finite(heightM) ? Math.max(0, heightM) : Infinity;
  return {cityNear: along(h, CITY_NEAR), cityFar: along(h, CITY_FAR), life: along(h, GROUND_LIFE), wind: along(h, WIND)};
}

export const vertiportShare = distanceM => finite(distanceM) ? along(Math.max(0, distanceM), VERTIPORT) : 0;

// How loud the far rotors are for this many aircraft aloft within three kilometres (the file is
// made at -40 LUFS, and is played between -44 and -36): nothing until the six nearest voices are spoken for.
export function skyShare(aloft, heightM) {
  if (!(aloft > 6) || !finite(heightM)) return 0;
  return along(heightM, SKY_HEIGHT) * 10 ** ((-4 + 8 * clamp((aloft - 6) / 12, 0, 1)) / 20);
}

// Everything the player needs for one moment.
//   heightM         listener above the ground
//   deckDistanceM   to the nearest vertiport deck (null when there is none in range)
//   time, weather   the sky the picture shows (scene_look.js names); what is not drawn is not heard
//   windMps         wind at the ground, where one is known
//   water           share of the ground about the listener that is water, 0 to 1
//   inside          'cockpit' or 'cabin' when the listener sits in the aircraft
//   powered         the aircraft the listener sits in has its systems on
//   rotorNearM      distance to the nearest turning rotor
//   aloft           aircraft in the air within three kilometres
export function sceneAmbience({heightM, deckDistanceM = null, time = 'noon', weather = 'fair', windMps = 2, water = 0, precipitation, airspeedMps,
  inside = null, powered = true, rotorNearM = Infinity, aloft = 0} = {}) {
  const silent = {beds: {}, birdsPerMinute: 0, birdsScared: false, nearShare: .2, wind: {level: 0, hz: 260, gust: .15}};
  const fall = precipitationMix({weather, precipitation, heightM, inside, windMps, airspeedMps});
  if (inside) {
    // The cabin has its own floor of sound and the outside is behind a wall: no birds, no city.
    return {...silent, fall, beds: {AMB_cabin: powered ? 1 : 0}};
  }
  if (!finite(heightM)) return silent;
  const bands = heightBands(heightM);
  const wet = clamp(finite(water) ? water : 0, 0, 1) * along(Math.max(0, heightM), WATER);
  const night = time === 'night';
  const city = (night ? .55 / .8 : 1) * (weather === 'haze' ? 1.1 : 1) * (1 - .4 * wet);
  const ground = finite(windMps) ? Math.max(0, windMps) : 2;
  // Wind grows with height: half as much again every three hundred metres, to two and a half times.
  const blowing = ground * Math.min(2.5, 1.5 ** (Math.max(0, heightM) / 300));
  const blow = clamp(blowing / 9, 0, 2.2);
  const still = (1 - clamp(ground / 12, 0, .7)) * (fall?.life ?? 1);
  const beds = {
    AMB_city_near: bands.cityNear * city,
    AMB_city_far: bands.cityFar * city,
    AMB_vertiport: vertiportShare(deckDistanceM),
    AMB_water: wet,
    AMB_night: (DUSK[time] ?? 0) * bands.life * still,
    AMB_sky_many: skyShare(aloft, heightM),
  };
  return {
    beds, fall,
    birdsPerMinute: BIRDS_PER_MINUTE * (DAYLIGHT[time] ?? .6) * bands.life * still * (weather === 'cloudy' ? .7 : 1),
    birdsScared: rotorNearM < BIRD_SCARE_M,
    nearShare: .2,
    wind: {level: bands.wind * (.05 + .95 * blow ** 1.6), hz: 260 + 520 * clamp(blow, 0, 1.5), gust: clamp(.15 + .35 * blow, 0, .6)},
  };
}
