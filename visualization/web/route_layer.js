// World-space annotations obey depth: aircraft and opaque geometry occlude them.
// Draws the route network on the globe: waypoints as points at their
// altitude (sized like the satellites, a little larger), and what is flown as
// see-through bodies that go into each other: an upright tube over every FATO,
// one for each way between a vertiport and the corridors, and wider ones
// for everything flown level, which bend the way an aircraft turns.
// Geometry comes from route_geometry.js, terminal_tubes.js and
// corridor_tubes.js; this layer resolves ground and deck heights, converts
// to world positions and draws. It holds no definitions of its own:
// the network it is shown is the truth. Hover and selection change colours in
// place rather than redrawing, so pointing at things costs nothing.
import {cruiseEnd, distanceMetres, profilePositions} from './route_geometry.js';
import {corridorTubes} from './corridor_tubes.js';
import {padTube, TOP_HALF_M, TOP_RISE_M, wayTube} from './terminal_tubes.js';
import {terminalPartM} from './route_curves.js';
import {groundMarkerPixels} from './render_policy.js';
import {corridorAppearance, corridorFadeBegin, setCorridorReach, tubesReady} from './corridor_appearance.js';
import {GEOMETRY_REACH,GroundHeight,reachFor,nameReachShare,geometryReachShare} from './overlay_reach.js';
import {RouteLight} from './route_light.js';
import {roadFlows} from './route_light_paths.js';
import {RouteTraffic, SeenTraffic} from './route_traffic.js';
import {GROUND_PHASES} from './gear_pose.js';

export const NODE_PIXELS = 8;
export const NODE_PIXELS_HOVER = 11;
// How near the pointer has to be to a waypoint to mean the waypoint and not the corridor through it: as far as the
// corridor reaches to its side, but no less and no more than this on the screen.
export const NODE_REACH_PIXELS = [14, 48];
// A waypoint is a place in the air, not a dot on a screen: it is drawn at this
// size on the ground, so zooming out shrinks it the way the map under it
// shrinks. The pixel sizes above are what it is drawn at close in, where the
// ground size would be larger than the symbol; this is the smallest it goes, so
// a network seen whole still reads as waypoints joined by links rather than a
// heap of overlapping blobs.
export const NODE_GROUND_METRES = 120;
export const NODE_PIXELS_MIN = 3;
export const FATO_NODE_RADIUS_M = 10;
// A waypoint is a fine ring with the map showing dimly through it: the line it
// sits on runs through its middle, so a route reads as a wire with beads on it
// rather than a row of blobs. Below this share of its symbol size the ring is
// thinner than a pixel, so the marker is a plain dot again.
export const NODE_CORE = '#06121a';
export const NODE_CORE_ALPHA = .5;
export const NODE_HOLLOW_FROM = .7;
// What is flown is a volume of air, so it is drawn as a tint over what is behind it and
// not as a surface. A climb or an approach is a slender thing beside a corridor and has a
// stronger one. A line is something to follow, so it is drawn solid (which also
// puts it in the frame's depth, where the haze can find it) and thin.
export const FILL_ALPHA = .30, CLIMB_ALPHA = .36;
export const FILL_ALPHA_HOVER = .55, CLIMB_ALPHA_HOVER = .65;
export const LINE_WIDTH = 2.4;
export const LINE_ALPHA = 1;
// The dark edge that keeps a name or a marker readable over bright ground: softer than
// a black outline, so the names sit on the picture rather than on stickers.
export const EDGE_COLOR = '#06121a';
export const EDGE_ALPHA = .78;
// A name is written on a small dark plate, as the names of the aircraft are:
// pale or coloured letters straight on a photograph are legible over a park
// and lost over a rooftop, and a dark outline round every letter makes small
// text look smudged. The plate is the same dark the markers are edged with,
// see-through enough that the map still reads under it; a link's is fainter
// than a waypoint's, because there are twice as many of them.
export const NAME_PLATE_ALPHA = .68, LINK_PLATE_ALPHA = .56;
export const NAME_PLATE_PADDING = [6, 3];
// Colours per segment, the same as the server's options; a segment the server
// names that is not here is drawn in the cruise colour.
// The three runs of the profile, plus the letters they absorbed so a link
// saved before they were joined still draws in its own colour.
export const SEGMENT_COLORS = {C: '#ffb457', F: '#7fe9f5', G: '#a5c8ff',
  D: '#ffb457', E: '#ffb457', H: '#a5c8ff', I: '#a5c8ff'};
export const CORRIDOR_SEGMENT = 'F';
// The corridor between a vertiport and the first waypoint, where no cruise corridor says how wide.
export const CORRIDOR_WIDTH_M = 300;
// How far a climb goes on inside the corridor it leads into, thinning out while that comes out of nothing.
const MELT_M = 260;
// The tints the painted deck gives each FATO role.
const ROLE_COLORS = {takeoff: '#6edc96', landing: '#78beff', both: '#c9eef5'};
const NODE_COLOR = '#e6f7fb';
const HOVER_COLOR = '#ffffff';
// What is left of a waypoint seen from high up, where the network is drawn as light (route_light.js): next to nothing on
// the map, and enough to be taken hold of where the network is worked on.
const NODE_FAR = .08, NODE_FAR_EDITED = .9;
const SELECTED_COLOR = '#fff2a8';
// A waypoint on its way somewhere else: what it is leaving, drawn faint.
const MOVING_ALPHA = .3;
// A waypoint that cannot be joined to the selected one, because the pair is
// already linked: drawn faint and small so the eye skips it.
const BLOCKED_ALPHA = .28;
// A link the buildings under it have something to say about, with the worst
// building named where it stands.
//
// Both warnings are red: through a building strongly, close over one lightly.
// Amber was too near the climb colour above (#ffb457), so a descent that ran
// close over a roof read as a climb segment and the operator reasonably
// concluded the segment had not saved. A warning has to look like a warning
// and like nothing else on the map.
export const CONFLICT_COLOR = '#ff4d4d';
export const TIGHT_COLOR = '#ff9a9a';
export const PROBLEM_COLOR = '#ffa552';
export const CONFLICT_LABEL_FAR_METRES = 40000;
// A route is local infrastructure over the ground it crosses, not something to
// read from orbit: past this camera distance none of it is drawn, so a
// continental view shows the map rather than a network of dots. 200 km up is
// the whole metropolitan area in one view — where the network is looked at as
// a network — and this is the distance the vertiport markers leave at too, so
// the ports and the routes between them appear and go together. It is a camera
// distance rather than an altitude, and from 200 km over Seoul the network
// measures 199.5–205.7 km away, so the limit carries the headroom a tilted view
// of the same height needs. The names go long before that: the link names
// first, then the waypoint names, then the geometry itself, because text is
// what knots up at a distance, not lines.
export const VISIBLE_METRES = 260000;
export const LABEL_FAR_METRES = 25000;
export const LINK_LABEL_FAR_METRES = 18000;
const FEET_PER_METRE = 1 / .3048;

// The width a link is drawn with: only a cruise corridor has one.
export function corridorWidth(link) {
  const width = Number(link.width_m);
  return link.segment === CORRIDOR_SEGMENT && Number.isFinite(width) && width > 0 ? width : 0;
}

// The absolute height a node is drawn at: over the ground for AGL, as given
// for absolute; a FATO endpoint hovers over its deck.
export function nodeHeight(node, ground, deckTop = null) {
  if (node.kind === 'fato') {
    const base = Number.isFinite(deckTop) ? deckTop : (ground ?? 0) + (Number(node.platform_height_m) || 0);
    const field = node.role === 'landing' ? 'landing_height_m' : 'takeoff_height_m';
    return base + (Number(node[field] ?? node.hover_m ?? 30) || 0);
  }
  const altitude = Number(node.altitude_m) || 0;
  return node.altitude_reference === 'msl' ? altitude : (ground ?? 0) + altitude;
}

export function altitudeText(node) {
  const metres = Number(node.altitude_m) || 0;
  const reference = node.altitude_reference === 'msl' ? '절대' : 'AGL';
  return `${Math.round(metres * FEET_PER_METRE).toLocaleString()} ft (${Math.round(metres)} m) ${reference}`;
}

// How much of itself the network keeps while another tool owns the map.
export const QUIET_ALPHA = 0.22;
// While the view zooms, the markers follow in steps of this share of their size, 0.4 of a pixel at most; the rest is
// made up once the camera has been still for this long. A smaller difference than the second is never made up.
export const NODE_STEP = .05, NODE_STEP_SEEN = .02;
export const NODE_SETTLE_MS = 200;

// A direction given as east, north and up at a place, in the axes of the globe.
function outward([longitude, latitude], [east, north, up]) {
  const l = longitude * Math.PI / 180, b = latitude * Math.PI / 180, out = up * Math.cos(b) - north * Math.sin(b);
  return [out * Math.cos(l) - east * Math.sin(l), out * Math.sin(l) + east * Math.cos(l), up * Math.sin(b) + north * Math.cos(b)];
}

export class RouteLayer {
  // `groundHeights` answers terrain heights for a list of {longitude, latitude};
  // `deckTop(vertiportId)` the deck height of a placed vertiport or null.
  constructor(C, viewer, {groundHeights = async points => points.map(() => 0), heightAt = () => undefined, deckTop = () => null, fadeIn = false} = {}) {
    this.C = C; this.entities = viewer.entities; this.scene = viewer.scene;
    // `heightAt(longitude, latitude)` answers the ground the map is already
    // showing at a place, from loaded tiles and without a request.
    this.groundHeights = groundHeights; this.heightAt = heightAt; this.deckTop = deckTop;
    this.fadeIn = fadeIn;
    // Only scenes that fade the network by its height use the reduced reach.
    const ground = fadeIn ? new GroundHeight(C) : null;
    this.readLabelHeight = ground ? () => ground.read(viewer) : () => Infinity;
    this.network = null; this.segments = {...SEGMENT_COLORS};
    this.owned = []; this.primitive = null; this.previousPrimitive = null; this.placed = new Map();
    // What each drawn thing is, so hover and selection can restyle it in place.
    this.markers = new Map(); this.lines = new Map(); this.fills = new Map(); this.drop = null;
    this.visible = true; this.selected = null; this.hovered = null; this.version = 0; this.fillRevision = 0;
    // The waypoints the selection cannot be joined to, and the pair a card is
    // asking about, drawn between them until it is answered.
    this.blocked = new Set(); this.previewPair = null; this.previewEntities = [];
    // What the last building check said about each link, by link id, kept
    // across redraws until the link is checked again or goes.
    this.conflicts = new Map(); this.conflictEntities = [];
    // How much larger than its design size each name is drawn, from the display
    // setting. Every label carries the size it was designed at, so a change is
    // a font written over the labels that exist rather than a redraw.
    this.labelScale = 1;
    // Faint background mode, and the operator's own label setting kept apart
    // from what is on screen while it is on.
    this.quiet = false; this.labelsWanted = true; this.labelsVisible = true;
    this.waitingLabels = new Map();this.openingLabels=0;this.openingNames=null;
    this.onPrepareLabels = () => this.prepareLabels();
    this.scene.preUpdate?.addEventListener?.(this.onPrepareLabels);
    // How much ground one pixel covers where the network is, so the markers can
    // be drawn at a size on the ground instead of a size on the screen. Zero
    // until the camera has said, which draws them at their symbol size.
    this.metresPerPixel = 0; this.scaleOwed = null;
    this.phaseCodes = true;
    // What each marker and line was last given (give), and each corridor of the primitive that is drawn.
    this.given = new WeakMap(); this.filled = null;
    // A corridor's colour attribute can only be written once the primitive has
    // been through a frame, so a restyle that came too early is finished after
    // the next render rather than lost.
    this.fillsPending = false;
    // The network from high up, where this engine can draw it. `height` is how high the camera stands over the ground,
    // `overview` how far that light has taken the place of what is drawn here.
    this.light = RouteLight.fits(C, this.scene) ? new RouteLight(C, this.scene, {height: () => this.height}) : null;
    // What is left of a line or a waypoint there, by its entity.
    this.far = new WeakMap();
    this.height = Infinity; this.overview = 0; this.lightRoads = []; this.traffic = null; this.editing = false;
    this.onRendered = () => {
      if (this.scaleOwed && performance.now() - this.scaleOwed.at >= NODE_SETTLE_MS) {
        this.resizeMarkers(this.scaleOwed.value);
        this.scene.requestRender?.();
      }
      if (this.previousPrimitive && this.primitive?.ready) {
        // Cesium prepares geometry while show=false. Switch after the new
        // primitive is ready, never after removing the old corridor first.
        this.primitive.show=this.visible;
        this.scene.primitives.remove(this.previousPrimitive);
        this.previousPrimitive=null;
        this.restyle({refreshHelpers:false});
        this.scene.requestRender?.();
      } else if (this.fillsPending && this.primitive?.ready) this.restyle({refreshHelpers:false});
      this.showFills();
    };
    this.scene.postRender?.addEventListener?.(this.onRendered);
  }
  color(css, alpha) {return this.C.Color.fromCssColorString(css).withAlpha(alpha * (this.quiet ? QUIET_ALPHA : 1));}
  // Writes one property of a marker or a line, unless it was given just that the last time (`key` stands for the
  // value). Cesium takes every write for a change: it tells each of its visualizers, and one line written anew has
  // all of them built again.
  give(graphics, field, key, value = () => key) {
    let held = this.given.get(graphics);
    if (!held) this.given.set(graphics, held = {});
    if (held[field] === key) return;
    held[field] = key;
    graphics[field] = value();
  }
  giveColor(graphics, field, css, alpha) {this.give(graphics, field, `${css} ${alpha} ${this.quiet}`, () => this.color(css, alpha));}
  // Many writes, told to the visualizers as one change.
  together(write) {
    this.entities.suspendEvents?.();
    try {write();} finally {this.entities.resumeEvents?.();}
  }
  // The camera moved: the markers are re-sized where they stand. A change too
  // small to see is not worth the restyle, so drifting costs nothing.
  setPixelScale(metresPerPixel) {
    const value = Number.isFinite(metresPerPixel) && metresPerPixel > 0 ? metresPerPixel : 0;
    // Nothing to measure with — a hidden tab has no canvas — so the markers
    // keep the size they had rather than snapping back to their symbol size.
    if (!value) return false;
    this.scaleOwed = null;
    if (Math.abs(value - this.metresPerPixel) <= this.metresPerPixel * NODE_STEP_SEEN) return false;
    const previous = this.nodeScale(), scale = this.nodeScale(value);
    if (this.metresPerPixel && scale !== previous && Math.abs(scale - previous) < previous * NODE_STEP) {
      this.scaleOwed = {value, at: performance.now()};
      return false;
    }
    return this.resizeMarkers(value);
  }
  resizeMarkers(metresPerPixel) {
    const previous=this.nodeScale();
    this.metresPerPixel = metresPerPixel; this.scaleOwed = null;
    if(this.nodeScale()===previous)return false;
    // Zoom changes pixel dimensions, not materials, conflict geometry or picks.
    // Full restyle here rebuilt annotations throughout every camera approach.
    const scale=this.nodeScale();
    // A ring too small to be a ring becomes a dot, and back: the one case
    // where a zoom changes what a marker is drawn in as well as its size.
    const turned=(previous>=NODE_HOLLOW_FROM)!==(scale>=NODE_HOLLOW_FROM);
    this.together(()=>{
      for(const [id,{entity,css}] of this.markers){
        const state=this.markerState(id);
        this.sizeMarker(entity,state,scale);
        if(turned)this.paintMarker(entity,css,state,scale);
      }
    });
    return true;
  }
  // The ring is part of the marker: at a distance it thins with it rather
  // than swallowing the dot it is drawn around.
  sizeMarker(entity,{selected,hovered,leaving,blocked},scale) {
    this.give(entity.point,'pixelSize',scale*(leaving||blocked?NODE_PIXELS-2:selected||hovered?NODE_PIXELS_HOVER:NODE_PIXELS));
    this.give(entity.point,'outlineWidth',scale*(!leaving&&!blocked&&selected?4:2));
  }
  // What a marker is being asked to show: chosen, pointed at, on its way
  // somewhere else, or unavailable to the selection.
  markerState(id) {
    // Both ends of the pair a card is asking about read as chosen, so the
    // line drawn between them is never ambiguous.
    const selected=this.selected===id || this.previewPair?.from===id || this.previewPair?.to===id;
    const hovered=this.hovered?.kind==='node' && this.hovered.id===id;
    const leaving=this.moving?.id===id;
    return {selected,hovered,leaving,blocked:!selected&&!leaving&&this.blocked.has(id)};
  }
  // The colours of one marker. A ring carries the colour and shows the map
  // dimly through its middle; pointed at, or too small to be a ring, it is a
  // dot of the colour with an edge. Returns the colour its name is written in.
  paintMarker(entity,css,{selected,hovered,leaving,blocked},scale) {
    const color=leaving?css:selected?SELECTED_COLOR:hovered?HOVER_COLOR:css;
    const alpha=leaving?MOVING_ALPHA:blocked?BLOCKED_ALPHA:1;
    const paint=(core,ring)=>{this.giveColor(entity.point,'color',...core);this.giveColor(entity.point,'outlineColor',...ring);};
    if(scale>=NODE_HOLLOW_FROM&&!hovered)paint(selected&&!leaving?[SELECTED_COLOR,.34*alpha]:[NODE_CORE,NODE_CORE_ALPHA*alpha],[color,alpha]);
    else paint([color,alpha],leaving||blocked?[EDGE_COLOR,.3]:selected?[SELECTED_COLOR,.55]:hovered?[HOVER_COLOR,.42]:[EDGE_COLOR,EDGE_ALPHA]);
    return [color,alpha];
  }
  // How wide a waypoint marker is now, and how much of its symbol size that is:
  // hover, selection and the faint states keep their proportions as it shrinks.
  nodePixels(metresPerPixel = this.metresPerPixel) {return groundMarkerPixels(NODE_GROUND_METRES, metresPerPixel, {min: NODE_PIXELS_MIN, max: NODE_PIXELS});}
  nodeScale(metresPerPixel) {return this.nodePixels(metresPerPixel) / NODE_PIXELS;}
  // How near the camera must be for something to be drawn at all.
  within(far = VISIBLE_METRES) {return new this.C.DistanceDisplayCondition(0, far);}
  // The same limit for a geometry instance inside the shared primitive.
  instanceRange() {
    const attribute = this.C.DistanceDisplayConditionGeometryInstanceAttribute;
    return attribute ? {distanceDisplayCondition: attribute.fromDistanceDisplayCondition(this.within())} : {};
  }
  segmentColor(segment) {return this.segments[segment] ?? SEGMENT_COLORS.F;}
  // The colour a link is drawn in: what the buildings said first, then
  // whether it still fits its FATO, then its segment.
  linkColor(id, css) {
    const report = this.conflicts.get(id);
    if (report?.collisions > 0) return CONFLICT_COLOR;
    if (report?.tight > 0) return TIGHT_COLOR;
    if (this.problems?.has(id)) return PROBLEM_COLOR;
    return css;
  }
  // The building check's word on some links: {linkId: report}. Links not
  // named keep what they had; a null report clears one.
  setConflicts(reports) {
    for (const [id, report] of Object.entries(reports ?? {})) {
      if (report) this.conflicts.set(id, report); else this.conflicts.delete(id);
    }
    if (this.network) this.restyle();
  }
  clearConflicts() {this.conflicts.clear(); if (this.network) this.restyle();}
  // The map shows exactly this network; `segments` may carry the server's colours.
  show(network, segments = null, options = {}) {
    const ready = this.placeNetwork(network, segments, options);
    const placement = this.pendingPlacement = {ready, version: this.version};
    return ready.finally(() => {
      if (this.pendingPlacement === placement) this.pendingPlacement = null;
    });
  }
  async placeNetwork(network, segments, {preserveAppearance = false, heights} = {}) {
    const version = ++this.version;
    const previousNetwork = this.network, previousPlaced = this.placed, previousProblems = this.problems;
    this.network = network;
    if (segments) this.segments = {...SEGMENT_COLORS, ...Object.fromEntries(segments.map(s => [s.id, s.color]))};
    // A link that went takes its report with it; the rest keep theirs.
    const ids = new Set((network?.links ?? []).map(link => link.id));
    for (const id of [...this.conflicts.keys()]) if (!ids.has(id)) this.conflicts.delete(id);
    this.problems = new Set((network?.links ?? []).filter(link => link.problem).map(link => link.id));
    await this.resolve(heights, version);
    if (version !== this.version) return;
    // A deck/terrain notification need not change any route geometry. Keep
    // existing Cesium entities and buffers instead of removing and rebuilding
    // them (including their labels) when the measured endpoints are identical.
    if (preserveAppearance && previousNetwork === network && previousPlaced.size === this.placed.size &&
        previousProblems?.size === this.problems.size && [...this.problems].every(id => previousProblems.has(id)) &&
        [...this.placed].every(([id, place]) => {
          const before = previousPlaced.get(id);
          return before && before.node === place.node && before.longitude === place.longitude &&
            before.latitude === place.latitude && before.ground === place.ground &&
            before.base === place.base && before.height === place.height;
        })) return;
    this.preserveAppearance = preserveAppearance;
    try {this.draw();} finally {this.preserveAppearance = false;}
  }
  // A new network can supersede a previous one. A terrain or deck notification
  // must not supersede its first draw: the loading screen awaits that draw.
  refresh() {
    if (!this.network) return Promise.resolve();
    const update = () => this.placeNetwork(this.network, null, {preserveAppearance: true});
    const placement = this.pendingPlacement;
    if (!placement) return update();
    // One follow-up survey sees all deck changes that arrived during placement.
    return placement.refresh ??= placement.ready.then(() => {
      if (placement.version === this.version && this.network) return update();
    });
  }
  endpoints(network = this.network) {return [...(network?.nodes ?? []), ...(network?.fatos ?? [])];}
  async measureHeights(network) {
    const points = this.endpoints(network).map(n => ({longitude: n.longitude, latitude: n.latitude}));
    try {return (await this.groundHeights(points)) ?? [];} catch {return [];}
  }
  async resolve(heights, version) {
    const nodes = this.endpoints();
    const previous = this.placed ?? new Map();
    heights ??= await this.measureHeights(this.network);
    if (version !== this.version) return;
    this.placed = new Map();
    nodes.forEach((node, index) => {
      const prior = previous.get(node.id);
      const samePlace = Boolean(prior) && prior.node.kind === node.kind && prior.longitude === node.longitude && prior.latitude === node.latitude;
      // A temporary terrain miss must not send an already placed AGL route
      // back to sea level. A moved or new endpoint has no reusable sample, so
      // it stands on the ground the map is showing there until it is measured.
      const shown = Number.isFinite(heights[index]) || samePlace ? undefined : this.heightAt?.(node.longitude, node.latitude);
      const ground = Number.isFinite(heights[index]) ? heights[index] : samePlace && Number.isFinite(prior.ground) ? prior.ground
        : Number.isFinite(shown) ? shown : 0;
      const deck = node.kind === 'fato' ? this.deckTop(node.vertiport) : null;
      const height = nodeHeight(node, ground, deck);
      this.placed.set(node.id, {node, longitude: node.longitude, latitude: node.latitude, height, ground,
        base: node.kind === 'fato' ? (Number.isFinite(deck) ? deck : ground + (Number(node.platform_height_m) || 0)) : ground});
    });
  }
  // Direction belongs to the link, not a both-role FATO marker.
  linkEndpoints(link, {vertiportId = null, heights = null} = {}) {
    const endpoint = (id, field) => {
      const place = this.placed.get(id);
      if (!place || place.node.kind !== 'fato') return place;
      const source = place.node.vertiport === vertiportId && heights ? heights : place.node;
      const value = Number(source[field] ?? place.node[field] ?? place.node.hover_m ?? 30);
      return {...place, height: place.base + value};
    };
    return {from: endpoint(link.from, 'takeoff_height_m'), to: endpoint(link.to, 'landing_height_m')};
  }
  previewVertiportHeights(vertiportId = null, heights = null) {
    this.heightPreview = vertiportId && heights ? {vertiportId, heights: {...heights}} : null;
    this.heightPreviewConflicts = {};
    this.drawHeightPreview();
  }
  setHeightPreviewConflicts(reports) {
    this.heightPreviewConflicts = reports ?? {};
    this.drawHeightPreview();
  }
  drawHeightPreview() {
    for (const entity of this.heightPreviewEntities ?? []) {
      this.waitingLabels.delete(entity); this.entities.remove(entity); this.owned = this.owned.filter(item => item !== entity);
    }
    this.heightPreviewEntities = [];
    if (!this.heightPreview) return;
    const C = this.C, options = this.heightPreview;
    const addLine = (positions, css) => this.heightPreviewEntities.push(this.add({polyline: {
      positions: this.world(positions), width: LINE_WIDTH + 1,
      material: new C.PolylineDashMaterialProperty({color: this.color(css, .95), dashLength: 14}),
      arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}}));
    for (const link of this.network?.links ?? []) {
      if (![link.from, link.to].some(id => this.placed.get(id)?.node.vertiport === options.vertiportId)) continue;
      const {from, to} = this.linkEndpoints(link, options);
      if (!from || !to) continue;
      const report = this.heightPreviewConflicts?.[link.id], leg = this.terminalLeg(from, to);
      const css = report?.collisions > 0 || report?.terrain_collisions > 0 ? CONFLICT_COLOR : report?.tight > 0 ? TIGHT_COLOR : SELECTED_COLOR;
      addLine(leg ? this.legPositions(leg) : profilePositions(from, to), css);
      for (const place of [from, to]) if (place.node.vertiport === options.vertiportId) {
        addLine([[place.longitude, place.latitude, place.base], [place.longitude, place.latitude, place.height]], css);
      }
    }
  }
  // A link between a pad and a waypoint: up to the waypoint's height over the first stretch from the pad, level from there
  // to the waypoint. Null for a link between two waypoints, and between two pads.
  terminalLeg(from, to) {
    const outward = from.node.kind === 'fato';
    if (outward === (to.node.kind === 'fato')) return null;
    const [pad, place] = outward ? [from, to] : [to, from], length = distanceMetres(pad, place), sloping = terminalPartM(length);
    return {outward, pad, place, top: sloping < length ? cruiseEnd(pad, place, sloping) : place, level: length - sloping};
  }
  // The whole of it as a line, in the direction it is flown.
  legPositions({outward, pad, place, top, level}) {
    const way = level > 0 ? [...profilePositions(pad, top), [place.longitude, place.latitude, place.height]] : profilePositions(pad, place);
    return outward ? way : way.reverse();
  }
  // Where a node stands, as the map placed it, for the panel's cards and camera.
  position(id) {return this.placed.get(id) ?? null;}
  clear({preservePrimitive = false} = {}) {
    this.revision=(this.revision??0)+1;
    const retained=preservePrimitive ? (this.previousPrimitive ?? this.primitive) : null;
    this.fadeMeshes=[];
    this.waitingLabels.clear(); this.labelEye = null;this.openingLabels=0;this.openingNames=null;
    for (const entity of this.owned) this.entities.remove(entity);
    this.owned = []; this.markers = new Map(); this.lines = new Map(); this.fills = new Map(); this.drop = null; this.ghost = []; this.previewEntities = []; this.conflictEntities = []; this.heightPreviewEntities = [];
    for(const primitive of [this.primitive,this.previousPrimitive])if(primitive&&primitive!==retained)this.scene.primitives.remove(primitive);
    this.primitive=null;this.previousPrimitive=retained;
    if(!preservePrimitive){this.light?.clear();this.lightRoads=[];}
  }
  // `revision` counts every change to what is drawn, so a caller can tell an
  // unchanged network from a redrawn one without comparing entities.
  add(description) {
    const entity = this.entities.add(description);
    entity.show = this.visible;
    if (entity.label) {
      // A distance-hidden label still lays out and rasterizes all its glyphs.
      // Only delay initial layout of fixed 3D labels, never their point or line.
      const eye = this.eye3D(), point = description.position, far = description.label.distanceDisplayCondition?.far;
      if (eye && point && Number.isFinite(far) && Math.hypot(point.x-eye.x,point.y-eye.y,point.z-eye.z) > reachFor(far,this.readLabelHeight()) + 1000) {
        this.waitingLabels.set(entity, {point, far});
        this.labelEye = null;
      }
      entity.label.show = this.labelsVisible !== false && !this.waitingLabels.has(entity);
    }
    if(this.preserveAppearance)entity.aerodtPreserveFade=true;
    // Names of this network are read from nearer as the camera comes down (overlay_reach.js).
    entity.aerodtReach=true;
    this.owned.push(entity); this.revision=(this.revision??0)+1; return entity;}
  eye3D() {
    const mode = this.scene.mode;
    return mode == null || mode === this.C.SceneMode?.SCENE3D ? this.scene.camera?.positionWC : null;
  }
  // Distance clipping happens after Cesium has rasterized the text. Use
  // the covered map frames for a bounded part of that first city atlas.
  prepareOpeningLabels({handheld=false,inReach=false}={}) {
    // Network placement and the final camera both wait for a stable view.
    // They share one small warm-up. Most names are well outside their
    // distance limits and can use the normal camera-driven queue.
    if(!this.visible||!this.labelsVisible||this.openingNames||!this.waitingLabels.size)return;
    const eye=this.eye3D(),ranked=[],height=inReach&&eye?this.readLabelHeight():Infinity;
    for(const [entity,{point,far}] of this.waitingLabels){
      const gap=eye?Math.hypot(point.x-eye.x,point.y-eye.y,point.z-eye.z)-reachFor(far,height):0;
      // A regional overview uses city plates. Names beyond the ordinary
      // 1 km lead distance stay in the camera-driven queue until zoom.
      if(inReach && gap>1000)continue;
      ranked.push({entity,gap});
    }
    ranked.sort((a,b)=>a.gap-b.gap);
    this.openingNames=ranked.slice(0,handheld?64:128).reverse();
    this.openingLabels=this.openingNames.length;
    this.labelEye=null;
    if(this.openingLabels)this.scene.requestRender?.();
  }
  prepareLabels() {
    if (!this.waitingLabels.size || !this.visible || !this.labelsVisible){
      if(this.openingLabels){this.openingNames.length=0;this.openingLabels=0;}
      return;
    }
    if(this.openingLabels){
      for(let left=16;left&&this.openingNames.length;left--){
        const {entity}=this.openingNames.pop();
        if(this.waitingLabels.delete(entity))entity.label.show=true;
      }
      this.openingLabels=this.openingNames.length;
      this.scene.requestRender?.();return;
    }
    const eye = this.eye3D(), last = this.labelEye;
    // Match InfrastructureLabelFade. From a low cockpit the full design
    // distance would allocate several thousand invisible glyphs at once.
    // Keep the kilometre of lead, including on a fast climb or when a
    // terrain tile changes under a still camera. Only the unlaid text waits.
    const height=eye?this.readLabelHeight():Infinity;
    const names=nameReachShare(height),shapes=geometryReachShare(height);
    if (eye && last) {
      const growth=Math.max(0,names-last.names,shapes-last.shapes)*last.longest;
      if (Math.hypot(eye.x-last.x,eye.y-last.y,eye.z-last.z)+growth < last.margin) return;
    }
    let margin = Infinity, longest = 0;
    const due=[];
    for (const [entity,{point,far}] of this.waitingLabels) {
      const distance = eye ? Math.hypot(point.x-eye.x,point.y-eye.y,point.z-eye.z) : 0;
      const gap = distance - reachFor(far,height) - 1000;
      if (gap > 0) {margin = Math.min(margin, gap); longest=Math.max(longest,far); continue;}
      due.push({entity,distance});
    }
    // A teleport or a 2D switch can cross hundreds of distance gates at
    // once. Resume even if the camera is now stationary.
    if(due.length>12){due.sort((a,b)=>a.distance-b.distance);due.length=12;margin=0;}
    for(const {entity} of due){
      this.waitingLabels.delete(entity);
      entity.label.show = true;
    }
    this.labelEye = eye && {x:eye.x,y:eye.y,z:eye.z,margin,names,shapes,longest};
    if (due.length) this.scene.requestRender?.();
  }
  setLabelsVisible(value) {this.labelsWanted = Boolean(value); return this.applyLabels();}
  applyLabels() {
    // Names are the first thing to go when the network is only background:
    // a hundred link names over another layer's work is what makes it unreadable.
    const show = this.labelsWanted !== false && !this.quiet;
    if (this.labelsVisible === show) return false;
    this.labelsVisible = show;
    if (show) this.prepareLabels();
    for (const entity of this.owned) if (entity.label) entity.label.show = show && !this.waitingLabels.has(entity);
    return true;
  }
  // The network drawn as background while another tool owns the map: the same
  // network, faint and unnamed, so it can still be seen but not read as the
  // thing being worked on. It is not hidden — the operator has to keep their
  // bearings — and nothing about the network itself changes.
  setQuiet(quiet) {
    const value = Boolean(quiet);
    if (this.quiet === value) return false;
    this.quiet = value;
    this.applyLabels();
    if (this.light) this.light.hushed = value;
    if (this.network) this.restyle();
    return true;
  }
  world(points) {return points.map(([lon, lat, h]) => this.C.Cartesian3.fromDegrees(lon, lat, h));}
  meshInstance(mesh, css, alpha, id) {
    const mid=mesh.middle??mesh.positions[Math.floor(mesh.positions.length/2)];
    const C = this.C;
    const color = C.ColorGeometryInstanceAttribute.fromColor(this.color(css, alpha));
    const item = {id,position:C.Cartesian3.fromDegrees(...mid)};
    // A new arrival starts transparent before Cesium's first draw. A refresh
    // replaces already visible geometry at its existing full-strength colour.
    if (this.fadeIn) {item.base=Array.from(color.value);item.preserveFade=Boolean(this.preserveAppearance);
      if(!item.preserveFade)color.value[3]=0;
      item.applied=Array.from(color.value);}
    (this.fadeMeshes??=[]).push(item);
    const values = new Float64Array(mesh.positions.length * 3);
    this.world(mesh.positions).forEach((p, i) => {values[3 * i] = p.x; values[3 * i + 1] = p.y; values[3 * i + 2] = p.z;});
    const indices = values.length / 3 > 65535 ? new Uint32Array(mesh.indices) : new Uint16Array(mesh.indices);
    const attributes = {position: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values})};
    // Which way each corner faces, how far it leans outwards for the light and how much of the body is there.
    // Every instance of the primitive has to carry all of it or none can.
    if (this.solid) {
      const normals = new Float32Array(mesh.normals.length * 3);
      mesh.normals.forEach((n, i) => {normals.set(outward(mesh.positions[i], n), 3 * i);});
      attributes.normal = new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: normals});
      attributes.lean = new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 1,
        values: Float32Array.from(mesh.leans ?? mesh.normals.map(n => Math.hypot(n[0], n[1])))});
      attributes.strength = new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 1,
        values: mesh.strength ? Float32Array.from(mesh.strength) : new Float32Array(mesh.positions.length).fill(1)});
    }
    const geometry = new C.Geometry({
      attributes,
      indices, primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(values)});
    return new C.GeometryInstance({geometry, id,
      attributes: {color, ...this.instanceRange()}});
  }
  labelFont(size) {return `600 ${Math.round(size * this.labelScale * 10) / 10}px sans-serif`;}
  // Names are drawn at the operator's size; null or an unusable value is ignored.
  setLabelScale(scale) {
    const next = Number(scale);
    if (!Number.isFinite(next) || next <= 0 || next === this.labelScale) return false;
    this.labelScale = next;
    for (const entity of this.owned) if (entity.label && entity.aerodtLabelSize) entity.label.font = this.labelFont(entity.aerodtLabelSize);
    return true;
  }
  label(position, text, {size = 12, color = '#ffffff', offsetY = 0, far = LABEL_FAR_METRES, near = 0, plate = NAME_PLATE_ALPHA} = {}) {
    const C = this.C;
    // Letters only where the engine can draw them plain; the outline stays for one that cannot.
    return {aerodtLabelSize: size, label: {text, font: this.labelFont(size), fillColor: this.color(color, 1), outlineColor: this.color(EDGE_COLOR, EDGE_ALPHA), outlineWidth: 3,
      style: C.LabelStyle.FILL ?? C.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true, backgroundColor: this.color(EDGE_COLOR, plate), backgroundPadding: new C.Cartesian2(...NAME_PLATE_PADDING),
      verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, offsetY),
      disableDepthTestDistance: 0, distanceDisplayCondition: new C.DistanceDisplayCondition(near, far),
      scaleByDistance: new C.NearFarScalar(1000, 1, LABEL_FAR_METRES, .79)}, position};
  }
  draw() {
    this.clear({preservePrimitive:Boolean(this.network)});
    if (!this.network) return;
    const C = this.C;
    const links = (this.network.links ?? []).filter(link => this.placed.has(link.from) && this.placed.has(link.to));
    // The corridors: one for every pair of waypoints that are joined, and one for every waypoint and the vertiport whose
    // pads it is joined to, from where their climbs end. `arms` counts the cruise corridors at a waypoint, `widest` is theirs.
    const corridors = new Map(), arms = new Map(), widest = new Map(), legs = [];
    for (const link of links) {
      const {from, to} = this.linkEndpoints(link), width = corridorWidth(link);
      if (distanceMetres(from, to) < 1e-3) continue;
      const leg = this.problems.has(link.id) ? null : this.terminalLeg(from, to);
      if (!width) {legs.push({link, from, to, leg}); continue;}
      const key = [link.from, link.to].sort().join(' '), known = corridors.get(key);
      if (known) {known.links.push(link.id); known.width = Math.max(known.width, width);}
      else corridors.set(key, {id: `link:${link.id}`, links: [link.id], from, to, places: [link.from, link.to], width});
      for (const id of [link.from, link.to]) {
        if (!known) arms.set(id, (arms.get(id) ?? 0) + 1);
        widest.set(id, Math.max(widest.get(id) ?? 0, width));
      }
    }
    // What is flown between the pads of a vertiport and one waypoint is one way, whatever number of links it is.
    const ways = new Map();
    for (const {link, leg} of legs) {
      if (!leg) continue;
      const {id} = leg.place.node, key = `${id} ${leg.pad.node.vertiport}`;
      if (!ways.has(key)) ways.set(key, {id: `way:${link.id}`, links: [], pads: [], end: leg.place, melt: MELT_M});
      const way = ways.get(key);
      way.links.push(link.id); way.pads.push(leg.pad); way.melt = Math.min(way.melt, Math.max(0, leg.level));
      if (!(leg.level > 0)) continue;
      if (!corridors.has(key)) corridors.set(key, {id: `trunk:${link.id}`, links: [], from: leg.place, tops: [], places: [id, null], width: widest.get(id) ?? CORRIDOR_WIDTH_M, pads: []});
      const trunk = corridors.get(key);
      trunk.links.push(link.id); trunk.tops.push(leg.top); trunk.pads.push(leg.pad); trunk.ways |= leg.outward ? 1 : 2;
    }
    // The pads of a deck lie side by side: their common corridor leads to the middle of them, as far as the farthest.
    for (const [key, trunk] of corridors) if (trunk.tops) {
      const {from: place, tops} = trunk, mean = field => tops.reduce((sum, top) => sum + top[field], 0) / tops.length;
      const middle = {longitude: mean('longitude'), latitude: mean('latitude')};
      const share = Math.max(...tops.map(top => distanceMetres(place, top))) / (distanceMetres(place, middle) || 1);
      const at = field => place[field] + (middle[field] - place[field]) * share;
      ways.get(key).end = trunk.to = {longitude: at('longitude'), latitude: at('latitude'), height: place.height};
      const over = field => trunk.pads.reduce((sum, pad) => sum + pad[field], 0) / trunk.pads.length;
      trunk.deck = {longitude: over('longitude'), latitude: over('latitude'), height: over('base')};
    }
    const instances = [], roads = [...corridors.values()], cruise = this.segmentColor(CORRIDOR_SEGMENT);
    this.solid = tubesReady(C);
    // At its end it is as narrow and low as the way that leads into it.
    const drawn = new Set(roads);
    if (this.solid) for (const road of roads) if (road.tops) {
      const length = distanceMetres(road.from, road.to);
      // One that hardly comes out of the cruise corridor it leaves is none: the way to the deck begins in that.
      if (length < road.width / 2 + MELT_M && arms.get(road.from.node.id)) {drawn.delete(road); continue;}
      road.nose = {half: Math.min(road.width / 2, TOP_HALF_M), rise: TOP_RISE_M, melt: Math.min(MELT_M, length / 2)};
    }
    const fill = (id, mesh, css, look) => {instances.push(this.meshInstance(mesh, css, look.alpha ?? FILL_ALPHA, id)); this.fills.set(id, {css, links: [], ...look});};
    this.lightRoads = roads;
    this.light?.show(roads);
    this.applyTraffic();
    const wide = [...drawn];
    corridorTubes(wide).forEach((mesh, index) => {
      if (!mesh) return;
      fill(wide[index].id, mesh, cruise, {links: wide[index].links});
      wide[index].middle = mesh.middle;
    });
    // The ways down to the decks go on in the colour of the corridors. Over each pad stands an upright tube in its own.
    const bodies = new Set();
    if (this.solid) for (const way of ways.values()) {
      const mesh = wayTube(way);
      if (!mesh) continue;
      fill(way.id, mesh, cruise, {links: way.links});
      for (const id of way.links) bodies.add(id);
    }
    if (this.solid) for (const {node, longitude, latitude, base, height} of this.placed.values()) {
      if (node.kind !== 'fato') continue;
      const hover = Math.max(height, this.linkEndpoints({from: node.id, to: node.id}).to.height, base + 1);
      const css = node.role === 'takeoff' ? this.segmentColor('C') : node.role === 'landing' ? this.segmentColor('G') : ROLE_COLORS.both;
      fill(`hub:${node.id}`, padTube({longitude, latitude, base, height: hover}), css, {node: node.id, alpha: CLIMB_ALPHA, hoverAlpha: CLIMB_ALPHA_HOVER});
    }
    const name = (link, mid, css) => this.add({...this.label(C.Cartesian3.fromDegrees(mid[0], mid[1], mid[2] + 4), `${link.segment} ${link.name}`,
      {size: 11, color: css, far: LINK_LABEL_FAR_METRES, plate: LINK_PLATE_ALPHA}), aerodtRoute: {kind: 'link', id: link.id}});
    for (const link of links) {
      if (!corridorWidth(link)) continue;
      const {middle} = corridors.get([link.from, link.to].sort().join(' ')) ?? {};
      if (middle) name(link, middle, cruise);
    }
    for (const {link, from, to, leg} of legs) {
      const css = this.segmentColor(link.segment);
      // A link that does not fit its FATO any more is a line from end to end. Where no body can be drawn, one that does is a
      // line over its climb or approach.
      const own = this.terminalLeg(from, to);
      const positions = leg ? leg.outward ? profilePositions(leg.pad, leg.top) : profilePositions(leg.top, leg.pad)
        : own ? this.legPositions(own) : profilePositions(from, to);
      const world = this.world(positions);
      if (bodies.has(link.id)) {
        this.lines.set(link.id, {entity: null, css, positions, world});
        name(link, ['longitude', 'latitude', 'height'].map(field => (leg.pad[field] + leg.top[field]) / 2), css);
        continue;
      }
      const line = this.add({polyline: {positions: world, width: LINE_WIDTH, material: this.color(css, LINE_ALPHA), arcType: C.ArcType?.NONE,
        distanceDisplayCondition: this.within()}, aerodtRoute: {kind: 'link', id: link.id}});
      this.lines.set(link.id, {entity: line, css, positions, world}); this.far.set(line, 0);
      name(link, positions[Math.floor(positions.length / 2)], css);
    }
    for (const [id, place] of this.placed) this.drawNode(place, (arms.get(id) ?? 0) > 2);
    if (instances.length) {
      this.primitive = this.scene.primitives.add(new C.Primitive({geometryInstances: instances, asynchronous: false,
        appearance: corridorAppearance(C, this.corridorReach)}));
      this.primitive.show = this.visible && !this.previousPrimitive;
      this.primitive.aerodtRoute = true;
      this.scene.requestRender?.();
    } else if(this.previousPrimitive) {
      this.scene.primitives.remove(this.previousPrimitive);
      this.previousPrimitive=null;
    }
    this.restyle();
    this.drawHeightPreview();
  }
  // The editor refers to the B and J phases. On the flight map the
  // pad number and action are enough, even at separate hover heights.
  padName(pad, role) {
    const [action, code] = role === 'takeoff' ? ['이륙','B'] : role === 'landing' ? ['착륙','J'] : ['이착륙','B/J'];
    return this.phaseCodes ? `${pad} ${action} ${code}` : `${pad}  ${action}`;
  }
  // Brief names on the overview omit the altitude row. The pad captions
  // and link letters also come into view together on the first descent.
  *approachLabels() {
    for (const {pad,role,arrival,texts} of this.markers.values()) {
      if (pad) {
        yield this.padName(pad,role);
        if (arrival) yield this.padName(pad,'landing');
      } else if (texts?.full) yield texts.full.slice(texts.brief?.length??0);
    }
    yield* Object.keys(this.segments);
  }
  setPhaseCodes(enabled) {
    this.setEditing(enabled);
    if (this.phaseCodes === enabled) return;
    this.phaseCodes = enabled;
    for (const [id,mark] of this.markers) {
      const {entity,pad,role,arrival} = mark;
      if (!pad) continue;
      entity.label.text = this.padName(pad,role);
      if (arrival) arrival.label.text = this.padName(pad,'landing');
      mark.css = this.padColor(role);
      this.paintMarker(entity,mark.css,this.markerState(id),this.nodeScale());
    }
    this.scene.requestRender?.();
  }
  padColor(role) {
    if (!this.phaseCodes && (role === 'takeoff' || role === 'landing')) return this.segmentColor(role === 'takeoff' ? 'C' : 'G');
    return ROLE_COLORS[role] ?? ROLE_COLORS.both;
  }
  drawNode(place, junction) {
    const C = this.C;
    const {node} = place;
    const position = C.Cartesian3.fromDegrees(place.longitude, place.latitude, place.height);
    if (node.kind === 'fato') {
      const css = ROLE_COLORS[node.role] ?? ROLE_COLORS.both;
      const hover = Math.max(1, place.height - place.base);
      // The vertical phase over the FATO, from the deck to the hover point, is a body of its own (terminal_tubes.js); a
      // cylinder where none can be drawn.
      const landing = this.linkEndpoints({from: node.id, to: node.id}).to;
      const split = node.role === 'both' && landing.height !== place.height;
      const role = split ? 'takeoff' : node.role;
      if (!this.solid) this.add({position: C.Cartesian3.fromDegrees(place.longitude, place.latitude, place.base + hover / 2),
        cylinder: {length: hover, topRadius: FATO_NODE_RADIUS_M, bottomRadius: FATO_NODE_RADIUS_M, material: this.color(css, .18),
          outline: false, slices: 32, distanceDisplayCondition: this.within()},
        aerodtRoute: {kind: 'node', id: node.id}});
      const marker = this.add({position, aerodtRoute: {kind: 'node', id: node.id},
        point: {pixelSize: NODE_PIXELS, color: this.color(css, 1), outlineColor: this.color(EDGE_COLOR, EDGE_ALPHA), outlineWidth: 2,
          scaleByDistance: new C.NearFarScalar(650, 1, 8200, .05),
          disableDepthTestDistance: 0, distanceDisplayCondition: this.within()},
        ...this.label(position, this.padName(node.fato, role),
          {size: 12, color: css, offsetY: -14, far: LINK_LABEL_FAR_METRES})});
      const mark = {entity: marker, css: this.padColor(role), position, pad: node.fato, role};
      this.markers.set(node.id, mark);
      if (split) {
        const landingPosition = C.Cartesian3.fromDegrees(place.longitude, place.latitude, landing.height);
        mark.arrival = this.add({...this.label(landingPosition, this.padName(node.fato, 'landing'), {size: 12, color: this.segmentColor('G'), offsetY: -12, far: LINK_LABEL_FAR_METRES}),
          aerodtRoute: {kind: 'node', id: node.id},
          point: {pixelSize: NODE_PIXELS, color: this.color(NODE_CORE, NODE_CORE_ALPHA), outlineColor: this.color(ROLE_COLORS.landing, 1), outlineWidth: 2,
            scaleByDistance: new C.NearFarScalar(650, 1, 8200, .05),
            disableDepthTestDistance: 0, distanceDisplayCondition: this.within()}});
      }
      return;
    }
    const full = `${node.name}\n${altitudeText(node)}`;
    const marker = this.add({position, aerodtRoute: {kind: 'node', id: node.id},
      point: {pixelSize: NODE_PIXELS, color: this.color(NODE_COLOR, 1), outlineColor: this.color(EDGE_COLOR, EDGE_ALPHA), outlineWidth: 2,
        scaleByDistance: new C.NearFarScalar(1200, 1, 22000, junction ? 1.08 : .48),
        disableDepthTestDistance: 0, distanceDisplayCondition: this.within()},
      ...this.label(position, full, {size: 12, color: NODE_COLOR, offsetY: -14})});
    this.markers.set(node.id, {entity: marker, css: NODE_COLOR, position, junction, texts: {full, brief: node.name}, detailed: true});
  }
  // The colours of everything, from the hovered and selected ids. Cheap enough
  // to run on every hover change: only what now looks different is written.
  restyle({refreshHelpers = true} = {}) {
    const C = this.C;
    const scale = this.nodeScale();
    this.together(() => {
      for (const [id, {entity, css, role, pad}] of this.markers) {
        const state = this.markerState(id);
        const {selected, hovered, leaving, blocked} = state;
        this.far.set(entity, selected || hovered || leaving ? 1 : pad ? 0 : this.editing ? NODE_FAR_EDITED : NODE_FAR);
        this.sizeMarker(entity, state, scale);
        const named = this.paintMarker(entity, css, state, scale);
        const segment = role === 'takeoff' ? 'C' : role === 'landing' ? 'G' : null;
        if (entity.label) this.giveColor(entity.label, 'fillColor', ...(segment && !selected && !hovered && !leaving && !blocked ?
          [this.segmentColor(segment), 1] : named));
      }
      for (const [id, {entity, css}] of this.lines) {
        if (!entity) continue;
        const hovered = this.hovered?.kind === 'link' && this.hovered.id === id;
        const shown = this.linkColor(id, css), drawn = hovered ? HOVER_COLOR : shown, alpha = hovered ? 1 : LINE_ALPHA;
        this.give(entity.polyline, 'width', hovered ? LINE_WIDTH + 2 : LINE_WIDTH);
        // A link that no longer fits its FATO is dashed, so it reads as a question rather than a route.
        const dashed = Boolean(this.problems?.has(id) && C.PolylineDashMaterialProperty);
        this.give(entity.polyline, 'material', `${drawn} ${alpha} ${this.quiet} ${dashed}`, () => {
          const color = this.color(drawn, alpha), held = entity.polyline.material;
          if (dashed) return new C.PolylineDashMaterialProperty({color, dashLength: 16});
          // The colour the fade keeps for this line is changed where it is (route_geometry_fade.js): a new one would
          // have all 210 lines built again.
          return held?.color?.repaint?.(color) ? held : color;
        });
      }
    });
    this.paintLight();
    if (this.primitive?.ready !== false && this.primitive?.getGeometryInstanceAttributes) {
      this.fillsPending = false;
      if (this.filled?.primitive !== this.primitive) this.filled = {primitive: this.primitive, looks: new Map()};
      const {looks} = this.filled;
      let written = false;
      for (const [instanceId, {css, links, node, alpha = FILL_ALPHA, hoverAlpha = FILL_ALPHA_HOVER}] of this.fills) {
        const hovered = this.hovered?.kind === 'link' ? links.includes(this.hovered.id) : Boolean(node) && this.hovered?.id === node;
        // A corridor that several links share wears the colour of the one with the most to say.
        const said = links.map(id => this.linkColor(id, css)), drawn = [CONFLICT_COLOR, TIGHT_COLOR, PROBLEM_COLOR].find(color => said.includes(color)) ?? css;
        const look = `${drawn} ${hovered} ${this.quiet}`;
        if (looks.get(instanceId) === look) continue;
        const attributes = this.primitive.getGeometryInstanceAttributes(instanceId);
        if (!attributes) continue;
        looks.set(instanceId, look); written = true;
        attributes.color = C.ColorGeometryInstanceAttribute.toValue(this.color(drawn, hovered ? hoverAlpha : alpha), attributes.color);
      }
      // Hover and selection can write colours even when the primitive is hidden.
      if (written) this.fillRevision++;
    } else if (this.primitive) {
      this.fillsPending = true;
    }
    // Hover and the first ready corridor frame change marker/line/mesh colours,
    // not the geometry or text of the stable helper annotations. Recreating
    // those entities for every pointer crossing causes visible churn and work.
    if (!refreshHelpers) return;
    this.drawConflicts();
    // The selected waypoint shows its height with a dashed line to the ground.
    this.drawMove();
    this.drawPreview();
    if (this.drop) {this.entities.remove(this.drop); this.owned = this.owned.filter(e => e !== this.drop); this.drop = null;}
    const place = this.selected ? this.placed.get(this.selected) : null;
    if (place && place.node.kind !== 'fato') {
      const color = this.color(SELECTED_COLOR, .6);
      const material = C.PolylineDashMaterialProperty ? new C.PolylineDashMaterialProperty({color, dashLength: 12}) : color;
      this.drop = this.add({polyline: {positions: this.world([[place.longitude, place.latitude, place.ground], [place.longitude, place.latitude, place.height]]),
        width: 1.5, material, arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}});
    }
  }
  // The same colours on the light the network is from high up.
  paintLight() {
    const {light} = this;
    if (!light) return;
    const rgb = css => {const {red, green, blue} = this.C.Color.fromCssColorString(css); return [red, green, blue];};
    this.lightRoads.forEach(({links}, index) => {
      const hovered = this.hovered?.kind === 'link' && links.includes(this.hovered.id), said = links.map(id => this.linkColor(id, null));
      const css = hovered ? HOVER_COLOR : [CONFLICT_COLOR, TIGHT_COLOR, PROBLEM_COLOR].find(color => said.includes(color));
      light.paint(index, css ? [...rgb(css), 1] : null);
    });
    light.tellWays(...this.editing ? [rgb(this.segmentColor('C')), rgb(this.segmentColor('G'))] : []);
  }
  // What is flown: link id -> {forward, back}, the flights an hour round the moment the map shows, along the link and against
  // it. The light of the network is stronger where more is flown and its waves run as often as the flights do. `null`: nobody
  // knows, and every link lies calm.
  setTraffic(traffic) {
    this.traffic = traffic ?? null;
    this.applyTraffic();
  }
  // The same from the flights of a day ({origin, departure_fato, destination, arrival_fato, takeoff, arrival}) and the moment
  // of it the map shows, asked at every step of its clock. `null` when that day is put away.
  showFlights(flights, seconds) {
    if (!this.light) return;
    this.flightsShown ??= new RouteTraffic(this);
    if (flights) this.flightsShown.show(flights, seconds); else this.flightsShown.clear();
  }
  // Without a timetable, as while a calculated day is run, the aircraft on the map are counted as they pass: `scene` holds
  // them (entity_scene.js). Asked all the time, done every two seconds.
  countFlights(scene, now) {
    if (!this.light || this.flightsShown?.shown || this.traffic || !this.lightRoads.length || now - (this.countedAt ?? -Infinity) < 2000) return;
    this.countedAt = now;
    const flying = [];
    let seconds = NaN;
    for (const [id, {entity, position}] of scene?.items ?? []) {
      if (entity.kind !== 'uam' || entity.source !== 'scenario' || GROUND_PHASES.has(entity.flight_phase) || !position) continue;
      const at = this.C.Cartographic.fromCartesian(position, this.C.Ellipsoid.WGS84, this.countPlace ??= new this.C.Cartographic());
      if (!at) continue;
      flying.push([id, at.longitude * 180 / Math.PI, at.latitude * 180 / Math.PI]); seconds = Math.max(Number.isFinite(seconds) ? seconds : -Infinity, scene.samples.renderTime(id));
    }
    if (flying.length || this.seenTraffic) (this.seenTraffic ??= new SeenTraffic(this)).look(flying, flying.length ? seconds : this.seenTraffic?.last, now);
  }
  applyTraffic() {
    if (!this.light || !this.lightRoads.length) return;
    const from = new Map((this.network?.links ?? []).map(link => [link.id, link.from]));
    this.light.setFlows(this.traffic ? roadFlows(this.lightRoads, this.traffic, (id, road) => from.get(id) === road.places[0]) : null);
  }
  // The network is being worked on: its waypoints stay to be taken hold of from high up, and climbs and approaches their
  // colours.
  setEditing(editing) {
    if (!this.light || this.editing === Boolean(editing)) return;
    this.editing = Boolean(editing); this.revision = (this.revision ?? 0) + 1;
    if (this.network) this.restyle({refreshHelpers: false});
  }
  // How high the camera stands over the ground (m) and so how much of the network is light. Answers whether that changed.
  setOverview(heightM, share) {
    this.height = heightM;
    const next = this.light?.ready || this.light?.coming ? share : 0;
    if (next === this.overview) return false;
    this.overview = next;
    this.showFills();
    return true;
  }
  // The corridors have nothing to show while all of the network is light. What waits for its geometry stays shown for that.
  showFills() {
    if (!this.primitive || this.previousPrimitive || !this.light) return;
    const show = this.visible && (this.overview < 1 || !this.primitive.ready || this.fillsPending);
    if (this.primitive.show !== show) this.primitive.show = show;
  }
  // The worst building under each link the check spoke about, named where it
  // stands: a marker on its top and what the path and the building measure.
  drawConflicts() {
    for (const entity of this.conflictEntities ?? []) {this.waitingLabels.delete(entity); this.entities.remove(entity); this.owned = this.owned.filter(item => item !== entity);}
    this.conflictEntities = [];
    const C = this.C, drawn = new Set([...this.lines.keys(), ...[...this.fills.values()].flatMap(({links}) => links)]);
    for (const [id, report] of this.conflicts) {
      const worst = report?.buildings?.[0];
      if (!worst?.position || !drawn.has(id)) continue;
      const collision = worst.collision === true;
      const css = collision ? CONFLICT_COLOR : TIGHT_COLOR;
      const top = Number(worst.top_m) || 0;
      const text = `${collision ? '⚠ 건물 충돌' : '△ 건물 근접'}, ${worst.name || '건물'} ${Math.round(worst.height_m)} m\n경로 ${Math.round(worst.path_m)} m, 여유 ${Math.round(worst.clearance_m)} m`;
      this.conflictEntities.push(this.add({position: C.Cartesian3.fromDegrees(worst.position.longitude, worst.position.latitude, top),
        aerodtRoute: {kind: 'link', id},
        point: {pixelSize: 8, color: this.color(css, 1), outlineColor: this.color(EDGE_COLOR, EDGE_ALPHA), outlineWidth: 2,
          disableDepthTestDistance: 0, distanceDisplayCondition: this.within(CONFLICT_LABEL_FAR_METRES)},
        ...this.label(C.Cartesian3.fromDegrees(worst.position.longitude, worst.position.latitude, top), text,
          {size: 11, color: css, offsetY: -10, far: CONFLICT_LABEL_FAR_METRES})}));
      this.conflictEntities.push(this.add({polyline: {positions: this.world([[worst.position.longitude, worst.position.latitude, top],
        [worst.position.longitude, worst.position.latitude, Number(worst.path_m) || top]]),
        width: 2, material: this.color(css, .8), arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within(CONFLICT_LABEL_FAR_METRES)}}));
    }
  }
  // The pair a card is asking about, drawn between the two waypoints along the
  // same height profile a real link would take, so which two are being joined
  // is read off the map rather than remembered. It goes when the card is
  // answered or given up.
  drawPreview() {
    for (const entity of this.previewEntities ?? []) {this.waitingLabels.delete(entity); this.entities.remove(entity); this.owned = this.owned.filter(item => item !== entity);}
    this.previewEntities = [];
    const pair = this.previewPair;
    const {from, to} = pair ? this.linkEndpoints(pair) : {};
    if (!from || !to || distanceMetres(from, to) < 1e-3) return;
    const C = this.C;
    const leg = this.terminalLeg(from, to), positions = leg ? this.legPositions(leg) : profilePositions(from, to);
    const color = this.color(SELECTED_COLOR, .95);
    const material = C.PolylineDashMaterialProperty ? new C.PolylineDashMaterialProperty({color, dashLength: 14}) : color;
    this.previewEntities.push(this.add({polyline: {positions: this.world(positions), width: LINE_WIDTH, material,
      arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}}));
    const mid = positions[Math.floor(positions.length / 2)];
    this.previewEntities.push(this.add(this.label(C.Cartesian3.fromDegrees(mid[0], mid[1], mid[2] + 6),
      `${from.node.name} → ${to.node.name}`, {size: 12, color: SELECTED_COLOR, offsetY: -4})));
  }
  // The pair to draw, or null for none. Returns true when it changed.
  previewLink(from = null, to = null) {
    const next = from && to ? {from, to} : null;
    if ((next?.from ?? null) === (this.previewPair?.from ?? null) && (next?.to ?? null) === (this.previewPair?.to ?? null)) return false;
    this.previewPair = next;
    if (this.network) this.restyle();
    return true;
  }
  // Where the ghost stands for a given cursor pose: the waypoint's own altitude
  // over the ground under the cursor.
  ghostAt(place, pose) {
    const ground = Number.isFinite(pose.height) ? pose.height : place.ground;
    return {ground, target: [pose.longitude, pose.latitude, nodeHeight(place.node, ground, null)]};
  }
  // The ghost, the dashed line back to where the waypoint stands and its drop to
  // the ground. Built once when the waypoint is taken up, then only moved.
  drawMove() {
    for (const entity of this.ghost ?? []) {this.waitingLabels.delete(entity); this.entities.remove(entity); this.owned = this.owned.filter(item => item !== entity);}
    this.ghost = [];
    const place = this.moving ? this.placed.get(this.moving.id) : null;
    if (!place) return;
    const C = this.C;
    const {ground, target} = this.ghostAt(place, this.moving.pose);
    const dashed = C.PolylineDashMaterialProperty
      ? new C.PolylineDashMaterialProperty({color: this.color(SELECTED_COLOR, .55), dashLength: 10}) : this.color(SELECTED_COLOR, .55);
    this.ghost.push(this.add({position: C.Cartesian3.fromDegrees(...target),
      point: {pixelSize: NODE_PIXELS_HOVER * this.nodeScale(), color: this.color(SELECTED_COLOR, .95), outlineColor: this.color(EDGE_COLOR, EDGE_ALPHA), outlineWidth: 2 * this.nodeScale(),
        disableDepthTestDistance: 0, distanceDisplayCondition: this.within()},
      ...this.label(C.Cartesian3.fromDegrees(...target), `${place.node.name} → 위치변경`, {size: 12, color: SELECTED_COLOR, offsetY: -12})}));
    this.ghost.push(this.add({polyline: {positions: this.world([[place.longitude, place.latitude, place.height], target]),
      width: 2, material: dashed, arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}}));
    this.ghost.push(this.add({polyline: {positions: this.world([[this.moving.pose.longitude, this.moving.pose.latitude, ground], target]),
      width: 1.5, material: dashed, arcType: C.ArcType?.NONE, distanceDisplayCondition: this.within()}}));
  }
  // The same three drawings, moved. Writing a position is all Cesium needs;
  // removing and adding entities on every frame is not.
  placeGhost() {
    const place = this.moving ? this.placed.get(this.moving.id) : null;
    if (!place || this.ghost?.length !== 3) {this.drawMove(); return;}
    const C = this.C;
    const {ground, target} = this.ghostAt(place, this.moving.pose);
    const [marker, back, drop] = this.ghost;
    marker.position = C.Cartesian3.fromDegrees(...target);
    back.polyline.positions = this.world([[place.longitude, place.latitude, place.height], target]);
    drop.polyline.positions = this.world([[this.moving.pose.longitude, this.moving.pose.latitude, ground], target]);
  }
  // What a scene pick landed on: a node or link of this layer, or null. `pointer` is where on the screen: close to a
  // waypoint the corridor under the pointer stands for the waypoint, which is a small mark to hit.
  pick(picked, pointer = null) {
    const id = picked?.id;
    if (id?.aerodtRoute) return {...id.aerodtRoute};
    if (typeof id === 'string') {
      const [kind, rest] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
      if (kind === 'hub' && rest) return {kind: 'node', id: rest};
      if (kind === 'way' && rest) return {kind: 'link', id: this.lineNear(this.fills.get(id)?.links ?? [], pointer) ?? rest};
      if ((kind === 'link' || kind === 'trunk') && rest) return this.markerNear(rest, pointer) ?? {kind: 'link', id: rest};
    }
    return null;
  }
  // Which of the links that share a body is flown nearest to the pointer.
  lineNear(links, pointer) {
    const project = this.C.SceneTransforms?.worldToWindowCoordinates;
    let least = Infinity, found = null;
    for (const id of pointer && project ? links : []) for (const place of this.lines.get(id)?.world ?? []) {
      const at = project(this.scene, place), away = at ? Math.hypot(at.x - pointer.x, at.y - pointer.y) : Infinity;
      if (away < least) {least = away; found = id;}
    }
    return found;
  }
  // The waypoint of a link that lies under the pointer, or right beside it.
  markerNear(linkId, pointer) {
    const project = this.C.SceneTransforms?.worldToWindowCoordinates, link = pointer && project && this.network?.links?.find(item => item.id === linkId);
    const [least, most] = NODE_REACH_PIXELS;
    let reach = Math.min(most, Math.max(least, CORRIDOR_WIDTH_M / 2 / (this.metresPerPixel || Infinity))), found = null;
    for (const id of link ? [link.from, link.to] : []) {
      const mark = this.placed.get(id)?.node.kind === 'fato' ? null : this.markers.get(id), at = mark && project(this.scene, mark.position);
      const away = at ? Math.hypot(at.x - pointer.x, at.y - pointer.y) : Infinity;
      if (away <= reach) {reach = away; found = {kind: 'node', id};}
    }
    return found;
  }
  // A waypoint being moved: the place it is leaving is drawn faint, a ghost
  // follows the cursor and a dashed line joins the two, so the operator sees
  // both where it came from and where it would land. `pose` is the ground under
  // the cursor; null puts everything back.
  moveNode(id, pose) {
    const next = id && pose && Number.isFinite(pose.latitude) ? {id, pose} : null;
    const carried = (next?.id ?? null) === (this.moving?.id ?? null);
    const same = carried && next?.pose?.latitude === this.moving?.pose?.latitude
      && next?.pose?.longitude === this.moving?.pose?.longitude && next?.pose?.height === this.moving?.pose?.height;
    if (same) return false;
    const wasCarrying = Boolean(this.moving), nowCarrying = Boolean(next);
    this.moving = next;
    if (!this.network) return true;
    // A cursor that is still carrying the same waypoint only moves the ghost:
    // restyling every marker, line and corridor on each frame is what made it
    // stutter. Taking it up or putting it down is the only time weight changes.
    if (carried && wasCarrying && nowCarrying) this.placeGhost();
    else this.restyle();
    return true;
  }
  // The selected node is drawn brighter with its drop line; null clears it.
  // `blocked` is the waypoints it cannot be joined to, drawn unavailable.
  select(id, blocked = []) {
    const ids = new Set(blocked);
    const same = this.selected === id && ids.size === this.blocked.size && [...ids].every(item => this.blocked.has(item));
    if (same) return;
    this.selected = id; this.blocked = ids;
    if (this.network) this.restyle();
  }
  // What the pointer is over: {kind, id} or null. Returns true when it changed.
  hover(hit) {
    const same = (hit?.kind ?? null) === (this.hovered?.kind ?? null) && (hit?.id ?? null) === (this.hovered?.id ?? null);
    if (same) return false;
    this.hovered = hit ? {kind: hit.kind, id: hit.id} : null;
    if (this.network) this.restyle({refreshHelpers:false});
    return true;
  }
  // How far along itself a corridor is drawn, in metres from the eye: the reach of the
  // network's geometry for the camera's height. Kept for the corridors drawn later too.
  setCorridorReach(reach) {
    if (!Number.isFinite(reach) || reach <= 0) return false;
    const begin = corridorFadeBegin((reach - GEOMETRY_REACH.base) / (GEOMETRY_REACH.full - GEOMETRY_REACH.base));
    this.corridorReach = {reach, begin};
    let changed = false;
    for (const primitive of [this.primitive, this.previousPrimitive]) if (setCorridorReach(primitive?.appearance, reach, begin, 1 - this.overview)) changed = true;
    return changed;
  }
  // A waypoint's altitude is written under its name only from within `detail` metres:
  // further off it is one more line of text on top of the next waypoint's name.
  // `distanceTo(position)` is how far away the camera is from a point. A name changes
  // only when it crosses the line by a margin, so a hovering camera does not flicker it.
  setLabelDetail(detail, distanceTo) {
    let changed = false;
    for (const [id, marker] of this.markers) {
      if (!marker.texts) continue;
      const chosen = this.selected === id || (this.hovered?.kind === 'node' && this.hovered.id === id) || this.moving?.id === id;
      const away = distanceTo(marker.position);
      const detailed = chosen || !Number.isFinite(detail) || away < detail * (marker.detailed ? 1.1 : .9);
      if (detailed === marker.detailed) continue;
      marker.detailed = detailed; changed = true;
      marker.entity.label.text = detailed ? marker.texts.full : marker.texts.brief;
    }
    return changed;
  }
  setVisible(visible) {
    this.visible = Boolean(visible);
    for (const entity of this.owned) entity.show = this.visible;
    if (this.primitive) this.primitive.show = this.visible && !this.previousPrimitive;
    if (this.previousPrimitive) this.previousPrimitive.show = this.visible;
    if (this.light) this.light.visible = this.visible;
    this.showFills();
  }
  destroy() {
    this.version++;
    this.pendingPlacement = null;
    this.clear(); this.light?.destroy(); this.network = null;
    this.scene.preUpdate?.removeEventListener?.(this.onPrepareLabels);
    this.scene.postRender?.removeEventListener?.(this.onRendered);
  }
}

export {distanceMetres};
