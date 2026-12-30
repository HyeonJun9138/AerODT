// What the shared files have to say for OperationalTwin's page to be reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

test('OperationalTwin offers only what exists: the link and the twinning, the landing assist, and the data received',()=>{
  const solution=JSON.parse(read('solutions/aam/profiles/operations_twin/solution.json'));
  assert.equal(solution.entry,'modes');
  const items=solution.stages.flatMap(stage=>stage.items);
  assert.deepEqual(items.map(item=>[item.id,item.opens,item.module]),[['twinning','operational_twin','twinning'],
    ['landing_assist','landing_assist','landing_assist'],['sources','live_sources','twinning']]);
  assert.ok(items.every(item=>item.line&&!item.locked));
  assert.ok(solution.requires.includes('twinning'));
  const twinning=JSON.parse(read('platform/modules/twinning.module.json'));
  assert.ok(twinning.owns.includes('solutions/aam/integrated_operations/ui/operational_twin'));
});

test('the application opens the page for that mode',()=>{
  const app=read('platform/web/app.js');
  assert.match(app,/operational_twin:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/operational_twin\/operational_twin_studio\.js'\)/);
  assert.match(app,/operational_twin:host=>pageModules\.operational_twin\(\)\s*\.then\(\(\{OperationalTwinStudio\}\)=>new OperationalTwinStudio\(\{document,window,host\}\)\.start\(\)\)/);
  assert.match(read('platform/web/shell/home_language.js'),/'uam\/operations_twin\/twinning': \['Operational Twinning'/);
});

test('the page and the server keep the same rule for where the source may be',()=>{
  const server=read('communication/web/domains/uam/physical_uam_routes.py'),page=read('solutions/aam/integrated_operations/ui/operational_twin/link_model.js');
  const blocks=server.match(/\('127\.0\.0\.0\/8','10\.0\.0\.0\/8','172\.16\.0\.0\/12','192\.168\.0\.0\/16','100\.64\.0\.0\/10'\)/);
  assert.ok(blocks,'the server\'s networks');
  assert.match(page,/\[\[\[127,0,0,0\],8\],\[\[10,0,0,0\],8\],\[\[172,16,0,0\],12\],\[\[192,168,0,0\],16\],\[\[100,64,0,0\],10\]\]/);
});
