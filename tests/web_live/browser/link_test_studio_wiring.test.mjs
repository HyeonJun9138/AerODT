// What the shared files have to say for VehicleTwin's link test to be reached:
// the solution offers it as a mode, and the application knows the page it opens.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as route from '../../../platform/web/shell/route.js';

const root=new URL('../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');

test('VehicleTwin starts with the VDT configuration; link settings and the monitor remain reachable',()=>{
  const solution=JSON.parse(read('solutions/aam/profiles/flight_test_twin/solution.json'));
  assert.equal(solution.entry,'modes');
  const items=solution.stages.flatMap(stage=>stage.items);
  const link=items.find(item=>item.id==='link_test');
  assert.deepEqual({opens:link.opens,module:link.module,locked:link.locked??false},{opens:'link_test',module:'twinning',locked:false});
  assert.ok(link.line);assert.equal(link.label,'동기화 설정');
  const monitor=items.find(item=>item.id==='monitor');
  assert.deepEqual({label:monitor.label,opens:monitor.opens,module:monitor.module},{label:'실시간 모니터링',opens:'vehicle_monitor',module:'twinning'});
  const vdt=items.find(item=>item.id===solution.default_mode);
  assert.equal(vdt.opens,'vehicle_vdt');
  for(const item of items.filter(item=>![link,monitor,vdt].includes(item)))assert.ok(!item.opens,`${item.id} cannot be opened yet`);
  assert.deepEqual(route.parseRoute('#/drone/flight_sim/vdt'),route.parseRoute('#/uam/flight_test_twin/vdt'));
  const twinning=JSON.parse(read('platform/modules/twinning.module.json'));
  assert.ok(twinning.owns.includes('solutions/aam/integrated_operations/ui/live_twinning'),'the module that owns the receiver owns its screens');
  assert.ok(solution.requires.includes('twinning'));
});

test('the application opens the page for that mode, and an address naming it comes straight back to it',()=>{
  const app=read('platform/web/app.js');
  assert.match(app,/link_test:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/live_twinning\/link_test_studio\.js'\)/);
  assert.match(app,/link_test:host=>pageModules\.link_test\(\)\s*\.then\(\(\{LinkTestStudio\}\)=>new LinkTestStudio\(\{document,window,host\}\)\.start\(\)\)/);
  assert.match(read('platform/web/shell/solution_entry.js'),/const OPEN = new Set\(\['ready', 'needs_link'\]\);/,'a solution that needs a link still has modes to go to');
  const words=read('platform/web/shell/home_language.js');
  assert.match(words,/'uam\/flight_test_twin\/link_test': \['Synchronization Setup'/);
  assert.match(words,/'uam\/flight_test_twin\/monitor': \['Live Monitoring'/);
  assert.match(app,/vehicle_monitor:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/live_twinning\/vehicle_monitor_studio\.js'\)/);
  assert.match(app,/vehicle_monitor:host=>pageModules\.vehicle_monitor\(\)\s*\.then\(\(\{VehicleMonitorStudio\}\)=>new VehicleMonitorStudio\(\{document,window,host\}\)\.start\(\)\)/);
});

test('VehicleTwin can open directly when the shared startup globe is unavailable',()=>{
  for(const hash of ['#/uam/flight_test_twin','#/uam/flight_test_twin/link_test','#/uam/flight_test_twin/monitor','#/drone/flight_sim/fly','#/home']){
    assert.equal(route.requiresSharedGlobe(route.parseRoute(hash)),false,hash);
  }
  for(const hash of ['#/uam/design_analysis/operations','#/uam','#/satellite/satellite_observation/live']){
    assert.equal(route.requiresSharedGlobe(route.parseRoute(hash)),true,hash);
  }
  const app=read('platform/web/app.js');
  assert.match(app,/startupController\.signal\.aborted\|\|requiresSharedGlobe\(parseRoute\(location\.hash\)\)/);
});
