import {platformWebResource} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {updateAttribute} from '../../../platform/web/dom_builder.js';

const web=new URL('../../../platform/web/',import.meta.url);
const html=readFileSync(new URL('index.html',web),'utf8');
const styles=readFileSync(new URL('styles.css',web),'utf8');
const visual=new URL('../../../visualization/web/',import.meta.url);
const source=readFileSync(new URL('selection_panel.js',web),'utf8').replace(/from '([^']+)'/g,(_,path)=>
  `from '${path.startsWith('/visualization/')?new URL(path.slice(15),visual).href:platformWebResource(path).href}'`);
const {SelectionPanel}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function pageHarness(){
  const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,new FakeElement('button')]));
  const listeners=[];
  const body=new FakeElement('body');
  const document={...fakeDocument,body,getElementById:id=>nodes[id] ?? null,
    addEventListener:(kind,handler,capture)=>listeners.push({kind,handler,capture}),
    removeEventListener:(kind,handler)=>{const at=listeners.findIndex(l=>l.kind===kind&&l.handler===handler);if(at>=0)listeners.splice(at,1);}};
  return {nodes,body,document,listeners,
    press:key=>{let stopped=false;const event={key,stopPropagation(){stopped=true;}};
      for(const l of listeners)if(l.kind==='keydown')l.handler(event);return stopped;}};
}




function panelHarness(){
  const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,new FakeElement('div')]));
  for(const n of Object.values(nodes))n.focus=()=>{};
  let closed=0;
  const preview={close(){closed++;},onStatus(){}};
  const panel=Object.assign(Object.create(SelectionPanel.prototype),{$:id=>nodes[id],assets:new Map(),rows:new Map(),
    revision:0,fieldsKey:'',preview,queuePreview(){},loadThumbnail(){}});
  nodes.mission.hidden=true;
  return {panel,nodes,previewCloses:()=>closed};
}

const entity={entity_id:'scenario:UAM11',name:'UAM11',source:'scenario',kind:'uam',quality:'nominal',
  provenance:'simulation',derivation:'simulated',orientation_source:'attitude',latitude_deg:37.5,longitude_deg:127,
  altitude_m:335,velocity_ecef_mps:[30,40,0],heading_deg:91,pitch_deg:-2.2,roll_deg:0,tilt_deg:90,
  rotor_radps:670,flight_phase:'cruise',state_time:100,observation_time:100};

test('closing the card puts the reading away, not the target, and a chip says what is still followed',()=>{
  const saved=globalThis.document,raf=globalThis.requestAnimationFrame;
  globalThis.document=fakeDocument;globalThis.requestAnimationFrame=callback=>callback();
  const {panel,nodes,previewCloses}=panelHarness();
  try{
    panel.show(entity);
    assert.equal(nodes['selection-restore'].hidden,true,'nothing to restore while the card is open');
    assert.equal(nodes.selection.dataset.open,'true');
    const before=previewCloses();
    panel.setCollapsed(true);
    assert.equal(panel.entityId,'scenario:UAM11','the selection is still the selection');
    assert.equal(nodes.selection.dataset.open,'false');assert.equal(nodes.selection.inert,true);
    assert.equal(nodes['selection-restore'].hidden,false);
    assert.equal(nodes['selection-restore-name'].textContent,'UAM11');
    assert.ok(previewCloses()>before,'the second WebGL context is released while the card is away');
    // Telemetry keeps arriving for something that is still selected and still
    // followed; it must not quietly reopen the card the operator just closed.
    panel.show({...entity,altitude_m:400});
    assert.equal(nodes.selection.dataset.open,'false');
    assert.equal(panel.collapsed,true);
    panel.setCollapsed(false);
    assert.equal(nodes.selection.hidden,false);assert.equal(nodes.selection.dataset.open,'true');
    assert.equal(nodes['selection-restore'].hidden,true);
    assert.equal(panel.readoutNodes.get('altitude').value.textContent,'400','it reopens on the latest state, not the stale one');
    // Letting the target go really lets it go: no chip left pointing at nothing.
    panel.setCollapsed(true);panel.show(null);
    assert.equal(nodes['selection-restore'].hidden,true);assert.equal(panel.collapsed,false);
    // A different aircraft opens its own card rather than inheriting the fold.
    panel.show(entity);panel.setCollapsed(true);panel.show({...entity,entity_id:'scenario:UAM12'});
    assert.equal(panel.collapsed,false);assert.equal(nodes['selection-restore'].hidden,true);
  }finally{panel.destroy();globalThis.document=saved;globalThis.requestAnimationFrame=raf;}
});

test('the close button no longer claims to release the selection',()=>{
  assert.match(html,/id="clear"[^>]*aria-label="정보 창 숨기기"/);
  assert.match(html,/id="selection-restore"[^>]*hidden/);
  assert.ok(html.indexOf('id="selection-restore"')>html.indexOf('id="layers"'),'the chip lives with the layer buttons at the top');
  assert.ok(html.indexOf('id="selection-restore"')<html.indexOf('id="settings-panel"'));
  const app=readFileSync(new URL('app.js',web),'utf8');
  // Hiding the drawer keeps the selection: the strip along the bottom stays,
  // and the map's selection is released only by the strip's own × or Esc.
  assert.match(app,/\$\('clear'\)\.onclick=\(\)=>\{detailDrawerOpen=false;selectionPanel\.show\(null\);\}/);
  assert.doesNotMatch(app,/\$\('clear'\)\.onclick=[^;]*globe\.select\(null\)/);
  // A plain click no longer opens a window of the card beside the strip.
  assert.match(app,/if\(entity&&reopen\)selectionWindows\?\.open\(entity\)/);
  assert.doesNotMatch(app,/if\(entity&&\(reopen\|\|selected\)\)selectionWindows\?\.open/);
  assert.match(app,/\$\('selection-restore'\)\.onclick=\(\)=>selectionPanel\.setCollapsed\(false\)/);
});

test('right-click app callback restores a collapsed card on fresh telemetry without touching tracking',()=>{
  const app=readFileSync(new URL('app.js',web),'utf8');
  const callback=app.match(/onSelect:(\(entity,\{reopen=false,selected=false\}=\{\}\)=>\{[\s\S]*?)\n  \}\}\);/)[1]+'\n}';
  const saved=globalThis.document,raf=globalThis.requestAnimationFrame;
  globalThis.document=fakeDocument;globalThis.requestAnimationFrame=callback=>callback();
  const {panel,nodes}=panelHarness();let mission=null;
  const globe={tracking:true,selected:entity.entity_id,detailsTracked:()=>true};
  const windows=[],map={active:false};let coverReads=0;
  const onSelect=new Function('updateAttribute','selectionPanel','$','globe','followMission','selectionWindows','operationsMap','readFollowCover',
    'let operationsWatch=null, dayPage=null, manualFlight={running:false}, detailDrawerOpen=true, cameraTarget, replayPresentation=null, aircraftCamera=null; const AircraftCameraPanel={supports:()=>false}, RADAR_KINDS=[],riskSelection={map(){}};return '+callback)(
      updateAttribute,panel,id=>nodes[id]??{},globe,e=>mission=e,{open:e=>windows.push(e)},map,()=>coverReads++);
  try{
    panel.show(entity);panel.setCollapsed(true);
    onSelect({...entity,altitude_m:456});assert.equal(panel.collapsed,true);
    assert.equal(windows.length,0);
    onSelect({...entity,altitude_m:567},{reopen:true});
    assert.deepEqual(windows.map(e=>e.altitude_m),[567]);
    assert.equal(panel.collapsed,false);assert.equal(nodes.selection.dataset.open,'true');
    assert.equal(panel.readoutNodes.get('altitude').value.textContent,'567');
    assert.equal(globe.tracking,true);assert.equal(globe.selected,entity.entity_id);assert.equal(mission.altitude_m,567);
    map.active=true;panel.setCollapsed(true);
    assert.equal(coverReads,0,'ordinary telemetry does not schedule a layout read');
    onSelect(entity,{selected:true});assert.equal(windows.length,1);
    assert.equal(coverReads,1,'measure the new card on the next paint, before the camera arrives');
    onSelect(entity,{reopen:true});assert.equal(windows.length,2);assert.equal(panel.collapsed,true);
  }finally{panel.destroy();globalThis.document=saved;globalThis.requestAnimationFrame=raf;}
});
