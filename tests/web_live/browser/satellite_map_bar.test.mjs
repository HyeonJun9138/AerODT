// The satellite map in the frame: one bar, and one panel with what is drawn, what is received and the models.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {SatelliteWorkspace} from '../../../solutions/satellite/operations/ui/workspace.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

test('what a window held is painted in a place of the page, once a second, and leaves without a window',()=>{
  const workspace=Object.assign(Object.create(SatelliteWorkspace.prototype),{rows:new Map(),drawn:[],count:0,document:{getElementById:()=>null}});
  workspace.draw=row=>workspace.drawn.push(row.kind);
  const row={kind:'live',body:{},placed:true};workspace.rows.set('live',row);
  workspace.observe({entities:[{kind:'satellite'}],state_time:1,sources:[]});
  assert.deepEqual(workspace.drawn,['live']);
  workspace.leave('live');assert.equal(workspace.rows.size,0);
  workspace.leave('live');workspace.rows.set('live',row);workspace.destroy();
  assert.equal(workspace.rows.size,0,'nothing of a window is asked of it');
});

test('the bar holds the ways to look and the one panel, and the panel its three faces',()=>{
  const bar=read('solutions/satellite/operations/ui/map_bar.js'),app=read('platform/web/app.js');
  assert.match(bar,/const TABS=\[\['display','표시','Display'\],\['live','수신','Reception'\],\['library','모델','Models'\]\];/);
  assert.match(bar,/stageTools\(\{say:t,view:/);
  assert.doesNotMatch(bar,/준비 중/,'a tool that is not built has no place');
  assert.match(app,/satelliteBar\?\?=new SatelliteMapBar\(\{document,frame:appSidebar\.topbar\.frame\('satellite'\),menu:entityMenus\.satellite,workspace:satelliteWorkspace\}\)/);
});
