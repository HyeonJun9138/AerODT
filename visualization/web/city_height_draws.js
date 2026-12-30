// The city that is loaded, drawn as plain heights into a picture seen straight from above.
//
// The buildings already lie on the graphics card. They are drawn again from the same buffers with two programs of a
// few lines, not through the engine's own second pass: that chooses the tiles anew for its other eye (and then drops
// what the screen needs) and takes the long building program along. Everything that stands still counts: photographed
// buildings, their plain stand-ins far out, bridges and vertiports. Aircraft do not: they have a shadow of their own.
//
// The picture belongs to a level frame: an origin, two directions along the ground and one up (see sun_shade.js).

import {isBridgePhoto} from './photo_tints.js';
import {ROAD_DECK_CUT} from './road_decks.js';

export const NO_CITY = -4000;   // the height written where nothing stands, metres

const HEIGHT_FS = `in float v_height;
void main(){out_FragColor=vec4(v_height,0.,0.,1.);}`;
// `u_place` ends in the picture: -1 to 1 across it, and metres above the origin. Of a plain stand-in the houses are left out
// where photographs of them have come: `u_taken` is the middle and half the size of those grounds, `u_takenHow` how many
// there are and which way east lies in the picture.
const TAKEN = 40;
const TILE_VS = `in vec3 position;
uniform vec3 u_from;
uniform vec3 u_step;
uniform mat4 u_place;
uniform vec4 u_taken[${TAKEN}];
uniform vec4 u_takenHow;
out float v_height;
void main(){
  vec4 at=u_place*vec4(u_from+position*u_step,1.);
  vec2 spot=vec2(dot(at.xy,u_takenHow.yz),dot(at.xy,vec2(-u_takenHow.z,u_takenHow.y)));
  for(int i=0;i<int(u_takenHow.x);i++)if(all(lessThan(abs(spot-u_taken[i].xy),u_taken[i].zw)))at.z=${NO_CITY}.;
  v_height=at.z;
  gl_Position=vec4(at.xy,0.,1.);
}`;
// The photo buffers still contain the suspended decks. Apply the same cut
// as the colour pass, only to bridge tiles. The new spans cast their own
// shadows along with all the other ground structures.
const BRIDGE_VS = `in vec3 position;
uniform vec3 u_from;
uniform vec3 u_step;
uniform mat4 u_place;
uniform mat4 u_deckWorld;
uniform float u_deck;
out float v_height;
${ROAD_DECK_CUT}
void main(){
  vec4 local=vec4(u_from+position*u_step,1.);
  vec4 at=u_place*local;
  v_height=cityDeckReplaced((u_deckWorld*local).xyz, u_deck) ? ${NO_CITY}. : at.z;
  gl_Position=vec4(at.xy,0.,1.);
}`;
// The engine keeps the corners of its own shapes in two parts, for they are metres from the centre of the Earth.
const SHAPE_VS = `in vec3 position3DHigh;
in vec3 position3DLow;
uniform vec3 u_from;
uniform vec3 u_step;
uniform mat4 u_place;
out float v_height;
void main(){
  vec4 at=u_place*vec4((position3DHigh-u_from)+(position3DLow-u_step),1.);
  v_height=at.z;
  gl_Position=vec4(at.xy,0.,1.);
}`;
const CUT_VS = `in vec2 position;
void main(){gl_Position=vec4(position,0.,1.);}`;
const CUT_FS = `void main(){out_FragColor=vec4(${NO_CITY}.,0.,0.,1.);}`;

const BASE_REACH = [20, 400];   // radius of a vertiport's base or deck; smaller is a mast, larger the skyline

// What one loaded tile or model draws: its buffers and how its corners are stored.
export function shapesOf(model) {
  const shapes = [];
  for (const node of model?._sceneGraph?._runtimeNodes ?? []) {
    for (const {drawCommand} of node?.runtimePrimitives ?? []) {
      const command = drawCommand?._command;
      if (!command?._vertexArray || command.instanceCount > 0) continue;
      const map = command._uniformMap ?? {};
      shapes.push({command, from: map.model_quantizedVolumeOffset_positionMC?.() ?? null,
        step: map.model_quantizedVolumeStepSize_positionMC?.() ?? null});
    }
  }
  return shapes;
}

// The loaded tiles that together stand for everything under one tile. All sizes of a photograph hang on the same walls, so
// the first that is there will do. A plain stand-in comes along while photographs of its houses are still missing: outside
// the view they never come. Those that are there are kept, for its houses are not as high as the true ones, and a roof
// would lie in the shadow of its own stand-in.
export function standing(tile, plain, wanted, chosen) {
  if (!wanted(tile)) return true;
  const own = tile.content?._model?._sceneGraph ? tile.content : null;
  if (own && !plain(tile)) { chosen.push(own); return true; }
  let whole = tile.children?.length > 0;
  for (const child of tile.children ?? []) whole = standing(child, plain, wanted, chosen) && whole;
  if (whole || !own) return whole;
  chosen.push(own);
  return true;
}
const isStandIn = tile => /far/.test(tile?._header?.content?.uri ?? tile?._header?.content?.url ?? '');
const isUnder = (tile, top) => { for (let one = tile?.parent; one; one = one.parent) if (one === top) return true; return false; };

export class CityHeightDraws {
  constructor(C, scene) {
    Object.assign(this, {C, scene});
    this.shapes = new WeakMap();
    this.at = {from: new C.Cartesian3(), step: new C.Cartesian3(1, 1, 1), place: new C.Matrix4(),
      taken: Array.from({length: TAKEN}, () => new C.Cartesian4()), takenHow: new C.Cartesian4()};
    this.scratch = {matrix: new C.Matrix4(), point: new C.Cartesian3()};
    const context = scene.context;
    const uniformMap = {u_from: () => this.at.from, u_step: () => this.at.step, u_place: () => this.at.place,
      u_taken: () => this.at.taken, u_takenHow: () => this.at.takenHow,
      u_deckWorld: () => this.at.deckWorld, u_deck: () => this.at.deck};
    const program = (vertexShaderSource, attributeLocations, fragmentShaderSource = HEIGHT_FS) =>
      C.ShaderProgram.fromCache({context, vertexShaderSource, fragmentShaderSource, attributeLocations});
    this.programs = {};
    try {
      this.programs.tile = program(TILE_VS, {position: 0});
      this.programs.shape = program(SHAPE_VS, {position3DHigh: 0, position3DLow: 1});
      this.programs.bridge = program(BRIDGE_VS, {position: 0});
      this.programs.cut = program(CUT_VS, {position: 0}, CUT_FS);
      this.command = new C.DrawCommand({uniformMap, owner: this});
    } catch (error) { this.destroy(); throw error; }
  }
  get links() { return Object.values(this.programs); }

  // Everything that stands inside a square: the tiles, the grounds the vertiports cut out of them, and the vertiports.
  // `near(centre, radius)` says whether a ball touches the square.
  collect(near, skip = null) {
    const {C, scene} = this, tiles = [], fixed = [], cuts = [], stands = [];
    let deck = 0;
    const wanted = tile => {
      const ball = tile._boundingVolume?.boundingSphere ?? tile.boundingSphere;
      return !ball || near(ball.center, ball.radius);
    };
    const list = scene.primitives;
    for (let i = 0; i < (list?.length ?? 0); i++) {
      const one = list.get(i);
      if (!one || one.show === false) continue;
      if (typeof one.standing === 'function') stands.push(...one.standing(near));   // houses put where the photographs have none (city_infill.js)
      else if (one instanceof C.Cesium3DTileset) {
        const city = 'aerodtPhotoCircle' in one || 'aerodtClippedRings' in one;
        if (!city && !('aerodtGroundStructure' in one) || !one.root) continue;
        if (one.aerodtRoadDeck) deck = one.aerodtRoadDeck;
        standing(one.root, city ? isStandIn : () => false, wanted, tiles);
        for (const ring of (city && one.aerodtClippedRings) || []) if (ring?.length > 2) cuts.push(ring);
      } else if (C.Model && one instanceof C.Model) {
        if (typeof one.id !== 'string' || !one.id.startsWith('vertiport:') || !one.ready) continue;
        const ball = one.boundingSphere;
        if (near(ball.center, ball.radius) && !skip?.(ball.center)) fixed.push(one);
      } else if (C.Primitive && one instanceof C.Primitive && !('aerodtRoute' in one)) {
        for (const command of one._colorCommands ?? []) {
          const ball = command?._boundingVolume, places = command?._shaderProgram?._attributeLocations;
          if (command?._pass !== C.Pass.OPAQUE || places?.position3DHigh !== 0 || places.position3DLow !== 1 || !(ball?.radius > BASE_REACH[0]) ||
              ball.radius > BASE_REACH[1] || !near(ball.center, ball.radius)) continue;
          fixed.push(command);
        }
      }
    }
    return {tiles, fixed, cuts, stands, deck};
  }

  // One call a shape, each at once on the card. `view` is the picture: {context, passState, renderState, framebuffer,
  // place (world offsets from its origin to the picture), origin}.
  *draw({tiles, fixed, cuts, stands = [], deck = 0}, view) {
    for (const content of tiles) {
      if (content.isDestroyed?.()) continue;
      let shapes = this.shapes.get(content);
      if (!shapes?.length) this.shapes.set(content, shapes = shapesOf(content._model));
      const taken = isStandIn(content.tile) ? this.taken(content.tile, tiles, view) : 0;
      // Zero still cuts the obsolete flyover, even facing away from Seoul Bridge.
      const bridge = isBridgePhoto(content.url ?? content.tile?._header?.content?.uri) ? deck : null;
      for (const shape of shapes) if (this.tile(shape, view, taken, bridge)) yield 1;
    }
    if (cuts.length && this.cut(cuts, view)) yield 1;
    for (const one of stands) if (this.tile(one, view)) yield 1;
    for (const one of fixed) {
      if (one._vertexArray) { if (this.shape(one, view)) yield 1; continue; }
      if (one.isDestroyed?.() || one.show === false) continue;
      for (const shape of shapesOf(one)) if (this.tile(shape, view)) yield 1;
    }
  }
  run(command, program, view) {
    const mine = this.command, source = command._vertexArray;
    if (source.isDestroyed?.()) return false;
    mine.vertexArray = source; mine.shaderProgram = program; mine.primitiveType = command._primitiveType;
    mine.count = command._count; mine.offset = command._offset;
    mine.renderState = view.renderState; mine.framebuffer = view.framebuffer;
    view.context.draw(mine, view.passState);
    return true;
  }
  // The grounds under a plain stand-in on which photographs stand already. Says how many.
  taken(top, tiles, view) {
    const {C, at: {taken, takenHow}, scratch: {point}} = this, margin = 2 / view.half;
    const spot = (longitude, latitude) => {
      C.Cartesian3.fromRadians(longitude, latitude, 0, undefined, point);
      C.Cartesian3.subtract(point, view.origin, point);
      C.Matrix4.multiplyByPointAsVector(view.place, point, point);
      return [point.x, point.y];
    };
    let many = 0;
    for (const {tile} of tiles) {
      const region = tile?._header?.boundingVolume?.region;
      if (many === TAKEN || !region || !isUnder(tile, top)) continue;
      const [west, south, east, north] = region, [ax, ay] = spot(west, south), [bx, by] = spot(east, south), [cx, cy] = spot(west, north);
      const wide = Math.hypot(bx - ax, by - ay), x = (bx - ax) / wide, y = (by - ay) / wide, one = taken[many++];
      takenHow.y = x; takenHow.z = y;
      one.x = ((bx + cx) * x + (by + cy) * y) / 2; one.y = ((by + cy) * x - (bx + cx) * y) / 2;
      one.z = wide / 2 + margin; one.w = Math.hypot(cx - ax, cy - ay) / 2 + margin;
    }
    return many;
  }
  tile({command, from, step}, view, taken = 0, deck = null) {
    const {C, at, scratch: {matrix}} = this, zero = C.Cartesian3.ZERO, one = C.Cartesian3.ONE ?? {x: 1, y: 1, z: 1};
    at.takenHow.x = taken;
    C.Cartesian3.clone(from ?? zero, at.from); C.Cartesian3.clone(step ?? one, at.step);
    // Taken from the origin before anything is made short: the card's numbers have seven digits.
    at.deck = deck;
    at.deckWorld = command._modelMatrix ?? C.Matrix4.IDENTITY;
    C.Matrix4.clone(at.deckWorld, matrix);
    matrix[12] -= view.origin.x; matrix[13] -= view.origin.y; matrix[14] -= view.origin.z;
    C.Matrix4.multiply(view.place, matrix, at.place);
    return this.run(command, deck !== null ? this.programs.bridge : this.programs.tile, view);
  }
  shape(command, view) {
    const {C, at} = this, split = C.EncodedCartesian3.fromCartesian(view.origin);
    C.Cartesian3.clone(split.high, at.from); C.Cartesian3.clone(split.low, at.step);
    C.Matrix4.clone(view.place, at.place);
    return this.run(command, this.programs.shape, view);
  }
  // The city's program leaves these grounds out as it draws, so their old buildings are still in its buffers.
  cut(rings, view) {
    const {C, scratch: {point}} = this, corners = [], order = [];
    for (const ring of rings) {
      const flat = ring.map(({longitude, latitude}) => {
        C.Cartesian3.fromDegrees(longitude, latitude, 0, undefined, point);
        C.Cartesian3.subtract(point, view.origin, point);
        C.Matrix4.multiplyByPointAsVector(view.place, point, point);
        return new C.Cartesian2(point.x, point.y);
      });
      if (!flat.some(({x, y}) => Math.abs(x) < 1.2 && Math.abs(y) < 1.2)) continue;
      const first = corners.length / 2;
      for (const {x, y} of flat) corners.push(x, y);
      for (const index of C.PolygonPipeline.triangulate(flat)) order.push(first + index);
    }
    if (!order.length) return false;
    const {context} = view, usage = C.BufferUsage.STATIC_DRAW;
    const vertexArray = new C.VertexArray({context,
      attributes: [{index: 0, componentsPerAttribute: 2,
        vertexBuffer: C.Buffer.createVertexBuffer({context, typedArray: new Float32Array(corners), usage})}],
      indexBuffer: C.Buffer.createIndexBuffer({context, typedArray: new Uint16Array(order), usage, indexDatatype: C.IndexDatatype.UNSIGNED_SHORT})});
    this.run({_vertexArray: vertexArray, _primitiveType: C.PrimitiveType.TRIANGLES, _count: order.length, _offset: 0}, this.programs.cut,
      {...view, renderState: view.replaceState});
    vertexArray.destroy();
    return true;
  }
  destroy() {
    for (const program of this.links) if (!program.isDestroyed?.()) program.destroy();
  }
}
