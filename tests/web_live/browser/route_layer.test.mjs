import test from 'node:test';
import assert from 'node:assert/strict';
import {FATO_NODE_RADIUS_M, FILL_ALPHA, FILL_ALPHA_HOVER, LABEL_FAR_METRES, LINE_WIDTH, LINK_LABEL_FAR_METRES,
  NODE_GROUND_METRES, NODE_PIXELS, NODE_PIXELS_HOVER, NODE_PIXELS_MIN, NODE_SETTLE_MS, RouteLayer, TIGHT_COLOR, VISIBLE_METRES,
  altitudeText, corridorWidth, nodeHeight}
  from '../../../visualization/web/route_layer.js';

// A stand-in for the pieces of Cesium the layer touches. Positions keep their
// degrees so a test can read where things were put.
class Cartesian3 {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});} static fromDegrees(lon, lat, h = 0) {return new Cartesian3(lon, lat, h);}}
class Entities {constructor() {this.values = [];} add(d) {const e = {...d}; this.values.push(e); return e;} remove(e) {this.values = this.values.filter(v => v !== e);}}
class Primitives {constructor() {this.values = [];} add(p) {this.values.push(p); return p;} remove(p) {this.values = this.values.filter(v => v !== p);}}
class Primitive {
  constructor(o) {Object.assign(this, o); this.ready = true; this.colors = new Map();}
  getGeometryInstanceAttributes(id) {
    if (!this.geometryInstances.some(i => i.id === id)) return undefined;
    if (!this.colors.has(id)) this.colors.set(id, {color: null});
    return this.colors.get(id);
  }
}
const C = {Cartesian3, Cartesian2: class {constructor(x, y) {this.x = x; this.y = y;}},
  Color: {fromCssColorString: css => ({css, withAlpha(alpha) {return {css, alpha};}})},
  LabelStyle: {FILL_AND_OUTLINE: 'fo'}, VerticalOrigin: {BOTTOM: 'b'}, NearFarScalar: class {constructor(...a) {this.a = a;}},
  DistanceDisplayCondition: class {constructor(near, far) {this.near = near; this.far = far;}},
  PolylineDashMaterialProperty: class {constructor(o) {Object.assign(this, o); this.dashed = true;}},
  ArcType: {NONE: 'none'},
  Geometry: class {constructor(o) {Object.assign(this, o);}}, GeometryAttribute: class {constructor(o) {Object.assign(this, o);}},
  ComponentDatatype: {DOUBLE: 'double'}, PrimitiveType: {TRIANGLES: 'triangles'},
  BoundingSphere: {fromVertices: values => ({vertices: values.length / 3})},
  GeometryInstance: class {constructor(o) {Object.assign(this, o);}},
  ColorGeometryInstanceAttribute: {fromColor: color => ({color}), toValue: (color, result) => Object.assign(result ?? {}, {value: color})},
  DistanceDisplayConditionGeometryInstanceAttribute: {fromDistanceDisplayCondition: condition => ({condition})},
  PerInstanceColorAppearance: class {constructor(o) {Object.assign(this, o);}},
  Primitive};

const nodes = [
  {id: 'rn-a', name: '진입', latitude: 37.53, longitude: 126.93, altitude_m: 304.8, altitude_reference: 'agl'},
  {id: 'rn-b', name: '순항점', latitude: 37.53, longitude: 126.97, altitude_m: 600, altitude_reference: 'msl'},
  {id: 'rn-c', name: '강하점', latitude: 37.55, longitude: 126.99, altitude_m: 600, altitude_reference: 'msl'},
];

test('arrival mesh colours are zero in constructor input, before Cesium becomes ready',async()=>{
 const {layer}=setup();layer.fadeIn=true;
 layer.C={...C,ColorGeometryInstanceAttribute:{...C.ColorGeometryInstanceAttribute,
  fromColor:color=>({value:new Uint8Array([10,20,30,Math.round(color.alpha*255)])})}};
 await layer.show({nodes,links:[{id:'fade',from:'rn-a',to:'rn-b',segment:'F',width_m:300}]});
 for(const instance of layer.primitive.geometryInstances)assert.equal(instance.attributes.color.value[3],0);
 for(const mesh of layer.fadeMeshes){assert.equal(mesh.applied[3],0);assert.equal(mesh.base[3],Math.round(FILL_ALPHA*255));}
});

test('refresh keeps a visible route at full opacity without cancelling a new network arrival',async()=>{
 const {layer}=setup();layer.fadeIn=true;
 layer.C={...C,ColorGeometryInstanceAttribute:{...C.ColorGeometryInstanceAttribute,
  fromColor:color=>({value:new Uint8Array([10,20,30,Math.round(color.alpha*255)])})}};
 const network={nodes,links:[{id:'fade',from:'rn-a',to:'rn-b',segment:'F',width_m:300}]};
 await layer.show(network);
 assert.ok(layer.fadeMeshes.every(item=>item.applied[3]===0));
 layer.groundHeights=async points=>points.map(()=>55);
 await layer.refresh();
 assert.ok(layer.primitive.geometryInstances.every(item=>item.attributes.color.value[3]===Math.round(FILL_ALPHA*255)));
 assert.ok(layer.fadeMeshes.every(item=>item.preserveFade===true));
 assert.ok(layer.owned.filter(item=>item.label||item.point||item.polyline||item.cylinder).every(item=>item.aerodtPreserveFade===true));
 await layer.show({...network});
 assert.ok(layer.fadeMeshes.every(item=>item.applied[3]===0),'a different network still arrives with a fade');
 assert.ok(layer.owned.every(item=>!item.aerodtPreserveFade));
});

test('deck updates during first placement cannot leave a ready map with no routes',async()=>{
 const {layer}=setup();
 const samples=[];
 layer.groundHeights=points=>new Promise(done=>samples.push(height=>done(points.map(()=>height))));
 const opening=layer.show({nodes,fatos,links});
 const first=layer.refresh(),second=layer.refresh();
 samples[0](50);
 await opening;
 assert.ok(layer.lines.size>0 && layer.primitive,'links and corridors exist before the caller uncovers the map');
 assert.equal(layer.position('rn-a').ground,50);
 assert.equal(samples.length,2,'one follow-up survey for both deck changes');
 samples[1](70);
 await Promise.all([first,second]);
 assert.equal(layer.position('rn-a').ground,70);
});

test('a deferred deck update cannot repaint a newer network or a destroyed layer',async()=>{
 for(const dispose of [false,true]){
  const {layer}=setup();
  let release,reads=0;
  layer.groundHeights=points=>{
   if(++reads>1)return Promise.resolve(points.map(()=>60));
   return new Promise(done=>{release=()=>done(points.map(()=>50));});
  };
  const opening=layer.show({nodes,fatos,links});
  const refresh=layer.refresh();
  if(dispose)layer.destroy();
  else await layer.show({nodes:[nodes[1]],links:[]},null,{heights:[70]});
  release();
  await Promise.all([opening,refresh]);
  assert.equal(reads,1);
  assert.equal(layer.lines.size,0);
  assert.equal(layer.markers.size,dispose?0:1);
 }
});

test('superseded ground resolution does not clear and redraw the arriving network',async()=>{
 const {layer}=setup();let release;let calls=0,draws=0;
 layer.groundHeights=async points=>{if(++calls===1)await new Promise(r=>release=r);return points.map(()=>0);};
 const draw=layer.draw.bind(layer);layer.draw=()=>{draws++;draw();};
 const network={nodes,links:[]};
 const old=layer.show(network);await layer.show(network);release();await old;
 assert.equal(draws,1);assert.equal(layer.markers.size,nodes.length);
});
test('transient terrain sampling failure keeps the last ground height for unchanged route endpoints',async()=>{
 const {layer,entities}=setup({ground:50});
 const network={nodes,fatos,links};
 await layer.show(network);
 const position=id=>entities.values.find(e=>e.point&&e.aerodtRoute.id===id)?.position.z;
 const climb=()=>{
   const path=entities.values.find(e=>e.polyline&&e.aerodtRoute?.id==='rl-1')?.polyline.positions;
   return [path?.[0]?.z,path?.at(-1)?.z];
 };
 assert.equal(position('rn-a'),354.8);
 assert.equal(position(fatos[0].id),82);
 assert.deepEqual(climb(),[82,354.8]);

 layer.groundHeights=async()=>{throw Error('terrain temporarily unavailable');};
 await layer.refresh();
 assert.equal(position('rn-a'),354.8,'an AGL waypoint must not jump to sea-level datum');
 assert.equal(position(fatos[0].id),82,'a FATO without a placed deck keeps its ground level');
 assert.deepEqual(climb(),[82,354.8],'the visible climb line keeps both heights');

 layer.groundHeights=async points=>points.map((_,index)=>index===0?NaN:80);
 await layer.refresh();
 assert.equal(position('rn-a'),354.8,'an invalid sample does not replace the one valid for this waypoint');
 assert.equal(position(fatos[0].id),112,'valid heights in the same response still update');
 assert.deepEqual(climb(),[112,354.8]);

 layer.groundHeights=async points=>points.map(()=>70);
 await layer.refresh();
 assert.equal(position('rn-a'),374.8,'a later valid terrain sample replaces the held one');
 assert.deepEqual(climb(),[102,374.8]);
});
test('an unchanged terrain refresh keeps route entities and corridor primitive',async()=>{
 const {layer,entities}=setup({ground:50});
 await layer.show({nodes,fatos,links});
 const before=[...entities.values],primitive=layer.primitive,revision=layer.revision;
 await layer.refresh();
 assert.deepEqual(entities.values,before,'stable waypoints and links must not blink on a redundant refresh');
 assert.equal(layer.primitive,primitive,'stable corridor geometry stays resident');
 assert.equal(layer.revision,revision,'no visual content changed');
 layer.groundHeights=async points=>points.map(()=>65);
 await layer.refresh();
 assert.notEqual(layer.primitive,primitive,'a real height change still rebuilds the route');
 assert.notEqual(layer.revision,revision);
});
test('a refreshed corridor keeps the previous geometry until the replacement is ready',async()=>{
 const {layer,scene}=setup();
 let renderRequests=0;scene.requestRender=()=>{renderRequests++;};
 const network={nodes,links:[links[1]]};
 await layer.show(network);
 renderRequests=0;
 const previous=layer.primitive;
 layer.C={...C,Primitive:class extends Primitive {constructor(options){super(options);this.ready=false;}}};
 layer.groundHeights=async points=>points.map(()=>55);
 await layer.refresh();
 const replacement=layer.primitive;
 assert.notEqual(replacement,previous);
 assert.equal(scene.primitives.values.includes(previous),true,'the rendered corridor stays in the scene');
 assert.equal(previous.show,true);
 assert.equal(replacement.show,false,'the incomplete geometry must not replace it early');
 assert.equal(renderRequests,1,'a demand-rendered scene must prepare the hidden replacement');
 layer.onRendered();
 assert.equal(previous.show,true,'an incomplete replacement cannot produce a blank frame');
 replacement.ready=true;
 layer.onRendered();
 assert.deepEqual(scene.primitives.values,[replacement]);
 assert.equal(replacement.show,true);
 assert.equal(renderRequests,2,'the newly revealed corridor needs a visible frame');
});
test('a superseded corridor refresh and clear release both old and pending primitives',async()=>{
 const {layer,scene}=setup();
 await layer.show({nodes,links:[links[1]]});
 const previous=layer.primitive;
 layer.C={...C,Primitive:class extends Primitive {constructor(options){super(options);this.ready=false;}}};
 layer.groundHeights=async points=>points.map(()=>55);
 await layer.refresh();
 const firstPending=layer.primitive;
 layer.groundHeights=async points=>points.map(()=>60);
 await layer.refresh();
 assert.equal(scene.primitives.values.includes(previous),true);
 assert.equal(scene.primitives.values.includes(firstPending),false,'superseded GPU geometry is released');
 layer.setVisible(false);
 assert.equal(previous.show,false);
 layer.setVisible(true);
 assert.equal(previous.show,true);
 assert.equal(layer.primitive.show,false,'the new incomplete primitive stays hidden');
 layer.clear();
 assert.deepEqual(scene.primitives.values,[]);
});
test('removing the last corridor does not retain its old geometry',async()=>{
 const {layer,scene}=setup();
 await layer.show({nodes,links:[links[1]]});
 assert.equal(scene.primitives.values.length,1);
 await layer.show({nodes:[],links:[]});
 assert.deepEqual(scene.primitives.values,[]);
 assert.equal(layer.previousPrimitive,null);
});
const fatos = [{id: 'fato:vp-1:F1', kind: 'fato', name: '여의도 F1', vertiport: 'vp-1', fato: 'F1', role: 'takeoff', latitude: 37.52, longitude: 126.93, platform_height_m: 2, hover_m: 30}];
const links = [
  {id: 'rl-1', name: '여의도 F1 → 진입', from: 'fato:vp-1:F1', to: 'rn-a', segment: 'C', width_m: null},
  {id: 'rl-2', name: '진입 → 순항점', from: 'rn-a', to: 'rn-b', segment: 'F', width_m: 300},
  {id: 'rl-3', name: '진입 → 강하점', from: 'rn-a', to: 'rn-c', segment: 'F', width_m: 400},
];

function setup({ground = 50, deck = null} = {}) {
  const entities = new Entities(), scene = {primitives: new Primitives()};
  const asked = [];
  const layer = new RouteLayer(C, {entities, scene}, {groundHeights: async points => {asked.push(points); return points.map(() => ground);}, deckTop: () => deck});
  return {layer, entities, scene, asked};
}
test('zoom only resizes markers, preserving line materials, helpers and in-progress mesh fades',async()=>{
 const {layer,entities}=setup();await layer.show({nodes,fatos,links});layer.select('rn-a');
 const owned=[...entities.values],materials=[...layer.lines.values()].map(x=>x.entity.polyline.material);
 const colours=[...layer.fills.keys()].map(id=>layer.primitive.getGeometryInstanceAttributes(id).color);
 layer.restyle=()=>{throw Error('camera scale must not restyle the network');};
 assert.equal(layer.setPixelScale(100),true);
 assert.deepEqual(entities.values,owned,'selected drop-line and all helpers retain identity');
 for(const [i,line] of [...layer.lines.values()].entries())assert.equal(line.entity.polyline.material,materials[i]);
 for(const [i,id] of [...layer.fills.keys()].entries())assert.equal(layer.primitive.getGeometryInstanceAttributes(id).color,colours[i]);
 assert.equal(layer.markers.get('rn-a').entity.point.pixelSize,layer.nodeScale()*NODE_PIXELS_HOVER);
 assert.equal(layer.setPixelScale(10000),false,'already clamped marker size does no rendering work');
});

test('a node stands over the ground for AGL, where it says for absolute, and a FATO hovers over its deck', () => {
  assert.equal(nodeHeight(nodes[0], 50), 354.8);
  assert.equal(nodeHeight(nodes[1], 50), 600);
  assert.equal(nodeHeight(fatos[0], 50, 61.5), 91.5, 'the placed deck top plus the hover height');
  assert.equal(nodeHeight(fatos[0], 50, null), 82, 'not placed yet: ground plus the platform height');
  assert.equal(altitudeText(nodes[0]), '1,000 ft (305 m) AGL');
  assert.equal(altitudeText(nodes[1]), '1,969 ft (600 m) 절대');
  assert.equal(corridorWidth(links[0]), 0, 'a climb is a line');
  assert.equal(corridorWidth(links[2]), 400);
  assert.equal(corridorWidth({segment: 'C', width_m: 300}), 0, 'a width on a non-cruise link is ignored');
});

test('showing a network measures every endpoint once and draws corridors, points, lines, columns and labels', async () => {
  const {layer, entities, scene, asked} = setup({ground: 50, deck: 61.5});
  await layer.show({nodes, fatos, links}, [{id: 'F', color: '#00ffff'}]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].length, 4, 'three waypoints and one FATO in one request');
  assert.equal(scene.primitives.values.length, 1, 'every translucent surface in one primitive');
  const [primitive] = scene.primitives.values;
  assert.equal(primitive.appearance.translucent, true);
  const corridors = primitive.geometryInstances;
  assert.deepEqual(corridors.map(i => i.id), ['link:rl-2', 'link:rl-3', 'trunk:rl-1'], 'the two cruise links, and the level end of the climb');
  assert.equal(corridors[0].attributes.color.color.css, '#00ffff', "the server's colour for the segment");
  assert.equal(corridors[0].attributes.color.color.alpha, FILL_ALPHA);
  const points = entities.values.filter(e => e.point);
  for (const entity of entities.values) {
    if (entity.point) assert.equal(entity.point.disableDepthTestDistance, 0, 'route points do not pierce aircraft');
    if (entity.label) assert.equal(entity.label.disableDepthTestDistance, 0, 'route names and altitude obey scene depth');
  }
  assert.equal(points.length, 4, 'a point per waypoint and FATO, no spheres');
  assert.equal(entities.values.filter(e => e.ellipsoid).length, 0);
  const a = points.find(e => e.aerodtRoute.id === 'rn-a');
  assert.equal(a.position.z, 354.8, 'over the measured ground');
  assert.equal(a.point.pixelSize, NODE_PIXELS);
  const f = points.find(e => e.aerodtRoute.id === 'fato:vp-1:F1');
  assert.equal(f.position.z, 91.5, 'over the deck');
  const column = entities.values.find(e => e.cylinder);
  assert.equal(column.cylinder.length, 30, 'the vertical phase from the deck to the hover point');
  assert.equal(column.cylinder.topRadius, FATO_NODE_RADIUS_M);
  assert.equal(column.position.z, 76.5, 'centred between deck and hover');
  const line = entities.values.find(e => e.polyline && e.aerodtRoute?.id === 'rl-1');
  assert.ok(line, 'the climb is a line');
  assert.equal(line.polyline.width, LINE_WIDTH);
  assert.equal(line.polyline.positions[0].z, 91.5); assert.equal(line.polyline.positions.at(-1).z, 354.8, 'along the height profile');
  assert.ok(Math.abs((line.polyline.positions.at(-1).y - 37.52) * 111320 - 800) < 1, 'over the climb alone: 800 m of 1,113 m');
  assert.equal(entities.values.filter(e => e.polyline && !e.aerodtRoute).length, 0, 'no outlines, no drop line while nothing is selected');
  const labels = entities.values.filter(e => e.label);
  assert.ok(labels.some(e => e.label.text === '진입\n1,000 ft (305 m) AGL'));
  assert.ok(labels.some(e => e.label.text === 'F 진입 → 순항점'));
  assert.ok(labels.some(e => e.label.text === 'C 여의도 F1 → 진입'));
  assert.ok(labels.some(e => /F1 이륙 B/.test(e.label.text)));
  assert.deepEqual(layer.position('rn-a'), {node: nodes[0], longitude: 126.93, latitude: 37.53, height: 354.8, ground: 50, base: 50});
});

test('nothing of a route is drawn from far away: every part carries the same near range', async () => {
  const {layer, entities, scene} = setup({ground: 50, deck: 61.5});
  await layer.show({nodes, fatos, links});
  layer.select('rn-a');
  const far = graphic => graphic.distanceDisplayCondition;
  for (const entity of entities.values) {
    const graphic = entity.point ?? entity.polyline ?? entity.cylinder;
    if (!graphic) continue;
    assert.equal(far(graphic).near, 0);
    assert.equal(far(graphic).far, VISIBLE_METRES, 'points, lines, the drop line and the FATO column');
  }
  for (const instance of scene.primitives.values[0].geometryInstances) {
    assert.equal(instance.attributes.distanceDisplayCondition.condition.far, VISIBLE_METRES, 'corridors');
  }
  // Labels go before the geometry does, and a link's name before a waypoint's.
  const labels = entities.values.filter(e => e.label);
  const waypoint = labels.find(e => e.label.text.startsWith('진입'));
  const link = labels.find(e => e.label.text.startsWith('F '));
  assert.equal(waypoint.label.distanceDisplayCondition.far, LABEL_FAR_METRES);
  assert.equal(link.label.distanceDisplayCondition.far, LINK_LABEL_FAR_METRES);
  assert.ok(LINK_LABEL_FAR_METRES < LABEL_FAR_METRES && LABEL_FAR_METRES < VISIBLE_METRES);
  // A view from 200 km up must hold the whole network: measured over Seoul, its
  // far corner is 205.7 km from that camera, so the limit is not 200 km exactly.
  assert.ok(VISIBLE_METRES >= 210000, 'a 200 km view reaches further than 200 km');
});

test('the name of a link to a pad stands half way up its climb, whichever way it is flown', async () => {
  const {layer, entities} = setup(), own = class {constructor(o) {Object.assign(this, o);}};
  layer.C = {...C, _shadersPerInstanceFlatColorAppearanceVS: ' ', Material: own, Appearance: Object.assign(class extends own {}, {getDefaultRenderState: () => ({})})};
  // 3 km out and no more than 60 m up.
  const pad = {...fatos[0], role: 'both'}, out = {...nodes[0], id: 'far', latitude: pad.latitude + 3000 / 111320, longitude: pad.longitude, altitude_m: 92};
  await layer.show({nodes: [out], fatos: [pad], links: [{id: 'up', name: '출발', from: pad.id, to: 'far', segment: 'C', width_m: null},
    {id: 'down', name: '도착', from: 'far', to: pad.id, segment: 'G', width_m: null}]});
  assert.deepEqual([...layer.fills.keys()], ['trunk:up', 'way:up', `hub:${pad.id}`], 'both share one tube to the deck, and the corridor from where it ends');
  for (const id of ['trunk:up', 'way:up']) assert.deepEqual(layer.fills.get(id).links, ['up', 'down']);
  // Pointed at, the tube is the link that is flown nearest to the pointer.
  assert.deepEqual(layer.pick({id: 'way:up'}), {kind: 'link', id: 'up'});
  layer.C.SceneTransforms = {worldToWindowCoordinates: (_, place) => ({x: place.x, y: place.y})};
  const [x, y] = layer.lines.get('down').positions[3];
  layer.lines.get('up').world = layer.lines.get('up').world.map(place => ({...place, x: place.x + 40}));
  assert.deepEqual(layer.pick({id: 'way:up'}, {x, y}), {kind: 'link', id: 'down'});
  const along = entities.values.filter(e => e.label && e.aerodtRoute?.kind === 'link').map(e => Math.round((e.position.y - pad.latitude) * 111320));
  assert.equal(along.length, 2);
  assert.ok(along.every(metres => Math.abs(metres - 400) < 25), `${along} m from the pad`);
});

test('a link whose endpoint is missing is skipped rather than drawn to nowhere', async () => {
  const {layer, scene, entities} = setup();
  await layer.show({nodes: [nodes[0]], fatos: [], links});
  assert.equal(scene.primitives.values.length, 0, 'no corridor to nowhere');
  assert.equal(entities.values.filter(e => e.polyline).length, 0);
});

test('picks are answered for points, columns, lines and corridors, and nothing else', async () => {
  const {layer, entities, scene} = setup();
  await layer.show({nodes, fatos, links});
  const point = entities.values.find(e => e.point && e.aerodtRoute.id === 'rn-b');
  assert.deepEqual(layer.pick({id: point}), {kind: 'node', id: 'rn-b'});
  const line = entities.values.find(e => e.polyline && e.aerodtRoute?.id === 'rl-1');
  assert.deepEqual(layer.pick({id: line}), {kind: 'link', id: 'rl-1'});
  assert.deepEqual(layer.pick({id: 'link:rl-2', primitive: scene.primitives.values[0]}), {kind: 'link', id: 'rl-2'});
  assert.deepEqual(layer.pick({id: 'trunk:rl-1'}), {kind: 'link', id: 'rl-1'}, 'the level part of a climb is the climb');
  assert.deepEqual(layer.pick({id: 'hub:fato:vp-1:F1'}), {kind: 'node', id: 'fato:vp-1:F1'}, 'the column over a pad');
  assert.equal(layer.pick({id: {name: 'an aircraft entity'}}), null);
  assert.equal(layer.pick({id: 'something:else'}), null);
  assert.equal(layer.pick(undefined), null);
});

test('a corridor pointed at close to one of its waypoints stands for the waypoint', async () => {
  const {layer} = setup();
  // A picture on which a degree is 10,000 pixels.
  layer.C = {...C, SceneTransforms: {worldToWindowCoordinates: (scene, {x, y}) => ({x: (x - 126.93) * 10000, y: (37.53 - y) * 10000})}};
  await layer.show({nodes, fatos, links});
  const pick = (id, x, y) => layer.pick({id}, {x, y}), waypoint = {kind: 'node', id: 'rn-a'}, corridor = {kind: 'link', id: 'rl-2'};
  assert.deepEqual(pick('link:rl-2', 5, 8), waypoint);
  assert.deepEqual(pick('link:rl-2', 20, 0), corridor, 'farther along it is the corridor');
  assert.deepEqual(pick('link:rl-2', 400, 6), {kind: 'node', id: 'rn-b'}, 'the other end');
  layer.setPixelScale(5);
  assert.deepEqual(pick('link:rl-2', 25, 0), waypoint, 'close in, 150 m around the waypoint are 30 pixels');
  layer.setPixelScale(.5);
  assert.deepEqual([pick('link:rl-2', 47, 0), pick('link:rl-2', 49, 0)], [waypoint, corridor], 'and never more than 48');
  assert.deepEqual(pick('trunk:rl-1', 0, 100), {kind: 'link', id: 'rl-1'}, 'a pad has its column to point at');
});

test('two links between the same waypoints are one corridor that says the worst of both', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, links: [links[1], {id: 'back', name: '순항점 → 진입', from: 'rn-b', to: 'rn-a', segment: 'F', width_m: 300}]});
  assert.deepEqual(layer.primitive.geometryInstances.map(i => i.id), ['link:rl-2']);
  assert.deepEqual(entities.values.filter(e => e.aerodtRoute?.kind === 'link').map(e => e.aerodtRoute.id), ['rl-2', 'back'], 'both keep their names');
  const css = () => layer.primitive.getGeometryInstanceAttributes('link:rl-2').color.value;
  layer.setConflicts({back: {tight: 1}});
  assert.equal(css().css, TIGHT_COLOR);
  layer.setConflicts({back: null}); layer.hover({kind: 'link', id: 'back'});
  assert.equal(css().alpha, FILL_ALPHA_HOVER);
});

test('the pair a card is asking about is drawn between the two waypoints until it is answered', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  const count = entities.values.length;
  const preview = () => entities.values.filter(e => (e.polyline?.material?.dashed && !e.aerodtRoute) || (e.label && !e.aerodtRoute && !e.point));
  assert.equal(layer.previewLink('rn-b', 'rn-c'), true);
  const drawn = preview();
  assert.equal(drawn.length, 2, 'a dashed line and the pair it joins, named');
  const [line, label] = drawn;
  assert.equal(line.polyline.positions[0].x, 126.97, 'it starts at one waypoint');
  assert.equal(line.polyline.positions.at(-1).x, 126.99, 'and ends at the other');
  assert.equal(label.label.text, '순항점 → 강하점');
  // Both ends read as chosen while the card asks, so the line is unambiguous.
  const ends = ['rn-b', 'rn-c'].map(id => entities.values.find(e => e.point && e.aerodtRoute.id === id));
  assert.ok(ends.every(e => e.point.pixelSize === NODE_PIXELS_HOVER));
  assert.equal(layer.previewLink('rn-b', 'rn-c'), false, 'the same pair is not redrawn');
  assert.equal(layer.previewLink(null, null), true);
  assert.equal(preview().length, 0, 'answered or given up, it goes');
  assert.equal(entities.values.length, count, 'and leaves nothing behind');
});

test('the names are drawn at the size the display setting asks for, over the labels that already exist', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  const named = text => entities.values.find(e => e.label?.text?.startsWith(text));
  assert.equal(named('진입').label.font, '600 12px sans-serif', 'the size the layer was designed at');
  assert.equal(named('F ').label.font, '600 11px sans-serif');
  const count = entities.values.length;
  assert.equal(layer.setLabelScale(1.4), true);
  assert.equal(named('진입').label.font, '600 16.8px sans-serif', 'written over the label, not redrawn');
  assert.equal(named('F ').label.font, '600 15.4px sans-serif');
  assert.equal(entities.values.length, count, 'nothing was rebuilt');
  assert.equal(layer.setLabelScale(1.4), false, 'the same size again changes nothing');
  assert.equal(layer.setLabelScale('크게'), false, 'and an unusable one is ignored');
  assert.equal(named('진입').label.font, '600 16.8px sans-serif');
  // A network shown afterwards is drawn at the size that is set.
  await layer.show({nodes, fatos, links: []});
  assert.equal(named('진입').label.font, '600 16.8px sans-serif');
});

test('hidden route restyling invalidates the last corridor colour pass',async()=>{
  const {layer}=setup();
  await layer.show({nodes,fatos,links});
  layer.setVisible(false);
  const old=layer.fillRevision;
  assert.ok(Number.isFinite(old)&&old>0,'the first colours of a new primitive are a pass of their own');
  layer.restyle({refreshHelpers:false});
  assert.equal(layer.fillRevision,old,'nothing was written, nothing to look at again');
  layer.hover({kind:'link',id:'rl-2'});
  assert.ok(layer.fillRevision>old);
});

test('hover and selection restyle in place: nothing is rebuilt, the selected waypoint gets its drop line', async () => {
  const {layer, entities, scene} = setup();
  await layer.show({nodes, fatos, links});
  const count = entities.values.length;
  const point = () => entities.values.find(e => e.point && e.aerodtRoute.id === 'rn-a');
  const before = point();
  assert.equal(layer.hover({kind: 'node', id: 'rn-a'}), true);
  assert.equal(layer.hover({kind: 'node', id: 'rn-a'}), false, 'no change reported twice');
  assert.equal(point(), before, 'the same entity, restyled');
  assert.equal(point().point.pixelSize, NODE_PIXELS_HOVER);
  assert.equal(entities.values.length, count);
  layer.hover({kind: 'link', id: 'rl-2'});
  assert.equal(point().point.pixelSize, NODE_PIXELS);
  const [primitive] = scene.primitives.values;
  assert.equal(primitive.getGeometryInstanceAttributes('link:rl-2').color.value.alpha, FILL_ALPHA_HOVER, 'the corridor brightens through its colour attribute');
  assert.equal(primitive.getGeometryInstanceAttributes('link:rl-3').color.value.alpha, FILL_ALPHA);
  layer.hover({kind: 'link', id: 'rl-1'});
  const line = entities.values.find(e => e.polyline && e.aerodtRoute?.id === 'rl-1');
  assert.equal(line.polyline.width, LINE_WIDTH + 2);
  layer.hover(null);
  assert.equal(line.polyline.width, LINE_WIDTH);
  layer.select('rn-a');
  assert.equal(point().point.outlineWidth, 4, 'a ring marks the selection');
  const drops = entities.values.filter(e => e.polyline?.material?.dashed);
  assert.equal(drops.length, 1, 'a dashed drop line under the selected waypoint');
  assert.equal(drops[0].polyline.positions[0].z, 50); assert.equal(drops[0].polyline.positions[1].z, 354.8);
  layer.select(null);
  assert.equal(entities.values.filter(e => e.polyline?.material?.dashed).length, 0);
  // A waypoint the selection cannot be joined to is drawn faint and small, so
  // a click that would only be refused is not made.
  layer.select('rn-a', ['rn-b']);
  const other = entities.values.find(e => e.point && e.aerodtRoute.id === 'rn-b');
  // A waypoint is a ring: the ring carries what it is being asked to show,
  // and the middle is the map seen through dark glass.
  assert.equal(other.point.outlineColor.alpha, 0.28);
  assert.equal(other.point.color.alpha, 0.5 * 0.28);
  assert.equal(other.point.pixelSize, NODE_PIXELS - 2);
  assert.equal(point().point.outlineWidth, 4, 'the selection itself is unaffected');
  layer.select('rn-a');
  assert.equal(other.point.outlineColor.alpha, 1, 'the same selection with nothing blocked puts it back');
  assert.equal(other.point.color.alpha, 0.5);
  layer.select(null);
  layer.setVisible(false);
  assert.ok(entities.values.every(e => e.show === false));
  assert.equal(scene.primitives.values[0].show, false);
  const hiddenEntities=[...entities.values],hiddenPrimitive=layer.primitive,hiddenRevision=layer.revision;
  await layer.refresh();
  assert.equal(scene.primitives.values[0].show, false, 'hidden stays hidden through a refresh');
  assert.ok(entities.values.every((entity,index)=>entity===hiddenEntities[index]),'hidden unchanged routes avoid entity recreation');
  assert.equal(layer.primitive,hiddenPrimitive,'hidden unchanged corridor stays resident');
  assert.equal(layer.revision,hiddenRevision);
  layer.destroy();
  assert.equal(entities.values.length, 0);
  assert.equal(scene.primitives.values.length, 0);
});

test('hovering route links does not rebuild stable conflict, selection and preview helpers',async()=>{
  const {layer,entities}=setup();
  await layer.show({nodes,links});
  layer.setConflicts({'rl-2':{collisions:1,buildings:[{position:{longitude:126.94,latitude:37.53},
    top_m:70,height_m:60,path_m:90,clearance_m:-10,name:'검사 건물',collision:true}]}});
  layer.select('rn-a');
  layer.previewLink('rn-a','rn-b');
  const conflicts=[...layer.conflictEntities],preview=[...layer.previewEntities],drop=layer.drop;
  assert.equal(conflicts.length,2);
  assert.equal(preview.length,2);
  assert.ok(drop);
  let adds=0,removes=0;
  const add=entities.add.bind(entities),remove=entities.remove.bind(entities);
  entities.add=value=>{adds++;return add(value);};
  entities.remove=value=>{removes++;return remove(value);};
  layer.hover({kind:'link',id:'rl-2'});
  layer.hover({kind:'node',id:'rn-a'});
  layer.hover(null);
  layer.fillsPending=true;
  layer.onRendered();
  assert.equal(adds,0,'hover colour changes should not create any Cesium entities');
  assert.equal(removes,0,'the stable annotation entities should remain in the scene');
  assert.deepEqual(layer.conflictEntities,conflicts);
  assert.deepEqual(layer.previewEntities,preview);
  assert.equal(layer.drop,drop);
});

// Cesium takes every write for a change: each marker written is told to all of its visualizers, and one line written
// has all the lines of the network built again.
function watched(layer) {
  const log = [];
  const watch = (graphics, name) => {
    const values = {...graphics};
    for (const key of Object.keys(values)) Object.defineProperty(graphics, key, {get: () => values[key], set: value => {log.push(`${name}.${key}`); values[key] = value;}});
  };
  for (const [id, {entity}] of layer.markers) {watch(entity.point, id); watch(entity.label, `${id} name`);}
  for (const [id, {entity}] of layer.lines) watch(entity.polyline, id);
  for (const id of layer.fills.keys()) watch(layer.primitive.getGeometryInstanceAttributes(id), `${id} corridor`);
  return act => {log.length = 0; act(); return [...log].sort();};
}

test('pointing at the network, leaving it and choosing in it write only what looks different, and once', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  let held = 0, told = 0;
  entities.suspendEvents = () => {held++;}; entities.resumeEvents = () => {held--; told++;};
  const written = watched(layer), node = id => [`${id} name.fillColor`, `${id}.color`, `${id}.outlineColor`, `${id}.pixelSize`];
  assert.deepEqual(written(() => layer.restyle({refreshHelpers: false})), [], 'as it is already');
  assert.deepEqual(written(() => layer.hover({kind: 'link', id: 'rl-1'})), ['rl-1.material', 'rl-1.width', 'trunk:rl-1 corridor.color'],
    'the climb and the level part behind it');
  assert.deepEqual(written(() => layer.hover({kind: 'link', id: 'rl-2'})),
    ['link:rl-2 corridor.color', 'rl-1.material', 'rl-1.width', 'trunk:rl-1 corridor.color']);
  assert.deepEqual(written(() => layer.hover({kind: 'node', id: 'rn-b'})), ['link:rl-2 corridor.color', ...node('rn-b')]);
  assert.deepEqual(written(() => layer.hover(null)), node('rn-b'), 'a drag that begins over a marker starts with this and no more');
  assert.deepEqual(written(() => layer.select('rn-a')), ['rn-a name.fillColor', 'rn-a.color', 'rn-a.outlineColor', 'rn-a.outlineWidth', 'rn-a.pixelSize']);
  assert.deepEqual(written(() => layer.select('rn-a', ['rn-c'])), node('rn-c'));
  assert.deepEqual(written(() => layer.setConflicts({'rl-3': {collisions: 1}})), ['link:rl-3 corridor.color']);
  assert.equal(layer.primitive.getGeometryInstanceAttributes('link:rl-3').color.value.css, '#ff4d4d');
  const quiet = written(() => layer.setQuiet(true));
  for (const name of ['rn-a.color', 'rn-b.color', 'rl-1.material', 'link:rl-2 corridor.color', 'link:rl-3 corridor.color']) assert.ok(quiet.includes(name), name);
  assert.equal(new Set(quiet).size, quiet.length);
  assert.equal(held, 0); assert.ok(told > 0, 'and all of one change is told at once');
  // Drawn again, everything is given its look again.
  await layer.show({nodes, fatos, links});
  assert.equal(layer.primitive.getGeometryInstanceAttributes('link:rl-3').color.value.css, '#ff4d4d');
  assert.equal([...layer.lines.values()][0].entity.polyline.width, LINE_WIDTH);
});

test('a line whose colour a fade holds is coloured where it is, not given another material', async () => {
  const {layer} = setup();
  await layer.show({nodes, fatos, links});
  const {entity} = layer.lines.get('rl-1'), painted = [];
  // As route_geometry_fade.js leaves it.
  const material = entity.polyline.material = {color: {repaint(color) {painted.push(color); return true;}}};
  layer.setConflicts({'rl-1': {collisions: 1}});
  layer.hover({kind: 'link', id: 'rl-1'});
  layer.hover(null);
  layer.clearConflicts();
  assert.equal(entity.polyline.material, material);
  assert.deepEqual(painted, [{css: '#ff4d4d', alpha: 1}, {css: '#ffffff', alpha: 1}, {css: '#ff4d4d', alpha: 1}, {css: layer.segmentColor('C'), alpha: 1}]);
  // A dashed line is another material, whatever holds the colour.
  layer.problems = new Set(['rl-1']); layer.restyle();
  assert.equal(entity.polyline.material.dashed, true);
  layer.problems = new Set(); layer.restyle();
  assert.deepEqual(entity.polyline.material, {css: layer.segmentColor('C'), alpha: 1});
});

test('a zoom re-sizes the markers in steps of a twentieth, and to the pixel once the camera rests', async () => {
  const {layer, entities} = setup(), {now} = performance;
  await layer.show({nodes, fatos, links});
  let clock = 1000, changes = 0;
  entities.suspendEvents = () => {}; entities.resumeEvents = () => {changes++;};
  performance.now = () => clock;
  try {
    const size = () => layer.markers.get('rn-a').entity.point.pixelSize, metres = pixels => NODE_GROUND_METRES / pixels;
    layer.setPixelScale(metres(7));
    assert.ok(Math.abs(size() - 7) < 1e-9);
    const drawn = [];
    changes = 0;
    for (let pixels = 7; pixels > 4; pixels *= .99) {
      clock += 33; layer.setPixelScale(metres(pixels)); layer.onRendered(); drawn.push(size() / pixels);
    }
    assert.ok(drawn.every(ratio => ratio > .999 && ratio < 1.065), `never far from its size: ${Math.max(...drawn)}`);
    assert.ok(changes >= 8 && changes <= 12, `a step each twentieth: ${changes}`);
    // The camera stops between two steps: what is owed is made up, once.
    layer.setPixelScale(metres(4)); const stepped = size();
    assert.ok(Math.abs(layer.setPixelScale(metres(stepped * .97)) - 0) === 0 && size() === stepped);
    clock += NODE_SETTLE_MS - 1; layer.onRendered(); assert.equal(size(), stepped);
    clock += 1; changes = 0; layer.onRendered(); layer.onRendered();
    assert.ok(Math.abs(size() - stepped * .97) < 1e-9); assert.equal(changes, 1);
    // Less than can be seen is left, however long the camera stays.
    layer.setPixelScale(metres(stepped * .96)); clock += 5000; layer.onRendered();
    assert.ok(Math.abs(size() - stepped * .97) < 1e-9);
    // Out and back again owes nothing.
    layer.setPixelScale(metres(stepped * .94)); layer.setPixelScale(metres(stepped * .97)); clock += 5000; changes = 0; layer.onRendered();
    assert.equal(changes, 0);
  } finally {performance.now = now;}
});

// A waypoint is a place in the air, not a dot on a screen. Drawn at a size on
// the ground it behaves like the map does: zoom out and the network becomes a
// fine web instead of a heap of blobs.
test('waypoint markers are drawn at a size on the ground, so pulling the camera back makes them smaller', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  const size = id => entities.values.find(e => e.aerodtRoute?.id === id && e.point).point.pixelSize;
  assert.equal(size('rn-a'), NODE_PIXELS, 'before anything is known about the camera, the symbol size');
  layer.setPixelScale(NODE_GROUND_METRES / (NODE_PIXELS * 4));
  assert.equal(size('rn-a'), NODE_PIXELS, 'close in it is capped: a waypoint never grows into a blob');
  layer.setPixelScale(NODE_GROUND_METRES / 6);
  assert.equal(size('rn-a'), 6, 'from further away it is the ground it covers');
  assert.equal(size('fato:vp-1:F1'), 6, 'a FATO marker goes with it');
  assert.ok(entities.values.find(e => e.aerodtRoute?.id === 'rn-a' && e.point).point.outlineWidth < 2,
    'and its ring thins with it rather than swallowing the dot');
  layer.setPixelScale(NODE_GROUND_METRES);
  assert.equal(size('rn-a'), NODE_PIXELS_MIN, 'far out it stops where it can still be seen and pointed at');
  assert.equal(layer.setPixelScale(0), false, 'a scale that could not be measured leaves them as they are');
  assert.equal(size('rn-a'), NODE_PIXELS_MIN, 'rather than snapping back to the symbol size');
  assert.equal(layer.setPixelScale(NODE_GROUND_METRES * 1.005), false, 'a change too small to see is not worth a restyle');
  layer.setPixelScale(NODE_GROUND_METRES / 6);
  layer.hover({kind: 'node', id: 'rn-a'});
  assert.equal(size('rn-a'), NODE_PIXELS_HOVER * 6 / NODE_PIXELS, 'what is pointed at still stands out, in proportion');
  assert.ok(size('rn-a') > size('rn-b'));
});

test('the network drops to background while another tool owns the map, and comes back unchanged', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  const line = [...layer.lines.values()][0].entity;
  const marker = [...layer.markers.values()][0].entity;
  const labelled = entities.values.filter(entity => entity.label);
  const before = {line: line.polyline.material.alpha, marker: marker.point.color.alpha,
    labels: labelled.every(entity => entity.label.show)};
  assert.equal(before.labels, true);

  assert.equal(layer.setQuiet(true), true);
  assert.ok(line.polyline.material.alpha < before.line, 'lines fade');
  assert.ok(marker.point.color.alpha < before.marker, 'so do the waypoints');
  // Names are the first thing to go: a hundred link names over another layer's
  // work is what makes the map unreadable.
  assert.equal(labelled.some(entity => entity.label.show), false);
  assert.equal(layer.setQuiet(true), false, 'saying it twice changes nothing');

  assert.equal(layer.setQuiet(false), true);
  assert.equal(line.polyline.material.alpha, before.line);
  assert.equal(marker.point.color.alpha, before.marker);
  assert.equal(labelled.every(entity => entity.label.show), true);
  // Quiet is a way of drawing, not a change to the network or to what is shown.
  assert.equal(entities.values.length, labelled.length + entities.values.filter(e => !e.label).length);
});

test('the operator\u2019s own label setting survives a spell in the background', async () => {
  const {layer, entities} = setup();
  await layer.show({nodes, fatos, links});
  layer.setLabelsVisible(false);
  const labelled = entities.values.filter(entity => entity.label);
  assert.equal(labelled.some(entity => entity.label.show), false);
  layer.setQuiet(true);
  layer.setQuiet(false);
  assert.equal(labelled.some(entity => entity.label.show), false, 'labels were off before and stay off');
  layer.setLabelsVisible(true);
  assert.equal(labelled.every(entity => entity.label.show), true);
});

test('both FATO uses independent departure and arrival heights, with reversible unsaved preview', async () => {
  const {layer} = setup({deck: 61.5});
  const fato = {...fatos[0], role: 'both', takeoff_height_m: 45, landing_height_m: 75};
  const out = links[0], incoming = {id:'arrival',from:'rn-a',to:fato.id,segment:'G',name:'arrival'};
  await layer.show({nodes,fatos:[fato],links:[out,incoming]});
  assert.equal(layer.lines.get(out.id).positions[0][2], 106.5);
  assert.equal(layer.lines.get(incoming.id).positions.at(-1)[2], 136.5);
  layer.previewVertiportHeights('vp-1',{takeoff_height_m:90,landing_height_m:120});
  assert.equal(layer.heightPreviewEntities.filter(e=>e.polyline).length,4,'two links and two vertical phases');
  const endpoints=layer.linkEndpoints(out,{vertiportId:'vp-1',heights:{takeoff_height_m:90,landing_height_m:120}});
  assert.equal(endpoints.from.height,151.5);
  assert.equal(layer.linkEndpoints(incoming,{vertiportId:'vp-1',heights:{landing_height_m:120}}).to.height,181.5);
  assert.equal(layer.lines.get(out.id).positions[0][2],106.5,'saved drawing remains unchanged');
  assert.equal(fato.takeoff_height_m,45,'preview never mutates network');
  layer.previewVertiportHeights(null);
  assert.equal(layer.heightPreviewEntities.length,0);
});

test('both FATO shows the separate landing vertical phase and defaults missing heights to thirty metres', async () => {
  const {layer,entities}=setup({deck:61.5});
  const fato={...fatos[0],role:'both',takeoff_height_m:45,landing_height_m:75};
  await layer.show({nodes,fatos:[fato],links:[]});
  assert.ok(entities.values.some(e=>e.label?.text === 'F1 착륙 J' && e.position.z===136.5));
  const {hover_m,...legacy}=fatos[0];
  assert.equal(nodeHeight(legacy,50,61.5),91.5);
});

test('globe conflict preview filters the facility and sends direction-specific absolute endpoints without saving', async () => {
  const {LiveGlobe}=await import('../../../visualization/web/globe.js');
  const {layer}=setup({deck:61.5});
  const fato={...fatos[0],role:'both',takeoff_height_m:45,landing_height_m:75};
  await layer.show({nodes,fatos:[fato],links:[...links,{id:'arrival',from:'rn-a',to:fato.id,segment:'G'}]});
  const globe={routeLayer:layer,groundHeights:async points=>points.map(()=>50),clearedGround:[]};
  const request=await LiveGlobe.prototype.routeConflictRequest.call(globe,null,{vertiportId:'vp-1',heights:{takeoff_height_m:90,landing_height_m:120}});
  assert.deepEqual(request.links.map(l=>l.id),['rl-1','arrival']);
  assert.equal(request.links[0].from.height,151.5);
  assert.equal(request.links[1].to.height,181.5);
  assert.deepEqual(request.links.map(l=>l.pad),['from','to'],'the climb and the approach end beside their pad');
  assert.ok(request.links[0].grounds.every(h=>h===50));
  assert.equal(fato.takeoff_height_m,45);
  layer.previewVertiportHeights('vp-1',{takeoff_height_m:90,landing_height_m:120});
  layer.setHeightPreviewConflicts({'rl-1':{collisions:1},arrival:{tight:1}});
  const colours=layer.heightPreviewEntities.filter(e=>e.polyline).map(e=>e.polyline.material.color.css);
  assert.deepEqual(colours,['#ff4d4d','#ff4d4d','#ff9a9a','#ff9a9a']);
  assert.equal(layer.conflicts.size,0,'preview reports never overwrite saved route checks');
});

test('terrain-only preview conflict is red and a failed terrain sample is marked unavailable', async () => {
  const {LiveGlobe}=await import('../../../visualization/web/globe.js');
  const {layer}=setup({deck:61.5});
  await layer.show({nodes,fatos,links});
  layer.previewVertiportHeights('vp-1',{takeoff_height_m:90,landing_height_m:120});
  layer.setHeightPreviewConflicts({'rl-1':{collisions:0,terrain_collisions:1}});
  assert.equal(layer.heightPreviewEntities[0].polyline.material.color.css,'#ff4d4d');
  const request=await LiveGlobe.prototype.routeConflictRequest.call({routeLayer:layer,groundHeights:async()=>{throw Error('missing terrain');}},null,{vertiportId:'vp-1'});
  assert.equal(request.links[0].terrain_available,false);
});

test('an early AGL sample keeps network order and the current deck still determines the final FATO',async()=>{
 const {layer}=setup();let reads=0,deck=0;
 layer.groundHeights=async pts=>{reads++;return pts.map((_,i)=>37+i);};
 layer.deckTop=()=>deck;
 const field={...nodes[0],id:'ramp',kind:'fato',vertiport:'VP',platform_height_m:9};
 const network={nodes,fatos:[field],links:[]};
 const heights=layer.measureHeights(network);
 assert.equal(reads,1);assert.equal(layer.placed.size,0);
 deck=88;
 await layer.show(network,null,{heights:await heights});
 assert.equal(reads,1);assert.equal(layer.placed.get('rn-a').ground,37);
 assert.equal(layer.placed.get('ramp').ground,40);assert.equal(layer.placed.get('ramp').base,88);
 await layer.refresh();assert.equal(reads,2,'explicit changes request fresh terrain');
});

test('overview delays glyph layout only, honors quiet mode and prepares unchanged names before their distance gate',()=>{
 const {layer,scene}=setup();
 const eye={x:0,y:0,z:125000};scene.camera={positionWC:eye};
 const entry=layer.add({...layer.label({x:0,y:0,z:0},'airport',{far:18000}),point:{pixelSize:5}});
 const remote=layer.add(layer.label({x:0,y:60000,z:0},'future',{far:18000}));
 assert.equal(entry.show,true);assert.equal(entry.point.pixelSize,5);
 assert.equal(entry.label.show,false);
 layer.setLabelsVisible(false);layer.setLabelsVisible(true);
 assert.equal(entry.label.show,false);
 layer.setQuiet(true);eye.z=18250;
 layer.prepareLabels();
 assert.equal(entry.label.show,false);
 layer.setLabelScale(1.5);layer.setQuiet(false);
 layer.prepareLabels();
 assert.equal(entry.label.show,true);
 assert.equal(entry.label.font,'600 18px sans-serif');
 assert.equal(entry.label.distanceDisplayCondition.far,18000);
 assert.equal(remote.label.show,false);
 layer.clear();eye.y=60000;layer.prepareLabels();
 assert.equal(remote.label.show,false);
});
test('a low view prepares only the text due at its actual reading distance and leaves the route intact',()=>{
 const scene={primitives:new Primitives(),camera:{positionWC:{x:0,y:0,z:0},positionCartographic:{height:100}}};
 const layer=new RouteLayer(C,{entities:new Entities(),scene,camera:scene.camera},{fadeIn:true});
 const put=(x,far)=>layer.add({...layer.label({x,y:0,z:0},String(x),{far}),point:{pixelSize:3}});
 // Waypoints reach 3300 m here. A link's reach is only 18/25 of that.
 const lead=put(4299,25000),later=put(4301,25000),link=put(4000,18000),last=put(26001,25000);
 assert.ok(lead.label.show&&!later.label.show&&!link.label.show&&!last.label.show);
 assert.equal(link.point.pixelSize,3);assert.ok(link.show);
 layer.prepareOpeningLabels({inReach:true});
 assert.equal(layer.openingLabels,0);
 layer.prepareLabels();
 assert.equal(layer.waitingLabels.size,3);
 // Vertical travel changes the reach faster than the eye moves.
 scene.camera.positionCartographic.height=101;
 layer.prepareLabels();assert.ok(later.label.show&&!link.label.show);
 scene.camera.positionCartographic.height=5000;
 layer.prepareLabels();assert.ok(link.label.show&&!last.label.show);
 assert.equal(link.label.distanceDisplayCondition.far,18000);
 scene.camera.positionWC.x=2;layer.prepareLabels();assert.ok(last.label.show);
 assert.equal(layer.waitingLabels.size,0);
});
test('a change of ground with a still camera, and leaving 3D, both wake the remaining name queue',()=>{
 const mode={SCENE3D:3,SCENE2D:2};
 const camera={positionWC:{x:0,y:0,z:0},positionCartographic:{height:500}};
 const globe={tilesLoaded:false,getHeight(){return this.tilesLoaded?0:500;}};
 const scene={mode:3,primitives:new Primitives(),camera,globe};
 const layer=new RouteLayer({...C,SceneMode:mode},{entities:new Entities(),scene,camera},{fadeIn:true});
 const put=x=>layer.add(layer.label({x,y:0,z:0},String(x),{far:25000}));
 const close=put(6000),far=put(9000);
 layer.prepareLabels();assert.ok(!close.label.show&&!far.label.show);
 globe.tilesLoaded=true;
 layer.prepareLabels();assert.ok(close.label.show&&!far.label.show);
 scene.mode=2;
 layer.prepareLabels();assert.ok(far.label.show);
});

test('large route label arrivals spread glyph work across frames and start at the camera',()=>{
 const {layer,scene}=setup(),eye={x:0,y:0,z:120000};scene.camera={positionWC:eye};
 const names=Array.from({length:96},(_,i)=>layer.add(layer.label({x:95-i,y:0,z:0},'A'+i,{far:18000})));
 eye.z=100;layer.prepareLabels();
 assert.ok(names.at(-1).label.show);assert.ok(!names[0].label.show);
 const remaining=layer.waitingLabels.size;assert.ok(remaining>64);
 layer.prepareLabels();assert.ok(layer.waitingLabels.size<remaining,'stationary camera continues work');
 for(let i=0;i<20;i++)layer.prepareLabels();
 assert.equal(layer.waitingLabels.size,0);
});
test('an operations cover can stage a bounded set of glyphs, with original distances and quiet mode intact',()=>{
 const {layer,scene}=setup();scene.camera={positionWC:{x:0,y:0,z:125000}};
 const labels=Array.from({length:700},(_,i)=>layer.add(layer.label({x:i,y:0,z:0},'B'+i,{far:18000})));
 layer.prepareLabels();assert.equal(layer.waitingLabels.size,700);
 layer.prepareOpeningLabels();layer.prepareLabels();
 assert.ok(layer.waitingLabels.size<700&&layer.waitingLabels.size>660);
 for(let i=0;i<70;i++)layer.prepareLabels();
 assert.ok(layer.waitingLabels.size>=188);
 assert.equal(labels[0].label.distanceDisplayCondition.far,18000);
 layer.setQuiet(true);const before=layer.waitingLabels.size;layer.prepareOpeningLabels();layer.prepareLabels();
 assert.equal(layer.waitingLabels.size,before);assert.equal(layer.openingLabels,0);
 layer.clear();assert.equal(layer.waitingLabels.size,0);
});
test('an opening warms nearby route names once per drawing, with a smaller mobile budget',()=>{
 for(const handheld of [false,true]){
  const {layer,scene}=setup(),eye=scene.camera={positionWC:{x:0,y:0,z:125000}};
  const names=Array.from({length:700},(_,i)=>layer.add(layer.label({x:(700-i)*100,y:0,z:0},'B'+i,{far:18000})));
  layer.prepareOpeningLabels({handheld});
  const total=layer.openingLabels;
  assert.ok(total>0&&total<=(handheld?64:128));
  layer.prepareLabels();
  assert.ok(names.at(-1).label.show&&!names[0].label.show,'warm the names closest to view first');
  const left=layer.openingLabels;
  layer.prepareOpeningLabels({handheld});assert.equal(layer.openingLabels,left,'already under way');
  for(let i=0;i<10&&layer.openingLabels;i++)layer.prepareLabels();
  layer.prepareOpeningLabels({handheld});assert.equal(layer.openingLabels,0,'second stability wait');
  assert.equal(layer.waitingLabels.size,700-total);
  eye.positionWC={x:70000,y:0,z:100};
  layer.prepareLabels();assert.equal(names[0].label.show,true,'a distant name still comes into reach');
  layer.clear();
  layer.add(layer.label({x:0,y:0,z:0},'other',{far:18000}));
  layer.prepareOpeningLabels({handheld});assert.equal(layer.openingLabels,1,'new network');
 }
});
test('the watch overview never waits for label glyphs clipped well before the camera',()=>{
 const {layer,scene}=setup();
 scene.camera={positionWC:{x:0,y:0,z:125000}};
 const far=layer.add(layer.label({x:0,y:0,z:0},'far',{far:18000}));
 const near=layer.add(layer.label({x:0,y:0,z:0},'near',{far:54000}));
 scene.camera.positionWC={x:0,y:0,z:53000};
 layer.prepareOpeningLabels({inReach:true,handheld:true});
 assert.equal(layer.openingLabels,1);
 layer.prepareLabels();
 assert.ok(near.label.show&&!far.label.show);
 scene.camera.positionWC={x:0,y:0,z:13000};
 layer.prepareLabels();
 assert.ok(far.label.show,'a zoom should still reveal the remaining names');
 layer.clear();
});
test('switching from an overview to flat view hands label distances back to the renderer',()=>{
 const {layer,scene}=setup();layer.C={...C,SceneMode:{SCENE3D:3,SCENE2D:2}};
 scene.mode=3;scene.camera={positionWC:{x:0,y:0,z:96000}};
 const label=layer.add(layer.label({x:0,y:0,z:0},'area',{far:26000})).label;
 assert.equal(label.show,false);
 scene.mode=2;layer.prepareLabels();
 assert.equal(label.show,true);
});
