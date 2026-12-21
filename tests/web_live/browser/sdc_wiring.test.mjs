import {browserResourceFile} from './web_resource_paths.mjs';
// How the SDC pages of the satellite domain are wired into the shell. These lines live in
// files shared with other work in progress, so this test stays with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

const web=name=>browserResourceFile('/static/'+name);
const app=readFileSync(web('app.js'),'utf8'),language=readFileSync(web('shell/home_language.js'),'utf8');

test('each mode of the satellite solutions opens its own page, and the hybrid mode is the operations page told so',()=>{
  const pages=[['orbit_design','orbit_design/ui/orbit_design_studio.js','OrbitDesignStudio',''],
    ['sdc_operations','verification/ui/sdc/operations/sdc_operations_studio.js','SdcOperationsStudio',''],
    ['sdc_hybrid','verification/ui/sdc/operations/sdc_operations_studio.js','SdcOperationsStudio',',hybrid:true'],
    ['sdc_sync','verification/ui/sdc/sync/sdc_sync_studio.js','SdcSyncStudio','']];
  for(const [key,file,name,extra] of pages){
    const source = new URL(`../../../solutions/satellite/${file}`,import.meta.url);
    assert.ok(existsSync(source),file);
    // Each page is made from its loader, which the domain's loading screen also uses (app.js pageModules).
    assert.ok(app.includes(`${key}:()=>import('../../solutions/satellite/${file}')`),`${key} loader`);
    const line=`${key}:host=>pageModules.${key}()\n      .then(({${name}})=>new ${name}({document,window,host${extra}}).start())`;
    assert.ok(app.includes(line),key);
    assert.match(readFileSync(source,'utf8'),new RegExp(`export class ${name}\\b`));
  }
});

test('the satellite solutions and their modes have their English names',()=>{
  for(const key of ['satellite/orbit_sim','satellite/satellite_twin','satellite/orbit_sim/orbit','satellite/orbit_sim/operations',
    'satellite/satellite_twin/sync','satellite/satellite_twin/hybrid'])assert.ok(language.includes(`'${key}': [`),key);
});
