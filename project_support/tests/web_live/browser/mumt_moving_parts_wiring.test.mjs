// How the MUM-T maps hand their aircraft to moving_parts.js. These lines live in files shared
// with other work in progress, so this test stays with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');

test('FighterSim attaches the parts once a model is in and moves them every frame',()=>{
  const air=read('digital_twin/visualization/web/mumt_air_layer.js');
  assert.match(air,/import \{attachMovingParts\} from '\.\/moving_parts\.js';/);
  assert.match(air,/attachMovingParts\(C,model,spec\.uri,parts=>\{if\(item\.model===model&&!this\.closed\)item\.parts=parts;\}\)/);
  assert.match(air,/if\(item\.parts\?\.update\(dt,s,this\.playing&&item\.alive\)\)moving=true;/);
});

test('MissionSim does the same for its UAV, leaving the helicopters to their rotor code',()=>{
  const run=read('digital_twin/visualization/web/mumt_run_layer.js');
  assert.match(run,/import \{attachMovingParts\} from '\.\/moving_parts\.js';/);
  assert.match(run,/\}else\{[\s\S]{0,200}attachMovingParts\(C,model,url,parts=>/);
  assert.match(run,/if\(item\.parts\?\.update\(dt,s,this\.playing&&item\.alive\)\)moving=true;/);
  assert.match(run,/uav:\{folder:'\/visual-assets\/aircraft\/military\/rq4_global_hawk\/',forward:'X',scale:1/);
});
