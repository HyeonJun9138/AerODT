import test from 'node:test';
import assert from 'node:assert/strict';
import {mainWorkspaceLayout} from '../../../../user_application/web/main_workspace.js';

test('primary workspace keeps a usable map at 1280 and exposes context at 1920',()=>{
  const laptop=mainWorkspaceLayout({width:1280,height:720,minWidth:800});
  assert.equal(laptop.mode,'side');
  assert.equal(laptop.context,false);
  assert.ok(1280-laptop.left-laptop.width>=350);
  const desk=mainWorkspaceLayout({width:1920,height:1080,minWidth:760});
  assert.equal(desk.mode,'side');
  assert.equal(desk.context,true);
  assert.ok(desk.workWidth>=760);
});

test('transport gets full width on laptops and a reserved map strip on desktop',()=>{
  const laptop=mainWorkspaceLayout({width:1280,height:720,minWidth:800,mapMinWidth:680,top:190});
  assert.equal(laptop.mode,'focus');
  assert.equal(laptop.top,190);
  const desk=mainWorkspaceLayout({width:1920,height:1080,minWidth:760,mapMinWidth:680});
  assert.equal(desk.mode,'side');
  assert.ok(1920-desk.left-desk.width>=680);
});

test('700px and 540px screens use a single focus surface',()=>{
  for(const width of [700,540]){
    const layout=mainWorkspaceLayout({width,height:720,rail:56,minWidth:760});
    assert.equal(layout.mode,'focus');
    assert.equal(layout.context,false);
    assert.ok(layout.left+layout.width<=width);
  }
});
