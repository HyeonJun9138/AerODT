import test from 'node:test';
import assert from 'node:assert/strict';
import {choiceWord,lookWords,observedWeather,sceneLookSetting,sightWords,storedLook} from '../../../platform/web/scene_look_settings.js';
import {ViewSettings,viewSettingsOf} from '../../../platform/web/view_settings.js';
import {DEFAULT_SCENE_LOOK,QUALITY_CHOICES,SCENE_STYLES,SCENE_TIMES,SCENE_WEATHER,SCENE_SEASONS,lookParameters,sceneLook,skyConditions} from '../../../visualization/web/scene_look.js';
import {fakeDocument} from './fake_dom.mjs';

const args=()=>({document:fakeDocument,choices:{style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER},normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
const store=(initial={})=>{const saved=new Map(Object.entries(initial));return {saved,getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};};
const kept=storage=>JSON.parse(storage.saved.get('aerodt.scene-look.v1'));
const group=(ui,key)=>ui.row.querySelectorAll('div.scene-row').find(row=>row.getAttribute('data-scene-row')===key);
const buttons=(ui,key)=>group(ui,key).querySelectorAll('button');
const chosen=(ui,key)=>buttons(ui,key).filter(button=>button.getAttribute('aria-checked')==='true').map(button=>button.textContent);
const press=(ui,key,label)=>buttons(ui,key).find(button=>button.textContent===label).click();
// The number rows of a weather: whether the row is there, its slider and the value beside it.
const fold=(ui,key)=>ui.row.querySelectorAll('div.scene-fold').find(item=>item.querySelectorAll('div.scene-row').includes(group(ui,key)));
const shown=(ui,key)=>fold(ui,key).getAttribute('data-off')==='false';
const slider=(ui,key)=>group(ui,key).querySelector('input');
const number=(ui,key)=>group(ui,key).querySelector('output').textContent;
const slide=(ui,key,place)=>{const input=slider(ui,key);input.value=String(place);input.oninput();};

test('the rows of choices, one chosen in each, from the renderer\'s own tables, in the one order of every window',()=>{
  const ui=sceneLookSetting({...args(),storage:store()});
  // What the flight is in (time of day, weather) comes first, how it is drawn (the look) after: two parts of one control.
  const environment=['시간대','하늘','구름량','구름 높이','강수','강수량','시정'];
  assert.deepEqual(ui.row.querySelectorAll('span.scene-row-label').map(label=>label.textContent),[...environment,'표현']);
  assert.deepEqual(ui.parts.environment.querySelectorAll('span.scene-row-label').map(label=>label.textContent),environment);
  assert.deepEqual(ui.parts.graphics.querySelectorAll('span.scene-row-label').map(label=>label.textContent),['표현']);
  assert.deepEqual(buttons(ui,'style').map(button=>button.textContent),['사실적','기본']);
  assert.deepEqual(buttons(ui,'time').map(button=>button.textContent),Object.values(SCENE_TIMES).map(time=>time.label));
  assert.deepEqual(buttons(ui,'weather').map(button=>button.textContent),['맑음','구름','흐림']);
  assert.deepEqual(buttons(ui,'falls').map(button=>button.textContent),['없음','비','눈']);
  assert.deepEqual(buttons(ui,'mist').map(button=>button.textContent),['자동','연무','안개']);
  assert.deepEqual([chosen(ui,'style'),chosen(ui,'time'),chosen(ui,'weather')],[['사실적'],['한낮'],['구름']]);
  for(const key of ['style','time','weather','falls','mist']){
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
  assert.deepEqual(kept(storage),{time:'sunset',weather:'cloudy'},'only what was chosen is kept: every screen has its own start for the rest');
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
  assert.match(look('기본').getAttribute('title'),/대기 표현 없음/);
  assert.match(group(ui,'time').getAttribute('title'),/사실적/);
  assert.equal(ui.row.querySelector('p.scene-note'),null);
  assert.deepEqual(chosen(ui,'time'),['한낮'],'the choice is kept for when the look comes back');
  press(ui,'style','사실적');
  assert.ok(buttons(ui,'time').every(button=>!button.disabled&&!('disabled' in button.attributes)));
  assert.equal(group(ui,'time').getAttribute('title'),null);
  assert.match(look('사실적').getAttribute('title'),/구름, 빛, 시정/);
  const note=ui.row.querySelector('.scene-conditions');
  assert.match(note.textContent,/표시만 변경/,'the line of state says what it does not change');
});

test('arrow keys walk a group the way a radio group is walked',()=>{
  const ui=sceneLookSetting({...args(),storage:store()});
  const key=name=>({key:name,preventDefault(){}});
  const words=['맑음','구름','흐림'];
  assert.deepEqual(buttons(ui,'weather').map(button=>button.textContent),words);
  // Forward from 구름 조금 to the end of the list, and round it.
  for(let i=1;i<words.length;i++){
    buttons(ui,'weather')[i].onkeydown(key('ArrowRight'));
    assert.deepEqual(chosen(ui,'weather'),[words[(i+1)%words.length]]);
  }
  buttons(ui,'weather')[0].onkeydown(key('ArrowLeft'));assert.deepEqual(chosen(ui,'weather'),['흐림'],'and round the end');
  buttons(ui,'weather').at(-1).onkeydown(key('Enter'));assert.deepEqual(chosen(ui,'weather'),['흐림']);
});

test('an unreadable, foreign or missing store never leaves the map without a look',()=>{
  for(const raw of ['{broken','"night"','[1,2]','{"style":"cinema","time":"teatime","weather":9}','null']){
    const ui=sceneLookSetting({...args(),storage:store({'aerodt.scene-look.v1':raw})});
    assert.deepEqual(ui.value,DEFAULT_SCENE_LOOK,raw);
  }
  const refusing={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}};
  const ui=sceneLookSetting({...args(),storage:refusing}),applied=[];
  ui.attach(look=>applied.push(look));
  press(ui,'mist','연무');
  assert.equal(applied.at(-1).mist,'haze','still applied to this tab');
  assert.equal(ui.set('weather','hail'),false);assert.equal(ui.set('colour','red'),false);
  assert.equal(ui.value.mist,'haze');
});

test('stored low visibility has a visible readout, while hidden classic mode does not announce active haze',()=>{
 const storage=store();const ui=sceneLookSetting({...args(),storage});
 assert.equal(ui.set('weather','fog'),true);
 const again=sceneLookSetting({...args(),storage});
 assert.equal(again.value.weather,'fog');
 const note=again.row.querySelector('.scene-conditions');
 assert.match(note.textContent,/2 km/);assert.equal(number(again,'coverage'),'92%');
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

test('flight and operations use the same rows and one choice, without passing wind or a departure snapshot to the flight',()=>{
  const storage=store({'aerodt.scene-look.v1':JSON.stringify({...DEFAULT_SCENE_LOOK,style:'classic',time:'morning',station:{version:1,rain_mm_h:9}})});
  const calls=[],config={...args(),choices:{...args().choices,season:SCENE_SEASONS,quality:QUALITY_CHOICES}};
  const map=sceneLookSetting({...config,storage}),flight=sceneLookSetting({...config,storage,apply:value=>calls.push(value)});
  const names=ui=>ui.row.querySelectorAll('span.scene-row-label').map(label=>label.textContent);
  assert.deepEqual(names(flight),names(map));
  for(const key of ['style','time','weather','season','quality']){
    assert.deepEqual(buttons(flight,key).map(b=>b.textContent),buttons(map,key).map(b=>b.textContent));
    assert.deepEqual(chosen(flight,key),chosen(map,key),'what was chosen on the map is found in the flight room: '+key);
  }
  assert.deepEqual([chosen(flight,'style'),chosen(flight,'time')],[['사실적'],['아침']],'an old choice of the style is let go');
  press(flight,'style','사실적');press(flight,'time','밤');press(flight,'falls','눈');press(flight,'quality','경량');
  assert.equal(calls.at(-1).time,'night');
  assert.equal(calls.at(-1).weather,'snow');
  assert.equal(calls.at(-1).station,undefined);
  assert.deepEqual([map.value.time,map.value.weather,map.value.style,map.value.quality],['night','snow','realistic','low'],'the map follows at once');
  assert.equal(kept(storage).station,undefined);
  // A room that closed no longer follows.
  flight.release();press(map,'time','한낮');
  assert.deepEqual([chosen(map,'time'),chosen(flight,'time')],[['한낮'],['밤']]);
});

test('nobody chose anything: the same picture on every page; what a room kept before counts for somebody who never chose on the map',()=>{
  const read=storage=>storedLook({settings:viewSettingsOf(fakeDocument,storage),normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
  assert.deepEqual(read(store()),DEFAULT_SCENE_LOOK);
  const old=store({'aerodt.drone.look':JSON.stringify({schema_version:1,time:'night',weather:'rain'})});
  assert.deepEqual([read(old).time,read(old).weather],['night','rain']);
  const both=store({'aerodt.drone.look':JSON.stringify({time:'night',weather:'rain'}),'aerodt.scene-look.v1':'{"time":"morning"}'});
  assert.deepEqual([read(both).time,read(both).weather],['morning',DEFAULT_SCENE_LOOK.weather],'a night once tried in a room does not darken the map');
  const map=sceneLookSetting({...args(),storage:old}),flight=sceneLookSetting({...args(),storage:old});
  press(flight,'time','아침');
  assert.deepEqual([map.value.time,map.value.weather],['morning','rain']);
  assert.deepEqual(kept(old),{time:'morning',weather:'rain'},'from now on it is the one record');
  for(const raw of ['{broken','[]','"x"','null'])assert.deepEqual(read(store({'aerodt.drone.look':raw,'aerodt.scene-look.v1':raw})),DEFAULT_SCENE_LOOK,raw);
});

test('a film has a sky of its own: it takes no choice from the pages and gives them none',()=>{
  const storage=store(),map=sceneLookSetting({...args(),storage}),film=sceneLookSetting({...args(),settings:false});
  press(film,'time','밤');assert.deepEqual(chosen(map,'time'),['한낮']);
  press(map,'falls','눈');assert.deepEqual(chosen(film,'weather'),['구름']);
  assert.equal(storage.saved.has('aerodt.view.v1'),false);
});

test('the monitoring has the observed air to itself and shares how the picture is drawn',()=>{
  const page=new ViewSettings({storage:store()}),own=page.own(['time','weather','amount','coverage','ceiling']);
  const config={...args(),choices:{...args().choices,quality:QUALITY_CHOICES}};
  const map=sceneLookSetting({...config,settings:page}),watch=sceneLookSetting({...config,settings:own});
  watch.reflect({...DEFAULT_SCENE_LOOK,time:'night',weather:'rain'});
  assert.deepEqual([chosen(map,'time'),chosen(watch,'time')],[['한낮'],['밤']],'an observation is nobody\'s choice');
  press(watch,'time','아침');press(map,'falls','눈');
  assert.deepEqual([chosen(map,'time'),chosen(watch,'falls')],[['한낮'],['비']]);
  press(watch,'quality','균형');assert.deepEqual(chosen(map,'quality'),['균형'],'how it is drawn is one choice');
  press(map,'quality','경량');assert.deepEqual(chosen(watch,'quality'),['경량']);
  assert.deepEqual([chosen(watch,'time'),chosen(watch,'falls')],[['아침'],['비']],'and brings the map\'s air along with it to nobody');
});

test('every choice has its words in both languages, and a look is named by them',()=>{
  const {quality,...tables}={style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER,season:SCENE_SEASONS,quality:QUALITY_CHOICES};
  for(const table of [...Object.values(tables),quality])for(const item of Object.values(table)){
    assert.match(choiceWord(item),/[가-힣]/);assert.doesNotMatch(choiceWord(item,'en'),/[가-힣]/);
  }
  assert.equal(lookWords({...DEFAULT_SCENE_LOOK,weather:'rain',amount:30},{time:SCENE_TIMES,weather:SCENE_WEATHER}),'한낮, 비 30 mm/h');
  assert.equal(lookWords({...DEFAULT_SCENE_LOOK,weather:'rain'},{time:SCENE_TIMES,weather:SCENE_WEATHER},'en'),'Midday, Rain 12 mm/h');
  const ui=sceneLookSetting({...args(),language:'en',storage:store()});
  assert.doesNotMatch(ui.row.textContent+ui.row.querySelectorAll('button').map(b=>b.getAttribute('title')??'').join(' '),/[가-힣]/,'no Korean word left in the English rows');
});

test('dawn fog, rainfall and explicit thunder combine and survive reopening without leaking to snow',()=>{
  const storage=store(),ui=sceneLookSetting({...args(),storage,conditions:skyConditions});
  press(ui,'time','새벽');press(ui,'mist','안개');
  assert.equal(skyConditions(ui.value).visibility,2000);
  const switcher=ui.row.querySelector('.scene-thunder');
  assert.equal(switcher.hidden,true);
  assert.equal(ui.set('thunder',true),false);
  press(ui,'falls','비');ui.set('amount',100);
  assert.equal(switcher.hidden,false);
  assert.equal(skyConditions(ui.value).precipitation.thunder,undefined);
  assert.equal(buttons(ui,'weather')[0].disabled,true);
  ui.set('amount',.5);ui.set('coverage',15);switcher.click();
  assert.equal(ui.value.coverage,85);
  assert.equal(slider(ui,'coverage').value,'85');
  assert.equal(slider(ui,'coverage').getAttribute('aria-valuemin'),'85');
  slide(ui,'coverage',3);
  assert.equal(slider(ui,'coverage').value,'85');
  assert.ok(lookParameters(ui.value).precipitation.thunder>0);
  assert.equal(lookParameters(ui.value).cloud.low.fog,1);
  const again=sceneLookSetting({...args(),storage});
  assert.deepEqual(again.value,ui.value);
  assert.equal(again.value.time,'dawn');
  press(again,'falls','눈');assert.equal(again.value.thunder,undefined);
  press(again,'falls','비');assert.equal(again.value.thunder,undefined);
  press(again,'falls','없음');press(again,'weather','맑음');
  assert.equal(again.value.weather,'clear');assert.equal(again.value.mist,'fog');
  assert.equal(again.value.amount,undefined);
  press(again,'mist','자동');assert.equal(again.value.mist,undefined);
});

test('the amount of what falls and the height of the cloud belong to the weather that has them, and are what the picture is drawn with',()=>{
  const storage=store(),seen=[];
  const ui=sceneLookSetting({...args(),storage,conditions:skyConditions,apply:value=>seen.push(value)});
  const rows={clear:[],fair:['ceiling'],broken:['ceiling'],cloudy:['ceiling'],haze:['ceiling'],fog:[],rain:['amount','ceiling'],snow:['amount','ceiling']};
  assert.deepEqual(Object.keys(rows),Object.keys(SCENE_WEATHER));
  for(const [weather,has] of Object.entries(rows)){
    ui.set('weather',weather);
    assert.deepEqual(['amount','ceiling'].filter(key=>shown(ui,key)),has,weather);
    for(const key of ['amount','ceiling'])assert.equal(slider(ui,key).disabled,!has.includes(key),'a row that is away cannot be reached with Tab');
    if(has.includes('ceiling'))assert.equal(number(ui,'ceiling'),SCENE_WEATHER[weather].cloud.base.toLocaleString('ko-KR')+' m','the weather\'s own height until one is chosen');
  }
  ui.set('weather','rain');assert.equal(number(ui,'amount'),'12 mm/h');
  const drawn=()=>lookParameters(seen.at(-1)).precipitation.rain;
  const own=drawn();
  slide(ui,'amount',1000);assert.equal(number(ui,'amount'),'100 mm/h');assert.equal(seen.at(-1).amount,100);assert.ok(drawn()>own);
  slide(ui,'amount',0);assert.equal(number(ui,'amount'),'0.5 mm/h');assert.ok(drawn()<own);
  const shut=()=>lookParameters(seen.at(-1)).cloud.low.share,open=shut();
  slide(ui,'ceiling',0);assert.equal(number(ui,'ceiling'),'250 m');assert.equal(seen.at(-1).ceiling,250);assert.ok(shut()>open,'a flight is in the cloud');
  slide(ui,'ceiling',1000);assert.equal(number(ui,'ceiling'),'2,500 m');
  assert.deepEqual(kept(storage),{weather:'rain',amount:.5,ceiling:2500});
  const again=sceneLookSetting({...args(),storage});
  assert.deepEqual([number(again,'amount'),number(again,'ceiling')],['0.5 mm/h','2,500 m'],'found again after a reload');
  // Another weather has its own amount and height.
  ui.set('weather','snow');
  assert.deepEqual([number(ui,'amount'),number(ui,'ceiling')],['1.8 mm/h',SCENE_WEATHER.snow.cloud.base.toLocaleString('ko-KR')+' m']);
  slide(ui,'amount',1000);assert.equal(number(ui,'amount'),'15 mm/h');
  assert.equal(ui.set('amount',60),false,'no more snow than there is a step for');
  assert.equal(ui.set('ceiling',100),false);assert.equal(ui.set('amount',NaN),false);
});

test('cloud cover works on a clear sky, follows the keyboard and survives a reload separately from precipitation',()=>{
  const storage=store(),ui=sceneLookSetting({...args(),storage,conditions:skyConditions});
  ui.set('weather','clear');
  assert.equal(number(ui,'coverage'),'0%');
  slide(ui,'coverage',47);
  assert.equal(number(ui,'coverage'),'47%');
  assert.equal(ui.value.weather,'fair');
  assert.equal(lookParameters(ui.value).cloud.coverage,.47);
  assert.equal(lookParameters(ui.value).cloud.base,SCENE_WEATHER.fair.cloud.base,'the cover slider leaves the height shown alone');
  slider(ui,'coverage').onkeydown({key:'ArrowRight',preventDefault(){}});
  assert.equal(sceneLookSetting({...args(),storage}).value.coverage,48);
  ui.set('weather','rain');
  assert.equal(number(ui,'coverage'),'100%');
  assert.equal(slider(ui,'amount').getAttribute('aria-label'),'강우량');
  ui.set('amount',30);ui.set('coverage',67);
  assert.equal(ui.value.amount,30);
  assert.equal(lookParameters(ui.value).cloud.coverage,.67);
  assert.equal(ui.set('coverage',101),false);
  const en=sceneLookSetting({...args(),storage,language:'en'});
  assert.equal(slider(en,'coverage').getAttribute('aria-label'),'Cloud cover');
  en.set('weather','snow');
  assert.equal(slider(en,'amount').getAttribute('aria-label'),'Snow (water equivalent)');
  assert.equal(en.value.coverage,undefined);
  slide(en,'coverage',0);
  assert.ok(lookParameters(en.value).cloud.low.share>0);
  assert.ok(lookParameters(en.value).precipitation.snow>0);
});

test('the slider is fine where little falls, and its keys go through the steps',()=>{
  const ui=sceneLookSetting({...args(),storage:store(),conditions:skyConditions});
  ui.set('weather','rain');
  const seen=[];
  for(let place=0;place<=1000;place++){slide(ui,'amount',place);if(seen.at(-1)!==ui.value.amount)seen.push(ui.value.amount);}
  assert.deepEqual(seen.map(value=>value??12),SCENE_WEATHER.rain.falls.steps,'every step can be reached, in order');
  assert.ok(seen.filter(value=>value<=5).length>seen.length*.4);
  const key=name=>slider(ui,'amount').onkeydown({key:name,preventDefault(){}});
  key('Home');assert.equal(number(ui,'amount'),'0.5 mm/h');
  key('ArrowRight');assert.equal(number(ui,'amount'),'0.6 mm/h');key('ArrowLeft');key('ArrowLeft');assert.equal(number(ui,'amount'),'0.5 mm/h');
  key('ArrowRight');key('ArrowRight');assert.equal(number(ui,'amount'),'0.7 mm/h');
  key('End');assert.equal(number(ui,'amount'),'100 mm/h');assert.equal(slider(ui,'amount').getAttribute('aria-valuetext'),'100 mm/h');
  // The knob is not taken from the hand while it stands for the same step.
  slide(ui,'amount',998);assert.equal(slider(ui,'amount').value,'998');
});

test('whatever opens the window names the look in the same words, and is told when it changes',()=>{
  const ui=sceneLookSetting({...args(),storage:store()}),words=()=>lookWords(ui.value,{time:SCENE_TIMES,weather:SCENE_WEATHER});
  const said=[],stop=ui.watch(()=>said.push(words()));
  assert.equal(words(),'한낮, 구름 15%');
  press(ui,'falls','비');press(ui,'time','밤');ui.set('amount',60);ui.set('weather','broken');
  assert.deepEqual(said,['한낮, 비 12 mm/h','밤, 비 12 mm/h','밤, 비 60 mm/h','밤, 구름 65%']);
  stop();ui.set('weather','clear');
  assert.equal(said.length,4);
  // An observation or a departure has numbers of its own.
  assert.equal(lookWords({time:'noon',weather:'snow',station:{snow_water_mm_h:.4}},{time:SCENE_TIMES,weather:SCENE_WEATHER}),'한낮, 눈 0.4 mm/h');
});

test('a screen with observations shows which weather is on, and leads back to the real one',()=>{
  let real=true;const told=[];
  const extension=observedWeather({document:fakeDocument,conditions:skyConditions,live:()=>real,follow:value=>{told.push(value);real=value;}});
  const ui=sceneLookSetting({...args(),storage:false,extension,apply:()=>{if(told!==null&&ui)real=false;}});
  const rows=ui.parts.environment.children.map(child=>child.getAttribute('data-scene-row')??child.getAttribute('class'));
  assert.equal(rows.at(-1),'source','under the common rows');
  const purpose=()=>ui.row.querySelectorAll('div.scene-conditions')[0].children.at(-1).textContent;
  assert.deepEqual(chosen(ui,'source'),['실제 기상']);assert.equal(purpose(),'','an observation is not said to be for show');
  press(ui,'falls','눈');assert.deepEqual(chosen(ui,'source'),['직접 선택'],'any choice is a choice of one\'s own');
  assert.equal(purpose(),'표시만 변경');
  press(ui,'source','실제 기상');assert.deepEqual(told,[true]);assert.deepEqual(chosen(ui,'source'),['실제 기상']);
  press(ui,'source','실제 기상');assert.deepEqual(told,[true],'pressing what is on does nothing');
  buttons(ui,'source')[0].onkeydown({key:'ArrowRight',preventDefault(){}});assert.deepEqual(chosen(ui,'source'),['직접 선택']);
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

test('how far one sees reads the same in the window and over a flight',()=>{
  assert.deepEqual([300,1050,2750,9960,10150,150000].map(sightWords),['300 m','1.1 km','2.8 km','10 km','10 km','150 km']);
});

