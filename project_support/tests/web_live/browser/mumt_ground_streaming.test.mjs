// How the MUMT map's ground streams in (2026-11-20 user request: at every change of view the ground
// came in far more slowly than on the UAM map). It keeps as much ground as the UAM map's balanced
// profile once out of view, and blends new bare-earth tiles in a queue of its own that does as many
// as fit in a few milliseconds a frame instead of the shared queue's one a frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {GROUND_CACHE_TILES,GROUND_WORK_MS} from '../../../../digital_twin/visualization/web/mumt_scene.js';
import {PERFORMANCE_PRESETS} from '../../../../digital_twin/visualization/web/performance_profile.js';

test('the MUMT map keeps the ground the UAM map keeps and gives new ground a few milliseconds a frame', async()=>{
  assert.equal(GROUND_CACHE_TILES,PERFORMANCE_PRESETS.balanced.terrainCache);
  assert.ok(GROUND_CACHE_TILES>100,'more than the engine\'s own 100 tiles');
  assert.ok(GROUND_WORK_MS>0&&GROUND_WORK_MS<=4,'a budget well inside one frame');
  const scene=await readFile(new URL('../../../../digital_twin/visualization/web/mumt_scene.js',import.meta.url),'utf8');
  assert.match(scene,/const groundWork=terrainWorkQueue\(\{budgetMs:GROUND_WORK_MS\}\);/);
  assert.match(scene,/scene\.globe\.tileCacheSize=GROUND_CACHE_TILES;/);
  assert.match(scene,/this\.loadTerrain\(C,\{yieldWork:groundWork\}\)/);
  // The marks stay over the hills (the reason the haze pass reads the ground's own depth here).
  assert.match(scene,/scene\.globe\.depthTestAgainstTerrain=false;/);
});

test('the MUMT map lays one picture of the ground: World Imagery, V-World only when that cannot be reached', async()=>{
  // 2026-11-20 user choice: V-World's regional captures met in hard seams near the DMZ and doubled the requests.
  const scene=await readFile(new URL('../../../../digital_twin/visualization/web/mumt_scene.js',import.meta.url),'utf8');
  const from=scene.indexOf('fromUrl(WORLD_IMAGERY).then('),to=scene.indexOf('}).catch(',from);
  assert.ok(from>0&&to>from);
  const loaded=scene.slice(from,to),failed=scene.slice(to,scene.indexOf('\n',to));
  assert.equal(loaded.match(/addImageryProvider\(/g)?.length,1,'one layer once World Imagery is in');
  assert.doesNotMatch(loaded,/createProvider/);
  assert.match(failed,/addImageryProvider\(createProvider\(C,'Satellite','jpeg'\)\)/);
  assert.match(failed,/onStatus\('imagery_error'\)/);
});
