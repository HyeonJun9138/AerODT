import assert from 'node:assert/strict';
import test from 'node:test';
import {displayAssetId} from '../../../visualization/web/visual_variants.js';

const library = new Map([['kp2a', {}], ['kp2a_skid', {}], ['joby_s4', {}]]);
const aircraft = (id, asset = 'kp2a', source = 'scenario') => ({entity_id: id, visual_asset_id: asset, source, kind: 'uam'});

test('about half of the KP-2A aircraft of an operating day are drawn as KP2A-SKID', () => {
  const ids = Array.from({length: 1000}, (_, i) => `uam:UAM${String(i + 1).padStart(4, '0')}`);
  const skid = ids.filter(id => displayAssetId(aircraft(id), library) === 'kp2a_skid').length;
  assert.ok(skid > 420 && skid < 580, `skid share ${skid}/1000`);
  for (const id of ids) assert.ok(['kp2a', 'kp2a_skid'].includes(displayAssetId(aircraft(id), library)));
});

test('an aircraft keeps its variant: the choice depends only on its id', () => {
  for (const id of ['uam:UAM0001', 'uam:UAM0025', 'uam:UAM0132']) {
    const first = displayAssetId(aircraft(id), library);
    for (let k = 0; k < 5; k++) assert.equal(displayAssetId(aircraft(id), library), first);
  }
});

test('a replay under another name keeps the variant that was simulated', () => {
  for (const [name, asset] of [['S1', 'kp2a_skid'], ['S2', 'kp2a'], ['S3', 'kp2a_skid']]) {
    const shown = {...aircraft('scenario:USN-' + name), variant_id: 'scenario:' + name};
    assert.equal(displayAssetId(shown, library), asset);
  }
});

test('other airframes, other sources and a library without the variant keep the entity asset', () => {
  assert.equal(displayAssetId(aircraft('uam:UAM0001', 'joby_s4'), library), 'joby_s4');
  for (const source of ['physical_uam', 'replay', 'live']) {
    assert.equal(displayAssetId(aircraft('uam:UAM0002', 'kp2a', source), library), 'kp2a');
  }
  const bare = new Map([['kp2a', {}]]);
  for (let i = 0; i < 50; i++) assert.equal(displayAssetId(aircraft(`uam:X${i}`), bare), 'kp2a');
  assert.equal(displayAssetId(null, library), undefined);
});
