import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {leaveStage,stageLoading,stageProgress} from '../../../platform/web/shell/scenes/stage_loading.js';

const file=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');

test('a place that opens shows the scene of its field with the name, the line and the word',()=>{
  const button=fakeDocument.createElement('button'),box=stageLoading(fakeDocument,{domain:'satellite',name:'궤도 설계',status:'화면 준비 중',action:button});
  assert.equal(box.getAttribute('role'),'status');assert.equal(box.dataset.domain,'satellite');
  assert.equal(box.querySelector('.scene').dataset.scene,'satellite');
  assert.equal(box.querySelector('.adt-loader__label').textContent,'궤도 설계');
  assert.equal(box.querySelector('.adt-loader__status').textContent,'화면 준비 중');
  const bar=box.querySelector('.adt-loader__bar');
  assert.equal(bar.getAttribute('role'),'progressbar');assert.equal(bar.getAttribute('aria-valuenow'),null,'not known yet: the line only moves');
  assert.equal(box.querySelector('.loading-actions').children[0],button);
  stageProgress(box,.426,'지형 준비 중');
  assert.equal(bar.getAttribute('aria-valuenow'),'42');assert.equal(box.querySelector('.adt-loader__status').textContent,'지형 준비 중');
  stageProgress(box,7);assert.equal(bar.getAttribute('aria-valuenow'),'100');
});

test('a cover that is no longer in the page does not leave twice',()=>{
  let gone=0;leaveStage(null,()=>gone++);leaveStage({isConnected:false},()=>gone++);assert.equal(gone,0);
  const box={isConnected:true,dataset:{},remove(){this.isConnected=false;}};leaveStage(box,()=>gone++);
  assert.equal(gone,1);assert.equal(box.isConnected,false);assert.equal(box.dataset.leaving,'');
});

test('every place that opens uses this one cover',()=>{
  for(const path of ['platform/web/shell/studio_shell.js','solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js',
    'solutions/aam/integrated_operations/ui/comm_studio/comm_globe.js','solutions/aam/integrated_operations/ui/planning/scheduling_progress.js',
    'solutions/aam/aircraft_design/ui/reference_check.js'])assert.match(file(path),/stage_loading\.js/,path);
  const css=file('platform/web/loading.css');
  assert.match(css,/:where\(#loading,\.domain-arrival,#operations-loading\)>:where\(:not\(\.scene\)\)/,'a picture that lies over the scene keeps its own place');
});
