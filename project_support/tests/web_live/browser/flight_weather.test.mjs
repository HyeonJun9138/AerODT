import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneLookSetting} from '../../../../user_application/web/scene_look_settings.js';
import {flightWeatherSetting} from '../../../../user_application/web/domains/uam/integrated_operations/flight_weather.js';
import {SCENE_STYLES,SCENE_TIMES,SCENE_WEATHER,DEFAULT_SCENE_LOOK,sceneLook,departureSample,skyConditions} from '../../../../digital_twin/visualization/web/scene_look.js';
import {fakeDocument as document} from './fake_dom.mjs';

function harness(initial={}){
 const changes=[],applied=[],motion=[];
 let saved=JSON.stringify(initial);
 const field=flightWeatherSetting({document,presets:SCENE_WEATHER,validate:departureSample,conditions:skyConditions,
   onChange:()=>changes.push(field.departure()),onMotion:running=>motion.push(running)});
 const look=sceneLookSetting({document,extension:field,choices:{style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER},
   normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK,storage:{getItem:()=>saved,setItem:(_,v)=>{saved=v;}}});
 look.attach(input=>applied.push(input));
 return {changes,field,look,applied,motion,saved:()=>JSON.parse(saved)};
}
test('the original flight is unchanged until a wet preset or explicit simulation setting is chosen',()=>{
 const {field,look,saved,applied}=harness();
 assert.deepEqual(field.departure(),{});
 look.set('weather','cloudy');
 assert.deepEqual(field.departure(),{});
 look.set('weather','rain');
 const wx=field.departure().flight_weather;
 assert.deepEqual(wx,SCENE_WEATHER.rain.station);
 assert.deepEqual(applied.at(-1).station,wx);
 wx.wind_east_mps=9;
 assert.equal(field.departure().flight_weather.wind_east_mps,-2);
 assert.ok(!saved().station,'only display preferences go in persistent storage');
 look.set('time','night');
 assert.equal(field.departure().flight_weather.rain_mm_h,12);
 look.set('weather','clear');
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
 look.set('weather','rain');
 const server={state:'playing',flight_weather:{...SCENE_WEATHER.snow.station,snow_water_mm_h:4}};
 field.setScenario(server);
 assert.equal(look.value.weather,'snow');
 assert.equal(look.set('weather','clear'),false);
 assert.ok(field.toggle.disabled && field.inputs.from.disabled);
 assert.deepEqual(look.value.station,server.flight_weather);
 const count=applied.length;
 for(let i=0;i<100;i++)field.setScenario({...server,flight_weather:{...server.flight_weather}});
 field.setScenario({...server,state:'paused'});
 assert.equal(motion.at(-1),false);
 assert.equal(count,applied.length,'no tearing down a shader or rebuilding UI for polls');
 field.setScenario({state:'ready'});
 assert.equal(motion.at(-1),true);
 assert.equal(look.value.weather,'rain');
 assert.deepEqual(field.departure().flight_weather,SCENE_WEATHER.rain.station);
 field.setSingle({request:{flight_weather:server.flight_weather}});
 assert.equal(look.value.station.snow_water_mm_h,4);
 field.setSingle(null);
 assert.deepEqual(field.departure().flight_weather,SCENE_WEATHER.rain.station);
});
test('paused default flights allow a display preview only and never send a new sample on resume',()=>{
 const {field,look}=harness();
 field.setScenario({state:'paused'});
 look.set('weather','snow');
 assert.ok(!field.locked);
 assert.deepEqual(field.departure(),{});
 assert.ok(field.toggle.disabled);
 field.setScenario(null);
 assert.equal(field.departure().flight_weather.snow_water_mm_h,1.8);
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
