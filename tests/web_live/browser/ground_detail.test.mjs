// The surface the ground and the water are given close to the eye
// (visualization/web/ground_detail.js): what the shader is told each frame, how it
// follows the scene's light and wind, how the water's level is found, and that the drone field draws
// it in both of its views.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GROUND_DETAIL, GROUND_DETAIL_SOURCE, GroundDetail, flatWaterLevel} from '../../../visualization/web/ground_detail.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
// Just enough Cesium: vectors, and a view matrix applied to a direction (column-major 4x4).
class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static fromElements(x, y, z, out) {Object.assign(out, {x, y, z}); return out;}
  static subtract(a, b, out) {Object.assign(out, {x: a.x - b.x, y: a.y - b.y, z: a.z - b.z}); return out;}
  static dot(a, b) {return a.x * b.x + a.y * b.y + a.z * b.z;}
}
const Matrix4 = {multiplyByPointAsVector: (m, v, out) => Object.assign(out, {
  x: m[0] * v.x + m[4] * v.y + m[8] * v.z, y: m[1] * v.x + m[5] * v.y + m[9] * v.z, z: m[2] * v.x + m[6] * v.y + m[10] * v.z})};
class Material {constructor(options) {this.type = options.fabric.type; this.source = options.fabric.source; this.uniforms = options.fabric.uniforms;}}
const C = {Cartesian3, Matrix4, Material};
// A field whose east is world +Y, north world +Z and up world +X, standing at (1000, 2000, 3000).
const frame = [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1000, 2000, 3000, 1];
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const viewer = (positionWC, viewMatrix = identity) => ({camera: {positionWC, viewMatrix}, scene: {globe: {material: undefined}}});

test('the shader is fixed to the ground, fades with distance and pixel size, and asks the terrain for nothing extra', () => {
  const source = GROUND_DETAIL_SOURCE;
  assert.match(source, /czm_material czm_getMaterial\(czm_materialInput materialInput\)/);
  // Cesium demands vertex normals of the terrain (and drops the material without them) on either word.
  assert.doesNotMatch(source, /slope|normalEC/);
  // Words GLSL ES 3 keeps for itself: one of them as a name stops the whole globe from compiling.
  assert.doesNotMatch(source, /\b(float|vec2|vec3|vec4) (patch|flat|sample|filter|common|input|output|active|half|fixed|step|smooth|centroid)\b/);
  assert.match(source, /dot\(eastEC, toGround\), dot\(northEC, toGround\)\) \+ eyeM\.xy/, 'fixed to the ground, not to the screen');
  assert.match(source, /\(1\.0 - smoothstep\(reachM\.x, reachM\.y, away\)\) \* reachM\.z \* dry/);
  assert.match(source, /return smoothstep\(1\.5, 4\.0, size \/ pixel\);/, 'nothing smaller than a pixel');
  assert.match(source, /mod\(cell, 289\.0\)/);
  assert.match(source, /if \(reach <= 0\.0 && wet <= 0\.0\) \{\s+return material;/, 'no work where there is nothing to draw');
  assert.ok(GROUND_DETAIL.nearM < GROUND_DETAIL.farM && GROUND_DETAIL.farM <= 200, 'near the eye only');
  assert.ok(GROUND_DETAIL.strength > 0 && GROUND_DETAIL.strength <= 1);
});

test('the lumps are lit by the scene\'s sun, darker in their hollows, and leave lower ground (the river) alone', () => {
  const source = GROUND_DETAIL_SOURCE;
  // Five sizes of unevenness, from a stride down to a finger's width.
  const sizes = [...source.slice(source.indexOf('float aerodtLumps'), source.indexOf('float aerodtRipples')).matchAll(/aerodtSeen\(([\d.]+), pixel\)/g)].map(m => Number(m[1]));
  assert.equal(sizes.length, 5);
  assert.ok(Math.max(...sizes) >= 2 && Math.min(...sizes) <= .06);
  assert.match(source, /vec3 sun = normalize\(vec3\(sunM\.xy, max\(sunM\.z, 0\.12\)\)\);/);
  assert.match(source, /float lit = \(dot\(facing, sun\) - sun\.z\) \/ \(0\.35 \+ 0\.65 \* sun\.z\);\s+float shade/, 'level ground is neither lit nor shaded');
  assert.match(source, /float shade = clamp\(lit \* lightM\.x, -1\.0, 1\.0\);/);
  assert.match(source, /float hollow = \(0\.5 - here\) \* lightM\.y;/);
  assert.match(source, /float dry = smoothstep\(levelM\.x - levelM\.z, levelM\.x - levelM\.y, materialInput\.height\);/);
  const [keeps, none] = GROUND_DETAIL.belowM;
  assert.ok(keeps > 1 && none > keeps && none < 5.5, 'gone before the river, 5.5 m below the Gwangnaru field');
  // Light is a warm pale colour laid on, shade a cool dark one: a globe material cannot multiply.
  assert.match(source, /tone > 0\.0 \? vec3\(1\.0, 0\.96, 0\.84\) : vec3\(0\.03, 0\.045, 0\.06\)/);
});

test('each picture is told where its camera is over the field, which way it faces and the field\'s level', () => {
  const v = viewer(new Cartesian3(1000 + 1.6, 2000 + 12, 3000 - 7));
  let level = null;
  const detail = new GroundDetail(C, v, () => frame, {level: () => level});
  assert.equal(v.scene.globe.material, detail.material, 'it is the globe\'s material');
  const u = detail.material.uniforms;
  assert.deepEqual([u.reachM.x, u.reachM.y, u.reachM.z], [GROUND_DETAIL.nearM, GROUND_DETAIL.farM, GROUND_DETAIL.strength]);
  assert.deepEqual([u.levelM.y, u.levelM.z], [...GROUND_DETAIL.belowM]);
  detail.update();
  assert.ok(Math.abs(u.eyeM.x - 12) < 1e-9 && Math.abs(u.eyeM.y - -7) < 1e-9, '12 m east and 7 m south of the origin');
  assert.deepEqual([u.eastEC.x, u.eastEC.y, u.eastEC.z], [0, 1, 0]);
  assert.deepEqual([u.northEC.x, u.northEC.y, u.northEC.z], [0, 0, 1]);
  assert.ok(u.levelM.x < -1e5, 'ground with one level everywhere: nothing is below it');
  level = 32.7; detail.update();
  assert.equal(u.levelM.x, 32.7);
  // A view turned a quarter about world X: world Y goes to eye Z, world Z to eye -Y.
  v.camera.viewMatrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  v.camera.positionWC = new Cartesian3(1000, 2000 - 3, 3000 + 40);
  detail.update();
  assert.deepEqual([u.eastEC.x, u.eastEC.y, u.eastEC.z], [0, 0, 1]);
  assert.deepEqual([u.northEC.x, u.northEC.y, u.northEC.z], [0, -1, 0]);
  assert.ok(Math.abs(u.eyeM.x - -3) < 1e-9 && Math.abs(u.eyeM.y - 40) < 1e-9);
  // Without a level given at all it is the same as one level everywhere.
  const plain = new GroundDetail(C, viewer(new Cartesian3(1000, 2000, 3000)), () => frame);
  plain.update();
  assert.ok(plain.material.uniforms.levelM.x < -1e5);
});

test('the light follows the look: where the sun stands, flatter under cloud and after dark', () => {
  const detail = new GroundDetail(C, viewer(new Cartesian3(1000, 2000, 3000)), () => frame);
  const u = detail.material.uniforms, light = look => {detail.setLight(lookParameters(look)); return {sun: [u.sunM.x, u.sunM.y, u.sunM.z], shade: u.lightM.x, hollow: u.lightM.y};};
  const fair = light({time: 'afternoon', weather: 'fair'}), cloudy = light({time: 'afternoon', weather: 'cloudy'});
  const sunset = light({time: 'sunset', weather: 'clear'}), night = light({time: 'night', weather: 'clear'});
  assert.ok(Math.abs(Math.hypot(...fair.sun) - 1) < 1e-9, 'a direction');
  assert.ok(fair.sun[2] > .3 && fair.sun[0] < 0, 'an afternoon sun: up, and in the west');
  assert.ok(sunset.sun[2] < fair.sun[2] && sunset.sun[2] > 0, 'lower at sunset, never below the ground');
  assert.ok(cloudy.shade < fair.shade * .6, `under cloud the lit sides go (${cloudy.shade} against ${fair.shade})`);
  assert.ok(cloudy.hollow > fair.hollow, 'and the hollows are what is left');
  assert.ok(night.shade < fair.shade);
  for (const value of [fair, cloudy, sunset, night]) assert.ok(value.shade >= .25 && value.shade <= 1 && value.hollow >= .3 && value.hollow <= .5);
  // Nothing usable: what it had stays.
  const before = {...u.sunM};
  detail.setLight(null); detail.setLight({light: {vector: [1, NaN, 0]}});
  assert.deepEqual({...u.sunM}, before);
});

test('the field can be moved under it, and it leaves the globe as it found it', () => {
  let current = frame;
  const v = viewer(new Cartesian3(1005, 2000, 3000));
  const detail = new GroundDetail(C, v, () => current);
  detail.update();
  assert.equal(detail.material.uniforms.eyeM.x, 0);
  current = [...frame]; current[13] = 1990;
  detail.update();
  assert.equal(detail.material.uniforms.eyeM.x, 10, 'the origin moved 10 m west: the camera is 10 m east of it');
  let releases=0;
  detail.material.destroy=()=>{releases++;};
  detail.destroy();detail.destroy();
  assert.equal(releases,1,'the owned water-mask texture is released once');
  assert.equal(v.scene.globe.material, undefined);
  const other = {type: 'someone else'};
  const second = new GroundDetail(C, v, () => current);
  v.scene.globe.material = other;
  second.destroy();
  assert.equal(v.scene.globe.material, other, 'a material put there by someone else is left alone');
});

test('water is the one level many low samples of the ground share', () => {
  // Round the Gwangnaru field (ground 32.72 m): the river is 27.16 m wherever it is sampled.
  const river = Array(34).fill(27.16), land = [32.5, 33, 34, 35.2, 31.3, 31.5, 33.7, 36.5, 37.8, 38.3, 39, 37.2, 36.2, 40, 40.8, 41, 41.3, 41.8, 42.7, 39.7];
  const level = flatWaterLevel([...land, ...river, 27.47, 27.72, 27.0, 27.15, 27.12], 32.72);
  assert.ok(Math.abs(level - 27.16) < .02, `the river's own level (${level})`);
  // A valley is low but not flat: no water.
  assert.equal(flatWaterLevel([...land, 27.1, 26.2, 25.4, 28.3, 24.9, 23.7, 22.8, 29.1], 32.72), null);
  // Ground that is all at about the field's level: no water.
  assert.equal(flatWaterLevel(Array(48).fill(32.7), 32.72), null);
  // A puddle of a few samples among many is not enough to call it.
  assert.equal(flatWaterLevel([...Array(90).fill(33), 27.16, 27.16, 27.16], 32.72), null);
  // Nothing sampled yet, or no field level.
  assert.equal(flatWaterLevel([], 32.72), null);
  assert.equal(flatWaterLevel([undefined, NaN], 32.72), null);
  assert.equal(flatWaterLevel(river, NaN), null);
});

test('the water mirrors the sky by how glancing the look is, glitters with the sun, and runs before the wind', () => {
  const source = GROUND_DETAIL_SOURCE;
  assert.match(source, /float wet = \(1\.0 - smoothstep\(waterM\.x \+ shoreM\.x, waterM\.x \+ shoreM\.y, materialInput\.height\)\)/, 'only at the level of the water');
  assert.match(source, /float mirror = 0\.02 \+ 0\.98 \* pow\(glance, 5\.0\);/, 'Fresnel: little looking down, nearly all across it');
  assert.match(source, /vec3 back = reflect\(from, facing\);/);
  assert.match(source, /float glint = pow\(max\(dot\(back, sun\), 0\.0\), tight\)/);
  assert.match(source, /\* wet \* step\(0\.0, sunM\.z\)\);/, 'no glitter from a sun below the ground');
  assert.match(source, /vec2 water = vec2\(dot\(ground, windM\.xy\), dot\(ground, vec2\(-windM\.y, windM\.x\)\)\);/);
  const lengths = [...source.slice(source.indexOf('float aerodtRipples'), source.indexOf('vec4 aerodtOver')).matchAll(/aerodtSeen\(([\d.]+), pixel\)/g)].map(m => Number(m[1]));
  assert.equal(lengths.length, 3);
  const [bank, shore] = GROUND_DETAIL.shoreM;
  assert.ok(bank > 0 && shore > bank && shore < 1, 'the bank starts within a metre above the water');
  // Dry ground and water never share a point: the lumps of the field stop above where the water starts.
  assert.ok(5.5 - GROUND_DETAIL.belowM[1] > shore, 'at Gwangnaru, 5.5 m between field and river');
});

test('the water is told its level, the wind and the time, and stands still when motion is reduced', () => {
  const detail = new GroundDetail(C, viewer(new Cartesian3(1000, 2000, 3000)), () => frame);
  const u = detail.material.uniforms;
  assert.ok(u.waterM.x < -1e5 && u.waterM.z === 0, 'no water until one is found');
  detail.setWater(27.16);
  assert.deepEqual([u.waterM.x, u.waterM.z], [27.16, 1]);
  detail.setWater(null);
  assert.ok(u.waterM.x < -1e5 && u.waterM.z === 0);
  // Wind from the west: the ripples travel east. More wind, rougher water, within bounds.
  detail.setWind({from_deg: 270, speed_mps: 3});
  assert.ok(Math.abs(u.windM.x - 1) < 1e-9 && Math.abs(u.windM.y) < 1e-9);
  const light = u.windM.z;
  detail.setWind({from_deg: 0, speed_mps: 9});
  assert.ok(Math.abs(u.windM.y - -1) < 1e-9 && u.windM.z > light && u.windM.z <= 1.6, 'from the north: travelling south');
  detail.setWind({from_deg: 0, speed_mps: 0});
  assert.ok(u.windM.z >= .5, 'still air still has a ripple');
  detail.setWind(undefined);
  assert.ok(Number.isFinite(u.windM.x) && Number.isFinite(u.windM.z));
  // Time moves the ripples, wrapped to stay a small number.
  detail.update(12.5); assert.equal(u.waterM.y, 12.5);
  detail.update(912.5); assert.equal(u.waterM.y, 12.5);
  detail.update(); assert.equal(u.waterM.y, 0);
  const still = new GroundDetail(C, viewer(new Cartesian3(1000, 2000, 3000)), () => frame, {still: true});
  still.update(12.5);
  assert.equal(still.material.uniforms.waterM.y, 0);
  // The look gives the sky's colour and takes the glitter away under cloud and after dark.
  const glint = look => {detail.setLight(lookParameters(look)); return Math.max(u.glintM.x, u.glintM.y, u.glintM.z);};
  const fair = glint({time: 'afternoon', weather: 'fair'});
  assert.ok(fair > .5 && glint({time: 'afternoon', weather: 'cloudy'}) < fair * .6);
  assert.ok(glint({time: 'night', weather: 'clear'}) < .05);
  detail.setLight(lookParameters({time: 'sunset', weather: 'clear'}));
  assert.ok(u.skyM.x > u.skyM.z, 'a sunset sky is warmer than it is blue');
});

test('the drone field gives both of its views the surface, lights it with its sky and updates it before each picture', () => {
  const scene = read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene, /import \{GroundDetail, flatWaterLevel\} from '\/visualization\/ground_detail\.js';/);
  // A room with the city round it has the ground and the water of the operations map (world_layers.js).
  assert.match(scene, /this\.detail = this\.city \? \[\] : \[this\.map, this\.feed\]\.map\(viewer => new GroundDetail\(C, viewer, \(\) => this\.frame,\s+\{level: \(\) => this\.terrain \? this\.groundHeight : null, still: reducedMotion\}\)\);/);
  assert.match(scene, /const parameters = this\.sky\.setLook\(look, [^\n]*\);[\s\S]{0,140}for \(const detail of this\.detail\) detail\.setLight\(parameters\);[\s\S]{0,140}return parameters;/);
  assert.match(scene, /this\.city = this\.terrain && !fullResolutionFeed;/, 'both terrain flight rooms, excluding research sensors');
  assert.match(scene, /this\.sky = new DroneGround\(C, \[this\.map, this\.feed\], \{city: this\.city, still: reducedMotion,[^\n]*\}\);\s+this\.setLook\(this\.sky\.look\);/, 'from the first picture');
  assert.match(scene, /city: this\.city, cacheMiB:/, 'light the buildings on both cameras');
  assert.match(scene, /const air = sceneAir\(state, this\.wind, time\);/);
  assert.match(scene, /for \(const detail of this\.detail\) detail\.setWind\(air\.wind\);/);
  assert.match(scene, /this\.detail\[0\]\?\.update\(air\.seconds\);\s+map\.resize\(\);\s+map\.render\(\);/);
  assert.match(scene, /this\.detail\[1\]\?\.update\(air\.seconds\);\s+feed\.resize\(\);\s+feed\.render\(\);/);
  assert.match(scene, /this\.detail\[1\]\?\.update\(sceneAir\(state, this\.wind, this\.renderedAt \?\? 0\)\.seconds\);\s+this\.feed\.forceResize\(\);\s+this\.feed\.render\(\);/, 'photographs too');
  // The water: found in the ground round the field, and rippled by the scene's own wind.
  assert.match(scene, /const level = flatWaterLevel\(heights, this\.groundHeight\);\s+if \(level === null\) return;\s+this\.waterTries = WATER_TRIES;\s+for \(const detail of this\.detail\) detail\.setWater\(level\);/);
  assert.match(scene, /if \(!this\.terrain \|\| this\.city \|\| this\.waterTries >= WATER_TRIES \|\| time < this\.waterAt\) return;/, 'a few spaced tries where no survey of the water is made');
  // From the field's own ground being drawn, so behind the loading screen too: water when the studio is shown.
  assert.match(scene, /if \(!this\.warmingField\) this\.findWater\(time\);/);
  assert.match(scene, /for \(const detail of this\.detail\) detail\.setWind\(this\.wind\);/);
  assert.match(scene, /for \(const detail of this\.detail\) detail\.destroy\(\);/);
});

test('the water-level sampler fits even when 16 imagery fragments overlap one globe tile',()=>{
  const v=viewer(new Cartesian3(1000,2000,3000)),globe=v.scene.globe;
  const state={_numberOfTextureUniforms:0,get numberOfTextureUniforms(){return this._numberOfTextureUniforms;}};
  const draw={globeTranslucencyState:state};
  const endUpdate=function(frame){
    assert.equal(this,provider);
    if(frame.fail)throw Error('cancelled');
    const n=16-(frame.globeTranslucencyState?.numberOfTextureUniforms??0);
    return [n,23-n];
  };
  const provider={endUpdate};
  globe._surface={_tileProvider:provider};
  const ground=new GroundDetail({...C,VERSION:'1.143.0'},v,()=>frame);
  assert.deepEqual(provider.endUpdate(draw),[15,8]);
  assert.equal(state.numberOfTextureUniforms,0);
  state._numberOfTextureUniforms=2;
  assert.deepEqual(provider.endUpdate(draw),[13,10]);
  assert.throws(()=>provider.endUpdate({...draw,fail:true}),/cancelled/);
  assert.equal(state.numberOfTextureUniforms,2);
  assert.deepEqual(provider.endUpdate({}),[16,7]);
  globe.material={};
  assert.deepEqual(provider.endUpdate(draw),[14,9]);
  ground.destroy();ground.destroy();assert.equal(provider.endUpdate,endUpdate);
  const other=new GroundDetail({...C,VERSION:'1.144.0'},v,()=>frame);
  assert.equal(provider.endUpdate,endUpdate);other.destroy();
});

test('only the operations depth pass can turn off duplicate close-range terrain ripples',()=>{
 const detail=new GroundDetail(C,viewer(new Cartesian3(1000,2000,3000)),()=>frame),u=detail.material.uniforms;
 assert.equal(u.farM.y,0);
 detail.setWaterPass(2450);assert.equal(u.farM.y,2450);
 detail.setWaterPass(NaN);assert.equal(u.farM.y,0);
 detail.setWaterPass(-1);assert.equal(u.farM.y,0);
 detail.setWaterPass(100000);assert.ok(u.farM.y<=4400);
 assert.match(GROUND_DETAIL_SOURCE,/away < farM.y/);
});
