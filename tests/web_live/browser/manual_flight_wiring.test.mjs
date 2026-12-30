import test from 'node:test';import assert from 'node:assert/strict';
import {PlanPanel} from '../../../solutions/aam/integrated_operations/ui/planning/plan_panel.js';
test('manual follow uses current snapshots without a recorded run and releases cleanly',()=>{
 const followed=[];const panel=Object.create(PlanPanel.prototype);Object.assign(panel,{controlMode:'manual',recorded:null,following:false,onFollow:s=>followed.push(s),showTransport(){}});
 const first={time_s:1,position:{longitude:127,latitude:37,altitude_m:80}},next={time_s:2,position:{longitude:127.001,latitude:37,altitude_m:80}};
 panel.acceptManualSample(first);assert.equal(followed.length,0);panel.setFollowing(true);assert.equal(followed.at(-1),first);
 panel.acceptManualSample(next);assert.equal(followed.at(-1),next);panel.setFollowing(false);assert.equal(followed.at(-1),null);
 panel.acceptManualSample(first);assert.equal(followed.at(-1),null);panel.setFollowing(true);assert.equal(followed.at(-1),first);
});
