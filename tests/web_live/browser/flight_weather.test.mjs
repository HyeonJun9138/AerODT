import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneLookSetting} from '../../../platform/web/scene_look_settings.js';
import {flightWeatherSetting} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js';
import {SCENE_STYLES,SCENE_TIMES,SCENE_WEATHER,DEFAULT_SCENE_LOOK,sceneLook,departureSample,skyConditions} from '../../../visualization/web/scene_look.js';
import {LOOK_KEY,ViewSettings} from '../../../platform/web/view_settings.js';
import {fakeDocument as document} from './fake_dom.mjs';

function harness(initial={}){
 const changes=[],applied=[],motion=[];
 let saved=JSON.stringify(initial);
 const view=new ViewSettings({storage:{getItem:key=>key===LOOK_KEY?saved:null,setItem:(key,v)=>{if(key===LOOK_KEY)saved=v;}}});
 const field=flightWeatherSetting({document,view,presets:SCENE_WEATHER,validate:departureSample,conditions:skyConditions,
   onChange:()=>changes.push(field.departure()),onMotion:running=>motion.push(running)});
 const look=sceneLookSetting({document,settings:view,extension:field,choices:{style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER},
   normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
 look.attach(input=>applied.push(input));
 return {changes,field,look,view,applied,motion,saved:()=>JSON.parse(saved)};
}
test('a weather, an amount and a cloud height chosen for the picture never change the next flight',()=>{
 const {field,look,saved,applied,changes}=harness();
 look.set('weather','rain');look.set('amount',60);look.set('ceiling',400);
 look.set('weather','snow');look.set('amount',5);
 assert.deepEqual(field.departure(),{});
 assert.deepEqual(changes,[],'nor is a prepared flight prepared again for it');
 assert.equal(applied.at(-1).amount,5);assert.equal(applied.at(-1).station,undefined);
 assert.deepEqual([saved().weather,saved().amount,saved().station],['snow',5,undefined]);
 assert.equal(field.note,'표시만 변경');
});
test('the switch hands the weather on show, with its amount, to the next flight, and the rows above then set that flight',()=>{
 const {field,look,saved,applied}=harness();
 look.set('weather','rain');look.set('amount',60);
 field.toggle.click();
 assert.deepEqual(field.departure().flight_weather,{...SCENE_WEATHER.rain.station,rain_mm_h:60});
 look.set('amount',30);assert.equal(field.departure().flight_weather.rain_mm_h,30);
 assert.equal(field.departure().flight_weather.wind_east_mps,SCENE_WEATHER.rain.station.wind_east_mps);
 assert.equal(look.value.station.rain_mm_h,30,'the picture is drawn with the numbers of the departure');
 // The height of the cloud is only seen: no flight model takes it.
 look.set('ceiling',400);assert.equal(look.value.ceiling,400);
 assert.deepEqual(Object.keys(field.departure().flight_weather).sort(),Object.keys(SCENE_WEATHER.rain.station).sort());
 look.set('weather','snow');assert.deepEqual(field.departure().flight_weather,SCENE_WEATHER.snow.station);
 assert.ok(!saved().station);assert.equal(applied.at(-1).station.snow_water_mm_h,1.8);
 field.toggle.click();assert.deepEqual(field.departure(),{});
});
test('the departure stays the standard one until it is switched on, and its numbers are copies',()=>{
 const {field,look,saved,applied}=harness();
 assert.deepEqual(field.departure(),{});
 look.set('weather','cloudy');
 assert.deepEqual(field.departure(),{});
 look.set('weather','rain');field.toggle.click();
 const wx=field.departure().flight_weather;
 assert.deepEqual(wx,SCENE_WEATHER.rain.station);
 assert.deepEqual(applied.at(-1).station,wx);
 wx.wind_east_mps=9;
 assert.equal(field.departure().flight_weather.wind_east_mps,-2);
 assert.ok(!saved().station,'only display preferences go in persistent storage');
 look.set('time','night');
 assert.equal(field.departure().flight_weather.rain_mm_h,12);
 look.set('weather','clear');field.toggle.click();
 assert.deepEqual(field.departure(),{});
 assert.ok(!look.value.station);
});
test('stored appearance never opts another operator into a physical weather change',()=>{
 const {field,look}=harness({weather:'rain',station:SCENE_WEATHER.snow.station});
 assert.equal(look.value.weather,'rain');
 assert.deepEqual(field.departure(),{});
 field.toggle.click();
 assert.equal(field.departure().flight_weather.rain_mm_h,12);
 field.toggle.click();look.set('weather','snow');
 assert.deepEqual(field.departure(),{});
 assert.equal(look.value.weather,'snow');
});
test('wind is entered as a bearing from north, invalid edits revert, custom rates update visibility',()=>{
 const {field,look,applied}=harness();look.set('weather','snow');
 const edit=(name,value)=>{const input=field.inputs[name];input.value=String(value);input.onchange();};
 edit('speed',12);edit('from',90);edit('temperature_c',-14);edit('pressure_hpa',984);
 edit('snow_water_mm_h',5);
 const sample=field.departure().flight_weather;
 assert.ok(Math.abs(sample.wind_east_mps+12)<1e-8);
 assert.ok(Math.abs(sample.wind_north_mps)<1e-8);
 assert.equal(sample.temperature_c,-14);
 assert.equal(sample.pressure_hpa,984);
 assert.equal(sample.snow_water_mm_h,5);
 assert.deepEqual(sample,applied.at(-1).station);
 assert.ok(skyConditions(look.value).visibility<2600);
 for(const value of [40,Infinity,'',NaN,-1]){
   edit('speed',value);assert.deepEqual(field.departure().flight_weather,sample);
   assert.equal(Number(field.inputs.speed.value),12);
 }
});
test('authoritative conditions survive pause, reconnect and mode changes, then release on reset',()=>{
 const {field,look,applied,motion}=harness();
 look.set('weather','rain');field.toggle.click();
 const server={state:'playing',flight_weather:{...SCENE_WEATHER.snow.station,snow_water_mm_h:4}};
 field.setScenario(server);
 assert.equal(look.value.weather,'snow');
 assert.equal(look.set('weather','clear'),true);
 assert.equal(look.value.weather,'clear');
 assert.equal(look.value.station,undefined);
 assert.ok(field.toggle.disabled && field.inputs.from.disabled);
 const count=applied.length;
 for(let i=0;i<100;i++)field.setScenario({...server,flight_weather:{...server.flight_weather}});
 field.setScenario({...server,state:'paused'});
 assert.equal(motion.at(-1),false);
 assert.equal(count,applied.length,'no tearing down a shader or rebuilding UI for polls');
 assert.equal(look.value.weather,'clear');
 assert.deepEqual(look.value.observedWind,[server.flight_weather.wind_east_mps,server.flight_weather.wind_north_mps]);
 field.setScenario({state:'ready'});
 assert.equal(motion.at(-1),true);
 assert.equal(look.value.weather,'rain');
 assert.deepEqual(field.departure().flight_weather,SCENE_WEATHER.rain.station);
 field.setSingle({request:{flight_weather:server.flight_weather}});
 assert.equal(look.value.station.snow_water_mm_h,4);
 assert.equal(field.row.hidden,false,'a record says which weather it was flown in');
 field.setSingle(null);
 assert.deepEqual(field.departure().flight_weather,SCENE_WEATHER.rain.station);
});
test('wind is a separate confirmed aircraft command, including a still-air departure and a visual snow edit',async()=>{
 const {field,look,saved}=harness(),before=saved(),sent=[];
 field.setSingle({request:{}},{apply:async input=>sent.push(input)});
 const panel=field.windPanel,button=panel.querySelector('.adt-btn--primary');
 assert.equal(panel.hidden,false);
 const wind=field.wind;
 wind.strengths[2].click();wind.from.value='315';wind.from.onchange();
 assert.equal(wind.kind.value,'natural');
 look.set('weather','snow');
 assert.deepEqual(sent,[]);assert.deepEqual(look.value.observedWind,[0,0]);
 await button.onclick();
 assert.equal(sent.length,1);
 assert.equal(sent[0].profile,'natural');
 assert.ok(Math.abs(sent[0].north_mps+Math.sqrt(18))<1e-10&&sent[0].east_mps===-sent[0].north_mps);
 assert.deepEqual(look.value.observedWind,[0,0],'the ack itself is not a measurement');
 field.sample({wind_ned_mps:[-3,3,.02]});
 assert.equal(field.air().from_deg,315);assert.deepEqual(look.value.observedWind,[3,-3]);
 assert.equal(look.value.weather,'snow');
 assert.equal(wind.value.speed,6,'a gust never writes the next command');
 assert.deepEqual(saved(),before);
 field.setSingle({request:{}});assert.ok(panel.hidden);assert.deepEqual(look.value.observedWind,[0,0]);
 field.setScenario({state:'playing',run_id:'day'});assert.ok(panel.hidden);
});
test('a still-air flight has a reversible sky but no next departure controls',()=>{
 const {field,look,saved}=harness();
 const before=saved();
 assert.equal(field.row.hidden,false);
 field.setSingle({request:{}});
 assert.ok(field.canPreview&&field.toggle.hidden);
 assert.ok(field.row.querySelector('details').hidden);
 look.set('weather','snow');
 assert.ok(field.previewing);
 assert.deepEqual(look.value.observedWind,[0,0]);
 assert.deepEqual(saved(),before);
 field.setSingle(null);
 assert.equal(field.toggle.hidden,false);
 assert.equal(field.previewing,false);
 assert.notEqual(look.value.weather,'snow');
 field.setSingle({request:{}});field.setScenario({state:'playing'});
 assert.equal(field.row.hidden,false,'a day of flights takes over from the one');
});
test('paused default flights allow a display preview only and never send a new sample on resume',()=>{
 const {field,look}=harness();
 field.setScenario({state:'paused'});
 look.set('weather','snow');
 assert.ok(!field.canPreview);
 assert.deepEqual(field.departure(),{});
 assert.ok(field.toggle.disabled);
 field.setScenario(null);
 assert.deepEqual(field.departure(),{});
 field.toggle.click();
 assert.equal(field.departure().flight_weather.snow_water_mm_h,1.8);
});
test('in-flight weather edits change the scene, never the recorded input or the next departure',()=>{
 const {field,look}=harness();
 look.set('weather','rain');
 field.setScenario({state:'playing',flight_weather:{...SCENE_WEATHER.rain.station,rain_mm_h:40}});
 const row=key=>look.row.querySelectorAll('div.scene-row').find(item=>item.getAttribute('data-scene-row')===key);
 assert.equal(row('amount').querySelector('output').textContent,'40 mm/h','the amount of that flight');
 assert.equal(row('amount').querySelector('input').disabled,false);
 assert.equal(look.set('amount',10),true);
 assert.equal(row('amount').querySelector('output').textContent,'10 mm/h');
 assert.equal(look.set('weather','snow'),true);
 assert.ok(skyConditions(look.value).precipitation.snow>0);
 assert.equal(skyConditions(look.value).precipitation.rain,0);
 assert.equal(row('ceiling').querySelector('input').disabled,false);
 assert.equal(look.set('ceiling',500),true);assert.equal(look.value.ceiling,500);
 field.setScenario(null);
 assert.equal(row('amount').querySelector('output').textContent,'12 mm/h');
});

test('a saved rainy flight offers direct, reversible changes without unlocking its flight dynamics',()=>{
 const {field,look,changes,saved,applied}=harness({weather:'rain',amount:32,thunder:true,coverage:100,ceiling:450});
 const station=Object.freeze({...SCENE_WEATHER.rain.station,wind_east_mps:9,wind_north_mps:0,rain_mm_h:32});
 const plan={plan_id:'a',request:{flight_weather:station}};
 const previous=saved(),wind=[9,0];
 field.setSingle(plan);
 const press=(key,id)=>{
   const group=look.row.querySelectorAll('div.scene-row').find(r=>r.getAttribute('data-scene-row')===key);
   const button=group.querySelectorAll('button').find(b=>b.getAttribute('data-choice')===id);
   assert.ok(button&&!button.disabled,key+' '+id);button.click();
 };
 assert.ok(skyConditions(look.value).precipitation.thunder>0);
 assert.ok(field.inputs.rain_mm_h.disabled);
 look.row.querySelector('.scene-thunder').click();
 assert.equal(look.value.thunder,undefined);
 assert.equal(look.value.amount,32);
 press('falls','snow');look.set('amount',3);
 press('mist','fog');look.set('ceiling',800);
 assert.equal(applied.at(-1).weather,'snow');
 assert.deepEqual(applied.at(-1).observedWind,wind);
 assert.equal(skyConditions(look.value).precipitation.rain,0);
 assert.ok(skyConditions(look.value).precipitation.snow>0);
 assert.equal(look.value.mist,'fog');
 assert.deepEqual(changes,[]);
 assert.deepEqual(saved(),previous);
 field.setSingle({...plan});
 assert.equal(look.value.amount,3);
 press('source','flight');
 assert.deepEqual(look.value.station,station);
 assert.equal(look.value.thunder,true);assert.equal(look.value.ceiling,450);
 press('source','chosen');
 assert.equal(look.value.amount,3);
 press('weather','clear');
 assert.equal(look.value.weather,'clear');
 assert.equal(look.value.thunder,undefined);
 assert.equal(skyConditions(look.value).precipitation.snow,0);
 field.setSingle({...plan,plan_id:'b'});
 assert.deepEqual(look.value.station,station);
 field.setSingle(null);
 assert.deepEqual(saved(),previous);
 assert.equal(look.value.amount,32);
 assert.equal(look.value.observedWind,undefined);
});

test('editing precipitation on a dry sky updates the displayed preset and notifies a previously prepared plan',()=>{
 const {field,look,changes}=harness();
 look.set('weather','clear');const mark=changes.length;
 field.inputs.rain_mm_h.value='14';field.inputs.rain_mm_h.onchange();
 assert.equal(look.value.weather,'rain');
 assert.equal(field.departure().flight_weather.rain_mm_h,14);
 assert.equal(look.set('weather','clear'),true);
 assert.equal(look.value.weather,'clear');
 assert.deepEqual(field.departure(),{});
 assert.equal(changes.length,mark+2);
});

test('the wind chosen on another page is the wind of the departure, which takes it only when asked, up to its own limit',()=>{
 const {field,look,view,changes}=harness();
 view.set({wind:{speed:9,from:90}});
 assert.deepEqual(field.departure(),{},'a wind for the flight rooms never changes the next mission by itself');
 assert.equal(changes.length,0);
 assert.equal(field.wind.value.speed,9);
 field.toggle.click();
 assert.ok(Math.abs(field.departure().flight_weather.wind_east_mps+9)<1e-6);
 // Another weather keeps the wind somebody chose.
 look.set('weather','snow');
 assert.ok(Math.abs(field.departure().flight_weather.wind_east_mps+9)<1e-6);
 assert.equal(field.departure().flight_weather.snow_water_mm_h,1.8);
 view.set({wind:{speed:15}});
 assert.ok(Math.abs(field.departure().flight_weather.wind_east_mps+12)<1e-6,'a departure takes no more than 12 m/s');
});
test('the row of the departure is the row of the rooms: a press asks for it, for this page and the others',()=>{
 const {field,view}=harness();
 field.wind.strengths[2].click();
 assert.equal(view.value.wind.speed,6);
 assert.equal(field.toggle.getAttribute('aria-checked'),'true');
 const sample=field.departure().flight_weather;
 assert.ok(Math.abs(Math.hypot(sample.wind_east_mps,sample.wind_north_mps)-6)<1e-6);
 // The same strength asked for again, over a switch that was set off by hand, stays off: the hand decides.
 field.toggle.click();field.wind.strengths[2].click();
 assert.deepEqual(field.departure(),{});
});
test('a planned flight in still air shows still air, and a weather that was given to it its own',()=>{
 const {field,look}=harness();
 look.set('weather','rain');
 field.setSingle({request:{}});
 assert.deepEqual(look.value.observedWind,[0,0],'its clouds and windsocks stand still');
 assert.ok(field.toggle.hidden,'nothing about the departures of a day beside it');
 field.setSingle({request:{flight_weather:{...SCENE_WEATHER.snow.station}}});
 const {wind_east_mps:east,wind_north_mps:north}=SCENE_WEATHER.snow.station;
 assert.deepEqual(look.value.observedWind,[east,north],'the wind it flies in');assert.equal(look.value.weather,'snow');
 field.setSingle(null);
 assert.equal(look.value.observedWind,undefined);assert.equal(look.value.weather,'rain');assert.equal(field.row.hidden,false);
});

test('planning a crosswind keeps the visual storm independent of the flight wind sample',()=>{
 const {field,look}=harness();
 look.set('falls','rain');look.set('thunder',true);look.set('mist','fog');
 field.setSingle({request:{flight_weather:{...SCENE_WEATHER.rain.station,temperature_c:15,pressure_hpa:1013.25,rain_mm_h:0}}});
 assert.equal(look.value.weather,'rain');assert.equal(look.value.mist,'fog');
 assert.ok(skyConditions(look.value).precipitation.thunder>0);
 assert.deepEqual(look.value.observedWind,[-2,1]);
 field.setSingle({request:{flight_weather:{...SCENE_WEATHER.snow.station}}});
 assert.equal(skyConditions(look.value).precipitation.thunder,undefined);
});

test('the weather card identifies the saved base wind of gusts and forgets it on the next flight',()=>{
 const {field}=harness();
 const flight_weather={...SCENE_WEATHER.snow.station};
 field.setSingle({request:{flight_weather,wind_profile:'veer'}});
 assert.equal(field.air().profile,'veer');
 assert.equal(field.air().baseWind,true);
 field.setSingle({request:{flight_weather}});
 assert.equal(field.air().profile,undefined);
 assert.equal(field.air().baseWind,undefined);
});
