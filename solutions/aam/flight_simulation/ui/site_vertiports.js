// The vertiports of a flight's two pictures, the one round the aircraft and the onboard camera's.
//
// What a vertiport is, how it is lit, named, cleared round and brought up is the map's (vertiport_world.js): the same deck
// looks the same on both pages. Here is only what a flight adds to it: which decks are its own, from what height they are
// flown, how far the others are from the aircraft, and which of them the onboard camera can see.
import {VertiportWorld, portsPending, routeNetwork, vertiportRecords} from '/visualization/vertiport_world.js';
import {handheld} from '/visualization/memory_class.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';
import {normalizeScale} from '../../../../platform/web/label_size.js';
import {viewSettingsOf} from '../../../../platform/web/view_settings.js';
import {DeckCrew} from './deck_crew.js';

// Vertiports farther from the flight's origin than this belong to another region: nothing of them is seen from here.
const REGION_M = 100000;
// The onboard camera's picture has the flight's own decks and the ones this near to the aircraft; one that is left behind
// goes a little later than it came.
const CAMERA_NEAR_M = 3000, CAMERA_LEAVE_M = 4000;
// How long the loading screen waits for the list of the others. Later they come up in the picture, one after another.
const LIST_WAIT_MS = 6000;
const WORDS = {ko: ['출발', '도착'], en: ['From', 'To']};

export class SiteVertiports {
  // `onDeck(id, top, record)` hears the height (m above the ellipsoid) a drawn deck's top came to stand at, the flight's own
  // and every other. The decks are measured once `ready` resolves (the ground is attached). `buildings`: the photo cities of
  // the two pictures, which are cut at the decks. `scenery`: round a drone's place they stand and are lit as anywhere, those
  // beyond the ground it flies over (`site.range_m`), without the names and the corridors of an air taxi's way.
  constructor(C, viewers, site, {language = 'ko', onDeck = () => {}, ready = null, buildings = [], scenery = false, fetch, storage} = {}) {
    Object.assign(this, {C, site, language, buildings, scenery, closed: false});
    this.own = (site.vertiports ?? []).filter(item => item.record).map(item => item.record);
    this.records = this.own;
    const hand = handheld();
    this.worlds = [];
    for (const [index, viewer] of viewers.entries()) {
      const world = new VertiportWorld(C, viewer, {handheld: hand,
        // The names and the corridors are in the main picture only: the onboard camera's is a camera's.
        marks: index === 0 && !scenery, routes: index === 0 && !scenery, plates: false, translate: interiorText,
        // Both pictures show the same city: its outlines are worked out once, for the main one.
        ground: this.worlds[0], onCut: rings => this.clear(rings),
        // The first picture is the one the flight is stood on. A deck whose ground is not measured yet is not said.
        onPlaced: (id, info) => {
          if (index === 0 && Number.isFinite(info?.top) && !world.layer.grounds.get(id)?.uncertain) onDeck(id, info.top, world.layer.records.get(id));
        }});
      world.cover(true);
      world.keepKinds();
      this.worlds.push(world);
    }
    const {marks, names} = viewSettingsOf(globalThis.document, storage).value;
    this.setMarks(marks, normalizeScale(names.percent ?? 100) / 100);
    this.layers = this.worlds.map(world => world.layer);
    // The crews of the stands, in the pilot's own picture.
    if (!scenery && viewers[0]?.scene.primitives) this.crew = new DeckCrew(C, viewers[0].scene, this.layers[0]);
    this.asking = new AbortController();
    // The ground under the decks is cleared at once, the flight's own first: it depends on where they are, not on their height.
    if (this.own.length) this.worlds[0].clearGround(this.own);
    this.listedAt = performance.now();
    const ask = {fetch, signal: this.asking.signal}, stood = Promise.resolve(ready).catch(() => {});
    this.listed = vertiportRecords(ask).catch(() => null).then(records => {
      this.listedAt = -Infinity;
      if (!records || this.closed) return;
      this.records = this.inRegion(records);
      this.worlds[0].clearGround(this.records);
    });
    // The flight's own decks first: it stands on one of them.
    void stood.then(() => this.closed ? null : Promise.all(this.worlds.map(world => world.show(this.own, {clear: false})))).catch(() => {})
      .then(() => this.listed).then(() => {
        if (this.closed) return null;
        this.cameraPorts = null;
        this.crew?.show();
        return this.worlds[0].show(this.records, {clear: false});
      }).then(() => {
        this.crew?.show();
        return scenery ? null : routeNetwork(ask);
      }).then(found => {
        if (found && !this.closed) void this.worlds[0].showRoutes(found.network, found.segments);
      }).catch(() => {});
  }

  // The flight's own decks as it was started with them, and every other of the region as it is kept now.
  inRegion(records) {
    const {C} = this, {longitude, latitude} = this.site.origin, own = new Map(this.own.map(record => [record.id, record]));
    const here = C.Cartesian3.fromDegrees(longitude, latitude), reach = this.scenery ? this.site.range_m ?? 0 : -Infinity;
    const others = records.filter(({id, layout: {frame, platform}}) => {
      const away = C.Cartesian3.distance(here, C.Cartesian3.fromDegrees(frame.longitude, frame.latitude));
      return !own.has(id) && away < REGION_M && away - deckReach(platform) > reach;
    });
    return [...this.own, ...others];
  }

  // The two ends of the flight: on a route both are named and the network steps back; in free flight the destination is
  // marked among all the others.
  setFlight({route = false} = {}) {
    const {deck} = this.site, [departure, arrival] = WORDS[this.language] ?? WORDS.ko;
    const to = deck?.destination ?? null, from = route ? deck?.vertiport ?? null : null;
    this.worlds[0]?.setEnds(from || to ? {from, to, departure, arrival} : null, {quiet: route});
  }

  // How much of each vertiport is drawn (`decks`) and how often its name is moved (`picture.marks`): the row of the table
  // of detail in use (detail_grades.js).
  setDetail(decks, picture) {for (const world of this.worlds) world.setDetail(decks, picture);}
  // The outlines nothing else stands in, for both photo cities and whatever is laid on the ground round them.
  get rings() {return this.worlds[0]?.rings ?? null;}
  clear(rings) {for (const layer of this.buildings) layer.setDeckFootprints(rings);}

  // Behind the loading screen everything in reach comes up as fast as it can, and is waited for.
  cover(on) {for (const world of this.worlds) world.cover(on);}
  facilitiesReady(feed) {
    return !(performance.now() - this.listedAt < LIST_WAIT_MS) && !this.worlds[0]?.pending && (!feed || !portsPending(this.layers[1]));
  }

  // What the page marks (platform/web/map_marks.js) and how large its names are written, as on the map. The decks themselves
  // stay whatever is switched off: the flight stands on one of them.
  setMarks({all = true, ...marks} = {}, scale = 1) {
    const on = key => all !== false && marks[key] !== false;
    for (const world of this.worlds) {
      world.setDisplay({all: true, ports: true, ...Object.fromEntries(['routes', 'portLabels', 'routeLabels', 'lights'].map(key => [key, on(key)]))});
      world.setLabelScale(scale);
    }
  }
  // Before a viewer's picture, on every one of its pictures: its lamps, the furniture that is due and the deck the aircraft
  // ({model, size}) stands on. A camera that is not looked through asks for nothing. The time is in ms.
  drawFacilities(index, time, aircraft) {
    this.worlds[index]?.frame(time, {aircraft});
    if (index === 0) this.crew?.update();
  }
  // The names and the corridors of the main picture, before it is drawn. `position`: the aircraft, `taken()`: what lies over
  // the picture, where no name goes; `range`: how far the camera looks (m).
  drawNames(time, {position = null, taken = null, range = 0} = {}) {
    const [world] = this.worlds;
    if (!world?.marks || this.closed) return;
    world.setDistances(position, time);
    if (range > 0) world.scaleRoutes(range);
    world.names(time, {taken});
    world.lines(time);
  }
  // The onboard camera's own decks, looked at about once a second.
  followCamera(position, time) {
    const world = this.worlds[1];
    if (!world || !position || time - (this.cameraAt ?? -Infinity) < 1000) return;
    this.cameraAt = time;
    const {C} = this, own = new Set(this.own.map(record => record.id)), had = this.cameraPorts ?? own;
    const near = this.records.filter(({id, layout: {frame}}) => own.has(id) || C.Cartesian3.distance(position,
      C.Cartesian3.fromDegrees(frame.longitude, frame.latitude)) < (had.has(id) ? CAMERA_LEAVE_M : CAMERA_NEAR_M));
    if (this.cameraPorts && near.length === had.size && near.every(({id}) => had.has(id))) return;
    this.cameraPorts = new Set(near.map(({id}) => id));
    void world.show(near).catch(() => {});
  }
  // How far the nearest deck that stands is from a place, in metres; null where there is none.
  nearest(position) {return this.worlds[0]?.nearest(position) ?? null;}

  destroy() {
    this.closed = true;
    this.asking.abort();
    this.crew?.destroy();
    for (const world of this.worlds.splice(0)) world.destroy();
    this.layers.length = 0;
  }
}

// How far (m) a deck's edge is from the middle of its platform.
const deckReach = platform => platform?.outline_radius_m ?? Math.hypot(...(platform?.size_m ?? [60, 60])) / 2;
// Where a deck lies about the flight's origin: its centre in local metres and the radius its top reaches.
export function deckDisc(site, id) {
  const item = site.vertiports?.find(port => port.id === id);
  const platform = item?.record?.layout?.platform;
  if (!item || !platform) return null;
  const [east = 0, north = 0] = platform.outline_center_m ?? [0, 0];
  return {north: item.north_m + north, east: item.east_m + east, radius: deckReach(platform)};
}
