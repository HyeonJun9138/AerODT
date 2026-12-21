import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument as document} from './fake_dom.mjs';
import {CockpitConsole} from '../../../../user_application/web/domains/uam/cockpit/cockpit_console.js';
import {cockpitWeather,windAtHeading} from '../../../../user_application/web/domains/uam/cockpit/cockpit_weather.js';
import {departureSample,SCENE_WEATHER} from '../../../../digital_twin/visualization/web/scene_look.js';

const weather={validate:departureSample,presets:SCENE_WEATHER};
const sample={...SCENE_WEATHER.rain.station,temperature_c:8,wind_east_mps:3,wind_north_mps:-4,rain_mm_h:17};
const capture=(cfg={})=>cockpitWeather(weather,{atmosphere:{active:true,parameters:{
 look:{weather:'snow'},haze:{visibility:2734},cloud:{base:810}}},...cfg});

test('departure data has priority over a changed look, only a selected mission owns the scenario input',()=>{
 const plan={request:{flight_weather:Object.freeze(sample)}};
 const live={state:'playing',flight_weather:sample};
 for(const source of [{plan},{clock:live},{clock:{...live,state:'paused'}},{clock:{...live,state:'finished'}}]){
   const r=capture(source);
   assert.equal(r.applied,true);assert.deepEqual(r.station,sample);
   assert.equal(r.visibility,2734,'visibility comes from the display');
   assert.equal(r.base,810);
 }
 for(const cfg of [{clock:{...live,state:'ready'}},{plan:{request:{flight_weather:{version:2}}}},{}]){
   const r=capture(cfg);
   assert.equal(r.applied,false);assert.deepEqual(r.station,SCENE_WEATHER.snow.station);
 }
 const quiet=capture({atmosphere:{active:false}});
 assert.equal(quiet.station,null);
 assert.equal(quiet.visibility,null);
 assert.equal(quiet.base,null);
 assert.equal(capture({atmosphere:null,plan}).station.rain_mm_h,17);
 assert.equal(cockpitWeather(null,{}),null);
});

test('winds use source bearing, heading-relative components, calm and unavailable states',()=>{
 const N=windAtHeading(sample,0);
 assert.equal(N.from,323);assert.equal(N.speed,5);assert.equal(N.head,4);assert.equal(N.right,-3);
 const E=windAtHeading(sample,90);
 assert.ok(Math.abs(E.head+3)<1e-10);assert.ok(Math.abs(E.right+4)<1e-10);
 assert.equal(windAtHeading(sample,null).head,null);
 assert.equal(windAtHeading(sample,NaN).right,null);
 assert.equal(windAtHeading({...sample,wind_east_mps:0,wind_north_mps:0},34).from,null);
 assert.equal(windAtHeading(null,0),null);
});

test('WX occupies just the unused lower pane. Focusing, pausing or leaving it never enables input or hides the other panels on return',()=>{
 const console=new CockpitConsole({document});
 assert.equal(console.weather.root.hidden,true);
 const weather=capture({plan:{request:{flight_weather:sample}},heading:0});
 console.update({weather});
 const d=console.weather;
 assert.equal(d.root.hidden,false);
 assert.equal(d.source.textContent,'출발 조건');
 assert.equal(d.condition.textContent,'비','the modified visual preset is snow, the departure station reported rain');
 assert.equal(d.speed.textContent,'5.0');
 assert.equal(d.from.textContent,'323°');
 assert.equal(d.rain.textContent,'17.0');
 assert.equal(d.temperature.textContent,'8.0');
 assert.equal(d.visibility.textContent,'2.7');
 assert.equal(d.head.textContent,'4.0');
 assert.equal(d.cross.textContent,'3.0');
 console.focusButtons.weather.click();
 assert.equal(console.focusScreen,'weather');
 assert.ok(console.psuScreen.hidden&&console.turnaroundScreen.hidden);
 assert.equal(d.root.hidden,false);
 console.update({weather,stale:true});
 assert.equal(d.head.textContent,'—');assert.equal(d.cross.textContent,'—');
 assert.equal(d.from.textContent,'323°');
 console.focusButtons.weather.click();
 assert.equal(console.focused,false);
 assert.ok(!console.psuScreen.hidden&&!console.turnaroundScreen.hidden);
 console.update({weather:capture()});
 assert.equal(d.source.textContent,'화면 효과');
 assert.equal(d.snow.textContent,'1.8');
 assert.equal(d.condition.textContent,'눈');
 for(const [rain,snow,word] of [[.3,.7,'비와 눈'],[0,0,'강수 없음']]){
   console.update({weather:{...weather,station:{...sample,rain_mm_h:rain,snow_water_mm_h:snow}}});
   assert.equal(d.condition.textContent,word);
 }
 console.setFocused('psu');assert.equal(d.root.hidden,true);
 console.update({weather:capture()});assert.equal(d.root.hidden,true);
 console.setFocused('weather');console.update({});
 assert.equal(d.root.hidden,true);assert.equal(console.focused,false);
 assert.equal(console.autopilotButton.disabled,true);
 console.setFocused('weather');assert.equal(console.focused,false);
 console.update({weather:capture({atmosphere:null})});
 assert.equal(d.temperature.textContent,'—');assert.equal(d.from.textContent,'—');
 console.close();assert.equal(d.root.hidden,true);
});
