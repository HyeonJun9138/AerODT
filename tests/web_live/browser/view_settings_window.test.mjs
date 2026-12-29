// One settings window for every page (platform/web/view_settings_window.js): the operations map, the monitoring, a planned
// flight and the flight rooms open the same window with the same groups in the same order. A page only says which rows it
// has, so what differs between two pages is what they can do, never how it is called or where it stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument,miniEvent} from './shell_dom.mjs';
import {SOUND_ITEMS} from '../../../platform/web/shell/sound/sound_settings.js';
import {ViewSettings} from '../../../platform/web/view_settings.js';
import {MAP_MARKS,MARK_START,markRows} from '../../../platform/web/map_marks.js';
import {SETTINGS_GROUPS,buildingRows,offerViewSettings,openViewSettings,viewSettingsWindow} from '../../../platform/web/view_settings_window.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');
const MAP='platform/web/app.js',ROOM='solutions/aam/flight_simulation/ui/drone_studio.js';
const storage=()=>{const map=new Map();return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};};
// A page with a window that can be opened: what a browser does with a dialog, and nothing more.
function page(){
  const document=miniDocument(),make=document.createElement;
  document.createElement=tag=>{
    const node=make(tag);
    if(tag==='dialog'){
      node.showModal=()=>{node.open=true;};
      node.close=()=>{if(node.open){node.open=false;node.dispatchEvent(miniEvent('close',{bubbles:false}));}};
    }
    return node;
  };
  return document;
}
const row=(document,name)=>{const node=document.createElement('div');node.id=name;return node;};
const groups=dialog=>dialog.querySelectorAll('.view-settings__group').map(node=>[node.dataset.settingsGroup,node.children[0].textContent,node.hidden]);
const GROUPS=[['environment','환경'],['graphics','그래픽'],['sound','소리'],['details','세부 설정']];

test('one window, four groups in one order, and none of them where a page has nothing to set',()=>{
  const document=page();
  assert.deepEqual(SETTINGS_GROUPS.map(([id,ko])=>[id,ko]),GROUPS);
  const map=offerViewSettings(document,{environment:row(document,'look'),graphics:[row(document,'quality'),null],details:row(document,'names')});
  const dialog=viewSettingsWindow(document).dialog;
  assert.deepEqual(groups(dialog),GROUPS.map(entry=>[...entry,false]));
  assert.equal(map.groups.graphics.querySelector('#quality').id,'quality','the rows are the page\'s own nodes');
  offerViewSettings(document,{graphics:row(document,'other')});
  assert.equal(document.querySelectorAll('#view-settings').length,1,'a second page opens the same window');
  assert.deepEqual(groups(dialog),GROUPS.map(([id,name])=>[id,name,id==='environment'||id==='details']),'an empty group is not shown');
  // 날씨와 시간 borrows the rows of 환경 while it is open, and may give them back a moment after the settings are asked for.
  const lender=row(document,'lent'),again=offerViewSettings(document,{environment:lender});
  document.createElement('div').append(lender);openViewSettings('environment',{document});
  assert.equal(again.groups.environment.hidden,false,'what is lent is still there to come back to');
});

test('the page in sight has the window; one that is put aside lets the one behind it have it and takes it back',()=>{
  const document=page(),told=[];
  const offer=name=>offerViewSettings(document,{environment:row(document,name),opened:()=>told.push(name+' opened'),closed:()=>told.push(name+' closed')});
  const map=offer('map'),room=offer('room'),window=viewSettingsWindow(document);
  const shown=()=>['map','room'].filter(name=>window.body.querySelector('#'+name));
  assert.deepEqual(shown(),['room']);
  openViewSettings('environment',{document});
  assert.equal(window.isOpen,true);
  room.rest();
  assert.equal(window.isOpen,false,'what stood open belonged to the page that went');
  assert.deepEqual(shown(),['map']);
  room.raise();room.raise();
  assert.deepEqual(shown(),['room']);
  room.release();map.raise();
  assert.deepEqual([shown(),window.pages.length],[['map'],1]);
  openViewSettings('details',{document});
  assert.equal(map.groups.details.open,true,'the folded group is opened when it is the one asked for');
  window.dialog.close();
  assert.deepEqual(told,['room opened','room closed','map opened','map closed']);
});

test('sound is added by the window itself, from the one set of levels, and a page leaves out only what it cannot be heard',()=>{
  const document=page(),names=held=>held.sound.node.querySelectorAll('.adt-sound__row').map(node=>node.children[0].textContent);
  const map=offerViewSettings(document,{}),room=offerViewSettings(document,{sound:SOUND_ITEMS.map(([key])=>key).filter(key=>key!=='traffic')});
  assert.equal(map.sound.settings,room.sound.settings);
  assert.deepEqual(names(map).filter(name=>!names(room).includes(name)),['주변 기체']);
  map.sound.switch.onclick();
  assert.equal(room.sound.switch.getAttribute('aria-checked'),map.sound.switch.getAttribute('aria-checked'));
  assert.match(read('platform/web/view_settings_window.js'),/rows\.details\.push\(page\.motion\.row\)/,'so is the motion of the screen');
});

test('the city and the marks are one choice: switched off on one page, off on the other',()=>{
  const document=page(),view=new ViewSettings({storage:storage()});
  const seen=[],map=buildingRows({document,view,language:'ko'}),room=buildingRows({document,view,language:'ko',preview:value=>seen.push(value)});
  assert.deepEqual(map.rows.map(node=>node.children[0].textContent),room.rows.map(node=>node.children[0].textContent));
  map.shown.onclick?.();if(!map.shown.onclick)map.shown.dispatchEvent(miniEvent('click'));
  assert.equal(view.value.buildings.shown,false);
  assert.deepEqual([map,room].map(({shown,opacity})=>[shown.getAttribute('aria-pressed'),opacity.input.disabled]),[['false',true],['false',true]]);
  const list=markRows({document,view,keys:MAP_MARKS.map(([key])=>key)}),part=markRows({document,view,keys:['paths','ports','portLabels']});
  assert.deepEqual(part.rows.map(node=>node.dataset.mark),['ports','portLabels','paths'],'the order of the list, not of who asks');
  view.set({marks:{ports:false}});
  assert.deepEqual([list,part].map(({rows})=>rows.find(node=>node.dataset.mark==='ports').getAttribute('aria-checked')),['false','false']);
  assert.deepEqual(Object.keys(MARK_START),['all',...MAP_MARKS.map(([key])=>key)]);
});

test('the map and the flight rooms ask the one window, and neither builds one',()=>{
  for(const path of [MAP,ROOM]){
    const source=read(path);
    assert.match(source,/import \{buildingRows, ?offerViewSettings, ?openViewSettings\} from '[^']*view_settings_window\.js'/,path);
    for(const call of ['offerViewSettings(document,','buildingRows({document,','labelSizeSetting({document,','openViewSettings('])assert.ok(source.includes(call),path+': '+call);
    // What the pages had of their own until 2026-12-30.
    assert.doesNotMatch(source,/SettingsWindows|settings-panel|soundDialog|graphicsDialog|graphicsPanel|soundPanel\b|new SoundPanel|motionSetting\(/,path);
    assert.doesNotMatch(source,/사운드|음향/,path);
  }
  // Kept in one place: no page writes its switches itself.
  for(const path of [MAP,ROOM,'solutions/aam/integrated_operations/ui/planning/uam_display_menu.js'])
    assert.doesNotMatch(read(path),/aerodt\.(?:map-display|uam-display|airspace|label-scale|single\.plan|drone\.look)\b/,path);
});
