import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_SCENE_LOOK,SCENE_QUALITY,SCENE_TIMES,SCENE_WEATHER,hazeAmount,hazeReach,lightPlace,localVector,lookParameters,
  sceneLook,sceneQuality,skyTones,terrainFog} from '../../../visualization/web/scene_look.js';
import {PHOTO_SHADE_GLSL} from '../../../visualization/web/building_streaming.js';

const near=(actual,expected,tolerance,message)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message??''} ${actual} is not within ${tolerance} of ${expected}`);
const luma=([r,g,b])=>.2126*r+.7152*g+.0722*b;

test('a stored look is made whole, and anything unknown falls back to the default',()=>{
  assert.deepEqual(sceneLook(),DEFAULT_SCENE_LOOK);
  assert.deepEqual(sceneLook(null),DEFAULT_SCENE_LOOK);
  assert.deepEqual(sceneLook('night'),DEFAULT_SCENE_LOOK);
  assert.deepEqual(sceneLook({style:'classic',time:'sunset',weather:'haze',quality:'low'}),{style:'classic',time:'sunset',weather:'haze',quality:'low'});
  assert.deepEqual(sceneLook({style:'cinema',time:'teatime',weather:'hail',quality:'ultra'}),DEFAULT_SCENE_LOOK);
  // A name every object has is not a choice.
  assert.equal(sceneLook({time:'constructor'}).time,DEFAULT_SCENE_LOOK.time);
  assert.equal(sceneLook({weather:'toString'}).weather,DEFAULT_SCENE_LOOK.weather);
  assert.equal(DEFAULT_SCENE_LOOK.style,'realistic','the map opens with its sky drawn');
});

test('auto quality is settled by the grade the display was given',()=>{
  assert.equal(sceneQuality('auto','low'),SCENE_QUALITY.low);
  assert.equal(sceneQuality('high','low'),SCENE_QUALITY.high,'an explicit grade is not overruled');
  assert.equal(sceneQuality('auto','nonsense'),SCENE_QUALITY.medium);
  assert.equal(lookParameters({quality:'auto'},'high').quality,SCENE_QUALITY.high);
  assert.equal(lookParameters({quality:'low'},'high').quality,SCENE_QUALITY.low);
  assert.ok(SCENE_QUALITY.low.cloudSteps<SCENE_QUALITY.medium.cloudSteps&&SCENE_QUALITY.medium.cloudSteps<SCENE_QUALITY.high.cloudSteps);
  assert.equal(SCENE_QUALITY.low.cloudShadows,false,'the cheapest grade pays for nothing on the ground');
});

test('noon is the sun the photo facades were already shaded for',()=>{
  const [east,north,up]=localVector(SCENE_TIMES.noon.azimuth,SCENE_TIMES.noon.elevation);
  // building_streaming.js: normalize(up * 0.819 - north * 0.539 - east * 0.196)
  assert.match(PHOTO_SHADE_GLSL,/up \* 0\.819 - north \* 0\.539 - east \* 0\.196/);
  near(up,.819,.002);near(north,-.539,.002);near(east,-.196,.002);
  near(Math.hypot(east,north,up),1,1e-9,'a direction');
});

test('the light is the sun by day and comes from high up once the sun is down',()=>{
  const day=lightPlace(200,55),low=lightPlace(258,2),night=lightPlace(300,-18);
  assert.deepEqual({azimuth:day.azimuth,elevation:day.elevation,night:day.night},{azimuth:200,elevation:55,night:0});
  assert.equal(low.elevation,7,'a setting sun still shades the hills instead of blacking them out');
  assert.equal(night.night,1);assert.ok(night.elevation>40,'what lights the ground at night comes from above');
  const noon=lookParameters({time:'noon'}),dark=lookParameters({time:'night'});
  assert.ok(dark.light.intensity<noon.light.intensity*.5&&dark.light.intensity>.3,'night is dim, not black');
  assert.ok(dark.light.vector[2]>.6);
  assert.ok(dark.light.color[2]>dark.light.color[0],'and blue');
});

test('the air takes its colours from how high the sun is',()=>{
  const noon=skyTones(55),sunset=skyTones(4),night=skyTones(-18);
  assert.equal(noon.daylight,1);assert.equal(night.daylight,0);assert.ok(sunset.daylight>0&&sunset.daylight<1);
  assert.ok(noon.horizon[2]>noon.horizon[0],'a day horizon is cool');
  assert.ok(sunset.horizon[0]>sunset.horizon[2],'a sunset horizon is warm');
  assert.ok(luma(night.horizon)<.1&&luma(night.cloudLit)<.12,'night air and cloud are dark');
  assert.ok(luma(noon.cloudLit)>luma(noon.cloudShade),'the lit side of a cloud is the brighter one');
  assert.deepEqual(skyTones(-30).sunColor,[0,0,0],'no sun below the horizon');
  for(const tones of [noon,sunset,night])for(const colour of [tones.horizon,tones.sun,tones.cloudLit,tones.cloudShade,tones.sunColor,tones.lightColor])
    for(const channel of colour)assert.ok(channel>=0&&channel<=1,'a colour the screen can show');
  const grey=skyTones(55,1);
  const spread=colour=>Math.max(...colour)-Math.min(...colour);
  assert.ok(spread(grey.horizon)<spread(noon.horizon),'an overcast pulls the air towards grey');
  assert.deepEqual(skyTones(NaN).daylight,1,'an unusable height reads as day');
});

test('a look is turned into everything the renderer is told',()=>{
  const fair=lookParameters({time:'noon',weather:'fair'}),cloudy=lookParameters({time:'noon',weather:'cloudy'});
  near(fair.haze.extinction,3.912/SCENE_WEATHER.fair.visibility,1e-12);
  assert.equal(fair.sunDisc,1);assert.ok(cloudy.sunDisc<.2,'an overcast hides the sun');
  assert.ok(cloudy.cloud.shadow<fair.cloud.shadow*.3,'and with no direct sun there is next to no cloud shadow');
  assert.ok(cloudy.cloud.coverage>fair.cloud.coverage&&cloudy.cloud.base<fair.cloud.base,'more cloud, and lower');
  assert.ok(cloudy.light.intensity<fair.light.intensity);
  assert.ok(cloudy.terrain.vertexShadowDarkness>fair.terrain.vertexShadowDarkness,'flatter light: more of it comes from the whole sky');
  assert.equal(lookParameters({time:'night'}).sunDisc,0);
  const sunset=lookParameters({time:'sunset'});
  assert.ok(sunset.grade.saturation<fair.grade.saturation,'a low sun colours the scene already');
  for(const time of Object.keys(SCENE_TIMES))for(const weather of Object.keys(SCENE_WEATHER)){
    const p=lookParameters({time,weather});
    for(const value of [p.light.intensity,p.haze.extinction,p.cloud.coverage,p.cloud.base,p.cloud.thickness,p.sunDisc,p.sunGlow,
      p.grade.contrast,p.grade.saturation,p.terrain.vertexShadowDarkness,...p.sun.vector,...p.light.vector])
      assert.ok(Number.isFinite(value),`${time}/${weather}`);
    assert.ok(p.terrain.vertexShadowDarkness>=.3&&p.terrain.vertexShadowDarkness<=.8);
  }
  assert.equal(lookParameters({style:'classic'}).look.style,'classic');
});

test('haze takes a view by distance, less from height, and never more than all of it',()=>{
  const extinction=3.912/30000;
  assert.equal(hazeAmount({distance:0,extinction}),0);
  near(hazeAmount({distance:30000,extinction}),.98,.001,'visibility is where 2% of the contrast is left');
  const along=[1000,5000,15000,40000].map(distance=>hazeAmount({distance,extinction}));
  for(let i=1;i<along.length;i++)assert.ok(along[i]>along[i-1]);
  assert.ok(hazeAmount({distance:15000,eyeHeight:3000,targetHeight:3000,extinction})<hazeAmount({distance:15000,extinction}),'thinner air higher up');
  // Looking down from far above: the whole depth of the haze once over, however far the eye is.
  const fromSpace=hazeAmount({distance:400000,eyeHeight:400000,targetHeight:0,extinction});
  assert.ok(Number.isFinite(fromSpace)&&fromSpace>0&&fromSpace<.3,String(fromSpace));
  near(fromSpace,hazeAmount({distance:4000000,eyeHeight:4000000,targetHeight:0,extinction}),1e-6);
  assert.equal(hazeAmount({distance:1000,extinction:0}),0);
  near(hazeAmount({distance:hazeReach(30000,0,.9),extinction}),.9,1e-9,'the reach is the same sum, turned round');
  assert.ok(hazeReach(30000,2000)>hazeReach(30000,0),'a level look reaches further from higher up');
});

test('the weathers thin in order, and a clear day does not read as mist',()=>{
  const reach=name=>SCENE_WEATHER[name].visibility;
  assert.ok(reach('clear')>reach('fair')&&reach('fair')>reach('cloudy')&&reach('cloudy')>reach('haze'));
  const taken=(name,distance)=>hazeAmount({distance,extinction:lookParameters({weather:name}).haze.extinction});
  assert.ok(taken('clear',5000)<.12,'a clear day keeps at least 88% contrast five kilometres out');
  assert.ok(taken('fair',5000)<.17);
  assert.ok(taken('clear',40000)>.55,'the skyline still merges into the horizon');
  assert.ok(taken('haze',5000)>.6,'and the haze is still a haze');
});

test('clear skips both cloud layers, fair keeps sunshine and scattered cumulus at every tier',()=>{
  for(const quality of Object.keys(SCENE_QUALITY)){
    const clear=lookParameters({quality,weather:'clear'}),fair=lookParameters({quality,weather:'fair'});
    assert.equal(clear.cloud.coverage,0);
    assert.ok(fair.cloud.coverage>0&&fair.cloud.coverage<.4);
    assert.equal(clear.light.direct,1);
    assert.deepEqual(fair.light,clear.light);
    assert.equal(fair.photo.brightness,clear.photo.brightness);
    assert.ok(fair.grade.exposure>1&&fair.grade.vignette<.1);
    assert.ok(fair.haze.skyShare<lookParameters({weather:'haze'}).haze.skyShare);
  }
});

test('the engine fog is kept for what it loads and never for what it shows',()=>{
  const fair=lookParameters({weather:'fair'}),haze=lookParameters({weather:'haze'}),current={density:.0006,visualDensity:.15,fogError:4};
  const low=terrainFog(fair,400,current),thick=terrainFog(haze,400,current);
  assert.equal(low.visualDensity,0,'the pass draws the air; the engine must not draw it again');
  assert.ok(low.density>=current.density,'never thinner than the map already had it: no more is loaded than before');
  assert.ok(thick.density>low.density,'less is worth loading in a haze');
  assert.equal(terrainFog(fair,60000,current).density,current.density,'high up the haze is below the camera: the map keeps its own measure');
  assert.equal(terrainFog(fair,400,{density:.0006,fogError:9}).fogError,9,'a tighter error asked for elsewhere is kept');
  assert.equal(terrainFog(fair,NaN,{}).fogError,4);
  assert.ok(terrainFog(haze,1,{}).density<=.02,'bounded');
});

test('direct sun, diffuse fill and the air stay in the same scene at every rendering tier',()=>{
 for(const time of Object.keys(SCENE_TIMES)){
  for(const weather of Object.keys(SCENE_WEATHER)){
   const p=lookParameters({time,weather,quality:'low'});
   const high=lookParameters({time,weather,quality:'high'});
   assert.deepEqual(high.light,p.light);assert.deepEqual(high.haze,p.haze);assert.deepEqual(high.cloud,p.cloud);
   assert.equal(p.light.direct,p.sunDisc);assert.ok(p.light.fill>=1&&p.light.fill<=2.6);
   assert.ok(p.grade.exposure>=.90&&p.grade.exposure<=1.1);
  }
 }
 const clear=lookParameters({weather:'clear'}),cloudy=lookParameters({weather:'cloudy'});
 assert.equal(clear.light.direct,1);near(cloudy.light.direct,.15,1e-8);
 assert.ok(cloudy.light.fill>clear.light.fill);
 for(const edge of [-12,-6,-5,0,1,6,8,16,20,40]){
   const a=skyTones(edge-1e-5),b=skyTones(edge+1e-5);
   near(a.daylight,b.daylight,1e-4);near(luma(a.lightColor),luma(b.lightColor),1e-4);
 }
});
test('the two kilometre visibility preset reduces contrast continuously at 500m, 2km and 5km',()=>{
 const p=lookParameters({weather:'fog'});
 assert.equal(p.haze.visibility,2000);
 const [nearby,threshold,far]=[500,2000,5000].map(distance=>1-hazeAmount({distance,...p.haze}));
 assert.ok(nearby>.35&&nearby<.4&&threshold>far&&far<.001);near(threshold,.02,.00001);
});

test('precipitation presets supply an optical rate and local wind, and custom station amounts are not clipped to a preset',()=>{
  const rain=lookParameters({weather:'rain'}),snow=lookParameters({weather:'snow'});
  assert.ok(rain.precipitation.rain>.4 && !rain.precipitation.snow && rain.cloud.base<1200);
  assert.ok(snow.precipitation.snow>.4 && !snow.precipitation.rain && snow.cloud.base<1200);
  const sample={version:1,temperature_c:4,pressure_hpa:1001,wind_east_mps:3,wind_north_mps:-1,rain_mm_h:1,snow_water_mm_h:0};
  const light=lookParameters({weather:'rain',station:sample});
  assert.ok(light.precipitation.rain>0 && light.precipitation.rain<rain.precipitation.rain);
  assert.deepEqual(light.precipitation.wind,[3,-1]);
  assert.ok(light.haze.visibility>rain.haze.visibility);
  assert.equal(lookParameters({weather:'clear'}).precipitation.rain,0);
  const observed=lookParameters({weather:'clear',station:sample});
  assert.deepEqual(observed.precipitation,light.precipitation,'a clear display preset still respects departure rain');
  assert.deepEqual(observed.cloud,light.cloud);
  assert.deepEqual(observed.haze,light.haze);
  assert.ok(!sceneLook({station:{...sample,wind_north_mps:Infinity}}).station);
  assert.deepEqual(sceneLook({weather:'rain',station:sample}).station,sample);
  assert.notEqual(sceneLook({station:sample}).station,sample);
});

test('aerial photo grade is a bounded per-look transform. No tile variants or gamma switches with weather',()=>{
  const map=(time,weather='clear')=>lookParameters({time,weather}).photo;
  const noon=map('noon');
  assert.ok(noon.saturation<1&&noon.saturation>map('noon','cloudy').saturation);
  assert.ok(noon.contrast>map('noon','haze').contrast);
  assert.ok(noon.brightness>map('noon','rain').brightness);
  assert.ok(map('noon','snow').saturation<map('noon','rain').saturation);
  assert.ok(map('sunset').saturation>map('night').saturation);
  for(const time of Object.keys(SCENE_TIMES))for(const weather of Object.keys(SCENE_WEATHER)){
    const tone=map(time,weather);
    assert.equal(tone.gamma,1);
    for(const key of ['brightness','contrast','saturation']){
      assert.ok(Number.isFinite(tone[key])&&tone[key]>=.48&&tone[key]<=1.13&&tone[key]!==1);
    }
  }
});
