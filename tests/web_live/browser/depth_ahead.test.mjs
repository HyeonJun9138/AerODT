import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEPTH_PROMISE, PIXEL_DEPTH, canPromiseDepth, cornerDepth, promiseTileDepth} from '../../../visualization/web/depth_ahead.js';

const read = name => readFileSync(new URL('../../../visualization/web/' + name, import.meta.url), 'utf8');
const able = {_gl: {getExtension: name => name === 'EXT_conservative_depth' ? {} : null}}, unable = {_gl: {getExtension: () => null}};
function builder() {
  const said = {defines: [], vertex: [], fragment: []};
  return {said, addDefine: name => said.defines.push(name), addVertexLines: lines => said.vertex.push(...lines), addFragmentLines: lines => said.fragment.push(...lines)};
}

test('no pixel of a surface comes under the depth its corners name', () => {
  // The numbers of cornerDepth and PIXEL_DEPTH, for walls between two distances seen edge on: the worst the logarithm can bend.
  const text = cornerDepth('400.'), near = .1, k = 1 / Math.log2(275098 - near + 1);
  assert.match(text, /rest>0\.\?log2\(far_\)\*czm_oneOverLog2FarDepthFromNearPlusOne-\.19\*span\*span\/\(rest\*rest\)\*czm_oneOverLog2FarDepthFromNearPlusOne:-1\./);
  const corner = (w, span) => { const rest = w - span; return Math.min(1, Math.max(0, rest > 0 ? Math.log2(Math.max(.01, w - near + 1)) * k - .19 * span * span / (rest * rest) * k : -1)); };
  for (const span of [12, 60, 400]) for (const from of [.5, 5, 80, 300, 401, 450, 700, 1500, 4000, 20000]) for (const long of [.05, .4, 1]) {
    const to = from + span * long, a = corner(from, span), b = corner(to, span);
    for (let i = 0; i <= 40; i++) {
      // Depth runs straight between two corners on the screen, distance does not: 1/w does.
      const s = i / 40, w = 1 / ((1 - s) / from + s / to), promised = a + (b - a) * s, written = Math.log2(w - near + 1) * k;
      assert.ok(Math.max(0, written) >= promised - 1e-9, JSON.stringify({span, from, to, s, promised, written}));
    }
  }
});
test('the tiles\' programs take the promise where the browser has the switch and nothing where not', () => {
  const none = builder(); promiseTileDepth(none, unable); promiseTileDepth(none, undefined);
  assert.deepEqual(none.said, {defines: [], vertex: [], fragment: []});
  const {said} = (() => { const b = builder(); promiseTileDepth(b, able); return b; })();
  assert.deepEqual(said.defines, ['DEPTH_AHEAD', 'LOG_DEPTH_WRITE']);
  assert.deepEqual(said.fragment, [DEPTH_PROMISE]);
  // The engine looks for a call of its own function to know that a program sees to it: the new name must not read like one.
  assert.doesNotMatch(said.vertex.join('\n'), /\s+czm_vertexLogDepth\(/);
  assert.equal(said.vertex.at(-1), '#define czm_vertexLogDepth aerodtCornerDepth');
  assert.equal(canPromiseDepth(able), true); assert.equal(canPromiseDepth(unable), false); assert.equal(canPromiseDepth(undefined), false);
});
test('photo city and fill-in write the same depth as the engine, once', () => {
  assert.match(DEPTH_PROMISE, /^#extension GL_EXT_conservative_depth : require\nlayout\(depth_greater\) out highp float gl_FragDepth;\n$/);
  assert.match(PIXEL_DEPTH, /gl_FragDepth=log2\(1\.\/gl_FragCoord\.w-czm_currentFrustum\.x\+1\.\)\*czm_oneOverLog2FarDepthFromNearPlusOne;/);
  const tiles = read('building_streaming.js');
  assert.match(tiles, /#ifdef DEPTH_AHEAD\$\{PIXEL_DEPTH\}#endif/);
  assert.match(tiles, /aerodtProgram=solid\?promiseTileDepth:null/, 'a city one can see through keeps every wall');
  assert.match(read('city_infill.js'), /#ifndef DEPTH_AHEAD\n  czm_writeLogDepth\(\);\n#else\n\$\{PIXEL_DEPTH\}/);
});
