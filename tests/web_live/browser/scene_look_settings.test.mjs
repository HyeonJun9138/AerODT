import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneLookSetting} from '../../../platform/web/scene_look_settings.js';
import {DEFAULT_SCENE_LOOK,SCENE_STYLES,SCENE_TIMES,SCENE_WEATHER,SCENE_SEASONS,sceneLook} from '../../../visualization/web/scene_look.js';
import {fakeDocument} from './fake_dom.mjs';

const args=()=>({document:fakeDocument,choices:{style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER},normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
const store=(initial={})=>{const saved=new Map(Object.entries(initial));return {saved,getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};};
const group=(ui,key)=>ui.row.querySelectorAll('div.scene-row').find(row=>row.getAttribute('data-scene-row')===key);
const buttons=(ui,key)=>group(ui,key).querySelectorAll('button');
const chosen=(ui,key)=>buttons(ui,key).filter(button=>button.getAttribute('aria-checked')==='true').map(button=>button.textContent);
const press=(ui,key,label)=>buttons(ui,key).find(button=>button.textContent===label).click();

test('three rows of choices, one chosen in each, from the renderer\'s own tables',()=>{
  const ui=sceneLookSetting({...args(),storage:store()});
  // What the flight is in (time of day, weather) comes first, how it is drawn (the look) after: two parts of one control.
  assert.deepEqual(ui.row.querySelectorAll('span.scene-row-label').map(label=>label.textContent),['시간대','날씨','표현']);
  assert.deepEqual(ui.parts.environment.querySelectorAll('span.scene-row-label').map(label=>label.textContent),['시간대','날씨']);
  assert.deepEqual(ui.parts.graphics.querySelectorAll('span.scene-row-label').map(label=>label.textContent),['표현']);
  assert.deepEqual(buttons(ui,'style').map(button=>button.textContent),['사실적','기본']);
  assert.deepEqual(buttons(ui,'time').map(button=>button.textContent),Object.values(SCENE_TIMES).map(time=>time.label));
  assert.deepEqual(buttons(ui,'weather').map(button=>button.textContent),Object.values(SCENE_WEATHER).map(weather=>weather.label));
  assert.deepEqual([chosen(ui,'style'),chosen(ui,'time'),chosen(ui,'weather')],[['사실적'],['한낮'],['구름 조금']]);
  for(const key of ['style','time','weather']){
    assert.equal(group(ui,key).querySelector('div.scene-choices').getAttribute('role'),'radiogroup');
    for(const button of buttons(ui,key)){assert.equal(button.getAttribute('role'),'radio');assert.equal(button.getAttribute('type'),'button');}
    assert.equal(buttons(ui,key).filter(button=>button.getAttribute('tabindex')==='0').length,1,'one stop per group for the keyboard');
  }
  assert.deepEqual(ui.value,DEFAULT_SCENE_LOOK);
});

test('a choice is applied, kept in this browser and found again',()=>{
  const storage=store(),applied=[];
  const ui=sceneLookSetting({...args(),storage});
  ui.attach(look=>applied.push(look));
  assert.deepEqual(applied,[DEFAULT_SCENE_LOOK],'the map is told the stored look as soon as it exists');
  press(ui,'time','해질녘');press(ui,'weather','흐림');
  assert.deepEqual(applied.at(-1),{...DEFAULT_SCENE_LOOK,time:'sunset',weather:'cloudy'});
  assert.deepEqual(chosen(ui,'time'),['해질녘']);
  press(ui,'time','해질녘');assert.equal(applied.length,3,'pressing what is already chosen does nothing');
  assert.deepEqual(JSON.parse(storage.saved.get('aerodt.scene-look.v1')),{...DEFAULT_SCENE_LOOK,time:'sunset',weather:'cloudy'});
  const again=sceneLookSetting({...args(),storage});
  assert.deepEqual([chosen(again,'time'),chosen(again,'weather')],[['해질녘'],['흐림']]);
  // What is applied is a copy: a caller cannot change the stored choice by writing to it.
  applied.at(-1).time='night';assert.equal(ui.value.time,'sunset');
});

test('under the plain look there is no time of day or weather to choose',()=>{
  const ui=sceneLookSetting({...args(),storage:store()}),applied=[];
  ui.attach(look=>applied.push(look));
  press(ui,'style','기본');
  assert.equal(applied.at(-1).style,'classic');
  for(const key of ['time','weather']){
    assert.equal(group(ui,key).getAttribute('data-idle'),'true');
    assert.ok(buttons(ui,key).every(button=>button.disabled&&button.getAttribute('tabindex')==='-1'));
  }
  assert.equal(group(ui,'style').getAttribute('data-idle'),'false');
  // What each look does is said on hover over its choice, and a switched-off row says why; no line under the rows.
  const look=label=>buttons(ui,'style').find(button=>button.textContent===label);
  assert.match(look('기본').getAttribute('title'),/태양 조명/);
  assert.match(group(ui,'time').getAttribute('title'),/사실적/);
  assert.equal(ui.row.querySelector('p.scene-note'),null);
  assert.deepEqual(chosen(ui,'time'),['한낮'],'the choice is kept for when the look comes back');
  press(ui,'style','사실적');
  assert.ok(buttons(ui,'time').every(button=>!button.disabled&&!('disabled' in button.attributes)));
  assert.equal(group(ui,'time').getAttribute('title'),null);
  assert.match(look('사실적').getAttribute('title'),/시뮬레이션 시각은 그대로/,'it says what it does not change');
});

test('arrow keys walk a group the way a radio group is walked',()=>{
  const ui=sceneLookSetting({...args(),storage:store()});
  const key=name=>({key:name,preventDefault(){}});
  buttons(ui,'weather')[1].onkeydown(key('ArrowRight'));assert.deepEqual(chosen(ui,'weather'),['흐림']);
  buttons(ui,'weather')[2].onkeydown(key('ArrowLeft'));buttons(ui,'weather')[1].onkeydown(key('ArrowLeft'));
  assert.deepEqual(chosen(ui,'weather'),['맑음']);
  buttons(ui,'weather')[0].onkeydown(key('ArrowLeft'));assert.deepEqual(chosen(ui,'weather'),['눈'],'and round the end');
  buttons(ui,'weather')[6].onkeydown(key('ArrowLeft'));assert.deepEqual(chosen(ui,'weather'),['비']);
  buttons(ui,'weather')[5].onkeydown(key('ArrowLeft'));assert.deepEqual(chosen(ui,'weather'),['저시정']);
  buttons(ui,'weather')[4].onkeydown(key('ArrowLeft'));assert.deepEqual(chosen(ui,'weather'),['연무']);
  buttons(ui,'weather')[3].onkeydown(key('Enter'));assert.deepEqual(chosen(ui,'weather'),['연무']);
});

test('an unreadable, foreign or missing store never leaves the map without a look',()=>{
  for(const raw of ['{broken','"night"','[1,2]','{"style":"cinema","time":"teatime","weather":9}','null']){
    const ui=sceneLookSetting({...args(),storage:store({'aerodt.scene-look.v1':raw})});
    assert.deepEqual(ui.value,DEFAULT_SCENE_LOOK,raw);
  }
  const refusing={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}};
  const ui=sceneLookSetting({...args(),storage:refusing}),applied=[];
  ui.attach(look=>applied.push(look));
  press(ui,'weather','연무');
  assert.equal(applied.at(-1).weather,'haze','still applied to this tab');
  assert.equal(ui.set('weather','hail'),false);assert.equal(ui.set('colour','red'),false);
  assert.equal(ui.value.weather,'haze');
});

test('stored low visibility has a visible readout, while hidden classic mode does not announce active haze',()=>{
 const storage=store();const ui=sceneLookSetting({...args(),storage});
 assert.equal(ui.set('weather','fog'),true);
 const again=sceneLookSetting({...args(),storage});
 assert.equal(again.value.weather,'fog');
 const note=again.row.querySelector('.scene-conditions');
 assert.match(note.textContent,/2 km/);assert.match(note.textContent,/92%/);
 again.set('style','classic');assert.equal(note.hidden,true);
 again.set('style','realistic');assert.equal(note.hidden,false);
});

test('distant smoothing can be turned off, restored and toggled without changing weather',()=>{
 const storage=store(),events=[];
 const ui=sceneLookSetting({...args(),storage,apply:v=>events.push(v)});
 const control=ui.row.querySelector('button.scene-edges');
 assert.equal(control.getAttribute('role'),'switch');
 assert.equal(control.getAttribute('aria-checked'),'true');
 control.onclick();
 assert.deepEqual(events,[{...DEFAULT_SCENE_LOOK,softEdges:false}]);
 const again=sceneLookSetting({...args(),storage}),againButton=again.row.querySelector('button.scene-edges');
 assert.equal(againButton.getAttribute('aria-checked'),'false');
 again.set('weather','fog');
 assert.equal(again.value.softEdges,false);
 againButton.onclick();
 assert.equal(again.value.weather,'fog');
 assert.equal(againButton.getAttribute('aria-checked'),'true');
 again.set('style','classic');assert.equal(againButton.hidden,true);
});

test('flight and operations use the same weather radios without passing wind or a departure snapshot to the flight',()=>{
  const storage=store({'aerodt.scene-look.v1':JSON.stringify({...DEFAULT_SCENE_LOOK,time:'morning'})});
  const calls=[], config=args();
  const flight=sceneLookSetting({...config,choices:{time:SCENE_TIMES,weather:SCENE_WEATHER},
    storage,visualOnly:true,defaults:{...DEFAULT_SCENE_LOOK,time:'afternoon'},apply:value=>calls.push(value)});
  assert.equal(group(flight,'style'),undefined);
  assert.deepEqual(chosen(flight,'time'),['오후']);
  const map=sceneLookSetting({...config,storage});
  for(const key of ['time','weather'])assert.deepEqual(buttons(flight,key).map(b=>b.textContent),buttons(map,key).map(b=>b.textContent));
  press(flight,'time','밤');press(flight,'weather','눈');
  assert.equal(calls.at(-1).time,'night');
  assert.equal(calls.at(-1).weather,'snow');
  assert.equal(calls.at(-1).station,undefined);
  assert.equal(JSON.parse(storage.saved.get('aerodt.scene-look.v1')).time,'morning');
  assert.deepEqual(chosen(map,'time'),['아침']);
});

test('the seasonal look is optional, can be stored or reset, and leaves flight weather alone',()=>{
  const settings=args(),storage=store();
  settings.choices.season=SCENE_SEASONS;
  const ui=sceneLookSetting({...settings,storage});
  assert.deepEqual(chosen(ui,'season'),['자동']);
  press(ui,'season','가을');
  assert.deepEqual(ui.value,{...DEFAULT_SCENE_LOOK,season:'autumn'});
  const fresh=sceneLookSetting({...settings,storage});
  assert.deepEqual(chosen(fresh,'season'),['가을']);
  press(fresh,'season','자동');
  assert.deepEqual(fresh.value,DEFAULT_SCENE_LOOK);
  assert.deepEqual(sceneLook({season:'invalid'}),DEFAULT_SCENE_LOOK);
});
