// The weather of Cinema: the rows of the one weather window (2026-12-30, the owner: "그런 날씨 조정도 다 맞춰주고"), and what
// each choice means to the painted sky, the ground, the light on the aircraft and what falls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {miniDocument} from './shell_dom.mjs';

registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {FILM_CHOICES,filmSettings,filmWeather,blendWeather,weatherLook,openAir,between,times}=await import('../../../solutions/cinema/studio/ui/film_weather.js');
const {ModelGalleryStudio}=await import('../../../solutions/cinema/studio/ui/model_gallery_studio.js');
const {DEFAULT_SETTINGS}=await import('../../../solutions/cinema/studio/ui/stage_looks.js');
const {SCENE_TIMES,SCENE_WEATHER}=await import('../../../visualization/web/scene_look.js');

const light=hex=>[1,3,5].reduce((sum,i)=>sum+parseInt(hex.slice(i,i+2),16),0);
const film=(weather,amount,time='noon')=>filmWeather({time,weather,...(amount===undefined?{}:{amount})});

test('the film has the times and the weathers of every other screen, without the rows its painted sky has no use for',()=>{
  assert.equal(FILM_CHOICES.time,SCENE_TIMES);
  assert.deepEqual(Object.keys(FILM_CHOICES.weather),Object.keys(SCENE_WEATHER));
  for(const [id,item] of Object.entries(FILM_CHOICES.weather)){
    assert.equal(item.label,SCENE_WEATHER[id].label);
    assert.equal(item.ceiling,undefined,'no layer at a height');
    assert.equal(item.falls,SCENE_WEATHER[id].falls);
  }
});

test('what a browser remembers from when an hour was a weather is still the same picture',()=>{
  const of=weather=>{const {time,weather:sky,neon}=filmSettings({weather,key:.4});return [time,sky,neon];};
  assert.deepEqual(of('sunset'),['sunset','clear',false]);
  assert.deepEqual(of('night'),['night','clear',false]);
  assert.deepEqual(of('neon'),['night','clear',true]);
  assert.deepEqual(of('cloudy'),['noon','cloudy',false]);
  assert.deepEqual(of('rain'),['noon','rain',false]);
  assert.deepEqual(of('teatime'),['noon','clear',false]);
  assert.equal(filmSettings({weather:'sunset',key:.4}).key,.4);
  assert.deepEqual(filmSettings(DEFAULT_SETTINGS),{...DEFAULT_SETTINGS});
});

test('every hour with every weather is a picture of its own: whole colours, darker by night, thicker air in bad weather',()=>{
  const seen=new Set();
  for(const time of Object.keys(SCENE_TIMES))for(const weather of Object.keys(SCENE_WEATHER)){
    const mood=film(weather,undefined,time);
    for(const colour of [...mood.palette,mood.ground])assert.match(colour,/^#[0-9a-f]{6}$/,time+' '+weather);
    assert.equal(mood.cover,SCENE_WEATHER[weather].coverage);
    for(const key of ['field','haze'])assert.ok(mood[key]>0&&mood[key]<=1,key);
    assert.equal(mood.night,time==='night');
    seen.add(mood.palette.join()+mood.field+mood.haze);
    if(time==='night')assert.ok(light(mood.palette[1])<light(film(weather).palette[1])*.45,weather+' by night');
  }
  assert.equal(seen.size,40);
  const air=['clear','broken','cloudy','rain','fog'].map(weather=>film(weather).haze);
  assert.deepEqual(air,[...air].sort((a,b)=>a-b));
  assert.equal(filmWeather({neon:true,time:'night',weather:'clear'}).neon,true);
});

test('the same cover has the same sky on a slider, and a change blends its light and rain together',()=>{
  const fair=film('fair'),rain=film('rain'),mid=blendWeather(fair,rain,.5);
  assert.equal(fair.field,filmWeather({weather:'fair',coverage:15}).field);
  assert.equal(mid.cover,(fair.cover+rain.cover)/2);
  assert.equal(mid.rain,rain.rain/2);
  assert.equal(mid.palette[0],between(fair.palette[0],rain.palette[0],.5));
  assert.equal(blendWeather(mid,fair,0),mid);
  assert.equal(blendWeather(mid,fair,1),fair);
});

test('drizzle, steady rain and a downpour differ in how much falls, how dark it is and how far one sees; so does snow',()=>{
  for(const [weather,amounts] of [['rain',[.5,2,12,40,100]],['snow',[.1,.5,1.8,6,15]]]){
    const steps=amounts.map(amount=>film(weather,amount));
    for(let i=1;i<steps.length;i++){
      assert.ok(steps[i].fall>steps[i-1].fall*1.12,weather+' falls '+i);
      assert.ok(steps[i].haze>=steps[i-1].haze,weather+' air '+i);
      assert.ok(light(steps[i].palette[1])<=light(steps[i-1].palette[1]),weather+' light '+i);
    }
    assert.ok(Math.abs(film(weather).fall-1)<1e-9,'the weather\'s own amount is what it always was');
    assert.ok(steps.at(-1).fall<=2+1e-9&&steps.at(-1).haze>steps[0].haze*2);
    assert.ok(light(steps.at(-1).palette[1])<light(steps[2].palette[1]));
  }
  assert.equal(film('clear').fall,0);
  assert.equal(times('#804020','#ffffff'),'#804020');assert.equal(between('#000000','#ffffff',.5),'#808080');
});

test('the ground is dry, wet or white with the weather, and more of it with every step',()=>{
  assert.deepEqual(film('cloudy').lie,[0,0,0,0]);
  const wet=[.5,12,60].map(amount=>film('rain',amount).lie),white=[.3,1.8,10].map(amount=>film('snow',amount).lie);
  assert.ok(wet[0][0]>.1&&wet[0][0]<wet[1][0]&&wet[1][0]>.95,'a drizzle does not wet everything');
  assert.deepEqual([wet[1][3]<.1,wet[2][3]>.5],[true,true],'water stands in a downpour');
  assert.ok(white[0][1]<.5&&white[1][1]>.85&&white[2][1]>.99,'a flurry is a dust');
  assert.deepEqual([white[1][2]<.05,white[2][2]>.5],[true,true],'a heavy fall takes what brooms keep bare');
  for(const lie of [...wet.map(v=>[v[1],v[2]]),...white.map(v=>[v[0],v[3]])])assert.deepEqual(lie,[0,0]);
});

test('out in the open an aircraft stands in the light of its hour and its sky, not between the lamps of the studio',()=>{
  const air=(time,weather,more={})=>openAir({landscape:'city',look:time==='night'?'night':time==='sunset'?'sunset':'daylight',time,weather,neon:false,...more});
  assert.deepEqual([air('noon','clear'),air('noon','broken'),air('noon','haze')],[null,null,null]);
  assert.deepEqual([air('noon','cloudy'),air('noon','rain'),air('morning','snow'),air('afternoon','fog')],Array(4).fill('open_cloud'));
  assert.deepEqual([air('sunset','rain'),air('sunset','clear')],['open_dusk',null]);
  assert.deepEqual(['clear','broken','haze','cloudy','snow'].map(weather=>air('night',weather)),['open_night','open_night','open_night','open_glow','open_glow']);
  assert.equal(air('night','clear',{landscape:'studio'}),null);assert.equal(air('night','clear',{neon:true}),null);
  assert.equal(air('noon','rain',{look:'pearl'}),null,'a light somebody chose by hand stays');
  const rooms=readFileSync(new URL('../../../solutions/cinema/studio/ui/stage_looks.js',import.meta.url),'utf8');
  for(const id of ['open_night','open_glow','open_dusk','open_cloud'])assert.match(rooms,new RegExp('  '+id+'\\(THREE,scene'));
});

test('the light on the aircraft follows: hardly any sun under a closed sky, and an hour keeps its own',()=>{
  const key=(time,weather)=>weatherLook({time,weather}).key;
  for(const time of ['noon','sunset','night'])assert.ok(key(time,'rain')<key(time,'clear')*.6,time);
  assert.equal(weatherLook({time:'sunset',weather:'clear'}).look,'sunset');
  assert.equal(weatherLook({time:'night',weather:'snow'}).look,'night');
  assert.equal(weatherLook({neon:true,time:'night',weather:'clear'}).look,'neon');
  assert.equal(weatherLook({time:'morning',weather:'broken'}).look,'daylight');
});

function page(){
  const document=miniDocument(),host=document.createElement('div');document.body.append(host);
  const kept=new Map(),storage={getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value)};
  const studio=new ModelGalleryStudio({document,host,storage,window:{setTimeout,clearTimeout},makeSound:()=>({show(){},stop(){}})});
  studio.build();
  return {studio,document,kept};
}
test('Cinema opens the same window from its bar and from its shot, and the choice is kept with the stage',()=>{
  const {studio,kept}=page(),rows=()=>studio.weather.dialog.querySelectorAll('div').map(row=>row.getAttribute('data-scene-row')).filter(Boolean);
  assert.deepEqual(rows(),['time','weather','amount','coverage'],'the common rows, in the common order');
  assert.equal(studio.weatherButton.getAttribute('aria-label'),'날씨와 시간');
  // Indoors there is no weather to choose.
  studio.paintShoot();
  assert.equal(studio.weatherButton.hidden,true);assert.equal(studio.weatherPick.node.hidden,true);
  Object.assign(studio.settings,{landscape:'city'});studio.paintShoot();
  assert.equal(studio.weatherButton.hidden,false);assert.equal(studio.weatherPick.node.hidden,false);
  assert.equal(studio.weatherPick.now.textContent,'한낮, 맑음');
  studio.sky.set('weather','rain');
  assert.deepEqual([studio.settings.time,studio.settings.weather,studio.settings.amount],['noon','rain',null]);
  assert.equal(studio.weatherPick.now.textContent,'한낮, 비 12 mm/h');
  studio.sky.set('time','night');assert.equal(studio.settings.look,'night');assert.equal(studio.settings.weather,'rain');
  // How much falls leaves the light the operator set.
  studio.apply({key:.9});studio.sky.set('amount',60);
  assert.deepEqual([studio.settings.amount,studio.settings.key],[60,.9]);
  assert.equal(studio.weatherPick.now.textContent,'밤, 비 60 mm/h');
  studio.sky.set('coverage',54);
  const saved=JSON.parse(kept.get('aerodt.library.models.v1')).settings;
  assert.equal(saved.coverage,54);
  assert.equal(filmWeather(saved).cover,.54);
  assert.ok(filmWeather({...saved,coverage:75}).field<filmWeather(saved).field);
  assert.deepEqual([saved.time,saved.weather,saved.amount],['night','rain',60]);
  studio.sky.set('weather','clear');assert.equal(studio.settings.amount,null);
});
test('the neon night is a background, and any hour or weather chosen in the window leads out of it',()=>{
  const {studio}=page();
  studio.scenePick.select.value='neon';studio.scenePick.select.onchange();
  assert.deepEqual([studio.settings.neon,studio.settings.time,studio.settings.weather,studio.settings.landscape],[true,'night','clear','city']);
  assert.equal(studio.weatherPick.now.textContent,'네온 도시');
  studio.sky.set('weather','snow');
  assert.equal(studio.settings.neon,false);assert.equal(studio.settings.look,'night');assert.equal(studio.scenePick.select.value,'city');
});

test('no part of the set reads a weather by an id of its own any more',()=>{
  for(const file of ['flight_scenery','city_lighting','film_vertiport','still_weather','still_scenery','flight_shots','model_stage','model_gallery_studio']){
    const text=readFileSync(new URL('../../../solutions/cinema/studio/ui/'+file+'.js',import.meta.url),'utf8');
    assert.doesNotMatch(text,/weather===?'(sunset|night|neon)'|\['night','neon'\]/,file);
  }
});
