// A mesh of a vertiport on the graphics card, and what is put there.
//
// Cesium's Primitive takes a geometry apart and puts it together again on its way to the card: positions as two sets of
// floats, a batch table for the colours, for a building of 60,000 corners 20 to 40 ms of a frame, or a round trip through
// two workers. A building stands on one matrix, so none of that is needed: its corners are packed once, 24 bytes each, in
// the worker that computes them (vertiport_mesh_worker.js), and here the buffer goes to the card as it is.
//
// The light, the glass and the weather are the appearance's, as they were (vertiport_materials.js).

export const CORNER_BYTES = 24;
// A corner's normal is longer than 1 where a lamp stands by it (vertiport_forecourt.js), and never twice as long.
const NORMAL_SPAN = 2;

/** Pack parts into one buffer. A part is {positions, normals, indices} with `colour` [r, g, b, a] in bytes for all of it
 * or `colours`, four bytes for each corner, and an `id` where it can be told from the others or taken away.
 * Answers {corners, indices, count, parts: [{id, first, corners, from, count}], centre, radius}. */
export function packCorners(parts) {
  const total = parts.reduce((sum, part) => sum + part.positions.length / 3, 0), count = parts.reduce((sum, part) => sum + part.indices.length, 0);
  const corners = new ArrayBuffer(total * CORNER_BYTES), place = new Float32Array(corners), way = new Int16Array(corners), byte = new Uint8Array(corners);
  const indices = total > 65535 ? new Uint32Array(count) : new Uint16Array(count), kept = [];
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  let first = 0, from = 0;
  for (const {id = null, positions: p, normals: n, indices: faces, colour, colours} of parts) {
    const own = p.length / 3;
    for (let k = 0; k < own; k++) {
      const at = first + k, f = at * 6, s = at * 12 + 6, b = at * 24 + 20, j = k * 3;
      for (let axis = 0; axis < 3; axis++) {
        const v = p[j + axis];
        place[f + axis] = v; way[s + axis] = Math.max(-32767, Math.min(32767, Math.round(n[j + axis] / NORMAL_SPAN * 32767)));
        if (v < low[axis]) low[axis] = v; if (v > high[axis]) high[axis] = v;
      }
      if (colours) for (let c = 0; c < 4; c++) byte[b + c] = colours[k * 4 + c]; else {byte[b] = colour[0]; byte[b + 1] = colour[1]; byte[b + 2] = colour[2]; byte[b + 3] = colour[3];}
    }
    for (let k = 0; k < faces.length; k++) indices[from + k] = first + faces[k];
    kept.push({id, first, corners: own, from, count: faces.length});
    first += own; from += faces.length;
  }
  const centre = total ? low.map((v, k) => (v + high[k]) / 2) : [0, 0, 0];
  let radius = 0;
  for (let f = 0; f < place.length; f += 6) radius = Math.max(radius, (place[f] - centre[0]) ** 2 + (place[f + 1] - centre[1]) ** 2 + (place[f + 2] - centre[2]) ** 2);
  return {corners, indices, count, parts: kept, centre, radius: Math.sqrt(radius)};
}

const VERTEX = pick => `in vec3 position;
in vec4 normalLength;
in vec4 color;
${pick ? 'in vec4 pickColor;\nout vec4 v_pickColor;\n' : ''}out vec3 v_positionEC;
out vec3 v_normalEC;
out vec4 v_color;
void main() {
  v_positionEC = (czm_modelView * vec4(position, 1.0)).xyz;
  v_normalEC = czm_normal * (normalLength.xyz * ${NORMAL_SPAN.toFixed(1)});
  v_color = color;
${pick ? '  v_pickColor = pickColor;\n' : ''}  gl_Position = czm_modelViewProjection * vec4(position, 1.0);
}`;
const HEAD = pick => (pick ? 'in vec4 v_pickColor;\n' : 'uniform vec4 czm_pickColor;\n');

export class SolidMesh {
  // Whether this engine and this scene can carry one. A canvas in a test has neither buffers nor programs.
  static able(C, scene) {
    return Boolean(scene?.context && C?.DrawCommand && C.VertexArray && C.Buffer?.createVertexBuffer && C.ShaderProgram?.fromCache && C.ShaderSource && C.RenderState?.fromCache);
  }
  // `pick`: 'whole' answers `id` wherever it is clicked, 'parts' the part's own id, null nothing.
  constructor(C, scene, {packed, matrix, appearance, id = null, pick = null, shadows = false, show = true}) {
    Object.assign(this, {C, scene, packed, id, pick, shadows, show});
    this.look = appearance; this.matrix = matrix; this.command = null; this.own = []; this.picks = [];
    this.changed = true; this.hidden = new Map();
  }
  get modelMatrix() {return this.matrix;}
  set modelMatrix(matrix) {this.matrix = matrix; if (this.command) this.place();}
  get appearance() {return this.look;}
  set appearance(appearance) {this.look = appearance; this.changed = true;}
  get ready() {return this.command !== null;}
  place() {
    const {C, command, matrix} = this;
    command.modelMatrix = matrix;
    command.boundingVolume = new C.BoundingSphere(C.Matrix4.multiplyByPoint(matrix, new C.Cartesian3(...this.centre), new C.Cartesian3()), this.radius);
  }
  // Take one part away or put it back: its corners all fall on one point.
  showPart(id, show) {
    const part = this.parts?.get(id);
    if (!this.faces || !part) return false;
    const {TypeArray} = part.kept;
    this.faces.copyFromArrayView(show ? part.kept.array : new TypeArray(part.kept.array.length), part.from * TypeArray.BYTES_PER_ELEMENT);
    return true;
  }
  upload(context) {
    const {C, packed} = this, type = C.ComponentDatatype, short = packed.indices instanceof Uint16Array;
    const corners = C.Buffer.createVertexBuffer({context, typedArray: new Uint8Array(packed.corners), usage: C.BufferUsage.STATIC_DRAW});
    this.faces = C.Buffer.createIndexBuffer({context, typedArray: packed.indices, usage: C.BufferUsage.STATIC_DRAW,
      indexDatatype: short ? C.IndexDatatype.UNSIGNED_SHORT : C.IndexDatatype.UNSIGNED_INT});
    const attribute = (index, count, datatype, offset, normalize) => ({index, vertexBuffer: corners, componentsPerAttribute: count, componentDatatype: datatype, normalize,
      offsetInBytes: offset, strideInBytes: CORNER_BYTES});
    const attributes = [attribute(0, 3, type.FLOAT, 0, false), attribute(1, 4, type.SHORT, 12, true), attribute(2, 4, type.UNSIGNED_BYTE, 20, true)];
    if (this.pick === 'parts') {
      const bytes = new Uint8Array(packed.corners.byteLength / CORNER_BYTES * 4), whole = new Uint32Array(bytes.buffer);
      for (const part of packed.parts) {
        const pick = context.createPickId({primitive: this, id: part.id ?? this.id});
        this.picks.push(pick);
        whole.fill(new Uint32Array(new Uint8Array(pick.color.toBytes([])).buffer)[0], part.first, part.first + part.corners);
      }
      attributes.push({index: 3, vertexBuffer: C.Buffer.createVertexBuffer({context, typedArray: bytes, usage: C.BufferUsage.STATIC_DRAW}), componentsPerAttribute: 4,
        componentDatatype: type.UNSIGNED_BYTE, normalize: true, offsetInBytes: 0, strideInBytes: 4});
    } else if (this.pick) this.picks.push(context.createPickId({primitive: this, id: this.id}));
    this.array = new C.VertexArray({context, attributes, indexBuffer: this.faces});
    this.own.push(this.array);
    this.parts = new Map(packed.parts.filter(part => part.id !== null).map(part => [part.id, {from: part.from,
      kept: {array: packed.indices.slice(part.from, part.from + part.count), TypeArray: packed.indices.constructor}}]));
    this.centre = packed.centre; this.radius = packed.radius; this.count = packed.count;
    // On the card now.
    this.packed = null;
  }
  dress(context) {
    const {C, look} = this, parts = this.pick === 'parts', attributeLocations = {position: 0, normalLength: 1, color: 2, ...(parts ? {pickColor: 3} : {})};
    const program = C.ShaderProgram.replaceCache?.({context, shaderProgram: this.program, attributeLocations, vertexShaderSource: new C.ShaderSource({sources: [VERTEX(parts)]}),
      fragmentShaderSource: new C.ShaderSource({sources: [HEAD(parts) + look.getFragmentShaderSource()]})});
    this.program = program;
    const uniformMap = Object.fromEntries(Object.keys(look.uniforms ?? {}).map(name => [name, () => this.look.uniforms?.[name]]));
    if (this.pick === 'whole') uniformMap.czm_pickColor = () => this.picks[0].color; else uniformMap.czm_pickColor = () => this.C.Color.WHITE;
    this.command = new C.DrawCommand({owner: this, vertexArray: this.array, shaderProgram: program, uniformMap, primitiveType: C.PrimitiveType.TRIANGLES, count: this.count,
      pass: look.translucent ? C.Pass.TRANSLUCENT : C.Pass.OPAQUE, renderState: C.RenderState.fromCache(look.getRenderState()),
      castShadows: Boolean(this.shadows), receiveShadows: false, ...(this.pick ? {pickId: parts ? 'v_pickColor' : 'czm_pickColor'} : {})});
    this.changed = false;
    this.place();
  }
  update(frameState) {
    if (this.gone || this.failed || !frameState.passes.render && !(frameState.passes.pick && this.pick)) return;
    if (frameState.mode !== undefined && this.C.SceneMode && frameState.mode !== this.C.SceneMode.SCENE3D) return;
    // A fault here would leave the engine's own frame and stop the map: a mesh that cannot be drawn is left out.
    try {
      if (this.packed) this.upload(frameState.context);
      if (this.changed) this.dress(frameState.context);
    } catch (error) {this.failed = true; console.warn('Vertiport mesh not drawn', this.id, error); return;}
    if (this.show) frameState.commandList.push(this.command);
  }
  isDestroyed() {return Boolean(this.gone);}
  destroy() {
    this.gone = true;
    for (const thing of this.own) thing.destroy?.();
    for (const pick of this.picks) pick.destroy?.();
    this.program?.destroy?.();
    this.own = []; this.picks = []; this.packed = this.command = this.faces = this.array = this.program = null;
    return undefined;
  }
}
