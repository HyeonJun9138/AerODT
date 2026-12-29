import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BLOCK_FACES_GLSL, BLOCK_PAINT_GLSL} from '../../../visualization/web/block_faces_shader.js';
import {FACE} from '../../../visualization/web/far_block_faces.js';
import {CITY_PHOTO_SHADE, PHOTO_SHADE_GLSL} from '../../../visualization/web/building_streaming.js';
import {firstCornerSpeaks} from '../../../visualization/web/first_corner.js';

const body = (text, name) => { const from = text.search(new RegExp(`\\n(vec[234]|float) ${name}\\(`)); assert.ok(from >= 0, name); return text.slice(from, text.indexOf('\n}', from)); };
test('faces are worked out without a derivative or a texture, so that a far pixel can leave them alone', () => {
  // One of either inside a branch makes the compiler of Direct3D run both sides for every pixel.
  assert.doesNotMatch(BLOCK_FACES_GLSL + BLOCK_PAINT_GLSL, /dFdx|dFdy|fwidth|texture/);
  const surface = body(BLOCK_FACES_GLSL, 'blockSurface');
  assert.match(surface, /if\(coarse>([\d.]+)\)return farFace/);
  const [, to] = surface.match(/coarse>([\d.]+)\)return farFace/), [, from, end] = surface.match(/smoothstep\(([\d.]+),([\d.]+),coarse\)/);
  assert.equal(to, end, 'the change to the plain face is finished where only the plain one is left');
  assert.ok(+from < +to);
});
test('a floor is a share of the pixel, so that it fades into the colour of its wall before it can shimmer', () => {
  const unit = (x, w, a, b) => { const share = e => { const i = Math.floor(e); return i * (b - a) + Math.min(Math.max(e - i - a, 0), b - a); }; return (share(x + w) - share(x - w)) / (2 * w); };
  assert.match(body(BLOCK_FACES_GLSL, 'unitShare'), /i=i\*\(b-a\)\+clamp\(e-i-a,0\.,b-a\)/);
  for (let x = -3; x < 3; x += .037) {
    assert.ok(Math.abs(unit(x, .001, .2, .7) - (x - Math.floor(x) > .2 && x - Math.floor(x) < .7 ? 1 : 0)) < 1e-6 || Math.min(Math.abs(x - Math.floor(x) - .2), Math.abs(x - Math.floor(x) - .7)) < .002);
    assert.ok(Math.abs(unit(x, .5, .2, .7) - .5) < 1e-9, 'one whole floor in a pixel is the mean');
    assert.ok(Math.abs(unit(x, 4.3, .2, .7) - .5) < .04);
  }
});
test('the faces have the numbers the tiles and cells write', () => {
  const wall = body(BLOCK_FACES_GLSL, 'blockFace'), steps = [...wall.matchAll(/face<([\d.]+)\)\{/g)].map(m => +m[1]);
  assert.deepEqual([FACE.front, FACE.rear, FACE.end, FACE.tower], [0, 1, 2, 3]);
  assert.deepEqual([FACE.glass, FACE.office, FACE.low, FACE.hall], [4, 5, 6, 7]);
  assert.deepEqual([FACE.flatRoof, FACE.metalRoof, FACE.tiledRoof, FACE.plain, FACE.openRoof], [8, 9, 10, 11, 12]);
  for (const n of [FACE.front, FACE.rear, FACE.end, FACE.tower, FACE.glass, FACE.office, FACE.low]) assert.ok(steps.includes(n + .5), String(n));
});
test('the windows drawn by day and the lamps behind them at night begin at the same height', () => {
  for (const name of ['blockFace', 'farFace', 'blockPanes']) assert.match(body(BLOCK_FACES_GLSL, name), /streetOf\(face,seed\.x,size\.y\)/, name);
  // Shops at three houses of sixteen, pillars at four more where there are floors above them, a plain foot at the rest.
  const rule = body(BLOCK_FACES_GLSL, 'streetOf');
  assert.match(rule, /chance<\(height>10\.\?6\.5:2\.5\)\?4\.6:1\.5/);
  assert.match(body(BLOCK_FACES_GLSL, 'blockFace'), /if\(seed\.x>2\.5\)\{/);
});
test('seen close, a lamp shines through a painted window and not through the wall beside it', () => {
  const night = body(CITY_PHOTO_SHADE, 'nightFacade');
  assert.match(night, /told=step\(0\.,known\)\*\(1\.-smoothstep\(\.12,\.36,max\(fw\.x,fw\.y\)\)\)/, 'a photograph keeps the windows worked out for it');
  assert.match(night, /opening=mix\(opening,hole,told\)/);
  assert.match(night, /glow=[^;]*\*hole;/);
});
test('a roof whose rooms stand on it in the round has none painted on it', () => {
  assert.match(body(BLOCK_FACES_GLSL, 'roofFace'), /bare=step\(face,8\.5\)/);
  assert.match(body(BLOCK_FACES_GLSL, 'roofFace'), /room\*\.85\*bare/);
  const read = name => readFileSync(new URL('../../../visualization/web/' + name, import.meta.url), 'utf8');
  assert.match(read('city_infill_mesh.js'), /FACE\.openRoof/);
  assert.match(read('building_streaming.js'), /face > 7\.5 && abs\(face - 11\.0\) > 0\.5/, 'every flat surface counts its metres from its middle');
});
test('a program of painted walls takes nothing of a photograph and no derivative of a window', () => {
  const kept = text => { const out = [], open = []; for (const line of text.split('\n')) { const [, word, name] = line.match(/^#(ifdef|ifndef|else|endif)\s*(\w*)/) ?? []; if (word === 'ifdef') open.push(name === 'CITY_TOLD'); else if (word === 'ifndef') open.push(name !== 'CITY_TOLD'); else if (word === 'else') open.push(!open.pop()); else if (word === 'endif') open.pop(); else if (open.every(Boolean)) out.push(line); } return out.join('\n'); };
  const told = kept(CITY_PHOTO_SHADE);
  for (const name of ['dayFacade', 'nightFacade']) assert.doesNotMatch(body(told, name), /dFdx|dFdy|fwidth/, name);
  assert.doesNotMatch(body(told, 'citySurfaceShade'), /photoBuildingTone|blankSurface\(positionEC/);
  assert.doesNotMatch(body(CITY_PHOTO_SHADE, 'dayFacade'), /dFdx|dFdy|fwidth/, 'what mirrors nothing leaves it early');
  assert.match(body(CITY_PHOTO_SHADE, 'nightFacade'), /dFdx\(point\)/, 'the windows of a photograph are measured where they are');
  assert.doesNotMatch(PHOTO_SHADE_GLSL, /CITY_TOLD|blankSurface/, 'other layers that borrow the light of the photographs stay as they were');
});
test('the first corner speaks for a triangle where the browser has the switch, and nothing changes where not', () => {
  const said = [], kit = {FIRST_VERTEX_CONVENTION_WEBGL: 0x8E4D, provokingVertexWEBGL: mode => said.push(mode)};
  assert.equal(firstCornerSpeaks({context: {_gl: {getExtension: name => name === 'WEBGL_provoking_vertex' ? kit : null}}}), true);
  assert.deepEqual(said, [0x8E4D]);
  for (const scene of [undefined, {}, {context: {_gl: {getExtension: () => null}}}, {context: {_gl: {}}}]) assert.equal(firstCornerSpeaks(scene), false);
});
test('districts and skyline wear the same faces, under the light of the city', () => {
  const read = name => readFileSync(new URL('../../../visualization/web/' + name, import.meta.url), 'utf8');
  assert.match(read('district_silhouettes.js'), /blockSurface\(paint,face,seed,at,size,px\)/);
  assert.match(read('district_silhouettes.js'), /citySurfaceShade\(wall\.rgb,wall\.a,panes/);
  assert.match(read('skyline_shader.js'), /blockSurface\(paint/);
  assert.match(read('building_streaming.js'), /#define CITY_TOLD\\n/);
});
