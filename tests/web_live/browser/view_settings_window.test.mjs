// One settings window for every page (platform/web/view_settings_window.js): five tabs, the common rows built once by the
// window itself, and a page adds only what is its own. What differs between two pages is what they can do, never how it
// is called or where it stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniEvent} from './shell_dom.mjs';
import {memory as storage,pageDocument as page} from './page_dom.mjs';
import {SOUND_ITEMS} from '../../../platform/web/shell/sound/sound_settings.js';
import {ViewSettings} from '../../../platform/web/view_settings.js';
import {MAP_MARKS,MARK_START} from '../../../platform/web/map_marks.js';
import {SETTINGS_TABS,buildingRows,offerViewSettings,openViewSettings,viewSettingsWindow} from '../../../platform/web/view_settings_window.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');
const MAP='platform/web/app.js',ROOM='solutions/aam/flight_simulation/ui/drone_studio.js';
const row=(document,name)=>{const node=document.createElement('div');node.id=name;node.textContent=name;return node;};
const tabs=view=>view.tabs.children.map(node=>node.dataset.tab);

test('home itself has the settings: no page has to offer anything, and a tab with nothing to set is not shown',()=>{
  const document=page();openViewSettings(undefined,{document});
  const view=viewSettingsWindow(document);
  assert.equal(view.isOpen,true);assert.equal(document.querySelectorAll('#view-settings').length,1);
  assert.deepEqual(SETTINGS_TABS.map(([id,,ko])=>[id,ko]),[['screen','화면'],['graphics','그래픽'],['sound','소리'],['control','조종'],['about','정보']]);
  assert.deepEqual(tabs(view),['screen','graphics','sound','about']);
  offerViewSettings(document,{control:row(document,'stick')});openViewSettings('control',{document});
  assert.deepEqual(tabs(view),['screen','graphics','sound','control','about']);
  assert.ok(view.pane.querySelector('#stick'));assert.equal(document.querySelectorAll('#view-settings').length,1,'a page opens the same window');
});

test('what a page has besides the common rows is folded, and what the window has itself is never shown twice',()=>{
  const document=page(),own=row(document,'own'),look=row(document,'look');own.setAttribute('data-settings-own','');look.setAttribute('data-scene-part','graphics');
  offerViewSettings(document,{graphics:[own,look,row(document,'terrain')],details:row(document,'imagery')});
  openViewSettings('graphics',{document});const view=viewSettingsWindow(document);
  assert.deepEqual(['own','look','terrain','imagery'].map(id=>Boolean(view.pane.querySelector('#'+id))),[false,false,true,true]);
  assert.equal(view.pane.querySelector('details').querySelectorAll('#terrain').length,1);
  // An address of before there were tabs.
  openViewSettings('details',{document});assert.equal(view.tab,'screen');
});

test('the page in sight has the window; one that is put aside lets the one behind it have it and takes it back',()=>{
  const document=page(),told=[];
  const offer=name=>offerViewSettings(document,{control:row(document,name),opened:()=>told.push(name+' opened'),closed:()=>told.push(name+' closed')});
  const map=offer('map'),room=offer('room'),window=viewSettingsWindow(document);
  const shown=()=>{openViewSettings('control',{document});const found=['map','room'].filter(name=>window.pane.querySelector('#'+name));return found;};
  assert.deepEqual(shown(),['room']);
  room.rest();assert.equal(window.isOpen,false,'what stood open belonged to the page that went');
  assert.deepEqual(shown(),['map']);
  room.raise();room.raise();assert.deepEqual(shown(),['room']);
  room.release();map.raise();assert.deepEqual([shown(),window.pages.length],[['map'],1]);
  window.dialog.close();
  assert.deepEqual(told,['room opened','room closed','map opened','map closed','room opened','room closed','map opened','map closed']);
});

test('one sound: a main switch and level, the parts folded, and a page leaves out only what it cannot be heard',()=>{
  const document=page(),names=held=>held.sound.node.querySelectorAll('.adt-slide').map(node=>node.children[0].textContent);
  const map=offerViewSettings(document,{}),room=offerViewSettings(document,{sound:SOUND_ITEMS.map(([key])=>key).filter(key=>key!=='traffic')});
  assert.equal(map.sound.settings,room.sound.settings);
  assert.deepEqual(names(map).filter(name=>!names(room).includes(name)),['주변 기체']);
  const before=map.sound.switch.getAttribute('aria-checked');map.sound.switch.click();
  assert.notEqual(map.sound.switch.getAttribute('aria-checked'),before);
  assert.equal(room.sound.switch.getAttribute('aria-checked'),map.sound.switch.getAttribute('aria-checked'));
});

test('the city and the marks are one choice: switched off on one page, off on the other',()=>{
  const document=page(),view=new ViewSettings({storage:storage()});
  const seen=[],map=buildingRows({document,view,language:'ko'}),room=buildingRows({document,view,language:'ko',preview:value=>seen.push(value)});
  assert.deepEqual(map.rows.map(node=>node.children[0].textContent),room.rows.map(node=>node.children[0].textContent));
  map.shown.onclick?.();if(!map.shown.onclick)map.shown.dispatchEvent(miniEvent('click'));
  assert.equal(view.value.buildings.shown,false);
  assert.deepEqual([map,room].map(({shown,opacity})=>[shown.getAttribute('aria-pressed'),opacity.input.disabled]),[['false',true],['false',true]]);
  assert.deepEqual(Object.keys(MARK_START),['all',...MAP_MARKS.map(([key])=>key)]);
});

test('the map and the flight rooms ask the one window, and neither builds one',()=>{
  for(const path of [MAP,ROOM]){
    const source=read(path);
    assert.match(source,/import \{[^}]*offerViewSettings[^}]*\} from '[^']*view_settings_window\.js'/,path);
    assert.match(source,/offerViewSettings\((?:this\.)?document,/,path);
    // What the pages had of their own until 2026-12-30.
    assert.doesNotMatch(source,/SettingsWindows|settings-panel|soundDialog|graphicsDialog|graphicsPanel|soundPanel\b|new SoundPanel|motionSetting\(/,path);
    assert.doesNotMatch(source,/사운드|음향/,path);
  }
  // Kept in one place: no page writes its switches itself.
  for(const path of [MAP,ROOM,'solutions/aam/integrated_operations/ui/planning/uam_display_menu.js'])
    assert.doesNotMatch(read(path),/aerodt\.(?:map-display|uam-display|airspace|label-scale|single\.plan|drone\.look)\b/,path);
});
