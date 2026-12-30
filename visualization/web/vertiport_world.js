// The vertiports of a picture and the corridors between them, whole: what stands, how far it is furnished and lit, what is
// cleared from under it, how the names keep out of each other's way, and how all of it comes up.
//
// The map of the operations (globe.js) and the flight simulation (solutions/aam/flight_simulation/ui/site_vertiports.js)
// drew the same decks with the same layer and held everything round it twice: other distances, another beat of the lamps,
// other names, other ground cleared (2026-12-30, 18 differences counted). Each of their pictures now holds one of these and
// says only what is its own: how a height is asked for, which vertiports, where its camera is and which aircraft it watches.
import {VertiportLayer, footprintsOf, insideFootprint, overlapsFootprint} from './vertiport_layer.js';
import {HOST_OUTSET_M, HOST_RETRIES, HOST_RETRY_MS, HostBuildings} from './deck_host_buildings.js';
import {RouteLayer} from './route_layer.js';
import {InfrastructureLabelFade} from './infrastructure_label_fade.js';
import {RouteGeometryFade} from './route_geometry_fade.js';
import {LABEL_FADE_MS} from './label_fade.js';
import {cutTileset} from './clip_tileset.js';
import {leanCarriers} from './skid_carrier.js';
import {mapLabelBuffers} from './map_label_buffers.js';

// The lamps burn a little brighter and dimmer as the seconds pass and the beacons flash. Stepped rather than drawn anew in
// every picture: the eye cannot tell, and a field of lamps is thousands of points.
export const LAMP_BEAT_MS = 45;
// Every part of the network and of the vertiports that a person may leave out of the map (uam_display_menu.js 지도 표시).
const SHOWN = Object.freeze({all: true, ports: true, routes: true, portLabels: true, routeLabels: true, lights: true});

// The vertiports that are kept, as every map asks for them. Null when nobody answers: what stands stays.
export async function vertiportRecords({fetch = globalThis.fetch, signal} = {}) {
  const answer = await fetch('/api/simulation/vertiports', {signal});
  if (!answer.ok) return null;
  const {vertiports} = await answer.json();
  return Array.isArray(vertiports) ? vertiports.filter(record => record?.id && record.layout?.frame) : null;
}
// The network between them and the colours of its stages.
export async function routeNetwork({fetch = globalThis.fetch, signal} = {}) {
  const [network, options] = await Promise.all(['/api/simulation/routes', '/api/simulation/routes/options'].map(async path => {
    const answer = await fetch(path, {signal});
    return answer.ok ? answer.json() : null;
  }));
  return network?.links ? {network, segments: options?.segments ?? null} : null;
}

// The height (m) of the ground under places [{longitude, latitude}], from the finest ground there is; null where it could not
// be measured, so that the layers put what the picture shows there in its place and ask again.
export async function groundUnder(C, scene, points) {
  const provider = scene.terrainProvider, places = points.map(point => C.Cartographic.fromDegrees(point.longitude, point.latitude));
  const heights = samples => samples.map(sample => Number.isFinite(sample?.height) ? sample.height : null);
  try {
    if (provider?.availability) {
      return heights(await (provider.samplePointHeights ? provider.samplePointHeights(places)
        : C.sampleTerrainMostDetailed(provider.pointSampler ?? provider, places)));
    }
    if (Number.isFinite(provider?.metadata?.max_level)) return heights(await C.sampleTerrain(provider, provider.metadata.max_level, places));
  } catch { /* the drawn ground answers below */ }
  return places.map(place => scene.globe.getHeight(place) ?? null);
}

// What of a layer's vertiports within the eye's reach is still to come. `wholeList`: also those whose ground is being measured.
export function portsPending(ports, {wholeList = true} = {}) {
  return Boolean((wholeList && ports?.placements?.size) || ports?.decksPending || ports?.facilityDetail?.pendingVisible ||
    ports?.pilotDetail?.pendingVisible);
}

// The deck nearest to a place on the earth: {id, distance}, in metres from the middle of its top.
const deckAt = {x: 0, y: 0, z: 0};
export function nearestDeck(C, layer, position) {
  const fromDegrees = C?.Cartesian3?.fromDegrees;
  let nearest = null;
  if (!position || !fromDegrees) return nearest;
  for (const [id, record] of layer?.records ?? []) {
    const frame = record?.layout?.frame;
    if (!Number.isFinite(frame?.longitude) || !Number.isFinite(frame?.latitude)) continue;
    const top = layer.deckTop?.(id) ?? frame.altitude_m;
    const at = fromDegrees(frame.longitude, frame.latitude, Number.isFinite(top) ? top : 0, undefined, deckAt);
    const distance = Math.hypot(at.x - position.x, at.y - position.y, at.z - position.z);
    if (Number.isFinite(distance) && !(distance >= nearest?.distance)) nearest = {id, distance};
  }
  return nearest;
}

// The names of the vertiports and of the network and the strength of its lines, brought up to date at `now`. They follow the
// camera's distance, come and go softly, and none lies over another. `host` keeps what was drawn last (and `labelBuffers`,
// which leaves out of the engine's loop what cannot have changed): the map of the operations or a VertiportWorld.
// `taken()`: what lies over the picture where no name goes ({left, top, right, bottom}, CSS px). `comes(part)`: whether the
// lines ('routes'), the vertiports ('ports') and the names ('names') are there yet, where a map opens with one after another.
//
// Static annotation appearance is independent of aircraft interpolation: one bounded update avoids traversing every deck's
// furniture at display Hz. Nothing here changes on its own either: every alpha follows the camera distance and the fade
// clock, and the entities follow their layers. While the camera is still, the layers are as they were and no fade is
// running, the pass has nothing to write and is skipped; a walk over a thousand entities thirty times a second was a steady
// cost even on an idle map.
export function paintNames(host, now, {viewer: v, route, ports, enabled = true, editing = false, marker = null, markerShown = false,
  fadeMs = LABEL_FADE_MS, rate = 60, handheld = false, taken = null, comes = null}) {
  host.labelBuffers?.sync();
  if (now - (host.lastAnnotation ?? -Infinity) < 1000 / rate) return;
  const camera = v.camera, p = camera?.positionWC, d = camera?.directionWC, stamp = host.annotationStamp ??= {};
  const width = v.canvas?.width, height = v.canvas?.height, zoom = camera?.frustum?.width ?? camera?.frustum?.right;
  const there = part => enabled && (!comes || comes(part)), opened = there('routes') + there('ports') + there('names');
  // An arrival or an entry resets the clock to -Infinity: that is a pass asked for by name, whatever the stamp says.
  const inputsChanged = host.lastAnnotation === -Infinity || stamp.x !== p?.x || stamp.y !== p?.y || stamp.z !== p?.z ||
    stamp.enabled !== enabled || stamp.opened !== opened || stamp.duration !== fadeMs ||
    stamp.routes !== route?.revision || stamp.ports !== ports?.revision || stamp.routeShown !== route?.visible ||
    stamp.portShown !== ports?.visible || stamp.mode !== v.scene?.mode || stamp.width !== width || stamp.height !== height || stamp.zoom !== zoom ||
    stamp.hover !== route?.hovered || stamp.selected !== route?.selected || stamp.portHover !== ports?.hovered ||
    stamp.portSelection !== ports?.selected || stamp.pair !== ports?.flightEndpoints || stamp.scope !== ports?.scopeMarkers ||
    stamp.routeNames !== route?.labelsVisible || stamp.portNames !== ports?.labelsVisible || stamp.scale !== route?.labelScale ||
    stamp.editing !== editing || stamp.waiting !== route?.waitingLabels?.size;
  // A heavy opening frame or a hidden tab can skip the entire fade. Settle it once after the deadline before letting a
  // stationary map rest.
  const changed = inputsChanged || stamp.dx !== d?.x || stamp.dy !== d?.y || stamp.dz !== d?.z;
  const fading = host.lastAnnotation < host.annotationActiveUntil;
  const infrastructure = changed || fading;
  if (!marker) host.flightMarkers = null;
  if (!infrastructure && !marker) return;
  host.lastAnnotation = now;
  const names = host.infrastructureLabelFade ??= new InfrastructureLabelFade(host.C);
  // A running flight changes every sample. Its label must follow it, but it cannot invalidate a stationary view of hundreds
  // of routes and decks.
  if (marker) {
    if (host.flightMarkers?.[0] !== marker) host.flightMarkers = [marker];
    names.update(host.flightMarkers, v, now, markerShown, 0, fadeMs);
  }
  if (!infrastructure) return;
  if (changed) Object.assign(stamp, {x: p?.x, y: p?.y, z: p?.z, dx: d?.x, dy: d?.y, dz: d?.z, enabled, opened, duration: fadeMs,
    routes: route?.revision, ports: ports?.revision, routeShown: route?.visible, portShown: ports?.visible, mode: v.scene?.mode,
    width, height, editing, zoom, hover: route?.hovered, selected: route?.selected, portHover: ports?.hovered, portSelection: ports?.selected,
    pair: ports?.flightEndpoints, scope: ports?.scopeMarkers, routeNames: route?.labelsVisible, portNames: ports?.labelsVisible,
    scale: route?.labelScale, waiting: route?.waitingLabels?.size});
  const started = () => (host.infrastructureLabelFade?.started ?? 0) + (host.routeGeometryFade?.started ?? 0);
  const before = started();
  if (route?.owned) {
    const lines = host.routeGeometryFade ??= new RouteGeometryFade(host.C);
    // Rotating in place moves labels on the screen. It cannot change distance-based geometry strength once the fade and
    // terrain settle.
    const ground = lines.ground?.read(v);
    if (inputsChanged || fading || !handheld || editing || route.moving || !p ||
        !Number.isFinite(route.revision) || stamp.ground !== ground || stamp.routeLayer !== route) {
      lines.update(route, v, now, fadeMs, there('routes'), false);
      stamp.ground = ground; stamp.routeLayer = route;
    }
  }
  names.beginLayout?.(v, route, ports, editing, taken?.() ?? null);
  if (route?.owned) names.update(route.owned, v, now, there('names') && route.visible, 0, fadeMs);
  const portLabels = ports?.annotations ?? ports?.owned;
  if (portLabels) for (const entities of portLabels.values()) {
    // A vertiport's mark and its name are two captions of one list, and only an opening tells them apart.
    if (enabled && opened < 3) for (const caption of entities)
      names.update([caption], v, now, there(caption.id?.endsWith?.(':marker') ? 'ports' : 'names') && ports.visible, 0, fadeMs, true);
    else names.update(entities, v, now, enabled && ports.visible, 0, fadeMs, true);
  }
  names.finishLayout?.();
  // A fade that began keeps the pass running for one fade length, so it finishes; a change with no fade behind it needed
  // only this one pass.
  if (started() !== before) host.annotationActiveUntil = now + fadeMs;
}

// The vertiports of one picture.
//
// `groundHeights(points)` and `heightAt(longitude, latitude)`: the ground, measured and as it is drawn (groundUnder without
// them). `onPlaced(id, info)` hears where a deck came to stand, `onMoved()` that one was measured again. `tilesets()`: the
// photo cities that are cut at the decks. `routes`: the corridors too. `marks`: names, off in the picture of a camera.
// `translate(name)`: a name in the language of the page. `ground`: the VertiportWorld of another picture of the same page,
// which clears the ground for both. `labelBuffers`: those of the viewer (map_label_buffers.js), where it has them already.
// `plates`: the names from afar as pictures of their own (vertiport_names.js). They are drawn last of all and read the depth
// of the ground, which a flight room does not keep that long: there the names of the layer itself stay.
export class VertiportWorld {
  constructor(C, viewer, {groundHeights = points => groundUnder(C, viewer.scene, points),
    heightAt = (longitude, latitude) => viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(longitude, latitude)),
    onPlaced = () => {}, onMoved = () => {}, onCut = () => {}, onCleared = () => {}, tilesets = () => [], ground = null,
    routes = false, marks = true, plates = true, translate = null, handheld = false, labelBuffers, createCanvas} = {}) {
    Object.assign(this, {C, viewer, scene: viewer.scene, tilesets, onCut, onCleared, translate, handheld, marks, ground, closed: false});
    this.layer = new VertiportLayer(C, viewer, {groundHeights, heightAt, onPlaced,
      // A deck measured at last moves what stands on it: the routes into its FATOs.
      onRemeasured: id => {void this.routes?.refresh(); this.tellNeighbours(); onMoved(id); this.scene.requestRender?.();},
      paced: true, ...(createCanvas ? {createCanvas} : {})});
    if (!plates) {this.layer.names?.destroy(); this.layer.names = null;}
    this.layer.titleOf = (id, name, pair) => this.titled(id, name, pair);
    this.layer.noteOf = id => this.far.get(id) ?? '';
    this.routes = routes ? new RouteLayer(C, viewer, {groundHeights, heightAt, deckTop: id => this.layer.deckTop(id), fadeIn: true}) : null;
    this.routes?.setPhaseCodes(false);
    // A thousand points, names and lines that stand where they stood are not read again in every picture.
    this.labelBuffers = labelBuffers === undefined ? mapLabelBuffers(C, viewer) : labelBuffers;
    this.followers = []; ground?.followers.push(this);
    // The outlines nothing else stands in: what a photo city is cut to, also asked by whatever is laid on the ground (woods,
    // places, cars, filled-in houses). `cleared`: the decks themselves, `hosts` and `reaches`: the buildings they stand in.
    this.rings = null; this.cleared = []; this.hosts = []; this.reaches = []; this.signature = undefined;
    this.lampsAt = -Infinity; this.frames = 0; this.far = new Map(); this.rate = 60;
    this.display = SHOWN;
    if (!marks) this.layer.setLabelsVisible(false);
  }

  // ---- what stands -----------------------------------------------------------
  // Exactly these vertiports: what stands already and is the same stays as it is. `from`, `to`: the ends of a flight.
  // Answers when they are placed; `changed` says whether any was, `stale` that a newer list has taken its place. The ground
  // under them is cleared once they stand, or with `keepOut` at once; `clear: false` where the caller does that itself.
  show(records, {from, to, keepOut = false, clear = !this.ground, onPlaced} = {}) {
    const placement = this.placing = this.layer.show(records, onPlaced && ((ready, total) => {
      if (!this.closed && this.placing === placement) onPlaced(ready, total);
    }));
    const changed = this.layer.showChanged !== 0;
    if (from !== undefined || to !== undefined) this.setEnds(from || to ? {from: from ?? null, to: to ?? null} : null);
    // The ground depends on the layouts alone: it is cleared while the decks are still being measured.
    if (keepOut && clear) this.clearGround(records);
    return placement.then(() => {
      if (this.placing !== placement || this.closed) return {changed: false, stale: true};
      if (!keepOut && clear) this.clearGround(records);
      this.tellNeighbours();
      return {changed};
    });
  }
  // The network between them, once they stand (`ready`): drawn before and after, its whole reveal would begin again.
  // `heights()`: those read ahead, if they still hold. Answers false where a newer network has taken its place.
  async showRoutes(network, segments = null, {ready = this.placing, heights} = {}) {
    if (!this.routes) return false;
    const request = this.routeRequest = (this.routeRequest ?? 0) + 1, over = () => request !== this.routeRequest || this.closed;
    await ready;
    if (over()) return false;
    const known = await heights?.();
    if (over()) return false;
    await this.routes.show(network, segments, {heights: known});
    this.scaleRoutes();
    this.scene.requestRender?.();
    return true;
  }
  // The two ends of a flight (`from`, `to`, their words and their language), named in their own colours; the network steps
  // back behind them, unless one end is only marked among all the others (`quiet: false`).
  setEnds(pair, {quiet: aside = Boolean(pair)} = {}) {
    this.aside = aside;
    const shown = this.layer.setFlightEndpoints(pair);
    const quiet = this.routes?.setQuiet(Boolean(this.hushed || aside));
    if (shown || quiet) this.scene.requestRender?.();
  }
  // The names in the language of the page, written anew when that changes.
  setTranslate(translate) {
    this.translate = translate ?? null;
    const {layer} = this;
    for (const id of layer.records.keys()) {
      if (layer.selected === id || layer.scopeMarkers?.has(id)) layer.applyHighlight(id); else layer.retitle(id);
    }
    this.scene.requestRender?.();
  }
  // How a name is written: in the language of the page. How far it is stands behind it where the page asks for that
  // (setDistances).
  titled(id, name, pair) {return this.translate ? this.translate(name) : pair?.translate ? pair.translate(name) : name;}
  // How far the vertiports are from an aircraft, behind their names: tenths of a kilometre near by, kilometres beyond ten.
  // Written about once a second and only where the words change. Without a position none is written. A name by which one
  // finds the way is read past a hill or a tower that stands before its vertiport.
  setDistances(position, now) {
    if (now - (this.distancesAt ?? -Infinity) < 900) return false;
    this.distancesAt = now;
    let changed = false;
    const {C, layer} = this, places = this.places ??= new Map();
    for (const [id, record] of layer.records) {
      const frame = record.layout?.frame;
      if (!layer.owned.has(id) || !Number.isFinite(frame?.longitude)) continue;
      const top = layer.deckTop(id) ?? 0, plates = layer.annotations.get(id);
      let place = places.get(id);
      if (!place || place.top !== top || place.frame !== frame)
        places.set(id, place = {top, frame, at: C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, top)});
      if (place.plates !== plates) {
        place.plates = plates;
        for (const {label} of plates ?? []) if (label) label.disableDepthTestDistance = Infinity;
      }
      const metres = position ? C.Cartesian3.distance(place.at, position) : NaN, before = this.far.get(id);
      const words = !(metres > 250) ? '' : metres < 9950 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres / 1000)} km`;
      if ((before ?? '') === words) continue;
      if (words) this.far.set(id, words); else this.far.delete(id);
      layer.retitle(id);
      changed = true;
    }
    return changed;
  }

  // ---- how much of it --------------------------------------------------------
  // A row of the table of detail (detail_grades.js). `decks`: metres within which a vertiport is drawn whole, its furniture
  // and people, its building's faces and its parked carriers; `marks`: how often a second the names are brought up to date.
  setDetail(decks, {marks} = {}) {
    if (marks > 0) this.rate = marks;
    if (!decks) return;
    this.layer.setPerformanceOptions({detailDistance: decks.detail, lifeDistance: decks.furniture, structureDistance: decks.faces});
    if (Number.isFinite(decks.carriers)) leanCarriers(this.scene, decks.carriers < 900);
  }
  // What a person chose to see of them (지도 표시), and how large the names are.
  setDisplay(patch) {
    const s = this.display = {...this.display, ...patch}, {layer, routes, marks} = this;
    layer.setVisible(s.all && s.ports);
    routes?.setVisible(s.all && s.routes);
    layer.setLabelsVisible(marks && s.portLabels);
    routes?.setLabelsVisible(marks && s.routeLabels);
    layer.setLightsEnabled(s.lights);
    this.scene.requestRender?.();
  }
  setLabelScale(scale) {
    const changed = [this.layer.setLabelScale(scale), this.routes?.setLabelScale(scale)].filter(Boolean).length > 0;
    if (changed) this.scene.requestRender?.();
    return changed;
  }
  // The network behind something else that is worked on: still there for bearings, no longer read as the thing itself.
  hush(quiet) {
    this.hushed = Boolean(quiet);
    if (this.routes?.setQuiet(Boolean(this.hushed || this.aside))) this.scene.requestRender?.();
  }
  // Nobody sees the picture: more is built in each, and what is waited for (`pending`) comes the sooner.
  cover(on) {this.layer.covered = Boolean(on);}
  get pending() {return portsPending(this.layer);}
  // The models of the furniture kept loaded, so that a deck coming into range again has nothing to load. Not on a phone.
  keepKinds() {if (!this.handheld) this.layer.facilityDetail?.keepKinds?.();}

  // ---- every picture ---------------------------------------------------------
  // Once a picture, before it is drawn. `air`: the light the lamps stand in, null for the plain map. `aircraft`: the one that
  // is watched ({model, size}), whose shade lies on the deck it stands on; undefined where the page draws that itself.
  frame(now, {lampMs = LAMP_BEAT_MS, air = this.scene.aerodtAtmosphere, aircraft} = {}) {
    const {layer} = this;
    this.labelBuffers?.sync();
    if (now - this.lampsAt >= lampMs) {
      this.lampsAt = now;
      layer.tickLights(now / 1000, air?.active ? air.parameters : null);
    }
    // Facility models take one registration slot a picture, never during the extra picture of a second eye.
    layer.tickFacilityDetail(now, ++this.frames);
    const deck = layer.pilotDetail;
    if (!deck?.ready?.size) return;
    if (aircraft === undefined) deck.updateCoverage();
    else if (aircraft?.model) deck.contact(aircraft.model, aircraft.size);
    else deck.contact(null);
  }
  // What is placed by where the eye is, for a second eye that draws the same scene.
  bind() {this.layer.pilotDetail?.updateCoverage?.();}
  // The names and the lines, on the tick before a picture is drawn (paintNames).
  names(now, options = {}) {
    if (this.marks) paintNames(this, now, {viewer: this.viewer, route: this.routes, ports: this.layer, rate: this.rate, handheld: this.handheld, ...options});
  }
  // The corridors' strength is written into the graphics card's own numbers, which this same picture reads.
  lines(now, fadeMs = LABEL_FADE_MS, enabled = true) {this.routeGeometryFade?.updateMeshes(this.routes, this.viewer, now, fadeMs, enabled);}
  // How much ground one pixel covers `range` metres away: a waypoint is as large on the ground as it is in either page.
  scaleRoutes(range = this.range) {
    this.range = range;
    const v = this.viewer, {frustum} = v.camera, width = v.canvas.clientWidth, height = v.canvas.clientHeight;
    if (!this.routes || !(range > 0) || !frustum?.getPixelDimensions || !(width > 0) || !(height > 0)) return false;
    const size = frustum.getPixelDimensions(width, height, range, v.scene.pixelRatio ?? 1, this.pixel ??= new this.C.Cartesian2());
    return this.routes.setPixelScale(Number.isFinite(size?.y) && size.y > 0 ? size.y : 0);
  }

  // ---- the ground under them -------------------------------------------------
  // A vertiport built on top of an existing building leaves that building standing through the deck and out around it, which
  // reads as two buildings in one place. The ground each deck covers is handed to whatever else is laid there: the extruded
  // city skips a building whose footprint is under one (`onCleared`), a photo city is cut to the outlines, and no tree, car
  // or filled-in house stands in them (`rings`). Nothing is destroyed: a vertiport taken away gives its building back.
  //
  // Two outlines, because the two jobs want different ones. Cutting a photo city pushes out a few metres so the host
  // building's wall does not show a sliver beside the cladding. Deciding whether to drop a whole extruded building must not:
  // a neighbour that merely stands within those few metres is a real building and stays, while one whose footprint runs into
  // the deck itself is inside the vertiport and goes.
  //
  // Answers whether a deck was moved, came or went since the last time.
  clearGround(records) {
    const layouts = (records ?? []).map(record => record?.layout).filter(Boolean);
    const cleared = footprintsOf(layouts, 0);
    const signature = cleared.map(ring => ring.map(p => `${p.longitude.toFixed(6)},${p.latitude.toFixed(6)}`).join(';')).join('|');
    const moved = this.signature !== undefined && this.signature !== signature;
    this.cleared = cleared; this.signature = signature;
    this.onCleared(cleared, overlapsFootprint);
    if (moved || !this.rings) {
      this.beside = null;
      this.cut(footprintsOf(layouts));
      this.askHosts(layouts, signature);
    }
    return moved;
  }
  // A photo mesh has no buildings to drop, only surface to cut: cut to the decks alone, a building larger than its deck is
  // left standing round it (the stadium at Jamsil, as a horseshoe of stands). So the footprints of the buildings each deck
  // stands in are fetched and the mesh is cut to those as well, the same buildings the extruded city drops whole. They
  // arrive a moment after the decks, and a cell that cannot be fetched is asked again.
  //
  // A footprint is not always the whole building (the arena at Jamsil is registered smaller than it stands), so a deck that
  // has taken a building's place is also cleared a little further out: `reaches`, as far as the nearest building left
  // standing allows (deck_host_buildings.js).
  askHosts(layouts, signature, attempt = 0) {
    if (!this.C.ClippingPolygonCollection) return;
    // One deck at a time, so its own outline, the outline it is cut to and the answer about it stay in step whatever a
    // layout without a shape does.
    const sites = layouts.map(layout => ({layout, deck: footprintsOf([layout], 0)[0], clip: footprintsOf([layout])[0]})).filter(site => site.deck && site.clip);
    if (!sites.length) return;
    this.hostBuildings ??= new HostBuildings({overlaps: overlapsFootprint, inside: insideFootprint});
    this.asking ??= new AbortController();
    void this.hostBuildings.under(sites.map(site => site.deck), sites.map(site => site.clip), {signal: this.asking.signal}).then(({hosts, reaches, beside, failed}) => {
      if (this.signature !== signature || this.closed) return;
      this.hosts = hosts; this.reaches = reaches;
      this.beside = beside ? new Map(sites.map((site, index) => [site.layout, beside[index] ?? []])) : null;
      this.tellNeighbours();
      if (hosts.length || reaches.some(reach => reach > 0)) {
        const decks = sites.map((site, index) => (reaches[index] > 0 ? footprintsOf([site.layout], HOST_OUTSET_M + reaches[index])[0] : site.clip));
        this.cut([...decks, ...hosts]);
        this.scene.requestRender?.();
      }
      if (failed.length && attempt < HOST_RETRIES) {
        this.hostRetry = setTimeout(() => {if (this.signature === signature && !this.closed) this.askHosts(layouts, signature, attempt + 1);}, HOST_RETRY_MS);
      }
    }).catch(() => {});
  }
  // The buildings beside a deck, which its forecourt gives way to. Told when they are known and again when a deck is placed.
  tellNeighbours() {
    const {beside} = this.ground ?? this;
    if (beside) this.layer.setNeighbours?.(beside);
    for (const world of this.followers) world.tellNeighbours();
  }
  cut(rings) {
    this.rings = rings;
    this.cutTilesets();
    this.onCut(rings);
  }
  // A photo city appears long after the vertiports do, so the outlines are kept and applied again whenever one turns up. One
  // that is cut to them already is left alone, and its tiles stay as they are where they can.
  cutTilesets() {
    const {C} = this;
    if (!this.rings?.length || !C.ClippingPolygonCollection || !C.ClippingPolygon) return;
    for (const tileset of this.tilesets()) if (tileset && 'clippingPolygons' in tileset) cutTileset(C, tileset, this.rings);
  }

  // ---- for whoever asks ------------------------------------------------------
  // The decks that stand: where, how far their edge reaches from the middle and how high their top is.
  get decks() {
    const list = [];
    for (const [id, record] of this.layer.records) {
      const {frame, platform} = record.layout ?? {}, top = this.layer.deckTop(id);
      if (!platform || !Number.isFinite(top)) continue;
      const radius = platform.outline_radius_m ?? Math.hypot(...(platform.size_m ?? [60, 60])) / 2;
      list.push({id, longitude: frame.longitude, latitude: frame.latitude, centre_m: platform.outline_center_m ?? [0, 0], radius, top});
    }
    return list;
  }
  nearest(position) {return nearestDeck(this.C, this.layer, position);}

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.asking?.abort();
    clearTimeout(this.hostRetry);
    this.labelBuffers?.release();
    this.routes?.destroy();
    this.layer.destroy();
  }
}
