// The satellite views' scene settings: one choice of where the sun is, clouds, city
// lights and star brightness, kept in this browser and handed to every satellite view.
// On the main map they sit in the 시각화 tool beside the 위성 layers; a run page with a
// globe of its own opens them from a 시각화 button at the globe's top left, next to the
// round way back to the first view.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {SPACE_VIEW_DEFAULTS,SPACE_VIEW_KEY,SpaceViewStore,SpaceViewControls,normaliseSpaceView,mapPlace,mapPoint,nightShade,placeText,
  recenterButton,spaceSceneTools} from '../../../../user_application/web/domains/satellite/space_view.js';
import {SatelliteMapTools,SATELLITE_TOOL_LABEL} from '../../../../user_application/web/domains/satellite/satellite_map_tools.js';
import {normaliseSpaceView as engineNormalise,SPACE_VIEW_DEFAULTS as ENGINE_DEFAULTS} from '../../../../digital_twin/visualization/web/space_scene.js';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
function memoryStorage(initial={}){
  const data={...initial};
  return {data,getItem:key=>key in data?data[key]:null,setItem:(key,value)=>{data[key]=String(value);}};
}
function fakeWindow(){
  const listeners={};
  return {listeners,addEventListener:(type,fn)=>{listeners[type]=fn;},removeEventListener:type=>{delete listeners[type];}};
}
// FakeElement has no prepend or classList; the tool uses both on the page's menu.
function menuElement(tag){
  const node=new FakeElement(tag);
  node.prepend=(...nodes)=>{for(const child of nodes.reverse()){child.parent=node;node.children.unshift(child);}};
  node.classList={add:name=>node.setAttribute('class',`${node.getAttribute('class')??''} ${name}`.trim()),
    remove:name=>node.setAttribute('class',(node.getAttribute('class')??'').split(/\s+/).filter(c=>c!==name).join(' '))};
  return node;
}

test('the page and the engine read a choice the same way',()=>{
  assert.deepEqual(SPACE_VIEW_DEFAULTS,ENGINE_DEFAULTS);
  for(const view of [{},{sun:'manual',longitude:190,latitude:-95,stars:3,clouds:0,lights:'yes'},{sun:'sideways',longitude:'x',stars:.1},
    {sun:'off',longitude:-180,latitude:23.44,stars:1.234}])
    assert.deepEqual(normaliseSpaceView(view),engineNormalise(view),JSON.stringify(view));
  assert.deepEqual(normaliseSpaceView({sun:'manual',longitude:190,latitude:-95,stars:3,clouds:0}),
    {sun:'manual',longitude:-170,latitude:-90,clouds:false,lights:true,stars:2},'wrapped, clamped, switched');
});

test('one choice, kept in this browser, followed by every view and by other tabs',()=>{
  const storage=memoryStorage({[SPACE_VIEW_KEY]:JSON.stringify({sun:'off',stars:1.5})}),window=fakeWindow();
  const store=new SpaceViewStore({storage,window});
  assert.equal(store.value.sun,'off');assert.equal(store.value.stars,1.5);assert.equal(store.value.clouds,true);
  const seen=[];const off=store.subscribe(view=>seen.push(view.sun));
  assert.deepEqual(seen,['off'],'a new view is told the current choice at once');
  store.set({sun:'manual',longitude:10,latitude:5},{persist:false});
  assert.deepEqual(seen,['off','manual']);
  assert.equal(JSON.parse(storage.data[SPACE_VIEW_KEY]).sun,'off','a drag still moving is not written yet');
  store.set({longitude:12});
  assert.equal(JSON.parse(storage.data[SPACE_VIEW_KEY]).longitude,12);
  store.set({longitude:12});assert.equal(seen.length,3,'no news, no call');
  storage.data[SPACE_VIEW_KEY]=JSON.stringify({sun:'clock',clouds:false});
  window.listeners.storage({key:SPACE_VIEW_KEY});
  assert.equal(seen.at(-1),'clock');assert.equal(store.value.clouds,false,'another tab\'s choice arrives');
  window.listeners.storage({key:'something.else'});assert.equal(seen.length,4);
  off();store.set({sun:'off'});assert.equal(seen.length,4,'a closed view hears nothing');
  storage.data[SPACE_VIEW_KEY]='{broken';
  assert.deepEqual(new SpaceViewStore({storage,window:fakeWindow()}).value,{...SPACE_VIEW_DEFAULTS},'an unreadable entry is the defaults');
  store.destroy();assert.equal(window.listeners.storage,undefined);
});

test('the small map puts places where a plate carree map has them',()=>{
  for(const [longitude,latitude] of [[127,37],[-75,-12],[0,0],[179,89]]){
    const {x,y}=mapPoint(longitude,latitude),back=mapPlace(x,y);
    assert.ok(Math.abs(back.longitude-longitude)<1e-9&&Math.abs(back.latitude-latitude)<1e-9);
  }
  assert.deepEqual(mapPoint(-180,90),{x:0,y:0});
  assert.deepEqual(mapPlace(-.2,4),{longitude:-180,latitude:-90},'off the edge stays on the map');
  assert.equal(nightShade(127,0,{longitude:127,latitude:0}),0,'noon under the sun');
  assert.ok(nightShade(127,0,{longitude:-53,latitude:0})>.6,'midnight opposite it');
  assert.ok(nightShade(127,0,{longitude:37,latitude:0})>0&&nightShade(127,0,{longitude:37,latitude:0})<.62,'a soft terminator');
  assert.equal(placeText({longitude:127.4,latitude:-12.6}),'13°S, 127°E');
  assert.equal(placeText({longitude:-.2,latitude:.3}),'0°, 0°');
});

function controlsFixture({value={},clock='지금',current={longitude:30,latitude:-8},center={longitude:127,latitude:37.5},placeNames=null}={}){
  const storage=memoryStorage({[SPACE_VIEW_KEY]:JSON.stringify(value)});
  const store=new SpaceViewStore({storage,window:fakeWindow()});
  const host=new FakeElement('section');
  let maps=0;
  const controls=new SpaceViewControls({document:fakeDocument,host,store,clock,currentSun:()=>current,viewCenter:()=>center,placeNames,
    loadMap:async()=>{maps++;return null;}});
  const find=selector=>host.querySelector(selector);
  const sun=mode=>host.querySelector(`button[data-sun=${mode}]`);
  const look=key=>host.querySelector(`button[data-look=${key}]`);
  return {store,storage,host,controls,find,sun,look,maps:()=>maps};
}

test('the sun is the clock\'s, placed by hand starting where it stands, or off',async()=>{
  const f=controlsFixture();
  assert.equal(f.sun('clock').textContent,'지금');
  assert.equal(f.sun('clock').getAttribute('aria-checked'),'true');
  assert.equal(f.find('.space-sun').hidden,true,'no map until the sun is placed');
  assert.match(f.sun('clock').getAttribute('title'),/지금 시각의 해/,'what a choice does is its tooltip');
  assert.equal(f.maps(),0,'nothing fetched yet');

  f.sun('manual').click();
  assert.deepEqual([f.store.value.sun,f.store.value.longitude,f.store.value.latitude],['manual',30,-8],'starts where the sun stands now');
  assert.equal(f.find('.space-sun').hidden,false);assert.equal(f.find('.space-view__note'),null,'and not a line of small print under it');
  assert.match(f.find('.space-sun__map').getAttribute('title'),/8°S, 30°E/);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(f.maps(),1,'the map is fetched when it is first shown');
  f.find('.space-sun__center').click();
  assert.deepEqual([f.store.value.longitude,f.store.value.latitude],[127,37.5],'"화면 중심에 두기" puts the sun over the view');
  assert.equal(f.find('.space-sun__sun').getAttribute('style'),'left:85.28%;top:29.17%','the mark stands where the sun is');
  assert.equal(f.host.querySelector('input[data-axis=longitude]').value,'127');

  f.sun('off').click();
  assert.equal(f.store.value.sun,'off');
  assert.match(f.sun('off').getAttribute('title'),/밤 없이/);
  assert.equal(f.look('lights').disabled,true,'no night, no city lights to switch');
  f.sun('manual').click();
  assert.deepEqual([f.store.value.longitude,f.store.value.latitude],[30,-8],'placing again starts from the sun as it stands');
  f.controls.destroy();
  assert.equal(f.host.children.length,0);
});

test('a press on the map puts the sun there, a drag carries it, and the choice is written on release',()=>{
  const f=controlsFixture({value:{sun:'manual',longitude:0,latitude:0}});
  const map=f.find('.space-sun__map'),ghost=f.find('.space-sun__ghost');
  map.getBoundingClientRect=()=>({left:100,top:50,width:240,height:120});
  const at=(longitude,latitude)=>{const {x,y}=mapPoint(longitude,latitude);return {clientX:100+x*240,clientY:50+y*120};};
  map.onpointermove({pointerId:1,...at(60,20)});
  assert.equal(ghost.hidden,false,'before a press, a faint mark shows where it would go');
  assert.equal(ghost.getAttribute('style'),'left:66.67%;top:38.89%');
  assert.equal(f.store.value.longitude,0,'hovering moves nothing');
  map.onpointerdown({pointerId:1,button:0,preventDefault(){},...at(127,37)});
  assert.deepEqual([Math.round(f.store.value.longitude),Math.round(f.store.value.latitude)],[127,37]);
  assert.equal(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).longitude,0,'not written while the press lasts');
  map.onpointermove({pointerId:1,...at(-60,10)});
  assert.equal(Math.round(f.store.value.longitude),-60,'the drag carries it');
  map.onpointerup({pointerId:1,...at(-60,10)});
  assert.equal(Math.round(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).longitude),-60,'written on release');
  map.onpointermove({pointerId:1,...at(90,0)});
  assert.equal(Math.round(f.store.value.longitude),-60,'a move after release only shows the mark');
  map.onpointerdown({pointerId:2,button:2,preventDefault(){},...at(10,10)});
  assert.equal(Math.round(f.store.value.longitude),-60,'not with the other mouse buttons');
  map.onpointerleave();assert.equal(ghost.hidden,true);
  const longitude=f.host.querySelector('input[data-axis=longitude]');
  longitude.value='45';longitude.oninput();
  assert.equal(f.store.value.longitude,45,'the sliders place it exactly');
  assert.equal(Math.round(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).longitude),-60);
  longitude.onchange();assert.equal(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).longitude,45);
  f.store.set({sun:'clock'});const latitude=f.host.querySelector('input[data-axis=latitude]');latitude.value='10';latitude.oninput();
  assert.equal(f.store.value.sun,'manual','moving the sun by hand is placing it');
  f.controls.destroy();
});

test('clouds, city lights and place names switch; star brightness previews before release',()=>{
  const placeNames=new FakeElement('button');placeNames.setAttribute('aria-pressed','true');
  placeNames.onclick=()=>placeNames.setAttribute('aria-pressed',String(placeNames.getAttribute('aria-pressed')!=='true'));
  const f=controlsFixture({placeNames});
  assert.equal(f.look('clouds').getAttribute('aria-pressed'),'true');
  f.look('clouds').click();assert.equal(f.store.value.clouds,false);assert.equal(f.look('clouds').getAttribute('aria-pressed'),'false');
  f.look('lights').click();assert.equal(f.store.value.lights,false);
  f.look('names').click();
  assert.equal(placeNames.getAttribute('aria-pressed'),'false','the page\'s own place-name switch is the one pressed');
  const range=f.host.querySelector('input[data-axis=stars]'),shown=()=>f.host.querySelectorAll('output').at(-1).textContent;
  assert.equal(range.value,'100');
  range.value='160';range.oninput();
  assert.equal(shown(),'160%');assert.equal(f.store.value.stars,1.6);
  assert.equal(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).stars,1,'the preview stays in this tab');
  range.onchange();assert.equal(f.store.value.stars,1.6);
  assert.equal(JSON.parse(f.storage.data[SPACE_VIEW_KEY]).stars,1.6);
  f.controls.destroy();
});

function satelliteMenu(){
  const button=menuElement('button');button.setAttribute('aria-label','위성 시각화 설정');
  button.append(new FakeElement('svg'));
  const root=menuElement('section');root.setAttribute('id','satellite-display-menu');root.setAttribute('aria-label','위성 시각화 설정');
  const layers=new FakeElement('div');layers.setAttribute('id','satellite-display-layers');root.append(layers);
  const menu={button,root,layers,opened:[],open(value){this.opened.push(value);root.hidden=!value;}};
  button.replaceChildren=(...nodes)=>{button.children=[];for(const node of nodes)button.append(node);};
  return menu;
}

test('the satellite map\'s 위성 chip becomes 시각화, with the layers and the scene as two groups',()=>{
  const storage=memoryStorage(),store=new SpaceViewStore({storage,window:fakeWindow()});
  const set=[];let renders=0;
  const globe={spaceScene:{setView:view=>set.push(view),subsolar:()=>({longitude:5,latitude:6}),viewCenter:()=>null},viewer:{scene:{requestRender:()=>renders++}}};
  const menu=satelliteMenu(),before=[...menu.button.children];
  const tools=new SatelliteMapTools({document:fakeDocument,menu,globe,store});
  assert.equal(menu.button.getAttribute('aria-label'),SATELLITE_TOOL_LABEL);
  assert.equal(menu.button.textContent,'시각화');
  assert.equal(menu.root.children[0].children[0].textContent,'시각화','a heading with its close button');
  const groups=menu.root.children[1].children;
  assert.deepEqual(groups.map(button=>button.textContent),['위성','장면']);
  assert.equal(groups[0].getAttribute('aria-pressed'),'true');assert.equal(menu.layers.hidden,false);
  const scene=menu.root.querySelector('#satellite-scene-layers');
  assert.equal(scene.hidden,true);assert.ok(scene.querySelector('.space-view'),'the scene group holds the shared controls');
  groups[1].click();
  assert.equal(scene.hidden,false);assert.equal(menu.layers.hidden,true);assert.equal(groups[1].getAttribute('aria-pressed'),'true');
  assert.equal(set.length,1);assert.equal(renders,1,'the map takes the choice as soon as the tool is made');
  scene.querySelector('button[data-look=clouds]').click();
  assert.equal(set.at(-1).clouds,false);assert.equal(JSON.parse(storage.data[SPACE_VIEW_KEY]).clouds,false,'the one key every view reads');
  scene.querySelector('button[data-sun=manual]').click();
  assert.deepEqual([set.at(-1).longitude,set.at(-1).latitude],[5,6],'placed from the map\'s own sun');
  menu.root.children[0].querySelector('button').click();
  assert.deepEqual(menu.opened,[false],'the heading closes the tool');
  tools.destroy();tools.destroy();
  assert.deepEqual(menu.button.children,before,'the chip comes back as it was');
  assert.equal(menu.button.getAttribute('aria-label'),'위성 시각화 설정');
  assert.equal(menu.root.querySelector('#satellite-scene-layers'),null);assert.equal(menu.layers.hidden,false);
  store.set({clouds:true});assert.equal(set.at(-1).clouds,false,'nothing after the page lets it go');
});

test('the satellite 시각화 says its small print on its switches, on hover, as UAM\'s says nothing more, and gives it back',()=>{
  const store=new SpaceViewStore({storage:memoryStorage(),window:fakeWindow()});
  const globe={spaceScene:{setView(){},subsolar:()=>null,viewCenter:()=>null},viewer:{scene:{requestRender(){}}}};
  const menu=satelliteMenu();
  const row=new FakeElement('button');row.setAttribute('aria-label','3D 모델');
  const note=new FakeElement('p');note.textContent='3D 모델을 끄면 점으로 표시합니다.';
  menu.layers.append(row,note);menu.rows=new Map([['models',row]]);
  const tools=new SatelliteMapTools({document:fakeDocument,menu,globe,store});
  assert.equal(note.hidden,true,'no line of small print under the switches');
  assert.equal(row.getAttribute('title'),'3D 모델을 끄면 점으로 표시합니다.');
  tools.destroy();
  assert.deepEqual([note.hidden,row.getAttribute('title')],[false,null],'the menu comes back as it was');
});

test('a run\'s page has the same choice behind a 시각화 button, and its globe follows it',()=>{
  const storage=memoryStorage(),store=new SpaceViewStore({storage,window:fakeWindow()});
  const views=[];const scene={setSpaceView:view=>views.push(view),subsolar:()=>({longitude:-100,latitude:20}),viewCenter:()=>null};
  const tools=spaceSceneTools({document:fakeDocument,scene:()=>scene,clock:'실행 시각',store});
  assert.equal(tools.button.textContent,'시각화');assert.equal(tools.panel.hidden,true);
  assert.equal(tools.panel.querySelector('.space-tools-heading').children[0].textContent,'시각화','the same heading as the map\'s tool');
  assert.equal(tools.panel.querySelector('.space-view'),null,'the controls are made when first opened');
  tools.attach(scene);
  assert.equal(views.length,1,'the globe is told the choice as soon as it opens');
  tools.button.click();
  assert.equal(tools.panel.hidden,false);assert.equal(tools.button.getAttribute('aria-expanded'),'true');
  assert.equal(tools.panel.querySelector('button[data-sun=clock]').textContent,'실행 시각');
  tools.panel.querySelector('button[data-sun=manual]').click();
  assert.deepEqual([views.at(-1).sun,views.at(-1).longitude],['manual',-100],'placed from the run\'s own sun');
  tools.panel.querySelector('.space-tools-heading').querySelector('button').click();
  assert.equal(tools.panel.hidden,true,'the heading closes it');
  tools.button.click();tools.panel.onkeydown({key:'Escape',stopPropagation(){}});
  assert.equal(tools.panel.hidden,true,'and so does Escape');
  tools.detach();store.set({sun:'off'});
  assert.equal(views.at(-1).sun,'manual','a closed globe is not told');
  tools.destroy();
});

test('the way back to the first view is a round icon, named for what it does',()=>{
  let homed=0;
  const button=recenterButton(fakeDocument,{onclick:()=>homed++});
  assert.match(button.className,/\badt-icon-btn\b/);assert.match(button.className,/\bspace-view-recenter\b/);
  assert.equal(button.getAttribute('aria-label'),'지구 전체가 보이는 처음 시점으로');assert.equal(button.getAttribute('title'),'지구 전체가 보이는 처음 시점으로');
  assert.equal(button.textContent,'','an icon, no label');
  button.click();assert.equal(homed,1);
  const css=read('user_application/web/domains/satellite/space_view.css');
  assert.match(css,/\.space-view-recenter\.adt-btn\{[^}]*border-radius:999px/,'round');
  assert.match(read('user_application/web/shell/icons.js'),/\n  locate:'<circle cx="12" cy="12" r="6\.4"\/>/);
});

test('every map\'s tool has one name: 시각화, on the satellite map and the UAM operations map alike',()=>{
  assert.equal(SATELLITE_TOOL_LABEL,'시각화');
  const uam=read('user_application/web/domains/uam/integrated_operations/workspace_tools.js');
  assert.match(uam,/el\('span',\{text:'시각화'\}\)/);assert.match(uam,/el\('h2',\{text:'시각화'\}\)/);
  assert.match(uam,/menu\.button\.setAttribute\('aria-label','시각화'\);menu\.button\.title='시각화';/);
  assert.doesNotMatch(uam+read('user_application/web/domains/satellite/satellite_map_tools.js'),/지도 시각화/);
});

test('the settings window no longer holds the scene, and the map mounts its tool on the satellite menu',()=>{
  const html=read('user_application/web/index.html'),app=read('user_application/web/app.js');
  assert.doesNotMatch(html,/id="space-settings"/,'the scene settings moved to 시각화');
  assert.match(html,/<section id="map-visibility" class="map-background" data-domain-only="uam">/,'terrain, clouds imagery and the sun switch are UAM map settings');
  // The fold holds the UAM map's letters and data and nothing of the whole-earth view: it is the UAM map's as a whole.
  assert.match(html,/<details id="display-advanced" class="settings-advanced" data-domain-only="uam"><summary>세부 설정<\/summary>/);
  assert.match(html,/<section id="map-sources"><h3>지도 자료<\/h3><\/section>/);
  assert.match(app,/import \{SatelliteMapTools\} from '\.\/domains\/satellite\/satellite_map_tools\.js';/);
  const branch=app.slice(app.indexOf('    }else{\n      globe.setAirspaceEnabled(false)'),app.indexOf('      earthView(globe);'));
  assert.match(branch,/spaceSettings\?\?=new SatelliteMapTools\(\{document,menu:entityMenus\.satellite,globe,placeNames:\$\('place-names'\)\}\)/);
  assert.match(app,/pagehide',\(\)=>spaceSettings\?\.destroy\(\)/);
  assert.doesNotMatch(app,/mountMainSpaceView/);
});

test('the run pages with a globe of their own wear the same look: 시각화, then the round way back, top left',()=>{
  for(const path of ['user_application/web/domains/satellite/sdc/orbit_design/orbit_design_studio.js',
    'user_application/web/domains/satellite/sdc/operations/sdc_operations_studio.js']){
    const source=read(path);
    assert.match(source,/import \{recenterButton,spaceSceneTools\} from '\.\.\/\.\.\/space_view\.js';/,path);
    assert.match(source,/this\.homeButton=recenterButton\(this\.document,\{onclick:\(\)=>this\.scene\?\.home\(\)\}\);/,path);
    assert.doesNotMatch(source,/'처음 시점'/,'no 처음 시점 label on the page');
    assert.match(source,/spaceSceneTools\(\{document:this\.document,scene:\(\)=>this\.scene,clock:'실행 시각'\}\)/,path);
    assert.match(source,/this\.spaceTools\?\.attach\((this\.)?scene\);/,path);
    assert.match(source,/this\.spaceTools\?\.detach\(\);this\.scene\?\.close\(\)/,path);
    assert.match(source,/this\.spaceTools\?\.destroy\(\)/,path);
  }
  // The tools' row stands on the globe itself (DESIGN.md "바깥과 안"): no glass box round it.
  assert.match(read('user_application/web/domains/satellite/sdc/orbit_design/orbit_design_studio.js'),/class:'od-tools'\},this\.spaceTools\.anchor,this\.homeButton/);
  const operations=read('user_application/web/domains/satellite/sdc/operations/sdc_operations_studio.js');
  assert.match(operations,/h\('div',\{class:'so-stage'\},\s*h\('div',\{class:'so-stage__tools'\},this\.spaceTools\.anchor,this\.homeButton/,'the stage starts with its tools');
  const css=read('user_application/web/domains/satellite/sdc/operations/sdc_operations.css');
  assert.doesNotMatch(css,/\.so-stage__tools\{[^}]*margin-left:auto/,'no longer pushed to the right');
  const orbit=read('digital_twin/visualization/web/orbit_scene.js');
  assert.match(orbit,/import \{SpaceScene\} from '\.\/space_scene\.js';/);
  assert.doesNotMatch(orbit,/ArcGisMapServerImageryProvider/,'the monthly Earth, not a second imagery service');
});
