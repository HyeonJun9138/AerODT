// How the SDC pages of the satellite domain are wired into the shell. These lines live in
// files shared with other work in progress, so this test stays with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

const web=name=>new URL(`../../../../user_application/web/${name}`,import.meta.url);
const app=readFileSync(web('app.js'),'utf8'),language=readFileSync(web('shell/home_language.js'),'utf8');

test('each mode of the satellite solutions opens its own page, and the hybrid mode is the operations page told so',()=>{
  const pages=[['orbit_design','orbit_design/orbit_design_studio.js','OrbitDesignStudio',''],
    ['sdc_operations','operations/sdc_operations_studio.js','SdcOperationsStudio',''],
    ['sdc_hybrid','operations/sdc_operations_studio.js','SdcOperationsStudio',',hybrid:true'],
    ['sdc_sync','sync/sdc_sync_studio.js','SdcSyncStudio','']];
  for(const [key,file,name,extra] of pages){
    assert.ok(existsSync(web(`domains/satellite/sdc/${file}`)),file);
    // Each page is made from its loader, which the domain's loading screen also uses (app.js pageModules).
    assert.ok(app.includes(`${key}:()=>import('./domains/satellite/sdc/${file}')`),`${key} loader`);
    const line=`${key}:host=>pageModules.${key}()\n      .then(({${name}})=>new ${name}({document,window,host${extra}}).start())`;
    assert.ok(app.includes(line),key);
    assert.match(readFileSync(web(`domains/satellite/sdc/${file}`),'utf8'),new RegExp(`export class ${name}\\b`));
  }
});

test('the satellite solutions and their modes have their English names',()=>{
  for(const key of ['satellite/orbit_sim','satellite/satellite_twin','satellite/orbit_sim/orbit','satellite/orbit_sim/operations',
    'satellite/satellite_twin/sync','satellite/satellite_twin/hybrid'])assert.ok(language.includes(`'${key}': [`),key);
});
